"""Busy places on the map (docs/ARCHITECTURE.md, "Busy places on the map"): the one new setting `busy_on_map`, the
answer of GET /api/news/busiest that the map's rings read (unchanged: no new field, no headline added for the map),
the boxes a Watch button offers, and the answer kept for the rest of the minute so that the busiest view and the
map asking together do not count twice.

No network: only the news the store holds is counted. Every country square and headline in here is made up.
"""

import os
from pathlib import Path

from engine.config import Settings
from engine.countries import countries_answer
from engine.countrycard import CountryShapes
from engine.news.busiest import Busiest
from engine.news.places import load_places
from engine.news.watched import SHAPE_LARGE, shape_of
from engine.protocol import DEFAULT_SETTINGS
from test_news_busiest import bench, busy, settle  # noqa: F401 (fixtures)
from test_news_store import HOUR, MINUTE, Scripted, story

ROOT = Path(__file__).resolve().parents[2]


def page(client) -> dict:
    return {"X-MAATS-Page": "1", "Origin": f"http://127.0.0.1:{client.port}"}


# ------------------------------------------------------------------ the setting

def test_the_setting_is_on_at_first():
    assert DEFAULT_SETTINGS["busy_on_map"] is True


def test_the_setting_keeps_true_or_false_and_refuses_anything_else(tmp_path):
    settings = Settings(tmp_path / "settings.json")
    assert settings.values["busy_on_map"] is True
    settings.merge({"busy_on_map": False})
    assert settings.values["busy_on_map"] is False
    for wrong in ("yes", 1, 0, None, [], {}):
        try:
            settings.merge({"busy_on_map": wrong})
        except ValueError:
            pass
        else:
            raise AssertionError(f"{wrong!r} was taken")
    assert settings.values["busy_on_map"] is False


async def test_put_settings_takes_only_true_or_false_and_saves_nothing_else(start):
    client = await start(source="fake")
    home = Path(os.environ["MAATS_HOME"])
    before = {path.name for path in home.iterdir()} if home.exists() else set()
    assert client.engine.settings.values["busy_on_map"] is True
    assert (await client.put("/api/settings", json={"busy_on_map": "yes"})).status == 400
    assert client.engine.settings.values["busy_on_map"] is True
    assert (await client.put("/api/settings", json={"busy_on_map": False})).status == 200
    assert client.engine.settings.values["busy_on_map"] is False
    assert (await client.put("/api/settings", json={"busy_on_map": True})).status == 200
    assert client.engine.settings.values["busy_on_map"] is True
    # Only the settings file may be new in the data folder: the rings keep nothing of their own.
    after = {path.name for path in home.iterdir()}
    assert after - before <= {"settings.json"}


# ------------------------------------------------------------------ what the map reads

async def test_the_answer_the_map_reads_has_no_new_field(start):
    client = await start(source="fake")
    assert (await client.post("/api/layers", json={"news": True})).status == 200
    answer = await (await client.get("/api/news/busiest")).json()
    assert set(answer) == {"on", "rev", "hours", "since", "lists", "stories", "placed", "places"}
    for place in answer["places"]:
        assert set(place) == {"key", "name", "kind", "count", "press", "official", "severity", "newest", "lat",
                              "lon", "bbox"}


def test_every_country_box_lies_inside_the_world_and_never_crosses_the_180_degree_line():
    # The window's Watch button relies on it: west <= east, south <= north, all within the world.
    shapes = CountryShapes(countries_answer(None, ROOT, "live")["countries"])
    busy = Busiest(shapes, load_places())
    keys = list(busy._countries)
    assert len(keys) > 150
    for key in keys:
        place = busy._describe(key)
        assert place is not None, key
        west, south, east, north = place["bbox"]
        assert -180 <= west <= east <= 180 and -90 <= south <= north <= 90, (key, place["bbox"])


async def test_a_box_just_inside_the_limits_is_watched_and_one_too_wide_is_refused(start):
    assert shape_of({"box": [0.0, 10.0, 149.5, 20.0]})[1] is None
    assert shape_of({"box": [0.0, 10.0, 151.0, 20.0]}) == (None, SHAPE_LARGE)
    client = await start(source="fake")
    assert (await client.post("/api/layers", json={"news": True})).status == 200
    made = await client.post("/api/areas", json={"name": "Wide", "shape": {"box": [0.0, 10.0, 149.5, 20.0]}},
                             headers=page(client))
    assert made.status == 201, await made.text()
    refused = await client.post("/api/areas", json={"name": "Too wide", "shape": {"box": [0.0, 10.0, 151.0, 20.0]}},
                                headers=page(client))
    assert refused.status == 400


# ------------------------------------------------------------------ asked twice, counted once

async def test_two_asks_at_the_same_rev_reuse_the_count(bench, busy):  # noqa: F811 (fixtures)
    one = Scripted("press-one")
    one.answers = [[story(1, "Greece: ferry crews strike", one, age=HOUR),
                    story(2, "Norway: pilots stop work", one, age=2 * HOUR)]]
    store = bench(one)
    await store.start()
    await settle(store)
    counted = []
    tally = busy.tally

    def counting(*args, **kwargs):
        counted.append(1)
        return tally(*args, **kwargs)
    busy.tally = counting
    first = store.busiest(busy, (), "fake")
    again = store.busiest(busy, (), "fake")
    assert again == first and len(counted) == 1
    # Other topics, other lists or another minute: counted again.
    store.busiest(busy, ("weather",), "fake")
    assert len(counted) == 2
    store.busiest(busy, (), "full")
    assert len(counted) == 3
    store.busiest(busy, (), "fake")
    assert len(counted) == 4
    store._clock.now += MINUTE
    store.busiest(busy, (), "fake")
    assert len(counted) == 5
    # The news changed (a new rev): counted again.
    rev = store.rev
    store._changed()
    assert store.rev == rev + 1
    store.busiest(busy, (), "fake")
    assert len(counted) == 6
    # A source switched off: counted again, and its story is gone.
    store.set_switches(["press-one"])
    assert store.busiest(busy, (), "fake")["places"] == []
    # The layer off: nothing kept.
    await store.stop()
    assert store._busy_memo is None
