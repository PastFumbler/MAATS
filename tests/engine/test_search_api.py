"""GET /api/search through the engine (docs/ARCHITECTURE.md, "Search"): with
the made-up fleet of --source fake, and with the real adsb.fi source talking
to a stand-in for adsb.fi on 127.0.0.1. No internet; every ship, plane,
callsign, registration and address here is made up.
"""

import asyncio
import json
import time

import pytest
from aiohttp import web

import engine.search as search_module
from conftest import layers
from engine import PLAIN_USER_AGENT
from engine.sources import adsbfi
from engine.sources import fake as fake_fleet


async def search(client, query: str, status: int = 200) -> dict:
    answer = await client.get("/api/search", params={"q": query} if isinstance(query, str) else query)
    assert answer.status == status, await answer.text()
    return await answer.json()


async def until(condition, timeout: float = 5.0) -> None:
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(0.02)


# ------------------------------------------------------------------ the route

async def test_the_route_checks_what_it_is_asked(start):
    client = await start(source="fake")
    for bad in ({}, {"q": "x" * 65}, {"q": "silver", "limit": "0"}, {"q": "silver", "limit": "51"},
                {"q": "silver", "limit": "ten"}, {"q": "silver", "limit": "-1"}, {"q": "silver", "remote": "2"},
                {"q": "silver", "remote": "yes"}):
        answer = await client.get("/api/search", params=bad)
        assert answer.status == 400, bad
        assert "wanted" in (await answer.json())["error"]
    assert (await client.get("/api/search", params={"q": "x" * 64})).status == 200
    # Signed in only, as every route.
    other = await start(source="fake", signed_in=False)
    assert (await other.get("/api/search", params={"q": "silver"})).status == 401


async def test_nothing_is_found_while_the_layers_are_off_or_with_no_source(start):
    client = await start(source="fake")
    answer = await search(client, "silver testwave")
    assert (answer["ships"], answer["planes"], answer["results"], answer["remote"]) == ("off", "off", [], None)
    assert answer["key"] == "SILVERTESTWAVE" and answer["short"] is False
    answer = await search(client, "s")
    assert answer["short"] is True and answer["results"] == []
    none = await start(source="none")
    await none.post("/api/layers", json={"ships": True, "planes": True})
    answer = await search(none, "silver testwave")
    assert (answer["ships"], answer["planes"], answer["results"], answer["remote"]) == ("on", "on", [], None)
    assert (await search(none, {"q": "BRL9001", "remote": "1"}))["remote"] is None   # no source to ask


async def test_the_fixed_made_up_craft_are_found(start):
    client = await start(source="fake")
    assert (await (await client.post("/api/layers", json={"ships": True, "planes": True})).json()) == \
        layers(ships=True, planes=True)
    await until(lambda: "s:200000001" in client.engine.world.items and "p:000b02" in client.engine.world.items)

    answer = await search(client, "1111117")
    first = answer["results"][0]
    assert (first["id"], first["name"], first["group"], first["match"]) == ("s:200000001", "SILVER TESTWAVE", 0, "imo")
    assert (first["imo"], first["mmsi"], first["callsign"], first["flag"], first["type"], first["cls"]) == (
        "1111117", "200000001", "QX7TW", "Malta", "General cargo ship", 1)
    assert (first["lat"], first["lon"], first["from"]) == (45.8, -6.2, "held")
    assert first["ts"] <= answer["now"]

    answer = await search(client, "testwave")
    assert [(r["name"], r["group"]) for r in answer["results"]][:2] == [("TESTWAVE PILOT", 2), ("SILVER TESTWAVE", 3)]
    pilot = answer["results"][0]
    assert (pilot["imo"], pilot["near"]) == (None, "Port of Helsinki") and pilot["near_km"] < 20

    assert (await search(client, "st test eclair"))["results"][0]["name"] == "ST. TEST-ÉCLAIR"
    assert (await search(client, "St. Test-Éclair"))["results"][0]["group"] == 1
    assert (await search(client, "200000002"))["results"][0]["name"] == "NORTHERN TESTER"
    tanker = (await search(client, "qx2nt"))["results"][0]
    assert (tanker["name"], tanker["match"], tanker["group"]) == ("NORTHERN TESTER", "callsign", 1)

    answer = await search(client, "QX-TBB")
    jet = answer["results"][0]
    assert (jet["id"], jet["group"], jet["registration"], jet["hex"], jet["operator"], jet["kind"]) == (
        "p:000b02", 1, "QX-TBB", "000b02", "Charter operator", 1)
    assert answer["remote"] is None                          # a plane held already matches
    answer = await search(client, "000b01")
    airliner = answer["results"][0]
    assert (airliner["id"], airliner["name"], airliner["group"], airliner["match"]) == ("p:000b01", "BRL204", 0, "hex")
    assert (airliner["type"], airliner["callsign"]) == ("Airbus A320neo (A20N)", "BRL204")
    assert answer["remote"] is None

    answer = await search(client, "zzqqzz")
    assert answer["results"] == [] and answer["more"] is False


async def test_the_hidden_plane_is_found_by_the_made_up_lookup(start, monkeypatch):
    monkeypatch.setattr(fake_fleet, "FOUND_KEEP_SECONDS", 1.0)
    client = await start(source="fake")
    await client.post("/api/layers", json={"planes": True})
    await until(lambda: "p:000b01" in client.engine.world.items)
    answer = await search(client, "BRL9001")
    assert answer["remote"] == {"by": "callsign", "value": "BRL9001", "state": "offered"}
    assert answer["results"] == [] and "p:000b09" not in client.engine.world.items
    began = time.monotonic()
    answer = await search(client, {"q": "BRL9001", "remote": "1"})
    assert time.monotonic() - began >= fake_fleet.LOOKUP_SECONDS - 0.05
    assert answer["remote"] == {"by": "callsign", "value": "BRL9001", "state": "found"}
    found = answer["results"][0]
    assert (found["id"], found["from"], found["group"], found["registration"]) == (
        "p:000b09", "remote", 1, "QX-FAR")
    assert (round(found["lat"]), round(found["lon"])) == (-30, -20)
    assert "p:000b09" in client.engine.world.items
    # Asked again a moment later: a plane held now matches, nobody is asked.
    lookups = client.engine.search.lookups
    assert (await search(client, {"q": "BRL9001", "remote": "1"}))["remote"] is None
    assert client.engine.search.lookups == lookups
    # Within 2 seconds of a lookup, another one is "busy".
    answer = await search(client, {"q": "QX-NOPE", "remote": "1"})
    assert answer["remote"] == {"by": "registration", "value": "QX-NOPE", "state": "busy"}
    # It leaves after FOUND_KEEP_SECONDS, unless it is followed.
    await until(lambda: "p:000b09" not in client.engine.world.items, timeout=4)
    await asyncio.sleep(1.0)
    answer = await search(client, {"q": "QX-FAR", "remote": "1"})
    assert answer["remote"]["state"] == "found"             # the answer kept a minute: ... not in the world
    assert answer["results"][0]["id"] == "p:000b09"         # ... so it was looked up again
    answer = await search(client, {"q": "000b0a", "remote": "1"})
    assert answer["remote"]["state"] in ("none", "busy")


# ---------------------------------------- the real source against a stand-in

def made_up_answer(aircraft):
    now = time.time()
    return {"ac": aircraft, "ctime": int(now * 1000), "msg": "No error", "now": int(now * 1000),
            "ptime": 1, "total": len(aircraft)}


FLYING = {"hex": "000c01", "flight": "QXA77   ", "r": "QX-ABC", "t": "A20N", "desc": "Made-up jet",
          "ownOp": "Test operator", "lat": 10.5, "lon": 20.5, "seen_pos": 2.0, "seen": 1.0, "gs": 420.0,
          "track": 90.0, "alt_baro": 31000, "category": "A3"}
# What the registration request answered on 2 December 2026: an entry of another address, no position.
ODD = {"alt_baro": 31000, "hex": "000c99", "messages": 10, "mlat": [], "nac_p": 9, "r": "QX-ODD",
       "rssi": -20.0, "seen": 4.0, "sil": 3, "sil_type": "perhour", "t": "A20N", "tisb": [], "type": "adsb_icao"}
STALE = {**FLYING, "hex": "000c03", "flight": "QXA78", "r": "QX-OLD", "seen_pos": 300.0}


@pytest.fixture
async def stand_in(aiohttp_server):
    """adsb.fi, made up, on 127.0.0.1: notes every request."""
    asked: list[tuple[str, str]] = []

    async def answer(request: web.Request) -> web.Response:
        asked.append((request.path, request.headers.get("User-Agent", "")))
        path = request.path
        aircraft = []
        if path == "/api/v2/callsign/QXA77":
            aircraft = [FLYING]
        elif path == "/api/v2/hex/000c01":
            aircraft = [FLYING]
        elif path == "/api/v2/registration/QX-ODD":
            aircraft = [ODD]
        elif path == "/api/v2/registration/QX-OLD":
            aircraft = [STALE]
        elif path == "/api/v2/callsign/QXA500":
            return web.Response(status=429, text="slow down")
        return web.json_response(made_up_answer(aircraft))

    app = web.Application()
    app.router.add_get("/{tail:.*}", answer)
    server = await aiohttp_server(app, host="127.0.0.1")
    server.asked = asked
    return server


@pytest.fixture
def quick(monkeypatch, stand_in):
    monkeypatch.setattr(adsbfi, "API", f"http://127.0.0.1:{stand_in.port}/api")
    monkeypatch.setattr(adsbfi, "MIN_INTERVAL_SECONDS", 0.05)
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 600.0)    # no world lists in these tests
    monkeypatch.setattr(search_module, "REMOTE_SPACING_SECONDS", 0.1)
    return stand_in


async def test_the_real_source_looks_one_plane_up(start, quick):
    client = await start(source="live")
    await client.post("/api/layers", json={"planes": True})
    answer = await search(client, "QXA77")
    assert answer["remote"]["state"] == "offered" and quick.asked == []
    answer = await search(client, {"q": "qxa77", "remote": "1"})
    assert answer["remote"] == {"by": "callsign", "value": "QXA77", "state": "found"}
    result = answer["results"][0]
    assert {key: result[key] for key in ("id", "name", "callsign", "registration", "hex", "type", "operator",
                                         "from", "group", "match", "lat", "lon")} == {
        "id": "p:000c01", "name": "QXA77", "callsign": "QXA77", "registration": "QX-ABC", "hex": "000c01",
        "type": "Made-up jet (A20N)", "operator": "Test operator", "from": "remote", "group": 1,
        "match": "callsign", "lat": 10.5, "lon": 20.5}
    assert quick.asked == [("/api/v2/callsign/QXA77", PLAIN_USER_AGENT)]
    assert "@" not in PLAIN_USER_AGENT
    source = next(s for s in client.engine.sources if s.id == "adsbfi")
    assert source._planes["p:000c01"].keep_until - time.monotonic() > adsbfi.KEEP_SECONDS

    # Not shaped like anything: nobody is asked.
    assert (await search(client, {"q": "made up", "remote": "1"}))["remote"] is None
    # A registration answered with ANOTHER address and no position: not accepted.
    await asyncio.sleep(0.15)
    answer = await search(client, {"q": "QX-ODD", "remote": "1"})
    assert answer["remote"]["state"] == "none" and answer["results"] == []
    assert "p:000c99" not in client.engine.world.items
    # A position older than a minute: not accepted either.
    await asyncio.sleep(0.15)
    assert (await search(client, {"q": "QX-OLD", "remote": "1"}))["remote"]["state"] == "none"
    # By address.
    await asyncio.sleep(0.15)
    client.engine.world.remove("adsbfi", ["p:000c01"])
    source._planes.pop("p:000c01")
    client.engine.search.index(force=True)
    answer = await search(client, {"q": "000C01", "remote": "1"})
    assert answer["remote"] == {"by": "hex", "value": "000c01", "state": "found"}
    # Asked again within the minute: given again, nobody asked.
    count = len(quick.asked)
    await asyncio.sleep(0.15)
    assert (await search(client, {"q": "QX-ODD", "remote": "1"}))["remote"]["state"] == "none"
    assert len(quick.asked) == count
    assert [path for path, _ in quick.asked] == ["/api/v2/callsign/QXA77", "/api/v2/registration/QX-ODD",
                                                 "/api/v2/registration/QX-OLD", "/api/v2/hex/000c01"]
    # A refusal: failed, and the line rests (the search then says failed at once, asking nobody).
    await asyncio.sleep(0.15)
    assert (await search(client, {"q": "QXA500", "remote": "1"}))["remote"]["state"] == "failed"
    count = len(quick.asked)
    await asyncio.sleep(0.15)
    assert (await search(client, {"q": "QXA501", "remote": "1"}))["remote"]["state"] == "failed"
    assert len(quick.asked) == count
    # Planes off: the plane goes, and nothing is asked any more.
    await client.post("/api/layers", json={"planes": False})
    assert (await search(client, {"q": "QXA77", "remote": "1"}))["remote"] is None
    assert len(quick.asked) == count


async def test_a_plane_found_remotely_is_kept_two_minutes_then_dropped(start, quick, monkeypatch):
    monkeypatch.setattr(adsbfi, "FOUND_KEEP_SECONDS", 0.5)
    client = await start(source="live")
    await client.post("/api/layers", json={"planes": True})
    answer = await search(client, {"q": "QXA77", "remote": "1"})
    assert answer["remote"]["state"] == "found" and "p:000c01" in client.engine.world.items
    await until(lambda: "p:000c01" not in client.engine.world.items, timeout=4)


async def test_places_and_positions_through_the_route(start):
    """docs/ARCHITECTURE.md, "Place search": the made-up place list, whatever
    layer is on, and nothing asked anywhere."""
    client = await start(source="fake")
    answer = await search(client, "Testhaven")                    # every layer off: places all the same
    assert answer["place_lists"] == "fake" and answer["results"] == [] and answer["position"] is None
    assert [(p["id"], p["kind"], p["group"]) for p in answer["places"]] == [
        ("q:9000101", "port", 1), ("g:9000001", "town", 1), ("a:QQTH", "airport", 2)]
    port = answer["places"][0]
    assert set(port) == {"id", "kind", "what", "name", "town", "region", "country", "cc", "codes", "match", "group",
                         "also", "lat", "lon", "bbox", "zoom"}
    finland = (await search(client, "Finland"))["places"][0]
    assert (finland["id"], finland["bbox"], finland["what"]) == ("c:FI", [20.6, 59.8, 31.6, 70.1], "Country")
    assert (await search(client, "QHX"))["places"][0]["id"] == "a:QQHV"
    await client.post("/api/layers", json={"ships": True, "planes": True})
    await until(lambda: "s:200000003" in client.engine.world.items)
    answer = await search(client, "60°10'N 24°56'E")
    assert answer["position"]["near"] == "Harjuvik, Finland" and answer["results"] == [] and answer["places"] == []
    assert answer["remote"] is None
    answer = await search(client, "testwave")                    # ships as before; no place of that name
    assert answer["results"][0]["name"] == "TESTWAVE PILOT" and answer["places"] == []
    none = await start(source="none")
    answer = await search(none, "Testhaven")
    assert (answer["place_lists"], answer["places"]) == ("none", [])
    assert (await search(none, "51.5, -0.1"))["position"] == {"lat": 51.5, "lon": -0.1, "near": None, "near_km": None}


def test_found_planes_are_kept_two_minutes():
    assert adsbfi.FOUND_KEEP_SECONDS == 120.0 and fake_fleet.FOUND_KEEP_SECONDS == 120.0
    assert search_module.REMOTE_SPACING_SECONDS == 2.0 and search_module.REMOTE_KEEP_SECONDS == 60.0
    assert search_module.REMOTE_WAIT_SECONDS == 10.0 and search_module.REBUILD_SECONDS == 5.0
    assert json.dumps(adsbfi.LOOKUP_PATHS) == json.dumps(
        {"callsign": "v2/callsign", "registration": "v2/registration", "hex": "v2/hex"})
