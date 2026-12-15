"""The aurora and the radio fade, engine side (docs/ARCHITECTURE.md, "From satellites", "Aurora and radio fade").

NOAA SWPC is played by a test double of the network door that answers the
small made-up files in fixtures/fromspace. Nothing leaves this PC.
"""

import asyncio
import calendar
import io
import json
import re
import time
from pathlib import Path

import pytest
from PIL import Image

from engine.cameras.base import Busy, SourceError
from engine.fromspace.gridtiles import EMPTY_PNG, Palette, tile_png
from engine.fromspace.net import Answer
from engine.fromspace.spaceweather import (AURORA_PALETTE, Aurora, AURORA_STOPS, DRAP, FADE, KP, OVATION, RADIO_PALETTE,
                                           RADIO_STOPS, RADIO_UNREAD, SCALES, read_drap, read_kp, read_ovation,
                                           read_scales)
from engine.fromspace.feed import Trouble
from engine.fromspace.store import KEEP, NO_STORE, SpaceFeeds

FIXTURES = Path(__file__).parent / "fixtures" / "fromspace"
LOGIC = Path(__file__).parents[2] / "window" / "src" / "fromspacelogic.ts"


def epoch(text: str) -> int:
    return calendar.timegm(time.strptime(text, "%Y-%m-%dT%H:%M:%SZ"))


NOW = epoch("2026-12-10T12:00:00Z")


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


class Clock:
    def __init__(self, now=NOW):
        self.now = float(now)

    def __call__(self):
        return self.now


class Swpc:
    """The network door for the aurora's files: the fixtures, with an ETag each; If-None-Match gives a 304."""

    def __init__(self):
        self.files = {OVATION: fixture("ovation_small.json"), SCALES: fixture("noaa_scales.json"),
                      KP: fixture("kp_1m.json"), DRAP: fixture("drap_small.txt")}
        self.tags = {url: f'"tag-{n}"' for n, url in enumerate(self.files)}
        self.asked: list[tuple] = []           # (url, etag, modified)
        self.errors: dict[str, Exception] = {}

    async def get_text(self, url, etag=None, modified=None, most=0, accept="*/*"):
        self.asked.append((url, etag, modified))
        if url in self.errors:
            raise self.errors[url]
        if etag is not None and etag == self.tags[url]:
            return Answer(False, etag=etag, modified=modified, status=304)
        return Answer(True, self.files[url], self.tags[url], "Thu, 10 Dec 2026 11:52:00 GMT")

    def urls(self):
        return [url for url, *_ in self.asked]

    async def get_tile(self, url):
        raise AssertionError("no tile is asked for the aurora")

    async def close(self):
        return None


def indexes(png: bytes) -> Image.Image:
    with Image.open(io.BytesIO(png)) as opened:
        assert opened.mode == "P"
        return opened.copy()


def pixel_of(z: int, x: int, y: int, lon: float, lat: float) -> tuple[int, int]:
    import math
    span = 256 << z
    px = (lon + 180.0) / 360.0 * span - x * 256
    n = math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    py = (1 - n / math.pi) / 2 * span - y * 256
    return int(px), int(py)


# ----------------------------------------------------------------- A9 the aurora's grid

def test_the_aurora_grid_wraps_its_longitudes_and_puts_each_value_in_its_cell():
    observed, forecast, grid = read_ovation(fixture("ovation_small.json"))
    assert observed == epoch("2026-12-10T11:50:00Z") and forecast == epoch("2026-12-10T12:35:00Z")
    assert (grid.width, grid.height, grid.west, grid.north) == (360, 181, -180.0, 90.0) and grid.wraps
    assert grid.value_at(0, 70) == 50 and grid.value_at(-180, 65) == 30 and grid.value_at(-1, 66) == 20
    assert grid.value_at(-110, 64) == 90 and grid.value_at(10, -70) == 40
    assert grid.value_at(30, 60) == 100                       # clamped to 100 %
    assert sum(1 for value in grid.values if value) == 6      # bad points left out
    with pytest.raises(SourceError):
        read_ovation(b"[]")
    with pytest.raises(SourceError):
        read_ovation(b"not json")


def test_aurora_tiles_are_see_through_below_ten_percent_and_coloured_above():
    _, _, grid = read_ovation(fixture("ovation_small.json"))
    # 90 % near 110 W 64 N: z2 tile x 0..3 (90 degrees each), y 0 (85..66.5 N) and y 1 (66.5..0 N).
    z, x, y = 2, 0, 1
    png = tile_png(grid, z, x, y, AURORA_PALETTE, FADE)
    assert png != EMPTY_PNG
    picture = indexes(png)
    assert picture.getpixel(pixel_of(z, x, y, -110, 64)) > 0
    assert picture.getpixel(pixel_of(z, x, y, -150, 30)) == 0
    # A grid all under 10 % is the shared see-through tile.
    _, _, quiet = read_ovation(b'{"coordinates": [[0, 70, 9], [1, 70, 5]]}')
    assert tile_png(quiet, 0, 0, 0, AURORA_PALETTE, FADE) is EMPTY_PNG
    assert AURORA_PALETTE.byte(9.9) == 0 and AURORA_PALETTE.byte(10) == 1 and AURORA_PALETTE.byte(90) == 255


@pytest.mark.parametrize("name, stops", [("AURORA_STEPS", AURORA_STOPS), ("RADIO_STEPS", RADIO_STOPS)])
def test_the_palettes_are_the_same_numbers_as_the_window_legend(name, stops):
    text = LOGIC.read_text(encoding="utf-8")
    block = re.search(rf"export const {name}[^=]*= \[(.*?)\];", text, re.S).group(1)
    steps = [(int(value), colour, float(alpha)) for value, colour, alpha in re.findall(
        r'\{ value: (\d+), colour: "(#[0-9a-f]{6})", alpha: ([0-9.]+) \}', block)]
    assert steps == [(value, colour, alpha) for value, colour, alpha in stops]
    palette = Palette(stops)
    assert palette.table[255][3] == round(stops[-1][2] * 255)


# ----------------------------------------------------------------- A10 scales and Kp

def test_the_scales_of_now_are_read_whatever_shape_their_numbers_take():
    assert read_scales(fixture("noaa_scales.json")) == {
        "R": {"scale": 0, "text": "none"}, "S": {"scale": 0, "text": ""}, "G": {"scale": 2, "text": "moderate"}}
    assert read_scales(fixture("noaa_scales_strings.json")) == {
        "R": {"scale": 1, "text": "minor"}, "S": {"scale": 0, "text": "odd"}, "G": {"scale": 0, "text": "none"}}
    with pytest.raises(SourceError):
        read_scales(b'{"1": {}}')


def test_kp_is_the_newest_good_value_in_either_shape():
    assert read_kp(fixture("kp_1m.json")) == (4.0, epoch("2026-12-10T11:59:00Z"))
    assert read_kp(fixture("kp_1m_lists.json")) == (5.67, epoch("2026-12-10T11:59:00Z"))
    assert read_kp(b"[]") == (None, None)
    assert read_kp(b'{"kp": 3}') == (None, None)


# ----------------------------------------------------------------- A11 the radio fade

def test_the_radio_map_is_read_with_its_steps_worked_out_from_the_file():
    grid, valid_at, skipped, top = read_drap(fixture("drap_small.txt").decode())
    assert valid_at == epoch("2026-12-10T11:50:00Z") and skipped == 2 and top == 30.0
    assert (grid.lon_step, grid.lat_step, grid.west, grid.north) == (4.0, 2.0, -20.0, 20.0)
    assert (grid.width, grid.height) == (11, 21) and not grid.wraps
    assert grid.value_at(0, 0) == 30.0 and grid.value_at(8, 6) == 6.0 and grid.value_at(-20, -20) == 0.0
    png = tile_png(grid, 0, 0, 0, RADIO_PALETTE, FADE)
    picture = indexes(png)
    assert picture.getpixel((128, 128)) == RADIO_PALETTE.byte(30.0) == 255
    assert picture.getpixel((128, 60)) == 0 and picture.getpixel((30, 128)) == 0
    with pytest.raises(Trouble) as raised:
        read_drap("# nothing here\n   1 2 3\n")
    assert str(raised.value) == RADIO_UNREAD
    lines = fixture("drap_small.txt").decode().splitlines()
    with pytest.raises(Trouble):
        read_drap("\n".join(lines[:12]))                   # fewer than 10 rows


async def test_the_radio_map_is_asked_only_while_the_aurora_and_its_option_are_both_on():
    clock = Clock()
    net = Swpc()
    space = SpaceFeeds(net, clock)
    space.want_radio(False)
    await space.switch("aurora", True)
    async with asyncio.timeout(5):
        while not space.aurora.fetched:
            await asyncio.sleep(0.01)
    assert DRAP not in net.urls() and space.radio.task is None
    assert space.answer()["aurora"]["radio"] == {"on": False}
    await space.set_radio(True)
    async with asyncio.timeout(5):
        while not space.radio.fetched:
            await asyncio.sleep(0.01)
    radio = space.answer()["aurora"]["radio"]
    assert radio["on"] and radio["time"] == epoch("2026-12-10T11:50:00Z") and radio["top_mhz"] == 30.0
    assert re.fullmatch(r"/space/radio/202612101150-[0-9a-f]{8}/\{z\}/\{x\}/\{y\}\.png", radio["tiles"])
    stamp = space.radio.tiles.stamp
    png, cache = await space.tile("radio", stamp, 0, 0, 0)
    assert cache == KEEP and png.startswith(b"\x89PNG")
    await space.set_radio(False)
    assert space.radio.task is None and not space.radio.on
    asked = net.urls().count(DRAP)
    assert await space.tile("radio", stamp, 0, 0, 0) == (EMPTY_PNG, NO_STORE)
    # The aurora off takes the radio fade with it; back on with the option on, both come back.
    await space.set_radio(True)
    await space.switch("aurora", False)
    assert not space.radio.on and space.radio.task is None
    clock.now += 7200
    for _ in range(10):
        await asyncio.sleep(0)
    assert net.urls().count(DRAP) == asked
    await space.switch("aurora", True)
    assert space.radio.on
    await space.close()


async def test_an_unreadable_radio_map_is_trouble_words_on_the_aurora_entry():
    clock = Clock()
    net = Swpc()
    net.files[DRAP] = b"# nothing\n"
    space = SpaceFeeds(net, clock)
    space.aurora.on = True
    await space.aurora.run_round()
    space.radio.on = True
    await space.radio.run_round()
    assert space.radio.trouble == RADIO_UNREAD and space.radio.failures == 1
    entry = space.status()[0]
    assert entry["id"] == "noaa-swpc" and entry["state"] == "live" and entry["detail"] == RADIO_UNREAD
    assert space.answer()["aurora"]["radio"]["trouble"] == RADIO_UNREAD


# ----------------------------------------------------------------- A12 asked again only when changed

async def test_a_304_keeps_what_is_known_and_does_not_move_the_rev():
    clock = Clock()
    net = Swpc()
    space = SpaceFeeds(net, clock)
    aurora = space.aurora
    aurora.on = True
    await aurora.run_round()
    assert aurora.kp == 4.0 and aurora.scales["G"] == {"scale": 2, "text": "moderate"}
    stamp, rev = aurora.tiles.stamp, aurora.rev
    assert re.fullmatch(r"202612101235-[0-9a-f]{8}", stamp)
    first = len(net.asked)
    clock.now += 600
    await aurora.run_round()
    again = net.asked[first:]
    assert [url for url, *_ in again] == [OVATION, SCALES, KP]
    assert all(etag == net.tags[url] and modified == "Thu, 10 Dec 2026 11:52:00 GMT" for url, etag, modified in again)
    assert aurora.tiles.stamp == stamp and aurora.rev == rev and aurora.kp == 4.0 and aurora.fetched == clock.now
    # A failure of the scales or Kp keeps the last known; the forecast failing is the feed's trouble.
    net.errors = {SCALES: SourceError("down"), KP: Busy(60)}
    with pytest.raises(Busy):
        await aurora.fetch()
    net.errors = {SCALES: SourceError("down")}
    await aurora.run_round()
    assert aurora.failures == 0 and aurora.scales["G"]["scale"] == 2
    net.errors = {OVATION: SourceError("down")}
    await aurora.run_round()
    assert aurora.failures == 1 and aurora.trouble == "The service did not answer."
    # A new forecast: a new stamp, the old one still answers until the next.
    net.errors = {}
    changed = json.loads(net.files[OVATION])
    changed["coordinates"][0] = [0, 70, 55]
    net.files[OVATION] = json.dumps(changed).encode()
    net.tags[OVATION] = '"tag-new"'
    await aurora.run_round()
    assert aurora.tiles.stamp != stamp and aurora.rev > rev
    assert await aurora.tiles.tile(stamp, 0, 0, 0) is not None


async def test_the_aurora_answer_carries_the_forecast_the_scales_and_kp():
    clock = Clock()
    space = SpaceFeeds(Swpc(), clock)
    space.aurora.on = True
    await space.aurora.run_round()
    answer = space.answer()["aurora"]
    assert answer["on"] and not answer["loading"] and answer["maxzoom"] == 4
    assert answer["observed"] == epoch("2026-12-10T11:50:00Z") and answer["forecast"] == epoch("2026-12-10T12:35:00Z")
    assert answer["kp"] == 4.0 and answer["kp_time"] == epoch("2026-12-10T11:59:00Z")
    assert answer["scales"]["G"]["scale"] == 2 and answer["radio"] == {"on": False}
    assert answer["tiles"] == f"/space/aurora/{space.aurora.tiles.stamp}/{{z}}/{{x}}/{{y}}.png"
    for wrong in ((5, 0, 0), (2, 4, 0), (0, 0, -1)):
        assert await space.tile("aurora", space.aurora.tiles.stamp, *wrong) is None
    assert await space.tile("aurora", "202612101235-zzzzzzzz", 0, 0, 0) is None
    assert await space.tile("aurora", "202612101235-0000000f", 0, 0, 0) is None


# ----------------------------------------------------------------- review fixes (SAT1)

async def test_a_body_that_cannot_be_read_is_asked_for_whole_again_never_confirmed_by_a_304():
    net = Swpc()
    good = net.files[OVATION]
    net.files[OVATION] = b"not the forecast"
    aurora = Aurora(net, Clock())
    aurora.on = True
    await aurora.run_round()
    assert aurora.failures == 1 and aurora.trouble and aurora.tiles.stamp is None
    asked = len(net.asked)
    await aurora.run_round()
    assert net.asked[asked] == (OVATION, None, None), "a bad copy was confirmed with a 304"
    assert aurora.failures == 2 and aurora.state()[0] == "error"
    net.files[OVATION] = good
    await aurora.run_round()
    assert aurora.failures == 0 and aurora.tiles.stamp is not None and aurora.state() == ("live", "")
    asked = len(net.asked)
    await aurora.run_round()
    assert net.asked[asked] == (OVATION, net.tags[OVATION], "Thu, 10 Dec 2026 11:52:00 GMT")
