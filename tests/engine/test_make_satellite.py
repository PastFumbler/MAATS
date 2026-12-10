"""The satellite's converter, tools/make_satellite.py, and its reader, tools/versatiles.py, on a made-up
VersaTiles file written as a download and its note, the way tools/get_pack.py leaves them
(docs/ARCHITECTURE.md, "Satellite (Map library)"). Nothing leaves this PC.
"""

import errno
import importlib.util
import struct
import subprocess
import sys

import pytest
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import TileType, zxy_to_tileid

from test_maplib import ROOT, load_tool
from madeversatiles import (MISSING_ZOOM, made_up_download, made_up_versatiles, point_tile, segments_for)

CONVERTER = ROOT / "tools" / "make_satellite.py"
FILE, TILES = made_up_versatiles()
CREDIT_DETAIL = ("Imagery: VersaTiles (versatiles.org/sources) · Contains modified Copernicus Sentinel data "
                 "(Sentinel-2 Global Mosaic, CC BY 4.0) · NASA Earth Observatory (Blue Marble)")
DAMAGED = "FAILED: the downloaded pictures are damaged; the download was not kept; press Download to try again"


def load(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_under_test", ROOT / "tools" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def convert(source, note, out, maxzoom=10):
    return subprocess.run([sys.executable, str(CONVERTER), str(source), str(note), str(out), "--maxzoom",
                           str(maxzoom), "--progress"], capture_output=True, text=True, encoding="utf-8", timeout=120)


def test_the_tiles_are_copied_unchanged_in_tile_id_order_each_picture_once(tmp_path):
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    out = tmp_path / "satellite-z10.pmtiles.part"
    done = convert(source, note, out)
    assert done.returncode == 0, done.stdout
    assert done.stdout.rstrip().endswith("SUCCESS")
    assert "@progress" in done.stdout and "Converting" in done.stdout
    with open(out, "rb") as file:
        reader = Reader(MmapSource(file))
        header, metadata = reader.header(), reader.metadata()
        tiles = {(z, x, y): data for (z, x, y), data in all_tiles(MmapSource(file))}
    wanted = {key: data for key, data in TILES.items() if key[0] <= 10}
    assert tiles == wanted
    assert header["tile_type"] == TileType.WEBP and header["clustered"] is True
    assert (header["min_zoom"], header["max_zoom"]) == (0, 10)
    assert (header["min_lon_e7"], header["max_lon_e7"]) == (-1800000000, 1800000000)
    assert (header["min_lat_e7"], header["max_lat_e7"]) == (-850511287, 850511287)
    assert header["addressed_tiles_count"] == len(wanted)
    assert header["tile_contents_count"] == len(wanted) - 1       # the shared picture: stored once
    cx, cy = point_tile(MISSING_ZOOM)
    assert (MISSING_ZOOM, cx + 1, cy + 1) not in tiles             # the empty slot: absent
    assert metadata["attribution"] == CREDIT_DETAIL
    assert (metadata["format"], metadata["tileSize"], metadata["type"]) == ("webp", 512, "baselayer")
    # Clustered: the pictures lie in the pack in tile-id order.
    with open(out, "rb") as file:
        data = file.read()
    places, seen = [], set()
    for key in sorted(wanted, key=lambda key: zxy_to_tileid(*key)):
        if wanted[key] not in seen:                               # a shared picture lies where it was first
            seen.add(wanted[key])
            places.append(data.find(wanted[key], header["tile_data_offset"]))
    assert all(place > 0 for place in places) and places == sorted(places)
    # The download is kept: get_pack.py deletes it once the pack is in place.
    assert source.is_file()


def test_only_the_zooms_asked_are_copied(tmp_path):
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    out = tmp_path / "satellite-z9.pmtiles.part"
    done = convert(source, note, out, maxzoom=9)
    assert done.returncode == 0, done.stdout
    with open(out, "rb") as file:
        tiles = {(z, x, y) for (z, x, y), _data in all_tiles(MmapSource(file))}
        assert Reader(MmapSource(file)).header()["max_zoom"] == 9
    assert tiles == {key for key in TILES if key[0] <= 9}


def test_with_delete_source_the_download_goes_once_the_pack_is_written(tmp_path):
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    done = subprocess.run([sys.executable, str(CONVERTER), str(source), str(note), str(tmp_path / "out.pmtiles"),
                           "--delete-source"], capture_output=True, text=True, encoding="utf-8", timeout=120)
    assert done.returncode == 0, done.stdout
    assert not source.exists() and (tmp_path / "out.pmtiles").is_file()


def test_a_damaged_download_fails_with_exit_code_1_and_leaves_no_pack(tmp_path):
    out = tmp_path / "satellite-z10.pmtiles.part"
    # Shorter than its note says.
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    source.write_bytes(source.read_bytes()[:-100])
    done = convert(source, note, out)
    assert done.returncode == 1 and done.stdout.rstrip().splitlines()[-1].startswith(
        "FAILED: the download is not complete"), done.stdout
    assert not out.exists()
    # A picture that is not WebP.
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    blob = bytearray(source.read_bytes())
    first = blob.find(b"RIFF", 66 + (len(FILE) - int.from_bytes(FILE[50:58], "big")))
    blob[first:first + 4] = b"JUNK"
    source.write_bytes(bytes(blob))
    done = convert(source, note, out)
    assert done.returncode == 1 and done.stdout.rstrip().splitlines()[-1] == DAMAGED, done.stdout
    assert not out.exists()
    # A block index that is not Brotli.
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    blob = bytearray(source.read_bytes())
    index_length = len(FILE) - int.from_bytes(FILE[50:58], "big")
    blob[66:66 + index_length] = b"\xff" * index_length
    source.write_bytes(bytes(blob))
    done = convert(source, note, out)
    assert done.returncode == 1 and done.stdout.rstrip().splitlines()[-1] == DAMAGED, done.stdout
    assert not out.exists()
    # A note that is not one.
    note.write_text("not json", encoding="utf-8")
    done = convert(source, note, out)
    assert done.returncode == 1 and "the download's note cannot be read" in done.stdout


def test_trouble_of_this_pc_keeps_the_download_with_exit_code_4(tmp_path, monkeypatch, capsys):
    maker = load("make_satellite")
    source, note, _ = made_up_download(tmp_path, FILE, 10)
    out = tmp_path / "satellite-z10.pmtiles.part"

    def full(data):
        raise OSError(errno.ENOSPC, "No space left on device")
    monkeypatch.setattr(maker, "is_webp", full)
    assert maker.main([str(source), str(note), str(out)]) == 4
    said = capsys.readouterr().out.rstrip().splitlines()
    assert said[-1] == "FAILED: the disk became full while converting the map; free some space, then press Resume"
    assert source.is_file() and not out.exists()
    # Without Brotli the download is kept too: it is this copy of the app that lacks a part.
    monkeypatch.setitem(sys.modules, "brotli", None)
    assert maker.main([str(source), str(note), str(out)]) == 4
    assert capsys.readouterr().out.rstrip().splitlines()[-1] == "FAILED: " + maker.SAID_NO_BROTLI
    assert source.is_file() and not out.exists()


def test_the_reader_merges_blocks_into_runs_and_refuses_a_missing_zoom():
    versatiles = load("versatiles")
    block = lambda level, offset, length: versatiles.Block(level, 0, 0, 0, 0, 0, 0, offset, length - 10, 10)  # noqa: E731
    blocks = [block(0, 100, 50), block(1, 150, 50), block(2, 300, 50)]
    assert versatiles.needed(blocks, 2) == blocks
    assert versatiles.plan_runs(blocks) == [(100, 200), (300, 350)]
    assert versatiles.plan_runs(blocks[:2]) == [(100, 200)]
    with pytest.raises(versatiles.NotUsable, match="no tiles of zoom 1"):
        versatiles.needed([blocks[0], blocks[2]], 2)
    with pytest.raises(versatiles.NotUsable, match="overlap"):
        versatiles.needed([block(0, 100, 50), block(1, 120, 50)], 1)
    # The made-up file: header, block index and tile indexes read as written.
    header = versatiles.read_header(FILE[:66])
    assert (header.tile_format, header.packing, header.min_zoom, header.max_zoom) == (0x12, 0, 0, 12)
    found = versatiles.needed(versatiles.read_blocks(versatiles.unbrotli(
        FILE[header.index_offset:header.index_offset + header.index_length])), 10)
    assert [one.level for one in found] == list(range(11))
    assert [["imagery", start, end] for start, end in versatiles.plan_runs(found)] == segments_for(FILE, 10)[2:]
    tiles = {}
    for one in found:
        for x, y, offset, length in versatiles.tiles_of(one, FILE[one.index_offset:one.end]):
            tiles[(one.level, x, y)] = FILE[offset:offset + length]
    assert tiles == {key: data for key, data in TILES.items() if key[0] <= 10}
    # A tile index of the wrong length, a tile outside its block, a header that is not one.
    import brotli
    with pytest.raises(versatiles.NotUsable, match="once unpacked"):
        versatiles.tiles_of(found[1], brotli.compress(b"\x00" * 12))
    outside = brotli.compress(struct.pack(">QI", found[0].tiles_length, 5))
    with pytest.raises(versatiles.NotUsable, match="outside its block"):
        versatiles.tiles_of(found[0], outside)
    with pytest.raises(versatiles.NotUsable):
        versatiles.read_header(b"versatiles_v01" + FILE[14:66])
    with pytest.raises(versatiles.NotUsable):
        versatiles.read_header(FILE[:40])
    with pytest.raises(versatiles.NotUsable):
        versatiles.read_blocks(b"\x00" * 32)


def test_without_brotli_the_tool_says_so_plainly_and_downloads_nothing(home, monkeypatch, capsys):
    tool = load_tool()
    index_at = int.from_bytes(FILE[50:58], "big")
    info = {"etag": '"made-up-1-344"', "modified": None, "size": len(FILE)}
    asked = []
    monkeypatch.setattr(tool, "read_prefix", lambda url, length: (asked.append(length) or FILE[:length], dict(info)))
    monkeypatch.setattr(tool, "read_range", lambda file, start, end: asked.append((start, end)) or FILE[start:end])
    monkeypatch.setitem(sys.modules, "brotli", None)
    assert tool.main(["--pack", "satellite-z10", "--home", str(home)]) == 1
    assert capsys.readouterr().out.rstrip().splitlines()[-1] == "FAILED: " + tool.SAID_NO_BROTLI
    assert asked == [66, (index_at, len(FILE))]
    assert sorted(path.name for path in (home / "packs").iterdir()) == []
