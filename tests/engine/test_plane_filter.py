"""The engine's half of the plane filter (docs/ARCHITECTURE.md, "Plane
filters"): the four facts at the end of a plane's ITEM (airline, type code,
country, kind) and the three small tables they come from, the type families
of GET /api/state, the airlines' names there, the setting `plane_filter` and
its checks, the world's rules for the facts, the search's `plane_facts`, the
made-up facts of --source fake, and the size of the whole-picture "upd" with
10,000 made-up planes.

No internet. Every plane here is made up.
"""

import json
import re
import time
from collections import Counter
from pathlib import Path

from conftest import ALL_SETTINGS
from engine.protocol import (ALTITUDE_BANDS, I_AIRLINE, I_COUNTRY, I_PLANE_KIND, I_TYPE_CODE, ITEM_LENGTH,
                             PLANE_FAMILIES, PLANE_FILTER_MOST, PLANE_ITEM_LENGTH, PLANE_KINDS,
                             plane_filter_problem, plane_types)
from engine.sources import adsbfi, fake, planefacts
from engine.sources.adsbfi import AdsbFi, to_item
from engine.sources.fake import FLIGHT_LINE, HIDDEN_PLANE, PlaneFleet, fake_airline_names, plane_filter_facts
from engine.world import TAKEOVER_SECONDS, World
from test_api import check_item
from test_openwaters import until

T0 = 1_800_000_000.0
DATA = Path(__file__).resolve().parents[2] / "engine" / "data"
FAMILY_IDS = ["narrow", "wide", "regional", "business", "light", "helicopter", "military", "gliders", "other",
              "none"]
# The made-up flight line ("Plane shapes"): parked planes of every shape.
FLIGHT_LINE_IDS = {f"p:{plane[0]}" for plane in FLIGHT_LINE}


def plane(oid="p:4ca123", ts=100.0, lat=1.0, facts=(None, None, None, None), alt=30000, cls=1, name="EIN12"):
    """A plane ITEM of 16 positions (before the shape); `facts` None gives the old one of 12."""
    item = [oid, 1, lat, 2.0, 400.0, 90.0, ts, 90.0, cls, name, 35.8, alt]
    return item if facts is None else item + list(facts)


# ---------------------------------------------------------------- the tables

def test_the_address_table_is_small_sorted_and_without_overlap():
    text = (DATA / "icao_addresses.txt").read_text(encoding="utf-8")
    assert len(text.encode("utf-8")) < 16_000 and "Annex 10" in text and "MIT" in text
    blocks = [line.split(maxsplit=2) for line in text.splitlines() if line and not line.startswith("#")]
    assert len(blocks) > 180
    previous_end = -1
    countries = {name for _, name in json.loads((DATA / "mid.json").read_text(encoding="utf-8")).values()}
    for start, end, country in blocks:
        first, last = int(start, 16), int(end, 16)
        assert previous_end < first <= last <= 0xFFFFFF, (start, end)
        # Each block is a whole power of two long, starting at a multiple of its length (as ICAO hands them out).
        size = last - first + 1
        assert size & (size - 1) == 0 and first % size == 0, (start, end)
        assert country in countries, f"{country} is not written as the ships' flags write it"
        previous_end = last


def test_the_country_comes_from_the_address_block_only():
    assert planefacts.country_of("4ca123") == "Ireland"
    assert planefacts.country_of("4CA123") == "Ireland"
    assert planefacts.country_of("a12345") == "United States"
    assert planefacts.country_of("400000") == "United Kingdom" and planefacts.country_of("43ffff") == "United Kingdom"
    assert planefacts.country_of("3c0000") == "Germany" and planefacts.country_of("3bffff") == "France"
    assert planefacts.country_of("780abc") == "China"          # Hong Kong's planes too: one block
    assert planefacts.country_of("e94fff") == "Bolivia" and planefacts.country_of("e95000") is None
    # Not a real ICAO address, no block, or not an address at all: not known. Nothing is looked up.
    for address in ("~4ca123", "000b01", "f00001", "", "4ca12", "4ca1234", "xyz123", None, 0x4CA123):
        assert planefacts.country_of(address) is None, address


def test_the_airline_list_is_small_clearly_licensed_and_read():
    text = (DATA / "airlines.tsv").read_text(encoding="utf-8")
    assert len(text.encode("utf-8")) < 64_000
    head = "".join(line + "\n" for line in text.splitlines() if line.startswith("#"))
    assert "Wikidata" in head and "CC0" in head and "tools/make_airlines.py" in head
    rows = [line.split("\t") for line in text.splitlines() if line and not line.startswith("#")]
    assert len(rows) > 1000 and all(len(row) == 3 and re.fullmatch(r"[A-Z]{3}", row[0]) for row in rows)
    assert len({row[0] for row in rows}) == len(rows)                  # each designator once
    assert all(row[1] in ("cargo", "-") and 0 < len(row[2]) <= 60 and "\t" not in row[2] for row in rows)
    assert planefacts.AIRLINES["BAW"] == ("British Airways", False)
    assert planefacts.AIRLINES["FDX"][1] is True and "FDX" in planefacts.CARGO_AIRLINES
    assert planefacts.airline_names()["RYR"] == "Ryanair"


def test_every_type_of_the_table_has_one_family():
    assert [family for family, _ in PLANE_FAMILIES] == FAMILY_IDS
    assert set(planefacts.TYPE_FAMILIES) == set(planefacts.TYPES)
    assert set(planefacts.TYPE_FAMILIES.values()) == set(FAMILY_IDS) - {"other", "none"}
    families = planefacts.TYPE_FAMILIES
    assert (families["A320"], families["B77W"], families["AT76"], families["E190"], families["GLF6"]) == (
        "narrow", "wide", "regional", "regional", "business")
    assert (families["C172"], families["EC35"], families["C130"], families["H60"], families["GLID"]) == (
        "light", "helicopter", "military", "military", "gliders")
    assert planefacts.TYPES["BALL"] == (0, None)                       # no wingspan: "-"
    tree = plane_types()
    assert [family["id"] for family in tree] == FAMILY_IDS
    codes = [code for family in tree for code in family["codes"]]
    assert len(codes) == len(set(codes)) == len(planefacts.TYPES) + 1   # and null, "not reported"
    by_id = {family["id"]: family for family in tree}
    assert by_id["other"]["codes"] == [] and by_id["none"]["codes"] == [None]
    assert by_id["narrow"]["label"] == "Airliners, narrow-body"
    assert len(json.dumps(tree)) < 8_000


# ---------------------------------------------------------------- the facts of a plane

def test_the_airline_is_only_read_from_an_airline_style_callsign():
    for callsign, airline in (("BAW123", "BAW"), ("EZY12AB", "EZY"), ("RCH1", "RCH"), ("GABCD", None),
                              ("N123AB", None), ("SAVAGE92", None), ("BTNIA12", None), ("DUKE88", None),
                              ("", None), ("BA123", None), ("baw123", None), (None, None)):
        assert planefacts.airline_of(callsign) == airline, callsign
    assert [planefacts.type_code_of(t) for t in ("a320", " B38M ", "C17", "ZZZZ", "", "A3200", "A-32", None)] == [
        "A320", "B38M", "C17", "ZZZZ", None, None, None, None]


def test_the_kind_comes_from_the_class_the_category_and_the_airline():
    kind = planefacts.kind_of
    assert kind(1, "A3", "BAW", "A320") == "airliner"
    assert kind(1, "A5", "FDX", "B77L") == "cargo"                    # a known cargo airline
    assert kind(1, "A5", "BAW", "B77L", cargo=frozenset(("BAW",))) == "cargo"
    assert kind(5, "A2", None, "GLF6") == "business"
    assert kind(2, "A1", None, None) == "light"
    assert kind(2, "B4", None, None) == "light"                       # an ultralight
    assert kind(3, "A7", None, "EC35") == "helicopter"
    assert kind(0, "A7", None, None) == "helicopter"
    assert kind(4, "A5", None, "C130") == "military"
    assert kind(4, "A7", None, "H60") == "military"                   # military first
    assert kind(2, "B1", None, None) == "glider"                       # a glider
    assert kind(0, "B2", None, None) == "glider"                       # a balloon or airship
    assert kind(0, "B6", None, None) == "glider"                       # an unmanned aircraft
    assert kind(0, "", None, "BALL") == "glider"
    assert kind(0, "A2", None, None) == "other"
    assert kind(0, "", None, "ZZZZ") == "other"
    assert kind(0, "", None, None) is None and kind(0, "A0", None, None) is None
    assert set(PLANE_KINDS) == {"airliner", "cargo", "business", "light", "helicopter", "military", "glider",
                                "other"}


def test_the_feed_gives_every_plane_its_four_facts():
    base = {"hex": "4ca123", "lat": 53.4, "lon": -6.3, "gs": 300.0, "track": 90.0, "alt_baro": 20000}
    item = to_item({**base, "flight": "EIN12A  ", "t": "A20N", "category": "A3"}, T0)
    assert len(item) == PLANE_ITEM_LENGTH and item[12:] == ["EIN", "A20N", "Ireland", "airliner", "jet2"]
    check_item(item)
    # A registration as callsign: no airline; the name stays the callsign.
    item = to_item({**base, "flight": "GABCD", "r": "G-ABCD", "t": "C172", "category": "A1"}, T0)
    assert item[I_AIRLINE] is None and item[9] == "GABCD" and item[12:] == [None, "C172", "Ireland", "light", "prop1"]
    # An address that is not a real ICAO one: no country; nothing else is looked up.
    item = to_item({**base, "hex": "~4ca123", "flight": "RYR1", "t": "B738", "category": "A3"}, T0)
    assert item[I_COUNTRY] is None and item[I_AIRLINE] == "RYR"
    # Hidden at the owner's request (dbFlags 8): exactly what the feed shows, as for any other plane.
    item = to_item({**base, "hex": "a12345", "dbFlags": 8, "t": "GLF6", "category": "A2"}, T0)
    assert item[12:] == [None, "GLF6", "United States", "business", "rearjet"] and item[9] is None
    # The military flag, and a plane that says nothing about itself.
    item = to_item({**base, "dbFlags": 1, "flight": "RCH123", "t": "C17"}, T0)
    assert item[I_PLANE_KIND] == "military" and item[I_AIRLINE] == "RCH"
    assert to_item({"hex": "4ca123", "lat": 1.0, "lon": 1.0}, T0)[12:] == [None, None, "Ireland", None, None]


async def test_a_plane_on_the_military_list_stays_military_kind_too():
    source = AdsbFi(World())
    raw = {"hex": "3c6444", "lat": 50.0, "lon": 8.0, "gs": 300.0, "track": 90.0, "alt_baro": 20000,
           "seen_pos": 0.0, "flight": "GAF123", "t": "A400", "category": "A5"}
    source._take([raw], 60.0, True, time.time())
    assert source.world.items["p:3c6444"][I_PLANE_KIND] == "military"
    # Later listed by an ordinary circle, which knows nothing of the list: still military.
    later = {**raw, "lat": 50.1, "dbFlags": 0, "t": "A320", "category": "A3"}
    source._take([later], 60.0, False, time.time() + 5)
    assert source.world.items["p:3c6444"][8] == 4 and source.world.items["p:3c6444"][I_PLANE_KIND] == "military"
    assert source.world.items["p:3c6444"][I_COUNTRY] == "Germany"


async def test_a_fact_that_changes_alone_is_sent_again():
    source = AdsbFi(World())
    now = time.time()
    raw = {"hex": "4ca123", "lat": 53.4, "lon": -6.3, "seen_pos": 0.0, "alt_baro": 5000, "gs": 200.0,
           "track": 90.0}
    source._take([raw], 60.0, False, now)
    source.world.drain()
    # The same position report again, now with a type code: the plane is sent again.
    source._take([{**raw, "t": "AT76"}], 60.0, False, now)
    items, _ = source.world.drain()
    assert len(items) == 1 and items[0][I_TYPE_CODE] == "AT76"


# ---------------------------------------------------------------- the world's rules

def test_a_plane_item_of_12_is_filled_out_and_a_fact_known_is_kept():
    world = World()
    world.update("a", [plane(facts=None)])
    assert world.items["p:4ca123"][ITEM_LENGTH:] == [None, None, None, None, None]     # and the shape
    world.update("a", [plane(ts=110.0, facts=("EIN", "A20N", "Ireland", "airliner"))])
    world.update("a", [plane(ts=120.0, lat=1.1, facts=(None, None, "Ireland", None))])
    # The type and the kind are kept; the airline follows the report (the source keeps it while no
    # callsign is sent, and an empty one there means a callsign that names no airline).
    assert world.items["p:4ca123"][12:16] == [None, "A20N", "Ireland", "airliner"]
    world.update("a", [plane(ts=130.0, lat=1.2, facts=("EIN", "A21N", "Ireland", "airliner"))])
    assert world.items["p:4ca123"][I_TYPE_CODE] == "A21N"                  # what a later report says wins
    assert world.items["p:4ca123"][I_AIRLINE] == "EIN"
    # A dropped report (another source, not 30 s newer) still gives a fact the held plane lacks (not the airline).
    world.update("x", [plane("p:a00001", ts=100.0, facts=(None, None, "United States", None))])
    world.drain()
    world.update("y", [plane("p:a00001", ts=105.0, lat=1.5, facts=("UAL", "B789", "United States", "airliner"))])
    held = world.items["p:a00001"]
    assert world.owner("p:a00001") == "x" and held[2] == 1.0
    assert held[12:16] == [None, "B789", "United States", "airliner"] and world.drain()[0] == [held]
    world.update("y", [plane("p:a00001", ts=100.0 + TAKEOVER_SECONDS, lat=2.0, facts=PLANE_EMPTY)])
    assert world.items["p:a00001"][12:16] == [None, "B789", "United States", "airliner"]
    # A ship's four facts are all kept, as before.
    ship = ["s:1", 0, 1.0, 2.0, 10.0, 90.0, 100.0, 90.0, 7, "SHIP", 100, None, "Malta", 70, "A", "Malta"]
    world.update("a", [ship])
    world.update("a", [[*ship[:6], 110.0, *ship[7:12], None, 0, None, None]])
    assert world.items["s:1"][12:] == ["Malta", 70, "A", "Malta"]


async def test_the_airline_follows_the_callsign_and_is_kept_only_while_none_is_sent():
    source = AdsbFi(World())
    now = time.time()
    raw = {"hex": "4ca123", "lat": 53.4, "lon": -6.3, "seen_pos": 0.0, "alt_baro": 30000, "gs": 400.0,
           "track": 90.0, "flight": "BAW123", "r": "G-EUPA", "t": "A319", "category": "A3"}
    held = lambda: source.world.items["p:4ca123"]                         # noqa: E731
    source._take([raw], 60.0, False, now)
    assert held()[9] == "BAW123" and held()[I_AIRLINE] == "BAW"
    # The callsign goes (the name falls back to the registration): still British Airways.
    gone = {key: value for key, value in raw.items() if key != "flight"}
    source._take([{**gone, "lat": 53.5}], 60.0, False, now + 5)
    assert held()[9] == "G-EUPA" and held()[I_AIRLINE] == "BAW" and held()[I_PLANE_KIND] == "airliner"
    # Rubbish in place of a callsign is no callsign either.
    source._take([{**raw, "lat": 53.55, "flight": "@@@@@@@@"}], 60.0, False, now + 7)
    assert held()[I_AIRLINE] == "BAW"
    # A callsign that names no airline (a registration): Private or unknown at once.
    source._take([{**raw, "lat": 53.6, "flight": "GEUPA"}], 60.0, False, now + 10)
    assert held()[9] == "GEUPA" and held()[I_AIRLINE] is None
    # And it stays so when the callsign goes again.
    source._take([{**gone, "lat": 53.7}], 60.0, False, now + 15)
    assert held()[I_AIRLINE] is None
    # A cargo airline kept while no callsign is sent keeps its kind too.
    cargo = {**raw, "hex": "a00001", "flight": "FDX12", "t": "B77L", "category": "A5"}
    source._take([cargo], 60.0, False, now)
    source._take([{**{k: v for k, v in cargo.items() if k != "flight"}, "lat": 53.5}], 60.0, False, now + 5)
    assert source.world.items["p:a00001"][12:] == ["FDX", "B77L", "United States", "cargo", "widebody"]


PLANE_EMPTY = (None, None, None, None)


# ---------------------------------------------------------------- the setting

GOOD_FILTERS = [
    {},
    {"airline": {"only": ["BAW", None]}, "type": {"except": ["A320", "B38M", None]},
     "country": {"only": ["Ireland", "Côte d'Ivoire"]}, "kind": {"except": ["military", None]},
     "altitude": {"only": ["high", "mid"]}},
    {"kind": {"only": []}},
    {"altitude": {"except": []}},
    {"type": {"except": [code for code in planefacts.TYPES][:PLANE_FILTER_MOST]}},
    {"country": {"only": ["x" * 80]}},
]
BAD_FILTERS = [
    ([], "must be an object"),
    (None, "must be an object"),
    ({"flag": {"only": []}}, "unknown choice"),
    ({"airline": ["BAW"]}, "airline must be"),
    ({"airline": {"only": [], "except": []}}, "airline must be"),
    ({"airline": {"only": "BAW"}}, "must hold a list"),
    ({"airline": {"only": ["baw"]}}, "three capital letters"),
    ({"airline": {"only": ["BA"]}}, "three capital letters"),
    ({"airline": {"only": [7]}}, "three capital letters"),
    ({"airline": {"only": ["BAW", "BAW"]}}, "twice"),
    ({"type": {"only": ["A3200"]}}, "type code"),
    ({"type": {"only": ["a320"]}}, "type code"),
    ({"type": {"only": [320]}}, "type code"),
    ({"country": {"only": [""]}}, "1 to 80"),
    ({"country": {"only": ["x" * 81]}}, "1 to 80"),
    ({"kind": {"only": ["spaceship"]}}, "one of airliner"),
    ({"altitude": {"only": ["space"]}}, "one of ground"),
    ({"altitude": {"only": [10000]}}, "one of ground"),
    ({"country": {"only": [f"C{n}" for n in range(PLANE_FILTER_MOST + 1)]}}, "more than 1000"),
]


def test_the_checks_of_the_setting():
    for good in GOOD_FILTERS:
        assert plane_filter_problem(good) is None, good
    for bad, reason in BAD_FILTERS:
        problem = plane_filter_problem(bad)
        assert problem and reason in problem and len(problem) < 200, (bad, problem)
    assert list(ALTITUDE_BANDS) == ["ground", "low", "mid", "high"]


async def test_the_setting_is_saved_replaced_whole_refused_when_bad_and_remembered(start, home):
    client = await start()
    chosen = GOOD_FILTERS[1]
    answer = await client.put("/api/settings", json={"plane_filter": chosen})
    assert answer.status == 200 and (await answer.json())["plane_filter"] == chosen
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["plane_filter"] == chosen
    answer = await client.put("/api/settings", json={"plane_filter": {"kind": {"only": ["cargo"]}}})
    assert (await answer.json())["plane_filter"] == {"kind": {"only": ["cargo"]}}
    for bad, reason in BAD_FILTERS:
        answer = await client.put("/api/settings", json={"map_style": "terrain", "plane_filter": bad})
        assert answer.status == 400 and reason in (await answer.json())["error"], bad
    state = await (await client.get("/api/state")).json()
    assert state["settings"] == {**ALL_SETTINGS, "plane_filter": {"kind": {"only": ["cargo"]}}}
    # Remembered between starts; a broken one in settings.json means no filter.
    client = await start()
    assert (await (await client.get("/api/state")).json())["settings"]["plane_filter"] == {"kind": {"only": ["cargo"]}}
    for broken in (["BAW"], {"airline": {"only": "BAW"}}, {"altitude": {"only": ["space"]}}, "everything"):
        (home / "settings.json").write_text(json.dumps({"units": "nautical", "plane_filter": broken}),
                                            encoding="utf-8")
        client = await start()
        settings = (await (await client.get("/api/state")).json())["settings"]
        assert settings["plane_filter"] == {} and settings["units"] == "nautical", broken


async def test_the_state_carries_the_families_and_the_airlines_names(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["plane_types"] == plane_types() and state["settings"]["plane_filter"] == {}
    # The made-up planes fly made-up airlines: their names, never a real airline's.
    assert state["plane_airlines"] == fake_airline_names() and state["plane_airlines"]["BRL"] == "Borealis Air"
    assert state["plane_airlines_from"] == "made-up"    # so the panel never credits Wikidata for them
    client = await start()
    state = await (await client.get("/api/state")).json()
    assert state["plane_airlines"]["BAW"] == "British Airways"
    assert state["plane_airlines_from"] == "wikidata"
    assert len(json.dumps(state["plane_airlines"])) < 60_000


# ---------------------------------------------------------------- --source fake

def test_the_fixed_planes_facts():
    fleet = PlaneFleet(1, T0)
    items = {item[0]: item for item in fleet.step(T0)[0]}
    assert items["p:000b01"][12:] == ["BRL", "A20N", None, "airliner", "jet2"]       # 000b01: in no country's block
    assert items["p:000b02"][12:] == [None, "GLF6", None, "business", "rearjet"]        # a registration as callsign
    assert plane_filter_facts(HIDDEN_PLANE[0], 1, HIDDEN_PLANE[1], HIDDEN_PLANE[4], fixed=True) == (
        "BRL", "B789", None, "airliner", "widebody")


def test_the_made_up_facts_cover_the_cases_and_agree_with_the_planes():
    fleet = PlaneFleet(1, T0)
    items = fleet.step(T0)[0]
    names = fake_airline_names()
    for item in items:
        check_item(item)
        craft = fleet.crafts[item[0]]
        assert item[12:] == list(craft.facts["filter"])
        assert item[I_AIRLINE] is None or item[I_AIRLINE] in names
        assert item[I_COUNTRY] == planefacts.country_of(item[0][2:])
        if item[0] not in FLIGHT_LINE_IDS:                                     # (parked under their registrations)
            assert (item[I_AIRLINE] is not None) == (item[8] == 1)            # airliners fly an airline
    kinds = Counter(item[I_PLANE_KIND] for item in items)
    assert kinds["airliner"] > kinds["cargo"] > 0 and kinds["business"] > 0 and kinds["light"] > 0
    assert all(item[I_AIRLINE] == "PLC" for item in items if item[I_PLANE_KIND] == "cargo")
    no_code = sum(1 for item in items if item[I_TYPE_CODE] is None)
    assert 0.01 < no_code / len(items) < 0.06
    countries = Counter(item[I_COUNTRY] for item in items)
    assert countries[None] > 0 and len(countries) > 20


def test_the_made_up_facts_change_nothing_else(monkeypatch):
    real = [item[:12] for item in PlaneFleet(3, T0).step(T0)[0]]
    monkeypatch.setattr(fake, "plane_filter_facts", lambda *_, **__: (None, None, None, None))
    plain = [item[:12] for item in PlaneFleet(3, T0).step(T0)[0]]
    assert real == plain                                  # the same planes, places, names and numbers


async def test_a_search_result_carries_the_planes_facts(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ships": True, "planes": True})
    await until(lambda: "p:000b01" in client.engine.world.items and "s:200000004" in client.engine.world.items)
    answer = await (await client.get("/api/search", params={"q": "BRL204"})).json()
    jet = answer["results"][0]
    assert jet["id"] == "p:000b01" and jet["ship_facts"] is None
    assert jet["plane_facts"][:4] == ["BRL", "A20N", None, "airliner"] and jet["plane_facts"][4] == 12000
    answer = await (await client.get("/api/search", params={"q": "test-eclair"})).json()
    assert answer["results"][0]["plane_facts"] is None


# ---------------------------------------------------------------- the message size

def test_the_whole_picture_with_10000_planes_before_and_after_the_facts():
    """Measured, printed (run with -s), and held within bounds."""
    class Fleet10k(PlaneFleet):
        count = 10_000
    items = Fleet10k(1, T0).step(T0)[0]
    assert len(items) == 10_000

    def message(plane_items):
        return json.dumps({"t": "upd", "now": T0, "items": plane_items}, separators=(",", ":"))
    started = time.perf_counter()
    before = message([item[:12] for item in items])
    before_s = time.perf_counter() - started
    started = time.perf_counter()
    after = message(items)
    after_s = time.perf_counter() - started
    growth = (len(after) - len(before)) / len(items)
    print(f"\nwhole-picture upd, 10,000 made-up planes: 12 fields {len(before):,} bytes "
          f"({len(before) / len(items):.1f} a plane, made in {before_s * 1000:.0f} ms); "
          f"17 fields {len(after):,} bytes ({len(after) / len(items):.1f} a plane, "
          f"made in {after_s * 1000:.0f} ms); +{growth:.1f} bytes a plane, "
          f"+{(len(after) / len(before) - 1) * 100:.1f}%")
    assert 15 < growth < 50 and len(after) < 1_600_000


def test_adsbfi_reads_its_type_table_from_planefacts():
    assert adsbfi.PLANE_TYPES is planefacts.TYPES
