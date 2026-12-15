"""Map tiles made from a grid of numbers by latitude and longitude: the aurora's
chance and the radio fade's frequencies (docs/ARCHITECTURE.md, "From
satellites", "Aurora and radio fade").

A tile is a 256-pixel palette PNG in Web Mercator: each pixel's number is
worked out from the four nearest grid points (bilinear, round the 180 degree
line when the grid goes all the way round), then coloured by the palette's
stops; below the first stop it is see-through. Plain Python and zlib, as
engine/wxtiles.py: callers run it in a worker thread (asyncio.to_thread),
never on the engine's event loop.
"""

import math
import struct
import zlib
from array import array
from dataclasses import dataclass

from ..wxtiles import _chunk, _colour_at

TILE = 256


@dataclass
class Grid:
    """`width` x `height` numbers, row by row from `north` southwards, column by column from `west` eastwards."""
    width: int
    height: int
    west: float
    north: float
    lon_step: float
    lat_step: float
    values: array

    @property
    def wraps(self) -> bool:
        """The grid goes all the way round the earth: its last column meets its first."""
        return abs(self.width * self.lon_step - 360.0) < 1e-6

    def value_at(self, lon: float, lat: float) -> float:
        """The nearest point's number (for the tests and the panel)."""
        column = round((lon - self.west) / self.lon_step)
        column = column % self.width if self.wraps else min(max(column, 0), self.width - 1)
        row = min(max(round((self.north - lat) / self.lat_step), 0), self.height - 1)
        return self.values[row * self.width + column]


class Palette:
    """A colour table from stops (value, "#rrggbb", opacity 0..1): byte 0 is see-through, bytes 1..255
    span the first stop to the last."""

    def __init__(self, stops):
        self.stops = tuple(stops)
        self.low, self.high = float(self.stops[0][0]), float(self.stops[-1][0])
        table = [(0, 0, 0, 0)]
        for byte in range(1, 256):
            table.append(_colour_at(self.stops, self.low + (byte - 1) * (self.high - self.low) / 254.0))
        self.table = table
        self.chunks = (_chunk(b"PLTE", bytes(part for r, g, b, _ in table for part in (r, g, b)))
                       + _chunk(b"tRNS", bytes(alpha for *_, alpha in table)))

    def byte(self, value: float) -> int:
        if not value >= self.low:            # (NaN too)
            return 0
        made = 1 + int((value - self.low) * 254.0 / (self.high - self.low) + 0.5)
        return 255 if made > 255 else made


def _png(chunks: bytes, rows: list[bytes]) -> bytes:
    height, width = len(rows), len(rows[0])
    head = _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0))
    raw = b"".join(b"\x00" + row for row in rows)
    return b"\x89PNG\r\n\x1a\n" + head + chunks + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")


# One see-through 256 x 256 tile, made once: every tile with nothing to draw is this one.
EMPTY_PNG = _png(_chunk(b"PLTE", b"\x00\x00\x00") + _chunk(b"tRNS", b"\x00"), [bytes(TILE)] * TILE)


def fade_share(lat: float, fade: tuple[float, float] | None) -> float:
    """1 nearer the equator than fade[0], 0 from fade[1] to the pole, straight between."""
    if fade is None:
        return 1.0
    near, far = fade
    away = abs(lat)
    if away <= near:
        return 1.0
    if away >= far:
        return 0.0
    return (far - away) / (far - near)


def tile_png(grid: Grid, z: int, x: int, y: int, palette: Palette, fade: tuple[float, float] | None = (80.0, 85.0),
             size: int = TILE) -> bytes:
    """One tile of the grid, or EMPTY_PNG when nothing in it reaches the palette's first stop."""
    span = size << z
    width = grid.width
    columns_0, columns_1, shares = [], [], []
    for px in range(size):
        lon = (x * size + px + 0.5) / span * 360.0 - 180.0
        column = (lon - grid.west) / grid.lon_step
        if grid.wraps:
            first = math.floor(column)
            columns_0.append(first % width)
            columns_1.append((first + 1) % width)
            shares.append(column - first)
        elif column <= 0.0:
            columns_0.append(0), columns_1.append(0), shares.append(0.0)
        elif column >= width - 1:
            columns_0.append(width - 1), columns_1.append(width - 1), shares.append(0.0)
        else:
            first = math.floor(column)
            columns_0.append(first), columns_1.append(first + 1), shares.append(column - first)
    across: dict[int, list[float]] = {}

    def row_at(index: int) -> list[float]:
        made = across.get(index)
        if made is None:
            line = grid.values[index * width:(index + 1) * width]
            made = [a + (b - a) * share for a, b, share in
                    zip(map(line.__getitem__, columns_0), map(line.__getitem__, columns_1), shares)]
            across[index] = made
        return made

    low = palette.low
    blank = bytes(size)
    rows, drawn = [], False
    for py in range(size):
        n = math.pi * (1.0 - 2.0 * (y * size + py + 0.5) / span)
        lat = math.degrees(math.atan(math.sinh(n)))
        keep = fade_share(lat, fade)
        if keep <= 0.0:
            rows.append(blank)
            continue
        row = (grid.north - lat) / grid.lat_step
        first = min(max(math.floor(row), 0), grid.height - 1)
        share = min(max(row - first, 0.0), 1.0)
        upper, lower = row_at(first), row_at(min(first + 1, grid.height - 1))
        values = [(a + (b - a) * share) * keep for a, b in zip(upper, lower)]
        if max(values) < low:
            rows.append(blank)
            continue
        drawn = True
        rows.append(bytes(map(palette.byte, values)))
    if not drawn:
        return EMPTY_PNG
    return _png(palette.chunks, rows)
