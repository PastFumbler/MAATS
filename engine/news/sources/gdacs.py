"""GDACS: disaster alerts of the United Nations and the European Commission.

    GET https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH
          ?eventlist=TC;EQ;FL;VO&alertlevel=orange;red
    -> GeoJSON: {"features": [{"geometry": {"type": "Point", "coordinates": [lon, lat]},
         "properties": {"eventtype": "TC", "eventid": 1001346, "name": "Tropical Cyclone ...",
           "htmldescription": "Red Tropical Cyclone ... in India from: ... to: ...",
           "alertlevel": "Red", "iscurrent": "false", "country": "India",
           "fromdate": "2026-11-01T00:00:00", "todate": "...", "datemodified": "...",
           "url": {"report": "https://www.gdacs.org/report.aspx?..."},
           "severitydata": {"severitytext": "Hurricane/Typhoon > 74 mph (...)"}, ...}}]}

Asked once on 2 December 2026 with the plain name: 200, application/json,
77 kB in 1.8 s, 56 events (cyclones, earthquakes, floods, volcanoes), every
one a Point, and EVERY ONE marked `iscurrent: "false"` (the newest ended on
3 November). So on that day GDACS gave MAATS nothing to show, which is right:
only Orange and Red events that are still running are taken.

Terms (https://www.gdacs.org/About/termofuse.aspx):
the feed marks itself public domain; alerts are
"automatic, produced by algorithms and not reviewed by human experts" and
"should not be used for decision making without prior confirmation of their
validity". That wording is the credit.

Its robots.txt (read on 2 December 2026) says "Request-rate: 1/60" and
"Visit-time: 0400-0645". Those lines are written for crawlers that walk the
whole site; MAATS asks this one address. It keeps well under the rate (one
request every 30 minutes, and "only if changed" whenever GDACS gives an ETag
or a Last-Modified to ask with) but NOT the visiting hours: an alert service
read once a night would be of no use. That is a judgment, written down in
docs/KNOWN-ISSUES.md; `"news_off": ["gdacs"]` switches the source off.
"""

import json
from datetime import datetime, timezone

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import ALERT_DAYS, STORM_DAYS, NewsItem, clean_line

URL = ("https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH"
       "?eventlist=TC;EQ;FL;VO&alertlevel=orange;red")
LEVELS = {"orange": 2, "red": 3}
KINDS = {"TC": "Tropical cyclone", "EQ": "Earthquake", "FL": "Flood", "VO": "Volcano"}
# The symbol on the map ("News symbols"): a volcano alert's title may hold only the volcano's name.
SYMBOLS = {"TC": "storm", "EQ": "earthquake", "FL": "flood", "VO": "volcano"}
MAX_EVENTS = 60
CREDIT = "GDACS. Produced automatically; not for decisions without confirmation."


def _when(value) -> float | None:
    """GDACS writes times as "2026-11-01T00:00:00", in UTC."""
    if not isinstance(value, str):
        return None
    try:
        stamp = datetime.fromisoformat(value[:19]).replace(tzinfo=timezone.utc).timestamp()
    except (ValueError, OverflowError, OSError):
        return None
    # Between 1990 and 2200: anything else is not a date an event carries.
    return stamp if 631152000.0 <= stamp <= 7258118400.0 else None


class Gdacs(NewsSource):
    id, label = "gdacs", "GDACS"
    kind = "alert"
    credit, link = "GDACS", "https://www.gdacs.org/"
    credit_detail = ("Disaster alerts: GDACS (United Nations and European Commission). Produced "
                     "automatically by algorithms and not reviewed by human experts; not to be used "
                     "for decisions without confirmation.")
    hosts = ("www.gdacs.org",)
    link_hosts = ("www.gdacs.org", "gdacs.org")
    period = 30 * 60.0
    url = URL

    def __init__(self):
        super().__init__()
        self._etag: str | None = None
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   accept="application/json")
        if not answer.changed:
            return None
        items = self.read(answer.body, now)
        self._etag, self._modified = answer.etag, answer.modified
        return items

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        try:
            features = json.loads(body).get("features")
        except (ValueError, AttributeError, UnicodeError):
            raise SourceError("the answer is not readable") from None
        if not isinstance(features, list):
            raise SourceError("the answer holds no list of events")
        items = []
        for feature in features[:400]:
            item = self._item(feature, now)
            if item is not None:
                items.append(item)
            if len(items) >= MAX_EVENTS:
                break
        return items

    def _item(self, feature, now: float) -> NewsItem | None:
        if not isinstance(feature, dict):
            return None
        properties, geometry = feature.get("properties"), feature.get("geometry")
        if not isinstance(properties, dict) or not isinstance(geometry, dict):
            return None
        # Only what is still running: the search also lists events long over.
        if str(properties.get("iscurrent")).lower() != "true":
            return None
        severity = LEVELS.get(str(properties.get("alertlevel")).lower())
        kind = properties.get("eventtype")
        point = geometry.get("coordinates")
        if severity is None or kind not in KINDS or geometry.get("type") != "Point":
            return None
        if not isinstance(point, list) or len(point) < 2:
            return None
        name = clean_line(properties.get("name") or properties.get("description") or KINDS[kind], 160)
        country = clean_line(properties.get("country"), 80)
        level = "Red" if severity == 3 else "Orange"
        title = f"{level} alert: {name}" + (f" in {country}" if country and country not in name else "")
        lines = [clean_line(properties.get("htmldescription"), 600)]
        detail = properties.get("severitydata")
        if isinstance(detail, dict) and detail.get("severitytext"):
            lines.append(clean_line(detail["severitytext"], 300))
        started, ends = _when(properties.get("fromdate")), _when(properties.get("todate"))
        if started is not None:
            lines.append("From " + _day(started) + (" to " + _day(ends) if ends is not None else "") + " (UTC).")
        if properties.get("source"):
            lines.append("Reported to GDACS by " + clean_line(str(properties["source"]), 60) + ".")
        lines.append("GDACS alert level: " + level + ".")
        page = properties.get("url")
        page = self.usable(page.get("report")) if isinstance(page, dict) else None
        published = _when(properties.get("datemodified")) or started or now
        last = ends if ends is not None else published
        return NewsItem(
            kind="alert", source_id=self.id, source=self.label,
            key=f"{kind}{properties.get('eventid')}", title=title,
            published=min(published, now), tags=["weather"], severity=severity,
            lat=point[1], lon=point[0], place=country or None, located="source",
            link=page, text="\n".join(line for line in lines if line), credit=CREDIT,
            credit_link=self.link, symbol=SYMBOLS[kind],
            leaves=max(last, published) + (STORM_DAYS if kind == "TC" else ALERT_DAYS) * 86400.0)


def _day(stamp: float) -> str:
    moment = datetime.fromtimestamp(stamp, timezone.utc)
    return f"{moment.day} {moment:%b %Y}"
