"""Download the free place lists once, and build the one search file Planeteer - MAATS reads.

    python tools/get_places.py                download what is missing or older than 30 days, then build
    python tools/get_places.py --refresh      download every file again, then build
    python tools/get_places.py --dry-run      ask each file's size (one HEAD each), write nothing
    python tools/get_places.py --build-only   build from the files already downloaded, ask nobody
    python tools/get_places.py list           say what is installed, ask nobody

    --progress   also print "@progress <done> <total> <words>" before each file,
                 before Wikidata and before the build (the Settings panel's
                 progress bar reads these; nothing else changes)

Everything goes into <data folder>\\places\\ (MAATS_HOME, else
%LOCALAPPDATA%\\MAATS), never into the repository. docs/ARCHITECTURE.md,
"Places and ship destinations", is the contract: the files, the politeness
rules, the table layout. Standard library only, plus the project's own
engine package (its User-Agent, its data folder, the place table layout).

The lists and their terms (checked 2 December 2026):
  GeoNames cities1000 and its country and region names   CC BY 4.0: the credit "GeoNames" is shown
  Wikidata's port codes (UN/LOCODE, property P1937)        CC0
  Natural Earth ports, country outlines and seas            public domain
  OurAirports airports, runways and regions                 public domain
The UN's own code file is never fetched. The World Port Index is not asked:
its site did not answer on 2 December 2026.
"""

import argparse
import csv
import http.client
import io
import json
import math
import os
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import user_agent  # noqa: E402  (the repository folder is put on the path above)
from engine.config import data_home  # noqa: E402
from engine.placedb import (BUILDING_FILE, FILE, NEW_FILE, SCHEMA, create_indexes,  # noqa: E402
                            create_tables, name_keys, normalise)

# ------------------------------------------------------------ what is fetched

GEONAMES = "https://download.geonames.org/export/dump/"
OURAIRPORTS = "https://davidmegginson.github.io/ourairports-data/"
NATURALEARTH = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/"
WIKIDATA = "https://query.wikidata.org/sparql"

# (source id, file, where it is fetched from)
FILES = (
    ("geonames", "cities1000.zip", GEONAMES),
    ("geonames", "countryInfo.txt", GEONAMES),
    ("geonames", "admin1CodesASCII.txt", GEONAMES),
    ("ourairports", "airports.csv", OURAIRPORTS),
    ("ourairports", "regions.csv", OURAIRPORTS),
    # The airports' runways, for the airport card ("Ports and airports on the map", 7 December 2026).
    ("ourairports", "runways.csv", OURAIRPORTS),
    ("naturalearth", "ne_10m_ports.geojson", NATURALEARTH),
    # Kept as it came: the engine draws the map's country outlines from it (engine/countries.py, "Countries").
    ("naturalearth", "ne_50m_admin_0_countries.geojson", NATURALEARTH),
    ("naturalearth", "ne_10m_geography_marine_polys.geojson", NATURALEARTH),
)
WIKIDATA_FILE = "locode.csv"
WIKIDATA_MISSING = "locode.missing"        # which parts of the code list did not arrive
SOURCES = ("geonames", "wikidata", "naturalearth", "ourairports")
NAMES = {"geonames": "GeoNames", "wikidata": "Wikidata", "naturalearth": "Natural Earth",
         "ourairports": "OurAirports"}

# Wikidata, in at most 7 questions a run, one at a time, never repeated:
#
# 1. PORTS_QUERY: which items with a UN/LOCODE are a kind of port (Q44782),
#    worked out once for all of them.
# 2. QUERY, once for each of the six PARTS (the codes' first letters): every
#    item with a code, its English name, its point and its country.
#
# Measured on 2 December 2026: the whole list in ONE question (with the port
# test item by item, "BIND(EXISTS { ?item wdt:P31/wdt:P279* wd:Q44782 })",
# and again with the port test as an inner question) ran out of the
# service's time both times (504 and 500, after about a minute), and of six
# parts the heaviest (D to G) ran out too. So the whole list is no longer
# asked at all; the parts are smaller (D to E and F to G apart), the port
# test is asked once rather than in every part, and a later run asks only
# the parts (and the port test) that are still missing.
PORTS_QUERY = """SELECT DISTINCT ?item WHERE {
  ?kind wdt:P279* wd:Q44782 .
  ?item wdt:P31 ?kind .
  ?item wdt:P1937 [] .
}"""
QUERY = """SELECT ?item ?code ?name ?coord ?cc WHERE {
  ?item wdt:P1937 ?code .%s
  OPTIONAL { ?item rdfs:label ?name . FILTER(LANG(?name) = "en") }
  OPTIONAL { ?item wdt:P625 ?coord . }
  OPTIONAL { ?item wdt:P17 ?country . ?country wdt:P297 ?cc . }
}"""
PART_COLUMNS = ["item", "code", "name", "coord", "cc"]
COLUMNS = PART_COLUMNS + ["port"]       # locode.csv: the parts' rows, "true" in port for a port
PORTS = "ports"                         # in locode.missing: the port test did not arrive
PARTS = ("ABC", "DE", "FG", "HIJKL", "MNOPQRS", "TUVWXYZ")

MAX_AGE_DAYS = 30
GAP_SECONDS = 1.0              # between any two requests
PART_GAP_SECONDS = 5.0         # between two parts of the Wikidata question
FILE_SECONDS = 60.0            # a file that stops arriving for this long has failed
WIKIDATA_SECONDS = 75.0        # the most one Wikidata answer may take, in all
TOWN_KM = 100.0                # a Natural Earth port takes the country of the nearest town this near
_CODE = re.compile(r"^[A-Z]{2}[A-Z2-9]{3}$")
_POINT = re.compile(r"^Point\(\s*(-?[\d.]+(?:[eE]-?\d+)?)\s+(-?[\d.]+(?:[eE]-?\d+)?)\s*\)$")


class Failure(Exception):
    """Something went wrong that the user should read as one plain line."""


class Unanswered(Exception):
    """Wikidata did not answer a question (it ran out of time, or the answer
    was empty, broken or cut short). That part is named missing; it is not
    asked again in this run."""


def say(text=""):
    print(text, flush=True)


# --progress: the steps of a run, for the Settings panel's progress bar.
PROGRESS = False
STEPS = len(FILES) + 2          # each file, Wikidata, the build


def progress(done, words):
    if PROGRESS:
        print(f"@progress {done} {STEPS} {words}", flush=True)


def plural(count, word):
    many = {"country": "countries", "coded place": "coded places"}.get(word, word + "s")
    return f"{count:,} {word if count == 1 else many}"


def megabytes(count):
    return f"{count / 1e6:.1f} MB"


# ---------------------------------------------------------------- requests


class Polite:
    """One request at a time, at least GAP_SECONDS apart, naming the app."""

    def __init__(self):
        self._last = None
        self.count = 0

    def wait(self, gap=None):
        gap = GAP_SECONDS if gap is None else gap
        if self._last is not None:
            left = self._last + gap - time.monotonic()
            if left > 0:
                time.sleep(left)
        self._last = time.monotonic()
        self.count += 1

    def done(self):
        self._last = time.monotonic()


def _open(url, headers, timeout, method="GET"):
    request = urllib.request.Request(url, headers=headers, method=method)
    return urllib.request.urlopen(request, timeout=timeout)


def fetch_file(polite, url, target):
    """Fetch one file into target, through target.part. Raises Failure."""
    part = target.with_name(target.name + ".part")
    target.parent.mkdir(parents=True, exist_ok=True)
    polite.wait()
    try:
        with _open(url, {"User-Agent": user_agent()}, FILE_SECONDS) as response, open(part, "wb") as out:
            expected = response.headers.get("Content-Length")
            size = 0
            while chunk := response.read(1 << 20):
                out.write(chunk)
                size += len(chunk)
        if expected is not None and expected.isdigit() and int(expected) != size:
            raise Failure(f"arrived incomplete ({size:,} of {int(expected):,} bytes)")
        if target.suffix == ".zip":
            with zipfile.ZipFile(part) as bundle:
                if bundle.testzip() is not None:
                    raise Failure("the zip file is damaged")
        os.replace(part, target)
        return size
    except urllib.error.HTTPError as error:
        raise Failure(f"the server answered {error.code}") from None
    except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
        reason = getattr(error, "reason", error)
        raise Failure("timed out" if "timed out" in str(reason) else f"no answer ({reason})") from None
    except http.client.HTTPException:
        raise Failure("arrived incomplete") from None
    except zipfile.BadZipFile:
        raise Failure("the zip file is damaged") from None
    finally:
        polite.done()
        part.unlink(missing_ok=True)


def ask_wikidata(polite, url, query, columns, gap=None, may_be_empty=False):
    """One Wikidata question. Returns its rows. Raises Unanswered when the
    service ran out of time or the answer is empty, broken or cut short, and
    Failure when it refused or could not be reached. Never asked twice."""
    address = url + "?" + urllib.parse.urlencode({"query": query})
    headers = {"User-Agent": user_agent(with_address=True), "Accept": "text/csv"}
    polite.wait(gap)
    started = time.monotonic()
    body = bytearray()
    try:
        with _open(address, headers, WIKIDATA_SECONDS) as response:
            while chunk := response.read(1 << 16):
                body += chunk
                if time.monotonic() - started > WIKIDATA_SECONDS:
                    raise Unanswered("no whole answer within 75 seconds")
    except urllib.error.HTTPError as error:
        if error.code in (500, 502, 503, 504):        # its time limit, or its gateway's
            raise Unanswered(f"the service answered {error.code}, it ran out of time") from None
        raise Failure(f"the service answered {error.code}") from None
    except (TimeoutError, ConnectionError, urllib.error.URLError) as error:
        reason = str(getattr(error, "reason", error))
        if "timed out" in reason or isinstance(error, TimeoutError):
            raise Unanswered("no answer within 75 seconds") from None
        raise Failure(f"no answer ({reason})") from None
    except http.client.HTTPException:
        raise Unanswered("the answer was cut short") from None
    finally:
        polite.done()
    return read_answer(bytes(body), columns, may_be_empty)


def read_answer(body, columns, may_be_empty=False):
    """The rows of a CSV answer with exactly these columns, or Unanswered.
    A part of the code list may hold no row (no code starts so); the port
    test may not."""
    text = body.decode("utf-8", "replace")
    if "TimeoutException" in text or "QueryTimeout" in text:
        raise Unanswered("the service ran out of time")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows or rows[0] != columns:
        raise Unanswered("the answer was empty or not the expected table")
    if any(len(row) != len(columns) for row in rows[1:]):
        raise Unanswered("the answer was cut short")
    if len(rows) < 2 and not may_be_empty:
        raise Unanswered("the answer was empty")
    return rows[1:]


def part_query(letters):
    return QUERY % ("\n  FILTER(" + " || ".join(f'STRSTARTS(?code, "{letter}")' for letter in letters) + ")")


def part_words(part):
    if part == PORTS:
        return "which coded places are ports"
    return f"port codes starting with {part[0]} to {part[-1]}"


def fetch_wikidata(polite, url, folder, still_missing=None):
    """The port code list: the port test, then the six parts, one at a time.
    `still_missing` (from locode.missing) names what an earlier run lacked:
    then only those parts are asked, and the rows already here are kept.
    Returns (ok, what is missing now, why it failed)."""
    target = folder / WIKIDATA_FILE
    missing_file = folder / WIKIDATA_MISSING
    folder.mkdir(parents=True, exist_ok=True)
    kept, parts = [], PARTS
    if still_missing is not None and target.is_file():
        letters = set("".join(word for word in still_missing.split() if word != PORTS))
        parts = tuple(part for part in PARTS if letters & set(part))
        asked = set("".join(parts))
        with open(target, encoding="utf-8", newline="") as handle:
            rows = list(csv.reader(handle))
        if rows and rows[0] == COLUMNS:
            kept = [row for row in rows[1:] if len(row) == len(COLUMNS) and row[1][:1] not in asked]
        else:
            parts = PARTS
    missing, refused = [], None
    try:
        ports = {row[0] for row in ask_wikidata(polite, url, PORTS_QUERY, ["item"])}
        say(f"  Wikidata, {part_words(PORTS)}: {len(ports):,}")
    except (Failure, Unanswered) as problem:
        ports = None
        missing.append(PORTS)
        say(f"  Wikidata, {part_words(PORTS)}: failed ({problem})")
        refused = problem if isinstance(problem, Failure) else None
    rows = []
    for letters in parts:
        if refused is not None:
            # Refused or not reachable (not merely slow): ask nothing more this run.
            missing.append(letters)
            continue
        try:
            got = ask_wikidata(polite, url, part_query(letters), PART_COLUMNS, gap=PART_GAP_SECONDS,
                               may_be_empty=True)
            rows += [row + [""] for row in got]
            say(f"  Wikidata, {part_words(letters)}: {len(got):,} rows")
        except (Failure, Unanswered) as problem:
            missing.append(letters)
            say(f"  Wikidata, {part_words(letters)}: failed ({problem})")
            refused = problem if isinstance(problem, Failure) else None
    if not rows and not kept:
        return False, missing, str(refused) if refused else "no part of the code list arrived"
    if ports is not None:
        for row in kept + rows:
            row[5] = "true" if row[0] in ports else ""
    part = target.with_name(target.name + ".part")
    try:
        with open(part, "w", encoding="utf-8", newline="") as out:
            writer = csv.writer(out)
            writer.writerow(COLUMNS)
            writer.writerows(sorted(kept + rows, key=lambda row: (row[1], row[0])))
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)                # a write that failed (a full disk) leaves no scrap
    if missing:
        missing_file.write_text(" ".join(missing), encoding="utf-8")
    else:
        missing_file.unlink(missing_ok=True)
    return True, missing, ""


def head_size(polite, url):
    polite.wait()
    try:
        with _open(url, {"User-Agent": user_agent()}, FILE_SECONDS, method="HEAD") as response:
            length = response.headers.get("Content-Length")
            return int(length) if length and length.isdigit() else None
    finally:
        polite.done()


# ------------------------------------------------------------------ reading


def _number(text):
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _latin(text):
    """True when every letter is a Latin one (alternate names in other scripts are left out)."""
    return all(not c.isalpha() or unicodedata.name(c, "").startswith("LATIN") for c in text)


class Builder:
    """Fills one new place file from the downloaded files."""

    def __init__(self, connection):
        self.db = connection
        self.towns = {}              # (lat cell, lon cell) -> [(lat, lon, cc)], for the ports' countries
        self.counts = {}
        self.unread = set()          # extra files left out because they could not be read (runways.csv)

    def _names(self, place_id, names, port=False):
        keys = []
        for name in names:
            for key in name_keys(name, port):
                if key not in keys:
                    keys.append(key)
        self.db.executemany("INSERT INTO name VALUES (?, ?)", [(key, place_id) for key in keys])

    def _count(self, kind, n=1):
        self.counts[kind] = self.counts.get(kind, 0) + n

    def geonames(self, raw):
        with zipfile.ZipFile(raw / "cities1000.zip") as bundle:
            member = next(name for name in bundle.namelist() if name.endswith(".txt"))
            with bundle.open(member) as handle:
                for line in io.TextIOWrapper(handle, encoding="utf-8"):
                    row = line.rstrip("\n").split("\t")
                    if len(row) < 15:
                        continue
                    lat, lon = _number(row[4]), _number(row[5])
                    if lat is None or lon is None or not row[1]:
                        continue
                    place_id, cc = f"g:{row[0]}", row[8] or None
                    population = int(row[14]) if row[14].isdigit() else None
                    region = f"{cc}.{row[10]}" if cc and row[10] else None
                    self.db.execute("INSERT OR IGNORE INTO place VALUES (?, 'town', ?, ?, ?, ?, ?, 0, ?, 'geonames')",
                                    (place_id, row[1], cc, region, lat, lon, population))
                    others = [name for name in row[3].split(",")
                              if len(normalise(name)) >= 4 and _latin(name)] if row[3] else []
                    self._names(place_id, [row[1], row[2], *others])
                    keys = frozenset(key for key in (normalise(row[1]), normalise(row[2])) if key)
                    self.towns.setdefault((math.floor(lat), math.floor(lon)), []).append((lat, lon, cc, keys))
                    self._count("town")
        regions = raw / "admin1CodesASCII.txt"
        if regions.is_file():
            for line in regions.read_text(encoding="utf-8").splitlines():
                row = line.split("\t")
                if len(row) >= 2 and "." in row[0]:
                    self.db.execute("INSERT OR IGNORE INTO region VALUES (?, ?, ?)",
                                    (row[0], row[0].split(".")[0], row[1]))
                    self._count("region")

    def wikidata(self, raw):
        items = {}
        with open(raw / WIKIDATA_FILE, encoding="utf-8", newline="") as handle:
            reader = csv.reader(handle)
            if next(reader, None) != COLUMNS:
                raise Failure("the Wikidata file is not the expected table")
            for uri, code, name, coord, cc, port in reader:
                code = code.strip().upper()
                q = uri.rsplit("/", 1)[-1]
                if not _CODE.match(code) or not re.fullmatch(r"Q\d+", q):
                    continue
                item = items.setdefault(q, {"name": name, "codes": set(), "point": None, "ccs": [],
                                            "port": False})
                item["codes"].add(code)
                item["name"] = item["name"] or name
                point = _POINT.match(coord.strip())
                if point and item["point"] is None:
                    lon, lat = float(point.group(1)), float(point.group(2))
                    if -90 <= lat <= 90 and -180 <= lon <= 180:
                        item["point"] = (lat, lon)
                if cc and cc.upper() not in item["ccs"]:
                    item["ccs"].append(cc.upper())
                item["port"] = item["port"] or port.strip().lower() == "true"
        for q, item in items.items():
            codes = sorted(item["codes"])
            own = codes[0][:2]
            cc = own if own in item["ccs"] or not item["ccs"] else item["ccs"][0]
            lat, lon = item["point"] or (None, None)
            place_id = f"q:{q[1:]}"
            self.db.execute("INSERT INTO place VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, 'wikidata')",
                            (place_id, "port" if item["port"] else "town", item["name"] or None, cc,
                             lat, lon, int(item["port"])))
            self.db.executemany("INSERT OR IGNORE INTO locode VALUES (?, ?)",
                                [(code, place_id) for code in codes])
            if item["name"]:
                self._names(place_id, [item["name"]], item["port"])
            self._count("code", len(codes))
            self._count("port" if item["port"] else "coded place")

    def _nearest_country(self, lat, lon, name=None):
        """The country of the nearest town of the port's own name within
        TOWN_KM, else of the nearest town at all (added by the fixer: the
        Algeciras port point lies nearer a town of Gibraltar than Algeciras)."""
        best, best_km = None, TOWN_KM
        named, named_km = None, TOWN_KM
        key = normalise(name) if name else ""
        reach = max(1, math.ceil(TOWN_KM / (111.0 * max(0.05, math.cos(math.radians(lat))))))
        for dlat in (-1, 0, 1):
            for dlon in range(-reach, reach + 1):
                cell = (math.floor(lat) + dlat, (math.floor(lon) + dlon + 180) % 360 - 180)
                for town_lat, town_lon, cc, keys in self.towns.get(cell, ()):
                    km = _km(lat, lon, town_lat, town_lon)
                    if km < best_km:
                        best, best_km = cc, km
                    if key and key in keys and km < named_km:
                        named, named_km = cc, km
        return named or best

    def naturalearth(self, raw):
        ports = raw / "ne_10m_ports.geojson"
        if ports.is_file():
            for index, feature in enumerate(_features(ports)):
                props, geometry = feature.get("properties") or {}, feature.get("geometry") or {}
                coords = geometry.get("coordinates") if geometry.get("type") == "Point" else None
                name = props.get("name") or props.get("NAME")
                if not coords or not name:
                    continue
                lon, lat = float(coords[0]), float(coords[1])
                rank = props.get("scalerank")
                size = max(1, 11 - int(rank)) if isinstance(rank, (int, float)) else None
                place_id = f"n:{_ne_id(props, f'port{index}')}"
                self.db.execute("INSERT OR IGNORE INTO place VALUES (?, 'port', ?, ?, NULL, ?, ?, 1, ?, 'naturalearth')",
                                (place_id, name, self._nearest_country(lat, lon, name), lat, lon, size))
                self._names(place_id, [name], True)
                self._count("port")
        countries = raw / "ne_50m_admin_0_countries.geojson"
        if countries.is_file():
            boxes = {}
            for feature in _features(countries):
                props = feature.get("properties") or {}
                cc = next((props.get(key) for key in ("ISO_A2_EH", "ISO_A2", "iso_a2")
                           if re.fullmatch(r"[A-Z]{2}", str(props.get(key) or ""))), None)
                box = _box(feature.get("geometry") or {})
                if cc and box and cc not in boxes:
                    boxes[cc] = box
            self.db.executemany("INSERT INTO country VALUES (?, ?, ?, ?, ?)",
                                [(cc, *box) for cc, box in sorted(boxes.items())])
            self._count("country", len(boxes))
        seas = raw / "ne_10m_geography_marine_polys.geojson"
        if seas.is_file():
            for index, feature in enumerate(_features(seas)):
                props = feature.get("properties") or {}
                name = props.get("name") or props.get("NAME")
                box = _box(feature.get("geometry") or {})
                if not name or not box:
                    continue
                lat, lon = props.get("label_y"), props.get("label_x")
                if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
                    west, south, east, north = box
                    lat, lon = (south + north) / 2, ((west + (east if east >= west else east + 360)) / 2 + 180) % 360 - 180
                place_id = f"n:{_ne_id(props, f'sea{index}')}"
                added = self.db.execute("INSERT OR IGNORE INTO place VALUES (?, 'sea', ?, NULL, NULL, ?, ?, 0, NULL, 'naturalearth')",
                                        (place_id, name, lat, lon)).rowcount
                if added:
                    # Its box, for the place search to fit it on the screen.
                    self.db.execute("INSERT OR IGNORE INTO place_box VALUES (?, ?, ?, ?, ?)", (place_id, *box))
                self._names(place_id, [name])
                self._count("sea")

    def ourairports(self, raw):
        regions = raw / "regions.csv"
        if regions.is_file():
            with open(regions, encoding="utf-8", newline="") as handle:
                for row in csv.DictReader(handle):
                    if row.get("code") and row.get("name"):
                        self.db.execute("INSERT OR IGNORE INTO region VALUES (?, ?, ?)",
                                        (row["code"], row.get("iso_country") or None, row["name"]))
        sizes = {"large_airport": 3, "medium_airport": 2, "small_airport": 1, "seaplane_base": 1}
        kept = set()
        with open(raw / "airports.csv", encoding="utf-8", newline="") as handle:
            for row in csv.DictReader(handle):
                size = sizes.get(row.get("type"))
                lat, lon = _number(row.get("latitude_deg")), _number(row.get("longitude_deg"))
                if size is None or lat is None or lon is None or not row.get("ident") or not row.get("name"):
                    continue
                place_id = f"a:{row['ident']}"
                added = self.db.execute("INSERT OR IGNORE INTO place VALUES (?, 'airport', ?, ?, ?, ?, ?, 0, ?, 'ourairports')",
                                        (place_id, row["name"], row.get("iso_country") or None,
                                         row.get("iso_region") or None, lat, lon, size)).rowcount
                if added:
                    self.db.executemany("INSERT INTO airport_code VALUES (?, ?, ?)",
                                        [(code, kind, place_id) for kind, code in _airport_codes(row)])
                    # Its facts for the airport card ("Ports and airports on the map").
                    self.db.execute("INSERT OR IGNORE INTO airport_info VALUES (?, ?, ?, ?, ?, ?, ?)",
                                    (place_id, row.get("type"), _short(row.get("municipality")),
                                     _whole(row.get("elevation_ft")),
                                     int((row.get("scheduled_service") or "").strip().lower() == "yes"),
                                     _https(row.get("wikipedia_link")), _https(row.get("home_link"))))
                    kept.add(row["ident"])
                self._names(place_id, [row["name"]])
                self._count("airport")
        runways = raw / "runways.csv"
        if runways.is_file():
            self.runways(runways, kept)

    def runways(self, path, kept):
        """The runways of the airports kept (added 7 December 2026, for the
        airport card). A row that cannot be read is left out alone; a runway
        of an airport not kept is left out. A file that cannot be read to its
        end (a byte that is no UTF-8, a broken CSV) is left out whole, alone:
        the airports stay, the source is "ok ... (without runways.csv)", and
        only this file is marked old, so the next run fetches it again."""
        rows = []
        try:
            with open(path, encoding="utf-8", newline="") as handle:
                for row in csv.DictReader(handle):
                    try:
                        ident = (row.get("airport_ident") or "").strip()
                        if ident not in kept:
                            continue
                        ends = [(row.get(key) or "").strip() for key in ("le_ident", "he_ident")]
                        name = "/".join(end for end in ends if end)[:16] or None
                        length = _whole(row.get("length_ft"))
                        if name is None and length is None:     # nothing to show of it
                            continue
                        rows.append((f"a:{ident}", name, length, _whole(row.get("width_ft")),
                                     _short(row.get("surface"), 40), int((row.get("lighted") or "").strip() == "1"),
                                     int((row.get("closed") or "").strip() == "1")))
                    except (AttributeError, TypeError, ValueError):
                        continue
        except (OSError, csv.Error, ValueError) as error:
            say(f"  OurAirports: {path.name} left out, it could not be read ({error}); "
                "it is downloaded again on the next run")
            self.unread.add(path.name)
            try:
                os.utime(path, (0, 0))
            except OSError:
                pass
            return
        # Written only once the whole file has been read (the place file is
        # built with journal_mode OFF, where a rollback cannot be counted on).
        self.db.executemany("INSERT INTO runway VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        if rows:
            self._count("runway", len(rows))


def _whole(text):
    """A whole number from a list's cell, or None (empty, not a number, absurd)."""
    value = _number((text or "").strip() if isinstance(text, str) else text)
    return int(round(value)) if value is not None and abs(value) < 1e6 else None


def _short(text, most=80):
    """A plain short text from a list's cell, or None."""
    if not isinstance(text, str):
        return None
    text = " ".join(text.split())
    return text[:most] or None


def _https(text):
    """An address from a list's cell when it is a plain https one (no
    backslash, no name or password, no port), else None. Whether its host may
    be opened is decided by the engine, again, before it opens it."""
    if not isinstance(text, str):
        return None
    text = text.strip()
    if not text or len(text) > 500 or "\\" in text or any(ord(c) < 33 or ord(c) > 126 for c in text):
        return None
    try:
        parts = urllib.parse.urlsplit(text)
    except ValueError:
        return None
    if parts.scheme != "https" or not parts.hostname or parts.netloc.lower() != parts.hostname:
        return None
    return text


def _airport_codes(row):
    """(kind, code) of an OurAirports row, for the place search: its ICAO code
    (`icao_code`, else `gps_code` or `ident` when four letters) and its IATA
    code (`iata_code`, three letters)."""
    codes = []
    icao = next((value for value in ((row.get(key) or "").strip().upper() for key in ("icao_code", "gps_code", "ident"))
                 if re.fullmatch(r"[A-Z]{4}", value)), None)
    if icao:
        codes.append(("icao", icao))
    iata = (row.get("iata_code") or "").strip().upper()
    if re.fullmatch(r"[A-Z]{3}", iata):
        codes.append(("iata", iata))
    return codes


def _features(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    return data.get("features") or [] if isinstance(data, dict) else []


def _ne_id(props, fallback):
    value = props.get("ne_id") or props.get("NE_ID")
    return str(int(value)) if isinstance(value, (int, float)) else fallback


def _km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * math.asin(min(1.0, math.sqrt(h)))


def _box(geometry):
    """(west, south, east, north) of a polygon or multipolygon; west greater
    than east when it crosses the 180 degree line."""
    points = []

    def walk(item):
        if isinstance(item, list) and item and isinstance(item[0], (int, float)):
            points.append((float(item[0]), float(item[1])))
        elif isinstance(item, list):
            for inner in item:
                walk(inner)
    walk(geometry.get("coordinates"))
    if not points:
        return None
    lons, lats = [p[0] for p in points], [p[1] for p in points]
    west, east = min(lons), max(lons)
    if east - west > 180:                        # try it the other way round the world
        shifted = [lon % 360 for lon in lons]
        if max(shifted) - min(shifted) < east - west:
            west, east = min(shifted), max(shifted)
            west, east = (west + 180) % 360 - 180, (east + 180) % 360 - 180
    return round(west, 4), round(min(lats), 4), round(east, 4), round(max(lats), 4)


# ------------------------------------------------------------------ building


def file_date(path):
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).strftime("%Y-%m-%d")


def stale(folder):
    """Marks every downloaded file of one source as old (the files stay, so a
    --build-only still has them), so that the next normal run fetches them again."""
    for path in folder.iterdir() if folder.is_dir() else ():
        if path.is_file() and path.name != WIKIDATA_MISSING:
            try:
                os.utime(path, (0, 0))
            except OSError:
                pass


def build(folder, failures):
    """Build places-building.sqlite from raw\\ and swap it in. Returns the
    path it ended up at, or None when no source could be used."""
    raw = folder / "raw"
    building = folder / BUILDING_FILE
    building.unlink(missing_ok=True)
    started = time.monotonic()
    connection = sqlite3.connect(building)
    try:
        connection.execute("PRAGMA journal_mode = OFF")
        connection.execute("PRAGMA synchronous = OFF")
        create_tables(connection)
        builder = Builder(connection)
        status = {}
        needs = {"geonames": "cities1000.zip", "wikidata": WIKIDATA_FILE,
                 "naturalearth": "ne_10m_ports.geojson", "ourairports": "airports.csv"}
        # GeoNames first: the Natural Earth ports take their country from its towns.
        for source in ("geonames", "wikidata", "naturalearth", "ourairports"):
            main = raw / source / needs[source]
            if not main.is_file():
                status[source] = f"missing: {failures.get(source) or 'not downloaded'}"
                say(f"  {NAMES[source]}: not used ({status[source][9:]})")
                continue
            try:
                getattr(builder, source)(raw / source)
                connection.commit()
            except (OSError, ValueError, KeyError, csv.Error, zipfile.BadZipFile, Failure,
                    json.JSONDecodeError) as error:
                status[source] = f"missing: could not be read ({error})"
                say(f"  {NAMES[source]}: not used, the file could not be read ({error}); "
                    "it is downloaded again on the next run")
                # (Added by the fixer: a damaged file was kept as "already
                # here" for 30 days.) Marked old, so the next run fetches it again.
                stale(raw / source)
                failures.setdefault(source, "a downloaded file could not be read")
                continue
            lacking = [name for src, name, _ in FILES
                       if src == source and (not (raw / src / name).is_file() or name in builder.unread)]
            if any(name in builder.unread for src, name, _ in FILES if src == source):
                failures.setdefault(source, f"{', '.join(sorted(builder.unread))} could not be read")
            status[source] = f"ok {file_date(main)}" + (f" (without {', '.join(lacking)})" if lacking else "")
        if not any(value.startswith("ok") for value in status.values()):
            connection.close()
            building.unlink(missing_ok=True)
            return None
        missing_parts = raw / "wikidata" / WIKIDATA_MISSING
        meta = {"schema": str(SCHEMA),
                "built": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "wikidata_missing": missing_parts.read_text(encoding="utf-8").strip()
                if missing_parts.is_file() and status["wikidata"].startswith("ok") else ""}
        meta.update({f"source:{source}": value for source, value in status.items()})
        connection.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())
        create_indexes(connection)
        connection.execute("ANALYZE")
        connection.execute("INSERT INTO meta VALUES ('complete', '1')")
        connection.commit()
    except BaseException:
        connection.close()
        building.unlink(missing_ok=True)
        raise
    connection.close()
    counts = ", ".join(plural(count, kind) for kind, count in builder.counts.items())
    say(f"  built in {time.monotonic() - started:.0f} s: {counts}")
    target = folder / FILE
    try:
        os.replace(building, target)
    except PermissionError:
        # Planeteer - MAATS has the old file open: keep the new one beside it.
        new = folder / NEW_FILE
        new.unlink(missing_ok=True)
        os.replace(building, new)
        say("  Close Planeteer - MAATS and start it again: the new lists are used from then.")
        return new
    return target


# -------------------------------------------------------------------- runs


def is_fresh(path):
    return path.is_file() and time.time() - path.stat().st_mtime < MAX_AGE_DAYS * 86400


def address(base, source, name, default):
    return f"{base}{source}/{name}" if base else default + name


def download(folder, base, refresh):
    """Fetch what is wanted, one file at a time. Returns {source: why it failed}."""
    raw = folder / "raw"
    polite = Polite()
    failures = {}
    for step, (source, name, home) in enumerate(FILES):
        progress(step, f"{NAMES[source]} {name}")
        target = raw / source / name
        if not refresh and is_fresh(target):
            say(f"  {NAMES[source]} {name}: already here")
            continue
        try:
            size = fetch_file(polite, address(base, source, name, home), target)
            say(f"  {NAMES[source]} {name}: {megabytes(size)}")
        except Failure as error:
            failures.setdefault(source, f"{name} failed ({error})")
            say(f"  {NAMES[source]} {name}: failed ({error})")
    progress(len(FILES), "Wikidata port codes")
    target = raw / "wikidata" / WIKIDATA_FILE
    missing_file = raw / "wikidata" / WIKIDATA_MISSING
    if not refresh and is_fresh(target) and not missing_file.is_file():
        say("  Wikidata port codes: already here")
    else:
        started = time.monotonic()
        still_missing = None
        if not refresh and is_fresh(target) and missing_file.is_file():
            still_missing = missing_file.read_text(encoding="utf-8")
            say(f"  Wikidata: asking only what an earlier run lacked ({still_missing.strip()})")
        ok, missing, why = fetch_wikidata(polite, f"{base}wikidata/sparql" if base else WIKIDATA,
                                          raw / "wikidata", still_missing)
        if ok:
            say(f"  Wikidata port codes: {megabytes(target.stat().st_size)} in "
                f"{time.monotonic() - started:.0f} s")
        else:
            failures["wikidata"] = why
            say(f"  Wikidata port codes: failed ({why})")
        for part in missing:
            if part == PORTS:
                say("  Which coded places are ports is missing; run the tool again later.")
            else:
                words = part_words(part)
                say(f"  {words[0].upper()}{words[1:]} are missing; run the tool again later.")
    return failures


def dry_run(folder, base):
    polite = Polite()
    total = 0
    for source, name, home in FILES:
        target = folder / "raw" / source / name
        try:
            size = head_size(polite, address(base, source, name, home))
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException) as error:
            say(f"  {NAMES[source]} {name}: no answer ({getattr(error, 'reason', error)})")
            continue
        would = "already here" if is_fresh(target) else "would be fetched"
        say(f"  {NAMES[source]} {name}: {megabytes(size) if size else 'size not given'}, {would}")
        if size and not is_fresh(target):
            total += size
    say(f"  Wikidata port codes: not asked in a dry run (about 2 to 4 MB)")
    say(f"About {megabytes(total)} would be downloaded, plus Wikidata.")


def list_installed(folder):
    path = folder / FILE
    if not path.is_file():
        say(f"No place lists are installed in {folder}")
        return
    connection = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    try:
        meta = dict(connection.execute("SELECT key, value FROM meta"))
        kinds = dict(connection.execute("SELECT kind, COUNT(*) FROM place GROUP BY kind"))
        codes = connection.execute("SELECT COUNT(DISTINCT code) FROM locode").fetchone()[0]
    except sqlite3.Error as error:
        say(f"{path} is not a usable place file ({error})")
        return
    finally:
        connection.close()
    finished = meta.get("complete") == "1" and meta.get("schema") == str(SCHEMA)
    say(f"Place lists in {path} ({megabytes(path.stat().st_size)}), built {meta.get('built')}"
        + ("" if finished else ", NOT FINISHED: it is not used"))
    for source in SOURCES:
        say(f"  {NAMES[source]}: {meta.get(f'source:{source}', 'missing')}")
    if meta.get("wikidata_missing"):
        say(f"  Wikidata parts missing: {meta['wikidata_missing']}")
    say("  " + ", ".join(plural(count, kind) for kind, count in sorted(kinds.items()))
        + f", {codes:,} port codes")
    if (folder / NEW_FILE).is_file():
        say(f"  A newer build waits in {NEW_FILE}: it is used from the next start of Planeteer - MAATS.")


# ------------------------------------------------------------- command line


def parse_arguments(argv):
    parser = argparse.ArgumentParser(description="Download the free place lists and build places.sqlite.")
    parser.add_argument("command", nargs="?", choices=["fetch", "list"], default="fetch",
                        help="fetch (the default) or list what is installed")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--refresh", action="store_true", help="download every file again")
    group.add_argument("--dry-run", action="store_true", help="ask each file's size, write nothing")
    group.add_argument("--build-only", action="store_true", help="build from the files already here")
    parser.add_argument("--base-url", help=argparse.SUPPRESS)   # tests only: a stand-in on this PC
    parser.add_argument("--progress", action="store_true",
                        help="print @progress lines for a progress bar (the Settings panel uses this)")
    arguments = parser.parse_args(argv)
    if arguments.command == "list" and (arguments.refresh or arguments.dry_run or arguments.build_only
                                        or arguments.progress):
        parser.error("'list' takes no other option")
    if arguments.base_url:
        parts = urllib.parse.urlsplit(arguments.base_url)
        if parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost"):
            parser.error("--base-url is for tests only and must be http://127.0.0.1:<port>/")
        if not arguments.base_url.endswith("/"):
            arguments.base_url += "/"
    return arguments


LOCK_FILE = "get_places.lock"


class Lock:
    """Held while the tool downloads or builds, so that a second run started
    at the same time stops at once instead of writing the same files (added
    by the fixer). The system lets go of it when the run ends, however it ends."""

    def __init__(self, folder):
        self.path = folder / LOCK_FILE
        self.handle = None

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self.path, "a+b")
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            raise Failure("the tool is already running (another window?); let it finish, then try again") from None
        self.handle = handle
        return self

    def __exit__(self, *_):
        try:
            if os.name == "nt":
                import msvcrt
                self.handle.seek(0)
                msvcrt.locking(self.handle.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
        self.handle.close()
        try:
            self.path.unlink()
        except OSError:
            pass
        return False


def main(argv=None):
    global PROGRESS
    arguments = parse_arguments(argv)
    PROGRESS = arguments.progress
    folder = data_home() / "places"
    gaps = False
    try:
        if arguments.command == "list":
            list_installed(folder)
            return 0
        say(f"Place lists folder: {folder}")
        if arguments.dry_run:
            dry_run(folder, arguments.base_url)
            say("SUCCESS: dry run only, nothing was downloaded or written")
            return 0
        with Lock(folder):
            failures = {}
            if not arguments.build_only:
                say("Downloading, one file at a time:")
                failures = download(folder, arguments.base_url, arguments.refresh)
            progress(STEPS - 1, "Building places.sqlite")
            say("Building places.sqlite:")
            built = build(folder, failures)
            if built is None:
                say("FAILED: no list could be used, so nothing was built. Run the tool again later.")
                return 1
            say(f"  {built.name}: {megabytes(built.stat().st_size)}")
            for source, why in failures.items():
                say(f"  {NAMES[source]}: failed ({why}); run the tool again later.")
            gaps = bool(failures) or (folder / "raw" / "wikidata" / WIKIDATA_MISSING).is_file()
    except KeyboardInterrupt:
        say("FAILED: stopped before it finished; nothing half-done was kept")
        (folder / BUILDING_FILE).unlink(missing_ok=True)
        return 1
    except (Failure, OSError, sqlite3.Error) as problem:
        say(f"FAILED: {problem}")
        return 1
    # Built, but not all of it: said plainly, so that "SUCCESS" alone always means "everything".
    say("SUCCESS, with gaps: run the tool again later for what is missing" if gaps else "SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
