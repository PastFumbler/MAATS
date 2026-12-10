"""Read the layout of a VersaTiles version 2 file from its bytes: its header, its block index and the tile
index of each block; never the tiles themselves.

tools/get_pack.py uses it to measure the satellite's download (which ranges of VersaTiles' world file hold the
zooms a map needs), and tools/make_satellite.py to find each tile in what was downloaded
(docs/ARCHITECTURE.md, "Satellite (Map library)").

The layout (versatiles.org's own description of version 2, checked on the real file on 10 December 2026; every
number big-endian):

- the header, 66 bytes: "versatiles_v02", the tile format (u8: 0x12 is WebP), the packing of the tiles (u8:
  0 none), the lowest and highest zoom (u8 each), the bounds (4 x i32, degrees x 1e7: west, south, east,
  north), then the metadata's offset and length and the block index's offset and length (u64 each);
- the block index, packed with Brotli: one entry of 33 bytes per block of 256 x 256 tiles: the zoom (u8),
  the block's column and row (u32 each), the first and last column and row of tiles it holds (u8 each), where
  its tiles begin in the file (u64), their length (u64) and the length of its tile index (u32);
- each block's tile index, packed with Brotli, right after its tiles: 12 bytes per tile of the block's range,
  row by row: where the tile begins, counted from the block's start (u64), and its length (u32; 0: no tile).
  Two tiles may point at the same bytes (the same picture).

Standard library only, but Brotli: imported only when an index is unpacked (unbrotli), so that the tool can
start, and say plainly what is missing, without it.
"""

import struct
from dataclasses import dataclass

HEADER_BYTES = 66
MAGIC = b"versatiles_v02"
WEBP = 0x12
NO_PACKING = 0
BLOCK_ENTRY = 33
TILE_ENTRY = 12
BLOCK_SIDE = 256
# The most a packed block index or tile index may be (the real file's block index is 33,103 bytes; its
# largest tile index of zoom 0 to 10 well under 1 MB).
INDEX_MOST = 4 * 1024 * 1024
# The most a tile index may be once unpacked: a block of 256 x 256 tiles.
UNPACKED_MOST = BLOCK_SIDE * BLOCK_SIDE * TILE_ENTRY
# The most a block index may be once unpacked (about a million blocks; the real file has 1,733).
BLOCKS_UNPACKED_MOST = 32 * 1024 * 1024


class NotUsable(ValueError):
    """The bytes are not laid out the way this reader reads them: one plain reason."""


class NoBrotli(Exception):
    """The Brotli package is missing from this Python."""


@dataclass(frozen=True)
class Header:
    tile_format: int
    packing: int
    min_zoom: int
    max_zoom: int
    bbox_e7: tuple[int, int, int, int]
    meta_offset: int
    meta_length: int
    index_offset: int
    index_length: int


@dataclass(frozen=True)
class Block:
    level: int
    bx: int
    by: int
    col_min: int
    row_min: int
    col_max: int
    row_max: int
    offset: int
    tiles_length: int
    index_length: int

    @property
    def index_offset(self) -> int:
        """Where the block's tile index begins in the file: right after its tiles."""
        return self.offset + self.tiles_length

    @property
    def end(self) -> int:
        """The first byte after the block (its tiles and its tile index)."""
        return self.offset + self.tiles_length + self.index_length

    @property
    def slots(self) -> int:
        """The tiles of the block's range, present or not."""
        return (self.col_max - self.col_min + 1) * (self.row_max - self.row_min + 1)


def read_header(data: bytes) -> Header:
    """The header from the file's first 66 bytes (or more)."""
    if len(data) < HEADER_BYTES:
        raise NotUsable("the file is shorter than its header")
    if data[:len(MAGIC)] != MAGIC:
        raise NotUsable("not a VersaTiles version 2 file")
    tile_format, packing, min_zoom, max_zoom = data[14], data[15], data[16], data[17]
    bbox = struct.unpack_from(">4i", data, 18)
    meta_offset, meta_length, index_offset, index_length = struct.unpack_from(">4Q", data, 34)
    if min_zoom > max_zoom or max_zoom > 30:
        raise NotUsable(f"zoom {min_zoom} to {max_zoom} is not a range of zooms")
    return Header(tile_format, packing, min_zoom, max_zoom, tuple(bbox), meta_offset, meta_length,
                  index_offset, index_length)


def unbrotli(data: bytes, expected_len: int | None = None) -> bytes:
    """Unpack a Brotli-packed index; NoBrotli when this Python lacks Brotli, NotUsable when the bytes are not
    Brotli or not `expected_len` long once unpacked."""
    try:
        import brotli
    except ImportError:
        raise NoBrotli() from None
    if len(data) > INDEX_MOST:
        raise NotUsable("an index is far bigger than expected")
    # Unpacked with a cap: a damaged index could otherwise unpack to gigabytes before its length is checked.
    limit = expected_len if expected_len is not None else BLOCKS_UNPACKED_MOST
    try:
        unpacker = brotli.Decompressor()
        unpacked = unpacker.process(data, output_buffer_limit=limit + 1)
        whole = unpacker.is_finished()
    except brotli.error:
        raise NotUsable("an index is not packed with Brotli") from None
    if len(unpacked) > limit:
        raise NotUsable(f"an index is more than {limit} bytes once unpacked")
    if not whole:
        raise NotUsable("an index is cut short, or not packed with Brotli")
    if expected_len is not None and len(unpacked) != expected_len:
        raise NotUsable(f"an index is {len(unpacked)} bytes once unpacked, not {expected_len}")
    return unpacked


def read_blocks(unpacked: bytes) -> list[Block]:
    """The blocks of an unpacked block index."""
    if not unpacked or len(unpacked) % BLOCK_ENTRY:
        raise NotUsable("the block index is not a whole number of entries")
    blocks = []
    for at in range(0, len(unpacked), BLOCK_ENTRY):
        level, bx, by, col_min, row_min, col_max, row_max, offset, tiles_length, index_length = \
            struct.unpack_from(">BIIBBBBQQI", unpacked, at)
        if col_min > col_max or row_min > row_max:
            raise NotUsable("a block's range of tiles is empty")
        side = 1 << level if level < 31 else 0
        if level > 30 or bx * BLOCK_SIDE >= max(side, 1) or by * BLOCK_SIDE >= max(side, 1):
            raise NotUsable("a block lies outside its zoom")
        if index_length == 0 or index_length > INDEX_MOST:
            raise NotUsable("a block's tile index has no sensible length")
        blocks.append(Block(level, bx, by, col_min, row_min, col_max, row_max, offset, tiles_length,
                            index_length))
    return blocks


def needed(blocks: list[Block], maxzoom: int) -> list[Block]:
    """The blocks of zoom 0 to `maxzoom`, in the order they lie in the file. Every zoom must have one."""
    wanted = sorted((one for one in blocks if one.level <= maxzoom), key=lambda one: one.offset)
    missing = sorted(set(range(maxzoom + 1)) - {one.level for one in wanted})
    if missing:
        raise NotUsable(f"the file has no tiles of zoom {missing[0]}")
    for before, after in zip(wanted, wanted[1:]):
        if after.offset < before.end:
            raise NotUsable("two blocks of the file overlap")
    return wanted


def plan_runs(blocks: list[Block]) -> list[tuple[int, int]]:
    """The ranges to download (start, end not included): blocks that follow one another without a gap are
    one run. `blocks` in the order of the file (needed())."""
    runs: list[list[int]] = []
    for one in blocks:
        if runs and runs[-1][1] == one.offset:
            runs[-1][1] = one.end
        else:
            runs.append([one.offset, one.end])
    return [(start, end) for start, end in runs]


def tiles_of(block: Block, index: bytes) -> list[tuple[int, int, int, int]]:
    """The tiles of a block from its tile index (packed, as in the file): (x, y, where in the file, length);
    a slot of length 0 (no tile) is left out."""
    unpacked = unbrotli(index, block.slots * TILE_ENTRY)
    found = []
    width = block.col_max - block.col_min + 1
    for slot in range(block.slots):
        offset, length = struct.unpack_from(">QI", unpacked, slot * TILE_ENTRY)
        if length == 0:
            continue
        if offset + length > block.tiles_length:
            raise NotUsable("a tile lies outside its block")
        row, col = divmod(slot, width)
        x = block.bx * BLOCK_SIDE + block.col_min + col
        y = block.by * BLOCK_SIDE + block.row_min + row
        found.append((x, y, block.offset + offset, length))
    return found
