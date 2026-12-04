"""The automatic race calendars: the open data behind f1calendar.com.

    GET https://raw.githubusercontent.com/sportstimes/f1/main/_db/<folder>/<year>.json
    -> {"races": [{"name": "Abu Dhabi", "location": "Yas Marina",
                   "latitude": 24.4821, "longitude": 54.3482, "round": 23,
                   "slug": "abu-dhabi-grand-prix", "localeKey": "...",
                   "sessions": {"fp1": "2026-12-04T09:30:00Z", ..., "gp": "2026-12-06T13:00:00Z"}},
                  ...]}

Seven folders (f1, f2, f3, f1-academy, fe, indycar, motogp), this year and
next year (UTC): at most 14 files of about 10 kB. MIT licence, Copyright (c)
2021 Andrew Yates, Si Jobling, Andy Higgs: the notice is in the credits.
MotoGP writes its positions as text ("14.9578931"). There is no end time and
no "cancelled", only `tbc`.

Each file at most once a day, "only if changed" (GitHub's raw server sends an
ETag; checked on 3 December 2026). A 404 is normal for a file never read:
next year's file does not exist until the season is published. A 404 for a
file read before is a failure: its kept copy stays in use. Through the news's
one polite queue.

Kept in the data folder, so that a start asks nobody:
    <data folder>/races/calendars/<folder>-<year>.json   the file as fetched, read without fault
    <data folder>/races/fetched.json                     {"version": 1, "files": {"f1-2026":
                                                          {"etag": "...", "at": 1764800000.0,
                                                           "missing": false}}}
Both are written beside the old file and swapped in. Nothing of it is ever
in the repository.
"""

import json
import logging
import os
import re
import unicodedata
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

from ..cameras.base import Busy, SourceError
from .base import (DAY, NAME_MOST, SERIES, SESSIONS_MOST, Event, RaceSource, Session, finite, plain,
                   session_words, utc_day, utc_time)

log = logging.getLogger(__name__)

HOST = "raw.githubusercontent.com"
BASE = f"https://{HOST}/sportstimes/f1/main/_db"
LINK = "https://github.com/sportstimes/f1"
MAX_BYTES = 256 * 1024
ROUNDS_MOST = 40
# A session further than this from its round's middle session is left out.
# The Indianapolis 500's practice starts about 8 days before the middle one.
SPREAD_MOST = 10 * DAY
FOLDERS = ("f1", "f2", "f3", "f1-academy", "fe", "indycar", "motogp")
CREDIT = "Calendar: f1calendar.com data (MIT licence)"
FETCHED_VERSION = 1
_NUMBER_TEXT = re.compile(r"^-?[0-9]{1,3}(\.[0-9]{1,12})?$")
_KEY = re.compile(r"^[a-z0-9-]{1,24}-[0-9]{4}$")
_SERIES_OF_FOLDER = {series.folder: series.id for series in SERIES.values() if series.folder}


def _coordinate(value, limit: float) -> float | None:
    """A number, or text holding a plain decimal number, within -limit..limit."""
    if isinstance(value, str) and _NUMBER_TEXT.match(value.strip()):
        value = float(value.strip())
    if not finite(value) or not -limit <= value <= limit:
        return None
    return float(value)


def point_of(row: dict) -> tuple[float, float] | None:
    """The round's own point, or None. Missing, unreadable, out of range and
    exactly 0, 0 are all no point: the files give 0, 0 to rounds whose point
    they do not know (every IndyCar round of 2026, F2 Miami and Montreal,
    seen 4 December 2026), which is in the sea off West Africa."""
    lat, lon = _coordinate(row.get("latitude"), 90.0), _coordinate(row.get("longitude"), 180.0)
    if lat is None or lon is None or (lat == 0.0 and lon == 0.0):
        return None
    return lat, lon


# A circuit's name less these words is what a round's name must hold to stand on it.
_GENERAL_WORDS = frozenset((
    "circuit", "circuito", "street", "course", "international", "raceway", "speedway", "superspeedway",
    "motor", "motorsports", "park", "autodromo", "of", "the", "de", "la"))
_WORD = re.compile(r"[^\W_]+")
_BRACKETS = re.compile(r"\(([^()]*)\)")


def _words(text: str) -> list[str]:
    plain_text = unicodedata.normalize("NFKD", text.casefold())
    plain_text = "".join(character for character in plain_text if not unicodedata.combining(character))
    return _WORD.findall(plain_text)


def _keys_of(circuit) -> list[tuple[str, ...]]:
    """The word runs that name a circuit: its name less the general words, and
    the name in brackets as a second one ("Autodromo Jose Carlos Pace
    (Interlagos)")."""
    keys = []
    for part in (_BRACKETS.sub(" ", circuit.name), *_BRACKETS.findall(circuit.name)):
        words = tuple(word for word in _words(part) if word not in _GENERAL_WORDS)
        if words:
            keys.append(words)
    return keys


def _holds(words: list[str], key: tuple[str, ...]) -> bool:
    size = len(key)
    return any(tuple(words[at:at + size]) == key for at in range(len(words) - size + 1))


def circuit_named(circuits, *texts) -> object | None:
    """The one track of `circuits` whose name the texts (a round's name and
    location) hold as whole words, in order; None for none, or for two."""
    texts_words = [_words(text) for text in texts if isinstance(text, str) and text]
    found = {}
    for circuit in circuits or ():
        if getattr(circuit, "kind", "track") != "track":
            continue                        # a rally town's name ("Toyota", "Gap") is too common a word
        if any(_holds(words, key) for key in _keys_of(circuit) for words in texts_words):
            found[circuit.id] = circuit
    return next(iter(found.values())) if len(found) == 1 else None


def _together(sessions: list[Session]) -> tuple[list[Session], list[Session]]:
    """(the sessions kept, those left out) of one round, sorted by start. A
    session more than SPREAD_MOST from the middle session (a wrong month or
    year typed in the calendar) is left out, so that one typo cannot keep a
    round on the map as a race weekend for months. When those left out are
    half of the round or more, nothing tells which part is right: the whole
    round is left out (nothing kept)."""
    middle = sessions[(len(sessions) - 1) // 2].start
    kept = [session for session in sessions if abs(session.start - middle) <= SPREAD_MOST]
    far = [session for session in sessions if abs(session.start - middle) > SPREAD_MOST]
    if 2 * len(kept) <= len(sessions):
        return [], far
    return kept, far


def read_file(body: bytes, folder: str, year: int, read_at: float | None,
              fixes=None, circuits=()) -> tuple[list[Event], list[str]]:
    """The events of one calendar file and the rounds left out (one line
    each). Raises SourceError when the body is not a calendar file at all.
    `fixes`: the corrections of circuits.json; `circuits`: its circuits, for
    a round with no point of its own (point_of), placed on the one circuit
    its name names, else kept with no point (no flag on the map)."""
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        # RecursionError: nested too deeply to read (a damaged or hand-made file).
        raise SourceError("the calendar file is not JSON") from None
    if not isinstance(data, dict) or not isinstance(data.get("races"), list):
        raise SourceError("the calendar file holds no list of rounds")
    series = _SERIES_OF_FOLDER[folder]
    fixes = fixes or {}
    events: list[Event] = []
    left_out: list[str] = []
    seen: set[int] = set()
    # Rounds with no point of their own and no circuit of their name: one log line for the file.
    unplaced = 0
    for index, row in enumerate(data["races"][:ROUNDS_MOST]):
        number = row.get("round") if isinstance(row, dict) else None
        if isinstance(number, bool) or not isinstance(number, int) or not 1 <= number <= ROUNDS_MOST:
            left_out.append(f"{folder} {year} entry {index + 1} (no round number)")
            continue
        where = f"{folder} {year} round {number}"
        if number in seen:
            left_out.append(f"{where} (appears twice)")
            continue
        seen.add(number)
        name = own_name = plain(row.get("name"), NAME_MOST)
        if name is None:
            left_out.append(f"{where} (no name)")
            continue
        point = point_of(row)
        lat, lon = point if point is not None else (None, None)
        sessions = []
        raw = row.get("sessions")
        if isinstance(raw, dict):
            for key, when in list(raw.items())[:SESSIONS_MOST]:
                words, start = session_words(series, key), utc_time(when)
                if words is None or start is None:
                    continue                # costs this session only
                sessions.append(Session(words[0], words[1], start, words[2]))
        if not sessions:
            left_out.append(f"{where} (no readable session)")
            continue
        sessions.sort(key=lambda session: (session.start, session.name))
        sessions, far = _together(sessions)
        if not sessions:
            left_out.append(f"{where} (its sessions are too far apart)")
            continue
        for session in far:
            left_out.append(f"{where} {session.name} on {utc_day(session.start)} (too far from the other sessions)")
        slug = row.get("slug")
        if series == "f1" and isinstance(slug, str) and slug.endswith("grand-prix") \
                and "grand prix" not in name.lower():
            name = f"{name} Grand Prix"[:NAME_MOST]
        place = plain(row.get("location"), NAME_MOST)
        country = None
        located = "source"
        fixed = fixes.get((series, own_name.casefold()))
        if fixed is None and point is None:
            fixed = circuit_named(circuits, own_name, row.get("location"))
            # Counted only once the circuits are known: at start the kept files
            # are read before circuits.json, and read again (refix) after it.
            if fixed is None and circuits:
                unplaced += 1
        if fixed is not None:
            lat, lon, place, country, located = fixed.lat, fixed.lon, fixed.name, fixed.country, "circuit"
        events.append(Event(
            own_id=f"{folder}-{year}-{number}", series=series, name=name, lat=lat, lon=lon,
            first_day=utc_day(sessions[0].start), last_day=utc_day(sessions[-1].start),
            sessions=tuple(sessions), status="tbc" if row.get("tbc") is True else "confirmed",
            place=place, country=country, located=located,
            kind="rally" if fixed is not None and fixed.kind == "rally-town" else SERIES[series].kind,
            credit=CREDIT, credit_link=LINK, read_at=read_at, checked=None))
    if len(data["races"]) > ROUNDS_MOST:
        left_out.append(f"{folder} {year}: rounds after the {ROUNDS_MOST}th")
    if unplaced:
        log.info("race calendar f1calendar %s %d: %s", folder, year, unplaced_words(unplaced))
    return events, left_out


def unplaced_words(count: int) -> str:
    """The end of the one log line of a calendar file whose rounds have no place."""
    if count == 1:
        return "1 round without a place is listed but not on the map"
    return f"{count} rounds without a place are listed but not on the map"


def _write_beside(path: Path, data: bytes) -> None:
    """Written beside the old file, then swapped in."""
    path.parent.mkdir(parents=True, exist_ok=True)
    spare = path.with_name(path.name + ".tmp")
    spare.write_bytes(data)
    os.replace(spare, path)


class SportsTimes(RaceSource):
    id, label = "sportstimes", "Race calendars (f1calendar.com)"
    credit, link = "f1calendar.com", LINK
    credit_detail = ("Race calendars: f1calendar.com data (github.com/sportstimes/f1), MIT licence, "
                     "Copyright (c) 2021 Andrew Yates, Si Jobling, Andy Higgs. Published schedules, "
                     "read once a day.")
    hosts = (HOST,)
    period = DAY

    def __init__(self, folder: Path, base: str = BASE, folders=FOLDERS, fixes=None, circuits=None):
        super().__init__()
        self.folder = folder                # <data folder>/races
        self.base = base
        self.folders = tuple(folders)
        self.fixes = fixes or (lambda: {})  # the corrections of circuits.json, asked afresh
        # ... and its circuits, for a round with no point of its own (asked afresh too).
        self.circuits = circuits or (lambda: ())
        # key "<folder>-<year>" -> {"etag", "at", "missing"}; and the file's bytes as kept.
        self.files: dict[str, dict] = {}
        self.bodies: dict[str, bytes] = {}
        self.left_out: dict[str, list[str]] = {}
        self._events: dict[str, list[Event]] = {}
        self._loaded = False
        self.trouble_files: set[str] = set()
        self._now = 0.0                     # the last moment it was opened or asked

    # ------------------------------------------------------------- the disk

    @property
    def calendars(self) -> Path:
        return self.folder / "calendars"

    @property
    def fetched_path(self) -> Path:
        return self.folder / "fetched.json"

    def _load(self) -> None:
        """What is kept in the data folder, read once: a file or a note that
        cannot be read is ignored (the file is then asked again)."""
        self._loaded = True
        try:
            raw = json.loads(self.fetched_path.read_bytes().decode("utf-8"))
        except FileNotFoundError:
            return
        except (OSError, ValueError, UnicodeDecodeError, RecursionError) as error:
            log.warning("races/fetched.json could not be read (%s): asking every calendar again",
                        type(error).__name__)
            return
        files = raw.get("files") if isinstance(raw, dict) and raw.get("version") == FETCHED_VERSION else None
        if not isinstance(files, dict):
            return
        for key, note in list(files.items())[:64]:
            if not isinstance(key, str) or not _KEY.match(key) or not isinstance(note, dict):
                continue
            at, missing, etag = note.get("at"), note.get("missing"), note.get("etag")
            if not finite(at) or not isinstance(missing, bool) or not (etag is None or isinstance(etag, str)):
                continue
            folder, year = key.rsplit("-", 1)
            if folder not in self.folders:
                continue
            if missing:
                self.files[key] = {"etag": None, "at": float(at), "missing": True}
                continue
            try:
                body = (self.calendars / f"{key}.json").read_bytes()
                if len(body) > MAX_BYTES:
                    raise ValueError("too large")
                events, left_out = read_file(body, folder, int(year), float(at), self.fixes(), self.circuits())
            except (OSError, ValueError, SourceError) as error:
                log.warning("the kept race calendar %s could not be read (%s): asking for it again",
                            key, type(error).__name__ if not isinstance(error, SourceError) else error)
                continue
            self.files[key] = {"etag": etag, "at": float(at), "missing": False}
            self.bodies[key] = body
            self._events[key] = events
            self.left_out[key] = left_out
        if self.files:
            self.answered = max(note["at"] for note in self.files.values())

    def _save_notes(self) -> None:
        notes = {"version": FETCHED_VERSION, "files": {key: dict(note) for key, note in sorted(self.files.items())}}
        try:
            _write_beside(self.fetched_path, json.dumps(notes, indent=1).encode("utf-8"))
        except OSError as error:
            log.warning("races/fetched.json could not be written (%s)", type(error).__name__)

    # ------------------------------------------------------------ the pacing

    def wanted(self, now: float) -> list[str]:
        """The files of this year and next year (UTC), "<folder>-<year>"."""
        year = datetime.fromtimestamp(now, timezone.utc).year
        return [f"{folder}-{when}" for when in (year, year + 1) for folder in self.folders]

    def _due(self, now: float) -> list[str]:
        return [key for key in self.wanted(now)
                if key not in self.files or self.files[key]["at"] + self.period <= now]

    def opened(self, now: float) -> None:
        self._now = now
        if not self._loaded:
            self._load()
        self._plan(now)

    def _plan(self, now: float) -> None:
        """When it wants to be asked next: the first file due, unless it is
        backing off after a failure."""
        if self.failures:
            return                          # note_failure set next_at
        notes = [self.files.get(key) for key in self.wanted(now)]
        self.next_at = min((note["at"] + self.period if note else now) for note in notes)

    # ------------------------------------------------------------- a round

    async def fetch(self, fetcher, now: float) -> None:
        """Ask every file that is due, one at a time. The round ends at the
        first 429, 503 or server that cannot be reached; any other trouble
        with one file costs that file only. Raises SourceError when any
        file failed (the source then backs off)."""
        self._now = now
        if not self._loaded:
            self._load()
        failed: list[tuple[str, Exception]] = []
        for key in self._due(now):
            try:
                await self._ask(fetcher, key, now)
                self.trouble_files.discard(key)
            except SourceError as error:
                failed.append((key, error))
                self.trouble_files.add(key)
                log.warning("race calendar %s: %s", key, error)
                if isinstance(error, Busy) or getattr(error, "unreachable", False):
                    break
        self._forget_old(now)
        self._save_notes()
        if failed:
            key, error = failed[0]
            raised = error if isinstance(error, Busy) else SourceError(str(error))
            raised.key = key
            raise raised
        self.remark = self._remark()

    async def _ask(self, fetcher, key: str, now: float) -> None:
        folder, year = key.rsplit("-", 1)
        note = self.files.get(key)
        etag = note.get("etag") if note and not note.get("missing") and key in self.bodies else None
        try:
            answer = await fetcher.get(f"{self.base}/{folder}/{year}.json", self.hosts, etag=etag,
                                       max_bytes=MAX_BYTES, accept="application/json")
        except SourceError as error:
            if getattr(error, "status", None) == 404 and key not in self.bodies:
                # Normal: the file does not exist (yet). Asked again tomorrow.
                self.files[key] = {"etag": None, "at": now, "missing": True}
                self._drop(key)
                return
            if getattr(error, "status", None) == 404:
                # A file read before is "not found" now: the service or its
                # folders changed, or it failed for a while. The kept copy stays
                # in use (the source says `stale`) and is asked again after the
                # usual back-off.
                raise SourceError(f"the {key} calendar is no longer found (HTTP 404)") from None
            raise
        if not answer.changed:
            self.files[key] = {"etag": etag, "at": now, "missing": False}
            self._events[key] = [_reread(event, now) for event in self._events.get(key, [])]
            return
        events, left_out = read_file(answer.body, folder, int(year), now, self.fixes(), self.circuits())
        try:
            _write_beside(self.calendars / f"{key}.json", answer.body)
        except OSError as error:
            log.warning("race calendar %s could not be kept (%s)", key, type(error).__name__)
        self.files[key] = {"etag": answer.etag, "at": now, "missing": False}
        self.bodies[key] = answer.body
        self._events[key] = events
        self.left_out[key] = left_out
        for line in left_out:
            log.info("race calendar: left out %s", line)

    def _drop(self, key: str) -> None:
        self.bodies.pop(key, None)
        self._events.pop(key, None)
        self.left_out.pop(key, None)
        try:
            (self.calendars / f"{key}.json").unlink(missing_ok=True)
        except OSError:
            pass

    def _forget_old(self, now: float) -> None:
        """A year that is no longer this year or next year is let go."""
        wanted = set(self.wanted(now))
        for key in [key for key in self.files if key not in wanted]:
            self.files.pop(key)
            self._drop(key)

    def refix(self) -> None:
        """The corrections changed (circuits.json was read again): the files
        kept are read again with them. Nobody is asked."""
        for key, body in list(self.bodies.items()):
            folder, year = key.rsplit("-", 1)
            try:
                self._events[key], self.left_out[key] = read_file(
                    body, folder, int(year), self.files[key]["at"], self.fixes(), self.circuits())
            except SourceError:
                pass

    def _remark(self) -> str:
        lines = [line for key in sorted(self.left_out) for line in self.left_out[key]]
        if not lines:
            return ""
        shown = "; ".join(lines[:3])
        more = f" and {len(lines) - 3} more" if len(lines) > 3 else ""
        return f"Left out: {shown}{more}"

    # ---------------------------------------------------------- what it holds

    def succeeded(self, now: float) -> None:
        super().succeeded(now)
        self._plan(now)                     # the first file due again, not simply a day from now

    def events(self) -> list[Event]:
        return [event for key in sorted(self._events) for event in self._events[key]]

    def holds(self) -> bool:
        """Is a calendar file in use (one read now or kept from before)?"""
        return bool(self.bodies)

    def in_hand(self) -> bool:
        """Has every file of this year and next year been answered (or kept)?"""
        return all(key in self.files for key in self.wanted(self._now))

    def read_on(self) -> str | None:
        """The UTC day the newest file in use was read, for the `stale` line."""
        held = [note["at"] for key, note in self.files.items() if key in self.bodies]
        if not held:
            return None
        return _day_words(max(held))


def _day_words(seconds: float) -> str:
    on = datetime.fromtimestamp(seconds, timezone.utc)
    return f"{on.day} {on:%b %Y}"


def _reread(event: Event, now: float) -> Event:
    """The same event, answered again ("not modified") at `now`."""
    return replace(event, read_at=now)
