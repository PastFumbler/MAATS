"""The volcanic ash warnings, engine side (docs/ARCHITECTURE.md, "From satellites", "Volcanic ash").

The Aviation Weather Center is played by a test double of the network door
that answers the small made-up GeoJSON in fixtures/fromspace. Nothing leaves
this PC.
"""

import asyncio
import calendar
import json
import time
from pathlib import Path

import pytest

from engine.cameras.base import SourceError

from engine.fromspace import MadeUpSpace
from engine.fromspace.ash import URL, Ash, levels_of, moving_of, read_sigmets, volcano_of
from engine.fromspace.net import Answer
from engine.fromspace.store import SpaceFeeds

FIXTURES = Path(__file__).parent / "fixtures" / "fromspace"


def epoch(text: str) -> int:
    return calendar.timegm(time.strptime(text, "%Y-%m-%dT%H:%M:%SZ"))


NOW = epoch("2026-12-10T12:00:00Z")
BODY = (FIXTURES / "isigmet_va.json").read_bytes()


class Clock:
    def __init__(self, now=NOW):
        self.now = float(now)

    def __call__(self):
        return self.now


class Awc:
    """The network door for the ash warnings: the fixture with an ETag (If-None-Match: 304), or what a test sets."""

    def __init__(self, body=BODY, status=200):
        self.body, self.status = body, status
        self.asked: list[tuple] = []

    async def get_text(self, url, etag=None, modified=None, most=0, accept="*/*"):
        self.asked.append((url, etag, modified))
        if self.status == 204:
            return Answer(True, b"", status=204)
        tag = f'"{len(self.body)}"'
        if etag == tag:
            return Answer(False, etag=etag, modified=modified, status=304)
        return Answer(True, self.body, tag)

    async def get_tile(self, url):
        raise AssertionError("no tile is asked for the ash")

    async def close(self):
        return None


async def fetched(net=None, clock=None) -> Ash:
    ash = Ash(net or Awc(), clock or Clock())
    ash.on = True
    await ash.run_round()
    return ash


def by_name(ash: Ash) -> dict:
    return {area["name"]: area for area in ash.answer()["areas"]}


# ----------------------------------------------------------------- B7 duplicates, not ash, nothing in force

async def test_duplicates_are_dropped_and_counted_and_only_ash_is_kept():
    ash = await fetched()
    answer = ash.answer()
    assert answer["duplicates"] == 2 and answer["trouble"] == ""
    # Sheveluch, Semeru, Ebeko and Semisopochnoi are in force; Kanlaon ran out; the thunderstorm is not ash.
    assert sorted(by_name(ash)) == ["Ebeko", "Semeru", "Semisopochnoi", "Sheveluch"]
    assert all(area["id"].startswith("a:") and len(area["id"]) == 18 for area in answer["areas"])
    assert len({area["id"] for area in answer["areas"]}) == 4
    assert ash.net.asked[0][0] == URL and "hazard=va" in URL and "format=geojson" in URL


async def test_204_and_an_empty_body_mean_no_warnings_and_no_trouble():
    for net in (Awc(status=204), Awc(body=b"")):
        ash = await fetched(net)
        answer = ash.answer()
        assert answer["areas"] == [] and answer["trouble"] == "" and answer["duplicates"] == 0
        assert answer["fetched"] == NOW


async def test_a_304_keeps_the_warnings_and_moves_nothing():
    net = Awc()
    clock = Clock()
    ash = await fetched(net, clock)
    rev = ash.rev
    clock.now += 600
    await ash.run_round()
    assert net.asked[1][1] == f'"{len(BODY)}"' and ash.rev == rev and len(ash.answer()["areas"]) == 4


def test_not_json_is_trouble():
    with pytest.raises(SourceError):
        read_sigmets(b"<html>")


# ----------------------------------------------------------------- B8 valid now

async def test_only_the_warnings_in_force_show_and_the_minute_check_takes_one_away():
    clock = Clock(epoch("2026-12-10T10:30:00Z"))
    ash = await fetched(clock=clock)
    # Semisopochnoi starts at 11:00.
    assert sorted(by_name(ash)) == ["Ebeko", "Semeru", "Sheveluch"]
    clock.now = epoch("2026-12-10T11:00:00Z")
    rev = ash.rev
    ash.tick_now()
    assert ash.rev == rev + 1 and "Semisopochnoi" in by_name(ash)
    clock.now = epoch("2026-12-10T16:00:00Z")          # the others run out at 16:00, Semisopochnoi at 17:00
    ash.tick_now()
    assert sorted(by_name(ash)) == ["Semisopochnoi"]
    rev = ash.rev
    ash.tick_now()
    assert ash.rev == rev, "nothing changed: no new rev"


async def test_the_feed_looks_at_the_clock_every_minute_without_asking_again():
    clock = Clock(epoch("2026-12-10T15:59:30Z"))
    ash = Ash(Awc(), clock)
    assert ash.tick == 60.0
    await ash.run_round()
    ash.on = True
    asked = len(ash.net.asked)
    clock.now = epoch("2026-12-10T16:00:30Z")
    ash.tick_now()
    assert by_name(ash).keys() == {"Semisopochnoi"} and len(ash.net.asked) == asked


async def test_iso_and_epoch_times_are_both_read_and_a_null_receipt_time_is_fine():
    ash = await fetched()
    semeru = by_name(ash)["Semeru"]                    # epoch seconds, receiptTime null
    sheveluch = by_name(ash)["Sheveluch"]              # ISO text
    assert semeru["from"] == epoch("2026-12-10T10:00:00Z") and semeru["until"] == epoch("2026-12-10T16:00:00Z")
    assert sheveluch["from"] == semeru["from"] and sheveluch["until"] == semeru["until"]


# ----------------------------------------------------------------- B9 name, heights, movement

async def test_the_volcano_the_heights_and_the_movement():
    ash = await fetched()
    areas = by_name(ash)
    sheveluch = areas["Sheveluch"]
    assert (sheveluch["base_ft"], sheveluch["top_ft"]) == (0, 25000)
    assert sheveluch["moving"] == "Towards the east at 20 knots"
    assert sheveluch["fir"] == "PETROPAVLOVSK-KAMCHATSKY" and sheveluch["issued_by"] == "UHPP"
    assert sheveluch["raw"].startswith("UHPP SIGMET 2") and "SFC/FL250" in sheveluch["raw"]
    assert (areas["Semeru"]["base_ft"], areas["Semeru"]["top_ft"]) == (10000, 18000)
    assert areas["Semeru"]["moving"] == "Not moving"
    # No base or top given: read from the raw text "SFC/FL150"; movement from "MOV SE 10KT".
    semisopochnoi = areas["Semisopochnoi"]
    assert (semisopochnoi["base_ft"], semisopochnoi["top_ft"]) == (0, 15000)
    assert semisopochnoi["moving"] == "Towards the south-east at 10 knots"
    assert levels_of("... FL100/FL180 STNR") == (10000, 18000) and levels_of("nothing") == (None, None)
    assert volcano_of("VA ERUPTION MT SHEVELUCH PSN N5638") == "Sheveluch"
    assert volcano_of("VA ERUPTION   MT  ST HELENS PSN N4612") == "St Helens"
    assert volcano_of("VA CLD OBS AT 1000Z") == ""
    assert moving_of("NE", 15, "") == "Towards the north-east at 15 knots"
    assert moving_of(None, None, "MOV W 05KT") == "Towards the west at 5 knots"
    assert moving_of(None, None, "") == ""


# ----------------------------------------------------------------- B10 points and the 180 degree line

async def test_a_point_warning_has_its_label_at_the_point():
    ash = await fetched()
    ebeko = by_name(ash)["Ebeko"]
    assert ebeko["geometry"] == {"type": "Point", "coordinates": [156.02, 50.68]}
    assert ebeko["label"] == [156.02, 50.68]


async def test_an_area_across_180_is_drawn_the_short_way_round_with_its_label_near_it():
    ash = await fetched()
    area = by_name(ash)["Semisopochnoi"]
    assert area["geometry"]["type"] == "Polygon"
    for ring in area["geometry"]["coordinates"]:
        lons = [point[0] for point in ring]
        assert all(abs(a - b) <= 180 for a, b in zip(lons, lons[1:])), lons
        assert max(lons) - min(lons) < 10
    lon, lat = area["label"]
    assert -180 <= lon <= 180 and 50.5 <= lat <= 52.5
    assert min(abs(lon - 180), abs(lon + 180)) < 3, "the label is not near the area"
    # A MultiPolygon too: each ring unwrapped.
    body = json.dumps({"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {
        "hazard": "VA", "rawSigmet": "X VA ERUPTION MT TEST PSN N5000 E17900 SFC/FL100", "validTimeFrom": NOW - 60,
        "validTimeTo": NOW + 600}, "geometry": {"type": "MultiPolygon", "coordinates": [
            [[[179, 50], [-179, 50], [-179, 49], [179, 49], [179, 50]]],
            [[[178, 52], [-178, 52], [-178, 51], [178, 51], [178, 52]]]]}}]}).encode()
    areas, duplicates = read_sigmets(body)
    assert duplicates == 0 and areas[0]["name"] == "Test"
    for polygon in areas[0]["geometry"]["coordinates"]:
        for ring in polygon:
            lons = [point[0] for point in ring]
            assert all(abs(a - b) <= 180 for a, b in zip(lons, lons[1:])), lons


# ----------------------------------------------------------------- the fake, off means off

async def test_the_fake_ash_shows_three_with_two_duplicates_and_empty_shows_none():
    space = MadeUpSpace(1, Clock())
    await space.switch("ash", True)
    async with asyncio.timeout(10):
        while not space.answer()["ash"].get("fetched"):
            await asyncio.sleep(0.02)
    ash = space.answer()["ash"]
    assert sorted(area["name"] for area in ash["areas"]) == ["Ebeko", "Semeru", "Sheveluch"]
    assert ash["duplicates"] == 2
    space.test("empty")
    async with asyncio.timeout(10):
        while space.answer()["ash"]["areas"]:
            await asyncio.sleep(0.02)
    assert space.answer()["ash"]["trouble"] == ""
    await space.close()


async def test_ash_off_asks_nothing():
    net = Awc()
    clock = Clock()
    space = SpaceFeeds(net, clock)
    clock.now += 7200
    for _ in range(5):
        await asyncio.sleep(0)
    assert net.asked == [] and space.ash.task is None and space.answer()["ash"] == {"on": False}
    await space.switch("ash", True)
    await asyncio.sleep(0.05)
    assert len(net.asked) == 1
    await space.switch("ash", False)
    assert space.ash.task is None
    clock.now += 7200
    await asyncio.sleep(0.05)
    assert len(net.asked) == 1


# ----------------------------------------------------------------- review fixes (SAT1)

def warning(raw, coordinates, base=None, top=None, series="1"):
    return {"type": "Feature", "properties": {"hazard": "VA", "rawSigmet": raw, "base": base, "top": top,
                                              "validTimeFrom": NOW - 60, "validTimeTo": NOW + 3600,
                                              "seriesId": series},
            "geometry": {"type": "Polygon", "coordinates": [coordinates]}}


SQUARE = [[160, 57], [164, 57], [164, 55], [160, 55], [160, 57]]
OTHER = [[150, 47], [154, 47], [154, 45], [150, 45], [150, 47]]


def test_heights_missing_from_the_fields_are_read_from_the_text_in_every_usual_form():
    assert levels_of("VA CLD OBS AT 1000Z FL100/180 STNR") == (10000, 18000)
    assert levels_of("VA CLD OBS SFC/10000FT") == (0, 10000)
    assert levels_of("VA CLD TOP FL350 MOV E") == (None, 35000)
    assert levels_of("TOP ABV FL200") == (None, 20000)
    assert levels_of("VALID 101000/101600") == (None, None)
    body = json.dumps({"features": [
        warning("A VA ERUPTION MT ONE PSN N5000 E16000 SFC/FL250", SQUARE, top=25000),
        warning("B VA ERUPTION MT TWO PSN N4600 E15000 FL100/180", OTHER),
    ]}).encode()
    areas, _ = read_sigmets(body)
    heights = {area["name"]: (area["base_ft"], area["top_ft"]) for area in areas}
    assert heights == {"One": (0, 25000), "Two": (10000, 18000)}


def test_one_text_is_shown_once_and_a_true_copy_still_goes():
    raw = "C VA ERUPTION MT THREE PSN N5000 E16000 SFC/FL100"
    body = json.dumps({"features": [warning(raw, SQUARE), warning(raw, OTHER), warning(raw, SQUARE)]}).encode()
    areas, duplicates = read_sigmets(body)
    assert len(areas) == 1 and duplicates == 2
    assert areas[0]["geometry"]["coordinates"] == [SQUARE]                  # the first one


# AWC's pair: "3" is the area seen now, "3F" the area forecast for later (the same text). Made-up places.
SEEN = [[-91.5, 14.6], [-90.5, 14.6], [-90.5, 14.2], [-91.5, 14.2], [-91.5, 14.6]]
LATER = [[-92.5, 15.0], [-91.0, 15.0], [-91.0, 14.0], [-92.5, 14.0], [-92.5, 15.0]]
PAIR_TEXT = ("MGGT SIGMET 3 VALID 101100/101700 MHTG- MHCC CENTRAL AMERICAN FIR VA FUEGO PSN N1428 W09053 "
             "VA CLD OBS AT 1100Z WI N1436 W09130 - N1436 W09030 - N1412 W09030 - N1412 W09130 SFC/FL150 "
             "MOV W 10KT FCST 1700Z VA CLD WI N1500 W09230 - N1500 W09100 - N1400 W09100 - N1400 W09230=")


def test_the_forecast_area_of_a_warning_is_not_shown_as_a_current_one():
    for order in ((warning(PAIR_TEXT, SEEN, series="3"), warning(PAIR_TEXT, LATER, series="3F")),
                  (warning(PAIR_TEXT, LATER, series="3F"), warning(PAIR_TEXT, SEEN, series="3"))):
        areas, duplicates = read_sigmets(json.dumps({"features": list(order)}).encode())
        assert len(areas) == 1 and duplicates == 1
        assert areas[0]["geometry"]["coordinates"] == [SEEN] and areas[0]["name"] == "Fuego"
    # A forecast area alone (its warning's current area not listed): left out, not counted as a copy.
    areas, duplicates = read_sigmets(json.dumps({"features": [warning(PAIR_TEXT, LATER, series="3f")]}).encode())
    assert areas == [] and duplicates == 0
    # A series that does not end in F is shown as usual, whatever its number.
    areas, _ = read_sigmets(json.dumps({"features": [warning(PAIR_TEXT, SEEN, series=3)]}).encode())
    assert len(areas) == 1


def test_the_volcano_is_named_in_the_usual_forms_of_the_text():
    assert volcano_of("MGGT SIGMET 3 VALID 101100/101700 MHTG- MHCC CENTRAL AMERICAN FIR VA FUEGO PSN N1428") == "Fuego"
    assert volcano_of("SKBO SIGMET 1 VALID 101100/101700 SKBO- SKED BOGOTA FIR VA MT VOLCAN PURACE PSN N0219") == \
        "Purace"
    assert volcano_of("WIIF SIGMET 5 VALID 101100/101700 WIII- VA ERUPTION MT SEMERU PSN S0806 E11255") == "Semeru"
    assert volcano_of("VA ERUPTION VOLCANO TEST PEAK LOC N1000 E10000") == "Test Peak"
    assert volcano_of("VA ERUPTION MT SHEVELUCH VA CLD OBS AT 1000Z") == "Sheveluch"
    assert volcano_of("VA CLD OBS AT 1000Z WI N5700 E16000") == ""
    assert volcano_of("VA CLD APRX PSN N5000 E16000") == ""
    assert volcano_of("VA ERUPTION PSN N5000 E16000") == ""


def test_the_volcano_and_heights_are_read_after_va_cld():
    text = ("WSCO31 SKBO 151500 SKED SIGMET 2 VALID 151500/152100 SKBO- SKED BOGOTA FIR VA CLD MT VOLCAN PURACE "
            "PSN N0219 W07624 VA CLD OBS AT 1430Z WI N0220 W07625 - N0215 W07620 - N0219 W07624 SFC/AL160 "
            "MOV N 10KT=")
    assert volcano_of(text) == "Purace"
    assert levels_of(text) == (0, 16000)
    assert volcano_of("VA CLD VOLCAN PURACE PSN N0219 W07624") == "Purace"
    assert volcano_of("VA CLD OBS AT 1340Z WI N0220 W07625 - N0215 W07620 PSN N0219") == ""
    assert levels_of("FL100/180") == (10000, 18000)
