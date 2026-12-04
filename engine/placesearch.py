"""Places in the search box of the top strip, and typed positions
(docs/ARCHITECTURE.md, "Place search").

    finder = PlaceSearch(db, reader)       # db: the open place list, or None
    finder.prepare()                       # the notable index (a thread at start)
    finder.find("testhaven")               # -> [PLACE, ...], at most 8
    read_position("51.5, -0.1")            # -> (51.5, -0.1), or None

Everything is read from the place lists on this PC (places.sqlite, or the
made-up list of --source fake). Nothing is ever asked online.

A short key ("sa") would make SQLite walk thousands of names, so the
notable places (big towns, seas, ports, big airports) are kept in memory in
two sorted lists: whole names, for the prefix of a short key, and the later
words of a name ("heathrow" in "London Heathrow Airport"), for every key.
"""

import bisect
import heapq
import logging
import re
import threading

from .destination import DestinationReader, country_name, country_names, country_spellings, is_country
from .news.places import load_places
from .placedb import COUNTRY_WEIGHT, Place, PlaceDB, km_between, name_keys, normalise, weight

log = logging.getLogger(__name__)

PLACES_AT_MOST = 8           # rows of places in one answer
CANDIDATES = 60              # places taken from each way of matching before folding and ranking
SHORT_KEY = 4                # keys of up to this many characters are matched in memory (notable places)
FOLD_KM = 30.0               # two rows of one family and one name this near are one place
NEAR_KM = 50.0               # a typed position's nearest town, at most this far
CODES_AT_MOST = 3
CITY_PEOPLE = 100_000        # a town of this many is a "City"
SMALL_WEIGHT = 15_000        # an exact name of a place that weighs less counts as "starts with" (regroup)
BIG_WEIGHT = 800_000         # a later word of a place that weighs this much counts as "starts with"
COUNTRIES_STARTING = 3       # countries that only start with the key, at most
BUILTIN_WEIGHT = 2_900_000   # a built-in strait: just under a sea, so that a sea of its name (with a box) wins
COUNTRY_TOWNS_AT_LEAST = 20  # a country with fewer towns keeps Natural Earth's box (country_views)
COUNTRY_GAP_DEGREES = 5.0    # a gap this wide between a country's towns may cut off a far part ...
COUNTRY_MINOR_SHARE = 0.15   # ... holding fewer than this share of its towns
COUNTRY_MARGIN = 0.05        # room round a country's view, as a share of its span ...
COUNTRY_MARGIN_DEGREES = 0.3  # ... and at least this much
NEAR_CITY_KM = 15.0          # a typed position is "near" the biggest city this near ...
NEAR_CITY_PEOPLE = 100_000   # ... of at least this many people (London, not Lambeth), else the nearest town
REGIONS_TRIED = 3            # "Portland, ME": at most this many regions of that name or code are tried
# Words that are never the name of a big place they stand in ("Persian GULF", "Heathrow AIRPORT").
GENERIC_WORDS = frozenset((
    "SEA", "SEAS", "GULF", "BAY", "BIGHT", "STRAIT", "STRAITS", "CHANNEL", "SOUND", "OCEAN", "PASSAGE", "CANAL",
    "CAPE", "BASIN", "INLET", "LAGOON", "RIVER", "LAKE", "FJORD", "ISLAND", "ISLANDS", "AIRPORT", "AIRFIELD",
    "AERODROME", "INTERNATIONAL", "REGIONAL", "MUNICIPAL", "FIELD", "AIR BASE", "PORT", "HARBOUR", "HARBOR",
    "CITY", "NORTH", "SOUTH", "EAST", "WEST", "NORTHERN", "SOUTHERN", "EASTERN", "WESTERN", "CENTRAL", "GREAT",
    "LITTLE", "NEW", "OLD", "SAINT", "SANTA", "SANTO", "SAN", "REPUBLIC", "UNITED", "STATES", "KINGDOM",
    "THE", "AND"))

# The fly-to zoom per kind ("The fly-to rule per kind"; a typed position's is the window's, 10).
ZOOM_PORT = 12
ZOOM_AIRPORT = 12
ZOOM_COUNTRY = 4             # only when a country has no box, which is never found
_SEA_WORDS = (("STRAIT", "Strait", 7), ("STRAITS", "Strait", 7), ("SELAT", "Strait", 7), ("ESTRECHO", "Strait", 7),
              ("CHANNEL", "Channel", 7), ("SOUND", "Sound", 7), ("PASSAGE", "Passage", 7), ("CANAL", "Canal", 9),
              ("CAPE", "Cape", 9), ("GULF", "Gulf", 6), ("GOLFO", "Gulf", 6), ("GOLFE", "Gulf", 6),
              ("BAY", "Bay", 6), ("BAHIA", "Bay", 6), ("BAIA", "Bay", 6), ("OCEAN", "Ocean", 3))
ZOOM_SEA = 5
ZOOM_STRAIT = 7              # a built-in strait whose name says nothing ("Bosporus", "Kattegat")
# Natural Earth's seas that are straits although their names do not say so: a "Strait" at
# a strait's zoom, as the built-in strait of the same water ("Bosporus" and "Bosphorus" alike).
_STRAIT_NAMES = frozenset(("BOSPORUS", "BOSPHORUS", "DARDANELLES", "BAB EL MANDEB", "KATTEGAT", "SKAGERRAK",
                           "ORESUND"))
# Small words left in lower case when a name written in capitals is shown ("INDIAN OCEAN").
_SMALL_WORDS = frozenset(("of", "the", "and", "de", "del", "la", "el", "do", "da", "du"))
# Words written two ways in place names: "St John" finds Saint John, "Saint Johns" St. Johns.
_SAME_WORDS = {"ST": "SAINT", "SAINT": "ST", "STE": "SAINTE", "SAINTE": "STE", "MT": "MOUNT", "MOUNT": "MT",
               "FT": "FORT", "FORT": "FT"}
# A few short spellings of a country the lists do not hold ("UK" and "USA" are held).
_MORE_SPELLINGS = {"US": "US"}

_PORT_CODE = re.compile(r"^[A-Z]{2}[ -]?[A-Z2-9]{3}$")
_IATA = re.compile(r"^[A-Z]{3}$")
_ICAO = re.compile(r"^[A-Z]{4}$")      # letters only: four digits are the start of an MMSI, not an airfield


# ------------------------------------------------------------ typed positions

_SYMBOLS = str.maketrans({"º": "°", "˚": "°", "′": "'", "’": "'", "‘": "'", "´": "'", "`": "'",
                          "″": '"', "”": '"', "“": '"'})
_NUMBER = r"\d{1,3}(?:\.\d+)?"
# "51.5, -0.1", "51.5 -0.1", "-33.86;151.21", "51.5°, -0.1°"
_DECIMAL_PAIR = re.compile(rf"^([+-]?{_NUMBER})\s*°?\s*(?:[,;/]\s*|\s+)([+-]?{_NUMBER})\s*°?$")
_SPACERS = re.compile(r"""[°'",;/\-\s]+""")
_TOKENS = re.compile(r"\d+(?:\.\d+)?|[A-Z]+|\S")
_HEMISPHERES = {"N": ("lat", 1), "S": ("lat", -1), "E": ("lon", 1), "W": ("lon", -1)}


def _whole(text: str) -> bool:
    return "." not in text


def _degrees(numbers: list[str]) -> float | None:
    """Degrees, minutes and seconds (1 to 3 numbers) as decimal degrees, or
    None: minutes and seconds under 60, minutes only after whole degrees,
    seconds only after whole minutes."""
    if not 1 <= len(numbers) <= 3:
        return None
    if len(numbers[0].split(".")[0]) > 3 or any(len(n.split(".")[0]) > 2 for n in numbers[1:]):
        return None
    if any(not _whole(n) for n in numbers[:-1]):
        return None
    values = [float(n) for n in numbers]
    if any(v >= 60 for v in values[1:]):
        return None
    return values[0] + sum(v / 60 ** i for i, v in enumerate(values[1:], start=1))


def _in_range(lat: float, lon: float) -> bool:
    return abs(lat) <= 90 and abs(lon) <= 180


def read_position(query) -> tuple[float, float] | None:
    """A typed position as (lat, lon), or None (docs/ARCHITECTURE.md,
    "Typed positions"). Never a position: two whole numbers without letters,
    one number alone (an MMSI, an IMO), other letters or words, out of range."""
    if not isinstance(query, str) or len(query) > 64:
        return None
    text = query.translate(_SYMBOLS).strip().upper().replace("''", '"')
    if not text or not any(c.isdigit() for c in text):
        return None
    pair = _DECIMAL_PAIR.match(text)
    if pair:
        first, second = pair.group(1), pair.group(2)
        if _whole(first) and _whole(second):
            return None                                     # "12 34", "51, 0": no decimal point, no letters
        a, b = float(first), float(second)
        if _in_range(a, b):
            return a, b
        if _in_range(b, a):
            return b, a                                     # "151.21, -33.86"
        return None
    if "." not in text and not _SPACERS.search(text):
        return None                                         # "N1E2", "S6W3": a call sign's shape, not a position
    return _with_hemispheres(text)


def _with_hemispheres(text: str) -> tuple[float, float] | None:
    """ "51°30'N 0°7'W", "N51.5 W0.1", "53-36.00S 036-23.00W" (either order)."""
    tokens = _TOKENS.findall(_SPACERS.sub(" ", text))
    letters = [i for i, token in enumerate(tokens) if not token[0].isdigit()]
    if len(letters) != 2 or any(tokens[i] not in _HEMISPHERES for i in letters):
        return None
    first, second = letters
    if first == 0:                                          # the letter before its numbers
        groups = [(tokens[0], tokens[1:second]), (tokens[second], tokens[second + 1:])]
    elif second == len(tokens) - 1:                         # the letter after its numbers
        groups = [(tokens[first], tokens[:first]), (tokens[second], tokens[first + 1:second])]
    else:
        return None
    found: dict[str, float] = {}
    for letter, numbers in groups:
        if not numbers or any(not n[0].isdigit() for n in numbers):
            return None
        axis, sign = _HEMISPHERES[letter]
        value = _degrees(numbers)
        if value is None or axis in found:
            return None
        found[axis] = sign * value
    if not _in_range(found["lat"], found["lon"]):
        return None
    return found["lat"], found["lon"]


# --------------------------------------------------------------- the search


class _Notable:
    """The notable places in memory: whole names, and the later words of a
    sea's, a port's or an airport's name, each sorted by (key, -weight, id)."""

    def __init__(self, rows):
        whole, words = [], []
        for place_id, kind, name, cc, w in rows:
            key = normalise(name)
            if not key:
                continue
            whole.append((key, -w, place_id, cc))
            if kind != "town":
                parts = key.split(" ")
                for i in range(1, len(parts)):
                    words.append((" ".join(parts[i:]), -w, place_id, cc))
        whole.sort()
        words.sort()
        self.whole, self.words = whole, words

    @staticmethod
    def starting(entries, key: str, cc: str | None, limit: int) -> list[tuple[str, int, bool]]:
        """(id, weight, whole) of the entries starting with `key`, the
        weightiest first; `whole`: the key is a whole word there, not only its start."""
        start = bisect.bisect_left(entries, (key,))
        best: dict[str, tuple[int, bool]] = {}
        for entry in entries[start:]:
            text = entry[0]
            if not text.startswith(key):
                break
            if cc is not None and entry[3] != cc:
                continue
            whole = len(text) == len(key) or text[len(key)] == " "
            weight_, was = best.get(entry[2], (-1, False))
            best[entry[2]] = (max(weight_, -entry[1]), was or whole)
        chosen = heapq.nsmallest(limit, best.items(), key=lambda pair: (-pair[1][0], pair[0]))
        return [(place_id, weight_, whole) for place_id, (weight_, whole) in chosen]


class _Row:
    """One place found, while the answer is put together."""

    __slots__ = ("place", "group", "tier", "found", "match", "weight", "ids", "town", "code_hit", "name",
                 "region_name", "also")

    def __init__(self, place: Place, group: int, found: int, weight_: int, match: str = "name", tier: int = 0):
        # `found`: how it was found (0 to 3); `group`: where it is ranked (see regroup);
        # `tier`: its rank within the group (see tier_of).
        self.place, self.group, self.found, self.weight, self.match = place, group, found, weight_, match
        self.tier = tier
        self.ids = [place.id]
        self.town = None              # a code row's town
        self.code_hit = None          # the code that found it
        self.name = place.name
        self.region_name = None
        self.also = None              # the other name typed, when it is not the place's own ("Victoria")

    def order(self) -> tuple:
        return self.group, self.tier, -self.weight, self.found, normalise(self.name or ""), self.place.id


def tier_of(found: int, weight_: int, own: bool = True) -> int:
    """The rank of a place within its group (docs/ARCHITECTURE.md, "Matching"):
    0 a code, or the place's own name of a place of SMALL_WEIGHT or more;
    1 a later word moved up by regroup ("indian ocean" is the ocean before
      British Indian Ocean Territory), or the own name of a smaller place
      (the two by weight: "heathrow" is London Heathrow Airport before the
      village of Heathrow);
    2 another name of the place, not its own ("Victoria" is Hong Kong's
      other name: after every place called Victoria)."""
    if found == 0:
        return 0
    if not own:
        return 2
    return 1 if found == 3 or weight_ < SMALL_WEIGHT else 0


def regroup(group: int, weight_: int, key: str, whole: bool = False) -> int:
    """The group a place is ranked in (docs/ARCHITECTURE.md, "Matching"):
    - for a key of 1 to 3 characters, an exact name of a SMALL place counts
      as "starts with" (typing "lo" must not put the village of Lo before
      London, nor before the ships);
    - for a key of 4 characters or more, a later word of a BIG place's name
      counts as "starts with", and a WHOLE later word as its name ("heathrow"
      is London Heathrow Airport before the town of Heathrow), unless the
      word is a common one (GENERIC_WORDS: "gulf" is no name of the Persian Gulf).
    Codes stay in group 0."""
    long_key = len(key.replace(" ", "")) >= SHORT_KEY
    if group == 1 and not long_key and weight_ < SMALL_WEIGHT:
        return 2
    if group == 3 and long_key and weight_ >= BIG_WEIGHT:
        return 1 if whole and key not in GENERIC_WORDS else 2
    return group


def _found_in(key: str, names) -> tuple[int | None, bool]:
    """How a key is found among a few names written out (countries, built-in
    straits): (1 exact, 2 a name starts with it, 3 a later word starts with
    it, or None; whether it is a whole later word)."""
    if key in names:
        return 1, True
    if any(name.startswith(key) for name in names):
        return 2, False
    later = [name[i + 1:] for name in names for i, c in enumerate(name) if c == " " and name[i + 1:].startswith(key)]
    if later:
        return 3, any(len(rest) == len(key) or rest[len(key)] == " " for rest in later)
    return None, False


def _family(place: Place) -> str | None:
    """Rows of one family and one name may be one place (see PlaceSearch._fold)."""
    return {"town": "town", "port": "port", "sea": "water"}.get(place.kind)


def _fold_key(place: Place) -> str:
    keys = name_keys(place.name or "", place.kind == "port")
    return keys[-1] if keys else ""


def _same_name(family: str, one: str, other: str) -> bool:
    """Two rows' names are one place's: the same, or for two ports one word
    the longer form of the other ("Antwerp" and "Antwerpen", one harbour)."""
    if one == other:
        return True
    if family != "port" or not one or not other:
        return False
    short, long_ = sorted((one, other), key=len)
    return len(short) >= 4 and long_.startswith(short) and " " not in long_[len(short):]


def _own(place: Place, key: str, prefix: bool) -> bool:
    """`key` is the place's own name, or its first words ("New York" of New
    York City), or with `prefix` the start of it: not only one of its other
    names in the lists."""
    keys = name_keys(place.name or "", place.kind == "port")
    if prefix:
        return any(k.startswith(key) for k in keys)
    return any(k == key or k.startswith(key + " ") for k in keys)


def _variants(key: str) -> list[str]:
    """The key with "St" and "Saint" (and Ste, Mt, Ft) the other way round, when it has them."""
    words = key.split(" ")
    if len(words) < 2:
        return []
    swapped = [_SAME_WORDS.get(word, word) for word in words]
    return [" ".join(swapped)] if swapped != words else []


def _as_typed(text: str) -> str:
    """The other name a row was found by, as it was typed, each word with a capital ("victoria" -> "Victoria")."""
    words = " ".join(text.split())
    if words != words.lower():
        return words
    return " ".join(word[:1].upper() + word[1:] for word in words.split(" "))


def _shown_name(place: Place) -> str:
    """A name as shown: Natural Earth writes two oceans in capitals ("INDIAN OCEAN")."""
    name = place.name or ""
    if place.kind != "sea" or not name.isupper():
        return name
    words = name.lower().split(" ")
    return " ".join(word if n and word in _SMALL_WORDS else word[:1].upper() + word[1:] for n, word in enumerate(words))


def _without_far_parts(towns: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """A country's towns less its far-off parts: while the widest gap between
    neighbouring towns, north to south or east to west, is wider than
    COUNTRY_GAP_DEGREES and the towns on one side of it are fewer than
    COUNTRY_MINOR_SHARE of all, that side is left out (the Azores and Madeira
    for Portugal, Alaska and Hawaii for the United States, the Canaries for
    Spain, Easter Island for Chile)."""
    for _ in range(6):
        best = None
        for axis in (0, 1):
            ordered = sorted(towns, key=lambda town: town[axis])
            for i in range(1, len(ordered)):
                gap = ordered[i][axis] - ordered[i - 1][axis]
                if gap > COUNTRY_GAP_DEGREES and (best is None or gap > best[0]):
                    best = (gap, ordered, i)
        if best is None:
            break
        _, ordered, i = best
        low, high = ordered[:i], ordered[i:]
        minor, major = (low, high) if len(low) <= len(high) else (high, low)
        if len(minor) >= COUNTRY_MINOR_SHARE * len(towns):
            break
        towns = major
    return towns


def country_views(points) -> dict[str, tuple[float, float, float, float]]:
    """The box of each country where its towns are, as (west, south, east,
    north), for the countries with COUNTRY_TOWNS_AT_LEAST towns. BUILT SO
    after the real lists: Natural Earth's box of France reaches from the
    Caribbean to Reunion, the Netherlands' from Aruba, the United States'
    from the Aleutians, Portugal's from the Azores, so a fit showed half the
    world and the ping fell in the ocean. The box of its towns, less its
    far-off parts (_without_far_parts) and with a margin, is the country
    people mean. Across the 180 degree line (Fiji, Kiribati) the narrower of
    the two ways round is taken."""
    by_country: dict[str, list[tuple[float, float]]] = {}
    for cc, lat, lon in points:
        by_country.setdefault(cc, []).append((lat, lon))
    views = {}
    for cc, towns in by_country.items():
        if len(towns) < COUNTRY_TOWNS_AT_LEAST:
            continue
        plain = [lon for _, lon in towns]
        shifted = [lon + 360 if lon < 0 else lon for lon in plain]
        if max(shifted) - min(shifted) < max(plain) - min(plain):
            towns = [(lat, lon) for (lat, _), lon in zip(towns, shifted)]
        towns = _without_far_parts(towns)
        south, north = min(lat for lat, _ in towns), max(lat for lat, _ in towns)
        west, east = min(lon for _, lon in towns), max(lon for _, lon in towns)
        pad_lat = max(COUNTRY_MARGIN_DEGREES, (north - south) * COUNTRY_MARGIN)
        pad_lon = max(COUNTRY_MARGIN_DEGREES, (east - west) * COUNTRY_MARGIN)
        west, east = west - pad_lon, east + pad_lon
        if east - west >= 360:
            west, east = -180.0, 180.0
        wrap = lambda lon: round((lon + 180) % 360 - 180, 4)  # noqa: E731
        views[cc] = (wrap(west), round(max(-85.0, south - pad_lat), 4), wrap(east), round(min(85.0, north + pad_lat), 4))
    return views


def _box_middle(box) -> tuple[float, float]:
    west, south, east, north = box
    if east < west:                                         # across the 180 degree line
        east += 360
    lon = (west + east) / 2
    return (south + north) / 2, (lon + 180) % 360 - 180


class PlaceSearch:
    """Finds places in the place lists on this PC (or in none)."""

    def __init__(self, db: PlaceDB | None, reader: DestinationReader | None = None):
        self.db = db
        self.reader = reader if reader is not None else DestinationReader(db)
        self.lists = db.lists if db is not None else "none"
        self._notable: _Notable | None = None
        self._countries: list[tuple[str, str]] | None = None
        self._boxes: dict[str, tuple] = {}
        self._builtin: list[tuple[Place, set[str]]] | None = None
        self._regions: dict[str, dict[str, set[str]]] | None = None
        # A country's view where its people live (country_views), made with the notable index.
        self._views: dict[str, tuple[float, float, float, float]] = {}
        self._preparing = threading.Lock()

    # ---- made once

    @property
    def old_file(self) -> bool:
        """The real lists were built before the airport codes and the sea
        outlines were kept: "LAX" finds no airport until Update place lists."""
        return self.db is not None and self.lists == "full" and not (self.db.has_airport_codes and self.db.has_boxes)

    @property
    def ready(self) -> bool:
        """The notable index is made (short keys find more than exact names)."""
        return self._notable is not None

    def prepare(self) -> None:
        """Makes the countries' views and the notable index (0.5 to 1 s with
        the real lists). Safe to call from a thread: the real file is read with
        a connection of its own."""
        if self.db is None or self._notable is not None:
            return
        with self._preparing:
            if self._notable is not None:
                return
            try:
                self._views = country_views(self.db.town_points())
                self._load_regions()
                self._notable = _Notable(self.db.notable())
            except Exception:  # the search works without it: exact names and codes
                log.exception("places: the index of notable places could not be made")

    def start(self) -> None:
        """prepare() for the engine's start: in a thread of its own for the
        real file, at once for the made-up list in memory (tiny, and it has only
        the one connection)."""
        if self.db is None or self._notable is not None:
            return
        if self.db.path is None:
            self.prepare()
        else:
            threading.Thread(target=self.prepare, name="place-index", daemon=True).start()

    def _country_keys(self) -> list[tuple[str, str]]:
        """(spelling, cc) of the countries that have a box to fly to."""
        if self._countries is None:
            self._boxes = self.db.country_boxes()
            names = country_names()
            keys = {(normalise(name), cc) for cc, name in names.items()}
            keys |= set(country_spellings().items()) | set(_MORE_SPELLINGS.items())
            self._countries = sorted((key, cc) for key, cc in keys if key and cc in self._boxes)
        return self._countries

    def _regions_named(self, key: str) -> list[tuple[str, set[str]]]:
        """The regions a text after a comma names ("Portland, ME", "Paris,
        Texas"), as (cc, region codes), by the region's name or the letters
        after the dot of its code (US.ME); at most REGIONS_TRIED countries."""
        if self._regions is None:
            self._load_regions()
        found = (self._regions or {}).get(key, {})
        return sorted(found.items(), key=lambda pair: (pair[0] != "US", pair[0]))[:REGIONS_TRIED]

    def _load_regions(self) -> None:
        """The regions by spelling (made with the notable index, or at the first comma)."""
        regions: dict[str, dict[str, set[str]]] = {}
        for code, cc, name in self.db.regions():
            spellings = {normalise(name)}
            tail = code.split(".", 1)[-1] if "." in code else ""
            if tail.isalpha():
                spellings.add(tail.upper())
            for spelling in spellings - {""}:
                regions.setdefault(spelling, {}).setdefault(cc, set()).add(code)
        self._regions = regions

    # ---- one search

    def country_of(self, text: str) -> str | None:
        """The country a text names: its two letters, its name or another spelling."""
        key = normalise(text)
        if len(key) == 2 and is_country(key):
            return key
        return country_spellings().get(key)

    def find(self, query: str) -> list[dict]:
        """The places of a query, best first, at most PLACES_AT_MOST. After a
        comma, a country ("Brindlemouth, US") or a region ("Portland, ME",
        "Paris, Texas") narrows the list: the country first, then each region
        of that name or code, the first that finds anything. A text after the
        comma that names neither is part of the name."""
        if self.db is None or not isinstance(query, str):
            return []
        text = query.strip()
        if "," in text:
            head, tail = text.rsplit(",", 1)
            if normalise(head):
                named = self.country_of(tail)
                narrowing = [(named, None)] if named else []
                narrowing += self._regions_named(normalise(tail))
                for cc, regions in narrowing:
                    found = self._find(head, cc, regions)
                    if found:
                        return found
                if narrowing:
                    return []
        return self._find(text, None, None)

    def _find(self, text: str, cc: str | None, regions: set[str] | None) -> list[dict]:
        key = normalise(text)
        compact = key.replace(" ", "")
        if len(compact) < 2:
            return []
        long_key = len(compact) >= SHORT_KEY
        rows: dict[str, _Row] = {}

        def offer(place: Place, found: int, weight_: int, match: str = "name", whole: bool = False,
                  own: bool = True) -> _Row | None:
            if place.lat is None or place.lon is None or (cc is not None and place.cc != cc):
                return None
            if regions is not None and place.region not in regions:
                return None
            group = regroup(found, weight_, key, whole)
            if not own and not long_key:
                if found > 1:
                    return None                             # 1 to 3 letters starting another name: noise ("xx")
                group = max(group, 2)                       # ... being another name: a step down
            tier = tier_of(found, weight_, own)
            old = rows.get(place.id)
            if old is not None and (old.group, old.tier, old.found) <= (group, tier, found):
                return None
            rows[place.id] = row = _Row(place, group, found, weight_, match if own else "other", tier)
            if found == 1 and not own:
                row.also = _as_typed(text)
            return row

        self._codes(text, compact, offer)
        countries = self._find_countries(key, cc, len(compact)) if regions is None else []
        if cc is None:
            self._straits(key, offer)
        notable = self._notable
        for each in (key, *_variants(key)):
            for place, w in self.db.named(each, cc=cc, limit=CANDIDATES):
                offer(place, 1, w, own=_own(place, each, False))
            if len(compact) <= SHORT_KEY:
                starting = notable.starting(notable.whole, each, cc, CANDIDATES) if notable else []
                self._offer_ids(starting, 2, offer)
                look_further = notable is not None and len(starting) < PLACES_AT_MOST
            else:
                look_further = True
            if look_further:
                for place, w in self.db.named(each, prefix=True, cc=cc, limit=CANDIDATES):
                    offer(place, 2, w, own=_own(place, each, True))
            if notable is not None:
                self._offer_ids(notable.starting(notable.words, each, cc, CANDIDATES), 3, offer)
        kept = self._fold(sorted(rows.values(), key=_Row.order))
        ranked = sorted([*countries, *kept], key=lambda r: r[0] if isinstance(r, tuple) else r.order())
        return [self._country_place(*item[1:]) if isinstance(item, tuple) else self._place(item)
                for item in ranked[:PLACES_AT_MOST]]

    def _offer_ids(self, found: list[tuple[str, int, bool]], group: int, offer) -> None:
        places = self.db.by_ids(place_id for place_id, _, _ in found)
        for place_id, w, whole in found:
            if place_id in places:
                offer(places[place_id], group, w, whole=whole)

    def _codes(self, text: str, compact: str, offer) -> None:
        """Group 0: a port code of the code table, an airport's IATA or ICAO code."""
        typed = normalise(text)
        if _PORT_CODE.match(typed) or _PORT_CODE.match(compact):
            reading = self.reader.read_code(compact)
            if reading is not None and reading["lat"] is not None and reading["id"]:
                found = self.db.by_ids([reading["id"]]).get(reading["id"])
                if found is not None:
                    row = offer(found, 0, weight(found.kind, found.size), "code")
                    if row is not None:
                        row.code_hit = compact
                        if reading["place"]:
                            row.name, row.town = reading["place"], reading["name"]
                        else:
                            row.name = reading["name"] or found.name
                        row.region_name = reading["region"]
        for pattern, kind in ((_IATA, "iata"), (_ICAO, "icao")):
            if pattern.match(compact):
                for place in self.db.airports_by_code(compact, kind):
                    # A large airport's code is a code; a smaller one's counts as an
                    # exact name ("usa" is the United States before an airfield coded USA).
                    row = offer(place, 0 if place.size == 3 else 1, weight(place.kind, place.size), "code")
                    if row is not None:
                        row.code_hit = compact

    def _find_countries(self, key: str, cc: str | None, length: int) -> list[tuple]:
        """Countries as (order, cc, group): exact (1); from 3 characters also
        starting, or a later word starting (2, a country being big); at most
        COUNTRIES_STARTING of the latter, or "sai" would list only the Saints."""
        best: dict[str, tuple[int, int]] = {}
        for spelling, code in self._country_keys():
            if cc is not None and code != cc:
                continue
            found, whole = _found_in(key, (spelling,))
            if found is None or (found > 1 and length < 3):
                continue
            group = regroup(found, COUNTRY_WEIGHT, key, whole) if found == 3 else found
            best[code] = min((group, found), best.get(code, (9, 9)))
        # Ranked as a row (_Row.order): a later word moved up comes after the own names of its group.
        found_all = sorted(((group, tier_of(found, COUNTRY_WEIGHT), -COUNTRY_WEIGHT, found,
                             normalise(country_name(code) or code), f"c:{code}"), code, group)
                           for code, (group, found) in best.items())
        exact = [item for item in found_all if item[0][3] == 1]
        return exact + [item for item in found_all if item[0][3] > 1][:COUNTRIES_STARTING]

    def _straits(self, key: str, offer) -> None:
        """The built-in straits, canals and capes of engine/data/places.json
        (the "chokepoints" of the news), with the full lists only: Natural
        Earth lacks some that ships pass every day (the Strait of Hormuz)."""
        if self.lists != "full":
            return
        if self._builtin is None:
            self._builtin = []
            for entry in load_places():
                if entry["kind"] != "chokepoint":
                    continue
                slug = normalise(entry["name"]).lower().replace(" ", "-")
                place = Place(f"b:{slug}", "sea", entry["name"], None, None, entry["lat"], entry["lon"], False, None)
                keys = {normalise(name) for name in (entry["name"], *entry["names"])} - {""}
                self._builtin.append((place, keys))
        for place, keys in self._builtin:
            found, whole = _found_in(key, keys)
            if found is not None:
                offer(place, found, BUILTIN_WEIGHT, whole=whole)

    def _fold(self, rows: list[_Row]) -> list[_Row]:
        """One place, one row: the same family and name within FOLD_KM are one
        (seas and straits of one name are one wherever their points lie)."""
        kept: list[_Row] = []
        for row in rows:
            family = _family(row.place)
            if family is not None:
                key = _fold_key(row.place)
                twin = next((k for k in kept if _family(k.place) == family
                             and _same_name(family, _fold_key(k.place), key)
                             and (family == "water"
                                  or km_between(k.place.lat, k.place.lon, row.place.lat, row.place.lon) <= FOLD_KM)),
                            None)
                if twin is not None:
                    twin.ids.append(row.place.id)
                    continue
            kept.append(row)
            if len(kept) >= PLACES_AT_MOST * 2:
                break
        return kept

    # ---- the rows as the answer gives them

    def _country_place(self, cc: str, group: int) -> dict:
        box = self._views.get(cc) or self._boxes[cc]
        lat, lon = _box_middle(box)
        name = country_name(cc) or cc
        return {"id": f"c:{cc}", "kind": "country", "what": "Country", "name": name, "town": None,
                "region": None, "country": name, "cc": cc, "codes": [], "match": "name", "group": group,
                "lat": round(lat, 4), "lon": round(lon, 4), "bbox": list(box), "zoom": ZOOM_COUNTRY}

    def _place(self, row: _Row) -> dict:
        place, db = row.place, self.db
        what, zoom, bbox = self._what(place), ZOOM_PORT, None
        if place.kind == "airport":
            codes = db.airport_codes(place.id)
            zoom = ZOOM_AIRPORT
        else:
            codes = []
            for place_id in row.ids:
                for code in db.codes_of(place_id):
                    if code not in codes:
                        codes.append(code)
            if row.code_hit and row.code_hit in codes:
                codes.remove(row.code_hit)
                codes.insert(0, row.code_hit)
        if place.kind == "town":
            people = place.size or 0
            zoom = 9 if people >= 1_000_000 else 10 if people >= 50_000 else 11
        elif place.kind == "sea":
            bbox = db.box_of(place.id)
            zoom = self._sea_word(place)[1]
        region = row.region_name if row.region_name is not None else db.region_name(place.region)
        if region is None and place.kind == "port" and place.cc:
            region = self._region_near(place)
        name = row.name if row.name and row.name != place.name else _shown_name(place)
        return {"id": place.id, "kind": place.kind, "what": what, "name": name,
                "town": row.town, "region": region, "country": country_name(place.cc), "cc": place.cc,
                "codes": codes[:CODES_AT_MOST], "match": row.match, "group": row.group, "also": row.also,
                "lat": place.lat, "lon": place.lon, "bbox": list(bbox) if bbox else None, "zoom": zoom}

    def _region_near(self, place: Place) -> str | None:
        """A port's region: the lists give a port none, so that of the nearest
        town of its country within FOLD_KM ("Portland · Port · Maine, United
        States" and "... Oregon, United States" are two harbours, not one twice)."""
        for _, town in self.db.towns_near(place.lat, place.lon, FOLD_KM, cc=place.cc):
            if town.region:
                return self.db.region_name(town.region)
        return None

    @staticmethod
    def _sea_word(place: Place) -> tuple[str, int]:
        """A sea's word and zoom: by a word of its name ("Gulf", "Strait" ...), a
        strait whose name says nothing (_STRAIT_NAMES, a built-in strait), else a sea."""
        key = normalise(place.name or "")
        words = key.split(" ")
        found = next(((what, z) for word, what, z in _SEA_WORDS if word in words), None)
        if found is not None:
            return found
        if key in _STRAIT_NAMES or place.id.startswith("b:"):
            return "Strait", ZOOM_STRAIT
        return "Sea", ZOOM_SEA

    @classmethod
    def _what(cls, place: Place) -> str:
        if place.kind == "town":
            if not place.id.startswith("g:"):
                return "Place"
            return "City" if (place.size or 0) >= CITY_PEOPLE else "Town"
        if place.kind == "sea":
            return cls._sea_word(place)[0]
        return {"port": "Port", "airport": "Airport"}.get(place.kind, "Place")

    def near(self, lat: float, lon: float) -> dict:
        """`position` of the answer: the point, and the town it is near: the
        biggest city of NEAR_CITY_PEOPLE within NEAR_CITY_KM (London, not the
        borough of Lambeth), else the nearest town within NEAR_KM."""
        answer = {"lat": round(lat, 6), "lon": round(lon, 6), "near": None, "near_km": None}
        if self.db is None:
            return answer
        towns = self.db.towns_near(lat, lon, NEAR_KM)
        cities = [(km, town) for km, town in towns if km <= NEAR_CITY_KM and (town.size or 0) >= NEAR_CITY_PEOPLE]
        if cities:
            towns = [max(cities, key=lambda pair: (pair[1].size, -pair[0]))]
        if towns:
            km, town = towns[0]
            country = country_name(town.cc)
            answer["near"] = f"{town.name}, {country}" if country else town.name
            answer["near_km"] = round(km, 1)
        return answer
