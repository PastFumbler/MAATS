"""Tiny made-up PMTiles version 3 files for the server's tests (docs/SERVER.md, "Testing").

Builds on tests/helpers/tinypacks.py (its tile ids and varints) and adds what
the server's reader must handle: tile contents shared by several tiles, runs
of equal tiles (run lengths above 1), leaf directories, gzip-compressed
directories, and gzip vector tiles or WebP tiles. Every tile is made up.

Standard library only.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "helpers"))
from tinypacks import HEADER_BYTES, _varint, zxy_to_tileid  # noqa: E402

TILE_TYPES = {"mvt": 1, "png": 2, "jpeg": 3, "webp": 4}
COMPRESSIONS = {"none": 1, "gzip": 2, "brotli": 3}
BUILD = "20261215"


def mvt(text: str) -> bytes:
    """A made-up "vector tile": gzip of some words (the server never looks inside)."""
    return gzip.compress(f"made-up vector tile: {text}".encode(), mtime=0)


def webp(text: str, size: int = 0) -> bytes:
    """A made-up "WebP picture": the RIFF/WEBP marks round some words (the server never looks inside)."""
    payload = f"made-up picture: {text}".encode() + b"\x00" * size
    return b"RIFF" + struct.pack("<I", len(payload) + 4) + b"WEBP" + payload


def directory_bytes(entries: list[tuple[int, int, int, int]]) -> bytes:
    """A PMTiles v3 directory of (tile id, run length, offset, length), sorted by tile id."""
    out = bytearray(_varint(len(entries)))
    last = 0
    for tile_id, _run, _offset, _length in entries:
        out += _varint(tile_id - last)
        last = tile_id
    for _tile_id, run, _offset, _length in entries:
        out += _varint(run)
    for _tile_id, _run, _offset, length in entries:
        out += _varint(length)
    for at, (_tile_id, _run, offset, length) in enumerate(entries):
        previous = entries[at - 1] if at else None
        follows = previous is not None and offset == previous[2] + previous[3]
        out += _varint(0 if follows else offset + 1)
    return bytes(out)


def _squeeze(raw: bytes, compression: str) -> bytes:
    return gzip.compress(raw, mtime=0) if compression == "gzip" else raw


def pack_bytes(tiles: dict[tuple[int, int, int], bytes], *, tile_type: str = "mvt", tile_compression: str = "gzip",
               internal: str = "gzip", leaf_size: int | None = None, minzoom: int | None = None,
               maxzoom: int | None = None, bounds=(-180.0, -85.0511287, 180.0, 85.0511287)) -> bytes:
    """A PMTiles v3 file of these tiles. Equal tiles next to each other in tile-id order become one
    entry with a run length; equal tiles elsewhere share their bytes; `leaf_size` puts the entries
    in leaf directories of that many entries."""
    ordered = sorted((zxy_to_tileid(z, x, y), body) for (z, x, y), body in tiles.items())
    data = bytearray()
    where: dict[bytes, int] = {}
    entries: list[list[int]] = []
    last_body = None
    for tile_id, body in ordered:
        if entries and body == last_body and entries[-1][0] + entries[-1][1] == tile_id:
            entries[-1][1] += 1
            continue
        if body not in where:
            where[body] = len(data)
            data += body
        entries.append([tile_id, 1, where[body], len(body)])
        last_body = body
    entries_t = [tuple(entry) for entry in entries]
    leaves = bytearray()
    if leaf_size and len(entries_t) > leaf_size:
        root_entries = []
        for start in range(0, len(entries_t), leaf_size):
            chunk = entries_t[start:start + leaf_size]
            leaf = _squeeze(directory_bytes(chunk), internal)
            root_entries.append((chunk[0][0], 0, len(leaves), len(leaf)))
            leaves += leaf
    else:
        root_entries = entries_t
    root = _squeeze(directory_bytes(root_entries), internal)
    metadata = _squeeze(json.dumps({"name": "made-up server test pack", "attribution": "made up"}).encode(),
                        internal)
    zooms = [z for z, _x, _y in tiles] or [0]
    root_offset = HEADER_BYTES
    metadata_offset = root_offset + len(root)
    leaf_offset = metadata_offset + len(metadata)
    data_offset = leaf_offset + len(leaves)
    header = bytearray(HEADER_BYTES)
    header[0:8] = b"PMTiles\x03"
    struct.pack_into("<11Q", header, 8, root_offset, len(root), metadata_offset, len(metadata), leaf_offset,
                     len(leaves), data_offset, len(data), len(tiles), len(entries_t), len(where))
    header[96] = 1
    header[97] = COMPRESSIONS[internal]
    header[98] = COMPRESSIONS[tile_compression]
    header[99] = TILE_TYPES[tile_type]
    header[100] = min(zooms) if minzoom is None else minzoom
    header[101] = max(zooms) if maxzoom is None else maxzoom
    west, south, east, north = bounds
    struct.pack_into("<4i", header, 102, round(west * 1e7), round(south * 1e7), round(east * 1e7),
                     round(north * 1e7))
    header[118] = 0
    struct.pack_into("<2i", header, 119, 0, 0)
    return bytes(header) + root + metadata + bytes(leaves) + bytes(data)


def write_map(folder: Path, file: str, raw: bytes, build: str = BUILD, notes: dict | None = None) -> Path:
    """Writes a pack and its notes file (<file>.json) into `folder`."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / file
    path.write_bytes(raw)
    note = {"build": build, "source": "made up for the tests", "cut": "made up for the tests",
            "sha256": hashlib.sha256(raw).hexdigest()}
    (folder / (file + ".json")).write_text(json.dumps(notes if notes is not None else note), encoding="utf-8")
    return path


# ------------------------------------------------ the two made-up maps used by most tests

POINT = (13, 4301, 2900)            # a made-up deep tile of the street map (a place to look at)
LARGEST = (4, 9, 5)                 # where the made-up street map keeps its largest tile
LARGEST_BYTES = 1_048_576


def street_tiles() -> dict[tuple[int, int, int], bytes]:
    """Zoom 0-2 every tile, zoom 3 every tile with the "sea" half all the same (runs), one large
    tile at zoom 4, and a 3 x 3 patch at zoom 13."""
    tiles = {}
    for z in range(3):
        for x in range(1 << z):
            for y in range(1 << z):
                tiles[(z, x, y)] = mvt(f"{z}/{x}/{y}")
    sea = mvt("open sea")
    for x in range(8):
        for y in range(8):
            tiles[(3, x, y)] = sea if x < 4 else mvt(f"3/{x}/{y}")
    tiles[LARGEST] = mvt("large") + bytes(range(256)) * (LARGEST_BYTES // 256)
    z, cx, cy = POINT
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            tiles[(z, cx + dx, cy + dy)] = mvt(f"{z}/{cx + dx}/{cy + dy}")
    return tiles


def satellite_tiles() -> dict[tuple[int, int, int], bytes]:
    tiles = {}
    for z in range(3):
        for x in range(1 << z):
            for y in range(1 << z):
                tiles[(z, x, y)] = webp(f"{z}/{x}/{y}")
    tiles[(10, 537, 358)] = webp("10/537/358", 2000)
    return tiles


def street_pack(**options) -> bytes:
    return pack_bytes(street_tiles(), maxzoom=13, leaf_size=8, **options)


def satellite_pack(**options) -> bytes:
    return pack_bytes(satellite_tiles(), tile_type="webp", tile_compression="none", internal="none", maxzoom=10,
                      **options)
