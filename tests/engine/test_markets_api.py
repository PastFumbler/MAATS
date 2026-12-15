"""The market figures through the engine's own routes and websocket, with
the made-up figures of --source fake (the table in docs/ARCHITECTURE.md,
"Markets").

No network.
"""

import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest

import engine.app as app_module
from conftest import TOKEN, layers, next_message, open_ws
from engine.app import Engine
from engine.markets import SPECS

OFF = {"on": False, "rev": 0, "figures": []}
OFF_MESSAGE = {"t": "markets", "rev": 0, "figures": []}
FIGURE_KEYS = {"id", "short", "name", "group", "value", "unit", "decimals", "previous",
               "previous_date", "change", "change_pct", "date", "age_days", "age", "credit",
               "credit_link", "source", "source_id", "note"}
# id -> (value, previous, change, change_pct, days back, previous days back, age, note)
TABLE = {
    "brent": (80.25, 79.9, 0.35, 0.44, 7, 8, "days", None),
    "wti": (76.1, 77.0, -0.9, -1.17, 7, 8, "days", None),
    "natgas": (3.3, 3.3, 0, 0, 7, 8, "days", None),
    "diesel": (2.45, 2.41, 0.04, 1.66, 7, 8, "days", "This is made-up test data."),
    "jet": (2.2, None, None, None, 7, None, "days", None),
    "usd-eur": (0.92, 0.915, 0.005, 0.55, 1, 2, "new", None),
    "usd-gbp": (0.78, 0.7825, -0.0025, -0.32, 1, 2, "new", None),
    "usd-jpy": (150.25, 149.75, 0.5, 0.33, 1, 2, "new", None),
    "usd-cny": (7.1, 7.09, 0.01, 0.14, 1, 2, "new", None),
    "usd-index": (120.5, 121.0, -0.5, -0.41, 12, 13, "old", None),
}


async def markets_on(client, **more):
    answer = await client.post("/api/layers", json={"markets": True, **more})
    assert answer.status == 200
    return await answer.json()


async def listing(client):
    answer = await client.get("/api/markets")
    assert answer.status == 200, await answer.text()
    return await answer.json()


def markets_entries(state: dict) -> list[dict]:
    return [entry for entry in state["sources"] if entry["kind"] == "markets"]


# ------------------------------------------------------------------ the layer

async def test_markets_is_the_sixth_layer_and_off_at_start(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["layers"] == layers() and list(state["layers"]) == [
        "ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "temperature", "rain",
        "wind", "radar", "ports", "airports", "advisories", "clouds", "fires", "ash", "aurora"]
    assert "markets" not in json.dumps(state["settings"])            # no setting this round
    assert await listing(client) == OFF
    assert await markets_on(client) == layers(markets=True)
    assert (await listing(client))["on"] is True
    answer = await client.post("/api/layers", json={"markets": False})
    assert await answer.json() == layers()
    assert await listing(client) == OFF
    assert (await client.post("/api/layers", json={"markets": "yes"})).status == 400


async def test_the_route_needs_the_cookie_like_every_other(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/markets")).status == 401


async def test_nothing_of_the_markets_is_contacted_or_made_until_the_layer_is_on(dist):
    engine = Engine(token=TOKEN, source="live", dist=dist)
    try:
        assert [source.id for source in engine.markets.sources] == ["eia-prices", "ecb-fx", "fed-dollar"]
        assert engine.markets.running is False and engine.markets.rev == 0
        # ONE queue and ONE reader of the Brent page for the news and the markets.
        assert engine.markets.fetcher is engine.news.fetcher
        assert engine.markets.sources[0].brent is engine.news.oil_source()
        assert engine.news.fetcher.requests == 0 and engine.news.fetcher._session is None
        assert all(source.requests == 0 for source in engine.markets.sources)
        entries = engine.markets.status()
        assert [(entry["kind"], entry["state"], entry["count"], entry["age"]) for entry in entries] == [
            ("markets", "off", 0, None)] * 3
        assert [(entry["id"], entry["label"], entry["credit"]) for entry in entries] == [
            ("eia-prices", "EIA energy prices", "U.S. EIA"), ("ecb-fx", "ECB exchange rates", "ECB (recalculated)"),
            ("fed-dollar", "Fed dollar index", "Federal Reserve")]
        assert all(entry["link"].startswith("https://") and entry["credit_detail"] for entry in entries)
        # The page fetches nothing itself: its policy names none of the markets' hosts.
        policy = app_module.page_policy(1234, engine.cameras.page_policy(), engine.photos.picture_sources())
        for host in ("eia.gov", "ecb.europa.eu", "frankfurter", "federalreserve"):
            assert host not in policy
    finally:
        await engine.markets.stop()
        await engine.news.stop()
        await engine.cameras.stop()


# ------------------------------------------------------------------ the list

async def test_the_made_up_figures_are_exactly_the_contracts_table(start):
    client = await start(source="fake")
    started = datetime.fromtimestamp(client.engine.news.started, timezone.utc).date()
    await markets_on(client)
    answer = await listing(client)
    assert set(answer) == {"on", "rev", "figures"}
    assert (answer["on"], answer["rev"], len(answer["figures"])) == (True, 1, 10)
    assert [made["id"] for made in answer["figures"]] == list(TABLE) == [spec.id for spec in SPECS]
    for made, spec in zip(answer["figures"], SPECS):
        assert set(made) == FIGURE_KEYS
        value, previous, change, change_pct, back, previous_back, age, note = TABLE[made["id"]]
        assert (made["value"], made["previous"], made["change"], made["change_pct"]) == (
            value, previous, change, change_pct), made["id"]
        assert made["date"] == (started - timedelta(days=back)).isoformat()
        assert made["previous_date"] == (
            (started - timedelta(days=previous_back)).isoformat() if previous_back else None)
        assert (made["age_days"], made["age"], made["note"]) == (back, age, note), made["id"]
        assert (made["short"], made["name"], made["unit"], made["decimals"], made["group"]) == (
            spec.short, spec.name, spec.unit, spec.decimals, spec.group)
        assert (made["credit"], made["credit_link"], made["source"], made["source_id"]) == (
            "Test markets (made-up data)", None, "Test markets", "fake-markets")
    directions = ["none" if made["change"] is None else "up" if made["change"] > 0
                  else "down" if made["change"] < 0 else "flat" for made in answer["figures"]]
    assert (directions.count("up"), directions.count("down"), directions.count("flat"),
            directions.count("none")) == (5, 3, 1, 1)
    assert {made["age"] for made in answer["figures"]} == {"new", "days", "old"}
    # Unchanging: asked again later, the same answer to the last key.
    await asyncio.sleep(0.2)
    assert await listing(client) == answer


async def test_the_status_entry_of_the_made_up_figures(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    (entry,) = markets_entries(state)
    assert (entry["id"], entry["label"], entry["state"], entry["count"], entry["age"]) == (
        "fake-markets", "Test markets", "off", 0, None)
    assert (entry["credit"], entry["link"], entry["credit_detail"]) == ("", "", "")
    await markets_on(client)
    (entry,) = markets_entries(await (await client.get("/api/state")).json())
    assert (entry["state"], entry["count"], entry["detail"], entry["age"]) == ("live", 10, "", 0)


async def test_brent_on_the_ribbon_is_the_news_panels_oil_figure(start):
    client = await start(source="fake")
    await markets_on(client, news=True)
    brent = (await listing(client))["figures"][0]
    oil = (await (await client.get("/api/news")).json())["oil"]
    assert (brent["id"], brent["value"], brent["previous"], brent["date"]) == (
        "brent", oil["brent"], oil["previous"], oil["date"]) and brent["value"] == 80.25
    # "fake-oil" switched off in the news: out of the News panel only.
    await client.put("/api/settings", json={"news_off": ["fake-oil"]})
    assert (await (await client.get("/api/news")).json())["oil"] is None
    assert (await listing(client))["figures"][0]["value"] == 80.25
    # News off altogether: the ribbon keeps its Brent.
    await client.post("/api/layers", json={"news": False})
    assert (await listing(client))["figures"][0]["value"] == 80.25


async def test_with_source_none_the_switch_drives_nothing(start):
    client = await start(source="none")
    assert markets_entries(await (await client.get("/api/state")).json()) == []
    assert await markets_on(client) == layers(markets=True)
    assert await listing(client) == {"on": True, "rev": 1, "figures": []}
    assert client.engine.markets.fetcher.requests == 0


# -------------------------------------------------------------- the websocket

async def test_the_markets_message_carries_the_whole_list(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await next_message(ws, "status")
    await markets_on(client)
    status = await next_message(ws, "status")
    assert status["layers"]["markets"] is True
    assert [entry["state"] for entry in markets_entries(status)] == ["live"]
    message = await next_message(ws, "markets")
    assert set(message) == {"t", "rev", "figures"}
    assert message["rev"] == 1 and message["figures"] == (await listing(client))["figures"]
    assert len(json.dumps(message)) < 8000                           # ten small objects

    # A window that connects while both layers are on gets it after the status and the news.
    await client.post("/api/layers", json={"news": True})
    second = await open_ws(client)
    kinds = [json.loads(await second.receive_str())["t"] for _ in range(4)]
    assert kinds == ["hello", "status", "news", "markets"]
    await second.close()

    await client.post("/api/layers", json={"markets": False, "news": False})
    assert await next_message(ws, "markets") == OFF_MESSAGE
    # ... and one that connects with the layer off gets none.
    third = await open_ws(client)
    kinds = [json.loads(await third.receive_str())["t"] for _ in range(2)]
    assert kinds == ["hello", "status"]
    with pytest.raises(TimeoutError):
        await next_message(third, "markets", timeout=0.6)
    await third.close()
    # On again: `rev` is 1 again for the made-up figures, and the message comes at once.
    await markets_on(client)
    assert (await next_message(ws, "markets"))["rev"] == 1
    await ws.close()


async def test_switching_another_layer_sends_no_markets_message(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await markets_on(client)
    await next_message(ws, "markets")
    await client.post("/api/layers", json={"news": True, "markets": True})    # markets: no change
    with pytest.raises(TimeoutError):
        await next_message(ws, "markets", timeout=0.6)
    await ws.close()


async def test_changes_are_told_at_most_once_every_five_seconds(start, monkeypatch):
    monkeypatch.setattr(app_module, "MARKETS_PUSH_SECONDS", 0.5)
    client = await start(source="fake")
    ws = await open_ws(client)
    await markets_on(client)
    await next_message(ws, "markets")
    store = client.engine.markets
    began = asyncio.get_running_loop().time()
    for _ in range(5):                                       # five changes in a row
        store.rev += 1
        store.on_change()
    message = await next_message(ws, "markets")
    assert asyncio.get_running_loop().time() - began >= 0.4
    assert message["rev"] == 6
    with pytest.raises(TimeoutError):                        # one message for the five, not five
        await next_message(ws, "markets", timeout=0.8)
    # A change that comes after the layer went off is not told as if it were on.
    store.on_change()
    assert (await next_message(ws, "markets"))["rev"] == 6    # the wait was over: told at once
    store.on_change()                                        # this one has to wait ...
    await client.post("/api/layers", json={"markets": False})   # ... and the layer goes off meanwhile
    assert await next_message(ws, "markets") == OFF_MESSAGE
    with pytest.raises(TimeoutError):
        await next_message(ws, "markets", timeout=0.8)
    await ws.close()


async def test_nothing_of_the_markets_is_written_to_disk(start, home):
    client = await start(source="fake")
    before = sorted(str(path.relative_to(home)) for path in home.rglob("*"))
    await markets_on(client)
    await listing(client)
    await client.post("/api/layers", json={"markets": False})
    assert sorted(str(path.relative_to(home)) for path in home.rglob("*")) == before
