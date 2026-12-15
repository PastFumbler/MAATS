"""The weather under the pointer: the square, the shape, the memory, one at a
time, the gap, the ONE shared budget, failures and the route.

No network: Open-Meteo is played by a small server on this PC. Every spot
is made up (open sea, mostly).
"""

import asyncio
import json
import math
import time
from pathlib import Path

import pytest
from aiohttp import web

from engine import weather as weather_module
from engine.weather import HERE_WANTED, Weather, cell_of, here_reading

ROOT = Path(__file__).parents[2]
SEA = (12.3434, -140.0461)                    # the open Pacific
SEA_CELL = (12.35, -140.05)
KEYS = {"state", "kept", "lat", "lon", "temp_c", "feels_c", "wind_kmh", "wind_deg", "gust_kmh", "code",
        "text", "rain_pct", "humidity_pct", "utc_offset_s", "at"}


def current(**changes):
    values = {"time": "2026-12-01T12:00", "interval": 900, "temperature_2m": 24.46,
              "apparent_temperature": 26.04, "relative_humidity_2m": 81, "precipitation_probability": 35,
              "weather_code": 61, "wind_speed_10m": 18.26, "wind_direction_10m": 224.6,
              "wind_gusts_10m": 30.04}
    values.update(changes)
    return values


# ------------------------------------------------------------- pure functions

def test_a_spot_is_rounded_to_its_square():
    assert cell_of(*SEA) == SEA_CELL
    assert cell_of(-33.3249, 80.0251) == (-33.3, 80.05)
    assert cell_of(0.024, -0.024) == (0.0, 0.0)
    assert math.copysign(1, cell_of(-0.01, -0.01)[0]) == 1 and math.copysign(1, cell_of(-0.01, -0.01)[1]) == 1
    # Round the world: 190 east is 170 west, and the 180 line is one place.
    assert cell_of(10.0, 190.0) == (10.0, -170.0)
    assert cell_of(10.0, -190.0) == (10.0, 170.0)
    assert cell_of(10.0, 180.0) == (10.0, -180.0) == cell_of(10.0, -180.0)
    assert cell_of(10.0, 179.99) == (10.0, -180.0)
    assert cell_of(10.0, 539.0) == (10.0, 179.0)
    # The poles are squares too.
    assert cell_of(90.0, 0.0) == (89.95, 0.0) and cell_of(-90.0, 5.0) == (-89.95, 5.0)


def test_spots_not_on_earth_are_refused():
    for lat, lon in ((float("nan"), 0), (0, float("inf")), (91, 0), (-90.5, 0), (0, 541), ("1", 2),
                     (None, 0), (True, 0)):
        assert cell_of(lat, lon) is None, (lat, lon)


def test_the_reading_of_one_spot():
    assert here_reading(current(), 32400, 1764600000.4) == {
        "temp_c": 24.5, "feels_c": 26.0, "wind_kmh": 18.3, "wind_deg": 225, "gust_kmh": 30.0,
        "code": 61, "text": "Light rain", "rain_pct": 35, "humidity_pct": 81, "utc_offset_s": 32400,
        "at": 1764600000}
    assert here_reading(current(weather_code=42), 0, 1)["text"] == "Unsettled"
    assert here_reading(current(wind_direction_10m=359.7), 0, 1)["wind_deg"] == 0


def test_what_is_missing_is_left_out_and_an_empty_answer_is_none():
    reading = here_reading({"temperature_2m": 3.0, "precipitation_probability": None,
                            "relative_humidity_2m": "wet", "weather_code": None}, None, 5)
    assert reading["temp_c"] == 3.0 and reading["code"] is None and reading["text"] is None
    assert reading["rain_pct"] is None and reading["humidity_pct"] is None and reading["utc_offset_s"] is None
    assert here_reading(current(relative_humidity_2m=104.0), 0, 1)["humidity_pct"] == 100
    assert here_reading(current(), 99 * 3600, 1)["utc_offset_s"] is None    # not a time zone
    assert here_reading({}, 0, 1) is None
    assert here_reading({"apparent_temperature": 3.0, "relative_humidity_2m": 50}, 0, 1) is None
    assert here_reading(None, 0, 1) is None and here_reading("x", 0, 1) is None


# ---------------------------------------------------- against a stand-in service

class OpenMeteo:
    """Plays api.open-meteo.com for one spot (and nine-point views, for the readout)."""

    def __init__(self):
        self.asked = []                # the query of every request
        self.times = []                # when each came (monotonic)
        self.status = 200
        self.headers = {}
        self.delay = 0.0
        self.offset = 32400

    async def forecast(self, request):
        self.asked.append(dict(request.query))
        self.times.append(time.monotonic())
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.status != 200:
            return web.Response(status=self.status, headers=self.headers, text="no")
        lats = request.query["latitude"].split(",")
        lons = request.query["longitude"].split(",")
        entries = [{"latitude": float(lat), "longitude": float(lon), "utc_offset_seconds": self.offset,
                    "current": current() if "timezone" in request.query else
                    {"temperature_2m": 5.0, "wind_speed_10m": 20.0, "wind_direction_10m": 10, "weather_code": 3}}
                   for lat, lon in zip(lats, lons)]
        return web.json_response(entries[0] if len(entries) == 1 else entries)

    def here_asks(self):
        return [query for query in self.asked if "timezone" in query]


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
async def weather(service):
    clock = Clock()
    made = Weather(clock=clock, api=service.api)
    made.settle_seconds, made.gap_seconds, made.here_gap = 3600.0, 0.0, 0.0   # the loop never asks by itself
    made.clock = clock
    await made.start()
    yield made
    await made.stop()


def sea(number):
    """A made-up spot in its own square, out at sea."""
    return 10.0 + number * 0.2, -150.0 + number * 0.2


async def test_one_spot_is_asked_with_its_time_zone(weather, service):
    answer = await weather.here(*SEA)
    assert service.asked == [{"latitude": "12.35", "longitude": "-140.05", "current": HERE_WANTED,
                              "timezone": "auto"}]
    assert set(answer) == KEYS
    assert answer == {"state": "ok", "kept": False, "lat": 12.35, "lon": -140.05, "temp_c": 24.5,
                      "feels_c": 26.0, "wind_kmh": 18.3, "wind_deg": 225, "gust_kmh": 30.0, "code": 61,
                      "text": "Light rain", "rain_pct": 35, "humidity_pct": 81, "utc_offset_s": 32400,
                      "at": 1764600000}
    assert weather.here_requests == 1
    assert weather.reading()["temp_c"] is None          # the readout is not touched


async def test_the_same_square_is_not_asked_again_for_15_minutes(weather, service):
    await weather.here(*SEA)
    weather.clock.now += 14 * 60
    again = await weather.here(SEA[0] + 0.005, SEA[1] - 0.004)    # half a kilometre away, same square
    assert again["state"] == "ok" and again["kept"] is True and len(service.asked) == 1
    assert again["at"] == 1764600000
    weather.clock.now += 2 * 60                                  # 16 minutes after the first
    fresh = await weather.here(*SEA)
    assert fresh["kept"] is False and len(service.asked) == 2


async def test_the_oldest_square_is_forgotten_first(weather, service, monkeypatch):
    monkeypatch.setattr(weather_module, "HERE_KEPT", 3)
    for number in range(4):
        await weather.here(*sea(number))
    assert len(service.asked) == 4
    await weather.here(*sea(3))                                  # still kept
    assert len(service.asked) == 4
    await weather.here(*sea(0))                                  # forgotten: asked again
    assert len(service.asked) == 5


async def test_one_request_at_a_time_and_the_newest_place_wins(weather, service):
    service.delay = 0.2
    answers = await asyncio.gather(*(weather.here(*sea(number)) for number in range(3)))
    assert [answer["state"] for answer in answers] == ["ok", "skipped", "ok"]
    assert [query["latitude"] for query in service.asked] == ["10", "10.4"]
    assert service.times[1] - service.times[0] >= 0.15           # never two at once


async def test_two_requests_for_the_pointer_are_kept_apart(weather, service):
    weather.here_gap = 0.25
    await weather.here(*sea(0))
    await weather.here(*sea(1))
    assert len(service.asked) == 2 and service.times[1] - service.times[0] >= 0.2


async def test_one_counter_for_the_readout_and_the_pointer(weather, service, monkeypatch):
    monkeypatch.setattr(weather_module, "POINTS_PER_DAY", 30)
    monkeypatch.setattr(weather_module, "HERE_RESERVE", 10)
    weather.set_view((0.0, 0.0, 1.0, 1.0), 9)
    await weather._look()                                        # 9 points
    assert len(service.asked) == 1
    for number in range(11):                                     # 9 + 11 = 20: the pointer's share
        assert (await weather.here(*sea(number)))["state"] == "ok"
    assert await weather.here(*sea(11)) == {"state": "paused", "why": "day"}
    assert len(service.here_asks()) == 11
    # The readout still has its last 10.
    weather.set_view((10.0, 0.0, 11.0, 1.0), 9)
    await weather._look()
    assert len(service.asked) == 13 and weather.state == "live"
    # And now all 30 are used (9 + 11 + 9 = 29): the readout's next nine do not fit.
    weather.set_view((20.0, 0.0, 21.0, 1.0), 9)
    await weather._look()
    assert len(service.asked) == 13 and "pausing" in weather.detail
    # A kept square still answers.
    assert (await weather.here(*sea(0)))["state"] == "ok"
    weather.clock.now += 86401                                   # a day later
    assert (await weather.here(*sea(11)))["state"] == "ok"


async def test_the_readouts_points_count_against_the_pointer(weather, service, monkeypatch):
    monkeypatch.setattr(weather_module, "POINTS_PER_DAY", 30)
    monkeypatch.setattr(weather_module, "HERE_RESERVE", 10)
    for number in range(2):                                      # 18 points
        weather.set_view((number * 10.0, 0.0, number * 10.0 + 1.0, 1.0), 9)
        await weather._look()
    assert (await weather.here(*sea(0)))["state"] == "ok"        # 19
    assert (await weather.here(*sea(1)))["state"] == "ok"        # 20
    assert await weather.here(*sea(2)) == {"state": "paused", "why": "day"}


async def test_the_hourly_ceiling_stops_both(weather, service, monkeypatch):
    monkeypatch.setattr(weather_module, "POINTS_PER_HOUR", 12)
    for number in range(3):
        await weather.here(*sea(number))
    weather.set_view((0.0, 0.0, 1.0, 1.0), 9)
    await weather._look()                                        # 3 + 9 = 12
    assert len(service.asked) == 4
    assert await weather.here(*sea(3)) == {"state": "paused", "why": "hour"}   # back within the hour
    weather.set_view((10.0, 0.0, 11.0, 1.0), 9)
    await weather._look()
    assert len(service.asked) == 4 and "pausing" in weather.detail
    weather.clock.now += 3601                                    # an hour later
    assert (await weather.here(*sea(3)))["state"] == "ok"
    await weather._look()
    assert len(service.asked) == 6


async def test_a_failure_backs_off_without_touching_the_readout(weather, service):
    weather.set_view((0.0, 0.0, 1.0, 1.0), 9)
    await weather._look()
    await weather.here(*sea(0))
    state, detail = weather.state, weather.detail
    service.status = 500
    assert await weather.here(*sea(1)) == {"state": "failed", "retry_s": 60}
    assert (weather.state, weather.detail) == (state, detail)    # the bottom strip stays the readout's
    weather.clock.now += 30
    assert await weather.here(*sea(2)) == {"state": "failed", "retry_s": 30}
    assert (await weather.here(*sea(0)))["state"] == "ok"        # a kept square still answers
    assert len(service.here_asks()) == 2
    weather.clock.now += 31
    assert (await weather.here(*sea(2)))["retry_s"] == 120       # tried, failed again: 2 minutes
    assert len(service.here_asks()) == 3
    service.status = 200
    weather.clock.now += 121
    assert (await weather.here(*sea(2)))["state"] == "ok"
    weather.set_view((10.0, 0.0, 11.0, 1.0), 9)
    await weather._look()
    assert weather.state == "live" and len(service.asked) == 6


async def test_slow_down_pauses_the_readout_too(weather, service):
    service.status = 429
    service.headers = {"Retry-After": "120"}
    assert await weather.here(*sea(0)) == {"state": "failed", "retry_s": 120}
    service.status = 200
    weather.set_view((0.0, 0.0, 1.0, 1.0), 9)
    await weather._look()
    assert len(service.asked) == 1                               # the readout waits as well
    weather.clock.now += 121
    await weather._look()
    assert len(service.asked) == 2


async def test_the_readout_told_to_slow_down_pauses_the_pointer(weather, service):
    service.status = 503
    service.headers = {"Retry-After": "300"}
    weather.set_view((0.0, 0.0, 1.0, 1.0), 9)
    await weather._look()
    service.status = 200
    answer = await weather.here(*sea(0))
    assert answer["state"] == "failed" and 290 <= answer["retry_s"] <= 300
    assert len(service.asked) == 1


async def test_answers_that_cannot_be_used_are_failures(weather, service):
    async def empty(points, wanted, zone):
        return [{"current": {}, "utc_offset_seconds": 0}]
    weather._fetch = empty
    assert await weather.here(*sea(0)) == {"state": "failed", "retry_s": 60}


async def test_switched_off_it_answers_off_and_drops_an_answer_on_its_way(service):
    weather = Weather(clock=Clock(), api=service.api)
    weather.here_gap = 0.0
    assert await weather.here(*SEA) == {"state": "off"}
    assert service.asked == []
    await weather.start()
    service.delay = 0.3
    asking = asyncio.create_task(weather.here(*SEA))
    await asyncio.sleep(0.1)
    await weather.stop()
    assert await asking == {"state": "off"}
    assert weather._here_failures == 0 and weather._here_retry_at == 0.0
    assert weather.status()["state"] == "off"
    await weather.start()
    service.delay = 0.0
    assert (await weather.here(*SEA))["state"] == "ok"
    await weather.stop()


async def test_an_asker_that_has_gone_is_not_asked_for(weather, service):
    assert await weather.here(*sea(0), wanted=lambda: False) == {"state": "skipped"}
    weather.here_gap = 0.3
    await weather.here(*sea(1))
    still = [True]
    asking = asyncio.create_task(weather.here(*sea(2), wanted=lambda: still[0]))
    await asyncio.sleep(0.1)                                     # waiting out the gap
    still[0] = False                                             # the window gave up meanwhile
    assert await asking == {"state": "skipped"}
    assert len(service.here_asks()) == 1 and weather.here_requests == 1
    assert (await weather.here(*sea(3), wanted=lambda: True))["state"] == "ok"


async def test_a_spot_not_on_earth_is_refused(weather):
    with pytest.raises(ValueError):
        await weather.here(95.0, 0.0)


# ------------------------------------------------------------- in the engine

async def weather_on(client):
    reply = await client.post("/api/layers", json={"weather": True})
    assert reply.status == 200


async def test_the_engine_answers_the_weather_at_a_spot(start):
    client = await start(source="fake")          # made-up weather: nothing is contacted
    spot = "lat=-20.2234&lon=75.1112"
    off = await client.get(f"/api/weather/at?{spot}")
    assert off.status == 409 and (await off.json()) == {"error": "the Weather layer is off"}
    await weather_on(client)
    first = await client.get(f"/api/weather/at?{spot}")
    assert first.status == 200
    answer = await first.json()
    assert set(answer) == KEYS and answer["state"] == "ok" and answer["kept"] is False
    assert (answer["lat"], answer["lon"]) == (-20.2, 75.1)
    assert answer["utc_offset_s"] == round(75.1 / 15) * 3600 == 18000
    assert isinstance(answer["temp_c"], float) and isinstance(answer["text"], str)
    assert 0 <= answer["rain_pct"] <= 100 and 0 <= answer["humidity_pct"] <= 100
    second = await (await client.get(f"/api/weather/at?{spot}")).json()
    assert second == {**answer, "kept": True}
    assert client.engine.weather.here_requests == 1
    await client.post("/api/layers", json={"weather": False})
    assert (await client.get(f"/api/weather/at?{spot}")).status == 409


async def test_the_engine_refuses_odd_spots(start):
    client = await start(source="fake")
    await weather_on(client)
    for query in ("", "lat=1", "lon=1", "lat=1&lon=2&x=3", "lat=a&lon=2", "lat=nan&lon=2", "lat=1&lon=inf",
                  "lat=91&lon=2", "lat=1&lon=600", "lat=1&lat=2&lon=3"):
        reply = await client.get(f"/api/weather/at?{query}")
        assert reply.status == 400, query
        assert await reply.json() == {"error": "wanted: lat and lon"}
    assert client.engine.weather.here_requests == 0
    await client.post("/api/layers", json={"weather": False})
    assert (await client.get("/api/weather/at?lat=91&lon=2")).status == 400     # checked before the layer


async def test_the_weather_at_a_spot_needs_the_cookie(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/weather/at?lat=1&lon=2")).status == 401


async def test_with_no_sources_there_is_no_weather_at_a_spot(start):
    client = await start(source="none")
    await weather_on(client)
    reply = await client.get("/api/weather/at?lat=1&lon=2")
    assert reply.status == 200 and await reply.json() == {"state": "none"}


def test_the_0_3_32_whats_new_entry_tells_of_the_weather_here():
    # Later versions go on top; this round's entry stays, with its day.
    entries = json.loads((ROOT / "engine" / "data" / "whats-new.json").read_text(encoding="utf-8"))
    top = next(entry for entry in entries["notes"] if entry["version"] == "0.3.32")
    assert top["date"] == "2026-12-15" and "weather" in " ".join(top["lines"])
    assert 2 <= len(top["lines"]) <= 5
    for line in top["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")
