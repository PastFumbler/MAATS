"""The chart's history through the engine's own route: with --source fake
(the made-up series), with --source none, and with --source live against
stand-ins for the three services on 127.0.0.1 (docs/ARCHITECTURE.md,
"History and the chart"). Every price is made up. No network.
"""

import asyncio
import time
from datetime import date, datetime, timedelta, timezone

import engine.markets.fake as fake_module
from engine.app import Engine
from engine.markets import RANGES, SPECS
from engine.markets.history import NOTE_NONE
from test_markets import EIA_PATHS, ECB_PATH, FED_PATH, LOCAL, serve_all, service  # noqa: F401
from test_markets_history import (ECB_HIST_PATH, FED_DDP_PATH, HISTORY_KEYS, STANDBY_PATH,
                                  serve_history)

FAKE_CREDIT = "Test markets (made-up data)"


async def history(client, figure_id, range_name=None):
    path = f"/api/markets/history/{figure_id}" + (f"?range={range_name}" if range_name else "")
    answer = await client.get(path)
    return answer.status, await answer.json()


async def markets_on(client):
    assert (await client.post("/api/layers", json={"markets": True})).status == 200


# ------------------------------------------------------------------ the route

async def test_the_route_answers_only_for_the_ten_figures_the_four_ranges_and_the_layer_on(start):
    client = await start(source="fake")
    assert await history(client, "brent") == (409, {"error": "the Markets layer is off"})
    await markets_on(client)
    assert await history(client, "gold") == (404, {"error": "unknown figure"})
    assert await history(client, "BRENT") == (404, {"error": "unknown figure"})
    for bad in ("2y", "", "1M", "5y;", "all"):
        assert (await client.get(f"/api/markets/history/brent?range={bad}")).status == 400
    status, answer = await history(client, "brent", "1y")
    assert status == 200 and answer["range"] == "1y"
    status, answer = await history(client, "brent")
    assert status == 200 and answer["range"] == "5y"                     # left out: 5y


async def test_the_route_needs_the_cookie_like_every_other(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/markets/history/brent")).status == 401


async def test_the_made_up_history_ends_on_every_made_up_figure(start, home):
    client = await start(source="fake")
    await markets_on(client)
    figures = {made["id"]: made for made in (await (await client.get("/api/markets")).json())["figures"]}
    before = sorted(str(path.relative_to(home)) for path in home.rglob("*"))
    for spec in SPECS:
        figure = figures[spec.id]
        for range_name, days in RANGES.items():
            status, answer = await history(client, spec.id, range_name)
            assert status == 200, answer
            assert set(answer) == HISTORY_KEYS
            assert (answer["id"], answer["short"], answer["name"], answer["unit"], answer["decimals"]) == (
                spec.id, spec.short, spec.name, spec.unit, spec.decimals)
            assert answer["points"][-1] == [figure["date"], figure["value"]]
            if figure["previous"] is not None:
                assert answer["points"][-2] == [figure["previous_date"], figure["previous"]]
            assert (answer["last"], answer["to"]) == (figure["date"], figure["date"])
            assert answer["from"] == (date.fromisoformat(figure["date"]) - timedelta(days=days)).isoformat()
            assert (answer["via"], answer["stale"], answer["checked"]) == ("fake", False, client.engine.news.started)
            assert (answer["credit"], answer["credit_link"], answer["source"], answer["source_id"]) == (
                FAKE_CREDIT, None, "Test markets", "fake-markets") == (
                figure["credit"], figure["credit_link"], figure["source"], figure["source_id"])
            if spec.id != "jet":
                assert answer["state"] == "ok" and answer["note"] is None
                assert len(answer["points"]) == days + 1                 # every calendar day
    # Brent is the fake news's oil figure.
    status, brent = await history(client, "brent", "1m")
    assert brent["points"][-2:] == [[figures["brent"]["previous_date"], 79.9], [figures["brent"]["date"], 80.25]]
    # Asked again, the same to the last digit.
    assert await history(client, "usd-jpy", "5y") == await history(client, "usd-jpy", "5y")
    # Nothing is written.
    assert sorted(str(path.relative_to(home)) for path in home.rglob("*")) == before


async def test_made_up_jet_fuel_is_the_history_shown_in_part(start):
    client = await start(source="fake")
    await markets_on(client)
    _, month = await history(client, "jet", "1m")
    _, quarter = await history(client, "jet", "3m")
    _, year = await history(client, "jet", "1y")
    assert month["state"] == "ok" and quarter["state"] == year["state"] == "partial"
    assert quarter["points"] == year["points"] and len(quarter["points"]) == 39
    assert month["note"] == quarter["note"] == "Made-up history: only the last 40 days."
    assert quarter["first"] == (date.fromisoformat(quarter["last"]) - timedelta(days=39)).isoformat()


async def test_the_test_route_makes_the_history_slow_or_failing(start, monkeypatch):
    monkeypatch.setattr(fake_module, "SLOW_SECONDS", 0.4)
    client = await start(source="fake")
    await markets_on(client)
    for body in ({"mode": "fast"}, {"mode": "slow", "more": 1}, {}, {"mode": ["slow"]}):
        assert (await client.post("/api/test/markets-history", json=body)).status == 400
    answer = await client.post("/api/test/markets-history", json={"mode": "fail"})
    assert (answer.status, await answer.json()) == (200, {"mode": "fail"})
    assert await history(client, "wti", "1y") == (
        502, {"error": "Test markets: the history could not be fetched (made-up failure)."})
    await client.post("/api/test/markets-history", json={"mode": "slow"})
    began = time.monotonic()
    status, _ = await history(client, "wti", "1y")
    assert status == 200 and time.monotonic() - began >= 0.35
    await client.post("/api/test/markets-history", json={"mode": "normal"})
    began = time.monotonic()
    assert (await history(client, "wti", "1y"))[0] == 200 and time.monotonic() - began < 0.35


async def test_the_test_route_exists_only_with_made_up_data(start):
    client = await start(source="none")
    assert (await client.post("/api/test/markets-history", json={"mode": "fail"})).status in (404, 405)


async def test_with_source_none_there_is_no_history_and_it_says_why(start, home):
    client = await start(source="none")
    await markets_on(client)
    today = datetime.now(timezone.utc).date()
    for spec in SPECS:
        status, answer = await history(client, spec.id, "3m")
        assert status == 200 and set(answer) == HISTORY_KEYS
        assert (answer["points"], answer["state"], answer["via"], answer["note"]) == ([], "none", "none", NOTE_NONE)
        assert (answer["first"], answer["last"], answer["checked"], answer["stale"]) == (None, None, None, False)
        assert answer["to"] in (today.isoformat(), (today + timedelta(days=1)).isoformat())
    assert client.engine.markets.fetcher.requests == 0
    assert not (home / "markets").exists()


# ------------------------------------------------------- live, against stand-ins

def point_at(engine, service) -> None:
    """Every address of the three live sources, and of their history, on the stand-in."""
    fetcher = engine.news.fetcher
    fetcher.allow_http, fetcher.gap = True, 0.0
    eia, ecb, fed = engine.markets.sources
    oil = engine.news.oil_source()
    oil.url, oil.hosts = service.base + EIA_PATHS["brent"], LOCAL
    eia.hosts = ecb.hosts = ecb.standby_hosts = fed.hosts = LOCAL
    for page in eia.pages:
        page.url = service.base + EIA_PATHS[page.id]
    ecb.url = service.base + ECB_PATH
    ecb.standby_url = service.base + STANDBY_PATH + "{since}..?base=USD&symbols=EUR,GBP,JPY,CNY"
    ecb.history_url = service.base + ECB_HIST_PATH
    fed.url = service.base + FED_PATH
    fed.history_url = service.base + FED_DDP_PATH + "?rel=H10&filetype=csv"


async def test_live_the_history_is_asked_only_when_a_chart_is_and_kept_in_the_data_folder(start, service, home):
    serve_all(service)
    serve_history(service)
    # The ribbon's ECB and Fed answers stay those of the ribbon; the EIA pages are the whole pages.
    client = await start(source="live")
    point_at(client.engine, service)
    await markets_on(client)

    async def figures():
        return (await (await client.get("/api/markets")).json())["figures"]
    async with asyncio.timeout(10):
        while len(await figures()) < 10:
            await asyncio.sleep(0.05)
    assert ECB_HIST_PATH not in service.paths() and FED_DDP_PATH not in service.paths()
    assert not (home / "markets").exists()                               # nothing kept until a chart is asked
    shown = {made["id"]: made for made in await figures()}
    # Brent's chart reads the whole page the ribbon received a moment ago: EIA is not asked again.
    # The ECB's and the Fed's history files are other files: each is asked once.
    for figure_id, file_name, path, more in (("brent", "eia-brent", EIA_PATHS["brent"], 0),
                                             ("usd-gbp", "ecb-fx", ECB_HIST_PATH, 1),
                                             ("usd-index", "fed-dollar", FED_DDP_PATH, 1)):
        asked = service.paths().count(path)
        status, answer = await history(client, figure_id, "1y")
        assert status == 200, answer
        assert service.paths().count(path) == asked + more
        # The last point is the figure exactly as the card shows it.
        assert answer["points"][-1] == [shown[figure_id]["date"], shown[figure_id]["value"]]
        assert answer["last"] == shown[figure_id]["date"]
        assert (answer["credit"], answer["credit_link"], answer["source"], answer["source_id"]) == (
            shown[figure_id]["credit"], shown[figure_id]["credit_link"], shown[figure_id]["source"],
            shown[figure_id]["source_id"])
        assert (home / "markets" / "history" / f"{file_name}.json").exists()
    # Asked again, nobody is asked; the layer off: 409, and nothing more is asked.
    count = len(service.seen)
    await history(client, "usd-eur", "5y")
    assert len(service.seen) == count
    await client.post("/api/layers", json={"markets": False})
    assert (await history(client, "usd-eur", "5y"))[0] == 409
    assert len(service.seen) == count


async def test_nothing_of_the_history_is_made_or_asked_at_start(dist):
    engine = Engine(token="t", source="live", dist=dist)
    try:
        assert engine.news.fetcher.requests == 0
        assert all(kept.task is None and kept.requests == 0 for kept in engine.markets.history.files.values())
    finally:
        await engine.markets.history.stop()
        await engine.news.stop()
        await engine.cameras.stop()
