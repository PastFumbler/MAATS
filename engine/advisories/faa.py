"""The FAA's "Prohibitions, Restrictions and Notices": the countries and
regions where the US Federal Aviation Administration forbids or warns US
operators' flights, by a Special Federal Aviation Regulation (SFAR) or an
international security NOTAM (KICZ). For the Travel advice panel's group
"For ships and planes" (docs/ARCHITECTURE.md, "Travel advice", "For ships
and planes"). It is NOT the FAA's airport status (engine/news/sources/faa.py,
another service on another host).

    GET https://www.faa.gov/air_traffic/publications/us_restrictions
    -> HTML (Drupal), 140 kB on 9 December 2026 (22 kB compressed), with an
       ETag and Last-Modified. Inside <main>, after the index lists, one h2
       per country or region and a list of what the FAA publishes for it:

       <h2 id="restrictIR">Iran&nbsp;<a class="ck-anchor" id="Iran"></a></h2>
       <ul><li><a href="...">Special Federal Aviation Regulation ( SFAR ) 117 -
                 Prohibition Against Certain Flights in the Tehran Flight
                 Information Region ( FIR ) ( OIIX )</a></li>
           <li><a href="...">KICZ NOTAM A0011/24-Security - Tehran Pointer</a></li></ul>
       <h2 class="more"><a class="ck-anchor" id="central-america"></a>Central America</h2>
       <ul><li>KICZ NOTAM A0054/26 - United States of America Advisory for
               Potentially Hazardous Situation in the Overwater Areas ...</li></ul>
       ...
       Last updated: Tuesday, October 13, 2026

Read once on 9 December 2026 (13:06 UTC) with the plain name
"MAATS/0.3.19 (desktop tracker)": 200, text/html, the shape above, 28
sections: the United States (domestic routing requirements), Afghanistan,
the Bahamas, Belarus, Canada, Central America, Colombia, Cuba, Ecuador,
Haiti, Iran, Iraq, North Korea ("Korea, North"), Libya, Mali, Mexico,
the Pacific Ocean, Panama, the Persian Gulf and Gulf of Oman, the Russian
Federation, Saudi Arabia, Somalia, Syria, Ukraine and Yemen. Eight carried an
SFAR (Afghanistan 119, Iran 117, Iraq 77, North Korea 79, Libya 112, Somalia
107, Syria 114, Yemen 115); Belarus, Haiti, Russia and Ukraine a prohibition
by KICZ NOTAM; the others advisory NOTAMs only (Saudi Arabia's in a
paragraph, not a list item: both are read), or none (the Bahamas, Canada,
Cuba and the United States: communication procedures, a rule for flights to
Canada, a Department of Transportation notice; not counted here). The
`id="restrictXX"` of a heading is NOT an ISO code (Iraq is "IZ", Libya
"LB": the old FIPS letters), so a section is placed by its name only
(engine/advisories/codes.py, `name_key`: engine/destination.py's spellings
and a few official long names; "Korea, North" read as "North Korea",
"Congo, Democratic Republic of the" as the Democratic Republic of the
Congo).
A section that is no country (Central America, the Pacific Ocean, the
Persian Gulf and Gulf of Oman) is listed apart, as an area, never given to
the countries around it.

What is counted, per country: each SFAR ("SFAR 117"); each KICZ NOTAM whose
words say "Prohibition" (a ban by NOTAM, such as Haiti's); each other KICZ
NOTAM except a "Pointer" (that only points at the SFAR beside it) as a
notice. Nothing is scored or ranked: the panel says what the FAA lists.

robots.txt (https://www.faa.gov/robots.txt, read first, 9 December 2026,
Last-Modified 2 December 2026): one group, "User-agent: *", disallowing
/fast-41-cpp-tasks/, /core/, /profiles/, /admin/, /search/, /user/register,
/user/password, /user/login, /user/logout, /node/add/, /comment/reply/,
/filter/tips, /media/oembed, /*/media/oembed, /web.config, the same under
/index.php/, and a few README files; it names no other agent
(nothing for Claude or Anthropic) and does not disallow
/air_traffic/publications/. Terms: the page is a work of the US Government,
public domain in the United States (17 U.S.C. 105). The FAA's "Web Policies
and Notices" (https://www.faa.gov/web_policies) link a "Disclaimer
Statement" (https://www.faa.gov/web_policies/disclaimer, read the same day):
the standard US Government system-use banner ("You are accessing a U.S.
Government information system ... provided for U.S. Government-authorized
use only"); reading a public page published "as a public service" (the
page's own words) is that use. Credited all the same, and linked to the
FAA's own page. Asked at most once every 24 hours, with If-None-Match and
If-Modified-Since, only while the Travel advice layer is on, through the
news's one polite queue. The page's ETag and Last-Modified are when the
site last built the page (they changed twice within one hour on 9 December
2026), so "only if changed" will seldom save a download: once a day, 22 kB.

Requests while the page was checked (9 December 2026, all with the app's
name): robots.txt, this page, and the two terms pages above. On the same day
the FAA's site (Akamai) refused robots.txt to a plain made-up program name
with 403 while it answered the app's name: should it ever refuse the app,
the list shows the error and backs off (15 minutes, doubling up to 24 hours);
nothing tries to get round it.
"""

import html
import re
from datetime import datetime, timezone

from ..cameras.base import SourceError
from ..hazards.base import link_ok
from .base import NAME_MOST, AdvisorySource, text
from .codes import name_key

URL = "https://www.faa.gov/air_traffic/publications/us_restrictions"
MAX_BYTES = 2 * 1024 * 1024         # 140 kB on 9 December 2026
HOSTS = ("www.faa.gov",)
SECTIONS_MOST = 80                  # sections of one page read, at most (28 that day)
RULES_MOST = 6                      # rules named for one country, at most
NOTICES_MOST = 20
CREDIT = ("Prohibitions, Restrictions and Notices for US operators: Federal Aviation Administration (faa.gov). "
          "Public domain (US Government work). Not for flight planning.")

_MAIN = re.compile(r"<main\b.*?</main>", re.IGNORECASE | re.DOTALL)
_H2 = re.compile(r"<h2\b([^>]*)>(.*?)</h2>", re.IGNORECASE | re.DOTALL)
# A section's items: list items, and paragraphs (Saudi Arabia's one NOTAM was a <p> on 9 December 2026).
_ITEM = re.compile(r"<(li|p)\b[^>]*>(.*?)</\1>", re.IGNORECASE | re.DOTALL)
_ID = re.compile(r"""\bid\s*=\s*["']([A-Za-z0-9_-]{1,40})["']""")
_TAG = re.compile(r"<[^>]*>")
_SFAR = re.compile(r"\bSFAR\s*\)?\s*(\d{1,4})\b", re.IGNORECASE)
_KICZ = re.compile(r"\bKICZ\s+NOTAMs?\s+(A\d{4}/\d{2})\b", re.IGNORECASE)
_PROHIBITION = re.compile(r"\bprohibit", re.IGNORECASE)
_POINTER = re.compile(r"\bpointer\b", re.IGNORECASE)
_UPDATED = re.compile(r"Last updated:\s*(?:[A-Za-z]+,\s*)?([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})")
_MONTHS = {name: number for number, name in enumerate(
    ("january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
     "november", "december"), start=1)}
_RULE = re.compile(r"^(?:SFAR \d{1,4}|NOTAM A\d{4}/\d{2})$")
_NOTAM = re.compile(r"^A\d{4}/\d{2}$")
_ANCHOR = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def _words(fragment: str) -> str:
    """The plain words of a piece of the page: tags gone, entities read, spaces folded."""
    return " ".join(html.unescape(_TAG.sub(" ", fragment)).replace("​", "").split())


def place_of(name: str) -> str | None:
    """The country key of a section's name ("Korea, North": KP), or None (an area: "Central America")."""
    return name_key(name)


def updated_of(page: str) -> float | None:
    """The page's own "Last updated: Tuesday, October 13, 2026", as the Unix seconds of that day (UTC)."""
    found = _UPDATED.search(page)
    if found is None or found.group(1).lower() not in _MONTHS:
        return None
    try:
        return datetime(int(found.group(3)), _MONTHS[found.group(1).lower()], int(found.group(2)),
                        tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


def section_of(items: list[str]) -> tuple[list[str], list[str]]:
    """(the rules that forbid flights: "SFAR 117", "NOTAM A0046/26"; the NOTAMs that warn: "A0054/26")
    of one section's list items."""
    rules: list[str] = []
    notices: list[str] = []
    for item in items:
        for number in _SFAR.findall(item):
            rule = f"SFAR {int(number)}"
            if rule not in rules:
                rules.append(rule)
        for number in _KICZ.findall(item):
            number = number.upper()
            if _POINTER.search(item) and not _PROHIBITION.search(item):
                continue                        # it points at the SFAR beside it
            if _PROHIBITION.search(item):
                rule = f"NOTAM {number}"
                if rule not in rules:
                    rules.append(rule)
            elif number not in notices:
                notices.append(number)
    return rules[:RULES_MOST], notices[:NOTICES_MOST]


def read_restrictions(body: bytes) -> tuple[dict[str, dict], list[list], float | None]:
    """(entries by country key, the areas that are no country [[name, ban, notices]], the page's own date).
    Raises SourceError when the answer is not the FAA's page."""
    try:
        page = body.decode("utf-8")
    except UnicodeDecodeError:
        page = body.decode("latin-1")
    main = _MAIN.search(page)
    if main is None or "KICZ" not in main.group(0):
        raise SourceError("the answer is not the FAA's list of prohibitions and notices")
    content = main.group(0)
    headings = list(_H2.finditer(content))[:SECTIONS_MOST]
    entries: dict[str, dict] = {}
    areas: list[list] = []
    for number, heading in enumerate(headings):
        end = headings[number + 1].start() if number + 1 < len(headings) else len(content)
        name = text(_words(heading.group(2)), NAME_MOST)
        if not name:
            continue
        items = [_words(item) for _tag, item in _ITEM.findall(content[heading.end():end])]
        rules, notices = section_of(items)
        if not rules and not notices:
            continue                            # an index, the acronyms, or nothing the FAA forbids or warns
        anchors = [one for one in _ID.findall(heading.group(0)) if not one.startswith("restrict")]
        key = place_of(name)
        if key == "US":
            continue                            # the FAA's own country: its routing rules, not a ban
        if key is None:
            areas.append([name, bool(rules), len(notices)])
            continue
        held = entries.get(key)
        if held is None:
            entries[key] = {"name": name, "anchor": anchors[0] if anchors else None, "rules": rules,
                            "notices": notices}
        else:                                   # two sections for one country: one entry
            held["rules"] = (held["rules"] + [rule for rule in rules if rule not in held["rules"]])[:RULES_MOST]
            held["notices"] = (held["notices"] + [one for one in notices if one not in held["notices"]])[:NOTICES_MOST]
    if not entries and not areas:
        raise SourceError("the FAA's page lists no country")
    return entries, areas[:20], updated_of(page)


def entry_ok(entry) -> dict | None:
    """An entry read back from the kept file, checked field by field; None when it cannot be one."""
    if not isinstance(entry, dict):
        return None
    name, anchor, rules, notices = entry.get("name"), entry.get("anchor"), entry.get("rules"), entry.get("notices")
    name = text(name, NAME_MOST)
    if not name or not isinstance(rules, list) or not isinstance(notices, list):
        return None
    if anchor is not None and (not isinstance(anchor, str) or not _ANCHOR.match(anchor)):
        return None
    if not all(isinstance(rule, str) and _RULE.match(rule) for rule in rules) or len(rules) > RULES_MOST:
        return None
    if not all(isinstance(one, str) and _NOTAM.match(one) for one in notices) or len(notices) > NOTICES_MOST:
        return None
    if not rules and not notices:
        return None
    return {"name": name, "anchor": anchor, "rules": list(rules), "notices": list(notices)}


def area_ok(area) -> list | None:
    if not isinstance(area, list) or len(area) != 3:
        return None
    name, ban, notices = area
    name = text(name, NAME_MOST)
    if not name or not isinstance(ban, bool) or type(notices) is not int or not 0 <= notices <= NOTICES_MOST:
        return None
    return [name, ban, notices]


class FaaRestrictions(AdvisorySource):
    """The FAA's list, as a source of the advisories store: asked like the governments' advice (the store's
    pacing, the kept file), but not a government's column: its entries go to the group "For ships and
    planes", never to the levels, the head line, the filters or the alerts."""
    id, gov, name = "faa-restrictions", "faa", "FAA"
    notice = True
    label = "FAA prohibitions, restrictions and notices"
    credit, link = "FAA", URL
    credit_detail = CREDIT
    licence = "Public domain (US Government work)"
    hosts = HOSTS
    page_hosts = HOSTS
    period = 24 * 3600.0
    url = URL

    def __init__(self):
        super().__init__()
        self.areas: list[list] = []
        self.updated: float | None = None

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.url, self.hosts, etag=self.validators.get("etag"),
                                   modified=self.validators.get("modified"), max_bytes=MAX_BYTES, accept="text/html")
        if not answer.changed:
            return
        self.entries, self.areas, self.updated = read_restrictions(answer.body)
        # Only once the answer was readable: a broken one is asked for whole again.
        self.validators = {"etag": answer.etag, "modified": answer.modified}
        self.remark = (f"{len(self.areas)} {'area' if len(self.areas) == 1 else 'areas'} that are no single country"
                       if self.areas else "")

    def address(self, key: str) -> str | None:
        """The FAA's page, at the country's own heading where the page gives it one."""
        entry = self.entries.get(key)
        if entry is None:
            return None
        anchor = entry.get("anchor")
        return link_ok(f"{self.url}#{anchor}" if anchor else self.url, self.page_hosts)

    def notices_of(self, key: str) -> dict | None:
        """What the row of the country carries: {"rules": [...], "notices": n, "page": bool}."""
        entry = self.entries.get(key)
        if entry is None:
            return None
        return {"rules": list(entry["rules"]), "notices": len(entry["notices"]), "page": True}

    # The kept file (store.py): the entries are checked by entry_ok, and the areas and the page's date kept beside.

    def entry_ok(self, entry) -> dict | None:
        return entry_ok(entry)

    def kept_extra(self) -> dict:
        return {"areas": self.areas, "updated": self.updated}

    def take_extra(self, kept: dict) -> None:
        areas = kept.get("areas")
        self.areas = [made for made in (area_ok(area) for area in areas[:20]) if made] if isinstance(areas, list) else []
        updated = kept.get("updated")
        self.updated = float(updated) if isinstance(updated, (int, float)) and not isinstance(updated, bool) \
            and 631152000 <= updated <= 4102444800 else None
