"""Reading where a ship says it is going.

The crew types the destination into the ship's radio by hand, in at most 20
characters: a port code ("NLRTM", "NL RTM"), a name ("ROTTERDAM"), "from >
to" ("FI HEL > SE GOT"), a shorthand ("R'DAM") or anything at all ("FOR
ORDERS", "XX XXX>?? ???"). This module turns that text into a place a person
can read, and, when it is clear enough, one that can be shown on the map.

docs/ARCHITECTURE.md, "Places and ship destinations", is the contract: the
steps, the words, the examples. The rules prefer silence:

- nothing is ever invented: no guess from the ship's course, no "corrected"
  spelling. A reading comes only from the text and the lists on this PC;
- anything unsure is left unread (the text is shown as sent, not clickable);
- a name alone is only ever "probably".

Nothing here goes online. The lists are the downloaded place file
(engine/placedb.py), or none; country names come from engine/data/mid.json.
"""

import functools
import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

from .placedb import Place, PlaceDB, km_between, name_keys, normalise, plain

_DATA = Path(__file__).resolve().parent / "data"

# How near a town must be to name a port, and how near two same-named
# places must be to count as one.
TOWN_KM = 30.0
SAME_SPOT_KM = 30.0
# Two places of one name that lie further apart than this are different
# places (Portland in Oregon and in Maine), even in one country.
APART_KM = 100.0
# A town this big (people) names a coded place within TOWN_KM when the
# nearest town is five times smaller.
BIG_CITY = 100_000
# A plain name read as a town (no port has that name) further away than
# this is left unread: crews type rivers, areas and home ports ("THAMES"
# found only as a town in New Zealand). A port of that name may be far.
FAR_TOWN_KM = 1500.0
# A text whose whole is no place is read by its first words only when they
# name a port or a town at least this big (people).
BIG_TOWN_FIRST_WORDS = 50_000
# ... and only when that port or town is this near the ship: such a text
# names basins and quays of the port the ship is at or close to.
FIRST_WORDS_KM = 500.0
PARSE_CACHE = 5000

# Step 3: a whole part that is one of these is not a place. A word is added
# only because crews really type it to mean "no port".
NOT_PLACES = frozenset((
    "FOR ORDERS", "FOR ORDER", "ORDERS", "AWAITING ORDERS", "TBA", "TBN", "TBC", "TBD", "SEA",
    "AT SEA", "FISHING", "FISHING GROUNDS", "FISHING GROUND", "PATROL", "SURVEY", "SEA TRIALS",
    "TRIALS", "DREDGING", "TOWAGE", "HARBOUR TOWAGE", "PILOTAGE", "SAR", "ANCHORAGE", "OPL",
    "NONE", "NIL", "NA", "UNKNOWN", "TEST", "ROUTE", "RESEARCH",
))

# Five-letter names of well-known ports and towns that look like a port code
# because their first two letters are a country (DOVER is not the Dominican
# Republic). Ours, from general knowledge. Only used without the download, or
# when the download does not know the word at all: such a word is then left
# unread rather than given a country. places.json adds its own names.
FIVE_LETTER_NAMES = frozenset((
    "DOVER", "TOKYO", "GENOA", "LAGOS", "BASRA", "VARNA", "BREDA", "BREST", "BRAKE", "MALMO",
    "MAHON", "CADIZ", "GIJON", "PALMA", "PARIS", "ROUEN", "ACCRA", "SITKA", "SALEM", "MOKPO",
    "SAKAI", "ARICA", "BAHIA", "BELEM", "NATAL", "COLON", "LIMON", "LIMBE", "SKIEN", "LULEA",
    "GAVLE", "VISBY", "STADE", "PARNU", "SOCHI", "GEBZE", "ARZEW", "NADOR", "GAETA", "PLOCE",
    "ZADAR", "SYROS", "CORFU", "PAROS", "NAXOS", "SAMOS", "CHIOS", "IMARI", "MACAU", "MUARA",
    "MERAK", "BENOA", "AMBON", "BLUFF", "SOREL", "BARRY", "TROON", "LARNE", "NEWRY", "HUSUM",
    "GHENT", "LIEGE", "NAMUR", "DELFT", "VENLO", "BASEL", "MAINZ", "NEUSS", "ESSEN", "VIDIN",
    "MANTA", "PAITA", "ZARATE", "MACAE", "SINES", "AQABA", "BEIRA", "BATAM", "SOHAR", "PECEM",
    "MUUGA", "KRIBI", "CHIBA",
    # Added by the fixer (2 December 2026): a review found these read as the
    # country of their first two letters ("PERTH - Peru", "AMUAY - Armenia").
    "PERTH", "GALLE", "GABES", "PEMBA", "BONNY", "BRASS", "SALIF", "GEOJE", "NAMPO", "MASAN",
    "ARHUS", "BLYTH", "AMUAY", "ARLES", "ASSAB", "BLAYE", "BOWEN", "BREGA", "CALVI", "COWES",
    "DERNA", "DERRY", "FOWEY", "INKOO", "LUMUT", "MARIN", "MOLDE", "PAYRA", "PRAIA", "RONNE",
    "SCAPA", "SELBY", "SIRTE", "SLIGO", "STURE", "TRURO", "VAASA", "VEJLE", "YEOSU", "ZAWIA",
))

# A spaced code ("AA XXX") that the code table does not hold is left unread
# when its three letters are a word crews type ("TO SEA", "NO ETA", "AT
# ANC", "IN TOW", "US TBA") or its two letters a short English word that is
# also a country ("TO", "NO", "AT"...). Added by the fixer, 2 December 2026:
# a review found "TO SEA" read as "TOSEA - Tonga", sure.
CREW_WORDS = frozenset((
    "SEA", "ETA", "ETD", "TOW", "ANC", "OPL", "TBA", "TBN", "TBC", "TBD", "ORD", "DES", "ARR", "DEP",
    "BER", "POB", "NIL", "NON", "ANY", "ALL", "FOR", "THE", "AND", "VIA",
))
WORD_COUNTRIES = frozenset(("TO", "NO", "AT", "IN", "BY", "MY", "SO"))

# Two-way texts ("EEVAN<>FIHEL", "DOVER<=>CALAIS"): a ferry that shuttles
# names both ends. The end it is going to is the one within this many degrees
# of its course, while it moves at least this fast; else neither is chosen.
TWO_WAY_DEGREES = 60.0
TWO_WAY_KN = 2.0
# A place of the name typed, other than a port, that lies less than half as
# far from the ship as the nearest port of that name and more than APART_KM
# from it: the port is not taken ("NEWCASTLE" in the North Sea).
TOWN_BEATS_PORT = 0.5
# Words that never name the town of a port code by being in the port's name.
_NOT_TOWN_WORDS = frozenset(("PORT", "HARBOUR", "HARBOR", "NEW", "OLD", "SAINT", "NORTH", "SOUTH", "EAST",
                             "WEST", "BAY", "CITY", "TERMINAL", "PORTO", "PUERTO", "HILL", "PONTE", "VILLA",
                             "MARINA", "SANTA", "SANTO", "LAKE", "POINT", "ISLAND", "BEACH", "RIVER", "DOCKS"))

# Country names typed after a place that are not in mid.json's spelling.
_COUNTRY_ALIASES = {
    "USA": "US", "U S A": "US", "UNITED STATES OF AMERICA": "US", "UK": "GB", "U K": "GB",
    "GREAT BRITAIN": "GB", "ENGLAND": "GB", "SCOTLAND": "GB", "WALES": "GB", "UAE": "AE",
    "U A E": "AE", "HOLLAND": "NL", "THE NETHERLANDS": "NL", "RUSSIAN FEDERATION": "RU",
    "KOREA": "KR", "REPUBLIC OF KOREA": "KR", "IVORY COAST": "CI", "TURKIYE": "TR",
    "CAPE VERDE": "CV", "BURMA": "MM", "VIET NAM": "VN", "CZECHIA": "CZ",
}

# Separators of step 2: ">" in its spellings, "/", and the words TO and VIA.
_SPLIT = re.compile(r"(<[-=]*>|=>|->|>>|>|/)|(\s+(?:TO|VIA)\s+)", re.IGNORECASE)
_TWO_WAY = re.compile(r"<[-=]*>")
_CODE_THEN_NAME = re.compile(r"^([A-Z]{2})[ -]?([A-Z2-9]{3}) ([A-Z].*)$")
_SPACED_DASH = re.compile(r"\s+-+\s+")
_TIDY_DROP = re.compile(r"[^A-Z0-9,'\- ]+")
_SPACES = re.compile(r"\s+")
_CODE = re.compile(r"^([A-Z]{2})([ -]?)([A-Z2-9]{3})$")
_LETTER = re.compile(r"[A-Z]")
_FROM = re.compile(r"^FROM\s+", re.IGNORECASE)


# --------------------------------------------------------------- countries


@functools.cache
def _countries() -> dict[str, str]:
    """Two-letter code -> English name, from mid.json: its "cc:XX" entry, else
    the first name of that code that does not end in a bracket."""
    table = json.loads((_DATA / "mid.json").read_text(encoding="utf-8"))
    names: dict[str, str] = {}
    for key, (cc, name) in table.items():
        if key.startswith("cc:"):
            names[cc] = name
    for key, (cc, name) in table.items():
        if not key.startswith("cc:") and cc not in names and not name.endswith(")"):
            names[cc] = name
    return names


@functools.cache
def _country_by_name() -> dict[str, str]:
    """Every way a country's name is written (normalised) -> its code."""
    table = json.loads((_DATA / "mid.json").read_text(encoding="utf-8"))
    found: dict[str, str] = {}
    for cc, name in _countries().items():
        found[normalise(name)] = cc
    for cc, name in table.values():
        found.setdefault(normalise(name.split(" (")[0] if name.endswith(")") else name), cc)
    for alias, cc in _COUNTRY_ALIASES.items():
        found.setdefault(alias, cc)
    return found


def country_name(cc: str | None) -> str | None:
    return _countries().get(cc) if cc else None


def country_names() -> dict[str, str]:
    """Every country's two letters -> its English name (the place search's countries)."""
    return dict(_countries())


def country_spellings() -> dict[str, str]:
    """Every way a country's name is written, normalised, -> its two letters:
    its name, mid.json's other names and the few other spellings (USA, UK, HOLLAND ...)."""
    return dict(_country_by_name())


def is_country(cc: str) -> bool:
    """A real two-letter country (one of the 250 of mid.json, AC included)."""
    return cc in _countries()


@functools.cache
def _shorthand() -> dict[str, str]:
    table = json.loads((_DATA / "shorthand.json").read_text(encoding="utf-8"))
    return {_squash(plain(key)): code for key, code in table.items()}


@functools.cache
def _known_names() -> frozenset[str]:
    """Names that must never be read as a code without the download:
    places.json (names, other names, names without "Port of") and the five-letter list."""
    names = set(FIVE_LETTER_NAMES)
    for entry in json.loads((_DATA / "places.json").read_text(encoding="utf-8")):
        for name in [entry["name"], *entry.get("names", [])]:
            key = normalise(name)
            names.add(key)
            if key.startswith("PORT OF "):
                names.add(key[len("PORT OF "):])
    return frozenset(names)


def _squash(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", text)


# ----------------------------------------------------------- the text alone


@dataclass(frozen=True, slots=True)
class Part:
    text: str       # as typed (a piece of the raw text)
    tidy: str       # accents off, upper case, only A-Z, 0-9, space and - , '
    key: str        # normalised (docs/ARCHITECTURE.md)
    via: bool       # a stop on the way ("... VIA KIEL"): never `to` or `from`


def _tidy(text: str) -> str:
    text = _TIDY_DROP.sub(" ", plain(text))
    return _SPACES.sub(" ", text).strip(" ,-'")


def _part(text: str, via: bool) -> Part:
    text = text.strip()
    bare = _FROM.sub("", text)                 # "FROM HARJUVIK > KOSKELA"
    tidy = _tidy(bare)
    return Part(text, tidy, normalise(bare), via)


def _code_shape(tidy: str) -> tuple[str, bool] | None:
    """(code, spaced) when the text is shaped like a port code of a real
    country: AAXXX (spaced False), AA XXX or AA-XXX (spaced True)."""
    found = _CODE.match(tidy)
    if not found or not is_country(found.group(1)):
        return None
    return found.group(1) + found.group(3), bool(found.group(2))


def _pieces(text: str) -> list[str]:
    """One segment cut at a dash with a space on both sides, or at dashes
    between whole codes (EEQOT-FIQHV); otherwise kept whole (ST-KALIMERA)."""
    pieces = _SPACED_DASH.split(text)
    out = []
    for piece in pieces:
        bits = piece.split("-")
        if len(bits) > 1 and all(_code_shape(_tidy(bit)) for bit in bits):
            out += bits
        else:
            out.append(piece)
    return out


@functools.lru_cache(maxsize=PARSE_CACHE)
def split(raw: str) -> tuple[Part | None, Part | None]:
    """Step 2: (to, from) of a destination text; either may be None. Parts
    with fewer than two letters are dropped (no place is one letter: "N/A"
    is not "from N to A"); a part after VIA is a stop on the way."""
    segments, start, via = [], 0, False
    for found in _SPLIT.finditer(raw):
        segments.append((raw[start:found.start()], via))
        via = bool(found.group(2)) and found.group(2).strip().upper() == "VIA"
        start = found.end()
    segments.append((raw[start:], via))
    parts = []
    for text, is_via in segments:
        for piece in _pieces(text):
            part = _part(piece, is_via)
            if len(_LETTER.findall(part.key)) >= 2:
                parts.append(part)
    route = [part for part in parts if not part.via]
    if not route:
        return None, None
    return route[-1], (route[0] if len(route) > 1 else None)


def is_two_way(raw: str) -> bool:
    """True when the text names both ends of a shuttle ("EEVAN<>FIHEL",
    "DOVER<=>CALAIS", "A <-> B"): which end is "to" is not in the text."""
    return _TWO_WAY.search(raw) is not None


def _bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """The initial great-circle course from one point to another, 0 to 360 degrees."""
    p1, p2, dl = math.radians(lat1), math.radians(lat2), math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return math.degrees(math.atan2(y, x)) % 360


def _off_course(course: float, bearing: float) -> float:
    return abs((bearing - course + 180) % 360 - 180)


# ------------------------------------------------------------- the reading


READING_KEYS = ("text", "conf", "label", "code", "name", "place", "region", "country", "cc", "kind",
                "id", "lat", "lon")


def unread(text: str) -> dict:
    return {key: (text if key == "text" else None) for key in READING_KEYS}


def _reading(text: str, conf: str, label: str, **fields) -> dict:
    reading = unread(text)
    reading.update(conf=conf, label=label, **fields)
    return reading


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _where(name: str | None, country: str | None) -> str | None:
    """"Koskela, Finland"; a place named as its country once ("Singapore", not
    "Singapore, Singapore"); the country alone when there is no name."""
    if name and country and normalise(name) != normalise(country):
        return f"{name}, {country}"
    return name or country


def _q_number(place: Place) -> int:
    try:
        return int(place.id[1:].lstrip(":Q")) if place.id.startswith("q:") else 10 ** 12
    except ValueError:
        return 10 ** 12


class DestinationReader:
    """Reads destination texts with one place list (or none)."""

    def __init__(self, db: PlaceDB | None):
        self.db = db
        self.lists = db.lists if db else "none"
        # Part of the downloaded lists did not arrive (docs/ARCHITECTURE.md, "partial").
        self.partial = bool(db is not None and db.partial)

    def read(self, raw: str, lat: float | None, lon: float | None, speed_kn, course=None) -> dict:
        """`destination` of GET /api/object (docs/ARCHITECTURE.md)."""
        near = (lat, lon) if _number(lat) and _number(lon) else None
        to_part, from_part = split(raw)
        to = self._read_part(to_part, near) if to_part else unread(raw)
        origin = self._read_part(from_part, near) if from_part else None
        two_way = None
        if origin is not None and is_two_way(raw):
            to, origin, two_way = self._which_end(to, origin, near, speed_kn, course)
        km = hours = None
        if two_way != "unsure" and near and to["lat"] is not None and to["lon"] is not None:
            km = round(km_between(near[0], near[1], to["lat"], to["lon"]), 1)
            if _number(speed_kn) and speed_kn >= 1:
                hours = round(km / (speed_kn * 1.852), 1)
        return {"raw": raw, "to": to, "from": origin, "km": km, "hours": hours, "lists": self.lists,
                "partial": self.partial, "two_way": two_way}

    def read_code(self, code: str) -> dict | None:
        """A port code typed in the search box ("Place search"): the reading of
        a code of the code table, exactly as a destination of that code reads
        ("sure", its point and its town), or None when the table does not hold it."""
        if self.db is None or not _CODE.match(code):
            return None
        code = code.replace(" ", "").replace("-", "")
        items = self.db.by_code(code)
        return self._found_code(_part(code, False), code, items) if items else None

    @staticmethod
    def _which_end(last: dict, first: dict, near, speed_kn, course) -> tuple[dict, dict, str]:
        """A two-way text ("EEVAN<>FIHEL"): the end the ship is heading for is
        `to`, the other `from`, both at most "probably" ("course"); when that
        cannot be told (moored, slow, no course, an end without a point, or
        both ends ahead or behind) the two are kept as they are and the answer
        says "unsure": the window then shows "between ... and ...", with
        nothing to click. Added by the fixer, 2 December 2026: a review saw
        a ferry heading for Tallinn shown as going to Helsinki, "sure"."""
        last, first = ({**r, "conf": "probably"} if r["conf"] == "sure" else r for r in (last, first))
        if (near is not None and _number(speed_kn) and speed_kn >= TWO_WAY_KN and _number(course)
                and 0 <= course < 360 and last["lat"] is not None and first["lat"] is not None):
            off_last = _off_course(course, _bearing(near[0], near[1], last["lat"], last["lon"]))
            off_first = _off_course(course, _bearing(near[0], near[1], first["lat"], first["lon"]))
            if off_last <= TWO_WAY_DEGREES < off_first:
                return last, first, "course"
            if off_first <= TWO_WAY_DEGREES < off_last:
                return first, last, "course"
        return last, first, "unsure"

    # --------------------------------------------------------- one part

    def _read_part(self, part: Part, near) -> dict:
        if part.key in NOT_PLACES:                              # step 3
            return unread(part.text)
        shorthand = _shorthand().get(_squash(part.tidy))       # step 4
        if shorthand:
            return self._code(part, shorthand, True, near, shorthand=True)
        shape = _code_shape(part.tidy)
        if shape:
            return self._code(part, *shape, near)
        both = self._code_then_name(part)
        if both is not None:
            return both
        return self._name(part, near)                           # step 5 (or 6: unread)

    def _code_then_name(self, part: Part) -> dict | None:
        """"EETLL TALLINN": a code in the table followed by the name of its own
        place reads as the code, "sure". Anything else after a code: None."""
        found = _CODE_THEN_NAME.match(part.tidy)
        if self.db is None or not found or not is_country(found.group(1)):
            return None
        code = found.group(1) + found.group(2)
        items = self.db.by_code(code)
        if not items:
            return None
        reading = self._found_code(part, code, items)
        key = normalise(found.group(3))
        names = {normalise(reading["name"] or "")}
        names.update(name for p in items if p.name for name in name_keys(p.name, p.port))
        if key in names:
            return reading
        if reading["lat"] is not None:
            for place in self.db.by_name(key):
                if place.located and km_between(reading["lat"], reading["lon"], place.lat, place.lon) <= TOWN_KM:
                    return reading
        return None

    def _code(self, part: Part, code: str, spaced: bool, near, shorthand: bool = False) -> dict:
        db = self.db
        if db is not None:
            items = db.by_code(code)
            if items and not spaced and near is not None and db.has_name(part.key):
                return self._code_or_name(part, code, items, near)
            if items:
                return self._found_code(part, code, items)
            # Not a code we know: a five-letter word that names a place is a name.
            if db.has_name(part.key):
                return self._name(part, near)
        if part.key in _country_by_name():
            # "LIBYA", "NIGER", "SAMOA": a country's name, never a code of the
            # country of its first two letters (added by the fixer).
            return self._name(part, near)
        if part.key in _known_names():
            return unread(part.text)
        if spaced and not shorthand and (code[2:] in CREW_WORDS or code[:2] in WORD_COUNTRIES):
            return unread(part.text)                # "TO SEA", "NO ETA", "AT ANC"
        cc = code[:2]
        # "sure" only for a shorthand, or a spaced code when there is no table
        # to look it up in: a code the table does not hold may be no code.
        sure = shorthand or (spaced and db is None)
        return _reading(part.text, "sure" if sure else "probably", f"{code} - {country_name(cc)}",
                        code=code, country=country_name(cc), cc=cc, kind="country", id=f"c:{cc}")

    def _code_or_name(self, part: Part, code: str, items: list[Place], near) -> dict:
        """A bare five-letter word that is a code AND the name of a place
        ("AUGST": a code in Australia, and Augst on the Rhine). Whichever lies
        less than half as far from the ship wins, as "probably"; when neither
        does, it is left unread."""
        coded = self._found_code(part, code, items)
        named = self._name(part, near)

        def far(reading):
            if reading["conf"] is None or reading["lat"] is None:
                return float("inf")
            return km_between(near[0], near[1], reading["lat"], reading["lon"])
        to_code, to_name = far(coded), far(named)
        if to_name * 2 < to_code:
            return named
        if to_code * 2 < to_name:
            return {**coded, "conf": "probably"}
        return unread(part.text)

    def _found_code(self, part: Part, code: str, items: list[Place]) -> dict:
        cc = code[:2]

        def best(group: list[Place]) -> Place | None:
            # Its own country's first, then the lowest Wikidata number.
            return min(group, key=lambda p: (p.cc != cc, _q_number(p), p.id)) if group else None

        located = [p for p in items if p.located]
        point = best([p for p in located if p.port]) or best(located) or best(items)
        # The town (docs/ARCHITECTURE.md): a GeoNames town beside the point
        # that bears the name of one of the code's places that is no port
        # (Rotterdam for NLRTM, whose point is the Port of Rotterdam's); else
        # the nearest GeoNames town (Lahtla beside Old Test Harbour; never an
        # airport's name, which may carry the code too); else the code's own
        # place that is no port; else the item itself.
        towns = self.db.towns_near(point.lat, point.lon, TOWN_KM, cc) if point.located else []
        own = [p for p in items if not p.port and p.name]
        own_keys = {normalise(p.name) for p in own}
        named = [town for _, town in towns if normalise(town.name) in own_keys]
        inside = self._town_in_name(towns, items)
        if named:
            name = named[0].name
        elif inside is not None:
            # A town whose name is in the port's own name ("Port of
            # Felixstowe" by Felixstowe), before any big neighbour (added by
            # the fixer: Felixstowe read "Ipswich", Sheerness "Southend-on-Sea").
            name = inside.name
        elif towns:
            # The nearest town, unless a city five times its size is also
            # within reach (CNSHA's point is an airport by Shanghai, beside
            # which lies a small town; EEHUN's a quarter of Tallinn).
            name = towns[0][1].name
            nearest_size = towns[0][1].size or 0
            big = [town for _, town in towns if (town.size or 0) >= max(BIG_CITY, 5 * nearest_size)]
            if big:
                name = max(big, key=lambda town: town.size).name
        elif own:
            name = best(own).name
        else:
            name = point.name or None               # an item may have no English name
        region = self.db.region_name(towns[0][1].region) if towns else None
        country = country_name(cc)
        label = f"{code} - {_where(name, country)}"
        return _reading(part.text, "sure", label, code=code, name=name,
                        place=point.name if point.port and point.name and point.name != name else None,
                        region=region, country=country, cc=cc,
                        kind="port" if point.port else "town", id=point.id,
                        lat=point.lat, lon=point.lon)

    @staticmethod
    def _town_in_name(towns: list[tuple[float, Place]], items: list[Place]) -> Place | None:
        """Of the towns near a code's point (nearest first), one whose whole
        name stands in the name of one of the code's items: the biggest
        ("Berlin Tempelhof Airport" is Berlin's), else the nearest. None when
        there is none."""
        names = [f" {normalise(p.name)} " for p in items if p.name]
        best = None
        for _, town in towns:
            key = normalise(town.name)
            if len(key) < 4 or key in _NOT_TOWN_WORDS:
                continue
            if any(f" {key} " in name for name in names) and (best is None or (town.size or 0) > (best.size or 0)):
                best = town
        return best

    def _name(self, part: Part, near) -> dict:
        db = self.db
        if db is None or near is None:
            return unread(part.text)
        key, only = self._country_off(part)
        if key is None or len(key) < 3 or not _LETTER.search(key):
            return unread(part.text)
        found = every = self._places_named(key, only)
        if not found and only is not None and "," not in part.tidy and not part.key.endswith(
                tuple(name for name, cc in _country_by_name().items() if cc == only)):
            # Two letters after a space that named no place of that country
            # were a cut word, not a country: read the words as they are.
            key, only = part.key, None
            found = every = self._places_named(key, only)
        first_words = False
        if not found:
            # A text cut at 20 characters names the port first and then its
            # basin ("ROTTERDAM BOTLEK BO"): the first one or two words, read
            # only as a port or a big town.
            words = key.split()
            for size in (2, 1):
                head = " ".join(words[:size])
                if len(words) > size and len(head) >= 4 and head not in NOT_PLACES:
                    every = self._places_named(head, only)
                    found = [p for p in every
                             if p.port or (p.kind == "town" and (p.size or 0) >= BIG_TOWN_FIRST_WORDS)]
                    if found:
                        key, first_words = head, True
                        break
        ports = [p for p in found if p.port]
        group = ports or [p for p in found if p.kind == "town"]
        if not group:
            return unread(part.text)
        ranked = sorted(group, key=lambda p: (km_between(near[0], near[1], p.lat, p.lon), p.id))
        chosen = ranked[0]
        nearest = km_between(near[0], near[1], chosen.lat, chosen.lon)
        for other in ranked[1:]:
            distance = km_between(near[0], near[1], other.lat, other.lon)
            if distance >= 2 * nearest:
                break
            between = km_between(chosen.lat, chosen.lon, other.lat, other.lon)
            # (Two of one name within 30 km are one place, whatever country a
            # list gave each: Algeciras' port point was tagged Gibraltar.)
            elsewhere = other.cc != chosen.cc and between > SAME_SPOT_KM
            if elsewhere or between > APART_KM:
                return unread(part.text)            # too close to call
        if chosen.port:
            # Ports first, but not when a town of that name lies much nearer
            # (added by the fixer: "NEWCASTLE" in the North Sea was Newcastle,
            # Australia, 16,700 km away, with Newcastle upon Tyne 470 km off).
            for other in found:
                if other.port or other.kind != "town":
                    continue
                if (km_between(near[0], near[1], other.lat, other.lon) < TOWN_BEATS_PORT * nearest
                        and km_between(chosen.lat, chosen.lon, other.lat, other.lon) > APART_KM):
                    return unread(part.text)
        if not chosen.port and nearest > FAR_TOWN_KM:
            return unread(part.text)                # a far town of that name ("THAMES"): too unsure
        if first_words and nearest > FIRST_WORDS_KM:
            return unread(part.text)                # "NELSON MANDELABRUG" is a bridge, not New Zealand
        conf = "probably"
        # A country's name alone ("PANAMA", "SINGAPORE") is never "sure": a
        # ship that typed "PANAMA" may be going through the canal (the fixer).
        country_alone = only is not None and _country_by_name().get(key) == only
        if only is not None and not country_alone:
            spots = [p for p in group if km_between(chosen.lat, chosen.lon, p.lat, p.lon) > SAME_SPOT_KM]
            if not spots:
                conf = "sure"
        # The name as a town of that name beside the place writes it ("Port
        # of Testhaven" is in Testhaven), else the place's own name. That
        # town also gives the country when the place's own differs (a port
        # point that a list put in the country next door).
        named = {p.id for p in every if p.kind == "town"}
        same = [town for _, town in db.towns_near(chosen.lat, chosen.lon, TOWN_KM) if town.id in named]
        cc = same[0].cc if same and same[0].cc else chosen.cc
        towns = db.towns_near(chosen.lat, chosen.lon, TOWN_KM, cc)
        if same:
            name, region = same[0].name, same[0].region
        else:
            name = chosen.name
            region = chosen.region if chosen.is_geonames_town else (towns[0][1].region if towns else None)
        code = self._code_of(chosen, every)
        country = country_name(cc) or cc
        label = (_where(name, country) + (f" ({code})" if code else "")) if country else name
        return _reading(part.text, conf, label, code=code, name=name,
                        place=chosen.name if chosen.port and chosen.name != name else None,
                        region=db.region_name(region), country=country, cc=cc,
                        kind="port" if chosen.port else "town", id=chosen.id,
                        lat=chosen.lat, lon=chosen.lon)

    def _places_named(self, key: str, only: str | None) -> list[Place]:
        """The ports and towns (with a point) one of whose names is `key`;
        only those of country `only` when it is given."""
        found = [p for p in self.db.by_name(key) if p.located]
        if not found and key.startswith(("ST ", "STE ")):
            # "ST-NAZAIRE": the lists write Saint and Sainte in full.
            full = ("SAINTE " if key.startswith("STE ") else "SAINT ") + key.split(" ", 1)[1]
            found = [p for p in self.db.by_name(full) if p.located]
        return [p for p in found if p.cc == only] if only is not None else found

    def _country_off(self, part: Part) -> tuple[str | None, str | None]:
        """(name key, country code) when the text ends in a country written as
        its two letters or its name ("BRINDLEMOUTH, US", "X UNITED STATES"),
        or is a country's name alone ("SINGAPORE": only that country's places);
        else (key, None)."""
        by_name = _country_by_name()
        if "," in part.tidy:
            before, _, after = part.tidy.rpartition(",")
            after_key, before_key = normalise(after), normalise(before)
            cc = after_key if len(after_key) == 2 and is_country(after_key) else by_name.get(after_key)
            if cc and before_key:
                return before_key, cc
            return before_key or None, None             # "HOUSTON, TX": the place before the comma
        words = part.key.split()
        if words and words[0] == "PORT" and len(words) > 2 and words[1] == "OF":
            words = words[2:]
        key = " ".join(words)
        if key in by_name:
            return key, by_name[key]
        if len(words) > 1 and len(words[-1]) == 2 and is_country(words[-1]):
            # Two letters after a space may also be what is left of a word
            # cut at 20 characters ("ROTTERDAM PRINSES AM"): see _name.
            return " ".join(words[:-1]), words[-1]
        for size in range(min(4, len(words) - 1), 0, -1):
            tail = " ".join(words[-size:])
            if tail in by_name:
                return " ".join(words[:-size]), by_name[tail]
        return key, None

    def _code_of(self, place: Place, same_name: list[Place]) -> str | None:
        """A code of the place, else of a place of the same name within 30 km
        (a town's own Wikidata item), the first in A-Z order."""
        codes = self.db.codes_of(place.id)
        if codes:
            return codes[0]
        found = set()
        for other in same_name:
            if other.id != place.id and km_between(place.lat, place.lon, other.lat, other.lon) <= SAME_SPOT_KM:
                found.update(self.db.codes_of(other.id))
        return min(found) if found else None
