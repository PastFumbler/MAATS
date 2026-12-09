"""For ships and planes: the official notices about each country's airspace
and nearby seas, beside (never mixed into) the governments' travel advice
(docs/ARCHITECTURE.md, "Travel advice", "For ships and planes").

Per country, counts with a link, each source on its own:

- EASA: its Conflict Zone Information Bulletins that are active, matched to
  the country by the bulletin's own country field and name ("Airspace of
  Syria", country "Syria"; a field naming several countries counts for
  each); a bulletin naming no country matches nothing (it is not guessed
  from a region's name). The link: EASA's page of bulletins.
- FAA: the countries where the FAA forbids certain US flights (an SFAR, or a
  prohibition by KICZ NOTAM) and its other security NOTAMs for US operators
  (engine/advisories/faa.py, a source of the store's own). Areas that are
  no country (the Persian Gulf and Gulf of Oman) are listed apart.
- NGA: the navigational warnings in force of the kinds the News layer takes
  (attacks, mines, firing and rockets, satellite-navigation interference,
  wrecks and things adrift) with a position within REACH_NM nautical miles
  of the country's land (engine/advisories/reach.py: the outlines of
  "Countries"). No link: nothing of NGA's is opened (its portal was under
  maintenance when that source was added).
- UKMTO: its reports of the last UKMTO_DAYS days with a position within
  REACH_NM of the country's land. The link: UKMTO's page of recent incidents.

These are counts of official notices, not a measure of danger: they are
never added up, never turned into a level or a score, never in the head
line, the filters, the sort or the alerts.

EASA, NGA and UKMTO are the News layer's own source objects
(engine/news/sources/): what they last read is shared, whoever asked. While
the News layer runs a source, Travel advice asks nobody for it; while it
does not (News off, or the source switched off there), Travel advice asks
it itself, through the same object (its pacing: EASA every 12 hours, NGA
every 6, UKMTO every 30 minutes; its validators), only while Travel advice
is on, and hands what came to the News layer for when it runs the source
again (engine/news/base.py, `handed`). A source switched off in the News
settings (`news_off`, or opt-in and not in `news_on`, as UKMTO is unless
the user switched it on) is not asked here either, and shows nothing.

Without the outlines (no place lists on this PC) the sea counts are not
worked out, and the panel says so; they are looked for again every
OUTLINES_RETRY_SECONDS (the place lists may be installed meanwhile).

A sea notice is placed once (in a thread) and the countries found are kept
with the positions they were found for: a notice whose positions change
under the same number (UKMTO correcting a report) is placed again.
"""

import asyncio
import logging
import math
import re

from ..cameras.base import SourceError
from ..hazards.base import link_ok
from ..news.sources import easa as easa_source
from ..news.sources import ukmto as ukmto_source
from ..news.store import note_answer, note_failure
from ..placedb import normalise
from .codes import AMBIGUOUS, name_key
from .reach import Reach

log = logging.getLogger(__name__)

REACH_NM = 200
KM_PER_NM = 1.852
UKMTO_DAYS = ukmto_source.REPORT_DAYS
NAMES_MOST = 4                      # EASA bulletins named for one country, at most
OUTLINES_RETRY_SECONDS = 3600.0     # without the outlines, how long before they are looked for again
SHARED_IDS = ("easa", "nga", "ukmto")
KINDS = ("easa", "faa", "nga", "ukmto")
SHORT = {"easa": "EASA", "faa": "FAA", "nga": "NGA", "ukmto": "UKMTO"}
_LEADING = re.compile(r"^\s*airspace\s+of\s+", re.IGNORECASE)
_SPLIT = re.compile(r",|;|/|&|\(|\)")
_AND = re.compile(r"\band\b", re.IGNORECASE)
_KEY = re.compile(r"^[A-Z]{2}$")
_THE = re.compile(r"^THE\s+")


def easa_keys(zone: dict) -> set[str]:
    """The countries an EASA bulletin names, by its country field and its name ("Airspace of Syria").
    A field is read whole first (also turned round: "Korea, Democratic People's Republic of",
    "Congo (Democratic Republic of the)"; engine/advisories/codes.py, `name_key`), else as a list
    ("Israel, Lebanon and Jordan"), each piece on its own (a piece with "and" whole first: "Bosnia and
    Herzegovina, Serbia"); a bare "Korea" or "Congo" out of a field that
    also says "Democratic" (or "DPRK", "DRC", "DR") names nothing (it would be the other country)."""
    found: set[str] = set()
    for words in (zone.get("country") or "", _LEADING.sub("", zone.get("name") or "")):
        if not isinstance(words, str) or not words.strip():
            continue
        whole = name_key(words)
        if whole is not None:
            found.add(whole)
            continue
        democratic = bool({"DEMOCRATIC", "DPRK", "DRC", "DR"} & set(normalise(words).replace("(", " ").replace(")", " ").split()))
        pieces = []
        for part in _SPLIT.split(words):
            pieces.extend([part] if name_key(part) is not None else _AND.split(part))
        for piece in pieces:
            piece = piece.strip()
            if not piece or (democratic and _THE.sub("", normalise(piece)) in AMBIGUOUS):
                continue
            key = name_key(piece)
            if key is not None:
                found.add(key)
    return found


class Shared:
    """One of the News layer's sources, as Travel advice reads it."""

    def __init__(self, news, source):
        self.news, self.source = news, source
        self.id = source.id

    def used(self) -> bool:
        """Switched on in the News settings: only then is it asked here, or shown."""
        return self.news.enabled(self.source)

    def ours(self) -> bool:
        """Is it Travel advice's to ask now (News does not run it, and nobody is asking it)?"""
        return self.used() and not self.news.runs(self.source) and not getattr(self.source, "asking", False)

    def due_at(self) -> float:
        return self.source.next_at if self.ours() else math.inf

    def state(self) -> str:
        """off | connecting | live | stale | error."""
        if not self.used():
            return "off"
        source = self.source
        if source.problem:
            return "stale" if source.answered is not None else "error"
        return "live" if source.answered is not None else "connecting"

    async def poll(self, fetcher, clock) -> None:
        """Ask the source in its turn, as the News layer would; what came is handed to News too."""
        source = self.source
        source.requests += 1
        source.asking = True
        try:
            items = await source.fetch(fetcher, clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("news source %s failed (asked for Travel advice)", source.id)
                error = SourceError("its answer could not be read")
            pause = note_failure(source, error, clock())
            log.warning("news source %s failed (asked for Travel advice): %s (next try in %d s)", source.id, error,
                        pause)
            return
        finally:
            source.asking = False
            self._wake_news()
        note_answer(source, clock())
        if items is not None:
            source.handed = items       # (set before the News loop can run again: no wait since `asking` ended)

    def _wake_news(self) -> None:
        """Let the News layer's loop look again at once (it skipped this source while it was being asked
        here, and takes in what was handed)."""
        wake = getattr(self.news, "wake", None)
        if wake is not None:
            wake()


class Notices:
    """What the rows' group "For ships and planes" holds, and what the panel says about it."""
    made_up = False

    def __init__(self, news=None, faa=None, loader=None):
        self.faa = faa                  # the FAA's list (a source of the store's own), or None
        self.shared: dict[str, Shared] = {}
        source_of = getattr(news, "source_of", None)
        for source_id in SHARED_IDS:
            source = source_of(source_id) if source_of is not None else None
            if source is not None:
                self.shared[source_id] = Shared(news, source)
        self.loader = loader            # async () -> CountryShapes or None: the outlines of "Countries"
        self.reach: Reach | None = None
        self.outlines = "loading" if loader is not None else "none"
        # "nga:HYDROLANT 2430/26", "ukmto:150-2026" -> (the positions placed, the keys found near them)
        self._near: dict[str, tuple[tuple, frozenset[str]]] = {}
        self._tried_at: float | None = None     # when the outlines were last looked for, without success
        # A fault of this code (a bug) stops the counts, never the governments' advice: the store sets it, and
        # clears it when the layer is switched on again (store.py, `_run`, `_picture`).
        self.fault = False

    # ------------------------------------------------------------- asking

    def pollables(self) -> list[Shared]:
        return [shared for shared in self.shared.values() if shared.id in ("easa", "nga", "ukmto")]

    def _sea(self, now: float) -> list[tuple[str, str, list[tuple[float, float]]]]:
        """(kind, its id, its positions) of every sea notice held now, of the sources switched on."""
        found = []
        nga = self.shared.get("nga")
        if nga is not None and nga.used() and hasattr(nga.source, "in_force"):
            for record in nga.source.in_force(now):
                found.append(("nga", f"nga:{record['id']}", record["points"]))
        ukmto = self.shared.get("ukmto")
        if ukmto is not None and ukmto.used() and hasattr(ukmto.source, "recent"):
            for report in ukmto.source.recent(now):
                found.append(("ukmto", f"ukmto:{report['id']}", [(report["lat"], report["lon"])]))
        return found

    async def place(self, now: float) -> bool:
        """The outlines read once (the first time there is anything at sea to place; while they are missing,
        looked for again every OUTLINES_RETRY_SECONDS); then each sea notice not placed yet, or whose positions
        changed, is matched to the countries near it, in a thread. True when something a window shows changed."""
        sea = self._sea(now)
        if not sea:
            return False
        if self.reach is None:
            if self.loader is None or (self._tried_at is not None
                                       and 0 <= now - self._tried_at < OUTLINES_RETRY_SECONDS):
                return False
            self._tried_at = now
            try:
                shapes = await self.loader()
                reach = await asyncio.to_thread(Reach, shapes, REACH_NM * KM_PER_NM) if shapes is not None else None
            except asyncio.CancelledError:
                self._tried_at = None
                raise
            except Exception:
                log.exception("the country outlines could not be read for Travel advice")
                reach = None
            if reach is None or not len(reach):
                self.outlines = "none"
                return True
            self.reach, self.outlines, self._tried_at = reach, "ready", None
        todo = []
        for _kind, name, points in sea:
            spots = tuple((float(lat), float(lon)) for lat, lon in points)
            held = self._near.get(name)
            if held is None or held[0] != spots:
                todo.append((name, spots))
        if not todo:
            return False
        reach = self.reach

        def work() -> dict[str, tuple[tuple, frozenset[str]]]:
            placed = {}
            for name, spots in todo:
                keys: set[str] = set()
                for lat, lon in spots:
                    keys |= reach.near(lat, lon, keys)      # a country found already is not measured again
                placed[name] = (spots, frozenset(keys))
            return placed

        self._near.update(await asyncio.to_thread(work))
        if len(self._near) > 5000:      # forget the oldest placements of notices long gone
            held = {name for _kind, name, _points in sea}
            self._near = {name: placed for name, placed in self._near.items() if name in held}
        return True

    # ------------------------------------------------------------- what is shown

    def summary(self, now: float) -> dict[str, dict]:
        """NOTICES by country key (docs: "For ships and planes"); a country with none is not in it."""
        rows: dict[str, dict] = {}

        def row(key: str) -> dict:
            return rows.setdefault(key, {})

        easa = self.shared.get("easa")
        if easa is not None and easa.used() and hasattr(easa.source, "active"):
            for zone in easa.source.active(now):
                for key in easa_keys(zone):
                    held = row(key).setdefault("easa", {"count": 0, "names": [], "page": True})
                    held["count"] += 1
                    if len(held["names"]) < NAMES_MOST:
                        held["names"].append(zone["name"])
        if self.faa is not None:
            for key in self.faa.entries:
                made = self.faa.notices_of(key)
                if made is not None and _KEY.match(key):
                    row(key)["faa"] = made
        if self.reach is not None:
            for kind, name, _points in self._sea(now):
                for key in self._near.get(name, ((), ()))[1]:
                    held = row(key).setdefault(kind, {"count": 0, "page": kind == "ukmto"})
                    held["count"] += 1
        return rows

    def info(self, now: float, faa_state: str | None = None) -> dict:
        """NOTES: what the panel says above the rows' groups."""
        sources = []
        for kind in KINDS:
            if kind == "faa":
                if self.faa is not None:
                    sources.append([kind, SHORT[kind], faa_state or "connecting"])
                continue
            shared = self.shared.get(kind)
            if shared is not None:
                sources.append([kind, SHORT[kind], shared.state()])
        areas = [list(area) for area in getattr(self.faa, "areas", [])] if self.faa is not None else []
        return {"reach_nm": REACH_NM, "days": UKMTO_DAYS, "outlines": self.outlines, "sources": sources,
                "areas": areas, "made_up": self.made_up, "fault": self.fault}

    def broken_info(self) -> dict:
        """NOTES after a fault: no source, no area; the panel says the counts stopped."""
        return {"reach_nm": REACH_NM, "days": UKMTO_DAYS, "outlines": "none", "sources": [], "areas": [],
                "made_up": bool(self.made_up), "fault": True}

    def address(self, kind: str, key: str, now: float) -> str | None:
        """The page POST /api/open {"advisory": "<kind>:<KEY>"} opens: only for a country whose row has that
        notice now, only the source's own page."""
        held = self.summary(now).get(key, {}).get(kind)
        if held is None or not held.get("page"):
            return None
        if kind == "faa" and self.faa is not None:
            return self.faa.address(key)
        if kind == "easa":
            return link_ok(easa_source.PAGE, ("www.easa.europa.eu",))
        if kind == "ukmto":
            return link_ok(ukmto_source.PAGE, ("www.ukmto.org",))
        return None
