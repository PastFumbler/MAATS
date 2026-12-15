"""From satellites: four map layers seen from space (docs/ARCHITECTURE.md, "From satellites").

    "clouds"  Live clouds: infrared pictures of GOES-West, GOES-East and Himawari (NASA GIBS), every 10 minutes,
              and over Europe, Africa and the Indian Ocean NOAA's hourly world mosaic (GMGSI, with Meteosat).
    "fires"   Fire hot spots: NOAA-20 and NOAA-21 VIIRS hot spots of the last 24 hours (NASA FIRMS).
    "ash"     Volcanic ash: the international volcanic ash SIGMETs (NOAA Aviation Weather Center).
    "aurora"  Aurora: NOAA SWPC's aurora forecast, the NOAA scales and Kp; its option "Where long-range
              radio fades" (D-RAP).

Free, no key, no sign-up. Nothing is asked while a layer is off. (Not to be confused with the
Satellite look of the map, a picture of the ground: engine/packs.py.)

    space = make_fromspace(choice, seed)    # "live", "fake" or "none"
"""

from .fake import MadeUpSpace
from .net import SpaceBusy, SpaceNet
from .store import LAYERS, NoSpace, SpaceFeeds

__all__ = ["LAYERS", "MadeUpSpace", "NoSpace", "SpaceBusy", "SpaceFeeds", "SpaceNet", "make_fromspace"]


def make_fromspace(choice: str, seed: int = 1) -> SpaceFeeds:
    """The layers for the --source flag (the same choices as the radar's). Nothing here contacts anything."""
    if choice in ("live", "real"):
        return SpaceFeeds(SpaceNet())
    if choice == "fake":
        return MadeUpSpace(seed)
    return NoSpace()
