"""The weather maps, engine side (docs/ARCHITECTURE.md, "Weather maps").

NOAA's GFS server is played by a stand-in on 127.0.0.1 holding a made-up
.idx file and made-up GRIB2 fields written by tests/helpers/gribmaker.py
(smooth made-up numbers, a few kilobytes each). No real forecast is in the
repository, and nothing leaves this PC. Every data folder is a test folder.
"""

import asyncio
import calendar
import functools
import math
import struct
import sys
import zlib
from datetime import datetime, timezone
from pathlib import Path

import pytest
from aiohttp import web

from conftest import layers, next_message, open_ws
from engine import grib2, wxmaps, wxtiles
from engine.app import Engine
from engine.wxmaps import (HEADER_SIZE, MadeUpWxMaps, NoWxMaps, WxMaps, find_field, newest_ready, now_hour,
                           pack_field, parse_idx, read_header, run_name, run_time)
from engine.wxtiles import HEIGHT, WIDTH

HELPERS = Path(__file__).resolve().parents[1] / "helpers"
sys.path.insert(0, str(HELPERS))
import gribmaker  # noqa: E402

TOKEN = "test-token"
# A made-up moment: 4 December 2026, 14:00 UTC. The newest run at least 5 hours old is 06 UTC.
NOW = calendar.timegm((2026, 12, 4, 14, 0, 0))
RUN = "2026120406"
RUN_BEFORE = "2026120400"


# ------------------------------------------------------------- made-up data

@functools.lru_cache(maxsize=None)
def made_up_message(layer: str, run: str, hour: int, kind: str = "smooth") -> bytes:
    """A made-up GFS field in NOAA's own layout: 1440 x 721 points from 90 N
    and 0 degrees, packed as GFS packs them (5.3, order 2). Smooth on purpose,
    so that it packs into a few kilobytes."""
    when = datetime.strptime(run, "%Y%m%d%H").replace(tzinfo=timezone.utc)
    values = []
    for row in range(HEIGHT):
        lat = 90.0 - row * 0.25
        if layer in ("wind-u", "wind-v"):
            # 10 m/s towards the east at the equator, less towards the poles; 2 m/s towards the north.
            line = [10.0 * math.cos(math.radians(lat))] * WIDTH if layer == "wind-u" else [2.0] * WIDTH
            if kind == "marker" and layer == "wind-u":
                line[:4] = [-20.0] * 4                    # a gust towards the west just east of 0 degrees
        elif layer == "temperature":
            kelvin = 273.15 + 30.0 - 0.75 * abs(lat) + hour * 0.1
            line = [kelvin] * WIDTH
            if kind == "marker":
                line[:8] = [kelvin + 20.0] * 8           # a hot spot just east of 0 degrees
        else:
            rate = (4.0 / 3600.0) if 10.0 <= lat <= 20.0 else 0.0    # 4 mm/h in a band, dry elsewhere
            line = [rate] * WIDTH
        values.extend(line)
    category, number, decimal = {"temperature": (0, 0, 2), "rain": (1, 7, 6), "wind-u": (2, 2, 1),
                                 "wind-v": (2, 3, 1)}[layer]
    return gribmaker.message(values, WIDTH, HEIGHT, la1=90.0, lo1=0.0, di=0.25, dj=0.25, category=category,
                             number=number, run=when, hour=hour, packing=3, order=2, decimal=decimal,
                             group="runs")


class Noaa:
    """The stand-in NOAA: a .idx and a big file per run and hour, byte ranges, failures on demand."""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.requests: list[tuple[str, str | None]] = []
        self.status: int | None = None          # answer every request with this, when set
        self.whole = False                      # answer a range with the whole file (200)

    def publish(self, run: str, hour: int, layers_wanted=("temperature", "rain"), kind="smooth"):
        """Write the run's big file for one hour: a made-up field before, between and after ours."""
        when = datetime.strptime(run, "%Y%m%d%H").replace(tzinfo=timezone.utc)
        time_words = "anl" if hour == 0 else f"{hour} hour fcst"
        filler = b"GRIB" + b"\0" * 60 + b"7777"
        body, idx, number = b"", "", 1

        def add(data, what, level, words):
            nonlocal body, idx, number
            idx += gribmaker.idx_line(number, len(body), when, what, level, words)
            body += data
            number += 1

        add(filler, "PRMSL", "mean sea level", time_words)
        if "temperature" in layers_wanted:
            add(made_up_message("temperature", run, hour, kind), "TMP", "2 m above ground", time_words)
        add(filler, "RH", "2 m above ground", time_words)
        if "rain" in layers_wanted:
            if hour:
                add(filler, "PRATE", "surface", f"0-{hour} hour ave fcst")   # an average: never the one asked
            add(made_up_message("rain", run, hour), "PRATE", "surface", time_words)
        if "wind" in layers_wanted:
            add(made_up_message("wind-u", run, hour, kind), "UGRD", "10 m above ground", time_words)
            add(made_up_message("wind-v", run, hour, kind), "VGRD", "10 m above ground", time_words)
        add(filler, "GUST", "surface", time_words)
        path = f"gfs.{run[:8]}/{run[8:]}/atmos/gfs.t{run[8:]}z.pgrb2.0p25.f{hour:03d}"
        self.files[path] = body
        self.files[path + ".idx"] = idx.encode("ascii")
        return idx

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/{path:.*}", self._answer)])
        return app

    async def _answer(self, request):
        wanted = request.headers.get("Range")
        self.requests.append((request.path.lstrip("/"), wanted))
        if self.status is not None:
            return web.Response(status=self.status)
        body = self.files.get(request.path.lstrip("/"))
        if body is None:
            return web.Response(status=404)
        if wanted and not self.whole:
            first, _, last = wanted[6:].partition("-")
            part = body[int(first):int(last) + 1 if last else None]
            return web.Response(status=206, body=part,
                                headers={"Content-Range": f"bytes {first}-{int(first) + len(part) - 1}/{len(body)}"})
        return web.Response(body=body)

    def asked(self):
        return [(path.rsplit("/", 1)[-1], wanted) for path, wanted in self.requests]


@pytest.fixture
async def noaa(aiohttp_server):
    made = Noaa()
    made.server = await aiohttp_server(made.app())
    made.base = str(made.server.make_url("/"))
    return made


def maps_for(home, noaa, clock=lambda: NOW):
    return WxMaps(home, clock=clock, base=noaa.base)


async def until(happened, seconds=10.0):
    async with asyncio.timeout(seconds):
        while not happened():
            await asyncio.sleep(0.02)


def png_facts(data: bytes) -> dict:
    """The parts of a PNG this test needs: size, palette, transparency and the pixels."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    at, chunks = 8, {}
    while at < len(data):
        length = struct.unpack(">I", data[at:at + 4])[0]
        kind, body = data[at + 4:at + 8], data[at + 8:at + 8 + length]
        crc = struct.unpack(">I", data[at + 8 + length:at + 12 + length])[0]
        assert crc == zlib.crc32(kind + body) & 0xFFFFFFFF
        chunks[kind] = chunks.get(kind, b"") + body
        at += 12 + length
    width, height, depth, colour = struct.unpack(">IIBB", chunks[b"IHDR"][:10])
    raw = zlib.decompress(chunks[b"IDAT"])
    rows = [raw[r * (width + 1) + 1:(r + 1) * (width + 1)] for r in range(height)]
    assert all(raw[r * (width + 1)] == 0 for r in range(height))
    return {"size": (width, height), "depth": depth, "colour": colour, "palette": chunks[b"PLTE"],
            "alpha": chunks[b"tRNS"], "rows": rows}


# ------------------------------------------------------------------ the decoder

@pytest.mark.parametrize("packing, order, bitmap, missing", [
    (0, 2, False, 0), (2, 2, False, 0), (3, 1, False, 0), (3, 2, False, 0), (0, 2, True, 0), (3, 2, True, 0),
    (2, 2, False, 1)])
def test_the_decoder_reads_every_packing_gfs_uses(packing, order, bitmap, missing):
    ni, nj = 9, 5
    values = [250.0 + 7.3 * ((i * 7 + j * 3) % 11) - 2.1 * j for j in range(nj) for i in range(ni)]
    if bitmap or missing:
        values[4] = values[30] = None
    data = gribmaker.message(values, ni, nj, packing=packing, order=order, bitmap=bitmap,
                             missing_management=missing, decimal=1, group=4)
    assert len(data) < 400                                  # a few hundred bytes
    message = grib2.read(data)
    assert (message.ni, message.nj, message.template) == (ni, nj, packing)
    got = grib2.field_values(message)
    for mine, theirs in zip(got, values):
        assert (mine is None) == (theirs is None)
        if mine is not None:
            assert abs(mine - theirs) <= 0.051
    # One byte per point: the convert function is used, missing points are 0.
    packed = grib2.field_bytes(message, lambda value: value - 200)
    assert len(packed) == ni * nj
    assert [byte for byte, value in zip(packed, values) if value is None] == [0] * (2 if bitmap or missing else 0)
    assert packed[0] == round(values[0] - 200) or abs(packed[0] - (values[0] - 200)) <= 1


def test_the_decoder_reads_the_grid_and_the_field_it_is():
    data = gribmaker.message([1.0] * 12, 4, 3, la1=-90.0, lo1=0.0, scanning=64, category=1, number=7,
                             run=datetime(2026, 12, 4, 6, tzinfo=timezone.utc), packing=0)
    message = grib2.read(data)
    assert (message.category, message.number, message.discipline) == (1, 7, 0)
    assert message.la1 == -90.0 and message.scanning == 64 and message.di == 90.0
    assert message.reference_time == calendar.timegm((2026, 12, 4, 6, 0, 0))


@pytest.mark.parametrize("spoil, words", [
    (lambda data: b"GRIX" + data[4:], "not a GRIB"),
    (lambda data: data[:7] + b"\x01" + data[8:], "edition"),
    (lambda data: data[:-4] + b"7778", "7777"),
    (lambda data: data[:len(data) // 2], "cut short"),
])
def test_the_decoder_refuses_what_it_cannot_read(spoil, words):
    data = gribmaker.message([1.0] * 12, 4, 3, packing=0)
    with pytest.raises(grib2.Grib2Error, match=words):
        grib2.read(spoil(data))


def test_the_decoder_refuses_other_grids_scans_and_templates():
    with pytest.raises(grib2.Grib2Error, match="grid template"):
        grib2.read(gribmaker.message([1.0] * 12, 4, 3, packing=0, grid_template=40))
    with pytest.raises(grib2.Grib2Error, match="scanning mode"):
        grib2.read(gribmaker.message([1.0] * 12, 4, 3, packing=0, scanning=128))
    with pytest.raises(grib2.Grib2Error, match="data template"):
        grib2.read(gribmaker.message([1.0] * 12, 4, 3, packing=0, data_template=40))


def test_a_whole_made_up_gfs_field_is_small_and_decodes_to_the_world_grid():
    data = made_up_message("temperature", RUN, 3, "marker")
    assert len(data) < 16 * 1024
    grid = pack_field("temperature", grib2.read(data))
    assert len(grid) == WIDTH * HEIGHT
    # Row 0 is 90 N, column 0 is 180 W: NOAA's column 0 (0 degrees) is now in the middle.
    assert grid[720] > grid[719] and grid[720] == grid[727] > grid[728]
    north_pole = wxtiles.temperature_of(grid[0])
    equator = wxtiles.temperature_of(grid[360 * WIDTH + 100])
    assert abs(north_pole - (30.0 - 67.5 + 0.3)) < 0.5 and abs(equator - 30.3) < 0.5


def test_a_field_of_another_kind_or_grid_is_refused():
    with pytest.raises(grib2.Grib2Error, match="not the one asked"):
        pack_field("rain", grib2.read(made_up_message("temperature", RUN, 3)))
    small = grib2.read(gribmaker.message([280.0] * 12, 4, 3, packing=0))
    with pytest.raises(grib2.Grib2Error, match="0.25-degree"):
        pack_field("temperature", small)


def test_rain_is_the_rate_in_mm_per_hour():
    grid = pack_field("rain", grib2.read(made_up_message("rain", RUN, 3)))
    wet = grid[(90 - 15) * 4 * WIDTH + 5]
    assert abs(wxtiles.rain_of(wet) - 4.0) < 0.15
    assert grid[0] == 0 and grid[360 * WIDTH] == 0


# ------------------------------------------------------------ the index file

IDX = """1:0:d=2026120406:PRMSL:mean sea level:3 hour fcst:
2:1000:d=2026120406:TMP:2 m above ground:3 hour fcst:
3:2600:d=2026120406:PRATE:surface:0-3 hour ave fcst:
4:3000:d=2026120406:PRATE:surface:3 hour fcst:
5:4500:d=2026120406:UGRD:10 m above ground:3 hour fcst:
"""


def test_the_index_gives_the_byte_range_of_each_field():
    lines = parse_idx(IDX + "not a line\n")
    assert len(lines) == 5
    assert find_field(lines, "temperature", RUN) == (1000, 2599)
    assert find_field(lines, "rain", RUN) == (3000, 4499)          # the rate, never the average
    last = parse_idx(IDX.splitlines()[3] + "\n")
    with pytest.raises(wxmaps.SourceError, match="cut short"):       # the last field: never a range without an end
        find_field(last, "rain", RUN)
    with pytest.raises(wxmaps.SourceError, match="another run"):
        find_field(lines, "temperature", RUN_BEFORE)
    with pytest.raises(wxmaps.SourceError, match="no TMP"):
        find_field(parse_idx(IDX.replace("TMP", "TMAX")), "temperature", RUN)


def test_which_run_and_which_step_is_now():
    assert run_name(newest_ready(NOW)) == RUN
    assert run_name(newest_ready(calendar.timegm((2026, 12, 4, 10, 59, 0)))) == RUN_BEFORE
    run_at = run_time(RUN)
    assert run_at == calendar.timegm((2026, 12, 4, 6, 0, 0))
    assert now_hour(run_at, NOW) == 9                                  # 14:00 is nearest 15:00
    assert now_hour(run_at, run_at + 4.4 * 3600) == 3
    assert now_hour(run_at, run_at - 3600) == 0


# ------------------------------------------------------------------- the tiles

def test_a_tile_is_a_palette_png_in_the_layers_colours():
    grid = bytes([wxtiles.temperature_byte(20.0)]) * (WIDTH * HEIGHT)
    facts = png_facts(wxtiles.tile_png("temperature", grid, 2, 1, 1))
    assert facts["size"] == (256, 256) and (facts["depth"], facts["colour"]) == (8, 3)
    byte = wxtiles.temperature_byte(20.0)
    assert all(set(row) == {byte} for row in facts["rows"])
    colour = tuple(facts["palette"][byte * 3:byte * 3 + 3])
    # 20 degrees: the orange of the table (a byte is a step of 0.43 degrees: the colour may be a hair off).
    assert all(abs(a - b) <= 2 for a, b in zip(colour, (0xf5, 0xad, 0x3b))) and facts["alpha"][byte] == 255
    assert facts["alpha"][0] == 0


def test_light_rain_is_see_through_and_heavy_rain_is_red():
    table = wxtiles.colour_table("rain")
    assert table[wxtiles.rain_byte(0.07)][3] == 0
    assert 100 < table[wxtiles.rain_byte(0.1)][3] < 160
    assert all(abs(a - b) <= 2 for a, b in zip(table[wxtiles.rain_byte(20.0)][:3], (0xdc, 0x26, 0x26)))


def test_tiles_follow_the_map_projection_and_wrap_across_the_180_degree_line():
    # Hot (40 degrees) in the column at 180 W only: the tile at the far west and the far east both see it.
    grid = bytearray([wxtiles.temperature_byte(0.0)]) * (WIDTH * HEIGHT)
    for row in range(HEIGHT):
        grid[row * WIDTH] = wxtiles.temperature_byte(40.0)
    west = png_facts(wxtiles.tile_png("temperature", bytes(grid), 3, 0, 3))["rows"][200]
    east = png_facts(wxtiles.tile_png("temperature", bytes(grid), 3, 7, 3))["rows"][200]
    assert west[0] > west[128] and east[255] > east[128]
    # Rows: the top of the zoom-0 tile is about 85 N, its middle the equator.
    grid = bytes(wxtiles.temperature_byte(30.0 - 0.75 * abs(90.0 - row * 0.25)) for row in range(HEIGHT)
                 for _ in range(WIDTH))
    rows = png_facts(wxtiles.tile_png("temperature", grid, 0, 0, 0))["rows"]
    assert abs(wxtiles.temperature_of(rows[128][10]) - 30.0) < 0.6
    assert abs(wxtiles.temperature_of(rows[0][10]) - (30.0 - 0.75 * 85.0)) < 1.0
    # (The flat map's tiles are the forecast up to the edge; the globe's own tiles, with their polar caps,
    # are in tests/engine/test_globe.py. Row 28 of the zoom-0 tile lies at about 80 N.)
    lat = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * 28.5 / 256))))
    assert 79.5 < lat < 80.5
    assert abs(wxtiles.temperature_of(rows[28][10]) - (30.0 - 0.75 * lat)) < 1.0


def test_the_tile_cache_keeps_to_its_size():
    cache = wxtiles.TileCache(most=100)
    for k in range(5):
        cache.put(k, b"x" * 40)
    assert len(cache) == 2 and cache.size == 80 and cache.get(0) is None and cache.get(4) is not None


# ---------------------------------------------------------------- fetching

async def test_only_the_field_switched_on_is_fetched_with_one_byte_range(home, noaa):
    idx = noaa.publish(RUN, 9)
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.answer()["layers"]["temperature"]["tiles"])
    finally:
        await maps.stop()
    first, last = find_field(parse_idx(idx), "temperature", RUN)
    assert noaa.asked() == [("gfs.t06z.pgrb2.0p25.f009.idx", None),
                            ("gfs.t06z.pgrb2.0p25.f009", f"bytes={first}-{last}")]
    assert last - first + 1 == len(made_up_message("temperature", RUN, 9))
    # On this PC: one file of 64 bytes of header and one byte per point.
    path = home / "weather" / "gfs" / RUN / "temperature-009.bin"
    data = path.read_bytes()
    assert len(data) == HEADER_SIZE + WIDTH * HEIGHT
    head = read_header(data[:HEADER_SIZE])
    assert head == {"layer": "temperature", "run_at": run_time(RUN), "valid": run_time(RUN) + 9 * 3600,
                    "hour": 9, "fetched": NOW}
    assert not (home / "weather" / "gfs" / RUN / "rain-009.bin").exists()


async def test_the_answer_says_the_run_the_steps_and_the_tiles(home, noaa):
    noaa.publish(RUN, 9)
    maps = maps_for(home, noaa)
    await maps.switch("rain", True)
    try:
        await until(lambda: maps.answer()["layers"]["rain"]["tiles"])
        answer = maps.answer()
        assert answer["on"] is True and answer["run"] == RUN and answer["run_at"] == run_time(RUN)
        assert answer["now"] == 9 and answer["ahead"] == 0 and answer["offline"] is False
        assert len(answer["steps"]) == 17 and answer["steps"][0] == {"ahead": 0, "hour": 9,
                                                                      "valid": run_time(RUN) + 9 * 3600}
        assert answer["steps"][-1]["ahead"] == 48 and answer["steps"][-1]["hour"] == 57
        assert answer["layers"]["rain"] == {"on": True, "loading": False, "hour": 9,
                                            "valid": run_time(RUN) + 9 * 3600,
                                            "tiles": f"/wx/map/rain/{RUN}/9/{{z}}/{{x}}/{{y}}.png", "field": None,
                                            "saved": [9], "problem": None, "again": None}
        assert answer["trouble"] is None and answer["retry_at"] is None
        assert answer["layers"]["temperature"]["on"] is False and answer["layers"]["temperature"]["tiles"] is None
        assert answer["legends"]["rain"]["unit"] == "mm/h" and answer["legends"]["temperature"]["unit"] == "°C"
        assert answer["credit"] == "Forecast based on NOAA GFS data" and answer["maxzoom"] == 5
        status = maps.status()
        assert status["id"] == "gfs" and status["kind"] == "weather" and status["state"] == "live"
        assert status["count"] == 1 and status["age"] == 0 and status["credit"] == "Forecast based on NOAA GFS data"
        # A tile of it: the band of 4 mm/h around 15 N, dry elsewhere.
        tile = png_facts(await maps.tile("rain", RUN, 9, 0, 0, 0))
        assert len(set(tile["rows"][117])) == 1 and tile["rows"][117][0] > 0      # about 15 N
        assert set(tile["rows"][20]) == {0}
        assert await maps.tile("rain", RUN, 9, 6, 0, 0) is None                    # zoom 6: none
        assert await maps.tile("temperature", RUN, 9, 0, 0, 0) is None             # that layer is off
        assert await maps.tile("rain", RUN, 12, 0, 0, 0) is None                   # not on this PC
    finally:
        await maps.stop()


async def test_a_later_step_is_fetched_once_and_kept(home, noaa):
    noaa.publish(RUN, 9)
    noaa.publish(RUN, 15)
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.answer()["layers"]["temperature"]["tiles"])
        maps.set_ahead(6)
        await until(lambda: maps.answer()["layers"]["temperature"]["hour"] == 15)
        maps.set_ahead(0)
        await until(lambda: maps.answer()["layers"]["temperature"]["hour"] == 9)
        await asyncio.sleep(0.2)
    finally:
        await maps.stop()
    assert [name for name, _ in noaa.asked()] == [
        "gfs.t06z.pgrb2.0p25.f009.idx", "gfs.t06z.pgrb2.0p25.f009",
        "gfs.t06z.pgrb2.0p25.f015.idx", "gfs.t06z.pgrb2.0p25.f015"]


async def test_the_run_before_is_used_while_the_newest_is_not_out(home, noaa):
    noaa.publish(RUN_BEFORE, 15)
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.answer()["layers"]["temperature"]["tiles"])
    finally:
        await maps.stop()
    assert [name for name, _ in noaa.asked()] == [
        "gfs.t06z.pgrb2.0p25.f009.idx", "gfs.t00z.pgrb2.0p25.f015.idx", "gfs.t00z.pgrb2.0p25.f015"]
    assert maps._run == RUN_BEFORE


async def test_nothing_is_asked_while_both_switches_are_off(home, noaa):
    noaa.publish(RUN, 9)
    maps = maps_for(home, noaa)
    maps.set_ahead(6)
    assert maps.answer()["on"] is False and maps.answer()["steps"] == []
    assert maps.status()["state"] == "off"
    await maps._look()
    await maps.switch("rain", False)
    await asyncio.sleep(0.2)
    assert noaa.requests == []


async def test_a_failure_backs_off_one_two_four_minutes(home, noaa):
    clock = [NOW]
    noaa.status = 500
    maps = maps_for(home, noaa, clock=lambda: clock[0])
    maps._on["temperature"] = True
    await maps._look()
    assert maps.status()["state"] == "error"
    assert maps.status()["detail"] == "Weather maps: NOAA answered HTTP 500; trying again in 1 min"
    assert maps._retry_at == NOW + 60
    asked = len(noaa.requests)
    clock[0] += 30
    await maps._look()                                   # too soon: nothing asked
    assert len(noaa.requests) == asked
    clock[0] = NOW + 61
    await maps._look()
    assert maps._retry_at == clock[0] + 120
    noaa.status = 429
    clock[0] += 121
    await maps._look()
    assert maps._retry_at >= clock[0] + 15 * 60          # told to slow down without a time: 15 minutes
    noaa.status = None
    noaa.publish(RUN, 9)
    clock[0] = maps._retry_at + 1
    await maps._look()
    assert maps.status()["state"] == "live" and maps._failures == 0
    await maps.stop()


async def test_a_part_of_another_size_or_a_whole_file_is_refused(home, noaa):
    noaa.publish(RUN, 9)
    noaa.whole = True
    maps = maps_for(home, noaa)
    maps._on["temperature"] = True
    await maps._look()
    assert maps.status()["state"] == "error" and "HTTP 200" in maps.status()["detail"]
    assert not (home / "weather").exists()
    await maps.stop()


async def test_a_field_that_cannot_be_read_is_not_kept(home, noaa):
    noaa.publish(RUN, 9)
    path = "gfs.20261204/06/atmos/gfs.t06z.pgrb2.0p25.f009"
    first, last = find_field(parse_idx(noaa.files[path + ".idx"].decode()), "temperature", RUN)
    noaa.files[path] = noaa.files[path][:first + 30] + b"\xff" * 40 + noaa.files[path][first + 70:]
    clock = [NOW]
    maps = maps_for(home, noaa, clock=lambda: clock[0])
    maps._on["temperature"] = True
    await maps._look()
    status = maps.status()
    assert status["state"] == "error"
    assert status["detail"].startswith("Weather maps: NOAA sent a field that could not be read")
    assert status["age"] is None                       # nothing came that could be kept: never "fresh"
    assert not (home / "weather" / "gfs" / RUN / "temperature-009.bin").exists()
    # The card is told: that time could not be read (not "Loading" for ever).
    layer = maps.answer()["layers"]["temperature"]
    assert layer["problem"] == "unreadable" and layer["tiles"] is None and layer["loading"] is False
    # The same bytes would come again: that field is not asked for again for this run, however long.
    asked = len(noaa.requests)
    for _ in range(3):
        clock[0] += 31 * 60
        await maps._look()
    assert len(noaa.requests) == asked and maps.status()["state"] == "error"
    await maps.stop()


async def test_with_nothing_on_this_pc_the_answer_says_what_went_wrong(home, noaa):
    clock = [NOW]
    maps = maps_for(home, noaa, clock=lambda: clock[0])           # NOAA has nothing at all: 404 everywhere
    maps._on["temperature"] = True
    await maps._look()
    answer = maps.answer()
    assert answer["run"] is None and answer["offline"] is False
    assert answer["trouble"] == "NOAA has no recent forecast run" and answer["retry_at"] == NOW + 60
    assert maps.status()["state"] == "error" and maps.status()["age"] is None
    noaa.status = 500
    clock[0] += 61
    await maps._look()
    assert maps.answer()["trouble"] == "NOAA answered HTTP 500" and maps.answer()["retry_at"] == clock[0] + 120
    noaa.status = None
    noaa.publish(RUN, 9)
    clock[0] += 121
    await maps._look()
    assert maps.answer()["trouble"] is None and maps.answer()["retry_at"] is None
    assert maps.answer()["layers"]["temperature"]["tiles"] and maps.status()["age"] == 0
    await maps.stop()


async def test_a_step_not_published_yet_holds_up_no_other_step(home, noaa):
    clock = [NOW]
    noaa.publish(RUN, 9)
    noaa.publish(RUN, 12)                                          # hour 15 is not out yet
    maps = maps_for(home, noaa, clock=lambda: clock[0])
    maps._on["temperature"] = True
    await maps._look()
    maps.set_ahead(6)
    await maps._look()
    answer = maps.answer()
    layer = answer["layers"]["temperature"]
    assert layer["problem"] == "missing" and layer["again"] == NOW + 5 * 60 and layer["tiles"] is None
    # Not a failure: NOAA answered. Nothing waits, nothing says "could not be reached".
    assert answer["trouble"] is None and answer["offline"] is False and maps._failures == 0
    assert maps.status()["state"] == "live" and "not published that time yet" in maps.status()["detail"]
    maps.set_ahead(3)
    await maps._look()                                             # hour 12 is out: fetched at once
    assert maps.answer()["layers"]["temperature"]["hour"] == 12
    assert maps.answer()["layers"]["temperature"]["problem"] is None
    maps.set_ahead(6)
    await maps._look()                                             # within its own wait: not asked
    clock[0] += 5 * 60 + 1
    await maps._look()                                             # asked again; still not out: a longer wait
    assert maps.answer()["layers"]["temperature"]["again"] == clock[0] + 10 * 60
    noaa.publish(RUN, 15)
    clock[0] += 10 * 60 + 1
    await maps._look()
    assert maps.answer()["layers"]["temperature"]["hour"] == 15
    assert maps.answer()["layers"]["temperature"]["problem"] is None
    await maps.stop()
    assert [name for name, _ in noaa.asked()] == [
        "gfs.t06z.pgrb2.0p25.f009.idx", "gfs.t06z.pgrb2.0p25.f009",
        "gfs.t06z.pgrb2.0p25.f015.idx",
        "gfs.t06z.pgrb2.0p25.f012.idx", "gfs.t06z.pgrb2.0p25.f012",
        "gfs.t06z.pgrb2.0p25.f015.idx",
        "gfs.t06z.pgrb2.0p25.f015.idx", "gfs.t06z.pgrb2.0p25.f015"]


async def test_a_cut_short_index_is_read_afresh_and_no_range_is_asked_without_an_end(home, noaa):
    clock = [NOW]
    idx = noaa.publish(RUN, 9)
    path = "gfs.20261204/06/atmos/gfs.t06z.pgrb2.0p25.f009.idx"
    cut = "".join(line + "\n" for line in idx.splitlines() if "PRMSL" in line or "TMP" in line)
    noaa.files[path] = cut.encode("ascii")                       # ends just after the TMP line
    maps = maps_for(home, noaa, clock=lambda: clock[0])
    maps._on["temperature"] = True
    await maps._look()
    assert maps.status()["state"] == "error" and "cut short" in maps.status()["detail"]
    assert maps.answer()["trouble"] == "NOAA's index is cut short"
    noaa.files[path] = idx.encode("ascii")                       # NOAA puts it right
    clock[0] += 61
    await maps._look()
    assert maps.status()["state"] == "live" and maps.answer()["layers"]["temperature"]["tiles"]
    await maps.stop()
    # The index was asked again (not kept from the failed try), and every range had an end.
    assert [name for name, _ in noaa.asked()] == [
        "gfs.t06z.pgrb2.0p25.f009.idx", "gfs.t06z.pgrb2.0p25.f009.idx", "gfs.t06z.pgrb2.0p25.f009"]
    assert all(wanted is None or not wanted.endswith("-") for _, wanted in noaa.asked())


# ----------------------------------------------------------- on this PC

async def test_only_the_newest_two_runs_stay_on_this_pc(home, noaa):
    folder = home / "weather" / "gfs"
    for run in ("2026120318", "2026120400"):
        (folder / run).mkdir(parents=True)
        (folder / run / "temperature-003.bin").write_bytes(
            wxmaps.header("temperature", run, 3, NOW - 9000) + b"\0" * (WIDTH * HEIGHT))
    (folder / "notes").mkdir()                                   # not a run: never touched
    (folder / "notes" / "keep.txt").write_text("mine")
    noaa.publish(RUN, 9)
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.answer()["layers"]["temperature"]["tiles"])
    finally:
        await maps.stop()
    assert sorted(path.name for path in folder.iterdir()) == ["2026120400", RUN, "notes"]
    assert (folder / "notes" / "keep.txt").read_text() == "mine"


async def test_with_noaa_out_of_reach_the_saved_run_is_shown_and_says_so(home, noaa):
    folder = home / "weather" / "gfs" / RUN_BEFORE
    folder.mkdir(parents=True)
    grid = bytes([wxtiles.temperature_byte(10.0)]) * (WIDTH * HEIGHT)
    for hour in (9, 12):
        (folder / f"temperature-{hour:03d}.bin").write_bytes(
            wxmaps.header("temperature", RUN_BEFORE, hour, NOW - 5 * 3600) + grid)
    (folder / "temperature-015.bin").write_bytes(b"too short")             # broken: never used
    noaa.status = 503
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.status()["state"] == "stale")
        answer = maps.answer()
        assert answer["run"] == RUN_BEFORE and answer["offline"] is True
        # "Now" is hour 15 of the 00 UTC run; the nearest step on this PC is 12.
        assert answer["now"] == 15 and answer["layers"]["temperature"]["hour"] == 12
        assert answer["layers"]["temperature"]["saved"] == [9, 12]
        assert answer["fetched"] == NOW - 5 * 3600
        assert "showing the forecast saved on this PC, 14 h old" in maps.status()["detail"]
        assert png_facts(await maps.tile("temperature", RUN_BEFORE, 12, 1, 0, 0))["rows"][5][5] == grid[0]
    finally:
        await maps.stop()


# ------------------------------------------------------ the engine and routes

@pytest.fixture
async def engine_with(aiohttp_client, dist, noaa):
    async def start(source="live"):
        engine = Engine(token=TOKEN, source=source, seed=1, dist=dist)
        if source == "live":
            engine.wxmaps = WxMaps(engine.home, clock=lambda: NOW, base=noaa.base)
            engine.wxmaps.on_change = engine._wxmaps_changed
        client = await aiohttp_client(engine.build_app())
        client.engine = engine
        await client.get(f"/?token={TOKEN}")
        return client
    return start


async def test_temperature_and_rain_are_the_eighth_and_ninth_layers(engine_with, noaa):
    noaa.publish(RUN, 9)
    client = await engine_with()
    state = await (await client.get("/api/state")).json()
    assert list(state["layers"])[-6:-2] == ["temperature", "rain", "wind", "radar"] and state["layers"] == layers()
    assert state["settings"]["wxmap_opacity"] == 60
    entry = [source for source in state["sources"] if source["id"] == "gfs"][0]
    assert entry["kind"] == "weather" and entry["state"] == "off" and entry["link"] == wxmaps.LINK
    assert noaa.requests == []                                     # nothing while off
    answer = await client.post("/api/layers", json={"temperature": True, "rain": False})
    assert await answer.json() == layers(temperature=True)
    for _ in range(300):
        wx = await (await client.get("/api/wx")).json()
        if wx["layers"]["temperature"]["tiles"]:
            break
        await asyncio.sleep(0.03)
    tile = await client.get(wx["layers"]["temperature"]["tiles"].format(z=1, x=0, y=0))
    assert tile.status == 200 and tile.content_type == "image/png"
    assert tile.headers["Cache-Control"] == "private, max-age=86400"
    assert png_facts(await tile.read())["size"] == (256, 256)
    for wrong in (f"/wx/map/rain/{RUN}/9/1/0/0.png", f"/wx/map/temperature/{RUN}/9/6/0/0.png",
                  f"/wx/map/temperature/{RUN}/9/1/2/0.png", f"/wx/map/temperature/2026/9/1/0/0.png",
                  f"/wx/map/temperature/{RUN}/12/1/0/0.png", f"/wx/map/wind/{RUN}/9/1/0/0.png",
                  f"/wx/map/temperature/{RUN}/9/1/0/0.jpg"):
        assert (await client.get(wrong)).status == 404, wrong
    # The globe's own tiles (docs/ARCHITECTURE.md, "Globe"): ?globe=1, nothing else after the "?".
    flat = await tile.read()
    top = wx["layers"]["temperature"]["tiles"].format(z=1, x=0, y=0)
    ball = await client.get(f"{top}?globe=1")
    assert ball.status == 200 and ball.content_type == "image/png"
    assert ball.headers["Cache-Control"] == "private, max-age=86400"
    ball_rows, flat_rows = png_facts(await ball.read())["rows"], png_facts(flat)["rows"]
    assert len(set(ball_rows[0])) == 1 and ball_rows[200] == flat_rows[200]
    assert (await (await client.get(top)).read()) == flat             # the flat map's tile is still its own
    for wrong in ("?globe=0", "?globe=yes", "?globe=1&x=1", "?x=1", "?globe=1&globe=1"):
        assert (await client.get(f"{top}{wrong}")).status == 404, wrong
    await client.post("/api/layers", json={"temperature": False})
    assert (await client.get(f"/wx/map/temperature/{RUN}/9/1/0/0.png")).status == 404
    assert (await client.get(f"/wx/map/temperature/{RUN}/9/1/0/0.png?globe=1")).status == 404
    assert (await (await client.get("/api/wx")).json())["on"] is False


async def test_the_time_route_takes_steps_of_three_hours_only_while_a_map_is_on(engine_with, noaa):
    noaa.publish(RUN, 9)
    noaa.publish(RUN, 12)
    client = await engine_with()
    assert (await client.post("/api/wx/time", json={"ahead": 3})).status == 409
    await client.post("/api/layers", json={"rain": True})
    for wrong in ({"ahead": 4}, {"ahead": 51}, {"ahead": -3}, {"ahead": "3"}, {"ahead": True}, {},
                  {"ahead": 3, "also": 1}):
        assert (await client.post("/api/wx/time", json=wrong)).status == 400, wrong
    assert (await client.post("/api/wx/time", data="ahead=3")).status == 415
    answer = await client.post("/api/wx/time", json={"ahead": 3})
    assert answer.status == 200 and (await answer.json())["ahead"] == 3


async def test_rain_to_temperature_and_back_keeps_the_time_chosen_and_reads_no_index_twice(engine_with, noaa):
    noaa.publish(RUN, 9)
    noaa.publish(RUN, 15)
    client = await engine_with()

    async def shown(layer, hour):
        for _ in range(300):
            wx = await (await client.get("/api/wx")).json()
            if wx["layers"][layer]["hour"] == hour:
                return wx
            await asyncio.sleep(0.03)
        raise AssertionError(f"{layer} at hour {hour} never shown")

    await client.post("/api/layers", json={"temperature": False, "rain": True})
    await shown("rain", 9)
    await client.post("/api/wx/time", json={"ahead": 6})
    await shown("rain", 15)
    # The window's own order: the one switched off first. Neither way round goes through "both off".
    await client.post("/api/layers", json={"rain": False, "temperature": True})
    assert (await shown("temperature", 15))["ahead"] == 6
    await client.post("/api/layers", json={"temperature": False, "rain": True})
    assert (await shown("rain", 15))["ahead"] == 6
    names = [name for name, _ in noaa.asked()]
    assert names.count("gfs.t06z.pgrb2.0p25.f015.idx") == 1 and names.count("gfs.t06z.pgrb2.0p25.f009.idx") == 1


async def test_the_routes_need_the_cookie(engine_with):
    client = await engine_with()
    client.session.cookie_jar.clear()
    assert (await client.get("/api/wx")).status == 401
    assert (await client.post("/api/wx/time", json={"ahead": 3})).status == 401
    assert (await client.get(f"/wx/map/temperature/{RUN}/9/0/0/0.png")).status == 401


async def test_the_websocket_says_wxmaps_when_switched_and_to_a_window_that_connects(engine_with, noaa):
    noaa.publish(RUN, 9)
    client = await engine_with()
    ws = await open_ws(client)
    await client.post("/api/layers", json={"temperature": True})
    message = await next_message(ws, "wxmaps")
    assert message["on"] is True and set(message["layers"]) == {"temperature", "rain", "wind"}
    assert message["radar"]["on"] is False
    async with asyncio.timeout(10):
        while not message["layers"]["temperature"]["tiles"]:
            message = await next_message(ws, "wxmaps")
    later = await open_ws(client)
    first = await next_message(later, "wxmaps")
    assert first["layers"]["temperature"]["tiles"] == message["layers"]["temperature"]["tiles"]
    await ws.close()
    await later.close()


async def test_the_opacity_setting_is_a_whole_number_from_20_to_100(engine_with):
    client = await engine_with(source="none")
    assert (await (await client.put("/api/settings", json={"wxmap_opacity": 35})).json())["wxmap_opacity"] == 35
    for wrong in (10, 101, 50.5, True, "60"):
        assert (await client.put("/api/settings", json={"wxmap_opacity": wrong})).status == 400


async def test_fake_makes_up_every_step_and_none_drives_nothing(engine_with):
    client = await engine_with(source="fake")
    entry = [source for source in (await (await client.get("/api/state")).json())["sources"]
             if source["id"] == "fake-gfs"][0]
    assert entry["label"] == "Test weather maps" and entry["credit"] == ""
    await client.post("/api/layers", json={"rain": True})
    for _ in range(300):
        wx = await (await client.get("/api/wx")).json()
        if wx["layers"]["rain"]["tiles"]:
            break
        await asyncio.sleep(0.03)
    assert wx["credit"] == "" and wx["offline"] is False
    assert (await client.get(wx["layers"]["rain"]["tiles"].format(z=0, x=0, y=0))).status == 200
    assert not (client.engine.home / "weather").exists()               # nothing written
    none = await engine_with(source="none")
    state = await (await none.get("/api/state")).json()
    assert not [source for source in state["sources"] if source["id"].endswith("gfs")]
    await none.post("/api/layers", json={"temperature": True})
    await asyncio.sleep(0.2)
    assert (await (await none.get("/api/wx")).json())["layers"]["temperature"]["tiles"] is None


def test_the_made_up_fields_are_warm_at_the_equator_and_move_east():
    made = wxmaps.made_up_field("temperature", 0)
    assert wxtiles.temperature_of(made[360 * WIDTH]) > 20 > wxtiles.temperature_of(made[10 * WIDTH])
    assert wxmaps.made_up_field("rain", 0) != wxmaps.made_up_field("rain", 3)
    assert isinstance(make := MadeUpWxMaps(Path(".")), WxMaps) and make.keeps_files is False
    assert NoWxMaps(Path(".")).listed is False


async def test_switching_off_and_on_does_not_reset_the_pause_after_a_failure(home, noaa):
    noaa.status = 500
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.status()["state"] == "error")
        asked = len(noaa.requests)
        await maps.switch("temperature", False)
        assert maps.status()["state"] == "off"
        await maps.switch("temperature", True)
        assert maps.status()["state"] == "error" and "trying again in 1 min" in maps.status()["detail"]
        await asyncio.sleep(0.3)
        assert len(noaa.requests) == asked                     # still within the pause: nothing asked
    finally:
        await maps.stop()


# ----------------------------------------------------------------- the wind (round W2)

def test_the_wind_is_one_byte_range_from_u_to_the_line_after_v():
    text = ("1:0:d=2026120406:PRMSL:mean sea level:9 hour fcst:\n"
            "2:500:d=2026120406:UGRD:10 m above ground:9 hour fcst:\n"
            "3:1500:d=2026120406:VGRD:10 m above ground:9 hour fcst:\n"
            "4:2600:d=2026120406:GUST:surface:9 hour fcst:\n")
    assert find_field(parse_idx(text), "wind", RUN) == (500, 2599)
    # V not straight after U (another line between them, another level, another time): refused, never two ranges.
    for spoilt in (text.replace("3:1500:d=2026120406:VGRD", "3:1500:d=2026120406:RH"),
                   text.replace("VGRD:10 m above ground", "VGRD:80 m above ground"),
                   text.replace("VGRD:10 m above ground:9 hour fcst", "VGRD:10 m above ground:6 hour fcst")):
        with pytest.raises(wxmaps.SourceError, match="no VGRD field next to UGRD"):
            find_field(parse_idx(spoilt), "wind", RUN)
    # V the last line: the index is cut short, and no range without an end is asked.
    with pytest.raises(wxmaps.SourceError, match="cut short"):
        find_field(parse_idx(text.rsplit("4:", 1)[0]), "wind", RUN)
    # The temperature and rain fields are found as before beside it.
    assert wxmaps.wind_byte(0.0) == 128 and wxmaps.wind_byte(-70) == 1 and wxmaps.wind_byte(70) == 255
    assert wxmaps.wind_of(wxmaps.wind_byte(7.5)) == 7.5 and wxmaps.wind_of(0) is None


def test_the_wind_is_packed_at_half_a_degree_u_then_v():
    data = made_up_message("wind-u", RUN, 9, "marker") + made_up_message("wind-v", RUN, 9, "marker")
    packed = wxmaps.pack_wind(data)
    width, height = wxmaps.WIND_WIDTH, wxmaps.WIND_HEIGHT
    assert (width, height) == (720, 361) and len(packed) == 2 * width * height
    east, north = packed[:width * height], packed[width * height:]
    equator = 180 * width
    assert wxmaps.wind_of(east[equator + 100]) == 10.0 and wxmaps.wind_of(north[equator + 100]) == 2.0
    # 60 N: 10 x cos 60 = 5 m/s. Columns from 180 W: 0 degrees is column 360, where the made-up gust is.
    assert wxmaps.wind_of(east[60 * width + 5]) == 5.0
    assert wxmaps.wind_of(east[equator + 360]) == -20.0 and wxmaps.wind_of(east[equator + 359]) == 10.0
    # Only the two fields of the range, U first: anything else is refused.
    with pytest.raises(grib2.Grib2Error):
        wxmaps.pack_wind(made_up_message("wind-u", RUN, 9))
    with pytest.raises(grib2.Grib2Error):
        wxmaps.pack_wind(made_up_message("wind-v", RUN, 9) + made_up_message("wind-u", RUN, 9))
    with pytest.raises(grib2.Grib2Error):
        wxmaps.pack_wind(data + made_up_message("wind-v", RUN, 9))


async def test_the_wind_is_fetched_only_while_its_switch_is_on_in_one_range(home, noaa):
    idx = noaa.publish(RUN, 9, layers_wanted=("temperature", "rain", "wind"))
    lines = parse_idx(idx)
    maps = maps_for(home, noaa)
    await maps.switch("temperature", True)
    try:
        await until(lambda: maps.answer()["layers"]["temperature"]["tiles"])
        # Temperature alone: its own range only, no wind.
        assert [wanted for _, wanted in noaa.asked() if wanted] == [
            f"bytes={find_field(lines, 'temperature', RUN)[0]}-{find_field(lines, 'temperature', RUN)[1]}"]
        assert maps.answer()["layers"]["wind"] == {"on": False, "loading": False, "hour": None, "valid": None,
                                                   "tiles": None, "field": None, "saved": [], "problem": None,
                                                   "again": None}
        await maps.switch("wind", True)
        await until(lambda: maps.answer()["layers"]["wind"]["field"])
        first, last = find_field(lines, "wind", RUN)
        assert noaa.asked()[-1] == ("gfs.t06z.pgrb2.0p25.f009", f"bytes={first}-{last}")
        assert [name for name, _ in noaa.asked()].count("gfs.t06z.pgrb2.0p25.f009.idx") == 1   # the index once
        wind = maps.answer()["layers"]["wind"]
        assert wind["tiles"] is None and wind["field"] == f"/api/wx/field/wind/{RUN}/9" and wind["saved"] == [9]
        saved = home / "weather" / "gfs" / RUN / "wind-009.bin"
        assert saved.stat().st_size == HEADER_SIZE + 2 * 720 * 361
        made = await maps.field("wind", RUN, 9)
        assert made == saved.read_bytes()[:16] + made[16:] and len(made) == saved.stat().st_size
        head = read_header(made)
        assert head["layer"] == "wind" and head["hour"] == 9 and head["valid"] == run_time(RUN) + 9 * 3600
        assert struct.unpack("<HH", made[24:28]) == (720, 361)
        assert await maps.field("wind", RUN, 12) is None                           # not on this PC
        assert await maps.field("temperature", RUN, 9) is None                     # only the wind is numbers
        assert await maps.tile("wind", RUN, 9, 0, 0, 0) is None                    # and the wind has no tiles
        # Wind off: no more field, and nothing more asked.
        await maps.switch("wind", False)
        asked = len(noaa.requests)
        assert await maps.field("wind", RUN, 9) is None
        await asyncio.sleep(0.2)
        assert len(noaa.requests) == asked
        assert maps.status()["count"] == 2                                         # temperature and wind of the run
    finally:
        await maps.stop()


async def test_nothing_is_asked_for_the_wind_while_every_switch_is_off(home, noaa):
    noaa.publish(RUN, 9, layers_wanted=("temperature", "rain", "wind"))
    maps = maps_for(home, noaa)
    await maps.switch("wind", True)
    await until(lambda: maps.answer()["layers"]["wind"]["field"])
    await maps.switch("wind", False)
    assert maps.answer()["on"] is False and maps.status()["state"] == "off"
    asked = len(noaa.requests)
    await asyncio.sleep(0.3)
    assert len(noaa.requests) == asked
    # A start later finds the wind on this PC and asks for nothing more for that step.
    again = maps_for(home, noaa)
    await again.switch("wind", True)
    try:
        await until(lambda: again.answer()["layers"]["wind"]["field"])
        assert not [wanted for _, wanted in noaa.requests[asked:] if wanted]
    finally:
        await again.stop()


async def test_the_wind_route_serves_the_numbers_while_wind_is_on(engine_with, noaa):
    noaa.publish(RUN, 9, layers_wanted=("temperature", "rain", "wind"))
    client = await engine_with()
    assert (await client.get(f"/api/wx/field/wind/{RUN}/9")).status == 404             # off
    await client.post("/api/layers", json={"wind": True})
    for _ in range(300):
        wx = await (await client.get("/api/wx")).json()
        if wx["layers"]["wind"]["field"]:
            break
        await asyncio.sleep(0.03)
    assert wx["on"] is True and wx["layers"]["temperature"]["on"] is False
    answer = await client.get(wx["layers"]["wind"]["field"])
    assert answer.status == 200 and answer.content_type == "application/octet-stream"
    assert answer.headers["Cache-Control"] == "private, max-age=86400"
    body = await answer.read()
    assert body[:8] == b"MAATSWX1" and len(body) == HEADER_SIZE + 2 * 720 * 361
    for wrong in (f"/api/wx/field/temperature/{RUN}/9", f"/api/wx/field/wind/{RUN}/12",
                  f"/api/wx/field/wind/2026/9", f"/api/wx/field/wind/{RUN}/9?x=1", f"/api/wx/field/wind/{RUN}/x"):
        assert (await client.get(wrong)).status == 404, wrong
    # The time route works for the wind alone, and the wind sits beside a colour map.
    assert (await client.post("/api/wx/time", json={"ahead": 3})).status == 200
    assert await (await client.post("/api/layers", json={"rain": True})).json() == layers(wind=True, rain=True)
    client.session.cookie_jar.clear()
    assert (await client.get(f"/api/wx/field/wind/{RUN}/9")).status == 401


async def test_fake_makes_up_a_smooth_wind_and_none_has_none(engine_with):
    client = await engine_with(source="fake")
    await client.post("/api/layers", json={"wind": True})
    for _ in range(300):
        wx = await (await client.get("/api/wx")).json()
        if wx["layers"]["wind"]["field"]:
            break
        await asyncio.sleep(0.03)
    body = await (await client.get(wx["layers"]["wind"]["field"])).read()
    width, height = wxmaps.WIND_WIDTH, wxmaps.WIND_HEIGHT
    east = body[HEADER_SIZE:HEADER_SIZE + width * height]
    north = body[HEADER_SIZE + width * height:]
    assert len(north) == width * height
    # Easterlies at the equator, westerlies at 50 N, and no jump of more than 1 m/s between neighbours.
    assert sum(wxmaps.wind_of(b) for b in east[180 * width:181 * width]) < 0
    assert sum(wxmaps.wind_of(b) for b in east[80 * width:81 * width]) > 0
    for row in (40, 180, 300):
        line = east[row * width:(row + 1) * width]
        assert max(abs(a - b) for a, b in zip(line, line[1:] + line[:1])) <= 2
    assert not (client.engine.home / "weather").exists()
    none = await engine_with(source="none")
    await none.post("/api/layers", json={"wind": True})
    await asyncio.sleep(0.2)
    assert (await (await none.get("/api/wx")).json())["layers"]["wind"]["field"] is None
