"""What a news item is, the fixed tags, and the caps. Nothing here asks anybody.

The shapes are the contract's (docs/ARCHITECTURE.md, "News"): `row()` is one
line of GET /api/news, `full()` the answer of GET /api/news/<id>, `pin()` one
circle on the map, `sink()` one sinking-ship marker, `alert()` one entry of
the alerts ("Alerts", "Sinking ships"). The address an item would open is
held here and NEVER handed out: the window only learns the host name
(`link_site`).
"""

import hashlib
import html
import re
import unicodedata
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from .sinking import is_sinking
from .symbols import storm_name_of, symbol_of

# The fixed tags, in the fixed order: (id on the wire, label the window shows).
TAGS = (
    ("sinking", "Sinking"),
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
LOCATED = ("source", "fixed", "headline", "ship")
# Where a sinking item stands, best first ("Sinking ships", "placement").
PLACEMENTS = ("source", "ship", "headline", "area", "list")
SINKING_SEVERITY = 2            # a sinking has happened: at least a warning
OFFICIAL_TEXT_LOOKED_AT = 500   # characters of an official text the sinking words are looked for in

TITLE_MAX = 300                 # characters of a title
PIN_TITLE_MAX = 120             # ... of the title that rides along with a pin
TEXT_MAX = 4000                 # ... of an official text
NAME_MAX = 80                   # ... of a source's or a place's name
CEILING = 3000                  # items held at most (GET /api/news answers the newest NEWS_LIMIT)
PRESS_PER_SOURCE_MAX = 100      # stories of one press feed held at most: its newest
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
    # Sinking ships ("Sinking ships"): set by the store, None for any other item.
    placement: str | None = None    # source | ship | headline | area | list
    ship_id: str | None = None
    ship_name: str | None = None
    ship_ts: float | None = None
    # Alerts ("Alerts"): set by the store when it takes the item in.
    arrival: str = "fill"           # fill (in its source's first answer since switch-on) | new
    seen: float | None = None       # when the store took it in (Unix seconds)
    # The place it was given when made (a ship placement changes `place`):
    # what tells two tellings of a story apart in the store.
    spot: str | None = None
    # ... and where that place is (only a place named in the headline): a ship
    # of the name named is pinned only if it is near it (store._ship_named).
    spot_lat: float | None = None
    spot_lon: float | None = None
    # What happened ("News symbols"): one of symbols.SYMBOLS. A source may
    # give it (GDACS by its event type); otherwise the headline's words and
    # the tags decide, when the item is made.
    symbol: str | None = None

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
        # A ship sinking: by the words of a press headline (topics.tags_of), or
        # of an official item's title and the start of its text.
        if self.kind == "alert" and "sinking" not in self.tags and is_sinking(
                self.title, (self.text or "")[:OFFICIAL_TEXT_LOOKED_AT], official=True):
            self.tags = ordered_tags([*self.tags, "sinking"])
        if "sinking" in self.tags:
            if self.kind == "press" and "accident" not in self.tags and "security" not in self.tags:
                self.tags = ordered_tags([*self.tags, "accident"])
            self.severity = max(self.severity, SINKING_SEVERITY)
        self.credit = clean_line(self.credit, 400)
        if not (isinstance(self.credit_link, str) and self.credit_link.startswith("https://")):
            self.credit_link = None
        if not self.id:
            self.id = make_id(self.source_id, self.key)
        if self.spot is None:
            self.spot = self.place
        if self.spot_lat is None and self.located == "headline":
            self.spot_lat, self.spot_lon = self.lat, self.lon
        self.symbol = symbol_of(self.title, self.tags, self.symbol)

    @property
    def sinking(self) -> bool:
        return "sinking" in self.tags

    @property
    def storm_name(self) -> str | None:
        """A tropical storm's name in its sea ("hurricane", "typhoon",
        "cyclone"), or None ("Tropical storm", and for every other symbol).
        The position is the storm's own only when the source gave it; a
        headline's place is a port it names, maybe far away, so there the
        headline's own word comes first."""
        if self.symbol != "storm":
            return None
        return storm_name_of(self.title, self.lat, self.lon, word_first=self.located != "source")

    @property
    def ping(self) -> bool:
        """On the map: it has a position AND is a disruption (a pinging
        circle), or it is about a ship sinking (a sinking marker)."""
        if self.lat is None or self.lon is None:
            return False
        if self.sinking:
            return True
        if self.severity < 1:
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

    def row(self, read: bool = False) -> dict:
        """One ROW of GET /api/news. `read`: the user has read it (the store's
        ReadMarks know; "News on the map")."""
        return {
            "id": self.id, "kind": self.kind, "title": self.title, "source": self.source,
            "source_id": self.source_id, "also": list(self.also),
            "published": self.published, "data_date": self.data_date,
            "tags": list(self.tags), "severity": self.severity,
            "lat": self.lat, "lon": self.lon, "place": self.place, "located": self.located,
            "ping": self.ping, "link_site": self.link_site,
            "sinking": self.sinking, "placement": self.placement, "ship_id": self.ship_id,
            "ship_name": self.ship_name, "ship_ts": self.ship_ts, "read": bool(read),
            "symbol": self.symbol, "storm_name": self.storm_name,
        }

    def full(self, read: bool = False) -> dict:
        return {**self.row(read), "text": self.text, "credit": self.credit,
                "credit_link": self.credit_link}

    def pin(self, read: bool = False) -> list:
        """One PIN: [id, lat, lon, severity, kind, title, tags, read, symbol, storm_name]."""
        return [self.id, self.lat, self.lon, self.severity, self.kind,
                _cut(self.title, PIN_TITLE_MAX), list(self.tags), bool(read), self.symbol, self.storm_name]

    def sink(self, read: bool = False) -> list:
        """One SINK of the "news" message: a sinking-ship marker,
        [id, lat, lon, severity, kind, title, placement, ship_id, tags, read]."""
        return [self.id, self.lat, self.lon, self.severity, self.kind,
                _cut(self.title, PIN_TITLE_MAX), self.placement,
                self.ship_id if self.placement == "ship" else None, list(self.tags), bool(read)]

    def alert(self) -> list:
        """One ALERT of the "news" message."""
        return [self.id, self.severity, self.kind, _cut(self.title, PIN_TITLE_MAX), self.source,
                self.published, self.seen, self.sinking, self.lat, self.lon]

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
