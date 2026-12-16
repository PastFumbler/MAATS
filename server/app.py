"""The MAATS server program (docs/SERVER.md): routes, the key check, the
limits, the caller's address, /health, starting and stopping, and the
logging rules.

    python -m server.app [--config /opt/maats/server.toml]

Listens only on 127.0.0.1, on a port from 4300 to 4399. Every address is
answered by one handler (`Server.dispatch`), so nothing else (a folder list,
a whole file, a byte range) can ever be served.

Logging rules: no access log; never a key, a tile address, a zoom, x or y,
or a caller's address in any log line. Messages of the web library itself
are cut down to a fixed line (they can hold a request's address).
"""

from __future__ import annotations

import argparse
import asyncio
import ipaddress
import json
import logging
import os
import re
import signal
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

if __package__ in (None, ""):                       # run as a file: python server/app.py
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "server"

from aiohttp import web  # noqa: E402

from . import API, __version__, config  # noqa: E402
from .accounts import Accounts  # noqa: E402
from .limits import Limits  # noqa: E402
from .maps import MapState, Registry  # noqa: E402
from .pmtilesread import Damaged  # noqa: E402
from .store import DeviceRow, Store  # noqa: E402

log = logging.getLogger("maats.server")

NUMBER = re.compile(r"^(0|[1-9][0-9]{0,8})$")
MOST_ZOOM = 30
TILE_CACHE = "private, max-age=604800"
TICK = 5.0
MINUTE = 60.0
LOOPBACK = ("127.0.0.1", "::1")
TILE_THREADS = 8
JSON_HEADERS = {"Cache-Control": "no-store"}
PROGRAM_BUSY_MS = 200          # how long a request waits for the database while the owner's command writes
LIBRARY_LOGGERS = ("aiohttp.server", "aiohttp.web_protocol")


def _json(status: int, body: dict, headers: dict | None = None) -> web.Response:
    return web.Response(status=status, body=json.dumps(body, separators=(",", ":")).encode("utf-8"),
                        content_type="application/json", headers={**JSON_HEADERS, **(headers or {})})


def _why(status: int, why: str, retry_after: int | None = None) -> web.Response:
    return _json(status, {"why": why}, {"Retry-After": str(retry_after)} if retry_after else None)


def not_found() -> web.Response:
    return _why(404, "not-found")


def bad_request() -> web.Response:
    return _why(400, "bad-request")


def unauthorized() -> web.Response:
    """The one answer to every refused key."""
    return _json(401, {"why": "key"}, {"WWW-Authenticate": 'Bearer realm="maats"'})


def caller(request: web.Request) -> str:
    """The caller's address: the last X-Forwarded-For entry (the web front's own) when the
    request comes from this machine, else the connection's address. Kept in memory only."""
    peer = request.remote or ""
    forwarded = request.headers.getall("X-Forwarded-For", [])
    if forwarded and peer in LOOPBACK:
        last = forwarded[-1].split(",")[-1].strip()
        try:
            return str(ipaddress.ip_address(last))
        except ValueError:
            return "unknown"
    return peer or "unknown"


class Counts:
    """What happened this minute, for the one log line a minute (no places, no people)."""

    NAMES = ("tiles", "empty", "index", "refused", "limited", "errors")

    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        for name in self.NAMES:
            setattr(self, name, 0)
        self.bytes = 0

    def line(self) -> str | None:
        if not any(getattr(self, name) for name in self.NAMES):
            return None
        return (f"last minute: {self.tiles} tiles, {self.empty} empty, {self.index} index, "
                f"{self.refused} refused, {self.limited} limited, {self.errors} errors, "
                f"{self.bytes / 1e6:.1f} MB")


class Server:
    def __init__(self, settings: config.Config, store: Store | None = None, clock=time.time) -> None:
        self.settings = settings
        self.clock = clock
        self.store = store or Store(settings.database, busy_ms=PROGRAM_BUSY_MS)
        self.accounts = Accounts(self.store, clock)
        self.limits = Limits(settings.limits, self.store, clock)
        self.registry = Registry(settings)
        self.counts = Counts()
        self.maintenance = settings.maintenance
        self._pool: ThreadPoolExecutor | None = None
        self._ticker: asyncio.Task | None = None
        self._last_minute = 0.0

    # -- the web application

    def app(self) -> web.Application:
        application = web.Application(middlewares=[self._guard])
        application.router.add_route("*", "/{tail:.*}", self.dispatch)
        application.on_response_prepare.append(self._headers)
        application.on_startup.append(self._on_start)
        application.on_cleanup.append(self._on_stop)
        return application

    async def _on_start(self, _application: web.Application) -> None:
        self._pool = ThreadPoolExecutor(TILE_THREADS, thread_name_prefix="maats-tiles")
        self.registry.load()
        self._check_maintenance()
        self._last_minute = time.monotonic()
        self._ticker = asyncio.get_running_loop().create_task(self._tick())

    async def _on_stop(self, _application: web.Application) -> None:
        if self._ticker is not None:
            self._ticker.cancel()
            try:
                await self._ticker
            except asyncio.CancelledError:
                pass
        self.minute()
        if self._pool is not None:
            self._pool.shutdown(wait=True)
        self.registry.close()
        self.store.close()

    @staticmethod
    async def _headers(_request: web.Request, response: web.StreamResponse) -> None:
        response.headers["Server"] = "MAATS"
        response.headers["X-Content-Type-Options"] = "nosniff"

    @web.middleware
    async def _guard(self, request: web.Request, handler) -> web.StreamResponse:
        try:
            return await handler(request)
        except web.HTTPException as answer:               # aiohttp's own refusals: same shapes as ours
            return _why(answer.status, "not-found" if answer.status == 404 else "bad-request") \
                if answer.status < 500 else _why(500, "error")
        except asyncio.CancelledError:
            raise
        except Exception as problem:                      # never the request's address, only the kind of failure
            self.counts.errors += 1
            log.error("a request failed: %s", type(problem).__name__)
            return _why(500, "error")

    # -- every 5 seconds, and once a minute

    async def _tick(self) -> None:
        while True:
            await asyncio.sleep(TICK)
            try:
                self._check_maintenance()
                if time.monotonic() - self._last_minute >= MINUTE:
                    self._last_minute = time.monotonic()
                    self.minute()
            except Exception as problem:  # keep ticking
                log.error("the minute's work failed: %s", type(problem).__name__)

    def minute(self) -> None:
        """Writes the counts to the database, logs the minute's line and any budget step."""
        self.counts.errors += PrivacyFilter.take_dropped()
        try:
            self.limits.flush()
        except Exception as problem:
            log.error("the counts could not be written: %s", type(problem).__name__)
        self.limits.forget_old_addresses()
        for note in self.limits.budget_notes():
            log.warning(note)
        line = self.counts.line()
        if line:
            log.info(line)
        self.counts.reset()

    def _check_maintenance(self) -> None:
        now = self.settings.maintenance or (self.settings.state / "maintenance").exists()
        if now != self.maintenance:
            log.warning("maintenance %s", "on: the maps answer 503" if now else "over")
        self.maintenance = now

    def reload(self) -> None:
        """SIGHUP: look at the map files again."""
        log.info("reloading the maps")
        self.registry.load()
        self._check_maintenance()

    # -- the routes

    async def dispatch(self, request: web.Request) -> web.StreamResponse:
        raw = request.raw_path
        path, has_query = raw.split("?", 1)[0], "?" in raw
        if path == "/health" and request.method in ("GET", "HEAD"):
            return self.health()
        if not path.startswith("/maps/v1/") or request.method != "GET":
            return not_found()
        if self.maintenance:
            return _why(503, "maintenance", 60)
        device = self.accounts.check(request.headers.get("Authorization"))
        if device is None:
            self.counts.refused += 1
            address = caller(request)
            wait = self.limits.blocked(address)
            if wait:
                self.counts.limited += 1
                return _why(429, "rate", wait)
            self.limits.note_failed(address)
            return unauthorized()
        verdict = self.limits.admit(device)
        if not verdict.ok:
            self.counts.limited += 1
            return _why(429, verdict.why, verdict.retry_after)
        sent = 0
        try:
            response = await self._maps(device, path, has_query)
            sent = len(response.body) if isinstance(response.body, (bytes, bytearray)) else 0
            return response
        finally:
            self.limits.done(device, sent)

    def health(self) -> web.Response:
        why = "maintenance" if self.maintenance else self.registry.health_why()
        body = {"ok": why is None, "api": API, "version": __version__}
        if why is not None:
            body["why"] = why
        return _json(200 if why is None else 503, body)

    async def _maps(self, device: DeviceRow, path: str, has_query: bool) -> web.Response:
        if has_query:
            return bad_request()
        if path == "/maps/v1/index.json":
            self.counts.index += 1
            return self.index(device)
        parts = path[len("/maps/v1/"):].split("/")
        if len(parts) != 4:
            return not_found()
        state = self.registry.get(parts[0])
        if state is None:
            return not_found()
        y_text, dot, ending = parts[3].partition(".")
        if not dot or ending != state.kind.ext:
            return not_found()
        if not all(NUMBER.match(text) for text in (parts[1], parts[2], y_text)):
            return bad_request()
        z, x, y = int(parts[1]), int(parts[2]), int(y_text)
        header = state.header
        if z > MOST_ZOOM or (header is not None and not header.minzoom <= z <= header.maxzoom):
            return not_found()
        if x >= 1 << z or y >= 1 << z:
            return bad_request()
        if state.why == "licence-check":
            return _why(403, "licence-check")
        if state.why is not None:
            return _why(503, state.why, 300)
        return await self.tile(state, z, x, y)

    def index(self, device: DeviceRow) -> web.Response:
        limits = self.settings.limits
        return _json(200, {
            "api": API,
            "maps": [state.entry() for state in self.registry.maps.values()],
            "limits": {"per_second": limits.per_second, "burst": limits.burst, "at_once": limits.at_once,
                       "daily_bytes": limits.daily_bytes, "used_today": self.limits.used_today(device.account_id)},
        })

    async def tile(self, state: MapState, z: int, x: int, y: int, again: bool = True) -> web.Response:
        loop = asyncio.get_running_loop()
        try:
            body = await loop.run_in_executor(self._pool, self.registry.read, state, z, x, y)
        except Damaged as problem:
            current = self.registry.get(state.id)
            if current is not state:                 # the file was swapped meanwhile (SIGHUP): ask the new one
                if again and current is not None and current.why is None:
                    return await self.tile(current, z, x, y, again=False)
                if current is not None and current.why == "licence-check":
                    return _why(403, "licence-check")
                return _why(503, current.why if current is not None and current.why else "damaged", 300)
            self.registry.mark_damaged(state, str(problem))
            return _why(503, "damaged", 300)
        except OSError as problem:
            self.registry.mark_damaged(state, f"the file cannot be read ({type(problem).__name__})")
            return _why(503, "damaged", 300)
        headers = {"Cache-Control": TILE_CACHE, "ETag": f'"{state.build}"', "X-Map-Build": state.build}
        if body is None:
            self.counts.empty += 1
            return web.Response(status=204, headers=headers)
        self.counts.tiles += 1
        self.counts.bytes += len(body)
        headers["Content-Type"] = state.kind.content_type
        headers["Accept-Ranges"] = "none"
        if state.kind.compression == "gzip":
            headers["Content-Encoding"] = "gzip"
        return web.Response(status=200, body=body, headers=headers)


# ------------------------------------------------------------------ running

class Running:
    """A started program: its runner and the addresses it listens on."""

    def __init__(self, server: Server, runner: web.AppRunner, site: web.TCPSite) -> None:
        self.server, self.runner, self.site = server, runner, site

    def addresses(self) -> list[tuple]:
        return [sock.getsockname() for sock in self.site._server.sockets]  # noqa: SLF001

    async def stop(self) -> None:
        await self.runner.cleanup()


async def start(settings: config.Config, store: Store | None = None, clock=time.time) -> Running:
    """Starts the program on 127.0.0.1 at the settings' port (no access log)."""
    config.check_address(settings.host, settings.port)
    server = Server(settings, store, clock)
    runner = web.AppRunner(server.app(), access_log=None, handle_signals=False)
    await runner.setup()
    site = web.TCPSite(runner, host=config.HOST, port=settings.port)
    try:
        await site.start()
    except BaseException:
        await runner.cleanup()
        raise
    running = Running(server, runner, site)
    for address in running.addresses():
        if address[0] != config.HOST:                 # never anything but 127.0.0.1
            await running.stop()
            raise config.ConfigError("the program found itself listening on another address and stopped")
    log.info("started: version %s, api %d, port %d", __version__, API, settings.port)
    return running


class PrivacyFilter(logging.Filter):
    """No access log at all, and the web library's own messages cut down to a fixed line
    (they can hold a request's address or path). The web library's lines about single
    requests (a malformed request, say) are not logged at all, so nobody can fill the log
    with them: they are counted, and the minute's line shows them among the errors."""

    _dropped = 0
    _count_lock = threading.Lock()

    @classmethod
    def take_dropped(cls) -> int:
        with cls._count_lock:
            dropped, cls._dropped = cls._dropped, 0
        return dropped

    def filter(self, record: logging.LogRecord) -> bool:
        if record.name.startswith("aiohttp.access"):
            return False
        if record.name.startswith(LIBRARY_LOGGERS) and record.levelno < logging.CRITICAL:
            if record.levelno >= logging.WARNING:
                with PrivacyFilter._count_lock:
                    PrivacyFilter._dropped += 1
            return False
        if not record.name.startswith("maats"):
            record.msg = "a problem was reported (details are not logged)"
            record.args = ()
            record.exc_info = None
            record.exc_text = None
            record.stack_info = None
        return True


def setup_logging(stream=None) -> logging.Handler:
    handler = logging.StreamHandler(stream or sys.stderr)
    handler.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
    handler.addFilter(PrivacyFilter())
    root = logging.getLogger()
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    return handler


async def _serve(settings: config.Config) -> None:
    running = await start(settings)
    stopping = asyncio.Event()
    loop = asyncio.get_running_loop()
    handlers = [(name, stopping.set) for name in ("SIGTERM", "SIGINT")] + [("SIGHUP", running.server.reload)]
    for name, action in handlers:
        try:
            loop.add_signal_handler(getattr(signal, name), action)
        except (AttributeError, NotImplementedError, RuntimeError):   # not on Linux (a PC trying it out)
            pass
    try:
        await stopping.wait()
    except asyncio.CancelledError:                    # Ctrl+C where signals cannot be caught
        pass
    await running.stop()
    log.info("stopped")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m server.app", description="The MAATS server program.")
    parser.add_argument("--config", help="the settings file (default: $MAATS_SERVER_CONFIG, else "
                                         "/opt/maats/server.toml)")
    arguments = parser.parse_args(argv)
    if hasattr(os, "umask"):
        os.umask(0o077)                               # the database and anything else made: the maats user's only
    setup_logging()
    try:
        settings = config.load(arguments.config)
        asyncio.run(_serve(settings))
    except config.ConfigError as problem:
        log.error("cannot start: %s", problem)
        return 2
    except OSError as problem:
        log.error("cannot start: %s", type(problem).__name__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
