"""UKMTO: the security reports of UK Maritime Trade Operations (Royal Navy).

    GET https://sccd.royalnavy.mod.uk/api/ukmto/all
    -> JSON, a list of every incident UKMTO has issued as a warning or an
       advisory in about the last two months, oldest first:
       [{"incidentNumber": 150, "utcDateOfIncident": "2026-10-04T07:45:00Z",
         "utcDateCreated": "2026-10-04T06:00:00Z", "incidentTypeName": "Attack",
         "pinColour": "Yellow", "locationLatitude": 26.63, "locationLongitude": 56.46,
         "place": "Strait of Hormuz", "region": "IO", "vesselName": "...",
         "vesselType": "Tanker ", "otherDetails": "UKMTO WARNING 150-26 - ATTACK\r\n...",
         "hideFromTicker": false, ...}, ...]

This address is the one the www.ukmto.org page's own script reads. It is NOT
a documented service and may move or close without notice; then this source
shows the error and everything else carries on. It is asked with the plain
name and nothing else. Should it ever refuse a plain request (ask for the
page's own headers, a cookie or a token), the page is NOT imitated.

Asked once on 4 December 2026 with the plain name: 200, application/json,
86 kB, a list of 79 incidents from 4 October to 2 December 2026 (Attack 62,
Suspicious Activity 8, Advisory 6, Hijack 2, Attempted Boarding 1; pinColour
Red 20, Yellow 59). Every time was written as "2026-10-04T07:45:00Z"; times
without the "Z", with fractions of a second or with "+00:00" are read the
same way, as UTC. Positions were numbers (text holding a number is accepted
too). `region` was "IO" for every one, a code, so a place is taken from
`place` and only from a `region` that is more than a code. `hideFromTicker`
was false for all 79: an incident marked true is left out, as UKMTO keeps it
off its own ticker. It sends Last-Modified and "Cache-Control: public,
max-age=60" (no ETag): asked every 30 minutes with If-Modified-Since. No
robots file on either host (404).

BUT in the live check of the same day the engine's own client (aiohttp, with
the same name and the same headers) was answered 403 with Cloudflare's
"Attention Required!" page, while curl was answered 200 just before and
after: the service's front door blocks the engine by the kind of program,
not by anything it sends. As decided, nothing here imitates another program
and no way round the block is tried: the source shows "the service answered
HTTP 403" and backs off (docs/KNOWN-ISSUES.md, "More news sources"). The
reader below was checked against the real answer as curl fetched it.

Terms (https://www.ukmto.org/terms-and-conditions, read 4 December 2026):
"www.ukmto.org is published under the Open Government Licence, and you can
reproduce information from the site as long as you obey the terms of that
licence", and "we make much of our information available through feeds to
third parties for use on websites or other applications". One line says
"www.ukmto.org is maintained for your personal use"; that is read as being
about the website, not a limit on the information, which the licence line
governs (a reading, accepted by the owner and written in KNOWN-ISSUES). It
forbids suggesting that a site is associated with or endorsed by UKMTO: the
credit says it is not. The Open Government Licence asks for its own words
and, where possible, a link to it: both are in the credit.
"""

import json
import re
from datetime import datetime, timezone

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import ALERT_DAYS, TEXT_MAX, NewsItem, clean_line, clean_text

URL = "https://sccd.royalnavy.mod.uk/api/ukmto/all"
PAGE = "https://www.ukmto.org/recent-incidents"
MAX_BYTES = 1024 * 1024
LOOKED_AT = 400                     # entries read from each end of one answer, at most
MAX_ITEMS = 30
FUTURE_SECONDS = 3600.0             # a time later than this ahead of now is a wrong time
OLDEST = 631152000.0                # 1 January 1990
CREDIT = "UKMTO. Contains public sector information licensed under the Open Government Licence v3.0."
# What happened, by UKMTO's own type ("News symbols"): a boarding or an approach is piracy's.
PIRACY_TYPES = ("hijack", "attempted boarding", "suspicious activity", "suspicious approach", "boarding",
                "piracy")
SEVERITY = {"red": 2, "yellow": 1}
_NUMBER_TEXT = re.compile(r"^\s*-?\d{1,3}(\.\d{1,15})?\s*$")


def when_of(value) -> float | None:
    """A UKMTO time as Unix seconds (UTC), whatever its form; None if it cannot be read."""
    if not isinstance(value, str) or not 10 <= len(value.strip()) <= 40:
        return None
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    try:
        return moment.timestamp()
    except (OverflowError, OSError, ValueError):
        return None


def _degrees(value, limit: float) -> float | None:
    if isinstance(value, str) and _NUMBER_TEXT.match(value):
        value = float(value)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or not -limit <= value <= limit:
        return None
    return float(value)


def position_of(entry: dict) -> tuple[float, float] | None:
    """UKMTO's own position, or None: out of range, both zero, missing or not a number."""
    lat = _degrees(entry.get("locationLatitude"), 90.0)
    lon = _degrees(entry.get("locationLongitude"), 180.0)
    if lat is None or lon is None or (lat == 0.0 and lon == 0.0):
        return None
    return lat, lon


class Ukmto(NewsSource):
    id, label = "ukmto", "UKMTO security reports"
    kind = "alert"
    # Starts off (4 Dec 2026, the lead's call on the owner's standing "go with your
    # recommendations"): its host turns this app's requests away (HTTP 403), so on by
    # default it would only show an error light. Nothing tries to get round the block.
    opt_in = True
    keeps = "replace"
    credit, link = "UKMTO", "https://www.ukmto.org/"
    credit_detail = ("Shipping security reports: UK Maritime Trade Operations (UKMTO). Contains public "
                     "sector information licensed under the Open Government Licence v3.0 "
                     "(www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). "
                     "Planeteer - MAATS is not associated with or endorsed by UKMTO.")
    hosts = ("sccd.royalnavy.mod.uk",)
    link_hosts = ("www.ukmto.org",)
    period = 30 * 60.0
    url = URL

    def __init__(self):
        super().__init__()
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, modified=self._modified, max_bytes=MAX_BYTES,
                                   accept="application/json")
        if not answer.changed:
            return None
        items = self.read(answer.body, now)
        # Only once the answer was readable: a broken one is asked for whole again.
        self._modified = answer.modified
        return items

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        """The reports of the last 7 days, newest first, at most 30, each once."""
        try:
            entries = json.loads(body)
        except (ValueError, UnicodeError, RecursionError):
            raise SourceError("the answer is not readable") from None
        if not isinstance(entries, list):
            raise SourceError("the answer holds no list of incidents")
        # The list runs oldest first, so a long one has its newest reports at
        # the end: both ends are read (either order works), never the middle.
        if len(entries) > 2 * LOOKED_AT:
            entries = entries[:LOOKED_AT] + entries[-LOOKED_AT:]
        found = []
        for entry in entries:
            item = self._item(entry, now)
            if item is not None:
                found.append(item)
        found.sort(key=lambda item: (-item.published, item.id))
        items: dict[str, NewsItem] = {}
        for item in found:
            items.setdefault(item.id, item)          # the same incident twice is one item
            if len(items) >= MAX_ITEMS:
                break
        return list(items.values())

    def _item(self, entry, now: float) -> NewsItem | None:
        """One incident, or None when it cannot be used (it costs only itself)."""
        if not isinstance(entry, dict):
            return None
        hidden = entry.get("hideFromTicker")
        if hidden is True or (isinstance(hidden, str) and hidden.strip().lower() in ("true", "1", "yes")):
            return None                              # true, or "true" written as text
        happened = when_of(entry.get("utcDateOfIncident"))
        if happened is None:
            happened = when_of(entry.get("utcDateCreated"))
        if happened is None or happened < OLDEST or happened > now + FUTURE_SECONDS:
            return None
        if happened < now - ALERT_DAYS * 86400.0:
            return None
        kind = clean_line(entry.get("incidentTypeName"), 40)
        details = clean_text(entry.get("otherDetails"), TEXT_MAX - 200)
        if not kind and not details:
            return None
        position = position_of(entry)
        place = clean_line(entry.get("place"), 80)
        region = clean_line(entry.get("region"), 80)
        if not place and len(region) > 3:
            place = region
        number = entry.get("incidentNumber")
        year = datetime.fromtimestamp(happened, timezone.utc).year
        if isinstance(number, int) and not isinstance(number, bool) and 0 <= number < 10**9:
            key = f"{number}-{year}"                 # UKMTO's numbers start again each year
        elif isinstance(number, str) and number.strip().isdigit() and len(number.strip()) <= 9:
            key = f"{int(number)}-{year}"
        else:
            spot = f"{position[0]:.2f},{position[1]:.2f}" if position else "-"
            key = f"at-{int(happened)}-{spot}"
        what = kind.lower() if kind else "report"
        title = f"UKMTO {what}: {place}" if place else f"UKMTO {what}"
        vessel = clean_line(entry.get("vesselType"), 60)
        said = ", ".join(part for part in (kind, vessel) if part)
        text = "\n\n".join(part for part in (details, f"Reported to UKMTO as: {said}." if said else "") if part)
        colour = str(entry.get("pinColour") or "").strip().lower()
        return NewsItem(
            kind="alert", source_id=self.id, source=self.label, key=key, title=title,
            published=min(happened, now), tags=["security"], severity=SEVERITY.get(colour, 1),
            lat=position[0] if position else None, lon=position[1] if position else None,
            place=place or None, located="source" if position else None,
            link=self.usable(PAGE), text=text, credit=CREDIT, credit_link=self.link,
            symbol="piracy" if what in PIRACY_TYPES else "security",
            leaves=happened + ALERT_DAYS * 86400.0)
