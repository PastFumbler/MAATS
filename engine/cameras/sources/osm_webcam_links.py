"""OpenStreetMap: things tagged with a webcam page (contact:webcam). Link only.

Free, no key, ODbL. About 10,200 objects worldwide when checked live on
1 December 2026, of which about 9,900 pass the checks below: road cameras,
river gauges, town squares, ski slopes, about 175 harbours and marinas and
about 55 airfields.

Link only: the pages belong to thousands of different owners, so MAATS shows
a marker with a button and the page opens in the user's own browser. The open
licence covers the position and the link, not the picture.

What is asked for, and what is never asked for. The one query asks for
objects carrying the tag "contact:webcam": somebody wrote down a web page
where the camera's picture is published. It does NOT ask for
"man_made=surveillance", the map's roughly 600,000 security cameras; those
are never fetched. Many published webcams carry both tags, which is fine,
but an object that says it is private, indoors, a number-plate reader, or
watching a door, a shop or a cash machine is dropped all the same, and so is
every link that points straight at a camera's own web server (see ../links.py).

Where the list comes from. One question, at most once a month, to a public
query service for OpenStreetMap. Two are known, and they are tried in order:

  1. Postpass (run by Geofabrik). Answered the whole world in about a second
     when checked: 10,213 objects, 5 MB of GeoJSON.

        {"postpass_properties": {"generator": "Postpass API 0.2", "timestamp": "2026-12-01T21:20:23Z"},
         "type": "FeatureCollection", "features": [
          {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-177.907636, -29.2668683]},
           "properties": {"osm_type": "N", "osm_id": 8894062193,
                          "tags": {"contact:webcam": "https://images.example.org/latest/island.jpg",
                                   "man_made": "surveillance", "surveillance": "webcam",
                                   "surveillance:zone": "volcano", "camera:direction": "270",
                                   "name": "Raoul Island", "operator": "..."}}}]}

  2. Overpass (the main server, overpass-api.de), only if Postpass fails. On
     the day of the check it was full or too slow every time it was asked
     (six times in an hour and a half), so do not count on it; a mirror did
     answer the same question in 50 seconds with 10,229 objects.

        {"version": 0.6, "generator": "Overpass API ...",
         "osm3s": {"timestamp_osm_base": "2026-12-01T21:04:20Z", "copyright": "..."},
         "elements": [
          {"type": "node", "id": 8894062193, "lat": -29.2668683, "lon": -177.907636,
           "tags": {"contact:webcam": "https://images.example.org/latest/island.jpg", ...}},
          {"type": "way", "id": 232321619, "center": {"lat": 37.6992146, "lon": -123.0018288},
           "tags": {"contact:webcam": "https://www.example.org/webcams/island/", ...}}]}

If neither answers, the store keeps the old list and tries again later (after
5 minutes, then waiting twice as long each time).
"""

import asyncio
import json
import re
from urllib.parse import urlencode, urlsplit

from ..base import Busy, CameraSource, SourceError, get_bytes
from ..model import make_camera, number, text
from ..links import first_good_link

# The one question, in each service's own language. Both ask for the tags
# and one point per object (the middle of an area), nothing more.
POSTPASS_QUERY = ("SELECT osm_type, osm_id, tags, ST_PointOnSurface(geom) AS geom "
                  "FROM postpass_pointpolygon WHERE tags ? 'contact:webcam'")
OVERPASS_QUERY = '[out:json][timeout:120];nwr["contact:webcam"];out tags center qt;'

# (address, question, seconds to wait for the answer), tried in this order.
# The store allows one source 300 seconds in all.
SERVERS = (
    ("https://postpass.geofabrik.de/api/interpreter", POSTPASS_QUERY, 60.0),
    ("https://overpass-api.de/api/interpreter", OVERPASS_QUERY, 200.0),
)
PAUSE_SECONDS = 2.0                 # before asking the next service
MAX_ANSWER_BYTES = 40 * 1024 * 1024
_POSTPASS_TYPES = {"N": "node", "W": "way", "R": "relation"}

# Who the camera says it is for. These are not webcams for the public.
_NOT_PUBLIC = frozenset({"private", "indoor"})
_NOT_PUBLIC_ZONES = frozenset({
    "entrance", "building", "atm", "shop", "bank", "parking_entrance", "gate", "door", "garage",
    "office", "school", "house", "home", "residential", "gambling", "bar", "hotel", "indoor",
})

_AIRPORT_ZONES = frozenset({"airport", "aerodrome", "airfield", "runway", "apron", "airstrip", "heliport"})
_PORT_ZONES = frozenset({"harbour", "harbor", "port", "marina", "shipping", "dock", "docks", "pier",
                         "ferry", "ferry_terminal", "lock", "quay"})
_ROAD_ZONES = frozenset({"traffic", "crossing", "road", "motorway", "highway", "tunnel", "bridge",
                         "roundabout", "junction", "intersection"})
_WEATHER_ZONES = frozenset({"weather", "volcano", "river", "lake", "mountain"})
_CITY_ZONES = frozenset({"town", "street", "square", "public", "city", "park", "station",
                         "public_transport", "public_transport_platform", "railway", "view"})
_AIRPORT_WORDS = re.compile(
    r"\b(airport|aerodrome|airfield|airstrip|flughafen|flugplatz|a[eé]roport|a[eé]rodrome"
    r"|aeropuerto|aeroporto|lufthavn|flygplats|lentoasema)\b", re.IGNORECASE)
_PORT_WORDS = re.compile(
    r"\b(harbou?r|marina|seaport|hafen|jachthaven|ferry terminal|cruise terminal|port of|port de"
    r"|puerto de|porto di|yacht ?club|boat ramp|shipping channel)\b", re.IGNORECASE)
_COMPASS = {name: index * 22.5 for index, name in enumerate(
    "N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW".split())}


def kind_of(tags: dict) -> str:
    """What a camera looks at, from the tags that happen to sit on the same object."""
    zone = str(tags.get("surveillance:zone", "")).strip().lower()
    words = " ".join(str(tags.get(key, "")) for key in ("name", "official_name", "description"))
    if "aeroway" in tags or zone in _AIRPORT_ZONES:
        return "airport"
    if (tags.get("harbour") or str(tags.get("seamark:type", "")).startswith("harbour")
            or tags.get("leisure") == "marina" or tags.get("amenity") == "ferry_terminal"
            or tags.get("landuse") in ("harbour", "port") or tags.get("industrial") == "port"
            or tags.get("waterway") in ("dock", "boatyard", "lock_gate") or zone in _PORT_ZONES):
        return "port"
    if tags.get("surveillance") == "traffic" or zone in _ROAD_ZONES:
        return "road"
    # A river gauge or weather station stays one, whatever its name says
    # ("... at Airport Road", "Great Egg Harbor River").
    if (tags.get("man_made") == "monitoring_station" or zone in _WEATHER_ZONES
            or any(key.startswith(("monitoring:", "weather:")) for key in tags)):
        return "weather"
    if _AIRPORT_WORDS.search(words):
        return "airport"
    if _PORT_WORDS.search(words):
        return "port"
    if zone in _CITY_ZONES or "place" in tags or tags.get("highway") == "pedestrian":
        return "city"
    return "other"


def why_dropped(tags: dict) -> str | None:
    """Why an object is not a webcam for the public, by its own tags; None if nothing says so."""
    if str(tags.get("surveillance", "")).strip().lower() in _NOT_PUBLIC:
        return "marked private or indoor"
    if str(tags.get("surveillance:type", "")).strip().upper() == "ALPR":
        return "a number-plate reader"
    if str(tags.get("surveillance:zone", "")).strip().lower() in _NOT_PUBLIC_ZONES:
        return "watches a door, a shop or the like"
    if str(tags.get("access", "")).strip().lower() in ("private", "no"):
        return "marked private or indoor"
    return None


def bearing_of(tags: dict) -> float | None:
    """Which way the camera looks, in degrees, when the map says so with one value."""
    value = str(tags.get("camera:direction", tags.get("direction", ""))).strip()
    found = number(value)
    if found is not None:
        return found if 0.0 <= found <= 360.0 else None
    return _COMPASS.get(value.upper())


class OsmWebcams(CameraSource):
    id = "osm"
    label = "OpenStreetMap webcam links (link only)"
    credit = "© OpenStreetMap contributors"
    link = "https://www.openstreetmap.org/copyright"
    licence = "ODbL"
    default_on = True
    # The list only; the webcam pages themselves are never loaded.
    hosts = tuple(urlsplit(address).hostname for address, _query, _seconds in SERVERS)
    media_hosts = ()
    list_max_age = 30 * 24 * 3600.0     # once a month
    max_cameras = 20000

    def __init__(self):
        self.servers = SERVERS
        self.pause = PAUSE_SECONDS
        self.allow_http = False         # the tests' stand-in server only
        self.report: dict = {}

    async def fetch(self, session):
        problem: Exception = SourceError("no map service is set")
        for index, (address, query, seconds) in enumerate(self.servers):
            if index:
                await asyncio.sleep(self.pause)
            try:
                return self.read(await self._ask(session, address, query, seconds))
            except SourceError as error:
                # Full, slow or broken: the next service holds the same map. A
                # "slow down" is remembered, so the store waits as long as asked.
                if not isinstance(problem, Busy):
                    problem = error
        raise problem

    async def _ask(self, session, server: str, query: str, seconds: float) -> bytes:
        """One question to one service: get_bytes() with a longer wait and no redirects."""
        return await get_bytes(session, server + "?" + urlencode({"data": query}), self.hosts,
                               max_bytes=MAX_ANSWER_BYTES, allow_http=self.allow_http,
                               seconds=seconds, redirects=0)

    def read(self, payload: bytes):
        """Turn one answer (from either service) into cameras. A bad object only costs itself."""
        try:
            answer = json.loads(payload)
        except (ValueError, RecursionError, UnicodeError):
            raise SourceError("the map service's answer is not readable (cut short?)") from None
        if isinstance(answer, dict) and isinstance(answer.get("features"), list):
            elements = [_from_postpass(feature) for feature in answer["features"]]
        elif isinstance(answer, dict) and isinstance(answer.get("elements"), list):
            elements = answer["elements"]
            if "error" in str(answer.get("remark", "")).lower():
                # Overpass reports "ran out of time" inside an otherwise good
                # answer, with only part of the list (or none of it) in front.
                raise SourceError("the map service gave up on the question (too busy)")
        else:
            raise SourceError("the map service's answer holds no list of objects")
        dropped: dict[str, int] = {}
        cameras = []
        for element in elements:
            camera, why = self._camera(element)
            if camera is None:
                dropped[why] = dropped.get(why, 0) + 1
            else:
                cameras.append(camera)
        kept = self.accept(cameras)
        if len(kept) < len(cameras):
            dropped["same id twice, or over the limit"] = len(cameras) - len(kept)
        self.report = {"records": len(elements), "cameras": len(kept), "dropped": dropped}
        return kept

    def _camera(self, element):
        """One camera from one map object, or None and the reason."""
        if not isinstance(element, dict) or not isinstance(element.get("tags"), dict):
            return None, "not a map object"
        tags = element["tags"]
        kind_letter = {"node": "n", "way": "w", "relation": "r"}.get(element.get("type"))
        their_id = element.get("id")
        if kind_letter is None or isinstance(their_id, bool) or not isinstance(their_id, int):
            return None, "not a map object"
        why = why_dropped(tags)
        if why:
            return None, why
        link, why = first_good_link(tags.get("contact:webcam"))
        if link is None:
            return None, "link refused: " + why
        middle = element.get("center") if isinstance(element.get("center"), dict) else element
        operator = text(tags.get("operator"))
        name = (text(tags.get("name")) or text(tags.get("official_name")) or text(tags.get("description"))
                or (f"{operator} webcam" if operator else "Webcam"))
        camera = make_camera(
            self.id, f"{kind_letter}{their_id}", name, middle.get("lat"), middle.get("lon"),
            kind=kind_of(tags), mode="link", url=link, bearing=bearing_of(tags),
            extra=operator if operator and operator not in name else None,
            page=f"https://www.openstreetmap.org/{element['type']}/{their_id}")
        return camera, "no position"


def _from_postpass(feature):
    """A Postpass feature in the shape of an Overpass object, so one reader does for both."""
    if not isinstance(feature, dict) or not isinstance(feature.get("properties"), dict):
        return None
    properties = feature["properties"]
    geometry = feature.get("geometry") if isinstance(feature.get("geometry"), dict) else {}
    point = geometry.get("coordinates") if geometry.get("type") == "Point" else None
    if not isinstance(point, list) or len(point) < 2:
        point = [None, None]
    return {"type": _POSTPASS_TYPES.get(properties.get("osm_type")), "id": properties.get("osm_id"),
            "lon": point[0], "lat": point[1], "tags": properties.get("tags")}


SOURCES = [OsmWebcams()]
