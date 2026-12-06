"""NOAA National Hurricane Center: tropical storms now running in the
Atlantic and the eastern and central Pacific.

    GET https://www.nhc.noaa.gov/CurrentStorms.json
    -> {"activeStorms": [{"id": "al052026", "binNumber": "AT5", "name": "Example",
          "classification": "HU", "intensity": "90", "pressure": "968",
          "latitudeNumeric": 25.4, "longitudeNumeric": -71.2,
          "movementDir": 315, "movementSpeed": 12, "lastUpdate": "2026-09-01T15:00:00.000Z",
          "publicAdvisory": {"advNum": "012", "issuance": "...", "url": "https://www.nhc.noaa.gov/text/..."},
          ...}]}

Asked once on 2 December 2026 with the plain name: 200, application/json,
24 bytes: `{"activeStorms": []}`. The season was over (the Atlantic text feed
index-at.xml, asked once as well, said so in words), so NO STORM WAS SEEN:
the shape of a storm above is the one NOAA documents, and how MAATS reads it
is checked only against made-up storms in the tests. The JSON list is used
instead of the text feeds news.md names because it gives each storm's
position as numbers; the text feeds give it only inside sentences.

`classification`: HU and MH (hurricane, major hurricane) are severe; TS and
STS (tropical and subtropical storm) a warning; TD, STD, PTC and anything
else a notice. The text shown is put together by MAATS from NOAA's own
figures and says so; nothing is presented as an official NOAA product.
Storms elsewhere in the world reach MAATS through GDACS.

Terms (https://www.weather.gov/disclaimer, quoted in news.md): public domain
so long as it is not claimed as one's own, not used to imply endorsement by
NOAA/NWS, and not modified and then presented as official.
"""

import json
import math

from ...cameras.base import SourceError
from ..base import NewsSource
from ..feeds import parse_time
from ..model import STORM_DAYS, NewsItem, clean_line

URL = "https://www.nhc.noaa.gov/CurrentStorms.json"
CLASSES = {
    "HU": ("Hurricane", 3), "MH": ("Major hurricane", 3),
    "TS": ("Tropical storm", 2), "STS": ("Subtropical storm", 2),
    "TD": ("Tropical depression", 1), "STD": ("Subtropical depression", 1),
    "PTC": ("Potential tropical cyclone", 1), "PC": ("Post-tropical cyclone", 1),
}
CREDIT = ("Figures from the NOAA/NWS National Hurricane Center, put into words by Planeteer - MAATS. "
          "Not an official NOAA product.")


def _number(value) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        try:
            value = float(value)
        except ValueError:
            return None
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


class Nhc(NewsSource):
    id, label = "nhc", "NOAA hurricane centre"
    kind = "alert"
    credit, link = "NOAA/NWS", "https://www.nhc.noaa.gov/"
    credit_detail = "Tropical storms: NOAA/NWS National Hurricane Center (public domain)."
    hosts = ("www.nhc.noaa.gov",)
    link_hosts = ("www.nhc.noaa.gov",)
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
            storms = json.loads(body).get("activeStorms")
        except (ValueError, AttributeError, UnicodeError):
            raise SourceError("the answer is not readable") from None
        if not isinstance(storms, list):
            raise SourceError("the answer holds no list of storms")
        items = []
        for storm in storms[:40]:
            item = self._item(storm, now)
            if item is not None:
                items.append(item)
        return items

    def _item(self, storm, now: float) -> NewsItem | None:
        if not isinstance(storm, dict) or not isinstance(storm.get("id"), str):
            return None
        lat, lon = _number(storm.get("latitudeNumeric")), _number(storm.get("longitudeNumeric"))
        if lat is None or lon is None:
            return None
        words, severity = CLASSES.get(str(storm.get("classification")).upper(), ("Tropical system", 1))
        name = clean_line(storm.get("name"), 40) or "unnamed"
        title = f"{words} {name}"
        lines = [f"{words} {name}, at {abs(lat):.1f} {'N' if lat >= 0 else 'S'}, "
                 f"{abs(lon):.1f} {'E' if lon >= 0 else 'W'}."]
        wind, pressure = _number(storm.get("intensity")), _number(storm.get("pressure"))
        if wind is not None:
            lines.append(f"Highest sustained wind: {round(wind)} knots.")
        if pressure is not None:
            lines.append(f"Lowest pressure: {round(pressure)} mb.")
        heading, speed = _number(storm.get("movementDir")), _number(storm.get("movementSpeed"))
        if heading is not None and speed is not None:
            lines.append(f"Moving towards {round(heading) % 360} degrees at {round(speed)} knots.")
        published = parse_time(storm.get("lastUpdate")) or now
        advisory = storm.get("publicAdvisory")
        page = self.usable(advisory.get("url")) if isinstance(advisory, dict) else None
        if isinstance(advisory, dict) and advisory.get("advNum"):
            lines.append("Public advisory number " + clean_line(str(advisory["advNum"]), 10) + ".")
        return NewsItem(
            kind="alert", source_id=self.id, source="NOAA/NWS", key=storm["id"].lower(),
            title=title, published=min(published, now), tags=["weather"], severity=severity,
            lat=lat, lon=lon, place=None, located="source", link=page or self.link,
            text="\n".join(lines), credit=CREDIT, credit_link=self.link,
            leaves=now + STORM_DAYS * 86400.0, symbol="storm")
