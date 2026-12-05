"""The engine's half of the planes' shapes (docs/ARCHITECTURE.md, "Plane
shapes"): the fifth column of engine/data/plane_types.txt, which shape a plane
gets from its type, its ADS-B emitter category or its class, the shape as the
last position of a plane's ITEM (appended, so older windows keep working), the
world's rules for it, the adsb.fi source, the made-up flight line of --source
fake, `shape` in GET /api/object/<id>, and what the shape adds to a message.

No internet. Every plane here is made up.
"""

import json
import time
from collections import Counter
from pathlib import Path

from engine.protocol import (I_PLANE_KIND, I_PLANE_SHAPE, I_TYPE_CODE, ITEM_LENGTH, PLANE_ITEM_LENGTH,
                             PLANE_SHAPES, SHIP_ITEM_LENGTH)
from engine.sources import fake, planefacts
from engine.sources.adsbfi import AdsbFi, to_item
from engine.sources.fake import (FLIGHT_LINE, FLIGHT_LINE_AT, FLIGHT_LINE_HEADING, PLANE_COUNT, PlaneFleet,
                                 distance_nm)
from engine.world import TAKEOVER_SECONDS, World
from test_api import check_item
from test_openwaters import until

T0 = 1_800_000_000.0
DATA = Path(__file__).resolve().parents[2] / "engine" / "data"
SHAPES = ["jet4", "widebody", "jet2", "rearjet", "turboprop2", "turboprop4", "prop1", "twinprop", "helicopter",
          "fighter", "glider", "balloon", "drone"]
FLIGHT_LINE_IDS = [f"p:{plane[0]}" for plane in FLIGHT_LINE]


def plane(oid="p:4ca123", ts=100.0, lat=1.0, facts=(None, None, None, None), shape=None):
    """A plane ITEM: 12 positions, the four facts, and (unless `shape` is ...) its shape."""
    item = [oid, 1, lat, 2.0, 400.0, 90.0, ts, 90.0, 1, "EIN12", 35.8, 30000, *facts]
    return item if shape is ... else [*item, shape]


# ---------------------------------------------------------------- the table

def test_every_row_of_the_type_table_has_a_shape_of_the_list():
    assert list(PLANE_SHAPES) == SHAPES and I_PLANE_SHAPE == 16 == PLANE_ITEM_LENGTH - 1
    text = (DATA / "plane_types.txt").read_text(encoding="utf-8")
    rows = [line.split("#")[0].split() for line in text.splitlines()]
    rows = [row for row in rows if row]
    assert len(rows) == len(planefacts.TYPES) > 370
    for row in rows:
        assert len(row) == 5, row
        assert row[4] in PLANE_SHAPES, row
    assert set(planefacts.TYPE_SHAPES) == set(planefacts.TYPES)
    # Every shape is some type's, and the head of the table names them all.
    assert set(planefacts.TYPE_SHAPES.values()) == set(PLANE_SHAPES)
    head = " ".join(line for line in text.splitlines() if line.startswith("#"))
    assert all(shape in head for shape in PLANE_SHAPES) and "ARCHITECTURE.md" in head and "MIT" in head


def test_well_known_types_have_the_shape_their_makers_give_them():
    wanted = {
        "jet4": "A388 B744 B748 A346 A343 E3TF K35R IL76 RJ85 C17 B52",
        "widebody": "B77W B789 B788 A333 A359 A35K B763 MD11 DC10 KC46",
        "jet2": "A320 A20N A21N B738 B38M B752 E190 BCS3 C919 P8",
        "rearjet": "CRJ9 CRJ2 E145 E135 MD82 MD90 F100 B712 B722 GLF6 C68A LJ45 FA7X PC24",
        "turboprop2": "AT76 AT45 DH8D DH8C SF34 F50 B190 BE20 B350 C295 L410",
        "turboprop4": "C130 C30J A400 IL18 P3 AN12 DHC7",
        "prop1": "C172 C152 P28A SR22 DA40 PC12 TBM9 C208 KODI PC21",
        "twinprop": "BE58 BE55 PA34 PA44 DA42 DA62 C310 C421",
        "helicopter": "EC35 EC45 A139 R44 S76 H60 H47 NH90",
        "fighter": "F16 F35 EUFI RFAL GRIF HAWK A10 F18",
        "glider": "GLID",
        "balloon": "BALL SHIP",
        "drone": "Q9 Q4",
    }
    for shape, codes in wanted.items():
        for code in codes.split():
            assert planefacts.TYPE_SHAPES[code] == shape, code
            assert planefacts.shape_of(code, "", planefacts.TYPES[code][0]) == shape, code


# ---------------------------------------------------------------- which shape

def test_the_category_gives_a_shape_when_the_type_says_nothing():
    for category, shape in (("A1", "prop1"), ("A2", "turboprop2"), ("A3", "jet2"), ("A4", "jet2"),
                            ("A5", "widebody"), ("A6", "fighter"), ("A7", "helicopter"), ("B1", "glider"),
                            ("B2", "balloon"), ("B4", "prop1"), ("B6", "drone")):
        assert planefacts.shape_of(None, category, 0) == shape, category
        assert planefacts.shape_of("ZZZZ", category, 0) == shape, category      # a type not in the table
    assert planefacts.shape_of(None, " a1 ", 0) == "prop1"
    # No information, a parachutist, the reserved one, a space vehicle: nothing.
    for category in ("", "A0", "B0", "B3", "B5", "B7", "C1", None, 7):
        assert planefacts.shape_of(None, category, 0) is None, category


def test_the_class_gives_a_shape_when_neither_type_nor_category_does():
    assert [planefacts.shape_of(None, "", cls) for cls in range(6)] == [
        None, "jet2", "prop1", "helicopter", None, "rearjet"]
    # A military plane is a fighter only when it says so (A6); else it is not known.
    assert planefacts.shape_of(None, "A6", 4) == "fighter"
    assert planefacts.shape_of(None, "", 4) is None and planefacts.shape_of("ZZZZ", "A0", 4) is None
    # The category comes before the class: a "light" plane that says A3 is drawn as a jet.
    assert planefacts.shape_of(None, "A3", 2) == "jet2"


def test_a_business_jet_without_its_type_is_not_drawn_as_a_turboprop():
    # Class 5 is only known from the type table, so it beats the vague A2 guess
    # (the made-up fleet drops the type of 3 in 100 planes but keeps class 5 and A2).
    assert planefacts.shape_of(None, "A2", 5) == "rearjet"
    assert planefacts.shape_of("ZZZZ", "A2", 5) == "rearjet"
    assert planefacts.shape_of(None, "", 5) == "rearjet"
    # Its type still wins when there is one, and other classes still ask the category first.
    assert planefacts.shape_of("C25A", "A2", 5) == planefacts.TYPE_SHAPES["C25A"]
    assert planefacts.shape_of(None, "A2", 2) == "turboprop2"


def test_no_made_up_business_jet_is_drawn_with_propellers():
    dropped = 0
    for address in (f"{n:06x}" for n in range(0x100000, 0x100000 + 3000)):
        facts = fake.plane_filter_facts(address, 5, "QXABC", "CL35")
        dropped += facts[1] is None
        assert facts[4] == "rearjet", (address, facts)
    assert dropped > 20                    # some of them did lose their type code


def test_a_register_that_says_light_is_not_believed_against_a_large_plane():
    # As classify(): a type the table calls light or a helicopter, from a plane that says it is large.
    assert planefacts.shape_of("C172", "A3", 2) == "jet2"
    assert planefacts.shape_of("EC35", "A5", 3) == "widebody"
    assert planefacts.shape_of("C172", "A1", 2) == "prop1"
    assert planefacts.shape_of("C172", "A2", 2) == "prop1"                      # small is not large
    # Any other type is believed, whatever the category: an A320 that says A5 is still a twin jet.
    assert planefacts.shape_of("A320", "A5", 1) == "jet2"
    assert planefacts.shape_of("C30J", "A5", 4) == "turboprop4"


# ---------------------------------------------------------------- the feed and the wire

def test_the_feed_appends_the_shape_last():
    base = {"hex": "4ca123", "lat": 53.4, "lon": -6.3, "gs": 300.0, "track": 90.0, "alt_baro": 20000}
    item = to_item({**base, "flight": "EIN12A", "t": "A20N", "category": "A3"}, T0)
    check_item(item)
    assert len(item) == PLANE_ITEM_LENGTH and item[I_PLANE_SHAPE] == "jet2" and item[:16][-1] == "airliner"
    assert to_item({**base, "category": "A7"}, T0)[I_PLANE_SHAPE] == "helicopter"
    assert to_item({**base, "t": "B744", "category": "A5"}, T0)[I_PLANE_SHAPE] == "jet4"
    assert to_item({**base, "t": "C172", "category": "A5"}, T0)[I_PLANE_SHAPE] == "widebody"   # register wrong
    assert to_item(base, T0)[I_PLANE_SHAPE] is None
    # On the military list or flagged: the type's shape all the same; a fighter only when it says A6.
    assert to_item({**base, "t": "C30J"}, T0, military=True)[I_PLANE_SHAPE] == "turboprop4"
    assert to_item({**base, "dbFlags": 1}, T0)[I_PLANE_SHAPE] is None
    assert to_item({**base, "dbFlags": 1, "category": "A6"}, T0)[I_PLANE_SHAPE] == "fighter"


async def test_a_shape_that_changes_alone_is_sent_again():
    source = AdsbFi(World())
    now = time.time()
    raw = {"hex": "4ca123", "lat": 53.4, "lon": -6.3, "seen_pos": 0.0, "alt_baro": 5000, "gs": 200.0,
           "track": 90.0, "category": "A3"}
    source._take([raw], 60.0, False, now)
    source.world.drain()
    # The same position report again, now heavy: class, kind and every fact the same, the shape not.
    source._take([{**raw, "category": "A5"}], 60.0, False, now)
    items, _ = source.world.drain()
    assert len(items) == 1 and items[0][I_PLANE_SHAPE] == "widebody" and items[0][I_PLANE_KIND] == "airliner"
    # Nothing new at all: nothing sent.
    source._take([{**raw, "category": "A5"}], 60.0, False, now)
    assert source.world.drain() == ([], [])


# ---------------------------------------------------------------- the world's rules

def test_the_world_fills_out_keeps_and_lends_the_shape():
    world = World()
    # From a source older than the shape (16 positions): filled out with null.
    world.update("a", [plane(shape=...)])
    assert len(world.items["p:4ca123"]) == PLANE_ITEM_LENGTH and world.items["p:4ca123"][I_PLANE_SHAPE] is None
    # An old one of 12: five nulls.
    world.update("a", [plane("p:4ca124", facts=(), shape=...)])
    assert world.items["p:4ca124"][ITEM_LENGTH:] == [None] * 5
    # Known, then a report that says nothing: kept. What a later report says wins.
    world.update("a", [plane(ts=110.0, shape="jet2")])
    world.update("a", [plane(ts=120.0, lat=1.1, shape=None)])
    assert world.items["p:4ca123"][I_PLANE_SHAPE] == "jet2"
    world.update("a", [plane(ts=130.0, lat=1.2, shape="widebody")])
    assert world.items["p:4ca123"][I_PLANE_SHAPE] == "widebody"
    # A dropped report (another source, not 30 s newer) still gives a shape the held plane lacks.
    world.update("x", [plane("p:a00001", ts=100.0)])
    world.drain()
    world.update("y", [plane("p:a00001", ts=105.0, lat=1.5, shape="turboprop2")])
    held = world.items["p:a00001"]
    assert world.owner("p:a00001") == "x" and held[2] == 1.0 and held[I_PLANE_SHAPE] == "turboprop2"
    assert world.drain()[0] == [held]
    # ... but never replaces one known.
    world.update("y", [plane("p:a00001", ts=106.0, lat=1.6, shape="jet4")])
    assert world.drain() == ([], []) and world.items["p:a00001"][I_PLANE_SHAPE] == "turboprop2"
    world.update("y", [plane("p:a00001", ts=100.0 + TAKEOVER_SECONDS, lat=2.0, shape=None)])
    assert world.items["p:a00001"][I_PLANE_SHAPE] == "turboprop2"
    # A ship's ITEM stays at 16.
    world.update("a", [["s:1", 0, 1.0, 2.0, 10.0, 90.0, 100.0, 90.0, 7, "SHIP", 100, None]])
    assert len(world.items["s:1"]) == SHIP_ITEM_LENGTH


# ---------------------------------------------------------------- --source fake

def test_the_made_up_flight_line_has_one_parked_plane_of_every_shape():
    fleet = PlaneFleet(1, T0)
    items = {item[0]: item for item in fleet.step(T0)[0]}
    assert len(items) == PLANE_COUNT and all(oid in items for oid in FLIGHT_LINE_IDS)
    line = [items[oid] for oid in FLIGHT_LINE_IDS]
    assert [item[I_PLANE_SHAPE] for item in line] == [*SHAPES, None]
    assert [item[9] for item in line] == [f"QXSH{letter}" for letter in "ABCDEFGHIJKLMN"]
    for n, item in enumerate(line):
        check_item(item)
        # Parked: still, on the ground, pointing to 045, with no course.
        assert item[4] == 0.0 and item[11] == 0 and item[5] is None and item[7] == FLIGHT_LINE_HEADING
        row, place = divmod(n, 7)
        assert abs(distance_nm(FLIGHT_LINE_AT, (item[2], item[3])) * 1852
                   - 300 * (row ** 2 + place ** 2) ** 0.5) < 5, item[0]
    assert line[-1][I_TYPE_CODE] is None and line[-1][8] == 0 and line[-1][10] is None   # the generic plane
    assert line[11][I_TYPE_CODE] == "BALL" and line[11][10] is None                       # no wingspan
    # Later steps keep them where they are.
    later = {item[0]: item for item in fleet.step(T0 + 60)[0]}
    for oid in FLIGHT_LINE_IDS:
        if oid in later:
            assert later[oid][2:4] == items[oid][2:4]


def test_the_made_up_planes_fly_a_spread_of_types():
    fleet = PlaneFleet(1, T0)
    items = [item for item in fleet.step(T0)[0] if item[0] not in FLIGHT_LINE_IDS]
    shapes = Counter(item[I_PLANE_SHAPE] for item in items)
    for shape in ("jet4", "widebody", "jet2", "rearjet", "turboprop2", "prop1", "twinprop"):
        assert shapes[shape] > 5, (shape, shapes)
    # The turboprop airliners are short-haul ones, among the airliners.
    assert all(item[8] == 1 for item in items if item[I_PLANE_SHAPE] == "turboprop2" and item[I_TYPE_CODE]
               in ("AT76", "DH8D"))


async def test_the_object_route_names_the_shape(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"ships": True, "planes": True})
    await until(lambda: FLIGHT_LINE_IDS[-1] in client.engine.world.items
                and "s:200000001" in client.engine.world.items)
    jumbo = await (await client.get(f"/api/object/{FLIGHT_LINE_IDS[0]}")).json()
    assert jumbo["shape"] == "jet4" and dict(jumbo["fields"])["Type"] == "Airbus A380-800 (A388)"
    generic = await (await client.get(f"/api/object/{FLIGHT_LINE_IDS[-1]}")).json()
    rows = dict(generic["fields"])
    assert generic["shape"] is None and "Type" not in rows and "Wingspan" not in rows
    assert rows["Operator"] == "Flight line (made-up)" and rows["Altitude"] == "0 ft"
    ship = await (await client.get("/api/object/s:200000001")).json()
    assert ship["shape"] is None


# ---------------------------------------------------------------- the message size

def test_the_shape_adds_little_to_the_whole_picture():
    """Measured, printed (run with -s), and held within bounds."""
    class Fleet10k(PlaneFleet):
        count = 10_000
    items = Fleet10k(1, T0).step(T0)[0]

    def size(plane_items):
        return len(json.dumps({"t": "upd", "now": T0, "items": plane_items}, separators=(",", ":")))
    before, after = size([item[:16] for item in items]), size(items)
    growth = (after - before) / len(items)
    print(f"\nwhole-picture upd, 10,000 made-up planes: 16 fields {before:,} bytes, 17 fields {after:,} bytes: "
          f"+{growth:.1f} bytes a plane, +{(after / before - 1) * 100:.1f}%")
    assert 5 < growth <= 12 and after < 1_600_000
