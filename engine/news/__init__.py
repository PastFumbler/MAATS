"""News that affects the movement of cargo: the layer "news".

Press headlines (headline, publisher, age and a link; never the article),
official alerts with their own text and position, chokepoint traffic worked
out from IMF PortWatch's counts, and the daily Brent oil price.
docs/ARCHITECTURE.md ("News") is the contract.

    news = make_news("live", switched_off=settings["news_off"], switched_on=settings["news_on"])
    await news.start()          # the layer was switched on: only now is anybody asked
    news.listing(...)           # GET /api/news
    await news.stop()           # the layer was switched off: every request stops

Nothing of the news is ever written to disk.
"""

from .fake import FakeNews
from .sources import LIVE_IDS, OPT_IN_IDS, live_sources
from .store import OFF_MESSAGE, NewsStore, off_listing

FAKE_IDS = ("fake-press", "fake-alerts", "fake-chokepoints", "fake-oil")
# Every news source id the settings `news_off` and `news_on` may name.
ALL_SOURCE_IDS = frozenset(LIVE_IDS + FAKE_IDS)

__all__ = ["ALL_SOURCE_IDS", "FAKE_IDS", "LIVE_IDS", "OFF_MESSAGE", "OPT_IN_IDS", "FakeNews", "NewsStore",
           "make_news", "off_listing"]


def make_news(choice: str, switched_off=(), switched_on=(), places=None) -> NewsStore:
    """The news for the --source flag: live, fake, or none (a store without
    sources: the switch then drives nothing). `places`: the place lists (a
    PlaceDB, or None), for EONET's bad-point check. Nothing here contacts anything."""
    if choice == "fake":
        return FakeNews(switched_off=switched_off, switched_on=switched_on)
    if choice == "live":
        return NewsStore(live_sources(places), switched_off=switched_off, switched_on=switched_on)
    return NewsStore([], switched_off=switched_off, switched_on=switched_on)
