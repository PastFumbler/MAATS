"""The news of an area: what the "Look for news in this area" button finds.

docs/ARCHITECTURE.md, "News for an area", is the contract.

    keywords = area_keywords(bbox, places_db)        # the names of what lies in the view, most important first
    found = find_in_area(items, keywords, bbox)      # the items held that name one of them, or lie in the view

The keywords come ONLY from the place lists on this PC: the countries, the
regions, the larger towns, the ports and the seas of the downloaded lists
(engine/placedb.py; the made-up list with --source fake), and the ports,
straits, canals, seas and cargo airports of the built-in list
(engine/data/places.json). Nothing is asked online to make them, and the
news is matched against them in memory: no publisher's search is asked
(none of them clearly allows a program to; KNOWN-ISSUES, 7 December 2026).

Matching is on whole words, whatever the case and the accents ("Göteborg"
is "Goteborg", "FIJI" is "Fiji"), with care for names that are also
ordinary words or parts of other names (the rules at `_refused` and
COMMON_WORDS below). An item is also "in the area" when its own position
lies in the view.
"""

import math
import re
from dataclasses import dataclass

from ..destination import country_name
from ..placedb import lon_ranges, normalise
from .model import NewsItem
from .places import AREA_SUFFIX, _fold, load_places

# The box asked about: no wider than this (the window asks from zoom 4, about 85 degrees across at 1920 pixels).
SPAN_LON_MAX = 150.0
SPAN_LAT_MAX = 85.0
# The keywords: at most this many of each kind, and of all together.
COUNTRIES_MAX = 8
REGIONS_MAX = 6
CITIES_MAX = 8
PORTS_MAX = 6
SEAS_MAX = 6
KEYWORDS_MAX = 32
# A town is a "larger town" from this many people, by how wide the view is (degrees of longitude).
CITY_PEOPLE = ((40.0, 250_000), (12.0, 100_000), (0.0, 20_000))
# A country without a town in the view counts when this share of its box lies in it.
COUNTRY_BOX_SHARE = 0.25
# A written name of fewer letters than this is never a keyword ("Bar", "Ely", "Hue").
LETTERS_AT_LEAST = 4
# What one answer holds at most, and how many of its keywords an item names at most.
RESULTS_MAX = 100
WHY_MAX = 3
# How much of an official text is looked at besides the title.
TEXT_LOOKED_AT = 600

# The importance of each kind (the ranking): a country, then a sea or strait, then a region, then towns and
# ports by their size.
COUNTRY_WEIGHT = 20_000_000
SEA_WEIGHT = 10_000_000
REGION_WEIGHT = 1_000_000
BUILTIN_PORT_WEIGHT = 500_000
BUILTIN_AIRPORT_WEIGHT = 300_000
PORT_RANK_WEIGHT = 20_000          # a Natural Earth port: this times its size (1 to 10)
CODED_PORT_WEIGHT = 40_000          # a Wikidata port

# Which keyword places an item without a position of its own in the view: the most precise one it names.
PRECISION = {"city": 0, "port": 0, "airport": 0, "sea": 1, "region": 2, "country": 3}

# Place names that are also ordinary words or first names: as one word on its own they find nothing
# (only a longer form does, "Port of Mobile", "Mobile Bay"). Lower case.
COMMON_WORDS = frozenset((
    "mobile", "split", "bar", "hull", "darwin", "victoria", "santos", "reading", "nice", "bath", "march",
    "deal", "sale", "wells", "orange", "florence", "said", "male", "cork", "jersey", "derby", "batman",
    "mission", "independence", "liberty", "commerce", "union", "progress", "paradise", "hope", "eagle",
    "bear", "lincoln", "jackson", "jefferson", "madison", "franklin", "clinton", "phoenix", "tyler",
    "logan", "page", "price", "post", "bend", "sandy", "rock", "rocky", "goose", "carmen", "maria",
    "santa", "isabel", "regina", "albert", "edward", "george", "james", "john", "william", "angel",
    "concord", "normal", "energy", "industry", "cargo", "port", "harbour", "harbor", "bay", "gulf", "ocean",
    "strait", "channel", "canal", "island", "islands", "north", "south", "east", "west", "central", "lake",
    "river", "city", "capital", "metro", "colon", "general", "president", "marine", "aurora", "salt", "golden",
))
# A region's name made only of these words says nothing ("Western", "Eastern District"): not a keyword.
GENERIC_REGION_WORDS = frozenset((
    "western", "northern", "eastern", "southern", "central", "district", "province", "region", "division",
    "state", "capital", "national", "territory", "upper", "lower", "north", "south", "east", "west", "the", "of",
    "and", "area", "city", "county", "municipality", "governorate", "prefecture", "department", "island", "islands",
))
# Countries whose name is also a word or a person's name: only written with a capital ("Chad", not "chad").
CAPITAL_ONLY = frozenset(("chad", "jordan", "georgia", "turkey", "niger", "guinea", "china", "cuba", "malta",
                          "polish"))
# A region whose name ends in one of these is also found by the name without it ("Sumy Oblast" by "Sumy"), but
# only written with its capital, and only when what is left is no ordinary word (COMMON_WORDS), not made only
# of GENERIC_REGION_WORDS and of at least LETTERS_AT_LEAST letters. "State", "Region", "District" and the like
# are no such ending: "Free State", "Federal District" or "Rivers State" would make "Free", "Federal" or "Rivers"
# a keyword.
REGION_SUFFIXES = ("Oblast", "Krai", "Voivodeship", "Governorate", "Prefecture", "Province")

# A word just before the name that makes it a ship's or a company's name ("MSC Fiji", "Maersk Tonga").
SHIP_BEFORE = frozenset((
    "MSC", "Maersk", "CMA", "CGM", "MV", "MT", "M/V", "M/T", "Ever", "COSCO", "Cosco", "OOCL", "HMM", "Evergreen",
    "Hapag-Lloyd", "APL", "ZIM", "Zim", "NYK", "MOL", "SS", "HMS", "USS", "USNS", "USCGC", "HMAS", "HMCS", "INS",
    "Stena", "Seaspan", "YM", "KMTC", "PIL", "Kota", "Navios", "BW", "Cap", "Viking", "Carnival", "Front",
))
# A capitalised word just before a one-word name that makes it part of a longer name ("Fort William" is not
# William, "South Sudan" not Sudan).
PART_BEFORE = frozenset((
    "North", "South", "East", "West", "Upper", "Lower", "Greater", "Saint", "St", "San", "Santa", "Fort", "Mount",
    "Lake", "Cape",
))
# Ordinary words that are also the first word of longer names ("Great Yarmouth", "Old Harbour"): they make the
# name part of a longer one only in a headline written in sentence case, and not as its first word; in a
# headline in Title Case every word has a capital ("New Fiji Rules Hit Exporters" names Fiji).
PART_BEFORE_PLAIN = frozenset(("New", "Great", "Old", "Little"))
# The names that "New" makes another place of, whatever the case of the headline ("New York" is not York).
NEW_PLACES = frozenset((
    "York", "Mexico", "Guinea", "Zealand", "Hampshire", "Orleans", "Caledonia", "Brunswick", "Wales", "England",
    "Delhi", "London", "Britain", "Jersey", "Haven", "Plymouth", "Bedford", "Westminster", "Ireland",
))
# The names that "Northern" makes another place of ("Northern Ireland" is not Ireland, "Northern Cyprus" not Cyprus);
# "Northern Mali" is still Mali.
NORTHERN_PLACES = frozenset(("Ireland", "Cyprus"))
# A few other ways a country is written in headlines. Those of fewer than LETTERS_AT_LEAST letters
# count only as written here ("US", never "us"). Accents are ignored already ("Mexico" is "México"): only
# names spelt differently are here, among them the local and the Portuguese names the regional feeds use
# (10 December 2026; Portuguese for Agência Brasil: "França" is left out, Franca is a Brazilian city).
COUNTRY_ALIASES = {
    "US": ("U.S.", "US", "USA", "EUA", "EE.UU.", "Estados Unidos"),
    "GB": ("UK", "U.K.", "Britain", "Great Britain", "British", "Reino Unido"),
    "AE": ("UAE", "Emirates", "Emirati"), "CZ": ("Czechia", "Czech"), "NL": ("Holland", "Dutch", "Holanda"),
    "RU": ("Russian",), "DE": ("German", "Alemanha"), "FR": ("French",), "CN": ("Chinese",), "IN": ("Indian",),
    "JP": ("Japanese", "Japão"),
    "BR": ("Brasil", "Brazilian"), "TR": ("Türkiye", "Turkish", "Turquia"), "PL": ("Polska", "Polish", "Polônia"),
    "EE": ("Eesti", "Estonian"), "VN": ("Việt Nam", "Viet Nam", "Vietnamese"), "UA": ("Ukrainian", "Ucrânia"),
    "MX": ("Mexican",), "AR": ("Argentine", "Argentinian"), "NG": ("Nigerian",),
    "ZA": ("South African", "África do Sul"), "EG": ("Egyptian", "Egito"), "IS": ("Icelandic",), "PG": ("PNG",),
    "FK": ("Falklands", "Malvinas"), "TH": ("Thai", "Tailândia"), "ID": ("Indonesian",), "SG": ("Singaporean",),
    "LK": ("Sri Lankan",), "IL": ("Israeli",), "IR": ("Iranian", "Irã"), "SA": ("Saudi", "Arábia Saudita"),
    "MM": ("Burma",), "CI": ("Ivory Coast",),
    "CD": ("DRC", "Democratic Republic of Congo", "Democratic Republic of the Congo"),
    "MO": ("Macau",), "CR": ("Costa Rican",), "PA": ("Panamanian",), "ES": ("Espanha", "España"),
    "IT": ("Italia",), "PY": ("Paraguai",), "UY": ("Uruguai",), "EC": ("Equador",),
    "IQ": ("Iraqi", "Iraque"), "SY": ("Syrian", "Síria"), "LB": ("Lebanese", "Líbano"), "QA": ("Qatari", "Catar"), "YE": ("Yemeni",),
    "JO": ("Jordanian",), "KW": ("Kuwaiti",), "OM": ("Omani",), "LY": ("Libyan",), "SD": ("Sudanese",),
    "MZ": ("Moçambique",), "KR": ("Coreia do Sul",),
    # More Portuguese names Agência Brasil writes often (with Irã, Iraque, Síria, Líbano, Polônia, Catar and
    # Tailândia above).
    "PH": ("Filipinas",), "CH": ("Suíça",), "GR": ("Grécia",), "BE": ("Bélgica",), "SE": ("Suécia",),
    "NO": ("Noruega",), "DK": ("Dinamarca",), "FI": ("Finlândia",), "ET": ("Etiópia",), "KE": ("Quênia",),
    "MA": ("Marrocos",), "NZ": ("Nova Zelândia",), "KP": ("Coreia do Norte",),
}
# The aliases above that are adjectives, lower case: one followed by a word of ADJECTIVE_NOT is another
# place ("Indian Ocean" is not India, "French Polynesia" not France, "German Bight" not Germany, "Argentine
# Sea" not Argentina, "Libyan Sea" not Libya).
ADJECTIVES = frozenset((
    "british", "dutch", "czech", "russian", "german", "french", "chinese", "indian", "japanese",
    "brazilian", "turkish", "polish", "estonian", "vietnamese", "ukrainian", "mexican", "argentine", "argentinian",
    "nigerian", "south african", "egyptian", "icelandic", "thai", "indonesian", "singaporean", "sri lankan",
    "israeli", "iranian", "saudi", "costa rican", "panamanian", "iraqi", "syrian", "lebanese", "emirati", "qatari",
    "yemeni", "jordanian", "kuwaiti", "omani", "libyan", "sudanese",
))
ADJECTIVE_NOT = frozenset((
    "Ocean", "Sea", "Polynesia", "Guiana", "Bight", "Gulf", "Riviera", "Columbia", "Antilles", "Virgin", "Harbor",
    "Harbour", "River", "Taipei", "Southern", "Antarctic", "Somaliland",
    "Nguyen", "Binh",                   # the Vietnamese provinces Thai Nguyen and Thai Binh are not Thailand
))
# A capitalised word just after the name that makes it a ship's name ("Fiji Express", "Tonga Maru").
SHIP_AFTER = frozenset(("Express", "Trader", "Voyager", "Maru", "Ace"))
# Words that make a ship's name too ("Tonga Star"), but are also ordinary words: only in a headline in
# sentence case ("Fiji Leader Calls Snap Election" is in Title Case and names Fiji).
SHIP_AFTER_PLAIN = frozenset(("Spirit", "Star", "Pride", "Highway", "Leader", "Glory", "Princess", "Queen"))
# A word just before a hyphen that makes a compound of the name after it ("Trans-Tonga Line").
HYPHEN_BEFORE = frozenset(("trans", "pan", "non", "ex", "sub", "saint", "st"))
# A headline in Title Case: at least this share of its words (but the small ones) begin with a capital.
TITLE_CASE_SHARE = 0.8
_OF_BEFORE = re.compile(r"\b(Spirit|Pride|Star|Queen|Princess|Lady|Duke)\s+of\s+$")
_STRAIT_OF_BEFORE = re.compile(r"\bStrait\s+of\s+$", re.IGNORECASE)
_PORTS_AUTHORITY_AFTER = re.compile(r"^\s+Ports?\s+Authority\b", re.IGNORECASE)
_SUFFIX = re.compile(r"^-(flagged|registered|owned|listed|crewed|operated|managed)\b", re.IGNORECASE)
_ROMAN = re.compile(r"^(II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$")
_WORD = re.compile(r"[\w/'.-]+")
_SMALL_WORDS = frozenset(("of", "the", "and", "de", "del", "la", "el", "do", "da", "du", "al"))
# Words that stay small in a headline in Title Case.
_TITLE_SMALL = _SMALL_WORDS | frozenset((
    "a", "an", "or", "but", "nor", "in", "on", "at", "to", "for", "by", "as", "with", "from", "into", "over", "off",
    "per", "via", "vs", "up", "out", "is", "are",
))
# The closing quote of a quoted name: one to three words with a capital (or digits), then the quote
# ("'Fiji Star' rescued"; not '"Fiji will reopen," minister says').
_QUOTE_CLOSED = re.compile(r"^(?: +[A-Z0-9][\w/-]*){1,3}['\"\u201d]")
_PORT_HEAD = re.compile(r"^(?:Ports? of|Harbou?r of)\s+(.+)$", re.IGNORECASE)
_PORT_TAIL = re.compile(r"^(.+?)\s+(?:Port|Harbou?r|Container Terminal)$", re.IGNORECASE)


@dataclass
class Keyword:
    name: str                       # as shown ("Fiji", "Port of Navutoka", "Vatoa Passage")
    kind: str                       # country | region | city | port | airport | sea
    lat: float                      # a point of it INSIDE the view: where an item that names it is pinged
    lon: float
    weight: float                   # the ranking
    forms: tuple[tuple[str, bool], ...]   # (a way of writing it, accents folded; True: only with a capital)

    def wire(self) -> dict:
        return {"name": self.name, "kind": self.kind}


@dataclass
class Found:
    item: NewsItem
    why: list[str]                  # the keywords it names, in its own order, at most WHY_MAX
    in_view: bool                   # its own position lies in the view
    lat: float                      # where its ping goes: its own position in the view, else its most precise keyword
    lon: float
    at: str                         # "own", or the name of the keyword it is pinged at


# ------------------------------------------------------------------ the box


def bbox_problem(bbox) -> str | None:
    """Why a box cannot be asked about, or None: four finite numbers, west
    and east from -180 to 180 (west greater than east spans the 180 degree
    line) and not equal (180 and -180 are the same line), south below north,
    and not wider than the limits."""
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return "the box is four numbers: west, south, east, north"
    # (The size first: math.isfinite(10**400) cannot even turn it into a float.)
    if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) <= 360
               and math.isfinite(value) for value in bbox):
        return "the box is four numbers: west, south, east, north"
    west, south, east, north = bbox
    if not (-180 <= west <= 180 and -180 <= east <= 180 and -90 <= south < north <= 90):
        return "the box lies outside the world, or its south is not below its north"
    if span_of(west, east) <= 0:
        return "the box has no width: its west and east are the same"
    if north - south > SPAN_LAT_MAX or span_of(west, east) > SPAN_LON_MAX:
        return f"the box is wider than {SPAN_LON_MAX:.0f} by {SPAN_LAT_MAX:.0f} degrees: zoom in"
    return None


def span_of(west: float, east: float) -> float:
    return east - west if west <= east else east + 360.0 - west


def inside(lat: float, lon: float, bbox) -> bool:
    west, south, east, north = bbox
    return south <= lat <= north and any(low <= lon <= high for low, high in lon_ranges(west, east))


def _overlap(box, bbox) -> tuple[float, tuple[float, float]] | None:
    """The share of `box` (west, south, east, north) that lies in the view,
    and the middle of that part; None when none does."""
    west, south, east, north = box
    low_lat, high_lat = max(south, bbox[1]), min(north, bbox[3])
    if high_lat <= low_lat:
        return None
    # A box across the 180 degree line is in two pieces: their widths add up; the middle is that of the wider.
    area = 0.0
    widest = 0.0
    middle = None
    for a, b in lon_ranges(west, east):
        for c, d in lon_ranges(bbox[0], bbox[2]):
            left, right = max(a, c), min(b, d)
            if right > left:
                if middle is None or right - left > widest:
                    middle = ((low_lat + high_lat) / 2, (left + right) / 2)
                    widest = right - left
                area += right - left
    if middle is None:
        return None
    whole = max(1e-9, span_of(west, east)) * max(1e-9, north - south)
    return area * (high_lat - low_lat) / whole, middle


# ------------------------------------------------------------------ the keywords


def _shown(name: str) -> str:
    """Natural Earth writes some seas in capitals ("CORAL SEA"): shown as "Coral Sea"."""
    if not name.isupper():
        return name
    words = name.lower().split(" ")
    return " ".join(word if n and word in _SMALL_WORDS else word[:1].upper() + word[1:] for n, word in enumerate(words))


def _forms(*texts: str, country: bool = False, exact=()) -> tuple[tuple[str, bool], ...]:
    """The ways of writing a keyword that may find it: accents folded, spaces
    squeezed; a single word of fewer than LETTERS_AT_LEAST letters, or one of
    COMMON_WORDS, is left out; a country of CAPITAL_ONLY needs its capital.
    `exact`: other ways of writing it that count only exactly as written."""
    # (Folded like the headline, so that a short one with an accent, "Irã", is found at all.)
    forms: list[tuple[str, bool]] = [(_fold(text), True) for text in exact
                                     if sum(character.isalpha() for character in text) < LETTERS_AT_LEAST]
    texts = (*texts, *(text for text in exact if sum(character.isalpha() for character in text) >= LETTERS_AT_LEAST))
    for text in texts:
        if not isinstance(text, str):
            continue
        # ("Ho Chi Minh City (HCMC)" is written without its brackets.)
        form = " ".join(_fold(re.sub(r"\s*\([^()]*\)", "", text)).split())
        if sum(character.isalpha() for character in form) < LETTERS_AT_LEAST:
            continue
        single = not re.search(r"[\s-]", form)
        low = form.lower()
        if single and low in COMMON_WORDS:
            continue
        capital = single and country and low in CAPITAL_ONLY
        if (form, capital) not in forms:
            forms.append((form, capital))
    return tuple(forms)


def _region_forms(name: str) -> tuple[tuple[str, bool], ...]:
    """A region by its name, and by its name without an ending of REGION_SUFFIXES, with its capital only
    ("Sumy Oblast" is also "Sumy", never "sumy")."""
    forms = _forms(name)
    words = name.split()
    if len(words) < 2 or words[-1].lower() not in {suffix.lower() for suffix in REGION_SUFFIXES}:
        return forms
    short = " ".join(_fold(" ".join(words[:-1])).split())
    if sum(character.isalpha() for character in short) < LETTERS_AT_LEAST or short.lower() in COMMON_WORDS:
        return forms
    if set(re.findall(r"[a-z]+", short.lower())) <= GENERIC_REGION_WORDS:
        return forms
    if any(form.lower() == short.lower() for form, _capital in forms):
        return forms
    return (*forms, (short, True))


def _port_forms(name: str, others=()) -> tuple[tuple[str, bool], ...]:
    """A port by its name and by its town's ("Port of Navutoka" is also "Navutoka")."""
    shorter = []
    for text in (name, *others):
        for pattern in (_PORT_HEAD, _PORT_TAIL):
            match = pattern.match(text)
            if match:
                shorter.append(match.group(1))
    return _forms(name, *others, *shorter)


def city_people(bbox) -> int:
    span = span_of(bbox[0], bbox[2])
    return next((people for wider, people in CITY_PEOPLE if span > wider), CITY_PEOPLE[-1][1])


def area_keywords(bbox, places=None, builtin: list[dict] | None = None, *, contains=None) -> list[Keyword]:
    """The names of what lies in the view, most important first, at most
    KEYWORDS_MAX: from the place lists (`places`, a PlaceDB, or None without
    them) and the built-in list. Runs in a thread (it reads the place file).
    `contains(lat, lon)`: a watched area drawn by hand (engine/news/watched.py) keeps only the places whose
    point lies inside its shape, BEFORE the ranking and the caps (so a thin shape keeps its own names)."""
    candidates: list[Keyword] = []
    if places is not None:
        candidates += _from_lists(bbox, places)
    candidates += _from_builtin(bbox, load_places() if builtin is None else builtin)
    if contains is not None:
        candidates = [keyword for keyword in candidates if contains(keyword.lat, keyword.lon)]
    caps = {"country": COUNTRIES_MAX, "region": REGIONS_MAX, "city": CITIES_MAX, "port": PORTS_MAX,
            "airport": PORTS_MAX, "sea": SEAS_MAX}
    taken: dict[str, int] = {}
    seen: set[str] = set()
    chosen: list[Keyword] = []
    for keyword in sorted(candidates, key=lambda one: (-one.weight, one.name)):
        key = normalise(keyword.name)
        group = "port" if keyword.kind == "airport" else keyword.kind
        if not keyword.forms or key in seen or taken.get(group, 0) >= caps[keyword.kind]:
            continue
        # A way of writing it that a keyword ranked higher already has: that one finds it.
        forms = tuple(form for form in keyword.forms
                      if not any(form[0].lower() == other[0].lower() for kept in chosen for other in kept.forms))
        if not forms:
            continue
        keyword.forms = forms
        seen.add(key)
        taken[group] = taken.get(group, 0) + 1
        chosen.append(keyword)
        if len(chosen) == KEYWORDS_MAX:
            break
    return chosen


def _from_lists(bbox, places) -> list[Keyword]:
    facts = places.area_facts(bbox, city_people(bbox), CITIES_MAX * 3, PORTS_MAX * 3)
    found: list[Keyword] = []
    by_country: dict[str, list] = {}
    by_region: dict[str, list] = {}
    for (cc, region), (count, people, most, lat, lon) in facts["groups"].items():
        if cc:
            held = by_country.setdefault(cc, [0, 0, -1, lat, lon])
            held[0] += count
            held[1] += people
            if most > held[2]:
                held[2:] = [most, lat, lon]
        if region:
            held = by_region.setdefault(region, [0, -1, lat, lon])
            held[0] += people
            if most > held[1]:
                held[1:] = [most, lat, lon]
    # A country without a town in the view, most of whose box is in it: an island state in the sea.
    for cc, box in facts["countries"].items():
        if cc in by_country:
            continue
        part = _overlap(box, bbox)
        if part and part[0] >= COUNTRY_BOX_SHARE:
            by_country[cc] = [0, 0, -1, *part[1]]
    for cc, (_count, people, _most, lat, lon) in by_country.items():
        name = country_name(cc)
        if name:
            found.append(Keyword(name, "country", lat, lon, COUNTRY_WEIGHT + people,
                                 _forms(name, country=True, exact=COUNTRY_ALIASES.get(cc, ()))))
    for code, (people, _most, lat, lon) in by_region.items():
        name = facts["regions"].get(code)
        if name and not set(re.findall(r"[a-z]+", _fold(name).lower())) <= GENERIC_REGION_WORDS:
            found.append(Keyword(name, "region", lat, lon, REGION_WEIGHT + people, _region_forms(name)))
    for _id, name, _cc, _region, lat, lon, size in facts["cities"]:
        found.append(Keyword(name, "city", lat, lon, float(size), _forms(name)))
    for _id, name, _cc, lat, lon, size in facts["ports"]:
        weight = (PORT_RANK_WEIGHT * size if size else CODED_PORT_WEIGHT) - _from_centre(lat, lon, bbox)
        found.append(Keyword(name, "port", lat, lon, weight, _port_forms(name)))
    for _id, name, lat, lon, *box in facts["seas"]:
        point = (lat, lon) if lat is not None and lon is not None and inside(lat, lon, bbox) else None
        if point is None and all(isinstance(value, (int, float)) for value in box):
            part = _overlap(tuple(box), bbox)
            point = part[1] if part else None
        if point is not None:
            shown = _shown(name)
            found.append(Keyword(shown, "sea", point[0], point[1], SEA_WEIGHT - _from_centre(*point, bbox),
                                 _forms(shown)))
    return found


def _from_centre(lat: float, lon: float, bbox) -> float:
    """How far a point lies from the middle of the view (km): among places of
    the same importance, those nearer the middle come first."""
    west, south, east, north = bbox
    middle_lat = (south + north) / 2
    middle_lon = west + span_of(west, east) / 2
    a, b = math.radians(lat), math.radians(middle_lat)
    half = (math.sin((b - a) / 2) ** 2
            + math.cos(a) * math.cos(b) * math.sin(math.radians(middle_lon - lon) / 2) ** 2)
    return 12742.0 * math.asin(min(1.0, math.sqrt(half)))


def _from_builtin(bbox, entries: list[dict]) -> list[Keyword]:
    found = []
    for entry in entries:
        name, lat, lon, kind = entry["name"], entry["lat"], entry["lon"], entry["kind"]
        if name.endswith(AREA_SUFFIX) or not inside(lat, lon, bbox):
            continue
        others = [other for other in entry.get("names", ()) if not other.lower().startswith("off ")]
        nearer = -_from_centre(lat, lon, bbox)
        if kind == "port":
            found.append(Keyword(name, "port", lat, lon, BUILTIN_PORT_WEIGHT + nearer, _port_forms(name, others)))
        elif kind == "airport":
            found.append(Keyword(name, "airport", lat, lon, BUILTIN_AIRPORT_WEIGHT + nearer, _forms(name, *others)))
        else:                                   # chokepoint, waterway, sea
            found.append(Keyword(name, "sea", lat, lon, SEA_WEIGHT + 20_000 + nearer, _forms(name, *others)))
    return found


# ------------------------------------------------------------------ matching


class AreaMatcher:
    """Finds which keywords a text names: whole words, whatever the case and the accents."""

    def __init__(self, keywords: list[Keyword]):
        self.keywords = keywords
        self._any_case: dict[str, int] = {}
        self._capital: dict[str, int] = {}
        for index, keyword in enumerate(keywords):
            for form, capital in keyword.forms:
                if capital:
                    self._capital.setdefault(form, index)
                else:
                    self._any_case.setdefault(form.casefold(), index)
        self._patterns = []
        for table, flags in ((self._any_case, re.IGNORECASE), (self._capital, 0)):
            if table:
                forms = sorted({form for form in (self._original(table, flags))}, key=len, reverse=True)
                self._patterns.append((re.compile(
                    r"(?<!\w)(?:" + "|".join(re.escape(form) for form in forms) + r")(?!\w)", flags), table, flags))

    def _original(self, table, flags):
        if flags:
            return [form for keyword in self.keywords for form, capital in keyword.forms if not capital]
        return list(table)

    def find(self, text: str) -> list[int]:
        """The keywords the text names (their indexes), in the order it names them."""
        if not isinstance(text, str) or not text:
            return []
        folded = _fold(text)
        hits: list[tuple[int, int, int]] = []
        for pattern, table, flags in self._patterns:
            for match in pattern.finditer(folded):
                if _refused(folded, match.start(), match.end()):
                    continue
                key = match.group(0).casefold() if flags else match.group(0)
                index = table.get(key)
                if index is not None:
                    hits.append((match.start(), match.end(), index))
        order: list[int] = []
        for start, end, index in sorted(hits):
            # A name found inside a longer one found too is part of it: the longer wins ("Guinea" in
            # "Equatorial Guinea" or "Guinea-Bissau", whose forms the two patterns find apart).
            if any(other_start <= start and end <= other_end and other_end - other_start > end - start
                   for other_start, other_end, _other in hits):
                continue
            if index not in order:
                order.append(index)
        return order


def _title_case(line: str) -> bool:
    """Is a headline written in Title Case ("Fiji Leader Calls Snap Election"),
    where a capital says nothing about a name? Small words ("of", "in") aside,
    at least TITLE_CASE_SHARE of at least three words begin with a capital."""
    words = [word for word in re.findall(r"[^\W\d_][\w'-]*", line) if word.lower() not in _TITLE_SMALL]
    return len(words) >= 3 and sum(word[0].isupper() for word in words) >= TITLE_CASE_SHARE * len(words)


def _refused(text: str, start: int, end: int) -> bool:
    """Is the name at [start, end) part of a ship's or company's name, of a
    longer place name, of a compound ("Trans-Tonga"), an adjective of another
    place ("Indian Ocean"), or a flag ("Fiji-flagged": the ship may be
    anywhere)? Only its own line is looked at (the title, the place and an
    official text are lines of their own)."""
    name = text[start:end]
    before = text[text.rfind("\n", 0, start) + 1:start]
    after = text[end:].split("\n", 1)[0]
    if _SUFFIX.match(after):
        return True
    title = None
    words_before = _WORD.findall(before)
    if words_before and before.endswith(" "):
        last = words_before[-1].strip(".'")
        if last in SHIP_BEFORE:
            return True                 # "MSC Fiji"
        single = not re.search(r"[\s-]", name)
        if last in PART_BEFORE and single:
            return True                 # "South Sudan" is not Sudan
        if last == "Northern" and name[:1].upper() + name[1:].lower() in NORTHERN_PLACES:
            return True                 # "Northern Ireland" is not Ireland
        if last in PART_BEFORE_PLAIN and single:
            if last == "New" and name[:1].upper() + name[1:].lower() in NEW_PLACES:
                return True             # "New York" is not York
            title = _title_case(before + name + after)
            if not title and len(words_before) > 1:
                return True             # "the floods of Great Yarmouth" (but "New Fiji Rules Hit Exporters" names Fiji)
    compound = re.search(r"([^\W\d_]+)-$", before)
    if compound and compound.group(1).lower() in HYPHEN_BEFORE:
        return True                     # "Trans-Tonga Line" (but "China-US talks" names the US)
    if _OF_BEFORE.search(before):
        return True                     # "Spirit of Tonga"
    if name.casefold() == "georgia" and (_STRAIT_OF_BEFORE.search(before) or _PORTS_AUTHORITY_AFTER.match(after)):
        return True                     # "Strait of Georgia" (Canada), "Georgia Ports Authority" (the US state)
    opened = before.rstrip(" ")
    if opened[-1:] in ("'", '"', "“") and not (opened[-1:] == "'" and opened[-2:-1].isalpha()):
        # (An apostrophe after a letter is not a quote: "Dockers' Brodvice blockade".)
        if _QUOTE_CLOSED.match(after):
            return True                 # a quoted name: 'Fiji Star' (but not '"Fiji will reopen," minister says')
    if name.lower() in ADJECTIVES:
        other = re.match(r" +([^\W\d_]+)", after)
        if other and other.group(1)[:1].upper() + other.group(1)[1:].lower() in ADJECTIVE_NOT:
            return True                 # "Indian Ocean" is not India, "French Polynesia" not France
    next_word = _WORD.match(after.lstrip(" "))
    if next_word and after[:1] in (" ", ""):
        word = next_word.group(0).strip(".,'")
        if word in SHIP_AFTER or _ROMAN.match(word):
            return True                 # "Navutoka Express", "Tonga II"
        if word in SHIP_AFTER_PLAIN:
            if title is None:
                title = _title_case(before + name + after)
            if not title:
                return True             # "Tonga Star rescued" (but "Fiji Leader Calls Snap Election" names Fiji)
    return False


def _texts(item: NewsItem) -> str:
    """What of an item is matched: its title and its place; for an official item also the start of its text."""
    parts = [item.title, item.place or ""]
    if item.kind != "press" and item.text:
        parts.append(item.text[:TEXT_LOOKED_AT])
    return "\n".join(parts)


def find_in_area(items: list[NewsItem], keywords: list[Keyword], bbox, *, contains=None,
                 most: int | None = RESULTS_MAX) -> list[Found]:
    """The items that name a keyword or whose own position lies in the view,
    newest first, at most RESULTS_MAX; each with the keywords it names and where its ping goes.
    A watched area (engine/news/watched.py) gives its own `contains(lat, lon)` (a shape drawn by hand)
    and no cap (`most=None`); left out, the view's box and RESULTS_MAX, as "Look for news in this area"."""
    matcher = AreaMatcher(keywords)
    found: list[Found] = []
    if contains is None:
        def contains(lat, lon):
            return inside(lat, lon, bbox)
    for item in sorted(items, key=lambda one: (-one.published, one.id)):
        named = [keywords[index] for index in matcher.find(_texts(item))]
        in_view = item.lat is not None and item.lon is not None and contains(item.lat, item.lon)
        if not named and not in_view:
            continue
        if in_view:
            lat, lon, at = item.lat, item.lon, "own"
        else:
            best = min(named, key=lambda keyword: (PRECISION[keyword.kind], -keyword.weight))
            lat, lon, at = best.lat, best.lon, best.name
        found.append(Found(item, [keyword.name for keyword in named][:WHY_MAX], in_view, lat, lon, at))
        if most is not None and len(found) == most:
            break
    return found


# What of an item is matched, by its public name (engine/news/watched.py matches with it too).
item_texts = _texts
