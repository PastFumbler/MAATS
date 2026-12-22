"""Favourites, part 1 (docs/ARCHITECTURE.md, "Favourites (part 1)"): starring, the recorder, the file, the
caps, Clear and the hiding rule.

Every id here is MADE UP: ships "s:999..." (999 is no country's MID), planes "p:000f.." and the fake
fleet's own; every data folder is a test folder (MAATS_HOME). Nothing leaves this PC.
"""

import asyncio
import os
import sqlite3
import struct

import pytest

import engine.favourites as favourites_module
from engine.favourites import (FULL_WORDS, HIDDEN_WORDS, NO_ADDRESS_WORDS, PLANE_EVERY_S, SHIP_EVERY_S,
                               STILL_EVERY_S, Favourites)
from engine.favourites import store as store_module
from engine.placedb import open_places
from conftest import next_message, open_ws

NOW = 1_800_000_000.0            # 15 January 2027, a made-up "now"
SHIP = "s:999000001"
SHIP2 = "s:999000002"
PLANE = "p:000f01"


def ship(oid=SHIP, lat=10.0, lon=20.0, ts=NOW, speed=12.0, name="TEST SHIP ONE"):
    return [oid, 0, lat, lon, speed, 90.0, ts, 90.0, 1, name, 100.0, None, None, 0, None, None]


def plane(oid=PLANE, lat=50.0, lon=5.0, ts=NOW, speed=420.0, alt=31000, name="QXT101"):
    return [oid, 1, lat, lon, speed, 45.0, ts, 45.0, 1, name, 35.0, alt, None, None, None, None, None]


class StubSource:
    """A feed that may be asked only what it already holds: anything that would fetch or follow fails."""
    id, kind, label = "stub", "planes", "Stub"

    def __init__(self):
        self.hidden_ids: set[str] = set()

    def hidden(self, object_id):
        return object_id in self.hidden_ids

    def facts(self, object_id):
        return {"callsign": "QXT101", "registration": "QX-ABC"} if object_id.startswith("p:") else {"imo": "1111117"}

    def owner_never(self, *args, **kwargs):
        raise AssertionError("a favourite must never make a feed ask anything")

    describe = lookup = set_follow = set_view = start = owner_never


class StubWorld:
    def __init__(self):
        self.items: dict[str, list] = {}

    def owner(self, object_id):
        return "stub" if object_id in self.items else None


def make(home, clock=lambda: NOW, places=None, world=None, source=None, layers=None):
    world = world or StubWorld()
    source = source or StubSource()
    layers = layers if layers is not None else {"ships": True, "planes": True}
    favs = Favourites(home / "favourites", world, lambda oid: source if oid in world.items else None, layers,
                      places=places, version="0.0.1", clock=clock)
    favs.world_, favs.source_ = world, source
    return favs


def hold(favs, *items):
    for item in items:
        favs.world_.items[item[0]] = item


async def star(favs, item):
    hold(favs, item)
    return await favs.star(item[0])


def rows(home, sql, args=()):
    db = sqlite3.connect(home / "favourites" / "favourites.sqlite")
    try:
        return db.execute(sql, args).fetchall()
    finally:
        db.close()


async def until(check, seconds=5.0):
    async with asyncio.timeout(seconds):
        while not check():
            await asyncio.sleep(0.01)


# ------------------------------------------------------------ the file


async def test_no_file_before_the_first_star_then_its_tables(home):
    favs = make(home)
    await favs.start()
    assert not (home / "favourites").exists()
    assert await star(favs, ship()) == (201, None)
    path = home / "favourites" / "favourites.sqlite"
    assert path.is_file()
    assert rows(home, "PRAGMA user_version") == [(1,)]
    meta = dict(rows(home, "SELECT key, value FROM meta"))
    assert set(meta) == {"schema", "created_utc", "store_id", "written_by"}
    assert meta["schema"] == "1" and meta["written_by"] == "0.0.1" and len(meta["store_id"]) == 32
    assert int(meta["created_utc"]) == int(NOW)
    tables = {name for (name,) in rows(home, "SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert tables == {"meta", "favourite", "point"}
    assert rows(home, "PRAGMA journal_mode") == [("wal",)]
    assert rows(home, "PRAGMA auto_vacuum") == [(2,)]          # incremental
    (kind, ident, imo, added, changed), = rows(home, "SELECT kind, ident, imo, added_utc, changed_utc FROM favourite")
    assert (kind, ident, imo) == ("ship", "999000001", "1111117")
    assert type(added) is int and type(changed) is int
    with pytest.raises(sqlite3.IntegrityError):
        rows(home, "INSERT INTO favourite (kind, ident, added_utc, changed_utc) VALUES ('ship', '999000001', 1, 1)")
    await favs.close()


async def test_star_refusals(home, monkeypatch):
    favs = make(home)
    await favs.start()
    assert await favs.star("s:999000009") == (404, favourites_module.NOT_HELD_WORDS)
    for bad in ("x:1", "s:abc", "p:00F001", "p:12345", 7, None):
        assert (await favs.star(bad))[0] == 400, bad
    assert await star(favs, plane("p:~abc123")) == (409, NO_ADDRESS_WORDS)
    assert not (home / "favourites").exists()
    monkeypatch.setattr(favourites_module, "FAVOURITES_MOST", 1)
    assert (await star(favs, ship()))[0] == 201
    assert await star(favs, ship(SHIP2)) == (409, FULL_WORDS)
    assert favs.object_field(SHIP2) == {"starred": False, "can": False, "why": FULL_WORDS}
    assert favs.object_field(SHIP) == {"starred": True, "can": True, "why": None}
    assert await favs.unstar(SHIP) == (200, None)
    assert await favs.unstar(SHIP) == (404, favourites_module.NOT_STARRED_WORDS)
    assert rows(home, "SELECT count(*) FROM favourite") == [(0,)]
    await favs.close()


# ------------------------------------------------------------ the recorder


async def test_sampling_of_a_ship(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    assert len(favs.pending_for_tests()) == 1                       # the first point, at starring
    favs.see([ship(ts=NOW + 120)])                                  # the same place: not kept
    favs.see([ship(lat=10.0001, ts=NOW + 240)])                     # 11 m away: still the same place
    assert len(favs.pending_for_tests()) == 1
    favs.see([ship(lat=10.01, ts=NOW + 250)])                       # moved 1 km, 250 s after the last one kept
    assert len(favs.pending_for_tests()) == 2
    favs.see([ship(lat=10.02, ts=NOW + 250 + SHIP_EVERY_S - 1)])    # moved, inside the spacing
    assert len(favs.pending_for_tests()) == 2
    favs.see([ship(lat=10.02, ts=NOW + 250 + SHIP_EVERY_S)])        # after the spacing
    assert len(favs.pending_for_tests()) == 3
    favs.see([ship(lat=10.02, ts=NOW + 100)])                       # older: ignored
    favs.see([ship(lat=10.05, ts=NOW + 250 + SHIP_EVERY_S)])        # the same time: ignored
    assert len(favs.pending_for_tests()) == 3
    still = NOW + 250 + SHIP_EVERY_S
    favs.see([ship(lat=10.02, ts=still + STILL_EVERY_S - 1)])       # standing still: nothing for 30 minutes
    assert len(favs.pending_for_tests()) == 3
    favs.see([ship(lat=10.02, ts=still + STILL_EVERY_S)])           # then one "still here" point
    assert len(favs.pending_for_tests()) == 4
    point = favs.pending_for_tests()[-1]
    assert point == ("ship", "999000001", int(still + STILL_EVERY_S), 10.02, 20.0, 12.0, 90.0, None)
    favs.see([ship(SHIP2, ts=NOW + 9999)])                          # not starred: nothing
    assert len(favs.pending_for_tests()) == 4
    await favs.close()


async def test_sampling_of_a_plane(home):
    favs = make(home)
    await favs.start()
    await star(favs, plane(ts=NOW))
    favs.see([plane(lat=50.01, ts=NOW + PLANE_EVERY_S - 1)])
    favs.see([plane(lat=50.0005, ts=NOW + PLANE_EVERY_S + 1)])      # 55 m: the same place for a plane
    assert len(favs.pending_for_tests()) == 1
    favs.see([plane(lat=50.05, ts=NOW + PLANE_EVERY_S + 2)])
    assert [p[2] for p in favs.pending_for_tests()] == [int(NOW), int(NOW) + PLANE_EVERY_S + 2]
    assert favs.pending_for_tests()[-1][-1] == 31000                # its altitude in feet
    await favs.close()


# ------------------------------------------------------------ writes and reading back


async def test_one_flush_one_transaction_and_reading_back(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    await star(favs, plane(ts=NOW))
    favs.see([ship(lat=10.5, ts=NOW + 600), plane(lat=51.0, ts=NOW + 600)])
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]       # nothing on disk before a flush
    calls = []
    real = favs.store.write
    favs.store.write = lambda *args: calls.append(1) or real(*args)
    await favs.flush()
    assert calls == [1]
    assert rows(home, "SELECT count(*) FROM point") == [(4,)]
    assert rows(home, "SELECT typeof(t) FROM point GROUP BY typeof(t)") == [("integer",)]
    assert rows(home, "SELECT last_utc, last_lat FROM favourite WHERE kind = 'ship'") == [(int(NOW) + 600, 10.5)]
    await favs.close()
    again = make(home)
    await again.start()
    answer = await again.answer()
    by_id = {row["id"]: row for row in answer["items"]}
    assert set(by_id) == {SHIP, PLANE}
    assert by_id[SHIP]["state"] == "away" and by_id[SHIP]["seen"] == int(NOW) + 600 and by_id[SHIP]["kept"] == 2
    assert by_id[SHIP]["since"] == int(NOW) and by_id[SHIP]["name"] == "TEST SHIP ONE"
    assert again.starred() == [SHIP, PLANE]
    await again.close()


async def test_a_crash_loses_only_what_waits(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    await favs.flush()
    favs.see([ship(lat=11.0, ts=NOW + 600)])                        # waits: lost in the "crash"
    # The app ends without close(): only the connection goes (in its own thread, as SQLite asks).
    await favs._run(favs.store._db.close)
    favs._worker.shutdown()
    assert rows(home, "PRAGMA integrity_check") == [("ok",)]
    again = make(home)
    await again.start()
    assert again.counts_for_tests() == {SHIP: (1, int(NOW))}
    await again.close()


async def test_a_broken_file_is_set_aside(home):
    folder = home / "favourites"
    folder.mkdir()
    (folder / "favourites.sqlite").write_bytes(b"this is no database at all, only made-up words" * 100)
    favs = make(home)
    await favs.start()
    assert (await favs.answer())["problem"] == "set-aside"
    aside = [path.name for path in folder.iterdir() if path.name.startswith("favourites-broken-")]
    assert len(aside) == 1 and aside[0].endswith("Z.sqlite")
    assert not (folder / "favourites.sqlite").exists()
    assert (await star(favs, ship()))[0] == 201                     # a fresh file at the next star
    assert rows(home, "SELECT count(*) FROM favourite") == [(1,)]
    await favs.close()


async def test_a_newer_file_is_never_written(home):
    folder = home / "favourites"
    folder.mkdir()
    db = sqlite3.connect(folder / "favourites.sqlite")
    db.execute("CREATE TABLE later (x)")
    db.execute("PRAGMA user_version = 2")
    db.commit()
    db.close()
    before = (folder / "favourites.sqlite").read_bytes()
    favs = make(home)
    await favs.start()
    assert (await favs.answer())["problem"] == "newer"
    assert await star(favs, ship()) == (409, favourites_module.NEWER_WORDS)
    assert favs.object_field(SHIP)["why"] == favourites_module.NEWER_WORDS
    favs.see([ship(ts=NOW + 100)])
    await favs.flush()
    await favs.close()
    assert (folder / "favourites.sqlite").read_bytes() == before


async def test_a_write_failure_keeps_the_points_and_says_so(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    real = favs.store.write

    def locked(*args):
        raise sqlite3.OperationalError("database is locked")
    favs.store.write = locked
    await favs.flush()
    assert (await favs.answer())["problem"] == "unsaved"
    assert len(favs.pending_for_tests()) == 1
    favs.store.write = real
    await favs.flush()
    assert (await favs.answer())["problem"] is None
    assert rows(home, "SELECT count(*) FROM point") == [(1,)]
    await favs.close()


# ------------------------------------------------------------ caps


async def test_points_older_than_a_year_go(home):
    clock = [NOW]
    favs = make(home, clock=lambda: clock[0])
    await favs.start()
    await star(favs, ship(ts=NOW - 400 * 86400))
    favs.see([ship(lat=11.0, ts=NOW - 10 * 86400)])
    await favs.flush()
    assert favs.counts_for_tests()[SHIP][0] == 2
    favs._trimmed_at = NOW - 3601
    await favs.sweep()
    assert favs.counts_for_tests()[SHIP] == (1, int(NOW - 10 * 86400))
    assert rows(home, "SELECT min(t) FROM point") == [(int(NOW - 10 * 86400),)]
    await favs.close()


async def test_the_caps_trim_the_oldest_first(home, monkeypatch):
    monkeypatch.setattr(store_module, "POINTS_EACH_MOST", 5)
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    for n in range(1, 8):
        favs.see([ship(lat=10.0 + n / 10, ts=NOW + n * 600)])
    await favs.flush()
    assert rows(home, "SELECT count(*), min(t) FROM point") == [(5, int(NOW) + 3 * 600)]
    monkeypatch.setattr(store_module, "POINTS_EACH_MOST", 1000)
    monkeypatch.setattr(store_module, "POINTS_MOST", 8)
    await star(favs, ship(SHIP2, ts=NOW + 1))
    for n in range(1, 6):
        favs.see([ship(SHIP2, lat=30.0 + n / 10, ts=NOW + 1 + n * 600)])
    await favs.flush()                                              # 11 in all, over 8: the oldest tenth goes
    (count, oldest), = rows(home, "SELECT count(*), min(t) FROM point")
    assert (count, oldest) == (10, int(NOW) + 1 + 600)                  # the second ship's first point went
    assert sum(c for c, _ in favs.counts_for_tests().values()) == 10
    monkeypatch.setattr(store_module, "POINTS_MOST", 10 ** 6)
    monkeypatch.setattr(store_module, "FILE_MOST_BYTES", 1)        # the file-size cap
    favs.see([ship(lat=12.0, ts=NOW + 9000)])
    await favs.flush()
    assert rows(home, "SELECT count(*) FROM point")[0][0] < 11
    await favs.close()


# ------------------------------------------------------------ the hiding rule


async def test_a_hidden_plane_cannot_be_starred_and_nothing_is_written(home):
    favs = make(home)
    await favs.start()
    favs.source_.hidden_ids.add(PLANE)
    assert await star(favs, plane()) == (409, HIDDEN_WORDS)
    assert favs.object_field(PLANE) == {"starred": False, "can": False, "why": HIDDEN_WORDS}
    favs.see([plane(ts=NOW + 100)])
    assert not (home / "favourites").exists()
    await favs.close()


def _doubles(values):
    return [struct.pack(">d", value) for value in values]


async def test_a_starred_plane_that_becomes_hidden_loses_everything(home):
    favs = make(home)
    await favs.start()
    messages = []
    favs.on_change = lambda: messages.append(favs.message())
    await star(favs, ship(ts=NOW))
    lats = [50.123457 + n * 0.0123 for n in range(6)]
    await star(favs, plane(lat=lats[0], ts=NOW))
    for n, lat in enumerate(lats[1:4], 1):
        favs.see([plane(lat=lat, ts=NOW + n * 60)])
    await favs.flush()                                              # in the file (and its -wal)
    for n, lat in enumerate(lats[4:], 4):
        favs.see([plane(lat=lat, ts=NOW + n * 60)])                 # and waiting in memory
    path = home / "favourites" / "favourites.sqlite"
    raw = path.read_bytes() + (path.parent / "favourites.sqlite-wal").read_bytes()
    assert any(double in raw for double in _doubles(lats[:4]))      # (the check can see them)
    # Hidden at its owner's request from now on (and the World briefing told at once, once).
    forgotten = []
    favs.on_hidden = forgotten.append
    favs.source_.hidden_ids.add(PLANE)
    favs.see([plane(lat=50.9, ts=NOW + 1000)])
    assert [p for p in favs.pending_for_tests() if p[0] == "plane"] == []
    assert forgotten == [PLANE]
    await until(lambda: not favs._favs[PLANE].purge_due)
    assert rows(home, "SELECT count(*) FROM point WHERE fav = (SELECT fav FROM favourite WHERE kind = 'plane')") \
        == [(0,)]
    assert rows(home, "SELECT hidden, last_utc, last_lat, last_lon, last_speed_kn, last_course, last_alt_ft "
                      "FROM favourite WHERE kind = 'plane'") == [(1, None, None, None, None, None, None)]
    row = next(row for row in (await favs.answer())["items"] if row["id"] == PLANE)
    assert row["state"] == "hidden" and row["kept"] == 0
    assert all(row[key] is None for key in ("lat", "lon", "seen", "near", "speed_kn", "since", "moving"))
    assert messages[-1]["starred"] == [SHIP] and favs.starred() == [SHIP]
    assert favs.object_field(PLANE) == {"starred": True, "can": True,
                                        "why": favourites_module.HIDDEN_STARRED_WORDS}
    raw = b"".join(file.read_bytes() for file in (path, path.parent / "favourites.sqlite-wal",
                                                  path.parent / "favourites.sqlite-shm") if file.exists())
    for double in _doubles(lats + [50.9]):
        assert double not in raw
    # While hidden, nothing is kept: not by see(), not by a flush.
    favs.see([plane(lat=51.5, ts=NOW + 2000)])
    await favs.flush()
    assert forgotten == [PLANE]
    assert rows(home, "SELECT count(*) FROM point")[0][0] == 1      # the ship's only
    # Shown again: recording starts afresh; nothing old comes back.
    favs.source_.hidden_ids.discard(PLANE)
    favs.see([plane(lat=52.0, ts=NOW + 3000)])
    row = next(row for row in (await favs.answer())["items"] if row["id"] == PLANE)
    assert row["state"] == "live" and row["kept"] == 1 and row["since"] == int(NOW) + 3000
    assert favs.starred() == [SHIP, PLANE]
    await favs.close()


async def test_the_sweep_and_the_list_apply_the_rule_without_new_reports(home):
    favs = make(home)
    await favs.start()
    await star(favs, plane(ts=NOW))
    favs.source_.hidden_ids.add(PLANE)
    await favs.sweep()
    assert favs.starred() == []
    favs.source_.hidden_ids.discard(PLANE)
    await favs.sweep()
    assert favs.starred() == [PLANE]
    favs.source_.hidden_ids.add(PLANE)
    assert (await favs.answer())["items"][0]["state"] == "hidden"
    await favs.close()


async def test_a_write_already_queued_cannot_bring_a_hidden_planes_points_back(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    await star(favs, plane(ts=NOW))
    favs.see([plane(lat=51.0, ts=NOW + 60), ship(lat=10.5, ts=NOW + 600)])
    real = favs.store.write

    def locked(*args):
        raise sqlite3.OperationalError("database is locked")
    favs.store.write = locked
    await favs.flush()                                              # failed: the points wait again
    assert {p[0] for p in favs.pending_for_tests()} == {"ship", "plane"}
    favs.source_.hidden_ids.add(PLANE)
    favs.check_hidden()
    await until(lambda: not favs._favs[PLANE].purge_due)
    favs.store.write = real
    await favs.flush()
    assert rows(home, "SELECT count(*) FROM point WHERE fav = (SELECT fav FROM favourite WHERE kind = 'plane')") \
        == [(0,)]
    assert rows(home, "SELECT last_utc FROM favourite WHERE kind = 'plane'") == [(None,)]
    assert rows(home, "SELECT count(*) FROM point")[0][0] == 2      # the ship's two
    await favs.close()


async def test_a_purge_still_due_is_done_at_close(home):
    favs = make(home)
    await favs.start()
    await star(favs, plane(ts=NOW))
    favs.see([plane(lat=51.0, ts=NOW + 60)])
    await favs.flush()
    real, calls = favs.store.purge, []

    def locked_once(*args):
        calls.append(1)
        if len(calls) == 1:
            raise sqlite3.OperationalError("database is locked")
        return real(*args)
    favs.store.purge = locked_once
    favs.source_.hidden_ids.add(PLANE)
    favs.see([plane(lat=52.0, ts=NOW + 120)])
    await until(lambda: calls == [1])
    await asyncio.sleep(0.05)
    assert favs._favs[PLANE].purge_due                              # failed; the sweep has not come yet
    await favs.close()                                              # the app ends before it does
    assert len(calls) == 2
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]
    assert rows(home, "SELECT hidden, last_utc FROM favourite") == [(1, None)]
    again = make(home)
    await again.start()
    row = (await again.answer())["items"][0]
    assert (row["state"], row["lat"], row["kept"]) == ("hidden", None, 0)
    await again.close()


async def test_a_reader_holding_the_log_makes_the_purge_try_again(home):
    favs = make(home)
    await favs.start()
    lat = 50.987654321
    await star(favs, plane(lat=lat, ts=NOW))
    await favs.flush()
    folder = home / "favourites"
    reader = sqlite3.connect(folder / "favourites.sqlite", isolation_level=None)
    reader.execute("BEGIN")
    reader.execute("SELECT count(*) FROM point").fetchone()        # holds its view of the file: no TRUNCATE
    real, tried = favs.store.purge, []

    def purge(*args):
        try:
            return real(*args)
        except sqlite3.Error as error:
            tried.append(str(error))
            raise
    favs.store.purge = purge
    favs.source_.hidden_ids.add(PLANE)
    favs.check_hidden()
    await until(lambda: tried, 15)                                  # (after the file's 5 s wait for the reader)
    await asyncio.sleep(0.05)
    assert "busy" in tried[0] and favs._favs[PLANE].purge_due       # the log was not emptied: tried again
    reader.execute("COMMIT")
    reader.close()
    await favs.sweep()
    assert not favs._favs[PLANE].purge_due
    raw = b"".join(path.read_bytes() for path in folder.iterdir() if path.name.startswith("favourites.sqlite"))
    assert struct.pack(">d", lat) not in raw
    await favs.close()


async def test_nothing_is_started_once_closing(home):
    favs = make(home)
    await favs.start()
    await star(favs, plane(ts=NOW))
    await favs.close()
    favs.see([plane(lat=51.0, ts=NOW + 60)])
    assert favs.pending_for_tests() == []
    favs.source_.hidden_ids.add(PLANE)
    await favs.sweep()                                              # no job on the shut worker, no error
    favs.check_hidden()
    favs._hide(favs._favs[PLANE])                                   # its purge is not started either
    assert favs._tasks == set()
    await favs.flush()
    assert (await favs.unstar(PLANE))[0] == 500                     # refused as a locked file would be


async def test_failing_writes_are_not_tried_at_every_update(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    calls = []

    def locked(*args):
        calls.append(1)
        raise sqlite3.OperationalError("database is locked")
    favs.store.write = locked
    for n in range(600):
        favs.see([ship(lat=10 + n / 100, ts=NOW + 60 * (n + 1))])
        if n % 50 == 0:
            await asyncio.sleep(0)
    await asyncio.sleep(0.1)
    before = len(calls)
    assert before >= 1 and favs.unsaved
    for n in range(600, 640):
        favs.see([ship(lat=10 + n / 100, ts=NOW + 60 * (n + 1))])
        await asyncio.sleep(0.01)
    assert len(calls) == before                                     # the sweep tries again, every minute
    await favs.close()


async def test_a_file_locked_at_the_start_is_read_again(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    await favs.flush()
    await favs.close()
    for later in ("sweep", "star"):
        again = make(home)
        real, calls = again.store.open, []

        def locked_once(*args, real=real, calls=calls):
            calls.append(1)
            if len(calls) == 1:
                raise sqlite3.OperationalError("database is locked")
            return real(*args)
        again.store.open = locked_once
        await again.start()
        assert again._favs == {} and (await again.answer())["problem"] == "unsaved"
        if later == "sweep":
            await again.sweep()
            assert set(again._favs) == {SHIP}
            assert (await again.answer())["problem"] is None
        else:
            assert (await star(again, plane(ts=NOW)))[0] == 201
            assert set(again._favs) == {SHIP, PLANE}
        assert again.counts_for_tests()[SHIP] == (1, int(NOW))
        await again.close()
        if later == "star":
            assert rows(home, "SELECT count(*) FROM favourite") == [(2,)]


async def test_recording_does_not_change_when_a_favourite_was_edited(home):
    clock = [NOW]
    favs = make(home, clock=lambda: clock[0])
    await favs.start()
    await star(favs, ship(ts=NOW))
    clock[0] = NOW + 600
    favs.see([ship(lat=10.5, ts=NOW + 600)])
    await favs.flush()
    assert rows(home, "SELECT changed_utc, last_utc FROM favourite") == [(int(NOW), int(NOW) + 600)]
    clock[0] = NOW + 1200
    favs.see([ship(lat=11.0, ts=NOW + 1200, name="TEST SHIP RENAMED")])
    await favs.flush()
    assert rows(home, "SELECT changed_utc, name FROM favourite") == [(int(NOW) + 1200, "TEST SHIP RENAMED")]
    await favs.close()


async def test_copies_set_aside_go_with_clear_a_purge_and_the_year(home):
    folder = home / "favourites"
    folder.mkdir()
    made_up = b"this is no database at all, only made-up words" * 100

    def broken(name):
        (folder / name).write_bytes(made_up)
        return folder / name
    aside = lambda: sorted(path.name for path in folder.iterdir() if path.name.startswith("favourites-broken-"))
    broken("favourites.sqlite")
    clock = [NOW]
    favs = make(home, clock=lambda: clock[0])
    await favs.start()
    assert len(aside()) == 1
    await star(favs, ship(ts=NOW))
    assert await favs.clear() is True
    assert aside() == []                                            # Clear deletes them too
    broken("favourites-broken-20270101T000000Z.sqlite")
    broken("favourites-broken-20270101T000000Z.sqlite-wal")
    await star(favs, plane(ts=NOW))
    favs.source_.hidden_ids.add(PLANE)
    favs.check_hidden()
    await until(lambda: not favs._favs[PLANE].purge_due)
    assert aside() == []                                            # and a hidden plane's purge
    old = broken("favourites-broken-20250101T000000Z.sqlite")
    young = broken("favourites-broken-20270102T000000Z.sqlite")
    os.utime(old, (NOW - 400 * 86400, NOW - 400 * 86400))
    os.utime(young, (NOW - 10 * 86400, NOW - 10 * 86400))
    favs._trimmed_at = NOW - 3601
    await favs.sweep()
    assert aside() == ["favourites-broken-20270102T000000Z.sqlite"]  # older than the year: gone
    await favs.close()


async def test_clear_tells_the_windows(home):
    favs = make(home)
    await favs.start()
    await star(favs, ship(ts=NOW))
    rev = favs.rev
    assert await favs.clear() is True
    assert favs.rev == rev + 1
    await favs.close()


async def test_leftover_points_of_a_hidden_plane_go_at_opening(home):
    favs = make(home)
    await favs.start()
    await star(favs, plane(ts=NOW))
    await favs.flush()
    await favs.close()
    # As a crash between the two writes would leave it: marked hidden, its points still there.
    db = sqlite3.connect(home / "favourites" / "favourites.sqlite")
    db.execute("UPDATE favourite SET hidden = 1")
    db.commit()
    db.close()
    assert rows(home, "SELECT count(*) FROM point") == [(1,)]
    again = make(home)
    await again.start()
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]
    assert (await again.answer())["items"][0]["state"] == "hidden"
    await again.close()


# ------------------------------------------------------------ the list


async def test_the_states_and_near(home):
    layers = {"ships": True, "planes": True}
    places = open_places(home, "fake")
    favs = make(home, places=places, layers=layers)
    await favs.start()
    await star(favs, ship(lat=51.93, lon=4.29, speed=0.2, ts=NOW))          # by Testhaven, stopped
    await star(favs, ship(SHIP2, lat=0.0, lon=-30.0, ts=NOW))               # mid-ocean, moving
    answer = await favs.answer()
    assert answer["most"] == 200 and answer["keep_days"] == 365
    first, second = answer["items"]
    assert (first["state"], first["moving"], first["near"]) == ("live", False, "Testhaven")
    assert (second["state"], second["moving"], second["near"]) == ("live", True, None)
    del favs.world_.items[SHIP]
    assert (await favs.answer())["items"][0]["state"] == "away"
    layers["ships"] = False
    row = (await favs.answer())["items"][0]
    assert (row["state"], row["lat"], row["seen"]) == ("off", 51.93, int(NOW))
    await favs.clear()
    assert (await favs.answer())["items"][0]["state"] == "none"
    await favs.close()


# ------------------------------------------------------------ through the engine


def page(client, write=True) -> dict:
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


async def fleet_in(client, kind):
    engine = client.engine
    await client.post("/api/layers", json={"ships": True, "planes": True})
    await until(lambda: any(item[1] == kind for item in engine.world.items.values()), 10)


def pick(engine, kind, hidden=False):
    owners = {source.id: source for source in engine.sources}
    for object_id, item in engine.world.items.items():
        if item[1] != kind or item[9] is None or "~" in object_id:
            continue
        source = owners[engine.world.owner(object_id)]
        if source.hidden(object_id) == hidden:
            return object_id
    raise AssertionError("none found")


async def test_routes_object_field_message_and_clear(start, home):
    client = await start(source="fake")
    await fleet_in(client, 0)
    await fleet_in(client, 1)
    engine = client.engine
    ws = await open_ws(client)
    first = await next_message(ws, "favourites")
    assert first == {"t": "favourites", "rev": 0, "starred": []}
    ship_id, plane_id = pick(engine, 0), pick(engine, 1)
    # The page's routes only.
    assert (await client.post("/api/favourites", json={"id": ship_id})).status == 403
    reply = await client.post("/api/favourites", json={"id": ship_id}, headers=page(client))
    assert reply.status == 201
    body = await reply.json()
    assert [row["id"] for row in body["items"]] == [ship_id] and body["items"][0]["state"] == "live"
    assert (await next_message(ws, "favourites"))["starred"] == [ship_id]
    assert (await client.post("/api/favourites", json={"id": "s:12x"}, headers=page(client))).status == 400
    assert (await client.post("/api/favourites", json={"id": "s:999999999"}, headers=page(client))).status == 404
    reply = await client.post("/api/favourites", json={"id": "p:~abc123"}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, NO_ADDRESS_WORDS)
    # The always hidden made-up plane, once it is held.
    await until(lambda: "p:000b1d" in engine.world.items, 20)
    reply = await client.post("/api/favourites", json={"id": "p:000b1d"}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, HIDDEN_WORDS)
    detail = await (await client.get(f"/api/object/{ship_id}")).json()
    assert detail["favourite"] == {"starred": True, "can": True, "why": None}
    assert (await client.post("/api/favourites", json={"id": plane_id}, headers=page(client))).status == 201
    # Hidden through the test route: the list says so, with no time and no place.
    listed = await (await client.post("/api/test/favourites", json={"hide": plane_id})).json()
    row = next(row for row in listed["items"] if row["id"] == plane_id)
    assert row["state"] == "hidden" and row["lat"] is None and row["seen"] is None
    detail = await (await client.get(f"/api/object/{plane_id}")).json()
    assert detail["favourite"]["starred"] is True and detail["favourite"]["why"]
    await client.post("/api/test/favourites", json={"show": plane_id})
    # Out of range (the made-up ship taken out of the picture): its last place, then back.
    listed = await (await client.post("/api/test/favourites", json={"drop": ship_id})).json()
    row = next(row for row in listed["items"] if row["id"] == ship_id)
    assert row["state"] == "away" and row["lat"] is not None and row["seen"] is not None
    assert ship_id not in engine.world.items
    await asyncio.sleep(1.5)
    assert ship_id not in engine.world.items                        # its reports are not sent on
    assert (await client.post("/api/test/favourites", json={"back": ship_id})).status == 200
    assert (await client.post("/api/test/favourites", json={"back": ship_id})).status == 400
    assert (await client.post("/api/test/favourites", json={"drop": "s:999999999"})).status == 400
    # Positions kept, then cleared in Settings, Data.
    await asyncio.sleep(1.0)
    listed = await (await client.post("/api/test/favourites", json={"flush": True})).json()
    assert next(row for row in listed["items"] if row["id"] == ship_id)["kept"] >= 1
    storage = await (await client.get("/api/storage", headers=page(client, write=False))).json()
    part = next(part for part in storage["parts"] if part["id"] == "favourites")
    assert part["clear"] is True and part["bytes"] > 0
    before = part["bytes"]
    reply = await client.post("/api/storage/clear", json={"what": "favourites"}, headers=page(client))
    assert reply.status == 200
    after = next(part for part in (await reply.json())["parts"] if part["id"] == "favourites")["bytes"]
    assert after <= before
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]
    assert rows(home, "SELECT count(*) FROM favourite WHERE last_utc IS NOT NULL") == [(0,)]
    listed = await (await client.get("/api/favourites", headers=page(client, write=False))).json()
    assert {row["id"] for row in listed["items"]} == {ship_id, plane_id}
    # The camera lists are still refused while Cameras is on.
    await client.post("/api/layers", json={"cameras": True})
    reply = await client.post("/api/storage/clear", json={"what": "camera-lists"}, headers=page(client))
    assert reply.status == 409
    # Removing one deletes it and its points.
    reply = await client.delete(f"/api/favourites/{ship_id}", headers=page(client))
    assert reply.status == 200 and [row["id"] for row in (await reply.json())["items"]] == [plane_id]
    assert (await client.delete(f"/api/favourites/{ship_id}", headers=page(client))).status == 404
    await ws.close()


async def test_the_test_route_is_fake_only_and_clear_without_a_file(start, home):
    client = await start(source="none")
    assert (await client.post("/api/test/favourites", json={"flush": True})).status in (404, 405)
    reply = await client.post("/api/storage/clear", json={"what": "favourites"}, headers=page(client))
    assert reply.status == 200
    assert not (home / "favourites").exists()


async def test_the_fake_plane_000b1d_is_refused_when_held(start):
    client = await start(source="fake")
    await fleet_in(client, 1)
    engine = client.engine
    hidden_id = pick(engine, 1, hidden=True)
    reply = await client.post("/api/favourites", json={"id": hidden_id}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, HIDDEN_WORDS)
    detail = await (await client.get(f"/api/object/{hidden_id}")).json()
    assert detail["favourite"] == {"starred": False, "can": False, "why": HIDDEN_WORDS}
    assert not (engine.home / "favourites").exists()


async def test_a_favourite_never_makes_a_feed_ask_anything(home):
    """Starring, recording, writing, the sweep, the list and removing ask the feed only what it holds (hidden,
    facts): any call that would fetch is counted here (an error raised would be swallowed by the app)."""
    asked = []

    class Counting(StubSource):
        def owner_never(self, *args, **kwargs):
            asked.append(args)
        describe = lookup = set_follow = set_view = start = owner_never

        def hidden(self, object_id):
            asked.append(("hidden",))
            return super().hidden(object_id)

        def facts(self, object_id):
            asked.append(("facts",))
            return super().facts(object_id)
    favs = make(home, source=Counting())
    await favs.start()
    await star(favs, ship(ts=NOW))
    await star(favs, plane(ts=NOW))
    favs.see([ship(lat=10.5, ts=NOW + 600), plane(lat=51.0, ts=NOW + 600)])
    await favs.flush()
    await favs.sweep()
    await favs.answer()
    favs.object_field(PLANE)
    await favs.unstar(SHIP)
    await favs.close()
    assert asked and {call[0] for call in asked} <= {"hidden", "facts"}, asked
