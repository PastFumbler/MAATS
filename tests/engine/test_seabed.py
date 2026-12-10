"""The Seabed of the Map library, engine side (docs/ARCHITECTURE.md, "Seabed (Map library)").

Every data folder is a test folder (MAATS_HOME). Source.coop is a stand-in
on 127.0.0.1 serving two made-up Cloud Optimized GeoTIFFs (a made-up world
of depths and its made-up TID, tests/helpers/madecog.py) with ranges,
If-Range, ETags and dates; it can be slow, drop the connection, refuse, or
change the files. The conversion runs for real on the made-up depths, to
zoom 1 only (--convert-maxzoom, tests only). Nothing leaves this PC and no
real map data is ever downloaded.
"""

import asyncio
import importlib.util
import json
import re
import subprocess
import sys

import numpy as np
import pytest
from aiohttp import web

from conftest import next_message, open_ws
from engine import mapcatalog
from engine.app import SAID_CANNOT_PAUSE, SAID_NOTHING_PAUSED, SAID_PAUSED
from engine.mapjob import CANCELLED_LINE, CLOSED_PAUSED_LINE, PAUSED_LINE, MapJobs
from engine.packs import list_packs, seabed_pack, terrain_pack
from test_maplib import GB, ROOT, answer, fill_assets, load_tool, page, until, wait_for_map_job
from madecog import made_up_cog, made_up_depths, made_up_tid
from tinypacks import seabed_pack as tiny_seabed_pack
from tinypacks import tiny_pack

SEABED = "seabed-z7"
GRID_PATH = "/giswqs/gebco-bathymetry/gebco_2026/gebco_2026.tif"
MASK_PATH = "/giswqs/gebco-bathymetry/gebco_2026_tid/gebco_2026_tid.tif"
MODIFIED = "Sun, 12 Jul 2026 09:30:00 GMT"
AGENT = "MAATS-get-pack/0.1 (+https://github.com/PastFumbler/MAATS)"
CREDIT_DETAIL = ("Sea floor: GEBCO Compilation Group (2026) GEBCO_2026 Grid "
                 "(doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). Not for navigation.")


def made_up_files() -> dict[str, bytes]:
    """The stand-in's two files: a made-up world of depths 2048 x 1024 with made-up noise at sea (so the
    tiles do not pack small and the download takes a while when the host is slow), and its TID."""
    depths = made_up_depths(2048)
    noise = np.random.default_rng(7).integers(0, 400, depths.shape, dtype=np.int16)
    depths = np.where(depths < 0, depths - noise, depths).astype(np.int16)
    return {GRID_PATH: made_up_cog(depths, tile=256, levels=2),
            MASK_PATH: made_up_cog(made_up_tid(depths), tile=256, levels=2, nodata="127")}


FILES = made_up_files()
RANGE = re.compile(r"bytes=(\d+)-(\d*)")


class SourceCoop:
    """Plays data.source.coop for GEBCO's grid and its TID."""

    def __init__(self):
        self.files = dict(FILES)
        self.etags = {path: f'"made-up-{n}-886"' for n, path in enumerate(self.files)}
        self.get_etag_suffix = ""          # the GETs answer with another ETag: the files changed after the HEAD
        self.requests: list[dict] = []
        self.drops = 0                     # the next n ranged GETs end after `drop_after` bytes
        self.drop_after = 100_000
        self.slow = False                  # 16 kB every 0.05 s
        self.missing = False               # 404
        self.refuse_ranges = False         # a GET past the files' first bytes is answered 403 (a firewall's whim)

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get(GRID_PATH, self._file), web.get(MASK_PATH, self._file)])
        return app

    async def _file(self, request):
        path = request.path
        self.requests.append({"method": request.method, "path": path, "range": request.headers.get("Range"),
                              "if_range": request.headers.get("If-Range"),
                              "agent": request.headers.get("User-Agent", "")})
        if self.missing:
            raise web.HTTPNotFound()
        body = self.files[path]
        headers = {"Last-Modified": MODIFIED, "Accept-Ranges": "bytes", "Content-Type": "image/tiff"}
        # If-Range as a server keeps it: a strong ETag that matches, or the Last-Modified date; never a weak ETag.
        if request.method == "HEAD":
            return web.Response(body=body, headers={**headers, "ETag": self.etags[path]})
        etag = self.etags[path][:-1] + self.get_etag_suffix + '"' if self.get_etag_suffix else self.etags[path]
        headers["ETag"] = etag
        wanted, guard = request.headers.get("Range"), request.headers.get("If-Range")
        found = RANGE.fullmatch(wanted or "")
        start, end, status = 0, len(body), 200
        if found and (guard is None or (guard == etag and not etag.startswith("W/")) or guard == MODIFIED):
            start = int(found.group(1))
            end = min(len(body), int(found.group(2)) + 1) if found.group(2) else len(body)
            if start >= len(body):
                return web.Response(status=416, headers={"Content-Range": f"bytes */{len(body)}"})
            if self.refuse_ranges and start > 0:
                raise web.HTTPForbidden()
            status = 206
            headers["Content-Range"] = f"bytes {start}-{end - 1}/{len(body)}"
        data = body[start:end]
        headers["Content-Length"] = str(len(data))
        reply = web.StreamResponse(status=status, headers=headers)
        await reply.prepare(request)
        if self.drops > 0 and start > 0:
            self.drops -= 1
            await reply.write(data[:self.drop_after])
            await asyncio.sleep(0.05)
            request.transport.close()        # the connection drops halfway
            return reply
        step = 16_384 if self.slow else 262_144
        for at in range(0, len(data), step):
            await reply.write(data[at:at + step])
            if self.slow:
                await asyncio.sleep(0.05)
        return reply

    def gets(self) -> list[dict]:
        return [one for one in self.requests if one["method"] == "GET"]

    def change(self):
        """New files on the server: other bytes, other ETags."""
        self.files = {path: body[:-1] + bytes([body[-1] ^ 1]) for path, body in self.files.items()}
        self.etags = {path: etag[:-1] + '-new"' for path, etag in self.etags.items()}


@pytest.fixture
async def source_coop(aiohttp_server):
    host = SourceCoop()
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    return host


def ready_home(home):
    """A data folder with the fonts and symbols, and a tiny street map (the seabed needs one)."""
    fill_assets(home)
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)


async def live_seabed(start, host, free=500 * GB):
    client = await start(source="live")
    engine = client.engine
    engine.maps_base_url = host.base
    engine.map_jobs.retry_waits = "0.05,0.05,0.05"
    engine.map_jobs.convert_maxzoom = 1
    engine.map_jobs.test_free_bytes = free          # the tool too: no test needs this PC's real free space
    engine.free_space = lambda path: free
    engine.remove_wait = 0.05
    return client


def run_tool(home, host, *arguments, waits="0.05,0.05,0.05", pack=SEABED):
    return subprocess.run(
        [sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", pack, *arguments, "--home", str(home),
         "--base-url", host.base, "--retry-waits", waits, "--convert-maxzoom", "1",
         "--test-free-bytes", str(500 * GB)],
        capture_output=True, text=True, encoding="utf-8", timeout=120)


async def rows_of(client) -> dict:
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    return {row["id"]: row for row in body["maps"]}


def files(home, prefix="seabed") -> list[str]:
    return sorted(path.name for path in (home / "packs").iterdir() if path.name.startswith(prefix))


INSTALLED = ["seabed-z7.json", "seabed-z7.pmtiles"]
PAUSED_FILES = ["seabed-z7.download.json", "seabed-z7.source.part"]


def note_of(home) -> dict:
    return json.loads((home / "packs" / "seabed-z7.download.json").read_text(encoding="utf-8"))


async def pause_while_downloading(client, more_than=300_000) -> dict:
    async with asyncio.timeout(40):
        while True:
            job = (await (await client.get("/api/maps/download", headers=page(client, write=False))).json())["job"]
            if job["step"] == "Downloading" and job["done"] > more_than:
                break
            assert job["state"] == "running", job
            await asyncio.sleep(0.1)
    assert job["can_pause"] is True
    status, body = await answer(await client.post("/api/maps/download/pause", json={}, headers=page(client)))
    assert status == 200, body
    return body["job"]


# ------------------------------------------------------------- the catalogue


def test_the_seabed_entries_are_complete_read_in_ranges_and_credit_gebco():
    entries = [one for one in mapcatalog.ENTRIES if one["kind"] == "seabed"]
    assert [one["id"] for one in entries] == ["seabed-z6", SEABED]
    assert [one["id"] for one in mapcatalog.ENTRIES if one["group"] == "sea"] == ["seabed-z6", SEABED]
    assert mapcatalog.GROUPS["sea"] == "Sea"
    small, full = entries
    assert (small["name"], full["name"]) == ("Seabed, small", "Seabed")
    assert (small["recommended"], full["recommended"]) == (False, True)
    assert (small["maxzoom"], small["level"], full["maxzoom"], full["level"]) == (6, 1, 7, 0)
    for entry in entries:
        assert (entry["tiles"], entry["tiles_also"], entry["method"]) == ("webp", ["png"], "ranges+convert")
        assert mapcatalog.can_resume(entry) and entry["ready"] is True
        assert entry["address"] == {
            "grid": "https://data.source.coop/giswqs/gebco-bathymetry/gebco_2026/gebco_2026.tif",
            "mask": "https://data.source.coop/giswqs/gebco-bathymetry/gebco_2026_tid/gebco_2026_tid.tif"}
        assert all(address.split("/")[2] in mapcatalog.HOSTS for address in entry["address"].values())
        assert "webmerc" not in json.dumps(entry) and "ceda" not in json.dumps(entry)
        assert entry["link"] == "https://www.gebco.net/" and entry["link"].split("/")[2] in mapcatalog.HOSTS
        assert entry["adds"] == ["seabed"] and entry["needs"] == ["street"]
        assert entry["licence"] == "Public domain, credit asked" and entry["publisher"] == "GEBCO"
        assert entry["credit"] == "GEBCO Compilation Group (2026)"
        assert entry["maxzoom"] == entry["sharp_to"]
        # The free-space rule counts the most the disk holds at once: the download and the tiles.
        assert mapcatalog.room_needed(entry) == entry["work_bytes"] > entry["bytes"] + entry["kept_bytes"]
    # The downloads, measured from the real files' tile tables; what stays, estimated from real tiles.
    assert (small["bytes"], full["bytes"]) == (1_062_830_481, 3_370_531_294)
    assert 300_000_000 <= small["kept_bytes"] <= 700_000_000 and 1_000_000_000 <= full["kept_bytes"] <= 2_200_000_000
    assert mapcatalog.SEABED_CREDIT_DETAIL == CREDIT_DETAIL
    assert mapcatalog.NOT_FOR_NAVIGATION == "Depths are for looking, not for navigation."
    assert mapcatalog.download_name(SEABED) == "seabed-z7.source.part"
    assert mapcatalog.download_note_name(SEABED) == "seabed-z7.download.json"
    # Only the satellite and the seabed pause; the tool reads the very same catalogue and takes --pack seabed-z7
    # --resume.
    assert [one["id"] for one in mapcatalog.ENTRIES if mapcatalog.can_resume(one)] == [
        "satellite-z9", "satellite-z10", "seabed-z6", SEABED]
    tool = load_tool()
    assert tool.mapcatalog.ENTRIES == mapcatalog.ENTRIES
    assert tool.parse_arguments(["--pack", SEABED, "--resume"]).resume is True
    # The release carries the converter and its reader beside the tool that starts them.
    spec = importlib.util.spec_from_file_location("make_release_for_seabed", ROOT / "tools" / "make_release.py")
    make_release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(make_release)
    assert {"tools/make_seabed.py", "tools/cogtiff.py", "tools/make_plates.py", "tools/versatiles.py",
            "tools/make_satellite.py"} <= set(make_release.APP_TOOLS)
    assert not any("atlas" in one for one in make_release.APP_TOOLS)


def test_resume_is_only_for_a_map_downloaded_in_ranges(home):
    for pack in ("world-z8", "plates-pb2002"):
        done = subprocess.run([sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", pack, "--resume",
                               "--home", str(home)], capture_output=True, text=True, timeout=30)
        assert done.returncode == 2 and "only for a map downloaded in ranges" in done.stderr


# ------------------------------------------------------------------ the kinds


def test_a_seabed_pack_is_known_by_its_name_and_tile_type(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_seabed_pack(folder / "seabed-z6.pmtiles", 1, pixels=64)       # made-up PNG tiles: allowed
    tiny_pack(folder / "seabed-z7.pmtiles", 7, "webp")
    tiny_pack(folder / "terrain-z8.pmtiles", 8, "webp")
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert (packs["seabed-z6"]["kind"], packs["seabed-z6"]["tiles"]) == ("seabed", "png")
    assert (packs[SEABED]["kind"], packs[SEABED]["catalog"]) == ("seabed", SEABED)
    # The deepest seabed is drawn; the terrain pack is still the terrain.
    assert seabed_pack(list(packs.values()))["id"] == SEABED
    assert terrain_pack(list(packs.values()))["id"] == "terrain-z8"
    # The right name, a tile type no seabed has: never drawn.
    tiny_pack(folder / "seabed-z7.pmtiles", 7, "jpeg")
    tiny_pack(folder / "seabed-z6.pmtiles", 6, "vector")
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert (packs[SEABED]["kind"], packs[SEABED]["catalog"]) == ("other", None)
    assert packs["seabed-z6"]["kind"] == "other"
    assert seabed_pack(list(packs.values())) is None


async def test_the_seabed_is_in_use_by_its_own_look_and_listed_in_the_state(start, home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_pack(folder / "seabed-z6.pmtiles", 6, "webp")
    tiny_pack(folder / "seabed-z7.pmtiles", 7, "webp")
    tiny_pack(folder / "terrain-z8.pmtiles", 8, "webp")
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    rows = await rows_of(client)
    assert (rows[SEABED]["state"], rows[SEABED]["in_use"]) == ("installed", True)
    assert (rows["seabed-z6"]["state"], rows["seabed-z6"]["in_use"]) == ("installed", False)
    assert rows["terrain-z8"]["in_use"] is True
    assert rows[SEABED]["resumable"] is True and rows["terrain-z8"]["resumable"] is False
    assert rows[SEABED]["paused_bytes"] is None and rows[SEABED]["group"] == "sea"
    state = await (await client.get("/api/state")).json()
    assert {pack["id"]: pack["kind"] for pack in state["packs"]}[SEABED] == "seabed"


# ----------------------------------------------- the download, against stand-ins


async def test_the_seabed_is_downloaded_in_ranges_converted_and_installed(start, home, source_coop):
    ready_home(home)
    client = await live_seabed(start, source_coop)
    ws = await open_ws(client)
    status, body = await answer(await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client)))
    assert status == 202 and body["job"]["can_pause"] is True
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done", job
    assert job["line"] == "SUCCESS" and job["can_pause"] is False
    steps = [one["step"] for one in seen]
    assert "Converting" in steps or "Installing" in steps
    installed = home / "packs" / "seabed-z7.pmtiles"
    header = load_tool().read_header(installed)
    assert (header["type"], header["maxzoom"]) == ("webp", 1)
    # The download and its note are gone, and nothing of the conversion is left.
    assert files(home) == INSTALLED
    sidecar = json.loads((home / "packs" / "seabed-z7.json").read_text(encoding="utf-8"))
    assert sidecar["catalog"] == SEABED and sidecar["source"] == "gebco" and sidecar["build"] == "20260712"
    assert str(home) not in json.dumps(sidecar)
    # Only GETs with ranges: the two files' first 256 kB, then runs of tiles, each guarded by its ETag;
    # one connection at a time, with a plain User-Agent naming the app and its public home.
    gets = source_coop.gets()
    assert [one["method"] for one in source_coop.requests] == ["GET"] * len(gets)
    assert [(one["path"], one["range"]) for one in gets[:2]] == [(GRID_PATH, "bytes=0-262143"),
                                                                 (MASK_PATH, "bytes=0-262143")]
    assert all(one["range"] and one["if_range"] == source_coop.etags[one["path"]] for one in gets[2:])
    assert {one["path"] for one in gets[2:]} == {GRID_PATH, MASK_PATH}
    assert all(one["agent"] == AGENT for one in source_coop.requests)
    # Only the full-size level's tiles are asked for, never the smaller copy's.
    tool = load_tool()
    grid = tool.cogtiff.read_layers(FILES[GRID_PATH][:262144])
    small_copy = range(min(grid[1].offsets), max(grid[1].offsets))
    for one in gets[2:]:
        if one["path"] == GRID_PATH:
            first = int(one["range"][6:].split("-")[0])
            assert first not in small_copy
    message = await next_message(ws, "packs")
    assert {pack["id"]: pack["kind"] for pack in message["packs"]} == {SEABED: "seabed", "world-z5": "basemap"}
    rows = await rows_of(client)
    assert (rows[SEABED]["state"], rows[SEABED]["in_use"]) == ("installed", True)
    await ws.close()


async def test_the_small_seabed_reads_the_smaller_copy(home, source_coop):
    ready_home(home)
    done = await asyncio.to_thread(run_tool, home, source_coop, pack="seabed-z6")
    assert done.returncode == 0, done.stdout
    tool = load_tool()
    grid = tool.cogtiff.read_layers(FILES[GRID_PATH][:262144])
    full_size = range(min(grid[0].offsets), max(grid[0].offsets) + 1)
    asked = [int(one["range"][6:].split("-")[0]) for one in source_coop.gets()[2:] if one["path"] == GRID_PATH]
    assert asked and not any(first in full_size for first in asked)
    assert files(home, "seabed-z6") == ["seabed-z6.json", "seabed-z6.pmtiles"]


async def test_the_tool_by_hand_says_every_step_and_measures_with_two_small_reads(home, source_coop):
    ready_home(home)
    done = await asyncio.to_thread(run_tool, home, source_coop, "--dry-run")
    assert done.returncode == 0 and "SUCCESS: dry run only" in done.stdout, done.stdout
    assert [one["range"] for one in source_coop.requests] == ["bytes=0-262143", "bytes=0-262143"]
    assert files(home) == []
    assert "GEBCO grid of 20260712:" in done.stdout and "ranges of two files" in done.stdout
    done = await asyncio.to_thread(run_tool, home, source_coop, "--progress")
    assert done.returncode == 0, done.stdout
    steps = []
    for line in done.stdout.splitlines():
        if line.startswith("@progress ") and line.split(" ", 3)[3] not in steps:
            steps.append(line.split(" ", 3)[3])
    assert steps == ["Measuring", "Checking the disk", "Downloading", "Checking", "Converting", "Installing"]
    assert done.stdout.rstrip().endswith("SUCCESS")
    assert files(home) == INSTALLED


async def test_pause_keeps_the_download_and_resume_carries_on_from_there_with_if_range(start, home, source_coop):
    ready_home(home)
    source_coop.slow = True
    client = await live_seabed(start, source_coop)
    await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))
    paused = await pause_while_downloading(client)
    assert (paused["state"], paused["line"], paused["can_pause"]) == ("paused", PAUSED_LINE, False)
    # Kept: the download so far and its note (the files' addresses, ETags and sizes, the ranges, the bytes).
    part = home / "packs" / "seabed-z7.source.part"
    note = note_of(home)
    have = part.stat().st_size
    assert 0 < have < note["size"]
    assert note["files"]["grid"]["url"] == source_coop.base + GRID_PATH.lstrip("/")
    assert note["files"]["grid"]["etag"] == source_coop.etags[GRID_PATH]
    assert note["files"]["mask"]["size"] == len(FILES[MASK_PATH])
    assert note["size"] == sum(end - start for _part, start, end in note["segments"])
    assert note["segments"][:2] == [["grid", 0, 262144], ["mask", 0, len(FILES[MASK_PATH])]]
    assert str(home) not in json.dumps(note)
    rows = await rows_of(client)
    assert rows[SEABED]["state"] == "paused" and rows[SEABED]["paused_bytes"] == have
    assert rows[SEABED]["paused_total"] == note["size"] and rows[SEABED]["blocked"] is None
    # Download is refused while paused: Resume or Cancel.
    assert await answer(await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))) == \
        (409, {"error": SAID_PAUSED})
    source_coop.slow = False
    before = len(source_coop.requests)
    status, body = await answer(await client.post("/api/maps/download/resume", json={"id": SEABED},
                                                  headers=page(client)))
    assert status == 202 and body["job"]["state"] == "running" and body["job"]["done"] == have
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "done", job
    # Two HEADs (the files still the same?), then on from the byte the download stopped at.
    after = source_coop.requests[before:]
    assert [one["method"] for one in after[:2]] == ["HEAD", "HEAD"]
    resumed = after[2]
    before_bytes = 0
    for _part, start, end in note["segments"]:
        if before_bytes + (end - start) > have:
            assert resumed["range"] == f"bytes={start + have - before_bytes}-{end - 1}"
            break
        before_bytes += end - start
    assert resumed["if_range"] in source_coop.etags.values()
    assert files(home) == INSTALLED


async def test_a_download_kept_when_the_app_closed_resumes_after_a_restart(home, source_coop):
    ready_home(home)
    source_coop.slow = True
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    jobs.base_url, jobs.convert_maxzoom, jobs.test_free_bytes = source_coop.base, 1, 500 * GB
    job = jobs.start(mapcatalog.entry(SEABED))
    await until(lambda: job.step == "Downloading" and job.done > 600_000, timeout=30)
    await jobs.stop()                                      # the app closes
    assert (job.state, job.line) == ("paused", CLOSED_PAUSED_LINE)
    part = home / "packs" / "seabed-z7.source.part"
    have = part.stat().st_size
    assert have > 0 and (home / "packs" / "seabed-z7.download.json").is_file()
    # The next start: the download is kept (the half-made conversion files are not).
    (home / "packs" / "seabed-z7.tiles.part").write_bytes(b"made up")
    (home / "packs" / "seabed-z7.pmtiles.part").write_bytes(b"made up")
    again = MapJobs(home, "live", scrub=lambda text: text)
    assert sorted(again.clean_left_parts()) == ["seabed-z7.pmtiles.part", "seabed-z7.tiles.part"]
    assert again.paused(mapcatalog.entry(SEABED)) == {"done": have, "total": note_of(home)["size"]}
    again.base_url, again.convert_maxzoom, again.test_free_bytes = source_coop.base, 1, 500 * GB
    source_coop.slow = False
    before = len(source_coop.requests)
    resumed = again.start(mapcatalog.entry(SEABED), resume=True)
    assert resumed.done == have
    await until(lambda: resumed.state != "running", timeout=60)
    assert resumed.state == "done", resumed.line
    later = source_coop.requests[before:]
    assert [one["method"] for one in later[:3]] == ["HEAD", "HEAD", "GET"]
    assert later[2]["range"] != "bytes=0-262143" and later[2]["if_range"] is not None
    assert files(home) == INSTALLED


def paused_note(home, host, have=400_000) -> dict:
    """A download paused after `have` bytes, as the tool leaves it, written straight into the data folder."""
    tool = load_tool()
    segments, prefixes, info = [], {}, {}
    for part, path in (("grid", GRID_PATH), ("mask", MASK_PATH)):
        data = FILES[path]
        prefixes[part] = data[:262144]
        info[part] = {"url": host.base + path.lstrip("/"), "etag": host.etags[path], "modified": MODIFIED,
                      "size": len(data)}
        segments.append([part, 0, len(prefixes[part])])
    blob = bytearray(prefixes["grid"] + prefixes["mask"])
    for part, path in (("grid", GRID_PATH), ("mask", MASK_PATH)):
        layer = tool.cogtiff.read_layers(FILES[path][:262144])[0]
        for start, end in tool.cogtiff.plan_runs(layer.offsets, layer.counts):
            segments.append([part, start, end])
            blob += FILES[path][start:end]
    note = {"id": SEABED, "level": 0, "files": info, "segments": segments, "size": len(blob), "done": have,
            "segments_done": 0}
    (home / "packs" / "seabed-z7.source.part").write_bytes(bytes(blob[:have]))
    (home / "packs" / "seabed-z7.download.json").write_text(json.dumps(note), encoding="utf-8")
    return note


async def test_files_changed_on_the_server_start_again_from_zero_and_say_so(home, source_coop):
    ready_home(home)
    # Paused before the files changed: the HEADs show other ETags.
    paused_note(home, source_coop)
    source_coop.change()
    done = await asyncio.to_thread(run_tool, home, source_coop, "--resume")
    assert done.returncode == 0, done.stdout
    assert ("The files on the map's server have changed since the download began: starting again from zero."
            in done.stdout)
    gets = source_coop.gets()
    assert [one["range"] for one in gets[:2]] == ["bytes=0-262143", "bytes=0-262143"]
    assert all(one["if_range"] in source_coop.etags.values() for one in gets[2:])
    assert files(home) == INSTALLED
    # Changed between the HEADs and the GETs: If-Range brings the whole file (200), never glued on; the
    # download starts again from zero with the new ETags.
    for name in INSTALLED:
        (home / "packs" / name).unlink()
    source_coop.requests.clear()
    paused_note(home, source_coop)
    source_coop.get_etag_suffix = "-newer"
    done = await asyncio.to_thread(run_tool, home, source_coop, "--resume")
    assert done.returncode == 0, done.stdout
    assert "Resuming at" in done.stdout
    assert ("The files on the map's server have changed since the download began: starting again from zero."
            in done.stdout)
    gets = source_coop.gets()
    assert gets[0]["if_range"] == source_coop.etags[GRID_PATH]                  # the old ETag: answered whole
    assert [one["range"] for one in gets[1:3]] == ["bytes=0-262143", "bytes=0-262143"]
    assert all(one["if_range"].endswith('-newer"') for one in gets[3:])
    assert files(home) == INSTALLED


async def test_a_refusal_on_resume_pauses_and_keeps_what_arrived(home, source_coop):
    ready_home(home)
    paused_note(home, source_coop)
    source_coop.refuse_ranges = True
    done = await asyncio.to_thread(run_tool, home, source_coop, "--resume")
    assert done.returncode == 3, done.stdout
    assert "HTTP 403" in done.stdout and "press Resume" in done.stdout
    assert (home / "packs" / "seabed-z7.source.part").stat().st_size == 400_000
    assert files(home) == PAUSED_FILES
    source_coop.refuse_ranges = False
    done = await asyncio.to_thread(run_tool, home, source_coop, "--resume")
    assert done.returncode == 0, done.stdout
    assert files(home) == INSTALLED


async def test_a_pause_before_anything_arrived_leaves_nothing_to_resume(home, source_coop):
    ready_home(home)
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    jobs.base_url, jobs.convert_maxzoom, jobs.test_free_bytes = source_coop.base, 1, 500 * GB
    job = jobs.start(mapcatalog.entry(SEABED))
    job.pausing = True
    await jobs.stop()                                      # stopped at once, before the first GET is answered
    assert job.state in ("cancelled", "done"), job.line
    if job.state == "cancelled":
        assert job.line == "Stopped before any of the map arrived. Press Download to start again."
        assert jobs.paused(mapcatalog.entry(SEABED)) is None
        assert not (home / "packs" / "seabed-z7.download.json").exists()


def whole_paused_note(home, host) -> dict:
    """A download paused when every byte had arrived: only the conversion is left."""
    size = paused_note(home, host)["size"]
    return paused_note(home, host, have=size)


async def test_a_whole_download_converts_without_asking_the_server(home, source_coop):
    ready_home(home)
    whole_paused_note(home, source_coop)
    await source_coop.server.close()                       # offline
    done = await asyncio.to_thread(run_tool, home, source_coop, "--resume")
    assert done.returncode == 0, done.stdout
    assert "The download is complete: only the conversion is left." in done.stdout
    assert "starting again from zero" not in done.stdout and "Resuming at" not in done.stdout
    assert source_coop.requests == []
    assert files(home) == INSTALLED


async def test_a_whole_download_converts_even_if_the_files_changed_since(home, source_coop):
    ready_home(home)
    whole_paused_note(home, source_coop)
    source_coop.change()                                   # other ETags now: no matter, nothing is asked
    done = await asyncio.to_thread(run_tool, home, source_coop, "--resume")
    assert done.returncode == 0, done.stdout
    assert "The download is complete: only the conversion is left." in done.stdout
    assert "starting again from zero" not in done.stdout
    assert source_coop.requests == []
    assert files(home) == INSTALLED


async def test_a_weak_etag_asks_each_range_by_its_last_modified(home, source_coop):
    ready_home(home)
    source_coop.etags = {path: "W/" + etag for path, etag in source_coop.etags.items()}
    done = await asyncio.to_thread(run_tool, home, source_coop)
    assert done.returncode == 0, done.stdout
    assert "changed" not in done.stdout
    ranges = source_coop.gets()[2:]
    assert ranges and all(one["if_range"] == MODIFIED for one in ranges)
    assert files(home) == INSTALLED
    tool = load_tool()
    # Strong: the ETag; weak: the Last-Modified; weak without a date: none (the Content-Range's total is checked).
    assert tool.if_range({"etag": '"a"', "modified": MODIFIED}) == '"a"'
    assert tool.if_range({"etag": 'W/"a"', "modified": MODIFIED}) == MODIFIED
    assert tool.if_range({"etag": 'W/"a"', "modified": None}) is None
    assert tool.if_range({"etag": None}) is None


async def test_a_note_resume_cannot_use_shows_no_resume_and_goes_at_start(home, source_coop):
    ready_home(home)
    packs = home / "packs"
    entry = mapcatalog.entry(SEABED)
    tool = load_tool()
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    note = paused_note(home, source_coop)
    assert jobs.paused(entry) == {"done": 400_000, "total": note["size"]}
    assert tool.read_note(packs / "seabed-z7.download.json") == note
    without = {key: value for key, value in note.items() if key not in ("id", "segments")}
    for broken in ({**note, "files": None}, {**note, "segments": []}, {**note, "id": "seabed-z6"}, {**note, "level": 1},
                   {**note, "size": note["size"] + 1}, {**note, "files": {"grid": {}}}, without,
                   {**note, "files": {"grid": note["files"]["grid"], "other": note["files"]["mask"]}},
                   {**note, "files": {**note["files"], "mask": {**note["files"]["mask"], "size": None}}},
                   {key: value for key, value in note.items() if key != "level"}):
        (packs / "seabed-z7.download.json").write_text(json.dumps(broken), encoding="utf-8")
        # One rule: the engine shows no Resume for what the tool would not resume.
        assert jobs.paused(entry) is None, broken
        assert not mapcatalog.note_fits(tool.read_note(packs / "seabed-z7.download.json"), entry), broken
    assert sorted(jobs.clean_left_parts()) == PAUSED_FILES
    # A download whose note never was written (a crash between the two) goes at start too.
    (packs / "seabed-z7.source.part").write_bytes(b"x" * 1000)
    assert jobs.paused(entry) is None
    assert jobs.clean_left_parts() == ["seabed-z7.source.part"]
    assert files(home) == []


def test_a_download_left_beside_an_installed_seabed_goes_at_start(home):
    ready_home(home)
    packs = home / "packs"
    installed = packs / "seabed-z7.pmtiles"
    installed.write_bytes(b"made up")
    (packs / "seabed-z7.source.part").write_bytes(b"x" * 1000)
    (packs / "seabed-z7.download.json").write_text("{}", encoding="utf-8")
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    assert sorted(jobs.clean_left_parts()) == PAUSED_FILES
    assert installed.is_file()


async def test_without_resume_an_old_download_is_thrown_away(home, source_coop):
    ready_home(home)
    (home / "packs" / "seabed-z7.source.part").write_bytes(b"x" * 1000)
    done = await asyncio.to_thread(run_tool, home, source_coop)
    assert done.returncode == 0, done.stdout
    assert "An unfinished download of this map was thrown away: starting from zero" in done.stdout
    assert source_coop.gets()[0]["range"] == "bytes=0-262143"
    assert files(home) == INSTALLED


async def test_a_dropped_connection_is_tried_again_three_times_then_the_download_pauses(start, home, source_coop):
    ready_home(home)
    source_coop.drops = 2
    done = await asyncio.to_thread(run_tool, home, source_coop)
    assert done.returncode == 0, done.stdout
    assert "try 1 of 3." in done.stdout and "try 2 of 3." in done.stdout and "try 3 of 3" not in done.stdout
    assert files(home) == INSTALLED
    # Dropped every time: after three more tries it pauses, with the reason, and keeps what arrived.
    for name in INSTALLED:
        (home / "packs" / name).unlink()
    source_coop.drops = 99
    client = await live_seabed(start, source_coop)
    await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "paused", job
    assert job["line"].startswith("PAUSED: the connection to the map's server dropped 4 times, at ")
    assert job["line"].endswith("; press Resume to carry on")
    assert "Waiting to try again" in [one["step"] for one in seen]
    assert files(home) == PAUSED_FILES
    rows = await rows_of(client)
    assert rows[SEABED]["state"] == "paused" and rows[SEABED]["paused_bytes"] > 0
    # Resume, now that the connection holds.
    source_coop.drops = 0
    assert (await client.post("/api/maps/download/resume", json={"id": SEABED}, headers=page(client))).status == 202
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "done", job
    assert files(home) == INSTALLED


async def test_a_file_that_is_not_the_grid_or_is_missing_fails_with_a_plain_sentence(start, home, source_coop):
    ready_home(home)
    source_coop.files[GRID_PATH] = b"PK\x03\x04" + bytes(300_000)          # not a TIFF
    client = await live_seabed(start, source_coop)
    await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert (job["state"], job["line"]) == (
        "failed", "FAILED: the map's file cannot be used (not a TIFF); nothing was converted")
    assert files(home) == []
    assert (await rows_of(client))[SEABED]["state"] == "available"
    # The TID is not the grid's size: not the grid of depths this app reads.
    source_coop.files[GRID_PATH] = FILES[GRID_PATH]
    source_coop.files[MASK_PATH] = made_up_cog(made_up_tid(made_up_depths(1024)), tile=256, levels=2)
    await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "failed" and "not the grid of depths this app reads" in job["line"]
    assert files(home) == []
    source_coop.missing = True
    await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "failed" and "HTTP 404" in job["line"]
    assert files(home) == []


async def test_cancel_throws_a_paused_download_away_and_the_routes_refuse_what_cannot_be(start, home, source_coop):
    ready_home(home)
    note = paused_note(home, source_coop, have=5000)
    client = await live_seabed(start, source_coop)
    ws = await open_ws(client)
    rows = await rows_of(client)
    assert (rows[SEABED]["state"], rows[SEABED]["paused_bytes"], rows[SEABED]["paused_total"]) == (
        "paused", 5000, note["size"])
    # Nothing runs: no pause; resume needs a paused map; unknown maps and bodies are refused.
    assert await answer(await client.post("/api/maps/download/pause", json={}, headers=page(client))) == \
        (409, {"error": "No map is downloading"})
    assert await answer(await client.post("/api/maps/download/resume", json={"id": "world-z8"},
                                          headers=page(client))) == (409, {"error": SAID_NOTHING_PAUSED})
    assert (await client.post("/api/maps/download/resume", json={"id": "nope"}, headers=page(client))).status == 400
    assert (await client.post("/api/maps/download/resume", json={"id": SEABED, "more": 1},
                              headers=page(client))).status == 400
    assert (await client.post("/api/maps/download/cancel", json={"id": "nope"}, headers=page(client))).status == 400
    # The page header and its own origin, as for every route of the library.
    assert (await client.post("/api/maps/download/pause", json={})).status in (401, 403)
    assert (await client.post("/api/maps/download/resume", json={"id": SEABED},
                              headers={"X-MAATS-Page": "1"})).status == 403
    status, body = await answer(await client.post("/api/maps/download/cancel", json={"id": SEABED},
                                                  headers=page(client)))
    assert status == 200 and body["said"] == CANCELLED_LINE
    assert files(home) == []
    await next_message(ws, "packs")
    assert (await rows_of(client))[SEABED]["state"] == "available"
    assert await answer(await client.post("/api/maps/download/cancel", json={"id": SEABED}, headers=page(client))) == \
        (409, {"error": "Nothing is downloading or paused for this map"})
    await ws.close()


async def test_the_made_up_seabed_job_pauses_and_resumes_and_a_cut_cannot_pause(start, home):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    status, body = await answer(await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client)))
    assert status == 202 and body["job"]["can_pause"] is False
    assert await answer(await client.post("/api/maps/download/pause", json={}, headers=page(client))) == \
        (409, {"error": SAID_CANNOT_PAUSE})
    await client.post("/api/maps/download/cancel", json={}, headers=page(client))
    await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client))
    async with asyncio.timeout(20):
        while True:
            job = (await (await client.get("/api/maps/download", headers=page(client, write=False))).json())["job"]
            if job["step"] == "Downloading" and job["done"] > 0:
                break
            await asyncio.sleep(0.05)
    status, body = await answer(await client.post("/api/maps/download/pause", json={}, headers=page(client)))
    assert status == 200 and body["job"]["state"] == "paused"
    kept = body["job"]["done"]
    rows = await rows_of(client)
    assert rows[SEABED]["state"] == "paused" and rows[SEABED]["paused_bytes"] == kept > 0
    assert rows["world-z8"]["blocked"] is None             # a paused map blocks no other download
    status, body = await answer(await client.post("/api/maps/download/resume", json={"id": SEABED},
                                                  headers=page(client)))
    assert status == 202 and body["job"]["done"] == kept
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done"
    assert min(one["done"] for one in seen if one["step"] == "Downloading") >= kept
    assert "Converting" in [one["step"] for one in seen]
    assert not list((home / "packs").glob("seabed*"))      # the made-up job writes nothing


async def test_not_enough_room_for_the_conversion_is_said_before_anything_downloads(start, home):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="fake")
    room = mapcatalog.room_needed(mapcatalog.entry(SEABED)) + mapcatalog.SPARE_BYTES
    client.engine.free_space = lambda path: room - 1
    rows = await rows_of(client)
    assert rows[SEABED]["blocked"].startswith("Needs 11.") and rows[SEABED]["blocked"].endswith(" is free")
    assert rows["seabed-z6"]["blocked"] is None
    status, body = await answer(await client.post("/api/maps/download", json={"id": SEABED}, headers=page(client)))
    assert status == 507 and body["error"] == rows[SEABED]["blocked"]
