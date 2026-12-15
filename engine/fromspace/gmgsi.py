"""Live clouds over Europe, Africa and the Indian Ocean (docs/ARCHITECTURE.md,
"From satellites", "Live clouds"): NOAA/NESDIS's Global Mosaic of
Geostationary Satellite Imagery (GMGSI), longwave infrared, from the NOAA
Open Data Dissemination bucket on AWS (noaa-gmgsi-pds). It fills the strip
NASA GIBS has no picture of, between GOES-East and Himawari (EUROPE: 5.0 W
to 70.5 E). Its pictures of that strip come from EUMETSAT's Meteosat
satellites.

One file an hour, posted 38 to 41 minutes after its hour, about 7.4 MB:
netCDF-4 (HDF5), the layer "data" (float32, 1 x 3000 x 4999, 0 to 255,
higher is colder) and "dqf" (int8, 0 good; 20 no data, its "data" filled
with 255, which must never be drawn). The grid is plain spherical (Web)
Mercator: columns COL_STEP degrees of longitude apart from LON0 (column 0 is
+179.9996, so the picture wraps there, far from the strip: it is never read),
rows the same step apart in Mercator y from Y0 (72.7 N to 72.7 S). A map tile
is cut from it by scaling only.

    part = Gmgsi(net, clock)
    await part.round(now)          # inside the clouds round, only while Live clouds is on
    part.part(now)                 # the newest picture's 12 digits for the stamp, or None
    part.made_of(digits)           # Made(image, hour, older)
    await part.tile(digits, z, x, y)   # 256 x 256 RGBA bytes, or NONE

When it is asked: never while Live clouds is off; the first round after it is
switched on lists the day's folder at once; with an hour H held, nothing is
asked before H + 1 h + POSTED_AFTER, then the folder is listed every
LIST_EVERY until a newer file is there. One download per new file, kept in
memory only (never written to disk), at most FILE_MOST. A failure waits 2, 4,
8, 16, then 30 minutes (a refusal 30), on its own: it never makes the whole
clouds layer "trouble". The picture held is shown while it is at most
LOOK_BACK old.

Decoding (h5py and numpy, imported only in the worker thread, so the engine
starts without them) reads only the columns READ (the strip, and beyond it as
far as GOES-East's and Himawari's disks can end before the strip does in the
far north and south: clouds.py draws the strip there under them), turns each
value into white cloud's opacity at once (gmgsi_lut, the same look as the
GIBS pictures) and keeps at most two hours. A file whose strip between 70 N
and 70 S is more than INCOMPLETE flagged is incomplete: its flagged pixels are
drawn from the hour before (downloaded once if it is not held), as that hour
was drawn (itself filled from the one before it), never from more than
MOST_BACK hours before; the card says so ("older": the oldest hour drawn),
and says "partial" when more than INCOMPLETE of the strip is still missing.
"""

import asyncio
import calendar
import functools
import io
import logging
import math
import re
import time
from dataclasses import dataclass, field

from ..cameras.base import Busy, SourceError

log = logging.getLogger(__name__)

ID = "gmgsi"
WORDS = "Europe, Africa and the Indian Ocean"
HOST = "noaa-gmgsi-pds.s3.amazonaws.com"
BUCKET = f"https://{HOST}"
EUROPE = (-5.0, 70.5)                  # the strip it fills: GOES-East ends at 5.0 W, Himawari starts at 70.5 E
READ = (-16.0, 90.0)                   # read from the files: the strip, and where the GIBS disks end short of it (to 72.7 N/S)
LOOK_BACK = 4 * 3600.0                 # a picture older than this is not shown ("not available now")
POSTED_AFTER = 41 * 60.0               # files appear 38 to 41 minutes after their hour
LIST_EVERY = 5 * 60.0                  # waiting for the next hour: the folder is listed this often at most
NOTHING_EVERY = 10 * 60.0              # nothing at all within LOOK_BACK: listed again this long after
FIRST_RETRY = 2 * 60.0                 # after a failure: 2, 4, 8, 16, then 30 minutes
MAX_RETRY = 30 * 60.0
REFUSED_PAUSE = 30 * 60.0              # the bucket answered 401 or 403
FILE_MOST = 30 * 1024 * 1024           # a file is about 7.4 MB
LISTING_MOST = 1024 * 1024             # a day's listing is about 10 KB
INCOMPLETE = 0.01                      # more of the strip (70 N .. 70 S) flagged than this: incomplete
MOST_BACK = 3                          # a missing pixel is drawn from an hour at most this many hours older
HDF5_MAGIC = b"\x89HDF\r\n\x1a\n"

# The grid (measured on real files; the layout check below refuses a file that does not match).
SHAPE = (1, 3000, 4999)
ROWS = SHAPE[1]
LON0 = -180.00039                      # column c's middle is LON0 + c * COL_STEP, wrapped into -180 .. 180
COL_STEP = 0.07200896
Y0 = 107.94148                         # row r's middle is at Mercator y Y0 - r * COL_STEP (degrees(asinh(tan(lat))))
LAT_MAX = 72.7154                      # the file's own geospatial_lat_max and geospatial_lon_min
LON_MIN = -179.928
EDGE = 72.7                            # the pictures end here, north and south ...
FADE_FROM = 72.0                       # ... fading out from here (the bands' common fade from 70 degrees comes on top)
INSIDE_LAT = 70.0                      # "the strip" when counting what is missing: 70 N .. 70 S
FIRST_COL = math.floor((READ[0] - LON0) / COL_STEP)
LAST_COL = math.ceil((READ[1] - LON0) / COL_STEP) + 1                # past the last column read
BAND_COLS = tuple(math.ceil((lon - LON0) / COL_STEP) - FIRST_COL for lon in EUROPE)   # the strip's own columns, read

# The colours: the 0-255 values to the same white cloud as the GIBS pictures (clouds.py remap). Opacity as the
# GIBS grey of luma v + GM_OFFSET (see-through up to v 82, 200 from v 157), COLOURED_ALPHA from v GM_COLD; fitted
# against GIBS GOES-East (35 W to 5 W) and Himawari (70.5 to 90 E) at the same hour (15 December 2026, 21 UTC).
GM_OFFSET, GM_COLD = 38, 152

_KEY = re.compile(r"GMGSI_LW/(\d{4})/(\d{2})/(\d{2})/(\d{2})/GLOBCOMPLIR_v\d+r\d+_blend_"
                  r"s(\d{10})00000_e\d{15}_c(\d{15})\.nc")
_CONTENTS = re.compile(r"<Contents>(.*?)</Contents>", re.S)
_KEY_TAG = re.compile(r"<Key>([^<]*)</Key>")
_SIZE_TAG = re.compile(r"<Size>(\d+)</Size>")


class LayoutError(SourceError):
    """A file not laid out the way this app reads it: never downloaded again."""


def column_lon(column: float) -> float:
    return ((LON0 + column * COL_STEP + 180.0) % 360.0) - 180.0


def row_lat(row: float) -> float:
    return math.degrees(math.atan(math.sinh(math.radians(Y0 - row * COL_STEP))))


def _fade(lat: float) -> float:
    away = abs(lat)
    if away <= FADE_FROM:
        return 1.0
    if away >= EDGE:
        return 0.0
    return (EDGE - away) / (EDGE - FADE_FROM)


FADE = bytes(round(255 * _fade(row_lat(row))) for row in range(ROWS))      # per row: the strip's own fade
INSIDE = [row for row in range(ROWS) if abs(row_lat(row)) <= INSIDE_LAT]
INSIDE_ROWS = (INSIDE[0], INSIDE[-1] + 1)                                  # the rows 70 N .. 70 S


def gm_alpha(level: int) -> int:
    """White cloud's opacity of one 0-255 value (higher is colder)."""
    from .clouds import COLOURED_ALPHA, GREY_LUT
    if level >= GM_COLD:
        return COLOURED_ALPHA
    return GREY_LUT[min(255, max(0, level) + GM_OFFSET)]


@functools.cache
def gmgsi_lut() -> bytes:
    return bytes(gm_alpha(level) for level in range(256))


def has_reader() -> bool:
    """Whether this copy of the app can read the files (h5py and numpy); run in a worker thread."""
    try:
        import h5py  # noqa: F401
        import numpy  # noqa: F401
    except Exception:
        return False
    return True


# ------------------------------------------------------------------ the bucket's listing

@dataclass(frozen=True)
class Listed:
    key: str
    hour: int                          # the hour it is of (its "s" stamp), seconds since 1970
    made: int                          # its "c" stamp (YYYYMMDDHHMMSSS): a larger one replaces a file
    size: int


def listing_url(day: float) -> str:
    return f"{BUCKET}/?list-type=2&prefix=GMGSI_LW/{time.strftime('%Y/%m/%d', time.gmtime(day))}/"


def file_url(key: str) -> str:
    return f"{BUCKET}/{key}"


def parse_listing(text: str) -> list[Listed]:
    """The files of a listing (S3 ListBucketResult), read by pattern, not by the XML's shape. Only names of
    the known form whose folder is their own hour count."""
    found = []
    for block in _CONTENTS.findall(text or ""):
        key, size = _KEY_TAG.search(block), _SIZE_TAG.search(block)
        if not key or not size:
            continue
        name = _KEY.fullmatch(key.group(1).strip())
        if not name or "".join(name.group(1, 2, 3, 4)) != name.group(5):
            continue
        stamp = name.group(5)
        try:
            hour = calendar.timegm((int(stamp[:4]), int(stamp[4:6]), int(stamp[6:8]), int(stamp[8:10]), 0, 0, 0, 0, 0))
        except (ValueError, OverflowError):
            continue
        found.append(Listed(name.group(0), hour, int(name.group(6)), int(size.group(1))))
    return found


def best_by_hour(listed: list[Listed], now: float, bad: set[str]) -> dict[int, Listed]:
    """Each hour's file (the largest "c" stamp: a replacement wins) not after `now` and not older than
    LOOK_BACK; files over FILE_MOST and files known to be bad left out."""
    best: dict[int, Listed] = {}
    for one in listed:
        if one.hour > now or one.hour < now - LOOK_BACK or one.key in bad:
            continue
        if one.size > FILE_MOST:
            _tell_once(f"big:{one.key}", f"a cloud file over {FILE_MOST // (1024 * 1024)} MB was left out")
            continue
        held = best.get(one.hour)
        if held is None or one.made > held.made:
            best[one.hour] = one
    return best


_told: set[str] = set()


def _tell_once(what: str, words: str) -> None:
    if what not in _told and len(_told) < 1000:
        _told.add(what)
        log.info("from satellites: %s", words)


# ------------------------------------------------------------------ reading a file (in a worker thread)

@dataclass
class Hour:
    """One hour's strip: the opacity of each pixel (0 where flagged) and which pixels are good; once drawn,
    its missing pixels filled from an earlier hour (fill)."""
    hour: int
    key: str
    made: int
    alpha: object = field(repr=False)  # numpy uint8, ROWS x (LAST_COL - FIRST_COL)
    valid: object = field(repr=False)  # numpy bool, the same
    bad: float                         # the share of the strip between 70 N and 70 S that is not good (as it came)
    back: object = field(default=None, repr=False)   # numpy uint8: how many hours older each pixel is (None: none)
    filled_from: str | None = None     # the file it was last filled from
    oldest: int | None = None          # the oldest hour drawn in it
    taken: float = 0.0                 # the share of the strip (70 N .. 70 S) drawn from earlier hours
    left: float = 0.0                  # the share still missing

    @property
    def incomplete(self) -> bool:
        return self.bad > INCOMPLETE


def _number(value) -> float | None:
    try:
        import numpy
        flat = numpy.asarray(value).ravel()
        return float(flat[0]) if flat.size else None
    except Exception:
        return None


def decode(body: bytes) -> tuple:
    """(alpha, valid, bad) of the columns FIRST_COL .. LAST_COL of a GMGSI file, read in memory. Only those
    columns of "data" and "dqf" are read (only the chunks they touch are unpacked); "lat" and "lon" never.
    Raises LayoutError for anything not laid out as expected. Runs in a worker thread."""
    if not body.startswith(HDF5_MAGIC):
        raise LayoutError("not an HDF5 file")
    import h5py
    import numpy as np
    try:
        with h5py.File(io.BytesIO(body), "r") as made:
            data, dqf = made.get("data"), made.get("dqf")
            if not isinstance(data, h5py.Dataset) or not isinstance(dqf, h5py.Dataset):
                raise LayoutError("no data or dqf")
            if data.shape != SHAPE or dqf.shape != SHAPE or data.dtype.kind != "f" or dqf.dtype.kind not in "iu":
                raise LayoutError("not the expected shape")
            for layer in (data, dqf):
                if layer.chunks is not None and math.prod(layer.chunks) < 4096:
                    raise LayoutError("chunks too small")
            lat_max = _number(made.attrs.get("geospatial_lat_max"))
            lon_min = _number(made.attrs.get("geospatial_lon_min"))
            if lat_max is None or lon_min is None or abs(lat_max - LAT_MAX) > 0.01 or abs(lon_min - LON_MIN) > 0.01:
                raise LayoutError("not the expected grid")
            level = data[0, :, FIRST_COL:LAST_COL]
            flags = dqf[0, :, FIRST_COL:LAST_COL]
    except LayoutError:
        raise
    except Exception as error:         # the library's own errors on a damaged file
        raise LayoutError(type(error).__name__) from None
    with np.errstate(invalid="ignore"):
        valid = (flags == 0) & np.isfinite(level) & (level >= 0) & (level <= 255)
    del flags
    levels = np.rint(np.where(valid, level, 0)).clip(0, 255).astype(np.uint8)
    del level
    alpha = np.frombuffer(gmgsi_lut(), dtype=np.uint8)[levels]
    del levels
    alpha[~valid] = 0
    top, bottom = INSIDE_ROWS
    west, east = BAND_COLS
    bad = 1.0 - float(valid[top:bottom, west:east].mean())
    return alpha, valid, bad


@dataclass
class Made:
    """A picture of the strip ready to cut (a Pillow "L" image of the opacity) and what the card says of it."""
    image: object = field(repr=False)
    hour: int
    older: int | None                  # the oldest earlier hour drawn, where parts of the picture are from it
    partial: bool = False              # more than INCOMPLETE of the strip has no picture (not even an earlier one)


def fill(newest: Hour, before: Hour | None) -> None:
    """Draws the newest hour's missing pixels from an earlier hour held, as that hour was drawn (itself filled
    from the one before it), in place; never a pixel more than MOST_BACK hours older than the newest. Notes
    the oldest hour drawn and the shares of the strip (70 N .. 70 S) taken and still missing. Worker thread."""
    import numpy as np
    if before is not None and before.hour < newest.hour and newest.filled_from != before.key:
        steps = (newest.hour - before.hour) // 3600
        take = ~newest.valid & before.valid
        if steps > MOST_BACK:
            take[:] = False
        elif before.back is not None:
            take &= before.back <= MOST_BACK - steps
        if take.any():
            newest.alpha[take] = before.alpha[take]
            newest.valid |= take
            if newest.back is None:
                newest.back = np.zeros(newest.alpha.shape, dtype=np.uint8)
            newest.back[take] = steps if before.back is None else before.back[take] + steps
        del take
        newest.filled_from = before.key
    top, bottom = INSIDE_ROWS
    west, east = BAND_COLS
    newest.left = 1.0 - float(newest.valid[top:bottom, west:east].mean())
    if newest.back is not None:
        back = newest.back[top:bottom, west:east]
        most = int(back.max())
        newest.taken = float((back > 0).mean())
        newest.oldest = newest.hour - most * 3600 if most else None


def compose(newest: Hour, before: Hour | None) -> tuple:
    """(Pillow "L" image, the oldest earlier hour drawn where more than INCOMPLETE of the strip is from earlier
    hours (else None), whether more than INCOMPLETE of the strip is still missing): the newest hour where it is
    good, else the earlier ones (fill), else see-through; faded out from FADE_FROM to EDGE. Worker thread."""
    import numpy as np
    from PIL import Image
    fill(newest, before)
    fade = np.frombuffer(FADE, dtype=np.uint8).astype(np.uint16)[:, None]
    alpha = ((newest.alpha.astype(np.uint16) * fade + 127) // 255).astype(np.uint8)
    height, width = alpha.shape
    older = newest.oldest if newest.taken > INCOMPLETE else None
    return Image.frombytes("L", (width, height), alpha.tobytes()), older, newest.left > INCOMPLETE


def cut(image, z: int, x: int, y: int) -> bytes:
    """One map tile of the strip: 256 x 256 RGBA bytes of white cloud (as clouds.remap gives), or NONE where
    the tile does not reach the strip. The tile's box in Web Mercator degrees is scaled onto the grid
    (Pillow's bilinear resize: it averages when shrinking, interpolates when enlarging). Runs in a worker
    thread."""
    from PIL import Image
    from .clouds import CLOUD_RGB, NONE, TILE
    n = 1 << z
    left, right = x / n * 360.0 - 180.0, (x + 1) / n * 360.0 - 180.0
    top, bottom = 180.0 - y / n * 360.0, 180.0 - (y + 1) / n * 360.0
    width, height = image.size
    u0 = (left - LON0) / COL_STEP - FIRST_COL + 0.5
    u1 = (right - LON0) / COL_STEP - FIRST_COL + 0.5
    v0 = (Y0 - top) / COL_STEP + 0.5
    v1 = (Y0 - bottom) / COL_STEP + 0.5
    across, down = TILE / (u1 - u0), TILE / (v1 - v0)          # tile pixels per grid pixel
    px0, px1 = (min(max(round(at), 0), TILE) for at in ((0 - u0) * across, (width - u0) * across))
    py0, py1 = (min(max(round(at), 0), TILE) for at in ((0 - v0) * down, (height - v0) * down))
    if px1 <= px0 or py1 <= py0:
        return NONE
    box = (max(0.0, u0 + px0 / across), max(0.0, v0 + py0 / down),
           min(float(width), u0 + px1 / across), min(float(height), v0 + py1 / down))
    alpha = Image.new("L", (TILE, TILE), 0)
    alpha.paste(image.resize((px1 - px0, py1 - py0), Image.BILINEAR, box=box), (px0, py0))
    if alpha.getbbox() is None:
        return NONE
    white = [Image.new("L", (TILE, TILE), level) for level in CLOUD_RGB]
    return Image.merge("RGBA", (*white, alpha)).tobytes()


def digits_of(hour: int, make: int) -> str:
    """The stamp's 12 digits of a picture: its hour (YYYYMMDDHH) and the make number within that hour."""
    return time.strftime("%Y%m%d%H", time.gmtime(hour)) + f"{min(max(make, 0), 59):02d}"


# ------------------------------------------------------------------ the part

class Gmgsi:
    """The strip's pictures: when to ask, what is held, what the card says."""

    def __init__(self, net, clock=time.time):
        self.net = net
        self._clock = clock
        self.reader: bool | None = None          # None: not checked since Live clouds was switched on
        self.tried = False                       # asked at least once (else "missing" is not said yet)
        self.next_at = 0.0                       # (clock) when the folder may be listed next
        self.failures = 0
        self.hours: dict[int, Hour] = {}         # at most two: the newest and the one before
        self.bad: set[str] = set()               # files not laid out as expected: never downloaded again
        self.made: dict[str, Made] = {}          # the stamp's 12 digits -> picture (the newest two made)
        self.current: str | None = None
        self._made_from: tuple | None = None     # (newest key, key before) of the current picture
        self.listings = 0                        # asked of the bucket (the tests)
        self.downloads = 0

    # ------------------------------------------------------------- outside

    def switched_on(self) -> None:
        self.reader = None

    def due(self, now: float) -> bool:
        return self.reader is not False and now >= self.next_at

    def part(self, now: float) -> str | None:
        """The current picture's 12 digits while it is at most LOOK_BACK old, else None."""
        made = self.made.get(self.current) if self.current else None
        return self.current if made is not None and made.hour >= now - LOOK_BACK else None

    def made_of(self, digits: str | None) -> Made | None:
        return self.made.get(digits) if digits else None

    def missing(self, now: float) -> bool:
        return self.reader is True and self.tried and self.part(now) is None

    def said(self, now: float) -> tuple:
        """What the card says of the part (its change is a change of the answer)."""
        made = self.made_of(self.part(now))
        return (self.reader, self.missing(now), made.hour if made else None, made.older if made else None,
                made.partial if made else None)

    async def round(self, now: float) -> None:
        """One go, inside the clouds round; never raises (a failure waits on its own)."""
        if self.reader is None:
            self.reader = await asyncio.to_thread(has_reader)
            if not self.reader:
                _tell_once("no-reader", "the hourly clouds over Europe, Africa and the Indian Ocean need h5py, "
                                        "which this copy of the app does not have")
        if not self.reader or now < self.next_at:
            return
        self.tried = True
        try:
            await self._round(now)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            self._failed(now, error)
            return
        self.failures = 0

    async def tile(self, digits: str, z: int, x: int, y: int) -> bytes:
        """The strip's part of one tile (RGBA bytes or NONE), cut in a worker thread."""
        from .clouds import NONE
        made = self.made.get(digits)
        if made is None:
            return NONE
        return await asyncio.to_thread(cut, made.image, z, x, y)

    def clear(self) -> None:
        self.hours.clear()
        self.made.clear()
        self.current, self._made_from = None, None

    # -------------------------------------------------------------- inside

    def _failed(self, now: float, error: Exception) -> None:
        from .net import Refused
        self.failures += 1
        pause = min(FIRST_RETRY * 2 ** (self.failures - 1), MAX_RETRY)
        if isinstance(error, Refused):
            pause = REFUSED_PAUSE
        elif isinstance(error, Busy):
            pause = max(pause, error.retry_after)
        self.next_at = now + pause
        if not isinstance(error, SourceError):
            log.exception("from satellites: the hourly clouds failed", exc_info=error)
        else:
            log.info("from satellites: the hourly clouds failed (%s); trying again in %d min",
                     type(error).__name__, round(pause / 60))

    async def _list(self, day: float) -> list[Listed]:
        self.listings += 1
        answer = await self.net.get_text(listing_url(day), most=LISTING_MOST, accept="application/xml")
        return parse_listing(answer.body.decode("utf-8", "replace") if answer.changed else "")

    async def _fetch(self, listed: Listed) -> Hour:
        self.downloads += 1
        body = await self.net.get_file(file_url(listed.key), most=FILE_MOST)
        try:
            alpha, valid, bad = await asyncio.to_thread(decode, body)
        except LayoutError as error:
            self.bad.add(listed.key)
            _tell_once(f"layout:{listed.key}", f"a cloud file is not laid out as expected ({error}); left out")
            raise
        finally:
            del body
        return Hour(listed.hour, listed.key, listed.made, alpha, valid, bad)

    async def _round(self, now: float) -> None:
        today = math.floor(now / 86400.0) * 86400.0
        listed = await self._list(today)
        yesterday_asked = False
        best = best_by_hour(listed, now, self.bad)
        if not best:
            listed += await self._list(today - 86400.0)
            yesterday_asked = True
            best = best_by_hour(listed, now, self.bad)
        if not best:
            self.next_at = now + NOTHING_EVERY
            return
        newest = max(best)
        chosen = best[newest]
        held = self.hours.get(newest)
        if held is None or (chosen.made > held.made and chosen.key != held.key):
            self.hours[newest] = await self._fetch(chosen)
        before = newest - 3600
        self._keep_two(newest)
        self.next_at = max(now + LIST_EVERY, newest + 3600 + POSTED_AFTER)
        failed = None
        if self.hours[newest].incomplete and before not in self.hours:
            # Its missing parts are drawn from the hour before: downloaded once (a failure is tried again later,
            # the newest picture is shown meanwhile).
            try:
                wanted = best.get(before)
                if wanted is None and before < today and not yesterday_asked:
                    wanted = best_by_hour(await self._list(today - 86400.0), now, self.bad).get(before)
                if wanted is not None:
                    fetched = await self._fetch(wanted)
                    # The one held before it (if any) fills it first, so that nothing drawn is lost.
                    await asyncio.to_thread(fill, fetched, self._before(newest))
                    self.hours[before] = fetched
                    self._keep_two(newest)
            except (SourceError, OSError) as error:
                failed = error
        await self._compose(newest)
        if failed is not None:
            raise failed

    def _before(self, newest: int) -> Hour | None:
        earlier = [hour for hour in self.hours if hour < newest]
        return self.hours[max(earlier)] if earlier else None

    def _keep_two(self, newest: int) -> None:
        """At most two hours: the newest, and the latest before it within MOST_BACK hours."""
        before = self._before(newest)
        keep = {newest} | ({before.hour} if before is not None and before.hour >= newest - MOST_BACK * 3600 else set())
        self.hours = {hour: one for hour, one in self.hours.items() if hour in keep}

    async def _compose(self, newest: int) -> None:
        held, before = self.hours[newest], self._before(newest)
        source = (held.key, before.key if before else None)
        if source == self._made_from and self.current in self.made:
            return
        image, older, partial = await asyncio.to_thread(compose, held, before)
        previous = self.made.get(self.current) if self.current else None
        make = 0
        if previous is not None and previous.hour == newest:
            make = int(self.current[-2:]) + 1
        digits = digits_of(newest, make)
        self.made = {key: one for key, one in self.made.items() if key == self.current}
        self.made[digits] = Made(image, newest, older, partial)
        self.current, self._made_from = digits, source
