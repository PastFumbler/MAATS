"""The UK's foreign travel advice: the Foreign, Commonwealth & Development
Office's (FCDO) advice for each country, read from GOV.UK's Content API.

    GET https://www.gov.uk/api/content/foreign-travel-advice
    -> JSON (about 300 kB on 9 December 2026): the index, one child per
       country page, 226 that day, and no advice in it:

       {"document_type": "travel_advice_index", ...,
        "links": {"children": [
            {"base_path": "/foreign-travel-advice/maldives", "document_type": "travel_advice",
             "details": {"country": {"name": "Maldives", "slug": "maldives", "synonyms": []},
                         "change_description": "..."},
             "public_updated_at": "2026-12-08T16:23:53Z", "withdrawn": false, ...},
            ...]}}

    GET https://www.gov.uk/api/content/foreign-travel-advice/<slug>
    -> JSON (60 to 135 kB that day): one country's page:

       {"base_path": "/foreign-travel-advice/israel", "schema_name": "travel_advice",
        "title": "Israel travel advice", "public_updated_at": "2026-12-01T11:49:27+00:00",
        "details": {"alert_status": ["avoid_all_travel_to_parts", "avoid_all_but_essential_travel_to_parts"],
                    "country": {"name": "Israel", "slug": "israel", "synonyms": []},
                    "change_description": "Updated information about ...",
                    "parts": [{"slug": "warnings-and-insurance", "title": "Warnings and insurance",
                               "body": "<h2>Areas where FCDO advises against travel</h2><h3>Gaza</h3>..."},
                              ...]}}

A page is asked only when the index says it changed (its
`public_updated_at` is newer than the date held) or its country is not held
yet: one request at a time through the news's polite queue, at most
PAGES_PER_ROUND in one round, the next round a minute later. So the very
first reading (226 pages, about 25 MB) takes about a quarter of an hour;
after it, a round every 6 hours asks the index (with its ETag: "304 Not
Modified" when nothing changed) and only the pages that changed. A country
whose page leaves the index leaves the rows. A page that fails is tried
again after the others, PAGE_TRIES times at most, then left until the next
reading of the index; one that cannot be read, or reads older than the
index said, is asked again then too. The index's ETag is used only once
every page it named was read as new as it said, so that next reading asks
for the whole index and nothing missed stays missed.

The UK's advice, in its own words: "advises against all travel" or
"advises against all but essential travel", to the whole country or to
parts of it (the page's `alert_status`: four flags), or none of these. The
column is on the UK's own scale of four steps (LEVELS): no advice against
travel; against travel to parts; against all but essential travel to the
whole country; against all travel to the whole country, the top. Its words
say which flags the page carries ("Advises against all travel to parts, and
all but essential travel to other parts").

The parts are named as the page names them: each heading (h3) under a
heading "Areas where FCDO advises against ... travel" (h2) of its "Warnings
and insurance" part, with the advice its own text gives (else the
heading's). A part is kept only where a flag says the UK gives that advice
to parts of the country; where a flag says so and no part can be read,
"Some areas" stands in. Each part and the whole country are pieces of
their own, on the place's own scale: "against all travel" is the top (4),
"all but essential" 3, nothing 1. So a part that rises to "against all
travel" flashes, named with its part ("Gaza (Palestine): UK travel advice
is now Advises against all travel"), and so does the whole country, named
as its row is ("DR Congo", "Tokelau"), not as the page is. A part is told
by its name (a long one by its start and a digest of the whole), "Some
areas" by the level it stands in for.

The service: the GOV.UK Content API (https://content-api.publishing.service.gov.uk/:
public, read-only, no key, no sign-up; "a maximum limit of 10 requests per
second per client"; this asks one every 2 seconds at most). GOV.UK's
robots.txt (9 December 2026) disallows only /*/print$ and /search/all* to
every agent; /api/content/ is allowed. The advice is Crown copyright under
the Open Government Licence v3.0, which asks for the statement "Contains
public sector information licensed under the Open Government Licence
v3.0.", a link to the licence where possible, and no suggestion of
endorsement.
"""

import hashlib
import json
import re
from html.parser import HTMLParser

from ..cameras.base import Busy, SourceError
from ..destination import country_name
from .base import (ENTRIES_MOST, NAME_MOST, PART_MOST, PARTS_MOST, TOP, AdvisorySource, entry, iso_seconds, merge,
                   seconds, text)
from .codes import uk_keys

INDEX_URL = "https://www.gov.uk/api/content/foreign-travel-advice"
PAGE_URL = "https://www.gov.uk/api/content/foreign-travel-advice/{}"
WEB_PAGE = "https://www.gov.uk/foreign-travel-advice/{}"
HOME = "https://www.gov.uk/foreign-travel-advice"
LICENCE_LINK = "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
HOSTS = ("www.gov.uk",)
INDEX_MAX_BYTES = 3 * 1024 * 1024   # 300 kB on 9 December 2026
PAGE_MAX_BYTES = 2 * 1024 * 1024    # 60 to 135 kB
PAGES_PER_ROUND = 40
NEXT_ROUND_SECONDS = 5.0           # between rounds of pages (each page still waits its turn in the shared queue)
PAGE_TRIES = 3                      # a page that fails this often is left until the next reading of the index
BODY_MOST = 300_000                 # characters of a "Warnings and insurance" part read for its parts

ALL_WHOLE = "avoid_all_travel_to_whole_country"
ESSENTIAL_WHOLE = "avoid_all_but_essential_travel_to_whole_country"
ALL_PARTS = "avoid_all_travel_to_parts"
ESSENTIAL_PARTS = "avoid_all_but_essential_travel_to_parts"
STATUSES = frozenset((ALL_WHOLE, ESSENTIAL_WHOLE, ALL_PARTS, ESSENTIAL_PARTS))
PART_FLAGS = frozenset((ALL_PARTS, ESSENTIAL_PARTS))

LEVELS = ("No advice against travel", "Advises against travel to parts",
          "Advises against all but essential travel to the whole country",
          "Advises against all travel to the whole country")
ESSENTIAL = 3                       # a place's own scale: "all but essential" travel to it (TOP: all travel)
PLACE_WORDS = {TOP: "Advises against all travel", ESSENTIAL: "Advises against all but essential travel"}
WHOLE_WORDS = {TOP: LEVELS[3], ESSENTIAL: LEVELS[2], 1: "No advice against travel to the whole country"}
WHOLE = "the whole country"         # the piece of the whole country, by its own key
SOME = "Some areas"                 # where a flag gives advice to parts and no part can be read

_ALL_SAYS = re.compile(r"\badvises?\s+against\s+all\s+travel\b", re.IGNORECASE)
_ESSENTIAL_SAYS = re.compile(r"\badvises?\s+against\s+all\s+but\s+essential\s+travel\b", re.IGNORECASE)
_AREAS = re.compile(r"\bareas?\s+where\b.*\badvises?\s+against\b", re.IGNORECASE)
_SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+){0,12}$")


def column_level(flags) -> tuple[int, str]:
    """(the column's step on the UK's scale, its words) for a page's flags."""
    if ALL_WHOLE in flags:
        return 4, LEVELS[3]
    if ESSENTIAL_WHOLE in flags:
        if ALL_PARTS in flags:
            return 3, "Advises against all travel to parts, and all but essential travel to the whole country"
        return 3, LEVELS[2]
    if ALL_PARTS in flags and ESSENTIAL_PARTS in flags:
        return 2, "Advises against all travel to parts, and all but essential travel to other parts"
    if ALL_PARTS in flags:
        return 2, "Advises against all travel to parts"
    if ESSENTIAL_PARTS in flags:
        return 2, "Advises against all but essential travel to parts"
    return 1, LEVELS[0]


class _Warnings(HTMLParser):
    """The sections of a "Warnings and insurance" part: [h2's words, the words before its first h3,
    [[h3's words, the words under it], ...]], in order. Only text is read; nothing is run or fetched."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.sections: list[list] = []
        self._heading: str | None = None
        self._words: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in ("h2", "h3"):
            self._heading, self._words = tag, []

    def handle_endtag(self, tag):
        if tag != self._heading:
            return
        words = " ".join("".join(self._words).split())
        if tag == "h2":
            self.sections.append([words, "", []])
        elif self.sections:
            self.sections[-1][2].append([words, ""])
        self._heading = None

    def handle_data(self, data):
        if self._heading:
            self._words.append(data)
        elif self.sections:
            section = self.sections[-1]
            if section[2]:
                section[2][-1][1] += data
            else:
                section[1] += data


def part_key(name: str) -> str:
    """A part's own key, what a rise is told by: its name in lower case; when that is longer than a key
    holds, its start and a short digest of the whole name, so that two long names that start alike are
    never one piece."""
    key = name.lower()
    if len(key) <= PART_MOST:
        return key
    return f"{key[:PART_MOST - 9].rstrip()}~{hashlib.sha1(key.encode('utf-8')).hexdigest()[:8]}"


def some_key(level: int) -> str:
    """The key of "Some areas" standing in at one level: one of its own per level, so that it never
    rises only because a part at the other level could (or could no longer) be read."""
    return f"{SOME.lower()}|{level}"


def _says(words: str) -> int | None:
    """The advice some words of the page give: all travel (TOP), all but essential (3), or none."""
    if _ALL_SAYS.search(words):
        return TOP
    if _ESSENTIAL_SAYS.search(words):
        return ESSENTIAL
    return None


def read_parts(body) -> list[tuple[str, int]]:
    """The parts a "Warnings and insurance" part names, [(name, TOP or 3)], in its order; none when it
    names none (or cannot be read)."""
    if not isinstance(body, str):
        return []
    reader = _Warnings()
    try:
        reader.feed(body[:BODY_MOST])
        reader.close()
    except Exception:           # whatever the markup: no parts rather than no country
        return []
    found = []
    for heading, intro, blocks in reader.sections:
        if not _AREAS.search(heading):
            continue
        said = _says(heading) or _says(intro)
        for name, words in blocks:
            level = _says(words) or said
            name = (text(name, NAME_MOST) or "").rstrip(" :")
            if name and level:
                found.append((name, level))
    return found


def advice_entries(name, flags, parts, *, changed, link, hosts=HOSTS, note=None) -> list[dict]:
    """The pieces of one page: the whole country first, then each part the flags allow (those at "all
    travel" first), "Some areas" for a flag no part was read for; PARTS_MOST at most. Empty when the
    page has no usable name."""
    whole_level = TOP if ALL_WHOLE in flags else ESSENTIAL if ESSENTIAL_WHOLE in flags else 1
    whole = entry(name=name, level=whole_level, words=WHOLE_WORDS[whole_level], changed=changed, link=link,
                  hosts=hosts, own=True, regional=bool(PART_FLAGS & set(flags)), note=note, part=WHOLE)
    if whole is None:
        return []
    allowed = ({TOP} if ALL_PARTS in flags else set()) | ({ESSENTIAL} if ESSENTIAL_PARTS in flags else set())
    named, seen = [], {WHOLE, SOME.lower()}
    for part, level in sorted(parts, key=lambda one: -one[1]):     # stable: the page's order within a level
        if level in allowed and part.lower() not in seen:
            seen.add(part.lower())
            named.append((part, level))
    named = named[:PARTS_MOST - 1]
    missing = allowed - {level for _part, level in named}
    while missing and len(named) >= PARTS_MOST - 1:
        named.pop()                 # room for "Some areas"
        missing = allowed - {level for _part, level in named}
    if missing:
        named.append((SOME, max(missing)))
    made = [whole]
    for part, level in named:
        one = entry(name=part, level=level, words=PLACE_WORDS[level], changed=changed, link=link, hosts=hosts,
                    own=False, part=some_key(level) if part == SOME else part_key(part))
        if one is not None:
            made.append(one)
    return made


def page_column(entries: list[dict], flags) -> dict:
    """One page's pieces as its column: merge()'s shape, with the UK's own step and words for the whole
    page (from its flags), and its parts listed (the whole country among them only where it has advice
    of its own)."""
    column = merge({"ZZ": entries})["ZZ"]
    # merge() already set `whole` (the whole-country piece's level) and `part` (the highest part, when higher):
    # only the column's own step and words are the UK's flags', so `whole` and `part` are left as they are.
    column["level"], column["words"] = column_level(flags)
    column["regional"] = bool(PART_FLAGS & set(flags))
    ordered = sorted(entries, key=lambda one: (-one["level"], not one["own"], one["name"]))
    has_parts = any(not one["own"] for one in entries)
    column["parts"] = [[one["name"], one["level"], one["words"]] for one in ordered
                       if has_parts and not (one["own"] and one["level"] == 1)]
    return column


def read_index(body: bytes) -> tuple[dict[str, tuple[tuple[str, ...], float | None]], int]:
    """({slug: (its country keys, when its page last changed)}, how many pages could not be placed).
    Raises SourceError when the answer is not the index."""
    try:
        found = json.loads(body.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise SourceError("the answer is not the index of travel advice") from None
    links = found.get("links") if isinstance(found, dict) else None
    children = links.get("children") if isinstance(links, dict) else None
    if not isinstance(children, list) or not children:
        raise SourceError("the answer holds no country")
    listed: dict[str, tuple[tuple[str, ...], float | None]] = {}
    unplaced = 0
    taken: set[str] = set()
    for child in children[:ENTRIES_MOST]:
        if isinstance(child, dict) and child.get("withdrawn") is True:
            continue                # no longer advice of the UK's: not a country to show
        details = child.get("details") if isinstance(child, dict) else None
        country = details.get("country") if isinstance(details, dict) else None
        slug = country.get("slug") if isinstance(country, dict) else None
        if (not isinstance(slug, str) or not _SLUG.match(slug) or slug in listed
                or child.get("base_path") != f"/foreign-travel-advice/{slug}"
                or child.get("document_type", "travel_advice") != "travel_advice"):
            unplaced += 1
            continue
        keys = tuple(key for key in uk_keys(slug, country.get("name")) if key not in taken)
        if not keys:
            unplaced += 1
            continue
        taken.update(keys)
        listed[slug] = (keys, seconds(iso_seconds(child.get("public_updated_at"))))
    if not listed:
        raise SourceError("no country of the index could be placed")
    return listed, unplaced


def read_page(body: bytes, slug: str) -> dict:
    """One country's page as its column. Raises SourceError when it is not that page, or its advice
    cannot be told (no `alert_status`, or a flag this does not know: never shown as "no advice")."""
    try:
        found = json.loads(body.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise SourceError("the answer is not a country's travel advice") from None
    details = found.get("details") if isinstance(found, dict) else None
    if not isinstance(details, dict) or found.get("base_path") != f"/foreign-travel-advice/{slug}":
        raise SourceError("the answer is not this country's travel advice")
    statuses = details.get("alert_status")
    if not isinstance(statuses, list) or not all(isinstance(one, str) and one in STATUSES for one in statuses):
        raise SourceError("the page's level of advice cannot be told")
    flags = frozenset(statuses)
    country = details.get("country") if isinstance(details.get("country"), dict) else {}
    title = found.get("title")
    name = country.get("name") or (title.removesuffix(" travel advice") if isinstance(title, str) else None)
    parts = []
    if flags & PART_FLAGS and isinstance(details.get("parts"), list):
        warnings = next((part.get("body") for part in details["parts"]
                         if isinstance(part, dict) and part.get("slug") == "warnings-and-insurance"), None)
        parts = read_parts(warnings)
    note = details.get("change_description")
    made = advice_entries(name, flags, parts, changed=seconds(iso_seconds(found.get("public_updated_at"))),
                          link=WEB_PAGE.format(slug), note=note if isinstance(note, str) else None)
    if not made:
        raise SourceError("the page names no country")
    return page_column(made, flags)


class ForeignOffice(AdvisorySource):
    id, gov, name = "uk-fcdo", "uk", "UK"
    label = "UK Foreign Office travel advice"
    credit, link = "UK Foreign, Commonwealth & Development Office", HOME
    credit_detail = ("Foreign travel advice: UK Foreign, Commonwealth & Development Office (FCDO), read from "
                     "GOV.UK. Contains public sector information licensed under the Open Government Licence "
                     "v3.0. Government travel advice for travellers, not a military alert state. Planeteer - "
                     "MAATS is not associated with or endorsed by the FCDO.")
    licence = "Open Government Licence v3.0"
    licence_link = LICENCE_LINK
    levels = LEVELS
    hosts = HOSTS
    page_hosts = HOSTS
    period = 6 * 3600.0
    index_url = INDEX_URL
    page_url = PAGE_URL
    pages_per_round = PAGES_PER_ROUND
    next_round = NEXT_ROUND_SECONDS

    def __init__(self):
        super().__init__()
        self.pending: list[str] = []         # the pages still to read, in the index's order
        self.listed: dict[str, tuple] = {}   # what the last index answered: slug -> (keys, changed)
        self.unplaced = 0                    # pages of the index that could not be placed
        self.unread: set[str] = set()        # pages that could not be read (their country is not shown)
        self._pause = NEXT_ROUND_SECONDS
        self._tries: dict[str, int] = {}     # failed tries of each page since the index was last read
        self._fresh: dict | None = None      # the last index's validators, until all its pages are read
        self._clean = True                   # every page of the last index was read, and as new as it said

    @property
    def complete(self) -> bool:
        """Every page the last index named was asked (the kept file says so: if not, the next start asks
        again at once rather than in 6 hours)."""
        return not self.pending

    def succeeded(self, now: float) -> None:
        primed = self.fetched
        super().succeeded(now)
        # The first answer of a run only fills: here that is every page of the first round, however many
        # rounds of pages it takes. Once primed, a run stays primed.
        self.fetched = primed or not self.pending
        if self.pending:
            self.next_at = now + self._pause

    async def fetch(self, fetcher, now: float) -> None:
        self._pause = self.next_round
        read = 0
        if not self.pending:
            answer = await fetcher.get(self.index_url, self.hosts, etag=self.validators["etag"],
                                       modified=self.validators["modified"], max_bytes=INDEX_MAX_BYTES,
                                       accept="application/json")
            if not answer.changed:
                return              # nothing changed since a reading of the index whose every page was read
            self.listed, self.unplaced = read_index(answer.body)
            # Its validators are used only once every page it names has been read, as new as it says: until
            # then the next reading asks for the whole index, so that a page missed is asked again.
            self.validators = {"etag": None, "modified": None}
            self._fresh = {"etag": answer.etag, "modified": answer.modified}
            self._clean, self._tries = True, {}
            read += 1
            keys = {key for listed_keys, _changed in self.listed.values() for key in listed_keys}
            self.entries = {key: column for key, column in self.entries.items() if key in keys}
            self.unread &= set(self.listed)
            self.pending = [slug for slug, (listed_keys, changed) in self.listed.items()
                            if slug in self.unread or self._stale(listed_keys, changed)]
        taken = 0
        while self.pending and taken < self.pages_per_round:
            slug = self.pending.pop(0)
            keys, changed = self.listed.get(slug, ((), None))
            try:
                answer = await fetcher.get(self.page_url.format(slug), self.hosts, max_bytes=PAGE_MAX_BYTES,
                                           accept="application/json")
            except SourceError as error:
                if getattr(error, "status", None) in (404, 410):
                    # The page has gone since the index was read: its country leaves the rows.
                    self.unread.add(slug)
                    self._clean = False
                    self.entries = {key: column for key, column in self.entries.items() if key not in keys}
                    taken += 1
                    continue
                # Told to slow down, or the network is down: not the page's fault, so not a try. It stays first.
                passing = isinstance(error, Busy) or getattr(error, "unreachable", False)
                # Otherwise tried again after the other pages, PAGE_TRIES times at most; then left until the next
                # reading of the index (6 hours on). So one page that keeps failing never holds up the others.
                if not passing:
                    self._tries[slug] = self._tries.get(slug, 0) + 1
                given_up = not passing and self._tries[slug] >= PAGE_TRIES
                if passing:
                    self.pending.insert(0, slug)
                elif given_up:
                    self.unread.add(slug)
                    self._clean = False
                else:
                    self.pending.append(slug)
                if isinstance(error, Busy):
                    self._pause = max(self._pause, error.retry_after)
                self.remark = self._remark()
                if not read and not taken and not given_up:
                    raise           # nothing read at all: a failed round (it backs off)
                break               # what was read stands; the rest in the next round
            except BaseException:
                self.pending.insert(0, slug)    # stopped mid-request (the layer turned off): still to be read
                raise
            taken += 1
            try:
                column = read_page(answer.body, slug)
            except Exception:       # whatever is wrong with it: this page only, never the round
                self.unread.add(slug)       # what was held for it stays, and it is asked again next time
                self._clean = False
                continue
            self.unread.discard(slug)
            self._tries.pop(slug, None)
            if changed is not None and (column["changed"] is None or column["changed"] + 1 < changed):
                self._clean = False         # older than the index said (a copy not yet renewed): asked again
            entries = dict(self.entries)
            for key in keys:
                row = json.loads(json.dumps(column))      # each row its own copy
                if country_name(key) and WHOLE in row["pieces"]:
                    row["pieces"][WHOLE][0] = country_name(key)     # its alert names the row, not the page
                entries[key] = row
            self.entries = entries
        if not self.pending and self._fresh is not None:
            if self._clean:
                self.validators = self._fresh
            self._fresh = None
        self.remark = self._remark()

    def _stale(self, keys: tuple[str, ...], changed: float | None) -> bool:
        """The page must be read: a country of it is not held, or the index has it newer than held."""
        if not keys or any(key not in self.entries for key in keys):
            return True
        held = self.entries[keys[0]]["changed"]
        return changed is None or held is None or changed > held + 1

    def reading(self) -> list[int] | None:
        """[pages read, pages listed] while pages of the last index are still to be read, else None: the
        window says "still being read" rather than "no advice" for a country not read yet."""
        if not self.pending or not self.listed:
            return None
        total = len(self.listed)
        return [max(0, total - len(self.pending)), total]

    def _remark(self) -> str:
        said = []
        if self.pending:
            count = len(self.pending)
            said.append(f"{count} {'country' if count == 1 else 'countries'} still to read")
        if self.unplaced:
            said.append(f"{self.unplaced} {'page' if self.unplaced == 1 else 'pages'} could not be matched "
                        "to a country")
        if self.unread:
            count = len(self.unread)
            said.append(f"{count} {'page' if count == 1 else 'pages'} could not be read")
        return "; ".join(said)
