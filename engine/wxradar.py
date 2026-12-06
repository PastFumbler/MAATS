"""The rain radar: RainViewer's pictures of the rain and snow weather radars
saw in the last minutes, drawn by the map under its place names in place of
the rain forecast (docs/ARCHITECTURE.md, "Weather maps", "Radar").

    radar = make_radar(choice)
    radar.on_change = callback           # called whenever answer() or status() would change
    await radar.switch(True)
    radar.answer()                       # the RADAR shape inside GET /api/wx and the "wxmaps" message
    radar.status()                       # one entry for the `sources` list (kind "weather")
    await radar.tile(frame, z, x, y)     # PNG bytes, or None; raises RadarBusy (the page gets 503)
    await radar.stop()

Where it comes from: RainViewer's public weather maps index, no key, for
personal and small-scale use, credited "Weather data by RainViewer" with a
link to rainviewer.com (mandatory):

    https://api.rainviewer.com/public/weather-maps.json
    {"host": "https://tilecache.rainviewer.com", "radar": {"past": [{"time": ..., "path": "/v2/radar/..."}]}}
    <host><path>/256/<z>/<x>/<y>/2/1_1.png      one picture (colours 2, smoothed, snow in its own colours)

What it does:

  * Nothing is contacted while the radar is off. While it is on, the index
    is read at once and every 10 minutes; a failure is tried again after 1,
    2, 4 ... 30 minutes, keeping the frame already known.
  * Pictures are fetched by the engine, only when the page asks for one, and
    only from RainViewer's own picture host, over https, never following a
    redirect, for a frame of its own index, zoom 7 at most (the map enlarges
    zoom-7 pictures beyond).
  * At most TILES_PER_MINUTE pictures a minute (a burst of TILES_BURST),
    far under RainViewer's 500; four at a time. A 429 or 503 stops every
    picture request for as long as asked (at least a minute, doubling with
    each pause, at most 30 minutes; the answers of requests already on their
    way count as the same pause); meanwhile the page is answered 503 at once,
    and the card and the status entry say so until the pause is over.
  * The state and the detail are worked out from what is known (the frames,
    the last read, a failure and its retry, a pause), never kept from
    before: switched off and on again, the radar says at once what it shows.
  * Pictures are kept in memory only, at most CACHE_MOST bytes; never on disk.
"""

import asyncio
import json
import logging
import math
import re
import time
from urllib.parse import urlsplit

import aiohttp

from . import PLAIN_USER_AGENT
from .cameras.base import Busy, SourceError, _retry_after
from .wxtiles import TileCache, tile_png

log = logging.getLogger(__name__)

SOURCE_ID = "rainviewer"
LABEL = "RainViewer"
CREDIT = "Weather data by RainViewer"
LINK = "https://www.rainviewer.com/"
SLOW_DOWN = "RainViewer asked to slow down"
CREDIT_DETAIL = ("Weather data by RainViewer: rain and snow seen by weather radars over land in the last "
                 "minutes (RainViewer's free weather maps, for personal and small-scale use).")
INDEX = "https://api.rainviewer.com/public/weather-maps.json"
TILE_HOSTS = frozenset({"tilecache.rainviewer.com"})

MAX_ZOOM = 7                          # RainViewer draws nothing finer
TILE_SIZE = 256
COLOURS, OPTIONS = 2, "1_1"           # RainViewer's colour scheme 2; smoothed, snow in its own colours
REFRESH = 10 * 60.0                   # a new frame every 10 minutes
FIRST_RETRY = 60.0
MAX_RETRY = 30 * 60.0
REQUEST_SECONDS = 20.0
INDEX_MOST = 64 * 1024
TILE_MOST = 512 * 1024
FRAMES_MOST = 30
TILES_PER_MINUTE = 100                # RainViewer allows 500 a minute
TILES_BURST = 30
TILES_AT_ONCE = 4
WAIT_MOST = 20.0                      # a picture that cannot be asked for within this long: 503
CACHE_MOST = 16 * 1024 * 1024
FRAME_PATH = re.compile(r"/v2/radar/[A-Za-z0-9_-]{1,64}")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


class RadarBusy(Exception):
    """The picture cannot be asked for now (RainViewer asked to slow down, or the pace is full): 503."""


def tile_ok(z: int, x: int, y: int) -> bool:
    return 0 <= z <= MAX_ZOOM and 0 <= x < (1 << z) and 0 <= y < (1 << z)


def _allowed(url: str, hosts) -> bool:
    """https on one of `hosts` (plain http only for the tests' stand-in on 127.0.0.1)."""
    parts = urlsplit(url)
    if parts.hostname not in hosts or parts.username or parts.password:
        return False
    return parts.scheme == "https" or (parts.scheme == "http" and parts.hostname == "127.0.0.1")


def read_index(body: bytes, hosts) -> tuple[str, list[tuple[int, str]]]:
    """(picture host, [(time, path), ...] oldest first) from RainViewer's index. Raises SourceError."""
    try:
        made = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise SourceError("RainViewer's index could not be read") from None
    if not isinstance(made, dict):
        raise SourceError("RainViewer's index could not be read")
    host = made.get("host")
    parts = urlsplit(host) if isinstance(host, str) else None
    if parts is None or not _allowed(host, hosts) or parts.path not in ("", "/") or parts.query or parts.fragment:
        raise SourceError("RainViewer's index names another picture host")
    radar = made.get("radar")
    past = radar.get("past") if isinstance(radar, dict) else None
    if not isinstance(past, list):
        raise SourceError("RainViewer's index has no radar list")
    frames = {}
    for frame in past:
        if not isinstance(frame, dict):
            continue
        when, path = frame.get("time"), frame.get("path")
        if (isinstance(when, int) and not isinstance(when, bool) and 1_000_000_000 <= when < 10_000_000_000
                and isinstance(path, str) and FRAME_PATH.fullmatch(path)):
            frames[when] = path
    return host.rstrip("/"), sorted(frames.items())[-FRAMES_MOST:]


class WxRadar:
    id, label = SOURCE_ID, LABEL
    credit, link, credit_detail = CREDIT, LINK, CREDIT_DETAIL
    listed = True

    def __init__(self, clock=time.time, index: str = INDEX, hosts=TILE_HOSTS, monotonic=time.monotonic,
                 sleep=asyncio.sleep):
        self._clock = clock
        self._monotonic = monotonic
        self._sleep = sleep
        self._index_url = index
        self._index_host = urlsplit(index).hostname
        self._hosts = frozenset(hosts)
        self._on = False
        self._host: str | None = None
        self._frames: list[tuple[int, str]] = []
        self._read_at: float | None = None          # when the index was last read
        self._failures = 0
        self._retry_at = 0.0
        self._reason: str | None = None
        self._task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._session: aiohttp.ClientSession | None = None
        self._tiles = TileCache(CACHE_MOST)
        self._fetching: dict[tuple, asyncio.Future] = {}
        # The pace of picture requests (a bucket of TILES_BURST, refilled at TILES_PER_MINUTE).
        self.per_minute, self.burst = TILES_PER_MINUTE, TILES_BURST
        self._tokens = float(TILES_BURST)
        self._filled_at = monotonic()
        self._pacing = asyncio.Lock()
        self._at_once = asyncio.Semaphore(TILES_AT_ONCE)
        self._paused_until = 0.0                    # monotonic: no picture is asked for before this
        self._busy_times = 0
        self._fault = False                         # the loop stopped on an unexpected fault
        self.state, self.detail = "off", ""
        self.rev = 0
        self.requests: list[str] = []               # every address asked (the tests)
        self.on_change = None

    # --------------------------------------------------------------- outside

    @property
    def on(self) -> bool:
        return self._on

    async def switch(self, on: bool) -> None:
        if on == self._on:
            return
        self._on = on
        if on:
            self._fault = False
            self._settle()
            self._task = asyncio.create_task(self._loop())
        else:
            await self._halt()
        self._changed()

    async def stop(self) -> None:
        self._on = False
        await self._halt()

    def newest(self) -> tuple[int, str] | None:
        return self._frames[-1] if self._frames else None

    def answer(self) -> dict:
        newest = self.newest() if self._on else None
        made = {"on": self._on, "frame": None, "tiles": None, "maxzoom": MAX_ZOOM, "frames": 0,
                "loading": self._on and self._read_at is None and not self._failures,
                "fetched": None, "trouble": None, "retry_at": None, "credit": self.credit, "link": self.link}
        if not self._on:
            return made
        made.update(frames=len(self._frames), fetched=int(self._read_at) if self._read_at else None)
        if newest is not None:
            made.update(frame=newest[0], tiles=f"/wx/radar/{newest[0]}/{{z}}/{{x}}/{{y}}.png")
        if self._failures:
            made.update(trouble=self._reason, retry_at=int(self._retry_at))
        elif self._pause_left() > 0:
            made.update(trouble=SLOW_DOWN, retry_at=int(self._clock() + self._pause_left()))
        return made

    def status(self) -> dict:
        newest = self.newest()
        return {
            "id": self.id, "label": self.label, "kind": "weather", "state": self.state, "detail": self.detail,
            "count": len(self._frames) if self._on else 0,
            "age": max(0, int(self._clock() - newest[0])) if self._on and newest else None,
            "credit": self.credit, "link": self.link, "credit_detail": self.credit_detail,
        }

    async def tile(self, frame: int, z: int, x: int, y: int) -> bytes | None:
        """One picture of a frame of the index, from memory or RainViewer. None: there is none
        (off, a frame or tile not in the index, or RainViewer has none). Raises RadarBusy."""
        if not self._on or not tile_ok(z, x, y):
            return None
        path = dict(self._frames).get(frame)
        if path is None or self._host is None:
            return None
        key = (frame, z, x, y)
        made = self._tiles.get(key)
        if made is not None:
            return made
        waiting = self._fetching.get(key)
        if waiting is not None:
            return await asyncio.shield(waiting)
        future = asyncio.get_running_loop().create_future()
        self._fetching[key] = future
        try:
            made = await self._picture(self._host, path, frame, z, x, y)
            if made is not None and self._on:
                self._tiles.put(key, made)
            future.set_result(made)
            return made
        except BaseException as error:
            future.set_exception(error if isinstance(error, RadarBusy) else RadarBusy())
            future.exception()                          # (read: never "never retrieved")
            raise
        finally:
            self._fetching.pop(key, None)

    # ---------------------------------------------------------------- inside

    def _changed(self) -> None:
        self.rev += 1
        if self.on_change is None:
            return
        try:
            self.on_change()
        except Exception:
            log.exception("the radar's on_change failed")

    async def _halt(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()
        self._settle()
        self._tiles.clear()

    def _pause_left(self) -> float:
        """Seconds until pictures may be asked for again (0: no pause)."""
        return max(0.0, self._paused_until - self._monotonic())

    def _settle(self) -> None:
        """The state and the detail, worked out from what is known now."""
        if not self._on:
            self.state, self.detail = "off", ""
        elif self._fault:
            self.state, self.detail = "error", "Radar: stopped after an unexpected fault"
        elif self._failures:
            minutes = max(1, round(max(0.0, self._retry_at - self._clock()) / 60.0))
            if self._frames:
                self.state = "stale"
                self.detail = f"Radar: {self._reason}; showing the last frame known; trying again in {minutes} min"
            else:
                self.state, self.detail = "error", f"Radar: {self._reason}; trying again in {minutes} min"
        elif self._pause_left() > 0:
            minutes = max(1, round(self._pause_left() / 60.0))
            self.state, self.detail = "stale", f"Radar: {SLOW_DOWN}; new pictures in {minutes} min"
        elif self._read_at is not None:
            self.state = "live"
            self.detail = "" if self._frames else "Radar: RainViewer has no radar pictures right now"
        else:
            self.state, self.detail = "connecting", ""

    def _resettle(self) -> None:
        """Works the state out again and tells the engine when it changed (a pause over, say)."""
        was = (self.state, self.detail)
        self._settle()
        if (self.state, self.detail) != was:
            self._changed()

    async def _loop(self) -> None:
        try:
            while self._on:
                self._wake.clear()
                await self._look()
                try:
                    async with asyncio.timeout(self._sleep_seconds()):
                        await self._wake.wait()
                except TimeoutError:
                    pass
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the radar stopped")
            self._fault = True
            self._settle()
            self._changed()

    def _sleep_seconds(self) -> float:
        now = self._clock()
        if self._failures:
            seconds = self._retry_at - now
        else:
            seconds = (self._read_at or now) + REFRESH - now
        if self._pause_left() > 0:                  # wake when the pause is over, to say so
            seconds = min(seconds, self._pause_left() + 0.5)
        return max(1.0, seconds)

    async def _look(self) -> None:
        now = self._clock()
        if now < self._retry_at or (self._read_at is not None and now < self._read_at + REFRESH - 1):
            self._resettle()
            return
        try:
            host, frames = await self._read()
        except SourceError as error:
            self._failed(error)
            return
        self._host, self._frames = host, frames
        self._read_at = self._clock()
        self._failures, self._retry_at, self._reason = 0, 0.0, None
        self._settle()
        known = {frame for frame, _ in frames}
        self._tiles.drop_where(lambda key: key[0] not in known)
        self._changed()

    def _failed(self, error: SourceError) -> None:
        self._failures += 1
        pause = min(FIRST_RETRY * 2 ** (self._failures - 1), MAX_RETRY)
        if isinstance(error, Busy):
            pause = max(pause, error.retry_after)
        self._retry_at = self._clock() + pause
        self._reason = SLOW_DOWN if isinstance(error, Busy) else (
            "RainViewer could not be reached" if str(error).startswith("could not reach") else str(error))
        self._settle()
        log.warning("radar failed: %s (next try in %d s)", error, pause)
        self._changed()

    def _session_now(self) -> aiohttp.ClientSession:
        if self._session is None:
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        return self._session

    async def _read(self) -> tuple[str, list[tuple[int, str]]]:
        """The index, read once. Raises SourceError."""
        if not _allowed(self._index_url, {self._index_host}):
            raise SourceError("the index address is not https")
        self.requests.append(self._index_url)
        headers = {"User-Agent": PLAIN_USER_AGENT, "Accept": "application/json"}
        try:
            async with self._session_now().get(self._index_url, headers=headers, allow_redirects=False,
                                               timeout=aiohttp.ClientTimeout(total=REQUEST_SECONDS)) as answer:
                if answer.status in (429, 503):
                    raise Busy(_retry_after(answer.headers.get("Retry-After")))
                if answer.status != 200:
                    raise SourceError(f"RainViewer answered HTTP {answer.status}")
                body = await self._body(answer, INDEX_MOST)
        except asyncio.TimeoutError:
            raise SourceError("RainViewer did not answer in time") from None
        except aiohttp.ClientError as error:
            raise SourceError(f"could not reach RainViewer ({type(error).__name__})") from None
        return read_index(body, self._hosts)

    @staticmethod
    async def _body(answer, most: int) -> bytes:
        parts, size = [], 0
        async for chunk in answer.content.iter_chunked(64 * 1024):
            size += len(chunk)
            if size > most:
                raise SourceError("RainViewer's answer is larger than expected")
            parts.append(chunk)
        return b"".join(parts)

    async def _token(self) -> None:
        """Waits for the pace to allow one more picture request. Raises RadarBusy."""
        started = self._monotonic()
        async with self._pacing:
            while True:
                now = self._monotonic()
                if now < self._paused_until:
                    raise RadarBusy()
                rate = self.per_minute / 60.0
                self._tokens = min(float(self.burst), self._tokens + (now - self._filled_at) * rate)
                self._filled_at = now
                if self._tokens >= 1.0:
                    self._tokens -= 1.0
                    return
                wait = (1.0 - self._tokens) / rate
                if now + wait - started > WAIT_MOST:
                    raise RadarBusy()
                await self._sleep(wait)

    async def _picture(self, host: str, path: str, frame: int, z: int, x: int, y: int) -> bytes | None:
        url = f"{host}{path}/{TILE_SIZE}/{z}/{x}/{y}/{COLOURS}/{OPTIONS}.png"
        if not _allowed(url, self._hosts):
            return None
        await self._token()
        async with self._at_once:
            if self._monotonic() < self._paused_until or not self._on:
                raise RadarBusy()
            self.requests.append(url)
            headers = {"User-Agent": PLAIN_USER_AGENT, "Accept": "image/png"}
            try:
                async with self._session_now().get(url, headers=headers, allow_redirects=False,
                                                   timeout=aiohttp.ClientTimeout(total=REQUEST_SECONDS)) as answer:
                    if answer.status in (429, 503):
                        self._slow_down(_retry_after(answer.headers.get("Retry-After")))
                        raise RadarBusy()
                    if answer.status != 200:
                        log.info("radar: a picture answered HTTP %d", answer.status)
                        return None
                    if not answer.headers.get("Content-Type", "").startswith("image/png"):
                        return None
                    body = await self._body(answer, TILE_MOST)
            except SourceError:
                return None
            except (asyncio.TimeoutError, aiohttp.ClientError) as error:
                log.info("radar: a picture could not be fetched (%s)", type(error).__name__)
                return None
        if self._pause_left() == 0:                 # (an answer that came during a pause ends nothing)
            self._busy_times = 0
        return body if body.startswith(PNG_MAGIC) else None

    def _slow_down(self, asked: float) -> None:
        """RainViewer asked to slow down: no picture request for as long as asked, longer with each
        pause. The answers of requests that were on their way at the same time are the same pause:
        they may make it longer (when they ask for more), never count again."""
        now = self._monotonic()
        if now < self._paused_until:
            self._paused_until = max(self._paused_until, now + asked)
        else:
            self._busy_times += 1
            pause = max(asked, min(FIRST_RETRY * 2 ** (self._busy_times - 1), MAX_RETRY))
            self._paused_until = now + pause
            log.warning("radar: RainViewer asked to slow down; no pictures for %d s", pause)
        self._settle()
        self._changed()
        self._wake.set()                            # the loop wakes again when the pause is over


class MadeUpRadar(WxRadar):
    """--source fake: a made-up index (a frame every 10 minutes for the last two hours) and made-up
    pictures, made in the engine from a made-up rain field. Nothing is contacted."""

    id, label = "fake-rainviewer", "Test radar"
    credit = link = credit_detail = ""

    async def _read(self) -> tuple[str, list[tuple[int, str]]]:
        newest = math.floor(self._clock() / 600) * 600 - 600
        return "https://tilecache.rainviewer.com", [(newest - 600 * k, f"/v2/radar/made-up-{k}")
                                                    for k in range(12, -1, -1)]

    async def _picture(self, host: str, path: str, frame: int, z: int, x: int, y: int) -> bytes | None:
        grid = await asyncio.to_thread(_made_up_radar)
        return await asyncio.to_thread(tile_png, "rain", grid, z, x, y)


_MADE_UP: list[bytes] = []


def _made_up_radar() -> bytes:
    if not _MADE_UP:
        from .wxmaps import made_up_field       # (here: wxmaps imports this module's neighbours)
        _MADE_UP.append(made_up_field("rain", 7))
    return _MADE_UP[0]


class NoRadar(WxRadar):
    """--source none: the switch drives nothing."""

    listed = False

    async def switch(self, on: bool) -> None:
        if on != self._on:
            self._on = on
            self._changed()

    async def tile(self, frame: int, z: int, x: int, y: int) -> bytes | None:
        return None


def make_radar(choice: str) -> WxRadar:
    """The radar for the --source flag: live, fake or none."""
    return {"live": WxRadar, "fake": MadeUpRadar}.get(choice, NoRadar)()
