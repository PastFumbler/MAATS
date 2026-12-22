"""Watched areas (part 1) (docs/ARCHITECTURE.md, "Watched areas (part 1)"): the names and shapes, the 180
degree maths, the file areas.json (only ids, source ids, publish times and addresses: never a headline), the
matching (the very rules of "Look for news in this area", on the news already held), "While you were away",
the pruning and the routes. With the made-up news and place list of --source fake.

No network: only the news already held is matched, and the keywords come from the place lists on this PC.
"""

import asyncio
import json
import math
import random
import threading
import time

import pytest

import engine.news.watched as watched
from engine.news.area import PORTS_MAX, area_keywords, inside
from engine.news.watched import (AREAS_MOST, FOUND_PER_AREA_MOST, FOUND_SECONDS, NAME_LONG, NAME_MISSING,
                                 SHAPE_BAD, SHAPE_CROSSING, SHAPE_FEW, SHAPE_LARGE, SHAPE_MANY, SHAPE_OUTSIDE,
                                 SHAPE_POLE, SHAPE_SMALL, AreaView, HeldItem, Record, WatchedAreas, clean_name,
                                 crosses, run_area, shape_of, unwrap, wrap)

FIJI = [170.0, -26.0, -170.0, -10.0]            # across the 180 degree line
BOHEMIA = [12.0, 48.0, 19.0, 52.0]              # inland
ROTTERDAM = [3.5, 51.0, 5.5, 52.5]
FIJI_RING = [[170, -26], [-170, -26], [-170, -10], [170, -10]]
# Concave, across the 180 degree line: a notch (lon 175 to 179, lat -20 to -12) holds the made-up Navutoka.
CONCAVE_FIJI = [[175, -24], [-172, -24], [-172, -12], [179, -12], [179, -20], [175, -20]]
EAST_BOHEMIA = [[16, 48], [19, 48], [19, 52], [16, 52]]
# (lon, lat) everywhere below. The made-up towns: Brodvice (15.27, 49.95), Navutoka (177.42, -17.8),
# Ulavai (-175.2, -21.14), the made-up Vatoa Passage (179.6, -18.8).


def P(ending: str) -> str:
    return f"n:fake-press:0000000000{ending}"


def page(client, write=True) -> dict:
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


async def news_on(start, **kwargs):
    client = await start(source="fake", **kwargs)
    client.engine.watch.delay = 0
    client.engine.watch.write_after = 0
    assert (await client.post("/api/layers", json={"news": True})).status == 200
    return client


async def make(client, name, shape, status=201):
    answer = await client.post("/api/areas", json={"name": name, "shape": shape}, headers=page(client))
    body = await answer.json()
    assert answer.status == status, body
    return body


async def items(client, area_id):
    answer = await client.get(f"/api/areas/{area_id}", headers=page(client, write=False))
    assert answer.status == 200
    return await answer.json()


def ids(rows) -> list[str]:
    return [row["id"] for row in rows]


async def listing(client):
    answer = await client.get("/api/areas", headers=page(client, write=False))
    assert answer.status == 200
    return await answer.json()


def held(item_id, published, arrival="fill", seen=None, lat=None, lon=None, title="Made-up headline"):
    return HeldItem(item_id, item_id.split(":")[1], "press", title, None, None, lat, lon, published, arrival, seen,
                    None, hash((item_id, title, published)))


# ------------------------------------------------------------------ names and shapes

def test_names_are_cleaned_and_capped():
    assert clean_name("  Port\u202e of\tRotterdam\n") == ("Port of Rotterdam", None)
    assert clean_name("a\u0000b\u200bc") == ("a b c", None)
    assert clean_name("") == (None, NAME_MISSING)
    assert clean_name(" \u202a\t ") == (None, NAME_MISSING)
    assert clean_name("x" * 60) == ("x" * 60, None)
    assert clean_name("x" * 61) == (None, NAME_LONG)
    assert clean_name("x" * 10_000) == (None, NAME_LONG)
    assert clean_name(None) == (None, NAME_MISSING) and clean_name(42) == (None, NAME_MISSING)


def test_boxes():
    shape, words = shape_of({"box": [3.5, 51.0, 5.5, 52.5]})
    assert words is None and shape.kind == "box" and shape.bbox == (3.5, 51.0, 5.5, 52.5)
    shape, _ = shape_of({"box": FIJI})
    assert shape.bbox == tuple(FIJI)
    assert shape_of({"box": [10, 40, 10, 50]}) == (None, SHAPE_SMALL)
    assert shape_of({"box": [10, 50, 12, 50]}) == (None, SHAPE_SMALL)
    assert shape_of({"box": [10, 51, 12, 50]}) == (None, SHAPE_SMALL)
    assert shape_of({"box": [-100, 0, 51, 20]}) == (None, SHAPE_LARGE)
    assert shape_of({"box": [0, 0, 10, 85.1]}) == (None, SHAPE_LARGE)
    assert shape_of({"box": [0, -91, 10, 0]}) == (None, SHAPE_OUTSIDE)
    assert shape_of({"box": [-181, 0, 10, 10]}) == (None, SHAPE_OUTSIDE)
    assert shape_of({"box": [True, 0, 10, 10]}) == (None, SHAPE_BAD)
    assert shape_of({"box": ["1", 0, 10, 10]}) == (None, SHAPE_BAD)
    assert shape_of({"box": [1, 0, 10]}) == (None, SHAPE_BAD)
    assert shape_of({"box": [1, 0, 10, 10**400]}) == (None, SHAPE_BAD)
    assert shape_of({"box": FIJI, "ring": FIJI_RING}) == (None, SHAPE_BAD)
    assert shape_of([1, 2, 3, 4]) == (None, SHAPE_BAD)
    shape, _ = shape_of({"box": [3.12345, 51.00049, 5.5, 52.5]})
    assert shape.bbox == (3.123, 51.0, 5.5, 52.5)
    shape, _ = shape_of({"box": [180, -20, -175, -10]})
    assert shape.bbox == (-180.0, -20.0, -175.0, -10.0)


def test_rings():
    assert shape_of({"ring": [[0, 0], [1, 0], [1, 1]]}) == (None, SHAPE_FEW)
    assert shape_of({"ring": [[0, 0], [1, 0], [1, 1], [0, 0]]}) == (None, SHAPE_FEW)
    many = [[i * 0.01, (i % 2) * 0.001] for i in range(202)]
    assert shape_of({"ring": many}) == (None, SHAPE_MANY)
    shape, words = shape_of({"ring": [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]})
    assert words is None and len(shape.points) == 4
    assert shape_of({"ring": [[0, 0], [1, 1], [1, 0], [0, 1]]}) == (None, SHAPE_CROSSING)
    assert shape_of({"ring": [[0, 80], [90, 80], [180, 80], [-90, 80]]}) == (None, SHAPE_POLE)
    shape, words = shape_of({"ring": CONCAVE_FIJI})
    assert words is None and shape.bbox == (175.0, -24.0, -172.0, -12.0)
    assert shape_of({"ring": [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]]}) == (None, SHAPE_SMALL)
    assert shape_of({"ring": [[0, 0], [160, 0], [160, 1], [0, 1]]}) == (None, SHAPE_LARGE)
    assert shape_of({"ring": [[0, 0], [1, 0], [1, "x"], [0, 1]]}) == (None, SHAPE_BAD)
    assert shape_of({"ring": [[0, 0], [1, 0], [1, 91], [0, 1]]}) == (None, SHAPE_OUTSIDE)
    shape, _ = shape_of({"ring": [[0.123456, 0], [1, 0], [1, 1.000049], [0, 1]]})
    assert shape.points[0] == (0.1235, 0.0) and shape.points[2] == (1.0, 1.0)
    # A touch counts as a crossing.
    assert shape_of({"ring": [[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 1]]}) == (None, SHAPE_CROSSING)


def test_the_180_degree_maths():
    assert wrap(180) == -180 and wrap(-180) == -180 and wrap(190) == -170 and wrap(-190) == 170
    assert unwrap([175, -175, -170, 179]) == [175, 185, 190, 179]
    assert not crosses([(175, -24), (188, -24), (188, -12), (179, -12)])
    assert crosses([(0, 0), (1, 1), (1, 0), (0, 1)])
    # A square across the 180 degree line, as sent (wrapped): no crossing once made continuous.
    shape, words = shape_of({"ring": [[178, 0], [-178, 0], [-178, 2], [178, 2]]})
    assert words is None and shape.bbox == (178.0, 0.0, -178.0, 2.0)


def test_point_in_polygon():
    shape, _ = shape_of({"ring": CONCAVE_FIJI})
    assert shape.contains(-21.14, -175.2)            # Ulavai
    assert shape.contains(-22.0, -179.9)
    assert shape.contains(-22.0, 179.9)
    assert not shape.contains(-17.8, 177.42)         # Navutoka, in the notch
    assert not shape.contains(0.0, 0.0)
    assert not shape.contains(-18.0, -171.9)
    # On an edge counts as inside.
    assert shape.contains(-24.0, 180.0) and shape.contains(-16.0, 179.0) and shape.contains(-12.0, -175.0)
    assert not shape.contains(None, 0.0)


def test_box_contains_is_look_for_news_inside():
    rng = random.Random(7)
    for box in (FIJI, BOHEMIA):
        shape, _ = shape_of({"box": box})
        for _ in range(2000):
            lat, lon = rng.uniform(-90, 90), rng.uniform(-180, 180)
            if rng.random() < 0.5:
                lat, lon = rng.uniform(box[1] - 2, box[3] + 2), wrap(rng.uniform(box[0] - 2, box[0] + 30))
            assert shape.contains(lat, lon) == inside(lat, lon, box)


def test_a_shape_keeps_its_own_places_before_the_caps():
    # A triangle whose box's middle lies outside it: the places nearest that middle rank first and fill the
    # caps of a box; inside the triangle only three, farther out. They must still be its names.
    ports = [{"name": name, "lat": lat, "lon": lon, "kind": "port"} for name, lon, lat in (
        ("Kelmora", 6.0, 6.0), ("Vantrisk", 6.5, 6.0), ("Dorlesse", 6.0, 6.5), ("Quilbrook", 7.0, 7.0),
        ("Harnvale", 6.2, 6.4), ("Ostmerin", 5.6, 5.8), ("Brevacci", 6.8, 6.1),
        ("Lunthorpe", 1.0, 1.0), ("Sarnwick", 2.0, 1.0), ("Tibbolund", 1.0, 2.0))]
    shape, words = shape_of({"ring": [[0, 0], [10, 0], [5, 5], [0, 10]]})
    assert words is None
    boxed = area_keywords(list(shape.bbox), None, builtin=ports)
    assert len(boxed) == PORTS_MAX and not any(shape.contains(one.lat, one.lon) for one in boxed)
    mine = area_keywords(list(shape.bbox), None, builtin=ports, contains=shape.contains)
    assert {one.name for one in mine} == {"Lunthorpe", "Sarnwick", "Tibbolund"}


# ------------------------------------------------------------------ the file

async def test_at_most_20_areas(start):
    client = await news_on(start)
    for number in range(AREAS_MOST):
        await make(client, f"Area {number}", {"box": [number, 0, number + 0.5, 1]})
    refused = await make(client, "One more", {"box": [50, 0, 51, 1]}, status=409)
    assert refused["error"] == watched.LIMIT
    assert len((await listing(client))["areas"]) == AREAS_MOST


async def test_names_unique_ignoring_case(start):
    client = await news_on(start)
    made = await make(client, "Rotterdam", {"box": ROTTERDAM})
    refused = await make(client, "ROTTERDAM", {"box": BOHEMIA}, status=400)
    assert refused["error"] == watched.NAME_TAKEN
    answer = await client.put(f"/api/areas/{made['made']}/name", json={"name": "rotterdam"}, headers=page(client))
    assert answer.status == 200 and (await answer.json())["areas"][0]["name"] == "rotterdam"


async def test_file_round_trip(start, home):
    client = await news_on(start)
    await make(client, "Rotterdam port", {"box": ROTTERDAM})
    await make(client, "Fiji waters", {"ring": CONCAVE_FIJI})
    await client.engine.watch.catch_up()
    await client.engine.areas.save()
    stored = json.loads((home / "areas.json").read_text(encoding="utf-8"))
    assert set(stored) == {"version", "areas"} and stored["version"] == 1
    for area in stored["areas"]:
        assert set(area) == {"id", "name", "shape", "created", "last_looked", "found", "fresh"}
    again = WatchedAreas(home / "areas.json")
    assert [(a.id, a.name, a.shape, a.created, a.last_looked, a.found, a.fresh) for a in again.areas] == \
        [(a.id, a.name, a.shape, a.created, a.last_looked, a.found, a.fresh) for a in client.engine.areas.areas]
    assert again.areas[0].found


def test_bad_file_is_kept_aside(home):
    path = home / "areas.json"
    path.write_text('{"version": 2, "areas": []}', encoding="utf-8")
    areas = WatchedAreas(path)
    assert areas.areas == [] and not path.exists()
    kept = list(home.glob("areas-unreadable-*.json"))
    assert len(kept) == 1 and kept[0].read_text(encoding="utf-8") == '{"version": 2, "areas": []}'
    # A second bad file never overwrites the first one kept aside.
    path.write_text("not json", encoding="utf-8")
    WatchedAreas(path)
    assert len(list(home.glob("areas-unreadable-*.json"))) == 2


def test_too_large_file_is_not_read(home, monkeypatch):
    path = home / "areas.json"
    path.write_text('{"version": 1, "areas": []}' + " " * 2000, encoding="utf-8")
    monkeypatch.setattr(watched, "FILE_BYTES_MOST", 1000)
    assert WatchedAreas(path).areas == [] and list(home.glob("areas-unreadable-*.json"))


def test_the_largest_file_the_app_writes_is_read_again():
    # 20 areas of the most records, each with the longest address kept, and 200-point shapes.
    ring = [[round(10 * math.cos(i / 200 * math.tau), 4), round(10 * math.sin(i / 200 * math.tau), 4)]
            for i in range(200)]
    shape, words = shape_of({"ring": ring})
    assert words is None
    store = WatchedAreas(None)
    link = "https://news.example.com/" + "x" * (watched.LINK_MOST - 25)
    for number in range(AREAS_MOST):
        records = {}
        for index in range(FOUND_PER_AREA_MOST):
            item_id = f"n:press-a-very-long-source-id-name:{index:012x}"
            records[item_id] = Record(item_id, "press-a-very-long-source-id-name", 1766400000.123456 + index, link)
        store.areas.append(watched.Area(f"a:{number:012x}", "x" * 60, shape, 1766400000.5, 1766400000.5, records,
                                        set(records)))
    assert len(store.dumps().encode("utf-8")) < watched.FILE_BYTES_MOST


def test_bad_entries_dropped_one_by_one(home):
    good = {"id": "a:0123456789ab", "name": "Good", "shape": {"box": ROTTERDAM}, "created": 1.0,
            "last_looked": 2.0, "found": [[P("a1"), "fake-press", 3.0, "https://news.example.com/story/a1"],
                                          [P("a2"), "other", 3.0, None], ["bad"],
                                          [P("a3"), "fake-press", 3.0, "http://news.example.com/x"]],
            "fresh": [P("a1"), P("a2"), 5]}
    bad = [{**good, "id": "b:0123456789ab"}, {**good, "id": "a:0123456789ac", "name": " Good "},
           {**good, "id": "a:0123456789ad", "shape": {"box": [1, 2]}}, {**good, "id": "a:0123456789ae", "created": True},
           {**good, "id": "a:0123456789ab", "name": "Twin"}, "nothing"]
    path = home / "areas.json"
    path.write_text(json.dumps({"version": 1, "areas": [good, *bad]}), encoding="utf-8")
    areas = WatchedAreas(path).areas
    assert [area.id for area in areas] == ["a:0123456789ab"]
    assert list(areas[0].found) == [P("a1")] and areas[0].fresh == {P("a1")}


def _held_now_and_then(monkeypatch, times):
    """areas.json held by another program for its first `times` reads (as a virus check may, on Windows)."""
    real = watched.Path.read_text
    tries = []

    def held_now(self, *args, **kwargs):
        if self.name == "areas.json" and len(tries) < times:
            tries.append(1)
            raise PermissionError("held by another program")
        return real(self, *args, **kwargs)
    monkeypatch.setattr(watched.Path, "read_text", held_now)
    monkeypatch.setattr(watched, "REPLACE_PAUSE", 0.001)
    return tries


def _one_area_file(path) -> bytes:
    good = {"id": "a:0123456789ab", "name": "Kept", "shape": {"box": ROTTERDAM}, "created": 1.0,
            "last_looked": 2.0, "found": [], "fresh": []}
    path.write_text(json.dumps({"version": 1, "areas": [good]}), encoding="utf-8")
    return path.read_bytes()


def test_a_file_held_a_moment_is_read_again(home, monkeypatch):
    path = home / "areas.json"
    _one_area_file(path)
    tries = _held_now_and_then(monkeypatch, watched.READ_TRIES - 1)
    areas = WatchedAreas(path)
    assert len(tries) == watched.READ_TRIES - 1
    assert [area.name for area in areas.areas] == ["Kept"] and areas.loaded
    assert not list(home.glob("areas-unreadable-*.json"))


async def test_a_file_that_cannot_be_read_is_never_written_over(home, monkeypatch):
    path = home / "areas.json"
    before = _one_area_file(path)
    _held_now_and_then(monkeypatch, 10**6)
    areas = WatchedAreas(path)
    # Not set aside (its content may be good), and no change is written over it.
    assert areas.areas == [] and not areas.loaded
    assert not list(home.glob("areas-unreadable-*.json")) and path.read_bytes() == before
    status, words, _area = await areas.create("New one", {"box": BOHEMIA})
    assert (status, words) == (500, watched.UNSAVED)
    assert not await areas.save()
    assert path.read_bytes() == before
    # Once the other program lets go, the next change reads it first: nothing is lost.
    monkeypatch.undo()
    status, words, _area = await areas.create("New one", {"box": BOHEMIA})
    assert (status, words) == (201, None) and areas.loaded
    assert [area.name for area in areas.areas] == ["Kept", "New one"]
    assert [area["name"] for area in json.loads(path.read_text(encoding="utf-8"))["areas"]] == ["Kept", "New one"]


async def test_a_listing_reads_a_file_held_at_start_again(start, home, monkeypatch):
    _one_area_file(home / "areas.json")
    _held_now_and_then(monkeypatch, 10**6)
    client = await news_on(start)
    assert client.engine.areas.loaded is False and (await listing(client))["areas"] == []
    monkeypatch.undo()
    assert [area["name"] for area in (await listing(client))["areas"]] == ["Kept"]


async def test_atomic_write(start, home, monkeypatch):
    client = await news_on(start)
    made = await make(client, "Kept", {"box": ROTTERDAM})
    await client.engine.watch.catch_up()
    await client.engine.areas.save()
    before = (home / "areas.json").read_bytes()

    def refuse(*_args):
        raise OSError("refused")
    monkeypatch.setattr(watched.os, "replace", refuse)
    refused = await make(client, "Not kept", {"box": BOHEMIA}, status=500)
    assert refused["error"] == watched.UNSAVED
    answer = await client.put(f"/api/areas/{made['made']}/name", json={"name": "Renamed"}, headers=page(client))
    assert answer.status == 500
    answer = await client.delete(f"/api/areas/{made['made']}", headers=page(client))
    assert answer.status == 500
    monkeypatch.undo()
    assert [area["name"] for area in (await listing(client))["areas"]] == ["Kept"]
    assert (home / "areas.json").read_bytes() == before
    assert not (home / "areas.json.tmp").exists()


# ------------------------------------------------------------------ the matching

async def test_box_finds_what_look_for_news_finds(start):
    client = await news_on(start)
    for name, box in (("Fiji", FIJI), ("Bohemia", BOHEMIA), ("Rotterdam", ROTTERDAM)):
        made = await make(client, name, {"box": box})
        answer = await items(client, made["made"])
        looked = await (await client.post("/api/news/area", json={"bbox": box})).json()
        assert sorted(ids(answer["new"]) + ids(answer["earlier"])) == sorted(ids(looked["items"]))
        assert answer["new"] == [] and answer["earlier"]


async def test_ring_by_the_180_line(start):
    client = await news_on(start)
    made = await make(client, "Fiji ring", {"ring": FIJI_RING})
    assert ids((await items(client, made["made"]))["earlier"]) == [P("a8"), P("a9")]
    area = (await listing(client))["areas"][0]
    assert area["bbox"] == [170.0, -26.0, -170.0, -10.0] and area["held"] == 2


async def test_concave_ring_keeps_only_keywords_inside(start):
    client = await news_on(start)
    made = await make(client, "Tonga side", {"ring": CONCAVE_FIJI})
    assert ids((await items(client, made["made"]))["earlier"]) == [P("a9")]


async def test_polygon_drops_a_town_outside(start):
    client = await news_on(start)
    east = await make(client, "East", {"ring": EAST_BOHEMIA})
    assert not {P("aa"), P("ab")} & set(ids((await items(client, east["made"]))["earlier"]))
    whole = await make(client, "Whole", {"box": BOHEMIA})
    assert {P("aa"), P("ab")} <= set(ids((await items(client, whole["made"]))["earlier"]))


async def test_news_update_runs_the_watch_in_a_thread(start, home, monkeypatch):
    client = await news_on(start)
    made = await make(client, "Rotterdam", {"box": ROTTERDAM})
    ran = []
    real = asyncio.to_thread

    async def spy(function, *args, **kwargs):
        ran.append(getattr(function, "__name__", ""))
        return await real(function, *args, **kwargs)
    monkeypatch.setattr(watched.asyncio, "to_thread", spy)
    added = (await (await client.post("/api/test/news", json={"add": ["notice"]})).json())["ids"][0]
    for _ in range(100):
        path = home / "areas.json"
        if path.exists() and added in path.read_text(encoding="utf-8"):
            break
        await asyncio.sleep(0.05)
    else:
        raise AssertionError("the new item was never recorded")
    assert "run_area" in ran
    assert client.engine.areas.get(made["made"]).fresh == {added}


async def test_new_since_last_look_and_mark_seen(start):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    first = await items(client, made)
    assert first["new"] == [] and P("a1") in ids(first["earlier"]) and first["area"]["new"] == 0
    added = (await (await client.post("/api/test/news", json={"add": ["notice"]})).json())["ids"][0]
    await client.engine.watch.catch_up()
    now = await items(client, made)
    assert ids(now["new"]) == [added] and now["new_total"] == 1 and now["area"]["new"] == 1
    assert (await listing(client))["areas"][0]["new"] == 1
    seen = await client.post(f"/api/areas/{made}/seen", json={"at": now["now"]}, headers=page(client))
    assert seen.status == 200 and (await seen.json())["areas"][0]["new"] == 0
    after = await items(client, made)
    assert after["new"] == [] and ids(after["earlier"])[0] == added
    looked = after["area"]["last_looked"]
    # Never back in time; never later than now.
    await client.post(f"/api/areas/{made}/seen", json={"at": looked - 100}, headers=page(client))
    assert (await listing(client))["areas"][0]["last_looked"] == looked
    await client.post(f"/api/areas/{made}/seen", json={"at": time.time() + 10**6}, headers=page(client))
    assert (await listing(client))["areas"][0]["last_looked"] <= time.time()
    for at in ("x", True, None, 10**13):
        answer = await client.post(f"/api/areas/{made}/seen", json={"at": at}, headers=page(client))
        assert answer.status == 400 and (await answer.json())["error"] == watched.WANT_SEEN


def test_an_item_first_found_after_the_last_look_is_new_however_it_came():
    shape, _ = shape_of({"box": ROTTERDAM})
    recorded = Record(P("c4"), "fake-press", 1500.0, None)
    view = AreaView("a:0123456789ab", shape, 1000.0, 2000.0, {recorded.n: recorded})
    late = held(P("c1"), 1500.0, arrival="new", seen=2500.0, lat=51.9, lon=4.1)
    early = held(P("c2"), 1500.0, arrival="new", seen=1900.0, lat=51.9, lon=4.1)
    # In a feed's first answer (a feed that answered late at start), after the user last looked: new too.
    filled = held(P("c3"), 1500.0, arrival="fill", seen=2500.0, lat=51.9, lon=4.1)
    # Already recorded for the area (a start before): not first found, so not new by this rule.
    again = held(P("c4"), 1500.0, arrival="fill", seen=2500.0, lat=51.9, lon=4.1)
    # Taken in before the area was made: what lay in it then counts as seen.
    before = held(P("c5"), 1500.0, arrival="fill", seen=900.0, lat=51.9, lon=4.1)
    every = [late, early, filled, again, before]
    result = run_area(view, every, {one.id for one in every}, set(), 3000.0, [], None, None)
    assert set(result.upserts) == {late.id, early.id, filled.id, before.id}
    assert set(result.fresh) == {late.id, filled.id}


async def test_a_late_feed_s_first_answer_after_mark_seen_is_new(start):
    # Mark as seen while a feed has not answered; then its first answer ("fill") brings an older story of the area.
    client = await news_on(start)
    crowd_one = [-43.0, -18.0, -42.0, -17.0]             # the made-up crowd's first pin: -42.49, -17.3
    made = (await make(client, "Crowd one", {"box": crowd_one}))["made"]
    stale = await items(client, made)
    assert stale["new"] == [] and stale["earlier"] == []
    await asyncio.sleep(0.05)
    fresh_look = (await items(client, made))["now"]
    seen = await client.post(f"/api/areas/{made}/seen", json={"at": fresh_look}, headers=page(client))
    assert seen.status == 200
    await asyncio.sleep(0.05)
    crowd = (await (await client.post("/api/test/news", json={"crowd": 1})).json())["ids"]
    item = client.engine.news.item(crowd[0])
    assert item.arrival == "fill" and item.published < fresh_look < item.seen
    await client.engine.watch.catch_up()
    now = await items(client, made)
    assert ids(now["new"]) == crowd and now["area"]["new"] == 1
    assert (await listing(client))["areas"][0]["new"] == 1
    # "Mark as seen" with a look from before it was found: it stays new.
    await client.post(f"/api/areas/{made}/seen", json={"at": fresh_look}, headers=page(client))
    assert ids((await items(client, made))["new"]) == crowd
    await client.post(f"/api/areas/{made}/seen", json={"at": now["now"]}, headers=page(client))
    after = await items(client, made)
    assert after["new"] == [] and ids(after["earlier"]) == crowd


async def test_first_start_shows_what_was_published_since_the_last_look(start, home):
    # As after two days away: areas.json from before, the news as the feeds hold it now.
    hour_ago = time.time() - 3600
    stored = {"version": 1, "areas": [
        {"id": "a:00000000000a", "name": "Away", "shape": {"box": ROTTERDAM}, "created": hour_ago - 86400,
         "last_looked": hour_ago, "found": [], "fresh": []},
        {"id": "a:00000000000b", "name": "Looked", "shape": {"box": BOHEMIA}, "created": hour_ago - 86400,
         "last_looked": hour_ago,
         "found": [[P("aa"), "fake-press", hour_ago - 35 * 3600, "https://freight.example.org/story/aa"]],
         "fresh": []}]}
    (home / "areas.json").write_text(json.dumps(stored), encoding="utf-8")
    client = await news_on(start)
    answer = await listing(client)
    counts = {area["name"]: (area["new"], area["held"]) for area in answer["areas"]}
    assert counts["Away"][0] > 0 and counts["Looked"] == (0, counts["Looked"][1]) and counts["Looked"][1] >= 2
    away = await items(client, "a:00000000000a")
    assert P("a1") in ids(away["new"]) and away["new_total"] == counts["Away"][0]
    published = [row["published"] for row in away["new"]]
    assert published == sorted(published, reverse=True) and all(when > hour_ago for when in published)
    assert all(row["published"] <= hour_ago for row in away["earlier"])
    looked = await items(client, "a:00000000000b")
    assert looked["new"] == [] and {P("aa"), P("ab")} <= set(ids(looked["earlier"]))


async def test_reshape_clears_and_rebaselines(start):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    await client.post("/api/test/news", json={"add": ["notice"]})
    await client.engine.watch.catch_up()
    looked = (await items(client, made))["area"]["last_looked"]
    answer = await client.put(f"/api/areas/{made}/shape", json={"shape": {"box": [4.0, 51.0, 4.6, 51.5]}},
                              headers=page(client))
    assert answer.status == 200
    area = (await answer.json())["areas"][0]
    assert area["bbox"] == [4.0, 51.0, 4.6, 51.5] and area["last_looked"] > looked and area["new"] == 0
    assert P("a1") not in ids((await items(client, made))["earlier"])


async def test_rename_while_a_pass_is_under_way_keeps_its_records(start, monkeypatch):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    client.engine.areas.get(made).found.clear()
    client.engine.watch._checked.clear()
    entered, go = threading.Event(), threading.Event()
    real = watched.run_area

    def held_up(*args):
        entered.set()
        go.wait(5)
        return real(*args)
    monkeypatch.setattr(watched, "run_area", held_up)
    passing = asyncio.create_task(client.engine.watch.catch_up())
    while not entered.is_set():
        await asyncio.sleep(0.01)
    answer = await client.put(f"/api/areas/{made}/name", json={"name": "Renamed"}, headers=page(client))
    assert answer.status == 200
    go.set()
    await passing
    area = client.engine.areas.get(made)
    assert area.name == "Renamed" and P("a1") in area.found


async def test_restart_keeps_records_and_does_not_make_them_new(start, home):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    added = (await (await client.post("/api/test/news", json={"add": ["notice"]})).json())["ids"][0]
    await client.engine.watch.catch_up()
    now = await items(client, made)
    assert added in ids(now["new"])
    await client.post(f"/api/areas/{made}/seen", json={"at": now["now"]}, headers=page(client))
    await client.close()
    assert added in (home / "areas.json").read_text(encoding="utf-8")

    again = await news_on(start)
    answer = await items(again, made)
    assert answer["new"] == [] and P("a1") in ids(answer["earlier"])
    await again.engine.areas.save()
    text = (home / "areas.json").read_text(encoding="utf-8")
    # The test item is gone from the news (its source has answered without it): its record went too.
    assert added not in text and P("a1") in text


def test_pruning_rules():
    shape, _ = shape_of({"box": ROTTERDAM})
    now = 10 * FOUND_SECONDS
    old = now - FOUND_SECONDS - 86400
    found = {
        P("d1"): Record(P("d1"), "fake-press", now - 100, None),            # not held, source answered: goes
        "n:quiet:0000000000d2": Record("n:quiet:0000000000d2", "quiet", now - 100, None),   # not answered: stays
        "n:quiet:0000000000d3": Record("n:quiet:0000000000d3", "quiet", old, None),          # 15 days: goes
        P("d4"): Record(P("d4"), "fake-press", now - 20 * 86400, None),     # held (source off), 20 days: stays
    }
    view = AreaView("a:0123456789ab", shape, 0.0, 0.0, found)
    result = run_area(view, [], frozenset({P("d4")}), {"fake-press"}, now, [], None, None)
    assert result.drops == {P("d1"), "n:quiet:0000000000d3"}
    # The cap: the oldest by publish time go, those not held first.
    many = {f"n:quiet:{i:012x}": Record(f"n:quiet:{i:012x}", "quiet", now - 1000 + i, None)
            for i in range(FOUND_PER_AREA_MOST + 3)}
    keep_held = f"n:quiet:{0:012x}"
    result = run_area(AreaView("a:0123456789ab", shape, 0.0, 0.0, many), [], frozenset({keep_held}), set(), now,
                      [], None, None)
    assert result.drops == {f"n:quiet:{i:012x}" for i in (1, 2, 3)}


async def test_no_headline_in_areas_json_after_many_updates(start, home):
    client = await news_on(start)
    for name, box in (("Watch one", ROTTERDAM), ("Watch two", [-20, 30, 60, 70]), ("Watch three", [0, -50, 140, 30])):
        await make(client, name, {"box": box})
    await client.post("/api/test/news", json={"crowd": 200})
    for _ in range(5):
        await client.post("/api/test/news", json={"add": ["notice", "serious", "severe"]})
        await client.engine.watch.catch_up()
    await client.engine.areas.save()
    text = (home / "areas.json").read_text(encoding="utf-8")
    stored = json.loads(text)
    assert sum(len(area["found"]) for area in stored["areas"]) > 50
    for item in client.engine.news._items.values():
        assert item.title not in text
        assert not item.place or item.place not in text
        assert not item.text or item.text[:40] not in text
        assert item.source not in text
    for key in ('"title"', '"text"', '"place"', '"why"', '"source"'):
        assert key not in text
    assert all(len(row) == 4 for area in stored["areas"] for row in area["found"])


async def test_source_off_hides_items(start, home):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    added = (await (await client.post("/api/test/news", json={"add": ["notice"]})).json())["ids"][0]
    assert added.startswith("n:fake-press:")
    await client.engine.watch.catch_up()
    before = await items(client, made)
    assert ids(before["new"]) == [added] and before["area"]["new"] == 1
    assert any(row["source_id"] == "fake-press" for row in before["earlier"])
    assert (await client.put("/api/settings", json={"news_off": ["eia", "gdacs", "fake-press"]})).status == 200
    off = await items(client, made)
    assert not any(row["source_id"] == "fake-press" for row in off["new"] + off["earlier"])
    assert off["area"]["held"] < before["area"]["held"]
    # Nothing new is counted for a source that is off: not in the list, not in the row, not in the top line.
    assert off["new"] == [] and off["new_total"] == 0 and off["area"]["new"] == 0
    assert (await listing(client))["areas"][0]["new"] == 0
    await client.engine.areas.save()
    assert P("a1") in (home / "areas.json").read_text(encoding="utf-8")
    assert (await client.put("/api/settings", json={"news_off": ["eia", "gdacs"]})).status == 200
    back = await items(client, made)
    assert ids(back["earlier"]) == ids(before["earlier"]) and ids(back["new"]) == [added]
    assert back["area"]["new"] == 1 and (await listing(client))["areas"][0]["new"] == 1


async def test_news_off(start, home):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    await client.engine.watch.catch_up()
    await client.engine.areas.save()
    before = (home / "areas.json").read_bytes()
    await client.post("/api/layers", json={"news": False})
    answer = await listing(client)
    assert answer["on"] is False and [area["id"] for area in answer["areas"]] == [made]
    assert answer["areas"][0]["new"] == 0 and answer["areas"][0]["held"] == 0
    one = await items(client, made)
    assert (one["on"], one["new"], one["earlier"]) == (False, [], [])
    passes = client.engine.watch.passes
    client.engine.watch.poke()
    await asyncio.sleep(0.1)
    assert client.engine.watch.passes == passes and (home / "areas.json").read_bytes() == before


async def test_links_are_only_allowed_https(start):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    answer = await client.get(f"/api/areas/{made}", headers=page(client, write=False))
    text = await answer.text()
    body = json.loads(text)
    assert "https://" not in text and "example.com/" not in text
    for row in body["new"] + body["earlier"]:
        assert "link" not in row and "text" not in row
    for record in client.engine.areas.get(made).found.values():
        assert record.l == client.engine.news.link_of(record.n) or record.l is None
        assert record.l is None or record.l.startswith("https://")


async def test_an_answer_says_when_a_pass_is_still_under_way(start, monkeypatch):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    assert (await listing(client))["looking"] is False
    client.engine.areas.get(made).found.clear()
    client.engine.watch._checked.clear()
    entered, go = threading.Event(), threading.Event()
    real = watched.run_area

    def held_up(*args):
        entered.set()
        go.wait(10)
        return real(*args)
    monkeypatch.setattr(watched, "run_area", held_up)
    try:
        answer = await listing(client)
        assert entered.is_set() and answer["looking"] is True and answer["areas"][0]["held"] == 0
        one = await items(client, made)
        assert one["looking"] is True and one["earlier"] == []
    finally:
        go.set()
    for _ in range(200):
        if not client.engine.watch.looking():
            break
        await asyncio.sleep(0.02)
    answer = await listing(client)
    assert answer["looking"] is False and answer["areas"][0]["held"] > 0
    assert (await items(client, made))["looking"] is False


async def test_a_pass_leaves_the_loop_free(start):
    client = await news_on(start)
    for number in range(AREAS_MOST):
        await make(client, f"Area {number}", {"box": [-150 + number * 7, -40, -10 + number * 7, 40]})
    await client.post("/api/test/news", json={"crowd": 200})
    client.engine.watch._checked.clear()
    lag = 0.0
    done = False

    async def tick():
        nonlocal lag
        while not done:
            at = time.perf_counter()
            await asyncio.sleep(0.01)
            lag = max(lag, time.perf_counter() - at - 0.01)
    ticker = asyncio.create_task(tick())
    await client.engine.watch.catch_up()
    done = True
    await ticker
    assert lag < 0.25


# ------------------------------------------------------------------ the routes

async def test_page_only_and_no_store(start):
    client = await news_on(start)
    made = (await make(client, "Rotterdam", {"box": ROTTERDAM}))["made"]
    for method, path, body in (("get", "/api/areas", None), ("post", "/api/areas", {"name": "x", "shape": {}}),
                               ("get", f"/api/areas/{made}", None), ("put", f"/api/areas/{made}/name", {"name": "y"}),
                               ("put", f"/api/areas/{made}/shape", {"shape": {"box": BOHEMIA}}),
                               ("post", f"/api/areas/{made}/seen", {"at": 1}), ("delete", f"/api/areas/{made}", None)):
        answer = await getattr(client, method)(path, json=body)
        assert answer.status == 403 and answer.headers["Cache-Control"] == "no-store", (method, path)
        if method != "get":
            wrong = {"X-MAATS-Page": "1", "Origin": "http://127.0.0.1:1"}
            answer = await getattr(client, method)(path, json=body, headers=wrong)
            # (Refused by the engine's guard, before the route: as for every route of the engine.)
            assert answer.status == 403 and (await answer.json())["error"] == "wrong origin"
    for method, path, body in (("get", "/api/areas", None), ("get", f"/api/areas/{made}", None),
                               ("put", f"/api/areas/{made}/name", {"name": "Other"}),
                               ("put", f"/api/areas/{made}/shape", {"shape": {"box": BOHEMIA}}),
                               ("post", f"/api/areas/{made}/seen", {"at": 1}),
                               ("post", "/api/areas", {"name": "", "shape": {"box": BOHEMIA}}),
                               ("delete", f"/api/areas/{made}", None), ("get", f"/api/areas/{made}", None)):
        answer = await getattr(client, method)(path, json=body, headers=page(client, write=method != "get"))
        assert answer.headers["Cache-Control"] == "no-store", (method, path, answer.status)


async def test_route_shapes_and_refusals(start):
    client = await news_on(start)
    answer = await make(client, "Rotterdam", {"box": ROTTERDAM})
    assert set(answer) == {"on", "waiting", "looking", "most", "now", "areas", "made"} and answer["most"] == 20
    made = answer["made"]
    area = answer["areas"][0]
    assert set(area) == {"id", "name", "shape", "created", "last_looked", "new", "held", "bbox"}
    assert area["shape"] == {"box": ROTTERDAM}
    for body, words in (({"name": "x"}, watched.WANT_NEW), ({"name": "x", "shape": {"box": BOHEMIA}, "y": 1},
                                                             watched.WANT_NEW),
                        ({"name": "", "shape": {"box": BOHEMIA}}, NAME_MISSING),
                        ({"name": "Other", "shape": {"box": [1, 2]}}, SHAPE_BAD),
                        ({"name": "Other", "shape": {"ring": [[0, 0], [1, 1], [1, 0], [0, 1]]}}, SHAPE_CROSSING)):
        refused = await client.post("/api/areas", json=body, headers=page(client))
        assert refused.status == 400 and (await refused.json())["error"] == words
    assert (await client.post("/api/areas", data="x", headers=page(client))).status == 415
    answer = await client.get("/api/areas?x=1", headers=page(client, write=False))
    assert answer.status == 400 and (await answer.json())["error"] == watched.NOTHING_AFTER
    for path in ("/api/areas/a:zzz", "/api/areas/a:0123456789ab"):
        answer = await client.get(path, headers=page(client, write=False))
        assert answer.status == 404 and (await answer.json())["error"] == watched.GONE
    answer = await client.put(f"/api/areas/{made}/name", json={"name": "x", "more": 1}, headers=page(client))
    assert answer.status == 400 and (await answer.json())["error"] == watched.WANT_NAME
    answer = await client.put(f"/api/areas/{made}/shape", json={"box": BOHEMIA}, headers=page(client))
    assert answer.status == 400 and (await answer.json())["error"] == watched.WANT_SHAPE
    answer = await client.put(f"/api/areas/{made}/shape", json={"shape": {"box": [0, 0, 160, 10]}},
                              headers=page(client))
    assert answer.status == 400 and (await answer.json())["error"] == SHAPE_LARGE
    answer = await client.delete(f"/api/areas/{made}", headers=page(client))
    assert answer.status == 200 and (await answer.json())["areas"] == []
    answer = await client.get(f"/api/areas/{made}", headers=page(client, write=False))
    assert answer.status == 404
    answer = await client.delete(f"/api/areas/{made}", headers=page(client))
    assert answer.status == 404


async def test_settings_areas_on_map(start):
    client = await start(source="fake")
    assert client.engine.settings.values["areas_on_map"] is True
    assert (await client.put("/api/settings", json={"areas_on_map": "yes"})).status == 400
    assert (await client.put("/api/settings", json={"areas_on_map": False})).status == 200
    assert client.engine.settings.values["areas_on_map"] is False
