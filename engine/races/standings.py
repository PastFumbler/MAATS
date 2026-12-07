"""Live standings and the latest result of a race (docs/ARCHITECTURE.md,
"Live race standings"): held in memory only, asked for only while the Races
layer is on, and only for a race that is on now (live standings, every few
seconds, where a source may be read for them) or has just finished (its
result, until it is in, then never again).

    keeper = Standings([JolpicaResults()])     # the sources (fake.FakeStandings for --source fake)
    keeper.timing(series, source_id)           # "live" | "result" | "none": what a race card can show
    keeper.start(store)                        # the races store came on: its races are looked at
    keeper.listing()                           # GET /api/races/standings
    keeper.message()                           # the websocket message "standings"
    keeper.status(running)                     # one entry per source that has one
    await keeper.stop()                        # the layer went off: no more questions

A source:

    class Somewhere(StandingsSource):
        id = "somewhere"                       # its status entry
        label, credit, link, credit_detail     # as every source
        table_credit = "Timing: Somewhere"     # the line under its tables
        licence, licence_link, changes         # optional: its data's licence, where it is written, what was changed
        hosts = ("timing.example",)            # nothing else is ever asked
        live = False                           # True: standings while a session is on
        results = True                         # True: the result once a race has finished
        def serves(self, series, source_id) -> bool   # the races it can answer for
        async def ask(self, fetcher, race, session, mode, now) -> dict | None

`ask` returns a TABLE {"kind": "live|final", "laps": n | None, "rows": [raw
row, ...]} or None when there is nothing yet (a result not published yet).
The rows are read here, one at a time (`rows_of`): a row that cannot be
read is left out, never the whole answer. `ask` raises SourceError when it
failed: the source then waits, longer each time, and after a 429 or 503 at
least as long as the service asked (`failed`). The pacing lives on the
source object, so switching the layer off and on brings no question forward.
"""

import asyncio
import logging
import re
import time

from ..cameras.base import Busy, SourceError
from ..news.store import FIRST_RETRY, MAX_RETRY, _minutes
from .base import DONE_FOR, plain

log = logging.getLogger(__name__)

TICK_SECONDS = 1.0                  # the races are looked at this often
LIVE_SECONDS = 5.0                  # a live table is asked for at most this often
RESULT_SECONDS = 600.0              # a result not yet in: asked again after this long...
RESULT_LATE_SECONDS = 3600.0        # ...and after this long once the race ended RESULT_SOON ago
RESULT_SOON = 6 * 3600.0
RESULT_FOR = DONE_FOR               # a result is looked for, and kept, while the race is "done"
LIVE_RETRY_FIRST = 30.0             # a live source that failed: 30 s, doubling...
LIVE_RETRY_MOST = 900.0             # ...up to 15 minutes
FAILURES_MOST = 1000                # failures in a row are counted up to here

ROWS_MOST = 60
DRIVER_MOST = 48
TEAM_MOST = 48
GAP_MOST = 20
STATUS_MOST = 24
_NUMBER = re.compile(r"^[0-9A-Za-z]{1,4}$")
KINDS = ("live", "final", "ended")


def _count(value, most: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 0 <= value <= most else None


def row_of(raw) -> dict | None:
    """One row as the window gets it: {"pos", "number", "driver", "team",
    "gap", "laps", "status"}; None when it cannot be one (no position from 1
    to 99, or no driver). Every word is plain text, cut to length."""
    if not isinstance(raw, dict):
        return None
    pos = _count(raw.get("pos"), 99)
    driver = plain(raw.get("driver"), DRIVER_MOST)
    if not pos or driver is None:
        return None
    number = raw.get("number")
    return {"pos": pos, "number": number if isinstance(number, str) and _NUMBER.match(number) else None,
            "driver": driver, "team": plain(raw.get("team"), TEAM_MOST), "gap": plain(raw.get("gap"), GAP_MOST),
            "laps": _count(raw.get("laps"), 2000), "status": plain(raw.get("status"), STATUS_MOST)}


def rows_of(raws) -> tuple[list[dict], int]:
    """The rows that can be read, in order of position, each position once,
    at most ROWS_MOST; and how many were left out."""
    if not isinstance(raws, list):
        return [], 0
    rows, seen, left_out = [], set(), 0
    for raw in raws[:ROWS_MOST * 2]:
        row = row_of(raw)
        if row is None or row["pos"] in seen:
            left_out += 1
            continue
        seen.add(row["pos"])
        rows.append(row)
    left_out += max(0, len(raws) - ROWS_MOST * 2)
    rows.sort(key=lambda row: row["pos"])
    return rows[:ROWS_MOST], left_out + max(0, len(rows) - ROWS_MOST)


def session_end(session: dict) -> float:
    return session["start"] + session["minutes"] * 60.0


def _last_ended(race: dict, now: float) -> dict | None:
    """The race's latest session of kind "race" that has ended, or None."""
    ended = [one for one in race["sessions"] if one["kind"] == "race" and session_end(one) <= now]
    return max(ended, key=lambda one: one["start"]) if ended else None


class StandingsSource:
    id: str
    label: str
    kind = "races"
    credit = ""                     # short
    link = ""
    credit_detail = ""              # the full wording, for the credits panel
    table_credit = ""               # the line under a table, ready to show
    licence = ""                    # the data's licence, named after the line ("CC BY-NC-SA 4.0")...
    licence_link = ""               # ...linked to where it is written out (https only)
    changes = ""                    # what this app changed in the data, said after the licence
    hosts: tuple[str, ...] = ()
    live = False
    results = True
    listed = True                   # has a status entry
    idle_detail = ""                # its status line while nothing is asked of it

    def __init__(self):
        self.next_at = 0.0          # not asked before this moment (Unix seconds)
        self.failures = 0
        self.problem = ""
        self.detail = ""
        self.answered: float | None = None
        self.requests = 0           # questions ever asked (for the tests)

    def serves(self, series: str, source_id: str) -> bool:
        return False

    async def ask(self, fetcher, race: dict, session: dict, mode: str, now: float) -> dict | None:
        raise NotImplementedError

    def every(self, mode: str, since_end: float) -> float:
        """How long until the same table is asked for again."""
        if mode == "live":
            return LIVE_SECONDS
        return RESULT_SECONDS if since_end < RESULT_SOON else RESULT_LATE_SECONDS

    def succeeded(self, now: float) -> None:
        self.failures = 0
        self.problem = ""
        self.detail = ""
        self.answered = now

    def failed(self, error, now: float, mode: str) -> float:
        """Take note of a failed question; the pause until the next one."""
        self.failures = min(self.failures + 1, FAILURES_MOST)
        first, most = (LIVE_RETRY_FIRST, LIVE_RETRY_MOST) if mode == "live" else (FIRST_RETRY, MAX_RETRY)
        try:
            # (The power is held down: after a thousand failures in a row it would overflow.)
            pause = min(first * 2 ** min(self.failures - 1, 20), most)
            if isinstance(error, Busy):
                pause = max(pause, error.retry_after)
            pause = float(pause)
        except (ArithmeticError, TypeError, ValueError):
            pause = most
        # Always set, or the source would be asked again at the next look, every second.
        self.next_at = now + pause
        self.problem = str(error)
        self.detail = f"{self.credit or self.label}: {error}; trying again in {_minutes(pause)}"
        return pause


def _shown(record: dict) -> tuple:
    """What a window can see of a table, less the moment it was read."""
    return record["session"], record["kind"], record["laps"], record["rows"]


class Standings:
    def __init__(self, sources=(), clock=time.time):
        self.sources = list(sources)
        self._clock = clock
        self._store = None
        self._task: asyncio.Task | None = None
        self._held: dict[str, dict] = {}            # race id -> STANDINGS
        self._final: dict[str, str] = {}            # race id -> the session whose result is held
        self._due: dict[tuple[str, str, str], float] = {}   # (source, race, session) -> not before
        self.rev = 0
        self.on_change = None
        self.asked: list[tuple[str, str, str]] = []  # (source id, race id, mode): for the tests

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    def timing(self, series: str, source_id: str) -> str:
        """What a race card can show for a race of this series from this calendar source."""
        serving = [source for source in self.sources if source.serves(series, source_id)]
        if any(source.live for source in serving):
            return "live"
        return "result" if any(source.results for source in serving) else "none"

    def start(self, store) -> None:
        """The Races layer came on (called by the races store, after its own start)."""
        if self._task is not None:
            return
        self._store = store
        self.rev += 1
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._store = None

    def standings(self) -> list[dict]:
        if not self.running:
            return []
        return [dict(self._held[race_id]) for race_id in sorted(self._held)]

    def listing(self) -> dict:
        if not self.running:
            return {"on": False, "rev": 0, "standings": []}
        return {"on": True, "rev": self.rev, "standings": self.standings()}

    def message(self) -> dict:
        if not self.running:
            return {"t": "standings", "rev": 0, "standings": []}
        return {"t": "standings", "rev": self.rev, "standings": self.standings()}

    def status(self, running: bool) -> list[dict]:
        now = self._clock()
        entries = []
        for source in self.sources:
            if not source.listed:
                continue
            if not running:
                state, detail = "off", ""
            elif source.problem:
                held = any(record["source_id"] == source.id for record in self._held.values())
                state, detail = ("stale" if held else "error"), source.detail or source.problem
            else:
                state, detail = "live", "" if source.answered is not None else source.idle_detail
            entry = {
                "id": source.id, "label": source.label, "kind": source.kind, "state": state, "detail": detail,
                "count": sum(1 for record in self._held.values() if record["source_id"] == source.id)
                if running else 0,
                "age": int(now - source.answered) if running and source.answered is not None else None,
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_detail,
            }
            if source.licence:
                # The credits panel names the licence and links it (CC BY-NC-SA asks for its address).
                entry["licence"] = source.licence
                entry["licence_link"] = source.licence_link if source.licence_link.startswith("https://") else None
            entries.append(entry)
        return entries

    async def step(self) -> None:
        """One look at the races: what is no longer wanted goes, what is due is asked."""
        if self._store is None:
            return
        now = self._clock()
        races = self._store.races()
        self._prune(races, now)
        for source, race, session, mode in self._wanted(races, now):
            key = (source.id, race["id"], session["name"])
            if source.next_at > now or self._due.get(key, 0.0) > now:
                continue
            await self._ask(source, race, session, mode, key)
            now = self._clock()

    # ---------------------------------------------------------------- inside

    def _source_for(self, race: dict):
        return next((source for source in self.sources
                     if source.serves(race["series"], race["source_id"])), None)

    def _wanted(self, races: list[dict], now: float) -> list[tuple]:
        """(source, race, session, "live" | "result") for every race that wants asking about."""
        wanted = []
        for race in races:
            if race["status"] == "cancelled":
                continue
            source = self._source_for(race)
            if source is None:
                continue
            if race["state"] == "now" and source.live and race["on_now"]:
                session = next((one for one in reversed(race["sessions"]) if one["name"] == race["on_now"]), None)
                if session is not None:
                    wanted.append((source, race, session, "live"))
                    continue
            if not source.results:
                continue
            session = _last_ended(race, now)
            if session is None:
                continue
            if self._final.get(race["id"]) == session["name"] or now - session_end(session) > RESULT_FOR:
                continue
            wanted.append((source, race, session, "result"))
        return wanted

    def _prune(self, races: list[dict], now: float) -> None:
        """A race that left the list takes its table with it, and so does one
        whose last race ended more than RESULT_FOR ago; a live table whose
        session is no longer on is marked "ended" until the result comes."""
        by_id = {race["id"]: race for race in races}
        changed = False
        for race_id in list(self._held):
            race = by_id.get(race_id)
            record = self._held[race_id]
            last = _last_ended(race, now) if race is not None else None
            if race is None or race["status"] == "cancelled" or (
                    record["kind"] != "live" and last is not None and now - session_end(last) > RESULT_FOR):
                del self._held[race_id]
                self._final.pop(race_id, None)
                changed = True
            elif record["kind"] == "live" and race["on_now"] != record["session"]:
                self._held[race_id] = {**record, "kind": "ended"}
                changed = True
        for race_id in list(self._final):
            if race_id not in by_id:
                del self._final[race_id]
        # When each table may next be asked for: only for the races still in the list.
        for key in list(self._due):
            if key[1] not in by_id:
                del self._due[key]
        if changed:
            self._changed()

    async def _ask(self, source: StandingsSource, race: dict, session: dict, mode: str, key: tuple) -> None:
        self.asked.append((source.id, race["id"], mode))
        del self.asked[:-200]
        source.requests += 1
        try:
            table = await source.ask(self._store.fetcher, race, session, mode, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("standings source %s failed", source.id)
                error = SourceError("its answer could not be read")
            pause = source.failed(error, self._clock(), mode)
            log.warning("standings source %s failed: %s (next try in %d s)", source.id, error, pause)
            return
        now = self._clock()
        source.succeeded(now)
        self._due[key] = now + source.every(mode, now - session_end(session))
        record = self._record(source, race, session, table, now)
        if record is None:
            return
        if record["kind"] == "final":
            self._final[race["id"]] = session["name"]
            self._due.pop(key, None)
        old = self._held.get(race["id"])
        self._held[race["id"]] = record
        if old is None or _shown(old) != _shown(record) or old["updated"] != record["updated"]:
            self._changed()

    def _record(self, source, race: dict, session: dict, table, now: float) -> dict | None:
        """The STANDINGS of the contract, from what a source answered; None when there is nothing to show."""
        if not isinstance(table, dict) or table.get("kind") not in ("live", "final"):
            return None
        rows, left_out = rows_of(table.get("rows"))
        if left_out:
            log.info("standings %s for %s: %d rows could not be read and were left out", source.id, race["id"], left_out)
        if not rows:
            return None
        return {"race": race["id"], "session": plain(session["name"], 40) or "Race", "kind": table["kind"],
                "laps": _count(table.get("laps"), 2000), "rows": rows, "updated": now,
                "source_id": source.id, "credit": source.table_credit,
                "credit_link": source.link if source.link.startswith("https://") else None,
                "licence": source.licence,
                "licence_link": source.licence_link if source.licence_link.startswith("https://") else None,
                "changes": source.changes}

    def _changed(self) -> None:
        self.rev += 1
        if self.on_change is not None:
            try:
                self.on_change()
            except Exception:
                log.exception("the standings' on_change failed")

    async def _run(self) -> None:
        try:
            while True:
                try:
                    await self.step()
                except asyncio.CancelledError:
                    raise
                except Exception:
                    log.exception("the race standings stumbled; looking again shortly")
                await asyncio.sleep(TICK_SECONDS)
        except asyncio.CancelledError:
            raise
