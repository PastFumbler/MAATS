"""Draw the app's icon, planitir.ico, with nothing but the Python standard library.

    python tools/make_icon.py                  writes planitir.ico next to run.py
    python tools/make_icon.py --out some.ico   writes it elsewhere

A simple mark in the app's dark operations-room colours: a luminous globe
ring on the dark panel, with one amber dot (a ship or plane on it). Each size
(16, 32, 48 and 256 pixels) is drawn on its own, so the small ones stay sharp,
and stored as a PNG inside the .ico (Windows Vista and later read that), which
keeps the file a few kilobytes. The same input always gives the same bytes.

To use another picture, replace planitir.ico with any .ico file of these sizes.
"""

import argparse
import math
import struct
import sys
import zlib
from pathlib import Path

SIZES = (16, 32, 48, 256)
OUT = Path(__file__).resolve().parent.parent / "planitir.ico"

PANEL = (9, 14, 22)           # --panel
EDGE = (58, 102, 148)         # --line-lit
RING = (110, 160, 214)        # between --line-lit and --focus
AMBER = (255, 184, 77)        # --accent


def _coverage(inside, x: float, y: float, step: float, samples: int) -> float:
    """How much of one pixel (corner x, y, side step) a shape covers, 0 to 1."""
    hits = 0
    for i in range(samples):
        for j in range(samples):
            if inside(x + (i + 0.5) * step / samples, y + (j + 0.5) * step / samples):
                hits += 1
    return hits / (samples * samples)


def _shapes(size: int):
    """The mark's parts, back to front: (colour, test(x, y) in 0..1 units)."""
    # Lines are never thinner than about one pixel, so 16 px stays readable.
    line = max(0.055, 1.1 / size)
    corner = 0.2
    ring_r = 0.30

    def panel(x, y):
        # A rounded square filling the whole icon.
        dx = max(corner - x, x - (1 - corner), 0)
        dy = max(corner - y, y - (1 - corner), 0)
        return dx * dx + dy * dy <= corner * corner

    def border(x, y):
        inset = max(0.022, 0.8 / size)
        c = corner - inset
        dx = max(corner - x, x - (1 - corner), 0)
        dy = max(corner - y, y - (1 - corner), 0)
        outside_inner = (dx * dx + dy * dy > c * c) if (dx or dy) else (
            min(x, y, 1 - x, 1 - y) < inset)
        return panel(x, y) and outside_inner

    def ring(x, y):
        r = math.hypot(x - 0.5, y - 0.5)
        return abs(r - ring_r) <= line / 2

    def equator(x, y):
        return abs(y - 0.5) <= line / 3 and abs(x - 0.5) <= ring_r

    def meridian(x, y):
        # An upright ellipse inside the ring: the globe's curve. Its distance
        # from the point is about |f| / |gradient of f|.
        a, b = ring_r * 0.45, ring_r
        dx, dy = x - 0.5, y - 0.5
        f = dx * dx / (a * a) + dy * dy / (b * b) - 1
        gradient = 2 * math.hypot(dx / (a * a), dy / (b * b))
        return gradient > 0 and abs(f) / gradient <= line / 3

    dot_x = 0.5 + ring_r * math.cos(math.radians(-40))
    dot_y = 0.5 + ring_r * math.sin(math.radians(-40))
    dot_r = max(0.095, 1.6 / size)

    def dot_halo(x, y):
        return math.hypot(x - dot_x, y - dot_y) <= dot_r + line * 0.9

    def dot(x, y):
        return math.hypot(x - dot_x, y - dot_y) <= dot_r

    parts = [(PANEL, panel), (EDGE, border), (RING, ring)]
    if size >= 32:
        parts += [(EDGE, equator), (EDGE, meridian)]
    parts += [(PANEL, dot_halo), (AMBER, dot)]
    return parts


def draw(size: int) -> bytes:
    """The picture at one size, as rows of RGBA bytes (top row first)."""
    # Fewer samples on the big one: softer edges would only make the file bigger.
    samples = 4 if size <= 48 else 2
    step = 1 / size
    parts = _shapes(size)
    rows = bytearray()
    for py in range(size):
        for px in range(size):
            x, y = px * step, py * step
            colour, alpha = (0.0, 0.0, 0.0), 0.0
            for paint, inside in parts:
                cover = _coverage(inside, x, y, step, samples)
                if cover <= 0:
                    continue
                # "over": the new part on top of what is there.
                new_alpha = cover + alpha * (1 - cover)
                colour = tuple((p * cover + c * alpha * (1 - cover)) / new_alpha
                               for p, c in zip(paint, colour))
                alpha = new_alpha
            rows += bytes((round(colour[0]), round(colour[1]), round(colour[2]), round(alpha * 255)))
    return bytes(rows)


def _png(size: int, rgba: bytes) -> bytes:
    """A PNG file of the picture: each row with the filter that packs it best."""
    stride = size * 4
    raw = bytearray()
    previous = bytes(stride)
    for row_at in range(size):
        row = rgba[row_at * stride:(row_at + 1) * stride]
        candidates = []
        for kind in range(5):
            out = bytearray([kind])
            for i in range(stride):
                left = row[i - 4] if i >= 4 else 0
                up = previous[i]
                corner = previous[i - 4] if i >= 4 else 0
                if kind == 0:
                    guess = 0
                elif kind == 1:
                    guess = left
                elif kind == 2:
                    guess = up
                elif kind == 3:
                    guess = (left + up) // 2
                else:
                    p = left + up - corner
                    pa, pb, pc = abs(p - left), abs(p - up), abs(p - corner)
                    guess = left if pa <= pb and pa <= pc else up if pb <= pc else corner
                out.append((row[i] - guess) & 0xFF)
            candidates.append(out)
        raw += min(candidates, key=lambda out: sum(v if v < 128 else 256 - v for v in out[1:]))
        previous = row

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + chunk(b"IEND", b""))


def make_icon() -> bytes:
    """The whole .ico file: a directory of the sizes, then one PNG each."""
    images = [_png(size, draw(size)) for size in SIZES]
    head = struct.pack("<HHH", 0, 1, len(images))
    offset = len(head) + 16 * len(images)
    entries = bytearray()
    for size, image in zip(SIZES, images):
        side = 0 if size >= 256 else size       # 0 means 256 in an .ico directory
        entries += struct.pack("<BBBBHHII", side, side, 0, 0, 1, 32, len(image), offset)
        offset += len(image)
    return head + bytes(entries) + b"".join(images)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Draw planitir.ico, the app's icon.")
    parser.add_argument("--out", type=Path, default=OUT, help=f"where to write it (default: {OUT.name} next to run.py)")
    args = parser.parse_args(argv)
    data = make_icon()
    args.out.write_bytes(data)
    print(f"Wrote {args.out} ({len(data):,} bytes, sizes {', '.join(map(str, SIZES))})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
