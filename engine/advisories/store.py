"""The government travel advice held right now: the rows (one per country,
each government's advice in its own column), the counter `rev`, the status
entries, the message, the alerts and the addresses for the open route.

    store = AdvisoriesStore(sources, folder=home / "advisories", fetcher=news.fetcher)
    store.on_change = callback            # called (no arguments) whenever `rev` grows
    await store.start()                   # the Travel advice layer was switched on
    store.listing()                       # the dict of GET /api/advisories
    store.message()                       # the websocket message "advisories"
    store.status()                        # one entry per source for the `sources` list
    store.open_address("us:IR")           # what POST /api/open {"advisory"} opens, or None
    await store.stop()                    # the layer was switched off

Nothing is fetched until start(), and every request stops with stop(). Each
source is asked every 6 hours at most, one request at a time (the news's
polite queue). What each answered is kept in the data folder's advisories\
(one small file per source: the levels, words, dates and page addresses
read, never the whole answer), so that the panel opens with it at the next
start and nobody is asked again before the 6 hours are up.

For ships and planes (notices.py): besides the governments, the store may
hold `notices`: the FAA's list (a source in `sources` with `notice` true:
asked, paced and kept like the others, but never a column, never in the
head line, the filters or the alerts) and the News layer's EASA, NGA and
UKMTO objects, asked here only while News does not run them. Each row
carries its counts (`notices`), the listing and the message a NOTES
(`notices`). A fault in that part (a bug) is caught on its own: it stops
the counts (NOTES `fault`, until the layer is switched on again), never the
governments' advice.

Alerts (docs/ARCHITECTURE.md, "Travel advice", "Alerts"): a country whose
advice from one government RISES to that government's top level (the US
"Level 4: Do Not Travel", Canada's "Avoid all travel", the UK's "against
all travel" to the whole country or to a part it names) between two answers
of that government read while this engine runs is listed as an alert for 10
minutes. The first answer after a start only fills: neither the kept file nor
a first answer ever flashes. A country that newly appears already at the top
is no rise either.
"""

import asyncio
import json
import logging
import os
import re
import time
from pathlib import Path

from ..cameras.base import SourceError
from ..destination import country_name
from ..hazards.base import link_ok
from ..news.fetch import Fetcher
from ..news.store import _minutes
from .base import (NAME_MOST, NOTE_MOST, PART_MOST, PARTS_MOST, TOP, WORDS_MOST, AdvisorySource, public, seconds,
                   text)
from .notices import KINDS as NOTICE_KINDS, Shared
from .uk import WHOLE as UK_WHOLE

log = logging.getLogger(__name__)

LOOK_SECONDS = 60.0                 # the clock is looked at least this often
ALERT_LIST_SECONDS = 10 * 60.0      # an alert stays in the list this long
ALERTS_MOST = 50
CACHE_FORMAT = 2                    # 2: each column keeps its `pieces`
CACHE_MOST_BYTES = 2 * 1024 * 1024
ID_PATTERN = re.compile(r"^(?:[a-z]{2,8}):(?:[A-Z]{2})$")      # what POST /api/open {"advisory"} names
_KEY = re.compile(r"^[A-Z]{2}$")


def off_listing() -> dict:
    """GET /api/advisories while the layer is off."""
    return {"on": False, "rev": 0, "govs": [], "rows": [], "alerts": []}


OFF_MESSAGE = {"t": "advisories", "rev": 0, "govs": [], "rows": [], "alerts": []}


def alert_title(name: str, source: AdvisorySource, words: str) -> str:
    """"Iran: US travel advice is now Level 4: Do Not Travel"."""
    return f"{name}: {source.name} travel advice is now {words}"[:160]


def _place(part: str, country: str) -> str:
    """The place an alert names: the country, or the part with its country ("Gaza (Palestine)")."""
    same = part.casefold() == country.casefold() or part.casefold().removeprefix("the ") == country.casefold()
    return country if same else f"{part} ({country})"


def _level(value) -> bool:
    return type(value) is int and value in (1, 2, 3, 4)


def _piece(value) -> list | None:
    """[name, level, words] as kept, checked; None when it is not one."""
    if not isinstance(value, list) or len(value) != 3 or not _level(value[1]):
        return None
    name, words = text(value[0], NAME_MOST), text(value[2], WORDS_MOST)
    return [name, value[1], words] if name and words else None


def _whole_part(column, pieces: dict, uk_shaped: bool) -> tuple[bool, int | None, int | None]:
    """(usable, whole, part) of a kept column. A file written by 0.3.28 or older has neither: the UK's are
    worked out from its pieces (its whole-country piece is always there, by its own key), the US's and
    Canada's are left None (their file is then asked again at once: _read_kept)."""
    if "whole" not in column and "part" not in column:
        if not uk_shaped:
            return True, None, None
        own = pieces.get(UK_WHOLE)
        if own is None:
            return False, None, None
        whole = own[1]
        others = [piece[1] for name, piece in pieces.items() if name != UK_WHOLE]
        part = max(others) if others and max(others) > whole else None
        return True, whole, part
    whole, part = column.get("whole"), column.get("part")
    if (whole is not None and not _level(whole)) or (part is not None and not _level(part)):
        return False, None, None
    if part is not None and whole is not None and part <= whole:
        return False, None, None
    return True, whole, part


def _column_ok(column, hosts, uk_shaped: bool = False) -> dict | None:
    """A column read back from the kept file, checked field by field as if it had come from the service;
    None when it cannot be one (whatever is in it: this never raises). `uk_shaped`: the column is the UK's
    (its `whole` and `part` can be worked out from its pieces when the file has none)."""
    if not isinstance(column, dict):
        return None
    level, words, name = column.get("level"), text(column.get("words"), WORDS_MOST), text(column.get("name"), NAME_MOST)
    if not _level(level) or not words or not name:
        return None
    raw_parts, raw_pieces = column.get("parts"), column.get("pieces")
    if not isinstance(raw_parts, list) or not isinstance(raw_pieces, dict) or len(raw_pieces) > PARTS_MOST:
        return None
    parts = [_piece(part) for part in raw_parts[:PARTS_MOST]]
    pieces = {}
    for part, piece in raw_pieces.items():
        checked = _piece(piece)
        if not isinstance(part, str) or not text(part, PART_MOST) or checked is None:
            return None
        pieces[text(part, PART_MOST)] = checked
    if None in parts or not pieces:
        return None
    changed, link, note, regional = column.get("changed"), column.get("link"), column.get("note"), column.get("regional")
    if changed is not None and seconds(changed) is None:
        return None
    if link is not None and (not isinstance(link, str) or link_ok(link, hosts) is None):
        return None
    if (note is not None and not isinstance(note, str)) or not isinstance(regional, bool):
        return None
    usable, whole, part = _whole_part(column, pieces, uk_shaped)
    if not usable:
        return None
    return {"name": name, "level": level, "words": words, "changed": seconds(changed),
            "link": link_ok(link, hosts) if link else None, "regional": regional,
            "note": text(note, NOTE_MOST), "whole": whole, "part": part, "parts": parts, "pieces": pieces}


class AdvisoriesStore:
    listed = True                   # has entries in the `sources` list
    opens = True                    # the open route really opens the address (the fake's does not)

    def __init__(self, sources: list[AdvisorySource], folder: Path | None = None, fetcher: Fetcher | None = None,
                 clock=time.time, notices=None):
        self.sources = list(sources)
        self.notices = notices          # For ships and planes (notices.py), or None
        self.folder = folder        # None: nothing is kept on disk (the made-up advice, the tests)
        self.fetcher = fetcher or Fetcher()
        self._clock = clock
        self._task: asyncio.Task | None = None
        # The kept file being written (in a thread): `stop` waits for it, so that a file is never written after
        # the layer went off (a start right after it reads it whole).
        self._saving: asyncio.Future | None = None
        self._poke = asyncio.Event()
        self._shown: tuple | None = None
        self._alerts: list[list] = []                # AALERTs, newest first
        self._loaded = False
        self.alerted = 0                             # how many rises were ever listed (for the tests)
        self.rev = 0
        self.on_change = None

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    async def start(self) -> None:
        if self._task is not None:
            return
        if not self._loaded:
            self._loaded = True
            for source in self.sources:
                try:
                    await asyncio.to_thread(self._load, source)
                except Exception:
                    # A kept file that cannot be read is as no kept file: the source is asked afresh.
                    log.exception("the kept travel advice of %s could not be read", source.id)
                    source.entries, source.answered, source.next_at = {}, None, 0.0
                    source.validators = {"etag": None, "modified": None}
        now = self._clock()
        self._alerts = []
        if self.notices is not None:
            self.notices.fault = False
        for source in self.sources:
            # A new baseline: what changed while the layer was off never flashes (the next answer only fills).
            source.fetched = False
            self._rest(source, now)
        self.fetcher.join(self)
        self._shown = self._picture(now)
        self.rev += 1
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        saving, self._saving = self._saving, None
        if saving is not None:
            await asyncio.gather(saving, return_exceptions=True)
        self._alerts = []
        await self.fetcher.leave(self)

    def poke(self) -> None:
        self._poke.set()

    def listing(self) -> dict:
        if not self.running:
            return off_listing()
        govs, rows, alerts, notes = self._picture(self._clock())
        return {"on": True, "rev": self.rev, "govs": govs, "rows": rows, "alerts": alerts, "notices": notes}

    def message(self) -> dict:
        if not self.running:
            return dict(OFF_MESSAGE)
        govs, rows, alerts, notes = self._picture(self._clock())
        return {"t": "advisories", "rev": self.rev, "govs": govs, "rows": rows, "alerts": alerts, "notices": notes}

    def open_address(self, which) -> str | None:
        """The page POST /api/open {"advisory": "<gov>:<key>"} opens: that government's own page for that
        country, as read from its feed and checked again here; or, for "<kind>:<key>" of the notices
        ("easa", "faa", "ukmto"), that source's own page while the country's row has such a notice. Only
        while the layer is on."""
        if not self.running or not isinstance(which, str) or not ID_PATTERN.match(which):
            return None
        gov, key = which.split(":")
        if self.notices is not None and gov in NOTICE_KINDS:
            return self.notices.address(gov, key, self._clock())
        for source in self._govs():
            column = source.entries.get(key) if source.gov == gov else None
            if column is not None and column["link"]:
                return link_ok(column["link"], source.page_hosts)
        return None

    def status(self) -> list[dict]:
        now = self._clock()
        entries = []
        for source in self.sources:
            state, detail = self._state(source) if self.running else ("off", "")
            entries.append({
                "id": source.id, "label": source.label, "kind": "advisories",
                "state": state, "detail": detail,
                "count": len(source.entries) if self.running else 0,
                "age": int(max(0.0, now - source.answered)) if self.running and source.answered is not None else None,
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_detail,
                "licence": source.licence, "licence_link": source.licence_link,
                # A list of notices for ships and planes (the FAA's), not a government's advice.
                "notice": bool(source.notice),
            })
        return entries

    # ---------------------------------------------------------------- inside

    def _govs(self) -> list[AdvisorySource]:
        """The governments' sources (not the FAA's list, whose entries are notices)."""
        return [source for source in self.sources if not source.notice]

    def _picture(self, now: float) -> tuple[list[dict], list[dict], list[list], dict | None]:
        """(the GOVs, the ROWs by name, the AALERTs newest first, the NOTES or None)."""
        govs = [source.gov_entry() for source in self._govs()]
        rows: dict[str, dict] = {}
        for source in self._govs():
            for key, column in source.entries.items():
                row = rows.get(key)
                if row is None:
                    row = rows[key] = {"key": key, "name": country_name(key) or column["name"], "advice": {}}
                row["advice"][source.gov] = public(column)
        notes = None
        if self.notices is not None:
            summary, notes = self._notices_picture(now)
            # Only beside a country the governments' advice has a row for (every country, in practice).
            for key, notices in summary.items():
                if key in rows:
                    rows[key]["notices"] = notices
        ordered = sorted(rows.values(), key=lambda row: (row["name"].lower(), row["key"]))
        alerts = [alert for alert in self._alerts if now - alert[6] < ALERT_LIST_SECONDS]
        return govs, ordered, alerts, notes

    def _notices_picture(self, now: float) -> tuple[dict[str, dict], dict]:
        """(the counts by country key, the NOTES): after a fault, none and the NOTES saying so."""
        notices = self.notices
        if not notices.fault:
            try:
                faa = notices.faa
                return notices.summary(now), notices.info(now, self._state(faa)[0] if faa is not None else None)
            except Exception:
                log.exception("the counts for ships and planes failed (the governments' advice goes on)")
                notices.fault = True
        return {}, notices.broken_info()

    def _state(self, source: AdvisorySource) -> tuple[str, str]:
        """connecting | live | stale | error, and the line that goes with it."""
        if source.problem:
            return ("stale" if source.entries else "error"), source.detail or f"{source.label}: {source.problem}"
        if source.answered is None and not source.entries:
            return "connecting", ""
        return "live", source.remark

    def _rest(self, source: AdvisorySource, now: float) -> None:
        if source.problem and source.failures:
            source.detail = f"{source.credit}: {source.problem}; trying again in {_minutes(max(0.0, source.due_at() - now))}"
        elif not source.problem:
            source.detail = ""

    def _took(self, source: AdvisorySource, before: dict[str, dict], primed: bool, now: float) -> None:
        """A source answered: each of its entries (a country, or a part of one such as Gaza) whose advice
        rose to its top level between this answer and the one before is an alert. Only entries in both
        answers count (one that left an answer and came back is no rise), told apart by the source's own
        key of the entry, never by the highest of a country's parts; and only when the source had already
        answered since the layer went on (`primed`). The FAA's list never alerts (only governments' levels do)."""
        if primed and not source.notice:
            for key, column in source.entries.items():
                old = before.get(key)
                if old is None:
                    continue
                country = country_name(key) or column["name"]
                for number, (part, piece) in enumerate(column["pieces"].items()):
                    was = old.get("pieces", {}).get(part)
                    if piece[1] != TOP or was is None or was[1] >= TOP:
                        continue
                    self.alerted += 1
                    self._alerts.insert(0, [f"a:{source.gov}:{key}:{int(now)}{number}", source.gov, key,
                                            alert_title(_place(piece[0], country), source, piece[2]),
                                            source.credit,
                                            column["changed"] if column["changed"] is not None else now, now])
        self._alerts = [alert for alert in self._alerts if now - alert[6] < ALERT_LIST_SECONDS][:ALERTS_MOST]

    def _look(self) -> None:
        """Did anything a window can see change? Then `rev` grows and the windows are told."""
        if not self.running:
            return
        picture = self._picture(self._clock())
        if picture != self._shown:
            self._shown = picture
            self.rev += 1
            if self.on_change is not None:
                try:
                    self.on_change()
                except Exception:
                    log.exception("the advisories store's on_change failed")

    def _askable(self) -> list:
        """Everything this store may ask: its sources, and the News layer's that it asks while News does not."""
        shared = self.notices.pollables() if self.notices is not None and not self.notices.fault else []
        return [*self.sources, *shared]

    async def _notices_work(self, work) -> None:
        """Run a piece of the notices' work (placing the sea notices, asking a shared source): a fault there
        stops the counts only (NOTES `fault`), never this loop and the governments' advice."""
        try:
            await work
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the counts for ships and planes failed (the governments' advice goes on)")
            self.notices.fault = True

    async def _run(self) -> None:
        try:
            while True:
                if self.notices is not None and not self.notices.fault:
                    await self._notices_work(self.notices.place(self._clock()))
                self._look()
                now = self._clock()
                askable = self._askable()
                due = [source for source in askable if source.due_at() <= now]
                if not due:
                    waits = [source.due_at() - now for source in askable]
                    self._poke.clear()
                    try:
                        async with asyncio.timeout(max(0.05, min([LOOK_SECONDS, *waits]))):
                            await self._poke.wait()
                    except TimeoutError:
                        pass
                    continue
                chosen = min(due, key=lambda source: source.due_at())
                if isinstance(chosen, Shared):
                    await self._notices_work(chosen.poll(self.fetcher, self._clock))
                else:
                    await self._poll(chosen)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the advisories store stopped")
            for source in self.sources:
                source.problem = source.problem or "stopped after an unexpected fault"
                source.detail = "Travel advice: stopped after an unexpected fault"

    async def _poll(self, source: AdvisorySource) -> None:
        """Ask one source, in its turn, and take in what it answers."""
        source.requests += 1
        before, primed = dict(source.entries), source.fetched
        try:
            await source.fetch(self.fetcher, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("travel advice source %s failed", source.id)
                error = SourceError("its answer could not be read")
            pause = source.failed(error, self._clock())
            source.detail = f"{source.credit}: {error}; trying again in {_minutes(pause)}"
            log.warning("travel advice source %s failed: %s (next try in %d s)", source.id, error, pause)
            return
        now = self._clock()
        source.succeeded(now)
        source.detail = ""
        self._took(source, before, primed, now)
        self._saving = asyncio.ensure_future(asyncio.to_thread(self._keep, source))
        await asyncio.shield(self._saving)

    # ---------------------------------------------------------------- the kept files

    def _file(self, source: AdvisorySource) -> Path | None:
        return self.folder / f"{source.id}.json" if self.folder is not None else None

    def _load(self, source: AdvisorySource) -> None:
        """What the source answered at an earlier start, if it is kept and can be read: on show at once,
        and the source is not asked again before its period since then is up. Anything wrong with the
        file (too deep, wrong types, any error at all) is as no file."""
        try:
            self._read_kept(source)
        except Exception as error:      # RecursionError and TypeError too: never out of start()
            log.warning("the kept travel advice of %s cannot be used: %s", source.id, type(error).__name__)
            source.entries, source.answered, source.next_at = {}, None, 0.0
            source.validators = {"etag": None, "modified": None}

    def _read_kept(self, source: AdvisorySource) -> None:
        path = self._file(source)
        if path is None:
            return
        try:
            if path.stat().st_size > CACHE_MOST_BYTES:
                return
            kept = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(kept, dict) or kept.get("format") != CACHE_FORMAT or kept.get("source") != source.id:
            return
        answered = seconds(kept.get("answered"))
        entries = kept.get("entries")
        if answered is None or not isinstance(entries, dict):
            return
        hosts = source.page_hosts
        uk_shaped = source.gov == "uk"
        check = source.entry_ok if source.notice else (lambda column: _column_ok(column, hosts, uk_shaped))
        held = {}
        # A US or Canada file from 0.3.28 or older has no whole-country level (`whole`): shown, asked again now.
        older = False
        for key, column in list(entries.items())[:400]:
            checked = check(column) if isinstance(key, str) and _KEY.match(key) else None
            if checked is not None:
                held[key] = checked
                if not source.notice and not uk_shaped and "whole" not in column:
                    older = True
        if not held:
            return
        now = self._clock()
        source.entries = held
        if source.notice:
            source.take_extra(kept)
        source.answered = min(answered, now)
        # (A kept file from a round the source had not finished, `complete` false, is asked again now too.)
        full = len(held) == len(entries) and kept.get("complete") is not False and not older
        if full:
            source.next_at = source.answered + source.period
            source.validators = {name: kept.get(name) if isinstance(kept.get(name), str) and len(kept.get(name)) <= 200
                                 else None for name in ("etag", "modified")}
        else:
            # Some of it could not be used, or some was never read: shown meanwhile, but asked again now, in
            # full (a 304 would leave the missing entries missing).
            source.next_at = 0.0
            source.validators = {"etag": None, "modified": None}

    def _keep(self, source: AdvisorySource) -> None:
        """Keep what the source holds now, for the next start (written beside and swapped: never half a file)."""
        path = self._file(source)
        if path is None or source.answered is None:
            return
        body = {"format": CACHE_FORMAT, "source": source.id, "answered": source.answered,
                "etag": source.validators.get("etag"), "modified": source.validators.get("modified"),
                "complete": bool(source.complete), "entries": source.entries,
                **(source.kept_extra() if source.notice else {})}
        draft = path.with_suffix(".json.tmp")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            draft.write_text(json.dumps(body, separators=(",", ":")), encoding="utf-8")
            os.replace(draft, path)
        except OSError as error:
            log.warning("the travel advice of %s could not be kept: %s", source.id, type(error).__name__)
            try:
                draft.unlink()
            except OSError:
                pass

