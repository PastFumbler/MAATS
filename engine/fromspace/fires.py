"""Fire hot spots (docs/ARCHITECTURE.md, "From satellites", "Fire hot spots"):
NASA FIRMS's 24-hour files of the hot spots VIIRS saw from NOAA-20 and
NOAA-21, open to all with no key.

    https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv
    https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Global_24h.csv

At most every 30 minutes while the layer is on, one file after the other,
with conditional requests (ETag, Last-Modified); a failed round, too, waits
30 minutes, and a host's "slow down" stops the round at once. Each file
(about 5 MB in December, more in the fire seasons; 40 MB at most) is
read line by line as it comes and never held whole: only what the map needs
is kept, in flat arrays (longitude, latitude, time, fire power, and one byte
of flags: the satellite, high confidence, night). Rows the satellites marked
low confidence are left out and counted. The two satellites pass about 50
minutes apart, so both points of one fire are real sightings: nothing is
merged. MODIS is not used.

The window gets the points as one small binary file (GET
/api/space/fires/{version}.bin, little endian):

    b"MAFR", u32 format 1, u32 count n, u32 0
    f32 lon, lat pairs [2n]; u32 time [n] (seconds since 1970); f32 fire power [n] (MW); u8 flags [n]
    flags: bit 0 the satellite (0 NOAA-20, 1 NOAA-21), bit 1 high confidence, bit 2 night

sorted by fire power, the biggest last (drawn on top). `version` moves only
when the points themselves change (not on trouble, nor on a 304), so the
window never downloads the same points twice. The version before the
current one is still served (a window that heard of it just before it
changed still gets it); any other: 404.
"""

import asyncio
import calendar
import csv
import struct
import sys
import time
import zlib
from array import array

from ..cameras.base import Busy, SourceError
from .feed import Feed, Trouble
from .net import TooBig

FIRMS = "https://firms.modaps.eosdis.nasa.gov/data/active_fire"
FILES = (
    ("noaa-20", f"{FIRMS}/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv"),
    ("noaa-21", f"{FIRMS}/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Global_24h.csv"),
)
SATELLITE_BIT = {"noaa-20": 0, "noaa-21": 1}
CSV_MOST = 40 * 1024 * 1024
CADENCE = 30 * 60.0
TOO_BIG = "The hot spot list was too large to read."
UNREADABLE = "The hot spot list could not be read."
MAGIC = b"MAFR"
FORMAT = 1
HIGH, NIGHT = 2, 4
NEEDED = ("latitude", "longitude", "acq_date", "acq_time", "confidence", "frp", "daynight")
DATA_FORM = r"\d{1,20}"


class Points:
    """Hot spots in flat arrays (no object per row)."""

    __slots__ = ("lon", "lat", "time", "frp", "flags")

    def __init__(self):
        self.lon = array("f")
        self.lat = array("f")
        self.time = array("I")
        self.frp = array("f")
        self.flags = bytearray()

    def __len__(self) -> int:
        return len(self.time)

    def add(self, lon: float, lat: float, when: int, frp: float, flags: int) -> None:
        self.lon.append(lon)
        self.lat.append(lat)
        self.time.append(when)
        self.frp.append(frp)
        self.flags.append(flags)

    def check(self) -> int:
        """A short fingerprint of every number held (whether two lists are the same)."""
        made = zlib.crc32(self.lon.tobytes())
        for part in (self.lat.tobytes(), self.time.tobytes(), self.frp.tobytes(), bytes(self.flags)):
            made = zlib.crc32(part, made)
        return made & 0xFFFFFFFF


class FirmsReader:
    """Reads one FIRMS CSV a line at a time: the first line names the columns, every other is a hot spot.

        reader = FirmsReader("noaa-20")
        for line in lines: reader.feed(line)
        reader.points, reader.low, reader.bad
    """

    def __init__(self, satellite: str):
        self.bit = SATELLITE_BIT[satellite]
        self.points = Points()
        self.low = 0                       # low-confidence rows left out
        self.bad = 0                       # rows that could not be read
        self._columns: tuple[int, ...] | None = None
        self._width = 0
        self._days: dict[str, int | None] = {}

    @property
    def started(self) -> bool:
        return self._columns is not None

    def feed(self, line: str) -> None:
        if not line.strip():
            return
        cells = next(csv.reader([line])) if '"' in line else line.split(",")
        if self._columns is None:
            names = [cell.strip().lower() for cell in cells]
            if not all(name in names for name in NEEDED):
                raise Trouble(UNREADABLE)          # not the columns wanted (an HTML page, renamed columns)
            self._columns = tuple(names.index(name) for name in NEEDED)
            self._width = max(self._columns) + 1
            return
        if len(cells) < self._width:
            self.bad += 1
            return
        lat_at, lon_at, date_at, time_at, confidence_at, frp_at, night_at = self._columns
        try:
            lat = float(cells[lat_at])
            lon = float(cells[lon_at])
            frp = float(cells[frp_at] or 0.0)
            hour, minute = divmod(int(cells[time_at].strip()), 100)
        except ValueError:
            self.bad += 1
            return
        day = self._day(cells[date_at].strip())
        if (day is None or not -90.0 <= lat <= 90.0 or not -180.0 <= lon <= 180.0 or hour > 23 or minute > 59
                or not frp == frp or frp < 0):
            self.bad += 1
            return
        confidence = cells[confidence_at].strip().lower()[:1]
        if confidence == "l":
            self.low += 1
            return
        if confidence not in ("n", "h"):
            self.bad += 1
            return
        flags = self.bit | (HIGH if confidence == "h" else 0)
        if cells[night_at].strip().upper() == "N":
            flags |= NIGHT
        self.points.add(lon, lat, day + hour * 3600 + minute * 60, frp, flags)

    def _day(self, text: str) -> int | None:
        """Seconds since 1970 at the start of a "YYYY-MM-DD" day (each day read once)."""
        if text not in self._days:
            try:
                parts = time.strptime(text, "%Y-%m-%d")
                self._days[text] = calendar.timegm(parts)
            except ValueError:
                self._days[text] = None
        return self._days[text]


def pack(parts: list[Points]) -> tuple[bytes, int, int | None]:
    """(the binary for the window, the number of points, the newest time) of the points of every satellite,
    sorted by fire power (the biggest last)."""
    order = []
    for part_at, part in enumerate(parts):
        order.extend((frp, part_at, at) for at, frp in enumerate(part.frp))
    order.sort(key=lambda one: one[0])
    count = len(order)
    lonlat = array("f", bytes(8 * count))
    times = array("I", bytes(4 * count))
    frps = array("f", bytes(4 * count))
    flags = bytearray(count)
    newest = None
    for to, (frp, part_at, at) in enumerate(order):
        part = parts[part_at]
        lonlat[2 * to] = part.lon[at]
        lonlat[2 * to + 1] = part.lat[at]
        when = part.time[at]
        times[to] = when
        frps[to] = frp
        flags[to] = part.flags[at]
        if newest is None or when > newest:
            newest = when
    if sys.byteorder != "little":
        for made in (lonlat, times, frps):
            made.byteswap()
    head = MAGIC + struct.pack("<III", FORMAT, count, 0)
    return head + lonlat.tobytes() + times.tobytes() + frps.tobytes() + bytes(flags), count, newest


class Fires(Feed):
    name = "fires"
    cadence = CADENCE
    least_retry = CADENCE              # the files are big: a failure is never retried sooner

    def __init__(self, net, clock=time.time, files=FILES):
        super().__init__(net, clock)
        self.files = files
        self.parts: dict[str, Points] = {}             # satellite -> its points
        self.lows: dict[str, int] = {}
        self.checks: dict[str, int] = {}
        self.seen: dict[str, int] = {}                 # satellite -> when its file was last read or confirmed
        self.bad: dict[str, int] = {}                  # satellite -> rows that could not be read
        self._marks: dict[str, tuple] = {}             # url -> (etag, last-modified)
        self.version = 0                               # the data version (0: none yet)
        self.binary: bytes | None = None
        self.before: tuple[int, bytes] | None = None   # the version before, still served
        self.count = 0
        self.newest: int | None = None

    async def fetch(self) -> bool:
        moved = False
        failed: Exception | None = None
        for satellite, url in self.files:
            try:
                moved |= await self._read(satellite, url)
            except TooBig:
                failed = failed or Trouble(TOO_BIG)
            except Busy:                      # the host asked to slow down: the other file waits too
                raise
            except SourceError as error:      # Trouble included: the other file is still read
                failed = failed or error
            except (ValueError, UnicodeError):
                failed = failed or Trouble(UNREADABLE)
        if moved:
            await self._repack()
        if failed is not None:
            raise failed
        return moved

    async def _read(self, satellite: str, url: str) -> bool:
        etag, modified = self._marks.get(url, (None, None))
        async with self.net.get_lines(url, etag, modified, CSV_MOST) as answer:
            if not answer.changed:
                self.seen[satellite] = int(self._clock())
                return False
            reader = FirmsReader(satellite)
            async for line in answer.lines:
                reader.feed(line)
        if not reader.started:
            raise Trouble(UNREADABLE)                  # an empty answer: the points held stay
        self._marks[url] = (answer.etag, answer.modified)
        self.seen[satellite] = int(self._clock())
        self.bad[satellite] = reader.bad
        check = reader.points.check()
        same = self.checks.get(satellite) == check and len(self.parts.get(satellite, ())) == len(reader.points)
        self.parts[satellite] = reader.points
        self.checks[satellite] = check
        moved = not same or self.lows.get(satellite) != reader.low
        self.lows[satellite] = reader.low
        return moved

    async def _repack(self) -> None:
        parts = [self.parts[satellite] for satellite, _ in self.files if satellite in self.parts]
        binary, count, newest = await asyncio.to_thread(pack, parts)      # a tenth of a second or more
        if binary != self.binary:
            if self.binary is not None:
                self.before = (self.version, self.binary)
            self.binary = binary
            self.version = max(self.version + 1, int(self._clock()))
        self.count, self.newest = count, newest

    def data(self, version: str) -> bytes | None:
        """The binary of this data version, or None (another version, or none yet)."""
        if not self.on or self.binary is None:
            return None
        if version == str(self.version):
            return self.binary
        if self.before is not None and version == str(self.before[0]):
            return self.before[1]
        return None

    def answer(self) -> dict:
        if not self.on:
            return {"on": False}
        shown = self.binary is not None and not self.stale
        return {
            "on": True, "loading": self.loading, "count": self.count if shown else 0,
            "newest": self.newest if shown else None,
            "data": f"/api/space/fires/{self.version}.bin" if shown else None,
            "low_left_out": sum(self.lows.values()) if shown else 0,
            "satellites": [{"id": satellite, "time": self.seen.get(satellite), "count": len(self.parts[satellite])}
                           for satellite, _ in self.files if satellite in self.parts] if shown else [],
            "trouble": self.trouble, "retry_at": int(self.retry_at) if self.retry_at else None,
            "fetched": int(self.fetched) if self.fetched else None,
        }
