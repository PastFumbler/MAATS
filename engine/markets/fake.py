"""The made-up market figures of --source fake: ten fixed figures. Nobody is
contacted.

The list is exactly the table in docs/ARCHITECTURE.md ("Markets", "--source
fake"): complete the moment the layer is switched on, then unchanged (`rev`
is 1 and stays 1). Dates are counted back from the UTC day the engine
started, and the ages are counted against that same day, so what a test sees
does not depend on when it looks.

`brent` is not written here: it is the made-up oil figure of the fake news
(engine/news/fake.py), taken from the same object the News panel's oil line
is made from, so the two say the same.

THE CHART. Every figure has a made-up history (FakeHistory): one point for
every calendar day from FAKE_DAYS before its date up to its date, ending
exactly on the figure (and on its previous value the day before). Going back
from there each day comes from the one after it by a small random step drawn
from random.Random("maats-history-<id>"), so the k-th day back has the same
value in every run, whatever day the engine started. `jet` is the one shown
in part: only the 40 days up to its date, without the day just before it.
Nothing is fetched and nothing is written. For the window's tests,
POST /api/test/markets-history makes every answer slow or a failure.
"""

import asyncio
import math
import random
from datetime import date, datetime, timedelta, timezone

from .base import BY_ID, MarketSource, Reading
from .history import answer_of
from .store import MarketsStore

CREDIT = "Test markets (made-up data)"
# id -> (value, previous or None, days back, note)
TABLE = {
    "wti": (76.1, 77.0, 7, None),
    "natgas": (3.3, 3.3, 7, None),
    "diesel": (2.45, 2.41, 7, "This is made-up test data."),
    "jet": (2.2, None, 7, None),
    "usd-eur": (0.92, 0.915, 1, None),
    "usd-gbp": (0.78, 0.7825, 1, None),
    "usd-jpy": (150.25, 149.75, 1, None),
    "usd-cny": (7.1, 7.09, 1, None),
    "usd-index": (120.5, 121.0, 12, None),
}
# Shown instead of a figure's usual note ("" = none): the made-up figures say nothing of bunker prices.
NO_NOTE = ""


class FakeMarketSource(MarketSource):
    """The status entry of the made-up figures. It asks nobody, ever."""

    id, label = "fake-markets", "Test markets"
    credit = link = credit_detail = ""      # empty like the fake fleet's: the "Test data" badge shows
    figure_credit = CREDIT
    period = math.inf
    figures = ("brent", *TABLE)

    def __init__(self, news, started: float):
        super().__init__()
        self.oil = news.oil_source()
        self.day = datetime.fromtimestamp(started, timezone.utc).date()
        self.answered = started
        self.next_at = math.inf
        for figure_id, (value, previous, back, note) in TABLE.items():
            on = self.day - timedelta(days=back)
            self.readings[figure_id] = Reading(
                value, on.isoformat(), previous,
                (on - timedelta(days=1)).isoformat() if previous is not None else None, note or NO_NOTE)

    def held(self) -> dict[str, Reading]:
        held = dict(self.readings)
        oil = getattr(self.oil, "oil", None)
        if oil:
            on = datetime.fromisoformat(oil["date"]).date()
            held["brent"] = Reading(oil["brent"], oil["date"], oil["previous"],
                                    (on - timedelta(days=1)).isoformat(), NO_NOTE)
        return held

    def link_of(self, figure_id: str) -> str | None:
        return None

    async def fetch(self, fetcher, now: float) -> None:
        return None


FAKE_DAYS = 1841                    # days of made-up history before a figure's date
PARTIAL = {"jet": 40}               # id -> days of history it has (the one shown in part)
PARTIAL_NOTE = "Made-up history: only the last 40 days."
# How far a made-up day moves from the next, at most, as a share (well inside every swing).
STEPS = {"energy": 0.02, "currency": 0.006, "usd-index": 0.004}
TEST_MODES = ("normal", "slow", "fail")
SLOW_SECONDS = 3.0
FAIL_WORDS = "Test markets: the history could not be fetched (made-up failure)."


def made_up_history(figure_id: str, reading: Reading) -> list[tuple[str, float]]:
    """The made-up history of one figure, oldest first (see the top of this file)."""
    spec = BY_ID[figure_id]
    draw = random.Random(f"maats-history-{figure_id}")
    step = STEPS.get(figure_id, STEPS[spec.group])
    low, high = spec.low * 1.5, spec.high / 1.5
    end = date.fromisoformat(reading.date)
    values = [reading.value]
    value = reading.previous if reading.previous is not None else reading.value
    for back in range(1, FAKE_DAYS + 1):
        if back > 1:
            # A small step, pulled gently back towards the figure so that five years stay sane.
            pull = 0.01 * math.log(reading.value / value)
            value = value * math.exp(draw.uniform(-step, step) + pull)
            value = min(high, max(low, value))
        values.append(value)
    points = [((end - timedelta(days=back)).isoformat(), values[back]) for back in range(FAKE_DAYS, -1, -1)]
    if figure_id in PARTIAL:
        days = PARTIAL[figure_id]
        before = (end - timedelta(days=1)).isoformat()
        points = [point for point in points[-days:] if point[0] != before]
    return points


class FakeHistory:
    """The made-up history of --source fake. Nobody is asked, nothing is written."""

    def __init__(self, store):
        self.store = store
        self.mode = "normal"
        self._made: dict = {}

    def set_mode(self, mode: str) -> None:
        self.mode = mode

    async def answer(self, figure_id: str, range_name: str) -> tuple[int, dict]:
        if self.mode == "slow":
            await asyncio.sleep(SLOW_SECONDS)
        if self.mode == "fail":
            return 502, {"error": FAIL_WORDS}
        spec = BY_ID[figure_id]
        _, reading = self.store.holder(figure_id)
        if reading is None:
            return 502, {"error": f"There is no history of {spec.short} at the moment."}
        key = (figure_id, reading)
        if key not in self._made:
            self._made[key] = made_up_history(figure_id, reading)
        today = datetime.fromtimestamp(self.store.started, timezone.utc).date()
        return 200, answer_of(spec, range_name, self._made[key], today, via="fake",
                              checked=self.store.started, credit=CREDIT, credit_link=None,
                              source="Test markets", source_id="fake-markets",
                              note=PARTIAL_NOTE if figure_id in PARTIAL else None)

    async def stop(self) -> None:
        return None


class FakeMarkets(MarketsStore):
    def __init__(self, news):
        # The same moment the fake news counts from, so Brent's day is one day in both.
        self.started = news.started
        super().__init__([FakeMarketSource(news, self.started)], fetcher=news.fetcher,
                         clock=lambda: self.started)
        self.history = FakeHistory(self)

    def _figures(self) -> list[dict]:
        figures = super()._figures()
        for figure in figures:
            figure["source"] = "Test markets"
            figure["note"] = figure["note"] or None
        return figures

    async def start(self) -> None:
        if self.running:
            return
        await super().start()
        # The made-up figures never change, so `rev` is 1 and stays 1.
        self.rev = 1
