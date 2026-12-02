"""The weather readout: averaging, the centre-only rule, caching, back-off, the push.

No network: Open-Meteo is played by a small server on this PC that answers
in the shape of the real service, with made-up weather.
"""

import asyncio
import json

import pytest
from aiohttp import web

from conftest import layers, next_message, open_ws
from engine import weather as weather_module
from engine.weather import (UNKNOWN, WMO_WORDS, Weather, average, mean_direction, plan, same_place,
                            words_for)

HELSINKI = (24.6, 60.05, 25.3, 60.35)          # a view about 39 km wide
EUROPE = (-10.0, 35.0, 40.0, 70.0)             # far wider than 1,500 km


def point(temp, speed, degrees, code):
    return {"temperature_2m": temp, "wind_speed_10m": speed, "wind_direction_10m": degrees,
            "weather_code": code}


# ------------------------------------------------------------- pure functions

def test_wind_directions_are_averaged_round_the_compass():
    # 350 and 10 degrees: a little either side of north. A plain average says 180 (south).
    assert mean_direction([(350, 10), (10, 10)]) == 0
    assert mean_direction([(355, 5), (5, 5), (15, 5)]) == 5
    assert mean_direction([(90, 10), (180, 10)]) == 135
    assert mean_direction([(270, 20)]) == 270
    assert mean_direction([(359.6, 3)]) == 0            # never 360


def test_a_strong_wind_counts_for_more_than_a_light_one():
    assert mean_direction([(90, 30), (270, 1)]) == 90
    assert 85 <= mean_direction([(90, 30), (0, 2)]) < 90


def test_winds_that_cancel_out_give_no_direction_and_calm_falls_back_to_the_directions():
    assert mean_direction([(0, 10), (180, 10)]) is None
    assert mean_direction([(0, 5), (90, 5), (180, 5), (270, 5)]) is None
    assert mean_direction([(40, 0), (50, 0)]) == 45     # all calm: the directions alone
    assert mean_direction([]) is None
    assert mean_direction([(None, 5)]) is None


def test_average_of_nine_points():
    points = [point(4.0, 20, 350, 3), point(5.0, 22, 0, 3), point(6.0, 24, 10, 61),
              point(5.0, 22, 5, 3), point(5.0, 22, 355, 3), point(5.0, 22, 0, 61),
              point(4.5, 20, 0, 3), point(5.5, 24, 0, 3), point(5.0, 22, 0, 2)]
    assert average(points, "view", 1764600000.4) == {
        "temp_c": 5.0, "wind_kmh": 22.0, "wind_deg": 0, "code": 3, "text": "Overcast",
        "points": 9, "scope": "view", "at": 1764600000}


def test_average_skips_points_without_a_reading_and_survives_odd_values():
    points = [point(10.0, 10, 90, 0), None, {}, {"temperature_2m": None},
              point(20.0, None, None, None), point("warm", 30, 90, "sunny"), point(True, 50, 0, 1)]
    reading = average(points, "view", 100)
    # Used: the first, the temperature-only one, the wind-only one, and the last (speed and code).
    assert reading["points"] == 4
    assert reading["temp_c"] == 15.0 and reading["wind_kmh"] == 30.0
    assert reading["code"] == 1 and reading["text"] == "Mainly clear"   # 0 and 1 once each: the rougher
    assert average([None, {}, "x"], "centre", 100) == {**UNKNOWN, "scope": "centre"}


def test_weather_codes_in_plain_words():
    assert words_for(0) == "Clear sky" and words_for(53) == "Drizzle" and words_for(95) == "Thunderstorm"
    assert words_for(None) is None
    assert words_for(42) == "Unsettled"                 # a code the table does not know
    # Every code Open-Meteo documents has words, short enough for the top strip.
    documented = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77,
                  80, 81, 82, 85, 86, 95, 96, 99]
    assert sorted(WMO_WORDS) == documented
    assert all(0 < len(words) <= 30 for words in WMO_WORDS.values())


def test_a_view_is_sampled_at_nine_points_inside_it():
    scope, points = plan(HELSINKI)
    assert scope == "view" and len(points) == 9 and len(set(points)) == 9
    for lat, lon in points:
        assert 60.0 <= lat <= 60.4 and 24.5 <= lon <= 25.4
    # Moving the view a little gives the very same points, so nothing new is asked.
    nudged = tuple(value + 0.01 for value in HELSINKI)
    assert plan(nudged) == (scope, points)
    # Moving it by half its width does not.
    assert plan((25.0, 60.05, 25.7, 60.35)) != (scope, points)


def test_a_view_wider_than_1500_km_gets_its_centre_point_only():
    assert plan(EUROPE) == ("centre", [(52.5, 15.0)])
    assert plan(EUROPE, centre=(48.86, 2.35)) == ("centre", [(49.0, 2.5)])
    assert plan((-180, -85, 180, 85)) == ("centre", [(0.0, 0.0)])
    assert plan((-540, -85, 540, 85), centre=(10.2, 100.1)) == ("centre", [(10.0, 100.0)])
    # 1,500 km is about 13.5 degrees of latitude: 12 is a view, 15 is not.
    assert plan((10.0, 0.0, 22.0, 5.0))[0] == "view"
    assert plan((10.0, 0.0, 25.0, 5.0))[0] == "centre"
    # A degree of longitude is short in the far north: 30 degrees at 70 north is about 1,140 km.
    assert plan((0.0, 68.0, 30.0, 72.0))[0] == "view"
    # Tall counts as well as wide.
    assert plan((10.0, 40.0, 12.0, 56.0))[0] == "centre"


def test_a_view_across_the_180_degree_line():
    scope, points = plan((178.0, -18.0, -178.0, -16.0))
    assert scope == "view" and len(points) == 9
    assert all(lon >= 178.0 or lon <= -178.0 for _, lon in points)
    assert any(lon > 0 for _, lon in points) and any(lon < 0 for _, lon in points)


def test_views_that_make_no_sense_are_refused():
    for bad in ((1, 2, 3), "everywhere", (0, 10, 5, 0), (0, 0, float("nan"), 5), (None,) * 4):
        assert plan(bad) is None


# ---------------------------------------------------- against a stand-in service

class OpenMeteo:
    """Plays api.open-meteo.com: one entry per point asked, or whatever `answer` says."""

    def __init__(self):
        self.asked = []                # the query of every request
        self.status = 200
        self.headers = {}
        self.answer = None             # None: honest weather; else the body to send

    async def forecast(self, request):
        self.asked.append(dict(request.query))
        if self.status != 200:
            return web.Response(status=self.status, headers=self.headers, text="no")
        if self.answer is not None:
            return web.Response(text=self.answer, content_type="application/json")
        lats = request.query["latitude"].split(",")
        lons = request.query["longitude"].split(",")
        entries = [{"latitude": float(lat), "longitude": float(lon), "current_units": {},
                    "current": {"time": "2026-12-01T12:00", "interval": 900,
                                **point(5.0 + number, 20.0, 350 if number % 2 else 10, 3)}}
                   for number, (lat, lon) in enumerate(zip(lats, lons))]
        body = entries[0] if len(entries) == 1 else entries
        return web.json_response(body)


class Clock:
    def __init__(self):
        self.now = 1764600000.0

    def __call__(self):
        return self.now


@pytest.fixture
async def service(aiohttp_server):
    stand_in = OpenMeteo()
    app = web.Application()
    app.add_routes([web.get("/v1/forecast", stand_in.forecast)])
    server = await aiohttp_server(app)
    stand_in.api = f"http://127.0.0.1:{server.port}/v1/forecast"
    return stand_in


@pytest.fixture
async def readout(service):
    clock = Clock()
    weather = Weather(clock=clock, api=service.api)
    weather.settle_seconds, weather.gap_seconds = 0.01, 0.0
    weather.clock = clock
    weather.changes = []
    weather.on_change = weather.changes.append
    yield weather
    await weather.stop()


async def test_nothing_is_asked_before_the_layer_is_on_or_the_view_is_known(readout, service):
    assert readout.reading() == UNKNOWN and readout.status()["state"] == "off"
    readout.set_view(HELSINKI, 10)
    await asyncio.sleep(0.1)
    assert service.asked == []
    await readout._look()                       # the view is known now
    assert len(service.asked) == 1


async def test_one_request_brings_the_average_of_nine_points(readout, service):
    readout.set_view(HELSINKI, 10)
    await readout._look()
    assert len(service.asked) == 1
    asked = service.asked[0]
    assert len(asked["latitude"].split(",")) == 9 and len(asked["longitude"].split(",")) == 9
    assert asked["current"] == "temperature_2m,wind_speed_10m,wind_direction_10m,weather_code"
    assert set(asked) == {"latitude", "longitude", "current"}      # nothing about the user or the PC
    assert readout.reading() == {
        "temp_c": 9.0, "wind_kmh": 20.0, "wind_deg": 1, "code": 3, "text": "Overcast",
        "points": 9, "scope": "view", "at": 1764600000}
    assert readout.changes == [readout.reading()]
    assert readout.state == "live"


async def test_a_wide_view_asks_for_the_centre_alone_and_says_so(readout, service):
    readout.set_view(EUROPE, 4, (48.86, 2.35))
    await readout._look()
    assert service.asked[0]["latitude"] == "49" and service.asked[0]["longitude"] == "2.5"
    reading = readout.reading()
    assert reading["scope"] == "centre" and reading["points"] == 1 and reading["temp_c"] == 5.0


async def test_the_same_view_is_not_asked_again_for_15_minutes(readout, service):
    readout.set_view(HELSINKI, 10)
    await readout._look()
    readout.clock.now += 14 * 60
    readout.set_view(tuple(value + 0.005 for value in HELSINKI), 10)     # a small drift
    await readout._look()
    assert len(service.asked) == 1
    # Somewhere else, and back: the reading of the first view is still good.
    readout.set_view((2.0, 48.7, 2.7, 49.0), 10)
    await readout._look()
    readout.set_view(HELSINKI, 10)
    await readout._look()
    assert len(service.asked) == 2
    readout.clock.now += 2 * 60                                          # 16 minutes after the first
    await readout._look()
    assert len(service.asked) == 3
    assert readout.reading()["at"] == round(readout.clock.now)


async def test_a_failure_keeps_the_reading_of_the_same_view_and_backs_off(readout, service):
    readout.set_view(HELSINKI, 10)
    await readout._look()
    good = readout.reading()
    readout.clock.now += 16 * 60
    service.status = 500
    await readout._look()
    assert readout.reading() == good and readout.state == "error"
    assert "HTTP 500" in readout.detail and "trying again in 1 min" in readout.detail
    assert len(service.asked) == 2
    await readout._look()                        # too soon: not asked
    readout.clock.now += 30
    await readout._look()
    assert len(service.asked) == 2
    readout.clock.now += 31                      # a minute has passed
    await readout._look()
    assert len(service.asked) == 3 and "trying again in 2 min" in readout.detail
    readout.clock.now += 121
    service.status = 200
    await readout._look()
    assert readout.state == "live" and readout.detail == "" and readout.reading()["at"] > good["at"]


async def test_a_failure_for_another_place_shows_no_reading_rather_than_the_wrong_one(readout, service):
    readout.set_view(HELSINKI, 10)
    await readout._look()
    service.status = 503
    service.headers = {"Retry-After": "600"}
    readout.set_view(EUROPE, 4)
    await readout._look()
    assert readout.reading() == {**UNKNOWN, "scope": "centre"}
    assert "slow down" in readout.detail and "10 min" in readout.detail
    readout.clock.now += 300
    await readout._look()
    assert len(service.asked) == 2               # the service asked for ten minutes


def test_which_views_are_still_about_the_same_place():
    narrower = (HELSINKI[0], HELSINKI[1], HELSINKI[2] - 0.12, HELSINKI[3])     # the details panel opened
    assert same_place((HELSINKI, None), (narrower, None))
    assert same_place((HELSINKI, None), (tuple(value + 0.1 for value in HELSINKI), None))   # a small drag
    assert not same_place((HELSINKI, None), ((2.0, 48.7, 2.7, 49.0), None))    # Paris
    assert not same_place((HELSINKI, None), ((24.0, 59.6, 26.0, 60.8), None))  # zoomed far out
    assert not same_place((HELSINKI, None), ((24.9, 60.15, 25.0, 60.2), None))  # zoomed far in
    # Across the 180 degree line, and with the middle given by the window.
    assert same_place(((179.5, -17.0, -179.5, -16.0), None), ((179.6, -17.0, -179.5, -16.0), None))
    assert not same_place((HELSINKI, None), (HELSINKI, (48.86, 2.35)))
    assert not same_place((HELSINKI, None), (("x", 1, 2, 3), None))


async def test_a_view_of_the_same_place_keeps_the_reading_while_the_new_one_is_fetched(readout, service):
    """Opening the details panel narrows the map a little: the readout must not go blank for that."""
    await readout.start()
    readout.set_view(HELSINKI, 10)
    async with asyncio.timeout(3):
        while not readout.changes:
            await asyncio.sleep(0.02)
    first = readout.reading()
    readout.gap_seconds = 0.3                    # the next request has to wait a moment
    narrower = (HELSINKI[0] + 0.1, HELSINKI[1], HELSINKI[2] - 0.12, HELSINKI[3] + 0.05)
    assert plan(narrower) != plan(HELSINKI)      # other points: it does take a new request
    readout.clock.now += 5
    readout.set_view(narrower, 10)
    async with asyncio.timeout(3):
        while len(service.asked) < 2 or readout.reading() == first:
            assert readout.reading()["temp_c"] is not None       # never blank on the way
            await asyncio.sleep(0.02)
    assert all(change["temp_c"] is not None for change in readout.changes)


async def test_a_jump_to_another_place_takes_the_reading_off_at_once(readout, service):
    readout.settle_seconds = 0.5
    await readout.start()
    readout.set_view(HELSINKI, 10)
    async with asyncio.timeout(3):
        while not readout.changes:
            await asyncio.sleep(0.02)
    readout.set_view((2.0, 48.7, 2.7, 49.0), 10)
    # Not after the view has rested, not after the request: now.
    assert readout.reading() == {**UNKNOWN, "scope": "view"} and len(service.asked) == 1
    readout.set_view(EUROPE, 4)
    assert readout.reading() == {**UNKNOWN, "scope": "view"}     # nothing on show: nothing to change


async def test_answers_that_cannot_be_used_count_as_failures(readout, service):
    readout.set_view(HELSINKI, 10)
    for answer in ("<html>busy</html>", json.dumps("no"), json.dumps([{"current": {}}] * 9),
                   json.dumps({"error": True, "reason": "Latitude must be in range"})):
        service.answer = answer
        readout.clock.now += 3600
        await readout._look()
        assert readout.state == "error" and readout.reading()["temp_c"] is None, answer


async def test_the_daily_ceiling_stops_the_asking(readout, service, monkeypatch):
    monkeypatch.setattr(weather_module, "POINTS_PER_DAY", 18)
    for number in range(4):
        readout.set_view((number * 10.0, 0.0, number * 10.0 + 1.0, 1.0), 9)
        await readout._look()
    assert len(service.asked) == 2 and "pausing" in readout.detail
    readout.clock.now += 86401                   # a day later
    await readout._look()
    assert len(service.asked) == 3


async def test_two_requests_are_never_close_together(readout, service):
    readout.gap_seconds = 0.4
    readout.set_view(HELSINKI, 10)
    await readout._look()
    readout.set_view((2.0, 48.7, 2.7, 49.0), 10)
    readout._moved.clear()                       # as the loop does once the view is still
    started = asyncio.get_running_loop().time()
    await readout._look()
    assert asyncio.get_running_loop().time() - started >= 0.3 and len(service.asked) == 2


async def test_running_it_waits_for_the_view_to_settle_and_stops_clean(readout, service):
    readout.settle_seconds = 0.15
    await readout.start()
    assert readout.status()["state"] == "connecting"
    for step in range(5):                        # the user is still dragging the map
        readout.set_view((step * 5.0, 10.0, step * 5.0 + 1.0, 11.0), 9)
        await asyncio.sleep(0.03)
    assert service.asked == []
    async with asyncio.timeout(3):
        while not readout.changes:
            await asyncio.sleep(0.02)
    assert len(service.asked) == 1               # one request, for where the map came to rest
    assert service.asked[0]["longitude"].startswith("20.")
    status = readout.status()
    assert status["state"] == "live" and status["count"] == 9 and status["age"] == 0
    assert status["credit"] == "Weather data by Open-Meteo.com"
    assert status["link"] == "https://open-meteo.com/" and status["kind"] == "weather"
    await readout.stop()
    assert readout.reading() == UNKNOWN and readout.changes[-1] == UNKNOWN
    assert readout.status()["state"] == "off"
    readout.set_view(HELSINKI, 10)
    await asyncio.sleep(0.3)
    assert len(service.asked) == 1               # switched off: nothing more is asked


async def test_a_view_that_never_rests_is_still_looked_at_now_and_then(readout, service):
    """While a plane is followed the view moves all the time."""
    readout.settle_seconds, readout.moving_seconds = 0.2, 0.3
    await readout.start()
    async with asyncio.timeout(3):
        step = 0
        while not service.asked:
            step += 1
            readout.set_view((step * 0.001, 10.0, step * 0.001 + 1.0, 11.0), 9)
            await asyncio.sleep(0.03)            # never still for as long as settle_seconds
    assert len(service.asked) == 1
    await readout.stop()


# ------------------------------------------------------------- in the engine

async def test_the_engine_answers_and_pushes_the_weather(start):
    client = await start(source="fake")          # made-up weather: nothing is contacted
    unknown = await (await client.get("/api/weather")).json()
    assert unknown == UNKNOWN
    ws = await open_ws(client)
    await ws.send_str(json.dumps({"t": "view", "bbox": list(HELSINKI), "zoom": 10,
                                  "center": [24.95, 60.2]}))
    reply = await client.post("/api/layers", json={"weather": True})
    assert await reply.json() == layers(weather=True)
    pushed = await next_message(ws, "weather")
    assert set(pushed) == {"t", "temp_c", "wind_kmh", "wind_deg", "code", "text", "points",
                           "scope", "at"}
    assert pushed["points"] == 9 and pushed["scope"] == "view"
    assert isinstance(pushed["temp_c"], float) and isinstance(pushed["text"], str)
    assert 0 <= pushed["wind_deg"] < 360
    answered = await (await client.get("/api/weather")).json()
    assert answered == {key: value for key, value in pushed.items() if key != "t"}

    # A wide view: the centre only, pushed without being asked for.
    await ws.send_str(json.dumps({"t": "view", "bbox": list(EUROPE), "zoom": 4,
                                  "center": [15.0, 52.5]}))
    # The reading of the other place goes first: better none than the wrong one.
    pushed = await next_message(ws, "weather")
    assert pushed["temp_c"] is None and pushed["scope"] == "centre"
    pushed = await next_message(ws, "weather")
    assert pushed["scope"] == "centre" and pushed["points"] == 1

    state = await (await client.get("/api/state")).json()
    entry = next(source for source in state["sources"] if source["kind"] == "weather")
    assert entry["state"] == "live" and entry["count"] == 1

    # A window that connects later is told the weather straight away.
    second = await open_ws(client)
    assert (await next_message(second, "weather"))["scope"] == "centre"
    await second.close()

    await client.post("/api/layers", json={"weather": False})
    assert (await next_message(ws, "weather"))["temp_c"] is None
    assert await (await client.get("/api/weather")).json() == UNKNOWN
    await ws.close()


async def test_weather_needs_the_cookie(start):
    client = await start(signed_in=False)
    assert (await client.get("/api/weather")).status == 401
