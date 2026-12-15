"""The races through the engine's own routes and websocket, with the made-up
races of --source fake (the table in docs/ARCHITECTURE.md, "Races") and a
store of made-up typed rows for the open route.

No network, and no browser is ever started: the open route's browser is a
recorder.
"""

import asyncio
import json

import pytest

import engine.app as app_module
from conftest import TOKEN, layers, next_message, open_ws
from engine.app import Engine
from engine.keys import Keys
from engine.races import RacesStore
from engine.races.base import ID_PATTERN
from engine.races.handlist import TypedCalendar
from engine.races.streams import read_channels

OFF = {"on": False, "rev": 0, "races": [], "next": None}
OFF_MESSAGE = {"t": "races", "rev": 0, "races": [], "next": None}
RACE_KEYS = {"id", "series", "tag", "series_name", "kind", "name", "place", "country", "lat", "lon",
             "located", "first_day", "last_day", "start", "end", "sessions", "status", "state", "on_now",
             "stream", "timing", "credit", "credit_link", "source_id", "read_at", "checked"}
# own id -> (series, name, lat, lon, state, status, stream: None | (channel, free, open, blocked_in))
TABLE = {
    "done-fe": ("fe", "Test E-Prix", -33.9, 151.2, "done", "confirmed", ("Formula E", "practice", False, None)),
    "now-gp": ("f1", "Test Grand Prix One", 52.0, 9.0, "now", "confirmed", None),
    "now-f2": ("f2", "Test Feature Race One", 52.0, 9.0, "weekend", "confirmed", None),
    "weekend-gt": ("gtwc-europe", "Test GT Weekend", 44.0, 11.0, "weekend", "confirmed",
                   ("GT World", "races", True, None)),
    "weekend-imsa": ("imsa", "Test 24 Hours", 29.0, -81.0, "weekend", "confirmed", ("IMSA", "races", True, "USA")),
    "dateline": ("motogp", "Test Island GP", -17.7, 179.9, "upcoming", "provisional", None),
    "upcoming-nascar": ("nascar", "Test 400", 35.0, -97.0, "upcoming", "confirmed", None),
    "upcoming-wrc": ("wrc", "Rally of Testland", 62.0, 25.7, "upcoming", "confirmed", None),
    "upcoming-cancel": ("wec", "Test 6 Hours", 46.5, 7.5, "upcoming", "cancelled", None),
}
SIX_FORMS = ('{"camera": "<id>"}', '{"photo": "<object id>"}', '{"news": "<id>"}', '{"folder": "data"}',
             '{"link": "windy-keys" | "openwaters-token" | "openwaters-token-page" | "project" | "release" '
             '| "map:<id>"}', '{"race": "<id>"}')


async def races_on(client, **more):
    answer = await client.post("/api/layers", json={"races": True, **more})
    assert answer.status == 200
    return await answer.json()


async def listing(client):
    answer = await client.get("/api/races")
    assert answer.status == 200, await answer.text()
    return await answer.json()


def races_entries(state: dict) -> list[dict]:
    return [entry for entry in state["sources"] if entry["kind"] == "races"]


# ------------------------------------------------------------------ the layer

async def test_races_is_the_seventh_layer_and_off_at_start(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["layers"] == layers() and list(state["layers"]) == [
        "ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "temperature", "rain",
        "wind", "radar", "ports", "airports", "advisories", "clouds", "fires", "ash", "aurora"]
    assert "races" not in json.dumps(state["settings"])                 # no setting this round
    assert await listing(client) == OFF
    assert await races_on(client) == layers(races=True)
    assert (await listing(client))["on"] is True
    assert await (await client.post("/api/layers", json={"races": False})).json() == layers()
    assert await listing(client) == OFF
    assert (await client.post("/api/layers", json={"races": 1})).status == 400


async def test_the_route_needs_the_cookie_like_every_other(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/races")).status == 401
    assert (await client.post("/api/open", json={"race": "r:fake-races:weekend-gt"})).status == 401


async def test_nothing_of_the_races_is_contacted_or_read_until_the_layer_is_on(dist, home):
    engine = Engine(token=TOKEN, source="live", dist=dist)
    try:
        assert [source.id for source in engine.races.sources] == ["sportstimes", "races-typed"]
        assert engine.races.fetcher is engine.news.fetcher            # ONE polite queue
        assert engine.races.running is False and engine.races.rev == 0
        assert all(source.requests == 0 for source in engine.races.sources)
        assert engine.news.fetcher.requests == 0 and engine.news.fetcher._session is None
        assert [(entry["id"], entry["state"]) for entry in engine.races.status()] == [
            ("sportstimes", "off"), ("races-typed", "off"), ("youtube-races", "off"), ("race-tracks", "off"),
            ("jolpica-f1", "off")]
        assert not (home / "races").exists()
        # The page fetches nothing itself: its policy names none of the races' hosts.
        policy = app_module.page_policy(1234, engine.cameras.page_policy(), engine.photos.picture_sources())
        assert "githubusercontent" not in policy and "jolpi" not in policy
    finally:
        await engine.races.stop()
        await engine.news.stop()
        await engine.cameras.stop()


# ------------------------------------------------------------------ the list

async def test_the_made_up_races_are_exactly_the_contracts_table(start):
    client = await start(source="fake")
    await races_on(client)
    answer = await listing(client)
    assert set(answer) == {"on", "rev", "races", "next"}
    assert (answer["on"], answer["rev"]) == (True, 1)
    assert [race["id"] for race in answer["races"]] == [f"r:fake-races:{own}" for own in TABLE]
    starts = [race["start"] for race in answer["races"]]
    assert starts == sorted(starts)
    for race in answer["races"]:
        assert set(race) == RACE_KEYS and ID_PATTERN.match(race["id"])
        series, name, lat, lon, state, status, stream = TABLE[race["id"].split(":")[2]]
        assert (race["series"], race["name"], race["lat"], race["lon"]) == (series, name, lat, lon)
        assert (race["state"], race["status"]) == (state, status), race["id"]
        assert race["stream"] == (None if stream is None else {
            "channel": stream[0], "free": stream[1], "open": stream[2], "blocked_in": stream[3],
            "site": "www.youtube.com"}), race["id"]
        assert (race["credit"], race["credit_link"], race["source_id"], race["read_at"], race["checked"]) == (
            "Test races (made-up data)", None, "fake-races", None, None)
        assert race["country"] == "Testland" and race["located"] == "circuit"
        # The made-up timing covers the made-up F1 and Formula E races ("Live race standings").
        assert race["timing"] == ("live" if race["series"] in ("f1", "fe") else "none"), race["id"]
        assert len(race["sessions"]) <= 15
    by_id = {race["id"].split(":")[2]: race for race in answer["races"]}
    gp = by_id["now-gp"]
    assert gp["on_now"] == "Race" and [session["name"] for session in gp["sessions"]] == [
        "Practice 1", "Practice 2", "Practice 3", "Qualifying", "Race"]
    assert gp["sessions"][-1]["minutes"] == 120 and gp["tag"] == "F1" and gp["series_name"] == "Formula 1"
    assert by_id["now-f2"]["tag"] == "F2" and by_id["now-f2"]["on_now"] is None
    assert by_id["upcoming-wrc"]["kind"] == "rally" and by_id["upcoming-nascar"]["sessions"] == []
    assert by_id["weekend-imsa"]["sessions"] == [
        {"name": "Race", "kind": "race", "start": by_id["weekend-imsa"]["start"], "minutes": 1440}]
    assert answer["next"]["id"] == "r:fake-races:season-opener"
    assert (answer["next"]["name"], answer["next"]["tag"]) == ("Test Season Opener", "F1")
    assert answer["next"]["start"] == pytest.approx(client.engine.races.started + 45 * 86400)
    assert answer["next"]["first_day"] is None              # it has session times: the window names `start`'s day
    assert "youtube.com/" not in json.dumps(answer)                     # no address ever leaves


async def test_the_status_entry_of_the_made_up_races(start):
    client = await start(source="fake")
    (entry,) = races_entries(await (await client.get("/api/state")).json())
    assert (entry["id"], entry["label"], entry["state"], entry["count"], entry["age"]) == (
        "fake-races", "Test races", "off", 0, None)
    assert (entry["credit"], entry["link"], entry["credit_detail"]) == ("", "", "")
    await races_on(client)
    (entry,) = races_entries(await (await client.get("/api/state")).json())
    assert (entry["state"], entry["count"], entry["detail"], entry["age"]) == ("live", 9, "", None)


async def test_with_source_none_the_switch_drives_nothing(start):
    client = await start(source="none")
    assert races_entries(await (await client.get("/api/state")).json()) == []
    assert await races_on(client) == layers(races=True)
    assert await listing(client) == {"on": True, "rev": 1, "races": [], "next": None}
    assert client.engine.races.fetcher.requests == 0
    assert (await client.post("/api/test/races", json={"empty": True})).status == 404     # fake only


async def test_the_test_route_takes_the_races_away_and_keeps_next(start, monkeypatch):
    monkeypatch.setattr(app_module, "RACES_PUSH_SECONDS", 0.2)
    client = await start(source="fake")
    assert (await client.post("/api/test/races", json={"empty": True})).status == 409    # layer off
    await races_on(client)
    ws = await open_ws(client)
    await next_message(ws, "races")                         # the one a window gets as it connects
    for wrong in ({}, {"empty": "yes"}, {"empty": True, "more": 1}):
        assert (await client.post("/api/test/races", json=wrong)).status == 400, wrong
    answer = await client.post("/api/test/races", json={"empty": True})
    assert answer.status == 200 and await answer.json() == {"empty": True}
    emptied = await listing(client)
    assert emptied["races"] == [] and emptied["next"]["name"] == "Test Season Opener" and emptied["rev"] == 2
    message = await next_message(ws, "races")
    assert message["races"] == [] and message["next"]["name"] == "Test Season Opener"
    await client.post("/api/test/races", json={"empty": False})
    assert len((await listing(client))["races"]) == 9
    await ws.close()


# -------------------------------------------------------------- the websocket

async def test_the_races_message_carries_the_whole_list(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await next_message(ws, "status")
    await races_on(client)
    status = await next_message(ws, "status")
    assert status["layers"]["races"] is True
    assert [entry["state"] for entry in races_entries(status)] == ["live"]
    message = await next_message(ws, "races")
    assert set(message) == {"t", "rev", "races", "next"}
    assert message["rev"] == 1 and message["races"] == (await listing(client))["races"]
    assert message["next"] == (await listing(client))["next"]

    # A window that connects while news, markets and races are on gets it after all three,
    # and the race standings right after it ("Live race standings").
    await client.post("/api/layers", json={"news": True, "markets": True})
    second = await open_ws(client)
    kinds = [json.loads(await second.receive_str())["t"] for _ in range(6)]
    assert kinds == ["hello", "status", "news", "markets", "races", "standings"]
    await second.close()

    await client.post("/api/layers", json={"races": False, "news": False, "markets": False})
    assert await next_message(ws, "races") == OFF_MESSAGE
    third = await open_ws(client)
    assert [json.loads(await third.receive_str())["t"] for _ in range(2)] == ["hello", "status"]
    with pytest.raises(TimeoutError):
        await next_message(third, "races", timeout=0.6)
    await third.close()
    # On again: `rev` grows with every switching-on, and the message comes at once.
    await races_on(client)
    assert (await next_message(ws, "races"))["rev"] == 2
    await ws.close()


async def test_switching_another_layer_sends_no_races_message(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await races_on(client)
    await next_message(ws, "races")
    await client.post("/api/layers", json={"markets": True, "races": True})       # races: no change
    with pytest.raises(TimeoutError):
        await next_message(ws, "races", timeout=0.6)
    await ws.close()


async def test_changes_are_told_at_most_once_every_five_seconds(start, monkeypatch):
    monkeypatch.setattr(app_module, "RACES_PUSH_SECONDS", 0.5)
    client = await start(source="fake")
    ws = await open_ws(client)
    await races_on(client)
    await next_message(ws, "races")
    store = client.engine.races
    began = asyncio.get_running_loop().time()
    for _ in range(5):
        store.rev += 1
        store.on_change()
    message = await next_message(ws, "races")
    assert asyncio.get_running_loop().time() - began >= 0.4
    assert message["rev"] == 6
    with pytest.raises(TimeoutError):
        await next_message(ws, "races", timeout=0.8)
    store.on_change()
    assert (await next_message(ws, "races"))["rev"] == 6    # the wait was over: told at once
    store.on_change()                                        # this one has to wait ...
    await client.post("/api/layers", json={"races": False})   # ... and the layer goes off meanwhile
    assert await next_message(ws, "races") == OFF_MESSAGE
    with pytest.raises(TimeoutError):
        await next_message(ws, "races", timeout=0.8)
    await ws.close()


# ------------------------------------------------------------ the open route

async def test_the_made_up_races_open_nothing(start):
    client = await start(source="fake")
    opened = []
    client.engine.open_in_browser = opened.append
    assert (await client.post("/api/open", json={"race": "r:fake-races:weekend-gt"})).status == 404   # layer off
    await races_on(client)
    for own in ("weekend-gt", "weekend-imsa"):
        assert (await client.post("/api/open", json={"race": f"r:fake-races:{own}"})).status == 204
    assert client.engine.races.opened == ["https://www.youtube.com/@GTWorld/live",
                                          "https://www.youtube.com/@IMSA/live"]
    for own in ("done-fe", "now-gp", "upcoming-nascar", "upcoming-cancel", "nothing"):
        assert (await client.post("/api/open", json={"race": f"r:fake-races:{own}"})).status == 404, own
    for evil in ("https://www.youtube.com/@GTWorld/live", "r:fake-races:../x", "R:FAKE-RACES:WEEKEND-GT", ""):
        assert (await client.post("/api/open", json={"race": evil})).status == 404, evil
    assert opened == []                                     # no browser was ever started


async def test_the_open_route_names_six_forms(start):
    client = await start(source="fake")
    await races_on(client)
    for wrong in ({"race": 5}, {"race": ["r:fake-races:weekend-gt"]}, {},
                  {"race": "r:fake-races:weekend-gt", "camera": "c:fake-cameras:00-1"},
                  {"race": "r:fake-races:weekend-gt", "url": "https://evil.example/"}):
        reply = await client.post("/api/open", json=wrong)
        if "url" in wrong:
            assert reply.status == 204                       # an unknown key is ignored; the race is opened
            continue
        assert reply.status == 400, wrong
        error = (await reply.json())["error"]
        assert all(form in error for form in SIX_FORMS), error


def typed_store(tmp_path, clock) -> RacesStore:
    """A store of made-up typed rows, with the real channel list."""
    from datetime import datetime, timezone
    today = datetime.fromtimestamp(clock(), timezone.utc).date()
    (tmp_path / "circuits.json").write_text(json.dumps({"version": 1, "circuits": [
        {"id": "prova", "name": "Prova Circuit", "country": "Testland", "lat": 44.0, "lon": 11.0,
         "wikidata": None, "kind": "track"}]}), encoding="utf-8")
    (tmp_path / "calendar.json").write_text(json.dumps({"version": 1, "events": [
        {"id": "gt-now", "series": "gtwc-europe", "name": "Test GT Now", "circuit": "prova",
         "first_day": today.isoformat(), "last_day": today.isoformat(), "status": "confirmed",
         "race_start": None, "race_hours": None, "source": "https://series.example.org/calendar",
         "checked": "2026-12-03"},
        {"id": "nascar-now", "series": "nascar", "name": "Test 300", "circuit": "prova",
         "first_day": today.isoformat(), "last_day": today.isoformat(), "status": "confirmed",
         "race_start": None, "race_hours": None, "source": "https://series.example.org/calendar",
         "checked": "2026-12-03"}]}), encoding="utf-8")
    channels, _ = read_channels()
    return RacesStore([TypedCalendar(tmp_path / "calendar.json", tmp_path / "circuits.json")],
                      channels=channels, youtube_entry=True)


async def test_the_open_route_opens_only_the_address_the_engine_builds(start, tmp_path):
    client = await start(source="none")
    engine = client.engine
    engine.races = typed_store(tmp_path, engine.races._clock)
    engine.races.on_change = engine._races_changed
    opened = []
    engine.open_in_browser = opened.append
    assert (await client.post("/api/open", json={"race": "r:races-typed:gt-now"})).status == 404   # layer off
    await races_on(client)
    answer = await listing(client)
    assert [race["id"] for race in answer["races"]] == ["r:races-typed:gt-now", "r:races-typed:nascar-now"]
    gt = answer["races"][0]
    assert (gt["state"], gt["stream"]["open"], gt["checked"], gt["read_at"]) == ("weekend", True, "2026-12-03", None)
    assert gt["credit"] == "Dates typed by Planeteer - MAATS from series.example.org, checked 3 Dec 2026"
    assert gt["credit_link"] == "https://series.example.org/calendar"
    assert (await client.post("/api/open", json={"race": "r:races-typed:gt-now"})).status == 204
    assert opened == ["https://www.youtube.com/@GTWorld/live"]
    assert (await client.post("/api/open", json={"race": "r:races-typed:nascar-now"})).status == 404
    # The status entries of a live-like store: the typed list and YouTube.
    entries = races_entries(await (await client.get("/api/state")).json())
    assert [(entry["id"], entry["state"], entry["count"]) for entry in entries] == [
        ("races-typed", "live", 2), ("youtube-races", "live", 1)]

    def cannot(_address):
        raise OSError("no browser")
    engine.open_in_browser = cannot
    assert (await client.post("/api/open", json={"race": "r:races-typed:gt-now"})).status == 500
    await client.post("/api/layers", json={"races": False})
    engine.open_in_browser = opened.append
    assert (await client.post("/api/open", json={"race": "r:races-typed:gt-now"})).status == 404
    assert len(opened) == 1


async def test_a_tampered_channel_list_opens_nothing(start, tmp_path):
    client = await start(source="none")
    engine = client.engine
    engine.races = typed_store(tmp_path, engine.races._clock)
    opened = []
    engine.open_in_browser = opened.append
    await races_on(client)
    channel = engine.races.channels["gtwc-europe"]
    engine.races.channels["gtwc-europe"] = type(channel)(**{**channel.__dict__, "handle": "x/../evil",
                                                            "channel_id": None})
    assert (await client.post("/api/open", json={"race": "r:races-typed:gt-now"})).status == 404
    assert opened == []


async def test_a_made_up_key_appears_in_no_answer(start, home):
    key = "racesSecretKey1234567890"
    client = await start(source="fake")
    client.engine.keys = Keys({"windy_webcams": key})
    store = client.engine.races
    event = store.sources[0]._events[0]
    store.sources[0]._events[0] = type(event)(**{**event.__dict__, "name": f"Leak {key}"})
    await races_on(client)
    ws = await open_ws(client)
    message = await next_message(ws, "races")
    assert key not in json.dumps(message) and key not in json.dumps(await listing(client))
    assert key not in await (await client.get("/api/state")).text()
    await ws.close()
