"""Favourites, part 1b (docs/ARCHITECTURE.md, "Favourites (part 1b): export and import"): the file's format,
Export (the hiding rule first), Import (strict checks, the merge rules, the year and the caps, one transaction),
the routes, and the Save and Open boxes handed from the window to the engine.

No real Save or Open box is ever opened: the engine is given stand-ins. Every ship and plane is made up (MMSIs
"999...", planes "000f.."), every folder a test folder.
"""

import asyncio
import gzip
import json
import sqlite3
import sys
import threading
import types

import pytest

import engine.shell
import run
from engine.favourites import (FILE_BOX_WORDS, NOT_IMPORTED_WORDS, NOTHING_TO_EXPORT_WORDS, exchange,
                               imported_words, too_many_words)
from engine.favourites import store as store_module
from engine.favourites.exchange import NEWER_FILE_WORDS, NOT_A_FILE_WORDS, TOO_BIG_WORDS, UNREADABLE_WORDS, Refused
from test_favourites import NOW, PLANE, SHIP, SHIP2, fleet_in, make, page, pick, plane, rows, ship, star, until

PLANE2 = "p:000f02"
DAY = 86400


async def recorded(favs, item_of, oid, steps, every=120):
    """`steps` more positions of one favourite (after the one kept when it was starred, at NOW), far enough
    apart in time and place to be kept, then written. The last is at most 600 s after NOW."""
    for step in range(1, steps + 1):
        favs.see([item_of(oid, lat=10.0 + step * 0.01, ts=NOW + step * every)])
    await favs.flush()


def read_export(path) -> dict:
    return json.loads(gzip.decompress(path.read_bytes()).decode("utf-8"))


def write_doc(path, doc, packed=True) -> None:
    text = json.dumps(doc).encode("utf-8")
    path.write_bytes(gzip.compress(text) if packed else text)


def one_fav(kind="ship", ident="999000001", points=(), hidden=False, changed=int(NOW) - DAY, added=int(NOW) - 2 * DAY,
            name="TEST SHIP ONE", last=None, **facts):
    fav = {"kind": kind, "ident": ident, "name": name, "imo": None, "callsign": None, "registration": None,
           "type": None, "added_utc": added, "changed_utc": changed, "hidden": hidden, "last": last,
           "points": [list(point) for point in points]}
    fav.update(facts)
    return fav


def doc_of(*favourites, version=exchange.FORMAT) -> dict:
    return {"what": exchange.WHAT, "format": version, "store_id": "0" * 32, "written_by": "0.0.9",
            "exported_utc": int(NOW) - 60, "favourites": list(favourites)}


def point(t, lat=10.0, lon=20.0, speed=12.0, course=90.0, alt=None):
    return [int(t), lat, lon, speed, course, alt]


# ------------------------------------------------------------ export


async def test_export_holds_everything_and_a_hidden_plane_only_as_hidden(home, tmp_path):
    favs = make(home)
    await favs.start()
    assert favs.export_refusal() == (409, NOTHING_TO_EXPORT_WORDS)
    assert (await star(favs, ship()))[0] == 201
    assert (await star(favs, plane()))[0] == 201
    assert (await star(favs, plane(PLANE2, name="QXT202")))[0] == 201
    await recorded(favs, ship, SHIP, 4)
    await recorded(favs, plane, PLANE, 3, every=60)
    await recorded(favs, lambda oid, **k: plane(oid, name="QXT202", **k), PLANE2, 3, every=60)
    assert rows(home, "SELECT count(*) FROM point WHERE fav = (SELECT fav FROM favourite WHERE ident = '000f02')")[0][0] > 0
    # PLANE2 becomes hidden at its owner's request.
    favs.source_.hidden_ids.add(PLANE2)
    favs.check_hidden()
    assert favs.export_refusal() is None
    target = tmp_path / "out" / "favourites.json.gz"
    target.parent.mkdir()
    status, answer = await favs.export_to(target)
    assert status == 200
    doc = read_export(target)
    assert set(doc) == {"what", "format", "store_id", "written_by", "exported_utc", "favourites"}
    assert doc["what"] == "Planeteer - MAATS favourites" and doc["format"] == 1
    assert doc["store_id"] == dict(rows(home, "SELECT key, value FROM meta"))["store_id"]
    assert doc["written_by"] == "0.0.1" and doc["exported_utc"] == int(NOW)
    by_ident = {fav["ident"]: fav for fav in doc["favourites"]}
    assert set(by_ident) == {"999000001", "000f01", "000f02"}
    one = by_ident["999000001"]
    assert one["kind"] == "ship" and one["name"] == "TEST SHIP ONE" and one["imo"] == "1111117"
    assert type(one["added_utc"]) is int and type(one["changed_utc"]) is int and one["hidden"] is False
    stored = rows(home, "SELECT t, lat, lon, speed_kn, course, alt_ft FROM point WHERE fav = "
                        "(SELECT fav FROM favourite WHERE ident = '999000001') ORDER BY t")
    assert [tuple(p) for p in one["points"]] == stored and len(stored) == 5
    assert one["last"]["utc"] >= stored[-1][0]
    assert by_ident["000f01"]["callsign"] == "QXT101" and by_ident["000f01"]["points"][0][5] == 31000
    # The hidden plane: nothing but what keeps it hidden.
    hidden = by_ident["000f02"]
    assert hidden == {"kind": "plane", "ident": "000f02", "name": None, "imo": None, "callsign": None,
                      "registration": None, "type": None, "added_utc": hidden["added_utc"],
                      "changed_utc": hidden["changed_utc"], "hidden": True, "last": None, "points": []}
    assert answer == {"favourites": 3, "points": 9, "said": "Exported 3 favourites and 9 positions."}
    assert not list(target.parent.glob("*.part"))
    # The file says nothing of the hidden plane's name either.
    assert b"QXT202" not in gzip.decompress(target.read_bytes())
    # Every file written here can be read back.
    assert len(exchange.read_file(target, NOW).favourites) == 3
    await favs.close()


async def test_export_of_a_plane_the_feed_hides_now_carries_no_position(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, plane())
    await recorded(favs, plane, PLANE, 3, every=60)
    favs.source_.hidden_ids.add(PLANE)            # said now, not yet seen by the sweep
    status, _answer = await favs.export_to(tmp_path / "f.json.gz")
    assert status == 200
    [fav] = read_export(tmp_path / "f.json.gz")["favourites"]
    assert fav["hidden"] is True and fav["points"] == [] and fav["last"] is None and fav["callsign"] is None
    await favs.close()


async def test_export_that_cannot_be_written_says_so(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    status, answer = await favs.export_to(tmp_path / "no-such-folder" / "f.json.gz")
    assert status == 500 and "could not be saved there" in answer["error"]
    await favs.close()


async def test_export_of_a_file_locked_at_the_start_reads_it_first(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    await favs.close()
    again = make(home)
    real, calls = again.store.open, []

    def locked_once(*args):
        calls.append(1)
        if len(calls) == 1:
            raise sqlite3.OperationalError("database is locked")
        return real(*args)

    again.store.open = locked_once
    await again.start()
    assert again._favs == {} and again.export_refusal() is None
    status, answer = await again.export_to(tmp_path / "f.json.gz")
    assert status == 200 and answer["favourites"] == 1
    assert set(again._favs) == {SHIP}                      # and the list has it again
    await again.close()


# ------------------------------------------------------------ the file, checked


@pytest.mark.parametrize("change", [
    lambda d: d.update(what="something else"),
    lambda d: d.pop("store_id"),
    lambda d: d.update(extra=1),
    lambda d: d.update(format="1"),
    lambda d: d.update(format=0),
    lambda d: d.update(format=True),
    lambda d: d.update(store_id="not-hex"),
    lambda d: d.update(exported_utc=1.5),
    lambda d: d.update(favourites={}),
    lambda d: d["favourites"][0].update(kind="boat"),
    lambda d: d["favourites"][0].update(ident="~abc123", kind="plane"),
    lambda d: d["favourites"][0].update(ident="00F001", kind="plane"),
    lambda d: d["favourites"][0].update(ident="12345", kind="plane"),
    lambda d: d["favourites"][0].update(ident="1234567890"),
    lambda d: d["favourites"][0].update(ident="99900000a"),
    lambda d: d["favourites"][0].update(ident=999000001),
    lambda d: d["favourites"][0].update(added_utc="1800000000"),
    lambda d: d["favourites"][0].update(changed_utc=True),
    lambda d: d["favourites"][0].update(changed_utc=int(NOW) + 5 * DAY),
    lambda d: d["favourites"][0].update(hidden=0),
    lambda d: d["favourites"][0].update(name="x" * 121),
    lambda d: d["favourites"][0].update(name="bad\x07name"),
    lambda d: d["favourites"][0].update(imo=1111117),
    lambda d: d["favourites"][0].pop("type"),
    lambda d: d["favourites"][0].update(more=1),
    lambda d: d["favourites"][0].update(points=[[int(NOW), 91.0, 20.0, None, None, None]]),
    lambda d: d["favourites"][0].update(points=[[int(NOW), 10.0, 181.0, None, None, None]]),
    lambda d: d["favourites"][0].update(points=[[int(NOW), 10.0, 20.0, None, None]]),
    lambda d: d["favourites"][0].update(points=[[float(NOW), 10.0, 20.0, None, None, None]]),
    lambda d: d["favourites"][0].update(points=[[int(NOW), "10", 20.0, None, None, None]]),
    lambda d: d["favourites"][0].update(points=[[int(NOW), 10.0, 20.0, None, None, 1.5]]),
    lambda d: d["favourites"][0].update(points={"t": 1}),
    lambda d: d["favourites"][0].update(last={"utc": int(NOW), "lat": 10.0}),
    lambda d: d["favourites"].append(dict(d["favourites"][0])),          # the same key twice
])
def test_a_file_not_as_the_format_says_is_refused(tmp_path, change):
    doc = doc_of(one_fav(points=[point(NOW - 600)]))
    change(doc)
    write_doc(tmp_path / "f.json.gz", doc)
    with pytest.raises(Refused) as refused:
        exchange.read_file(tmp_path / "f.json.gz", NOW)
    assert refused.value.words == NOT_A_FILE_WORDS


def test_the_file_itself_is_checked_first(tmp_path, monkeypatch):
    good = doc_of(one_fav(points=[point(NOW - 600)]))
    # Plain JSON is read too.
    write_doc(tmp_path / "plain.json", good, packed=False)
    assert exchange.read_file(tmp_path / "plain.json", NOW).favourites[0].ident == "999000001"
    cases = {
        "missing.json.gz": UNREADABLE_WORDS,
        "garbage.json.gz": NOT_A_FILE_WORDS,
        "broken-gzip.json.gz": NOT_A_FILE_WORDS,
        "nan.json": NOT_A_FILE_WORDS,
        "newer.json.gz": NEWER_FILE_WORDS,
    }
    (tmp_path / "garbage.json.gz").write_bytes(b"\x00\x01 not json at all")
    (tmp_path / "broken-gzip.json.gz").write_bytes(gzip.compress(b'{"what": 1}')[:12])
    (tmp_path / "nan.json").write_text(json.dumps(good).replace("12.0", "NaN"), encoding="utf-8")
    write_doc(tmp_path / "newer.json.gz", doc_of(one_fav(), version=exchange.FORMAT + 1) | {"new_thing": 1})
    for name, words in cases.items():
        with pytest.raises(Refused) as refused:
            exchange.read_file(tmp_path / name, NOW)
        assert refused.value.words == words, name
    # Too big on disk, and too big once unpacked (a small file that unpacks to a great deal).
    write_doc(tmp_path / "good.json.gz", good)
    monkeypatch.setattr(exchange, "FILE_MOST_BYTES", 50)
    with pytest.raises(Refused) as refused:
        exchange.read_file(tmp_path / "good.json.gz", NOW)
    assert refused.value.words == TOO_BIG_WORDS
    monkeypatch.setattr(exchange, "FILE_MOST_BYTES", 64 * 1024 * 1024)
    monkeypatch.setattr(exchange, "JSON_MOST_BYTES", 1024 * 1024)
    (tmp_path / "bomb.json.gz").write_bytes(gzip.compress(b" " * (3 * 1024 * 1024)))
    with pytest.raises(Refused) as refused:
        exchange.read_file(tmp_path / "bomb.json.gz", NOW)
    assert refused.value.words == TOO_BIG_WORDS


def test_a_hidden_favourite_in_a_file_comes_with_no_position(tmp_path):
    doc = doc_of(one_fav("plane", "000f01", points=[point(NOW - 600)], hidden=True, name="QXT101",
                         last={"utc": int(NOW) - 600, "lat": 1.0, "lon": 2.0, "speed_kn": None, "course": None,
                               "alt_ft": None}))
    write_doc(tmp_path / "f.json.gz", doc)
    [fav] = exchange.read_file(tmp_path / "f.json.gz", NOW).favourites
    assert fav.hidden and fav.points == [] and fav.last is None


# ------------------------------------------------------------ import and the merge rules


async def test_a_round_trip_and_importing_twice(home, tmp_path, monkeypatch):
    first = make(home)
    await first.start()
    await star(first, ship())
    await star(first, plane())
    await recorded(first, ship, SHIP, 5)
    await recorded(first, plane, PLANE, 2, every=60)
    await first.export_to(tmp_path / "f.json.gz")
    await first.close()
    other = tmp_path / "other"
    other.mkdir()
    second = make(other)
    await second.start()
    assert second.import_refusal() is None
    status, answer = await second.import_from(tmp_path / "f.json.gz")
    assert status == 200
    assert answer == {"added": 2, "updated": 0, "points": 9,
                      "said": "Added 2 favourites, updated 0, 9 positions added."}
    listed = {row["id"]: row for row in (await second.answer())["items"]}
    assert set(listed) == {SHIP, PLANE} and listed[SHIP]["kept"] == 6 and listed[SHIP]["state"] == "away"
    assert listed[SHIP]["name"] == "TEST SHIP ONE" and listed[SHIP]["seen"] is not None
    assert rows(other, "SELECT ident, added_utc, changed_utc FROM favourite ORDER BY ident") == \
        rows(home, "SELECT ident, added_utc, changed_utc FROM favourite ORDER BY ident")
    assert rows(other, "SELECT t, lat, lon FROM point ORDER BY t") == rows(home, "SELECT t, lat, lon FROM point ORDER BY t")
    # The store_id of each file stays its own.
    assert dict(rows(other, "SELECT key, value FROM meta"))["store_id"] != \
        dict(rows(home, "SELECT key, value FROM meta"))["store_id"]
    status, answer = await second.import_from(tmp_path / "f.json.gz")
    assert (status, answer["said"]) == (200, "Nothing new: everything in the file was already in your Favourites.")
    # After an import the recorder goes on from the newest position held.
    second.see([ship(lat=11.0, ts=NOW + 500)])               # not newer than the newest held: not kept
    assert second.pending_for_tests() == []
    second.see([ship(lat=11.0, ts=NOW + 700)])
    assert second.pending_for_tests()[-1][2] == int(NOW) + 700
    await second.close()


async def test_the_merge_rules(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship(name="OLD NAME", lat=10.0, ts=NOW - 3000))
    await star(favs, ship(SHIP2, name="KEEP NAME", lat=30.0, ts=NOW - 3000))
    favs.see([ship(name="OLD NAME", lat=10.5, ts=NOW - 2000)])
    await favs.flush()
    ours = dict(rows(home, "SELECT ident, changed_utc FROM favourite"))
    added_ours = dict(rows(home, "SELECT ident, added_utc FROM favourite"))
    doc = doc_of(
        # Newer: its name and facts win; a point on the same t keeps ours; the others are added.
        one_fav(ident="999000001", name="NEW NAME", imo="7654321", changed=ours["999000001"] + 10,
                added=added_ours["999000001"] - DAY,
                points=[point(NOW - 3000, lat=55.5), point(NOW - 1000, lat=12.0), point(NOW - 500, lat=12.5)]),
        # Older: ours stays; its point is added, but not as the last position (ours is newer).
        one_fav(ident="999000002", name="OTHER NAME", changed=ours["999000002"] - 10,
                points=[point(NOW - 5000, lat=29.0)]),
        # New.
        one_fav(ident="999000003", name="TEST SHIP THREE", points=[point(NOW - 4000, lat=40.0)],
                last={"utc": int(NOW) - 100, "lat": 40.5, "lon": 20.0, "speed_kn": 3.0, "course": None,
                      "alt_ft": None}))
    write_doc(tmp_path / "f.json.gz", doc)
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert status == 200
    assert answer == {"added": 1, "updated": 2, "points": 4, "said": imported_words(1, 2, 4)}
    assert answer["said"] == "Added 1 favourite, updated 2, 4 positions added."
    found = {ident: (name, imo, added, changed) for ident, name, imo, added, changed in
             rows(home, "SELECT ident, name, imo, added_utc, changed_utc FROM favourite")}
    assert found["999000001"] == ("NEW NAME", "7654321", added_ours["999000001"] - DAY, ours["999000001"] + 10)
    assert found["999000002"][0] == "KEEP NAME" and found["999000002"][3] == ours["999000002"]
    assert found["999000003"][0] == "TEST SHIP THREE"
    one = rows(home, "SELECT t, lat FROM point WHERE fav = (SELECT fav FROM favourite WHERE ident = '999000001') "
                     "ORDER BY t")
    assert one == [(int(NOW) - 3000, 10.0), (int(NOW) - 2000, 10.5), (int(NOW) - 1000, 12.0), (int(NOW) - 500, 12.5)]
    lasts = {ident: (t, lat) for ident, t, lat in rows(home, "SELECT ident, last_utc, last_lat FROM favourite")}
    assert lasts["999000001"] == (int(NOW) - 500, 12.5)        # the newest point
    assert lasts["999000002"] == (int(NOW) - 3000, 30.0)       # ours was newer than the file's point
    assert lasts["999000003"] == (int(NOW) - 100, 40.5)        # the file's last position, newer than its point
    listed = {row["id"]: row for row in (await favs.answer())["items"]}
    assert listed["s:999000001"]["name"] == "NEW NAME" and listed["s:999000003"]["kept"] == 1
    await favs.close()


async def test_import_and_the_hiding_rule(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, plane())                                   # will be hidden here, then a file brings points
    await star(favs, plane(PLANE2, name="QXT202"))             # not hidden here; the file marks it hidden
    await recorded(favs, lambda oid, **k: plane(oid, name="QXT202", **k), PLANE2, 3, every=60)
    favs.source_.hidden_ids.add(PLANE)
    favs.check_hidden()
    await asyncio.sleep(0.2)
    favs.source_.hidden_ids.discard(PLANE)
    # Both out of range now (a plane held and not hidden by its feed here would be shown again at once, as in
    # part 1: recording starts afresh then).
    favs.world_.items.pop(PLANE)
    favs.world_.items.pop(PLANE2)
    favs.source_.hidden_ids.add("p:000f04")                     # the feed says this one is hidden now
    favs.world_.items["p:000f04"] = plane("p:000f04")
    doc = doc_of(
        one_fav("plane", "000f01", points=[point(NOW - 900, alt=30000)], changed=int(NOW) + 300, name="QXT101"),
        one_fav("plane", "000f02", hidden=True, changed=int(NOW) - 5 * DAY, name=None),
        one_fav("plane", "000f03", hidden=True, name=None),
        one_fav("plane", "000f04", points=[point(NOW - 800, alt=20000)], name="QXT404"))
    write_doc(tmp_path / "f.json.gz", doc)
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert status == 200 and answer["points"] == 0 and answer["added"] == 2
    hidden = dict(rows(home, "SELECT ident, hidden FROM favourite"))
    assert hidden == {"000f01": 1, "000f02": 1, "000f03": 1, "000f04": 1}
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]
    assert rows(home, "SELECT count(*) FROM favourite WHERE last_utc IS NOT NULL") == [(0,)]
    listed = {row["id"]: row for row in (await favs.answer())["items"]}
    for oid in (PLANE, PLANE2, "p:000f03", "p:000f04"):
        assert listed[oid]["state"] == "hidden" and listed[oid]["kept"] == 0 and listed[oid]["seen"] is None, oid
    assert favs.pending_for_tests() == []
    # The log was emptied into the file: no copy of PLANE2's positions stays in the -wal file.
    wal = home / "favourites" / "favourites.sqlite-wal"
    assert not wal.exists() or wal.stat().st_size == 0
    await favs.close()


async def test_import_keeps_the_year_and_the_caps(home, tmp_path, monkeypatch):
    monkeypatch.setattr(store_module, "POINTS_EACH_MOST", 3)
    favs = make(home)
    await favs.start()
    doc = doc_of(one_fav(points=[point(NOW - 400 * DAY), point(NOW + 3600)]
                         + [point(NOW - 1000 + step * 100, lat=10 + step) for step in range(5)]))
    write_doc(tmp_path / "f.json.gz", doc)
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert status == 200 and answer["added"] == 1 and answer["points"] == 5
    assert [t for (t,) in rows(home, "SELECT t FROM point ORDER BY t")] == [int(NOW) - 800, int(NOW) - 700,
                                                                            int(NOW) - 600]
    assert rows(home, "SELECT last_utc FROM favourite") == [(int(NOW) - 600,)]
    await favs.close()


async def test_too_many_favourites_imports_nothing(home, tmp_path, monkeypatch):
    monkeypatch.setattr(store_module, "FAVOURITES_MOST", 2)
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    write_doc(tmp_path / "f.json.gz", doc_of(one_fav(ident="999000002"), one_fav(ident="999000003")))
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert (status, answer) == (409, {"error": too_many_words(3)})
    assert rows(home, "SELECT ident FROM favourite") == [("999000001",)]
    await favs.close()


async def test_a_failed_import_changes_nothing(home, tmp_path, monkeypatch):
    favs = make(home)
    await favs.start()
    await star(favs, ship(name="OLD NAME"))
    await recorded(favs, ship, SHIP, 2)
    before_rows = rows(home, "SELECT * FROM favourite ORDER BY fav")
    before_points = rows(home, "SELECT * FROM point ORDER BY fav, t")
    before_answer = await favs.answer()
    write_doc(tmp_path / "f.json.gz", doc_of(
        one_fav(name="NEW NAME", changed=int(NOW) + 60, points=[point(NOW - 50, lat=33.0)]),
        one_fav(ident="999000002", points=[point(NOW - 40)])))

    def breaks(self, touched, vacuum=True):
        raise sqlite3.OperationalError("disk I/O error (made up)")

    real_caps = store_module.Store._caps
    monkeypatch.setattr(store_module.Store, "_caps", breaks)
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert (status, answer) == (500, {"error": NOT_IMPORTED_WORDS})
    assert rows(home, "SELECT * FROM favourite ORDER BY fav") == before_rows
    assert rows(home, "SELECT * FROM point ORDER BY fav, t") == before_points
    assert await favs.answer() == before_answer
    monkeypatch.setattr(store_module.Store, "_caps", real_caps)
    # And the next one works, from the same state.
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert status == 200 and answer["added"] == 1 and answer["updated"] == 1
    await favs.close()


async def test_a_newer_favourites_file_refuses_import_and_export(home, tmp_path):
    folder = home / "favourites"
    folder.mkdir()
    db = sqlite3.connect(folder / "favourites.sqlite")
    db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    db.execute(f"PRAGMA user_version = {store_module.SCHEMA + 1}")
    db.commit()
    db.close()
    favs = make(home)
    await favs.start()
    assert favs.import_refusal()[0] == 409 and "newer version" in favs.import_refusal()[1]
    assert favs.export_refusal()[0] == 409
    await favs.close()


# ------------------------------------------------------------ through the engine: the routes and the boxes


class StandInBoxes:
    """Save and Open boxes that answer at once (or wait for `release`): no real box is ever opened."""

    def __init__(self, save=None, open_=None, fail=False):
        self.paths = {"save": save, "open": open_}
        self.fail = fail
        self.asked = []
        self.release = None

    def _answer(self, which, *args):
        self.asked.append((which, *args))
        if self.release is not None:
            self.release.wait(10)
        if self.fail:
            raise OSError("made-up failure")
        path = self.paths[which]
        return (str(path),) if which == "open" and path is not None else (str(path) if path else None)

    def save(self, name, file_types):
        return self._answer("save", name, tuple(file_types))

    def open(self, file_types):
        return self._answer("open", tuple(file_types))


async def test_without_the_window_export_and_import_are_refused(start, home):
    client = await start(source="none")
    assert client.engine.file_boxes is None
    for route, which in (("export", "save"), ("import", "open")):
        assert (await client.post(f"/api/favourites/{route}", json={})).status == 403          # the page's only
        reply = await client.post(f"/api/favourites/{route}", json={}, headers=page(client))
        assert (reply.status, (await reply.json())["error"]) == (409, FILE_BOX_WORDS[which]["none"])
    assert FILE_BOX_WORDS["save"]["none"] == "Export is only available in the app's own window."
    reply = await client.post("/api/favourites/export", json={"path": "C:/x"}, headers=page(client))
    assert reply.status == 400
    assert not (home / "favourites").exists()


async def test_export_and_import_through_the_engines_boxes(start, home, tmp_path):
    client = await start(source="fake")
    await fleet_in(client, 0)
    engine = client.engine
    target = tmp_path / "chosen" / "mine.json.gz"
    target.parent.mkdir()
    boxes = StandInBoxes(save=target, open_=target)
    engine.use_file_boxes(boxes)
    reply = await client.post("/api/favourites/export", json={}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, NOTHING_TO_EXPORT_WORDS)
    assert boxes.asked == []                                   # refused before any box opened
    ship_id = pick(engine, 0)
    assert (await client.post("/api/favourites", json={"id": ship_id}, headers=page(client))).status == 201
    reply = await client.post("/api/favourites/export", json={}, headers=page(client))
    text = await reply.text()
    assert reply.status == 200 and str(tmp_path) not in text and "mine" not in text
    answer = json.loads(text)
    assert answer["favourites"] == 1 and answer["said"].startswith("Exported 1 favourite and ")
    which, name, file_types = boxes.asked[0]
    assert which == "save" and name.startswith("Planeteer-MAATS favourites ") and name.endswith(".json.gz")
    assert file_types == exchange.FILE_TYPES
    assert read_export(target)["favourites"][0]["ident"] == ship_id[2:]
    # Cancel.
    boxes.paths["save"] = None
    reply = await client.post("/api/favourites/export", json={}, headers=page(client))
    assert await reply.json() == {"cancelled": True, "said": FILE_BOX_WORDS["save"]["cancelled"]}
    # Import of that same file: nothing new.
    reply = await client.post("/api/favourites/import", json={}, headers=page(client))
    body = await reply.json()
    assert reply.status == 200 and body["added"] == 0 and body["said"].startswith(("Nothing new", "Added 0"))
    # A file that is no favourites file.
    target.write_bytes(b"not a favourites file")
    reply = await client.post("/api/favourites/import", json={}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (400, NOT_A_FILE_WORDS)
    # A box that fails.
    engine.use_file_boxes(StandInBoxes(fail=True))
    reply = await client.post("/api/favourites/import", json={}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (500, FILE_BOX_WORDS["open"]["failed"])
    # One box at a time.
    waiting = StandInBoxes(save=None)
    waiting.release = threading.Event()
    engine.use_file_boxes(waiting)
    first = asyncio.ensure_future(client.post("/api/favourites/export", json={}, headers=page(client)))
    while not waiting.asked:
        await asyncio.sleep(0.02)
    reply = await client.post("/api/favourites/import", json={}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, FILE_BOX_WORDS["busy"])
    waiting.release.set()
    assert (await (await first).json())["cancelled"] is True


async def test_the_fake_only_test_boxes(start, home):
    client = await start(source="fake")
    await fleet_in(client, 0)
    engine = client.engine
    assert (await client.post("/api/test/favourites", json={"boxes": {"save": "../out.json.gz"}})).status == 400
    assert (await client.post("/api/test/favourites", json={"boxes": {"save": "a/b"}})).status == 400
    assert (await client.post("/api/test/favourites", json={"boxes": {"print": "a"}})).status == 400
    reply = await client.post("/api/test/favourites", json={"boxes": {"save": "out.json.gz", "open": "out.json.gz"}})
    assert reply.status == 200
    assert (await client.post("/api/favourites", json={"id": pick(engine, 0)}, headers=page(client))).status == 201
    assert (await client.post("/api/favourites/export", json={}, headers=page(client))).status == 200
    assert (home / "test-boxes" / "out.json.gz").is_file()
    assert (await client.post("/api/test/favourites", json={"boxes": None})).status == 200
    reply = await client.post("/api/favourites/import", json={}, headers=page(client))
    assert reply.status == 409
    # Not there with any other source.
    other = await start(source="none")
    assert (await other.post("/api/test/favourites", json={"boxes": None})).status in (404, 405)


# ------------------------------------------------------------ the window hands its boxes to the engine


def test_the_shells_boxes_ask_pywebview_and_answer_one_path(monkeypatch):
    asked = []

    class Window:
        def create_file_dialog(self, dialog_type, **options):
            asked.append((dialog_type, options))
            return answers.pop(0)

    stand_in = types.SimpleNamespace(FileDialog=types.SimpleNamespace(SAVE=30, OPEN=10))
    monkeypatch.setitem(sys.modules, "webview", stand_in)
    boxes = engine.shell.FileBoxes(Window())
    answers = ["C:/made/up.json.gz", ("C:/made/up.json.gz",), None, ()]
    assert boxes.save("name.json.gz", exchange.FILE_TYPES) == "C:/made/up.json.gz"
    assert boxes.open(exchange.FILE_TYPES) == "C:/made/up.json.gz"
    assert boxes.save("name.json.gz", exchange.FILE_TYPES) is None
    assert boxes.open(exchange.FILE_TYPES) is None
    assert asked[0] == (30, {"save_filename": "name.json.gz", "file_types": exchange.FILE_TYPES})
    assert asked[1] == (10, {"allow_multiple": False, "file_types": exchange.FILE_TYPES})


def test_open_window_hands_the_window_over(monkeypatch):
    made = object()
    stand_in = types.SimpleNamespace(settings={}, create_window=lambda *a, **k: made, start=lambda **options: None)
    monkeypatch.setitem(sys.modules, "webview", stand_in)
    monkeypatch.setattr(engine.shell, "icon_path", lambda: None)
    handed = []
    engine.shell.open_window("http://127.0.0.1:1/?token=t", on_window=handed.append)
    assert handed == [made]


def test_run_gives_the_engine_the_windows_boxes(home, monkeypatch):
    window = object()
    engines = []
    real_engine = run.Engine
    monkeypatch.setattr(run, "Engine", lambda **k: engines.append(real_engine(**k)) or engines[-1])
    monkeypatch.setattr(engine.shell, "open_window",
                        lambda url, debug_port, on_minimised=None, on_window=None: on_window(window))
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    assert run.main() == 0
    boxes = engines[0].file_boxes
    assert isinstance(boxes, engine.shell.FileBoxes) and boxes.window is window


# ------------------------------------------------------------ found in review: races, hostile files, edges


def gate(favs):
    """Holds the next merge on the worker until `release` is set; `started` says it began."""
    started, release = threading.Event(), threading.Event()
    real = favs.store.merge

    def held(*args):
        started.set()
        release.wait(10)
        return real(*args)

    favs.store.merge = held
    return started, release


async def merging(favs, path):
    """An import whose merge has begun and waits for its release."""
    started, release = gate(favs)
    job = asyncio.ensure_future(favs.import_from(path))
    await until(started.is_set)
    return job, release


async def test_a_plane_hidden_while_an_import_runs_takes_no_position_from_it(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, plane())
    last = {"utc": int(NOW) + 300, "lat": 51.0, "lon": 6.0, "speed_kn": 400.0, "course": 10.0, "alt_ft": 30000}
    write_doc(tmp_path / "f.json.gz", doc_of(one_fav("plane", "000f01", name="QXT101", last=last,
                                                     points=[point(NOW + 300, lat=51.0, alt=30000)])))
    job, release = await merging(favs, tmp_path / "f.json.gz")
    favs.source_.hidden_ids.add(PLANE)                 # the feed hides it while the merge runs
    favs.see([plane(ts=NOW + 20)])
    release.set()
    assert (await job)[0] == 200
    fav = favs._favs[PLANE]
    await until(lambda: not fav.purge_due)            # its purge, queued behind the merge
    assert fav.hidden and fav.last is None and fav.ref is None
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]
    assert rows(home, "SELECT hidden, last_utc FROM favourite") == [(1, None)]
    # Shown again: recording starts from nothing, never from the position the file brought.
    favs.source_.hidden_ids.clear()
    favs.see([plane(ts=NOW + 60)])
    assert fav.last["last_utc"] == int(NOW) + 60
    await until(lambda: rows(home, "SELECT hidden FROM favourite") == [(0,)])
    await favs.flush()
    assert rows(home, "SELECT last_utc, last_lat FROM favourite") == [(int(NOW) + 60, 50.0)]
    await favs.close()


async def test_a_favourite_removed_while_an_import_runs_stays_removed(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    write_doc(tmp_path / "f.json.gz", doc_of(one_fav(points=[point(NOW - 300, lat=1.0)])))
    job, release = await merging(favs, tmp_path / "f.json.gz")
    removal = asyncio.ensure_future(favs.unstar(SHIP))
    await asyncio.sleep(0.1)
    release.set()
    assert await removal == (200, None) and (await job)[0] == 200
    assert SHIP not in favs._favs and (await favs.answer())["items"] == []
    assert rows(home, "SELECT count(*) FROM favourite") == [(0,)] and favs.store._ids == {}
    await favs.close()


async def test_clear_while_an_import_runs_leaves_no_position(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    favs.world_.items.clear()                           # out of range: the list shows its last position
    last = {"utc": int(NOW) + 300, "lat": 11.0, "lon": 21.0, "speed_kn": 1.0, "course": 10.0, "alt_ft": None}
    write_doc(tmp_path / "f.json.gz", doc_of(one_fav(last=last, points=[point(NOW + 300, lat=11.0, lon=21.0)])))
    job, release = await merging(favs, tmp_path / "f.json.gz")
    clearing = asyncio.ensure_future(favs.clear())
    await asyncio.sleep(0.1)
    release.set()
    assert await clearing is True and (await job)[0] == 200
    [row] = (await favs.answer())["items"]
    assert (row["seen"], row["lat"], row["lon"], row["kept"]) == (None, None, None, 0)
    assert rows(home, "SELECT last_utc FROM favourite") == [(None,)]
    assert rows(home, "SELECT count(*) FROM point") == [(0,)]
    await favs.close()


def test_a_damaged_packed_file_is_refused_in_plain_words(tmp_path):
    packed = bytearray(gzip.compress(json.dumps(doc_of(one_fav(points=[point(NOW - 60 * k) for k in range(1, 400)])))
                                     .encode("utf-8")))
    for at in range(20, 200):
        packed[at] ^= 0x5A                              # the header is right, the packed data is not
    (tmp_path / "f.json.gz").write_bytes(bytes(packed))
    with pytest.raises(Refused) as refused:
        exchange.read_file(tmp_path / "f.json.gz", NOW)
    assert refused.value.words == NOT_A_FILE_WORDS


def test_many_tiny_values_are_refused_before_they_are_read(tmp_path, monkeypatch):
    # "[],[],..." and "0,0,...": a few bytes each, far more memory each once read.
    (tmp_path / "lists.json.gz").write_bytes(gzip.compress(b"[" + b"[]," * 2_000_000 + b"[]]"))
    (tmp_path / "values.json.gz").write_bytes(gzip.compress(b"[" + b"0," * 7_000_000 + b"0]"))
    for name in ("lists.json.gz", "values.json.gz"):
        with pytest.raises(Refused) as refused:
            exchange.read_file(tmp_path / name, NOW)
        assert refused.value.words == TOO_BIG_WORDS, name
    # A real file of the most points there can be stays within the counts.
    assert exchange.BRACKETS_MOST >= store_module.POINTS_MOST + 4 * 200
    assert exchange.COMMAS_MOST >= 6 * store_module.POINTS_MOST
    # Memory running out while it is read is "too big" too, never an error the page cannot read.
    write_doc(tmp_path / "f.json.gz", doc_of(one_fav()))

    def no_memory(*args, **kwargs):
        raise MemoryError

    monkeypatch.setattr(exchange.json, "loads", no_memory)
    with pytest.raises(Refused) as refused:
        exchange.read_file(tmp_path / "f.json.gz", NOW)
    assert refused.value.words == TOO_BIG_WORDS


async def test_a_ship_marked_hidden_is_refused_and_keeps_its_positions(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    await recorded(favs, ship, SHIP, 2)
    write_doc(tmp_path / "f.json.gz", doc_of(one_fav(hidden=True, name=None, changed=int(NOW) + 60)))
    status, answer = await favs.import_from(tmp_path / "f.json.gz")
    assert (status, answer) == (400, {"error": NOT_A_FILE_WORDS})
    assert rows(home, "SELECT count(*) FROM point") == [(3,)]
    assert rows(home, "SELECT hidden FROM favourite") == [(0,)]
    await favs.close()


async def test_a_plane_marked_hidden_in_a_file_brings_no_name_or_fact(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, plane())
    favs.world_.items.clear()
    write_doc(tmp_path / "f.json.gz", doc_of(
        one_fav("plane", "000f01", hidden=True, name="SOMETHING ELSE", changed=int(NOW) + 60, callsign="ZZZ9")))
    assert (await favs.import_from(tmp_path / "f.json.gz"))[0] == 200
    assert rows(home, "SELECT hidden, name, callsign, registration FROM favourite") == [(1, "QXT101", "QXT101",
                                                                                         "QX-ABC")]
    await favs.close()


async def test_the_export_file_is_made_off_the_engines_loop(home, tmp_path, monkeypatch):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    threads = []
    real = exchange.document

    def spy(*args):
        threads.append(threading.current_thread())
        return real(*args)

    monkeypatch.setattr(exchange, "document", spy)
    assert (await favs.export_to(tmp_path / "f.json.gz"))[0] == 200
    assert threads and threading.main_thread() not in threads
    await favs.close()


async def test_an_export_can_always_be_imported_again_whatever_the_clocks_said(home, tmp_path):
    favs = make(home)
    await favs.start()
    await star(favs, ship())
    favs.see([ship(lat=10.5, ts=NOW + 3 * DAY)])        # a feed's clock three days ahead
    await favs.flush()
    await favs.close()
    # This PC's clock set ten days back since: the favourite seems added in the future.
    earlier = make(home, clock=lambda: NOW - 10 * DAY)
    await earlier.start()
    assert (await earlier.export_to(tmp_path / "f.json.gz"))[0] == 200
    [fav] = read_export(tmp_path / "f.json.gz")["favourites"]
    assert fav["last"] is None
    assert fav["added_utc"] == fav["changed_utc"] == int(NOW - 10 * DAY)
    assert exchange.read_file(tmp_path / "f.json.gz", NOW - 10 * DAY).favourites[0].ident == "999000001"
    await earlier.close()
