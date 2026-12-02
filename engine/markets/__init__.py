"""Market figures that move the cost of moving cargo: the layer "markets".

Five energy prices (Brent, WTI, natural gas, diesel, jet fuel: U.S. EIA),
the US dollar against the euro, the pound, the yen and the yuan (European
Central Bank) and the broad dollar index (Federal Reserve). None is live:
every figure carries the day it is for. docs/ARCHITECTURE.md ("Markets") is
the contract.

    markets = make_markets("live", news)   # handed the news store: ONE Brent reader, ONE queue
    await markets.start()        # the layer was switched on: only now is anybody asked
    markets.listing()            # GET /api/markets
    markets.message()            # the websocket message "markets"
    await markets.stop()         # the layer was switched off: every request stops
    await markets.history.answer("brent", "1y")   # the chart of a figure (history.py)

The figures are never written to disk. The ONE thing of the markets kept on
disk is the chart's history (history.py: <data folder>\\markets\\history\\),
fetched only when a chart asks, at most once a day. No key, no sign-up.
"""

from ..config import data_home
from .base import SPECS, MarketSource
from .eia import EiaPrices
from .fake import FakeMarkets
from .fed import FedDollar
from .fx import EcbRates
from .history import RANGES, History, NoHistory
from .store import OFF_MESSAGE, MarketsStore, off_listing

LIVE_IDS = ("eia-prices", "ecb-fx", "fed-dollar")

__all__ = ["LIVE_IDS", "OFF_MESSAGE", "RANGES", "SPECS", "EcbRates", "EiaPrices", "FakeMarkets",
           "FedDollar", "History", "MarketSource", "MarketsStore", "NoHistory", "make_markets",
           "off_listing"]


def make_markets(choice: str, news) -> MarketsStore:
    """The market figures for the --source flag: live, fake, or none (a
    store without sources: the switch then drives nothing). `news` is the
    news store: its one OilPrice object gives the `brent` figure and its one
    polite queue carries every request. Nothing here contacts anything.
    The store's `history` answers the charts."""
    if choice == "fake":
        return FakeMarkets(news)
    if choice == "live":
        store = MarketsStore([EiaPrices(news), EcbRates(), FedDollar()], fetcher=news.fetcher)
        store.history = History(store, data_home() / "markets" / "history")
        return store
    store = MarketsStore([], fetcher=news.fetcher)
    store.history = NoHistory()
    return store
