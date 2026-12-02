"""The market figures held right now: in memory, in their fixed order, with
the counter `rev`, their ages, the status entries and the message.

    store = MarketsStore(sources, fetcher=news.fetcher)
    store.on_change = callback            # called (no arguments) whenever `rev` grows
    await store.start()                   # the Markets layer was switched on
    store.listing()                       # the dict of GET /api/markets
    store.message()                       # the websocket message "markets"
    store.status()                        # one entry per source for the `sources` list
    await store.stop()                    # the layer was switched off

Nothing is fetched until start(), and every request stops with stop(). What
is held stays in memory across stop() and start(), and so does each source's
pacing: off and on again inside a source's period asks nobody. While stopped,
nothing is given out. NOTHING HERE IS EVER WRITTEN TO DISK: the figures live
in memory only. (The chart's history, engine/markets/history.py, is the one
thing of the markets kept on disk.)
"""

import asyncio
import logging
import time
from datetime import datetime, timezone

from ..cameras.base import SourceError
from ..news.fetch import Fetcher
from ..news.store import _minutes
from .base import BY_ID, SPECS, MarketSource, figure

log = logging.getLogger(__name__)

# The loop looks round at least this often: for a figure that grew a day
# older at midnight (UTC), and for the Brent page, which is this store's to
# ask from the moment the News layer stops asking it.
IDLE_SECONDS = 30.0


def off_listing() -> dict:
    """GET /api/markets while the layer is off."""
    return {"on": False, "rev": 0, "figures": []}


OFF_MESSAGE = {"t": "markets", "rev": 0, "figures": []}


class MarketsStore:
    listed = True                   # has entries in the `sources` list

    def __init__(self, sources: list[MarketSource], fetcher: Fetcher | None = None, clock=time.time):
        self.sources = list(sources)
        for source in self.sources:
            source.changed = self.poke      # a figure that came in by another road (Brent, by the news)
        self.fetcher = fetcher or Fetcher()
        self._clock = clock
        self._task: asyncio.Task | None = None
        self._poke = asyncio.Event()
        self._shown: list[dict] = []    # the figures as last counted into `rev`
        self.rev = 0
        self.on_change = None
        self.history = None             # the chart's history (make_markets puts it here)

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    async def start(self) -> None:
        if self._task is not None:
            return
        now = self._clock()
        for source in self.sources:
            self._rest(source, now)
        self.fetcher.join(self)
        self._shown = self._figures()
        self.rev += 1                   # from nothing to what is held: a change a window can see
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        # The connections close unless the news is still using the queue.
        await self.fetcher.leave(self)

    def poke(self) -> None:
        """Something outside changed (the News layer went on or off, the
        Brent figure came in): look round now rather than at the next turn."""
        self._poke.set()

    def figures(self) -> list[dict]:
        """Every figure held, in the fixed order; nothing while the layer is off."""
        return self._figures() if self.running else []

    def holder(self, figure_id: str):
        """(the source that gives this figure, its reading held now or None);
        (None, None) when no source gives it. For the chart's history, which
        lays the figure on show over its past."""
        for source in self.sources:
            if figure_id in source.figures:
                return source, self._held(source).get(figure_id)
        return None, None

    def listing(self) -> dict:
        if not self.running:
            return off_listing()
        return {"on": True, "rev": self.rev, "figures": self._figures()}

    def message(self) -> dict:
        if not self.running:
            return dict(OFF_MESSAGE)
        return {"t": "markets", "rev": self.rev, "figures": self._figures()}

    def status(self) -> list[dict]:
        now = self._clock()
        entries = []
        for source in self.sources:
            state, detail = self._state(source)
            entries.append({
                "id": source.id, "label": source.label, "kind": "markets",
                "state": state, "detail": detail,
                "count": len(self._held(source)) if self.running else 0,
                "age": int(now - source.answered) if self.running and source.answered is not None else None,
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_words(),
            })
        return entries

    # ---------------------------------------------------------------- inside

    def _today(self):
        return datetime.fromtimestamp(self._clock(), timezone.utc).date()

    def _held(self, source: MarketSource) -> dict:
        return {figure_id: reading for figure_id, reading in source.held().items()
                if figure_id in BY_ID and figure_id in source.figures}

    def _figures(self) -> list[dict]:
        today = self._today()
        found: dict[str, dict] = {}
        for source in self.sources:
            for figure_id, reading in self._held(source).items():
                found.setdefault(figure_id, figure(
                    BY_ID[figure_id], reading, today, credit=source.figure_credit,
                    credit_link=source.link_of(figure_id), source=source.credit, source_id=source.id))
        return [found[spec.id] for spec in SPECS if spec.id in found]

    def _state(self, source: MarketSource) -> tuple[str, str]:
        """off | connecting | live | stale | error, and the line that goes with it."""
        if not self.running:
            return "off", ""
        holds = bool(self._held(source))
        if source.trouble():
            # An older answer is still on show (stale), or there is nothing (error).
            return ("stale" if holds else "error"), source.detail or f"{source.label}: {source.trouble()}"
        if source.answered is None and not holds:
            return "connecting", ""
        return "live", source.remark

    def _rest(self, source: MarketSource, now: float) -> None:
        """As the layer comes on: a source that failed and is still waiting
        for its next try says so, with the time left as it now is."""
        problem = source.trouble()
        if problem:
            wait = max(0.0, source.due_at() - now)
            source.detail = f"{source.label}: {problem}; trying again in {_minutes(wait)}"
        else:
            source.detail = ""

    def _look(self) -> None:
        """Did anything a window can see change? Then `rev` grows and the windows are told."""
        figures = self._figures()
        if figures != self._shown:
            self._shown = figures
            self.rev += 1
            if self.on_change is not None:
                try:
                    self.on_change()
                except Exception:
                    log.exception("the markets store's on_change failed")

    async def _run(self) -> None:
        try:
            while True:
                self._look()
                now = self._clock()
                due = [source for source in self.sources if source.due_at() <= now]
                if not due:
                    waits = [source.due_at() - now for source in self.sources]
                    self._poke.clear()
                    try:
                        async with asyncio.timeout(max(0.05, min([IDLE_SECONDS, *waits]))):
                            await self._poke.wait()
                    except TimeoutError:
                        pass
                    continue
                await self._poll(min(due, key=lambda source: source.due_at()))
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the markets store stopped")
            for source in self.sources:
                source.problem = source.problem or "stopped after an unexpected fault"
                source.detail = "Markets: stopped after an unexpected fault"

    async def _poll(self, source: MarketSource) -> None:
        """Ask one source, in its turn, and take in what it answers."""
        source.requests += 1
        try:
            await source.fetch(self.fetcher, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("markets source %s failed", source.id)
                error = SourceError("its answer could not be read")
            pause = source.failed(error, self._clock())
            source.detail = f"{source.label}: {error}; trying again in {_minutes(pause)}"
            log.warning("markets source %s failed: %s (next try in %d s)", source.id, error, pause)
            return
        source.succeeded(self._clock())
        source.detail = ""
        # The chart's history keeps the dollar index's figures as they come (history.took).
        took = getattr(self.history, "took", None)
        if took is not None:
            took(source)
