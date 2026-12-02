"""The Open Waters ship feed, against a stand-in for the service on this machine.

Nothing here touches the internet: `Service` below answers on 127.0.0.1 with
the hand-made samples in fixtures/openwaters (invented vessels, in the exact
shape of the real answers). The stand-in's clock says 1 January 2030, 12:00:20,
which is how the tests see that times are moved onto the engine's own clock.
"""

import asyncio
import json
import struct
import time
from pathlib import Path

import pytest
from aiohttp import web

from engine.sources import openwaters
from engine.sources.openwaters import (Budget, OpenWaters, Ship, area, decode_tile,
                                       feed_time, saved_token, tile_of, tile_point, tiles_for,
                                       view_boxes)
from engine.world import World
from test_api import check_item

FIXTURES = Path(__file__).parent / "fixtures" / "openwaters"
STREAM = json.loads((FIXTURES / "stream.json").read_text(encoding="utf-8"))
SERVICE_DATE = "Tue, 01 Jan 2030 12:00:20 GMT"

HELSINKI = (24.5, 59.9, 25.4, 60.3)      # west, south, east, north: 0.36 square degrees
FERRY, TANKER, BOAT = "s:230990010", "s:636990020", "s:230990030"


# ------------------------------------------------- building a vector tile

def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        out.append((n & 0x7F) | (0x80 if n > 0x7F else 0))
        n >>= 7
        if not n:
            return bytes(out)


def _part(number: int, payload) -> bytes:
    if isinstance(payload, int):
        return _varint(number << 3) + _varint(payload)
    return _varint(number << 3 | 2) + _varint(len(payload)) + payload


def _zigzag(n: int) -> int:
    return (n << 1) ^ (n >> 63)


def make_tile(points, layer="vessels", extent=4096) -> bytes:
    """A vector tile holding points [(px, py, properties)], built by hand."""
    keys, values, features = [], [], b""
    for px, py, properties in points:
        tags = b""
        for key, value in properties.items():
            if key not in keys:
                keys.append(key)
            if isinstance(value, str):
                coded = _part(1, value.encode())
            elif isinstance(value, float):
                coded = _varint(3 << 3 | 1) + struct.pack("<d", value)
            else:
                coded = _part(4, value)
            if coded not in values:
                values.append(coded)
            tags += _varint(keys.index(key)) + _varint(values.index(coded))
        shape = _varint(9) + _varint(_zigzag(px)) + _varint(_zigzag(py))
        features += _part(2, _part(1, properties.get("mmsi", 0)) + _part(2, tags)
                          + _part(3, 1) + _part(4, shape))
    body = (_part(15, 2) + _part(1, layer.encode()) + features
            + b"".join(_part(3, key.encode()) for key in keys)
            + b"".join(_part(4, value) for value in values) + _part(5, extent))
    return _part(3, body)


TILE_POINTS = [
    (1024, 2048, {"mmsi": 230990010, "kind": "vessel", "source": "digitraffic",
                  "station": "digitraffic", "age_s": 30, "name": "SAMPLE FERRY", "class": "A",
                  "flag": "FI", "type": 61, "nav_status": 0, "length": 200, "to_bow": 20,
                  "to_stern": 180, "beam": 30, "to_port": 15, "to_starboard": 15, "sog": 22.5,
                  "cog": 352.7, "heading": 351, "hdg": 351.0}),
    (3000, 100, {"mmsi": 636990020, "kind": "vessel", "source": "aishub", "station": "aishub",
                 "age_s": 4000, "name": "INVENTED TANKER", "class": "A", "flag": "LR",
                 "type": 80, "nav_status": 1, "sog": 0.0}),
    (-50, 4200, {"mmsi": 230990030, "kind": "vessel", "source": "udp", "station": "udp:0123",
                 "age_s": 5}),                       # in the tile's margin, with next to nothing
    (10, 10, {"mmsi": 992301234, "kind": "aton", "source": "digitraffic",
              "station": "digitraffic", "age_s": 60, "name": "MADE UP BUOY"}),
    (20, 20, {"mmsi": 123, "kind": "vessel", "source": "aishub", "station": "aishub",
              "age_s": 60}),
]
SHIP_TILE = (3, 4, 2)       # zoom, column, row: the one tile that has ships in it


# ------------------------------------------------------------ the stand-in

class Service:
    """Answers like ais.openwaters.io, and remembers what it was asked."""

    def __init__(self):
        self.asked: list[tuple[str, dict, float]] = []     # path, query, when
        self.agents: set[str | None] = set()
        self.fail: dict[str, list] = {}        # route name -> answers to give first
        self.refuse_boxes = False
        self.frames: list[dict] = []           # what clients sent on the stream
        self.sockets: list[web.WebSocketResponse] = []
        self.busy = self.busiest = 0

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([
            web.get("/v1/vessels", self._vessels),
            web.get("/v1/vessels/tiles/{z}/{x}/{y}", self._tile),
            web.get("/v1/vessels/{mmsi}", self._vessel),
            web.get("/v1/vessels/{mmsi}/track", self._track),
            web.get("/v1/stream", self._stream),
        ])
        return app

    def paths(self, start: str) -> list[str]:
        return [path for path, _, _ in self.asked if path.startswith(start)]

    def _note(self, request: web.Request, name: str) -> web.Response | None:
        self.asked.append((request.path, dict(request.query), time.monotonic()))
        self.agents.add(request.headers.get("User-Agent"))
        if self.fail.get(name):
            status, headers, *text = self.fail[name].pop(0)
            return web.Response(status=status, text=text[0] if text else "no",
                                headers={"Date": SERVICE_DATE, **headers})
        return None

    def _file(self, name: str) -> web.Response:
        return web.Response(text=(FIXTURES / name).read_text(encoding="utf-8"),
                            content_type="application/geo+json", headers={"Date": SERVICE_DATE})

    async def _vessels(self, request):
        failure = self._note(request, "vessels")
        if failure:
            return failure
        if self.refuse_boxes:
            return web.Response(status=400, text="bbox not allowed for this key\n",
                                headers={"Date": SERVICE_DATE})
        return self._file("vessels.json")

    async def _vessel(self, request):
        failure = self._note(request, "vessel")
        if failure:
            return failure
        if request.match_info["mmsi"] != "230990010":
            return web.json_response({"error": "unknown vessel"}, status=404)
        return self._file("vessel.json")

    async def _track(self, request):
        return self._note(request, "track") or self._file("track.json")

    async def _tile(self, request):
        failure = self._note(request, "tile")
        if failure:
            return failure
        self.busy += 1
        self.busiest = max(self.busiest, self.busy)
        await asyncio.sleep(0.005)
        self.busy -= 1
        tile = tuple(int(request.match_info[part]) for part in "zxy")
        body = make_tile(TILE_POINTS) if tile == SHIP_TILE else make_tile([])
        return web.Response(body=body, content_type="application/vnd.mapbox-vector-tile",
                            headers={"Date": SERVICE_DATE, "Cache-Control": "public, max-age=10"})

    async def _stream(self, request):
        self.asked.append((request.path, dict(request.query), time.monotonic()))
        ws = web.WebSocketResponse()
        ws.headers["Date"] = SERVICE_DATE
        await ws.prepare(request)
        self.sockets.append(ws)
        await ws.send_json(STREAM["welcome"])
        async for frame in ws:
            message = json.loads(frame.data)
            self.frames.append(message)
            if self.refuse_boxes and "bbox" in message:
                await ws.send_json(STREAM["refusal"])
        return ws

    async def say(self, name: str) -> None:
        """Send one of the sample stream events to whoever is listening."""
        for ws in self.sockets:
            if not ws.closed:
                await ws.send_json(STREAM[name])


async def until(condition, timeout=4.0):
    """Wait until something has become true."""
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(0.01)


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    """The feed's waits, shortened so the tests take moments."""
    for name, seconds in (("VIEW_SETTLE_SECONDS", 0.01), ("TICK_SECONDS", 0.03),
                          ("BACKOFF_FIRST_SECONDS", 0.05), ("STREAM_CHECK_SECONDS", 0.02),
                          ("PRUNE_EVERY_SECONDS", 0.03)):
        monkeypatch.setattr(openwaters, name, seconds)


@pytest.fixture
async def service(aiohttp_server):
    service = Service()
    service.server = await aiohttp_server(service.app())
    return service


@pytest.fixture
async def feed(service):
    """An Open Waters source pointed at the stand-in. Stopped when the test ends."""
    source = OpenWaters(World(), base_url=str(service.server.make_url("")))
    yield source
    await source.stop()


def age(feed, object_id) -> float:
    """How old the engine believes a ship's position is, in seconds."""
    return time.time() - feed.world.items[object_id][6]


# ------------------------------------------------------- the small pieces

def test_view_becomes_plain_boxes():
    assert view_boxes((24.5, 59.9, 25.4, 60.3)) == [(59.9, 24.5, 60.3, 25.4)]
    assert view_boxes((-180, -85, 180, 85)) == [(-85, -180.0, 85, 180.0)]
    assert view_boxes((-300, -95, 400, 95)) == [(-90.0, -180.0, 90.0, 180.0)]   # several worlds wide
    # Across the 180 degree line: west is greater than east, and it becomes two boxes.
    assert view_boxes((170, -10, -170, 10)) == [(-10, 170, 10, 180.0), (-10, -180.0, 10, -170)]
    assert view_boxes((170, -10, 190, 10)) == [(-10, 170, 10, 180.0), (-10, -180.0, 10, -170)]
    assert view_boxes((170, -10, 180, 10)) == [(-10, 170, 10, 180.0)]
    assert area(view_boxes((170, -10, -170, 10))) == 400
    assert area(view_boxes(HELSINKI)) == pytest.approx(0.36)


def test_tiles_for_a_view():
    zoom, tiles = tiles_for(view_boxes((-180, -85, 180, 85)))
    assert zoom == 3 and len(tiles) == 64
    zoom, tiles = tiles_for(view_boxes((-10, 40, 20, 60)))        # western Europe
    assert zoom == 6 and len(tiles) <= 64 and tile_of(50, 5, 6) in tiles
    zoom, tiles = tiles_for(view_boxes((170, -10, -170, 10)))     # across the 180 degree line
    assert len(tiles) <= 64 and {x for x, _ in tiles} >= {0, 2 ** zoom - 1}
    assert tiles_for(view_boxes(HELSINKI))[0] == openwaters.TILE_MAX_ZOOM
    assert tile_of(60.17, 24.94, 3) == (4, 2) and tile_of(0, 0, 1) == (1, 1)
    assert tile_of(89.9, -180, 2) == (0, 0) and tile_of(-89.9, 180, 2) == (3, 3)


def test_tile_points_land_where_they_should():
    for lat, lon in ((60.17, 24.94), (-33.9, 151.2), (1.26, 103.8), (40.67, -74.05)):
        for zoom in (0, 3, 8):
            x, y = tile_of(lat, lon, zoom)
            # The four corners of the tile enclose the point.
            north, west = tile_point(zoom, x, y, 0, 0, 4096)
            south, east = tile_point(zoom, x, y, 4096, 4096, 4096)
            assert south <= lat <= north and west <= lon <= (east if east > west else 180)
    assert tile_point(0, 0, 0, 2048, 2048, 4096) == pytest.approx((0, 0))


def test_decode_tile():
    points = decode_tile(make_tile(TILE_POINTS))
    assert [(px, py, extent) for px, py, extent, _ in points][:3] == [
        (1024, 2048, 4096), (3000, 100, 4096), (-50, 4200, 4096)]
    assert points[0][3] == TILE_POINTS[0][2]
    assert isinstance(points[0][3]["sog"], float) and isinstance(points[0][3]["mmsi"], int)
    assert decode_tile(make_tile([])) == [] and decode_tile(b"") == []
    assert decode_tile(make_tile(TILE_POINTS, layer="coverage")) == []     # some other layer
    for junk in (b"\xff\xff\xff", b"not a tile at all", make_tile(TILE_POINTS)[:-7]):
        with pytest.raises(ValueError):
            decode_tile(junk)


def test_feed_times():
    assert feed_time("2030-01-01T12:00:00Z") == 1893499200.0
    assert feed_time("2030-01-01T12:00:00.5Z") == 1893499200.5
    assert feed_time("2030-01-01T12:00:12.354689961Z") == pytest.approx(1893499212.354689)
    assert feed_time("2030-01-01T14:00:00+02:00") == 1893499200.0
    for junk in (None, "", "yesterday", 12):
        assert feed_time(junk) is None


async def test_budget_makes_the_extra_request_wait():
    budget = Budget(3, seconds=0.2)
    started = time.monotonic()
    for _ in range(3):
        await budget.take()
    assert time.monotonic() - started < 0.1
    await budget.take()
    assert time.monotonic() - started >= 0.19


def test_token_comes_from_the_data_folder_only(home):
    assert saved_token(home) is None
    (home / "settings.json").write_text('{"map_style": "ops", "openwaters_token": " ak1.made-up "}',
                                        encoding="utf-8")
    assert saved_token(home) == "ak1.made-up"
    (home / "settings.json").write_text("not json", encoding="utf-8")
    assert saved_token(home) is None


def test_an_exact_position_beats_a_rounded_one_of_the_same_report():
    newer = OpenWaters._newer
    assert newer(Ship(1), 100.0, rough=True)                               # nothing held yet
    exact, rounded = Ship(1, lat=1.0, lon=1.0, ts=100.0), Ship(1, lat=1.0, lon=1.0, ts=100.0,
                                                                rough=True)
    assert newer(rounded, 95.0, rough=False) and not newer(rounded, 80.0, rough=False)
    assert not newer(exact, 105.0, rough=True) and newer(exact, 120.0, rough=True)
    assert not newer(rounded, 101.0, rough=True) and newer(rounded, 103.0, rough=True)
    assert newer(exact, 100.0, rough=False) and not newer(exact, 99.9, rough=False)


# ------------------------------------------------------------ start and stop

async def test_nothing_is_contacted_before_start_or_after_stop(service, feed):
    feed.set_view(HELSINKI, 9)
    feed.set_follow(FERRY)
    await asyncio.sleep(0.1)
    assert service.asked == [] and feed.state == "off"

    await feed.start()
    assert feed.state == "connecting"
    await until(lambda: feed.state == "live" and service.frames)
    # Open Waters is told the project's public home, when there is one.
    from engine import user_agent
    assert service.agents == {user_agent(with_address=True)}

    await feed.stop()
    feed.world.drop_source(feed.id)          # what the engine does on switching the layer off
    asked = len(service.asked)
    await until(lambda: all(ws.closed for ws in service.sockets))
    await asyncio.sleep(0.2)
    assert len(service.asked) == asked and feed.state == "off"
    assert not feed.world.items and feed.world.count(feed.id) == 0
    assert await feed.describe(FERRY) == []


async def test_a_broken_feed_leaves_no_ships_behind(service, feed, monkeypatch):
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3)

    def broken():
        raise RuntimeError("something inside broke")
    monkeypatch.setattr(feed, "_prune", broken)
    await until(lambda: feed.state == "error")
    assert feed.detail == "something inside broke"
    assert feed.world.count(feed.id) == 0 and not feed.world.items


# --------------------------------------------------------------- close view

async def test_close_view_is_filled_by_one_answer_then_kept_live(service, feed):
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3)

    # One request for the view and a little around it, ships only.
    assert service.paths("/v1/vessels") == ["/v1/vessels"] and not service.paths("/v1/vessels/tiles")
    assert service.asked[0][1] == {"bbox": "59.8600,24.4100,60.3400,25.4900", "kind": "vessel",
                                   "max_age": "24h"}
    items = feed.world.items
    # The buoy, the bad MMSI, the "no position" pair and the ship never placed are left out.
    assert set(items) == {FERRY, TANKER, BOAT}
    for item in items.values():
        check_item(item)
    assert items[FERRY][2:6] == [60.05, 24.9, 22.5, 352.7]
    assert items[FERRY][7:12] == [351.0, 3, "SAMPLE FERRY", 200, None]
    assert items[TANKER][4:6] == [0.0, None] and items[TANKER][7:12] == [None, 2, "INVENTED TANKER",
                                                                         183, None]
    assert items[BOAT][7:12] == [None, 0, None, None, None]
    # The ship filter's facts. An area answer has no "class": it comes from the
    # kind of message last heard. No registry: that is only in a ship's own record.
    assert items[FERRY][12:] == ["Finland", 61, "A", None]
    assert items[TANKER][12:] == ["Liberia", 80, "A", None]
    assert items[BOAT][12:] == ["Finland", 0, "B", None]
    # Times are on our clock: the service's clock said 12:00:20 when it answered.
    assert age(feed, FERRY) == pytest.approx(20, abs=2)
    assert age(feed, TANKER) == pytest.approx(120, abs=2)
    assert age(feed, BOAT) == pytest.approx(49.5, abs=2)
    assert feed.state == "live" and feed.detail == ""
    assert "Fintraffic" in feed.credits["digitraffic"] and "AISHub" in feed.credits["aishub"]

    # Then the stream, for the same box and without asking for a replay.
    await until(lambda: service.frames)
    assert service.frames == [{"type": "subscribe", "bbox": [[59.86, 24.41, 60.34, 25.49]]}]

    feed.world.drain()
    await service.say("position")
    await until(lambda: items[FERRY][2] == 60.051)
    assert items[FERRY][2:6] == [60.051, 24.899, 22.4, 352.0] and items[FERRY][7] == 351.0
    assert age(feed, FERRY) == pytest.approx(10, abs=2)
    check_item(items[FERRY])

    # Speed 102.3, course 360 and heading 511 all mean "not available".
    await service.say("class_b_position")
    await until(lambda: items[BOAT][2] == 60.0005)
    assert items[BOAT][3:6] == [25.002, 0.0, None] and items[BOAT][7] is None
    check_item(items[BOAT])

    # What a ship is arrives apart from where it is, and is merged in.
    held = items[TANKER][6]
    await service.say("static")
    await until(lambda: items[TANKER][9] == "RENAMED TANKER")
    assert items[TANKER][8] == 2 and items[TANKER][10] == 190 and items[TANKER][6] == held
    await service.say("class_b_static")
    await until(lambda: items[BOAT][8] == 6)
    assert items[BOAT][10] == 12 and items[BOAT][9] is None

    # A shore station and a ship without a position are not ships on the map.
    await service.say("base_station")
    await service.say("no_fix_position")
    await service.say("position")                      # the same report again: nothing new
    await asyncio.sleep(0.1)
    assert set(items) == {FERRY, TANKER, BOAT}
    changed, gone = feed.world.drain()
    assert {item[0] for item in changed} == {FERRY, TANKER, BOAT} and not gone

    # A small pan inside what was fetched asks for nothing more.
    feed.set_view((24.52, 59.91, 25.42, 60.31), 9)
    await asyncio.sleep(0.15)
    assert len(service.paths("/v1/vessels")) == 1 and len(service.frames) == 1
    # A move elsewhere fetches the new place and moves the stream there.
    feed.set_view((10.0, 54.0, 11.0, 54.5), 9)
    await until(lambda: len(service.frames) == 2)
    assert len(service.paths("/v1/vessels")) == 2
    assert service.frames[1]["bbox"] == [[53.95, 9.9, 54.55, 11.1]]
    assert len(service.sockets) == 1                   # the same connection, a new subscription


async def test_view_across_the_180_degree_line_asks_for_two_boxes(service, feed):
    feed.set_view((178.0, -18.0, -179.0, -16.0), 8)
    await feed.start()
    await until(lambda: service.frames)
    assert service.frames[0]["bbox"] == [[-18.0, 178.0, -16.0, 180.0], [-18.0, -180.0, -16.0, -179.0]]


# ---------------------------------------------------------------- wide view

async def test_world_view_is_drawn_from_tiles(service, feed):
    await feed.start()                                  # no view yet: the whole world
    await until(lambda: len(service.paths("/v1/vessels/tiles/")) == 64 and feed.state == "live")
    assert set(service.paths("/v1/")) == {f"/v1/vessels/tiles/3/{x}/{y}"
                                         for x in range(8) for y in range(8)}
    assert all(query == {"kind": "vessel", "max_age": "24h"} for _, query, _ in service.asked)
    assert 1 < service.busiest <= openwaters.TILES_AT_ONCE

    items = feed.world.items
    assert set(items) == {FERRY, TANKER, BOAT}           # not the buoy, not the bad number
    for item in items.values():
        check_item(item)
    # The ferry sits a quarter across and half down tile 3/4/2.
    assert items[FERRY][2:4] == [pytest.approx(55.776, abs=0.01), pytest.approx(11.25, abs=0.01)]
    assert items[FERRY][4:6] == [22.5, 352.7] and items[FERRY][7:12] == [351.0, 3, "SAMPLE FERRY",
                                                                         200, None]
    assert age(feed, FERRY) == pytest.approx(30, abs=2)
    assert age(feed, TANKER) == pytest.approx(4000, abs=2)
    assert items[BOAT][7:12] == [None, 0, None, None, None]
    # A tile carries "class"; a point without one (the boat) has no class yet.
    assert items[FERRY][12:] == ["Finland", 61, "A", None]
    assert items[TANKER][12:] == ["Liberia", 80, "A", None]
    assert items[BOAT][12:] == ["Finland", 0, None, None]
    assert "sample" in feed.detail and feed.credits["tiles"].startswith("Open Waters AIS")

    # No stream is opened for a wide view, and tiles are not fetched again early.
    await asyncio.sleep(0.2)
    assert len(service.asked) == 64 and not service.sockets


async def test_tiles_are_refreshed_and_unchanged_ships_are_not_sent_again(service, feed, monkeypatch):
    monkeypatch.setattr(openwaters, "TILE_REFRESH_SECONDS", 0.2)
    await feed.start()
    await until(lambda: len(service.asked) == 64 and feed.world.count(feed.id) == 3)
    assert len(feed.world.drain()[0]) == 3
    await until(lambda: len(service.asked) >= 128)
    await asyncio.sleep(0.05)
    assert feed.world.drain() == ([], [])


async def test_followed_ship_is_listened_for_wherever_it_is(service, feed, monkeypatch):
    monkeypatch.setattr(openwaters, "STREAM_IDLE_CLOSE_SECONDS", 0.15)
    feed.set_follow("p:4ca123")                         # a plane: none of our business
    await feed.start()
    await until(lambda: feed.state == "live")
    await asyncio.sleep(0.1)
    assert not service.sockets

    feed.set_follow(FERRY)
    await until(lambda: service.frames)
    assert service.frames == [{"type": "subscribe", "mmsi": [230990010]}]
    await service.say("position")
    await until(lambda: feed.world.items[FERRY][2] == 60.051)   # exact, replacing the tile's rounding

    feed.set_follow(None)
    await until(lambda: len(service.frames) == 2)
    assert service.frames[1] == {"type": "unsubscribe"}
    await until(lambda: service.sockets[0].closed)       # nothing to listen for: hung up
    await asyncio.sleep(0.2)
    assert len(service.sockets) == 1                     # and not dialled again


async def test_refused_box_falls_back_to_tiles(service, feed):
    service.refuse_boxes = True
    feed.set_view(HELSINKI, 9)
    await feed.start()
    # The view is then drawn from tiles instead, at the deepest tile zoom.
    await until(lambda: service.paths("/v1/vessels/tiles/8/") and feed.state == "live")
    assert len(service.paths("/v1/vessels")) - len(service.paths("/v1/vessels/tiles/")) == 1
    await asyncio.sleep(0.15)
    assert len(service.paths("/v1/vessels")) - len(service.paths("/v1/vessels/tiles/")) == 1
    assert not service.frames and "sample" in feed.detail


# ------------------------------------------------------------------ trouble

async def test_errors_back_off_ever_longer_and_then_recover(service, feed):
    service.fail["vessels"] = [(500, {}), (502, {}), (503, {})]
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.state == "error")
    assert feed.detail.startswith("Open Waters has a problem (error 50")
    assert "Trying again in" in feed.detail
    await until(lambda: feed.world.count(feed.id) == 3)
    assert feed.state == "live" and feed.detail == ""
    times = [when for path, _, when in service.asked if path == "/v1/vessels"]
    assert len(times) == 4
    waits = [later - earlier for earlier, later in zip(times, times[1:])]
    assert waits[0] >= 0.05 and waits[1] >= 0.1 and waits[2] >= 0.2


async def test_slow_down_answer_is_obeyed(service, feed):
    service.fail["vessels"] = [(429, {"Retry-After": "1"})]
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.state == "error")
    assert feed.detail == "Open Waters asked us to slow down. Trying again in 1 s."
    await until(lambda: feed.world.count(feed.id) == 3)
    times = [when for path, _, when in service.asked if path == "/v1/vessels"]
    assert len(times) == 2 and times[1] - times[0] >= 1.0


async def test_one_failed_tile_stops_the_round_and_is_fetched_later(service, feed):
    service.fail["tile"] = [(503, {})]
    await feed.start()
    await until(lambda: feed.state == "live")
    paths = service.paths("/v1/vessels/tiles/")
    assert len(set(paths)) == 64 and len(paths) == 65    # the failed one twice, no other repeated


async def test_service_that_cannot_be_reached(feed, service):
    await service.server.close()
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.state == "error")
    assert feed.detail.startswith("Open Waters cannot be reached. Trying again in")
    assert feed.world.count(feed.id) == 0


async def test_stream_that_drops_is_dialled_again(service, feed):
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: service.frames)
    await service.sockets[0].close()
    await until(lambda: len(service.frames) == 2)
    assert len(service.sockets) == 2 and service.frames[1] == service.frames[0]
    await service.say("position")
    await until(lambda: feed.world.items[FERRY][2] == 60.051)


# --------------------------------------------------------------- staleness

async def test_ships_no_longer_heard_are_taken_off_the_map(service, feed, monkeypatch):
    monkeypatch.setattr(openwaters, "KEEP_SECONDS", 0.3)
    feed.set_view(HELSINKI, 9)
    feed.set_follow(BOAT)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3)
    feed.world.drain()
    # The ferry keeps reporting; the tanker falls silent; the followed boat is given longer.
    for _ in range(8):
        await service.say("position")
        await asyncio.sleep(0.06)
    assert set(feed.world.items) == {FERRY, BOAT}
    assert feed.world.drain()[1] == [TANKER]
    assert await feed.describe(TANKER) == []


# ------------------------------------------------------------------ details

async def test_describe_gives_the_whole_story(service, feed):
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3 and service.frames)
    await service.say("position")
    await until(lambda: feed.world.items[FERRY][2] == 60.051)

    fields = await feed.describe(FERRY)
    assert all(isinstance(label, str) and isinstance(value, str) and value for label, value in fields)
    assert fields == [
        ("Type", "Passenger ship, hazard category A (roll-on/roll-off passenger ship)"),
        ("Flag", "Finland"),
        ("MMSI", "230990010"),
        ("IMO", "1111117"),
        ("Call sign", "OJZZ"),
        ("Length and beam", "200 m × 30 m"),
        ("Draught", "7 m"),
        ("Destination", "EEVAN-FIHEL"),
        ("ETA", "1 Dec 19:30 UTC"),
        ("Status", "Under way using engine"),
        ("Speed", "22.4 kn"),
        ("Course", "352°"),
        ("Heading", "351°"),
        ("Rate of turn", "6°/min to port"),
        ("Position accuracy", "High (within 10 m)"),
        ("AIS class", "A (ship transponder)"),
        ("Near", "Helsinki, Finland"),
        ("Operator", "Sample Line"),
        ("Built", "2017, Invented Shipyard"),
        ("Gross tonnage", "49,000"),
        ("Home port", "Helsinki"),
        ("Registered in", "Finland"),
        ("First seen", "20 Aug 2029"),
        ("Wikipedia", "https://en.wikipedia.org/wiki/Example"),
        ("Photo", "https://commons.wikimedia.org/wiki/File:Example.jpg"),
        ("Heard through", "Fintraffic (Finland)"),
        ("Data credit", "Open Waters AIS (https://openwaters.io/ais/). Source: Fintraffic / "
                        "digitraffic.fi, license CC 4.0 BY"),
    ]
    # Where a photo of it may be found (for engine/photos.py): from the same record, no new request.
    assert feed.photo_hints(FERRY) == {
        "imo": 1111117,
        "commons_file": "https://commons.wikimedia.org/wiki/File:Example.jpg",
        "commons_category": "https://commons.wikimedia.org/wiki/Category:Example"}
    assert feed.photo_hints(TANKER) == feed.photo_hints("s:999999999") == feed.photo_hints("nonsense") == {}

    # The ship's own record and its trail were asked for, once each.
    assert sorted(service.paths("/v1/vessels/2")) == ["/v1/vessels/230990010",
                                                      "/v1/vessels/230990010/track"]
    assert [query for path, query, _ in service.asked if path.endswith("/track")] == [{"limit": "180"}]
    trail = feed.world.trail(FERRY)
    assert [point[:2] for point in trail[:4]] == [[59.5, 24.75], [59.7, 24.8], [59.9, 24.85],
                                                  [60.04, 24.9]]
    assert time.time() - trail[3][2] == pytest.approx(80, abs=2)      # 11:59:00 by the service's clock
    assert time.time() - trail[0][2] == pytest.approx(5420, abs=2)
    assert trail[-1][:2] == [60.05, 24.9] or trail[-1][:2] == [60.051, 24.899]

    # The panel asks again every few seconds; the service is not asked again.
    asked = len(service.asked)
    for _ in range(3):
        assert len(await feed.describe(FERRY)) == len(fields)
    assert len(service.asked) == asked


async def test_describe_makes_do_when_the_service_has_no_more(service, feed):
    service.fail["vessel"] = [(500, {})]
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3)

    fields = dict(await feed.describe(BOAT))            # the service answers 500, then 404
    assert fields["MMSI"] == "230990030" and fields["Flag"] == "Finland"
    assert fields["Speed"] == "4.2 kn" and fields["Course"] == "090°" and fields["Heading"] == "unknown"
    assert fields["AIS class"] == "B (small craft transponder)"
    assert fields["Heard through"] == "a volunteer receiver"
    assert fields["Data credit"] == "Open Waters AIS (https://openwaters.io/ais/)"
    assert "Type" not in fields and "IMO" not in fields and "Destination" not in fields

    fields = dict(await feed.describe(TANKER))
    assert fields["Type"] == "Tanker" and fields["Flag"] == "Liberia"
    assert fields["Status"] == "At anchor" and fields["Length and beam"] == "183 m × 32 m"
    assert "AISHub" in fields["Data credit"] and "Last report" not in fields   # the window's own row

    assert await feed.describe("s:999") == [] and await feed.describe("p:4ca123") == []
    assert await feed.describe("nonsense") == []


# --------------------------------------------------- refusals and manners

# Open Waters says it will answer 403 to an app whose User-Agent names no web
# address. The real refusal was never seen; this body is a guess at its shape.
NOT_WELCOME = '{"error": "User-Agent must name your app, its version and a URL or email"}'


async def test_a_refused_round_of_tiles_stops_at_once_and_waits_long(service, feed, monkeypatch):
    monkeypatch.setattr(openwaters, "BACKOFF_REFUSED_SECONDS", 0.6)
    service.fail["tile"] = [(403, {}, NOT_WELCOME)] * 200
    await feed.start()
    await until(lambda: feed.state == "error")
    assert feed.detail.startswith("Open Waters refused this app (error 403). Trying again in")
    # Many ticks and several ordinary back-offs fit in here; none may send anything.
    await asyncio.sleep(0.35)
    first_round = len(service.paths("/v1/vessels/tiles/"))
    assert 1 <= first_round <= openwaters.TILES_AT_ONCE       # not the whole round of 64
    # After the long pause it looks again, as carefully, and waits twice as long.
    await until(lambda: len(service.paths("/v1/vessels/tiles/")) > first_round)
    await asyncio.sleep(0.5)
    assert len(service.paths("/v1/vessels/tiles/")) <= 2 * openwaters.TILES_AT_ONCE
    assert feed.world.count(feed.id) == 0


async def test_a_refused_area_answer_is_not_taken_for_a_box_too_big(service, feed):
    service.fail["vessels"] = [(403, {}, NOT_WELCOME)]
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.state == "error")
    assert feed.detail.startswith("Open Waters refused this app (error 403)")
    await asyncio.sleep(0.2)
    assert len(service.asked) == 1 and feed._area_limit == openwaters.AREA_LIMIT


async def test_flipping_the_layer_does_not_multiply_the_requests(service, monkeypatch):
    """The budgets belong to the source, not to one run of it."""
    monkeypatch.setattr(openwaters, "TILES_PER_MINUTE", 70)
    monkeypatch.setattr(openwaters, "STREAM_CONNECTS_PER_MINUTE", 2)
    source = OpenWaters(World(), base_url=str(service.server.make_url("")))
    try:
        for _ in range(5):                       # the world view: 64 tiles a round
            await source.start()
            await asyncio.sleep(0.2)
            await source.stop()
            source.world.drop_source(source.id)
        assert 64 <= len(service.paths("/v1/vessels/tiles/")) <= 70      # not 5 times 64
        source.set_view(HELSINKI, 9)
        for _ in range(5):                       # a close view: one stream each time
            await source.start()
            await asyncio.sleep(0.2)
            await source.stop()
            source.world.drop_source(source.id)
        assert 1 <= len(service.paths("/v1/stream")) <= 2
    finally:
        await source.stop()


async def test_a_pause_the_service_asked_for_survives_switching_off_and_on(service, feed):
    service.fail["vessels"] = [(429, {"Retry-After": "1"})]
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.state == "error")
    await feed.stop()
    await feed.start()
    await asyncio.sleep(0.05)
    assert feed.state == "error" and feed.detail.startswith("Open Waters asked us to slow down")
    await asyncio.sleep(0.3)
    assert len(service.asked) == 1               # nothing more, stream included, inside the pause
    await until(lambda: feed.world.count(feed.id) == 3)
    times = [when for path, _, when in service.asked if path == "/v1/vessels"]
    assert times[1] - times[0] >= 1.0


async def test_details_respect_a_pause_the_service_asked_for(service, feed):
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.world.count(feed.id) == 3 and service.frames)
    service.fail["vessel"] = [(429, {"Retry-After": "2"})]
    assert dict(await feed.describe(FERRY))["MMSI"] == "230990010"     # the panel still has rows
    assert feed._wait_until > time.monotonic() + 1.0                   # and the feed now pauses
    asked = len(service.asked)
    for ship in (TANKER, BOAT, FERRY, TANKER, BOAT):
        await feed.describe(ship)
    await asyncio.sleep(0.1)
    assert len(service.asked) == asked


async def test_the_project_address_is_named_once_there_is_one(service, feed, monkeypatch):
    import engine
    monkeypatch.setattr(engine, "PROJECT_URL", "https://example.org/maats")
    feed.set_view(HELSINKI, 9)
    await feed.start()
    await until(lambda: feed.state == "live" and service.frames)
    assert service.agents == {"MAATS/0.1 (https://example.org/maats)"}


def _feature(mmsi: int, lat: float, lon: float, seconds_ago: float, kind: str, sog: float) -> dict:
    seen = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - seconds_ago))
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"mmsi": mmsi, "kind": "vessel", "msg_type": kind, "seen": seen,
                           "sog": sog, "cog": 90.0, "source": "aishub"}}


async def test_the_same_spot_with_a_later_time_is_the_report_already_held():
    """The time of an area answer is the ship's last message of any kind. A
    name-and-size message after the position must not make the position look fresh."""
    feed = OpenWaters(World())
    moving = feed._from_feature(_feature(230990050, 60.0, 25.0, 250, "PositionReport", 10.5))
    stamped = moving.ts
    assert time.time() - stamped == pytest.approx(250, abs=2)
    # Four minutes on: the very same place, "seen" six seconds ago with its details.
    again = _feature(230990050, 60.0, 25.0, 6, "ShipStaticData", 10.5)
    again["properties"]["name"] = "MADE UP MOVER"
    told = feed._from_feature(again)
    assert told is not None and told.name == "MADE UP MOVER" and told.ts == stamped
    assert feed._from_feature(_feature(230990050, 60.0, 25.0, 3, "PositionReport", 10.5)) is None
    # A new place is a new report.
    moved = feed._from_feature(_feature(230990050, 60.0, 25.01, 2, "PositionReport", 10.5))
    assert time.time() - moved.ts == pytest.approx(2, abs=2)
    # A ship lying still does report the same spot again and again: its time moves on.
    feed._from_feature(_feature(230990060, 60.1, 25.1, 400, "PositionReport", 0.0))
    still = feed._from_feature(_feature(230990060, 60.1, 25.1, 20, "PositionReport", 0.0))
    assert time.time() - still.ts == pytest.approx(20, abs=2)


def test_a_refused_request_never_puts_the_token_in_the_log():
    """aiohttp's repr() of a refused handshake carries the request headers; the
    log line must not (a made-up token stands in for the user's)."""
    import aiohttp
    from multidict import CIMultiDict, CIMultiDictProxy
    from yarl import URL
    from engine.sources.openwaters import _safe
    token = "madeUpToken0123456789abcdef"
    info = aiohttp.RequestInfo(URL("https://ais.openwaters.io/stream"), "GET",
                               CIMultiDictProxy(CIMultiDict({"Authorization": f"Bearer {token}"})))
    refused = aiohttp.WSServerHandshakeError(info, (), status=403, message="Forbidden")
    assert token in repr(refused)                  # the trap is real
    words = _safe(refused)
    assert token not in words and "403" in words
    assert token not in _safe(ValueError(f"oops Bearer {token}"))
