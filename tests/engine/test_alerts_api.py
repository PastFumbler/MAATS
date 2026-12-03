"""Alerts (docs/ARCHITECTURE.md, "Alerts"): which news items arrive NEW, the
three-hour and ten-minute rules, the `alerts` and `sinkings` of the "news"
message, the setting `news_alerts`, and the test route POST /api/test/news
of --source fake. No network; every headline is made up.
"""

import asyncio
import re

import pytest

import engine.app as app_module
from conftest import next_message, open_ws
from engine.news.base import NewsSource
from engine.news.model import NewsItem
from engine.news.store import ALERT_SECONDS, ALERT_STALE_SECONDS, NewsStore

START = 1_796_000_000.0
MINUTE, HOUR = 60.0, 3600.0


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self):
        return self.now


class Scripted(NewsSource):
    def __init__(self, source_id="alerts-test", kind="alert"):
        super().__init__()
        self.id, self.label, self.kind = source_id, "Test alerts", kind
        self.keeps = "add" if kind == "press" else "replace"
        self.link_hosts = ("news.example.com",)
        self.answers: list = []

    async def fetch(self, fetcher, now):
        answer = self.answers.pop(0) if self.answers else None
        if isinstance(answer, Exception):
            raise answer
        return answer


def warning(number, severity=2, age=0.0, title=None, clock=None, **more):
    values = dict(kind="alert", source_id="alerts-test", source="Test alerts", key=f"event-{number}",
                  title=title or f"Made-up warning {number}", published=(clock.now if clock else START) - age,
                  tags=["weather"], severity=severity, lat=10.0, lon=20.0, located="source",
                  text="Made-up official text.", credit="Test alerts")
    values.update(more)
    return NewsItem(**values)


async def bench():
    clock = Clock()
    source = Scripted()
    store = NewsStore([source], clock=clock)
    await store.start()
    return store, source, clock


async def test_the_first_answer_is_the_fill_and_never_alerts():
    store, source, clock = await bench()
    try:
        source.answers = [[warning(1, 3), warning(2, 2)]]
        await store._poll(source)
        assert {item.arrival for item in store._items.values()} == {"fill"}
        assert store.message()["alerts"] == []
        # Later answers bring NEW items: the serious ones alert, newest arrival first.
        clock.now += 5 * MINUTE
        source.answers = [[warning(1, 3), warning(2, 2), warning(3, 2, clock=clock), warning(4, 1, clock=clock),
                           warning(5, 0, clock=clock)]]
        await store._poll(source)
        clock.now += MINUTE
        source.answers = [[warning(1, 3), warning(2, 2), warning(3, 2, clock=clock), warning(4, 1, clock=clock),
                           warning(5, 0, clock=clock),
                           warning(6, 3, clock=clock, title="Made-up severe warning six " + "word " * 40)]]
        await store._poll(source)
        message = store.message()
        assert [store._items[alert[0]].key for alert in message["alerts"]] == ["event-6", "event-3"]
        six = message["alerts"][0]
        assert six[1:3] == [3, "alert"] and len(six[3]) <= 120 and six[3].endswith("...")
        assert six[4:] == ["Test alerts", clock.now, clock.now, False, 10.0, 20.0]
        # An item that changes keeps its mark and the moment it arrived.
        clock.now += MINUTE
        source.answers = [[warning(1, 3), warning(2, 2), warning(3, 2, clock=clock, title="Made-up warning 3, updated")]]
        await store._poll(source)
        held = next(item for item in store._items.values() if item.key == "event-3")
        assert (held.arrival, held.seen, held.title) == ("new", START + 6 * MINUTE - MINUTE, "Made-up warning 3, updated")
        # Ten minutes after it arrived, it is out of the message (it is still in the list).
        clock.now = START + 6 * MINUTE + ALERT_SECONDS + 1
        assert store.message()["alerts"] == []
        assert store.listing()["total"] == 3
    finally:
        await store.stop()


async def test_an_old_story_added_late_does_not_alert():
    store, source, clock = await bench()
    try:
        source.answers = [[], [warning(1, 3, age=ALERT_STALE_SECONDS + 60), warning(2, 3, age=ALERT_STALE_SECONDS - 60)]]
        await store._poll(source)
        await store._poll(source)
        ids =[alert[0] for alert in store.message()["alerts"]]
        assert len(ids) == 1 and store._items[ids[0]].key == "event-2"
    finally:
        await store.stop()


async def test_switching_off_and_on_makes_the_next_answer_the_fill_again():
    store, source, clock = await bench()
    try:
        source.answers = [[]]
        await store._poll(source)
        assert source.filled
        await store.stop()
        await store.start()
        assert not source.filled
        source.answers = [[warning(1, 3)]]
        await store._poll(source)
        assert store.message()["alerts"] == []
        # The setting news_off, off and on: the same.
        store.set_switches([source.id])
        store.set_switches([])
        assert not source.filled
        source.answers = [[warning(1, 3), warning(2, 3)]]
        await store._poll(source)
        assert store.message()["alerts"] == []
        # A failed answer is not the fill: the next good one is.
        source.answers = [RuntimeError("made-up failure")]
        store.set_switches([source.id])
        store.set_switches([])
        await store._poll(source)
        source.answers = [[warning(1, 3), warning(2, 3), warning(3, 3)]]
        await store._poll(source)
        assert store.message()["alerts"] == []
    finally:
        await store.stop()


async def test_a_press_story_told_again_by_another_does_not_alert_twice():
    clock = Clock()
    press = Scripted("press-test", "press")
    store = NewsStore([press], clock=clock)
    await store.start()
    try:
        def story(n, title, site="news.example.com"):
            return NewsItem(kind="press", source_id="press-test", source=f"Publisher {n}",
                            key=f"https://{site}/{n}", title=title, published=clock.now,
                            tags=["strike", "port"], severity=2, link=f"https://{site}/{n}", credit="x")
        press.answers = [[], [story(1, "Dock workers walk out at the made-up port of Testhaven")]]
        await store._poll(press)
        await store._poll(press)
        assert len(store.message()["alerts"]) == 1
        press.answers = [[story(2, "Dock workers at the made-up port of Testhaven walk out")]]
        await store._poll(press)
        assert len(store.message()["alerts"]) == 1 and store.listing()["total"] == 1
    finally:
        await store.stop()


async def test_an_earlier_telling_that_arrives_later_keeps_the_id():
    """REVIEWED: a slower publisher's EARLIER telling took the story's place
    with a NEW id, so the window flashed the same story a second time."""
    clock = Clock()
    press = Scripted("press-test", "press")
    store = NewsStore([press], clock=clock)
    await store.start()
    try:
        def story(n, title, published):
            return NewsItem(kind="press", source_id="press-test", source=f"Publisher {n}",
                            key=f"https://news.example.com/{n}", title=title, published=published,
                            tags=["strike", "port"], severity=3, link=f"https://news.example.com/{n}", credit="x")
        press.answers = [[], [story(1, "Dock workers walk out at the made-up port of Testhaven", clock.now)]]
        await store._poll(press)
        await store._poll(press)
        first = [alert[0] for alert in store.message()["alerts"]]
        assert len(first) == 1
        clock.now += 2 * MINUTE
        press.answers = [[story(2, "Dock workers at the made-up port of Testhaven walk out", clock.now - 10 * MINUTE)]]
        await store._poll(press)
        assert [alert[0] for alert in store.message()["alerts"]] == first
        listing = store.listing()
        assert listing["total"] == 1
        row = listing["items"][0]
        assert row["id"] == first[0] and row["source"] == "Publisher 2"      # the earlier telling is shown
        assert store.link_of(first[0]) == "https://news.example.com/2"
        # Either telling coming again changes nothing.
        rev = store.rev
        press.answers = [[story(1, "Dock workers walk out at the made-up port of Testhaven", START),
                          story(2, "Dock workers at the made-up port of Testhaven walk out", clock.now - 10 * MINUTE)]]
        await store._poll(press)
        assert store.rev == rev and store.listing()["total"] == 1
    finally:
        await store.stop()


# ------------------------------------------------------------- the engine

async def test_the_setting_news_alerts(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["news_alerts"] is True
    answer = await client.put("/api/settings", json={"news_alerts": False})
    assert answer.status == 200 and (await answer.json())["news_alerts"] is False
    for bad in ("no", 0, None, [], {}):
        answer = await client.put("/api/settings", json={"news_alerts": bad})
        assert answer.status == 400 and "news_alerts" in (await answer.json())["error"], bad
    again = await start(source="fake")                 # read back from settings.json
    assert (await (await again.get("/api/state")).json())["settings"]["news_alerts"] is False


async def test_the_test_route_exists_with_source_fake_only(start):
    for source in ("none", "live"):
        client = await start(source=source)
        await client.post("/api/layers", json={"news": False})
        answer = await client.post("/api/test/news", json={"add": ["severe"]})
        assert answer.status == 404, source
    client = await start(source="fake")
    assert (await client.post("/api/test/news", json={"add": ["severe"]})).status == 409   # News is off
    await client.post("/api/layers", json={"news": True})
    for bad in ({}, {"add": []}, {"add": ["severe"] * 6}, {"add": ["nonsense"]}, {"add": "severe"},
                {"add": [1]}, {"add": ["severe"], "more": 1}):
        answer = await client.post("/api/test/news", json=bad)
        assert answer.status == 400, bad
    answer = await client.post("/api/test/news", data="add=severe",
                               headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert answer.status == 415
    other = await start(source="fake", signed_in=False)
    assert (await other.post("/api/test/news", json={"add": ["severe"]})).status == 401


async def test_made_up_items_arrive_and_alert(start, monkeypatch):
    monkeypatch.setattr(app_module, "NEWS_PUSH_SECONDS", 0.5)
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"news": True})
    first = await next_message(ws, "news")
    assert (first["rev"], first["alerts"]) == (1, [])
    answer = await client.post("/api/test/news", json={"add": ["notice", "serious", "severe", "sinking-ship",
                                                               "sinking-place"]})
    assert answer.status == 200
    ids = (await answer.json())["ids"]
    assert ids == ["n:fake-press:00000000e001", "n:fake-press:00000000e002", "n:fake-alerts:00000000e003",
                   "n:fake-press:00000000e004", "n:fake-press:00000000e005"]
    assert all(re.match(r"^n:[a-z0-9-]+:[0-9a-f]{12}$", item_id) for item_id in ids)
    message = await next_message(ws, "news", timeout=8)
    assert (message["rev"], message["total"]) == (2, 22)
    # Newest arrival first; same moment: by id. The notice (severity 1) does not alert.
    assert sorted(alert[0] for alert in message["alerts"]) == sorted(ids[1:])
    alerts = {alert[0]: alert for alert in message["alerts"]}
    assert alerts[ids[1]][1:5] == [2, "press", "Test warning 1: dock workers walk out at the Port of Antwerp",
                                   "Example Shipping Daily"]
    assert alerts[ids[2]][1:5] == [3, "alert", "Test severe 1: tropical cyclone TESTTWO near the Bay of Bengal",
                                   "Test alerts"]
    assert alerts[ids[2]][7:] == [False, 15.0, 88.0]
    assert alerts[ids[3]][7] is True and alerts[ids[4]][7] is True
    assert alerts[ids[1]][5] == alerts[ids[1]][6]           # published and seen: the moment of the request

    async def row(item_id):
        return await (await client.get(f"/api/news/{item_id}")).json()
    notice = await row(ids[0])
    assert (notice["tags"], notice["severity"], notice["place"], notice["ping"]) == (
        ["port", "weather"], 1, "Port of Rotterdam", True)        # (tags in the fixed order)
    serious = await row(ids[1])
    assert (serious["tags"], serious["severity"], serious["place"]) == (["strike", "port"], 2, "Port of Antwerp")
    severe = await row(ids[2])
    assert (severe["kind"], severe["text"], severe["located"]) == ("alert", "This is made-up test data.", "source")
    ship = await row(ids[3])                                 # Ships is off: the approximate area
    assert (ship["placement"], ship["place"], ship["tags"]) == (
        "area", "Sea off Singapore (approximate area)", ["sinking", "accident"])
    place = await row(ids[4])
    assert (place["placement"], place["place"]) == ("headline", "Kiel Canal")
    assert {sink[0] for sink in message["sinkings"]} >= {ids[3], ids[4]}

    # A second request: the number counts up, and so do the ids.
    answer = await client.post("/api/test/news", json={"add": ["sinking-area", "sinking-list"]})
    area_id, list_id = (await answer.json())["ids"]
    assert (area_id, list_id) == ("n:fake-press:00000000e006", "n:fake-press:00000000e007")
    area = await row(area_id)
    assert (area["title"], area["placement"], area["place"]) == (
        "Test sinking 2: trawler foundered off Cyprus", "area", "Sea off Cyprus (approximate area)")
    nowhere = await row(list_id)
    assert (nowhere["placement"], nowhere["lat"], nowhere["ping"]) == ("list", None, False)
    message = await next_message(ws, "news", timeout=8)
    assert message["rev"] == 3 and list_id in [alert[0] for alert in message["alerts"]]
    assert list_id not in [sink[0] for sink in message["sinkings"]]  # no position: in the list only
    # The engine sends the alerts whatever the setting says: the setting is the window's.
    await client.put("/api/settings", json={"news_alerts": False})
    assert len(client.engine.news.message()["alerts"]) == 6
    # Off and on again: the same alerts come back (the window ignores the ids of its first message).
    await client.post("/api/layers", json={"news": False})
    assert (await next_message(ws, "news"))["alerts"] == []
    await client.post("/api/layers", json={"news": True})
    assert len((await next_message(ws, "news"))["alerts"]) == 6
    await ws.close()


async def test_a_sinking_at_a_made_up_ship(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"news": True, "ships": True})
    began = asyncio.get_running_loop().time()
    rows = {row["id"][-2:]: row for row in (await (await client.get("/api/news?tag=sinking")).json())["items"]}
    if rows["d1"]["placement"] != "ship":
        # The ship turns up with the Ships layer: the item follows within 15 seconds.
        async with asyncio.timeout(16):
            while rows["d1"]["placement"] != "ship":
                await asyncio.sleep(0.2)
                rows = {row["id"][-2:]: row for row in
                        (await (await client.get("/api/news?tag=sinking")).json())["items"]}
    assert asyncio.get_running_loop().time() - began < 5     # the ships came in a moment later: looked at again
    d1 = rows["d1"]
    assert (d1["placement"], d1["located"], d1["place"], d1["ship_id"], d1["ship_name"], d1["lat"], d1["lon"]) == (
        "ship", "ship", "SILVER TESTWAVE", "s:200000001", "SILVER TESTWAVE", 45.8, -6.2)
    assert d1["ship_ts"] is not None
    answer = await client.post("/api/test/news", json={"add": ["sinking-ship"]})
    item = await (await client.get(f"/api/news/{(await answer.json())['ids'][0]}")).json()
    assert (item["placement"], item["ship_name"], item["lat"], item["lon"]) == ("ship", "NORTHERN TESTER", 1.2, 103.9)
    # Ships off: the ship placement stays, at the ship's last known position.
    await client.post("/api/layers", json={"ships": False})
    await asyncio.sleep(0.3)
    d1 = await (await client.get("/api/news/n:fake-press:0000000000d1")).json()
    assert (d1["placement"], d1["lat"], d1["lon"]) == ("ship", 45.8, -6.2)
    message = client.engine.news.message()
    assert message["sinkings"][0][6:8] == ["ship", item["ship_id"]] or message["sinkings"][1][6:8] == [
        "ship", "s:200000001"]


async def test_turning_ships_on_after_news_moves_the_item_and_rev(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"news": True})
    assert (await next_message(ws, "news"))["rev"] == 1
    await client.post("/api/layers", json={"ships": True})
    message = await next_message(ws, "news", timeout=20)
    assert message["rev"] == 2
    d1 = next(sink for sink in message["sinkings"] if sink[0].endswith("d1"))
    assert d1 == ["n:fake-press:0000000000d1", 45.8, -6.2, 2, "press",
                  "Crew abandon ship as 'Silver Testwave' takes on water in the Bay of Biscay", "ship",
                  "s:200000001", ["sinking", "accident"], False]
    await ws.close()


def test_the_constants():
    assert ALERT_SECONDS == 600 and ALERT_STALE_SECONDS == 3 * 3600
    import engine.news.store as store_module
    assert (store_module.ALERTS_MAX, store_module.SINKINGS_MAX, store_module.SHIP_PLACE_SECONDS,
            store_module.SHIP_MOVED_KM) == (20, 50, 15.0, 1.0)


@pytest.mark.parametrize("kind", ["notice", "serious", "severe", "sinking-ship", "sinking-place", "sinking-area",
                                  "sinking-list"])
def test_every_test_kind_is_what_the_word_rules_say(kind):
    from engine.news.fake import TEST_KINDS
    from engine.news.sinking import is_sinking
    from engine.news.topics import tags_of
    _source, title, tags, _severity, _position = TEST_KINDS[kind]
    title = title.format(n=1)
    assert is_sinking(title) == kind.startswith("sinking")
    if kind != "severe":
        assert set(tags) <= set(tags_of(title)), title
