"""The country outlines' engine side (docs/ARCHITECTURE.md, "Countries"): the
setting `countries`, and GET /api/countries, made from the Natural Earth file
the place lists keep on this PC (a tiny made-up one here, in Natural Earth's
own form), made up with --source fake, and none without the lists, each time
saying why. Every shape here is made up."""

import json
import sqlite3
from types import SimpleNamespace

import pytest

from engine import countries
from engine.config import Settings
from engine.placedb import create_indexes, create_tables
from engine.protocol import DEFAULT_SETTINGS


async def state(client) -> dict:
    reply = await client.get("/api/state")
    assert reply.status == 200
    return await reply.json()


# ------------------------------------------------------------------- the setting

def test_countries_is_off_by_default():
    assert DEFAULT_SETTINGS["countries"] is False


async def test_the_switch_is_saved_and_kept(start, home):
    client = await start(source="none")
    assert (await state(client))["settings"]["countries"] is False
    reply = await client.put("/api/settings", json={"countries": True})
    assert reply.status == 200
    assert (await reply.json())["countries"] is True
    assert (await state(client))["settings"]["countries"] is True
    # Kept in settings.json and read back at the next start.
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["countries"] is True
    assert Settings(home / "settings.json").values["countries"] is True
    assert (await client.put("/api/settings", json={"countries": False})).status == 200
    assert Settings(home / "settings.json").values["countries"] is False


@pytest.mark.parametrize("wrong", ["true", 1, 0, None, [], {}])
async def test_the_switch_is_true_or_false_only(start, wrong):
    client = await start(source="none")
    reply = await client.put("/api/settings", json={"countries": wrong})
    assert reply.status == 400
    assert "countries must be true or false" in await reply.text()
    assert (await state(client))["settings"]["countries"] is False


def test_settings_from_before_or_hand_edited_are_off(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"map_style": "dark"}), encoding="utf-8")
    assert Settings(path).values["countries"] is False
    path.write_text(json.dumps({"countries": "yes", "units": "nautical"}), encoding="utf-8")
    values = Settings(path).values
    assert values["countries"] is False and values["units"] == "nautical"


# ------------------------------------------------------------------- the shapes

def box(west, south, east, north):
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


def feature(props, *polygons):
    geometry = ({"type": "Polygon", "coordinates": polygons[0]} if len(polygons) == 1
                else {"type": "MultiPolygon", "coordinates": list(polygons)})
    return {"type": "Feature", "properties": props, "geometry": geometry}


def ne(a2, eh, a3, name, label=(None, None), wikidata=None):
    """Natural Earth's own properties (only those read, and one more that is not)."""
    return {"ISO_A2": a2, "ISO_A2_EH": eh, "ADM0_A3": a3, "NAME_EN": name, "LABEL_X": label[0],
            "LABEL_Y": label[1], "WIKIDATAID": wikidata, "POP_EST": 123}


MADE_UP = {"type": "FeatureCollection", "features": [
    # A two-letter code in both: its name is the app's own for the code (mid.json), not Natural Earth's.
    feature(ne("US", "US", "USA", "United States of America", (-97.0, 39.5), "Q30000"),
            [box(-124.7, 25.0, -67.0, 49.0)], [box(172.4, 52.3, 179.9, 53.0)]),
    # -99 in ISO_A2, the code in ISO_A2_EH.
    feature(ne("-99", "FR", "FRA", "France", (2.5, 46.7), "Q14200"), [box(-4.8, 42.3, 8.2, 50.7)]),
    feature(ne("-99", "NO", "NOR", "Norway", (9.0, 61.0)), [box(4.6, 58.0, 12.0, 64.0)]),
    # Kosovo: no name for XK in mid.json, Natural Earth's is taken.
    feature(ne("-99", "XK", "KOS", "Kosovo", (20.9, 42.6)), [box(20.0, 41.9, 21.8, 43.2)]),
    # A code that is no two letters in ISO_A2 ("CN-TW").
    feature(ne("CN-TW", "TW", "TWN", "Taiwan", (121.0, 23.7)), [box(120.0, 21.9, 122.0, 25.3)]),
    # No two-letter code anywhere: its key is its ADM0_A3.
    feature(ne("-99", "-99", "SOL", "Somaliland", (46.0, 9.5), "not an id"), [box(43.0, 8.0, 48.9, 11.5)]),
    # Cut at the 180 degree line: kept as two parts, the cut's edge in both.
    feature(ne("FJ", "FJ", "FJI", "Fiji", (178.0, -17.8)),
            [box(177.0, -19.0, 180.0, -16.0)], [box(-180.0, -18.0, -178.5, -16.0)]),
    # One country in two features: the parts together, the first one's name and label.
    feature(ne("AU", "AU", "AUS", "Australia", (134.0, -25.0)), [box(113.0, -39.0, 153.6, -11.0)]),
    feature(ne("-99", "AU", "IOA", "Indian Ocean Ter.", (105.6, -10.5)), [box(105.5, -10.6, 105.8, -10.4)]),
    # A hole; no label point (the middle of its first ring's box instead).
    feature(ne("ZA", "ZA", "ZAF", "South Africa"),
            [box(16.5, -34.8, 32.9, -22.1), box(27.0, -30.7, 29.5, -28.6)]),
    # Points to 6 decimals, two of them the same once rounded.
    feature(ne("LS", "LS", "LSO", "Lesotho", (28.2, -29.6)),
            [[[27.0, -30.7], [29.5000004, -30.7], [29.5, -30.7000001], [29.5, -28.6], [27.0, -28.6], [27.0, -30.7]]]),
    # Nothing usable: no code at all, no shape, a broken ring, a point, rubbish.
    feature({"NAME_EN": "No code"}, [box(0, 0, 1, 1)]),
    {"type": "Feature", "properties": ne("QQ", "QQ", "QQQ", "No shape"), "geometry": None},
    feature(ne("QR", "QR", "QQR", "Broken ring"), [[[0, 0], [1, 1]]]),
    feature(ne("QS", "QS", "QQS", "Off the earth"), [box(170, 0, 190, 1)]),
    {"type": "Feature", "properties": ne("QT", "QT", "QQT", "A point"), "geometry": {"type": "Point", "coordinates": [1, 1]}},
    "rubbish",
]}


def make_places(home, naturalearth="ok 2026-12-08"):
    """A place file in the real layout (no rows needed: only its being there and complete counts)."""
    path = home / "places" / "places.sqlite"
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    create_tables(db)
    meta = {"schema": "1", "complete": "1", "built": "2026-12-08T10:00:00Z", "source:geonames": "ok 2026-12-08",
            "source:wikidata": "ok 2026-12-08", "source:naturalearth": naturalearth}
    db.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())
    create_indexes(db)
    db.commit()
    db.close()


def write_shapes(home, content):
    path = home / "places" / countries.SHAPES_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
    return path


def test_the_key_rule():
    assert countries.key_of({"ISO_A2": "FI", "ISO_A2_EH": "FI", "ADM0_A3": "FIN"}) == ("FI", "FI")
    assert countries.key_of({"ISO_A2": "-99", "ISO_A2_EH": "FR", "ADM0_A3": "FRA"}) == ("FR", "FR")
    assert countries.key_of({"ISO_A2": "CN-TW", "ISO_A2_EH": "TW"}) == ("TW", "TW")
    assert countries.key_of({"ISO_A2": "-99", "ISO_A2_EH": "-99", "ADM0_A3": "CYN"}) == ("A3:CYN", None)
    assert countries.key_of({"iso_a2": "NO"}) == ("NO", "NO")
    assert countries.key_of({"ISO_A2": "fi", "ADM0_A3": "x"}) is None
    assert countries.key_of({}) is None


def test_trim_keys_names_labels_parts_and_merges():
    made = countries.trim(MADE_UP)
    by_key = {country["key"]: country for country in made}
    assert list(by_key) == ["US", "FR", "NO", "XK", "TW", "A3:SOL", "FJ", "AU", "ZA", "LS"]
    assert by_key["US"]["name"] == "United States"            # mid.json's name, as the rest of the app says it
    assert by_key["FR"] == {"key": "FR", "cc": "FR", "name": "France", "label": [2.5, 46.7], "wikidata": "Q14200",
                            "parts": [[[-4.8, 42.3, 8.2, 42.3, 8.2, 50.7, -4.8, 50.7, -4.8, 42.3]]]}
    assert by_key["XK"]["name"] == "Kosovo" and by_key["XK"]["cc"] == "XK"
    assert by_key["TW"]["cc"] == "TW"
    assert by_key["A3:SOL"]["cc"] is None and by_key["A3:SOL"]["name"] == "Somaliland"
    assert by_key["A3:SOL"]["wikidata"] is None               # not a Wikidata id: left out
    assert by_key["NO"]["wikidata"] is None
    # Fiji keeps its two parts, each with its edge on the line.
    assert [part[0][0::2] for part in by_key["FJ"]["parts"]] == [[177.0, 180.0, 180.0, 177.0, 177.0],
                                                                [-180.0, -178.5, -178.5, -180.0, -180.0]]
    # Australia: one country, both features' parts, the first one's name and label.
    assert len(by_key["AU"]["parts"]) == 2 and by_key["AU"]["name"] == "Australia"
    assert by_key["AU"]["label"] == [134.0, -25.0]
    # The hole stays with its outer ring; the label is the middle of the outer ring's box.
    assert len(by_key["ZA"]["parts"]) == 1 and len(by_key["ZA"]["parts"][0]) == 2
    assert by_key["ZA"]["label"] == [24.7, -28.45]
    # Rounded to 3 decimals, the point the same as the one before left out.
    assert by_key["LS"]["parts"] == [[[27.0, -30.7, 29.5, -30.7, 29.5, -28.6, 27.0, -28.6, 27.0, -30.7]]]


def test_points_beside_the_180_degree_line_are_put_on_it():
    # Natural Earth's real Fiji has seam points a hair off the line (179.999219, -179.999951); made up here the same
    # way. Rounded alone they would be 179.999 and -180.0, and the cut's edge 179.999 to 180 drawn as a border.
    seam = feature(ne("FJ", "FJ", "FJI", "Fiji", (178.0, -17.8)),
                   [[[178.0, -16.2], [180.0, -16.153], [179.999219, -16.169], [179.9993, -16.5], [178.0, -16.5],
                     [178.0, -16.2]]],
                   [[[-179.999951, -16.2], [-179.5, -16.2], [-179.5, -16.6], [-180.0, -16.6], [-179.999951, -16.2]]])
    near = feature(ne("TO", "TO", "TON", "Tonga", (-175.2, -21.2)),
                   [box(-179.998, -21.5, -175.0, -21.0)])
    by_key = {country["key"]: country for country in countries.trim({"type": "FeatureCollection",
                                                                     "features": [seam, near]})}
    east, west = (part[0] for part in by_key["FJ"]["parts"])
    # On the line exactly, the same point twice left out once rounded.
    assert east == [178.0, -16.2, 180.0, -16.153, 180.0, -16.169, 180.0, -16.5, 178.0, -16.5, 178.0, -16.2]
    assert west == [-180.0, -16.2, -179.5, -16.2, -179.5, -16.6, -180.0, -16.6, -180.0, -16.2]
    # Two thousandths of a degree from it (about 200 m) is not on it.
    assert by_key["TO"]["parts"][0][0][0::2] == [-179.998, -175.0, -175.0, -179.998, -179.998]


def test_not_a_collection_is_unreadable():
    for wrong in ([], {"type": "FeatureCollection"}, {"features": "no"}, None):
        with pytest.raises(countries.ShapesUnreadable):
            countries.trim(wrong)


async def test_the_shapes_come_from_the_place_lists_and_are_kept(start, home):
    make_places(home)
    write_shapes(home, MADE_UP)
    client = await start(source="none")
    reply = await client.get("/api/countries")
    assert reply.status == 200
    assert reply.headers["Cache-Control"] == "no-cache"
    body = await reply.json()
    assert body["lists"] == "full"
    assert body["credits"] == [countries.CREDIT]
    assert body["credits"][0]["credit_detail"] == "Country outlines: Natural Earth, public domain"
    assert [country["key"] for country in body["countries"]] == [one["key"] for one in countries.trim(MADE_UP)]
    # Kept in memory: the file gone, the answer is the same.
    (home / "places" / countries.SHAPES_FILE).unlink()
    assert await (await client.get("/api/countries")).json() == body
    # Nothing but the plain address.
    assert (await client.get("/api/countries?bbox=1,2,3,4")).status == 404


def built_in_keys():
    return [one["key"] for one in countries.trim(json.loads(countries.BUILT_IN_FILE.read_text(encoding="utf-8")))]


def test_the_apps_own_copy_is_natural_earth_whole():
    # Natural Earth v5.1.2's 242 features give 240 countries and territories (Australia's two small
    # territories join it); the odd codes are there: France, Norway and Kosovo by ISO_A2_EH, Somaliland by A3.
    collection = json.loads(countries.BUILT_IN_FILE.read_text(encoding="utf-8"))
    assert len(collection["features"]) == 242
    keys = built_in_keys()
    assert len(keys) == 240
    for key in ("FR", "NO", "XK", "TW", "PS", "EH", "A3:SOL", "A3:CYN", "RU", "FJ", "AQ"):
        assert key in keys
    # Only what countries.py reads is kept in the copy.
    allowed = {"ISO_A2_EH", "ISO_A2", "ADM0_A3", "NAME_EN", "NAME", "ADMIN", "LABEL_X", "LABEL_Y", "WIKIDATAID"}
    assert all(set(feature["properties"]) <= allowed for feature in collection["features"])
    assert countries.BUILT_IN_FILE.stat().st_size < 3_000_000


async def test_no_place_lists_the_apps_own_copy(start, home):
    write_shapes(home, MADE_UP)                 # the file alone is not used: the lists are not in use
    client = await start(source="none")
    body = await (await client.get("/api/countries")).json()
    assert body["lists"] == "full"
    assert body["credits"] == [countries.CREDIT]
    assert [country["key"] for country in body["countries"]] == built_in_keys()


async def test_place_lists_without_the_countries_file_the_apps_own_copy(start, home):
    make_places(home, naturalearth="missing: the download failed")
    client = await start(source="none")
    body = await (await client.get("/api/countries")).json()
    assert body["lists"] == "full"
    assert [country["key"] for country in body["countries"]] == built_in_keys()


@pytest.mark.parametrize("content", ["{not json", json.dumps({"type": "FeatureCollection", "features": []}),
                                     json.dumps([1, 2, 3])])
async def test_a_file_that_cannot_be_read_the_apps_own_copy(start, home, content):
    make_places(home)
    write_shapes(home, content)
    client = await start(source="none")
    body = await (await client.get("/api/countries")).json()
    assert body["lists"] == "full"
    assert [country["key"] for country in body["countries"]] == built_in_keys()


@pytest.mark.parametrize("lists, why", [(None, "none"), ("missing", "missing"), ("broken", "broken")])
def test_a_damaged_install_says_why(home, monkeypatch, tmp_path, lists, why):
    # The app's own copy gone or unreadable: no outlines, and the old reasons point to the place lists.
    monkeypatch.setattr(countries, "BUILT_IN_FILE", tmp_path / "gone.geojson")
    places = None if lists is None else SimpleNamespace(lists="full")     # countries_answer reads only .lists
    if lists == "broken":
        write_shapes(home, "{not json")
    assert countries.countries_answer(places, home, "none") == {"lists": why, "credits": [], "countries": []}


async def test_the_made_up_shapes_of_source_fake(start, home):
    # A real-looking file under the data folder is never opened with --source fake.
    write_shapes(home, "{not json")
    client = await start(source="fake")
    body = await (await client.get("/api/countries")).json()
    assert body["lists"] == "fake"
    assert body["credits"] == [countries.FAKE_CREDIT]
    made = {country["key"]: country for country in body["countries"]}
    # The cases the page is tested with: -99 codes, no code, a merge, a hole, the 180 degree line, the pole.
    for key in ("FI", "FR", "NO", "XK", "TW", "A3:SOL", "RU", "FJ", "KI", "US", "AU", "ZA", "LS", "AQ"):
        assert key in made, key
    assert len(made["AU"]["parts"]) == 2 and len(made["ZA"]["parts"][0]) == 2
    assert any(180.0 in part[0][0::2] for part in made["RU"]["parts"])
    assert any(-180.0 in part[0][0::2] for part in made["RU"]["parts"])
    for country in body["countries"]:
        for part in country["parts"]:
            for ring in part:
                assert len(ring) % 2 == 0 and len(ring) >= 8
                assert all(-180 <= lon <= 180 for lon in ring[0::2]) and all(-90 <= lat <= 90 for lat in ring[1::2])
