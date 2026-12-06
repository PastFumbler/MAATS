"""NOAA GLERL: cameras on piers and lighthouses around the Great Lakes.

Free, no key, U.S. government work; NOAA GLERL asks for the credit. There is
no list. The page https://www.glerl.noaa.gov/metdata/ (checked live on
1 December 2026) shows the newest picture of every camera like this:

    <td><a href="cams/apn01.jpg?2612012040"><img src="cams/apn01-tns.jpg?2612012040" ...></a></td>

"apn" is the station, "01" the camera, and the number after "?" is when the
picture was taken: YYMMDDHHMM, in UTC. That date matters: some pictures on
the page are months or years old (one station stopped in 2013), and those are
dropped. Where each station stands is not in a list either, so the positions
below were copied by hand from the map on that same page.
"""

import re
import time
from calendar import timegm

from ..base import CameraSource, SourceError, get_bytes
from ..model import make_camera

PAGE = "https://www.glerl.noaa.gov/metdata/"
PICTURES = "https://www.glerl.noaa.gov/metdata/cams/"
MAX_AGE = 2 * 24 * 3600.0     # a picture older than this means the camera is down

# station code: (name, latitude, longitude). Copied by hand on 1 December 2026
# from the station map on the page above.
STATIONS = {
    "apn": ("Alpena Light", 45.060359, -83.422986),
    "chi": ("Chicago Station", 41.916516, -87.572113),
    "mcy": ("Michigan City Pier", 41.728913, -86.911559),
    "mkg": ("Muskegon Station", 43.226847, -86.338736),
    "mkglight": ("Muskegon Pier Light", 43.227513, -86.339450),
    "shv": ("South Haven Pier", 42.401334, -86.287934),
    "srl": ("Spectacle Reef Light", 45.773104, -84.138083),
    "std": ("Stannard Rock Light", 47.183457, -87.225097),
    "tbi": ("Thunder Bay Island", 45.034817, -83.194150),
    "tol2": ("Toledo Light No. 2", 41.825501, -83.193558),
    "wsl": ("White Shoal Light", 45.841810, -85.135700),
}

# "cams/apn01.jpg?2612012040" (the small "cams/apn01-tns.jpg" does not match)
_PICTURE = re.compile(r"""["']cams/([a-z][a-z0-9]*?)-?(\d\d)\.jpg\?(\d{10})["']""")


def _taken(stamp: str) -> float | None:
    """ "2612012040" (YYMMDDHHMM, UTC) as seconds since 1970, or None if it is no date."""
    year, month, day, hour, minute = (int(stamp[i:i + 2]) for i in range(0, 10, 2))
    if not (1 <= month <= 12 and 1 <= day <= 31 and hour <= 23 and minute <= 59):
        return None
    return float(timegm((2000 + year, month, day, hour, minute, 0)))


class GreatLakes(CameraSource):
    id = "us-glerl"
    label = "NOAA Great Lakes shore cameras"
    credit = "NOAA GLERL"
    link = PAGE
    licence = "U.S. government work, public domain"
    hosts = ("www.glerl.noaa.gov",)
    list_max_age = 24 * 3600.0
    max_cameras = 200

    def __init__(self):
        self.report: dict = {}

    async def fetch(self, session):
        return self.read(await get_bytes(session, PAGE, self.hosts, max_bytes=2 * 1024 * 1024))

    def read(self, payload: bytes, now: float | None = None):
        """The cameras on the page whose picture is fresh. No network."""
        now = time.time() if now is None else now
        found = _PICTURE.findall(payload.decode("utf-8", "replace"))
        if not found:
            raise SourceError("the Great Lakes page no longer lists its pictures the way Planeteer - MAATS reads them")
        dropped: dict[str, int] = {}
        cameras = []
        for code, number, stamp in found:
            station = STATIONS.get(code)
            taken = _taken(stamp)
            if station is None:
                why = "a station Planeteer - MAATS has no position for"
            elif taken is None or not (-3600.0 <= now - taken <= MAX_AGE):
                why = "the picture is old"
            else:
                why = "not showable"
                camera = make_camera(
                    self.id, f"{code}{number}", f"{station[0]}, camera {int(number)}", station[1], station[2],
                    kind="port", mode="image", url=f"{PICTURES}{code}{number}.jpg", refresh_s=900, page=PAGE)
                if camera is not None:
                    cameras.append(camera)
                    continue
            dropped[why] = dropped.get(why, 0) + 1
        kept = self.accept(cameras)
        if len(kept) < len(cameras):
            dropped["same camera twice"] = len(cameras) - len(kept)
        self.report = {"records": len(found), "cameras": len(kept), "dropped": dropped}
        return kept


SOURCES = [GreatLakes()]
