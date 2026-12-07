"""Places in the search box and typed positions (engine/placesearch.py,
docs/ARCHITECTURE.md, "Place search"). Offline: the made-up place list of
--source fake, small place files written here, and a made-up crowd of
towns for the timing. Every name, code and position is made up, except the
names of countries and of the built-in straits of engine/data/places.json."""

import json
import random
import sqlite3
import statistics
import time
from pathlib import Path

import pytest

from engine.destination import DestinationReader
from engine.placedb import FAKE_FILE, create_indexes, create_tables, name_keys, open_fake, open_real
from engine.placesearch import PLACES_AT_MOST, PlaceSearch, country_views, read_position, regroup
from engine.search import Search

# ------------------------------------------------------------ typed positions


@pytest.mark.parametrize("typed, where", [
    ("51.5, -0.1", (51.5, -0.1)),
    ("51.5 -0.1", (51.5, -0.1)),
    ("51.5,-0.1", (51.5, -0.1)),
    ("  -33.86;151.21 ", (-33.86, 151.21)),
    ("51.5/-0.1", (51.5, -0.1)),
    ("51.5°, -0.1°", (51.5, -0.1)),
    ("51, -0.1", (51.0, -0.1)),                   # one decimal point is enough
    ("+12.25 +100", (12.25, 100.0)),
    ("151.21, -33.86", (-33.86, 151.21)),         # cannot be a latitude: swapped
    ("-0.1, 51.5", (-0.1, 51.5)),                 # both orders valid: latitude first
    ("51.5N 0.1W", (51.5, -0.1)),
    ("51.5n 0.1w", (51.5, -0.1)),
    ("N51.5 W0.1", (51.5, -0.1)),
    ("51°30'N 0°7'W", (51.5, -7 / 60)),
    ("51°30′N 0°7′W", (51.5, -7 / 60)),           # the typographer's primes
    ("51º30’N, 0º7’W", (51.5, -7 / 60)),
    ("51 30 N 0 7 W", (51.5, -7 / 60)),
    ("51°30'15\"N 0°7'30\"W", (51 + 30 / 60 + 15 / 3600, -(7 / 60 + 30 / 3600))),
    ("51°30'15''N 0°7'30''W", (51 + 30 / 60 + 15 / 3600, -(7 / 60 + 30 / 3600))),
    ("0 7 W, 51 30 N", (51.5, -7 / 60)),          # longitude first, said by its letter
    ("53-36.00S 036-23.00W", (-53.6, -(36 + 23 / 60))),
    ("S 12 E 130", (-12.0, 130.0)),
    ("90N 180E", (90.0, 180.0)),
])
def test_positions_are_read_in_their_usual_forms(typed, where):
    found = read_position(typed)
    assert found is not None, typed
    assert found == pytest.approx(where, abs=1e-9)


@pytest.mark.parametrize("typed", [
    "1-2", "1 2", "12 34", "51, 0", "51 0",        # two whole numbers, no letters: anything
    "200000001", "1111117", "IMO 1111117", "MMSI 200000001",   # a ship's number
    "GENOA", "DOVER", "TESTHAVEN", "BRL204", "QX-TBB", "000b01", "QX7TW",
    "N 1 X", "51.5N", "N51.5", "51.5N 0.1N", "51.5E 0.1W",    # one axis twice, or a stray letter
    "SEA 1 N 2 E", "51.5 N 0.1 W 3",
    "91.5, 95.5", "200.5, 10.5", "200.5, 100.5",            # out of range either way
    "91N 10E", "10N 181E",
    "51 60 N 0 7 W", "51 30 60 N 0 7 W",                  # minutes and seconds under 60
    "51.5 30 N 0 7 W", "51 30.5 15 N 0 7 W",              # minutes only after whole degrees
    "1234 N 5 E",
    "", "   ", "51.5, -0.1, 3.2", "51.5 -0.1 extra", None, "5" * 70,
])
def test_what_is_never_a_position(typed):
    assert read_position(typed) is None


# ------------------------------------------------------------ the made-up list


@pytest.fixture(scope="module")
def fake():
    db = open_fake()
    finder = PlaceSearch(db, DestinationReader(db))
    finder.start()                 # at once for the list in memory
    assert finder.ready
    yield finder
    db.close()


def rows(finder, query):
    return [(p["name"], p["kind"], p["group"]) for p in finder.find(query)]


def test_a_town_its_port_and_its_airport(fake):
    found = fake.find("Testhaven")
    assert [(p["id"], p["what"], p["group"], p["match"]) for p in found] == [
        ("q:9000101", "Port", 1, "name"),          # the port's name without "Port of"; the weightier
        ("g:9000001", "Town", 1, "name"),
        ("a:QQTH", "Airport", 2, "name")]
    port, town, airport = found
    assert (port["name"], port["country"], port["cc"], port["codes"], port["zoom"]) == (
        "Port of Testhaven", "Netherlands", "NL", ["NLQTH"], 12)
    # The town and its own coded item are one row, carrying the code.
    assert (town["name"], town["codes"], town["zoom"], town["bbox"]) == ("Testhaven", ["NLQTH"], 11, None)
    assert (airport["codes"], airport["zoom"]) == (["QTX", "QQTH"], 12)
    assert all(p["id"] != "q:9000102" for p in found)


@pytest.mark.parametrize("typed", ["NLQTH", "nlqth", "NL QTH", "NL-QTH"])
def test_a_port_code_is_one_row_first(typed, fake):
    found = fake.find(typed)
    assert len(found) == 1
    port = found[0]
    assert (port["id"], port["group"], port["match"], port["name"], port["town"], port["codes"]) == (
        "q:9000101", 0, "code", "Port of Testhaven", "Testhaven", ["NLQTH"])


def test_a_code_whose_point_is_a_town(fake):
    place = fake.find("GRQKM")[0]
    assert (place["kind"], place["what"], place["name"], place["town"], place["codes"], place["group"]) == (
        "town", "Place", "Kalimera", None, ["GRQKM"], 0)
    assert fake.find("DEQZZ") == []                          # no such code, no such name


@pytest.mark.parametrize("typed, group", [("QHX", 0), ("qhx", 0), ("QQHV", 0), ("qqhv", 0), ("QTX", 1), ("QQTH", 1)])
def test_airport_codes(typed, group, fake):
    found = fake.find(typed)
    assert found[0]["kind"] == "airport" and found[0]["group"] == group and found[0]["match"] == "code"
    # A large airport's code is a code (group 0); a smaller one's ranks as an exact name.


def test_a_country_is_flown_to_as_its_box(fake):
    country = fake.find("finland")[0]
    assert (country["id"], country["kind"], country["what"], country["group"], country["country"]) == (
        "c:FI", "country", "Country", 1, "Finland")
    assert country["bbox"] == [20.6, 59.8, 31.6, 70.1]
    assert country["lat"] == pytest.approx(64.95) and country["lon"] == pytest.approx(26.1)
    assert fake.find("Holland")[0]["id"] == "c:NL"           # another spelling
    assert fake.find("spain") == []                          # no box in the made-up list: not found
    # Two letters find a country only by its exact spelling, never by its start.
    assert all(p["kind"] != "country" for p in fake.find("fi"))
    assert [p["id"] for p in fake.find("nether")][:1] == ["c:NL"]


def test_seas_by_their_start_and_by_a_later_word(fake):
    gulf = fake.find("gulf")[0]
    assert (gulf["name"], gulf["what"], gulf["group"], gulf["bbox"], gulf["zoom"]) == (
        "Gulf of Testland", "Gulf", 2, [22.5, 59.2, 30.3, 60.8], 6)
    later = fake.find("testland")[0]                         # a whole later word of a big place: its name
    assert (later["name"], later["group"]) == ("Gulf of Testland", 1)
    assert fake.find("testla")[0]["group"] == 2              # the start of a later word: as "starts with"
    assert fake.find("tes")[-1]["group"] == 3                # ... but not for 1 to 3 letters
    strait = fake.find("quellsund")[0]
    assert (strait["name"], strait["what"], strait["bbox"], strait["zoom"], strait["country"]) == (
        "Strait of Quellsund", "Strait", None, 7, None)       # no box: its middle at a strait's zoom


def test_how_a_place_is_ranked(fake):
    assert rows(fake, "testfield")[0] == ("Harjuvik Testfield Airport", "airport", 1)   # large, a whole word
    assert rows(fake, "field") == []             # a small airfield is never found by a later word
    assert regroup(3, 800_000, "TES") == 3                                   # never for 1 to 3 letters
    assert regroup(3, 800_000, "HEATHROW", whole=True) == 1
    assert regroup(3, 800_000, "HEATH", whole=False) == 2
    assert regroup(3, 3_000_000, "GULF", whole=True) == 2                    # a common word is no name
    assert regroup(3, 799_999, "HEATHROW", whole=True) == 3
    assert regroup(1, 14_999, "LO") == 2 and regroup(1, 15_000, "LO") == 1   # a small exact name, 1 to 3 letters
    assert regroup(1, 800, "LAHTLA") == 1                                    # typed out in full: its name
    assert regroup(0, 1, "QX") == 0


def test_a_country_is_shown_where_its_towns_are():
    # A made-up mainland of 100 towns and a far island group of 8: the island is left out.
    mainland = [("QA", 40 + (n % 10) * 0.5, -8 + (n // 10) * 0.4) for n in range(100)]
    islands = [("QA", 38 + n * 0.1, -28 + n * 0.2) for n in range(8)]
    view = country_views(mainland + islands)["QA"]
    assert view[0] == pytest.approx(-8 - 0.3) and view[2] == pytest.approx(-4.4 + 0.3)
    assert view[1] == pytest.approx(40 - 0.3) and view[3] == pytest.approx(44.5 + 0.3)
    # Two halves of one size far apart are both kept.
    halves = mainland + [("QA", lat, lon + 20) for _, lat, lon in mainland]
    assert country_views(halves)["QA"][2] == pytest.approx(15.6 + 0.05 * 23.6)    # room: 5 % of its width
    # Across the 180 degree line, the narrow way round.
    across = [("QB", -17 + (n % 5) * 0.2, 178 + (n // 5) * 0.5) for n in range(40)]     # 178 E to 178.5 W
    across = [(cc, lat, lon - 360 if lon > 180 else lon) for cc, lat, lon in across]
    west, _, east, _ = country_views(across)["QB"]
    assert west > 0 > east and west == pytest.approx(178 - 0.3) and east == pytest.approx(181.5 - 360 + 0.3)
    # Fewer than 20 towns: none (Natural Earth's box stays).
    assert "QC" not in country_views([("QC", 1.0, 1.0)] * 19)


def test_a_country_after_a_comma_narrows(fake):
    assert [(p["kind"], p["cc"]) for p in fake.find("Brindlemouth, US")] == [("port", "US"), ("town", "US")]
    assert {p["cc"] for p in fake.find("Brindlemouth, United Kingdom")} == {"GB"}
    assert {p["cc"] for p in fake.find("brindlemouth,uk")} == {"GB"}
    assert len(fake.find("Brindlemouth")) == 4                # both countries, port and town each
    assert fake.find("Brindlemouth, Nowhere") == []          # not a country: the whole text is the name
    assert fake.find("Brindlemouth, FI") == []


def test_one_place_one_row_and_short_keys(fake):
    found = fake.find("harjuvik")
    assert [(p["name"], p["what"]) for p in found] == [
        ("Harjuvik Harbour", "Port"), ("Harjuvik", "Town"), ("Harjuvik Testfield Airport", "Airport")]
    assert fake.find("h") == [] and fake.find(" -h- ") == []
    assert [p["name"] for p in fake.find("ko")] == ["Port of Koskela", "Koskela", "Koskela Field"]
    for typed in ("te", "tes", "test"):
        assert 0 < len(fake.find(typed)) <= PLACES_AT_MOST


def test_nothing_without_the_lists():
    finder = PlaceSearch(None)
    assert finder.lists == "none" and finder.find("Testhaven") == [] and finder.find("NLQTH") == []
    assert finder.near(51.92, 4.3) == {"lat": 51.92, "lon": 4.3, "near": None, "near_km": None}
    finder.start()
    finder.prepare()                                         # nothing to make


def test_a_position_names_the_nearest_town(fake):
    assert fake.near(51.921, 4.305) == {"lat": 51.921, "lon": 4.305, "near": "Testhaven, Netherlands",
                                        "near_km": pytest.approx(0.4, abs=0.1)}
    assert fake.near(0.0, -30.0)["near"] is None              # no town within 50 km


# ------------------------------------------------------------ files on disk


def write_list(path: Path, *, new_tables: bool = True, extra=(), regions=()):
    """The made-up list written as a real place file (lists "full"); a row of
    `extra` may have other names ("names") and a region, and `regions` are
    (code, cc, name) rows of the region table."""
    rows = json.loads(FAKE_FILE.read_text(encoding="utf-8"))
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    create_tables(db)
    if not new_tables:
        db.executescript("DROP TABLE place_box; DROP TABLE airport_code;")
    meta = {"schema": "1", "complete": "1", "built": "2026-12-04T09:00:00Z", "wikidata_missing": ""}
    meta.update({f"source:{s}": "ok 2026-12-04" for s in ("geonames", "wikidata", "naturalearth", "ourairports")})
    db.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())
    for row in [*rows, *extra]:
        if row["kind"] == "country":
            db.execute("INSERT INTO country VALUES (?, ?, ?, ?, ?)", (row["cc"], *row["box"]))
            continue
        if row["kind"] == "region":
            db.execute("INSERT INTO region VALUES (?, ?, ?)", (row["code"], row["cc"], row["name"]))
            continue
        port = bool(row.get("port"))
        db.execute("INSERT INTO place VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'test')",
                   (row["id"], row["kind"], row["name"], row.get("cc"), row.get("region"), row["lat"], row["lon"],
                    int(port), row.get("size")))
        keys = {k for spelling in (row["name"], *row.get("names", ())) for k in name_keys(spelling, port)}
        db.executemany("INSERT INTO name VALUES (?, ?)", [(k, row["id"]) for k in sorted(keys)])
        if row.get("code"):
            db.execute("INSERT INTO locode VALUES (?, ?)", (row["code"], row["id"]))
        if new_tables and row.get("box"):
            db.execute("INSERT INTO place_box VALUES (?, ?, ?, ?, ?)", (row["id"], *row["box"]))
        for kind in ("icao", "iata"):
            if new_tables and row.get(kind):
                db.execute("INSERT INTO airport_code VALUES (?, ?, ?)", (row[kind], kind, row["id"]))
    db.executemany("INSERT INTO region VALUES (?, ?, ?)", regions)
    create_indexes(db) if new_tables else db.executescript(
        "CREATE INDEX name_key ON name (key); CREATE INDEX place_spot ON place (kind, lat, lon);")
    db.commit()
    db.close()


def test_a_file_built_before_the_new_tables_is_still_searched(home):
    write_list(home / "places" / "places.sqlite", new_tables=False)
    db = open_real(home / "places")
    try:
        assert db.lists == "full" and not db.has_boxes and not db.has_airport_codes
        finder = PlaceSearch(db, DestinationReader(db))
        finder.prepare()
        # The ICAO code that is the airport's own id is found; an IATA code is not.
        airport = finder.find("QQHV")[0]
        assert (airport["id"], airport["group"], airport["codes"]) == ("a:QQHV", 0, ["QQHV"])
        assert all(p["kind"] != "airport" for p in finder.find("QHX"))
        # A sea is flown to at its middle, at the zoom of its kind.
        gulf = finder.find("gulf of testland")[0]
        assert (gulf["bbox"], gulf["zoom"]) == (None, 6)
        assert finder.find("finland")[0]["bbox"] == [20.6, 59.8, 31.6, 70.1]
    finally:
        db.close()


def test_the_built_in_straits_join_the_full_lists(home, fake):
    write_list(home / "places" / "places.sqlite")
    db = open_real(home / "places")
    try:
        finder = PlaceSearch(db, DestinationReader(db))
        finder.prepare()
        hormuz = finder.find("hormuz")[0]
        assert (hormuz["id"], hormuz["kind"], hormuz["what"], hormuz["zoom"], hormuz["group"]) == (
            "b:strait-of-hormuz", "sea", "Strait", 7, 1)
        assert finder.find("suez canal")[0]["zoom"] == 9
        assert finder.find("bosporus")[0]["what"] == "Strait"
        assert finder.find("hormuz, IR") == []                # a strait has no country
    finally:
        db.close()
    assert fake.find("hormuz") == []                          # the made-up list stays made up


def test_the_engine_reads_the_file_once_and_the_index_in_a_thread(home):
    write_list(home / "places" / "places.sqlite")
    db = open_real(home / "places")
    try:
        finder = PlaceSearch(db, DestinationReader(db))
        assert not finder.ready
        # Before the index is made, a short key finds exact names, codes and built-in straits only.
        assert {p["id"][:2] for p in finder.find("ko")} <= {"b:"}
        finder.start()
        deadline = time.monotonic() + 10
        while not finder.ready:
            assert time.monotonic() < deadline, "the index of notable places was never made"
            time.sleep(0.01)
        assert "Port of Koskela" in [p["name"] for p in finder.find("ko")]
        with pytest.raises(sqlite3.OperationalError):
            db._db.execute("INSERT INTO region VALUES ('X', 'X', 'X')")   # still never written
    finally:
        db.close()


# ------------------------------------------------------------ found the review's way (REVIEWED)

# Made-up places beside the made-up list, for the review's findings. "Herzegovina"
# is a word of a country's name (Bosnia and Herzegovina), as "Indian Ocean" is of
# British Indian Ocean Territory's.
MORE = [
    {"id": "g:9000401", "kind": "town", "name": "Herzegovina", "cc": "NL", "lat": 52.1, "lon": 5.1, "size": 20000},
    {"id": "c:BA", "kind": "country", "cc": "BA", "box": [15.7, 42.5, 19.6, 45.3]},
    {"id": "c:US", "kind": "country", "cc": "US", "box": [-125.0, 24.5, -66.9, 49.4]},
    {"id": "g:9000402", "kind": "town", "name": "Testfield", "cc": "FI", "lat": 61.0, "lon": 25.0, "size": 50000},
    {"id": "g:9000403", "kind": "town", "name": "Brightwater", "cc": "AU", "lat": -33.0, "lon": 151.0, "size": 900000,
     "names": ["Quellbury", "BW"]},
    {"id": "g:9000404", "kind": "town", "name": "Kalimera City", "cc": "GR", "lat": 38.0, "lon": 23.7, "size": 500000,
     "names": ["Kalimera"]},
    {"id": "g:9000405", "kind": "town", "name": "Saint Quellmouth", "cc": "GB", "lat": 50.5, "lon": -4.0, "size": 30000},
    {"id": "g:9000406", "kind": "town", "name": "St. Brindle", "cc": "GB", "lat": 50.6, "lon": -3.9, "size": 30000},
    {"id": "g:9000407", "kind": "town", "name": "Larkport", "cc": "US", "region": "US.ME", "lat": 44.0, "lon": -70.0,
     "size": 60000},
    {"id": "g:9000408", "kind": "town", "name": "Larkport", "cc": "US", "region": "US.OQ", "lat": 45.5, "lon": -122.0,
     "size": 600000},
    {"id": "n:9000409", "kind": "port", "name": "Larkport", "cc": "US", "lat": 44.01, "lon": -70.02, "port": 1},
    {"id": "n:9000410", "kind": "port", "name": "Larkport", "cc": "US", "lat": 45.51, "lon": -122.02, "port": 1},
    {"id": "q:9000411", "kind": "port", "name": "Port of Sandvik", "cc": "SE", "lat": 60.6, "lon": 16.8, "port": 1,
     "code": "SEQSV"},
    {"id": "n:9000412", "kind": "port", "name": "Sandviken", "cc": "SE", "lat": 60.62, "lon": 16.78, "port": 1},
    {"id": "n:9000413", "kind": "sea", "name": "SOUTHERN TESTMERE OCEAN", "lat": -60.0, "lon": 20.0},
    {"id": "n:9000414", "kind": "sea", "name": "Kattegat", "lat": 57.0, "lon": 11.5},
]
REGIONS = [("US.ME", "US", "Mainland"), ("US.OQ", "US", "Oregonia")]


@pytest.fixture
def richer(home):
    write_list(home / "places" / "places.sqlite", extra=MORE, regions=REGIONS)
    db = open_real(home / "places")
    finder = PlaceSearch(db, DestinationReader(db))
    finder.prepare()
    yield finder
    db.close()


def test_a_place_named_so_comes_before_a_later_word_of_a_bigger_one(richer):
    # REVIEWED: "indian ocean" put British Indian Ocean Territory before the ocean, and Enter flew to Diego Garcia.
    found = richer.find("herzegovina")
    assert [(p["id"], p["group"]) for p in found] == [("g:9000401", 1), ("c:BA", 1)]
    # "the hague": the town, then the airport named after it.
    assert [p["id"] for p in richer.find("testfield")] == ["g:9000402", "a:QQHV"]
    # A small place of the name (under SMALL_WEIGHT) is still after a big one found by a whole later word
    # ("heathrow": London Heathrow Airport before the village of Heathrow).
    assert [p["id"] for p in richer.find("testhaven")][:2] == ["q:9000101", "g:9000001"]
    from engine.placesearch import tier_of
    assert (tier_of(0, 1), tier_of(1, 50_000), tier_of(1, 14_999), tier_of(3, 800_000), tier_of(1, 9 ** 9, own=False)) == (
        0, 0, 1, 1, 2)


def test_another_name_comes_after_the_own_names_and_says_which(richer):
    # REVIEWED: "Victoria" put Hong Kong first (another of its names), painted as an exact match.
    found = richer.find("quellbury")
    assert [(p["id"], p["match"], p["also"]) for p in found] == [
        ("n:9000203", "name", None), ("g:9000009", "name", None), ("g:9000403", "other", "Quellbury")]
    assert richer.find("QUELLBURY")[-1]["also"] == "QUELLBURY"              # as typed when typed in capitals
    # The first words of its own name are its name: no "also called" ("New York" of New York City).
    city = richer.find("kalimera")[0]
    assert (city["id"], city["match"], city["also"]) == ("g:9000404", "name", None)
    # 1 to 3 letters: the start of another name is noise and left out; another name typed out is a step down.
    assert all(p["id"] != "g:9000403" for p in richer.find("que"))
    assert [(p["id"], p["group"], p["match"]) for p in richer.find("bw")] == [("g:9000403", 2, "other")]


def test_st_and_saint_are_one_word(richer):
    # REVIEWED: "St John" did not find Saint John, New Brunswick.
    assert [p["id"] for p in richer.find("st quellmouth")] == ["g:9000405"]
    assert [p["id"] for p in richer.find("saint brindle")] == ["g:9000406"]
    assert [p["id"] for p in richer.find("saint quellmouth")] == ["g:9000405"]
    from engine.placesearch import _variants
    assert _variants("ST JOHN") == ["SAINT JOHN"] and _variants("MOUNT TEST") == ["MT TEST"]
    assert _variants("ST") == [] and _variants("TEST HAVEN") == []


def test_a_region_after_a_comma_narrows_and_us_is_a_country(richer):
    # REVIEWED: "Portland, ME" (ME is also Montenegro), "Portland, OR" and "Paris, Texas" found nothing.
    assert [p["id"] for p in richer.find("larkport, me")] == ["g:9000407"]
    assert [p["id"] for p in richer.find("Larkport, OQ")] == ["g:9000408"]
    assert [p["id"] for p in richer.find("larkport, oregonia")] == ["g:9000408"]
    assert {p["id"] for p in richer.find("larkport, us")} == {"g:9000407", "g:9000408", "n:9000409", "n:9000410"}
    assert richer.find("larkport, quexas") == []                          # neither a country nor a region: the name
    assert richer.find("Brindlemouth, FI") == []
    # REVIEWED: "US" listed towns starting with US, not the United States ("UK" found the United Kingdom).
    assert richer.find("US")[0]["id"] == "c:US"
    assert richer.find("us")[0]["group"] == 1


def test_a_port_says_its_region_and_one_harbour_of_two_spellings_is_one_row(richer):
    # REVIEWED: two rows read "Portland · Port · United States" alike: ports have no region of their own.
    ports = [(p["id"], p["region"]) for p in richer.find("larkport") if p["kind"] == "port"]
    assert sorted(ports) == [("n:9000409", "Mainland"), ("n:9000410", "Oregonia")]
    # REVIEWED: "antwerp" listed Port of Antwerp and Antwerpen, one harbour.
    found = richer.find("sandvik")
    assert [p["id"] for p in found if p["kind"] == "port"] == ["q:9000411"]
    from engine.placesearch import _same_name
    assert _same_name("port", "ANTWERP", "ANTWERPEN") and not _same_name("town", "ANTWERP", "ANTWERPEN")
    assert not _same_name("port", "HAMBURG", "HAMBURG HARBURG") and not _same_name("port", "LEE", "LEEDS")


def test_sea_names_are_shown_as_names(richer):
    # REVIEWED: Natural Earth's "INDIAN OCEAN" was shown in capitals, its "Bosporus" as a "Sea" at zoom 5.
    ocean = richer.find("southern testmere ocean")[0]
    assert (ocean["name"], ocean["what"]) == ("Southern Testmere Ocean", "Ocean")
    strait = richer.find("kattegat")[0]
    assert (strait["id"], strait["what"], strait["zoom"]) == ("n:9000414", "Strait", 7)


@pytest.mark.parametrize("typed", ["N1E2", "E5N2", "S6W3", "n1e2"])
def test_a_call_sign_shape_is_no_position(typed):
    # REVIEWED: four characters like a call sign were read as a position, and nothing else was searched.
    assert read_position(typed) is None


def test_a_position_without_decimals_still_reads_with_a_space():
    assert read_position("N1 E2") == (1.0, 2.0)
    assert read_position("N1.5E2.5") == (1.5, 2.5)


def test_a_position_is_near_the_city_not_its_borough(fake):
    # REVIEWED: "51°30'N 0°7'W" was "near Lambeth". Dorfheim (2,000) is nearest; Grosstadt (600,000) 10 km off.
    near = fake.near(53.50, 8.625)
    assert near["near"] == "Grosstadt, Germany" and 9 < near["near_km"] < 12
    assert fake.near(51.921, 4.305)["near"] == "Testhaven, Netherlands"      # no city near: the nearest town


async def test_the_answer_says_when_the_lists_are_older_than_airport_codes(home):
    write_list(home / "places" / "places.sqlite", new_tables=False)
    db = open_real(home / "places")
    try:
        world = type("World", (), {"items": {}, "version": 0, "owner": lambda self, i: None})()
        search = Search(world, [], {"ships": True, "planes": True}, places=PlaceSearch(db, DestinationReader(db)))
        assert (await search.answer("QHX"))["places_old"] is True
    finally:
        db.close()
    fake_db = open_fake()
    try:
        search = Search(world, [], {"ships": True, "planes": True}, places=PlaceSearch(fake_db, DestinationReader(fake_db)))
        assert (await search.answer("QHX"))["places_old"] is False
        assert (await Search(world, [], {"ships": True}).answer("QHX"))["places_old"] is False   # no lists at all
    finally:
        fake_db.close()


# ------------------------------------------------------------ the answer


async def test_the_answer_gives_places_and_positions():
    db = open_fake()
    try:
        finder = PlaceSearch(db, DestinationReader(db))
        finder.start()
        world = type("World", (), {"items": {}, "version": 0, "owner": lambda self, i: None})()
        search = Search(world, [], {"ships": True, "planes": True}, places=finder)
        answer = await search.answer("Testhaven")
        assert answer["place_lists"] == "fake" and answer["position"] is None
        assert [p["id"] for p in answer["places"]] == ["q:9000101", "g:9000001", "a:QQTH"]
        answer = await search.answer("51.92, 4.3")
        assert answer["position"] == {"lat": 51.92, "lon": 4.3, "near": "Testhaven, Netherlands", "near_km": 0.0}
        assert (answer["results"], answer["places"], answer["remote"]) == ([], [], None)
        answer = await search.answer("IMO 1111117")             # a ship's number: never a place
        assert answer["places"] == [] and answer["position"] is None
        answer = await search.answer("t")
        assert answer["short"] is True and answer["places"] == [] and answer["position"] is None
        bare = Search(world, [], {"ships": True, "planes": True})
        answer = await bare.answer("Testhaven")
        assert (answer["place_lists"], answer["places"]) == ("none", [])
        assert (await bare.answer("51°30'N 0°7'W"))["position"]["near"] is None   # a position needs no list
    finally:
        db.close()


# ------------------------------------------------------------ speed


SYLLABLES = ["ka", "lo", "mer", "sa", "ti", "vik", "ber", "an", "dor", "fel", "gru", "hal", "is", "jo", "nor",
             "pel", "qua", "ros", "sun", "tor", "ul", "ven", "wes", "zel", "port", "san", "lin", "mar", "st", "ch"]


def crowd_file(path: Path, towns: int = 150_000, seed: int = 7):
    """A made-up place file of the real size's order: towns with one or three
    names each (about 300,000 names), ports, airports and seas."""
    rng = random.Random(seed)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    create_tables(db)
    meta = {"schema": "1", "complete": "1", "built": "2026-12-04T09:00:00Z", "wikidata_missing": ""}
    meta.update({f"source:{s}": "ok 2026-12-04" for s in ("geonames", "wikidata", "naturalearth", "ourairports")})
    db.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())

    def word():
        return "".join(rng.choice(SYLLABLES) for _ in range(rng.randint(2, 4))).capitalize()

    places, names = [], []
    for n in range(towns):
        place_id = f"g:{9_600_000 + n}"
        name = word() if rng.random() < 0.8 else f"{word()} {word()}"
        size = int(1000 * (1 / max(1e-6, rng.random())) ** 0.9)
        places.append((place_id, "town", name, "FI", None, rng.uniform(-60, 70), rng.uniform(-180, 180), 0, size, "test"))
        for spelling in [name, *([word(), word()] if rng.random() < 0.6 else [])]:
            names.extend((key, place_id) for key in name_keys(spelling, False))
    for n in range(3000):
        place_id = f"q:{9_700_000 + n}"
        name = f"Port of {word()}"
        places.append((place_id, "port", name, "FI", None, rng.uniform(-60, 70), rng.uniform(-180, 180), 1, None, "test"))
        names.extend((key, place_id) for key in name_keys(name, True))
    for n in range(20_000):
        place_id = f"a:QA{n:05d}"
        name = f"{word()} {rng.choice(['Airport', 'International Airport', 'Airfield'])}"
        places.append((place_id, "airport", name, "FI", None, rng.uniform(-60, 70), rng.uniform(-180, 180), 0,
                       rng.choice([1, 1, 1, 2, 3]), "test"))
        names.extend((key, place_id) for key in name_keys(name, False))
    for n in range(300):
        place_id = f"n:{9_800_000 + n}"
        name = f"{rng.choice(['Gulf of', 'Strait of', 'Sea of'])} {word()}"
        places.append((place_id, "sea", name, None, None, rng.uniform(-60, 70), rng.uniform(-180, 180), 0, None, "test"))
        names.extend((key, place_id) for key in name_keys(name, False))
    db.executemany("INSERT INTO place VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", places)
    db.executemany("INSERT INTO name VALUES (?, ?)", names)
    db.execute("INSERT INTO country VALUES ('FI', 20.6, 59.8, 31.6, 70.1)")
    create_indexes(db)
    db.execute("ANALYZE")
    db.commit()
    db.close()
    return len(names)


def test_place_search_is_quick_on_a_list_of_the_real_size(home):
    count = crowd_file(home / "places" / "places.sqlite")
    db = open_real(home / "places")
    try:
        finder = PlaceSearch(db, DestinationReader(db))
        started = time.perf_counter()
        finder.prepare()
        made = time.perf_counter() - started
        queries = ["ka", "sa", "st", "po", "lo", "an", "ch", "ma",          # two letters: the hard case
                   "kal", "san", "por", "mer", "gulf", "kalo", "sanvik", "port of", "strait of",
                   "kalomer", "airport", "qaz", "zz", "QA00001", "FI"]
        times = {}
        for query in queries:
            finder.find(query)
            spent = []
            for _ in range(5):
                started = time.perf_counter()
                found = finder.find(query)
                spent.append((time.perf_counter() - started) * 1000)
                assert len(found) <= PLACES_AT_MOST
            times[query] = statistics.median(spent)
        two = max(v for k, v in times.items() if len(k) == 2)
        slowest = max(times.items(), key=lambda kv: kv[1])
        print(f"\nplace search with {count:,} made-up names: index made in {made * 1000:.0f} ms; "
              f"median {statistics.median(times.values()):.1f} ms, two letters at most {two:.1f} ms, "
              f"slowest {slowest[1]:.1f} ms ({slowest[0]!r})")
        assert made < 3.0
        assert slowest[1] < 50, times
    finally:
        db.close()
