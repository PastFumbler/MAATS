"""The past of each market figure, for the chart a figure's card opens
(docs/ARCHITECTURE.md, "Markets", "History and the chart").

    history = History(store, folder)      # made by make_markets with --source live
    status, answer = await history.answer("brent", "1y")    # GET /api/markets/history/brent?range=1y
    await history.stop()                  # the engine is closing

The history comes from the SAME three services as the figures, through the
SAME polite queue (no key, no new host):

    eia-brent, eia-wti, eia-natgas,       the figure's own EIA page, the WHOLE page
    eia-diesel, eia-jet                   (read_all_prices in news/sources/oil.py)
    ecb-fx (the four exchange rates)      the ECB's eurofxref-hist.zip (read_ecb_history in fx.py);
                                          Frankfurter's time series only when the ECB cannot
                                          be reached at all, as for the figures
    fed-dollar (the dollar index)         the H.10 release's page of the daily broad index
                                          (read_daily_page in fed.py)

- Asked only when a chart asks, never at start nor when the layer comes on,
  and then at most once a day per file (a 304 counts as an answer). Two
  asks for one file at one moment (two exchange rates count as one file)
  make ONE request. After a failure: 15 minutes, doubling up to 6 hours,
  kept in memory only. The history joins the queue only while it fetches,
  so the layer going off does not cut a fetch half-way.
- Kept in the data folder, <data folder>\\markets\\history\\<file>.json,
  written beside and swapped in. This is the ONE thing of the markets that
  is written to disk; the ribbon's figures never are. Only the days from
  KEEP_DAYS before today on are kept.
- Everything a service sends is untrusted: plain digits only, inside the
  figure's band, a real day not after today, no lone jump (a point further
  than the figure's swing from each of its neighbours). If more than 5 % of
  a figure's points fail, or fewer than 20 are left, that figure's part of
  the answer is refused and the disk keeps what it had for it. The four
  exchange rates come in one file: each is judged on its own, so one rate
  refused does not cost the other three; the file counts as refused only
  when no rate passes.
- The figure on the ribbon is laid over the history (its value and its
  previous value, on their days), and days after it are left out, so that
  the chart ends exactly where the card does, with the same credit.
- When a ribbon round receives a whole EIA page, the page is handed over
  here (_take_page). For a figure whose history is already kept, it is read
  as if the history had asked. For one whose history is not kept yet, the
  page is only held in memory (Kept.offered), and the first chart of that
  figure the same day reads it instead of asking EIA. Neither asks anybody;
  only the first chart makes a file.
- The dollar index's fallback: when the Fed's page does not answer (or
  answers something that is not its table) and no download of it is kept,
  the chart shows the days Planeteer - MAATS has seen itself, and says so.
  Those days are the ribbon's dollar-index figures, written into the file
  as each new one comes in (took), from the first time a dollar-index chart
  was opened on this PC; before that no file is made.
- No status entry, no `rev`, no message: the history's trouble is told in
  the chart only.
"""

import asyncio
import json
import logging
import math
import os
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from ..cameras.base import SourceError
from ..news.sources.oil import MAX_BYTES as EIA_MAX_BYTES
from ..news.sources.oil import read_all_prices, swung
from ..news.store import FIRST_RETRY, MAX_RETRY, _minutes
from . import fed, fx
from .base import BY_ID, Reading, Spec, date_words

log = logging.getLogger(__name__)

# The ranges a chart can ask for, in days counted back from the last day held.
RANGES = {"1m": 31, "3m": 92, "1y": 366, "5y": 1827}
DEFAULT_RANGE = "5y"
# Days kept, counted back from today (UTC): five years and a month, so that
# a figure that is some weeks behind (the dollar index is released once a
# week) still has a point on the first day of its 5-year range.
KEEP_DAYS = 1861
MAX_POINTS = 2000                   # per figure, the newest
FRESH_SECONDS = 24 * 3600.0         # a file is asked again only when this old
WAIT_SECONDS = 45.0                 # an ask waits this long for a fetch under way
MAX_DROPPED = 0.05                  # of an answer's points that may fail the checks
MIN_POINTS = 20                     # left after the checks, at least
FILE_MAX_BYTES = 1024 * 1024        # a file on disk larger than this is not read
VERSION = 1
# "fed-ddp": the Fed's Data Download Program, read until December 2026 (retired
# on 31 March 2027); a file kept from then is still read, and replaced at the
# next good answer of the page ("fed-page").
VIAS = ("eia-page", "ecb-file", "frankfurter", "fed-page", "fed-ddp", "seen")
DOWNLOADED = ("eia-page", "ecb-file", "frankfurter", "fed-page", "fed-ddp")

FILES = {
    "eia-brent": ("brent",), "eia-wti": ("wti",), "eia-natgas": ("natgas",),
    "eia-diesel": ("diesel",), "eia-jet": ("jet",),
    "ecb-fx": ("usd-eur", "usd-gbp", "usd-jpy", "usd-cny"),
    "fed-dollar": ("usd-index",),
}
FILE_OF = {figure_id: name for name, figures in FILES.items() for figure_id in figures}

NOTE_SEEN = ("Only the days Planeteer - MAATS has kept itself: the Federal Reserve's history "
             "download did not answer.")
NOTE_NONE = "No market sources are running, so there is no history."
STILL_FETCHING = "The history is still being fetched; try again in a moment"
REFUSED = "the history does not look like this figure's"


def range_days(range_name: str) -> int:
    return RANGES[range_name]


def _day(text) -> date | None:
    if not isinstance(text, str) or len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _value(spec: Spec, value) -> bool:
    return (isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
            and spec.low <= value <= spec.high)


def today_of(now: float) -> date:
    return datetime.fromtimestamp(now, timezone.utc).date()


def cut_off(today: date) -> date:
    """The oldest day kept."""
    return today - timedelta(days=KEEP_DAYS)


def believe(spec: Spec, rows, today: date) -> list[tuple[str, float]]:
    """The points of one figure from a service's rows [(day, value or None)],
    oldest first, one per day. A row whose day cannot be read, lies after
    today, or whose value is not a number this figure can be, is dropped;
    so is a lone jump: a point further than the figure's swing allows from
    each of its neighbours (_lone_jump). A second row for a day is not read.
    Days before the cut-off are not counted at all. Raises SourceError when
    more than MAX_DROPPED of the would-be points were dropped or fewer than
    MIN_POINTS are left: the answer does not look like this figure's."""
    oldest = cut_off(today)
    seen: set[date] = set()
    candidates: list[tuple[date, float]] = []
    dropped = 0
    for day_text, value in rows:
        day = _day(day_text)
        if day is None:
            dropped += 1
            continue
        if day < oldest or day in seen:
            continue
        seen.add(day)
        if day > today or not _value(spec, value):
            dropped += 1
            continue
        candidates.append((day, float(value)))
    candidates.sort()
    kept: list[tuple[str, float]] = []
    for index, (day, value) in enumerate(candidates):
        if _lone_jump(candidates, index, spec.swing):
            dropped += 1
            continue
        kept.append((day.isoformat(), value))
    if dropped > MAX_DROPPED * (len(kept) + dropped) or len(kept) < MIN_POINTS:
        raise SourceError(REFUSED)
    return kept[-MAX_POINTS:]


def believe_each(figure_ids, rows: dict, today: date) -> tuple[dict, list[str]]:
    """({figure: points}, [figures refused]) for the figures of one file
    whose rows come together (the four exchange rates), each judged on its
    own by believe(), the values kept to 8 places as the files keep the
    rates. Raises SourceError only when no figure passes."""
    series, refused = {}, []
    for figure_id in figure_ids:
        try:
            points = believe(BY_ID[figure_id], rows.get(figure_id, ()), today)
        except SourceError as failure:
            log.warning("the history of %s was refused: %s", figure_id, failure)
            refused.append(figure_id)
            continue
        series[figure_id] = [(day, round(value, 8)) for day, value in points]
    if not series:
        raise SourceError(REFUSED)
    return series, refused


def _lone_jump(candidates: list[tuple[date, float]], index: int, swing: float) -> bool:
    """Is this point further than the swing from EVERY one of its neighbours
    (the day before and the day after; at either end, the two nearest days
    on its one side)? Each point is judged by its own neighbours, never by
    a point kept before it, so one wrong value costs that value only: it
    cannot drag the check after it and make every later point look wrong.
    A move that lasts (two days or more at the new level) is kept."""
    value = candidates[index][1]
    before = [candidates[index - 1][1]] if index > 0 else []
    after = [candidates[index + 1][1]] if index + 1 < len(candidates) else []
    if not before:
        after = [one for _, one in candidates[index + 1:index + 3]]
    if not after:
        before = [one for _, one in candidates[max(0, index - 2):index]]
    neighbours = before + after
    return bool(neighbours) and all(swung(value, one, swing) for one in neighbours)


def answer_of(spec: Spec, range_name: str, points, today: date, *, via: str, checked: float | None,
              credit: str, credit_link: str | None, source: str, source_id: str,
              stale: bool = False, note: str | None = None, partial: bool = False) -> dict:
    """The HISTORY of the contract, from all the points held for the figure
    (oldest first, already ending on the figure's own day)."""
    first = points[0][0] if points else None
    last = points[-1][0] if points else None
    to = date.fromisoformat(last) if last else today
    since = to - timedelta(days=RANGES[range_name])
    start = since.isoformat()
    shown = [[day, round(value, spec.decimals + 2)] for day, value in points if day >= start]
    state = "none" if not shown else "partial" if partial or first > start else "ok"
    return {"id": spec.id, "range": range_name, "short": spec.short, "name": spec.name,
            "unit": spec.unit, "decimals": spec.decimals, "points": shown,
            "first": first, "last": last, "from": start, "to": to.isoformat(),
            "state": state, "stale": stale, "via": via, "checked": checked, "note": note,
            "credit": credit.replace("{date}", date_words(last or today.isoformat())),
            "credit_link": credit_link, "source": source, "source_id": source_id}


def on_show(spec: Spec, points, reading: Reading | None) -> list[tuple[str, float]]:
    """The points with the reading's two days answered as the ribbon shows
    them (rounded to the figure's places, as base.py rounds the FIGURE).
    Rounded only to decimals + 2, a rate such as 0.92114979 would become
    0.92115, which the window writes "0.9212" while the card says "0.9211".
    The file keeps the reading as it came (8 places)."""
    if reading is None:
        return list(points)
    shown = {reading.date: reading.value}
    if reading.previous is not None and reading.previous_date:
        shown[reading.previous_date] = reading.previous
    return [(day, round(float(shown[day]), spec.decimals) if day in shown else value) for day, value in points]


def error(message: str) -> dict:
    return {"error": message}


def _who(source) -> str:
    """The service's short name for a sentence: "ECB", not "ECB (recalculated)"."""
    return source.credit.split(" (")[0]


class Kept:
    """One history file: what is held in memory, and its pacing."""

    def __init__(self, name: str, figures: tuple[str, ...]):
        self.name, self.figures = name, figures
        self.series: dict[str, list[tuple[str, float]]] = {}
        self.via: str | None = None
        self.checked: float | None = None   # when its service last answered (a 304 counts)
        self.etag: str | None = None
        self.modified: str | None = None
        self.loaded = False                 # the disk has been looked at
        self.failures = 0
        self.retry_at = 0.0                 # not asked again before this moment (after a failure)
        self.problem = ""                   # why its last fetch failed; "" once it answered
        # The service did answer that fetch, but with nothing usable (not "could not reach").
        self.reached = False
        # (ECB only) the rates whose part of the last answer was refused while
        # the others were taken: memory only, until the next answer.
        self.refused: set[str] = set()
        self.task: asyncio.Task | None = None
        self.requests = 0                   # fetches ever started (for the tests)
        # (EIA only) the last whole page the ribbon received while no history
        # is kept, and when: memory only, read by the first chart instead of
        # asking EIA again (see _take_page).
        self.offered: tuple[object, float] | None = None

    def downloaded(self) -> bool:
        """Does it hold a history its service gave (not only the days seen)?"""
        return self.via in DOWNLOADED and bool(self.series)


class History:
    """The history of the live figures (see the top of this file)."""

    def __init__(self, store, folder: Path | None, clock=None):
        self.store = store
        self.folder = folder
        self._clock = clock or getattr(store, "_clock", None) or time.time
        self.files = {name: Kept(name, figures) for name, figures in FILES.items()}
        eia = self._source("eia-prices")
        if eia is not None and hasattr(eia, "hand_over"):
            eia.hand_over(self._take_page)

    # --------------------------------------------------------------- outside

    async def answer(self, figure_id: str, range_name: str) -> tuple[int, dict]:
        """(HTTP status, body) for GET /api/markets/history/<id>?range=..."""
        spec = BY_ID[figure_id]
        source, reading = self.store.holder(figure_id)
        if source is None:
            return 200, none_answer(spec, range_name, today_of(self._clock()))
        kept = self.files[FILE_OF[figure_id]]
        self._load(kept)
        still_fetching = False
        if self._due(kept, self._clock()):
            if kept.task is None:
                kept.task = asyncio.get_running_loop().create_task(self._fetch(kept))
            done, _ = await asyncio.wait([kept.task], timeout=WAIT_SECONDS)
            still_fetching = not done
        return self._reply(kept, spec, source, reading, range_name, still_fetching)

    async def stop(self) -> None:
        tasks = [kept.task for kept in self.files.values() if kept.task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def path_of(self, name: str) -> Path | None:
        return None if self.folder is None else self.folder / f"{name}.json"

    # ---------------------------------------------------------------- inside

    def _source(self, source_id: str):
        return next((source for source in self.store.sources if source.id == source_id), None)

    def _due(self, kept: Kept, now: float) -> bool:
        fresh = kept.checked is not None and now - kept.checked < FRESH_SECONDS
        return not fresh and now >= kept.retry_at

    def _reply(self, kept: Kept, spec: Spec, source, reading: Reading | None, range_name: str,
               still_fetching: bool) -> tuple[int, dict]:
        now = self._clock()
        today = today_of(now)
        seen_only = kept.name == "fed-dollar" and not kept.downloaded() and bool(kept.problem)
        if not kept.downloaded() and not seen_only:
            if still_fetching:
                return 503, error(STILL_FETCHING)
            return 502, error(self._failure_words(kept, spec, source, now))
        if not seen_only and not kept.series.get(spec.id):
            # A file downloaded, but without this figure (its part was refused):
            # the ribbon's two days alone are no history of a downloaded file.
            if still_fetching:
                return 503, error(STILL_FETCHING)
            return 502, error(self._failure_words(kept, spec, source, now))
        points = self._laid_over(kept, spec.id, reading, today, keep=True)
        if not points:
            return 502, error(self._failure_words(kept, spec, source, now))
        points = on_show(spec, points, reading)
        stale, note, via = False, None, kept.via or "seen"
        if seen_only:
            via, note = "seen", NOTE_SEEN
        elif still_fetching or kept.problem or spec.id in kept.refused:
            stale = True
            held = date_words(today_of(kept.checked).isoformat()) if kept.checked else "earlier"
            if still_fetching:
                note = (f"The newest history is still being fetched; this is the history kept on this PC "
                        f"from {held}.")
            elif spec.id in kept.refused:
                note = (f"{_who(source)} answered, but its newest history of {spec.short} did not look "
                        f"right; this is the older history kept on this PC.")
            elif kept.reached:
                note = (f"{_who(source)} answered, but its newest history could not be used "
                        f"({kept.problem}); this is the history kept on this PC from {held}.")
            else:
                note = (f"Could not reach {_who(source)} just now; this is the history kept on this PC "
                        f"from {held}.")
        elif kept.via == "frankfurter":
            note = fx.STANDBY_NOTE
        return 200, answer_of(spec, range_name, points, today, via=via, checked=kept.checked,
                              credit=source.figure_credit, credit_link=source.link_of(spec.id),
                              source=source.credit, source_id=source.id, stale=stale, note=note,
                              partial=seen_only)

    def _failure_words(self, kept: Kept, spec: Spec, source, now: float) -> str:
        if spec.id in kept.refused and not kept.problem:
            wait = max(0.0, (kept.checked or now) + FRESH_SECONDS - now)
            return (f"Could not use the history of {spec.short}: {_who(source)} answered, but {REFUSED}. "
                    f"Planeteer - MAATS asks again in {_minutes(wait)}.")
        if kept.problem:
            wait = max(0.0, kept.retry_at - now)
            if kept.reached:
                return (f"Could not use the history of {spec.short}: {_who(source)} answered, but "
                        f"{kept.problem}. Planeteer - MAATS asks again in {_minutes(wait)}.")
            return (f"Could not fetch the history of {spec.short}: {kept.problem}. "
                    f"Planeteer - MAATS tries again in {_minutes(wait)}.")
        return f"There is no history of {spec.short} at the moment."

    def _laid_over(self, kept: Kept, figure_id: str, reading: Reading | None, today: date,
                   keep: bool) -> list[tuple[str, float]]:
        """The points held with the ribbon's reading laid over them (on the
        same day the reading wins), without the days after the reading's.
        The days laid over are kept in the file too."""
        oldest = cut_off(today).isoformat()
        held = dict(kept.series.get(figure_id, ()))
        changed = False
        if reading is not None:
            for day, value in ((reading.date, reading.value), (reading.previous_date, reading.previous)):
                if _day(day) is None or value is None:
                    continue
                value = round(float(value), 8)          # as the files keep the exchange rates
                if held.get(day) is None or round(held[day], 8) != value:
                    held[day] = value
                    changed = True
        stored = sorted((day, value) for day, value in held.items()
                        if oldest <= day <= today.isoformat())[-MAX_POINTS:]
        if changed and keep:
            kept.series[figure_id] = stored
            if kept.via is None:
                kept.via = "seen"
            self._write(kept)
        if reading is None:
            return stored
        return [(day, value) for day, value in stored if day <= reading.date]

    # ---------------------------------------------------------------- asking

    async def _fetch(self, kept: Kept) -> None:
        """One fetch of one file. Never raises: a failure is noted on `kept`."""
        fetcher = self.store.fetcher
        fetcher.join(self)
        kept.requests += 1
        kept.reached = False
        try:
            try:
                await self._ask(kept, fetcher)
            except asyncio.CancelledError:
                raise
            except Exception as failure:
                if not isinstance(failure, SourceError):
                    log.exception("the history %s could not be read", kept.name)
                    failure = SourceError("its answer could not be read")
                kept.failures += 1
                pause = min(FIRST_RETRY * 2 ** (kept.failures - 1), MAX_RETRY)
                pause = max(pause, getattr(failure, "retry_after", 0.0) or 0.0)
                kept.retry_at = self._clock() + pause
                kept.problem = str(failure)
                log.warning("history %s failed: %s (next try in %d s)", kept.name, failure, pause)
            else:
                kept.failures, kept.retry_at, kept.problem = 0, 0.0, ""
        finally:
            kept.task = None
            await fetcher.leave(self)

    async def _ask(self, kept: Kept, fetcher) -> None:
        if kept.name.startswith("eia-"):
            await self._ask_eia(kept, fetcher)
        elif kept.name == "ecb-fx":
            await self._ask_ecb(kept, fetcher)
        else:
            await self._ask_fed(kept, fetcher)

    async def _ask_eia(self, kept: Kept, fetcher) -> None:
        (figure_id,) = kept.figures
        eia = self._source("eia-prices")
        address = eia.address_of(figure_id) if eia is not None else None
        if address is None:
            raise SourceError("the page of this figure is not known")
        url, hosts = address
        offered, kept.offered = kept.offered, None
        if offered is not None and not kept.downloaded() and self._clock() - offered[1] < FRESH_SECONDS:
            # The ribbon received this very page today: read it instead of asking EIA again.
            page, when = offered
            try:
                series = {figure_id: believe(BY_ID[figure_id], read_all_prices(page.body), today_of(when))}
            except SourceError as failure:
                log.info("the %s page the ribbon received was not taken: %s", figure_id, failure)
            else:
                self._keep(kept, series, "eia-page", page.etag, page.modified, when)
                return
        answer = await fetcher.get(url, hosts, etag=kept.etag, modified=kept.modified,
                                   max_bytes=EIA_MAX_BYTES, accept="text/html")
        kept.reached = True
        now = self._clock()
        if not answer.changed:
            self._answered(kept, now)
            return
        series = {figure_id: believe(BY_ID[figure_id], read_all_prices(answer.body), today_of(now))}
        self._keep(kept, series, "eia-page", answer.etag, answer.modified, now)

    async def _ask_ecb(self, kept: Kept, fetcher) -> None:
        ecb = self._source("ecb-fx")
        today = today_of(self._clock())
        modified = kept.modified if kept.via == "ecb-file" else None
        try:
            answer = await fetcher.get(ecb.history_url, ecb.hosts, modified=modified,
                                       max_bytes=fx.HISTORY_MAX_BYTES, accept="application/zip")
        except SourceError as failure:
            if not getattr(failure, "unreachable", False):
                raise
            # Not reached at all: the stand-by, once. If it fails too, the ECB's failure is the one told.
            try:
                standby = await fetcher.get(ecb.standby_url.format(since=cut_off(today).isoformat()),
                                            ecb.standby_hosts, max_bytes=fx.STANDBY_HISTORY_MAX_BYTES,
                                            accept="application/json")
                rows = fx.read_standby(standby.body, fx.STANDBY_HISTORY_DAYS)
                series, refused = believe_each(kept.figures, rows, today)
            except SourceError:
                raise failure from None
            self._keep(kept, series, "frankfurter", None, None, self._clock(), refused)
            return
        kept.reached = True
        now = self._clock()
        if not answer.changed:
            self._answered(kept, now)
            return
        rows = fx.read_ecb_history(answer.body)
        series, refused = believe_each(kept.figures, rows, today_of(now))
        self._keep(kept, series, "ecb-file", None, answer.modified, now, refused)

    async def _ask_fed(self, kept: Kept, fetcher) -> None:
        source = self._source("fed-dollar")
        # "Only if changed" only when what is held came from this page itself.
        mine = kept.via == "fed-page"
        answer = await fetcher.get(source.history_url, source.hosts, etag=kept.etag if mine else None,
                                   modified=kept.modified if mine else None,
                                   max_bytes=fed.HISTORY_MAX_BYTES, accept="text/html")
        kept.reached = True
        now = self._clock()
        if not answer.changed:
            self._answered(kept, now)
            return
        series = {"usd-index": believe(BY_ID["usd-index"], fed.read_daily_page(answer.body), today_of(now))}
        self._keep(kept, series, "fed-page", answer.etag, answer.modified, now)

    def _answered(self, kept: Kept, now: float) -> None:
        """A 304: what is held stands, and is fresh for another day."""
        kept.checked = now
        self._write(kept)

    def _keep(self, kept: Kept, series: dict, via: str, etag, modified, now: float, refused=()) -> None:
        kept.series.update(series)
        kept.via, kept.etag, kept.modified, kept.checked = via, etag, modified, now
        kept.refused = set(refused)
        self._write(kept)

    def took(self, source) -> None:
        """A ribbon round brought `source` its figures. The dollar index's is
        written into its history file as it comes, for the fallback (top of
        this file), once that file exists: a dollar-index chart was opened on
        this PC at least once. Asks nobody; never raises."""
        if source.id != "fed-dollar":
            return
        try:
            kept = self.files["fed-dollar"]
            self._load(kept)
            if kept.via is None or kept.task is not None:
                return
            _, reading = self.store.holder("usd-index")
            if reading is not None:
                self._laid_over(kept, "usd-index", reading, today_of(self._clock()), keep=True)
        except Exception:
            log.exception("the dollar index's reading could not be kept in its history")

    def _take_page(self, figure_id: str, answer) -> None:
        """A ribbon round received a whole EIA page: read it as if the
        history had asked, when this figure's history is kept. When it is
        not, the page is only held in memory (no file, no request), so that
        the first chart of the day reads it instead of asking EIA again."""
        name = FILE_OF.get(figure_id)
        if name is None or not name.startswith("eia-"):
            return
        kept = self.files[name]
        self._load(kept)
        if kept.task is not None:
            return
        if not kept.downloaded():
            kept.offered = (answer, self._clock())
            return
        now = self._clock()
        try:
            series = {figure_id: believe(BY_ID[figure_id], read_all_prices(answer.body), today_of(now))}
        except SourceError as failure:
            log.info("the %s page handed over was not taken: %s", figure_id, failure)
            return
        self._keep(kept, series, "eia-page", answer.etag, answer.modified, now)
        kept.failures, kept.retry_at, kept.problem = 0, 0.0, ""

    # ------------------------------------------------------------------ disk

    def _write(self, kept: Kept) -> None:
        path = self.path_of(kept.name)
        if path is None:
            return
        oldest = cut_off(today_of(self._clock())).isoformat()
        data = {"v": VERSION, "name": kept.name, "via": kept.via, "checked": kept.checked,
                "etag": kept.etag, "modified": kept.modified,
                "series": {figure_id: [[day, value] for day, value in points if day >= oldest]
                           for figure_id, points in kept.series.items()}}
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            draft = path.with_suffix(".json.tmp")
            draft.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
            os.replace(draft, path)
        except OSError as failure:
            log.warning("the history %s could not be written: %s", kept.name, failure)

    def _load(self, kept: Kept) -> None:
        """The file on disk, once: as if it were not there when it cannot be
        read, is of another version, or fails any check."""
        if kept.loaded:
            return
        kept.loaded = True
        path = self.path_of(kept.name)
        if path is None:
            return
        try:
            if path.stat().st_size > FILE_MAX_BYTES:
                raise ValueError("too large")
            data = json.loads(path.read_text(encoding="utf-8"))
            series = self._checked_file(kept, data)
        except FileNotFoundError:
            return
        except (OSError, ValueError, TypeError, RecursionError) as failure:
            log.warning("the history file %s is not used: %s", kept.name, failure)
            return
        kept.series = series
        kept.via = data["via"]
        checked = data["checked"]
        # A moment in the future is no moment: the file is then asked for again.
        kept.checked = checked if checked is not None and checked <= self._clock() + 3600 else None
        kept.etag, kept.modified = data["etag"], data["modified"]

    def _checked_file(self, kept: Kept, data) -> dict:
        if not isinstance(data, dict) or data.get("v") != VERSION or data.get("name") != kept.name:
            raise ValueError("not this file")
        if data.get("via") not in VIAS:
            raise ValueError("no source")
        checked = data.get("checked")
        if checked is not None and (isinstance(checked, bool) or not isinstance(checked, (int, float))
                                    or not math.isfinite(checked)):
            raise ValueError("no time")
        for key in ("etag", "modified"):
            text = data.get(key)
            if text is not None and (not isinstance(text, str) or len(text) > 200):
                raise ValueError("not a validator")
        stored = data.get("series")
        if not isinstance(stored, dict) or not set(stored) <= set(kept.figures):
            raise ValueError("not its figures")
        today = today_of(self._clock())
        oldest = cut_off(today).isoformat()
        series = {}
        for figure_id, points in stored.items():
            spec = BY_ID[figure_id]
            if not isinstance(points, list) or len(points) > MAX_POINTS:
                raise ValueError("not a list of points")
            kept_points, last = [], ""
            for point in points:
                if (not isinstance(point, list) or len(point) != 2 or _day(point[0]) is None
                        or point[0] <= last or point[0] > today.isoformat() or not _value(spec, point[1])):
                    raise ValueError("a point that cannot be")
                last = point[0]
                if point[0] >= oldest:
                    kept_points.append((point[0], float(point[1])))
            series[figure_id] = kept_points
        return series


def none_answer(spec: Spec, range_name: str, today: date) -> dict:
    """--source none: no history, and it says why."""
    return answer_of(spec, range_name, [], today, via="none", checked=None, credit="",
                     credit_link=None, source="", source_id="", note=NOTE_NONE)


class NoHistory:
    """The history with --source none: every figure answers that there is none."""

    def __init__(self, clock=time.time):
        self._clock = clock

    async def answer(self, figure_id: str, range_name: str) -> tuple[int, dict]:
        return 200, none_answer(BY_ID[figure_id], range_name, today_of(self._clock()))

    async def stop(self) -> None:
        return None
