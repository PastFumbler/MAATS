"""World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): the day's short world
events of Wikipedia's Current events portal, grouped as Wikipedia groups them, with the places they name.

    days = read_days(page, today)          # the portal page (bytes) -> the days kept (pure; nothing is asked)
    places = WorldPlaces(busy, lists)      # the places an event names (busy: engine/news/busiest.py's Busiest)
    places.prepare(events)                 # ... worked out in a thread, kept per event while it is held
    places.of(event)                       # {"places": [...], "pin": [lat, lon, name] or None}
    read_kept(path, now) / write_kept(path, record)   # the last good copy in the data folder

The page is the ordinary article page https://en.wikipedia.org/wiki/Portal:Current_events (Wikipedia's
programming interfaces are closed to programs by its robots.txt). It holds the last seven days, each a block

    <div class="current-events-main vevent" id="2026_December_15"> ... <span class="bday">2026-12-15</span> ...
      <div class="current-events-content">
        <p><b>Disasters and accidents</b></p>                   a GROUP, in Wikipedia's own words
        <ul><li><a rel="mw:WikiLink" ...>Some topic</a>          a TOPIC (no citation of its own, bullets below)
              <ul><li>What happened ... <a rel="mw:ExtLink" ...>(AP)</a></li></ul>   an EVENT (cites a source)

Everything the page sends is untrusted: only plain text, the titles of the articles it links (an address
is always built again here, from the title) and the names of the outlets it cites come out, each cut to a
length; nothing else of the page is read (not the "Ongoing" or "Recent deaths" boxes, not the navigation).
The text is Wikipedia's contributors' (CC BY-SA 4.0): it is shown as written, credited, with a link to
each day's page. The only changes, which the credit says: an entry over TEXT_CHARS is shortened (ending in
"…"), the outlets an entry cites are taken out of its sentence and listed apart, and the signs "<" and ">"
are left out.

The older read view (links as href="/wiki/<Title>", outlets as a.external with rel="nofollow") is read too,
so that Wikipedia switching back does not lose the links and outlets without a word.
"""

import hashlib
import json
import logging
import math
import os
import re
import sqlite3
import threading
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote

from ..cameras.base import SourceError
from ..countryfacts import TITLES as COUNTRY_TITLES, plain, tidy
from ..placedb import km_between, normalise
from ..protocol import WORLD_ID, WORLD_KEEP_DAYS
from .base import link_allowed
from .places import _fold

log = logging.getLogger(__name__)

HOST = "en.wikipedia.org"
ARTICLE_BASE = f"https://{HOST}/wiki/"
PORTAL = ARTICLE_BASE + "Portal:Current_events"
SOURCE_NAME = "Wikipedia, Current events"
BY = "Wikipedia's contributors"
LICENCE = "CC BY-SA 4.0"
LICENCE_LINK = "https://creativecommons.org/licenses/by-sa/4.0/"

KEEP_DAYS = WORLD_KEEP_DAYS         # today (UTC) and the days before it
AHEAD_DAYS = 1                      # a day after today is kept when it is at most this far ahead (a clock's skew)
GROUPS_MOST = 16                    # groups of one day, at most
EVENTS_MOST = 120                   # events of one day, at most
GROUP_CHARS = 60
TEXT_CHARS = 600
CITED_MOST = 4
CITED_CHARS = 60
LINKS_MOST = 16
TITLE_CHARS = 200
WORDS_CHARS = 120
TOPICS_MOST = 3
TOPIC_CHARS = 120
TOPIC_TITLES_MOST = 2               # articles kept of one topic line: the first is its button, both give places
DEPTH_MOST = 4                      # bullets deeper than this are events, whatever they hold
STACK_MOST = 200                    # elements open at once while the page is read; deeper ones are not read

PLACES_MOST = 6                     # places of one event, at most
PIN_APART_KM = 100.0                # two located places further apart than this: no marker
TOWN_LEAST_PEOPLE = 1000
TOWN_HALF_DEGREES = 0.25            # a town's box: this many degrees of latitude either side of its point
PLACE_KINDS = ("town", "port", "airport")
SAME_PLACE_KM = 25.0                # places of one name closer than this are one place (in two lists)
NAMESAKE_TIMES = 10                 # the biggest of a name is meant when it is this many times each other's size
# Articles of a part of a country, taken as that country (its code): Wikipedia links them often.
PART_OF_COUNTRY = {"Gaza Strip": "PS", "West Bank": "PS", "Palestinian territories": "PS", "England": "GB",
                   "Scotland": "GB", "Wales": "GB", "Northern Ireland": "GB"}

KEEP_NAME = "world-today.json"
KEEP_FORMAT = 1
KEEP_MOST_BYTES = 256 * 1024
FIRST_YEAR = 946684800.0            # 2000-01-01

MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December")
# The namespaces of pages that are no article: a link to one is not kept.
NAMESPACES = frozenset(("file", "image", "category", "special", "portal", "template", "help", "wikipedia", "draft",
                        "module", "user", "talk", "media", "mediawiki", "timedtext", "project", "wp"))

_VOID = frozenset(("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
                   "track", "wbr"))
_NOT_READ = frozenset(("style", "script", "noscript", "template", "sup", "link", "meta", "svg", "math", "button"))
_LISTS = ("ul", "ol")
_DAY_ID = re.compile(r"^([0-9]{4})_([A-Z][a-z]{2,8})_([0-9]{1,2})$")
_ISO_DAY = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
_BRACKETED = re.compile(r"^\((.+)\)$", re.DOTALL)
_REVISION = re.compile(rb'"wgRevisionId":([0-9]{1,12})')
_QUALIFIED = re.compile(r"^(.+?)(?:, (.+)| \((.+)\))$")
_HIDDEN = re.compile(r"display\s*:\s*none", re.IGNORECASE)


# ------------------------------------------------------------------ addresses

def day_page(day: date) -> str:
    """A day's own page, built here: .../Portal:Current_events/2026_December_15."""
    return f"{PORTAL}/{day.year}_{MONTHS[day.month - 1]}_{day.day}"


def article_address(title) -> str | None:
    """An article's address, built here from its title, or None when the title is not one the app keeps."""
    if not title_ok(title):
        return None
    address = ARTICLE_BASE + quote(title.replace(" ", "_"), safe="_(),'-.!:/")
    return address if link_allowed(address, (HOST,)) else None


def title_ok(title) -> bool:
    """An article's title as kept: plain text, at most TITLE_CHARS, no sign a title cannot hold, in no
    namespace but the articles'."""
    if not isinstance(title, str) or not 0 < len(title) <= TITLE_CHARS or title != title.strip():
        return False
    if any(character in title for character in "#<>[]{}|\\") or any(ord(character) < 32 or ord(character) == 127
                                                                  for character in title):
        return False
    if ":" in title:
        prefix = title.split(":", 1)[0].strip().casefold()
        if prefix in NAMESPACES or prefix.endswith(" talk"):
            return False
    return True


def event_id(day: date, group: str, topics: list[str], text: str) -> str:
    """"wt:", the day and the first 12 hex of a hash of the group, the topics and the words: the same event
    read again keeps its id; an edited sentence is a new one."""
    digest = hashlib.sha256(f"{group}\n{' > '.join(topics)}\n{text}".encode("utf-8")).hexdigest()[:12]
    return f"wt:{day.strftime('%Y%m%d')}:{digest}"


def today_of(now: float) -> date:
    """Wikipedia's days are UTC days."""
    return datetime.fromtimestamp(now, timezone.utc).date()


def kept_window(today: date) -> tuple[date, date]:
    """The first and the last day kept."""
    return today - timedelta(days=KEEP_DAYS - 1), today + timedelta(days=AHEAD_DAYS)


# ------------------------------------------------------------------ the page as a small tree

class _Element:
    __slots__ = ("tag", "classes", "rel", "href", "title", "id", "hidden", "read", "children")

    def __init__(self, tag: str, attrs=(), read: bool = True):
        self.tag = tag
        self.classes: frozenset[str] = frozenset()
        self.rel: frozenset[str] = frozenset()
        self.href = self.title = self.id = None
        self.hidden = False
        self.read = read                # False: nothing in it is ever read (styles, footnotes, ...)
        self.children: list = []
        for name, value in attrs:
            if value is None:
                continue
            if name == "class":
                self.classes = frozenset(value.split()[:40])
            elif name == "rel":
                self.rel = frozenset(value.split()[:10])
            elif name == "href":
                self.href = value[:2000]
            elif name == "title":
                self.title = value[:400]
            elif name == "id":
                self.id = value[:100]
            elif name == "style":
                self.hidden = bool(_HIDDEN.search(value[:400]))


class _Tree(HTMLParser):
    """Only the shape and the text, and of the attributes only href, title, class, rel, id (and whether a
    style hides the element)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _Element("#root")
        self.stack: list[_Element] = [self.root]

    def handle_starttag(self, tag, attrs):
        top = self.stack[-1]
        read = top.read and tag not in _NOT_READ and len(self.stack) < STACK_MOST
        element = _Element(tag, attrs if read else (), read)
        if tag == "br":
            if top.read:
                top.children.append(" ")
            return
        if read:
            top.children.append(element)
        if tag not in _VOID:
            self.stack.append(element)

    def handle_startendtag(self, tag, attrs):
        top = self.stack[-1]
        if tag == "br":
            if top.read:
                top.children.append(" ")
            return
        if top.read and tag not in _NOT_READ:
            top.children.append(_Element(tag, attrs))

    def handle_endtag(self, tag):
        for at in range(len(self.stack) - 1, 0, -1):
            if self.stack[at].tag == tag:
                del self.stack[at:]
                return

    def handle_data(self, data):
        top = self.stack[-1]
        if top.read and data:
            top.children.append(data)


def _find(element: _Element, wanted, hidden: bool = True):
    """The elements under `element` for which `wanted` is true, in the page's order (not looking inside
    one found)."""
    waiting = list(reversed(element.children))
    while waiting:
        node = waiting.pop()
        if not isinstance(node, _Element) or (node.hidden and not hidden):
            continue
        if wanted(node):
            yield node
            continue
        waiting.extend(reversed(node.children))


def _text(element: _Element) -> str:
    """The text shown in an element: nothing hidden, nothing of what is never read."""
    parts: list[str] = []
    waiting = list(reversed(element.children))
    while waiting:
        node = waiting.pop()
        if isinstance(node, str):
            parts.append(node)
        elif node.read and not node.hidden:
            waiting.extend(reversed(node.children))
    return "".join(parts)


def _all_text(element: _Element) -> str:
    """Every text in an element, hidden or not (a day's date is in a hidden part of its heading)."""
    parts: list[str] = []
    waiting = list(reversed(element.children))
    while waiting:
        node = waiting.pop()
        if isinstance(node, str):
            parts.append(node)
        elif node.read:
            waiting.extend(reversed(node.children))
    return "".join(parts)


# ------------------------------------------------------------------ reading the page

def _day_of(block: _Element) -> date | None:
    """A block's day: its span.bday (2026-12-15), else its id (2026_December_15); None when neither reads."""
    for span in _find(block, lambda node: "bday" in node.classes):
        written = _all_text(span).strip()
        if _ISO_DAY.match(written):
            try:
                return date.fromisoformat(written)
            except ValueError:
                return None
        break
    found = _DAY_ID.match(block.id or "")
    if found and found.group(2) in MONTHS:
        try:
            return date(int(found.group(1)), MONTHS.index(found.group(2)) + 1, int(found.group(3)))
        except ValueError:
            return None
    return None


def is_article_link(anchor: _Element) -> bool:
    """A link to an article: a[rel~="mw:WikiLink"] (the page as Wikipedia sends it today), or, in the older
    read view, an a with no "mw:" rel whose href is /wiki/<Title>."""
    if "mw:WikiLink" in anchor.rel:
        return True
    return not any(rel.startswith("mw:") for rel in anchor.rel) and (anchor.href or "").startswith("/wiki/")


def is_outlet_link(anchor: _Element) -> bool:
    """A link out of Wikipedia: a[rel~="mw:ExtLink"], or, in the older read view, a.external (rel "nofollow")."""
    return "mw:ExtLink" in anchor.rel or "external" in anchor.classes


def link_title(anchor: _Element) -> str | None:
    """The article an article link (is_article_link) leads to, as its title, or None: only
    https://en.wikipedia.org/wiki/<Title>, ./<Title> or /wiki/<Title>, no red link, no other namespace."""
    href = anchor.href or ""
    if "new" in anchor.classes or "redlink=1" in href:
        return None
    if href.startswith(ARTICLE_BASE):
        title = href[len(ARTICLE_BASE):]
    elif href.startswith("./"):
        title = href[2:]
    elif href.startswith("/wiki/"):
        title = href[len("/wiki/"):]
    else:
        return None
    title = title.split("#", 1)[0].split("?", 1)[0]
    try:
        title = unquote(title, errors="strict")
    except UnicodeDecodeError:
        return None
    title = " ".join(title.replace("_", " ").split())
    return title if title_ok(title) and article_address(title) else None


class _Own:
    """What one bullet says itself (not its nested bullets): its words, the articles it links, the outlets
    it cites."""

    def __init__(self, nodes: list):
        self.parts: list[str] = []
        self.links: list[list[str]] = []
        self.cited: list[str] = []
        for node in nodes:
            self._visit(node)
        self.text = plain(tidy(plain("".join(self.parts), TEXT_CHARS * 2)), TEXT_CHARS)

    def _visit(self, node) -> None:
        if isinstance(node, str):
            self.parts.append(node)
            return
        if not node.read or node.hidden or node.tag in _LISTS:
            return
        if node.tag == "a" and is_outlet_link(node):
            written = plain(_text(node), CITED_CHARS * 2)
            bracketed = _BRACKETED.match(written)
            if bracketed:
                # A citation: "(AP)". Its name is kept, its address is not; it is no part of the sentence.
                name = plain(bracketed.group(1), CITED_CHARS)
                if name and name not in self.cited and len(self.cited) < CITED_MOST:
                    self.cited.append(name)
                return
        elif node.tag == "a" and is_article_link(node):
            title = link_title(node)
            words = plain(_text(node), WORDS_CHARS)
            if title and words and len(self.links) < LINKS_MOST and all(title != held[1] for held in self.links):
                self.links.append([words, title])
        for child in node.children:
            self._visit(child)

    @property
    def cites(self) -> bool:
        return bool(self.cited)


class _Day:
    """The groups of one day, as they are read."""

    def __init__(self, day: date):
        self.day = day
        self.groups: dict[str, list[dict]] = {}
        self.group: str | None = ""         # None: a group past GROUPS_MOST (its events are not kept)
        self.count = 0
        self.ids: set[str] = set()

    def heading(self, words: str) -> None:
        name = plain(words, GROUP_CHARS)
        if name in self.groups or len(self.groups) < GROUPS_MOST:
            self.group = name
        else:
            self.group = None

    def add(self, own: _Own, path: list[list]) -> None:
        if self.group is None or not own.text or self.count >= EVENTS_MOST:
            return
        if self.group not in self.groups and len(self.groups) >= GROUPS_MOST:
            return
        topics = [list(topic) for topic in path[:TOPICS_MOST]]
        identity = event_id(self.day, self.group, [topic[0] for topic in topics], own.text)
        if identity in self.ids:
            return
        self.ids.add(identity)
        self.count += 1
        self.groups.setdefault(self.group, []).append(
            {"id": identity, "text": own.text, "cited": list(own.cited), "links": [list(link) for link in own.links],
             "topics": topics})

    def walk(self, element: _Element) -> None:
        """The group headings and the bullet lists of the content, in the page's order."""
        for child in element.children:
            if not isinstance(child, _Element) or not child.read or child.hidden:
                continue
            if "current-events-content-heading" in child.classes:
                self.heading(_text(child))
            elif child.tag == "p":
                words = plain(_text(child), GROUP_CHARS * 2)
                bold = plain(" ".join(_text(b) for b in _find(child, lambda node: node.tag == "b", hidden=False)),
                             GROUP_CHARS * 2)
                if words and words == bold:
                    self.heading(words)
            elif child.tag in _LISTS:
                self.bullets(child, [], 1)
            elif child.tag in ("div", "section", "span", "dl", "dd", "blockquote"):
                self.walk(child)

    def bullets(self, listing: _Element, path: list[list], depth: int) -> None:
        for item in listing.children:
            if not isinstance(item, _Element) or not item.read or item.hidden:
                continue
            if item.tag in _LISTS:
                self.bullets(item, path, depth)
                continue
            if item.tag != "li":
                continue
            nested = [child for child in item.children
                      if isinstance(child, _Element) and child.tag in _LISTS and child.read and not child.hidden]
            own = _Own([child for child in item.children if not (isinstance(child, _Element) and child.tag in _LISTS)])
            below = any(isinstance(node, _Element) and node.tag == "li" for listed in nested for node in listed.children)
            if own.cites or not below or depth > DEPTH_MOST:
                self.add(own, path)
            if below:
                deeper = path
                if len(path) < TOPICS_MOST and own.text:
                    # [words, the first article it links (its button), the second one if any (for the places
                    # only: "Eritrea–United Kingdom relations, English Channel crossings")].
                    titles = [link[1] for link in own.links[:TOPIC_TITLES_MOST]] or [None]
                    deeper = [*path, [plain(own.text, TOPIC_CHARS), *titles]]
                for listed in nested:
                    self.bullets(listed, deeper, depth + 1)

    def answer(self) -> dict:
        return {"day": self.day.isoformat(), "page": day_page(self.day),
                "groups": [{"name": name, "events": events} for name, events in self.groups.items() if events]}


def read_days(page: bytes, today: date) -> list[dict]:
    """The days of the portal page that are kept (today and the KEEP_DAYS - 1 before it; a day ahead is
    allowed for a clock's skew), newest first, each {"day", "page", "groups": [{"name", "events": [{"id",
    "text", "cited", "links", "topics"}]}]}. An empty day is a day. Raises SourceError when the page holds no
    day block it can read, or no event in any of them (its layout changed): that is a failure, not "nothing"."""
    tree = _Tree()
    try:
        tree.feed(page.decode("utf-8", "replace"))
        tree.close()
    except Exception as error:      # html.parser raises little, but the page is untrusted
        raise SourceError("the page's layout was not understood") from error
    first, last = kept_window(today)
    days: dict[date, dict] = {}
    dated = events = 0
    for block in _find(tree.root, lambda node: "current-events-main" in node.classes):
        day = _day_of(block)
        if day is None:
            continue
        dated += 1
        # Every dated block is read, the days not kept too: the events of all of them tell whether the page was
        # understood at all.
        reading = _Day(day)
        for content in _find(block, lambda node: "current-events-content" in node.classes, hidden=False):
            reading.walk(content)
            break
        events += reading.count
        if first <= day <= last and day not in days:
            days[day] = reading.answer()
    # No dated block, or dated blocks without a single event among them (their content renamed, their bullets
    # gone): the layout changed. That is a failure, so the copy held stays, never an empty answer over it. The
    # page holds seven days; only today's is empty for a while after midnight UTC.
    if not dated or not events:
        raise SourceError("the page's layout was not understood")
    return [days[day] for day in sorted(days, reverse=True)]


def revision_of(page: bytes) -> int | None:
    found = _REVISION.search(page[:200_000])
    return int(found.group(1)) if found else None


# ------------------------------------------------------------------ what is held, checked again

def clean_days(days, today: date) -> list[dict] | None:
    """Days as kept on disk, checked as strictly as a page: None when anything is not as this version writes
    it. Days outside the kept window are left out; the page addresses are built again."""
    if not isinstance(days, list) or len(days) > 10:
        return None
    first, last = kept_window(today)
    kept: list[dict] = []
    for record in days:
        if not isinstance(record, dict) or not isinstance(record.get("day"), str) or not _ISO_DAY.match(record["day"]):
            return None
        try:
            day = date.fromisoformat(record["day"])
        except ValueError:
            return None
        groups = record.get("groups")
        if not isinstance(groups, list) or len(groups) > GROUPS_MOST:
            return None
        clean_groups, count = [], 0
        for group in groups:
            if not isinstance(group, dict) or not isinstance(group.get("name"), str) or not isinstance(
                    group.get("events"), list):
                return None
            name = group["name"]
            if plain(name, GROUP_CHARS) != name:
                return None
            events = [_clean_event(event, day) for event in group["events"]]
            count += len(events)
            if any(event is None for event in events) or count > EVENTS_MOST:
                return None
            clean_groups.append({"name": name, "events": events})
        if first <= day <= last and all(day.isoformat() != held["day"] for held in kept):
            kept.append({"day": day.isoformat(), "page": day_page(day), "groups": clean_groups})
    kept.sort(key=lambda one: one["day"], reverse=True)
    return kept


def _words_ok(text, most: int) -> bool:
    return isinstance(text, str) and bool(text) and plain(text, most) == text


def _topic_ok(topic) -> bool:
    """[words, None] or [words, title] or [words, title, second title]."""
    if not isinstance(topic, list) or not 2 <= len(topic) <= 1 + TOPIC_TITLES_MOST or not _words_ok(topic[0],
                                                                                                   TOPIC_CHARS):
        return False
    if len(topic) == 2 and topic[1] is None:
        return True
    return all(title_ok(title) for title in topic[1:])


def _clean_event(event, day: date) -> dict | None:
    if not isinstance(event, dict):
        return None
    identity, text, cited, links, topics = (event.get(name) for name in ("id", "text", "cited", "links", "topics"))
    if not isinstance(identity, str) or not WORLD_ID.match(identity) or identity[3:11] != day.strftime("%Y%m%d"):
        return None
    if not _words_ok(text, TEXT_CHARS):
        return None
    if not isinstance(cited, list) or len(cited) > CITED_MOST or not all(_words_ok(name, CITED_CHARS) for name in cited):
        return None
    if not isinstance(links, list) or len(links) > LINKS_MOST or not all(
            isinstance(link, list) and len(link) == 2 and _words_ok(link[0], WORDS_CHARS) and title_ok(link[1])
            for link in links):
        return None
    if not isinstance(topics, list) or len(topics) > TOPICS_MOST or not all(_topic_ok(topic) for topic in topics):
        return None
    return {"id": identity, "text": text, "cited": list(cited), "links": [list(link) for link in links],
            "topics": [list(topic) for topic in topics]}


# ------------------------------------------------------------------ the kept copy

def read_kept(path: Path, now: float) -> dict | None:
    """The last good copy kept in the data folder, checked: {"read", "modified", "etag", "revision", "days"};
    None when there is none, or it is not one this version wrote (it is then replaced by the next good
    answer)."""
    try:
        if not path.is_file():
            return None
        if path.stat().st_size > KEEP_MOST_BYTES:
            log.warning("world today: the kept copy is too big: not used")
            return None
        kept = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        log.warning("world today: the kept copy cannot be read: %s", type(error).__name__)
        return None
    read_at = kept.get("read") if isinstance(kept, dict) else None
    if (not isinstance(kept, dict) or kept.get("format") != KEEP_FORMAT or isinstance(read_at, bool)
            or not isinstance(read_at, (int, float)) or not FIRST_YEAR <= read_at <= now + 300):
        log.warning("world today: the kept copy is not one this version reads: not used")
        return None
    validators = {}
    for name in ("modified", "etag"):
        value = kept.get(name)
        if value is not None and not (isinstance(value, str) and 0 < len(value) <= 200 and value.isprintable()):
            log.warning("world today: the kept copy is not one this version reads: not used")
            return None
        validators[name] = value
    revision = kept.get("revision")
    if revision is not None and (isinstance(revision, bool) or not isinstance(revision, int) or revision < 0):
        log.warning("world today: the kept copy is not one this version reads: not used")
        return None
    days = clean_days(kept.get("days"), today_of(now))
    if days is None:
        log.warning("world today: the kept copy holds days that cannot be used: not used")
        return None
    return {"read": float(read_at), "revision": revision, "days": days, **validators}


def write_kept(path: Path, read: float, modified: str | None, etag: str | None, revision: int | None,
               days: list[dict]) -> bool:
    """The days as read (never the page), written beside and swapped. Not written when over KEEP_MOST_BYTES."""
    body = {"format": KEEP_FORMAT, "read": read, "modified": modified, "etag": etag, "revision": revision,
            "days": [{"day": day["day"], "groups": day["groups"]} for day in days]}
    data = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    if len(data.encode("utf-8")) > KEEP_MOST_BYTES:
        log.warning("world today: the copy is too big to keep (%d bytes)", len(data.encode("utf-8")))
        return False
    draft = path.with_suffix(".json.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        draft.write_text(data, encoding="utf-8")
        os.replace(draft, path)
    except OSError as error:
        log.warning("world today: the copy could not be kept: %s", type(error).__name__)
        try:
            draft.unlink()
        except OSError:
            pass
        return False
    return True


# ------------------------------------------------------------------ the places an event names

def _title_key(text: str) -> str:
    return " ".join(_fold(text).split()).casefold()


class WorldPlaces:
    """Where an event is: the countries and named waters it names (Busiest's own matching), the countries
    its linked articles are, and the towns, ports and airports of the place lists it links inside a country
    it already has. Never a request, never a linked article's coordinates.

    The topics above an event add countries only: a sea or strait is taken from the event's own sentence, so
    that a topic line ("..., English Channel migrant crossings") puts no marker where the event did not
    happen. Words that link a namesake of a country ("Georgia" linking "Georgia (U.S. state)") are not that
    country."""

    def __init__(self, busy, places=None):
        self.busy = busy
        self.places = places
        self._country_of: dict[str, str] = {}       # a title, folded -> the country key it is the article of
        shapes = busy.shapes
        if shapes is not None:
            for key, country in shapes.by_key.items():
                keyword = shapes.keyword(key)
                forms = [country["name"], *(form for form, _capital in (keyword.forms if keyword else ()))]
                for form in forms:
                    self._country_of.setdefault(_title_key(form), key)
            for key, title in COUNTRY_TITLES.items():
                if key in shapes.by_key:
                    self._country_of[_title_key(title)] = key
            by_cc = {country.get("cc"): key for key, country in shapes.by_key.items() if not key.startswith("A3:")}
            for title, cc in PART_OF_COUNTRY.items():
                if by_cc.get(cc) is not None:
                    self._country_of.setdefault(_title_key(title), by_cc[cc])
        self._cache: dict[str, tuple[tuple, dict]] = {}
        self._lock = threading.Lock()
        self._db_failed = False
        self._regions: dict[str, dict[str, set[str]]] | None = None    # cc -> a region's name, normalised -> codes

    @staticmethod
    def snap(event: dict) -> tuple:
        return (event["text"], tuple(tuple(link) for link in event["links"]),
                tuple(tuple(topic) for topic in event["topics"]))

    def pending(self, events: list[dict]) -> list[dict]:
        """The events not worked out yet (taken on the engine's loop); the cache keeps only those held."""
        held = {event["id"] for event in events}
        with self._lock:
            for gone in [event_id for event_id in self._cache if event_id not in held]:
                del self._cache[gone]
        return [event for event in events
                if (self._cache.get(event["id"]) or (None,))[0] != self.snap(event)]

    def prepare(self, events: list[dict]) -> None:
        """In a thread: the place lists are read here."""
        for event in events:
            found = self._work_out(event)
            with self._lock:
                self._cache[event["id"]] = (self.snap(event), found)

    def of(self, event: dict) -> dict:
        held = self._cache.get(event["id"])
        if held is not None and held[0] == self.snap(event):
            return held[1]
        return {"places": [], "pin": None}

    def country_of(self, title: str) -> str | None:
        return self._country_of.get(_title_key(title)) if isinstance(title, str) else None

    def _cc(self, key: str) -> str | None:
        country = self.busy.shapes.get(key) if self.busy.shapes is not None else None
        cc = country.get("cc") if country else None
        return cc if isinstance(cc, str) and len(cc) == 2 and not key.startswith("A3:") else None

    def _not_namesakes(self, event: dict) -> str:
        """The event's sentence with the words of a link to a namesake of a country blanked ("Atlanta, Georgia"
        with "Georgia" linking "Georgia (U.S. state)" names no Georgia the country)."""
        text = event["text"]
        for words, title in event["links"]:
            found = _QUALIFIED.match(title)
            if (found is None or self.country_of(title) is not None or self.country_of(words) is None
                    or _title_key(found.group(1)) != _title_key(words)):
                continue
            text = re.sub(rf"(?<!\w){re.escape(words)}(?!\w)", lambda match: " " * len(match.group(0)), text)
        return text

    def _work_out(self, event: dict) -> dict:
        titles = [link[1] for link in event["links"]] + [title for topic in event["topics"] for title in topic[1:]
                                                         if title]
        countries: dict[str, str] = {}
        for title in titles:
            key = self.country_of(title)
            if key is not None:
                countries.setdefault(key, "link")
        text = self._not_namesakes(event)
        words = "\n".join([text, *(topic[0] for topic in event["topics"])])
        for key, how in self.busy.named_places(words):
            if not key.startswith("w:"):
                countries.setdefault(key, how)
        waters = [key for key, _how in self.busy.named_places(text) if key.startswith("w:")]
        towns = []
        if self.places is not None and countries and not self._db_failed:
            seen = set()
            for title in titles:
                if self.country_of(title) is not None:
                    continue
                town = self._town(title, countries)
                if town is not None and town.id not in seen:
                    seen.add(town.id)
                    towns.append(town)
        places: list[dict] = []
        for key, how in countries.items():
            described = self.busy._describe(key)
            if described is not None:
                places.append({**described, "how": how})
        located: list[tuple[float, float, str]] = []
        for town in towns:
            lat, lon = float(town.lat), float(town.lon)
            places.append({"key": f"p:{town.id}", "name": town.name, "kind": town.kind, "how": "link",
                           "lat": lat, "lon": lon, "bbox": _town_box(lat, lon)})
            located.append((lat, lon, town.name))
        for key in waters:
            described = self.busy._describe(key)
            if described is not None:
                places.append({**described, "how": "names"})
                located.append((described["lat"], described["lon"], described["name"]))
        pin = None
        if located and all(km_between(a[0], a[1], b[0], b[1]) <= PIN_APART_KM
                           for at, a in enumerate(located) for b in located[at + 1:]):
            pin = [located[0][0], located[0][1], located[0][2]]
        return {"places": places[:PLACES_MOST], "pin": pin}

    def _region_codes(self, cc: str) -> dict[str, set[str]]:
        """The regions of a country of the place lists, by name (normalised) -> their codes (read once)."""
        if self._regions is None:
            regions: dict[str, dict[str, set[str]]] = {}
            for code, country, name in self.places.regions():
                key = normalise(name)
                if key:
                    regions.setdefault(country, {}).setdefault(key, set()).add(code)
            self._regions = regions
        return self._regions.get(cc, {})

    def _town(self, title: str, countries: dict[str, str]):
        """A town, port or airport of the place lists that a linked title is, inside one of the event's
        countries; None when there is none, or more than one could be meant:

          * "Nyala, Sudan": a country after the comma or in brackets: only inside it, and only when the event
            names that country ("Paris, Texas" in an event about France is not taken);
          * "Portland, Maine": anything else after the comma: only inside a region of that name;
          * "Georgia (U.S. state)", "Washington (state)", "Kalimera (song)": anything else in brackets is not
            that town;
          * "Florida": a title that is also the name of a region of the country: only a town of that name
            inside that region (Moscow is in the region Moscow; the village Florida, New York is not in Florida);
          * of places of the name far apart, the weightiest only when it is NAMESAKE_TIMES the size of each
            other one (Wikipedia gives the bare name to the best-known); else none."""
        name, qualifier, bracketed = title, None, False
        found = _QUALIFIED.match(title)
        if found:
            name, qualifier, bracketed = found.group(1), found.group(2) or found.group(3), found.group(3) is not None
        keys = list(countries)
        region = None
        if qualifier:
            named = self.country_of(qualifier)
            if named is not None:
                if named not in countries:
                    return None
                keys = [named]
            elif bracketed:
                return None
            else:
                region = normalise(qualifier)
                if not region:
                    return None
        key = normalise(name)
        if not key:
            return None
        candidates: list[tuple[object, int]] = []
        for country in keys:
            cc = self._cc(country)
            if cc is None:
                continue
            try:
                found_places = [(place, weight) for place, weight in self.places.named(key, cc=cc, limit=20)
                                if place.kind in PLACE_KINDS and place.located]
                inside = self._region_codes(cc).get(region if region is not None else key)
            except sqlite3.Error as error:
                log.warning("world today: the place lists could not be read (%s): countries only",
                            type(error).__name__)
                self._db_failed = True
                return None
            if region is not None and not inside:
                continue
            if inside:
                found_places = [(place, weight) for place, weight in found_places if place.region in inside]
            candidates.extend(found_places)
        candidates.sort(key=lambda pair: -pair[1])
        return _one_place([place for place, _weight in candidates], key)


def _one_place(found: list, key: str):
    """Of the places of a name (the weightiest first), the one meant, or None. One called exactly so comes
    before one found by another way of writing it (the town Testhaven before the Port of Testhaven); a town
    under TOWN_LEAST_PEOPLE counts only when it is the only one; the same place in two lists (one point) is one."""
    pool = [place for place in found if normalise(place.name) == key] or found
    if len(pool) > 1:
        pool = [place for place in pool
                if not (place.kind == "town" and place.size is not None and place.size < TOWN_LEAST_PEOPLE)]
    if not pool:
        return None
    first = pool[0]
    others = [place for place in pool[1:] if km_between(first.lat, first.lon, place.lat, place.lon) > SAME_PLACE_KM]
    if not others:
        return first
    if first.size and all(place.size is not None and place.size * NAMESAKE_TIMES <= first.size for place in others):
        return first
    return None


def _town_box(lat: float, lon: float) -> list[float]:
    across = TOWN_HALF_DEGREES / max(0.1, math.cos(math.radians(lat)))
    return [round(max(-180.0, lon - across), 4), round(max(-85.0, lat - TOWN_HALF_DEGREES), 4),
            round(min(180.0, lon + across), 4), round(min(85.0, lat + TOWN_HALF_DEGREES), 4)]
