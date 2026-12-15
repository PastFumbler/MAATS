"""Live clouds over Europe, Africa and the Indian Ocean: NOAA's hourly world mosaic (GMGSI), engine side
(docs/ARCHITECTURE.md, "From satellites", "Live clouds").

The bucket is played by a stand-in that answers made-up listings, and the files are tiny made-up GMGSI files
made here in memory with h5py (the real layout: the shape, the chunks, the two attributes; only the blocks a
test needs are written, the rest is the fill value). For SpaceNet itself a small server on 127.0.0.1. Nothing
leaves this PC, and nothing is written to disk.
"""

import asyncio
import io
import math
import sys
import threading
import time

import pytest

h5py = pytest.importorskip("h5py")
np = pytest.importorskip("numpy")

from PIL import Image  # noqa: E402

from engine.cameras.base import Busy, SourceError  # noqa: E402
from engine.fromspace import gmgsi as gm  # noqa: E402
from engine.fromspace.clouds import NONE, band_of, column_lon, row_lat  # noqa: E402
from engine.fromspace.fake import MadeUpSpace, gmgsi_key  # noqa: E402
from engine.fromspace.gridtiles import EMPTY_PNG  # noqa: E402
from engine.fromspace.net import Answer, Refused, SpaceNet, TooBig  # noqa: E402
from engine.fromspace.store import KEEP, SpaceFeeds  # noqa: E402
from test_fromspace_clouds import NOW, Clock, StubNet, alpha_of, clouds_on, epoch, gibs  # noqa: E402,F401


def hour(hh: int, day: int = 10) -> int:
    return epoch(f"2026-12-{day:02d}T{hh:02d}:00:00Z")


# ----------------------------------------------------------------- made-up files and a made-up bucket

def merc(lat: float) -> float:
    return math.degrees(math.asinh(math.tan(math.radians(lat))))


def rows_of(south: float, north: float) -> slice:
    """The rows whose middle lies from `south` to `north`."""
    top = math.ceil((gm.Y0 - merc(north)) / gm.COL_STEP - 1e-9)
    bottom = math.floor((gm.Y0 - merc(south)) / gm.COL_STEP + 1e-9)
    return slice(max(top, 0), min(bottom, gm.ROWS - 1) + 1)


def cols_of(west: float, east: float) -> slice:
    """The columns whose middle lies from `west` up to `east`."""
    return slice(math.ceil((west - gm.LON0) / gm.COL_STEP), math.ceil((east - gm.LON0) / gm.COL_STEP))


def made_file(blocks=(), flags=(), fill=100.0, shape=gm.SHAPE, lat_max=gm.LAT_MAX, lon_min=gm.LON_MIN) -> bytes:
    """A made-up GMGSI file: `fill` everywhere (see-through), then each block (south, north, west, east, value)
    in "data", then each flag (south, north, west, east, flag, value) in "dqf" with that value in "data"."""
    made = io.BytesIO()
    with h5py.File(made, "w") as out:
        out.attrs["geospatial_lat_max"] = np.array([lat_max], dtype=np.float32)
        out.attrs["geospatial_lon_min"] = np.array([lon_min], dtype=np.float32)
        chunks = (1, min(793, shape[1]), min(1322, shape[2]))
        data = out.create_dataset("data", shape=shape, dtype="f4", chunks=chunks, compression="gzip", fillvalue=fill)
        dqf = out.create_dataset("dqf", shape=shape, dtype="i1", chunks=chunks, compression="gzip", fillvalue=0)
        for south, north, west, east, value in blocks:
            data[0, rows_of(south, north), cols_of(west, east)] = value
        for south, north, west, east, flag, value in flags:
            rows, cols = rows_of(south, north), cols_of(west, east)
            dqf[0, rows, cols] = flag
            data[0, rows, cols] = value
    return made.getvalue()


STRIP = (-72.0, 72.0, -16.5, 90.5)                     # every column read: the strip and beyond


@pytest.fixture(scope="module")
def files():
    """The made-up files the tests share (each made once)."""
    return {
        "flat150": made_file([(*STRIP, 150)]),                                 # opacity 181
        "flat180": made_file([(*STRIP, 180)]),                                 # opacity 215
        # The newest with a big block missing (Meteosat's part: 0 .. 60 N, 0 .. 40 E), filled with 255 as the real ones.
        "incomplete": made_file([(*STRIP, 150)], flags=[(0.0, 60.0, 0.0, 40.0, 20, 255.0)]),
        # A small block missing: under 1 % of the strip between 70 N and 70 S.
        "slight": made_file([(*STRIP, 150)], flags=[(10.0, 14.0, 10.0, 20.0, 20, 255.0)]),
        "geometry": made_file([(40.0, 50.0, 10.0, 20.0, 200.0), (-20.0, -10.0, 50.0, 60.0, 200.0)]),
        "all186": made_file([(-80.0, 80.0, -16.5, 90.5, 186.0)]),              # opacity 215 to the very edge
    }


def listing(entries: list[tuple[str, int]]) -> bytes:
    contents = "".join(f"<Contents><Key>{key}</Key><LastModified>2026-12-10T00:00:00.000Z</LastModified>"
                       f"<ETag>&quot;x&quot;</ETag><Size>{size}</Size><StorageClass>STANDARD</StorageClass></Contents>"
                       for key, size in entries)
    return (f'<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
            f"<Name>noaa-gmgsi-pds</Name><IsTruncated>false</IsTruncated>{contents}</ListBucketResult>").encode()


def key_of(when: int, made_minutes: int = 33) -> str:
    """A file's name, as the bucket's (made `made_minutes` after its hour)."""
    key = gmgsi_key(when)
    if made_minutes != 33:
        stamp = key.split("_c")[1][:15]
        key = key.replace(f"_c{stamp}", "_c" + time.strftime("%Y%m%d%H%M%S", time.gmtime(when + made_minutes * 60)) + "0")
    return key


class Bucket(StubNet):
    """The clouds' stand-in network (GIBS from StubNet) with a made-up GMGSI bucket: listings and files counted."""

    def __init__(self, clock):
        super().__init__(clock)
        self.files: dict[str, bytes] = {}
        self.sizes: dict[str, int] = {}
        self.listed: list[str] = []
        self.fetched: list[str] = []
        self.list_error: Exception | None = None
        self.file_error: Exception | None = None

    def add(self, key: str, body: bytes, size: int = 7_400_000) -> str:
        self.files[key] = body
        self.sizes[key] = size
        return key

    async def get_text(self, url, etag=None, modified=None, most=0, accept="*/*"):
        if "?list-type=2&prefix=" not in url:
            return await super().get_text(url, etag, modified, most, accept)
        self.requests.append(url)
        self.listed.append(url)
        if self.list_error is not None:
            raise self.list_error
        prefix = url.split("prefix=", 1)[1]
        return Answer(True, listing([(key, self.sizes[key]) for key in self.files if key.startswith(prefix)]))

    async def get_file(self, url, most=0):
        self.requests.append(url)
        key = url.removeprefix(gm.BUCKET + "/")
        self.fetched.append(key)
        if self.file_error is not None:
            raise self.file_error
        return self.files[key]


def strip_alpha(png: bytes, lon: float, lat: float, z: int, x: int, y: int) -> int:
    n = 256 << z
    px = int((lon + 180.0) / 360.0 * n) - x * 256
    py = int((180.0 - merc(lat)) / 360.0 * n) - y * 256
    return alpha_of(png).getpixel((px, py))


async def at(feed, when: float) -> None:
    feed._clock.now = float(when)
    await feed.run_round()


# ----------------------------------------------------------------- G1 the listing

def test_the_listing_gives_each_hours_newest_file_and_leaves_out_odd_ones():
    good = key_of(hour(11))
    newer = key_of(hour(11), made_minutes=50)                                  # a replacement of 11:00
    text = listing([
        (good, 7_400_000), (newer, 7_300_000), (key_of(hour(10)), 7_380_000),
        (key_of(hour(9)), 31 * 1024 * 1024),                                   # too big
        (key_of(hour(12)), 7_400_000),                                         # after "now" (11:59)
        (key_of(hour(6)), 7_400_000),                                          # more than 4 hours old
        (good.replace("GMGSI_LW", "GMGSI_WV"), 7_400_000),                     # another picture
        (good.replace("/11/GLOBCOMPLIR", "/10/GLOBCOMPLIR"), 7_400_000),       # in the wrong hour's folder
        (good.replace(".nc", ".nc.tmp"), 7_400_000), ("GMGSI_LW/2026/12/10/11/readme.txt", 10),
    ]).decode()
    found = gm.parse_listing(text + "<Contents><Key>" + good + "</Key></Contents>")       # no Size: left out
    assert [one.key for one in found] == [good, newer, key_of(hour(10)), key_of(hour(9)), key_of(hour(12)),
                                          key_of(hour(6))]
    assert found[0].hour == hour(11) and found[0].made == 202612101133000 and found[0].size == 7_400_000
    best = gm.best_by_hour(found, hour(11) + 59 * 60, set())
    assert sorted(best) == [hour(10), hour(11)]
    assert best[hour(11)].key == newer                                         # the larger "c" stamp wins
    assert gm.best_by_hour(found, hour(11) + 59 * 60, {newer})[hour(11)].key == good
    assert gm.listing_url(hour(11)) == "https://noaa-gmgsi-pds.s3.amazonaws.com/?list-type=2&prefix=GMGSI_LW/2026/12/10/"
    assert gm.parse_listing("") == [] and gm.parse_listing("<html>sorry</html>") == []


async def test_yesterdays_folder_is_listed_only_when_today_has_nothing_within_four_hours(files):
    clock = Clock(hour(1, day=11))
    net = Bucket(clock)
    net.add(key_of(hour(0, day=11)), files["flat150"])
    net.add(key_of(hour(23, day=10)), files["flat150"])
    part = gm.Gmgsi(net, clock)
    await part.round(clock.now)
    assert [url.rsplit("prefix=", 1)[1] for url in net.listed] == ["GMGSI_LW/2026/12/11/"]
    assert net.fetched == [key_of(hour(0, day=11))]
    # Just after midnight, today's folder is empty: yesterday's is listed too.
    clock = Clock(hour(0, day=11) + 30 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(23, day=10)), files["flat150"])
    part = gm.Gmgsi(net, clock)
    await part.round(clock.now)
    assert [url.rsplit("prefix=", 1)[1] for url in net.listed] == ["GMGSI_LW/2026/12/11/", "GMGSI_LW/2026/12/10/"]
    assert net.fetched == [key_of(hour(23, day=10))] and part.part(clock.now) == "202612102300"


# ----------------------------------------------------------------- G2 when it is asked

async def test_nothing_is_asked_while_off_and_the_hourly_timing_while_on(files):
    clock = Clock()
    net = Bucket(clock)
    net.add(key_of(hour(10)), files["flat150"])
    net.add(key_of(hour(11)), files["flat150"])
    space = SpaceFeeds(net, clock)
    clock.now += 7200
    for _ in range(5):
        await asyncio.sleep(0)
    assert net.requests == []
    clock.now = NOW
    feed = await clouds_on(net, clock)                               # 12:00: the first round on
    assert len(net.listed) == 1 and net.fetched == [key_of(hour(11))] and len(net.domains()) == 3
    assert feed.stamp.endswith("-202612101100") and feed.gmgsi.next_at == hour(12) + 41 * 60
    assert feed.next_at == NOW + 600
    for minutes in (10, 20, 30):                                     # later rounds in the hour: no listing
        await at(feed, NOW + minutes * 60)
        assert len(net.listed) == 1
    await at(feed, NOW + 40 * 60)
    assert len(net.domains()) == 15 and feed.next_at == hour(12) + 41 * 60    # pulled forward for the strip
    await at(feed, hour(12) + 41 * 60)                               # an early round: the strip alone
    assert len(net.domains()) == 15 and len(net.listed) == 2 and len(net.fetched) == 1
    assert feed.next_at == hour(12) + 46 * 60                        # nothing new yet: 5 minutes on
    net.add(key_of(hour(12)), files["flat180"])
    stamp = feed.stamp
    await at(feed, hour(12) + 46 * 60)                               # the strip alone again: the new file
    assert len(net.domains()) == 15                                   # GIBS not asked
    assert len(net.listed) == 3 and net.fetched == [key_of(hour(11)), key_of(hour(12))]
    assert feed.stamp != stamp and feed.stamp.endswith("-202612101200")
    assert feed.gmgsi.next_at == hour(13) + 41 * 60
    assert feed.next_at == hour(12) + 50 * 60                        # GIBS keeps its own 10 minutes
    await at(feed, hour(12) + 50 * 60)
    assert len(net.domains()) == 18
    assert sorted(feed.gmgsi.hours) == [hour(11), hour(12)]          # never more than two hours
    await space.close()


async def test_gibs_keeps_its_ten_minutes_while_the_strip_comes_between_its_rounds(files):
    clock = Clock(hour(12) + 2 * 60)                                 # GIBS's rounds at 2 past each 10 minutes
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    feed = await clouds_on(net, clock)
    asked = [clock.now]
    strips = 0
    while clock.now < hour(15):
        when = feed.next_at
        for hh in (12, 13, 14):                                      # each hour's file is there 39 minutes after it
            if when >= hour(hh) + 39 * 60:
                net.add(key_of(hour(hh)), files["flat150"])
        domains = len(net.domains())
        await at(feed, when)
        if len(net.domains()) > domains:
            asked.append(when)
        else:
            strips += 1
    gaps = {later - earlier for earlier, later in zip(asked, asked[1:])}
    assert gaps == {600.0}, sorted(gaps)
    assert strips >= 3 and feed.stamp.endswith("-202612101400")


async def test_failures_wait_on_their_own_and_never_make_the_clouds_trouble(files):
    clock = Clock()
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    net.list_error = SourceError("down")
    feed = await clouds_on(net, clock)
    assert feed.failures == 0 and feed.trouble == "" and feed.gmgsi.failures == 1
    assert feed.gmgsi.next_at == NOW + 120 and feed.next_at == NOW + 120
    assert "gmgsi" in feed.answer()["missing"] and len(feed.answer()["parts"]) == 3
    await at(feed, NOW + 120)
    assert feed.gmgsi.next_at == NOW + 120 + 240 and len(net.domains()) == 3      # GIBS not asked again
    await at(feed, NOW + 360)
    assert feed.gmgsi.next_at == NOW + 360 + 480
    net.list_error = None
    await at(feed, NOW + 840)
    assert feed.gmgsi.failures == 0 and feed.answer()["parts"][-1]["id"] == "gmgsi"
    assert feed.failures == 0 and feed.trouble == ""
    # A refusal waits 30 minutes; a busy bucket as long as it asks.
    part = gm.Gmgsi(net, clock)
    part.reader = True
    net.list_error = Refused("no")
    await part.round(NOW)
    assert part.next_at == NOW + 1800
    net.list_error = Busy(900)
    part.next_at = 0
    await part.round(NOW)
    assert part.next_at == NOW + 900


async def test_a_picture_older_than_four_hours_is_not_shown(files):
    clock = Clock()
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    feed = await clouds_on(net, clock)
    assert feed.answer()["parts"][-1]["time"] == hour(11)
    net.list_error = SourceError("down")
    net.newest = {satellite: hour(15) - 1800 for satellite in net.newest}
    await at(feed, hour(15) + 60)
    answer = feed.answer()
    assert [part["id"] for part in answer["parts"]] == ["goes-west", "goes-east", "himawari"]
    assert answer["missing"] == ["gmgsi"] and feed.stamp.endswith("-000000000000")


# ----------------------------------------------------------------- G3 reading a file

def test_only_the_strips_columns_are_read(files, monkeypatch):
    assert 0 < gm.FIRST_COL < gm.LAST_COL < 4999                               # never the wrap column (0) or the last
    assert gm.column_lon(gm.FIRST_COL) == pytest.approx(-16.04, abs=0.01)
    assert gm.column_lon(gm.LAST_COL - 1) == pytest.approx(90.03, abs=0.01)
    assert gm.column_lon(gm.FIRST_COL + gm.BAND_COLS[0]) == pytest.approx(-4.95, abs=0.01)    # the strip's own
    assert gm.column_lon(gm.FIRST_COL + gm.BAND_COLS[1] - 1) == pytest.approx(70.45, abs=0.01)
    assert gm.column_lon(0) == pytest.approx(179.9996, abs=1e-3) and gm.column_lon(1) == pytest.approx(-179.928, abs=1e-3)
    assert gm.row_lat(0) == pytest.approx(72.7154, abs=1e-3) and gm.row_lat(2999) == pytest.approx(-72.7368, abs=1e-3)
    read = []
    real = h5py.Dataset.__getitem__

    def recorded(self, args, *more, **named):
        read.append((self.name, args))
        return real(self, args, *more, **named)

    monkeypatch.setattr(h5py.Dataset, "__getitem__", recorded)
    alpha, valid, bad = gm.decode(files["flat150"])
    assert alpha.shape == valid.shape == (3000, gm.LAST_COL - gm.FIRST_COL) and alpha.dtype == np.uint8
    columns = slice(gm.FIRST_COL, gm.LAST_COL)
    assert read == [("/data", (0, slice(None), columns)), ("/dqf", (0, slice(None), columns))]
    assert bad == 0.0 and int(alpha[1500, 500]) == 181


def test_the_values_become_white_clouds_opacity():
    # As the GIBS grey of luma v + 38 (fitted against GIBS where the pictures meet), the coldest from 152.
    assert [gm.gm_alpha(level) for level in (0, 82, 83, 100, 120, 150, 151, 152, 176, 200, 255)] == \
        [0, 0, 3, 48, 101, 181, 184, 215, 215, 215, 215]
    assert len(gm.gmgsi_lut()) == 256 and gm.gmgsi_lut()[150] == 181
    body = made_file([(0.0, 5.0, 10.0, 15.0, 80.0), (0.0, 5.0, 20.0, 25.0, 100.0), (0.0, 5.0, 30.0, 35.0, 186.0),
                      (0.0, 5.0, 40.0, 45.0, 120.0), (0.0, 5.0, 50.0, 55.0, 149.6)])
    alpha, valid, _ = gm.decode(body)
    row = rows_of(2.0, 3.0).start
    for lon, want in ((12.5, 0), (22.5, 48), (32.5, 215), (42.5, 101), (52.5, 181)):
        assert int(alpha[row, cols_of(lon, lon + 0.1).start - gm.FIRST_COL]) == want, lon


def test_flagged_and_filled_pixels_are_see_through_and_the_255_fill_never_draws():
    body = made_file([(*STRIP, 150), (0.0, 5.0, 30.0, 35.0, -9999.0), (0.0, 5.0, 40.0, 45.0, float("nan")),
                      (0.0, 5.0, 50.0, 55.0, 300.0)],
                     flags=[(0.0, 5.0, 0.0, 5.0, 20, 255.0), (0.0, 5.0, 10.0, 15.0, 10, 200.0),
                            (0.0, 5.0, 20.0, 25.0, -128, 200.0)])
    alpha, valid, bad = gm.decode(body)
    row = rows_of(2.0, 3.0).start
    for lon in (2.5, 12.5, 22.5, 32.5, 42.5, 52.5):
        column = cols_of(lon, lon + 0.1).start - gm.FIRST_COL
        assert int(alpha[row, column]) == 0 and not valid[row, column], lon
    assert int(alpha[row, cols_of(62.5, 62.6).start - gm.FIRST_COL]) == 181
    assert 0 < bad < 0.02


async def test_a_file_not_laid_out_as_expected_fails_and_is_never_downloaded_again(files):
    wrong = {
        "shape": made_file(shape=(1, 300, 499)),
        "latitudes": made_file(lat_max=80.0),
        "longitudes": made_file(lon_min=0.0),
        "not hdf5": b"<html>not a file</html>",
        "damaged": files["flat150"][:4000],
    }
    for why, body in wrong.items():
        with pytest.raises(gm.LayoutError):
            gm.decode(body)
        clock = Clock()
        net = Bucket(clock)
        net.add(key_of(hour(11)), body)
        part = gm.Gmgsi(net, clock)
        await part.round(NOW)
        assert part.failures == 1 and part.part(NOW) is None and key_of(hour(11)) in part.bad, why
        await part.round(part.next_at)
        assert net.fetched == [key_of(hour(11))], why                           # not downloaded again


# ----------------------------------------------------------------- G4 where it lands

def _hour_of(body: bytes, when: int = 0) -> gm.Hour:
    alpha, valid, bad = gm.decode(body)
    return gm.Hour(when, "made-up", 0, alpha, valid, bad)


@pytest.mark.parametrize("z", [2, 3, 5])
def test_a_block_lands_within_a_pixel_of_where_it_is(files, z):
    image, older, partial = gm.compose(_hour_of(files["geometry"]), None)
    assert older is None and not partial
    for south, north, west, east in ((40.0, 50.0, 10.0, 20.0), (-20.0, -10.0, 50.0, 60.0)):
        n = 1 << z
        tiles = {(int((lon + 180) / 360 * n), int((180 - merc(lat)) / 360 * n))
                 for lon in (west, east - 0.01) for lat in (south + 0.01, north)}
        for x, y in tiles:
            raw = gm.cut(image, z, x, y)
            assert raw != NONE
            alpha = Image.frombytes("RGBA", (256, 256), raw).getchannel("A")
            inside_px = [west <= column_lon(z, x, px) < east for px in range(256)]
            inside_py = [south <= row_lat(z, y, py) <= north for py in range(256)]
            edges_x = [px for px in range(1, 256) if inside_px[px] != inside_px[px - 1]]
            edges_y = [py for py in range(1, 256) if inside_py[py] != inside_py[py - 1]]
            for py in range(256):
                for px in range(256):
                    drawn = alpha.getpixel((px, py)) >= 215 / 2
                    if drawn == (inside_px[px] and inside_py[py]):
                        continue
                    near = any(abs(px - edge) <= 1 for edge in edges_x) or any(abs(py - edge) <= 1 for edge in edges_y)
                    assert near, (z, x, y, px, py, column_lon(z, x, px), row_lat(z, y, py))


def test_beyond_72_7_degrees_is_see_through_and_72_to_72_7_fades(files):
    image, _, _ = gm.compose(_hour_of(files["all186"]), None)
    raw = gm.cut(image, 2, 2, 0)                                     # 0 .. 90 E, 66.5 .. 85 N
    alpha = Image.frombytes("RGBA", (256, 256), raw).getchannel("A")
    fading = []
    for py in range(256):
        lat = row_lat(2, 0, py)
        value = alpha.getpixel((100, py))
        if lat >= 72.9:
            assert value == 0, lat
        elif lat <= 71.8:
            assert value == 215, lat                                 # as its neighbours: the common fade comes on top
        else:
            fading.append(value)
    assert fading and fading == sorted(fading) and fading[0] < 215     # (from the north down)
    assert gm.cut(image, 3, 4, 0) == NONE                            # north of 79 N: nothing there
    assert gm.cut(image, 3, 0, 3) == NONE                            # the Americas: not the strip's


# ----------------------------------------------------------------- G5 a file that comes incomplete

async def test_an_incomplete_file_is_filled_from_the_hour_before_held(files):
    clock = Clock(hour(10) + 45 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(10)), files["flat180"])
    feed = await clouds_on(net, clock)
    net.add(key_of(hour(11)), files["incomplete"])
    await at(feed, hour(11) + 45 * 60)
    assert net.fetched == [key_of(hour(10)), key_of(hour(11))]       # the hour before was held already
    strip = feed.answer()["parts"][-1]
    assert strip["time"] == hour(11) and strip["older"] == hour(10)
    png, _ = await feed.tile(feed.stamp, 3, 4, 3)
    assert abs(strip_alpha(png, 20.0, 30.0, 3, 4, 3) - 215) <= 2      # from 10:00
    png, _ = await feed.tile(feed.stamp, 3, 4, 3)
    assert abs(strip_alpha(png, 42.0, 10.0, 3, 4, 3) - 181) <= 2      # from 11:00
    assert strip["partial"] is False


async def test_the_hour_before_is_downloaded_once_when_not_held_and_left_see_through_when_not_listed(files):
    clock = Clock(hour(11) + 45 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(10)), files["flat180"])
    net.add(key_of(hour(11)), files["incomplete"])
    feed = await clouds_on(net, clock)
    assert net.fetched == [key_of(hour(11)), key_of(hour(10))]
    assert feed.answer()["parts"][-1]["older"] == hour(10)
    await at(feed, hour(11) + 55 * 60)
    assert len(net.fetched) == 2                                       # once only
    # Not listed: the missing part stays see-through, and the card does not say "parts from".
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["incomplete"])
    feed = await clouds_on(net, clock)
    assert net.fetched == [key_of(hour(11))] and feed.answer()["parts"][-1]["older"] is None
    png, _ = await feed.tile(feed.stamp, 3, 4, 3)
    assert strip_alpha(png, 20.0, 30.0, 3, 4, 3) == 0 and abs(strip_alpha(png, 42.0, 10.0, 3, 4, 3) - 181) <= 2
    assert feed.answer()["parts"][-1]["partial"] is True              # the card: parts not available now


async def test_incomplete_files_in_a_row_keep_drawing_the_last_good_picture_up_to_three_hours_back(files):
    clock = Clock(hour(10) + 45 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(10)), files["flat180"])
    feed = await clouds_on(net, clock)
    seen = {}
    for hh in (11, 12, 13, 14):                                      # Meteosat's part missing four hours running
        net.add(key_of(hour(hh)), files["incomplete"])
        await at(feed, hour(hh) + 45 * 60)
        strip = feed.answer()["parts"][-1]
        png, _ = await feed.tile(feed.stamp, 3, 4, 3)
        seen[hh] = (strip["time"], strip["older"], strip["partial"], strip_alpha(png, 20.0, 30.0, 3, 4, 3),
                    strip_alpha(png, 42.0, 10.0, 3, 4, 3))
        assert len(feed.gmgsi.hours) <= 2 and len(feed.gmgsi.made) <= 2
    assert len(net.fetched) == 5                                      # each file once, nothing fetched twice
    for hh in (11, 12, 13):                                           # 10:00's picture, at most 3 hours older
        when, older, partial, missing_part, own_part = seen[hh]
        assert when == hour(hh) and older == hour(10) and partial is False, hh
        assert abs(missing_part - 215) <= 2 and abs(own_part - 181) <= 2, hh
    when, older, partial, missing_part, own_part = seen[14]          # 4 hours: no longer drawn, and said so
    assert when == hour(14) and older is None and partial is True and missing_part == 0 and abs(own_part - 181) <= 2


async def test_a_slightly_flagged_file_is_not_incomplete(files):
    clock = Clock(hour(11) + 45 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(10)), files["flat180"])
    net.add(key_of(hour(11)), files["slight"])
    feed = await clouds_on(net, clock)
    held = feed.gmgsi.hours[hour(11)]
    assert 0 < held.bad < gm.INCOMPLETE and not held.incomplete
    assert net.fetched == [key_of(hour(11))] and feed.answer()["parts"][-1]["older"] is None


async def test_a_replacement_file_is_downloaded_once_and_changes_the_stamp(files):
    clock = Clock(hour(11) + 45 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    feed = await clouds_on(net, clock)
    first = feed.stamp
    assert first.endswith("-202612101100")
    before, _ = await feed.tile(first, 3, 4, 3)
    net.add(key_of(hour(11), made_minutes=50), files["flat180"])     # 11:00 again, made later
    await at(feed, hour(12) + 41 * 60)
    assert net.fetched == [key_of(hour(11)), key_of(hour(11), made_minutes=50)]
    assert feed.stamp.endswith("-202612101101") and feed.stamp != first       # the make number moved
    after, _ = await feed.tile(feed.stamp, 3, 4, 3)
    assert after != before and abs(strip_alpha(after, 20.0, 30.0, 3, 4, 3) - 215) <= 2
    assert feed.answer()["parts"][-1]["time"] == hour(11)            # the card's time is the hour itself
    await at(feed, hour(12) + 46 * 60)
    assert len(net.fetched) == 2                                      # once only
    assert len(feed.gmgsi.made) <= 2 and len(feed.gmgsi.hours) <= 2


# ----------------------------------------------------------------- G6 the answer and the tiles

async def test_the_answer_has_four_parts_and_africa_is_drawn(files):
    clock = Clock()
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    space = SpaceFeeds(net, clock)
    space.clouds.on = True
    await space.clouds.run_round()
    feed = space.clouds
    groups = feed.stamp.split("-")
    assert len(groups) == 4 and all(len(group) == 12 for group in groups) and groups[3] == "202612101100"
    answer = feed.answer()
    assert [part["id"] for part in answer["parts"]] == ["goes-west", "goes-east", "himawari", "gmgsi"]
    assert answer["parts"][-1] == {"id": "gmgsi", "words": "Europe, Africa and the Indian Ocean", "time": hour(11),
                                   "hourly": True, "older": None, "partial": False}
    assert answer["gap"] is None and answer["missing"] == [] and feed.count() == 4 and feed.age() == 3600
    png, cache = await space.tile("clouds", feed.stamp, 3, 4, 3)       # Africa, 0 .. 45 E
    assert cache == KEEP and png != EMPTY_PNG
    assert abs(alpha_of(png).getpixel((128, 128)) - 181) <= 1
    # The join at 5 W: GOES-East's grey (107) to its west, the strip's (181) to its east.
    assert band_of(-5.01) == "goes-east" and band_of(-5.0) == "gmgsi"
    assert band_of(70.49) == "gmgsi" and band_of(70.5) == "himawari"
    png, _ = await space.tile("clouds", feed.stamp, 3, 3, 3)          # -45 .. 0, 0 .. 41 N
    assert abs(strip_alpha(png, -5.5, 5.0, 3, 3, 3) - 107) <= 1 and abs(strip_alpha(png, -4.5, 5.0, 3, 3, 3) - 181) <= 1
    status = space.status()[0]
    assert status["count"] == 4 and status["credit"] == "Clouds: NASA GIBS; NOAA/NESDIS GMGSI"


async def test_the_strip_moves_on_while_gibs_cannot_be_asked(files):
    clock = Clock(hour(10) + 45 * 60)
    net = Bucket(clock)
    net.add(key_of(hour(10)), files["flat150"])
    feed = await clouds_on(net, clock)
    times = dict(feed.times)
    net.text_error = SourceError("down")                              # GIBS only: the bucket still answers
    for hh, body, want in ((11, "flat180", 215), (12, "flat150", 181), (13, "flat180", 215)):
        net.add(key_of(hour(hh)), files[body])
        await at(feed, hour(hh) + 45 * 60)
        assert feed.failures >= 1 and feed.times == times, hh
        assert feed.stamp.endswith(f"-20261210{hh}00"), hh
        assert feed.answer()["parts"][-1]["time"] == hour(hh) and feed.strip() is not None, hh
        png, _ = await feed.tile(feed.stamp, 3, 4, 3)
        assert abs(strip_alpha(png, 20.0, 30.0, 3, 4, 3) - want) <= 2, hh
    assert len(net.fetched) == 4


async def test_the_strip_fills_in_where_goes_east_and_himawari_see_nothing_beside_it(files):
    clock = Clock()
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    feed = await clouds_on(net, clock)
    # 68 N: GOES-East's disk ends at 9 W, Himawari's starts at 74.5 E (the stand-in's disks, as the real ones).
    png, _ = await feed.tile(feed.stamp, 4, 7, 3)                    # -22.5 .. 0
    assert abs(strip_alpha(png, -12.0, 68.0, 4, 7, 3) - 107) <= 2     # GOES-East on its disk
    assert abs(strip_alpha(png, -7.0, 68.0, 4, 7, 3) - 181) <= 2      # past its disk, in its band: the strip
    assert abs(strip_alpha(png, -3.0, 68.0, 4, 7, 3) - 181) <= 2      # the strip's own band
    png, _ = await feed.tile(feed.stamp, 4, 11, 3)                   # 67.5 .. 90 E
    assert abs(strip_alpha(png, 72.0, 68.0, 4, 11, 3) - 181) <= 2     # past Himawari's disk: the strip
    assert abs(strip_alpha(png, 80.0, 68.0, 4, 11, 3) - 160) <= 2     # Himawari on its disk
    # Every column of the row drawn: no see-through gap at either join.
    for x, lons in ((7, (-22.0, -0.5)), (11, (68.0, 89.5))):
        png, _ = await feed.tile(feed.stamp, 4, x, 3)
        values = [strip_alpha(png, lons[0] + step * 0.1, 68.0, 4, x, 3) for step in range(int((lons[1] - lons[0]) * 10))]
        assert min(values) > 100, (x, min(values))
    # A part with no picture at all (Himawari "none"): the strip fills its columns as far as it is read (90 E).
    net.kind["himawari"] = "none"
    feed = await clouds_on(net, clock)
    png, _ = await feed.tile(feed.stamp, 3, 5, 3)                    # 45 .. 90 E, 0 .. 41 N
    assert abs(strip_alpha(png, 85.0, 10.0, 3, 5, 3) - 181) <= 2
    # No strip at all: the same places stay see-through, as before.
    net = Bucket(clock)
    feed = await clouds_on(net, clock)
    png, _ = await feed.tile(feed.stamp, 4, 7, 3)
    assert strip_alpha(png, -7.0, 68.0, 4, 7, 3) == 0 and abs(strip_alpha(png, -12.0, 68.0, 4, 7, 3) - 107) <= 2


# ----------------------------------------------------------------- G7 no reader

async def test_without_the_reader_the_strip_says_so_and_nothing_is_asked_of_the_bucket(monkeypatch):
    monkeypatch.setitem(sys.modules, "h5py", None)
    clock = Clock()
    net = Bucket(clock)
    feed = await clouds_on(net, clock)
    answer = feed.answer()
    assert answer["gap"] == "no-reader" and answer["missing"] == [] and answer["trouble"] == ""
    assert [part["id"] for part in answer["parts"]] == ["goes-west", "goes-east", "himawari"]
    assert net.listed == [] and net.fetched == [] and feed.failures == 0
    await at(feed, NOW + 600)
    assert net.listed == [] and feed.next_at == NOW + 1200
    # Nothing of GMGSI is drawn: the credit names NASA GIBS alone.
    space = SpaceFeeds(Bucket(clock), clock)
    space.clouds.on = True
    await space.clouds.run_round()
    entry = space.status()[0]
    assert entry["label"] == "NASA GIBS clouds" and entry["credit"] == "Clouds: NASA GIBS"
    assert "GMGSI" not in entry["credit_detail"] and "EUMETSAT" not in entry["credit_detail"]
    await space.close()


# ----------------------------------------------------------------- G8 SpaceNet's file download

async def test_a_file_is_fetched_whole_and_refused_past_its_cap(gibs):
    body = bytes(range(256)) * 800                                   # 204,800 bytes
    gibs.answers = {"/file.nc": (200, {"Content-Type": "application/x-netcdf"}, body),
                    "/refused.nc": (403, {}, b""), "/busy.nc": (503, {"Retry-After": "120"}, b""),
                    "/away.nc": (302, {"Location": "https://elsewhere.example/file.nc"}, b"")}
    net = SpaceNet(hosts={"127.0.0.1"})
    try:
        assert await net.get_file(gibs.base + "/file.nc", most=300_000) == body
        with pytest.raises(TooBig):
            await net.get_file(gibs.base + "/file.nc", most=100_000)
        with pytest.raises(SourceError) as raised:
            await net.get_file(gibs.base + "/missing.nc", most=300_000)
        assert not isinstance(raised.value, (TooBig, Refused))
        with pytest.raises(Refused):
            await net.get_file(gibs.base + "/refused.nc", most=300_000)
        with pytest.raises(Busy):
            await net.get_file(gibs.base + "/busy.nc", most=300_000)
        with pytest.raises(SourceError):
            await net.get_file(gibs.base + "/away.nc", most=300_000)
        assert not any("elsewhere" in url for url in net.requests)
    finally:
        await net.close()
    real = SpaceNet()
    assert "noaa-gmgsi-pds.s3.amazonaws.com" in real.hosts
    await real.close()


# ----------------------------------------------------------------- G9 off the event loop

async def test_reading_and_cutting_run_in_a_worker_thread(files, monkeypatch):
    threads = {"decode": set(), "cut": set()}
    real_decode, real_cut = gm.decode, gm.cut

    def decode(*args, **named):
        threads["decode"].add(threading.get_ident())
        return real_decode(*args, **named)

    def cut(*args, **named):
        threads["cut"].add(threading.get_ident())
        return real_cut(*args, **named)

    monkeypatch.setattr(gm, "decode", decode)
    monkeypatch.setattr(gm, "cut", cut)
    clock = Clock()
    net = Bucket(clock)
    net.add(key_of(hour(11)), files["flat150"])
    feed = await clouds_on(net, clock)
    await feed.tile(feed.stamp, 3, 4, 3)
    loop = threading.get_ident()
    assert threads["decode"] and threads["cut"] and loop not in threads["decode"] | threads["cut"]


# ----------------------------------------------------------------- G10 the fake source

async def test_the_fake_source_draws_the_strip():
    clock = Clock()
    space = MadeUpSpace(clock=clock)
    space.clouds.on = True
    await space.clouds.run_round()
    answer = space.clouds.answer()
    assert [part["id"] for part in answer["parts"]] == ["goes-west", "goes-east", "himawari", "gmgsi"]
    assert answer["parts"][-1]["time"] == hour(11)                    # the last whole hour 40 minutes ago
    png, _ = await space.tile("clouds", space.clouds.stamp, 3, 4, 3)
    assert abs(alpha_of(png).getpixel((128, 128)) - 75) <= 1
    # Its made-up disks end short of the strip in the far north, as the real ones: the strip fills in under them.
    png, _ = await space.tile("clouds", space.clouds.stamp, 4, 7, 3)                 # -22.5 .. 0, 66.5 .. 74 N
    assert abs(strip_alpha(png, -8.0, 68.0, 4, 7, 3) - 75) <= 2 and abs(strip_alpha(png, -12.0, 68.0, 4, 7, 3) - 107) <= 2
    await space.close()
