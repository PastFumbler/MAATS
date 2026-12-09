"""The US State Department's travel advisories: every country's level, from
1 (Exercise Normal Precautions) to 4 (Do Not Travel).

    GET https://cadataapi.state.gov/api/TravelAdvisories
    -> JSON (about 490 kB on 9 December 2026): a list, one object per advisory,
       218 that day:

       {"Title": "Haiti - Level 4: Do Not Travel",
        "Link": "https://travel.state.gov/content/tsg_aem/us/en/home/international-travel/
                 travel-advisories/destination.hti.html",
        "Category": ["HA"],                          (the FIPS 10-4 code, mostly)
        "Summary": "<p>...</p>",                     (the advisory's text in HTML, unused here)
        "id": "<the Link again>",
        "Published": "2026-11-30T19:00:00-05:00",
        "Updated": "2026-11-30T19:00:00-05:00"}

A few pages have another shape (".../traveladvisories/traveladvisories/
tonga-travel-advisory.html"); an http address on travel.state.gov is taken
as its https one. The level and its words are read from the title; the
country from the three letters of the page's address, else from the
`Category` where no other advisory carries the same code, else from the
name (engine/advisories/codes.py). Dates outside 1990 to 2100 are none. "Updated" is the
date the page gives as the advisory's last change. A few titles name the
whole country ("Mexico Travel Advisory - Level 2: ..."): the words "Travel
Advisory" are left out of the name. Two advisories for one place (Tonga has
an older and a newer page) are one: the newer.

The service: the State Department's Consular Affairs open data API, listed on
its own front page (https://cadataapi.state.gov/), no key, no sign-up; it has
no robots.txt (404 on 9 December 2026) and sends no ETag or Last-Modified, so
the whole list is read each time, every 6 hours at most. The advisories are
works of the US Government: public domain in the United States (17 U.S.C.
105). Credited all the same, and linked to the Department's own pages.
"""

import json
import re
from collections import Counter

from ..cameras.base import SourceError
from ..destination import country_name
from ..placedb import normalise
from .base import ENTRIES_MOST, AdvisorySource, entry, iso_seconds, merge, seconds
from .codes import us_key, us_page

URL = "https://cadataapi.state.gov/api/TravelAdvisories"
HOME = "https://travel.state.gov/"
MAX_BYTES = 3 * 1024 * 1024         # 490 kB on 9 December 2026
PAGE_HOSTS = ("travel.state.gov",)
LEVELS = ("Exercise Normal Precautions", "Exercise Increased Caution", "Reconsider Travel", "Do Not Travel")
_TITLE = re.compile(r"^\s*(.{1,120}?)\s+-\s+Level\s+([1-4])\s*:\s*(.{1,80}?)\s*$")
_TRAVEL_ADVISORY = re.compile(r"\s+Travel\s+Advisory\s*$", re.IGNORECASE)


def read_advisories(body: bytes) -> tuple[dict[str, dict], int]:
    """(the columns by country key, how many advisories could not be placed). Raises SourceError
    when the answer is not the list of advisories."""
    try:
        found = json.loads(body.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError):
        raise SourceError("the answer is not the list of advisories") from None
    if not isinstance(found, list) or not found:
        raise SourceError("the answer holds no advisory")
    newest: dict[str, tuple[float, dict, str]] = {}     # by page or name: one advisory per place
    unplaced = 0
    advisories = found[:ENTRIES_MOST]
    # A `Category` code is trusted only where one advisory alone carries it (Gaza and the West Bank are
    # filed under Israel's).
    codes = Counter(_fips(raw) for raw in advisories if isinstance(raw, dict))
    for raw in advisories:
        if not isinstance(raw, dict):
            unplaced += 1
            continue
        title = _TITLE.match(raw.get("Title") or "") if isinstance(raw.get("Title"), str) else None
        if title is None:
            unplaced += 1
            continue
        name = _TRAVEL_ADVISORY.sub("", title.group(1)).strip()
        fips = _fips(raw)
        page = us_page(raw.get("Link"))
        key = us_key(page, fips, name, fips is not None and codes[fips] == 1)
        if key is None:
            unplaced += 1
            continue
        level = int(title.group(2))
        changed = seconds(iso_seconds(raw.get("Updated"))) or seconds(iso_seconds(raw.get("Published")))
        made = entry(name=name, level=level, words=f"Level {level}: {title.group(3)}", changed=changed,
                     link=page, hosts=PAGE_HOSTS, own=_own(page, key, name), part=name.lower())
        if made is None:
            unplaced += 1
            continue
        same = f"{key}:{made['name'].lower()}"
        if same not in newest or (changed or 0) > newest[same][0]:
            newest[same] = (changed or 0, made, key)
    if not newest:
        raise SourceError("no advisory could be read")
    by_key: dict[str, list[dict]] = {}
    for _changed, made, key in newest.values():
        by_key.setdefault(key, []).append(made)
    return merge(by_key), unplaced


def _fips(raw: dict) -> str | None:
    category = raw.get("Category")
    first = category[0] if isinstance(category, list) and category else category
    return first if isinstance(first, str) and 1 <= len(first) <= 4 else None


def _own(page, key: str, name: str) -> bool:
    """The advisory is about the whole country of its key (not Gaza, nor the West Bank, nor Saba)."""
    found = re.search(r"/destination\.([a-z]{3})\.html$", page, re.IGNORECASE) if isinstance(page, str) else None
    if found is not None:
        return found.group(1).upper() not in ("XGZ", "XWB", "XQX")
    own = country_name(key)
    return own is None or normalise(own) == normalise(name)


class StateDepartment(AdvisorySource):
    id, gov, name = "us-state", "us", "US"
    label = "US State Department travel advisories"
    credit, link = "US State Department", HOME
    credit_detail = ("Travel advisories: U.S. Department of State, Bureau of Consular Affairs "
                     "(travel.state.gov), read from its open data service. Public domain. Government travel "
                     "advice for travellers, not a military alert state.")
    licence = "Public domain (US Government work)"
    levels = LEVELS
    hosts = ("cadataapi.state.gov",)
    page_hosts = PAGE_HOSTS
    period = 6 * 3600.0
    url = URL

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.url, self.hosts, max_bytes=MAX_BYTES, accept="application/json")
        if not answer.changed:
            return
        self.entries, unplaced = read_advisories(answer.body)
        self.remark = (f"{unplaced} {'advisory' if unplaced == 1 else 'advisories'} could not be matched to a country"
                       if unplaced else "")
