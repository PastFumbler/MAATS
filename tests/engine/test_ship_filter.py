"""The engine's half of the ship filter (docs/ARCHITECTURE.md, "Ship filters"):
the four facts at the end of a ship's ITEM, the type groups and their tree in
GET /api/state, the setting `ship_filter` and its checks, the world's rules
for the facts, the search's `ship_facts`, the made-up facts of --source fake,
and the size of the whole-picture "upd" with 20,000 made-up ships.

No internet: the Open Waters part talks to the stand-in of test_openwaters.py
on 127.0.0.1; the Digitraffic part feeds its sample records straight in.
Every ship here is made up.
"""

import json
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from conftest import ALL_SETTINGS
from engine.protocol import (I_AIS_CLASS, I_FLAG, I_REGISTRY, I_TYPE, ITEM_LENGTH, SHIP_FILTER_MOST,
                             SHIP_ITEM_LENGTH, SHIP_TYPE_GROUPS, ship_filter_problem, ship_types)
from engine.sources import ais, fake
from engine.sources.digitraffic import Digitraffic
from engine.sources.fake import FIXED_FILTER_FACTS, FLAGS, ShipFleet, filter_facts
from engine.sources.openwaters import OpenWaters, Ship, take_particulars
from engine.world import TAKEOVER_SECONDS, World
from test_api import check_item
# The stand-in for Open Waters, and its fixtures (`fast` shortens the feed's waits).
from test_openwaters import FERRY, HELSINKI, Service, fast, feed, service, until  # noqa: F401

T0 = 1_800_000_000.0
FIXTURES = Path(__file__).parent / "fixtures"
GROUP_IDS = ["cargo", "tanker", "passenger", "fishing", "tug", "pleasure", "highspeed", "military",
             "other", "none"]


def ship(oid="s:230000001", ts=100.0, lat=1.0, facts=(None, 0, None, None), cls=1, name="NAME"):
    """A ship ITEM of 16 positions; `facts` None gives the old one of 12."""
    item = [oid, 0, lat, 2.0, 10.0, 90.0, ts, 90.0, cls, name, 100, None]
    return item if facts is None else item + list(facts)


def passes(ship_filter: dict, facts) -> bool:
    """The only-or-except rule, written out once more for the tests (the
    window's src/filterlogic.ts is the one the map uses)."""
    values = dict(zip(("flag", "type", "class", "registry"), facts))
    for key, choice in ship_filter.items():
        (how, listed), = choice.items()
        if (values[key] in listed) != (how == "only"):
            return False
    return True


# ------------------------------------------------------------ the type groups

def test_every_type_number_is_in_exactly_one_group():
    assert [group_id for group_id, _, _ in SHIP_TYPE_GROUPS] == GROUP_IDS
    seen = Counter(number for _, _, numbers in SHIP_TYPE_GROUPS for number in numbers)
    assert sorted(seen) == list(range(100)) and set(seen.values()) == {1}
    expected = {0: "none", 1: "other", 19: "other", 20: "other", 29: "other", 30: "fishing", 31: "tug",
                34: "tug", 35: "military", 36: "pleasure", 37: "pleasure", 38: "other", 39: "other",
                40: "highspeed", 49: "highspeed", 50: "tug", 54: "tug", 55: "military", 56: "tug",
                59: "tug", 60: "passenger", 69: "passenger", 70: "cargo", 79: "cargo", 80: "tanker",
                89: "tanker", 90: "other", 99: "other"}
    assert {number: ais.type_group(number) for number in expected} == expected


def test_the_type_number_is_0_when_not_reported():
    assert [ais.type_number(raw) for raw in (70, 70.0, 1, 99)] == [70, 70, 1, 99]
    for raw in (None, 0, 100, 255, -1, 70.5, "70", True, float("nan")):
        assert ais.type_number(raw) == 0 and ais.type_group(raw) == "none", raw


def test_the_type_tree_holds_each_number_once_under_its_wording():
    tree = ship_types()
    assert [group["id"] for group in tree] == GROUP_IDS
    assert [group["label"] for group in tree] == [
        "Cargo", "Tanker", "Passenger", "Fishing", "Tug or service", "Pleasure", "High-speed",
        "Military or law enforcement", "Other", "Not reported"]
    numbers = [n for group in tree for kind in group["kinds"] for n in kind["numbers"]]
    assert sorted(numbers) == list(range(100))
    for group in tree:
        assert all(ais.type_group(n) == group["id"] for kind in group["kinds"] for n in kind["numbers"])
        lowest = [kind["numbers"][0] for kind in group["kinds"]]
        assert lowest == sorted(lowest)                          # in the order of their lowest number
        assert all(kind["numbers"] == sorted(kind["numbers"]) for kind in group["kinds"])
        labels = [kind["label"] for kind in group["kinds"]]
        assert len(labels) == len(set(labels))                  # one row per wording
    by_id = {group["id"]: group["kinds"] for group in tree}
    assert by_id["cargo"][:2] == [{"label": "Cargo ship", "numbers": [70, 75, 76, 77, 78, 79]},
                                  {"label": "Cargo ship, hazard category A", "numbers": [71]}]
    assert by_id["military"] == [{"label": "Military vessel", "numbers": [35]},
                                 {"label": "Law enforcement vessel", "numbers": [55]}]
    assert by_id["other"][0] == {"label": "Number not in the AIS list",
                                 "numbers": list(range(1, 20)) + [38, 39]}
    assert by_id["none"] == [{"label": "Not reported", "numbers": [0]}]
    assert {"label": "Local vessel", "numbers": [56, 57]} in by_id["tug"]


async def test_the_state_carries_the_type_tree(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["ship_types"] == ship_types() and state["settings"]["ship_filter"] == {}


# ------------------------------------------------------------- the setting

GOOD_FILTERS = [
    {},
    {"flag": {"only": ["Finland", "Malta", None]}, "type": {"except": [37, 36, 0]},
     "registry": {"only": ["Finland"]}, "class": {"only": ["A"]}},       # the contract's example
    {"flag": {"only": []}},                                             # "None": no ship passes
    {"type": {"except": []}},                                           # the same as no key
    {"class": {"except": [None]}, "registry": {"only": [None]}},
    {"type": {"only": list(range(100))}},
    {"flag": {"except": [f"Country {n}" for n in range(SHIP_FILTER_MOST)]}},
    {"registry": {"only": ["x" * 80, "The Bahamas", "Ελλάδα"]}},
]
BAD_FILTERS = [
    ([], "must be an object"),
    ("flag", "must be an object"),
    (None, "must be an object"),
    ({"colour": {"only": ["red"]}}, "unknown choice"),
    ({"flag": ["Finland"]}, "flag must be"),
    ({"flag": {}}, "flag must be"),
    ({"flag": {"only": [], "except": []}}, "flag must be"),
    ({"flag": {"all": []}}, "flag must be"),
    ({"flag": {"only": "Finland"}}, "must hold a list"),
    ({"flag": {"only": None}}, "must hold a list"),
    ({"flag": {"only": [f"C{n}" for n in range(SHIP_FILTER_MOST + 1)]}}, "more than 400"),
    ({"flag": {"only": ["Finland", "Finland"]}}, "twice"),
    ({"flag": {"only": [None, None]}}, "twice"),
    ({"flag": {"only": [""]}}, "1 to 80"),
    ({"registry": {"only": ["x" * 81]}}, "1 to 80"),
    ({"flag": {"only": [5]}}, "1 to 80"),
    ({"type": {"only": [100]}}, "0 to 99"),
    ({"type": {"only": [-1]}}, "0 to 99"),
    ({"type": {"only": [True]}}, "0 to 99"),
    ({"type": {"only": [7.0]}}, "0 to 99"),
    ({"type": {"only": ["70"]}}, "0 to 99"),
    ({"type": {"only": [None]}}, "0 to 99"),
    ({"type": {"except": [70, 70]}}, "twice"),
    ({"class": {"only": ["C"]}}, '"A", "B" or null'),
    ({"class": {"only": ["a"]}}, '"A", "B" or null'),
    ({"class": {"only": [1]}}, '"A", "B" or null'),
]


def test_the_checks_of_the_setting():
    for good in GOOD_FILTERS:
        assert ship_filter_problem(good) is None, good
    for bad, reason in BAD_FILTERS:
        problem = ship_filter_problem(bad)
        assert problem and reason in problem and len(problem) < 200, (bad, problem)


async def test_the_setting_is_saved_replaced_whole_and_refused_when_bad(start, home):
    client = await start()
    chosen = GOOD_FILTERS[1]
    answer = await client.put("/api/settings", json={"ship_filter": chosen})
    assert answer.status == 200 and (await answer.json())["ship_filter"] == chosen
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["ship_filter"] == chosen
    # A PUT replaces the whole filter: nothing inside it is merged.
    answer = await client.put("/api/settings", json={"ship_filter": {"class": {"only": ["B"]}}})
    assert (await answer.json())["ship_filter"] == {"class": {"only": ["B"]}}
    # Anything malformed: 400 with the reason, and nothing changes (not even the good keys beside it).
    for bad, reason in BAD_FILTERS:
        answer = await client.put("/api/settings", json={"map_style": "terrain", "ship_filter": bad})
        assert answer.status == 400 and reason in (await answer.json())["error"], bad
    state = await (await client.get("/api/state")).json()
    assert state["settings"] == {**ALL_SETTINGS, "ship_filter": {"class": {"only": ["B"]}}}
    # Clear: back to every ship.
    answer = await client.put("/api/settings", json={"ship_filter": {}})
    assert (await answer.json())["ship_filter"] == {}


async def test_the_setting_is_remembered_and_a_broken_one_means_no_filter(start, home):
    chosen = {"flag": {"only": ["Greece"]}, "registry": {"only": [None]}}
    (home / "settings.json").write_text(json.dumps({"units": "nautical", "ship_filter": chosen}),
                                        encoding="utf-8")
    client = await start()
    settings = (await (await client.get("/api/state")).json())["settings"]
    assert settings["ship_filter"] == chosen and settings["units"] == "nautical"
    for broken in (["Greece"], {"flag": {"only": "Greece"}}, {"type": {"only": [700]}}, "everything"):
        (home / "settings.json").write_text(json.dumps({"units": "nautical", "ship_filter": broken}),
                                            encoding="utf-8")
        client = await start()
        settings = (await (await client.get("/api/state")).json())["settings"]
        assert settings["ship_filter"] == {} and settings["units"] == "nautical", broken


# ------------------------------------------------------------ the world's rules

def test_a_ship_item_of_12_is_filled_out_and_a_planes_with_its_own_facts():
    world = World()
    world.update("a", [ship(facts=None), ["p:000b01", 1, 1.0, 2.0, 400.0, 90.0, 100.0, 90.0, 1, "P", 30, 9000]])
    assert world.items["s:230000001"][ITEM_LENGTH:] == [None, 0, None, None]
    # (Since "Plane filters" a plane's ITEM has four facts of its own, and since "Plane shapes"
    # its shape after them, each null when not known.)
    assert world.items["p:000b01"][ITEM_LENGTH:] == [None, None, None, None, None]
    assert len(world.items["s:230000001"]) == SHIP_ITEM_LENGTH == len(world.items["p:000b01"]) - 1


def test_a_fact_known_is_kept_when_a_later_report_lacks_it():
    world = World()
    world.update("a", [ship(ts=100.0, facts=("Finland", 70, "A", "Finland"))])
    world.update("a", [ship(ts=110.0, lat=1.1, facts=("Finland", 0, None, None))])
    assert world.items["s:230000001"][12:] == ["Finland", 70, "A", "Finland"]
    # What a later report does say wins.
    world.update("a", [ship(ts=120.0, lat=1.2, facts=("Finland", 71, "B", "Malta"))])
    assert world.items["s:230000001"][12:] == ["Finland", 71, "B", "Malta"]
    # Another feed taking the ship over, with no class (Digitraffic): the class stays.
    world.update("b", [ship(ts=120.0 + TAKEOVER_SECONDS, lat=1.3, facts=("Finland", 71, None, None))])
    assert world.owner("s:230000001") == "b" and world.items["s:230000001"][12:] == ["Finland", 71, "B", "Malta"]


def test_a_dropped_report_still_gives_the_facts_the_held_ship_lacks():
    world = World()
    # Digitraffic has the ship: no class, no registry.
    world.update("digitraffic", [ship(ts=100.0, lat=1.0, facts=("Finland", 70, None, None))])
    handed_out, _ = world.drain()
    trail = world.trail("s:230000001")
    # Open Waters hears it too, not 30 s newer: its report is dropped, but its class is taken.
    world.update("openwaters", [ship(ts=105.0, lat=1.5, facts=("Finland", 0, "A", "Finland"))])
    held = world.items["s:230000001"]
    assert world.owner("s:230000001") == "digitraffic"
    assert held[2] == 1.0 and held[6] == 100.0                    # position and time unchanged
    assert held[12:] == ["Finland", 70, "A", "Finland"]           # the type it had stays
    assert world.trail("s:230000001") == trail                    # no new trail point
    assert world.drain()[0] == [held]                             # sent again
    assert handed_out[0][12:] == ["Finland", 70, None, None]      # what was sent before is untouched
    # Nothing new in a dropped report: nothing sent; a fact known is never replaced by one.
    world.update("openwaters", [ship(ts=106.0, lat=1.6, facts=("Norway", 80, "B", "Malta"))])
    assert world.drain() == ([], []) and world.items["s:230000001"][12:] == ["Finland", 70, "A", "Finland"]
    # An older report of a plane that knows nothing more changes nothing.
    world.update("x", [["p:1", 1, 1.0, 2.0, 400.0, 90.0, 100.0, 90.0, 1, "P", 30, 9000]])
    world.drain()
    world.update("x", [["p:1", 1, 1.0, 2.0, 400.0, 90.0, 90.0, 90.0, 1, "P", 30, 9000]])
    assert world.items["p:1"][12:] == [None, None, None, None, None] and world.drain() == ([], [])


# --------------------------------------------------------------- the sources

def test_open_waters_gives_the_facts_and_never_guesses_the_registry():
    answer = json.loads((FIXTURES / "openwaters" / "vessels.json").read_text(encoding="utf-8"))
    source = OpenWaters(World())
    for feature in answer["features"]:
        source._from_feature(feature)
    items = {f"s:{mmsi}": held.item() for mmsi, held in source._ships.items() if held.lat is not None}
    for item in items.values():
        check_item(item)
    # The area answer has no "class": it comes from the kind of message.
    assert items["s:230990010"][12:] == ["Finland", 61, "A", None]
    assert items["s:636990020"][12:] == ["Liberia", 80, "A", None]
    assert items["s:230990030"][12:] == ["Finland", 0, "B", None]
    # A tile's "class" wins over the kind of message; a type out of range is "not reported".
    boat = Ship(230990099)
    take_particulars(boat, {"class": "B", "msg_type": "PositionReport", "type": 0})
    take_particulars(boat, {"type": 120})
    boat.lat, boat.lon = 60.0, 25.0
    assert boat.item()[12:] == ["Finland", 0, "B", None]
    # The registry only from the ship's own record, tidied and cut to 80 characters.
    take_particulars(boat, {"particulars": {"registry": "  The   Bahamas@@@@ "}})
    assert boat.item()[I_REGISTRY] == "The Bahamas"
    take_particulars(boat, {"particulars": {"registry": None}})       # "not given" wipes nothing
    assert boat.item()[I_REGISTRY] == "The Bahamas"
    take_particulars(boat, {"particulars": {"registry": "R" * 120}})
    assert boat.item()[I_REGISTRY] == "R" * 80
    unknown = Ship(200000009, lat=1.0, lon=1.0)                       # an MMSI that names no country
    assert unknown.item()[I_FLAG] is None


def test_the_long_range_message_never_flips_a_ships_class():
    """Message 27 is sent by class A and by class B "SO" sets alike: it says
    nothing about the class. A class B ship that also sends it stays B, and is
    not sent again over it (with a class filter set it would blink)."""
    source = OpenWaters(World())
    start = time.time() - 120

    def event(mmsi, kind, seconds, lat):
        when = datetime.fromtimestamp(start + seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        return {"type": "event", "time": when, "source": "aisstream", "attribution": "Made-up attribution",
                "mmsi": mmsi, "msg_type": kind,
                "message": {"Latitude": lat, "Longitude": 25.0, "Sog": 6.0, "Cog": 90, "TrueHeading": 90}}

    boat = "s:230990077"
    source._on_event(event(230990077, "StandardClassBPositionReport", 0, 60.0))
    assert source.world.items[boat][I_AIS_CLASS] == "B"
    source.world.drain()
    # A newer message 27: the boat moves, and stays B.
    source._on_event(event(230990077, "LongRangeAisBroadcastMessage", 30, 60.01))
    assert source.world.items[boat][I_AIS_CLASS] == "B"
    assert [item[I_AIS_CLASS] for item in source.world.drain()[0]] == ["B"]
    # An older message 27 moves nothing: nothing changed, nothing is sent.
    source._on_event(event(230990077, "LongRangeAisBroadcastMessage", 10, 60.005))
    assert source.world.drain()[0] == []
    assert source.world.items[boat][I_AIS_CLASS] == "B"
    # A ship heard first through message 27 has no class yet; a class A report then gives it.
    ship_id = "s:230990078"
    source._on_event(event(230990078, "LongRangeAisBroadcastMessage", 0, 59.0))
    assert source.world.items[ship_id][I_AIS_CLASS] is None
    source._on_event(event(230990078, "PositionReport", 40, 59.01))
    assert source.world.items[ship_id][I_AIS_CLASS] == "A"
    # A tile last heard through message 27 and carrying no "class" gives none either.
    tiled = Ship(230990079)
    take_particulars(tiled, {"msg_type": "LongRangeAisBroadcastMessage", "type": 30})
    assert tiled.transponder is None


async def test_open_waters_sends_the_ship_again_when_its_record_brings_the_registry(service, feed):
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3)
    assert feed.world.items[FERRY][12:] == ["Finland", 61, "A", None]
    feed.world.drain()
    fields = dict(await feed.describe(FERRY))                          # opening its details
    assert fields["Registered in"] == "Finland"
    assert feed.world.items[FERRY][12:] == ["Finland", 61, "A", "Finland"]
    assert FERRY in [item[0] for item in feed.world.drain()[0]]


def test_digitraffic_gives_flag_and_type_but_no_class_and_no_registry():
    source = Digitraffic(World())
    records = json.loads((FIXTURES / "digitraffic" / "vessels.json").read_text(encoding="utf-8"))
    for record in records:
        source._take_details(record["mmsi"], record)
    now = time.time()
    tanker = source._take_location(265999903, 60.1, 25.0, {"sog": 0.0}, now - 5)
    check_item(tanker)
    assert tanker[12:] == ["Sweden", 81, None, None]
    nameless = source._take_location(276999904, 59.0, 24.0, {}, now - 5)   # no details yet
    assert nameless[12:] == ["Estonia", 0, None, None]
    # A new type number in the same group is a change worth sending (the filter has detailed types).
    record = dict(next(r for r in records if r["mmsi"] == 230999901))
    source._take_location(230999901, 59.95, 24.9, {}, now - 5)
    record.update(shipType=71, timestamp=record["timestamp"] + 60_000)
    assert source._take_details(230999901, record) is True
    assert source._item(230999901)[I_TYPE] == 71 and source._item(230999901)[8] == 1
    record.update(shipType=255, timestamp=record["timestamp"] + 60_000)        # nonsense: not reported
    source._take_details(230999901, record)
    assert source._item(230999901)[I_TYPE] == 0


# ------------------------------------------------------------- the fake fleet

def test_the_fixed_ships_carry_their_promised_facts():
    fleet = ShipFleet(1, T0)
    items = {item[0]: item for item in fleet.step(T0)[0]}
    facts = {oid: items[oid][12:] for oid in ("s:200000001", "s:200000002", "s:200000003", "s:200000004")}
    assert facts == {"s:200000001": ["Malta", 70, "A", "Malta"],
                     "s:200000002": ["Norway", 80, "A", None],
                     "s:200000003": ["Finland", 50, "B", None],
                     "s:200000004": ["Greece", 60, "A", "Cyprus"]}
    assert set(FIXED_FILTER_FACTS) == {oid[2:] for oid in facts}
    # The contract's "So, for tests", judged by the only-or-except rule.
    names = {oid: items[oid][9] for oid in facts}

    def kept(ship_filter):
        return {names[oid] for oid, item_facts in facts.items() if passes(ship_filter, item_facts)}
    assert kept({"flag": {"only": ["Greece"]}}) == {"ST. TEST-ÉCLAIR"}
    assert kept({"registry": {"only": ["Cyprus"]}}) == {"ST. TEST-ÉCLAIR"}
    assert kept({"class": {"only": ["B"]}}) == {"TESTWAVE PILOT"}
    tug_numbers = dict((g, n) for g, _, n in SHIP_TYPE_GROUPS)["tug"]
    assert kept({"type": {"only": list(tug_numbers)}}) == {"TESTWAVE PILOT"}
    assert kept({"registry": {"only": [None]}}) == {"NORTHERN TESTER", "TESTWAVE PILOT"}
    assert kept({"flag": {"only": []}}) == set() and len(kept({})) == 4
    assert kept({"type": {"except": [70]}, "class": {"only": ["A"]}}) == {"NORTHERN TESTER", "ST. TEST-ÉCLAIR"}


def test_the_made_up_facts_cover_every_case_and_agree_with_the_ships():
    fleet = ShipFleet(1, T0)
    items = fleet.step(T0)[0]
    countries = {country for country, _, _ in FLAGS}
    for item in items:
        check_item(item)
        craft = fleet.crafts[item[0]]
        assert item[I_FLAG] == craft.facts["flag"]
        # An unknown flag only for a few small craft; their details then have no "Flag" row.
        assert item[I_FLAG] in countries or (item[I_FLAG] is None and item[8] in (5, 6))
        assert ais.ship_class(item[I_TYPE]) == item[8]           # the type agrees with the class code
        if item[15] is not None:
            assert "imo" in craft.facts and item[15] in countries
    unknown = [item for item in items if item[I_FLAG] is None]
    small = [item for item in items if item[8] in (5, 6)]
    assert unknown and 0.02 < len(unknown) / len(small) < 0.09, f"{len(unknown)} of {len(small)} small craft"
    assert "Flag" not in dict(fleet.fields(fleet.crafts[unknown[0][0]]))
    types = Counter(item[I_TYPE] for item in items)
    assert {0, 35, 55, 30, 36, 37, 40, 50, 52, 53, 33, 60, 69, 70, 71, 74, 80, 84, 90} <= set(types)
    assert {ais.type_group(n) for n in types} == set(GROUP_IDS)              # every group is there
    classes = Counter(item[I_AIS_CLASS] for item in items)
    assert classes["A"] > classes["B"] > classes[None] > 0
    assert 0.01 < classes[None] / len(items) < 0.06
    yachts = [item for item in items if item[8] == 6 and item[I_AIS_CLASS] is not None]
    assert sum(item[I_AIS_CLASS] == "B" for item in yachts) > 0.8 * len(yachts)
    with_imo = [item for item in items if "imo" in fleet.crafts[item[0]].facts]
    registered = [item for item in with_imo if item[15] is not None]
    assert 0.3 < len(registered) / len(with_imo) < 0.5
    elsewhere = [item for item in registered if item[15] != item[I_FLAG]]
    assert 0.05 < len(elsewhere) / len(registered) < 0.3
    assert not any(item[15] for item in items if "imo" not in fleet.crafts[item[0]].facts)


def test_the_made_up_facts_change_nothing_else_and_newcomers_have_them(monkeypatch):
    real = [item[:12] for item in ShipFleet(3, T0).step(T0)[0]]
    monkeypatch.setattr(fake, "filter_facts", lambda *_: {"type_no": 0, "ais_class": None, "registry": None})
    plain = [item[:12] for item in ShipFleet(3, T0).step(T0)[0]]
    assert real == plain                                  # the same ships, places, names and numbers
    monkeypatch.undo()
    assert filter_facts("230000001", 5, "Tug", "Finland", False) == \
        filter_facts("230000001", 5, "Tug", "Finland", False)
    fleet = ShipFleet(4, T0)
    first = set(fleet.crafts)
    for n in range(0, 3601, 30):
        for item in fleet.step(T0 + n)[0]:
            check_item(item)
    assert set(fleet.crafts) - first                      # newcomers came, and were checked above


# ----------------------------------------------------------------- the search

async def test_a_search_result_carries_the_ships_facts(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ships": True, "planes": True})
    await until(lambda: "s:200000004" in client.engine.world.items and "p:000b01" in client.engine.world.items)
    answer = await (await client.get("/api/search", params={"q": "test-eclair"})).json()
    eclair = answer["results"][0]
    assert eclair["id"] == "s:200000004" and eclair["ship_facts"] == ["Greece", 60, "A", "Cyprus"]
    answer = await (await client.get("/api/search", params={"q": "BRL204"})).json()
    assert answer["results"][0]["id"] == "p:000b01" and answer["results"][0]["ship_facts"] is None


# ------------------------------------------------------------ the message size

def test_the_whole_picture_with_20000_ships_before_and_after_the_facts():
    """Measured, printed (run with -s), and held within bounds: the facts must
    not make the whole-picture "upd" much more than a quarter bigger."""
    class Fleet20k(ShipFleet):
        count = 20_000
    items = Fleet20k(1, T0).step(T0)[0]
    assert len(items) == 20_000

    def message(ship_items):
        return json.dumps({"t": "upd", "now": T0, "items": ship_items}, separators=(",", ":"))
    started = time.perf_counter()
    before = message([item[:12] for item in items])
    before_s = time.perf_counter() - started
    started = time.perf_counter()
    after = message(items)
    after_s = time.perf_counter() - started
    growth = (len(after) - len(before)) / len(items)
    print(f"\nwhole-picture upd, 20,000 made-up ships: 12 fields {len(before):,} bytes "
          f"({len(before) / len(items):.1f} a ship, made in {before_s * 1000:.0f} ms); "
          f"16 fields {len(after):,} bytes ({len(after) / len(items):.1f} a ship, "
          f"made in {after_s * 1000:.0f} ms); +{growth:.1f} bytes a ship, "
          f"+{(len(after) / len(before) - 1) * 100:.1f}%")
    assert 15 < growth < 35 and len(after) < 2_600_000
