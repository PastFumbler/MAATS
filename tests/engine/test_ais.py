"""The shared AIS helpers: sentinel values, MMSI numbers, flags, ship types, statuses."""

import json
import math
from pathlib import Path

import pytest

from engine.protocol import SHIP_CLASSES
from engine.sources import ais

MID_FILE = Path(ais.__file__).resolve().parent.parent / "data" / "mid.json"


# ----------------------------------------------------------------- numbers

def test_speed_drops_the_not_available_value():
    assert ais.speed_kn(0) == 0.0
    assert ais.speed_kn(12.34) == 12.3
    assert ais.speed_kn(102.2) is None           # "102.2 knots or more": junk in practice
    assert ais.speed_kn(58.0) == 58.0            # the fastest ferries
    assert ais.speed_kn(84.1) is None            # seen live from a cargo ship: a mistake
    assert ais.speed_kn(102.3) is None
    for junk in (None, -1, "12", True, math.nan, math.inf, 500):
        assert ais.speed_kn(junk) is None


def test_course_drops_the_not_available_value():
    assert ais.course_deg(0) == 0.0
    assert ais.course_deg(359.94) == 359.9
    assert ais.course_deg(360) is None
    for junk in (None, -0.1, 511, "90", False, math.nan):
        assert ais.course_deg(junk) is None


def test_heading_drops_the_not_available_value():
    assert ais.heading_deg(0) == 0.0
    assert ais.heading_deg(359) == 359.0
    assert isinstance(ais.heading_deg(90), float)
    assert ais.heading_deg(511) is None
    for junk in (None, 360, -1, "90", True):
        assert ais.heading_deg(junk) is None


def test_valid_position():
    assert ais.valid_position(60.15, 24.95)
    assert ais.valid_position(-90, -180) and ais.valid_position(90, 180)
    assert ais.valid_position(0, 24.0) and ais.valid_position(12.0, 0)
    assert not ais.valid_position(91, 181)        # the AIS "not available" pair
    assert not ais.valid_position(91, 24) and not ais.valid_position(60, 181)
    assert not ais.valid_position(0, 0)           # a receiver without a fix
    for junk in ((None, 24), (60, None), ("60", "24"), (math.nan, 24), (True, 24)):
        assert not ais.valid_position(*junk)


def test_draught():
    assert ais.draught_m(7) == 7.0 and ais.draught_m(6.5) == 6.5 and ais.draught_m(25.5) == 25.5
    assert ais.draught_m(0) is None and ais.draught_m(None) is None and ais.draught_m(30) is None


def test_length_and_beam_from_the_antenna_distances():
    assert ais.length_beam(20, 180, 15, 15) == (200.0, 30.0)
    assert ais.length_beam(0, 0, 0, 0) == (None, None)        # nothing reported
    assert ais.length_beam(100, 20, None, 5) == (120.0, None)
    assert ais.length_beam(-1, 20, 3, 3) == (None, 6.0)
    assert ais.length_beam("a", 1, 1, 1) == (None, 2.0)
    assert ais.length_beam(511, 511, 63, 63) == (None, None)   # 1,022 m: no ship is
    assert ais.length_beam(400, 58, 30, 31) == (458.0, 61.0)   # the longest ever built
    assert ais.plausible_size(120) == 120.0 and ais.plausible_size(0) is None
    assert ais.plausible_size(624) is None and ais.plausible_size(True) is None
    assert ais.plausible_size(90, ais.MAX_BEAM_M) == 90.0 and ais.plausible_size(101, ais.MAX_BEAM_M) is None


def test_rate_of_turn_in_words():
    assert ais.rate_of_turn_text(-128) is None                # not available
    assert ais.rate_of_turn_text(None) is None
    assert ais.rate_of_turn_text(0) == "Not turning"
    # 127 is what a ship without a turn indicator sends, often all day long.
    assert ais.rate_of_turn_text(127) == "Turning to starboard (no turn indicator)"
    assert ais.rate_of_turn_text(-127, speed=12.0) == "Turning to port (no turn indicator)"
    assert ais.rate_of_turn_text(127, speed=0.2) is None      # at anchor: it is not turning
    assert ais.rate_of_turn_text(-127, speed=0.0) is None
    assert ais.rate_of_turn_text(21, speed=0.0) == "20°/min to starboard"   # a measured turn stays
    # The number is 4.733 times the square root of degrees per minute.
    assert ais.rate_of_turn_text(-12) == "6°/min to port"
    assert ais.rate_of_turn_text(21) == "20°/min to starboard"


def test_eta_in_words():
    assert ais.eta_text(12, 1, 19, 30) == "1 Dec 19:30 UTC"
    assert ais.eta_text(10, 8, 13, 0) == "8 Oct 13:00 UTC"
    assert ais.eta_text(0, 0, 24, 60) is None                 # all "not available"
    assert ais.eta_text(5, 17, 24, 60) == "17 May"            # the day is known, the hour is not
    assert ais.eta_text(5, 17, 9, 60) == "17 May 09:00 UTC"
    assert ais.eta_text(13, 1, 0, 0) is None and ais.eta_text(None, 1, 0, 0) is None


def test_imo_check_digit():
    assert ais.valid_imo(1111117) and ais.valid_imo("1111117")
    assert not ais.valid_imo(1111118)
    for junk in (0, 123, 99999999, None, True, "IMO1111117"):
        assert not ais.valid_imo(junk)


# -------------------------------------------------------------------- text

def test_clean_text():
    assert ais.clean_text("  SAMPLE  FERRY ") == "SAMPLE FERRY"
    assert ais.clean_text("RENAMED TANKER@@@@@") == "RENAMED TANKER"
    assert ais.clean_text("NAME@@JUNK AFTER PADDING") == "NAME"
    assert ais.clean_text("TAB\tAND\x00NUL") == "TAB AND NUL"
    for empty in ("", "   ", "@@@@@@@", "....", "0", "???", "-", None, 12):
        assert ais.clean_text(empty) is None
    assert ais.clean_text("M/S ÅLAND 2") == "M/S ÅLAND 2"
    assert ais.clean_text("100") == "100"


def test_junk_at_the_end_is_cut():
    # (Added by the fixer.) Some feeds append question marks and a digit; the same
    # ship's row flipped between the clean text and this. Made-up names and codes.
    assert ais.clean_text("QQTST????0") == "QQTST"
    assert ais.clean_text("SAMPLE TUG??0") == "SAMPLE TUG"
    assert ais.clean_text("TESTER???") == "TESTER"
    assert ais.clean_text("ETA?12") == "ETA"
    assert ais.clean_text("WHY NOT?") == "WHY NOT?"                  # one question mark alone stays
    assert ais.clean_text("???") is None and ais.clean_text("??0") is None
    assert ais.clean_text("12??0") == "12??0"                        # nothing readable would be left


# -------------------------------------------------------------------- MMSI

def test_valid_mmsi_means_a_ship():
    assert ais.valid_mmsi(230990010) and ais.valid_mmsi("230990010")
    assert ais.valid_mmsi(201000000) and ais.valid_mmsi(775999999)
    for not_a_ship in (0, 123, 2300999, 992301234, 111230123, 970123456, 982301234,
                       823012345, 100000000, 800000000, 999999999, 1234567890,
                       None, True, "23099001", "23099001x", 230990010.0):
        assert not ais.valid_mmsi(not_a_ship), not_a_ship


def test_mmsi_kind():
    kinds = {230990010: "ship", 2300999: "coast", 23099001: "group", 111230123: "aircraft",
             992301234: "aid", 982301234: "craft", 823012345: "handheld", 970123456: "beacon",
             972000001: "beacon", 974000001: "beacon", 100000000: None, 0: None}
    for mmsi, kind in kinds.items():
        assert ais.mmsi_kind(mmsi) == kind, mmsi
    assert ais.mmsi_kind("002300999") == "coast"


def test_flag_from_the_mmsi():
    flags = {230990010: "Finland", 636990020: "Liberia", 351000001: "Panama",
             538000001: "Marshall Islands", 257000001: "Norway", 366000001: "United States",
             235000001: "United Kingdom", 244990040: "Netherlands", 477000001: "Hong Kong",
             563000001: "Singapore", 215000001: "Malta", 311000001: "Bahamas"}
    for mmsi, country in flags.items():
        assert ais.flag_of(mmsi) == country, mmsi
    assert ais.flag_code(230990010) == "FI" and ais.flag_code(636990020) == "LR"
    # The country digits sit further in for stations that are not ships.
    assert ais.flag_of(2300999) == "Finland"          # coast station 00 MID
    assert ais.flag_of(992301234) == "Finland"        # aid to navigation 99 MID
    assert ais.flag_of(111230123) == "Finland"        # rescue aircraft 111 MID
    assert ais.flag_of(982301234) == "Finland"        # ship's boat 98 MID
    assert ais.flag_of(823012345) == "Finland"        # handheld 8 MID
    for unknown in (200000000, 999999999, 970123456, 123, None, "abc"):
        assert ais.flag_of(unknown) is None and ais.flag_code(unknown) is None


def test_the_country_table_is_sound():
    table = json.loads(MID_FILE.read_text(encoding="utf-8"))
    assert len(table) > 280
    # Besides the ship numbers, plain names of the countries no ship number
    # names ("cc:AX": the destinations need every country). Flags never look them up.
    plain_names = {key: value for key, value in table.items() if key.startswith("cc:")}
    assert len(plain_names) == 21
    for key, (code, country) in plain_names.items():
        assert key == f"cc:{code}" and country == country.strip() and not country.endswith(")")
    assert len({code for code, _ in table.values()}) == 250
    for mid, (code, country) in table.items():
        if mid in plain_names:
            continue
        assert mid.isdigit() and 201 <= int(mid) <= 775
        assert len(code) == 2 and code.isupper() and code.isalpha()
        assert country and country == country.strip()
    # One country never has two spellings.
    names: dict[str, set] = {}
    for mid, (code, country) in table.items():
        if mid not in plain_names:
            names.setdefault(code, set()).add(country.split(" (")[0])
    assert all(len(spellings) == 1 for spellings in names.values()), names


# --------------------------------------------------------------- ship type

def test_ship_class_codes():
    expected = {
        70: 1, 71: 1, 79: 1,            # cargo
        80: 2, 84: 2, 89: 2,            # tanker
        60: 3, 69: 3,                   # passenger
        30: 4,                          # fishing
        31: 5, 32: 5, 33: 5, 34: 5, 50: 5, 51: 5, 52: 5, 53: 5, 54: 5, 55: 5, 58: 5, 59: 5,
        36: 6, 37: 6,                   # sailing and pleasure
        40: 7, 49: 7,                   # high-speed
        35: 0, 20: 0, 29: 0, 90: 0, 99: 0, 38: 0, 39: 0, 1: 0, 19: 0,
    }
    for type_no, cls in expected.items():
        assert ais.ship_class(type_no) == cls, type_no
    for junk in (0, None, 100, 255, -5, "70", 70.5, True):
        assert ais.ship_class(junk) == 0
    assert ais.ship_class(70.0) == 1
    assert all(type(ais.ship_class(n)) is int and 0 <= ais.ship_class(n) < len(SHIP_CLASSES)
               for n in range(-1, 260))


def test_ship_type_text():
    assert ais.ship_type_text(70) == "Cargo ship"
    assert ais.ship_type_text(71) == "Cargo ship, hazard category A"
    assert ais.ship_type_text(84) == "Tanker, hazard category D"
    assert ais.ship_type_text(89) == "Tanker"
    assert ais.ship_type_text(60) == "Passenger ship"
    assert ais.ship_type_text(30) == "Fishing vessel"
    assert ais.ship_type_text(52) == "Tug"
    assert ais.ship_type_text(36) == "Sailing vessel"
    assert ais.ship_type_text(37) == "Pleasure craft"
    assert ais.ship_type_text(45) == "High-speed craft"
    assert ais.ship_type_text(90) == "Other type of ship"
    for unknown in (0, None, 5, 19, 38, 100, "70"):
        assert ais.ship_type_text(unknown) == ""
    # Every number that has a class other than "other" also has a name.
    assert all(ais.ship_type_text(n) for n in range(100) if ais.ship_class(n))


# ------------------------------------------------------ navigational status

def test_nav_status_text():
    assert ais.nav_status_text(0) == "Under way using engine"
    assert ais.nav_status_text(1) == "At anchor"
    assert ais.nav_status_text(5) == "Moored"
    assert ais.nav_status_text(7) == "Engaged in fishing"
    assert ais.nav_status_text(8) == "Under way sailing"
    for unknown in (15, 9, 10, 13, 16, -1, None, "5", 5.5):
        assert ais.nav_status_text(unknown) == ""


@pytest.mark.parametrize("status,stopped", [(1, True), (5, True), (6, True), (0, False),
                                            (8, False), (15, False), (None, False)])
def test_is_stopped(status, stopped):
    assert ais.is_stopped(status) is stopped
