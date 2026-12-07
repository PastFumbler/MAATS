"""USGS: the earthquakes of the past day, and the significant ones of the week.

    GET https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson       every 5 minutes
    GET https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_week.geojson   every 30 minutes
    -> GeoJSON: {"features": [{"id": "us7000abcd",
         "properties": {"mag": 6.1, "place": "48 km SSW of Somewhere", "time": 1796173583489,
           "url": "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd",
           "alert": "yellow", "tsunami": 0, "status": "reviewed", "magType": "mww",
           "type": "earthquake", "title": "M 6.1 - 48 km SSW of Somewhere"},
         "geometry": {"type": "Point", "coordinates": [lon, lat, depth km]}}]}

Asked once on 6 December 2026 with the engine's plain name: 200, 44
earthquakes in 31.5 kB; Last-Modified is given (sent back as
If-Modified-Since) and `Cache-Control: max-age=60`.

Severity (docs/ARCHITECTURE.md, "Natural hazards"): 3 from magnitude 7.0 or
a PAGER damage estimate of orange or red; 2 from magnitude 6.0 or PAGER
yellow; else 1. USGS's `tsunami` mark is shown as a fact but does not raise
the severity: USGS says it "does not indicate if a tsunami actually did or
will exist". An earthquake of severity 2 or 3 flashes as an alert.

Terms: "USGS-authored or produced data and information are considered to be
in the U.S. Public Domain"; credit asked for: "U.S. Geological Survey"
(usgs.gov, "Copyrights and Credits", read on 6 December 2026).
"""

import json
import re

from ..cameras.base import SourceError
from .base import SOURCE_MOST, HazardSource, finite, hazard, link_ok, place_of

DAY_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson"
WEEK_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_week.geojson"
WEEK_PERIOD = 30 * 60.0
PAGER = {"green": "Green: little or no damage expected", "yellow": "Yellow: some damage possible",
         "orange": "Orange: significant damage likely", "red": "Red: extensive damage probable"}
_OWN = re.compile(r"^[a-z0-9]{2,40}$")


def severity_of(magnitude: float, alert) -> int:
    if magnitude >= 7.0 or alert in ("orange", "red"):
        return 3
    if magnitude >= 6.0 or alert == "yellow":
        return 2
    return 1


def read(body: bytes, source_id: str) -> dict[str, dict]:
    """The earthquakes of one answer, by id. Raises SourceError when it is not a GeoJSON feed."""
    try:
        data = json.loads(body)
    except ValueError:
        raise SourceError("its answer is not JSON") from None
    features = data.get("features") if isinstance(data, dict) else None
    if not isinstance(features, list):
        raise SourceError("its answer has no list of earthquakes")
    found: dict[str, dict] = {}
    for feature in features[:2000]:
        try:
            record = _one(feature, source_id)
        except (TypeError, ValueError, KeyError, AttributeError):
            continue                                 # one record that cannot be read: only it is left out
        if record is not None:
            found[record["id"]] = record
    return found


def _one(feature, source_id: str) -> dict | None:
    if not isinstance(feature, dict):
        return None
    own, properties, geometry = feature.get("id"), feature.get("properties"), feature.get("geometry")
    if not isinstance(own, str) or not _OWN.match(own) or not isinstance(properties, dict) \
            or not isinstance(geometry, dict) or geometry.get("type") != "Point":
        return None
    if properties.get("type", "earthquake") != "earthquake":
        return None                                  # quarry blasts, explosions
    coordinates = geometry.get("coordinates")
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        return None
    place = place_of(coordinates[0], coordinates[1])
    depth = coordinates[2] if len(coordinates) > 2 else None
    magnitude, when = properties.get("mag"), properties.get("time")
    if place is None or not finite(magnitude) or not finite(when) or not -2 <= magnitude <= 10:
        return None
    lon, lat = place
    alert = properties.get("alert")
    alert = alert if isinstance(alert, str) and alert in PAGER else None
    severity = severity_of(magnitude, alert)
    kind_of_magnitude = properties.get("magType")
    facts = [("Magnitude", f"{magnitude:.1f}" + (f" ({kind_of_magnitude})" if isinstance(kind_of_magnitude, str)
                                                 and kind_of_magnitude.isalnum() and len(kind_of_magnitude) <= 6 else ""))]
    if finite(depth) and -10 <= depth <= 800:
        facts.append(("Depth", f"{depth:.0f} km"))
    if alert:
        facts.append(("Damage estimate (PAGER)", PAGER[alert]))
    if properties.get("tsunami") == 1:
        facts.append(("Tsunami mark", "Set: a large earthquake at sea. It does not say that a tsunami happened"))
    status = properties.get("status")
    if status in ("reviewed", "automatic"):
        facts.append(("Figures", "Reviewed by a seismologist" if status == "reviewed" else "Automatic, may change"))
    return hazard(source_id, own, "earthquake", title=f"M {magnitude:.1f} earthquake", severity=severity,
                  lat=lat, lon=lon, time=when / 1000.0, place=properties.get("place"), facts=facts,
                  link=link_ok(properties.get("url"), ("earthquake.usgs.gov",)),
                  credit="USGS", credit_link="https://earthquake.usgs.gov/", alert=severity >= 2)


class UsgsQuakes(HazardSource):
    id, label = "usgs-quakes", "USGS earthquakes"
    credit, link = "USGS", "https://earthquake.usgs.gov/"
    credit_detail = ("Earthquakes: U.S. Geological Survey (public domain). Automatic figures may change. "
                     "Credit: U.S. Geological Survey.")
    hosts = ("earthquake.usgs.gov",)
    period = 5 * 60.0
    day_url, week_url = DAY_URL, WEEK_URL

    def __init__(self):
        super().__init__()
        self._day: dict[str, dict] = {}
        self._week: dict[str, dict] = {}
        self._day_modified: str | None = None
        self._week_modified: str | None = None
        self._week_due = 0.0

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.day_url, self.hosts, modified=self._day_modified,
                                   accept="application/json")
        if answer.changed:
            self._day = read(answer.body, self.id)
            self._day_modified = answer.modified
        if now >= self._week_due:
            answer = await fetcher.get(self.week_url, self.hosts, modified=self._week_modified,
                                       accept="application/json")
            if answer.changed:
                self._week = read(answer.body, self.id)
                self._week_modified = answer.modified
            self._week_due = now + WEEK_PERIOD
        merged = {**self._week, **self._day}
        newest = sorted(merged.values(), key=lambda record: (-record["severity"], -record["time"]))
        self.items = {record["id"]: record for record in newest[:SOURCE_MOST]}
