"""Windy Webcams: the view-driven source, and the user's key staying where it belongs.

No network and no real key. Windy is played by a small server on this PC that
answers in the exact shape of the real service (Webcams API v3), with
invented cameras. FAKE_KEY is made up.
"""

import json
import logging

import aiohttp
import pytest
from aiohttp import web

from engine import PLAIN_USER_AGENT
from engine.cameras import CameraStore, all_sources
from engine.cameras.base import ViewSource
from engine.cameras.model import make_camera
from engine.cameras.sources import windy
from engine.cameras.sources.windy import WindyWebcams, kind_of, tiles_of
from engine.keys import Keys

FAKE_KEY = "FAKEKEY0123456789abcdefFAKEKEY99"
HELSINKI = (24.6, 60.05, 25.3, 60.35)      # inside the squares (60, 24) and (60, 25)


def webcam(number, lat, lon, categories=("traffic",), status="active", **changes):
    """One camera as Windy sends it (invented)."""
    entry = {
        "title": f"Somewhere: Camera {number}", "viewCount": 1000 - number, "webcamId": number,
        "status": status, "lastUpdatedOn": "2026-12-01T21:42:38.000Z",
        "categories": [{"id": name, "name": name.title()} for name in categories],
        "images": {
            "current": {size: f"https://imgproxy.windy.com/_/{size}/plain/current/{number}/original.jpg?token=t{number}"
                        for size in ("icon", "thumbnail", "preview")},
            "sizes": {"icon": {"width": 48, "height": 48}, "thumbnail": {"width": 200, "height": 112},
                      "preview": {"width": 400, "height": 224}},
            "daylight": {size: f"https://imgproxy.windy.com/_/{size}/plain/daylight/{number}/original.jpg"
                         for size in ("icon", "thumbnail", "preview")}},
        "location": {"city": "Somewhere", "region": "Region", "region_code": "XX.01",
                     "country": "Nowhereland", "country_code": "XX", "continent": "Europe",
                     "continent_code": "EU", "latitude": lat, "longitude": lon},
        "player": {span: f"https://webcams.windy.com/webcams/public/embed/player/{number}/{span}"
                   for span in ("day", "month", "year", "lifetime")},
        "urls": {"detail": f"https://windy.com/webcams/{number}",
                 "edit": f"https://webcams-admin.windy.com/webcams/{number}",
                 "provider": "http://owner.example/"},
    }
    entry.update(changes)
    return entry


class Windy:
    """Plays api.windy.com. Refuses any request without the right key in the header."""

    def __init__(self):
        self.webcams = [webcam(101, 60.17, 24.94, ("port", "city")),
                        webcam(102, 60.20, 24.70, ("traffic",)),
                        webcam(103, 60.30, 25.10, ("airport", "traffic")),
                        webcam(104, 60.10, 25.20, ("meteo", "landscape")),
                        webcam(105, 60.25, 24.80, ("traffic",), status="inactive")]
        self.requests = []             # (path, query, headers) of every request
        self.status = 200
        self.headers = {}
        self.body = None               # sent instead of an honest answer
        self.everything = False        # True: answer every camera, wherever it says it is
        self.token = 0                 # grows with every answer: addresses are fresh each time

    def _seen(self, request):
        self.requests.append((request.path, dict(request.query), dict(request.headers)))
        self.token += 1
        if self.status != 200:
            # A real service might well repeat the key it was sent in its complaint.
            sent = request.headers.get("x-windy-api-key", "")
            return web.Response(status=self.status, headers=self.headers,
                                text=json.dumps({"message": f"trouble with key {sent}"}))
        if request.headers.get("x-windy-api-key") != FAKE_KEY:
            return web.Response(status=401, text=json.dumps({"message": "Unauthorized"}))
        if self.body is not None:
            return web.Response(text=self.body, content_type="application/json")
        return None

    def _fresh(self, entry):
        entry = json.loads(json.dumps(entry))
        if self.everything:
            return entry                # the odd entries of one test, sent as they are
        for size, address in entry["images"]["current"].items():
            entry["images"]["current"][size] = address.split("?")[0] + f"?token=n{self.token}"
        return entry

    async def listing(self, request):
        trouble = self._seen(request)
        if trouble is not None:
            return trouble
        north, east, south, west = (float(value) for value in request.query["bbox"].split(","))
        limit, offset = int(request.query["limit"]), int(request.query.get("offset", 0))
        if limit > 50:
            return web.Response(status=400, text='{"message": ["limit must not be greater than 50"]}')
        inside = [entry for entry in self.webcams
                  if self.everything or (south <= entry["location"]["latitude"] <= north
                                         and west <= entry["location"]["longitude"] <= east)]
        page = [self._fresh(entry) for entry in inside[offset:offset + limit]]
        return web.json_response({"total": len(inside), "webcams": page})

    async def one(self, request):
        trouble = self._seen(request)
        if trouble is not None:
            return trouble
        for entry in self.webcams:
            if str(entry["webcamId"]) == request.match_info["id"]:
                return web.json_response(self._fresh(entry))
        return web.Response(status=404, text='{"message": "Not Found"}')


class Clock:
    def __init__(self):
        self.now = 1764600000.0

    def __call__(self):
        return self.now


@pytest.fixture
async def service(aiohttp_server, monkeypatch):
    monkeypatch.setattr(windy, "MIN_GAP", 0.0)
    stand_in = Windy()
    app = web.Application()
    app.add_routes([web.get("/webcams/api/v3/webcams", stand_in.listing),
                    web.get("/webcams/api/v3/webcams/{id}", stand_in.one)])
    server = await aiohttp_server(app)
    stand_in.api = f"http://127.0.0.1:{server.port}/webcams/api/v3"
    return stand_in


@pytest.fixture
def source(service):
    clock = Clock()
    made = WindyWebcams(FAKE_KEY, redact=Keys({"windy_webcams": FAKE_KEY}).redact, clock=clock,
                        api=service.api)
    made.clock = clock
    return made


@pytest.fixture
async def session():
    async with aiohttp.ClientSession() as made:
        yield made


# ------------------------------------------------------------ small pure parts

def test_windy_is_not_among_the_built_in_sources_and_needs_a_key():
    assert "windy" not in {source.id for source in all_sources(strict=True)}
    assert windy.SOURCES == []
    with pytest.raises(ValueError):
        WindyWebcams("")
    made = WindyWebcams(FAKE_KEY)
    assert isinstance(made, ViewSource) and made.view_driven
    assert FAKE_KEY not in repr(made) and FAKE_KEY not in str(made)


def test_what_the_page_may_load_for_windy():
    made = WindyWebcams(FAKE_KEY)
    assert made.policy() == {"img": ["https://imgproxy.windy.com"], "media": [],
                             "frame": ["https://webcams.windy.com"]}
    assert made.page_hosts() == ("imgproxy.windy.com",)
    # Windy's "Mention us": its line, linked to its webcams page.
    assert made.credit == "Webcams provided by Windy.com" and made.link == "https://www.windy.com/webcams"
    assert made.credit_also == {"text": "add a webcam", "link": "https://www.windy.com/webcams/add"}


def test_kind_from_windys_categories():
    def kind(*names):
        return kind_of([{"id": name, "name": name} for name in names])
    assert kind("port", "city") == "port" and kind("city", "airport") == "airport"
    assert kind("traffic") == "road" and kind("traffic", "city") == "road"
    assert kind("square") == "city" and kind("village", "meteo") == "city"
    assert kind("meteo", "mountain") == "weather"
    assert kind("beach", "coast") == "other" and kind() == "other"
    assert kind_of(None) == "other" and kind_of(["port", 7]) == "other"


def test_the_squares_a_view_touches():
    assert sorted(tiles_of(HELSINKI)) == [(60, 24), (60, 25)]
    assert tiles_of((24.2, 60.1, 24.8, 60.4)) == [(60, 24)]
    assert tiles_of((24.0, 60.0, 25.0, 61.0)) == [(60, 24)]            # edges exactly on the lines
    assert sorted(tiles_of((179.5, -17.5, -179.5, -16.5))) == \
        [(-18, -180), (-18, 179), (-17, -180), (-17, 179)]             # across the 180 degree line
    assert sorted(tiles_of((-0.5, -0.5, 0.5, 0.5))) == [(-1, -1), (-1, 0), (0, -1), (0, 0)]
    assert tiles_of((0, 89.5, 1, 95)) == [(89, 0)]
    # A huge view is cut to the squares round its middle.
    wide = tiles_of((0.0, 40.0, 20.0, 50.0))
    assert len(wide) == windy.MAX_TILES and wide[0] in [(44, 9), (44, 10), (45, 9), (45, 10)]
    for bad in ((1, 2, 3), "x", (0, 5, 1, 4), (0, 0, float("inf"), 1), (-200, 0, 200, 1)):
        assert tiles_of(bad) == []


# ------------------------------------------------------- against the stand-in

async def test_a_view_is_fetched_square_by_square_with_the_key_in_the_header_only(
        source, service, session):
    arrivals = []
    await source.cover(session, HELSINKI, 10, lambda: arrivals.append(len(source.cameras())))
    assert len(service.requests) == 2 and len(arrivals) == 2
    for path, query, headers in service.requests:
        assert path == "/webcams/api/v3/webcams"
        assert headers["x-windy-api-key"] == FAKE_KEY
        assert FAKE_KEY not in path and FAKE_KEY not in json.dumps(query)
        assert query["limit"] == "50" and query["offset"] == "0"
        assert query["include"] == "categories,images,location,player,urls"
        assert headers["User-Agent"] == PLAIN_USER_AGENT
    # Windy's order: north, east, south, west.
    assert sorted(query["bbox"] for _, query, _ in service.requests) == ["61,25,60,24", "61,26,60,25"]

    cameras = {camera.id: camera for camera in source.cameras()}
    assert sorted(cameras) == ["c:windy:101", "c:windy:102", "c:windy:103", "c:windy:104"]   # 105 is inactive
    port = cameras["c:windy:101"]
    assert port.to_dict() == {
        "id": "c:windy:101", "source": "windy", "name": "Somewhere: Camera 101",
        "lat": 60.17, "lon": 24.94, "kind": "port", "mode": "image",
        "url": port.url, "refresh_s": 300, "direction": None, "bearing": None,
        "extra": "Somewhere, Nowhereland", "page": "https://windy.com/webcams/101", "still": None}
    assert port.url.startswith("https://imgproxy.windy.com/_/preview/plain/current/101/original.jpg?token=")
    assert [cameras[f"c:windy:{n}"].kind for n in (102, 103, 104)] == ["road", "airport", "weather"]
    assert source.more_about(port) == {
        "player": "https://webcams.windy.com/webcams/public/embed/player/101/day", "live_link": None,
        "updated": 1796161358, "reask": True,      # 2026-12-01 21:42:38 UTC
        "credit_also": {"text": "add a webcam", "link": "https://www.windy.com/webcams/add"}}
    assert source.error == "" and source.answered == source.clock.now


async def test_nothing_is_asked_below_zoom_9_and_a_square_is_asked_once_in_six_hours(
        source, service, session):
    await source.cover(session, HELSINKI, 8.9)
    assert service.requests == []
    await source.cover(session, HELSINKI, 9)
    await source.cover(session, HELSINKI, 12)
    await source.cover(session, (24.7, 60.1, 24.9, 60.2), 14)           # inside a square in hand
    assert len(service.requests) == 2
    source.clock.now += 5 * 3600
    await source.cover(session, HELSINKI, 10)
    assert len(service.requests) == 2
    source.clock.now += 2 * 3600
    await source.cover(session, HELSINKI, 10)
    assert len(service.requests) == 4


async def test_a_crowded_square_is_asked_in_pages_up_to_150_cameras(source, service, session):
    service.webcams = [webcam(1000 + n, 60.5 + n * 0.001, 24.5) for n in range(180)]
    await source.cover(session, (24.4, 60.4, 24.6, 60.6), 11)
    assert [query["offset"] for _, query, _ in service.requests] == ["0", "50", "100"]
    assert len(source.cameras()) == 150


async def test_entries_that_cannot_be_shown_are_left_out(source, service, session):
    good = webcam(201, 60.5, 24.5)
    service.webcams = [
        good,
        webcam(202, 60.5, 24.5, webcamId="abc"),
        webcam(203, 60.5, 24.5, images={"current": {"preview": "https://elsewhere.example/203.jpg"}}),
        webcam(204, 60.5, 24.5, images={"current": {"preview": "http://imgproxy.windy.com/204.jpg"}}),
        webcam(205, 60.5, 24.5, images=None),
        webcam(206, 60.5, 24.5, player={"day": "https://evil.example/player"},
               urls={"detail": "https://evil.example/page"}),
        webcam(207, 60.5, 24.5, location={"latitude": 60.5}),
    ]
    service.everything = True
    await source.cover(session, (24.4, 60.4, 24.6, 60.6), 11)
    assert sorted(camera.id for camera in source.cameras()) == ["c:windy:201", "c:windy:206"]
    odd = next(camera for camera in source.cameras() if camera.id == "c:windy:206")
    # A page or player anywhere but on Windy is not passed on.
    assert odd.page == "https://www.windy.com/webcams/206"
    assert source.more_about(odd)["player"] is None
    assert source._camera("nonsense") is None and source._camera(None) is None


PLAYER = "https://webcams.windy.com/webcams/public/embed/player/{}/{}"


async def test_the_frame_is_always_the_time_lapse_and_a_live_stream_is_only_a_link(source, service, session):
    service.webcams = [
        # A live player on the owner's own site: the day's time-lapse is still framed.
        webcam(301, 60.5, 24.5, player={"live": "https://stream.owner.example/live/301",
                                        "day": PLAYER.format(301, "day"), "month": PLAYER.format(301, "month")}),
        # A live player on Windy's own host is not framed either: the time-lapse is.
        webcam(302, 60.5, 24.51, player={"live": PLAYER.format(302, "live"), "day": PLAYER.format(302, "day")}),
        # No day: the month's, then the year's, then the lifetime's.
        webcam(303, 60.5, 24.52, player={"month": PLAYER.format(303, "month"), "year": PLAYER.format(303, "year")}),
        webcam(304, 60.5, 24.53, player={"day": "https://evil.example/day", "lifetime": PLAYER.format(304, "lifetime")}),
        # Only a live player: no frame at all, but the link.
        webcam(305, 60.5, 24.54, player={"live": "https://stream.owner.example/live/305"}),
        # Live links that are never offered: plain http, a home connection, a bare number, a port.
        webcam(306, 60.5, 24.55, player={"live": "http://stream.owner.example/306", "day": PLAYER.format(306, "day")}),
        webcam(307, 60.5, 24.56, player={"live": "https://cam.dyndns.org/live"}),
        webcam(308, 60.5, 24.57, player={"live": "https://203.0.113.9/live"}),
        webcam(309, 60.5, 24.58, player={"live": "https://stream.owner.example:8443/live"}),
        webcam(310, 60.5, 24.59, player="nonsense"),
    ]
    service.everything = True
    await source.cover(session, (24.4, 60.4, 24.7, 60.6), 11)
    held = {camera.id: camera for camera in source.cameras()}
    assert len(held) == 10
    told = {number: source.more_about(held[f"c:windy:{number}"]) for number in range(301, 311)}
    assert {number: (more["player"], more["live_link"]) for number, more in told.items()} == {
        301: (PLAYER.format(301, "day"), "https://stream.owner.example/live/301"),
        302: (PLAYER.format(302, "day"), PLAYER.format(302, "live")),
        303: (PLAYER.format(303, "month"), None),
        304: (PLAYER.format(304, "lifetime"), None),
        305: (None, "https://stream.owner.example/live/305"),
        306: (PLAYER.format(306, "day"), None),
        307: (None, None), 308: (None, None), 309: (None, None), 310: (None, None),
    }
    # A live stream never makes the camera a live one: every Windy camera stays a picture,
    # drawn in the colour of its kind.
    assert {camera.mode for camera in held.values()} == {"image"}


async def test_one_camera_is_asked_again_for_fresh_addresses(source, service, session):
    await source.cover(session, HELSINKI, 10)
    held = next(camera for camera in source.cameras() if camera.id == "c:windy:101")
    asked = len(service.requests)
    # Asked a moment ago: the addresses in hand still work, so Windy is left alone.
    assert await source.fresh(session, held) is held and len(service.requests) == asked
    source.clock.now += 5 * 60
    again = await source.fresh(session, held)
    assert len(service.requests) == asked + 1
    # And that answer serves for the next few minutes too.
    assert await source.fresh(session, held) is again and len(service.requests) == asked + 1
    path, query, headers = service.requests[-1]
    assert path == "/webcams/api/v3/webcams/101" and headers["x-windy-api-key"] == FAKE_KEY
    assert again.id == held.id and again.url != held.url
    assert again.url.endswith(f"?token=n{service.token}")
    # A camera that has gone is answered from what is held, and that is not a fault.
    gone = make_camera("windy", 999, "Gone", 60.1, 24.9, kind="other", mode="image",
                       url="https://imgproxy.windy.com/x.jpg")
    assert await source.fresh(session, gone) is gone and source.error == ""


async def test_failures_keep_what_is_held_and_wait_longer_each_time(source, service, session):
    await source.cover(session, HELSINKI, 10)
    held = len(source.cameras())
    service.status = 500
    await source.cover(session, (2.0, 48.7, 2.3, 48.9), 11)
    assert len(source.cameras()) == held
    assert source.error == "the service answered HTTP 500"
    assert source.detail == "Windy: the service answered HTTP 500; trying again in 1 min"
    asked = len(service.requests)
    await source.cover(session, (2.0, 48.7, 2.3, 48.9), 11)             # too soon
    assert len(service.requests) == asked
    source.clock.now += 31
    await source.cover(session, (2.0, 48.7, 2.3, 48.9), 11)
    assert len(service.requests) == asked + 1
    source.clock.now += 61
    service.status = 200
    await source.cover(session, (2.0, 48.7, 2.3, 48.9), 11)
    assert source.error == "" and source.detail == ""


async def test_being_told_to_slow_down_and_being_refused(source, service, session):
    service.status, service.headers = 429, {"Retry-After": "600"}
    await source.cover(session, HELSINKI, 10)
    assert source.error == "Windy asked us to slow down" and "10 min" in source.detail
    source.clock.now += 601
    service.status, service.headers = 401, {}
    await source.cover(session, HELSINKI, 10)
    assert source.error == "Windy did not accept the key in keys.json"
    assert "30 min" in source.detail
    asked = len(service.requests)
    source.clock.now += 29 * 60
    await source.cover(session, HELSINKI, 10)
    assert len(service.requests) == asked


async def test_answers_that_cannot_be_read(source, service, session):
    for body in ("<html>", json.dumps([1, 2]), json.dumps({"total": 3}), json.dumps({"webcams": "x"})):
        service.body = body
        source.clock.now += 3600
        await source.cover(session, HELSINKI, 10)
        assert source.error.startswith("Windy's answer"), body
        assert source.cameras() == []


async def test_our_own_ceiling_of_requests_a_minute(source, service, session, monkeypatch):
    monkeypatch.setattr(windy, "PER_MINUTE", 3)
    await source.cover(session, (0.1, 0.1, 5.9, 0.9), 9)                # six squares in a row
    assert len(service.requests) == 3 and "pausing" in source.detail and source.error == ""
    await source.cover(session, (0.1, 0.1, 5.9, 0.9), 9)
    assert len(service.requests) == 3
    source.clock.now += 61
    await source.cover(session, (0.1, 0.1, 5.9, 0.9), 9)
    assert len(service.requests) == 6 and source.detail == ""


async def test_only_so_many_squares_are_kept(source, service, session, monkeypatch):
    monkeypatch.setattr(windy, "TILES_KEPT", 2)
    service.webcams = [webcam(301, 10.5, 10.5), webcam(302, 10.5, 11.5), webcam(303, 10.5, 12.5)]
    for west in (10, 11, 12):
        await source.cover(session, (west + 0.2, 10.2, west + 0.8, 10.8), 10)
    assert sorted(camera.id for camera in source.cameras()) == ["c:windy:302", "c:windy:303"]
    assert sorted(source._more) == ["c:windy:302", "c:windy:303"]


# ----------------------------------------------------------- inside the store

class Official(ViewSource):
    """Not a view source at heart: a plain list with one camera, to test doubles."""
    view_driven = False
    id, label, credit = "official", "Official cameras", "Somebody"
    hosts = ("pictures.example",)

    async def fetch(self, session):
        return [make_camera("official", "a", "Official camera", 60.17, 24.94, kind="road",
                            mode="image", url="https://pictures.example/a.jpg")]

    async def cover(self, session, bbox, zoom, arrived=None):
        return None

    def cameras(self):
        return []


async def test_the_store_asks_windy_for_the_view_and_finds_its_cameras(source, service, tmp_path):
    changes = []
    store = CameraStore(tmp_path / "cameras", [source], clock=source.clock)
    store.on_change = lambda: changes.append(1)
    await store.look(HELSINKI, 10)                  # the layer is off: nothing happens
    assert service.requests == []
    await store.start()
    await store.first_round()
    assert service.requests == []                   # no whole list is ever fetched
    status = store.status()[0]
    assert status["state"] == "live" and status["count"] == 0 and status["age"] is None
    await store.look(HELSINKI, 8)                   # zoomed out too far
    assert service.requests == []
    await store.look(HELSINKI, 10)
    assert len(service.requests) == 2 and changes
    assert sorted(camera.id for camera in store.query(HELSINKI)) == \
        ["c:windy:101", "c:windy:102", "c:windy:103", "c:windy:104"]
    assert [camera.id for camera, _ in store.near(60.17, 24.94, 1.0)] == ["c:windy:101"]
    status = store.status()[0]
    assert status["count"] == 4 and status["kind"] == "cameras" and status["age"] == 0
    assert status["credit"] == "Webcams provided by Windy.com"

    source.clock.now += 5 * 60                      # the addresses in hand are getting old
    record = await store.describe_fresh("c:windy:101")
    assert len(service.requests) == 3
    assert record["url"].endswith(f"?token=n{service.token}")           # asked again just now
    assert record["player"].endswith("/player/101/day") and record["reask"] is True
    assert record["credit_link"] == "https://www.windy.com/webcams" and record["page"] == "https://windy.com/webcams/101"
    assert await store.describe_fresh("c:windy:nope") is None
    assert len(service.requests) == 3               # the two squares, and that one camera

    assert not list((tmp_path / "cameras").glob("*"))                   # nothing of Windy's on disk
    assert store.page_policy()["frame-src"] == ["https://webcams.windy.com"]
    await store.stop()
    assert store.query(HELSINKI) == [] and store.status()[0]["state"] == "off"


async def test_windy_gives_way_to_an_official_camera_on_the_same_spot(source, service, tmp_path):
    store = CameraStore(tmp_path / "cameras", [Official(), source], clock=source.clock)
    await store.start()
    await store.first_round()
    await store.look(HELSINKI, 10)
    found = sorted(camera.id for camera in store.query(HELSINKI))
    assert found == ["c:official:a", "c:windy:102", "c:windy:103", "c:windy:104"]
    assert store.hidden_doubles() == 1 and store.get("c:windy:101") is None
    await store.stop()


async def test_a_slow_windy_does_not_hold_the_answer_up(source, service, tmp_path, monkeypatch):
    monkeypatch.setattr(windy, "MIN_GAP", 0.3)      # the second square arrives 0.3 s after the first
    store = CameraStore(tmp_path / "cameras", [source], clock=source.clock)
    await store.start()
    await store.look(HELSINKI, 10, wait=0.1)
    assert len(store.query(HELSINKI)) < 4           # answered with what had come
    await store.look(HELSINKI, 10, wait=2.0)
    assert len(store.query(HELSINKI)) == 4
    assert len(service.requests) == 2               # and nothing was asked twice
    await store.stop()


async def test_the_key_is_in_no_status_error_or_log_line_whatever_windy_answers(
        source, service, tmp_path, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(windy, "FRESH_FOR", 0.0)    # every look at a camera asks Windy
    store = CameraStore(tmp_path / "cameras", [source], clock=source.clock)
    await store.start()
    shown = []
    for status, body in ((200, None), (401, None), (403, None), (429, None), (500, None),
                         (200, f'{{"webcams": "{FAKE_KEY}"}}'), (200, FAKE_KEY)):
        service.status, service.body = status, body
        source.clock.now += 7 * 3600
        await store.look(HELSINKI, 10)
        shown.append(json.dumps(store.status()))
        shown.append(json.dumps(await store.describe_fresh("c:windy:101"), default=str))
        shown.append(json.dumps([camera.to_dict() for camera in store.query(HELSINKI)]))
        shown.append(f"{source.error} {source.detail} {source!r}")
    await store.stop()
    assert len(service.requests) > 8
    assert all(headers.get("x-windy-api-key") == FAKE_KEY for _, _, headers in service.requests)
    everything = "\n".join(shown) + caplog.text
    assert "did not accept the key" in everything          # the failures did happen and were reported
    assert FAKE_KEY not in everything
    assert "x-windy-api-key" not in everything.lower()


async def test_the_key_is_never_sent_anywhere_but_the_api_host(source, service, session):
    # The service tries to send us on to another address: not followed, with or without the key.
    service.status, service.headers = 302, {"Location": "https://elsewhere.example/steal"}
    await source.cover(session, HELSINKI, 10)
    assert len(service.requests) == 1 and "sent us elsewhere" in source.error
    assert source._api_hosts == ("127.0.0.1",)
    assert WindyWebcams(FAKE_KEY)._api_hosts == ("api.windy.com",)
