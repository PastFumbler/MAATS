"""A made-up VersaTiles version 2 file for the satellite's engine tests (docs/ARCHITECTURE.md, "Satellite (Map
library)"), and a tiny made-up satellite map pack.

`made_up_versatiles()` lays out a file as VersaTiles' world file of satellite pictures is: the 66-byte header,
a little metadata, then one block per zoom in zoom order (its tiles, then its tile index packed with Brotli),
and the block index (Brotli) at the very end, where the header points. Its tiles are real small WebP pictures
of made-up noise (each different, so the tests can tell them apart, and big enough that a slow stand-in takes a
few seconds): zoom 0 to 2 the whole world, zoom 3 and deeper only the 3 x 3 tiles round a made-up point
(POINT), so the blocks of zoom 9 and deeper lie at block columns and rows above 0, as the real file's do. Two
tiles of zoom 5 share one picture (one place in the file), and one tile of zoom 6 inside its block's range is
missing (length 0).

`made_up_download()` writes what tools/get_pack.py would have downloaded of it (<id>.source.part and its note
<id>.download.json), for the converter's tests. `made_up_raster_pack()` writes a tiny PMTiles of a few raster
tiles named like a satellite pack.

Needs brotli and Pillow (engine tests only). Made-up pictures only: no map data is ever in the repository.
"""

import io
import json
import math
import random
import struct
from pathlib import Path

import brotli
from PIL import Image

MAGIC = b"versatiles_v02"
WEBP = 0x12
POINT = (8.5, 46.5)                       # lon, lat of the made-up patch
PIXELS = 64                               # each made-up picture is PIXELS x PIXELS of noise
SHARED_ZOOM = 5                           # the zoom where two tiles share one picture
MISSING_ZOOM = 6                          # the zoom where one tile of the block's range is missing
TB = 1_000_000_000_000


def point_tile(z: int) -> tuple[int, int]:
    lon, lat = POINT
    side = 2 ** z
    x = int((lon + 180.0) / 360.0 * side)
    y = int((1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * side)
    return x, y


def tiles_of_zoom(z: int) -> list[tuple[int, int]]:
    """The tiles the made-up file holds at zoom z (before the missing one is taken out)."""
    side = 2 ** z
    if z <= 2:
        return [(x, y) for y in range(side) for x in range(side)]
    cx, cy = point_tile(z)
    return [(x, y) for y in range(cy - 1, cy + 2) for x in range(cx - 1, cx + 2) if 0 <= x < side and 0 <= y < side]


def picture(z: int, x: int, y: int, pixels: int = PIXELS) -> bytes:
    """A lossless WebP of made-up noise, different for every z/x/y."""
    noise = random.Random(f"{z}/{x}/{y}").randbytes(pixels * pixels * 3)
    image = Image.frombytes("RGB", (pixels, pixels), noise)
    held = io.BytesIO()
    image.save(held, "WEBP", lossless=True, quality=100, method=0)
    return held.getvalue()


def made_up_versatiles(maxzoom_in_file: int = 12, gap_before: int | None = None, tile_format: int = WEBP,
                       packing: int = 0, magic: bytes = MAGIC, big_block: bool = False,
                       pixels: int = PIXELS) -> tuple[bytes, dict[tuple[int, int, int], bytes]]:
    """The file's bytes, and every tile it holds: (z, x, y) -> its picture.

    gap_before=N puts filler bytes before the blocks of zoom N (the download is then two runs); tile_format,
    packing and magic make a file this app must refuse; big_block adds to the block index one more block of
    zoom 10 that claims 1 TB of tiles (its bytes are never asked for: the download measured is far too big)."""
    tiles: dict[tuple[int, int, int], bytes] = {}
    out = bytearray(66)
    out += json.dumps({"made up": True, "name": "made-up satellite pictures"}).encode("utf-8")
    meta_length = len(out) - 66
    entries = []
    for z in range(maxzoom_in_file + 1):
        if gap_before is not None and z == gap_before:
            out += b"\x00" * 1000
        present = tiles_of_zoom(z)
        missing = None
        if z == MISSING_ZOOM:
            cx, cy = point_tile(z)
            missing = (cx + 1, cy + 1)
        by_block: dict[tuple[int, int], list[tuple[int, int]]] = {}
        for x, y in present:
            by_block.setdefault((x // 256, y // 256), []).append((x, y))
        for (bx, by), places in sorted(by_block.items(), key=lambda item: (item[0][1], item[0][0])):
            col_min = min(x for x, _ in places) - bx * 256
            col_max = max(x for x, _ in places) - bx * 256
            row_min = min(y for _, y in places) - by * 256
            row_max = max(y for _, y in places) - by * 256
            width = col_max - col_min + 1
            start = len(out)
            slots = [(0, 0)] * (width * (row_max - row_min + 1))
            shared = None
            for x, y in sorted(places, key=lambda place: (place[1], place[0])):
                if (x, y) == missing:
                    continue
                slot = (y - by * 256 - row_min) * width + (x - bx * 256 - col_min)
                if z == SHARED_ZOOM and shared is not None and slots[shared][1] and (x, y) == point_tile(z):
                    # The middle tile shows the same picture as the one before it: one place in the file.
                    slots[slot] = slots[shared]
                    tiles[(z, x, y)] = tiles[shared_key]
                    continue
                data = picture(z, x, y, pixels)
                slots[slot] = (len(out) - start, len(data))
                out += data
                tiles[(z, x, y)] = data
                shared, shared_key = slot, (z, x, y)
            tiles_length = len(out) - start
            index = brotli.compress(b"".join(struct.pack(">QI", offset, length) for offset, length in slots))
            out += index
            entries.append(struct.pack(">BIIBBBBQQI", z, bx, by, col_min, row_min, col_max, row_max, start,
                                       tiles_length, len(index)))
    if big_block:
        far = len(out) + 10 * TB
        cx, cy = point_tile(10)
        entries.append(struct.pack(">BIIBBBBQQI", 10, cx // 256 + 1, cy // 256, 0, 0, 255, 255, far, TB, 1000))
    block_index = brotli.compress(b"".join(entries))
    index_offset = len(out)
    out += block_index
    header = bytearray(magic[:14].ljust(14, b"_"))
    header += bytes([tile_format, packing, 0, maxzoom_in_file])
    header += struct.pack(">4i", -1800000000, -850511287, 1800000000, 850511287)
    header += struct.pack(">4Q", 66, meta_length, index_offset, len(block_index))
    out[:66] = header
    return bytes(out), tiles


def layout(data: bytes) -> list[dict]:
    """The blocks of a made-up file (zoom, where its tiles begin, where the block ends), in file order."""
    index_offset, index_length = struct.unpack_from(">QQ", data, 50)
    raw = brotli.decompress(data[index_offset:index_offset + index_length])
    blocks = []
    for at in range(0, len(raw), 33):
        level, _bx, _by, _c0, _r0, _c1, _r1, offset, tiles_length, index_len = struct.unpack_from(">BIIBBBBQQI", raw, at)
        blocks.append({"level": level, "start": offset, "end": offset + tiles_length + index_len})
    return sorted(blocks, key=lambda one: one["start"])


def segments_for(data: bytes, maxzoom: int) -> list[list]:
    """The ranges tools/get_pack.py downloads of the made-up file for a map to `maxzoom`: the header, the
    block index, then the blocks of zoom 0 to maxzoom in runs."""
    index_offset, index_length = struct.unpack_from(">QQ", data, 50)
    segments = [["imagery", 0, 66], ["imagery", index_offset, index_offset + index_length]]
    runs: list[list[int]] = []
    for block in layout(data):
        if block["level"] > maxzoom:
            continue
        if runs and runs[-1][1] == block["start"]:
            runs[-1][1] = block["end"]
        else:
            runs.append([block["start"], block["end"]])
    return segments + [["imagery", start, end] for start, end in runs]


def made_up_download(folder: Path, data: bytes, maxzoom: int, entry_id: str = "satellite-z10", have: int | None = None,
                     url: str = "http://127.0.0.1:9/satellite-raster/satellite-raster.versatiles",
                     etag: str = '"made-up-1-344"') -> tuple[Path, Path, dict]:
    """<id>.source.part and <id>.download.json in `folder`, as the tool leaves them (`have` bytes of the
    download so far: all of it unless told). Answers (download, note path, note)."""
    segments = segments_for(data, maxzoom)
    blob = b"".join(data[start:end] for _part, start, end in segments)
    note = {"id": entry_id, "level": 0,
            "files": {"imagery": {"url": url, "etag": etag, "modified": None, "size": len(data)}},
            "segments": segments, "size": len(blob), "done": len(blob) if have is None else have,
            "segments_done": 0}
    source = folder / f"{entry_id}.source.part"
    note_path = folder / f"{entry_id}.download.json"
    source.write_bytes(blob if have is None else blob[:have])
    note_path.write_text(json.dumps(note), encoding="utf-8")
    return source, note_path, note


def made_up_raster_pack(path: Path, tile_type: str = "webp", maxzoom: int = 10) -> Path:
    """A tiny PMTiles of a few made-up raster tiles (WebP or PNG): zoom 0 and the point's tile at maxzoom."""
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    def encoded(z: int, x: int, y: int) -> bytes:
        held = io.BytesIO()
        Image.new("RGB", (8, 8), (z * 20 % 256, x % 256, y % 256)).save(held, tile_type.upper())
        return held.getvalue()

    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as out:
        writer = Writer(out)
        places = [(0, 0, 0), (maxzoom, *point_tile(maxzoom))]
        for z, x, y in sorted(places, key=lambda place: zxy_to_tileid(*place)):
            writer.write_tile(zxy_to_tileid(z, x, y), encoded(z, x, y))
        writer.finalize({
            "tile_type": TileType.WEBP if tile_type == "webp" else TileType.PNG,
            "tile_compression": Compression.NONE, "min_zoom": 0, "max_zoom": maxzoom,
            "min_lon_e7": -1800000000, "min_lat_e7": -850000000, "max_lon_e7": 1800000000,
            "max_lat_e7": 850000000, "center_zoom": 0, "center_lon_e7": 0, "center_lat_e7": 0,
        }, {"name": "made-up satellite pack", "attribution": "made up for the tests"})
    return path
