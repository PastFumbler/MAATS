"""The news sources of --source live, in the order they are first asked:
the official services (their items have positions), then the press feeds."""

from ..base import NewsSource
from .eia import Eia
from .faa import Faa
from .gdacs import Gdacs
from .nga import Nga
from .nhc import Nhc
from .oil import OilPrice
from .portwatch import PortWatch
from .press import FEEDS, press_feeds
from .usgs import Usgs

OFFICIAL_IDS = ("oil", "gdacs", "usgs", "portwatch", "nhc", "faa", "eia", "nga")
LIVE_IDS = OFFICIAL_IDS + tuple(feed[0] for feed in FEEDS)


def live_sources() -> list[NewsSource]:
    return [OilPrice(), Gdacs(), Usgs(), PortWatch(), Nhc(), Faa(), Eia(), Nga(), *press_feeds()]
