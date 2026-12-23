"""The news through the engine's own routes and websocket, with the made-up
news of --source fake (the tables in docs/ARCHITECTURE.md, "News" and
"Sinking ships").

No network. Nothing here opens a browser: a recorder stands in its place.
"""

import asyncio
import json
import re
import time
from datetime import datetime, timedelta, timezone

import pytest

import engine.app as app_module
from conftest import ALL_SETTINGS, TOKEN, layers, next_message, open_ws
from engine.app import Engine

ID = re.compile(r"^n:[a-z0-9-]+:[0-9a-f]{12}$")
TAGS_OFF = [["sinking", "Sinking", 0], ["strike", "Strike", 0], ["closure", "Closure", 0], ["port", "Port", 0],
            ["chokepoint", "Canal or strait", 0], ["weather", "Weather and hazards", 0],
            ["security", "Conflict and security", 0], ["accident", "Accident", 0],
            ["oil", "Oil and fuel", 0], ["trade", "Rates and trade", 0], ["air", "Air cargo", 0],
            ["other", "Other", 0]]
OFF = {"on": False, "rev": 0, "total": 0, "items": [], "tags": TAGS_OFF, "oil": None}
ROW_KEYS = {"id", "kind", "title", "source", "source_id", "also", "published", "data_date", "tags",
            "severity", "lat", "lon", "place", "located", "ping", "link_site",
            "sinking", "placement", "ship_id", "ship_name", "ship_ts", "read", "symbol", "storm_name"}
# The tag counts of the made-up list, in the fixed order (sinking first).
# (4 December 2026: a7, b4 and b5 give Closure, Conflict and security and Other one each.)
# (7 December 2026: a8 to ab, for "News for an area", give Port, Accident, Strike and Other one more each.)
# (16 December 2026: e1 to e8, for "Busiest places", give Strike, Port, Oil, Rates and trade, Air cargo
# and Other one more each, and Weather and hazards two.)
COUNTS = [5, 3, 1, 4, 4, 4, 1, 8, 2, 2, 2, 3]

# id ending -> (kind, title, source, age in seconds, tags, severity, lat, lon, place, located, ping, link_site)
TABLE = {
    "fake-press:0000000000a1": ("press", "Dock workers walk out at the Port of Rotterdam",
                                "Example Shipping Daily", 720, ["strike", "port"], 1, 51.95, 4.14,
                                "Port of Rotterdam", "headline", True, "news.example.com"),
    "fake-press:0000000000a2": ("press", "Container rates ease on Asia to Europe lanes",
                                "Example Freight Wire", 2700, ["trade"], 0, None, None, None, None,
                                False, "freight.example.org"),
    "fake-press:0000000000a3": ("press", "Tanker and bulk carrier collide in the Singapore Strait",
                                "Example Shipping Daily", 7200, ["chokepoint", "accident"], 1, 1.2,
                                103.85, "Singapore Strait", "headline", True, "news.example.com"),
    "fake-press:0000000000a4": ("press", "Air freight volumes rise ahead of the holidays",
                                "Example Air Cargo", 10800, ["air"], 0, None, None, None, None, False,
                                "aircargo.example.net"),
    "fake-press:0000000000a5": ("press", "Fuel costs: is $90 < the new normal? Owners & traders disagree",
                                "Example Freight Wire", 18000, ["oil"], 0, None, None, None, None,
                                False, "freight.example.org"),
    "fake-press:0000000000a6": ("press", "New cranes arrive at the Port of Mombasa",
                                "Example Shipping Daily", 21600, ["port"], 0, -4.05, 39.65,
                                "Port of Mombasa", "headline", False, "news.example.com"),
    "fake-alerts:0000000000b1": ("alert", "Red alert: tropical cyclone TESTONE in the South China Sea",
                                 "Test alerts", 1200, ["weather"], 3, 18.5, 116.0, "South China Sea",
                                 "source", True, "alerts.example.org"),
    "fake-alerts:0000000000b2": ("alert", "Earthquake of magnitude 6.4 east of Honshu", "Test alerts",
                                 5400, ["weather"], 2, 38.3, 142.4, None, "source", True, None),
    "fake-alerts:0000000000b3": ("alert", "Navigation warning: drifting containers west of Gibraltar",
                                 "Test alerts", 14400, ["accident"], 1, 36.0, -6.5, None, "source",
                                 True, "alerts.example.org"),
    "fake-chokepoints:0000000000c1": ("chokepoint", "Suez Canal: 31 ships a day last week, 45 % below "
                                      "the same week a year ago", "Test chokepoints", 172800,
                                      ["chokepoint"], 2, 30.46, 32.35, "Suez Canal", "fixed", True, None),
    "fake-chokepoints:0000000000c2": ("chokepoint", "Panama Canal: 34 ships a day last week, about the "
                                      "same as a year ago", "Test chokepoints", 172800, ["chokepoint"],
                                      0, 9.08, -79.68, "Panama Canal", "fixed", False, None),
    "fake-chokepoints:0000000000c3": ("chokepoint", "Strait of Hormuz: 12 ships a day last week, 68 % "
                                      "below the same week a year ago", "Test chokepoints", 172800,
                                      ["chokepoint"], 3, 26.57, 56.25, "Strait of Hormuz", "fixed",
                                      True, None),
    # Sinking ships (with the Ships layer off: d1 at the place its headline names).
    "fake-press:0000000000d1": ("press", "Crew abandon ship as 'Silver Testwave' takes on water in the "
                                "Bay of Biscay", "Example Shipping Daily", 1800, ["sinking", "accident"], 2,
                                45.5, -4.5, "Bay of Biscay", "headline", True, "news.example.com"),
    "fake-press:0000000000d2": ("press", "Tug capsizes and sinks in the Kiel Canal", "Example Freight Wire",
                                10800, ["sinking", "accident"], 2, 54.17, 9.45, "Kiel Canal", "headline",
                                True, "freight.example.org"),
    "fake-press:0000000000d3": ("press", "Fishing vessel foundered off Malta, four crew rescued",
                                "Example Shipping Daily", 28800, ["sinking", "accident"], 2, 35.8, 14.8,
                                "Sea off Malta (approximate area)", "headline", True, "news.example.com"),
    "fake-press:0000000000d4": ("press", "MV Testmoor Grace aground and breaking up; crew taken off",
                                "Example Freight Wire", 86400, ["sinking", "accident"], 2, None, None, None,
                                None, False, "freight.example.org"),
    "fake-alerts:0000000000d5": ("alert", "Navigation warning: vessel reported sinking south of Crete",
                                 "Test alerts", 3600, ["sinking", "accident"], 2, 34.2, 24.8, None, "source",
                                 True, "alerts.example.org"),
    # Added 4 December 2026: one item for each topic that had none (in the list only).
    "fake-press:0000000000a7": ("press", "Example Lines names a new chief executive", "Example Freight Wire",
                                259200, ["other"], 0, None, None, None, None, False, "freight.example.org"),
    "fake-alerts:0000000000b4": ("alert", "Security report: suspicious approach to a cargo ship in the Gulf "
                                 "of Testland", "Test alerts", 345600, ["security"], 1, None, None, None, None,
                                 False, None),
    "fake-alerts:0000000000b5": ("alert", "Notice: Testhaven anchorage closed to all traffic", "Test alerts",
                                 432000, ["closure"], 1, None, None, None, None, False, None),
    # Added 7 December 2026: found by "Look for news in this area" by the names they hold (no position).
    "fake-press:0000000000a8": ("press", "Navutoka port extends its hours as cyclone season nears",
                                "Example Shipping Daily", 93600, ["port"], 0, None, None, None, None, False,
                                "news.example.com"),
    "fake-press:0000000000a9": ("press", "Ferry services between Fiji and Tonga cut back after engine failures",
                                "Example Freight Wire", 108000, ["accident"], 1, None, None, None, None, False,
                                "freight.example.org"),
    "fake-press:0000000000aa": ("press", "Truck drivers block the ring road around Brodvice",
                                "Example Freight Wire", 129600, ["strike"], 2, None, None, None, None, False,
                                "freight.example.org"),
    "fake-press:0000000000ab": ("press", "Rail freight through the Brodsko Uplands slowed by track works",
                                "Example Shipping Daily", 144000, ["other"], 0, None, None, None, None, False,
                                "news.example.com"),
    # Added 16 December 2026: the busiest places' made-up stories, naming made-up outlines' countries (no position).
    "fake-press:0000000000e1": ("press", "Greece: ferry crews strike for a second day, island sailings cancelled",
                                "Example Shipping Daily", 32400, ["strike"], 2, None, None, None, None, False,
                                "news.example.com"),
    "fake-press:0000000000e2": ("press", "Container volumes through Greece climb for a fifth month",
                                "Example Freight Wire", 39600, ["port"], 0, None, None, None, None, False,
                                "freight.example.org"),
    "fake-press:0000000000e3": ("press", "Greece and Norway sign a short-sea shipping agreement",
                                "Example Shipping Daily", 46800, ["trade"], 0, None, None, None, None, False,
                                "news.example.com"),
    "fake-press:0000000000e4": ("press", "Norway asks coastal tankers to slow down in winter fjord traffic",
                                "Example Freight Wire", 54000, ["oil"], 0, None, None, None, None, False,
                                "freight.example.org"),
    "fake-press:0000000000e5": ("press", "Finland sends icebreakers north as Bothnian ice thickens early",
                                "Example Shipping Daily", 61200, ["weather"], 1, None, None, None, None, False,
                                "news.example.com"),
    "fake-press:0000000000e6": ("press", "Netherlands barge operators warn of low water on the Rhine",
                                "Example Freight Wire", 68400, ["weather"], 1, None, None, None, None, False,
                                "freight.example.org"),
    "fake-press:0000000000e7": ("press", "South Africa reopens the coal rail line to its export terminal",
                                "Example Shipping Daily", 75600, ["other"], 0, None, None, None, None, False,
                                "news.example.com"),
    "fake-press:0000000000e8": ("press", "France: air cargo handlers at Paris airports call off their walkout",
                                "Example Air Cargo", 79200, ["air"], 1, None, None, None, None, False,
                                "aircargo.example.net"),
}
PLACEMENTS = {"d1": "headline", "d2": "headline", "d3": "area", "d4": "list", "d5": "source"}


async def news_on(client, **more):
    answer = await client.post("/api/layers", json={"news": True, **more})
    assert answer.status == 200
    return await answer.json()


async def listing(client, query=""):
    answer = await client.get("/api/news" + query)
    assert answer.status == 200, await answer.text()
    return await answer.json()


def recorder(client) -> list[str]:
    opened: list[str] = []
    client.engine.open_in_browser = opened.append
    return opened


# ------------------------------------------------------------------ the layer

async def test_news_is_the_fifth_layer_and_off_at_start(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["layers"] == layers() and list(state["layers"]) == [
        "ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "temperature", "rain",
        "wind", "radar", "ports", "airports", "advisories", "clouds", "fires", "ash", "aurora"]
    assert state["settings"] == ALL_SETTINGS and state["settings"]["news_off"] == ["eia", "gdacs"]
    assert await listing(client) == OFF
    assert (await client.get("/api/news/n:fake-press:0000000000a1")).status == 404
    assert await news_on(client) == layers(news=True)
    assert (await listing(client))["on"] is True
    answer = await client.post("/api/layers", json={"news": False})
    assert await answer.json() == layers()
    assert await listing(client) == OFF
    assert (await client.post("/api/layers", json={"news": "yes"})).status == 400


async def test_nothing_of_the_news_is_contacted_or_made_until_the_layer_is_on(dist):
    engine = Engine(token=TOKEN, source="live", dist=dist)
    try:
        assert len(engine.news.sources) == 74 and engine.news.running is False
        assert engine.news.fetcher.requests == 0
        assert all(source.requests == 0 and source.state == "off" for source in engine.news.sources)
        assert engine.news.fetcher._session is None         # not even a connection pool exists yet
        assert [entry["state"] for entry in engine.news.status()] == ["off"] * 74
        assert all(entry["kind"] == "news" for entry in engine.news.status())
        # EIA's article feed and GDACS start switched off (their robots files), and so do the opt-in
        # ones: UKMTO (its host refuses the app), the Panama Canal Authority and seven feeds of
        # 7 December 2026 (their terms allow personal use only), and ten feeds of 10 December 2026 (their
        # terms allow personal use only or could not be read, or a news seller has none); every other source
        # starts on, the six feeds of that day without a terms page too (the owner's choice).
        opt_in = {"press-pancanal", "ukmto", "press-railway-gazette", "press-railfreight", "press-railwaypro",
                  "press-transport-topics", "press-logistics-manager", "press-waterways-journal",
                  "press-offshore-engineer", "press-mpa", "press-manifold-times", "press-logupdate-africa",
                  "press-africanews", "press-egypt-independent", "press-aa", "press-middle-east-eye",
                  "press-bangkok-post", "press-antara", "press-economynext",
                  # 23 December 2026: the US diesel price, until the app's own client has read EIA's page.
                  "diesel-retail"}
        assert {entry["id"] for entry in engine.news.status() if not entry["enabled"]} == {"eia", "gdacs", *opt_in}
        assert {entry["id"] for entry in engine.news.status() if entry["opt_in"]} == opt_in
    finally:
        await engine.news.stop()
        await engine.cameras.stop()


# ------------------------------------------------------------------- the list

async def test_the_made_up_list_is_exactly_the_contracts_table(start):
    client = await start(source="fake")
    started = client.engine.news.started
    await news_on(client)
    answer = await listing(client)
    assert set(answer) == {"on", "rev", "total", "items", "tags", "oil"}
    assert (answer["on"], answer["rev"], answer["total"], len(answer["items"])) == (True, 1, 32, 32)
    assert [tag[2] for tag in answer["tags"]] == COUNTS
    assert [tag[:2] for tag in answer["tags"]] == [tag[:2] for tag in TAGS_OFF]
    seen = {}
    for row in answer["items"]:
        assert set(row) == ROW_KEYS and ID.match(row["id"])
        kind, title, source, age, tags, severity, lat, lon, place, located, ping, site = TABLE[row["id"][2:]]
        assert (row["kind"], row["title"], row["source"], row["tags"], row["severity"]) == (
            kind, title, source, tags, severity), row["id"]
        assert (row["lat"], row["lon"], row["place"], row["located"], row["ping"], row["link_site"]) == (
            lat, lon, place, located, ping, site), row["id"]
        assert row["published"] == pytest.approx(started - age)
        assert row["source_id"] == row["id"].split(":")[1]
        assert row["sinking"] == ("sinking" in tags), row["id"]
        assert row["placement"] == PLACEMENTS.get(row["id"][-2:]), row["id"]
        assert (row["ship_id"], row["ship_name"], row["ship_ts"]) == (None, None, None)
        seen[row["id"][2:]] = row
    assert set(seen) == set(TABLE)
    # Newest first, ties by id.
    order = [(-row["published"], row["id"]) for row in answer["items"]]
    assert order == sorted(order)
    assert answer["items"][0]["id"] == "n:fake-press:0000000000a1"
    assert seen["fake-press:0000000000a3"]["also"] == ["Example Freight Wire"]
    assert all(row["also"] == [] for key, row in seen.items() if not key.endswith("a3"))
    day = (datetime.fromtimestamp(started, timezone.utc) - timedelta(days=2)).date().isoformat()
    assert all((row["data_date"] == day) == (row["kind"] == "chokepoint") for row in answer["items"])
    assert all(row["data_date"] is None for row in answer["items"] if row["kind"] != "chokepoint")
    week = (datetime.fromtimestamp(started, timezone.utc) - timedelta(days=7)).date().isoformat()
    assert answer["oil"] == {"brent": 80.25, "previous": 79.9, "date": week,
                             "credit": "Test oil price (made-up data)", "link": None}
    # Unchanged however long it is on: rev is 1 and stays 1.
    await asyncio.sleep(0.3)
    assert (await listing(client)) == answer
    await client.post("/api/layers", json={"news": False})
    await news_on(client)
    assert (await listing(client))["rev"] == 1


async def test_the_filters_of_the_list(start):
    client = await start(source="fake")
    await news_on(client)

    async def ids(query):
        answer = await listing(client, query)
        assert answer["total"] == 32 and [tag[2] for tag in answer["tags"]] == COUNTS
        return [row["id"][-2:] for row in answer["items"]]
    assert await ids("?tag=port") == ["a1", "a6", "e2", "a8"]
    assert await ids("?tag=chokepoint") == ["a3", "c1", "c2", "c3"]
    assert await ids("?tag=security") == ["b4"]
    assert await ids("?tag=closure") == ["b5"] and await ids("?tag=other") == ["e7", "ab", "a7"]
    assert await ids("?map=1") == ["a1", "b1", "d1", "d5", "b2", "a3", "d2", "b3", "d3", "c1", "c3"]
    assert await ids("?map=1&tag=chokepoint") == ["a3", "c1", "c3"]
    assert await ids("?tag=sinking") == ["d1", "d5", "d2", "d3", "d4"]
    assert await ids("?map=1&tag=sinking") == ["d1", "d5", "d2", "d3"]
    assert await ids("?limit=3") == ["a1", "b1", "d1"]
    assert await ids("?bbox=0,45,10,60") == ["a1", "d2"]                 # around Rotterdam and Kiel
    assert await ids("?bbox=100,0,150,45") == ["b1", "b2", "a3"]
    assert await ids("?bbox=140,30,-170,50") == ["b2"]                   # across the 180 degree line
    assert await ids("?bbox=-180,-90,180,90&map=1&tag=weather&limit=1") == ["b1"]
    for bad in ("?bbox=1,2,3", "?bbox=a,b,c,d", "?bbox=0,60,10,45", "?bbox=0,0,10,nan", "?bbox=0,0,10,95",
                "?tag=politics", "?tag=", "?map=0", "?map=true", "?limit=0", "?limit=301", "?limit=ten",
                "?limit=-1", "?limit=1.5"):
        answer = await client.get("/api/news" + bad)
        assert answer.status == 400, bad
        assert "wanted" in (await answer.json())["error"]


async def test_one_item_in_full(start):
    client = await start(source="fake")
    started = client.engine.news.started
    await news_on(client)

    async def item(ending):
        answer = await client.get(f"/api/news/n:{ending}")
        assert answer.status == 200
        body = await answer.json()
        assert set(body) == ROW_KEYS | {"text", "credit", "credit_link", "tldr"}
        return body
    strike = await item("fake-press:0000000000a1")
    assert (strike["text"], strike["credit"], strike["credit_link"]) == (
        None, "Example Shipping Daily", "https://news.example.com/")
    assert "story" not in json.dumps(strike)                 # the article's address is never given
    # The title with "<", "&" and "$" arrives as written.
    assert (await item("fake-press:0000000000a5"))["title"] == \
        "Fuel costs: is $90 < the new normal? Owners & traders disagree"
    for ending in ("a1", "a2", "a3", "a4", "a5", "a6", "d1", "d2", "d3", "d4"):
        assert (await item(f"fake-press:0000000000{ending}"))["text"] is None
    sinking = await item("fake-alerts:0000000000d5")
    assert sinking["text"].startswith("This is made-up test data.") and "\n" not in sinking["text"]
    assert (sinking["credit"], sinking["placement"], sinking["sinking"]) == (
        "Test alerts (made-up data)", "source", True)
    storm = await item("fake-alerts:0000000000b1")
    paragraphs = storm["text"].split("\n\n")
    assert len(paragraphs) == 3 and paragraphs[0] == "This is made-up test data."
    assert (storm["credit"], storm["credit_link"]) == ("Test alerts (made-up data)", None)
    for ending in ("b2", "b3"):
        text = (await item(f"fake-alerts:0000000000{ending}"))["text"]
        assert text and "\n" not in text
    day = (datetime.fromtimestamp(started, timezone.utc) - timedelta(days=2)).date().isoformat()
    for ending in ("c1", "c2", "c3"):
        fact = await item(f"fake-chokepoints:0000000000{ending}")
        lines = fact["text"].split("\n")
        assert len(lines) == 3 and lines[2] == f"Counted to {day}."
        assert fact["credit"] == ("Test chokepoints (made-up data). The comparison is calculated by "
                                  "Planeteer - MAATS.") and fact["credit_link"] is None
    for unknown in ("n:fake-press:0000000000zz", "n:nobody:000000000000", "x", "s:123456789"):
        assert (await client.get(f"/api/news/{unknown}")).status == 404


# ------------------------------------------------------------- open in browser

async def test_the_engine_opens_only_the_page_it_holds_itself(start):
    client = await start(source="fake")
    opened = recorder(client)
    await news_on(client)
    answer = await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})
    assert answer.status == 204 and opened == ["https://news.example.com/story/a1"]
    answer = await client.post("/api/open", json={"news": "n:fake-alerts:0000000000b1"})
    assert answer.status == 204 and opened[-1] == "https://alerts.example.org/alert/b1"
    count = len(opened)
    # No page to open: the earthquake and every chokepoint item (link_site null).
    for ending in ("fake-alerts:0000000000b2", "fake-chokepoints:0000000000c1"):
        assert (await client.post("/api/open", json={"news": f"n:{ending}"})).status == 404
    # Unknown ids, and anything that is an address or tries to carry one.
    for evil in ("n:fake-press:0000000000ff", "https://evil.example.net/", "n:fake-press:0000000000a1/../x",
                 "n:fake-press:0000000000a1?u=https://evil.example.net", "", "javascript:alert(1)"):
        assert (await client.post("/api/open", json={"news": evil})).status == 404, evil
    # A second key cannot ride along, whatever it is.
    for body in ({"news": "n:fake-press:0000000000a1", "url": "https://evil.example.net/"},):
        answer = await client.post("/api/open", json=body)
        assert answer.status == 204 and opened[-1] == "https://news.example.com/story/a1"
    assert len(opened) == count + 1
    # Exactly one of camera, photo and news.
    for body in ({}, {"news": 5}, {"news": None}, {"news": ["n:fake-press:0000000000a1"]},
                 {"news": "n:fake-press:0000000000a1", "camera": "c:fake:1"},
                 {"news": "n:fake-press:0000000000a1", "photo": "s:123456789"},
                 {"camera": "c:fake:1", "photo": "s:123456789"}):
        answer = await client.post("/api/open", json=body)
        assert answer.status == 400, body
        error = (await answer.json())["error"]
        assert '{"camera": "<id>"}' in error and '{"photo": "<object id>"}' in error and '{"news": "<id>"}' in error
    assert len(opened) == count + 1
    # Not as a form from another page.
    answer = await client.post("/api/open", data={"news": "n:fake-press:0000000000a1"})
    assert answer.status == 415 and len(opened) == count + 1


async def test_nothing_is_opened_while_the_layer_is_off_or_when_the_browser_fails(start):
    client = await start(source="fake")
    opened = recorder(client)
    assert (await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})).status == 404
    await news_on(client)
    await client.post("/api/layers", json={"news": False})
    assert (await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})).status == 404
    assert opened == []
    await news_on(client)

    def broken(address):
        raise OSError("no browser")
    client.engine.open_in_browser = broken
    answer = await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})
    assert answer.status == 500 and "browser" in (await answer.json())["error"]


async def test_an_address_that_no_longer_passes_the_checks_is_not_opened(start):
    client = await start(source="fake")
    opened = recorder(client)
    await news_on(client)
    held = client.engine.news._items["n:fake-press:0000000000a1"]
    for tampered in ("http://news.example.com/story/a1", "https://evil.example.net/story/a1",
                     "https://news.example.com:8443/story/a1", "file:///C:/Windows/win.ini"):
        held.link = tampered
        assert (await client.post("/api/open", json={"news": held.id})).status == 404, tampered
    assert opened == []


# --------------------------------------------------------------- the websocket

async def test_the_news_message_on_switching_and_on_connecting(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await next_message(ws, "status")
    await news_on(client)
    status = await next_message(ws, "status")
    assert status["layers"]["news"] is True
    message = await next_message(ws, "news")
    assert set(message) == {"t", "rev", "total", "pins", "oil", "alerts", "sinkings"}
    assert (message["rev"], message["total"]) == (1, 32)
    assert message["alerts"] == []                           # all of it came at the switch: nothing alerts
    assert [sink[0][-2:] for sink in message["sinkings"]] == ["d1", "d5", "d2", "d3"]
    assert message["sinkings"][1] == ["n:fake-alerts:0000000000d5", 34.2, 24.8, 2, "alert",
                                      "Navigation warning: vessel reported sinking south of Crete",
                                      "source", None, ["sinking", "accident"], False]
    assert [sink[6] for sink in message["sinkings"]] == ["headline", "source", "headline", "area"]
    assert [pin[0][-2:] for pin in message["pins"]] == ["a1", "b1", "b2", "a3", "b3", "c1", "c3"]
    assert [pin[3] for pin in message["pins"]] == [1, 3, 2, 1, 1, 2, 3]
    assert message["pins"][0] == ["n:fake-press:0000000000a1", 51.95, 4.14, 1, "press",
                                  "Dock workers walk out at the Port of Rotterdam", ["strike", "port"], False,
                                  "strike", None]
    # "News symbols": the cyclone in the South China Sea is a typhoon.
    assert message["pins"][1][8:] == ["storm", "typhoon"]
    assert message["pins"][5][4] == "chokepoint" and message["pins"][1][4] == "alert"
    assert message["oil"]["brent"] == 80.25
    assert "items" not in message                            # the list itself never travels here

    # A window that connects while the layer is on gets it after the status.
    second = await open_ws(client)
    kinds = [json.loads(await second.receive_str())["t"] for _ in range(3)]
    assert kinds == ["hello", "status", "news"]
    await second.close()

    await client.post("/api/layers", json={"news": False})
    assert await next_message(ws, "news") == {"t": "news", "rev": 0, "total": 0, "pins": [], "oil": None,
                                              "alerts": [], "sinkings": []}
    # ... and one that connects with the layer off gets none.
    third = await open_ws(client)
    kinds = [json.loads(await third.receive_str())["t"] for _ in range(2)]
    assert kinds == ["hello", "status"]
    with pytest.raises(TimeoutError):
        await next_message(third, "news", timeout=0.6)
    await third.close()
    await ws.close()


async def test_changes_are_told_at_most_once_every_five_seconds(start, monkeypatch):
    monkeypatch.setattr(app_module, "NEWS_PUSH_SECONDS", 0.5)
    client = await start(source="fake")
    ws = await open_ws(client)
    await news_on(client)
    await next_message(ws, "news")                           # the one sent at once by the switch
    began = time.monotonic()
    for _ in range(5):                                       # five changes in a row
        client.engine.news.rev += 1
        client.engine._news_changed()
        await asyncio.sleep(0.02)
    message = await next_message(ws, "news", timeout=3)
    assert time.monotonic() - began >= 0.35                  # held back until the time was up
    assert message["rev"] == 6                               # ... and it carries the latest
    with pytest.raises(TimeoutError):                        # one message for the five, not five
        await next_message(ws, "news", timeout=0.8)
    await ws.close()


async def test_no_news_message_is_sent_after_the_layer_went_off(start, monkeypatch):
    monkeypatch.setattr(app_module, "NEWS_PUSH_SECONDS", 0.3)
    client = await start(source="fake")
    ws = await open_ws(client)
    await news_on(client)
    await next_message(ws, "news")
    client.engine._news_changed()                            # one is now waiting for its turn
    await client.post("/api/layers", json={"news": False})
    assert (await next_message(ws, "news"))["rev"] == 0      # the "off" message
    with pytest.raises(TimeoutError):
        await next_message(ws, "news", timeout=0.8)
    await ws.close()


# ---------------------------------------------------- status entries, settings

async def test_five_status_entries_live_while_the_layer_is_on(start):
    client = await start(source="fake")
    await news_on(client)
    state = await (await client.get("/api/state")).json()
    news = [entry for entry in state["sources"] if entry["kind"] == "news"]
    assert [(entry["id"], entry["label"], entry["state"], entry["count"]) for entry in news] == [
        ("fake-press", "Test press", "live", 23), ("fake-alerts", "Test alerts", "live", 6),
        ("fake-chokepoints", "Test chokepoints", "live", 3), ("fake-oil", "Test oil price", "live", 1),
        ("fake-world", "Test world today", "live", 8),           # World today's made-up events
        # The made-up US trucking news (23 December 2026): opt-in, off until named in `news_on`.
        ("fake-trucking", "Test US trucking", "off", 0), ("fake-diesel", "Test diesel price", "off", 0)]
    for entry in news:
        assert (entry["credit"], entry["link"], entry["credit_detail"]) == ("", "", "")   # like the fake fleet
        if entry["opt_in"]:
            assert entry["enabled"] is False and entry["detail"] == "" and entry["age"] is None
            continue
        assert entry["enabled"] is True and entry["detail"] == "" and entry["age"] == 0
    await client.post("/api/layers", json={"news": False})
    state = await (await client.get("/api/state")).json()
    assert all((entry["state"], entry["count"], entry["age"]) == ("off", 0, None)
               for entry in state["sources"] if entry["kind"] == "news")


async def test_a_news_source_can_be_switched_off_in_the_settings(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await news_on(client)
    await next_message(ws, "news")
    answer = await client.put("/api/settings", json={"news_off": ["fake-press"]})
    assert answer.status == 200 and (await answer.json())["news_off"] == ["fake-press"]
    body = await listing(client)
    assert body["total"] == 9 and {row["kind"] for row in body["items"]} == {"alert", "chokepoint"}
    assert body["rev"] == 2
    message = await next_message(ws, "news", timeout=8)      # the windows are told (within 5 seconds)
    assert message["total"] == 9 and [pin[0][-2:] for pin in message["pins"]] == ["b1", "b2", "b3", "c1", "c3"]
    assert [sink[0][-2:] for sink in message["sinkings"]] == ["d5"]
    assert (await client.get("/api/news/n:fake-press:0000000000a1")).status == 404
    assert (await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})).status == 404
    state = await (await client.get("/api/state")).json()
    press = next(entry for entry in state["sources"] if entry["id"] == "fake-press")
    assert (press["state"], press["enabled"], press["count"]) == ("off", False, 0)
    answer = await client.put("/api/settings", json={"news_off": ["fake-press", "fake-oil"]})
    assert (await listing(client))["oil"] is None
    for bad in (["nobody"], "fake-press", ["fake-press", "fake-press"], [5], None):
        answer = await client.put("/api/settings", json={"news_off": bad})
        assert answer.status == 400 and "news_off" in (await answer.json())["error"], bad
    # A real source's id is a valid name whatever --source is in use, and the setting is kept.
    assert (await client.put("/api/settings", json={"news_off": ["press-loadstar", "gdacs"]})).status == 200
    assert (await listing(client))["total"] == 32
    await ws.close()


async def test_the_setting_is_read_at_the_start(start, home):
    (home / "settings.json").write_text(json.dumps({"news_off": ["fake-alerts", "fake-chokepoints"]}),
                                        encoding="utf-8")
    client = await start(source="fake")
    await news_on(client)
    body = await listing(client)
    assert body["total"] == 23 and {row["kind"] for row in body["items"]} == {"press"}


async def test_the_setting_news_on_is_checked_saved_and_read_back(start, home):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["news_on"] == []                      # the default
    for bad in (["nobody"], "press-pancanal", ["press-pancanal", "press-pancanal"], [5], None, {}):
        answer = await client.put("/api/settings", json={"news_on": bad})
        assert answer.status == 400 and "news_on" in (await answer.json())["error"], bad
    assert (await (await client.get("/api/state")).json())["settings"]["news_on"] == []   # nothing changed
    # Any real or made-up news source id may be named, whatever --source is in use.
    answer = await client.put("/api/settings", json={"news_on": ["press-pancanal"]})
    assert answer.status == 200 and (await answer.json())["news_on"] == ["press-pancanal"]
    saved = json.loads((home / "settings.json").read_text(encoding="utf-8"))
    assert saved["news_on"] == ["press-pancanal"] and saved["news_off"] == ["eia", "gdacs"]
    # Read back at the next start.
    again = await start(source="fake")
    assert (await (await again.get("/api/state")).json())["settings"]["news_on"] == ["press-pancanal"]


async def test_an_opt_in_source_starts_off_also_with_an_old_settings_file(home, dist):
    # A settings file written before news_on existed, by a user who had used the switches.
    (home / "settings.json").write_text(json.dumps({"news_off": ["eia", "gdacs"], "units": "nautical"}),
                                        encoding="utf-8")
    engine = Engine(token=TOKEN, source="live", dist=dist)
    try:
        assert engine.settings.values["news_on"] == []
        entries = {entry["id"]: entry for entry in engine.news.status()}
        assert (entries["press-pancanal"]["enabled"], entries["press-pancanal"]["opt_in"]) == (False, True)
        # UKMTO starts off too (its host refuses the app; 4 Dec 2026).
        assert (entries["ukmto"]["enabled"], entries["ukmto"]["opt_in"]) == (False, True)
        # The five older personal-use feeds and the two new official sources start on.
        for on in ("press-joc", "press-marinelink", "press-seatrade", "press-stat-times", "press-oilprice",
                   "easa"):
            assert (entries[on]["enabled"], entries[on]["opt_in"]) == (True, False), on
        # Switched on: at once (the store is told; the layer is off, so nobody is asked).
        values = engine.settings.merge({"news_on": ["press-pancanal"]})
        engine.news.set_switches(values["news_off"], values["news_on"])
        assert {entry["id"]: entry for entry in engine.news.status()}["press-pancanal"]["enabled"] is True
        # news_off wins over news_on.
        engine.news.set_switches(["press-pancanal"], ["press-pancanal"])
        assert {entry["id"]: entry for entry in engine.news.status()}["press-pancanal"]["enabled"] is False
        assert engine.news.fetcher.requests == 0
    finally:
        await engine.news.stop()
        await engine.cameras.stop()


async def test_news_on_switches_an_opt_in_source_through_the_route(start, home):
    (home / "settings.json").write_text(json.dumps({"news_off": ["eia", "gdacs"]}), encoding="utf-8")
    client = await start(source="live")
    status = {entry["id"]: entry for entry in client.engine.news.status()}
    assert status["press-pancanal"]["enabled"] is False
    assert (await client.put("/api/settings", json={"news_on": ["press-pancanal"]})).status == 200
    state = await (await client.get("/api/state")).json()
    pancanal = next(entry for entry in state["sources"] if entry["id"] == "press-pancanal")
    assert (pancanal["enabled"], pancanal["opt_in"], pancanal["state"]) == (True, True, "off")   # layer off
    assert (await client.put("/api/settings", json={"news_on": []})).status == 200
    state = await (await client.get("/api/state")).json()
    assert next(entry for entry in state["sources"] if entry["id"] == "press-pancanal")["enabled"] is False
    assert client.engine.news.fetcher.requests == 0                 # the layer stayed off: nobody was asked


# -------------------------------------------------------------- --source none

async def test_with_no_source_the_switch_drives_nothing(start):
    client = await start(source="none")
    ws = await open_ws(client)
    assert await news_on(client) == layers(news=True)
    body = await listing(client)
    assert (body["on"], body["total"], body["items"], body["oil"]) == (True, 0, [], None)
    assert body["tags"] == TAGS_OFF
    message = await next_message(ws, "news")
    assert (message["total"], message["pins"], message["oil"]) == (0, [], None)
    state = await (await client.get("/api/state")).json()
    assert state["sources"] == []
    assert (await client.get("/api/news/n:fake-press:0000000000a1")).status == 404
    assert (await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})).status == 404
    await ws.close()


# ------------------------------------------------------------ the usual locks

async def test_the_news_routes_need_the_sign_in_like_every_route(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/news")).status == 401
    assert (await client.get("/api/news/n:fake-press:0000000000a1")).status == 401
    assert (await client.post("/api/open", json={"news": "n:fake-press:0000000000a1"})).status == 401
    await client.get(f"/?token={TOKEN}")
    answer = await client.get("/api/news", headers={"Origin": "https://evil.example.net"})
    assert answer.status == 403


async def test_the_pages_policy_gains_no_host_from_the_news(start):
    client = await start(source="fake")
    before = (await client.get("/")).headers["Content-Security-Policy"]
    await news_on(client)
    after = (await client.get("/")).headers["Content-Security-Policy"]
    assert after == before
    for word in ("example.com", "example.org", "gdacs", "usgs", "fred", "arcgis", "noaa", "nga.mil"):
        assert word not in after
    # ... and neither does the real engine's: the page loads nothing from any news service.
    live = (await (await start(source="live")).get("/")).headers["Content-Security-Policy"]
    for word in ("gdacs", "earthquake.usgs.gov", "stlouisfed", "arcgis", "nhc.noaa.gov", "nga.mil",
                 "eia.gov", "nasstatus", "gcaptain", "splash247", "joc.com", "loadstar", "oilprice"):
        assert word not in live


async def test_nothing_of_the_news_is_written_to_disk(start, home):
    client = await start(source="fake")
    await news_on(client)
    await listing(client)
    await client.get("/api/news/n:fake-alerts:0000000000b1")
    await client.put("/api/settings", json={"units": "nautical"})  # the one thing that does write
    await client.post("/api/layers", json={"news": False})
    for path in home.rglob("*"):
        if path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace")
            for word in ("Rotterdam", "TESTONE", "Suez", "example.com", "80.25", "n:fake"):
                assert word not in text, path
