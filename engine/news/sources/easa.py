"""EASA: the Conflict Zone Information Bulletins of the European Union
Aviation Safety Agency, its advice to airlines on airspace to avoid.

    GET https://www.easa.europa.eu/en/domains/air-operations/czibs/export-json
    -> {"conflict_zones": [{"Nid": "20599", "name": "Airspace of Syria", "status": "Active",
          "country": "Syria", "coordinates": "33.5130695, 36.3095814",
          "issued_date": "2017-03-31T00:00:00+0300", "valid_until_date": "30/04/2027",
          "field_easa_valid_until_descr": "<p>30/04/2027, unless reviewed earlier.</p>",
          "updated": "<time datetime=\"2026-11-16T09:43:12+02:00\">...</time>"}, ...]}

Asked once on 4 December 2026 with the plain name: 200, application/json,
2 kB compressed, an object holding the list under "conflict_zones" (a bare
list is read too), 34 bulletins of which 16 "Active" and the rest
"Withdrawn"; 7 of the 16 active ones give a point (a capital or a city), the
others only a country or a region. `name` is a name, not a number ("Airspace
of Syria"; the same name may come back under another `Nid` after a
withdrawal), so the key is `Nid`, EASA's own number for the bulletin, which
stays through its revisions. `valid_until_date` is day/month/year and may be
empty; `updated` is markup around a <time datetime="..."> element. ETag and
Last-Modified: asked every 12 hours, "only if changed".

The Travel advice panel counts the same active bulletins per country ("For
ships and planes", engine/advisories/notices.py): `zones` keeps each one's
number, name, country field and valid-until day from the last readable
answer, whoever asked (the News layer, or Travel advice while News does not
run this source: one request, one pacing, one set of validators).

Its robots file (4 December 2026) says "Disallow: /*?": the address above has
no query string, and none is ever added. EASA also offers a CSV with each
bulletin's full description and recommendations (".../czibs/export"); it is
NOT read this round: the JSON gives the facts, the button opens EASA's page.

Terms (https://www.easa.europa.eu/en/copyright-disclaimer, read 4 December
2026): "Reproduction is authorised, provided the source is acknowledged, save
where otherwise stated." The credit acknowledges it, and says what a bulletin
is: advice to airlines, not for flight planning.

A bulletin is `security` and `air`, never `closure` (it is advice, not a
closure), severity 1: a circle where EASA gives a point, never a banner. A
country alone is never a place in Planeteer - MAATS: a bulletin without a
point is in the list only. It stays while EASA lists it as active and its
valid-until day is not over.
"""

import json
import re
from datetime import datetime, timedelta, timezone

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import NewsItem, clean_line

URL = "https://www.easa.europa.eu/en/domains/air-operations/czibs/export-json"
PAGE = "https://www.easa.europa.eu/en/domains/air-operations/czibs"
MAX_BYTES = 1024 * 1024
LOOKED_AT = 100                     # bulletins read from one answer, at most
OLDEST = 631152000.0                # 1 January 1990
CREDIT = ("Source: European Union Aviation Safety Agency (EASA), Conflict Zone Information Bulletin. "
          "Advice to airlines; not for flight planning.")
_DATETIME = re.compile(r"""datetime\s*=\s*["']([^"'<>]{10,40})["']""")
_DAY = re.compile(r"^\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*$")
_ISO_DAY = re.compile(r"^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$")
_POINT = re.compile(r"^\s*(-?\d{1,3}(?:\.\d{1,15})?)\s*,\s*(-?\d{1,3}(?:\.\d{1,15})?)\s*$")
_LEADING = re.compile(r"^airspace\s+of\s+", re.IGNORECASE)
_NID = re.compile(r"^\d{1,12}$")


def _moment(value) -> datetime | None:
    if not isinstance(value, str):
        return None
    found = _DATETIME.search(value[:2000])
    text = (found.group(1) if found else value).strip()
    if not 10 <= len(text) <= 40:
        return None
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        return None
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment


def moment_of(value) -> float | None:
    """An EASA time ("2017-03-31T00:00:00+0300", or inside <time datetime="...">)
    as Unix seconds; None if it cannot be read."""
    moment = _moment(value)
    if moment is None:
        return None
    try:
        stamp = moment.timestamp()
    except (OverflowError, OSError, ValueError):
        return None
    return stamp if stamp >= OLDEST else None


def written_day(value) -> str | None:
    """The day of an EASA time as EASA writes it ("2017-03-31T00:00:00+0300" is
    31 Mar 2017, although that is still the 30th in UTC); None if unreadable."""
    moment = _moment(value)
    if moment is None or moment_of(value) is None:
        return None
    return f"{moment.day} {moment:%b %Y}"


def day_end(value) -> float | None:
    """The end (24:00 UTC) of a day written day/month/year (as EASA does) or
    year-month-day; None if there is none or it is no real day."""
    if not isinstance(value, str):
        return None
    found = _DAY.match(value)
    if found:
        day, month, year = (int(part) for part in found.groups())
    else:
        found = _ISO_DAY.match(value)
        if not found:
            return None
        year, month, day = (int(part) for part in found.groups())
    try:
        end = datetime(year, month, day, tzinfo=timezone.utc) + timedelta(days=1)
    except (ValueError, OverflowError):
        return None
    return end.timestamp()


def point_of(value) -> tuple[float, float] | None:
    """"lat, lon" as numbers in range, or None (empty, malformed, out of range, 0, 0)."""
    found = _POINT.match(value) if isinstance(value, str) else None
    if not found:
        return None
    lat, lon = float(found.group(1)), float(found.group(2))
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0) or (lat == 0.0 and lon == 0.0):
        return None
    return lat, lon


def _day_words(stamp: float) -> str:
    moment = datetime.fromtimestamp(stamp, timezone.utc)
    return f"{moment.day} {moment:%b %Y}"


class Easa(NewsSource):
    id, label = "easa", "EASA conflict-zone bulletins"
    kind = "alert"
    keeps = "replace"
    credit, link = "EASA", PAGE
    credit_detail = CREDIT
    hosts = ("www.easa.europa.eu",)
    link_hosts = ("www.easa.europa.eu",)
    period = 12 * 3600.0
    url = URL

    def __init__(self):
        super().__init__()
        self._etag: str | None = None
        self._modified: str | None = None
        # key -> when a bulletin with no usable time (none, or only times
        # ahead of now) was first seen: it keeps that time, not "now" afresh.
        self._first_seen: dict[str, float] = {}
        self._seen_now: dict[str, float] = {}
        # The active bulletins of the last readable answer, for Travel advice: [{"key", "name", "country",
        # "until"}] (`until` the end of its valid-until day, or None).
        self.zones: list[dict] = []
        self._zones_now: list[dict] = []

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   max_bytes=MAX_BYTES, accept="application/json")
        if not answer.changed:
            return None
        items = self.read(answer.body, now)
        self._etag, self._modified = answer.etag, answer.modified
        return items

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        """The bulletins EASA lists as active whose valid-until day is not over."""
        try:
            data = json.loads(body)
        except (ValueError, UnicodeError, RecursionError):
            raise SourceError("the answer is not readable") from None
        bulletins = data.get("conflict_zones") if isinstance(data, dict) else data
        if not isinstance(bulletins, list):
            raise SourceError("the answer holds no list of bulletins")
        items: dict[str, NewsItem] = {}
        self._seen_now = {}
        self._zones_now = []
        for bulletin in bulletins[:LOOKED_AT]:
            item = self._item(bulletin, now)
            if item is not None:
                items.setdefault(item.id, item)
        self._first_seen = self._seen_now
        zones: dict[str, dict] = {}
        for zone in self._zones_now:
            zones.setdefault(zone["key"], zone)
        self.zones = list(zones.values())
        return list(items.values())

    def active(self, now: float) -> list[dict]:
        """The bulletins of the last answer whose valid-until day is not over (for Travel advice)."""
        return [zone for zone in self.zones if zone["until"] is None or zone["until"] > now]

    def _item(self, bulletin, now: float) -> NewsItem | None:
        """One active bulletin, or None (it costs only itself)."""
        if not isinstance(bulletin, dict) or str(bulletin.get("status") or "").strip().lower() != "active":
            return None
        name = clean_line(bulletin.get("name"), 160)
        if not name:
            return None
        until = day_end(bulletin.get("valid_until_date"))
        if until is not None and until <= now:
            return None                              # its valid-until day is over
        nid = str(bulletin.get("Nid") or "").strip()
        key = f"nid-{nid}" if _NID.match(nid) else f"name-{name.casefold()}"
        issued = moment_of(bulletin.get("issued_date"))
        updated = moment_of(bulletin.get("updated"))
        # The update time, else the issue time; a time ahead of now is not used.
        times = [stamp for stamp in (updated, issued) if stamp is not None and stamp <= now]
        if times:
            published = times[0]
        else:
            published = min(self._first_seen.get(key, now), now)
            self._seen_now[key] = published
        area = _LEADING.sub("", name) or name
        country = clean_line(bulletin.get("country"), 160)
        self._zones_now.append({"key": key, "name": name, "country": country, "until": until})
        point = point_of(bulletin.get("coordinates"))
        lines = []
        issued_day = written_day(bulletin.get("issued_date"))
        dates = f"Issued {issued_day}" if issued_day else ""
        if until is not None:
            dates += (", valid" if dates else "Valid") + f" until {_day_words(until - 86400.0)}, unless reviewed earlier"
        if dates:
            lines.append(dates + ".")
        if country and country.casefold() not in area.casefold():
            lines.append(f"Countries named: {country}.")
        lines.append("Read the full bulletin on EASA's site.")
        return NewsItem(
            kind="alert", source_id=self.id, source=self.label, key=key,
            title=f"Airspace advice for airlines: {area} (EASA)", published=published,
            tags=["security", "air"], severity=1,
            lat=point[0] if point else None, lon=point[1] if point else None,
            place=(country or None) if point else None, located="source" if point else None,
            link=self.usable(PAGE), text="\n".join(lines), credit=CREDIT, credit_link=self.link,
            leaves=until)
