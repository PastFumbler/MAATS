"""What the From satellites feeds share (docs/ARCHITECTURE.md, "From satellites",
"The feeds"): on and off, one task while on and none while off, the round
every `cadence` seconds, the trouble words and the retries after a failure
(1, 2, 4, 8, 16, then every 30 minutes, never sooner than a feed's own
`least_retry`; a host's own "slow down" is honoured). An error nobody
expected is a failed round like any other: the feed tries again later.

A feed is given its network door (SpaceNet, or a test's stand-in) and a clock
(time.time, or a test's): nothing else reaches outside.
"""

import asyncio
import logging
import time

from ..cameras.base import Busy, SourceError
from .net import BUSY_WORDS, NO_ANSWER

log = logging.getLogger(__name__)

FIRST_RETRY = 60.0
MAX_RETRY = 30 * 60.0


class Trouble(SourceError):
    """A failure whose text is plain words the card can show as they are (ending with a full stop);
    `retry_after`: the least wait before the next try (seconds)."""

    def __init__(self, words: str, retry_after: float = 0.0):
        super().__init__(words)
        self.retry_after = retry_after


def retry_after_failures(failures: int) -> float:
    """Seconds before the next try after `failures` failures in a row: 1, 2, 4, 8, 16, 30, 30 ... minutes."""
    return min(FIRST_RETRY * 2 ** max(failures - 1, 0), MAX_RETRY)


class Feed:
    name = ""                          # the layer: "clouds", "aurora" ...
    cadence = 600.0                    # seconds between rounds
    tick: float | None = None          # between rounds, look at the clock this often (tick_now), or never
    least_retry = 0.0                  # after a failure, never try again sooner than this (seconds)

    def __init__(self, net, clock=time.time):
        self.net = net
        self._clock = clock
        self.on = False
        self.rev = 0
        self.on_change = None
        self.next_at = 0.0             # (the feed's clock) when the next round is due
        self.failures = 0
        self.trouble = ""
        self.retry_at: float | None = None
        self.fetched: float | None = None    # the last good round
        self.stale = False             # switched on with data too old to show: "Loading..." until a round lands
        self.rounds = 0                # rounds made (the tests; POST /api/test/space)
        self._task: asyncio.Task | None = None
        self._wake: asyncio.Event | None = None

    # ------------------------------------------------------------- outside

    @property
    def task(self) -> asyncio.Task | None:
        return self._task

    @property
    def loading(self) -> bool:
        return self.on and (self.fetched is None or self.stale) and not self.failures

    async def switch(self, on: bool) -> None:
        if on == self.on:
            return
        self.on = on
        if on:
            if self.fetched is not None and self._clock() - self.fetched > 2 * self.cadence:
                self.stale = True
            self._wake = asyncio.Event()
            self._task = asyncio.create_task(self._loop(self._wake))
        else:
            await self._halt()
        self.changed()

    def wake(self) -> None:
        """The round is due now (a setting changed): the loop looks at once."""
        self.next_at = 0.0
        if self._wake is not None:
            self._wake.set()

    async def close(self) -> None:
        self.on = False
        await self._halt()

    def changed(self) -> None:
        self.rev += 1
        if self.on_change is None:
            return
        try:
            self.on_change()
        except Exception:
            log.exception("from satellites: on_change failed")

    def state(self) -> tuple[str, str]:
        """(state, detail) for the status entry: off, connecting, live, stale or error."""
        if not self.on:
            return "off", ""
        if self.failures:
            minutes = max(1, round(max(0.0, (self.retry_at or 0) - self._clock()) / 60.0))
            words = f"{self.trouble} Trying again in {minutes} min."
            return ("stale" if self.fetched is not None else "error"), words
        if self.fetched is None or self.stale:
            return "connecting", ""
        return "live", ""

    async def run_round(self) -> None:
        """One round now (the loop calls it when due; the tests may call it themselves)."""
        self.rounds += 1
        had_trouble = bool(self.failures) or self.stale or self.fetched is None
        try:
            moved = await self.fetch()
        except Busy as error:
            self._failed(BUSY_WORDS, error.retry_after)
            return
        except Trouble as error:
            self._failed(str(error), error.retry_after)
            return
        except SourceError as error:
            log.info("from satellites: %s failed (%s)", self.name, error)
            self._failed(NO_ANSWER, 0.0)
            return
        now = self._clock()
        self.failures, self.trouble, self.retry_at = 0, "", None
        self.fetched, self.stale = now, False
        self.next_at = now + self.cadence
        if moved or had_trouble:
            self.changed()

    # ------------------------------------------------------------ to write

    def tick_now(self) -> None:
        """Between rounds, every `tick` seconds (a feed whose answer runs out with time looks again)."""
        return None

    async def fetch(self) -> bool:
        """Asks the source once; True when what the map shows changed. Raises SourceError, Busy or Trouble."""
        raise NotImplementedError

    # -------------------------------------------------------------- inside

    def _failed(self, words: str, retry_after: float) -> None:
        self.failures += 1
        pause = max(retry_after_failures(self.failures), retry_after, self.least_retry)
        now = self._clock()
        self.trouble = words
        self.retry_at = now + pause
        self.next_at = now + pause
        self.changed()

    async def _halt(self) -> None:
        # Both let go before the wait: a switch on during it starts a loop of its own (with its own Event),
        # which nothing here may touch.
        task, self._task = self._task, None
        self._wake = None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _loop(self, wake: asyncio.Event) -> None:
        try:
            while self.on:
                wake.clear()
                try:
                    if self._clock() >= self.next_at:
                        await self.run_round()
                    else:
                        self.tick_now()
                except asyncio.CancelledError:
                    raise
                except Exception:
                    # Not a source's known trouble (a bug, or a library's own error): a failed round,
                    # tried again later like any other, so the card's "Trying again" stays true.
                    log.exception("from satellites: a %s round failed", self.name)
                    self._failed(NO_ANSWER, MAX_RETRY)
                wait = max(1.0, self.next_at - self._clock())
                if self.tick is not None:
                    wait = min(wait, self.tick)
                try:
                    async with asyncio.timeout(wait):
                        await wake.wait()
                except TimeoutError:
                    pass
        except asyncio.CancelledError:
            raise
        except Exception:              # the loop itself (not a round): nothing left to try
            log.exception("from satellites: the %s feed stopped", self.name)
            self.failures += 1
            self.trouble = NO_ANSWER
            self.retry_at = self._clock() + MAX_RETRY
            self.changed()
