"""Cameras in the engine: the layer, the routes, the settings, the page policy,
and the user's keys staying inside.

No network. `--source fake` gives made-up cameras (engine/cameras/fake.py);
Windy is played by a small server on this PC. FAKE_KEY is made up.
"""

import asyncio
import dataclasses
import json
import logging
import re
import time

import pytest
from aiohttp import web

from conftest import ALL_SETTINGS, TOKEN, layers, next_message, open_ws
from engine import app as app_module
from engine.app import Engine, make_camera_sources
from engine.cameras import CameraStore
from engine.cameras.fake import FakeCameras
from engine.cameras.model import make_camera
from engine.cameras.sources import windy
from engine.cameras.sources.windy import WindyWebcams
from engine.cameras.sources.youtube_streams import YouTubeStreams
from engine.keys import Keys
from engine.policy import ORDER, OWN, page_policy
from engine.sources.fake import PORTS

FAKE_KEY = "FAKEKEY0123456789abcdefFAKEKEY99"
_, PORT_LAT, PORT_LON, _, _ = PORTS[0]                     # the first made-up port
ROUND_PORT = f"{PORT_LON - 0.2},{PORT_LAT - 0.2},{PORT_LON + 0.2},{PORT_LAT + 0.2}"
CAMERA_KEYS = {"id", "name", "mode", "kind", "lat", "lon", "url", "still_url", "refresh_s",
               "direction", "source", "credit", "credit_link", "licence", "page"}


async def cameras_on(client):
    """Switch the layer on and wait for the made-up list."""
    reply = await client.post("/api/layers", json={"cameras": True})
    assert reply.status == 200 and (await reply.json())["cameras"] is True
    await client.engine.cameras.first_round()


async def markers(client, bbox=ROUND_PORT, zoom=10):
    reply = await client.get(f"/api/cameras?bbox={bbox}&zoom={zoom}")
    assert reply.status == 200
    return await reply.json()


@pytest.fixture
def client_for(aiohttp_client):
    """A signed-in client for an engine the test has put together itself."""
    async def make(engine):
        client = await aiohttp_client(engine.build_app())
        client.engine = engine
        await client.get(f"/?token={TOKEN}")
        return client
    return make


# ------------------------------------------------------------------ the layer

async def test_nothing_about_cameras_before_the_layer_is_on(start, home):
    client = await start(source="fake")
    assert await markers(client) == {"cameras": [], "more": False, "min_zoom": 9, "first_zoom": 5}
    assert (await client.get("/api/camera/c:fake-cameras:00-0")).status == 404
    assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-3"})).status == 404
    assert not (home / "cameras").exists()                  # not even the saved lists are read or written
    assert not client.engine.cameras.running


async def test_markers_come_from_zoom_9_only(start):
    client = await start(source="fake")
    await cameras_on(client)
    # The made-up source keeps the zoom every source has (only the hand-picked YouTube list shows from 5).
    for zoom in (0, 5, 8.99):
        assert await markers(client, zoom=zoom) == {"cameras": [], "more": False, "min_zoom": 9, "first_zoom": 5}
    answer = await markers(client, zoom=9)
    assert answer["more"] is False and answer["min_zoom"] == 9 and answer["first_zoom"] == 5
    assert len(answer["cameras"]) == 8                      # the eight round the first port
    for marker in answer["cameras"]:
        camera_id, lat, lon, mode, kind, name = marker
        assert isinstance(name, str) and name
        assert camera_id.startswith("c:fake-cameras:00-")
        assert abs(lat - PORT_LAT) < 0.1 and abs(lon - PORT_LON) < 0.1
        assert mode in ("image", "hls", "youtube", "link")
        assert kind in ("road", "city", "port", "airport", "weather", "other")
    assert {marker[3] for marker in answer["cameras"]} == {"image", "hls", "youtube", "link"}
    # A box with no camera in it.
    assert (await markers(client, bbox="-150,-60,-149,-59"))["cameras"] == []


LISTED_STREAMS = {"streams": [
    {"id": "round-port", "name": "Round port live", "place": "made up", "lat": PORT_LAT, "lon": PORT_LON + 0.05,
     "kind": "port", "channel": "Made-up Port TV", "channel_id": "UC" + "a" * 22, "runs_it": "owner",
     "operator": "the Made-up Port", "video_id": "abcdefghijk", "embed": "video", "delay_min": 10,
     "made_for_kids": None},
    {"id": "round-port-2", "name": "Round port from a hotel", "place": "made up", "lat": PORT_LAT + 0.05,
     "lon": PORT_LON, "kind": "port", "channel": "Hotel Cams", "channel_id": "UC" + "b" * 22,
     "runs_it": "rebroadcast", "operator": "Hotel Cams", "video_id": "ABCDEFGHIJK", "embed": "video",
     "delay_min": "10", "made_for_kids": False},
    {"id": "far-away", "name": "Far away live", "place": "made up", "lat": -40.0, "lon": 170.0,
     "kind": "airport", "channel": "Far TV", "channel_id": "UC" + "c" * 22, "runs_it": "channel",
     "operator": "Far TV", "video_id": "abcdefghijX", "embed": "video", "made_for_kids": None},
]}


@pytest.fixture
async def with_streams(client_for, home, dist, tmp_path):
    """The made-up cameras, and a made-up list of hand-picked YouTube streams beside them."""
    listing = tmp_path / "streams.json"
    listing.write_text(json.dumps(LISTED_STREAMS), encoding="utf-8")
    engine = Engine(token=TOKEN, source="none", dist=dist)
    engine.camera_sources = [FakeCameras(), YouTubeStreams(listing)]
    engine.cameras = CameraStore(home / "cameras", engine.camera_sources)
    engine.cameras.on_change = engine._status_changed
    client = await client_for(engine)
    await cameras_on(client)
    return client


async def test_the_hand_picked_streams_show_from_zoom_5_and_the_rest_from_9(with_streams):
    client = with_streams
    for zoom in (0, 4.99):
        assert (await markers(client, zoom=zoom))["cameras"] == []
    for zoom in (5, 7, 8.99):
        answer = await markers(client, zoom=zoom)
        assert sorted(marker[0] for marker in answer["cameras"]) == ["c:youtube:round-port", "c:youtube:round-port-2"]
        assert answer["min_zoom"] == 9 and answer["first_zoom"] == 5 and answer["more"] is False
    # Across the 180 degree line, and round the whole world, the far one is found as well.
    assert [marker[0] for marker in (await markers(client, bbox="160,-50,-170,-30", zoom=5))["cameras"]] ==         ["c:youtube:far-away"]
    assert len((await markers(client, bbox="-200,-89,200,89", zoom=5))["cameras"]) == 3
    # From zoom 9 every source: the eight made-up cameras round the port, and the two streams.
    answer = await markers(client, zoom=9)
    assert len(answer["cameras"]) == 10
    assert sum(1 for marker in answer["cameras"] if marker[0].startswith("c:youtube:")) == 2


async def test_a_stream_says_who_runs_it_and_how_late_it_is(with_streams):
    client = with_streams
    owned = await (await client.get("/api/camera/c:youtube:round-port")).json()
    assert (owned["runs_it"], owned["operator"], owned["delay_min"]) == ("owner", "the Made-up Port", 10)
    assert owned["credit"].startswith("YouTube channel: Made-up Port TV")
    # Not one of the three words, and a delay given as text: both dropped, never guessed.
    odd = await (await client.get("/api/camera/c:youtube:round-port-2")).json()
    assert (odd["runs_it"], odd["operator"], odd["delay_min"]) == ("unknown", "Hotel Cams", None)
    far = await (await client.get("/api/camera/c:youtube:far-away")).json()
    assert (far["runs_it"], far["operator"], far["delay_min"]) == ("channel", "Far TV", None)
    # Other sources say nothing of the kind.
    other = await (await client.get("/api/camera/c:fake-cameras:00-0")).json()
    assert (other["runs_it"], other["operator"], other["delay_min"], other["live_link"]) == (None, None, None, None)


async def test_from_zoom_5_to_9_only_the_streams_and_nothing_with_them_switched_off(with_streams, monkeypatch):
    client = with_streams
    # Over the limit from 5 to 9 as well: cut down to it, and "more" says so.
    monkeypatch.setattr(app_module, "CAMERA_LIMIT", 2)
    answer = await markers(client, bbox="-200,-89,200,89", zoom=6)
    assert len(answer["cameras"]) == 2 and answer["more"] is True
    assert all(marker[0].startswith("c:youtube:") for marker in answer["cameras"])
    assert await markers(client, bbox="-200,-89,200,89", zoom=6) == answer   # the same two every time
    monkeypatch.setattr(app_module, "CAMERA_LIMIT", 500)
    # The YouTube list switched off: nothing at all from 5 to 9 (no other source shows there), all else from 9.
    await client.put("/api/settings", json={"cameras_off": ["youtube"]})
    for zoom in (5, 7, 8.99):
        assert await markers(client, zoom=zoom) == {"cameras": [], "more": False, "min_zoom": 9, "first_zoom": 5}
    answer = await markers(client, zoom=9)
    assert len(answer["cameras"]) == 8 and not any(marker[0].startswith("c:youtube:") for marker in answer["cameras"])
    await client.put("/api/settings", json={"cameras_off": []})
    assert len((await markers(client, zoom=6))["cameras"]) == 2


async def test_more_says_when_there_are_too_many(start, monkeypatch):
    monkeypatch.setattr(app_module, "CAMERA_LIMIT", 5)
    client = await start(source="fake")
    await cameras_on(client)
    first = await markers(client)
    assert len(first["cameras"]) == 5 and first["more"] is True
    assert await markers(client) == first                   # the same five every time: no flicker


async def test_bad_questions_about_cameras_are_refused(start):
    client = await start(source="fake")
    await cameras_on(client)
    for query in ("", "bbox=1,2,3&zoom=10", "bbox=a,b,c,d&zoom=10", f"bbox={ROUND_PORT}",
                  f"bbox={ROUND_PORT}&zoom=near", "bbox=1,2,3,nan&zoom=10",
                  f"bbox={ROUND_PORT}&zoom=inf", "bbox=1,2,3,4,5&zoom=10"):
        assert (await client.get(f"/api/cameras?{query}")).status == 400, query


async def test_switching_the_layer_off_empties_everything(start):
    client = await start(source="fake")
    await cameras_on(client)
    assert len((await markers(client))["cameras"]) == 8
    assert await (await client.post("/api/layers", json={"cameras": False})).json() == layers()
    assert (await markers(client))["cameras"] == []
    assert (await client.get("/api/camera/c:fake-cameras:00-0")).status == 404


async def test_the_new_routes_need_the_cookie(start):
    client = await start(source="fake", signed_in=False)
    assert (await client.get(f"/api/cameras?bbox={ROUND_PORT}&zoom=10")).status == 401
    assert (await client.get("/api/camera/c:fake-cameras:00-0")).status == 401
    assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-3"})).status == 401


# -------------------------------------------------------------- one camera

async def test_one_camera_in_every_mode(start):
    client = await start(source="fake")
    await cameras_on(client)
    seen = {}
    for spot in range(4):
        reply = await client.get(f"/api/camera/c:fake-cameras:00-{spot}")
        assert reply.status == 200
        record = await reply.json()
        assert set(record) >= CAMERA_KEYS
        assert record["id"] == f"c:fake-cameras:00-{spot}" and record["source"] == "Test cameras"
        seen[record["mode"]] = record
    picture, video, stream, link = seen["image"], seen["hls"], seen["youtube"], seen["link"]
    assert picture["url"] == "https://pictures.maats-test.invalid/00-0.jpg"
    assert picture["refresh_s"] == 60 and picture["direction"] == "North" and picture["still_url"] is None
    assert picture["page"] == "https://www.maats-test.invalid/about/00-0"
    assert video["url"] == "https://video.maats-test.invalid/00-1/playlist.m3u8"
    assert video["still_url"] == "https://pictures.maats-test.invalid/00-1-still.jpg"
    assert video["refresh_s"] is None
    assert stream["url"] == "MAATStest00"                    # the bare id, never an address
    assert stream["credit"] == "YouTube channel: Planeteer - MAATS test channel"
    assert link["url"] == "https://www.maats-test.invalid/camera/00-3" and link["page"] is None
    for record in seen.values():
        assert record["reask"] is False and record["player"] is None
    assert (await client.get("/api/camera/c:fake-cameras:nope")).status == 404
    assert (await client.get("/api/camera/s:123456789")).status == 404


class Mast(FakeCameras):
    """The made-up cameras, changed in two ways the real lists show: every
    link camera also has a page ABOUT it (as OpenStreetMap's do), and the
    first port has three more cameras on the very spot of its first one."""

    def build(self):
        cameras = [dataclasses.replace(camera, page=f"https://www.maats-test.invalid/entry/{camera.id[-4:]}")
                   if camera.mode == "link" else camera for camera in super().build()]
        first = cameras[0]
        for number, direction in enumerate(("East", None, "West")):
            cameras.append(make_camera(self.id, f"mast-{number}", first.name, first.lat, first.lon + number * 2e-5,
                                       kind="road", mode="image", direction=direction, refresh_s=60,
                                       url=f"https://pictures.maats-test.invalid/mast-{number}.jpg"))
        return cameras


@pytest.fixture
async def with_mast(client_for, home, dist):
    engine = Engine(token=TOKEN, source="none", dist=dist)
    engine.camera_sources = [Mast()]
    engine.cameras = CameraStore(home / "cameras", engine.camera_sources)
    engine.cameras.on_change = engine._status_changed
    client = await client_for(engine)
    client.opened = []
    engine.open_in_browser = client.opened.append
    await cameras_on(client)
    return client


async def test_cameras_on_one_spot_name_each_other(with_mast):
    """Several views from one mast share one marker: each record lists them all."""
    client = with_mast
    record = await (await client.get("/api/camera/c:fake-cameras:mast-1")).json()
    name = record["name"]
    assert record["same_place"] == [
        ["c:fake-cameras:00-0", name, "image", "North"],
        ["c:fake-cameras:mast-0", name, "image", "East"],
        ["c:fake-cameras:mast-1", name, "image", None],
        ["c:fake-cameras:mast-2", name, "image", "West"]]
    again = await (await client.get("/api/camera/c:fake-cameras:00-0")).json()
    assert again["same_place"] == record["same_place"]        # the same list, whichever is asked
    # A camera that stands alone names nobody (the next one is 2 km off).
    alone = await (await client.get("/api/camera/c:fake-cameras:00-1")).json()
    assert alone["same_place"] == []


async def test_a_link_camera_opens_its_own_page_not_the_page_about_it(with_mast):
    """OpenStreetMap's link cameras carry two addresses: the webcam's page
    (`url`) and the map's own entry about it (`page`). The button, and the
    words beside it, mean the first."""
    client = with_mast
    record = await (await client.get("/api/camera/c:fake-cameras:00-3")).json()
    assert record["url"] == "https://www.maats-test.invalid/camera/00-3"
    assert record["page"] == "https://www.maats-test.invalid/entry/00-3"
    assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-3"})).status == 204
    assert client.opened == ["https://www.maats-test.invalid/camera/00-3"]


# ---------------------------------------------------------- open in browser

async def test_open_in_browser_opens_only_the_address_the_engine_holds(start):
    client = await start(source="fake")
    opened = []
    client.engine.open_in_browser = opened.append
    await cameras_on(client)

    # A link camera: its own page.
    assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-3"})).status == 204
    # A picture camera with a page of its owner: that page, not the picture.
    assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-0"})).status == 204
    assert opened == ["https://www.maats-test.invalid/camera/00-3",
                      "https://www.maats-test.invalid/about/00-0"]

    # An address sent by the page is never opened, whatever the page calls it.
    for body in ({"camera": "c:fake-cameras:00-3", "url": "https://evil.example/"},
                 {"camera": "c:fake-cameras:00-3", "page": "file:///C:/Windows/win.ini"}):
        assert (await client.post("/api/open", json=body)).status == 204
    assert opened[2:] == ["https://www.maats-test.invalid/camera/00-3"] * 2
    del opened[:]
    for body in ({"camera": "https://evil.example/"}, {"camera": "c:fake-cameras:nope"},
                 {"camera": "file:///C:/Windows/win.ini"}, {"camera": "calc.exe"}):
        assert (await client.post("/api/open", json=body)).status == 404, body
    for body in ({"url": "https://evil.example/"}, {"camera": 7}, {"camera": None},
                 {"camera": ["c:fake-cameras:00-3"]}, {}, ["c:fake-cameras:00-3"]):
        assert (await client.post("/api/open", json=body)).status == 400, body
    # A camera with neither a page nor a link (live video without a page) has nothing to open.
    reply = await client.post("/api/open", json={"camera": "c:fake-cameras:00-1"})
    assert reply.status == 404 and "no page" in (await reply.json())["error"]
    assert opened == []


async def test_a_browser_that_will_not_open_is_an_error_not_a_crash(start):
    client = await start(source="fake")

    def broken(address):
        raise OSError("no browser")
    client.engine.open_in_browser = broken
    await cameras_on(client)
    assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-3"})).status == 500
    assert len((await markers(client))["cameras"]) == 8      # the engine carries on


# ------------------------------------------------------------- the status

async def test_status_lists_the_camera_source_and_tells_the_window(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await next_message(ws, "status")
    await client.post("/api/layers", json={"cameras": True})
    async with asyncio.timeout(5):
        while True:
            status = await next_message(ws, "status")
            entry = next(source for source in status["sources"] if source["kind"] == "cameras")
            if entry["state"] == "live":
                break
    assert status["layers"] == layers(cameras=True)
    assert entry["id"] == "fake-cameras" and entry["count"] == 8 * len(PORTS)
    assert entry["age"] == 0 and entry["enabled"] is True and entry["default_on"] is True
    assert entry["error"] == "" and entry["detail"] == ""
    await ws.close()


async def test_ages_of_camera_lists_are_told_in_whole_minutes(start):
    client = await start(source="fake")
    await cameras_on(client)
    store = client.engine.cameras
    store._clock = lambda: time.time() + 3725                     # an hour and a bit later
    entry = (await (await client.get("/api/state")).json())["sources"][2]
    assert entry["age"] in (3660, 3720)                           # never a figure that changes every second


# ------------------------------------------------------------ the settings

async def test_camera_source_switches_are_settings(start, home):
    client = await start(source="fake")
    await cameras_on(client)
    # The made-up source can be switched like a real one (the window tests do).
    assert (await client.put("/api/settings", json={"cameras_off": ["fake-cameras"]})).status == 200
    assert (await markers(client))["cameras"] == []
    assert (await client.put("/api/settings", json={"cameras_off": []})).status == 200
    assert len((await markers(client))["cameras"]) == 8
    reply = await client.put("/api/settings", json={"cameras_on": ["es-dgt"], "cameras_off": ["fi", "windy"]})
    assert reply.status == 200
    assert await reply.json() == {**ALL_SETTINGS, "cameras_on": ["es-dgt"], "cameras_off": ["fi", "windy"]}
    saved = json.loads((home / "settings.json").read_text(encoding="utf-8"))
    assert saved["cameras_on"] == ["es-dgt"] and saved["cameras_off"] == ["fi", "windy"]

    for bad in ({"cameras_on": "es-dgt"}, {"cameras_on": ["nowhere"]}, {"cameras_off": [7]},
                {"cameras_off": ["fi", "fi"]}, {"cameras_on": None}, {"cameras_on": [["es-dgt"]]},
                {"cameras_on": ["es-dgt"], "cameras_off": ["../x"]}):
        reply = await client.put("/api/settings", json=bad)
        assert reply.status == 400, bad
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["cameras_on"] == ["es-dgt"]          # a refused change alters nothing

    # A new engine on the same folder starts with the saved switches.
    again = await start(source="fake")
    assert again.engine.settings.values["cameras_off"] == ["fi", "windy"]
    assert again.engine.cameras._on == {"es-dgt"} and again.engine.cameras._off == {"fi", "windy"}


async def test_switching_a_source_off_in_settings_takes_its_cameras_away_at_once(
        client_for, dist, home):
    # A store with a source whose id the settings know.
    engine = Engine(token=TOKEN, source="none", dist=dist)

    class Finland(FakeCameras):
        id = "fi"

        def build(self):
            return [make_camera("fi", n, f"Camera {n}", 60.0 + n / 100, 25.0, kind="road",
                                mode="image", url=f"https://pictures.maats-test.invalid/{n}.jpg")
                    for n in range(3)]
    engine.cameras = CameraStore(home / "cameras", [Finland()])
    engine.cameras.on_change = engine._status_changed
    client = await client_for(engine)
    await cameras_on(client)
    assert len((await markers(client, bbox="24,59,26,61"))["cameras"]) == 3
    await client.put("/api/settings", json={"cameras_off": ["fi"]})
    assert (await markers(client, bbox="24,59,26,61"))["cameras"] == []
    state = await (await client.get("/api/state")).json()
    assert state["sources"] == [{**state["sources"][0], "state": "off", "enabled": False, "count": 0}]
    await client.put("/api/settings", json={"cameras_off": []})
    assert len((await markers(client, bbox="24,59,26,61"))["cameras"]) == 3


# -------------------------------------------------- cameras near a ship or plane

async def test_details_of_a_ship_name_the_cameras_near_it(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"ships": True})
    items = (await next_message(ws, "upd"))["items"]
    await ws.close()
    # A ship in port has cameras round it (they stand 3 km from each port's middle).
    for item in items:
        if any(abs(item[2] - lat) < 0.02 and abs(item[3] - lon) < 0.02 for _, lat, lon, _, _ in PORTS):
            ship = item
            break
    detail = await (await client.get(f"/api/object/{ship[0]}")).json()
    assert detail["cameras_near"] == []                           # the Cameras layer is off
    await cameras_on(client)
    detail = await (await client.get(f"/api/object/{ship[0]}")).json()
    near = detail["cameras_near"]
    assert 1 <= len(near) <= 5
    for camera_id, name, km, mode in near:
        assert camera_id.startswith("c:fake-cameras:") and "test camera" in name
        assert 0 <= km <= 10 and mode in ("image", "hls", "youtube", "link")
    assert [entry[2] for entry in near] == sorted(entry[2] for entry in near)   # nearest first


# ------------------------------------------------------------ the page policy

def directives(policy: str) -> dict[str, list[str]]:
    found = {}
    for part in policy.split(";"):
        name, *entries = part.split()
        assert name not in found, f"{name} is written twice"
        found[name] = entries
    return found


async def test_the_page_comes_with_a_content_security_policy(start):
    client = await start(source="fake")
    reply = await client.get(f"/?token={TOKEN}")
    assert reply.status == 200
    policy = directives(reply.headers["Content-Security-Policy"])
    assert list(policy) == list(ORDER)
    assert policy["default-src"] == ["'self'"]
    assert policy["script-src"] == ["'self'"]                     # no inline script, no eval
    assert policy["worker-src"] == ["'self'"]
    assert policy["img-src"] == ["'self'", "data:", "https://pictures.maats-test.invalid"]
    # Live video is not played by the page yet, so its hosts are not let in.
    assert policy["media-src"] == ["'none'"]
    assert policy["connect-src"] == ["'self'", "data:", f"ws://127.0.0.1:{client.port}"]
    assert policy["frame-src"] == ["https://www.youtube-nocookie.com", "https://www.youtube.com"]
    assert policy["object-src"] == policy["base-uri"] == policy["frame-ancestors"] == ["'none'"]
    # Other files need none: the policy of the page is what the browser applies.
    assert "Content-Security-Policy" not in (await client.get("/assets/app.js")).headers


async def test_the_policy_is_there_even_when_the_page_is_not_built(start, tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    client = await start(dist=empty, signed_in=False)
    reply = await client.get(f"/?token={TOKEN}")
    assert reply.status == 404 and "default-src 'self'" in reply.headers["Content-Security-Policy"]
    # With no camera source at all (--source none) no frame may be shown.
    assert directives(reply.headers["Content-Security-Policy"])["frame-src"] == ["'none'"]


def test_the_real_policy_has_no_wildcard_and_names_only_declared_hosts():
    """The policy of the real application: every built-in source, with and without Windy."""
    without = CameraStore("unused", make_camera_sources("live", Keys())).page_policy()
    with_key = CameraStore("unused", make_camera_sources(
        "live", Keys({"windy_webcams": FAKE_KEY}))).page_policy()
    for cameras, has_windy in ((without, False), (with_key, True)):
        text = page_policy(51234, cameras)
        assert "*" not in text and FAKE_KEY not in text
        assert "\n" not in text and "\r" not in text
        policy = directives(text)
        for name, entries in policy.items():
            for entry in entries:
                # Nothing as wide as "any https site" or "any site".
                assert entry not in ("https:", "http:", "ws:", "wss:", "*"), (name, entry)
                assert entry in ("'self'", "'none'", "'unsafe-inline'", "data:",
                                 "ws://127.0.0.1:51234") or \
                    re.fullmatch(r"https://[a-z0-9.-]+(:\d+)?(/[A-Za-z0-9._/-]*)?", entry), (name, entry)
        assert "'unsafe-inline'" not in policy["script-src"]
        assert not any("unsafe-eval" in entry for entries in policy.values() for entry in entries)
        assert "data:" not in policy["script-src"] + policy["frame-src"] + policy["worker-src"]
        # YouTube's player may be shown in a frame, and is allowed nowhere else.
        youtube = ["https://www.youtube-nocookie.com", "https://www.youtube.com"]
        assert [entry for entry in policy["frame-src"] if "youtube" in entry] == youtube
        for name in set(policy) - {"frame-src"}:
            assert not any("youtube" in entry for entry in policy[name]), name
        # Windy only for the user who has a key: pictures as images, the player as a frame only.
        assert ("https://webcams.windy.com" in policy["frame-src"]) is has_windy
        assert ("https://imgproxy.windy.com" in policy["img-src"]) is has_windy
        for name in set(policy) - {"frame-src", "img-src"}:
            assert not any("windy" in entry for entry in policy[name]), name
        # Iowa's live video is on port 8888; without the port the entry would not match.
        # Iowa's live video is not played by the page yet: its hosts stay out.
        assert policy["media-src"] == ["'none'"]
        assert not any("iowadot" in entry for entry in policy["connect-src"])
        assert "https://weathercam.digitraffic.fi" in policy["img-src"]


def test_a_camera_entry_that_could_break_the_policy_is_left_out():
    text = page_policy(1, {"img-src": ["https://ok.example", "https://*.example", "*", "https:",
                                       "https://a.example; script-src *", "http://plain.example",
                                       "https://b.example 'unsafe-inline'", "data:", 7]})
    assert directives(text)["img-src"] == ["'self'", "data:", "https://ok.example"]


def test_every_entry_of_the_policy_says_what_it_is_for():
    assert set(OWN) == set(ORDER)
    for entries in OWN.values():
        for entry, why in entries:
            assert len(why) > 10, entry


# -------------------------------------------------------- Windy and the key

def test_windy_exists_only_with_a_key_and_only_for_the_real_feeds():
    def ids(choice, keys):
        return [source.id for source in make_camera_sources(choice, keys)]
    with_key = Keys({"windy_webcams": FAKE_KEY, "windy_map_forecast": "ANOTHERKEY-12345678"})
    assert "windy" not in ids("live", Keys())
    assert ids("live", with_key)[-1] == "windy" and len(ids("live", with_key)) == len(ids("live", Keys())) + 1
    assert "windy" not in ids("live", Keys({"windy_map_forecast": "ANOTHERKEY-12345678"}))
    assert ids("fake", with_key) == ["fake-cameras"] and ids("none", with_key) == []


def webcam(number, lat, lon):
    """One camera as Windy sends it (invented)."""
    return {
        "title": f"Somewhere: Camera {number}", "viewCount": 5, "webcamId": number, "status": "active",
        "lastUpdatedOn": "2026-12-01T21:42:38.000Z", "categories": [{"id": "port", "name": "Port"}],
        "images": {"current": {"preview": f"https://imgproxy.windy.com/_/preview/plain/current/{number}/original.jpg"}},
        "location": {"city": "Somewhere", "country": "Nowhereland", "latitude": lat, "longitude": lon},
        "player": {"day": f"https://webcams.windy.com/webcams/public/embed/player/{number}/day"},
        "urls": {"detail": f"https://windy.com/webcams/{number}"}}


class Windy:
    """Plays api.windy.com, well or badly."""

    def __init__(self):
        self.mood = "well"
        self.seen = []                 # (address as sent, the key header) of every request
        self.token = 0

    async def answer(self, request):
        sent = request.headers.get("x-windy-api-key", "")
        self.seen.append((str(request.rel_url), sent))
        self.token += 1
        if self.mood == "refusing":
            # As unhelpful as a service can be: it repeats the key in its complaint.
            return web.Response(status=401, text=json.dumps({"message": f"bad key {sent}"}))
        if self.mood == "broken":
            return web.Response(status=500, text=f"crashed while checking {sent}")
        if self.mood == "echoing":
            return web.json_response({"total": 1, "webcams": [
                {**webcam(7, 60.2, 24.9), "title": f"Camera of {sent}"}]})
        cams = [webcam(7, 60.2, 24.9), webcam(8, 60.25, 24.95)]
        if "id" in request.match_info:
            cam = next(c for c in cams if str(c["webcamId"]) == request.match_info["id"])
            cam["images"]["current"]["preview"] += f"?token=n{self.token}"
            return web.json_response(cam)
        return web.json_response({"total": 2, "webcams": cams})


@pytest.fixture
async def with_windy(request, aiohttp_server, client_for, home, dist, monkeypatch):
    """An engine whose only camera source is Windy, with the key read from keys.json."""
    monkeypatch.setattr(windy, "MIN_GAP", 0.0)
    service = Windy()
    app = web.Application()
    app.add_routes([web.get("/webcams/api/v3/webcams", service.answer),
                    web.get("/webcams/api/v3/webcams/{id}", service.answer)])
    server = await aiohttp_server(app)
    key = getattr(request, "param", FAKE_KEY)                 # a test may ask for another made-up key
    (home / "keys.json").write_text(
        json.dumps({"windy_webcams": key, "windy_map_forecast": "ANOTHERKEY-12345678"}),
        encoding="utf-8")
    engine = Engine(token=TOKEN, source="none", dist=dist)
    assert engine.keys.names() == ["windy_map_forecast", "windy_webcams"]
    source = WindyWebcams(engine.keys.get("windy_webcams"), redact=engine.keys.redact,
                          api=f"http://127.0.0.1:{server.port}/webcams/api/v3")
    engine.camera_sources = [source]
    engine.cameras = CameraStore(home / "cameras", [source])
    engine.cameras.on_change = engine._status_changed
    client = await client_for(engine)
    client.service, client.windy = service, source
    return client


HELSINKI = "24.6,60.05,25.3,60.35"


async def test_windy_cameras_through_the_engine(with_windy, monkeypatch):
    client = with_windy
    await cameras_on(client)
    assert client.service.seen == []                          # nothing until the map shows a place
    assert (await markers(client, HELSINKI, zoom=8))["cameras"] == []
    assert client.service.seen == []                          # nor while zoomed out
    answer = await markers(client, HELSINKI, zoom=10)
    assert sorted(marker[0] for marker in answer["cameras"]) == ["c:windy:7", "c:windy:8"]
    assert {marker[3] for marker in answer["cameras"]} == {"image"}
    assert {marker[4] for marker in answer["cameras"]} == {"port"}
    asked = len(client.service.seen)
    await markers(client, HELSINKI, zoom=11)
    assert len(client.service.seen) == asked                  # the area is in hand: not asked again

    # Asked a moment ago with the area: looking at one camera costs Windy nothing.
    await client.get("/api/camera/c:windy:7")
    assert len(client.service.seen) == asked
    monkeypatch.setattr(windy, "FRESH_FOR", 0.0)              # as if minutes had passed
    first = await (await client.get("/api/camera/c:windy:7")).json()
    second = await (await client.get("/api/camera/c:windy:7")).json()
    assert len(client.service.seen) == asked + 2              # asked again each time
    assert first["url"] != second["url"]                      # fresh addresses each time
    assert first["url"].startswith("https://imgproxy.windy.com/_/preview/plain/current/7/")
    assert set(first) >= CAMERA_KEYS
    assert first["source"] == "Windy Webcams" and first["credit"] == "Webcams provided by Windy.com"
    assert first["credit_link"] == "https://www.windy.com/webcams"
    assert first["live_link"] is None
    assert first["credit_also"] == {"text": "add a webcam", "link": "https://www.windy.com/webcams/add"}
    assert first["page"] == "https://windy.com/webcams/7" and first["reask"] is True
    assert first["player"] == "https://webcams.windy.com/webcams/public/embed/player/7/day"
    assert first["updated"] == 1796161358 and first["refresh_s"] == 300

    opened = []
    client.engine.open_in_browser = opened.append
    assert (await client.post("/api/open", json={"camera": "c:windy:7"})).status == 204
    assert opened == ["https://windy.com/webcams/7"]          # every picture links back to Windy

    policy = directives((await client.get(f"/?token={TOKEN}")).headers["Content-Security-Policy"])
    assert policy["frame-src"] == ["https://webcams.windy.com"]
    assert "https://imgproxy.windy.com" in policy["img-src"]


async def test_the_key_never_leaves_the_engine(with_windy, home, caplog, monkeypatch):
    """Every answer, message, log line and file is searched for the made-up key."""
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(windy, "FRESH_FOR", 0.0)              # every look at a camera asks Windy
    client = with_windy
    outputs = []

    async def collect(reply):
        outputs.append(f"{reply.status} {dict(reply.headers)} {await reply.text()}")

    ws = await open_ws(client)
    messages = []

    async def listen():
        async for frame in ws:
            messages.append(frame.data)
    listening = asyncio.create_task(listen())
    await ws.send_str(json.dumps({"t": "view", "bbox": [24.6, 60.05, 25.3, 60.35], "zoom": 10}))
    await collect(await client.post("/api/layers", json={"cameras": True, "weather": True}))
    for mood in ("well", "echoing", "refusing", "broken", "well"):
        client.service.mood = mood
        # Forget what is held and any pause, so that each mood is really met.
        client.windy._tiles.clear()
        client.windy._pause_until = 0.0
        await collect(await client.get(f"/api/cameras?bbox={HELSINKI}&zoom=10"))
        await collect(await client.get("/api/camera/c:windy:7"))
        await collect(await client.get("/api/camera/c:windy:8"))
        await collect(await client.get("/api/state"))
        await collect(await client.get("/api/weather"))
        await collect(await client.get(f"/?token={TOKEN}"))
        await collect(await client.put("/api/settings", json={"cameras_off": []}))
        await collect(await client.post("/api/open", json={"camera": "c:windy:nope"}))
        await asyncio.sleep(0.4)                              # let the status go out
    await collect(await client.put("/api/settings", json={"windy_webcams": "x"}))
    await collect(await client.post("/api/layers", json={"cameras": False}))
    await asyncio.sleep(0.4)
    await ws.close()
    await listening
    assert any('"t":"status"' in message and "did not accept the key" in message
               for message in messages)                       # the trouble was told, in plain words

    # Windy did get the key, in the header, and never in an address.
    assert len(client.service.seen) >= 10
    for address, sent in client.service.seen:
        assert sent == FAKE_KEY and FAKE_KEY not in address

    files = [path.read_text(encoding="utf-8", errors="replace")
             for path in home.rglob("*") if path.is_file() and path.name != "keys.json"]
    assert files                                              # settings.json was written
    everything = "\n".join(outputs + messages + files) + caplog.text + repr(client.engine.keys)
    assert "Camera of" in everything                          # the echoing answer did come through
    assert FAKE_KEY not in everything
    assert "ANOTHERKEY" not in everything                     # nor the key MAATS does not use yet
    assert "x-windy-api-key" not in everything.lower()
    # Not in the settings, by any road.
    assert "windy_webcams" not in json.dumps(client.engine.settings.values)


# Made up, with the characters JSON writes differently (a quote, a backslash).
TRICKY_KEY = 'Ab"c\\d/e+f=0123456789<x>&y'


@pytest.mark.parametrize("with_windy", [TRICKY_KEY], indirect=True)
async def test_a_key_with_a_quote_or_a_backslash_never_leaves_either(with_windy, caplog):
    """JSON puts a backslash before a quote or a backslash: the key must be found in that form too."""
    caplog.set_level(logging.DEBUG)
    client = with_windy
    client.service.mood = "echoing"                           # Windy repeats the key in a camera's name
    ws = await open_ws(client)
    messages = []

    async def listen():
        async for frame in ws:
            messages.append(frame.data)
    listening = asyncio.create_task(listen())
    await cameras_on(client)
    texts = [await (await client.get(f"/api/cameras?bbox={HELSINKI}&zoom=10")).text(),
             await (await client.get("/api/camera/c:windy:7")).text(),
             await (await client.get("/api/state")).text()]
    client.service.mood = "refusing"
    client.windy._tiles.clear()
    texts.append(await (await client.get(f"/api/cameras?bbox={HELSINKI}&zoom=10")).text())
    texts.append(await (await client.get("/api/state")).text())
    await asyncio.sleep(0.4)
    await ws.close()
    await listening
    assert client.service.seen and all(sent == TRICKY_KEY for _, sent in client.service.seen)
    everything = "\n".join(texts + messages) + caplog.text
    assert "Camera of" in everything                          # the echoing answer did come through
    for form in (TRICKY_KEY, json.dumps(TRICKY_KEY)[1:-1], 'Ab\\"c', "0123456789<x>"):
        assert form not in everything, form
    for text in texts:
        json.loads(text)                                      # hiding it did not break the answers


async def test_the_forecast_key_is_not_used(with_windy):
    await cameras_on(with_windy)
    await markers(with_windy, HELSINKI, zoom=10)
    assert all(sent == FAKE_KEY for _, sent in with_windy.service.seen)
    assert all("ANOTHERKEY" not in address for address, _ in with_windy.service.seen)
