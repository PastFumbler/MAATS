"""Made-up Cloud Optimized GeoTIFFs for the seabed's tests (docs/ARCHITECTURE.md, "Seabed (Map library)").

`made_up_cog(grid)` writes a whole-world grid (a numpy array, north up, from
180 degrees west) as GDAL lays out a COG: the images' tags first (the full
size, then smaller copies, each half the one before), then every tile,
packed with DEFLATE, each with GDAL's 4-byte leader and trailer. BigTIFF or
classic, little-endian. Made-up depths only: no map data is ever in the
repository.

`made_up_depths(width)` and `made_up_land(depths)` make a small made-up
world: deeper towards the middle of each ocean band, a square continent, and
depths that tell latitude apart (so the tests can find each on its Web
Mercator row).
"""

import struct
import zlib

import numpy as np

TAGS_TYPES = {"short": 3, "long": 4, "long8": 16, "double": 12, "ascii": 2}


def made_up_depths(width: int = 1024) -> np.ndarray:
    """A world `width` x width/2 cells: the depth in metres is -(10 * the cell's row) - 1000 at sea (so a
    row's depth tells its latitude), the land (a block from 10W to 30E, 20S to 40N) +500."""
    height = width // 2
    rows = np.arange(height, dtype=np.int32)[:, None]
    depths = np.broadcast_to(-(10 * rows) - 1000, (height, width)).astype(np.int16).copy()
    land = made_up_land_mask(width)
    depths[land] = 500
    return depths


def made_up_land_mask(width: int) -> np.ndarray:
    height = width // 2
    lat = 90 - (np.arange(height) + 0.5) * 180 / height
    lon = -180 + (np.arange(width) + 0.5) * 360 / width
    return ((lat[:, None] > -20) & (lat[:, None] < 40)) & ((lon[None, :] > -10) & (lon[None, :] < 30))


def made_up_tid(depths: np.ndarray) -> np.ndarray:
    """The Type Identifier: 0 on the land, 11 (a made-up "measured") at sea."""
    width = depths.shape[1]
    return np.where(made_up_land_mask(width), 0, 11).astype(np.int8)


def _tiles(image: np.ndarray, tile: int, fill) -> list[bytes]:
    height, width = image.shape
    out = []
    for row in range(0, height, tile):
        for column in range(0, width, tile):
            piece = np.full((tile, tile), fill, image.dtype)
            part = image[row:row + tile, column:column + tile]
            piece[:part.shape[0], :part.shape[1]] = part
            out.append(zlib.compress(piece.astype(image.dtype.newbyteorder("<")).tobytes(), 6))
    return out


def made_up_cog(grid: np.ndarray, tile: int = 256, levels: int = 2, big: bool = True, nodata: str = "-32767",
                compression: int = 8, geo: bool = True) -> bytes:
    """The grid as a COG: `levels` images (the full size, then each half the one before), tiles of `tile`."""
    images = [grid]
    for _ in range(1, levels):
        last = images[-1]
        images.append(last[::2, ::2].copy())
    sample_format = 2 if grid.dtype.kind == "i" else 1
    bits = grid.dtype.itemsize * 8
    packed = [_tiles(image, tile, 0) for image in images]
    if compression == 1:
        packed = [[zlib.decompress(one) for one in tiles] for tiles in packed]

    entry_size, count_size, offset_size = (20, 8, 8) if big else (12, 2, 4)
    ifd_sizes = []
    for level, image in enumerate(images):
        tags = 13 + (1 if level > 0 else 0) + (2 if geo and level == 0 else 0) + (1 if nodata else 0)
        ifd_sizes.append(count_size + tags * entry_size + offset_size)
    # Lay out: header, then each IFD followed by its out-of-line values, then the tiles (smallest image first).
    header_size = 16 if big else 8
    at = header_size
    ifd_places = []
    extra_places = []
    for level, image in enumerate(images):
        ifd_places.append(at)
        at += ifd_sizes[level]
        count = len(packed[level])
        extras = {"offsets": count * 8 if big else count * 4, "counts": count * 8 if big else count * 4}
        if geo and level == 0:
            extras.update({"scale": 24, "tie": 48})
        if nodata:
            extras["nodata"] = len(nodata) + 1
        places = {}
        for name, size in extras.items():
            places[name] = at
            at += size + (size % 2)
        extra_places.append(places)
    data_start = at
    # Tiles: the smallest image first (as GDAL does), each with a 4-byte leader and a 4-byte trailer.
    offsets = [None] * len(images)
    body = bytearray()
    for level in reversed(range(len(images))):
        level_offsets = []
        for one in packed[level]:
            body += struct.pack("<I", len(one))
            level_offsets.append(data_start + len(body))
            body += one
            body += one[-4:]
        offsets[level] = level_offsets
    out = bytearray(data_start)
    if big:
        out[0:16] = b"II" + struct.pack("<HHHQ", 43, 8, 0, ifd_places[0])
    else:
        out[0:8] = b"II" + struct.pack("<HI", 42, ifd_places[0])
    for level, image in enumerate(images):
        height, width = image.shape
        places = extra_places[level]
        count = len(packed[level])
        long_kind = "long8" if big else "long"
        letter = "Q" if big else "I"
        entries = []

        def tag(number, kind, values, place=None):
            entries.append((number, kind, values, place))

        if level > 0:
            tag(254, "long", [1])
        tag(256, "long", [width])
        tag(257, "long", [height])
        tag(258, "short", [bits])
        tag(259, "short", [compression])
        tag(262, "short", [1])
        tag(277, "short", [1])
        tag(284, "short", [1])
        tag(317, "short", [1])
        tag(322, "short", [tile])
        tag(323, "short", [tile])
        tag(324, long_kind, offsets[level], places["offsets"])
        tag(325, long_kind, [len(one) for one in packed[level]], places["counts"])
        tag(339, "short", [sample_format])
        if geo and level == 0:
            cell = 360 / width
            tag(33550, "double", [cell, 180 / height, 0.0], places["scale"])
            tag(33922, "double", [0.0, 0.0, 0.0, -180.0, 90.0, 0.0], places["tie"])
        if nodata:
            tag(42113, "ascii", nodata.encode() + b"\0", places["nodata"])
        entries.sort()
        ifd = bytearray()
        ifd += struct.pack("<Q" if big else "<H", len(entries))
        for number, kind, values, place in entries:
            type_id = TAGS_TYPES[kind]
            if kind == "ascii":
                raw, many = bytes(values), len(values)
            else:
                code = {"short": "H", "long": "I", "long8": "Q", "double": "d"}[kind]
                raw, many = struct.pack("<" + code * len(values), *values), len(values)
            ifd += struct.pack("<HH", number, type_id)
            ifd += struct.pack("<Q" if big else "<I", many)
            if len(raw) <= offset_size:
                ifd += raw.ljust(offset_size, b"\0")
            else:
                ifd += struct.pack("<" + letter, place)
                out[place:place + len(raw)] = raw
        next_ifd = ifd_places[level + 1] if level + 1 < len(images) else 0
        ifd += struct.pack("<" + ("Q" if big else "I"), next_ifd)
        where = ifd_places[level]
        # The IFD's room was counted for the most tags; fewer leave zeros after it.
        out[where:where + len(ifd)] = ifd
    return bytes(out) + bytes(body)
