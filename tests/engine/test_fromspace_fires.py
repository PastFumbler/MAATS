"""The fire hot spots, engine side (docs/ARCHITECTURE.md, "From satellites", "Fire hot spots").

NASA FIRMS is played by a test double of the network door that answers the
small made-up CSV files in fixtures/fromspace, line by line. Nothing leaves
this PC.
"""

import asyncio
import calendar
import contextlib
import json
import struct
import time
from pathlib import Path

import pytest

import engine
from engine.cameras.base import Busy
from engine.fromspace import MadeUpSpace
from engine.fromspace.fake import MANY
from engine.fromspace.feed import Trouble
from engine.fromspace.fires import (CADENCE, CSV_MOST, FILES, HIGH, NIGHT, TOO_BIG, UNREADABLE, Fires, FirmsReader,
                                    pack)
from engine.fromspace.net import BUSY_WORDS, LinesAnswer, TooBig
from engine.fromspace.store import SpaceFeeds

FIXTURES = Path(__file__).parent / "fixtures" / "fromspace"
ROOT = Path(__file__).parents[2]


def epoch(text: str) -> int:
    return calendar.timegm(time.strptime(text, "%Y-%m-%dT%H:%M:%SZ"))


NOW = epoch("2026-12-10T14:00:00Z")
J1, J2 = (url for _, url in FILES)


def lines_of(name: str) -> list[str]:
    return (FIXTURES / name).read_text().splitlines()


class Clock:
    def __init__(self, now=NOW):
        self.now = float(now)

    def __call__(self):
        return self.now


class Firms:
    """The network door for the two FIRMS files: the fixtures, line by line, with an ETag each (If-None-Match:
    304). `most` is honoured as SpaceNet honours it (TooBig past it)."""

    def __init__(self, j1="firms_j1_small.csv", j2="firms_empty.csv"):
        self.files = {J1: j1, J2: j2}
        self.asked: list[tuple] = []
        self.errors: dict[str, Exception] = {}
        self.version = 1

    def tag(self, url):
        return f'"{self.files[url]}-{self.version}"'

    @contextlib.asynccontextmanager
    async def get_lines(self, url, etag=None, modified=None, most=0):
        self.asked.append((url, etag, modified))
        if url in self.errors:
            raise self.errors[url]
        if etag is not None and etag == self.tag(url):
            yield LinesAnswer(False, etag, modified)
            return
        rows = lines_of(self.files[url])

        async def lines():
            size = 0
            for line in rows:
                size += len(line) + 1
                if most and size > most:
                    raise TooBig("too large")
                yield line

        yield LinesAnswer(True, self.tag(url), "Thu, 10 Dec 2026 13:40:18 GMT", lines())

    async def get_text(self, *args, **kwargs):
        raise AssertionError("the fires ask for lines only")

    async def get_tile(self, url):
        raise AssertionError("no tile is asked for the fires")

    async def close(self):
        return None


def read_binary(body: bytes) -> dict:
    assert body[:4] == b"MAFR"
    form, n, zero = struct.unpack("<III", body[4:16])
    assert form == 1 and zero == 0 and len(body) == 16 + 17 * n
    at = 16
    lonlat = struct.unpack(f"<{2 * n}f", body[at:at + 8 * n])
    at += 8 * n
    times = struct.unpack(f"<{n}I", body[at:at + 4 * n])
    at += 4 * n
    frp = struct.unpack(f"<{n}f", body[at:at + 4 * n])
    at += 4 * n
    return {"n": n, "lonlat": lonlat, "time": times, "frp": frp, "flags": body[at:]}


# ----------------------------------------------------------------- B1 the reader

def test_the_reader_keeps_what_the_map_needs_and_counts_what_it_leaves_out():
    reader = FirmsReader("noaa-21")
    for line in lines_of("firms_j1_small.csv"):
        reader.feed(line)
    points = reader.points
    assert len(points) == 8 and reader.low == 2 and reader.bad == 2
    # "5" and "0005" are both 00:05.
    five = epoch("2026-12-10T00:05:00Z")
    assert list(points.time[:2]) == [five, five]
    assert points.time[2] == epoch("2026-12-10T13:42:00Z") and points.time[4] == epoch("2026-12-09T23:59:00Z")
    assert points.lon[2] == pytest.approx(25.0) and points.lat[2] == pytest.approx(-8.0)
    assert points.frp[2] == pytest.approx(250.0)
    # The satellite from the file (bit 0), high confidence (bit 1), night (bit 2).
    assert points.flags[0] == 1 | NIGHT
    assert points.flags[1] == 1 | HIGH | NIGHT
    assert points.flags[2] == 1 | HIGH
    assert all(flag & 1 for flag in points.flags)
    noaa20 = FirmsReader("noaa-20")
    for line in lines_of("firms_j1_small.csv"):
        noaa20.feed(line)
    assert not any(flag & 1 for flag in noaa20.points.flags)


def test_columns_are_found_by_name_and_a_file_without_them_is_trouble():
    reader = FirmsReader("noaa-20")
    reader.feed("frp,daynight,confidence,acq_time,acq_date,longitude,latitude")
    reader.feed("5.5,D,h,1200,2026-12-10,10.5,20.25")
    assert len(reader.points) == 1 and reader.points.lat[0] == pytest.approx(20.25)
    wrong = FirmsReader("noaa-20")
    with pytest.raises(Trouble, match=UNREADABLE):
        wrong.feed("lat,lon,when")


# ----------------------------------------------------------------- B2 empty, B3 conditional, B4 cadence

async def test_an_empty_file_gives_no_hot_spots_and_no_trouble():
    fires = Fires(Firms("firms_empty.csv", "firms_empty.csv"), Clock())
    fires.on = True
    await fires.run_round()
    answer = fires.answer()
    assert answer["count"] == 0 and answer["trouble"] == "" and answer["newest"] is None
    assert answer["data"] == f"/api/space/fires/{fires.version}.bin"
    assert read_binary(fires.data(str(fires.version)))["n"] == 0


async def test_304_on_both_files_keeps_the_list_and_moves_nothing():
    net = Firms()
    clock = Clock()
    fires = Fires(net, clock)
    fires.on = True
    await fires.run_round()
    rev, version, data = fires.rev, fires.version, fires.answer()["data"]
    assert fires.count == 8 and version > 0
    clock.now += CADENCE
    await fires.run_round()
    # The ETags went back, both answered 304.
    assert [etag for _, etag, _ in net.asked[2:]] == [net.tag(J1), net.tag(J2)]
    assert fires.rev == rev and fires.version == version and fires.answer()["data"] == data and fires.count == 8


async def test_never_more_than_one_fetch_per_file_per_30_minutes_even_switched_off_and_on():
    net = Firms()
    clock = Clock()
    fires = Fires(net, clock)
    await fires.switch(True)
    for _ in range(50):
        await asyncio.sleep(0)
        if net.asked:
            break
    await asyncio.sleep(0.05)
    assert [url for url, *_ in net.asked] == [J1, J2]
    for _ in range(3):
        await fires.switch(False)
        clock.now += 300
        await fires.switch(True)
        await asyncio.sleep(0.05)
    assert len(net.asked) == 2, "asked again within 30 minutes"
    await fires.switch(False)
    clock.now = NOW + CADENCE + 1
    await fires.switch(True)
    await asyncio.sleep(0.05)
    assert len(net.asked) == 4
    await fires.close()
    assert fires.task is None


async def test_a_layer_that_is_off_asks_nothing():
    net = Firms()
    clock = Clock()
    space = SpaceFeeds(net, clock)
    clock.now += 7200
    for _ in range(5):
        await asyncio.sleep(0)
    assert net.asked == [] and space.fires.task is None and space.answer()["fires"] == {"on": False}
    assert space.fires_data("1") is None


# ----------------------------------------------------------------- B5 the binary and its version

async def test_the_binary_round_trips_sorted_by_fire_power_and_an_old_version_is_404(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"fires": True})
    async with asyncio.timeout(10):
        while not (await (await client.get("/api/space")).json())["fires"].get("data"):
            await asyncio.sleep(0.03)
    fires = (await (await client.get("/api/space")).json())["fires"]
    assert fires["count"] == 300 and fires["low_left_out"] == 20
    assert [one["id"] for one in fires["satellites"]] == ["noaa-20", "noaa-21"]
    answer = await client.get(fires["data"])
    assert answer.status == 200 and answer.content_type == "application/octet-stream"
    assert answer.headers["Cache-Control"] == "private, max-age=86400"
    made = read_binary(await answer.read())
    assert made["n"] == 300 and list(made["frp"]) == sorted(made["frp"])
    assert max(made["time"]) == fires["newest"]
    assert {flag & 1 for flag in made["flags"]} == {0, 1}
    version = int(fires["data"].split("/")[-1][:-4])
    for wrong in (f"/api/space/fires/{version - 1}.bin", f"/api/space/fires/{version}.png",
                  f"/api/space/fires/{version}.bin?x=1", "/api/space/fires/abc.bin"):
        assert (await client.get(wrong)).status == 404, wrong
    await client.post("/api/layers", json={"fires": False})
    assert (await client.get(fires["data"])).status == 404


async def test_trouble_and_304_leave_the_data_version_and_a_new_list_moves_it():
    net = Firms()
    clock = Clock()
    fires = Fires(net, clock)
    fires.on = True
    await fires.run_round()
    version, data = fires.version, fires.answer()["data"]
    net.errors[J1] = Busy(120)
    clock.now += CADENCE
    rev = fires.rev
    await fires.run_round()
    assert fires.rev > rev and fires.answer()["trouble"] == BUSY_WORDS
    assert fires.version == version and fires.answer()["data"] == data and fires.count == 8
    net.errors.clear()
    clock.now += CADENCE
    await fires.run_round()
    assert fires.version == version and fires.answer()["trouble"] == ""
    # A new file (another ETag, other rows): the version moves.
    net.version = 2
    net.files[J2] = "firms_j1_small.csv"
    clock.now += CADENCE
    await fires.run_round()
    assert fires.version > version and fires.count == 16
    # The version before is still served (a window that just heard of it); older ones are not.
    assert fires.data(str(version)) is not None and fires.data(str(fires.version)) is not None
    newer = fires.version
    net.version = 3
    net.files[J2] = "firms_empty.csv"
    clock.now += CADENCE
    await fires.run_round()
    assert fires.count == 8 and fires.data(str(newer)) is not None and fires.data(str(version)) is None


# ----------------------------------------------------------------- B6 too large

async def test_a_file_too_large_is_trouble_and_the_last_good_list_stays(monkeypatch):
    net = Firms()
    clock = Clock()
    fires = Fires(net, clock)
    fires.on = True
    await fires.run_round()
    version = fires.version

    @contextlib.asynccontextmanager
    async def huge(url, etag=None, modified=None, most=0):
        async def lines():
            yield "latitude,longitude,acq_date,acq_time,confidence,frp,daynight"
            raise TooBig("too large")
        yield LinesAnswer(True, '"new"', None, lines())

    monkeypatch.setattr(net, "get_lines", huge)
    clock.now += CADENCE
    await fires.run_round()
    assert fires.answer()["trouble"] == TOO_BIG == "The hot spot list was too large to read."
    assert fires.version == version and fires.count == 8


# ----------------------------------------------------------------- pack

def test_pack_sorts_by_fire_power_and_counts():
    one, two = FirmsReader("noaa-20"), FirmsReader("noaa-21")
    for reader, rows in ((one, ["5.0,D,n,1200,2026-12-10,1,2", "500.0,N,h,1300,2026-12-10,3,4"]),
                         (two, ["50.0,D,n,1100,2026-12-10,5,6"])):
        reader.feed("frp,daynight,confidence,acq_time,acq_date,longitude,latitude")
        for row in rows:
            reader.feed(row)
    body, count, newest = pack([one.points, two.points])
    made = read_binary(body)
    assert count == 3 and made["n"] == 3 and list(made["frp"]) == [5.0, 50.0, 500.0]
    assert made["lonlat"][:2] == (1.0, 2.0) and made["lonlat"][2:4] == (5.0, 6.0)
    assert list(made["flags"]) == [0, 1, HIGH | NIGHT] and newest == epoch("2026-12-10T13:00:00Z")


# ----------------------------------------------------------------- B11 the fake source, the version, What's new

async def test_the_fake_fires_have_every_step_and_many_gives_200000():
    space = MadeUpSpace(1, Clock())
    await space.switch("fires", True)
    async with asyncio.timeout(10):
        while not space.answer()["fires"].get("data"):
            await asyncio.sleep(0.02)
    fires = space.answer()["fires"]
    made = read_binary(space.fires_data(fires["data"].split("/")[-1][:-4]))
    steps = {0 if frp < 10 else 1 if frp < 50 else 2 if frp < 200 else 3 for frp in made["frp"]}
    assert made["n"] == 300 and steps == {0, 1, 2, 3}
    assert {flag & NIGHT for flag in made["flags"]} == {0, NIGHT}
    version = fires["data"]
    space.test("many")
    async with asyncio.timeout(40):
        while space.answer()["fires"]["count"] != MANY:
            await asyncio.sleep(0.05)
    fires = space.answer()["fires"]
    assert fires["data"] != version and MANY == 200_000
    made = read_binary(space.fires_data(fires["data"].split("/")[-1][:-4]))
    steps = {0 if frp < 10 else 1 if frp < 50 else 2 if frp < 200 else 3 for frp in made["frp"]}
    assert made["n"] == 200_000 and steps == {0, 1, 2, 3} and {flag & 1 for flag in made["flags"]} == {0, 1}
    space.test("empty")
    async with asyncio.timeout(10):
        while space.answer()["fires"]["count"] != 0:
            await asyncio.sleep(0.02)
    assert space.answer()["fires"]["trouble"] == ""
    await space.close()


def test_the_version_has_its_whats_new_entry_on_top():
    # (0.3.31 was pinned here; the version of the day is pinned by its own round's tests.)
    entries = json.loads((ROOT / "engine" / "data" / "whats-new.json").read_text(encoding="utf-8"))
    top = entries["notes"][0]
    assert top["version"] == engine.__version__
    assert 2 <= len(top["lines"]) <= 5
    for line in top["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


# ----------------------------------------------------------------- review fixes (SAT1)

async def test_a_failed_round_waits_30_minutes_and_a_busy_host_stops_the_round():
    assert CSV_MOST == 40 * 1024 * 1024
    net = Firms()
    clock = Clock()
    fires = Fires(net, clock)
    fires.on = True
    net.errors[J1] = Busy(120)
    await fires.run_round()
    assert [url for url, *_ in net.asked] == [J1], "the other file was asked after a slow down"
    assert fires.trouble == BUSY_WORDS and fires.next_at == NOW + CADENCE
    # Any failure, the first one too: never sooner than 30 minutes (the files are big).
    net.errors[J1] = TooBig("too large")
    clock.now += CADENCE
    await fires.run_round()
    assert fires.trouble == TOO_BIG and fires.next_at == clock.now + CADENCE
    net.errors.clear()
    clock.now += CADENCE
    await fires.run_round()
    assert fires.trouble == "" and fires.next_at == clock.now + CADENCE and fires.count == 8


async def test_a_file_that_cannot_be_read_is_trouble_words_not_a_crash(monkeypatch):
    net = Firms()
    fires = Fires(net, Clock())
    fires.on = True

    @contextlib.asynccontextmanager
    async def odd(url, etag=None, modified=None, most=0):
        async def lines():
            yield "latitude,longitude,acq_date,acq_time,confidence,frp,daynight"
            raise ValueError("something odd")
        yield LinesAnswer(True, '"odd"', None, lines())

    monkeypatch.setattr(net, "get_lines", odd)
    await fires.run_round()
    assert fires.trouble == UNREADABLE == "The hot spot list could not be read." and fires.failures == 1


@pytest.mark.parametrize("body", [[], ["<!DOCTYPE html>", "<html><head><title>Sorry</title></head></html>"]],
                         ids=["empty", "page"])
async def test_an_empty_answer_or_a_page_is_unreadable_and_the_points_held_stay(monkeypatch, body):
    net = Firms()
    clock = Clock()
    fires = Fires(net, clock)
    fires.on = True
    await fires.run_round()
    version, marks = fires.version, dict(fires._marks)
    assert fires.count == 8

    @contextlib.asynccontextmanager
    async def odd(url, etag=None, modified=None, most=0):
        async def lines():
            for line in body:
                yield line
        yield LinesAnswer(True, '"odd"', None, lines())

    monkeypatch.setattr(net, "get_lines", odd)
    clock.now += CADENCE
    await fires.run_round()
    assert fires.trouble == UNREADABLE and fires.failures == 1
    assert fires.version == version and fires.count == 8 and fires._marks == marks
    assert fires.answer()["count"] == 8
