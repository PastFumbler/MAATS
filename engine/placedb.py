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
"""
INDEXES = """
CREATE INDEX name_key ON name (key);
CREATE INDEX place_spot ON place (kind, lat, lon);
CREATE INDEX locode_place ON locode (place_id);
"""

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


def _place(row) -> Place:
    return Place(row[0], row[1], row[2], row[3], row[4], row[5], row[6], bool(row[7]), row[8])


class PlaceDB:
    """One open place file (or the made-up list in memory), read-only."""

    def __init__(self, connection: sqlite3.Connection, lists: str):
        self._db = connection
        self.lists = lists                       # "full" or "fake"
        self.meta = dict(connection.execute("SELECT key, value FROM meta"))
        self.built = self.meta.get("built") or None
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

    def region_name(self, code: str | None) -> str | None:
        if not code:
            return None
        row = self._db.execute("SELECT name FROM region WHERE code = ?", (code,)).fetchone()
        return row[0] if row else None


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
        return PlaceDB(connection, "full")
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
    for row in rows:
        port = bool(row.get("port"))
        connection.execute("INSERT INTO place VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 'fake')",
                           (row["id"], row["kind"], row["name"], row["cc"], row["lat"], row["lon"],
                            int(port), row.get("size")))
        connection.executemany("INSERT INTO name VALUES (?, ?)",
                               [(key, row["id"]) for key in name_keys(row["name"], port)])
        if row.get("code"):
            connection.execute("INSERT INTO locode VALUES (?, ?)", (row["code"], row["id"]))
    for cc in sorted({row["cc"] for row in rows}):
        connection.execute("INSERT INTO country VALUES (?, NULL, NULL, NULL, NULL)", (cc,))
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
