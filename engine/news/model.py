"""What a news item is, the fixed tags, and the caps. Nothing here asks anybody.

The shapes are the contract's (docs/ARCHITECTURE.md, "News"): `row()` is one
line of GET /api/news, `full()` the answer of GET /api/news/<id>, `pin()` one
circle on the map. The address an item would open is held here and NEVER
handed out: the window only learns the host name (`link_site`).
"""

import hashlib
import html
import re
import unicodedata
from dataclasses import dataclass, field
from urllib.parse import urlsplit

# The fixed tags, in the fixed order: (id on the wire, label the window shows).
TAGS = (
    ("strike", "Strike"), ("closure", "Closure"), ("port", "Port"),
    ("chokepoint", "Canal or strait"), ("weather", "Weather and hazards"),
    ("security", "Conflict and security"), ("accident", "Accident"),
    ("oil", "Oil and fuel"), ("trade", "Rates and trade"), ("air", "Air cargo"),
    ("other", "Other"),
)
TAG_IDS = tuple(tag for tag, _label in TAGS)
# A press headline with one of these is a disruption: severity 1 or 2
# (topics.press_severity), and a circle on the map when the headline also
# names a place.
DISRUPTION_TAGS = frozenset(("strike", "accident", "security", "weather", "closure"))

KINDS = ("press", "alert", "chokepoint")
LOCATED = ("source", "fixed", "headline")

TITLE_MAX = 300                 # characters of a title
PIN_TITLE_MAX = 120             # ... of the title that rides along with a pin
TEXT_MAX = 4000                 # ... of an official text
NAME_MAX = 80                   # ... of a source's or a place's name
CEILING = 300                   # items held at most
PINS_MAX = 200                  # pins in one message at most
PRESS_DAYS = 7                  # a press story leaves after this
ALERT_DAYS = 7                  # an alert leaves after this at the latest
STORM_DAYS = 30                 # ... a storm still running after this

ID_PATTERN = re.compile(r"^n:[a-z0-9-]+:[0-9a-f]{12}$")

_TAG = re.compile(r"<[^<>]{0,2000}>")
# The unseen marks that turn the reading direction round, and other format marks.
_UNSEEN = re.compile("[​-‏‪-‮⁠-⁩﻿؜­]")
_SPACES = re.compile(r"[ \t  -   　]+")


def _plain(text) -> str:
    """Markup out, entities decoded ONCE, nothing unseen left. Line breaks stay."""
    if not isinstance(text, str):
        return ""
    text = text[:200_000]
    text = re.sub(r"(?i)<\s*br\s*/?\s*>|<\s*/?\s*(p|div|li|tr|h[1-6])\b[^<>]{0,200}>", "\n", text)
    text = _TAG.sub("", text)
    text = html.unescape(text)
    text = _UNSEEN.sub("", text)
    kept = []
    for character in text:
        if character in "\n\r":
            kept.append("\n")
        elif unicodedata.category(character) in ("Cc", "Cf", "Cs", "Co", "Cn"):
            kept.append(" ")
        else:
            kept.append(character)
    return "".join(kept)


def _cut(text: str, limit: int) -> str:
    """At most `limit` characters, cut at a word, ending "..." when cut."""
    if len(text) <= limit:
        return text
    cut = text[:limit - 3]
    space = cut.rfind(" ")
    if space > limit * 0.6:
        cut = cut[:space]
    return cut.rstrip(" ,;:.-\n") + "..."


def clean_line(text, limit: int = TITLE_MAX) -> str:
    """One line of plain text: what a title, a name or a credit must be."""
    return _cut(_SPACES.sub(" ", _plain(text).replace("\n", " ")).strip(), limit)


def clean_text(text, limit: int = TEXT_MAX) -> str:
    """Plain text with its line breaks kept (never more than one empty line running)."""
    lines = [_SPACES.sub(" ", line).strip() for line in _plain(text).split("\n")]
    out: list[str] = []
    for line in lines:
        if line or (out and out[-1]):
            out.append(line)
    return _cut("\n".join(out).strip(), limit)


def make_id(source_id: str, key: str) -> str:
    """`n:<source id>:<12 hex digits>`: the start of the SHA-256 of what makes
    the item the same item (a link, an event id, a chokepoint's id)."""
    return f"n:{source_id}:{hashlib.sha256(key.encode('utf-8', 'replace')).hexdigest()[:12]}"


def ordered_tags(tags) -> list[str]:
    """The tags in the fixed order, unknown ones dropped, never empty."""
    have = set(tags or ())
    kept = [tag for tag in TAG_IDS if tag in have and tag != "other"]
    return kept or ["other"]


def _coordinate(value, limit: float) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or abs(value) > limit:
        return None
    return round(float(value), 4)


@dataclass
class NewsItem:
    kind: str                       # press | alert | chokepoint
    source_id: str                  # the status entry it belongs to
    source: str                     # the publisher's or service's name, ready to show
    key: str                        # what makes it the same item (hashed into the id)
    title: str
    published: float
    tags: list[str]
    severity: int = 0
    lat: float | None = None
    lon: float | None = None
    place: str | None = None
    located: str | None = None      # source | fixed | headline
    link: str | None = None         # the address the ENGINE would open; never sent to the window
    text: str | None = None
    credit: str = ""
    credit_link: str | None = None
    data_date: str | None = None
    also: list[str] = field(default_factory=list)
    leaves: float | None = None     # when it is dropped at the latest (Unix seconds)
    id: str = ""

    def __post_init__(self):
        self.title = clean_line(self.title, TITLE_MAX)
        self.source = clean_line(self.source, NAME_MAX)
        self.tags = ordered_tags(self.tags)
        self.severity = max(0, min(3, int(self.severity)))
        self.lat, self.lon = _coordinate(self.lat, 90.0), _coordinate(self.lon, 180.0)
        if self.lat is None or self.lon is None or self.located not in LOCATED:
            self.lat = self.lon = self.located = None
            if self.kind == "press":
                self.place = None
        self.place = clean_line(self.place, NAME_MAX) or None if self.place else None
        if self.kind == "press":
            self.text = None        # ALWAYS: a publisher's words never travel
        elif self.text is not None:
            self.text = clean_text(self.text, TEXT_MAX) or None
        self.credit = clean_line(self.credit, 400)
        if not (isinstance(self.credit_link, str) and self.credit_link.startswith("https://")):
            self.credit_link = None
        if not self.id:
            self.id = make_id(self.source_id, self.key)

    @property
    def ping(self) -> bool:
        """On the map as a pinging circle: it has a position AND is a disruption."""
        if self.lat is None or self.lon is None or self.severity < 1:
            return False
        if self.kind == "alert":
            return True
        if self.kind == "chokepoint":
            return self.severity >= 2
        return self.located == "headline" and bool(DISRUPTION_TAGS.intersection(self.tags))

    @property
    def link_site(self) -> str | None:
        """The host name of the page the engine would open, or None."""
        if not self.link:
            return None
        return (urlsplit(self.link).hostname or "").lower() or None

    def row(self) -> dict:
        return {
            "id": self.id, "kind": self.kind, "title": self.title, "source": self.source,
            "source_id": self.source_id, "also": list(self.also),
            "published": self.published, "data_date": self.data_date,
            "tags": list(self.tags), "severity": self.severity,
            "lat": self.lat, "lon": self.lon, "place": self.place, "located": self.located,
            "ping": self.ping, "link_site": self.link_site,
        }

    def full(self) -> dict:
        return {**self.row(), "text": self.text, "credit": self.credit,
                "credit_link": self.credit_link}

    def pin(self) -> list:
        return [self.id, self.lat, self.lon, self.severity, self.kind,
                _cut(self.title, PIN_TITLE_MAX)]

    def inside(self, bbox) -> bool:
        """Is its position inside (west, south, east, north)? West greater than
        east spans the 180 degree line."""
        if self.lat is None or self.lon is None:
            return False
        west, south, east, north = bbox
        if not south <= self.lat <= north:
            return False
        if east - west >= 360.0:
            return True
        if west <= east:
            return west <= self.lon <= east
        return self.lon >= west or self.lon <= east
