"""The races: the calendar reader, the series and session words, the states,
the typed list, the channels and the one address rule, the kept calendars
and the pacing (docs/ARCHITECTURE.md, "Races").

No network: the calendar service is played by a stand-in server on
127.0.0.1. Every calendar below is made up (made-up places, made-up dates) in
the exact shape of the real files; no real calendar is copied here. The
real calendar.json, circuits.json and youtube_channels.json of the
repository are checked as they are.
"""

import asyncio
import json
from datetime import datetime, timezone

import pytest
from aiohttp import web

from engine.cameras.base import SourceError
from engine.news.fetch import Fetcher
from engine.races import LIVE_IDS, RacesStore, make_races
from engine.races.base import (AUTO_SERIES, DAY, SERIES, TYPED_SERIES, Event, Session, on_now, plain,
                               race_record, session_words, state_of)
from engine.races.handlist import (CALENDAR_FILE, CIRCUITS_FILE, Circuit, TypedCalendar, read_calendar,
                                   read_circuits)
from engine.races.sportstimes import FOLDERS, SportsTimes, read_file
from engine.races.streams import (CHANNELS_FILE, Channel, address_of, address_ok, read_channels)

NOW = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc).timestamp()
HOUR, MINUTE = 3600.0, 60.0
LOCAL = ("127.0.0.1",)
RACE_KEYS = {"id", "series", "tag", "series_name", "kind", "name", "place", "country", "lat", "lon",
             "located", "first_day", "last_day", "start", "end", "sessions", "status", "state", "on_now",
             "stream", "timing", "credit", "credit_link", "source_id", "read_at", "checked"}


def at(text: str) -> float:
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc).timestamp()


def calendar(*rounds) -> bytes:
    return json.dumps({"races": list(rounds)}).encode()


def made_round(number=1, name="Testville", lat=10.5, lon=20.25, sessions=None, **more) -> dict:
    row = {"name": name, "location": "Testville Ring", "latitude": lat, "longitude": lon, "round": number,
           "slug": "testville-grand-prix", "localeKey": "testville-grand-prix",
           "sessions": sessions if sessions is not None else {
               "fp1": "2026-12-04T09:30:00Z", "qualifying": "2026-12-05T14:00:00Z",
               "gp": "2026-12-06T13:00:00Z"}}
    row.update(more)
    return row


class StandIn:
    """The calendar service: `files` maps a path to its bytes; it sends an
    ETag and answers 304 to a matching If-None-Match."""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.status: dict[str, int] = {}
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        if request.path in self.status:
            return web.Response(status=self.status[request.path])
        body = self.files.get(request.path)
        if body is None:
            return web.Response(status=404)
        etag = f'"{abs(hash(body)) % 10 ** 12}"'
        if request.headers.get("If-None-Match") == etag:
            return web.Response(status=304, headers={"ETag": etag})
        return web.Response(body=body, headers={"ETag": etag})

    def paths(self) -> list[str]:
        return [request.path for request in self.seen]


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}/sportstimes/f1/main/_db"
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


def automatic(home, service, folders=("f1",)) -> SportsTimes:
    source = SportsTimes(home / "races", base=service.base, folders=folders)
    source.hosts = LOCAL
    return source


# ------------------------------------------------------------- the series

def test_the_series_table():
    assert list(SERIES) == ["f1", "f2", "f3", "f1-academy", "fe", "indycar", "motogp", "gtwc-europe",
                            "gtwc-america", "igtc", "gt4-europe", "imsa", "wec", "nascar", "wrc"]
    assert [series.folder for series in AUTO_SERIES] == list(FOLDERS) == [
        "f1", "f2", "f3", "f1-academy", "fe", "indycar", "motogp"]
    assert "extremee" not in FOLDERS
    assert TYPED_SERIES == {"gtwc-europe", "gtwc-america", "igtc", "gt4-europe", "imsa", "wec", "nascar", "wrc"}
    assert {series.id: series.tag for series in SERIES.values()} == {
        "f1": "F1", "f2": "F2", "f3": "F3", "f1-academy": "F1A", "fe": "FE", "indycar": "INDY",
        "motogp": "MotoGP", "gtwc-europe": "GT3", "gtwc-america": "GT3", "igtc": "GT3", "gt4-europe": "GT4",
        "imsa": "IMSA", "wec": "WEC", "nascar": "NASCAR", "wrc": "WRC"}
    assert [series.id for series in SERIES.values() if series.kind == "rally"] == ["wrc"]


@pytest.mark.parametrize("series, key, words", [
    ("f1", "fp1", ("Practice 1", "practice", 60)),
    ("f1", "fp3", ("Practice 3", "practice", 60)),
    ("f2", "practice", ("Practice", "practice", 60)),
    ("motogp", "practice2", ("Practice 2", "practice", 60)),
    ("f1", "qualifying", ("Qualifying", "qualifying", 60)),
    ("motogp", "qualifying1", ("Qualifying 1", "qualifying", 15)),
    ("motogp", "q2", ("Qualifying 2", "qualifying", 15)),
    ("indycar", "qualifying2", ("Qualifying 2", "qualifying", 60)),
    ("f1", "sprintQualifying", ("Sprint qualifying", "qualifying", 45)),
    ("f1", "sprint", ("Sprint", "race", 45)),
    ("f2", "sprint", ("Sprint", "race", 50)),
    ("f3", "sprint", ("Sprint", "race", 45)),
    ("motogp", "sprint", ("Sprint", "race", 30)),
    ("f1", "gp", ("Race", "race", 120)),
    ("f2", "feature", ("Feature race", "race", 75)),
    ("f3", "feature", ("Feature race", "race", 60)),
    ("f1-academy", "race1", ("Race 1", "race", 40)),
    ("f1-academy", "race2", ("Race 2", "race", 40)),
    ("fe", "race", ("Race", "race", 90)),
    ("indycar", "race", ("Race", "race", 180)),
    ("motogp", "race", ("Race", "race", 45)),
    ("motogp", "warmup", ("Warm-up", "practice", 15)),
    ("fe", "shakedown", ("Shakedown", "practice", 60)),
    ("f1", "sprintShootout", ("Sprint shootout", "practice", 60)),
])
def test_the_session_words(series, key, words):
    assert session_words(series, key) == words


@pytest.mark.parametrize("key", ["", "1fp", "fp 1", "<b>", "x" * 40, None, 5, "fp-1"])
def test_a_name_that_cannot_be_a_session(key):
    assert session_words("f1", key) is None


def test_plain_text():
    assert plain("<b>Abu</b>‮Dhabi\x00 ") == "Abu Dhabi"
    assert plain("a" * 200) == "a" * 80
    assert plain("<script>") is None and plain("") is None and plain(5) is None
    assert plain("x < y") == "x y" and plain("x < y > z") == "x z"


# ------------------------------------------------------------- the reader

def test_a_calendar_file_in_the_real_shape():
    body = calendar(
        made_round(1),
        made_round(2, name="Testburg", lat="14.9578931", lon="-103.0848277", slug="testburg",
                   sessions={"fp1": "2026-12-11T03:45:00Z", "practice": "2026-12-11T08:00:00Z",
                             "qualifying1": "2026-12-12T03:50:00Z", "qualifying2": "2026-12-12T04:15:00Z",
                             "sprint": "2026-12-12T08:00:00Z", "warmup": "2026-12-13T03:40:00Z",
                             "race": "2026-12-13T08:00:00Z"}),
        made_round(3, name="Tbcton", tbc=True))
    events, left_out = read_file(body, "motogp", 2026, NOW)
    assert left_out == []
    first, second, third = events
    assert (first.own_id, first.series, first.name, first.place, first.country) == (
        "motogp-2026-1", "motogp", "Testville", "Testville Ring", None)
    assert (first.lat, first.lon, first.located, first.status) == (10.5, 20.25, "source", "confirmed")
    assert (first.first_day, first.last_day) == ("2026-12-04", "2026-12-06")
    assert (second.lat, second.lon) == (14.9578931, -103.0848277)          # text, as MotoGP writes them
    assert [session.name for session in second.sessions] == [
        "Practice 1", "Practice", "Qualifying 1", "Qualifying 2", "Sprint", "Warm-up", "Race"]
    assert [session.minutes for session in second.sessions] == [60, 60, 15, 15, 30, 15, 45]
    assert third.status == "tbc"
    assert all(event.credit == "Calendar: f1calendar.com data (MIT licence)" and event.read_at == NOW
               and event.credit_link == "https://github.com/sportstimes/f1" for event in events)


def test_an_f1_round_gets_its_grand_prix_name():
    (event,), _ = read_file(calendar(made_round(23, name="Testlandish")), "f1", 2026, NOW)
    assert event.name == "Testlandish Grand Prix" and event.own_id == "f1-2026-23"
    (event,), _ = read_file(calendar(made_round(23, name="Testlandish")), "f2", 2026, NOW)
    assert event.name == "Testlandish"
    (event,), _ = read_file(calendar(made_round(1, name="Testlandish", slug="testlandish")), "f1", 2026, NOW)
    assert event.name == "Testlandish"


def test_what_costs_a_session_or_a_round():
    body = calendar(
        made_round(1, sessions={"fp1": "2026-12-04 09:30", "qualifying": "2026-12-05T14:00:00Z",
                                "<b>": "2026-12-05T15:00:00Z", "gp": "2026-13-06T13:00:00Z"}),
        made_round(2, sessions={"fp1": "soon"}),
        made_round(3, lat=95.0),
        made_round(4, lon="east"),
        made_round(5, lat=True),
        made_round(6, name="<img src=x onerror=alert(1)>Markupton\u0007"),
        made_round(7, name="<i></i>"),
        made_round(8, sessions="none"),
        made_round(0),
        made_round(41),
        made_round(True),
        made_round(1, name="Twiceton"),
        "not a round",
    )
    events, left_out = read_file(body, "f2", 2026, NOW)
    # (4 December 2026: a round with no usable point is no longer left out: it is kept with no point.)
    assert [event.own_id for event in events] == ["f2-2026-1", "f2-2026-3", "f2-2026-4", "f2-2026-5", "f2-2026-6"]
    assert [session.name for session in events[0].sessions] == ["Qualifying"]   # only the readable one
    assert events[4].name == "Markupton"
    assert all((event.lat, event.lon, event.located) == (None, None, "source") for event in events[1:4])
    assert left_out == [
        "f2 2026 round 2 (no readable session)", "f2 2026 round 7 (no name)",
        "f2 2026 round 8 (no readable session)", "f2 2026 entry 9 (no round number)",
        "f2 2026 entry 10 (no round number)", "f2 2026 entry 11 (no round number)",
        "f2 2026 round 1 (appears twice)", "f2 2026 entry 13 (no round number)"]


def test_too_many_rounds_or_sessions_are_cut():
    sessions = {f"practice{number}": f"2026-12-04T{number:02d}:00:00Z" for number in range(1, 21)}
    rounds = [made_round(number, sessions=sessions if number == 1 else None) for number in range(1, 46)]
    events, left_out = read_file(calendar(*rounds), "f3", 2026, NOW)
    assert len(events) == 40 and len(events[0].sessions) == 15
    assert left_out == ["f3 2026: rounds after the 40th"]


def test_one_session_typed_far_away_does_not_stretch_the_round():
    body = calendar(
        # A wrong month on the first practice (made-up dates): left out, the rest stands.
        made_round(1, sessions={"fp1": "2026-01-04T09:30:00Z", "fp2": "2026-12-04T13:00:00Z",
                                "qualifying": "2026-12-05T14:00:00Z", "gp": "2026-12-06T13:00:00Z"}),
        # Two sessions months apart: nothing tells which is right, so the round is left out.
        made_round(2, name="Testburg", sessions={"fp1": "2026-01-04T09:30:00Z", "gp": "2026-12-06T13:00:00Z"}),
        # A wrong year on the race: left out, the practice and qualifying stand.
        made_round(3, name="Tbcton", sessions={"fp1": "2026-12-11T09:30:00Z", "qualifying": "2026-12-12T14:00:00Z",
                                               "gp": "2027-12-13T13:00:00Z"}),
        # A long round (practice 12 days before the race, as the Indianapolis 500's) is whole.
        made_round(4, name="Longton", sessions={
            "practice1": "2026-05-12T16:00:00Z", "practice2": "2026-05-13T16:00:00Z",
            "practice3": "2026-05-14T16:00:00Z", "practice4": "2026-05-15T16:00:00Z",
            "qualifying1": "2026-05-16T16:00:00Z", "qualifying2": "2026-05-17T16:00:00Z",
            "practice5": "2026-05-18T16:00:00Z", "practice6": "2026-05-22T16:00:00Z",
            "race": "2026-05-24T16:30:00Z"}))
    events, left_out = read_file(body, "indycar", 2026, NOW)
    first, third, long = events
    assert [session.name for session in first.sessions] == ["Practice 2", "Qualifying", "Race"]
    assert (first.first_day, first.last_day) == ("2026-12-04", "2026-12-06")
    assert [session.name for session in third.sessions] == ["Practice 1", "Qualifying"]
    assert (third.first_day, third.last_day) == ("2026-12-11", "2026-12-12")
    assert len(long.sessions) == 9 and (long.first_day, long.last_day) == ("2026-05-12", "2026-05-24")
    assert left_out == [
        "indycar 2026 round 1 Practice 1 on 2026-01-04 (too far from the other sessions)",
        "indycar 2026 round 2 (its sessions are too far apart)",
        "indycar 2026 round 3 Race on 2027-12-13 (too far from the other sessions)"]
    # On 1 March the first round is not on the map at all, let alone a race weekend.
    assert state_of(first, at("2026-03-01T12:00:00")) is None


@pytest.mark.parametrize("body", [b"<html>", b"[]", b'{"races": {}}', b"\xff\xfe", b'{"rounds": []}',
                                  b"[" * 50_000 + b"]" * 50_000])
def test_a_file_that_is_no_calendar(body):
    with pytest.raises(SourceError):
        read_file(body, "f1", 2026, NOW)


# ------------------------------------------------------------- the states

def gp() -> Event:
    return Event("f1-2026-23", "f1", "Testlandish Grand Prix", 10.0, 20.0, "2026-12-04", "2026-12-06", (
        Session("Practice 1", "practice", at("2026-12-04T09:30:00"), 60),
        Session("Qualifying", "qualifying", at("2026-12-05T14:00:00"), 60),
        Session("Race", "race", at("2026-12-06T13:00:00"), 120)))


def test_the_states_at_every_boundary():
    event = gp()
    start, end = at("2026-12-04T09:30:00"), at("2026-12-06T15:00:00")
    assert (event.start, event.end) == (start, end)
    cases = [
        (start - 30 * DAY - 1, None), (start - 30 * DAY, "upcoming"),
        (start - 72 * HOUR - 1, "upcoming"), (start - 72 * HOUR, "weekend"),
        (start - 1, "weekend"), (start, "now"), (start + 59 * MINUTE, "now"),
        (start + 60 * MINUTE, "weekend"),                          # the session's last minute is over
        (at("2026-12-06T13:00:00"), "now"), (end - 1, "now"),
        (end, "done"), (end + 48 * HOUR - 1, "done"), (end + 48 * HOUR, None),
    ]
    for moment, state in cases:
        assert state_of(event, moment) == state, (moment - start) / HOUR
    assert on_now(event, start + 10 * MINUTE).name == "Practice 1"
    assert on_now(event, start + 61 * MINUTE) is None


def test_overlapping_sessions_name_the_latest_started():
    event = Event("x", "f1", "Overlap", 0.0, 0.0, "2026-12-04", "2026-12-04", (
        Session("Practice 1", "practice", NOW - 50 * MINUTE, 60),
        Session("Qualifying", "qualifying", NOW - 5 * MINUTE, 60)))
    assert on_now(event, NOW).name == "Qualifying"


def test_a_cancelled_event_is_never_now_nor_done():
    event = Event(**{**gp().__dict__, "status": "cancelled"})
    start, end = event.start, event.end
    assert state_of(event, start - 10 * DAY) == "upcoming"
    assert state_of(event, start + 10) == "weekend"               # a session's time: still not "now"
    assert state_of(event, end) is None
    record = race_record("x", event, start + 10, Channel("c", "Chan", "Chan1", None, "races", None, ("f1",),
                                                          "https://example.org/", "2026-12-03"))
    assert record["on_now"] is None and record["stream"]["open"] is False


def test_a_typed_row_without_and_with_its_race_start():
    days = Event("t", "nascar", "Test 400", 35.0, -97.0, "2026-12-12", "2026-12-13")
    assert days.start == at("2026-12-12T00:00:00") - 12 * HOUR
    assert days.end == at("2026-12-14T00:00:00") + 12 * HOUR
    assert state_of(days, days.start - 72 * HOUR) == "weekend"
    assert state_of(days, at("2026-12-12T15:00:00")) == "weekend"   # no session: never "now"
    assert state_of(days, days.end) == "done"
    timed = Event("t", "imsa", "Test 24", 29.0, -81.0, "2026-12-11", "2026-12-13",
                  (Session("Race", "race", at("2026-12-12T18:40:00"), 24 * 60),))
    assert (timed.start, timed.end) == (at("2026-12-12T18:40:00"), at("2026-12-13T18:40:00"))
    assert state_of(timed, at("2026-12-13T18:39:00")) == "now"
    assert state_of(timed, at("2026-12-13T18:40:00")) == "done"


def test_the_race_record():
    channel = Channel("gt", "GT World", "GTWorld", None, "races", "USA", ("f1",), "https://example.org/",
                      "2026-12-03")
    event = gp()
    record = race_record("sportstimes", event, at("2026-12-06T13:30:00"), channel)
    assert set(record) == RACE_KEYS
    assert record["id"] == "r:sportstimes:f1-2026-23"
    assert record["timing"] == "none"                       # no standings source given
    assert race_record("sportstimes", event, at("2026-12-06T13:30:00"), channel, "result")["timing"] == "result"
    assert race_record("sportstimes", event, at("2026-12-06T13:30:00"), channel, "odd")["timing"] == "none"
    assert (record["tag"], record["series_name"], record["kind"]) == ("F1", "Formula 1", "circuit")
    assert (record["state"], record["on_now"]) == ("now", "Race")
    assert record["stream"] == {"channel": "GT World", "free": "races", "open": True, "blocked_in": "USA",
                                "site": "www.youtube.com"}
    assert "youtube.com/@" not in json.dumps(record)                     # never an address
    assert race_record("sportstimes", event, event.start - 10 * DAY, channel)["stream"]["open"] is False
    assert race_record("sportstimes", event, event.start - 10 * DAY, None)["stream"] is None
    no = Channel("n", "No", "NoNo", None, "no", None, ("f1",), "https://example.org/", "2026-12-03")
    assert race_record("sportstimes", event, event.start, no)["stream"] is None
    assert race_record("sportstimes", event, event.end + 3 * DAY, channel) is None


# ------------------------------------------------ the files of the repository

def test_the_real_files_of_the_repository_pass_every_check():
    circuits, circuit_problems = read_circuits(CIRCUITS_FILE)
    events, row_problems = read_calendar(CALENDAR_FILE, circuits)
    channels, channel_problems = read_channels(CHANNELS_FILE)
    assert circuit_problems == [] and row_problems == [] and channel_problems == []
    raw = json.loads(CALENDAR_FILE.read_text(encoding="utf-8"))
    assert len(events) == len(raw["events"])
    assert len(circuits) == len(json.loads(CIRCUITS_FILE.read_text(encoding="utf-8"))["circuits"])
    for event in events:
        assert event.series in TYPED_SERIES and event.credit_link.startswith("https://")
        assert event.kind == ("rally" if event.series == "wrc" else event.kind)
    # Only the official channels the notes confirmed, and the stream table of the contract.
    assert {series: (channel.name, channel.free, channel.blocked_in) for series, channel in channels.items()} == {
        "gtwc-europe": ("GT World", "races", None), "gtwc-america": ("GT World", "races", None),
        "igtc": ("GT World", "races", None), "gt4-europe": ("GT World", "races", None),
        "imsa": ("IMSA", "races", "USA"), "fe": ("Formula E", "practice", None)}
    assert address_of(channels["gtwc-europe"]) == "https://www.youtube.com/@GTWorld/live"
    assert address_of(channels["imsa"]) == "https://www.youtube.com/@IMSA/live"
    assert address_of(channels["fe"]) == "https://www.youtube.com/@FIAFormulaE/live"
    every = json.loads(CHANNELS_FILE.read_text(encoding="utf-8"))["channels"]
    assert {row["handle"] for row in every} == {"GTWorld", "IMSA", "FIAFormulaE", "OfficialBTCC",
                                                "VLNOFFICIAL", "24hnbr"}
    assert "BTCC" not in {row["handle"] for row in every}                 # a look-alike: not the series


CIRCUIT = {"id": "testring", "name": "Testring", "country": "Testland", "lat": 52.0, "lon": 9.0,
           "wikidata": "Q123", "kind": "track"}
ROW = {"id": "wec-2027-test", "series": "wec", "name": "Test 6 Hours", "circuit": "testring",
       "first_day": "2027-04-10", "last_day": "2027-04-11", "status": "confirmed",
       "race_start": None, "race_hours": None, "source": "https://series.example.org/calendar",
       "checked": "2026-12-03"}


def write(tmp_path, name, key, rows):
    path = tmp_path / name
    path.write_text(json.dumps({"version": 1, key: rows}), encoding="utf-8")
    return path


def test_bad_circuit_rows_are_each_left_out_alone(tmp_path, caplog):
    rows = [CIRCUIT,
            {**CIRCUIT, "id": "Bad Id"}, {**CIRCUIT, "id": "no-name", "name": "<b></b>"},
            {**CIRCUIT, "id": "far", "lat": 91.0}, {**CIRCUIT, "id": "text", "lon": "9.0"},
            {**CIRCUIT, "id": "wd", "wikidata": "P625"}, {**CIRCUIT, "id": "kind", "kind": "oval"},
            {**CIRCUIT, "id": "fix", "fix": [["wec", "Test"]]}, {**CIRCUIT, "id": "fix2", "fix": "fe"},
            {**CIRCUIT, "id": "ok-fix", "fix": [["fe", "Test City"]]},
            CIRCUIT, 7]
    circuits, problems = read_circuits(write(tmp_path, "circuits.json", "circuits", rows))
    assert list(circuits) == ["testring", "ok-fix"]
    assert len(problems) == 10
    assert "testring: appears twice" in problems
    assert str(tmp_path) not in caplog.text                        # the file's name, never the folder


def test_bad_calendar_rows_are_each_left_out_alone(tmp_path):
    circuits, _ = read_circuits(write(tmp_path, "circuits.json", "circuits", [CIRCUIT]))
    bad = [
        {**ROW, "id": "Bad"}, {**ROW, "id": "f1-row", "series": "f1"}, {**ROW, "id": "no-circuit", "circuit": "x"},
        {**ROW, "id": "days", "first_day": "2027-02-30"}, {**ROW, "id": "back", "last_day": "2027-04-09"},
        {**ROW, "id": "long", "last_day": "2027-04-27"}, {**ROW, "id": "status", "status": "tbc"},
        {**ROW, "id": "start", "race_start": "2027-04-20T12:00:00Z"},
        {**ROW, "id": "start2", "race_start": "2027-04-10 12:00"},
        {**ROW, "id": "hours", "race_start": "2027-04-10T12:00:00Z", "race_hours": 31},
        {**ROW, "id": "src", "source": "http://series.example.org/"},
        {**ROW, "id": "src2", "source": "https://192.168.1.5/calendar"},
        {**ROW, "id": "checked", "checked": "yesterday"},
        {**ROW, "id": "markup", "name": "<b>Test</b>"},
        {**ROW, "id": "twice"}, {**ROW, "id": "twice"},
        "row",
    ]
    good = [ROW, {**ROW, "id": "imsa-2027-test", "series": "imsa", "race_start": "2027-04-09T23:00:00Z",
                  "race_hours": 24, "status": "provisional"},
            {**ROW, "id": "nascar-2027-test", "series": "nascar", "race_start": "2027-04-11T18:00:00Z",
             "status": "cancelled"},
            {**ROW, "id": "wrc-2027-test", "series": "wrc", "last_day": "2027-04-13"}]
    events, problems = read_calendar(write(tmp_path, "calendar.json", "events", bad + good), circuits)
    assert [event.own_id for event in events] == [row["id"] for row in good]
    assert len(problems) == len(bad) - 1                    # "twice": one line for the two
    first, imsa, nascar, wrc = events
    assert first.credit == "Dates typed by Planeteer - MAATS from series.example.org, checked 3 Dec 2026"
    assert (first.place, first.country, first.located, first.checked, first.read_at) == (
        "Testring", "Testland", "circuit", "2026-12-03", None)
    assert imsa.sessions == (Session("Race", "race", at("2027-04-09T23:00:00"), 24 * 60),)
    assert imsa.status == "provisional"
    assert nascar.sessions[0].minutes == 120                        # a start without a length: 2 hours
    assert wrc.kind == "rally" and first.kind == "circuit"


def test_a_typed_calendar_that_cannot_be_read(tmp_path):
    source = TypedCalendar(tmp_path / "calendar.json", tmp_path / "circuits.json")
    source.opened(NOW)
    assert source.trouble() and source.events() == []
    write(tmp_path, "circuits.json", "circuits", [CIRCUIT])
    write(tmp_path, "calendar.json", "events", [ROW, {**ROW, "id": "x", "circuit": "nowhere"}])
    source.opened(NOW + 1)
    assert source.trouble() == "" and [event.own_id for event in source.events()] == ["wec-2027-test"]
    assert source.remark == "1 row of the typed calendar was left out (see the log)"


def test_bad_channel_rows_are_each_left_out_alone(tmp_path):
    good = {"id": "chan", "name": "Chan", "handle": "Chan_1", "channel_id": "UC" + "a" * 22, "free_live": "races",
            "blocked_in": None, "series": ["imsa"], "source": "https://series.example.org/watch",
            "checked": "2026-12-03"}
    rows = [good,
            {**good, "id": "slash", "handle": "a/b", "series": []},
            {**good, "id": "query", "handle": "ab?c", "series": []},
            {**good, "id": "at", "handle": "@ab@c", "series": []},
            {**good, "id": "short", "handle": "ab", "series": []},
            {**good, "id": "uc", "handle": None, "channel_id": "UCshort", "series": []},
            {**good, "id": "none", "handle": None, "channel_id": None, "series": []},
            {**good, "id": "free", "free_live": "maybe", "series": []},
            {**good, "id": "series", "series": ["supercars"]},
            {**good, "id": "src", "source": "javascript:alert(1)", "series": []},
            {**good, "id": "second", "series": ["imsa"]},                 # imsa already has its channel
            {**good, "id": "byid", "handle": None, "series": ["wec"]}]
    channels, problems = read_channels(write(tmp_path, "channels.json", "channels", rows))
    assert {series: channel.id for series, channel in channels.items()} == {"imsa": "chan", "wec": "byid"}
    assert len(problems) == 10
    assert address_of(channels["wec"]) == "https://www.youtube.com/channel/UC" + "a" * 22 + "/live"
    with pytest.raises(ValueError):
        read_channels(tmp_path / "missing.json")


@pytest.mark.parametrize("address, ok", [
    ("https://www.youtube.com/@GTWorld/live", True),
    ("https://www.youtube.com/channel/UC-yHapH6mW1ceZ_5PDUf1_g/live", True),
    ("https://www.youtube.com/@GT/World/live", False),
    ("https://www.youtube.com/@GT?x=1/live", False),
    ("https://www.youtube.com/@@GTWorld/live", False),
    ("https://www.youtube.com/@GTWorld/live?x=1", False),
    ("https://www.youtube.com/@GTWorld", False),
    ("http://www.youtube.com/@GTWorld/live", False),
    ("https://youtube.com/@GTWorld/live", False),
    ("https://www.youtube.com.evil.example/@GTWorld/live", False),
    ("https://www.youtube.com/watch?v=abc", False),
    ("https://www.youtube.com/channel/UCshort/live", False),
    (None, False),
])
def test_the_one_address_rule(address, ok):
    assert address_ok(address) is ok


def test_an_address_is_built_only_from_a_good_handle_or_id():
    assert address_of(Channel("c", "C", "a/b", None, "races", None, (), "https://x.org/", "2026-12-03")) is None
    assert address_of(Channel("c", "C", "x@y", "UC" + "b" * 22, "races", None, (), "https://x.org/",
                              "2026-12-03")) == "https://www.youtube.com/channel/UC" + "b" * 22 + "/live"


# --------------------------------------------- the automatic calendars: fetching

async def test_one_round_reads_this_year_and_next_and_keeps_them(home, service, fetcher):
    service.files["/sportstimes/f1/main/_db/f1/2026.json"] = calendar(made_round(1), made_round(2, lat="x"))
    source = automatic(home, service)
    source.opened(NOW)
    assert source.due_at() == NOW
    await source.fetch(fetcher, NOW)
    source.succeeded(NOW)
    assert service.paths() == ["/sportstimes/f1/main/_db/f1/2026.json", "/sportstimes/f1/main/_db/f1/2027.json"]
    assert [event.own_id for event in source.events()] == ["f1-2026-1", "f1-2026-2"]
    assert source.events()[1].lat is None and source.remark == ""        # no point: kept, in the list only
    # Kept beside, swapped in: no ".tmp" is left behind.
    kept = sorted(path.name for path in (home / "races").rglob("*"))
    assert kept == ["calendars", "f1-2026.json", "fetched.json"]
    notes = json.loads((home / "races" / "fetched.json").read_text(encoding="utf-8"))
    assert notes["version"] == 1 and set(notes["files"]) == {"f1-2026", "f1-2027"}
    assert notes["files"]["f1-2027"] == {"etag": None, "at": NOW, "missing": True}   # a 404 is normal
    assert notes["files"]["f1-2026"]["missing"] is False and notes["files"]["f1-2026"]["etag"]
    assert source.trouble() == "" and source.due_at() == NOW + DAY


async def test_once_a_day_and_only_if_changed(home, service, fetcher):
    path = "/sportstimes/f1/main/_db/f1/2026.json"
    service.files[path] = calendar(made_round(1))
    source = automatic(home, service)
    source.opened(NOW)
    await source.fetch(fetcher, NOW)
    source.succeeded(NOW)
    asked = len(service.seen)
    await source.fetch(fetcher, NOW + 3600)                    # not due: nobody is asked
    assert len(service.seen) == asked
    await source.fetch(fetcher, NOW + DAY)
    source.succeeded(NOW + DAY)
    this_year = [request for request in service.seen if request.path == path]
    assert this_year[-1].headers.get("If-None-Match")             # 304: the file held stands
    assert [event.read_at for event in source.events()] == [NOW + DAY]
    assert source.events()[0].own_id == "f1-2026-1"


async def test_a_start_with_fresh_kept_files_asks_nobody(home, service, fetcher):
    service.files["/sportstimes/f1/main/_db/f1/2026.json"] = calendar(made_round(1))
    first = automatic(home, service)
    first.opened(NOW)
    await first.fetch(fetcher, NOW)
    first.succeeded(NOW)
    asked = len(service.seen)
    again = automatic(home, service)                             # the next start of the engine
    store = RacesStore([again], fetcher=fetcher, clock=Clock(NOW + 3600))
    await store.start()
    await asyncio.sleep(0.2)
    assert len(service.seen) == asked and again.requests == 0
    assert [race["id"] for race in store.races()] == ["r:sportstimes:f1-2026-1"]
    (entry,) = store.status()
    assert (entry["state"], entry["age"], entry["count"]) == ("live", 3600, 1)
    await store.stop()


async def test_a_broken_kept_file_is_ignored_and_asked_again(home, service, fetcher):
    service.files["/sportstimes/f1/main/_db/f1/2026.json"] = calendar(made_round(1))
    first = automatic(home, service)
    first.opened(NOW)
    await first.fetch(fetcher, NOW)
    (home / "races" / "calendars" / "f1-2026.json").write_bytes(b"{broken")
    again = automatic(home, service)
    again.opened(NOW + 60)
    assert again.events() == [] and again.due_at() == NOW + 60     # asked again at once
    (home / "races" / "fetched.json").write_bytes(b"\x00\x01 not json")
    third = automatic(home, service)
    third.opened(NOW + 60)
    assert third.files == {} and third.due_at() == NOW + 60
    await third.fetch(fetcher, NOW + 60)
    assert [event.own_id for event in third.events()] == ["f1-2026-1"]


async def test_back_off_doubles_and_the_round_stops_at_a_429(home, service, fetcher):
    for folder in ("f1", "f2", "f3"):
        service.files[f"/sportstimes/f1/main/_db/{folder}/2026.json"] = calendar(made_round(1))
    service.status["/sportstimes/f1/main/_db/f2/2026.json"] = 429
    source = automatic(home, service, folders=("f1", "f2", "f3"))
    store = RacesStore([source], fetcher=fetcher, clock=Clock(NOW))
    source.opened(NOW)
    store._task = object()                                       # "running", without the loop
    await store._poll(source)
    # f1 2026, then f2 2026 answered 429: the round ended there.
    assert service.paths() == ["/sportstimes/f1/main/_db/f1/2026.json", "/sportstimes/f1/main/_db/f2/2026.json"]
    assert source.failures == 1 and source.next_at >= NOW + 15 * 60
    (entry,) = store.status()
    assert entry["state"] == "stale"
    assert entry["detail"].startswith("Using the calendars read on 3 Dec 2026; f1calendar.com: "
                                      "the service asked us to slow down; trying again in")
    # A failure of another kind costs that file only; the source backs off twice as long.
    del service.status["/sportstimes/f1/main/_db/f2/2026.json"]
    service.status["/sportstimes/f1/main/_db/f3/2026.json"] = 500
    store._clock = Clock(source.next_at)
    first_pause = source.next_at - NOW
    await store._poll(source)
    asked = service.paths()[2:]
    assert "/sportstimes/f1/main/_db/f3/2026.json" in asked and "/sportstimes/f1/main/_db/f3/2027.json" in asked
    assert "/sportstimes/f1/main/_db/f1/2026.json" not in asked              # not due again
    assert source.failures == 2
    assert source.next_at - store._clock() == pytest.approx(max(2 * 15 * 60, first_pause), abs=1)
    assert "HTTP 500" in store.status()[0]["detail"]
    store._task = None


async def test_nothing_in_hand_and_no_answer_is_an_error(home, fetcher):
    source = SportsTimes(home / "races", base="http://127.0.0.1:9/sportstimes/f1/main/_db", folders=("f1",))
    source.hosts = LOCAL
    store = RacesStore([source], fetcher=fetcher, clock=Clock(NOW))
    source.opened(NOW)
    store._task = object()
    assert store.status()[0]["state"] == "connecting"
    await store._poll(source)
    (entry,) = store.status()
    assert entry["state"] == "error" and not entry["detail"].startswith("Using")
    assert "could not reach the service" in entry["detail"]
    store._task = None


async def test_only_the_declared_host_is_ever_asked(home, service, fetcher):
    service.files["/sportstimes/f1/main/_db/f1/2026.json"] = calendar(made_round(1))
    source = SportsTimes(home / "races", base=service.base, folders=("f1",))     # hosts as shipped
    assert source.hosts == ("raw.githubusercontent.com",)
    source.opened(NOW)
    with pytest.raises(SourceError, match="is not one of this source's hosts"):
        await source.fetch(fetcher, NOW)
    assert service.seen == []


async def test_off_and_on_brings_nothing_forward(home, service, fetcher):
    service.status["/sportstimes/f1/main/_db/f1/2026.json"] = 503
    source = automatic(home, service)
    clock = Clock(NOW)
    store = RacesStore([source], fetcher=fetcher, clock=clock)
    await store.start()
    for _ in range(50):
        if source.failures:
            break
        await asyncio.sleep(0.02)
    await store.stop()
    asked = len(service.seen)
    assert source.failures == 1
    clock.now = NOW + 60
    await store.start()
    await asyncio.sleep(0.2)
    assert len(service.seen) == asked
    entry = store.status()[0]
    assert entry["state"] == "error" and "trying again in" in entry["detail"]
    await store.stop()


async def test_a_file_read_before_and_now_not_found_is_kept_and_stale(home, service, fetcher):
    path = "/sportstimes/f1/main/_db/f1/2026.json"
    service.files[path] = calendar(made_round(1))
    source = automatic(home, service)
    store = RacesStore([source], fetcher=fetcher, clock=Clock(NOW))
    source.opened(NOW)
    store._task = object()                                       # "running", without the loop
    await store._poll(source)
    assert [event.own_id for event in source.events()] == ["f1-2026-1"]
    # The next day the service answers 404 for this year's file (read fine before).
    del service.files[path]
    store._clock = Clock(NOW + DAY)
    await store._poll(source)
    assert [event.own_id for event in source.events()] == ["f1-2026-1"]       # still in use
    assert (home / "races" / "calendars" / "f1-2026.json").exists()          # and still kept
    (entry,) = store.status()
    assert entry["state"] == "stale" and entry["count"] == 1
    assert entry["detail"].startswith("Using the calendars read on 3 Dec 2026; f1calendar.com: "
                                      "the f1-2026 calendar is no longer found (HTTP 404); trying again in")
    assert source.failures == 1 and source.next_at >= NOW + DAY + 15 * 60     # the usual back-off
    notes = json.loads((home / "races" / "fetched.json").read_text(encoding="utf-8"))
    assert notes["files"]["f1-2026"]["missing"] is False and notes["files"]["f1-2026"]["at"] == NOW
    # Next year's file, never read, answered 404 as well: that one is normal and quiet.
    assert notes["files"]["f1-2027"]["missing"] is True
    # It comes back: read again, and the trouble is gone.
    service.files[path] = calendar(made_round(1), made_round(2, name="Testburg"))
    store._clock = Clock(source.next_at)
    await store._poll(source)
    assert [event.own_id for event in source.events()] == ["f1-2026-1", "f1-2026-2"]
    assert store.status()[0]["state"] == "live" and source.trouble() == ""
    store._task = None


async def test_a_file_never_read_and_not_found_is_quiet(home, service, fetcher):
    source = automatic(home, service)
    source.opened(NOW)
    await source.fetch(fetcher, NOW)                             # 404 for 2026 and 2027
    assert source.events() == [] and source.trouble() == ""
    assert not (home / "races" / "calendars" / "f1-2026.json").exists()


async def test_a_deeply_nested_kept_file_does_not_stop_the_switch(home, service, fetcher):
    service.files["/sportstimes/f1/main/_db/f1/2026.json"] = calendar(made_round(1))
    first = automatic(home, service)
    first.opened(NOW)
    await first.fetch(fetcher, NOW)
    nested = b"[" * 50_000 + b"]" * 50_000
    (home / "races" / "calendars" / "f1-2026.json").write_bytes(nested)
    again = automatic(home, service)
    store = RacesStore([again], fetcher=fetcher, clock=Clock(NOW + 60))
    await store.start()                                          # does not raise
    assert again.events() == [] and again.due_at() == NOW + 60   # asked again at once
    await store.stop()
    # The note of what was fetched, damaged the same way, is ignored too.
    (home / "races" / "fetched.json").write_bytes(nested)
    third = automatic(home, service)
    third.opened(NOW + 60)
    assert third.files == {}
    with pytest.raises(SourceError, match="not JSON"):
        read_file(nested, "f1", 2026, NOW)


async def test_a_position_correction_of_circuits_json(home, service, fetcher, tmp_path):
    service.files["/sportstimes/f1/main/_db/fe/2026.json"] = calendar(
        made_round(1, name="Test City", lat=51.5, lon=-0.12), made_round(2, name="Elsewhere"))
    write(tmp_path, "circuits.json", "circuits", [{**CIRCUIT, "id": "test-docks", "name": "Test Docks",
                                                  "lat": 51.508, "lon": 0.03, "fix": [["fe", "test city"]]}])
    write(tmp_path, "calendar.json", "events", [])
    typed = TypedCalendar(tmp_path / "calendar.json", tmp_path / "circuits.json")
    source = SportsTimes(home / "races", base=service.base, folders=("fe",), fixes=typed.fixes)
    source.hosts = LOCAL
    store = RacesStore([source, typed], fetcher=fetcher, clock=Clock(NOW))
    await store.start()
    for _ in range(100):
        if source.events():
            break
        await asyncio.sleep(0.02)
    fixed, other = source.events()
    assert (fixed.lat, fixed.lon, fixed.place, fixed.country, fixed.located) == (
        51.508, 0.03, "Test Docks", "Testland", "circuit")
    assert (other.located, other.lat) == ("source", 10.5)
    await store.stop()


def made_circuits(*rows):
    return tuple(Circuit(row["id"], row["name"], row.get("country", "Testland"), row["lat"], row["lon"], None,
                         row.get("kind", "track")) for row in rows)


def test_a_round_at_zero_zero_has_no_point_and_is_placed_by_its_circuit_name():
    circuits = made_circuits(
        {"id": "testbeach", "name": "Testbeach Street Circuit", "lat": 33.76, "lon": -118.19},
        {"id": "testopolis", "name": "Testopolis Motor Speedway", "lat": 39.79, "lon": -86.23},
        {"id": "ring", "name": "Autodromo Jose Carlos Testa (Testlagos)", "lat": -23.7, "lon": -46.7,
         "country": "Exampleland"},
        {"id": "twin-a", "name": "Twinton Raceway", "lat": 1.0, "lon": 1.0},
        {"id": "twin-b", "name": "Twinton International Circuit", "lat": 2.0, "lon": 2.0},
        {"id": "toyo", "name": "Testoyo", "lat": 35.0, "lon": 137.0, "kind": "rally-town"},
    )
    body = calendar(
        made_round(1, name="Acme Grand Prix of Testbeach", lat=0, lon=0),       # the circuit's name: placed
        made_round(2, name="110th Running of the Testopolis 500", lat=0.0, lon=0.0, location=None),
        made_round(3, name="Exampleland", lat="0", lon="0", location="Testlagos"),   # by its location
        made_round(4, name="Grand Prix of Twinton", lat=0, lon=0),              # two circuits: none chosen
        made_round(5, name="Testoyo Grand Prix", lat=0, lon=0),                 # a rally town's name: never
        made_round(6, name="Nowhere Mile 250", lat=0, lon=0),                   # no circuit: no point
        made_round(7, name="Testbeach", lat=10.5, lon=20.25),                   # its own point is kept
        made_round(8, name="Testbeach Again", lat=None, lon=None),              # missing: like 0, 0
        made_round(9, name="Northpole", lat=0.0, lon=20.0),                      # one zero is a real point
    )
    events, left_out = read_file(body, "indycar", 2026, NOW, {}, circuits)
    assert left_out == []
    where = {event.own_id: (event.lat, event.lon, event.located, event.place, event.country) for event in events}
    assert where == {
        "indycar-2026-1": (33.76, -118.19, "circuit", "Testbeach Street Circuit", "Testland"),
        "indycar-2026-2": (39.79, -86.23, "circuit", "Testopolis Motor Speedway", "Testland"),
        "indycar-2026-3": (-23.7, -46.7, "circuit", "Autodromo Jose Carlos Testa (Testlagos)", "Exampleland"),
        "indycar-2026-4": (None, None, "source", "Testville Ring", None),
        "indycar-2026-5": (None, None, "source", "Testville Ring", None),
        "indycar-2026-6": (None, None, "source", "Testville Ring", None),
        "indycar-2026-7": (10.5, 20.25, "source", "Testville Ring", None),
        "indycar-2026-8": (33.76, -118.19, "circuit", "Testbeach Street Circuit", "Testland"),
        "indycar-2026-9": (0.0, 20.0, "source", "Testville Ring", None),
    }
    # Never a point off West Africa.
    assert all(not (event.lat == 0 and event.lon == 0) for event in events)
    # The RACE of a round with no point: null position, still sent.
    record = race_record("sportstimes", events[5], at("2026-12-05T10:00:00"), None)
    assert (record["lat"], record["lon"], record["located"], record["name"]) == (
        None, None, "source", "Nowhere Mile 250")


def test_a_fix_row_still_comes_before_the_name_match():
    circuits = made_circuits({"id": "testbeach", "name": "Testbeach Street Circuit", "lat": 33.76, "lon": -118.19})
    fixed = made_circuits({"id": "elsewhere", "name": "Elsewhere Park", "lat": 5.0, "lon": 6.0})[0]
    events, _ = read_file(calendar(made_round(1, name="Grand Prix of Testbeach", lat=0, lon=0)), "indycar", 2026,
                          NOW, {("indycar", "grand prix of testbeach"): fixed}, circuits)
    assert (events[0].lat, events[0].lon, events[0].place) == (5.0, 6.0, "Elsewhere Park")


def test_no_circuit_line_is_logged_before_the_circuits_are_known(caplog):
    # At start the kept files are read before circuits.json: no false "no circuit" line then.
    import logging
    body = calendar(made_round(1, name="Grand Prix of Testbeach", lat=0, lon=0))
    with caplog.at_level(logging.INFO, logger="engine.races.sportstimes"):
        events, _ = read_file(body, "indycar", 2026, NOW, {}, ())
    assert events[0].lat is None and "without a place" not in caplog.text
    # Read again once they are known (refix): placed, and still no line.
    circuits = made_circuits({"id": "testbeach", "name": "Testbeach Street Circuit", "lat": 33.76, "lon": -118.19})
    with caplog.at_level(logging.INFO, logger="engine.races.sportstimes"):
        events, _ = read_file(body, "indycar", 2026, NOW, {}, circuits)
    assert events[0].lat == 33.76 and "without a place" not in caplog.text
    # Known, and none of that name: said once.
    with caplog.at_level(logging.INFO, logger="engine.races.sportstimes"):
        read_file(calendar(made_round(2, name="Nowhere Mile 250", lat=0, lon=0)), "indycar", 2026, NOW, {}, circuits)
    assert caplog.text.count("without a place") == 1
    assert "race calendar f1calendar indycar 2026: 1 round without a place is listed but not on the map" in caplog.text


def test_rounds_without_a_place_are_one_log_line_per_calendar_file(caplog):
    # The owner's log of 4 December 2026 had one line per round (18 of them): now one per file.
    import logging
    circuits = made_circuits({"id": "testbeach", "name": "Testbeach Street Circuit", "lat": 33.76, "lon": -118.19})
    nowhere = [made_round(number, name=f"Nowhere Mile {number}", lat=0, lon=0, location=None) for number in range(1, 15)]
    placed = made_round(15, name="Grand Prix of Testbeach", lat=0, lon=0)
    own_point = made_round(16, name="Somewhere 200", lat=10.5, lon=20.25)
    with caplog.at_level(logging.INFO, logger="engine.races.sportstimes"):
        events, _ = read_file(calendar(*nowhere, placed, own_point), "indycar", 2026, NOW, {}, circuits)
    assert len(events) == 16
    assert sum(event.lat is None for event in events) == 14
    lines = [record.getMessage() for record in caplog.records if record.name == "engine.races.sportstimes"]
    assert lines == ["race calendar f1calendar indycar 2026: 14 rounds without a place are listed but not on the map"]
    # A file whose rounds all have a place says nothing.
    caplog.clear()
    with caplog.at_level(logging.INFO, logger="engine.races.sportstimes"):
        read_file(calendar(placed, own_point), "f2", 2026, NOW, {}, circuits)
    assert [record for record in caplog.records if record.name == "engine.races.sportstimes"] == []


def test_the_real_circuits_place_the_real_zero_point_rounds_named_after_them():
    # The names as the 2026 IndyCar file writes them (seen 4 December 2026), against circuits.json itself.
    circuits = tuple(read_circuits()[0].values())
    rounds = [made_round(number, name=name, lat=0, lon=0, location=None) for number, name in enumerate((
        "Acura Grand Prix of Long Beach", "110th Running of the Indianapolis 500", "Chevrolet Detroit Grand Prix",
        "XPEL Grand Prix at Road America", "Snap-on Milwaukee Mile 250", "Firestone Grand Prix of St. Petersburg"),
        start=1)]
    events, _ = read_file(calendar(*rounds), "indycar", 2026, NOW, {}, circuits)
    assert [event.place if event.lat is not None else None for event in events] == [
        "Long Beach Street Circuit", "Indianapolis Motor Speedway", "Detroit street circuit", "Road America",
        None, None]
    # F2's Miami and Montreal rounds (their location only): no circuit of that name, so no point.
    f2, _ = read_file(calendar(made_round(2, name="USA", lat=0, lon=0, location="Miami"),
                               made_round(3, name="Canada", lat=0, lon=0, location="Montréal")), "f2", 2026, NOW,
                      {}, circuits)
    assert [(event.lat, event.lon) for event in f2] == [(None, None), (None, None)]


# ------------------------------------------------------------- the store

async def test_the_live_store_is_made_and_contacts_nobody(home):
    from engine.news import make_news
    news = make_news("live")
    races = make_races("live", news)
    assert [source.id for source in races.sources] + ["youtube-races", "race-tracks"] + [
        source.id for source in races.standings.sources] == list(LIVE_IDS)
    assert races.fetcher is news.fetcher and not races.running
    entries = races.status()
    assert [(entry["id"], entry["state"], entry["count"], entry["age"], entry["kind"]) for entry in entries] == [
        ("sportstimes", "off", 0, None, "races"), ("races-typed", "off", 0, None, "races"),
        ("youtube-races", "off", 0, None, "races"), ("race-tracks", "off", 0, None, "races"),
        ("jolpica-f1", "off", 0, None, "races")]
    # The track outlines go to the data folder, never the repository; nothing of them is read yet.
    assert races.tracks.folder == home / "races" / "tracks" and races.tracks.f1 is None
    assert not (home / "races").exists()
    assert entries[0]["credit_detail"] == (
        "Race calendars: f1calendar.com data (github.com/sportstimes/f1), MIT licence, Copyright (c) 2021 "
        "Andrew Yates, Si Jobling, Andy Higgs. Published schedules, read once a day.")
    assert (entries[0]["label"], entries[0]["credit"], entries[0]["link"]) == (
        "Race calendars (f1calendar.com)", "f1calendar.com", "https://github.com/sportstimes/f1")
    assert (entries[1]["label"], entries[1]["credit"], entries[1]["link"]) == (
        "Race calendar typed by Planeteer - MAATS", "Series calendars", "")
    assert (entries[2]["label"], entries[2]["credit"], entries[2]["link"]) == (
        "YouTube channels of the series", "YouTube", "https://www.youtube.com/t/terms")
    assert news.fetcher.requests == 0 and not (home / "races").exists()
    assert races.listing() == {"on": False, "rev": 0, "races": [], "next": None}


async def test_the_store_looks_at_the_clock_and_counts_changes(fetcher):
    clock = Clock(NOW)

    class Held:
        id, label, kind, credit, link, credit_detail = "held", "Held", "races", "", "", ""
        has_age, requests, failures, problem, detail, remark, answered = False, 0, 0, "", "", "", NOW

        def opened(self, now): pass
        def due_at(self): return float("inf")
        def events(self): return [gp()]
        def holds(self): return True
        def trouble(self): return ""
        def in_hand(self): return True
        def credit_words(self): return ""

    store = RacesStore([Held()], fetcher=fetcher, clock=clock)
    told = []
    store.on_change = lambda: told.append(store.rev)
    clock.now = gp().start - 40 * DAY
    await store.start()
    assert store.listing() == {"on": True, "rev": 1, "races": [], "next": {
        "id": "r:held:f1-2026-23", "name": "Testlandish Grand Prix", "tag": "F1", "start": gp().start,
        "first_day": None}}                                     # with session times: the window names `start`'s day
    clock.now = gp().start - 10 * DAY
    store._look()
    assert told == [2] and store.listing()["races"][0]["state"] == "upcoming"
    assert store.listing()["next"] is None
    store._look()
    assert told == [2]                                         # nothing changed: nothing told
    clock.now = gp().start
    store._look()
    assert told == [2, 3] and store.message()["races"][0]["on_now"] == "Practice 1"
    await store.stop()
    assert store.message() == {"t": "races", "rev": 0, "races": [], "next": None}
    await store.start()
    assert store.rev == 4                                       # every switching-on counts
    await store.stop()


async def test_next_gives_the_first_day_only_for_an_event_without_times(fetcher):
    # A typed rally without session times (made up): its `start` is 12 hours before its first day.
    rally = Event("wrc-2027-test", "wrc", "Test Rally", 10.0, 20.0, "2027-01-21", "2027-01-24", kind="rally")

    class Held:
        id, label, kind, credit, link, credit_detail = "held", "Held", "races", "", "", ""
        has_age, requests, failures, problem, detail, remark, answered = False, 0, 0, "", "", "", NOW

        def opened(self, now): pass
        def due_at(self): return float("inf")
        def events(self): return [rally]
        def holds(self): return True
        def trouble(self): return ""
        def in_hand(self): return True
        def credit_words(self): return ""

    store = RacesStore([Held()], fetcher=fetcher, clock=Clock(NOW))
    await store.start()
    assert store.listing()["next"] == {"id": "r:held:wrc-2027-test", "name": "Test Rally", "tag": "WRC",
                                       "start": at("2027-01-20T12:00:00"), "first_day": "2027-01-21"}
    await store.stop()
