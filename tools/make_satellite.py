"""Copy the satellite pictures that tools/get_pack.py downloaded into the satellite map pack.

    python tools/make_satellite.py satellite-z10.source.part satellite-z10.download.json satellite-z10.pmtiles.part --maxzoom 10 --progress

The Map library's Satellite rows download, with ranges, only the header, the
block index and the blocks of zoom 0 to 9 or 10 of VersaTiles' world file of
satellite pictures (a VersaTiles version 2 file of 512-pixel WebP tiles), one
after another into one file, and a note of where each range came from
(docs/ARCHITECTURE.md, "Satellite (Map library)"). get_pack.py runs this as
its "Converting" step:

1. The file's header and block index are read back from the download (its
   first two ranges), with tools/versatiles.py, and each block's tile index
   from the end of the block.
2. Every tile of zoom 0 to --maxzoom is put in the order of a PMTiles file
   (tile ids, clustered); two tiles that VersaTiles already stores as one
   picture stay one picture.
3. The tiles are copied as they are, straight from the download into one
   PMTiles version 3 file: no picture is decoded or packed again, and no
   second copy is spooled. Each is checked to be a WebP picture first.
4. With --delete-source the download is deleted once the pack is written
   (by hand only: get_pack.py deletes it itself, after the pack is in place).

Reading in the pack's order means jumping about inside one block of the
download at a time: quick on an SSD, slower on an older hard disk. Memory
stays small (a few small numbers per tile: about 400,000 tiles to zoom 10).

With --progress it prints "@progress <done> <total> Converting" lines (tiles).
Every other line is a plain sentence; the last is "SUCCESS" or "FAILED:
<reason>". Exit code 1: what was downloaded cannot be used (get_pack.py
throws it away); 4: something of this PC went wrong (memory, the disk) and
the download is kept for Resume.

Needs pmtiles and brotli (requirements.txt; the installed app carries them).
Run it on made-up files only in the tests: no map data is ever in the
repository.
"""

import argparse
import bisect
import errno
import gzip
import importlib.util
import json
import os
import sys
import time
from pathlib import Path

from pmtiles.tile import Compression, Entry, TileType, serialize_header, zxy_to_tileid
from pmtiles.writer import optimize_directories

_HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("maats_versatiles", _HERE / "versatiles.py")
versatiles = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(versatiles)
# The catalogue, for the credit the pack carries (the page shows the same words).
_spec = importlib.util.spec_from_file_location("maats_mapcatalog", _HERE.parent / "engine" / "mapcatalog.py")
mapcatalog = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mapcatalog)

PART = "imagery"                     # the one file of the satellite's download note
TILE = 512
MAXZOOM = 10
# Web Mercator's edge: the latitude where the square world ends (degrees x 1e7).
EDGE_E7 = 850511287
PROGRESS_EVERY = 1.0
SAY_EVERY = 15.0
# The exit code of a failure that leaves the download good to convert again (memory, disk, stopped).
KEEP_SOURCE = 4
SAID_DAMAGED = "the downloaded pictures are damaged; the download was not kept; press Download to try again"
SAID_NO_BROTLI = ("this copy of Planeteer - MAATS lacks a part it needs to read the satellite file (brotli);"
                  " install the app again")

PROGRESS = False


class Failure(Exception):
    """What was downloaded cannot be used: one plain line."""


class ThisPC(Exception):
    """Something of this PC is missing: the download is kept."""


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
        self.file.seek(local + offset - start)
        data = self.file.read(length)
        if len(data) != length:
            raise Failure("the download is shorter than it should be; press Download to try again")
        return data

    def close(self) -> None:
        self.file.close()


# ------------------------------------------------------------------ the pack


def where_tiles(download: Download, maxzoom: int) -> tuple[list[tuple[int, int, int]], versatiles.Header]:
    """Every tile of zoom 0 to maxzoom: (tile id, where in the file, length), in tile-id order."""
    header = versatiles.read_header(download.read(PART, 0, versatiles.HEADER_BYTES))
    if header.tile_format != versatiles.WEBP or header.packing != versatiles.NO_PACKING:
        raise versatiles.NotUsable(f"tile format {header.tile_format} and packing {header.packing},"
                                   " not WebP tiles as they are")
    if header.max_zoom < maxzoom:
        raise versatiles.NotUsable(f"the file goes to zoom {header.max_zoom} only")
    index = download.read(PART, header.index_offset, header.index_length)
    blocks = versatiles.needed(versatiles.read_blocks(versatiles.unbrotli(index)), maxzoom)
    where = []
    for block in blocks:
        for x, y, offset, length in versatiles.tiles_of(block, download.read(PART, block.index_offset,
                                                                             block.index_length)):
            where.append((zxy_to_tileid(block.level, x, y), offset, length))
    where.sort()
    for before, after in zip(where, where[1:]):
        if before[0] == after[0]:
            raise versatiles.NotUsable("a tile is named twice")
    return where, header


def is_webp(data: bytes) -> bool:
    return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"


def write_pack(download: Download, where: list[tuple[int, int, int]], header_in: versatiles.Header, out: Path,
               maxzoom: int) -> dict:
    """The PMTiles version 3 file: tiles in tile-id order (clustered), a picture the file stores once stored
    once, every tile copied as it is."""
    entries: list[Entry] = []
    stored: dict[tuple[int, int], int] = {}               # (where in the file, length) -> offset in the pack
    order: list[tuple[int, int]] = []                     # (where in the file, length) in the pack's order
    offset = 0
    for tile_id, at, length in where:
        key = (at, length)
        place = stored.get(key)
        if place is None:
            place = stored[key] = offset
            order.append(key)
            offset += length
        last = entries[-1] if entries else None
        if last is not None and last.offset == place and last.tile_id + last.run_length == tile_id:
            last.run_length += 1
        else:
            entries.append(Entry(tile_id, place, length, 1))
    root, leaves, _ = optimize_directories(entries, 16384 - 127)
    metadata = {
        "name": "VersaTiles satellite imagery",
        "description": ("Copied on this PC by Planeteer - MAATS (tools/make_satellite.py) from VersaTiles'"
                        " satellite-raster file, tiles unchanged."),
        "attribution": mapcatalog.SATELLITE_CREDIT_DETAIL,
        "type": "baselayer", "format": "webp", "tileSize": TILE,
    }
    packed_metadata = gzip.compress(json.dumps(metadata).encode("utf-8"), mtime=0)
    west, south, east, north = header_in.bbox_e7
    clamp = lambda value, most: max(-most, min(most, value))  # noqa: E731
    header = {
        "root_offset": 127, "root_length": len(root),
        "metadata_offset": 127 + len(root), "metadata_length": len(packed_metadata),
        "leaf_directory_offset": 127 + len(root) + len(packed_metadata), "leaf_directory_length": len(leaves),
        "tile_data_offset": 127 + len(root) + len(packed_metadata) + len(leaves), "tile_data_length": offset,
        "addressed_tiles_count": len(where), "tile_entries_count": len(entries),
        "tile_contents_count": len(stored), "clustered": True,
        "internal_compression": Compression.GZIP, "tile_compression": Compression.NONE,
        "tile_type": TileType.WEBP, "min_zoom": 0, "max_zoom": maxzoom,
        "min_lon_e7": clamp(west, 1800000000), "min_lat_e7": clamp(south, EDGE_E7),
        "max_lon_e7": clamp(east, 1800000000), "max_lat_e7": clamp(north, EDGE_E7),
        "center_zoom": 0, "center_lon_e7": 0, "center_lat_e7": 0,
    }
    total = len(order)
    sent = said = time.monotonic()
    with open(out, "wb") as target:
        target.write(serialize_header(header))
        target.write(root)
        target.write(packed_metadata)
        target.write(leaves)
        for done, (at, length) in enumerate(order, 1):
            data = download.read(PART, at, length)
            if not is_webp(data):
                raise Failure(SAID_DAMAGED + f"\nthe tile at byte {at} of the file is not a WebP picture")
            target.write(data)
            now = time.monotonic()
            if now - sent >= PROGRESS_EVERY:
                sent = now
                progress(done, total, "Converting")
            if now - said >= SAY_EVERY:
                said = now
                say(f"  {done:,} of {total:,} pictures ({done * 100 // max(total, 1)} %)")
    return {"tiles": len(where), "stored": len(stored), "bytes": out.stat().st_size}


def make_satellite(source: Path, note_path: Path, out: Path, maxzoom: int = MAXZOOM,
                   delete_source: bool = False) -> dict:
    """The pack at `out` from the download and its note. Answers what was written: tiles, distinct pictures,
    bytes and seconds."""
    try:
        note = json.loads(note_path.read_text(encoding="utf-8"))
        if not isinstance(note.get("segments"), list):
            raise ValueError("no ranges")
    except (OSError, ValueError, TypeError, AttributeError) as problem:
        raise Failure(f"the download's note cannot be read ({problem}); press Download to try again") from None
    started = time.monotonic()
    download = Download(source, note)
    try:
        try:
            where, header = where_tiles(download, maxzoom)
        except versatiles.NotUsable as problem:
            raise Failure(SAID_DAMAGED + f"\n{problem}") from None
        except versatiles.NoBrotli:
            raise ThisPC(SAID_NO_BROTLI) from None
        say(f"Pictures: {len(where):,} tiles of zoom 0 to {maxzoom} to copy")
        progress(0, len({(at, length) for _tile_id, at, length in where}), "Converting")  # the pictures, as later
        made = write_pack(download, where, header, out, maxzoom)
    finally:
        download.close()
    if delete_source:
        # Only once the pack is whole: a stop or a disk error while it is written keeps the download.
        source.unlink(missing_ok=True)
    progress(made["stored"], made["stored"], "Converting")
    made["seconds"] = time.monotonic() - started
    return made


def main(argv=None) -> int:
    global PROGRESS
    parser = argparse.ArgumentParser(description="Copy the downloaded satellite pictures into the satellite pack.")
    parser.add_argument("source", help="the download (<id>.source.part)")
    parser.add_argument("note", help="its note (<id>.download.json)")
    parser.add_argument("out", help="the PMTiles file to write")
    parser.add_argument("--maxzoom", type=int, default=MAXZOOM, choices=range(0, 13), metavar="N",
                        help=f"deepest zoom (default {MAXZOOM})")
    parser.add_argument("--delete-source", action="store_true",
                        help="delete the download once the pack is written")
    parser.add_argument("--progress", action="store_true", help="print @progress lines for a progress bar")
    arguments = parser.parse_args(argv)
    PROGRESS = arguments.progress
    out = Path(arguments.out)
    try:
        made = make_satellite(Path(arguments.source), Path(arguments.note), out, arguments.maxzoom,
                              arguments.delete_source)
    except KeyboardInterrupt:
        out.unlink(missing_ok=True)
        say("FAILED: stopped before it finished; nothing half-done was kept")
        return KEEP_SOURCE
    except (Failure, ThisPC, OSError, ValueError, MemoryError) as problem:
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
        elif not isinstance(problem, (Failure, ThisPC)):
            # The data itself (a ValueError): converting it again would fail again.
            first = (f"the downloaded pictures could not be copied ({type(problem).__name__}); the download"
                     " was not kept; press Download to try again")
        say(f"FAILED: {first}")
        return KEEP_SOURCE if isinstance(problem, (OSError, MemoryError, ThisPC)) else 1
    say(f"  {made['tiles']:,} tiles ({made['stored']:,} different pictures), {made['bytes'] / 1e6:.1f} MB,"
        f" in {made['seconds']:.1f} s")
    say("SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
