"""The weather maps' pictures: forecast fields packed one byte per point, and
the 256-pixel map tiles made from them (docs/ARCHITECTURE.md, "Weather maps").

A field is 1440 x 721 bytes, rows from 90 N to 90 S, columns from 180 W
eastwards, 0.25 degrees apart. Byte 0 means "nothing to draw". Temperature
packs -60 to +50 degrees C into 1 to 255; rain packs 0.05 to 100 mm/h into 1
to 255 on a log scale.

A tile is a palette PNG: its 256 colours are the layer's colour table, so a
tile's pixels are just the packed bytes, worked out from the four nearest
forecast points. Plain Python and zlib: no picture library.
"""

import functools
import math
import struct
import zlib
from collections import OrderedDict

WIDTH, HEIGHT = 1440, 721
STEP = 0.25
TILE = 256
MAX_ZOOM = 5
LAYERS = ("temperature", "rain")

TEMPERATURE_LOW, TEMPERATURE_HIGH = -60.0, 50.0
RAIN_LOW, RAIN_HIGH = 0.05, 100.0
RAIN_SHOWN_FROM = 0.1                 # mm/h: less is see-through

# The colour tables (docs/ARCHITECTURE.md, "Weather maps", "The tiles"): value, colour, opacity 0..1.
TEMPERATURE_STOPS = (
    (-40, "#a35bd6", 1.0), (-30, "#6a52d9", 1.0), (-20, "#3b6fe0", 1.0), (-10, "#2fa6e6", 1.0),
    (0, "#3fcfc4", 1.0), (5, "#5cc97a", 1.0), (10, "#a9d94a", 1.0), (15, "#efd84a", 1.0),
    (20, "#f5ad3b", 1.0), (25, "#ef7a2e", 1.0), (30, "#de4a2a", 1.0), (40, "#a3172f", 1.0),
    (50, "#6b0a3d", 1.0),
)
RAIN_STOPS = (
    (0.1, "#7cc4ff", 0.5), (0.5, "#3d8bff", 0.8), (1, "#2563eb", 0.9), (2, "#16a34a", 1.0),
    (5, "#eab308", 1.0), (10, "#f97316", 1.0), (20, "#dc2626", 1.0), (50, "#c026d3", 1.0),
    (100, "#f0abfc", 1.0),
)
UNITS = {"temperature": "°C", "rain": "mm/h"}


# ------------------------------------------------------------------- packing

def temperature_byte(celsius: float) -> int:
    if celsius != celsius:                  # NaN
        return 0
    byte = 1 + round((celsius - TEMPERATURE_LOW) * 254.0 / (TEMPERATURE_HIGH - TEMPERATURE_LOW))
    return 1 if byte < 1 else 255 if byte > 255 else byte


def temperature_of(byte: int) -> float | None:
    if byte <= 0:
        return None
    return TEMPERATURE_LOW + (byte - 1) * (TEMPERATURE_HIGH - TEMPERATURE_LOW) / 254.0


_RAIN_SPAN = math.log(RAIN_HIGH / RAIN_LOW)


def rain_byte(mm_per_hour: float) -> int:
    if not mm_per_hour >= RAIN_LOW:         # also NaN
        return 0
    byte = 1 + round(math.log(mm_per_hour / RAIN_LOW) * 254.0 / _RAIN_SPAN)
    return 255 if byte > 255 else byte


def rain_of(byte: int) -> float | None:
    if byte <= 0:
        return None
    return RAIN_LOW * math.exp((byte - 1) * _RAIN_SPAN / 254.0)


def value_of(layer: str, byte: int) -> float | None:
    return temperature_of(byte) if layer == "temperature" else rain_of(byte)


def legend(layer: str) -> dict:
    stops = TEMPERATURE_STOPS if layer == "temperature" else RAIN_STOPS
    return {"unit": UNITS[layer], "stops": [[value, colour] for value, colour, _ in stops]}


# ------------------------------------------------------------------- colours

def _rgb(colour: str) -> tuple[int, int, int]:
    return int(colour[1:3], 16), int(colour[3:5], 16), int(colour[5:7], 16)


def _colour_at(stops, value: float) -> tuple[int, int, int, int]:
    if value <= stops[0][0]:
        r, g, b = _rgb(stops[0][1])
        return r, g, b, round(stops[0][2] * 255)
    for (low, low_colour, low_alpha), (high, high_colour, high_alpha) in zip(stops, stops[1:]):
        if value <= high:
            share = (value - low) / (high - low)
            a, b = _rgb(low_colour), _rgb(high_colour)
            mixed = tuple(round(x + (y - x) * share) for x, y in zip(a, b))
            return (*mixed, round((low_alpha + (high_alpha - low_alpha) * share) * 255))
    r, g, b = _rgb(stops[-1][1])
    return r, g, b, round(stops[-1][2] * 255)


def colour_table(layer: str) -> list[tuple[int, int, int, int]]:
    """The 256 colours (red, green, blue, opacity 0..255) of a layer's bytes."""
    table = [(0, 0, 0, 0)]
    for byte in range(1, 256):
        value = value_of(layer, byte)
        if layer == "rain" and value < RAIN_SHOWN_FROM * 0.98:     # (0.1 mm/h itself is drawn)
            table.append((0, 0, 0, 0))
        else:
            table.append(_colour_at(TEMPERATURE_STOPS if layer == "temperature" else RAIN_STOPS, value))
    return table


def _chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)


_PALETTES: dict[str, bytes] = {}


def _palette_chunks(layer: str) -> bytes:
    made = _PALETTES.get(layer)
    if made is None:
        table = colour_table(layer)
        made = (_chunk(b"PLTE", bytes(part for r, g, b, _ in table for part in (r, g, b)))
                + _chunk(b"tRNS", bytes(alpha for *_, alpha in table)))
        _PALETTES[layer] = made
    return made


def png(layer: str, rows: list[bytes]) -> bytes:
    """A palette PNG of the layer's colours, `rows` of equal length."""
    height, width = len(rows), len(rows[0])
    head = _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0))
    raw = b"".join(b"\x00" + row for row in rows)
    return (b"\x89PNG\r\n\x1a\n" + head + _palette_chunks(layer)
            + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b""))


# --------------------------------------------------------------------- tiles

def tile_ok(z: int, x: int, y: int) -> bool:
    return 0 <= z <= MAX_ZOOM and 0 <= x < (1 << z) and 0 <= y < (1 << z)


# The globe's tiles (asked for with ?globe=1; the flat map's are never changed).
# Web Mercator ends at 85.05 degrees: past it, on the globe, MapLibre draws the
# edge row of the top (bottom) tiles out to the pole, and the graphics card's
# smaller copies of a tile (mipmaps) mix the rows under the edge into it near
# the pole. So in the globe's tiles, from CAP_FROM degrees to the pole every
# pixel holds one value, the polar cap's (cap_byte), and from FADE_FROM to
# CAP_FROM the forecast fades smoothly into it, so that there is no hard ring
# (docs/ARCHITECTURE.md, "Globe").
CAP_FROM = 84.0
FADE_FROM = 80.0
_CAP_ROWS = math.floor((90.0 - CAP_FROM) / STEP) + 1      # rows 0..24 lie at 84 N or further north
# Rain: the cap is wet only where most of it (by area) is wet; else see-through, as any dry area.
CAP_WET_SHARE = 0.5


@functools.lru_cache(maxsize=6)
def cap_byte(layer: str, grid: bytes, north: bool) -> int:
    """The byte of the globe's polar cap, from CAP_FROM degrees to the pole.
    Temperature: the forecast's area-weighted mean of the points with data
    there (none: 0). Rain: see-through (0) unless at least CAP_WET_SHARE of
    the cap (by area) is wet (drawn: 0.1 mm/h or more); then the area-weighted
    mean rate, dry points counted as 0 mm/h."""
    total = weights = wet = 0.0
    for k in range(_CAP_ROWS):
        index = k if north else HEIGHT - 1 - k
        weight = math.cos(math.radians(90.0 - k * STEP))
        if weight <= 1e-9:
            continue                    # the pole itself is a point: no area
        line = grid[index * WIDTH:(index + 1) * WIDTH]
        if layer == "rain":
            rates = [rain_of(byte) or 0.0 for byte in line]
            total += weight * sum(rates)
            wet += weight * sum(1 for rate in rates if rate >= RAIN_SHOWN_FROM * 0.98)
            weights += weight * WIDTH
        else:
            values = [temperature_of(byte) for byte in line if byte]
            total += weight * sum(values)
            weights += weight * len(values)
    if weights == 0.0:
        return 0
    if layer == "rain" and wet / weights < CAP_WET_SHARE:
        return 0
    mean = total / weights
    return rain_byte(mean) if layer == "rain" else temperature_byte(mean)


def fade_share(lat: float) -> float:
    """How much of the cap's value a globe tile's pixel at `lat` takes: 0 nearer
    the equator than FADE_FROM, 1 from CAP_FROM to the pole, smooth between."""
    t = (abs(lat) - FADE_FROM) / (CAP_FROM - FADE_FROM)
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * (3.0 - 2.0 * t)


def _faded(layer: str, row: bytes, cap: int, share: float) -> bytes:
    """A row of the forecast faded `share` of the way into the cap's byte."""
    if layer == "rain":
        cap_rate = rain_of(cap) or 0.0
        return bytes(rain_byte((rain_of(byte) or 0.0) * (1.0 - share) + cap_rate * share) for byte in row)
    if cap == 0:
        return row                      # no cap value: the forecast as it is
    return bytes(int(byte + (cap - byte) * share + 0.5) if byte else (cap if share >= 0.5 else 0) for byte in row)


def tile_rows(grid: bytes, z: int, x: int, y: int, layer: str | None = None, globe: bool = False) -> list[bytes]:
    """The 256 rows of bytes of one tile, each pixel worked out from the four
    nearest points of the field (bilinear, across the 180 degree line too).
    With `layer` and `globe`, the globe's tile: from CAP_FROM degrees to a pole
    every pixel is the polar cap's (cap_byte), which MapLibre's globe draws out
    to the pole, and from FADE_FROM the forecast fades into it."""
    size = TILE << z
    columns_0, columns_1, column_share = [], [], []
    for px in range(TILE):
        lon = (x * TILE + px + 0.5) / size * 360.0 - 180.0
        column = (lon + 180.0) / STEP
        first = math.floor(column)
        columns_0.append(first % WIDTH)
        columns_1.append((first + 1) % WIDTH)
        column_share.append(column - first)
    across: dict[int, list[float]] = {}

    def row_at(index: int) -> list[float]:
        made = across.get(index)
        if made is None:
            line = grid[index * WIDTH:(index + 1) * WIDTH]
            made = [a + (b - a) * share for a, b, share in
                    zip(map(line.__getitem__, columns_0), map(line.__getitem__, columns_1), column_share)]
            across[index] = made
        return made

    rows = []
    for py in range(TILE):
        n = math.pi * (1.0 - 2.0 * (y * TILE + py + 0.5) / size)
        lat = math.degrees(math.atan(math.sinh(n)))
        capped = fade_share(lat) if globe and layer is not None else 0.0
        if capped >= 1.0:
            rows.append(bytes([cap_byte(layer, grid, lat > 0)]) * TILE)
            continue
        row = (90.0 - lat) / STEP
        first = min(max(math.floor(row), 0), HEIGHT - 1)
        share = min(max(row - first, 0.0), 1.0)
        upper, lower = row_at(first), row_at(min(first + 1, HEIGHT - 1))
        if share == 0.0:
            made = bytes([int(a + 0.5) for a in upper])
        else:
            made = bytes([int(a + (b - a) * share + 0.5) for a, b in zip(upper, lower)])
        if capped > 0.0:
            made = _faded(layer, made, cap_byte(layer, grid, lat > 0), capped)
        rows.append(made)
    return rows


def tile_png(layer: str, grid: bytes, z: int, x: int, y: int, globe: bool = False) -> bytes:
    """A tile of the flat map, or (`globe`) of the globe, with its polar caps."""
    return png(layer, tile_rows(grid, z, x, y, layer, globe))


class TileCache:
    """Tiles made lately, in memory only, at most `most` bytes of them."""

    def __init__(self, most: int = 32 * 1024 * 1024):
        self.most = most
        self.size = 0
        self._tiles: OrderedDict[tuple, bytes] = OrderedDict()

    def get(self, key: tuple) -> bytes | None:
        made = self._tiles.get(key)
        if made is not None:
            self._tiles.move_to_end(key)
        return made

    def put(self, key: tuple, made: bytes) -> None:
        old = self._tiles.pop(key, None)
        if old is not None:
            self.size -= len(old)
        self._tiles[key] = made
        self.size += len(made)
        while self.size > self.most and self._tiles:
            _, dropped = self._tiles.popitem(last=False)
            self.size -= len(dropped)

    def clear(self) -> None:
        self._tiles.clear()
        self.size = 0

    def drop_where(self, gone) -> None:
        """Forgets every tile whose key `gone(key)` is true."""
        for key in [key for key in self._tiles if gone(key)]:
            self.size -= len(self._tiles.pop(key))

    def __len__(self) -> int:
        return len(self._tiles)
