"""The made-up races of --source fake. Nobody is contacted.

The list is exactly the table in docs/ARCHITECTURE.md ("Races", "--source
fake"): made-up events at made-up circuits (on land), every time counted
from the moment the engine started, so that the states hold for at least 60
minutes of a test run. The series are real ids, so the tags and the stream
rules are the real ones (the real youtube_channels.json). The open route
opens nothing with these: the address it would open is only noted
(`opened`), for the tests. The made-up F1 race on now has a made-up live
table that changes every 5 seconds, and the made-up E-Prix that finished a
day ago a made-up final result (FakeStandings).
"""

import math
import time

from .base import DAY, Event, RaceSource, Session, utc_day
from .standings import Standings, StandingsSource
from .store import RacesStore
from .streams import read_channels
from .tracks import answer

CREDIT = "Test races (made-up data)"
HOUR, MINUTE = 3600.0, 60.0


def made_up(started: float) -> list[Event]:
    """The made-up events, their times counted from `started`."""
    s = started

    def event(own_id, series, name, place, lat, lon, sessions=(), first=None, last=None, **more) -> Event:
        sessions = tuple(sorted(sessions, key=lambda one: one.start))
        first = first if first is not None else utc_day(sessions[0].start)
        last = last if last is not None else utc_day(sessions[-1].start)
        return Event(own_id=own_id, series=series, name=name, lat=lat, lon=lon, first_day=first,
                     last_day=last, sessions=sessions, place=place, country="Testland",
                     located="circuit", credit=CREDIT, credit_link=None, **more)

    return [
        event("now-gp", "f1", "Test Grand Prix One", "Testring Nord", 52.0, 9.0, (
            Session("Practice 1", "practice", s - 50 * HOUR, 60),
            Session("Practice 2", "practice", s - 46 * HOUR, 60),
            Session("Practice 3", "practice", s - 26 * HOUR, 60),
            Session("Qualifying", "qualifying", s - 22 * HOUR, 60),
            Session("Race", "race", s - 20 * MINUTE, 120))),
        event("now-f2", "f2", "Test Feature Race One", "Testring Nord", 52.0, 9.0, (
            Session("Practice", "practice", s - 49 * HOUR, 60),
            Session("Qualifying", "qualifying", s - 45 * HOUR, 60),
            Session("Sprint", "race", s - 24 * HOUR, 50),
            Session("Feature race", "race", s + 2 * HOUR, 75))),
        event("weekend-gt", "gtwc-europe", "Test GT Weekend", "Prova Circuit", 44.0, 11.0, (
            Session("Practice", "practice", s + 5 * HOUR, 60),
            Session("Qualifying", "qualifying", s + 9 * HOUR, 60),
            Session("Race", "race", s + 29 * HOUR, 180))),
        event("weekend-imsa", "imsa", "Test 24 Hours", "Sunshine Speedway", 29.0, -81.0, (
            Session("Race", "race", s + 30 * HOUR, 24 * 60),),
            first=utc_day(s + 30 * HOUR - 2 * DAY), last=utc_day(s + 54 * HOUR)),
        event("upcoming-nascar", "nascar", "Test 400", "Oval of Nowhere", 35.0, -97.0,
              first=utc_day(s + 10 * DAY), last=utc_day(s + 10 * DAY)),
        event("upcoming-wrc", "wrc", "Rally of Testland", "Testville", 62.0, 25.7,
              first=utc_day(s + 14 * DAY), last=utc_day(s + 16 * DAY), kind="rally"),
        event("done-fe", "fe", "Test E-Prix", "Harbour Street Circuit", -33.9, 151.2, (
            Session("Practice 1", "practice", s - 3 * DAY, 60),
            Session("Practice 2", "practice", s - 3 * DAY + 4 * HOUR, 60),
            Session("Qualifying", "qualifying", s - 2 * DAY, 60),
            Session("Race", "race", s - DAY - 90 * MINUTE, 90))),
        event("upcoming-cancel", "wec", "Test 6 Hours", "Lakeside Park", 46.5, 7.5,
              first=utc_day(s + 20 * DAY), last=utc_day(s + 20 * DAY), status="cancelled"),
        event("dateline", "motogp", "Test Island GP", "Dateline Ring", -17.7, 179.9, (
            Session("Practice 1", "practice", s + 6 * DAY, 60),
            Session("Qualifying 1", "qualifying", s + 6 * DAY + 4 * HOUR, 15),
            Session("Race", "race", s + 7 * DAY, 45)), status="provisional"),
        # Not on the map (45 days away): the map note's "Next".
        event("season-opener", "f1", "Test Season Opener", "Testring Nord", 52.0, 9.0, (
            Session("Race", "race", s + 45 * DAY, 120),)),
    ]


def _loop(lat: float, lon: float, east_km: float, north_km: float, wiggle: float = 0.18,
          points: int = 96) -> list[list[float]]:
    """A made-up closed track round (lat, lon): a squashed ring with a few
    bends, about 2 * pi * (east_km + north_km) / 2 long. Its first point is its "start"."""
    line = []
    for step in range(points):
        turn = 2 * math.pi * step / points
        bend = 1 + wiggle * math.sin(3 * turn) + 0.5 * wiggle * math.cos(5 * turn)
        north = north_km * math.sin(turn) * bend
        east = east_km * math.cos(turn) * bend
        line.append([round(lon + east / (111.32 * math.cos(math.radians(lat))), 6),
                     round(lat + north / 110.57, 6)])
    line.append(list(line[0]))
    return line


def _shift(line: list[list[float]], east_km: float, north_km: float, lat: float) -> list[list[float]]:
    return [[round(lon + east_km / (111.32 * math.cos(math.radians(lat))), 6), round(point_lat + north_km / 110.57, 6)]
            for lon, point_lat in line]


def _wrapped(line: list[list[float]]) -> list[list[float]]:
    """Longitudes put back into -180..180, as the data would give them."""
    return [[round(((lon + 180) % 360) - 180, 6), lat] for lon, lat in line]


class FakeTracks:
    """The made-up track shapes of --source fake (the table in
    docs/ARCHITECTURE.md, "Track outlines"). Nobody is ever asked."""

    def layer_on(self, fetcher) -> None:
        return None

    async def layer_off(self) -> None:
        return None

    def status(self, running: bool) -> None:
        return None                         # the "Test races" entry covers the made-up shapes

    async def track(self, race: dict, fetcher) -> dict:
        own = race["id"].split(":")[2]
        if race.get("kind") == "rally":
            return answer(race["id"], "rally")
        lat, lon = race["lat"], race["lon"]
        if own in ("now-gp", "now-f2", "season-opener"):
            line = _loop(lat, lon, 0.9, 0.5)
            return answer(race["id"], "found", "test", "Testring Nord", line, (), line[0])
        if own == "weekend-gt":
            line = _loop(lat, lon, 0.8, 0.45, wiggle=0.25)
            # A "pit lane" beside the start, and a short cut across the loop.
            pit = _shift(line[:6], 0.0, -0.05, lat)
            cut = [line[10], [round(lon, 6), round(lat, 6)], line[60]]
            return answer(race["id"], "found", "test", None, line, (pit, cut), None)
        if own == "dateline":
            # Round 179.99 east, so that it crosses the 180 degree line (179.97 to -179.99).
            line = _wrapped(_loop(lat, 179.99, 1.8, 0.8, wiggle=0.1))
            return answer(race["id"], "found", "test", None, line, (), line[0])
        return answer(race["id"], "none")


class FakeRaceSource(RaceSource):
    """The status entry of the made-up races. It asks nobody, ever."""

    id, label = "fake-races", "Test races"
    credit = link = credit_detail = ""      # empty like the fake fleet's: the "Test data" badge shows
    period = math.inf
    has_age = False

    def __init__(self, started: float):
        super().__init__()
        self.answered = started
        self.next_at = math.inf
        self._events = made_up(started)

    def events(self) -> list[Event]:
        return self._events

    async def fetch(self, fetcher, now: float) -> None:
        return None


# ------------------------------------------------------- the made-up standings

FAKE_STEP = 5.0                     # the made-up live table changes this often
LAP_SECONDS = 90.0
# The third car has a name as long as a name may be (48) and a long team, to try the table's narrow columns.
DRIVERS = (*(f"Test Driver {letter}" for letter in "AB"), "Test Driver Christabel Wolfeschlegel-Steinhausen",
           *(f"Test Driver {letter}" for letter in "DEFGHIJKLMNOPQRSTUV"))
TEAMS = ("Test Team Red", "Test Team Blue Endurance Motorsport Works Racing", "Test Team Green", "Test Team Gold",
         "Test Team Grey", "Test Team White", "Test Team Black", "Test Team Orange", "Test Team Violet", "Test Team Teal",
         "Test Team Rose")
NUMBERS = ("1", "4", "7", "10", "12", "16", "18", "22", "23", "27", "31", "33", "44", "55", "63", "77",
           "81", "87", "88", "99", "5", "6")


def fake_live(started: float, now: float, session_start: float, cars: int = 20) -> dict:
    """The made-up live table: every FAKE_STEP seconds two neighbours change
    places and every gap moves; the last two cars are a lap down."""
    step = int(max(0.0, now - started) // FAKE_STEP)
    order = list(range(cars))
    swap = step % (cars - 1)
    order[swap], order[swap + 1] = order[swap + 1], order[swap]
    laps = max(1, int(max(0.0, now - session_start) // LAP_SECONDS) + 1)
    rows, gap = [], 0.0
    for place, car in enumerate(order, 1):
        lapped = place > cars - 2
        if place == 1:
            words = "Leader"
        elif lapped:
            words = "+1 Lap"
        else:
            gap += 0.4 + ((car * 37 + step * 13) % 50) / 10.0
            words = f"+{gap:.3f}"
        rows.append({"pos": place, "number": NUMBERS[car], "driver": DRIVERS[car], "team": TEAMS[car // 2],
                     "gap": words, "laps": laps - 1 if lapped else laps, "status": None})
    return {"kind": "live", "laps": laps, "rows": rows}


def fake_final(cars: int = 22, laps: int = 36) -> dict:
    """The made-up final result: a winner's time, gaps, one car a lap down and
    two out, the last with a long reason."""
    rows, gap = [], 0.0
    for place in range(1, cars + 1):
        car = (place * 7) % cars
        row = {"pos": place, "number": NUMBERS[car], "driver": DRIVERS[car], "team": TEAMS[car // 2],
               "laps": laps, "status": None}
        if place == 1:
            row["gap"] = "45:12.345"
        elif place == cars - 2:
            row.update(gap="+1 Lap", laps=laps - 1)
        elif place > cars - 2:
            reason = "Retired" if place < cars else "Suspension failure"
            row.update(gap=reason, laps=laps - 9 * (place - cars + 3), status=reason)
        else:
            gap += 0.3 + (place * 41 % 37) / 10.0
            row["gap"] = f"+{gap:.3f}"
        rows.append(row)
    return {"kind": "final", "laps": laps, "rows": rows}


class FakeStandings(StandingsSource):
    """The made-up timing of --source fake: a live table for the made-up F1
    race on now, and a final result for it and for the made-up E-Prix that
    finished a day ago. Nobody is ever asked."""

    id, label = "fake-standings", "Test standings"
    table_credit = "Test standings (made-up data)"
    listed = False                          # the "Test races" entry covers them
    live = True
    results = True

    def __init__(self, started: float):
        super().__init__()
        self.started = started

    def serves(self, series: str, source_id: str) -> bool:
        return source_id == "fake-races" and series in ("f1", "fe")

    def every(self, mode: str, since_end: float) -> float:
        return FAKE_STEP if mode == "live" else 60.0

    async def ask(self, fetcher, race: dict, session: dict, mode: str, now: float) -> dict:
        if mode == "live":
            return fake_live(self.started, now, session["start"])
        return fake_final(20 if race["series"] == "f1" else 22)


class FakeRaces(RacesStore):
    opens = False                           # the open route opens nothing with made-up races

    def __init__(self, fetcher=None, started: float | None = None, clock=time.time):
        self.started = started if started is not None else clock()
        channels, _ = read_channels()
        super().__init__([FakeRaceSource(self.started)], channels=channels, fetcher=fetcher, clock=clock,
                         tracks=FakeTracks(), standings=Standings([FakeStandings(self.started)], clock=clock))
        self.opened: list[str] = []         # the addresses the open route would have opened
