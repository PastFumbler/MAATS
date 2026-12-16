"""server/pmtilesread.py: the header, the root and leaf directories, run lengths,
the largest tile, and damaged files refused (docs/SERVER.md, "The maps and their notes files")."""

from __future__ import annotations

import gzip
import random
import struct

import pytest

import packmaker
from serverkit import bearer, make_settings, person
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)
from server.pmtilesread import Damaged, Reader, parse_directory, parse_header, read_start, zxy_to_tileid


def _write(tmp_path, raw: bytes, name: str = "pack.pmtiles"):
    path = tmp_path / name
    path.write_bytes(raw)
    return path


def _all(reader: Reader, tiles: dict) -> None:
    for (z, x, y), body in tiles.items():
        assert reader.tile(z, x, y) == body


def test_header_fields(tmp_path):
    header, root = read_start(_write(tmp_path, packmaker.street_pack()))
    assert (header.tile_type_name, header.tile_compression_name) == ("mvt", "gzip")
    assert (header.minzoom, header.maxzoom) == (0, 13)
    assert header.internal_compression == 2
    assert header.bounds == pytest.approx((-180.0, -85.0511287, 180.0, 85.0511287))
    assert len(root) > 0


def test_tile_ids_match_the_helpers():
    from tinypacks import zxy_to_tileid as theirs
    for z in range(0, 14):
        side = 1 << z
        for x, y in ((0, 0), (side - 1, 0), (0, side - 1), (side - 1, side - 1), (side // 3, side // 2)):
            assert zxy_to_tileid(z, x, y) == theirs(z, x, y)


@pytest.mark.parametrize("internal", ["gzip", "none"])
@pytest.mark.parametrize("leaf_size", [None, 1, 3, 8])
def test_every_tile_byte_for_byte(tmp_path, internal, leaf_size):
    tiles = packmaker.street_tiles()
    reader = Reader(_write(tmp_path, packmaker.pack_bytes(tiles, internal=internal, leaf_size=leaf_size,
                                                          maxzoom=13)))
    try:
        _all(reader, tiles)
        assert reader.tile(13, 0, 0) is None              # no tile there
        assert reader.tile(12, 5, 5) is None
        assert reader.tile(14, 0, 0) is None              # past the file's deepest zoom
    finally:
        reader.close()


def test_leaf_directories_are_used_and_kept_in_a_small_cache(tmp_path):
    tiles = packmaker.street_tiles()
    raw = packmaker.pack_bytes(tiles, leaf_size=2, maxzoom=13)
    header = parse_header(raw)
    assert header.leaf_length > 0
    reader = Reader(_write(tmp_path, raw), leaves_kept=3)
    try:
        _all(reader, tiles)
        assert reader.leaves_kept == 3
    finally:
        reader.close()


def test_run_lengths(tmp_path):
    tiles = packmaker.street_tiles()
    raw = packmaker.pack_bytes(tiles, maxzoom=13)
    header = parse_header(raw)
    assert header.tile_entries < header.addressed_tiles     # some entries stand for a run of tiles
    _header, root = read_start(_write(tmp_path, raw))
    assert max(root.runs) > 1
    reader = Reader(tmp_path / "pack.pmtiles")
    try:
        sea = packmaker.mvt("open sea")
        assert [reader.tile(3, x, y) for x in range(4) for y in range(8)] == [sea] * 32
    finally:
        reader.close()


def test_a_run_ends_where_it_says(tmp_path):
    # Tiles 0..4 of a made-up run of five, then nothing until tile 9.
    body, other = b"\x1f\x8bsame", b"\x1f\x8bother"
    directory = packmaker.directory_bytes([(0, 5, 0, len(body)), (9, 1, len(body), len(other))])
    data = body + other
    raw = bytearray(packmaker.pack_bytes({(0, 0, 0): b"x"}, internal="none", maxzoom=3))
    root_offset = 127
    out = bytes(raw[:127]) + directory + data
    out = bytearray(out)
    struct.pack_into("<8Q", out, 8, root_offset, len(directory), 0, 0, 0, 0, root_offset + len(directory), len(data))
    reader = Reader(_write(tmp_path, bytes(out)))
    try:
        ids = {zxy_to_tileid(z, x, y): (z, x, y) for z in range(3) for x in range(1 << z) for y in range(1 << z)}
        for tile_id in range(12):
            z, x, y = ids[tile_id]
            expected = body if tile_id < 5 else other if tile_id == 9 else None
            assert reader.tile(z, x, y) == expected
    finally:
        reader.close()


def test_the_largest_tile(tmp_path):
    reader = Reader(_write(tmp_path, packmaker.street_pack()))
    try:
        found = reader.tile(*packmaker.LARGEST)
        assert len(found) > packmaker.LARGEST_BYTES
        assert found == packmaker.street_tiles()[packmaker.LARGEST]
    finally:
        reader.close()


def test_retire_waits_for_the_last_reader(tmp_path):
    reader = Reader(_write(tmp_path, packmaker.street_pack()))
    assert reader.tile(0, 0, 0)
    reader.acquire()
    reader.retire()
    assert reader.tile(0, 0, 0)                        # still open: one request still reads it
    reader.release()
    with pytest.raises(Damaged):                      # closed now, and never opened again
        reader.tile(0, 0, 0)


def test_the_same_tiles_as_the_pmtiles_package(tmp_path):
    """An independent check: the pmtiles package (the app's own dependency) reads our made-up file the same."""
    pmtiles_reader = pytest.importorskip("pmtiles.reader")
    tiles = packmaker.street_tiles()
    path = _write(tmp_path, packmaker.pack_bytes(tiles, leaf_size=4, maxzoom=13))
    with open(path, "rb") as source:
        theirs = pmtiles_reader.Reader(pmtiles_reader.MmapSource(source))
        for (z, x, y), body in tiles.items():
            assert theirs.get(z, x, y) == body


def test_a_file_written_by_the_pmtiles_package(tmp_path):
    """And the other way round: a file the pmtiles package writes (with its own leaf directories)."""
    pytest.importorskip("pmtiles.writer")
    from pmtiles.tile import Compression, TileType
    from pmtiles.writer import Writer
    chance = random.Random(7)                          # gaps and uneven sizes, so the root is too big for one
    tiles = {(z, x, y): gzip.compress(f"{z}/{x}/{y}".encode() + b"." * chance.randrange(300), mtime=0)
             for z in range(9) for x in range(1 << z) for y in range(1 << z) if chance.random() < 0.7}
    path = tmp_path / "theirs.pmtiles"
    with open(path, "wb") as out:
        writer = Writer(out)
        for (z, x, y), body in sorted(tiles.items(), key=lambda item: zxy_to_tileid(*item[0])):
            writer.write_tile(zxy_to_tileid(z, x, y), body)
        writer.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP, "min_zoom": 0,
                         "max_zoom": 8, "min_lon_e7": -1800000000, "min_lat_e7": -850000000,
                         "max_lon_e7": 1800000000, "max_lat_e7": 850000000, "center_zoom": 0,
                         "center_lon_e7": 0, "center_lat_e7": 0}, {"name": "made up"})
    header, _root = read_start(path)
    assert header.leaf_length > 0                      # the package made leaf directories
    reader = Reader(path)
    try:
        _all(reader, {place: body for at, (place, body) in enumerate(tiles.items()) if place[0] < 3 or at % 37 == 0})
    finally:
        reader.close()


# ------------------------------------------------------------------ damaged files

def _damaged_kinds():
    good = packmaker.street_pack()
    header = parse_header(good)

    def changed(at: int, value: bytes) -> bytes:
        return good[:at] + value + good[at + len(value):]
    return {
        "not pmtiles": b"NotPMTiles" + good[10:],
        "version 2": changed(7, b"\x02"),
        "shorter than a header": good[:100],
        "root past the end": changed(8, struct.pack("<Q", len(good))),
        "brotli directories": changed(97, b"\x03"),
        "zooms not possible": changed(100, bytes([9, 3])),
        "broken gzip root": good[:header.root_offset + 12] + b"\xff" * 8 + good[header.root_offset + 20:],
        "data past the end": good[:-10],
    }


@pytest.mark.parametrize("kind", sorted(_damaged_kinds()))
def test_damaged_files_are_refused(tmp_path, kind):
    path = _write(tmp_path, _damaged_kinds()[kind])
    with pytest.raises(Damaged):
        read_start(path)
        reader = Reader(path)
        try:
            for z, x, y in packmaker.street_tiles():
                reader.tile(z, x, y)
        finally:
            reader.close()


def test_a_leaf_outside_the_leaf_directories(tmp_path):
    raw = bytearray(packmaker.street_pack())
    header = parse_header(bytes(raw))
    struct.pack_into("<Q", raw, 48, 1)                 # the leaf directories now say they are 1 byte long
    reader = Reader(_write(tmp_path, bytes(raw)))
    try:
        with pytest.raises(Damaged):
            for z, x, y in packmaker.street_tiles():
                reader.tile(z, x, y)
    finally:
        reader.close()
    assert header.leaf_length > 1


def test_a_tile_outside_the_tile_data(tmp_path):
    raw = bytearray(packmaker.street_pack(internal="none"))
    struct.pack_into("<Q", raw, 64, 10)                # the tile data now says it is 10 bytes long
    reader = Reader(_write(tmp_path, bytes(raw)))
    try:
        with pytest.raises(Damaged):
            reader.tile(*packmaker.LARGEST)
    finally:
        reader.close()


def test_leaves_nested_too_deep(tmp_path):
    # A root whose one entry points at a leaf that points at itself.
    leaf = packmaker.directory_bytes([(0, 0, 0, 0)])
    leaf = packmaker.directory_bytes([(0, 0, 0, len(leaf))])
    root = packmaker.directory_bytes([(0, 0, 0, len(leaf))])
    header = bytearray(127)
    header[0:8] = b"PMTiles\x03"
    struct.pack_into("<11Q", header, 8, 127, len(root), 0, 0, 127 + len(root), len(leaf),
                     127 + len(root) + len(leaf), 0, 1, 1, 1)
    header[97], header[98], header[99], header[101] = 1, 2, 1, 5
    reader = Reader(_write(tmp_path, bytes(header) + root + leaf))
    try:
        with pytest.raises(Damaged):
            reader.tile(0, 0, 0)
    finally:
        reader.close()


@pytest.mark.parametrize("raw", [b"", b"\x05\x01", b"\x01\x00\x01\x01\x00", b"\x01\x00\x01\x01\x01\x07",
                                 b"\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\x01"])
def test_broken_directories(raw):
    with pytest.raises(Damaged):
        parse_directory(raw)


async def test_a_damaged_file_turns_health_to_503(tmp_path, maps_folder, make_client):
    (maps_folder / "world-z13.pmtiles").write_bytes(b"not a map at all" * 20)
    client = await make_client(make_settings(tmp_path, maps_folder, licence="ok"))
    answer = await client.get("/health")
    assert answer.status == 503
    assert (await answer.json())["why"] == "damaged"
    key = person(client.maats)
    tile = await client.get("/maps/v1/street/0/0/0.mvt", headers=bearer(key))
    assert tile.status == 503 and (await tile.json())["why"] == "damaged"


async def test_damage_found_while_serving_turns_health_to_503(tmp_path, maps_folder, make_client):
    raw = bytearray(packmaker.street_pack(internal="none"))
    struct.pack_into("<Q", raw, 64, 10)                # the root reads fine; the tiles lie past the data
    packmaker.write_map(maps_folder, "world-z13.pmtiles", bytes(raw))
    client = await make_client(make_settings(tmp_path, maps_folder, licence="ok"))
    assert (await client.get("/health")).status == 200
    key = person(client.maats)
    tile = await client.get("/maps/v1/street/{}/{}/{}.mvt".format(*packmaker.LARGEST), headers=bearer(key))
    assert tile.status == 503 and (await tile.json())["why"] == "damaged"
    assert (await client.get("/health")).status == 503


def test_a_file_cut_short_while_open_raises_damaged(tmp_path):
    """No memory map: a map file cut short under the program gives Damaged, never a crash."""
    path = _write(tmp_path, packmaker.street_pack())
    reader = Reader(path)
    try:
        assert reader.tile(0, 0, 0)
        with open(path, "r+b") as writer:
            writer.truncate(2000)
        with pytest.raises(Damaged):
            for z, x, y in packmaker.street_tiles():
                reader.tile(z, x, y)
    finally:
        reader.close()


def test_only_the_file_that_was_checked_is_read(tmp_path):
    """Given what the check found, a reader refuses any other file (or the same file changed)."""
    from server.pmtilesread import identity_of
    import os
    path = _write(tmp_path, packmaker.street_pack())
    with open(path, "rb") as source:
        identity = identity_of(os.fstat(source.fileno()))
        header, _root = read_start(source)
    good = Reader(path, identity=identity, expect=header)
    try:
        assert good.tile(0, 0, 0) == packmaker.street_tiles()[(0, 0, 0)]
    finally:
        good.close()
    other = Reader(path, identity=identity[:2] + (identity[2] + 1, identity[3]), expect=header)
    with pytest.raises(Damaged, match="without a reload"):
        other.tile(0, 0, 0)
    changed_header = parse_header(packmaker.satellite_pack()[:127])
    with pytest.raises(Damaged, match="without a reload"):
        Reader(path, identity=identity, expect=changed_header).tile(0, 0, 0)


def test_a_retired_reader_takes_no_new_request(tmp_path):
    reader = Reader(_write(tmp_path, packmaker.street_pack()))
    assert reader.tile(0, 0, 0)
    reader.retire()
    assert not reader.is_open
    with pytest.raises(Damaged):
        reader.acquire()


def test_reads_that_come_back_short_are_read_on(tmp_path, monkeypatch):
    """The os.pread path (Linux) with reads that return less than asked, as a system may."""
    import os
    from server import pmtilesread

    def short_pread(fd, length, offset):
        os.lseek(fd, offset, os.SEEK_SET)
        return os.read(fd, min(length, 1000))
    monkeypatch.setattr(pmtilesread, "_PREAD", short_pread)
    tiles = packmaker.street_tiles()
    reader = Reader(_write(tmp_path, packmaker.street_pack()))
    try:
        _all(reader, tiles)                            # the largest tile is 1 MiB: a thousand short reads
    finally:
        reader.close()
