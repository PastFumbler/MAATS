"""The weather readout: the weather of the area in view, in one line.

    weather = Weather()
    weather.on_change = callback          # called with the new reading whenever it changes
    await weather.start()                 # the Weather layer was switched on
    weather.set_view(bbox, zoom, centre)  # whenever the window says where it looks
    weather.reading()                     # the dict of GET /api/weather
    weather.status()                      # one entry for the `sources` list (kind "weather")
    await weather.stop()                  # the layer was switched off

Where it comes from: Open-Meteo (https://open-meteo.com), free, no key.

    GET https://api.open-meteo.com/v1/forecast
          ?latitude=a,b,c&longitude=x,y,z
          &current=temperature_2m,wind_speed_10m,wind_direction_10m,weather_code
    -> a list, one entry per point (one object when a single point was asked):
       {"latitude": .., "longitude": .., "current": {"temperature_2m": 5.2,
        "wind_speed_10m": 24.1, "wind_direction_10m": 187, "weather_code": 53}}

Temperatures are in degrees Celsius, wind in km/h, direction in degrees the
wind blows FROM (0 = from the north), weather_code is a WMO code (table below).

Its terms (read on 1 December 2026): free for non-commercial use, under
10,000 calls a day, 5,000 an hour and 600 a minute; data under CC BY 4.0, to
be credited. Shown as "Weather data by Open-Meteo.com" with a link. A paid
version of MAATS would need Open-Meteo's paid plan.

What MAATS does:

  * Nothing is asked until the layer is switched on and the window has said
    where it looks.
  * Nine points (three by three) spread over the view are asked in ONE
    request and averaged. When the view is wider or taller than 1,500 km an
    average would mean nothing: then only the point in the middle is asked,
    and the reading says so (scope "centre").
  * A request goes out when the view has been still for two seconds (or,
    while the map follows something and never rests, every 30 seconds), never
    within ten seconds of the one before, and again every 15 minutes. The
    reading of another place is taken off the readout the moment the view
    goes there, and stays off while the new one is fetched. A view that is
    still about the same place (its middle lies inside the view the reading
    was made for, and it is no more than twice or half its size: a small
    drag, or the details panel opening) keeps the reading on show until the
    new one is in. Views
    are rounded to a coarse grid and their readings kept for 15 minutes, so
    panning a little, or coming back, asks nothing. At the very most that is
    6 requests a minute. MAATS also stops for the day at 9,000 POINTS asked
    (1,000 nine-point requests): Open-Meteo counts each point as one call
    (measured on 2 December 2026: 100 points cost 100.0), so this stays
    under its 10,000 calls a day.
  * A failure keeps the old reading, shows why, and is tried again after 1,
    2, 4 ... 30 minutes, or as long as the service asks.
"""

import asyncio
import json
import logging
import math
import time
from collections import deque
from urllib.parse import urlencode

import aiohttp

from .cameras.base import Busy, SourceError, get_bytes

log = logging.getLogger(__name__)

SOURCE_ID = "open-meteo"
LABEL = "Open-Meteo"
CREDIT = "Weather data by Open-Meteo.com"
LINK = "https://open-meteo.com/"
CREDIT_DETAIL = "Weather data by Open-Meteo.com (CC BY 4.0; free for non-commercial use)"
HOST = "api.open-meteo.com"
API = f"https://{HOST}/v1/forecast"
WANTED = "temperature_2m,wind_speed_10m,wind_direction_10m,weather_code"

GRID = 3                        # points along each side of the view
WIDE_KM = 1500.0                # a wider (or taller) view gets its centre point only
SETTLE_SECONDS = 2.0            # the view must be still this long before a request
MOVING_SECONDS = 30.0           # a view that never rests (a plane is followed) is looked at this often
MIN_GAP_SECONDS = 10.0          # between two requests
REFRESH_SECONDS = 15 * 60.0     # a reading is good for this long
POINTS_PER_DAY = 9000           # our own ceiling (see the top of this file)
FIRST_RETRY = 60.0              # after a failure; doubles each time
MAX_RETRY = 30 * 60.0
REQUEST_SECONDS = 20.0
MAX_ANSWER_BYTES = 256 * 1024
READINGS_KEPT = 64              # views whose readings are remembered
KM_PER_DEGREE = 111.32
MAX_LATITUDE = 85.0             # the map itself ends near here

# WMO weather interpretation codes (the table Open-Meteo documents), in plain words.
WMO_WORDS = {
    0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Freezing fog",
    51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle",
    56: "Light freezing drizzle", 57: "Freezing drizzle",
    61: "Light rain", 63: "Rain", 65: "Heavy rain",
    66: "Light freezing rain", 67: "Freezing rain",
    71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
    80: "Light showers", 81: "Showers", 82: "Heavy showers",
    85: "Light snow showers", 86: "Snow showers",
    95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with heavy hail",
}

UNKNOWN = {"temp_c": None, "wind_kmh": None, "wind_deg": None, "code": None, "text": None,
           "points": 0, "scope": "view", "at": None}


def words_for(code) -> str | None:
    """Plain words for a WMO weather code, or None when there is no code."""
    if code is None:
        return None
    return WMO_WORDS.get(code, "Unsettled")


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def mean_direction(winds) -> int | None:
    """The average of wind directions, given as (degrees, speed) pairs.

    Directions cannot be averaged as plain numbers (350 and 10 would give
    180, the opposite of the truth). Each wind is taken as an arrow, as long
    as its speed, and the arrows are added. If they cancel out (all calm, or
    blowing against each other), the directions alone are tried; if those
    cancel too, there is no direction to give.
    """
    winds = [(degrees, speed) for degrees, speed in winds if degrees is not None]
    for weighted in (True, False):
        east = north = size = 0.0
        for degrees, speed in winds:
            length = max(speed or 0.0, 0.0) if weighted else 1.0
            east += length * math.sin(math.radians(degrees))
            north += length * math.cos(math.radians(degrees))
            size += length
        if size > 0 and math.hypot(east, north) > 0.05 * size:
            return round(math.degrees(math.atan2(east, north))) % 360
    return None


def average(points: list[dict], scope: str, at: float) -> dict:
    """One reading from the points' own readings (each the "current" object
    of Open-Meteo's answer, or anything else for a point that gave none)."""
    temps, speeds, winds, codes = [], [], [], []
    used = 0
    for point in points:
        if not isinstance(point, dict):
            continue
        temp, speed = _number(point.get("temperature_2m")), _number(point.get("wind_speed_10m"))
        degrees, code = _number(point.get("wind_direction_10m")), _number(point.get("weather_code"))
        if temp is None and speed is None and code is None:
            continue
        used += 1
        if temp is not None:
            temps.append(temp)
        if speed is not None:
            speeds.append(speed)
            winds.append((degrees, speed))
        if code is not None:
            codes.append(int(code))
    if not used:
        return {**UNKNOWN, "scope": scope}
    # The conditions most points agree on; when it is a draw, the rougher one
    # (a higher code is rougher weather).
    code = max(set(codes), key=lambda c: (codes.count(c), c)) if codes else None
    return {
        "temp_c": round(sum(temps) / len(temps), 1) if temps else None,
        "wind_kmh": round(sum(speeds) / len(speeds), 1) if speeds else None,
        "wind_deg": mean_direction(winds),
        "code": code, "text": words_for(code),
        "points": used, "scope": scope, "at": round(at),
    }


def _wrap(lon: float) -> float:
    return (lon + 180.0) % 360.0 - 180.0


def plan(bbox, centre=None) -> tuple[str, list[tuple[float, float]]] | None:
    """What to ask for a view: ("view", nine points) or ("centre", one point),
    as (lat, lon) pairs; None if the view makes no sense.

    The view is first rounded to a coarse grid (a quarter of its own size,
    roughly), so that views which differ only a little get the very same
    points, and with them the same remembered reading.
    """
    try:
        west, south, east, north = (float(value) for value in bbox)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in (west, south, east, north)) or south > north:
        return None
    south, north = max(south, -MAX_LATITUDE), min(north, MAX_LATITUDE)
    if south > north:
        return None
    whole_world = abs(east - west) >= 360.0
    if not whole_world:
        west, east = _wrap(west), _wrap(east)
        if west > east:
            east += 360.0               # the view crosses the 180 degree line
    mid_lat = (south + north) / 2
    wide_km = (360.0 if whole_world else east - west) * KM_PER_DEGREE * math.cos(math.radians(mid_lat))
    tall_km = (north - south) * KM_PER_DEGREE
    if whole_world or max(wide_km, tall_km) > WIDE_KM:
        if centre is not None:
            lat, lon = centre
        else:
            lat, lon = mid_lat, (west + east) / 2
        if not (math.isfinite(lat) and math.isfinite(lon)):
            return None
        lat = max(-MAX_LATITUDE, min(MAX_LATITUDE, lat))
        # To the nearest half degree: the middle of a wide view is not a precise place.
        return "centre", [(round(lat * 2) / 2, _wrap(round(lon * 2) / 2))]
    span = max(north - south, east - west, 1e-6)
    step = 2.0 ** math.floor(math.log2(span / 4))        # 1/8 to 1/4 of the view
    west, east = round(west / step) * step, round(east / step) * step
    south, north = round(south / step) * step, round(north / step) * step
    points = []
    for row in range(GRID):
        for col in range(GRID):
            lat = south + (north - south) * (row + 0.5) / GRID
            lon = west + (east - west) * (col + 0.5) / GRID
            points.append((round(max(-89.9, min(89.9, lat)), 3), round(_wrap(lon), 3)))
    return "view", points


def _shape(view) -> tuple[float, float, float, float, float, float] | None:
    """(south, north, west, how wide, middle latitude, middle longitude) of a
    view as the window gave it, or None if it makes no sense."""
    bbox, centre = view
    try:
        west, south, east, north = (float(value) for value in bbox)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in (west, south, east, north)) or south >= north:
        return None
    wide = 360.0 if abs(east - west) >= 360.0 else (east - west) % 360.0
    if wide <= 0:
        return None
    lat, lon = centre if centre is not None else ((south + north) / 2, west + wide / 2)
    return south, north, west, wide, lat, lon


def same_place(old, new) -> bool:
    """Is the `new` view still about the place of the `old` one? Yes when its
    middle lies inside the old view and it is at most twice, at least half,
    its size. (Each is (bbox, centre) as the window sent it.)"""
    a, b = _shape(old), _shape(new)
    if a is None or b is None:
        return False
    south, north, west, wide, _, _ = a
    new_south, new_north, _, new_wide, lat, lon = b
    if not (south <= lat <= north) or (wide < 360.0 and (lon - west) % 360.0 > wide):
        return False
    return 0.5 <= new_wide / wide <= 2.0 and 0.5 <= (new_north - new_south) / (north - south) <= 2.0


class Weather:
    # Who the readings come from, for the `sources` list and the credit.
    id, label = SOURCE_ID, LABEL
    credit, link, credit_detail = CREDIT, LINK, CREDIT_DETAIL
    listed = True                # has an entry in the `sources` list

    def __init__(self, clock=time.time, api: str = API):
        self.settle_seconds = SETTLE_SECONDS
        self.moving_seconds = MOVING_SECONDS
        self.gap_seconds = MIN_GAP_SECONDS
        self._clock = clock
        self._api = api
        self._host = HOST if api == API else "127.0.0.1"   # a stand-in on this PC, in the tests
        self._view: tuple | None = None                    # (bbox, centre) as the window last said
        self._moved = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._session: aiohttp.ClientSession | None = None
        self._reading = dict(UNKNOWN)
        self._kept: dict[tuple, dict] = {}                 # the points asked -> their reading
        self._asked: deque[tuple[float, int]] = deque()    # (when, how many points), the last day
        self._last_request = -math.inf
        self._failures = 0
        self._retry_at = 0.0
        self._shown: tuple | None = None                   # the points the shown reading is for
        self._shown_view: tuple | None = None              # the view the reading on show was made for
        self.state = "off"
        self.detail = ""
        self.requests = 0                                  # how many were ever made (for the tests)
        # Called with the new reading whenever reading() would answer differently.
        self.on_change = None

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    def reading(self) -> dict:
        return dict(self._reading)

    def status(self) -> dict:
        at = self._reading["at"]
        return {
            "id": self.id, "label": self.label, "kind": "weather",
            "state": self.state, "detail": self.detail,
            "count": self._reading["points"] if self.running else 0,
            "age": int(self._clock() - at) if self.running and at is not None else None,
            "credit": self.credit, "link": self.link, "credit_detail": self.credit_detail,
        }

    def set_view(self, bbox, zoom=None, centre=None) -> None:
        """Where the window looks now. Costs nothing; the loop asks once the view is still."""
        self._view = (tuple(bbox), centre)
        self._moved.set()
        # Gone somewhere else: the reading on show is of the wrong place from
        # this moment, not only once the view has come to rest.
        if self.running and self._reading["temp_c"] is not None and not self._still_there():
            planned = plan(*self._view)
            self._shown = None
            self._show({**UNKNOWN, "scope": planned[0] if planned else "view"})

    async def start(self) -> None:
        if self._task is not None:
            return
        self.state, self.detail = "connecting", ""
        self._moved.set()
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()
        self.state, self.detail = "off", ""
        self._shown = self._shown_view = None
        self._show(dict(UNKNOWN))

    # ---------------------------------------------------------------- inside

    def _show(self, reading: dict) -> None:
        if reading == self._reading:
            return
        self._reading = reading
        if self.on_change is not None:
            try:
                self.on_change(dict(reading))
            except Exception:
                log.exception("the weather readout's on_change failed")

    async def _run(self) -> None:
        try:
            while True:
                # Wait for the view to move, or for the reading to grow old.
                try:
                    async with asyncio.timeout(self._idle_seconds()):
                        await self._moved.wait()
                except TimeoutError:
                    pass
                # Then wait until it has been still for a moment. While
                # something is followed the view never rests: then look
                # anyway now and then, or the reading would stay behind.
                waiting_since = time.monotonic()
                while self._moved.is_set():
                    self._moved.clear()
                    if time.monotonic() - waiting_since >= self.moving_seconds:
                        break
                    try:
                        async with asyncio.timeout(self.settle_seconds):
                            await self._moved.wait()
                    except TimeoutError:
                        pass
                await self._look()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the weather readout stopped")
            self.state, self.detail = "error", "Weather: stopped after an unexpected fault"

    def _idle_seconds(self) -> float:
        """How long to sleep when the view does not move."""
        now = self._clock()
        if self._failures:
            return max(1.0, self._retry_at - now)
        at = self._reading["at"]
        if at is None:
            return REFRESH_SECONDS
        return max(1.0, at + REFRESH_SECONDS - now)

    async def _look(self) -> None:
        """Show the weather of the view as it is now: a remembered reading if
        one is fresh enough, else ask for one."""
        if self._view is None:
            return
        planned = plan(*self._view)
        if planned is None:
            return
        scope, points = planned
        key = (scope, tuple(points))
        now = self._clock()
        kept = self._kept.get(key)
        if kept is not None and kept["at"] + REFRESH_SECONDS > now:
            self._shown, self._shown_view = key, self._view
            self._show(kept)
            if not self._failures:
                self.state, self.detail = "live", ""
            return
        if now < self._retry_at:
            self._not_known(key, scope)
            return                                   # still waiting after a failure
        if not self._within_budget(len(points), now):
            self.detail = "Weather: pausing to stay well inside Open-Meteo's free limits"
            self._not_known(key, scope)
            return
        # The view is of another place than the reading on show: that reading
        # goes now, rather than stand for the wrong place while this one is fetched.
        self._not_known(key, scope)
        # Never two requests close together, however the view jumps about.
        wait = self._last_request + self.gap_seconds - time.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
            if self._moved.is_set():
                return                               # the view moved on meanwhile: start over
        try:
            reading = average(await self._ask(points), scope, self._clock())
            if not reading["points"]:
                raise SourceError("the answer held no weather")
        except SourceError as error:
            self._failures += 1
            pause = min(FIRST_RETRY * 2 ** (self._failures - 1), MAX_RETRY)
            if isinstance(error, Busy):
                pause = max(pause, error.retry_after)
            self._retry_at = self._clock() + pause
            self.state = "error"
            self.detail = f"Weather: {error}; trying again in {max(1, round(pause / 60.0))} min"
            log.warning("weather failed: %s (next try in %d s)", error, pause)
            self._not_known(key, scope)
            return
        self._failures, self._retry_at = 0, 0.0
        self.state, self.detail = "live", ""
        self._shown, self._shown_view = key, self._view
        self._kept[key] = reading
        while len(self._kept) > READINGS_KEPT:
            self._kept.pop(next(iter(self._kept)))
        self._show(reading)

    def _not_known(self, key: tuple, scope: str) -> None:
        """No reading could be had for this view (yet). One of the same view,
        or of a view of the same place, stays on show (it is only a little
        old, or a little off); one of another place must go: better none than
        the wrong one."""
        if self._shown == key or (self._reading["temp_c"] is not None and self._still_there(scope)):
            return
        self._shown = key
        self._show({**UNKNOWN, "scope": scope})

    def _still_there(self, scope: str | None = None) -> bool:
        """Is the view as it is now still about the place the reading on show was made for?"""
        if self._shown_view is None or self._view is None:
            return False
        if scope is None:
            planned = plan(*self._view)
            scope = planned[0] if planned else None
        return scope == self._reading["scope"] and same_place(self._shown_view, self._view)

    def _within_budget(self, points: int, now: float) -> bool:
        while self._asked and self._asked[0][0] <= now - 86400.0:
            self._asked.popleft()
        return sum(count for _, count in self._asked) + points <= POINTS_PER_DAY

    async def _ask(self, points: list[tuple[float, float]]) -> list:
        """One request for all the points. Answers each point's "current" object."""
        if self._session is None:
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        self._last_request = time.monotonic()
        self._asked.append((self._clock(), len(points)))
        self.requests += 1
        query = urlencode({
            "latitude": ",".join(f"{lat:g}" for lat, _ in points),
            "longitude": ",".join(f"{lon:g}" for _, lon in points),
            "current": WANTED}, safe=",")
        payload = await get_bytes(self._session, f"{self._api}?{query}", (self._host,),
                                  headers={"Accept": "application/json"},
                                  max_bytes=MAX_ANSWER_BYTES, allow_http=self._host == "127.0.0.1",
                                  seconds=REQUEST_SECONDS, redirects=0)
        try:
            answer = json.loads(payload)
        except (ValueError, UnicodeError):
            raise SourceError("the answer is not readable") from None
        if isinstance(answer, dict):
            answer = [answer]                        # one point comes back as one object
        if not isinstance(answer, list):
            raise SourceError("the answer is not a list of points")
        return [entry.get("current") if isinstance(entry, dict) else None for entry in answer]


class MadeUpWeather(Weather):
    """--source fake: weather worked out from the place alone. Nothing is
    contacted; the same view always gives the same reading."""

    id, label = "fake-weather", "Test weather"
    credit = link = credit_detail = ""

    def __init__(self, clock=time.time):
        super().__init__(clock)
        self.settle_seconds, self.gap_seconds = 0.2, 0.0

    async def _ask(self, points):
        self.requests += 1
        return [{"temperature_2m": round(28.0 - abs(lat) * 0.45 + math.sin(math.radians(lon)) * 3, 1),
                 "wind_speed_10m": round(12.0 + 10.0 * math.cos(math.radians(lat * 3 + lon)), 1),
                 "wind_direction_10m": round(lon * 2 + lat) % 360,
                 "weather_code": (0, 1, 2, 3, 61, 3, 2, 71)[int(abs(lat) // 10) % 8]}
                for lat, lon in points]


class NoWeather(Weather):
    """--source none: the switch drives nothing, like every other switch then."""

    listed = False

    async def _look(self) -> None:
        return


def make_weather(choice: str) -> Weather:
    """The readout for the --source flag: live, fake or none."""
    return {"live": Weather, "fake": MadeUpWeather}.get(choice, NoWeather)()
