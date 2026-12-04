"""News on the map (docs/ARCHITECTURE.md, "News on the map: what shows when,
topics, read pins"): the read marks kept in news-read.json, the route POST
/api/news/read, `read` and `tags` in rows, pins and sinking markers, the
setting `news_topics_off`, and the made-up crowd of the test route. No
network; every headline is made up.
"""

import asyncio
import json

import pytest

from conftest import next_message, open_ws
from engine.config import Settings
from engine.news.model import NewsItem
from engine.news.readmarks import KEEP_SECONDS, MOST, ReadMarks
from engine.protocol import DEFAULT_SETTINGS, news_topics_problem

P1 = "n:fake-press:0000000000a1"        # a circle, severity 1
B1 = "n:fake-alerts:0000000000b1"       # a circle, severity 3
A2 = "n:fake-press:0000000000a2"        # in the list only
D5 = "n:fake-alerts:0000000000d5"       # a sinking marker
NOW = 1_796_000_000.0


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


# ------------------------------------------------------------- the marks alone

def test_a_mark_is_kept_and_read_back(home):
    path = home / "news-read.json"
    marks = ReadMarks(path, clock=Clock())
    assert not marks.is_read(P1, 1)
    assert marks.mark(P1, 1) is True
    assert marks.mark(P1, 1) is False                 # nothing changed
    assert marks.is_read(P1, 1) and marks.is_read(P1, 0)
    assert json.loads(path.read_text(encoding="utf-8")) == {"version": 1, "read": {P1: [1, NOW]}}
    again = ReadMarks(path, clock=Clock())
    assert again.is_read(P1, 1) and len(again) == 1
    # Only ids, severities and times: nothing of the item itself.
    assert set(path.read_text(encoding="utf-8")) <= set('{}[]":,.0123456789abcdefnrsvpikotl-')


def test_worse_news_is_unread_again_and_milder_news_stays_read(home):
    marks = ReadMarks(home / "news-read.json", clock=Clock())
    marks.mark(B1, 2)
    assert marks.is_read(B1, 2) and marks.is_read(B1, 1)
    assert not marks.is_read(B1, 3)                   # upgraded from orange to red: it pulses again
    assert marks.mark(B1, 3) is True and marks.is_read(B1, 3)


@pytest.mark.parametrize("text", [
    "", "not json", "[]", '{"version": 2, "read": {}}', '{"version": 1, "read": []}', '{"version": 1}',
])
def test_a_file_of_another_shape_counts_as_empty(home, text):
    path = home / "news-read.json"
    path.write_text(text, encoding="utf-8")
    marks = ReadMarks(path, clock=Clock())
    assert len(marks) == 0
    marks.mark(P1, 1)                                 # and is replaced at the next marking
    assert json.loads(path.read_text(encoding="utf-8"))["read"] == {P1: [1, NOW]}


def test_entries_that_are_not_marks_are_dropped(home):
    path = home / "news-read.json"
    path.write_text(json.dumps({"version": 1, "read": {
        P1: [1, NOW], "not an id": [1, NOW], B1: [4, NOW], A2: [True, NOW], D5: [2, "yesterday"],
        "n:fake-press:0000000000a3": [1], "n:fake-press:0000000000a4": [0, NOW - 10],
    }}), encoding="utf-8")
    marks = ReadMarks(path, clock=Clock())
    assert sorted(marks.ids()) == [P1, "n:fake-press:0000000000a4"]


def test_at_most_two_thousand_marks_and_none_older_than_forty_days(home):
    clock = Clock()
    marks = ReadMarks(home / "news-read.json", clock=clock)
    old = "n:fake-press:00000000ffff"
    marks.mark(old, 1, NOW - KEEP_SECONDS - 1)
    for number in range(MOST + 5):
        marks.mark(f"n:fake-press:{number:012x}", 1, NOW + number)
    assert len(marks) == MOST
    assert old not in marks.ids()
    assert "n:fake-press:000000000000" not in marks.ids()      # the oldest markings went first
    assert f"n:fake-press:{MOST + 4:012x}" in marks.ids()


def test_a_file_that_cannot_be_written_keeps_the_marks_in_memory(home, caplog):
    folder = home / "news-read.json"
    folder.mkdir()                                    # a folder where the file should be: os.replace fails
    marks = ReadMarks(folder, clock=Clock())
    assert marks.mark(P1, 1) is True
    assert marks.is_read(P1, 1)
    assert "could not be written (" in caplog.text and str(home) not in caplog.text
    assert not (home / "news-read.json.tmp").exists()


def test_forget():
    marks = ReadMarks(None, clock=Clock())
    marks.mark(P1, 1)
    marks.mark(B1, 3)
    assert marks.forget([P1, A2]) is True and marks.ids() == [B1]
    assert marks.forget([A2]) is False


# ------------------------------------------------------------- the setting

def test_news_topics_off_is_checked():
    assert DEFAULT_SETTINGS["news_topics_off"] == []
    assert news_topics_problem([]) is None
    assert news_topics_problem(["strike", "security", "other"]) is None
    for bad in (None, "strike", {"strike": True}, ["wars"], ["strike", "strike"], [1], ["Strike"],
                ["sinking", "strike", "closure", "port", "chokepoint", "weather", "security", "accident",
                 "oil", "trade", "air", "other", "other"]):
        assert news_topics_problem(bad), bad


async def test_news_topics_off_is_saved_and_a_bad_one_means_all_ticked(start, home):
    client = await start(source="fake")
    assert (await (await client.get("/api/state")).json())["settings"]["news_topics_off"] == []
    answer = await client.put("/api/settings", json={"news_topics_off": ["trade", "oil"]})
    assert answer.status == 200 and (await answer.json())["news_topics_off"] == ["trade", "oil"]
    for bad in ("trade", ["wars"], ["oil", "oil"], None):
        answer = await client.put("/api/settings", json={"news_topics_off": bad})
        assert answer.status == 400 and "news_topics_off" in (await answer.json())["error"], bad
    again = await start(source="fake")                # read back from settings.json
    assert (await (await again.get("/api/state")).json())["settings"]["news_topics_off"] == ["trade", "oil"]
    # The engine filters nothing with it: the list and the pins are whole.
    await again.post("/api/layers", json={"news": True})
    assert (await (await again.get("/api/news")).json())["total"] == 17
    # A hand-edited value that fails is ignored at the start: every topic ticked.
    stored = json.loads((home / "settings.json").read_text(encoding="utf-8"))
    (home / "settings.json").write_text(json.dumps({**stored, "news_topics_off": ["wars"]}), encoding="utf-8")
    assert Settings(home / "settings.json").values["news_topics_off"] == []


# ------------------------------------------------------------- the route and the wire

async def test_rows_pins_and_sinking_markers_carry_tags_and_read(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"news": True})
    message = await next_message(ws, "news")
    pins = {pin[0]: pin for pin in message["pins"]}
    assert pins[P1][6:8] == [["strike", "port"], False]
    assert pins[B1][6:8] == [["weather"], False]
    sinks = {sink[0]: sink for sink in message["sinkings"]}
    assert sinks[D5][8:] == [["sinking", "accident"], False]
    listing = await (await client.get("/api/news")).json()
    assert all(row["read"] is False for row in listing["items"])
    assert (await (await client.get(f"/api/news/{P1}")).json())["read"] is False
    await ws.close()


async def test_marking_read(start, home):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"news": True})
    assert (await next_message(ws, "news"))["rev"] == 1
    answer = await client.post("/api/news/read", json={"ids": [P1, D5, A2, "n:fake-press:00000000beef"]})
    assert answer.status == 200
    assert (await answer.json()) == {"read": [P1, D5, A2]}       # the one not held is left out
    message = await next_message(ws, "news", timeout=8)
    assert message["rev"] == 2
    assert next(pin for pin in message["pins"] if pin[0] == P1)[7] is True
    assert next(pin for pin in message["pins"] if pin[0] == B1)[7] is False
    assert next(sink for sink in message["sinkings"] if sink[0] == D5)[9] is True
    rows = {row["id"]: row["read"] for row in (await (await client.get("/api/news")).json())["items"]}
    assert rows[P1] and rows[A2] and rows[D5] and not rows[B1]
    # Marked again: nothing changes, `rev` stays.
    assert (await (await client.post("/api/news/read", json={"ids": [P1]})).json()) == {"read": [P1]}
    assert client.engine.news.rev == 2
    # Kept in the data folder: ids, severities and times only.
    kept = json.loads((home / "news-read.json").read_text(encoding="utf-8"))
    assert sorted(kept["read"]) == sorted([P1, D5, A2]) and kept["read"][P1][0] == 1
    await ws.close()
    # The next start of the engine knows.
    again = await start(source="fake")
    await again.post("/api/layers", json={"news": True})
    rows = {row["id"]: row["read"] for row in (await (await again.get("/api/news")).json())["items"]}
    assert rows[P1] and rows[A2] and rows[D5] and not rows[B1]


@pytest.mark.parametrize("body", [
    {}, {"ids": []}, {"ids": P1}, {"ids": [P1, P1]}, {"ids": ["a1"]}, {"ids": [1]},
    {"ids": [P1], "more": 1}, {"ids": [f"n:fake-press:{n:012x}" for n in range(51)]},
])
async def test_a_bad_marking_is_refused(start, body):
    client = await start(source="fake")
    await client.post("/api/layers", json={"news": True})
    answer = await client.post("/api/news/read", json=body)
    assert answer.status == 400 and "ids" in (await answer.json())["error"]


async def test_marking_with_the_layer_off_marks_nothing(start, home):
    client = await start(source="fake")
    answer = await client.post("/api/news/read", json={"ids": [P1]})
    assert answer.status == 200 and (await answer.json()) == {"read": []}
    assert not (home / "news-read.json").exists()


async def test_a_mark_of_an_item_no_longer_held_is_forgotten(start, home):
    gone = "n:fake-press:00000000dead"                # a made-up source's item that is not there any more
    elsewhere = "n:press-example:0123456789ab"        # a source that has not answered: kept
    (home / "news-read.json").write_text(json.dumps({"version": 1, "read": {
        gone: [1, NOW], elsewhere: [1, NOW], P1: [1, NOW]}}), encoding="utf-8")
    client = await start(source="fake")
    await client.post("/api/layers", json={"news": True})
    kept = json.loads((home / "news-read.json").read_text(encoding="utf-8"))["read"]
    assert sorted(kept) == sorted([elsewhere, P1])


def test_an_item_that_comes_back_worse_pulses_again():
    from engine.news.store import NewsStore
    clock = Clock()
    store = NewsStore([], clock=clock)
    item = NewsItem(kind="alert", source_id="test", source="Test", key="k", title="Storm TESTWIND near the coast",
                    published=NOW, tags=["weather"], severity=2, lat=10.0, lon=20.0, located="source", id=B1)
    store._items[item.id] = item
    store._task = object()                            # as if running
    assert store.mark_read([B1]) == [B1]
    assert store.message()["pins"][0][7] is True
    item.severity = 3
    assert store.message()["pins"][0][7] is False
    item.severity = 1
    assert store.message()["pins"][0][7] is True
    store._task = None


# ------------------------------------------------------------- the crowd of the test route

async def test_the_crowd(start):
    client = await start(source="fake")
    answer = await client.post("/api/test/news", json={"crowd": 20})
    assert answer.status == 409                       # the layer is off
    ws = await open_ws(client)
    await client.post("/api/layers", json={"news": True})
    await next_message(ws, "news")
    for bad in (0, 201, "20", True, 2.5):
        answer = await client.post("/api/test/news", json={"crowd": bad})
        assert answer.status == 400, bad
    answer = await client.post("/api/test/news", json={"crowd": 150})
    ids = (await answer.json())["ids"]
    assert len(ids) == 150 and ids[0] == "n:fake-press:0000000c0001" and ids[-1] == "n:fake-press:0000000c0096"
    message = await next_message(ws, "news", timeout=8)
    assert message["total"] == 167 and len(message["pins"]) == 157 and message["alerts"] == []
    crowd = [pin for pin in message["pins"] if pin[0].startswith("n:fake-press:0000000c")]
    assert {pin[3] for pin in crowd} == {1, 2, 3}
    assert all(-90 <= pin[1] <= 90 and -180 <= pin[2] <= 180 for pin in crowd)
    assert crowd[0][5] == "Test crowd 1: made-up disruption number 1"
    # The same n gives the same items; a second crowd replaces the first.
    again = await (await client.post("/api/test/news", json={"crowd": 10})).json()
    assert again["ids"] == ids[:10]
    await asyncio.sleep(0)
    assert (await (await client.get("/api/news")).json())["total"] == 27
    await ws.close()
