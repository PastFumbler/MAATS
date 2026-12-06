"""Make the app's icon, planeteer.ico, from the logo (docs/logo/planeteer-maats-logo.svg).

    python tools/make_icon.py                  writes planeteer.ico next to run.py
    python tools/make_icon.py --out some.ico   writes it elsewhere

The logo is drawn at 16, 24, 32, 48, 64, 128 and 256 pixels by Microsoft Edge
(headless, through the Playwright already in window\\node_modules, as the
window tests use it): each size is drawn from the SVG itself, not shrunk from
a big picture, so the small ones stay as sharp as they can be. Each size is
stored as a PNG inside the .ico (Windows Vista and later read that), which
keeps the file small (well under 64 KB). The window, the taskbar, the Start
menu shortcut, Settings > Apps and the page's own icon all use this file.

Needs Node, window\\node_modules (npm ci in window\\) and Microsoft Edge;
nothing is downloaded and nothing leaves this PC (the page has no address to
go to, and Edge is told it can look up no host). The .ico is built, never
stored in the repository (git-ignored, like the release zip). To use another
picture, replace planeteer.ico with any .ico file.
"""

import argparse
import base64
import json
import shutil
import struct
import subprocess
import sys
import zlib
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SIZES = (16, 24, 32, 48, 64, 128, 256)
OUT = REPO / "planeteer.ico"
LOGO = REPO / "docs" / "logo" / "planeteer-maats-logo.svg"
WINDOW = REPO / "window"
MOST_BYTES = 64 * 1024
RENDER_SECONDS = 120

# Run by Node (as an ES module) from window\, so that window\node_modules is found.
# Reads {"svg": "...", "sizes": [...]} on stdin, writes {"<size>": "<RGBA, base64>"}.
RENDER = r"""
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(join(process.cwd(), "package.json"));
const { chromium } = require("playwright");
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { svg, sizes } = JSON.parse(input);
const browser = await chromium.launch({ channel: "msedge", headless: true,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
try {
  const page = await browser.newPage();
  const out = await page.evaluate(async ({ svg, sizes }) => {
    const image = new Image();
    image.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
    await image.decode();
    const found = {};
    for (const size of sizes) {
      const canvas = new OffscreenCanvas(size, size);
      const context = canvas.getContext("2d", { colorSpace: "srgb" });
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, size, size);
      const pixels = context.getImageData(0, 0, size, size).data;
      let text = "";
      for (let at = 0; at < pixels.length; at += 0x8000) {
        text += String.fromCharCode(...pixels.subarray(at, at + 0x8000));
      }
      found[size] = btoa(text);
    }
    return found;
  }, { svg, sizes });
  process.stdout.write(JSON.stringify(out));
} finally {
  await browser.close();
}
"""


class IconError(Exception):
    """The icon could not be made; the message says why in plain words."""


def render(svg: str, sizes=SIZES, window: Path = WINDOW) -> dict[int, bytes]:
    """The logo at each size, as rows of RGBA bytes (top row first), drawn by headless Edge."""
    node = shutil.which("node")
    if not node:
        raise IconError("Node is needed to draw the icon (node not found)")
    if not (window / "node_modules" / "playwright").is_dir():
        raise IconError(f"{window / 'node_modules'} has no Playwright: run npm ci in window\\")
    try:
        done = subprocess.run([node, "--input-type=module", "-e", RENDER], cwd=window,
                              input=json.dumps({"svg": svg, "sizes": list(sizes)}),
                              capture_output=True, text=True, encoding="utf-8", timeout=RENDER_SECONDS)
    except subprocess.TimeoutExpired as error:
        raise IconError("Edge did not draw the icon within two minutes") from error
    if done.returncode:
        raise IconError("Edge could not draw the icon (is Microsoft Edge installed?): "
                        + done.stderr.strip()[-400:])
    drawn = json.loads(done.stdout)
    pictures = {}
    for size in sizes:
        rgba = base64.b64decode(drawn[str(size)])
        if len(rgba) != size * size * 4:
            raise IconError(f"the {size} px picture has the wrong size")
        pictures[size] = rgba
    return pictures


def png(size: int, rgba: bytes) -> bytes:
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


def pack_ico(pictures: dict[int, bytes]) -> bytes:
    """The .ico file: a directory of the sizes (smallest first), then one PNG each."""
    sizes = sorted(pictures)
    images = [png(size, pictures[size]) for size in sizes]
    head = struct.pack("<HHH", 0, 1, len(images))
    offset = len(head) + 16 * len(images)
    entries = bytearray()
    for size, image in zip(sizes, images):
        side = 0 if size >= 256 else size       # 0 means 256 in an .ico directory
        entries += struct.pack("<BBBBHHII", side, side, 0, 0, 1, 32, len(image), offset)
        offset += len(image)
    return head + bytes(entries) + b"".join(images)


def make_icon(logo: Path = LOGO, draw=render) -> bytes:
    """The whole .ico, made from the logo. `draw(svg, sizes)` is replaced in tests."""
    try:
        svg = logo.read_text(encoding="utf-8")
    except OSError as error:
        raise IconError(f"the logo {logo} could not be read") from error
    pictures = draw(svg, SIZES)
    if sorted(pictures) != sorted(SIZES):
        raise IconError("not every size was drawn")
    data = pack_ico(pictures)
    if len(data) > MOST_BYTES:
        raise IconError(f"the icon is {len(data):,} bytes, more than {MOST_BYTES:,}")
    return data


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Make planeteer.ico, the app's icon, from the logo.")
    parser.add_argument("--out", type=Path, default=OUT, help=f"where to write it (default: {OUT.name} next to run.py)")
    parser.add_argument("--logo", type=Path, default=LOGO, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        data = make_icon(args.logo)
    except IconError as error:
        print(f"No icon made: {error}", file=sys.stderr)
        return 1
    args.out.write_bytes(data)
    print(f"Wrote {args.out} ({len(data):,} bytes, sizes {', '.join(map(str, SIZES))}, from {args.logo.name})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
