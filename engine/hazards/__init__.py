"""Natural hazards on the map: the layer "hazards".

Earthquakes from USGS, wildfires, storms, volcanoes, floods and ice from NASA
EONET, and tornado and flood warnings in the United States from the National
Weather Service. Free, no key, no sign-up; asked only while the layer is on,
through the news's one polite queue. docs/ARCHITECTURE.md ("Natural
hazards") is the contract.

    hazards = make_hazards("live", news, switched_off=settings["hazards_off"])
    await hazards.start()          # the layer was switched on: only now is anybody asked
    hazards.listing()              # GET /api/hazards
    hazards.message()              # the websocket message "hazards"
    hazards.open_address(id)       # what POST /api/open {"hazard": id} opens, or None
    await hazards.stop()           # the layer was switched off

GDACS is not one of the sources: its robots file asks programs to stay away,
and this engine never asks it anything.
"""

from .base import ID_PATTERN, KINDS, HazardSource, hazard
from .eonet import NasaEonet
from .fake import FakeHazards, FakeHazardSource
from .nws import NwsAlerts
from .store import OFF_MESSAGE, HazardsStore, off_listing
from .usgs import UsgsQuakes

LIVE_IDS = ("usgs-quakes", "nasa-eonet", "nws-alerts")
ALL_SOURCE_IDS = frozenset((*LIVE_IDS, FakeHazardSource.id))

__all__ = ["ALL_SOURCE_IDS", "ID_PATTERN", "KINDS", "LIVE_IDS", "OFF_MESSAGE", "FakeHazards", "HazardSource",
           "HazardsStore", "NasaEonet", "NwsAlerts", "UsgsQuakes", "hazard", "make_hazards", "off_listing"]


def make_hazards(choice: str, news, switched_off=(), places=None) -> HazardsStore:
    """The hazards for the --source flag: live, fake, or none (a store without
    sources: the switch then drives nothing). `news` is the news store: its
    one polite queue carries every request. `places`: the place lists (a
    PlaceDB, or None), for EONET's bad-point check. Nothing here contacts anything."""
    if choice == "fake":
        return FakeHazards(fetcher=news.fetcher, switched_off=switched_off)
    if choice == "live":
        return HazardsStore([UsgsQuakes(), NasaEonet(places), NwsAlerts()], switched_off=switched_off,
                            fetcher=news.fetcher)
    return HazardsStore([], fetcher=news.fetcher)
