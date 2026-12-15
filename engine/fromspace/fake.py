"""--source fake: the From satellites layers with made-up answers (docs/ARCHITECTURE.md,
"From satellites", "The fake source"). Nothing is contacted: a stand-in for
the network door answers every address the real feeds would ask, so the real
feeds' own reading, stitching and drawing run as they would.

  * Clouds: each satellite's newest time is the last 10-minute mark less 30
    minutes (GOES-West, GOES-East) or 40 (Himawari); its pictures are a flat
    grey (luma 140, 160, 180: drawn at opacity 53, 107, 160 of 255), see-through
    outside its disk (more than DISK_DEGREES from the point below it, as the
    real ones: GOES-East ends west of 5 W and Himawari east of 70.5 E from
    about 63.5 degrees north and south). Over Europe, Africa and the
    Indian Ocean: a made-up bucket listing (one file an hour, the newest the
    last whole hour 40 minutes ago, 24 hours back) and made-up GMGSI files
    made with h5py in memory (the real layout; only the columns read written,
    a flat 110 from 60 S to the files' edge at 72.7 N: drawn at opacity 75),
    so the real reading, cutting and stitching run. Without h5py: "not
    available in this copy of the app", as with the live source.
  * Aurora: a ring round each pole (65 to 75 degrees, up to 60 %) and one spot
    of 90 %; storms G1 minor, R0, S0; Kp 4.33. Radio fade: a patch round the
    point where the sun is overhead at noon over Greenwich, up to 25 MHz.
  * Fire hot spots: about 300 from the seed (half from each satellite),
    every fire power step, day and night, 30 of them within 0.2 degree of
    one another, and 20 low-confidence rows (left out, counted). The times
    lie in the 24 hours before the last whole hour, so the files only change
    once an hour (and answer 304 in between).
  * Volcanic ash: Sheveluch (Kamchatka, from the ground to FL250, moving east
    at 20 knots) and Semeru (Java, FL100 to FL180, not moving) as areas, Ebeko
    as a point; an exact copy of the Sheveluch warning and a copy of Semeru's
    with other spacing (both dropped as duplicates), one that has run out,
    and one thunderstorm warning (not ash: dropped). So: 3 shown, 2 duplicates.
  * Modes (POST /api/test/space): "normal"; "trouble" (every feed: "The service
    did not answer.", tried again in 2 minutes); "empty" (no GOES-West
    picture, no aurora above 10 %, no hot spots, no ash warnings); "busy"
    (every tile route answers 503); "many" (120,000 hot spots, about as many as
    the real files hold: 10 clumps of 2,000 within half a degree, two of them on the made-up fleet's Rotterdam
    and Helsinki, the rest spread over land; everything else as normal).
"""

import asyncio
import contextlib
import functools
import io
import json
import math
import random
import re
import time
import zlib

from .clouds import BY_ID as SATELLITES_BY_ID, LOOK_BACK, SATELLITES, TILE, column_lon, row_lat
from .ash import URL as ASH_URL
from .feed import Trouble
from .fires import FILES as FIRE_FILES
from . import gmgsi as gm
from .net import NO_ANSWER, Answer, LinesAnswer, SpaceBusy, TileAnswer
from .spaceweather import DRAP, KP, OVATION, SCALES
from .store import FAKE_SOURCES, SpaceFeeds
from .times import iso_for_gibs

MODES = ("normal", "trouble", "empty", "busy", "many")
GREYS = {"goes-west": 140, "goes-east": 160, "himawari": 180}
LAGS = {"goes-west": 1800, "goes-east": 1800, "himawari": 2400}
DISK_DEGREES = 81.3                    # a satellite sees this far (great-circle degrees) from the point below it
_DOMAINS = re.compile(r"/1\.0\.0/([A-Za-z0-9_-]+)/default/[A-Za-z0-9_]+/all/")
_TILE = re.compile(r"/best/([A-Za-z0-9_-]+)/default/[^/]+/[A-Za-z0-9_]+/(\d+)/(\d+)/(\d+)\.png$")
LAYER_TO_ID = {satellite.layer: satellite.id for satellite in SATELLITES}


def cloud_time(satellite: str, now: float) -> int:
    return int(math.floor(now / 600.0) * 600) - LAGS[satellite]


@functools.lru_cache(maxsize=512)
def made_up_tile(satellite: str, z: int, x: int, y: int) -> bytes:
    """A flat grey picture of one satellite, see-through outside its disk."""
    from PIL import Image
    grey = GREYS[satellite]
    sub = SATELLITES_BY_ID[satellite].sub_lon
    seen = math.cos(math.radians(DISK_DEGREES))
    lons = [abs(((column_lon(z, x, px) - sub + 180.0) % 360.0) - 180.0) for px in range(TILE)]
    rows = []
    for py in range(TILE):
        across = math.cos(math.radians(row_lat(z, y, py)))
        # On the disk where cos(lat) * cos(lon - sub) >= cos(DISK_DEGREES).
        reach = math.degrees(math.acos(seen / across)) if across > seen else -1.0
        rows.append(bytes(255 if lon <= reach else 0 for lon in lons))
    alpha = Image.frombytes("L", (TILE, TILE), b"".join(rows))
    picture = Image.new("RGBA", (TILE, TILE), (grey, grey, grey, 255))
    picture.putalpha(alpha)
    made = io.BytesIO()
    picture.save(made, "PNG")
    return made.getvalue()


GMGSI_LISTING = f"{gm.BUCKET}/?list-type=2&prefix=GMGSI_LW/"
GMGSI_LAG = 40 * 60                    # the newest made-up file: the last whole hour 40 minutes ago
GMGSI_LEVEL = 110                      # drawn at opacity 75
GMGSI_SOUTH, GMGSI_NORTH = -60.0, gm.EDGE


def gmgsi_key(hour: int) -> str:
    day = time.strftime("%Y/%m/%d/%H", time.gmtime(hour))
    stamp = time.strftime("%Y%m%d%H", time.gmtime(hour))
    made = time.strftime("%Y%m%d%H%M%S", time.gmtime(hour + 33 * 60)) + "0"
    return f"GMGSI_LW/{day}/GLOBCOMPLIR_v3r0_blend_s{stamp}00000_e{stamp}09599_c{made}.nc"


def made_up_listing(url: str, now: float) -> bytes:
    """An S3 ListBucketResult of one day's folder: one file an hour, 24 hours back from the newest."""
    prefix = url.split("prefix=", 1)[1]
    newest = int(math.floor((now - GMGSI_LAG) / 3600.0) * 3600)
    keys = [gmgsi_key(hour) for hour in range(newest - 23 * 3600, newest + 1, 3600)]
    keys = [key for key in keys if key.startswith(prefix)]
    contents = "".join(f"<Contents><Key>{key}</Key><LastModified>made-up</LastModified><Size>7400000</Size>"
                       f"<StorageClass>STANDARD</StorageClass></Contents>" for key in keys)
    return (f'<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>noaa-gmgsi-pds</Name>'
            f"<Prefix>{prefix}</Prefix><KeyCount>{len(keys)}</KeyCount>{contents}</ListBucketResult>").encode()


def _row_of(lat: float) -> int:
    return round((gm.Y0 - math.degrees(math.asinh(math.tan(math.radians(lat))))) / gm.COL_STEP)


@functools.lru_cache(maxsize=2)
def made_up_gmgsi(hour: int) -> bytes:
    """A made-up GMGSI file in memory: the real layout, only the strip's columns written. Worker thread."""
    import h5py
    import numpy as np
    made = io.BytesIO()
    with h5py.File(made, "w") as out:
        out.attrs["geospatial_lat_max"] = np.array([gm.LAT_MAX], dtype=np.float32)
        out.attrs["geospatial_lon_min"] = np.array([gm.LON_MIN], dtype=np.float32)
        data = out.create_dataset("data", shape=gm.SHAPE, dtype="f4", chunks=(1, 793, 1322), compression="gzip",
                                  fillvalue=100.0)
        out.create_dataset("dqf", shape=gm.SHAPE, dtype="i1", chunks=(1, 1586, 2644), compression="gzip",
                           fillvalue=0)
        data[0, _row_of(GMGSI_NORTH):_row_of(GMGSI_SOUTH) + 1, gm.FIRST_COL:gm.LAST_COL] = GMGSI_LEVEL
    return made.getvalue()


def made_up_ovation(now: float, empty: bool) -> bytes:
    observed = int(math.floor(now / 600.0) * 600)
    points = []
    for lat in range(-90, 91):
        away = abs(lat)
        ring = 0.0 if empty else 60.0 * max(0.0, 1.0 - abs(away - 70.0) / 6.0)
        for lon in range(360):
            chance = ring
            if not empty:
                spot = math.hypot((lon - 250) * math.cos(math.radians(lat)), lat - 64)
                if spot < 3.0:
                    chance = 90.0
            if empty and away >= 66 and lon % 10 == 0:
                chance = 5.0                       # something, all under the 10 % drawn
            if chance > 0:
                points.append([lon, lat, round(chance)])
    return json.dumps({"Observation Time": iso_for_gibs(observed), "Forecast Time": iso_for_gibs(observed + 3600),
                       "Data Format": "[Longitude, Latitude, Aurora]", "coordinates": points}).encode()


def made_up_scales() -> bytes:
    return json.dumps({"0": {"DateStamp": "made-up", "R": {"Scale": "0", "Text": "none"},
                             "S": {"Scale": "0", "Text": "none"}, "G": {"Scale": "1", "Text": "minor"}}}).encode()


def made_up_kp(now: float) -> bytes:
    tag = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(math.floor(now / 60.0) * 60))
    return json.dumps([{"time_tag": tag, "kp_index": 4, "estimated_kp": 4.33, "kp": "4P"}]).encode()


def made_up_drap(now: float) -> bytes:
    lons = list(range(-178, 179, 4))
    lines = ["# Made-up D-RAP global frequencies",
             f"# Product Valid At : {time.strftime('%Y-%m-%d %H:%M', time.gmtime(math.floor(now / 600.0) * 600))} UTC",
             "#", "       " + " ".join(f"{lon:5d}" for lon in lons), "      " + "-" * (6 * len(lons))]
    for lat in range(89, -90, -2):
        values = []
        for lon in lons:
            away = math.hypot(lon * math.cos(math.radians(lat)), lat)
            values.append(max(0.0, 25.0 * (1.0 - away / 45.0)))
        lines.append(f"{lat:5d} | " + " ".join(f"{value:5.1f}" for value in values))
    return ("\n".join(lines) + "\n").encode()


FIRMS_HEADER = ("latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,"
                "version,bright_ti5,frp,daynight")
FIRE_URLS = {url: satellite for satellite, url in FIRE_FILES}
# Where made-up fires burn: (south, north, west, east), all on land.
LAND = ((-15.0, 5.0, 15.0, 35.0), (-15.0, -5.0, -65.0, -50.0), (10.0, 20.0, 95.0, 105.0), (-25.0, -15.0, 125.0, 145.0),
        (55.0, 65.0, 90.0, 120.0), (35.0, 42.0, -122.0, -115.0), (8.0, 14.0, -10.0, 10.0), (20.0, 28.0, 75.0, 88.0))
# The "many" mode's clumps: the made-up fleet's Rotterdam and Helsinki first (a ship there lies over hot spots).
CLUMPS = ((51.95, 4.05), (60.15, 24.95), (0.0, 25.0), (-10.0, -60.0), (15.0, 100.0), (-20.0, 135.0), (60.0, 105.0),
          (38.0, -119.0), (11.0, 0.0), (24.0, 80.0))
MANY = 200_000                         # about as many as both real files may hold on a busy day
CLUMP_POINTS = 2_000
FIRES_NORMAL = 300


def _fire_row(rng: random.Random, lat: float, lon: float, satellite: str, hour: int, confidence: str) -> str:
    when = hour - rng.randrange(0, 24 * 60) * 60
    frp = rng.choice((rng.uniform(0.5, 9.9), rng.uniform(10.0, 49.9), rng.uniform(50.0, 199.9), rng.uniform(200.0, 900.0)))
    day = time.strftime("%Y-%m-%d", time.gmtime(when))
    hhmm = time.strftime("%H%M", time.gmtime(when)).lstrip("0") or "0"
    night = rng.choice("DN")
    short = "N20" if satellite == "noaa-20" else "N21"
    return (f"{lat:.5f},{lon:.5f},{rng.uniform(300, 367):.2f},0.39,0.36,{day},{hhmm},{short},VIIRS,{confidence},"
            f"2.0NRT,{rng.uniform(270, 300):.2f},{frp:.2f},{night}")


def _in_land(rng: random.Random) -> tuple[float, float]:
    south, north, west, east = rng.choice(LAND)
    return rng.uniform(south, north), rng.uniform(west, east)


@functools.lru_cache(maxsize=8)
def made_up_firms(satellite: str, mode: str, hour: int, seed: int) -> bytes:
    """One satellite's made-up 24-hour CSV (half the points of the mode), the same all through one hour."""
    rng = random.Random(f"{seed}-{satellite}-{mode}-{hour}")
    lines = [FIRMS_HEADER]
    if mode == "empty":
        return (lines[0] + "\n").encode()
    first = satellite == "noaa-20"
    if mode == "many":
        clumps = CLUMPS[:5] if first else CLUMPS[5:]
        for lat0, lon0 in clumps:
            for _ in range(CLUMP_POINTS):
                away, turn = 0.5 * math.sqrt(rng.random()), rng.uniform(0, 2 * math.pi)
                lines.append(_fire_row(rng, lat0 + away * math.sin(turn), lon0 + away * math.cos(turn), satellite, hour,
                                       rng.choice("nh")))
        for _ in range(MANY // 2 - CLUMP_POINTS * len(clumps)):
            lines.append(_fire_row(rng, *_in_land(rng), satellite, hour, rng.choice("nnh")))
    else:
        for _ in range(FIRES_NORMAL // 2 - (30 if first else 0)):
            lines.append(_fire_row(rng, *_in_land(rng), satellite, hour, rng.choice("nnh")))
        if first:
            # 30 within 0.2 degree of one another (thinned to one mark when zoomed out).
            for _ in range(30):
                lines.append(_fire_row(rng, -8.0 + rng.uniform(-0.1, 0.1), 25.0 + rng.uniform(-0.1, 0.1), satellite,
                                       hour, "n"))
    for _ in range(10):
        lines.append(_fire_row(rng, *_in_land(rng), satellite, hour, "l"))
    return ("\n".join(lines) + "\n").encode()


def _iso(epoch: float) -> str:
    return iso_for_gibs(epoch)


def made_up_sigmets(now: float, mode: str) -> bytes:
    """The ash warnings' GeoJSON: 3 in force, 2 duplicates, 1 run out, 1 not ash."""
    if mode == "empty":
        return b""
    mark = int(math.floor(now / 600.0) * 600)
    sheveluch = ("UHPP SIGMET 2 VALID {a}/{b} UHPP- UHPP PETROPAVLOVSK-KAMCHATSKY FIR VA ERUPTION MT SHEVELUCH "
                 "PSN N5638 E16119 VA CLD OBS AT {a}Z WI N5700 E16000 - N5700 E16400 - N5500 E16400 - N5500 E16000 - "
                 "N5700 E16000 SFC/FL250 MOV E 20KT NC=")
    semeru = ("WIIF SIGMET 5 VALID {a}/{b} WIII- WIIF JAKARTA FIR VA ERUPTION MT SEMERU PSN S0806 E11255 VA CLD OBS "
              "AT {a}Z WI S0750 E11230 - S0750 E11320 - S0840 E11320 - S0840 E11230 - S0750 E11230 FL100/FL180 STNR NC=")
    ebeko = ("UHPP SIGMET 3 VALID {a}/{b} UHPP- UHPP PETROPAVLOVSK-KAMCHATSKY FIR VA ERUPTION MT EBEKO PSN N5041 "
             "E15601 VA CLD OBS AT {a}Z N5041 E15601 SFC/FL100 STNR NC=")
    old = ("RPHI SIGMET 1 VALID {a}/{b} RPLL- RPHI MANILA FIR VA ERUPTION MT KANLAON PSN N1025 E12308 VA CLD OBS AT "
           "{a}Z WI N1040 E12290 - N1040 E12330 - N1010 E12330 - N1010 E12290 - N1040 E12290 SFC/FL120 STNR NC=")

    def hhmm(epoch: int) -> str:
        return time.strftime("%d%H%M", time.gmtime(epoch))

    def feature(raw: str, start: int, end: int, geometry: dict, **more) -> dict:
        return {"type": "Feature", "geometry": geometry, "properties": {
            "icaoId": raw[:4], "firId": raw[:4], "firName": more.pop("fir", ""), "receiptTime": None,
            "validTimeFrom": more.pop("start_as", _iso(start)), "validTimeTo": end, "seriesId": "2",
            "hazard": more.pop("hazard", "VA"), "qualifier": "", "rawSigmet": raw.format(a=hhmm(start)[2:], b=hhmm(end)[2:]),
            **more}}

    def box(west: float, south: float, east: float, north: float) -> dict:
        return {"type": "Polygon", "coordinates": [[[west, north], [east, north], [east, south], [west, south], [west, north]]]}

    start, end = mark - 3600, mark + 5 * 3600
    kamchatka = box(160.0, 55.0, 164.0, 57.0)
    java = box(112.5, -8.67, 113.33, -7.83)
    features = [
        feature(sheveluch, start, end, kamchatka, fir="PETROPAVLOVSK-KAMCHATSKY", base=0, top=25000, dir="E", spd=20),
        feature(semeru, start, end, java, fir="JAKARTA", base=10000, top=18000, start_as=start),
        feature(sheveluch, start, end, kamchatka, fir="PETROPAVLOVSK-KAMCHATSKY", base=0, top=25000, dir="E", spd=20),
        feature(semeru.replace(" VA CLD", "  VA  CLD"), start, end, java, fir="JAKARTA", base=10000, top=18000),
        feature(ebeko, start, end, {"type": "Point", "coordinates": [156.02, 50.68]}, fir="PETROPAVLOVSK-KAMCHATSKY",
                base=0, top=10000),
        feature(old, mark - 8 * 3600, mark - 2 * 3600, box(122.9, 10.17, 123.5, 10.67), fir="MANILA", base=0, top=12000),
        feature("KZAK SIGMET A1 VALID EMBD TS OBS TOP FL450 NC=", start, end, box(-150.0, 20.0, -145.0, 25.0),
                fir="OAKLAND OCEANIC", hazard="TS", top=45000),
    ]
    return json.dumps({"type": "FeatureCollection", "features": features}).encode()


class FakeSpaceNet:
    """The stand-in for SpaceNet: answers every address the feeds ask, from made-up numbers."""

    def __init__(self, clock=time.time, seed: int = 1):
        self._clock = clock
        self.seed = seed
        self.mode = "normal"
        self.requests: list[str] = []

    async def get_text(self, url: str, etag=None, modified=None, most: int = 0, accept: str = "*/*") -> Answer:
        self.requests.append(url)
        if self.mode == "trouble":
            raise Trouble(NO_ANSWER, retry_after=120.0)
        now = self._clock()
        found = _DOMAINS.search(url)
        if found:
            satellite = LAYER_TO_ID.get(found.group(1))
            if satellite is None or (self.mode == "empty" and satellite == "goes-west"):
                return Answer(True, b"<Domains><DimensionDomain><Domain></Domain></DimensionDomain></Domains>")
            newest = cloud_time(satellite, now)
            body = (f"<Domains><DimensionDomain><ows:Identifier>time</ows:Identifier><Domain>"
                    f"{iso_for_gibs(newest - LOOK_BACK + 600)}/{iso_for_gibs(newest)}/PT10M</Domain>"
                    f"</DimensionDomain></Domains>")
            return Answer(True, body.encode())
        if url.startswith(GMGSI_LISTING):
            return Answer(True, made_up_listing(url, now))
        if url == OVATION:
            return Answer(True, made_up_ovation(now, self.mode == "empty"))
        if url == SCALES:
            return Answer(True, made_up_scales())
        if url == KP:
            return Answer(True, made_up_kp(now))
        if url == DRAP:
            return Answer(True, made_up_drap(now))
        if url == ASH_URL:
            body = made_up_sigmets(now, self.mode)
            if not body:
                return Answer(True, b"", status=204)
            tag = f'"{zlib.crc32(body):08x}"'
            if etag == tag:
                return Answer(False, etag=etag, modified=modified, status=304)
            return Answer(True, body, tag)
        raise Trouble(NO_ANSWER)

    @contextlib.asynccontextmanager
    async def get_lines(self, url: str, etag=None, modified=None, most: int = 0):
        self.requests.append(url)
        if self.mode == "trouble":
            raise Trouble(NO_ANSWER, retry_after=120.0)
        satellite = FIRE_URLS.get(url)
        if satellite is None:
            raise Trouble(NO_ANSWER)
        mode = self.mode if self.mode in ("empty", "many") else "normal"
        body = made_up_firms(satellite, mode, int(self._clock() // 3600) * 3600, self.seed)
        tag = f'"{zlib.crc32(body):08x}"'
        if etag == tag:
            yield LinesAnswer(False, etag, modified)
            return

        async def lines():
            for line in body.decode().splitlines():
                yield line

        yield LinesAnswer(True, tag, None, lines())

    async def get_file(self, url: str, most: int = 0) -> bytes:
        self.requests.append(url)
        if self.mode == "trouble":
            raise Trouble(NO_ANSWER, retry_after=120.0)
        found = gm.parse_listing(f"<Contents><Key>{url.removeprefix(gm.BUCKET + '/')}</Key><Size>0</Size></Contents>")
        if not found:
            raise Trouble(NO_ANSWER)
        return await asyncio.to_thread(made_up_gmgsi, found[0].hour)

    async def get_tile(self, url: str) -> TileAnswer:
        self.requests.append(url)
        if self.mode == "busy":
            raise SpaceBusy()
        found = _TILE.search(url)
        satellite = LAYER_TO_ID.get(found.group(1)) if found else None
        if satellite is None:
            return TileAnswer("none")
        z, y, x = int(found.group(2)), int(found.group(3)), int(found.group(4))
        return TileAnswer("ok", made_up_tile(satellite, z, x, y))

    async def close(self) -> None:
        return None


class MadeUpSpace(SpaceFeeds):
    def __init__(self, seed: int = 1, clock=time.time):
        super().__init__(FakeSpaceNet(clock, seed), clock, sources=FAKE_SOURCES)

    @property
    def mode(self) -> str:
        return self.net.mode

    def test(self, mode: str | None) -> dict:
        """POST /api/test/space: a new mode (None: nothing changes); every feed that is on asks again at once, and
        one that is off as soon as it is switched on (nothing is asked while it is off)."""
        if mode is not None and mode != self.net.mode:
            self.net.mode = mode
            self.clouds.stitched.clear()
            self.clouds.upstream.clear()
            for feed in self.all_feeds():
                if feed.on:
                    feed.wake()
                else:
                    feed.next_at = 0.0
        return {"mode": self.net.mode, "fetches": self.fetches()}

    async def tile(self, kind: str, stamp: str, z: int, x: int, y: int):
        on = {"clouds": self.clouds, "aurora": self.aurora, "radio": self.radio}.get(kind)
        if self.net.mode == "busy" and on is not None and on.on:
            raise SpaceBusy()
        return await super().tile(kind, stamp, z, x, y)
