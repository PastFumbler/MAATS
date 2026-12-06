"""The typed list: calendar.json and circuits.json, read from the package.
Never the network.

    circuits, problems = read_circuits(CIRCUITS_FILE)
    events, problems = read_calendar(CALENDAR_FILE, circuits)
    source = TypedCalendar()            # the status entry `races-typed`

The rows are typed by hand from each series' own published calendar (dates
and tracks only: facts), each with the page it came from and the day it was
checked. A row that fails a check is left out with one line in the log,
never the whole file. The circuits' positions come from Wikidata (CC0) or
the place list; the circuits file also holds the corrections for automatic
rounds that give only a city's point ("fix").
"""

import json
import logging
import re
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

from ..cameras.links import why_not
from .base import (AUTO_SERIES, DAY, SERIES, TYPED_SERIES, Event, RaceSource, Session, date_words,
                   day_of, finite, plain, utc_time)

log = logging.getLogger(__name__)

HERE = Path(__file__).resolve().parent
CALENDAR_FILE = HERE / "calendar.json"
CIRCUITS_FILE = HERE / "circuits.json"
MAX_BYTES = 2 * 1024 * 1024
ROWS_MOST = 2000
LONGEST_DAYS = 16                   # from first to last day, at most (the Dakar)
DEFAULT_RACE_HOURS = 2.0
_ID = re.compile(r"^[a-z0-9-]{1,48}$")
_WIKIDATA = re.compile(r"^Q[0-9]{1,10}$")
AUTO_IDS = frozenset(series.id for series in AUTO_SERIES)
TYPED_STATUSES = ("confirmed", "provisional", "cancelled")


@dataclass(frozen=True)
class Circuit:
    id: str
    name: str
    country: str
    lat: float
    lon: float
    wikidata: str | None
    kind: str                       # track | rally-town
    fix: tuple[tuple[str, str], ...] = ()


def _read_json(path: Path, key: str) -> list:
    try:
        raw = path.read_bytes()
        if len(raw) > MAX_BYTES:
            raise ValueError
        body = json.loads(raw.decode("utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        raise ValueError(f"{path.name} could not be read") from None
    if not isinstance(body, dict) or not isinstance(body.get(key), list):
        raise ValueError(f"{path.name} holds no list of {key}")
    return body[key][:ROWS_MOST]


def _circuit(row) -> tuple[Circuit | None, str]:
    if not isinstance(row, dict):
        return None, "a row that is not an object"
    circuit_id = row.get("id")
    if not isinstance(circuit_id, str) or not _ID.match(circuit_id):
        return None, "a row with no usable id"
    name, country = plain(row.get("name"), 80), plain(row.get("country"), 60)
    if name is None or country is None:
        return None, f"{circuit_id}: no name or no country"
    lat, lon = row.get("lat"), row.get("lon")
    if not (finite(lat) and finite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        return None, f"{circuit_id}: the position is not a usable one"
    wikidata = row.get("wikidata")
    if wikidata is not None and (not isinstance(wikidata, str) or not _WIKIDATA.match(wikidata)):
        return None, f"{circuit_id}: wikidata is not a Wikidata id"
    kind = row.get("kind")
    if kind not in ("track", "rally-town"):
        return None, f"{circuit_id}: kind must be track or rally-town"
    fixes = row.get("fix", [])
    if not isinstance(fixes, list) or not all(
            isinstance(fix, list) and len(fix) == 2 and fix[0] in AUTO_IDS and plain(fix[1], 80) == fix[1]
            for fix in fixes):
        return None, f"{circuit_id}: fix must be a list of [automatic series, round name]"
    return Circuit(circuit_id, name, country, float(lat), float(lon), wikidata, kind,
                   tuple((fix[0], fix[1]) for fix in fixes)), ""


def read_circuits(path: Path = CIRCUITS_FILE) -> tuple[dict[str, Circuit], list[str]]:
    """{id: Circuit} and the problems found. Raises ValueError when the file
    cannot be read at all."""
    circuits: dict[str, Circuit] = {}
    problems: list[str] = []
    for row in _read_json(path, "circuits"):
        circuit, why = _circuit(row)
        if circuit is None:
            problems.append(why)
        elif circuit.id in circuits:
            problems.append(f"{circuit.id}: appears twice")
        else:
            circuits[circuit.id] = circuit
    for problem in problems:
        log.warning("%s: a circuit was left out: %s", path.name, problem)
    return circuits, problems


def site_of(address: str) -> str:
    host = (urlsplit(address).hostname or "").lower()
    return host[4:] if host.startswith("www.") else host


def _event(row, circuits: dict[str, Circuit], source_id: str) -> tuple[Event | None, str]:
    if not isinstance(row, dict):
        return None, "a row that is not an object"
    row_id = row.get("id")
    if not isinstance(row_id, str) or not _ID.match(row_id):
        return None, "a row with no usable id"
    series = row.get("series")
    if series not in TYPED_SERIES:
        return None, f"{row_id}: series is not one of the typed series"
    name = plain(row.get("name"), 80)
    if name is None or name != row.get("name"):
        return None, f"{row_id}: the name is not plain text of 1 to 80 characters"
    circuit = circuits.get(row.get("circuit")) if isinstance(row.get("circuit"), str) else None
    if circuit is None:
        return None, f"{row_id}: the circuit is not in circuits.json"
    first, last = day_of(row.get("first_day")), day_of(row.get("last_day"))
    if first is None or last is None:
        return None, f"{row_id}: the days are not dates"
    if last < first or (last - first).days > LONGEST_DAYS:
        return None, f"{row_id}: last_day must be on or up to {LONGEST_DAYS} days after first_day"
    status = row.get("status")
    if status not in TYPED_STATUSES:
        return None, f"{row_id}: status must be one of {', '.join(TYPED_STATUSES)}"
    sessions: tuple[Session, ...] = ()
    race_start, race_hours = row.get("race_start"), row.get("race_hours")
    if race_hours is not None and not (finite(race_hours) and 0.5 <= race_hours <= 30):
        return None, f"{row_id}: race_hours must be 0.5 to 30"
    if race_start is not None:
        start = utc_time(race_start)
        if start is None:
            return None, f"{row_id}: race_start is not a UTC time"
        on = day_of(race_start[:10])
        if not first - timedelta(days=1) <= on <= last + timedelta(days=1):
            return None, f"{row_id}: race_start is not on the event's days"
        hours = float(race_hours) if race_hours is not None else DEFAULT_RACE_HOURS
        sessions = (Session("Race", "race", start, round(hours * 60)),)
    source = row.get("source")
    if not isinstance(source, str) or not source.startswith("https://") or why_not(source) is not None:
        return None, f"{row_id}: source is not a usable https address"
    checked = row.get("checked")
    if day_of(checked) is None:
        return None, f"{row_id}: checked is not a date"
    kind = "rally" if SERIES[series].kind == "rally" or circuit.kind == "rally-town" else "circuit"
    return Event(
        own_id=row_id, series=series, name=name, lat=circuit.lat, lon=circuit.lon,
        first_day=first.isoformat(), last_day=last.isoformat(), sessions=sessions, status=status,
        place=circuit.name, country=circuit.country, located="circuit", kind=kind,
        credit=f"Dates typed by Planeteer - MAATS from {site_of(source)}, checked {date_words(checked)}",
        credit_link=source, read_at=None, checked=checked), ""


def read_calendar(path: Path, circuits: dict[str, Circuit],
                  source_id: str = "races-typed") -> tuple[list[Event], list[str]]:
    """The typed events and the problems found. Raises ValueError when the
    file cannot be read at all."""
    events: list[Event] = []
    problems: list[str] = []
    seen: set[str] = set()
    for row in _read_json(path, "events"):
        event, why = _event(row, circuits, source_id)
        if event is None:
            problems.append(why)
        elif event.own_id in seen:
            problems.append(f"{event.own_id}: appears twice")
        else:
            seen.add(event.own_id)
            events.append(event)
    # An id that appears twice is wrong in both places: neither is kept.
    twice = {why.split(":", 1)[0] for why in problems if why.endswith("appears twice")}
    events = [event for event in events if event.own_id not in twice]
    for problem in problems:
        log.warning("%s: a row was left out: %s", path.name, problem)
    return events, problems


def _stamp(path: Path):
    try:
        info = path.stat()
        return info.st_mtime_ns, info.st_size
    except OSError:
        return None


class TypedCalendar(RaceSource):
    """The status entry `races-typed`. It asks nobody, ever."""

    id, label = "races-typed", "Race calendar typed by Planeteer - MAATS"
    credit, link = "Series calendars", ""
    credit_detail = ("Race dates typed by Planeteer - MAATS from each series' own published calendar; "
                     "each event names its page and the day it was checked.")
    period = DAY
    has_age = False

    def __init__(self, calendar: Path = CALENDAR_FILE, circuits: Path = CIRCUITS_FILE):
        super().__init__()
        self.calendar_path, self.circuits_path = calendar, circuits
        self.circuits: dict[str, Circuit] = {}
        self._events: list[Event] = []
        self._stamps = None
        self.next_at = float("inf")

    def opened(self, now: float) -> None:
        """Read the two files when the layer comes on, and again only when
        either changed on disk."""
        stamps = (_stamp(self.calendar_path), _stamp(self.circuits_path))
        if stamps == self._stamps and self.answered is not None:
            return
        self._stamps = stamps
        try:
            self.circuits, circuit_problems = read_circuits(self.circuits_path)
            self._events, row_problems = read_calendar(self.calendar_path, self.circuits, self.id)
        except ValueError as error:
            self.circuits, self._events = {}, []
            self.problem = str(error)
            self.answered = None
            log.warning("the typed race calendar could not be read: %s", error)
            return
        self.problem = ""
        self.answered = now
        left_out = len(circuit_problems) + len(row_problems)
        self.remark = (f"{left_out} row{'s' if left_out != 1 else ''} of the typed calendar "
                       f"{'were' if left_out != 1 else 'was'} left out (see the log)") if left_out else ""

    def events(self) -> list[Event]:
        return self._events

    def fixes(self) -> dict[tuple[str, str], Circuit]:
        """(automatic series, round name in lower case) -> the circuit it stands on."""
        return {(series, name.casefold()): circuit
                for circuit in self.circuits.values() for series, name in circuit.fix}

    def in_hand(self) -> bool:
        return self.answered is not None

    async def fetch(self, fetcher, now: float) -> None:
        self.next_at = float("inf")


__all__ = ["CALENDAR_FILE", "CIRCUITS_FILE", "Circuit", "TypedCalendar", "read_calendar",
           "read_circuits", "site_of"]
