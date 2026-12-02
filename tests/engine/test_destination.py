"""Reading ship destination texts (engine/destination.py), with the made-up
list of --source fake and with no list at all. Every code, name and position
here is made up (docs/ARCHITECTURE.md, "Places and ship destinations")."""

import time

import pytest

from engine.destination import (NOT_PLACES, READING_KEYS, DestinationReader, country_name, is_country,
                                split)
from engine.placedb import open_fake


@pytest.fixture(scope="module")
def fake():
    db = open_fake()
    yield DestinationReader(db)
    db.close()


@pytest.fixture(scope="module")
def bare():
    return DestinationReader(None)


ANYWHERE = (10.0, 10.0)


def to(reader, text, at=ANYWHERE, speed=0.0):
    return reader.read(text, at[0], at[1], speed)["to"]


def clickable(reading):
    return reading["conf"] is not None and reading["lat"] is not None and reading["lon"] is not None


# ------------------------------------------------------- the examples table


@pytest.mark.parametrize("text", ["NLQTH", "NL QTH", "NL-QTH"])
def test_a_code_in_the_table(fake, text):
    reading = to(fake, text)
    assert reading == {
        "text": text, "conf": "sure", "label": "NLQTH - Testhaven, Netherlands", "code": "NLQTH",
        "name": "Testhaven", "place": "Port of Testhaven", "region": None, "country": "Netherlands",
        "cc": "NL", "kind": "port", "id": "q:9000101", "lat": 51.95, "lon": 4.05}
    assert clickable(reading)


def test_from_and_to_with_spaced_codes(fake):
    answer = fake.read("FI QHV > FI QKO", 60.15, 24.95, 0.0)
    assert answer["raw"] == "FI QHV > FI QKO" and answer["lists"] == "fake"
    assert answer["to"]["label"] == "FIQKO - Koskela, Finland" and answer["to"]["conf"] == "sure"
    assert answer["to"]["text"] == "FI QKO" and answer["to"]["place"] == "Port of Koskela"
    assert answer["from"]["label"] == "FIQHV - Harjuvik, Finland" and answer["from"]["conf"] == "sure"
    assert answer["from"]["text"] == "FI QHV"
    assert 113 < answer["km"] < 117 and answer["hours"] is None          # moored: no time


def test_a_dash_between_two_codes_cuts(fake):
    answer = fake.read("EEQOT-FIQHV", *ANYWHERE, 0)
    assert answer["to"]["label"] == "FIQHV - Harjuvik, Finland"
    # Its name is no town: the nearest town names it.
    assert answer["from"]["label"] == "EEQOT - Lahtla, Estonia"
    assert answer["from"]["place"] == "Old Test Harbour"


def test_a_port_with_no_town_beside_it_names_itself(fake):
    reading = to(fake, "SG QSM", (1.20, 103.90))
    assert reading["label"] == "SGQSM - Port Sandmere, Singapore"
    assert reading["name"] == "Port Sandmere" and reading["place"] is None and reading["conf"] == "sure"


def test_a_five_letter_name_that_is_no_code(fake, bare):
    answer = fake.read("ESTRO", 45.80, -6.20, 12.0)
    reading = answer["to"]
    assert (reading["label"], reading["conf"], reading["kind"]) == ("Estro, Spain", "probably", "town")
    assert reading["code"] is None and 1070 < answer["km"] < 1080
    assert answer["hours"] == round(answer["km"] / (12.0 * 1.852), 1)
    # Without the lists it looks like a code of Spain: the country only, probably, no point.
    reading = to(bare, "ESTRO")
    assert (reading["label"], reading["conf"], reading["kind"], reading["id"]) == \
        ("ESTRO - Spain", "probably", "country", "c:ES")
    assert not clickable(reading)


@pytest.mark.parametrize("text", ["DOVER", "GENOA", "LAGOS", "TOKYO", "BASRA", "VARNA"])
def test_names_that_look_like_codes_are_never_a_country(bare, fake, text):
    assert to(bare, text)["conf"] is None
    assert to(fake, text)["conf"] is None              # not in the made-up lists either


def test_codes_without_the_lists_give_the_country(bare):
    assert (to(bare, "FIQHV")["label"], to(bare, "FIQHV")["conf"]) == ("FIQHV - Finland", "probably")
    for text in ("FI QHV", "FI-QHV"):
        reading = to(bare, text)
        assert (reading["label"], reading["conf"], reading["code"]) == ("FIQHV - Finland", "sure", "FIQHV")
        assert not clickable(reading)
    assert bare.read("FIQHV", 1, 1, 10)["lists"] == "none"


def test_codes_not_in_the_table(fake):
    assert (to(fake, "DEQZZ")["label"], to(fake, "DEQZZ")["conf"]) == ("DEQZZ - Germany", "probably")
    # With a table to look in, a spaced code it does not hold is only "probably" a code (the fixer).
    assert (to(fake, "DE QZZ")["label"], to(fake, "DE QZZ")["conf"]) == ("DEQZZ - Germany", "probably")
    assert not clickable(to(fake, "DE QZZ"))
    assert to(fake, "QQABC")["conf"] is None           # QQ is no country, and no place has that name


@pytest.mark.parametrize("text", ["TO SEA", "to sea", "NO ETA", "NO-ETA", "IN TOW", "AT ANC", "AT OPL", "BY SEA",
                                  "TO ORD", "NO DES", "MY ETA", "US TBA", "SG OPL", "SG ANC", "TO QZZ"])
def test_crew_phrases_shaped_like_spaced_codes_are_no_code(fake, bare, text):
    # A review found "TO SEA" shown as "TOSEA - Tonga", sure, with and without the lists.
    assert to(fake, text, (52.0, 3.0))["conf"] is None
    assert to(bare, text, (52.0, 3.0))["conf"] is None


def test_a_spaced_code_in_the_table_still_reads_whatever_its_letters(fake):
    # The word filters are only for codes the table does not hold.
    assert to(fake, "SG QSM")["conf"] == "sure"


@pytest.mark.parametrize("text", ["LIBYA", "NIGER", "NAURU", "SAMOA", "CHINA", "CHILE", "BENIN", "CONGO", "ARUBA",
                                  "PALAU", "MALTA"])
def test_a_countrys_name_is_never_a_code_of_another_country(fake, bare, text):
    # "LIBYA - Liechtenstein" was shown, even with the full lists.
    assert to(bare, text)["conf"] is None
    assert to(fake, text, (52.0, 3.0))["conf"] is None


@pytest.mark.parametrize("text", ["PERTH", "GALLE", "GABES", "PEMBA", "BONNY", "BRASS", "SALIF", "GEOJE", "NAMPO",
                                  "MASAN", "ARHUS", "BLYTH", "AMUAY"])
def test_more_five_letter_names_are_never_a_country(bare, text):
    assert to(bare, text)["conf"] is None


def test_plain_names(fake):
    reading = to(fake, "TESTHAVEN", (52.0, 3.0))
    assert (reading["label"], reading["conf"], reading["kind"]) == \
        ("Testhaven, Netherlands (NLQTH)", "probably", "port")
    reading = to(fake, "KALIMERA", (38.0, 24.0))
    assert (reading["label"], reading["conf"], reading["kind"]) == ("Kalimera, Greece (GRQKM)", "probably", "town")
    reading = to(fake, "BRINDLEMOUTH", (52.0, 2.0))
    assert (reading["label"], reading["conf"], reading["cc"]) == ("Brindlemouth, United Kingdom", "probably", "GB")
    assert reading["code"] is None


def test_a_name_too_close_to_call_is_unread(fake):
    # The American Brindlemouth is less than twice as far as the British one.
    assert to(fake, "BRINDLEMOUTH", (45.0, -35.0))["conf"] is None


@pytest.mark.parametrize("text", ["BRINDLEMOUTH, US", "BRINDLEMOUTH US", "BRINDLEMOUTH UNITED STATES",
                                  "BRINDLEMOUTH, USA"])
def test_a_named_country_makes_a_name_sure(fake, text):
    reading = to(fake, text, (45.0, -35.0))
    assert (reading["label"], reading["conf"]) == ("Brindlemouth, United States", "sure")
    assert reading["text"] == text


def test_a_country_that_has_no_such_place_leaves_it_unread(fake):
    assert to(fake, "BRINDLEMOUTH, FI", (52.0, 2.0))["conf"] is None


def test_via_is_a_stop_on_the_way(fake):
    answer = fake.read("HARJUVIK VIA KOSKELA", *ANYWHERE, 0)
    assert answer["to"]["label"] == "Harjuvik, Finland (FIQHV)" and answer["to"]["conf"] == "probably"
    assert answer["to"]["text"] == "HARJUVIK" and answer["from"] is None


def test_a_dash_without_spaces_between_names_does_not_cut(fake):
    answer = fake.read("ST-KALIMERA", *ANYWHERE, 0)
    assert answer["to"]["conf"] is None and answer["to"]["text"] == "ST-KALIMERA" and answer["from"] is None


def test_a_shorthand(fake, bare):
    for reader in (fake, bare):
        reading = to(reader, "R'DAM")
        assert (reading["label"], reading["conf"], reading["kind"]) == ("NLRTM - Netherlands", "sure", "country")
        assert not clickable(reading)


@pytest.mark.parametrize("text", ["FOR ORDERS", "TBA", "SEA TRIALS", "FISHING GROUNDS", "HARBOUR TOWAGE",
                                  "for orders", "NIL", "123", "???"])
def test_words_that_are_no_place(fake, text):
    reading = to(fake, text, (52.0, 3.0))
    assert reading["conf"] is None and reading["text"] == text
    assert all(reading[key] is None for key in READING_KEYS if key != "text")


def test_junk_from_a_template(fake):
    answer = fake.read("XX XXX>?? ???", *ANYWHERE, 0)
    assert answer["to"]["conf"] is None and answer["to"]["text"] == "XX XXX" and answer["from"] is None
    assert answer["km"] is None and answer["hours"] is None


@pytest.mark.parametrize("text", ["N/A", "n/a", "T/B/A", "A > B"])
def test_one_letter_pieces_are_no_places(fake, text):
    # Seen live: "N/A" was cut at "/" and shown as going to "A", from "N".
    answer = fake.read(text, *ANYWHERE, 0)
    assert answer["to"]["conf"] is None and answer["to"]["text"] == text and answer["from"] is None


def test_a_one_letter_piece_beside_a_place_is_dropped(fake):
    answer = fake.read("X > NLQTH", *ANYWHERE, 0)
    assert answer["to"]["code"] == "NLQTH" and answer["from"] is None


# ------------------------------------------------------------ more cases


def test_splitting():
    def parts(text):
        destination, origin = split(text)
        return (destination.text if destination else None, origin.text if origin else None)
    assert parts("FI QHV > FI QKO") == ("FI QKO", "FI QHV")
    assert parts("FIQHV>>FIQKO") == ("FIQKO", "FIQHV")
    assert parts("FIQHV->FIQKO") == ("FIQKO", "FIQHV")
    assert parts("FIQHV=>FIQKO") == ("FIQKO", "FIQHV")
    assert parts("FIQHV/FIQKO") == ("FIQKO", "FIQHV")
    assert parts("HARJUVIK TO KOSKELA") == ("KOSKELA", "HARJUVIK")
    assert parts("FROM HARJUVIK TO KOSKELA") == ("KOSKELA", "FROM HARJUVIK")
    assert parts("FI QHV - FI QKO") == ("FI QKO", "FI QHV")
    assert parts("AA > BB > CC") == ("CC", "AA")
    assert parts("A > B > C") == (None, None)                     # one letter is no place
    assert parts("HARJUVIK VIA KOSKELA > TESTHAVEN") == ("TESTHAVEN", "HARJUVIK")
    assert parts("TOKYO") == ("TOKYO", None)                       # "TO" inside a word does not cut
    assert parts("ST-KALIMERA") == ("ST-KALIMERA", None)
    assert parts("FI-QHV") == ("FI-QHV", None)                     # one code, not two parts
    assert parts("EEQOT-FIQHV-NLQTH") == ("NLQTH", "EEQOT")
    assert parts(">>>") == (None, None)
    assert parts("NLQTH>") == ("NLQTH", None)


def test_from_reads_the_first_part(fake):
    answer = fake.read("FROM HARJUVIK TO KOSKELA", 60.15, 24.95, 0)
    assert answer["from"]["label"] == "Harjuvik, Finland (FIQHV)" and answer["from"]["text"] == "FROM HARJUVIK"
    answer = fake.read("QQABC > NLQTH", 52.0, 3.0, 0)
    assert answer["from"] == {**{key: None for key in READING_KEYS}, "text": "QQABC"}
    assert answer["to"]["code"] == "NLQTH"


def test_the_time_to_go_needs_a_moving_ship(fake):
    still = fake.read("NLQTH", 52.95, 4.05, 0.5)
    moving = fake.read("NLQTH", 52.95, 4.05, 10.0)
    assert still["km"] == moving["km"] and 105 < moving["km"] < 115
    assert still["hours"] is None and moving["hours"] == round(moving["km"] / 18.52, 1)
    assert fake.read("NLQTH", 52.95, 4.05, None)["hours"] is None
    assert fake.read("DE QZZ", 52.95, 4.05, 10.0)["km"] is None     # a country has no point


def test_a_far_town_of_that_name_is_unread(fake):
    # Estro is a town (no port of that name), 2,600 km from here.
    assert to(fake, "ESTRO", (6.0, 3.0))["conf"] is None
    # A port of that name may be far: ships sail far.
    reading = to(fake, "TESTHAVEN", (-30.0, 30.0))
    assert reading["conf"] == "probably" and reading["code"] == "NLQTH"


def test_a_text_cut_short_is_read_by_its_first_words(fake):
    reading = to(fake, "TESTHAVEN NORTH BA", (52.0, 3.5))
    assert reading["label"] == "Testhaven, Netherlands (NLQTH)" and reading["conf"] == "probably"
    assert reading["text"] == "TESTHAVEN NORTH BA"
    # ... but only near that port, and never for a small town.
    assert to(fake, "TESTHAVEN NORTH BA", (20.0, 60.0))["conf"] is None
    assert to(fake, "KALIMERA EAST", (38.0, 24.0))["conf"] is None


def test_a_country_alone_reads_only_that_countrys_places(fake):
    assert to(fake, "SINGAPORE", (1.2, 103.9))["conf"] is None   # no place of that name in the made-up list
    assert to(fake, "NETHERLANDS", (52.0, 3.0))["conf"] is None


def test_a_country_alone_is_never_sure_and_a_city_state_is_named_once():
    # A tiny made-up list with a place named as its country (a review: "PANAMA" read
    # "sure" as the capital, "SINGAPORE" as "Singapore, Singapore").
    import sqlite3
    from engine.placedb import PlaceDB, create_indexes, create_tables, name_keys
    connection = sqlite3.connect(":memory:")
    create_tables(connection)
    connection.executemany("INSERT INTO meta VALUES (?, ?)", [("schema", "1"), ("complete", "1")])
    rows = [("g:9500001", "town", "Singapore", "SG", 1.29, 103.85, 0), ("q:9500002", "port", "Singapore", "SG",
                                                                       1.26, 103.83, 1)]
    for pid, kind, name, cc, lat, lon, port in rows:
        connection.execute("INSERT INTO place VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, 'test')",
                           (pid, kind, name, cc, lat, lon, port))
        connection.executemany("INSERT INTO name VALUES (?, ?)", [(k, pid) for k in name_keys(name, bool(port))])
    connection.execute("INSERT INTO locode VALUES ('SGQSX', 'q:9500002')")
    create_indexes(connection)
    reader = DestinationReader(PlaceDB(connection, "fake"))
    reading = to(reader, "SINGAPORE", (1.2, 103.9))
    assert (reading["conf"], reading["label"]) == ("probably", "Singapore (SGQSX)")
    assert to(reader, "SGQSX")["label"] == "SGQSX - Singapore"
    # Its name is the country's, so even with the country after it, it stays "probably".
    assert to(reader, "SINGAPORE, SG", (1.2, 103.9))["conf"] == "probably"
    connection.close()


def test_a_much_nearer_town_of_the_name_keeps_a_far_port_from_being_chosen(fake):
    # Quellbury is a port in Australia and a town in England (made up).
    assert to(fake, "QUELLBURY", (52.0, 3.0))["conf"] is None
    reading = to(fake, "QUELLBURY", (-30.0, 155.0))
    assert (reading["conf"], reading["label"], reading["kind"]) == ("probably", "Quellbury, Australia", "port")


def test_a_port_point_put_in_the_country_next_door_takes_its_towns_country(fake):
    # The made-up port Marvalla was tagged GI; the town Marvalla beside it is in Spain.
    reading = to(fake, "MARVALLA", (36.0, -5.5))
    assert (reading["conf"], reading["label"], reading["cc"], reading["kind"]) == \
        ("probably", "Marvalla, Spain", "ES", "port")


def test_a_port_named_after_its_own_town_beats_a_big_neighbour(fake):
    reading = to(fake, "DEQKM")
    assert (reading["label"], reading["place"]) == ("DEQKM - Kleinmünde, Germany", "Port of Kleinmünde")
    # An item whose name holds no town: the big city within 30 km still names it.
    assert to(fake, "DEQTF")["label"] == "DEQTF - Grosstadt, Germany"


def test_a_code_followed_by_its_own_name(fake):
    for text in ("DEQKM KLEINMUNDE", "FIQHV HARJUVIK", "NL QTH TESTHAVEN"):
        reading = to(fake, text, (52.0, 3.0))
        assert reading["conf"] == "sure" and reading["code"] == text.replace(" ", "")[:5], text
    # Another name after the code: not read as the code.
    assert to(fake, "FIQHV KOSKELA", (60.0, 25.0))["code"] != "FIQHV"


# Off Harjuvik, between it and Old Test Harbour (made up).
BETWEEN = (59.8, 24.85)


def test_a_two_way_text_goes_to_the_end_the_ship_is_heading_for(fake):
    south = fake.read("EEQOT<>FIQHV", *BETWEEN, 12.0, 185.0)
    assert south["two_way"] == "course"
    assert (south["to"]["code"], south["to"]["conf"]) == ("EEQOT", "probably")
    assert (south["from"]["code"], south["from"]["conf"]) == ("FIQHV", "probably")
    assert south["km"] is not None and south["hours"] is not None
    north = fake.read("EEQOT<>FIQHV", *BETWEEN, 12.0, 10.0)
    assert (north["two_way"], north["to"]["code"], north["from"]["code"]) == ("course", "FIQHV", "EEQOT")
    for text in ("EEQOT <> FIQHV", "EEQOT<=>FIQHV", "EEQOT <-> FIQHV", "EEQOT<-->FIQHV"):
        assert fake.read(text, *BETWEEN, 12.0, 10.0)["to"]["code"] == "FIQHV", text


@pytest.mark.parametrize("speed, course", [(0.0, 185.0), (1.0, 185.0), (12.0, None), (12.0, 360.0), (12.0, 95.0)])
def test_a_two_way_text_that_cannot_be_told_is_between_the_two(fake, speed, course):
    answer = fake.read("EEQOT<>FIQHV", *BETWEEN, speed, course)
    assert answer["two_way"] == "unsure"
    assert {answer["to"]["code"], answer["from"]["code"]} == {"EEQOT", "FIQHV"}
    assert answer["to"]["conf"] == answer["from"]["conf"] == "probably"     # never "sure"
    assert answer["km"] is None and answer["hours"] is None


def test_a_one_way_text_is_not_two_way(fake):
    answer = fake.read("EEQOT>FIQHV", *BETWEEN, 12.0, 185.0)
    assert answer["two_way"] is None and answer["to"]["code"] == "FIQHV" and answer["to"]["conf"] == "sure"


def test_partial_lists_are_said(fake, bare):
    assert fake.read("NLQTH", 52.0, 3.0, 0)["partial"] is False
    assert bare.read("NLQTH", 52.0, 3.0, 0)["partial"] is False


def test_accents_and_case_are_ignored(fake):
    assert to(fake, "testhaven", (52.0, 3.0))["label"] == "Testhaven, Netherlands (NLQTH)"
    assert to(fake, "Téßthaven", (52.0, 3.0))["conf"] is None           # no spelling is corrected
    assert to(fake, "TESTHÁVEN", (52.0, 3.0))["label"] == "Testhaven, Netherlands (NLQTH)"


def test_nothing_is_guessed_from_spelling(fake):
    for text in ("TESTHAVN", "TESTHAVEN2", "KOSKEL", "NLQTX"):
        reading = to(fake, text, (52.0, 3.0))
        assert reading["conf"] in (None, "probably") and reading["label"] != "Testhaven, Netherlands (NLQTH)"


def test_an_answer_always_has_every_key(fake, bare):
    for reader in (fake, bare):
        for text in ("NLQTH", "TBA", "", "XX XXX>?? ???", "FI QHV > FI QKO"):
            answer = reader.read(text, 52.0, 3.0, 5.0)
            assert set(answer) == {"raw", "to", "from", "km", "hours", "lists", "partial", "two_way"}
            assert list(answer["to"]) == list(READING_KEYS)
            assert answer["from"] is None or list(answer["from"]) == list(READING_KEYS)
    assert fake.read("", 52.0, 3.0, 5.0)["to"]["text"] == ""


def test_no_position_reads_codes_but_not_names(fake):
    answer = fake.read("NLQTH", None, None, None)
    assert answer["to"]["conf"] == "sure" and answer["km"] is None
    assert fake.read("TESTHAVEN", None, None, None)["to"]["conf"] is None


def test_country_names():
    assert country_name("FI") == "Finland" and country_name("US") == "United States"
    assert country_name("PT") == "Portugal" and country_name("TF") == "French Southern Territories"
    assert country_name("AX") == "Åland Islands" and country_name("CC") == "Cocos (Keeling) Islands"
    assert is_country("AC") and not is_country("QQ") and not is_country("XX")
    assert country_name("QQ") is None and country_name(None) is None


def test_the_list_of_no_places_is_written_normalised():
    from engine.placedb import normalise
    assert all(normalise(word) == word for word in NOT_PLACES)


def test_reading_is_quick(fake):
    texts = ["NLQTH", "FI QHV > FI QKO", "TESTHAVEN", "BRINDLEMOUTH", "ESTRO", "XX XXX>?? ???"] * 50
    start = time.perf_counter()
    for text in texts:
        fake.read(text, 52.0, 3.0, 10.0)
    assert (time.perf_counter() - start) / len(texts) < 0.005
