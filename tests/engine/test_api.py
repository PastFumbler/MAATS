"""The HTTP routes and websocket messages, with and without the fake source."""

import asyncio
import json

from conftest import ALL_SETTINGS, layers, next_message, open_ws
from engine import __version__
from engine.protocol import PLANE_KINDS, PLANE_SHAPES, plane_types, ship_types
from engine.sources.planefacts import airline_names

SOURCE_KEYS = {"id", "label", "kind", "state", "detail", "count", "age",
               "credit", "link", "credit_detail"}


def check_item(item):
    """An ITEM has exactly the contract's fields, each of the right type: 16
    for a ship (the four facts of "Ship filters") and 17 for a plane (the four
    of "Plane filters", then its shape, "Plane shapes")."""
    assert isinstance(item, list) and len(item) == (16, 17)[item[1]]
    oid, kind, lat, lon, speed, course, ts, heading, cls, name, size, alt = item[:12]
    if kind == 0:
        flag, type_no, ais_class, registry = item[12:]
        assert flag is None or (isinstance(flag, str) and flag)
        assert type(type_no) is int and 0 <= type_no <= 99
        assert ais_class in ("A", "B", None)
        assert registry is None or (isinstance(registry, str) and 1 <= len(registry) <= 80)
    else:
        airline, code, country, plane_kind, shape = item[12:]
        assert airline is None or (isinstance(airline, str) and len(airline) == 3 and airline.isupper())
        assert code is None or (isinstance(code, str) and 2 <= len(code) <= 4)
        assert country is None or (isinstance(country, str) and 1 <= len(country) <= 80)
        assert plane_kind is None or plane_kind in PLANE_KINDS
        assert shape is None or shape in PLANE_SHAPES
    number = (int, float)
    assert isinstance(oid, str) and oid[:2] == ("s:", "p:")[kind]
    assert kind in (0, 1) and type(kind) is int
    assert isinstance(lat, float) and -90 <= lat <= 90
    assert isinstance(lon, float) and -180 <= lon <= 180
    assert isinstance(speed, number) and speed >= 0
    assert course is None or (isinstance(course, number) and 0 <= course <= 360)
    assert isinstance(ts, float)
    assert heading is None or (isinstance(heading, number) and 0 <= heading <= 360)
    assert type(cls) is int and 0 <= cls <= (7, 5)[kind]
    assert name is None or isinstance(name, str)
    assert size is None or isinstance(size, number)
    if kind == 0:
        assert alt is None
    else:
        assert alt is None or isinstance(alt, number)   # a real plane may not say how high it is


async def test_state_shape_with_no_source(start):
    client = await start()
    state = await (await client.get("/api/state")).json()
    assert state == {
        "version": __version__,
        "layers": layers(),
        "sources": [],
        "packs": [],
        "settings": ALL_SETTINGS,
        "places": {"lists": "none", "built": None, "partial": False, "credits": []},   # nothing downloaded
        "ship_types": ship_types(),                     # the ship filter's type tree ("Ship filters")
        "plane_types": plane_types(),                   # the plane filter's families ("Plane filters")
        "plane_airlines": airline_names(),              # the real airlines' names (no fake source)
        "plane_airlines_from": "wikidata",
        # Never asked with --source none ("Knowing about updates").
        "update": {"current": __version__, "installed": False, "folder": None, "on": True, "check": "never",
                   "checked_at": None, "next_at": None, "latest": None, "dismissed": None,
                   "can_update": False, "failed": None, "job": None, "after_update": None,
                   "not_updated": None},
        "tour_auto": True,                              # the first-open tour opens by itself ("The first-open tour")
        "whats_new_auto": False,                        # What's new opens by itself only in an installed copy
    }


async def test_state_lists_fake_sources_as_off(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert [s["id"] for s in state["sources"]] == [
        "fake-ships", "fake-planes", "fake-cameras", "fake-weather", "fake-gfs", "fake-rainviewer",
        "fake-press", "fake-alerts", "fake-chokepoints", "fake-oil", "fake-world", "fake-trucking", "fake-diesel",
        "fake-markets", "fake-races",
        "fake-hazards", "fake-outbreaks", "fake-thp", "fake-who", "fake-us-advice", "fake-ca-advice", "fake-uk-advice", "fake-notices"]
    for source in state["sources"]:
        assert set(source) >= SOURCE_KEYS
        assert source["state"] == "off" and source["count"] == 0 and source["age"] is None
    assert [s["kind"] for s in state["sources"]] == ["ships", "planes", "cameras", "weather", "weather",
                                                     "weather", "news", "news", "news", "news", "news", "news", "news",
                                                     "markets", "races",
                                                     "hazards", "hazards", "hazards", "hazards", "advisories", "advisories",
                                                     "advisories", "advisories"]
    assert [s["label"] for s in state["sources"]] == [
        "Test ships", "Test planes", "Test cameras", "Test weather", "Test weather maps",
        "Test radar", "Test press", "Test alerts", "Test chokepoints", "Test oil price", "Test world today",
        "Test US trucking", "Test diesel price", "Test markets", "Test races",
        "Test hazards", "Test outbreaks", "Test outbreak reports (UK shape)", "Test outbreak news (WHO shape)",
        "Test travel advice (US shape)",
        "Test travel advice (Canada shape)", "Test travel advice (UK shape)",
        "Test notices for ships and planes"]
    # A camera source says a little more about itself, a news source whether
    # it is switched on; the others exactly the usual.
    ships, planes, cameras, weather, wxmaps, radar, *news, markets, races, hazards, outbreaks, uk_reports, who_news, \
        us_advice, ca_advice, uk_advice, notices = state["sources"]
    assert (set(ships) == set(planes) == set(weather) == set(wxmaps) == set(radar) == set(markets) == set(races)
            == SOURCE_KEYS)
    assert set(cameras) == SOURCE_KEYS | {"error", "licence", "default_on", "enabled"}
    assert all(set(entry) == SOURCE_KEYS | {"enabled", "opt_in"} for entry in news)
    # A hazard source says whether it is switched on and whether it starts off (WHO's outbreak news does).
    assert set(hazards) == set(outbreaks) == set(uk_reports) == set(who_news) == SOURCE_KEYS | {"enabled", "opt_in"}
    assert [entry["opt_in"] for entry in (hazards, outbreaks, uk_reports, who_news)] == [False, False, False, True]
    # Travel advice names its licence, and where it is written out; and whether it is a list of notices for
    # ships and planes (no government's advice).
    assert (set(us_advice) == set(ca_advice) == set(uk_advice) == set(notices)
            == SOURCE_KEYS | {"licence", "licence_link", "notice"})
    assert [us_advice["notice"], ca_advice["notice"], uk_advice["notice"], notices["notice"]] == [False, False, False, True]


async def test_state_lists_installed_packs(start, home):
    header = bytearray(127)
    header[:8] = b"PMTiles\x03"
    header[99] = 1                                      # vector tiles: a street map
    header[100], header[101] = 0, 10
    (home / "packs" / "world-z10.pmtiles").write_bytes(bytes(header) + b"tiles")
    (home / "packs" / "broken.pmtiles").write_bytes(b"not a pack")
    client = await start()
    state = await (await client.get("/api/state")).json()
    assert state["packs"] == [{"id": "world-z10", "file": "world-z10.pmtiles", "kind": "basemap",
                               "tiles": "vector", "minzoom": 0, "maxzoom": 10, "bytes": 132,
                               "catalog": "world-z10", "build": None}]


async def test_layers_switch_without_a_source(start):
    client = await start()
    ws = await open_ws(client)
    reply = await client.post("/api/layers", json={"ships": True})
    assert reply.status == 200 and await reply.json() == layers(ships=True)
    reply = await client.post("/api/layers", json={"planes": True, "ships": False})
    assert await reply.json() == layers(planes=True)
    assert await (await client.post("/api/layers", json={})).json() == layers(planes=True)
    # Nothing is ever sent but the hello and the status.
    await asyncio.sleep(0.7)
    await ws.close()
    kinds = {json.loads(frame.data)["t"] async for frame in ws if isinstance(frame.data, str)}
    assert kinds <= {"hello", "status"}


async def test_layers_reject_bad_bodies(start):
    client = await start(source="fake")
    for body in ({"ships": "yes"}, {"boats": True}, {"ships": 1}, [True], "ships"):
        assert (await client.post("/api/layers", json=body)).status == 400, body
    as_json = {"Content-Type": "application/json"}
    assert (await client.post("/api/layers", data=b"{not json", headers=as_json)).status == 400
    # Only a body that says it is JSON is read at all (a form on another web page cannot say so).
    for kind in ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data"):
        reply = await client.post("/api/layers", data=b'{"ships": true}', headers={"Content-Type": kind})
        assert reply.status == 415, kind
    assert (await client.post("/api/layers", data=b'{"ships": true}')).status == 415
    assert (await client.put("/api/settings", data=b'{"units": "nautical"}',
                             headers={"Content-Type": "text/plain"})).status == 415
    state = await (await client.get("/api/state")).json()
    assert state["layers"] == layers()


async def test_switching_a_layer_starts_and_stops_the_fake_source(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await next_message(ws, "hello")

    assert await (await client.post("/api/layers", json={"ships": True})).json() == \
        layers(ships=True)

    # The full picture arrives as an ordinary upd batch.
    upd = await next_message(ws, "upd")
    assert isinstance(upd["now"], float)
    assert len(upd["items"]) == 3000
    for item in upd["items"]:
        check_item(item)
        assert item[1] == 0
    ids = {item[0] for item in upd["items"]}
    assert len(ids) == 3000

    status = await next_message(ws, "status")
    while status["sources"][0]["state"] != "live":
        status = await next_message(ws, "status")
    ships, planes = status["sources"][:2]
    assert status["layers"] == layers(ships=True)
    assert ships["count"] == 3000 and ships["age"] == 0
    assert planes["state"] == "off" and planes["count"] == 0

    state = await (await client.get("/api/state")).json()
    assert state["sources"][0]["state"] == "live"

    # Off: the window is told they are all gone, and then hears nothing more.
    assert await (await client.post("/api/layers", json={"ships": False})).json() == \
        layers()
    gone = await next_message(ws, "gone")
    assert set(gone["ids"]) >= ids
    status = await next_message(ws, "status")
    while status["layers"]["ships"]:
        status = await next_message(ws, "status")
    assert status["sources"][0]["state"] == "off" and status["sources"][0]["count"] == 0

    await asyncio.sleep(1.0)
    await ws.close()
    late = [json.loads(frame.data)["t"] async for frame in ws if isinstance(frame.data, str)]
    assert "upd" not in late


async def test_planes_arrive_and_keep_reporting(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"planes": True})
    first = await next_message(ws, "upd")
    assert len(first["items"]) == 1500
    for item in first["items"]:
        check_item(item)
        assert item[1] == 1
    # 1,500 planes reporting every 5 to 15 seconds: a batch follows within moments.
    second = await next_message(ws, "upd")
    assert 0 < len(second["items"]) < 1500
    assert second["now"] > first["now"]
    await ws.close()


async def test_a_page_opened_later_gets_the_whole_picture(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ships": True, "planes": True})
    await asyncio.sleep(0.5)
    ws = await open_ws(client)
    upd = await next_message(ws, "upd")
    assert len(upd["items"]) == 4500
    await ws.close()


async def test_object_detail(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"ships": True, "planes": True})
    items = []
    while len(items) < 4500:
        items += (await next_message(ws, "upd"))["items"]
    moving_ship = next(i for i in items if i[1] == 0 and i[8] == 1 and i[4] > 5)  # at sea
    plane = next(i for i in items if i[1] == 1)

    for item, wanted, source in (
            (moving_ship, ["Type", "Flag", "MMSI", "Call sign", "Length and beam", "Draught",
                           "Status", "Speed", "Course", "Heading"], "Test ships"),
            (plane, ["Callsign", "Registration", "Type", "Operator", "Origin", "Destination",
                     "Altitude", "Ground speed", "Vertical rate", "Squawk"], "Test planes")):
        reply = await client.get(f"/api/object/{item[0]}")
        assert reply.status == 200
        detail = await reply.json()
        assert set(detail) == {"id", "kind", "cls", "name", "fields", "lat", "lon", "speed_kn",
                               "course", "ts", "source", "trail", "cameras_near", "destination", "shape",
                               "favourite"}
        # Its star ("Favourites (part 1)"): nothing starred here.
        assert detail["favourite"]["starred"] is False
        # What the map draws it as ("Plane shapes"): a plane's own, nothing for a ship.
        assert detail["shape"] == (item[16] if item is plane else None)
        # A ship's destination, read beside its plain row (about one ship in
        # five has none); a plane's is its planned route, when its feed holds one
        # ("Ports and airports on the map").
        rows = dict(detail["fields"])
        if item is plane:
            assert rows["Destination"]
            assert detail["destination"] is None or detail["destination"]["planned"] is True
        elif "Destination" in rows:
            assert detail["destination"]["raw"] == rows["Destination"]
            assert detail["destination"]["lists"] == "fake"
        else:
            assert detail["destination"] is None
        assert detail["cameras_near"] == []        # the Cameras layer is off
        assert detail["id"] == item[0] and detail["kind"] == item[1] and detail["cls"] == item[8]
        assert detail["name"] == item[9] and detail["source"] == source
        labels = [label for label, _ in detail["fields"]]
        assert [label for label in labels if label in wanted] == wanted  # present, in this order
        assert all(isinstance(value, str) and value for _, value in detail["fields"])
        trail = detail["trail"]
        assert len(trail) >= 2 and all(len(point) == 3 for point in trail)
        assert [p[2] for p in trail] == sorted(p[2] for p in trail)
        assert trail[-1] == [detail["lat"], detail["lon"], detail["ts"]]

    assert (await client.get("/api/object/s:000000000")).status == 404
    assert (await client.get("/api/object/nonsense")).status == 404
    await ws.close()


async def test_followed_object_reports_often(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"ships": True})
    items = (await next_message(ws, "upd"))["items"]
    ship = next(i for i in items if i[4] > 5)[0]  # ships report every 30 to 120 s otherwise
    await ws.send_str(json.dumps({"t": "follow", "id": ship}))
    await ws.send_str(json.dumps({"t": "view", "bbox": [-10, 40, 10, 60], "zoom": 5.2}))
    await ws.send_str("not json")                      # ignored, must not break the link
    await ws.send_str(json.dumps({"t": "view", "bbox": "everywhere"}))
    reports = 0
    async with asyncio.timeout(10):
        while reports < 2:
            upd = await next_message(ws, "upd")
            reports += sum(1 for item in upd["items"] if item[0] == ship)
    await ws.close()


async def test_settings_merge_persist_and_reject(start, home):
    client = await start()
    reply = await client.put("/api/settings", json={"map_style": "terrain", "units": "nautical"})
    assert reply.status == 200
    assert await reply.json() == {**ALL_SETTINGS, "map_style": "terrain", "units": "nautical"}
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["map_style"] == "terrain"

    for bad in ({"colour": "red"}, {"map_style": "sunset"}, {"units": "furlongs"}, {"units": 1},
                {"sound": False}, {"chart": ""}, {"chart": 7}, {"map_style": "terrain", "nope": 1},
                ["map_style"]):
        assert (await client.put("/api/settings", json=bad)).status == 400, bad
    assert (await client.put("/api/settings", data=b"null",
                             headers={"Content-Type": "application/json"})).status == 400
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["map_style"] == "terrain"  # a refused change alters nothing

    # A new engine on the same data folder reads the saved settings back.
    again = await start()
    state = await (await again.get("/api/state")).json()
    assert state["settings"] == {**ALL_SETTINGS, "map_style": "terrain", "units": "nautical"}


# ------------------------------------------------- places and destinations


async def test_state_names_the_made_up_place_list(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["places"] == {"lists": "fake", "built": None, "partial": False, "credits": [
        {"id": "fake-places", "credit": "", "credit_detail": "", "link": "", "licence": None}]}


async def test_state_names_a_downloaded_place_list(start, home):
    from test_placedb import make_file
    make_file(home / "places" / "places.sqlite", sources=("geonames", "wikidata", "naturalearth"))
    client = await start()
    state = await (await client.get("/api/state")).json()
    places = state["places"]
    assert places["lists"] == "full" and places["built"] == "2026-12-02T14:03:00Z"
    assert [credit["id"] for credit in places["credits"]] == ["geonames", "wikidata", "naturalearth"]
    geonames = places["credits"][0]
    assert geonames["credit"] == "GeoNames" and geonames["licence"] == "CC BY 4.0"
    assert geonames["link"] == "https://www.geonames.org/" and "GeoNames" in geonames["credit_detail"]
    # The engine lets go of the file when it stops.
    await client.close()
    assert client.engine.places is None


async def test_the_fixed_ships_say_where_they_are_going(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"ships": True})
    await next_message(ws, "upd")
    answers = {}
    for mmsi in ("200000001", "200000002", "200000003", "200000004"):
        reply = await client.get(f"/api/object/s:{mmsi}")
        assert reply.status == 200
        answers[mmsi] = await reply.json()
    await ws.close()

    silver = answers["200000001"]["destination"]
    assert silver["raw"] == "ESTRO" and silver["lists"] == "fake" and silver["from"] is None
    assert (silver["to"]["label"], silver["to"]["conf"]) == ("Estro, Spain", "probably")
    assert 1070 < silver["km"] < 1080
    tester = answers["200000002"]["destination"]["to"]
    assert (tester["label"], tester["conf"]) == ("SGQSM - Port Sandmere, Singapore", "sure")
    pilot = answers["200000003"]
    assert ["Destination", "FI QHV > FI QKO"] in pilot["fields"]       # the plain row stays as it was
    destination = pilot["destination"]
    assert destination["to"]["label"] == "FIQKO - Koskela, Finland"
    assert destination["from"]["label"] == "FIQHV - Harjuvik, Finland"
    assert 110 < destination["km"] < 120 and destination["hours"] is None   # moored
    eclair = answers["200000004"]["destination"]
    assert eclair["raw"] == "FOR ORDERS" and eclair["to"]["conf"] is None and eclair["km"] is None


async def test_a_planes_destination_is_its_planned_route(start):
    """A plane's destination is the airport its held route names, marked
    "planned" (the route was filed for its flight number and may be out of
    date); a plane without a held route has none ("Ports and airports on the map")."""
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"planes": True})
    planes = (await next_message(ws, "upd"))["items"]
    await ws.close()
    seen = 0
    for plane in planes[:12]:
        detail = await (await client.get(f"/api/object/{plane[0]}")).json()
        assert any(label == "Destination" for label, _ in detail["fields"])
        destination = detail["destination"]
        if destination is None:
            continue
        seen += 1
        assert destination["planned"] is True and destination["two_way"] is None
        assert destination["to"]["kind"] == "airport" and destination["to"]["conf"] == "sure"
        assert destination["to"]["label"].startswith(destination["raw"] + " - ")
    assert seen >= 1


async def test_a_two_way_destination_is_read_with_the_ships_course(start):
    # (Added by the fixer.) The engine hands the reader the ship's course: a
    # made-up ferry between Harjuvik and Old Test Harbour, heading south.
    client = await start(source="fake")
    item = ["s:299999999", 0, 59.8, 24.85, 12.0, 185.0, 0, 185, 70, "TEST FERRY", 120, None]
    answer = client.engine._destination(item, [["Destination", "EEQOT<>FIQHV"]])
    assert answer["two_way"] == "course" and answer["to"]["code"] == "EEQOT" and answer["from"]["code"] == "FIQHV"
    item[5] = 5.0                                                        # heading north
    assert client.engine._destination(item, [["Destination", "EEQOT<>FIQHV"]])["to"]["code"] == "FIQHV"
