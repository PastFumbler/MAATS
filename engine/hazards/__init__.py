"""Natural hazards on the map: the layer "hazards".

Earthquakes from USGS, wildfires, storms, volcanoes, floods and ice from NASA
EONET, tornado and flood warnings in the United States from the National
Weather Service, and disease outbreaks from the CDC's travel health notices,
TravelHealthPro's outbreak reports (the UK) and, if the user switches it on,
WHO's Disease Outbreak News. Free, no key, no sign-up; asked only while the
layer is on, through the
news's one polite queue. docs/ARCHITECTURE.md ("Natural hazards", "Disease
outbreaks") is the contract.

    hazards = make_hazards("live", news, switched_off=settings["hazards_off"],
                           switched_on=settings["hazards_opt_in"],
                           folder=home / "hazards", outlines=load_countries)
    await hazards.start()          # the layer was switched on: only now is anybody asked
    hazards.listing()              # GET /api/hazards
    hazards.message()              # the websocket message "hazards"
    hazards.open_address(id)       # what POST /api/open {"hazard": id} opens, or None
    await hazards.stop()           # the layer was switched off

GDACS is not one of the sources: its robots file asks programs to stay away,
and this engine never asks it anything.
"""

from .base import ID_PATTERN, KINDS, HazardSource, hazard
from .cdc import CdcNotices
from .eonet import NasaEonet
from .fake import FakeHazards, FakeHazardSource, FakeOutbreaks, FakeThpOutbreaks, FakeWhoDon
from .nws import NwsAlerts
from .store import OFF_MESSAGE, HazardsStore, off_listing
from .thp import ThpOutbreaks
from .usgs import UsgsQuakes
from .who import WhoDon

LIVE_IDS = ("usgs-quakes", "nasa-eonet", "nws-alerts", "cdc-notices", "thp-outbreaks", "who-don")
# The sources that start off: switched on only by the setting `hazards_opt_in` (WHO: extracts for private study).
OPT_IN_IDS = ("who-don",)
FAKE_OPT_IN_IDS = (FakeWhoDon.id,)
ALL_SOURCE_IDS = frozenset((*LIVE_IDS, FakeHazardSource.id, FakeOutbreaks.id, FakeThpOutbreaks.id, FakeWhoDon.id))

__all__ = ["ALL_SOURCE_IDS", "FAKE_OPT_IN_IDS", "ID_PATTERN", "KINDS", "LIVE_IDS", "OFF_MESSAGE", "OPT_IN_IDS",
           "CdcNotices", "FakeHazards", "HazardSource", "HazardsStore", "NasaEonet", "NwsAlerts", "ThpOutbreaks",
           "UsgsQuakes", "WhoDon", "hazard", "make_hazards", "off_listing"]


def make_hazards(choice: str, news, switched_off=(), places=None, folder=None, outlines=None,
                 switched_on=()) -> HazardsStore:
    """The hazards for the --source flag: live, fake, or none (a store without
    sources: the switch then drives nothing). `news` is the news store: its
    one polite queue carries every request. `places`: the place lists (a
    PlaceDB, or None), for EONET's bad-point check. `folder`: where the
    outbreaks' last good list is kept (None: nowhere); `outlines`: an async
    callable giving the country outlines of "Countries" (where an outbreak's
    symbols stand). `switched_on`: the opt-in sources switched on (the setting
    `hazards_opt_in`). Nothing here contacts anything. The outbreak sources'
    order is the agencies' order everywhere: CDC, the UK, WHO."""
    if choice == "fake":
        return FakeHazards(fetcher=news.fetcher, switched_off=switched_off, outlines=outlines,
                           switched_on=switched_on)
    if choice == "live":
        return HazardsStore([UsgsQuakes(), NasaEonet(places), NwsAlerts(), CdcNotices(folder, outlines),
                             ThpOutbreaks(folder, outlines), WhoDon(folder, outlines)],
                            switched_off=switched_off, fetcher=news.fetcher, switched_on=switched_on)
    return HazardsStore([], fetcher=news.fetcher)
