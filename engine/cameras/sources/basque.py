"""Basque Country: the traffic cameras listed by Open Data Euskadi (Basque Government).

Free, no key, CC BY 4.0. The list names 489 cameras of five owners, 390 of
them with a picture address. The pictures are on each owner's own server,
and only ONE owner's pictures held up when checked live on 1 December 2026:

    owner (sourceId)             pictures on                cameras   when checked
    2  Bizkaia roads             www.bizkaimove.com (http)     60     JPEG, 2 minutes old   <- used
    5  City of Bilbao            www.bilbao.eus                166    HTTP 403 for a plain program
    1  Basque Government roads   www.trafikoa.eus              131    no connection, three tries
    7  Gipuzkoa                  www.trafikoa.net (http)        10    connection dropped
    7  (same)                    no host in the address          5    cannot be shown
    6  Vitoria-Gasteiz           www.vitoria-gasteiz.org        18    a "no signal" picture from 2020, twice

So this source shows the 60 Bizkaia cameras and leaves the rest out. To let
another owner in once its pictures are seen to load, add its host to
PICTURE_HOSTS below (and nothing else).

Two awkward things about the Bizkaia rows, both handled here:

  * their position is not in degrees but in UTM metres (zone 30 north,
    ETRS89), and in the fields named the other way round: "latitude" is the
    northing and "longitude" the easting;
  * their picture addresses are plain http on www.bizkaimove.com. That host
    answers https by sending the browser on to www.bizkaimove.eus, where the
    same picture is served over https (seen for two cameras), so the address
    is rewritten to that.

The list comes 20 cameras to a page ("_elements" for more is ignored), 25
pages when checked, so one fetch is 25 small requests, one and a half seconds
apart. It is fetched once a week.

    GET https://api.euskadi.eus/traffic/v1.0/cameras?_page=1
    {"totalItems": 489, "totalPages": 25, "currentPage": 1,
     "cameras": [
       {"cameraId": "77", "sourceId": "2", "cameraName": "CCTV 300 - Cámara DOMO nudo Kukularra",
        "urlImage": "http://www.bizkaimove.com/camaras/cam1.jpg",
        "latitude": "4794665.86", "longitude": "503178.8",
        "road": "BI-637", "kilometer": "008+500", "address": "Kurtzes"},
       {"cameraId": "4", "sourceId": "5", "cameraName": "Autonomía/Gordóniz",
        "urlImage": "https://www.bilbao.eus/camarastrafico/codec0004/snap_c1.jpg",
        "latitude": "43.25750273790335", "longitude": "-2.941314167775675",
        "address": "Autonomía/Gordóniz"}]}

"urlImage", "road", "kilometer" and "address" are each missing from some rows.
"""

import asyncio
import json
import math
from urllib.parse import urlsplit, urlunsplit

from ..base import CameraSource, SourceError, get_bytes
from ..model import make_camera, number

LIST = "https://api.euskadi.eus/traffic/v1.0/cameras?_page={page}"
PAUSE_SECONDS = 1.5          # between two pages
MAX_PAGES = 60               # 25 when checked; never ask for more than this
MAX_BYTES = 512 * 1024       # one page is about 4 kB

# Picture hosts whose pictures were seen to load, and the https host each is shown from.
PICTURE_HOSTS = {
    "www.bizkaimove.com": "www.bizkaimove.eus",
    "www.bizkaimove.eus": "www.bizkaimove.eus",
}
BOUNDS = (-3.6, 42.4, -1.6, 43.6)     # west, south, east, north of the Basque Country


def utm30_to_degrees(easting: float, northing: float) -> tuple[float, float]:
    """UTM zone 30 north (ETRS89) metres to (latitude, longitude) in degrees.

    The usual Krueger series, good to well under a metre inside the zone.
    """
    a, f = 6378137.0, 1 / 298.257222101          # the GRS80 ellipsoid
    k0, lon0 = 0.9996, -3.0                      # zone 30: the middle line is 3 degrees west
    n = f / (2 - f)
    big_a = a / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64)
    beta = (n / 2 - 2 * n ** 2 / 3 + 37 * n ** 3 / 96, n ** 2 / 48 + n ** 3 / 15, 17 * n ** 3 / 480)
    delta = (2 * n - 2 * n ** 2 / 3 - 2 * n ** 3, 7 * n ** 2 / 3 - 8 * n ** 3 / 5, 56 * n ** 3 / 15)
    xi = northing / (k0 * big_a)
    eta = (easting - 500000.0) / (k0 * big_a)
    xi1 = xi - sum(b * math.sin(2 * j * xi) * math.cosh(2 * j * eta) for j, b in enumerate(beta, 1))
    eta1 = eta - sum(b * math.cos(2 * j * xi) * math.sinh(2 * j * eta) for j, b in enumerate(beta, 1))
    chi = math.asin(math.sin(xi1) / math.cosh(eta1))
    lat = chi + sum(d * math.sin(2 * j * chi) for j, d in enumerate(delta, 1))
    lon = math.atan2(math.sinh(eta1), math.cos(xi1))
    return math.degrees(lat), lon0 + math.degrees(lon)


def _position(record: dict) -> tuple[float | None, float | None]:
    """(latitude, longitude) in degrees from a row, whichever way it wrote them."""
    first, second = number(record.get("latitude")), number(record.get("longitude"))
    if first is None or second is None:
        return None, None
    if abs(first) <= 90 and abs(second) <= 180:
        return first, second                          # already degrees
    # UTM metres: the northing is the number in the millions, wherever it stands.
    northing, easting = max(first, second), min(first, second)
    if not (4_600_000 <= northing <= 4_900_000 and 100_000 <= easting <= 900_000):
        return None, None
    return utm30_to_degrees(easting, northing)


def _picture(address) -> str | None:
    """The picture's address on an https host we know, or None."""
    if not isinstance(address, str):
        return None
    try:
        parts = urlsplit(address.strip())
    except ValueError:
        return None
    host = PICTURE_HOSTS.get((parts.hostname or "").lower())
    if parts.scheme not in ("http", "https") or host is None or parts.port is not None:
        return None
    return urlunsplit(("https", host, parts.path, "", ""))    # the "?t=" counter some carry is left off


class BasqueSource(CameraSource):
    id = "es-basque"
    label = "Basque Country traffic cameras (Bizkaia)"
    credit = ("Open Data Euskadi, Basque Government (Eusko Jaurlaritza): traffic cameras. "
              "Pictures: Bizkaiko Foru Aldundia (BizkaiMove)")
    link = "https://opendata.euskadi.eus/"
    licence = "CC BY 4.0"
    default_on = True
    hosts = ("api.euskadi.eus", "www.bizkaimove.eus")
    media_hosts = ("www.bizkaimove.eus",)
    list_max_age = 7 * 24 * 3600.0
    max_cameras = 2000
    pause = PAUSE_SECONDS

    def __init__(self):
        self.report: dict = {}

    async def fetch(self, session):
        cameras, dropped, seen = [], {}, 0
        pages = 1
        page = 1
        while page <= min(pages, MAX_PAGES):
            if page > 1:
                await asyncio.sleep(self.pause)
            payload = await get_bytes(session, LIST.format(page=page), self.hosts, max_bytes=MAX_BYTES)
            found, total_pages = self._read_page(payload, dropped)
            if page == 1:
                pages = total_pages
            seen += self._seen
            cameras += found
            if not self._seen:
                break                                 # an empty page: the end, whatever was promised
            page += 1
        kept = self.accept(cameras)
        self.report = {"records": seen, "cameras": len(kept), "dropped": dropped}
        return kept

    def read(self, payload: bytes):
        """The cameras on one page of the list (bytes in, cameras out: for the tests)."""
        dropped: dict[str, int] = {}
        cameras, _pages = self._read_page(payload, dropped)
        kept = self.accept(cameras)
        self.report = {"records": self._seen, "cameras": len(kept), "dropped": dropped}
        return kept

    def _read_page(self, payload: bytes, dropped: dict) -> tuple[list, int]:
        """(cameras, total pages) from one page; counts what it drops in `dropped`."""
        try:
            answer = json.loads(payload)
        except (ValueError, RecursionError, UnicodeError):
            raise SourceError("the answer is not readable json") from None
        records = answer.get("cameras") if isinstance(answer, dict) else None
        if not isinstance(records, list):
            raise SourceError("the answer does not hold a list where one was expected")
        pages = number(answer.get("totalPages"))
        self._seen = len(records)
        cameras = []
        for record in records:
            camera, why = self._camera(record)
            if camera is None:
                dropped[why] = dropped.get(why, 0) + 1
            else:
                cameras.append(camera)
        return cameras, int(pages) if pages and pages >= 1 else 1

    def _camera(self, record):
        """One camera from one row, or None and the reason."""
        if not isinstance(record, dict):
            return None, "not a record"
        owner, their_id = record.get("sourceId"), record.get("cameraId")
        if owner in (None, "") or their_id in (None, ""):
            return None, "no id"
        if not record.get("urlImage"):
            return None, "no picture address"
        url = _picture(record["urlImage"])
        if url is None:
            return None, "picture host not in use"
        lat, lon = _position(record)
        if lat is None or lon is None:
            return None, "no position"
        west, south, east, north = BOUNDS
        if not (south <= lat <= north and west <= lon <= east):
            return None, "outside the source's area"
        road, km, place = record.get("road"), record.get("kilometer"), record.get("address")
        where = " km ".join(str(part).strip() for part in (road, km) if part) if road else ""
        extra = ", ".join(part for part in (where, str(place).strip() if place else "") if part)
        camera = make_camera(
            self.id, f"{owner}-{their_id}", record.get("cameraName") or place, lat, lon,
            kind="road", mode="image", url=url, refresh_s=300, extra=extra or None)
        return camera, "not showable (position out of range, or a private address)"


SOURCES = [BasqueSource()]
