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
"""

import math
from datetime import datetime, timedelta, timezone

from .base import MarketSource, Reading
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


class FakeMarkets(MarketsStore):
    def __init__(self, news):
        # The same moment the fake news counts from, so Brent's day is one day in both.
        self.started = news.started
        super().__init__([FakeMarketSource(news, self.started)], fetcher=news.fetcher,
                         clock=lambda: self.started)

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
