"""USGS: strong earthquakes of the past week.

    GET https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson
    -> GeoJSON: {"features": [{"id": "us6000uey8",
         "properties": {"mag": 4.7, "place": "22 km S of Hihifo, Tonga", "time": 1796173583489,
           "url": "https://earthquake.usgs.gov/earthquakes/eventpage/us6000uey8",
           "alert": null, "tsunami": 0, "status": "reviewed", "magType": "mb",
           "type": "earthquake", "title": "M 4.7 - 22 km S of Hihifo, Tonga"},
         "geometry": {"type": "Point", "coordinates": [lon, lat, depth km]}}]}

Asked once on 2 December 2026 with the plain name: 200, 73 kB in 0.1 s, 102
earthquakes, 4 of them of magnitude 6 or more; Last-Modified is given and
`Cache-Control: max-age=60`. (The "significant" feed news.md names was asked
too: 9 events, among them a magnitude 4.4 and only 3 of the 4 strong ones, so
the magnitude feed is the one used.) Only magnitude 6.0 and more is taken.

How much an earthquake matters to cargo is NOT its magnitude: on the day of
the trial a magnitude 7.4 in the open sea 295 km from the nearest island,
which USGS itself rated "green" (little or no damage expected), would have
pulsed red beside the Strait of Hormuz. So the severity is USGS's own damage
estimate (PAGER), and the magnitude is only a floor while there is none:

    PAGER red      severity 3      PAGER orange   severity 2
    PAGER yellow   severity 1      PAGER green    severity 0: in the list, no circle
    not rated yet  1 from magnitude 7.0, else 0
    a port, strait, canal or cargo airport of MAATS's place list within
    100 km: at least 1 (a notice), whatever PAGER says

USGS's `tsunami` mark does NOT raise the severity. USGS: "This flag is set to
1 for large events in oceanic regions and 0 otherwise. The existence or value
of this flag does not indicate if a tsunami actually did or will exist." On
the day of the trial it was set for an earthquake 139 km deep under inland
Chiapas. The item's text says that the mark is set and what it means.

Terms: "USGS-authored or produced data and information are considered to be
in the U.S. Public Domain" (usgs.gov, copyrights and credits; news.md).
"""

import json
import math
from datetime import datetime, timezone

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import ALERT_DAYS, NewsItem, clean_line
from ..places import nearest_place

URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson"
MIN_MAGNITUDE = 6.0                 # smaller ones are not taken
UNRATED_NOTICE_MAGNITUDE = 7.0     # not rated by PAGER yet: a notice from this magnitude
PAGER = {"green": 0, "yellow": 1, "orange": 2, "red": 3}
NEAR_KM = 100.0                     # a place of the place list this close makes it a notice at least


def severity_of(magnitude: float, alert, near: bool) -> int:
    """See the top of this file."""
    rated = PAGER.get(alert.lower()) if isinstance(alert, str) else None
    severity = rated if rated is not None else (1 if magnitude >= UNRATED_NOTICE_MAGNITUDE else 0)
    return max(severity, 1) if near else severity
CREDIT = "U.S. Geological Survey. Automatic and preliminary figures may change."


class Usgs(NewsSource):
    id, label = "usgs", "USGS earthquakes"
    kind = "alert"
    credit, link = "USGS", "https://earthquake.usgs.gov/"
    credit_detail = "Earthquakes: U.S. Geological Survey (public domain)."
    hosts = ("earthquake.usgs.gov",)
    link_hosts = ("earthquake.usgs.gov",)
    period = 15 * 60.0
    url = URL

    def __init__(self):
        super().__init__()
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, modified=self._modified,
                                   accept="application/json")
        if not answer.changed:
            return None
        items = self.read(answer.body, now)
        self._modified = answer.modified
        return items

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        try:
            features = json.loads(body).get("features")
        except (ValueError, AttributeError, UnicodeError):
            raise SourceError("the answer is not readable") from None
        if not isinstance(features, list):
            raise SourceError("the answer holds no list of earthquakes")
        items = []
        for feature in features[:2000]:
            item = self._item(feature, now)
            if item is not None:
                items.append(item)
        return items[:40]

    def _item(self, feature, now: float) -> NewsItem | None:
        if not isinstance(feature, dict) or not isinstance(feature.get("id"), str):
            return None
        properties, geometry = feature.get("properties"), feature.get("geometry")
        if not isinstance(properties, dict) or not isinstance(geometry, dict):
            return None
        magnitude, point = properties.get("mag"), geometry.get("coordinates")
        if isinstance(magnitude, bool) or not isinstance(magnitude, (int, float)):
            return None
        if not math.isfinite(magnitude) or magnitude < MIN_MAGNITUDE or magnitude > 10.5:
            return None
        if properties.get("type") not in (None, "earthquake"):
            return None
        if not isinstance(point, list) or len(point) < 2:
            return None
        when = properties.get("time")
        if isinstance(when, bool) or not isinstance(when, (int, float)) or not math.isfinite(when):
            return None
        published = min(when / 1000.0, now)
        if published < now - 2 * ALERT_DAYS * 86400.0:
            return None             # long over, or a time that makes no sense: that one is left out
        where = clean_line(properties.get("place"), 120)
        title = f"Earthquake of magnitude {magnitude:.1f}" + (f", {where}" if where else "")
        lines = [f"Magnitude {magnitude:.1f}" + (f" ({clean_line(str(properties.get('magType')), 10)})"
                                                 if properties.get("magType") else "") + "."]
        if where:
            lines.append(f"Where: {where}.")
        if len(point) > 2 and isinstance(point[2], (int, float)) and not isinstance(point[2], bool):
            lines.append(f"Depth: {round(point[2])} km.")
        try:
            moment = datetime.fromtimestamp(published, timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
        lines.append(f"Time: {moment.day} {moment:%b %Y, %H:%M} UTC.")
        tsunami = properties.get("tsunami") == 1
        lat, lon = point[1], point[0]
        near = None
        if all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
               for value in (lat, lon)) and abs(lat) <= 90 and abs(lon) <= 180:
            near = nearest_place(lat, lon, NEAR_KM)
        if near is not None:
            lines.append(f"About {round(near[1])} km from {near[0].name} (reckoned by Planeteer - MAATS).")
        if tsunami:
            lines.append("USGS's tsunami mark is set: it is set for every large earthquake in an ocean "
                         "region and does not say that there is a tsunami. The tsunami warning centres do.")
        if isinstance(properties.get("alert"), str):
            lines.append("USGS estimate of the damage (PAGER): " + clean_line(properties["alert"], 20) + ".")
        if isinstance(properties.get("status"), str):
            lines.append("Status of the figures: " + clean_line(properties["status"], 30) + ".")
        return NewsItem(
            kind="alert", source_id=self.id, source="USGS", key=feature["id"], title=title,
            published=published, tags=["weather"],
            severity=severity_of(magnitude, properties.get("alert"), near is not None),
            lat=point[1], lon=point[0], place=where or None, located="source",
            link=self.usable(properties.get("url")), text="\n".join(lines), credit=CREDIT,
            credit_link=self.link, leaves=published + ALERT_DAYS * 86400.0, symbol="earthquake")
