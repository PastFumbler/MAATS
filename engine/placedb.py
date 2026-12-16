"""The place lists on this PC: one SQLite file, `places.sqlite`.

docs/ARCHITECTURE.md, "Places and ship destinations", is the contract. The
file is made by tools/get_places.py from free lists the user downloads once
(GeoNames, Wikidata's port codes, Natural Earth, OurAirports) and lives in
<data folder>\\places\\. The engine opens it ONCE, read-only, and keeps it
open; it never writes it and never downloads anything itself.

With --source fake the real file is never opened: the made-up list of
engine/data/fake_places.json is built in memory, in the same tables, so that
every test runs without the download.

The table layout and the way names are written (`normalise`) live here, and
the tool imports them, so the file and its reader cannot drift apart.
"""

import json
import logging
import math
import os
import re
import sqlite3
import unicodedata
from dataclasses import dataclass
from pathlib import Path

log = logging.getLogger(__name__)

SCHEMA = 1
FILE = "places.sqlite"
NEW_FILE = "places-new.sqlite"           # a build the tool could not swap in (the app had the file open)
BUILDING_FILE = "places-building.sqlite"  # only while the tool builds
FAKE_FILE = Path(__file__).resolve().parent / "data" / "fake_places.json"

EARTH_RADIUS_KM = 6371.0

# Every table of schema 1 (docs/ARCHITECTURE.md). The indexes are made after
# the rows are in (much faster); INDEXES is run by whoever builds.
TABLES = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE country (cc TEXT PRIMARY KEY, west REAL, south REAL, east REAL, north REAL);
CREATE TABLE region (code TEXT PRIMARY KEY, cc TEXT, name TEXT);
CREATE TABLE place (id TEXT PRIMARY KEY, kind TEXT, name TEXT, cc TEXT, region TEXT,
                    lat REAL, lon REAL, port INTEGER, size INTEGER, src TEXT);
CREATE TABLE name (key TEXT, place_id TEXT);
CREATE TABLE locode (code TEXT, place_id TEXT, PRIMARY KEY (code, place_id));
CREATE TABLE place_box (place_id TEXT PRIMARY KEY, west REAL, south REAL, east REAL, north REAL);
CREATE TABLE airport_code (code TEXT, kind TEXT, place_id TEXT);
CREATE TABLE airport_info (place_id TEXT PRIMARY KEY, type TEXT, town TEXT, elevation_ft INTEGER,
                           scheduled INTEGER, wikipedia TEXT, home TEXT);
CREATE TABLE runway (place_id TEXT, name TEXT, length_ft INTEGER, width_ft INTEGER, surface TEXT,
                     lighted INTEGER, closed INTEGER);
"""
INDEXES = """
CREATE INDEX name_key ON name (key);
CREATE INDEX place_spot ON place (kind, lat, lon);
CREATE INDEX locode_place ON locode (place_id);
CREATE INDEX airport_code_code ON airport_code (code);
CREATE INDEX airport_code_place ON airport_code (place_id);
CREATE INDEX runway_place ON runway (place_id);
"""
# place_box and airport_code were added for the place search ("Place search"),
# airport_info and runway for the ports and airports on the map ("Ports and
# airports on the map"): a file built before has none of them, and is still
# used (adding a table is no new schema).

# How much a place counts in the place search, the same in SQL and in Python
# (docs/ARCHITECTURE.md, "Place search", `weight`).
COUNTRY_WEIGHT = 50_000_000
SEA_WEIGHT = 3_000_000
AIRPORT_WEIGHTS = {3: 800_000, 2: 60_000}
SMALL_AIRPORT_WEIGHT = 500
PORT_RANK_WEIGHT = 20_000
CODED_PORT_WEIGHT = 40_000
CODED_PLACE_WEIGHT = 800
WEIGHT_SQL = (f"CASE p.kind WHEN 'sea' THEN {SEA_WEIGHT} "
              f"WHEN 'airport' THEN (CASE p.size WHEN 3 THEN {AIRPORT_WEIGHTS[3]} WHEN 2 THEN {AIRPORT_WEIGHTS[2]} "
              f"ELSE {SMALL_AIRPORT_WEIGHT} END) "
              f"WHEN 'port' THEN (CASE WHEN p.size IS NULL THEN {CODED_PORT_WEIGHT} ELSE {PORT_RANK_WEIGHT} * p.size END) "
              f"ELSE COALESCE(p.size, {CODED_PLACE_WEIGHT}) END")


def weight(kind: str, size: int | None) -> int:
    """WEIGHT_SQL in Python."""
    if kind == "sea":
        return SEA_WEIGHT
    if kind == "airport":
        return AIRPORT_WEIGHTS.get(size, SMALL_AIRPORT_WEIGHT)
    if kind == "port":
        return CODED_PORT_WEIGHT if size is None else PORT_RANK_WEIGHT * size
    return CODED_PLACE_WEIGHT if size is None else size

# The credits of GET /api/state, "places", in their order. GeoNames' is the
# one its licence asks for; the others are good manners.
CREDITS = (
    {"id": "geonames", "credit": "GeoNames", "link": "https://www.geonames.org/",
     "licence": "CC BY 4.0",
     "credit_detail": "Town and city names: GeoNames (geonames.org), licence CC BY 4.0"},
    {"id": "wikidata", "credit": "Wikidata", "link": "https://www.wikidata.org/",
     "licence": "CC0", "credit_detail": "Port codes: Wikidata, CC0"},
    {"id": "naturalearth", "credit": "Natural Earth", "link": "https://www.naturalearthdata.com/",
     "licence": "public domain",
     "credit_detail": "Ports and country outlines: Natural Earth, public domain"},
    {"id": "ourairports", "credit": "OurAirports", "link": "https://ourairports.com/data/",
     "licence": "public domain", "credit_detail": "Airports: OurAirports, public domain"},
)
FAKE_CREDIT = {"id": "fake-places", "credit": "", "credit_detail": "", "link": "", "licence": None}

# ------------------------------------------------------------------ names

# Letters that the Unicode decomposition does not take apart.
_LETTERS = str.maketrans({"ß": "SS", "ẞ": "SS", "Æ": "AE", "æ": "AE", "Ø": "O", "ø": "O", "Œ": "OE",
                          "œ": "OE", "Ł": "L", "ł": "L", "Đ": "D", "đ": "D", "Þ": "TH", "þ": "TH",
                          "ı": "I", "Ð": "D", "ð": "D"})
_NOT_WORD = re.compile(r"[^A-Z0-9]+")
_PORT_OF = re.compile(r"^(?:PORT OF|HARBOUR OF|HARBOR OF) (.+)$")
_PORT_AFTER = re.compile(r"^(.+?) (?:PORT|HARBOUR|HARBOR)$")


def plain(text: str) -> str:
    """Accents removed and upper case; every other character kept."""
    text = unicodedata.normalize("NFKD", text.translate(_LETTERS))
    return "".join(c for c in text if not unicodedata.combining(c)).upper()


def normalise(text) -> str:
    """How every name is written for matching (docs/ARCHITECTURE.md): accents
    removed, upper case, everything that is not A-Z or 0-9 a space, spaces
    squeezed. "Saint-Test Éclair" -> "SAINT TEST ECLAIR"."""
    if not isinstance(text, str):
        return ""
    return _NOT_WORD.sub(" ", plain(text)).strip()


def name_keys(name: str, port: bool) -> list[str]:
    """Every key a place is found by: its name, and for a port also its name
    without "Port of" in front or "Port", "Harbour", "Harbor" behind ("Port of
    Testhaven" is also TESTHAVEN). A leading "Port" alone stays: Port Said is
    not "Said"."""
    key = normalise(name)
    if not key:
        return []
    keys = [key]
    if port:
        for pattern in (_PORT_OF, _PORT_AFTER):
            found = pattern.match(key)
            if found and found.group(1) not in keys:
                keys.append(found.group(1))
    return keys


def km_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """The great-circle distance in kilometres."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = (math.sin((p2 - p1) / 2) ** 2
         + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2)
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(h)))


# ----------------------------------------------------------------- places


@dataclass(frozen=True, slots=True)
class Place:
    id: str
    kind: str
    name: str
    cc: str | None
    region: str | None
    lat: float | None
    lon: float | None
    port: bool
    size: int | None

    @property
    def located(self) -> bool:
        return self.lat is not None and self.lon is not None

    @property
    def is_geonames_town(self) -> bool:
        return self.kind == "town" and self.id.startswith("g:")


_COLUMNS = "id, kind, name, cc, region, lat, lon, port, size"
_P_COLUMNS = ", ".join(f"p.{column}" for column in _COLUMNS.split(", "))


def _place(row) -> Place:
    return Place(row[0], row[1], row[2], row[3], row[4], row[5], row[6], bool(row[7]), row[8])


def notable_rows(connection: sqlite3.Connection) -> list[tuple[str, str, str, str | None, int]]:
    """The notable places of the place search's index in memory
    (docs/ARCHITECTURE.md, "Place search"): towns of 15,000 people or more,
    every sea and port, large and medium airports, as (id, kind, name, cc, weight)."""
    rows = connection.execute(
        f"SELECT p.id, p.kind, p.name, p.cc, {WEIGHT_SQL} FROM place p WHERE p.name IS NOT NULL AND "
        "((p.kind = 'town' AND p.size >= 15000) OR p.kind IN ('sea', 'port') "
        "OR (p.kind = 'airport' AND p.size >= 2))")
    return rows.fetchall()


class PlaceDB:
    """One open place file (or the made-up list in memory), read-only."""

    def __init__(self, connection: sqlite3.Connection, lists: str, path: Path | None = None):
        self._db = connection
        self.lists = lists                       # "full" or "fake"
        self.path = path                         # the file (None: the made-up list in memory)
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        # Added for the place search; a file built before has neither ("Place search").
        self.has_boxes = "place_box" in tables
        self.has_airport_codes = "airport_code" in tables
        # Added for the ports and airports on the map; a file built before has neither.
        self.has_airport_info = "airport_info" in tables
        self.has_runways = "runway" in tables
        self.meta = dict(connection.execute("SELECT key, value FROM meta"))
        # The runways are known when the table is there and runways.csv was read into it.
        self.runways_known = self.has_runways and "runways.csv" not in str(self.meta.get("source:ourairports", ""))
        self.built = self.meta.get("built") or None
        # has_towns(): (cc, region code) -> does the region have a town in the lists (asked once each).
        self._has_towns: dict[tuple[str, str], bool] = {}
        # Part of the lists did not arrive: a part of Wikidata's code list, or
        # a whole source. A code "not in the place lists" may then only be missing.
        self.partial = lists == "full" and (
            bool(str(self.meta.get("wikidata_missing") or "").strip())
            or any(not str(self.meta.get(f"source:{source}", "")).startswith("ok")
                   for source in ("geonames", "wikidata")))

    def credits(self) -> list[dict]:
        if self.lists == "fake":
            return [dict(FAKE_CREDIT)]
        return [dict(credit) for credit in CREDITS
                if str(self.meta.get(f"source:{credit['id']}", "")).startswith("ok")]

    def state(self) -> dict:
        """`places` of GET /api/state."""
        return {"lists": self.lists, "built": self.built, "partial": self.partial, "credits": self.credits()}

    def close(self) -> None:
        self._db.close()

    # ------------------------------------------------------------- lookups

    def by_code(self, code: str) -> list[Place]:
        rows = self._db.execute(f"SELECT {_COLUMNS} FROM place JOIN locode ON locode.place_id = place.id "
                                "WHERE locode.code = ?", (code,))
        return [_place(row) for row in rows]

    def has_code(self, code: str) -> bool:
        return self._db.execute("SELECT 1 FROM locode WHERE code = ? LIMIT 1", (code,)).fetchone() is not None

    def by_name(self, key: str, kinds: tuple[str, ...] = ("port", "town")) -> list[Place]:
        """Every place one of whose names is `key` (normalised), of these kinds."""
        marks = ", ".join("?" * len(kinds))
        rows = self._db.execute(f"SELECT DISTINCT {_COLUMNS} FROM place JOIN name ON name.place_id = place.id "
                                f"WHERE name.key = ? AND place.kind IN ({marks})", (key, *kinds))
        return [_place(row) for row in rows]

    def has_name(self, key: str, kinds: tuple[str, ...] = ("port", "town")) -> bool:
        marks = ", ".join("?" * len(kinds))
        found = self._db.execute(f"SELECT 1 FROM name JOIN place ON place.id = name.place_id "
                                 f"WHERE name.key = ? AND place.kind IN ({marks}) LIMIT 1", (key, *kinds))
        return found.fetchone() is not None

    def codes_of(self, place_id: str) -> list[str]:
        rows = self._db.execute("SELECT code FROM locode WHERE place_id = ? ORDER BY code", (place_id,))
        return [row[0] for row in rows]

    def towns_near(self, lat: float, lon: float, km: float, cc: str | None = None) -> list[tuple[float, Place]]:
        """The GeoNames towns within `km` of a point, nearest first, as
        (distance, place); only those of country `cc` when it is given."""
        dlat = km / 111.0
        dlon = km / (111.0 * max(0.05, math.cos(math.radians(min(89.0, abs(lat))))))
        boxes = [(lon - dlon, lon + dlon)]
        if lon - dlon < -180:                        # across the 180 degree line
            boxes = [(-180.0, lon + dlon), (lon - dlon + 360, 180.0)]
        elif lon + dlon > 180:
            boxes = [(lon - dlon, 180.0), (-180.0, lon + dlon - 360)]
        found = []
        for west, east in boxes:
            rows = self._db.execute(
                f"SELECT {_COLUMNS} FROM place WHERE kind = 'town' AND lat BETWEEN ? AND ? "
                "AND lon BETWEEN ? AND ? AND id >= 'g:' AND id < 'g;'",
                (lat - dlat, lat + dlat, west, east))
            for row in rows:
                town = _place(row)
                if cc is not None and town.cc != cc:
                    continue
                distance = km_between(lat, lon, town.lat, town.lon)
                if distance <= km:
                    found.append((distance, town))
        found.sort(key=lambda pair: (pair[0], pair[1].id))
        return found

    def have_towns_near(self, questions) -> list[bool]:
        """For each question (cc, region code, lat, lon, km): is there a town of that country AND
        region inside the box of `km` round the point (latitude +- km/111, longitude as wide as km is
        there; across the 180 degree line in two pieces)? The box test only, no exact distance: a box
        corner is further than `km`, which is fine for its one use, the loose check of a natural
        event's position against the region its title names (engine/news/placecheck.py). All the
        questions are answered on ONE connection of their own (it runs in a thread; see _apart)."""
        questions = list(questions)
        if not questions:
            return []

        def ask(connection) -> list[bool]:
            answers = []
            for cc, code, lat, lon, km in questions:
                answers.append(any(connection.execute(
                    "SELECT 1 FROM place WHERE kind = 'town' AND cc = ? AND region = ? AND lat BETWEEN ? AND ? "
                    "AND lon BETWEEN ? AND ? LIMIT 1", (cc, code, lat - km / 111.0, lat + km / 111.0, west, east))
                    .fetchone() is not None for west, east in _box_ranges(lat, lon, km)))
            return answers
        return self._apart(ask)

    def has_towns(self, cc: str, code: str) -> bool:
        """Does the region `code` of country `cc` have any town in the lists? (Asked once each, then kept.)"""
        key = (cc, code)
        known = self._has_towns.get(key)
        if known is None:
            known = self._apart(lambda connection: connection.execute(
                "SELECT 1 FROM place WHERE kind = 'town' AND cc = ? AND region = ? LIMIT 1", key).fetchone()
                is not None)
            self._has_towns[key] = known
        return known

    def region_name(self, code: str | None) -> str | None:
        if not code:
            return None
        row = self._db.execute("SELECT name FROM region WHERE code = ?", (code,)).fetchone()
        return row[0] if row else None

    # ------------------------------------------------- the place search

    def named(self, key: str, prefix: bool = False, cc: str | None = None,
              limit: int = 60) -> list[tuple[Place, int]]:
        """Places one of whose names is `key` (or, with `prefix`, starts with
        it and is longer), the weightiest first, as (place, weight)."""
        where, args = ("n.key > ? AND n.key < ?", [key, key + "~"]) if prefix else ("n.key = ?", [key])
        if cc is not None:
            where += " AND p.cc = ?"
            args.append(cc)
        rows = self._db.execute(
            f"SELECT {_P_COLUMNS}, {WEIGHT_SQL} AS w FROM name n JOIN place p ON p.id = n.place_id "
            f"WHERE {where} GROUP BY p.id ORDER BY w DESC, p.id LIMIT ?", (*args, limit))
        return [(_place(row), row[9]) for row in rows]

    def by_ids(self, ids) -> dict[str, Place]:
        ids = list(ids)
        found: dict[str, Place] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            marks = ", ".join("?" * len(chunk))
            for row in self._db.execute(f"SELECT {_COLUMNS} FROM place WHERE id IN ({marks})", chunk):
                found[row[0]] = _place(row)
        return found

    def airports_by_code(self, code: str, kind: str) -> list[Place]:
        """Airports whose IATA (`kind` "iata") or ICAO ("icao") code is `code`.
        A file without the table: only the ICAO code that is an airport's own id."""
        if self.has_airport_codes:
            rows = self._db.execute(f"SELECT {_P_COLUMNS} FROM airport_code c JOIN place p ON p.id = c.place_id "
                                    "WHERE c.code = ? AND c.kind = ? AND p.kind = 'airport'", (code, kind))
            return [_place(row) for row in rows]
        if kind != "icao":
            return []
        row = self._db.execute(f"SELECT {_COLUMNS} FROM place WHERE id = ? AND kind = 'airport'",
                               (f"a:{code}",)).fetchone()
        return [_place(row)] if row else []

    def airport_codes(self, place_id: str) -> list[str]:
        """An airport's IATA code, then its ICAO code (those known)."""
        if self.has_airport_codes:
            found = dict(self._db.execute("SELECT kind, code FROM airport_code WHERE place_id = ?", (place_id,)))
            return [found[kind] for kind in ("iata", "icao") if found.get(kind)]
        own = place_id[2:] if place_id.startswith("a:") else ""
        return [own] if re.fullmatch(r"[A-Z]{4}", own) else []

    def place(self, place_id: str) -> Place | None:
        row = self._db.execute(f"SELECT {_COLUMNS} FROM place WHERE id = ?", (place_id,)).fetchone()
        return _place(row) if row else None

    def source_of(self, place_id: str) -> str | None:
        """Which list a place came from ("geonames", "wikidata", "naturalearth", "ourairports", "fake")."""
        row = self._db.execute("SELECT src FROM place WHERE id = ?", (place_id,)).fetchone()
        return row[0] if row else None

    def airport_info(self, place_id: str) -> dict | None:
        """An airport's facts from OurAirports (docs/ARCHITECTURE.md, "Ports and
        airports on the map"): type, town, elevation in feet, scheduled flights,
        its Wikipedia and home addresses as the list gives them. None when the
        file has no such table or no row for it."""
        if not self.has_airport_info:
            return None
        row = self._db.execute("SELECT type, town, elevation_ft, scheduled, wikipedia, home FROM airport_info "
                               "WHERE place_id = ?", (place_id,)).fetchone()
        if row is None:
            return None
        return {"type": row[0], "town": row[1], "elevation_ft": row[2], "scheduled": bool(row[3]),
                "wikipedia": row[4], "home": row[5]}

    def runways(self, place_id: str) -> list[dict] | None:
        """An airport's runways (longest first), or None when the file has no runway table."""
        if not self.has_runways:
            return None
        rows = self._db.execute("SELECT name, length_ft, width_ft, surface, lighted, closed FROM runway "
                                "WHERE place_id = ? ORDER BY COALESCE(length_ft, 0) DESC, name", (place_id,))
        return [{"name": row[0], "length_ft": row[1], "width_ft": row[2], "surface": row[3],
                 "lighted": bool(row[4]), "closed": bool(row[5])} for row in rows]

    def airports_in(self, bbox, sizes: tuple[int, ...], scheduled_small: bool, limit: int) -> list[tuple]:
        """The airports in a box (west, south, east, north; west greater than
        east across the 180 degree line) of these sizes (3 large, 2 medium),
        and with `scheduled_small` the small ones with scheduled flights, the
        largest first, as (id, name, lat, lon, size, iata, icao, scheduled).
        Without the OurAirports facts no small airport is known to have flights."""
        west, south, east, north = bbox
        marks = ", ".join("?" * len(sizes)) or "NULL"
        info = self.has_airport_info
        scheduled = "i.scheduled" if info else "NULL"     # (a bare 0 in ORDER BY would name a column)
        join = "LEFT JOIN airport_info i ON i.place_id = p.id" if info else ""
        small = " OR (p.size = 1 AND i.scheduled = 1)" if info and scheduled_small else ""
        found = []
        for low, high in lon_ranges(west, east):
            found += self._db.execute(
                f"SELECT p.id, p.name, p.lat, p.lon, p.size, {scheduled} FROM place p {join} "
                f"WHERE p.kind = 'airport' AND p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ? "
                f"AND p.name IS NOT NULL AND (p.size IN ({marks}){small}) "
                f"ORDER BY p.size DESC, {scheduled} DESC, p.id LIMIT ?",
                (south, north, low, high, *sizes, limit)).fetchall()
        found.sort(key=lambda row: (-(row[4] or 0), -(row[5] or 0), row[0]))
        found = found[:limit]
        codes = self._codes_of([row[0] for row in found])
        out = []
        for place_id, name, lat, lon, size, flights in found:
            own = codes.get(place_id, [])
            iata = next((code for code in own if len(code) == 3), None)
            icao = next((code for code in own if len(code) == 4), None)
            out.append((place_id, name, lat, lon, size, iata, icao, bool(flights)))
        return out

    def _codes_of(self, place_ids: list[str]) -> dict[str, list[str]]:
        """airport_codes() for many airports at once, in a few queries (a
        place file built before 7 December 2026 has no index on the airport's
        id, so one query per airport scanned the whole table each time)."""
        if not self.has_airport_codes:
            return {place_id: self.airport_codes(place_id) for place_id in place_ids}
        found: dict[str, dict[str, str]] = {}
        for start in range(0, len(place_ids), 500):
            chunk = place_ids[start:start + 500]
            marks = ", ".join("?" * len(chunk))
            for place_id, kind, code in self._db.execute(
                    f"SELECT place_id, kind, code FROM airport_code WHERE place_id IN ({marks})", chunk):
                found.setdefault(place_id, {})[kind] = code
        return {place_id: [own[kind] for kind in ("iata", "icao") if own.get(kind)]
                for place_id, own in found.items()}

    def ports_in(self, bbox, least_size: int | None, unranked: bool, limit: int) -> list[tuple]:
        """The ports in a box whose size (Natural Earth's rank, bigger is larger)
        is at least `least_size` (None: none of the ranked ones), and with
        `unranked` those without a rank too (Wikidata's coded ports), the
        largest first, as (id, name, lat, lon, size, code)."""
        west, south, east, north = bbox
        wanted = []
        if least_size is not None:
            wanted.append(f"p.size >= {int(least_size)}")
        if unranked:
            wanted.append("p.size IS NULL")
        if not wanted:
            return []
        found = []
        for low, high in lon_ranges(west, east):
            found += self._db.execute(
                "SELECT p.id, p.name, p.lat, p.lon, p.size FROM place p WHERE p.kind = 'port' AND p.port = 1 "
                "AND p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ? AND p.name IS NOT NULL "
                f"AND ({' OR '.join(wanted)}) ORDER BY COALESCE(p.size, 0) DESC, p.id LIMIT ?",
                (south, north, low, high, limit)).fetchall()
        found.sort(key=lambda row: (-(row[4] or 0), row[0]))
        return [(place_id, name, lat, lon, size, (self.codes_of(place_id) or [None])[0])
                for place_id, name, lat, lon, size in found[:limit]]

    def places_near(self, lat: float, lon: float, km: float, kinds: tuple[str, ...],
                    connection: sqlite3.Connection | None = None) -> list[tuple[float, Place]]:
        """The places of these kinds within `km` of a point, nearest first, as (distance, place). Read with
        the engine's connection, or the one given (a thread's own, see _apart)."""
        db = self._db if connection is None else connection
        dlat = km / 111.0
        dlon = km / (111.0 * max(0.05, math.cos(math.radians(min(89.0, abs(lat))))))
        marks = ", ".join("?" * len(kinds))
        found = []
        wrap = lambda value: (value + 180.0) % 360.0 - 180.0  # noqa: E731
        ranges = [(-180.0, 180.0)] if dlon >= 180 else lon_ranges(wrap(lon - dlon), wrap(lon + dlon))
        for west, east in ranges:
            rows = db.execute(
                f"SELECT {_COLUMNS} FROM place WHERE kind IN ({marks}) AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?",
                (*kinds, lat - dlat, lat + dlat, west, east))
            for row in rows:
                place = _place(row)
                distance = km_between(lat, lon, place.lat, place.lon)
                if distance <= km:
                    found.append((distance, place))
        found.sort(key=lambda pair: (pair[0], pair[1].id))
        return found

    def names_near(self, spots: list[tuple[float, float]], km: float, kinds: tuple[str, ...]) -> list[str | None]:
        """For each spot (lat, lon), the name of the nearest place of these kinds within `km`, or None. Read
        apart (it runs in a thread): the Favourites list's "near" (engine/favourites)."""
        def read(connection):
            names = []
            for lat, lon in spots:
                found = self.places_near(lat, lon, km, kinds, connection)
                names.append(found[0][1].name if found else None)
            return names
        return self._apart(read)

    def box_of(self, place_id: str) -> tuple[float, float, float, float] | None:
        if not self.has_boxes:
            return None
        row = self._db.execute("SELECT west, south, east, north FROM place_box WHERE place_id = ?",
                               (place_id,)).fetchone()
        return tuple(row) if row and all(isinstance(v, (int, float)) for v in row) else None

    def regions(self) -> list[tuple[str, str, str]]:
        """Every region as (code, cc, name): "Portland, ME" in the place search (see _apart)."""
        return self._apart(lambda connection: connection.execute(
            "SELECT code, cc, name FROM region WHERE code IS NOT NULL AND cc IS NOT NULL AND name IS NOT NULL").fetchall())

    def country_boxes(self) -> dict[str, tuple[float, float, float, float]]:
        rows = self._db.execute("SELECT cc, west, south, east, north FROM country "
                                "WHERE west IS NOT NULL AND south IS NOT NULL AND east IS NOT NULL AND north IS NOT NULL")
        return {row[0]: tuple(row[1:]) for row in rows}

    def notable(self) -> list[tuple[str, str, str, str | None, int]]:
        """notable_rows() of this file (see _apart)."""
        return self._apart(notable_rows)

    def town_points(self) -> list[tuple[str, float, float]]:
        """(cc, lat, lon) of every GeoNames town (see _apart): where a country's
        people live, for the view of a country in the place search."""
        return self._apart(lambda connection: connection.execute(
            "SELECT cc, lat, lon FROM place WHERE kind = 'town' AND id >= 'g:' AND id < 'g;' "
            "AND cc IS NOT NULL AND lat IS NOT NULL AND lon IS NOT NULL").fetchall())

    def area_facts(self, bbox, city_people: int, cities: int, ports: int) -> dict:
        """What the lists hold inside a box (west, south, east, north; west
        greater than east spans the 180 degree line), for the news of an area
        (docs/ARCHITECTURE.md, "News for an area"): its GeoNames towns grouped
        by country and region (count, people, and the biggest town's point),
        the biggest towns of `city_people` or more, the ports, every sea, the
        country boxes and the regions' names. Read apart (it runs in a thread)."""
        return self._apart(lambda connection: _area_facts(connection, bbox, city_people, cities, ports,
                                                          self.has_boxes))

    def _apart(self, read):
        """`read(connection)` with a connection of its own to this file, so that
        it can run in a thread while the engine's connection is in use. The
        made-up list in memory is read with the one connection."""
        if self.path is None:
            return read(self._db)
        connection = sqlite3.connect(f"{self.path.resolve().as_uri()}?mode=ro", uri=True)
        try:
            return read(connection)
        finally:
            connection.close()


def lon_ranges(west: float, east: float) -> list[tuple[float, float]]:
    """A box's longitudes as one or two plain ranges (two across the 180 degree line)."""
    if east - west >= 360.0:
        return [(-180.0, 180.0)]
    if west <= east:
        return [(west, east)]
    return [(west, 180.0), (-180.0, east)]


def _box_ranges(lat: float, lon: float, km: float) -> list[tuple[float, float]]:
    """The longitudes of the box of `km` round a point, as places_near reckons them."""
    dlon = km / (111.0 * max(0.05, math.cos(math.radians(min(89.0, abs(lat))))))
    if dlon >= 180:
        return [(-180.0, 180.0)]
    wrap = lambda value: (value + 180.0) % 360.0 - 180.0  # noqa: E731
    return lon_ranges(wrap(lon - dlon), wrap(lon + dlon))


_TOWN_IN_BOX = ("kind = 'town' AND id >= 'g:' AND id < 'g;' AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?")


def _area_facts(connection: sqlite3.Connection, bbox, city_people: int, cities: int, ports: int,
                has_boxes: bool) -> dict:
    west, south, east, north = bbox
    groups: dict[tuple[str | None, str | None], list] = {}
    biggest: list[tuple] = []
    found_ports: list[tuple] = []
    for low, high in lon_ranges(west, east):
        box = (south, north, low, high)
        # (SQLite gives the other columns of the row that holds the MAX: the biggest town's point.)
        for cc, region, count, people, most, lat, lon in connection.execute(
                f"SELECT cc, region, COUNT(*), SUM(COALESCE(size, 0)), MAX(COALESCE(size, 0)), lat, lon "
                f"FROM place WHERE {_TOWN_IN_BOX} GROUP BY cc, region", box):
            held = groups.get((cc, region))
            if held is None:
                groups[(cc, region)] = [count, people, most, lat, lon]
            else:
                held[0] += count
                held[1] += people
                if most > held[2]:
                    held[2:] = [most, lat, lon]
        biggest += connection.execute(
            f"SELECT id, name, cc, region, lat, lon, size FROM place WHERE {_TOWN_IN_BOX} AND size >= ? "
            "AND name IS NOT NULL ORDER BY size DESC, id LIMIT ?", (*box, city_people, cities)).fetchall()
        found_ports += connection.execute(
            "SELECT id, name, cc, lat, lon, size FROM place WHERE kind = 'port' AND port = 1 "
            "AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND name IS NOT NULL "
            "ORDER BY COALESCE(size, 0) DESC, id LIMIT ?", (*box, ports)).fetchall()
    biggest.sort(key=lambda row: (-row[6], row[0]))
    found_ports.sort(key=lambda row: (-(row[5] or 0), row[0]))
    codes = sorted({region for _cc, region in groups if region})
    names: dict[str, str] = {}
    for start in range(0, len(codes), 500):
        chunk = codes[start:start + 500]
        marks = ", ".join("?" * len(chunk))
        names.update(connection.execute(f"SELECT code, name FROM region WHERE code IN ({marks}) "
                                        "AND name IS NOT NULL", chunk).fetchall())
    box_join = "LEFT JOIN place_box b ON b.place_id = p.id" if has_boxes else ""
    box_columns = "b.west, b.south, b.east, b.north" if has_boxes else "NULL, NULL, NULL, NULL"
    seas = connection.execute(f"SELECT p.id, p.name, p.lat, p.lon, {box_columns} FROM place p {box_join} "
                              "WHERE p.kind = 'sea' AND p.name IS NOT NULL").fetchall()
    countries = {row[0]: tuple(row[1:]) for row in connection.execute(
        "SELECT cc, west, south, east, north FROM country WHERE west IS NOT NULL AND south IS NOT NULL "
        "AND east IS NOT NULL AND north IS NOT NULL")}
    return {"groups": groups, "cities": biggest[:cities], "ports": found_ports[:ports], "seas": seas,
            "countries": countries, "regions": names}


# ------------------------------------------------------------- the files


def create_tables(connection: sqlite3.Connection) -> None:
    connection.executescript(TABLES)


def create_indexes(connection: sqlite3.Connection) -> None:
    connection.executescript(INDEXES)


def is_complete(path: Path) -> bool:
    """True for a place file of this schema whose building finished."""
    try:
        connection = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
        try:
            meta = dict(connection.execute("SELECT key, value FROM meta"))
        finally:
            connection.close()
    except (sqlite3.Error, OSError, ValueError):
        return False
    return meta.get("schema") == str(SCHEMA) and meta.get("complete") == "1"


def _move_new_in(folder: Path) -> None:
    """A finished build the tool could not swap in, because the app had the
    file open, replaces the old file now, before it is opened."""
    new = folder / NEW_FILE
    if not new.is_file():
        return
    if not is_complete(new):
        log.warning("places: %s is not a finished place file; it is left alone", new)
        return
    try:
        os.replace(new, folder / FILE)
        log.info("places: the new place lists are in use")
    except OSError as error:
        log.warning("places: could not move %s in: %s", new.name, error)


def open_real(folder: Path) -> PlaceDB | None:
    """The downloaded place file, open read-only for the engine's whole life,
    or None (missing, broken, unfinished or another schema: as if there were none)."""
    _move_new_in(folder)
    path = folder / FILE
    if not path.is_file():
        return None
    try:
        connection = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True,
                                     check_same_thread=False)
    except sqlite3.Error as error:
        log.warning("places: %s cannot be opened (%s); destinations are read without it", path, error)
        return None
    try:
        meta = dict(connection.execute("SELECT key, value FROM meta"))
        if meta.get("schema") != str(SCHEMA) or meta.get("complete") != "1":
            raise ValueError(f"schema {meta.get('schema')!r}, complete {meta.get('complete')!r}")
        for table in ("country", "region", "place", "name", "locode"):
            connection.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchall()
        return PlaceDB(connection, "full", path)
    except (sqlite3.Error, ValueError) as error:
        connection.close()
        log.warning("places: %s is not a usable place file (%s); destinations are read without it",
                    path, error)
        return None


def open_fake() -> PlaceDB:
    """The made-up list of --source fake, built in memory with the real tables."""
    rows = json.loads(FAKE_FILE.read_text(encoding="utf-8"))
    connection = sqlite3.connect(":memory:", check_same_thread=False)
    create_tables(connection)
    connection.executemany("INSERT INTO meta VALUES (?, ?)",
                           [("schema", str(SCHEMA)), ("complete", "1"), ("built", "")])
    boxes = {}
    for row in rows:
        if row["kind"] == "country":
            # Only a country's box ("Place search"): it is no place of the place table.
            boxes[row["cc"]] = tuple(row["box"])
            continue
        if row["kind"] == "region":
            # Only a region's name, by its code ("News for an area"): no place of the place table either.
            connection.execute("INSERT INTO region VALUES (?, ?, ?)", (row["code"], row["cc"], row["name"]))
            continue
        port = bool(row.get("port"))
        connection.execute("INSERT INTO place VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'fake')",
                           (row["id"], row["kind"], row["name"], row.get("cc"), row.get("region"), row["lat"],
                            row["lon"], int(port), row.get("size")))
        connection.executemany("INSERT INTO name VALUES (?, ?)",
                               [(key, row["id"]) for key in name_keys(row["name"], port)])
        if row.get("code"):
            connection.execute("INSERT INTO locode VALUES (?, ?)", (row["code"], row["id"]))
        if row.get("box"):
            connection.execute("INSERT INTO place_box VALUES (?, ?, ?, ?, ?)", (row["id"], *row["box"]))
        for kind in ("icao", "iata"):
            if row.get(kind):
                connection.execute("INSERT INTO airport_code VALUES (?, ?, ?)", (row[kind], kind, row["id"]))
        # The made-up facts and runways of a made-up airport ("Ports and airports on the map").
        if row["kind"] == "airport" and isinstance(row.get("info"), dict):
            info = row["info"]
            connection.execute("INSERT INTO airport_info VALUES (?, ?, ?, ?, ?, ?, ?)",
                               (row["id"], info.get("type"), info.get("town"), info.get("elevation_ft"),
                                int(bool(info.get("scheduled"))), info.get("wikipedia"), info.get("home")))
        for runway in row.get("runways") or ():
            connection.execute("INSERT INTO runway VALUES (?, ?, ?, ?, ?, ?, ?)",
                               (row["id"], runway.get("name"), runway.get("length_ft"), runway.get("width_ft"),
                                runway.get("surface"), int(bool(runway.get("lighted"))),
                                int(bool(runway.get("closed")))))
    for cc in sorted({row["cc"] for row in rows if row.get("cc")} | set(boxes)):
        connection.execute("INSERT INTO country VALUES (?, ?, ?, ?, ?)", (cc, *boxes.get(cc, (None,) * 4)))
    create_indexes(connection)
    connection.commit()
    return PlaceDB(connection, "fake")


def open_places(home: Path, source: str) -> PlaceDB | None:
    """The place list the engine reads destinations with: the made-up one for
    --source fake (the real file is then never opened), else the downloaded
    file when there is a usable one, else None."""
    if source == "fake":
        return open_fake()
    return open_real(home / "places")


def none_state() -> dict:
    """`places` of GET /api/state without any list."""
    return {"lists": "none", "built": None, "partial": False, "credits": []}
