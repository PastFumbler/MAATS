"""The place list and the headline matcher: where, if anywhere, a press
headline belongs on the map.

    place_of("Dock workers walk out at the Port of Rotterdam")
      -> Place(name="Port of Rotterdam", lat=51.95, lon=4.14, kind="port")

`engine/data/places.json` is a list written by hand from general knowledge
(ports, straits, canals, seas, a few cargo airports): name, other names,
lat, lon, kind. It is ours. No web lookup, no geocoding service, ever.

A wrong circle is worse than none, so the matcher prefers silence
(rules 1 to 6):

  1. the HEADLINE only; whole words, capitalised as written; the longest
     match wins ("Strait of Hormuz" before "Hormuz", "Gulf of Aden" before
     "Aden");
  2. a country, a continent, or a capital used for its government is not a
     place: such names are simply not in the list (Singapore, Panama and
     Djibouti are there only as "Port of ..." or "... Strait"/"... Canal");
  3. a place that is part of a ship's or a company's name gives nothing
     ("MSC Hamburg", "Hong Kong-flagged", "Norfolk Southern", "Rotterdam
     Express", "Baltic III");
  4. a place that speaks ("Rotterdam says ...") and "East of Suez" give
     nothing;
  5. a port whose name is also an ordinary word or a person (Mobile, Split,
     Bar, Santos, Hull, Darwin ...) counts only as "Port of ..." or "...
     port";
  6. two different places in one headline give nothing.

One kind of entry is knowingly rough: "off Bulgaria", "off the Yemeni coast"
and a dozen more short coasts give the sea off that coast, under a name that
says so ("Sea off Bulgaria (approximate area)"). Only coasts short enough
for one spot to be honest are in the list; "off Egypt" (two seas) or "off
Somalia" (two thousand kilometres) are not.
"""

import functools
import json
import math
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

PLACES_FILE = Path(__file__).resolve().parent.parent / "data" / "places.json"
KINDS = ("chokepoint", "waterway", "port", "airport", "sea")

# A word just BEFORE a place name that makes it a ship's or a company's name.
NAME_BEFORE = frozenset((
    "MSC", "Maersk", "CMA", "CGM", "MV", "MT", "M/V", "M/T", "Ever", "COSCO", "Cosco", "OOCL", "HMM",
    "ONE", "Evergreen", "Hapag-Lloyd", "APL", "ZIM", "Zim", "NYK", "MOL", "SS", "HMS", "USS", "USNS",
    "USCGC", "HMAS", "HMCS", "INS", "Stena", "Hai", "Ming", "Star", "Seaspan", "Hyundai", "Hanjin",
    "Viking", "Carnival", "YM", "KMTC", "PIL", "Kota", "Navios", "Torm", "Front", "Nordic", "DHT",
    "Navi", "North", "South", "East", "West", "Greater", "Lake", "Saint", "St", "San", "Puerto",
    "BW", "Cap", "Mount", "Santa", "New", "Fort", "Bank", "University", "Lloyd's",
))
# ... and "Spirit of Rotterdam", "Pride of Hull", "City of Hamburg".
_OF_BEFORE = re.compile(r"\b(Spirit|Pride|City|Star|Queen|Princess|Lady|Duke|Bank|University|East|West)\s+of\s+$")
# A capitalised word just AFTER a place name that makes it somebody's name.
NAME_AFTER = frozenset((
    "Shipping", "Shipyard", "Shipyards", "Shipbuilding", "Lines", "Line", "Express", "Southern",
    "Maritime", "Marine", "Tankers", "Bulk", "Holdings", "Group", "Exchange", "Index", "Airlines",
    "Airways", "Air", "Petroleum", "Energy", "Oil", "Gas", "Offshore", "Logistics", "Ltd", "Inc",
    "Corp", "Corporation", "Bank", "Capital", "University", "Star", "Spirit", "Pride", "Bridge",
    "Trader", "Voyager", "Maru", "Rules", "Declaration", "Agreement", "Convention", "Protocol",
    "Sud", "Times", "Containerized", "Containerised", "Commodity", "International", "Electric",
    "Steel", "Heavy", "Industries", "Motors", "Financial", "Stock", "Futures", "Summit", "Week",
    "Forum", "Conference", "Expo", "Show", "Trophy", "Cup", "United", "City", "Dry", "Freight",
    "Insurance", "Club", "Partners", "Ventures", "Investments", "Trading", "Carriers", "Navigation",
    "Ferries", "Cruises", "Towage", "Salvage", "Bunkering", "Chartering", "Shipmanagement",
    "Ocean", "Airport", "Airports", "Aviation", "Cargo", "Global", "Gateway", "Authority",
    "Island", "Islands",            # "Norfolk Island" is not Norfolk in Virginia
))
# A place that speaks or acts is a government or a company, not a spot on the map.
SPEAKS = frozenset((
    "says", "said", "warns", "urges", "vows", "slams", "accuses", "rejects", "denies", "seeks", "wants",
    "threatens", "imposes", "bans", "tells", "orders", "summons", "condemns", "retaliates", "announces",
    "signs", "sign", "agrees", "plans", "eyes", "mulls", "considers", "approves", "blames", "claims",
    "hits", "say", "warn", "urge", "vow", "agree", "plan",
))
_SUFFIX = re.compile(r"^-(flagged|based|bound|registered|owned|listed|headquartered|backed|built|linked|born)\b")
_ROMAN = re.compile(r"^(II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$")
_WORD = re.compile(r"[\w/'.-]+")


@dataclass(frozen=True)
class Place:
    name: str
    lat: float
    lon: float
    kind: str


# Small words are written "Of" and "The" in headlines that capitalise every word.
_SMALL = re.compile(r"\b(Of|The|And|De|El|Al|Du|La|Le)\b")


def _canon(text: str) -> str:
    return _SMALL.sub(lambda match: match.group(0).lower(), text)


def _fold(text: str) -> str:
    """Letters without their accents, one kind of dash and apostrophe. The
    length never changes, so positions stay true."""
    out = []
    for character in text:
        if character in "‘’ʼ`":
            out.append("'")
        elif character in "‐‑‒–—":
            out.append("-")
        elif character == " ":
            out.append(" ")
        else:
            base = unicodedata.normalize("NFKD", character)
            out.append(base[0] if len(base) > 1 and base[0].isascii() else character)
    return "".join(out)


def _forms(entry: dict) -> list[str]:
    """Every way of writing this place that counts as naming it."""
    name = entry["name"]
    forms = [name, *entry.get("names", ())]
    if entry["kind"] == "port":
        for head in ("Port of ", "Ports of "):
            if name.startswith(head):
                short = name[len(head):]
                forms += [f"{head.lower()}{short}", f"{short} Port", f"{short} port", f"{short} ports",
                          f"{short} Harbour", f"{short} Harbor", f"{short} harbour", f"{short} harbor",
                          f"{short} Container Terminal", f"{short} container terminal"]
        forms += [form.replace("Port of ", "port of ") for form in forms if form.startswith("Port of ")]
    return forms


def load_places(path: Path = PLACES_FILE) -> list[dict]:
    """The place list as written, with the entries that make no sense left out."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    kept = []
    for entry in raw if isinstance(raw, list) else ():
        if not isinstance(entry, dict):
            continue
        name, lat, lon = entry.get("name"), entry.get("lat"), entry.get("lon")
        if not isinstance(name, str) or not name.strip() or entry.get("kind") not in KINDS:
            continue
        if isinstance(lat, bool) or isinstance(lon, bool):
            continue
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            continue
        if abs(lat) > 90 or abs(lon) > 180:
            continue
        names = [n for n in entry.get("names", []) if isinstance(n, str) and n.strip()]
        kept.append({"name": name, "names": names, "lat": float(lat), "lon": float(lon),
                     "kind": entry["kind"]})
    return kept


class Matcher:
    def __init__(self, places: list[dict]):
        self.places = [Place(p["name"], p["lat"], p["lon"], p["kind"]) for p in places]
        self._by_form: dict[str, int] = {}
        for index, entry in enumerate(places):
            for form in _forms(entry):
                # The first entry to claim a way of writing keeps it.
                self._by_form.setdefault(_canon(_fold(form)), index)
        forms = sorted(self._by_form, key=len, reverse=True)
        # Whole words: no letter, digit or hyphen may touch the name on the
        # left; on the right a hyphen is let through so that "-flagged" can
        # be seen (and refused) below.
        self._pattern = re.compile(
            r"(?<![\w-])(?:" + "|".join(re.escape(form) for form in forms) + r")(?!\w)") if forms else None

    def find(self, headline: str) -> Place | None:
        """The one place this headline names, or None (also when in doubt)."""
        if self._pattern is None or not isinstance(headline, str):
            return None
        text = _canon(_fold(headline))
        found: set[int] = set()
        for match in self._pattern.finditer(text):
            if self._is_a_name(text, match.start(), match.end()):
                continue
            found.add(self._by_form[match.group(0)])
        if len(found) != 1:
            return None                 # none, or two different places: no position
        return self.places[found.pop()]

    def find_all(self, text: str) -> list[Place]:
        """Every place the text names, in the order it first names them (with the same care as find())."""
        if self._pattern is None or not isinstance(text, str):
            return []
        folded = _canon(_fold(text))
        order: list[int] = []
        for match in self._pattern.finditer(folded):
            if self._is_a_name(folded, match.start(), match.end()):
                continue
            index = self._by_form[match.group(0)]
            if index not in order:
                order.append(index)
        return [self.places[index] for index in order]

    @staticmethod
    def _is_a_name(text: str, start: int, end: int) -> bool:
        """Is the place at [start, end) part of a ship's or company's name, or
        a place that speaks?"""
        before, after = text[:start], text[end:]
        if _SUFFIX.match(after) or after.startswith("-"):
            return True                 # "Hong Kong-flagged", "Rotterdam-based", "Hamburg-Sud"
        words_before = _WORD.findall(before)
        if words_before and before.endswith(" ") and words_before[-1].strip(".'") in NAME_BEFORE:
            return True                 # "MSC Hamburg", "Maersk Rotterdam"
        if _OF_BEFORE.search(before):
            return True                 # "Spirit of ...", and "East of Suez"
        if before.rstrip().endswith(("'", '"', "“")) and not after.lstrip().startswith(("'", '"', "”")):
            return True                 # the start of a quoted name: 'Rotterdam Star'
        next_word = _WORD.match(after.lstrip(" "))
        if next_word and after[:1] in (" ", ""):
            word = next_word.group(0).strip(".,'")
            if word in NAME_AFTER or _ROMAN.match(word) or word.lower() in SPEAKS:
                return True
        return False


@functools.cache
def matcher() -> Matcher:
    return Matcher(load_places())


AREA_SUFFIX = " (approximate area)"


def is_area(place: Place | str | None) -> bool:
    """Is this one of the knowingly rough sea areas ("Sea off Malta (approximate area)")?"""
    name = place.name if isinstance(place, Place) else place
    return isinstance(name, str) and name.endswith(AREA_SUFFIX)


def nearest_place(lat: float, lon: float, within_km: float) -> tuple[Place, float] | None:
    """The port, strait, canal or cargo airport of the list nearest to a
    position, with its distance in km; None when none lies within `within_km`.
    (Seas are areas, not spots, and are not looked at.)"""
    best = None
    reach = within_km / 111.0 + 0.01     # degrees of latitude: a quick first sieve
    for place in matcher().places:
        if place.kind == "sea" or abs(place.lat - lat) > reach:
            continue
        a, b = math.radians(lat), math.radians(place.lat)
        half = (math.sin((b - a) / 2) ** 2
                + math.cos(a) * math.cos(b) * math.sin(math.radians(place.lon - lon) / 2) ** 2)
        km = 12742.0 * math.asin(min(1.0, math.sqrt(half)))
        if km <= within_km and (best is None or km < best[1]):
            best = (place, km)
    return best


def place_of(headline: str) -> Place | None:
    """Where a press headline belongs, or None. Marked "place named in the
    headline" wherever it is shown."""
    return matcher().find(headline)
