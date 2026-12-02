"""Market figures that move the cost of moving cargo: the layer "markets".

Five energy prices (Brent, WTI, natural gas, diesel, jet fuel: U.S. EIA),
the US dollar against the euro, the pound, the yen and the yuan (European
Central Bank) and the broad dollar index (Federal Reserve). None is live:
every figure carries the day it is for. docs/ARCHITECTURE.md ("Markets") is
the contract; docs/research/markets.md the research behind every choice.

    markets = make_markets("live", news)   # handed the news store: ONE Brent reader, ONE queue
    await markets.start()        # the layer was switched on: only now is anybody asked
    markets.listing()            # GET /api/markets
    markets.message()            # the websocket message "markets"
    await markets.stop()         # the layer was switched off: every request stops

Nothing of the markets is ever written to disk. No key, no sign-up.
"""

from .base import SPECS, MarketSource
from .eia import EiaPrices
from .fake import FakeMarkets
from .fed import FedDollar
from .fx import EcbRates
from .store import OFF_MESSAGE, MarketsStore, off_listing

LIVE_IDS = ("eia-prices", "ecb-fx", "fed-dollar")

__all__ = ["LIVE_IDS", "OFF_MESSAGE", "SPECS", "EcbRates", "EiaPrices", "FakeMarkets", "FedDollar",
           "MarketSource", "MarketsStore", "make_markets", "off_listing"]


def make_markets(choice: str, news) -> MarketsStore:
    """The market figures for the --source flag: live, fake, or none (a
    store without sources: the switch then drives nothing). `news` is the
    news store: its one OilPrice object gives the `brent` figure and its one
    polite queue carries every request. Nothing here contacts anything."""
    if choice == "fake":
        return FakeMarkets(news)
    if choice == "live":
        return MarketsStore([EiaPrices(news), EcbRates(), FedDollar()], fetcher=news.fetcher)
    return MarketsStore([], fetcher=news.fetcher)
