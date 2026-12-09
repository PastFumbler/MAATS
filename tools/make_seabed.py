"""Turn the parts of GEBCO's grid that tools/get_pack.py downloaded into the seabed map pack.

    python tools/make_seabed.py seabed-z7.source.part seabed-z7.download.json seabed-z7.pmtiles --progress

The Map library's Seabed rows download, with ranges, only the tiles of one
level of GEBCO's grid of heights and depths (a Cloud Optimized GeoTIFF,
int16 metres, plate carree) and of its Type Identifier (TID: 0 is land),
one after another into one file, and a note of where each range came from
(docs/ARCHITECTURE.md, "Seabed (Map library)"). get_pack.py runs this as its
"Converting" step:

1. The two files' layouts are read back from their first bytes (the first
   two ranges), with tools/cogtiff.py.
2. Each 512-pixel Web Mercator tile of the deepest zoom (7: about 611 m a
   pixel at the equator; the grid's cells are about 463 m) takes its pixels'
   latitudes and longitudes to the grid's rows and columns and samples the
   depths bilinearly. The land (TID 0), anything above the sea and the
   grid's nodata are 0 m first, so the coasts blend to 0. Whole metres.
3. Each zoom above is its four tiles below averaged (2 x 2 pixels), worked
   out depth first, so only a few tiles are ever held at once.
4. Every tile is terrarium (red * 256 + green - 32768 metres, blue 0) in
   lossless WebP (effort 2), into one PMTiles version 3 file; a tile with no
   sea in it (flat 0 m) is the same picture every time, stored once.
5. With --delete-source the download is deleted once the pack is written
   (by hand only: get_pack.py deletes it itself, after the pack is in place).

Memory stays small: the grid's tiles are unpacked as they are needed and the
last 160 kept (about 80 MB), and up to 4 threads make tiles side by side
(numpy, zlib and Pillow let go of Python while they work).

With --progress it prints "@progress <done> <total> Converting" lines (tiles).
Every other line is a plain sentence; the last is "SUCCESS" or "FAILED:
<reason>". Exit code 1: what was downloaded cannot be used, or its data is
not what this converter reads (get_pack.py throws it away); 4: something of
this PC went wrong (memory, the disk) and the download is kept for Resume.

Needs numpy, Pillow and pmtiles (requirements.txt; the installed app carries
them). Run it on made-up grids only in the tests: no map data is ever in the
repository.
"""

import argparse
import bisect
import errno
import gzip
import hashlib
import importlib.util
import io
import json
import math
import os
import sys
import threading
import time
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

# numpy's maths library reserves memory for a thread per processor as it loads
# (over 600 MB on a 20-thread PC); nothing here uses it, so one thread is enough.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
from pmtiles.tile import Compression, Entry, TileType, serialize_header, zxy_to_tileid  # noqa: E402
from pmtiles.writer import optimize_directories  # noqa: E402

_spec = importlib.util.spec_from_file_location("maats_cogtiff", Path(__file__).resolve().parent / "cogtiff.py")
cogtiff = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cogtiff)

TILE = 512
MAXZOOM = 7
# WebP effort: 2 is about twice as fast as the default 4, for tiles about 3 % bigger.
WEBP_METHOD = 2
WORKERS = 4
# The grid's tiles kept unpacked (each 512 x 512 depths of 2 bytes: 512 kB).
KEEP_TILES = 160
# Web Mercator's edge: the latitude where the square world ends.
MERCATOR_EDGE = math.degrees(math.atan(math.sinh(math.pi)))       # 85.0511...
PROGRESS_EVERY = 1.0
SAY_EVERY = 15.0
# The exit code of a failure that leaves the download good to convert again (memory, disk, stopped).
KEEP_SOURCE = 4
# Encoded tiles waiting to be spooled, at most.
WAITING_MOST = 24

PROGRESS = False


class Failure(Exception):
    """What was downloaded cannot be used: one plain line."""


def say(text=""):
    print(text, flush=True)


def progress(done, total, step):
    if PROGRESS:
        print(f"@progress {int(done)} {int(total)} {step}", flush=True)


# ------------------------------------------------------------ the download


class Download:
    """The ranges get_pack.py fetched, one after another in one file: read back by where they came from."""

    def __init__(self, path: Path, note: dict):
        self.path = path
        self.file = open(path, "rb")
        self.lock = threading.Lock()
        self.index: dict[str, list[tuple[int, int, int]]] = {}
        here = 0
        for part, start, end in note["segments"]:
            self.index.setdefault(part, []).append((int(start), int(end), here))
            here += int(end) - int(start)
        for ranges in self.index.values():
            ranges.sort()
        self.starts = {part: [one[0] for one in ranges] for part, ranges in self.index.items()}
        if self.file.seek(0, os.SEEK_END) != here:
            raise Failure("the download is not complete; press Download to try again"
                          f"\nthe note names {here} bytes, the file holds {self.file.tell()}")

    def read(self, part: str, offset: int, length: int) -> bytes:
        ranges = self.index.get(part, [])
        at = bisect.bisect_right(self.starts.get(part, []), offset) - 1
        if at < 0 or offset + length > ranges[at][1]:
            raise Failure("the download lacks a piece of the map; press Download to try again"
                          f"\nbytes {offset} to {offset + length} of the {part} file were not downloaded")
        start, _end, local = ranges[at]
        with self.lock:
            self.file.seek(local + offset - start)
            data = self.file.read(length)
        if len(data) != length:
            raise Failure("the download is shorter than it should be; press Download to try again")
        return data

    def first_bytes(self, part: str) -> bytes:
        ranges = self.index.get(part)
        if not ranges or ranges[0][0] != 0:
            raise Failure("the download lacks the first bytes of a file; press Download to try again")
        return self.read(part, 0, ranges[0][1])

    def close(self) -> None:
        self.file.close()


class Grid:
    """GEBCO's depths at one level, with the land (TID 0), the heights above the sea and nodata made 0 m."""

    def __init__(self, download: Download, level: int):
        self.download = download
        try:
            grids = cogtiff.read_layers(download.first_bytes("grid"))
            masks = cogtiff.read_layers(download.first_bytes("mask"))
        except (cogtiff.NeedMore, cogtiff.NotUsable) as problem:
            raise Failure(f"the map's files cannot be read ({problem}); press Download to try again") from None
        if level >= len(grids) or level >= len(masks) or not cogtiff.whole_world(grids[0]):
            raise Failure("the map's files are not a grid of the whole world; nothing was converted")
        self.depth, self.land = grids[level], masks[level]
        one, other = self.depth, self.land
        if ((one.width, one.height, one.tile_width, one.tile_height)
                != (other.width, other.height, other.tile_width, other.tile_height)
                or one.dtype() != "<i2" or other.dtype() not in ("|i1", "|u1") or one.samples != 1
                or other.samples != 1):
            raise Failure("the map's files are not the grid of depths this app reads; nothing was converted")
        for layer in (one, other):
            if layer.compression not in cogtiff.COMPRESSIONS or layer.predictor != 1:
                raise Failure(f"the map's files are packed in a way this app does not read (TIFF compression"
                              f" {layer.compression}, predictor {layer.predictor}); nothing was converted")
        self.width, self.height = one.width, one.height
        self.tile_width, self.tile_height = one.tile_width, one.tile_height
        self.nodata = one.nodata
        self.kept: OrderedDict[tuple[int, int], np.ndarray] = OrderedDict()
        self.lock = threading.Lock()
        self.unpacked = 0

    def _raw(self, layer, part: str, column: int, row: int, dtype: str) -> np.ndarray:
        index = layer.tile_index(column, row)
        offset, count = layer.offsets[index], layer.counts[index]
        shape = (layer.tile_height, layer.tile_width)
        size = shape[0] * shape[1] * np.dtype(dtype).itemsize
        if count == 0:
            return np.zeros(shape, dtype)
        try:
            data = cogtiff.inflate(self.download.read(part, offset, count), layer.compression, size)
        except cogtiff.NotUsable as problem:
            raise Failure(f"the download is damaged ({problem}); press Download to try again") from None
        return np.frombuffer(data, dtype).reshape(shape)

    def tile(self, column: int, row: int) -> np.ndarray:
        """One of the grid's tiles: depths in metres (int16), 0 on the land."""
        key = (column, row)
        with self.lock:
            found = self.kept.get(key)
            if found is not None:
                self.kept.move_to_end(key)
                return found
        depth = self._raw(self.depth, "grid", column, row, "<i2")
        land = self._raw(self.land, "mask", column, row, self.land.dtype())
        dry = (land == 0) | (depth > 0)
        if self.nodata is not None:
            dry |= depth == int(self.nodata)
        sea = np.where(dry, np.int16(0), depth).astype(np.int16)
        with self.lock:
            self.unpacked += 1
            self.kept[key] = sea
            while len(self.kept) > KEEP_TILES:
                self.kept.popitem(last=False)
        return sea

    def block(self, rows: np.ndarray, columns: np.ndarray) -> np.ndarray:
        """The depths at every (row, column) of these two sorted lists of the grid's cells."""
        out = np.empty((len(rows), len(columns)), np.int16)
        tile_rows = rows // self.tile_height
        tile_columns = columns // self.tile_width
        for tile_row in np.unique(tile_rows):
            row_at = np.nonzero(tile_rows == tile_row)[0]
            local_rows = rows[row_at] - tile_row * self.tile_height
            for tile_column in np.unique(tile_columns):
                column_at = np.nonzero(tile_columns == tile_column)[0]
                local_columns = columns[column_at] - tile_column * self.tile_width
                piece = self.tile(int(tile_column), int(tile_row))
                out[row_at[0]:row_at[-1] + 1, column_at[0]:column_at[-1] + 1] = \
                    piece[local_rows[0]:local_rows[-1] + 1][:, local_columns]
        return out


# ----------------------------------------------------------- the projection


def mercator_latitudes(zoom: int, first_row: int, count: int = TILE) -> np.ndarray:
    """The latitude (degrees) of the middle of each pixel row of a zoom (512-pixel tiles)."""
    world = TILE << zoom
    rows = np.arange(first_row, first_row + count, dtype=np.float64) + 0.5
    return np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * rows / world))))


def grid_rows(latitudes: np.ndarray, height: int) -> np.ndarray:
    """Where each latitude falls in a whole-world grid `height` rows tall (fractional row, cell middles)."""
    return (90.0 - latitudes) / 180.0 * height - 0.5


def grid_columns(zoom: int, first_column: int, width: int, count: int = TILE) -> np.ndarray:
    """Where each pixel column's longitude falls in a whole-world grid `width` columns wide (fractional)."""
    world = TILE << zoom
    return (np.arange(first_column, first_column + count, dtype=np.float64) + 0.5) / world * width - 0.5


def sample(grid: Grid, zoom: int, x: int, y: int) -> np.ndarray | None:
    """One tile of the deepest zoom: whole metres (float32, 0 and below), or None when it holds no sea."""
    rows = np.clip(grid_rows(mercator_latitudes(zoom, y * TILE), grid.height), 0.0, grid.height - 1.0)
    top = np.floor(rows).astype(np.int64)
    bottom = np.minimum(top + 1, grid.height - 1)
    down = (rows - top).astype(np.float32)[:, None]
    columns = grid_columns(zoom, x * TILE, grid.width)
    left = np.floor(columns).astype(np.int64)
    across = (columns - left).astype(np.float32)[None, :]
    right = (left + 1) % grid.width
    left %= grid.width
    need_rows = np.arange(top.min(), bottom.max() + 1)
    need_columns = np.unique(np.concatenate([left, right]))
    block = grid.block(need_rows, need_columns)
    if not (block < 0).any():
        return None
    top_rows = block[top - need_rows[0]].astype(np.float32)
    bottom_rows = block[bottom - need_rows[0]].astype(np.float32)
    left_at = np.searchsorted(need_columns, left)
    right_at = np.searchsorted(need_columns, right)
    upper = top_rows[:, left_at] * (1 - across) + top_rows[:, right_at] * across
    lower = bottom_rows[:, left_at] * (1 - across) + bottom_rows[:, right_at] * across
    depths = np.rint(upper * (1 - down) + lower * down)
    return depths if (depths < 0).any() else None


def halve(children: list[np.ndarray | None]) -> np.ndarray | None:
    """A tile from its four below (top left, top right, bottom left, bottom right): 2 x 2 pixels averaged."""
    if all(child is None for child in children):
        return None
    whole = np.zeros((2 * TILE, 2 * TILE), np.float32)
    for at, child in enumerate(children):
        if child is not None:
            row, column = divmod(at, 2)
            whole[row * TILE:(row + 1) * TILE, column * TILE:(column + 1) * TILE] = child
    depths = np.rint(whole.reshape(TILE, 2, TILE, 2).mean(axis=(1, 3)))
    return depths if (depths < 0).any() else None


def terrarium(depths: np.ndarray | None) -> np.ndarray:
    """Metres to terrarium pixels: red * 256 + green - 32768, blue 0 (whole metres)."""
    if depths is None:
        values = np.full((TILE, TILE), 32768, np.int32)
    else:
        values = np.clip(depths, -32768, 0).astype(np.int32) + 32768
    pixels = np.zeros((TILE, TILE, 3), np.uint8)
    pixels[:, :, 0] = values >> 8
    pixels[:, :, 1] = values & 255
    return pixels


def encode(depths: np.ndarray | None) -> bytes:
    held = io.BytesIO()
    Image.fromarray(terrarium(depths)).save(held, "WEBP", lossless=True, quality=100, method=WEBP_METHOD)
    return held.getvalue()


# ------------------------------------------------------------------ the pack


class Tiles:
    """The tiles as they are made (in no particular order), spooled to a file beside the output."""

    def __init__(self, spool: Path):
        self.path = spool
        self.file = open(spool, "w+b")
        self.where: list[tuple[int, int, int]] = []      # (tile id, offset in the spool, length)
        self.size = 0

    def add(self, z: int, x: int, y: int, data: bytes) -> None:
        self.file.write(data)
        self.where.append((zxy_to_tileid(z, x, y), self.size, len(data)))
        self.size += len(data)

    def write_pack(self, out: Path, maxzoom: int, metadata: dict) -> dict:
        """The PMTiles version 3 file: tiles in tile-id order (clustered), the same picture stored once."""
        self.where.sort()
        entries: list[Entry] = []
        stored: dict[bytes, int] = {}
        order: list[tuple[int, int]] = []                # (spool offset, length) in the output's order
        offset = 0
        for tile_id, at, length in self.where:
            self.file.seek(at)
            digest = hashlib.sha256(self.file.read(length)).digest()
            if digest in stored:
                place = stored[digest]
            else:
                place = offset
                stored[digest] = offset
                order.append((at, length))
                offset += length
            last = entries[-1] if entries else None
            if last is not None and last.offset == place and last.tile_id + last.run_length == tile_id:
                last.run_length += 1
            else:
                entries.append(Entry(tile_id, place, length, 1))
        root, leaves, _ = optimize_directories(entries, 16384 - 127)
        packed_metadata = gzip.compress(json.dumps(metadata).encode("utf-8"), mtime=0)
        edge = int(round(MERCATOR_EDGE * 1e7))
        header = {
            "root_offset": 127, "root_length": len(root),
            "metadata_offset": 127 + len(root), "metadata_length": len(packed_metadata),
            "leaf_directory_offset": 127 + len(root) + len(packed_metadata), "leaf_directory_length": len(leaves),
            "tile_data_offset": 127 + len(root) + len(packed_metadata) + len(leaves), "tile_data_length": offset,
            "addressed_tiles_count": len(self.where), "tile_entries_count": len(entries),
            "tile_contents_count": len(stored), "clustered": True,
            "internal_compression": Compression.GZIP, "tile_compression": Compression.NONE,
            "tile_type": TileType.WEBP, "min_zoom": 0, "max_zoom": maxzoom,
            "min_lon_e7": -1800000000, "min_lat_e7": -edge, "max_lon_e7": 1800000000, "max_lat_e7": edge,
            "center_zoom": 0, "center_lon_e7": 0, "center_lat_e7": 0,
        }
        with open(out, "wb") as target:
            target.write(serialize_header(header))
            target.write(root)
            target.write(packed_metadata)
            target.write(leaves)
            for at, length in order:
                self.file.seek(at)
                target.write(self.file.read(length))
        return {"tiles": len(self.where), "stored": len(stored), "bytes": out.stat().st_size}

    def close(self) -> None:
        self.file.close()
        self.path.unlink(missing_ok=True)


def tile_count(maxzoom: int) -> int:
    return sum(4 ** zoom for zoom in range(maxzoom + 1))


class Maker:
    """Every tile, depth first: the deepest ones made by up to WORKERS threads, each zoom above from them."""

    def __init__(self, grid: Grid, tiles: Tiles, maxzoom: int, workers: int = WORKERS):
        self.grid, self.tiles, self.maxzoom = grid, tiles, maxzoom
        self.total = tile_count(maxzoom)
        self.done = 0
        self.pool = ThreadPoolExecutor(max(1, min(workers, (os.cpu_count() or 2))))
        self.waiting: deque = deque()                    # (z, x, y, future of bytes), in the order made
        self.dry = encode(None)                          # the tile with no sea: made once
        self.sent = self.said = time.monotonic()

    def deepest(self, x: int, y: int) -> tuple[np.ndarray | None, bytes]:
        depths = sample(self.grid, self.maxzoom, x, y)
        return depths, self.dry if depths is None else encode(depths)

    def keep(self, z: int, x: int, y: int, made) -> None:
        """A tile's picture (bytes, or the future of them) into the spool, in order, a few waiting at most."""
        self.waiting.append((z, x, y, made))
        while len(self.waiting) > WAITING_MOST:
            self.flush_one()

    def flush_one(self) -> None:
        z, x, y, made = self.waiting.popleft()
        self.tiles.add(z, x, y, made if isinstance(made, bytes) else made.result())
        self.done += 1
        now = time.monotonic()
        if now - self.sent >= PROGRESS_EVERY:
            self.sent = now
            progress(self.done, self.total, "Converting")
        if now - self.said >= SAY_EVERY:
            self.said = now
            say(f"  {self.done:,} of {self.total:,} tiles ({self.done * 100 // self.total} %)")

    def build(self, z: int, x: int, y: int) -> np.ndarray | None:
        if z == self.maxzoom:
            depths, data = self.deepest(x, y)
            self.keep(z, x, y, data)
            return depths
        if z == self.maxzoom - 1:
            places = [(2 * x + dx, 2 * y + dy) for dy in (0, 1) for dx in (0, 1)]
            made = list(self.pool.map(lambda place: self.deepest(*place), places))
            for (cx, cy), (_depths, data) in zip(places, made):
                self.keep(z + 1, cx, cy, data)
            children = [depths for depths, _data in made]
        else:
            children = [self.build(z + 1, 2 * x + dx, 2 * y + dy) for dy in (0, 1) for dx in (0, 1)]
        depths = halve(children)
        self.keep(z, x, y, self.dry if depths is None else self.pool.submit(encode, depths))
        return depths

    def run(self) -> None:
        try:
            self.build(0, 0, 0)
            while self.waiting:
                self.flush_one()
        finally:
            self.pool.shutdown(wait=True, cancel_futures=True)


def make_seabed(source: Path, note_path: Path, out: Path, maxzoom: int = MAXZOOM, work: Path | None = None,
                delete_source: bool = False, workers: int = WORKERS) -> dict:
    """The pack at `out` from the download and its note. Answers what was written: tiles, distinct pictures,
    bytes, seconds and the grid's tiles unpacked."""
    try:
        note = json.loads(note_path.read_text(encoding="utf-8"))
        level = int(note.get("level", 0))
        if not isinstance(note.get("segments"), list):
            raise ValueError("no ranges")
    except (OSError, ValueError, TypeError) as problem:
        raise Failure(f"the download's note cannot be read ({problem}); press Download to try again") from None
    work = Path(work) if work else out.parent
    stem = out.name.split(".")[0]
    started = time.monotonic()
    download = Download(source, note)
    tiles = Tiles(work / f"{stem}.tiles.part")
    try:
        grid = Grid(download, level)
        say(f"Depths: {grid.width:,} x {grid.height:,} cells; {tile_count(maxzoom):,} tiles to make"
            f" (zoom 0 to {maxzoom})")
        progress(0, tile_count(maxzoom), "Converting")
        maker = Maker(grid, tiles, maxzoom, workers)
        maker.run()
        unpacked = grid.unpacked
        download.close()
        metadata = {
            "name": "GEBCO_2026 Grid: depths of the sea floor (the land 0 m)",
            "description": "Converted on this PC by Planeteer - MAATS (tools/make_seabed.py). Not for navigation.",
            "attribution": "GEBCO Compilation Group (2026) GEBCO_2026 Grid",
            "type": "baselayer", "format": "webp", "encoding": "terrarium", "tileSize": TILE,
        }
        made = tiles.write_pack(out, maxzoom, metadata)
    finally:
        download.close()
        tiles.close()
    if delete_source:
        # Only once the pack is whole: a stop or a disk error while it is written keeps the download.
        source.unlink(missing_ok=True)
    progress(tile_count(maxzoom), tile_count(maxzoom), "Converting")
    made["seconds"] = time.monotonic() - started
    made["unpacked"] = unpacked
    return made


def main(argv=None) -> int:
    global PROGRESS
    parser = argparse.ArgumentParser(description="Turn the downloaded parts of GEBCO's grid into the seabed pack.")
    parser.add_argument("source", help="the download (<id>.source.part)")
    parser.add_argument("note", help="its note (<id>.download.json)")
    parser.add_argument("out", help="the PMTiles file to write")
    parser.add_argument("--maxzoom", type=int, default=MAXZOOM, choices=range(0, 10), metavar="N",
                        help=f"deepest zoom (default {MAXZOOM})")
    parser.add_argument("--work", help="folder for the tiles while they are made (default: the output's)")
    parser.add_argument("--workers", type=int, default=WORKERS, choices=range(1, 9), metavar="N",
                        help=f"threads making tiles (default {WORKERS})")
    parser.add_argument("--delete-source", action="store_true",
                        help="delete the download once the pack is written")
    parser.add_argument("--progress", action="store_true", help="print @progress lines for a progress bar")
    arguments = parser.parse_args(argv)
    PROGRESS = arguments.progress
    out = Path(arguments.out)
    try:
        made = make_seabed(Path(arguments.source), Path(arguments.note), out, arguments.maxzoom,
                           Path(arguments.work) if arguments.work else None, arguments.delete_source,
                           arguments.workers)
    except KeyboardInterrupt:
        out.unlink(missing_ok=True)
        say("FAILED: stopped before it finished; nothing half-done was kept")
        return KEEP_SOURCE
    except (Failure, OSError, ValueError, MemoryError) as problem:
        out.unlink(missing_ok=True)
        first, *details = str(problem).splitlines() or ["stopped"]
        for line in details:
            say(f"  {line}")
        if isinstance(problem, MemoryError):
            first = "the PC ran out of memory while converting the map; close other programs, then press Resume"
        elif isinstance(problem, OSError) and (getattr(problem, "winerror", None) in (39, 112)
                                               or problem.errno == errno.ENOSPC):
            first = "the disk became full while converting the map; free some space, then press Resume"
        elif isinstance(problem, OSError):
            first = (f"the map could not be converted ({type(problem).__name__}: the disk or a file of this PC);"
                     " press Resume to try the conversion again")
        elif not isinstance(problem, Failure):
            # The data itself (a ValueError): converting it again would fail again.
            first = (f"the downloaded depths could not be converted ({type(problem).__name__}); the download"
                     " was not kept; press Download to try again")
        say(f"FAILED: {first}")
        return KEEP_SOURCE if isinstance(problem, (OSError, MemoryError)) else 1
    say(f"  {made['tiles']:,} tiles ({made['stored']:,} different), {made['bytes'] / 1e6:.1f} MB,"
        f" in {made['seconds']:.1f} s")
    say("SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
