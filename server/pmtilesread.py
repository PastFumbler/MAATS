"""A small PMTiles version 3 reader (docs/SERVER.md, "The maps and their notes files").

Reads the 127-byte header, the root directory and the leaf directories
(directories gzip-compressed or not; kept in memory, the leaves in a small
least-recently-used cache), follows run-length entries, and returns a tile's
bytes exactly as stored. The file is opened at the first tile and read with
plain reads (os.pread on Linux). Every offset and every read is checked, so a
damaged file, or one cut short while open, raises `Damaged` instead of sending
wrong bytes.

Error messages never hold a tile's zoom, x or y (they say where someone
looks); they name only what is wrong with the file.

Standard library only.
"""

from __future__ import annotations

import os
import struct
import threading
import zlib
from array import array
from bisect import bisect_right
from collections import OrderedDict
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path

MAGIC = b"PMTiles"
HEADER_BYTES = 127
COMPRESSION = {0: "unknown", 1: "none", 2: "gzip", 3: "brotli", 4: "zstd"}
TILE_TYPES = {0: "unknown", 1: "mvt", 2: "png", 3: "jpeg", 4: "webp", 5: "avif"}
MOST_DIRECTORY = 64 * 1024 * 1024        # a directory never unpacks bigger than this
MOST_DEPTH = 4                            # root plus at most three levels of leaves
MOST_ZOOM = 30
LEAVES_KEPT = 256
_PREAD = getattr(os, "pread", None)     # not on Windows


class Damaged(Exception):
    """The file is not a readable PMTiles version 3 file (the message says what is wrong)."""


@dataclass(frozen=True)
class Header:
    root_offset: int
    root_length: int
    metadata_offset: int
    metadata_length: int
    leaf_offset: int
    leaf_length: int
    data_offset: int
    data_length: int
    addressed_tiles: int
    tile_entries: int
    tile_contents: int
    clustered: bool
    internal_compression: int
    tile_compression: int
    tile_type: int
    minzoom: int
    maxzoom: int
    bounds: tuple[float, float, float, float]
    center_zoom: int
    center: tuple[float, float]

    @property
    def tile_type_name(self) -> str:
        return TILE_TYPES.get(self.tile_type, "unknown")

    @property
    def tile_compression_name(self) -> str:
        return COMPRESSION.get(self.tile_compression, "unknown")


def parse_header(raw: bytes, file_size: int | None = None) -> Header:
    """The header of a PMTiles v3 file from its first 127 bytes."""
    if len(raw) < HEADER_BYTES:
        raise Damaged("the file is shorter than a PMTiles header")
    if raw[:7] != MAGIC:
        raise Damaged("the file is not a PMTiles file")
    if raw[7] != 3:
        raise Damaged("the file is not PMTiles version 3")
    (root_offset, root_length, metadata_offset, metadata_length, leaf_offset, leaf_length,
     data_offset, data_length, addressed, entries, contents) = struct.unpack_from("<11Q", raw, 8)
    clustered, internal, tile_compression, tile_type, minzoom, maxzoom = raw[96:102]
    west, south, east, north = struct.unpack_from("<4i", raw, 102)
    center_zoom = raw[118]
    center_lon, center_lat = struct.unpack_from("<2i", raw, 119)
    header = Header(root_offset, root_length, metadata_offset, metadata_length, leaf_offset, leaf_length,
                    data_offset, data_length, addressed, entries, contents, bool(clustered), internal,
                    tile_compression, tile_type, minzoom, maxzoom,
                    (west / 1e7, south / 1e7, east / 1e7, north / 1e7), center_zoom,
                    (center_lon / 1e7, center_lat / 1e7))
    if internal not in (1, 2):
        raise Damaged(f"directories compressed as {COMPRESSION.get(internal, 'unknown')}: only none or gzip "
                      "can be read")
    if minzoom > maxzoom or maxzoom > MOST_ZOOM:
        raise Damaged("the zooms in the header are not possible")
    if root_length == 0:
        raise Damaged("the file has no root directory")
    if file_size is not None:
        for name, offset, length in (("root directory", root_offset, root_length),
                                     ("metadata", metadata_offset, metadata_length),
                                     ("leaf directories", leaf_offset, leaf_length),
                                     ("tile data", data_offset, data_length)):
            if offset + length > file_size:
                raise Damaged(f"the {name} would end past the end of the file")
    return header


def zxy_to_tileid(z: int, x: int, y: int) -> int:
    """The PMTiles tile id: the tiles of all lower zooms, then the Hilbert curve."""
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


class Directory:
    """One directory: tile ids, run lengths, offsets and lengths, in four arrays."""

    __slots__ = ("ids", "runs", "offsets", "lengths")

    def __init__(self, ids: array, runs: array, offsets: array, lengths: array) -> None:
        self.ids, self.runs, self.offsets, self.lengths = ids, runs, offsets, lengths

    def __len__(self) -> int:
        return len(self.ids)

    def find(self, tile_id: int) -> int | None:
        """The index of the entry that holds `tile_id` (a tile, a run of tiles or a leaf), or None."""
        at = bisect_right(self.ids, tile_id) - 1
        if at < 0:
            return None
        if self.ids[at] == tile_id:
            return at
        run = self.runs[at]
        if run == 0 or tile_id - self.ids[at] < run:
            return at
        return None


def _varints(data: bytes):
    """Every varint in `data`, in order (a generator)."""
    value = shift = 0
    for byte in data:
        value |= (byte & 0x7F) << shift
        if byte & 0x80:
            shift += 7
            if shift > 63:
                raise Damaged("a directory holds a number that is too long")
            continue
        yield value
        value = shift = 0
    if shift:
        raise Damaged("a directory ends in the middle of a number")


def parse_directory(data: bytes) -> Directory:
    """A directory from its (uncompressed) bytes."""
    numbers = _varints(data)
    try:
        count = next(numbers)
    except StopIteration:
        raise Damaged("a directory is empty") from None
    if count > len(data):
        raise Damaged("a directory says it holds more entries than it can")
    try:
        ids = array("Q")
        last = 0
        for _ in range(count):
            last += next(numbers)
            ids.append(last)
        runs = array("Q", (next(numbers) for _ in range(count)))
        lengths = array("Q", (next(numbers) for _ in range(count)))
        offsets = array("Q")
        for at in range(count):
            value = next(numbers)
            if value == 0:
                if at == 0:
                    raise Damaged("a directory's first entry has no offset")
                offsets.append(offsets[at - 1] + lengths[at - 1])
            else:
                offsets.append(value - 1)
    except StopIteration:
        raise Damaged("a directory ends too early") from None
    except OverflowError:
        raise Damaged("a directory holds a number that is too big") from None
    if next(numbers, None) is not None:
        raise Damaged("a directory has bytes left over")
    return Directory(ids, runs, offsets, lengths)


def _unpack(raw: bytes, compression: int) -> bytes:
    if compression == 1:
        return bytes(raw)
    unpacker = zlib.decompressobj(wbits=31)
    try:
        out = unpacker.decompress(raw, MOST_DIRECTORY)
    except zlib.error:
        raise Damaged("a directory's gzip is broken") from None
    if unpacker.unconsumed_tail:
        raise Damaged("a directory unpacks too big")
    if not unpacker.eof:
        raise Damaged("a directory's gzip ends too early")
    return out


def identity_of(found: os.stat_result) -> tuple:
    """What tells one file from another, and a file from itself changed: (device, inode, size, mtime)."""
    return (found.st_dev, found.st_ino, found.st_size, found.st_mtime_ns)


def _read_whole(handle, offset: int, length: int, lock: threading.Lock | None = None) -> bytes:
    """`length` bytes at `offset`, or fewer when the file ends first. Uses os.pread where there is
    one (Linux: no shared file position); elsewhere a seek and a read under `lock`."""
    parts = []
    while length > 0:
        if _PREAD is not None:
            part = _PREAD(handle.fileno(), length, offset)
        else:
            with lock if lock is not None else nullcontext():
                handle.seek(offset)
                part = handle.read(length)
        if not part:
            break
        parts.append(part)
        offset += len(part)
        length -= len(part)
    return b"".join(parts)


def read_start(source) -> tuple[Header, Directory]:
    """The header and the root directory, read with plain file reads: the check made at
    start and on reload. `source` is a path or a file open for binary reading."""
    if isinstance(source, (str, Path)):
        with open(source, "rb") as opened:
            return read_start(opened)
    size = os.fstat(source.fileno()).st_size
    header = parse_header(_read_whole(source, 0, HEADER_BYTES), size)
    root = _read_whole(source, header.root_offset, header.root_length)
    if len(root) != header.root_length:
        raise Damaged("the root directory could not be read whole")
    return header, parse_directory(_unpack(root, header.internal_compression))


class Reader:
    """Tiles of one PMTiles file. Safe to use from several threads.

    The file is opened at the first tile and read with plain reads (no mmap: a
    file cut short under a memory map would crash the whole program; here it
    only raises `Damaged`). When `identity` and `expect` are given (what the
    check at start or reload found), the file opened must be that very file
    with that header, or it raises `Damaged`: a file swapped in without a
    reload is never served under the old build.

    `acquire()`/`release()` count the requests reading it; `retire()` closes the
    file as soon as none is (a newer file was swapped in), and after it
    `acquire()` raises `Damaged`."""

    def __init__(self, path: Path | str, leaves_kept: int = LEAVES_KEPT, identity: tuple | None = None,
                 expect: Header | None = None) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()
        self._read_lock = threading.Lock()
        self._leaves: OrderedDict[int, Directory] = OrderedDict()
        self._leaves_kept = leaves_kept
        self._identity = identity
        self._expect = expect
        self._file = None
        self._size = 0
        self._users = 0
        self._retired = False
        self.header: Header | None = None
        self._root: Directory | None = None

    # -- life

    def open(self) -> None:
        """Opens the file (done by the first tile)."""
        with self._lock:
            if self._file is not None:
                return
            if self._retired:
                raise Damaged("the file was replaced")
            handle = open(self.path, "rb", buffering=0)
            try:
                found = os.fstat(handle.fileno())
                if self._identity is not None and identity_of(found) != self._identity:
                    raise Damaged("the file was replaced or changed without a reload")
                size = found.st_size
                if size < HEADER_BYTES:
                    raise Damaged("the file is shorter than a PMTiles header")
                header = parse_header(_read_whole(handle, 0, HEADER_BYTES, self._read_lock), size)
                if self._expect is not None and header != self._expect:
                    raise Damaged("the file was replaced or changed without a reload")
                raw_root = _read_whole(handle, header.root_offset, header.root_length, self._read_lock)
                if len(raw_root) != header.root_length:
                    raise Damaged("the root directory could not be read whole")
                root = parse_directory(_unpack(raw_root, header.internal_compression))
            except BaseException:
                handle.close()
                raise
            self._file, self._size = handle, size
            self.header, self._root = header, root

    def acquire(self) -> None:
        """One more request reads this file. Raises `Damaged` once the file is retired."""
        with self._lock:
            if self._retired:
                raise Damaged("the file was replaced")
            self._users += 1

    def release(self) -> None:
        with self._lock:
            self._users -= 1
            close = self._retired and self._users == 0
        if close:
            self.close()

    def retire(self) -> None:
        """Closes the file once no request reads it any more."""
        with self._lock:
            self._retired = True
            close = self._users == 0
        if close:
            self.close()

    def close(self) -> None:
        with self._lock:
            handle = self._file
            self._file = None
            self._leaves.clear()
        if handle is not None:
            handle.close()

    @property
    def is_open(self) -> bool:
        return self._file is not None

    # -- reading

    def _bytes(self, offset: int, length: int, what: str) -> bytes:
        handle = self._file
        if handle is None:
            raise Damaged("the file is closed")
        if offset + length > self._size:
            raise Damaged(f"{what} would end past the end of the file")
        found = _read_whole(handle, offset, length, self._read_lock)
        if len(found) != length:
            raise Damaged(f"{what} could not be read whole (the file was cut short)")
        return found

    def _leaf(self, offset: int, length: int) -> Directory:
        header = self.header
        if offset + length > header.leaf_length:
            raise Damaged("a leaf directory lies outside the leaf directories")
        with self._lock:
            found = self._leaves.get(offset)
            if found is not None:
                self._leaves.move_to_end(offset)
                return found
        leaf = parse_directory(_unpack(self._bytes(header.leaf_offset + offset, length, "a leaf directory"),
                                       header.internal_compression))
        with self._lock:
            self._leaves[offset] = leaf
            while len(self._leaves) > self._leaves_kept:
                self._leaves.popitem(last=False)
        return leaf

    def tile(self, z: int, x: int, y: int) -> bytes | None:
        """The tile's bytes exactly as stored, or None when the file has no tile there."""
        if self._file is None:
            self.open()
        header = self.header
        if z < header.minzoom or z > header.maxzoom:
            return None
        tile_id = zxy_to_tileid(z, x, y)
        directory = self._root
        for _depth in range(MOST_DEPTH):
            at = directory.find(tile_id)
            if at is None:
                return None
            offset, length = directory.offsets[at], directory.lengths[at]
            if directory.runs[at] > 0:
                if offset + length > header.data_length:
                    raise Damaged("a tile lies outside the tile data")
                return self._bytes(header.data_offset + offset, length, "a tile")
            directory = self._leaf(offset, length)
        raise Damaged("the leaf directories are nested too deep")

    @property
    def leaves_kept(self) -> int:
        return len(self._leaves)
