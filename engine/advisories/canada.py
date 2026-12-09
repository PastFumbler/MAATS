"""Canada's travel advice and advisories (Global Affairs Canada): each
country's risk level, in four steps from "Exercise normal security
precautions" to "Avoid all travel".

    GET https://data.international.gc.ca/travel-voyage/index-updated.json
    -> JSON (about 190 kB on 9 December 2026):

       {"metadata": {"generated": {"timestamp": 1796760016, "date": "2026-12-08 15:00:16"}},
        "data": {"AF": {"country-iso": "AF", "country-eng": "Afghanistan",
                        "advisory-state": 3,                 (0 to 3: the four levels)
                        "date-published": {"timestamp": 1796155603, "date": "...", "asp": "..."},
                        "has-regional-advisory": 0,
                        "recent-updates-type": "Editorial change",
                        "eng": {"name": "Afghanistan", "url-slug": "afghanistan",
                                "advisory-text": "Avoid all travel",
                                "recent-updates": "Health - editorial change"},
                        "fra": {...}},
                 ...}}

230 entries that day, keyed by two letters (a part of a country such as the
Azores, "PT-20", joins its country's row: engine/advisories/codes.py). The
level is `advisory-state` + 1; its words are the feed's own English words
("... (with regional advisories)" where parts of the country have a level of
their own). The page of each country is https://travel.gc.ca/destinations/
<url-slug>. "date-published" is the date the advice was last updated.

The service: the open data file of the dataset "Country Travel Advice and
Advisories" on open.canada.ca, under the Open Government Licence - Canada
(version 2.0), which asks for the statement "Contains information licensed
under the Open Government Licence - Canada." and a link to the licence. No
key, no sign-up; the host has no robots.txt (404 on 9 December 2026). It
sends ETag and Last-Modified, so it is asked "only if changed", every 6
hours at most.
"""

import json
import re

from ..cameras.base import SourceError
from .base import ENTRIES_MOST, AdvisorySource, entry, merge, seconds
from .codes import canada_key

URL = "https://data.international.gc.ca/travel-voyage/index-updated.json"
HOME = "https://travel.gc.ca/travelling/advisories"
LICENCE_LINK = "https://open.canada.ca/en/open-government-licence-canada"
MAX_BYTES = 2 * 1024 * 1024         # 190 kB on 9 December 2026
PAGE_HOSTS = ("travel.gc.ca",)
LEVELS = ("Exercise normal security precautions", "Exercise a high degree of caution",
          "Avoid non-essential travel", "Avoid all travel")
_SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+){0,12}$")


def read_advice(body: bytes) -> tuple[dict[str, dict], int]:
    """(the columns by country key, how many entries could not be placed). Raises SourceError when
    the answer is not the list of advice."""
    try:
        found = json.loads(body.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError):
        raise SourceError("the answer is not the list of travel advice") from None
    data = found.get("data") if isinstance(found, dict) else None
    if not isinstance(data, dict) or not data:
        raise SourceError("the answer holds no travel advice")
    by_key: dict[str, list[dict]] = {}
    unplaced = 0
    for code, raw in list(data.items())[:ENTRIES_MOST]:
        key = canada_key(code)
        english = raw.get("eng") if isinstance(raw, dict) else None
        state = raw.get("advisory-state") if isinstance(raw, dict) else None
        if key is None or not isinstance(english, dict) or isinstance(state, bool) or state not in (0, 1, 2, 3):
            unplaced += 1
            continue
        published = raw.get("date-published")
        changed = seconds(published.get("timestamp")) if isinstance(published, dict) else None
        slug = english.get("url-slug")
        link = f"https://travel.gc.ca/destinations/{slug}" if isinstance(slug, str) and _SLUG.match(slug) else None
        words = english.get("advisory-text")
        made = entry(name=english.get("name") or raw.get("country-eng"), level=state + 1,
                     words=words if isinstance(words, str) and words.strip() else LEVELS[state],
                     changed=changed, link=link, hosts=PAGE_HOSTS, own=code == key,
                     regional=raw.get("has-regional-advisory") == 1, note=english.get("recent-updates"))
        if made is None:
            unplaced += 1
            continue
        by_key.setdefault(key, []).append(made)
    if not by_key:
        raise SourceError("no travel advice could be read")
    return merge(by_key), unplaced


class GlobalAffairsCanada(AdvisorySource):
    id, gov, name = "ca-travel", "ca", "Canada"
    label = "Canada travel advice and advisories"
    credit, link = "Global Affairs Canada", HOME
    credit_detail = ("Travel advice and advisories: Government of Canada, Global Affairs Canada (travel.gc.ca). "
                     "Contains information licensed under the Open Government Licence - Canada. Government "
                     "travel advice for travellers, not a military alert state.")
    licence = "Open Government Licence - Canada"
    licence_link = LICENCE_LINK
    levels = LEVELS
    hosts = ("data.international.gc.ca",)
    page_hosts = PAGE_HOSTS
    period = 6 * 3600.0
    url = URL

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.url, self.hosts, etag=self.validators["etag"],
                                   modified=self.validators["modified"], max_bytes=MAX_BYTES,
                                   accept="application/json")
        if not answer.changed:
            return                  # as it was: what is held stands
        self.entries, unplaced = read_advice(answer.body)
        self.validators = {"etag": answer.etag, "modified": answer.modified}
        self.remark = (f"{unplaced} {'entry' if unplaced == 1 else 'entries'} could not be matched to a country"
                       if unplaced else "")
