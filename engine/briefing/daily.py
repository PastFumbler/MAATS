"""The World briefing's daily run (docs/ARCHITECTURE.md, "World briefing (part 2)").

    daily = DailyRun(briefing, setting=lambda: "07:00", news_on=lambda: True)
    daily.start()                       # the engine starts (app._lifetime)
    await daily.changed()               # PUT /api/settings changed briefing_daily
    await daily.stop()                  # the engine closes

Off by default ("" in the setting briefing_daily). With a time "HH:MM" on the
PC's clock, the engine makes one briefing a day: at that time while the app is
open, or at the first start after it that day (START_DELAY_S after the start,
so that the feeds can fill first). Never more than one a day: the day is noted
in memory, and in briefings\\daily.json just after the run starts, so a restart
does not run it again. Never on battery or when Windows cannot say (power.py),
never while the News layer is off, never when a briefing of that day exists
already. It switches nothing on, opens no panel and moves no map. A skip is
noted in memory only (a restart that day may try again). A time chosen after it
has passed today waits for tomorrow: that day and time are noted (in memory and
in daily.json, apart from the day of a real run), so a restart today does not
run it either; choosing a time still to come today clears the note, and that
time runs today.

It never spins: one task sleeps until the next moment due (at most NAP_MOST_S at
a time, so a clock change or the PC waking from sleep is seen within that) or
until the setting changes. Outcomes are logged as codes only.
"""

import asyncio
import logging
import re
import time
from datetime import date, datetime, timedelta

from . import facts
from .power import on_mains
from .service import BriefingBusy

log = logging.getLogger(__name__)

NAP_MOST_S = 600.0
START_DELAY_S = 120.0
BUSY_RETRY_S = 60.0                 # a briefing was being made by hand: look again this much later
TIME = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


def at(day: str, hhmm: str) -> float:
    """The moment of `day` at `hhmm` on the PC's clock (facts.ZONE when a test sets one)."""
    on = date.fromisoformat(day)
    hour, minute = (int(part) for part in hhmm.split(":"))
    zone = facts.ZONE
    if zone is not None:
        return datetime(on.year, on.month, on.day, hour, minute, tzinfo=zone).timestamp()
    return datetime(on.year, on.month, on.day, hour, minute).timestamp()


def next_day(day: str) -> str:
    return (date.fromisoformat(day) + timedelta(days=1)).isoformat()


class DailyRun:
    def __init__(self, service, *, setting, news_on, power=on_mains, clock=time.time,
                 start_delay: float = START_DELAY_S, nap_most: float = NAP_MOST_S, retry_s: float = BUSY_RETRY_S,
                 busy=lambda: False):
        self.service = service
        self._busy = busy               # () -> bool: the local AI is busy elsewhere (an area summary): wait
        self._setting = setting         # () -> the briefing_daily value
        self._news_on = news_on         # () -> bool
        self._power = power             # () -> True | False | None
        self._clock = clock
        self.start_delay = start_delay
        self.nap_most = nap_most
        self.retry_s = retry_s
        self.tried_day: str | None = None   # the day a run was tried (made, or skipped for a reason)
        self.passed: tuple[str, str] | None = None  # (day, "HH:MM"): chosen that day after it had passed
        self.retry_at: float | None = None
        self.started: float | None = None
        self.outcome: str | None = None
        self.dues = 0                   # how often due() was worked out (tests: no spinning)
        self._wake = asyncio.Event()
        self._task: asyncio.Task | None = None

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    def time(self) -> str | None:
        value = self._setting()
        return value if isinstance(value, str) and TIME.match(value) else None

    def start(self) -> None:
        if self.running:
            return
        self.started = self._clock()
        self._task = asyncio.get_running_loop().create_task(self._run())
        self._task.add_done_callback(_reap)

    def poke(self) -> None:
        """Work out the next moment again now."""
        self._wake.set()

    async def changed(self) -> None:
        """The setting changed. A time that has already passed today does not run today (noted with its time in
        daily.json too, so a restart today does not run it either). A time still to come today clears that note:
        a passing choice of an earlier time (a slip, or arrow keys through the list) never cancels today's run."""
        if not self.running:
            return
        hhmm = self.time()
        if hhmm is not None:
            now = self._clock()
            day = facts.local_day(now)
            if now < at(day, hhmm):
                self.passed = None
            elif self.tried_day != day and self.passed != (day, hhmm):
                self.passed = (day, hhmm)
                try:
                    await asyncio.to_thread(self.service.folder.write_passed, day, hhmm)
                except Exception as error:
                    log.warning("World briefing daily run: the time could not be noted: %s", type(error).__name__)
        self.poke()

    async def stop(self) -> None:
        task = self._task
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def due(self, now: float) -> float | None:
        """The next moment a run is due, or None while the setting is off."""
        self.dues += 1
        hhmm = self.time()
        if hhmm is None:
            return None
        day = facts.local_day(now)
        if self.tried_day == day or self.passed == (day, hhmm):
            return at(next_day(day), hhmm)
        earliest = (self.started if self.started is not None else now) + self.start_delay
        if self.retry_at is not None:
            earliest = max(earliest, self.retry_at)
        moment = at(day, hhmm)
        return max(moment, earliest) if now < moment else max(now, earliest)

    async def _run(self) -> None:
        try:
            marker = await asyncio.to_thread(self.service.folder.read_daily)
            passed = await asyncio.to_thread(self.service.folder.read_passed)
        except Exception:
            marker = passed = None
        today = facts.local_day(self._clock())
        if marker is not None and marker == today:
            self.tried_day = marker
        if passed is not None and passed[0] == today:
            self.passed = passed
        while True:
            now = self._clock()
            due = self.due(now)
            if due is not None and due <= now:
                self.outcome = await self._try(now)
                log.info("World briefing daily run: %s", self.outcome)
                continue
            nap = None if due is None else max(0.0, min(due - now, self.nap_most))
            try:
                async with asyncio.timeout(nap):
                    await self._wake.wait()
            except TimeoutError:
                continue
            self._wake.clear()

    async def _try(self, now: float) -> str:
        """One go: made, or why not (a code). The day is marked tried FIRST, so the loop can never spin."""
        day = facts.local_day(now)
        before = self.tried_day
        self.tried_day = day
        self.retry_at = None
        service = self.service
        try:
            if not service.enabled:
                return "disabled"
            if service.running or self._busy():
                self.tried_day, self.retry_at = before, now + self.retry_s
                return "busy"
            latest = service.latest
            if (isinstance(latest, dict) and latest.get("day") == day) \
                    or (await asyncio.to_thread(service.folder.read_day, day)) is not None:
                return "made-already"
            if not self._news_on():
                return "news-off"
            power = self._power()
            if power is None:
                return "power-unknown"
            if power is False:
                return "battery"
            try:
                service.start(by="daily")
            except BriefingBusy:
                self.tried_day, self.retry_at = before, now + self.retry_s
                return "busy"
            if not await asyncio.to_thread(service.folder.write_daily, day):
                log.warning("World briefing daily run: the day could not be noted")
            return "made"
        except Exception as error:
            log.warning("World briefing daily run failed: %s", type(error).__name__)
            return "failed"


def _reap(task: asyncio.Task) -> None:
    if not task.cancelled():
        task.exception()
