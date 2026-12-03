"""Sinking ships (docs/ARCHITECTURE.md, "Sinking ships"): the word rules, the
ships' names in a headline, and where such an item stands on the map.

Every headline here is MADE UP, both the ones that must match and the traps
that must not; every ship name is invented. No network.
"""

import asyncio
import time

import pytest

from engine.news.base import NewsSource
from engine.news.model import NewsItem
from engine.news.places import is_area, place_of
from engine.news.sinking import is_sinking, ship_names
from engine.news.store import NewsStore
from engine.news.topics import press_severity, tags_of
from engine.protocol import KIND_SHIP
from engine.world import World

# ------------------------------------------------------------------ the words

MATCHES = [
    "Bulk carrier sinks off Malta, crew rescued",
    "Cargo ship 'Silver Testwave' taking on water",
    "MV Testmoor Grace capsized near the port",
    "Ferry listing heavily after collision",
    "Crew abandon ship in the Bay of Biscay",
    "Trawler foundered in heavy seas",
    "Tanker aground and breaking up",
    "Fishing boat went down off Crete",
    "Tug sunk in the Kiel Canal",
    "Container ship broke in two in a storm",
    "Crew abandoned the vessel after engine room fire",
    "Dredger takes on water off the coast",
    "Yacht capsizes in squall, two sailors missing",
    "Ro-ro listing dangerously in the strait",
    "Barge sank at its moorings overnight",
    "Coaster foundering in a gale, crew taken off by helicopter",
    "Ferry has gone down off the island",
    "SILVER TESTWAVE sinks after taking on water",
    "Bulk Carrier Sinks Off Malta",                       # every word with a capital
    "Seafarers rescued as boxship sinks",
    "Heavy list on tanker after cargo shifts",
    "Tanker sunk in missile attack",                      # an attack: a sinking too
]

TRAPS = [
    "Sinking freight rates squeeze owners",
    "Carrier sinks deal with rival",
    "Capsized plans for new terminal",
    "Ship sinks 10 % in value",
    "Shares in ferry operator sink",
    "Submarine cable cut near the strait",
    "Unsinkable demand for boxships",
    "Sinking fund for new tonnage",
    "Rates going down for tankers",
    "Stock listing for tanker owner",
    "Founders of tanker firm meet",
    "Owners abandon plans for ship order",
    "Tanker ran aground off Malta",
    "Threat to sink ships in the strait",
    "Tanker stocks sank on Monday",
    "Ferry operator profits sink 20 per cent",
    "Bulk carrier rates sink to two-year low",
    "Container ship orders sinking fast as demand slumps",
    "Sinkhole swallows car near ferry terminal",
    "Tanker shares sank 5% after earnings",
    "Houthis vow to see more ships sunk",
    "Boxship values sunk by weak market",
    "Ship listing on the stock exchange delayed",
    "Prices going down at the port",
    "Rescue drill: crew practise abandon-ship routine",   # a hyphenated word is another word
    "Index sinks as tanker demand cools",
]


@pytest.mark.parametrize("headline", MATCHES)
def test_a_sinking_is_seen(headline):
    assert is_sinking(headline)


@pytest.mark.parametrize("headline", TRAPS)
def test_a_trap_is_not_a_sinking(headline):
    assert not is_sinking(headline)


# REVIEWED: the reviewers' made-up sets, kept as a lasting measure. Before the
# fix, 8 of 33 traps were tagged (each one a banner that stays until closed)
# and 4 of 33 sinkings were missed; now none of either.
REVIEW_SINKINGS = [
    "Bulk carrier Testmoor Spirit sinks off Madeira, 18 crew rescued",
    "Ferry capsized near Testport island, dozens missing",
    "Cargo ship taking on water in the Bay of Testland",
    "MV Quillon Bay listing heavily after cargo shift",
    "Crew abandon ship as fire spreads on tanker",
    "Fishing boat foundered in storm, two dead",
    "Tug sank in harbour after collision with barge",
    "Coastguard: vessel aground and breaking up on reef",
    "Container ship broke in two off the Testland coast",
    "Trawler went down in heavy seas, no survivors",
    "Dhow sinking in Gulf of Testland, navy responds",
    "Yacht capsizes during regatta; sailors saved",
    "Freighter 'Amber Testwave' sinks after explosion",
    "Crew abandoned the vessel after engine room flooding",
    "Ro-ro vessel takes on water and lists, passengers evacuated",
    "Ship sank in minutes, survivor says",
    "Barge goes down in river, crew rescued",
    "Tanker crew abandoned ship after a missile strike",
    "Small cargo vessel capsizing off Testcape, rescuers say",
    "Navy: sunk freighter found at 3,000 metres",
    "Migrant boat overturns off Testland, 40 missing",
    "Cargo ship lost with all hands in typhoon",
    "Ferry partially submerged after hitting rocks",
    "Bulk carrier ran aground and is breaking up, salvors say",
    "Tanker is sinking after explosion, crew evacuated",
    "Cargo ship sinks off Crete, crew rescued",
    "MV Quillon Testa taking on water in Red Sea",
    "Tanker listing heavily after collision",
    "Crew abandoned ship after engine-room fire",
    "Bulk carrier ran aground and breaking up off coast",
    "Fishing boat capsized near harbour, three missing",
    "Ferry went down in storm",
    "Vessel foundered in heavy seas",
    "Cargo ship sinks in Red Sea after attack",            # "red" alone is a sea, not money
    "Ferry sinks in a 2026 storm, crew rescued",          # a year alone is not history
]
REVIEW_TRAPS = [
    "Sinking freight rates squeeze tanker owners",
    "Shipping giant sinks deal for rival",
    "Capsized plans: port expansion shelved",
    "Ship sinks 10 % in value after downgrade",
    "Submarine cable repair ship sails from Testport",
    "The unsinkable boxship market",
    "Tanker stocks sank on Monday",
    "Container ship rates sinking as demand falls",
    "Ferry operator sinks into the red",
    "Crew morale sinks as pay talks stall",
    "Shipowner's hopes sink as charter collapses",
    "Ships sinking into debt, analysts warn",
    "Boat show attendance sinks to record low",
    "Ferry company shares capsized after profit warning",
    "Crew change crisis: seafarers' hopes sunk again",
    "Shipyard sinks millions into new dock",
    "Tanker owners sink money into scrubbers",
    "Sailors' union says talks have foundered",
    "Vessel sharing talks founder over price",
    "Rebels vow to see ships sunk in the strait",
    "Abandoned ship becomes a tourist attraction in Testport",
    "Ghost ship: abandoned ship drifts ashore after 2 years",
    "'Titanic' musical sinks at the box office",
    "Shipbroker sinks to new low in market share fight",
    "Boat race: favourite crew sinks rivals in final",
    "Ship of fools: government plan sinks without trace",
    "Tug of war over port fees sinks negotiations",
    "Sunk cost fallacy haunts container ship orders",
    "Shipping stocks sink as tanker demand slows",
    "Ferry operator's hopes sunk by strike",
    "Crew morale sinking at troubled port",
    "Container ship orders capsized by tariffs",
    "Navy test-fires missile that can sink ships",
    "Sinking Tide: shipbuilder's profit falls",
    "Unsinkable: why the ferry firm survived",
    "Yacht maker's shares sank on Monday",
    "Boat show attendance sank this year",
    "Film review: the ship that sank the box office",
    "Titanic exhibition: the ship that sank in 1912 comes to town",
    "Museum marks the 1998 sinking of the ferry Testholm",
    "Submarine cable cut near ferry route",
    "Court overturned the ban on ferries at night",
]


def test_the_reviewed_headlines_precision_and_recall(capsys):
    found = [headline for headline in REVIEW_SINKINGS if is_sinking(headline)]
    wrong = [headline for headline in REVIEW_TRAPS if is_sinking(headline)]
    with capsys.disabled():
        print(f"\n  sinking words: {len(found)} of {len(REVIEW_SINKINGS)} sinkings found, "
              f"{len(wrong)} of {len(REVIEW_TRAPS)} traps tagged")
    assert wrong == []
    assert found == REVIEW_SINKINGS


@pytest.mark.parametrize("title, text, sinking", [
    ("NAVAREA IV 1234/26", "TESTLAND COAST. DANGEROUS WRECK, VESSEL SUNK IN 12-34.5N 045-12.3W. "
     "MARKED BY LIGHTED BUOY.", False),
    ("HYDROPAC 999/26", "TEST SEA. WRECK OF SUNK VESSEL LOCATED 10-00N 120-00E. MARINERS ADVISED TO KEEP "
     "CLEAR 1 MILE.", False),
    ("HYDROLANT 77/26", "TESTLAND. VESSEL SANK IN 1998 AT 40-00N 010-00W, WRECK REMAINS. DEPTH OVER WRECK "
     "12 METERS.", False),
    ("NAVAREA XII 55/26", "TEST BAY. SUNKEN BARGE IN 34-00N 120-00W. CANCEL THIS MSG 301200Z DEC 26.", False),
    ("HYDROPAC 1/26", "TEST STRAIT. FISHING VESSEL SINKING IN 05-00N 100-00E, ALL SHIPS REQUESTED TO KEEP "
     "SHARP LOOKOUT.", True),
    ("NAVAREA I 12/26", "TEST CHANNEL. TUG AND TOW CAPSIZED; DERELICT HULL ADRIFT IN 50-00N 001-00W.", True),
])
def test_official_notices_of_old_wrecks_are_no_sinking(title, text, sinking):
    """REVIEWED: made-up NGA-style notices of standing wrecks became sinking
    banners and magenta markers."""
    item = NewsItem(kind="alert", source_id="alerts-test", source="Test alerts", key=title, title=title,
                    published=1.0, tags=["navigation"], severity=1, text=text)
    assert item.sinking is sinking
    assert is_sinking(title, text, official=True) is sinking


def test_a_press_headline_gets_the_tag_accident_and_a_warning():
    tags = tags_of("Bulk carrier sinks off Malta, crew rescued")
    assert tags[0] == "sinking" and "accident" in tags and press_severity(tags, "x") == 2
    attack = tags_of("Tanker sunk in missile attack")
    assert "sinking" in attack and "security" in attack     # (the older accident words tag "sunk" too)
    attacked = NewsItem(kind="press", source_id="press-test", source="Example", key="k", title="Tanker sunk",
                        published=1.0, tags=["sinking", "security"])
    assert attacked.tags == ["sinking", "security"]        # sinking adds no accident to an attack
    assert "sinking" not in tags_of("Sinking freight rates squeeze owners")
    item = NewsItem(kind="press", source_id="press-test", source="Example", key="k", title="Ferry capsized",
                    published=1.0, tags=["sinking"], severity=0)
    assert item.tags == ["sinking", "accident"] and item.severity == 2 and item.sinking


def test_an_official_item_by_its_title_or_the_start_of_its_text():
    def official(title, text):
        return NewsItem(kind="alert", source_id="alerts-test", source="Test alerts", key=title, title=title,
                        published=1.0, tags=["weather"], severity=1, text=text)
    by_title = official("Navigation warning: vessel reported sinking south of Crete", "Keep clear.")
    assert by_title.tags == ["sinking", "weather"] and by_title.severity == 2
    by_text = official("Navigation warning 123", "Made-up text. A fishing vessel capsized 20 miles west "
                       "of the cape. Ships are asked to keep a lookout.")
    assert "sinking" in by_text.tags
    too_far = official("Navigation warning 124", "Made-up text. " + "Keep clear of the area. " * 25
                       + "A fishing vessel capsized.")
    assert "sinking" not in too_far.tags                # only the first 500 characters count
    severe = official("Severe warning: ferry sinking in the storm", "Made-up.")
    severe.severity = 3
    assert NewsItem(**{**severe.__dict__, "id": ""}).severity == 3   # a higher severity of its own stays
    chokepoint = NewsItem(kind="chokepoint", source_id="c", source="c", key="c", title="Tug sinks",
                          published=1.0, tags=["chokepoint"])
    assert "sinking" not in chokepoint.tags


# ---------------------------------------------------------- the ships' names

@pytest.mark.parametrize("headline, names", [
    ("Cargo ship 'Silver Testwave' taking on water", ["Silver Testwave"]),
    ("Cargo ship “Silver Testwave” taking on water", ["Silver Testwave"]),
    ('Cargo ship "SILVER TESTWAVE" taking on water', ["SILVER TESTWAVE"]),
    ("MV Testmoor Grace capsized near the port", ["Testmoor Grace"]),
    ("M/T Northern Tester sinks", ["Northern Tester"]),
    ("tanker Northern Tester sinks in the strait", ["Northern Tester"]),
    ("Tanker Northern Tester Sinks In The Strait", []),     # every word capitalised: no guessing
    ("Coast guard reaches SILVER TESTWAVE as she lists", ["SILVER TESTWAVE"]),
    ("SILVER TESTWAVE SINKS OFF FRANCE", []),             # all capitals: no guessing
    ("Owners' plans for new ships", []),
    ("US and UK ships help", []),
    ("Ferry sinks off Crete", []),
    ("BREAKING NEWS: ship sinks in the Black Sea", []),     # a label at the start, not a name
])
def test_ships_names_in_a_headline(headline, names):
    assert ship_names(headline) == names


# ------------------------------------------------------------ the placement

START = 1_796_000_000.0


class Quiet(NewsSource):
    id, label, kind, keeps = "press-test", "Example Shipping Daily", "press", "add"
    link_hosts = ("news.example.com",)

    def __init__(self):
        super().__init__()
        self.answers = []

    async def fetch(self, fetcher, now):
        return self.answers.pop(0) if self.answers else None


def press(number, title, place=None, **more):
    spot = place_of(title) if place is None else place
    values = dict(kind="press", source_id="press-test", source="Example Shipping Daily",
                  key=f"https://news.example.com/{number}", title=title, published=START - 60,
                  tags=tags_of(title), link=f"https://news.example.com/{number}", credit="Example",
                  lat=spot.lat if spot else None, lon=spot.lon if spot else None,
                  place=spot.name if spot else None, located="headline" if spot else None)
    values.update(more)
    return NewsItem(**values)


def a_ship(mmsi, name, lat, lon):
    return [f"s:{mmsi}", KIND_SHIP, lat, lon, 0.0, None, time.time(), None, 1, name, 100, None]


def store_with(world, *items):
    store = NewsStore([Quiet()], clock=lambda: START)
    store.world = world
    for item in items:
        store._items[item.id] = item
    return store


def test_the_placement_order():
    world = World()
    world.update("test-ships", [a_ship(200000001, "SILVER TESTWAVE", 45.8, -6.2),
                                a_ship(200000005, "TWIN TESTER", 10.0, 10.0),
                                a_ship(200000006, "TWIN TESTER", 11.0, 11.0),
                                a_ship(200000007, "AMBER TESTER", 12.0, 12.0)])
    at_ship = press(1, "Crew abandon ship as 'Silver Testwave' takes on water in the Bay of Biscay")
    headline = press(2, "Tug capsizes and sinks in the Kiel Canal")
    area = press(3, "Fishing vessel foundered off Malta, four crew rescued")
    nowhere = press(4, "MV Testmoor Grace aground and breaking up; crew taken off")
    twins = press(5, "Tanker 'Twin Tester' sinks in the Kiel Canal")
    two = press(6, "'Silver Testwave' and 'Amber Tester' sank after collision in the Kiel Canal")
    official = NewsItem(kind="alert", source_id="alerts-test", source="Test alerts", key="x",
                        title="Vessel 'Silver Testwave' reported sinking", published=START, tags=["accident"],
                        severity=2, lat=34.2, lon=24.8, located="source")
    plain = press(7, "Dock workers walk out at the Port of Rotterdam")
    store = store_with(world, at_ship, headline, area, nowhere, twins, two, official, plain)
    store._place_all()
    assert (at_ship.placement, at_ship.located, at_ship.place, at_ship.lat, at_ship.lon) == (
        "ship", "ship", "SILVER TESTWAVE", 45.8, -6.2)
    assert (at_ship.ship_id, at_ship.ship_name) == ("s:200000001", "SILVER TESTWAVE") and at_ship.ship_ts
    assert at_ship.row()["placement"] == "ship" and at_ship.sink()[6:] == ["ship", "s:200000001", ["sinking", "accident"], False]
    assert (headline.placement, headline.place, headline.located) == ("headline", "Kiel Canal", "headline")
    assert (area.placement, area.place) == ("area", "Sea off Malta (approximate area)") and is_area(area.place)
    assert (nowhere.placement, nowhere.lat, nowhere.ship_id) == ("list", None, None) and not nowhere.ping
    assert twins.placement == "headline"                # two held ships of that name: not the ship
    assert two.placement == "headline"                  # two names both held: not a ship
    assert (official.placement, official.lat) == ("source", 34.2)   # its service's position wins
    assert (plain.placement, plain.sinking, plain.row()["ship_id"]) == (None, False, None)
    assert headline.ping and area.ping and not plain.sinking


def test_a_common_name_is_not_pinned_to_a_ship_far_away():
    """REVIEWED: the engine holds only some ships, so "ferry Star sinks" was
    pinned to an unrelated tanker STAR on another ocean. A one-word name needs
    a place in the headline with the ship near it; a longer name is not
    taken when the ship is far from the place the headline names."""
    world = World()
    world.update("test-ships", [a_ship(200000011, "STAR", 1.2, 103.9),            # off Singapore
                                a_ship(200000012, "OCEAN", 35.9, 14.4),           # off Malta
                                a_ship(200000013, "MONDAY", -33.9, 18.4),
                                a_ship(200000014, "BREAKING NEWS", 10.0, 10.0),
                                a_ship(200000015, "NORTHERN TESTER", 1.2, 103.9)])
    star = press(1, "Indonesian ferry Star sinks, 20 missing")
    ocean_far = press(2, "Crew rescued after tug Ocean sinks in the Kiel Canal")
    ocean_near = press(3, "Vessel 'Ocean' sinks off Malta, crew rescued")
    monday = press(4, "Coast guard: boat Monday sank")
    label = press(5, "BREAKING NEWS: ship sinks in the Black Sea")
    long_far = press(6, "Tanker 'Northern Tester' taking on water in the Kiel Canal")
    long_anywhere = press(7, "Tanker 'Northern Tester' taking on water")
    long_near = press(8, "Tanker 'Northern Tester' taking on water off Singapore")
    store = store_with(world, star, ocean_far, ocean_near, monday, label, long_far, long_anywhere, long_near)
    store._place_all()
    assert (star.placement, star.ship_id) == ("list", None)               # no place named: not the tanker
    assert (ocean_far.placement, ocean_far.place) == ("headline", "Kiel Canal")
    assert (ocean_near.placement, ocean_near.ship_name) == ("ship", "OCEAN")   # named place, ship near it
    assert monday.ship_id is None and label.ship_id is None
    assert (long_far.placement, long_far.place) == ("headline", "Kiel Canal")  # 10,000 km from the canal
    assert (long_anywhere.placement, long_anywhere.ship_name) == ("ship", "NORTHERN TESTER")
    assert (long_near.placement, long_near.ship_name) == ("ship", "NORTHERN TESTER")


async def test_a_ship_placement_follows_the_ship_and_stays_when_it_goes():
    world = World()
    item = press(1, "Crew abandon ship as 'Silver Testwave' takes on water in the Bay of Biscay")
    store = store_with(world, item)
    store._place_all()
    assert (item.placement, item.place) == ("headline", "Bay of Biscay")
    rev = store.rev
    # The ship turns up: the item moves to it.
    world.update("test-ships", [a_ship(200000001, "SILVER TESTWAVE", 45.8, -6.2)])
    store.ships_changed()
    assert store._place_all() is True and item.placement == "ship"
    # A small move (under a kilometre) is not worth telling the windows.
    world.update("test-ships", [a_ship(200000001, "SILVER TESTWAVE", 45.803, -6.2)])
    store.ships_changed()
    assert store._place_all() is False and item.lat == 45.8
    world.update("test-ships", [a_ship(200000001, "SILVER TESTWAVE", 45.9, -6.2)])
    store.ships_changed()
    assert store._place_all() is True and item.lat == 45.9
    # The ship goes: its last known position stays, and says how old it is.
    world.remove("test-ships", ["s:200000001"])
    store.ships_changed()
    assert store._place_all() is False
    assert (item.placement, item.lat, item.ship_id) == ("ship", 45.9, "s:200000001")
    assert store.rev == rev                             # _place_all only reports; the loop tells


async def test_the_store_keeps_the_ship_placements_up(monkeypatch):
    import engine.news.store as store_module
    monkeypatch.setattr(store_module, "SHIP_PLACE_SECONDS", 0.05)
    world = World()
    item = press(1, "Cargo ship 'Silver Testwave' taking on water in the Bay of Biscay")
    store = store_with(world, item)
    changes = []
    store.on_change = lambda: changes.append(store.rev)
    await store.start()
    try:
        assert item.placement == "headline"
        world.update("test-ships", [a_ship(200000001, "SILVER TESTWAVE", 45.8, -6.2)])
        store._names_at = float("-inf")
        async with asyncio.timeout(2):
            while item.placement != "ship":
                await asyncio.sleep(0.02)
        assert changes
        message = store.message()
        assert message["sinkings"][0][:3] == [item.id, 45.8, -6.2] and message["pins"] == []
    finally:
        await store.stop()


async def test_a_sinking_through_a_press_feed(monkeypatch):
    world = World()
    world.update("test-ships", [a_ship(200000002, "NORTHERN TESTER", 1.2, 103.9)])
    source = Quiet()
    store = NewsStore([source], clock=lambda: START)
    store.world = world
    await store.start()
    try:
        source.answers = [[press(1, "Tanker 'Northern Tester' taking on water off Singapore"),
                           press(2, "Fishing vessel foundered off Cyprus")]]
        await store._poll(source)
        rows = {row["title"][:7]: row for row in store.listing()["items"]}
        assert (rows["Tanker "]["placement"], rows["Tanker "]["ship_name"]) == ("ship", "NORTHERN TESTER")
        assert rows["Fishing"]["placement"] == "area"
        assert [row["id"] for row in store.listing(tag="sinking")["items"]] == [r["id"] for r in rows.values()]
        # The same story again from the feed: nothing changes, the ship placement is kept.
        rev = store.rev
        source.answers = [[press(1, "Tanker 'Northern Tester' taking on water off Singapore")]]
        await store._poll(source)
        assert store.rev == rev
    finally:
        await store.stop()
