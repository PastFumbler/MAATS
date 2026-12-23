"""The news sources of --source live, in the order they are first asked:
the official services (their items have positions), World today from
Wikipedia (no items: its days are held on the source), then the press feeds."""

from ..base import NewsSource
from .easa import Easa
from .diesel import DieselPrice
from .eia import Eia
from .eonet import Eonet
from .faa import Faa
from .fmcsa import FmcsaRules
from .gdacs import Gdacs
from .nga import Nga
from .nhc import Nhc
from .oil import OilPrice
from .portwatch import PortWatch
from .press import FEEDS, TRUCKING, press_feeds
from .tsunami import Tsunami
from .ukmto import Ukmto
from .usgs import Usgs
from .wikipedia import CurrentEvents

OFFICIAL_IDS = ("oil", "gdacs", "usgs", "portwatch", "nhc", "faa", "eia", "nga", "ukmto", "easa",
                "tsunami", "eonet", "wikipedia", "fmcsa", "diesel-retail")
LIVE_IDS = OFFICIAL_IDS + tuple(feed[0] for feed in FEEDS)
# The US trucking sources (the Settings group "US trucking" and GET /api/news?group=trucking).
TRUCKING_IDS = TRUCKING + ("fmcsa", "diesel-retail")


def live_sources(places=None, world_folder=None) -> list[NewsSource]:
    """`places`: the place lists (a PlaceDB, or None), for EONET's bad-point check. `world_folder`: where
    World today keeps its last good copy (the data folder's news\\; None: nothing is kept)."""
    return [OilPrice(), Gdacs(), Usgs(), PortWatch(), Nhc(), Faa(), Eia(), Nga(), Ukmto(), Easa(),
            Tsunami(), Eonet(places), CurrentEvents(world_folder), FmcsaRules(), DieselPrice(), *press_feeds()]


# The sources that start off because their terms allow personal use only, or the
# host refuses the app: on only while the user has switched them on (the
# setting `news_on`). A press
# feed is opt-in through press.OPT_IN, an official source by `opt_in = True`.
OPT_IN_IDS = tuple(source.id for source in live_sources() if source.opt_in)
