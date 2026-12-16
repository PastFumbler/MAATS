"""Reading RSS and Atom safely: headline, link, time, and (only for the
official feeds that ask for it) the entry's own text. Nothing else is kept.

    entries = read_feed(body)                  # press: [Entry(title, link, published, text=None)]
    entries = read_feed(body, with_text=True)  # an official feed whose text may be shown
    entries = read_feed(body, with_credit=True)  # + the by-line, ONLY to decide whether to skip an item

Everything in a feed is untrusted:

  * a document with a DOCTYPE or an entity declaration is refused outright,
    so there are no external entities, no DTD to fetch and no entity bombs.
    That is checked twice (parse_xml): the bytes are looked through, and the
    XML reader itself is told to stop at the first such declaration, so the
    rule holds in whatever encoding the document is written. UTF-16 and
    UTF-32 documents (and anything else with zero bytes) are not read at all;
  * at most MAX_ENTRIES entries are read;
  * titles are stripped of markup and their entities decoded once
    (model.clean_line); a link is only handed on as text, to be checked by
    the caller (https, links.py, the source's own hosts);
  * with_text=False (every press feed) the description, the content and the
    pictures are never even looked at; nor is the by-line, unless
    with_credit=True (the few feeds whose stories are skipped by who wrote
    them: sources/press.py, SKIP). The by-line is never kept on an item.
"""

import re
import xml.etree.ElementTree as ET
import xml.parsers.expat
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from ..cameras.base import SourceError
from .model import clean_line, clean_text

MAX_ENTRIES = 60
MAX_LINK_CHARS = 600

_DECLARATION = re.compile(rb"<!\s*(DOCTYPE|ENTITY)", re.IGNORECASE)
# The namespaces whose <title> and <description> are the entry's own: RSS 2.0
# (none), RSS 1.0 and Atom. A <media:title> is a picture's caption, not a headline.
_OWN_NAMESPACES = ("", "http://purl.org/rss/1.0/", "http://www.w3.org/2005/Atom",
                   "http://purl.org/atom/ns#")
# Dublin Core: <dc:creator> is a story's by-line.
_DC = "http://purl.org/dc/elements/1.1/"
CREDIT_MAX = 120
_ISO = re.compile(r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$")


@dataclass
class Entry:
    title: str
    link: str | None
    published: float | None
    text: str | None = None
    guid: str | None = None
    credit: str | None = None       # the by-line, only with with_credit=True (never kept on an item)


def _local(tag) -> str:
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _namespace(tag) -> str:
    return tag[1:].split("}", 1)[0] if isinstance(tag, str) and tag.startswith("{") else ""


def _own(tag) -> bool:
    """Is this element in one of the feed formats' own namespaces?"""
    if not isinstance(tag, str) or not tag.startswith("{"):
        return True
    return tag[1:].split("}", 1)[0] in _OWN_NAMESPACES


class _Declares(Exception):
    pass


def _refuse(*_arguments):
    raise _Declares()


def parse_xml(body: bytes, what: str = "feed") -> ET.Element:
    """The root of an XML document that declares no DOCTYPE and no entity.
    Raises SourceError for anything else."""
    if not isinstance(body, bytes):
        raise SourceError(f"the {what} is not readable XML")
    if b"\x00" in body or body[:2] in (b"\xff\xfe", b"\xfe\xff"):
        raise SourceError(f"the {what} is in an encoding that is not read")
    if _DECLARATION.search(body):
        raise SourceError(f"the {what} declares entities, which is not read")
    # Once more, by the XML reader itself: it sees a declaration however it is spelt.
    watcher = xml.parsers.expat.ParserCreate()
    watcher.StartDoctypeDeclHandler = _refuse
    watcher.EntityDeclHandler = _refuse
    watcher.UnparsedEntityDeclHandler = _refuse
    try:
        watcher.Parse(body, True)
    except _Declares:
        raise SourceError(f"the {what} declares entities, which is not read") from None
    except (xml.parsers.expat.ExpatError, ValueError, LookupError):
        raise SourceError(f"the {what} is not readable XML") from None
    try:
        return ET.fromstring(body)
    except (ET.ParseError, ValueError, LookupError):
        raise SourceError(f"the {what} is not readable XML") from None


def _words(element) -> str:
    return "".join(element.itertext()) if element is not None else ""


def parse_time(value) -> float | None:
    """Unix seconds from an RSS date ("Tue, 01 Dec 2026 18:44:32 GMT") or an
    Atom one ("2026-12-01T20:32:53-05:00"); None when it cannot be read."""
    if not isinstance(value, str):
        return None
    value = " ".join(value.split())[:80]
    if not value:
        return None
    match = _ISO.match(value)
    if match:
        year, month, day, hour, minute, second, zone = match.groups()
        try:
            moment = datetime(int(year), int(month), int(day), int(hour), int(minute),
                              int(second or 0), tzinfo=timezone.utc)
            stamp = moment.timestamp()
        except (ValueError, OverflowError, OSError):
            return None
        if zone and zone != "Z":
            sign = 1 if zone[0] == "+" else -1
            digits = zone[1:].replace(":", "")
            stamp -= sign * (int(digits[:2]) * 3600 + int(digits[2:]) * 60)
        return stamp if _sane(stamp) else None
    try:
        if value.endswith(" Z"):
            value = value[:-2] + " +0000"
        moment = parsedate_to_datetime(value)
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        stamp = moment.timestamp()
    except (TypeError, ValueError, IndexError, OverflowError, OSError):
        return None             # an absurd date costs that one date, never the feed
    return stamp if _sane(stamp) else None


def _sane(stamp: float) -> bool:
    """Between 1990 and 2200: anything else is not a date a story carries."""
    return stamp == stamp and 631152000.0 <= stamp <= 7258118400.0


def same_link(url: str) -> str:
    """A link as the key of a story: without its fragment and its `utm_`
    parts, host in lower case."""
    parts = urlsplit(url.strip())
    query = [(name, value) for name, value in parse_qsl(parts.query, keep_blank_values=True)
             if not name.lower().startswith("utm_")]
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path, urlencode(query), ""))


def _credit_of(element) -> str | None:
    """A by-line: the text of <dc:creator> or <author>, or an Atom author's <name>."""
    name = next((child for child in element if _local(child.tag) == "name"), None)
    return clean_line(_words(name if name is not None else element), CREDIT_MAX) or None


def read_feed(body: bytes, with_text: bool = False, with_credit: bool = False,
              most: int = MAX_ENTRIES) -> list[Entry]:
    """The entries of an RSS or Atom document, in the feed's order (at most
    `most`: MAX_ENTRIES unless a source asks for more, as the CDC's list of
    travel health notices does). Raises SourceError when the document cannot
    be read at all."""
    root = parse_xml(body)
    entries: list[Entry] = []
    for element in root.iter():
        if _local(element.tag) not in ("item", "entry"):
            continue
        title = link = guid = text = credit = None
        published = None
        for child in element:
            name = _local(child.tag)
            if name in ("title", "description", "summary") and not _own(child.tag):
                continue                # <media:title>, <media:description>: a picture's, not the story's
            if name == "title" and title is None:
                title = clean_line(_words(child))
            elif name == "link" and link is None:
                href = child.get("href")
                if href is not None:
                    if child.get("rel", "alternate") == "alternate":
                        link = href
                else:
                    link = _words(child)
            elif name in ("pubdate", "published", "updated", "date") and published is None:
                published = parse_time(_words(child))
            elif name == "guid" and guid is None:
                guid = _words(child).strip()[:MAX_LINK_CHARS] or None
            elif with_text and name in ("description", "summary") and text is None:
                text = clean_text(_words(child))
            elif with_credit and credit is None and (
                    (name == "creator" and _namespace(child.tag) == _DC) or (name == "author" and _own(child.tag))):
                credit = _credit_of(child)
        link = link.strip() if isinstance(link, str) else None
        if link is not None and not 0 < len(link) <= MAX_LINK_CHARS:
            link = None
        if title:
            entries.append(Entry(title, link, published, text if with_text else None, guid,
                                 credit if with_credit else None))
        if len(entries) >= most:
            break
    return entries
