"""Live clouds (docs/ARCHITECTURE.md, "From satellites", "Live clouds"): the
newest infrared pictures of GOES-West, GOES-East and Himawari from NASA GIBS,
and over Europe, Africa and the Indian Ocean NOAA's hourly world mosaic
(GMGSI, gmgsi.py), stitched into one layer of white cloud.

Every 10 minutes while the layer is on, GIBS's DescribeDomains is asked for
each satellite's times of the last 3 hours (ranges with gaps: never assumed
continuous); the newest time of each, and the GMGSI picture's hour and make
number, make the stamp "{goes-west}-{goes-east}-{himawari}-{gmgsi}" (12
digits each, 000000000000 for a part with nothing). The GMGSI part keeps its
own hourly timing (gmgsi.py): a round may come early for it alone, and then
GIBS is not asked again (GIBS keeps its own 10 minutes). The page draws /space/clouds/{stamp}/{z}/{x}/{y}.png,
zoom 5 at most (GIBS's GoogleMapsCompatible_Level6 has zooms 0 to 5; the map
enlarges beyond).

Each part draws only its own band of longitudes, each pixel column given to
exactly one band by the longitude of its middle, so that the bands meet with
no gap and no overlap:

    goes-west  "Pacific"   -178.25 .. -106.2
    goes-east  "Americas"  -106.2  ..   -5.0
    gmgsi      "Europe, Africa and the Indian Ocean"  -5.0 .. 70.5  (hourly)
    himawari   "Asia"        70.5  ..  181.75  (round the 180 degree line)

In the far north and south GOES-East's and Himawari's disks end short of the
strip's edges (GOES-East west of 5 W from about 63 degrees, Himawari east of
70.5 E from about 56): there, in their bands, the hourly strip is drawn under
them, where they are outside their disk (remap marks those pixels black).

GIBS's Band 13 pictures are colour-enhanced; each is turned into white cloud
whose opacity grows with how cold (high) the cloud is (remap). Past 70 degrees
north or south the pictures fade out, gone at 75 (the satellites see the
poles too slanted). Tiles are fetched by the engine only when the page asks,
kept in memory by each satellite's own time (a satellite whose time did not
move is never fetched again), stitched in a worker thread.

GIBS lists a satellite's newest time before all of its tiles are made (those
answer 404 for a minute or more). A part that is not there yet is drawn from
that satellite's previous listed time instead (at most STEPS_BACK steps back,
the newest one whose tile is there), and asked again at its newest time next
time; such a tile is answered with a short life (the page asks again within a
minute) and never kept by the engine. The card names, for each satellite, the
oldest time drawn in the tiles asked for since its time moved (after the map
moves away it may name an older picture until the time moves, 10 minutes at
most). A place outside a satellite's disk (GIBS's stand-in picture, or an
answer saying the tile is out of range) is drawn as nothing and kept until
that satellite's time moves. A place where every time tried answered 404, the
oldest of them more than LONG_MISSING old, is taken to have no picture at all:
drawn as nothing and not asked again for GONE_FOR.
"""

import asyncio
import functools
import io
import logging
import math
import time
from dataclasses import dataclass

from ..cameras.base import Busy, SourceError
from ..wxtiles import TileCache
from . import gmgsi as gm
from .feed import Feed, Trouble
from .gridtiles import EMPTY_PNG
from .net import REFUSED_PAUSE, SpaceBusy
from .times import iso_for_gibs, newest_times, parse_domains, stamp12

log = logging.getLogger(__name__)

GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best"
MATRIX_SET = "GoogleMapsCompatible_Level6"
MAX_ZOOM = 5
TILE = 256
LOOK_BACK = 3 * 3600.0                 # a satellite with no picture in the last 3 hours is "missing"
STEPS_BACK = 2                         # a part not made yet at the newest time: at most this many listed times back
LONG_MISSING = 45 * 60.0               # a 404 for a time older than this: that picture will not come
GONE_FOR = 30 * 60.0                   # a place with no picture at any time tried: not asked again for this long
GONE_MOST = 4096
DOMAINS_MOST = 1024 * 1024
POLAR_FROM, POLAR_TO = 70.0, 75.0
CLOUD_RGB = (245, 247, 250)
GREY_FROM, GREY_TO, GREY_TOP = 120, 195, 200   # luma: see-through at or below GREY_FROM, GREY_TOP opacity from GREY_TO
COLOURED_ALPHA = 215                   # the colour-enhanced (coldest, highest) tops
COLOURED_FROM = 24                     # max(R,G,B) - min(R,G,B) above this: a colour-enhanced pixel
UPSTREAM_MOST = 48 * 1024 * 1024
STITCHED_MOST = 32 * 1024 * 1024
NONE = b"-"                            # the upstream cache's mark of "GIBS has no picture there"
STAMP_FORM = r"\d{12}-\d{12}-\d{12}-\d{12}"
NO_PART = "000000000000"
DRAW_FAILED = "The cloud pictures could not be drawn."
DISK_LUT = [0] + [255] * 255           # a re-mapped pixel's red: 0 outside the satellite's disk, else inside


@dataclass(frozen=True)
class Satellite:
    id: str
    words: str
    layer: str
    sub_lon: float                     # where it stands over the equator
    west: float
    east: float


SATELLITES = (
    Satellite("goes-west", "Pacific", "GOES-West_ABI_Band13_Clean_Infrared", -137.2, -178.25, -106.2),
    Satellite("goes-east", "Americas", "GOES-East_ABI_Band13_Clean_Infrared", -75.2, -106.2, -5.0),
    Satellite("himawari", "Asia", "Himawari_AHI_Band13_Clean_Infrared", 140.7, 70.5, 181.75),
)
BY_ID = {satellite.id: satellite for satellite in SATELLITES}
GMGSI = gm.ID
EUROPE = gm.EUROPE                     # the strip the hourly mosaic fills (GIBS has no picture there)
NO_READER = "no-reader"                # the answer's "gap" when this copy cannot read the hourly files


def band_of(lon: float) -> str:
    """The part whose band holds this longitude (the hourly mosaic between GOES-East and Himawari)."""
    lon = ((lon + 180.0) % 360.0) - 180.0
    if -178.25 <= lon < -106.2:
        return "goes-west"
    if -106.2 <= lon < -5.0:
        return "goes-east"
    if lon >= 70.5 or lon < -178.25:
        return "himawari"
    return GMGSI


def tile_ok(z: int, x: int, y: int) -> bool:
    return 0 <= z <= MAX_ZOOM and 0 <= x < (1 << z) and 0 <= y < (1 << z)


def column_lon(z: int, x: int, px: float) -> float:
    return (x * TILE + px + 0.5) / (TILE << z) * 360.0 - 180.0


def reaches_strip(z: int, x: int, first: int, last: int) -> bool:
    """Do the pixel columns first..last of a tile column reach the longitudes read of the hourly strip (gm.READ)?"""
    return column_lon(z, x, first - 0.5) < gm.READ[1] and column_lon(z, x, last - 0.5) > gm.READ[0]


def row_lat(z: int, y: int, py: float) -> float:
    n = math.pi * (1.0 - 2.0 * (y * TILE + py + 0.5) / (TILE << z))
    return math.degrees(math.atan(math.sinh(n)))


@functools.lru_cache(maxsize=256)
def column_runs(z: int, x: int) -> tuple[tuple[str, int, int], ...]:
    """The runs of pixel columns of a tile column, as (part, first, past the last): every column in one."""
    runs: list[list] = []
    for px in range(TILE):
        owner = band_of(column_lon(z, x, px))
        if runs and runs[-1][0] == owner:
            runs[-1][2] = px + 1
        else:
            runs.append([owner, px, px + 1])
    return tuple((owner, first, last) for owner, first, last in runs)


def in_sight(z: int, y: int) -> bool:
    """Does the tile row reach nearer the equator than POLAR_TO? (Beyond, nothing is asked for.)"""
    north = row_lat(z, y, -0.5)
    south = row_lat(z, y, TILE - 0.5)
    return south < POLAR_TO and north > -POLAR_TO


def polar_share(lat: float) -> float:
    away = abs(lat)
    if away <= POLAR_FROM:
        return 1.0
    if away >= POLAR_TO:
        return 0.0
    return (POLAR_TO - away) / (POLAR_TO - POLAR_FROM)


def domains_url(layer: str, now: float) -> str:
    return (f"{GIBS}/1.0.0/{layer}/default/{MATRIX_SET}/all/"
            f"{iso_for_gibs(now - LOOK_BACK)}--{iso_for_gibs(now)}.xml")


def tile_url(layer: str, when: float, z: int, x: int, y: int) -> str:
    return f"{GIBS}/{layer}/default/{iso_for_gibs(when)}/{MATRIX_SET}/{z}/{y}/{x}.png"


def make_stamp(times: dict, gmgsi: str | None = None) -> str:
    return "-".join([*(stamp12(times.get(satellite.id)) for satellite in SATELLITES), gmgsi or NO_PART])


# ------------------------------------------------------------------- pictures (Pillow, in a worker thread)

GREY_LUT = [0 if level <= GREY_FROM else GREY_TOP if level >= GREY_TO
            else round(GREY_TOP * (level - GREY_FROM) / (GREY_TO - GREY_FROM)) for level in range(256)]
COLOURED_LUT = [255 if level > COLOURED_FROM else 0 for level in range(256)]


def pillow():
    """Pillow, imported only when a picture is made (the engine starts without it)."""
    from PIL import Image, ImageChops
    return Image, ImageChops


def remap(picture: bytes) -> bytes:
    """One GIBS Band 13 tile as white cloud: 256 x 256 RGBA bytes (262,144). Grey pixels are see-through up
    to luma GREY_FROM and GREY_TOP opaque from GREY_TO; colour-enhanced pixels COLOURED_ALPHA; outside the
    satellite's disk (see-through upstream) stays see-through and black (stitch draws the hourly strip there).
    No colour of the original is kept."""
    Image, ImageChops = pillow()
    with Image.open(io.BytesIO(picture)) as opened:
        source = opened.convert("RGBA")
    if source.size != (TILE, TILE):
        source = source.resize((TILE, TILE), Image.BILINEAR)
    red, green, blue, upstream = source.split()
    luma = source.convert("RGB").convert("L")
    top = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    bottom = ImageChops.darker(ImageChops.darker(red, green), blue)
    coloured = ImageChops.difference(top, bottom).point(COLOURED_LUT)
    alpha = Image.composite(Image.new("L", (TILE, TILE), COLOURED_ALPHA), luma.point(GREY_LUT), coloured)
    alpha = ImageChops.multiply(alpha, upstream)
    disk = upstream.point(DISK_LUT)
    black = Image.new("L", (TILE, TILE), 0)
    white = [Image.composite(Image.new("L", (TILE, TILE), level), black, disk) for level in CLOUD_RGB]
    return Image.merge("RGBA", (*white, alpha)).tobytes()


@functools.lru_cache(maxsize=64)
def _fade_rows(z: int, y: int) -> bytes:
    return bytes(round(255 * polar_share(row_lat(z, y, py))) for py in range(TILE))


def stitch(parts: list[tuple[bytes | None, int, int]], z: int, y: int, under: bytes | None = None,
           under_runs: tuple | list = ()) -> bytes:
    """One served tile: the columns first..last of each part (re-mapped RGBA bytes; None: that satellite has no
    picture there), faded near the poles. `under`: the hourly strip's part of the tile (RGBA bytes), drawn in
    its own columns (`under_runs`, as (first, past the last)) and under the parts, where they are outside their
    satellite's disk (black, remap)."""
    Image, ImageChops = pillow()
    alpha = Image.new("L", (TILE, TILE), 0)
    strip = Image.frombytes("RGBA", (TILE, TILE), under).getchannel("A") if under is not None else None
    if strip is not None:
        for first, last in under_runs:
            alpha.paste(strip.crop((first, 0, last, TILE)), (first, 0))
    for raw, first, last in parts:
        box = (first, 0, last, TILE)
        if strip is not None:
            alpha.paste(strip.crop(box), (first, 0))
        if raw is None:
            continue
        picture = Image.frombytes("RGBA", (TILE, TILE), raw)
        disk = picture.getchannel("R").crop(box).point(DISK_LUT) if strip is not None else None
        alpha.paste(picture.getchannel("A").crop(box), (first, 0), disk)
    rows = _fade_rows(z, y)
    if min(rows) < 255:
        mask = Image.frombytes("L", (1, TILE), rows).resize((TILE, TILE), Image.NEAREST)
        alpha = ImageChops.multiply(alpha, mask)
    white = [Image.new("L", (TILE, TILE), level) for level in CLOUD_RGB]
    made = io.BytesIO()
    Image.merge("RGBA", (*white, alpha)).save(made, "PNG", compress_level=6)
    return made.getvalue()


class NotYet(Exception):
    """A part of a tile that is not there now (a 404, a timeout ...): asked again next time. `missing`: the
    host answered 404."""

    def __init__(self, missing: bool = False):
        super().__init__()
        self.missing = missing


class Clouds(Feed):
    name = "clouds"
    cadence = 600.0

    def __init__(self, net, clock=time.time):
        super().__init__(net, clock)
        self.times: dict[str, int | None] = {satellite.id: None for satellite in SATELLITES}
        self.stamp: str | None = None
        self.previous: str | None = None
        self._times_of: dict[str, dict] = {}         # stamp -> the times it names (current and previous)
        self.earlier: dict[str, tuple[int, ...]] = {satellite.id: () for satellite in SATELLITES}
        self._earlier_of: dict[str, dict] = {}       # stamp -> each satellite's earlier listed times, newest first
        self._fell_back: dict[tuple, dict] = {}      # (stamp, satellite) -> {(z, x, y): the earlier time drawn}
        self.upstream = TileCache(UPSTREAM_MOST)     # (satellite, time12, z, x, y) -> RGBA bytes or NONE
        self.stitched = TileCache(STITCHED_MOST)     # (stamp, z, x, y) -> PNG bytes
        self._fetching: dict[tuple, asyncio.Future] = {}
        self._gone: dict[tuple, float] = {}          # (satellite, z, x, y) -> (clock) not asked again before this
        self.upstream_asked = 0                      # tiles asked of GIBS (the tests)
        self.held_at: float | None = None            # when a picture could last not be asked for (busy, refused)
        self._held_said = False                      # the answer says so ("held_back")
        self.gmgsi = gm.Gmgsi(net, clock)            # the hourly strip over Europe, Africa and the Indian Ocean
        self._gmgsi_of: dict[str, str | None] = {}   # stamp -> the strip's picture it names
        self._gibs_next = 0.0                        # (clock) GIBS's times are asked again from then
        self._early = False                          # the next round is due for the strip alone
        self._gibs_now = True                        # this round asks GIBS too

    # ------------------------------------------------------------- the round

    async def switch(self, on: bool) -> None:
        if on and not self.on:
            self.gmgsi.switched_on()
        await super().switch(on)

    def wake(self) -> None:
        self._early = False
        super().wake()

    async def run_round(self) -> None:
        now = self._clock()
        self._gibs_now = not (self._early and now < self._gibs_next and not self.failures)
        asks_gibs = self._gibs_now
        self._early = False
        await super().run_round()
        if self.on and not self.failures and not asks_gibs:
            # A round for the strip alone: GIBS's next round stays where its own 10 minutes put it.
            self.next_at = min(self.next_at, max(self._gibs_next, self._clock() + 1.0))
        # The strip's own timing: the next round comes as soon as it is due (GIBS waits its 10 minutes).
        if self.on and not self.failures and self.gmgsi.reader and self.gmgsi.next_at < self.next_at:
            self.next_at = max(self.gmgsi.next_at, self._clock() + 1.0)
            self._early = True

    async def fetch(self) -> bool:
        try:
            pillow()
        except ImportError:
            raise Trouble(DRAW_FAILED) from None
        now = self._clock()
        said = self.gmgsi.said(now)
        if self._gibs_now:
            # GIBS and the strip side by side: a slow download does not hold up the GIBS times.
            gibs, _ = await asyncio.gather(self._ask_gibs(now), self.gmgsi.round(now), return_exceptions=True)
            if isinstance(gibs, BaseException):
                part = self.gmgsi.part(now)
                if self.stamp is not None and part != self._gmgsi_of.get(self.stamp):
                    # The strip moved while GIBS could not be asked: it is shown with the GIBS times held.
                    self._restamp(dict(self.times), dict(self.earlier), part)
                raise gibs
            found, earlier = gibs
            self._gibs_next = now + self.cadence
        else:
            await self.gmgsi.round(now)
            found, earlier = dict(self.times), dict(self.earlier)
        self._gibs_now = True
        held_moved = self._held_said != self.held_back()
        self._held_said = self.held_back()
        if not self._restamp(found, earlier, self.gmgsi.part(now)):
            return held_moved or said != self.gmgsi.said(now)
        return True

    def _restamp(self, found: dict, earlier: dict, part: str | None) -> bool:
        """The stamp of these times and this picture of the strip; False when it did not move."""
        stamp = make_stamp(found, part)
        if stamp == self.stamp:
            return False
        self.previous, self.stamp = self.stamp, stamp
        self.times = found
        self.earlier = earlier
        kept = {stamp, self.previous}
        self._times_of = {key: value for key, value in self._times_of.items() if key == self.previous}
        self._times_of[stamp] = dict(found)
        self._earlier_of = {key: value for key, value in self._earlier_of.items() if key == self.previous}
        self._earlier_of[stamp] = dict(earlier)
        self._gmgsi_of = {key: value for key, value in self._gmgsi_of.items() if key == self.previous}
        self._gmgsi_of[stamp] = part
        self._fell_back = {key: value for key, value in self._fell_back.items() if key[0] in kept}
        live = {(sat, stamp12(when)) for times in self._times_of.values() for sat, when in times.items()}
        live |= {(sat, stamp12(when)) for times in self._earlier_of.values()
                 for sat, whens in times.items() for when in whens}
        live |= {(GMGSI, digits) for digits in self._gmgsi_of.values() if digits}
        self.upstream.drop_where(lambda key: (key[0], key[1]) not in live)
        self.stitched.drop_where(lambda key: key[0] not in kept)
        return True

    async def _ask_gibs(self, now: float) -> tuple[dict, dict]:
        """Each satellite's newest listed time (and the earlier ones) from GIBS's DescribeDomains."""
        found: dict[str, int | None] = {}
        earlier: dict[str, tuple[int, ...]] = {}
        failed = 0
        for satellite in SATELLITES:
            try:
                answer = await self.net.get_text(domains_url(satellite.layer, now), most=DOMAINS_MOST)
            except Busy:
                raise
            except SourceError as error:
                if isinstance(error, Trouble):
                    raise
                failed += 1
                found[satellite.id] = self.times[satellite.id]
                earlier[satellite.id] = self.earlier.get(satellite.id, ())
                continue
            text = answer.body.decode("utf-8", "replace") if answer.changed else ""
            listed = [when for when in newest_times(parse_domains(text), now, 1 + STEPS_BACK)
                      if when >= now - LOOK_BACK]
            found[satellite.id] = listed[0] if listed else None
            earlier[satellite.id] = tuple(listed[1:])
        if failed == len(SATELLITES):
            raise SourceError("no satellite's times could be read")
        return found, earlier

    def drawn(self, satellite: str, stamp: str | None = None) -> int | None:
        """The oldest time of `satellite` drawn in the tiles of `stamp` (the current one): its newest time, or
        an earlier one where a part of the newest was not made yet."""
        stamp = stamp or self.stamp
        newest = (self._times_of.get(stamp) or {}).get(satellite) if stamp else None
        fell = self._fell_back.get((stamp, satellite))
        return min(fell.values()) if newest is not None and fell else newest

    def strip(self, stamp: str | None = None) -> "gm.Made | None":
        """The hourly strip's picture named by `stamp` (the current one), or None."""
        return self.gmgsi.made_of(self._gmgsi_of.get(stamp or self.stamp)) if (stamp or self.stamp) else None

    def answer(self) -> dict:
        if not self.on:
            return {"on": False}
        stamp = self.stamp
        strip = self.strip()
        shown = stamp is not None and not self.stale and (any(self.times.values()) or strip is not None)
        parts = [{"id": satellite.id, "words": satellite.words, "time": self.drawn(satellite.id), "hourly": False,
                  "older": None, "partial": False}
                 for satellite in SATELLITES if shown and self.times[satellite.id] is not None]
        if shown and strip is not None:
            parts.append({"id": GMGSI, "words": gm.WORDS, "time": strip.hour, "hourly": True, "older": strip.older,
                          "partial": strip.partial})
        known = self.fetched is not None and not self.stale
        missing = [satellite.id for satellite in SATELLITES if known and self.times[satellite.id] is None]
        if known and strip is None and self.gmgsi.missing(self._clock()):
            missing.append(GMGSI)
        return {
            "on": True, "loading": self.loading,
            "tiles": f"/space/clouds/{stamp}/{{z}}/{{x}}/{{y}}.png" if shown else None,
            "maxzoom": MAX_ZOOM, "parts": parts, "missing": missing,
            "gap": NO_READER if self.gmgsi.reader is False else None, "held_back": shown and self.held_back(),
            "trouble": self.trouble, "retry_at": int(self.retry_at) if self.retry_at else None,
            "fetched": int(self.fetched) if self.fetched else None,
        }

    def held_back(self) -> bool:
        """Some pictures could not be asked for in the last 10 minutes (the host busy, or refusing)."""
        return self.held_at is not None and self._clock() - self.held_at < REFUSED_PAUSE

    def _held(self) -> None:
        self.held_at = self._clock()
        if not self._held_said and self.on:
            self._held_said = True
            self.changed()

    def count(self) -> int:
        return len(self.answer().get("parts") or []) if self.on else 0

    def age(self) -> int | None:
        times = [self.drawn(satellite.id) for satellite in SATELLITES if self.times[satellite.id] is not None]
        strip = self.strip()
        times = [when for when in times if when is not None] + ([strip.hour] if strip is not None else [])
        return max(0, int(self._clock() - min(times))) if self.on and times else None

    # ------------------------------------------------------------- the tiles

    def knows(self, stamp: str) -> bool:
        return stamp in self._times_of and stamp in (self.stamp, self.previous)

    async def tile(self, stamp: str, z: int, x: int, y: int) -> tuple[bytes, bool] | None:
        """(PNG, may be kept) of one served tile, or None for a stamp not known. Raises SpaceBusy when no
        part at all could be asked for."""
        if not tile_ok(z, x, y) or not self.knows(stamp):
            return None
        key = (stamp, z, x, y)
        made = self.stitched.get(key)
        if made is not None:
            return made, True
        waiting = self._fetching.get(key)
        if waiting is not None:
            return await asyncio.shield(waiting)
        future = asyncio.get_running_loop().create_future()
        self._fetching[key] = future
        try:
            result = await self._make(stamp, z, x, y)
            future.set_result(result)
            return result
        except BaseException as error:
            future.set_exception(error if isinstance(error, SpaceBusy) else SpaceBusy())
            future.exception()
            raise
        finally:
            self._fetching.pop(key, None)

    async def _make(self, stamp: str, z: int, x: int, y: int) -> tuple[bytes, bool]:
        times = self._times_of.get(stamp, {})
        digits = self._gmgsi_of.get(stamp)
        needed, own, under = [], [], False
        if in_sight(z, y):
            for owner, first, last in column_runs(z, x):
                if owner == GMGSI:
                    if digits is not None:
                        own.append((first, last))
                    continue
                when = times.get(owner)
                if when is not None:
                    needed.append((owner, when, first, last))
                    under = under or (digits is not None and reaches_strip(z, x, first, last))
        if not needed and not own:
            return EMPTY_PNG, True
        # The strip's part: in its own columns, and under the neighbours' where their disk ends short of it.
        strip_asked = bool(own) or under
        jobs = [self._drawn_part(stamp, owner, when, z, x, y) for owner, when, _, _ in needed]
        if strip_asked:
            jobs.append(self._strip_part(digits, z, x, y))
        results = await asyncio.gather(*jobs, return_exceptions=True)
        strip = results.pop() if strip_asked else None
        parts, holes, busy, fell = [], 0, 0, 0
        shown_before = {owner: self.drawn(owner, stamp) for owner, _, _, _ in needed}
        for (owner, when, first, last), result in zip(needed, results):
            if isinstance(result, SpaceBusy):
                busy += 1
                continue
            if isinstance(result, BaseException):
                if not isinstance(result, NotYet):
                    log.info("from satellites: a cloud tile part failed (%s)", type(result).__name__)
                holes += 1
                continue
            made_part, used = result
            fallen = self._fell_back.setdefault((stamp, owner), {}) if self.knows(stamp) else {}
            if used != when:
                fell += 1
                fallen[(z, x, y)] = used
            else:
                fallen.pop((z, x, y), None)
            parts.append((None if made_part == NONE else made_part, first, last))
        under_part = None
        if isinstance(strip, BaseException):
            if not isinstance(strip, NotYet):
                log.info("from satellites: a cloud tile part failed (%s)", type(strip).__name__)
            holes += 1
        elif strip is not None and strip[0] != NONE:
            under_part = strip[0]
        if busy == len(needed) + bool(own):
            raise SpaceBusy()
        if stamp == self.stamp and self.on and any(self.drawn(owner, stamp) != shown_before[owner]
                                                   for owner in shown_before):
            self.changed()
        keep = not holes and not busy and not fell
        drawn = under_part is not None or any(raw is not None for raw, _, _ in parts)
        made = await asyncio.to_thread(stitch, parts, z, y, under_part, own) if drawn else EMPTY_PNG
        if keep and self.on and self.knows(stamp):
            self.stitched.put((stamp, z, x, y), made)
        return made, keep

    async def _strip_part(self, digits: str, z: int, x: int, y: int) -> tuple[bytes, str]:
        """The hourly strip's part of a tile (RGBA bytes or NONE), cut from its picture in a worker thread."""
        key = (GMGSI, digits, z, x, y)
        made = self.upstream.get(key)
        if made is None:
            if self.gmgsi.made_of(digits) is None:
                raise NotYet()
            made = await self.gmgsi.tile(digits, z, x, y)
            if self.on:
                self.upstream.put(key, made)
        return made, digits

    async def _drawn_part(self, stamp: str, owner: str, when: int, z: int, x: int, y: int) -> tuple[bytes, int]:
        """(the part, the time it is of): the newest time's, or where that is not made yet, the newest of the
        satellite's earlier listed times that is. Raises NotYet (none is) or SpaceBusy. A place where every
        time tried answered 404, one of them more than LONG_MISSING old, has no picture at all: NONE, and
        it is not asked again for GONE_FOR."""
        place = (owner, z, x, y)
        gone = self._gone.get(place)
        if gone is not None:
            if self._clock() < gone:
                return NONE, when
            self._gone.pop(place, None)
        try:
            return await self._part(owner, when, z, x, y), when
        except NotYet as error:
            missing, oldest = error.missing, when
            for earlier in (self._earlier_of.get(stamp) or {}).get(owner, ()):
                try:
                    return await self._part(owner, earlier, z, x, y), earlier
                except NotYet as again:
                    missing, oldest = missing and again.missing, min(oldest, earlier)
                    continue
            now = self._clock()
            if missing and now - oldest > LONG_MISSING and self.on:
                self._gone = {key: until for key, until in self._gone.items() if until > now}
                if len(self._gone) < GONE_MOST:
                    self._gone[place] = now + GONE_FOR
                return NONE, when
            raise

    async def _part(self, owner: str, when: int, z: int, x: int, y: int) -> bytes:
        """One satellite's re-mapped tile (RGBA bytes) or NONE. Raises NotYet or SpaceBusy."""
        key = (owner, stamp12(when), z, x, y)
        made = self.upstream.get(key)
        if made is not None:
            return made
        waiting = self._fetching.get(key)
        if waiting is not None:
            return await asyncio.shield(waiting)
        future = asyncio.get_running_loop().create_future()
        self._fetching[key] = future
        try:
            self.upstream_asked += 1
            try:
                answer = await self.net.get_tile(tile_url(BY_ID[owner].layer, when, z, x, y))
            except SpaceBusy:
                self._held()
                raise
            if answer.kind == "ok":
                try:
                    made = await asyncio.to_thread(remap, answer.body)
                except Exception:
                    raise NotYet() from None
            elif answer.kind == "none":
                made = NONE
            else:
                raise NotYet(answer.status == 404)
            if self.on:
                self.upstream.put(key, made)
            future.set_result(made)
            return made
        except BaseException as error:
            future.set_exception(error if isinstance(error, (SpaceBusy, NotYet)) else NotYet())
            future.exception()
            raise
        finally:
            self._fetching.pop(key, None)

    async def close(self) -> None:
        await super().close()
        self._gone.clear()
        self.upstream.clear()
        self.stitched.clear()
        self.gmgsi.clear()
