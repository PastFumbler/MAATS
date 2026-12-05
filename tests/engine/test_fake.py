"""The made-up fleet: deterministic, believable, and shaped like the real feeds."""

import json
from collections import Counter
from pathlib import Path

from engine.sources.fake import (AIRPORTS, DESTINATION_TEXTS, FIXED_DESTINATIONS, LANES,
                                 OTHER_DESTINATION_TEXTS, PORTS, PlaneFleet, ShipFleet, Track,
                                 destination_text, distance_nm)
from test_api import check_item

T0 = 1_800_000_000.0


def run(fleet_class, seed, seconds, step=1.0):
    """Everything a fleet sends over a stretch of time: (items, gone ids)."""
    fleet = fleet_class(seed, T0)
    items, gone = [], []
    for n in range(int(seconds / step) + 1):
        new_items, new_gone = fleet.step(T0 + n * step)
        items += new_items
        gone += new_gone
    return fleet, items, gone


def test_same_seed_gives_the_same_fleet():
    for fleet_class in (ShipFleet, PlaneFleet):
        _, first, first_gone = run(fleet_class, 7, 300)
        _, second, second_gone = run(fleet_class, 7, 300)
        assert first == second and first_gone == second_gone
        _, other, _ = run(fleet_class, 8, 0)
        assert other != first[:len(other)]


def test_first_step_is_the_whole_picture():
    ships, items, gone = run(ShipFleet, 1, 0)
    assert len(items) == 3000 and not gone
    planes, items, gone = run(PlaneFleet, 1, 0)
    assert len(items) == 1500 and not gone


def test_items_follow_the_contract():
    for fleet_class in (ShipFleet, PlaneFleet):
        _, items, _ = run(fleet_class, 3, 120)
        for item in items:
            check_item(item)


def test_ships_are_believable():
    fleet, items, _ = run(ShipFleet, 1, 0)
    speeds = [item[4] for item in items]
    stopped = sum(1 for s in speeds if s < 0.3)
    under_way = [s for s in speeds if s >= 8]
    assert stopped > len(items) / 2                 # most are stopped in or near a port
    assert len(under_way) > 600 and max(speeds) <= 22
    assert all(20 <= item[10] <= 400 for item in items)
    assert len({item[8] for item in items}) == 8    # every ship class appears
    moored = [item for item in items if item[5] is None]
    assert len(moored) > 1000 and all(item[4] == 0 for item in moored)
    # Clustered: three quarters of the stopped ships lie within 20 nm of a listed port.
    near = sum(1 for item in items if item[4] < 0.3
               and min(distance_nm((item[2], item[3]), port[1:3]) for port in PORTS) < 20)
    assert near > 0.75 * stopped
    # Ids are MMSI numbers: nine digits.
    assert all(len(item[0]) == 11 and item[0][2:].isdigit() for item in items)
    assert len(PORTS) >= 40 and len(LANES) >= 5


def test_planes_are_believable():
    fleet, items, _ = run(PlaneFleet, 1, 0)
    classes = Counter(item[8] for item in items)
    assert classes[1] > 1200 and 0 < classes[2] < 150
    cruising = [craft for craft in fleet.crafts.values()
                if craft.cls == 1 and craft.vertical_rate == 0 and craft.role == "airliner"]
    # The turboprop airliners of the spread of types ("Plane shapes") cruise lower and slower.
    props = [craft for craft in cruising if craft.facts["type"].endswith(("(AT76)", "(DH8D)"))]
    jets = [craft for craft in cruising if craft not in props]
    assert len(jets) > 800 and len(props) > 20
    assert all(380 <= craft.speed <= 500 and 30000 <= craft.alt <= 41000 for craft in jets)
    assert all(150 <= craft.speed <= 300 and 20000 <= craft.alt <= 25000 for craft in props)
    assert all(item[4] <= 150 and item[11] <= 9500 for item in items if item[8] == 2)
    assert all(len(item[0]) == 8 and int(item[0][2:], 16) >= 0 for item in items)
    assert len(AIRPORTS) >= 40


def test_reports_are_sparse_like_real_feeds():
    for fleet_class, low, high in ((ShipFleet, 30, 120), (PlaneFleet, 5, 15)):
        _, items, _ = run(fleet_class, 2, 600)
        times = {}
        for item in items:
            times.setdefault(item[0], []).append(item[6])
        # The gap after the opening full picture is deliberately random: leave it out.
        gaps = [b - a for stamps in times.values() for a, b in zip(stamps[1:], stamps[2:])]
        usual = [gap for gap in gaps if low <= gap <= high + 1]
        assert len(usual) > 0.9 * len(gaps)
        assert min(gaps) >= 5  # even the fast ferries are not a stream


def test_trips_end_and_new_ones_begin():
    for fleet_class, total in ((ShipFleet, 3000), (PlaneFleet, 1500)):
        fleet, items, gone = run(fleet_class, 4, 3600, step=30.0)
        first_ids = {item[0] for item in items[:total]}
        assert gone and len(gone) == len(set(gone))
        assert set(gone) <= {item[0] for item in items}       # only what was announced can go
        assert not set(gone) & set(fleet.crafts)
        assert first_ids - set(gone) <= set(fleet.crafts)     # the rest are all still there
        assert len(fleet.crafts) == total                     # each one that ends is replaced
        assert set(fleet.crafts) - first_ids                  # by a newcomer


def test_moving_objects_report_where_their_course_takes_them():
    """Between two reports an object must be found where speed and course say:
    this is what lets the window glide it without jumps."""
    for fleet_class in (ShipFleet, PlaneFleet):
        fleet, items, _ = run(fleet_class, 5, 240, step=0.25)
        last, checked = {}, 0
        for item in items:
            before = last.get(item[0])
            last[item[0]] = item
            if before is None or before[4] < 1:
                continue
            seconds = item[6] - before[6]
            sailed = distance_nm((before[2], before[3]), (item[2], item[3]))
            expected = before[4] * seconds / 3600
            craft = fleet.crafts.get(item[0])
            if craft is None or craft.returns:
                continue  # finished since; or harbour traffic, which turns round mid-run
            # The allowance is for a turn at a waypoint between the two reports.
            assert abs(sailed - expected) < 0.1 + 0.02 * expected, item
            checked += 1
        assert checked > 500


def test_track_follows_its_waypoints():
    track = Track([(0.0, 0.0), (0.0, 10.0), (10.0, 10.0)])
    assert abs(track.length - 1200) < 5
    lat, lon, course = track.at(300)
    assert abs(lat) < 1e-6 and abs(lon - 5) < 0.05 and abs(course - 90) < 0.5
    lat, lon, course = track.at(900)
    assert abs(lat - 5) < 0.05 and abs(lon - 10) < 1e-6 and course % 360 < 0.5
    assert track.at(10 ** 6)[:2] == track.at(track.length)[:2]

    beside = track.shifted(3.0)  # to the right: south of the first leg, east of the second
    assert len(beside.points) == 3
    assert abs(beside.points[0][0] + 0.05) < 0.001 and abs(beside.points[2][1] - 10.05) < 0.001
    assert abs(distance_nm(beside.points[1], (0.0, 10.0)) - 3.0) < 0.01


# ------------------------------------------------------------ destinations


def test_the_fixed_ships_have_their_made_up_destinations():
    fleet = ShipFleet(1, T0)
    rows = {mmsi: dict(fleet.fields(fleet.crafts[f"s:{mmsi}"]))["Destination"] for mmsi in FIXED_DESTINATIONS}
    assert rows == {"200000001": "ESTRO", "200000002": "SG QSM", "200000003": "FI QHV > FI QKO",
                    "200000004": "FOR ORDERS"}


def test_destinations_cover_every_case_and_never_a_real_port_name():
    fleet = ShipFleet(1, T0)
    texts = Counter(craft.facts["destination"] for craft in fleet.crafts.values())
    known = {text for group in DESTINATION_TEXTS.values() for text in group} | set(OTHER_DESTINATION_TEXTS)
    assert set(texts) - {None} <= known | set(FIXED_DESTINATIONS.values())
    assert known <= set(texts)                                      # every case is on the map
    assert 0.15 < texts[None] / len(fleet.crafts) < 0.25            # about one in five says nothing
    assert not {port[0].upper() for port in PORTS} & set(texts)     # no real port name any more
    # A ship without a destination has no row at all.
    quiet = next(craft for craft in fleet.crafts.values() if craft.facts["destination"] is None)
    assert "Destination" not in dict(fleet.fields(quiet))
    # Ships under way to Testhaven are moving (so their time to go is known).
    moving = [craft for craft in fleet.crafts.values()
              if craft.role == "lane" and craft.facts["destination"] in DESTINATION_TEXTS["Rotterdam"]]
    assert moving and all(craft.speed >= 1 for craft in moving)


def test_destinations_do_not_change_the_fleet():
    """The texts come from their own generator: the same seed gives the same
    ships, positions and numbers as before they were added."""
    first, second = ShipFleet(5, T0), ShipFleet(5, T0)
    assert [(c.id, c.lat, c.lon, c.facts["destination"]) for c in first.crafts.values()] == \
        [(c.id, c.lat, c.lon, c.facts["destination"]) for c in second.crafts.values()]
    craft = next(iter(first.crafts.values()))
    assert destination_text(craft.id[2:], "Rotterdam") == destination_text(craft.id[2:], "Rotterdam")


def test_the_made_up_places_lie_beside_the_fake_ports():
    places = json.loads((Path(__file__).resolve().parents[2] / "engine" / "data" / "fake_places.json")
                        .read_text(encoding="utf-8"))
    beside = {"Testhaven": "Rotterdam", "Harjuvik": "Helsinki", "Kalimera": "Piraeus", "Estro": "Algeciras",
              "Port Sandmere": "Singapore", "Lahtla": "Helsinki", "Koskela": "Helsinki"}
    ports = {port[0]: port[1:3] for port in PORTS}
    for place in places:
        base = next((port for name, port in beside.items() if place["name"].startswith(name)
                     or place["name"].endswith(name.split()[-1])), None)
        if base:
            assert distance_nm((place["lat"], place["lon"]), ports[base]) < 120, place
    # The two made-up Brindlemouths are by Felixstowe and New York.
    brindle = [place for place in places if place["name"] == "Brindlemouth"]
    assert {place["cc"] for place in brindle} == {"GB", "US"}
