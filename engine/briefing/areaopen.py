"""Area summaries written when the app opens (docs/ARCHITECTURE.md, "Watched areas (part 2)").

    run = AreaOpenRun(summaries, setting=lambda: False, news_on=lambda: True, areas=lambda: ids,
                      has_new=has_new, briefing_running=lambda: False, ai_busy=lambda: False)
    run.start()                             # the engine starts (app._lifetime)
    run.poke()                              # the setting changed, or News came on: look again now
    await run.stop()                        # the engine closes

Off by default (the setting area_summaries_on_open). On, a few minutes after the app opens (START_DELAY_S, so
that the feeds and the watched areas can fill first, and after the World briefing's daily run would have
started), it writes one summary for each watched area that has new items, one after another, in the areas' order.
At most once per area per app start: an area is noted (in memory only) before its summary starts, whatever comes
of it. It never runs while a World briefing is being made, a summary is being written or the local AI is busy
(a TL;DR): it waits and looks again. It never spends an area's try while Ollama does not answer or has no model
the app may use (it looks again later). Never on battery or when Windows cannot say (power.py): then it stops
for this start. A summary the user stops ends the run for this start. It switches nothing on, opens no panel and
moves no map. Outcomes are logged as codes only.
"""

import asyncio
import logging
import time

from .power import on_mains
from .service import _reap
from .summaries import SummaryBusy

log = logging.getLogger(__name__)

START_DELAY_S = 180.0
RETRY_S = 60.0                      # busy, still settling, or the local AI not ready: look again this much later
DONE_NAP_S = 300.0                  # nothing to do (or off): look again this much later, or when poked
SETTLE_MOST_S = 600.0               # waited at most this long for the feeds' first answers and the areas' matching
ENDS = ("battery", "power-unknown", "stopped", "disabled")


class AreaOpenRun:
    def __init__(self, summaries, *, setting, news_on, areas, has_new, briefing_running, ai_busy, ai_ready=None,
                 settling=lambda: False, power=on_mains, monotonic=time.monotonic,
                 start_delay: float = START_DELAY_S, retry_s: float = RETRY_S, done_nap: float = DONE_NAP_S,
                 settle_most: float = SETTLE_MOST_S):
        self.summaries = summaries
        self._setting = setting                 # () -> bool
        self._news_on = news_on                 # () -> bool
        self._areas = areas                     # () -> [area ids], in the areas' order
        self._has_new = has_new                 # async (area id) -> bool: new items, not summed up already
        self._briefing_running = briefing_running
        self._ai_busy = ai_busy                 # () -> bool: a request to the local AI is under way (a TL;DR)
        self._ai_ready = ai_ready               # async () -> bool, or None: not asked
        self._settling = settling               # () -> bool: the feeds or the areas' matching are not done yet
        self._power = power                     # () -> True | False | None
        self._monotonic = monotonic
        self.start_delay = start_delay
        self.retry_s = retry_s
        self.done_nap = done_nap
        self.settle_most = settle_most
        self.tried: set[str] = set()            # THIS START ONLY: never written
        self.outcome: str | None = None
        self.outcomes: list[str] = []           # for the tests (at most the last 50)
        self.started_jobs = 0
        self._wake = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._since: float | None = None

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    def start(self) -> None:
        if self.running:
            return
        self._task = asyncio.get_running_loop().create_task(self._run())
        self._task.add_done_callback(_reap)

    def poke(self) -> None:
        self._wake.set()

    async def stop(self) -> None:
        task = self._task
        if task is not None and not task.done():
            task.cancel()
            await asyncio.wait({task})

    def _busy(self) -> bool:
        return bool(self._briefing_running() or self.summaries.running or self._ai_busy())

    async def _nap(self, seconds: float) -> None:
        try:
            async with asyncio.timeout(seconds):
                await self._wake.wait()
        except TimeoutError:
            pass
        self._wake.clear()

    async def _run(self) -> None:
        await asyncio.sleep(self.start_delay)
        self._wake.clear()
        self._since = self._monotonic()
        while True:
            try:
                code = await self._pass()
            except Exception as error:
                log.warning("Area summaries on opening failed: %s", type(error).__name__)
                code = "failed"
            self.outcome = code
            self.outcomes = (self.outcomes + [code])[-50:]
            if code != "next":
                log.info("Area summaries on opening: %s", code)
            if code in ENDS:
                return
            if code == "next":
                continue
            await self._nap(self.retry_s if code in ("busy", "settling", "ai-absent", "failed") else self.done_nap)

    async def _pass(self) -> str:
        """One go: a summary started and waited for ("next"), or why not (a code)."""
        summaries = self.summaries
        if not summaries.enabled:
            return "disabled"
        if not self._setting():
            return "off"
        if not self._news_on():
            return "news-off"
        if self._settling() and self._monotonic() - (self._since or 0.0) < self.settle_most:
            return "settling"
        chosen = None
        for area_id in self._areas():
            if area_id not in self.tried and await self._has_new(area_id):
                chosen = area_id
                break
        if chosen is None:
            return "done"
        if self._busy():
            return "busy"
        power = self._power()
        if power is None:
            return "power-unknown"
        if power is False:
            return "battery"
        if self._ai_ready is not None and not await self._ai_ready():
            return "ai-absent"
        if self._busy() or not self._setting() or not self._news_on():
            return "busy"
        self.tried.add(chosen)
        try:
            job = summaries.start(chosen, by="open")
        except SummaryBusy:
            self.tried.discard(chosen)
            return "busy"
        self.started_jobs += 1
        # Waited for without passing a cancellation of this run on to it (the app closes the summary itself).
        await asyncio.wait({job.task})
        if job.state == "stopped":
            return "stopped"
        return "next"
