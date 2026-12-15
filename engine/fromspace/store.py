"""The four From satellites layers together (docs/ARCHITECTURE.md, "From
satellites"): their switches, one answer for GET /api/space and the "space"
message, the status entries of the bottom strip and the credits, and the
tiles of the map's routes.

    space = SpaceFeeds(SpaceNet())
    space.on_change = callback          # called whenever answer() or status() may have changed
    await space.switch("clouds", True)  # only now is anything asked
    await space.set_radio(True)         # Aurora's option "Where long-range radio fades"
    space.answer()                      # {"rev", "clouds", "fires", "ash", "aurora"}
    await space.tile("clouds", stamp, z, x, y)   # (PNG, Cache-Control) or None; raises SpaceBusy
    space.fires_data(version)           # the hot spots' binary for the window, or None
    await space.close()
"""

import re
import time

from .clouds import STAMP_FORM as CLOUD_STAMP, Clouds
from .clouds import tile_ok as cloud_tile_ok
from .ash import Ash
from .feed import Feed
from .fires import DATA_FORM as FIRES_FORM, Fires
from .gridtiles import EMPTY_PNG
from .net import SpaceBusy
from .spaceweather import STAMP_FORM as GRID_STAMP, Aurora, Radio
from .spaceweather import tile_ok as grid_tile_ok

LAYERS = ("clouds", "fires", "ash", "aurora")
KEEP = "private, max-age=86400"
SHORT = "private, max-age=60"             # a clouds tile with a part not made yet: asked again soon
NO_STORE = "no-store"
NOT_AVAILABLE = "Not available with this source."

# The status entries (one per layer, listed only while it is on): id, label, credit, link, credit_detail.
SOURCES = {
    "clouds": ("nasa-gibs", "NASA GIBS and NOAA GMGSI clouds", "Clouds: NASA GIBS; NOAA/NESDIS GMGSI",
               "https://nasa-gibs.github.io/gibs-api-docs/",
               "We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services "
               "(GIBS), part of NASA's Earth Science Data and Information System (ESDIS). Pictures from GOES-West "
               "and GOES-East (NOAA) and Himawari (Japan Meteorological Agency). Over Europe, Africa and the "
               "Indian Ocean: NOAA/NESDIS Global Mosaic of Geostationary Satellite Imagery (GMGSI), longwave "
               "infrared, from the NOAA Open Data Dissemination program (registry.opendata.aws/noaa-gmgsi); it "
               "includes Meteosat data from EUMETSAT. Planeteer - MAATS recolours these pictures, so they are not "
               "NOAA's original data, and NOAA does not endorse this app."),
    "fires": ("nasa-firms", "NASA FIRMS hot spots", "Fire hot spots: NASA FIRMS", "https://firms.modaps.eosdis.nasa.gov/",
              "We acknowledge the use of data from NASA's Fire Information for Resource Management System (FIRMS), "
              "part of NASA's Earth Science Data and Information System (ESDIS): VIIRS on NOAA-20 and NOAA-21, the "
              "last 24 hours."),
    "ash": ("awc-ash", "AWC volcanic ash", "Volcanic ash: NOAA Aviation Weather Center", "https://aviationweather.gov/",
            "Volcanic ash warnings for aviation (international SIGMETs) from the NOAA Aviation Weather Center."),
    "aurora": ("noaa-swpc", "NOAA space weather", "Aurora and space weather: NOAA SWPC", "https://www.swpc.noaa.gov/",
               "The OVATION aurora forecast, the NOAA space weather scales, the planetary K index and D-RAP "
               "(radio absorption) from the NOAA Space Weather Prediction Center."),
}
# The clouds' entry in a copy of the app that cannot read the hourly files (nothing of GMGSI is drawn).
CLOUDS_GIBS_ONLY = ("nasa-gibs", "NASA GIBS clouds", "Clouds: NASA GIBS", "https://nasa-gibs.github.io/gibs-api-docs/",
                    "We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services "
                    "(GIBS), part of NASA's Earth Science Data and Information System (ESDIS). Pictures from "
                    "GOES-West and GOES-East (NOAA) and Himawari (Japan Meteorological Agency).")
FAKE_SOURCES = {
    "clouds": ("fake-gibs", "Test clouds", "Made-up clouds", "", "Made-up cloud pictures for trying the app out."),
    "fires": ("fake-firms", "Test hot spots", "Made-up hot spots", "", "Made-up fire hot spots for trying the app out."),
    "ash": ("fake-ash", "Test volcanic ash", "Made-up ash warnings", "", "Made-up volcanic ash warnings for trying the app out."),
    "aurora": ("fake-swpc", "Test space weather", "Made-up space weather", "",
               "A made-up aurora forecast, space weather scales and radio fade map for trying the app out."),
}


class SpaceFeeds:
    listed = True                      # its status entries are listed (while their layer is on)

    def __init__(self, net, clock=time.time, sources=SOURCES):
        self.net = net
        self._clock = clock
        self.sources = sources
        self.clouds = Clouds(net, clock)
        self.fires = self.make_fires(net, clock)
        self.ash = self.make_ash(net, clock)
        self.aurora = Aurora(net, clock)
        self.radio = Radio(net, clock)
        self.radio_wanted = False
        self.on_change = None
        for feed in self.all_feeds():
            feed.on_change = self._changed

    # The feeds of the fire hot spots and the ash (fires.py, ash.py).
    def make_fires(self, net, clock) -> Feed:
        return Fires(net, clock)

    def make_ash(self, net, clock) -> Feed:
        return Ash(net, clock)

    # ------------------------------------------------------------- outside

    def feeds(self) -> dict:
        return {"clouds": self.clouds, "fires": self.fires, "ash": self.ash, "aurora": self.aurora}

    def all_feeds(self) -> list:
        return [*self.feeds().values(), self.radio]

    @property
    def rev(self) -> int:
        return sum(feed.rev for feed in self.all_feeds())

    def any_on(self) -> bool:
        return any(feed.on for feed in self.feeds().values())

    def want_radio(self, on: bool) -> None:
        """The saved setting aurora_radio, at start (nothing is running yet)."""
        self.radio_wanted = bool(on)

    async def switch(self, layer: str, on: bool) -> None:
        await self.feeds()[layer].switch(on)
        if layer == "aurora":
            await self.radio.switch(on and self.radio_wanted)

    async def set_radio(self, on: bool) -> None:
        self.radio_wanted = bool(on)
        await self.radio.switch(self.aurora.on and self.radio_wanted)

    def answer(self) -> dict:
        radio = self.radio.answer() if self.aurora.on else {"on": False}
        return {"rev": self.rev, "clouds": self.clouds.answer(), "fires": self.fires.answer(),
                "ash": self.ash.answer(), "aurora": self.aurora.answer(radio) if self.aurora.on else {"on": False}}

    def message(self) -> dict:
        return {"t": "space", **self.answer()}

    def fetches(self) -> dict:
        return {"clouds": self.clouds.rounds, "fires": self.fires.rounds, "ash": self.ash.rounds,
                "aurora": self.aurora.rounds, "radio": self.radio.rounds}

    def status(self) -> list[dict]:
        if not self.listed:
            return []
        entries = []
        now = self._clock()
        for layer, feed in self.feeds().items():
            if not feed.on:
                continue
            source_id, label, credit, link, detail = self.sources[layer]
            if layer == "clouds" and self.clouds.gmgsi.reader is False and self.sources[layer] == SOURCES[layer]:
                source_id, label, credit, link, detail = CLOUDS_GIBS_ONLY
            state, words = feed.state()
            if layer == "aurora" and self.radio.on and self.radio.failures and state == "live":
                words = self.radio.trouble
            entries.append({
                "id": source_id, "label": label, "kind": "fromspace", "state": state, "detail": words,
                "count": self._count(layer), "age": int(now - feed.fetched) if feed.fetched else None,
                "credit": credit, "link": link, "credit_detail": detail,
            })
        return entries

    def _count(self, layer: str) -> int:
        if layer == "aurora":
            return 1 if self.aurora.tiles.stamp else 0
        made = self.feeds()[layer].answer()
        if layer == "clouds":
            return len(made.get("parts") or [])
        if layer == "fires":
            return int(made.get("count") or 0)
        if layer == "ash":
            return len(made.get("areas") or [])
        return 0

    async def tile(self, kind: str, stamp: str, z: int, x: int, y: int) -> tuple[bytes, str] | None:
        """A map tile of the clouds, the aurora or the radio fade: (PNG, Cache-Control), or None (404) for an
        address that is not right (a clouds tile with a part not there yet: SHORT). A layer that is off answers
        the see-through tile, never kept. Raises SpaceBusy (503)."""
        if kind == "clouds":
            if not re.fullmatch(CLOUD_STAMP, stamp) or not cloud_tile_ok(z, x, y):
                return None
            if not self.clouds.on:
                return EMPTY_PNG, NO_STORE
            made = await self.clouds.tile(stamp, z, x, y)
            if made is None:
                return None
            return made[0], KEEP if made[1] else SHORT
        feed = {"aurora": self.aurora, "radio": self.radio}.get(kind)
        if feed is None or not re.fullmatch(GRID_STAMP, stamp) or not grid_tile_ok(z, x, y):
            return None
        if not feed.on:
            return EMPTY_PNG, NO_STORE
        made = await feed.tiles.tile(stamp, z, x, y)
        return None if made is None else (made, KEEP)

    def fires_data(self, version: str) -> bytes | None:
        """GET /api/space/fires/{version}.bin: the hot spots of that data version, or None (404)."""
        if not re.fullmatch(FIRES_FORM, version):
            return None
        return self.fires.data(version)

    async def close(self) -> None:
        for feed in self.all_feeds():
            await feed.close()
        await self.net.close()

    # -------------------------------------------------------------- inside

    def _changed(self) -> None:
        if self.on_change is not None:
            self.on_change()


class NoSpace(SpaceFeeds):
    """--source none: the switches drive nothing; every part says it is not available."""

    listed = False

    def __init__(self, clock=time.time):
        super().__init__(_NoNet(), clock)

    async def switch(self, layer: str, on: bool) -> None:
        feed = self.feeds()[layer]
        if feed.on != on:
            feed.on = on
            feed.changed()

    async def set_radio(self, on: bool) -> None:
        self.radio_wanted = bool(on)

    def answer(self) -> dict:
        off = {"on": False, "trouble": NOT_AVAILABLE}
        return {"rev": self.rev, "clouds": dict(off), "fires": dict(off), "ash": dict(off), "aurora": dict(off)}

    async def tile(self, kind: str, stamp: str, z: int, x: int, y: int):
        return None

    def fires_data(self, version: str) -> bytes | None:
        return None


class _NoNet:
    async def close(self) -> None:
        return None

    async def get_text(self, *args, **kwargs):
        raise SpaceBusy()

    async def get_tile(self, url: str):
        raise SpaceBusy()

    async def get_file(self, url: str, most: int = 0):
        raise SpaceBusy()
