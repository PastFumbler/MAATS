"""The place file on this PC (engine/placedb.py): opened once, read-only; a
missing, broken, unfinished or other-schema file is as none; a waiting new
build is moved in at start; --source fake uses the made-up list in memory.
Every name and position here is made up."""

import sqlite3
import time

import pytest

from engine.placedb import (CREDITS, create_indexes, create_tables, name_keys, normalise, open_fake,
                            open_places, open_real)


def make_file(path, *, schema="1", complete="1", sources=("geonames", "wikidata"), towns=200, missing=""):
    """A small place file in the real layout, with made-up rows."""
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    create_tables(db)
    meta = {"schema": schema, "built": "2026-12-02T14:03:00Z", "wikidata_missing": missing}
    if complete is not None:
        meta["complete"] = complete
    for source in ("geonames", "wikidata", "naturalearth", "ourairports"):
        meta[f"source:{source}"] = "ok 2026-12-02" if source in sources else "missing: not downloaded"
    db.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())
    db.execute("INSERT INTO place VALUES ('q:9400001', 'port', 'Port of Quillby', 'FI', NULL, 60.40, 22.10, 1, NULL, 'wikidata')")
    db.execute("INSERT INTO place VALUES ('g:9400001', 'town', 'Quillby', 'FI', 'FI.02', 60.45, 22.25, 0, 5000, 'geonames')")
    db.execute("INSERT INTO region VALUES ('FI.02', 'FI', 'Test Region')")
    db.executemany("INSERT INTO name VALUES (?, ?)", [("PORT OF QUILLBY", "q:9400001"), ("QUILLBY", "q:9400001"),
                                                      ("QUILLBY", "g:9400001")])
    db.execute("INSERT INTO locode VALUES ('FIQLB', 'q:9400001')")
    # A crowd of made-up towns, to see that a lookup stays quick.
    db.executemany("INSERT INTO place VALUES (?, 'town', ?, 'FI', NULL, ?, ?, 0, 100, 'geonames')",
                   [(f"g:95{n:05d}", f"Testtown {n}", 59.0 + (n % 100) * 0.03, 20.0 + (n // 100) * 0.05)
                    for n in range(towns)])
    db.executemany("INSERT INTO name VALUES (?, ?)", [(f"TESTTOWN {n}", f"g:95{n:05d}") for n in range(towns)])
    create_indexes(db)
    db.commit()
    db.close()


def test_names_are_written_one_way():
    assert normalise("Saint-Test Éclair") == "SAINT TEST ECLAIR"
    assert normalise("  Großhafen  Øster ") == "GROSSHAFEN OSTER"
    assert normalise(None) == "" and normalise("???") == ""
    assert name_keys("Port of Testhaven", True) == ["PORT OF TESTHAVEN", "TESTHAVEN"]
    assert name_keys("Harjuvik Harbour", True) == ["HARJUVIK HARBOUR", "HARJUVIK"]
    assert name_keys("Testhaven Port", True) == ["TESTHAVEN PORT", "TESTHAVEN"]
    assert name_keys("Port Sandmere", True) == ["PORT SANDMERE"]          # a leading "Port" stays
    assert name_keys("Port of Testhaven", False) == ["PORT OF TESTHAVEN"]  # only a port loses it
    assert name_keys("", True) == []


def test_no_file_is_no_list(home):
    assert open_real(home / "places") is None
    assert open_places(home, "live") is None and open_places(home, "none") is None


def test_a_good_file_is_opened_read_only_and_kept_open(home):
    path = home / "places" / "places.sqlite"
    make_file(path)
    db = open_real(home / "places")
    try:
        assert db.lists == "full" and db.built == "2026-12-02T14:03:00Z"
        assert db.state() == {"lists": "full", "built": "2026-12-02T14:03:00Z", "partial": False,
                              "credits": [dict(CREDITS[0]), dict(CREDITS[1])]}
        assert [p.id for p in db.by_code("FIQLB")] == ["q:9400001"]
        assert {p.id for p in db.by_name("QUILLBY")} == {"q:9400001", "g:9400001"}
        assert db.has_name("QUILLBY") and not db.has_name("NOWHERE") and db.has_code("FIQLB")
        assert db.codes_of("q:9400001") == ["FIQLB"] and db.codes_of("g:9400001") == []
        near = db.towns_near(60.41, 22.12, 30.0)
        assert near[0][1].id == "g:9400001" and 0 < near[0][0] < 30
        assert db.region_name("FI.02") == "Test Region" and db.region_name(None) is None
        with pytest.raises(sqlite3.OperationalError):
            db._db.execute("INSERT INTO region VALUES ('X', 'X', 'X')")   # never written by the engine
    finally:
        db.close()


@pytest.mark.parametrize("missing, sources, partial", [("", ("geonames", "wikidata"), False),
                                                       ("ABC MNOPQRS", ("geonames", "wikidata"), True),
                                                       ("ports", ("geonames", "wikidata"), True),
                                                       ("", ("geonames",), True)])
def test_lists_that_did_not_all_arrive_are_said_to_be_partial(home, missing, sources, partial):
    # (Added by the fixer: a code missing only because its part did not arrive
    # was said to be "not in the place lists".)
    make_file(home / "places" / "places.sqlite", missing=missing, sources=sources)
    db = open_real(home / "places")
    try:
        assert db.partial is partial and db.state()["partial"] is partial
        from engine.destination import DestinationReader
        assert DestinationReader(db).read("FIQZZ", 60.0, 22.0, 0)["partial"] is partial
    finally:
        db.close()


def test_the_credits_follow_the_sources(home):
    make_file(home / "places" / "places.sqlite", sources=("naturalearth", "ourairports"))
    db = open_real(home / "places")
    try:
        assert [c["id"] for c in db.credits()] == ["naturalearth", "ourairports"]
    finally:
        db.close()


@pytest.mark.parametrize("problem", ["unfinished", "schema", "broken", "empty", "no tables"])
def test_a_bad_file_is_as_none(home, problem, caplog):
    path = home / "places" / "places.sqlite"
    if problem == "unfinished":
        make_file(path, complete=None)
    elif problem == "schema":
        make_file(path, schema="2")
    elif problem == "broken":
        path.parent.mkdir(parents=True)
        path.write_bytes(b"this is not a database" * 100)
    elif problem == "empty":
        path.parent.mkdir(parents=True)
        path.write_bytes(b"")
    else:
        path.parent.mkdir(parents=True)
        db = sqlite3.connect(path)
        db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
        db.executemany("INSERT INTO meta VALUES (?, ?)", [("schema", "1"), ("complete", "1")])
        db.commit()
        db.close()
    assert open_real(home / "places") is None
    assert "places:" in caplog.text


def test_a_waiting_new_build_is_moved_in_at_start(home):
    folder = home / "places"
    make_file(folder / "places.sqlite", sources=("geonames",))
    make_file(folder / "places-new.sqlite", sources=("geonames", "wikidata", "naturalearth"))
    db = open_real(folder)
    try:
        assert not (folder / "places-new.sqlite").exists()
        assert len(db.credits()) == 3
    finally:
        db.close()


def test_an_unfinished_new_build_is_left_alone(home):
    folder = home / "places"
    make_file(folder / "places.sqlite", sources=("geonames",))
    make_file(folder / "places-new.sqlite", complete=None)
    db = open_real(folder)
    try:
        assert (folder / "places-new.sqlite").exists() and len(db.credits()) == 1
    finally:
        db.close()


def test_the_fake_source_never_opens_the_real_file(home):
    make_file(home / "places" / "places.sqlite")
    db = open_places(home, "fake")
    try:
        assert db.lists == "fake" and db.built is None
        assert db.state() == {"lists": "fake", "built": None, "partial": False, "credits": [
            {"id": "fake-places", "credit": "", "credit_detail": "", "link": "", "licence": None}]}
        assert db.by_code("FIQLB") == []                       # the real file's code is not there
        assert {p.name for p in db.by_code("NLQTH")} == {"Port of Testhaven", "Testhaven"}
        rows = db._db.execute("SELECT COUNT(*) FROM place").fetchone()[0]
        # 26, the place search's 3 airports and 2 seas (its countries are boxes only), and the 6 places of
        # "News for an area" (7 December 2026: 4 towns, a port and a sea near the 180 degree line and inland),
        # and the 2 airports and 5 ports added for "Ports and airports on the map" (7 December 2026).
        assert rows == 44
        assert db.has_boxes and db.has_airport_codes and set(db.country_boxes()) == {"FI", "NL", "GR", "FJ", "TO", "CZ"}
        assert {p.cc for p in db.by_name("BRINDLEMOUTH")} == {"GB", "US"}
        assert {p.id for p in db.by_name("HARJUVIK")} == {"g:9000002", "q:9000103"}   # "Harbour" off
        # One made-up region, for "News for an area": its name is a keyword of the view.
        assert db._db.execute("SELECT code, cc, name FROM region").fetchall() == [("CZ.88", "CZ", "Brodsko Uplands")]
    finally:
        db.close()


def test_a_lookup_is_quick(home):
    make_file(home / "places" / "places.sqlite", towns=20000)
    db = open_real(home / "places")
    try:
        start = time.perf_counter()
        for n in range(200):
            db.by_code("FIQLB")
            db.by_name(f"TESTTOWN {n}")
            db.towns_near(59.5, 21.0, 30.0)
        each = (time.perf_counter() - start) / 200
        assert each < 0.005, f"{each * 1000:.1f} ms"
        print(f"\n  places: a code, a name and the towns near a point in {each * 1000:.2f} ms")
    finally:
        db.close()
