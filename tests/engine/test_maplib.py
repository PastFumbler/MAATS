"""The Map library's engine side (docs/ARCHITECTURE.md, "Map library").

Every data folder is a test folder (MAATS_HOME). Every map is a tiny made-up
PMTiles file (tests/helpers/tinypacks.py), the build host is a stand-in on
127.0.0.1 and pmtiles is a stand-in script (tests/helpers/standin_pmtiles.py):
nothing leaves this PC and no real map is ever downloaded.
"""

import asyncio
import ctypes
import errno
import importlib.util
import io
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import zipfile
from pathlib import Path

import pytest
from aiohttp import web

from conftest import next_message, open_ws
from engine import app as app_module
from engine import mapcatalog, mapjob, packs as packs_module
from engine.mapjob import CANCELLED_KEPT_LINE, CANCELLED_LINE, CLOSED_LINE, FAKE_LINE, MapJob, MapJobs
from engine.packs import list_packs, street_pack
from engine.storage import windows_size

ROOT = Path(__file__).resolve().parent.parent.parent
HELPERS = ROOT / "tests" / "helpers"
sys.path.insert(0, str(HELPERS))
from tinypacks import tiny_pack, tiny_pack_bytes  # noqa: E402

STANDIN = HELPERS / "standin_pmtiles.py"
BUILD = "20261203"
GB = 1_000_000_000


def page(client, write=True) -> dict:
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


async def answer(reply) -> tuple[int, dict]:
    text = await reply.text()
    return reply.status, json.loads(text) if text else {}


def load_tool():
    spec = importlib.util.spec_from_file_location("get_pack_under_test", ROOT / "tools" / "get_pack.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fill_assets(home: Path) -> None:
    """Every font and symbol file the tool wants, made up and tiny: the tool then fetches none."""
    for local in load_tool().wanted_assets().values():
        target = home / "packs" / "assets" / local
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"x")


def alive(pid: int) -> bool:
    """Whether a process still runs (without touching it)."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    handle = kernel.OpenProcess(0x1000, False, pid)          # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        code = ctypes.c_ulong()
        kernel.GetExitCodeProcess(handle, ctypes.byref(code))
        return code.value == 259                              # STILL_ACTIVE
    finally:
        kernel.CloseHandle(handle)


async def until(condition, timeout=20.0, gap=0.05):
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(gap)


# ------------------------------------------------------------ the stand-ins


class BuildHost:
    """Plays build-metadata.protomaps.dev and build.protomaps.com."""

    def __init__(self):
        self.requests: list[str] = []
        self.world = tiny_pack_bytes(15)
        self.assets: bytes | None = None      # the fonts zip; None answers 404
        self.assets_slow = False              # sends it a little at a time, for 60 s

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/builds.json", self._builds), web.get("/{name}", self._file),
                        web.get("/basemaps-assets/{name}", self._assets)])
        return app

    async def _assets(self, request):
        self.requests.append(request.path)
        if self.assets is None:
            raise web.HTTPNotFound()
        if not self.assets_slow:
            return web.Response(body=self.assets, content_type="application/zip")
        reply = web.StreamResponse(headers={"Content-Length": str(len(self.assets))})
        await reply.prepare(request)
        for at in range(0, len(self.assets), 4096):
            await reply.write(self.assets[at:at + 4096])
            await asyncio.sleep(0.5)
        return reply

    async def _builds(self, request):
        self.requests.append(request.path)
        return web.json_response([{"key": "20261202.pmtiles"}, {"key": f"{BUILD}.pmtiles"},
                                  {"key": "notes.txt"}])

    async def _file(self, request):
        self.requests.append(request.path)
        if request.match_info["name"] != f"{BUILD}.pmtiles":
            raise web.HTTPNotFound()
        body = self.world
        wanted = request.headers.get("Range", "")
        if wanted.startswith("bytes="):
            first, _, last = wanted[6:].partition("-")
            part = body[int(first):int(last) + 1 if last else None]
            return web.Response(status=206, body=part, headers={
                "Content-Range": f"bytes {first}-{int(first) + len(part) - 1}/{len(body)}"})
        return web.Response(body=body)



def assets_zip() -> bytes:
    """A made-up fonts and symbols zip with every file the tool wants (one byte each)."""
    tool = load_tool()
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w") as bundle:
        for remote in tool.wanted_assets():
            bundle.writestr(f"basemaps-assets-{tool.ASSETS_COMMIT}/{remote}", b"x")
    return held.getvalue()


@pytest.fixture
async def build_host(aiohttp_server):
    host = BuildHost()
    host.server = await aiohttp_server(host.app())
    host.base = str(host.server.make_url("/"))
    return host


@pytest.fixture
def standin(monkeypatch, tmp_path):
    """The stand-in pmtiles' behaviour, and where it writes its process id."""
    pidfile = tmp_path / "pmtiles.pid"
    monkeypatch.setenv("MAATS_STANDIN_PIDFILE", str(pidfile))
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "fast")
    monkeypatch.delenv("MAATS_STANDIN_SIZE", raising=False)
    return pidfile


async def live_maps(start, build_host, free=500 * GB):
    """An engine whose map tool asks only the stand-ins; a made-up free space."""
    client = await start(source="live")
    engine = client.engine
    engine.maps_base_url = build_host.base
    engine.maps_tool = str(STANDIN)
    engine.free_space = lambda path: free
    engine.remove_wait = 0.05
    return client


async def wait_for_map_job(client, timeout=60.0) -> tuple[dict, list[dict]]:
    seen = []
    async with asyncio.timeout(timeout):
        while True:
            body = await (await client.get("/api/maps/download", headers=page(client, write=False))).json()
            seen.append(body["job"])
            if body["job"]["state"] != "running":
                return body["job"], seen
            await asyncio.sleep(0.1)


# ------------------------------------------------ the kinds: the hidden fault


def test_only_a_vector_pack_is_a_street_map_and_a_deeper_picture_map_is_never_drawn(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_pack(folder / "satellite-z14.pmtiles", 14, "webp")
    tiny_pack(folder / "terrain-z12.pmtiles", 12, "png")
    tiny_pack(folder / "photo-z13.pmtiles", 13, "jpeg")
    tiny_pack(folder / "odd-z15.pmtiles", 15, "unknown")
    (folder / "broken.pmtiles").write_bytes(b"PMTiles\x03 but far too short")
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert set(packs) == {"world-z5", "satellite-z14", "terrain-z12", "photo-z13", "odd-z15"}
    assert {name: (pack["kind"], pack["tiles"]) for name, pack in packs.items()} == {
        "world-z5": ("basemap", "vector"), "satellite-z14": ("other", "webp"),
        "terrain-z12": ("other", "png"), "photo-z13": ("other", "jpeg"), "odd-z15": ("other", "unknown")}
    # Before the fix every one of them was a "basemap", and the deepest (a picture) was drawn.
    assert street_pack(list(packs.values()))["id"] == "world-z5"
    assert all(pack["catalog"] is None for pack in packs.values())


def test_a_catalogue_file_is_known_by_name_and_tile_type_and_its_sidecar_build_is_read(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z8.pmtiles", 8)
    tiny_pack(folder / "world-z12.pmtiles", 12, "webp")         # the right name, the wrong kind
    (folder / "world-z8.json").write_text(json.dumps({"catalog": "world-z8", "build": BUILD}), encoding="utf-8")
    (folder / "world-z12.json").write_text("not json", encoding="utf-8")
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert (packs["world-z8"]["catalog"], packs["world-z8"]["build"]) == ("world-z8", BUILD)
    assert (packs["world-z12"]["catalog"], packs["world-z12"]["build"], packs["world-z12"]["kind"]) == \
        (None, None, "other")
    # A file left out (a map being removed) is not listed at all.
    assert [pack["id"] for pack in list_packs(folder, {"world-z8.pmtiles"})] == ["world-z12"]
    # Ties: the first by file name, as the page does.
    tiny_pack(folder / "another-z8.pmtiles", 8)
    assert street_pack(list_packs(folder))["id"] == "another-z8"


async def test_the_state_and_the_window_never_get_a_picture_map_as_the_street_map(start, home):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    tiny_pack(home / "packs" / "satellite-z14.pmtiles", 14, "webp")
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    basemaps = [pack["id"] for pack in state["packs"] if pack["kind"] == "basemap"]
    assert basemaps == ["world-z5"]
    status, body = await answer(await client.get("/api/maps", headers=page(client, write=False)))
    assert status == 200
    assert [pack["id"] for pack in body["others"]] == ["satellite-z14", "world-z5"]
    assert not any(row["in_use"] for row in body["maps"])


# ------------------------------------------------------------- the catalogue


def test_the_catalogue_is_words_addresses_and_numbers_and_every_entry_is_complete():
    ids = [entry["id"] for entry in mapcatalog.ENTRIES]
    # The street maps; the satellite is checked in test_satellite.py, the terrain maps of round 2 in
    # test_terrain.py, the seabed in test_seabed.py and the tectonic plates in test_plates.py.
    assert ids == ["world-z8", "world-z10", "world-z11", "world-z12", "world-z13", "satellite-z9", "satellite-z10",
                   "terrain-z7", "terrain-z8", "terrain-z9", "seabed-z6", "seabed-z7", "plates-pb2002"]
    assert len(set(ids)) == len(ids)
    assert len({mapcatalog.file_name(one) for one in ids}) == len(ids)
    for entry in (one for one in mapcatalog.ENTRIES if one["group"] == "street"):
        assert entry["licence"] and entry["credit"] and entry["publisher"] and entry["about"]
        assert entry["link"].startswith("https://") and entry["link"].split("/")[2] in mapcatalog.HOSTS
        assert entry["bytes"] > 100_000_000 and entry["maxzoom"] == entry["sharp_to"]
        assert entry["group"] in mapcatalog.GROUPS and entry["ready"] is True
        # Operations only: the Dark, Light and Neon looks were taken out in 0.3.26.
        assert entry["adds"] == ["ops"]
        assert entry["method"] == "extract" and entry["address"] == {"protomaps": "newest"}
        assert entry["tiles"] == "vector" and entry["kind"] == "basemap"
    for address in (mapcatalog.PROTOMAPS_BUILDS, mapcatalog.PROTOMAPS_HOST):
        assert address.startswith("https://") and address.split("/")[2] in mapcatalog.HOSTS
    # The installed map of the owner's PC is "Detailed".
    assert mapcatalog.entry("world-z11")["name"] == "Detailed"
    assert mapcatalog.entry("world-z99") is None and mapcatalog.entry(None) is None
    # The tool reads the very same catalogue.
    assert load_tool().mapcatalog.ENTRIES == mapcatalog.ENTRIES


def test_sizes_are_written_as_windows_writes_them():
    assert windows_size(0) == "0 bytes" and windows_size(1) == "1 byte" and windows_size(118) == "118 bytes"
    assert windows_size(8_120_679_024) == "7.56 GB"
    assert windows_size(3_800_000_000) == "3.53 GB"
    assert windows_size(5_000_000_000) == "4.65 GB"
    assert windows_size(1_023_000) == "999 KB" and windows_size(1_024_000) == "0.97 MB"
    assert windows_size(56 * 1024 * 1024) == "56.0 MB"
    assert windows_size(36_200_000_000) == "33.7 GB"


# ------------------------------------------- progress, speed and time left


def test_progress_lines_move_the_bar_and_the_speed_comes_from_the_last_20_seconds():
    now = [100.0]
    job = MapJob(mapcatalog.entry("world-z12"), scrub=lambda text: text, clock=lambda: now[0])
    assert (job.step, job.done, job.total) == ("Starting", 0, 17_900_000_000)
    job.hear("@progress 0 0 Finding the newest map\n")
    assert job.step == "Finding the newest map" and job.total == 17_900_000_000
    job.hear("@progress 0 18000000000 Measuring")
    assert job.total == 18_000_000_000 and job.speed() is None
    job.hear("Protomaps build 20261203, whole world, zoom 0 to 12")
    assert job.line == "Protomaps build 20261203, whole world, zoom 0 to 12" and job.step == "Measuring"
    job.hear(f"@progress 0 {18 * GB} Downloading")
    now[0] += 1
    job.hear(f"@progress {10_000_000} {18 * GB} Downloading")
    assert job.speed() is None                       # less than 2 s of it
    for second in range(2, 31):
        now[0] = 100.0 + second
        job.hear(f"@progress {second * 10_000_000} {18 * GB} Downloading")
    assert job.speed() == 10_000_000                 # 10 MB a second
    assert job.left() == round((18 * GB - 300_000_000) / 10_000_000)
    # The speed follows the last 20 s only: twice as fast now.
    for second in range(31, 61):
        now[0] = 100.0 + second
        job.hear(f"@progress {300_000_000 + (second - 30) * 20_000_000} {18 * GB} Downloading")
    assert job.speed() == 20_000_000
    job.hear(f"@progress {18 * GB} {18 * GB} Checking")
    assert job.speed() is None and job.left() is None
    answer_ = job.answer()
    assert set(answer_) == {"id", "name", "state", "step", "done", "total", "speed", "left_s", "line",
                            "can_pause", "started", "ended"}
    assert answer_["can_pause"] is False and answer_["state"] == "running"


def test_time_left_waits_ten_seconds_of_downloading():
    now = [0.0]
    job = MapJob(mapcatalog.entry("world-z8"), scrub=lambda text: text, clock=lambda: now[0])
    for second in range(0, 6):
        now[0] = float(second)
        job.hear(f"@progress {second * 1_000_000} 560000000 Downloading")
    assert job.speed() == 1_000_000 and job.left() is None
    now[0] = 10.0
    job.hear("@progress 10000000 560000000 Downloading")
    assert job.left() == 550


def test_a_line_of_the_map_tool_never_shows_the_data_folder_or_a_key(home):
    from engine.placejob import PlaceJobs
    jobs = PlaceJobs(home, "live", redact=lambda text: text.replace("MADEUP-secret-key-1234567890", "[key hidden]"))
    job = MapJob(mapcatalog.entry("world-z8"), jobs.scrub)
    job.hear(f"  saved {home / 'packs' / 'world-z8.pmtiles'} (1,234 bytes) MADEUP-secret-key-1234567890")
    assert str(home) not in job.line and "MADEUP-secret" not in job.line
    assert job.line.startswith("  saved the MAATS_HOME folder") or job.line.startswith("saved the MAATS_HOME folder")
    job.hear("x" * 500)
    assert len(job.line) == 200


# ------------------------------------------------------------- the routes


async def test_every_map_route_needs_the_page_header_and_a_write_its_own_origin(start):
    client = await start(source="fake")
    for path in ("/api/maps", "/api/maps/download"):
        status, body = await answer(await client.get(path))
        assert (status, body) == (403, {"error": "not from the page"})
    writes = [("post", "/api/maps/download", {"id": "world-z8"}), ("post", "/api/maps/download/cancel", {}),
              ("post", "/api/maps/download/pause", {}), ("post", "/api/maps/download/resume", {"id": "seabed-z7"}),
              ("delete", "/api/maps/world-z8", None)]
    for method, path, body in writes:
        call = getattr(client, method)
        status, said = await answer(await call(path, json=body, headers={"X-MAATS-Page": "1"}))
        assert (status, said) == (403, {"error": "wrong origin"}), path
        status, said = await answer(await call(path, json=body))
        assert (status, said) == (403, {"error": "not from the page"}), path
    assert client.engine.map_jobs.job is None
    status, said = await answer(await client.post("/api/maps/download", data="id=world-z8",
                                                  headers=page(client)))
    assert status == 415


async def test_the_library_answer_lists_every_street_map_with_its_words(start, home):
    tiny_pack(home / "packs" / "world-z8.pmtiles", 8)
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="fake")
    client.engine.free_space = lambda path: 50 * GB
    status, body = await answer(await client.get("/api/maps", headers=page(client, write=False)))
    assert status == 200
    assert set(body) == {"maps", "others", "job", "used", "free", "spare", "folder"}
    assert body["free"] == 50 * GB and body["spare"] == 5 * GB and body["job"] is None
    assert body["folder"] == "the folder named by MAATS_HOME"
    assert body["used"] == sum(pack["bytes"] for pack in list_packs(home / "packs"))
    rows = {row["id"]: row for row in body["maps"]}
    assert list(rows) == ["world-z8", "world-z10", "world-z11", "world-z12", "world-z13", "satellite-z9",
                          "satellite-z10", "terrain-z7", "terrain-z8", "terrain-z9", "seabed-z6", "seabed-z7", "plates-pb2002"]
    basic = rows["world-z8"]
    assert set(basic) == {"id", "group", "name", "about", "sharp_to", "sharp_words", "bytes", "licence",
                          "credit", "publisher", "adds", "needs", "state", "in_use", "blocked", "installed_bytes",
                          "recommended", "resumable", "paused_bytes", "paused_total"}
    assert (basic["resumable"], basic["paused_bytes"], basic["paused_total"]) == (False, None, None)
    assert (basic["state"], basic["in_use"], basic["blocked"]) == ("installed", True, None)
    assert basic["installed_bytes"] == (home / "packs" / "world-z8.pmtiles").stat().st_size
    assert "link" not in basic                        # the address stays in the engine
    assert (rows["world-z10"]["state"], rows["world-z10"]["blocked"]) == ("available", None)
    # 50 GB free: even the biggest (36.2 GB plus the 5 GB spare) fits.
    assert rows["world-z13"]["blocked"] is None
    client.engine.free_space = lambda path: 20 * GB
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    rows = {row["id"]: row for row in body["maps"]}
    assert rows["world-z13"]["blocked"] == "Needs 38.3 GB free; only 18.6 GB is free"
    assert rows["world-z12"]["blocked"] == "Needs 21.3 GB free; only 18.6 GB is free"
    assert rows["world-z10"]["blocked"] is None
    assert [pack["id"] for pack in body["others"]] == ["world-z5"]


async def test_downloads_are_refused_with_the_engines_own_sentence(start, home):
    tiny_pack(home / "packs" / "world-z8.pmtiles", 8)
    client = await start(source="fake")
    client.engine.free_space = lambda path: 10 * GB
    post = lambda body: client.post("/api/maps/download", json=body, headers=page(client))  # noqa: E731
    assert await answer(await post({"id": "world-z99"})) == (400, {"error": "unknown map"})
    assert await answer(await post({"id": "world-z10", "also": 1})) == (400, {"error": "unknown map"})
    assert await answer(await post({})) == (400, {"error": "unknown map"})
    assert await answer(await post({"id": "world-z8"})) == (409, {"error": "Already installed"})
    assert await answer(await post({"id": "world-z12"})) == \
        (507, {"error": "Needs 21.3 GB free; only 9.31 GB is free"})
    assert client.engine.map_jobs.job is None
    none = await start(source="none")
    assert await answer(await none.post("/api/maps/download", json={"id": "world-z10"}, headers=page(none))) == \
        (409, {"error": "Nothing is downloaded with --source none"})
    body = (await answer(await none.get("/api/maps", headers=page(none, write=False))))[1]
    assert {row["blocked"] for row in body["maps"] if row["state"] == "available"} == \
        {"Nothing is downloaded with --source none"}


async def test_the_free_space_is_read_from_the_real_disk_of_the_data_folder(start, home, monkeypatch):
    # --source live (--source fake makes one up: test_satellite.py).
    client = await start(source="live")
    asked = []
    real = app_module.shutil.disk_usage

    def spy(path):
        asked.append(Path(path))
        return real(path)
    monkeypatch.setattr(app_module.shutil, "disk_usage", spy)
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    assert asked == [home / "packs"]
    assert abs(body["free"] - real(home).free) < GB
    # A packs folder that does not exist yet: its nearest folder that does.
    (home / "packs").rmdir()
    asked.clear()
    await client.get("/api/maps", headers=page(client, write=False))
    assert asked == [home]


async def test_the_made_up_job_moves_tells_the_page_and_writes_nothing(start, home):
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    ws = await open_ws(client)
    before = sorted(path.name for path in (home / "packs").iterdir())
    status, body = await answer(await client.post("/api/maps/download", json={"id": "world-z12"},
                                                  headers=page(client)))
    assert status == 202 and body["job"]["state"] == "running" and body["job"]["id"] == "world-z12"
    assert body["job"]["can_pause"] is False
    assert await answer(await client.post("/api/maps/download", json={"id": "world-z10"}, headers=page(client))) == \
        (409, {"error": "Another map is downloading"})
    rows = {row["id"]: row for row in (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]["maps"]}
    assert rows["world-z12"]["state"] == "downloading"
    assert rows["world-z10"]["blocked"] == "Another map is downloading"
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done" and job["line"] == FAKE_LINE and job["done"] == job["total"]
    steps = [one["step"] for one in seen]
    assert "Downloading" in steps and "Measuring" in steps
    assert any(one["speed"] and one["left_s"] for one in seen if one["step"] == "Downloading")
    message = await next_message(ws, "packs")
    assert message["packs"] == []
    assert sorted(path.name for path in (home / "packs").iterdir()) == before
    await ws.close()


async def test_cancel_ends_the_made_up_job(start, home):
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    assert await answer(await client.post("/api/maps/download/cancel", json={}, headers=page(client))) == \
        (409, {"error": "No map is downloading"})
    await client.post("/api/maps/download", json={"id": "world-z10"}, headers=page(client))
    status, body = await answer(await client.post("/api/maps/download/cancel", json={}, headers=page(client)))
    assert status == 200 and body["job"]["state"] == "cancelled" and body["job"]["line"] == CANCELLED_LINE
    assert body["job"]["ended"] is not None
    # Another may start at once.
    assert (await client.post("/api/maps/download", json={"id": "world-z10"}, headers=page(client))).status == 202


async def test_the_engine_opens_the_catalogues_own_link_only(start):
    client = await start(source="fake")
    opened = []
    client.engine.open_in_browser = opened.append
    reply = await client.post("/api/open", json={"link": "map:world-z12"}, headers=page(client))
    assert reply.status == 204 and opened == ["https://protomaps.com/"]
    for wrong in ("map:world-z99", "map:", "map:https://example.com/", "https://protomaps.com/"):
        reply = await client.post("/api/open", json={"link": wrong}, headers=page(client))
        assert reply.status == 400, wrong
    assert opened == ["https://protomaps.com/"]


# --------------------------------------------------------------- Remove


async def test_remove_tells_the_page_first_then_deletes_the_map_and_its_sidecar(start, home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_pack(folder / "world-z8.pmtiles", 8)
    tiny_pack(folder / "world-z10.pmtiles", 10)
    (folder / "world-z10.json").write_text(json.dumps({"catalog": "world-z10", "build": BUILD}), encoding="utf-8")
    client = await start(source="fake")
    client.engine.remove_wait = 0.3
    ws = await open_ws(client)
    deleting = client.delete("/api/maps/world-z10", headers=page(client))
    request = asyncio.ensure_future(deleting)
    message = await next_message(ws, "packs")
    # The page is told before the file goes: the street map is now the next one.
    assert [pack["id"] for pack in message["packs"]] == ["world-z5", "world-z8"]
    assert (folder / "world-z10.pmtiles").exists()
    status, body = await answer(await request)
    assert status == 200 and body["later"] is False
    assert body["said"].startswith("Removed. ") and body["said"].endswith(" freed.")
    assert not (folder / "world-z10.pmtiles").exists() and not (folder / "world-z10.json").exists()
    rows = {row["id"]: row for row in body["maps"]}
    assert rows["world-z10"]["state"] == "available" and rows["world-z8"]["in_use"] is True
    assert (folder / "world-z5.pmtiles").exists()
    await ws.close()


async def test_remove_refuses_what_it_must_not_touch(start, home, tmp_path):
    folder = home / "packs"
    tiny_pack(folder / "world-z8.pmtiles", 8)
    tiny_pack(folder / "own-z9.pmtiles", 9)
    (folder / "assets").mkdir()
    client = await start(source="fake")
    client.engine.remove_wait = 0.01
    client.engine.free_space = lambda path: 500 * GB
    delete = lambda name: client.delete(f"/api/maps/{name}", headers=page(client))  # noqa: E731
    assert await answer(await delete("own-z9")) == (400, {"error": "unknown map"})
    assert await answer(await delete("assets")) == (400, {"error": "unknown map"})
    assert await answer(await delete("..%5Cworld-z8")) == (400, {"error": "unknown map"})
    assert await answer(await delete("world-z10")) == (409, {"error": "Not installed"})
    # While that very map downloads.
    await client.post("/api/maps/download", json={"id": "world-z10"}, headers=page(client))
    tiny_pack(folder / "world-z10.pmtiles", 10)
    assert await answer(await delete("world-z10")) == (409, {"error": "This map is downloading: cancel it first."})
    await client.post("/api/maps/download/cancel", json={}, headers=page(client))
    assert (folder / "own-z9.pmtiles").exists() and (folder / "world-z8.pmtiles").exists()


async def test_remove_never_goes_through_a_link_or_a_junction(start, home, tmp_path):
    elsewhere = tmp_path / "elsewhere"
    tiny_pack(elsewhere / "world-z8.pmtiles", 8)
    # The whole packs folder a junction to another place (as a folder on another disk may be).
    (home / "packs").rmdir()
    subprocess.run(["cmd", "/c", "mklink", "/J", str(home / "packs"), str(elsewhere)],
                   check=True, capture_output=True)
    try:
        client = await start(source="fake")
        client.engine.remove_wait = 0.01
        rows = {row["id"]: row for row in (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]["maps"]}
        assert rows["world-z8"]["state"] == "installed"
        assert await answer(await client.delete("/api/maps/world-z8", headers=page(client))) == \
            (409, {"error": "This map is reached through a link: remove it by hand."})
        assert (elsewhere / "world-z8.pmtiles").exists()
    finally:
        os.rmdir(home / "packs")                      # the junction only, never what it points at
    assert (elsewhere / "world-z8.pmtiles").exists()


async def test_a_map_windows_holds_is_removed_at_the_next_start(start, home, monkeypatch):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_pack(folder / "world-z12.pmtiles", 12)
    client = await start(source="fake")
    client.engine.remove_wait = 0.01
    monkeypatch.setattr(app_module, "REMOVE_TRIES_SECONDS", 0.2)
    real_unlink = Path.unlink

    def held(self, missing_ok=False):
        if self.name == "world-z12.pmtiles":
            raise PermissionError(32, "The process cannot access the file because it is being used")
        return real_unlink(self, missing_ok=missing_ok)
    monkeypatch.setattr(Path, "unlink", held)
    status, body = await answer(await client.delete("/api/maps/world-z12", headers=page(client)))
    assert status == 200 and body["later"] is True
    assert body["said"] == "Removed when Planeteer - MAATS next starts."
    assert (folder / "remove-at-start.txt").read_text(encoding="utf-8") == "world-z12.pmtiles\n"
    rows = {row["id"]: row for row in body["maps"]}
    assert rows["world-z12"]["state"] == "removing"
    # Out of every list until then, and not downloaded again meanwhile.
    state = await (await client.get("/api/state")).json()
    assert [pack["id"] for pack in state["packs"]] == ["world-z5"]
    assert await answer(await client.delete("/api/maps/world-z12", headers=page(client))) == \
        (409, {"error": "Removed when Planeteer - MAATS next starts."})
    assert (await client.post("/api/maps/download", json={"id": "world-z12"}, headers=page(client))).status == 409
    monkeypatch.setattr(Path, "unlink", real_unlink)
    # A name the catalogue does not know is never acted on.
    with (folder / "remove-at-start.txt").open("a", encoding="utf-8") as later:
        later.write("world-z5.pmtiles\n..\\settings.json\n")
    again = await start(source="fake")
    assert not (folder / "world-z12.pmtiles").exists() and not (folder / "remove-at-start.txt").exists()
    assert (folder / "world-z5.pmtiles").exists()
    state = await (await again.get("/api/state")).json()
    assert [pack["id"] for pack in state["packs"]] == ["world-z5"]


# ----------------------------------------- the real job, against stand-ins


async def test_the_download_installs_the_map_tells_the_page_and_it_is_used(start, home, build_host, standin):
    fill_assets(home)
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await live_maps(start, build_host)
    ws = await open_ws(client)
    status, body = await answer(await client.post("/api/maps/download", json={"id": "world-z12"},
                                                  headers=page(client)))
    assert status == 202
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done", job
    assert job["line"] == "SUCCESS" and job["done"] == job["total"] == 2_500_000
    assert {one["step"] for one in seen} >= {"Installing"} or job["step"] == "Installing"
    installed = home / "packs" / "world-z12.pmtiles"
    assert installed.is_file() and not (home / "packs" / "world-z12.pmtiles.part").exists()
    assert not (home / "packs" / "download.lock").exists()
    sidecar = json.loads((home / "packs" / "world-z12.json").read_text(encoding="utf-8"))
    assert sidecar["catalog"] == "world-z12" and sidecar["build"] == BUILD and sidecar["source"] == "protomaps"
    assert str(home) not in json.dumps(sidecar)
    message = await next_message(ws, "packs")
    assert [pack["id"] for pack in message["packs"]] == ["world-z12", "world-z5"]
    assert street_pack(message["packs"])["id"] == "world-z12"
    rows = {row["id"]: row for row in (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]["maps"]}
    assert (rows["world-z12"]["state"], rows["world-z12"]["in_use"]) == ("installed", True)
    # The stand-in host was asked for the list and the newest build only.
    assert "/builds.json" in build_host.requests and f"/{BUILD}.pmtiles" in build_host.requests
    assert not any("20261202" in path for path in build_host.requests)
    await ws.close()


async def test_a_slow_download_shows_progress_and_cancel_really_ends_it(start, home, build_host, standin,
                                                                        monkeypatch):
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "slow")
    monkeypatch.setenv("MAATS_STANDIN_SIZE", "300000000")
    fill_assets(home)
    client = await live_maps(start, build_host)
    await client.post("/api/maps/download", json={"id": "world-z10"}, headers=page(client))
    seen = []
    async with asyncio.timeout(40):
        while True:
            job = (await (await client.get("/api/maps/download", headers=page(client, write=False))).json())["job"]
            seen.append(job)
            if job["step"] == "Downloading" and 0 < job["done"] < job["total"] and job["speed"]:
                break
            assert job["state"] == "running", job
            await asyncio.sleep(0.2)
    assert job["total"] == 300_000_000
    part = home / "packs" / "world-z10.pmtiles.part"
    assert part.exists() and standin.exists()
    pid = int(standin.read_text())
    assert alive(pid)
    status, body = await answer(await client.post("/api/maps/download/cancel", json={}, headers=page(client)))
    assert status == 200 and body["job"]["state"] == "cancelled" and body["job"]["line"] == CANCELLED_LINE
    await until(lambda: not alive(pid), timeout=10)
    assert not part.exists() and not (home / "packs" / "world-z10.pmtiles").exists()
    await until(lambda: not (home / "packs" / "download.lock").exists(), timeout=10)
    assert [one["step"] for one in seen][:1] != ["Downloading"]


async def test_a_cancel_at_once_is_a_cancel_even_before_the_tool_runs(home, build_host, standin):
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    jobs.base_url, jobs.tool = build_host.base, str(STANDIN)
    job = jobs.start(mapcatalog.entry("world-z8"))
    assert await jobs.cancel() is job
    assert (job.state, job.line) == ("cancelled", CANCELLED_LINE)
    assert not list((home / "packs").glob("world-z8*"))


async def test_a_failing_download_says_the_tools_own_sentence_and_keeps_nothing(start, home, build_host, standin,
                                                                                monkeypatch):
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "fail")
    fill_assets(home)
    client = await live_maps(start, build_host)
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "failed"
    assert job["line"] == ("FAILED: the download stopped before the end; press Download to start again"
                           " from zero")
    assert not list((home / "packs").glob("world-z8*"))
    # A pack of the wrong zoom is refused too.
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "badzoom")
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert (job["state"], job["line"]) == (
        "failed", "FAILED: the downloaded map was not complete and was thrown away; press Download to try again")
    assert not list((home / "packs").glob("world-z8*"))
    # A full disk, and a damaged file: each its own plain sentence, nothing kept.
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "diskfull")
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert (job["state"], job["line"]) == (
        "failed", "FAILED: the disk became full during the download; free some space, then press Download again")
    assert not list((home / "packs").glob("world-z8*"))
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "damaged")
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert (job["state"], job["line"]) == (
        "failed", "FAILED: the downloaded map was damaged and was thrown away; press Download to try again")
    assert not list((home / "packs").glob("world-z8*"))


async def test_a_download_by_hand_and_a_button_never_overlap(start, home, build_host, standin):
    fill_assets(home)
    client = await live_maps(start, build_host)
    lock = home / "packs" / "download.lock"
    held = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY)
    try:
        await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
        job, _ = await wait_for_map_job(client)
    finally:
        os.close(held)
    assert job["state"] == "failed"
    assert job["line"] == ("FAILED: another pack download is running (another window, or the tool by hand?);"
                           " let it finish, then try again")


async def test_the_app_closing_ends_the_tool_and_a_left_part_goes_at_the_next_start(home, build_host, standin,
                                                                                     monkeypatch):
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", "slow")
    fill_assets(home)
    jobs = MapJobs(home, "live", scrub=lambda text: text)
    jobs.base_url, jobs.tool = build_host.base, str(STANDIN)
    job = jobs.start(mapcatalog.entry("world-z13"))
    await until(lambda: standin.exists() and job.step == "Downloading", timeout=30)
    pid = int(standin.read_text())
    await jobs.stop()
    assert job.state == "failed" and job.line == CLOSED_LINE
    await until(lambda: not alive(pid), timeout=10)
    assert not (home / "packs" / "world-z13.pmtiles.part").exists()
    # A .part left by a crash: gone at the next start, but never while a run by hand holds the lock.
    part = home / "packs" / "world-z11.pmtiles.part"
    part.write_bytes(b"\x00" * 64)
    other = home / "packs" / "notes.part"
    other.write_bytes(b"mine")
    held = os.open(home / "packs" / "download.lock", os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY)
    try:
        assert MapJobs(home, "live", scrub=str).clean_left_parts() == []
    finally:
        os.close(held)
    assert MapJobs(home, "live", scrub=str).clean_left_parts() == ["world-z11.pmtiles.part"]
    assert not part.exists() and other.exists()


# --------------------------------------------------------- the tool by hand


def run_tool(home, build_host, *arguments, env=None):
    return subprocess.run(
        [sys.executable, str(ROOT / "tools" / "get_pack.py"), *arguments, "--home", str(home),
         "--base-url", build_host.base, "--tool", str(STANDIN)],
        capture_output=True, text=True, encoding="utf-8", env={**os.environ, **(env or {})}, timeout=60)


async def test_the_tool_by_hand_keeps_maxzoom_and_prints_progress_only_when_asked(home, build_host, standin):
    fill_assets(home)
    result = await asyncio.to_thread(run_tool, home, build_host, "--maxzoom", "9")
    assert result.returncode == 0, result.stdout
    assert result.stdout.rstrip().endswith("SUCCESS") and "@progress" not in result.stdout
    assert (home / "packs" / "world-z9.pmtiles").is_file()
    assert json.loads((home / "packs" / "world-z9.json").read_text(encoding="utf-8"))["catalog"] is None
    result = await asyncio.to_thread(run_tool, home, build_host, "--pack", "world-z8", "--progress")
    assert result.returncode == 0, result.stdout
    steps = [line.split(" ", 3)[3] for line in result.stdout.splitlines() if line.startswith("@progress ")]
    assert steps[0] == "Finding the newest map"
    assert [step for step in steps if step != "Downloading"] == [
        "Finding the newest map", "Measuring", "Checking the disk", "Checking", "Installing"]
    # Already there: said, nothing done.
    result = await asyncio.to_thread(run_tool, home, build_host, "--pack", "world-z8")
    assert "already installed" in result.stdout and result.returncode == 0
    result = await asyncio.to_thread(run_tool, home, build_host, "--pack", "world-z8", "--maxzoom", "8")
    assert result.returncode == 2 and "not both" in result.stderr
    result = await asyncio.to_thread(run_tool, home, build_host, "--dry-run", "--pack", "world-z10")
    assert result.returncode == 0 and "SUCCESS: dry run only" in result.stdout
    assert not (home / "packs" / "world-z10.pmtiles").exists()


def test_the_tool_refuses_a_base_url_that_is_not_this_pc(home):
    result = subprocess.run([sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", "world-z8",
                             "--home", str(home), "--base-url", "https://example.com/"],
                            capture_output=True, text=True, timeout=30)
    assert result.returncode == 2 and "tests only" in result.stderr


def test_the_tool_refuses_without_room_for_the_map_plus_the_spare(home, monkeypatch, capsys):
    tool = load_tool()
    tool.PROGRESS = False
    monkeypatch.setattr(tool, "newest_build", lambda: f"{BUILD}.pmtiles")
    monkeypatch.setattr(tool, "pack_size", lambda *args: 3_800_000_000)
    monkeypatch.setattr(tool.shutil, "disk_usage", lambda path: type("Usage", (), {"free": 8 * GB})())
    with pytest.raises(tool.Failure, match="not enough disk space: the pack needs 3.80 GB plus 5.00 GB spare"):
        tool.fetch_pack(home, Path("pmtiles.exe"), "world-z10", dry_run=False)
    assert not list((home / "packs").glob("world-z10*"))


def test_the_tool_turns_pmtiles_bar_into_bytes(tmp_path):
    tool = load_tool()
    log = tmp_path / "pmtiles.log"
    log.write_text("fetching chunks  45% |█████     | (1.7/3.8 GB, 11 MB/s) [2m30s:3m4s]", encoding="utf-8")
    assert tool.bar_bytes(log, 3_800_000_000) == int(1.7 / 3.8 * 3_800_000_000)
    log.write_text("\r 10% |█  | (512 kB/2.0 MB, 1 MB/s) [1s:9s]\r 50% |██ | (1.0 MB/2.0 MB, 1 MB/s) [1s:1s]",
                   encoding="utf-8")
    assert tool.bar_bytes(log, 1000) == 500
    log.write_text(" 30% |███ | (some words) [1s:2s]", encoding="utf-8")
    assert tool.bar_bytes(log, 1000) == 300
    log.write_text("nothing yet", encoding="utf-8")
    assert tool.bar_bytes(log, 1000) is None


# ------------------------------------------- found in review, and fixed


UNREACHABLE = "could not reach the map's server; check the internet connection, then press Download again"


async def job_now(client) -> dict:
    return (await (await client.get("/api/maps/download", headers=page(client, write=False))).json())["job"]


async def test_two_presses_at_the_same_moment_start_one_download_only(start, home):
    client = await start(source="fake")

    def slow_free(path):
        time.sleep(0.3)                        # the real disk may take a moment: both presses wait here
        return 500 * GB
    client.engine.free_space = slow_free
    replies = await asyncio.gather(*(client.post("/api/maps/download", json={"id": one}, headers=page(client))
                                     for one in ("world-z8", "world-z10")))
    answers = [await answer(reply) for reply in replies]
    assert sorted(status for status, _ in answers) == [202, 409], answers
    assert next(body for status, body in answers if status == 409) == {"error": "Another map is downloading"}
    started = next(body for status, body in answers if status == 202)["job"]["id"]
    # The one started is the one held: Cancel (and the app closing) reach it.
    assert client.engine.map_jobs.job.id == started
    status, body = await answer(await client.post("/api/maps/download/cancel", json={}, headers=page(client)))
    assert status == 200 and (body["job"]["id"], body["job"]["state"]) == (started, "cancelled")
    assert not client.engine.map_jobs.running


async def test_the_job_holder_never_replaces_a_running_job(home):
    jobs = MapJobs(home, "fake", scrub=str)
    first = jobs.start(mapcatalog.entry("world-z8"))
    with pytest.raises(RuntimeError):
        jobs.start(mapcatalog.entry("world-z10"))
    assert jobs.job is first
    await jobs.stop()
    assert first.state == "failed"


async def test_on_a_new_pc_the_fonts_come_before_the_map_and_their_failure_keeps_nothing(start, home, build_host,
                                                                                         standin):
    packs = home / "packs"
    client = await live_maps(start, build_host)
    # No fonts in the folder yet, and the fonts' host answers 404.
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    job, _ = await wait_for_map_job(client)
    assert (job["state"], job["step"]) == ("failed", "Fonts and symbols")
    assert job["line"] == ("FAILED: the map's server answered with an error (HTTP 404);"
                           " press Download to try again later")
    assert not list(packs.glob("world-z8*")) and not list(packs.glob("assets*"))
    rows = {row["id"]: row for row in (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]["maps"]}
    assert rows["world-z8"]["state"] == "available"
    # With the fonts there: the fonts first, then the map.
    build_host.assets = assets_zip()
    result = await asyncio.to_thread(run_tool, home, build_host, "--pack", "world-z8", "--progress")
    assert result.returncode == 0, result.stdout
    steps = [line.split(" ", 3)[3] for line in result.stdout.splitlines() if line.startswith("@progress ")]
    assert [step for step in steps if step != "Downloading"] == [
        "Finding the newest map", "Measuring", "Checking the disk", "Fonts and symbols", "Checking", "Installing"]
    assert steps.index("Fonts and symbols") < steps.index("Downloading")
    assert (packs / "world-z8.pmtiles").is_file() and (packs / "assets" / "fonts" / "OFL.txt").is_file()
    assert not (packs / "assets.zip.part").exists() and not (packs / "assets.part").exists()


async def test_a_cancel_while_the_fonts_arrive_keeps_nothing(start, home, build_host, standin):
    packs = home / "packs"
    build_host.assets, build_host.assets_slow = assets_zip(), True
    client = await live_maps(start, build_host)
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    async with asyncio.timeout(30):
        while (await job_now(client))["step"] != "Fonts and symbols":
            await asyncio.sleep(0.1)
    await until(lambda: (packs / "assets.zip.part").exists(), timeout=10)
    status, body = await answer(await client.post("/api/maps/download/cancel", json={}, headers=page(client)))
    assert status == 200 and (body["job"]["state"], body["job"]["line"]) == ("cancelled", CANCELLED_LINE)
    assert not list(packs.glob("world-z8*"))
    await until(lambda: not list(packs.glob("assets*")), timeout=10)


@pytest.mark.parametrize("mode, step, pidname", [("slowmeasure", "Measuring", "pmtiles.pid"),
                                                 ("slowverify", "Checking", "pmtiles.pid.verify")])
async def test_cancel_while_measuring_or_checking_ends_pmtiles_too(start, home, build_host, standin, monkeypatch,
                                                                   mode, step, pidname):
    monkeypatch.setenv("MAATS_STANDIN_PMTILES", mode)
    fill_assets(home)
    client = await live_maps(start, build_host)
    pidfile = standin.parent / pidname
    await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))
    async with asyncio.timeout(30):
        while not ((await job_now(client))["step"] == step and pidfile.exists()
                   and pidfile.read_text(encoding="ascii").strip().isdigit()):
            await asyncio.sleep(0.1)
    pid = int(pidfile.read_text(encoding="ascii"))
    assert alive(pid)
    status, body = await answer(await client.post("/api/maps/download/cancel", json={}, headers=page(client)))
    assert status == 200 and body["job"]["state"] == "cancelled"
    await until(lambda: not alive(pid), timeout=10)
    assert not list((home / "packs").glob("world-z8*"))


async def test_a_cancel_after_the_map_was_put_in_place_says_it_is_kept(home, monkeypatch):
    jobs = MapJobs(home, "live", scrub=str)
    final = home / "packs" / "world-z8.pmtiles"
    script = ("import pathlib, sys, time; pathlib.Path(sys.argv[1]).write_bytes(b'x');"
              " print('@progress 1 1 Installing', flush=True); time.sleep(60)")
    monkeypatch.setattr(jobs, "command", lambda job: [sys.executable, "-c", script, str(final)])
    job = jobs.start(mapcatalog.entry("world-z8"))
    await until(lambda: job.step == "Installing", timeout=20)
    assert await jobs.cancel() is job
    assert (job.state, job.line) == ("cancelled", CANCELLED_KEPT_LINE)
    assert final.is_file()


def test_half_fetched_fonts_go_at_the_next_start_but_the_installed_ones_stay(home):
    packs = home / "packs"
    (packs / "assets.zip.part").write_bytes(b"x")
    (packs / "assets.part" / "fonts").mkdir(parents=True)
    (packs / "assets.part" / "fonts" / "0-255.pbf").write_bytes(b"x")
    (packs / "assets" / "fonts").mkdir(parents=True)
    (packs / "assets" / "fonts" / "OFL.txt").write_bytes(b"x")
    assert sorted(MapJobs(home, "live", scrub=str).clean_left_parts()) == ["assets.part", "assets.zip.part"]
    assert (packs / "assets" / "fonts" / "OFL.txt").is_file()
    assert not (packs / "assets.part").exists() and not (packs / "assets.zip.part").exists()


async def test_while_a_map_is_being_removed_a_second_remove_or_a_download_hears_so(start, home):
    tiny_pack(home / "packs" / "world-z8.pmtiles", 8)
    client = await start(source="fake")
    client.engine.remove_wait = 0.5
    client.engine.free_space = lambda path: 500 * GB
    first = asyncio.ensure_future(client.delete("/api/maps/world-z8", headers=page(client)))
    await until(lambda: "world-z8.pmtiles" in client.engine._removing_now, timeout=5)
    assert await answer(await client.delete("/api/maps/world-z8", headers=page(client))) == \
        (409, {"error": "This map is being removed."})
    assert await answer(await client.post("/api/maps/download", json={"id": "world-z8"}, headers=page(client))) == \
        (409, {"error": "This map is being removed."})
    status, body = await answer(await first)
    assert status == 200 and body["said"].startswith("Removed. ")
    assert not client.engine._removing_now and not client.engine._removing


def test_the_tool_says_plainly_when_the_maps_server_cannot_be_reached(home):
    with socket.socket() as probe:              # a port on this PC that nothing listens on
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    result = subprocess.run([sys.executable, str(ROOT / "tools" / "get_pack.py"), "--pack", "world-z8",
                             "--home", str(home), "--base-url", f"http://127.0.0.1:{port}/", "--tool", str(STANDIN)],
                            capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert result.returncode == 1
    lines = result.stdout.splitlines()
    assert lines[-1] == f"FAILED: {UNREACHABLE}"
    assert any("URLError" in line for line in lines[:-1])         # the details, for a run by hand
    assert not list((home / "packs").glob("world-z8*"))


def test_the_tools_failures_are_plain_sentences():
    import http.client
    tool = load_tool()

    def said(problem):
        return tool.plain_failure(problem)[0]
    assert said(urllib.error.HTTPError("http://127.0.0.1/", 503, "Service Unavailable", {}, None)) == \
        "the map's server answered with an error (HTTP 503); press Download to try again later"
    assert said(urllib.error.URLError(ConnectionRefusedError(10061, "refused"))) == UNREACHABLE
    assert said(TimeoutError("timed out")) == UNREACHABLE
    assert said(ConnectionResetError(10054, "reset")) == UNREACHABLE
    assert said(http.client.IncompleteRead(b"")) == UNREACHABLE
    full = "the disk became full; free some space, then press Download again"
    assert said(OSError(errno.ENOSPC, "No space left on device")) == full
    assert said(OSError(0, "There is not enough space on the disk", None, 112)) == full
    assert said(zipfile.BadZipFile("File is not a zip file")) == \
        "the fonts and symbols arrived damaged; press Download to try again"
    assert said(ValueError("Expecting value")) == \
        "the map's server sent something that could not be read; press Download to try again later"
    assert said(PermissionError(13, "Access is denied")) == \
        "a file in the data folder could not be written or read (Access is denied); press Download to try again"
    assert tool.plain_failure(tool.Failure("first line:\ndetail")) == ("first line", ["detail"])
    assert tool._NO_CONNECTION.search('Get "https://x/20261203.pmtiles": dial tcp: lookup x: no such host')
    assert tool._DISK_FULL.search("write C:\\packs\\world-z8.pmtiles.part: There is not enough space on the disk.")
