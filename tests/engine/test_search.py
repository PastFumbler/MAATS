"""The search's rules without the engine: normalising, the shapes of a remote
lookup, the ranking, the index and how fast it is (docs/ARCHITECTURE.md,
"Search"). Every ship and plane here is made up: names from a small list of
invented words, MMSI numbers starting 200 (given to no country), IMO
numbers starting 1, addresses that no register holds.
"""

import asyncio
import random
import statistics
import time

import pytest

from engine.protocol import KIND_PLANE, KIND_SHIP
from engine.search import (REBUILD_MIN_SECONDS, REBUILD_SECONDS, Search, lookup_shape, make_entry, normalise,
                           rank)
from engine.world import World


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Facts:
    """A stand-in source that holds facts and offers (or not) a lookup."""

    def __init__(self, source_id, kind, facts=None, lookup=None):
        self.id, self.kind, self.state = source_id, kind, "live"
        self.known = facts or {}
        self.offers_lookup = lookup is not None
        self._lookup = lookup
        self.asked: list[tuple[str, str]] = []

    def facts(self, object_id):
        return dict(self.known.get(object_id, {}))

    async def lookup(self, by, value):
        self.asked.append((by, value))
        return await self._lookup(by, value)


def ship(mmsi, name, lat=10.0, lon=20.0, cls=1, ts=None):
    return [f"s:{mmsi}", KIND_SHIP, lat, lon, 0.0, None, ts or time.time(), None, cls, name, 100, None]


def plane(address, name, lat=60.0, lon=25.0, cls=1, ts=None):
    return [f"p:{address}", KIND_PLANE, lat, lon, 400.0, 90.0, ts or time.time(), None, cls, name, 35.0, 30000]


def setup(ships=(), planes=(), ship_facts=None, plane_facts=None, lookup=None, layers=None):
    world = World()
    ships_source = Facts("test-ships", "ships", ship_facts)
    planes_source = Facts("test-planes", "planes", plane_facts, lookup)
    world.update("test-ships", [list(item) for item in ships])
    world.update("test-planes", [list(item) for item in planes])
    clock = Clock()
    search = Search(world, [ships_source, planes_source],
                    layers if layers is not None else {"ships": True, "planes": True}, clock=clock)
    return search, world, clock, planes_source


# ----------------------------------------------------------------- normalising

@pytest.mark.parametrize("text, key", [
    ("St. Test-Éclair", "STTESTECLAIR"), ("qx-tbb", "QXTBB"), ("  silver   test ", "SILVERTEST"),
    ("BRL 9001", "BRL9001"), ("Ñandú Ünïcode", "NANDUUNICODE"), ("Straße", "STRASSE"),
    ("1111117", "1111117"), ("", ""), ("!!", ""), (None, ""), ("ΑΘΗΝΑ", ""),
])
def test_normalising(text, key):
    assert normalise(text) == key


# -------------------------------------------------------- the lookup shapes

@pytest.mark.parametrize("query, shape", [
    ("QX-FAR", ("registration", "QX-FAR")), ("qx-far", ("registration", "QX-FAR")),
    ("OH-ABC", ("registration", "OH-ABC")), ("N12345", ("registration", "N12345")),
    ("n123ab", ("registration", "N123AB")), ("BRL9001", ("callsign", "BRL9001")),
    ("brl 9001", ("callsign", "BRL9001")), ("ACA123", ("callsign", "ACA123")),
    ("000b09", ("hex", "000b09")), ("4CA123", ("hex", "4ca123")), ("ABCDEF", ("hex", "abcdef")),
    ("QX7TW", ("callsign", "QX7TW")), ("G2ABC", ("callsign", "G2ABC")),
    ("NORDIC", None), ("silver test", None), ("1111117", None), ("200000001", None), ("AB", None),
    ("QX-TOOLONG1", None), ("ABCDEFGHIJ1", None), ("IMO 1234", None), ("imo1234", None),
    ("MMSI 123456", None),
])
def test_the_shape_of_a_remote_lookup(query, shape):
    assert lookup_shape(query) == shape


# --------------------------------------------------------------------- ranking

def test_the_four_groups():
    entry = make_entry("s:200000001", ship(200000001, "SILVER TESTWAVE"),
                       {"imo": "1111117", "callsign": "QX7TW", "flag": "Malta"})
    assert rank(entry, "1111117") == (0, "imo", 7)
    assert rank(entry, "200000001") == (0, "mmsi", 9)
    assert rank(entry, "SILVERTESTWAVE") == (1, "name", 14)
    assert rank(entry, "QX7TW") == (1, "callsign", 5)
    assert rank(entry, "SILVER") == (2, "name", 14)
    assert rank(entry, "QX7") == (2, "callsign", 5)
    assert rank(entry, "TESTWAVE") == (3, "name", 14)
    assert rank(entry, "1111") == (3, "imo", 7)                  # four digits: a number's start
    assert rank(entry, "2000") == (3, "mmsi", 9)
    assert rank(entry, "111") is None                            # three digits are not enough
    assert rank(entry, "0001") is None                           # ... and it must be the start
    assert rank(entry, "NORDIC") is None
    jet = make_entry("p:000b02", plane("000b02", "QXTBB"), {"callsign": "QXTBB", "registration": "QX-TBB"})
    assert rank(jet, "QXTBB") == (1, "callsign", 5)               # callsign before registration
    assert rank(jet, "000B02") == (0, "hex", 6)
    nameless = make_entry("p:000b03", plane("000b03", None), {"registration": "QX-TBC"})
    assert rank(nameless, "QXTBC") == (1, "registration", 5)


async def test_ranking_and_ties():
    ships = [ship(200000001, "SILVER TESTWAVE"), ship(200000003, "TESTWAVE PILOT"),
             ship(200000005, "TESTWAVE"), ship(200000006, None), ship(200000007, "AMBER TESTWAVES")]
    facts = {"s:200000001": {"imo": "1111117"}, "s:200000006": {"callsign": "TESTWAVE9"}}
    search, *_ = setup(ships, ship_facts=facts)
    answer = await search.answer("testwave")
    # In a group the shorter field first (TESTWAVE9 before TESTWAVE PILOT), then
    # the name A to Z (AMBER before SILVER, both fourteen letters).
    assert [(r["id"][-1], r["group"], r["match"]) for r in answer["results"]] == [
        ("5", 1, "name"), ("6", 2, "callsign"), ("3", 2, "name"), ("7", 3, "name"), ("1", 3, "name")]
    # Same group and same length: the name A to Z, the nameless last, then the id.
    ships = [ship(200000011, "TEST BETA"), ship(200000010, "TEST ALFA"), ship(200000012, None),
             ship(200000013, "TEST ALFA")]
    search, *_ = setup(ships, ship_facts={"s:200000012": {"callsign": "TESTZZZZ"}})
    answer = await search.answer("test")
    assert [r["id"] for r in answer["results"]] == ["s:200000010", "s:200000013", "s:200000011", "s:200000012"]


async def test_the_answer_of_a_ship_and_of_a_plane():
    now = time.time()
    search, *_ = setup(
        [ship(200000001, "SILVER TESTWAVE", 51.9, 4.2, ts=now - 40)],
        [plane("000b01", "BRL204", 60.3, 24.9, ts=now - 3)],
        ship_facts={"s:200000001": {"imo": "1111117", "callsign": "QX7TW", "flag": "Malta",
                                    "type": "General cargo ship", "registration": "not a ship's"}},
        plane_facts={"p:000b01": {"callsign": "BRL204", "registration": "QX-TBA",
                                  "type": "Airbus A320neo (A20N)", "operator": "Borealis Air", "imo": "x"}})
    answer = await search.answer("silver")
    assert set(answer) == {"q", "key", "now", "short", "ships", "planes", "results", "more", "remote",
                           "places", "position", "place_lists", "places_old"}   # the last four: "Place search"
    assert (answer["q"], answer["key"], answer["short"], answer["more"], answer["remote"]) == (
        "silver", "SILVER", False, False, None)
    result = answer["results"][0]
    assert result == {
        "id": "s:200000001", "kind": 0, "cls": 1, "name": "SILVER TESTWAVE", "match": "name", "group": 2,
        "imo": "1111117", "mmsi": "200000001", "callsign": "QX7TW", "flag": "Malta", "registration": None,
        "hex": None, "type": "General cargo ship", "operator": None, "lat": 51.9, "lon": 4.2,
        "ts": pytest.approx(now - 40), "near": result["near"], "near_km": result["near_km"], "from": "held",
        "ship_facts": [None, 0, None, None],      # a 12-position ITEM, filled out by the world
        "plane_facts": None}                      # a ship's ("Plane filters")
    assert result["near"] == "Port of Rotterdam" and 0 < result["near_km"] < 100
    jet = (await search.answer("QX-TBA"))["results"][0]
    assert {key: jet[key] for key in ("id", "kind", "name", "match", "group", "imo", "mmsi", "flag",
                                      "callsign", "registration", "hex", "type", "operator", "from")} == {
        "id": "p:000b01", "kind": 1, "name": "BRL204", "match": "registration", "group": 1, "imo": None,
        "mmsi": None, "flag": None, "callsign": "BRL204", "registration": "QX-TBA", "hex": "000b01",
        "type": "Airbus A320neo (A20N)", "operator": "Borealis Air", "from": "held"}
    assert jet["ship_facts"] is None
    # A plane's four facts as the world holds them (a 12-position ITEM filled out: each null), and its altitude.
    assert jet["plane_facts"] == [None, None, None, None, 30000]
    far = await search.answer("BRL204")
    assert far["results"][0]["near"] is not None              # Helsinki Vantaa is a cargo airport nearby


async def test_short_queries_off_layers_and_the_limit():
    ships = [ship(200000100 + n, f"TESTER {n:03d}") for n in range(60)]
    search, world, clock, _ = setup(ships, [plane("000b01", "TESTER9")])
    answer = await search.answer(" t- ")
    assert (answer["short"], answer["results"], answer["remote"], answer["key"]) == (True, [], None, "T")
    answer = await search.answer("tester", limit=5)
    assert len(answer["results"]) == 5 and answer["more"] is True
    answer = await search.answer("tester", limit=50)
    assert len(answer["results"]) == 50 and answer["more"] is True
    search.layers.update(ships=False)
    answer = await search.answer("tester")
    assert answer["ships"] == "off" and [r["id"] for r in answer["results"]] == ["p:000b01"]
    search.layers.update(planes=False)
    answer = await search.answer("tester")
    assert (answer["ships"], answer["planes"], answer["results"]) == ("off", "off", [])


async def test_the_index_is_made_again_at_most_every_five_seconds():
    search, world, clock, _ = setup([ship(200000001, "SILVER TESTWAVE")])
    assert [r["id"] for r in (await search.answer("testwave"))["results"]] == ["s:200000001"]
    assert search.builds == 1
    # As if making it had taken a quarter of a second (15,000 ships or more): the gap is
    # 20 times that, and never more than 5 seconds.
    search.last_build_seconds = 0.25
    assert search.gap() == REBUILD_SECONDS
    world.update("test-ships", [ship(200000002, "NORTHERN TESTWAVE")])
    clock.now += REBUILD_SECONDS - 0.1
    assert len((await search.answer("testwave"))["results"]) == 1      # not yet
    clock.now += 0.2
    assert len((await search.answer("testwave"))["results"]) == 2
    assert search.builds == 2
    clock.now += 60
    await search.answer("testwave")
    assert search.builds == 2                                           # nothing changed: not made again
    # A ship that left meanwhile is not answered (positions come from the world).
    world.remove("test-ships", ["s:200000001"])
    assert [r["id"] for r in (await search.answer("testwave"))["results"]] == ["s:200000002"]


async def test_a_quick_index_is_made_again_sooner_and_at_once_after_a_layer_switch():
    """BUILT SO: with few objects the gap is half a second; a layer switched
    makes it again at once (the window found nothing for 5 s after Ships went on)."""
    search, world, clock, _ = setup([ship(200000001, "SILVER TESTWAVE")])
    await search.answer("testwave")
    search.last_build_seconds = 0.001                                   # a tiny world
    assert search.gap() == REBUILD_MIN_SECONDS
    world.update("test-ships", [ship(200000002, "NORTHERN TESTWAVE")])
    clock.now += REBUILD_MIN_SECONDS - 0.1
    assert len((await search.answer("testwave"))["results"]) == 1      # not yet
    clock.now += 0.2
    assert len((await search.answer("testwave"))["results"]) == 2
    # A big world, and Ships switched off and on again: no wait at all.
    search.last_build_seconds = 1.0
    search.layers.update(ships=False)
    world.remove("test-ships", ["s:200000001", "s:200000002"])
    assert (await search.answer("testwave"))["results"] == []
    search.layers.update(ships=True)
    world.update("test-ships", [ship(200000003, "TESTWAVE PILOT")])
    builds = search.builds
    assert [r["id"] for r in (await search.answer("testwave"))["results"]] == ["s:200000003"]
    assert search.builds == builds + 1
    # ... but only once: the next change waits for the gap again.
    search.last_build_seconds = 1.0
    world.update("test-ships", [ship(200000004, "TESTWAVE FOUR")])
    assert len((await search.answer("testwave"))["results"]) == 1


async def test_a_second_source_fills_in_what_the_first_lacks():
    world = World()
    first = Facts("first", "ships", {"s:200000001": {"callsign": "QX7TW"}})
    second = Facts("second", "ships", {"s:200000001": {"callsign": "OTHER", "imo": "1111117"}})
    off = Facts("off", "ships", {"s:200000001": {"flag": "Malta"}})
    off.state = "off"
    world.update("first", [ship(200000001, "SILVER TESTWAVE")])
    search = Search(world, [first, second, off], {"ships": True, "planes": False})
    result = (await search.answer("1111117"))["results"][0]
    assert (result["callsign"], result["imo"], result["flag"], result["group"]) == ("QX7TW", "1111117", None, 0)


async def test_a_source_that_fails_does_not_stop_the_search():
    class Broken(Facts):
        def facts(self, object_id):
            raise RuntimeError("made-up trouble")
    world = World()
    world.update("broken", [ship(200000001, "SILVER TESTWAVE")])
    search = Search(world, [Broken("broken", "ships")], {"ships": True, "planes": False})
    assert (await search.answer("silver"))["results"][0]["callsign"] is None


@pytest.mark.parametrize("query, field", [
    ("1111117", "imo"), ("IMO 1111117", "imo"), ("imo1111117", "imo"), ("IMO: 1111117", "imo"),
    ("Imo-1111117", "imo"), ("200000001", "mmsi"), ("MMSI 200000001", "mmsi"), ("mmsi:200000001", "mmsi"),
])
async def test_a_ship_number_written_with_its_word(query, field):
    """REVIEWED: "IMO 1111117" (as the result rows show it) found nothing; only the bare digits did."""
    search, *_ = setup([ship(200000001, "SILVER TESTWAVE")], [plane("000b01", "IMO1111")],
                       ship_facts={"s:200000001": {"imo": "1111117"}})
    answer = await search.answer(query)
    assert [(r["id"], r["group"], r["match"]) for r in answer["results"]] == [("s:200000001", 0, field)]
    assert answer["remote"] is None


async def test_the_word_alone_or_with_letters_is_searched_as_typed():
    search, *_ = setup([ship(200000001, "IMO TESTER"), ship(200000002, "MMSI BAY")])
    assert [r["id"] for r in (await search.answer("IMO"))["results"]] == ["s:200000001"]
    assert [r["id"] for r in (await search.answer("imo tes"))["results"]] == ["s:200000001"]
    assert [r["id"] for r in (await search.answer("mmsi b"))["results"]] == ["s:200000002"]
    assert (await search.answer("IMO 1"))["short"] is True          # one digit is too short


async def test_an_imo_with_a_wrong_check_digit_is_no_imo():
    """REVIEWED: placeholders such as 9999999 were shown as an IMO and matched first."""
    search, *_ = setup([ship(200000001, "SILVER TESTWAVE"), ship(200000002, "NORTHERN TESTWAVE")],
                       ship_facts={"s:200000001": {"imo": "1111117"}, "s:200000002": {"imo": "9999999"}})
    assert [r["id"] for r in (await search.answer("9999999"))["results"]] == []
    answer = await search.answer("testwave")
    assert {r["id"]: r["imo"] for r in answer["results"]} == {"s:200000001": "1111117", "s:200000002": None}
    assert make_entry("s:200000003", ship(200000003, "X"), {"imo": "1111118"}).imo == ""


async def test_adsb_fi_is_not_asked_when_what_is_held_already_answers():
    """REVIEWED: "EXS44" asked adsb.fi while EXS44UW was listed, and the first
    six digits of an MMSI were sent as an ICAO address."""
    async def lookup(by, value):
        return []
    search, world, clock, source = setup(
        [ship(932148001, "SILVER TESTWAVE"), ship(200000002, "NORTHERN TESTER")],
        [plane("4ca1b2", "EXS44UW"), plane("000b02", None)],
        ship_facts={"s:200000002": {"callsign": "V7AB3", "imo": "1111117"}},
        plane_facts={"p:4ca1b2": {"callsign": "EXS44UW", "registration": "QX-HLY"},
                     "p:000b02": {"registration": "N123AB"}}, lookup=lookup)
    for typed in ("EXS44", "EXS44UW", "exs 44", "QX-HL", "QX-HLY", "N123", "N123AB", "4CA1B2",
                  "V7AB3", "932148", "111111"):
        answer = await search.answer(typed, remote=True)
        assert answer["remote"] is None, typed
        assert answer["results"], typed
    assert source.asked == []
    # Something held only CONTAINS it, or nothing is held: asked as before.
    for typed, by in (("XS44U", "callsign"), ("EXS45", "callsign"), ("4CA1B3", "hex"), ("123456", "hex")):
        answer = await search.answer(typed)
        assert (answer["remote"] or {}).get("by") == by, typed


async def test_the_index_is_made_in_steps_letting_other_work_in(monkeypatch):
    """REVIEWED: made in one go, 15,000 to 30,000 ships held the engine up for 0.1 to 0.3 s."""
    import engine.search as search_module
    monkeypatch.setattr(search_module, "BUILD_STEP", 3)
    search, *_ = setup([ship(200000000 + n, f"TESTER {n}") for n in range(10)])
    ticks = 0
    stop = False

    async def other_work():
        nonlocal ticks
        while not stop:
            ticks += 1
            await asyncio.sleep(0)

    worker = asyncio.get_running_loop().create_task(other_work())
    await asyncio.sleep(0)
    before = ticks
    answer = await search.answer("tester")
    stop = True
    await worker
    assert len(answer["results"]) == 10 and search.builds == 1
    assert ticks - before >= 3          # 10 objects, 3 at a time: the other work ran in between
    # Two answers at once make it once.
    search.last_build_seconds, search._built_version, search._built_at = 0.0, -1, float("-inf")
    await asyncio.gather(search.answer("tester"), search.answer("tester 1"))
    assert search.builds == 2


# -------------------------------------------------- the remote rules (no engine)

async def test_the_remote_rules():
    found_world: list = []

    async def lookup(by, value):
        await asyncio.sleep(0.01)
        if value == "BRL9001":
            found_world[0].update("test-planes", [plane("000b09", "BRL9001", -30.0, -20.0)])
            return ["p:000b09"]
        if value == "FAIL1":
            return None
        return []

    search, world, clock, source = setup(planes=[plane("000b01", "BRL204")],
                                         plane_facts={"p:000b01": {"callsign": "BRL204"}}, lookup=lookup)
    found_world.append(world)
    # No remote=1: offered, nothing asked.
    answer = await search.answer("BRL9001")
    assert answer["remote"] == {"by": "callsign", "value": "BRL9001", "state": "offered"}
    assert source.asked == [] and answer["results"] == []
    # A plane held already matches: no lookup at all.
    assert (await search.answer("BRL204", remote=True))["remote"] is None
    # A query of no shape: none.
    assert (await search.answer("silver", remote=True))["remote"] is None
    # remote=1: asked once, found, in the results and the world.
    answer = await search.answer("BRL9001", remote=True)
    assert answer["remote"]["state"] == "found" and source.asked == [("callsign", "BRL9001")]
    assert [(r["id"], r["from"], r["group"]) for r in answer["results"]] == [("p:000b09", "remote", 1)]
    # Another lookup within 2 seconds: busy, nothing asked.
    clock.now += 1.0
    answer = await search.answer("QX-NONE", remote=True)
    assert answer["remote"] == {"by": "registration", "value": "QX-NONE", "state": "busy"}
    assert len(source.asked) == 1
    clock.now += 1.5
    answer = await search.answer("QX-NONE", remote=True)
    assert answer["remote"]["state"] == "none" and len(source.asked) == 2
    # Each answer is kept a minute: asked again, nobody is asked.
    clock.now += 30
    assert (await search.answer("QX-NONE", remote=True))["remote"]["state"] == "none"
    assert len(source.asked) == 2
    clock.now += 31
    assert (await search.answer("QX-NONE", remote=True))["remote"]["state"] == "none"
    assert len(source.asked) == 3
    # A failure is not kept.
    clock.now += 3
    assert (await search.answer("FAIL1", remote=True))["remote"]["state"] == "failed"
    clock.now += 3
    assert (await search.answer("FAIL1", remote=True))["remote"]["state"] == "failed"
    assert len(source.asked) == 5
    # With the Planes layer off: neither searched nor asked.
    search.layers.update(planes=False)
    clock.now += 3
    assert (await search.answer("ACA123", remote=True))["remote"] is None and len(source.asked) == 5


async def test_a_slow_lookup_is_waited_for_ten_seconds_at_most(monkeypatch):
    import engine.search as search_module
    monkeypatch.setattr(search_module, "REMOTE_WAIT_SECONDS", 0.2)
    release = asyncio.Event()

    async def lookup(by, value):
        await release.wait()
        return []

    search, world, clock, source = setup(lookup=lookup)
    answer = await search.answer("BRL9001", remote=True)
    assert answer["remote"]["state"] == "failed" and len(source.asked) == 1
    # The request goes on; its answer is kept for the next time.
    release.set()
    await asyncio.sleep(0.05)
    clock.now += 5
    assert (await search.answer("BRL9001", remote=True))["remote"]["state"] == "none"
    assert len(source.asked) == 1
    await search.close()


# ----------------------------------------------------------- how fast it is

_WORDS = ["TEST", "NORA", "VALO", "KESTO", "MERLA", "OSKU", "PIRTA", "RANTA", "SAVU", "TUULI", "ULPU",
          "VIRTA", "AALTO", "HELMI", "ILTA", "JOKI", "KARI", "LAINE", "MAININKI", "NIEMI", "ORAVA"]


def made_up_world(ships=15000, planes=2000, seed=7):
    rng = random.Random(seed)
    world, ship_facts, plane_facts = World(), {}, {}
    items = []
    for n in range(ships):
        mmsi = 200000000 + n
        name = " ".join(rng.choice(_WORDS) for _ in range(rng.choice((1, 2, 2, 3)))) + (
            f" {rng.randrange(1, 20)}" if rng.random() < 0.2 else "")
        items.append(ship(mmsi, name, rng.uniform(-60, 70), rng.uniform(-180, 180)))
        digits = f"1{rng.randrange(10 ** 5):05d}"
        check = sum(int(d) * w for d, w in zip(digits, range(7, 1, -1))) % 10
        ship_facts[f"s:{mmsi}"] = {"imo": digits + str(check), "callsign": f"QX{rng.randrange(10 ** 4):04d}",
                                   "flag": "Testland", "type": "Cargo ship"}
    world.update("test-ships", items)
    items = []
    for n in range(planes):
        address = f"000{n:03x}"
        callsign = f"QXA{rng.randrange(1, 9999)}"
        items.append(plane(address, callsign, rng.uniform(-60, 70), rng.uniform(-180, 180)))
        plane_facts[f"p:{address}"] = {"callsign": callsign, "registration": f"QX-{n:04d}",
                                       "type": "Made-up jet", "operator": "Test operator"}
    world.update("test-planes", items)
    return world, ship_facts, plane_facts


async def test_fifteen_thousand_ships_and_two_thousand_planes_are_searched_fast(capsys):
    world, ship_facts, plane_facts = made_up_world()
    search = Search(world, [Facts("test-ships", "ships", ship_facts), Facts("test-planes", "planes", plane_facts)],
                    {"ships": True, "planes": True})
    builds = []
    for _ in range(5):
        started = time.perf_counter()
        search.index(force=True)
        builds.append(time.perf_counter() - started)
    rng = random.Random(3)
    queries = ([rng.choice(_WORDS)[:n] for n in (2, 3, 4) for _ in range(30)]
               + [rng.choice(_WORDS) + " " + rng.choice(_WORDS) for _ in range(30)]
               + [str(200000000 + rng.randrange(15000)) for _ in range(20)]
               + [f"QX{rng.randrange(10 ** 4):04d}" for _ in range(20)]
               + [f"QX-{rng.randrange(2000):04d}" for _ in range(20)]
               + ["1" + str(rng.randrange(10 ** 3)) for _ in range(10)]
               + ["zzzz" for _ in range(10)])
    assert len(queries) == 200
    times = []
    for query in queries:
        started = time.perf_counter()
        answer = await search.answer(query, limit=20)
        times.append(time.perf_counter() - started)
        assert len(answer["results"]) <= 20
    times.sort()
    p95, median = times[int(0.95 * len(times)) - 1], statistics.median(times)
    with capsys.disabled():
        print(f"\n  search: index of 17,000 made in {statistics.median(builds) * 1000:.0f} ms "
              f"(slowest {max(builds) * 1000:.0f} ms); 200 searches: median {median * 1000:.1f} ms, "
              f"95 in 100 under {p95 * 1000:.1f} ms, slowest {times[-1] * 1000:.1f} ms")
    # The typical build is held to half a second; one slow build of the five is
    # allowed up to a second (a full run on a busy PC once took 0.61 s).
    assert statistics.median(builds) < 0.5
    assert max(builds) < 1.0
    assert p95 < 0.05
