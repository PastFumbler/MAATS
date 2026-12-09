"""Read the layout of a tiled GeoTIFF (a Cloud Optimized GeoTIFF, classic or
BigTIFF) from its first bytes, and plan which byte ranges hold its tiles.

tools/get_pack.py reads the seabed's two files with it (GEBCO's grid of
depths and its Type Identifier, docs/ARCHITECTURE.md, "Seabed (Map
library)") to ask the server for only the tiles of one level, in long runs;
tools/make_seabed.py reads the same layout back from what was downloaded.
Standard library only (struct and zlib): no GDAL, no tifffile.

    layers = read_layers(first_bytes)      # NeedMore(n): read the first n bytes, then ask again
    runs = plan_runs(layer.offsets, layer.counts)
"""

import struct
import zlib

# The tags read (TIFF 6.0, the TIFF Tiled Images note, GeoTIFF 1.1 and GDAL's nodata).
NEW_SUBFILE_TYPE, WIDTH, HEIGHT, BITS, COMPRESSION = 254, 256, 257, 258, 259
MASK_BIT = 4  # NewSubfileType: a transparency mask (of the full image, or with bit 1, of an overview)
SAMPLES, PREDICTOR, TILE_WIDTH, TILE_HEIGHT = 277, 317, 322, 323
TILE_OFFSETS, TILE_COUNTS, SAMPLE_FORMAT = 324, 325, 339
PIXEL_SCALE, TIEPOINT, GDAL_NODATA = 33550, 33922, 42113

# Field types: (struct letter, bytes).
_TYPES = {1: ("B", 1), 2: ("s", 1), 3: ("H", 2), 4: ("I", 4), 5: ("II", 8), 6: ("b", 1), 7: ("B", 1),
          8: ("h", 2), 9: ("i", 4), 11: ("f", 4), 12: ("d", 8), 16: ("Q", 8), 17: ("q", 8), 18: ("Q", 8)}
# The most IFDs followed, and the most tiles one layer may name (GEBCO's deepest has 14,365).
MOST_LAYERS = 32
MOST_TILES = 4_000_000
# Tiles closer than this in the file are fetched in one range (GDAL's COGs leave 8 bytes between tiles).
RUN_GAP = 64 * 1024
# A run is cut into ranges of at most this size, so that a pause or a dropped connection loses little.
RUN_MOST = 64 * 1024 * 1024
COMPRESSIONS = {1: "none", 8: "deflate", 32946: "deflate"}


class NeedMore(Exception):
    """The layout goes on past the bytes given: read the first `needed` bytes, then ask again."""

    def __init__(self, needed: int):
        super().__init__(f"the first {needed} bytes are needed")
        self.needed = needed


class NotUsable(ValueError):
    """Not a tiled TIFF this reader can use: the plain reason."""


class Layer:
    """One image of the file (the full size, or one of its smaller copies)."""

    def __init__(self, fields: dict):
        self.fields = fields
        self.width = _one(fields, WIDTH)
        self.height = _one(fields, HEIGHT)
        self.tile_width = _one(fields, TILE_WIDTH)
        self.tile_height = _one(fields, TILE_HEIGHT)
        self.bits = _one(fields, BITS, 1)
        self.samples = _one(fields, SAMPLES, 1)
        self.sample_format = _one(fields, SAMPLE_FORMAT, 1)
        self.compression = _one(fields, COMPRESSION, 1)
        self.predictor = _one(fields, PREDICTOR, 1)
        self.reduced = bool(_one(fields, NEW_SUBFILE_TYPE, 0) & 1)
        self.offsets = tuple(fields[TILE_OFFSETS])
        self.counts = tuple(fields[TILE_COUNTS])
        self.scale = fields.get(PIXEL_SCALE)
        self.tiepoint = fields.get(TIEPOINT)
        nodata = fields.get(GDAL_NODATA)
        try:
            self.nodata = float(nodata.split(b"\0")[0]) if isinstance(nodata, bytes) and nodata.strip(b"\0") else None
        except ValueError:
            self.nodata = None

    @property
    def across(self) -> int:
        """Tiles across one row of tiles."""
        return -(-self.width // self.tile_width)

    @property
    def down(self) -> int:
        """Rows of tiles."""
        return -(-self.height // self.tile_height)

    def tile_index(self, column: int, row: int) -> int:
        return row * self.across + column

    def dtype(self) -> str:
        """The numpy type of one sample, little-endian ("<i2", "|i1", ...: read_layers takes only "II" files),
        or "" when not a plain number."""
        kind = {1: "u", 2: "i", 3: "f"}.get(self.sample_format, "")
        if not kind or self.bits not in (8, 16, 32, 64) or (kind == "f" and self.bits < 32):
            return ""
        size = self.bits // 8
        return f"|{kind}1" if size == 1 else f"<{kind}{size}"


def _one(fields: dict, tag: int, default=None):
    value = fields.get(tag)
    if value is None:
        if default is None:
            raise NotUsable(f"the TIFF lacks tag {tag}")
        return default
    return value[0] if isinstance(value, tuple) else value


def read_layers(data: bytes) -> list[Layer]:
    """Every image of the file, in the file's order (the first is the full size), from its first bytes; a
    transparency mask (NewSubfileType bit 4) is not an image of depths and is left out, so a level is the
    n-th image that is not a mask. Raises NeedMore when the images' tags or tile tables go on past `data`,
    NotUsable when it is not a tiled little-endian TIFF ("II": the samples are read as little-endian)."""
    if len(data) < 16:
        raise NeedMore(16)
    if data[:2] == b"MM":
        raise NotUsable("a big-endian TIFF ('MM'), which this reader does not read")
    if data[:2] != b"II":
        raise NotUsable("not a TIFF")
    order = "<"
    version = struct.unpack(order + "H", data[2:4])[0]
    if version == 43:
        big = True
        if struct.unpack(order + "HH", data[4:8]) != (8, 0):
            raise NotUsable("a BigTIFF with odd offsets")
        at = struct.unpack(order + "Q", data[8:16])[0]
    elif version == 42:
        big = False
        at = struct.unpack(order + "I", data[4:8])[0]
    else:
        raise NotUsable("not a TIFF")
    count_letter, count_size, entry_size, offset_letter, offset_size = (
        ("Q", 8, 20, "Q", 8) if big else ("H", 2, 12, "I", 4))
    layers = []
    seen = set()
    while at:
        if at in seen or len(layers) >= MOST_LAYERS:
            raise NotUsable("the TIFF's images go round in a loop")
        seen.add(at)
        if at + count_size > len(data):
            raise NeedMore(at + count_size)
        count = struct.unpack(order + count_letter, data[at:at + count_size])[0]
        start = at + count_size
        end = start + count * entry_size + offset_size
        if count > 4096:
            raise NotUsable("the TIFF has too many tags")
        if end > len(data):
            raise NeedMore(end)
        fields = {}
        for number in range(count):
            entry = data[start + number * entry_size:start + (number + 1) * entry_size]
            tag, kind = struct.unpack(order + "HH", entry[:4])
            if kind not in _TYPES:
                continue
            many = struct.unpack(order + count_letter.replace("H", "I"), entry[4:4 + offset_size])[0]
            letter, size = _TYPES[kind]
            length = size * many
            if tag in (TILE_OFFSETS, TILE_COUNTS) and many > MOST_TILES:
                raise NotUsable("the TIFF names far too many tiles")
            if length > 64 * 1024 * 1024:
                continue
            inline = entry[4 + offset_size:]
            if length <= offset_size:
                raw = inline[:length]
            else:
                where = struct.unpack(order + offset_letter, inline)[0]
                if where + length > len(data):
                    raise NeedMore(where + length)
                raw = data[where:where + length]
            if kind == 2 or tag == GDAL_NODATA:
                fields[tag] = bytes(raw)
            elif kind == 5:
                fields[tag] = struct.unpack(order + "I" * (2 * many), raw)
            else:
                fields[tag] = struct.unpack(order + letter * many, raw)
        at = struct.unpack(order + offset_letter, data[end - offset_size:end])[0]
        if NEW_SUBFILE_TYPE in fields and fields[NEW_SUBFILE_TYPE] and fields[NEW_SUBFILE_TYPE][0] & MASK_BIT:
            continue
        if TILE_OFFSETS not in fields or TILE_COUNTS not in fields:
            raise NotUsable("the TIFF is not in tiles")
        layer = Layer(fields)
        if len(layer.offsets) != len(layer.counts) or len(layer.offsets) < layer.across * layer.down:
            raise NotUsable("the TIFF's tile tables are incomplete")
        layers.append(layer)
    if not layers:
        raise NotUsable("the TIFF holds no image")
    return layers


def whole_world(layer: Layer) -> bool:
    """Whether the first image's place on the earth (GeoTIFF's pixel scale and tie point) is the whole world,
    plate carree, from 180 degrees west and 90 north (to half a cell)."""
    if not layer.scale or not layer.tiepoint or len(layer.scale) < 2 or len(layer.tiepoint) < 6:
        return False
    across, down = layer.scale[0], layer.scale[1]
    i, j, _k, lon, lat, _z = layer.tiepoint[:6]
    if across <= 0 or down <= 0 or i != 0 or j != 0:
        return False
    return (abs(lon + 180) <= across / 2 and abs(lat - 90) <= down / 2
            and abs(across * layer.width - 360) <= across and abs(down * layer.height - 180) <= down)


def plan_runs(offsets, counts, gap: int = RUN_GAP, most: int = RUN_MOST) -> list[tuple[int, int]]:
    """The byte ranges (start, end: end not included) that hold every tile named, in the file's order: tiles
    less than `gap` apart are one run, and no run is longer than `most` (unless one tile is)."""
    spans = sorted((offset, offset + count) for offset, count in zip(offsets, counts) if count > 0)
    runs: list[list[int]] = []
    for start, end in spans:
        if runs and start - runs[-1][1] <= gap and end - runs[-1][0] <= most:
            runs[-1][1] = max(runs[-1][1], end)
        else:
            runs.append([start, end])
    return [(start, end) for start, end in runs]


def inflate(raw: bytes, compression: int, expected: int) -> bytes:
    """A tile's bytes unpacked (DEFLATE, or none). Raises NotUsable when they are damaged."""
    if compression == 1:
        data = raw
    elif compression in (8, 32946):
        try:
            data = zlib.decompress(raw)
        except zlib.error as error:
            raise NotUsable(f"a tile is damaged ({error})") from None
    else:
        raise NotUsable(f"the TIFF is packed in a way this reader does not know (compression {compression})")
    if len(data) < expected:
        raise NotUsable("a tile is shorter than it should be")
    return data[:expected]
