"""Favourites, part 2 (docs/ARCHITECTURE.md, "Favourites (part 2)"): voyages, port stays and flights worked out
from the recorded positions (engine/favourites/trips.py), the path thinned for the map, the routes, and one
favourite's CSV or GPX file through the engine's Save box. The hiding rule first, everywhere.

No real Save box is ever opened: the engine is given stand-ins. Every ship, plane, port and airport is made up
(MMSIs "999...", planes "000f..", the fake place list's "Port of Testhaven", "Harjuvik Harbour" and airports),
every folder a test folder.
"""

import asyncio
import csv
import io
import json
import xml.etree.ElementTree as ElementTree

import pytest

from engine.favourites import (CHANGED_WORDS, FILE_BOX_WORDS, HIDDEN_ONE_WORDS, NOT_STARRED_WORDS,
                               NOT_WRITTEN_ONE_WORDS, NOTHING_RECORDED_WORDS, export_name)
from engine.favourites import exchange
from engine.favourites import trips as T
from engine.placedb import open_places
from test_favourites import NOW, PLANE, SHIP, fleet_in, make, page, pick, plane, ship, star
from test_favourites_exchange import StandInBoxes

H = 3600
DAY = 86400
T0 = int(NOW) - 20 * DAY
TESTHAVEN = (51.95, 4.05)           # the fake place list's "Port of Testhaven"
HARJUVIK = (60.16, 24.96)           # "Harjuvik Harbour"
TESTHAVEN_AIRPORT = (51.96, 4.44)
HARJUVIK_AIRPORT = (60.32, 24.96)


def sail(t0, a, b, hours, step=600, speed=12.0):
    """A straight line from a to b, one point every `step` seconds (the first at t0)."""
    count = int(hours * H / step)
    return [(t0 + k * step, a[0] + (b[0] - a[0]) * k / count, a[1] + (b[1] - a[1]) * k / count, speed, 45.0, None)
            for k in range(count + 1)]


def moored(t0, at, hours, step=1800):
    """Lying at one place, swinging a little (a few tens of metres), a point every 30 minutes."""
    return [(t0 + k * step, at[0] + 0.0004 * (k % 3), at[1] - 0.0003 * (k % 2), 0.2 * (k % 2), None, None)
            for k in range(int(hours * H / step) + 1)]


def voyage_points():
    """30 h in Testhaven, 60 h at sea, 72 h in Harjuvik."""
    first = moored(T0, TESTHAVEN, 30)
    leg = sail(first[-1][0] + 600, TESTHAVEN, HARJUVIK, 60)
    second = moored(leg[-1][0] + 1800, HARJUVIK, 72)
    return first + leg + second


def flight_points(t0=T0, cruise=36000):
    """10 minutes on the ground at Testhaven Airport, a flight of about 2 h, 10 minutes on the ground at Harjuvik."""
    ground = [(t0 + k * 60, *TESTHAVEN_AIRPORT, 12.0, 60.0, 0) for k in range(10)]
    air = []
    for k, point in enumerate(sail(ground[-1][0] + 60, TESTHAVEN_AIRPORT, HARJUVIK_AIRPORT, 2, step=60, speed=430.0)):
        climb = min(1.0, k / 20, (120 - k) / 20)
        air.append((point[0], point[1], point[2], 430.0, 45.0, max(500, int(cruise * climb))))
    landed = [(air[-1][0] + 60 + k * 60, *HARJUVIK_AIRPORT, 15.0, 200.0, 0) for k in range(10)]
    return ground + air + landed


# ------------------------------------------------------------ trips: ships


def test_a_voyage_between_two_port_stays():
    found = T.trips_of(voyage_points(), "ship")
    assert [trip["kind"] for trip in found] == ["stay", "voyage", "stay"]
    first, voyage, second = found
    assert abs(first["at"]["lat"] - TESTHAVEN[0]) < 0.01 and abs(second["at"]["lon"] - HARJUVIK[1]) < 0.01
    assert first["end"] - first["start"] >= 29 * H and not first["ongoing"]
    assert voyage["from"] == first["at"] and voyage["to"] == second["at"]
    assert voyage["start"] == first["end"] and voyage["end"] == second["start"]
    assert 1550 < voyage["km"] < 1620 and not voyage["gap"] and not voyage["ongoing"]
    assert second["ongoing"] is True                     # still there when last seen
    assert all(isinstance(trip[key], int) for trip in found for key in ("start", "end"))
    assert T.newest_first(found, 2) == [second, voyage]


def test_a_ship_still_under_way_and_one_never_seen_in_port():
    points = moored(T0, TESTHAVEN, 5) + sail(T0 + 5 * H + 600, TESTHAVEN, HARJUVIK, 10)
    stay, voyage = T.trips_of(points, "ship")
    assert stay["kind"] == "stay" and voyage["to"] is None and voyage["ongoing"] is True
    only = T.trips_of(sail(T0, TESTHAVEN, HARJUVIK, 10), "ship")
    assert [(one["kind"], one["from"], one["to"]) for one in only] == [("voyage", None, None)]


def test_noise_a_stray_point_and_a_berth_shift_do_not_make_trips():
    points = voyage_points()
    # One stray point 300 km off in the middle of the first stay, and one in the middle of the voyage.
    points[20] = (points[20][0], 54.0, 7.0, 0.0, None, None)
    middle = len(points) // 2
    points[middle] = (points[middle][0], points[middle][1] + 3.0, points[middle][2], 12.0, 45.0, None)
    found = T.trips_of(points, "ship")
    assert [trip["kind"] for trip in found] == ["stay", "voyage", "stay"]
    assert found[1]["km"] < 1650
    # A move of a kilometre and a half to another berth of the same port: still one stay.
    berth = (TESTHAVEN[0] + 0.0135, TESTHAVEN[1])
    shifted = moored(T0, TESTHAVEN, 10) + sail(T0 + 10 * H + 300, TESTHAVEN, berth, 0.25, step=300, speed=3.0)[1:]
    shifted += moored(shifted[-1][0] + 1800, berth, 10)
    assert [trip["kind"] for trip in T.trips_of(shifted, "ship")] == ["stay"]


def test_gaps_mark_a_voyage_or_split_it():
    points = voyage_points()
    # Nothing recorded for 10 hours in the middle of the voyage (the app was closed): part not seen.
    start = next(i for i, p in enumerate(points) if p[0] > T0 + 50 * H)
    gapped = points[:start] + [p for p in points[start:] if p[0] > T0 + 60 * H]
    found = T.trips_of(gapped, "ship")
    assert [trip["kind"] for trip in found] == ["stay", "voyage", "stay"] and found[1]["gap"] is True
    assert found[0]["gap"] is False
    # Four days with nothing: the voyage is split; nothing is guessed across the gap.
    leg = sail(T0, TESTHAVEN, HARJUVIK, 20)
    later = [(p[0] + 4 * DAY, *p[1:]) for p in sail(T0, HARJUVIK, TESTHAVEN, 20)]
    found = T.trips_of(leg + later, "ship")
    assert [(trip["kind"], trip["from"], trip["to"]) for trip in found] == [("voyage", None, None)] * 2


def test_the_year_kept_cuts_the_oldest_trip_short():
    """The trim at the year leaves the first voyage without its beginning: it begins "not seen"."""
    points = [p for p in voyage_points() if p[0] > T0 + 40 * H]
    voyage, stay = T.trips_of(points, "ship")
    assert voyage["kind"] == "voyage" and voyage["from"] is None and voyage["to"] == stay["at"]


# ------------------------------------------------------------ trips: planes


def test_a_flight_with_its_take_off_and_landing():
    (flight,) = T.trips_of(flight_points(), "plane")
    assert flight["kind"] == "flight" and flight["max_alt_ft"] == 36000
    assert flight["from"]["lat"] == TESTHAVEN_AIRPORT[0] and flight["to"]["lon"] == HARJUVIK_AIRPORT[1]
    assert 7000 < flight["end"] - flight["start"] < 7600 and 1400 < flight["km"] < 1700
    assert flight["ongoing"] is False and flight["gap"] is False


def test_two_flights_a_gap_over_the_sea_and_one_still_in_the_air():
    first = flight_points()
    second = flight_points(t0=first[-1][0] + 5 * H)
    found = T.trips_of(first + second, "plane")
    assert [trip["kind"] for trip in found] == ["flight", "flight"]
    # 40 minutes unseen in the middle of a flight (over the sea), still flying fast: one flight, part not seen.
    gapped = [p for p in first if not (first[0][0] + 50 * 60 < p[0] < first[0][0] + 90 * 60)]
    (flight,) = T.trips_of(gapped, "plane")
    assert flight["gap"] is True and flight["to"] is not None
    # The record ends in the air: still flying when last seen, landing not seen.
    (flight,) = T.trips_of(first[:60], "plane")
    assert flight["ongoing"] is True and flight["to"] is None
    # High in the air when first seen: take-off not seen.
    (flight,) = T.trips_of(first[40:], "plane")
    assert flight["from"] is None


def test_plane_noise_and_a_split_across_a_slow_gap():
    points = flight_points()
    # One reading of 0 ft at cruise speed in the middle of the flight is noise, not a landing.
    points[60] = (points[60][0], points[60][1], points[60][2], 430.0, 45.0, 0)
    assert len(T.trips_of(points, "plane")) == 1
    # In the air, then 6 hours unseen, then in the air 200 km away: it must have landed between; two flights.
    a = [(T0 + k * 60, 50.0, 5.0 + k * 0.05, 300.0, 90.0, 20000) for k in range(10)]
    b = [(T0 + 6 * H + k * 60, 50.0, 8.0 + k * 0.05, 300.0, 90.0, 20000) for k in range(10)]
    found = T.trips_of(a + b, "plane")
    assert len(found) == 2 and found[0]["to"] is None and found[1]["from"] is None


def test_nothing_or_too_little_makes_no_trip():
    assert T.trips_of([], "ship") == [] and T.trips_of([], "plane") == []
    assert T.trips_of([(T0, 10.0, 20.0, 0.0, None, None)], "ship") == []
    assert T.trips_of([(T0, 50.0, 5.0, 300.0, 90.0, 20000)], "plane") == []


# ------------------------------------------------------------ the path thinned


def test_thinning_keeps_the_ends_and_both_sides_of_every_gap():
    points = [(T0 + k * 60, 10.0, 20.0 + k * 0.001, 12.0, 90.0, None) for k in range(12000)]
    points += [(T0 + 13000 * 60 + 2 * DAY + k * 60, 11.0, 21.0, 12.0, 90.0, None) for k in range(3000)]
    thinned = T.thin(points, "ship")
    assert len(thinned) == T.PATH_MOST and thinned[0] == points[0] and thinned[-1] == points[-1]
    assert points[11999] in thinned and points[12000] in thinned
    assert [p[0] for p in thinned] == sorted(p[0] for p in thinned)
    assert T.thin(points[:100], "ship") == points[:100]


# ------------------------------------------------------------ the files


def test_csv_and_gpx_hold_the_credit_line_and_plain_cells():
    points = flight_points()
    found = T.trips_of(points, "plane")
    found[0]["from"]["name"] = "=Testhaven Airport, \"main\""
    text = T.trips_csv("Title", "Credit: made-up", found)
    lines = text.split("\r\n")
    assert lines[0] == "# Title" and lines[1] == "# Credit: made-up"
    rows = list(csv.reader(io.StringIO("\n".join(lines[2:]))))
    assert rows[0] == list(T.TRIP_COLUMNS)
    assert rows[1][0] == "flight" and rows[1][4] == "'=Testhaven Airport, \"main\"" and rows[1][11] == "36000"
    assert rows[1][1].endswith("Z") and rows[1][12] == "no"
    path = T.path_csv("Title", "Credit: made-up", points[:3])
    rows = list(csv.reader(io.StringIO(path.split("\r\n", 2)[2])))
    assert rows[0] == list(T.PATH_COLUMNS) and rows[1][1] == str(points[0][0]) and rows[1][6] == "0"
    gpx = T.path_gpx("A <name> & more", "Credit: made-up", points, "plane", int(NOW))
    root = ElementTree.fromstring(gpx)
    ns = {"g": "http://www.topografix.com/GPX/1/1"}
    assert root.find("g:metadata/g:desc", ns).text == "Credit: made-up"
    assert root.find("g:metadata/g:name", ns).text == "A <name> & more"
    assert len(root.findall(".//g:trkpt", ns)) == len(points)
    assert root.find(".//g:trkpt/g:time", ns).text.endswith("Z")
    gpx = T.trips_gpx("T", "Credit: made-up", T.trips_of(voyage_points(), "ship"), voyage_points(), "ship",
                      int(NOW), ["a", "b", "c"])
    root = ElementTree.fromstring(gpx)
    assert len(root.findall("g:wpt", ns)) == 2 and len(root.findall("g:trk", ns)) == 1


def test_a_new_segment_after_every_gap_in_gpx():
    points = sail(T0, TESTHAVEN, HARJUVIK, 2) + sail(T0 + DAY, HARJUVIK, TESTHAVEN, 2)
    root = ElementTree.fromstring(T.path_gpx("T", "C", points, "ship", int(NOW)))
    assert len(root.findall(".//{http://www.topografix.com/GPX/1/1}trkseg")) == 2


def test_the_name_offered_in_the_save_box():
    assert export_name("TEST SHIP/ONE: <x>", "999000001", "csv", "path", NOW) == \
        "Planeteer-MAATS TEST SHIP ONE x positions 2027-01-15.csv"
    assert export_name(None, "000f01", "gpx", "trips", NOW) == "Planeteer-MAATS 000f01 trips 2027-01-15.gpx"


# ------------------------------------------------------------ the favourites: points read on the worker


async def seeded(home, points, item=None, places=None):
    favs = make(home, places=places)
    await favs.start()
    item = item or ship(ts=NOW)
    assert await star(favs, item) == (201, None)
    favs.world_.items.pop(item[0])                    # out of the picture: only what is seeded counts
    assert await favs.seed_for_tests(item[0], points)
    return favs


async def test_trips_and_path_of_a_ship_with_named_places(home):
    favs = await seeded(home, voyage_points(), places=open_places(home, "fake"))
    status, answer = await favs.trips(SHIP)
    assert status == 200 and answer["hidden"] is False and answer["named"] is True
    # Newest first: the first is where it was starred (NOW, far from these made-up ports: a voyage there).
    kinds = [(trip["kind"], (trip["at"] or trip["to"] or {}).get("name")) for trip in answer["trips"]]
    assert ("stay", "Harjuvik Harbour") in kinds and ("stay", "Port of Testhaven") in kinds
    voyage = next(trip for trip in answer["trips"] if trip["kind"] == "voyage" and trip["to"]
                  and trip["to"]["name"] == "Harjuvik Harbour")
    assert voyage["from"]["name"] == "Port of Testhaven"
    status, limited = await favs.trips(SHIP, limit=1)
    assert len(limited["trips"]) == 1 and limited["total"] == answer["total"]
    status, path = await favs.path(SHIP, T0, T0 + 30 * H)
    assert status == 200 and path["total"] == len(moored(T0, TESTHAVEN, 30))
    assert all(len(one) == 4 and T0 <= one[0] <= T0 + 30 * H for one in path["points"])
    assert path["gap_s"] == T.SHIP_GAP_S
    status, everything = await favs.path(SHIP, None, None)
    assert everything["total"] == len(voyage_points()) + 1                  # and the point kept at the star
    assert (await favs.path("s:999000099", None, None))[0] == 404
    await favs.close()


async def test_points_still_waiting_in_memory_are_in_the_path(home):
    favs = await seeded(home, voyage_points())
    favs.see([ship(ts=NOW + 600, lat=10.5)])
    assert favs.pending_for_tests()
    status, path = await favs.path(SHIP, int(NOW), None)
    assert [one[0] for one in path["points"]] == [int(NOW), int(NOW) + 600]
    await favs.close()


async def test_without_place_lists_the_ends_have_no_name(home):
    favs = await seeded(home, voyage_points())
    status, answer = await favs.trips(SHIP)
    assert answer["named"] is False and all(end["name"] is None for end in T.ends(answer["trips"]))
    await favs.close()


async def test_a_hidden_plane_has_no_trips_no_path_and_no_file(home, tmp_path):
    favs = await seeded(home, flight_points(), item=plane(ts=NOW))
    assert (await favs.trips(PLANE))[1]["trips"]                            # shown while not hidden
    favs.world_.items[PLANE] = plane(ts=NOW + 60)
    favs.source_.hidden_ids.add(PLANE)
    status, answer = await favs.trips(PLANE)
    assert status == 200 and answer == {"id": PLANE, "kind": "plane", "hidden": True, "total": 0,
                                        "named": False, "trips": []}
    status, path = await favs.path(PLANE, None, None)
    assert path["hidden"] is True and path["points"] == [] and path["total"] == 0
    assert await favs.prepare_export(PLANE, None, None) == (409, HIDDEN_ONE_WORDS)
    # Once the purge has run, the file has nothing of it either.
    await favs.sweep()
    favs.world_.items.pop(PLANE)
    status, path = await favs.path(PLANE, None, None)
    assert path["hidden"] is True and path["points"] == []
    await favs.close()


async def test_a_plane_hidden_while_the_box_is_open_is_not_written(home, tmp_path):
    favs = await seeded(home, flight_points(), item=plane(ts=NOW))
    status, prepared = await favs.prepare_export(PLANE, None, None)
    assert status == 200
    favs.world_.items[PLANE] = plane(ts=NOW + 60)
    favs.source_.hidden_ids.add(PLANE)
    target = tmp_path / "out.csv"
    assert await favs.export_one(prepared, target, "csv", "path", "Credit") == (409, {"error": HIDDEN_ONE_WORDS})
    assert not target.exists()
    await favs.close()


async def test_export_one_writes_csv_and_gpx_off_the_loop(home, tmp_path, monkeypatch):
    favs = await seeded(home, voyage_points(), places=open_places(home, "fake"))
    threads = []
    real = asyncio.to_thread

    async def counted(work, *args, **kwargs):
        threads.append(getattr(work, "__name__", "?"))
        return await real(work, *args, **kwargs)

    monkeypatch.setattr(asyncio, "to_thread", counted)
    status, prepared = await favs.prepare_export(SHIP, None, T0 + 10 * DAY)
    assert status == 200 and len(prepared[3]) == len(voyage_points())
    target = tmp_path / "trips.csv"
    status, answer = await favs.export_one(prepared, target, "csv", "trips", "Credit: made-up feed.")
    assert status == 200 and answer == {"points": len(voyage_points()), "trips": 3, "said": "Exported 3 trips."}
    assert {"make", "write_part", "put_in_place", "trips_of", "_put_together"} <= set(threads)
    raw = target.read_bytes()
    assert raw.startswith(b'\xef\xbb\xbf"# TEST SHIP ONE (ship 999000001): trips recorded')
    text = raw.decode("utf-8-sig")
    assert "# Credit: made-up feed.\r\n" in text and "Port of Testhaven" in text and "Harjuvik Harbour" in text
    target = tmp_path / "path.gpx"
    status, answer = await favs.export_one(prepared, target, "gpx", "path", "Credit: made-up feed.")
    assert status == 200 and answer["said"] == f"Exported {len(voyage_points()):,} positions."
    root = ElementTree.fromstring(target.read_bytes())
    assert len(root.findall(".//{http://www.topografix.com/GPX/1/1}trkpt")) == len(voyage_points())
    assert not list(tmp_path.glob("*.part"))
    assert await favs.prepare_export(SHIP, T0 - 10 * DAY, T0 - 9 * DAY) == (409, NOTHING_RECORDED_WORDS)
    assert await favs.prepare_export("s:999000099", None, None) == (404, NOT_STARRED_WORDS)
    await favs.close()


async def test_points_are_read_on_the_favourites_worker(home, monkeypatch):
    favs = await seeded(home, voyage_points())
    seen = []
    real = favs.store.points_of

    def watched(*args):
        import threading
        seen.append(threading.current_thread().name)
        return real(*args)

    monkeypatch.setattr(favs.store, "points_of", watched)
    await favs.trips(SHIP)
    await favs.path(SHIP, None, None)
    assert len(seen) == 2 and all(name.startswith("favourites") for name in seen)
    await favs.close()


# ------------------------------------------------------------ the routes


async def test_the_routes_are_the_pages_and_check_their_questions(start, home):
    client = await start(source="fake")
    await fleet_in(client, 0)
    engine = client.engine
    ship_id = pick(engine, 0)
    assert (await client.get(f"/api/favourites/{ship_id}/trips")).status == 403
    reply = await client.get(f"/api/favourites/{ship_id}/trips", headers=page(client, write=False))
    assert reply.status == 404 and (await reply.json())["error"] == NOT_STARRED_WORDS
    assert (await client.post("/api/favourites", json={"id": ship_id}, headers=page(client))).status == 201
    for query in ("?limit=0", "?limit=501", "?limit=x"):
        assert (await client.get(f"/api/favourites/{ship_id}/trips{query}", headers=page(client, write=False))).status == 400
    for query in ("?from=x", "?from=-5", "?from=20&to=10", "?to=1.5"):
        assert (await client.get(f"/api/favourites/{ship_id}/path{query}", headers=page(client, write=False))).status == 400
    reply = await client.post("/api/test/favourites", json={"seed": {"id": ship_id, "points": [
        list(p) for p in voyage_points()]}})
    assert reply.status == 200
    reply = await client.get(f"/api/favourites/{ship_id}/trips?limit=5", headers=page(client, write=False))
    answer = await reply.json()
    assert reply.status == 200 and answer["named"] is True
    assert any(trip["kind"] == "stay" and trip["at"]["name"] == "Harjuvik Harbour" for trip in answer["trips"])
    reply = await client.get(f"/api/favourites/{ship_id}/path?from={T0}&to={T0 + 8 * DAY}",
                             headers=page(client, write=False))
    answer = await reply.json()
    assert answer["total"] == len(voyage_points()) and answer["from"] == T0 and answer["gap_s"] == T.SHIP_GAP_S
    # The seed's own checks.
    for bad in ({"seed": {"id": ship_id, "points": [[1, 2]]}}, {"seed": {"id": "s:999000099", "points": []}},
                {"seed": {"id": ship_id, "points": [[T0, 95.0, 0.0, None, None, None]]}}):
        assert (await client.post("/api/test/favourites", json=bad)).status == 400
    other = await start(source="none")
    assert (await other.post("/api/test/favourites", json={"seed": {"id": ship_id, "points": []}})).status in (404, 405)


async def test_the_export_route_refuses_without_the_window_then_uses_the_engines_box(start, home, tmp_path):
    client = await start(source="fake")
    await fleet_in(client, 0)
    engine = client.engine
    ship_id = pick(engine, 0)
    assert (await client.post("/api/favourites", json={"id": ship_id}, headers=page(client))).status == 201
    await client.post("/api/test/favourites", json={"seed": {"id": ship_id, "points": [list(p) for p in voyage_points()]}})
    body = {"format": "csv", "what": "path"}
    url = f"/api/favourites/{ship_id}/export"
    assert (await client.post(url, json=body)).status == 403
    reply = await client.post(url, json=body, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, FILE_BOX_WORDS["save"]["none"])
    for bad in ({"format": "kml", "what": "path"}, {"format": "csv", "what": "all"}, {"format": "csv"},
                {**body, "path": "C:/x"}, {**body, "from": 20, "to": 10}, {**body, "from": "1"}, {**body, "to": True}):
        assert (await client.post(url, json=bad, headers=page(client))).status == 400
    target = tmp_path / "chosen" / "mine.csv"
    target.parent.mkdir()
    boxes = StandInBoxes(save=target)
    engine.use_file_boxes(boxes)
    reply = await client.post(url, json={**body, "from": T0, "to": T0 + 8 * DAY}, headers=page(client))
    text = await reply.text()
    assert reply.status == 200 and str(tmp_path) not in text and "mine" not in text
    assert json.loads(text)["said"] == f"Exported {len(voyage_points()):,} positions."
    which, name, file_types = boxes.asked[0]
    assert which == "save" and name.endswith(".csv") and "positions" in name
    assert file_types == ("CSV (*.csv)", "All files (*.*)")
    lines = target.read_bytes().decode("utf-8-sig").split("\r\n")
    assert lines[1].startswith("# Credit: positions as received from ")
    assert len([line for line in lines[3:] if line]) == len(voyage_points())
    # Trips as GPX, with the place lists' credit.
    boxes.paths["save"] = tmp_path / "chosen" / "trips.gpx"
    reply = await client.post(url, json={"format": "gpx", "what": "trips"}, headers=page(client))
    assert reply.status == 200 and (await reply.json())["trips"] >= 3
    root = ElementTree.fromstring((tmp_path / "chosen" / "trips.gpx").read_bytes())
    desc = root.find("{http://www.topografix.com/GPX/1/1}metadata/{http://www.topografix.com/GPX/1/1}desc").text
    assert desc.startswith("Credit: positions as received from ")
    # Cancel; nothing recorded in that time (refused before the box); not starred.
    boxes.paths["save"] = None
    reply = await client.post(url, json=body, headers=page(client))
    assert await reply.json() == {"cancelled": True, "said": FILE_BOX_WORDS["save"]["cancelled"]}
    asked = len(boxes.asked)
    reply = await client.post(url, json={**body, "from": 1000, "to": 2000}, headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, NOTHING_RECORDED_WORDS)
    reply = await client.post("/api/favourites/s:999000099/export", json=body, headers=page(client))
    assert reply.status == 404 and len(boxes.asked) == asked


async def test_a_hidden_plane_through_the_routes(start, home, tmp_path):
    client = await start(source="fake")
    await fleet_in(client, 1)
    engine = client.engine
    plane_id = pick(engine, 1)
    assert (await client.post("/api/favourites", json={"id": plane_id}, headers=page(client))).status == 201
    await client.post("/api/test/favourites", json={"seed": {"id": plane_id, "points": [list(p) for p in flight_points()]}})
    engine.use_file_boxes(StandInBoxes(save=tmp_path / "x.gpx"))
    assert (await client.post("/api/test/favourites", json={"hide": plane_id})).status == 200
    reply = await client.get(f"/api/favourites/{plane_id}/trips", headers=page(client, write=False))
    assert await reply.json() == {"id": plane_id, "kind": "plane", "hidden": True, "total": 0, "named": True,
                                  "trips": []}
    reply = await client.get(f"/api/favourites/{plane_id}/path", headers=page(client, write=False))
    answer = await reply.json()
    assert answer["hidden"] is True and answer["points"] == [] and answer["total"] == 0
    reply = await client.post(f"/api/favourites/{plane_id}/export", json={"format": "gpx", "what": "path"},
                              headers=page(client))
    assert (reply.status, (await reply.json())["error"]) == (409, HIDDEN_ONE_WORDS)
    assert not (tmp_path / "x.gpx").exists()
    # The seed gives a hidden plane nothing either.
    await client.post("/api/test/favourites", json={"seed": {"id": plane_id, "points": [list(p) for p in flight_points()]}})
    reply = await client.get(f"/api/favourites/{plane_id}/path", headers=page(client, write=False))
    assert (await reply.json())["points"] == []


@pytest.mark.parametrize("kind", ["ship", "plane"])
def test_trip_names_for_files(kind):
    found = T.trips_of(voyage_points() if kind == "ship" else flight_points(), kind)
    words = [T.trip_name(trip) for trip in found]
    if kind == "ship":
        assert words[0].startswith("Stay near 51.95") and words[1].startswith("Voyage 51.95")
    else:
        assert words[0].startswith("Flight 51.960, 4.440 to 60.320, 24.960, 2 h")


# ------------------------------------------------------------ found in review


def test_a_ship_sailing_slowly_at_either_end_of_the_record_is_no_stay():
    """Steady at 3 kn for 10 hours: the first and last 20 minutes lie within 2 km, but it is sailing."""
    points = [(T0 + k * 60, 10.0, 20.0 + k * 3 * 1.852 / 60 / 109.6, 3.0, 90.0, None) for k in range(600)]
    found = T.trips_of(points, "ship")
    assert [trip["kind"] for trip in found] == ["voyage"] and found[0]["ongoing"] is True
    # Moored (reporting almost no speed) for an hour at the start: that is a stay.
    moored_first = [(T0 + k * 60, 10.0, 20.0, 0.1, None, None) for k in range(60)]
    later = [(p[0] + 60 * 60, *p[1:]) for p in points]
    assert [trip["kind"] for trip in T.trips_of(moored_first + later, "ship")] == ["stay", "voyage"]
    # No speed reported at all: an end stay needs the full STAY_MIN_S.
    quiet = [(p[0], p[1], p[2], None, None, None) for p in points]
    assert [trip["kind"] for trip in T.trips_of(quiet, "ship")] == ["voyage"]


def test_finding_stays_looks_at_each_point_only_a_few_times(monkeypatch):
    """At 1 kn a window of 2 km lasts about an hour: the search must not scan it again for every point."""
    points = [(T0 + k * 60, 10.0, 20.0 + k * 1.852 / 60 / 109.6, 1.0, 90.0, None) for k in range(20_000)]
    calls = [0]
    real = T.km_between

    def counted(*args):
        calls[0] += 1
        return real(*args)

    monkeypatch.setattr(T, "km_between", counted)
    T._stays(points)
    assert calls[0] < 10 * len(points), calls[0]


@pytest.mark.parametrize("cell", [" =1+1", "\t=1+1", "\u3000=1", "\r=1", "\n@SUM(A1)", "  -2+3", "\tplain",
                                  "\rplain", "+1-1"])
def test_a_cell_a_spreadsheet_would_run_is_made_plain(cell):
    assert T._csv_text(cell).lstrip('"').startswith("'")


def test_plain_cells_stay_as_they_are():
    assert T._csv_text(-5.25) == "-5.25" and T._csv_text("-5") == "-5" and T._csv_text("Port of Testhaven") == \
        "Port of Testhaven"


def test_the_title_and_credit_lines_are_one_plain_cell_each():
    evil = 'EVIL,=HYPERLINK("http://example.invalid")'
    for text in (T.path_csv(f"{evil} (ship 999000001): positions, times in UTC", "Credit: a, b; c", [
            (T0, 10.0, 20.0, 1.0, 2.0, None)]),
                 T.trips_csv(f"{evil}: trips", "Credit: a, b", T.trips_of(voyage_points(), "ship"))):
        rows = list(csv.reader(io.StringIO(text.lstrip("\ufeff"))))
        assert len(rows[0]) == 1 and rows[0][0].startswith("# EVIL,=HYPERLINK(")
        assert len(rows[1]) == 1 and rows[1][0].startswith("# Credit: a, b")


async def test_positions_changed_while_the_box_was_open_are_never_written(home, tmp_path):
    """Read before the Save box opened; then, while it was open: the plane hidden (its positions purged) and shown
    again, or Clear, or the favourite removed and starred again. Nothing is written."""
    favs = await seeded(home, flight_points(), item=plane(ts=NOW))
    status, prepared = await favs.prepare_export(PLANE, None, None)
    assert status == 200
    favs.world_.items[PLANE] = plane(ts=NOW + 60)
    favs.source_.hidden_ids.add(PLANE)
    favs.see([plane(ts=NOW + 60)])
    await asyncio.sleep(0.2)
    favs.source_.hidden_ids.discard(PLANE)
    favs.see([plane(ts=NOW + 120)])
    await asyncio.sleep(0.2)
    target = tmp_path / "out.csv"
    assert await favs.export_one(prepared, target, "csv", "path", "Credit") == (409, {"error": CHANGED_WORDS})
    assert not target.exists() and not list(tmp_path.glob("*.part"))
    # Clear while the box is open.
    favs.world_.items.pop(PLANE)
    await favs.seed_for_tests(PLANE, flight_points())
    status, prepared = await favs.prepare_export(PLANE, None, None)
    assert status == 200
    assert await favs.clear()
    assert await favs.export_one(prepared, target, "gpx", "path", "Credit") == (409, {"error": CHANGED_WORDS})
    # Removed, then starred again.
    await favs.seed_for_tests(PLANE, flight_points())
    status, prepared = await favs.prepare_export(PLANE, None, None)
    assert (await favs.unstar(PLANE))[0] == 200
    assert await favs.export_one(prepared, target, "csv", "trips", "Credit") == (404, {"error": NOT_STARRED_WORDS})
    assert await star(favs, plane(ts=NOW + 300)) == (201, None)
    assert await favs.export_one(prepared, target, "csv", "trips", "Credit") == (409, {"error": CHANGED_WORDS})
    assert not target.exists()
    await favs.close()


async def test_a_plane_hidden_while_the_file_is_made_or_written_is_not_put_in_place(home, tmp_path, monkeypatch):
    favs = await seeded(home, flight_points(), item=plane(ts=NOW))
    favs.world_.items[PLANE] = plane(ts=NOW + 60)                 # held again: the feed's word counts
    real_csv, real_part = T.path_csv, exchange.write_part

    def hidden_while_made(*args):
        favs.source_.hidden_ids.add(PLANE)                        # the feed says so while the text is made
        return real_csv(*args)

    status, prepared = await favs.prepare_export(PLANE, None, None)
    monkeypatch.setattr(T, "path_csv", hidden_while_made)
    written = []
    monkeypatch.setattr(exchange, "write_part", lambda *args: written.append(args))
    out = tmp_path / "out"
    out.mkdir()
    target = out / "out.csv"
    assert await favs.export_one(prepared, target, "csv", "path", "Credit") == (409, {"error": HIDDEN_ONE_WORDS})
    assert not target.exists() and not list(out.glob("*")) and written == []     # asked again before writing
    await favs.close()
    # Hidden after the file was written beside its place, before it is put there: the part written goes.
    favs = await seeded(home / "two", flight_points(), item=plane(ts=NOW))
    favs.world_.items[PLANE] = plane(ts=NOW + 60)
    monkeypatch.setattr(T, "path_csv", real_csv)

    def hidden_after_part(path, data):
        part = real_part(path, data)
        favs.source_.hidden_ids.add(PLANE)
        return part

    monkeypatch.setattr(exchange, "write_part", hidden_after_part)
    status, prepared = await favs.prepare_export(PLANE, None, None)
    assert await favs.export_one(prepared, target, "gpx", "path", "Credit") == (409, {"error": HIDDEN_ONE_WORDS})
    assert not target.exists() and not list(out.glob("*"))
    await favs.close()


async def test_text_utf8_cannot_hold_is_written_plainly_and_a_failure_says_so(home, tmp_path, monkeypatch):
    favs = await seeded(home, voyage_points())
    status, prepared = await favs.prepare_export(SHIP, None, None)
    target = tmp_path / "out.csv"
    status, answer = await favs.export_one(prepared, target, "csv", "path", "Credit: feed \ud800 one")
    assert status == 200 and "# Credit: feed ? one" in target.read_bytes().decode("utf-8")

    def fails(*args):
        raise UnicodeError("made-up")

    monkeypatch.setattr(T, "path_gpx", fails)
    assert await favs.export_one(prepared, tmp_path / "x.gpx", "gpx", "path", "C") == \
        (500, {"error": NOT_WRITTEN_ONE_WORDS})
    await favs.close()


async def test_trips_are_kept_until_the_points_change(home, monkeypatch):
    favs = await seeded(home, voyage_points())
    worked = []
    real = T.trips_of

    def counted(*args):
        worked.append(1)
        return real(*args)

    monkeypatch.setattr(T, "trips_of", counted)
    first = (await favs.trips(SHIP))[1]
    assert (await favs.trips(SHIP))[1] == first and len(worked) == 1
    await favs.seed_for_tests(SHIP, [(int(NOW) + 600, 10.5, 20.0, 12.0, 90.0, None)])
    await favs.trips(SHIP)
    assert len(worked) == 2
    assert await favs.clear()
    assert (await favs.trips(SHIP))[1]["trips"] == [] and len(worked) == 3
    await favs.close()


async def test_from_zero_means_from_the_start_on_both_routes(start, home, tmp_path):
    client = await start(source="fake")
    await fleet_in(client, 0)
    engine = client.engine
    ship_id = pick(engine, 0)
    assert (await client.post("/api/favourites", json={"id": ship_id}, headers=page(client))).status == 201
    await client.post("/api/test/favourites", json={"seed": {"id": ship_id, "points": [list(p) for p in voyage_points()]}})
    reply = await client.get(f"/api/favourites/{ship_id}/path?from=0", headers=page(client, write=False))
    assert reply.status == 200 and (await reply.json())["total"] >= len(voyage_points())
    engine.use_file_boxes(StandInBoxes(save=tmp_path / "zero.csv"))
    reply = await client.post(f"/api/favourites/{ship_id}/export", json={"format": "csv", "what": "path", "from": 0},
                              headers=page(client))
    assert reply.status == 200 and (tmp_path / "zero.csv").is_file()
