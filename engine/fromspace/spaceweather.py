"""Aurora and space weather (docs/ARCHITECTURE.md, "From satellites", "Aurora
and radio fade"): NOAA SWPC's OVATION aurora forecast drawn as a soft shading,
the NOAA scales (radio blackout R, solar radiation S, geomagnetic storm G) and
the planetary Kp; and, as an option of the layer, D-RAP: where long-range
(shortwave) radio may fade, by the highest frequency 1 dB absorption reaches.

Every 10 minutes while the layer is on, with conditional requests (ETag,
Last-Modified) to services.swpc.noaa.gov:

    /json/ovation_aurora_latest.json      "Observation Time", "Forecast Time", "coordinates": [[lon 0..359, lat, %], ...]
    /products/noaa-scales.json            "0": {"R": {"Scale", "Text"}, "S": {...}, "G": {...}}  ("Scale": int, text or null)
    /json/planetary_k_index_1m.json       the newest "estimated_kp" (else "kp_index") and its "time_tag"
    /text/drap_global_frequencies.txt     only while the option is on (the radio fade)

The grids become tiles in a worker thread (gridtiles.py), zoom 4 at most,
kept in memory by their stamp (the forecast time and a short check of the
numbers, so that new numbers never reuse old tiles).
"""

import asyncio
import json
import logging
import re
import time
import zlib
from array import array

from ..cameras.base import Busy, SourceError
from ..wxtiles import TileCache
from .feed import Feed, Trouble
from .gridtiles import Grid, Palette, tile_png
from .times import iso_epoch, stamp12

log = logging.getLogger(__name__)

SWPC = "https://services.swpc.noaa.gov"
OVATION = f"{SWPC}/json/ovation_aurora_latest.json"
SCALES = f"{SWPC}/products/noaa-scales.json"
KP = f"{SWPC}/json/planetary_k_index_1m.json"
DRAP = f"{SWPC}/text/drap_global_frequencies.txt"
MAX_ZOOM = 4
JSON_MOST = 6 * 1024 * 1024
DRAP_MOST = 1024 * 1024
DRAP_ROWS_LEAST = 10
TILES_MOST = 16 * 1024 * 1024
STAMP_FORM = r"\d{12}-[0-9a-f]{8}"
FADE = (80.0, 85.0)
RADIO_UNREAD = "The radio map could not be read."

# The colours (percent or MHz, colour, opacity 0..1). The window's legend has the same numbers
# (window/src/fromspacelogic.ts, AURORA_STEPS and RADIO_STEPS; a test checks they agree).
AURORA_STOPS = ((10, "#46dc78", 0.25), (30, "#3ce66e", 0.45), (50, "#b4e646", 0.55), (70, "#f0b43c", 0.62),
                (90, "#eb5046", 0.70))
RADIO_STOPS = ((1, "#b89cf0", 0.25), (5, "#9a6ff0", 0.40), (10, "#7d4ae6", 0.50), (20, "#5a28c8", 0.60),
               (30, "#3c148c", 0.65))
AURORA_PALETTE = Palette(AURORA_STOPS)
RADIO_PALETTE = Palette(RADIO_STOPS)


def tile_ok(z: int, x: int, y: int) -> bool:
    return 0 <= z <= MAX_ZOOM and 0 <= x < (1 << z) and 0 <= y < (1 << z)


def _json(body: bytes):
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise SourceError("not JSON") from None


def _number(value) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if value == value else None
    if isinstance(value, str):
        try:
            made = float(value.strip())
        except ValueError:
            return None
        return made if made == made else None
    return None


def _when(value) -> int | None:
    if isinstance(value, str):
        return iso_epoch(value.strip())
    return None


def _stamp(when: float | None, grid: Grid) -> str:
    return f"{stamp12(when)}-{zlib.crc32(grid.values.tobytes()) & 0xFFFFFFFF:08x}"


# ------------------------------------------------------------------- readers

def read_ovation(body: bytes) -> tuple[int | None, int | None, Grid]:
    """(observed, forecast, a 360 x 181 grid of percent from 180 W and 90 N); longitudes 180..359 are
    taken as -180..-1. Raises SourceError."""
    made = _json(body)
    if not isinstance(made, dict) or not isinstance(made.get("coordinates"), list):
        raise SourceError("the aurora forecast has no coordinates")
    values = array("f", bytes(4 * 360 * 181))
    for point in made["coordinates"]:
        if not isinstance(point, (list, tuple)) or len(point) < 3:
            continue
        lon, lat, chance = (_number(part) for part in point[:3])
        if lon is None or lat is None or chance is None or not -90 <= lat <= 90:
            continue
        lon = ((lon + 180.0) % 360.0) - 180.0
        column = int(round(lon + 180.0)) % 360
        row = int(round(90.0 - lat))
        values[row * 360 + column] = max(0.0, min(chance, 100.0))
    grid = Grid(360, 181, -180.0, 90.0, 1.0, 1.0, values)
    return _when(made.get("Observation Time")), _when(made.get("Forecast Time")), grid


def _scale(value) -> int:
    text = str(value).strip() if value is not None else ""
    return int(text) if text.isdigit() and 0 <= int(text) <= 5 else 0


def read_scales(body: bytes) -> dict:
    """{"R": {"scale": 0..5, "text": str}, "S": ..., "G": ...} of now (key "0"). Raises SourceError."""
    made = _json(body)
    now = made.get("0") if isinstance(made, dict) else None
    if not isinstance(now, dict):
        raise SourceError("the NOAA scales have no current entry")
    scales = {}
    for key in ("R", "S", "G"):
        part = now.get(key) if isinstance(now.get(key), dict) else {}
        text = part.get("Text")
        scales[key] = {"scale": _scale(part.get("Scale")), "text": text.strip()[:40] if isinstance(text, str) else ""}
    return scales


def read_kp(body: bytes) -> tuple[float | None, int | None]:
    """(the newest planetary Kp, its time), from a list of objects or a list of lists (the first the names)."""
    made = _json(body)
    if not isinstance(made, list) or not made:
        return None, None
    rows = made
    if isinstance(made[0], list):
        names = [str(name) for name in made[0]]
        rows = [dict(zip(names, row)) for row in made[1:] if isinstance(row, list)]
    best = (None, None)
    for row in rows:
        if not isinstance(row, dict):
            continue
        when = _when(row.get("time_tag"))
        kp = _number(row.get("estimated_kp"))
        if kp is None:
            kp = _number(row.get("kp_index"))
        if when is None or kp is None or not 0 <= kp <= 9:
            continue
        if best[1] is None or when >= best[1]:
            best = (round(kp, 2), when)
    return best


_VALID_AT = re.compile(r"Product\s+Valid\s+At\s*:\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})", re.I)
_DASHES = re.compile(r"[-\s]*")


def read_drap(text: str, least: int = DRAP_ROWS_LEAST) -> tuple[Grid, int | None, int, float]:
    """(grid of MHz, product time or None, rows skipped, the highest MHz) from D-RAP's global text. The steps
    are worked out from the file. Raises Trouble when fewer than `least` rows can be read."""
    valid_at = None
    header: list[float] | None = None
    rows: dict[float, list[float]] = {}
    skipped = 0
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            found = _VALID_AT.search(stripped)
            if found:
                valid_at = iso_epoch(f"{found.group(1)}T{found.group(2)}")
            continue
        if _DASHES.fullmatch(stripped):
            continue
        items = line.replace("|", " ").split()
        try:
            numbers = [float(item) for item in items]
        except ValueError:
            if header is not None:
                skipped += 1
            continue
        if header is None:
            if "|" not in line and len(numbers) >= 2:
                header = numbers
            continue
        if len(numbers) != len(header) + 1:
            skipped += 1
            continue
        rows[numbers[0]] = numbers[1:]
    if header is None or len(rows) < least:
        raise Trouble(RADIO_UNREAD)
    lats = sorted(rows, reverse=True)
    lon_step = header[1] - header[0]
    lat_step = min(a - b for a, b in zip(lats, lats[1:]))
    if lon_step <= 0 or lat_step <= 0:
        raise Trouble(RADIO_UNREAD)
    north, south = lats[0], lats[-1]
    height = int(round((north - south) / lat_step)) + 1
    width = len(header)
    values = array("f", bytes(4 * width * height))
    top = 0.0
    for lat, numbers in rows.items():
        row = int(round((north - lat) / lat_step))
        for column, value in enumerate(numbers):
            value = max(0.0, value)
            values[row * width + column] = value
            top = max(top, value)
    return Grid(width, height, header[0], north, lon_step, lat_step, values), valid_at, skipped, round(top, 1)


# ------------------------------------------------------------------- tiles

class GridTiles:
    """The tiles of the grids of the current and the previous stamp, made in a worker thread, kept in memory."""

    def __init__(self, palette: Palette):
        self.palette = palette
        self.grids: dict[str, Grid] = {}
        self.stamp: str | None = None
        self.cache = TileCache(TILES_MOST)
        self._fetching: dict[tuple, asyncio.Future] = {}
        self.made = 0                                  # tiles drawn (the tests)

    def put(self, stamp: str, grid: Grid) -> bool:
        if stamp == self.stamp:
            return False
        keep = {stamp, self.stamp}
        self.grids = {key: value for key, value in self.grids.items() if key in keep}
        self.grids[stamp] = grid
        self.stamp = stamp
        self.cache.drop_where(lambda key: key[0] not in keep)
        return True

    async def tile(self, stamp: str, z: int, x: int, y: int) -> bytes | None:
        grid = self.grids.get(stamp)
        if grid is None or not tile_ok(z, x, y):
            return None
        key = (stamp, z, x, y)
        made = self.cache.get(key)
        if made is not None:
            return made
        waiting = self._fetching.get(key)
        if waiting is not None:
            return await asyncio.shield(waiting)
        future = asyncio.get_running_loop().create_future()
        self._fetching[key] = future
        try:
            self.made += 1
            made = await asyncio.to_thread(tile_png, grid, z, x, y, self.palette, FADE)
            self.cache.put(key, made)
            future.set_result(made)
            return made
        except BaseException as error:
            future.set_exception(error)
            future.exception()
            raise
        finally:
            self._fetching.pop(key, None)

    def clear(self) -> None:
        self.cache.clear()


# ------------------------------------------------------------------- feeds

class Aurora(Feed):
    name = "aurora"
    cadence = 600.0

    def __init__(self, net, clock=time.time):
        super().__init__(net, clock)
        self.observed: int | None = None
        self.forecast: int | None = None
        self.scales: dict | None = None
        self.kp: float | None = None
        self.kp_time: int | None = None
        self.tiles = GridTiles(AURORA_PALETTE)
        self._marks: dict[str, tuple] = {}             # url -> (etag, last-modified)

    async def _ask(self, url: str):
        etag, modified = self._marks.get(url, (None, None))
        return await self.net.get_text(url, etag, modified, most=JSON_MOST, accept="application/json")

    def _keep(self, url: str, answer) -> None:
        """The marks of an answer read well: only then may the next ask be conditional (a body that
        could not be read is asked for whole again, never confirmed by a 304)."""
        self._marks[url] = (answer.etag, answer.modified)

    async def fetch(self) -> bool:
        moved = False
        answer = await self._ask(OVATION)
        if answer.changed:
            observed, forecast, grid = await asyncio.to_thread(read_ovation, answer.body)   # off the event loop
            self._keep(OVATION, answer)
            moved |= self.tiles.put(_stamp(forecast, grid), grid)
            moved |= (observed, forecast) != (self.observed, self.forecast)
            self.observed, self.forecast = observed, forecast
        # The scales and Kp are a line of words: a failure there keeps the last known (or none).
        for url in (SCALES, KP):
            try:
                answer = await self._ask(url)
            except Busy:
                raise
            except SourceError as error:
                if isinstance(error, Trouble):
                    raise
                log.info("from satellites: %s could not be read (%s)", url.rsplit("/", 1)[-1], error)
                continue
            if not answer.changed:
                continue
            try:
                if url == SCALES:
                    scales = read_scales(answer.body)
                    self._keep(url, answer)
                    moved |= scales != self.scales
                    self.scales = scales
                else:
                    kp, kp_time = read_kp(answer.body)
                    if kp is not None:
                        self._keep(url, answer)
                        moved |= (kp, kp_time) != (self.kp, self.kp_time)
                        self.kp, self.kp_time = kp, kp_time
            except SourceError as error:
                log.info("from satellites: %s could not be read (%s)", url.rsplit("/", 1)[-1], error)
        return moved

    def answer(self, radio: dict) -> dict:
        if not self.on:
            return {"on": False}
        shown = self.tiles.stamp is not None and not self.stale
        return {
            "on": True, "loading": self.loading,
            "tiles": f"/space/aurora/{self.tiles.stamp}/{{z}}/{{x}}/{{y}}.png" if shown else None,
            "maxzoom": MAX_ZOOM, "observed": self.observed, "forecast": self.forecast,
            "scales": self.scales, "kp": self.kp, "kp_time": self.kp_time,
            "trouble": self.trouble, "retry_at": int(self.retry_at) if self.retry_at else None,
            "fetched": int(self.fetched) if self.fetched else None, "radio": radio,
        }

    def age(self) -> int | None:
        return max(0, int(self._clock() - self.fetched)) if self.on and self.fetched else None

    async def close(self) -> None:
        await super().close()
        self.tiles.clear()


class Radio(Feed):
    """D-RAP, the radio fade: on only while the Aurora layer is on AND its option is."""

    name = "radio"
    cadence = 600.0

    def __init__(self, net, clock=time.time):
        super().__init__(net, clock)
        self.time: int | None = None
        self.top_mhz: float | None = None
        self.skipped = 0
        self.tiles = GridTiles(RADIO_PALETTE)
        self._mark: tuple = (None, None)

    async def fetch(self) -> bool:
        answer = await self.net.get_text(DRAP, *self._mark, most=DRAP_MOST, accept="text/plain")
        if not answer.changed:
            return False
        grid, valid_at, skipped, top = read_drap(answer.body.decode("utf-8", "replace"))
        self._mark = (answer.etag, answer.modified)
        when = valid_at or _when_http(answer.modified) or int(self._clock())
        moved = self.tiles.put(_stamp(when, grid), grid) or (when, top) != (self.time, self.top_mhz)
        self.time, self.top_mhz, self.skipped = when, top, skipped
        return moved

    def answer(self) -> dict:
        if not self.on:
            return {"on": False}
        shown = self.tiles.stamp is not None and not self.stale
        return {
            "on": True, "loading": self.loading,
            "tiles": f"/space/radio/{self.tiles.stamp}/{{z}}/{{x}}/{{y}}.png" if shown else None,
            "maxzoom": MAX_ZOOM, "time": self.time if shown else None,
            "top_mhz": self.top_mhz if shown else None, "trouble": self.trouble,
        }

    async def close(self) -> None:
        await super().close()
        self.tiles.clear()


def _when_http(value: str | None) -> int | None:
    """Seconds since 1970 of an HTTP date (Last-Modified), or None."""
    if not value:
        return None
    from email.utils import parsedate_to_datetime
    try:
        return int(parsedate_to_datetime(value).timestamp())
    except (TypeError, ValueError, IndexError):
        return None

