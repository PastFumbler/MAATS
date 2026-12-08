"""Real planes from adsb.fi, tested without the internet: a stand-in answers
every request from the hand-made samples in fixtures/adsbfi."""

import asyncio
import json
import time
from pathlib import Path

import aiohttp
import pytest

from engine.protocol import I_ALT, I_CLS, I_ID, I_NAME, I_SIZE, I_TS
from engine.sources import adsbfi
from engine.sources.adsbfi import AdsbFi, Line, classify, cover, distance_nm, rows, to_item
from engine.world import World

FIXTURES = Path(__file__).parent / "fixtures" / "adsbfi"
HELSINKI = ((24.0, 60.0, 26.0, 60.6), 9.0)   # a view one circle covers
WORLD = ((-180.0, -70.0, 180.0, 80.0), 1.5)


def sample(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def aircraft(name: str = "point.json") -> dict[str, dict]:
    return {a["hex"]: a for a in json.loads(sample(name))["ac"]}


class Net:
    """Stands in for the internet: notes every request and answers from the samples."""

    def __init__(self):
        self.calls: list[tuple[float, str]] = []
        self.rules = [("/v3/lat/", "point.json"), ("/v2/hex/", "hex.json"), ("/v2/mil", "mil.json"),
                      ("/v2/sqk/", "empty.json"), ("adsbdb", "route.json")]
        self.override = None   # a function url -> answer, exception or None (None: use the rules)

    async def __call__(self, url: str):
        self.calls.append((time.monotonic(), url))
        answer = self.override(url) if self.override else None
        if isinstance(answer, Exception):
            raise answer
        if answer is not None:
            return answer
        for part, name in self.rules:
            if part in url:
                return 200, {}, sample(name)
        return 404, {}, "not found"

    def urls(self, part: str = "") -> list[str]:
        return [url for _, url in self.calls if part in url]

    def gaps(self, part: str) -> list[float]:
        times = [at for at, url in self.calls if part in url]
        return [b - a for a, b in zip(times, times[1:])]


@pytest.fixture
def fast(monkeypatch):
    """The same pacing rules, in tenths of seconds instead of seconds."""
    for name, value in {
        "MIN_INTERVAL_SECONDS": 0.05, "VIEW_SETTLE_SECONDS": 0.02, "VIEW_REFRESH_SECONDS": 0.2,
        "FOLLOW_SECONDS": 0.15, "LISTS_START_SECONDS": 0.1, "MILITARY_SECONDS": 0.5,
        "EMERGENCY_SECONDS": 0.6, "BACKOFF_FIRST_SECONDS": 0.3, "BACKOFF_REFUSED_SECONDS": 0.5,
        "BACKOFF_LONGEST_SECONDS": 2.0, "ROUTE_INTERVAL_SECONDS": 0.01, "SECONDS_PER_CIRCLE": 0.08,
    }.items():
        monkeypatch.setattr(adsbfi, name, value)


async def until(condition, timeout: float = 3.0) -> None:
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(0.01)


async def started(view=HELSINKI, follow=None, net=None) -> tuple[AdsbFi, Net, World]:
    world, net = World(), net or Net()
    source = AdsbFi(world, fetch=net)
    if view:
        source.set_view(*view)
    source.set_follow(follow)
    await source.start()
    return source, net, world


# ------------------------------------------------------------ circle cover

def box_points(bbox, n=24):
    """A grid of points over a view, edges and corners included."""
    west, south, east, north = bbox
    width = east - west if east >= west else east + 360 - west
    return [(south + (north - south) * i / n, west + width * j / n)
            for i in range(n + 1) for j in range(n + 1)]


def uncovered(bbox, circles) -> list:
    return [p for p in box_points(bbox)
            if not any(distance_nm(p, c.centre) <= c.radius for c in circles)]


def test_small_view_is_one_circle_with_room_to_pan():
    circles, complete = cover(HELSINKI[0])
    assert complete and len(circles) == 1
    circle = circles[0]
    assert (circle.lat, circle.lon) == (60.3, 25.0)
    assert not uncovered(HELSINKI[0], circles)
    corner = distance_nm(circle.centre, (60.0, 24.0))
    assert corner < circle.radius <= 1.3 * corner + 1


@pytest.mark.parametrize("bbox", [
    (19.0, 59.0, 32.0, 70.0),       # Finland
    (-5.0, 42.0, 10.0, 51.0),       # France
    (-10.5, 44.0, 10.5, 56.0),      # a full screen at zoom 6
    (170.0, -20.0, -170.0, -10.0),  # across the 180 degree line
    (175.0, 50.0, -160.0, 60.0),    # across it, far north
    (-180.0, 80.0, 180.0, 90.0),    # the whole cap around the north pole
    (-40.0, 84.0, 40.0, 90.0),      # a slice touching the pole
    (-180.0, -90.0, 180.0, -84.0),  # the south pole
    (100.0, -2.0, 112.0, 6.0),      # across the equator
])
def test_larger_views_are_fully_covered_within_the_budget(bbox):
    circles, complete = cover(bbox)
    assert complete
    assert 1 <= len(circles) <= adsbfi.MAX_CIRCLES
    assert not uncovered(bbox, circles)
    for circle in circles:
        assert adsbfi.MIN_RADIUS_NM <= circle.radius <= adsbfi.MAX_RADIUS_NM
        assert -90 <= circle.lat <= 90 and -180 <= circle.lon < 180


def test_circles_come_nearest_the_middle_first():
    bbox = (-10.5, 44.0, 10.5, 56.0)
    circles, _ = cover(bbox)
    away = [distance_nm((50.0, 0.0), c.centre) for c in circles]
    assert len(circles) > 1 and away == sorted(away)


@pytest.mark.parametrize("bbox, middle", [
    (WORLD[0], (5.0, 0.0)),
    ((-125.0, 25.0, -66.0, 49.0), (37.0, -95.5)),      # the USA
    ((120.0, -50.0, -120.0, 50.0), (0.0, -180.0)),     # the Pacific, across the 180 degree line
    ((-180.0, 40.0, 180.0, 90.0), (65.0, 0.0)),        # the top of the world
])
def test_too_wide_a_view_gets_a_few_circles_round_its_middle(bbox, middle):
    circles, complete = cover(bbox)
    assert not complete
    assert len(circles) == 7
    assert distance_nm(circles[0].centre, middle) < 1
    for circle in circles:
        assert circle.radius == 250 and distance_nm(circle.centre, middle) < 450
    # No hole in the flower: everything within 400 nm of the middle is covered.
    for bearing in range(0, 360, 15):
        for away in (100, 250, 400):
            point = adsbfi.move(middle, bearing, away)
            assert any(distance_nm(point, c.centre) <= c.radius for c in circles)


def test_odd_views_do_not_break_the_cover():
    for bbox in [(10.0, 50.0, 10.0, 50.0), (-200.0, -95.0, 200.0, 95.0), (179.9, 0.0, -179.9, 0.1),
                 (-540.0, 10.0, -530.0, 20.0)]:
        circles, _ = cover(bbox)
        assert 1 <= len(circles) <= adsbfi.MAX_CIRCLES


# ----------------------------------------------------------- field mapping

NOW = 1_800_000_000.0


def test_an_airliner_maps_to_the_seventeen_fields():
    item = to_item(aircraft()["000a01"], NOW)
    # Then four: the plane filter's facts ("Plane filters"): airline BRL from the
    # callsign, the type code, no country (000a01 lies in no country's block), the kind;
    # and last its shape ("Plane shapes"): an A320 is a twin-engine jet.
    assert item == ["p:000a01", 1, 60.41235, 24.87123, 447.3, 201.5, NOW - 1.5, 203.9,
                    1, "BRL204", 35.8, 36000, "BRL", "A320", None, "airliner", "jet2"]
    assert len(item) == 17 and isinstance(item[2], float) and isinstance(item[3], float)


def test_on_the_ground_is_altitude_zero_and_course_may_be_missing():
    item = to_item(aircraft()["000a02"], NOW)
    assert item[I_ALT] == 0
    assert item[5] is None and item[7] == 44.7      # no track, but a true heading
    assert item[4] == 12.5 and item[I_CLS] == 1 and item[I_SIZE] == 27.1


def test_name_falls_back_to_the_registration_then_nothing():
    planes = aircraft()
    assert to_item(planes["000a03"], NOW)[I_NAME] == "OH-XZC"
    assert to_item(planes["~000a08"], NOW)[I_NAME] is None


def test_classes_come_from_flags_then_type_then_category():
    planes = aircraft()
    assert classify(planes["000a03"]) == (2, None)        # no type: category A1 is light
    assert classify(planes["000a04"]) == (3, 10.2)        # EC35 from the table
    assert classify(planes["000a05"]) == (4, 40.4)        # the military flag wins over the type
    assert classify({"t": "GLF6"}) == (5, 30.4)
    assert classify({"t": "ZZZZ", "category": "A7"}) == (3, None)
    assert classify({"t": "ZZZZ", "category": "A5"}) == (1, None)
    assert classify({}) == (0, None)
    assert classify({"t": "C172"}, military=True) == (4, 11.0)   # everything on the military list


def test_what_cannot_be_drawn_is_left_out():
    planes = aircraft()
    assert to_item(planes["000a07"], NOW) is None         # no position
    assert to_item(planes["000a06"], NOW) is None         # an airport vehicle
    assert to_item({"hex": "000a0e", "lat": 60.0, "lon": 25.0, "t": "TWR"}, NOW) is None   # a tower
    assert to_item(aircraft("mil.json")["000b03"], NOW) is None   # only an old "lastPosition"
    for broken in [None, "text", {}, {"hex": "000a01"}, {"hex": "nothex", "lat": 1.0, "lon": 1.0},
                   {"hex": "000a01", "lat": "60", "lon": 25.0}, {"hex": "000a01", "lat": 95.0, "lon": 25.0},
                   {"hex": "000a01", "lat": 60.0, "lon": float("nan")}, {"hex": 12, "lat": 1.0, "lon": 1.0}]:
        assert to_item(broken, NOW) is None


def test_odd_fields_are_survived():
    item = to_item({"hex": "000A0F", "lat": 10, "lon": -180, "gs": "fast", "track": 725.0,
                    "true_heading": None, "alt_baro": None, "alt_geom": 1200, "flight": 7,
                    "r": "  ", "t": 5, "dbFlags": "1", "seen_pos": "soon", "seen": 3.0,
                    "category": None}, NOW)
    # (No usable speed in the air: no course either, so it is not carried forward.)
    assert item == ["p:000a0f", 1, 10.0, -180.0, 0.0, None, NOW - 3.0, None, 0, None, None, 1200,
                    None, None, None, None, None]
    unknown_height = to_item({"hex": "000a0f", "lat": 1.0, "lon": 1.0}, NOW)
    assert unknown_height[I_ALT] is None and unknown_height[I_TS] == NOW


def test_a_tisb_address_keeps_its_mark():
    assert to_item(aircraft()["~000a08"], NOW)[I_ID] == "p:~000a08"


# ------------------------------------------------------------- the details

def test_details_rows_of_an_airliner():
    route = json.loads(sample("route.json"))["response"]["flightroute"]
    got = dict(rows(aircraft()["000a01"], route))
    assert got == {
        "Callsign": "BRL204", "Registration": "OH-XYA", "Type": "AIRBUS A-320 (A320)",
        "Class": "Airliner", "Operator": "Borealis Air", "Built": "2014",
        "Airline": "Borealis Air",
        "Origin": "Helsinki Vantaa Airport (HEL), Finland",
        "Destination": "Adolfo Suarez Madrid-Barajas Airport (MAD), Spain",
        "Route from": "adsbdb.com, by callsign (may be out of date)",
        "Squawk": "2217", "Altitude": "36,000 ft", "Altitude (GPS)": "36,350 ft",
        "Vertical rate": "level", "Ground speed": "447 kn", "Indicated airspeed": "262 kn",
        "True airspeed": "452 kn", "Mach": "0.78", "Track": "201°", "Heading": "204°",
        "Heading (magnetic)": "192°", "Selected altitude": "36,000 ft", "Selected heading": "191°",
        "Pressure setting": "1014 hPa",
        "Autopilot modes": "autopilot, altitude hold, collision avoidance",
        "Wind at the plane": "281° at 38 kn", "Outside temperature": "-56 °C",
        "Size category": "Large (34 to 136 t) (A3)",
        "Position from": "ADS-B (sent by the plane itself)", "Signal": "-14.3 dBFS",
        "Position age": "2 s ago", "Last message": "just now", "ICAO address": "000A01",
        "Wingspan": "35.8 m",
    }
    labels = [label for label, _ in rows(aircraft()["000a01"], route)]
    assert labels[:4] == ["Callsign", "Registration", "Type", "Class"]
    assert all(isinstance(value, str) and value for _, value in rows(aircraft()["000a01"], route))


def test_details_rows_of_special_cases():
    planes = aircraft()
    ground = dict(rows(planes["000a02"]))
    assert ground["Altitude"] == "On the ground" and "Origin" not in ground
    medical = dict(rows(planes["000a04"]))
    assert medical["Emergency"] == "Medical emergency" and medical["Class"] == "Helicopter"
    military = dict(rows(planes["000a05"]))
    assert military["Class"] == "Military" and military["Flags"] == "military"
    assert military["Squawk"] == "7700 (emergency)" and military["Emergency"] == "General emergency"
    light = dict(rows(planes["000a03"]))
    assert light["Vertical rate"] == "-320 ft/min" and light["Track"] == "000°"
    assert light["Position from"] == "MLAT (worked out from several receivers)"
    assert "Callsign" not in light and "Wingspan" not in light
    assert rows({"hex": "000a0f", "nav_modes": "x", "gs": "fast"}) == [
        ("Class", "Other"), ("ICAO address", "000A0F")]


# ----------------------------------------------------------- the live feed

async def test_nothing_is_asked_before_start_or_after_stop(fast):
    world, net = World(), Net()
    source = AdsbFi(world, fetch=net)
    source.set_view(*HELSINKI)
    source.set_follow("p:000a01")
    assert await source.describe("p:000a01") == []
    await asyncio.sleep(0.15)
    assert net.calls == [] and source.state == "off"

    await source.start()
    await until(lambda: len(net.calls) >= 3)
    await source.stop()
    asked = len(net.calls)
    source.set_view(*WORLD)
    source.set_follow("p:000a02")
    await asyncio.sleep(0.3)
    assert len(net.calls) == asked and source.state == "off"


async def test_the_view_fills_the_world_with_items(fast):
    source, net, world = await started()
    try:
        await until(lambda: source.state == "live")
        before, after = time.time() - 5, time.time()
        assert net.urls()[0] == "https://opendata.adsb.fi/api/v3/lat/60.3/lon/25.0/dist/42"
        # Six of the nine are shown: not the vehicle, the one without a
        # position, or the one whose position is 95 seconds old.
        assert set(world.items) == {"p:000a01", "p:000a02", "p:000a03", "p:000a04", "p:000a05",
                                    "p:~000a08"}
        item = world.items["p:000a03"]
        assert before - 12 <= item[I_TS] <= after - 12 + 0.01        # 12 seconds old on the engine's clock
        assert world.owner("p:000a01") == "adsbfi" and source.status()["count"] == 6
        assert source.detail == ""

        # The world-wide lists arrive too, and everything on the military one is military.
        await until(lambda: "p:000b02" in world.items)
        assert world.items["p:000b02"][I_CLS] == 4 and world.items["p:000b01"][I_SIZE] == 39.9
        assert "p:000b03" not in world.items
        await until(lambda: len(net.urls("/v2/sqk/")) >= 3)
        assert {url.rsplit("/", 1)[1] for url in net.urls("/v2/sqk/")} == {"7500", "7600", "7700"}
    finally:
        await source.stop()


async def test_the_same_report_is_not_sent_twice(fast):
    source, net, world = await started()
    try:
        await until(lambda: len(world.items) >= 6)
        world.drain()
        calls = len(net.urls("/v3/lat/"))
        await until(lambda: len(net.urls("/v3/lat/")) >= calls + 2)
        await asyncio.sleep(0.05)
        changed, gone = world.drain()
        # Positions whose age and place are unchanged are the same report.
        assert [item[0] for item in changed if not item[0].startswith("p:000b")] == [] and gone == []
    finally:
        await source.stop()


async def test_planes_no_longer_listed_are_removed(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "KEEP_SECONDS", 0.4)
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    source, net, world = await started()
    try:
        await until(lambda: len(world.items) == 6)
        world.drain()
        # The feed now lists only one of them.
        only = json.dumps({"ac": [dict(aircraft()["000a01"], lat=60.5)], "now": 0, "total": 1})
        net.override = lambda url: (200, {}, only)
        await until(lambda: set(world.items) == {"p:000a01"})
        _, gone = world.drain()
        assert set(gone) == {"p:000a02", "p:000a03", "p:000a04", "p:000a05", "p:~000a08"}
        assert source.status()["count"] == 1

        # And when the service goes quiet altogether, nothing is left standing.
        net.override = lambda url: asyncio.TimeoutError()
        await until(lambda: not world.items)
        assert world.drain()[1] == ["p:000a01"]
        await until(lambda: source.state == "error")   # said after two failures in a row
        assert "trying again" in source.detail
    finally:
        await source.stop()


async def test_planes_left_behind_by_a_pan_are_removed(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "KEEP_SECONDS", 0.4)
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    source, net, world = await started()
    try:
        await until(lambda: len(world.items) == 6)
        net.rules.insert(0, ("/lat/10.", "empty.json"))
        source.set_view((99.0, 10.0, 101.0, 11.0), 9.0)   # far away, where nothing flies
        await until(lambda: not world.items)
        assert net.urls("/lat/10.5/lon/100.0/")
    finally:
        await source.stop()


async def test_requests_never_come_faster_than_the_limit(fast):
    source, net, world = await started(follow="p:000a01")
    try:
        # Half a second of frantic panning and zooming, with a plane followed.
        for n in range(60):
            lon = -30.0 + n * 3.0
            source.set_view((lon, 40.0, lon + 2.0 + n % 7 * 6.0, 45.0 + n % 5 * 4.0), 6.0)
            if n % 10 == 0:
                source.set_follow(("p:000a01", "p:000a02")[n // 10 % 2])
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.6)
    finally:
        await source.stop()
    gaps = net.gaps("adsb.fi")
    assert len(gaps) > 5
    assert min(gaps) >= 0.05 - 0.002          # never closer than the limit ...
    assert net.urls("/v2/hex/") and net.urls("/v3/lat/")
    assert all("adsb.fi" in url for url in net.urls())


async def test_a_still_view_is_refreshed_slowly_and_a_pan_at_once(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    source, net, world = await started()
    try:
        await asyncio.sleep(1.0)
        still = len(net.calls)
        assert 4 <= still <= 6                   # one request every 0.2 s, not every 0.05 s
        # A small pan stays inside the circle already asked: no extra request.
        source.set_view((24.05, 60.0, 26.05, 60.6), 9.0)
        await asyncio.sleep(0.1)
        assert len(net.calls) <= still + 1         # (the circle's own next turn may fall here)
        assert len(set(net.urls())) == 1           # and it is still the same circle
        # A real pan is asked about as soon as the view has settled.
        asked = len(net.calls)
        moved_at = time.monotonic()
        source.set_view((10.0, 50.0, 12.0, 50.6), 9.0)
        await until(lambda: len(net.calls) > asked and "/lon/11.0/" in net.calls[-1][1])
        assert time.monotonic() - moved_at < 0.15
    finally:
        await source.stop()


def test_a_rubbish_callsign_is_not_shown_as_a_name():
    # Seen live on parked airliners: eight "@" where the callsign should be.
    raw = {"hex": "000b01", "lat": 60.3, "lon": 24.9, "flight": "@@@@@@@@", "r": "OH-TST", "seen_pos": 1}
    assert adsbfi.to_item(raw, time.time())[9] == "OH-TST"
    assert "Callsign" not in dict(adsbfi.rows(raw))
    del raw["r"]
    assert adsbfi.to_item(raw, time.time())[9] is None
    raw["flight"] = "tst12a  "
    assert adsbfi.to_item(raw, time.time())[9] == "TST12A"


async def test_a_wide_view_is_swept_more_slowly_so_the_line_is_never_kept_full(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    source, net, world = await started(view=None)
    try:
        source.set_view((-180.0, -85.0, 180.0, 85.0), 1.5)      # the world: seven circles
        await until(lambda: len(net.calls) >= 7)
        first_round = len(net.calls)
        began = time.monotonic()
        await asyncio.sleep(1.2)
        # One request per 0.08 s is allowed for upkeep (the line itself would
        # pass one per 0.05 s): about 15 in this time, not 24.
        asked = len(net.calls) - first_round
        assert 10 <= asked <= (time.monotonic() - began) / 0.08 + 2
        assert len({url for _, url in net.calls}) == 7           # every circle had its turn
    finally:
        await source.stop()


async def test_the_followed_plane_gets_its_own_requests(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    monkeypatch.setattr(adsbfi, "VIEW_REFRESH_SECONDS", 5.0)
    source, net, world = await started(view=None)
    try:
        await asyncio.sleep(0.2)
        assert net.calls == []                    # no view, nothing followed: nothing to ask
        source.set_follow("s:230123456")          # a ship is not ours to follow
        await asyncio.sleep(0.2)
        assert net.calls == []
        source.set_follow("p:000a01")
        await until(lambda: len(net.urls("/v2/hex/000a01")) >= 3)
        assert world.items["p:000a01"][2] == 60.39
        assert min(net.gaps("/v2/hex/")) >= 0.15 - 0.01
        source.set_follow(None)
        await asyncio.sleep(0.1)
        asked = len(net.calls)
        await asyncio.sleep(0.4)
        assert len(net.calls) == asked
    finally:
        await source.stop()


async def test_a_view_too_wide_says_zoom_in(fast):
    source, net, world = await started(view=WORLD)
    try:
        await until(lambda: source.state == "live")
        assert source.detail == adsbfi.ZOOM_IN_HINT and "military planes world-wide" in source.detail
        assert source.status()["detail"] == adsbfi.ZOOM_IN_HINT
        await until(lambda: len(net.urls("/v3/lat/")) >= 7)
        assert len(set(net.urls("/v3/lat/")[:7])) == 7
        source.set_view(*HELSINKI)
        await until(lambda: source.detail == "")
    finally:
        await source.stop()


# ------------------------------------------------- when the service misbehaves

async def test_too_many_requests_makes_it_back_off(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    net = Net()
    net.override = lambda url: (429, {"Retry-After": "1"}, "slow down")
    source, _, world = await started(net=net)
    try:
        await until(lambda: source.state == "error")
        assert "too many requests" in source.detail and "trying again" in source.detail
        await asyncio.sleep(0.6)
        assert len(net.calls) == 1               # Retry-After said one second: not a single retry yet
        net.override = None
        await until(lambda: source.state == "live", timeout=2.0)
        assert net.calls[1][0] - net.calls[0][0] >= 1.0
        assert source.detail == "" and len(world.items) == 6
    finally:
        await source.stop()


async def test_failures_back_off_longer_each_time(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    answers = [(500, {}, "oops"), (200, {}, "<html>not json</html>"), (200, {}, "[1, 2]"),
               aiohttp.ClientConnectionError("down")]
    net = Net()
    net.override = lambda url: answers[len(net.calls) - 1] if len(net.calls) <= len(answers) else None
    source, _, world = await started(net=net)
    try:
        await until(lambda: source.state == "live", timeout=6.0)
        gaps = net.gaps("adsb.fi")[:4]
        # 0.3 s, then twice as long each time, never beyond the longest pause of 2 s.
        assert [round(gap, 1) for gap in gaps] == [0.3, 0.6, 1.2, 2.0]
        assert len(world.items) == 6
    finally:
        await source.stop()


async def test_a_refusal_backs_off_harder_than_a_hiccup():
    line = Line(0.01, 0.2, 5.0, 60.0)

    async def refused(url):
        return 403, {}, "blocked"

    async def hiccup(url):
        raise asyncio.TimeoutError()

    assert await line.ask(refused, "x") is None
    assert 4.9 < line.wait() <= 5.001 and line.problem == "error 403"
    line = Line(0.01, 0.2, 5.0, 60.0)
    assert await line.ask(hiccup, "x") is None
    assert 0.1 < line.wait() <= 0.201 and line.problem == "no answer"


async def test_one_line_serves_one_request_at_a_time():
    line, starts = Line(0.05, 1.0, 1.0, 5.0), []

    async def fetch(url):
        starts.append(time.monotonic())
        await asyncio.sleep(0.01)
        return 200, {}, "{}"

    assert await asyncio.gather(*(line.ask(fetch, "x") for _ in range(6))) == [{}] * 6
    assert min(b - a for a, b in zip(starts, starts[1:])) >= 0.05 - 0.002


# ------------------------------------------------------ describe() and routes

async def test_describe_adds_the_route_once(fast):
    source, net, world = await started()
    try:
        await until(lambda: "p:000a01" in world.items)
        fields = await source.describe("p:000a01")
        got = dict(fields)
        assert got["Origin"] == "Helsinki Vantaa Airport (HEL), Finland"
        assert got["Destination"].endswith("(MAD), Spain") and got["Airline"] == "Borealis Air"
        assert got["Callsign"] == "BRL204" and got["Wingspan"] == "35.8 m"
        assert all(isinstance(label, str) and isinstance(value, str) for label, value in fields)
        for _ in range(3):
            await source.describe("p:000a01")
        assert net.urls("adsbdb") == ["https://api.adsbdb.com/v0/callsign/BRL204"]

        # No airline callsign, no lookup: a registration, a military flight.
        assert "Origin" not in dict(await source.describe("p:000a03"))
        assert "Origin" not in dict(await source.describe("p:000a05"))
        assert len(net.urls("adsbdb")) == 1
        assert await source.describe("p:ffffff") == []
    finally:
        await source.stop()


async def test_an_unknown_callsign_is_remembered_and_a_failure_is_soft(fast):
    net = Net()
    unknown = (404, {}, sample("route_unknown.json"))
    net.override = lambda url: unknown if "adsbdb" in url else None
    source, _, world = await started(net=net)
    try:
        await until(lambda: "p:000a01" in world.items)
        for _ in range(3):
            assert "Origin" not in dict(await source.describe("p:000a01"))
        assert len(net.urls("adsbdb")) == 1       # "no route" is an answer, asked once

        # A failing route service: the rows still come, and it is given a rest.
        net.override = lambda url: (503, {}, "down") if "adsbdb" in url else None
        fields = dict(await source.describe("p:000a02"))
        assert fields["Callsign"] == "BRL77" and "Origin" not in fields
        await source.describe("p:000a02")
        await source.describe("p:000a02")
        assert net.urls("adsbdb")[1:] == ["https://api.adsbdb.com/v0/callsign/BRL77"]
        assert source.state == "live"             # routes failing is not the feed failing
    finally:
        await source.stop()


async def test_a_slow_route_does_not_hold_the_panel_up(fast, monkeypatch):
    monkeypatch.setattr(adsbfi, "ROUTE_WAIT_SECONDS", 0.05)
    release = asyncio.Event()

    class SlowRoutes(Net):
        async def __call__(self, url):
            if "adsbdb" in url:
                self.calls.append((time.monotonic(), url))
                await release.wait()
                return 200, {}, sample("route.json")
            return await super().__call__(url)

    source, net, world = await started(net=SlowRoutes())
    try:
        await until(lambda: "p:000a01" in world.items)
        asked_at = time.monotonic()
        assert "Origin" not in dict(await source.describe("p:000a01"))
        assert time.monotonic() - asked_at < 0.5
        release.set()
        await until(lambda: "BRL204" in source._routes)
        assert "Origin" in dict(await source.describe("p:000a01"))
        assert len(net.urls("adsbdb")) == 1
    finally:
        await source.stop()


# ------------------------------------------------- what the reviews found

def test_a_view_of_the_whole_world_is_covered_round_the_middle_of_the_screen():
    """A box as wide as the world says nothing of where the user is looking."""
    circles, complete = cover(WORLD[0], middle=(47.0, 2.0))          # the screen is on France
    assert not complete and len(circles) == 7
    assert (circles[0].lat, circles[0].lon) == (47.0, 2.0)
    assert all(distance_nm(circle.centre, (47.0, 2.0)) < 430 for circle in circles)
    # Without it, as before: the middle of the box.
    assert cover(WORLD[0])[0][0].centre == (5.0, 0.0)
    # A view that circles do cover is not moved by it.
    assert cover(HELSINKI[0], middle=(0.0, 0.0))[0][0].centre == (60.3, 25.0)


async def test_the_source_asks_round_the_middle_the_window_names(fast):
    world, net = World(), Net()
    source = AdsbFi(world, fetch=net)
    source.set_view(WORLD[0], 1.0, (47.0, 2.0))
    await source.start()
    try:
        await until(lambda: net.urls("/v3/lat/"))
        assert "/v3/lat/47.0/lon/2.0/dist/250" in net.urls("/v3/lat/")[0]
    finally:
        await source.stop()


async def test_ages_count_from_the_answers_own_clock_not_from_its_arrival():
    """The service hands out a picture up to two seconds old, differently old
    each time, and its clock may differ from ours. Each position must still
    land on the right moment of the engine's clock, or planes stop and surge."""
    plane = aircraft()["000a01"]
    for skew in (0.0, 100.0, -7.5):                  # their clock minus ours
        source = AdsbFi(World(), fetch=Net())
        late = []                                    # how far each stamp is from the truth
        for n, stale in enumerate((0.3, 1.3, 0.3, 1.3, 0.4, 1.9)):
            made = time.time() - stale               # when the picture was made, our clock
            data = {"now": round((made + skew) * 1000),
                    "ac": [dict(plane, hex=f"000b{n:02d}", seen_pos=0.5)]}
            source._take(data["ac"], 60.0, False, source._answer_time(data))
            late.append(source.world.items[f"p:000b{n:02d}"][I_TS] - (made - 0.5))
        # All off by the same small amount (the freshest picture counts as "just
        # made"), which moves nothing; before, they were 0.3 to 1.9 s apart.
        assert max(late) - min(late) < 0.06 and 0.2 < late[0] < 0.4
    # An answer without a clock counts from its arrival, as before.
    assert AdsbFi(World(), fetch=Net())._answer_time({"now": 0}) == pytest.approx(time.time(), abs=0.05)


def test_a_plane_that_sends_no_ground_speed():
    raw = {"hex": "000a0e", "lat": 50.0, "lon": 1.0, "alt_baro": 10150, "calc_track": 302.0,
           "seen_pos": 1.0}
    assert to_item(raw, NOW)[4:6] == [0.0, None]                     # unknown, not "standing still"
    assert to_item(dict(raw, tas=262.0), NOW)[4:6] == [262.0, 302.0]   # its speed through the air
    assert to_item(dict(raw, tas=262.0, gs=265.3), NOW)[4:6] == [265.3, 302.0]
    # On the ground a missing speed is no mystery.
    assert to_item(dict(raw, alt_baro="ground"), NOW)[4:6] == [0.0, 302.0]


async def test_a_speed_that_arrives_after_the_position_is_not_held_back():
    source = AdsbFi(World(), fetch=Net())
    raw = {"hex": "000a0e", "lat": 50.0, "lon": 1.0, "alt_baro": 10150, "calc_track": 302.0,
           "seen_pos": 1.0}
    source._take([raw], 60.0, False, time.time())
    first = list(source.world.items["p:000a0e"])
    source.world.drain()
    # The next answer: the same position report, and now the speed and the track.
    source._take([dict(raw, gs=265.0, track=167.8, seen_pos=6.0)], 60.0, False, time.time() + 5.0)
    item = source.world.items["p:000a0e"]
    assert item[4:6] == [265.0, 167.8] and item[I_TS] == first[I_TS]
    assert [changed[0] for changed in source.world.drain()[0]] == ["p:000a0e"]
    # And the same answer once more is nothing new.
    source._take([dict(raw, gs=265.0, track=167.8, seen_pos=11.0)], 60.0, False, time.time() + 10.0)
    assert source.world.drain() == ([], [])


def test_a_wrong_type_in_the_register_does_not_beat_what_the_plane_says():
    # Seen live: an airliner at cruise whose address the register gave to a light twin.
    assert classify({"t": "DA42", "category": "A3"}) == (1, None)
    assert classify({"t": "DA42", "category": "A1"}) == (2, 13.4)
    assert classify({"t": "DA42"}) == (2, 13.4)
    assert classify({"t": "A320", "category": "A1"}) == (1, 35.8)     # only "too small" is doubted
    assert classify({"t": "DA42", "category": "A5"}, military=True)[0] == 4


async def test_a_view_that_drifts_with_a_followed_plane_is_not_asked_afresh_each_time(fast, monkeypatch):
    """Fully zoomed out and following a plane, the window sends a view twice a
    second, each a few hundred metres on. All seven circles must keep getting
    their turn, at the upkeep pace, not the first one at full speed."""
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    world, net = World(), Net()
    source = AdsbFi(world, fetch=net)
    source.set_view(WORLD[0], 1.0, (51.7, 4.3))
    source.set_follow("p:000a01")
    await source.start()
    try:
        began, lon = time.monotonic(), 4.3
        while time.monotonic() - began < 1.6:
            await asyncio.sleep(0.04)                 # (the tests' clock runs 25 times faster)
            lon += 0.001
            source.set_view(WORLD[0], 1.0, (51.7, lon))
        circles = net.urls("/v3/lat/")
        middles = {url.split("/lat/")[1].split("/")[0] for url in circles}
        assert len(middles) == 5                      # the three rows of the flower, each at its latitude
        petals = [url for url in circles if "/lat/51.7/" not in url]
        assert len(petals) >= 6                       # every petal had its turn, and again
        # Upkeep: one request per 0.08 s at the most, after the first round of seven.
        assert len(circles) <= 7 + 1.6 / 0.08 + 2
    finally:
        await source.stop()


async def test_a_spinning_globe_s_views_get_every_circle_and_the_world_lists_asked(fast):
    """While the globe spins by itself the window tells the engine of the view
    only every 15 seconds (net.ts), each time 22.5 degrees further west at
    world zoom: a new flower of seven circles each time. Every circle of every
    flower is asked, and the world lists still get their turn in between.
    (Told twice a second, 0.75 degree apart, the middle circle alone would be
    asked, again and again.) Here 15 seconds is 0.625: the tests' clock runs
    24 times faster."""
    world, net = World(), Net()
    source = AdsbFi(world, fetch=net)
    middles = [20.0, -2.5, -25.0, -47.5, -70.0]
    source.set_view(WORLD[0], 1.0, (30.0, middles[0]))
    await source.start()
    try:
        for lon in middles[1:]:
            await asyncio.sleep(0.625)
            source.set_view(WORLD[0], 1.0, (30.0, lon))
        await asyncio.sleep(0.625)
        flowers = net.urls("/dist/250")
        for lon in middles:
            assert any(f"/lat/30.0/lon/{lon}/" in url for url in flowers), lon
        # Seven circles a flower, each asked once at least.
        assert len(set(flowers)) >= 7 * len(middles)
        assert net.urls("/v2/mil") and net.urls("/v2/sqk/")
    finally:
        await source.stop()


async def test_zoomed_right_out_the_planes_last_looked_at_stay_live(fast, monkeypatch):
    """Fully zoomed out, the map's middle is forced onto the equator, where
    nothing flies. The circles stay round the place last looked at closely,
    and move to a followed plane when there is one."""
    monkeypatch.setattr(adsbfi, "LISTS_START_SECONDS", 60.0)
    source, net, world = await started()                  # looking at Helsinki
    try:
        await until(lambda: source.state == "live" and world.items)
        asked = len(net.calls)
        source.set_view(WORLD[0], 1.0, (2.0, 25.0))       # zoomed right out: the middle is near the equator
        await until(lambda: len(net.calls) >= asked + 7)
        assert source.detail == adsbfi.LOOKED_HINT
        flower = [url for url in net.urls("/v3/lat/") if "/dist/250" in url]
        assert "/lat/60.3/lon/25.0/" in flower[0]         # round Helsinki, not round the equator
        # Panned until Helsinki is out of the picture: the middle of the screen it is.
        source.set_view((-170.0, -60.0, -30.0, 50.0), 2.5, (0.0, -100.0))
        await until(lambda: source.detail == adsbfi.ZOOM_IN_HINT)
        await until(lambda: any("/lat/0.0/lon/-100.0/" in url for url in net.urls("/v3/lat/")))
        # A followed plane draws the circles to itself (the sample plane is near Helsinki).
        source.set_follow("p:000a01")
        source.set_view((-170.0, -60.0, -30.0, 50.0), 2.5, (0.0, -100.1))
        await until(lambda: source.detail == adsbfi.FOLLOW_HINT)
        plane = world.items["p:000a01"]
        await until(lambda: any(f"/lat/{round(plane[2], 3)}/lon/{round(plane[3], 3)}/" in url
                                for url in net.urls("/v3/lat/")))
    finally:
        await source.stop()

