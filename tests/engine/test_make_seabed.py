"""The seabed's reader and converter: tools/cogtiff.py and tools/make_seabed.py (docs/ARCHITECTURE.md,
"Seabed (Map library)").

Every grid is made up (tests/helpers/madecog.py): a small world whose depth
tells its row (so each depth can be found on its Web Mercator row), a block
of land, written as GDAL writes a Cloud Optimized GeoTIFF. Nothing is
fetched and no real map data is used. The pack is read back with the
pmtiles package.
"""

import errno
import importlib.util
import io
import json
import math
import struct
import subprocess
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest
from PIL import Image
from pmtiles.reader import MmapSource, Reader
from pmtiles.tile import TileType

ROOT = Path(__file__).resolve().parent.parent.parent
TOOL = ROOT / "tools" / "make_seabed.py"
sys.path.insert(0, str(ROOT / "tests" / "helpers"))
from madecog import made_up_cog, made_up_depths, made_up_land_mask, made_up_tid  # noqa: E402

WIDTH = 1024                     # cells across the made-up world (512 down): a cell is 0.35 degrees


def load(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_under_test", ROOT / "tools" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


cogtiff = load("cogtiff")


def made_up_download(folder: Path, grid: bytes, mask: bytes, level: int = 0, header: int = 65536,
                     most: int = 1 << 20) -> tuple[Path, Path]:
    """What get_pack.py leaves for the converter: the two files' first bytes, then the runs of one level's
    tiles, one after another in one file, and the note naming where each came from."""
    segments, blob = [], bytearray()
    for part, data in (("grid", grid), ("mask", mask)):
        segments.append([part, 0, min(header, len(data))])
        blob += data[:header]
    for part, data in (("grid", grid), ("mask", mask)):
        layer = cogtiff.read_layers(data[:header])[level]
        for start, end in cogtiff.plan_runs(layer.offsets, layer.counts, most=most):
            segments.append([part, start, end])
            blob += data[start:end]
    source, note = folder / "seabed-z7.source.part", folder / "seabed-z7.download.json"
    source.write_bytes(bytes(blob))
    note.write_text(json.dumps({"id": "seabed-z7", "level": level, "segments": segments, "size": len(blob),
                                "files": {}, "done": len(blob)}), encoding="utf-8")
    return source, note


def convert(source: Path, note: Path, out: Path, *extra: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(TOOL), str(source), str(note), str(out), *extra],
                          capture_output=True, text=True, encoding="utf-8", timeout=180)


def depths_of(pack: Path, zoom: int) -> np.ndarray:
    """Every tile of one zoom put together: metres (terrarium), checking that blue is 0 (whole metres)."""
    with open(pack, "rb") as file:
        reader = Reader(MmapSource(file))
        count = 1 << zoom
        world = np.zeros((512 * count, 512 * count), dtype=np.int32)
        for x in range(count):
            for y in range(count):
                data = reader.get(zoom, x, y)
                assert data is not None, (zoom, x, y)
                tile = Image.open(io.BytesIO(data))
                assert tile.format == "WEBP" and tile.size == (512, 512)
                pixels = np.asarray(tile.convert("RGB")).astype(np.int32)
                assert not pixels[..., 2].any()
                world[y * 512:(y + 1) * 512, x * 512:(x + 1) * 512] = pixels[..., 0] * 256 + pixels[..., 1] - 32768
    return world


def depths_of_tile(pack: Path, z: int, x: int, y: int) -> np.ndarray:
    with open(pack, "rb") as file:
        pixels = np.asarray(Image.open(io.BytesIO(Reader(MmapSource(file)).get(z, x, y))).convert("RGB"))
    return pixels[..., 0].astype(np.int32) * 256 + pixels[..., 1] - 32768


def mercator_row(lat: float, zoom: int) -> int:
    return int((1 - math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) / math.pi) / 2 * 512 * (1 << zoom))


def mercator_column(lon: float, zoom: int) -> int:
    return int((lon + 180) / 360 * 512 * (1 << zoom))


def expected_depth(lat: float, height: int = WIDTH // 2) -> float:
    """The made-up depth at a latitude: -(10 * row) - 1000, the row's centre at (row + 0.5) cells."""
    row = (90 - lat) / 180 * height - 0.5
    return -(10 * row) - 1000


@pytest.fixture(scope="module")
def made_up_world():
    depths = made_up_depths(WIDTH)
    return made_up_cog(depths), made_up_cog(made_up_tid(depths), nodata="127")


# --------------------------------------------------------------- the reader

def test_a_bigtiff_cog_is_read_from_its_first_bytes_level_by_level(made_up_world):
    grid, mask = made_up_world
    layers = cogtiff.read_layers(grid[:65536])
    assert [(one.width, one.height, one.tile_width, one.tile_height, one.reduced) for one in layers] == [
        (1024, 512, 256, 256, False), (512, 256, 256, 256, True)]
    full = layers[0]
    assert (full.dtype(), full.compression, full.predictor, full.samples, full.nodata) == ("<i2", 8, 1, 1, -32767.0)
    assert (full.across, full.down, len(full.offsets)) == (4, 2, 8)
    assert cogtiff.whole_world(full)
    # Each tile unpacks to the made-up depths of its place.
    raw = grid[full.offsets[5]:full.offsets[5] + full.counts[5]]
    tile = np.frombuffer(cogtiff.inflate(raw, 8, 256 * 256 * 2), "<i2").reshape(256, 256)
    assert (tile == made_up_depths(WIDTH)[256:512, 256:512]).all()
    # The TID: one byte a cell, signed.
    assert cogtiff.read_layers(mask[:65536])[0].dtype() == "|i1"


def test_a_classic_tiff_and_a_tiff_without_packing_are_read_too():
    depths = made_up_depths(256)
    for data in (made_up_cog(depths, tile=128, big=False), made_up_cog(depths, tile=128, compression=1)):
        [full, half] = cogtiff.read_layers(data[:65536])
        assert (full.width, half.width, full.across * full.down) == (256, 128, 2)
        raw = data[full.offsets[1]:full.offsets[1] + full.counts[1]]
        tile = np.frombuffer(cogtiff.inflate(raw, full.compression, 128 * 128 * 2), "<i2").reshape(128, 128)
        assert (tile == depths[:, 128:]).all()


def test_too_few_bytes_ask_for_more_and_what_is_not_a_tiled_tiff_is_refused(made_up_world):
    grid, _mask = made_up_world
    for short in (8, 40, 300):
        with pytest.raises(cogtiff.NeedMore) as more:
            cogtiff.read_layers(grid[:short])
        assert more.value.needed > short
        # Asking again with what it needed gets further (or all the way).
        try:
            cogtiff.read_layers(grid[:more.value.needed])
        except cogtiff.NeedMore as again:
            assert again.needed > more.value.needed
    for junk in (b"PK\x03\x04" + bytes(60), b"II\x2a\x00" + b"\x08\x00\x00\x00" + bytes(2) + bytes(60)):
        with pytest.raises(cogtiff.NotUsable):
            cogtiff.read_layers(junk)
    with pytest.raises(cogtiff.NotUsable):
        cogtiff.inflate(b"not deflate", 8, 10)
    with pytest.raises(cogtiff.NotUsable):
        cogtiff.inflate(zlib.compress(bytes(5)), 8, 10)
    # A picture that is not the whole world is not the grid of depths.
    assert not cogtiff.whole_world(cogtiff.read_layers(made_up_cog(made_up_depths(256), geo=False)[:65536])[0])


def bigtiff_tag_set(data: bytes, image: int, number: int, value: int) -> bytes:
    """A BigTIFF with one inline LONG tag of the `image`-th IFD (0 first) set to `value`."""
    out = bytearray(data)
    at = struct.unpack("<Q", out[8:16])[0]
    for _ in range(image):
        count = struct.unpack("<Q", out[at:at + 8])[0]
        at = struct.unpack("<Q", out[at + 8 + count * 20:at + 16 + count * 20])[0]
    count = struct.unpack("<Q", out[at:at + 8])[0]
    for one in range(count):
        entry = at + 8 + one * 20
        if struct.unpack("<H", out[entry:entry + 2])[0] == number:
            out[entry + 12:entry + 16] = struct.pack("<I", value)
            return bytes(out)
    raise AssertionError(f"no tag {number} in image {image}")


def test_a_big_endian_tiff_is_refused_not_read_with_its_bytes_swapped(made_up_world):
    grid, _mask = made_up_world
    with pytest.raises(cogtiff.NotUsable, match="big-endian"):
        cogtiff.read_layers(b"MM" + grid[2:65536])


def test_a_transparency_mask_is_not_a_level(made_up_world):
    cog = made_up_cog(made_up_depths(WIDTH), levels=3)
    sizes = [(one.width, one.height) for one in cogtiff.read_layers(cog[:65536])]
    assert sizes == [(1024, 512), (512, 256), (256, 128)]
    # The second image marked as an overview's mask (NewSubfileType 5 = 1 + 4): the levels skip it.
    masked = bigtiff_tag_set(cog, 1, 254, 5)
    layers = cogtiff.read_layers(masked[:65536])
    assert [(one.width, one.height, one.reduced) for one in layers] == [(1024, 512, False), (256, 128, True)]
    # A full-size mask (4) after the first image too.
    assert [(one.width, one.height) for one in cogtiff.read_layers(bigtiff_tag_set(cog, 1, 254, 4)[:65536])] == [
        (1024, 512), (256, 128)]


def test_a_packing_the_converter_does_not_read_is_refused_clearly(made_up_world, tmp_path, monkeypatch):
    grid, mask = made_up_world
    tool = load("make_seabed")
    source, note = made_up_download(tmp_path, grid, mask)
    read = tool.cogtiff.read_layers
    for field, value, words in (("predictor", 2, "predictor 2"), ("compression", 5, "TIFF compression 5")):
        def changed(data, field=field, value=value):
            layers = read(data)
            setattr(layers[0], field, value)
            return layers

        monkeypatch.setattr(tool.cogtiff, "read_layers", changed)
        download = tool.Download(source, json.loads(note.read_text(encoding="utf-8")))
        try:
            with pytest.raises(tool.Failure, match="packed in a way this app does not read .*" + words):
                tool.Grid(download, 0)
        finally:
            download.close()


def test_the_tiles_are_fetched_in_few_long_runs():
    # Tiles 100 bytes apart are one run; a gap over 64 kB starts another; no run over the most.
    offsets, counts = [1000, 2100, 3200, 200_000, 200_500], [1000, 1000, 1000, 400, 400]
    assert cogtiff.plan_runs(offsets, counts) == [(1000, 4200), (200_000, 200_900)]
    assert cogtiff.plan_runs(offsets, counts, most=2500) == [(1000, 3100), (3200, 4200), (200_000, 200_900)]
    assert cogtiff.plan_runs([5000, 10], [0, 20]) == [(10, 30)]          # an empty tile is never asked for


# --------------------------------------------------------------- the conversion

def test_made_up_depths_land_on_their_mercator_rows_and_the_land_is_0(made_up_world, tmp_path):
    source, note = made_up_download(tmp_path, *made_up_world)
    out = tmp_path / "seabed-z7.pmtiles.part"
    done = convert(source, note, out, "--maxzoom", "2", "--progress")
    assert done.returncode == 0, done.stdout + done.stderr
    lines = done.stdout.splitlines()
    assert lines[-1] == "SUCCESS"
    bars = [line for line in lines if line.startswith("@progress ")]
    assert bars and bars[-1] == "@progress 21 21 Converting"
    assert source.exists()                            # kept: no --delete-source
    with open(out, "rb") as file:
        reader = Reader(MmapSource(file))
        header = reader.header()
        assert (header["min_zoom"], header["max_zoom"], header["tile_type"]) == (0, 2, TileType.WEBP)
        metadata = reader.metadata()
    assert metadata["encoding"] == "terrarium" and "GEBCO" in metadata["attribution"]
    assert "Not for navigation" in metadata["description"]
    for zoom in (0, 2):
        world = depths_of(out, zoom)
        column = mercator_column(-120.0, zoom)          # mid-Pacific of the made-up world: all sea
        for lat in (-70.0, -45.0, 0.0, 30.0, 60.0, 80.0):
            found = world[mercator_row(lat, zoom), column]
            # Within about a cell's worth (10 m a row), and less exact at zoom 0 (its pixels are averages).
            assert abs(found - expected_depth(lat)) <= (12 if zoom == 2 else 40), (zoom, lat, found)
        # The made-up land (10 W to 30 E, 20 S to 40 N) is 0 m, never above the sea.
        assert world[mercator_row(10.0, zoom), mercator_column(10.0, zoom)] == 0
        assert world.max() == 0
    # The land's edges are 0 too at zoom 2, and the sea beside it is deep.
    world = depths_of(out, 2)
    land = made_up_land_mask(WIDTH)
    assert land.any()
    assert world[mercator_row(10.0, 2), mercator_column(-12.0, 2)] < -1000
    assert world[mercator_row(10.0, 2), mercator_column(28.0, 2)] == 0


def test_the_coarser_level_makes_the_small_map_and_flat_land_tiles_are_stored_once(tmp_path):
    # A made-up world whose whole north is land: the northern tiles are flat 0 m.
    depths = made_up_depths(WIDTH)
    tid = made_up_tid(depths)
    tid[: WIDTH // 4] = 0
    source, note = made_up_download(tmp_path, made_up_cog(depths, levels=3), made_up_cog(tid, levels=3, nodata="127"),
                                    level=1)
    out = tmp_path / "seabed-z6.pmtiles.part"
    done = convert(source, note, out, "--maxzoom", "2", "--workers", "1", "--delete-source")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "512 x 256 cells" in done.stdout          # level 1: half the cells each way
    assert not source.exists()                        # the pack was written: then the download went
    world = depths_of(out, 2)
    assert (world[:1016] == 0).all()                 # the north half is land (blending to the sea in a cell)
    found = world[mercator_row(-45.0, 2), mercator_column(-120.0, 2)]
    assert abs(found - expected_depth(-45.0)) <= 25   # a cell is two of the full grid's rows
    # Every picture is stored once: the flat tiles (zoom 2's top row; the rows below reach the sea) and the
    # tiles alike (the made-up depths are the same all along a row of the world, away from its land).
    zxys = [(z, x, y) for z in range(3) for x in range(1 << z) for y in range(1 << z)]
    flat = sum(int(not depths_of_tile(out, *zxy).any()) for zxy in zxys)
    assert flat == 4
    with open(out, "rb") as file:
        reader = Reader(MmapSource(file))
        header = reader.header()
        different = len({reader.get(*zxy) for zxy in zxys})
    assert different <= 21 - flat + 1
    assert (header["addressed_tiles_count"], header["tile_contents_count"]) == (21, different)
    assert f"21 tiles ({different} different)" in done.stdout


def test_a_damaged_or_incomplete_download_fails_with_exit_1_and_keeps_nothing(made_up_world, tmp_path):
    grid, mask = made_up_world
    source, note = made_up_download(tmp_path, grid, mask)
    out = tmp_path / "seabed-z7.pmtiles.part"
    # Short by a byte.
    data = source.read_bytes()
    source.write_bytes(data[:-1])
    done = convert(source, note, out, "--maxzoom", "1")
    assert done.returncode == 1 and done.stdout.splitlines()[-1].startswith("FAILED: the download is not complete")
    assert not out.exists()
    # A tile's bytes damaged (the whole length kept).
    damaged = bytearray(data)
    layer = cogtiff.read_layers(grid[:65536])[0]
    at = len(damaged) - (len(mask) - 65536) - 3000      # inside the grid's last run
    damaged[at:at + 200] = bytes(200)
    source.write_bytes(bytes(damaged))
    done = convert(source, note, out, "--maxzoom", "1")
    assert done.returncode == 1 and "FAILED:" in done.stdout.splitlines()[-1], done.stdout
    assert not out.exists() and layer.width == WIDTH
    # A note that is not a note.
    note.write_text("{not json", encoding="utf-8")
    done = convert(source, note, out, "--maxzoom", "1")
    assert done.returncode == 1 and "note cannot be read" in done.stdout
    assert not list(tmp_path.glob("*.tiles.part"))


def test_the_download_is_deleted_only_once_the_pack_is_written(made_up_world, tmp_path, monkeypatch, capsys):
    grid, mask = made_up_world
    tool = load("make_seabed")
    source, note = made_up_download(tmp_path, grid, mask)
    out = tmp_path / "seabed-z7.pmtiles.part"
    arguments = [str(source), str(note), str(out), "--maxzoom", "1", "--workers", "1", "--delete-source"]
    # The disk fails while the pack is written: the download is kept (exit 4, Resume converts again).
    def full_disk(*_args, **_kwargs):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(tool.Tiles, "write_pack", full_disk)
    assert tool.main(arguments) == tool.KEEP_SOURCE
    assert capsys.readouterr().out.splitlines()[-1] == (
        "FAILED: the disk became full while converting the map; free some space, then press Resume")
    assert source.is_file() and not out.exists()
    # Stopped (Pause, or the app closing) while the pack is written: kept too.
    def stopped(*_args, **_kwargs):
        raise KeyboardInterrupt

    monkeypatch.setattr(tool.Tiles, "write_pack", stopped)
    assert tool.main(arguments) == tool.KEEP_SOURCE
    assert source.is_file() and not out.exists()
    assert not list(tmp_path.glob("*.tiles.part"))
    # Written: then the download goes.
    monkeypatch.undo()
    assert tool.main(arguments) == 0
    assert out.is_file() and not source.exists()


def test_a_value_error_in_the_data_fails_with_exit_1_not_resume(made_up_world, tmp_path, monkeypatch, capsys):
    grid, mask = made_up_world
    tool = load("make_seabed")
    source, note = made_up_download(tmp_path, grid, mask)
    out = tmp_path / "seabed-z7.pmtiles.part"

    def odd(*_args, **_kwargs):
        raise ValueError("cannot reshape array")

    monkeypatch.setattr(tool.Maker, "run", odd)
    assert tool.main([str(source), str(note), str(out), "--maxzoom", "1", "--workers", "1"]) == 1
    last = capsys.readouterr().out.splitlines()[-1]
    assert last.startswith("FAILED: the downloaded depths could not be converted (ValueError)")
    assert "press Download" in last and "Resume" not in last
    assert not out.exists()
    # Any other OSError (not a full disk) keeps the download for Resume.
    def locked(*_args, **_kwargs):
        raise PermissionError(errno.EACCES, "Access is denied")

    monkeypatch.setattr(tool.Maker, "run", locked)
    assert tool.main([str(source), str(note), str(out), "--maxzoom", "1", "--workers", "1"]) == tool.KEEP_SOURCE
    assert "press Resume" in capsys.readouterr().out.splitlines()[-1]


def test_the_sampling_figures():
    tool = load("make_seabed")
    lats = tool.mercator_latitudes(0, 0)
    assert lats.shape == (512,) and lats[0] == pytest.approx(85.05, abs=0.2)
    assert lats[-1] == pytest.approx(-85.05, abs=0.2)
    assert lats[256] == pytest.approx(0.0, abs=0.4)
    # Terrarium: whole metres, blue 0; 0 m is (128, 0, 0).
    depths = np.zeros((512, 512), dtype=np.float32)
    depths[0, :3] = [0.0, -1.0, -10_900.0]
    picture = tool.terrarium(depths)
    assert picture[0, :3].tolist() == [[128, 0, 0], [127, 255, 0], [85, 108, 0]]
    assert (tool.terrarium(None) == [128, 0, 0]).all()            # a tile with no sea: flat 0 m
    # Four children averaged into one parent, a missing child counting as 0 m (land).
    child = np.full((512, 512), -1000.0, dtype=np.float32)
    parent = tool.halve([child, None, child, child])
    assert parent.shape == (512, 512) and parent[0, 0] == -1000.0 and parent[0, 300] == 0.0
    assert tool.halve([None, None, None, None]) is None
