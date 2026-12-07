"""What a race is, which series there are, and what a race source is.

The tables here are those of docs/ARCHITECTURE.md ("Races"); nothing here
contacts anything.

    class Somewhere(RaceSource):
        id = "somewhere"                    # the id of its status entry
        label = "Somewhere calendars"       # shown to the user
        credit = "Somewhere"                # a few words for the credits
        link = "https://calendars.example/" # where the credit links to
        credit_detail = "..."               # the full wording for the credits panel
        hosts = ("calendars.example",)      # nothing else is ever asked

        async def fetch(self, fetcher, now) -> None: ...
        def events(self) -> list[Event]: ...

`fetch` makes its requests through `fetcher.get(url, self.hosts, ...)` (the
news's one polite queue, engine/news/fetch.py). It raises SourceError when
the round failed: the store keeps what the source holds, says why, and tries
again later, waiting longer each time (note_failure). The pacing (`next_at`,
`failures`) lives on the source object, so it outlasts one run of the
layer: switching the layer off and on brings no request forward.
"""

import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timezone

from ..news.store import note_answer, note_failure

DAY = 24 * 3600.0
LOOK_AHEAD = 30 * DAY               # an event further away than this is not sent
WEEKEND_BEFORE = 72 * 3600.0        # `weekend` from this long before the first session
DONE_FOR = 48 * 3600.0              # `done` for this long after the end
TYPED_MARGIN = 12 * 3600.0          # a typed row's days, widened for the unknown time zone
RACES_MOST = 200                    # RACEs in one answer, at most
SESSIONS_MOST = 15
NAME_MOST = 80
STATES = ("upcoming", "weekend", "now", "done")
STATUSES = ("confirmed", "provisional", "tbc", "cancelled")
SESSION_KINDS = ("practice", "qualifying", "race")

ID_PATTERN = re.compile(r"^r:[a-z0-9-]{1,24}:[a-z0-9-]{1,48}$")
OWN_ID = re.compile(r"^[a-z0-9-]{1,48}$")


@dataclass(frozen=True)
class Series:
    id: str
    tag: str
    name: str
    how: str                        # auto | typed
    kind: str = "circuit"           # circuit | rally
    folder: str | None = None       # the f1calendar.com folder of an automatic series


SERIES_LIST = (
    Series("f1", "F1", "Formula 1", "auto", folder="f1"),
    Series("f2", "F2", "FIA Formula 2", "auto", folder="f2"),
    Series("f3", "F3", "FIA Formula 3", "auto", folder="f3"),
    Series("f1-academy", "F1A", "F1 Academy", "auto", folder="f1-academy"),
    Series("fe", "FE", "Formula E", "auto", folder="fe"),
    Series("indycar", "INDY", "IndyCar", "auto", folder="indycar"),
    Series("motogp", "MotoGP", "MotoGP", "auto", folder="motogp"),
    Series("gtwc-europe", "GT3", "GT World Challenge Europe", "typed"),
    Series("gtwc-america", "GT3", "GT World Challenge America", "typed"),
    Series("igtc", "GT3", "Intercontinental GT Challenge", "typed"),
    Series("gt4-europe", "GT4", "GT4 European Series", "typed"),
    Series("imsa", "IMSA", "IMSA WeatherTech SportsCar Championship", "typed"),
    Series("wec", "WEC", "FIA World Endurance Championship", "typed"),
    Series("nascar", "NASCAR", "NASCAR Cup Series", "typed"),
    Series("wrc", "WRC", "World Rally Championship", "typed", kind="rally"),
)
SERIES = {series.id: series for series in SERIES_LIST}
AUTO_SERIES = tuple(series for series in SERIES_LIST if series.how == "auto")
TYPED_SERIES = frozenset(series.id for series in SERIES_LIST if series.how == "typed")

# The usual lengths, in minutes, where they differ by series ("scheduled now").
SPRINT_MINUTES = {"f1": 45, "f2": 50, "f3": 45, "motogp": 30}
FEATURE_MINUTES = {"f2": 75, "f3": 60}
RACE_MINUTES = {"f1-academy": 40, "fe": 90, "indycar": 180, "motogp": 45}
_SESSION_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9]{0,30}$")
_NUMBERED = re.compile(r"^(fp|practice|qualifying|q|race)([0-9]{1,2})?$")
_WORDS = re.compile(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+")


def session_words(series: str, key: str) -> tuple[str, str, int] | None:
    """(shown as, kind, minutes) for a session name of a calendar file, or
    None when the name cannot be a session name (see the table in
    docs/ARCHITECTURE.md, "Races")."""
    if not isinstance(key, str) or not _SESSION_KEY.match(key):
        return None
    lower = key.lower()
    numbered = _NUMBERED.match(lower)
    if numbered:
        word, number = numbered.groups()
        suffix = f" {int(number)}" if number else ""
        if word in ("fp", "practice"):
            if word == "fp" and not number:
                return "Practice", "practice", 60
            return f"Practice{suffix}", "practice", 60
        if word in ("qualifying", "q"):
            if word == "q" and not number:
                return "Q", "practice", 60
            minutes = 15 if series == "motogp" and number else 60
            return f"Qualifying{suffix}", "qualifying", minutes
        return f"Race{suffix}", "race", RACE_MINUTES.get(series, 60)
    if lower == "sprintqualifying":
        return "Sprint qualifying", "qualifying", 45
    if lower == "sprint":
        return "Sprint", "race", SPRINT_MINUTES.get(series, 45)
    if lower == "gp":
        return "Race", "race", 120
    if lower == "feature":
        return "Feature race", "race", FEATURE_MINUTES.get(series, 60)
    if lower == "warmup":
        return "Warm-up", "practice", 15
    words = " ".join(_WORDS.findall(key)).lower()
    return (words[:1].upper() + words[1:]) or key, "practice", 60


# ----------------------------------------------------------------- the text

_MARKUP = re.compile(r"<[^>]{0,200}>")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f​-‏‪-‮⁦-⁩]")


def plain(value, most: int = NAME_MOST) -> str | None:
    """Plain text: markup and control characters removed, spaces folded,
    at most `most` characters; None when nothing is left or it is no text."""
    if not isinstance(value, str):
        return None
    text = _CONTROL.sub(" ", _MARKUP.sub(" ", value[:2000]))
    text = text.replace("<", "").replace(">", "")
    text = " ".join(text.split())
    if not text:
        return None
    return text[:most].rstrip()


def day_of(text) -> date | None:
    if not isinstance(text, str) or len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


_UTC_TIME = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$")


def utc_time(text) -> float | None:
    """`YYYY-MM-DDTHH:MM:SSZ` as Unix seconds; None otherwise."""
    if not isinstance(text, str):
        return None
    found = _UTC_TIME.match(text)
    if not found:
        return None
    try:
        return datetime(*map(int, found.groups()), tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


def utc_day(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).date().isoformat()


def day_start(day: date) -> float:
    return datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp()


def date_words(day: str) -> str:
    """"3 Dec 2026"."""
    on = date.fromisoformat(day)
    return f"{on.day} {on:%b %Y}"


# ------------------------------------------------------------------ an event

@dataclass(frozen=True)
class Session:
    name: str
    kind: str
    start: float
    minutes: int

    @property
    def end(self) -> float:
        return self.start + self.minutes * 60.0


@dataclass(frozen=True)
class Event:
    """One series' event as a source holds it. `own_id` is the part after
    `r:<source id>:`."""
    own_id: str
    series: str
    name: str
    lat: float | None               # both None: no point known (listed, no flag on the map)
    lon: float | None
    first_day: str
    last_day: str
    sessions: tuple[Session, ...] = ()
    status: str = "confirmed"
    place: str | None = None
    country: str | None = None
    located: str = "source"
    kind: str = "circuit"
    credit: str = ""
    credit_link: str | None = None
    read_at: float | None = None
    checked: str | None = None

    @property
    def start(self) -> float:
        if self.sessions:
            return self.sessions[0].start
        return day_start(date.fromisoformat(self.first_day)) - TYPED_MARGIN

    @property
    def end(self) -> float:
        if self.sessions:
            return max(session.end for session in self.sessions)
        return day_start(date.fromisoformat(self.last_day)) + DAY + TYPED_MARGIN


def on_now(event: Event, now: float) -> Session | None:
    """The session scheduled to be running now (the latest started), or None."""
    running = [session for session in event.sessions if session.start <= now < session.end]
    return max(running, key=lambda session: session.start) if running else None


def state_of(event: Event, now: float) -> str | None:
    """upcoming | weekend | now | done, or None: not sent at this moment."""
    start, end = event.start, event.end
    cancelled = event.status == "cancelled"
    if now < start - LOOK_AHEAD:
        return None
    if now >= end:
        return None if cancelled or now >= end + DONE_FOR else "done"
    if not cancelled and on_now(event, now) is not None:
        return "now"
    if now >= start - WEEKEND_BEFORE:
        return "weekend"
    return "upcoming"


TIMINGS = ("live", "result", "none")


def race_record(source_id: str, event: Event, now: float, stream, timing: str = "none") -> dict | None:
    """The RACE of the contract, made afresh for every answer and message;
    None when the event is not sent at this moment. `stream` is the
    channel of the event's series (streams.Channel) or None; `timing` what
    the race card can show of its standings (docs/ARCHITECTURE.md, "Live
    race standings"): "live", "result" or "none"."""
    state = state_of(event, now)
    if state is None:
        return None
    series = SERIES[event.series]
    running = on_now(event, now) if state == "now" else None
    offered = None
    if stream is not None and stream.free in ("races", "practice"):
        offered = {"channel": stream.name, "free": stream.free,
                   "open": state in ("weekend", "now") and event.status != "cancelled",
                   "blocked_in": stream.blocked_in, "site": "www.youtube.com"}
    return {
        "id": f"r:{source_id}:{event.own_id}", "series": series.id, "tag": series.tag,
        "series_name": series.name, "kind": event.kind, "name": event.name,
        "place": event.place, "country": event.country,
        "lat": event.lat, "lon": event.lon, "located": event.located,
        "first_day": event.first_day, "last_day": event.last_day,
        "start": event.start, "end": event.end,
        "sessions": [{"name": session.name, "kind": session.kind, "start": session.start,
                      "minutes": session.minutes} for session in event.sessions[:SESSIONS_MOST]],
        "status": event.status, "state": state,
        "on_now": running.name if running is not None else None,
        "stream": offered,
        "timing": timing if timing in TIMINGS else "none",
        "credit": event.credit, "credit_link": event.credit_link,
        "source_id": source_id, "read_at": event.read_at, "checked": event.checked,
    }


def finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


# ------------------------------------------------------------- a race source

class RaceSource:
    id: str
    label: str
    kind = "races"
    credit = ""                     # short
    link = ""
    credit_detail = ""              # the full wording, for the credits panel
    hosts: tuple[str, ...] = ()
    period = DAY
    has_age = True                  # its status entry gives an `age`

    def __init__(self):
        # Owned by the store (see the top of this file).
        self.next_at = 0.0          # not asked before this moment (Unix seconds)
        self.failures = 0
        self.problem = ""           # why it last failed; "" once it has answered again
        self.answered: float | None = None   # when it last answered
        self.requests = 0           # rounds of fetch() ever started (for the tests)
        self.detail = ""            # the line shown while it is in trouble
        self.remark = ""            # a line shown although it answered (rounds left out)

    async def fetch(self, fetcher, now: float) -> None:
        """Ask what is due. Raises SourceError."""
        raise NotImplementedError

    def events(self) -> list[Event]:
        return []

    def opened(self, now: float) -> None:
        """The layer came on (before the first round): read what is kept."""
        return None

    def due_at(self) -> float:
        return self.next_at

    def holds(self) -> bool:
        return bool(self.events())

    def trouble(self) -> str:
        return self.problem

    def in_hand(self) -> bool:
        """Has it ever had an answer (or something kept from one)?"""
        return self.answered is not None

    def credit_words(self) -> str:
        return self.credit_detail

    def succeeded(self, now: float) -> None:
        note_answer(self, now)

    def failed(self, error, now: float) -> float:
        """Take note of a failed round; the pause until the next one."""
        return note_failure(self, error, now)
