"""A made-up fleet for development and tests (--source fake).

It behaves like the real feeds will: ships crowd around real ports and string
along shipping lanes, and each reports only every minute or so; planes fly
great circles between real airports and report every few seconds; trips end and
new ones begin. Nothing here is real traffic, and nothing is contacted.

The same --seed, stepped at the same times, gives exactly the same fleet.
The view is ignored (the whole made-up world is always sent); the followed
object reports every two seconds, as a followed object will with real feeds.

Besides the random craft, a few fixed ones are always there, for the search
and the sinking-ship news to find (docs/ARCHITECTURE.md, "Search", "--source
fake"); and one plane is there only once the search has looked it up. Every
one of them is made up: MMSI numbers starting 200 are given to no country,
the IMO numbers start with 1 (real ships carry numbers starting with 9 or 8),
no country's registrations start "QX-", the addresses 000b00 to 000bff are
given to nobody and Borealis Air does not exist. The random craft never take
their ids, numbers or callsigns.

Layout of this file: geometry, the places, the two fleets, the source.
"""

import asyncio
import math
import random
import string
import time
from dataclasses import dataclass

from ..protocol import KIND_PLANE, KIND_SHIP, PLANE_CLASSES
from ..world import World
from . import planefacts
from .base import Source

SHIP_COUNT = 3000       # in all, the fixed ships included
PLANE_COUNT = 1500      # in all, the fixed planes included (the hidden one not)
STEP_SECONDS = 0.25
FOLLOW_SECONDS = 2.0
FOUND_KEEP_SECONDS = 120.0   # a plane found by the search's lookup stays this long (longer while followed)
LOOKUP_SECONDS = 0.3         # the pretended time a lookup takes

# ---------------------------------------------------------------- geometry

EARTH_RADIUS_NM = 3440.065
Point = tuple[float, float]  # lat, lon in degrees


def distance_nm(a: Point, b: Point) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * EARTH_RADIUS_NM * math.asin(math.sqrt(h))


def bearing(a: Point, b: Point) -> float:
    """Degrees true to steer at `a` to head for `b` along the great circle."""
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    y = math.sin(lon2 - lon1) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(lon2 - lon1)
    return math.degrees(math.atan2(y, x)) % 360


def move(start: Point, bearing_deg: float, nm: float) -> Point:
    """The point `nm` nautical miles from `start` along a bearing."""
    lat1, lon1, course = math.radians(start[0]), math.radians(start[1]), math.radians(bearing_deg)
    d = nm / EARTH_RADIUS_NM
    lat2 = math.asin(math.sin(lat1) * math.cos(d) + math.cos(lat1) * math.sin(d) * math.cos(course))
    lon2 = lon1 + math.atan2(math.sin(course) * math.sin(d) * math.cos(lat1),
                             math.cos(d) - math.sin(lat1) * math.sin(lat2))
    return math.degrees(lat2), (math.degrees(lon2) + 180) % 360 - 180


class Track:
    """A path through waypoints; each leg is a great circle."""

    def __init__(self, points: list[Point]):
        self.points = points
        self.legs = [distance_nm(a, b) for a, b in zip(points, points[1:])]
        self.length = sum(self.legs)

    def at(self, dist: float) -> tuple[float, float, float]:
        """(lat, lon, course) at `dist` nautical miles from the start."""
        for start, end, leg in zip(self.points, self.points[1:], self.legs):
            if dist <= leg:
                break
            dist -= leg
        dist = min(dist, leg)
        lat, lon = move(start, bearing(start, end), dist)
        if leg - dist > 1:
            course = bearing((lat, lon), end)
        else:  # too close to the end to aim at it: use the direction of arrival
            course = (bearing(end, start) + 180) % 360
        return lat, lon, course

    def reversed(self) -> "Track":
        return Track(self.points[::-1])

    def shifted(self, nm: float) -> "Track":
        """The same path moved `nm` nautical miles to the right (left if negative),
        so that ships sharing a lane do not all sail on one line."""
        points, last = [], len(self.points) - 1
        for i, point in enumerate(self.points):
            arriving = (bearing(point, self.points[i - 1]) + 180) % 360 if i else None
            leaving = bearing(point, self.points[i + 1]) if i < last else arriving
            if arriving is None:
                arriving = leaving
            # At a turn, shift along the line that halves the corner.
            halfway = arriving + ((leaving - arriving + 180) % 360 - 180) / 2
            points.append(move(point, halfway + 90, nm))
        return Track(points)


# ------------------------------------------------------------------ places

# Real ports: name, lat, lon, the bearing from the port towards open water
# (where ships anchor), and how busy it is.
PORTS = [
    ("Shanghai", 30.63, 122.07, 120, 3), ("Singapore", 1.26, 103.82, 180, 3),
    ("Ningbo", 29.93, 121.85, 90, 3), ("Shenzhen", 22.57, 114.28, 150, 2),
    ("Guangzhou", 22.65, 113.67, 170, 2), ("Busan", 35.08, 129.05, 150, 2),
    ("Qingdao", 36.05, 120.32, 120, 2), ("Hong Kong", 22.30, 114.15, 200, 2),
    ("Tianjin", 38.98, 117.78, 100, 2), ("Rotterdam", 51.95, 4.05, 300, 3),
    ("Bremerhaven", 53.55, 8.55, 320, 1), ("Le Havre", 49.48, 0.10, 280, 1),
    ("Felixstowe", 51.95, 1.32, 100, 1), ("Algeciras", 36.13, -5.43, 160, 2),
    ("Valencia", 39.44, -0.31, 100, 1), ("Piraeus", 37.94, 23.62, 200, 2),
    ("Genoa", 44.40, 8.91, 190, 1), ("Istanbul", 40.96, 28.68, 180, 2),
    ("Port Said", 31.27, 32.31, 0, 2), ("Jeddah", 21.47, 39.15, 270, 1),
    ("Jebel Ali", 25.02, 55.04, 320, 2), ("Mumbai", 18.94, 72.84, 250, 2),
    ("Colombo", 6.95, 79.84, 270, 1), ("Port Klang", 3.00, 101.35, 250, 2),
    ("Laem Chabang", 13.07, 100.88, 250, 1), ("Ho Chi Minh City", 10.50, 107.02, 160, 1),
    ("Kaohsiung", 22.61, 120.27, 250, 1), ("Yokohama", 35.44, 139.68, 150, 2),
    ("Manila", 14.58, 120.95, 260, 1), ("Jakarta", -6.09, 106.88, 0, 1),
    ("Sydney", -33.97, 151.22, 110, 1), ("Melbourne", -37.85, 144.90, 190, 1),
    ("Los Angeles", 33.72, -118.24, 190, 2), ("Oakland", 37.80, -122.33, 160, 1),
    ("Seattle", 47.60, -122.36, 300, 1), ("Vancouver", 49.29, -123.10, 280, 1),
    ("New York", 40.67, -74.05, 150, 2), ("Savannah", 32.03, -80.85, 110, 1),
    ("Houston", 29.34, -94.72, 140, 2), ("Colon", 9.37, -79.90, 0, 1),
    ("Balboa", 8.93, -79.56, 180, 1), ("Santos", -23.98, -46.30, 160, 1),
    ("Durban", -29.87, 31.04, 110, 1), ("Cape Town", -33.90, 18.43, 300, 1),
    ("Lagos", 6.42, 3.40, 190, 1), ("Gothenburg", 57.68, 11.83, 260, 1),
    ("Helsinki", 60.15, 24.95, 180, 1),
]

# Shipping lanes: the two ends, and waypoints kept in open water.
_CHANNEL = [(52.0, 3.6), (51.05, 1.5), (50.0, -2.0)]
_HORMUZ = [(25.1, 54.95), (26.35, 55.9), (26.6, 56.5), (24.9, 57.8), (22.3, 60.4)]
LANES = [
    ("Rotterdam", "Shanghai", _CHANNEL + [
        (48.8, -5.9), (43.5, -10.0), (38.5, -10.0), (36.7, -9.4), (35.95, -5.6), (36.3, -2.5),
        (37.4, 3.5), (37.6, 10.2), (37.2, 11.5), (36.4, 14.3), (36.0, 16.0), (34.2, 23.5),
        (32.2, 30.0), (31.45, 32.35), (31.27, 32.31), (30.58, 32.3), (30.33, 32.38),
        (29.93, 32.56), (29.0, 32.85), (28.2, 33.3), (27.5, 34.0), (25.0, 35.8), (22.0, 37.6),
        (19.0, 39.2), (16.0, 41.0), (14.0, 42.3), (12.6, 43.35), (12.0, 45.0), (12.9, 50.0),
        (14.0, 55.0), (7.65, 73.0), (5.6, 80.5), (5.9, 90.0), (6.3, 95.0), (5.5, 97.5),
        (4.0, 99.5), (2.8, 101.0), (1.9, 102.3), (1.2, 103.45), (1.21, 103.85), (1.3, 104.3),
        (1.4, 104.6), (3.5, 105.0), (8.0, 108.0), (12.0, 110.5), (15.5, 110.4), (19.0, 112.5),
        (21.8, 115.0), (23.5, 118.5), (25.5, 120.5), (28.0, 122.3), (30.3, 123.0),
        (30.55, 122.6)]),
    ("Rotterdam", "New York", _CHANNEL + [(49.3, -6.0), (42.0, -50.0), (40.4, -73.6)]),
    ("Yokohama", "Los Angeles", [
        (34.7, 140.0), (42.0, 165.0), (46.0, -170.0), (42.0, -140.0), (34.3, -120.75),
        (34.15, -119.6), (33.75, -118.75), (33.62, -118.3)]),
    ("Balboa", "Los Angeles", [
        (8.85, -79.5), (7.0, -79.9), (6.8, -82.5), (14.0, -96.5), (16.5, -101.5),
        (19.5, -106.0), (22.4, -110.3), (24.5, -112.8), (27.5, -115.8), (29.5, -116.5),
        (32.4, -117.6), (33.5, -118.05), (33.68, -118.2)]),
    ("Colon", "New York", [
        (9.45, -79.9), (18.3, -74.75), (19.95, -73.95), (21.6, -74.0), (22.8, -74.6),
        (24.4, -74.95), (26.5, -75.8), (35.0, -74.2), (40.3, -73.7)]),
    ("Houston", "Savannah", [
        (29.2, -94.5), (24.2, -84.0), (24.0, -82.5), (24.0, -81.3), (24.5, -80.4),
        (25.6, -79.85), (27.5, -79.7), (31.0, -80.0), (31.95, -80.6)]),
    ("Santos", "Rotterdam", [
        (-24.2, -46.2), (-23.6, -41.5), (-18.5, -37.5), (-8.0, -34.0), (-5.0, -34.6),
        (16.5, -26.8), (28.5, -19.0), (33.5, -18.5), (43.3, -10.3), (48.8, -5.9)]
        + _CHANNEL[::-1]),
    ("Algeciras", "Lagos", [
        (36.0, -5.5), (35.9, -6.3), (33.3, -9.3), (30.6, -10.6), (28.0, -13.5), (21.0, -18.0),
        (14.5, -18.3), (10.5, -17.5), (7.0, -13.8), (4.0, -8.5), (4.2, -2.5), (5.3, 2.5),
        (6.3, 3.4)]),
    ("Jebel Ali", "Cape Town", _HORMUZ + [
        (10.0, 56.0), (-2.0, 47.0), (-10.5, 42.0), (-17.0, 41.0), (-25.0, 36.5), (-29.9, 31.5),
        (-33.0, 28.8), (-34.6, 25.5), (-35.2, 20.0), (-34.6, 18.2), (-33.9, 18.35)]),
    ("Jebel Ali", "Colombo", _HORMUZ + [(7.65, 73.0), (6.0, 79.3), (6.95, 79.75)]),
    ("Mumbai", "Colombo", [(18.85, 72.6), (12.0, 74.5), (7.7, 76.9), (6.95, 79.75)]),
    ("Sydney", "Yokohama", [
        (-33.95, 151.4), (-28.0, 154.0), (-22.0, 156.0), (-9.6, 164.4), (0.0, 160.0),
        (33.5, 141.2), (34.7, 140.0)]),
    ("Yokohama", "Hong Kong", [
        (34.7, 140.0), (33.0, 136.5), (30.3, 131.6), (25.6, 128.6), (21.3, 121.4),
        (21.8, 115.5), (22.1, 114.3)]),
    ("Shanghai", "Busan", [(30.55, 122.6), (31.0, 123.5), (33.0, 127.6), (34.6, 128.95),
                           (35.0, 129.1)]),
    ("Algeciras", "Valencia", [(36.05, -5.35), (36.3, -2.5), (36.55, -1.9), (37.5, -0.4),
                               (38.6, 0.5), (39.4, -0.2)]),
    ("Rotterdam", "Bremerhaven", [(52.0, 3.6), (53.0, 4.2), (53.7, 5.6), (53.9, 6.8),
                                  (53.98, 7.7), (53.87, 8.05)]),
    ("Rotterdam", "Gothenburg", [(52.0, 3.6), (53.0, 4.2), (54.2, 5.5), (56.5, 7.3),
                                 (57.6, 8.6), (57.9, 10.0), (57.85, 10.9), (57.58, 11.55)]),
    ("Rotterdam", "Felixstowe", [(52.0, 3.6), (51.95, 1.5)]),
]

# Real airports: code, name, lat, lon.
AIRPORTS = [
    ("LHR", "London Heathrow", 51.47, -0.45), ("CDG", "Paris Charles de Gaulle", 49.01, 2.55),
    ("FRA", "Frankfurt", 50.03, 8.57), ("AMS", "Amsterdam Schiphol", 52.31, 4.76),
    ("MAD", "Madrid Barajas", 40.47, -3.56), ("FCO", "Rome Fiumicino", 41.80, 12.25),
    ("IST", "Istanbul", 41.26, 28.74), ("HEL", "Helsinki Vantaa", 60.32, 24.96),
    ("ARN", "Stockholm Arlanda", 59.65, 17.92), ("DXB", "Dubai", 25.25, 55.36),
    ("DOH", "Doha Hamad", 25.27, 51.61), ("DEL", "Delhi", 28.57, 77.10),
    ("BOM", "Mumbai", 19.09, 72.87), ("SIN", "Singapore Changi", 1.36, 103.99),
    ("BKK", "Bangkok Suvarnabhumi", 13.69, 100.75), ("HKG", "Hong Kong", 22.31, 113.91),
    ("PVG", "Shanghai Pudong", 31.14, 121.81), ("PEK", "Beijing Capital", 40.08, 116.58),
    ("ICN", "Seoul Incheon", 37.46, 126.44), ("NRT", "Tokyo Narita", 35.76, 140.39),
    ("SYD", "Sydney", -33.95, 151.18), ("MEL", "Melbourne", -37.67, 144.84),
    ("AKL", "Auckland", -37.01, 174.79), ("JFK", "New York JFK", 40.64, -73.78),
    ("ORD", "Chicago O'Hare", 41.98, -87.90), ("ATL", "Atlanta", 33.64, -84.43),
    ("DFW", "Dallas Fort Worth", 32.90, -97.04), ("DEN", "Denver", 39.86, -104.67),
    ("LAX", "Los Angeles", 33.94, -118.41), ("SFO", "San Francisco", 37.62, -122.38),
    ("SEA", "Seattle Tacoma", 47.45, -122.31), ("YYZ", "Toronto Pearson", 43.68, -79.63),
    ("MEX", "Mexico City", 19.44, -99.07), ("MIA", "Miami", 25.79, -80.29),
    ("GRU", "Sao Paulo Guarulhos", -23.43, -46.47), ("EZE", "Buenos Aires Ezeiza", -34.82, -58.54),
    ("BOG", "Bogota El Dorado", 4.70, -74.15), ("JNB", "Johannesburg", -26.14, 28.25),
    ("CAI", "Cairo", 30.12, 31.41), ("NBO", "Nairobi", -1.32, 36.93),
    ("LOS", "Lagos", 6.58, 3.32), ("ADD", "Addis Ababa", 8.98, 38.80),
]

# ------------------------------------------------------------- the fleets


@dataclass(slots=True)
class Craft:
    """One made-up ship or plane."""
    id: str
    cls: int
    name: str
    size: float
    role: str                       # decides how it moves and what replaces it
    interval: tuple[float, float]   # seconds between reports, drawn anew each time
    facts: dict                     # what the details panel shows that never changes
    lat: float = 0.0
    lon: float = 0.0
    speed: float = 0.0
    course: float | None = None
    heading: float | None = None
    alt: float | None = None
    track: Track | None = None      # None: it stays where it is
    dist: float = 0.0               # nautical miles along the track
    returns: bool = False           # turns round at the end instead of finishing
    leaves_at: float = math.inf     # when a stopped ship ends its stay
    cruise: tuple[float, float, float] = (0.0, 0.0, 0.0)  # planes: knots, feet, climb distance
    vertical_rate: int = 0
    reported_at: float = 0.0
    next_report: float = 0.0
    trail_seeded: bool = False
    loops: bool = False             # goes round its track for ever (the fixed planes)


def _pick(rng: random.Random, weighted: dict):
    return rng.choices(list(weighted), list(weighted.values()))[0]


def _fill(rng: random.Random, pattern: str) -> str:
    """Replace each X by a random letter and each # by a random digit."""
    return "".join(rng.choice(string.ascii_uppercase) if c == "X" else
                   rng.choice(string.digits) if c == "#" else c for c in pattern)


def _degrees(value: float | None) -> str:
    return "unknown" if value is None else f"{round(value) % 360:03d}°"


def _clock(ts: float) -> str:
    return time.strftime("%d %b %H:%M UTC", time.gmtime(ts))


class Fleet:
    """Shared machinery: who is due to report, who has finished, who replaces them."""

    kind: int
    prefix: str      # start of every id: "s:" or "p:"
    count: int
    roles: dict      # role -> share of the fleet

    def __init__(self, seed: int, now: float):
        self.rng = random.Random(f"{self.prefix}{seed}")
        self.crafts: dict[str, Craft] = {}
        self.followed: str | None = None
        self._started = False
        fixed = self.fixed()
        for _ in range(self.count - len(fixed)):
            self._add(self.spawn(_pick(self.rng, self.roles), now, fresh=False), now)
        for craft in fixed:
            self._add(craft, now)

    def fixed(self) -> list[Craft]:
        """The made-up craft that are always there (none by default)."""
        return []

    def reserved(self, candidate: str) -> bool:
        """An id that only a fixed craft may have."""
        return False

    def spawn(self, role: str, now: float, fresh: bool) -> Craft:
        """A new craft. `fresh` ones are just setting off; the others are met mid-trip."""
        raise NotImplementedError

    def place(self, craft: Craft) -> None:
        """Set position, course and the like from how far along its track it is."""
        raise NotImplementedError

    def fields(self, craft: Craft) -> list[tuple[str, str]]:
        raise NotImplementedError

    def _add(self, craft: Craft, now: float) -> None:
        if craft.track is not None:
            self.place(craft)
        craft.reported_at = craft.next_report = now
        self.crafts[craft.id] = craft

    def new_id(self, make) -> str:
        while True:
            candidate = self.prefix + make()
            if candidate not in self.crafts and not self.reserved(candidate):
                return candidate

    def follow(self, object_id: str | None) -> None:
        self.followed = object_id
        craft = self.crafts.get(object_id)
        if craft is not None:
            craft.next_report = min(craft.next_report, craft.reported_at + FOLLOW_SECONDS)

    def step(self, now: float) -> tuple[list[list], list[str]]:
        """Everything that reports by `now`: (ITEMs, ids that are gone)."""
        items, gone = [], []
        for craft in list(self.crafts.values()):
            if craft.role == "found":
                # A plane the search looked up: kept a while, and while it is followed.
                if craft.id == self.followed:
                    craft.leaves_at = max(craft.leaves_at, now + FOUND_KEEP_SECONDS)
                if now >= craft.leaves_at:
                    gone.append(craft.id)
                    del self.crafts[craft.id]
                    continue
            if craft.next_report > now:
                continue
            if not self._advance(craft, now):
                gone.append(craft.id)
                del self.crafts[craft.id]
                craft = self.spawn(craft.role, now, fresh=True)
                self._add(craft, now)
            craft.reported_at = now
            if craft.id == self.followed:
                wait = FOLLOW_SECONDS
            elif self._started:
                wait = self.rng.uniform(*craft.interval)
            else:
                # The first step reports the whole fleet at once; spread what
                # follows, or everything would report in the same waves for ever.
                wait = self.rng.uniform(0, craft.interval[1])
            craft.next_report = now + wait
            items.append(self._item(craft))
        self._started = True
        return items, gone

    def _advance(self, craft: Craft, now: float) -> bool:
        """Move a craft to where it is at `now`. False when its trip is over."""
        if craft.track is None:
            return now < craft.leaves_at
        craft.dist += craft.speed * (now - craft.reported_at) / 3600
        if craft.loops:
            craft.dist %= craft.track.length
        elif craft.dist >= craft.track.length:
            if not craft.returns:
                return False
            craft.track, craft.dist = craft.track.reversed(), 0.0
        self.place(craft)
        return True

    def _item(self, craft: Craft) -> list:
        return [
            craft.id, self.kind, round(craft.lat, 5), round(craft.lon, 5),
            round(craft.speed, 1),
            None if craft.course is None else round(craft.course, 1),
            round(craft.reported_at, 2),
            None if craft.heading is None else round(craft.heading, 1),
            craft.cls, craft.name, craft.size, craft.alt,
        ]

    def history(self, craft: Craft, points: int, spacing: float) -> list[tuple[float, float, float]]:
        """Where a moving craft was before its last report, oldest first."""
        trail = []
        if craft.track is not None:
            step_nm = craft.speed * spacing / 3600
            for n in range(points, 0, -1):
                dist = craft.dist - n * step_nm
                if dist >= 0:
                    lat, lon, _ = craft.track.at(dist)
                    trail.append((round(lat, 5), round(lon, 5),
                                  round(craft.reported_at - n * spacing, 2)))
        return trail


# Ship flags: country, the first three digits of its MMSI numbers, call sign prefix.
FLAGS = [
    ("Panama", 351, "3E"), ("Liberia", 636, "D5"), ("Marshall Islands", 538, "V7"),
    ("Hong Kong", 477, "VR"), ("Singapore", 563, "9V"), ("Malta", 215, "9H"),
    ("Bahamas", 311, "C6"), ("Greece", 240, "SV"), ("China", 413, "BO"), ("Japan", 431, "7K"),
    ("Norway", 257, "LA"), ("United Kingdom", 232, "MB"), ("Netherlands", 244, "PB"),
    ("Germany", 211, "DA"), ("Denmark", 219, "OU"), ("United States", 367, "WD"),
    ("Cyprus", 209, "5B"), ("Italy", 247, "IB"), ("South Korea", 440, "DS"),
    ("Finland", 230, "OJ"),
]

# Per class code: (type, shortest length, longest length in metres).
SHIP_TYPES = {
    0: [("Research vessel", 40, 120), ("Cable layer", 90, 150), ("Heavy-lift ship", 120, 220)],
    1: [("Container ship", 130, 400), ("Bulk carrier", 110, 300), ("General cargo ship", 80, 170),
        ("Vehicle carrier", 140, 230)],
    2: [("Crude oil tanker", 180, 335), ("Oil products tanker", 100, 185),
        ("Chemical tanker", 90, 185), ("LNG tanker", 250, 300)],
    3: [("Cruise ship", 180, 360), ("Passenger ferry", 60, 220)],
    4: [("Fishing vessel", 20, 75)],
    5: [("Tug", 20, 45), ("Pilot vessel", 20, 30), ("Offshore supply ship", 50, 95),
        ("Dredger", 60, 150)],
    6: [("Sailing yacht", 20, 55), ("Motor yacht", 20, 90)],
    7: [("High-speed ferry", 30, 110)],
}

_NAME_FIRST = ["NORDIC", "PACIFIC", "ATLANTIC", "GOLDEN", "SILVER", "OCEAN", "EASTERN", "CAPE",
               "STELLA", "GRAND", "ROYAL", "ARCTIC", "CORAL", "AMBER", "IRON", "JADE",
               "CRYSTAL", "BALTIC", "ORIENT", "SOUTHERN", "BLUE", "EMERALD", "SEA", "NORTHERN"]
_NAME_SECOND = ["PIONEER", "TRADER", "SPIRIT", "VOYAGER", "HARMONY", "EXPRESS", "GLORY", "HAWK",
                "FORTUNE", "HORIZON", "LEADER", "PEARL", "ENDEAVOUR", "STAR", "BREEZE",
                "CHALLENGER", "DAWN", "FALCON", "PROMISE", "NAVIGATOR", "WAVE", "MARINER"]
_NAME_SMALL = ["MARIA", "HERCULES", "ATLAS", "LUNA", "ALBATROSS", "KESTREL", "ORCA", "TITAN",
               "AURORA", "ODIN", "SEAGULL", "POSEIDON", "VEGA", "SIRIUS", "NEPTUNE", "FREYA",
               "TERN", "OSPREY", "GANNET", "MISTRAL"]

# Made-up destination texts (docs/ARCHITECTURE.md, "Places and ship
# destinations", "--source fake"). The made-up places they name, in
# engine/data/fake_places.json, lie beside these fake ports, so that a ship
# says it is going somewhere near where its lane ends or where it lies. Every
# other ship types one of the texts that cannot be shown on the map. Together
# they cover every case of the reading rules: codes, spaced and dashed codes,
# from > to, VIA, names, a name with a country, five-letter names, a
# shorthand, unknown codes, junk and words that are no place; and (added by
# the fixer) a two-way ferry text, a code followed by its own name, a port
# point a list put in the country next door, a port named after its own small
# town beside a big city, crew phrases shaped like spaced codes ("TO SEA"), a
# country's name, and a far port whose name a nearer town also bears. Not
# every text can be shown on the map from where every ship lies.
DESTINATION_TEXTS = {
    "Rotterdam": ("NLQTH", "NL-QTH", "TESTHAVEN"),
    "Helsinki": ("FIQHV", "EEQOT-FIQHV", "HARJUVIK VIA KOSKELA", "EEQOT<>FIQHV"),
    "Piraeus": ("KALIMERA", "GRQKM"),
    "Singapore": ("SGQSM",),
    "Algeciras": ("ESTRO", "MARVALLA"),
    "Felixstowe": ("BRINDLEMOUTH",),
    "New York": ("BRINDLEMOUTH, US",),
    "Bremerhaven": ("DEQKM", "DEQTF", "DEQKM KLEINMUNDE"),
}
OTHER_DESTINATION_TEXTS = ("ST-KALIMERA", "DEQZZ", "DE QZZ", "R'DAM", "QQABC", "TBA", "SEA TRIALS",
                           "XX XXX>?? ???", "TO SEA", "NO-ETA", "LIBYA", "QUELLBURY")
NO_DESTINATION_SHARE = 0.2      # as in the real feeds, some ships say nothing


def destination_text(mmsi: str, port: str) -> str | None:
    """The made-up destination text of a ship bound for (or lying at) `port`,
    or None for no Destination row at all. Drawn from its own generator, seeded
    by the ship's number, so the fleet's own draws are not disturbed."""
    rng = random.Random(f"destination:{mmsi}")
    if rng.random() < NO_DESTINATION_SHARE:
        return None
    return rng.choice(DESTINATION_TEXTS.get(port, OTHER_DESTINATION_TEXTS))


# The made-up facts of the ship filter (docs/ARCHITECTURE.md, "Ship filters",
# "--source fake"): the AIS type number, by class code (and, for the classes
# that have several kinds of ship, by kind), the AIS class and the registry.
_TYPE_NUMBERS = {1: {70: 80, 71: 5, 72: 5, 73: 5, 74: 5},
                 2: {80: 60, 81: 10, 82: 10, 83: 10, 84: 10},
                 3: {60: 85, 69: 15}, 4: {30: 1}, 7: {40: 1},
                 0: {90: 50, 35: 25, 0: 25}}        # 35 military, 0 not reported
_TYPE_OF_KIND = {"Tug": 52, "Pilot vessel": 50, "Offshore supply ship": 53, "Dredger": 33,
                 "Sailing yacht": 36, "Motor yacht": 37}
LAW_ENFORCEMENT_SHARE = 0.10    # of class 5 (tug or service): AIS type 55
NO_CLASS_SHARE = 0.03           # "AIS class not known"
CLASS_B_SHARE = {6: 0.9, 4: 0.4, 5: 0.2}     # small craft; every other ship is "A"
REGISTRY_SHARE = 0.40           # of the ships with an IMO number
REGISTRY_ELSEWHERE_SHARE = 0.15  # of those: registered elsewhere than their flag
UNKNOWN_FLAG_SHARE = 0.05       # of the small craft (classes 5 and 6): the flag is not known


def filter_facts(mmsi: str, cls: int, kind_of_ship: str, flag: str, has_imo: bool) -> dict:
    """A made-up ship's type number, AIS class, registry and flag (null for a
    few small craft, as live for an MMSI that names no country). Drawn from
    their own generator, seeded by the ship's number, so that the fleet's own
    draws (and with them every position, name and test) are not disturbed.
    The flag is drawn last, so the other three are those drawn before it."""
    rng = random.Random(f"filter:{mmsi}")
    if cls == 5 or cls == 6:
        type_no = _TYPE_OF_KIND[kind_of_ship]
        if cls == 5 and rng.random() < LAW_ENFORCEMENT_SHARE:
            type_no = 55
    else:
        type_no = _pick(rng, _TYPE_NUMBERS[cls])
    if rng.random() < NO_CLASS_SHARE:
        ais_class = None
    else:
        ais_class = "B" if rng.random() < CLASS_B_SHARE.get(cls, 0.0) else "A"
    registry = None
    if has_imo and rng.random() < REGISTRY_SHARE:
        registry = flag
        if rng.random() < REGISTRY_ELSEWHERE_SHARE:
            registry = rng.choice([country for country, _, _ in FLAGS if country != flag])
    known_flag = flag if cls not in (5, 6) or rng.random() >= UNKNOWN_FLAG_SHARE else None
    return {"type_no": type_no, "ais_class": ais_class, "registry": registry, "flag": known_flag}


# Which classes each role draws from, and the speed range in knots for the moving ones.
_LANE_CLASSES = {1: 60, 2: 32, 0: 8}
_LANE_SPEEDS = {1: (12, 22), 2: (8, 15), 0: (9, 16)}
_BERTH_CLASSES = {1: 35, 2: 15, 3: 8, 4: 12, 5: 10, 6: 15, 0: 5}
_ANCHOR_CLASSES = {1: 55, 2: 40, 0: 5}
_HARBOUR_CLASSES = {5: 45, 3: 20, 7: 15, 4: 10, 6: 10}


class ShipFleet(Fleet):
    kind = KIND_SHIP
    prefix = "s:"
    count = SHIP_COUNT
    # Most ships are in or near a port, stopped or slow; about a quarter are at sea.
    roles = {"berth": 44, "anchor": 22, "harbour": 8, "lane": 26}

    def __init__(self, seed: int, now: float):
        # Each lane is sailed in both directions; longer lanes carry more ships.
        self._lanes = []
        for origin, destination, points in LANES:
            self._lanes.append((Track(points), destination))
            self._lanes.append((Track(points[::-1]), origin))
        self._lane_weights = [track.length for track, _ in self._lanes]
        self._port_weights = [port[4] for port in PORTS]
        self._wind: dict[str, float] = {}  # anchored ships at one port all point the same way
        super().__init__(seed, now)

    def spawn(self, role: str, now: float, fresh: bool) -> Craft:
        rng = self.rng
        if role == "lane":
            track, destination = rng.choices(self._lanes, self._lane_weights)[0]
            cls = _pick(rng, _LANE_CLASSES)
            craft = self._new_ship(role, cls, destination, "Under way using engine")
            craft.track = track.shifted(rng.gauss(0, 1.2))
            craft.speed = rng.uniform(*_LANE_SPEEDS[cls])
            craft.dist = 0.0 if fresh else rng.uniform(0, craft.track.length)
            return craft

        name, lat, lon, seaward, _ = rng.choices(PORTS, self._port_weights)[0]
        port = (lat, lon)
        if role == "harbour":
            cls = _pick(rng, _HARBOUR_CLASSES)
            craft = self._new_ship(role, cls, name, "Under way using engine")
            quay = move(port, rng.uniform(0, 360), abs(rng.gauss(0, 1.0)))
            outside = move(port, seaward + rng.uniform(-50, 50), rng.uniform(4, 18))
            craft.track, craft.returns = Track([quay, outside]), True
            craft.speed = rng.uniform(18, 22) if cls == 7 else rng.uniform(3, 10)
            craft.dist = 0.0 if fresh else rng.uniform(0, craft.track.length)
            return craft

        if role == "berth":
            craft = self._new_ship(role, _pick(rng, _BERTH_CLASSES), name, "Moored")
            craft.lat, craft.lon = move(port, rng.uniform(0, 360), abs(rng.gauss(0, 1.2)))
            craft.heading = rng.uniform(0, 360)
        else:
            craft = self._new_ship(role, _pick(rng, _ANCHOR_CLASSES), name, "At anchor")
            anchorage = move(port, seaward, 8)
            craft.lat, craft.lon = move(anchorage, rng.uniform(0, 360), abs(rng.gauss(0, 3)))
            wind = self._wind.setdefault(name, rng.uniform(0, 360))
            craft.heading = (wind + rng.gauss(0, 8)) % 360
            # A ship at anchor still reports a tiny, meaningless speed and course.
            craft.speed, craft.course = rng.uniform(0, 0.2), rng.uniform(0, 360)
        hours = rng.uniform(4, 30) if fresh else rng.uniform(0, 24)
        craft.leaves_at = now + hours * 3600
        return craft

    def fixed(self) -> list[Craft]:
        """The four made-up ships of the search's tests. They stay where they are."""
        ships = []
        for mmsi, name, cls, kind_of_ship, imo, callsign, flag, length, lat, lon, status, heading in FIXED_SHIPS:
            facts = {"type": kind_of_ship, "flag": flag, "mmsi": mmsi, "callsign": callsign,
                     "beam": round(length / 6.5), "draught": max(1.5, length / 22),
                     "destination": FIXED_DESTINATIONS[mmsi], "status": status}
            if imo:
                facts["imo"] = imo
            type_no, ais_class, registry = FIXED_FILTER_FACTS[mmsi]
            facts.update(type_no=type_no, ais_class=ais_class, registry=registry)
            ships.append(Craft(id=f"{self.prefix}{mmsi}", cls=cls, name=name, size=length, role="fixed",
                               interval=(30, 120), facts=facts, lat=lat, lon=lon, heading=heading))
        return ships

    def _new_ship(self, role: str, cls: int, destination: str, status: str) -> Craft:
        rng = self.rng
        country, mid, call_prefix = rng.choice(FLAGS)
        mmsi = self.new_id(lambda: f"{mid}{rng.randrange(10 ** 6):06d}")[len(self.prefix):]
        kind_of_ship, shortest, longest = rng.choice(SHIP_TYPES[cls])
        length = round(rng.uniform(shortest, longest))
        if cls in (0, 1, 2, 3):
            name = f"{rng.choice(_NAME_FIRST)} {rng.choice(_NAME_SECOND)}"
        else:
            name = rng.choice(_NAME_SMALL) + rng.choice(("", "", " II", " 3", " 7"))
        facts = {
            "type": kind_of_ship, "flag": country, "mmsi": mmsi,
            "callsign": call_prefix + _fill(rng, "XX#"),
            "beam": round(length / rng.uniform(5.5, 7.5)),
            "draught": max(1.5, length / rng.uniform(18, 26)),
            "destination": destination_text(mmsi, destination), "status": status,
        }
        if cls in (0, 1, 2, 3):  # only larger ships carry an IMO number
            # Starting with 1: real ships carry numbers starting with 9 (or 8).
            digits = f"1{rng.randrange(10 ** 5):05d}"
            check = sum(int(d) * weight for d, weight in zip(digits, range(7, 1, -1))) % 10
            facts["imo"] = digits + str(check)
        facts.update(filter_facts(mmsi, cls, kind_of_ship, country, "imo" in facts))
        # Fast ferries report often; everything else is as sparse as real feeds.
        interval = (8, 15) if cls == 7 else (30, 120)
        return Craft(id=f"{self.prefix}{mmsi}", cls=cls, name=name, size=length, role=role,
                     interval=interval, facts=facts)

    def place(self, craft: Craft) -> None:
        craft.lat, craft.lon, craft.course = craft.track.at(craft.dist)
        craft.heading = craft.course

    def _item(self, craft: Craft) -> list:
        """The 16-field ship ITEM: the made-up facts of the ship filter at the end.
        Unlike Open Waters, the registry is there from the start."""
        facts = craft.facts
        return super()._item(craft) + [facts["flag"], facts["type_no"], facts["ais_class"],
                                       facts["registry"]]

    def fields(self, craft: Craft) -> list[tuple[str, str]]:
        facts = craft.facts
        rows = [("Type", facts["type"])]
        if facts["flag"]:                    # a few small craft have none, as live
            rows.append(("Flag", facts["flag"]))
        rows.append(("MMSI", facts["mmsi"]))
        if "imo" in facts:
            rows.append(("IMO", facts["imo"]))
        rows += [
            ("Call sign", facts["callsign"]),
            ("Length and beam", f"{craft.size} m × {facts['beam']} m"),
            ("Draught", f"{facts['draught']:.1f} m"),
        ]
        if facts["destination"]:
            rows.append(("Destination", facts["destination"]))
        if craft.track is not None and not craft.returns:
            hours_left = (craft.track.length - craft.dist) / craft.speed
            rows.append(("ETA", _clock(craft.reported_at + hours_left * 3600)))
        rows += [
            ("Status", facts["status"]),
            ("Speed", f"{craft.speed:.1f} kn"),
            ("Course", _degrees(craft.course)),
            ("Heading", _degrees(craft.heading)),
        ]
        return rows


# The fixed ships: MMSI, name, class, type, IMO or "", call sign, flag, length,
# lat, lon, status, heading. All made up (see the top of this file).
FIXED_SHIPS = (
    ("200000001", "SILVER TESTWAVE", 1, "General cargo ship", "1111117", "QX7TW", "Malta", 120,
     45.80, -6.20, "Not under command", 250.0),
    ("200000002", "NORTHERN TESTER", 2, "Crude oil tanker", "1234567", "QX2NT", "Norway", 250,
     1.20, 103.90, "At anchor", 40.0),
    ("200000003", "TESTWAVE PILOT", 5, "Pilot vessel", "", "QX3TP", "Finland", 22,
     60.15, 24.95, "Moored", 180.0),
    ("200000004", "ST. TEST-ÉCLAIR", 3, "Passenger ferry", "1000007", "QX4SE", "Greece", 140,
     37.94, 23.63, "Moored", 95.0),
)
# Their destinations, always the same (docs/ARCHITECTURE.md, "--source fake"):
# a five-letter name that is not a code, a spaced code with no town near it,
# "from > to" with two codes, and words that are no place.
FIXED_DESTINATIONS = {"200000001": "ESTRO", "200000002": "SG QSM", "200000003": "FI QHV > FI QKO",
                      "200000004": "FOR ORDERS"}
# Their facts for the ship filter: AIS type number, AIS class, registry
# (docs/ARCHITECTURE.md, "Ship filters", "--source fake"). ST. TEST-ÉCLAIR
# flies the Greek flag but is registered in Cyprus; NORTHERN TESTER's
# registry is not known.
FIXED_FILTER_FACTS = {"200000001": (70, "A", "Malta"), "200000002": (80, "A", None),
                      "200000003": (50, "B", None), "200000004": (60, "A", "Cyprus")}

# Aircraft: (type code, full name, wingspan in metres).
_SHORT_HAUL = [("A320", "Airbus A320-200", 35.8), ("A20N", "Airbus A320neo", 35.8),
               ("A321", "Airbus A321-200", 35.8), ("B738", "Boeing 737-800", 35.8),
               ("B38M", "Boeing 737 MAX 8", 35.9), ("E190", "Embraer 190", 28.7),
               ("BCS3", "Airbus A220-300", 35.1)]
_LONG_HAUL = [("B77W", "Boeing 777-300ER", 64.8), ("B789", "Boeing 787-9", 60.1),
              ("A359", "Airbus A350-900", 64.8), ("A333", "Airbus A330-300", 60.3),
              ("A388", "Airbus A380-800", 79.8), ("B748", "Boeing 747-8", 68.4)]
_BUSINESS = [("GLF6", "Gulfstream G650", 30.4), ("C68A", "Cessna Citation Latitude", 22.1),
             ("E55P", "Embraer Phenom 300", 15.9), ("CL35", "Bombardier Challenger 350", 21.0),
             ("FA7X", "Dassault Falcon 7X", 26.2)]
_LIGHT = [("C172", "Cessna 172 Skyhawk", 11.0), ("P28A", "Piper PA-28 Cherokee", 9.1),
          ("SR22", "Cirrus SR22", 11.7), ("DA40", "Diamond DA40", 11.9),
          ("C208", "Cessna 208 Caravan", 15.9)]
_SHORT_HAUL_LIMIT_NM = 2200
# A spread of types, so that every shape flies (docs/ARCHITECTURE.md, "Plane shapes",
# "--source fake"): a share of the short-haul airliners and of the light aircraft fly one
# of these instead, drawn from a generator of their own seeded by the address, so the
# fleet's own draws stay as they were. (share, [(type code, type, wingspan, highest cruise
# in knots and feet or None)]): the turboprop airliners cruise lower and slower than jets.
_TURBOPROP_CRUISE = (300.0, 25000)
_TYPE_SPREAD = {
    "airliner": (0.25, [("AT76", "ATR 72-600", 27.1, _TURBOPROP_CRUISE),
                        ("DH8D", "De Havilland Canada Dash 8-400", 28.4, _TURBOPROP_CRUISE),
                        ("CRJ9", "Bombardier CRJ900", 24.9, None)]),
    "light": (1 / 3, [("DA42", "Diamond DA42 Twin Star", 13.4, None), ("BE58", "Beechcraft Baron 58", 11.5, None),
                      ("PC12", "Pilatus PC-12", 16.3, None), ("B350", "Beechcraft King Air 350", 17.7, None)]),
}
# The made-up flight line (docs/ARCHITECTURE.md, "Plane shapes", "--source fake"): one parked
# plane of every shape, in two rows of seven, every one pointing to FLIGHT_LINE_HEADING.
# Address, callsign (its registration), class, type code, type, wingspan.
FLIGHT_LINE = (
    ("000b10", "QXSHA", 1, "A388", "Airbus A380-800", 79.8),
    ("000b11", "QXSHB", 1, "B77W", "Boeing 777-300ER", 64.8),
    ("000b12", "QXSHC", 1, "A20N", "Airbus A320neo", 35.8),
    ("000b13", "QXSHD", 1, "CRJ9", "Bombardier CRJ900", 24.9),
    ("000b14", "QXSHE", 1, "AT76", "ATR 72-600", 27.1),
    ("000b15", "QXSHF", 4, "C30J", "Lockheed Martin C-130J Hercules", 40.4),
    ("000b16", "QXSHG", 2, "C172", "Cessna 172 Skyhawk", 11.0),
    ("000b17", "QXSHH", 2, "DA42", "Diamond DA42 Twin Star", 13.4),
    ("000b18", "QXSHI", 3, "EC35", "Airbus Helicopters H135", 10.2),
    ("000b19", "QXSHJ", 4, "EUFI", "Eurofighter Typhoon", 11.0),
    ("000b1a", "QXSHK", 2, "GLID", "Glider", 15.0),
    ("000b1b", "QXSHL", 0, "BALL", "Hot-air balloon", None),
    ("000b1c", "QXSHM", 4, "Q9", "General Atomics MQ-9 Reaper", 20.0),
    ("000b1d", "QXSHN", 0, None, None, None),
)
FLIGHT_LINE_AT = (60.380, 25.100)   # the first plane; the rows run east, the second one 300 m south
FLIGHT_LINE_SPACING_NM = 0.162      # 300 metres
FLIGHT_LINE_HEADING = 45.0

# Invented airlines (code, name), so no made-up flight looks like a real one.
_AIRLINES = [("BRL", "Borealis Air"), ("MDN", "Meridian Airways"), ("AUP", "Aurora Pacific"),
             ("CBJ", "Cobalt Jet"), ("TLW", "Tradewind Airlines"), ("HLX", "Helix Air"),
             ("SNR", "Sunrise Airways"), ("KST", "Keystone Air"), ("ORC", "Orchid Airlines"),
             ("ZPH", "Zephyr Air"), ("NVA", "Nova Atlantic"), ("PLC", "Pelican Global")]
_REGISTRATIONS = ["G-XXXX", "D-AXXX", "N###XX", "F-GXXX", "PH-XXX", "VH-XXX", "C-GXXX",
                  "JA###X", "B-####", "A6-XXX", "9V-XXX", "OH-XXX"]
# The plane filter (docs/ARCHITECTURE.md, "Plane filters", "--source fake"): the
# made-up airline that flies cargo, and how many made-up planes send no type code.
_CARGO_AIRLINES = frozenset(("PLC",))
NO_TYPE_CODE_SHARE = 0.03


def fake_airline_names() -> dict[str, str]:
    """The airlines' names GET /api/state gives with --source fake: the made-up ones."""
    return dict(_AIRLINES)


def plane_filter_facts(address: str, cls: int, callsign: str, code: str | None, fixed: bool = False) -> tuple:
    """A made-up plane's facts for the plane filter: airline (from its callsign),
    type code (none for 3 in 100, drawn from a generator of its own seeded by
    the address, so the fleet's own draws stay as they were; the fixed planes
    always send theirs), the country of its made-up address (the real table:
    many made-up addresses lie in no country's block) and its kind; and its
    shape (docs/ARCHITECTURE.md, "Plane shapes"), worked out as for a real one."""
    airline = planefacts.airline_of(callsign)
    if not fixed and random.Random(f"plane-filter:{address}").random() < NO_TYPE_CODE_SHARE:
        code = None
    category = {1: "A3", 2: "A1", 5: "A2"}.get(cls, "")
    return (airline, code, planefacts.country_of(address),
            planefacts.kind_of(cls, category, airline, code, _CARGO_AIRLINES),
            planefacts.shape_of(code, category, cls))

# The fixed planes, and the one that is there only once the search has looked
# it up: address, callsign, registration, class, type code, type, wingspan,
# operator, feet, knots, and the middle of the small circle it flies round.
FIXED_PLANES = (
    ("000b01", "BRL204", "QX-TBA", 1, "A20N", "Airbus A320neo", 35.8, "Borealis Air", 12000, 250,
     60.30, 24.90),
    ("000b02", "QXTBB", "QX-TBB", 5, "GLF6", "Gulfstream G650", 30.4, "Charter operator", 9000, 220,
     51.47, -0.45),
)
HIDDEN_PLANE = ("000b09", "BRL9001", "QX-FAR", 1, "B789", "Boeing 787-9", 60.1, "Borealis Air", 39000,
                480, -30.0, -20.0)
_RESERVED_CALLSIGNS = frozenset(("BRL204", "BRL9001"))
CIRCLE_NM = 2.0             # how far from its middle a fixed plane flies

# The ports and airports' cards (docs/ARCHITECTURE.md, "Ports and airports on the map",
# "--source fake"): the made-up fleet's Helsinki stands where the made-up place list's
# Harjuvik Testfield Airport stands, so its flights there are flights to and from that
# airport, by the made-up airport's codes (IATA, ICAO, name, town, country).
TWIN_AIRPORTS = {"HEL": ("QHX", "QQHV", "Harjuvik Testfield Airport", "Harjuvik", "Finland")}
# Planes hidden at their owners' request: the flight line's plane without a type always,
# and about one made-up plane in twenty (drawn from a generator of its own seeded by the
# address, so the fleet's own draws stay as they were). Never listed on a card.
PRIVATE_PLANES = frozenset(("000b1d",))
PRIVATE_SHARE = 0.05

# Squawk codes use the digits 0 to 7 only.
_OCTAL = str.maketrans("89", "01")


def _routes() -> dict[int, tuple[list[int], list[float]]]:
    """For each airport, where its flights go: neither a hop nor beyond any
    airliner's range, and nearer places more often."""
    routes = {}
    for a, origin in enumerate(AIRPORTS):
        ends, weights = [], []
        for b, destination in enumerate(AIRPORTS):
            nm = distance_nm(origin[2:], destination[2:])
            if 150 <= nm <= 7500:
                ends.append(b)
                weights.append(1 / (nm + 300))
        routes[a] = (ends, weights)
    return routes


_ROUTES = _routes()


class PlaneFleet(Fleet):
    kind = KIND_PLANE
    prefix = "p:"
    count = PLANE_COUNT
    roles = {"airliner": 91, "business": 5, "light": 4}

    def spawn(self, role: str, now: float, fresh: bool) -> Craft:
        rng = self.rng
        a = rng.randrange(len(AIRPORTS))
        origin = AIRPORTS[a]
        registration = _fill(rng, rng.choice(_REGISTRATIONS))
        route = None
        if role == "light":
            end = move(origin[2:], rng.uniform(0, 360), rng.uniform(60, 250))
            track = Track([origin[2:], end])
            code, model, span = rng.choice(_LIGHT)
            cls, operator, callsign = 2, "Private owner", registration.replace("-", "")
            destination = "Local flight"
            cruise = (rng.uniform(95, 150), rng.randrange(2500, 10000, 500), 15.0)
        else:
            ends, weights = _ROUTES[a]
            target = AIRPORTS[rng.choices(ends, weights)[0]]
            track = Track([origin[2:], target[2:]])
            destination = f"{target[0]} {target[1]}"
            route = (origin, target)
            climb_nm = min(110.0, track.length / 3)
            if role == "business":
                code, model, span = rng.choice(_BUSINESS)
                cls, operator, callsign = 5, "Charter operator", registration.replace("-", "")
                cruise = (rng.uniform(400, 480), rng.randrange(39000, 46000, 1000), climb_nm)
            else:
                short = track.length < _SHORT_HAUL_LIMIT_NM
                code, model, span = rng.choice(_SHORT_HAUL if short else _LONG_HAUL)
                airline, operator = rng.choice(_AIRLINES)
                cls, callsign = 1, f"{airline}{rng.randrange(1, 9999)}"
                while callsign in _RESERVED_CALLSIGNS:     # those are the fixed planes'
                    callsign = f"{airline}{rng.randrange(1, 9999)}"
                cruise = (rng.uniform(380, 500), rng.randrange(30000, 42000, 1000), climb_nm)
        facts = {
            "callsign": callsign, "registration": registration, "type": f"{model} ({code})",
            "operator": operator, "origin": f"{origin[0]} {origin[1]}",
            "destination": destination, "squawk": _fill(rng, "####").translate(_OCTAL),
            # The route the made-up planes "hold" for the airport cards (FakeSource.route_of).
            "route": route,
            "wind": rng.uniform(-45, 45),   # along-track wind, knots
            "drift": rng.uniform(-4, 4),    # degrees the nose points off the track
        }
        craft = Craft(id=self.new_id(lambda: f"{rng.randrange(16 ** 6):06x}"), cls=cls,
                      name=callsign, size=span, role=role, interval=(5, 15), facts=facts,
                      track=track, cruise=cruise,
                      dist=0.0 if fresh else rng.uniform(0, track.length))
        address = craft.id[len(self.prefix):]
        spread = _TYPE_SPREAD.get(role)
        if spread and (role != "airliner" or track.length < _SHORT_HAUL_LIMIT_NM):
            share, types = spread
            draws = random.Random(f"plane-type:{address}")
            if draws.random() < share:
                code, model, span, most = draws.choice(types)
                craft.size = span
                facts["type"] = f"{model} ({code})"
                if most:
                    craft.cruise = (min(cruise[0], most[0]), min(cruise[1], most[1]), cruise[2])
        facts["filter"] = plane_filter_facts(address, cls, callsign, code)
        return craft

    def reserved(self, candidate: str) -> bool:
        return candidate.startswith("p:000b")       # 000b00 to 000bff: the fixed planes'

    def fixed(self) -> list[Craft]:
        return ([self._fixed_plane(plane, "fixed") for plane in FIXED_PLANES]
                + [self._parked_plane(n, plane) for n, plane in enumerate(FLIGHT_LINE)])

    def _parked_plane(self, n: int, plane: tuple) -> Craft:
        """One plane of the made-up flight line: on the ground, still, pointing to 045."""
        address, callsign, cls, code, model, span = plane
        row, place = divmod(n, 7)
        lat, lon = move(move(FLIGHT_LINE_AT, 180.0, row * FLIGHT_LINE_SPACING_NM), 90.0,
                        place * FLIGHT_LINE_SPACING_NM)
        registration = f"{callsign[:2]}-{callsign[2:]}"
        facts = {
            "callsign": callsign, "registration": registration,
            "type": f"{model} ({code})" if code else None,
            "operator": "Flight line (made-up)", "origin": "Flight line (made-up)", "destination": "Parked",
            "squawk": "2000", "wind": 0.0, "drift": 0.0,
            "filter": plane_filter_facts(address, cls, callsign, code, fixed=True),
        }
        return Craft(id=f"{self.prefix}{address}", cls=cls, name=callsign, size=span, role="parked",
                     interval=(5, 15), facts=facts, lat=round(lat, 6), lon=round(lon, 6),
                     heading=FLIGHT_LINE_HEADING, alt=0)

    def _fixed_plane(self, plane: tuple, role: str) -> Craft:
        address, callsign, registration, cls, code, model, span, operator, feet, knots, lat, lon = plane
        middle = (lat, lon)
        ring = [move(middle, bearing_deg, CIRCLE_NM) for bearing_deg in range(0, 360, 30)]
        facts = {
            "callsign": callsign, "registration": registration, "type": f"{model} ({code})",
            "operator": operator, "origin": "Test flight (made-up)", "destination": "Holding over the test area",
            "squawk": "1200" if cls == 5 else "2000", "wind": 0.0, "drift": 0.0,
            "filter": plane_filter_facts(address, cls, callsign, code, fixed=True),
        }
        return Craft(id=f"{self.prefix}{address}", cls=cls, name=callsign, size=span, role=role,
                     interval=(5, 15), facts=facts, track=Track(ring + ring[:1]), loops=True,
                     cruise=(float(knots), float(feet), 0.0))

    def reveal(self, now: float) -> Craft:
        """The hidden plane, put in the fleet (or kept longer) because the search looked it up."""
        craft = self.crafts.get(f"{self.prefix}{HIDDEN_PLANE[0]}")
        if craft is None:
            craft = self._fixed_plane(HIDDEN_PLANE, "found")
            self._add(craft, now)
        craft.leaves_at = now + FOUND_KEEP_SECONDS
        return craft

    def place(self, craft: Craft) -> None:
        craft.lat, craft.lon, craft.course = craft.track.at(craft.dist)
        craft.heading = (craft.course + craft.facts["drift"]) % 360
        if craft.role in ("fixed", "found"):
            # Round and round its small circle, level.
            craft.speed, craft.alt, craft.vertical_rate = craft.cruise[0], craft.cruise[1], 0
            return
        cruise_kn, cruise_ft, climb_nm = craft.cruise
        remaining = craft.track.length - craft.dist
        # 0 on the ground, 1 at cruise: climbs after take-off, descends before landing.
        level = max(0.0, min(1.0, craft.dist / climb_nm, remaining / climb_nm))
        slowest = max(60.0, cruise_kn * 0.4)
        craft.alt = round(cruise_ft * level / 25) * 25
        craft.speed = slowest + (cruise_kn - slowest) * level
        steep = 700 if craft.cls == 2 else 1800
        craft.vertical_rate = 0 if level == 1 else steep if craft.dist < remaining else -steep

    def _item(self, craft: Craft) -> list:
        """The 17-field plane ITEM: the made-up facts of the plane filter and the shape at the end."""
        return super()._item(craft) + list(craft.facts["filter"])

    def fields(self, craft: Craft) -> list[tuple[str, str]]:
        facts = craft.facts
        rows = [
            ("Callsign", facts["callsign"]),
            ("Registration", facts["registration"]),
            ("Type", facts["type"]),
            ("Class", PLANE_CLASSES[craft.cls]),
            ("Operator", facts["operator"]),
            ("Origin", facts["origin"]),
            ("Destination", facts["destination"]),
            ("Altitude", f"{craft.alt:,.0f} ft"),
            ("Ground speed", f"{craft.speed:.0f} kn"),
            ("True airspeed", f"{craft.speed - facts['wind']:.0f} kn"),
            ("Vertical rate", f"{craft.vertical_rate:+,d} ft/min" if craft.vertical_rate else "level"),
            ("Track", _degrees(craft.course)),
            ("Heading", _degrees(craft.heading)),
            ("Squawk", facts["squawk"]),
            ("ICAO address", craft.id[len(self.prefix):].upper()),
            ("Wingspan", None if craft.size is None else f"{craft.size} m"),
        ]
        # (A plane of the flight line may have no type and no wingspan: those rows are left out.)
        return [(label, value) for label, value in rows if value is not None]


def _route_end(airport: tuple) -> dict:
    """One end of a made-up route as Source.route_of gives it."""
    code, name, lat, lon = airport
    twin = TWIN_AIRPORTS.get(code)
    if twin:
        return {"iata": twin[0], "icao": twin[1], "name": twin[2], "town": twin[3], "country": twin[4],
                "lat": lat, "lon": lon}
    return {"iata": code, "icao": None, "name": name, "town": None, "country": None, "lat": lat, "lon": lon}


# ------------------------------------------------------------- the source

# How far back the trail of a craft reaches when it is first looked at:
# (points, seconds between them).
_HISTORY = {KIND_SHIP: (40, 300.0), KIND_PLANE: (40, 30.0)}


class FakeSource(Source):
    """Feeds one made-up fleet into the world while its layer is on."""

    def __init__(self, world: World, source_id: str, label: str, kind: str,
                 fleet_class: type[Fleet], seed: int):
        super().__init__(world)
        self.id, self.label, self.kind = source_id, label, kind
        self._fleet_class = fleet_class
        self._seed = seed
        self._fleet: Fleet | None = None
        # Planes the tests mark as hidden at their owners' request now (POST /api/test/favourites):
        # every part of the app then treats them as hidden, as it would a real feed's mark.
        self._hidden_now: set[str] = set()
        # Ships and planes the tests put out of range (POST /api/test/favourites {"drop"}): not sent on.
        self._dropped: set[str] = set()

    def hide(self, object_id: str) -> None:
        """--source fake only: this plane is from now on hidden at its owner's request."""
        self._hidden_now.add(object_id)

    def show(self, object_id: str) -> None:
        """The opposite of hide(): its own made-up mark (if any) holds again."""
        self._hidden_now.discard(object_id)

    def drop(self, object_id: str) -> bool:
        """--source fake only: this ship or plane goes out of range (gone from the picture, its reports not
        sent on) until back(). False when this feed does not have it."""
        if self.world.owner(object_id) != self.id and object_id not in self._dropped:
            return False
        self._dropped.add(object_id)
        self.world.remove(self.id, [object_id])
        return True

    def back(self, object_id: str) -> bool:
        """The opposite of drop(): its next report brings it back."""
        if object_id not in self._dropped:
            return False
        self._dropped.discard(object_id)
        return True

    async def run(self) -> None:
        self._fleet = self._fleet_class(self._seed, time.time())
        self._fleet.follow(self.followed)
        try:
            while True:
                items, gone = self._fleet.step(time.time())
                if self._dropped:
                    items = [item for item in items if item[0] not in self._dropped]
                self.world.remove(self.id, gone)
                self.world.update(self.id, items)
                self.state = "live"
                await asyncio.sleep(STEP_SECONDS)
        finally:
            self._fleet = None

    def set_follow(self, object_id: str | None) -> None:
        super().set_follow(object_id)
        if self._fleet is not None:
            self._fleet.follow(object_id)

    async def describe(self, object_id: str) -> list[tuple[str, str]]:
        craft = self._fleet.crafts.get(object_id) if self._fleet else None
        if craft is None:
            return []
        if not craft.trail_seeded:
            craft.trail_seeded = True
            self.world.seed_trail(object_id, self._fleet.history(craft, *_HISTORY[self._fleet.kind]))
        return self._fleet.fields(craft)

    def destination_of(self, object_id: str) -> str | None:
        craft = self._fleet.crafts.get(object_id) if self._fleet and self.kind == "ships" else None
        return craft.facts.get("destination") if craft is not None else None

    def route_of(self, object_id: str) -> dict | None:
        craft = self._fleet.crafts.get(object_id) if self._fleet and self.kind == "planes" else None
        route = craft.facts.get("route") if craft is not None else None
        if not route:
            return None
        return {"origin": _route_end(route[0]), "destination": _route_end(route[1])}

    def hidden(self, object_id: str) -> bool:
        if self.kind != "planes" or not object_id.startswith("p:"):
            return False
        if object_id in self._hidden_now:
            return True
        address = object_id[2:]
        return address in PRIVATE_PLANES or (
            not address.startswith("000b") and random.Random(f"privacy:{address}").random() < PRIVATE_SHARE)

    def facts(self, object_id: str) -> dict:
        craft = self._fleet.crafts.get(object_id) if self._fleet else None
        if craft is None:
            return {}
        names = ("imo", "callsign", "flag", "type") if self.kind == "ships" else (
            "callsign", "registration", "type", "operator")
        return {name: craft.facts[name] for name in names if craft.facts.get(name)}

    @property
    def offers_lookup(self) -> bool:
        return self.kind == "planes"

    async def lookup(self, by: str, value: str) -> list[str] | None:
        """The made-up lookup: it knows the hidden plane only (by its callsign,
        registration or address) and answers after a pretended moment."""
        if self.kind != "planes" or self._fleet is None:
            return None
        await asyncio.sleep(LOOKUP_SECONDS)
        fleet = self._fleet
        if fleet is None:
            return None                         # the layer went off meanwhile
        address, callsign, registration = HIDDEN_PLANE[:3]
        known = {"callsign": callsign, "registration": registration.replace("-", ""), "hex": address.upper()}
        if by not in known or "".join(c for c in str(value).upper() if c.isalnum()) != known[by]:
            return []
        now = time.time()
        craft = fleet.reveal(now)
        if craft.id == fleet.followed:
            craft.next_report = min(craft.next_report, now)
        self.world.update(self.id, [fleet._item(craft)])
        return [craft.id]
