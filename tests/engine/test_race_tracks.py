"""The track outlines of the races (docs/ARCHITECTURE.md, "Races", "Track
outlines"): the f1-circuits file, the matching, the Overpass question and
how its answer is read, what is kept in the data folder, the pacing, and the
route.

No network: f1-circuits and the Overpass server are played by a stand-in on
127.0.0.1. Every shape below is made up (made-up tracks at made-up places);
nothing of the real files is copied here. Everything is written to the
test's own temporary folder.
"""

import asyncio
import json
import math
from urllib.parse import parse_qs, urlsplit

import pytest
from aiohttp import web

from engine import PRODUCT
from engine.cameras.base import SourceError
from engine.news.fetch import Fetcher
from engine.races.fake import FakeTracks
from engine.races.handlist import CIRCUITS_FILE
from engine.races.tracks import (AROUND_METRES, BUSY_SECONDS, F1_COMMIT, MATCH_KM, RETRY_SECONDS, WAYS_MOST, F1Track,
                                 TrackFinder, answer, box_of, fit_box, kept_body, km, layout_of, match_f1,
                                 overpass_query, read_f1, read_kept, read_layouts, read_overpass, shape_of)

LOCAL = ("127.0.0.1",)
TRACK_KEYS = {"id", "state", "source", "name", "main", "extra", "start", "bbox"}


def ring(lat, lon, east_km=0.8, north_km=0.5, points=40, closed=True):
    """A made-up oval round (lat, lon), as [[lon, lat], ...]."""
    line = []
    for step in range(points):
        turn = 2 * math.pi * step / points
        line.append([round(lon + east_km * math.cos(turn) / (111.32 * math.cos(math.radians(lat))), 7),
                     round(lat + north_km * math.sin(turn) / 110.57, 7)])
    if closed:
        line.append(list(line[0]))
    return line


def f1_file(*tracks) -> bytes:
    """A made-up file in the shape of f1-circuits.geojson."""
    return json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"id": track_id, "Location": location, "Name": name, "opened": 2001,
                                           "firstgp": 2002, "length": 4000, "altitude": 10},
         "geometry": {"type": "LineString", "coordinates": line}}
        for track_id, name, location, line in tracks]}).encode()


TESTRING = ring(10.0, 20.0, closed=False)
SECOND = ring(-30.0, 140.0, closed=False)
F1_BODY = f1_file(("tl-2001", "Testland Ring", "Testville", TESTRING),
                  ("tl-2002", "Second Park", "Otherton", SECOND))
LICENCE = b"MIT License\n\nCopyright (c) made up for the tests\n"


def way(points, **tags) -> dict:
    """One way of an Overpass answer (out geom)."""
    return {"type": "way", "id": abs(hash(str(points))) % 10 ** 9, "tags": tags,
            "geometry": [{"lat": lat, "lon": lon} for lon, lat in points]}


def overpass(*ways, remark=None) -> bytes:
    data = {"version": 0.6, "generator": "Overpass API (made up)", "elements": list(ways)}
    if remark is not None:
        data["remark"] = remark
    return json.dumps(data).encode()


# An oval at (40, -80) in three ways joined end to end, a pit lane beside its "straight", a short cut
# across it, and a loose run-off road.
OVAL = ring(40.0, -80.0, east_km=1.2, north_km=0.6, points=60)
PIT = [OVAL[2], [OVAL[3][0], OVAL[3][1] - 0.0004], [OVAL[5][0], OVAL[5][1] - 0.0004], OVAL[6]]
CUT = [OVAL[15], [-80.0, 40.0], OVAL[45]]
RUNOFF = [OVAL[30], [OVAL[30][0] - 0.002, OVAL[30][1]]]
OVAL_ANSWER = overpass(way(OVAL[0:21], highway="raceway", name="Test Oval"),
                       way(OVAL[20:41], highway="raceway"),
                       way(OVAL[40:61], highway="raceway"),
                       way(PIT, highway="raceway", raceway="pit_lane", name="Pit Lane"),
                       way(CUT, highway="raceway", name="Infield cut"),
                       way(RUNOFF, highway="raceway"))


class StandIn:
    """f1-circuits under /f1/ and the Overpass server under /api/interpreter."""

    def __init__(self):
        self.files = {"/f1/LICENSE.md": LICENCE, "/f1/f1-circuits.geojson": F1_BODY}
        self.status: dict[str, int] = {}
        self.overpass: bytes = OVAL_ANSWER
        self.overpass_status = 200
        self.retry_after = None             # the Retry-After sent with a 429
        self.hold = None                    # an asyncio.Event the Overpass answer waits for
        self.f1_hold = None                 # ... and one the f1-circuits file waits for
        self.seen: list[web.Request] = []
        self.questions: list[str] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        if request.path == "/f1/f1-circuits.geojson" and self.f1_hold is not None:
            await self.f1_hold.wait()
        if request.path == "/api/interpreter":
            self.questions.append(parse_qs(urlsplit(str(request.url)).query)["data"][0])
            if self.hold is not None:
                await self.hold.wait()
            if self.overpass_status != 200:
                headers = {"Retry-After": str(self.retry_after)} if self.retry_after is not None else {}
                return web.Response(status=self.overpass_status, text="busy", headers=headers)
            return web.Response(body=self.overpass, content_type="application/json")
        if request.path in self.status:
            return web.Response(status=self.status[request.path])
        body = self.files.get(request.path)
        return web.Response(status=404) if body is None else web.Response(body=body)

    def paths(self) -> list[str]:
        return [request.path for request in self.seen]


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=1_765_000_000.0):
        self.now = now

    def __call__(self):
        return self.now


def finder(folder, service, clock=None, circuits=CIRCUITS_FILE) -> TrackFinder:
    made = TrackFinder(folder, f1_base=f"{service.base}/f1", overpass=f"{service.base}/api/interpreter",
                       clock=clock or Clock(), circuits=circuits)
    made.f1_hosts = made.overpass_hosts = LOCAL
    made.gap = 0.0
    return made


def race(own="test-gp", lat=10.0, lon=20.0, kind="circuit", place="Testville", name="Test Grand Prix"):
    return {"id": f"r:test:{own}", "kind": kind, "lat": lat, "lon": lon, "place": place, "name": name}


# ------------------------------------------------------------ f1-circuits

def test_the_f1_file_is_read_and_checked():
    tracks = read_f1(F1_BODY)
    assert [(track.id, track.name, track.location, len(track.points)) for track in tracks] == [
        ("tl-2001", "Testland Ring", "Testville", 40), ("tl-2002", "Second Park", "Otherton", 40)]
    assert tracks[0].points[0] == tuple(TESTRING[0])
    # A bad track costs that track only: no id, an id twice, a point out of range, one point, another shape.
    body = f1_file(("tl-2001", "Testland Ring", "Testville", TESTRING), ("", "No id", "x", TESTRING),
                   ("tl-2001", "Twice", "x", TESTRING), ("tl-2003", "Bad", "x", [[20, 10], [200, 10]]),
                   ("tl-2004", "Short", "x", [[20, 10]]), ("BAD ID", "Upper", "x", TESTRING),
                   ("tl-2005", "<b>Marked</b> Ring", "Town\x00", SECOND))
    data = json.loads(body)
    data["features"].append({"type": "Feature", "properties": {"id": "tl-2006"},
                             "geometry": {"type": "Point", "coordinates": [1, 2]}})
    data["features"].append({"type": "Feature", "properties": {"id": "tl-2007", "Name": "Multi"},
                             "geometry": {"type": "MultiLineString", "coordinates": [SECOND[:3], SECOND]}})
    tracks = read_f1(json.dumps(data).encode())
    assert [(track.id, track.name) for track in tracks] == [
        ("tl-2001", "Testland Ring"), ("tl-2005", "Marked Ring"), ("tl-2007", "Multi")]
    assert tracks[1].location == "Town" and len(tracks[2].points) == len(SECOND)
    for bad in (b"not json", b"[]", b'{"features": 3}', f1_file(("BAD", "x", "y", TESTRING)), b"[" * 100000):
        with pytest.raises(SourceError):
            read_f1(bad)


def test_a_race_is_matched_to_the_track_whose_line_passes_within_3_km():
    tracks = read_f1(F1_BODY)
    assert match_f1(tracks, 10.0, 20.0).id == "tl-2001"                     # the middle of the loop: 0.5 km from it
    assert match_f1(tracks, 10.0, 20.0 + 3.5 / 109.6).id == "tl-2001"      # 3.5 km east of the middle, 2.7 from the line
    assert match_f1(tracks, 10.0, 20.0 + 4.2 / 109.6) is None              # 3.4 km from the line
    assert match_f1(tracks, -30.0, 140.0).id == "tl-2002"
    assert match_f1(tracks, 0.0, 0.0) is None
    assert MATCH_KM == 3.0
    # Two tracks that near: the one named in the race's words wins, else the nearer.
    near = F1Track("tl-1", "Near Ring", "Nearby", ((20.0, 10.0), (20.001, 10.0)))
    far = F1Track("tl-2", "Far Ring", "Faraway", ((20.02, 10.0), (20.021, 10.0)))
    assert match_f1([far, near], 10.0, 20.005).id == "tl-1"
    assert match_f1([near, far], 10.0, 20.005, "Faraway Grand Prix").id == "tl-2"
    assert match_f1([near, far], 10.0, 20.005, "Far Ring, Testland").id == "tl-2"


def test_a_formula_1_weekend_round_set_on_the_town_finds_its_track_by_name_others_never_do():
    # A made-up calendar point 26 km from the track, in the town, as f1calendar.com writes some rounds.
    town = (10.0, 20.0 + 26 / 109.6)
    tracks = [F1Track("tl-2001", "Testland Ring", "Yas Testa", tuple(map(tuple, TESTRING))),
              F1Track("tl-2002", "São Testo Autódromo", "São Testo", tuple(map(tuple, SECOND)))]
    assert match_f1(tracks, *town, "Yas Testa Abu Testi") is None                      # by position only
    assert match_f1(tracks, *town, "Yas Testa Abu Testi", by_name=True).id == "tl-2001"
    assert match_f1(tracks, *town, "YAS TESTA", by_name=True).id == "tl-2001"
    # Whole words only, accents and case ignored, and never further than 50 km.
    assert match_f1(tracks, *town, "Yas Testament", by_name=True) is None
    assert match_f1(tracks, -30.0, 140.2, "Sao Testo", by_name=True).id == "tl-2002"
    assert match_f1(tracks, 10.0, 20.0 + 55 / 109.6, "Yas Testa", by_name=True) is None


async def test_only_the_formula_1_weekend_series_are_matched_by_name(home, service, fetcher):
    tracks = finder(home / "races" / "tracks", service)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    town = {"lat": 10.0, "lon": 20.0 + 26 / 109.6, "place": "Testville", "name": "Testville"}
    for series in ("f1", "f2", "f3", "f1-academy"):
        result = await tracks.track(race(f"town-{series}") | town | {"series": series}, fetcher)
        assert (result["state"], result["name"]) == ("found", "Testland Ring"), series
    assert service.questions == []
    # Formula E in the same town: its calendar's point is the town, so nobody is asked and there is none.
    service.overpass = overpass()
    for located in ("source", None):
        fe = race("town-fe") | town | {"series": "fe", "located": located}
        assert (await tracks.track(fe, fetcher))["state"] == "none"
    assert service.questions == []
    # A Formula E round placed on its circuit (by circuits.json) is asked of OpenStreetMap.
    on_circuit = race("circuit-fe") | town | {"series": "fe", "located": "circuit"}
    assert (await tracks.track(on_circuit, fetcher))["state"] == "none"
    assert len(service.questions) == 1


def test_the_f1_answer_closes_a_nearly_closed_line_and_marks_the_start():
    from engine.races.tracks import f1_answer
    track = read_f1(F1_BODY)[0]
    found = f1_answer("r:test:a", track)
    assert set(found) == TRACK_KEYS
    assert (found["state"], found["source"], found["name"]) == ("found", "f1-circuits", "Testland Ring")
    assert found["main"][0] == found["main"][-1] == found["start"] == [round(TESTRING[0][0], 6), TESTRING[0][1]]
    assert len(found["main"]) == 41 and found["extra"] == []
    west, south, east, north = found["bbox"]
    assert west < 20.0 < east and south < 10.0 < north
    # A line whose ends lie far apart stays open.
    open_line = F1Track("tl-9", "Open", "", ((20.0, 10.0), (20.01, 10.0), (20.02, 10.0)))
    assert len(f1_answer("r:test:b", open_line)["main"]) == 3


# ---------------------------------------------------------- OpenStreetMap

def test_the_overpass_question_is_small_and_names_the_two_kinds_of_way():
    query = overpass_query(29.18612, -81.07123)
    assert AROUND_METRES == 3000
    assert query.startswith("[out:json][timeout:25];")
    assert 'way["highway"="raceway"](around:3000,29.18612,-81.07123);' in query
    assert 'way["leisure"="track"]["sport"="motor"](around:3000,29.18612,-81.07123);' in query
    assert query.endswith("out geom;")


def test_the_longest_loop_is_the_main_track_and_the_rest_is_thinner():
    main, extra = read_overpass(OVAL_ANSWER)
    # The three ways of the oval, joined: one closed loop of all its points; never the pit lane.
    assert main[0] == main[-1]
    assert len(main) == 61
    assert {tuple(point) for point in main} == {(round(lon, 6), round(lat, 6)) for lon, lat in OVAL}
    assert [round(PIT[1][0], 6), round(PIT[1][1], 6)] not in main
    # The pit lane, the short cut (cut in two where it meets... nothing: it is one piece) and the run-off road.
    pieces = sorted(len(piece) for piece in extra)
    assert pieces == [2, 3, 4], pieces
    # A loop of only pit lanes is still better than no loop at all; a lone straight has none.
    assert read_overpass(overpass(way(OVAL, highway="raceway", name="Pit lane")))[0] is not None
    straight = [[-80.0, 40.0], [-79.99, 40.0], [-79.98, 40.0]]
    assert read_overpass(overpass(way(straight, highway="raceway"))) == (None, [straight])
    assert read_overpass(overpass()) == (None, [])
    # "Spitfire" is not a pit.
    assert read_overpass(overpass(way(OVAL, highway="raceway", name="Spitfire Loop")))[0] is not None


def test_a_bigger_loop_wins_over_a_smaller_one_made_of_the_same_junctions():
    # A figure of two loops sharing a straight: the outer loop (without the straight) is the longest.
    a, b, c, d = [0.0, 0.0], [0.02, 0.0], [0.02, 0.01], [0.0, 0.01]
    e, f = [0.04, 0.0], [0.04, 0.01]
    ways = [([tuple(a), tuple(b)], False), ([tuple(b), tuple(c)], False), ([tuple(c), tuple(d)], False),
            ([tuple(d), tuple(a)], False), ([tuple(b), tuple(e)], False), ([tuple(e), tuple(f)], False),
            ([tuple(f), tuple(c)], False)]
    main, extra = shape_of(ways)
    assert main[0] == main[-1] and len(main) == 7
    assert {tuple(point) for point in main} == {tuple(a), tuple(b), tuple(e), tuple(f), tuple(c), tuple(d)}
    assert extra == [[list(b), list(c)]] or extra == [[list(c), list(b)]]


def test_a_hostile_overpass_answer_is_refused_or_cut_down():
    for bad in (b"<html>busy</html>", b"[]", b'{"elements": 4}', b"[" * 100000):
        with pytest.raises(SourceError):
            read_overpass(bad)
    with pytest.raises(SourceError, match="could not finish"):
        read_overpass(overpass(way(OVAL), remark="runtime error: Query timed out in \"query\" at line 3"))
    # A way with a point out of range, nodes, relations, one-point ways and odd geometry are skipped.
    main, extra = read_overpass(overpass(
        way([[-80.0, 40.0], [-80.0, 95.0]]), {"type": "node", "lat": 40, "lon": -80},
        {"type": "relation", "members": []}, way([[-80.0, 40.0]]), {"type": "way", "geometry": "x"},
        {"type": "way", "geometry": [{"lat": "40", "lon": -80}, {"lat": 40.1, "lon": -80}]},
        way(OVAL, highway="raceway")))
    assert main is not None and extra == []


def test_kept_answers_are_checked_when_read():
    # What is kept is the ways (with their pit lane mark), not a loop: the loop depends on the race's layout rule.
    body = kept_body(1.0, 2.0, 5.0, [([tuple(point) for point in OVAL], False), ([tuple(p) for p in PIT], True)])
    good = json.loads(body)
    assert good["version"] == 2 and good["found"] is True and set(good) == {"version", "at", "lat", "lon", "found",
                                                                             "ways"}
    kept = read_kept(body)
    assert kept["found"] and kept["at"] == 5.0 and [(len(points), pit) for points, pit in kept["ways"]] == [
        (61, False), (4, True)]
    assert read_kept(kept_body(1.0, 2.0, 5.0, []))["found"] is False
    old = {"version": 1, "at": 5.0, "found": True, "main": OVAL, "extra": [PIT]}     # the first kind: asked again
    for bad in (old, {**good, "ways": [[[[1, 2]], False]]}, {**good, "ways": [[[[500, 1], [1, 1]], False]]},
                {**good, "ways": [[OVAL, "yes"]]}, {**good, "ways": [OVAL]}, {**good, "at": "x"},
                {**good, "ways": [[OVAL, False]] * (WAYS_MOST + 1)},
                {**good, "ways": [[[[-80 + step / 1e5, 40.0] for step in range(4100)], False]] * 5}):   # > 20,000 points
        assert read_kept(json.dumps(bad).encode()) is None
    assert read_kept(b"nonsense") is None


# A made-up speedway at (35, -85): an outer ring in three ways, and an infield road that leaves the ring at
# RING[5] and comes back at RING[25] in zig-zags. Three loops: the ring; the road course (the ring without its
# top arc, plus the infield road), the longest; and the infield loop (the top arc plus the infield road).
RING = ring(35.0, -85.0, east_km=1.0, north_km=0.5, points=60)
INFIELD = [RING[5]] + [[RING[5][0] + (RING[25][0] - RING[5][0]) * step / 12,
                        RING[5][1] + (RING[25][1] - RING[5][1]) * step / 12 - (0.0012 if step % 2 else 0.0026)]
                       for step in range(1, 12)] + [RING[25]]
SPEEDWAY = [way(RING[0:21], highway="raceway", name="Speedway"), way(RING[20:41], highway="raceway"),
            way(RING[40:61], highway="raceway"), way(INFIELD, highway="raceway", name="Infield")]


def loop_km(line) -> float:
    return sum(km(a[1], a[0], b[1], b[0]) for a, b in zip(line, line[1:]))


def speedway_loops() -> dict:
    """The made-up speedway's three loops' lengths, worked out from the shapes."""
    arc = loop_km(RING[5:26])
    whole = loop_km(RING)
    infield = loop_km(INFIELD)
    return {"ring": whole, "road": whole - arc + infield, "inner": arc + infield}


def test_a_layout_rule_picks_the_loop_of_that_length_or_the_outer_ring_of_an_oval():
    loops = speedway_loops()
    assert loops["road"] > loops["ring"] > loops["inner"]
    ways = [([(node["lon"], node["lat"]) for node in element["geometry"]], False) for element in SPEEDWAY]
    # No rule: the longest loop, the road course.
    main, extra = shape_of(ways)
    assert loop_km(main) == pytest.approx(loops["road"], rel=1e-3) and len(extra) == 1
    # A road course of a length: the loop nearest it.
    for name in ("road", "ring", "inner"):
        main, _ = shape_of(ways, loops[name] * 1.03)
        assert loop_km(main) == pytest.approx(loops[name], rel=1e-3), name
    # A length between the ring and the inner loop, nearer the inner one: the nearest is the inner loop, but
    # an oval's rule takes the outer ring, the loop of the two that encloses the most.
    between = (loops["ring"] + loops["inner"]) / 2 - 0.05
    assert abs(loops["ring"] - between) <= 0.12 * between and abs(between - loops["inner"]) <= 0.12 * between
    assert loop_km(shape_of(ways, between)[0]) == pytest.approx(loops["inner"], rel=1e-3)
    main, extra = shape_of(ways, between, oval=True)
    assert loop_km(main) == pytest.approx(loops["ring"], rel=1e-3)
    assert {tuple(point) for point in main} == {(round(lon, 6), round(lat, 6)) for lon, lat in RING}
    assert len(extra) == 1 and len(extra[0]) == len(INFIELD)
    # No loop within 12 % of the length: no main line (the finder then says "none").
    assert shape_of(ways, loops["road"] * 1.5) == (None, shape_of(ways, loops["road"] * 1.5)[1])
    assert shape_of(ways, loops["inner"] * 0.8, oval=True)[0] is None


def test_the_layout_rules_of_circuits_json_are_read_and_checked(tmp_path):
    rows = [
        {"id": "ring-a", "lat": 35.0, "lon": -85.0, "outline": {"nascar": {"oval": 4.8}, "imsa": 5.6, "wec": "none",
                                                                "*": 3.0}},
        {"id": "ring-b", "lat": 36.0, "lon": -85.0},                                          # no rule
        {"id": "ring-c", "lat": 37.0, "lon": -85.0, "outline": {"nascar": 99, "nope": 4, "imsa": {"oval": "x"},
                                                                "wec": 4.0}},
        {"id": "ring-d", "lat": 38.0, "lon": -85.0, "outline": "none"},
        {"id": "ring-e", "lat": 500.0, "lon": -85.0, "outline": {"wec": 4.0}},
        "not a row",
    ]
    path = tmp_path / "circuits.json"
    path.write_text(json.dumps({"version": 1, "circuits": rows}))
    layouts = read_layouts(path)
    # A bad value costs that value only; a row with nothing usable, or no usable point, is left out.
    assert [(one.id, one.rules) for one in layouts] == [
        ("ring-a", {"nascar": ("oval", 4.8), "imsa": ("road", 5.6), "wec": "none", "*": ("road", 3.0)}),
        ("ring-c", {"wec": ("road", 4.0)})]
    at = {"lat": 35.0 + 1.0 / 110.57, "lon": -85.0}                                            # 1 km away
    assert layout_of(layouts, at | {"series": "nascar"}) == ("oval", 4.8)
    assert layout_of(layouts, at | {"series": "wec"}) == "none"
    assert layout_of(layouts, at | {"series": "f1"}) == ("road", 3.0)                          # "*": any other
    assert layout_of(layouts, {"lat": 35.0 + 2.0 / 110.57, "lon": -85.0, "series": "nascar"}) is None  # 2 km away
    assert layout_of(layouts, {"lat": 37.0, "lon": -85.0, "series": "nascar"}) is None
    assert read_layouts(tmp_path / "missing.json") == [] and layout_of([], at) is None
    (tmp_path / "broken.json").write_text("{broken")
    assert read_layouts(tmp_path / "broken.json") == []


def test_the_real_circuits_json_rules_name_the_known_layouts():
    layouts = read_layouts(CIRCUITS_FILE)
    rows = json.loads(CIRCUITS_FILE.read_text(encoding="utf-8"))["circuits"]
    assert len(layouts) == sum(1 for row in rows if "outline" in row) >= 20          # none left out
    point = {row["id"]: {"lat": row["lat"], "lon": row["lon"]} for row in rows}
    # NASCAR on the Daytona and Indianapolis ovals, the Rolex 24 on Daytona's road course.
    assert layout_of(layouts, point["daytona"] | {"series": "nascar"}) == ("oval", 4.023)
    assert layout_of(layouts, point["indianapolis"] | {"series": "nascar"}) == ("oval", 4.023)
    assert layout_of(layouts, point["daytona"] | {"series": "imsa"}) == ("road", 5.729)
    # The 24 Hours of Le Mans and of the Nürburgring: their layouts are not to be had; the GT3 race at the
    # Nürburgring keeps the Formula 1 one; MotoGP at Le Mans gets the Bugatti circuit's length.
    assert layout_of(layouts, point["le-mans"] | {"series": "wec"}) == "none"
    assert layout_of(layouts, point["le-mans"] | {"series": "motogp"}) == ("road", 4.185)
    assert layout_of(layouts, point["nurburgring"] | {"series": "igtc"}) == "none"
    assert layout_of(layouts, point["nurburgring"] | {"series": "gtwc-europe"}) is None
    assert layout_of(layouts, point["cota"] | {"series": "nascar"}) == ("road", 3.862)
    assert layout_of(layouts, point["cota"] | {"series": "wec"}) is None
    # Every NASCAR oval of the typed calendar has its rule.
    events = json.loads((CIRCUITS_FILE.parent / "calendar.json").read_text(encoding="utf-8"))["events"]
    for event in events:
        if event["series"] == "nascar" and event["circuit"] != "coronado":
            assert layout_of(layouts, point[event["circuit"]] | {"series": "nascar"}) is not None, event["id"]


def test_a_very_branched_answer_is_searched_without_running_out_of_room():
    # A ring of 3,000 joints, each with a spur: a chain of 3,000 junctions (deeper than Python's own limit).
    centre_lat, joints = 50.0, 3000
    points = [(round(6.0 + 3.0 * math.cos(2 * math.pi * step / joints) / (111.32 * math.cos(math.radians(50))), 6),
               round(centre_lat + 3.0 * math.sin(2 * math.pi * step / joints) / 110.57, 6)) for step in range(joints)]
    ways = []
    for step, point in enumerate(points):
        ways.append(([point, points[(step + 1) % joints]], False))
        ways.append(([point, (round(point[0] + 0.0003, 6), round(point[1] + 0.0003, 6))], False))
    main, extra = shape_of(ways)
    assert main is not None and main[0] == main[-1] and len(main) == joints + 1 and len(extra) == 300
    # Cut down to 2,000 ways, as an Overpass answer is: no loop left, and still no trouble.
    assert read_overpass(overpass(*(way(points) for points, _ in ways)))[0] is None


def test_the_flight_fits_the_track_and_only_what_lies_near_it():
    main = [[lon, lat] for lon, lat in RING]
    pit = [[RING[44][0], RING[44][1] - 0.004], [RING[46][0], RING[46][1] - 0.004]]       # 0.44 km south of it
    hill = [[-85.0 + 0.012 + step * 0.004, 35.0] for step in range(150)]           # 55 km east, starting 0.1 km off
    ring_box = box_of([main])
    box = fit_box(main, [pit, hill])
    assert box[0] == ring_box[0] and box[2] < ring_box[2] + 2.1 / 91.2               # at most 2 km east of the ring
    assert box[1] == round(pit[0][1], 6) < ring_box[1] and box[3] == ring_box[3]
    assert km(box[1], box[0], box[1], box[2]) < 6.5
    assert fit_box(main, []) == ring_box
    assert fit_box(None, [pit, hill]) == box_of([pit, hill])                          # no main: every piece
    found = answer("r:test:x", "found", "osm", None, main, [pit, hill])
    assert found["bbox"] == box
    # Across the 180 degree line, the pieces near the track are put on its side.
    east = [[179.99, -17.7], [-179.995, -17.7], [-179.99, -17.69], [179.99, -17.69], [179.99, -17.7]]
    assert fit_box(east, [[[-179.98, -17.695], [-179.985, -17.695]]]) == [179.99, -17.7, 180.02, -17.69]


def test_the_box_puts_a_track_across_the_180_degree_line_together():
    assert box_of([[[179.99, -17.7], [-179.99, -17.69]]]) == [179.99, -17.7, 180.01, -17.69]
    west, _, east, _ = box_of([[[-179.99, -17.7], [179.99, -17.69]]])
    assert -180 <= west <= 180 and math.isclose(east - west, 0.02, abs_tol=1e-6)
    assert box_of([]) is None
    assert answer("r:test:x", "none") == {"id": "r:test:x", "state": "none", "source": None, "name": None,
                                          "main": None, "extra": [], "start": None, "bbox": None}


# ------------------------------------------------------------- the finder

async def test_the_f1_file_is_downloaded_once_with_its_licence_and_kept(home, service, fetcher):
    folder = home / "races" / "tracks"
    tracks = finder(folder, service)
    assert tracks.status(False)["state"] == "off"
    tracks.layer_on(fetcher)
    assert tracks.status(True)["state"] == "connecting"
    await tracks._f1_task
    assert service.paths() == ["/f1/LICENSE.md", "/f1/f1-circuits.geojson"]
    assert (folder / "LICENSE.md").read_bytes() == LICENCE
    assert (folder / "f1-circuits.geojson").read_bytes() == F1_BODY
    assert json.loads((folder / "fetched.json").read_text())["f1"]["commit"] == F1_COMMIT
    assert not list(folder.glob("*.tmp"))
    entry = tracks.status(True)
    assert (entry["id"], entry["kind"], entry["state"], entry["count"], entry["age"]) == (
        "race-tracks", "races", "live", 2, None)
    assert entry["credit"] == "f1-circuits, OpenStreetMap" and entry["link"] == "https://github.com/bacinger/f1-circuits"
    assert "MIT licence" in entry["credit_detail"] and "© OpenStreetMap contributors" in entry["credit_detail"]
    # The copyright line, and where the full licence is kept (beside the file, as the MIT licence asks).
    assert "Copyright (c) 2019-2025 Tomislav Bacinger" in entry["credit_detail"]
    assert "races\\tracks\\LICENSE.md" in entry["credit_detail"]
    # A race at that track: its outline, and nobody else is asked.
    found = await tracks.track(race(), fetcher)
    assert (found["state"], found["source"], found["name"]) == ("found", "f1-circuits", "Testland Ring")
    assert found["start"] == found["main"][0]
    # Off and on again, or the next start of the engine: the kept file, and nobody is asked.
    await tracks.layer_off()
    tracks.layer_on(fetcher)
    again = finder(folder, service)
    again.layer_on(fetcher)
    assert again._f1_task is None and again.f1 is not None
    assert (await again.track(race(), fetcher))["state"] == "found"
    assert len(service.seen) == 2
    # A kept file of another commit is downloaded again.
    (folder / "fetched.json").write_text(json.dumps({"version": 1, "f1": {"commit": "0" * 40, "at": 1.0}}))
    third = finder(folder, service)
    third.layer_on(fetcher)
    await third._f1_task
    assert len(service.seen) == 4 and third.f1 is not None


async def test_a_rally_asks_nobody_and_has_no_outline(home, service, fetcher):
    tracks = finder(home / "races" / "tracks", service)
    result = await tracks.track(race(kind="rally"), fetcher)
    assert result["state"] == "rally" and result["main"] is None
    assert service.seen == []


async def test_a_race_at_0_0_has_no_outline_and_overpass_is_not_asked(home, service, fetcher):
    # (Some calendar files write 0, 0 for a round whose place they do not give.)
    tracks = finder(home / "races" / "tracks", service)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    assert (await tracks.track(race("nowhere", 0.0, 0.0) | {"series": "indycar"}, fetcher))["state"] == "none"
    assert service.questions == []


async def test_a_track_f1_circuits_lacks_is_asked_of_overpass_once_and_kept(home, service, fetcher):
    folder = home / "races" / "tracks"
    tracks = finder(folder, service)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    found = await tracks.track(race("oval", 40.0001, -80.0002, place="Test Oval"), fetcher)
    assert set(found) == TRACK_KEYS
    assert (found["state"], found["source"], found["name"], found["start"]) == ("found", "osm", None, None)
    assert found["main"][0] == found["main"][-1] and len(found["extra"]) == 3
    assert len(service.questions) == 1
    question = service.questions[0]
    assert question == overpass_query(40.0001, -80.0002)
    asked = next(request for request in service.seen if request.path == "/api/interpreter")
    # The project's address in the User-Agent, as the Overpass policy asks; nothing about the user.
    assert asked.headers["User-Agent"].startswith(f"{PRODUCT} (https://")
    kept = folder / "osm" / "40.000_-80.000.json"
    assert json.loads(kept.read_text())["found"] is True
    assert tracks.status(True)["count"] == 3
    # Again, and from another race within 1 km: the kept answer, and nobody is asked.
    assert (await tracks.track(race("oval-2", 40.005, -80.0), fetcher))["main"] == found["main"]
    assert len(service.questions) == 1
    # The next start of the engine reads it from the data folder.
    again = finder(folder, service)
    again.layer_on(fetcher)
    assert (await again.track(race("oval", 40.0001, -80.0002), fetcher))["main"] == found["main"]
    assert len(service.questions) == 1
    # More than 1 km away: a question of its own.
    service.overpass = overpass()
    nothing = await again.track(race("empty", 40.02, -80.0), fetcher)
    assert nothing["state"] == "none" and nothing["main"] is None and nothing["bbox"] is None
    assert len(service.questions) == 2
    # "Nothing there" is kept too: asked once, never again.
    assert (await again.track(race("empty", 40.02, -80.0), fetcher))["state"] == "none"
    assert len(service.questions) == 2
    assert json.loads((folder / "osm" / "40.020_-80.000.json").read_text())["found"] is False


async def test_a_kept_answer_older_than_180_days_or_unreadable_is_asked_again(home, service, fetcher):
    folder = home / "races" / "tracks"
    clock = Clock()
    tracks = finder(folder, service, clock)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    await tracks.track(race("oval", 40.0, -80.0), fetcher)
    clock.now += 181 * 24 * 3600
    await tracks.track(race("oval", 40.0, -80.0), fetcher)
    assert len(service.questions) == 2
    (folder / "osm" / "40.000_-80.000.json").write_text("{broken")
    again = finder(folder, service, clock)
    again.layer_on(fetcher)
    assert (await again.track(race("oval", 40.0, -80.0), fetcher))["state"] == "found"
    assert len(service.questions) == 3


async def test_a_failed_question_is_not_asked_again_for_30_minutes_and_never_by_itself(home, service, fetcher):
    clock = Clock()
    tracks = finder(home / "races" / "tracks", service, clock)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    for status in (504, 429):
        service.overpass_status = status
        assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "failed"
        asked = len(service.questions)
        assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "failed"
        await asyncio.sleep(0.2)
        assert len(service.questions) == asked                  # no retry, no loop
        clock.now += RETRY_SECONDS + 1
    # The server's own "runtime error": failed too, and nothing is kept.
    service.overpass_status = 200
    service.overpass = overpass(remark="runtime error: Query run out of memory")
    assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "failed"
    assert not (home / "races" / "tracks" / "osm").exists()
    clock.now += RETRY_SECONDS + 1
    service.overpass = OVAL_ANSWER
    assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "found"
    assert len(service.questions) == 4


async def test_two_clicks_share_one_question_and_two_tracks_are_asked_one_at_a_time(home, service, fetcher):
    tracks = finder(home / "races" / "tracks", service)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    service.hold = asyncio.Event()
    first = asyncio.ensure_future(tracks.track(race("oval", 40.0, -80.0), fetcher))
    second = asyncio.ensure_future(tracks.track(race("oval-again", 40.0, -80.0), fetcher))
    await asyncio.sleep(0.2)
    assert len(service.questions) == 1
    service.hold.set()
    assert (await first)["main"] == (await second)["main"]
    assert len(service.questions) == 1
    # Two other tracks: never two Overpass questions within the gap.
    service.hold = None
    tracks.gap = 0.5
    started = asyncio.get_running_loop().time()
    await asyncio.gather(tracks.track(race("a", 41.0, -80.0), fetcher), tracks.track(race("b", 42.0, -80.0), fetcher))
    assert len(service.questions) == 3
    assert asyncio.get_running_loop().time() - started >= 0.45


async def test_each_series_gets_its_layout_from_one_kept_question(home, service, fetcher, tmp_path):
    loops = speedway_loops()
    between = (loops["ring"] + loops["inner"]) / 2 - 0.05
    circuits = tmp_path / "circuits.json"
    circuits.write_text(json.dumps({"version": 1, "circuits": [
        {"id": "test-speedway", "lat": 35.0, "lon": -85.0,
         "outline": {"nascar": {"oval": round(between, 3)}, "imsa": round(loops["road"], 3), "wec": "none",
                     "gtwc-america": round(loops["road"] * 1.5, 3)}}]}))
    folder = home / "races" / "tracks"
    tracks = finder(folder, service, circuits=circuits)
    service.overpass = overpass(*SPEEDWAY)
    at = {"lat": 35.0001, "lon": -85.0001, "place": "Test Speedway"}
    # The 24-hour race's layout is not to be had: "none", and nobody is asked (not even for the f1-circuits file).
    assert (await tracks.track(race("wec") | at | {"series": "wec"}, fetcher))["state"] == "none"
    assert service.seen == []
    # NASCAR: the oval's outer ring, from OpenStreetMap, without the f1-circuits file.
    oval = await tracks.track(race("nascar") | at | {"series": "nascar"}, fetcher)
    assert (oval["state"], oval["source"]) == ("found", "osm")
    assert loop_km(oval["main"]) == pytest.approx(loops["ring"], rel=1e-3)
    assert service.paths() == ["/api/interpreter"]
    # The sports cars: the road course, from the same kept answer; nobody asked again.
    road = await tracks.track(race("imsa") | at | {"series": "imsa"}, fetcher)
    assert loop_km(road["main"]) == pytest.approx(loops["road"], rel=1e-3)
    # A layout OpenStreetMap does not hold: "none", rather than another layout.
    assert (await tracks.track(race("gt3") | at | {"series": "gtwc-america"}, fetcher))["state"] == "none"
    assert len(service.questions) == 1
    # A series with no rule there: the f1-circuits file first (none of its tracks is near), then the longest loop.
    tracks.layer_on(fetcher)
    await tracks._f1_task
    longest = await tracks.track(race("f1") | at | {"series": "f1"}, fetcher)
    assert loop_km(longest["main"]) == pytest.approx(loops["road"], rel=1e-3)
    assert len(service.questions) == 1
    # The next start of the engine: the same, from the kept ways.
    again = finder(folder, service, circuits=circuits)
    again_oval = await again.track(race("nascar") | at | {"series": "nascar"}, fetcher)
    assert again_oval["main"] == oval["main"] and len(service.questions) == 1


async def test_a_slow_down_from_overpass_holds_back_every_track_for_a_while(home, service, fetcher):
    clock = Clock()
    tracks = finder(home / "races" / "tracks", service, clock)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    service.overpass_status, service.retry_after = 429, 120
    assert (await tracks.track(race("a", 40.0, -80.0), fetcher))["state"] == "failed"
    assert len(service.questions) == 1
    # Another track, a minute later: not asked (five minutes at least, or longer when the server says so).
    service.overpass_status = 200
    clock.now += 60
    assert (await tracks.track(race("b", 41.0, -80.0), fetcher))["state"] == "failed"
    assert len(service.questions) == 1
    clock.now += BUSY_SECONDS
    assert (await tracks.track(race("b", 41.0, -80.0), fetcher))["state"] == "found"
    assert len(service.questions) == 2
    # A 429 with a longer Retry-After (or none: 15 minutes) holds back that long.
    service.overpass_status, service.retry_after = 429, 3600
    assert (await tracks.track(race("c", 42.0, -80.0), fetcher))["state"] == "failed"
    service.overpass_status = 200
    clock.now += 1800
    assert (await tracks.track(race("d", 43.0, -80.0), fetcher))["state"] == "failed"
    assert len(service.questions) == 3
    clock.now += 1801
    assert (await tracks.track(race("d", 43.0, -80.0), fetcher))["state"] == "found"
    # A question that waited its turn behind the one that got "slow down" is not sent either.
    service.overpass_status, service.retry_after = 429, None
    service.hold = asyncio.Event()
    first = asyncio.ensure_future(tracks.track(race("e", 44.0, -80.0), fetcher))
    await asyncio.sleep(0.2)
    second = asyncio.ensure_future(tracks.track(race("f", 45.0, -80.0), fetcher))
    await asyncio.sleep(0.1)
    service.hold.set()
    assert [(await first)["state"], (await second)["state"]] == ["failed", "failed"]
    assert len(service.questions) == 5


async def test_an_answer_that_cannot_be_worked_out_is_a_failure_held_back_like_one(home, service, fetcher,
                                                                                   monkeypatch):
    import engine.races.tracks as tracks_module

    def trouble(body):
        raise RecursionError("made up")

    monkeypatch.setattr(tracks_module, "read_ways", trouble)
    clock = Clock()
    tracks = finder(home / "races" / "tracks", service, clock)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "failed"
    assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "failed"
    assert len(service.questions) == 1                          # held back 30 minutes, as any failure
    assert not (home / "races" / "tracks" / "osm").exists()


async def test_without_the_f1_file_the_answer_is_failed_and_overpass_is_not_asked(home, service, fetcher):
    clock = Clock()
    service.status["/f1/f1-circuits.geojson"] = 404
    tracks = finder(home / "races" / "tracks", service, clock)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    entry = tracks.status(True)
    assert entry["state"] == "error" and "HTTP 404" in entry["detail"] and "next flag click" in entry["detail"]
    assert (await tracks.track(race("oval", 40.0, -80.0), fetcher))["state"] == "failed"
    assert service.questions == [] and not (home / "races" / "tracks" / "f1-circuits.geojson").exists()
    asked = len(service.seen)
    assert (await tracks.track(race(), fetcher))["state"] == "failed"       # within 30 minutes: nobody asked
    assert len(service.seen) == asked
    # Half an hour on, the next click downloads it.
    del service.status["/f1/f1-circuits.geojson"]
    clock.now += RETRY_SECONDS + 1
    assert (await tracks.track(race(), fetcher))["state"] == "found"
    assert tracks.status(True)["state"] == "live"


async def test_a_download_cut_short_by_the_layer_going_off_is_tried_again_when_it_comes_on(home, service, fetcher):
    held = service.f1_hold = asyncio.Event()
    tracks = finder(home / "races" / "tracks", service)
    tracks.layer_on(fetcher)
    await asyncio.sleep(0.3)
    await tracks.layer_off()
    assert tracks.f1 is None and tracks.status(False)["state"] == "off"
    held.set()
    tracks.layer_on(fetcher)
    assert tracks._f1_task is not None and not tracks._f1_task.done()
    await tracks._f1_task
    assert tracks.status(True)["state"] == "live"


async def test_switching_the_layer_off_stops_a_question_under_way(home, service, fetcher):
    tracks = finder(home / "races" / "tracks", service)
    tracks.layer_on(fetcher)
    await tracks._f1_task
    service.hold = asyncio.Event()
    asking = asyncio.ensure_future(tracks.track(race("oval", 40.0, -80.0), fetcher))
    await asyncio.sleep(0.2)
    await tracks.layer_off()
    assert (await asking)["state"] == "failed"
    service.hold.set()


async def test_the_fake_shapes_are_the_contracts_table():
    fake = FakeTracks()
    assert fake.status(True) is None
    gp = await fake.track(race("now-gp", 52.0, 9.0) | {"id": "r:fake-races:now-gp"}, None)
    assert (gp["state"], gp["source"], gp["name"]) == ("found", "test", "Testring Nord")
    assert gp["start"] == gp["main"][0] == gp["main"][-1] and gp["extra"] == []
    length = sum(km(a[1], a[0], b[1], b[0]) for a, b in zip(gp["main"], gp["main"][1:]))
    assert 3.0 < length < 6.0
    gt = await fake.track(race("weekend-gt", 44.0, 11.0) | {"id": "r:fake-races:weekend-gt"}, None)
    assert gt["start"] is None and len(gt["extra"]) == 2
    line = await fake.track(race("dateline", -17.7, 179.9) | {"id": "r:fake-races:dateline"}, None)
    lons = [lon for lon, _ in line["main"]]
    assert max(lons) > 179.96 and min(lons) < -179.98                   # across the 180 degree line
    assert all(-180 <= lon <= 180 for lon in lons)
    assert (await fake.track(race("upcoming-wrc", kind="rally") | {"id": "r:fake-races:upcoming-wrc"}, None))[
        "state"] == "rally"
    assert (await fake.track(race("weekend-imsa") | {"id": "r:fake-races:weekend-imsa"}, None))["state"] == "none"


# ------------------------------------------------------------- the route

async def test_the_route_answers_each_made_up_race_and_nothing_while_off(start):
    client = await start(source="fake")
    path = "/api/races/{}/track"
    assert (await client.get(path.format("r:fake-races:now-gp"))).status == 404          # the layer is off
    assert (await client.post("/api/layers", json={"races": True})).status == 200
    states = {}
    for own in ("now-gp", "now-f2", "weekend-gt", "weekend-imsa", "upcoming-nascar", "upcoming-wrc", "done-fe",
                "upcoming-cancel", "dateline"):
        reply = await client.get(path.format(f"r:fake-races:{own}"))
        assert reply.status == 200, own
        body = await reply.json()
        assert set(body) == TRACK_KEYS and body["id"] == f"r:fake-races:{own}"
        states[own] = (body["state"], body["source"])
    assert states == {
        "now-gp": ("found", "test"), "now-f2": ("found", "test"), "weekend-gt": ("found", "test"),
        "weekend-imsa": ("none", None), "upcoming-nascar": ("none", None), "upcoming-wrc": ("rally", None),
        "done-fe": ("none", None), "upcoming-cancel": ("none", None), "dateline": ("found", "test")}
    for bad in ("r:fake-races:season-opener", "r:fake-races:nothing", "nonsense", "r:FAKE:x"):
        assert (await client.get(path.format(bad))).status == 404, bad
    # The made-up shapes add no status entry: the "Test races" one covers them.
    state = await (await client.get("/api/state")).json()
    assert [entry["id"] for entry in state["sources"] if entry["kind"] == "races"] == ["fake-races"]
    assert (await client.post("/api/layers", json={"races": False})).status == 200
    assert (await client.get(path.format("r:fake-races:now-gp"))).status == 404


async def test_the_route_needs_the_cookie(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/races/r:fake-races:now-gp/track")).status == 401


async def test_the_route_gives_up_waiting_and_says_failed(start, monkeypatch):
    # (The download itself goes on in a task of its own: see the test of two clicks above.)
    import engine.app as app_module
    monkeypatch.setattr(app_module, "TRACK_WAIT_SECONDS", 0.2)
    client = await start(source="fake")
    assert (await client.post("/api/layers", json={"races": True})).status == 200

    async def slow(record, fetcher):
        await asyncio.sleep(5)
        return answer(record["id"], "none")

    monkeypatch.setattr(client.engine.races.tracks, "track", slow)
    reply = await client.get("/api/races/r:fake-races:now-gp/track")
    assert reply.status == 200
    assert (await reply.json()) == answer("r:fake-races:now-gp", "failed")


async def test_with_source_none_there_is_no_outline_and_no_entry(start):
    client = await start(source="none")
    assert (await client.post("/api/layers", json={"races": True})).status == 200
    assert (await client.get("/api/races/r:x:y/track")).status == 404
    assert client.engine.races.tracks is None
