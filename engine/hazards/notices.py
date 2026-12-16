"""What every agency's disease outbreak notices share (docs/ARCHITECTURE.md,
"Disease outbreaks"): where a notice is, its symbols at the countries'
label points, the NOTICE sent to the window, the kept last good list, the
pacing, and the round itself. Each agency's reader is a NoticeSource that
says only how its own answer is read:

    engine/hazards/cdc.py   CDC's travel health notices (levels 1 to 4)
    engine/hazards/thp.py   TravelHealthPro's outbreak reports (the UK; no levels)
    engine/hazards/who.py   WHO's Disease Outbreak News (no levels; off at start)

A notice of an agency that gives no levels has the level None, `levels` 0
and no level words: nothing is ever mapped onto another agency's levels.

CDC's feed lists the notices in force. TravelHealthPro's and WHO's are
dated reports: one shows while it is in its agency's latest answer and is at
most REPORT_DAYS old, and an agency's reports of the same disease for the
same place are folded into the newest one (`fold`).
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
from .base import HazardSource, hazard, link_ok, text
from .diseases import disease_key, disease_of

log = logging.getLogger(__name__)

PERIOD = 6 * 3600.0
BACKOFF = (900.0, 1800.0, 3600.0, 7200.0, 14400.0)     # after 1, 2, 3 ... failures in a row; then PERIOD
KEEP_FORMAT = 1
KEEP_MOST_BYTES = 512 * 1024
NOTICES_MOST = 150                  # notices held by one source, at most (the newest)
SYMBOLS_MOST = 300                  # symbols of all one source's notices, at most (under SOURCE_MOST)
TITLE_MOST = 200
SYMBOL_TITLE_MOST = 120             # a symbol's title (the hover card): cut at a word, with "...", if longer
SUMMARY_MOST = 300
NAMED_MOST = 80
NAMED_CHARS_MOST = 1200
WHERE_MOST = 160
REPORT_DAYS = 90                    # a dated report (UK, WHO) shows at most this many days
FIRST_YEAR, LAST_YEAR = 946684800.0, 4133980800.0     # 2000-01-01 .. 2101-01-01
DAY = 86400.0


@dataclass(frozen=True)
class Agency:
    """Whose notices they are: its id, its short name ("CDC"), and its own words for each of its levels
    ({}: it gives no levels)."""
    id: str
    name: str
    levels: dict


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
# WHO's own six regions, with or without "WHO " before them ("WHO African Region", "Region of the Americas"):
# in the list only.
_WHO_REGION = re.compile(r"^(?:WHO\s+)?(?:(?:African|Eastern\s+Mediterranean|European|South-East\s+Asia|Western\s+Pacific)"
                         r"\s+Region|Region\s+of\s+the\s+Americas)$", re.IGNORECASE)
# The whole where-part of a notice for the whole world.
WORLD_WORDS = frozenset({"global", "global situation", "worldwide", "multi-country", "multi country"})
# The names of places the built-in country names leave out, for a symbol's place words.
_EXTRA_NAMES = {"XK": "Kosovo"}
# The last word before " of " in a notice for a part of a country ("Ituri Province of ...", "parts of ...",
# "Kingdom of ...").
_PART_WORDS = frozenset({
    "republic", "province", "provinces", "region", "regions", "state", "states", "district", "districts",
    "county", "counties", "department", "departments", "island", "islands", "governorate", "governorates",
    "prefecture", "prefectures", "area", "areas", "part", "parts", "kingdom",
})
# A part named in brackets after its country's name that lies inside that country's main outline. Any other
# "X (Y)" whose X is not a country stays unplaced: "Madeira (Portugal)" would land on the mainland.
PARTS = {"borneo (malaysia)": "MY", "borneo (indonesia)": "ID", "tibet (china)": "CN"}
_BRACKETS = re.compile(r"^(.+?)\s*\(([^()]+)\)$")
_SAINT = re.compile(r"^St\.?\s+", re.IGNORECASE)

_SENTENCE_END = re.compile(r"[.!?](?=\s|$)")
_COUNTRY_LIST = re.compile(r"Country\s+List\s*:", re.IGNORECASE)
_SPLIT = re.compile(r",\s+and\s+|,\s+|\s+and\s+")
_KEY = re.compile(r"^[A-Z]{2}$")


# ---------------------------------------------------------------- words

def summary_of(words: str) -> str:
    """The agency's words (before a first "Country List"), at most SUMMARY_MOST characters: cut at the last end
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


def short(words: str, most: int) -> str:
    """`words` at most `most` characters: when longer, cut at a word, with "..."."""
    if len(words) <= most:
        return words
    cut = words[:most - 3]
    space = cut.rfind(" ")
    return (cut[:space] if space > most // 2 else cut).rstrip(" ,;:") + "..."


# ---------------------------------------------------------------- where

def one_key(words: str) -> str | None:
    """A country's key from one name; "(the) Republic of X", "parts of X", "Y Provinces of X", "Kingdom of X":
    X's; "X (Y)": X's (or a part in PARTS); "St X": "Saint X"'s. Each a fixed rewrite: none guesses."""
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
    bracketed = _BRACKETS.match(words)
    if bracketed:
        key = PARTS.get(" ".join(words.lower().split())) or name_key(bracketed.group(1))
        if key:
            return key
    if _SAINT.match(words):
        key = name_key(_SAINT.sub("Saint ", words))
        if key:
            return key
    return None


def place_words(where: str) -> tuple[str, str, list[str]]:
    """(scope, shown, keys) of the words that say where a notice is: scope "world", "region", "country",
    "countries" or "unplaced"; shown in the agency's words (its first letter in capitals); keys the countries
    named, in their order."""
    where = " ".join(where.split())
    if not where:
        return "unplaced", "", []
    shown = (where[:1].upper() + where[1:])[:WHERE_MOST]
    plain = re.sub(r"^the\s+", "", where, flags=re.IGNORECASE).strip().lower()
    if plain in WORLD_WORDS:
        return "world", "Worldwide", []
    if plain in REGIONS or where.lower() in REGIONS or _WHO_REGION.match(where):
        return "region", shown, []
    keys: list[str] = []
    whole = name_key(where) or name_key(re.sub(r"^the\s+", "", where, flags=re.IGNORECASE))
    if whole:
        keys = [whole]
    else:
        pieces = [piece for piece in _SPLIT.split(where) if piece.strip()]
        found = [one_key(piece) for piece in pieces]
        head, _, tail = where.rpartition(",")
        parts = [piece.split() for piece in head.split(",") if piece.strip()]
        if pieces and all(found):
            keys = list(dict.fromkeys(found))
        elif parts and all(part[-1].lower() in _PART_WORDS for part in parts) and one_key(tail):
            keys = [one_key(tail)]          # "Guangdong Province, X" or "A and B Provinces, X": a part of X
        else:
            single = one_key(where)         # "Ituri and Nord-Kivu Provinces of X": a part of X; "St Kitts and Nevis"
            keys = [single] if single else []
    keys = [key for key in keys if _KEY.match(key)]
    if not keys:
        return "unplaced", shown, []
    return ("country" if len(keys) == 1 else "countries"), shown, keys


def where_of(title: str) -> tuple[str, str, list[str]]:
    """(scope, where, keys) of a CDC title (without its level): "Global ..." is worldwide; else the words after
    its last " in " (a title without " in " said nothing of where: unplaced, never "Worldwide")."""
    if title.lower().startswith("global "):
        return "world", "Worldwide", []
    if " in " not in title:
        return "unplaced", "", []
    return place_words(title.rsplit(" in ", 1)[1].strip())


def where_after_in(title: str) -> tuple[str, str, list[str]]:
    """(scope, where, keys) of a title "<disease> in <where>" (TravelHealthPro's): no " in ", unplaced."""
    if " in " not in title:
        return "unplaced", "", []
    return place_words(title.rsplit(" in ", 1)[1].strip())


def named_keys(names) -> list[str]:
    """The country keys of an agency's own list of names (never placed: for the country card)."""
    keys: list[str] = []
    for name in names:
        key = one_key(name.split(",")[0]) if isinstance(name, str) else None
        if key and _KEY.match(key) and key not in keys:
            keys.append(key)
        if len(keys) >= NAMED_MOST:
            break
    return keys


# ---------------------------------------------------------------- placing

def finish(core: dict, labels: dict, source_id: str, credit: str, credit_link: str | None, agency: Agency,
           where=where_of, style: str = "cdc", cite: bool = False) -> tuple[dict, list[dict]]:
    """(the NOTICE, its symbols): where it is, from its title (`where`), placed with `labels` (key -> (lon,
    lat)); whose it is, with its own level words (none when the agency gives no levels), from `agency`; its
    disease (the agency's own words, `style`); `cite`: the address of its page is cited on its card (WHO)."""
    scope, shown, keys = where(core["title"])
    placed = [key for key in keys if key in labels]
    if keys and not placed:
        scope = "unplaced"
    notice_id = f"h:{source_id}:{core['slug']}"
    level = core["level"] if agency.levels else None
    words = agency.levels.get(level, "") if level is not None else ""
    fact = (f"{agency.name} level", f"Level {level}: {words}") if level is not None else (agency.name, "Gives no level")
    disease = disease_of(style, core["title"])
    names = country_names()
    symbols = []
    for key in placed:
        lon, lat = labels[key]
        symbol = hazard(
            source_id, f"{core['slug']}.{key}", "outbreak", title=short(core["title"], SYMBOL_TITLE_MOST),
            title_most=SYMBOL_TITLE_MOST, severity=1, lat=lat, lon=lon, time=core["time"],
            place=names.get(key) or _EXTRA_NAMES.get(key, key), facts=[fact], link=core["link"], credit=credit, credit_link=credit_link,
            notice=notice_id, level=level, agency=agency.id)
        symbol["also"] = []
        symbols.append(symbol)
    notice = {
        "id": notice_id, "source_id": source_id, "agency": agency.id, "agency_name": agency.name,
        "level": level, "levels": len(agency.levels), "level_words": words,
        "title": core["title"], "summary": core["summary"], "time": core["time"],
        "scope": scope, "where": shown, "countries": placed,
        "named": list(core["named"]), "named_more": core["named_more"],
        "named_keys": named_keys(core["named"]),
        "disease": disease, "disease_key": disease_key(disease),
        "cite": core["link"] if cite else None,
        "symbols": [record["id"] for record in symbols],
        "site": urlsplit(core["link"]).hostname, "credit": credit, "credit_link": credit_link,
        "link": core["link"],
    }
    return notice, symbols


def place_all(cores: list[dict], labels: dict, source_id: str, credit: str, credit_link: str | None,
              agency: Agency, unreadable: int = 0, where=where_of, style: str = "cdc", cite: bool = False,
              now: float | None = None, report_days: float | None = None,
              fold: bool = False) -> tuple[dict, dict, dict]:
    """The notices placed, the newest first (NOTICES_MOST at most, SYMBOLS_MOST symbols at most). With
    `report_days` (and `now`), a report older than that is left out (counted "older"); with `fold`, an agency's
    reports of the same disease for the same place are folded into the newest one (counted "folded")."""
    counts = {"notices": 0, "list_only": 0, "unplaced": 0, "unreadable": unreadable}
    if fold:
        counts["folded"] = 0
    if report_days is not None:
        counts["older"] = 0
    if report_days is not None and now is not None:
        fresh = [core for core in cores if now - core["time"] <= report_days * DAY]
        counts["older"] = len(cores) - len(fresh)
        cores = fresh
    cores = sorted(cores, key=lambda core: (-core["time"], -(core["level"] or 0), core["slug"]))
    finished = [finish(core, labels, source_id, credit, credit_link, agency, where, style, cite) for core in cores]
    if fold:
        kept, seen = [], set()
        for notice, own in finished:            # the newest first: the first of each is kept
            place = tuple(notice["countries"]) if notice["countries"] else notice["where"].lower()
            same = (notice["disease_key"], place) if notice["disease_key"] else None
            if same is not None and same in seen:
                counts["folded"] += 1
                continue
            if same is not None:
                seen.add(same)
            kept.append((notice, own))
        finished = kept
    notices: dict[str, dict] = {}
    symbols: dict[str, dict] = {}
    for notice, own in finished[:NOTICES_MOST]:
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


def remark_of(counts: dict, outlines_missing: bool = False, word: str = "notice") -> str:
    """The line Settings shows under the source although it answered."""
    if outlines_missing:
        return "Country outlines could not be read: outbreaks are in the list only"
    parts = []
    if counts.get("list_only"):
        number = counts["list_only"]
        parts.append(f"{number} {word + ' is' if number == 1 else word + 's are'} in the Outbreaks list only "
                     "(worldwide or a region)")
    if counts.get("unplaced"):
        parts.append(f"{counts['unplaced']} could not be placed")
    if counts.get("unreadable"):
        parts.append(f"{counts['unreadable']} could not be read")
    return "; ".join(parts)


def sha_of(cores: list[dict]) -> str:
    """The SHA-256 of what an answer said (its parsed notices), whatever else in its body changes."""
    ordered = sorted(cores, key=lambda core: core["slug"])
    return hashlib.sha256(json.dumps(ordered, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def kept_common(record, hosts) -> dict | None:
    """The parts of a kept notice every agency shares, checked as if just read; None if anything is wrong."""
    if not isinstance(record, dict):
        return None
    link = link_ok(record.get("link"), hosts)
    slug, when = record.get("slug"), record.get("time")
    if link is None or not isinstance(slug, str):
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
    return {"slug": slug, "level": record.get("level"), "title": title,
            "summary": text(summary, SUMMARY_MOST + 3) or "", "time": float(when),
            "named": [text(name, 200) or "" for name in named if text(name, 200)], "named_more": more, "link": link}


# ---------------------------------------------------------------- the source

class NoticeSource(HazardSource):
    """An agency's notices: asked every 6 hours at most, the last good list kept on disk. A reader says how
    its answer is read (`parse`), how a kept notice is checked (`core_ok`), where a title points (`where`) and
    how its disease words are taken (`style`)."""
    page_hosts: tuple[str, ...] = ()        # where a notice's own page may be
    period = PERIOD
    url = ""
    max_bytes = 512 * 1024
    accept = "application/rss+xml, application/xml;q=0.9, */*;q=0.1"
    notice_credit, notice_credit_link = "", None
    agency: Agency
    licence: str | None = None
    licence_link: str | None = None
    style = "cdc"                           # how its disease words are taken (diseases.disease_of)
    cite = False                            # the address of a notice's page is cited on its card (WHO)
    report_days: float | None = None        # dated reports: shown at most this many days
    fold = False                            # an agency's reports of one disease for one place: the newest only
    word = "notice"                         # "notice" or "report", in the remark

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
        self._placed_at: float | None = None
        self.counts: dict = {}
        self.reads = 0                      # answers taken (read and placed), for the tests

    # -- what each reader says

    def parse(self, body: bytes) -> tuple[list[dict], int]:
        """(the cores read, how many items could not be read). Raises SourceError when it is not the answer."""
        raise NotImplementedError

    def core_ok(self, record) -> dict | None:
        """One notice of the kept file, checked again as if it had just been read."""
        raise NotImplementedError

    def where(self, title: str) -> tuple[str, str, list[str]]:
        return where_of(title)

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

    # -- placing

    def place(self, cores: list[dict], labels: dict, unreadable: int = 0, now: float | None = None):
        return place_all(cores, labels, self.id, self.notice_credit, self.notice_credit_link, self.agency,
                         unreadable, self.where, self.style, self.cite, now, self.report_days, self.fold)

    def _take(self, cores: list[dict], labels: dict, unreadable: int = 0, now: float | None = None) -> None:
        notices, symbols, counts = self.place(cores, labels, unreadable, now)
        self._cores = cores
        self.notices = notices
        self.items = symbols
        self.remark = remark_of(counts, self._outlines_missing, self.word)
        self.counts = counts
        self._placed_at = now

    def _aged(self, now: float) -> bool:
        """A held report has grown too old since it was placed (it then leaves the list)."""
        if self.report_days is None:
            return False
        return any(now - notice["time"] > self.report_days * DAY for notice in self.notices.values())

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
                log.warning("the kept outbreaks file %s is too big: not used", self.id)
                return None
            kept = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log.warning("the kept outbreaks file %s cannot be read: %s", self.id, type(error).__name__)
            return None
        read_at = kept.get("read") if isinstance(kept, dict) else None
        if (not isinstance(kept, dict) or kept.get("format") != KEEP_FORMAT or not isinstance(kept.get("notices"), list)
                or not isinstance(read_at, (int, float)) or isinstance(read_at, bool) or read_at > now + 300
                or read_at < FIRST_YEAR):
            log.warning("the kept outbreaks file %s is not one this version reads: not used", self.id)
            return None
        cores = [core for core in (self.core_ok(record) for record in kept["notices"][:NOTICES_MOST])
                 if core is not None]
        if len(cores) != len(kept["notices"][:NOTICES_MOST]):
            log.warning("the kept outbreaks file %s holds notices that cannot be used: they are left out", self.id)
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
            log.warning("the outbreaks of %s are too many to keep", self.id)
            return
        draft = path.with_suffix(".json.tmp")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            draft.write_text(data, encoding="utf-8")
            os.replace(draft, path)
        except OSError as error:
            log.warning("the outbreaks of %s could not be kept: %s", self.id, type(error).__name__)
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
        self._take(kept["cores"], labels, 0, now)
        self._sha, self._etag, self._modified = kept["sha"], kept["etag"], kept["modified"]
        self.answered = kept["read"]
        # Under 6 hours old: this round's answer. Older: shown now, asked for at once (a failure then says "stale").
        self.next_at = kept["read"] + self.period if now - kept["read"] < self.period else 0.0
        return True

    # -- a round

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   accept=self.accept, max_bytes=self.max_bytes)
        # What to send back next time: the agency's validators, if it ever gives them; else its answer's own
        # Date as If-Modified-Since (CDC answers 304 to it; others ignore it). Taken only once the round is good.
        etag, modified = self._etag, self._modified
        if answer.etag or answer.modified:
            etag, modified = answer.etag, answer.modified
        elif answer.changed and answer.date:
            modified = answer.date
        if not answer.changed:
            await self._same(now, etag, modified)
            return
        await self.take_body(answer.body, now, etag, modified)

    async def take_body(self, body: bytes, now: float, etag: str | None = None, modified: str | None = None) -> None:
        """Read an answer; place it unless what it says is what was placed last time."""
        cores, unreadable = self.parse(body) if self.folder is None else await asyncio.to_thread(self.parse, body)
        if unreadable and not cores:
            # The answer, but not one of its notices could be read (the agency changed its shape): the last good
            # list stays on show and on disk, the source says "stale", and the answer is read again next round.
            self.reads += 1
            raise SourceError("none of its notices could be read")
        sha = sha_of(cores)
        if sha == self._sha and self.notices and self._labels is not None:
            # The same notices (the body may differ: a build time): nothing to place again.
            await self._same(now, etag, modified)
            return
        labels = await self.labels()
        self.reads += 1
        self._take(cores, labels, unreadable, now)
        self._etag, self._modified, self._sha = etag, modified, sha
        if unreadable:
            log.info("%s: %d item(s) could not be read", self.id, unreadable)
        if self.folder is not None:
            await asyncio.to_thread(self._keep, now)

    async def _same(self, now: float, etag, modified) -> None:
        """Nothing new (a 304, or the same notices). They stay (placed again if the outlines came only now or a
        report grew too old); the time read is kept on disk again, so a start within 6 hours asks nothing."""
        if self._labels is None or self._aged(now):
            labels = await self.labels()
            if labels or self._aged(now):
                self._take(self._cores, labels, self.counts.get("unreadable", 0), now)
        self._etag, self._modified = etag, modified
        if self.folder is not None:
            await asyncio.to_thread(self._keep, now)

    @staticmethod
    def _core_of(notice: dict) -> dict:
        return {"slug": notice["id"].split(":", 2)[2], "level": notice["level"], "title": notice["title"],
                "summary": notice["summary"], "time": notice["time"], "named": notice["named"],
                "named_more": notice["named_more"], "link": notice["link"]}

    def failed(self, error, now: float) -> float:
        """A failed round: 15 minutes, 30 minutes, 1, 2 and 4 hours, then every 6 hours; as long as a 429
        or a 503 asked, if longer (6 hours at most)."""
        self.failures += 1
        pause = BACKOFF[self.failures - 1] if self.failures <= len(BACKOFF) else self.period
        pause = min(pause, self.period)
        if isinstance(error, Busy):
            pause = max(pause, min(error.retry_after, self.period))
        self.next_at = now + pause
        self.problem = str(error)
        # A report that has grown too old while the agency cannot be reached leaves the list all the same.
        if self._aged(now) and self._labels is not None:
            self._take(self._cores, self._labels, self.counts.get("unreadable", 0), now)
        return pause
