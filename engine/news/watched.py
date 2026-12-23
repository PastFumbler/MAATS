"""Watched areas (part 1): your own areas of the map, and which of the news held lies in each.

docs/ARCHITECTURE.md, "Watched areas (part 1)", is the contract.

    areas = WatchedAreas(home / "areas.json")        # read once, at start
    watch = Watcher(store, areas, places_of)         # places_of(): the place lists (a PlaceDB), or None
    watch.poke()                                     # the news changed: look again soon
    await watch.fresh()                              # before an answer: a pass that is due, waited for a moment
    watch.looking()                                  # still due or under way after that: the answer says so
    watch.listing() / watch.items_of(area_id)        # the answers of GET /api/areas and GET /api/areas/<id>
    status, words, area = await areas.create(name, shape)
    await watch.stop()                               # the app closes: what waits is written

An area is a box (west, south, east, north; west greater than east spans the
180 degree line) or a closed loop of 4 to 200 points drawn by hand. The news
is matched with the very rules of "Look for news in this area"
(engine/news/area.py): an item lies in an area when it names one of the
places of the area (from the place lists on this PC), or when its own
position lies inside it. Only the news the app already holds is matched:
nothing is asked of anybody, no feed is added and no search is sent.

Matching runs off the engine's loop (in a thread, one area at a time) a few
seconds after the news changes. What is kept, in areas.json in the data
folder, is ONLY the areas themselves (name, shape, when made, when last
looked at) and, per area, a small record per item found: its id, its
source's id, when it was published, and its address (https, or nothing).
Never a headline, a place, a text or a publisher's name: those are shown
live, from what the news store still holds, and only for the sources that
are switched on. A record goes when its item has left the news (its source
has answered since the engine started and no longer has it), and in any case
14 days after its item was published once the item is not held.

"New" (the "While you were away" list): published after the user last
looked at the area, or first found after that: not yet recorded for the
area and taken in by the news after that moment, live or in a feed's first
answer (the ids of those, only, are kept for it). "Mark as seen" moves that
moment on.
"""

import asyncio
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import time
from dataclasses import dataclass, field, replace
from pathlib import Path

from .area import SPAN_LAT_MAX, SPAN_LON_MAX, TEXT_LOOKED_AT, area_keywords, bbox_problem, find_in_area, inside
from .area import span_of
from .model import ID_PATTERN as NEWS_ID

log = logging.getLogger(__name__)

VERSION = 1
AREAS_MOST = 20
NAME_MOST = 60
POINTS_LEAST = 4
POINTS_MOST = 200
DEGREES_LEAST = 0.01            # an area narrower or lower than this is too small
AREA_LEAST = 1e-4               # square degrees, for a loop
FOUND_DAYS = 14
FOUND_SECONDS = FOUND_DAYS * 86400.0
# At most this many records per area: 20 areas of 500 records of at most about 420 bytes each, the fresh ids and
# the shapes stay well under FILE_BYTES_MOST, so the app never writes a file it would then refuse to read.
FOUND_PER_AREA_MOST = 500
ROWS_MOST = 100                 # rows per list in an answer
LINK_MOST = 300                 # a longer address is not kept (none is needed in part 1)
FILE_BYTES_MOST = 8_000_000
WATCH_SECONDS = 5.0             # a pass this long after the news changed (as the "news" message)
WRITE_SECONDS = 60.0            # the watcher's records are written at most this often (a user's change at once)
ANSWER_WAIT_SECONDS = 1.0       # an answer waits this long at most for a pass under way
REPLACE_TRIES = 5               # os.replace, when another program holds the file a moment (Windows)
READ_TRIES = 5                  # reading it, likewise
REPLACE_PAUSE = 0.05
ROUND_BOX = 3
ROUND_RING = 4
FILE_NAME = "areas.json"

AREA_ID = re.compile(r"^a:[0-9a-f]{12}$")
_CONTROL = re.compile(r"[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")
_SPACE = re.compile(r"\s")

# The refusals, in plain words (each a sentence).
NAME_MISSING = "Give the area a name."
NAME_LONG = f"The name is too long. Use at most {NAME_MOST} letters."
NAME_TAKEN = "You already have an area with that name. Choose another name."
SHAPE_BAD = "That shape could not be read. Draw the area again."
SHAPE_FEW = f"The shape needs at least {POINTS_LEAST} corners. Draw it again."
SHAPE_MANY = f"The shape has more than {POINTS_MOST} points. Draw it again more simply."
SHAPE_OUTSIDE = "The area lies outside the map. Draw it again."
SHAPE_SMALL = "That area is too small. Draw a larger one."
SHAPE_LARGE = "That area is too large. Draw a smaller one."
SHAPE_POLE = "An area cannot go round the North or South Pole. Draw it beside the pole."
SHAPE_CROSSING = "The outline crosses itself. Draw it again without crossing."
LIMIT = f"You have {AREAS_MOST} watched areas, the most the app keeps. Remove one to add another."
GONE = "That area is not watched any more."
UNSAVED = "The watched areas could not be saved on this PC. Please try again."
WANT_NEW = "Send a name and a shape."
WANT_NAME = "Send a new name."
WANT_SHAPE = "Send a new shape."
WANT_SEEN = "Send the time you looked."
NOTHING_AFTER = "Nothing may follow the address."


# ------------------------------------------------------------------ names


def clean_name(raw) -> tuple[str | None, str | None]:
    """(the name as kept, None) or (None, why not): control and direction characters become spaces, runs of
    spaces one, and the ends are trimmed; 1 to NAME_MOST characters. Whether it is taken is the store's to say."""
    if not isinstance(raw, str):
        return None, NAME_MISSING
    if len(raw) > 4 * NAME_MOST:
        return None, NAME_LONG
    name = " ".join(_CONTROL.sub(" ", raw).split())
    if not name:
        return None, NAME_MISSING
    if len(name) > NAME_MOST:
        return None, NAME_LONG
    return name, None


# ------------------------------------------------------------------ the 180 degree maths


def wrap(lon: float) -> float:
    """A longitude in [-180, 180)."""
    return ((lon + 180.0) % 360.0) - 180.0


def unwrap(lons) -> list[float]:
    """The longitudes of a loop made continuous: each step is the shorter way round (across 180 if need be)."""
    out: list[float] = []
    for lon in lons:
        out.append(lon if not out else out[-1] + wrap(lon - prev))
        prev = lon
    return out


def turns(lons) -> float:
    """How many times a closed loop goes round the earth (0 for a loop that does not go round a pole)."""
    if not lons:
        return 0.0
    total = sum(wrap(b - a) for a, b in zip(lons, list(lons[1:]) + [lons[0]]))
    return total / 360.0


def shoelace(points) -> float:
    """The signed area of a loop of (x, y), in square degrees."""
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, list(points[1:]) + [points[0]])) / 2.0


def _orient(a, b, c) -> int:
    value = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    return 0 if abs(value) < 1e-12 else (1 if value > 0 else -1)


def _within(a, b, c) -> bool:
    return (min(a[0], b[0]) - 1e-12 <= c[0] <= max(a[0], b[0]) + 1e-12
            and min(a[1], b[1]) - 1e-12 <= c[1] <= max(a[1], b[1]) + 1e-12)


def _meet(a, b, c, d) -> bool:
    """Do the segments a-b and c-d cross or touch (a touch or a collinear overlap counts)."""
    o1, o2, o3, o4 = _orient(a, b, c), _orient(a, b, d), _orient(c, d, a), _orient(c, d, b)
    if o1 != o2 and o3 != o4:
        return True
    return ((o1 == 0 and _within(a, b, c)) or (o2 == 0 and _within(a, b, d))
            or (o3 == 0 and _within(c, d, a)) or (o4 == 0 and _within(c, d, b)))


def crosses(points) -> bool:
    """Does a closed loop of (x, y) cross or touch itself: every pair of edges that are not neighbours."""
    count = len(points)
    edges = [(points[i], points[(i + 1) % count]) for i in range(count)]
    for i in range(count):
        a, b = edges[i]
        for j in range(i + 2, count):
            if i == 0 and j == count - 1:
                continue                # the closing edge and the first one share a corner
            c, d = edges[j]
            if _meet(a, b, c, d):
                return True
    return False


def in_loop(x: float, y: float, points) -> bool:
    """Is (x, y) inside a closed loop of (x, y), or on its edge (even-odd rule)."""
    inside_now = False
    count = len(points)
    for i in range(count):
        a, b = points[i], points[(i + 1) % count]
        cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
        if (abs(cross) <= 1e-9 and min(a[0], b[0]) - 1e-9 <= x <= max(a[0], b[0]) + 1e-9
                and min(a[1], b[1]) - 1e-9 <= y <= max(a[1], b[1]) + 1e-9):
            return True
        if (a[1] > y) != (b[1] > y):
            meets = a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            if x < meets:
                inside_now = not inside_now
    return inside_now


# ------------------------------------------------------------------ shapes


@dataclass(frozen=True)
class Shape:
    kind: str                                   # "box" | "ring"
    points: tuple                               # box: (w, s, e, n); ring: ((lon, lat), ...) open, wrapped
    bbox: tuple                                 # (w, s, e, n); west greater than east across the 180 degree line
    loop: tuple = ()                            # ring: ((u, lat), ...) with u continuous across 180
    low: float = 0.0                            # ring: the least and the greatest u
    high: float = 0.0

    def wire(self) -> dict:
        if self.kind == "box":
            return {"box": list(self.points)}
        return {"ring": [[lon, lat] for lon, lat in self.points]}

    @property
    def key(self) -> str:
        return json.dumps(self.wire(), separators=(",", ":"))

    def contains(self, lat, lon) -> bool:
        """Does a point lie in the area (on its edge counts). A box: exactly "Look for news in this area"'s rule."""
        if lat is None or lon is None:
            return False
        if self.kind == "box":
            return inside(lat, lon, self.points)
        if not self.bbox[1] <= lat <= self.bbox[3]:
            return False
        middle = (self.low + self.high) / 2.0
        x = lon + 360.0 * round((middle - lon) / 360.0)
        if x < self.low - 1e-9 or x > self.high + 1e-9:
            return False
        return in_loop(x, lat, self.loop)


def _number(value) -> bool:
    # (The size first: math.isfinite(10**400) cannot even turn it into a float.)
    return (isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) <= 360
            and math.isfinite(value))


def shape_of(raw) -> tuple[Shape | None, str | None]:
    """(the shape, None) or (None, why not, in plain words): {"box": [w, s, e, n]} or {"ring": [[lon, lat], ...]}."""
    if not isinstance(raw, dict) or len(raw) != 1:
        return None, SHAPE_BAD
    if "box" in raw:
        return _box(raw["box"])
    if "ring" in raw:
        return _ring(raw["ring"])
    return None, SHAPE_BAD


def _box(raw) -> tuple[Shape | None, str | None]:
    if not isinstance(raw, list) or len(raw) != 4 or not all(_number(value) for value in raw):
        return None, SHAPE_BAD
    west, south, east, north = (round(float(value), ROUND_BOX) + 0.0 for value in raw)
    if west == 180.0:
        west = -180.0
    if not (-180 <= west <= 180 and -180 <= east <= 180 and -90 <= south <= 90 and -90 <= north <= 90):
        return None, SHAPE_OUTSIDE
    if south >= north or span_of(west, east) < DEGREES_LEAST or north - south < DEGREES_LEAST:
        return None, SHAPE_SMALL
    if span_of(west, east) > SPAN_LON_MAX or north - south > SPAN_LAT_MAX:
        return None, SHAPE_LARGE
    box = (west, south, east, north)
    if bbox_problem(list(box)) is not None:
        return None, SHAPE_BAD
    return Shape("box", box, box), None


def _ring(raw) -> tuple[Shape | None, str | None]:
    if not isinstance(raw, list):
        return None, SHAPE_BAD
    if len(raw) > POINTS_MOST + 1:
        return None, SHAPE_MANY
    points: list[tuple[float, float]] = []
    for entry in raw:
        if not isinstance(entry, list) or len(entry) != 2 or not all(_number(value) for value in entry):
            return None, SHAPE_BAD
        lon, lat = float(entry[0]), float(entry[1])
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            return None, SHAPE_OUTSIDE
        lon, lat = round(lon, ROUND_RING) + 0.0, round(lat, ROUND_RING) + 0.0
        if lon == 180.0:
            lon = -180.0
        if not points or points[-1] != (lon, lat):
            points.append((lon, lat))
    if len(points) > 1 and points[-1] == points[0]:
        points.pop()
    if len(points) < POINTS_LEAST:
        return None, SHAPE_FEW
    if len(points) > POINTS_MOST:
        return None, SHAPE_MANY
    lons = [lon for lon, _lat in points]
    if abs(turns(lons)) >= 0.5:
        return None, SHAPE_POLE
    us = unwrap(lons)
    loop = tuple((u, lat) for u, (_lon, lat) in zip(us, points))
    low, high = min(us), max(us)
    south, north = min(lat for _u, lat in loop), max(lat for _u, lat in loop)
    if high - low > SPAN_LON_MAX or north - south > SPAN_LAT_MAX:
        return None, SHAPE_LARGE
    if high - low < DEGREES_LEAST or north - south < DEGREES_LEAST:
        return None, SHAPE_SMALL
    if crosses(loop):
        return None, SHAPE_CROSSING
    if abs(shoelace(loop)) < AREA_LEAST:
        return None, SHAPE_SMALL
    west, east = wrap(low), wrap(high)
    if east == -180.0:
        east = 180.0
    bbox = (west, south, east, north)
    if bbox_problem(list(bbox)) is not None:
        return None, SHAPE_LARGE
    return Shape("ring", tuple(points), bbox, loop, low, high), None


# ------------------------------------------------------------------ areas and their records


@dataclass(frozen=True)
class Record:
    """What is kept of an item found in an area: never its headline."""
    n: str                  # the item's id
    s: str                  # its source's id (the id's middle part)
    p: float                # when it was published
    l: str | None           # its address (https), or None

    def wire(self) -> list:
        return [self.n, self.s, self.p, self.l]


@dataclass
class Area:
    id: str
    name: str
    shape: Shape
    created: float
    last_looked: float
    found: dict[str, Record] = field(default_factory=dict)
    # The items first found after the user last looked (ids only): new whatever their publish time.
    fresh: set[str] = field(default_factory=set)

    def is_new(self, record: Record) -> bool:
        return record.p > self.last_looked or record.n in self.fresh

    def copy(self) -> "Area":
        return replace(self, found=dict(self.found), fresh=set(self.fresh))

    def wire(self) -> dict:
        return {"id": self.id, "name": self.name, "shape": self.shape.wire(), "created": self.created,
                "last_looked": self.last_looked, "found": [record.wire() for record in self.found.values()],
                "fresh": sorted(item_id for item_id in self.fresh if item_id in self.found)}


def clean_link(value) -> str | None:
    """An address worth keeping: https, no space or control character, at most LINK_MOST characters."""
    if (not isinstance(value, str) or not value.startswith("https://") or len(value) > LINK_MOST
            or _SPACE.search(value) or _CONTROL.search(value)):
        return None
    return value


def _moment(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def _record_of(raw) -> Record | None:
    if not isinstance(raw, list) or len(raw) != 4:
        return None
    item_id, source_id, published, link = raw
    if not isinstance(item_id, str) or not NEWS_ID.match(item_id) or source_id != item_id.split(":")[1]:
        return None
    published = _moment(published)
    if published is None or (link is not None and clean_link(link) != link):
        return None
    return Record(item_id, source_id, published, link)


def _area_of(raw, taken: set[str]) -> Area | None:
    if not isinstance(raw, dict):
        return None
    area_id, name = raw.get("id"), raw.get("name")
    if not isinstance(area_id, str) or not AREA_ID.match(area_id) or area_id in taken:
        return None
    if clean_name(name) != (name, None):
        return None
    shape, _words = shape_of(raw.get("shape"))
    created, last_looked = _moment(raw.get("created")), _moment(raw.get("last_looked"))
    found, fresh = raw.get("found", []), raw.get("fresh", [])
    if shape is None or created is None or last_looked is None or not isinstance(found, list) \
            or not isinstance(fresh, list):
        return None
    records: dict[str, Record] = {}
    for row in found:
        record = _record_of(row)
        if record is not None and record.n not in records and len(records) < FOUND_PER_AREA_MOST:
            records[record.n] = record
    return Area(area_id, name, shape, created, last_looked, records,
                {item_id for item_id in fresh if isinstance(item_id, str) and item_id in records})


def _unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def write_atomic(path: Path, text: str) -> bool:
    """The whole file or nothing: a draft beside it, flushed to the disk, then put in its place (tried again
    for a moment while another program holds the file, as Windows' virus check may). False when it could not
    be written (logged by the error's type only: its message would name the folder)."""
    draft = path.with_name(path.name + ".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(draft, "w", encoding="utf-8", newline="\n") as out:
            out.write(text)
            out.flush()
            os.fsync(out.fileno())
        for attempt in range(REPLACE_TRIES):
            try:
                os.replace(draft, path)
                return True
            except PermissionError:
                if attempt == REPLACE_TRIES - 1:
                    raise
                time.sleep(REPLACE_PAUSE)
        return False
    except OSError as error:
        log.warning("%s could not be written (%s)", path.name, type(error).__name__)
        _unlink(draft)
        return False
    except BaseException:
        _unlink(draft)
        raise


class _TooLarge(Exception):
    """The file is larger than the app ever writes it."""


class WatchedAreas:
    """The areas, in the order they were made, and their file. Every change goes through `lock`."""

    def __init__(self, path: Path | None, clock=time.time):
        self.path = path
        self._clock = clock
        self.areas: list[Area] = []
        # False while the file is there but could not be read (another program held it): no change is written.
        self.loaded = True
        self.lock = asyncio.Lock()
        self._load()

    # ----------------------------------------------------------------- outside

    def get(self, area_id) -> Area | None:
        return next((area for area in self.areas if area.id == area_id), None)

    def dumps(self, areas: list[Area] | None = None) -> str:
        chosen = self.areas if areas is None else areas
        return json.dumps({"version": VERSION, "areas": [area.wire() for area in chosen]},
                          separators=(",", ":"), ensure_ascii=False)

    async def create(self, name_raw, shape_raw) -> tuple[int, str | None, Area | None]:
        async with self.lock:
            if not await self._ready():
                return 500, UNSAVED, None
            if len(self.areas) >= AREAS_MOST:
                return 409, LIMIT, None
            name, words = clean_name(name_raw)
            if name is None:
                return 400, words, None
            if self._taken(name):
                return 400, NAME_TAKEN, None
            shape, words = shape_of(shape_raw)
            if shape is None:
                return 400, words, None
            now = self._clock()
            taken = {area.id for area in self.areas}
            area_id = "a:" + secrets.token_hex(6)
            while area_id in taken:
                area_id = "a:" + secrets.token_hex(6)
            area = Area(area_id, name, shape, now, now)
            if not await self._commit([one.copy() for one in self.areas] + [area]):
                return 500, UNSAVED, None
            return 201, None, area

    async def rename(self, area_id, name_raw) -> tuple[int, str | None]:
        async with self.lock:
            if not await self._ready():
                return 500, UNSAVED
            if self.get(area_id) is None:
                return 404, GONE
            name, words = clean_name(name_raw)
            if name is None:
                return 400, words
            if self._taken(name, but=area_id):
                return 400, NAME_TAKEN
            return await self._change(area_id, lambda area: setattr(area, "name", name))

    async def reshape(self, area_id, shape_raw) -> tuple[int, str | None]:
        """A new shape: what was found in the old one goes, and the new one starts from now."""
        async with self.lock:
            if not await self._ready():
                return 500, UNSAVED
            if self.get(area_id) is None:
                return 404, GONE
            shape, words = shape_of(shape_raw)
            if shape is None:
                return 400, words
            now = self._clock()

            def redraw(area: Area) -> None:
                area.shape, area.found, area.fresh = shape, {}, set()
                area.last_looked = max(area.last_looked, now)
            return await self._change(area_id, redraw)

    async def remove(self, area_id) -> tuple[int, str | None]:
        async with self.lock:
            if not await self._ready():
                return 500, UNSAVED
            if self.get(area_id) is None:
                return 404, GONE
            if not await self._commit([one.copy() for one in self.areas if one.id != area_id]):
                return 500, UNSAVED
            return 200, None

    async def seen(self, area_id, at: float, still_fresh=lambda item_id, moment: False) -> tuple[int, str | None]:
        """The user looked at the area's list at `at` (no later than now; never moves back). An item first
        found after that stays new (`still_fresh(item_id, moment)` says so)."""
        async with self.lock:
            if not await self._ready():
                return 500, UNSAVED
            if self.get(area_id) is None:
                return 404, GONE
            moment = min(float(at), self._clock())

            def looked(area: Area) -> None:
                area.last_looked = max(area.last_looked, moment)
                area.fresh = {item_id for item_id in area.fresh if still_fresh(item_id, area.last_looked)}
            return await self._change(area_id, looked)

    async def again(self) -> None:
        """While the file could not be read (another program held it): it is tried again (GET /api/areas)."""
        if self.loaded:
            return
        async with self.lock:
            await self._ready()

    async def save(self) -> bool:
        """The file as the areas stand now (the watcher's records). Never over a file that could not be read."""
        async with self.lock:
            if not self.loaded:
                return False
            return await self._write(self.dumps())

    # ------------------------------------------------------------------ inside

    def _taken(self, name: str, but: str | None = None) -> bool:
        folded = name.casefold()
        return any(area.name.casefold() == folded for area in self.areas if area.id != but)

    async def _change(self, area_id: str, change) -> tuple[int, str | None]:
        """A user's change: made to a copy, written, and only then put in place (else nothing changes)."""
        areas = [one.copy() for one in self.areas]
        change(next(area for area in areas if area.id == area_id))
        if not await self._commit(areas):
            return 500, UNSAVED
        return 200, None

    async def _commit(self, areas: list[Area]) -> bool:
        if not self.loaded or not await self._write(self.dumps(areas)):
            return False
        self.areas = areas
        return True

    async def _write(self, text: str) -> bool:
        if self.path is None:
            return True
        return await asyncio.to_thread(write_atomic, self.path, text)

    def _set_aside(self, why: str) -> None:
        """A file that cannot be read is moved aside (never overwritten), and the list starts empty."""
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(self._clock()))
        log.warning("%s %s: it is kept aside and the list of watched areas starts empty", self.path.name, why)
        for number in range(1, 100):
            aside = self.path.with_name(f"areas-unreadable-{stamp}{'' if number == 1 else f'-{number}'}.json")
            if aside.exists():
                continue
            try:
                os.replace(self.path, aside)
            except OSError as error:
                log.warning("%s could not be kept aside (%s)", self.path.name, type(error).__name__)
            return

    def _read(self) -> str:
        """The file's text, tried again for a moment while another program holds it (as write_atomic does).
        FileNotFoundError when there is none; another OSError when it still cannot be read."""
        for attempt in range(READ_TRIES):
            try:
                if self.path.stat().st_size > FILE_BYTES_MOST:
                    raise _TooLarge()
                return self.path.read_text(encoding="utf-8")
            except (FileNotFoundError, _TooLarge, ValueError):
                raise
            except OSError:
                if attempt == READ_TRIES - 1:
                    raise
                time.sleep(REPLACE_PAUSE)
        raise OSError("not read")           # (never: the last try raises)

    def _load(self) -> None:
        """The file read, once at start (and again before a change while it could not be read). Only a file
        whose CONTENT is wrong is set aside; one that cannot be read at all (another program holds it) stays
        where it is, untouched, and every change is refused until it can be read: never written over unread."""
        if self.path is None:
            return
        try:
            text = self._read()
        except FileNotFoundError:
            self.areas, self.loaded = [], True
            return
        except _TooLarge:
            self._set_aside("is too large to read")
            self.areas, self.loaded = [], True
            return
        except ValueError as error:
            self._set_aside(f"could not be read ({type(error).__name__})")
            self.areas, self.loaded = [], True
            return
        except OSError as error:
            log.warning("%s could not be read now (%s): it is left as it is, and no change is saved until it "
                        "can be read", self.path.name, type(error).__name__)
            self.areas, self.loaded = [], False
            return
        try:
            stored = json.loads(text)
        except ValueError as error:
            self._set_aside(f"could not be read ({type(error).__name__})")
            self.areas, self.loaded = [], True
            return
        if not isinstance(stored, dict) or stored.get("version") != VERSION or not isinstance(stored.get("areas"), list):
            self._set_aside("is not of the expected shape")
            self.areas, self.loaded = [], True
            return
        areas: list[Area] = []
        taken: set[str] = set()
        names: set[str] = set()
        for raw in stored["areas"]:
            if len(areas) == AREAS_MOST:
                break
            area = _area_of(raw, taken)
            if area is None or area.name.casefold() in names:
                log.warning("an area of %s could not be read: it is left out", self.path.name)
                continue
            taken.add(area.id)
            names.add(area.name.casefold())
            areas.append(area)
        self.areas, self.loaded = areas, True

    async def _ready(self) -> bool:
        """Before a change (under `lock`): the file has been read. While it could not be, it is tried again;
        still unreadable, the change is refused (UNSAVED) rather than writing over areas never read."""
        if not self.loaded:
            await asyncio.to_thread(self._load)
        return self.loaded


# ------------------------------------------------------------------ the matching


@dataclass(frozen=True)
class HeldItem:
    """What a pass needs of an item held, taken on the engine's loop; in memory only, never written. It has the
    fields engine/news/area.py reads of a NewsItem, so the matching is the very code of "Look for news"."""
    id: str
    source_id: str
    kind: str
    title: str
    place: str | None
    text: str | None
    lat: float | None
    lon: float | None
    published: float
    arrival: str | None
    seen: float | None
    link: str | None
    sig: int

    @classmethod
    def of(cls, item, link) -> "HeldItem":
        text = item.text[:TEXT_LOOKED_AT] if item.kind != "press" and item.text else None
        return cls(item.id, item.source_id, item.kind, item.title, item.place, text, item.lat, item.lon,
                   float(item.published), item.arrival, item.seen, clean_link(link),
                   hash((item.title, item.place, text, item.lat, item.lon, float(item.published), clean_link(link))))


@dataclass(frozen=True)
class AreaView:
    """An area as a pass starts: copies only."""
    id: str
    shape: Shape
    created: float
    last_looked: float
    found: dict


@dataclass
class AreaResult:
    id: str
    key: str
    upserts: dict                   # item id -> Record
    drops: set
    fresh: dict                     # item id -> when it was taken in (first found after the user last looked)
    checked: dict                   # item id -> sig: what was looked at
    keywords: list


def shape_keywords(shape: Shape, places) -> list:
    """The names of an area's places (engine/news/area.py): a box's are those of "Look for news in this area";
    a loop keeps only the places whose point lies inside it. Runs in a thread (it reads the place file)."""
    contains = shape.contains if shape.kind == "ring" else None
    try:
        return area_keywords(list(shape.bbox), places, contains=contains)
    except sqlite3.Error as error:
        log.warning("watched areas: the place lists could not be read (%s); built-in list only", type(error).__name__)
        return area_keywords(list(shape.bbox), None, contains=contains)


def run_area(view: AreaView, held: list[HeldItem], held_all, answered, now: float, keywords, places,
             checked: dict | None) -> AreaResult:
    """One area's pass, in a thread: the items that lie in it now, what to add, change and drop."""
    shape = view.shape
    if keywords is None:
        keywords = shape_keywords(shape, places)
    checked = checked or {}
    todo = [one for one in held if checked.get(one.id) != one.sig]
    hits = {found.item.id: found.item
            for found in find_in_area(todo, keywords, list(shape.bbox), contains=shape.contains, most=None)}
    upserts: dict[str, Record] = {}
    drops: set[str] = set()
    fresh: dict[str, float] = {}
    for one in hits.values():
        record = Record(one.id, one.source_id, one.published, one.link)
        if view.found.get(one.id) != record:
            upserts[one.id] = record
        # First found after the user last looked: not recorded for the area yet, and taken in by the news after
        # that moment (and after the area was made), however it came (live, or in a feed's first answer).
        if (one.id not in view.found and one.seen is not None
                and one.seen > view.last_looked and one.seen >= view.created):
            fresh[one.id] = one.seen
    # Looked at again (its headline changed) and no longer in the area: its record goes.
    for one in todo:
        if one.id not in hits and one.id in view.found:
            drops.add(one.id)
    # Gone from the news: its source has answered since the start and no longer has it; or not held and old.
    for item_id, record in view.found.items():
        if item_id in held_all:
            continue
        if record.s in answered or now - record.p > FOUND_SECONDS:
            drops.add(item_id)
    kept = {item_id: record for item_id, record in view.found.items() if item_id not in drops}
    kept.update(upserts)
    if len(kept) > FOUND_PER_AREA_MOST:
        extra = sorted(kept.values(), key=lambda record: (record.n in held_all, record.p, record.n))
        for record in extra[:len(kept) - FOUND_PER_AREA_MOST]:
            drops.add(record.n)
            upserts.pop(record.n, None)
            fresh.pop(record.n, None)
    return AreaResult(view.id, shape.key, upserts, drops, fresh, {one.id: one.sig for one in held}, keywords)


def apply_result(area: Area, result: AreaResult) -> bool:
    """A pass's result put in the area as it stands now. True when anything changed."""
    changed = bool(result.upserts) or any(item_id in area.found for item_id in result.drops)
    area.found.update(result.upserts)
    for item_id in result.drops:
        area.found.pop(item_id, None)
        area.fresh.discard(item_id)
    for item_id, moment in result.fresh.items():
        if item_id in area.found and moment > area.last_looked and item_id not in area.fresh:
            area.fresh.add(item_id)
            changed = True
    return changed


class Watcher:
    """Keeps looking for news in each watched area, among the news held. Never on the loop's time: the
    snapshot is taken on the loop, the matching runs in a thread, one area at a time."""

    def __init__(self, store, areas: WatchedAreas, places_of=lambda: None, clock=time.time):
        self.store = store
        self.areas = areas
        self._places_of = places_of
        self._clock = clock
        self.delay = WATCH_SECONDS
        self.write_after = WRITE_SECONDS
        self.passes = 0                 # for the tests
        self._lock = asyncio.Lock()
        self._rev_done: int | None = None
        self._keywords: dict[str, list] = {}
        self._checked: dict[str, tuple[str, dict]] = {}
        self._due = False
        self._write_due = False
        self._dirty = False
        self._stopped = False
        self._tasks: set[asyncio.Task] = set()

    # ----------------------------------------------------------------- outside

    def poke(self) -> None:
        """The news changed (or the layer came on, or an area was made): a pass in a few seconds."""
        if self._due or self._stopped:
            return
        self._due = True
        self._spawn(self._later())

    async def catch_up(self) -> None:
        """A pass, when one is due: waited for whole."""
        if self._stopped or not self.store.running:
            return
        async with self._lock:
            if self._stopped or not self.store.running or not self._pending():
                return
            await self._pass()

    async def fresh(self, most: float = ANSWER_WAIT_SECONDS) -> None:
        """Before an answer: a pass that is due or under way, waited for `most` seconds at most (it goes on
        after that, and the answer says what is recorded so far)."""
        if self._stopped or not self.store.running or (not self._pending() and not self._lock.locked()):
            return
        task = self._spawn(self.catch_up())
        await asyncio.wait({task}, timeout=most)

    async def stop(self) -> None:
        """The app closes: no more passes; what waits to be written is written."""
        self._stopped = True
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self._dirty:
            self._dirty = False
            await self.areas.save()

    def forget(self, area_id: str) -> None:
        """An area removed or redrawn: what was looked at for it goes."""
        self._checked.pop(area_id, None)

    def looking(self) -> bool:
        """A pass is due or under way: what is recorded may change in a moment (the window asks again soon,
        and holds "Mark as seen" back until then)."""
        return not self._stopped and self.store.running and (self._pending() or self._lock.locked())

    def listing(self) -> dict:
        on = self.store.running
        return {"on": on, "waiting": self.store.waiting(), "looking": self.looking(), "most": AREAS_MOST,
                "now": self._clock(), "areas": [self.summary(area) for area in self.areas.areas]}

    def summary(self, area: Area) -> dict:
        held = [record for record in area.found.values() if self.store.item(record.n) is not None]
        return {"id": area.id, "name": area.name, "shape": area.shape.wire(), "bbox": list(area.shape.bbox),
                "created": area.created, "last_looked": area.last_looked,
                "new": sum(1 for record in held if area.is_new(record)), "held": len(held)}

    def items_of(self, area_id) -> dict | None:
        area = self.areas.get(area_id)
        if area is None:
            return None
        pairs = [(item, record) for record in area.found.values()
                 if (item := self.store.item(record.n)) is not None]
        pairs.sort(key=lambda pair: (-pair[0].published, pair[0].id))
        new = [item.id for item, record in pairs if area.is_new(record)]
        earlier = [item.id for item, record in pairs if not area.is_new(record)]
        return {"on": self.store.running, "waiting": self.store.waiting(), "looking": self.looking(),
                "now": self._clock(), "area": self.summary(area), "new": self.store.rows_of(new[:ROWS_MOST]),
                "earlier": self.store.rows_of(earlier[:ROWS_MOST]), "new_total": len(new),
                "earlier_total": len(earlier)}

    async def keywords_for(self, area: Area) -> list:
        """The names of an area's places (an area summary counts its stories by them): the list of its shape that
        the last pass used, else worked out now in a thread (not kept: the next pass keeps its own)."""
        found = self._keywords.get(area.shape.key)
        if found is None:
            found = await asyncio.to_thread(shape_keywords, area.shape, self._places_of())
        return list(found)

    def still_fresh(self, item_id: str, moment: float) -> bool:
        """For "Mark as seen": an item first found after that moment stays new (however it came)."""
        item = self.store.item(item_id)
        return item is not None and item.seen is not None and item.seen > moment

    # ------------------------------------------------------------------ inside

    def _spawn(self, work) -> asyncio.Task:
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def _later(self) -> None:
        try:
            await asyncio.sleep(self.delay)
        finally:
            self._due = False
        await self.catch_up()

    def _pending(self) -> bool:
        return self._rev_done != self.store.rev or any(
            self._checked.get(area.id, ("",))[0] != area.shape.key for area in self.areas.areas)

    async def _pass(self) -> None:
        store = self.store
        rev = store.rev
        now = self._clock()
        held = [HeldItem.of(item, store.link_of(item.id)) for item in store.watch_items()]
        held_all = store.held_ids()
        answered = frozenset(store.answered_ids())
        places = self._places_of()
        changed = False
        for area in list(self.areas.areas):
            key = area.shape.key
            checked = self._checked.get(area.id)
            view = AreaView(area.id, area.shape, area.created, area.last_looked, dict(area.found))
            result = await asyncio.to_thread(run_area, view, held, held_all, answered, now, self._keywords.get(key),
                                             places, checked[1] if checked and checked[0] == key else None)
            self._keywords[key] = result.keywords
            async with self.areas.lock:
                # As the area stands NOW: a rename or "Mark as seen" meanwhile keeps the records; a redraw or a
                # removal meanwhile drops this result (the next pass looks again).
                current = self.areas.get(area.id)
                if current is None or current.shape.key != key:
                    continue
                changed = apply_result(current, result) or changed
                self._checked[area.id] = (key, result.checked)
        alive = {area.id for area in self.areas.areas}
        for area_id in [area_id for area_id in self._checked if area_id not in alive]:
            del self._checked[area_id]
        shapes = {area.shape.key for area in self.areas.areas}
        for key in [key for key in self._keywords if key not in shapes]:
            del self._keywords[key]
        self._rev_done = rev
        self.passes += 1
        if changed:
            self._dirty = True
            if not self._write_due:
                self._write_due = True
                self._spawn(self._write_later())

    async def _write_later(self) -> None:
        try:
            await asyncio.sleep(self.write_after)
        finally:
            self._write_due = False
        if self._dirty:
            self._dirty = False
            if not await self.areas.save():
                self._dirty = True              # written again with the next change
