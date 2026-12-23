"""News that affects the movement of cargo: the layer "news".

Press headlines (headline, publisher, age and a link; never the article),
official alerts with their own text and position, chokepoint traffic worked
out from IMF PortWatch's counts, the daily Brent oil price, and World today
from Wikipedia's Current events.
docs/ARCHITECTURE.md ("News") is the contract.

    news = make_news("live", switched_off=settings["news_off"], switched_on=settings["news_on"])
    await news.start()          # the layer was switched on: only now is anybody asked
    news.listing(...)           # GET /api/news
    await news.stop()           # the layer was switched off: every request stops

Nothing of the news is ever written to disk, but for the ids of the items
read, World today's last good copy, and the watched areas' areas.json: the
areas themselves and, per item found in one, only its id, its source's id,
when it was published and its https link, never a headline (watched.py and
store.py say so).
"""

from .fake import FakeNews
from .sources import LIVE_IDS, OPT_IN_IDS, TRUCKING_IDS, live_sources
from .store import OFF_MESSAGE, NewsStore, off_listing

FAKE_IDS = ("fake-press", "fake-alerts", "fake-chokepoints", "fake-oil", "fake-world", "fake-trucking",
            "fake-diesel")
# Every news source id the settings `news_off` and `news_on` may name.
ALL_SOURCE_IDS = frozenset(LIVE_IDS + FAKE_IDS)

__all__ = ["ALL_SOURCE_IDS", "FAKE_IDS", "LIVE_IDS", "OFF_MESSAGE", "OPT_IN_IDS", "TRUCKING_IDS", "FakeNews",
           "NewsStore", "make_news", "off_listing"]


def make_news(choice: str, switched_off=(), switched_on=(), places=None, world_folder=None) -> NewsStore:
    """The news for the --source flag: live, fake, or none (a store without
    sources: the switch then drives nothing). `places`: the place lists (a
    PlaceDB, or None), for EONET's bad-point check. `world_folder`: where World
    today keeps its last good copy (live only). Nothing here contacts anything."""
    if choice == "fake":
        return FakeNews(switched_off=switched_off, switched_on=switched_on)
    if choice == "live":
        return NewsStore(live_sources(places, world_folder), switched_off=switched_off, switched_on=switched_on)
    return NewsStore([], switched_off=switched_off, switched_on=switched_on)
