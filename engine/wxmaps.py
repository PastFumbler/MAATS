"""The weather maps: temperature and rain forecasts of NOAA's GFS, drawn as
map tiles under the map's place names (docs/ARCHITECTURE.md, "Weather maps").

    maps = make_wxmaps(choice, home)
    maps.on_change = callback            # called whenever answer() or status() would change
    await maps.switch("temperature", True)
    maps.set_ahead(6)                    # hours after "now" (0 to 48, steps of 3)
    maps.answer()                        # the WXMAPS shape of GET /api/wx and the "wxmaps" message
    maps.status()                        # one entry for the `sources` list (kind "weather")
    await maps.tile("temperature", run, hour, z, x, y)   # PNG bytes, or None (globe=True: the globe's tile)
    await maps.stop()                    # everything off (the app closes)

Where it comes from: NOAA's Global Forecast System on the AWS Open Data
copy, no key, public domain:

    https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.YYYYMMDD/HH/atmos/gfs.tHHz.pgrb2.0p25.fFFF(.idx)

The .idx file says where each field starts in the big file; only the one
field needed is asked for, with an HTTP byte range (about 0.5 to 1 MB).

What it does:

  * Nothing is contacted while both switches are off. Only the field of the
    switch that is on, at the step chosen, is fetched, and never twice.
  * The run in use is the newest at least 5 hours old (the one before when
    that is not out). A newer run is looked for only once the run in use is
    11 hours old, at most every 30 minutes: new pictures at most every 6 hours.
  * Fields are decoded (grib2.py) in a worker thread and kept in the data
    folder, weather/gfs/<run>/<layer>-<FFF>.bin, the newest two runs only.
    With NOAA out of reach the newest run on this PC is shown, and says so.
  * A failure is tried again after 1, 2, 4 ... 30 minutes. A step NOAA has
    not published yet (404) is that step's own matter: it is tried again
    after 5, 10, 20, 30 minutes and holds up no other step. A field that
    cannot be read is not asked for again while its run is in use.
"""

import asyncio
import calendar
import logging
import math
import os
import re
import struct
import time
from pathlib import Path
from urllib.parse import urlsplit

import aiohttp

from . import PLAIN_USER_AGENT
from . import grib2
from .cameras.base import Busy, SourceError, _retry_after
from .wxtiles import (HEIGHT, LAYERS, MAX_ZOOM, WIDTH, TileCache, legend, rain_byte, temperature_byte,
                      tile_ok, tile_png)

log = logging.getLogger(__name__)

SOURCE_ID = "gfs"
LABEL = "NOAA GFS"
CREDIT = "Forecast based on NOAA GFS data"
LINK = "https://registry.opendata.aws/noaa-gfs-bdp-pds/"
CREDIT_DETAIL = ("Forecast based on NOAA GFS data (NOAA's Global Forecast System, public domain, from the "
                 "NOAA Open Data Dissemination Program on AWS). Rounded and coloured by Planeteer - MAATS.")
HOST = "noaa-gfs-bdp-pds.s3.amazonaws.com"
BASE = f"https://{HOST}/"

HOUR = 3600.0
STEP_HOURS = 3
AHEAD_MOST = 48                         # the slider: "now" and 16 steps after it
READY_AFTER = 5 * HOUR                  # a run is looked for this long after its hour
NEWER_AFTER = 11 * HOUR                 # the run in use is this old: a newer one should be out
SEARCH_EVERY = 30 * 60.0                # never look for a newer run more often
FIRST_RETRY = 60.0
MAX_RETRY = 30 * 60.0
MISSING_FIRST = 5 * 60.0                # a step not published yet is asked for again after this, then longer
REQUEST_SECONDS = 60.0
IDX_MOST = 512 * 1024
FIELD_MOST = 8 * 1024 * 1024
RUNS_KEPT = 2
GRIDS_IN_MEMORY = 6
SEND_EVERY = 1.0                        # the "wxmaps" message, at most this often

# Which .idx line is which field, and what the message must say it is (discipline, category, number).
FIELDS = {
    "temperature": {"what": "TMP", "level": "2 m above ground", "code": (0, 0, 0)},
    "rain": {"what": "PRATE", "level": "surface", "code": (0, 1, 7)},
}

HEADER = struct.Struct("<8s16sHHqqHq")
MAGIC = b"MAATSWX1"
HEADER_SIZE = 64
RUN_NAME = re.compile(r"[0-9]{10}")
FILE_NAME = re.compile(r"(temperature|rain)-([0-9]{3})\.bin")


class NotThere(SourceError):
    """HTTP 404: that file is not (yet) on NOAA's server."""


def run_name(at: float) -> str:
    return time.strftime("%Y%m%d%H", time.gmtime(at))


def run_time(name: str) -> int:
    return calendar.timegm(time.strptime(name, "%Y%m%d%H"))


def newest_ready(now: float) -> float:
    """The newest run (as Unix seconds) at least READY_AFTER old."""
    return math.floor((now - READY_AFTER) / (6 * HOUR)) * 6 * HOUR


def now_hour(run_at: float, now: float) -> int:
    """The forecast hour of the run nearest the present time, in 3-hour steps."""
    return max(0, round((now - run_at) / (STEP_HOURS * HOUR)) * STEP_HOURS)


def parse_idx(text: str) -> list[tuple[int, str, str, str, str]]:
    """The lines of a .idx file as (offset, date, what, level, time words)."""
    lines = []
    for line in text.splitlines():
        parts = line.split(":")
        if len(parts) < 6 or not parts[1].isdigit():
            continue
        lines.append((int(parts[1]), parts[2], parts[3], parts[4], parts[5]))
    return lines


def find_field(lines, layer: str, run: str) -> tuple[int, int]:
    """(first byte, last byte) of the layer's field. Raises SourceError."""
    wanted = FIELDS[layer]
    for index, (offset, date, what, level, words) in enumerate(lines):
        if what != wanted["what"] or level != wanted["level"]:
            continue
        if layer == "rain" and ("ave" in words or "acc" in words):
            continue                                  # an average or a total, not the rate at that moment
        if date != f"d={run}":
            raise SourceError("NOAA's index is of another run")
        later = [line[0] for line in lines[index + 1:] if line[0] > offset]
        if not later:
            # In NOAA's files these fields are never the last: an index that ends here is cut short, and
            # a range without an end would pull megabytes of whatever follows.
            raise SourceError("NOAA's index is cut short")
        return offset, later[0] - 1
    raise SourceError(f"NOAA's index has no {wanted['what']} field")


def plain_reason(error: SourceError) -> str:
    """The words of a failure for the card: "NOAA could not be reached", "NOAA answered HTTP 500" ..."""
    if isinstance(error, Busy):
        return "NOAA asked to slow down"
    words = str(error) or "NOAA could not be reached"
    if words.startswith("could not reach NOAA"):
        return "NOAA could not be reached"
    return words[:1].upper() + words[1:]


def pack_field(layer: str, message: grib2.Message) -> bytes:
    """The field as 1440 x 721 bytes, rows from 90 N, columns from 180 W. Raises Grib2Error."""
    discipline, category, number = FIELDS[layer]["code"]
    if (message.discipline, message.category, message.number) != (discipline, category, number):
        raise grib2.Grib2Error("the field is not the one asked for")
    if (message.ni, message.nj) != (WIDTH, HEIGHT) or abs(message.di - 0.25) > 1e-6 or abs(message.dj - 0.25) > 1e-6:
        raise grib2.Grib2Error("the grid is not the 0.25-degree world grid")
    if abs(abs(message.la1) - 90.0) > 1e-6 or abs(message.lo1 % 360.0) > 1e-6:
        raise grib2.Grib2Error("the grid does not start at a pole and 0 degrees")
    if layer == "temperature":
        def convert(kelvin): return temperature_byte(kelvin - 273.15)
    else:
        def convert(rate): return rain_byte(rate * 3600.0)
    points = grib2.field_bytes(message, convert)
    rows = [points[row * WIDTH:(row + 1) * WIDTH] for row in range(HEIGHT)]
    if (message.scanning & 64) or message.la1 < 0:
        rows.reverse()                               # south to north in the file: north first here
    half = WIDTH // 2                                # columns from 0 degrees: turn them to start at 180 W
    return b"".join(row[half:] + row[:half] for row in rows)


def header(layer: str, run: str, hour: int, fetched: float) -> bytes:
    run_at = run_time(run)
    made = HEADER.pack(MAGIC, layer.encode("ascii"), WIDTH, HEIGHT, run_at, run_at + hour * 3600, hour,
                       int(fetched))
    return made + b"\0" * (HEADER_SIZE - len(made))


def read_header(head: bytes) -> dict | None:
    if len(head) < HEADER_SIZE:
        return None
    magic, layer, width, height, run_at, valid, hour, fetched = HEADER.unpack(head[:HEADER.size])
    if magic != MAGIC or (width, height) != (WIDTH, HEIGHT):
        return None
    return {"layer": layer.rstrip(b"\0").decode("ascii", "replace"), "run_at": run_at, "valid": valid,
            "hour": hour, "fetched": fetched}


class WxMaps:
    id, label = SOURCE_ID, LABEL
    credit, link, credit_detail = CREDIT, LINK, CREDIT_DETAIL
    listed = True
    keeps_files = True

    def __init__(self, home: Path, clock=time.time, base: str = BASE):
        self.folder = home / "weather" / "gfs"
        self._clock = clock
        self._base = base
        self._host = urlsplit(base).hostname or HOST
        self._on = {layer: False for layer in LAYERS}
        self._ahead = 0
        self._run: str | None = None               # the run in use
        self._fetched: float | None = None         # when a field of the run in use last came from NOAA
        # (run, layer, hour) -> (problem, next try, tries): "missing" (not published yet, tried again at
        # that time) or "unreadable" (never asked for again while that run is in use).
        self._steps: dict[tuple[str, str, int], tuple[str, float, int]] = {}
        self._reason: str | None = None            # the card's words for the last failure, while it lasts
        self._saved: dict[str, dict[str, set[int]]] = {}   # run -> layer -> forecast hours on this PC
        self._grids: dict[tuple, bytes] = {}       # (run, layer, hour) -> field, the last few used
        self._idx: dict[tuple, list] = {}          # (run, hour) -> the lines of its .idx
        self._loading: dict[str, int | None] = {layer: None for layer in LAYERS}
        self._tiles = TileCache()
        self._task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._session: aiohttp.ClientSession | None = None
        self._failures = 0
        self._retry_at = 0.0
        self._searched = -math.inf                 # when a newer run was last looked for
        self._scanned = False
        self._trouble = ("error", "")                # the state and words of the last failure
        self.state, self.detail = "off", ""
        self.rev = 0
        self.requests: list[tuple[str, str | None]] = []   # (address, range) of every request (the tests)
        self.on_change = None
        self._changed_soon: asyncio.TimerHandle | None = None
        self._last_sent = -math.inf

    # --------------------------------------------------------------- outside

    @property
    def on(self) -> bool:
        return any(self._on.values())

    async def switch(self, layer: str, on: bool) -> None:
        if layer not in self._on or self._on[layer] == on:
            return
        self._on[layer] = on
        if self.on and self._task is None:
            # Still waiting after a failure (switching off and on does not reset the pause): say so again.
            self.state, self.detail = self._trouble if self._failures else ("connecting", "")
            self._task = asyncio.create_task(self._loop())
        elif not self.on:
            await self._halt()
        self._wake.set()
        self._changed(now=True)

    def set_ahead(self, ahead: int) -> None:
        if ahead != self._ahead:
            self._ahead = ahead
            self._wake.set()
            self._changed(now=True)

    async def stop(self) -> None:
        for layer in self._on:
            self._on[layer] = False
        await self._halt()

    def status(self) -> dict:
        saved = self._saved.get(self._run or "", {})
        running = self.on
        return {
            "id": self.id, "label": self.label, "kind": "weather", "state": self.state, "detail": self.detail,
            "count": sum(len(hours) for hours in saved.values()) if running else 0,
            "age": int(self._clock() - self._fetched) if running and self._fetched is not None else None,
            "credit": self.credit, "link": self.link, "credit_detail": self.credit_detail,
        }

    def answer(self) -> dict:
        off = {"on": False, "loading": False, "hour": None, "valid": None, "tiles": None, "saved": [],
               "problem": None, "again": None}
        made = {"on": self.on, "rev": self.rev, "run": None, "run_at": None, "ahead": self._ahead, "now": None,
                "steps": [], "layers": {layer: dict(off) for layer in LAYERS}, "fetched": None, "offline": False,
                "trouble": None, "retry_at": None,
                "maxzoom": MAX_ZOOM, "legends": {layer: legend(layer) for layer in LAYERS},
                "credit": self.credit, "link": self.link}
        if self.on and self._failures:
            made.update(trouble=self._reason, retry_at=int(self._retry_at))
        if not self.on or self._run is None:
            return made
        run_at = run_time(self._run)
        first = now_hour(run_at, self._clock())
        made.update(run=self._run, run_at=run_at, now=first, fetched=int(self._fetched) if self._fetched else None,
                    offline=self._offline())
        made["steps"] = [{"ahead": ahead, "hour": first + ahead, "valid": run_at + (first + ahead) * 3600}
                         for ahead in range(0, AHEAD_MOST + 1, STEP_HOURS)]
        for layer in LAYERS:
            if not self._on[layer]:
                continue
            saved = sorted(self._saved.get(self._run, {}).get(layer, ()))
            shown = self._shown_hour(layer)
            problem = self._problem(layer)
            made["layers"][layer] = {
                "on": True, "loading": self._loading[layer] is not None,
                "hour": shown, "valid": None if shown is None else run_at + shown * 3600,
                "tiles": None if shown is None else f"/wx/map/{layer}/{self._run}/{shown}/{{z}}/{{x}}/{{y}}.png",
                "saved": saved,
                "problem": problem[0] if problem else None,
                "again": int(problem[1]) if problem and problem[0] == "missing" else None}
        return made

    async def tile(self, layer: str, run: str, hour: int, z: int, x: int, y: int,
                   globe: bool = False) -> bytes | None:
        """One tile of a field on this PC, made in a worker thread; None if there is none.
        `globe`: the globe's tile, with its polar caps (wxtiles.tile_rows)."""
        if layer not in self._on or not self._on[layer] or not tile_ok(z, x, y):
            return None
        if hour not in self._saved.get(run, {}).get(layer, ()):
            return None
        key = (layer, run, hour, z, x, y, globe)
        made = self._tiles.get(key)
        if made is not None:
            return made
        grid = await self._grid(run, layer, hour)
        if grid is None:
            return None
        made = await asyncio.to_thread(tile_png, layer, grid, z, x, y, globe)
        self._tiles.put(key, made)
        return made

    # ---------------------------------------------------------------- inside

    def _offline(self) -> bool:
        """A run kept on this PC is shown because NOAA could not be reached."""
        return self._failures > 0 and self.state == "stale"

    def _wanted_hour(self) -> int | None:
        if self._run is None:
            return None
        return now_hour(run_time(self._run), self._clock()) + self._ahead

    def _shown_hour(self, layer: str) -> int | None:
        wanted = self._wanted_hour()
        saved = self._saved.get(self._run or "", {}).get(layer, set())
        if wanted is None or not saved:
            return None
        if wanted in saved:
            return wanted
        if self._failures and self._loading[layer] is None:
            # NOAA cannot be reached: the nearest step on this PC (the card says which time it is).
            return min(saved, key=lambda hour: (abs(hour - wanted), hour))
        return None

    def _problem(self, layer: str) -> tuple[str, float, int] | None:
        """What is wrong with the step chosen of this layer, if anything (see _steps)."""
        wanted = self._wanted_hour()
        if wanted is None or not self._on[layer]:
            return None
        return self._steps.get((self._run, layer, wanted))

    def _step_state(self) -> tuple[str, str]:
        """The state after a look that reached NOAA: live, unless the step chosen could not be read."""
        for layer in LAYERS:
            problem = self._problem(layer)
            if problem and problem[0] == "unreadable":
                return "error", ("Weather maps: NOAA sent a field that could not be read; "
                                 "it is not asked for again for this run, other times may work")
        for layer in LAYERS:
            problem = self._problem(layer)
            if problem and problem[0] == "missing":
                minutes = max(1, math.ceil((problem[1] - self._clock()) / 60.0))
                return "live", (f"Weather maps: NOAA has not published that time yet; "
                                f"trying again in {minutes} min")
        return "live", ""

    def _changed(self, now: bool = False) -> None:
        """Something in answer() or status() changed: tell the app, at most once a second
        (at once when the user did something)."""
        self.rev += 1
        if self.on_change is None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._changed_soon is not None:
            if not now:
                return
            self._changed_soon.cancel()
            self._changed_soon = None
        wait = 0.0 if now else max(0.0, self._last_sent + SEND_EVERY - loop.time())

        def tell():
            self._changed_soon = None
            self._last_sent = loop.time()
            try:
                self.on_change()
            except Exception:
                log.exception("the weather maps' on_change failed")
        self._changed_soon = loop.call_later(wait, tell)

    async def _halt(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()
        self.state, self.detail = "off", ""
        self._ahead = 0
        self._loading = {layer: None for layer in LAYERS}
        self._tiles.clear()
        self._grids.clear()
        self._idx.clear()

    async def _loop(self) -> None:
        try:
            if not self._scanned:
                found = await asyncio.to_thread(self._scan)
                self._scanned = True
                for run, layers in found.items():
                    for layer, hours in layers.items():
                        self._saved.setdefault(run, {}).setdefault(layer, set()).update(hours)
                self._clean()
                if self._run is None and self._saved:
                    self._use_run(max(self._saved), fetched=self._saved_fetched(max(self._saved)))
                self._changed()
            while True:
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
            log.exception("the weather maps stopped")
            self.state, self.detail = "error", "Weather maps: stopped after an unexpected fault"
            self._changed()

    def _sleep_seconds(self) -> float:
        now = self._clock()
        waits = [15 * 60.0]
        if self._failures:
            waits.append(self._retry_at - now)
        for layer in LAYERS:
            problem = self._problem(layer)
            if problem and problem[0] == "missing":
                waits.append(problem[1] - now)
        if self._run is not None:
            run_at = run_time(self._run)
            # When "now" moves on to the next 3-hour step.
            step = STEP_HOURS * HOUR
            waits.append(run_at + (math.floor((now - run_at) / step + 0.5) + 0.5) * step - now)
            if now - run_at >= NEWER_AFTER:
                waits.append(self._searched + SEARCH_EVERY - now)
        return max(1.0, min(waits))

    async def _look(self) -> None:
        if not self.on:
            return
        now = self._clock()
        if now < self._retry_at:
            return
        try:
            if self._run is None or (now - run_time(self._run) >= NEWER_AFTER and now >= self._searched + SEARCH_EVERY):
                await self._search(now)
            for layer in LAYERS:
                if self._on[layer]:
                    await self._fetch(layer)
        except SourceError as error:
            self._failed(error)
            return
        if self._failures:
            log.info("weather maps: NOAA answers again")
        self._failures, self._retry_at, self._reason = 0, 0.0, None
        self.state, self.detail = self._step_state()
        self._changed()

    def _failed(self, error: SourceError) -> None:
        self._failures += 1
        pause = min(FIRST_RETRY * 2 ** (self._failures - 1), MAX_RETRY)
        if isinstance(error, Busy):
            pause = max(pause, error.retry_after)
        self._retry_at = self._clock() + pause
        self._loading = {layer: None for layer in LAYERS}
        minutes = max(1, round(pause / 60.0))
        self._reason = plain_reason(error)
        shown = any(self._shown_hour(layer) is not None for layer in LAYERS if self._on[layer])
        if shown and self._run is not None:
            hours = max(1, round((self._clock() - run_time(self._run)) / HOUR))
            self.state = "stale"
            self.detail = (f"Weather maps: {self._reason}; showing the forecast saved on "
                           f"this PC, {hours} h old; trying again in {minutes} min")
        else:
            self.state = "error"
            self.detail = f"Weather maps: {error}; trying again in {minutes} min"
        self._trouble = (self.state, self.detail)
        log.warning("weather maps failed: %s (next try in %d s)", error, pause)
        self._changed()

    async def _search(self, now: float) -> None:
        """Find the newest run out at NOAA (it or the one before). Raises SourceError."""
        self._searched = now
        newest = newest_ready(now)
        for run_at in (newest, newest - 6 * HOUR):
            run = run_name(run_at)
            if self._run is not None and run <= self._run:
                return                                     # nothing newer than the run in use
            try:
                await self._index(run, now_hour(run_at, now))
            except NotThere:
                continue
            self._use_run(run, fetched=None)          # "fetched" once one of its fields is kept
            return
        raise SourceError("NOAA has no recent forecast run")

    def _use_run(self, run: str, fetched: float | None) -> None:
        if run != self._run:
            self._run = run
            self._fetched = fetched
            self._idx = {key: lines for key, lines in self._idx.items() if key[0] == run}
            self._steps = {key: problem for key, problem in self._steps.items() if key[0] == run}
            self._changed()

    async def _index(self, run: str, hour: int) -> list:
        key = (run, hour)
        lines = self._idx.get(key)
        if lines is None:
            text = await self._get(self._address(run, hour) + ".idx", None, IDX_MOST)
            lines = parse_idx(text.decode("ascii", "replace"))
            if not lines:
                raise SourceError("NOAA's index could not be read")
            self._idx[key] = lines
        return lines

    def _address(self, run: str, hour: int) -> str:
        day, cycle = run[:8], run[8:]
        return f"{self._base}gfs.{day}/{cycle}/atmos/gfs.t{cycle}z.pgrb2.0p25.f{hour:03d}"

    async def _fetch(self, layer: str) -> None:
        """The field of the step chosen, unless it is on this PC already. Raises SourceError."""
        run, hour = self._run, self._wanted_hour()
        if run is None or hour is None or hour in self._saved.get(run, {}).get(layer, ()):
            return
        key = (run, layer, hour)
        problem = self._steps.get(key)
        if problem is not None and (problem[0] == "unreadable" or self._clock() < problem[1]):
            return                                    # that step's own wait (or never again): no request
        self._loading[layer] = hour
        if self._shown_hour(layer) is None and self.state != "live":
            self.state = "connecting"
        self._changed(now=True)
        try:
            try:
                lines = await self._index(run, hour)
                first, last = find_field(lines, layer, run)
                data = await self._get(self._address(run, hour), (first, last), FIELD_MOST)
            except NotThere:
                # Not published yet (NOAA running late): this step only, the others are still asked for.
                tries = problem[2] + 1 if problem and problem[0] == "missing" else 1
                wait = min(MISSING_FIRST * 2 ** (tries - 1), MAX_RETRY)
                self._steps[key] = ("missing", self._clock() + wait, tries)
                log.info("weather maps: hour %d of run %s is not out yet (next try in %d s)", hour, run, wait)
                return
            except SourceError:
                self._idx.pop((run, hour), None)      # read the index afresh next time: it may be what was wrong
                raise
            fetched = self._clock()
            try:
                if data[:4] != b"GRIB" or data[-4:] != b"7777":
                    raise grib2.Grib2Error("it does not start with GRIB and end with 7777")
                grid = await asyncio.to_thread(self._keep, layer, run, hour, data, fetched)
            except grib2.Grib2Error as error:
                # The same bytes would come again: never asked for again while this run is in use.
                log.warning("weather maps: a %s field could not be read: %s", layer, error)
                self._steps[key] = ("unreadable", math.inf, 1)
                return
            except OSError as error:
                log.warning("weather maps: could not keep a field: %s", error)
                raise SourceError("the forecast could not be saved on this PC") from None
            self._steps.pop(key, None)
            self._remember(run, layer, hour, grid)
            self._clean()
            if run == self._run:
                self._fetched = fetched
        finally:
            self._loading[layer] = None
            self._changed(now=True)

    def _keep(self, layer: str, run: str, hour: int, data: bytes, fetched: float) -> bytes:
        """Decode and write to disk (in a worker thread); the field. Raises Grib2Error or OSError."""
        grid = pack_field(layer, grib2.read(data))
        folder = self.folder / run
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{layer}-{hour:03d}.bin"
        part = path.with_name(path.name + ".tmp")
        part.write_bytes(header(layer, run, hour, fetched) + grid)
        os.replace(part, path)
        return grid

    def _remember(self, run: str, layer: str, hour: int, grid: bytes) -> None:
        self._saved.setdefault(run, {}).setdefault(layer, set()).add(hour)
        self._grids[(run, layer, hour)] = grid
        while len(self._grids) > GRIDS_IN_MEMORY:
            self._grids.pop(next(iter(self._grids)))

    def _clean(self) -> None:
        """Only the newest two runs stay on this PC."""
        runs = sorted(self._saved)
        for run in runs[:-RUNS_KEPT]:
            self._saved.pop(run, None)
            for key in [key for key in self._grids if key[0] == run]:
                self._grids.pop(key)
            folder = self.folder / run
            if not RUN_NAME.fullmatch(run) or not folder.is_dir():
                continue
            for path in folder.iterdir():
                if path.is_file() and (FILE_NAME.fullmatch(path.name) or FILE_NAME.fullmatch(path.name[:-4])):
                    path.unlink(missing_ok=True)
            try:
                folder.rmdir()
            except OSError:
                log.warning("weather maps: %s holds other files and was left", folder.name)

    def _scan(self) -> dict[str, dict[str, set[int]]]:
        """What is on this PC already (in a worker thread): run -> layer -> forecast hours."""
        found: dict[str, dict[str, set[int]]] = {}
        if not self.folder.is_dir():
            return found
        for folder in self.folder.iterdir():
            if not folder.is_dir() or not RUN_NAME.fullmatch(folder.name):
                continue
            for path in folder.iterdir():
                match = FILE_NAME.fullmatch(path.name)
                if not match or not path.is_file() or path.stat().st_size != HEADER_SIZE + WIDTH * HEIGHT:
                    continue
                with path.open("rb") as file:
                    head = read_header(file.read(HEADER_SIZE))
                if head is None or head["layer"] != match.group(1) or head["hour"] != int(match.group(2)):
                    continue
                found.setdefault(folder.name, {}).setdefault(match.group(1), set()).add(int(match.group(2)))
        return found

    def _saved_fetched(self, run: str) -> float | None:
        newest = None
        for layer, hours in self._saved.get(run, {}).items():
            for hour in hours:
                try:
                    with (self.folder / run / f"{layer}-{hour:03d}.bin").open("rb") as file:
                        head = read_header(file.read(HEADER_SIZE))
                except OSError:
                    continue
                if head and (newest is None or head["fetched"] > newest):
                    newest = head["fetched"]
        return newest

    async def _grid(self, run: str, layer: str, hour: int) -> bytes | None:
        key = (run, layer, hour)
        grid = self._grids.get(key)
        if grid is None:
            path = self.folder / run / f"{layer}-{hour:03d}.bin"
            try:
                data = await asyncio.to_thread(path.read_bytes)
            except OSError:
                return None
            if len(data) != HEADER_SIZE + WIDTH * HEIGHT:
                return None
            grid = data[HEADER_SIZE:]
            self._remember(run, layer, hour, grid)
        return grid

    async def _get(self, url: str, span: tuple[int, int | None] | None, most: int) -> bytes:
        """One GET, with a byte range when `span` is given. Raises SourceError (NotThere for a 404)."""
        parts = urlsplit(url)
        local = parts.hostname == "127.0.0.1"
        if parts.scheme != "https" and not (local and parts.scheme == "http"):
            raise SourceError("the address is not https")
        if parts.hostname != self._host:
            raise SourceError("that host is not NOAA's")
        if self._session is None:
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        headers = {"User-Agent": PLAIN_USER_AGENT, "Accept-Encoding": "identity"}
        wanted = None
        if span is not None:
            first, last = span
            headers["Range"] = f"bytes={first}-" if last is None else f"bytes={first}-{last}"
            wanted = None if last is None else last - first + 1
            if wanted is not None and (wanted <= 0 or wanted > most):
                raise SourceError("the field is larger than expected")
        self.requests.append((url, headers.get("Range")))
        timeout = aiohttp.ClientTimeout(total=REQUEST_SECONDS)
        try:
            async with self._session.get(url, headers=headers, timeout=timeout, allow_redirects=False) as answer:
                if answer.status == 404:
                    raise NotThere("NOAA has no such file yet")
                if answer.status in (429, 503):
                    raise Busy(_retry_after(answer.headers.get("Retry-After")))
                if answer.status != (200 if span is None else 206):
                    refused = SourceError(f"NOAA answered HTTP {answer.status}")
                    refused.status = answer.status
                    raise refused
                parts_read, size = [], 0
                async for chunk in answer.content.iter_chunked(64 * 1024):
                    size += len(chunk)
                    if size > most:
                        raise SourceError("NOAA's answer is larger than expected")
                    parts_read.append(chunk)
                data = b"".join(parts_read)
        except asyncio.TimeoutError:
            raise SourceError("NOAA did not answer in time") from None
        except aiohttp.ClientError as error:
            raise SourceError(f"could not reach NOAA ({type(error).__name__})") from None
        if wanted is not None and len(data) != wanted:
            raise SourceError("NOAA sent a part of another size than asked")
        return data


class MadeUpWxMaps(WxMaps):
    """--source fake: made-up fields worked out from the place and the hour,
    for a made-up run 6 hours old, in memory only. Nothing is contacted and
    nothing is written."""

    id, label = "fake-gfs", "Test weather maps"
    credit = link = credit_detail = ""
    keeps_files = False

    async def _look(self) -> None:
        if not self.on:
            return
        now = self._clock()
        run = run_name(math.floor((now - 6 * HOUR) / (6 * HOUR)) * 6 * HOUR)
        if run != self._run:
            self._saved, self._grids = {}, {}
            self._use_run(run, fetched=now)
        hour = self._wanted_hour()
        for layer in LAYERS:
            if self._on[layer] and hour not in self._saved.get(run, {}).get(layer, ()):
                self._loading[layer] = hour
                grid = await asyncio.to_thread(made_up_field, layer, hour)
                self._loading[layer] = None
                self._remember(run, layer, hour, grid)
        self.state, self.detail = "live", ""
        self._changed()

    def _scan(self) -> dict:
        return {}

    def _remember(self, run: str, layer: str, hour: int, grid: bytes) -> None:
        # Every made-up field stays in memory (there is no file to read it back from).
        self._saved.setdefault(run, {}).setdefault(layer, set()).add(hour)
        self._grids[(run, layer, hour)] = grid

    async def _halt(self) -> None:
        grids = dict(self._grids)
        await super()._halt()
        self._grids = grids


def made_up_field(layer: str, hour: int) -> bytes:
    """A smooth made-up field: warm at the equator, cold at the poles, and bands
    of rain, both drifting east as the hours go on."""
    shift = hour * 2.5                                  # degrees east per forecast hour
    lons = [math.radians(-180.0 + column * 0.25 - shift) for column in range(WIDTH)]
    if layer == "temperature":
        waves = [math.sin(2 * lon) for lon in lons]
        rows = []
        for row in range(HEIGHT):
            lat = 90.0 - row * 0.25
            base = 30.0 - 0.75 * abs(lat)
            swing = 8.0 * math.cos(math.radians(lat))
            rows.append(bytes(temperature_byte(base + swing * wave) for wave in waves))
        return b"".join(rows)
    waves = [math.sin(3 * lon) for lon in lons]
    rows = []
    for row in range(HEIGHT):
        lat = 90.0 - row * 0.25
        band = math.cos(math.radians(lat * 4))
        rows.append(bytes(rain_byte(14.0 * band * wave - 1.5) for wave in waves) if band > 0 else bytes(WIDTH))
    return b"".join(rows)


class NoWxMaps(WxMaps):
    """--source none: the switches drive nothing."""

    listed = False
    keeps_files = False

    async def switch(self, layer: str, on: bool) -> None:
        if layer in self._on and self._on[layer] != on:
            self._on[layer] = on
            self._changed(now=True)


def make_wxmaps(choice: str, home: Path) -> WxMaps:
    """The weather maps for the --source flag: live, fake or none."""
    return {"live": WxMaps, "fake": MadeUpWxMaps}.get(choice, NoWxMaps)(home)

