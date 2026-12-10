"""The news store: nothing asked until it is switched on, the pacing, the
back-off, one story once, the ceiling, the filters, the pins.

No network at all: the sources here are scripted, and the clock is the
test's own. Every headline is made up.
"""

import asyncio

import pytest

from engine.cameras.base import Busy, SourceError
from engine.news.base import NewsSource
from engine.news import model
from engine.news.model import PINS_MAX, NewsItem
from engine.news.store import NewsStore, off_listing, same_story, significant_words

START = 1_796_000_000.0
MINUTE, HOUR, DAY = 60.0, 3600.0, 86400.0


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self) -> float:
        return self.now


class Scripted(NewsSource):
    """A source that answers what the test tells it to, and counts how often it is asked."""

    def __init__(self, source_id="press-one", label="Example Shipping Daily", kind="press",
                 period=15 * MINUTE, link_hosts=("news.example.com",)):
        super().__init__()
        self.id, self.label, self.kind, self.period = source_id, label, kind, period
        self.keeps = "add" if kind == "press" else "replace"
        self.link_hosts = link_hosts
        self.credit, self.link, self.credit_detail = label, "https://news.example.com/", f"About {label}."
        self.answers: list = []
        self.asked: list[float] = []
        self.oil = None
        self.oil_changed = False

    async def fetch(self, fetcher, now):
        self.asked.append(now)
        answer = self.answers.pop(0) if self.answers else None
        if isinstance(answer, Exception):
            raise answer
        return answer


def story(number, title=None, source: Scripted | None = None, age=0.0, **more):
    name = source.label if source else "Example Shipping Daily"
    host = (source.link_hosts[0] if source and source.link_hosts else "news.example.com")
    values = dict(kind="press", source_id=source.id if source else "press-one", source=name,
                  key=f"https://{host}/story/{number}",
                  title=title or f"Made-up story number {number} about nothing",
                  published=START - age, tags=["other"], link=f"https://{host}/story/{number}",
                  credit=name, leaves=START - age + 7 * DAY)
    values.update(more)
    return NewsItem(**values)


def alert(number, source: Scripted, severity=2, **more):
    values = dict(kind="alert", source_id=source.id, source=source.label, key=f"event-{number}",
                  title=f"Made-up alert {number}", published=START - number, tags=["weather"],
                  severity=severity, lat=10.0 + number, lon=20.0, located="source",
                  text="Made-up official text.", credit="Test alerts")
    values.update(more)
    return NewsItem(**values)


class Bench:
    """A store with a clock of its own; `settle` lets its loop do what is due."""

    def __init__(self, *sources, switched_off=(), switched_on=()):
        self.clock = Clock()
        self.store = NewsStore(list(sources), switched_off=switched_off, clock=self.clock,
                               switched_on=switched_on)
        self.changes = 0
        self.store.on_change = self._count

    def _count(self):
        self.changes += 1

    async def settle(self):
        for _ in range(4):
            self.store._poke.set()
            await asyncio.sleep(0.02)

    async def later(self, seconds):
        self.clock.now += seconds
        await self.settle()


@pytest.fixture
async def bench():
    made: list[Bench] = []

    def make(*sources, **more) -> Bench:
        made.append(Bench(*sources, **more))
        return made[-1]
    yield make
    for one in made:
        await one.store.stop()


# -------------------------------------------------- nothing until switched on

async def test_nobody_is_asked_until_the_layer_is_on_and_everything_stops_when_it_is_off(bench):
    feed = Scripted()
    feed.answers = [[story(1), story(2)]]
    b = bench(feed)
    await b.settle()
    assert feed.asked == [] and b.store.running is False
    assert b.store.listing() == off_listing() and b.store.message()["rev"] == 0
    assert b.store.status()[0]["state"] == "off"

    await b.store.start()
    assert b.store.status()[0]["state"] == "connecting"
    await b.settle()
    assert feed.asked == [START]
    listing = b.store.listing()
    assert (listing["on"], listing["total"], len(listing["items"])) == (True, 2, 2)
    entry = b.store.status()[0]
    assert entry == {"id": "press-one", "label": "Example Shipping Daily", "kind": "news",
                     "state": "live", "detail": "", "count": 2, "age": 0,
                     "credit": "Example Shipping Daily", "link": "https://news.example.com/",
                     "credit_detail": "About Example Shipping Daily.", "enabled": True, "opt_in": False}

    await b.store.stop()
    await b.later(2 * HOUR)
    assert feed.asked == [START]                            # every request stops
    # None of it is given out while the layer is off ...
    assert b.store.listing() == off_listing()
    assert b.store.message() == {"t": "news", "rev": 0, "total": 0, "pins": [], "oil": None,
                                 "alerts": [], "sinkings": []}
    assert b.store.get(listing["items"][0]["id"]) is None
    assert b.store.link_of(listing["items"][0]["id"]) is None
    assert b.store.status()[0] | {"state": "off", "count": 0, "age": None} == b.store.status()[0]


async def test_off_and_on_again_inside_a_feeds_period_asks_nobody(bench):
    feed = Scripted()
    feed.answers = [[story(1)]]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    rev = b.store.rev
    await b.store.stop()
    b.clock.now += 5 * MINUTE
    await b.store.start()
    await b.settle()
    assert feed.asked == [START]                            # no request was brought forward
    assert b.store.listing()["total"] == 1                  # ... and what was held is back at once
    assert b.store.rev > rev                                # a window must read the list again
    assert b.store.status()[0]["state"] == "live"
    await b.later(10 * MINUTE + 1)                          # the period is over: now it is asked
    assert feed.asked == [START, START + 15 * MINUTE + 1]


async def test_each_source_keeps_to_its_own_period(bench):
    quick, slow = Scripted("press-one"), Scripted("alerts", "Test alerts", "alert", period=6 * HOUR)
    b = bench(quick, slow)
    await b.store.start()
    await b.settle()
    for _ in range(4):
        await b.later(15 * MINUTE + 1)
    assert len(quick.asked) == 5 and len(slow.asked) == 1
    gaps = [later - earlier for earlier, later in zip(quick.asked, quick.asked[1:])]
    assert min(gaps) >= 15 * MINUTE


# ------------------------------------------------------------------ failures

async def test_a_failure_backs_off_by_doubling_and_says_so(bench):
    feed = Scripted()
    feed.answers = [SourceError("the service answered HTTP 500"), SourceError("no"), [story(1)],
                    SourceError("the feed is not readable XML")]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    entry = b.store.status()[0]
    assert entry["state"] == "error" and entry["count"] == 0 and entry["age"] is None
    assert entry["detail"] == "Example Shipping Daily: the service answered HTTP 500; trying again in 15 min"
    await b.later(14 * MINUTE)
    assert len(feed.asked) == 1                             # not before the 15 minutes are over
    await b.later(MINUTE + 1)
    assert len(feed.asked) == 2 and "trying again in 30 min" in b.store.status()[0]["detail"]
    await b.later(29 * MINUTE)
    assert len(feed.asked) == 2
    await b.later(MINUTE + 1)
    assert len(feed.asked) == 3 and b.store.status()[0]["state"] == "live"
    assert b.store.status()[0]["detail"] == ""
    # A failure after a good answer: the older answer stays on show, marked stale.
    await b.later(15 * MINUTE + 1)
    entry = b.store.status()[0]
    assert (entry["state"], entry["count"]) == ("stale", 1) and "trying again in 15 min" in entry["detail"]
    assert b.store.listing()["total"] == 1


async def test_asked_to_slow_down_waits_as_long_as_it_is_told_and_at_most_six_hours_between_tries(bench):
    feed = Scripted()
    feed.answers = [Busy(2 * HOUR)] + [SourceError("no")] * 8
    b = bench(feed)
    await b.store.start()
    await b.settle()
    assert "trying again in 2 h" in b.store.status()[0]["detail"]
    await b.later(2 * HOUR - 60)
    assert len(feed.asked) == 1
    await b.later(61)
    assert len(feed.asked) == 2
    for _ in range(8):
        await b.later(6 * HOUR + 1)
    gaps = [later - earlier for earlier, later in zip(feed.asked, feed.asked[1:])]
    assert max(gaps) <= 6 * HOUR + 2 and len(feed.asked) == 10


async def test_one_sources_fault_does_not_stop_the_others(bench):
    broken, fine = Scripted("press-one"), Scripted("press-two", "Example Freight Wire")
    broken.answers = [RuntimeError("a bug in the reader")]
    fine.answers = [[story(1, source=fine)]]
    b = bench(broken, fine)
    await b.store.start()
    await b.settle()
    states = {entry["id"]: entry for entry in b.store.status()}
    assert states["press-one"]["state"] == "error"
    assert "its answer could not be read" in states["press-one"]["detail"]
    assert "bug" not in states["press-one"]["detail"]
    assert (states["press-two"]["state"], states["press-two"]["count"]) == ("live", 1)


async def test_a_source_that_failed_still_says_so_after_the_layer_was_off_and_on(bench):
    feed, other = Scripted(), Scripted("press-two", "Example Freight Wire")
    feed.answers = [SourceError("could not reach the service (ClientConnectorError)")]
    other.answers = [[story(1, source=other)]]
    b = bench(feed, other)
    await b.store.start()
    await b.settle()
    before = {entry["id"]: entry for entry in b.store.status()}
    assert before["press-one"]["state"] == "error" and "trying again in 15 min" in before["press-one"]["detail"]
    await b.store.stop()
    b.clock.now += 5 * MINUTE
    await b.store.start()
    after = {entry["id"]: entry for entry in b.store.status()}
    # Not "connecting": it has failed, and its next try is ten minutes away.
    assert after["press-one"]["state"] == "error"
    assert after["press-one"]["detail"] == ("Example Shipping Daily: could not reach the service "
                                            "(ClientConnectorError); trying again in 10 min")
    assert after["press-two"]["state"] == "live" and len(feed.asked) == 1     # nobody was asked early
    # Once it answers, the reason is gone for good.
    feed.answers = [[story(2)]]
    await b.later(10 * MINUTE + 1)
    entry = b.store.status()[0]
    assert (entry["state"], entry["detail"]) == ("live", "") and feed.problem == ""


# ------------------------------------------------------------ one story once

def test_which_headlines_tell_the_same_story():
    a = significant_words("Dock workers walk out at the Port of Rotterdam")
    assert a == {"dock", "worker", "walk", "port", "rotterdam"}       # "workers" and "worker" are one word
    assert same_story(a, significant_words("Rotterdam port dock workers walk out over pay"))
    assert not same_story(a, significant_words("Port of Rotterdam reports record volumes"))
    assert not same_story(significant_words("Rates rise"), significant_words("Rates rise"))  # too few words
    # A long headline and a short one about the same thing: most of the shorter one's words.
    long = significant_words("Made-up Carrier and Example Lines merge three northern depots into one large hub")
    short = significant_words("Example Lines and Made-up Carrier combine northern depots")
    assert same_story(long, short)
    # Three words in common are enough only when both were placed at the same spot.
    one = significant_words("Navy strikes craft laying mines near the strait")
    two = significant_words("Mines found in strait, navy says")
    assert not same_story(one, two) and same_story(one, two, same_place=True)
    # One publisher's own two headlines: only when nearly the same.
    assert same_story(a, significant_words("Dock workers walk out at Rotterdam port again"), same_publisher=True)
    assert not same_story(significant_words("Example dry index rises on capesize gains"),
                          significant_words("Example dry index falls on capesize losses"), same_publisher=True)


async def test_the_same_story_from_two_publishers_is_one_item(bench):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire",
                                               link_hosts=("freight.example.org",))
    one.answers = [[story(1, "Tanker and bulk carrier collide in the Singapore Strait", one, age=2 * HOUR)]]
    two.answers = [[story(1, "Bulk carrier and tanker collide in Singapore Strait, no injuries", two, age=HOUR),
                    story(2, "Container rates ease on Asia to Europe lanes", two, age=HOUR)]]
    b = bench(one, two)
    await b.store.start()
    await b.settle()
    items = b.store.listing()["items"]
    assert [item["title"] for item in items] == [
        "Container rates ease on Asia to Europe lanes",
        "Tanker and bulk carrier collide in the Singapore Strait"]         # the earlier telling is kept
    collision = items[1]
    assert (collision["source"], collision["also"]) == ("Example Shipping Daily", ["Example Freight Wire"])
    assert collision["link_site"] == "news.example.com"
    assert b.store.merged == 1
    # The feed carries the story again next time: still one item, and nothing changed.
    rev = b.store.rev
    two.answers = [[story(1, "Bulk carrier and tanker collide in Singapore Strait, no injuries", two, age=HOUR)]]
    await b.later(15 * MINUTE + 1)
    assert b.store.listing()["total"] == 2 and b.store.rev == rev
    counts = {entry["id"]: entry["count"] for entry in b.store.status()}
    assert counts == {"press-one": 1, "press-two": 1}


async def test_the_earlier_telling_wins_even_when_it_arrives_second(bench):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire",
                                               link_hosts=("freight.example.org",))
    one.answers = [[story(1, "Bulk carrier and tanker collide in Singapore Strait, no injuries", one, age=HOUR)]]
    two.answers = [[story(9, "Tanker and bulk carrier collide in the Singapore Strait", two, age=3 * HOUR)]]
    b = bench(one, two)
    await b.store.start()
    await b.settle()
    (item,) = b.store.listing()["items"]
    assert (item["source"], item["also"]) == ("Example Freight Wire", ["Example Shipping Daily"])
    # The story keeps the id it was first held under (the contract: an id stays the same for as
    # long as the item is held; REVIEWED: a new id flashed its alert a second time).
    assert item["id"].startswith("n:press-one:") and item["link_site"] == "freight.example.org"
    assert b.store.link_of(item["id"]).startswith("https://freight.example.org/")


async def test_what_is_not_the_same_story_stays_apart(bench):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire",
                                               link_hosts=("freight.example.org",))
    one.answers = [[
        story(1, "Tanker and bulk carrier collide in the Singapore Strait", one, age=3 * DAY),
        story(2, "Dock workers walk out at the Port of Rotterdam", one, age=HOUR),
        # The same publisher, a daily column and a numbered series: separate stories.
        story(3, "Example dry index rises on capesize gains", one, age=2 * HOUR),
        story(4, "Example dry index falls on capesize losses", one, age=3 * HOUR),
        story(5, "Made-up tanker market report for week 48", one, age=4 * HOUR),
        story(6, "Made-up tanker market report for week 49", one, age=5 * HOUR),
        # The same words about two different ports: two walkouts.
        story(7, "Dock workers walk out at the Port of Antwerp", one, age=6 * HOUR,
              lat=51.27, lon=4.34, place="Port of Antwerp", located="headline"),
    ]]
    two.answers = [[story(1, "Tanker and bulk carrier collide in the Singapore Strait", two, age=HOUR),
                    story(2, "Dock workers walk out at the Port of Rotterdam", two, age=90 * MINUTE,
                          lat=51.95, lon=4.14, place="Port of Rotterdam", located="headline")]]
    b = bench(one, two)
    await b.store.start()
    await b.settle()
    # Three days apart is another collision. Only the Rotterdam walkout is told twice (two publishers).
    assert b.store.listing()["total"] == 8 and b.store.merged == 1


async def test_one_publisher_telling_its_own_story_twice_is_one_item(bench):
    feed = Scripted()
    feed.answers = [[
        story(1, "Made-up coaster feared lost off Testland after a collision", feed, age=3 * HOUR),
        story(2, "Made-up coaster feared lost off Testland after a collision, crew rescued", feed, age=HOUR),
        story(3, "Made-up coaster feared lost off Testland after a collision", feed, age=20 * HOUR),
    ]]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    items = b.store.listing()["items"]
    # The two tellings three hours apart are one item (the earlier), named once;
    # the one of 17 hours before is another day's story.
    assert [item["published"] for item in items] == [START - 3 * HOUR, START - 20 * HOUR]
    assert all(item["also"] == [] for item in items) and b.store.merged == 1
    assert b.store.status()[0]["count"] == 2


async def test_the_same_link_in_two_feeds_is_one_item(bench):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire")
    one.answers = [[story(1, "Rates ease", one)]]
    two.answers = [[NewsItem(kind="press", source_id="press-two", source="Example Freight Wire",
                             key="https://news.example.com/story/1", title="Rates ease, says wire",
                             published=START, tags=["trade"], link="https://news.example.com/story/1")]]
    b = bench(one, two)
    await b.store.start()
    await b.settle()
    (item,) = b.store.listing()["items"]
    assert (item["title"], item["also"]) == ("Rates ease", ["Example Freight Wire"])


async def test_a_changed_headline_is_shown_as_it_now_stands_under_the_same_id(bench):
    feed = Scripted()
    feed.answers = [[story(1, "Port closed after fire", age=HOUR)],
                    [story(1, "Port reopens after fire", age=10 * MINUTE)]]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    (before,) = b.store.listing()["items"]
    await b.later(15 * MINUTE + 1)
    (after,) = b.store.listing()["items"]
    assert after["title"] == "Port reopens after fire" and after["id"] == before["id"]
    assert after["published"] == before["published"]


async def test_official_items_are_never_merged_with_press(bench):
    press, alerts = Scripted("press-one"), Scripted("alerts", "Test alerts", "alert")
    press.answers = [[story(1, "Earthquake of magnitude 6.4 east of Honshu shuts ports")]]
    alerts.answers = [[alert(1, alerts, title="Earthquake of magnitude 6.4 east of Honshu")]]
    b = bench(press, alerts)
    await b.store.start()
    await b.settle()
    assert b.store.listing()["total"] == 2 and b.store.merged == 0


# --------------------------------------------------- what leaves, and when

async def test_an_alert_leaves_when_its_service_no_longer_lists_it(bench):
    alerts = Scripted("alerts", "Test alerts", "alert")
    alerts.answers = [[alert(1, alerts), alert(2, alerts)], [alert(2, alerts)], None, []]
    b = bench(alerts)
    await b.store.start()
    await b.settle()
    assert b.store.listing()["total"] == 2 and len(b.store.message()["pins"]) == 2
    await b.later(15 * MINUTE + 1)
    assert [item["title"] for item in b.store.listing()["items"]] == ["Made-up alert 2"]
    rev = b.store.rev
    await b.later(15 * MINUTE + 1)                          # "nothing new": it stays
    assert b.store.listing()["total"] == 1 and b.store.rev == rev and b.changes == 2
    await b.later(15 * MINUTE + 1)                          # an empty list: it goes
    assert b.store.listing()["total"] == 0 and b.store.message()["pins"] == []


async def test_a_press_story_leaves_after_seven_days(bench):
    feed = Scripted()
    feed.answers = [[story(1, age=6 * DAY + 23 * HOUR), story(2, age=HOUR), story(3, age=8 * DAY)]]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    assert b.store.listing()["total"] == 2                  # the one of eight days ago was never taken
    rev = b.store.rev
    await b.later(2 * HOUR)
    assert [item["title"] for item in b.store.listing()["items"]] == ["Made-up story number 2 about nothing"]
    assert b.store.rev > rev


def test_the_store_holds_three_thousand_items_and_a_hundred_of_one_feed():
    assert model.CEILING == 3000 and model.PRESS_PER_SOURCE_MAX == 100


async def test_the_ceiling_drops_the_oldest_press_stories_that_are_not_on_the_map(bench, monkeypatch):
    # A smaller ceiling, and no cap per feed, keep this quick (the store reads its own module's names).
    CEILING = 300
    monkeypatch.setattr("engine.news.store.CEILING", CEILING)
    monkeypatch.setattr("engine.news.store.PRESS_PER_SOURCE_MAX", 10_000)
    feed, alerts = Scripted(), Scripted("alerts", "Test alerts", "alert")
    stories = [story(n, age=n * MINUTE) for n in range(1, CEILING + 20)]
    # The very oldest story is on the map: it must outlive younger ones that are not.
    stories.append(story(999, "Dock workers walk out", age=5 * DAY, tags=["strike"], severity=1,
                         lat=51.95, lon=4.14, place="Port of Example", located="headline"))
    feed.answers = [list(stories), list(stories)]
    alerts.answers = [[alert(n, alerts) for n in range(5)]]
    b = bench(alerts, feed)
    await b.store.start()
    await b.settle()
    listing = b.store.listing()
    assert listing["total"] == CEILING == len(listing["items"])
    titles = {item["title"] for item in listing["items"]}
    assert "Dock workers walk out" in titles
    assert sum(1 for item in listing["items"] if item["kind"] == "alert") == 5
    assert "Made-up story number 1 about nothing" in titles                 # the newest stayed
    assert f"Made-up story number {CEILING + 19} about nothing" not in titles   # the oldest went
    # The feed still carries what was pushed out: it is not taken in again, and nothing changes.
    rev = b.store.rev
    await b.later(15 * MINUTE + 1)
    assert b.store.listing()["total"] == CEILING and b.store.rev == rev


# -------------------------------------------------------- the list and the pins

async def test_the_list_is_newest_first_and_the_filters_combine(bench):
    feed, alerts = Scripted(), Scripted("alerts", "Test alerts", "alert")
    feed.answers = [[
        story(1, "Dock workers walk out", age=10 * MINUTE, tags=["strike", "port"], severity=1,
              lat=51.95, lon=4.14, place="Port of Example", located="headline"),
        story(2, "Rates ease", age=20 * MINUTE, tags=["trade"]),
        story(3, "New cranes arrive", age=30 * MINUTE, tags=["port"], lat=-4.05, lon=39.65,
              place="Port of Test", located="headline"),
        story(4, "Same minute as the cranes", age=30 * MINUTE, tags=["port"]),
    ]]
    alerts.answers = [[alert(1, alerts, lat=-17.0, lon=178.0, published=START - 5 * MINUTE)]]
    b = bench(feed, alerts)
    await b.store.start()
    await b.settle()
    everything = b.store.listing()
    assert [item["published"] for item in everything["items"]] == sorted(
        (item["published"] for item in everything["items"]), reverse=True)
    same_minute = [item["id"] for item in everything["items"][-2:]]
    assert same_minute == sorted(same_minute)               # ties by id
    assert everything["tags"] == [
        ["sinking", "Sinking", 0], ["strike", "Strike", 1], ["closure", "Closure", 0], ["port", "Port", 3],
        ["chokepoint", "Canal or strait", 0], ["weather", "Weather and hazards", 1],
        ["security", "Conflict and security", 0], ["accident", "Accident", 0],
        ["oil", "Oil and fuel", 0], ["trade", "Rates and trade", 1], ["air", "Air cargo", 0],
        ["other", "Other", 0]]

    def titles(**filters):
        answer = b.store.listing(**filters)
        assert (answer["total"], answer["tags"]) == (5, everything["tags"])   # whatever the filter
        return [item["title"] for item in answer["items"]]
    assert titles(tag="port") == ["Dock workers walk out", "New cranes arrive", "Same minute as the cranes"] \
        or titles(tag="port")[0] == "Dock workers walk out"
    assert len(titles(tag="port")) == 3
    assert titles(map_only=True) == ["Made-up alert 1", "Dock workers walk out"]
    assert titles(tag="port", map_only=True) == ["Dock workers walk out"]
    assert titles(bbox=(0.0, 40.0, 10.0, 60.0)) == ["Dock workers walk out"]
    assert titles(bbox=(170.0, -30.0, -170.0, 0.0)) == ["Made-up alert 1"]   # across the 180 degree line
    assert titles(bbox=(-180.0, -90.0, 180.0, 90.0)) == ["Made-up alert 1", "Dock workers walk out",
                                                         "New cranes arrive"]
    assert titles(limit=2) == ["Made-up alert 1", "Dock workers walk out"]
    assert titles(tag="air") == []


async def test_the_message_carries_the_pins_and_never_the_list(bench):
    alerts = Scripted("alerts", "Test alerts", "alert")
    alerts.answers = [[alert(n, alerts, lat=n * 0.25, title=f"Alert {n} " + "word " * 60)
                       for n in range(PINS_MAX + 30)]]
    b = bench(alerts)
    await b.store.start()
    await b.settle()
    message = b.store.message()
    assert set(message) == {"t", "rev", "total", "pins", "oil", "alerts", "sinkings"} and message["t"] == "news"
    assert message["total"] == PINS_MAX + 30 and len(message["pins"]) == PINS_MAX
    assert message["rev"] == b.store.rev == b.store.listing()["rev"]
    first = message["pins"][0]
    assert first[0].startswith("n:alerts:") and first[1:5] == [0.0, 20.0, 2, "alert"]
    assert len(first[5]) <= 120 and first[5].startswith("Alert 0 ")
    # Newest first.
    assert [pin[5].split()[1] for pin in message["pins"][:3]] == ["0", "1", "2"]


async def test_past_the_pin_limit_the_most_severe_are_kept_before_the_newest(bench):
    # "News on the map", 1: more pins than PINS_MAX: the oldest are severe and must still reach the map.
    alerts = Scripted("alerts", "Test alerts", "alert")
    count = PINS_MAX + 20
    alerts.answers = [[alert(n, alerts, severity=3 if n >= count - 3 else 1, lat=n * 0.2)
                       for n in range(count)]]
    b = bench(alerts)
    await b.store.start()
    await b.settle()
    pins = b.store.message()["pins"]
    assert len(pins) == PINS_MAX
    numbers = [int(pin[5].split()[-1]) for pin in pins]
    # The three oldest (severity 3) are there, the 23 oldest of the mild ones are not...
    assert {count - 3, count - 2, count - 1} <= set(numbers)
    assert all(n not in numbers for n in range(PINS_MAX - 3, count - 3))
    # ... and the pins still come newest first.
    assert numbers == sorted(numbers)


async def test_rev_grows_only_when_a_window_could_see_a_difference(bench):
    feed = Scripted()
    feed.answers = [[story(1)], [story(1)], None, [story(1), story(2)]]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    rev, changes = b.store.rev, b.changes
    assert changes == 1
    await b.later(15 * MINUTE + 1)                          # the same story again
    await b.later(15 * MINUTE + 1)                          # "nothing new"
    assert (b.store.rev, b.changes) == (rev, changes)
    await b.later(15 * MINUTE + 1)                          # a new story
    assert (b.store.rev, b.changes) == (rev + 1, changes + 1)


async def test_the_oil_price_rides_along_and_a_new_figure_is_a_change(bench):
    oil = Scripted("oil", "Brent oil price", "oil", period=6 * HOUR)
    figure = {"brent": 80.25, "previous": 79.9, "date": "2026-11-24", "credit": "Test", "link": None}

    async def fetch(fetcher, now, calls=[]):
        calls.append(now)
        oil.oil = dict(figure, brent=80.25 + len(calls) - 1)
        oil.oil_changed = True
        return []
    oil.fetch = fetch
    b = bench(oil)
    await b.store.start()
    await b.settle()
    assert b.store.listing()["oil"] == figure and b.store.message()["oil"] == figure
    assert b.store.status()[0]["count"] == 1 and b.store.listing()["total"] == 0
    rev = b.store.rev
    await b.later(6 * HOUR + 1)
    assert b.store.listing()["oil"]["brent"] == 81.25 and b.store.rev == rev + 1
    await b.store.stop()
    assert b.store.oil() is None and b.store.status()[0]["count"] == 0


# ------------------------------------------------------- switching sources off

async def test_a_source_switched_off_is_not_asked_and_its_items_leave_at_once(bench):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire")
    one.answers = [[story(1, source=one)]]
    two.answers = [[story(2, "Another made-up story entirely", source=two)]]
    b = bench(one, two, switched_off=["press-two"])
    await b.store.start()
    await b.settle()
    assert two.asked == [] and b.store.listing()["total"] == 1
    states = {entry["id"]: entry for entry in b.store.status()}
    assert (states["press-two"]["state"], states["press-two"]["enabled"]) == ("off", False)

    b.store.set_switches([])                                # switched on: asked now
    await b.settle()
    assert len(two.asked) == 1 and b.store.listing()["total"] == 2
    rev, kept = b.store.rev, b.store.listing()["items"]
    b.store.set_switches(["press-one"])                     # takes effect at once
    assert b.store.rev == rev + 1
    assert [item["source_id"] for item in b.store.listing()["items"]] == ["press-two"]
    gone = next(item["id"] for item in kept if item["source_id"] == "press-one")
    assert b.store.get(gone) is None and b.store.link_of(gone) is None
    await b.later(15 * MINUTE + 1)
    assert len(one.asked) == 1 and len(two.asked) == 2


async def test_an_opt_in_source_is_off_until_it_is_named_in_news_on(bench):
    usual, personal = Scripted("press-one"), Scripted("press-personal", "Example Personal Use Daily")
    personal.opt_in = True
    usual.answers = [[story(1, source=usual)]]
    personal.answers = [[story(2, "Another made-up story entirely", source=personal)]] * 3
    # An old settings file: the user's own news_off, written before news_on existed.
    b = bench(usual, personal, switched_off=["eia", "gdacs"])
    await b.store.start()
    await b.settle()
    assert personal.asked == [] and b.store.listing()["total"] == 1
    entries = {entry["id"]: entry for entry in b.store.status()}
    assert (entries["press-personal"]["state"], entries["press-personal"]["enabled"]) == ("off", False)
    assert (entries["press-personal"]["opt_in"], entries["press-one"]["opt_in"]) == (True, False)
    # news_off alone never switches it on (taking ids out of news_off changes nothing for it).
    b.store.set_switches([])
    await b.settle()
    assert personal.asked == []
    # Named in news_on: on at once, and asked.
    rev = b.store.rev
    b.store.set_switches([], ["press-personal"])
    assert b.store.rev == rev + 1
    await b.settle()
    assert len(personal.asked) == 1 and b.store.listing()["total"] == 2
    # set_switches with news_on left out keeps news_on as it was.
    b.store.set_switches(["press-one"])
    assert [item["source_id"] for item in b.store.listing()["items"]] == ["press-personal"]
    # news_off wins over news_on.
    b.store.set_switches(["press-one", "press-personal"], ["press-personal"])
    assert b.store.listing()["total"] == 0
    # Out of news_on: off again, its items out of sight at once.
    b.store.set_switches([], [])
    assert [item["source_id"] for item in b.store.listing()["items"]] == ["press-one"]
    assert {entry["id"]: entry for entry in b.store.status()}["press-personal"]["enabled"] is False


async def test_an_opt_in_source_named_in_news_on_at_the_start_is_asked(bench):
    personal = Scripted("press-personal", "Example Personal Use Daily")
    personal.opt_in = True
    personal.answers = [[story(2, source=personal)]]
    b = bench(personal, switched_on=["press-personal"])
    await b.store.start()
    await b.settle()
    assert len(personal.asked) == 1 and b.store.listing()["total"] == 1


# ----------------------------------------------------------------- the links

async def test_only_an_address_that_still_passes_every_check_is_opened(bench):
    feed = Scripted()
    good = story(1)
    wrong_host = story(2, link="https://evil.example.net/story/2")
    plain_http = story(3, link="http://news.example.com/story/3")
    none = story(4, link=None)
    feed.answers = [[good, wrong_host, plain_http, none]]
    b = bench(feed)
    await b.store.start()
    await b.settle()
    assert b.store.link_of(good.id) == "https://news.example.com/story/1"
    assert b.store.link_of(wrong_host.id) is None           # checked once more before opening
    assert b.store.link_of(plain_http.id) is None
    assert b.store.link_of(none.id) is None
    assert b.store.link_of("n:press-one:000000000000") is None
    assert b.store.link_of(None) is None and b.store.get(["x"]) is None
    full = b.store.get(good.id)
    assert full["text"] is None and full["link_site"] == "news.example.com"
    assert "story/1" not in str(full)                       # the address itself never leaves


def test_a_store_without_sources_drives_nothing():
    store = NewsStore([])
    assert store.status() == [] and store.listing() == off_listing() and store.source_ids() == []
