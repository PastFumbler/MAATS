"""Busiest places in the news (docs/ARCHITECTURE.md, "Busiest places in the news"): which places a story
counts for, what counts, the ranking, and the routes GET /api/news/busiest and /api/news/busiest/<key> with
the made-up news of --source fake.

No network: only the news the store holds is counted. Every country square, port, sea and headline in
here is made up (the made-up outlines of --source fake are squares and rough shapes too).
"""

import json
import math
import time
from pathlib import Path

import pytest

from engine.countries import countries_answer
from engine.countrycard import CountryShapes
from engine.news.busiest import (PLACES_MOST, PORT_NEAR_KM, WINDOW_SECONDS, Busiest, snapshot, water_key)
from engine.news.model import NewsItem
from engine.news.places import load_places
from engine.news.store import NewsStore
from test_news_store import HOUR, MINUTE, START, Clock, Scripted, alert, story

ROOT = Path(__file__).resolve().parents[2]
E = lambda n: f"n:fake-press:0000000000e{n}"         # noqa: E731 (the made-up stories of this round)


def square(key, name, west, south, size=6.0, cc=None):
    """A made-up country: a square outline, its label in the middle."""
    east, north = west + size, south + size
    return {"key": key, "cc": cc or key, "name": name, "label": [west + size / 2, south + size / 2], "wikidata": None,
            "parts": [[[west, south, east, south, east, north, west, north, west, south]]]}


GREECE = square("GR", "Greece", 20.0, 36.0)
NORWAY = square("NO", "Norway", 5.0, 58.0)
SUDAN = square("SD", "Sudan", 28.0, 12.0)
SOUTH_SUDAN = square("SS", "South Sudan", 28.0, 4.0)
FIJI = square("FJ", "Fiji", 176.0, -20.0, 3.0)
# 20 km and 80 km west of Greece's square (its west edge is 20 E), on the 39th parallel.
NEAR_LON = 20.0 - 20.0 / (111.32 * math.cos(math.radians(39.0)))
FAR_LON = 20.0 - 80.0 / (111.32 * math.cos(math.radians(39.0)))
BUILTIN = [
    {"name": "Port of Nearhaven", "names": [], "lat": 39.0, "lon": NEAR_LON, "kind": "port"},
    {"name": "Port of Farhaven", "names": [], "lat": 39.0, "lon": FAR_LON, "kind": "port"},
    {"name": "Port of Inland", "names": [], "lat": 61.0, "lon": 8.0, "kind": "port"},
    {"name": "Testing Sea", "names": [], "lat": 30.0, "lon": 30.0, "kind": "sea"},
    {"name": "Strait of Testing", "names": [], "lat": 31.0, "lon": 31.0, "kind": "chokepoint"},
    {"name": "Sea off Testland (approximate area)", "names": ["off Testland"], "lat": 32.0, "lon": 32.0,
     "kind": "sea"},
    {"name": "Gulf of Greece", "names": ["Greek Gulf"], "lat": 34.0, "lon": 22.0, "kind": "sea"},
    {"name": "Norway Canal", "names": [], "lat": 60.0, "lon": 3.0, "kind": "waterway"},
]


@pytest.fixture
def busy():
    return Busiest(CountryShapes([GREECE, NORWAY, SUDAN, SOUTH_SUDAN, FIJI]), BUILTIN)


def press(number, title, age=HOUR, **more):
    return story(number, title, age=age, **more)


def where(busy, item):
    return dict(busy.where(snapshot(item)))


# ------------------------------------------------------------------ which places a story counts for

def test_a_story_counts_for_the_country_it_lies_in_or_names(busy):
    assert where(busy, press(1, "Made-up storm closes a harbour", lat=39.0, lon=23.0, located="headline",
                             place="Port of Somewhere")) == {"GR": "in"}
    assert where(busy, press(2, "Greece: dock workers walk out")) == {"GR": "names"}
    assert where(busy, press(3, "Greece and Norway sign a shipping deal")) == {"GR": "names", "NO": "names"}
    # Inside one country and naming another: both.
    assert where(busy, press(4, "Norway sends a tug", lat=39.0, lon=23.0, located="headline",
                             place="Port of Somewhere")) == {"GR": "in", "NO": "names"}
    # The card's own care for names: "South Sudan" is not Sudan, a ship's name is not its country.
    assert where(busy, press(5, "Floods close roads in South Sudan")) == {"SS": "names"}
    assert where(busy, press(6, "MSC Fiji loses containers in a storm")) == {}
    # An official notice: also the start of its text.
    notice = alert(7, Scripted("alerts", kind="alert"), lat=0.0, lon=0.0, title="Navigation warning 12/26",
                   text="Wreck reported off the coast of Norway.")
    assert where(busy, notice) == {"NO": "names"}


def test_a_port_just_off_the_coast_counts_for_the_nearest_country_within_50_km(busy):
    assert PORT_NEAR_KM == 50.0
    near = press(1, "Cranes idle at the Port of Nearhaven", lat=39.0, lon=round(NEAR_LON, 4), located="headline",
                 place="Port of Nearhaven")
    far = press(2, "Cranes idle at the Port of Farhaven", lat=39.0, lon=round(FAR_LON, 4), located="headline",
                place="Port of Farhaven")
    assert where(busy, near) == {"GR": "port"}
    assert where(busy, far) == {}
    assert busy.port_country("Port of Nearhaven") == "GR" and busy.port_country("Port of Farhaven") is None
    # A port inside an outline is simply "in" (the table holds only those in no outline).
    inland = press(3, "Port of Inland reopens", lat=61.0, lon=8.0, located="headline", place="Port of Inland")
    assert where(busy, inland) == {"NO": "in"}
    assert "Port of Inland" not in busy._ports_table()


def test_a_story_counts_for_the_named_water_it_was_placed_at(busy):
    assert where(busy, press(1, "Tanker collides in the Strait of Testing", lat=31.0, lon=31.0,
                             located="headline", place="Strait of Testing")) == {water_key("Strait of Testing"): "at"}
    assert water_key("Strait of Testing") == "w:strait-of-testing"
    assert water_key("Sea off Testland (approximate area)") == "w:sea-off-testland-approximate-area"
    rough = press(2, "Trawler founders off Testland", lat=32.0, lon=32.0, located="headline",
                  place="Sea off Testland (approximate area)")
    assert where(busy, rough) == {"w:sea-off-testland-approximate-area": "at"}
    # An official service naming the sea itself.
    official = alert(3, Scripted("alerts", kind="alert"), lat=29.0, lon=29.0, place="Testing Sea",
                     title="Tropical storm in the open sea")
    assert where(busy, official) == {"w:testing-sea": "at"}
    # At sea, no named water, no country named: no place at all.
    assert where(busy, alert(4, Scripted("alerts", kind="alert"), lat=0.0, lon=-30.0,
                             title="Drifting buoy reported")) == {}


def test_a_water_named_in_the_words_counts_for_it_and_its_name_names_no_country(busy):
    # "Gulf of Greece" is no word about Greece, whether it is the place given or only in the headline.
    gulf = press(1, "Pirates board a tanker in the Gulf of Greece", lat=34.0, lon=22.0, located="headline",
                 place="Gulf of Greece")
    assert where(busy, gulf) == {"w:gulf-of-greece": "at"}
    assert where(busy, press(2, "Pirates board a tanker in the Gulf of Greece")) == {"w:gulf-of-greece": "names"}
    # In small letters it names no water (as a headline's place is found), and still not Greece.
    assert where(busy, press(9, "Pirates board a tanker in the gulf of greece")) == {}
    assert where(busy, press(3, "Ferry stuck in the Norway Canal")) == {"w:norway-canal": "names"}
    # The country named apart from the water still counts; and an official text naming the water.
    assert where(busy, press(4, "Greece warns ships of storms in the Gulf of Greece")) == {
        "GR": "names", "w:gulf-of-greece": "names"}
    notice = alert(5, Scripted("alerts", kind="alert"), lat=0.0, lon=-30.0, title="Navigation warning 13/26",
                   text="Mines reported in the Greek Gulf.")
    assert where(busy, notice) == {"w:gulf-of-greece": "names"}
    # Two waters in one headline (which places it nowhere): both count.
    assert where(busy, press(6, "Testing Sea attacks slow traffic in the Strait of Testing")) == {
        "w:testing-sea": "names", "w:strait-of-testing": "names"}
    # A rough coastal sea keeps its country: "off Testland" is a word about the country it lies off.
    assert where(busy, press(7, "Trawler sinks off Greece")) == {"GR": "names"}
    assert where(busy, press(8, "Trawler sinks off Testland")) == {"w:sea-off-testland-approximate-area": "names"}


def test_without_outlines_only_the_waters_are_places():
    busy = Busiest(CountryShapes([]), BUILTIN)
    assert where(busy, press(1, "Greece: ferries stop", lat=31.0, lon=31.0, located="headline",
                             place="Strait of Testing")) == {"w:strait-of-testing": "at"}


def test_a_change_to_a_story_is_worked_out_again(busy):
    item = press(1, "Greece: dock workers walk out")
    assert where(busy, item) == {"GR": "names"}
    item.title = "Norway: dock workers walk out"
    assert where(busy, item) == {"NO": "names"}


# ------------------------------------------------------------------ what counts

def test_only_press_stories_and_official_notices_of_the_last_24_hours_count(busy):
    now = START
    items = [
        press(1, "Greece: a story of an hour ago"),
        press(2, "Greece: a story of exactly a day ago", age=WINDOW_SECONDS),
        press(3, "Greece: a story of a day and a second ago", age=WINDOW_SECONDS + 1),
        NewsItem(kind="chokepoint", source_id="chokepoints", source="MAATS", key="c1",
                 title="Greece strait: 30 ships a day last week", published=now - HOUR, tags=["chokepoint"],
                 severity=2, lat=39.0, lon=23.0, located="fixed", place="Corinth Canal"),
        alert(4, Scripted("alerts", kind="alert"), lat=39.0, lon=23.0, title="Made-up quake"),
    ]
    tally = busy.tally(items, now)
    assert (tally["hours"], tally["since"], tally["stories"], tally["placed"]) == (24, now - WINDOW_SECONDS, 3, 3)
    (greece,) = tally["places"]
    assert (greece["key"], greece["count"], greece["press"], greece["official"]) == ("GR", 3, 2, 1)


def test_the_topics_unticked_leave_a_story_out_only_when_none_of_its_tags_is_ticked(busy):
    items = [press(1, "Greece: strike at the port", tags=["strike", "port"]),
             press(2, "Greece: storm warning", tags=["weather"])]
    assert busy.tally(items, START, ["strike"])["places"][0]["count"] == 2
    assert busy.tally(items, START, ["strike", "port"])["places"][0]["count"] == 1
    every = ["sinking", "strike", "closure", "port", "chokepoint", "weather", "security", "accident", "oil",
             "trade", "air", "other"]
    assert busy.tally(items, START, every) == {"hours": 24, "since": START - WINDOW_SECONDS, "stories": 0,
                                                 "placed": 0, "places": []}


@pytest.fixture
async def bench():
    stores = []

    def make(*sources, **more):
        clock = Clock()
        store = NewsStore(list(sources), clock=clock, **more)
        stores.append(store)
        return store
    yield make
    for store in stores:
        await store.stop()


async def settle(store):
    import asyncio
    for _ in range(4):
        store._poke.set()
        await asyncio.sleep(0.02)


async def test_one_story_told_by_two_publishers_or_twice_by_one_counts_once(bench, busy):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire", link_hosts=("freight.example.org",))
    one.answers = [[story(1, "Ferry crews in Greece strike for a second day, sailings cancelled", one, age=2 * HOUR),
                    story(2, "Greece raises port fees for cruise calls from March 2027", one, age=3 * HOUR),
                    story(3, "Greece raises port fees for cruise calls from March 2027, owners object", one,
                          age=2 * HOUR)]]
    two.answers = [[story(1, "Greece ferry crews strike for second day, sailings cancelled", two, age=HOUR)]]
    store = bench(one, two)
    await store.start()
    await settle(store)
    assert store.listing()["total"] == 2 and store.merged == 2
    answer = store.busiest(busy, (), "fake")
    assert (answer["on"], answer["rev"], answer["lists"], answer["stories"]) == (True, store.rev, "fake", 2)
    assert [(place["key"], place["count"]) for place in answer["places"]] == [("GR", 2)]


async def test_a_source_switched_off_is_not_counted(bench, busy):
    one, two = Scripted("press-one"), Scripted("press-two", "Example Freight Wire", link_hosts=("freight.example.org",))
    one.answers = [[story(1, "Greece: ferry crews strike", one, age=HOUR)]]
    two.answers = [[story(2, "Norway: pilots stop work", two, age=HOUR)]]
    store = bench(one, two)
    await store.start()
    await settle(store)
    assert [place["key"] for place in store.busiest(busy)["places"]] == ["GR", "NO"]
    store.set_switches(["press-two"])
    assert [place["key"] for place in store.busiest(busy)["places"]] == ["GR"]
    assert store.busy_place(busy, "NO")["total"] == 0


async def test_while_the_layer_is_off_nothing_is_counted(bench, busy):
    store = bench(Scripted())
    assert store.busiest(busy, (), "full") == {"on": False, "rev": 0, "hours": 24, "since": None, "lists": "full",
                                               "stories": 0, "placed": 0, "places": []}
    assert store.busy_place(busy, "GR") is None and store.busy_pending(busy) == []


# ------------------------------------------------------------------ the ranking

def test_ranked_by_count_then_severity_then_newest_then_name(busy):
    feed = Scripted("alerts", kind="alert")
    items = [
        press(1, "Norway: one", age=2 * HOUR), press(2, "Norway: two", age=3 * HOUR, severity=1),
        press(3, "Greece: one", age=4 * HOUR, severity=1), press(4, "Greece: two", age=5 * HOUR),
        press(5, "Sudan: a story", age=HOUR), press(6, "Fiji: a story", age=HOUR),
        press(7, "South Sudan: a story", age=30 * MINUTE),
        alert(8, feed, severity=3, lat=0.0, lon=-30.0, place="Testing Sea", title="Severe made-up storm",
              published=START - 10 * HOUR),
    ]
    places = busy.tally(items, START)["places"]
    assert [(place["key"], place["count"], place["severity"]) for place in places] == [
        ("NO", 2, 1),           # two stories, a notice, its newest two hours old
        ("GR", 2, 1),           # two stories, a notice, its newest four hours old
        ("w:testing-sea", 1, 3),
        ("SS", 1, 0),           # newest first among equals
        ("FJ", 1, 0),           # an hour old each: by name
        ("SD", 1, 0)]
    norway = places[0]
    assert norway["newest"] == [items[0].id, "Norway: one", "Example Shipping Daily", START - 2 * HOUR]
    assert (norway["name"], norway["kind"], norway["press"], norway["official"]) == ("Norway", "country", 2, 0)
    assert (norway["lat"], norway["lon"], norway["bbox"]) == (61.0, 8.0, [5.0, 58.0, 11.0, 64.0])
    sea = places[2]
    assert (sea["name"], sea["kind"], sea["official"], sea["lat"], sea["lon"]) == ("Testing Sea", "waters", 1, 30.0, 30.0)
    west, south, east, north = sea["bbox"]
    assert (south, north) == (28.5, 31.5) and west < 28.5 and east > 31.5


def test_at_most_twenty_places():
    countries = [square(f"Q{chr(65 + n)}", f"Testland {chr(65 + n)}", -170.0 + 7 * n, -60.0) for n in range(26)]
    busy = Busiest(CountryShapes(countries), [])
    items = [press(n, f"Made-up news from Testland {chr(65 + n)}") for n in range(26)]
    tally = busy.tally(items, START)
    assert PLACES_MOST == 20 and len(tally["places"]) == 20 and tally["stories"] == tally["placed"] == 26


def test_one_place_answers_its_stories_newest_first(busy):
    items = [press(1, "Greece: first", age=3 * HOUR), press(2, "Greece: second", age=HOUR),
             press(3, "Norway: elsewhere")]
    answer = busy.place(items, "GR", START)
    assert answer["total"] == 2 and [item.id for item, _how in answer["found"]] == [items[1].id, items[0].id]
    assert answer["place"]["count"] == 2 and answer["place"]["newest"][0] == items[1].id
    assert busy.place(items, "XX", START) is None and busy.place(items, "w:no-such-water", START) is None
    assert busy.place(items, "not a key", START) is None
    # Two stories as new as each other: the row's newest is the first of the place's own news.
    same = [press(4, "Greece: one of two", age=HOUR), press(5, "Greece: two of two", age=HOUR)]
    first = min(same, key=lambda item: item.id)
    assert busy.tally(same, START)["places"][0]["newest"][0] == first.id
    assert busy.place(same, "GR", START)["found"][0][0].id == first.id
    quiet = busy.place(items, "SD", START)
    assert (quiet["total"], quiet["found"], quiet["place"]["count"], quiet["place"]["newest"]) == (0, [], 0, None)


def test_every_built_in_port_and_airport_counts_for_a_country_and_the_first_answer_is_quick():
    answer = countries_answer(None, ROOT, "live")
    shapes = CountryShapes(answer["countries"])
    started = time.perf_counter()
    busy = Busiest(shapes, load_places())
    table = busy._ports_table()
    assert table and all(country is not None for country in table.values())
    ports = [entry for entry in load_places() if entry["kind"] in ("port", "airport")]
    # 3,000 made-up stories, a third of them at a built-in port, the rest naming a country or nothing.
    feed = Scripted("alerts", kind="alert")
    items = []
    for n in range(3000):
        if n % 3 == 0:
            port = ports[n % len(ports)]
            items.append(press(n, f"Made-up delay {n} at the {port['name']}", age=n, lat=port["lat"],
                               lon=port["lon"], located="headline", place=port["name"]))
        elif n % 3 == 1:
            items.append(press(n, f"Made-up story {n} about Greece and the Netherlands", age=n))
        else:
            items.append(alert(n, feed, lat=(n % 160) - 80.0, lon=(n * 7 % 360) - 180.0, title=f"Made-up alert {n}"))
    pending = busy.pending(items, START, frozenset())
    busy.prepare(pending)
    first = busy.tally(items, START)
    cold = time.perf_counter() - started
    started = time.perf_counter()
    again = busy.tally(items, START)
    warm = time.perf_counter() - started
    assert first == again and first["stories"] == 3000 and first["places"][0]["count"] >= 1000
    assert cold < 3.0, f"the first answer took {cold:.2f} s"
    assert warm < 0.1 * 3, f"a later answer took {warm:.3f} s"     # (a slow test PC: three times the aim)


# ------------------------------------------------------------------ through the engine, --source fake

async def news_on(client):
    answer = await client.post("/api/layers", json={"news": True})
    assert answer.status == 200


async def busiest(client, path=""):
    answer = await client.get("/api/news/busiest" + path)
    assert answer.status == 200, await answer.text()
    return await answer.json()


# The made-up view with every topic ticked (docs/ARCHITECTURE.md, "Busiest places in the news"):
# key -> (name, kind, count, press, official, severity, newest id).
FAKE_VIEW = [
    ("GR", "Greece", "country", 3, 3, 0, 2, E(1)),
    ("FR", "France", "country", 2, 2, 0, 2, "n:fake-press:0000000000d1"),   # d1 lies in the made-up outline too
    ("NL", "Netherlands", "country", 2, 2, 0, 1, "n:fake-press:0000000000a1"),
    ("NO", "Norway", "country", 2, 2, 0, 0, E(3)),
    ("w:south-china-sea", "South China Sea", "waters", 1, 0, 1, 3, "n:fake-alerts:0000000000b1"),
    ("w:bay-of-biscay", "Bay of Biscay", "waters", 1, 1, 0, 2, "n:fake-press:0000000000d1"),
    ("w:kiel-canal", "Kiel Canal", "waters", 1, 1, 0, 2, "n:fake-press:0000000000d2"),
    ("w:sea-off-malta-approximate-area", "Sea off Malta (approximate area)", "waters", 1, 1, 0, 2,
     "n:fake-press:0000000000d3"),
    ("w:singapore-strait", "Singapore Strait", "waters", 1, 1, 0, 1, "n:fake-press:0000000000a3"),
    ("FI", "Finland", "country", 1, 1, 0, 1, E(5)),
    ("w:rhine", "Rhine", "waters", 1, 1, 0, 1, E(6)),       # e6 names the Rhine (and the Netherlands)
    ("ZA", "South Africa", "country", 1, 1, 0, 0, E(7)),
]


def view_of(answer):
    return [(place["key"], place["name"], place["kind"], place["count"], place["press"], place["official"],
             place["severity"], place["newest"][0]) for place in answer["places"]]


async def test_the_made_up_news_gives_the_view_of_the_docs(start):
    client = await start(source="fake")
    off = await busiest(client)
    assert off == {"on": False, "rev": 0, "hours": 24, "since": None, "lists": "none", "stories": 0, "placed": 0,
                   "places": []}
    await news_on(client)
    answer = await busiest(client)
    assert set(answer) == {"on", "rev", "hours", "since", "lists", "stories", "placed", "places"}
    assert (answer["on"], answer["rev"], answer["hours"], answer["lists"]) == (True, 1, 24, "fake")
    # In the last 24 hours: a1 to a6, b1 to b3, d1 to d3 and d5, e1 to e8 (d4 is a day and a few seconds old).
    assert (answer["stories"], answer["placed"]) == (21, 14)
    assert view_of(answer) == FAKE_VIEW
    for place in answer["places"]:
        assert set(place) == {"key", "name", "kind", "count", "press", "official", "severity", "newest", "lat",
                              "lon", "bbox"}
    greece = answer["places"][0]
    assert greece["newest"][1:3] == ["Greece: ferry crews strike for a second day, island sailings cancelled",
                                     "Example Shipping Daily"]
    assert (greece["lat"], greece["lon"]) == (39.5, 22.0) and greece["bbox"] == [19.4, 37.9, 26.5, 41.7]
    text = json.dumps(answer)
    assert "example.com/" not in text and "example.org/" not in text and '"text"' not in text and '"link"' not in text


async def test_one_place_answers_in_the_shape_of_news_for_an_area(start):
    client = await start(source="fake")
    answer = await client.get("/api/news/busiest/GR")
    assert answer.status == 409 and (await answer.json()) == {"error": "the News layer is off"}
    await news_on(client)
    greece = await busiest(client, "/GR")
    assert set(greece) == {"on", "bbox", "keywords", "lists", "online", "place", "total", "items", "pins"}
    assert (greece["on"], greece["bbox"], greece["keywords"], greece["lists"], greece["online"], greece["total"]) == (
        True, [19.4, 37.9, 26.5, 41.7], [{"name": "Greece", "kind": "country"}], "fake", False, 3)
    assert [item["id"] for item in greece["items"]] == [E(1), E(2), E(3)]
    assert [item["area"] for item in greece["items"]] == [
        {"why": ["Greece"], "in_view": False, "at": "Greece", "how": "names"}] * 3
    # No position of their own: their circles stand at the country's label point.
    assert [(pin[0], pin[1], pin[2]) for pin in greece["pins"]] == [(E(1), 39.5, 22.0), (E(2), 39.5, 22.0),
                                                                    (E(3), 39.5, 22.0)]
    assert greece["place"]["count"] == 3 and greece["place"]["newest"][0] == E(1)
    netherlands = await busiest(client, "/NL")
    assert [(item["id"], item["area"]["how"], item["area"]["at"]) for item in netherlands["items"]] == [
        ("n:fake-press:0000000000a1", "in", "own"), (E(6), "names", "Netherlands")]
    assert netherlands["pins"][0][1:3] == [51.95, 4.14]
    # A water: its sinking ship's story keeps its own marker, so no circle.
    kiel = await busiest(client, "/w:kiel-canal")
    assert kiel["keywords"] == [{"name": "Kiel Canal", "kind": "sea"}] and kiel["total"] == 1
    assert kiel["items"][0]["area"] == {"why": [], "in_view": False, "at": "own", "how": "at"} and kiel["pins"] == []
    china = await busiest(client, "/w:south-china-sea")
    assert [(pin[0], pin[1], pin[2]) for pin in china["pins"]] == [("n:fake-alerts:0000000000b1", 18.5, 116.0)]
    # A place of the outlines with nothing now; "A3:SOL" through its escaped colon.
    for key in ("RU", "A3%3ASOL"):
        quiet = await busiest(client, "/" + key)
        assert (quiet["total"], quiet["items"], quiet["pins"]) == (0, [], [])
    text = json.dumps([greece, netherlands, kiel, china])
    assert "example.com/" not in text and "example.org/" not in text and '"text"' not in text and '"link"' not in text


async def test_wrong_asks_are_refused(start):
    client = await start(source="fake")
    await news_on(client)
    for path in ("/api/news/busiest/XX", "/api/news/busiest/gr", "/api/news/busiest/w:no-such-sea",
                 "/api/news/busiest/w:Kiel", "/api/news/busiest/" + "w:" + "a" * 81, "/api/news/busiest/A3:X"):
        assert (await client.get(path)).status == 404, path
    for path in ("/api/news/busiest?x=1", "/api/news/busiest/GR?x=1"):
        answer = await client.get(path)
        assert answer.status == 400 and (await answer.json()) == {"error": "wanted: nothing after the address"}
    # The routes leave a news item's own routes as they were.
    item = await client.get("/api/news/n:fake-press:0000000000a1")
    assert item.status == 200 and (await item.json())["id"] == "n:fake-press:0000000000a1"
    assert (await client.get("/api/news/n:fake-press:0000000000a1/tldr")).status in (200, 409)
    assert (await client.get("/api/news/busiest/tldr")).status == 404


async def test_the_topics_setting_and_a_new_story_change_the_view(start):
    client = await start(source="fake")
    await news_on(client)
    answer = await client.put("/api/settings", json={"news_topics_off": ["weather"]})
    assert answer.status == 200
    view = view_of(await busiest(client))
    # The storm in the South China Sea, Finland's ice and the Netherlands' low water are weather only.
    assert [key for key, *_rest in view] == ["GR", "FR", "NO", "w:bay-of-biscay", "w:kiel-canal",
                                             "w:sea-off-malta-approximate-area", "NL", "w:singapore-strait",
                                             "ZA"]
    assert (await busiest(client, "/NL"))["total"] == 1
    await client.put("/api/settings", json={"news_topics_off": []})
    # A warning arrives now at the Port of Antwerp, inside the made-up Netherlands: it leads, a newer warning
    # than Greece's with as many stories.
    added = await client.post("/api/test/news", json={"add": ["serious"]})
    assert added.status == 200
    fresh = (await added.json())["ids"][0]
    answer = await busiest(client)
    assert answer["rev"] == 2
    top = answer["places"][0]
    assert (top["key"], top["count"], top["severity"], top["newest"][0]) == ("NL", 3, 2, fresh)
    assert [place["key"] for place in answer["places"][:2]] == ["NL", "GR"]


# ------------------------------------------------------------------ What's new

def test_the_0_3_36_whats_new_entry_tells_of_the_busiest_places():
    # Later versions go on top; this round's entry stays, with its day.
    entries = json.loads((ROOT / "engine" / "data" / "whats-new.json").read_text(encoding="utf-8"))
    entry = next(entry for entry in entries["notes"] if entry["version"] == "0.3.36")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-16" and "Busiest places" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")
