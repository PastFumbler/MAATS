"""The rain radar, engine side (docs/ARCHITECTURE.md, "Weather maps", "Radar").

RainViewer is played by a stand-in on 127.0.0.1: a made-up index and made-up
pictures (a few bytes that start as a PNG does). Nothing leaves this PC, and
nothing is written to disk.
"""

import asyncio
import json

import pytest
from aiohttp import web

from conftest import layers, next_message, open_ws
from engine import wxradar
from engine.app import Engine
from engine.wxradar import MadeUpRadar, NoRadar, RadarBusy, WxRadar, read_index

TOKEN = "test-token"
NOW = 1796572900                       # a made-up moment (6 December 2026)
FRAMES = [NOW - 600 * k - 100 for k in range(12, -1, -1)]      # 13 frames, 10 minutes apart, newest last
PICTURE = wxradar.PNG_MAGIC + b"made-up radar picture"


class RainViewer:
    """The stand-in: the index, the pictures, and failures on demand."""

    def __init__(self):
        self.requests: list[str] = []
        self.frames = list(FRAMES)
        self.host: str | None = None          # the picture host the index names (the stand-in itself by default)
        self.index_status = 200
        self.tile_status = 200
        self.retry_after: str | None = None
        self.redirect = False
        self.delay = 0.0                      # seconds before a picture is answered (requests on their way together)

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/public/weather-maps.json", self._index), web.get("/{path:.*}", self._picture)])
        return app

    async def _index(self, request):
        self.requests.append(request.path_qs)
        if self.index_status != 200:
            return web.Response(status=self.index_status, headers={"Retry-After": self.retry_after or "60"})
        body = {"version": "2.0", "generated": NOW, "host": self.host or self.base.rstrip("/"),
                "radar": {"past": [{"time": t, "path": f"/v2/radar/{t:x}"} for t in self.frames], "nowcast": []},
                "satellite": {"infrared": []}}
        return web.json_response(body)

    async def _picture(self, request):
        self.requests.append(request.path_qs)
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.redirect:
            raise web.HTTPFound("https://elsewhere.example/picture.png")
        if self.tile_status != 200:
            headers = {"Retry-After": self.retry_after} if self.retry_after else {}
            return web.Response(status=self.tile_status, headers=headers)
        return web.Response(body=PICTURE, content_type="image/png")

    def pictures(self):
        return [path for path in self.requests if not path.startswith("/public/")]


@pytest.fixture
async def rainviewer(aiohttp_server):
    made = RainViewer()
    made.server = await aiohttp_server(made.app())
    made.base = str(made.server.make_url("/"))
    return made


class Pace:
    """A stand-in for the pace's clock and sleep: sleeping moves the clock on at once."""

    def __init__(self):
        self.now = 1000.0
        self.slept: list[float] = []

    def monotonic(self):
        return self.now

    async def sleep(self, seconds):
        self.slept.append(seconds)
        self.now += seconds


def radar_for(rainviewer, clock=lambda: NOW, pace=None):
    pace = pace or Pace()
    return WxRadar(clock=clock, index=f"{rainviewer.base}public/weather-maps.json", hosts={"127.0.0.1"},
                   monotonic=pace.monotonic, sleep=pace.sleep)


async def until(happened, seconds=10.0):
    async with asyncio.timeout(seconds):
        while not happened():
            await asyncio.sleep(0.02)


# ------------------------------------------------------------------ the index

def test_the_index_is_read_with_its_host_and_frames_only():
    body = json.dumps({"host": "https://tilecache.rainviewer.com", "radar": {"past": [
        {"time": 1796566200, "path": "/v2/radar/267c295571ef"}, {"time": 1796565600, "path": "/v2/radar/5e6ed3bf6847"},
        {"time": 1796566800, "path": "/v2/radar/../../elsewhere"}, {"time": "1796567400", "path": "/v2/radar/a"},
        {"time": 1796568000, "path": "https://elsewhere.example/v2/radar/b"}, {"time": True, "path": "/v2/radar/c"},
    ]}}).encode()
    host, frames = read_index(body, wxradar.TILE_HOSTS)
    assert host == "https://tilecache.rainviewer.com"
    assert frames == [(1796565600, "/v2/radar/5e6ed3bf6847"), (1796566200, "/v2/radar/267c295571ef")]
    for wrong in ("http://tilecache.rainviewer.com", "https://tilecache.rainviewer.com.example",
                  "https://elsewhere.example", "https://tilecache.rainviewer.com/v2", "https://user@tilecache.rainviewer.com",
                  None, 7):
        spoilt = json.dumps({"host": wrong, "radar": {"past": []}}).encode()
        with pytest.raises(wxradar.SourceError, match="another picture host"):
            read_index(spoilt, wxradar.TILE_HOSTS)
    for wrong in (b"not json", b"[]", json.dumps({"host": "https://tilecache.rainviewer.com"}).encode()):
        with pytest.raises(wxradar.SourceError):
            read_index(wrong, wxradar.TILE_HOSTS)
    # An empty list is no failure: there is no radar right now.
    assert read_index(json.dumps({"host": "https://tilecache.rainviewer.com", "radar": {"past": []}}).encode(),
                      wxradar.TILE_HOSTS)[1] == []


async def test_nothing_is_asked_while_the_radar_is_off_and_the_index_once_when_on(rainviewer):
    radar = radar_for(rainviewer)
    assert radar.answer() == {"on": False, "frame": None, "tiles": None, "maxzoom": 7, "frames": 0, "loading": False,
                              "fetched": None, "trouble": None, "retry_at": None,
                              "credit": "Weather data by RainViewer", "link": "https://www.rainviewer.com/"}
    assert radar.status()["state"] == "off" and await radar.tile(FRAMES[-1], 3, 1, 1) is None
    await asyncio.sleep(0.1)
    assert rainviewer.requests == []
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        answer = radar.answer()
        assert answer["frame"] == FRAMES[-1] and answer["frames"] == 13 and answer["loading"] is False
        assert answer["tiles"] == f"/wx/radar/{FRAMES[-1]}/{{z}}/{{x}}/{{y}}.png"
        status = radar.status()
        assert status["id"] == "rainviewer" and status["kind"] == "weather" and status["state"] == "live"
        assert status["count"] == 13 and status["age"] == 100 and status["credit"] == "Weather data by RainViewer"
        await asyncio.sleep(0.2)
        assert rainviewer.requests == ["/public/weather-maps.json"]
    finally:
        await radar.stop()
    assert radar.status()["state"] == "off" and radar.answer()["on"] is False


async def test_a_picture_is_asked_once_for_a_frame_of_the_index_only_and_zoom_7_at_most(rainviewer):
    radar = radar_for(rainviewer)
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        newest = FRAMES[-1]
        assert await radar.tile(newest, 3, 4, 2) == PICTURE
        assert rainviewer.pictures() == [f"/v2/radar/{newest:x}/256/3/4/2/2/1_1.png"]
        assert await radar.tile(newest, 3, 4, 2) == PICTURE                      # from memory
        assert await radar.tile(FRAMES[0], 7, 127, 127) == PICTURE               # an older frame of the index
        assert len(rainviewer.pictures()) == 2
        for frame, z, x, y in ((newest + 1, 3, 4, 2), (newest, 8, 0, 0), (newest, 3, 8, 0), (newest, 3, 0, 8),
                               (newest, -1, 0, 0)):
            assert await radar.tile(frame, z, x, y) is None, (frame, z, x, y)
        assert len(rainviewer.pictures()) == 2                                   # none of those was asked
    finally:
        await radar.stop()


async def test_another_host_a_redirect_or_not_a_png_gives_no_picture(rainviewer):
    rainviewer.host = "https://elsewhere.example"
    radar = radar_for(rainviewer)
    await radar.switch(True)
    try:
        await until(lambda: radar.status()["state"] == "error")
        assert "another picture host" in radar.status()["detail"] and radar.answer()["tiles"] is None
        assert radar.answer()["trouble"] == "RainViewer's index names another picture host"
    finally:
        await radar.stop()
    rainviewer.host = None
    radar = radar_for(rainviewer)
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        rainviewer.redirect = True
        assert await radar.tile(FRAMES[-1], 2, 1, 1) is None                     # the redirect is not followed
        assert len(rainviewer.pictures()) == 1
        rainviewer.redirect = False
        rainviewer.tile_status = 500
        assert await radar.tile(FRAMES[-1], 2, 1, 2) is None
    finally:
        await radar.stop()


async def test_pictures_are_paced_and_a_long_wait_is_refused(rainviewer):
    pace = Pace()
    radar = radar_for(rainviewer, pace=pace)
    radar.per_minute, radar.burst = 60, 2
    radar._tokens = 2.0
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        for x in range(4):
            assert await radar.tile(FRAMES[-1], 2, x, 0) == PICTURE
        # Two at once (the burst), then one a second (60 a minute).
        assert [round(wait, 3) for wait in pace.slept] == [1.0, 1.0]
        # A wait longer than WAIT_MOST is refused at once: the page is answered 503.
        radar.per_minute = 1
        with pytest.raises(RadarBusy):
            await radar.tile(FRAMES[-1], 2, 0, 1)
        assert len(rainviewer.pictures()) == 4
    finally:
        await radar.stop()
    # The real pace is far under RainViewer's 500 a minute.
    assert wxradar.TILES_PER_MINUTE <= 100 and wxradar.TILES_BURST <= 30 and wxradar.MAX_ZOOM == 7


async def test_a_429_stops_every_picture_request_for_as_long_as_asked(rainviewer):
    pace = Pace()
    radar = radar_for(rainviewer, pace=pace)
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        rainviewer.tile_status, rainviewer.retry_after = 429, "300"
        with pytest.raises(RadarBusy):
            await radar.tile(FRAMES[-1], 4, 1, 1)
        assert "asked to slow down" in radar.status()["detail"]
        rainviewer.tile_status = 200
        pace.now += 299
        for x in range(3):
            with pytest.raises(RadarBusy):
                await radar.tile(FRAMES[-1], 4, x, 2)
        assert len(rainviewer.pictures()) == 1                                   # nothing asked meanwhile
        pace.now += 2
        assert await radar.tile(FRAMES[-1], 4, 1, 1) == PICTURE
        # A later 429 waits at least a minute, even when asked for less.
        rainviewer.tile_status, rainviewer.retry_after = 429, "1"
        with pytest.raises(RadarBusy):
            await radar.tile(FRAMES[-1], 4, 3, 3)
        assert radar._paused_until - pace.now >= 60
    finally:
        await radar.stop()


async def test_answers_of_requests_on_their_way_together_are_one_pause(rainviewer):
    pace = Pace()
    radar = radar_for(rainviewer, pace=pace)
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        rainviewer.tile_status, rainviewer.retry_after, rainviewer.delay = 429, "60", 0.3
        made = await asyncio.gather(*(radar.tile(FRAMES[-1], 4, x, 5) for x in range(4)), return_exceptions=True)
        assert all(isinstance(one, RadarBusy) for one in made)
        assert len(rainviewer.pictures()) == 4                                   # all four were on their way
        # One pause of a minute, not four that double: 60 s, not 480.
        assert radar._busy_times == 1 and radar._paused_until - pace.now == 60
        # The next pause (no picture came in between) doubles.
        pace.now += 61
        with pytest.raises(RadarBusy):
            await radar.tile(FRAMES[-1], 4, 0, 6)
        assert radar._busy_times == 2 and radar._paused_until - pace.now == 120
    finally:
        await radar.stop()


async def test_a_pause_is_on_the_card_and_the_light_until_it_is_over(rainviewer):
    clock, pace = [NOW], Pace()
    radar = radar_for(rainviewer, clock=lambda: clock[0], pace=pace)
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        rainviewer.tile_status, rainviewer.retry_after = 429, "3600"
        with pytest.raises(RadarBusy):
            await radar.tile(FRAMES[-1], 4, 1, 1)
        answer, status = radar.answer(), radar.status()
        assert answer["trouble"] == "RainViewer asked to slow down" and answer["retry_at"] == NOW + 3600
        assert answer["frame"] == FRAMES[-1]                                     # the frame stays
        assert status["state"] == "stale" and status["detail"] == (
            "Radar: RainViewer asked to slow down; new pictures in 60 min")
        assert radar._sleep_seconds() <= 3600.5                                  # the loop wakes when it is over
        # A good index read meanwhile does not hide the pause.
        rainviewer.tile_status = 200
        clock[0] += 601
        pace.now += 601
        asked = len(rainviewer.requests)
        await radar._look()
        assert len(rainviewer.requests) == asked + 1
        assert radar.status()["state"] == "stale" and "new pictures in 50 min" in radar.status()["detail"]
        assert radar.answer()["trouble"] == "RainViewer asked to slow down"
        # Over: the card and the light say so at once, and the engine is told.
        rev = radar.rev
        pace.now += 3000
        await radar._look()
        assert radar.answer()["trouble"] is None and radar.answer()["retry_at"] is None
        assert radar.status()["state"] == "live" and radar.status()["detail"] == "" and radar.rev > rev
        assert await radar.tile(FRAMES[-1], 4, 1, 1) == PICTURE
    finally:
        await radar.stop()


async def test_switched_off_and_on_again_it_says_at_once_what_it_shows(rainviewer):
    clock = [NOW]
    radar = radar_for(rainviewer, clock=lambda: clock[0])
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        assert radar.status()["state"] == "live"
        # Off and on again within the 10 minutes: no index read, and "live" at once (not "connecting").
        await radar.switch(False)
        assert radar.status()["state"] == "off" and radar.status()["detail"] == ""
        await radar.switch(True)
        assert radar.status()["state"] == "live" and radar.status()["detail"] == ""
        assert radar.answer()["frame"] == FRAMES[-1] and radar.answer()["loading"] is False
        await asyncio.sleep(0.2)
        assert rainviewer.requests == ["/public/weather-maps.json"]
        # After a failure, with the frame known: "stale" again, with the reason and the minutes left.
        rainviewer.index_status = 500
        clock[0] += 601
        await radar._look()
        await radar.switch(False)
        clock[0] += 20
        await radar.switch(True)
        status = radar.status()
        assert status["state"] == "stale" and status["detail"] == (
            "Radar: RainViewer answered HTTP 500; showing the last frame known; trying again in 1 min")
        assert radar.answer()["trouble"] == "RainViewer answered HTTP 500"
    finally:
        await radar.stop()
    # A failure with no frame known: "error", with its reason.
    rainviewer.index_status = 500
    radar = radar_for(rainviewer)
    await radar.switch(True)
    try:
        await until(lambda: radar.status()["state"] == "error")
        await radar.switch(False)
        await radar.switch(True)
        assert radar.status()["state"] == "error"
        assert radar.status()["detail"] == "Radar: RainViewer answered HTTP 500; trying again in 1 min"
    finally:
        await radar.stop()


async def test_an_index_failure_backs_off_and_keeps_the_frame_known(rainviewer):
    clock = [NOW]
    radar = radar_for(rainviewer, clock=lambda: clock[0])
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        rainviewer.index_status = 500
        clock[0] += 601
        await radar._look()
        assert radar.status()["state"] == "stale" and "trying again in 1 min" in radar.status()["detail"]
        assert radar.answer()["frame"] == FRAMES[-1] and radar.answer()["trouble"] == "RainViewer answered HTTP 500"
        asked = len(rainviewer.requests)
        await radar._look()                                                        # within the pause: nothing
        assert len(rainviewer.requests) == asked
        rainviewer.index_status, rainviewer.retry_after = 429, "900"
        clock[0] += 61
        await radar._look()
        assert radar.answer()["retry_at"] >= clock[0] + 900
        rainviewer.index_status = 200
        clock[0] += 901
        rainviewer.frames = FRAMES[1:] + [FRAMES[-1] + 600]
        await radar._look()
        assert radar.status()["state"] == "live" and radar.answer()["frame"] == FRAMES[-1] + 600
        # Every 10 minutes, not sooner.
        asked = len(rainviewer.requests)
        clock[0] += 300
        await radar._look()
        assert len(rainviewer.requests) == asked
    finally:
        await radar.stop()


async def test_an_empty_frame_list_says_there_is_no_radar_now(rainviewer):
    rainviewer.frames = []
    radar = radar_for(rainviewer)
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["fetched"])
        answer = radar.answer()
        assert answer["frames"] == 0 and answer["frame"] is None and answer["tiles"] is None
        assert answer["loading"] is False and answer["trouble"] is None
        assert radar.status()["state"] == "live" and "no radar pictures right now" in radar.status()["detail"]
        assert await radar.tile(FRAMES[-1], 2, 1, 1) is None and rainviewer.pictures() == []
    finally:
        await radar.stop()


async def test_the_pictures_kept_in_memory_stay_under_their_cap(rainviewer):
    radar = radar_for(rainviewer)
    radar._tiles.most = 3 * len(PICTURE)
    radar.burst = radar._tokens = 50
    await radar.switch(True)
    try:
        await until(lambda: radar.answer()["frame"])
        for x in range(10):
            await radar.tile(FRAMES[-1], 4, x, 0)
        assert len(radar._tiles) == 3 and radar._tiles.size <= 3 * len(PICTURE)
        await radar.switch(False)
        assert len(radar._tiles) == 0
    finally:
        await radar.stop()


# ------------------------------------------------------ the engine and routes

@pytest.fixture
async def engine_with(aiohttp_client, dist, rainviewer):
    async def start(source="live"):
        engine = Engine(token=TOKEN, source=source, seed=1, dist=dist)
        if source == "live":
            engine.wxradar = radar_for(rainviewer)
            engine.wxradar.on_change = engine._wxradar_changed
        client = await aiohttp_client(engine.build_app())
        client.engine = engine
        await client.get(f"/?token={TOKEN}")
        return client
    return start


async def test_radar_is_the_eleventh_layer_and_its_route_serves_pictures(engine_with, rainviewer):
    client = await engine_with()
    state = await (await client.get("/api/state")).json()
    assert list(state["layers"])[-1] == "radar" and state["layers"] == layers()
    entry = [source for source in state["sources"] if source["id"] == "rainviewer"][0]
    assert entry["kind"] == "weather" and entry["state"] == "off" and entry["link"] == "https://www.rainviewer.com/"
    newest = FRAMES[-1]
    assert (await client.get(f"/wx/radar/{newest}/3/4/2.png")).status == 404           # off
    assert rainviewer.requests == []
    ws = await open_ws(client)
    assert await (await client.post("/api/layers", json={"radar": True})).json() == layers(radar=True)
    message = await next_message(ws, "wxmaps")
    async with asyncio.timeout(10):
        while not message["radar"]["tiles"]:
            message = await next_message(ws, "wxmaps")
    assert message["on"] is False and message["radar"]["frame"] == newest       # no forecast map is on
    wx = await (await client.get("/api/wx")).json()
    assert wx["radar"]["tiles"] == f"/wx/radar/{newest}/{{z}}/{{x}}/{{y}}.png"
    answer = await client.get(f"/wx/radar/{newest}/3/4/2.png")
    assert answer.status == 200 and answer.content_type == "image/png" and await answer.read() == PICTURE
    assert answer.headers["Cache-Control"] == "private, max-age=3600"
    for wrong in (f"/wx/radar/{newest}/8/0/0.png", f"/wx/radar/{newest + 1}/3/4/2.png", f"/wx/radar/{newest}/3/4/2.jpg",
                  f"/wx/radar/{newest}/3/9/2.png", f"/wx/radar/{newest}/3/4/2.png?x=1", f"/wx/radar/abc/3/4/2.png"):
        assert (await client.get(wrong)).status == 404, wrong
    assert len(rainviewer.pictures()) == 1
    # Busy: 503 at once.
    rainviewer.tile_status, rainviewer.retry_after = 429, "120"
    busy = await client.get(f"/wx/radar/{newest}/3/4/3.png")
    assert busy.status == 503 and busy.headers["Cache-Control"] == "no-store"
    # A window that connects while the radar is on gets it at once.
    later = await open_ws(client)
    assert (await next_message(later, "wxmaps"))["radar"]["frame"] == newest
    # The time route is the forecast's only.
    assert (await client.post("/api/wx/time", json={"ahead": 3})).status == 409
    await client.post("/api/layers", json={"radar": False})
    assert (await client.get(f"/wx/radar/{newest}/3/4/2.png")).status == 404
    assert (await (await client.get("/api/wx")).json())["radar"]["on"] is False
    client.session.cookie_jar.clear()
    assert (await client.get(f"/wx/radar/{newest}/3/4/2.png")).status == 401
    await ws.close()
    await later.close()


async def test_the_rev_grows_with_a_change_of_the_radar_alone(engine_with, rainviewer):
    client = await engine_with()
    before = (await (await client.get("/api/wx")).json())["rev"]
    forecast = client.engine.wxmaps.rev
    await client.post("/api/layers", json={"radar": True})
    async with asyncio.timeout(10):
        while not (wx := await (await client.get("/api/wx")).json())["radar"]["frame"]:
            await asyncio.sleep(0.03)
    # The forecast's own rev did not move: the radar's switch and its frame did.
    assert client.engine.wxmaps.rev == forecast and wx["rev"] >= before + 2
    client.engine.wxradar._changed()
    assert (await (await client.get("/api/wx")).json())["rev"] == wx["rev"] + 1


async def test_rain_to_radar_in_one_request(engine_with, rainviewer):
    client = await engine_with()
    await client.post("/api/layers", json={"rain": True})
    answer = await client.post("/api/layers", json={"rain": False, "radar": True})
    assert await answer.json() == layers(radar=True)
    async with asyncio.timeout(10):
        while not (await (await client.get("/api/wx")).json())["radar"]["frame"]:
            await asyncio.sleep(0.03)


async def test_fake_makes_up_frames_and_pictures_and_none_drives_nothing(engine_with, rainviewer):
    client = await engine_with(source="fake")
    entry = [source for source in (await (await client.get("/api/state")).json())["sources"]
             if source["id"] == "fake-rainviewer"][0]
    assert entry["label"] == "Test radar" and entry["credit"] == ""
    await client.post("/api/layers", json={"radar": True})
    for _ in range(300):
        wx = await (await client.get("/api/wx")).json()
        if wx["radar"]["tiles"]:
            break
        await asyncio.sleep(0.03)
    assert wx["radar"]["frames"] == 13 and wx["radar"]["credit"] == ""
    picture = await client.get(wx["radar"]["tiles"].format(z=7, x=70, y=50))
    assert picture.status == 200 and (await picture.read()).startswith(wxradar.PNG_MAGIC)
    assert not (client.engine.home / "weather").exists() and rainviewer.requests == []
    none = await engine_with(source="none")
    state = await (await none.get("/api/state")).json()
    assert not [source for source in state["sources"] if "rainviewer" in source["id"]]
    await none.post("/api/layers", json={"radar": True})
    await asyncio.sleep(0.2)
    assert (await (await none.get("/api/wx")).json())["radar"]["tiles"] is None
    assert isinstance(MadeUpRadar(), WxRadar) and NoRadar().listed is False and rainviewer.requests == []
