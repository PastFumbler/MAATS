"""Tiny made-up PMTiles (version 3) files for the tests of the Map library.

No real map data and nothing fetched: a header, an empty root directory and
a small metadata object. A reader that asks for a tile finds none, so a map
drawn from one is just its background. The tile type (byte 99) is what the
tests care about: 1 vector, 2 png, 3 jpeg, 4 webp, 5 avif.

    python tests/helpers/tinypacks.py <folder> world-z13:vector:13 satellite-z14:webp:14

Standard library only (the window tests run it too).
"""

import json
import struct
import sys
from pathlib import Path

TILE_TYPES = {"vector": 1, "png": 2, "jpeg": 3, "webp": 4, "avif": 5, "unknown": 0}
HEADER_BYTES = 127


def tiny_pack_bytes(maxzoom: int, tiles: str = "vector", minzoom: int = 0, padding: int = 0) -> bytes:
    """The bytes of a tiny, valid PMTiles v3 file. `padding` adds made-up
    tile bytes, only to make the file bigger."""
    root = b"\x00"                                   # a directory of no entries (one varint: 0)
    metadata = json.dumps({"name": "made-up test pack", "vector_layers": []}).encode()
    root_offset = HEADER_BYTES
    metadata_offset = root_offset + len(root)
    data_offset = metadata_offset + len(metadata)
    header = bytearray(HEADER_BYTES)
    header[0:8] = b"PMTiles\x03"
    struct.pack_into("<QQQQQQQQ", header, 8,
                     root_offset, len(root), metadata_offset, len(metadata),
                     0, 0, data_offset, padding)
    struct.pack_into("<QQQ", header, 72, 0, 0, 0)
    header[96] = 1                                   # clustered
    header[97] = 1                                   # internal compression: none
    header[98] = 1                                   # tile compression: none
    header[99] = TILE_TYPES[tiles]
    header[100] = minzoom
    header[101] = maxzoom
    struct.pack_into("<iiii", header, 102, -1800000000, -850000000, 1800000000, 850000000)
    header[118] = 0
    struct.pack_into("<ii", header, 119, 0, 0)
    return bytes(header) + root + metadata + b"\x00" * padding


def tiny_pack(path: Path, maxzoom: int, tiles: str = "vector", minzoom: int = 0, padding: int = 0) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(tiny_pack_bytes(maxzoom, tiles, minzoom, padding))
    return path


def main(arguments: list[str]) -> int:
    folder = Path(arguments[0])
    for spec in arguments[1:]:
        name, tiles, maxzoom = spec.split(":")
        tiny_pack(folder / f"{name}.pmtiles", int(maxzoom), tiles)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
