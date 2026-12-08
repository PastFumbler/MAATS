"""Windy Webcams: cameras world-wide, with the user's OWN free Windy key.

This source exists only when the user has put a key into <data folder>/keys.json
as "windy_webcams" (see engine/keys.py); engine/app.py then adds it to the
store. That is why SOURCES at the foot of this file is empty: MAATS ships no
key, and without one this file does nothing.

The key travels in the header "x-windy-api-key", to api.windy.com only, never
in an address, never followed through a redirect. It is not kept in any
camera, error text, status line or log line: every text that could come back
from Windy goes through `redact` before it is kept.

What Windy's service is (Webcams API v3; documentation and terms read on
1 December 2026, and seven real requests made with a free key that day):

  GET https://api.windy.com/webcams/api/v3/webcams
        ?bbox=<north>,<east>,<south>,<west>        (that order)
        &limit=50&offset=0                          (limit: 50 at most; offset: 1,000 at most, free tier)
        &include=categories,images,location,player,urls
        &sortKey=popularity&sortDirection=desc
    -> {"total": 89, "webcams": [{"webcamId", "title", "status", "lastUpdatedOn",
        "categories": [{"id", "name"}], "location": {"latitude", "longitude", "city", "country", ...},
        "images": {"current": {"icon", "thumbnail", "preview"}, ...},
        "player": {"day", "month", "year", "lifetime", and sometimes "live"}, "urls": {"detail", ...}}]}
  GET .../webcams/<webcamId>?include=...           one camera, with fresh addresses

  Limits seen in the answers' own headers: 300 requests a minute
  (X-RateLimit-Limit: 300, X-RateLimit-Reset: 60). No daily limit is stated.
  Free tier: pictures no larger than "preview" (400 x 224), and their
  addresses stop working after 10 minutes (one Windy page says 15).

There are tens of thousands of cameras, so there is no whole list. MAATS asks
for the area in view, from zoom 9 only, in fixed squares of one degree, and
keeps each square's answer in memory for six hours (nothing of Windy's is
written to disk). A square is asked for its 150 most viewed cameras at most
(three requests). MAATS holds itself to 60 requests a minute and 3,000 a day:
a fifth of what Windy allows.

Windy's terms ask for three things, and this source gives the window what it
needs for each:
  * the courtesy line "Webcams provided by Windy.com - add a webcam" ("Mention
    us"), the first part linked to Windy's webcams page and the second to its
    "add" page (`credit`, `link`, and `credit_also` in the detail record). The
    window shows it once: right under the picture and the player when the
    player is there, else under Credit;
  * every picture linked to the camera's page on Windy or to Windy's player
    (`page` is that page; `player` in the detail record is the player, which
    the window may show in a frame);
  * pictures used only at the addresses the service hands out, at their own
    size or smaller, never stretched.

The player in the frame is ALWAYS Windy's own time-lapse player on
webcams.windy.com: the day's, else the month's, the year's or the lifetime's,
whichever the answer has. A camera's "live" player is often on its owner's own
site, which the window's frame may not load, so it is never framed and never
makes the camera a live one (it keeps the colour of its kind): it becomes
`live_link`, an https address the window offers as "Open the live stream in
your browser", handed to the PC's browser.
"""

import asyncio
import json
import logging
import math
import time
from collections import OrderedDict, deque
from datetime import datetime
from urllib.parse import urlencode, urlsplit

from ..base import Busy, SourceError, ViewSource, get_bytes
from ..links import why_not
from ..model import Camera, host_of, make_camera

log = logging.getLogger(__name__)

KEY_NAME = "windy_webcams"                 # its name in keys.json
SOURCE_ID = "windy"
API = "https://api.windy.com/webcams/api/v3"
KEY_HEADER = "x-windy-api-key"
INCLUDE = "categories,images,location,player,urls"
PICTURE_HOST = "imgproxy.windy.com"
PLAYER_HOST = "webcams.windy.com"
PAGE_HOSTS = ("windy.com", "www.windy.com")
# The time-lapse players, the first one an answer has is framed.
PLAYER_SPANS = ("day", "month", "year", "lifetime")

PAGE_SIZE = 50                 # Windy's own maximum per request
PAGES_PER_TILE = 3             # so a square brings its 150 most viewed cameras at most
MAX_TILES = 24                 # squares asked for one view (a 4K screen at zoom 9 needs about 24)
TILE_MAX_AGE = 6 * 3600.0      # a square's answer is good for this long
TILES_KEPT = 300               # squares kept in memory; the least recently looked at go first
MIN_GAP = 0.25                 # seconds between two requests
PER_MINUTE = 60                # our own ceiling; Windy allows 300
PER_DAY = 3000                 # our own ceiling; Windy states none
FIRST_PAUSE = 30.0             # after a failure; doubles each time
MAX_PAUSE = 30 * 60.0
REFUSED_PAUSE = 30 * 60.0      # after "this key is not accepted"
REQUEST_SECONDS = 20.0
MAX_ANSWER_BYTES = 2 * 1024 * 1024
# The picture is asked for again this often while its panel is open. Each
# time the window should ask the engine for the camera again (the detail
# record says "reask": true), because the address itself stops working.
REFRESH_SECONDS = 300
# A camera asked for less than this long ago is not asked for again: its
# addresses still work (they last ten minutes), and a pointer resting on a
# marker or a panel opened twice must not cost Windy a request each time.
FRESH_FOR = 240.0

# Windy's categories, most telling first: the first one a camera has decides
# what MAATS calls it.
KIND_BY_CATEGORY = (
    ("airport", "airport"), ("port", "port"), ("traffic", "road"),
    ("city", "city"), ("square", "city"), ("building", "city"), ("village", "city"),
    ("meteo", "weather"),
)


class _OverBudget(Exception):
    """Our own request ceiling is reached; not a fault of the service."""


class _Tile:
    def __init__(self, cameras: list[Camera], fetched: float, total: int):
        self.cameras, self.fetched, self.total = cameras, fetched, total


def kind_of(categories) -> str:
    """MAATS's kind for a camera from Windy's list of categories."""
    have = {category.get("id") for category in categories or () if isinstance(category, dict)}
    for theirs, ours in KIND_BY_CATEGORY:
        if theirs in have:
            return ours
    return "other"


def tiles_of(bbox, limit: int = MAX_TILES) -> list[tuple[int, int]]:
    """The one-degree squares (south edge, west edge) a view touches, the
    ones nearest its middle first, at most `limit`. West greater than east
    means the view crosses the 180 degree line."""
    try:
        west, south, east, north = (float(value) for value in bbox)
    except (TypeError, ValueError):
        return []
    if not all(math.isfinite(value) for value in (west, south, east, north)):
        return []
    south, north = max(south, -90.0), min(north, 90.0)
    if south > north or abs(east - west) >= 360.0:
        return []
    west = (west + 180.0) % 360.0 - 180.0
    east = (east + 180.0) % 360.0 - 180.0
    if west > east:
        east += 360.0
    row0, col0 = math.floor(south), math.floor(west)
    row1, col1 = max(row0, math.ceil(north) - 1), max(col0, math.ceil(east) - 1)
    row0, row1 = max(row0, -90), min(row1, 89)
    mid_row, mid_col = (south + north) / 2 - 0.5, (west + east) / 2 - 0.5
    found = [(row, col) for row in range(row0, row1 + 1) for col in range(col0, col1 + 1)]
    found.sort(key=lambda tile: (tile[0] - mid_row) ** 2 + (tile[1] - mid_col) ** 2)
    return [(row, (col + 180) % 360 - 180) for row, col in found[:max(0, limit)]]


class WindyWebcams(ViewSource):
    id = SOURCE_ID
    label = "Windy Webcams"
    credit = "Webcams provided by Windy.com"
    link = "https://www.windy.com/webcams"
    licence = ("Windy Webcams API terms, with your own free key: small pictures, "
               "each linked to its page on Windy")
    default_on = True                    # having put the key in keys.json is the opt-in
    hosts = ("api.windy.com", PICTURE_HOST, PLAYER_HOST)
    media_hosts = (PICTURE_HOST,)        # where the window loads the pictures from
    # The pictures as images, and Windy's own player as a frame.
    page_policy = {"img": [f"https://{PICTURE_HOST}"], "frame": [f"https://{PLAYER_HOST}"]}
    max_cameras = 20000
    # The second half of the courtesy line Windy's terms ask for.
    credit_also = {"text": "add a webcam", "link": "https://www.windy.com/webcams/add"}

    def __init__(self, key: str, redact=None, clock=time.time, api: str = API):
        if not key:
            raise ValueError("the Windy source needs a key")
        self._key = key
        # Blanks the key (and any other) out of a text; see engine/keys.py.
        self._redact = redact or (lambda text: str(text).replace(key, "[key hidden]"))
        self._clock = clock
        self._api = api.rstrip("/")
        api_host = urlsplit(self._api).hostname or ""
        self._api_hosts = (api_host,)                      # the ONLY host the key is ever sent to
        self._plain_http = api_host == "127.0.0.1"         # a stand-in on this PC, in the tests
        self._tiles: OrderedDict[tuple[int, int], _Tile] = OrderedDict()
        self._more: dict[str, dict] = {}                   # camera id -> player address, picture time
        self._lock = asyncio.Lock()                        # one request at a time
        self._asked_minute: deque[float] = deque()
        self._asked_day: deque[float] = deque()
        self._last_asked = 0.0
        self._failures = 0
        self._pause_until = 0.0
        self.requests = 0                                  # how many were ever made (for the tests)

    def __repr__(self) -> str:           # never the key
        return "WindyWebcams()"

    # ------------------------------------------------------------ what is held

    def cameras(self) -> list[Camera]:
        found: dict[str, Camera] = {}
        for tile in self._tiles.values():
            for camera in tile.cameras:
                found.setdefault(camera.id, camera)
        return list(found.values())

    def more_about(self, camera: Camera) -> dict:
        more = self._more.get(camera.id, {})
        return {"player": more.get("player"), "live_link": more.get("live_link"),
                "updated": more.get("updated"), "reask": True, "credit_also": dict(self.credit_also)}

    # -------------------------------------------------------- covering a view

    async def cover(self, session, bbox, zoom: float, arrived=None) -> None:
        if zoom < self.min_zoom:
            return
        tiles = tiles_of(bbox)
        for tile in tiles:
            if tile in self._tiles:
                self._tiles.move_to_end(tile)              # looked at just now: keep it longest
        if not any(self._wanted(tile) for tile in tiles):
            return
        async with self._lock:
            for tile in tiles:
                if not self._wanted(tile):                 # another look may have brought it meanwhile
                    continue
                if self._clock() < self._pause_until:
                    break
                try:
                    cameras, total = await self._fetch_tile(session, tile)
                except _OverBudget:
                    self.detail = "Windy: pausing a moment to stay well inside its limits"
                    break
                except SourceError as error:
                    self._failed(error)
                    break
                self._tiles[tile] = _Tile(cameras, self._clock(), total)
                self._tiles.move_to_end(tile)
                self._succeeded()
                self._trim()
                if arrived is not None:
                    arrived()

    def _wanted(self, tile) -> bool:
        held = self._tiles.get(tile)
        return held is None or held.fetched + TILE_MAX_AGE < self._clock()

    async def _fetch_tile(self, session, tile) -> tuple[list[Camera], int]:
        south, west = tile
        cameras: dict[str, Camera] = {}
        total, offset = 0, 0
        while offset < PAGE_SIZE * PAGES_PER_TILE:
            answer = await self._ask(session, "/webcams", {
                "bbox": f"{south + 1},{west + 1},{south},{west}",      # north, east, south, west
                "limit": PAGE_SIZE, "offset": offset, "include": INCLUDE,
                "sortKey": "popularity", "sortDirection": "desc"})
            webcams = answer.get("webcams") if isinstance(answer, dict) else None
            if not isinstance(webcams, list):
                raise SourceError("Windy's answer holds no list of cameras")
            for webcam in webcams:
                camera = self._camera(webcam)
                if camera is not None:
                    cameras.setdefault(camera.id, camera)
            count = answer.get("total")
            total = count if isinstance(count, int) and not isinstance(count, bool) else len(webcams)
            offset += PAGE_SIZE
            if len(webcams) < PAGE_SIZE or offset >= total:
                break
        return list(cameras.values()), total

    def _trim(self) -> None:
        """Keep memory small: drop the squares not looked at for longest."""
        if len(self._tiles) <= TILES_KEPT:
            return
        while len(self._tiles) > TILES_KEPT:
            self._tiles.popitem(last=False)
        held = {camera.id for tile in self._tiles.values() for camera in tile.cameras}
        self._more = {camera_id: more for camera_id, more in self._more.items() if camera_id in held}

    # ------------------------------------------------------------- one camera

    async def fresh(self, session, camera: Camera) -> Camera:
        """The camera asked for again: its picture address works for only ten
        minutes. If Windy cannot be asked just now, the one in hand is given."""
        their_id = camera.id.rsplit(":", 1)[-1]
        if not their_id.isdigit() or self._clock() < self._pause_until:
            return camera
        latest = self._more.get(camera.id, {})
        if latest.get("camera") is not None and self._clock() - latest.get("at", 0.0) < FRESH_FOR:
            return latest["camera"]            # asked a moment ago: still good
        try:
            # Not behind the lock: a details panel must not wait for a view being filled.
            answer = await self._ask(session, f"/webcams/{their_id}", {"include": INCLUDE})
        except _OverBudget:
            return camera
        except SourceError as error:
            if error.status != 404:            # one camera that is gone is not a fault of the service
                self._failed(error)
            return camera
        self._succeeded()
        again = self._camera(answer)
        return again if again is not None and again.id == camera.id else camera

    # ------------------------------------------------------- reading an answer

    def _camera(self, webcam) -> Camera | None:
        """One camera from one entry of Windy's answer, or None."""
        if not isinstance(webcam, dict) or webcam.get("status") != "active":
            return None
        their_id = webcam.get("webcamId")
        if isinstance(their_id, bool) or not isinstance(their_id, int):
            return None
        location = webcam.get("location") if isinstance(webcam.get("location"), dict) else {}
        images = webcam.get("images") if isinstance(webcam.get("images"), dict) else {}
        current = images.get("current") if isinstance(images.get("current"), dict) else {}
        picture = current.get("preview") or current.get("thumbnail")
        if not isinstance(picture, str) or not picture.startswith("https://") \
                or host_of(picture) != PICTURE_HOST:
            return None
        urls = webcam.get("urls") if isinstance(webcam.get("urls"), dict) else {}
        page = urls.get("detail")
        if not isinstance(page, str) or not page.startswith("https://") or host_of(page) not in PAGE_HOSTS:
            # The terms want every picture linked to Windy; the address is always of this form.
            page = f"https://www.windy.com/webcams/{their_id}"
        place = ", ".join(part for part in (location.get("city"), location.get("country"))
                          if isinstance(part, str) and part.strip())
        camera = make_camera(
            self.id, their_id, webcam.get("title"), location.get("latitude"), location.get("longitude"),
            kind=kind_of(webcam.get("categories")), mode="image", url=picture,
            refresh_s=REFRESH_SECONDS, extra=place or None, page=page)
        if camera is None:
            return None
        player = webcam.get("player") if isinstance(webcam.get("player"), dict) else {}
        self._more[camera.id] = {"player": time_lapse(player), "live_link": live_link(player),
                                 "updated": _seconds(webcam.get("lastUpdatedOn")),
                                 "camera": camera, "at": self._clock()}
        return camera

    # -------------------------------------------------------------- one request

    async def _ask(self, session, path: str, params: dict):
        """One polite request. The key goes in the header and nowhere else."""
        now = self._clock()
        while self._asked_minute and self._asked_minute[0] <= now - 60.0:
            self._asked_minute.popleft()
        while self._asked_day and self._asked_day[0] <= now - 86400.0:
            self._asked_day.popleft()
        if len(self._asked_minute) >= PER_MINUTE or len(self._asked_day) >= PER_DAY:
            raise _OverBudget()
        wait = self._last_asked + MIN_GAP - time.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
        self._last_asked = time.monotonic()
        self._asked_minute.append(now)
        self._asked_day.append(now)
        self.requests += 1
        try:
            payload = await get_bytes(
                session, f"{self._api}{path}?{urlencode(params)}", self._api_hosts,
                headers={KEY_HEADER: self._key, "Accept": "application/json"},
                max_bytes=MAX_ANSWER_BYTES, allow_http=self._plain_http,
                seconds=REQUEST_SECONDS, redirects=0)      # the key is never carried to another address
            return json.loads(payload)
        except (ValueError, UnicodeError):
            raise SourceError("Windy's answer is not readable") from None

    def _succeeded(self) -> None:
        self.answered = self._clock()
        self._failures, self._pause_until = 0, 0.0
        self.error = self.detail = ""

    def _failed(self, error: SourceError) -> None:
        self._failures += 1
        pause = min(FIRST_PAUSE * 2 ** (self._failures - 1), MAX_PAUSE)
        if isinstance(error, Busy):
            words, pause = "Windy asked us to slow down", max(pause, error.retry_after)
        elif error.status in (401, 403):
            words, pause = "Windy did not accept the key in keys.json", REFUSED_PAUSE
        else:
            words = self._redact(str(error) or type(error).__name__)
        self._pause_until = self._clock() + pause
        self.error = self._redact(words)
        minutes = max(1, round(pause / 60.0))
        self.detail = f"Windy: {self.error}; trying again in {minutes} min"
        log.warning("camera source windy failed: %s (next try in %d s)", self.error, pause)


def time_lapse(player: dict) -> str | None:
    """The player to frame: Windy's own time-lapse (day, else month, year or
    lifetime) on webcams.windy.com over https, else None. Never the live one."""
    for span in PLAYER_SPANS:
        address = player.get(span)
        if isinstance(address, str) and address.startswith("https://") and host_of(address) == PLAYER_HOST:
            return address
    return None


def live_link(player: dict) -> str | None:
    """The camera's live stream, to open in the PC's browser only: an https
    address on any host that passes the link check every camera page passes
    (links.why_not), else None."""
    address = player.get("live")
    if not isinstance(address, str) or not address.startswith("https://") or why_not(address) is not None:
        return None
    return address.strip()


def _seconds(when) -> int | None:
    """Seconds since 1970 from a time such as "2026-12-01T21:42:38.000Z", else None."""
    if not isinstance(when, str):
        return None
    try:
        return int(datetime.fromisoformat(when.replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


# Empty on purpose: this source needs the user's key, so engine/app.py makes
# it (WindyWebcams(key)) only when keys.json holds one.
SOURCES: list = []
