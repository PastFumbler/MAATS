"""The link to the user's own MAATS server: the only code that talks to it
(docs/ARCHITECTURE.md, "Maps from your server", "The app's engine side").

The server is the small program in server/ (its contract: docs/SERVER.md).
It serves two maps tile by tile to the people the owner gave a key. This
module holds:

  * the map pass: ONE thing to paste, "maats-pass:<host>[:<port>]:<key>",
    which the owner's command on the server prints (server/admin.py new-key
    --address). The address and the key may also be given apart. The pass
    lives in keys.json under "maats_server", like every key: never in
    settings.json, never in an answer, a status entry or a log line;
  * read_index(): the strict reading of the server's index.json;
  * ServerLink: the state of the link, the health check (index.json), the
    pace and the pauses, and the one request helper.

Rules kept here: HTTPS only with the certificate checked (plain http only to
a stand-in on 127.0.0.1, which only the tests set up); no redirect is ever
followed; no cookies; the key only in "Authorization: Bearer", only to the
pass's own host; nothing is asked without a pass; and nothing but index.json
and tiles is ever asked (maps only: no tracking, no accounts).
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import json
import logging
import re
import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit

import aiohttp

from . import PLAIN_USER_AGENT

log = logging.getLogger(__name__)

API = 1                                  # the server's api this app knows (docs/SERVER.md, "Routes (api 1)")
KEY_NAME = "maats_server"                # keys.json
PASS_PREFIX = "maats-pass:"
KEY_SHAPE = re.compile(r"mts_[A-Za-z0-9_-]{43}")
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_NUMBER_LABEL = re.compile(r"0x[0-9a-f]*|[0-9]+")     # "203", "0x7f": a label of an IP address written as numbers
ADDRESS_MOST = 200
INDEX_PATH = "/maps/v1/index.json"
INDEX_MOST = 64 * 1024
TILE_MOST = 1024 * 1024 + 64 * 1024      # the largest tile a map may hold (1 MB), with room to spare
REQUEST_SECONDS = 20.0
TEST_SECONDS = 10.0

# The two maps this app can draw from a server, and what each must look like.
MAPS = {
    "street": {"kind": "basemap", "tiles": "vector", "ext": "mvt", "type": "application/vnd.mapbox-vector-tile",
               "name": "Street map", "most_zoom": 15},
    "satellite": {"kind": "satellite", "tiles": "webp", "ext": "webp", "type": "image/webp",
                  "name": "Satellite", "most_zoom": 14},
}
WHY = ("licence-check", "missing", "damaged", "maintenance")
_BUILD = re.compile(r"[A-Za-z0-9._-]{1,40}")
_PLAIN = re.compile(r"[^\w .,;:()'/&+©–-]", re.UNICODE)

# The states (protocol.SERVER_STATES).
OFF, CHECKING, ONLINE, REFUSED, UNREACHABLE, LIMITED, OLD = (
    "off", "checking", "online", "refused", "unreachable", "limited", "old")

# The health check: index.json every 5 minutes while online; after a failure
# 30 s, 1, 2 and 5 minutes, then every 5 minutes. Back online only after two
# good checks at least 30 s apart.
CHECK_EVERY = 300.0
RETRIES = (30.0, 60.0, 120.0, 300.0)
GOOD_GAP = 30.0
# A tile that says the build changed, or a 403: index.json is read again at once, but at most once in this
# long; another such tile within it moves the next check to the end of it (never one per tile).
RECHECK_LEAST = 30.0
# 8 failed tiles within 30 s: the server is taken as unreachable.
FAILED_TILES = 8
FAILED_WINDOW = 30.0
# Pauses the server asks for (429): at least this, doubling while repeated, at most 30 min.
FIRST_PAUSE = 1.0
MOST_PAUSE = 30 * 60.0
LIMITED_LEAST, LIMITED_MOST = 60.0, 24 * 3600.0
# The pace: never more than the server allows one device (docs/SERVER.md, "Limits").
PER_SECOND, BURST, AT_ONCE = 40.0, 300.0, 6
WAIT_MOST = 10.0                         # a tile that cannot be asked for within this long: 503 to the page

SAID = {
    OFF: "",
    CHECKING: "Asking your server",
    ONLINE: "Your server: maps online",
    REFUSED: "Your server refused this PC's key: the maps on this PC are used. Check Your keys, Server maps.",
    UNREACHABLE: "Your server is not reachable: the maps on this PC are used.",
    LIMITED: "Your server's map allowance is used up: the maps on this PC are used until it renews.",
    OLD: "Your server is newer than this app: update Planeteer - MAATS to use its maps.",
}


# ------------------------------------------------------------ the map pass

class PassProblem(ValueError):
    """A pass, address or key that cannot be used; str() is plain words for the user."""


def address_ok(text: object) -> str:
    """The server's address as kept: "host" or "host:port" (lower case, no 443).
    Accepts "maps.example.org", "maps.example.org:8443" or "https://maps.example.org/".
    Raises PassProblem: http, a bare IP address, a user name, a path, a query."""
    if not isinstance(text, str) or not text.strip():
        raise PassProblem("Give your server's web address, for example maps.example.org.")
    address = text.strip()
    lowered = address.lower()
    if "://" in lowered:
        if not lowered.startswith("https://"):
            raise PassProblem("Your server's address must be an https address.")
        address = address[len("https://"):]
        if address.endswith("/"):
            address = address[:-1]
    if any(mark in address for mark in "@/?#\\ []"):
        raise PassProblem("Give only your server's web address, for example maps.example.org "
                          "(no path, no user name).")
    host, colon, port_text = address.lower().partition(":")
    port = 443
    if colon:
        if not port_text.isdigit() or not 1 <= int(port_text) <= 65535 or len(port_text) > 5:
            raise PassProblem("The port in your server's address is not a number from 1 to 65535.")
        port = int(port_text)
    labels = host.split(".")
    if (len(host) > ADDRESS_MOST or len(labels) < 2 or not all(_LABEL.fullmatch(label) for label in labels)):
        raise PassProblem("That is not a web address, for example maps.example.org.")
    if labels[-1].isdigit() or all(_NUMBER_LABEL.fullmatch(label) for label in labels):
        raise PassProblem("Use your server's web name, not a bare IP address: its certificate is made for a name.")
    return host if port == 443 else f"{host}:{port}"


def key_ok(text: object) -> str:
    """The access key, trimmed. Raises PassProblem when it is not the server's shape."""
    key = text.strip() if isinstance(text, str) else ""
    if not KEY_SHAPE.fullmatch(key):
        raise PassProblem("An access key starts with mts_ and has 43 more letters, digits, - or _.")
    return key


def make_pass(address: str, key: str) -> str:
    return f"{PASS_PREFIX}{address_ok(address)}:{key_ok(key)}"


def parse_pass(text: object) -> tuple[str, str]:
    """(address, key) of a map pass. Raises PassProblem."""
    value = text.strip() if isinstance(text, str) else ""
    if not value.lower().startswith(PASS_PREFIX):
        raise PassProblem("Paste the whole map pass: it starts with maats-pass:. "
                          "Or give the server's address and the key apart.")
    address, colon, key = value[len(PASS_PREFIX):].rpartition(":")
    if not colon:
        raise PassProblem("This map pass is cut short: paste all of it.")
    return address_ok(address), key_ok(key)


def pass_from(value: object, address: object = None) -> str:
    """The canonical pass from what the page sent: a whole pass, or a key with an address. Raises PassProblem."""
    if address is not None and address != "":
        return make_pass(address_ok(address), key_ok(value))
    found_address, key = parse_pass(value)
    return make_pass(found_address, key)


# ------------------------------------------------------------ index.json

class IndexProblem(Exception):
    """index.json could not be read as the contract says."""


class TooNew(IndexProblem):
    """The server speaks a newer api than this app knows."""


@dataclass(frozen=True)
class MapInfo:
    id: str
    name: str
    kind: str
    tiles: str
    ext: str
    content_type: str
    minzoom: int | None
    maxzoom: int | None
    tile_size: int
    build: str | None
    ready: bool
    why: str | None
    credit: str
    link: str
    licence: str

    def answer(self) -> dict:
        return {"id": self.id, "name": self.name, "kind": self.kind, "tiles": self.tiles,
                "minzoom": self.minzoom, "maxzoom": self.maxzoom, "ready": self.ready, "why": self.why,
                "build": self.build, "credit": self.credit, "link": self.link, "licence": self.licence}


@dataclass(frozen=True)
class Index:
    maps: dict[str, MapInfo]
    per_second: float = PER_SECOND
    burst: float = BURST
    at_once: int = AT_ONCE
    daily_bytes: int | None = None
    used_today: int | None = None


def plain(text: object, most: int = 200) -> str:
    """A server's words, safe to show: plain characters only, at most `most` of them."""
    if not isinstance(text, str):
        return ""
    return " ".join(_PLAIN.sub(" ", text).split())[:most]


def _link(text: object) -> str:
    if not isinstance(text, str) or len(text) > 300:
        return ""
    parts = urlsplit(text)
    return text if parts.scheme == "https" and parts.hostname and not parts.username else ""


def _whole(value: object, low: int, high: int) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and low <= value <= high else None


def read_index(body: bytes) -> Index:
    """index.json as the contract says (docs/SERVER.md). Raises IndexProblem (TooNew for a newer api).
    A map this app does not know is left out; a known map that does not match is refused whole."""
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise IndexProblem("not JSON") from None
    if not isinstance(data, dict):
        raise IndexProblem("not an object")
    api = data.get("api")
    if not isinstance(api, int) or isinstance(api, bool) or api < 1:
        raise IndexProblem("no api number")
    if api > API:
        raise TooNew(f"api {api}")
    entries = data.get("maps")
    if not isinstance(entries, list) or len(entries) > 16:
        raise IndexProblem("no map list")
    maps: dict[str, MapInfo] = {}
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("id") not in MAPS or entry["id"] in maps:
            continue
        known = MAPS[entry["id"]]
        expected_path = f"/maps/v1/{entry['id']}/{{z}}/{{x}}/{{y}}.{known['ext']}"
        if entry.get("kind") != known["kind"] or entry.get("tiles") != known["tiles"] \
                or entry.get("path") != expected_path:
            raise IndexProblem(f"{entry['id']} is not the map this app knows")
        ready = entry.get("ready") is True
        why = entry.get("why")
        minzoom = _whole(entry.get("minzoom"), 0, known["most_zoom"])
        maxzoom = _whole(entry.get("maxzoom"), 0, known["most_zoom"])
        build = entry.get("build") if isinstance(entry.get("build"), str) and _BUILD.fullmatch(entry["build"]) \
            else None
        tile_size = entry.get("tile_size") if entry.get("tile_size") in (256, 512) else 512
        if ready and (minzoom is None or maxzoom is None or minzoom > maxzoom or build is None or why is not None):
            raise IndexProblem(f"{entry['id']} is said to be ready without its zooms or build")
        if not ready:
            why = why if why in WHY else "missing"
        maps[entry["id"]] = MapInfo(
            id=entry["id"], name=known["name"], kind=known["kind"], tiles=known["tiles"], ext=known["ext"],
            content_type=known["type"], minzoom=minzoom if ready else None, maxzoom=maxzoom,
            tile_size=tile_size, build=build, ready=ready, why=None if ready else why,
            credit=plain(entry.get("credit")), link=_link(entry.get("link")), licence=plain(entry.get("licence")))
    limits = data.get("limits") if isinstance(data.get("limits"), dict) else {}
    per_second = _whole(limits.get("per_second"), 1, 10_000)
    burst = _whole(limits.get("burst"), 1, 100_000)
    at_once = _whole(limits.get("at_once"), 1, 64)
    return Index(maps=maps,
                 per_second=min(PER_SECOND, per_second) if per_second else PER_SECOND,
                 burst=min(BURST, burst) if burst else BURST,
                 at_once=min(AT_ONCE, at_once) if at_once else AT_ONCE,
                 daily_bytes=_whole(limits.get("daily_bytes"), 0, 1 << 50),
                 used_today=_whole(limits.get("used_today"), 0, 1 << 50))


def retry_after(value: object, least: float, most: float) -> float:
    """Seconds from a Retry-After header (seconds only), kept between least and most."""
    try:
        seconds = float(str(value).strip())
    except (TypeError, ValueError):
        seconds = least
    if seconds != seconds:              # NaN
        seconds = least
    return min(most, max(least, seconds))


# ------------------------------------------------------------ the link

# Tests only: when set, a request to any host outside it is refused before it is made
# (tests/engine/conftest.py sets {"127.0.0.1"}: no test ever reaches a real server).
ONLY_HOSTS: frozenset[str] | None = None


class LinkDown(Exception):
    """No request now: no pass, the switch off, refused, unreachable, paused or limited (the page gets 503)."""

    def __init__(self, retry: float = 30.0):
        super().__init__("not now")
        self.retry = retry


@dataclass
class Answer:
    status: int
    headers: dict[str, str]
    body: bytes


@dataclass
class _Pace:
    tokens: float = BURST
    filled_at: float = 0.0


def url_allowed(url: str) -> bool:
    """https to a name, or plain http to the tests' stand-in on 127.0.0.1; never a user name in it."""
    parts = urlsplit(url)
    if not parts.hostname or parts.username or parts.password:
        return False
    if ONLY_HOSTS is not None and parts.hostname not in ONLY_HOSTS:
        return False
    return parts.scheme == "https" or (parts.scheme == "http" and parts.hostname == "127.0.0.1")


class ServerLink:
    """The state of the link to the user's server, and the one way to ask it.

    configure(pass, on) sets it up (the pass from keys.json, the switch
    map_server_on). on_change() is called whenever state, said or the index
    changed (the engine sends "packs" and the status again); on_builds(ids)
    when a map's build changed (its cached tiles go)."""

    def __init__(self, enabled: bool = True, monotonic=time.monotonic, sleep=asyncio.sleep, fetch=None):
        self.enabled = enabled                  # False with --source none: nothing is ever asked
        self._monotonic = monotonic
        self._sleep = sleep
        self._fetch = fetch                     # --source fake: the made-up server instead of the network
        self.base_override: str | None = None   # tests only: a stand-in on http://127.0.0.1:<port>
        self.good_gap = GOOD_GAP                # --source fake: shorter, so the window's tests need not wait
        self.address: str | None = None
        self._key: str | None = None
        self.on = True
        self.state = OFF
        self.index: Index | None = None
        self.checked_at: float | None = None    # time.time() of the last good index
        self.tiles_fetched = 0
        # The last paths asked (the tests): a short list, never logged, never saved.
        self.requests: collections.deque[str] = collections.deque(maxlen=200)
        self.generation = 0                     # one more for every new pass: a tile asked under an old one is not kept
        self.on_change = None
        self.on_builds = None
        self._task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._session: aiohttp.ClientSession | None = None
        self._next_check = 0.0
        self._failures = 0                       # failed checks in a row
        self._good_at: float | None = None       # first good check after a failure
        self._was_down = False
        self._failed_tiles: list[float] = []
        self._paused_until = 0.0
        self._pauses = 0
        self._limited_until = 0.0
        self._limited_why = ""
        self._pace = _Pace(filled_at=monotonic())
        self._pacing = asyncio.Lock()
        self._at_once_n = AT_ONCE               # the server may lower it (index.json "limits")
        self._in_flight = 0
        self._slot_waiters: list[asyncio.Future] = []
        self._checking = asyncio.Lock()
        self._rechecked_at: float | None = None
        self._running = False
        self._closing: set[asyncio.Task] = set()

    # ------------------------------------------------------------ outside

    @property
    def wanted(self) -> bool:
        """A pass is set, the switch is on, and this run may ask (not --source none)."""
        return self.enabled and self.on and self._key is not None

    @property
    def said(self) -> str:
        if self.state == LIMITED and self._limited_why == "monthly":
            return ("Your server's map allowance for this month is used up: the maps on this PC are used until "
                    "the 1st.")
        if self.state == LIMITED:
            return ("Your server's daily map allowance is used up: the maps on this PC are used until "
                    "tomorrow.")
        if self.state == UNREACHABLE and self._good_at is not None:
            return "Your server answers again: its maps come back in a moment."
        return SAID[self.state]

    def paused_for(self) -> float:
        return max(0.0, self._paused_until - self._monotonic())

    def configure(self, map_pass: str | None, on: bool) -> bool:
        """The pass (or None) and the switch. Answers whether anything changed."""
        address = key = None
        if map_pass is not None:
            try:
                address, key = parse_pass(map_pass)
            except PassProblem:
                log.warning("keys.json: %s does not hold a map pass the app can read; the server is not used",
                            KEY_NAME)
        changed = (address, key, on) != (self.address, self._key, self.on)
        if not changed:
            return False
        moved = (address, key) != (self.address, self._key)
        self.address, self._key, self.on = address, key, on
        if moved:
            # Another server or key: nothing known of the old one is kept, and the session (its
            # connections to the old host) goes, so the new key can never travel to the old host.
            self.index = None
            self.checked_at = None
            self.generation += 1
            self._rechecked_at = None
            self._limited_until = self._paused_until = 0.0
            self._reset_failures()
            session, self._session = self._session, None
            if session is not None:
                self._close_later(session)
        self.state = CHECKING if self.wanted else OFF
        self._next_check = 0.0
        self._wake.set()
        self._changed()
        return True

    def _close_later(self, session: aiohttp.ClientSession) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:                    # no loop (a test outside one): nothing was opened on it
            return
        task = loop.create_task(session.close())
        self._closing.add(task)
        task.add_done_callback(self._closing.discard)

    async def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.get_running_loop().create_task(self._loop())

    async def stop(self) -> None:
        self._running = False
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()
        await asyncio.gather(*self._closing, return_exceptions=True)

    def map(self, map_id: str) -> MapInfo | None:
        """The map as the server last said, while it may be drawn from the server; else None."""
        if self.state != ONLINE or not self.wanted or self.index is None:
            return None
        info = self.index.maps.get(map_id)
        return info if info is not None and info.ready else None

    def check_soon(self) -> None:
        """The next check now, not at its time (--source fake's switches)."""
        self._next_check = 0.0
        self._wake.set()

    async def check_now(self) -> None:
        """Reads index.json again at once: one at a time."""
        if self._checking.locked():
            async with self._checking:
                return
        await self._check()

    async def recheck(self) -> None:
        """A tile said the build changed, or a 403 came: index.json again, at most once in RECHECK_LEAST.
        Within that time the next check moves to its end instead (a server whose tiles and index.json
        disagree is never asked once per tile)."""
        now = self._monotonic()
        if self._rechecked_at is not None and now - self._rechecked_at < RECHECK_LEAST:
            self._next_check = min(self._next_check, self._rechecked_at + RECHECK_LEAST)
            self._wake.set()
            return
        self._rechecked_at = now
        await self.check_now()

    def start_over(self) -> None:
        """The same pass, just accepted again by the key test (the owner let it in again, the server was
        updated): a refused, too-new, unreachable or limited link checks again at once."""
        if not self.wanted:
            return
        self._reset_failures()
        self._limited_until = self._paused_until = 0.0
        self._rechecked_at = None
        if self.state != ONLINE:
            self.state = CHECKING
            self._changed()
        self._next_check = 0.0
        self._wake.set()

    # ------------------------------------------------------------ what tiles tell

    def tile_failed(self) -> None:
        """A tile failed for the network's sake (time-out, 5xx, refused connection, a broken answer)."""
        now = self._monotonic()
        self._failed_tiles = [at for at in self._failed_tiles if now - at < FAILED_WINDOW] + [now]
        if len(self._failed_tiles) >= FAILED_TILES and self.state == ONLINE:
            log.warning("your server: %d tiles failed within %d s; taken as not reachable",
                        len(self._failed_tiles), FAILED_WINDOW)
            self._down()

    def tile_ok(self) -> None:
        self.tiles_fetched += 1

    def refused(self) -> None:
        if self.state != REFUSED:
            log.warning("your server refused this PC's key")
            self.state = REFUSED
            self._changed()

    def slow_down(self, why: str, asked: float) -> None:
        """A 429: "rate" pauses every request; "daily" and "monthly" stop the server maps until it renews."""
        if why in ("daily", "monthly"):
            self._limited_why = why
            self._limited_until = self._monotonic() + retry_after(asked, LIMITED_LEAST, LIMITED_MOST)
            self._next_check = self._limited_until
            if self.state != LIMITED:
                log.warning("your server: the %s map allowance is used up", why)
                self.state = LIMITED
                self._changed()
            self._wake.set()
            return
        now = self._monotonic()
        if now < self._paused_until:            # answers of requests already on their way: the same pause
            self._paused_until = max(self._paused_until, now + retry_after(asked, FIRST_PAUSE, MOST_PAUSE))
            return
        self._pauses += 1
        pause = max(retry_after(asked, FIRST_PAUSE, MOST_PAUSE),
                    min(FIRST_PAUSE * 2 ** (self._pauses - 1), MOST_PAUSE))
        self._paused_until = now + pause
        if pause >= 5:
            log.warning("your server asked to slow down; no tiles for %d s", pause)

    # ------------------------------------------------------------ inside

    def _changed(self) -> None:
        if self.on_change is None:
            return
        try:
            self.on_change()
        except Exception:
            log.exception("the server link's on_change failed")

    def _reset_failures(self) -> None:
        self._failures = 0
        self._good_at = None
        self._was_down = False
        self._failed_tiles = []
        self._pauses = 0

    def _down(self) -> None:
        self._failures = max(1, self._failures)
        self._good_at = None
        self._was_down = True
        self._next_check = self._monotonic() + RETRIES[0]
        if self.state != UNREACHABLE:
            self.state = UNREACHABLE
            self._changed()
        self._wake.set()

    async def _loop(self) -> None:
        try:
            while self._running:
                self._wake.clear()
                if self.wanted and self.state not in (REFUSED, OLD) and self._monotonic() >= self._next_check:
                    try:
                        await self.check_now()
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        log.exception("the check of your server failed")
                        self._next_check = self._monotonic() + CHECK_EVERY
                wait = max(0.5, self._next_check - self._monotonic()) if self.wanted else 3600.0
                try:
                    async with asyncio.timeout(wait):
                        await self._wake.wait()
                except TimeoutError:
                    pass
        except asyncio.CancelledError:
            pass

    async def _check(self) -> None:
        async with self._checking:
            if not self.wanted or self.state in (REFUSED, OLD):
                return
            if self.state == LIMITED and self._monotonic() < self._limited_until:
                self._next_check = self._limited_until
                return
            key = self._key
            try:
                answer = await self._ask(INDEX_PATH, "application/json", INDEX_MOST, paced=False)
            except LinkDown:
                self._next_check = self._monotonic() + max(1.0, self.paused_for())
                return
            if key != self._key:                # the pass changed meanwhile: this answer says nothing
                return
            if answer is None or answer.status >= 500 or answer.status in (301, 302, 303, 307, 308):
                self._check_failed()
                return
            if answer.status == 401:
                self.refused()
                return
            if answer.status == 429:
                why = _why_of(answer.body)
                self.slow_down(why, answer.headers.get("Retry-After"))
                if why not in ("daily", "monthly"):
                    self._next_check = self._monotonic() + max(GOOD_GAP, self.paused_for())
                return
            if answer.status != 200:
                self._check_failed()
                return
            try:
                index = read_index(answer.body)
            except TooNew:
                log.warning("your server speaks a newer api than this app knows; its maps are not used")
                self.state = OLD
                self._changed()
                return
            except IndexProblem as problem:
                log.warning("your server's index could not be read: %s", problem)
                self._check_failed()
                return
            self._good(index)

    def _check_failed(self) -> None:
        self._failures += 1
        self._good_at = None
        self._was_down = True
        self._next_check = self._monotonic() + RETRIES[min(self._failures, len(RETRIES)) - 1]
        if self.state != UNREACHABLE:
            log.warning("your server is not reachable; the maps on this PC are used")
            self.state = UNREACHABLE
            self._changed()

    def _good(self, index: Index) -> None:
        now = self._monotonic()
        old = self.index
        self._set_limits(index)
        self.index = index
        self.checked_at = time.time()
        self._limited_until = 0.0
        if self._was_down:
            if self._good_at is None or now - self._good_at < self.good_gap:
                # The first good check after a failure (or one too soon after it): one more is needed.
                if self._good_at is None:
                    self._good_at = now
                self._next_check = self._good_at + self.good_gap
                self.state = UNREACHABLE
                self._changed()                 # the words now say "answers again"
                return
            log.info("your server answers again; its maps are used")
        self._reset_failures()
        self._next_check = now + CHECK_EVERY
        builds = _changed_builds(old, index)
        was = self.state
        self.state = ONLINE
        if builds and self.on_builds is not None:
            try:
                self.on_builds(builds)
            except Exception:
                log.exception("the server link's on_builds failed")
        if was != ONLINE or builds or old is None or _maps_differ(old, index):
            self._changed()

    def _set_limits(self, index: Index) -> None:
        self._per_second, self._burst = index.per_second, index.burst
        self._at_once_n = index.at_once         # requests already on their way keep their slot: never more after

    @contextlib.asynccontextmanager
    async def _slot(self):
        """One of the at most `at_once` requests on their way (the server's figure, never above AT_ONCE)."""
        while self._in_flight >= self._at_once_n:
            waiter = asyncio.get_running_loop().create_future()
            self._slot_waiters.append(waiter)
            try:
                await waiter
            finally:
                if waiter in self._slot_waiters:
                    self._slot_waiters.remove(waiter)
        self._in_flight += 1
        try:
            yield
        finally:
            self._in_flight -= 1
            waiters, self._slot_waiters = self._slot_waiters, []
            for waiter in waiters:              # each looks again (a lowered figure may still hold it back)
                if not waiter.done():
                    waiter.set_result(None)

    def _base(self) -> str | None:
        if self.base_override is not None:
            return self.base_override.rstrip("/")
        return f"https://{self.address}" if self.address else None

    def _session_now(self) -> aiohttp.ClientSession:
        if self._session is None:
            self._session = aiohttp.ClientSession(
                cookie_jar=aiohttp.DummyCookieJar(),
                connector=aiohttp.TCPConnector(limit_per_host=AT_ONCE),
                headers={"User-Agent": PLAIN_USER_AGENT})
        return self._session

    async def _token(self) -> None:
        """Waits for the pace to allow one more request. Raises LinkDown when it would take too long."""
        started = self._monotonic()
        async with self._pacing:
            while True:
                now = self._monotonic()
                if now < self._paused_until:
                    raise LinkDown(self._paused_until - now)
                rate = getattr(self, "_per_second", PER_SECOND)
                burst = getattr(self, "_burst", BURST)
                self._pace.tokens = min(burst, self._pace.tokens + (now - self._pace.filled_at) * rate)
                self._pace.filled_at = now
                if self._pace.tokens >= 1.0:
                    self._pace.tokens -= 1.0
                    return
                wait = (1.0 - self._pace.tokens) / rate
                if now + wait - started > WAIT_MOST:
                    raise LinkDown(1.0)
                await self._sleep(wait)

    async def get_tile(self, path: str, accept: str) -> Answer | None:
        """One tile. None: the network failed (time-out, refused connection, a broken answer). Raises LinkDown."""
        if not self.wanted or self.state != ONLINE:
            raise LinkDown()
        return await self._ask(path, accept, TILE_MOST, paced=True)

    async def _ask(self, path: str, accept: str, most: int, paced: bool) -> Answer | None:
        """The one request helper. None when the network failed. Raises LinkDown."""
        key, base = self._key, self._base()
        if key is None or base is None or not self.enabled:
            raise LinkDown()
        if self._monotonic() < self._paused_until:
            raise LinkDown(self.paused_for())
        if paced:
            await self._token()
        async with self._slot():
            if self._monotonic() < self._paused_until:
                raise LinkDown(self.paused_for())
            self.requests.append(path)
            headers = {"Authorization": f"Bearer {key}", "Accept": accept}
            if self._fetch is not None:
                try:
                    status, answer_headers, body = await self._fetch(path, headers)
                except (OSError, asyncio.TimeoutError):
                    return None
                return Answer(status, dict(answer_headers), body) if len(body) <= most else None
            url = base + path
            if not url_allowed(url):
                log.warning("a request to your server was refused before it was made (not https)")
                return None
            try:
                async with self._session_now().get(url, headers=headers, allow_redirects=False,
                                                   timeout=aiohttp.ClientTimeout(total=REQUEST_SECONDS),
                                                   auto_decompress=False) as answer:
                    kept = {name: answer.headers.get(name, "") for name in
                            ("Content-Type", "Content-Encoding", "Retry-After", "ETag", "X-Map-Build")}
                    body = await _body(answer, most)
                    if body is None:
                        return None
                    return Answer(answer.status, kept, body)
            except (asyncio.TimeoutError, aiohttp.ClientError, OSError) as error:
                # The type only: aiohttp's words can carry the request's address.
                log.info("your server could not be asked (%s)", type(error).__name__)
                return None


async def _body(answer, most: int) -> bytes | None:
    parts, size = [], 0
    async for chunk in answer.content.iter_chunked(64 * 1024):
        size += len(chunk)
        if size > most:
            return None
        parts.append(chunk)
    return b"".join(parts)


def _why_of(body: bytes) -> str:
    try:
        why = json.loads(body.decode("utf-8")).get("why")
    except (UnicodeDecodeError, ValueError, AttributeError):
        return "rate"
    return why if why in ("rate", "daily", "monthly") else "rate"


def _changed_builds(old: Index | None, new: Index) -> list[str]:
    if old is None:
        return []
    return [map_id for map_id, info in new.maps.items()
            if map_id in old.maps and old.maps[map_id].build is not None and info.build is not None
            and old.maps[map_id].build != info.build]


def _maps_differ(old: Index, new: Index) -> bool:
    return {key: value.answer() for key, value in old.maps.items()} != \
        {key: value.answer() for key, value in new.maps.items()}
