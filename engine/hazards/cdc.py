"""Disease outbreaks: the travel health notices of the US Centers for Disease
Control and Prevention (CDC, Travelers' Health), with CDC's own levels 1 to 4.

    GET https://wwwnc.cdc.gov/travel/rss/notices.xml
        User-Agent: MAATS/<version> (desktop tracker)
        Accept: application/rss+xml, application/xml;q=0.9, */*;q=0.1
    -> RSS 2.0, one <item> per notice in force (made up here, in the real shape):
        <item>
          <title>Level 2 - Example Fever in Testland</title>
          <description><![CDATA[Cases of example fever have been reported in Testland.
            Country List :  Testland, Otherland Country List :  Testland, Otherland]]></description>
          <link>https://wwwnc.cdc.gov/travel/notices/level2/example-fever-testland</link>
          <pubDate>Thu, 10 Dec 2026 05:00:00 GMT</pubDate>
          <guid>(the same as the link)</guid>
        </item>

Asked once on 15 December 2026: 200, 27 notices in 23.7 kB (5.2 kB as sent,
compressed), sent as "text/html" (so the content type is not looked at), with
no ETag, no Last-Modified and "Cache-Control: no-cache". It answers 304 to
an If-Modified-Since of its last answer's own Date, so that Date is sent
back (CDC's validators instead, if it ever gives them; the PC's clock is
never sent); an answer whose notices, as read, have the same SHA-256 as the
last one's are not placed again either (engine/hazards/notices.py, which
holds what the agencies' readers share). Asked every 6 hours at most, only while the
Hazards layer is on and this source is switched on; one request a round. The
site's robots file lets every program in (Crawl-delay: 20, /travel allowed).
The notices' own pages are opened in the PC's own browser (the open route),
never by the engine. www.cdc.gov is never asked: it refused the app's plain
name with "403 Access Denied", even for its robots file (15 December 2026).

The feed holds every notice in force: one that leaves it was taken down. Its
`pubDate` is when the notice was posted or last updated, always at midnight
US Eastern time: a date, not a moment. A notice whose date cannot be read is
left out (counted as one that could not be read): no date is made up. An
answer that is the feed but none of whose notices can be read (CDC changed
its shape) fails the round, so the last good list stays on show ("stale").
The level is in the title ("Level 2 -
...") and in the address (".../level2/..."); the title's is used (it is the
one CDC shows), never one made up. A notice keeps its id (the last word of
its address) when its level changes, though CDC moves its address then.
CDC's own words for its four levels, read on its notices page on 15 December
2026, are LEVELS. Nothing here turns them into a severity of the app's: a
notice's symbol has the fixed severity 1, which is never shown.

Where a notice is: the words after the last " in " of its title. "Global
..." notices are worldwide and a region ("in Africa") is a region: both are
in the Outbreaks list only, as is a notice for a place no country's name
matches (or a title without " in ": CDC said nothing of where). Otherwise each country named gets one symbol at its label point
(the country outlines of "Countries"; France's five overseas regions, which
have no outline of their own there, from OVERSEAS). A notice for part of a
country ("... Provinces of Testland", "... Province, Testland") is placed
at that country. The
"Country List" of the description (the first one: it is often repeated) is
kept as CDC's words only and never places anything.

Terms: the notice pages say nothing about reuse themselves; they are works
of the US Government, and so in the public domain in the United States (17
U.S.C. 105). CDC is credited anyway, with a link to its own pages, and
nothing suggests that CDC endorses the app. CDC's general page about reuse
is on www.cdc.gov, which refuses the app, so it was not read.

The last good list is kept in the data folder's hazards\\cdc-notices.json
(the notices as read, never the raw answer), so that a start within 6 hours
of the last read asks nothing and shows them at once.
"""

import logging
import re
from urllib.parse import urlsplit

from ..cameras.base import SourceError
from ..news.feeds import read_feed
from .base import link_ok, public, text
from .notices import (BACKOFF, FIRST_YEAR, KEEP_FORMAT, KEEP_MOST_BYTES, LAST_YEAR, NAMED_CHARS_MOST, NAMED_MOST,
                      NOTICES_MOST, OVERSEAS, PERIOD, REGIONS, SUMMARY_MOST, SYMBOL_TITLE_MOST, SYMBOLS_MOST,
                      TITLE_MOST, WHERE_MOST, Agency, NoticeSource, kept_common, one_key, place_all, remark_of,
                      short, summary_of, where_of)
from .notices import finish as _finish

log = logging.getLogger(__name__)

URL = "https://wwwnc.cdc.gov/travel/rss/notices.xml"
HOSTS = ("wwwnc.cdc.gov",)
NOTICES_PAGE = "https://wwwnc.cdc.gov/travel/notices"
MAX_BYTES = 512 * 1024              # 23.7 kB seen
ITEMS_READ_MOST = 300               # <item>s read from one answer, at most

AGENCY, AGENCY_NAME = "cdc", "CDC"
CREDIT = "CDC Travelers' Health"
# CDC's own words for its levels (its notices page and each notice's page, 15 December 2026).
LEVELS = {1: "Practice Usual Precautions", 2: "Practice Enhanced Precautions",
          3: "Reconsider Nonessential Travel", 4: "Avoid All Travel"}

CDC_AGENCY = Agency(AGENCY, AGENCY_NAME, LEVELS)

# The names the readers share (engine/hazards/notices.py), under their old names here too.
_summary, _short, _one_key = summary_of, short, one_key
__all__ = ["BACKOFF", "CDC_AGENCY", "FIRST_YEAR", "KEEP_FORMAT", "KEEP_MOST_BYTES", "LAST_YEAR", "LEVELS",
           "NAMED_CHARS_MOST", "NOTICES_MOST", "OVERSEAS", "PERIOD", "REGIONS", "SUMMARY_MOST", "SYMBOL_TITLE_MOST",
           "SYMBOLS_MOST", "TITLE_MOST", "WHERE_MOST", "Agency", "CdcNotices", "core_of", "finish", "place_all",
           "read", "remark_of", "where_of"]

_PATH = re.compile(r"^/travel/notices/level([1-4])/([a-z0-9-]{1,56})$")
_TITLE_LEVEL = re.compile(r"^\s*Level\s+([1-4])\s*[-:–—]\s*(.+)$", re.IGNORECASE | re.DOTALL)
_COUNTRY_LIST = re.compile(r"Country\s+List\s*:", re.IGNORECASE)
_ID_TAIL = re.compile(r"^[a-z0-9-]{1,56}$")


# ---------------------------------------------------------------- reading one notice

def _named(words: str) -> tuple[list[str], int]:
    """The first Country List of a description as CDC wrote it: (names, how many more there were).
    "United Kingdom, including England, Scotland, Wales, and Northern Ireland" stays one name."""
    found = _COUNTRY_LIST.search(words)
    if not found:
        return [], 0
    rest = words[found.end():]
    again = _COUNTRY_LIST.search(rest)
    pieces = [" ".join(piece.split()) for piece in (rest[:again.start()] if again else rest).split(",")]
    pieces = [piece for piece in pieces if piece]
    names: list[str] = []
    at = 0
    while at < len(pieces):
        piece = pieces[at]
        if piece.lower().startswith("including ") and names:
            # "including A, B, and C": joined on through the piece that starts with "and", if one is near.
            end = next((ahead for ahead in range(at + 1, min(at + 5, len(pieces)))
                        if pieces[ahead].lower().startswith("and ")), at)
            names[-1] = ", ".join([names[-1], *pieces[at:end + 1]])
            at = end + 1
            continue
        if piece.lower().startswith("and "):
            piece = piece[4:].strip()
        if piece:
            names.append(piece)
        at += 1
    kept: list[str] = []
    seen: set[str] = set()
    size = 0
    for name in names:
        name = text(name, 200)
        if not name or name.lower() in seen:
            continue
        if len(kept) >= NAMED_MOST or size + len(name) > NAMED_CHARS_MOST:
            break
        seen.add(name.lower())
        kept.append(name)
        size += len(name)
    more = len({name.lower() for name in names if name}) - len(kept)
    return kept, max(0, more)


def core_of(entry, hosts=HOSTS) -> dict | None:
    """What one <item> says, checked (None when it cannot be used, a date that cannot be read included: no
    date is made up): the notice before it is placed."""
    link = link_ok(entry.link, hosts) or link_ok(entry.guid, hosts)
    if link is None:
        return None
    parts = urlsplit(link)
    path = _PATH.match(parts.path)
    if path is None or parts.query or parts.fragment:
        return None
    page_level, slug = int(path.group(1)), path.group(2)
    words = text(entry.title, 400) or ""
    said = _TITLE_LEVEL.match(words)
    if said:
        level, title = int(said.group(1)), said.group(2)
        if level != page_level:
            log.info("CDC notice %s: the title says level %d, the address level %d (the title's is shown)",
                     slug, level, page_level)
    else:
        level, title = page_level, words
    title = text(title, TITLE_MOST)
    if not title:
        return None
    when = entry.published if isinstance(entry.published, (int, float)) else None
    if when is None or not FIRST_YEAR <= when < LAST_YEAR:
        log.info("CDC notice %s has no date that can be read: it is left out", slug)
        return None
    description = entry.text or ""
    named, more = _named(description)
    return {"slug": slug, "level": level, "title": title, "summary": _summary(description), "time": float(when),
            "named": named, "named_more": more, "link": link}


# ---------------------------------------------------------------- placing

def finish(core: dict, labels: dict, source_id: str, credit: str = CREDIT,
           credit_link: str | None = NOTICES_PAGE, agency: Agency = CDC_AGENCY) -> tuple[dict, list[dict]]:
    """(the NOTICE, its symbols): where it is, from its title, placed with `labels` (key -> (lon, lat));
    whose it is, with its own level words, from `agency`."""
    return _finish(core, labels, source_id, credit, credit_link, agency)


def parse(body: bytes, hosts=HOSTS) -> tuple[list[dict], int]:
    """(the notices read, how many items could not be read) of one answer. Raises SourceError when it is not
    the feed. One item that cannot be read leaves the others alone; a notice twice: the newer."""
    if not isinstance(body, bytes) or (b"<item" not in body and b"<channel" not in body):
        raise SourceError("its answer is not the notices feed")
    entries = read_feed(body, with_text=True, most=ITEMS_READ_MOST)
    cores: dict[str, dict] = {}
    unreadable = 0
    for entry in entries:
        try:
            core = core_of(entry, hosts)
        except (TypeError, ValueError, KeyError, AttributeError):
            core = None
        if core is None:
            unreadable += 1
            continue
        held = cores.get(core["slug"])
        if held is None or core["time"] > held["time"]:
            cores[core["slug"]] = core
    return list(cores.values()), unreadable


def read(body: bytes, labels: dict, source_id: str = "cdc-notices", hosts=HOSTS, credit: str = CREDIT,
         credit_link: str | None = NOTICES_PAGE, agency: Agency = CDC_AGENCY) -> tuple[dict, dict, dict]:
    """(notices by id, symbols by id, counts) of one answer. Raises SourceError when it is not the feed."""
    cores, unreadable = parse(body, hosts)
    return place_all(cores, labels, source_id, credit, credit_link, agency, unreadable)


# ---------------------------------------------------------------- the kept file

def _core_ok(record, hosts, levels: dict = LEVELS) -> dict | None:
    """One notice of the kept file, checked again as if it had just been read; None if anything is wrong."""
    core = kept_common(record, hosts)
    if core is None:
        return None
    path = _PATH.match(urlsplit(core["link"]).path)
    if path is None or core["slug"] != path.group(2) or not _ID_TAIL.match(core["slug"]):
        return None
    if type(core["level"]) is not int or core["level"] not in levels:
        return None
    return core


# ---------------------------------------------------------------- the source

class CdcNotices(NoticeSource):
    id, label = "cdc-notices", "CDC travel health notices"
    credit, link = "CDC", NOTICES_PAGE
    credit_detail = ("Disease outbreaks: the travel health notices of the US Centers for Disease Control and "
                     "Prevention (CDC, Travelers' Health), with CDC's own levels 1 to 4 and its own words. Works "
                     "of the US Government, public domain in the United States. Credit: CDC. Not endorsed by CDC.")
    hosts = HOSTS                       # asked
    page_hosts = HOSTS                  # where a notice's own page may be
    period = PERIOD
    url = URL
    max_bytes = MAX_BYTES
    notice_credit, notice_credit_link = CREDIT, NOTICES_PAGE
    agency = CDC_AGENCY                 # whose notices, with its own level words

    def parse(self, body: bytes) -> tuple[list[dict], int]:
        return parse(body, self.page_hosts)

    def core_ok(self, record) -> dict | None:
        return _core_ok(record, self.page_hosts, self.agency.levels)


def public_notice(record: dict) -> dict:
    """The NOTICE as sent: without the address the open route opens."""
    return public(record)
