"""Tiny made-up PMTiles (version 3) files for the tests of the Map library.

No real map data and nothing fetched: a header, an empty root directory and
a small metadata object. A reader that asks for a tile finds none, so a map
drawn from one is just its background. The tile type (byte 99) is what the
tests care about: 1 vector, 2 png, 3 jpeg, 4 webp, 5 avif.

The one exception is the made-up TERRAIN pack (`terrain_pack`): real
512-pixel terrarium PNG tiles of two made-up cone mountains in a made-up
patch of land, only where there is land (Mapterhorn leaves the sea out too),
so the Terrain look has heights to shade, colour and draw contour lines from.

And the made-up SEABED pack (`seabed_pack`): 512-pixel terrarium PNG tiles
of made-up depths (deeper away from the equator and in waves round the
world, 0 m on two made-up patches of land: the terrain pack's, and a made-up
continent), the whole world to zoom 2 and only a patch of the Atlantic off
Africa deeper (SEABED_DETAIL), so the Seabed look has depths to colour, shade and
draw contours from. And the made-up TECTONIC PLATES file (`plates_file`): a
few made-up boundary lines of each kind and two plates' names, in the form
tools/make_plates.py writes.

And the made-up SATELLITE pack (`satellite_pack`): 512-pixel PNG tiles of
two plain made-up colours, SAT_LAND and SAT_SEA, round a made-up point
(SAT_POINT): the whole world to zoom 2 (sea, the point's tile land), then the
3 x 3 tiles round the point to zoom 8 (the middle one land, the ring sea), and
only the middle tile (land) at zoom 9 and on, as the real file has the open
sea only to zoom 8. Named satellite-z10 (or satellite-z9) it is the
catalogue's satellite map, so the Satellite look has pictures to draw.

    python tests/helpers/tinypacks.py <folder> world-z13:vector:13 satellite-z14:webp:14
    python tests/helpers/tinypacks.py <folder> terrain-z8:terrain:6
    python tests/helpers/tinypacks.py <folder> seabed-z7:seabed:2 plates-pb2002:plates:0
    python tests/helpers/tinypacks.py <folder> satellite-z10:satellite:10

Standard library only (the window tests run it too).
"""

import json
import math
import struct
import sys
import zlib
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


# ------------------------------------------------------------ the terrain pack

# The made-up land: a patch around 8 E, 46 N with two cone mountains on a
# low plain. Every figure is made up; it only has to look like hills.
LAND = (4.0, 43.0, 12.0, 49.0)                       # west, south, east, north
PEAKS = ((8.0, 46.0, 3800.0, 1.6), (9.6, 45.0, 1900.0, 0.9))   # lon, lat, height (m), radius (degrees)
PLAIN = 180.0
TILE_PIXELS = 512


def made_up_height(lon: float, lat: float) -> float | None:
    """Metres above the sea at a point of the made-up land, or None at sea."""
    west, south, east, north = LAND
    if not (west <= lon <= east and south <= lat <= north):
        return None
    height = PLAIN
    for peak_lon, peak_lat, top, radius in PEAKS:
        distance = math.hypot((lon - peak_lon) * math.cos(math.radians(lat)), lat - peak_lat)
        if distance < radius:
            height = max(height, PLAIN + (top - PLAIN) * (1 - distance / radius))
    return height


def _lon_lat(z: int, x: float, y: float) -> tuple[float, float]:
    n = 2 ** z
    lon = x / n * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lon, lat


def _tile_has_land(z: int, x: int, y: int) -> bool:
    west, north = _lon_lat(z, x, y)
    east, south = _lon_lat(z, x + 1, y + 1)
    land_w, land_s, land_e, land_n = LAND
    return west < land_e and east > land_w and south < land_n and north > land_s


def _png(width: int, height: int, rows: list[bytes]) -> bytes:
    """An RGB PNG (8 bits a channel), each row filtered with "Up"."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    raw = bytearray()
    previous = bytes(width * 3)
    for row in rows:
        raw.append(2)                                 # filter: Up
        raw.extend(bytes((a - b) & 0xFF for a, b in zip(row, previous)))
        previous = row
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


def terrarium_tile(z: int, x: int, y: int, pixels: int = TILE_PIXELS) -> bytes:
    """One terrarium PNG tile: height + 32768 = R * 256 + G + B / 256. The sea is 0 m."""
    rows = []
    for row in range(pixels):
        line = bytearray()
        lat = _lon_lat(z, x, y + (row + 0.5) / pixels)[1]
        for column in range(pixels):
            lon = -180.0 + (x + (column + 0.5) / pixels) / 2 ** z * 360.0
            height = made_up_height(lon, lat) or 0.0
            value = height + 32768.0
            red = int(value // 256)
            green = int(value) % 256
            blue = int((value - int(value)) * 256)
            line += bytes((red, green, blue))
        rows.append(bytes(line))
    return _png(pixels, pixels, rows)


def zxy_to_tileid(z: int, x: int, y: int) -> int:
    """The PMTiles tile id: tiles of all lower zooms, then the Hilbert curve."""
    tile_id = ((1 << (z * 2)) - 1) // 3
    a = z - 1
    while a >= 0:
        s = 1 << a
        rx = 1 if x & s else 0
        ry = 1 if y & s else 0
        tile_id += s * s * ((3 * rx) ^ ry)
        if ry == 0:
            if rx == 1:
                x = s - 1 - x
                y = s - 1 - y
            x, y = y, x
        a -= 1
    return tile_id


def _varint(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def _directory(entries: list[tuple[int, int, int]]) -> bytes:
    """A PMTiles v3 directory of (tile id, offset, length), sorted, run length 1."""
    out = bytearray(_varint(len(entries)))
    last = 0
    for tile_id, _offset, _length in entries:
        out += _varint(tile_id - last)
        last = tile_id
    for _ in entries:
        out += _varint(1)
    for _tile_id, _offset, length in entries:
        out += _varint(length)
    for at, (_tile_id, offset, length) in enumerate(entries):
        previous = entries[at - 1] if at else None
        out += _varint(0 if previous and offset == previous[1] + previous[2] else offset + 1)
    return bytes(out)


def terrain_pack_bytes(maxzoom: int, pixels: int = TILE_PIXELS) -> bytes:
    """A small made-up terrain pack: PNG terrarium tiles of zoom 0 to `maxzoom`, land only."""
    tiles = []
    for z in range(maxzoom + 1):
        for x in range(2 ** z):
            for y in range(2 ** z):
                if _tile_has_land(z, x, y):
                    tiles.append((zxy_to_tileid(z, x, y), terrarium_tile(z, x, y, pixels)))
    tiles.sort()
    entries, data, offset = [], bytearray(), 0
    for tile_id, body in tiles:
        entries.append((tile_id, offset, len(body)))
        data += body
        offset += len(body)
    root = _directory(entries)
    metadata = json.dumps({"name": "made-up terrain pack", "encoding": "terrarium",
                           "attribution": "made up for the tests"}).encode()
    root_offset = HEADER_BYTES
    metadata_offset = root_offset + len(root)
    data_offset = metadata_offset + len(metadata)
    header = bytearray(HEADER_BYTES)
    header[0:8] = b"PMTiles\x03"
    struct.pack_into("<QQQQQQQQ", header, 8,
                     root_offset, len(root), metadata_offset, len(metadata),
                     0, 0, data_offset, len(data))
    struct.pack_into("<QQQ", header, 72, len(entries), len(entries), len(entries))
    header[96] = 1                                   # clustered
    header[97] = 1                                   # internal compression: none
    header[98] = 1                                   # tile compression: none
    header[99] = TILE_TYPES["png"]
    header[100] = 0
    header[101] = maxzoom
    west, south, east, north = LAND
    struct.pack_into("<iiii", header, 102, int(west * 1e7), int(south * 1e7), int(east * 1e7), int(north * 1e7))
    header[118] = maxzoom
    struct.pack_into("<ii", header, 119, int(8.0 * 1e7), int(46.0 * 1e7))
    return bytes(header) + root + metadata + bytes(data)


# ------------------------------------------------------------- the seabed pack

# The made-up seabed's land: the terrain pack's patch, and a made-up continent (west, south, east, north).
SEABED_LAND = (LAND, (-10.0, -20.0, 30.0, 40.0))
# Where a made-up seabed pack deeper than zoom 2 has its deeper tiles: the Atlantic off Africa, all sea.
SEABED_DETAIL = (-45.0, -12.0, -5.0, 12.0)


def made_up_depth(lon: float, lat: float) -> int:
    """Whole metres at a point of the made-up seabed: 0 on its land, else -300 m less 60 m a degree from the
    equator, less up to 3,000 m in three waves round the world."""
    if any(west <= lon <= east and south <= lat <= north for west, south, east, north in SEABED_LAND):
        return 0
    return -round(300 + 60 * abs(lat) + 1500 * (1 + math.sin(math.radians(lon) * 3)))


def seabed_tile(z: int, x: int, y: int, pixels: int = TILE_PIXELS) -> bytes:
    """One terrarium PNG tile of the made-up seabed (blue 0: whole metres): made_up_depth at each pixel."""
    lons = [-180.0 + (x + (column + 0.5) / pixels) / 2 ** z * 360.0 for column in range(pixels)]
    waves = [300 + 1500 * (1 + math.sin(math.radians(lon) * 3)) for lon in lons]
    land = bytes((128, 0, 0))                         # 0 m
    rows = []
    for row in range(pixels):
        lat = _lon_lat(z, x, y + (row + 0.5) / pixels)[1]
        boxes = [(west, east) for west, south, east, north in SEABED_LAND if south <= lat <= north]
        line = bytearray()
        for lon, wave in zip(lons, waves):
            if boxes and any(west <= lon <= east for west, east in boxes):
                line += land
                continue
            value = 32768 - round(wave + 60 * abs(lat))
            line += bytes((value >> 8, value & 255, 0))
        rows.append(bytes(line))
    return _png(pixels, pixels, rows)


def _pack_of(tiles: list[tuple[int, bytes]], tile_type: str, maxzoom: int, name: str,
             bounds: tuple[float, float, float, float], centre: tuple[float, float]) -> bytes:
    """A PMTiles v3 file of these (tile id, bytes), uncompressed directories, one entry per tile."""
    tiles = sorted(tiles)
    entries, data, offset = [], bytearray(), 0
    for tile_id, body in tiles:
        entries.append((tile_id, offset, len(body)))
        data += body
        offset += len(body)
    root = _directory(entries)
    metadata = json.dumps({"name": name, "encoding": "terrarium", "attribution": "made up for the tests"}).encode()
    root_offset = HEADER_BYTES
    metadata_offset = root_offset + len(root)
    data_offset = metadata_offset + len(metadata)
    header = bytearray(HEADER_BYTES)
    header[0:8] = b"PMTiles\x03"
    struct.pack_into("<QQQQQQQQ", header, 8,
                     root_offset, len(root), metadata_offset, len(metadata),
                     0, 0, data_offset, len(data))
    struct.pack_into("<QQQ", header, 72, len(entries), len(entries), len(entries))
    header[96] = 1                                   # clustered
    header[97] = 1                                   # internal compression: none
    header[98] = 1                                   # tile compression: none
    header[99] = TILE_TYPES[tile_type]
    header[100] = 0
    header[101] = maxzoom
    west, south, east, north = bounds
    struct.pack_into("<iiii", header, 102, int(west * 1e7), int(south * 1e7), int(east * 1e7), int(north * 1e7))
    header[118] = 0
    struct.pack_into("<ii", header, 119, int(centre[0] * 1e7), int(centre[1] * 1e7))
    return bytes(header) + root + metadata + bytes(data)


def _tile_meets(z: int, x: int, y: int, box: tuple[float, float, float, float]) -> bool:
    west, south, east, north = box
    side = 2 ** z
    lon_west, lon_east = x / side * 360.0 - 180.0, (x + 1) / side * 360.0 - 180.0
    lat_north = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / side))))
    lat_south = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / side))))
    return lon_west < east and lon_east > west and lat_south < north and lat_north > south


def seabed_pack_bytes(maxzoom: int = 2, pixels: int = TILE_PIXELS) -> bytes:
    """A small made-up seabed pack: terrarium PNG tiles of zoom 0 to `maxzoom`, the whole world to zoom 2 and only
    the tiles of SEABED_DETAIL beyond (so that a deeper pack is still quick to make)."""
    tiles = [(zxy_to_tileid(z, x, y), seabed_tile(z, x, y, pixels))
             for z in range(maxzoom + 1) for x in range(2 ** z) for y in range(2 ** z)
             if z <= 2 or _tile_meets(z, x, y, SEABED_DETAIL)]
    return _pack_of(tiles, "png", maxzoom, "made-up seabed pack", (-180.0, -85.05, 180.0, 85.05), (0.0, 0.0))


def seabed_pack(path: Path, maxzoom: int = 2, pixels: int = TILE_PIXELS) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(seabed_pack_bytes(maxzoom, pixels))
    return path


# --------------------------------------------------------- the plates file

# Made-up boundary lines: (kind, plates, points). The trench's overriding plate is on its left.
MADE_UP_BOUNDARIES = (
    ("ridge", "AA-BB", [[-30.0, -40.0], [-28.0, 0.0], [-31.0, 40.0]]),
    ("trench", "CC/DD", [[140.0, 30.0], [142.0, 38.0], [144.0, 45.0]]),
    ("transform", "AA-CC", [[-100.0, 5.0], [-90.0, 5.0]]),
    ("convergent", "BB-DD", [[60.0, 25.0], [75.0, 30.0], [90.0, 28.0]]),
    ("ridge", "EE-FF", [[179.0, -50.0], [181.0, -55.0]]),
)
MADE_UP_PLATES = (("Made-up East Plate", "ME", [100.0, 10.0]), ("Made-up West Plate", "MW", [-60.0, 0.0]))


def plates_file(path: Path) -> Path:
    """A made-up tectonic plates file, as tools/make_plates.py writes one."""
    features = [{"type": "Feature", "properties": {"kind": kind, "plates": plates, "mm_a": 20.0},
                 "geometry": {"type": "LineString", "coordinates": points}}
                for kind, plates, points in MADE_UP_BOUNDARIES]
    features += [{"type": "Feature", "properties": {"kind": "plate", "name": name, "code": code},
                  "geometry": {"type": "Point", "coordinates": point}} for name, code, point in MADE_UP_PLATES]
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"type": "FeatureCollection", "attribution": "made up for the tests",
                                "features": features}), encoding="utf-8")
    return path


def terrain_pack(path: Path, maxzoom: int, pixels: int = TILE_PIXELS) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(terrain_pack_bytes(maxzoom, pixels))
    return path


# ------------------------------------------------------- the satellite pack

SAT_LAND = (52, 110, 60)
SAT_SEA = (14, 44, 92)
SAT_POINT = (8.5, 46.5)                               # lon, lat
SAT_SEA_TO = 8                                        # the open sea's last zoom (as the real file's)


def _tile_of(z: int, lon: float, lat: float) -> tuple[int, int]:
    side = 2 ** z
    x = int((lon + 180.0) / 360.0 * side)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * side)
    return min(side - 1, max(0, x)), min(side - 1, max(0, y))


def plain_tile(colour: tuple[int, int, int], pixels: int = TILE_PIXELS) -> bytes:
    """A PNG tile of one colour."""
    row = bytes(colour) * pixels
    return _png(pixels, pixels, [row] * pixels)


def satellite_pack_bytes(maxzoom: int = 10, pixels: int = TILE_PIXELS) -> bytes:
    """A small made-up satellite pack: PNG tiles of zoom 0 to `maxzoom` (see the module's words)."""
    land, sea = plain_tile(SAT_LAND, pixels), plain_tile(SAT_SEA, pixels)
    tiles = []
    for z in range(maxzoom + 1):
        cx, cy = _tile_of(z, *SAT_POINT)
        if z <= 2:
            near = [(x, y) for x in range(2 ** z) for y in range(2 ** z)]
        elif z <= SAT_SEA_TO:
            near = [(cx + dx, cy + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)]
        else:
            near = [(cx, cy)]
        for x, y in near:
            tiles.append((zxy_to_tileid(z, x, y), land if (x, y) == (cx, cy) else sea))
    return _pack_of(tiles, "png", maxzoom, "made-up satellite pack", (-180.0, -85.05, 180.0, 85.05), SAT_POINT)


def satellite_pack(path: Path, maxzoom: int = 10, pixels: int = TILE_PIXELS) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(satellite_pack_bytes(maxzoom, pixels))
    return path


def main(arguments: list[str]) -> int:
    folder = Path(arguments[0])
    for spec in arguments[1:]:
        name, tiles, maxzoom = spec.split(":")
        if tiles == "terrain":
            terrain_pack(folder / f"{name}.pmtiles", int(maxzoom))
        elif tiles == "seabed":
            seabed_pack(folder / f"{name}.pmtiles", int(maxzoom))
        elif tiles == "satellite":
            satellite_pack(folder / f"{name}.pmtiles", int(maxzoom))
        elif tiles == "plates":
            plates_file(folder / f"{name}.geojson")
        else:
            tiny_pack(folder / f"{name}.pmtiles", int(maxzoom), tiles)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
