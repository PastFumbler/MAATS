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
never sent); an answer whose SHA-256 is the same as the last one's is not
read again either. Asked every 6 hours at most, only while the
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

import asyncio
import hashlib
import json
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from ..advisories.codes import name_key
from ..cameras.base import Busy, SourceError
from ..destination import country_names
from ..news.feeds import read_feed
from .base import HazardSource, hazard, link_ok, public, text

log = logging.getLogger(__name__)

URL = "https://wwwnc.cdc.gov/travel/rss/notices.xml"
HOSTS = ("wwwnc.cdc.gov",)
NOTICES_PAGE = "https://wwwnc.cdc.gov/travel/notices"
MAX_BYTES = 512 * 1024              # 23.7 kB seen
ITEMS_READ_MOST = 300               # <item>s read from one answer, at most
NOTICES_MOST = 150                  # notices held, at most (the newest)
SYMBOLS_MOST = 300                  # symbols of all the notices, at most (under SOURCE_MOST)
PERIOD = 6 * 3600.0
BACKOFF = (900.0, 1800.0, 3600.0, 7200.0, 14400.0)     # after 1, 2, 3 ... failures in a row; then PERIOD
KEEP_FORMAT = 1
KEEP_MOST_BYTES = 512 * 1024
TITLE_MOST = 200                    # a notice's title (104 seen); its countries are read from it
SYMBOL_TITLE_MOST = 120             # a symbol's title (the hover card): cut at a word, with "...", if longer
SUMMARY_MOST = 300
NAMED_MOST = 80                     # names of a Country List kept, at most
NAMED_CHARS_MOST = 1200
WHERE_MOST = 160

AGENCY, AGENCY_NAME = "cdc", "CDC"
CREDIT = "CDC Travelers' Health"
# CDC's own words for its levels (its notices page and each notice's page, 15 December 2026).
LEVELS = {1: "Practice Usual Precautions", 2: "Practice Enhanced Precautions",
          3: "Reconsider Nonessential Travel", 4: "Avoid All Travel"}


@dataclass(frozen=True)
class Agency:
    """Whose notices they are: its id, its short name ("CDC"), and its own words for each of its levels."""
    id: str
    name: str
    levels: dict


CDC_AGENCY = Agency(AGENCY, AGENCY_NAME, LEVELS)

# France's overseas regions, which the country outlines fold into France: a point on land in each,
# checked inside France's own parts of the built-in outlines (lon, lat).
OVERSEAS = {"GF": (-53.2, 3.9), "GP": (-61.5, 16.25), "MQ": (-61.0, 14.65), "RE": (55.55, -21.13),
            "YT": (45.15, -12.82)}
# The words of a region: such a notice is in the list only.
REGIONS = frozenset({
    "africa", "asia", "europe", "americas", "the americas", "caribbean", "the caribbean", "central america",
    "south america", "north america", "latin america", "middle east", "the middle east", "pacific islands",
    "the pacific islands", "southeast asia", "south asia", "central asia", "east asia", "sub-saharan africa",
    "west africa", "east africa", "central africa", "southern africa", "north africa", "oceania",
})
# The last word before " of " in a notice for a part of a country ("Ituri Province of ...", "parts of ...").
_PART_WORDS = frozenset({
    "republic", "province", "provinces", "region", "regions", "state", "states", "district", "districts",
    "county", "counties", "department", "departments", "island", "islands", "governorate", "governorates",
    "prefecture", "prefectures", "area", "areas", "part", "parts",
})

_PATH = re.compile(r"^/travel/notices/level([1-4])/([a-z0-9-]{1,56})$")
_TITLE_LEVEL = re.compile(r"^\s*Level\s+([1-4])\s*[-:–—]\s*(.+)$", re.IGNORECASE | re.DOTALL)
_COUNTRY_LIST = re.compile(r"Country\s+List\s*:", re.IGNORECASE)
_SENTENCE_END = re.compile(r"[.!?](?=\s|$)")
_SPLIT = re.compile(r",\s+and\s+|,\s+|\s+and\s+")
_ID_TAIL = re.compile(r"^[a-z0-9-]{1,56}$")
_KEY = re.compile(r"^[A-Z]{2}$")
FIRST_YEAR, LAST_YEAR = 946684800.0, 4133980800.0     # 2000-01-01 .. 2101-01-01


# ---------------------------------------------------------------- reading one notice

def _summary(words: str) -> str:
    """CDC's words before the first "Country List", at most SUMMARY_MOST characters: cut at the last end
    of a sentence that fits, else at a word, with "..."."""
    found = _COUNTRY_LIST.search(words)
    words = " ".join((words[:found.start()] if found else words).split())
    if len(words) <= SUMMARY_MOST:
        return words
    ends = [match.end() for match in _SENTENCE_END.finditer(words, 0, SUMMARY_MOST)]
    if ends and ends[-1] >= SUMMARY_MOST // 3:
        return words[:ends[-1]]
    cut = words[:SUMMARY_MOST - 3]
    space = cut.rfind(" ")
    return (cut[:space] if space > SUMMARY_MOST // 2 else cut).rstrip(" ,;:") + "..."


def _short(words: str, most: int) -> str:
    """`words` at most `most` characters: when longer, cut at a word, with "..."."""
    if len(words) <= most:
        return words
    cut = words[:most - 3]
    space = cut.rfind(" ")
    return (cut[:space] if space > most // 2 else cut).rstrip(" ,;:") + "..."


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


def _one_key(words: str) -> str | None:
    """A country's key from one name; "(the) Republic of X", "parts of X", "Y Provinces of X": X's."""
    words = words.strip()
    key = name_key(words) or name_key(re.sub(r"^the\s+", "", words, flags=re.IGNORECASE))
    if key:
        return key
    for found in re.finditer(r"\s+of\s+", words):
        before = words[:found.start()].split()
        if before and before[-1].lower() in _PART_WORDS:
            key = name_key(words[found.end():])
            if key:
                return key
    return None


def where_of(title: str) -> tuple[str, str, list[str]]:
    """(scope, where, keys) of a notice's title (without its level): scope "world", "region", "country",
    "countries" or "unplaced"; where in CDC's words; keys the countries named, in the title's order."""
    if title.lower().startswith("global "):
        return "world", "Worldwide", []
    if " in " not in title:
        return "unplaced", "", []           # CDC said nothing of where: never "Worldwide" of the app's
    where = title.rsplit(" in ", 1)[1].strip()
    shown = (where[:1].upper() + where[1:])[:WHERE_MOST]
    plain = re.sub(r"^the\s+", "", where, flags=re.IGNORECASE).strip().lower()
    if plain in REGIONS or where.lower() in REGIONS:
        return "region", shown, []
    keys: list[str] = []
    whole = name_key(where) or name_key(re.sub(r"^the\s+", "", where, flags=re.IGNORECASE))
    if whole:
        keys = [whole]
    else:
        pieces = [piece for piece in _SPLIT.split(where) if piece.strip()]
        found = [_one_key(piece) for piece in pieces]
        head, _, tail = where.rpartition(",")
        parts = [piece.split() for piece in head.split(",") if piece.strip()]
        if pieces and all(found):
            keys = list(dict.fromkeys(found))
        elif parts and all(part[-1].lower() in _PART_WORDS for part in parts) and _one_key(tail):
            keys = [_one_key(tail)]          # "Guangdong Province, X" or "A and B Provinces, X": a part of X
        else:
            single = _one_key(where)         # "Ituri and Nord-Kivu Provinces of X": a part of X
            keys = [single] if single else []
    keys = [key for key in keys if _KEY.match(key)]
    if not keys:
        return "unplaced", shown, []
    return ("country" if len(keys) == 1 else "countries"), shown, keys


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
    scope, where, keys = where_of(core["title"])
    placed = [key for key in keys if key in labels]
    if keys and not placed:
        scope = "unplaced"
    notice_id = f"h:{source_id}:{core['slug']}"
    words = agency.levels.get(core["level"], "")
    names = country_names()
    symbols = []
    for key in placed:
        lon, lat = labels[key]
        name = names.get(key) or key
        symbols.append(hazard(
            source_id, f"{core['slug']}.{key}", "outbreak", title=_short(core["title"], SYMBOL_TITLE_MOST),
            title_most=SYMBOL_TITLE_MOST, severity=1, lat=lat, lon=lon, time=core["time"], place=name,
            facts=[(f"{agency.name} level", f"Level {core['level']}: {words}")], link=core["link"], credit=credit,
            credit_link=credit_link, notice=notice_id, level=core["level"], agency=agency.id))
    notice = {
        "id": notice_id, "source_id": source_id, "agency": agency.id, "agency_name": agency.name,
        "level": core["level"], "levels": len(agency.levels), "level_words": words,
        "title": core["title"], "summary": core["summary"], "time": core["time"],
        "scope": scope, "where": where, "countries": placed,
        "named": list(core["named"]), "named_more": core["named_more"],
        "symbols": [record["id"] for record in symbols],
        "site": urlsplit(core["link"]).hostname, "credit": credit, "credit_link": credit_link,
        "link": core["link"],
    }
    return notice, symbols


def read(body: bytes, labels: dict, source_id: str = "cdc-notices", hosts=HOSTS, credit: str = CREDIT,
         credit_link: str | None = NOTICES_PAGE, agency: Agency = CDC_AGENCY) -> tuple[dict, dict, dict]:
    """(notices by id, symbols by id, counts) of one answer. Raises SourceError when it is not the feed.
    One item that cannot be read leaves the others alone."""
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
    return place_all(list(cores.values()), labels, source_id, credit, credit_link, unreadable, agency)


def place_all(cores: list[dict], labels: dict, source_id: str, credit: str = CREDIT,
              credit_link: str | None = NOTICES_PAGE, unreadable: int = 0,
              agency: Agency = CDC_AGENCY) -> tuple[dict, dict, dict]:
    """The notices placed, the newest first (NOTICES_MOST at most, SYMBOLS_MOST symbols at most)."""
    cores = sorted(cores, key=lambda core: (-core["time"], -core["level"], core["slug"]))[:NOTICES_MOST]
    notices: dict[str, dict] = {}
    symbols: dict[str, dict] = {}
    counts = {"notices": 0, "list_only": 0, "unplaced": 0, "unreadable": unreadable}
    for core in cores:
        notice, own = finish(core, labels, source_id, credit, credit_link, agency)
        room = SYMBOLS_MOST - len(symbols)
        if len(own) > room:
            own = own[:max(0, room)]
            notice["symbols"] = [record["id"] for record in own]
            notice["countries"] = [record["id"].rsplit(".", 1)[1] for record in own]
            if not own:
                notice["scope"] = "unplaced"
        notices[notice["id"]] = notice
        symbols.update({record["id"]: record for record in own})
        counts["notices"] += 1
        if notice["scope"] in ("world", "region"):
            counts["list_only"] += 1
        elif notice["scope"] == "unplaced":
            counts["unplaced"] += 1
    return notices, symbols, counts


def remark_of(counts: dict, outlines_missing: bool = False) -> str:
    """The line Settings shows under the source although it answered."""
    if outlines_missing:
        return "Country outlines could not be read: outbreaks are in the list only"
    parts = []
    if counts.get("list_only"):
        number = counts["list_only"]
        parts.append(f"{number} {'notice is' if number == 1 else 'notices are'} in the Outbreaks list only "
                     "(worldwide or a region)")
    if counts.get("unplaced"):
        parts.append(f"{counts['unplaced']} could not be placed")
    if counts.get("unreadable"):
        parts.append(f"{counts['unreadable']} could not be read")
    return "; ".join(parts)


# ---------------------------------------------------------------- the kept file

def _core_ok(record, hosts, levels: dict = LEVELS) -> dict | None:
    """One notice of the kept file, checked again as if it had just been read; None if anything is wrong."""
    if not isinstance(record, dict):
        return None
    link = link_ok(record.get("link"), hosts)
    path = _PATH.match(urlsplit(link).path) if link else None
    slug, level, when = record.get("slug"), record.get("level"), record.get("time")
    if path is None or slug != path.group(2) or not isinstance(slug, str) or not _ID_TAIL.match(slug):
        return None
    if type(level) is not int or level not in levels:
        return None
    if not isinstance(when, (int, float)) or isinstance(when, bool) or not FIRST_YEAR <= when < LAST_YEAR:
        return None
    title, summary = text(record.get("title"), TITLE_MOST), record.get("summary")
    named, more = record.get("named"), record.get("named_more")
    if not title or not isinstance(summary, str) or len(summary) > SUMMARY_MOST + 3:
        return None
    if not isinstance(named, list) or len(named) > NAMED_MOST or not all(isinstance(name, str) for name in named):
        return None
    if type(more) is not int or more < 0:
        return None
    return {"slug": slug, "level": level, "title": title, "summary": text(summary, SUMMARY_MOST + 3) or "",
            "time": float(when), "named": [text(name, 200) or "" for name in named if text(name, 200)],
            "named_more": more, "link": link}


# ---------------------------------------------------------------- the source

class CdcNotices(HazardSource):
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

    def __init__(self, folder: Path | None = None, outlines=None):
        super().__init__()
        self.folder = folder                # where the last good list is kept (None: nowhere)
        self.outlines = outlines            # async () -> CountryShapes: the outlines of "Countries"
        self.notices: dict[str, dict] = {}  # id -> NOTICE (with its link, which stays in the engine)
        self._cores: list[dict] = []
        self._sha: str | None = None
        self._etag: str | None = None
        self._modified: str | None = None
        self._labels: dict | None = None
        self._outlines_missing = False
        self._prepared = False
        self.counts: dict = {}
        self.reads = 0                      # answers read (parsed), for the tests

    # -- the outlines

    async def labels(self) -> dict:
        """Every country's label point, (lon, lat) by key, with OVERSEAS; read once. {} when the outlines
        cannot be had (and tried again next time)."""
        if self._labels is not None:
            return self._labels
        shapes = None
        if self.outlines is not None:
            try:
                shapes = await self.outlines()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("the country outlines could not be read for the outbreaks")
                shapes = None
        if shapes is None or not getattr(shapes, "by_key", None):
            self._outlines_missing = True
            return {}
        found = {key: tuple(country["label"]) for key, country in shapes.by_key.items()
                 if _KEY.match(key) and isinstance(country.get("label"), list) and len(country["label"]) == 2}
        for key, point in OVERSEAS.items():
            found.setdefault(key, point)
        self._labels = found
        self._outlines_missing = False
        return found

    # -- the kept file

    def _file(self) -> Path | None:
        return self.folder / f"{self.id}.json" if self.folder is not None else None

    def _read_kept(self, now: float) -> dict | None:
        path = self._file()
        if path is None:
            return None
        try:
            if not path.is_file():
                return None
            if path.stat().st_size > KEEP_MOST_BYTES:
                log.warning("the kept outbreaks file is too big: not used")
                return None
            kept = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log.warning("the kept outbreaks file cannot be read: %s", type(error).__name__)
            return None
        read_at = kept.get("read") if isinstance(kept, dict) else None
        if (not isinstance(kept, dict) or kept.get("format") != KEEP_FORMAT or not isinstance(kept.get("notices"), list)
                or not isinstance(read_at, (int, float)) or isinstance(read_at, bool) or read_at > now + 300
                or read_at < FIRST_YEAR):
            log.warning("the kept outbreaks file is not one this version reads: not used")
            return None
        cores = [core for core in (_core_ok(record, self.page_hosts, self.agency.levels)
                                   for record in kept["notices"][:NOTICES_MOST])
                 if core is not None]
        if len(cores) != len(kept["notices"][:NOTICES_MOST]):
            log.warning("the kept outbreaks file holds notices that cannot be used: they are left out")
        validators = {name: kept.get(name) if isinstance(kept.get(name), str) and len(kept.get(name)) <= 200 else None
                      for name in ("etag", "modified")}
        sha = kept.get("sha256") if isinstance(kept.get("sha256"), str) and len(kept.get("sha256")) == 64 else None
        return {"read": float(read_at), "cores": cores, "sha": sha, **validators}

    def _keep(self, now: float) -> None:
        """The notices as read (never the answer), for the next start: written beside and swapped."""
        path = self._file()
        if path is None:
            return
        body = {"format": KEEP_FORMAT, "read": now, "sha256": self._sha, "etag": self._etag,
                "modified": self._modified, "notices": self._cores}
        data = json.dumps(body, separators=(",", ":"))
        if len(data.encode("utf-8")) > KEEP_MOST_BYTES:
            log.warning("the outbreaks are too many to keep")
            return
        draft = path.with_suffix(".json.tmp")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            draft.write_text(data, encoding="utf-8")
            os.replace(draft, path)
        except OSError as error:
            log.warning("the outbreaks could not be kept: %s", type(error).__name__)
            try:
                draft.unlink()
            except OSError:
                pass

    async def prepare(self, now: float) -> bool:
        """Once, as the layer first comes on: the list kept at the last start, if there is one, on show at
        once. Under 6 hours old it counts as this round's answer (nothing is asked before the 6 hours are
        up); older, it is shown and asked for straight away. True when it took something."""
        if self._prepared:
            return False
        self._prepared = True
        try:
            kept = await asyncio.to_thread(self._read_kept, now)
            if not kept or not kept["cores"]:
                return False
            labels = await self.labels()
        except asyncio.CancelledError:
            self._prepared = False          # the layer went off meanwhile: read again next time
            raise
        self._take(kept["cores"], labels)
        self._sha, self._etag, self._modified = kept["sha"], kept["etag"], kept["modified"]
        if now - kept["read"] < self.period:
            self.answered = kept["read"]
            self.next_at = kept["read"] + self.period
        else:
            # Shown now; asked for at once (a failure then says "stale").
            self.answered = kept["read"]
            self.next_at = 0.0
        return True

    # -- a round

    def _take(self, cores: list[dict], labels: dict, unreadable: int = 0) -> None:
        notices, symbols, counts = place_all(cores, labels, self.id, self.notice_credit, self.notice_credit_link,
                                             unreadable, self.agency)
        self._cores = cores
        self.notices = notices
        self.items = symbols
        self.remark = remark_of(counts, self._outlines_missing)
        self.counts = counts

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   accept="application/rss+xml, application/xml;q=0.9, */*;q=0.1",
                                   max_bytes=self.max_bytes)
        # What to send back next time: CDC's validators, if it ever gives them; else its answer's own Date, to
        # which it answers 304 as If-Modified-Since while the feed is unchanged. Taken only once the round is good.
        etag, modified = self._etag, self._modified
        if answer.etag or answer.modified:
            etag, modified = answer.etag, answer.modified
        elif answer.changed and answer.date:
            modified = answer.date
        placed_before = self._labels is not None
        sha = hashlib.sha256(answer.body).hexdigest() if answer.changed else self._sha
        if not answer.changed or (sha == self._sha and self.notices and placed_before):
            # Nothing new (a 304, or the same answer: nothing to read again). The notices stay; the time read
            # is kept on disk again, so that a start within 6 hours of this round asks nothing.
            if not placed_before:
                await self._replace(self._cores, now)
            self._etag, self._modified = etag, modified
            await asyncio.to_thread(self._keep, now)
            return
        labels = await self.labels()
        notices, symbols, counts = await asyncio.to_thread(read, answer.body, labels, self.id, self.page_hosts,
                                                            self.notice_credit, self.notice_credit_link, self.agency)
        self.reads += 1
        if counts["unreadable"] and not notices:
            # The feed, but not one of its notices could be read (CDC changed its shape): the last good list stays
            # on show and on disk, the source says "stale", and the answer is read again next round.
            raise SourceError("none of its notices could be read")
        self._etag, self._modified = etag, modified
        cores = [self._core_of(notice) for notice in notices.values()]
        self._cores, self.notices, self.items = cores, notices, symbols
        self.counts = counts
        self.remark = remark_of(counts, self._outlines_missing)
        self._sha = sha
        if counts["unreadable"]:
            log.info("CDC notices: %d item(s) could not be read", counts["unreadable"])
        await asyncio.to_thread(self._keep, now)

    async def _replace(self, cores: list[dict], now: float) -> None:
        """Place what is held again (the outlines came after an earlier round)."""
        labels = await self.labels()
        if labels:
            self._take(cores, labels)

    @staticmethod
    def _core_of(notice: dict) -> dict:
        return {"slug": notice["id"].split(":", 2)[2], "level": notice["level"], "title": notice["title"],
                "summary": notice["summary"], "time": notice["time"], "named": notice["named"],
                "named_more": notice["named_more"], "link": notice["link"]}

    def failed(self, error, now: float) -> float:
        """A failed round: 15 minutes, 30 minutes, 1, 2 and 4 hours, then every 6 hours; as long as a 429
        or a 503 asked, if longer."""
        self.failures += 1
        pause = BACKOFF[self.failures - 1] if self.failures <= len(BACKOFF) else self.period
        pause = min(pause, self.period)
        if isinstance(error, Busy):
            pause = max(pause, error.retry_after)
        self.next_at = now + pause
        self.problem = str(error)
        return pause


def public_notice(record: dict) -> dict:
    """The NOTICE as sent: without the address the open route opens."""
    return public(record)
