"""The US National Weather Service: tornado warnings and flood warnings in force.

    GET https://api.weather.gov/alerts/active?event=Tornado%20Warning,Flash%20Flood%20Warning,Flood%20Warning
        User-Agent: MAATS/<version> (https://github.com/PastFumbler/MAATS)
        Accept: application/geo+json
    -> GeoJSON: {"features": [{"id": "https://api.weather.gov/alerts/urn:oid:...",
         "geometry": {"type": "Polygon", "coordinates": [[[lon, lat], ...]]} or null,
         "properties": {"event": "Tornado Warning", "areaDesc": "Jefferson, AL; Shelby, AL",
           "sent": "2026-12-06T16:52:00-06:00", "expires": "...", "ends": "..." or null,
           "status": "Actual", "messageType": "Alert" | "Update" | "Cancel",
           "severity": "Extreme", "certainty": "Observed", "senderName": "NWS Birmingham AL",
           "headline": "...", "parameters": {"VTEC": ["/O.NEW.KBMX.TO.W.0052.000000T0000Z-261206T2330Z/"],
             "flashFloodDamageThreat": ["CATASTROPHIC"], "tornadoDetection": ["RADAR INDICATED"]}}}]}

Asked every 2 minutes with If-None-Match. Asked once on 6 December 2026: 200,
41 alerts in 321 kB (41 kB as sent, compressed), ETag and
`Cache-Control: max-age=5`. Every warning had its polygon; the tornado
watches (asked that once) had none, so watches are not asked. A warning
without a polygon is left out.

Severe Thunderstorm Warnings are NOT asked: there can be hundreds on a
spring afternoon, and they are not what the layer is for (tornadoes and
floods); docs/ARCHITECTURE.md ("Natural hazards") says why.

A warning keeps one id through its updates: the VTEC office, kind and
number with the year it was sent. It goes from the map at its `ends`, or
its `expires` when it has no end, even before the next answer.

Severity: a Tornado Warning 3, a Flash Flood Warning 2 (3 when its damage
threat is "catastrophic": a flash flood emergency), a Flood Warning 1. A
Tornado Warning and a flash flood emergency flash as alerts.

Terms: "All of the information presented via the API is intended to be open
data, free to use for any purpose"; "A User Agent is required to identify
your application" (weather.gov, "API Web Service", read on 6 December 2026).
"""

import hashlib
import json
import re

from ..cameras.base import SourceError
from .base import (AREA_POINTS_MOST, RING_POINTS_MOST, RINGS_MOST, SOURCE_MOST, HazardSource, hazard, iso_time,
                   place_of, ring_centre, text, thin)

URL = ("https://api.weather.gov/alerts/active"
       "?event=Tornado%20Warning,Flash%20Flood%20Warning,Flood%20Warning")
EVENTS = {"Tornado Warning": "tornado", "Flash Flood Warning": "flood", "Flood Warning": "flood"}
_VTEC = re.compile(r"/[OTEX]\.[A-Z]{3}\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.([0-9]{4})\.")
_YEAR = re.compile(r"^([0-9]{4})-")
_HAIL = re.compile(r"^[0-9]+(\.[0-9]+)?$")              # inches, written as "1.75"


def severity_of(event: str, catastrophic: bool) -> int:
    if event == "Tornado Warning":
        return 3
    if event == "Flash Flood Warning":
        return 3 if catastrophic else 2
    return 1


def read(body: bytes, source_id: str, now: float) -> dict[str, dict]:
    """The warnings in force of one answer, by id. Raises SourceError when it is not a GeoJSON list."""
    try:
        data = json.loads(body)
    except ValueError:
        raise SourceError("its answer is not JSON") from None
    features = data.get("features") if isinstance(data, dict) else None
    if not isinstance(features, list):
        raise SourceError("its answer has no list of alerts")
    found: dict[str, dict] = {}
    for feature in features[:3000]:
        try:
            record = _one(feature, source_id, now)
        except (TypeError, ValueError, KeyError, AttributeError):
            continue                                 # one record that cannot be read: only it is left out
        if record is None:
            continue
        held = found.get(record["id"])
        if held is None or record["time"] >= held["time"]:
            found[record["id"]] = record                 # an update of the same warning: the latest
    return found


def _rings(geometry) -> list:
    """The outer outlines of a Polygon or MultiPolygon, thinned; [] when there is none."""
    if not isinstance(geometry, dict):
        return []
    coordinates = geometry.get("coordinates")
    if geometry.get("type") == "Polygon":
        polygons = [coordinates]
    elif geometry.get("type") == "MultiPolygon" and isinstance(coordinates, list):
        polygons = coordinates[:RINGS_MOST]
    else:
        return []
    rings, total = [], 0
    for polygon in polygons:
        if not isinstance(polygon, list) or not polygon or not isinstance(polygon[0], list):
            continue
        places = [place_of(point[0], point[1]) for point in polygon[0][:5000]
                  if isinstance(point, list) and len(point) >= 2]
        ring = [[round(place[0], 4), round(place[1], 4)] for place in places if place is not None]
        if len(ring) < 4:
            continue
        ring = thin(ring, RING_POINTS_MOST)
        if total + len(ring) > AREA_POINTS_MOST:
            break
        total += len(ring)
        rings.append(ring)
    return rings


def _own_id(properties: dict) -> str:
    """The VTEC office, kind and number with the year sent ("KBMX-TO-W-0052-2026"); else a short hash."""
    vtec = (properties.get("parameters") or {}).get("VTEC") if isinstance(properties.get("parameters"), dict) else None
    year = _YEAR.match(properties.get("sent") or "") if isinstance(properties.get("sent"), str) else None
    if isinstance(vtec, list) and vtec and isinstance(vtec[0], str) and year:
        found = _VTEC.search(vtec[0])
        if found:
            return "-".join(found.groups()) + f"-{year.group(1)}"
    key = properties.get("id") if isinstance(properties.get("id"), str) else json.dumps(properties.get("sent"))
    return hashlib.sha1(key.encode("utf-8", "replace")).hexdigest()[:12]


def _first(parameters, name: str) -> str | None:
    value = parameters.get(name) if isinstance(parameters, dict) else None
    return value[0] if isinstance(value, list) and value and isinstance(value[0], str) else None


def _one(feature, source_id: str, now: float) -> dict | None:
    if not isinstance(feature, dict) or not isinstance(feature.get("properties"), dict):
        return None
    properties = feature["properties"]
    event = properties.get("event")
    kind = EVENTS.get(event) if isinstance(event, str) else None
    if kind is None or properties.get("status") != "Actual" or properties.get("messageType") == "Cancel":
        return None
    sent = iso_time(properties.get("sent"))
    until = iso_time(properties.get("ends")) or iso_time(properties.get("expires"))
    if sent is None or until is None or until <= now:
        return None
    rings = _rings(feature.get("geometry"))
    if not rings:
        return None                                       # no polygon: not on the map
    biggest = max(rings, key=len)
    lon, lat = ring_centre(biggest)
    parameters = properties.get("parameters")
    damage = (_first(parameters, "flashFloodDamageThreat") or "").upper()
    catastrophic = damage == "CATASTROPHIC" or "FLASH FLOOD EMERGENCY" in (text(properties.get("headline"), 400) or "").upper()
    severity = severity_of(event, catastrophic)
    facts = []
    if catastrophic:
        facts.append(("Threat", "Flash flood emergency: catastrophic damage threatened"))
    detection = _first(parameters, "tornadoDetection")
    if detection:
        facts.append(("Tornado", detection.capitalize()))
    hail = _first(parameters, "maxHailSize")
    if hail and _HAIL.match(hail) and float(hail) > 0:
        facts.append(("Hail up to", f"{hail} inches"))
    if damage and not catastrophic:
        facts.append(("Damage threat", damage.capitalize()))
    if isinstance(properties.get("certainty"), str):
        facts.append(("Certainty", properties["certainty"]))
    facts.append(("Areas", properties.get("areaDesc")))
    facts.append(("Issued by", properties.get("senderName")))
    if properties.get("messageType") == "Update":
        facts.append(("Message", "An update of an earlier warning"))
    link = f"https://forecast.weather.gov/MapClick.php?lat={lat:.4f}&lon={lon:.4f}"
    place = text(properties.get("areaDesc"), 120)
    return hazard(source_id, _own_id(properties), kind, title=event, severity=severity, lat=lat, lon=lon,
                  time=sent, until=until, place=place, facts=facts, link=link,
                  credit="US National Weather Service", credit_link="https://www.weather.gov/",
                  area=rings, alert=event == "Tornado Warning" or catastrophic)


class NwsAlerts(HazardSource):
    id, label = "nws-alerts", "US Weather Service warnings"
    credit, link = "US National Weather Service", "https://www.weather.gov/"
    credit_detail = ("Tornado and flood warnings in the United States: the National Weather Service "
                     "(api.weather.gov), open data, free to use for any purpose.")
    hosts = ("api.weather.gov",)
    period = 2 * 60.0
    url = URL
    max_bytes = 6 * 1024 * 1024

    def __init__(self):
        super().__init__()
        self._etag: str | None = None
        self._held: dict[str, dict] = {}

    async def fetch(self, fetcher, now: float) -> None:
        # The Weather Service asks for a name with a way to reach the program: the project's home.
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, accept="application/geo+json",
                                   max_bytes=self.max_bytes, with_address=True)
        if answer.changed:
            self._held = read(answer.body, self.id, now)
            self._etag = answer.etag
        ordered = sorted(self._held.values(), key=lambda record: (-record["severity"], -record["time"]))
        self.items = {record["id"]: record for record in ordered[:SOURCE_MOST]}
