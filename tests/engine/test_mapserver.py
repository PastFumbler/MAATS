"""Maps from your server, the engine's half (engine/mapserver.py, the routes in engine/app.py), against the
stand-in of the M1 contract on 127.0.0.1 and against the real server program (server/) with tiny made-up
maps: the Server maps key saved only when the server accepts it, the virtual packs and the tie rule, the
fonts-and-symbols rule, tiles through memory and the map cache, one request for ten asks, the checks of a
tile, the fallback when the server goes away or refuses, a new build, the switch, the cache's size and
emptying it, the routes' safety, and the address, the key and tile places never leaving the engine.
Every address and key is made up; no test reaches the internet (tests/engine/conftest.py)."""

import asyncio
import gzip
import json
import logging
import sys
from pathlib import Path

import pytest

from conftest import next_message, open_ws
from engine import mapserver, serverlink
from engine.tilecache import MB

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / "helpers"))
from standin_server import (ADDRESS, KEY, OTHER_KEY, PASS, SATELLITE_BUILD, STREET_BUILD, StandIn,  # noqa: E402
                            satellite_tile, street_tile)

STREET = f"/maptiles/street/{{}}/{{}}/{{}}.mvt?b={STREET_BUILD}"
SATELLITE = f"/maptiles/satellite/{{}}/{{}}/{{}}.webp?b={SATELLITE_BUILD}"
FAKE_KEY = "mts_" + ("accept-made-up-" + "0" * 43)[:43]


def page(client, write=True) -> dict:
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


async def until(condition, what: str, timeout: float = 8.0) -> None:
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(0.02)


def with_assets(home: Path) -> None:
    """The fonts and symbols the styles take from packs\\assets (tiny made-up files)."""
    for relative in mapserver.ASSET_FILES:
        path = home / "packs" / "assets" / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"made up")


def local_pack(home: Path, name: str, tile_type: int, maxzoom: int) -> None:
    """Only a pack's header: enough for the PACK list (tile type at byte 99, zooms at 100/101)."""
    header = bytearray(127)
    header[:8] = b"PMTiles\x03"
    header[99], header[100], header[101] = tile_type, 0, maxzoom
    (home / "packs" / name).write_bytes(bytes(header))


@pytest.fixture
async def standin(aiohttp_server):
    made = StandIn()
    made.server = await aiohttp_server(made.app())
    made.base = str(made.server.make_url("")).rstrip("/")
    return made


@pytest.fixture
async def serving(start, standin, home):
    """An engine (--source live) whose server link points at the stand-in, its fonts and symbols in place,
    and the map pass saved through the Keys route (tested first, as the page does)."""
    with_assets(home)
    client = await start(source="live")
    client.engine.mapserver.link.base_override = standin.base
    client.standin = standin
    reply = await client.put("/api/keys/maats_server", json={"value": PASS}, headers=page(client))
    body = await reply.json()
    assert reply.status == 200 and body["saved"] is True, body
    link = client.engine.mapserver.link
    await until(lambda: link.state == "online", "online")
    return client


def server_packs(state: dict) -> dict:
    return {pack["id"]: pack for pack in state["packs"] if pack.get("via") == "server"}


# ------------------------------------------------------------- the key, and the maps it brings


async def test_a_pass_is_saved_only_when_the_server_accepts_it(start, standin, home, caplog):
    caplog.set_level(logging.DEBUG)
    with_assets(home)
    client = await start(source="live")
    client.engine.mapserver.link.base_override = standin.base
    standin.key = OTHER_KEY
    reply = await client.put("/api/keys/maats_server", json={"value": PASS}, headers=page(client))
    text = await reply.text()
    body = json.loads(text)
    assert reply.status == 200 and body["saved"] is False and body["test"]["result"] == "refused"
    assert body["said"].startswith("Not saved: Your server refused this key.")
    assert not (home / "keys.json").exists()
    # The address and the key typed apart; the Test button first, then Save within 30 s asks nothing again.
    standin.key = KEY
    reply = await client.post("/api/keys/maats_server/test", json={"value": KEY, "address": f"https://{ADDRESS}/"},
                              headers=page(client))
    assert reply.status == 429                              # one test every 30 s, whoever asked
    client.engine._tested_at.clear()
    reply = await client.post("/api/keys/maats_server/test", json={"value": KEY, "address": ADDRESS},
                              headers=page(client))
    tested = await reply.json()
    assert tested["test"]["result"] == "accepted"
    assert tested["said"] == ("Your server accepted this key. Maps it offers: Street map (sharp to zoom 13), "
                              "Satellite (sharp to zoom 10).")
    asked = len(standin.asked)
    reply = await client.put("/api/keys/maats_server", json={"value": KEY, "address": ADDRESS}, headers=page(client))
    saved = await reply.json()
    assert saved["saved"] is True and saved["said"].endswith(" Saved.") and saved["key"]["ends"] is None
    # The key accepted a moment ago is not asked about again; what follows is the link's own check.
    assert all(path == "/maps/v1/index.json" for path, _ in standin.asked[asked:])
    assert len(standin.asked) <= asked + 1
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == {"maats_server": PASS}
    assert not (home / "settings.json").exists() or ADDRESS not in (home / "settings.json").read_text()
    link = client.engine.mapserver.link
    await until(lambda: link.state == "online", "online")
    keys = await (await client.get("/api/keys", headers=page(client, write=False))).json()
    row = next(row for row in keys["keys"] if row["name"] == "maats_server")
    assert (row["set"], row["ends"], row["label"]) == (True, None, "Server maps")
    # Wrong shapes: refused in plain words, nothing sent.
    for wrong in ({"value": KEY}, {"value": "maats-pass:203.0.113.7:" + KEY}, {"value": KEY, "address": 5},
                  {"value": KEY, "address": f"http://{ADDRESS}"}):
        reply = await client.put("/api/keys/maats_server", json=wrong, headers=page(client))
        assert reply.status == 400, wrong
    for text in (text, json.dumps(tested), json.dumps(saved), json.dumps(keys), caplog.text):
        assert KEY not in text and ADDRESS not in text and OTHER_KEY not in text


async def test_the_server_maps_join_the_packs_while_it_is_online(serving):
    state = await (await serving.get("/api/state")).json()
    packs = server_packs(state)
    assert packs["server-street"] == {
        "id": "server-street", "file": None, "kind": "basemap", "tiles": "vector", "minzoom": 0, "maxzoom": 13,
        "bytes": None, "catalog": None, "build": STREET_BUILD, "via": "server",
        "tile_url": f"/maptiles/street/{{z}}/{{x}}/{{y}}.mvt?b={STREET_BUILD}", "tile_size": 512,
        "credit": "© OpenStreetMap contributors, Protomaps", "link": "https://www.openstreetmap.org/copyright",
        "licence": "Open Database License (ODbL) 1.0"}
    assert packs["server-satellite"]["kind"] == "satellite" and packs["server-satellite"]["maxzoom"] == 10
    assert packs["server-satellite"]["tile_url"] == f"/maptiles/satellite/{{z}}/{{x}}/{{y}}.webp?b={SATELLITE_BUILD}"
    entry = next(source for source in state["sources"] if source["id"] == "maats-server")
    assert (entry["kind"], entry["state"], entry["label"]) == ("maps", "live", "Your server")
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert (info["set"], info["ends"], info["on"], info["state"]) == (True, None, True, "online")
    assert info["said"] == "Your server: maps online" and info["assets_ready"] is True
    assert [(m["id"], m["maxzoom"], m["ready"], m["used"]) for m in info["maps"]] == [
        ("street", 13, True, True), ("satellite", 10, True, True)]
    assert info["cache"]["most"] == 2048 * MB and info["cache"]["choices"] == [1024 * MB, 2048 * MB]
    text = json.dumps(state) + json.dumps(info)
    assert ADDRESS not in text and KEY not in text


async def test_a_local_pack_as_sharp_wins_and_a_shallower_one_does_not(serving, home):
    local_pack(home, "world-z8.pmtiles", 1, 8)                       # Basic: the server's street map is sharper
    local_pack(home, "satellite-z10.pmtiles", 4, 10)                 # as sharp as the server's satellite map
    state = await (await serving.get("/api/state")).json()
    assert set(server_packs(state)) == {"server-street"}
    local_pack(home, "world-z13.pmtiles", 1, 13)
    state = await (await serving.get("/api/state")).json()
    assert server_packs(state) == {}
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert [m["used"] for m in info["maps"]] == [False, False]


async def test_the_street_map_needs_the_fonts_and_symbols_on_this_pc(start, standin, home):
    client = await start(source="live")
    client.engine.mapserver.link.base_override = standin.base
    await client.put("/api/keys/maats_server", json={"value": PASS}, headers=page(client))
    await until(lambda: client.engine.mapserver.link.state == "online", "online")
    state = await (await client.get("/api/state")).json()
    assert set(server_packs(state)) == {"server-satellite"}
    info = await (await client.get("/api/server", headers=page(client, write=False))).json()
    assert info["assets_ready"] is False and "fonts and symbols" in info["assets_said"]
    ws = await open_ws(client)
    try:
        with_assets(home)
        await client.get("/api/server", headers=page(client, write=False))   # looked at again
        message = await next_message(ws, "packs")
        assert {pack["id"] for pack in message["packs"] if pack.get("via") == "server"} == {
            "server-street", "server-satellite"}
    finally:
        await ws.close()


def test_the_fonts_and_symbols_list_is_the_download_tool_s():
    sys.path.insert(0, str(HERE.parent / "tools"))
    import get_pack
    assert set(mapserver.ASSET_FILES) == set(get_pack.wanted_assets().values())


# ------------------------------------------------------------- tiles


async def test_tiles_come_through_memory_and_the_map_cache(serving, standin):
    engine = serving.engine
    reply = await serving.get(STREET.format(3, 4, 2))
    assert reply.status == 200 and reply.headers["Content-Encoding"] == "gzip"
    assert reply.headers["Content-Type"] == "application/vnd.mapbox-vector-tile"
    assert reply.headers["Cache-Control"] == "no-store"               # the map cache is the one copy
    assert await reply.read() == gzip.decompress(street_tile(3, 4, 2))
    reply = await serving.get(SATELLITE.format(2, 1, 1))
    assert reply.status == 200 and reply.headers["Content-Type"] == "image/webp"
    assert await reply.read() == satellite_tile(2, 1, 1)
    standin.empty.add(("street", 9, 10, 11))
    assert (await serving.get(STREET.format(9, 10, 11))).status == 204
    asked = len(standin.tile_paths())
    assert asked == 3
    await engine.mapserver.cache.settle()
    for _ in range(2):                                          # from memory, then (memory emptied) the disk
        assert (await serving.get(STREET.format(3, 4, 2))).status == 200
        assert (await serving.get(STREET.format(9, 10, 11))).status == 204
        engine.mapserver.memory.clear()
    assert len(standin.tile_paths()) == asked
    assert engine.mapserver.cache.tiles == 3 and (engine.home / "mapcache" / "tiles.db").is_file()
    assert engine.mapserver.link.tiles_fetched == 3


@pytest.mark.parametrize("address", [
    f"/maptiles/street/3/4/2.mvt?b=20200101", "/maptiles/street/3/4/2.mvt", f"/maptiles/street/3/4/2.mvt?b={STREET_BUILD}&x=1",
    f"/maptiles/street/14/4/2.mvt?b={STREET_BUILD}", f"/maptiles/street/3/8/2.mvt?b={STREET_BUILD}",
    f"/maptiles/street/3/4/2.webp?b={STREET_BUILD}", f"/maptiles/terrain/3/4/2.png?b={STREET_BUILD}",
    f"/maptiles/street/3/4/-2.mvt?b={STREET_BUILD}", f"/maptiles/street/3/4/2.mvt?b={STREET_BUILD}&b=1",
    f"/maptiles/street/3/04/2.mvt?b={STREET_BUILD}", f"/maptiles/street/3/4/123456789.mvt?b={STREET_BUILD}",
    f"/maptiles/satellite/11/0/0.webp?b={SATELLITE_BUILD}"])
async def test_addresses_that_are_not_a_tile_offered_answer_404(serving, standin, address):
    reply = await serving.get(address)
    assert reply.status == 404
    assert standin.tile_paths() == []


async def test_ten_asks_for_one_tile_make_one_request(serving, standin):
    standin.slow = 0.3
    replies = await asyncio.gather(*(serving.get(STREET.format(5, 6, 7)) for _ in range(10)))
    assert [reply.status for reply in replies] == [200] * 10
    assert standin.tile_paths() == ["/maps/v1/street/5/6/7.mvt"]


@pytest.mark.parametrize("mode", ["wrong-magic", "wrong-type", "oversize"])
async def test_a_tile_that_is_not_what_the_map_holds_is_not_kept(serving, standin, mode):
    standin.tile_mode = mode
    reply = await serving.get(STREET.format(3, 1, 1))
    assert reply.status == 503 and reply.headers["Retry-After"] == "30"
    await serving.engine.mapserver.cache.settle()
    assert serving.engine.mapserver.cache.tiles == 0
    standin.tile_mode = None
    assert (await serving.get(STREET.format(3, 1, 1))).status == 200   # asked again, not kept from before


async def test_a_server_that_goes_away_hands_the_map_back_to_this_pc(serving, standin):
    ws = await open_ws(serving)
    try:
        standin.tile_mode = "500"
        for x in range(8):
            assert (await serving.get(STREET.format(4, x, 3))).status == 503
        message = await next_message(ws, "packs")
        assert [pack for pack in message["packs"] if pack.get("via") == "server"] == []
        status = await next_message(ws, "status")
        entry = next(source for source in status["sources"] if source["id"] == "maats-server")
        assert entry["state"] == "stale" and entry["detail"] == (
            "Your server is not reachable: the maps on this PC are used.")
        reply = await serving.get(STREET.format(4, 1, 3))
        assert reply.status == 503 and int(reply.headers["Retry-After"]) >= 1
        state = await (await serving.get("/api/state")).json()
        assert server_packs(state) == {}
    finally:
        await ws.close()


async def test_a_key_refused_on_a_tile_stops_the_server_maps(serving, standin):
    standin.tile_mode = "401"
    assert (await serving.get(STREET.format(4, 1, 3))).status == 503
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert info["state"] == "refused" and "refused this PC's key" in info["said"]
    state = await (await serving.get("/api/state")).json()
    assert server_packs(state) == {}
    asked = len(standin.asked)
    reply = await serving.get(STREET.format(4, 1, 3))           # MapLibre asks again later; nothing is sent
    assert reply.status == 503 and reply.headers["Retry-After"] == "30"
    assert len(standin.asked) == asked


async def test_a_new_build_drops_the_old_tiles_and_moves_the_address(serving, standin):
    engine = serving.engine
    assert (await serving.get(STREET.format(3, 4, 2))).status == 200
    assert (await serving.get(SATELLITE.format(1, 0, 0))).status == 200
    await engine.mapserver.cache.settle()
    assert engine.mapserver.cache.tiles == 2
    ws = await open_ws(serving)
    try:
        standin.builds["street"] = "20270101"
        reply = await serving.get(STREET.format(3, 4, 3))       # a tile of the new build: handed over, not kept
        assert reply.status == 200 and reply.headers["Cache-Control"] == "no-store"
        message = await next_message(ws, "packs")
        street = next(pack for pack in message["packs"] if pack["id"] == "server-street")
        assert street["build"] == "20270101" and street["tile_url"].endswith("?b=20270101")
    finally:
        await ws.close()
    await until(lambda: engine.mapserver.cache.tiles == 1, "purged")
    assert (await serving.get(STREET.format(3, 4, 2))).status == 404             # the old address
    assert (await serving.get("/maptiles/street/3/4/2.mvt?b=20270101")).status == 200


async def test_tiles_of_an_older_build_go_after_a_restart_and_after_the_server_was_away(home, standin):
    """The build may change while the app is closed or while the server is away: the first map list of a run,
    and the one that brings the server back, drop the tiles of other builds too."""
    server = mapserver.MapServer(home, home / "packs", "live", PASS, True, 2048)
    server.link.base_override = standin.base
    server.link.good_gap = 0.0
    try:
        await server._ready_cache()
        server.cache.put("street", 3, 4, 2, "20200101", street_tile(3, 4, 2, "20200101"))     # kept last run
        server.cache.put("satellite", 1, 0, 0, "20200101", satellite_tile(1, 0, 0, "20200101"))
        server.cache.put("street", 3, 4, 3, STREET_BUILD, street_tile(3, 4, 3))
        await server.cache.settle()
        assert server.cache.tiles == 3
        await server.link.check_now()                                   # the first map list of this run
        assert server.link.state == "online"
        await until(lambda: server.cache.tiles == 1, "the older builds gone")
        standin.mode = "500"
        await server.link.check_now()
        assert server.link.state == "unreachable"
        standin.mode, standin.builds["street"] = None, "20270101"       # a new build while it was away
        await server.link.check_now()
        await server.link.check_now()                                   # two good checks: back
        assert server.link.state == "online"
        await until(lambda: server.cache.tiles == 0, "the build of before the spell gone")
    finally:
        await server.stop()


async def test_a_pass_for_another_server_empties_the_map_cache_and_the_same_pass_keeps_it(serving, standin):
    engine = serving.engine
    assert (await serving.get(STREET.format(3, 4, 2))).status == 200
    await engine.mapserver.cache.settle()
    assert engine.mapserver.cache.tiles == 1
    engine._tested_at.clear()
    reply = await serving.put("/api/keys/maats_server", json={"value": PASS}, headers=page(serving))
    assert (await reply.json())["saved"] is True
    await asyncio.sleep(0.1)
    assert engine.mapserver.cache.tiles == 1                             # the same pass: its tiles stay
    engine._tested_at.clear()
    other = serverlink.make_pass("other.example.org", KEY)
    reply = await serving.put("/api/keys/maats_server", json={"value": other}, headers=page(serving))
    assert (await reply.json())["saved"] is True
    await until(lambda: engine.mapserver.cache.tiles == 0, "emptied for another server")
    link = engine.mapserver.link
    await until(lambda: link.state == "online", "online")
    assert (await serving.get(STREET.format(3, 4, 2))).status == 200     # asked of the new server, not kept from before
    assert standin.tile_paths() == ["/maps/v1/street/3/4/2.mvt"] * 2


async def test_the_same_pass_saved_or_tested_again_after_a_refusal_brings_the_maps_back(serving, standin):
    link = serving.engine.mapserver.link
    standin.tile_mode = "401"
    assert (await serving.get(STREET.format(4, 1, 3))).status == 503
    assert link.state == "refused"
    standin.tile_mode = None                                             # the owner let this PC in again
    serving.engine._tested_at.clear()
    reply = await serving.put("/api/keys/maats_server", json={"value": PASS}, headers=page(serving))
    assert (await reply.json())["saved"] is True
    await until(lambda: link.state == "online", "online after saving the same pass again")
    standin.tile_mode = "401"
    assert (await serving.get(STREET.format(4, 2, 3))).status == 503
    assert link.state == "refused"
    standin.tile_mode = None
    serving.engine._tested_at.clear()
    reply = await serving.post("/api/keys/maats_server/test", json={}, headers=page(serving))
    assert reply.status == 200 and (await reply.json())["test"]["result"] == "accepted"
    await until(lambda: link.state == "online", "online after the Test button")
    assert (await serving.get(STREET.format(4, 2, 3))).status == 200


async def test_a_saved_pass_spoilt_by_hand_is_answered_in_plain_words(start, home):
    (home / "keys.json").write_text('{"maats_server": "maats-pass:maps.example.org:mts_cut"}', encoding="utf-8")
    client = await start(source="live")
    reply = await client.post("/api/keys/maats_server/test", json={}, headers=page(client))
    body = await reply.json()
    assert reply.status == 200 and body["test"]["result"] == "no answer"
    assert body["said"] == ("The saved map pass cannot be read: paste the whole map pass again under Your keys, "
                            "Server maps.")
    assert client.engine.mapserver.link.state == "off" and not (home / "mapcache").exists()


async def test_the_switch_and_the_daily_allowance(serving, standin):
    reply = await serving.put("/api/settings", json={"map_server_on": False})
    assert reply.status == 200 and (await reply.json())["map_server_on"] is False
    state = await (await serving.get("/api/state")).json()
    assert server_packs(state) == {}
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert info["on"] is False and info["said"] == "Server maps are switched off: the maps on this PC are used."
    asked = len(standin.asked)
    assert (await serving.get(STREET.format(3, 4, 2))).status == 404
    assert len(standin.asked) == asked
    await serving.put("/api/settings", json={"map_server_on": True})
    link = serving.engine.mapserver.link
    await until(lambda: link.state == "online", "online again")
    standin.tile_mode, standin.why, standin.retry_after = "429", "daily", "3600"
    assert (await serving.get(STREET.format(3, 4, 2))).status == 503
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert info["state"] == "limited" and "until tomorrow" in info["said"]
    assert server_packs(await (await serving.get("/api/state")).json()) == {}


async def test_the_cache_size_and_emptying_it(serving, home):
    for x in range(3):
        assert (await serving.get(STREET.format(3, x, 2))).status == 200
    await serving.engine.mapserver.cache.settle()
    assert (await serving.put("/api/settings", json={"map_cache_mb": 1000})).status == 400
    reply = await serving.put("/api/settings", json={"map_cache_mb": 1024})
    assert reply.status == 200
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert info["cache"]["most"] == 1024 * MB and info["cache"]["tiles"] == 3
    storage = await (await serving.get("/api/storage", headers=page(serving, write=False))).json()
    part = next(part for part in storage["parts"] if part["id"] == "map-cache")
    assert part["bytes"] > 0 and part["clear"] is True and part["label"] == "Map cache"
    reply = await serving.post("/api/server/cache/clear", json={}, headers=page(serving))
    assert reply.status == 200 and (await reply.json())["cache"]["tiles"] == 0
    assert (await serving.get(STREET.format(3, 0, 2))).status == 200
    await serving.engine.mapserver.cache.settle()
    reply = await serving.post("/api/storage/clear", json={"what": "map-cache"}, headers=page(serving))
    assert reply.status == 200 and serving.engine.mapserver.cache.tiles == 0


async def test_removing_the_pass(serving, home):
    reply = await serving.delete("/api/keys/maats_server", headers=page(serving))
    body = await reply.json()
    assert reply.status == 200 and body["key"]["set"] is False
    assert body["said"] == ("Removed from this PC. The maps on this PC are used; the map cache stays until you "
                            "empty it.")
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == {}
    state = await (await serving.get("/api/state")).json()
    assert server_packs(state) == {} and all(source["id"] != "maats-server" for source in state["sources"])
    info = await (await serving.get("/api/server", headers=page(serving, write=False))).json()
    assert (info["set"], info["state"]) == (False, "off")
    assert info["said"] == "No server maps: paste a map pass under Your keys, Server maps."


async def test_the_address_the_key_and_the_places_looked_at_never_leave_the_engine(serving, standin, caplog):
    caplog.set_level(logging.DEBUG)
    ws = await open_ws(serving)
    try:
        heard = [await ws.receive_str() for _ in range(2)]
        await serving.get(STREET.format(7, 66, 43))
        standin.tile_mode = "500"
        for x in range(8):
            await serving.get(STREET.format(7, 100 + x, 43))
        heard.append(json.dumps(await next_message(ws, "packs")))
    finally:
        await ws.close()
    answers = [await (await serving.get(path, headers=page(serving, write=False))).text()
               for path in ("/api/state", "/api/server", "/api/keys", "/api/storage")]
    for text in [*heard, *answers, caplog.text]:
        assert ADDRESS not in text and KEY not in text
    for place in ("7/66/43", "66/43", "7/100", "/maptiles/", "/maps/v1/street"):
        assert place not in caplog.text


# ------------------------------------------------------------- safety


async def test_the_new_routes_keep_the_engine_s_rules(start):
    client = await start(source="live", signed_in=False)
    for path in ("/maptiles/street/0/0/0.mvt?b=1", "/api/server"):
        assert (await client.get(path)).status == 401, path
    assert (await client.post("/api/server/cache/clear", json={})).status == 401
    await client.get("/?token=test-token")
    assert (await client.get("/api/server")).status == 403                       # no X-MAATS-Page
    own = f"http://127.0.0.1:{client.port}"
    refused = await client.post("/api/server/cache/clear", json={}, headers={"X-MAATS-Page": "1",
                                                                              "Origin": "http://evil.example"})
    assert refused.status == 403
    assert (await client.post("/api/server/cache/clear", json={}, headers={"X-MAATS-Page": "1"})).status == 403
    assert (await client.get("/maptiles/street/0/0/0.mvt?b=1", headers={"Host": "evil.example"})).status == 403
    assert (await client.post("/api/server/cache/clear", json={},
                              headers={"X-MAATS-Page": "1", "Origin": own})).status == 200
    # The made-up server's switches exist only with --source fake.
    assert (await client.post("/api/test/server", json={"reachable": False})).status in (404, 405)
    # No pass: nothing offered, nothing asked, and no file made for the map cache.
    assert (await client.get("/maptiles/street/0/0/0.mvt?b=1")).status == 404
    assert not (client.engine.home / "mapcache").exists()


async def test_with_source_none_no_server_is_asked(start, standin):
    client = await start(source="none")
    client.engine.mapserver.link.base_override = standin.base
    reply = await client.put("/api/keys/maats_server", json={"value": PASS}, headers=page(client))
    body = await reply.json()
    assert body["saved"] is False and body["said"] == "Not saved: No service is asked with --source none."
    assert standin.asked == []


# ------------------------------------------------------------- --source fake: the made-up server


async def test_the_made_up_server_of_source_fake(start, home):
    with_assets(home)
    client = await start(source="fake")
    refused = await (await client.put("/api/keys/maats_server", json={"value": KEY, "address": ADDRESS},
                                      headers=page(client))).json()
    assert refused["saved"] is False
    client.engine._tested_at.clear()
    saved = await (await client.put("/api/keys/maats_server", json={"value": FAKE_KEY, "address": ADDRESS},
                                    headers=page(client))).json()
    assert saved["saved"] is True
    link = client.engine.mapserver.link
    await until(lambda: link.state == "online", "online")
    build = mapserver.MadeUpServer.BUILD
    reply = await client.get(f"/maptiles/street/2/1/1.mvt?b={build}")
    body = await reply.read()
    assert reply.status == 200 and b"earth" in body                 # a vector tile with one "earth" square
    reply = await client.get(f"/maptiles/satellite/2/1/1.webp?b={build}")
    picture = await reply.read()
    assert picture[:4] == b"RIFF" and picture[8:12] == b"WEBP"
    ws = await open_ws(client)
    try:
        switched = await (await client.post("/api/test/server", json={"reachable": False})).json()
        assert switched["server"]["reachable"] is False
        message = await next_message(ws, "packs")
        assert [pack for pack in message["packs"] if pack.get("via") == "server"] == []
        await client.post("/api/test/server", json={"reachable": True})
        await until(lambda: link.state == "online", "back", timeout=10)
        message = await next_message(ws, "packs")
        assert {pack["id"] for pack in message["packs"] if pack.get("via") == "server"} == {
            "server-street", "server-satellite"}
    finally:
        await ws.close()
    assert (await client.post("/api/test/server", json={"limit": "weekly"})).status == 400
    switched = await (await client.post("/api/test/server", json={"satellite_ready": False})).json()
    await until(lambda: link.map("satellite") is None, "satellite gone")
    info = await (await client.get("/api/server", headers=page(client, write=False))).json()
    assert [(m["id"], m["ready"], m["why"]) for m in info["maps"]] == [
        ("street", True, None), ("satellite", False, "licence-check")]


# ------------------------------------------------------------- "Fetch fonts and symbols"


async def test_fetch_fonts_and_symbols_is_one_job_of_the_map_library_s_kind(start, home):
    client = await start(source="fake")
    assert (await client.post("/api/server/assets", json={})).status == 403       # the panel's rules
    reply = await client.post("/api/server/assets", json={}, headers=page(client))
    body = await reply.json()
    assert reply.status == 202, body
    assert body["job"]["id"] == "map-assets" and body["job"]["name"] == "Fonts and symbols"
    assert body["job"]["state"] == "running" and body["job"]["can_pause"] is False
    again = await client.post("/api/server/assets", json={}, headers=page(client))
    assert again.status == 409 and (await again.json())["error"] == "Another map is downloading"
    await client.post("/api/maps/download/cancel", json={}, headers=page(client))
    # The tool is asked for the fonts and symbols alone, never a map.
    command = client.engine.map_jobs.command(client.engine.map_jobs.job)
    assert "--assets-only" in command and "--pack" not in command
    with_assets(home)
    already = await client.post("/api/server/assets", json={}, headers=page(client))
    assert already.status == 409 and "already on this PC" in (await already.json())["error"]


async def test_two_presses_at_once_start_one_fetch_and_get_one_plain_refusal(start):
    client = await start(source="fake")
    first, second = await asyncio.gather(*(client.post("/api/server/assets", json={}, headers=page(client))
                                           for _ in range(2)))
    assert sorted((first.status, second.status)) == [202, 409]
    refused = first if first.status == 409 else second
    assert (await refused.json())["error"] == "Another map is downloading"
    await client.post("/api/maps/download/cancel", json={}, headers=page(client))


async def test_fetch_fonts_and_symbols_asks_nothing_with_source_none(start):
    client = await start(source="none")
    reply = await client.post("/api/server/assets", json={}, headers=page(client))
    assert reply.status == 409 and (await reply.json())["error"] == "Nothing is downloaded with --source none"
    assert client.engine.map_jobs.job is None


# ------------------------------------------------------------- the real server program


@pytest.fixture
async def real_server(tmp_path, aiohttp_server):
    """The M1 program itself (server/), on 127.0.0.1, with its tiny made-up maps; satellite's licence check
    not recorded yet."""
    sys.path.insert(0, str(HERE / "server"))
    import packmaker
    from serverkit import make_settings, person
    from server.app import Server
    folder = tmp_path / "maps"
    packmaker.write_map(folder, "world-z13.pmtiles", packmaker.street_pack())
    packmaker.write_map(folder, "satellite-z10.pmtiles", packmaker.satellite_pack())
    program = Server(make_settings(tmp_path / "srv", folder, licence=""))
    server = await aiohttp_server(program.app())
    key = person(program)
    return {"base": str(server.make_url("")).rstrip("/"), "key": key, "server": server, "packmaker": packmaker}


async def test_the_engine_against_the_real_server_program(start, home, real_server):
    with_assets(home)
    client = await start(source="live")
    client.engine.mapserver.link.base_override = real_server["base"]
    pass_ = serverlink.make_pass(ADDRESS, real_server["key"])
    reply = await client.put("/api/keys/maats_server", json={"value": pass_}, headers=page(client))
    body = await reply.json()
    assert body["saved"] is True
    assert body["said"] == ("Your server accepted this key. Maps it offers: Street map (sharp to zoom 13). "
                            "Satellite is not offered yet: its licence check is not recorded on the server yet. "
                            "Saved.")
    link = client.engine.mapserver.link
    await until(lambda: link.state == "online", "online")
    state = await (await client.get("/api/state")).json()
    assert set(server_packs(state)) == {"server-street"}
    build = server_packs(state)["server-street"]["build"]
    packmaker = real_server["packmaker"]
    z, x, y = packmaker.POINT
    reply = await client.get(f"/maptiles/street/{z}/{x}/{y}.mvt?b={build}")
    assert reply.status == 200 and await reply.read() == gzip.decompress(packmaker.street_tiles()[(z, x, y)])
    assert (await client.get(f"/maptiles/street/{z}/{x + 5}/{y}.mvt?b={build}")).status == 204   # open sea
    # The program stops: the map goes back to this PC.
    await real_server["server"].close()
    # (At once: on Windows a refused connection to this PC takes about 2 s.)
    await asyncio.gather(*(client.get(f"/maptiles/street/{z}/{x - 10 - n}/{y}.mvt?b={build}") for n in range(8)))
    await until(lambda: link.state == "unreachable", "unreachable")
    state = await (await client.get("/api/state")).json()
    assert server_packs(state) == {}
