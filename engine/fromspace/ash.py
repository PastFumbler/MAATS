"""Volcanic ash (docs/ARCHITECTURE.md, "From satellites", "Volcanic ash"): the
international SIGMETs for volcanic ash from the NOAA Aviation Weather Center's
Data API, open to all with no key:

    https://aviationweather.gov/api/data/isigmet?format=geojson&hazard=va

Every 10 minutes while the layer is on, with conditional requests. Each one
is an aviation warning of where an ash cloud is (an area, the heights it
reaches, how long the warning holds), not a forecast of where ash falls.

What is done with the answer:
  * only features whose "hazard" is VA are kept (the hazard=va filter is not
    in the API's documentation, so it is checked here too); 204 or an empty
    answer: no warnings in force (not trouble);
  * the same warning is often listed more than once: duplicates are dropped,
    by the raw text (upper case, spaces made single), and by the same area
    (to 0.1 degree) and the same times; how many went is counted. Each warning
    comes twice, seriesId "3" (the area seen now) and "3F" (the forecast area,
    the same text): an "F" one is never shown (it is not where the ash is now),
    and counts as a duplicate when its text is shown;
  * only the warnings valid now are shown (validTimeFrom <= now < validTimeTo;
    times as ISO text or seconds, "receiptTime" is not used); the clock is
    looked at every minute, so one that runs out goes without a new request;
  * the volcano's name is read from the raw text ("VA ERUPTION MT SHEVELUCH
    PSN ..." -> "Sheveluch", "VA FUEGO PSN" -> "Fuego", "VA MT VOLCAN PURACE
    PSN" and "VA CLD MT VOLCAN PURACE PSN" -> "Purace"); the heights from
    "base" and "top" (feet), and either one missing from the raw text
    ("SFC/FL250", "FL100/180", "SFC/AL160", "SFC/10000FT", "TOP FL350"); the
    movement from "dir" and "spd", else
    from the raw text ("MOV E 20KT", "STNR");
  * an area that crosses the 180 degree line is drawn the short way round:
    every ring's longitudes are made continuous (hazards.base.unwrap), and
    its label goes at the middle of the outer ring (hazards.base.ring_centre).
"""

import hashlib
import json
import re
import time

from ..cameras.base import SourceError
from ..hazards.base import ring_centre, unwrap
from .feed import Feed
from .times import iso_epoch

URL = "https://aviationweather.gov/api/data/isigmet?format=geojson&hazard=va"
JSON_MOST = 4 * 1024 * 1024
TICK = 60.0
RAW_MOST = 4000
AREAS_MOST = 200
ID_FORM = r"a:[0-9a-f]{16}"

# "VA ERUPTION MT SHEVELUCH PSN", "VA FUEGO PSN", "VA MT VOLCAN PURACE PSN"; "VA CLD MT VOLCAN PURACE PSN"
# (after "CLD" only with "MT" or "VOLCAN"); then the older form that ends at the next "VA" ("VA ERUPTION MT
# SHEVELUCH VA CLD ..."). "VA CLD OBS ...", "VA CLD APRX PSN ..." name no volcano.
_NAMES = (
    re.compile(r"\bVA\s+(?:ERUPTION\s+)?(?:MT\s+)?(?:VOLCANO?\s+)?(?!(?:ERUPTION|CLD|MT|VOLCANO?)\b)"
               r"([A-Z][A-Z' \-]{1,40}?)\s+(?:PSN|LOC)\b"),
    re.compile(r"\bVA\s+CLD\s+(?:MT\s+(?:VOLCANO?\s+)?|VOLCANO?\s+)(?!(?:ERUPTION|CLD|MT|VOLCANO?)\b)"
               r"([A-Z][A-Z' \-]{1,40}?)\s+(?:PSN|LOC)\b"),
    re.compile(r"\bVA\s+ERUPTION\s+(?:MT|VOLCANO)?\s*([A-Z][A-Z' \-]{1,40}?)\s+(?:PSN|LOC|VA\b)"),
)
_LEVELS = re.compile(r"\b(SFC|FL\d{3}|\d{4,5}FT)/(FL\d{3}|\d{4,5}FT|(?:AL)?\d{3})\b")   # "AL160": 16,000 ft
_TOP = re.compile(r"\bTOP\s+(?:ABV\s+)?FL(\d{3})\b")
_STILL = re.compile(r"\bSTNR\b")
_MOVING = re.compile(r"\bMOV\s+([NSEW]{1,3})\s+(\d{1,3})\s*KT\b")
COMPASS = {
    "N": "north", "NNE": "north-north-east", "NE": "north-east", "ENE": "east-north-east", "E": "east",
    "ESE": "east-south-east", "SE": "south-east", "SSE": "south-south-east", "S": "south", "SSW": "south-south-west",
    "SW": "south-west", "WSW": "west-south-west", "W": "west", "WNW": "west-north-west", "NW": "north-west",
    "NNW": "north-north-west",
}


def normalised(raw: str) -> str:
    return " ".join(raw.upper().split())


def when_of(value) -> int | None:
    """Seconds since 1970 of an ISO time or of a number of seconds (as a number or as text), or None."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return int(value) if value == value and value > 0 else None
    if isinstance(value, str):
        text = value.strip()
        if re.fullmatch(r"\d{9,11}", text):
            return int(text)
        return iso_epoch(text)
    return None


def feet_of(value) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        made = float(value)
    except (TypeError, ValueError):
        return None
    return int(made) if made == made and 0 <= made <= 100000 else None


def volcano_of(raw: str) -> str:
    """The volcano's name in the raw text, as a name is written ("Sheveluch"); "" when it is not there."""
    text = normalised(raw)
    found = next((made for made in (pattern.search(text) for pattern in _NAMES) if made), None)
    if not found:
        return ""
    return " ".join(part.capitalize() if "'" not in part else part.title() for part in found.group(1).split())


def _feet(level: str) -> int:
    """Feet of "SFC", "FL250", "250" or "AL250" (hundreds of feet after a "/") or "10000FT"."""
    if level == "SFC":
        return 0
    if level.endswith("FT"):
        return int(level[:-2])
    return int(level.removeprefix("FL").removeprefix("AL")) * 100


def levels_of(raw: str) -> tuple[int | None, int | None]:
    """(base, top) in feet from the raw text ("SFC/FL250" -> 0, 25000; "FL100/180" -> 10000, 18000;
    "SFC/10000FT" -> 0, 10000; "TOP FL350" -> None, 35000), or (None, None)."""
    text = normalised(raw)
    found = _LEVELS.search(text)
    if found:
        return _feet(found.group(1)), _feet(found.group(2))
    found = _TOP.search(text)
    if found:
        return None, int(found.group(1)) * 100
    return None, None


def moving_of(direction, speed, raw: str) -> str:
    """"Towards the east at 20 knots", "Not moving", or "" when the warning does not say."""
    word = COMPASS.get(str(direction or "").strip().upper())
    knots = feet_of(speed)
    found = _MOVING.search(normalised(raw))
    if word is None and found:
        word, knots = COMPASS.get(found.group(1)), knots or int(found.group(2))
    if word and knots:
        return f"Towards the {word} at {knots} knots"
    if word:
        return f"Towards the {word}"
    if _STILL.search(normalised(raw)):
        return "Not moving"
    return ""


def _point(value) -> list[float] | None:
    if not isinstance(value, (list, tuple)) or len(value) < 2:
        return None
    lon, lat = value[0], value[1]
    if not all(isinstance(one, (int, float)) and not isinstance(one, bool) for one in (lon, lat)):
        return None
    if not (-540.0 <= lon <= 540.0 and -90.0 <= lat <= 90.0):
        return None
    return [float(lon), float(lat)]


def _ring(value) -> list | None:
    if not isinstance(value, list):
        return None
    points = [_point(one) for one in value]
    if len(points) < 3 or any(point is None for point in points):
        return None
    return unwrap(points)


def _polygon(value) -> list | None:
    if not isinstance(value, list) or not value:
        return None
    rings = [_ring(one) for one in value]
    if any(ring is None for ring in rings):
        return None
    return rings


def geometry_of(raw) -> tuple[dict, list[float]] | None:
    """(the geometry for the map, the label's [lon, lat]) of a Polygon, MultiPolygon or Point; None otherwise."""
    if not isinstance(raw, dict):
        return None
    kind, coordinates = raw.get("type"), raw.get("coordinates")
    if kind == "Point":
        point = _point(coordinates)
        if point is None:
            return None
        lon = ((point[0] + 180.0) % 360.0) - 180.0
        return {"type": "Point", "coordinates": [round(lon, 4), round(point[1], 4)]}, [round(lon, 4), round(point[1], 4)]
    if kind == "Polygon":
        rings = _polygon(coordinates)
        if rings is None:
            return None
        return {"type": "Polygon", "coordinates": rings}, list(ring_centre(rings[0]))
    if kind == "MultiPolygon":
        if not isinstance(coordinates, list) or not coordinates:
            return None
        polygons = [_polygon(one) for one in coordinates]
        if any(polygon is None for polygon in polygons):
            return None
        biggest = max(polygons, key=lambda polygon: len(polygon[0]))
        return {"type": "MultiPolygon", "coordinates": polygons}, list(ring_centre(biggest[0]))
    return None


def _text(value, most: int = 80) -> str:
    return " ".join(value.split())[:most] if isinstance(value, str) else ""


def _area_key(geometry: dict, start: int | None, end: int | None) -> str:
    def rounded(value):
        if isinstance(value, list):
            return [rounded(one) for one in value]
        return round(value, 1)
    return json.dumps([geometry["type"], rounded(geometry["coordinates"]), start, end], separators=(",", ":"))


def read_sigmets(body: bytes) -> tuple[list[dict], int]:
    """(every volcanic ash warning, duplicates left out, each with its own times), from the GeoJSON answer.
    An empty answer: ([], 0). Raises SourceError when it is not GeoJSON."""
    if not body.strip():
        return [], 0
    try:
        made = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise SourceError("the ash warnings are not JSON") from None
    if isinstance(made, list):
        features = made
    elif isinstance(made, dict) and isinstance(made.get("features"), list):
        features = made["features"]
    else:
        raise SourceError("the ash warnings are not a list")
    read: list[tuple] = []
    for feature in features:
        if not isinstance(feature, dict) or not isinstance(feature.get("properties"), dict):
            continue
        properties = feature["properties"]
        if str(properties.get("hazard") or "").strip().upper() != "VA":
            continue
        drawn = geometry_of(feature.get("geometry"))
        if drawn is None:
            continue
        raw = properties.get("rawSigmet") if isinstance(properties.get("rawSigmet"), str) else ""
        end = when_of(properties.get("validTimeTo"))
        if end is None:
            continue
        # AWC sends a warning twice: seriesId "3" (the area seen now) and "3F" (the area it is forecast to
        # cover later, the same text).
        forecast = str(properties.get("seriesId") or "").strip().upper().endswith("F")
        read.append((properties, drawn, raw, normalised(raw), when_of(properties.get("validTimeFrom")), end, forecast))
    seen_now = {plain for _, _, _, plain, _, _, forecast in read if plain and not forecast}
    areas: list[dict] = []
    seen_raw: set[str] = set()
    seen_area: set[str] = set()
    duplicates = 0
    for properties, (geometry, label), raw, plain, start, end, forecast in read:
        if forecast:
            # Never shown as an area seen now; a copy of a warning that is shown counts as a duplicate.
            if plain in seen_now:
                duplicates += 1
            continue
        area_key = _area_key(geometry, start, end)
        if (plain and plain in seen_raw) or area_key in seen_area:
            duplicates += 1
            continue
        if plain:
            seen_raw.add(plain)
        seen_area.add(area_key)
        base, top = feet_of(properties.get("base")), feet_of(properties.get("top"))
        if base is None or top is None:
            raw_base, raw_top = levels_of(raw)
            base = raw_base if base is None else base
            top = raw_top if top is None else top
        identity = plain or area_key
        areas.append({
            "id": "a:" + hashlib.sha1(identity.encode("utf-8")).hexdigest()[:16],
            "name": volcano_of(raw), "geometry": geometry, "label": label,
            "base_ft": base, "top_ft": top, "from": start, "until": end,
            "fir": _text(properties.get("firName")) or _text(properties.get("firId")),
            "issued_by": _text(properties.get("icaoId")) or _text(properties.get("firId")),
            "moving": moving_of(properties.get("dir"), properties.get("spd"), raw),
            "raw": raw.strip()[:RAW_MOST],
        })
        if len(areas) >= AREAS_MOST:
            break
    areas.sort(key=lambda area: (area["from"] or 0, area["id"]))
    return areas, duplicates


def in_force(areas: list[dict], now: float) -> list[dict]:
    return [area for area in areas if (area["from"] is None or area["from"] <= now) and now < area["until"]]


class Ash(Feed):
    name = "ash"
    cadence = 600.0
    tick = TICK

    def __init__(self, net, clock=time.time, url: str = URL):
        super().__init__(net, clock)
        self.url = url
        self.areas: list[dict] = []                    # every warning read (duplicates out), valid now or not
        self.shown: list[dict] = []                    # those in force now
        self.duplicates = 0
        self._mark: tuple = (None, None)

    async def fetch(self) -> bool:
        answer = await self.net.get_text(self.url, *self._mark, most=JSON_MOST,
                                         accept="application/geo+json,application/json")
        if not answer.changed:
            return self._look()
        areas, duplicates = read_sigmets(answer.body)
        self._mark = (answer.etag, answer.modified)
        before = [area["id"] for area in self.areas], self.duplicates
        self.areas, self.duplicates = areas, duplicates
        looked = self._look()
        return looked or before != ([area["id"] for area in areas], duplicates)

    def tick_now(self) -> None:
        if self._look():
            self.changed()

    def _look(self) -> bool:
        """The warnings in force now; True when that changed."""
        shown = in_force(self.areas, self._clock())
        moved = [area["id"] for area in shown] != [area["id"] for area in self.shown]
        self.shown = shown
        return moved

    def answer(self) -> dict:
        if not self.on:
            return {"on": False}
        shown = self.fetched is not None and not self.stale
        return {
            "on": True, "loading": self.loading, "areas": self.shown if shown else [],
            "duplicates": self.duplicates if shown else 0, "trouble": self.trouble,
            "retry_at": int(self.retry_at) if self.retry_at else None,
            "fetched": int(self.fetched) if self.fetched else None,
        }
