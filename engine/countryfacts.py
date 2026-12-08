"""A country's description and key facts, for its card (docs/ARCHITECTURE.md, "Countries", "The card").

    facts = make_country_facts("live", data_home() / "countries")
    facts.about("KE", "Kenya")          # what is kept on this PC now; a fetch starts if none is, or it is old
    facts.page_of("KE")                 # the article's address, for POST /api/open {"country": "wikipedia:KE"}
    await facts.stop()

Where it comes from: the English Wikipedia article of the country, the
ordinary page `https://en.wikipedia.org/wiki/<Title>` (CC BY-SA 4.0). Its
first paragraphs are the description, as plain text; its infobox (the table
beside the lead) gives the capital, the population with its year, the
currency and the languages. One request per country, two when the name
leads to a list of meanings ("Georgia": then "Georgia (country)").

Why the article page and not Wikipedia's or Wikidata's programming
interfaces: the robots files of en.wikipedia.org and www.wikidata.org
disallow `/api/` and `/w/` to every program, and Wikimedia's robot policy
says to honour every line of them; the same policy names the article pages
(`/wiki/Article_name`, no query) as the cached, preferred way for a program
to read a page. Checked on 8 December 2026 (docs/KNOWN-ISSUES.md, "Countries: the card").

The rules this file keeps:

  * Asked only when a country's card opens, for a country with nothing kept
    on this PC or with a copy older than KEEP_DAYS. Nothing here runs by itself.
  * One request at a time, never two within GAP_SECONDS, at most PER_MINUTE a
    minute and PER_DAY a day (counted while the engine runs: a new start
    counts afresh); a redirect followed is a request like any other, counted
    and spaced. A pause after a failure (doubling from FIRST_PAUSE), and after
    "slow down" (429, 503) as long as it says. A country whose fetch failed is
    not asked again for RETRY_SECONDS; one not asked because of a pause or a
    ceiling, until it ends (and the card says why, in the pause's own words).
  * A page that answers but gives no words (its layout changed, say) is a
    failure, not "no article": a copy kept stays, and it is asked again later.
  * The app's name and the project's public address (engine.user_agent(with_address=True)),
    as Wikimedia's User-Agent policy asks; gzip; no cookie; never a browser's name.
  * What is kept: <data folder>\\countries\\<KEY>.json, a few kB each: the plain
    text, the facts, the article's title, address and revision, and when it was
    read. Never in the repository. A refresh that fails keeps the old copy.
  * Everything the page sends is untrusted: only text comes out (no markup, no
    address but the article's own, rebuilt here), cut to a length.

With --source fake nobody is asked: made-up words for every country, said to
be made up. With --source none nothing is asked and nothing is shown.
"""

import asyncio
import json
import logging
import math
import os
import re
import time
import unicodedata
from collections import deque
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import aiohttp

from . import user_agent
from .cameras.base import Busy, SourceError, get_bytes

log = logging.getLogger(__name__)

ARTICLE_HOST = "en.wikipedia.org"
ARTICLE_BASE = f"https://{ARTICLE_HOST}/wiki/"
LICENCE = "CC BY-SA 4.0"
LICENCE_LINK = "https://creativecommons.org/licenses/by-sa/4.0/"

KEEP_DAYS = 30                      # a kept copy older than this is read again (in the background) when its card opens
GAP_SECONDS = 1.0                   # never two requests closer than this
PER_MINUTE, PER_DAY = 10, 200       # our own ceilings, far under Wikimedia's (fewer than 5 a second)
FIRST_PAUSE = 60.0                  # after a failure; doubles each time
MOST_PAUSE = 30 * 60.0
RETRY_SECONDS = 10 * 60.0           # a country whose fetch failed is asked again only this much later
REQUEST_SECONDS = 20.0
MAX_BYTES = 8 * 1024 * 1024         # an article page after unpacking (the United States: about 3 MB)
QUEUE_MOST = 20                     # countries waiting their turn at most

DESCRIPTION_MOST = 900              # characters of the description, at most
PARAGRAPHS_MOST = 2                 # ... from at most this many paragraphs of the lead
SHORT_MOST = 120                    # the article's short description ("Country in East Africa")
TITLE_MOST = 120
FACT_MOST = 120                     # one fact's words
LANGUAGES_MOST = 6

# The article of a country whose name in the app (engine/data/mid.json, or Natural Earth's name for a place with no
# code) is not the title of its article, or is the title of another (the island of Ireland, the region of Micronesia,
# a list of meanings). Every other country is asked by its name: Wikipedia answers a name that is another way of
# writing a title (Czech Republic, Côte d'Ivoire, Macao) with the article itself.
TITLES = {
    "CG": "Republic of the Congo", "FM": "Federated States of Micronesia", "GE": "Georgia (country)",
    "IE": "Republic of Ireland", "MF": "Collectivity of Saint Martin", "PS": "State of Palestine",
    "A3:CYN": "Northern Cyprus", "A3:KAS": "Siachen Glacier", "A3:SOL": "Somaliland",
}

KEY = re.compile(r"^(?:[A-Z]{2}|A3:[A-Z0-9]{3})$")
_SPACES = re.compile(r"\s+")
_JOINERS = "\u200c\u200d"
_YEAR = re.compile(r"\b(1[89][0-9]{2}|20[0-9]{2})\b")
_NUMBER = re.compile(r"[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+(?:\.[0-9]+)?(?:\s*(?:million|billion))?")
_REVISION = re.compile(r'"wgRevisionId":([0-9]{1,12})')
_CANONICAL = re.compile(r'<link rel="canonical" href="https://en\.wikipedia\.org/wiki/([^"#?]{1,600})"')
_LEFTOVER_BRACKETS = re.compile(r"\[(?:[0-9]{1,3}|[a-z]{1,2}|note [0-9]{1,3}|citation needed|[A-Z][a-z]{0,12} [0-9]{1,3})\]")


# ------------------------------------------------------------------ plain text

def plain(text, limit: int, paragraphs: bool = False) -> str:
    """Text as the card shows it: no markup sign, nothing unseen (control and
    direction marks; the two joiners of Persian and Indian names stay), spaces
    tidied, and cut to `limit` characters on a word ("\u2026" says so). With
    `paragraphs`, a blank line between two paragraphs stays (at most three)."""
    if not isinstance(text, str):
        return ""
    if paragraphs:
        parts = [plain(part, limit) for part in re.split(r"\n\s*\n", text[: limit * 8])[:3]]
        text = "\n\n".join(part for part in parts if part)
        return text if len(text) <= limit else plain(text.replace("\n\n", " "), limit)
    text = text[: limit * 8].replace("<", "").replace(">", "")
    text = "".join(character for character in text
                   if character in _JOINERS or unicodedata.category(character) not in ("Cc", "Cf", "Co", "Cs"))
    text = _SPACES.sub(" ", text).strip()
    if len(text) > limit:
        cut = text[: limit - 1]
        if " " in cut[limit // 2:]:
            cut = cut[: cut.rindex(" ")]
        text = cut.rstrip(" ,;:") + "\u2026"
    return text


def tidy(text: str) -> str:
    """What is left of a paragraph once its footnotes, pronunciations and
    hidden parts are taken out: no space before a comma, no empty brackets."""
    text = _LEFTOVER_BRACKETS.sub("", text)
    text = _SPACES.sub(" ", text)
    for _round in range(3):
        text = re.sub(r"\(\s*[;,:]?\s*\)", "", text)                # "()" and "(; )" left by a pronunciation
        text = re.sub(r"\(\s*[;,]\s*", "(", text)
        text = re.sub(r"\s*[;,]\s*\)", ")", text)
    text = re.sub(r"\s+([,.;:!?)])", r"\1", text)
    text = re.sub(r"\(\s+", "(", text)
    text = re.sub(r",{2,}", ",", text)
    return _SPACES.sub(" ", text).strip()


def shorten(paragraphs: list[str], most: int = DESCRIPTION_MOST) -> tuple[str, bool]:
    """The description: the lead's first paragraphs, at most `most` characters,
    cut after a whole sentence where one fits; and whether anything was left out."""
    kept: list[str] = []
    left_out = len(paragraphs) > PARAGRAPHS_MOST
    for paragraph in paragraphs[:PARAGRAPHS_MOST]:
        room = most - sum(len(one) + 1 for one in kept)
        if room < 80:
            left_out = True
            break
        if len(paragraph) <= room:
            kept.append(paragraph)
            continue
        left_out = True
        cut = paragraph[:room]
        end = max(cut.rfind(". "), cut.rfind(".\u201d "), cut.rfind('." '))
        if end >= 60:
            kept.append(cut[: end + 1])
        elif not kept:
            kept.append(plain(paragraph, room))
        break
    return "\n\n".join(kept), left_out


# ------------------------------------------------------------------ the article

_VOID = frozenset(("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
                   "track", "wbr"))
_SKIP_TAGS = frozenset(("style", "script", "noscript", "figure", "audio", "video", "math", "template", "button"))
# Parts of a page that are not its words: footnote marks, pronunciations, coordinates, edit links, notes about the
# page, and what the page hides itself. ("noexcerpt" is the page's own mark for what an excerpt leaves out.)
_SKIP_CLASSES = frozenset((
    "reference", "mw-ref", "noprint", "noexcerpt", "mw-empty-elt", "IPA", "rt-commentedText", "geo-inline",
    "geo-default", "geo-nondefault", "geo-dms", "geo-dec", "geo", "mw-editsection", "hatnote", "sortkey",
    "mw-cite-backlink", "metadata", "navbar", "error", "reflist", "sr-only", "plainlinks", "ib-country-names",
    "nomobile", "mw-reflink-text", "flagicon",
))
_ROW_BREAKS = frozenset(("br", "li", "p", "div"))


class _Reader(HTMLParser):
    """Walks an article page once: its short description, the paragraphs of
    its lead, and the rows of its first infobox, as plain text."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, bool, str]] = []    # (tag, skips, role)
        self.skipping = 0
        self.content_at = -1                             # depth of the article's own part, once in it
        self.lead_over = False
        self.paragraph: list[str] | None = None
        self.paragraphs: list[str] = []
        self.short: list[str] | None = None
        self.short_text = ""
        self.infobox_at = -1
        self.infobox_done = False
        self.tables_in_lead = 0
        self.row: dict | None = None
        self.cell: list[str] | None = None
        self.rows: list[tuple[str, str]] = []
        self.disambiguation = False

    # -- the walk

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        classes = set((attributes.get("class") or "").split())
        if tag == "meta" and attributes.get("property") == "mw:PageProp/disambiguation":
            self.disambiguation = True
        if "disambigbox" in (attributes.get("id") or "") or "dmbox-disambig" in classes:
            self.disambiguation = True
        if tag in _VOID:
            if tag == "br" and not self.skipping:
                self._text("\n", cells_only=True)
            return
        role = ""
        if "shortdescription" in classes and not self.short_text and self.short is None:
            role = "short"
            self.short = []
        elif self.content_at < 0 and attributes.get("id") == "mw-content-text":
            role = "content"                                # the article itself (not the notices round it)
        style = (attributes.get("style") or "").replace(" ", "").lower()
        skips = role != "short" and (tag in _SKIP_TAGS or bool(classes & _SKIP_CLASSES) or "display:none" in style)
        if tag == "sup" and not classes:
            skips = False                                   # a plain superscript: "km2" stays
        in_content = self.content_at >= 0
        if in_content and not self.lead_over and (tag == "h2" or "mw-heading2" in classes):
            self.lead_over = True
        if in_content and tag == "table" and not skips:
            if self.infobox_at < 0 and not self.infobox_done and "infobox" in classes:
                role = "infobox"
            elif not self.lead_over:
                self.tables_in_lead += 1
        if self.infobox_at >= 0 and not self.skipping and not skips:
            if tag == "tr" and self.row is None:
                role = role or "tr"
                self.row = {"label": [], "value": []}
            elif tag in ("th", "td") and self.row is not None and self.cell is None:
                role = role or tag
                self.cell = self.row["label" if tag == "th" else "value"]
            elif tag in _ROW_BREAKS and self.cell is not None:
                self.cell.append("\n")
        if (tag == "p" and in_content and not self.lead_over and self.paragraph is None and self.tables_in_lead == 0
                and self.infobox_at < 0 and not self.skipping and not skips):
            role = "p"
            self.paragraph = []
        self.stack.append((tag, skips, role))
        if skips:
            self.skipping += 1
        if role == "content":
            self.content_at = len(self.stack)
        elif role == "infobox":
            self.infobox_at = len(self.stack)

    def handle_startendtag(self, tag, attrs):
        if tag in _VOID:
            self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if tag in _VOID or not any(open_tag == tag for open_tag, _skips, _role in self.stack):
            return
        while self.stack:
            open_tag, skips, role = self.stack.pop()
            if skips:
                self.skipping -= 1
            self._close(open_tag, role)
            if open_tag == tag:
                break

    def handle_data(self, data):
        if self.short is not None and self.skipping <= 1:
            self.short.append(data)
        if self.skipping:
            return
        self._text(data)

    # -- what each part collects

    def _text(self, data: str, cells_only: bool = False) -> None:
        if self.cell is not None:
            self.cell.append(data)
        if self.paragraph is not None and not cells_only:
            self.paragraph.append(data)

    def _close(self, tag: str, role: str) -> None:
        depth = len(self.stack) + 1
        if role == "short":
            self.short_text = "".join(self.short or [])
            self.short = None
        elif role == "p" and self.paragraph is not None:
            text = tidy("".join(self.paragraph))
            if len(text) >= 40 and not self.lead_over:
                self.paragraphs.append(text)
            self.paragraph = None
        elif role in ("th", "td"):
            self.cell = None
        elif role == "tr" and self.row is not None:
            self.rows.append(("".join(self.row["label"]), "".join(self.row["value"])))
            self.row = None
            self.cell = None
        elif role == "infobox":
            self.infobox_at = -1
            self.infobox_done = True
            self.row = self.cell = None
        elif tag == "table" and self.content_at >= 0 and not self.lead_over and self.tables_in_lead and role == "":
            self.tables_in_lead -= 1
        if role == "content" or depth == self.content_at:
            self.lead_over = True


def _label(text: str) -> str:
    """An infobox row's name, for matching: no bullet, no footnote, lower case."""
    text = _LEFTOVER_BRACKETS.sub("", text.replace("\u2022", " ").replace("\xa0", " "))
    return _SPACES.sub(" ", text).strip(" \u2022\xb7-:").lower()


def _shown_label(text: str) -> str:
    """An infobox row's name as written ("2026 estimate"), without its bullet and footnotes."""
    text = _LEFTOVER_BRACKETS.sub("", text.replace("\u2022", " ").replace("\xa0", " "))
    return _SPACES.sub(" ", text).strip(" \u2022\xb7-:")


def _lines(text: str) -> list[str]:
    lines = []
    for line in text.replace("\xa0", " ").split("\n"):
        line = tidy(_LEFTOVER_BRACKETS.sub("", line)).strip(" ,;\u2022\xb7")
        if line and line not in lines:
            lines.append(line)
    return lines


def infobox_facts(rows: list[tuple[str, str]]) -> list[list[str]]:
    """The key facts of a country's infobox, as [label, words] pairs, in this
    order: Capital, Population (with its year), Currency, Languages. A fact
    the infobox does not hold is left out."""
    labelled = [(_label(label), value, label) for label, value in rows]
    facts: list[list[str]] = []

    def first(*starts: str) -> str | None:
        for start in starts:
            for label, value, _shown in labelled:
                if label.startswith(start) and _lines(value):
                    return value
        return None

    capital = first("capital")
    if capital:
        facts.append(["Capital", plain(_lines(capital)[0], FACT_MOST)])
    population = _population(labelled)
    if population:
        facts.append(["Population", population])
    currency = first("currency")
    if currency:
        facts.append(["Currency", plain("; ".join(_lines(currency)[:3]), FACT_MOST)])
    for start, name in (("official language", "Official languages"), ("national language", "National languages"),
                        ("languages", "Languages"), ("language", "Languages")):
        value = first(start)
        if not value:
            continue
        spoken = [line for line in _lines(value) if not line.lower().startswith(("see ", "recognised", "recognized"))]
        if spoken:
            more = len(spoken) > LANGUAGES_MOST
            words = ", ".join(spoken[:LANGUAGES_MOST]) + (" and others" if more else "")
            facts.append([name if len(spoken) > 1 or name == "Languages" else name[:-1], plain(words, FACT_MOST)])
            break
    return facts


def _population(labelled: list[tuple[str, str, str]]) -> str | None:
    """"54,032,000 (2026 estimate)": the first figure under the infobox's
    Population heading that has a year, else the Population row's own."""
    for at, (label, value, shown) in enumerate(labelled):
        if label != "population" and not label.startswith("population ("):
            continue
        candidates = [(_shown_label(shown), value)]
        for sub_label, sub_value, sub_shown in labelled[at + 1: at + 6]:
            if sub_label.startswith(("density", "gdp", "area", "hdi", "gini", "currency")):
                break
            candidates.append((_shown_label(sub_shown), sub_value))
        for name, words in sorted(candidates, key=lambda one: not _YEAR.search(one[0] + " " + one[1])):
            figure = _NUMBER.search(_LEFTOVER_BRACKETS.sub("", words.replace("\xa0", " ")))
            if not figure:
                continue
            year = _YEAR.search(name) or _YEAR.search(words[figure.end():])
            when = name if _YEAR.search(name) else (year.group(0) if year else "")
            when = re.sub(r"^population\s*", "", when, flags=re.IGNORECASE).strip(" ()")
            text = figure.group(0)
            return plain(f"{text} ({when})" if when else f"{text} (year not given)", FACT_MOST)
    return None


def read_article(page: str) -> dict:
    """What an article page gives the card: its title and address, its
    revision, its short description, the description (plain text) and whether
    it was shortened, the key facts, and whether the page is a list of meanings."""
    reader = _Reader()
    try:
        reader.feed(page)
        reader.close()
    except (AssertionError, ValueError, RecursionError):
        pass                                            # a page that cannot be read to its end: what was read stays
    canonical = _CANONICAL.search(page)
    title = unquote(canonical.group(1)).replace("_", " ") if canonical else ""
    revision = _REVISION.search(page)
    description, shortened = shorten(reader.paragraphs)
    return {
        "title": plain(title, TITLE_MOST), "revision": int(revision.group(1)) if revision else None,
        "short": plain(reader.short_text, SHORT_MOST), "description": plain(description, DESCRIPTION_MOST + 4, True),
        "shortened": shortened, "facts": infobox_facts(reader.rows), "disambiguation": reader.disambiguation,
    }


def article_address(title: str) -> str | None:
    """The address of an article, built here from its title: https, Wikipedia's
    English host, /wiki/ and the title written the way Wikipedia writes it."""
    if not isinstance(title, str) or not title.strip() or len(title) > TITLE_MOST or any(
            character in title for character in "#<>[]{}|\\/") or any(ord(character) < 32 for character in title):
        return None
    return ARTICLE_BASE + quote(title.strip().replace(" ", "_"), safe="_(),'-.!")


def title_for(key: str, name: str) -> str:
    return TITLES.get(key) or name


def file_of(key: str) -> str:
    """The kept copy's file name: "KE.json", "A3-SOL.json" (Windows allows no colon)."""
    return key.replace(":", "-") + ".json"


# ------------------------------------------------------------------ the look-up

class CountryFacts:
    """The real thing (--source live)."""

    asks = True

    def __init__(self, folder: Path, clock=time.time, base: str = ARTICLE_BASE, monotonic=time.monotonic):
        """`base` replaces Wikipedia's address with a stand-in on this PC (the tests)."""
        self.folder = folder
        self._clock = clock                     # dates of the copies kept (seconds since 1970)
        self._monotonic = monotonic             # pacing
        self.base = base
        self.host = urlsplit(base).hostname or ""
        self.allow_http = self.host == "127.0.0.1" and base != ARTICLE_BASE
        self.agent = user_agent(with_address=True)
        self._kept: dict[str, dict] = {}
        self._read_from_disk: set[str] = set()
        self._failed: dict[str, tuple[float, str]] = {}      # key -> (until when not asked again, why)
        self._queue: deque[tuple[str, str]] = deque()
        self._waiting: set[str] = set()
        self._worker: asyncio.Task | None = None
        self._session: aiohttp.ClientSession | None = None
        self._asked: deque[float] = deque()
        self._last = -math.inf
        self._failures = 0
        self.paused_until = 0.0
        self._pause_why = "Wikipedia asked to wait; tried again later."     # the words of the failure that paused
        self.requests = 0                       # how many were ever made, redirects included (for the tests)
        self._closed = False

    # ------------------------------------------------------------- outside

    def about(self, key: str, name: str) -> dict:
        """The card's "about" part: what is kept of this country now, and how
        it stands. A fetch starts (in the background) when nothing is kept,
        or the copy is older than KEEP_DAYS and no fetch of it failed lately."""
        record = self._record(key)
        now = self._clock()
        old = record is not None and now - record.get("fetched", 0) > KEEP_DAYS * 86400
        failed = self._failed.get(key)
        if failed and failed[0] <= self._monotonic():
            del self._failed[key]
            failed = None
        if (record is None or old) and failed is None:
            self._want(key, name)
        busy = key in self._waiting
        if record is not None:
            state = "none" if not record.get("found") else "kept"
            return {"state": state, "refreshing": busy and old, "old": old, **self._public(record)}
        if busy:
            return {"state": "fetching"}
        return {"state": "failed", "why": failed[1] if failed else "Wikipedia could not be asked just now."}

    def page_of(self, key: str) -> str | None:
        """The kept article's address, rebuilt from its title, for POST /api/open."""
        record = self._record(key)
        if record is None or not record.get("found"):
            return None
        return article_address(record.get("title") or "")

    async def stop(self) -> None:
        self._closed = True
        worker, self._worker = self._worker, None
        if worker is not None:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()

    # -------------------------------------------------------------- inside

    def _public(self, record: dict) -> dict:
        found = bool(record.get("found"))
        return {"title": record.get("title") if found else None, "short": record.get("short") or None,
                "description": record.get("description") or None, "shortened": bool(record.get("shortened")),
                "facts": record.get("facts") or [], "fetched": _day(record.get("fetched")),
                "revision": record.get("revision"), "link": "wikipedia" if found else None, "made_up": False}

    def _record(self, key: str) -> dict | None:
        if key in self._kept:
            return self._kept[key]
        if key in self._read_from_disk:
            return None
        self._read_from_disk.add(key)
        record = read_kept(self.folder / file_of(key), key)
        if record is not None:
            self._kept[key] = record
        return record

    def _want(self, key: str, name: str) -> None:
        if self._closed or key in self._waiting or len(self._queue) >= QUEUE_MOST:
            return
        self._waiting.add(key)
        self._queue.append((key, name))
        if self._worker is None or self._worker.done():
            self._worker = asyncio.get_running_loop().create_task(self._work())

    async def _work(self) -> None:
        while self._queue and not self._closed:
            key, name = self._queue[0]
            try:
                record = await self._fetch(key, name)
                self._kept[key] = record
                self._failed.pop(key, None)
                await asyncio.to_thread(write_kept, self.folder, key, record)
            except asyncio.CancelledError:
                raise
            except _Unavailable as why:
                # Not asked because of a pause or a ceiling: again once it ends. Asked and failed: RETRY_SECONDS.
                until = why.until if why.until is not None else self._monotonic() + RETRY_SECONDS
                self._failed[key] = (until, str(why))
                log.info("countries: %s: %s", key, why)
            except Exception:
                self._failed[key] = (self._monotonic() + RETRY_SECONDS, "Something went wrong reading the article.")
                log.exception("countries: reading the article of %s failed", key)
            finally:
                self._queue.popleft()
                self._waiting.discard(key)

    async def _fetch(self, key: str, name: str) -> dict:
        title = title_for(key, name)
        read = await self._article(title)
        if read is not None and read["disambiguation"] and not title.endswith(")"):
            # A list of meanings ("Georgia"): the country's own article, once.
            read = await self._article(f"{title} (country)")
            if read is not None and read["disambiguation"]:
                read = None
        if read is None:
            # No article of that title (404), or only lists of meanings: "none", kept.
            return {"v": 1, "key": key, "asked": title, "found": False, "fetched": self._clock()}
        if not read["description"]:
            # The page came but gave no words (its layout changed, or this one is unusual): never said to be "no
            # article". A copy kept stays, and it is asked again after RETRY_SECONDS.
            raise _Unavailable("Wikipedia's page could not be read.")
        return {"v": 1, "key": key, "asked": title, "found": True, "fetched": self._clock(),
                "title": read["title"] or title, "revision": read["revision"], "short": read["short"],
                "description": read["description"], "shortened": read["shortened"], "facts": read["facts"]}

    async def _article(self, title: str) -> dict | None:
        """One article page, read; None when Wikipedia has none of that title (404)."""
        address = article_address(title)
        if address is None:
            return None
        url = self.base + address[len(ARTICLE_BASE):]
        payload = await self._ask(url)
        if payload is None:
            return None
        return await asyncio.to_thread(read_article, payload.decode("utf-8", errors="replace"))

    def _ready(self) -> tuple[str, float] | None:
        """None when a request may go now; else why not, in words, and when it may (in monotonic seconds)."""
        now = self._monotonic()
        while self._asked and self._asked[0] <= now - 86400.0:
            self._asked.popleft()
        if now < self.paused_until:
            return self._pause_why, self.paused_until
        if len(self._asked) >= PER_DAY:
            return "Enough was asked of Wikipedia today; tried again tomorrow.", self._asked[0] + 86400.0
        recent = [when for when in self._asked if when > now - 60.0]
        if len(recent) >= PER_MINUTE:
            # Under the ceiling again once the oldest of the last PER_MINUTE is a minute old.
            return "Many countries were opened this minute; tried again in a moment.", recent[-PER_MINUTE] + 60.0
        return None

    async def _pace(self) -> None:
        """Before every request, each redirect followed too: refused (_Unavailable) while paused or at a ceiling;
        else after the gap, and counted."""
        refused = self._ready()
        if refused:
            raise _Unavailable(*refused)
        wait = self._last + GAP_SECONDS - self._monotonic()
        if wait > 0:
            await asyncio.sleep(min(wait, GAP_SECONDS))
        self._last = self._monotonic()
        self._asked.append(self._last)
        self.requests += 1

    async def _ask(self, url: str) -> bytes | None:
        await self._pace()
        if self._session is None:
            # No cookies are kept, and no address but Wikipedia's is ever asked.
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        try:
            payload = await get_bytes(
                self._session, url, (self.host,),
                headers={"User-Agent": self.agent, "Accept": "text/html", "Accept-Encoding": "gzip"},
                max_bytes=MAX_BYTES, allow_http=self.allow_http, seconds=REQUEST_SECONDS, redirects=2,
                before_hop=self._pace)
        except SourceError as error:
            if error.status == 404:
                self._failures = 0
                return None
            self._failures += 1
            pause = min(FIRST_PAUSE * 2 ** (self._failures - 1), MOST_PAUSE)
            if isinstance(error, Busy):
                pause = max(pause, error.retry_after)
            self.paused_until = self._monotonic() + pause
            # Every country refused during the pause is told the same reason (offline is not "asked to wait").
            self._pause_why = _failure_words(error)
            log.warning("countries: Wikipedia failed (%s); not asked again for %d s", error, pause)
            raise _Unavailable(self._pause_why) from None
        finally:
            self._last = self._monotonic()
        self._failures = 0
        return payload


class _Unavailable(Exception):
    """Wikipedia was not asked, or gave nothing usable: the words say why. `until`: not asked
    because of a pause or a ceiling, which ends then (monotonic seconds); None: asked, and it failed."""

    def __init__(self, why: str, until: float | None = None):
        super().__init__(why)
        self.until = until


def _failure_words(error: SourceError) -> str:
    if isinstance(error, Busy):
        return "Wikipedia asked to wait; tried again later."
    text = str(error)
    if "could not reach" in text or "did not answer" in text:
        return "Wikipedia could not be reached (no internet?)."
    return "Wikipedia gave no usable answer."


def _day(seconds) -> str | None:
    if not isinstance(seconds, (int, float)) or isinstance(seconds, bool) or not math.isfinite(seconds):
        return None
    return time.strftime("%Y-%m-%d", time.gmtime(seconds))


def read_kept(path: Path, key: str) -> dict | None:
    """A kept copy, checked again as if it came from outside: None when it is
    missing, unreadable or not of this country."""
    try:
        if path.stat().st_size > 64 * 1024:
            return None
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    if not isinstance(record, dict) or record.get("key") != key or not isinstance(record.get("fetched"), (int, float)):
        return None
    if not record.get("found"):
        return {"v": 1, "key": key, "found": False, "fetched": float(record["fetched"])}
    facts = [[plain(label, 40), plain(words, FACT_MOST)] for label, words in
             (fact for fact in record.get("facts") or [] if isinstance(fact, list) and len(fact) == 2)
             if isinstance(label, str) and isinstance(words, str)][:6]
    title = plain(record.get("title"), TITLE_MOST)
    if article_address(title) is None:
        return None
    revision = record.get("revision")
    return {"v": 1, "key": key, "found": True, "fetched": float(record["fetched"]), "title": title,
            "revision": revision if isinstance(revision, int) and not isinstance(revision, bool) else None,
            "short": plain(record.get("short"), SHORT_MOST),
            "description": plain(record.get("description"), DESCRIPTION_MOST + 4, True),
            "shortened": bool(record.get("shortened")), "facts": facts}


def write_kept(folder: Path, key: str, record: dict) -> None:
    """Keeps a copy on this PC, written whole or not at all."""
    try:
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / file_of(key)
        part = path.with_suffix(".json.tmp")
        part.write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(part, path)
    except OSError as error:
        log.warning("countries: the copy of %s could not be kept (%s)", key, type(error).__name__)


# ------------------------------------------------------------ --source fake and none

FAKE_REVISION = 1
FAKE_FETCHED = "2026-12-01"
# Made-up to show each state of the card: no article at all, and a fetch that fails.
FAKE_NO_ARTICLE = frozenset(("A3:SOL",))
FAKE_FAILS = frozenset(("AQ",))


class FakeCountryFacts(CountryFacts):
    """--source fake: made-up words for every country, worked out from its key
    and name alone. Nobody is asked and nothing is written. The first time a
    card asks, the answer is "fetching", as a real first look-up would be.
    They are said to be made up ("made_up": true) and offer no article
    ("link": null): the card credits them as test data, never to Wikipedia.
    POST /api/open {"country": "wikipedia:<key>"} only notes a made-up address."""

    def __init__(self, folder: Path | None = None, clock=time.time):
        super().__init__(folder or Path("."), clock)
        self.seen: set[str] = set()
        self.opened: list[str] = []

    def about(self, key: str, name: str) -> dict:
        if key not in self.seen:
            self.seen.add(key)
            return {"state": "fetching"}
        if key in FAKE_FAILS:
            return {"state": "failed", "why": "Wikipedia could not be reached (made up for the test)."}
        if key in FAKE_NO_ARTICLE:
            return {"state": "none", "refreshing": False, "old": False, **self._public({"found": False})}
        record = fake_record(key, name)
        return {"state": "kept", "refreshing": False, "old": False, **self._public(record), "link": None,
                "made_up": True}

    def page_of(self, key: str) -> str | None:
        return None if key in FAKE_NO_ARTICLE | FAKE_FAILS else f"https://pages.maats.invalid/wiki/{quote(key)}"

    async def stop(self) -> None:
        self._closed = True


def fake_record(key: str, name: str) -> dict:
    fetched = time.mktime(time.strptime(FAKE_FETCHED, "%Y-%m-%d")) - time.timezone
    return {
        "v": 1, "key": key, "found": True, "fetched": fetched, "title": f"{name} (test)", "revision": FAKE_REVISION,
        "short": "Made-up country of the test data",
        "description": (f"{name} is a made-up country of Planeteer - MAATS's test data. Its words were written for "
                        "the tests, by nobody, and say nothing true about any real place.\n\nA second paragraph "
                        "shows that the description keeps its paragraphs."),
        "shortened": True,
        "facts": [["Capital", f"Testville of {name}"], ["Population", "1,234,567 (2026 estimate)"],
                  ["Currency", "Test crown (TST)"], ["Official languages", "Testish, Sampleese"]],
    }


class NoCountryFacts(CountryFacts):
    """--source none: nothing is asked and nothing is shown."""

    asks = False

    def __init__(self, folder: Path | None = None, clock=time.time):
        super().__init__(folder or Path("."), clock)

    def about(self, key: str, name: str) -> dict:
        return {"state": "off"}

    def page_of(self, key: str) -> str | None:
        return None


def make_country_facts(choice: str, folder: Path) -> CountryFacts:
    """The look-up for the --source flag: live, fake or none."""
    if choice == "live":
        return CountryFacts(folder)
    if choice == "fake":
        return FakeCountryFacts(folder)
    return NoCountryFacts(folder)
