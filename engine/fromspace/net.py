"""The one network door of the From satellites layers (docs/ARCHITECTURE.md,
"From satellites", "Where it comes from").

Only https, only to the five hosts below, with the app's own plain name
(User-Agent "MAATS/<version> (desktop tracker)"), no cookies. A redirect is
followed by hand, at most three times, and only to one of the same hosts.
Satellite tiles go through a pace of their own (TILES_PER_MINUTE, a burst of
TILE_BURST, TILES_AT_ONCE at a time); a 429 or 503 pauses every tile request
for as long as asked (at least a minute), a 401 or 403 (the host refuses) for
REFUSED_PAUSE.

    net = SpaceNet()
    answer = await net.get_text(url, etag, modified, most)   # Answer; 304 -> changed False
    async with net.get_lines(url, etag, modified, most) as answer:   # a long text file, line by line
        async for line in answer.lines: ...
    tile = await net.get_tile(url)                           # TileAnswer "ok" / "none" / "notyet"; SpaceBusy
    body = await net.get_file(url, most)                     # one file, whole, in memory (never on disk)
    await net.close()
"""

import asyncio
import collections
import contextlib
import logging
import time
from dataclasses import dataclass, field
from urllib.parse import urljoin, urlsplit

import aiohttp
from aiohttp.http_exceptions import HttpProcessingError

from .. import PLAIN_USER_AGENT
from ..cameras.base import Busy, SourceError, _retry_after

log = logging.getLogger(__name__)

HOSTS = frozenset({"gibs.earthdata.nasa.gov", "firms.modaps.eosdis.nasa.gov", "aviationweather.gov",
                   "services.swpc.noaa.gov", "noaa-gmgsi-pds.s3.amazonaws.com"})
REQUEST_SECONDS = 30.0
LONG_FILE_SECONDS = 15 * 60.0         # a long file (get_lines): stops only when the data stops coming
REQUESTS_KEPT = 500                   # the last addresses asked, kept for the tests
TILE_SECONDS = 20.0
REDIRECTS_MOST = 3
TILE_MOST = 2 * 1024 * 1024
TILES_PER_MINUTE = 240
TILE_BURST = 60
TILES_AT_ONCE = 6
WAIT_MOST = 20.0                      # a tile that cannot be asked for within this long: busy
FIRST_PAUSE = 60.0
REFUSED_PAUSE = 10 * 60.0
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
# GIBS answers a place outside a satellite's disk with a stand-in picture carrying this ETag (and no
# Layer-Time-Actual).
PLACEHOLDER_ETAG = "1000000000000"

NO_ANSWER = "The service did not answer."
BUSY_WORDS = "The service is busy."


class SpaceBusy(Exception):
    """A tile cannot be asked for now (the host asked to slow down, or the pace is full): 503."""


class TooBig(SourceError):
    """An answer longer than it may be."""


class Refused(SourceError):
    """The host refused (401 or 403)."""


@dataclass
class Answer:
    changed: bool                      # False: 304, the copy held is still right
    body: bytes = b""
    etag: str | None = None
    modified: str | None = None
    status: int = 200


@dataclass
class LinesAnswer:
    changed: bool
    etag: str | None = None
    modified: str | None = None
    lines: object = None               # an async iterator of str (None when not changed)


@dataclass
class TileAnswer:
    kind: str                          # "ok" (a real picture), "none" (the host has none there), "notyet"
    body: bytes = field(default=b"", repr=False)
    status: int = 0                    # the HTTP status (0: no answer at all)


def allowed(url: str, hosts) -> bool:
    """https on one of `hosts` (plain http only for a test's stand-in on 127.0.0.1), no user or password."""
    parts = urlsplit(url)
    if parts.hostname not in hosts or parts.username or parts.password:
        return False
    return parts.scheme == "https" or (parts.scheme == "http" and parts.hostname == "127.0.0.1")


def _exception_report(body: bytes) -> bool:
    head = body[:2048].lstrip()
    return head.startswith(b"<") and b"ExceptionReport" in head


def _out_of_range(body: bytes) -> bool:
    return _exception_report(body) and b"TileOutOfRange" in body[:4096]


_told: set[str] = set()


def _tell_once(what: str, words: str) -> None:
    if what not in _told:
        _told.add(what)
        log.info("from satellites: %s", words)


def classify_tile(status: int, headers, body: bytes) -> TileAnswer:
    """What a tile answer is: a real picture ("ok"), no picture there at all ("none": 400, an OGC
    ExceptionReport saying TileOutOfRange, or GIBS's stand-in picture for a place outside the satellite's
    disk; drawn as nothing and kept for that time), or not now ("notyet": 404, which GIBS answers for a time
    it lists before all of its tiles are made, any other ExceptionReport, and any other answer; never kept,
    asked again next time). 429, 503, 401 and 403 are handled before this."""
    if status == 400 or _out_of_range(body):
        return TileAnswer("none", status=status)
    if status != 200 or _exception_report(body):
        return TileAnswer("notyet", status=status)
    kind = (headers.get("Content-Type") or "").split(";")[0].strip().lower()
    if kind != "image/png" or not body.startswith(PNG_MAGIC):
        return TileAnswer("notyet", status=status)
    etag = (headers.get("ETag") or "").strip().strip('"').removeprefix("W/").strip('"')
    if etag == PLACEHOLDER_ETAG:
        return TileAnswer("none", status=status)
    if not headers.get("Layer-Time-Actual"):
        # Seen so far only on stand-in pictures; if real pictures came without it, nothing would ever be
        # kept: said once in the log so a live trial shows it.
        _tell_once("no-time", "a tile came without Layer-Time-Actual (not kept)")
        return TileAnswer("notyet", status=status)
    return TileAnswer("ok", body, status)


class SpaceNet:
    def __init__(self, hosts=HOSTS, user_agent: str = PLAIN_USER_AGENT, monotonic=time.monotonic,
                 sleep=asyncio.sleep):
        self.hosts = frozenset(hosts)
        self.user_agent = user_agent
        self._monotonic = monotonic
        self._sleep = sleep
        self._session: aiohttp.ClientSession | None = None
        self.requests = collections.deque(maxlen=REQUESTS_KEPT)   # the last addresses asked (the tests)
        # The tiles' pace: a bucket of TILE_BURST, refilled at TILES_PER_MINUTE.
        self._tokens = float(TILE_BURST)
        self._filled_at = monotonic()
        self._pacing = asyncio.Lock()
        self._at_once = asyncio.Semaphore(TILES_AT_ONCE)
        self.paused_until = 0.0                     # monotonic: no tile is asked for before this

    # ------------------------------------------------------------- outside

    async def get_text(self, url: str, etag: str | None = None, modified: str | None = None,
                       most: int = 4 * 1024 * 1024, accept: str = "*/*") -> Answer:
        """One answer, whole. 304: Answer(changed=False). Raises Busy (429, 503) or SourceError."""
        try:
            async with self._open(url, self._conditional(etag, modified, accept),
                                  aiohttp.ClientTimeout(total=REQUEST_SECONDS)) as answer:
                if answer.status == 304:
                    return Answer(False, etag=etag, modified=modified, status=304)
                if answer.status in (429, 503):
                    raise Busy(_retry_after(answer.headers.get("Retry-After")))
                if answer.status == 204:
                    return Answer(True, b"", answer.headers.get("ETag"), answer.headers.get("Last-Modified"), 204)
                if answer.status in (401, 403):
                    raise Refused(NO_ANSWER)
                if answer.status != 200:
                    raise SourceError(NO_ANSWER)
                body = await self._body(answer, most)
                return Answer(True, body, answer.headers.get("ETag"), answer.headers.get("Last-Modified"))
        except asyncio.TimeoutError:
            raise SourceError(NO_ANSWER) from None
        except aiohttp.ClientError:
            raise SourceError(NO_ANSWER) from None

    async def get_file(self, url: str, most: int) -> bytes:
        """One file, whole, kept in memory only (never written to disk). It fails only when no data comes for
        REQUEST_SECONDS (LONG_FILE_SECONDS at most in all). Raises TooBig past `most`, Busy (429, 503),
        Refused (401, 403) or SourceError."""
        timeout = aiohttp.ClientTimeout(total=LONG_FILE_SECONDS, sock_connect=REQUEST_SECONDS,
                                        sock_read=REQUEST_SECONDS)
        try:
            async with self._open(url, {"Accept": "*/*"}, timeout) as answer:
                if answer.status in (429, 503):
                    raise Busy(_retry_after(answer.headers.get("Retry-After")))
                if answer.status in (401, 403):
                    raise Refused(NO_ANSWER)
                if answer.status != 200:
                    raise SourceError(NO_ANSWER)
                if answer.content_length is not None and answer.content_length > most:
                    raise TooBig("too large")
                return await self._body(answer, most)
        except asyncio.TimeoutError:
            raise SourceError(NO_ANSWER) from None
        except (aiohttp.ClientError, HttpProcessingError):
            raise SourceError(NO_ANSWER) from None

    @contextlib.asynccontextmanager
    async def get_lines(self, url: str, etag: str | None = None, modified: str | None = None,
                        most: int = 40 * 1024 * 1024):
        """A long text file read line by line as it comes (never whole in memory): `answer.lines` is an
        async iterator of str; past `most` bytes it raises TooBig. 304: changed False, no lines."""
        try:
            # A big file on a slow line may take minutes: it fails only when no data comes for
            # REQUEST_SECONDS (LONG_FILE_SECONDS at most in all).
            timeout = aiohttp.ClientTimeout(total=LONG_FILE_SECONDS, sock_connect=REQUEST_SECONDS,
                                            sock_read=REQUEST_SECONDS)
            async with self._open(url, self._conditional(etag, modified, "text/csv,text/plain,*/*"),
                                  timeout) as answer:
                if answer.status == 304:
                    yield LinesAnswer(False, etag, modified)
                    return
                if answer.status in (429, 503):
                    raise Busy(_retry_after(answer.headers.get("Retry-After")))
                if answer.status != 200:
                    raise SourceError(NO_ANSWER)

                async def lines():
                    size = 0
                    while True:
                        line = await answer.content.readline()
                        if not line:
                            return
                        size += len(line)
                        if size > most:
                            raise TooBig("too large")
                        yield line.decode("utf-8", "replace").rstrip("\r\n")

                yield LinesAnswer(True, answer.headers.get("ETag"), answer.headers.get("Last-Modified"), lines())
        except asyncio.TimeoutError:
            raise SourceError(NO_ANSWER) from None
        except (aiohttp.ClientError, HttpProcessingError):
            # HttpProcessingError: a line longer than the reader takes (LineTooLong), say an HTML page.
            raise SourceError(NO_ANSWER) from None

    async def get_tile(self, url: str) -> TileAnswer:
        """One satellite tile, through the pace. Raises SpaceBusy (429/503, a pause, a full pace)."""
        if not allowed(url, self.hosts):
            return TileAnswer("none")
        await self._token()
        async with self._at_once:
            if self._monotonic() < self.paused_until:
                raise SpaceBusy()
            try:
                async with self._open(url, {"Accept": "image/png"},
                                      aiohttp.ClientTimeout(total=TILE_SECONDS)) as answer:
                    if answer.status in (429, 503):
                        self._pause(_retry_after(answer.headers.get("Retry-After")))
                        raise SpaceBusy()
                    if answer.status in (401, 403):
                        self._pause(REFUSED_PAUSE, "refused a tile")
                        raise SpaceBusy()
                    try:
                        body = await self._body(answer, TILE_MOST)
                    except TooBig:
                        return TileAnswer("notyet")
                    return classify_tile(answer.status, answer.headers, body)
            except SourceError:
                return TileAnswer("notyet")
            except (asyncio.TimeoutError, aiohttp.ClientError) as error:
                log.info("from satellites: a tile could not be fetched (%s)", type(error).__name__)
                return TileAnswer("notyet")

    async def close(self) -> None:
        session, self._session = self._session, None
        if session is not None:
            await session.close()

    # -------------------------------------------------------------- inside

    def _conditional(self, etag: str | None, modified: str | None, accept: str) -> dict:
        headers = {"Accept": accept}
        if etag:
            headers["If-None-Match"] = etag
        if modified:
            headers["If-Modified-Since"] = modified
        return headers

    def _session_now(self) -> aiohttp.ClientSession:
        if self._session is None:
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        return self._session

    @contextlib.asynccontextmanager
    async def _open(self, url: str, headers: dict, timeout: aiohttp.ClientTimeout):
        """The answer to a GET, redirects followed by hand (each one checked). Raises SourceError."""
        headers = {"User-Agent": self.user_agent, **headers}
        for _ in range(REDIRECTS_MOST + 1):
            if not allowed(url, self.hosts):
                raise SourceError("an address outside the allowed list")
            self.requests.append(url)
            answer = await self._session_now().get(url, headers=headers, allow_redirects=False,
                                                    timeout=timeout)
            if answer.status in (301, 302, 303, 307, 308) and answer.headers.get("Location"):
                url = urljoin(url, answer.headers["Location"])
                answer.release()
                continue
            try:
                yield answer
            finally:
                answer.release()
            return
        raise SourceError("too many redirects")

    @staticmethod
    async def _body(answer, most: int) -> bytes:
        parts, size = [], 0
        async for chunk in answer.content.iter_chunked(64 * 1024):
            size += len(chunk)
            if size > most:
                raise TooBig("too large")
            parts.append(chunk)
        return b"".join(parts)

    async def _token(self) -> None:
        started = self._monotonic()
        async with self._pacing:
            while True:
                now = self._monotonic()
                if now < self.paused_until:
                    raise SpaceBusy()
                rate = TILES_PER_MINUTE / 60.0
                self._tokens = min(float(TILE_BURST), self._tokens + (now - self._filled_at) * rate)
                self._filled_at = now
                if self._tokens >= 1.0:
                    self._tokens -= 1.0
                    return
                wait = (1.0 - self._tokens) / rate
                if now + wait - started > WAIT_MOST:
                    raise SpaceBusy()
                await self._sleep(wait)

    def _pause(self, asked: float, why: str = "asked to slow down") -> None:
        now = self._monotonic()
        self.paused_until = max(self.paused_until, now + max(asked, FIRST_PAUSE))
        log.warning("from satellites: a tile host %s; no tiles for %d s", why, self.paused_until - now)

    def paused(self) -> bool:
        return self._monotonic() < self.paused_until
