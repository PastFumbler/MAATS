"""Makes the Moon's pictures for the globe (docs/ARCHITECTURE.md, "The Moon"):
window/textures/moon-2k.webp and moon-4k.webp (its colours) and
moon-relief-2k.webp (its hills and craters, as a normal map), from NASA's
Scientific Visualization Studio "CGI Moon Kit" (https://svs.gsfc.nasa.gov/4720/),
which is in the public domain.

Only for the people who keep the repository: the app never runs it and never
fetches anything. Download two files of the kit by hand:

    https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_16bit_srgb_4k.tif
        (the LRO LROC WAC colour mosaic, 4096 x 2048, 16-bit sRGB, 59 MB)
    https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/ldem_16_uint.tif
        (the LOLA elevation, 5760 x 2880, 16-bit, half-metres, 32 MB)

then run, from the repository folder, with a Python that has Pillow, numpy,
tifffile and imagecodecs (Pillow cannot open a 16-bit colour TIFF; tifffile
and imagecodecs are for this script only and are not in the app's
requirements: "pip install tifffile imagecodecs" into a Python of your own):

    python tools\\make_moon.py <lroc_color_16bit_srgb_4k.tif> <ldem_16_uint.tif>

and look at the pictures before keeping them.

What it writes (every map is a plain longitude-latitude grid, longitude 0 in
the middle, east to the right, north at the top, as the kit's):
- moon-4k.webp: the colours, 4096 x 2048, made 8-bit, WebP quality 80;
- moon-2k.webp: the same, 2048 x 1024;
- moon-relief-2k.webp: 2048 x 1024, each pixel the direction the ground faces
  there (east, north and up, each 0 to 255 for -1 to 1), worked out from the
  heights with the slopes made RELIEF times steeper than true, so that the
  hills and crater rims show along the line between day and night; WebP
  quality RELIEF_QUALITY. Within 5 degrees of a pole, where the grid's
  columns crowd together, it fades to flat.

The left and right edges of each map meet at 180 degrees: every shrinking
wraps round there, so that no line shows where they meet.

The last line is SUCCESS or FAILED: <reason>.
"""

import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "window" / "textures"
MOON_RADIUS_M = 1_737_400.0
# How much steeper than true the slopes are drawn: at 5 km a pixel true slopes look flat.
RELIEF = 3.0
COLOUR_QUALITY = 80
RELIEF_QUALITY = 82
# Columns taken from the other edge before a shrink, so that it wraps round at 180 degrees.
WRAP = 64


def shrink(image, width, height):
    """A picture made smaller with Lanczos, wrapping round at its left and right edges."""
    from PIL import Image

    source_width, source_height = image.size
    # A whole number of source columns that is also a whole number of new ones, so that the edges line up.
    unit = source_width // math.gcd(source_width, width)
    pad = unit * math.ceil(WRAP / unit)
    padded = Image.new(image.mode, (source_width + 2 * pad, source_height))
    padded.paste(image.crop((source_width - pad, 0, source_width, source_height)), (0, 0))
    padded.paste(image, (pad, 0))
    padded.paste(image.crop((0, 0, pad, source_height)), (source_width + pad, 0))
    left = pad * width // source_width
    wide = padded.resize((width + 2 * left, height), Image.Resampling.LANCZOS)
    return wide.crop((left, 0, left + width, height))


def colours(path: Path) -> list[Path]:
    import numpy as np
    import tifffile
    from PIL import Image

    data = tifffile.imread(path)
    if data.ndim != 3 or data.shape[2] < 3 or data.shape[1] != 2 * data.shape[0]:
        raise ValueError(f"{path.name} is not a 2:1 colour map ({data.shape})")
    if data.dtype == np.uint16:
        data = np.round(data[:, :, :3].astype(np.float64) / 257.0).astype(np.uint8)
    elif data.dtype != np.uint8:
        raise ValueError(f"{path.name} has samples of {data.dtype}")
    full = Image.fromarray(data[:, :, :3], "RGB")
    written = []
    for width, name in ((4096, "moon-4k.webp"), (2048, "moon-2k.webp")):
        picture = full if full.size == (width, width // 2) else shrink(full, width, width // 2)
        target = OUT / name
        picture.save(target, "WEBP", quality=COLOUR_QUALITY, method=6)
        written.append(target)
    return written


def relief(path: Path) -> Path:
    import numpy as np
    import tifffile
    from PIL import Image

    heights = tifffile.imread(path)
    if heights.ndim != 2 or heights.shape[1] != 2 * heights.shape[0]:
        raise ValueError(f"{path.name} is not a 2:1 height map ({heights.shape})")
    # Half-metres (offset by 20,000, which a slope does not see), shrunk to the size drawn.
    metres = Image.fromarray(heights.astype(np.float32) * 0.5, "F")
    width, height = 2048, 1024
    small = np.asarray(shrink(metres, width, height), dtype=np.float64)
    # The ground's slope east and north at each pixel's middle (metres per metre).
    lat = (0.5 - (np.arange(height) + 0.5) / height) * np.pi
    step_north = np.pi * MOON_RADIUS_M / height
    step_east = 2 * np.pi * MOON_RADIUS_M * np.maximum(np.cos(lat), 0.02) / width
    east = (np.roll(small, -1, axis=1) - np.roll(small, 1, axis=1)) / (2 * step_east[:, None])
    above = np.vstack([small[:1], small[:-1]])
    below = np.vstack([small[1:], small[-1:]])
    north = (above - below) / (2 * step_north)
    # Within 5 degrees of a pole the grid's columns crowd together: the relief fades out there.
    steep = RELIEF * np.clip((np.pi / 2 - np.abs(lat)) / np.radians(5), 0, 1)[:, None]
    nx, ny, nz = -steep * east, -steep * north, np.ones_like(small)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([nx / length, ny / length, nz / length], axis=2)
    pixels = np.clip(np.round((rgb * 0.5 + 0.5) * 255), 0, 255).astype(np.uint8)
    target = OUT / "moon-relief-2k.webp"
    Image.fromarray(pixels, "RGB").save(target, "WEBP", quality=RELIEF_QUALITY, method=6)
    return target


def main(colour_path: str, height_path: str) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    written = colours(Path(colour_path)) + [relief(Path(height_path))]
    for target in written:
        print(f"{target.relative_to(ROOT)}: {target.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("usage: python tools/make_moon.py <lroc_color_16bit_srgb_4k.tif> <ldem_16_uint.tif>")
        print("FAILED: two files needed")
        sys.exit(2)
    try:
        main(sys.argv[1], sys.argv[2])
    except Exception as error:  # noqa: BLE001 - a hand-run tool: say why and stop
        print(f"FAILED: {error}")
        sys.exit(1)
    print("SUCCESS")
