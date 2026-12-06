"""Day and night's engine side (docs/ARCHITECTURE.md, "Day and night"): the
setting `daynight`, and the city lights of GET /api/lights, made from the
place lists on this PC (a small made-up place file here), made up with
--source fake, and none without the lists."""

import json
import sqlite3

import pytest

from engine import lights
from engine.config import Settings
from engine.placedb import create_indexes, create_tables
from engine.protocol import DEFAULT_SETTINGS


async def state(client) -> dict:
    reply = await client.get("/api/state")
    assert reply.status == 200
    return await reply.json()


# ------------------------------------------------------------------- the setting

def test_day_and_night_is_off_by_default():
    assert DEFAULT_SETTINGS["daynight"] is False


async def test_the_switch_is_saved_and_kept(start, home):
    client = await start(source="none")
    assert (await state(client))["settings"]["daynight"] is False
    reply = await client.put("/api/settings", json={"daynight": True})
    assert reply.status == 200
    assert (await reply.json())["daynight"] is True
    assert (await state(client))["settings"]["daynight"] is True
    # Kept in settings.json and read back at the next start.
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["daynight"] is True
    assert Settings(home / "settings.json").values["daynight"] is True
    assert (await client.put("/api/settings", json={"daynight": False})).status == 200
    assert Settings(home / "settings.json").values["daynight"] is False


@pytest.mark.parametrize("wrong", ["true", 1, 0, None, [], {}])
async def test_only_true_or_false_is_taken(start, wrong):
    client = await start(source="none")
    reply = await client.put("/api/settings", json={"daynight": wrong})
    assert reply.status == 400
    assert "daynight must be true or false" in await reply.text()
    assert (await state(client))["settings"]["daynight"] is False


def test_a_settings_file_from_before_has_it_off(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"map_style": "dark"}), encoding="utf-8")
    assert Settings(path).values["daynight"] is False
    path.write_text(json.dumps({"daynight": "yes"}), encoding="utf-8")
    assert Settings(path).values["daynight"] is False


# ------------------------------------------------------------------- the lights

def make_places(path, towns, geonames="ok 2026-12-06"):
    """A place file in the real layout with the made-up towns (id, lat, lon, people)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    create_tables(db)
    meta = {"schema": "1", "complete": "1", "built": "2026-12-06T10:00:00Z", "source:geonames": geonames,
            "source:wikidata": "ok 2026-12-06"}
    db.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())
    for place_id, lat, lon, people in towns:
        db.execute("INSERT INTO place VALUES (?, 'town', ?, 'FI', NULL, ?, ?, 0, ?, 'geonames')",
                   (place_id, f"Testtown {place_id}", lat, lon, people))
    # A port and an airport with big numbers: never lights (only GeoNames towns are).
    db.execute("INSERT INTO place VALUES ('q:1', 'port', 'Port of Test', 'FI', NULL, 10, 10, 1, 9, 'wikidata')")
    db.execute("INSERT INTO place VALUES ('a:TEST', 'airport', 'Test Field', 'FI', NULL, 11, 11, 0, 3, 'ourairports')")
    db.execute("INSERT INTO place VALUES ('q:2', 'town', 'Coded town', 'FI', NULL, 12, 12, 0, 900000, 'wikidata')")
    create_indexes(db)
    db.commit()
    db.close()


TOWNS = [
    ("g:1", 60.17, 24.94, 650_000),          # a city
    ("g:2", 60.21, 24.80, 300_000),          # its neighbour, in the same 0.25 degree cell: one light
    ("g:3", 61.50, 23.76, 240_000),
    ("g:4", 62.60, 29.76, 19_999),           # too small
    ("g:5", 65.01, 25.47, 20_000),           # just big enough
    ("g:6", -17.8, 178.4, 90_000),           # beside the 180 degree line
    ("g:7", -14.3, -178.1, 30_000),          # and across it
    ("g:8", None, 25.0, 500_000),            # nowhere: left out
    ("g:9", 60.0, 999.0, 500_000),           # not on the earth: left out
]


async def test_the_lights_come_from_the_place_lists_thinned_and_kept(start, home):
    make_places(home / "places" / "places.sqlite", TOWNS)
    client = await start(source="none")
    reply = await client.get("/api/lights")
    assert reply.status == 200
    assert reply.headers["Cache-Control"] == "no-cache"
    body = await reply.json()
    assert body["lists"] == "full"
    # The two in one cell are one light, at the bigger, with all their people; the brightest first.
    assert body["lights"] == [[24.94, 60.17, 950_000], [23.76, 61.5, 240_000], [178.4, -17.8, 90_000],
                              [-178.1, -14.3, 30_000], [25.47, 65.01, 20_000]]
    # Kept in memory: a second answer is the same, without reading the file again.
    client.engine.places.close()
    assert (await (await client.get("/api/lights")).json()) == body


async def test_no_place_lists_no_lights(start):
    client = await start(source="none")
    body = await (await client.get("/api/lights")).json()
    assert body == {"lists": "none", "lights": []}


async def test_a_place_file_without_geonames_towns_has_no_lights(start, home):
    # tools/get_places.py can finish a place file without GeoNames: only the code list's
    # towns, ports and airports, which are never lights. Then it is the same as no lists.
    make_places(home / "places" / "places.sqlite", [], geonames="missing: the download failed")
    client = await start(source="none")
    assert client.engine.places.lists == "full"
    body = await (await client.get("/api/lights")).json()
    assert body == {"lists": "none", "lights": []}


async def test_the_made_up_lights_of_source_fake(start):
    client = await start(source="fake")
    body = await (await client.get("/api/lights")).json()
    assert body["lists"] == "fake"
    made = body["lights"]
    assert 200 <= len(made) <= 400
    assert made == lights.fake_lights()                     # the same every time
    peoples = [people for _, _, people in made]
    assert peoples == sorted(peoples, reverse=True)
    assert all(-180 <= lon <= 180 and -60 <= lat <= 70 and people >= lights.LIGHTS_FROM for lon, lat, people in made)
    # Some on both sides of the 180 degree line, for the tests of the map across it.
    assert any(lon > 170 for lon, _, _ in made) and any(lon < -170 for lon, _, _ in made)


async def test_anything_but_the_plain_address_is_not_found(start):
    client = await start(source="fake")
    assert (await client.get("/api/lights?all=1")).status == 404
    assert (await client.post("/api/lights")).status == 405


async def test_the_lights_need_the_page_s_cookie(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get("/api/lights")).status == 401


def test_at_most_MOST_lights_the_brightest_kept(monkeypatch):
    monkeypatch.setattr(lights, "MOST", 3)
    rows = [(float(n), float(n), 20_000 + n) for n in range(10)]
    assert lights._thin(rows) == [[9.0, 9.0, 20_009], [8.0, 8.0, 20_008], [7.0, 7.0, 20_007]]
