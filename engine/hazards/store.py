"""The natural hazards held right now: in memory, with the counter `rev`, the
status entries, the message, the alerts and the address for the open route.

    store = HazardsStore(sources, switched_off=settings["hazards_off"], fetcher=news.fetcher)
    store.on_change = callback            # called (no arguments) whenever `rev` grows
    await store.start()                   # the Hazards layer was switched on
    store.listing()                       # the dict of GET /api/hazards
    store.message()                       # the websocket message "hazards"
    store.status()                        # one entry per source for the `sources` list
    store.set_switches(off)               # the setting `hazards_off` changed
    store.open_address(hazard_id)         # what POST /api/open {"hazard"} opens (a hazard's or a notice's id), or None
    await store.stop()                    # the layer was switched off

Disease outbreaks (engine/hazards/cdc.py) are hazards of the kind
"outbreak" on the map, one per country a notice names; the notices
themselves, the worldwide and regional ones too, go out beside them as the
list `outbreaks` (a source's `notices`, the newest first). They never flash.

Nothing is fetched until start(), and every request stops with stop(). What
is held stays in memory across stop() and start(), and so does each
source's pacing; while stopped, nothing is given out. The store looks at the
clock every 30 seconds: a warning whose time is up leaves the map then,
before the Weather Service's next answer.

Alerts (docs/ARCHITECTURE.md, "Natural hazards", "Alerts"): a source's first
answer after the layer comes on (or after the source is switched on again)
only fills the map; so does what it still holds from before, if it is not
due to be asked again yet (that is on the map at once), unless it is
failing and that answer is older than one period. After that, a hazard marked `alert` that the store has
not alerted about before is listed as an alert, if its own time is at most
6 hours old; the list keeps each alert for 10 minutes. The ids alerted about
are remembered for 7 days (5,000 at most), across the layer going off and
on, so that nothing flashes twice.
"""

import asyncio
import logging
import time

from ..cameras.base import SourceError
from ..news.fetch import Fetcher
from ..news.store import _minutes
from .base import HAZARDS_MOST, HazardSource, link_ok, public

log = logging.getLogger(__name__)

LOOK_SECONDS = 30.0                 # the clock is looked at least this often
ALERT_FRESH_SECONDS = 6 * 3600.0    # a hazard older than this never flashes
ALERT_LIST_SECONDS = 10 * 60.0      # an alert stays in the list this long
ALERTED_KEEP_SECONDS = 7 * 24 * 3600.0
ALERTED_MOST = 5000


def off_listing() -> dict:
    """GET /api/hazards while the layer is off."""
    return {"on": False, "rev": 0, "hazards": [], "alerts": [], "outbreaks": []}


OFF_MESSAGE = {"t": "hazards", "rev": 0, "hazards": [], "alerts": [], "outbreaks": []}
OUTBREAKS_MOST = 150                # notices in one answer, at most
OUTBREAK_SYMBOLS_MOST = 300         # outbreak symbols in one answer, at most (cut apart from the natural hazards)


def alert_of(record: dict, seen: float) -> list:
    """The HALERT of the contract: [id, severity, kind, title, source, time, seen, lat, lon]."""
    title = record["title"] if not record["place"] else f"{record['title']}: {record['place']}"
    return [record["id"], record["severity"], record["kind"], title[:120], record["credit"], record["time"], seen,
            record["lat"], record["lon"]]


class HazardsStore:
    listed = True                   # has entries in the `sources` list
    opens = True                    # the open route really opens the address (the fake's does not)

    def __init__(self, sources: list[HazardSource], switched_off=(), fetcher: Fetcher | None = None,
                 clock=time.time):
        self.sources = list(sources)
        self.fetcher = fetcher or Fetcher()
        self._clock = clock
        self._off = set(switched_off or ())          # the setting `hazards_off`
        self._task: asyncio.Task | None = None
        self._poke = asyncio.Event()
        self._shown: tuple | None = None
        self._filled: set[str] = set()               # the sources that answered since the layer came on
        self.alerted: dict[str, float] = {}          # hazard id -> when it was alerted about (or filled)
        self._alerts: list[list] = []                # HALERTs, newest first
        self.rev = 0
        self.on_change = None

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    def enabled(self, source: HazardSource) -> bool:
        return source.id not in self._off

    async def start(self) -> None:
        if self._task is not None:
            return
        now = self._clock()
        self._filled = set()
        self._alerts = []
        for source in self.sources:
            self._rest(source, now)
            self._fill_held(source, now)
        self.fetcher.join(self)
        self._shown = self._picture(now)
        self.rev += 1
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._alerts = []
        await self.fetcher.leave(self)

    def poke(self) -> None:
        self._poke.set()

    def set_switches(self, switched_off) -> None:
        """The setting `hazards_off`: takes effect at once. A source switched
        on again fills the map first, as when the layer comes on."""
        off = set(switched_off or ())
        if off == self._off:
            return
        for source in self.sources:
            if source.id in self._off and source.id not in off:
                self._filled.discard(source.id)
                self._rest(source, self._clock())
        self._off = off
        for source in self.sources:
            if source.id not in self._filled:
                self._fill_held(source, self._clock())
        self._alerts = [alert for alert in self._alerts if alert[0].split(":")[1] not in off]
        if self.running:
            self._look()
            self._poke.set()

    def hazards(self) -> list[dict]:
        return self._picture(self._clock())[0] if self.running else []

    def listing(self) -> dict:
        if not self.running:
            return off_listing()
        hazards, alerts, outbreaks = self._picture(self._clock())
        return {"on": True, "rev": self.rev, "hazards": hazards, "alerts": alerts, "outbreaks": outbreaks}

    def message(self) -> dict:
        if not self.running:
            return {**OFF_MESSAGE, "outbreaks": []}
        hazards, alerts, outbreaks = self._picture(self._clock())
        return {"t": "hazards", "rev": self.rev, "hazards": hazards, "alerts": alerts, "outbreaks": outbreaks}

    def open_address(self, hazard_id) -> str | None:
        """The page POST /api/open {"hazard"} opens: only while the layer is
        on and the hazard is on the map (or the outbreak notice is in the
        list); the address the source built from the feed, checked when it
        was read and again here (a plain https address on the host its card
        names)."""
        if not self.running or not isinstance(hazard_id, str):
            return None
        for source in self.sources:
            if self.enabled(source):
                record = source.items.get(hazard_id)
                if record is not None and self._showing(record, self._clock()):
                    return link_ok(record["link"], (record["site"],)) if record["link"] and record["site"] else None
                record = getattr(source, "notices", {}).get(hazard_id)
                if record is not None:
                    return link_ok(record["link"], (record["site"],)) if record["link"] and record["site"] else None
        return None

    def status(self) -> list[dict]:
        now = self._clock()
        hazards = self._picture(now)[0] if self.running else []
        entries = []
        for source in self.sources:
            shown = self.running and self.enabled(source)
            state, detail = self._state(source) if shown else ("off", "")
            # A source of outbreak notices counts its notices (a notice may be on the map in several countries,
            # or in the list only), the others their hazards on the map.
            notices = getattr(source, "notices", None)
            count = (len(notices) if shown else 0) if notices is not None else \
                sum(1 for record in hazards if record["source_id"] == source.id)
            entries.append({
                "id": source.id, "label": source.label, "kind": "hazards",
                "state": state, "detail": detail,
                "count": count,
                "age": int(now - source.answered) if shown and source.answered is not None else None,
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_detail,
                "enabled": self.enabled(source),
            })
        return entries

    # ---------------------------------------------------------------- inside

    @staticmethod
    def _showing(record: dict, now: float) -> bool:
        return record["until"] is None or record["until"] > now

    def _picture(self, now: float) -> tuple[list[dict], list[list], list[dict]]:
        """(the HAZARDs on show, the HALERTs, the outbreak NOTICEs), the gravest and newest first (the
        notices the newest first). The outbreak symbols are cut apart from the natural hazards (the highest
        level first), so that neither pushes the other out: their fixed severity 1 and their dates, days or
        weeks back, would otherwise put them last."""
        found = [record for source in self.sources if self.enabled(source)
                 for record in source.items.values() if self._showing(record, now)]
        outbreaks = sorted((record for record in found if record["kind"] == "outbreak"),
                           key=lambda record: (-(record["level"] or 0), -record["time"], record["id"]))
        outbreaks = outbreaks[:OUTBREAK_SYMBOLS_MOST]
        natural = [record for record in found if record["kind"] != "outbreak"]
        natural.sort(key=lambda record: (-record["severity"], -record["time"], record["id"]))
        found = natural[:HAZARDS_MOST - len(outbreaks)] + outbreaks
        found.sort(key=lambda record: (-record["severity"], -record["time"], record["id"]))
        alerts = [alert for alert in self._alerts if now - alert[6] < ALERT_LIST_SECONDS]
        notices = [record for source in self.sources if self.enabled(source)
                   for record in getattr(source, "notices", {}).values()]
        notices.sort(key=lambda record: (-record["time"], -record["level"], record["id"]))
        return ([public(record) for record in found], alerts,
                [public(record) for record in notices[:OUTBREAKS_MOST]])

    def _state(self, source: HazardSource) -> tuple[str, str]:
        """connecting | live | stale | error, and the line that goes with it."""
        if source.problem:
            held = source.items or getattr(source, "notices", None)
            return ("stale" if held else "error"), source.detail or f"{source.label}: {source.problem}"
        if source.answered is None:
            return "connecting", ""
        return "live", source.remark

    def _rest(self, source: HazardSource, now: float) -> None:
        """As the layer comes on: a source that failed and is still waiting says so, with the time left."""
        if source.problem and source.failures:
            self._say_trouble(source, source.problem, max(0.0, source.due_at() - now))
        elif not source.problem:
            source.detail = ""

    def _say_trouble(self, source: HazardSource, problem: str, wait: float) -> None:
        name = source.credit or source.label
        source.detail = f"{name}: {problem}; trying again in {_minutes(wait)}"

    def _fill_held(self, source: HazardSource, now: float) -> None:
        """A source that answered lately and is not due yet: what it holds goes
        on the map at once, so it counts as its first answer (it only fills).
        Not when it is failing and its answer is older than one period: then
        its next real answer is the first, and only fills."""
        if not self.enabled(source) or source.answered is None or source.due_at() <= now:
            return
        if source.problem and now - source.answered > source.period:
            return
        self._took(source, now)

    def _took(self, source: HazardSource, now: float) -> None:
        """A source answered: which of its hazards are alerts (see the top of this file)."""
        filling = source.id not in self._filled
        for record in source.items.values():
            if not record["alert"] or record["id"] in self.alerted or not self._showing(record, now):
                continue
            self.alerted[record["id"]] = now
            if not filling and now - record["time"] <= ALERT_FRESH_SECONDS:
                self._alerts.insert(0, alert_of(record, now))
        self._filled.add(source.id)
        self._prune(now)

    def _prune(self, now: float) -> None:
        self._alerts = [alert for alert in self._alerts if now - alert[6] < ALERT_LIST_SECONDS][:50]
        stale = [hazard_id for hazard_id, when in self.alerted.items() if now - when > ALERTED_KEEP_SECONDS]
        for hazard_id in stale:
            del self.alerted[hazard_id]
        if len(self.alerted) > ALERTED_MOST:
            newest = sorted(self.alerted.items(), key=lambda item: item[1])[-ALERTED_MOST:]
            self.alerted = dict(newest)

    def _look(self) -> None:
        """Did anything a window can see change? Then `rev` grows and the windows are told."""
        if not self.running:
            return
        now = self._clock()
        self._prune(now)
        picture = self._picture(now)
        if picture != self._shown:
            self._shown = picture
            self.rev += 1
            if self.on_change is not None:
                try:
                    self.on_change()
                except Exception:
                    log.exception("the hazards store's on_change failed")

    async def _prepare(self) -> None:
        """What a source kept at an earlier start (once): on the map at once, and it only fills."""
        for source in self.sources:
            try:
                took = await source.prepare(self._clock())
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("hazard source %s could not read what it kept", source.id)
                continue
            if took and self.enabled(source) and source.id not in self._filled:
                self._fill_held(source, self._clock())

    async def _run(self) -> None:
        try:
            await self._prepare()
            while True:
                self._look()
                now = self._clock()
                due = [source for source in self.sources if self.enabled(source) and source.due_at() <= now]
                if not due:
                    waits = [source.due_at() - now for source in self.sources if self.enabled(source)]
                    self._poke.clear()
                    try:
                        async with asyncio.timeout(max(0.05, min([LOOK_SECONDS, *waits]))):
                            await self._poke.wait()
                    except TimeoutError:
                        pass
                    continue
                await self._poll(min(due, key=lambda source: source.due_at()))
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the hazards store stopped")
            for source in self.sources:
                source.problem = source.problem or "stopped after an unexpected fault"
                source.detail = "Hazards: stopped after an unexpected fault"

    async def _poll(self, source: HazardSource) -> None:
        """Ask one source, in its turn, and take in what it answers."""
        source.requests += 1
        try:
            await source.fetch(self.fetcher, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("hazard source %s failed", source.id)
                error = SourceError("its answer could not be read")
            pause = source.failed(error, self._clock())
            self._say_trouble(source, str(error), pause)
            log.warning("hazard source %s failed: %s (next try in %d s)", source.id, error, pause)
            return
        source.succeeded(self._clock())
        source.detail = ""
        if self.enabled(source):
            self._took(source, self._clock())
