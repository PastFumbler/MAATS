"""News that affects the movement of cargo: the layer "news".

Press headlines (headline, publisher, age and a link; never the article),
official alerts with their own text and position, chokepoint traffic worked
out from IMF PortWatch's counts, and the daily Brent oil price.
docs/ARCHITECTURE.md ("News") is the contract; docs/research/news.md the
research behind every choice.

    news = make_news("live", switched_off=settings["news_off"])
    await news.start()          # the layer was switched on: only now is anybody asked
    news.listing(...)           # GET /api/news
    await news.stop()           # the layer was switched off: every request stops

Nothing of the news is ever written to disk.
"""

from .fake import FakeNews
from .sources import LIVE_IDS, live_sources
from .store import OFF_MESSAGE, NewsStore, off_listing

FAKE_IDS = ("fake-press", "fake-alerts", "fake-chokepoints", "fake-oil")
# Every news source id the setting `news_off` may name.
ALL_SOURCE_IDS = frozenset(LIVE_IDS + FAKE_IDS)

__all__ = ["ALL_SOURCE_IDS", "FAKE_IDS", "LIVE_IDS", "OFF_MESSAGE", "FakeNews", "NewsStore",
           "make_news", "off_listing"]


def make_news(choice: str, switched_off=()) -> NewsStore:
    """The news for the --source flag: live, fake, or none (a store without
    sources: the switch then drives nothing). Nothing here contacts anything."""
    if choice == "fake":
        return FakeNews(switched_off=switched_off)
    if choice == "live":
        return NewsStore(live_sources(), switched_off=switched_off)
    return NewsStore([], switched_off=switched_off)
