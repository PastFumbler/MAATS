"""Real planes from adsb.fi (https://adsb.fi), a free feed run by volunteers.

adsb.fi answers one question at a time: "which planes are within N nautical
miles of this point" (N is at most 250), and it allows one request a second.
So this source never has the whole world. It keeps up:

  - the area in view, covered with as few circles as possible. When the view
    is too wide for MAX_CIRCLES circles, only the middle of it is shown and
    the status line asks the user to zoom in;
  - the followed plane, with a small request of its own every few seconds;
  - military planes and planes in an emergency, world-wide, at any zoom
    (adsb.fi has one request for each of those lists).

Every request to adsb.fi goes through one queue that is paced well under the
allowed rate and backs off when the service fails or says "too many requests".

The details panel adds the route (from, to, airline) from adsbdb.com, looked up
once per callsign, kept in memory only, and simply left out when that fails.

adsb.fi has no "where has this plane been" request, so the trail of a plane is
what MAATS itself has seen since the plane came into the picture.

Terms of adsb.fi: personal, non-commercial use; the app must name adsb.fi and
link to it. Nothing it sends is saved to disk, except the positions of the
planes the user starred, kept on this PC while the app runs (never of a plane
hidden at its owner's request; docs/ARCHITECTURE.md, "Favourites (part 1)").

Layout of this file: settings, geometry and the circle cover, turning one
aircraft of the feed into an ITEM, the details rows, pacing, the source.
"""

import asyncio
import json
import math
import re
import time
from collections import deque
from dataclasses import dataclass
from typing import Awaitable, Callable

import aiohttp

from .. import PLAIN_USER_AGENT
from ..protocol import (I_AIRLINE, I_ALT, I_CLS, I_COUNTRY, I_COURSE, I_NAME, I_PLANE_KIND, I_PLANE_SHAPE,
                        I_SPEED, I_TS, I_TYPE_CODE, KIND_PLANE, PLANE_CLASSES)
from ..search import normalise
from ..world import World
from . import planefacts
from .base import Source

# ---------------------------------------------------------------- settings

API = "https://opendata.adsb.fi/api"
ROUTE_API = "https://api.adsbdb.com/v0/callsign"
USER_AGENT = PLAIN_USER_AGENT
HTTP_TIMEOUT_SECONDS = 15.0

# adsb.fi allows 1 request a second, counted per internet address: a second
# copy of MAATS (or any other adsb.fi tool) on the same connection shares that
# allowance, and the two will now and then be told to wait. We never start two
# requests closer together than this, whatever they are for.
MIN_INTERVAL_SECONDS = 1.2

MAX_RADIUS_NM = 250         # the widest circle adsb.fi answers
COVER_RADIUS_NM = 245.0     # what we count on a 250 nm circle to cover
MIN_RADIUS_NM = 30
SINGLE_MARGIN = 1.2         # one circle reaches this much past the view, so a small pan needs no new request
# A circle whose middle is within this share of its radius of one we already
# keep up is that circle, moved a little: it is not asked afresh.
SAME_CIRCLE_SHARE = 0.1

# The request budget for one sweep of the view. 15 circles cover about one
# 1080p screen between zoom 5 and 6 (France and its neighbours; all of Europe
# would take 26) and take 30 seconds to go round (see SECONDS_PER_CIRCLE),
# inside the 60 seconds the window carries a plane forward. A wider view gets
# a flower of circles (one in the middle, six around it) and a "zoom in" hint.
MAX_CIRCLES = 15

VIEW_SETTLE_SECONDS = 0.3   # wait this long after the view moved before replanning
VIEW_REFRESH_SECONDS = 5.0  # ask again for a circle no sooner than this
IDLE_REFRESH_SECONDS = 10.0  # ... or this, once the view has been still for a while
IDLE_AFTER_SECONDS = 120.0
# A view of many circles is swept more slowly, so that keeping it up never
# takes more than one request every SECONDS_PER_CIRCLE: a wide view left open
# all day would otherwise sit just under adsb.fi's limit the whole time. The
# slowest sweep (MAX_CIRCLES of them) is still well inside KEEP_SECONDS.
SECONDS_PER_CIRCLE = 2.0

FOLLOW_SECONDS = 4.0        # the followed plane is never older than about this
FOLLOW_LOST_SECONDS = 30.0  # how often to look for a followed plane the feed has lost
MILITARY_SECONDS = 45.0     # the world-wide military list
EMERGENCY_SECONDS = 60.0    # each of the three world-wide emergency lists
EMERGENCY_SQUAWKS = ("7700", "7600", "7500")  # general emergency, radio failure, hijack
LISTS_START_SECONDS = 2.0   # the first world list is asked this long after switching on

# A plane is dropped when no answer has listed it for this long. Planes the
# user panned away from, planes that landed or flew out of range, and all
# planes during an outage go the same way: nothing is left standing.
KEEP_SECONDS = 60.0             # listed by a circle or as the followed plane
FOUND_KEEP_SECONDS = 120.0      # found by the search's remote lookup, wherever it is
KEEP_LIST_FACTOR = 2.5          # world lists: this many times their own period
MAX_POSITION_AGE_SECONDS = 60.0  # an older position is not worth showing

# Backing off: the first pause after a failure, doubling up to the longest.
# Refusals (HTTP 4xx, 429) start higher because adsb.fi counts them towards a block.
BACKOFF_FIRST_SECONDS = 5.0
BACKOFF_REFUSED_SECONDS = 30.0
BACKOFF_LONGEST_SECONDS = 300.0

ROUTE_INTERVAL_SECONDS = 2.0     # adsbdb states no limit; this is a polite guess
ROUTE_BACKOFF_SECONDS = 60.0
ROUTE_WAIT_SECONDS = 1.0         # how long the details panel waits for a route the first time
ROUTE_UNKNOWN_SECONDS = 1800.0   # ask again about a callsign with no route after this
ROUTE_CACHE_SIZE = 500
# The search's remote lookup (engine/search.py): adsb.fi's own request for one
# aircraft, by each of the three. Not asked at all while the line is paused
# for longer than the search would wait.
LOOKUP_PATHS = {"callsign": "v2/callsign", "registration": "v2/registration", "hex": "v2/hex"}
LOOKUP_PAUSE_LIMIT_SECONDS = 10.0
_LOOKUP_VALUE = re.compile(r"[A-Za-z0-9-]{1,10}")
# Only airline-style callsigns (three letters, then the flight number) have routes.
_AIRLINE_CALLSIGN = re.compile(r"^[A-Z]{3}[0-9][0-9A-Z]{0,4}$")

# A view too wide to cover shows the planes of one area about 1,300 km across.
# Which area, in the order tried: round the plane being followed; round the
# place last looked at closely, while that is still in view (zooming out from
# Europe keeps Europe's planes); round the middle of the screen.
_HINT_END = ", and military planes world-wide. Zoom in to see every plane."
FOLLOW_HINT = "Only planes around the one you follow" + _HINT_END
LOOKED_HINT = "Only planes around where you last zoomed in" + _HINT_END
ZOOM_IN_HINT = "Only planes near the middle of the map" + _HINT_END

# Every answer says what its own clock showed ("now"), and the ages in it are
# counted from that moment, not from when the answer reached us. The service
# hands out a picture up to about two seconds old, so the two differ, and by a
# different amount every time. We learn how far our clock is from theirs as the
# smallest difference seen lately (the freshest answer, least time on the way).
CLOCK_READINGS = 40

# ---------------------------------------------------- geometry and the cover

EARTH_RADIUS_NM = 3440.065
Point = tuple[float, float]  # lat, lon in degrees


def distance_nm(a: Point, b: Point) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * EARTH_RADIUS_NM * math.asin(math.sqrt(min(1.0, h)))


def move(start: Point, bearing_deg: float, nm: float) -> Point:
    """The point `nm` nautical miles from `start` along a bearing."""
    lat1, lon1, course = math.radians(start[0]), math.radians(start[1]), math.radians(bearing_deg)
    d = nm / EARTH_RADIUS_NM
    sin_lat2 = math.sin(lat1) * math.cos(d) + math.cos(lat1) * math.sin(d) * math.cos(course)
    lat2 = math.asin(max(-1.0, min(1.0, sin_lat2)))
    lon2 = lon1 + math.atan2(math.sin(course) * math.sin(d) * math.cos(lat1),
                             math.cos(d) - math.sin(lat1) * math.sin(lat2))
    return math.degrees(lat2), wrap_lon(math.degrees(lon2))


def wrap_lon(lon: float) -> float:
    """Any longitude brought into -180 (included) to 180 (not included)."""
    return (lon + 180.0) % 360.0 - 180.0


@dataclass
class Circle:
    """One question for adsb.fi: the planes within `radius` nm of a point."""
    lat: float
    lon: float
    radius: int
    asked_at: float | None = None      # when we last asked, answered or not
    answered_at: float | None = None   # when it last answered

    @property
    def centre(self) -> Point:
        return self.lat, self.lon


def _circle(lat: float, lon: float, radius: float) -> Circle:
    radius = max(MIN_RADIUS_NM, min(MAX_RADIUS_NM, math.ceil(radius)))
    return Circle(round(max(-90.0, min(90.0, lat)), 3), round(wrap_lon(lon), 3), radius)


def _half_width(mid: float, low: float, high: float) -> float:
    """How many degrees of longitude to each side a circle centred at latitude
    `mid` covers over the whole band of latitudes `low` to `high` (0 to 180).

    The far corners of such a patch are its farthest points, so the patch is
    covered when the corners are. Found by halving, as there is no neat formula.
    """
    def covered(half: float) -> bool:
        return (distance_nm((mid, 0.0), (low, half)) <= COVER_RADIUS_NM
                and distance_nm((mid, 0.0), (high, half)) <= COVER_RADIUS_NM)
    if not covered(0.0):
        return 0.0
    if covered(180.0):  # close to a pole one circle goes all the way round
        return 180.0
    inside, outside = 0.0, 180.0
    for _ in range(30):
        half = (inside + outside) / 2
        if covered(half):
            inside = half
        else:
            outside = half
    return inside


def _grid(south: float, west: float, height: float, width: float, bands: int) -> list[Circle] | None:
    """Cover the box with `bands` rows of circles; None if the rows are too tall."""
    circles = []
    step_lat = height / bands
    for row in range(bands):
        low = south + row * step_lat
        high, mid = low + step_lat, low + step_lat / 2
        half = _half_width(mid, low, high)
        if half <= 0.0:
            return None
        columns = max(1, math.ceil(width / (2 * half) - 1e-9))
        step_lon = width / columns
        for column in range(columns):
            lon = west + (column + 0.5) * step_lon
            reach = max(distance_nm((mid, 0.0), (low, step_lon / 2)),
                        distance_nm((mid, 0.0), (high, step_lon / 2)))
            circles.append(_circle(mid, lon, reach + 3))
    return circles


def cover(bbox: tuple[float, float, float, float],
          middle: Point | None = None) -> tuple[list[Circle], bool]:
    """The circles to ask for a view (west, south, east, north), nearest the
    middle first, and whether they cover all of it.

    West greater than east means the view crosses the 180 degree line.
    A view too wide for MAX_CIRCLES gets a small flower of circles instead,
    and False. The flower is put round `middle`, the point (lat, lon) in the
    middle of the user's screen: once the view shows the whole world its box
    no longer says where that is.
    """
    west, south, east, north = (float(v) for v in bbox)
    south, north = sorted((max(-90.0, min(90.0, south)), max(-90.0, min(90.0, north))))
    if east - west >= 360.0:
        west, width = -180.0, 360.0
    else:
        west, east = wrap_lon(west), wrap_lon(east)
        width = east - west if east >= west else east + 360.0 - west
    height = north - south
    centre = ((south + north) / 2, wrap_lon(west + width / 2))

    # One circle, when the corners of the view are close enough to its middle.
    if width < 180.0:
        reach = max(distance_nm(centre, (south, west)), distance_nm(centre, (north, west)))
        if reach <= COVER_RADIUS_NM:
            return [_circle(*centre, reach * SINGLE_MARGIN)], True

    # Rows of circles: try a few row counts and keep the cheapest.
    best: list[Circle] | None = None
    fewest_rows = max(1, math.ceil(height * 60.0 / (2 * COVER_RADIUS_NM)))
    for bands in range(fewest_rows, fewest_rows + 4):
        circles = _grid(south, west, height, width, bands)
        if circles is not None and (best is None or len(circles) < len(best)):
            best = circles
    if best is not None and len(best) <= MAX_CIRCLES:
        best.sort(key=lambda c: distance_nm(centre, c.centre))
        return best, True

    # Too wide: the middle circle and six around it, overlapping so no gap is left.
    if middle is not None:
        centre = (max(-90.0, min(90.0, float(middle[0]))), wrap_lon(float(middle[1])))
    flower = [_circle(*centre, MAX_RADIUS_NM)]
    for petal in range(6):
        flower.append(_circle(*move(centre, petal * 60.0, COVER_RADIUS_NM * math.sqrt(3)),
                              MAX_RADIUS_NM))
    return flower, False


def _in_view(bbox, point: Point) -> bool:
    """Is a point (lat, lon) inside a view (west, south, east, north)?"""
    west, south, east, north = (float(v) for v in bbox)
    if not min(south, north) <= point[0] <= max(south, north):
        return False
    if east - west >= 360.0:
        return True
    west, east, lon = wrap_lon(west), wrap_lon(east), wrap_lon(point[1])
    return west <= lon <= east if west <= east else lon >= west or lon <= east


# ------------------------------------------- one aircraft of the feed -> ITEM

# The small table of aircraft types: code -> (class code, wingspan in metres or
# None), read by planefacts.py. The table is a nicety: without it classes come
# from the feed alone.
PLANE_TYPES = planefacts.TYPES

# The feed's size category, for planes whose type is not in the table.
_CLASS_BY_CATEGORY = {"A1": 2, "A3": 1, "A4": 1, "A5": 1, "A7": 3, "B1": 2, "B4": 2}
# What only an airliner-sized plane sends about itself (over 34 tonnes).
_LARGE_CATEGORIES = planefacts.LARGE_CATEGORIES
# Not aircraft at all: airport vehicles and fixed obstacles that carry a transponder.
_NOT_AIRCRAFT = {"C1", "C2", "C3", "C4", "C5"}
_NOT_AIRCRAFT_TYPES = {"TWR", "GND"}  # the feed's own type codes for towers and ground vehicles

MILITARY_FLAG = 1  # bit of "dbFlags"; the others: 2 interesting, 4 privacy address, 8 blocked on request
PRIVACY_FLAGS = 4 | 8   # hidden at the owner's request: never listed on a card


def _number(raw: dict, key: str) -> float | None:
    """A field that should be a number: None if it is missing, text or not finite."""
    value = raw.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return value


def _text(raw: dict, key: str) -> str:
    value = raw.get(key)
    return value.strip() if isinstance(value, str) else ""


_CALLSIGN = re.compile(r"[A-Z0-9][A-Z0-9-]{1,7}")


def callsign(raw: dict) -> str:
    """The callsign, or "" when the plane sends none or sends rubbish (planes
    whose crew has not entered one yet were seen live sending "@@@@@@@@")."""
    text = _text(raw, "flight").upper()
    return text if _CALLSIGN.fullmatch(text) else ""


def _flags(raw: dict) -> int:
    value = raw.get("dbFlags")
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def classify(raw: dict, military: bool = False) -> tuple[int, float | None]:
    """(class code, wingspan or None) of one aircraft of the feed."""
    known = PLANE_TYPES.get(_text(raw, "t").upper())
    span = known[1] if known else None
    if military or _flags(raw) & MILITARY_FLAG:
        return 4, span
    category = _text(raw, "category").upper()
    if known and known[0] in (2, 3) and category in _LARGE_CATEGORIES:
        # The type comes from a register kept by address, and registers are
        # sometimes wrong: a "light aircraft" that itself says it weighs over
        # 34 tonnes is believed about its size, and its wingspan is not known.
        return _CLASS_BY_CATEGORY[category], None
    if known:
        return known[0], span
    return _CLASS_BY_CATEGORY.get(category, 0), None


def plane_id(raw: dict) -> str | None:
    """"p:<hex>" for one aircraft of the feed. Addresses that are not real ICAO
    ones come with a "~" in front; that is kept, so they cannot clash."""
    address = _text(raw, "hex").lower()
    if not address or not re.fullmatch(r"~?[0-9a-f]{6}", address):
        return None
    return "p:" + address


def position_age(raw: dict) -> float:
    """How many seconds old the feed says the position is."""
    age = _number(raw, "seen_pos")
    if age is None:
        age = _number(raw, "seen")
    return max(0.0, age) if age is not None else 0.0


def to_item(raw: dict, now: float, military: bool = False) -> list | None:
    """One aircraft of the feed as an ITEM, or None when it cannot be drawn
    (no position, a broken record, or not an aircraft)."""
    if not isinstance(raw, dict):
        return None
    object_id = plane_id(raw)
    lat, lon = _number(raw, "lat"), _number(raw, "lon")
    if object_id is None or lat is None or lon is None or not -90 <= lat <= 90 or not -180 <= lon <= 180:
        return None
    if (_text(raw, "category").upper() in _NOT_AIRCRAFT
            or _text(raw, "t").upper() in _NOT_AIRCRAFT_TYPES):
        return None

    # Speed over the ground. A plane that does not send it but does send its
    # speed through the air is drawn with that (the two differ by the wind). One
    # that sends neither gets no course either: it is then not carried forward
    # at all, rather than shown as a plane that is known to stand still.
    speed = _number(raw, "gs")
    if speed is None:
        speed = _number(raw, "tas")
    course = _number(raw, "track")
    if course is None:
        course = _number(raw, "calc_track")
    if speed is None and raw.get("alt_baro") != "ground":
        course = None
    heading = _number(raw, "true_heading")

    # Altitude: the pressure one is what controllers and other trackers quote.
    # On the ground the feed says the word "ground" instead of a number.
    if raw.get("alt_baro") == "ground":
        altitude = 0
    else:
        altitude = _number(raw, "alt_baro")
        if altitude is None:
            altitude = _number(raw, "alt_geom")

    cls, span = classify(raw, military)
    flight = callsign(raw)
    name = flight or _text(raw, "r") or None
    return [
        object_id, KIND_PLANE, round(float(lat), 5), round(float(lon), 5),
        round(max(0.0, speed), 1) if speed is not None else 0.0,
        None if course is None else round(course % 360.0, 1),
        round(now - position_age(raw), 2),
        None if heading is None else round(heading % 360.0, 1),
        cls, name, span, altitude,
        *plane_facts(raw, cls, flight),
    ]


def plane_facts(raw: dict, cls: int, flight: str) -> tuple:
    """Positions 12 to 16 of a plane's ITEM (docs/ARCHITECTURE.md, "Plane
    filters", "The facts", and "Plane shapes"): the airline its callsign names,
    its type code, the country of its radio address, its kind and its shape;
    each None when not known. Only what the feed shows: an address that is not
    a real ICAO one ("~") gives no country, and nothing about a plane is looked
    up anywhere."""
    airline = planefacts.airline_of(flight)
    code = planefacts.type_code_of(_text(raw, "t"))
    category = _text(raw, "category").upper()
    return (airline, code, planefacts.country_of(_text(raw, "hex")),
            planefacts.kind_of(cls, category, airline, code),
            planefacts.shape_of(code, category, cls))


# --------------------------------------------------------- the details rows

_POSITION_SOURCES = {
    "adsb_icao": "ADS-B (sent by the plane itself)",
    "adsb_icao_nt": "ADS-B (from a device that is not a transponder)",
    "adsb_other": "ADS-B (anonymous address)",
    "adsr_icao": "ADS-R (relayed by a ground station)",
    "adsr_other": "ADS-R (relayed by a ground station)",
    "adsc": "ADS-C (by satellite)",
    "mlat": "MLAT (worked out from several receivers)",
    "tisb_icao": "TIS-B (relayed from radar)",
    "tisb_other": "TIS-B (relayed from radar)",
    "tisb_trackfile": "TIS-B (relayed from radar)",
    "mode_s": "Mode S (no position of its own)",
    "other": "Other",
}
_CATEGORIES = {
    "A0": "No information", "A1": "Light (under 7 t)", "A2": "Small (7 to 34 t)",
    "A3": "Large (34 to 136 t)", "A4": "Large, strong wake", "A5": "Heavy (over 136 t)",
    "A6": "High performance", "A7": "Helicopter", "B0": "No information", "B1": "Glider",
    "B2": "Balloon or airship", "B3": "Parachutist", "B4": "Ultralight or hang-glider",
    "B6": "Unmanned aircraft", "B7": "Space vehicle",
}
_EMERGENCIES = {
    "general": "General emergency", "lifeguard": "Medical emergency", "minfuel": "Low on fuel",
    "nordo": "Radio failure", "unlawful": "Unlawful interference", "downed": "Downed aircraft",
    "reserved": "Emergency (unspecified)",
}
_SQUAWKS = {"7500": "hijack", "7600": "radio failure", "7700": "emergency"}
_NAV_MODES = {"autopilot": "autopilot", "vnav": "vertical navigation", "althold": "altitude hold",
              "approach": "approach", "lnav": "lateral navigation", "tcas": "collision avoidance"}


def _degrees(value: float | None) -> str | None:
    return None if value is None else f"{round(value) % 360:03d}°"


def _feet(value: float | None) -> str | None:
    return None if value is None else f"{value:,.0f} ft"


def _knots(value: float | None) -> str | None:
    return None if value is None else f"{value:.0f} kn"


def _rate(value: float | None) -> str | None:
    if value is None:
        return None
    return "level" if abs(value) < 100 else f"{value:+,.0f} ft/min"


def _seconds(value: float | None) -> str | None:
    if value is None:
        return None
    return "just now" if value < 1 else f"{value:.0f} s ago"


def _airport(place) -> str | None:
    """One end of a route as "Name (IATA), Country"."""
    if not isinstance(place, dict):
        return None
    name, code = _text(place, "name"), _text(place, "iata_code") or _text(place, "icao_code")
    if not name and not code:
        return None
    text = f"{name} ({code})" if name and code else name or code
    town, country = _text(place, "municipality"), _text(place, "country_name")
    if town and town.lower() not in name.lower():
        text += f", {town}"
    return text + (f", {country}" if country else "")


def _route_end(place) -> dict | None:
    """One end of an adsbdb route as the cards read it (Source.route_of), or None."""
    if not isinstance(place, dict):
        return None
    iata, icao = _text(place, "iata_code").upper(), _text(place, "icao_code").upper()
    lat, lon = _number(place, "latitude"), _number(place, "longitude")
    end = {"iata": iata if re.fullmatch(r"[A-Z0-9]{3}", iata) else None,
           "icao": icao if re.fullmatch(r"[A-Z0-9]{4}", icao) else None,
           "name": _text(place, "name")[:80] or None, "town": _text(place, "municipality")[:80] or None,
           "country": _text(place, "country_name")[:60] or None,
           "lat": lat if lat is not None and -90 <= lat <= 90 else None,
           "lon": lon if lon is not None and -180 <= lon <= 180 else None}
    return end if end["iata"] or end["icao"] or end["name"] else None


def rows(raw: dict, route: dict | None = None, military: bool = False) -> list[tuple[str, str]]:
    """Everything the feed says about one aircraft, ready to show. Rows whose
    value the feed did not send are left out."""
    cls, span = classify(raw, military)
    out: list[tuple[str, str]] = []

    def add(label: str, value: str | None) -> None:
        if value:
            out.append((label, value))

    add("Callsign", callsign(raw))
    add("Registration", _text(raw, "r"))
    code, model = _text(raw, "t"), _text(raw, "desc")
    add("Type", f"{model} ({code})" if model and code else model or code)
    add("Class", PLANE_CLASSES[cls])
    add("Operator", _text(raw, "ownOp"))
    add("Built", _text(raw, "year"))

    if route:
        airline = route.get("airline")
        if isinstance(airline, dict):
            add("Airline", _text(airline, "name"))
        add("Origin", _airport(route.get("origin")))
        add("Destination", _airport(route.get("destination")))
        add("Route from", "adsbdb.com, by callsign (may be out of date)")

    squawk = _text(raw, "squawk")
    add("Squawk", f"{squawk} ({_SQUAWKS[squawk]})" if squawk in _SQUAWKS else squawk)
    emergency = _text(raw, "emergency").lower()
    if emergency and emergency != "none":
        add("Emergency", _EMERGENCIES.get(emergency, emergency))

    on_ground = raw.get("alt_baro") == "ground"
    add("Altitude", "On the ground" if on_ground else _feet(_number(raw, "alt_baro")))
    add("Altitude (GPS)", _feet(_number(raw, "alt_geom")))
    vertical = _number(raw, "baro_rate")
    add("Vertical rate", _rate(vertical if vertical is not None else _number(raw, "geom_rate")))
    add("Ground speed", _knots(_number(raw, "gs")))
    add("Indicated airspeed", _knots(_number(raw, "ias")))
    add("True airspeed", _knots(_number(raw, "tas")))
    mach = _number(raw, "mach")
    add("Mach", None if mach is None else f"{mach:.2f}")
    track = _number(raw, "track")
    add("Track", _degrees(track if track is not None else _number(raw, "calc_track")))
    add("Heading", _degrees(_number(raw, "true_heading")))
    add("Heading (magnetic)", _degrees(_number(raw, "mag_heading")))

    selected = _number(raw, "nav_altitude_mcp")
    add("Selected altitude", _feet(selected if selected is not None else _number(raw, "nav_altitude_fms")))
    add("Selected heading", _degrees(_number(raw, "nav_heading")))
    pressure = _number(raw, "nav_qnh")
    add("Pressure setting", None if pressure is None else f"{pressure:.0f} hPa")
    modes = raw.get("nav_modes")
    if isinstance(modes, list):
        add("Autopilot modes", ", ".join(_NAV_MODES.get(m, m) for m in modes if isinstance(m, str)))

    wind_from, wind_speed = _number(raw, "wd"), _number(raw, "ws")
    if wind_from is not None and wind_speed is not None:
        add("Wind at the plane", f"{_degrees(wind_from)} at {wind_speed:.0f} kn")
    outside = _number(raw, "oat")
    add("Outside temperature", None if outside is None else f"{outside:.0f} °C")

    category = _text(raw, "category").upper()
    add("Size category", f"{_CATEGORIES[category]} ({category})" if category in _CATEGORIES else category)
    flags = _flags(raw)
    notes = [text for bit, text in ((1, "military"), (2, "of special interest"),
                                    (4, "privacy address"), (8, "blocked on request")) if flags & bit]
    add("Flags", ", ".join(notes))
    source = _text(raw, "type")
    add("Position from", _POSITION_SOURCES.get(source, source))
    signal = _number(raw, "rssi")
    add("Signal", None if signal is None else f"{signal:.1f} dBFS")
    add("Position age", _seconds(_number(raw, "seen_pos")))
    add("Last message", _seconds(_number(raw, "seen")))
    add("ICAO address", _text(raw, "hex").upper())
    add("Wingspan", None if span is None else f"{span} m")
    return out


# ------------------------------------------------------------------ pacing

Fetch = Callable[[str], Awaitable[tuple[int, dict, str]]]  # url -> (status, headers, body)


class Line:
    """The one queue to a service: requests leave one at a time, never closer
    together than `interval`, and after a failure not until a growing pause is over."""

    def __init__(self, interval: float, first_pause: float, refused_pause: float, longest_pause: float):
        self.interval = interval
        self.first_pause = first_pause
        self.refused_pause = refused_pause
        self.longest_pause = longest_pause
        self.ready_at = 0.0     # no request may start before this (time.monotonic)
        self.failures = 0       # in a row
        self.problem = ""       # what went wrong last, in a few words
        self._lock = asyncio.Lock()

    def wait(self) -> float:
        """Seconds until the next request may start."""
        return max(0.0, self.ready_at - time.monotonic())

    async def ask(self, fetch: Fetch, url: str, missing_is_fine: bool = False) -> dict | None:
        """The JSON object at `url`, or None when the service failed (the line
        then pauses itself). With `missing_is_fine`, a 404 is an answer: {}."""
        async with self._lock:
            while (pause := self.wait()) > 0:   # "while": a sleep can end a few milliseconds early
                await asyncio.sleep(pause)
            # Counted from the start of the request, and set before it, so that
            # even a request that is cancelled half-way keeps the pace.
            self.ready_at = time.monotonic() + self.interval
            refused, retry_after = False, 0.0
            try:
                status, headers, body = await fetch(url)
            except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as error:
                self.problem = "no answer" if isinstance(error, asyncio.TimeoutError) else "no connection"
            else:
                if status == 200 or (status == 404 and missing_is_fine):
                    try:
                        data = json.loads(body) if status == 200 else {}
                    except ValueError:
                        data = None
                    if isinstance(data, dict):
                        self.failures, self.problem = 0, ""
                        return data
                    self.problem = "an answer that makes no sense"
                else:
                    refused = 400 <= status < 500
                    self.problem = "too many requests" if status == 429 else f"error {status}"
                    retry_after = _retry_after(headers)
            self.failures += 1
            first = self.refused_pause if refused else self.first_pause
            pause = min(self.longest_pause, first * 2 ** (self.failures - 1))
            pause = max(pause, min(retry_after, 3 * self.longest_pause), self.interval)
            self.ready_at = time.monotonic() + pause
            return None


def _retry_after(headers) -> float:
    """The "Retry-After" header as seconds, 0 if absent or not a plain number."""
    try:
        for key, value in dict(headers).items():
            if str(key).lower() == "retry-after":
                return max(0.0, float(value))
    except (TypeError, ValueError):
        pass
    return 0.0


# ------------------------------------------------------------- the source

@dataclass
class Plane:
    """What we hold about one plane the feed has listed."""
    raw: dict            # its record exactly as the feed sent it, for the details panel
    lat: float
    lon: float
    ts: float
    listed_at: float     # when an answer last listed it (time.monotonic)
    keep_until: float    # dropped when no answer has listed it by then
    military: bool = False
    sent: list | None = None   # the ITEM last handed to the world


class AdsbFi(Source):
    id = "adsbfi"
    label = "adsb.fi"
    kind = "planes"
    credit = "adsb.fi"
    link = "https://adsb.fi"
    credit_detail = ("Plane positions: adsb.fi, a network of volunteer receivers. "
                     "Routes by callsign: adsbdb.com")

    def __init__(self, world: World, fetch: Fetch | None = None):
        super().__init__(world)
        self._fetch_given = fetch      # tests pass a stand-in for the internet here
        self._fetch: Fetch | None = None
        self._session: aiohttp.ClientSession | None = None
        self._wake = asyncio.Event()
        self._line = self._new_line()
        self._route_line = self._new_route_line()
        # Routes by callsign: (the route or None, when it was learnt). Memory only.
        self._routes: dict[str, tuple[dict | None, float]] = {}
        self._lookups: dict[str, asyncio.Task] = {}
        self._reset()

    @staticmethod
    def _new_line() -> Line:
        return Line(MIN_INTERVAL_SECONDS, BACKOFF_FIRST_SECONDS, BACKOFF_REFUSED_SECONDS,
                    BACKOFF_LONGEST_SECONDS)

    @staticmethod
    def _new_route_line() -> Line:
        return Line(ROUTE_INTERVAL_SECONDS, ROUTE_BACKOFF_SECONDS, ROUTE_BACKOFF_SECONDS,
                    10 * ROUTE_BACKOFF_SECONDS)

    def _reset(self) -> None:
        self._planes: dict[str, Plane] = {}
        self._circles: list[Circle] = []
        self._complete = True              # do the circles cover the whole view?
        self._hint_text = ""               # what to tell the user when they do not
        self._looked_at: Point | None = None   # the middle of the last view that was covered
        self._view_moved_at: float | None = None   # set while a view change waits to be planned
        self._view_touched_at = time.monotonic()
        self._list_due: dict[str, float] = {}      # world list -> when to ask next
        self._hex_asked_at = float("-inf")
        self._hex_misses = 0
        self._clock_gaps: deque[float] = deque(maxlen=CLOCK_READINGS)   # our clock minus theirs

    # ---- what the engine tells us

    def set_view(self, bbox: tuple[float, float, float, float], zoom: float,
                 centre: tuple[float, float] | None = None) -> None:
        super().set_view(bbox, zoom, centre)
        now = time.monotonic()
        self._view_moved_at = self._view_touched_at = now
        self._wake.set()

    def set_follow(self, object_id: str | None) -> None:
        if object_id != self.followed:
            self._hex_asked_at, self._hex_misses = float("-inf"), 0
        super().set_follow(object_id)
        self._wake.set()

    # ---- the feed

    async def run(self) -> None:
        self._reset()
        self._fetch = self._fetch_given or self._http_fetch
        now = time.monotonic()
        # The view the engine handed over before starting is planned at once.
        self._view_moved_at = now - VIEW_SETTLE_SECONDS if self.view else None
        # The world lists start a little apart, after the first look at the view.
        self._list_due = {"mil": now + LISTS_START_SECONDS}
        for n, squawk in enumerate(EMERGENCY_SQUAWKS):
            self._list_due[squawk] = (now + 2 * LISTS_START_SECONDS
                                      + n * EMERGENCY_SECONDS / len(EMERGENCY_SQUAWKS))
        try:
            while True:
                self._wake.clear()
                now = time.monotonic()
                settle_in = self._plan_view(now)
                self._drop_unheard(now)
                job, due_at = self._next_job(now)
                wait = max(self._line.wait(), due_at - now)
                if job is None or wait > 0:
                    await self._nap(min(wait, settle_in, 1.0))
                    continue
                await self._do(job)
        finally:
            for task in self._lookups.values():
                task.cancel()
            self._lookups.clear()
            session, self._session, self._fetch = self._session, None, None
            if session is not None:
                await session.close()
            self._planes.clear()
            self._circles.clear()

    async def _nap(self, seconds: float) -> None:
        """Sleep, but wake at once when the view or the followed plane changes."""
        try:
            await asyncio.wait_for(self._wake.wait(), max(0.01, seconds))
        except asyncio.TimeoutError:
            pass

    def _plan_view(self, now: float) -> float:
        """Work out the circles for a view that has settled. Returns how many
        seconds until a view change still waiting should be looked at."""
        if self._view_moved_at is None:
            return math.inf
        settle_in = self._view_moved_at + VIEW_SETTLE_SECONDS - now
        if settle_in > 0:
            return settle_in
        self._view_moved_at = None
        middle, hint = self._middle()
        circles, self._complete = cover(self.view[0], middle)
        self._hint_text = "" if self._complete else hint
        if self._complete:
            self._looked_at = self.centre or circles[0].centre
        # A view one circle covers is drawn with a margin (SINGLE_MARGIN). When
        # the circle we already keep up still covers the new view, and is not
        # much larger than needed, it is simply kept: a small pan or a small
        # zoom then changes nothing and costs no request.
        if self._complete and len(circles) == 1:
            needed = circles[0].radius / SINGLE_MARGIN
            for old in self._circles:
                reaches = distance_nm(circles[0].centre, old.centre) + needed <= old.radius
                if reaches and old.radius <= 2 * circles[0].radius:
                    circles = [old]
                    break
        # A new circle lying wholly inside one that answered a moment ago has
        # nothing new to learn: it takes over that circle's times, so a small
        # pan or a zoom in costs no request.
        for circle in circles:
            for old in self._circles:
                inside = distance_nm(circle.centre, old.centre) + circle.radius <= old.radius
                if inside and old.answered_at is not None and (
                        circle.answered_at is None or old.answered_at > circle.answered_at):
                    circle.asked_at = circle.answered_at = old.answered_at
        # A view that drifts (the camera following a plane sends a new view
        # twice a second) gives circles that are the old ones moved a few
        # hundred metres. They carry on where the old ones were: without this
        # every drift would make them all "never asked", the first of them
        # would be asked again and again as fast as the line allows, and the
        # others never.
        for circle in circles:
            if circle.asked_at is not None:
                continue
            for old in self._circles:
                same = (old.asked_at is not None and old.radius >= 0.9 * circle.radius
                        and distance_nm(circle.centre, old.centre) <= SAME_CIRCLE_SHARE * circle.radius)
                if same:
                    circle.asked_at, circle.answered_at = old.asked_at, old.answered_at
                    break
        self._circles = circles
        if self.state == "live":
            self.detail = self._hint()
        return math.inf

    def _hint(self) -> str:
        return self._hint_text

    def _middle(self) -> tuple[Point | None, str]:
        """Where the circles go when the view is too wide to cover, and the
        line that tells the user so."""
        followed = self._planes.get(self.followed or "")
        if followed is not None:
            return (followed.lat, followed.lon), FOLLOW_HINT
        if self._looked_at is not None and _in_view(self.view[0], self._looked_at):
            return self._looked_at, LOOKED_HINT
        return self.centre, ZOOM_IN_HINT

    def _followed_hex(self) -> str | None:
        """The address of the followed plane, if it is one adsb.fi can be asked about."""
        followed = self.followed
        if isinstance(followed, str) and re.fullmatch(r"p:[0-9a-f]{6}", followed):
            return followed[2:]
        return None

    def _next_job(self, now: float) -> tuple[tuple | None, float]:
        """The request to make next and when it is due. Of those already due:
        the followed plane first, then circles never asked (a pan fills in
        fast), then the world lists, then the circle asked longest ago."""
        jobs: list[tuple[int, float, tuple]] = []
        address = self._followed_hex()
        if address:
            plane = self._planes.get("p:" + address)
            lost = plane is None and self._hex_misses >= 3
            last = max(self._hex_asked_at, plane.listed_at if plane else float("-inf"))
            jobs.append((0, last + (FOLLOW_LOST_SECONDS if lost else FOLLOW_SECONDS), ("hex", address)))
        still = now - self._view_touched_at > IDLE_AFTER_SECONDS and not address
        refresh = IDLE_REFRESH_SECONDS if still else VIEW_REFRESH_SECONDS
        refresh = max(refresh, SECONDS_PER_CIRCLE * len(self._circles))
        for circle in self._circles:
            if circle.asked_at is None:
                jobs.append((1, float("-inf"), ("circle", circle)))
            else:
                jobs.append((3, circle.asked_at + refresh, ("circle", circle)))
        for name, due_at in self._list_due.items():
            jobs.append((2, due_at, ("list", name)))

        due = [job for job in jobs if job[1] <= now]
        if due:
            best = min(due, key=lambda job: (job[0], job[1]))
            return best[2], best[1]
        if jobs:
            return None, min(job[1] for job in jobs)
        return None, math.inf

    async def _do(self, job: tuple) -> None:
        """Make one request and take in its answer."""
        what, target = job
        now = time.monotonic()
        military = False
        if what == "circle":
            target.asked_at = now
            url = f"{API}/v3/lat/{target.lat}/lon/{target.lon}/dist/{target.radius}"
            keep = KEEP_SECONDS
        elif what == "hex":
            self._hex_asked_at = now
            url = f"{API}/v2/hex/{target}"
            keep = KEEP_SECONDS
        elif target == "mil":
            self._list_due[target] = now + MILITARY_SECONDS
            url, military = f"{API}/v2/mil", True
            keep = KEEP_LIST_FACTOR * MILITARY_SECONDS
        else:
            self._list_due[target] = now + EMERGENCY_SECONDS
            url = f"{API}/v2/sqk/{target}"
            keep = KEEP_LIST_FACTOR * EMERGENCY_SECONDS

        data = await self._line.ask(self._fetch, url)
        if data is None:
            # One stumble is not worth alarming the user; two in a row is.
            if self._line.failures >= 2 or self.state != "live":
                self.state = "error"
                self.detail = (f"adsb.fi: {self._line.problem}, "
                               f"trying again in {max(1, round(self._line.wait()))} s")
            return
        aircraft = data.get("ac")
        if not isinstance(aircraft, list):
            aircraft = data.get("aircraft")
        if not isinstance(aircraft, list):
            aircraft = []
        listed = self._take(aircraft, keep, military, self._answer_time(data))
        if what == "circle":
            target.answered_at = time.monotonic()
        elif what == "hex":
            self._hex_misses = 0 if "p:" + target in listed else self._hex_misses + 1
        self.state, self.detail = "live", self._hint()

    def _answer_time(self, data: dict) -> float:
        """The moment the ages in an answer are counted from, on the engine's
        clock. Without this every plane would be put up to two seconds of
        flight too far ahead or behind, differently on every answer, and
        would stop and surge on the map."""
        wall = time.time()
        theirs = _number(data, "now")
        if theirs is None or theirs <= 0:
            return wall                    # an answer without a clock: as it arrived
        if theirs > 1e11:
            theirs /= 1000.0               # the service counts in milliseconds
        self._clock_gaps.append(wall - theirs)
        return min(wall, theirs + min(self._clock_gaps))

    def _take(self, aircraft: list, keep: float, military: bool, answered: float) -> set[str]:
        """Put the planes of one answer into the world. `answered` is the
        moment the answer's ages count from. Returns the ids listed."""
        now = time.monotonic()
        items, listed = [], set()
        for raw in aircraft:
            item = to_item(raw, answered, military)
            if item is None or position_age(raw) > MAX_POSITION_AGE_SECONDS:
                continue
            object_id, lat, lon, ts = item[0], item[2], item[3], item[6]
            listed.add(object_id)
            plane = self._planes.get(object_id)
            if plane is None:
                self._planes[object_id] = Plane(raw, lat, lon, ts, now, now + keep, military, item)
                items.append(item)
                continue
            plane.listed_at = now
            plane.keep_until = max(plane.keep_until, now + keep)
            if ts < plane.ts - 1.0:
                continue  # an answer that is behind the one we already have
            held_airline = plane.sent[I_AIRLINE] if plane.sent is not None else None
            if item[I_AIRLINE] is None and held_airline is not None and not callsign(raw):
                # No callsign in this report: the airline its last one named is kept (the world
                # does not keep a plane's airline). A callsign that names no airline, such as a
                # registration, gives "Private or unknown" at once.
                item[I_AIRLINE] = held_airline
                item[I_PLANE_KIND] = planefacts.kind_of(item[I_CLS], _text(raw, "category").upper(),
                                                        held_airline, item[I_TYPE_CODE])
            if military and not plane.military:
                plane.military = True
            elif plane.military and not military:
                item[8] = 4  # once on the military list, it stays military
                item[I_PLANE_KIND] = "military"
            same_report = (lat, lon) == (plane.lat, plane.lon) and abs(ts - plane.ts) < 3.0
            plane.raw = raw
            if same_report:
                # The same position report as before. Its time stays as it was,
                # or the plane would twitch; but the speed, course, height or
                # name may have arrived since (they are sent separately), and
                # those must not be held back until the position changes.
                item[I_TS] = plane.ts
                shown = (I_SPEED, I_COURSE, I_ALT, I_NAME, I_CLS,
                         I_AIRLINE, I_TYPE_CODE, I_COUNTRY, I_PLANE_KIND, I_PLANE_SHAPE)
                if plane.sent is not None and all(item[i] == plane.sent[i] for i in shown):
                    continue
            plane.lat, plane.lon, plane.ts, plane.sent = lat, lon, item[I_TS], item
            items.append(item)
        self.world.update(self.id, items)
        return listed

    def _drop_unheard(self, now: float) -> None:
        gone = [object_id for object_id, plane in self._planes.items() if now > plane.keep_until]
        if gone:
            for object_id in gone:
                del self._planes[object_id]
            self.world.remove(self.id, gone)

    async def _http_fetch(self, url: str) -> tuple[int, dict, str]:
        """The real internet. The session is made on first use, so nothing at
        all exists before the layer is switched on."""
        if self._session is None:
            self._session = aiohttp.ClientSession(
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
                timeout=aiohttp.ClientTimeout(total=HTTP_TIMEOUT_SECONDS))
        async with self._session.get(url) as answer:
            return answer.status, dict(answer.headers), await answer.text(errors="replace")

    # ---- the search

    def facts(self, object_id: str) -> dict:
        """For the search: what the feed last sent about the plane, nothing fetched."""
        plane = self._planes.get(object_id)
        if plane is None:
            return {}
        raw = plane.raw
        code, model = _text(raw, "t"), _text(raw, "desc")
        facts = {"callsign": callsign(raw), "registration": _text(raw, "r"),
                 "type": f"{model} ({code})" if model and code else model or code,
                 "operator": _text(raw, "ownOp")}
        return {key: value for key, value in facts.items() if value}

    offers_lookup = True

    async def lookup(self, by: str, value: str) -> list[str] | None:
        """Ask adsb.fi about one aircraft (docs/ARCHITECTURE.md, "The remote
        plane lookup"), through the one line, in its next free slot. Only
        aircraft whose own callsign, registration or address equals the value
        and whose position is fresh count; they are kept FOUND_KEEP_SECONDS
        even when no circle lists them. The ids put into the world, or None
        when adsb.fi failed (or the feed is off, or its line is resting)."""
        path = LOOKUP_PATHS.get(by)
        if (path is None or not isinstance(value, str) or not _LOOKUP_VALUE.fullmatch(value)
                or self._fetch is None or self._line.wait() > LOOKUP_PAUSE_LIMIT_SECONDS):
            return None
        data = await self._line.ask(self._fetch, f"{API}/{path}/{value}", missing_is_fine=True)
        if data is None or self._fetch is None:
            return None                  # failed, or the layer went off meanwhile: nothing is put in
        aircraft = data.get("ac")
        if not isinstance(aircraft, list):
            aircraft = data.get("aircraft")
        wanted = normalise(value)
        chosen = [raw for raw in aircraft if isinstance(raw, dict) and wanted in (
            normalise(callsign(raw)), normalise(_text(raw, "r")), normalise(_text(raw, "hex")))
        ] if isinstance(aircraft, list) else []
        listed = self._take(chosen, FOUND_KEEP_SECONDS, False, self._answer_time(data))
        return sorted(listed)

    # ---- the ports and airports' cards (docs/ARCHITECTURE.md, "Ports and airports on the map")

    def hidden(self, object_id: str) -> bool:
        """The feed's own privacy mark (a privacy address, or blocked at the
        owner's request): such a plane is never listed or counted on a card.
        Only the mark the feed sends is used; nothing is looked up."""
        plane = self._planes.get(object_id)
        return plane is not None and bool(_flags(plane.raw) & PRIVACY_FLAGS)

    def route_of(self, object_id: str) -> dict | None:
        """The route already learnt for this plane's callsign (only when its
        details were opened): nothing is asked for it."""
        plane = self._planes.get(object_id)
        if plane is None or plane.military:
            return None
        known = self._routes.get(_text(plane.raw, "flight").upper())
        route = known[0] if known else None
        if not isinstance(route, dict):
            return None
        ends = {which: _route_end(route.get(which)) for which in ("origin", "destination")}
        return ends if any(ends.values()) else None

    # ---- the details panel

    async def describe(self, object_id: str) -> list[tuple[str, str]]:
        plane = self._planes.get(object_id)
        if plane is None:
            return []
        route = await self._route(plane)
        return rows(plane.raw, route, plane.military)

    async def _route(self, plane: Plane) -> dict | None:
        """The route flown under this plane's callsign, if adsbdb knows it.
        Never holds the panel up for long, and never fails."""
        callsign = _text(plane.raw, "flight").upper()
        if plane.military or not _AIRLINE_CALLSIGN.match(callsign):
            return None   # (this pattern also turns away the rubbish callsign() does)
        known = self._routes.get(callsign)
        if known is not None:
            route, learnt_at = known
            if route is not None or time.monotonic() - learnt_at < ROUTE_UNKNOWN_SECONDS:
                return route
        task = self._lookups.get(callsign)
        if task is None:
            # Not while the feed is off, and not while adsbdb is being given a rest.
            if self._fetch is None or self._route_line.wait() > 2 * ROUTE_INTERVAL_SECONDS:
                return None
            task = asyncio.create_task(self._look_up_route(callsign))
            self._lookups[callsign] = task
        # The first look waits a moment; if the answer is slower, the panel's
        # next refresh a few seconds later finds it in the cache.
        await asyncio.wait({task}, timeout=ROUTE_WAIT_SECONDS)
        known = self._routes.get(callsign)
        return known[0] if known else None

    async def _look_up_route(self, callsign: str) -> None:
        try:
            fetch = self._fetch
            if fetch is None:
                return
            data = await self._route_line.ask(fetch, f"{ROUTE_API}/{callsign}", missing_is_fine=True)
            if data is None:
                return  # adsbdb failed: say nothing, try again another time
            answer = data.get("response")
            route = answer.get("flightroute") if isinstance(answer, dict) else None
            if len(self._routes) >= ROUTE_CACHE_SIZE:
                del self._routes[next(iter(self._routes))]
            self._routes[callsign] = (route if isinstance(route, dict) else None, time.monotonic())
        finally:
            self._lookups.pop(callsign, None)
