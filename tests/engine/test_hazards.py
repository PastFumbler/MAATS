"""The natural hazards: the three readers, the store's pacing, the 180 degree
line, the alerts and the routes (docs/ARCHITECTURE.md, "Natural hazards").

No network: USGS, NASA EONET and the Weather Service are played by a
stand-in server on 127.0.0.1. Every earthquake, event and warning below is
made up, in the shape of the real answers; nothing real is copied here.
"""

import asyncio
import json
import time
from datetime import datetime, timedelta, timezone

import pytest
from aiohttp import web

from engine import user_agent
from engine.cameras.base import Busy, SourceError
from engine.hazards import ALL_SOURCE_IDS, ID_PATTERN, KINDS, LIVE_IDS, HazardsStore, make_hazards
from engine.hazards import eonet, nws, usgs
from engine.hazards.base import AREA_POINTS_MOST, RETRY_MOST, RING_POINTS_MOST, hazard, link_ok, place_of, unwrap
from engine.hazards.store import ALERT_FRESH_SECONDS, ALERT_LIST_SECONDS, ALERTED_MOST
from engine.news.fetch import Fetcher

from conftest import layers, next_message, open_ws

NOW = datetime(2026, 12, 6, 18, 0, tzinfo=timezone.utc).timestamp()
HOUR = 3600.0
LOCAL = ("127.0.0.1",)
HAZARD_KEYS = {"id", "kind", "source_id", "title", "severity", "lat", "lon", "time", "until", "place", "facts",
               "site", "credit", "credit_link", "area", "track", "alert", "notice", "level", "agency",
               "also"}


def iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace("+00:00", "Z")


def local_iso(seconds: float) -> str:
    """As the Weather Service writes it: with the zone of the office."""
    zone = timezone(timedelta(hours=-6))
    return datetime.fromtimestamp(seconds, zone).isoformat()


# ------------------------------------------------------------- made-up answers

def quake(own="tt1000aa", mag=4.2, lon=20.5, lat=10.25, depth=12.0, when=NOW - HOUR, alert=None, tsunami=0,
          kind="earthquake", url=None, status="reviewed"):
    return {"type": "Feature", "id": own,
            "properties": {"mag": mag, "place": "12 km N of Testville", "time": when * 1000,
                           "url": url or f"https://earthquake.usgs.gov/earthquakes/eventpage/{own}",
                           "alert": alert, "tsunami": tsunami, "status": status, "magType": "mww",
                           "type": kind, "title": f"M {mag} - 12 km N of Testville"},
            "geometry": {"type": "Point", "coordinates": [lon, lat, depth]}}


def quakes(*features) -> bytes:
    return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode()


def event(number=1, category="severeStorms", title="Typhoon Testname", points=None, sources=None):
    return {"id": f"EONET_{number}", "title": title, "closed": None,
            "categories": [{"id": category, "title": category}],
            "sources": sources if sources is not None else [{"id": "JTWC", "url": "https://www.metoc.navy.mil/jtwc/x"}],
            "geometry": points if points is not None else [
                {"magnitudeValue": 70, "magnitudeUnit": "kts", "date": iso(NOW - 2 * HOUR), "type": "Point",
                 "coordinates": [150.0, 15.0]}]}


def events(*listed) -> bytes:
    return json.dumps({"title": "EONET Events", "events": list(listed)}).encode()


def square(lon, lat, size=0.2):
    return [[lon - size, lat - size], [lon + size, lat - size], [lon + size, lat + size], [lon - size, lat + size],
            [lon - size, lat - size]]


def warning(event_name="Tornado Warning", number=52, lon=-86.8, lat=33.5, sent=NOW - 600, expires=NOW + HOUR,
            ends=None, kind="Alert", geometry="default", damage=None, office="KBMX", status="Actual"):
    phen = {"Tornado Warning": "TO", "Flash Flood Warning": "FF", "Flood Warning": "FL"}.get(event_name, "SV")
    parameters = {"VTEC": [f"/O.NEW.{office}.{phen}.W.{number:04d}.000000T0000Z-261206T2330Z/"]}
    if damage:
        parameters["flashFloodDamageThreat"] = [damage]
    return {"id": f"https://api.weather.gov/alerts/urn:oid:test.{number}.{sent}", "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [square(lon, lat)]} if geometry == "default" else geometry,
            "properties": {"id": f"urn:oid:test.{number}.{sent}", "event": event_name, "status": status,
                           "messageType": kind, "areaDesc": "Testcounty, AL", "sent": local_iso(sent),
                           "expires": local_iso(expires), "ends": local_iso(ends) if ends else None,
                           "severity": "Extreme", "certainty": "Observed", "senderName": "NWS Testville",
                           "headline": f"{event_name} issued", "parameters": parameters}}


def warnings(*features) -> bytes:
    return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode()


# ------------------------------------------------------------------ stand-in

class StandIn:
    """The three services: `files` maps a path to its bytes. It sends a
    Last-Modified and an ETag and answers 304 to a matching one."""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.status: dict[str, int] = {}
        self.headers: dict[str, dict] = {}
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        if request.path in self.status:
            return web.Response(status=self.status[request.path], headers=self.headers.get(request.path, {}))
        body = self.files.get(request.path)
        if body is None:
            return web.Response(status=404)
        tag = f'"{abs(hash(body)) % 10 ** 12}"'
        if request.headers.get("If-None-Match") == tag or request.headers.get("If-Modified-Since") == tag:
            return web.Response(status=304)
        return web.Response(body=body, headers={"ETag": tag, "Last-Modified": tag})

    def paths(self) -> list[str]:
        return [request.path for request in self.seen]


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


def live_sources(service):
    quakes_source, events_source, warnings_source = usgs.UsgsQuakes(), eonet.NasaEonet(), nws.NwsAlerts()
    quakes_source.day_url, quakes_source.week_url = f"{service.base}/usgs/day", f"{service.base}/usgs/week"
    events_source.others_url, events_source.fires_url = f"{service.base}/eonet/others", f"{service.base}/eonet/fires"
    warnings_source.url = f"{service.base}/nws"
    for source in (quakes_source, events_source, warnings_source):
        source.hosts = LOCAL
    service.files.update({"/usgs/day": quakes(quake()), "/usgs/week": quakes(), "/eonet/others": events(event()),
                          "/eonet/fires": events(), "/nws": warnings(warning())})
    return [quakes_source, events_source, warnings_source]


async def wait_for(check, timeout=5.0):
    async with asyncio.timeout(timeout):
        while not check():
            await asyncio.sleep(0.01)


# ------------------------------------------------------------------- USGS

def test_usgs_reads_the_earthquakes_and_their_severity():
    found = usgs.read(quakes(
        quake("tt1", mag=4.2), quake("tt2", mag=6.1), quake("tt3", mag=7.3), quake("tt4", mag=5.5, alert="yellow"),
        quake("tt5", mag=6.4, alert="orange"), quake("tt6", mag=5.0, tsunami=1), quake("tt7", kind="quarry blast"),
    ), "usgs-quakes")
    by_own = {key.split(":")[2]: record for key, record in found.items()}
    assert set(by_own) == {"tt1", "tt2", "tt3", "tt4", "tt5", "tt6"}            # the quarry blast is left out
    assert {own: record["severity"] for own, record in by_own.items()} == {
        "tt1": 1, "tt2": 2, "tt3": 3, "tt4": 2, "tt5": 3, "tt6": 1}             # the tsunami mark raises nothing
    assert {own for own, record in by_own.items() if record["alert"]} == {"tt2", "tt3", "tt4", "tt5"}
    one = by_own["tt2"]
    assert set(one) == HAZARD_KEYS | {"link"} and ID_PATTERN.match(one["id"])
    assert one["kind"] == "earthquake" and one["title"] == "M 6.1 earthquake" and one["place"] == "12 km N of Testville"
    assert one["time"] == NOW - HOUR and one["until"] is None and one["credit"] == "USGS"
    assert one["site"] == "earthquake.usgs.gov" and one["link"].endswith("/eventpage/tt2")
    assert ["Depth", "12 km"] in one["facts"] and ["Magnitude", "6.1 (mww)"] in one["facts"]
    assert any(label == "Tsunami mark" for label, _ in by_own["tt6"]["facts"])


def test_usgs_skips_what_it_cannot_use():
    for body in (b"not json", b"[]", b'{"features": 3}'):
        with pytest.raises(SourceError):
            usgs.read(body, "usgs-quakes")
    bad = [quake("tt1", lon=600.0), quake("tt2", mag="big"), quake("TT 3"), quake("tt4", url="https://elsewhere.example/x"),
           {"id": "tt5"}, "nonsense", quake("tt6", mag=float("nan"))]
    found = usgs.read(quakes(*bad), "usgs-quakes")
    assert list(found) == ["h:usgs-quakes:tt4"] and found["h:usgs-quakes:tt4"]["link"] is None
    page = quake("tt9")
    page["properties"]["place"] = "<b>Test</b>ville‮" + "x" * 500
    record = usgs.read(quakes(page), "usgs-quakes")["h:usgs-quakes:tt9"]
    assert "<" not in record["place"] and "‮" not in record["place"] and len(record["place"]) <= 120


# ------------------------------------------------------------------ EONET

def test_eonet_reads_the_kinds_and_leaves_out_the_old_and_the_planned():
    point = lambda days, magnitude=None, unit=None, lon=10.0, lat=10.0: {
        "magnitudeValue": magnitude, "magnitudeUnit": unit, "date": iso(NOW - days * 24 * HOUR), "type": "Point",
        "coordinates": [lon, lat]}
    found = eonet.read(events(
        event(1, "severeStorms", "Typhoon One", [point(1, 50, "kts"), point(0.5, 100, "kts")]),
        event(2, "wildfires", "Wildfire Big, Testland", [point(2, 150_000, "acres")], sources=[{"id": "IRWIN", "url": "https://irwin.doi.gov/observer/"}]),
        event(3, "wildfires", "Prescribed Fire 77 RX, Testland", [point(1, 500, "acres")]),
        event(4, "wildfires", "Wildfire Old, Testland", [point(20, 500, "acres")]),
        event(5, "volcanoes", "Testmount Volcano", [point(300)], sources=[{"id": "SIVolcano", "url": "https://volcano.si.edu/volcano.cfm?vn=1"}]),
        event(6, "seaLakeIce", "Iceberg T1", [point(30, 250, "NM^2")], sources=[{"id": "NATICE", "url": "https://usicecenter.gov/x"}]),
        event(7, "seaLakeIce", "Iceberg T2", [point(800, 250, "NM^2")]),
        event(8, "floods", "Floods in Testland", [point(1)], sources=[{"id": "GDACS", "url": "https://www.gdacs.org/x"}]),
        event(9, "dustHaze", "Dust over Testland", [point(1)]),
        event(10, "severeStorms", "Cyclone Two", [point(1, 30, "kts")]),
        event(11, "wildfires", "Prescribed Fire Unit 5, Testcounty, Testland", [point(1, 500, "acres")]),
        event(12, "wildfires", "PRESCRIBED BURN 4, Testland", [point(1, 500, "acres")]),
    ), "nasa-eonet", NOW)
    by_number = {int(key.rsplit("_", 1)[1]): record for key, record in found.items()}
    assert set(by_number) == {1, 2, 5, 6, 8, 10}          # planned burn, old fire, old iceberg, dust: left out
    assert {number: (record["kind"], record["severity"], record["alert"]) for number, record in by_number.items()} == {
        1: ("storm", 3, True), 2: ("wildfire", 3, False), 5: ("volcano", 2, False), 6: ("ice", 1, False),
        8: ("flood", 2, False), 10: ("storm", 1, False)}
    assert by_number[1]["time"] == NOW - 12 * HOUR and ["Wind", "100 knots (185 km/h)"] in by_number[1]["facts"]
    assert by_number[1]["credit"] == "NASA EONET, from Joint Typhoon Warning Center"
    assert by_number[1]["site"] == "www.metoc.navy.mil"
    assert by_number[5]["site"] == "volcano.si.edu" and by_number[6]["site"] == "usicecenter.gov"
    assert by_number[8]["site"] is None and by_number[8]["link"] is None       # GDACS pages are never opened
    assert by_number[8]["credit"] == "NASA EONET, from GDACS"
    assert ["Burnt area", "150,000 acres (607 km²)"] in by_number[2]["facts"]
    for body in (b"<html>", b'{"events": {}}'):
        with pytest.raises(SourceError):
            eonet.read(body, "nasa-eonet", NOW)


async def test_eonet_leaves_out_a_point_far_from_the_region_its_title_names(service, fetcher):
    # The same check as the News list's (engine/news/placecheck.py), with the made-up place list: the
    # region "Brodsko Uplands" has its towns in Bohemia, so a fire of that name off West Africa is left out.
    from engine.placedb import open_fake
    point = lambda lon, lat: [{"magnitudeValue": 40, "magnitudeUnit": "acres", "date": iso(NOW - 2 * HOUR),
                               "type": "Point", "coordinates": [lon, lat]}]
    source = eonet.NasaEonet(open_fake())
    source.others_url, source.fires_url, source.hosts = f"{service.base}/others", f"{service.base}/fires", LOCAL
    service.files.update({"/others": events(), "/fires": events(
        event(1, "wildfires", "Wildfire Test, Brodsko Uplands", point(15.27, 49.95)),
        event(2, "wildfires", "Wildfire Wrong, Brodsko Uplands", point(1.0, 3.0)),
        event(3, "wildfires", "Wildfire Nowhere, Nowhereland", point(1.0, 3.0)))})
    await source.fetch(fetcher, NOW)
    assert sorted(source.items) == ["h:nasa-eonet:EONET_1", "h:nasa-eonet:EONET_3"]
    # Without the place lists every point is kept.
    plain = eonet.NasaEonet()
    plain.others_url, plain.fires_url, plain.hosts = source.others_url, source.fires_url, LOCAL
    await plain.fetch(fetcher, NOW)
    assert len(plain.items) == 3


def test_a_storm_track_across_the_180_degree_line_is_drawn_the_short_way():
    points = [{"magnitudeValue": 70, "magnitudeUnit": "kts", "date": iso(NOW - (5 - step) * HOUR), "type": "Point",
               "coordinates": [lon, 14.0 + step]} for step, lon in enumerate((177.0, 178.5, 179.9, -179.2, -177.5))]
    record = eonet.read(events(event(1, points=points)), "nasa-eonet", NOW)["h:nasa-eonet:EONET_1"]
    assert record["lon"] == -177.5 and record["lat"] == 18.0       # the symbol: the latest point, as published
    assert [point[0] for point in record["track"]] == [177.0, 178.5, 179.9, 180.8, 182.5]
    assert unwrap([(-179.0, 0.0), (179.0, 1.0)]) == [[-179.0, 0.0], [-181.0, 1.0]]


# -------------------------------------------------------------------- NWS

def test_nws_reads_the_warnings_with_their_outlines():
    found = nws.read(warnings(
        warning("Tornado Warning", 52),
        warning("Flash Flood Warning", 10, lon=-95.0, lat=29.0),
        warning("Flash Flood Warning", 11, lon=-96.0, lat=30.0, damage="CATASTROPHIC"),
        warning("Flood Warning", 12, lon=-90.0, lat=35.0, ends=NOW + 2 * HOUR, expires=NOW + HOUR),
        warning("Tornado Warning", 53, geometry=None),                          # no polygon: not on the map
        warning("Tornado Warning", 54, expires=NOW - 60),                       # its time is up
        warning("Tornado Warning", 55, kind="Cancel"),
        warning("Tornado Warning", 56, status="Test"),
        warning("Severe Thunderstorm Warning", 57),
    ), "nws-alerts", NOW)
    assert set(found) == {"h:nws-alerts:KBMX-TO-W-0052-2026", "h:nws-alerts:KBMX-FF-W-0010-2026",
                          "h:nws-alerts:KBMX-FF-W-0011-2026", "h:nws-alerts:KBMX-FL-W-0012-2026"}
    tornado = found["h:nws-alerts:KBMX-TO-W-0052-2026"]
    assert (tornado["kind"], tornado["severity"], tornado["alert"]) == ("tornado", 3, True)
    assert tornado["until"] == NOW + HOUR and tornado["time"] == NOW - 600
    assert tornado["lon"] == pytest.approx(-86.8, abs=0.05) and tornado["lat"] == pytest.approx(33.5, abs=0.05)
    assert len(tornado["area"]) == 1 and len(tornado["area"][0]) == 5
    assert tornado["site"] == "forecast.weather.gov" and "MapClick.php?lat=" in tornado["link"]
    assert tornado["credit"] == "US National Weather Service" and tornado["place"] == "Testcounty, AL"
    flash = found["h:nws-alerts:KBMX-FF-W-0010-2026"]
    emergency = found["h:nws-alerts:KBMX-FF-W-0011-2026"]
    flood = found["h:nws-alerts:KBMX-FL-W-0012-2026"]
    assert (flash["kind"], flash["severity"], flash["alert"]) == ("flood", 2, False)
    assert (emergency["severity"], emergency["alert"]) == (3, True)
    assert (flood["severity"], flood["alert"], flood["until"]) == (1, False, NOW + 2 * HOUR)   # `ends` before `expires`
    for body in (b"", b'{"features": null}'):
        with pytest.raises(SourceError):
            nws.read(body, "nws-alerts", NOW)


def test_an_update_keeps_the_warnings_id_and_outlines_are_bounded():
    first = warning("Tornado Warning", 60, sent=NOW - 1200)
    update = warning("Tornado Warning", 60, sent=NOW - 300, kind="Update", lon=-86.5)
    found = nws.read(warnings(first, update), "nws-alerts", NOW)
    assert list(found) == ["h:nws-alerts:KBMX-TO-W-0060-2026"]
    assert found["h:nws-alerts:KBMX-TO-W-0060-2026"]["time"] == NOW - 300     # the latest
    big = [[-90.0 + index * 0.001, 30.0 + (index % 7) * 0.001] for index in range(4000)] + [[-90.0, 30.0]]
    many = {"type": "MultiPolygon", "coordinates": [[big]] * 20}
    record = nws.read(warnings(warning("Flood Warning", 61, geometry=many)), "nws-alerts", NOW)
    rings = next(iter(record.values()))["area"]
    assert all(len(ring) <= RING_POINTS_MOST for ring in rings)
    assert sum(len(ring) for ring in rings) <= AREA_POINTS_MOST
    no_vtec = warning("Flood Warning", 62)
    no_vtec["properties"]["parameters"] = {}
    own = next(iter(nws.read(warnings(no_vtec), "nws-alerts", NOW))).split(":")[2]
    assert len(own) == 12 and int(own, 16) >= 0


def test_an_outline_across_the_180_degree_line_runs_on():
    ring = [[179.0, 51.5], [-178.5, 51.5], [-178.5, 52.4], [179.0, 52.4], [179.0, 51.5]]
    found = nws.read(warnings(warning("Flood Warning", 70, geometry={"type": "Polygon", "coordinates": [ring]})),
                     "nws-alerts", NOW)
    record = next(iter(found.values()))
    assert [point[0] for point in record["area"][0]] == [179.0, 181.5, 181.5, 179.0, 179.0]
    assert record["lon"] == pytest.approx(-179.8, abs=0.3)            # the middle, written as a longitude


# ---------------------------------------------------------- odd records, links

def test_a_longitude_a_little_past_the_180_degree_line_is_brought_back():
    assert place_of(190.0, 10.0) == (-170.0, 10.0) and place_of(-200.0, 10.0) == (160.0, 10.0)
    assert place_of(180.0, 0.0) == (180.0, 0.0) and place_of(-180.0, 0.0) == (-180.0, 0.0)
    for lon, lat in ((540.0, 0.0), (-540.0, 0.0), (600.0, 0.0), (10.0, 91.0), (float("nan"), 0.0), (True, 0.0)):
        assert place_of(lon, lat) is None, (lon, lat)
    record = usgs.read(quakes(quake("tt1", lon=190.0)), "usgs-quakes")["h:usgs-quakes:tt1"]
    assert (record["lon"], record["lat"]) == (-170.0, 10.25)


def test_a_link_is_kept_only_when_it_is_plain():
    hosts = ("reliefweb.int", "earthquake.usgs.gov")
    assert link_ok("https://reliefweb.int/report/x?a=1#top", hosts) == "https://reliefweb.int/report/x?a=1#top"
    assert link_ok("https://ReliefWeb.INT/report", hosts) == "https://reliefweb.int/report"     # built again
    for wrong in ("https://www.gdacs.org\\@reliefweb.int/report",        # a browser goes to www.gdacs.org
                  "https://reliefweb.int\\report",
                  "https://someone@reliefweb.int/report", "https://www.gdacs.org@reliefweb.int/report",
                  "https://someone:secret@reliefweb.int/report",
                  "https://reliefweb.int:8443/report", "https://reliefweb.int:443/report",
                  "https://www.gdacs.org/report", "https://reliefweb.int.example/report",
                  "http://reliefweb.int/report", "https:///report", "https://reliefweb.int/a b", 3, None):
        assert link_ok(wrong, hosts) is None, wrong
    tricked = event(1, sources=[{"id": "GDACS", "url": "https://www.gdacs.org\\@reliefweb.int/report"}])
    record = eonet.read(events(tricked), "nasa-eonet", NOW)["h:nasa-eonet:EONET_1"]
    assert record["link"] is None and record["site"] is None
    assert link_ok("https://www.gdacs.org/report/1", eonet.LINK_HOSTS) is None


def test_one_odd_record_leaves_the_rest_of_the_answer_alone():
    pager = quake("tt2", mag=4.0)
    pager["properties"]["alert"] = []                                  # not a colour: no damage estimate
    found = usgs.read(quakes(quake("tt1", mag=6.2), pager, quake("tt3", mag=4.5)), "usgs-quakes")
    assert sorted(found) == ["h:usgs-quakes:tt1", "h:usgs-quakes:tt2", "h:usgs-quakes:tt3"]
    assert found["h:usgs-quakes:tt1"]["severity"] == 2 and found["h:usgs-quakes:tt2"]["severity"] == 1
    assert not any(label.startswith("Damage") for label, _ in found["h:usgs-quakes:tt2"]["facts"])

    listed = event(2, title="Typhoon Listed")
    listed["categories"] = [{"id": ["severeStorms"]}]                   # left out
    numbered = event(3, title="Typhoon Numbered", sources=5)            # read, without its sources
    found = eonet.read(events(event(1), listed, numbered, event(4, title="Typhoon Four")), "nasa-eonet", NOW)
    assert sorted(found) == ["h:nasa-eonet:EONET_1", "h:nasa-eonet:EONET_3", "h:nasa-eonet:EONET_4"]
    assert found["h:nasa-eonet:EONET_3"]["credit"] == "NASA EONET" and found["h:nasa-eonet:EONET_3"]["link"] is None

    odd_event = warning("Tornado Warning", 81)
    odd_event["properties"]["event"] = ["Tornado Warning"]              # left out
    odd_hail = warning("Tornado Warning", 82)
    odd_hail["properties"]["parameters"]["maxHailSize"] = ["\u00b2"]     # a digit to isdigit(), not to float()
    hail = warning("Tornado Warning", 83)
    hail["properties"]["parameters"]["maxHailSize"] = ["1.75"]
    found = nws.read(warnings(warning("Tornado Warning", 80), odd_event, odd_hail, hail), "nws-alerts", NOW)
    assert sorted(found) == ["h:nws-alerts:KBMX-TO-W-0080-2026", "h:nws-alerts:KBMX-TO-W-0082-2026",
                             "h:nws-alerts:KBMX-TO-W-0083-2026"]
    assert not any(label == "Hail up to" for label, _ in found["h:nws-alerts:KBMX-TO-W-0082-2026"]["facts"])
    assert ["Hail up to", "1.75 inches"] in found["h:nws-alerts:KBMX-TO-W-0083-2026"]["facts"]


@pytest.mark.parametrize("reader, body, marker, own, extra", [
    (usgs, quakes(quake("tt1"), quake("tt2"), quake("tt3")), '"tt2"', "tt2", ()),
    (eonet, events(event(1), event(2), event(3)), '"EONET_2"', "EONET_2", (NOW,)),
    (nws, warnings(warning(number=1), warning(number=2), warning(number=3)), "test.2.", "KBMX-TO-W-0002-2026", (NOW,)),
])
@pytest.mark.parametrize("error", [TypeError, ValueError, KeyError, AttributeError])
def test_a_record_that_cannot_be_read_is_left_out_alone(monkeypatch, reader, body, marker, own, extra, error):
    real = reader._one

    def stumbling(record, source_id, *rest):
        if marker in json.dumps(record):
            raise error("a shape nobody thought of")
        return real(record, source_id, *rest)
    monkeypatch.setattr(reader, "_one", stumbling)
    found = reader.read(body, "src", *extra)
    assert len(found) == 2 and not any(key.endswith(f":{own}") for key in found)


# ------------------------------------------------------------------ the store

async def test_nothing_is_asked_while_the_layer_is_off(service, fetcher):
    store = HazardsStore(live_sources(service), fetcher=fetcher, clock=Clock())
    await asyncio.sleep(0.2)
    assert service.seen == [] and store.listing() == {"on": False, "rev": 0, "hazards": [], "alerts": [],
                                                      "outbreaks": []}
    assert [entry["state"] for entry in store.status()] == ["off", "off", "off"]
    await store.start()
    try:
        await wait_for(lambda: len(service.seen) >= 5)
        assert sorted(service.paths()) == ["/eonet/fires", "/eonet/others", "/nws", "/usgs/day", "/usgs/week"]
        await wait_for(lambda: len(store.hazards()) == 3)
        assert {record["kind"] for record in store.hazards()} == {"earthquake", "storm", "tornado"}
        assert all("link" not in record for record in store.hazards())
        assert [entry["state"] for entry in store.status()] == ["live", "live", "live"]
    finally:
        await store.stop()
    asked = len(service.seen)
    await asyncio.sleep(0.2)
    assert len(service.seen) == asked and store.hazards() == []
    agents = {request.path: request.headers["User-Agent"] for request in service.seen}
    assert agents["/nws"] == user_agent(with_address=True) and "github.com" in agents["/nws"]
    assert agents["/usgs/day"] == agents["/eonet/others"] == user_agent()
    accepted = {request.path: request.headers.get("Accept") for request in service.seen}
    assert accepted["/nws"] == "application/geo+json" and accepted["/usgs/day"] == "application/json"
    assert all(request.method == "GET" and not request.cookies for request in service.seen)


async def test_a_source_switched_off_is_not_asked(service, fetcher):
    store = HazardsStore(live_sources(service), fetcher=fetcher, switched_off=["nasa-eonet", "nws-alerts"],
                         clock=Clock())
    await store.start()
    try:
        await wait_for(lambda: len(store.hazards()) == 1)
        await asyncio.sleep(0.1)
        assert set(service.paths()) == {"/usgs/day", "/usgs/week"}
        entries = {entry["id"]: entry for entry in store.status()}
        assert entries["nws-alerts"]["state"] == "off" and entries["nws-alerts"]["enabled"] is False
        store.set_switches(["nasa-eonet"])
        await wait_for(lambda: "/nws" in service.paths())
        await wait_for(lambda: len(store.hazards()) == 2)
    finally:
        await store.stop()


async def test_the_intervals_and_the_back_off(service, fetcher):
    clock = Clock()
    quakes_source, events_source, warnings_source = live_sources(service)
    store = HazardsStore([quakes_source, events_source, warnings_source], fetcher=fetcher, clock=clock)
    assert (quakes_source.period, events_source.period, warnings_source.period) == (300.0, 1800.0, 120.0)
    store._task = object()                 # as if on, without the loop: the rounds are driven by hand
    try:
        await store._poll(quakes_source)
        assert service.paths() == ["/usgs/day", "/usgs/week"]
        assert quakes_source.due_at() == NOW + 300
        clock.now += 300
        await store._poll(quakes_source)                          # the week's list waits its 30 minutes
        assert service.paths()[2:] == ["/usgs/day"]
        assert service.seen[-1].headers.get("If-Modified-Since")  # and the day's answers "not changed"
        service.status["/nws"] = 500
        pauses = []
        for _ in range(8):
            await store._poll(warnings_source)
            pauses.append(warnings_source.due_at() - clock.now)
        assert pauses == [120, 240, 480, 960, 1920, RETRY_MOST, RETRY_MOST, RETRY_MOST]
        assert "trying again in 1 h" in store._state(warnings_source)[1] or "60 min" in warnings_source.detail
        service.status["/nws"] = 429
        service.headers["/nws"] = {"Retry-After": "7200"}
        await store._poll(warnings_source)
        assert warnings_source.due_at() - clock.now == 7200
        del service.status["/nws"]
        await store._poll(warnings_source)
        assert warnings_source.failures == 0 and warnings_source.due_at() == clock.now + 120
    finally:
        store._task = None


async def test_answers_are_bounded_in_size(service, fetcher):
    clock = Clock()
    quakes_source, events_source, warnings_source = live_sources(service)
    warnings_source.max_bytes = 2000
    service.files["/nws"] = warnings(*[warning("Flood Warning", number) for number in range(30)])
    store = HazardsStore([warnings_source], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(warnings_source)
        assert warnings_source.problem.startswith("the answer is larger than")
        assert store._state(warnings_source)[0] == "error"
    finally:
        store._task = None
    assert nws.NwsAlerts.max_bytes == 6 * 1024 * 1024 and eonet.NasaEonet.max_bytes == 4 * 1024 * 1024


async def test_a_warning_leaves_the_map_when_its_time_is_up(service, fetcher):
    clock = Clock()
    sources = live_sources(service)
    service.files["/nws"] = warnings(warning("Tornado Warning", 52, expires=NOW + 600),
                                     warning("Flood Warning", 53, expires=NOW + HOUR, ends=NOW + 1200))
    store = HazardsStore([sources[2]], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(sources[2])
        assert len(store.hazards()) == 2
        clock.now = NOW + 601
        assert [record["kind"] for record in store.hazards()] == ["flood"]   # before any new answer
        clock.now = NOW + 1201
        assert store.hazards() == [] and len(service.seen) == 1
        assert store.open_address("h:nws-alerts:KBMX-FL-W-0053-2026") is None
    finally:
        store._task = None


# ------------------------------------------------------------------- alerts

def made_up_source(source_id="usgs-quakes"):
    from engine.hazards.base import HazardSource

    class Made(HazardSource):
        id, label, credit = source_id, "Made up", "Made up"
        period = 60.0

        def __init__(self):
            super().__init__()
            self.next_items: dict[str, dict] = {}
            self.error: Exception | None = None

        async def fetch(self, fetcher, now):
            if self.error is not None:
                raise self.error
            self.items = dict(self.next_items)
    return Made()


def made_quake(own, severity=3, when=NOW, source_id="usgs-quakes"):
    return hazard(source_id, own, "earthquake", title="M 7.0 earthquake", severity=severity, lat=1.0, lon=2.0,
                  time=when, credit="Made up", alert=severity >= 2)


async def test_alerts_come_once_and_never_from_the_first_answer():
    clock = Clock()
    source = made_up_source()
    store = HazardsStore([source], clock=clock)
    store._task = object()
    try:
        source.next_items = {record["id"]: record for record in (made_quake("q1"), made_quake("q2", severity=1))}
        await store._poll(source)
        assert store.listing()["alerts"] == []                              # the first answer only fills
        new = made_quake("q3", when=NOW - 60)
        old = made_quake("q4", when=NOW - ALERT_FRESH_SECONDS - 60)            # arrived late: too old to flash
        crossed = made_quake("q2", severity=2)                                 # crossed the line since
        source.next_items.update({new["id"]: new, old["id"]: old, crossed["id"]: crossed})
        clock.now += 60
        await store._poll(source)
        alerts = store.listing()["alerts"]
        assert sorted(alert[0] for alert in alerts) == ["h:usgs-quakes:q2", "h:usgs-quakes:q3"]
        one = next(alert for alert in alerts if alert[0] == "h:usgs-quakes:q3")
        assert one == ["h:usgs-quakes:q3", 3, "earthquake", "M 7.0 earthquake", "Made up", NOW - 60, NOW + 60, 1.0, 2.0]
        clock.now += 60
        await store._poll(source)
        assert len(store.listing()["alerts"]) == 2                          # the same ones, not again
        clock.now += ALERT_LIST_SECONDS
        store._look()
        assert store.listing()["alerts"] == []                              # listed for 10 minutes
        await store._poll(source)
        assert store.listing()["alerts"] == []
    finally:
        store._task = None
    # Off and on again, the source due: its first answer fills again, even with a new big one in it
    # (so the rule was set back); what was alerted stays alerted.
    clock.now = source.due_at()
    fresh = made_quake("q6", when=clock.now)
    source.next_items[fresh["id"]] = fresh
    await store.start()
    try:
        await wait_for(lambda: source.id in store._filled)
        await store._poll(source)
        assert store.listing()["alerts"] == [] and fresh["id"] in store.alerted
        later = made_quake("q5", when=clock.now)
        source.next_items[later["id"]] = later
        clock.now += 60
        await store._poll(source)
        assert [alert[0] for alert in store.listing()["alerts"]] == ["h:usgs-quakes:q5"]
    finally:
        await store.stop()


async def test_what_a_failing_source_held_does_not_count_as_its_first_answer():
    """A source that answered, then failed, and is waiting to try again as
    the layer comes back on: its next real answer is its first, and only fills."""
    clock = Clock()
    source = made_up_source()
    store = HazardsStore([source], clock=clock)
    store._task = object()
    try:
        old = made_quake("q1")
        source.next_items = {old["id"]: old}
        await store._poll(source)                                   # answered at NOW
        source.error = SourceError("the service is down")
        for _ in range(2):
            clock.now = source.due_at()
            await store._poll(source)                               # failed: it waits 60 s, then 120 s
    finally:
        store._task = None
    clock.now += 30
    assert source.problem and source.due_at() > clock.now and clock.now - source.answered > source.period
    new = made_quake("q2", when=clock.now)
    source.next_items[new["id"]] = new
    source.error = None
    await store.start()
    try:
        assert source.id not in store._filled and new["id"] not in store.alerted
        clock.now = source.due_at()
        await store._poll(source)
        assert store.listing()["alerts"] == [] and new["id"] in store.alerted     # it only filled
        later = made_quake("q3", when=clock.now)
        source.next_items[later["id"]] = later
        clock.now += 60
        await store._poll(source)
        assert [alert[0] for alert in store.listing()["alerts"]] == ["h:usgs-quakes:q3"]
    finally:
        await store.stop()


def test_a_long_run_of_failures_waits_an_hour_and_never_overflows():
    source = made_up_source()
    source.failures = 5000
    for _ in range(3):
        assert source.failed(SourceError("down"), NOW) == RETRY_MOST
    assert source.due_at() == NOW + RETRY_MOST and source.failures == 5003


async def test_the_remembered_ids_are_pruned():
    clock = Clock()
    source = made_up_source()
    store = HazardsStore([source], clock=clock)
    store.alerted = {f"h:usgs-quakes:x{number}": NOW - 8 * 24 * HOUR for number in range(10)}
    store.alerted.update({f"h:usgs-quakes:y{number}": NOW - number for number in range(ALERTED_MOST + 50)})
    store._prune(NOW)
    assert len(store.alerted) == ALERTED_MOST and not any(":x" in key for key in store.alerted)
    assert "h:usgs-quakes:y0" in store.alerted and f"h:usgs-quakes:y{ALERTED_MOST + 49}" not in store.alerted


# ------------------------------------------------------------- the made-up source

async def test_the_made_up_hazards_have_every_kind_and_cross_the_180_degree_line():
    fetcher = Fetcher()
    store = make_hazards("fake", type("News", (), {"fetcher": fetcher})())
    await store.start()
    try:
        await wait_for(lambda: len(store.hazards()) == 24)          # 16 hazards and 8 outbreak symbols
        found = store.hazards()
        assert {record["kind"] for record in found} == set(KINDS)
        assert any(record["track"] and max(point[0] for point in record["track"]) > 180 for record in found)
        assert any(record["area"] and max(point[0] for point in record["area"][0]) > 180 for record in found)
        assert any(abs(record["lon"]) > 179 for record in found)
        assert all(set(record) == HAZARD_KEYS and ID_PATTERN.match(record["id"]) for record in found)
        first = [record["id"] for record in found]
        assert fetcher.requests == 0
    finally:
        await store.stop()
    again = make_hazards("fake", type("News", (), {"fetcher": Fetcher()})())
    await again.start()
    try:
        await wait_for(lambda: len(again.hazards()) == 24)
        assert [record["id"] for record in again.hazards()] == first      # always the same
    finally:
        await again.stop()
    nothing = make_hazards("none", type("News", (), {"fetcher": Fetcher()})())
    await nothing.start()
    assert nothing.hazards() == [] and nothing.status() == []
    await nothing.stop()
    assert LIVE_IDS == ("usgs-quakes", "nasa-eonet", "nws-alerts", "cdc-notices", "thp-outbreaks", "who-don")
    assert {"fake-hazards", "fake-outbreaks"} <= ALL_SOURCE_IDS
    assert "gdacs" not in " ".join(ALL_SOURCE_IDS)


# ------------------------------------------------------------------ the routes

async def test_the_layer_the_route_and_the_message(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["layers"] == layers() and list(state["layers"]).index("hazards") == 7
    assert state["settings"]["hazards_on"] is False and state["settings"]["hazards_off"] == []
    entry = next(entry for entry in state["sources"] if entry["id"] == "fake-hazards")
    assert entry["kind"] == "hazards" and entry["state"] == "off" and entry["enabled"] is True
    assert await (await client.get("/api/hazards")).json() == {"on": False, "rev": 0, "hazards": [], "alerts": [],
                                                               "outbreaks": []}
    ws = await open_ws(client)
    answer = await client.post("/api/layers", json={"hazards": True})
    assert await answer.json() == layers(hazards=True)
    message = await next_message(ws, "hazards")
    while len(message["hazards"]) < 24:                 # the made-up outbreaks may come a round later
        message = await next_message(ws, "hazards", timeout=8)
    assert {record["kind"] for record in message["hazards"]} == set(KINDS) and message["alerts"] == []
    assert len(message["outbreaks"]) == 13 and all("link" not in notice for notice in message["outbreaks"])
    listing = await (await client.get("/api/hazards")).json()
    assert listing["on"] is True and listing["rev"] == message["rev"] and listing["hazards"] == message["hazards"]
    await client.post("/api/layers", json={"hazards": False})
    message = await next_message(ws, "hazards")
    while message["rev"] != 0:
        message = await next_message(ws, "hazards")
    assert message == {"t": "hazards", "rev": 0, "hazards": [], "alerts": [], "outbreaks": []}
    await ws.close()


async def test_an_arriving_hazard_is_an_alert_once(start):
    client = await start(source="fake")
    assert (await client.post("/api/test/hazards", json={"arrive": True})).status == 409     # layer off
    await client.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: client.engine.hazards.hazards())
    ws = await open_ws(client)
    await next_message(ws, "hazards")
    answer = await client.post("/api/test/hazards", json={"arrive": True})
    arrived = (await answer.json())["id"]
    message = await next_message(ws, "hazards", timeout=8)
    assert [alert[0] for alert in message["alerts"]] == [arrived]
    assert message["alerts"][0][1:5] == [3, "earthquake", "M 7.4 earthquake: Tonga Islands (made up)", "Made-up hazards"]
    assert (await client.post("/api/test/hazards", json={"arrive": "yes"})).status == 400
    await ws.close()


async def test_back_on_before_a_source_is_due_its_held_hazards_only_fill(start):
    """The layer off and on again within a source's period: it is not asked
    again, what it holds is on the map at once without flashing, and the next
    new big hazard is an alert."""
    client = await start(source="fake")
    store = client.engine.hazards
    await client.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: store.hazards())
    first = await (await client.post("/api/test/hazards", json={"arrive": True})).json()
    await client.post("/api/layers", json={"hazards": False})
    asked = store.sources[0].requests
    # A new big one held while the layer is off: what is held only fills, so it does not flash either.
    held = store.sources[0].arrive(time.time(), 99)
    assert held["id"] not in store.alerted
    await client.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: store.hazards())
    assert store.sources[0].requests == asked                      # not due: not asked again
    assert store.listing()["alerts"] == []                          # nothing flashes, new or again
    on_map = {record["id"] for record in store.hazards()}
    assert first["id"] in on_map and held["id"] in on_map and held["id"] in store.alerted
    second = await (await client.post("/api/test/hazards", json={"arrive": True})).json()
    assert [alert[0] for alert in store.listing()["alerts"]] == [second["id"]]


async def test_the_open_route_opens_only_what_is_on_the_map(start):
    client = await start(source="fake")
    assert (await client.post("/api/open", json={"hazard": "h:fake-hazards:quake-1"})).status == 404   # layer off
    await client.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: client.engine.hazards.hazards())
    assert (await client.post("/api/open", json={"hazard": "h:fake-hazards:quake-1"})).status == 204
    assert client.engine.hazards.opened == ["https://hazards.example/quake-1"]
    for wrong in ("h:fake-hazards:nothing", "https://elsewhere.example/", "h:fake hazards:x"):
        assert (await client.post("/api/open", json={"hazard": wrong})).status == 404
    assert (await client.post("/api/open", json={"hazard": 3})).status == 400


async def test_the_hazard_settings(start):
    client = await start(source="fake")
    for good in ({"hazards_on": True}, {"hazards_off": ["fake-hazards"]}, {"hazards_off": ["usgs-quakes", "nws-alerts"]}):
        assert (await client.put("/api/settings", json=good)).status == 200
    for bad in ({"hazards_on": "yes"}, {"hazards_off": ["gdacs"]}, {"hazards_off": "usgs-quakes"},
                {"hazards_off": ["usgs-quakes", "usgs-quakes"]}):
        assert (await client.put("/api/settings", json=bad)).status == 400
    await client.put("/api/settings", json={"hazards_off": ["fake-hazards", "fake-outbreaks", "fake-thp"]})
    await client.post("/api/layers", json={"hazards": True})
    await asyncio.sleep(0.2)
    assert client.engine.hazards.hazards() == []
    await client.put("/api/settings", json={"hazards_off": []})
    await wait_for(lambda: client.engine.hazards.hazards())
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["hazards_on"] is True
