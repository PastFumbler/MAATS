"""Live clouds (docs/ARCHITECTURE.md, "From satellites", "Live clouds"): the
newest infrared pictures of GOES-West, GOES-East and Himawari from NASA GIBS,
stitched into one layer of white cloud.

Every 10 minutes while the layer is on, GIBS's DescribeDomains is asked for
each satellite's times of the last 3 hours (ranges with gaps: never assumed
continuous); the newest time of each makes the stamp "{goes-west}-{goes-east}-
{himawari}" (12 digits each, 000000000000 for a satellite with nothing). The
page draws /space/clouds/{stamp}/{z}/{x}/{y}.png, zoom 5 at most (GIBS's
GoogleMapsCompatible_Level6 has zooms 0 to 5; the map enlarges beyond).

Each satellite draws only its own band of longitudes, each pixel column given
to exactly one band by the longitude of its middle, so that the bands meet
with no gap and no overlap:

    goes-west  "Pacific"   -178.25 .. -106.2
    goes-east  "Americas"  -106.2  ..   -5.0
    himawari   "Asia"        70.5  ..  181.75  (round the 180 degree line)
    -5.0 .. 70.5: Europe, Africa and the Indian Ocean: no picture (Meteosat is not used).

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
STAMP_FORM = r"\d{12}-\d{12}-\d{12}"
DRAW_FAILED = "The cloud pictures could not be drawn."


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
GAP = (-5.0, 70.5)


def band_of(lon: float) -> str | None:
    """The satellite whose band holds this longitude, or None in the gap (Europe, Africa, the Indian Ocean)."""
    lon = ((lon + 180.0) % 360.0) - 180.0
    if -178.25 <= lon < -106.2:
        return "goes-west"
    if -106.2 <= lon < -5.0:
        return "goes-east"
    if lon >= 70.5 or lon < -178.25:
        return "himawari"
    return None


def tile_ok(z: int, x: int, y: int) -> bool:
    return 0 <= z <= MAX_ZOOM and 0 <= x < (1 << z) and 0 <= y < (1 << z)


def column_lon(z: int, x: int, px: float) -> float:
    return (x * TILE + px + 0.5) / (TILE << z) * 360.0 - 180.0


def row_lat(z: int, y: int, py: float) -> float:
    n = math.pi * (1.0 - 2.0 * (y * TILE + py + 0.5) / (TILE << z))
    return math.degrees(math.atan(math.sinh(n)))


@functools.lru_cache(maxsize=256)
def column_runs(z: int, x: int) -> tuple[tuple[str, int, int], ...]:
    """The runs of pixel columns of a tile column, as (satellite, first, past the last); gap columns left out."""
    runs: list[list] = []
    for px in range(TILE):
        owner = band_of(column_lon(z, x, px))
        if runs and runs[-1][0] == owner:
            runs[-1][2] = px + 1
        else:
            runs.append([owner, px, px + 1])
    return tuple((owner, first, last) for owner, first, last in runs if owner is not None)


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


def make_stamp(times: dict) -> str:
    return "-".join(stamp12(times.get(satellite.id)) for satellite in SATELLITES)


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
    satellite's disk (see-through upstream) stays see-through. No colour of the original is kept."""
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
    white = [Image.new("L", (TILE, TILE), level) for level in CLOUD_RGB]
    return Image.merge("RGBA", (*white, alpha)).tobytes()


@functools.lru_cache(maxsize=64)
def _fade_rows(z: int, y: int) -> bytes:
    return bytes(round(255 * polar_share(row_lat(z, y, py))) for py in range(TILE))


def stitch(parts: list[tuple[bytes, int, int]], z: int, y: int) -> bytes:
    """One served tile: the columns first..last of each part (re-mapped RGBA bytes), faded near the poles."""
    Image, ImageChops = pillow()
    out = Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0))
    for raw, first, last in parts:
        picture = Image.frombytes("RGBA", (TILE, TILE), raw)
        out.paste(picture.crop((first, 0, last, TILE)), (first, 0))
    rows = _fade_rows(z, y)
    if min(rows) < 255:
        mask = Image.frombytes("L", (1, TILE), rows).resize((TILE, TILE), Image.NEAREST)
        out.putalpha(ImageChops.multiply(out.getchannel("A"), mask))
    made = io.BytesIO()
    out.save(made, "PNG", compress_level=6)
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

    # ------------------------------------------------------------- the round

    async def fetch(self) -> bool:
        try:
            pillow()
        except ImportError:
            raise Trouble(DRAW_FAILED) from None
        now = self._clock()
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
        held_moved = self._held_said != self.held_back()
        self._held_said = self.held_back()
        stamp = make_stamp(found)
        if stamp == self.stamp:
            return held_moved
        self.previous, self.stamp = self.stamp, stamp
        self.times = found
        self.earlier = earlier
        kept = {stamp, self.previous}
        self._times_of = {key: value for key, value in self._times_of.items() if key == self.previous}
        self._times_of[stamp] = dict(found)
        self._earlier_of = {key: value for key, value in self._earlier_of.items() if key == self.previous}
        self._earlier_of[stamp] = dict(earlier)
        self._fell_back = {key: value for key, value in self._fell_back.items() if key[0] in kept}
        live = {(sat, stamp12(when)) for times in self._times_of.values() for sat, when in times.items()}
        live |= {(sat, stamp12(when)) for times in self._earlier_of.values()
                 for sat, whens in times.items() for when in whens}
        self.upstream.drop_where(lambda key: (key[0], key[1]) not in live)
        self.stitched.drop_where(lambda key: key[0] not in kept)
        return True

    def drawn(self, satellite: str, stamp: str | None = None) -> int | None:
        """The oldest time of `satellite` drawn in the tiles of `stamp` (the current one): its newest time, or
        an earlier one where a part of the newest was not made yet."""
        stamp = stamp or self.stamp
        newest = (self._times_of.get(stamp) or {}).get(satellite) if stamp else None
        fell = self._fell_back.get((stamp, satellite))
        return min(fell.values()) if newest is not None and fell else newest

    def answer(self) -> dict:
        if not self.on:
            return {"on": False}
        stamp = self.stamp
        shown = stamp is not None and not self.stale and any(self.times.values())
        return {
            "on": True, "loading": self.loading,
            "tiles": f"/space/clouds/{stamp}/{{z}}/{{x}}/{{y}}.png" if shown else None,
            "maxzoom": MAX_ZOOM,
            "parts": [{"id": satellite.id, "words": satellite.words, "time": self.drawn(satellite.id)}
                      for satellite in SATELLITES if shown and self.times[satellite.id] is not None],
            "missing": [satellite.id for satellite in SATELLITES
                        if self.fetched is not None and not self.stale and self.times[satellite.id] is None],
            "gap": "europe-africa", "held_back": shown and self.held_back(),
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
        return sum(1 for when in self.times.values() if when is not None) if self.on else 0

    def age(self) -> int | None:
        times = [self.drawn(satellite.id) for satellite in SATELLITES if self.times[satellite.id] is not None]
        times = [when for when in times if when is not None]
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
        needed = []
        if in_sight(z, y):
            for owner, first, last in column_runs(z, x):
                when = times.get(owner)
                if when is not None:
                    needed.append((owner, when, first, last))
        if not needed:
            return EMPTY_PNG, True
        results = await asyncio.gather(*(self._drawn_part(stamp, owner, when, z, x, y)
                                         for owner, when, _, _ in needed), return_exceptions=True)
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
            if made_part != NONE:
                parts.append((made_part, first, last))
        if busy == len(needed):
            raise SpaceBusy()
        if stamp == self.stamp and self.on and any(self.drawn(owner, stamp) != shown_before[owner]
                                                   for owner in shown_before):
            self.changed()
        keep = not holes and not busy and not fell
        made = await asyncio.to_thread(stitch, parts, z, y) if parts else EMPTY_PNG
        if keep and self.on and self.knows(stamp):
            self.stitched.put((stamp, z, x, y), made)
        return made, keep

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
