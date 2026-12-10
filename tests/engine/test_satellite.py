"""The Satellite of the Map library, engine side (docs/ARCHITECTURE.md, "Satellite (Map library)").

Every data folder is a test folder (MAATS_HOME). download.versatiles.org is a stand-in on 127.0.0.1 serving a
made-up VersaTiles file (tests/helpers/madeversatiles.py) with ranges, If-Range, ETags and HEAD; it can be
slow, drop the connection, refuse, change the file (a new ETag), or answer a range with the whole file (200),
as a server does when If-Range does not match. Every live run uses that stand-in AND a made-up free space
(engine.map_jobs.test_free_bytes, --test-free-bytes): no test needs this PC's free disk space, nothing leaves
this PC and no real map data is ever downloaded.
"""

import asyncio
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from aiohttp import web
from pmtiles.reader import MmapSource, Reader, all_tiles

from conftest import next_message, open_ws
from engine import app as app_module
from engine import mapcatalog
from engine.app import SAID_PAUSED
from engine.mapjob import CANCELLED_LINE, PAUSED_LINE
from engine.packs import list_packs, satellite_pack, seabed_pack, street_pack
from engine.protocol import MAP_STYLES
from engine.storage import windows_size
from test_maplib import GB, ROOT, answer, fill_assets, load_tool, page, wait_for_map_job
from madeversatiles import (MISSING_ZOOM, SHARED_ZOOM, layout, made_up_download, made_up_raster_pack,
                            made_up_versatiles, point_tile)
from tinypacks import tiny_pack

SATELLITE = "satellite-z10"
SMALL = "satellite-z9"
SAT_PATH = "/satellite-raster/satellite-raster.versatiles"
AGENT = "MAATS-get-pack/0.1 (+https://github.com/PastFumbler/MAATS)"
CREDIT_DETAIL = ("Imagery: VersaTiles (versatiles.org/sources) · Contains modified Copernicus Sentinel data "
                 "(Sentinel-2 Global Mosaic, CC BY 4.0) · NASA Earth Observatory (Blue Marble)")
INSTALLED = ["satellite-z10.json", "satellite-z10.pmtiles"]
PAUSED_FILES = ["satellite-z10.download.json", "satellite-z10.source.part"]
FILE, TILES = made_up_versatiles()
RANGE = re.compile(r"bytes=(\d+)-(\d*)")
WHOLE_BYTES = 50_000_000            # what a 200 answer to a range would stream: the tool must read none of it
FREE = 500 * GB


def index_offset(data: bytes) -> int:
    return int.from_bytes(data[50:58], "big")


def zoom_end(data: bytes, zoom: int) -> int:
    """The first byte after the blocks of zoom 0 to `zoom` (the made-up file keeps them in zoom order)."""
    return max(block["end"] for block in layout(data) if block["level"] <= zoom)


class VersaTiles:
    """Plays download.versatiles.org for the satellite-raster file."""

    def __init__(self, data: bytes = FILE):
        self.data = data
        self.etag = '"made-up-1-344"'
        self.requests: list[dict] = []
        self.drops = 0                     # the next n GETs of the blocks end after `drop_after` bytes
        self.drop_after = 100_000
        self.slow = False                  # 16 kB every 0.05 s
        self.missing = False               # 404
        self.refuse_ranges = False         # a GET of the blocks is answered 403
        self.change_on_index = False       # the file changes just before each read of the block index
        self.change_on_blocks = False      # the file changes just before each read of the blocks

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get(SAT_PATH, self._file)])
        return app

    def change(self):
        """A rebuilt file on the server: the same layout, another ETag."""
        self.etag = self.etag[:-1] + '-new"'

    async def _file(self, request):
        one = {"method": request.method, "range": request.headers.get("Range"),
               "if_range": request.headers.get("If-Range"), "agent": request.headers.get("User-Agent", ""),
               "sent": 0, "status": None}
        self.requests.append(one)
        if self.missing:
            raise web.HTTPNotFound()
        body = self.data
        headers = {"Accept-Ranges": "bytes", "Content-Type": "application/octet-stream",
                   "Cache-Control": "public, max-age=300"}
        if request.method == "HEAD":
            return web.Response(body=body, headers={**headers, "ETag": self.etag})
        found = RANGE.fullmatch(one["range"] or "")
        start = int(found.group(1)) if found else 0
        blocks = start not in (0, index_offset(body))
        if (self.change_on_index and start == index_offset(body)) or (self.change_on_blocks and blocks):
            self.change()
        headers["ETag"] = self.etag
        guard = one["if_range"]
        if found and (guard is None or guard == self.etag):
            end = min(len(body), int(found.group(2)) + 1) if found.group(2) else len(body)
            if start >= len(body):
                return web.Response(status=416, headers={"Content-Range": f"bytes */{len(body)}"})
            if self.refuse_ranges and blocks:
                raise web.HTTPForbidden()
            headers["Content-Range"] = f"bytes {start}-{end - 1}/{len(body)}"
            data = body[start:end]
            headers["Content-Length"] = str(len(data))
            one["status"] = 206
            reply = web.StreamResponse(status=206, headers=headers)
            await reply.prepare(request)
            if self.drops > 0 and blocks:
                self.drops -= 1
                await reply.write(data[:self.drop_after])
                one["sent"] += self.drop_after
                await asyncio.sleep(0.05)
                request.transport.close()        # the connection drops halfway
                return reply
            step = 16_384 if self.slow else 262_144
            for at in range(0, len(data), step):
                await reply.write(data[at:at + step])
                one["sent"] += len(data[at:at + step])
                if self.slow:
                    await asyncio.sleep(0.05)
            return reply
        # No range, or an If-Range that does not match: the WHOLE file, as VersaTiles' server answers (1.7 TB
        # there; here 50 MB streamed slowly). The tool must close it at once and read none of it.
        headers["Content-Length"] = str(WHOLE_BYTES)
        one["status"] = 200
        reply = web.StreamResponse(status=200, headers=headers)
        await reply.prepare(request)
        chunk = (body * (65_536 // len(body) + 1))[:65_536]
        try:
            while one["sent"] < WHOLE_BYTES:
                await reply.write(chunk)
                one["sent"] += len(chunk)
                await asyncio.sleep(0.01)
        except (ConnectionError, RuntimeError):
            pass
        return reply

    def gets(self) -> list[dict]:
        return [one for one in self.requests if one["method"] == "GET"]

    def whole(self) -> list[dict]:
        """The ranged GETs answered with the whole file (200)."""
        return [one for one in self.gets() if one["status"] == 200]


@pytest.fixture
async def versatiles(aiohttp_server):
    host = VersaTiles()
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    return host


def ready_home(home):
    """A data folder with the fonts and symbols, and a tiny street map (the satellite needs one)."""
    fill_assets(home)
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)


async def live_satellite(start, host, free=FREE):
    client = await start(source="live")
    engine = client.engine
    engine.maps_base_url = host.base
    engine.map_jobs.retry_waits = "0.05,0.05,0.05"
    engine.map_jobs.test_free_bytes = free
    engine.free_space = lambda path: free
    engine.remove_wait = 0.05
    return client


def run_tool(home, host, *arguments, waits="0.05,0.05,0.05", pack=SATELLITE, free=FREE):
    return subprocess.run(
        [sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", pack, *arguments, "--home", str(home),
         "--base-url", host.base, "--retry-waits", waits, "--test-free-bytes", str(free)],
        capture_output=True, text=True, encoding="utf-8", timeout=120)


async def rows_of(client) -> dict:
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    return {row["id"]: row for row in body["maps"]}


def files(home, prefix="satellite") -> list[str]:
    return sorted(path.name for path in (home / "packs").iterdir() if path.name.startswith(prefix))


def note_of(home) -> dict:
    return json.loads((home / "packs" / "satellite-z10.download.json").read_text(encoding="utf-8"))


def pack_tiles(path: Path) -> dict:
    with open(path, "rb") as source:
        return {(z, x, y): data for (z, x, y), data in all_tiles(MmapSource(source))}


def pack_header(path: Path) -> tuple[dict, dict]:
    with open(path, "rb") as source:
        reader = Reader(MmapSource(source))
        return reader.header(), reader.metadata()


def assert_whole_pack(path: Path, maxzoom: int):
    """Every tile of zoom 0 to maxzoom of the made-up file, byte for byte; the shared picture stored once; the
    missing tile absent; nothing deeper."""
    tiles = pack_tiles(path)
    wanted = {key: data for key, data in TILES.items() if key[0] <= maxzoom}
    assert tiles == wanted
    header, metadata = pack_header(path)
    assert header["max_zoom"] == maxzoom and header["min_zoom"] == 0 and header["clustered"] is True
    assert header["addressed_tiles_count"] == len(wanted)
    assert header["tile_contents_count"] == len(wanted) - 1          # two tiles share one picture
    cx, cy = point_tile(MISSING_ZOOM)
    assert (MISSING_ZOOM, cx + 1, cy + 1) not in tiles
    assert metadata["attribution"] == CREDIT_DETAIL and metadata["format"] == "webp"


async def pause_while_downloading(client, more_than=200_000) -> dict:
    async with asyncio.timeout(40):
        while True:
            job = (await (await client.get("/api/maps/download", headers=page(client, write=False))).json())["job"]
            if job["step"] == "Downloading" and job["done"] > more_than:
                break
            assert job["state"] == "running", job
            await asyncio.sleep(0.05)
    assert job["can_pause"] is True
    status, body = await answer(await client.post("/api/maps/download/pause", json={}, headers=page(client)))
    assert status == 200, body
    return body["job"]


# ------------------------------------------------------------- the catalogue


def test_the_satellite_entries_are_complete_read_in_ranges_and_credit_their_sources():
    entries = [one for one in mapcatalog.ENTRIES if one["kind"] == "satellite"]
    assert [one["id"] for one in entries] == [SMALL, SATELLITE]
    assert [one["id"] for one in mapcatalog.ENTRIES if one["group"] == "satellite"] == [SMALL, SATELLITE]
    assert mapcatalog.GROUPS["satellite"] == "Satellite"
    assert list(mapcatalog.GROUPS) == ["street", "satellite", "landscape", "sea", "geology"]
    small, full = entries
    assert (small["name"], full["name"]) == ("Satellite, small", "Satellite")
    assert (small["recommended"], full["recommended"]) == (False, True)
    assert (small["maxzoom"], full["maxzoom"]) == (9, 10)
    assert (small["sharp_words"], full["sharp_words"]) == ("countries and regions", "a region or a large city")
    assert (small["bytes"], full["bytes"]) == (2_849_654_091, 9_120_145_963)
    assert (windows_size(small["bytes"]), windows_size(full["bytes"])) == ("2.65 GB", "8.49 GB")
    assert small["about"] == mapcatalog.ABOUT_9 and full["about"] == mapcatalog.ABOUT_10
    assert "a region" in small["about"] and "a city" in full["about"]
    for entry in entries:
        assert (entry["tiles"], entry["tiles_also"], entry["method"]) == ("webp", ["png"], "ranges+convert")
        assert mapcatalog.can_resume(entry) and entry["ready"] is True and "level" not in entry
        assert entry["address"] == {"imagery": mapcatalog.VERSATILES_FILE}
        assert entry["etags"] == {"imagery": mapcatalog.VERSATILES_ETAG}
        assert mapcatalog.VERSATILES_FILE.split("/")[2] == "download.versatiles.org" in mapcatalog.HOSTS
        assert entry["link"] == "https://versatiles.org/sources/" and entry["link"].split("/")[2] in mapcatalog.HOSTS
        assert entry["adds"] == ["satellite"] and entry["needs"] == ["street"]
        assert entry["licence"] == "Open data (CC BY 4.0 and public domain), credit required"
        assert entry["credit"] == "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory"
        assert entry["publisher"] == "VersaTiles" and entry["sharp_to"] == entry["maxzoom"]
        assert len(entry["about"]) <= 200
        # The disk holds the download and the pack at once: exactly twice the download.
        assert entry["work_bytes"] == 2 * entry["bytes"]
        assert mapcatalog.room_needed(entry) == entry["work_bytes"] >= entry["bytes"] + entry["kept_bytes"]
    assert mapcatalog.SATELLITE_CREDIT_DETAIL == CREDIT_DETAIL
    assert mapcatalog.SATELLITE_GROW_LIMIT == 1.25
    assert mapcatalog.download_name(SATELLITE) == "satellite-z10.source.part"
    # The street maps add only Operations now (the Dark, Light and Neon looks were taken out).
    assert all(one["adds"] == ["ops"] for one in mapcatalog.ENTRIES if one["group"] == "street")
    assert MAP_STYLES == ("ops", "satellite", "terrain", "seabed")
    # The tool reads the very same catalogue and takes --pack satellite-z10 --resume.
    tool = load_tool()
    assert tool.mapcatalog.ENTRIES == mapcatalog.ENTRIES
    assert tool.parse_arguments(["--pack", SATELLITE, "--resume"]).resume is True


def test_only_the_download_server_is_named_never_the_tile_server():
    # tiles.versatiles.org's robots rules forbid robots: no code of the app names it (only the docs warn).
    assert "tiles.versatiles.org" not in mapcatalog.HOSTS
    for folder in ("engine", "tools", "window/src"):
        for path in (ROOT / folder).rglob("*"):
            if path.is_file() and path.suffix in (".py", ".ts", ".js", ".json", ".html"):
                assert "tiles.versatiles.org" not in path.read_text(encoding="utf-8", errors="replace"), path


# ------------------------------------------------------------------ the kinds


def test_a_satellite_pack_is_known_by_its_name_and_tile_type(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    made_up_raster_pack(folder / "satellite-z9.pmtiles", "png", 9)          # the tests' own PNG: allowed
    made_up_raster_pack(folder / "satellite-z10.pmtiles", "webp", 10)
    made_up_raster_pack(folder / "photos-z10.pmtiles", "webp", 10)          # another name: never drawn
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert (packs[SMALL]["kind"], packs[SMALL]["tiles"], packs[SMALL]["catalog"]) == ("satellite", "png", SMALL)
    assert (packs[SATELLITE]["kind"], packs[SATELLITE]["tiles"]) == ("satellite", "webp")
    assert (packs[SATELLITE]["minzoom"], packs[SATELLITE]["maxzoom"]) == (0, 10)
    assert (packs["photos-z10"]["kind"], packs["photos-z10"]["catalog"]) == ("other", None)
    # The deepest satellite is drawn; it is never the street map, nor the seabed.
    assert satellite_pack(list(packs.values()))["id"] == SATELLITE
    assert street_pack(list(packs.values()))["id"] == "world-z5"
    assert seabed_pack(list(packs.values())) is None
    # The right name, a tile type no satellite has: never drawn.
    tiny_pack(folder / "satellite-z10.pmtiles", 10, "vector")
    tiny_pack(folder / "satellite-z9.pmtiles", 9, "jpeg")
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert (packs[SATELLITE]["kind"], packs[SATELLITE]["catalog"]) == ("other", None)
    assert packs[SMALL]["kind"] == "other"
    assert satellite_pack(list(packs.values())) is None


async def test_the_deepest_satellite_is_in_use_and_listed_in_the_state(start, home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    made_up_raster_pack(folder / "satellite-z9.pmtiles", "webp", 9)
    made_up_raster_pack(folder / "satellite-z10.pmtiles", "webp", 10)
    client = await start(source="fake")
    rows = await rows_of(client)
    assert (rows[SATELLITE]["state"], rows[SATELLITE]["in_use"]) == ("installed", True)
    assert (rows[SMALL]["state"], rows[SMALL]["in_use"]) == ("installed", False)
    assert rows[SATELLITE]["resumable"] is True and rows[SATELLITE]["group"] == "satellite"
    assert list(rows).index(SMALL) == 5 and list(rows).index(SATELLITE) == 6
    state = await (await client.get("/api/state")).json()
    kinds = {pack["id"]: pack["kind"] for pack in state["packs"]}
    assert kinds[SATELLITE] == "satellite" and kinds[SMALL] == "satellite"
    # The publisher's own page opens from the row.
    opened = []
    client.engine.open_in_browser = opened.append
    reply = await client.post("/api/open", json={"link": f"map:{SATELLITE}"}, headers=page(client))
    assert reply.status == 204 and opened == ["https://versatiles.org/sources/"]


async def test_the_satellite_needs_a_street_map(start, home):
    client = await start(source="fake")
    rows = await rows_of(client)
    assert rows[SATELLITE]["blocked"] == rows[SMALL]["blocked"] == rows["terrain-z8"]["blocked"]
    assert rows[SATELLITE]["blocked"] is not None


# ----------------------------------------------- the download, against stand-ins


async def test_the_satellite_is_downloaded_in_ranges_copied_and_installed(start, home, versatiles):
    ready_home(home)
    client = await live_satellite(start, versatiles)
    ws = await open_ws(client)
    status, body = await answer(await client.post("/api/maps/download", json={"id": SATELLITE},
                                                  headers=page(client)))
    assert status == 202 and body["job"]["can_pause"] is True
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done", job
    assert job["line"] == "SUCCESS" and job["can_pause"] is False
    steps = [one["step"] for one in seen]
    assert "Converting" in steps or "Installing" in steps
    installed = home / "packs" / "satellite-z10.pmtiles"
    assert_whole_pack(installed, 10)
    # The download and its note are gone; nothing of the conversion is left.
    assert files(home) == INSTALLED
    sidecar = json.loads((home / "packs" / "satellite-z10.json").read_text(encoding="utf-8"))
    assert sidecar["catalog"] == SATELLITE and sidecar["source"] == "versatiles" and re.fullmatch(r"\d{8}",
                                                                                                    sidecar["build"])
    assert str(home) not in json.dumps(sidecar)
    # Only GETs with ranges: the header, the block index, then the blocks, each guarded by the ETag; never a
    # byte of zoom 11 or 12; one connection at a time; the tool's own User-Agent.
    gets = versatiles.gets()
    assert [one["method"] for one in versatiles.requests] == ["GET"] * len(gets)
    offset = index_offset(FILE)
    assert [one["range"] for one in gets[:2]] == ["bytes=0-65", f"bytes={offset}-{len(FILE) - 1}"]
    assert all(one["if_range"] == versatiles.etag for one in gets[1:])
    end = zoom_end(FILE, 10)
    for one in gets[2:]:
        first, last = (int(part) for part in one["range"][6:].split("-"))
        assert last < end
    assert all(one["agent"] == AGENT for one in versatiles.requests)
    message = await next_message(ws, "packs")
    assert {pack["id"]: pack["kind"] for pack in message["packs"]} == {SATELLITE: "satellite",
                                                                        "world-z5": "basemap"}
    rows = await rows_of(client)
    assert (rows[SATELLITE]["state"], rows[SATELLITE]["in_use"]) == ("installed", True)
    # Remove works like any other map's.
    status, body = await answer(await client.delete(f"/api/maps/{SATELLITE}", headers=page(client)))
    assert status == 200 and body["said"].startswith("Removed. ")
    assert files(home) == []
    await ws.close()


async def test_the_small_satellite_asks_nothing_of_zoom_10(home, versatiles):
    ready_home(home)
    done = await asyncio.to_thread(run_tool, home, versatiles, pack=SMALL)
    assert done.returncode == 0, done.stdout
    end = zoom_end(FILE, 9)
    for one in versatiles.gets()[2:]:
        assert int(one["range"][6:].split("-")[1]) < end
    assert files(home) == ["satellite-z9.json", "satellite-z9.pmtiles"]
    assert_whole_pack(home / "packs" / "satellite-z9.pmtiles", 9)


async def test_the_tool_by_hand_says_every_step_and_measures_with_two_small_reads(home, versatiles):
    ready_home(home)
    done = await asyncio.to_thread(run_tool, home, versatiles, "--dry-run")
    assert done.returncode == 0 and "SUCCESS: dry run only" in done.stdout, done.stdout
    offset = index_offset(FILE)
    assert [one["range"] for one in versatiles.requests] == ["bytes=0-65", f"bytes={offset}-{len(FILE) - 1}"]
    assert files(home) == []
    assert "VersaTiles satellite file: " in done.stdout and "(3 ranges)" in done.stdout
    assert "copied on this PC into a map to zoom 10" in done.stdout
    # The made-up file's ETag is not the catalogue's: said, and not refused.
    assert load_tool().SAID_SAT_NEWER in done.stdout
    done = await asyncio.to_thread(run_tool, home, versatiles, "--progress")
    assert done.returncode == 0, done.stdout
    steps = []
    for line in done.stdout.splitlines():
        if line.startswith("@progress ") and line.split(" ", 3)[3] not in steps:
            steps.append(line.split(" ", 3)[3])
    assert steps == ["Measuring", "Checking the disk", "Downloading", "Checking", "Converting", "Installing"]
    assert "Copying the pictures into the map on this PC" in done.stdout
    assert done.stdout.rstrip().endswith("SUCCESS")
    assert files(home) == INSTALLED
    # The catalogue's own ETag: nothing to say.
    for name in INSTALLED:
        (home / "packs" / name).unlink()
    versatiles.etag = mapcatalog.VERSATILES_ETAG
    done = await asyncio.to_thread(run_tool, home, versatiles, "--dry-run")
    assert done.returncode == 0 and load_tool().SAID_SAT_NEWER not in done.stdout


async def test_a_file_that_grew_far_past_the_catalogue_is_refused_after_two_small_reads(home, aiohttp_server):
    ready_home(home)
    host = VersaTiles(made_up_versatiles(big_block=True)[0])
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    done = await asyncio.to_thread(run_tool, home, host)
    assert done.returncode == 1, done.stdout
    last = done.stdout.rstrip().splitlines()[-1]
    # No sizes in the sentence the row shows (the tool's are decimal, the row's the Windows way).
    assert last == ("FAILED: the satellite file on the map's server has grown by more than a quarter since this"
                    " version of the app was made; nothing was downloaded (a newer version of the app may offer it)")
    assert "against 9.12 GB when this version of the app was made" in done.stdout
    assert len(host.requests) == 2
    assert files(home) == []


async def test_pause_keeps_the_download_and_resume_carries_on_from_there_with_if_range(start, home, versatiles):
    ready_home(home)
    versatiles.slow = True
    client = await live_satellite(start, versatiles)
    await client.post("/api/maps/download", json={"id": SATELLITE}, headers=page(client))
    paused = await pause_while_downloading(client)
    assert (paused["state"], paused["line"], paused["can_pause"]) == ("paused", PAUSED_LINE, False)
    part = home / "packs" / "satellite-z10.source.part"
    note = note_of(home)
    have = part.stat().st_size
    assert 0 < have < note["size"]
    assert note["files"]["imagery"]["url"] == versatiles.base + SAT_PATH.lstrip("/")
    assert note["files"]["imagery"]["etag"] == versatiles.etag
    assert note["files"]["imagery"]["size"] == len(FILE)
    assert note["segments"][:2] == [["imagery", 0, 66], ["imagery", index_offset(FILE), len(FILE)]]
    assert note["size"] == sum(end - start for _part, start, end in note["segments"])
    assert str(home) not in json.dumps(note)
    rows = await rows_of(client)
    assert rows[SATELLITE]["state"] == "paused" and rows[SATELLITE]["paused_bytes"] == have
    assert rows[SATELLITE]["paused_total"] == note["size"] and rows[SATELLITE]["blocked"] is None
    assert await answer(await client.post("/api/maps/download", json={"id": SATELLITE}, headers=page(client))) == \
        (409, {"error": SAID_PAUSED})
    versatiles.slow = False
    before = len(versatiles.requests)
    status, body = await answer(await client.post("/api/maps/download/resume", json={"id": SATELLITE},
                                                  headers=page(client)))
    assert status == 202 and body["job"]["done"] == have
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "done", job
    # One HEAD (the file still the same?), then on from the byte the download stopped at, with If-Range.
    after = versatiles.requests[before:]
    assert after[0]["method"] == "HEAD"
    resumed = after[1]
    before_bytes = 0
    for _part, start, end in note["segments"]:
        if before_bytes + (end - start) > have:
            assert resumed["range"] == f"bytes={start + have - before_bytes}-{end - 1}"
            break
        before_bytes += end - start
    assert resumed["if_range"] == versatiles.etag
    assert files(home) == INSTALLED
    # The same pack as a download never paused.
    assert_whole_pack(home / "packs" / "satellite-z10.pmtiles", 10)


def paused_download(home, host, have=300_000) -> dict:
    """A download paused after `have` bytes, as the tool leaves it, written straight into the data folder."""
    return made_up_download(home / "packs", FILE, 10, have=have, url=host.base + SAT_PATH.lstrip("/"),
                            etag=host.etag)[2]


async def test_a_file_changed_while_paused_or_during_the_download_starts_again_from_zero(home, versatiles):
    ready_home(home)
    paused_download(home, versatiles)
    versatiles.change()                          # the HEAD shows another ETag
    done = await asyncio.to_thread(run_tool, home, versatiles, "--resume")
    assert done.returncode == 0, done.stdout
    assert ("The files on the map's server have changed since the download began: starting again from zero."
            in done.stdout)
    assert [one["range"] for one in versatiles.gets()[:1]] == ["bytes=0-65"]
    assert files(home) == INSTALLED
    # Changed after the HEAD: the range is answered whole (200), never glued on, and its body never read; the
    # download starts again from zero with the new ETag.
    for name in INSTALLED:
        (home / "packs" / name).unlink()
    versatiles.requests.clear()
    paused_download(home, versatiles)
    versatiles.change_on_blocks = True
    old = versatiles.etag
    done = await asyncio.to_thread(run_tool, home, versatiles, "--resume")
    # It changes on every read of the blocks: three times, then a plain sentence, and nothing is kept.
    assert done.returncode == 1, done.stdout
    assert "Resuming at" in done.stdout
    assert done.stdout.rstrip().splitlines()[-1] == ("FAILED: the map's files kept changing on the server while"
                                                     " they were downloaded; press Download to try again later")
    # Each answered whole after a guard that no longer matched; the tool read none of it (the stand-in could
    # send at most a little before the connection was closed).
    assert len(versatiles.whole()) == 3 and versatiles.whole()[0]["if_range"] == old
    assert all(one["sent"] < 1_000_000 for one in versatiles.whole())
    assert files(home) == []
    # Changed once only during the download: starts again and finishes.
    versatiles.requests.clear()
    calls = {"n": 0}
    real_change = versatiles.change

    def once():
        calls["n"] += 1
        if calls["n"] == 1:
            real_change()
    versatiles.change = once
    done = await asyncio.to_thread(run_tool, home, versatiles)
    assert done.returncode == 0, done.stdout
    assert "starting again from zero" in done.stdout
    assert len(versatiles.whole()) == 1 and all(one["sent"] < 1_000_000 for one in versatiles.whole())
    assert files(home) == INSTALLED


async def test_a_file_changed_while_paused_and_now_unreadable_keeps_nothing(home, versatiles):
    """The download that can never be used is thrown away at once: no Resume stays offered for it."""
    ready_home(home)
    paused_download(home, versatiles)
    versatiles.change()
    versatiles.data = made_up_versatiles(packing=1)[0]
    done = await asyncio.to_thread(run_tool, home, versatiles, "--resume")
    assert done.returncode == 1, done.stdout
    assert done.stdout.rstrip().splitlines()[-1] == "FAILED: " + load_tool().SAID_SAT_LAYOUT
    assert files(home) == []


async def test_a_change_between_the_two_small_reads_is_measured_again_never_read_whole(home, versatiles):
    ready_home(home)
    versatiles.change_on_index = True                   # it changes every time: given up after three
    done = await asyncio.to_thread(run_tool, home, versatiles)
    assert done.returncode == 1, done.stdout
    assert done.stdout.rstrip().splitlines()[-1] == "FAILED: " + load_tool().SAID_SAT_CHANGING
    assert len(versatiles.gets()) == 6 and len(versatiles.whole()) == 3
    assert all(one["sent"] < 1_000_000 for one in versatiles.whole())
    assert files(home) == []


@pytest.mark.parametrize("variant", [{"magic": b"versatiles_v01"}, {"tile_format": 0x10}, {"packing": 1},
                                     {"maxzoom_in_file": 8}])
async def test_a_file_this_app_cannot_read_fails_with_a_plain_sentence(home, aiohttp_server, variant):
    ready_home(home)
    host = VersaTiles(made_up_versatiles(**variant)[0])
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    done = await asyncio.to_thread(run_tool, home, host)
    assert done.returncode == 1, done.stdout
    assert done.stdout.rstrip().splitlines()[-1] == "FAILED: " + load_tool().SAID_SAT_LAYOUT
    assert files(home) == []
    assert len(host.requests) <= 2


async def test_a_gap_between_two_zooms_gives_two_long_ranges_and_a_whole_pack(home, aiohttp_server):
    ready_home(home)
    data, _tiles = made_up_versatiles(gap_before=10)
    host = VersaTiles(data)
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    done = await asyncio.to_thread(run_tool, home, host, "--dry-run")
    assert "(4 ranges)" in done.stdout, done.stdout
    done = await asyncio.to_thread(run_tool, home, host)
    assert done.returncode == 0, done.stdout
    assert len(host.gets()) == 2 + 2 + 2           # two measures of two reads; two runs
    assert_whole_pack(home / "packs" / "satellite-z10.pmtiles", 10)


async def test_not_enough_room_is_said_before_any_picture_is_downloaded(start, home, versatiles, monkeypatch):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="fake")
    client.engine.free_space = lambda path: 10 * GB
    rows = await rows_of(client)
    assert rows[SATELLITE]["blocked"] == "Needs 21.6 GB free; only 9.31 GB is free"
    assert rows[SMALL]["blocked"] == "Needs 9.96 GB free; only 9.31 GB is free"
    status, body = await answer(await client.post("/api/maps/download", json={"id": SATELLITE},
                                                  headers=page(client)))
    assert status == 507 and body["error"] == rows[SATELLITE]["blocked"]
    client.engine.free_space = lambda path: 11 * GB
    rows = await rows_of(client)
    assert rows[SMALL]["blocked"] is None and rows[SATELLITE]["blocked"].startswith("Needs 21.6 GB free")
    # The tool by hand, told 10 GB free: its own sentence after the two small reads, before any picture.
    ready_home(home)
    done = await asyncio.to_thread(run_tool, home, versatiles, free=10 * GB)
    assert done.returncode == 1, done.stdout
    assert done.stdout.rstrip().splitlines()[-1].startswith("FAILED: not enough disk space: the map needs 18.24 GB")
    assert len(versatiles.gets()) == 2 and files(home) == []
    # Without the tests' switch the tool reads the disk the packs folder is on.
    tool = load_tool()
    tool.use_base_url(versatiles.base)
    asked = []

    def disk(path):
        asked.append(Path(path))
        return type("Usage", (), {"free": 10 * GB})()
    monkeypatch.setattr(tool.shutil, "disk_usage", disk)
    with pytest.raises(tool.Failure, match="not enough disk space"):
        await asyncio.to_thread(tool.fetch_ranges, home, mapcatalog.entry(SATELLITE), False, False)
    assert asked == [home / "packs"]


async def test_a_dropped_connection_is_tried_again_three_times_then_the_download_pauses(start, home, versatiles):
    ready_home(home)
    versatiles.drops = 2
    done = await asyncio.to_thread(run_tool, home, versatiles)
    assert done.returncode == 0, done.stdout
    assert "try 1 of 3." in done.stdout and "try 2 of 3." in done.stdout and "try 3 of 3" not in done.stdout
    assert files(home) == INSTALLED
    for name in INSTALLED:
        (home / "packs" / name).unlink()
    versatiles.drops = 99
    client = await live_satellite(start, versatiles)
    ws = await open_ws(client)
    await client.post("/api/maps/download", json={"id": SATELLITE}, headers=page(client))
    job, _seen = await wait_for_map_job(client)
    assert job["state"] == "paused", job
    assert job["line"].startswith("PAUSED: the connection to the map's server dropped 4 times, at ")
    assert files(home) == PAUSED_FILES
    # Cancel of a paused download throws it away.
    status, body = await answer(await client.post("/api/maps/download/cancel", json={"id": SATELLITE},
                                                  headers=page(client)))
    assert status == 200 and body["said"] == CANCELLED_LINE
    assert files(home) == []
    await next_message(ws, "packs")
    assert (await rows_of(client))[SATELLITE]["state"] == "available"
    await ws.close()


async def test_drops_after_real_progress_never_pause_a_long_download(home, versatiles):
    """An attempt that brought GOOD_ATTEMPT_BYTES starts the tries afresh: more than four drops inside one long
    range still end in a whole pack (the real satellite's pictures come in one range of several GB)."""
    ready_home(home)
    tool = load_tool()
    tool.use_base_url(versatiles.base)
    tool.RETRY_WAITS = (0.05, 0.05, 0.05)
    tool.TEST_FREE_BYTES = FREE
    tool.GOOD_ATTEMPT_BYTES = versatiles.drop_after // 2
    versatiles.drops = 6
    await asyncio.to_thread(tool.fetch_ranges, home, mapcatalog.entry(SATELLITE), False, False)
    assert versatiles.drops == 0
    assert files(home) == INSTALLED
    assert_whole_pack(home / "packs" / "satellite-z10.pmtiles", 10)


async def test_a_refusal_on_resume_pauses_and_keeps_what_arrived(home, versatiles):
    ready_home(home)
    paused_download(home, versatiles)
    versatiles.refuse_ranges = True
    done = await asyncio.to_thread(run_tool, home, versatiles, "--resume")
    assert done.returncode == 3, done.stdout
    assert "HTTP 403" in done.stdout and "press Resume" in done.stdout
    assert files(home) == PAUSED_FILES
    versatiles.refuse_ranges = False
    done = await asyncio.to_thread(run_tool, home, versatiles, "--resume")
    assert done.returncode == 0, done.stdout
    assert files(home) == INSTALLED


async def test_a_whole_download_converts_without_asking_the_server(home, versatiles):
    ready_home(home)
    made_up_download(home / "packs", FILE, 10, url=versatiles.base + SAT_PATH.lstrip("/"), etag=versatiles.etag)
    await versatiles.server.close()                      # offline
    done = await asyncio.to_thread(run_tool, home, versatiles, "--resume")
    assert done.returncode == 0, done.stdout
    assert "The download is complete: only the conversion is left." in done.stdout
    assert versatiles.requests == []
    assert files(home) == INSTALLED


async def test_the_made_up_satellite_job_pauses_and_resumes_and_writes_nothing(start, home):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="fake")
    await client.post("/api/maps/download", json={"id": SATELLITE}, headers=page(client))
    async with asyncio.timeout(20):
        while True:
            job = (await (await client.get("/api/maps/download", headers=page(client, write=False))).json())["job"]
            if job["step"] == "Downloading" and job["done"] > 0:
                break
            await asyncio.sleep(0.05)
    assert job["can_pause"] is True
    status, body = await answer(await client.post("/api/maps/download/pause", json={}, headers=page(client)))
    assert status == 200 and body["job"]["state"] == "paused"
    kept = body["job"]["done"]
    rows = await rows_of(client)
    assert rows[SATELLITE]["state"] == "paused" and rows[SATELLITE]["paused_bytes"] == kept > 0
    status, body = await answer(await client.post("/api/maps/download/resume", json={"id": SATELLITE},
                                                  headers=page(client)))
    assert status == 202 and body["job"]["done"] == kept
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done"
    assert "Converting" in [one["step"] for one in seen]
    assert not list((home / "packs").glob("satellite*"))


# ---------------------------------------------- the made-up free space (--source fake)


async def test_the_made_up_engine_reports_a_made_up_free_space_never_the_disk(start, home, monkeypatch):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    asked = []
    monkeypatch.setattr(app_module.shutil, "disk_usage", lambda path: asked.append(path))
    monkeypatch.delenv("MAATS_FAKE_FREE_BYTES", raising=False)
    client = await start(source="fake")
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    assert body["free"] == 2_000_000_000_000 and windows_size(body["free"]) == "1.81 TB"
    assert body["spare"] == 5_000_000_000
    assert all(row["blocked"] is None for row in body["maps"] if row["state"] == "available")
    # The tests choose it, read on every answer.
    monkeypatch.setenv("MAATS_FAKE_FREE_BYTES", "10000000000")
    rows = await rows_of(client)
    assert rows[SATELLITE]["blocked"] == "Needs 21.6 GB free; only 9.31 GB is free"
    for odd in ("12x", "", "-5", "1" * 17, "\u00b2"):
        monkeypatch.setenv("MAATS_FAKE_FREE_BYTES", odd)
        body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
        assert body["free"] == 2_000_000_000_000, odd
    assert asked == []
