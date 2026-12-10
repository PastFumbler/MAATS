"""NASA EONET (Earth Observatory Natural Event Tracker), version 3: the open
wildfires, severe storms, volcanoes, floods, and sea and lake ice.

    GET https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=severeStorms,volcanoes,floods,seaLakeIce
    GET https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=wildfires&days=14
    -> {"events": [{"id": "EONET_12345", "title": "Typhoon Somename",
         "categories": [{"id": "severeStorms", "title": "Severe Storms"}],
         "sources": [{"id": "JTWC", "url": "https://www.metoc.navy.mil/jtwc/..."}],
         "geometry": [{"magnitudeValue": 85, "magnitudeUnit": "kts",
                       "date": "2026-12-06T12:00:00Z", "type": "Point", "coordinates": [lon, lat]}]}]}

Both asked every 30 minutes. Asked on 6 December 2026: every open event of
the five kinds at once was 5 MB, nearly all of it 7,000 wildfires that the
fire services never closed, most of them months old; the four other kinds
came to 122 kB (2 storms, 32 volcanoes, 34 ice areas, no flood), so the
wildfires are asked apart, for the past 14 days only (EONET's own `days`).
X-RateLimit-Limit: 60 (an hour); two requests every 30 minutes is 4.

What is left out: prescribed burns ("Prescribed Fire", "RX"), a wildfire not
seen for 14 days, and an iceberg not seen for a year (the ice service keeps
some open since 2011). The latest point is where the symbol goes; a storm
also gets its last 40 points as its track.

Severity: a storm from 96 knots 3, from 64 knots (hurricane strength) 2,
else 1; a wildfire from 100,000 acres 3, from 10,000 acres 2, else 1; a
volcano and a flood 2; ice 1. Only a storm of 64 knots or more flashes as
an alert.

A point far from the region its title names is left out, as in the News
list (engine/news/placecheck.py, with the place lists on this PC): on 9
December 2026 EONET placed two US wildfires in the Gulf of Guinea and in the
Libyan desert, about 10,000 to 12,000 km from the state their titles named.

Terms: the EONET documentation (eonet.gsfc.nasa.gov/docs/v3, read on 6
December 2026) states no terms of use; NASA's data are open, and each event
names its own sources, which the card credits beside "NASA EONET".
"""

import asyncio
import json
import re

from ..cameras.base import SourceError
from .base import (SOURCE_MOST, TRACK_POINTS_MOST, HazardSource, finite, hazard, iso_time, link_ok, place_of,
                   ring_centre, text, unwrap)

OTHERS_URL = ("https://eonet.gsfc.nasa.gov/api/v3/events?status=open"
              "&category=severeStorms,volcanoes,floods,seaLakeIce")
FIRES_URL = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=wildfires&days=14"
KIND_OF = {"wildfires": "wildfire", "severeStorms": "storm", "volcanoes": "volcano", "floods": "flood",
           "seaLakeIce": "ice"}
DAY = 24 * 3600.0
FIRE_DAYS = 14
ICE_DAYS = 365
# Who EONET says an event comes from, by its id: the names the card gives.
SOURCE_NAMES = {
    "JTWC": "Joint Typhoon Warning Center", "NOAA_NHC": "US National Hurricane Center",
    "IRWIN": "US wildland fire reports (IRWIN)", "InciWeb": "InciWeb", "GDACS": "GDACS",
    "SIVolcano": "Smithsonian Global Volcanism Program", "NATICE": "US National Ice Center",
    "BYU_ICE": "BYU Antarctic iceberg tracking", "EO": "NASA Earth Observatory", "CEMS": "Copernicus EMS",
    "ReliefWeb": "ReliefWeb", "IDC": "Floods (IDC)", "NASA_DISP": "NASA Disasters", "Earthdata": "NASA Earthdata",
    "AVO": "Alaska Volcano Observatory", "CALFIRE": "CAL FIRE", "BCWILDFIRE": "BC Wildfire Service",
    "FEMA": "FEMA", "MRR": "LANCE Rapid Response", "PDC": "Pacific Disaster Center", "USGS_CMT": "USGS",
}
# The pages a card's source button may open: each event's own source, on these hosts only.
# (GDACS is never asked by this engine and its pages are not opened either.)
LINK_HOSTS = ("www.metoc.navy.mil", "www.nhc.noaa.gov", "irwin.doi.gov", "inciweb.wildfire.gov",
              "inciweb.nwcg.gov", "volcano.si.edu", "usicecenter.gov", "www.natice.noaa.gov",
              "www.scp.byu.edu", "earthobservatory.nasa.gov", "emergency.copernicus.eu",
              "reliefweb.int", "www.avo.alaska.edu", "www.fire.ca.gov", "www2.gov.bc.ca",
              "disasters.nasa.gov", "www.earthdata.nasa.gov")
_OWN = re.compile(r"^EONET_[0-9]{1,10}$")
_PRESCRIBED = re.compile(r"(?i:\bprescribed\b)|\bRX\b|\bRx\b")    # also "Prescribed Fire ...", "PRESCRIBED BURN ..."


def storm_severity(knots) -> int:
    if not finite(knots):
        return 1
    return 3 if knots >= 96 else 2 if knots >= 64 else 1


def fire_severity(acres) -> int:
    if not finite(acres):
        return 1
    return 3 if acres >= 100_000 else 2 if acres >= 10_000 else 1


def read(body: bytes, source_id: str, now: float) -> dict[str, dict]:
    """The events of one answer, by id. Raises SourceError when it is not EONET's list."""
    try:
        data = json.loads(body)
    except ValueError:
        raise SourceError("its answer is not JSON") from None
    events = data.get("events") if isinstance(data, dict) else None
    if not isinstance(events, list):
        raise SourceError("its answer has no list of events")
    found: dict[str, dict] = {}
    for event in events[:3000]:
        try:
            record = _one(event, source_id, now)
        except (TypeError, ValueError, KeyError, AttributeError):
            continue                                 # one record that cannot be read: only it is left out
        if record is not None:
            found[record["id"]] = record
    return found


def _points(geometry) -> list[tuple[float, float, float, object, object]]:
    """(time, lon, lat, magnitude, unit) of each usable point, oldest first.
    A polygon counts as the middle of its outline."""
    points = []
    if not isinstance(geometry, list):
        return points
    for one in geometry[:2000]:
        if not isinstance(one, dict):
            continue
        when = iso_time(one.get("date"))
        coordinates = one.get("coordinates")
        if when is None or not isinstance(coordinates, list):
            continue
        if one.get("type") == "Point" and len(coordinates) >= 2:
            place = place_of(coordinates[0], coordinates[1])
        elif one.get("type") == "Polygon" and coordinates and isinstance(coordinates[0], list):
            ring = [place_of(point[0], point[1]) for point in coordinates[0][:2000]
                    if isinstance(point, list) and len(point) >= 2]
            ring = [point for point in ring if point is not None]
            if not ring:
                continue
            place = place_of(*ring_centre(ring))
        else:
            continue
        if place is None:
            continue
        lon, lat = place
        points.append((when, lon, lat, one.get("magnitudeValue"), one.get("magnitudeUnit")))
    points.sort(key=lambda point: point[0])
    return points


def _one(event, source_id: str, now: float) -> dict | None:
    if not isinstance(event, dict) or event.get("closed"):
        return None
    own, categories = event.get("id"), event.get("categories")
    if not isinstance(own, str) or not _OWN.match(own) or not isinstance(categories, list) or not categories:
        return None
    category = categories[0].get("id") if isinstance(categories[0], dict) else None
    kind = KIND_OF.get(category) if isinstance(category, str) else None
    title = text(event.get("title"), 80)
    if kind is None or title is None:
        return None
    points = _points(event.get("geometry"))
    if not points:
        return None
    when, lon, lat, magnitude, unit = points[-1]
    if kind == "wildfire" and (_PRESCRIBED.search(title) or now - when > FIRE_DAYS * DAY):
        return None
    if kind == "ice" and now - when > ICE_DAYS * DAY:
        return None
    facts, severity, track = [], 1, None
    if kind == "storm":
        knots = magnitude if unit == "kts" and finite(magnitude) and 0 < magnitude < 300 else None
        severity = storm_severity(knots)
        if knots is not None:
            facts.append(("Wind", f"{knots:.0f} knots ({knots * 1.852:.0f} km/h)"))
        if len(points) >= 2:
            track = unwrap([(point[1], point[2]) for point in points[-TRACK_POINTS_MOST:]])
    elif kind == "wildfire":
        acres = magnitude if unit == "acres" and finite(magnitude) and 0 < magnitude < 1e8 else None
        severity = fire_severity(acres)
        if acres is not None:
            facts.append(("Burnt area", f"{acres:,.0f} acres ({acres * 0.004047:,.0f} km²)"))
    elif kind in ("volcano", "flood"):
        severity = 2
    elif kind == "ice" and unit == "NM^2" and finite(magnitude) and 0 < magnitude < 1e6:
        facts.append(("Size", f"{magnitude:,.0f} square nautical miles"))
    named, link = [], None
    sources = event.get("sources")
    for source in sources if isinstance(sources, list) else []:
        if not isinstance(source, dict) or not isinstance(source.get("id"), str):
            continue
        name = SOURCE_NAMES.get(source["id"]) or text(source["id"], 30)
        if name and name not in named:
            named.append(name)
        link = link or link_ok(source.get("url"), LINK_HOSTS)
    if named:
        facts.append(("Reported by", ", ".join(named[:4])))
    credit = "NASA EONET" + (f", from {', '.join(named[:2])}" if named else "")
    return hazard(source_id, own, kind, title=title, severity=severity, lat=lat, lon=lon, time=when,
                  facts=facts, link=link, credit=credit, credit_link="https://eonet.gsfc.nasa.gov/",
                  track=track, alert=kind == "storm" and severity >= 2)


class NasaEonet(HazardSource):
    id, label = "nasa-eonet", "NASA EONET natural events"
    credit, link = "NASA EONET", "https://eonet.gsfc.nasa.gov/"
    credit_detail = ("Wildfires, storms, volcanoes, floods and ice: NASA's Earth Observatory Natural Event "
                     "Tracker (EONET), with each event's own sources named on its card.")
    hosts = ("eonet.gsfc.nasa.gov",)
    period = 30 * 60.0
    others_url, fires_url = OTHERS_URL, FIRES_URL
    max_bytes = 4 * 1024 * 1024

    def __init__(self, places=None):
        super().__init__()
        # (Imported here: the news package imports this module for its own EONET source.)
        from ..news.placecheck import PlaceCheck
        self.check = PlaceCheck(places)          # the bad-point check, with the place lists (None: none)
        self._others: dict[str, dict] = {}
        self._fires: dict[str, dict] = {}

    def _checked(self, body: bytes, now: float) -> dict[str, dict]:
        """read(), less the points far from the region their title names (runs in a thread)."""
        kept, _dropped = self.check.keep(list(read(body, self.id, now).values()))
        return {record["id"]: record for record in kept}

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.others_url, self.hosts, accept="application/json", max_bytes=self.max_bytes)
        others = await asyncio.to_thread(self._checked, answer.body, now) if answer.changed else self._others
        answer = await fetcher.get(self.fires_url, self.hosts, accept="application/json", max_bytes=self.max_bytes)
        fires = await asyncio.to_thread(self._checked, answer.body, now) if answer.changed else self._fires
        self._others, self._fires = others, fires
        merged = sorted({**others, **fires}.values(), key=lambda record: (-record["severity"], -record["time"]))
        self.items = {record["id"]: record for record in merged[:SOURCE_MOST]}
