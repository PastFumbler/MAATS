"""The Terrain round of the Map library, engine side (docs/ARCHITECTURE.md, "Terrain").

Every data folder is a test folder (MAATS_HOME). Every map is a tiny made-up
PMTiles file (tests/helpers/tinypacks.py); Mapterhorn's world file is played
by a stand-in on 127.0.0.1 serving a tiny made-up header, and pmtiles is the
stand-in script. Nothing leaves this PC and no real map is ever downloaded.
"""

import asyncio
import json
import subprocess
import sys

import pytest
from aiohttp import web

from conftest import next_message, open_ws
from engine import mapcatalog
from engine.config import Settings
from engine.packs import list_packs, street_pack, terrain_pack
from engine.policy import OWN, WORKER_POLICY, page_policy
from test_maplib import (BUILD, GB, ROOT, STANDIN, BuildHost, answer, fill_assets, load_tool, page, standin,
                         wait_for_map_job)
from tinypacks import (made_up_height, terrain_pack_bytes, tiny_pack, tiny_pack_bytes,
                       zxy_to_tileid)

COPERNICUS = ("Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
              "2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.")
MODIFIED = "Fri, 11 Sep 2026 08:00:00 GMT"
TERRAIN_IDS = ["terrain-z7", "terrain-z8", "terrain-z9"]


class Hosts(BuildHost):
    """The Protomaps stand-in of test_maplib.py, plus Mapterhorn's world file."""

    def __init__(self):
        super().__init__()
        self.terrain = tiny_pack_bytes(12, "webp")
        self.ranges: list[str] = []

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/mapterhorn/planet.pmtiles", self._terrain)])
        app.add_routes([web.get("/builds.json", self._builds), web.get("/{name}", self._file),
                        web.get("/basemaps-assets/{name}", self._assets)])
        return app

    async def _terrain(self, request):
        self.requests.append(request.path)
        wanted = request.headers.get("Range", "")
        self.ranges.append(wanted)
        body = self.terrain
        headers = {"Last-Modified": MODIFIED}
        if wanted.startswith("bytes="):
            first, _, last = wanted[6:].partition("-")
            part = body[int(first):int(last) + 1 if last else None]
            headers["Content-Range"] = f"bytes {first}-{int(first) + len(part) - 1}/{len(body)}"
            return web.Response(status=206, body=part, headers=headers)
        return web.Response(body=body, headers=headers)


@pytest.fixture
async def hosts(aiohttp_server):
    made = Hosts()
    made.server = await aiohttp_server(made.app())
    made.base = str(made.server.make_url("/"))
    return made


def run_tool(home, hosts, *arguments):
    return subprocess.run(
        [sys.executable, str(ROOT / "tools" / "get_pack.py"), *arguments, "--home", str(home),
         "--base-url", hosts.base, "--tool", str(STANDIN)],
        capture_output=True, text=True, encoding="utf-8", timeout=60)


# ------------------------------------------------------------- the catalogue


def test_the_terrain_entries_are_complete_and_credit_mapterhorn_and_copernicus():
    entries = [entry for entry in mapcatalog.ENTRIES if entry["group"] == "landscape"]
    assert [entry["id"] for entry in entries] == TERRAIN_IDS
    assert all(entry["kind"] == "terrain" for entry in entries)
    assert mapcatalog.GROUPS["landscape"] == "Landscape"
    assert [entry["bytes"] for entry in entries] == [948_000_000, 3_200_000_000, 10_520_000_000]
    assert [entry["recommended"] for entry in entries] == [False, True, False]
    assert [entry["name"] for entry in entries] == ["Terrain, small", "Terrain", "Terrain, sharp"]
    for entry, zoom in zip(entries, (7, 8, 9)):
        assert entry["maxzoom"] == entry["sharp_to"] == zoom and entry["ready"] is True
        assert (entry["kind"], entry["tiles"], entry["tiles_also"]) == ("terrain", "webp", ["png"])
        assert entry["method"] == "extract" and entry["address"] == {"mapterhorn": "planet.pmtiles"}
        assert entry["adds"] == ["terrain"] and entry["needs"] == ["street"]
        assert entry["credit"] == "© Mapterhorn, Copernicus" and entry["publisher"] == "Mapterhorn"
        assert entry["link"] == "https://mapterhorn.com/attribution"
        assert entry["licence"] == "Open data, credit required"
        assert "the sea floor is flat" in entry["about"]
    assert mapcatalog.MAPTERHORN_FILE == "https://download.mapterhorn.com/planet.pmtiles"
    for address in (mapcatalog.MAPTERHORN_FILE, entries[0]["link"]):
        assert address.split("/")[2] in mapcatalog.HOSTS
    # Every street entry says it is not the recommended one; only terrain-z8 is (and seabed-z7 of the Sea).
    assert [entry["id"] for entry in mapcatalog.ENTRIES if entry["recommended"]] == [
        "satellite-z10", "terrain-z8", "seabed-z7"]
    # The words of the credits, the Copernicus sentence word for word.
    assert mapcatalog.TERRAIN_CREDIT_DETAIL.endswith(COPERNICUS)
    assert "mapterhorn.com/attribution" in mapcatalog.TERRAIN_CREDIT_DETAIL
    # The tool reads the very same catalogue, and takes --pack terrain-z8.
    tool = load_tool()
    assert tool.mapcatalog.ENTRIES == mapcatalog.ENTRIES
    assert tool.parse_arguments(["--pack", "terrain-z8"]).pack == "terrain-z8"


# ------------------------------------------------------------------ the kinds


def test_a_terrain_pack_is_known_by_its_name_and_tile_type(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_pack(folder / "terrain-z8.pmtiles", 8, "webp")
    tiny_pack(folder / "terrain-z7.pmtiles", 7, "png")          # a PNG terrarium pack: allowed
    tiny_pack(folder / "terrain-z9.pmtiles", 9, "jpeg")         # the right name, a kind no terrain map has
    tiny_pack(folder / "terrain-z12.pmtiles", 12, "webp")       # not in the catalogue
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert {name: (pack["kind"], pack["catalog"]) for name, pack in packs.items()} == {
        "world-z5": ("basemap", None), "terrain-z8": ("terrain", "terrain-z8"),
        "terrain-z7": ("terrain", "terrain-z7"), "terrain-z9": ("other", None), "terrain-z12": ("other", None)}
    # The street map is never a terrain map, and the Terrain look draws the deepest terrain map.
    assert street_pack(list(packs.values()))["id"] == "world-z5"
    assert terrain_pack(list(packs.values()))["id"] == "terrain-z8"
    assert terrain_pack([packs["world-z5"]]) is None


def test_a_street_map_file_with_a_terrain_name_is_never_the_street_map(home):
    folder = home / "packs"
    tiny_pack(folder / "world-z5.pmtiles", 5)
    tiny_pack(folder / "terrain-z9.pmtiles", 9)                 # vector, deeper, placed by hand
    tiny_pack(folder / "my-streets.pmtiles", 4)                 # vector, not in the catalogue: still a street map
    packs = {pack["id"]: pack for pack in list_packs(folder)}
    assert {name: (pack["kind"], pack["catalog"]) for name, pack in packs.items()} == {
        "world-z5": ("basemap", None), "terrain-z9": ("other", None), "my-streets": ("basemap", None)}
    assert street_pack(list(packs.values()))["id"] == "world-z5"
    assert terrain_pack(list(packs.values())) is None


def test_the_made_up_terrain_pack_has_real_tiles_where_there_is_land():
    body = terrain_pack_bytes(3, pixels=16)
    assert body.startswith(b"PMTiles\x03") and body[99] == 2 and (body[100], body[101]) == (0, 3)
    assert made_up_height(8.0, 46.0) == pytest.approx(3800.0)
    assert made_up_height(-30.0, 0.0) is None                     # the sea
    # The Hilbert tile ids of the PMTiles format.
    assert [zxy_to_tileid(0, 0, 0), zxy_to_tileid(1, 0, 0), zxy_to_tileid(1, 0, 1),
            zxy_to_tileid(1, 1, 1), zxy_to_tileid(1, 1, 0), zxy_to_tileid(2, 0, 0)] == [0, 1, 2, 3, 4, 5]


# ------------------------------------------------------------------ the rows


async def test_the_landscape_rows_follow_the_street_rows_with_their_words(start, home):
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    tiny_pack(home / "packs" / "terrain-z8.pmtiles", 8, "webp")
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    status, body = await answer(await client.get("/api/maps", headers=page(client, write=False)))
    assert status == 200
    ids = [row["id"] for row in body["maps"]]
    # Then the Sea and Geology rows (test_seabed.py, test_plates.py); before them the street maps and the
    # Satellite (test_satellite.py).
    assert ids[-6:] == [*TERRAIN_IDS, "seabed-z6", "seabed-z7", "plates-pb2002"]
    assert ids[-8:-6] == ["satellite-z9", "satellite-z10"]
    assert all(one.startswith("world-") for one in ids[:-8])
    rows = {row["id"]: row for row in body["maps"]}
    assert (rows["terrain-z8"]["state"], rows["terrain-z8"]["in_use"], rows["terrain-z8"]["recommended"]) == \
        ("installed", True, True)
    assert (rows["terrain-z7"]["state"], rows["terrain-z7"]["blocked"]) == ("available", None)
    assert rows["terrain-z7"]["group"] == "landscape" and rows["terrain-z7"]["adds"] == ["terrain"]
    assert "link" not in rows["terrain-z7"]
    # A street map that is not the library's is still the street map: the terrain rows are not blocked.
    assert all(not row["in_use"] for row in body["maps"] if row["group"] == "street")
    # A sharper terrain map: it is the one in use.
    tiny_pack(home / "packs" / "terrain-z9.pmtiles", 9, "webp")
    rows = {row["id"]: row for row in (await answer(await client.get("/api/maps", headers=page(client, False))))[1]["maps"]}
    assert (rows["terrain-z9"]["in_use"], rows["terrain-z8"]["in_use"]) == (True, False)
    assert [pack["id"] for pack in body["others"]] == ["world-z5"]


async def test_a_terrain_map_needs_a_street_map_first(start, home):
    client = await start(source="fake")
    client.engine.free_space = lambda path: 500 * GB
    body = (await answer(await client.get("/api/maps", headers=page(client, write=False))))[1]
    rows = {row["id"]: row for row in body["maps"]}
    assert {rows[one]["blocked"] for one in TERRAIN_IDS} == {"Needs a street map first"}
    assert rows["world-z8"]["blocked"] is None
    assert await answer(await client.post("/api/maps/download", json={"id": "terrain-z8"}, headers=page(client))) == \
        (409, {"error": "Needs a street map first"})
    assert client.engine.map_jobs.job is None
    # A terrain map installed by hand is listed; with a street map it is usable.
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    status, body = await answer(await client.post("/api/maps/download", json={"id": "terrain-z8"}, headers=page(client)))
    assert status == 202 and body["job"]["id"] == "terrain-z8"
    job, _ = await wait_for_map_job(client)
    assert job["state"] == "done" and job["line"] == "Made-up download: nothing was downloaded."


# ------------------------------------------------------------------ settings


async def test_the_terrain_look_and_its_two_switches_are_settings(start, home):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert (state["settings"]["terrain_contours"], state["settings"]["terrain_tints"]) == (True, True)
    answer_ = await client.put("/api/settings", json={"map_style": "terrain", "terrain_contours": False})
    assert answer_.status == 200
    saved = await answer_.json()
    assert (saved["map_style"], saved["terrain_contours"], saved["terrain_tints"]) == ("terrain", False, True)
    for key in ("terrain_contours", "terrain_tints"):
        for bad in ("yes", 1, None):
            refused = await client.put("/api/settings", json={key: bad})
            assert refused.status == 400 and key in (await refused.json())["error"]
    assert (await client.put("/api/settings", json={"map_style": "explorer"})).status == 400
    # Kept in settings.json: the look is taken whatever is installed (the page falls back).
    stored = Settings(home / "settings.json").values
    assert (stored["map_style"], stored["terrain_contours"], stored["terrain_tints"]) == ("terrain", False, True)


# ------------------------------------------------- the tool, against stand-ins


async def test_the_tool_reads_mapterhorns_header_with_one_small_request(hosts, home):
    tool = load_tool()
    tool.use_base_url(hosts.base)
    # (The tool's requests block: they run beside the stand-in's loop.)
    header, build = await asyncio.to_thread(tool.remote_header, tool.MAPTERHORN_URL)
    assert (header["type"], header["maxzoom"], build) == ("webp", 12, "20260911")
    assert hosts.ranges == ["bytes=0-126"]
    # find_source: the same one request; a terrain file of another kind is refused.
    url, build, source = await asyncio.to_thread(tool.find_source, mapcatalog.entry("terrain-z8"))
    assert (url, build, source) == (hosts.base + "mapterhorn/planet.pmtiles", "20260911", "mapterhorn")
    hosts.terrain = tiny_pack_bytes(12, "vector")
    with pytest.raises(tool.Failure, match="^the map's server sent something that could not be read"):
        await asyncio.to_thread(tool.find_source, mapcatalog.entry("terrain-z8"))
    hosts.terrain = tiny_pack_bytes(6, "webp")                     # not deep enough
    with pytest.raises(tool.Failure):
        await asyncio.to_thread(tool.find_source, mapcatalog.entry("terrain-z8"))
    assert len(hosts.ranges) == 4 and set(hosts.ranges) == {"bytes=0-126"}


async def test_the_tool_cuts_a_terrain_map_and_notes_where_it_came_from(hosts, home, standin):
    fill_assets(home)
    result = await asyncio.to_thread(run_tool, home, hosts, "--pack", "terrain-z7", "--progress")
    assert result.returncode == 0, result.stdout
    steps = [line.split(" ", 3)[3] for line in result.stdout.splitlines() if line.startswith("@progress ")]
    assert [step for step in steps if step != "Downloading"] == [
        "Finding the map", "Measuring", "Checking the disk", "Checking", "Installing"]
    assert "Mapterhorn terrain file of 20260911, whole world, zoom 0 to 7" in result.stdout
    installed = home / "packs" / "terrain-z7.pmtiles"
    assert installed.read_bytes()[99] == 4 and installed.read_bytes()[101] == 7     # webp, zoom 7
    sidecar = json.loads((home / "packs" / "terrain-z7.json").read_text(encoding="utf-8"))
    assert (sidecar["catalog"], sidecar["build"], sidecar["source"]) == ("terrain-z7", "20260911", "mapterhorn")
    assert str(home) not in json.dumps(sidecar)
    # Mapterhorn's file was asked for its header (and by the stand-in pmtiles); Protomaps never.
    assert "/builds.json" not in hosts.requests
    assert all(path in ("/mapterhorn/planet.pmtiles",) for path in hosts.requests)
    pack = {one["id"]: one for one in list_packs(home / "packs")}["terrain-z7"]
    assert (pack["kind"], pack["catalog"], pack["build"]) == ("terrain", "terrain-z7", "20260911")


async def test_the_tool_refuses_a_terrain_file_that_is_not_one(hosts, home, standin):
    fill_assets(home)
    hosts.terrain = tiny_pack_bytes(12, "vector")
    result = await asyncio.to_thread(run_tool, home, hosts, "--pack", "terrain-z8")
    assert result.returncode == 1
    assert result.stdout.rstrip().splitlines()[-1] == (
        "FAILED: the map's server sent something that could not be read; press Download to try again later")
    assert not list((home / "packs").glob("terrain-z8*"))


async def test_the_button_downloads_terrain_tells_the_page_and_the_row_is_in_use(start, home, hosts, standin):
    fill_assets(home)
    tiny_pack(home / "packs" / "world-z5.pmtiles", 5)
    client = await start(source="live")
    engine = client.engine
    engine.maps_base_url, engine.maps_tool = hosts.base, str(STANDIN)
    engine.free_space = lambda path: 500 * GB
    ws = await open_ws(client)
    status, body = await answer(await client.post("/api/maps/download", json={"id": "terrain-z8"}, headers=page(client)))
    assert status == 202
    job, seen = await wait_for_map_job(client)
    assert job["state"] == "done" and job["line"] == "SUCCESS", job
    assert "Finding the map" in {one["step"] for one in seen} or job["step"] == "Installing"
    message = await next_message(ws, "packs")
    kinds = {pack["id"]: pack["kind"] for pack in message["packs"]}
    assert kinds == {"terrain-z8": "terrain", "world-z5": "basemap"}
    rows = {row["id"]: row for row in (await answer(await client.get("/api/maps", headers=page(client, False))))[1]["maps"]}
    assert (rows["terrain-z8"]["state"], rows["terrain-z8"]["in_use"]) == ("installed", True)
    # Remove: the page is told first, then both files go.
    status, removed = await answer(await client.delete("/api/maps/terrain-z8", headers=page(client)))
    assert status == 200 and removed["later"] is False
    assert not list((home / "packs").glob("terrain-z8*"))
    await ws.close()
    assert BUILD not in "".join(hosts.requests)


# -------------------------------------------------------------- page policy


async def test_the_contour_worker_gets_a_policy_of_its_own_and_the_page_policy_is_unchanged(start, dist):
    (dist / "contour-worker.js").write_text("self.onmessage = () => {};", encoding="utf-8")
    (dist / "map-worker.js").write_text("// MapLibre", encoding="utf-8")
    client = await start(source="fake")
    worker = await client.get("/assets/contour-worker.js")
    assert worker.status == 200 and worker.headers["Content-Security-Policy"] == WORKER_POLICY
    assert WORKER_POLICY == "default-src 'none'; connect-src 'self'"
    other = await client.get("/assets/app.js")
    assert "Content-Security-Policy" not in other.headers
    policy = page_policy(8765)
    assert "blob:" not in policy
    assert "worker-src 'self';" in policy
    assert [entry for entry, _why in OWN["worker-src"]] == ["'self'"]
