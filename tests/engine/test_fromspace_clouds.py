"""The live clouds, engine side (docs/ARCHITECTURE.md, "From satellites", "Live clouds").

GIBS is played by stand-ins: a test double of the network door that answers
made-up domains and made-up grey pictures, and for SpaceNet itself a small
server on 127.0.0.1. Nothing leaves this PC, and nothing is written to disk.
"""

import asyncio
import calendar
import io
import time
from pathlib import Path

import pytest
from aiohttp import web
from PIL import Image

from engine.cameras.base import Busy, SourceError
from engine.fromspace.clouds import (BY_ID, GONE_FOR, GREY_TOP, NONE, SATELLITES, STEPS_BACK, Clouds, band_of,
                                     column_lon, column_runs, make_stamp, polar_share, remap, row_lat, stitch,
                                     tile_ok)
from engine.fromspace.fake import _DOMAINS, _TILE, LAYER_TO_ID, made_up_tile
from engine.fromspace.feed import FIRST_RETRY, MAX_RETRY, Feed, Trouble, retry_after_failures
from engine.fromspace.gridtiles import EMPTY_PNG
from engine.fromspace.net import (BUSY_WORDS, NO_ANSWER, PNG_MAGIC, REFUSED_PAUSE, REQUESTS_KEPT, Answer, SpaceBusy,
                                  SpaceNet, TileAnswer, TooBig, classify_tile)
from engine.fromspace.store import KEEP, NO_STORE, SHORT, SpaceFeeds
from engine.fromspace.times import iso_for_gibs, newest, newest_times, parse_domains, stamp12

FIXTURES = Path(__file__).parent / "fixtures" / "fromspace"


def epoch(text: str) -> int:
    return calendar.timegm(time.strptime(text, "%Y-%m-%dT%H:%M:%SZ"))


NOW = epoch("2026-12-10T12:00:00Z")          # a made-up moment


class Clock:
    def __init__(self, now=NOW):
        self.now = float(now)

    def __call__(self):
        return self.now


class StubNet:
    """The network door for the feeds: made-up domains per satellite, made-up pictures, every request counted."""

    def __init__(self, clock):
        self.clock = clock
        self.requests: list[str] = []
        self.newest = {satellite.id: NOW - 1800 for satellite in SATELLITES}     # None: no picture lately
        self.kind = {}                    # satellite -> "ok" (default), "none", "notyet", "busy"
        self.text_error: Exception | None = None
        self.text_errors: dict[str, Exception] = {}  # satellite -> raised for its domains only
        self.not_made: set[tuple[str, int]] = set()  # (satellite, time): its tiles answer 404 ("notyet") for now
        self.answer_for = None                       # satellite -> a TileAnswer of its own (None: as usual)
        self.delay = 0.0
        self.listing = b"<ListBucketResult></ListBucketResult>"   # the hourly strip's bucket: no files

    async def get_text(self, url, etag=None, modified=None, most=0, accept="*/*"):
        self.requests.append(url)
        if self.text_error is not None:
            raise self.text_error
        if "?list-type=2&prefix=GMGSI_LW/" in url:
            return Answer(True, self.listing)
        satellite = LAYER_TO_ID[_DOMAINS.search(url).group(1)]
        if satellite in self.text_errors:
            raise self.text_errors[satellite]
        when = self.newest[satellite]
        if when is None:
            return Answer(True, (FIXTURES / "domains_empty.xml").read_bytes())
        body = f"<Domains><Domain>{iso_for_gibs(when - 3000)}/{iso_for_gibs(when)}/PT10M</Domain></Domains>"
        return Answer(True, body.encode())

    async def get_tile(self, url):
        self.requests.append(url)
        if self.delay:
            await asyncio.sleep(self.delay)
        found = _TILE.search(url)
        satellite = LAYER_TO_ID[found.group(1)]
        if (satellite, time_of(url)) in self.not_made:
            return TileAnswer("notyet")
        if self.answer_for is not None and self.answer_for(satellite) is not None:
            return self.answer_for(satellite)
        kind = self.kind.get(satellite, "ok")
        if kind == "busy":
            raise SpaceBusy()
        if kind != "ok":
            return TileAnswer(kind)
        return TileAnswer("ok", made_up_tile(satellite, int(found.group(2)), int(found.group(4)), int(found.group(3))))

    async def get_file(self, url, most=0):
        self.requests.append(url)
        raise SourceError("no files here")

    def tiles(self):
        return [url for url in self.requests if url.endswith(".png")]

    def domains(self):
        return [url for url in self.requests if "/all/" in url]

    async def close(self):
        return None


def satellite_of(url: str) -> str:
    return LAYER_TO_ID[_TILE.search(url).group(1)]


def time_of(url: str) -> int:
    return epoch(url.split("/default/")[1].split("/")[0])


def alpha_of(png: bytes) -> Image.Image:
    with Image.open(io.BytesIO(png)) as opened:
        return opened.convert("RGBA").getchannel("A")


async def clouds_on(net=None, clock=None):
    """Clouds with its switch on but no loop running: the tests make the rounds themselves."""
    clock = clock or Clock()
    feed = Clouds(net or StubNet(clock), clock)
    feed.on = True
    await feed.run_round()
    return feed


# ----------------------------------------------------------------- A1 times

def test_the_domains_give_the_ranges_and_the_newest_time_not_after_now():
    text = (FIXTURES / "domains_goes_east.xml").read_text(encoding="utf-8")
    ranges = parse_domains(text)
    assert ranges == [(epoch("2026-12-10T09:00:00Z"), epoch("2026-12-10T10:20:00Z"), 600),
                      (epoch("2026-12-10T10:50:00Z"), epoch("2026-12-10T11:30:00Z"), 600),
                      (epoch("2026-12-10T11:40:00Z"), epoch("2026-12-10T11:40:00Z"), 0)]
    assert newest(ranges, NOW) == epoch("2026-12-10T11:40:00Z")
    assert newest(ranges, epoch("2026-12-10T11:35:00Z")) == epoch("2026-12-10T11:30:00Z")
    # In a gap the newest time before it counts: a gap is never filled in.
    assert newest(ranges, epoch("2026-12-10T10:35:00Z")) == epoch("2026-12-10T10:20:00Z")
    assert newest(ranges, epoch("2026-12-10T10:14:00Z")) == epoch("2026-12-10T10:10:00Z")
    assert newest(ranges, epoch("2026-12-10T08:00:00Z")) is None
    assert parse_domains((FIXTURES / "domains_empty.xml").read_text(encoding="utf-8")) == []
    assert newest([], NOW) is None
    assert parse_domains("2026-12-10T09:00:00Z/2026-12-10T08:00:00Z/PT10M") == []       # end before start
    assert parse_domains("2026-12-01T00:00:00Z/2026-12-03T00:00:00Z/P1D") == [
        (epoch("2026-12-01T00:00:00Z"), epoch("2026-12-03T00:00:00Z"), 86400)]


# ----------------------------------------------------------------- A2 stamp and rev

async def test_the_stamp_names_the_three_times_and_moves_with_them_only():
    assert make_stamp({"goes-west": NOW, "goes-east": None, "himawari": NOW - 600}) == \
        f"{stamp12(NOW)}-000000000000-{stamp12(NOW - 600)}-000000000000"
    assert make_stamp({}, "202612101000") == "000000000000-000000000000-000000000000-202612101000"
    clock = Clock()
    net = StubNet(clock)
    feed = await clouds_on(net, clock)
    # The fourth part, the hourly strip: no files in the bucket here, so zeros.
    assert feed.stamp == "202612101130-202612101130-202612101130-000000000000" and feed.rev == 1
    assert len(net.domains()) == 3
    clock.now += 600
    await feed.run_round()
    assert feed.stamp == "202612101130-202612101130-202612101130-000000000000" and feed.rev == 1   # the same times
    net.newest["himawari"] = NOW - 1200
    await feed.run_round()
    assert feed.stamp == "202612101130-202612101130-202612101140-000000000000" and feed.rev == 2
    assert feed.previous == "202612101130-202612101130-202612101130-000000000000"
    # A satellite with nothing in the last 3 hours is missing; its part of the stamp is zeros.
    net.newest["goes-west"] = None
    await feed.run_round()
    assert feed.stamp.startswith("000000000000-") and feed.rev == 3
    answer = feed.answer()
    assert answer["missing"] == ["goes-west", "gmgsi"]
    assert [part["id"] for part in answer["parts"]] == ["goes-east", "himawari"]
    assert all(part["hourly"] is False and part["older"] is None for part in answer["parts"])
    assert answer["tiles"] == f"/space/clouds/{feed.stamp}/{{z}}/{{x}}/{{y}}.png" and answer["maxzoom"] == 5
    assert answer["gap"] is None


async def test_one_satellite_that_fails_keeps_its_last_time_and_all_failing_is_trouble():
    clock = Clock()
    net = StubNet(clock)
    feed = await clouds_on(net, clock)
    stamp = feed.stamp
    net.text_errors["goes-east"] = SourceError("down")
    net.newest["himawari"] = NOW - 1200
    await feed.run_round()
    assert feed.failures == 0 and feed.times["goes-east"] == epoch("2026-12-10T11:30:00Z") and feed.stamp != stamp
    net.text_errors = {}
    net.text_error = SourceError("down")
    await feed.run_round()
    assert feed.failures == 1 and feed.trouble == NO_ANSWER and feed.state()[0] == "stale"
    assert feed.state()[1] == "The service did not answer. Trying again in 1 min."


# ----------------------------------------------------------------- A3 bands

def test_the_bands_meet_at_their_edges():
    assert band_of(-178.25) == "goes-west" and band_of(-178.26) == "himawari" and band_of(-179) == "himawari"
    assert band_of(-106.21) == "goes-west" and band_of(-106.2) == "goes-east"
    assert band_of(-5.01) == "goes-east" and band_of(-5.0) == "gmgsi" and band_of(70.49) == "gmgsi"
    assert band_of(-360 + 20) == "gmgsi" and band_of(0) == "gmgsi"
    assert band_of(70.5) == "himawari" and band_of(180) == "himawari" and band_of(179.9) == "himawari"
    assert band_of(-75.2) == "goes-east" and band_of(-137.2) == "goes-west" and band_of(140.7) == "himawari"


def test_every_pixel_column_is_drawn_by_exactly_one_band():
    for z in range(0, 6):
        for x in range(1 << z):
            owners = [None] * 256
            for owner, first, last in column_runs(z, x):
                for px in range(first, last):
                    assert owners[px] is None, (z, x, px)          # never twice
                    owners[px] = owner
            for px, owner in enumerate(owners):
                lon = column_lon(z, x, px)
                assert owner is not None, (z, x, px, lon)          # never none
                assert (owner == "gmgsi") == (-5.0 <= lon < 70.5), (z, x, px, lon)
                assert owner == band_of(lon)
    assert not tile_ok(6, 0, 0) and not tile_ok(2, 4, 0) and tile_ok(5, 31, 31)


async def test_a_part_with_no_picture_is_see_through_with_no_trouble():
    clock = Clock()
    net = StubNet(clock)
    net.kind["himawari"] = "none"
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    png, cache = await space.tile("clouds", space.clouds.stamp, 0, 0, 0)
    assert cache == KEEP
    alpha = alpha_of(png)
    y = 128                                                   # the equator
    for px in range(256):
        lon = column_lon(0, 0, px)
        owner = band_of(lon)
        if owner in ("gmgsi", "himawari"):                    # (no hourly files here either)
            assert alpha.getpixel((px, y)) == 0, lon
    assert alpha.getpixel((60, y)) > 0                         # GOES-West over the Pacific
    assert space.clouds.failures == 0 and space.clouds.trouble == ""
    assert space.clouds.upstream.get(("himawari", stamp12(NOW - 1800), 0, 0, 0)) == NONE


# ----------------------------------------------------------------- A4 polar fade

def test_the_clouds_fade_out_between_70_and_75_degrees():
    assert polar_share(69.9) == 1.0 and polar_share(-72.5) == pytest.approx(0.5) and polar_share(75) == 0.0
    part = remap(made_up_tile("goes-east", 3, 2, 1))
    alpha = alpha_of(stitch([(part, 0, 256)], 3, 1))
    rows = {py: row_lat(3, 1, py) for py in range(256)}
    full = [py for py, lat in rows.items() if lat <= 69.9]
    half = min(rows, key=lambda py: abs(rows[py] - 72.5))
    gone = [py for py, lat in rows.items() if lat >= 75.0]
    assert full and gone
    assert all(alpha.getpixel((128, py)) == 107 for py in full)
    assert abs(alpha.getpixel((128, half)) - 107 / 2) <= 3
    assert all(alpha.getpixel((128, py)) == 0 for py in gone)


# ----------------------------------------------------------------- A5 re-map

def test_the_grey_picture_becomes_white_cloud_and_colours_are_not_kept():
    picture = Image.new("RGBA", (256, 256), (0, 0, 0, 255))
    for px in range(256):
        for py in range(200):
            picture.putpixel((px, py), (px, px, px, 255))
    for px in range(128):
        for py in range(200, 256):
            picture.putpixel((px, py), (220, 40, 60, 255))     # a colour-enhanced block
    for px in range(128, 256):
        for py in range(200, 256):
            picture.putpixel((px, py), (255, 255, 255, 0))     # outside the satellite's disk
    made = io.BytesIO()
    picture.save(made, "PNG")
    raw = remap(made.getvalue())
    assert len(raw) == 256 * 256 * 4
    out = Image.frombytes("RGBA", (256, 256), raw)
    alpha = out.getchannel("A")
    for level in (0, 60, 119, 120):
        assert alpha.getpixel((level, 10)) == 0, level
    for level in (195, 220, 255):
        assert alpha.getpixel((level, 10)) == GREY_TOP == 200, level
    assert abs(alpha.getpixel((160, 10)) - 107) <= 1
    assert alpha.getpixel((10, 230)) == 215 and alpha.getpixel((200, 230)) == 0
    drawn = {raw[at:at + 3] for at in range(0, len(raw), 4) if raw[at + 3]}
    assert drawn == {bytes((245, 247, 250))}
    assert out.getpixel((200, 230))[:3] == (0, 0, 0)               # outside the disk: black (stitch's mark)
    # The fake source's flat greys.
    for satellite, want in (("goes-west", 53), ("goes-east", 107), ("himawari", 160)):
        sub = BY_ID[satellite].sub_lon
        x = int((sub + 180) / 360 * 4)
        greys = Image.frombytes("RGBA", (256, 256), remap(made_up_tile(satellite, 2, x, 1))).getchannel("A")
        px = int(((sub + 180) / 360 * 1024) - x * 256)
        assert abs(greys.getpixel((px, 128)) - want) <= 1, satellite
    # The time it takes, once Pillow is in.
    png = made.getvalue()
    remap(png)
    took = []
    for _ in range(5):
        started = time.perf_counter()
        remap(png)
        took.append((time.perf_counter() - started) * 1000)
    print(f"re-map of one tile: {min(took):.1f} ms at best, {max(took):.1f} ms at worst")
    assert min(took) < 60


# ----------------------------------------------------------------- A6 caching

async def test_a_tile_is_made_once_and_a_new_stamp_asks_only_the_satellite_that_moved():
    clock = Clock()
    net = StubNet(clock)
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    first = space.clouds.stamp
    png, cache = await space.tile("clouds", first, 0, 0, 0)
    assert png.startswith(PNG_MAGIC) and cache == KEEP
    assert sorted(map(satellite_of, net.tiles())) == ["goes-east", "goes-west", "himawari"]
    asked = len(net.tiles())
    assert await space.tile("clouds", first, 0, 0, 0) == (png, KEEP)
    assert len(net.tiles()) == asked
    net.newest["himawari"] = NOW - 1200
    await space.clouds.run_round()
    second = space.clouds.stamp
    assert second != first
    await space.tile("clouds", second, 0, 0, 0)
    assert [satellite_of(url) for url in net.tiles()[asked:]] == ["himawari"]
    # The previous stamp still answers (a window that has not heard of the new one yet); older ones do not.
    assert (await space.tile("clouds", first, 0, 0, 0))[0] == png
    net.newest["goes-west"] = NOW - 1200
    await space.clouds.run_round()
    assert await space.tile("clouds", first, 0, 0, 0) is None
    for entry in list(space.clouds.upstream._tiles.values()):
        assert isinstance(entry, bytes) and len(entry) in (256 * 256 * 4, 1)


async def test_a_part_not_there_yet_is_never_kept_and_asked_again():
    clock = Clock()
    net = StubNet(clock)
    net.kind["goes-east"] = "notyet"
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    stamp = space.clouds.stamp
    png, cache = await space.tile("clouds", stamp, 1, 0, 1)
    assert png.startswith(PNG_MAGIC) and cache == SHORT
    assert space.clouds.stitched.get((stamp, 1, 0, 1)) is None
    assert space.clouds.upstream.get(("goes-east", stamp12(NOW - 1800), 1, 0, 1)) is None
    before = [satellite_of(url) for url in net.tiles()]
    assert before.count("goes-east") == 1 + STEPS_BACK                 # the newest time, then two earlier ones
    net.kind["goes-east"] = "ok"
    png, cache = await space.tile("clouds", stamp, 1, 0, 1)
    after = [satellite_of(url) for url in net.tiles()][len(before):]
    assert after == ["goes-east"] and cache == KEEP
    assert space.clouds.stitched.get((stamp, 1, 0, 1)) == png


async def test_two_requests_for_one_tile_at_once_ask_upstream_once():
    clock = Clock()
    net = StubNet(clock)
    net.delay = 0.05
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    stamp = space.clouds.stamp
    one, two = await asyncio.gather(space.tile("clouds", stamp, 2, 1, 1), space.tile("clouds", stamp, 2, 1, 1))
    assert one == two
    asked = [owner for owner, _, _ in column_runs(2, 1) if owner != "gmgsi"]     # (no hourly picture here)
    assert len(net.tiles()) == len(asked) == space.clouds.upstream_asked


async def test_a_tile_with_no_picture_or_near_a_pole_is_the_shared_empty_one_and_asks_nothing():
    clock = Clock()
    net = StubNet(clock)
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    stamp = space.clouds.stamp
    # Africa (0..45 E) while the hourly strip has no picture (no files here; drawn: test_fromspace_gmgsi.py).
    assert await space.tile("clouds", stamp, 3, 4, 3) == (EMPTY_PNG, KEEP)
    assert await space.tile("clouds", stamp, 3, 1, 0) == (EMPTY_PNG, KEEP)        # beyond 79 N
    assert net.tiles() == []


# ----------------------------------------------------------------- A7 off means no fetch

async def test_nothing_is_asked_and_no_task_runs_while_every_layer_is_off():
    clock = Clock()
    net = StubNet(clock)
    space = SpaceFeeds(net, clock)
    clock.now += 7200
    for _ in range(10):
        await asyncio.sleep(0)
    assert net.requests == [] and all(feed.task is None for feed in space.all_feeds())
    await space.switch("clouds", True)
    assert space.clouds.task is not None
    async with asyncio.timeout(5):
        while not space.clouds.fetched:
            await asyncio.sleep(0.01)
    asked = len(net.requests)
    task = space.clouds.task
    await space.switch("clouds", False)
    assert space.clouds.task is None and task.cancelled()
    clock.now += 7200
    for _ in range(10):
        await asyncio.sleep(0)
    assert len(net.requests) == asked
    # Switched off, the tiles route draws nothing and asks nothing.
    assert await space.tile("clouds", space.clouds.stamp, 0, 0, 0) == (EMPTY_PNG, NO_STORE)
    assert len(net.requests) == asked
    await space.close()


async def test_back_on_after_long_off_the_old_times_are_not_shown_until_a_round_lands():
    clock = Clock()
    net = StubNet(clock)
    space = SpaceFeeds(net, clock)
    await space.switch("clouds", True)
    async with asyncio.timeout(5):
        while not space.clouds.fetched:
            await asyncio.sleep(0.01)
    await space.switch("clouds", False)
    clock.now += 3 * 3600
    net.delay = 0
    net.text_error = SourceError("down")
    await space.switch("clouds", True)
    assert space.clouds.stale and space.clouds.answer()["tiles"] is None and space.clouds.answer()["loading"]
    await space.close()


# ----------------------------------------------------------------- A8 backoff and busy

async def test_failures_back_off_and_a_busy_answer_is_honoured():
    assert [retry_after_failures(n) for n in range(1, 8)] == [60, 120, 240, 480, 960, 1800, 1800]
    assert FIRST_RETRY == 60 and MAX_RETRY == 1800
    clock = Clock()
    net = StubNet(clock)
    feed = Clouds(net, clock)
    feed.on = True
    net.text_error = Busy(900)
    await feed.run_round()
    assert feed.trouble == BUSY_WORDS and feed.retry_at == NOW + 900 and feed.failures == 1
    assert feed.state() == ("error", "The service is busy. Trying again in 15 min.")
    net.text_error = Trouble("The cloud pictures could not be drawn.", retry_after=0)
    await feed.run_round()
    assert feed.trouble == "The cloud pictures could not be drawn." and feed.retry_at == NOW + 120
    for _ in range(6):
        await feed.run_round()
    assert feed.retry_at == NOW + 1800
    net.text_error = None
    await feed.run_round()
    assert feed.failures == 0 and feed.trouble == "" and feed.retry_at is None and feed.next_at == NOW + 600


async def test_every_part_busy_makes_the_tile_busy():
    clock = Clock()
    net = StubNet(clock)
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    for satellite in BY_ID:
        net.kind[satellite] = "busy"
    with pytest.raises(SpaceBusy):
        await space.tile("clouds", space.clouds.stamp, 0, 0, 0)
    assert space.clouds.stitched.get((space.clouds.stamp, 0, 0, 0)) is None


# ----------------------------------------------------------------- SpaceNet

class Gibs:
    """A stand-in tile host on 127.0.0.1: an answer per path."""

    def __init__(self):
        self.requests: list[str] = []
        self.answers: dict[str, tuple] = {}

    def app(self):
        app = web.Application()
        app.add_routes([web.get("/{path:.*}", self._answer)])
        return app

    async def _answer(self, request):
        self.requests.append(request.path)
        status, headers, body = self.answers.get(request.path, (404, {}, b""))
        if status in (301, 302):
            raise web.HTTPFound(headers["Location"])
        return web.Response(status=status, headers=headers, body=body)


@pytest.fixture
async def gibs(aiohttp_server):
    made = Gibs()
    made.server = await aiohttp_server(made.app())
    made.base = str(made.server.make_url("")).rstrip("/")
    return made


def a_png() -> bytes:
    made = io.BytesIO()
    Image.new("RGBA", (256, 256), (180, 180, 180, 255)).save(made, "PNG")
    return made.getvalue()


async def test_tile_answers_are_sorted_into_ok_not_yet_and_none(gibs):
    picture = a_png()
    good = {"Content-Type": "image/png", "ETag": '"1764000000000"', "Layer-Time-Actual": "2026-12-10T11:30:00Z"}
    gibs.answers = {
        "/ok.png": (200, good, picture),
        "/placeholder.png": (200, {**good, "ETag": '"1000000000000"'}, picture),
        "/no-time.png": (200, {"Content-Type": "image/png", "ETag": '"5"'}, picture),
        "/report.png": (400, {"Content-Type": "text/xml"},
                        b'<?xml version="1.0"?><ExceptionReport><Exception exceptionCode="TileOutOfRange"/></ExceptionReport>'),
        "/report200.png": (200, {"Content-Type": "text/xml"}, b"<ExceptionReport></ExceptionReport>"),
        "/range404.png": (404, {"Content-Type": "text/xml"},
                          b'<ExceptionReport><Exception exceptionCode="TileOutOfRange"/></ExceptionReport>'),
        "/other404.png": (404, {"Content-Type": "text/xml"},
                          b'<ExceptionReport><Exception exceptionCode="NoApplicableCode"/></ExceptionReport>'),
        "/report500.png": (500, {"Content-Type": "text/xml"},
                           b'<ExceptionReport><Exception exceptionCode="NoApplicableCode"/></ExceptionReport>'),
        "/page.png": (200, {"Content-Type": "text/html"}, b"<html>sorry</html>"),
        "/broken.png": (500, {}, b""),
    }
    net = SpaceNet(hosts={"127.0.0.1"})
    try:
        answers = {path: await net.get_tile(gibs.base + path) for path in
                   ("/ok.png", "/placeholder.png", "/no-time.png", "/missing.png", "/report.png", "/report200.png",
                    "/range404.png", "/other404.png", "/report500.png", "/page.png", "/broken.png")}
    finally:
        await net.close()
    kinds = {path: answer.kind for path, answer in answers.items()}
    # 404: GIBS lists a time before all of its tiles are made; the placeholder: outside the satellite's disk.
    # An ExceptionReport means "nothing there" only with a 400 or when it says TileOutOfRange.
    assert kinds == {"/ok.png": "ok", "/placeholder.png": "none", "/no-time.png": "notyet", "/missing.png": "notyet",
                     "/report.png": "none", "/report200.png": "notyet", "/range404.png": "none",
                     "/other404.png": "notyet", "/report500.png": "notyet", "/page.png": "notyet",
                     "/broken.png": "notyet"}
    assert answers["/missing.png"].status == 404 and answers["/other404.png"].status == 404
    assert answers["/ok.png"].status == 200 and answers["/broken.png"].status == 500
    assert classify_tile(200, good, picture).body == picture
    assert classify_tile(404, {"Content-Type": "text/html"}, b"<html>Not Found</html>").kind == "notyet"
    assert classify_tile(400, {}, b"").kind == "none"
    placeholder = {"Content-Type": "image/png", "ETag": '"1000000000000"'}          # no Layer-Time-Actual
    assert classify_tile(200, placeholder, picture).kind == "none"


async def test_a_429_pauses_every_tile_and_the_tiles_are_paced(gibs):
    gibs.answers = {"/slow.png": (429, {"Retry-After": "120"}, b"")}
    pace = {"now": 1000.0}
    net = SpaceNet(hosts={"127.0.0.1"}, monotonic=lambda: pace["now"])
    try:
        with pytest.raises(SpaceBusy):
            await net.get_tile(gibs.base + "/slow.png")
        assert net.paused() and net.paused_until == 1120.0
        with pytest.raises(SpaceBusy):
            await net.get_tile(gibs.base + "/other.png")
        assert gibs.requests == ["/slow.png"]
        pace["now"] = 1121.0
        assert (await net.get_tile(gibs.base + "/other.png")).kind == "notyet"
    finally:
        await net.close()
    # A short Retry-After still pauses for a minute at least.
    short = SpaceNet(hosts={"127.0.0.1"}, monotonic=lambda: pace["now"])
    gibs.answers = {"/slow.png": (503, {"Retry-After": "5"}, b"")}
    try:
        with pytest.raises(SpaceBusy):
            await short.get_tile(gibs.base + "/slow.png")
        assert short.paused_until == pace["now"] + 60
    finally:
        await short.close()


async def test_space_net_asks_only_the_listed_hosts_even_through_a_redirect(gibs):
    gibs.answers = {"/away": (302, {"Location": "https://elsewhere.example/x.json"}, b""),
                    "/here": (302, {"Location": "/text"}, b""), "/text": (200, {"Content-Type": "text/plain"}, b"hello")}
    net = SpaceNet(hosts={"127.0.0.1"})
    try:
        with pytest.raises(SourceError):
            await net.get_text("https://elsewhere.example/x.json")
        assert list(net.requests) == []
        with pytest.raises(SourceError):
            await net.get_text(gibs.base + "/away")
        assert list(net.requests) == [gibs.base + "/away"] and gibs.requests == ["/away"]
        answer = await net.get_text(gibs.base + "/here")
        assert answer.changed and answer.body == b"hello"
        assert (await net.get_tile("https://elsewhere.example/1/2/3.png")).kind == "none"
    finally:
        await net.close()
    real = SpaceNet()
    assert {"gibs.earthdata.nasa.gov", "services.swpc.noaa.gov"} <= real.hosts
    assert "127.0.0.1" not in real.hosts
    await real.close()


# ----------------------------------------------------------------- review fixes (SAT1)

class Flaky(Feed):
    """A feed whose first round meets an error nobody expected (a bug, or a library's own error)."""

    name = "flaky"

    def __init__(self, clock):
        super().__init__(None, clock)
        self.calls = 0

    async def fetch(self):
        self.calls += 1
        if self.calls == 1:
            raise ValueError("not a source's trouble")
        return True


async def test_an_unexpected_error_is_a_failed_round_and_the_feed_goes_on():
    clock = Clock()
    feed = Flaky(clock)
    await feed.switch(True)
    async with asyncio.timeout(5):
        while not feed.failures:
            await asyncio.sleep(0.01)
    assert feed.task is not None and not feed.task.done(), "the feed stopped"
    assert feed.trouble == NO_ANSWER and feed.retry_at == NOW + MAX_RETRY
    assert feed.state() == ("error", "The service did not answer. Trying again in 30 min.")
    clock.now += MAX_RETRY
    feed.wake()
    async with asyncio.timeout(5):
        while feed.failures:
            await asyncio.sleep(0.01)
    assert feed.calls == 2 and feed.state() == ("live", "") and feed.trouble == ""
    await feed.close()
    assert feed.task is None


async def test_pictures_held_back_are_said_on_the_card_for_ten_minutes():
    clock = Clock()
    net = StubNet(clock)
    feed = await clouds_on(net, clock)
    assert feed.answer()["held_back"] is False
    net.kind["himawari"] = "busy"
    rev = feed.rev
    made, keep = await feed.tile(feed.stamp, 0, 0, 0)
    assert not keep and feed.answer()["held_back"] is True and feed.rev == rev + 1
    await feed.tile(feed.stamp, 0, 0, 0)
    assert feed.rev == rev + 1, "said once, not per tile"
    net.kind.clear()
    clock.now += 601
    rev = feed.rev
    await feed.run_round()
    assert feed.answer()["held_back"] is False and feed.rev > rev


async def test_a_refused_tile_pauses_every_tile_for_ten_minutes(gibs):
    gibs.answers = {"/refused.png": (403, {}, b""), "/who.png": (401, {}, b"")}
    pace = {"now": 1000.0}
    net = SpaceNet(hosts={"127.0.0.1"}, monotonic=lambda: pace["now"])
    try:
        with pytest.raises(SpaceBusy):
            await net.get_tile(gibs.base + "/refused.png")
        assert net.paused_until == 1000.0 + REFUSED_PAUSE == 1600.0
        with pytest.raises(SpaceBusy):
            await net.get_tile(gibs.base + "/other.png")
        assert gibs.requests == ["/refused.png"]
        pace["now"] = 1601.0
        with pytest.raises(SpaceBusy):
            await net.get_tile(gibs.base + "/who.png")
        assert net.paused_until == 2201.0
    finally:
        await net.close()


async def test_a_line_too_long_for_the_reader_is_no_answer_not_a_crash(gibs):
    gibs.answers = {"/page.csv": (200, {"Content-Type": "text/html"}, b"<html>" + b"x" * 600_000 + b"\n")}
    net = SpaceNet(hosts={"127.0.0.1"})
    try:
        with pytest.raises(SourceError) as raised:
            async with net.get_lines(gibs.base + "/page.csv") as answer:
                async for _ in answer.lines:
                    pass
        assert str(raised.value) == NO_ANSWER and not isinstance(raised.value, TooBig)
    finally:
        await net.close()


# ----------------------------------------------------------------- live data fixes (SAT1)

def test_the_newest_listed_times_skip_the_gaps():
    ranges = parse_domains((FIXTURES / "domains_goes_east.xml").read_text(encoding="utf-8"))
    assert newest_times(ranges, NOW, 3) == [epoch("2026-12-10T11:40:00Z"), epoch("2026-12-10T11:30:00Z"),
                                            epoch("2026-12-10T11:20:00Z")]
    assert newest_times(ranges, epoch("2026-12-10T10:55:00Z"), 3) == [
        epoch("2026-12-10T10:50:00Z"), epoch("2026-12-10T10:20:00Z"), epoch("2026-12-10T10:10:00Z")]
    assert newest_times(ranges, epoch("2026-12-10T09:05:00Z"), 3) == [epoch("2026-12-10T09:00:00Z")]
    assert newest_times([], NOW, 3) == []


async def test_a_part_not_made_yet_is_drawn_from_the_previous_time_then_from_the_newest_once_made():
    clock = Clock()
    net = StubNet(clock)
    net.not_made.add(("goes-west", NOW - 1800))                   # listed, but its tiles answer 404 for now
    space = SpaceFeeds(net, clock)
    feed = space.clouds
    feed.on = True
    await feed.run_round()
    stamp = feed.stamp
    assert feed.earlier["goes-west"] == (NOW - 2400, NOW - 3000)
    rev = feed.rev
    png, cache = await space.tile("clouds", stamp, 0, 0, 0)
    assert cache == SHORT and feed.stitched.get((stamp, 0, 0, 0)) is None
    assert [time_of(url) for url in net.tiles() if satellite_of(url) == "goes-west"] == [NOW - 1800, NOW - 2400]
    assert band_of(column_lon(0, 0, 28)) == "goes-west"
    assert alpha_of(png).getpixel((28, 128)) > 0                  # the Pacific is drawn, from 11:20
    # The card names the time drawn: 11:20 for the Pacific, and says so at once.
    parts = {part["id"]: part["time"] for part in feed.answer()["parts"]}
    assert parts == {"goes-west": NOW - 2400, "goes-east": NOW - 1800, "himawari": NOW - 1800}
    assert feed.rev == rev + 1 and feed.age() == 2400
    assert feed.upstream.get(("goes-west", stamp12(NOW - 2400), 0, 0, 0)) is not None
    assert feed.upstream.get(("goes-west", stamp12(NOW - 1800), 0, 0, 0)) is None
    # Asked again (the page does within a minute): the newest time is asked again, the earlier part is in memory.
    asked = len(net.tiles())
    again, cache = await space.tile("clouds", stamp, 0, 0, 0)
    assert cache == SHORT and [time_of(url) for url in net.tiles()[asked:]] == [NOW - 1800] and again == png
    assert feed.rev == rev + 1
    # Now made: the real tile at the newest time, kept, and the card back to 11:30.
    net.not_made.clear()
    asked = len(net.tiles())
    made, cache = await space.tile("clouds", stamp, 0, 0, 0)
    assert cache == KEEP and [time_of(url) for url in net.tiles()[asked:]] == [NOW - 1800]
    assert feed.stitched.get((stamp, 0, 0, 0)) == made
    assert {part["time"] for part in feed.answer()["parts"]} == {NOW - 1800} and feed.rev == rev + 2


async def test_the_fall_back_goes_at_most_two_listed_times_back():
    clock = Clock()
    net = StubNet(clock)
    net.not_made |= {("goes-west", NOW - 1800), ("goes-west", NOW - 2400), ("goes-west", NOW - 3000)}
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    png, cache = await space.tile("clouds", space.clouds.stamp, 0, 0, 0)
    assert cache == SHORT and space.clouds.stitched.get((space.clouds.stamp, 0, 0, 0)) is None
    assert [time_of(url) for url in net.tiles() if satellite_of(url) == "goes-west"] == \
        [NOW - 1800, NOW - 2400, NOW - 3000]                       # never 10:40 and before
    assert alpha_of(png).getpixel((28, 128)) == 0                 # the Pacific: nothing to draw for now
    assert {part["id"]: part["time"] for part in space.clouds.answer()["parts"]}["goes-west"] == NOW - 1800


async def test_a_place_outside_the_disk_is_kept_as_nothing_until_that_satellites_time_moves():
    clock = Clock()
    net = StubNet(clock)
    placeholder = classify_tile(200, {"Content-Type": "image/png", "ETag": '"1000000000000"'}, a_png())
    net.answer_for = lambda satellite: placeholder if satellite == "himawari" else None
    space = SpaceFeeds(net, clock)
    feed = space.clouds
    feed.on = True
    await feed.run_round()
    png, cache = await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert cache == KEEP
    himawari = [url for url in net.tiles() if satellite_of(url) == "himawari"]
    assert len(himawari) == 1                                     # no fall back for "nothing there"
    assert feed.upstream.get(("himawari", stamp12(NOW - 1800), 0, 0, 0)) == NONE
    feed.stitched.clear()                                         # even made again, the place is not asked again
    await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert len([url for url in net.tiles() if satellite_of(url) == "himawari"]) == 1
    net.newest["himawari"] = NOW - 1200
    await feed.run_round()
    await space.tile("clouds", feed.stamp, 0, 0, 0)
    himawari = [time_of(url) for url in net.tiles() if satellite_of(url) == "himawari"]
    assert himawari == [NOW - 1800, NOW - 1200]


async def test_a_place_that_answers_404_at_every_time_tried_is_left_alone_for_a_while():
    clock = Clock()
    net = StubNet(clock)
    missing = TileAnswer("notyet", status=404)
    net.answer_for = lambda satellite: missing if satellite == "goes-west" else None
    space = SpaceFeeds(net, clock)
    feed = space.clouds
    feed.on = True
    await feed.run_round()

    def asked():
        return [time_of(url) for url in net.tiles() if satellite_of(url) == "goes-west"]

    # Every time tried (11:30, 11:20, 11:10) answered 404, and 11:10 is 50 minutes old: no picture there.
    png, cache = await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert asked() == [NOW - 1800, NOW - 2400, NOW - 3000]
    assert cache == KEEP and alpha_of(png).getpixel((28, 128)) == 0
    feed.stitched.clear()
    await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert len(asked()) == 3                                      # not asked again
    clock.now += GONE_FOR + 1
    feed.stitched.clear()
    await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert len(asked()) == 6                                      # tried again after a while


async def test_a_404_only_at_young_times_or_no_answer_at_all_is_not_taken_as_no_picture():
    clock = Clock()
    net = StubNet(clock)
    net.newest["goes-west"] = NOW - 1200                          # 20, 30 and 40 minutes old: may still come
    missing = TileAnswer("notyet", status=404)
    net.answer_for = lambda satellite: missing if satellite == "goes-west" else None
    space = SpaceFeeds(net, clock)
    feed = space.clouds
    feed.on = True
    await feed.run_round()
    _, cache = await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert cache == SHORT
    await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert len([url for url in net.tiles() if satellite_of(url) == "goes-west"]) == 6
    # No answer at all (a timeout) at old times: asked again too.
    net.newest["goes-west"] = NOW - 1800
    net.answer_for = lambda satellite: TileAnswer("notyet") if satellite == "goes-west" else None
    await feed.run_round()
    _, cache = await space.tile("clouds", feed.stamp, 0, 0, 0)
    assert cache == SHORT


def test_space_net_keeps_only_the_last_addresses_asked():
    net = SpaceNet()
    for at in range(REQUESTS_KEPT + 10):
        net.requests.append(f"https://gibs.earthdata.nasa.gov/{at}")
    assert len(net.requests) == REQUESTS_KEPT and net.requests[0].endswith(f"/{10}")


class Quiet(Feed):
    name = "quiet"
    cadence = 3600.0

    async def fetch(self):
        return False


async def test_a_quick_off_and_on_leaves_a_feed_that_still_wakes():
    feed = Quiet(None, Clock())
    await feed.switch(True)
    async with asyncio.timeout(5):
        while not feed.rounds:
            await asyncio.sleep(0.01)
    off = asyncio.create_task(feed.switch(False))
    await asyncio.sleep(0)                                        # switching off: waiting for the old loop to end
    await feed.switch(True)
    await off
    for _ in range(5):
        await asyncio.sleep(0.01)
    assert feed.on and feed.task is not None and not feed.task.done(), "the feed has no loop"
    rounds = feed.rounds
    feed.wake()
    async with asyncio.timeout(5):
        while feed.rounds == rounds:
            await asyncio.sleep(0.01)
    await feed.close()
    assert feed.task is None
