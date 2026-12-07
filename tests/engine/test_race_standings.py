"""The race standings (docs/ARCHITECTURE.md, "Live race standings"): the
rows read one at a time, the Jolpica F1 results, the address, host and size
rules, the pacing after a failure, asking only while the Races layer is on
and a race is on now or has just finished, and the route and the message
with the made-up standings of --source fake.

No network: the results service is played by a stand-in server on
127.0.0.1. Every driver, team and time below is made up, in the shape of the
real answers.
"""

import asyncio
import json

import pytest
from aiohttp import web

import engine.app as app_module
import engine.races.fake as fake_module
import engine.races.standings as standings_module
from conftest import TOKEN, next_message, open_ws
from engine.app import Engine
from engine.cameras.base import Busy, SourceError
from engine.news.fetch import Fetcher
from engine.news.store import MAX_RETRY
from engine.races import make_races
from engine.races.base import ID_PATTERN
from engine.races.jolpica import (LICENCE_LINK, SEASON_FOR, SEASON_MISSED_FOR, SEASON_ROUNDS_MOST, JolpicaResults,
                                  read_result, read_season)
from engine.races.standings import (FAILURES_MOST, LIVE_RETRY_FIRST, LIVE_RETRY_MOST, LIVE_SECONDS,
                                    RESULT_FOR, RESULT_LATE_SECONDS, RESULT_SECONDS, ROWS_MOST, Standings,
                                    StandingsSource, row_of, rows_of)

NOW = 1_796_000_000.0
HOUR, MINUTE = 3600.0, 60.0
LOCAL = ("127.0.0.1",)
STANDINGS_KEYS = {"race", "session", "kind", "laps", "rows", "updated", "source_id", "credit", "credit_link",
                  "licence", "licence_link", "changes"}
ROW_KEYS = {"pos", "number", "driver", "team", "gap", "laps", "status"}
GP = "r:sportstimes:f1-2026-23"


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


def session(name="Race", kind="race", start=NOW - 30 * MINUTE, minutes=120) -> dict:
    return {"name": name, "kind": kind, "start": start, "minutes": minutes}


def race(race_id=GP, series="f1", state="now", on_now="Race", sessions=None, status="confirmed") -> dict:
    """The keys of a RACE the keeper reads."""
    return {"id": race_id, "series": series, "source_id": race_id.split(":")[1], "state": state, "on_now": on_now,
            "status": status, "name": "Test Grand Prix", "first_day": "2026-12-04", "last_day": "2026-12-06",
            "sessions": sessions if sessions is not None else [session()]}


class Store:
    """What the keeper needs of the races store: its races at this moment, and the polite queue."""

    def __init__(self, races=(), fetcher=None):
        self.list = list(races)
        self.fetcher = fetcher

    def races(self):
        return list(self.list)


class Counting(StandingsSource):
    id, label, credit, link = "counting", "Counting", "Counting", "https://timing.example/terms"
    table_credit = "Timing: Counting"
    live = True
    results = True

    def __init__(self, live=True, final_after=0):
        super().__init__()
        self.live = live
        self.final_after = final_after       # result questions answered "not in yet" first
        self.calls = []
        self.fail: SourceError | None = None

    def serves(self, series, source_id):
        return series == "f1"

    async def ask(self, fetcher, race, session, mode, now):
        self.calls.append((race["id"], session["name"], mode, now))
        if self.fail is not None:
            raise self.fail
        if mode == "live":
            return {"kind": "live", "laps": 7, "rows": [{"pos": 1, "driver": "Test Driver A", "laps": 7},
                                                        {"pos": 2, "driver": "Test Driver B", "gap": "+1.0"}]}
        if sum(1 for call in self.calls if call[2] == "result") <= self.final_after:
            return None
        return {"kind": "final", "laps": 9, "rows": [{"pos": 1, "driver": "Test Driver B", "gap": "30:00.000"}]}


async def keeper_with(source, races, clock):
    keeper = Standings([source], clock=clock)
    store = Store(races)
    keeper.start(store)
    keeper._task.cancel()                   # the tests take the steps themselves
    await asyncio.gather(keeper._task, return_exceptions=True)
    return keeper, store


# ------------------------------------------------------------------ the rows

def test_rows_are_read_one_at_a_time():
    rows, left_out = rows_of([
        {"pos": 2, "number": "44", "driver": "Test <b>Driver</b> B", "team": "Test Team", "gap": "+1.234", "laps": 9},
        {"pos": 1, "driver": "Test Driver A", "laps": 9, "gap": "Leader"},
        {"pos": 3},                                         # no driver
        {"pos": 0, "driver": "Nobody"},                     # no position
        {"pos": "4", "driver": "Text position"},
        {"pos": True, "driver": "Yes"},
        {"pos": 2, "driver": "Second number two"},          # a position once
        "not a row", None,
        {"pos": 5, "driver": "Test Driver E", "number": "#1; drop", "laps": -1, "team": 7, "gap": "\u0007+2"},
    ])
    assert [row["pos"] for row in rows] == [1, 2, 5]
    assert left_out == 7
    assert all(set(row) == ROW_KEYS for row in rows)
    assert rows[1]["driver"] == "Test Driver B" and rows[1]["number"] == "44"
    # A wrong number, lap count or team is dropped, not the row.
    assert (rows[2]["number"], rows[2]["laps"], rows[2]["team"], rows[2]["gap"]) == (None, None, None, "+2")


def test_rows_are_capped_and_ordered():
    rows, left_out = rows_of([{"pos": n, "driver": f"Test Driver {n}"} for n in range(99, 0, -1)] * 2)
    assert len(rows) == ROWS_MOST and [row["pos"] for row in rows] == list(range(1, ROWS_MOST + 1))
    assert left_out > 0
    assert rows_of("nonsense") == ([], 0) and row_of({"pos": 100, "driver": "Too far"}) is None


# ------------------------------------------------------------- Jolpica F1

def made_result(position, number, given, family, team, laps, status="Finished", time=None) -> dict:
    row = {"number": number, "position": str(position), "positionText": str(position), "points": "0",
           "Driver": {"driverId": family.lower(), "givenName": given, "familyName": family},
           "Constructor": {"constructorId": team.lower(), "name": team},
           "grid": "1", "laps": str(laps), "status": status}
    if time is not None:
        row["Time"] = {"millis": "1", "time": time}
    return row


def answer(results=None, season="2026", number="23", day="2026-12-06", key="Results", races=True) -> bytes:
    found = [{"season": season, "round": number, "raceName": "Test Grand Prix", "date": day, "time": "13:00:00Z",
              key: results if results is not None else [
                  made_result(1, "8", "Test", "Alpha", "Test Team Red", 50, time="1:30:00.000"),
                  made_result(2, "9", "Test", "Bravo", "Test Team Blue", 50, time="+3.210"),
                  made_result(3, "10", "Test", "Charlie", "Test Team Red", 49, status="Lapped", time="+20.5"),
                  {"position": "x", "Driver": "broken"},
                  made_result(4, "11", "Test", "Delta", "Test Team Blue", 12, status="Retired"),
              ]}] if races else []
    return json.dumps({"MRData": {"series": "f1", "RaceTable": {"season": season, "round": number,
                                                                "Races": found}}}).encode()


def season(rounds=((21, "2026-11-22"), (22, "2026-11-29"), (23, "2026-12-06")), year="2026") -> bytes:
    """Jolpica's list of a season's races, in its shape: each race's round and day."""
    races = [{"season": year, "round": str(number), "raceName": f"Test Grand Prix {number}", "date": day,
              "time": "13:00:00Z", "Circuit": {"circuitId": "test"}} for number, day in rounds]
    return json.dumps({"MRData": {"series": "f1", "RaceTable": {"season": year, "Races": races}}}).encode()


def test_a_jolpica_result_is_read_and_a_broken_row_left_out():
    table = read_result(answer(), 2026, 23, "2026-12-04", "2026-12-06", "Race")
    rows, left_out = rows_of(table["rows"])
    assert table["kind"] == "final" and table["laps"] == 50 and left_out == 1
    assert [(row["pos"], row["number"], row["driver"], row["team"], row["gap"], row["laps"], row["status"])
            for row in rows] == [
        (1, "8", "Test Alpha", "Test Team Red", "1:30:00.000", 50, None),
        (2, "9", "Test Bravo", "Test Team Blue", "+3.210", 50, None),
        (3, "10", "Test Charlie", "Test Team Red", "+1 Lap", 49, None),      # its time is not a gap
        (4, "11", "Test Delta", "Test Team Blue", "Retired", 12, "Retired")]
    sprint = read_result(answer(key="SprintResults"), 2026, 23, "2026-12-04", "2026-12-06", "Sprint")
    assert len(rows_of(sprint["rows"])[0]) == 4


def test_a_result_not_in_yet_is_nothing():
    assert read_result(answer(races=False), 2026, 23, "2026-12-04", "2026-12-06", "Race") is None
    assert read_result(answer(results=[]), 2026, 23, "2026-12-04", "2026-12-06", "Race") is None
    # The sprint's results are under another key: a race answer holds no sprint.
    assert read_result(answer(), 2026, 23, "2026-12-04", "2026-12-06", "Sprint") is None


@pytest.mark.parametrize("body, why", [
    (answer(number="22"), "another race"),
    (answer(season="2025"), "another race"),
    (answer(day="2026-11-20"), "not on the calendar's days"),
    (b"<html>busy</html>", "could not be read"),
    (b'{"MRData": {"RaceTable": {"Races": "none"}}}', "could not be read"),
    (b"[" * 100_000, "could not be read"),
])
def test_an_answer_for_another_race_or_not_this_shape_is_refused(body, why):
    with pytest.raises(SourceError, match=why):
        read_result(body, 2026, 23, "2026-12-04", "2026-12-06", "Race")


def test_a_season_list_is_read_race_by_race():
    rounds = read_season(json.dumps({"MRData": {"RaceTable": {"Races": [
        {"season": "2026", "round": "1", "date": "2026-03-08"},
        {"season": "2025", "round": "2", "date": "2025-03-15"},          # another season
        {"season": "2026", "round": "x", "date": "2026-03-22"},          # no round
        {"season": "2026", "round": "4", "date": "soon"},                # no day
        "not a race",
        {"season": "2026", "round": "5", "date": "2026-04-05"}]}}}).encode(), 2026)
    assert [(number, held.isoformat()) for number, held in rounds] == [(1, "2026-03-08"), (5, "2026-04-05")]
    for body in (b"<html>busy</html>", b'{"MRData": {"RaceTable": {"Races": "none"}}}'):
        with pytest.raises(SourceError, match="list of races could not be read"):
            read_season(body, 2026)


class StandIn:
    def __init__(self):
        self.body = answer()
        self.season = season()
        self.status = 200
        self.headers = {}
        self.seen: list[web.Request] = []

    async def handle(self, request):
        self.seen.append(request)
        if self.status != 200:
            return web.Response(status=self.status, headers=self.headers)
        body = self.season if request.path.endswith("/races/") else self.body
        return web.Response(body=body, content_type="application/json")


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}/ergast/f1"
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


def local_jolpica(service) -> JolpicaResults:
    source = JolpicaResults(base=service.base)
    source.hosts = LOCAL
    return source


async def test_jolpica_asks_one_address_per_race_or_sprint_and_nothing_else(service, fetcher):
    source = local_jolpica(service)
    over = race(state="done", on_now=None, sessions=[session("Sprint", start=NOW - 30 * HOUR, minutes=45),
                                                     session("Race", start=NOW - 3 * HOUR)])
    table = await source.ask(fetcher, over, over["sessions"][1], "result", NOW)
    assert table["kind"] == "final"
    service.body = answer(key="SprintResults")
    assert (await source.ask(fetcher, over, over["sessions"][0], "result", NOW))["kind"] == "final"
    # The season's list once, then the race and the sprint.
    assert [(seen.path, dict(seen.query)) for seen in service.seen] == [
        ("/ergast/f1/2026/races/", {"format": "json", "limit": str(SEASON_ROUNDS_MOST)}),
        ("/ergast/f1/2026/23/results/", {"format": "json", "limit": str(ROWS_MOST)}),
        ("/ergast/f1/2026/23/sprint/", {"format": "json", "limit": str(ROWS_MOST)})]
    assert all("Mozilla" not in seen.headers["User-Agent"] and "Cookie" not in seen.headers for seen in service.seen)
    # No live timing; no qualifying; no race of another calendar: nobody is asked.
    assert await source.ask(fetcher, over, over["sessions"][1], "live", NOW) is None
    assert await source.ask(fetcher, over, session("Qualifying", "qualifying"), "result", NOW) is None
    typed = race("r:races-typed:f1-2026-23", state="done", on_now=None)
    assert await source.ask(fetcher, typed, typed["sessions"][0], "result", NOW) is None
    assert len(service.seen) == 3 and source.season_requests == 1


async def test_jolpica_finds_the_round_by_its_day_when_the_numbers_differ(service, fetcher):
    # A race was called off: the calendar still calls the 6 December race round 22, Jolpica round 21.
    service.season = season(((20, "2026-11-22"), (21, "2026-12-06")))
    service.body = answer(number="21")
    source = local_jolpica(service)
    renumbered = race("r:sportstimes:f1-2026-22", state="done", on_now=None)
    table = await source.ask(fetcher, renumbered, renumbered["sessions"][0], "result", NOW)
    assert table["kind"] == "final" and len(rows_of(table["rows"])[0]) == 4
    assert [seen.path for seen in service.seen] == ["/ergast/f1/2026/races/", "/ergast/f1/2026/21/results/"]


async def test_jolpica_with_no_race_on_the_days_says_so_naming_the_race(service, fetcher):
    service.season = season(((21, "2026-11-22"), (22, "2026-11-29")))     # nothing on 4 to 6 December
    clock = Clock(NOW)
    source = local_jolpica(service)
    keeper = Standings([source], clock=clock)
    keeper._store = Store([race(state="done", on_now=None, sessions=[session(start=NOW - 3 * HOUR)])], fetcher)
    await keeper.step()
    assert [seen.path for seen in service.seen] == ["/ergast/f1/2026/races/"]      # no result asked for
    assert source.problem == "its 2026 list has no race on the days of Test Grand Prix"
    entry = keeper.status(True)[0]
    assert entry["state"] == "error" and "Test Grand Prix" in entry["detail"]
    # Asked again after its pause: the list is still fresh (under an hour), so nobody is asked.
    clock.now = source.next_at
    await keeper.step()
    assert len(service.seen) == 1 and source.failures == 2
    # An hour on, the list is read again; now the race is in it.
    service.season = season()
    clock.now = max(source.next_at, NOW + SEASON_MISSED_FOR)
    await keeper.step()
    assert [seen.path for seen in service.seen][1:] == ["/ergast/f1/2026/races/", "/ergast/f1/2026/23/results/"]
    assert source.problem == "" and [record["kind"] for record in keeper._held.values()] == ["final"]


async def test_jolpica_keeps_the_season_list_a_day(service, fetcher):
    source = local_jolpica(service)
    over = race(state="done", on_now=None, sessions=[session("Sprint", start=NOW - 30 * HOUR, minutes=45),
                                                     session("Race", start=NOW - 3 * HOUR)])
    service.body = answer(races=False)                                   # not in yet
    for later in (0, RESULT_SECONDS, 2 * RESULT_SECONDS, SEASON_FOR - 1):
        assert await source.ask(fetcher, over, over["sessions"][1], "result", NOW + later) is None
    assert source.season_requests == 1
    assert [seen.path for seen in service.seen].count("/ergast/f1/2026/races/") == 1
    await source.ask(fetcher, over, over["sessions"][1], "result", NOW + SEASON_FOR)
    assert source.season_requests == 2 and len(service.seen) == 7


async def test_jolpica_serves_only_the_automatic_f1_rounds():
    source = JolpicaResults()
    assert source.serves("f1", "sportstimes") and not source.serves("f1", "races-typed")
    assert not any(source.serves(series, "sportstimes") for series in ("f2", "f3", "fe", "indycar", "motogp"))
    assert (source.live, source.results, source.hosts) == (False, True, ("api.jolpi.ca",))


@pytest.mark.parametrize("base, why", [
    ("http://api.jolpi.ca/ergast/f1", "not https"),
    ("https://elsewhere.example/ergast/f1", "not one of this source's hosts"),
])
async def test_jolpica_asks_only_its_own_host_over_https(base, why):
    made = Fetcher()                                         # the real rules; nothing leaves this PC
    source = JolpicaResults(base=base)
    over = race(state="done", on_now=None)
    with pytest.raises(SourceError, match=why):
        await source.ask(made, over, over["sessions"][0], "result", NOW)
    assert made.requests == 0
    await made.close()


async def test_an_answer_too_large_is_refused(service, fetcher):
    service.body = b'{"pad": "' + b"x" * (300 * 1024) + b'"}'
    source = local_jolpica(service)
    over = race(state="done", on_now=None)
    with pytest.raises(SourceError, match="larger than 256 kB"):
        await source.ask(fetcher, over, over["sessions"][0], "result", NOW)


async def test_a_429_waits_as_long_as_the_service_asks(service, fetcher):
    service.status, service.headers = 429, {"Retry-After": "7200"}
    clock = Clock(NOW)
    source = local_jolpica(service)
    keeper = Standings([source], clock=clock)
    store = Store([race(state="done", on_now=None, sessions=[session(start=NOW - 3 * HOUR)])], fetcher)
    keeper._store = store
    await keeper.step()
    assert source.next_at == NOW + 7200 and source.failures == 1
    entry = keeper.status(True)[0]
    assert (entry["id"], entry["state"], entry["count"]) == ("jolpica-f1", "error", 0)
    assert entry["detail"] == "Jolpica F1 API: the service asked us to slow down; trying again in 2 h"
    clock.now += 7100
    await keeper.step()
    assert len(service.seen) == 1                            # not before its time
    clock.now += 200
    service.status = 503
    service.headers = {}
    await keeper.step()
    assert len(service.seen) == 2 and source.failures == 2
    assert source.next_at == clock.now + 30 * MINUTE         # doubled from 15 minutes
    clock.now += 31 * MINUTE
    service.status = 200
    await keeper.step()
    assert source.failures == 0 and keeper.status(True)[0]["state"] == "live"
    assert [record["kind"] for record in keeper._held.values()] == ["final"]
    assert keeper.standings() == []                          # (not started: nothing is given out)


# ------------------------------------------------------------ the keeper

async def test_nothing_is_asked_before_the_layer_is_on_or_after_it_goes_off():
    clock = Clock()
    source = Counting()
    keeper = Standings([source], clock=clock)
    await keeper.step()
    assert source.calls == [] and keeper.listing() == {"on": False, "rev": 0, "standings": []}
    assert keeper.message() == {"t": "standings", "rev": 0, "standings": []}
    store = Store([race()])
    keeper.start(store)
    for _ in range(50):
        if source.calls:
            break
        await asyncio.sleep(0.01)
    assert [call[2] for call in source.calls] == ["live"]
    assert keeper.listing()["on"] is True and keeper.listing()["rev"] >= 2
    await keeper.stop()
    assert not keeper.running and keeper._store is None
    await keeper.step()
    clock.now += HOUR
    await asyncio.sleep(0.05)
    assert len(source.calls) == 1
    assert keeper.listing() == {"on": False, "rev": 0, "standings": []}


async def test_a_live_race_is_asked_every_few_seconds_and_nothing_else_is():
    clock = Clock()
    source = Counting()
    races = [race(),
             race("r:sportstimes:f1-2026-22", state="weekend", on_now=None,
                  sessions=[session(start=NOW + 20 * HOUR)]),
             race("r:sportstimes:f1-2026-24", state="upcoming", on_now=None,
                  sessions=[session(start=NOW + 9 * 24 * HOUR)]),
             race("r:sportstimes:nascar-x", series="nascar"),         # no source for it
             race("r:sportstimes:f1-2026-25", status="cancelled")]
    keeper, _store = await keeper_with(source, races, clock)
    await keeper.step()
    await keeper.step()
    assert [(call[0], call[2]) for call in source.calls] == [(GP, "live")]
    clock.now += LIVE_SECONDS - 1
    await keeper.step()
    assert len(source.calls) == 1
    clock.now += 1
    await keeper.step()
    assert len(source.calls) == 2
    (held,) = keeper.listing()["standings"]
    assert set(held) == STANDINGS_KEYS and ID_PATTERN.match(held["race"])
    assert (held["race"], held["session"], held["kind"], held["laps"], held["updated"]) == (GP, "Race", "live", 7, clock.now)
    assert (held["source_id"], held["credit"], held["credit_link"]) == (
        "counting", "Timing: Counting", "https://timing.example/terms")
    assert (held["licence"], held["licence_link"], held["changes"]) == ("", None, "")
    assert [row["driver"] for row in held["rows"]] == ["Test Driver A", "Test Driver B"]


async def test_after_the_finish_the_result_is_asked_until_it_is_in_then_never_again():
    clock = Clock()
    source = Counting(live=False, final_after=2)
    finished = race(state="done", on_now=None, sessions=[session(start=NOW - 3 * HOUR)])
    keeper, store = await keeper_with(source, [finished], clock)
    await keeper.step()
    assert [call[2] for call in source.calls] == ["result"] and keeper.listing()["standings"] == []
    clock.now += RESULT_SECONDS - 1
    await keeper.step()
    assert len(source.calls) == 1
    clock.now += 1
    await keeper.step()
    assert len(source.calls) == 2
    clock.now += RESULT_SECONDS
    await keeper.step()
    (held,) = keeper.listing()["standings"]
    assert (held["kind"], held["session"], held["laps"]) == ("final", "Race", 9)
    for _ in range(5):
        clock.now += RESULT_LATE_SECONDS
        await keeper.step()
    assert len(source.calls) == 3                            # the result is in: never asked again
    assert keeper.listing()["standings"] == [held]           # and kept while the race is in the list
    store.list = []                                          # the race left the list (48 hours after)
    await keeper.step()
    assert keeper.listing()["standings"] == []


async def test_a_result_long_awaited_is_asked_hourly():
    clock = Clock()
    source = Counting(live=False, final_after=99)
    late = race(state="done", on_now=None, sessions=[session(start=NOW - 9 * HOUR)])
    keeper, _store = await keeper_with(source, [late], clock)
    await keeper.step()
    clock.now += RESULT_SECONDS
    await keeper.step()
    assert len(source.calls) == 1
    clock.now += RESULT_LATE_SECONDS - RESULT_SECONDS
    await keeper.step()
    assert len(source.calls) == 2


async def test_a_live_table_whose_session_ended_says_so_until_the_result_comes():
    clock = Clock()
    source = Counting(final_after=0)
    on = race()
    keeper, store = await keeper_with(source, [on], clock)
    await keeper.step()
    assert keeper.listing()["standings"][0]["kind"] == "live"
    clock.now += 2 * HOUR
    store.list = [race(state="done", on_now=None)]
    source.fail = SourceError("could not reach the service")
    await keeper.step()
    assert keeper.listing()["standings"][0]["kind"] == "ended"
    assert keeper.status(True)[0]["state"] == "stale"
    source.fail = None
    clock.now = source.next_at
    await keeper.step()
    assert keeper.listing()["standings"][0]["kind"] == "final"


async def test_a_failing_live_source_waits_30_seconds_doubling():
    clock = Clock()
    source = Counting()
    source.fail = SourceError("the service answered HTTP 500")
    keeper, _store = await keeper_with(source, [race()], clock)
    await keeper.step()
    assert source.next_at == NOW + LIVE_RETRY_FIRST
    clock.now = source.next_at
    await keeper.step()
    assert source.next_at == clock.now + 2 * LIVE_RETRY_FIRST
    assert keeper.status(True)[0]["detail"] == "Counting: the service answered HTTP 500; trying again in 1 min"


async def test_an_unexpected_fault_is_one_failure_not_the_end():
    clock = Clock()
    source = Counting()
    source.fail = KeyError("boom")
    keeper, _store = await keeper_with(source, [race()], clock)
    await keeper.step()
    assert source.problem == "its answer could not be read"
    source.fail = None
    clock.now = source.next_at
    await keeper.step()
    assert keeper.listing()["standings"][0]["kind"] == "live"


async def test_after_48_hours_a_result_is_neither_asked_for_nor_kept():
    clock = Clock()
    source = Counting(live=False, final_after=0)
    finished = race(state="done", on_now=None, sessions=[session(start=NOW - 3 * HOUR)])
    waiting = race("r:sportstimes:f1-2026-24", state="done", on_now=None, sessions=[session(start=NOW - 3 * HOUR)])
    keeper, _store = await keeper_with(source, [finished], clock)
    await keeper.step()
    assert [record["kind"] for record in keeper._held.values()] == ["final"]
    end = NOW - 3 * HOUR + 120 * MINUTE
    clock.now = end + RESULT_FOR - 1
    await keeper.step()
    assert len(keeper.listing()["standings"]) == 1                     # kept up to 48 hours...
    clock.now = end + RESULT_FOR + 1
    await keeper.step()
    assert keeper.listing()["standings"] == [] and keeper._final == {}     # ...then no more, race listed or not
    # A result never in is not asked for after 48 hours either.
    late = Counting(live=False, final_after=99)
    keeper, _store = await keeper_with(late, [waiting], Clock(end + RESULT_FOR + 1))
    await keeper.step()
    assert late.calls == []


async def test_when_a_table_is_next_due_goes_with_its_race():
    clock = Clock()
    source = Counting(live=False, final_after=99)
    finished = race(state="done", on_now=None, sessions=[session(start=NOW - 3 * HOUR)])
    keeper, store = await keeper_with(source, [finished], clock)
    await keeper.step()
    assert list(keeper._due) == [("counting", GP, "Race")]
    store.list = []
    await keeper.step()
    assert keeper._due == {}


def test_a_thousand_failures_in_a_row_do_not_overflow_the_pause():
    for mode, most in (("result", MAX_RETRY), ("live", LIVE_RETRY_MOST)):
        source = Counting()
        source.failures = 5000
        pause = source.failed(SourceError("the service answered HTTP 500"), NOW, mode)
        assert pause == most and source.next_at == NOW + most
        assert source.failures == FAILURES_MOST


def test_a_pause_that_cannot_be_worked_out_still_sets_the_next_question():
    source = Counting()
    busy = Busy(retry_after=7200)
    busy.retry_after = "soon"                                            # not a number
    assert source.failed(busy, NOW, "result") == MAX_RETRY and source.next_at == NOW + MAX_RETRY


async def test_what_a_race_card_can_show_per_series(home):
    from engine.news import make_news
    live = make_races("live", make_news("live"))
    assert live.standings.timing("f1", "sportstimes") == "result"
    assert live.standings.timing("f1", "races-typed") == "none"
    for series in ("f2", "f3", "f1-academy", "fe", "indycar", "motogp", "gtwc-europe", "gtwc-america", "igtc",
                   "gt4-europe", "imsa", "wec", "nascar", "wrc"):
        assert live.standings.timing(series, "sportstimes") == "none"
        assert live.standings.timing(series, "races-typed") == "none"
    assert make_races("none", make_news("none")).standings.timing("f1", "sportstimes") == "none"
    assert live.fetcher.requests == 0


# --------------------------------------------- the routes, with --source fake

async def standings_of(client) -> dict:
    answer = await client.get("/api/races/standings")
    assert answer.status == 200, await answer.text()
    return await answer.json()


async def wait_for(client, ready, timeout=8.0):
    async with asyncio.timeout(timeout):
        while True:
            listing = await standings_of(client)
            if ready(listing):
                return listing
            await asyncio.sleep(0.05)


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(standings_module, "TICK_SECONDS", 0.05)
    monkeypatch.setattr(fake_module, "FAKE_STEP", 0.4)
    monkeypatch.setattr(app_module, "STANDINGS_PUSH_SECONDS", 0.1)


async def test_the_made_up_standings_change_and_the_finished_race_has_its_result(start, quick):
    client = await start(source="fake")
    assert await standings_of(client) == {"on": False, "rev": 0, "standings": []}
    assert (await client.post("/api/layers", json={"races": True})).status == 200
    listing = await wait_for(client, lambda one: len(one["standings"]) == 2)
    assert set(listing) == {"on", "rev", "standings"} and listing["on"] is True
    by_race = {record["race"]: record for record in listing["standings"]}
    assert set(by_race) == {"r:fake-races:now-gp", "r:fake-races:done-fe"}
    live, final = by_race["r:fake-races:now-gp"], by_race["r:fake-races:done-fe"]
    for record in (live, final):
        assert set(record) == STANDINGS_KEYS and all(set(row) == ROW_KEYS for row in record["rows"])
        assert (record["source_id"], record["credit"], record["credit_link"]) == (
            "fake-standings", "Test standings (made-up data)", None)
        assert (record["licence"], record["licence_link"], record["changes"]) == ("", None, "")
        assert record["session"] == "Race"
        # A name as long as a name may be, and a long team, try the table's narrow columns.
        assert any(len(row["driver"]) == 48 for row in record["rows"])
        assert any(len(row["team"] or "") == 48 for row in record["rows"])
    assert (live["kind"], len(live["rows"]), live["rows"][0]["gap"]) == ("live", 20, "Leader")
    assert (final["kind"], len(final["rows"]), final["laps"]) == ("final", 22, 36)
    assert [row["status"] for row in final["rows"][-2:]] == ["Retired", "Suspension failure"]
    assert final["rows"][-1]["gap"] == "Suspension failure"
    # It changes every few seconds (here sped up).
    changed = await wait_for(client, lambda one: any(
        record["race"] == live["race"] and record["rows"] != live["rows"] for record in one["standings"]))
    assert changed["rev"] > listing["rev"]
    # No status entry of their own: the "Test races" entry covers them.
    state = await (await client.get("/api/state")).json()
    assert [entry["id"] for entry in state["sources"] if entry["kind"] == "races"] == ["fake-races"]
    assert client.engine.races.fetcher.requests == 0
    await client.post("/api/layers", json={"races": False})
    assert await standings_of(client) == {"on": False, "rev": 0, "standings": []}
    assert not client.engine.races.standings.running


async def test_the_standings_message_comes_with_the_layer_and_goes_with_it(start, quick):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"races": True})
    first = await next_message(ws, "standings")
    assert set(first) == {"t", "rev", "standings"} and first["rev"] >= 1
    async with asyncio.timeout(8):
        while True:
            message = await next_message(ws, "standings")
            if len(message["standings"]) == 2:
                break
    later = await next_message(ws, "standings")             # the live table, a moment later
    assert later["rev"] > message["rev"]
    await client.post("/api/layers", json={"races": False})
    assert await next_message(ws, "standings") == {"t": "standings", "rev": 0, "standings": []}
    asked = len(client.engine.races.standings.asked)
    await asyncio.sleep(0.5)
    assert len(client.engine.races.standings.asked) == asked          # no more questions
    with pytest.raises(TimeoutError):
        await next_message(ws, "standings", timeout=0.6)
    await ws.close()


async def test_with_source_none_there_are_no_standings(start):
    client = await start(source="none")
    await client.post("/api/layers", json={"races": True})
    assert await standings_of(client) == {"on": True, "rev": 1, "standings": []}
    assert client.engine.races.standings.status(True) == []


async def test_the_live_engine_lists_the_jolpica_entry_and_asks_nobody(dist, home):
    engine = Engine(token=TOKEN, source="live", dist=dist)
    try:
        entries = [entry for entry in engine.races.status() if entry["id"] == "jolpica-f1"]
        assert [(entry["state"], entry["count"], entry["age"]) for entry in entries] == [("off", 0, None)]
        (entry,) = entries
        assert (entry["label"], entry["credit"], entry["link"], entry["kind"]) == (
            "F1 results (Jolpica F1 API)", "Jolpica F1 API", "https://github.com/jolpica/jolpica-f1", "races")
        assert "CC BY-NC-SA 4.0" in entry["credit_detail"]
        assert (entry["licence"], entry["licence_link"]) == ("CC BY-NC-SA 4.0", LICENCE_LINK)
        assert LICENCE_LINK == "https://creativecommons.org/licenses/by-nc-sa/4.0/"
        assert engine.races.standings.sources[0].requests == 0
    finally:
        await engine.races.stop()
        await engine.news.stop()
        await engine.cameras.stop()


async def test_the_route_needs_the_cookie_like_every_other(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/races/standings")).status == 401
