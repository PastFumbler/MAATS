"""FMCSA rules: the official rules and proposed rules of the US Federal Motor
Carrier Safety Administration, read through the Federal Register's own public
service (round s15h, 23 December 2026; docs/ARCHITECTURE.md, "US trucking news").

    GET https://www.federalregister.gov/api/v1/documents.json?per_page=20&order=newest
        &conditions%5Bagencies%5D%5B%5D=federal-motor-carrier-safety-administration
        &conditions%5Btype%5D%5B%5D=RULE&conditions%5Btype%5D%5B%5D=PRORULE
        &conditions%5Bpublication_date%5D%5Bgte%5D=<30 days ago>
        &fields%5B%5D=title&fields%5B%5D=type&fields%5B%5D=action&fields%5B%5D=abstract
        &fields%5B%5D=publication_date&fields%5B%5D=html_url&fields%5B%5D=document_number
    -> JSON {"count": .., "results": [{"title": .., "type": "Rule" | "Proposed Rule", "action": ..,
             "abstract": .., "publication_date": "YYYY-MM-DD", "html_url": "https://www.federalregister.gov/
             documents/...", "document_number": "2026-25469"}, ...]}

Asked on 23 December 2026 with the plain name "MAATS/0.3.48 (desktop tracker)"
and the brackets written %5B and %5D exactly as above: 200,
application/json, no ETag, no Last-Modified, "Cache-Control: no-store"; the
types are written "Rule" and "Proposed Rule" and the document numbers like
"2026-25469". About four FMCSA rules are published in a month. So it is asked
every 6 hours at most, whole each time (a few kB).

Why it may be read: www.federalregister.gov/robots.txt does not forbid /api/;
the site's own words are that "programmatic access to these sites is limited
to access to our extensive developer APIs", and this is that API. No key, no
sign-up. The documents are US government work (17 USC 105), free to use. The
site's developer pages send programs to its "unblock" page, so no written
rate limit could be read (docs/KNOWN-ISSUES.md). Should the API itself ever
send us there, the fetcher refuses the other host: a failure, with the usual
back-off, and never a way round it.

What is believed ("never guess"): a body that is a JSON object with a list
`results`; per document a title, the type "Rule" or "Proposed Rule", a
document number of the form 2026-25469, an https address on
www.federalregister.gov, and a publication day that is not after today (UTC).
Anything else leaves that document out. A title with "Exemption" in it is
left out too: exemption notices name people, and rules should not, but the
guard stays.

The item is an official notice (kind "alert", severity 0: it never pins and
never raises the alert banner), with the action and the abstract as its text
(US government work), cut at a sentence end to at most 400 characters. It is
NOT among the World briefing's sources (briefing/facts.py ALERT_IDS), and it
gets no TL;DR (tldr/allow.py): only the US trucking part of the News tab, the
list, Busiest and the Area button show it. A place its title names (the US
matcher) only helps the Area button and "Show on map"; a rule has no circle.
"""

import json
import re
from datetime import date, datetime, timedelta, timezone

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import NewsItem
from ..places import us_place_of
from ..topics import tags_of

BASE = "https://www.federalregister.gov/api/v1/documents.json"
AGENCY = "federal-motor-carrier-safety-administration"
FIELDS = ("title", "type", "action", "abstract", "publication_date", "html_url", "document_number")
DAYS = 30                           # the rules of the last month are asked for, and kept this long
MAX_BYTES = 512 * 1024
TEXT_MOST = 400                     # characters of the action and abstract shown
TYPES = {"Rule": "Rule", "Proposed Rule": "Proposed rule"}
_NUMBER = re.compile(r"^\d{4}-\d{5}$")
_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_EXEMPTION = re.compile(r"\bexemptions?\b", re.IGNORECASE)
_SENTENCE_END = re.compile(r"[.!?](?=\s|$)")


def query(now: float) -> str:
    """The query, brackets written %5B and %5D (as sent: the fetcher's client keeps them so)."""
    since = (datetime.fromtimestamp(now, timezone.utc).date() - timedelta(days=DAYS)).isoformat()
    parts = ["per_page=20", "order=newest", f"conditions%5Bagencies%5D%5B%5D={AGENCY}",
             "conditions%5Btype%5D%5B%5D=RULE", "conditions%5Btype%5D%5B%5D=PRORULE",
             f"conditions%5Bpublication_date%5D%5Bgte%5D={since}"]
    parts += [f"fields%5B%5D={field}" for field in FIELDS]
    return "&".join(parts)


def short_text(action, abstract) -> str | None:
    """The action and the abstract, cut at a sentence end to at most TEXT_MOST characters (a cut inside the
    first sentence ends at a word, with "...")."""
    pieces = [piece.strip() for piece in (action, abstract) if isinstance(piece, str) and piece.strip()]
    if pieces and pieces[0][-1] not in ".!?":
        pieces[0] += "."
    text = " ".join(" ".join(pieces).split())
    if not text:
        return None
    if len(text) <= TEXT_MOST:
        return text
    ends = [match.end() for match in _SENTENCE_END.finditer(text, 0, TEXT_MOST)]
    if ends and ends[-1] >= 40:
        return text[:ends[-1]]
    cut = text[:TEXT_MOST - 3]
    return cut[:cut.rfind(" ")].rstrip(" ,;:") + "..." if " " in cut else cut + "..."


class FmcsaRules(NewsSource):
    id, label = "fmcsa", "FMCSA rules (Federal Register)"
    kind = "alert"
    credit, link = "Federal Register", "https://www.federalregister.gov/agencies/federal-motor-carrier-safety-administration"
    credit_detail = ("Source: Federal Register, Federal Motor Carrier Safety Administration rules and proposed "
                     "rules. US government work, free to use.")
    hosts = ("www.federalregister.gov",)
    link_hosts = ("www.federalregister.gov",)
    period = 6 * 3600.0
    keeps = "replace"
    base = BASE

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(f"{self.base}?{query(now)}", self.hosts, max_bytes=MAX_BYTES,
                                   accept="application/json")
        if not answer.changed:
            return None
        return self.read(answer.body, now)

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        try:
            data = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise SourceError("the answer is not JSON") from None
        if not isinstance(data, dict) or not isinstance(data.get("results"), list):
            raise SourceError("the answer holds no list of documents")
        today = datetime.fromtimestamp(now, timezone.utc).date()
        items: dict[str, NewsItem] = {}
        for one in data["results"][:50]:
            item = self._item(one, now, today)
            if item is not None:
                items.setdefault(item.id, item)
        return list(items.values())

    def _item(self, one, now: float, today: date) -> NewsItem | None:
        if not isinstance(one, dict):
            return None
        title, kind, number = one.get("title"), one.get("type"), one.get("document_number")
        day, address = one.get("publication_date"), self.usable(one.get("html_url"))
        if not isinstance(title, str) or not title.strip() or kind not in TYPES:
            return None
        if not isinstance(number, str) or not _NUMBER.match(number) or address is None:
            return None
        if _EXEMPTION.search(title):
            return None                 # exemption notices name people
        if not isinstance(day, str) or not _DAY.match(day):
            return None
        try:
            published_day = date.fromisoformat(day)
        except ValueError:
            return None
        if published_day > today or published_day < today - timedelta(days=DAYS):
            return None
        noon = datetime(published_day.year, published_day.month, published_day.day, 12, tzinfo=timezone.utc)
        published = min(noon.timestamp(), now)
        place = us_place_of(title)
        tags = [tag for tag in tags_of(title) if tag != "other"]
        return NewsItem(
            kind="alert", source_id=self.id, source="FMCSA rules (Federal Register)", key=f"fr:{number}",
            title=f"{TYPES[kind]}: {title.strip()}", published=published, tags=tags, severity=0,
            lat=place.lat if place else None, lon=place.lon if place else None,
            place=place.name if place else None, located="headline" if place else None,
            link=address, text=short_text(one.get("action"), one.get("abstract")),
            credit=f"Source: Federal Register, document {number}, published {published_day.day} "
                   f"{published_day:%b %Y}. US government work.",
            credit_link=self.link, leaves=published + DAYS * 86400.0)
