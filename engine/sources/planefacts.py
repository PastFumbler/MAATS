"""What the plane filter knows about a plane (docs/ARCHITECTURE.md, "Plane
filters", "The facts"): the airline its callsign names, its ICAO type code and
that code's family, the country that handed out its radio address, and what
kind of plane it is; and the shape the map draws it as ("Plane shapes").
Worked out from what the feed itself sends; nothing is fetched, and nothing is
looked up about a plane hidden at its owner's request beyond what the feed
shows of it.

Three small tables in engine/data, read once when this module is imported:

- plane_types.txt: type code, class, wingspan, family, shape (hand-written, MIT);
- airlines.tsv: airline designators and names (from Wikidata, CC0; built by
  tools/make_airlines.py);
- icao_addresses.txt: the blocks of radio addresses each country hands out
  (from ICAO Annex 10, hand-written, MIT).

A table that cannot be read is simply empty: the facts are then "not known".
"""

import bisect
import re
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"

# Only airline-style callsigns (three letters, then the flight number) name an
# airline: "BAW123" is British Airways, "GABCD" (a registration) and "SAVAGE92"
# (a military crew's word) name none.
AIRLINE_CALLSIGN = re.compile(r"^[A-Z]{3}[0-9][0-9A-Z]{0,4}$")
_TYPE_CODE = re.compile(r"[A-Z0-9]{2,4}")
_HEX = re.compile(r"[0-9a-f]{6}")
# The feed's size categories that say "no information".
_NO_CATEGORY = ("", "A0", "B0")
# Glider, balloon or airship, unmanned aircraft.
_GLIDER_CATEGORIES = ("B1", "B2", "B6")
# What only an airliner-sized plane sends about itself (over 34 tonnes).
LARGE_CATEGORIES = ("A3", "A4", "A5")
# The shape a size category gives a plane whose type says nothing (docs/ARCHITECTURE.md,
# "Plane shapes", "Which shape"). A0, B0, B3 (parachutist), B5 and B7 (space) give none.
SHAPE_BY_CATEGORY = {"A1": "prop1", "A2": "turboprop2", "A3": "jet2", "A4": "jet2", "A5": "widebody",
                     "A6": "fighter", "A7": "helicopter", "B1": "glider", "B2": "balloon", "B4": "prop1",
                     "B6": "drone"}
# ... and the class code, when the category says nothing either. Military (4) and other (0)
# give none: a military plane is a fighter only when its category says A6.
SHAPE_BY_CLASS = {1: "jet2", 2: "prop1", 3: "helicopter", 5: "rearjet"}
# Classes believed before the category: a business jet (5) is only ever known from its
# type, so it beats a vague size guess (A2 would say twin turboprop).
CLASSES_BEFORE_CATEGORY = (5,)


def _lines(name: str) -> list[str]:
    try:
        return (DATA / name).read_text(encoding="utf-8").splitlines()
    except OSError:
        return []


def _load_types() -> tuple[dict[str, tuple[int, float | None]], dict[str, str], dict[str, str]]:
    """plane_types.txt: code -> (class code, wingspan or None), code -> family and code -> shape."""
    types: dict[str, tuple[int, float | None]] = {}
    families: dict[str, str] = {}
    shapes: dict[str, str] = {}
    for line in _lines("plane_types.txt"):
        parts = line.split("#")[0].split()
        if len(parts) not in (3, 4, 5):
            continue
        code, cls, span = parts[0], parts[1], parts[2]
        try:
            types[code] = (int(cls), None if span == "-" else float(span))
        except ValueError:
            continue
        if len(parts) >= 4:
            families[code] = parts[3]
        if len(parts) == 5:
            shapes[code] = parts[4]
    return types, families, shapes


def _load_airlines() -> dict[str, tuple[str, bool]]:
    """airlines.tsv: designator -> (name, is a cargo airline)."""
    airlines = {}
    for line in _lines("airlines.tsv"):
        if line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) == 3 and re.fullmatch(r"[A-Z]{3}", parts[0]) and parts[2].strip():
            airlines[parts[0]] = (parts[2].strip(), parts[1] == "cargo")
    return airlines


def _load_addresses() -> tuple[list[int], list[int], list[str]]:
    """icao_addresses.txt as three lists sorted by the first address of each block."""
    blocks = []
    for line in _lines("icao_addresses.txt"):
        parts = line.split("#")[0].split(maxsplit=2)
        if len(parts) != 3:
            continue
        try:
            blocks.append((int(parts[0], 16), int(parts[1], 16), parts[2].strip()))
        except ValueError:
            continue
    blocks.sort()
    return [b[0] for b in blocks], [b[1] for b in blocks], [b[2] for b in blocks]


TYPES, TYPE_FAMILIES, TYPE_SHAPES = _load_types()
AIRLINES = _load_airlines()
CARGO_AIRLINES = frozenset(code for code, (_, cargo) in AIRLINES.items() if cargo)
_STARTS, _ENDS, _COUNTRIES = _load_addresses()


def airline_of(callsign: str) -> str | None:
    """The airline designator a callsign starts with, or None when the
    callsign is not airline-style (a registration, a crew's word, none)."""
    return callsign[:3] if isinstance(callsign, str) and AIRLINE_CALLSIGN.match(callsign) else None


def type_code_of(text: str) -> str | None:
    """The feed's ICAO type code, upper case, or None when it sends none or rubbish."""
    code = text.strip().upper() if isinstance(text, str) else ""
    return code if _TYPE_CODE.fullmatch(code) else None


def country_of(address: str) -> str | None:
    """The country whose block holds a radio address ("4ca123": Ireland), or
    None: no block holds it, or it is not a real ICAO address ("~" in front)."""
    if not isinstance(address, str):
        return None
    address = address.strip().lower()
    if not _HEX.fullmatch(address):
        return None
    number = int(address, 16)
    at = bisect.bisect_right(_STARTS, number) - 1
    return _COUNTRIES[at] if at >= 0 and number <= _ENDS[at] else None


def kind_of(cls: int, category: str, airline: str | None, type_code: str | None,
            cargo: frozenset[str] = CARGO_AIRLINES) -> str | None:
    """What kind of plane it is (one of protocol.PLANE_KINDS), from its class
    code (which already weighs the type table, the size category and the
    military marks), its size category and its airline; None when nothing is
    known (no category and no type code)."""
    family = TYPE_FAMILIES.get(type_code or "")
    if cls == 4:
        return "military"
    if category in _GLIDER_CATEGORIES or family == "gliders":
        return "glider"
    if cls == 3 or category == "A7":
        return "helicopter"
    if cls == 1:
        return "cargo" if airline in cargo else "airliner"
    if cls == 5:
        return "business"
    if cls == 2:
        return "light"
    if category not in _NO_CATEGORY or type_code:
        return "other"
    return None


def shape_of(type_code: str | None, category: str, cls: int) -> str | None:
    """What the map draws the plane as (one of protocol.PLANE_SHAPES), or None
    when nothing is known (docs/ARCHITECTURE.md, "Plane shapes", "Which shape"):
    its type's shape from the table; else a business jet's (class 5) shape;
    else what its size category says; else what its class code says. A type
    the table calls light or a helicopter is not believed when the plane
    itself says it is large (as adsbfi.classify)."""
    category = category.strip().upper() if isinstance(category, str) else ""
    known = TYPES.get(type_code or "")
    shape = TYPE_SHAPES.get(type_code or "")
    if shape and not (known and known[0] in (2, 3) and category in LARGE_CATEGORIES):
        return shape
    if cls in CLASSES_BEFORE_CATEGORY:
        return SHAPE_BY_CLASS[cls]
    if category in SHAPE_BY_CATEGORY:
        return SHAPE_BY_CATEGORY[category]
    return SHAPE_BY_CLASS.get(cls)


def airline_names() -> dict[str, str]:
    """For GET /api/state (`plane_airlines`): designator -> name."""
    return {code: name for code, (name, _) in AIRLINES.items()}
