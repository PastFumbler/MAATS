"""The result of an F1 race or sprint once it has finished: the Jolpica F1
API (api.jolpi.ca), the successor of the Ergast API (docs/ARCHITECTURE.md,
"Live race standings").

No key, no sign-up. Its terms (github.com/jolpica/jolpica-f1, TERMS.md)
make it free for non-commercial use, the data under CC BY-NC-SA 4.0; its
robots.txt allows every path. Its rate limits are 4 questions a second and
500 an hour without a key; it tells callers to keep an answer 10 minutes.
It has no live timing: it is asked only after a race or sprint of the
calendar's F1 rounds has ended, every 10 minutes until the result is in
(hourly once the race ended 6 hours ago), and never again for that race.

    https://api.jolpi.ca/ergast/f1/<year>/races/?format=json              the season's races
    https://api.jolpi.ca/ergast/f1/<year>/<round>/results/?format=json   the race
    https://api.jolpi.ca/ergast/f1/<year>/<round>/sprint/?format=json    the sprint

The calendar and Jolpica may number a season's rounds differently (after a
race is called off, say), so the round is found by its DAY: the season's
list of races is asked for once (kept in memory a day, or an hour when a
race could not be found in it), and the round is the one whose race falls
on the calendar's days (one day either side). No race on those days: the
source's status says so, naming the race. The answer's own season, round
and day are checked again, or it is not taken.
"""

import json
import re
from datetime import date, timedelta

from ..cameras.base import SourceError
from .base import plain
from .standings import ROWS_MOST, StandingsSource

BASE = "https://api.jolpi.ca/ergast/f1"
LICENCE_LINK = "https://creativecommons.org/licenses/by-nc-sa/4.0/"
MAX_BYTES = 256 * 1024
SEASON_FOR = 24 * 3600.0            # a season's list of races is asked for again after a day...
SEASON_MISSED_FOR = 3600.0          # ...or after an hour, when a race could not be found in it
SEASON_ROUNDS_MOST = 100
_ID = re.compile(r"^r:sportstimes:f1-(\d{4})-(\d{1,2})$")
_LAPS = re.compile(r"^\d{1,4}$")
_TIME = re.compile(r"^[+]?[0-9:.]{1,16}$")
SESSIONS = {"Race": ("results", "Results"), "Sprint": ("sprint", "SprintResults")}


def _int(value) -> int | None:
    if isinstance(value, str) and _LAPS.match(value):
        return int(value)
    return None


def row_from(raw) -> dict | None:
    """One Jolpica result as a raw row (standings.row_of reads it once more); None when it is not one."""
    if not isinstance(raw, dict):
        return None
    driver = raw.get("Driver") if isinstance(raw.get("Driver"), dict) else {}
    team = raw.get("Constructor") if isinstance(raw.get("Constructor"), dict) else {}
    given, family = plain(driver.get("givenName"), 40), plain(driver.get("familyName"), 40)
    name = " ".join(part for part in (given, family) if part)
    status = plain(raw.get("status"), 24)
    timed = raw.get("Time") if isinstance(raw.get("Time"), dict) else {}
    clock = timed.get("time") if isinstance(timed.get("time"), str) and _TIME.match(timed["time"]) else None
    return {"pos": _int(raw.get("position")), "number": raw.get("number"), "driver": name or None,
            "team": team.get("name"), "gap": clock or (status if status and status != "Finished" else None),
            "laps": _int(raw.get("laps")),
            "status": None if status in (None, "Finished", "Lapped") or (status or "").startswith("+") else status}


def _days(first_day: str, last_day: str) -> tuple[date, date]:
    """The calendar's days, one day either side."""
    return date.fromisoformat(first_day) - timedelta(days=1), date.fromisoformat(last_day) + timedelta(days=1)


def read_season(body: bytes, year: int) -> list[tuple[int, date]]:
    """Every race of the season in Jolpica's list, as (its round, its day); a
    race that cannot be read is left out. Raises SourceError when the answer
    is not the shape the API gives."""
    try:
        answer = json.loads(body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise SourceError("its list of races could not be read") from None
    table = answer.get("MRData", {}).get("RaceTable") if isinstance(answer, dict) else None
    if not isinstance(table, dict) or not isinstance(table.get("Races"), list):
        raise SourceError("its list of races could not be read")
    rounds = []
    for race in table["Races"][:SEASON_ROUNDS_MOST]:
        if not isinstance(race, dict) or str(race.get("season")) != str(year):
            continue
        number = _int(race.get("round"))
        try:
            held = date.fromisoformat(str(race.get("date")))
        except ValueError:
            continue
        if number:
            rounds.append((number, held))
    return rounds


def round_on(rounds: list[tuple[int, date]], first_day: str, last_day: str) -> int | None:
    """Jolpica's round of the race held on the calendar's days (one day
    either side), or None when no race of the list is."""
    first, last = _days(first_day, last_day)
    on = [(number, held) for number, held in rounds if first <= held <= last]
    if not on:
        return None
    # Two races on those days (never seen): the one nearest the calendar's last day.
    end = date.fromisoformat(last_day)
    return min(on, key=lambda one: abs((end - one[1]).days))[0]


def read_result(body: bytes, year: int, number: int, first_day: str, last_day: str, kind: str) -> dict | None:
    """The TABLE of a final result, or None when it is not in yet. Raises
    SourceError when the answer is not the shape the API gives."""
    try:
        answer = json.loads(body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise SourceError("its answer could not be read") from None
    table = answer.get("MRData", {}).get("RaceTable") if isinstance(answer, dict) else None
    if not isinstance(table, dict) or not isinstance(table.get("Races"), list):
        raise SourceError("its answer could not be read")
    if not table["Races"]:
        return None                                 # not published yet
    race = table["Races"][0]
    if not isinstance(race, dict) or str(race.get("season")) != str(year) or str(race.get("round")) != str(number):
        raise SourceError("it answered for another race")
    try:
        held = date.fromisoformat(str(race.get("date")))
    except ValueError:
        raise SourceError("its answer could not be read") from None
    first, last = _days(first_day, last_day)
    if not first <= held <= last:
        raise SourceError("its race is not on the calendar's days")
    results = race.get(SESSIONS[kind][1])
    if not isinstance(results, list) or not results:
        return None
    rows = [row for row in (row_from(raw) for raw in results[:ROWS_MOST * 2]) if row is not None]
    laps = max((row["laps"] for row in rows if row["laps"] is not None), default=None)
    for row in rows:
        # A car laps down: its time is not a gap to the winner ("Lapped", "+25.512"), so "+1 Lap".
        down = laps - row["laps"] if laps is not None and row["laps"] is not None else 0
        if down > 0 and row["status"] is None:
            row["gap"] = f"+{down} Lap" if down == 1 else f"+{down} Laps"
    return {"kind": "final", "laps": laps, "rows": rows}


class JolpicaResults(StandingsSource):
    id, label = "jolpica-f1", "F1 results (Jolpica F1 API)"
    credit = "Jolpica F1 API"
    link = "https://github.com/jolpica/jolpica-f1"
    credit_detail = ("F1 race and sprint results: Jolpica F1 API (api.jolpi.ca), the data under the "
                     "CC BY-NC-SA 4.0 licence, used without charge and not for sale; the gaps of lapped "
                     "cars are shown as laps. Asked only after a race has finished.")
    # The line under a result: "Result: Jolpica F1 API (CC BY-NC-SA 4.0); gaps of lapped cars shown as laps",
    # the source and the licence each a link. The licence asks for its address and for changes to be said.
    table_credit = "Result: Jolpica F1 API"
    licence = "CC BY-NC-SA 4.0"
    licence_link = LICENCE_LINK
    changes = "gaps of lapped cars shown as laps"
    hosts = ("api.jolpi.ca",)
    live = False                    # no live timing that may be shown here
    results = True
    idle_detail = "Asked only after an F1 race or sprint has finished"

    def __init__(self, base: str = BASE):
        super().__init__()
        self.base = base
        self._seasons: dict[int, tuple[float, list[tuple[int, date]]]] = {}   # year -> (when read, its rounds)
        self.season_requests = 0    # the seasons' lists asked for (for the tests)

    def serves(self, series: str, source_id: str) -> bool:
        return series == "f1" and source_id == "sportstimes"

    async def _season(self, fetcher, year: int, now: float, missed: bool = False) -> list[tuple[int, date]]:
        """The season's rounds: from memory while fresh enough, else asked for
        (through the same polite queue as every other question)."""
        held = self._seasons.get(year)
        if held is not None and 0 <= now - held[0] < (SEASON_MISSED_FOR if missed else SEASON_FOR):
            return held[1]
        self.season_requests += 1
        url = f"{self.base}/{year}/races/?format=json&limit={SEASON_ROUNDS_MOST}"
        answer = await fetcher.get(url, self.hosts, max_bytes=MAX_BYTES, accept="application/json")
        rounds = read_season(answer.body, year)
        self._seasons[year] = (now, rounds)
        for old in [one for one in self._seasons if one < year - 1]:
            del self._seasons[old]
        return rounds

    async def ask(self, fetcher, race: dict, session: dict, mode: str, now: float) -> dict | None:
        found = _ID.match(race["id"])
        if mode != "result" or found is None or session["name"] not in SESSIONS:
            return None
        year = int(found.group(1))
        number = round_on(await self._season(fetcher, year, now), race["first_day"], race["last_day"])
        if number is None:
            # Perhaps the list changed since it was read (a race moved or added): read again, at most hourly.
            number = round_on(await self._season(fetcher, year, now, missed=True), race["first_day"], race["last_day"])
        if number is None:
            name = plain(race.get("name"), 60) or race["id"]
            raise SourceError(f"its {year} list has no race on the days of {name}")
        url = f"{self.base}/{year}/{number}/{SESSIONS[session['name']][0]}/?format=json&limit={ROWS_MOST}"
        answer = await fetcher.get(url, self.hosts, max_bytes=MAX_BYTES, accept="application/json")
        return read_result(answer.body, year, number, race["first_day"], race["last_day"], session["name"])
