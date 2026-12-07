"""Real ships from Open Waters AIS (ais.openwaters.io), the worldwide ship feed.

No key and no sign-up are needed. The service offers three things and this
source uses each for what it is good at:

  map tiles     /v1/vessels/tiles/{z}/{x}/{y}   any area, the whole world too;
                                                crowded tiles are thinned to a sample
  area answer   /v1/vessels?bbox=...            every ship in a box of at most
                                                100 square degrees, with all its details
  live stream   wss://.../v1/stream             reports as they arrive, for the same
                                                small box and for one followed ship

So a wide view (a continent, the world) is drawn from tiles and refreshed once
a minute, and a close view is filled by one area answer and then kept live by
the stream. The followed ship is on the stream wherever it is. One ship's full
details and its trail are fetched only when its details panel is opened.

The service's published limits (docs/limits.md of its repository, read
1 December 2026) for a caller without a token: 120 requests a minute, 600
tile requests a minute, 2 streams, 20 stream messages a second, 20 stream
connections a minute. This file stays far below each of them; see the numbers
under "Manners".

Layout of this file: settings, small tools, tile decoding, the ship record,
the source.
"""

import asyncio
import json
import logging
import math
import re
import struct
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import aiohttp

from .. import user_agent
from ..protocol import KIND_SHIP
from ..world import TRAIL_POINTS, World
from . import ais
from .base import Source

log = logging.getLogger(__name__)


def _safe(error: BaseException) -> str:
    """An error as words for the log. Never repr(): aiohttp's repr of a refused
    request or handshake includes the request headers, and with them the
    user's token ("Authorization: Bearer ...")."""
    words = f"{type(error).__name__}: {error}"
    return re.sub(r"(?i)bearer\s+\S+", "Bearer [hidden]", words)[:300]


BASE_URL = "https://ais.openwaters.io"
CREDIT = "Open Waters AIS (https://openwaters.io/ais/)"

# ---------------------------------------------------------------- settings

# Manners: our own ceilings, well under the service's limits.
REST_PER_MINUTE = 30          # the service allows 120
TILES_PER_MINUTE = 240        # the service allows 600
TILES_AT_ONCE = 4             # tile requests in flight together
STREAM_CONNECTS_PER_MINUTE = 6   # the service allows 20
HTTP_TIMEOUT_SECONDS = 20.0
BACKOFF_FIRST_SECONDS = 5.0   # doubles after every failure in a row...
BACKOFF_MOST_SECONDS = 300.0  # ...up to this
# "You may not" (HTTP 401 or 403) is not a hiccup: asking again soon would only
# add refused requests. The first pause is long, and doubles up to the second figure.
BACKOFF_REFUSED_SECONDS = 300.0
BACKOFF_REFUSED_MOST_SECONDS = 1800.0

# What a view is drawn from. A box of up to AREA_LIMIT square degrees gets the
# area answer and the stream; the welcome message of the stream says what the
# service really allows us, and a refusal lowers it.
AREA_LIMIT = 100.0
AREA_LIMIT_MOST = 400.0       # never ask for more, whatever a token would allow
AREA_MARGIN = 0.95            # stay a little inside the limit
AREA_PADDING = 0.10           # fetch this much around the view, so a small pan needs nothing
AREA_REFRESH_SECONDS = 300.0  # the stream is thinned in busy ports: fill the view again now and then

MAX_TILES = 64                # the whole world at tile zoom 3
TILE_MAX_ZOOM = 8
TILE_REFRESH_SECONDS = 60.0   # tiles are rebuilt every 10 s; most ships are a minute old anyway
OLDEST_REPORT = "24h"         # the service keeps moored ships for 7 days; a day is honest enough

VIEW_SETTLE_SECONDS = 0.7     # wait for a pan or zoom to end before asking for anything
TICK_SECONDS = 5.0

# A ship we have not been told about for this long is taken off the map.
KEEP_SECONDS = 600.0
KEEP_FOLLOWED_SECONDS = 1800.0
PRUNE_EVERY_SECONDS = 30.0

STREAM_IDLE_CLOSE_SECONDS = 60.0   # nothing to listen for: hang up after this
STREAM_CHECK_SECONDS = 1.0         # how often what we want is compared with what we asked for
STREAM_GOOD_SECONDS = 60.0         # a connection that lasted this long was a good one

DETAILS_REFRESH_SECONDS = 120.0
DETAILS_RETRY_SECONDS = 30.0

# A report that comes from a tile has a rounded position and a rounded age, so
# two descriptions of the same report can be this far apart in time.
SAME_REPORT_SECONDS = 15.0

# ------------------------------------------------------------- small tools


class Trouble(Exception):
    """A request did not work. `text` is a plain line for the user."""

    def __init__(self, text: str, wait: float | None = None, busy: bool = False,
                 refused: bool = False):
        super().__init__(text)
        self.text = text
        self.wait = wait      # the service's own "try again after", if it gave one
        self.busy = busy      # the service asked us to slow down (HTTP 429)
        self.refused = refused   # the service will not serve this app (HTTP 401 or 403)


def refusal(status: int) -> Trouble:
    return Trouble(f"Open Waters refused this app (error {status})", refused=True)


class Budget:
    """Lets at most `count` requests through in any `seconds`; the rest wait."""

    def __init__(self, count: int, seconds: float = 60.0):
        self.count, self.seconds = count, seconds
        self._times: deque[float] = deque()

    async def take(self) -> None:
        while True:
            now = time.monotonic()
            while self._times and now - self._times[0] >= self.seconds:
                self._times.popleft()
            if len(self._times) < self.count:
                self._times.append(now)
                return
            await asyncio.sleep(self._times[0] + self.seconds - now)


def feed_time(text) -> float | None:
    """A time as the service writes it ("2026-08-20T19:12:31Z") in Unix seconds."""
    if not isinstance(text, str):
        return None
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


def _degrees(value: float | None) -> str:
    return "unknown" if value is None else f"{round(value) % 360:03d}°"


def _metres(value: float) -> str:
    return f"{value:.1f}".rstrip("0").rstrip(".") + " m"


# Boxes are (south, west, north, east) in degrees, the order the service uses.
Box = tuple[float, float, float, float]


def view_boxes(bbox) -> list[Box]:
    """The window's view (west, south, east, north) as one or two plain boxes.
    Two when it spans the 180 degree line; the whole world when it is that wide."""
    west, south, east, north = bbox
    south, north = max(-90.0, min(south, north)), min(90.0, max(south, north))
    if west <= east and east - west >= 360:
        return [(south, -180.0, north, 180.0)]
    # A map scrolled past the 180 degree line counts on: 190 is really -170.
    west = west if -180 <= west <= 180 else (west + 180) % 360 - 180
    east = east if -180 <= east <= 180 else (east + 180) % 360 - 180
    if west <= east:
        return [(south, west, north, east)]
    return [(south, west, north, 180.0), (south, -180.0, north, east)]


def area(boxes: list[Box]) -> float:
    """Square degrees, the way the service counts its area limit."""
    return sum((north - south) * (east - west) for south, west, north, east in boxes)


def padded(box: Box, share: float) -> Box:
    south, west, north, east = box
    up, across = (north - south) * share, (east - west) * share
    return (max(-90.0, south - up), max(-180.0, west - across),
            min(90.0, north + up), min(180.0, east + across))


def inside(inner: list[Box], outer: list[Box]) -> bool:
    """True when every inner box lies within one of the outer boxes."""
    return all(any(o[0] <= i[0] and o[1] <= i[1] and i[2] <= o[2] and i[3] <= o[3]
                   for o in outer) for i in inner)


# ----------------------------------------------------------- tile decoding
#
# The tiles are "Mapbox Vector Tiles": a compact binary list of points, each
# with a table of properties. Reading the few parts used here takes less code
# than a new dependency would. Format: github.com/mapbox/vector-tile-spec.

MERCATOR_EDGE = 85.0511287798066   # the tiles stop at this latitude


def tile_of(lat: float, lon: float, zoom: int) -> tuple[int, int]:
    """The (column, row) of the tile holding a point."""
    n = 2 ** zoom
    lat = max(-MERCATOR_EDGE, min(MERCATOR_EDGE, lat))
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def tiles_for(boxes: list[Box], most: int = MAX_TILES) -> tuple[int, list[tuple[int, int]]]:
    """The deepest tile zoom at which the boxes need at most `most` tiles, and those tiles."""
    for zoom in range(TILE_MAX_ZOOM, -1, -1):
        tiles = set()
        for south, west, north, east in boxes:
            # The far edges belong to the box only up to, not including, the line.
            left, top = tile_of(north, west, zoom)
            right, bottom = tile_of(south, max(west, east - 1e-9), zoom)
            if (right - left + 1) * (bottom - top + 1) > most:
                tiles = None
                break
            tiles.update((x, y) for x in range(left, right + 1) for y in range(top, bottom + 1))
        if tiles is not None and len(tiles) <= most:
            return zoom, sorted(tiles)
    return 0, [(0, 0)]


def tile_point(zoom: int, x: int, y: int, px: float, py: float, extent: int) -> tuple[float, float]:
    """(lat, lon) of a point given in a tile's own grid."""
    n = 2 ** zoom
    lon = (x + px / extent) / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + py / extent) / n))))
    return lat, (lon + 180) % 360 - 180


def _varint(data, pos: int) -> tuple[int, int]:
    result = shift = 0
    while True:
        byte = data[pos]
        pos += 1
        result |= (byte & 0x7F) << shift
        if byte < 0x80:
            return result, pos
        shift += 7


def _parts(data):
    """The (number, kind, value) parts of one protobuf message."""
    pos, end = 0, len(data)
    while pos < end:
        key, pos = _varint(data, pos)
        number, kind = key >> 3, key & 7
        if kind == 0:
            value, pos = _varint(data, pos)
        elif kind == 2:
            size, pos = _varint(data, pos)
            value = data[pos:pos + size]
            pos += size
        elif kind in (1, 5):
            size = 8 if kind == 1 else 4
            value = data[pos:pos + size]
            pos += size
        else:
            raise ValueError("not a vector tile")
        if pos > end:
            raise ValueError("vector tile cut short")
        yield number, kind, value


def _numbers(data) -> list[int]:
    out, pos = [], 0
    while pos < len(data):
        value, pos = _varint(data, pos)
        out.append(value)
    return out


def _unzigzag(n: int) -> int:
    return (n >> 1) ^ -(n & 1)


def _tile_value(data):
    for number, _, value in _parts(data):
        if number == 1:
            return bytes(value).decode("utf-8", "replace")
        if number == 2:
            return struct.unpack("<f", value)[0]
        if number == 3:
            return struct.unpack("<d", value)[0]
        if number in (4, 5):
            return value - (1 << 64) if value >= 1 << 63 else value
        if number == 6:
            return _unzigzag(value)
        if number == 7:
            return bool(value)
    return None


def decode_tile(data: bytes, layer: str = "vessels") -> list[tuple[float, float, int, dict]]:
    """The points of one layer of a vector tile: (px, py, extent, properties),
    px and py being positions in the tile's own grid of `extent` steps.
    Raises ValueError for anything that is not a tile."""
    points = []
    try:
        for number, kind, layer_data in _parts(memoryview(data)):
            if number != 3 or kind != 2:
                continue
            name, keys, values, features, extent = None, [], [], [], 4096
            for n, k, value in _parts(layer_data):
                if n == 1:
                    name = bytes(value).decode("utf-8", "replace")
                elif n == 2:
                    features.append(value)
                elif n == 3:
                    keys.append(bytes(value).decode("utf-8", "replace"))
                elif n == 4:
                    values.append(_tile_value(value))
                elif n == 5:
                    extent = value
            if name != layer:
                continue
            for feature in features:
                tags, shape, path = [], 0, []
                for n, k, value in _parts(feature):
                    if n == 2:
                        tags = _numbers(value)
                    elif n == 3:
                        shape = value
                    elif n == 4:
                        path = _numbers(value)
                # A point is "move to" once (the number 9) and then its two steps.
                if shape != 1 or len(path) < 3 or path[0] != 9:
                    continue
                properties = {keys[tags[i]]: values[tags[i + 1]] for i in range(0, len(tags) - 1, 2)}
                points.append((_unzigzag(path[1]), _unzigzag(path[2]), extent, properties))
    except (IndexError, struct.error, TypeError) as error:
        raise ValueError("not a vector tile") from error
    return points


# ---------------------------------------------------------- the ship record

# Which kind of AIS transponder sends which message: the big-ship kind ("A")
# or the small-craft kind ("B"). The long-range message (27) is not here: both
# kinds send it (class A, and class B "SO" sets), so it says nothing about the
# class, and a ship heard through it keeps the class it had (or none).
_CLASS_OF_MESSAGE = {
    "PositionReport": "A", "ShipStaticData": "A",
    "StandardClassBPositionReport": "B", "ExtendedClassBPositionReport": "B",
    "StaticDataReport": "B",
}
_POSITION_MESSAGES = ("PositionReport", "StandardClassBPositionReport",
                      "ExtendedClassBPositionReport", "LongRangeAisBroadcastMessage")
_STATIC_MESSAGES = ("ShipStaticData", "StaticDataReport", "ExtendedClassBPositionReport")

# Who heard a ship, as the service names its sources, in words for the panel.
_HEARD_THROUGH = {
    "aishub": "AISHub network", "aisstream": "aisstream.io", "digitraffic": "Fintraffic (Finland)",
    "kystverket": "Kystverket (Norway)", "barentswatch": "BarentsWatch (Norway)",
    "station": "a volunteer receiver", "udp": "a volunteer receiver",
    "mmsi": "a volunteer receiver",
}

_ETA_TEXT = re.compile(r"(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})")


@dataclass(slots=True)
class Ship:
    """Everything known about one ship, put together from all it has sent."""
    mmsi: int
    lat: float | None = None
    lon: float | None = None
    ts: float = 0.0                  # when the position was true, on our clock
    rough: bool = False              # the position came from a tile (rounded)
    heard: float = 0.0               # when the service last told us about it (monotonic)
    speed: float | None = None
    course: float | None = None
    heading: float | None = None
    status: int | None = None        # navigational status number
    turn: float | None = None        # AIS rate-of-turn number
    accurate: bool | None = None     # position better than 10 m
    transponder: str | None = None   # "A" or "B"
    name: str | None = None
    type_no: int | None = None
    length: float | None = None
    beam: float | None = None
    callsign: str | None = None
    imo: int | None = None
    destination: str | None = None
    eta: str | None = None           # ready to show
    draught: float | None = None
    source: str | None = None        # who heard it, as the service names it
    extra: dict | None = None        # the service's own record of it, fetched for the panel
    extra_at: float = 0.0            # when that was last tried (monotonic)
    trail_asked: bool = False
    registry: str | None = None      # "Registered in", from the ship's own record only
    flag: str | None = None          # the country of the MMSI (worked out once, below)

    def __post_init__(self):
        self.flag = ais.flag_of(self.mmsi)

    def item(self) -> list:
        """The ship as the 16-field ship ITEM of the contract ("Ship filters", "The facts")."""
        return [
            f"s:{self.mmsi}", KIND_SHIP, round(self.lat, 5), round(self.lon, 5),
            self.speed or 0.0, self.course, round(self.ts, 2), self.heading,
            ais.ship_class(self.type_no), self.name, self.length, None,
            self.flag, ais.type_number(self.type_no), self.transponder, self.registry,
        ]


def _take(ship: Ship, field: str, value) -> None:
    """Set a field, but never wipe something known with "not given"."""
    if value is not None:
        setattr(ship, field, value)


def take_particulars(ship: Ship, p: dict) -> None:
    """Fill in what an area answer, a tile or the ship's own record says about
    the ship itself (not where it is). Their property names are the same."""
    _take(ship, "name", ais.clean_text(p.get("name")))
    _take(ship, "callsign", ais.clean_text(p.get("callsign")))
    _take(ship, "destination", ais.clean_text(p.get("destination")))
    if isinstance(p.get("type"), int) and 1 <= p["type"] <= 99:
        ship.type_no = p["type"]
    if ais.valid_imo(p.get("imo")):
        ship.imo = p["imo"]
    _take(ship, "draught", ais.draught_m(p.get("draught")))
    length, beam = ais.length_beam(p.get("to_bow"), p.get("to_stern"),
                                   p.get("to_port"), p.get("to_starboard"))
    _take(ship, "length", ais.plausible_size(p.get("length")) or length)
    _take(ship, "beam", ais.plausible_size(p.get("beam"), ais.MAX_BEAM_M) or beam)
    eta = p.get("eta")
    if isinstance(eta, str):
        match = _ETA_TEXT.fullmatch(eta.strip())
        text = ais.eta_text(*map(int, match.groups())) if match else None
        _take(ship, "eta", text)
    if p.get("class") in ("A", "B"):
        ship.transponder = p["class"]
    elif ship.transponder is None:
        ship.transponder = _CLASS_OF_MESSAGE.get(p.get("msg_type"))
    # Only the ship's own record has particulars (fetched when its details are
    # opened): the registry is never in a tile or an area answer.
    registered = p.get("particulars")
    if isinstance(registered, dict):
        _take(ship, "registry", ais.registry_text(registered.get("registry")))


def take_static_message(ship: Ship, kind: str, message: dict) -> None:
    """Fill in what a stream message says about the ship itself. The field
    names are those of the decoder the service uses."""
    if kind == "StaticDataReport":      # sent in two halves: the name, then the rest
        half = message.get("ReportA")
        if isinstance(half, dict):
            _take(ship, "name", ais.clean_text(half.get("Name")))
        message = message.get("ReportB")
        if not isinstance(message, dict):
            return
        type_no = message.get("ShipType")
    else:
        _take(ship, "name", ais.clean_text(message.get("Name")))
        type_no = message.get("Type")
    if isinstance(type_no, int) and 1 <= type_no <= 99:
        ship.type_no = type_no
    _take(ship, "callsign", ais.clean_text(message.get("CallSign")))
    _take(ship, "destination", ais.clean_text(message.get("Destination")))
    if ais.valid_imo(message.get("ImoNumber")):
        ship.imo = message["ImoNumber"]
    _take(ship, "draught", ais.draught_m(message.get("MaximumStaticDraught")))
    size = message.get("Dimension")
    if isinstance(size, dict):
        length, beam = ais.length_beam(size.get("A"), size.get("B"), size.get("C"), size.get("D"))
        _take(ship, "length", length)
        _take(ship, "beam", beam)
    eta = message.get("Eta")
    if isinstance(eta, dict):
        _take(ship, "eta", ais.eta_text(eta.get("Month"), eta.get("Day"),
                                        eta.get("Hour"), eta.get("Minute")))


# -------------------------------------------------------------- the source


class OpenWaters(Source):
    id = "openwaters"
    label = "Open Waters AIS"
    kind = "ships"
    credit = "Open Waters AIS"
    link = "https://openwaters.io/ais/#license"
    credit_detail = "Ship positions: " + CREDIT

    def __init__(self, world: World, token: str | None = None, base_url: str = BASE_URL):
        super().__init__(world)
        self._token = token
        self._base = base_url.rstrip("/")
        self._view_changed = asyncio.Event()
        # Credit lines the service asks to be shown, by the source they are for.
        self.credits: dict[str, str] = {}
        # The pacing outlives a switch off and on again: a user who flips the
        # layer many times a minute must not multiply what the service sees,
        # and a pause the service asked for is not forgotten.
        self._rest = Budget(REST_PER_MINUTE)
        self._tile_budget = Budget(TILES_PER_MINUTE)
        self._stream_budget = Budget(STREAM_CONNECTS_PER_MINUTE)
        self._failures = 0
        self._wait_until = 0.0
        self._trouble_text = ""
        self._paused_by_refusal = False     # the pause in force is for a refused token (401, 403)
        self._reset()

    def set_token(self, token: str | None) -> None:
        """The personal token from now on (None: none). It is used from the
        next start of the feed: the engine stops and starts the feed again
        when Ships is on (docs/ARCHITECTURE.md, "Settings panel"). The pacing
        and the pauses outlive this, except a pause that was for a refused
        token: the token it refused is gone."""
        if token != self._token and self._paused_by_refusal:
            self._wait_until, self._failures = 0.0, 0
            self._paused_by_refusal = False
        self._token = token

    @property
    def stream_budget(self) -> "Budget":
        """The stream connections of this feed; a token test takes one too."""
        return self._stream_budget

    def credit_text(self) -> str:
        """Open Waters passes on what others heard, and asks that their
        credit lines be shown with its own. They arrive with the data."""
        others = []
        for line in sorted(self.credits.values()):
            # Each line names Open Waters first and then who heard the ship.
            for part in line.split(". "):
                part = part.strip(" .")
                if part and part != CREDIT and part not in others:
                    others.append(part)
        if not others:
            return self.credit_detail
        return f"{self.credit_detail}, with data from: " + "; ".join(others)

    def _reset(self) -> None:
        self._http: aiohttp.ClientSession | None = None
        self._ships: dict[int, Ship] = {}
        self._area_limit = AREA_LIMIT
        self._clock_gap: float | None = None    # our clock minus the service's
        self._close = False                     # the view is small enough for box and stream
        self._boxes: list[Box] = []             # what the stream should listen to
        self._filled: tuple[list[Box], float] | None = None   # last area answer: where, when
        self._tiles: dict[tuple[int, int, int], float] = {}   # tile -> when fetched
        self._has_been_live = False
        self._stream_up = False
        self._coverage = ""

    # ----------------------------------------------------- start and stop

    async def run(self) -> None:
        self._reset()
        pause = self._wait_until - time.monotonic()
        if pause > 0:
            # Switched on again inside a pause the service asked for: say so, and wait it out.
            self.state = "error"
            self.detail = f"{self._trouble_text}. Trying again in {pause:.0f} s."
        # Open Waters asks for the app's name, version and web address.
        headers = {"User-Agent": user_agent(with_address=True)}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        timeout = aiohttp.ClientTimeout(total=HTTP_TIMEOUT_SECONDS)
        try:
            async with aiohttp.ClientSession(headers=headers, timeout=timeout) as self._http:
                async with asyncio.TaskGroup() as group:
                    group.create_task(self._picture_loop())
                    group.create_task(self._stream_loop())
                    group.create_task(self._prune_loop())
        except ExceptionGroup as group:
            # One of the three loops broke: report that error itself, in plain words.
            raise group.exceptions[0] from None
        finally:
            # Nothing is kept once the feed has ended, and nothing stays on the map.
            self.world.remove(self.id, [f"s:{mmsi}" for mmsi in self._ships])
            self._reset()

    def set_view(self, bbox, zoom, centre=None) -> None:
        super().set_view(bbox, zoom, centre)
        self._view_changed.set()

    def _followed_mmsi(self) -> int | None:
        followed = self.followed
        if followed and followed.startswith("s:") and followed[2:].isdigit():
            return int(followed[2:])
        return None

    # ---------------------------------------------------- talking to the service

    def _note_clock(self, headers) -> None:
        """Learn how far our clock is from the service's, from the Date line of
        an answer. That line is cut to whole seconds and the answer took a
        moment to arrive, so every reading is a little too big: keep the smallest."""
        try:
            gap = time.time() - parsedate_to_datetime(headers["Date"]).timestamp()
        except (KeyError, TypeError, ValueError):
            return
        if self._clock_gap is None or gap < self._clock_gap:
            self._clock_gap = gap

    def _on_our_clock(self, feed_seconds: float) -> float:
        return feed_seconds + (self._clock_gap or 0.0)

    async def _get(self, path: str, params, budget: Budget, binary: bool = False,
                   refusal_is_answer: bool = False):
        """One polite request. Answers (status, body); raises Trouble when the
        service is unreachable, overloaded, asks us to slow down or refuses
        this app (unless the caller wants to read a refusal itself)."""
        await budget.take()
        try:
            async with self._http.get(self._base + path, params=params) as response:
                self._note_clock(response.headers)
                if response.status == 429 or response.status >= 500:
                    wait = response.headers.get("Retry-After", "")
                    wait = float(wait) if wait.isdigit() else None
                    if response.status == 429:
                        raise Trouble("Open Waters asked us to slow down", wait, busy=True)
                    raise Trouble(f"Open Waters has a problem (error {response.status})", wait)
                if response.status in (401, 403) and not refusal_is_answer:
                    raise refusal(response.status)
                if binary:
                    return response.status, await response.read()
                if response.status != 200:
                    return response.status, (await response.text())[:200]
                return 200, await response.json(content_type=None)
        except asyncio.TimeoutError:
            raise Trouble("Open Waters did not answer in time") from None
        except (aiohttp.ClientError, OSError, ValueError) as error:
            log.info("open waters request failed: %s", _safe(error))
            raise Trouble("Open Waters cannot be reached") from None

    def _worked(self) -> None:
        self._failures, self._wait_until = 0, 0.0
        self._paused_by_refusal = False
        self._has_been_live = True
        self.state, self.detail = "live", self._coverage

    def _failed(self, trouble: Trouble) -> None:
        self._failures += 1
        doubled = 2 ** min(self._failures - 1, 10)
        if trouble.refused:
            wait = min(BACKOFF_REFUSED_MOST_SECONDS, BACKOFF_REFUSED_SECONDS * doubled)
        else:
            wait = min(BACKOFF_MOST_SECONDS, BACKOFF_FIRST_SECONDS * doubled)
        if trouble.wait:
            wait = min(BACKOFF_MOST_SECONDS * 2, max(wait, trouble.wait))
        self._wait_until = max(self._wait_until, time.monotonic() + wait)
        self._paused_by_refusal = trouble.refused
        self._trouble_text = trouble.text
        # One hiccup while the picture is fine is not worth alarming anyone.
        # A refusal is: it will not go away by itself.
        if self._failures >= 2 or not self._has_been_live or trouble.refused:
            self.state = "error"
            self.detail = f"{trouble.text}. Trying again in {wait:.0f} s."

    # ------------------------------------------------------- the picture

    async def _picture_loop(self) -> None:
        """Keep the view filled: decide what it is drawn from, fetch what is
        due, then sleep until the view changes or something is due again."""
        while True:
            self._view_changed.clear()
            if time.monotonic() >= self._wait_until:
                try:
                    await self._fill()
                except Trouble as trouble:
                    self._failed(trouble)
            try:
                await asyncio.wait_for(self._view_changed.wait(), TICK_SECONDS)
            except asyncio.TimeoutError:
                continue
            await asyncio.sleep(VIEW_SETTLE_SECONDS)

    async def _fill(self) -> None:
        boxes = view_boxes(self.view[0]) if self.view else [(-90.0, -180.0, 90.0, 180.0)]
        limit = min(self._area_limit, AREA_LIMIT_MOST) * AREA_MARGIN
        self._close = 0 < area(boxes) <= limit
        if self._close:
            await self._fill_boxes(boxes, limit)
        else:
            self._boxes, self._filled = [], None
            await self._fill_tiles(boxes)

    async def _fill_boxes(self, boxes: list[Box], limit: float) -> None:
        """A close view: one answer holding every ship in it, with its details."""
        now = time.monotonic()
        if (self._filled and inside(boxes, self._filled[0])
                and now - self._filled[1] < AREA_REFRESH_SECONDS):
            return
        view, wider = boxes, [padded(box, AREA_PADDING) for box in boxes]
        if len(boxes) == 1 and area(wider) <= limit:
            boxes = wider
        params = [("bbox", ",".join(f"{v:.4f}" for v in box)) for box in boxes]
        params += [("kind", "vessel"), ("max_age", OLDEST_REPORT)]
        status, body = await self._get("/v1/vessels", params, self._rest, refusal_is_answer=True)
        # A 403 can mean two things here: "this app is not welcome" (the answer
        # then talks about the User-Agent) or "this box is too big for you".
        if status == 401 or (status == 403 and "user-agent" in str(body).lower()):
            raise refusal(status)
        if status in (400, 403):
            # "bbox not allowed for this key": we are allowed less than we thought.
            log.info("open waters refused a box of %.0f square degrees: %s", area(boxes), body)
            self._area_limit = min(self._area_limit, area(view) * 0.9)
            self._view_changed.set()
            return
        if status != 200 or not isinstance(body, dict):
            raise Trouble(f"Open Waters gave an answer we cannot read (error {status})")
        self._boxes, self._filled = boxes, (boxes, now)
        self._tiles.clear()
        credits = body.get("attribution")
        if isinstance(credits, dict):
            self.credits.update({k: v for k, v in credits.items() if isinstance(v, str)})
        items = []
        for feature in body.get("features") or ():
            ship = self._from_feature(feature)
            if ship is not None:
                items.append(ship.item())
        self.world.update(self.id, items)
        self._coverage = ""       # every ship in view: nothing the user needs telling
        self._worked()

    def _from_feature(self, feature) -> Ship | None:
        """Take in one ship of an area answer (or the ship's own record)."""
        try:
            p = feature["properties"]
            lon, lat = feature["geometry"]["coordinates"][:2]
            mmsi = p["mmsi"]
        except (KeyError, TypeError, ValueError, IndexError):
            return None
        seen = feed_time(p.get("seen"))
        if p.get("kind", "vessel") != "vessel" or seen is None:
            return None
        return self._report(mmsi, lat, lon, self._on_our_clock(seen), False, p)

    async def _fill_tiles(self, boxes: list[Box]) -> None:
        """A wide view: map tiles, which may cover the whole world. Only the
        tiles that are new or due for a refresh are fetched."""
        zoom, wanted = tiles_for(boxes)
        wanted = {(zoom, x, y) for x, y in wanted}
        for tile in [tile for tile in self._tiles if tile not in wanted]:
            del self._tiles[tile]
        now = time.monotonic()
        due = [tile for tile in sorted(wanted)
               if now - self._tiles.get(tile, -math.inf) >= TILE_REFRESH_SECONDS]
        if not due:
            return
        gate = asyncio.Semaphore(TILES_AT_ONCE)
        results = await asyncio.gather(*(self._one_tile(tile, gate) for tile in due),
                                       return_exceptions=True)
        self._coverage = "A sample of the ships: zoom in to see all"
        failures = [result for result in results if isinstance(result, BaseException)]
        for failure in failures:
            if not isinstance(failure, Trouble):
                raise failure
        if failures:
            # A refusal says more than the hiccups of the tiles in flight with it.
            raise next((failure for failure in failures if failure.refused), failures[0])
        self._worked()

    async def _one_tile(self, tile: tuple[int, int, int], gate: asyncio.Semaphore) -> None:
        zoom, x, y = tile
        async with gate:
            # Once one tile has failed, the rest of this round would only add load.
            if time.monotonic() < self._wait_until:
                return
            params = {"kind": "vessel", "max_age": OLDEST_REPORT}
            try:
                status, body = await self._get(f"/v1/vessels/tiles/{zoom}/{x}/{y}", params,
                                               self._tile_budget, binary=True)
                if status not in (200, 204):
                    raise Trouble(f"Open Waters gave an answer we cannot read (error {status})")
            except Trouble:
                # Still inside the gate, so the tiles waiting behind this one see it.
                self._wait_until = max(self._wait_until, time.monotonic() + BACKOFF_FIRST_SECONDS)
                raise
        received = time.time()
        if status == 204 or not body:
            self._tiles[tile] = time.monotonic()      # an empty piece of sea
            return
        try:
            points = decode_tile(body)
        except ValueError:
            raise Trouble("Open Waters gave a map tile we cannot read") from None
        self._tiles[tile] = time.monotonic()
        items = []
        for px, py, extent, p in points:
            age = p.get("age_s")
            if p.get("kind", "vessel") != "vessel" or not isinstance(age, (int, float)):
                continue
            lat, lon = tile_point(zoom, x, y, px, py, extent)
            ship = self._report(p.get("mmsi"), lat, lon, received - max(0.0, age), True, p)
            if ship is not None:
                items.append(ship.item())
        self.world.update(self.id, items)
        self.credits.setdefault("tiles", CREDIT)

    def _report(self, mmsi, lat, lon, ts: float, rough: bool, p: dict) -> Ship | None:
        """Take in one ship from an area answer or a tile. Answers the ship if
        the window should be told (it is new or something it shows changed),
        None if it is unusable or just the same as before."""
        if not ais.valid_mmsi(mmsi) or not ais.valid_position(lat, lon):
            return None
        mmsi = int(mmsi)
        ship = self._ships.get(mmsi)
        if ship is None:
            ship = self._ships[mmsi] = Ship(mmsi)
        before = ship.item() if ship.lat is not None else None
        ship.heard = time.monotonic()
        take_particulars(ship, p)
        if self._newer(ship, ts, rough):
            # The time that comes with an area answer is when the ship last sent
            # anything, and that may be its name and size, minutes after the
            # position. A moving ship is never at the very same spot twice: the
            # same exact position with a later time is the report we already
            # hold, and its time stays, or the ship would slide backwards.
            moving = (ais.speed_kn(p.get("sog")) or 0.0) >= 0.5
            same_report = (moving and not rough and not ship.rough and ship.lat is not None
                           and (float(lat), float(lon)) == (ship.lat, ship.lon))
            # An exact position may replace a rounded one of the same report;
            # its time must then not go backwards, or the world would drop it.
            if not same_report:
                ship.ts = max(ts, ship.ts) if ship.lat is not None else ts
            ship.lat, ship.lon, ship.rough = float(lat), float(lon), rough
            ship.speed = ais.speed_kn(p.get("sog"))
            ship.course = ais.course_deg(p.get("cog"))
            ship.heading = ais.heading_deg(p.get("heading"))
            status = p.get("nav_status")
            ship.status = status if isinstance(status, int) else None
            source = p.get("source")
            ship.source = source if isinstance(source, str) else ship.source
        return ship if ship.item() != before else None

    @staticmethod
    def _newer(ship: Ship, ts: float, rough: bool) -> bool:
        """Should a position stamped `ts` replace the one held?"""
        if ship.lat is None:
            return True
        if rough:
            # A rounded position only wins when it is clearly a later report.
            return ts > ship.ts + (2.0 if ship.rough else SAME_REPORT_SECONDS)
        if ship.rough:
            return ts > ship.ts - SAME_REPORT_SECONDS
        return ts >= ship.ts

    # -------------------------------------------------------- the stream

    def _subscription(self) -> dict | None:
        """What the stream should carry right now, or None for nothing."""
        wanted = {}
        if self._close and self._boxes:
            wanted["bbox"] = [[round(v, 4) for v in box] for box in self._boxes]
        mmsi = self._followed_mmsi()
        if mmsi is not None:
            wanted["mmsi"] = [mmsi]
        return {"type": "subscribe", **wanted} if wanted else None

    async def _stream_loop(self) -> None:
        """Hold the live stream open while there is something to listen for,
        and connect again, ever more patiently, when it drops."""
        wait = BACKOFF_FIRST_SECONDS
        while True:
            # Nothing to listen for, or the service asked for a pause: no connection.
            if self._subscription() is None or time.monotonic() < self._wait_until:
                await asyncio.sleep(STREAM_CHECK_SECONDS / 2)
                continue
            await self._stream_budget.take()
            started = time.monotonic()
            try:
                await self._stream_once()
            except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as error:
                log.info("open waters stream dropped: %s", _safe(error))
            finally:
                self._stream_up = False
            if time.monotonic() - started >= STREAM_GOOD_SECONDS:
                wait = BACKOFF_FIRST_SECONDS
            await asyncio.sleep(wait)
            wait = min(BACKOFF_MOST_SECONDS, wait * 2)

    async def _stream_once(self) -> None:
        url = self._base.replace("http", "ws", 1) + "/v1/stream"
        async with self._http.ws_connect(url, heartbeat=30, timeout=aiohttp.ClientWSTimeout(
                ws_close=5.0)) as ws:
            self._note_clock(getattr(getattr(ws, "_response", None), "headers", {}))
            sent: dict = {"now": None, "area": 0.0}
            keeper = asyncio.create_task(self._keep_subscribed(ws, sent))
            try:
                async for frame in ws:
                    if frame.type != aiohttp.WSMsgType.TEXT:
                        continue
                    try:
                        message = json.loads(frame.data)
                    except ValueError:
                        continue
                    if not isinstance(message, dict):
                        continue
                    kind = message.get("type")
                    if kind == "event":
                        self._stream_up = True
                        self._on_event(message)
                    elif kind == "welcome":
                        self._on_welcome(message)
                    elif kind == "error":
                        self._on_refusal(message, sent)
            finally:
                keeper.cancel()
                await asyncio.gather(keeper, return_exceptions=True)

    async def _keep_subscribed(self, ws, sent: dict) -> None:
        """Tell the stream what to carry whenever that changes (at most once a
        second), and hang up when nothing has been wanted for a while."""
        idle_since = None
        while not ws.closed:
            wanted = self._subscription()
            if wanted != sent["now"]:
                await ws.send_json(wanted or {"type": "unsubscribe"})
                sent["now"] = wanted
                sent["area"] = area(self._boxes) if wanted and "bbox" in wanted else 0.0
            if wanted is None:
                idle_since = idle_since or time.monotonic()
                if time.monotonic() - idle_since >= STREAM_IDLE_CLOSE_SECONDS:
                    await ws.close()
                    return
            else:
                idle_since = None
            await asyncio.sleep(STREAM_CHECK_SECONDS)

    def _on_welcome(self, message: dict) -> None:
        """The stream's first message says what we are allowed."""
        limits = message.get("limits")
        if not isinstance(limits, dict):
            return
        allowed = limits.get("area", math.inf)     # absent means no limit
        if isinstance(allowed, (int, float)) and allowed > 0 and allowed != self._area_limit:
            self._area_limit = float(allowed)
            self._view_changed.set()

    def _on_refusal(self, message: dict, sent: dict) -> None:
        log.info("open waters stream refused: %s", message.get("error"))
        if sent["area"] and "bbox" in str(message.get("error")):
            # The box is too big for us after all: fall back to tiles for it.
            self._area_limit = min(self._area_limit, sent["area"] * 0.9)
            self._view_changed.set()

    def _on_event(self, event: dict) -> None:
        """One report from the stream: where a ship is, or what it is."""
        kind, message, mmsi = event.get("msg_type"), event.get("message"), event.get("mmsi")
        if not isinstance(message, dict) or not ais.valid_mmsi(mmsi):
            return
        positional, static = kind in _POSITION_MESSAGES, kind in _STATIC_MESSAGES
        if not (positional or static):
            return                      # shore stations, buoys, aircraft, text messages
        ship = self._ships.get(mmsi)
        attribution, source = event.get("attribution"), event.get("source")
        if isinstance(source, str) and isinstance(attribution, str):
            self.credits[source.split(":")[0]] = attribution
        moved = False
        if positional:
            lat, lon = message.get("Latitude"), message.get("Longitude")
            sent_at = feed_time(event.get("time"))
            if sent_at is None or not ais.valid_position(lat, lon):
                return
            ts = min(time.time(), self._on_our_clock(sent_at))
            if ship is None:
                ship = self._ships[mmsi] = Ship(mmsi)
            if self._newer(ship, ts, rough=False):
                moved = True
                ship.ts = max(ts, ship.ts) if ship.lat is not None else ts
                ship.lat, ship.lon, ship.rough = float(lat), float(lon), False
                ship.speed = ais.speed_kn(message.get("Sog"))
                ship.course = ais.course_deg(message.get("Cog"))
                ship.heading = ais.heading_deg(message.get("TrueHeading"))
                if kind == "PositionReport":
                    status = message.get("NavigationalStatus")
                    ship.status = status if isinstance(status, int) else None
                    ship.turn = message.get("RateOfTurn")
                accurate = message.get("PositionAccuracy")
                ship.accurate = accurate if isinstance(accurate, bool) else None
                ship.source = source if isinstance(source, str) else ship.source
        elif ship is None:
            # What a ship is, before we know where it is: nothing to show yet.
            # A followed ship is kept, so its first position arrives complete.
            if mmsi != self._followed_mmsi():
                return
            ship = self._ships[mmsi] = Ship(mmsi)
        ship.heard = time.monotonic()
        before = (ship.name, ship.type_no, ship.length, ship.transponder)
        ship.transponder = _CLASS_OF_MESSAGE.get(kind, ship.transponder)
        if static:
            take_static_message(ship, kind, message)
        if ship.lat is not None and (moved or before != (ship.name, ship.type_no, ship.length,
                                                         ship.transponder)):
            self.world.update(self.id, [ship.item()])

    # ------------------------------------------------------- housekeeping

    async def _prune_loop(self) -> None:
        while True:
            await asyncio.sleep(PRUNE_EVERY_SECONDS)
            self._prune()

    def _prune(self) -> None:
        """Take ships off the map that the service has stopped telling us
        about: they left the area, went silent, or the view moved away."""
        now, followed = time.monotonic(), self._followed_mmsi()
        gone = [mmsi for mmsi, ship in self._ships.items()
                if now - ship.heard > (KEEP_FOLLOWED_SECONDS if mmsi == followed else KEEP_SECONDS)]
        for mmsi in gone:
            del self._ships[mmsi]
        self.world.remove(self.id, [f"s:{mmsi}" for mmsi in gone])

    # ------------------------------------------------------------ details

    async def describe(self, object_id: str) -> list[tuple[str, str]]:
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdigit() else None
        ship = self._ships.get(mmsi)
        if ship is None or ship.lat is None:
            return []
        await self._fetch_more(ship)
        return self._fields(ship)

    def destination_of(self, object_id: str) -> str | None:
        """The Destination the ship sent, as held; nothing fetched."""
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdigit() else None
        ship = self._ships.get(mmsi)
        return ship.destination if ship is not None and ship.destination else None

    def facts(self, object_id: str) -> dict:
        """For the search: what the feed has sent about the ship, nothing fetched."""
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdigit() else None
        ship = self._ships.get(mmsi)
        if ship is None:
            return {}
        facts = {"imo": str(ship.imo) if ship.imo else None, "callsign": ship.callsign,
                 "flag": ais.flag_of(ship.mmsi), "type": ais.ship_type_text(ship.type_no)}
        return {key: value for key, value in facts.items() if value}

    def photo_hints(self, object_id: str) -> dict:
        """Where a photo of the ship may be found: the two Wikimedia Commons
        addresses in the service's own record of it (fetched by describe)."""
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdigit() else None
        ship = self._ships.get(mmsi)
        extra = (ship.extra if ship is not None else None) or {}
        registered = extra.get("particulars") if isinstance(extra.get("particulars"), dict) else {}
        hints = {"imo": ship.imo if ship is not None else None,
                 "commons_file": registered.get("image"),
                 "commons_category": registered.get("commons_category")}
        return {name: value for name, value in hints.items() if value}

    async def _fetch_more(self, ship: Ship) -> None:
        """Ask the service for its own record of the ship and, once, for where
        it has been. The panel asks every few seconds; the service is asked
        every two minutes at most, and a failure just leaves the panel shorter."""
        if self._http is None:
            return
        now = time.monotonic()
        if now < self._wait_until:
            return      # the service asked for a pause: that goes for the details too
        wait = DETAILS_REFRESH_SECONDS if ship.extra else DETAILS_RETRY_SECONDS
        if ship.extra_at and now - ship.extra_at < wait:
            return
        ship.extra_at = now
        path = f"/v1/vessels/{ship.mmsi:09d}"
        asks = [self._get(path, None, self._rest)]
        if not ship.trail_asked:
            asks.append(self._get(path + "/track", {"limit": str(TRAIL_POINTS)}, self._rest))
        try:
            answers = await asyncio.wait_for(asyncio.gather(*asks, return_exceptions=True), 8.0)
        except asyncio.TimeoutError:
            return
        for answer in answers:
            # "Slow down" and "not you" count for the whole feed, not just this panel.
            if isinstance(answer, Trouble) and (answer.busy or answer.refused):
                self._failed(answer)
                break
        record = answers[0]
        if isinstance(record, tuple) and record[0] == 200 and isinstance(record[1], dict):
            p = record[1].get("properties")
            if isinstance(p, dict):
                before = ship.item()
                ship.extra = p
                take_particulars(ship, p)
                if ship.item() != before:       # the name, the size or the registry was new to us
                    self.world.update(self.id, [ship.item()])
            credits = record[1].get("attribution")
            if isinstance(credits, dict):
                self.credits.update({k: v for k, v in credits.items() if isinstance(v, str)})
        if len(answers) > 1:
            track = answers[1]
            if isinstance(track, tuple) and track[0] in (200, 404):
                ship.trail_asked = True
                if track[0] == 200 and isinstance(track[1], dict):
                    self._seed_trail(ship, track[1])

    def _seed_trail(self, ship: Ship, track: dict) -> None:
        try:
            line, shape = track["geometry"]["coordinates"], track["geometry"]["type"]
            times = track["properties"]["times"]
        except (KeyError, TypeError):
            return
        if shape == "Point":
            line = [line]
        points = []
        for place, when in zip(line, times):
            when = feed_time(when)
            if when is None or not isinstance(place, list) or len(place) < 2:
                continue
            lon, lat = place[:2]
            if ais.valid_position(lat, lon):
                points.append((round(lat, 5), round(lon, 5), round(self._on_our_clock(when), 2)))
        self.world.seed_trail(f"s:{ship.mmsi}", points)

    def _fields(self, ship: Ship) -> list[tuple[str, str]]:
        """The rows of the details panel, ready to show, in order."""
        extra = ship.extra or {}
        registered = extra.get("particulars") if isinstance(extra.get("particulars"), dict) else {}
        rows: list[tuple[str, str]] = []

        def add(label: str, value) -> None:
            if value not in (None, ""):
                rows.append((label, str(value)))

        kind_of_ship = ais.ship_type_text(ship.type_no)
        described = ais.clean_text(registered.get("ship_type"))
        if described and kind_of_ship and described.lower() != kind_of_ship.lower():
            kind_of_ship = f"{kind_of_ship} ({described})"
        add("Type", kind_of_ship or (described.capitalize() if described else None))
        add("Flag", ais.flag_of(ship.mmsi))
        add("MMSI", ship.mmsi)
        add("IMO", ship.imo)
        add("Call sign", ship.callsign)
        if ship.length and ship.beam:
            add("Length and beam", f"{_metres(ship.length)} × {_metres(ship.beam)}")
        elif ship.length:
            add("Length", _metres(ship.length))
        add("Draught", _metres(ship.draught) if ship.draught else None)
        add("Destination", ship.destination)
        add("ETA", ship.eta)
        add("Status", ais.nav_status_text(ship.status))
        add("Speed", "unknown" if ship.speed is None else f"{ship.speed:.1f} kn")
        add("Course", _degrees(ship.course))
        add("Heading", _degrees(ship.heading))
        add("Rate of turn", ais.rate_of_turn_text(ship.turn, ship.speed))
        if ship.accurate is not None:
            add("Position accuracy", "High (within 10 m)" if ship.accurate else "Low (over 10 m)")
        if ship.transponder:
            add("AIS class", f"{ship.transponder} ({'ship' if ship.transponder == 'A' else 'small craft'}"
                             " transponder)")
        # (How old the position is, the window works out itself from the report.)
        add("Near", ais.clean_text(extra.get("near")))
        add("Operator", ais.clean_text(registered.get("operator")))
        add("Owner", ais.clean_text(registered.get("owner")))
        built = [str(part) for part in (registered.get("year_built"),
                                        ais.clean_text(registered.get("builder"))) if part]
        add("Built", ", ".join(built))
        tonnage = registered.get("gross_tonnage")
        if isinstance(tonnage, (int, float)) and not isinstance(tonnage, bool):
            add("Gross tonnage", f"{tonnage:,.0f}")
        add("Home port", ais.clean_text(registered.get("home_port")))
        add("Registered in", ais.clean_text(registered.get("registry")))
        first = feed_time(extra.get("first_seen"))
        if first is not None:
            add("First seen", time.strftime("%d %b %Y", time.gmtime(first)).lstrip("0"))
        for label, key in (("Wikipedia", "wikipedia"), ("Photo", "image")):
            link = registered.get(key)
            add(label, link if isinstance(link, str) and link.startswith("https://") else None)
        source = (ship.source or "").split(":")[0]
        add("Heard through", _HEARD_THROUGH.get(source, source))
        add("Data credit", self.credits.get(source, CREDIT))
        return rows
