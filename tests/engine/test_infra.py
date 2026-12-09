"""Ports and airports on the map (docs/ARCHITECTURE.md, "Ports and airports on the map").

The marks of one view (GET /api/infra), the card of one place (GET
/api/infra/<id>), the one address a card may open (POST /api/open
{"place": ...}), and a plane's planned destination. Nothing here reaches
the network: the made-up place list and the made-up fleet only.
"""

import sqlite3

import pytest

from engine import infra
from engine.placedb import PlaceDB, open_fake
from engine.protocol import KIND_PLANE, KIND_SHIP
from engine.world import World

from conftest import layers, next_message, open_ws

WORLD = "bbox=-180,-85,180,85"


async def marks(client, query):
    reply = await client.get(f"/api/infra?{query}")
    assert reply.status == 200
    return await reply.json()


def ids(answer):
    return [mark["id"] for mark in answer["marks"]]


# ------------------------------------------------------------- the switches


async def test_ports_and_airports_are_the_last_two_layers_and_off_at_start(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    # (Travel advice comes after them.)
    assert list(state["layers"])[-3:-1] == ["ports", "airports"] and state["layers"] == layers()
    assert state["settings"]["ports_on"] is False and state["settings"]["airports_on"] is False
    # Nothing while they are off, and no card either.
    answer = await marks(client, f"{WORLD}&zoom=9")
    assert answer["marks"] == [] and answer["ports"] is False and answer["airports"] is False
    assert (await client.get("/api/infra/a:QQHV")).status == 404
    reply = await client.post("/api/layers", json={"ports": True, "airports": True})
    assert await reply.json() == layers(ports=True, airports=True)
    assert (await client.get("/api/infra/a:QQHV")).status == 200
    # Each card only while its own layer is on.
    await client.post("/api/layers", json={"airports": False})
    assert (await client.get("/api/infra/a:QQHV")).status == 404
    assert (await client.get("/api/infra/n:9000211")).status == 200
    # Remembered like the other switches: as settings the page restores.
    reply = await client.put("/api/settings", json={"ports_on": True, "airports_on": False})
    assert reply.status == 200 and (await reply.json())["ports_on"] is True


async def test_without_the_lists_there_is_nothing_and_it_says_so(start):
    client = await start(source="none")
    await client.post("/api/layers", json={"ports": True, "airports": True})
    answer = await marks(client, f"{WORLD}&zoom=9")
    assert answer == {"ports": True, "airports": True, "lists": "none", "zoom": 9.0, "marks": [], "more": False}
    assert (await client.get("/api/infra/a:QQHV")).status == 404
    assert (await client.post("/api/open", json={"place": "wikipedia:a:QQHV"})).status == 404


@pytest.mark.parametrize("query", [
    "", "bbox=1,2,3&zoom=4", "bbox=1,2,3,4", "bbox=a,b,c,d&zoom=4", "bbox=1,2,3,4&zoom=x",
    "bbox=nan,0,1,1&zoom=4", "bbox=0,0,1,1&zoom=inf", "bbox=1e999,0,1,1&zoom=4", "bbox=0,0,1,1&zoom=25",
    "bbox=0,0,1,1&zoom=-1", "bbox=0,10,1,5&zoom=4", "bbox=0,-95,1,5&zoom=4", "bbox=0,0,200,5&zoom=4",
    "bbox=0,0,1,1,2&zoom=4", "bbox=,,,&zoom=4"])
async def test_a_bad_view_is_a_400_never_a_500(start, query):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ports": True, "airports": True})
    reply = await client.get(f"/api/infra?{query}")
    assert reply.status == 400 and "error" in await reply.json()


@pytest.mark.parametrize("wrong", ["x", "a:", "a:QQHV/../x", "z:QQHV", "a:" + "Q" * 41, "g:9000002", "c:FI",
                                   "a:NOPE", "q:9000999"])
async def test_a_card_of_no_port_or_airport_is_a_404(start, wrong):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ports": True, "airports": True})
    assert (await client.get(f"/api/infra/{wrong}")).status == 404


# ------------------------------------------------------------- the marks of a view


async def test_the_marks_follow_the_zoom_rules(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ports": True, "airports": True})
    # Zoomed far out: nothing at all.
    assert ids(await marks(client, f"{WORLD}&zoom=3")) == []
    # From zoom 4 the large ones: the large airport and the large port.
    answer = await marks(client, f"{WORLD}&zoom=4")
    assert ids(answer) == ["a:QQHV", "n:9000211"]
    airport, port = answer["marks"]
    assert airport == {"id": "a:QQHV", "kind": "airport", "lat": 60.32, "lon": 24.96, "size": "large", "rank": 3,
                       "code": "QHX", "name": "Harjuvik Testfield Airport", "mark_from": 4, "name_from": 7}
    assert (port["size"], port["mark_from"], port["name_from"]) == ("large", 4, 5)
    # Medium ports from 6, medium airports from 7, small ports from 8.
    assert set(ids(await marks(client, f"{WORLD}&zoom=6"))) == {"a:QQHV", "n:9000211", "n:9000212", "n:9000213"}
    assert {"a:QQTH", "a:QQUV"} <= set(ids(await marks(client, f"{WORLD}&zoom=7")))
    assert "n:9000214" in ids(await marks(client, f"{WORLD}&zoom=8"))
    # From 9: the very small ports (and those without a rank), and small airports with scheduled
    # flights; Koskela Field has none, so it is never drawn.
    found = set(ids(await marks(client, f"{WORLD}&zoom=9")))
    assert {"a:QQSC", "n:9000215", "q:9000104", "q:9000101"} <= found and "a:QQ12" not in found
    # The larger first; at the same size, airports before ports.
    ranks = [mark["rank"] for mark in (await marks(client, f"{WORLD}&zoom=9"))["marks"]]
    assert ranks == sorted(ranks, reverse=True)


async def test_only_the_layers_that_are_on_are_answered(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ports": True})
    assert {mark["kind"] for mark in (await marks(client, f"{WORLD}&zoom=9"))["marks"]} == {"port"}
    await client.post("/api/layers", json={"ports": False, "airports": True})
    assert {mark["kind"] for mark in (await marks(client, f"{WORLD}&zoom=9"))["marks"]} == {"airport"}


async def test_a_view_across_the_180_degree_line_holds_both_sides(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ports": True, "airports": True})
    # West greater than east: the box spans the 180 degree line.
    found = ids(await marks(client, "bbox=179,64,-179,66&zoom=9"))
    assert set(found) == {"a:QQUV", "a:QQSC", "n:9000213", "n:9000214"}
    # One side only.
    assert set(ids(await marks(client, "bbox=179,64,180,66&zoom=9"))) == {"a:QQUV", "n:9000213"}
    assert set(ids(await marks(client, "bbox=-180,64,-179,66&zoom=9"))) == {"a:QQSC", "n:9000214"}


async def test_at_most_so_many_marks_the_larger_first(start, monkeypatch):
    monkeypatch.setattr(infra, "MARKS_MOST", 3)
    client = await start(source="fake")
    await client.post("/api/layers", json={"ports": True, "airports": True})
    answer = await marks(client, f"{WORLD}&zoom=9")
    assert answer["more"] is True and len(answer["marks"]) == 3
    assert ids(answer)[:2] == ["a:QQHV", "n:9000211"]


def test_the_marks_that_do_not_fit_are_spread_over_the_view():
    rows = [{"id": f"x{index}", "rank": 0, "lat": 10 + (index % 50) * 0.01, "lon": 0.0} for index in range(500)]
    rows += [{"id": f"y{index}", "rank": 0, "lat": 15.0, "lon": 9.0 + index * 0.001} for index in range(10)]
    rows.insert(0, {"id": "big", "rank": 3, "lat": 19.0, "lon": 1.0})
    chosen, more = infra._spread(rows, (0.0, 10.0, 10.0, 20.0), 20)
    assert more and len(chosen) == 20 and chosen[0]["id"] == "big"
    # The ten in the other corner are not crowded out by the five hundred in the first one.
    assert sum(row["id"].startswith("y") for row in chosen) >= 9
    # Across the 180 degree line the parts are counted from the west edge.
    rows = [{"id": f"e{index}", "rank": 0, "lat": 0.0, "lon": 175.0} for index in range(50)]
    rows += [{"id": "w", "rank": 0, "lat": 0.0, "lon": -175.0}]
    chosen, _ = infra._spread(rows, (170.0, -5.0, -170.0, 5.0), 5)
    assert "w" in [row["id"] for row in chosen]
    assert infra._spread(rows[:3], (170.0, -5.0, -170.0, 5.0), 5) == (rows[:3], False)


def test_a_coded_port_on_the_spot_of_a_ranked_one_is_drawn_once():
    db = open_fake()
    try:
        db._db.execute("INSERT INTO place VALUES ('q:9000777', 'port', 'Grauhafen', 'DE', NULL, 53.55, 8.58, 1, "
                       "NULL, 'fake')")
        db._db.execute("INSERT INTO locode VALUES ('DEQGH', 'q:9000777')")
        answer = infra.view(db, (8.0, 53.0, 9.0, 54.0), 9.0, True, False)
        found = {mark["id"]: mark for mark in answer["marks"]}
        assert "q:9000777" not in found and found["n:9000211"]["code"] == "DEQGH"
    finally:
        db.close()


def test_a_place_file_built_before_this_round_still_answers():
    """A file without the airport facts and runways (built before 7 December
    2026): the marks come, the cards say less, no runways are claimed."""
    db = open_fake()
    try:
        db._db.execute("DROP TABLE airport_info")
        db._db.execute("DROP TABLE runway")
        older = PlaceDB(db._db, "fake")
        assert not older.has_airport_info and not older.runways_known
        assert older.airport_info("a:QQHV") is None and older.runways("a:QQHV") is None
        answer = infra.view(older, (-180.0, -85.0, 180.0, 85.0), 9.0, True, True)
        assert "a:QQHV" in ids(answer) and "a:QQSC" not in ids(answer)    # no small airport is known to fly
        card = infra.Card(older, World(), {}, None, {}).answer("a:QQHV")
        assert card["runways"] is None and card["links"] == {"wikipedia": None, "site": None}
        assert card["size"] == "Large airport"
    finally:
        db.close()


def test_the_codes_of_a_view_are_read_in_one_go_without_the_newer_index():
    """A file built before 7 December 2026 has no index on airport_code's
    place id: the codes of a view's airports are read in a few queries, not
    one scan per mark, and they are the codes each card reads."""
    db = open_fake()
    try:
        db._db.execute("DROP INDEX airport_code_place")
        many = [(f"a:Z{n:03d}", f"Busy Field {n}", 60.0 + n / 100, 25.0 + n / 100) for n in range(600)]
        db._db.executemany("INSERT INTO place VALUES (?, 'airport', ?, 'FI', NULL, ?, ?, 0, 3, 'fake')", many)
        db._db.executemany("INSERT INTO airport_code VALUES (?, ?, ?)",
                           [(code, kind, place_id) for place_id, *_ in many
                            for kind, code in (("icao", place_id[2:]), ("iata", place_id[3:]))])
        statements = []
        db._db.set_trace_callback(statements.append)
        found = db.airports_in((-180.0, -85.0, 180.0, 85.0), (3, 2), True, 1500)
        db._db.set_trace_callback(None)
        assert len(found) > 600 and len(statements) <= 6
        for place_id, *_, iata, icao, _ in found:
            codes = db.airport_codes(place_id)
            assert [iata, icao] == [next((c for c in codes if len(c) == n), None) for n in (3, 4)]
        assert {row[0]: row[5:7] for row in found}["a:Z007"] == ("007", "Z007")
        statements.clear()
        db._db.set_trace_callback(statements.append)
        answer = infra.view(db, (-180.0, -85.0, 180.0, 85.0), 9.5, False, True)
        db._db.set_trace_callback(None)
        assert answer["marks"] and len(statements) <= 6
    finally:
        db.close()


# ------------------------------------------------------------- the cards


async def test_an_airports_card(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"planes": True, "airports": True})
    await next_message(ws, "upd")
    card = await (await client.get("/api/infra/a:QQHV")).json()
    await ws.close()
    assert card["kind"] == "airport" and card["title"] == "Harjuvik Testfield Airport (QHX / QQHV)"
    assert card["where"] == "Harjuvik, Finland" and card["size"] == "Large airport, scheduled flights"
    assert card["facts"] == [["Elevation", "179 ft (55 m)"], ["Codes", "IATA QHX, ICAO QQHV"]]
    # Runways in metres, longest first, with their surface in words.
    assert [(r["name"], r["length_m"], r["surface"], r["lit"], r["closed"]) for r in card["runways"]] == [
        ("04L/22R", 3500, "asphalt", True, False), ("04R/22L", 3060, "asphalt", True, False),
        ("15/33", 2901, "concrete", True, False), ("08/26", 1006, "grass", False, True)]
    assert card["links"] == {"wikipedia": "en.wikipedia.org", "site": "www.harjuvik-airport.example"}
    assert card["boards"] == "Departure and arrival boards are not available from free sources."
    assert card["credits"] == ["Test data: made up by Planeteer - MAATS, from nobody."]
    planes = card["planes"]
    assert planes["on"] and planes["km"] == 20 and planes["count"] >= planes["ground"] + planes["low"]
    assert planes["count"] > 0
    # Arriving and Leaving: planes within 100 km whose held route ends or starts here.
    for which in ("arriving", "leaving"):
        rows = card[which]
        assert rows["on"] and rows["km"] == 100 and rows["known"] <= rows["near"]
        assert rows["count"] == len(rows["rows"])
        assert all(row[0].startswith("p:") and 0 <= row[3] <= 100 for row in rows["rows"])
        assert [row[3] for row in rows["rows"]] == sorted(row[3] for row in rows["rows"])
    assert card["arriving"]["count"] + card["leaving"]["count"] > 0
    # A port's own parts are not an airport's.
    assert card["heading"] is None
    # The layers that are off say so: no counts are made up for them.
    assert card["ships"]["on"] is False and card["cameras_near"] is None and card["news_near"] is None
    assert card["weather"] == {"on": False, "in_view": False, "reading": None}


async def test_an_airports_card_with_the_planes_off(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"airports": True})
    card = await (await client.get("/api/infra/a:QQUV")).json()
    assert card["planes"]["on"] is False and card["planes"]["count"] == 0
    assert card["arriving"] == {"on": False, "km": 100.0, "near": 0, "known": 0, "count": 0, "rows": []}
    # Across the 180 degree line, with its own made-up runway.
    assert card["where"] == "Ulvak, Russia" and card["runways"][0]["name"] == "01/19"


async def test_a_ports_card_lists_the_ships_that_name_it(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"ships": True, "ports": True})
    await next_message(ws, "upd")
    card = await (await client.get("/api/infra/q:9000104")).json()
    assert card["kind"] == "port" and card["title"] == "Port of Koskela (FIQKO)"
    assert card["where"] == "Koskela, Finland" and card["codes"] == ["FIQKO"]
    assert card["runways"] is None and card["arriving"] is None and card["boards"] is None
    assert card["planes"] == {"on": False, "km": 20.0, "count": 0, "ground": 0, "low": 0}   # Planes off
    # The pilot boat's "FI QHV > FI QKO" names it (read by the destination rules).
    heading = card["heading"]
    assert heading["on"] and ["s:200000003", "TESTWAVE PILOT", "FI QHV > FI QKO"] in [row[:3] for row in heading["rows"]]
    # A busy port: ships within 10 km, stopped and moving.
    card = await (await client.get("/api/infra/q:9000101")).json()
    ships = card["ships"]
    assert ships["on"] and ships["count"] == ships["stopped"] + ships["moving"] and ships["count"] > 0
    assert card["heading"]["count"] >= len(card["heading"]["rows"]) > 0
    assert len(card["heading"]["rows"]) <= infra.ROWS_MOST
    # A ranked port: its size and where the size comes from.
    card = await (await client.get("/api/infra/n:9000211")).json()
    assert card["size"] == "Large port" and ["Listed by", "Natural Earth, size rank 3 (1 is the largest)"] in card["facts"]
    # With the ships off: nothing counted, and the card says so.
    await client.post("/api/layers", json={"ships": False})
    card = await (await client.get("/api/infra/q:9000101")).json()
    assert card["ships"]["on"] is False and card["heading"] == {"on": False, "count": 0, "rows": []}
    await ws.close()


async def test_weather_only_while_its_layer_is_on_and_the_place_in_view(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"airports": True, "weather": True})
    card = await (await client.get("/api/infra/a:QQHV")).json()
    assert card["weather"] == {"on": True, "in_view": False, "reading": None}       # no view yet
    client.engine._view = ((20.0, 58.0, 30.0, 62.0), 8.0, (60.0, 25.0))
    card = await (await client.get("/api/infra/a:QQHV")).json()
    assert card["weather"]["on"] and card["weather"]["in_view"]
    client.engine._view = ((170.0, 60.0, -170.0, 70.0), 8.0, None)                  # across the 180 degree line
    assert (await (await client.get("/api/infra/a:QQUV")).json())["weather"]["in_view"] is True
    assert (await (await client.get("/api/infra/a:QQHV")).json())["weather"]["in_view"] is False


# ------------------------------------------------------------- hidden planes


async def test_hidden_planes_are_never_counted_or_listed(start, monkeypatch):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"planes": True, "airports": True})
    planes = (await next_message(ws, "upd"))["items"]
    await ws.close()
    source = next(s for s in client.engine.sources if s.kind == "planes")
    # The made-up fleet's own hidden ones: never on the card.
    hidden = {item[0] for item in planes if source.hidden(item[0])}
    card = await (await client.get("/api/infra/a:QQHV")).json()
    listed = {row[0] for which in ("arriving", "leaving") for row in card[which]["rows"]}
    assert not hidden & listed
    # Every plane hidden: nothing is counted, nothing listed, no destination shown.
    monkeypatch.setattr(type(source), "hidden", lambda self, object_id: True)
    card = await (await client.get("/api/infra/a:QQHV")).json()
    assert card["planes"]["count"] == 0 and card["arriving"]["near"] == 0 and card["arriving"]["rows"] == []
    assert card["leaving"]["rows"] == []
    detail = await (await client.get(f"/api/object/{planes[0][0]}")).json()
    assert detail["destination"] is None


def test_arriving_and_leaving_are_chosen_by_the_routes_codes():
    db = open_fake()

    class Routes:
        def __init__(self, routes, hidden=()):
            self.routes, self.hiding = routes, set(hidden)

        def route_of(self, object_id):
            return self.routes.get(object_id)

        def hidden(self, object_id):
            return object_id in self.hiding

        def destination_of(self, object_id):
            return None

    world = World()
    here = {"iata": "QHX", "icao": "QQHV", "name": "Harjuvik Testfield Airport"}
    away = {"iata": "ZZZ", "icao": None, "name": "Elsewhere"}
    routes = {"p:a1": {"origin": away, "destination": here}, "p:a2": {"origin": here, "destination": away},
              "p:a3": {"origin": away, "destination": {"iata": "qhx"}},                  # lower case: the same
              "p:a4": {"origin": away, "destination": here},                             # too far
              "p:a5": {"origin": away, "destination": here},                             # hidden
              "p:a6": {"origin": away, "destination": {"iata": None, "icao": None}}}     # names nothing
    world.update("test-planes", [
        ["p:a1", KIND_PLANE, 60.6, 25.0, 300, 10, 0, 10, 0, "IN1", 0, 9000],
        ["p:a2", KIND_PLANE, 60.2, 24.9, 300, 10, 0, 10, 0, "OUT1", 0, 0],
        ["p:a3", KIND_PLANE, 60.9, 25.0, 300, 10, 0, 10, 0, "", 0, 20000],
        ["p:a4", KIND_PLANE, 62.0, 25.0, 300, 10, 0, 10, 0, "FAR1", 0, 30000],
        ["p:a5", KIND_PLANE, 60.4, 25.0, 300, 10, 0, 10, 0, "SECRET", 0, 2000],
        ["p:a6", KIND_PLANE, 60.4, 25.1, 300, 10, 0, 10, 0, "NONE1", 0, 2000],
        ["s:1", KIND_SHIP, 60.3, 24.9, 0, 0, 0, 0, 0, "BOAT", 0]])
    try:
        card = infra.Card(db, world, {"test-planes": Routes(routes, hidden={"p:a5"})}, None,
                          {"planes": True}).answer("a:QQHV")
        assert [row[:3] for row in card["arriving"]["rows"]] == [
            ["p:a1", "IN1", "Elsewhere (ZZZ)"], ["p:a3", "A3", "Elsewhere (ZZZ)"]]
        assert [row[:3] for row in card["leaving"]["rows"]] == [["p:a2", "OUT1", "Elsewhere (ZZZ)"]]
        assert card["arriving"]["near"] == 4 and card["arriving"]["known"] == 4
        # Within 20 km: one on the ground, one low (the hidden one is not counted).
        assert card["planes"] == {"on": True, "km": 20.0, "count": 2, "ground": 1, "low": 1}
    finally:
        db.close()


def test_a_ports_card_counts_the_planes_near_it_too():
    """The ask named "ships and planes nearby" for both kinds of card: a
    port's card counts the planes within 20 km (hidden ones never), and says
    so when Planes is off."""
    db = open_fake()

    class Planes:
        def hidden(self, object_id):
            return object_id == "p:b3"

        def route_of(self, object_id):
            return None

    world = World()
    world.update("test-planes", [
        ["p:b1", KIND_PLANE, 60.46, 26.95, 300, 10, 0, 10, 0, "LOW1", 0, 1500],
        ["p:b2", KIND_PLANE, 60.50, 26.90, 300, 10, 0, 10, 0, "HIGH1", 0, 30000],
        ["p:b3", KIND_PLANE, 60.45, 26.96, 300, 10, 0, 10, 0, "SECRET", 0, 1000],
        ["p:b4", KIND_PLANE, 61.00, 26.95, 300, 10, 0, 10, 0, "FAR1", 0, 1000]])
    try:
        card = infra.Card(db, world, {"test-planes": Planes()}, None, {"planes": True}).answer("q:9000104")
        assert card["kind"] == "port" and card["arriving"] is None and card["leaving"] is None
        assert card["planes"] == {"on": True, "km": 20.0, "count": 2, "ground": 0, "low": 1}
        card = infra.Card(db, world, {"test-planes": Planes()}, None, {}).answer("q:9000104")
        assert card["planes"] == {"on": False, "km": 20.0, "count": 0, "ground": 0, "low": 0}
    finally:
        db.close()


def test_the_real_lists_credit_each_source_with_its_own_terms():
    """Natural Earth is public domain, Wikidata CC0, OurAirports public domain."""
    db = open_fake()
    try:
        full = PlaceDB(db._db, "full")
        card = infra.Card(full, World(), {}, None, {}).answer("n:9000211")
        assert card["credits"][0] == "Port data: Natural Earth (public domain), Wikidata (CC0)"
        card = infra.Card(full, World(), {}, None, {}).answer("a:QQHV")
        assert card["credits"][0] == "Airport data: OurAirports (public domain)"
    finally:
        db.close()


# ------------------------------------------------------------- the links


@pytest.mark.parametrize("address, wikipedia, wanted", [
    ("https://en.wikipedia.org/wiki/X", True, "https://en.wikipedia.org/wiki/X"),
    ("https://www.example-airport.com/", False, "https://www.example-airport.com/"),
    ("https://en.wikipedia.org/wiki/X?y=1#z", True, "https://en.wikipedia.org/wiki/X?y=1#z"),
    ("http://en.wikipedia.org/wiki/X", True, None),                     # not https
    ("ftp://example.com/", False, None),
    ("https://en.wikipedia.org.example/wiki/X", True, None),           # a lookalike host
    ("https://wikipedia.org.evil.example/wiki/X", True, None),
    ("https://evilwikipedia.org/wiki/X", True, None),
    ("https://.wikipedia.org/wiki/X", True, None),
    ("https://www.example.com/", True, None),                           # not Wikipedia
    ("https://user@en.wikipedia.org/wiki/X", True, None),              # a name before the host
    ("https://user:pw@example.com/", False, None),
    ("https://example.com:8443/", False, None),                         # a port
    ("https://example.com:443/", False, None),
    ("https://example.com\\@evil.example/", False, None),              # a backslash
    ("https:\\\\example.com/", False, None),
    ("https://exa mple.com/", False, None),
    ("https://example.com/ä", False, None),
    ("https://localhost/", False, None),                                # not a public host
    ("https://127.0.0.1/", False, None),
    ("https://10.0.0.1/", False, None),
    ("https://[::1]/", False, None),
    ("https://example/", False, None),
    ("", False, None), (None, False, None), (3, False, None),
    ("https://" + "a" * 600 + ".com/", False, None),
])
def test_an_address_is_opened_only_when_it_is_plain_https_on_a_public_host(address, wikipedia, wanted):
    assert infra.link_ok(address, wikipedia=wikipedia) == wanted


async def test_a_cards_links_are_opened_by_the_engine_only(start):
    client = await start(source="fake")
    engine = client.engine
    opened_in_browser = []
    engine.open_in_browser = opened_in_browser.append
    # Its layer off: nothing.
    assert (await client.post("/api/open", json={"place": "wikipedia:a:QQHV"})).status == 404
    await client.post("/api/layers", json={"airports": True, "ports": True})
    assert (await client.post("/api/open", json={"place": "wikipedia:a:QQHV"})).status == 204
    assert (await client.post("/api/open", json={"place": "site:a:QQHV"})).status == 204
    assert engine.places_opened == ["https://en.wikipedia.org/wiki/Harjuvik_Testfield_Airport",
                                    "https://www.harjuvik-airport.example/"]
    assert opened_in_browser == []                          # --source fake opens nothing
    # The made-up lists' bad addresses are refused, whatever the page asks.
    for wrong in ("wikipedia:a:QQTH",      # a lookalike of Wikipedia's host
                  "site:a:QQTH",           # http
                  "wikipedia:a:QQUV",      # a name before the host
                  "site:a:QQUV",           # a port
                  "site:a:QQSC",           # a backslash
                  "wikipedia:a:QQ12", "wikipedia:n:9000211", "wikipedia:", "map:a:QQHV", "site:a:NOPE",
                  "https://en.wikipedia.org/wiki/X"):
        assert (await client.post("/api/open", json={"place": wrong})).status == 404, wrong
    assert len(engine.places_opened) == 2
    for wrong in ({"place": 3}, {"place": "wikipedia:a:QQHV", "news": "x"}):
        assert (await client.post("/api/open", json=wrong)).status == 400


def test_link_of_reads_only_the_lists_own_address():
    db = open_fake()
    try:
        assert infra.link_of(db, "a:QQHV", "wikipedia") == "https://en.wikipedia.org/wiki/Harjuvik_Testfield_Airport"
        assert infra.link_of(db, "a:QQHV", "photo") is None
        assert infra.link_of(None, "a:QQHV", "site") is None
        assert infra.link_of(db, "n:9000211", "site") is None
    finally:
        db.close()


# ------------------------------------------------------------- the small rules


def test_surfaces_and_port_sizes_in_words():
    assert infra.surface_words("ASP") == "asphalt" and infra.surface_words("Concrete") == "concrete"
    assert infra.surface_words("GRVL") == "grvl" and infra.surface_words("") is None
    assert infra.surface_words(None) is None
    assert [infra.port_class(size) for size in (8, 7, 6, 5, 4, 3, None)] == [
        "large", "large", "medium", "medium", "small", "very small", "very small"]


def test_a_news_item_may_name_a_place_without_its_airport_or_port_words():
    db = open_fake()
    try:
        assert infra._news_names(db.place("a:QQHV")) == ["HARJUVIK TESTFIELD", "HARJUVIK TESTFIELD AIRPORT"]
        assert infra._news_names(db.place("n:9000212")) == ["FLUSSHEIM", "PORT OF FLUSSHEIM"]
    finally:
        db.close()


def test_a_plane_destination_reading():
    db = open_fake()
    try:
        route = {"origin": {"iata": "ZZZ", "name": "Elsewhere", "country": "Nowhere", "lat": 1.0, "lon": 2.0},
                 "destination": {"iata": "QHX", "icao": "QQHV", "name": "Harjuvik Testfield Airport"}}
        found = infra.plane_destination(db, route, 60.0, 24.96, 400)
        assert found["planned"] is True and found["raw"] == "QHX" and found["two_way"] is None
        assert found["to"]["id"] == "a:QQHV" and found["to"]["kind"] == "airport"
        assert found["to"]["label"] == "QHX - Harjuvik Testfield Airport, Finland"
        assert 35 < found["km"] < 36 and found["hours"] == round(found["km"] / (400 * 1.852), 1)
        assert found["from"]["label"] == "ZZZ - Elsewhere, Nowhere" and found["from"]["id"] is None
        # Not in the lists and no point given: read, but nothing to show on the map.
        lost = infra.plane_destination(db, {"origin": None, "destination": {"iata": "ZZY"}}, 60.0, 25.0, 0)
        assert lost["to"]["lat"] is None and lost["km"] is None and lost["from"] is None
        assert infra.plane_destination(db, None, 0, 0, 0) is None
        assert infra.plane_destination(db, {"origin": None, "destination": None}, 0, 0, 0) is None
        assert infra.plane_destination(db, {"destination": {"iata": None, "icao": None}}, 0, 0, 0) is None
    finally:
        db.close()


def test_a_broken_place_file_is_no_500():
    """sqlite errors are caught by the route; here, a closed connection."""
    db = open_fake()
    db.close()
    with pytest.raises(sqlite3.Error):
        infra.view(db, (0.0, 0.0, 1.0, 1.0), 9.0, True, True)
