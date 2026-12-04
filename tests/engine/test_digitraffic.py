"""The Digitraffic ship feed, against a stand-in for the service on this machine.

Nothing here touches the network. The samples in fixtures/digitraffic are
hand-made in the exact shape of the real answers (invented ships); the
stand-in moves their times so that they were "taken" just now.
"""

import asyncio
import json
import time
from email.utils import formatdate
from pathlib import Path

import pytest
from aiohttp import web

from engine import PLAIN_USER_AGENT, PRODUCT
from engine.sources import digitraffic
from engine.sources.digitraffic import Digitraffic
from engine.world import World
from test_api import check_item

FIXTURES = Path(__file__).parent / "fixtures" / "digitraffic"
T0 = 1796151600     # the moment the samples pretend to be from, in seconds


def sample(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def publish(topic: str, payload: dict) -> bytes:
    """An MQTT "publish" packet, put together by hand (not with the code under test)."""
    body = len(topic).to_bytes(2, "big") + topic.encode() + json.dumps(payload).encode()
    assert len(body) < 16384
    length = bytes([len(body)]) if len(body) < 128 else bytes([len(body) % 128 | 0x80, len(body) // 128])
    return b"\x30" + length + body


class Link:
    """One websocket connection to the stand-in broker."""

    def __init__(self, ws, headers):
        self.ws, self.headers = ws, headers
        self.hello = self.ask = b""
        self.later: list[bytes] = []
        self.ready, self.closed = asyncio.Event(), asyncio.Event()


class FakeService:
    """Stands in for meri.digitraffic.fi: the two HTTP answers and a tiny broker."""

    def __init__(self):
        self.requests: list[tuple[str, dict]] = []
        self.snapshot_times: list[float] = []      # when each snapshot was asked for
        self.links: list[Link] = []
        self.http_status = 200
        self.stream_up = True
        self.accept = b"\x20\x02\x00\x00"   # "connection accepted"
        self.skew = 0.0                     # how far the service's clock is ahead of ours
        self.cache_age = 0                  # seconds its cache has held the answers
        self.port = 0

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/api/ais/v1/vessels", self._vessels)
        app.router.add_get("/api/ais/v1/locations", self._locations)
        app.router.add_get("/mqtt", self._mqtt)
        return app

    def shift(self) -> float:
        """Seconds to add to a sample's time so that T0 becomes the service's "now"."""
        return time.time() + self.skew - T0

    def moved(self, entry: dict) -> tuple[str, dict]:
        """A stream sample with its times moved to now."""
        payload = dict(entry["payload"])
        if isinstance(payload.get("time"), int):
            payload["time"] = round(payload["time"] + self.shift())
        if "timestamp" in payload:
            payload["timestamp"] = round(payload["timestamp"] + self.shift() * 1000)
        return entry["topic"], payload

    def _answer(self, request, data) -> web.Response:
        self.requests.append((request.path, dict(request.headers)))
        if request.path.endswith("/vessels"):
            self.snapshot_times.append(time.monotonic())
        if self.http_status != 200:
            return web.Response(status=self.http_status, headers={"Retry-After": "120"})
        made = time.time() + self.skew - self.cache_age
        headers = {"Date": formatdate(made, usegmt=True), "Cache-Control": "max-age=60"}
        if self.cache_age:
            headers["Age"] = str(self.cache_age)
        answer = web.json_response(data, headers=headers)
        answer.enable_compression()
        return answer

    async def _vessels(self, request):
        vessels = sample("vessels.json")
        for vessel in vessels:
            vessel["timestamp"] = round(vessel["timestamp"] + self.shift() * 1000)
        return self._answer(request, vessels)

    async def _locations(self, request):
        locations = sample("locations.json")
        for feature in locations["features"]:
            facts = feature["properties"]
            facts["timestampExternal"] = round(facts["timestampExternal"] + self.shift() * 1000)
        return self._answer(request, locations)

    async def _mqtt(self, request):
        if not self.stream_up:
            raise web.HTTPServiceUnavailable()
        ws = web.WebSocketResponse(protocols=("mqtt",))
        await ws.prepare(request)
        link = Link(ws, dict(request.headers))
        self.links.append(link)
        link.hello = (await ws.receive()).data
        await ws.send_bytes(self.accept)
        link.ask = (await ws.receive()).data
        await ws.send_bytes(b"\x90\x03" + link.ask[2:4] + b"\x00")   # "subscribed"
        link.ready.set()
        async for message in ws:
            link.later.append(message.data)
        link.closed.set()
        return ws

    async def link(self, number: int = 1) -> Link:
        """The n-th stream connection, once it is subscribed."""
        await until(lambda: len(self.links) >= number)
        await asyncio.wait_for(self.links[number - 1].ready.wait(), 5)
        return self.links[number - 1]

    async def send(self, *entries: dict, link: Link | None = None) -> None:
        link = link or await self.link()
        for entry in entries:
            await link.ws.send_bytes(publish(*self.moved(entry)))


async def until(condition, timeout=5.0):
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(0.01)


@pytest.fixture
async def service(aiohttp_server):
    fake = FakeService()
    server = await aiohttp_server(fake.app())
    fake.port = server.port
    return fake


@pytest.fixture
async def feed(service):
    """Makes sources pointed at the stand-in, and stops them after the test."""
    made = []

    def make(world=None, **settings):
        settings = {"first_wait": 0.05, "max_wait": 0.2, "tick_seconds": 0.05} | settings
        source = Digitraffic(world or World(),
                             rest_url=f"http://127.0.0.1:{service.port}/api/ais/v1",
                             stream_url=f"ws://127.0.0.1:{service.port}/mqtt", **settings)
        made.append(source)
        return source

    yield make
    for source in made:
        await source.stop()


async def started(feed, service, **settings) -> Digitraffic:
    """A source that has taken its snapshot and is listening to the stream."""
    source = feed(**settings)
    await source.start()
    await service.link()
    await until(lambda: source.state == "live")
    return source


def by_id(world: World) -> dict:
    return {item[0]: item for item in world.items.values()}


STREAM = sample("stream.json")
MOVE_ONE, MOVE_SEVEN, NAME_FOUR, DETAILS_ONE, STATUS = STREAM


# ------------------------------------------------------- reading AIS values


def test_the_feeds_own_packing_is_unpacked():
    # (The shared conversions are tested in test_ais.py.)
    assert digitraffic.eta_text(789760) == "1 Dec 20:00 UTC"
    assert digitraffic.eta_text(67649) == "1 Jan 01:01 UTC"
    assert digitraffic.eta_text(1596) is None          # nothing set
    assert digitraffic.eta_text(0) is None and digitraffic.eta_text(None) is None
    assert digitraffic.eta_text(12 << 16 | 24 << 11 | 24 << 6 | 60) == "24 Dec"   # day only
    for wrong in (992301234, 2300001, 111230000, None, "230999901", 230999901.5, True):
        assert not digitraffic._ship_number(wrong)
    assert digitraffic._ship_number(230999901)


# ------------------------------------------------- the stream's language


def test_hello_and_subscribe_packets_are_exact():
    assert digitraffic.connect_packet("MAATS-ab") == (
        b"\x10\x14" b"\x00\x04MQTT" b"\x04" b"\x02" b"\x00\x3c" b"\x00\x08MAATS-ab")
    assert digitraffic.subscribe_packet(1, "vessels-v2/#") == (
        b"\x82\x11" b"\x00\x01" b"\x00\x0cvessels-v2/#" b"\x00")


def test_packets_are_cut_out_of_whatever_pieces_arrive():
    small = publish("vessels-v2/status", {"updated": 1})
    large = publish(*DETAILS_ONE.values())          # over 127 bytes: a two-byte length
    assert len(large) > 130
    stream = small + large + b"\xd0\x00" + small
    # In one piece, and one byte at a time: the same packets either way.
    whole = digitraffic.take_packets(bytearray(stream))
    buffer, dripped = bytearray(), []
    for byte in stream:
        buffer.append(byte)
        dripped += digitraffic.take_packets(buffer)
    assert whole == dripped and not buffer
    assert [kind for kind, _, _ in whole] == [3, 3, 13, 3]
    topic, payload = digitraffic.read_publish(whole[1][1], whole[1][2])
    assert topic == DETAILS_ONE["topic"] and json.loads(payload) == DETAILS_ONE["payload"]


def test_a_message_sent_at_a_higher_quality_still_reads():
    body = b"\x00\x03a/b" + b"\x00\x07" + b"{}"
    assert digitraffic.read_publish(0x02, body) == ("a/b", b"{}")


def test_broken_packets_end_the_stream_instead_of_filling_memory():
    with pytest.raises(digitraffic.FeedError):
        digitraffic.take_packets(bytearray(b"\x30\xff\xff\xff\x7f"))      # 256 MB announced
    with pytest.raises(digitraffic.FeedError):
        digitraffic.take_packets(bytearray(b"\x30\xff\xff\xff\xff\x01"))  # length never ends
    with pytest.raises(digitraffic.FeedError):
        digitraffic.read_publish(0, b"\x00\x09ab")


# ------------------------------------------------------------- the source


async def test_nothing_is_contacted_before_the_layer_is_on(feed, service):
    feed()
    await asyncio.sleep(0.1)
    assert not service.requests and not service.links


async def test_snapshot_gives_complete_items(feed, service):
    source = await started(feed, service)
    ships = by_id(source.world)
    # The 20-hour-old ship, the one without a position and the buoy are left out.
    assert set(ships) == {"s:230999901", "s:230999902", "s:265999903", "s:276999904"}
    for item in ships.values():
        check_item(item)
    now = time.time()
    oid, kind, lat, lon, speed, course, ts, heading, cls, name, size, alt, *facts = ships["s:230999901"]
    assert (kind, lat, lon, speed, course, heading) == (0, 59.95, 24.9, 11.4, 82.3, 83)
    assert (cls, name, size, alt) == (1, "TESTI YKSI", 120, None)
    # The ship filter's facts: flag and type; this feed sends no AIS class and no registry.
    assert facts == ["Finland", 70, None, None]
    assert now - ts == pytest.approx(5, abs=2)
    # Moored, sending "not known" for course and heading.
    moored = ships["s:230999902"]
    assert moored[4:6] == [0.0, None] and moored[7] is None
    assert moored[8:11] == [3, "EXAMPLE FERRY", 90]
    assert now - moored[6] == pytest.approx(150, abs=2)
    assert ships["s:265999903"][8:11] == [2, "KOETANKKERI", 183]
    # No details yet, and a speed of "not known": drawn, nameless and still.
    assert ships["s:276999904"][4] == 0.0 and ships["s:276999904"][8:11] == [0, None, None]
    assert source.status()["count"] == 4 and source.status()["state"] == "live"


async def test_it_says_who_is_asking_and_nothing_personal(feed, service):
    await started(feed, service)
    assert [path for path, _ in service.requests] == ["/api/ais/v1/vessels", "/api/ais/v1/locations"]
    for headers in [h for _, h in service.requests] + [service.links[0].headers]:
        assert headers["User-Agent"] == PLAIN_USER_AGENT
        assert headers["Digitraffic-User"] == PRODUCT
    assert service.requests[0][1]["Accept-Encoding"] == "gzip"
    link = service.links[0]
    assert link.headers["Sec-WebSocket-Protocol"] == "mqtt"
    # Hello with a random client name, no user and no password; then the one subscription.
    assert link.hello[:12] == b"\x10\x1e\x00\x04MQTT\x04\x02\x00\x3c"
    assert link.hello[12:20] == b"\x00\x12MAATS-" and len(link.hello) == 32
    assert link.ask == digitraffic.subscribe_packet(1, "vessels-v2/#")


async def test_the_stream_moves_ships_and_its_times_are_seconds(feed, service):
    source = await started(feed, service)
    source.world.drain()
    await service.send(MOVE_ONE)
    await until(lambda: by_id(source.world)["s:230999901"][2] == 59.9505)
    item = by_id(source.world)["s:230999901"]
    check_item(item)
    assert item[3:6] == [24.91, 11.6, 84.0] and item[7] == 85
    assert item[8:11] == [1, "TESTI YKSI", 120]              # still complete
    assert time.time() - item[6] < 3                          # 10 s after the samples' moment: now
    assert [changed[0] for changed in source.world.drain()[0]] == ["s:230999901"]


async def test_a_ship_first_met_on_the_stream_uses_the_details_from_the_snapshot(feed, service):
    source = await started(feed, service)
    await service.send(MOVE_SEVEN)
    await until(lambda: "s:230999907" in source.world.items)
    item = source.world.items["s:230999907"]
    check_item(item)
    assert item[8:11] == [5, "MYOHAINEN HINAAJA", 28]


async def test_new_details_send_the_ship_again_only_if_the_map_changes(feed, service):
    source = await started(feed, service)
    before = list(source.world.items["s:276999904"])
    source.world.drain()
    await service.send(NAME_FOUR, DETAILS_ONE, STATUS)
    await until(lambda: source.world.items["s:276999904"][9] is not None)
    await until(lambda: source._details[230999901].destination == "TALLINN")
    after = source.world.items["s:276999904"]
    # Same position and time, now with a name, a class and a length.
    assert after[:8] == before[:8] and after[8:11] == [4, "NIMETON KALASTAJA", 22]
    # Ship one only changed her destination: nothing to redraw, nothing sent.
    assert [changed[0] for changed in source.world.drain()[0]] == ["s:276999904"]


async def test_packets_split_and_joined_on_the_wire(feed, service):
    source = await started(feed, service)
    link = await service.link()
    data = publish(*service.moved(MOVE_ONE)) + publish(*service.moved(MOVE_SEVEN))
    await link.ws.send_bytes(data[:40])
    await link.ws.send_bytes(data[40:])
    await until(lambda: "s:230999907" in source.world.items)
    assert source.world.items["s:230999901"][2] == 59.9505


async def test_rubbish_on_the_stream_is_skipped(feed, service):
    source = await started(feed, service)
    link = await service.link()
    await link.ws.send_bytes(b"\x30\x09\x00\x03a/bnope")                       # not JSON
    await link.ws.send_str("hello")                                             # not MQTT
    await service.send(
        {"topic": "vessels-v2/230999901/location", "payload": {"time": "soon"}},
        {"topic": "vessels-v2/230999901/location",
         "payload": MOVE_ONE["payload"] | {"lat": 91.0, "lon": 181.0}},
        {"topic": "vessels-v2/992301234/location", "payload": MOVE_ONE["payload"]},
        {"topic": "vessels-v2/230999901/somethingnew", "payload": {"a": 1}},
        {"topic": "vessels-v3/230999901/location", "payload": MOVE_ONE["payload"]},
        MOVE_SEVEN)
    await until(lambda: "s:230999907" in source.world.items)
    assert source.world.items["s:230999901"][2] == 59.95        # untouched
    assert "s:992301234" not in source.world.items and source.state == "live"


async def test_an_older_report_never_moves_a_ship_back(feed, service):
    source = await started(feed, service)
    await service.send(MOVE_ONE)
    await until(lambda: source.world.items["s:230999901"][2] == 59.9505)
    late = {"topic": MOVE_ONE["topic"],
            "payload": MOVE_ONE["payload"] | {"time": T0 - 60, "lat": 59.0}}
    too_old = {"topic": MOVE_SEVEN["topic"],
               "payload": MOVE_SEVEN["payload"] | {"time": T0 - 3600}}
    await service.send(late, too_old, NAME_FOUR)
    await until(lambda: source.world.items["s:276999904"][9] is not None)
    assert source.world.items["s:230999901"][2] == 59.9505
    assert "s:230999907" not in source.world.items              # an hour old: not shown at all


async def test_times_are_on_the_engines_clock_even_if_the_clocks_disagree(feed, service):
    service.skew = 400.0            # the service's clock is far ahead of this PC's
    service.cache_age = 40          # and its cache has held the answers for a while
    source = await started(feed, service)
    assert source._clock_ahead == pytest.approx(-400, abs=2)
    now = time.time()
    ships = by_id(source.world)
    assert now - ships["s:230999901"][6] == pytest.approx(5, abs=2.5)
    assert now - ships["s:230999902"][6] == pytest.approx(150, abs=2.5)
    await service.send(MOVE_SEVEN)
    await until(lambda: "s:230999907" in source.world.items)
    ts = source.world.items["s:230999907"][6]
    assert ts <= time.time() and time.time() - ts < 4


async def test_a_clock_behind_ours_never_gives_a_time_in_the_future(feed, service):
    service.skew = -30.0
    source = await started(feed, service)
    await service.send(MOVE_ONE)     # stamped 10 s after the service's "now"
    await until(lambda: source.world.items["s:230999901"][2] == 59.9505)
    assert all(item[6] <= time.time() for item in source.world.items.values())


async def test_ships_not_heard_for_long_are_removed(feed, service):
    source = await started(feed, service)
    source.world.drain()
    source._ships[230999902].ts -= digitraffic.STALE_SECONDS      # as if half an hour passed
    await until(lambda: "s:230999902" not in source.world.items)  # the housekeeping saw it
    assert source.world.drain()[1] == ["s:230999902"]
    assert 230999902 not in source._ships and len(source.world.items) == 3
    # Heard again: back on the map, complete.
    again = {"topic": "vessels-v2/230999902/location", "payload": MOVE_SEVEN["payload"]}
    await service.send(again)
    await until(lambda: "s:230999902" in source.world.items)
    assert source.world.items["s:230999902"][9] == "EXAMPLE FERRY"


async def test_alongside_another_source_only_its_own_ships_are_removed(feed, service):
    world = World()
    # The worldwide source already holds ship one with a newer report, and ship
    # three with an older one.
    newer = ["s:230999901", 0, 59.96, 24.95, 11.0, 80.0, time.time() - 1, 80, 1, "TESTI YKSI", 120, None]
    older = ["s:265999903", 0, 60.0, 19.4, 0.1, 200.0, time.time() - 600, 200, 2, "KOETANKKERI", 183, None]
    world.update("worldwide", [newer, older])
    source = feed(world)
    await source.start()
    await service.link()
    await until(lambda: source.state == "live")
    assert world.owner("s:230999901") == "worldwide" and world.items["s:230999901"][2] == 59.96
    assert world.owner("s:265999903") == "digitraffic" and world.items["s:265999903"][2] == 60.1
    assert source.status()["count"] == 3 and world.count("worldwide") == 1
    # Both go quiet here. Ours is removed; the one the other source reported last stays.
    for mmsi in (230999901, 265999903):
        source._ships[mmsi].ts -= digitraffic.STALE_SECONDS
    await until(lambda: "s:265999903" not in world.items)
    assert "s:230999901" in world.items and world.owner("s:230999901") == "worldwide"
    # A clearly newer report from here takes the ship over again.
    world.items["s:230999901"][6] -= 120
    await service.send(MOVE_ONE)
    await until(lambda: world.owner("s:230999901") == "digitraffic")


async def test_switching_off_stops_everything(feed, service):
    source = await started(feed, service)
    link = await service.link()
    await source.stop()
    await asyncio.wait_for(link.closed.wait(), 5)
    assert link.later[-1] == b"\xe0\x00"                 # it said goodbye
    assert source.state == "off" and not source._ships and not source._details
    asked = len(service.requests)
    await asyncio.sleep(0.3)
    assert len(service.requests) == asked and len(service.links) == 1


async def test_keep_alives_are_sent(feed, service):
    await started(feed, service)
    link = await service.link()
    await until(lambda: b"\xc0\x00" in link.later)


async def test_a_silent_stream_is_dropped_and_opened_again(feed, service, monkeypatch):
    monkeypatch.setattr(digitraffic, "SILENCE_SECONDS", 0.1)
    source = await started(feed, service)
    await service.link(2)
    assert source.state == "live"


async def test_a_closed_stream_is_opened_again_without_asking_for_the_snapshot_twice(feed, service):
    source = await started(feed, service)
    first = await service.link()
    await first.ws.close()
    second = await service.link(2)
    assert len(service.requests) == 2                    # still the one snapshot: it is a minute fresh
    await service.send(MOVE_SEVEN, link=second)
    await until(lambda: "s:230999907" in source.world.items)
    assert source.state == "live" and source.detail == ""


async def test_a_refused_connection_is_retried(feed, service):
    service.accept = b"\x20\x02\x00\x03"                 # "server unavailable"
    source = feed()
    await source.start()
    await service.link(2)
    assert source.state == "live" and "interrupted" in source.detail
    service.accept = b"\x20\x02\x00\x00"
    await until(lambda: source.detail == "")


async def test_without_the_stream_the_snapshot_is_refreshed_politely(feed, service):
    service.stream_up = False
    source = feed(snapshot_seconds=0.2)
    await source.start()
    await until(lambda: len(service.requests) >= 6)
    assert source.state == "live" and "interrupted" in source.detail
    assert len(source.world.items) == 4
    # Never sooner than the answers stay cached, however quickly the stream is retried.
    times = service.snapshot_times
    assert len(times) >= 3
    assert all(later - earlier >= 0.2 for earlier, later in zip(times, times[1:]))
    service.stream_up = True
    await service.link()
    await until(lambda: source.detail == "")


async def test_errors_back_off_longer_and_longer(feed, service):
    service.http_status = 503
    source = feed(first_wait=15.0, max_wait=300.0)
    pauses = []

    async def pause(seconds):
        pauses.append(seconds)
        await asyncio.sleep(0.01)

    source._pause = pause
    await source.start()
    await until(lambda: len(pauses) >= 7)
    assert "503" in source.status()["detail"] or source.state == "connecting"
    for n, limit in enumerate((15, 30, 60, 120, 240, 300, 300)):
        assert limit <= pauses[n] <= limit * 1.25
    assert not service.links and not source.world.items
    # One request per try: after a failure the second address is not asked.
    assert len(service.requests) == len(pauses) or len(service.requests) == len(pauses) + 1
    service.http_status = 200
    await service.link()
    await until(lambda: source.state == "live" and source.detail == "")


async def test_told_to_slow_down_it_waits_as_long_as_asked(feed, service):
    service.http_status = 429
    source = feed()
    pauses = []

    async def pause(seconds):
        pauses.append(seconds)
        await asyncio.sleep(0.01)

    source._pause = pause
    await source.start()
    await until(lambda: len(pauses) >= 2)
    assert all(120 <= seconds <= 150 for seconds in pauses[:2])      # Retry-After: 120
    assert source.state in ("error", "connecting")


async def test_an_answer_in_an_unknown_shape_is_an_error_not_a_crash(feed, service, monkeypatch):
    monkeypatch.setattr(FakeService, "_answer",
                        lambda self, request, data: web.json_response({"message": "moved"}))
    source = feed()
    await source.start()
    await until(lambda: source.state == "error")
    assert "unknown shape" in source.detail and not source.world.items


async def test_details_panel_lists_everything_the_feed_gives(feed, service):
    source = await started(feed, service)
    rows = await source.describe("s:230999901")
    assert rows[:-2] == [
        ("Name", "TESTI YKSI"), ("Type", "Cargo ship"), ("Flag", "Finland"),
        ("MMSI", "230999901"), ("IMO", "9000003"), ("Call sign", "OJTS1"),
        ("Length and beam", "120 m × 16 m"), ("Draught", "6.5 m"),
        ("Destination", "HELSINKI"), ("ETA", "1 Dec 20:00 UTC"),
        ("Status", "Under way using engine"), ("Speed", "11.4 kn"), ("Course", "082°"),
        ("Heading", "083°"), ("Rate of turn", "4°/min to starboard"),
        ("Position accuracy", "Within 10 m"), ("Position from", "GPS"),
    ]
    assert rows[-2] == ("Ship details reported", "3 min ago")
    assert rows[-1] == ("Data credit", "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY")
    # What the ship does not send is left out, not shown as zero.
    moored = dict(await source.describe("s:230999902"))
    assert "IMO" not in moored and "Draught" not in moored and "ETA" not in moored
    assert "Destination" not in moored and "Rate of turn" not in moored
    assert moored["Status"] == "Moored" and moored["Speed"] == "0.0 kn"
    assert moored["Course"] == "unknown" and moored["Heading"] == "unknown"
    assert moored["Position accuracy"] == "Worse than 10 m"
    tanker = dict(await source.describe("s:265999903"))
    assert tanker["Length"] == "183 m" and tanker["Draught"] == "25.5 m"
    assert "IMO" not in tanker and tanker["Flag"] == "Sweden"     # 912974400 is no IMO number
    assert tanker["Type"] == "Tanker, hazard category A"
    # Known by position only.
    bare = dict(await source.describe("s:276999904"))
    assert bare == {"Type": "Not reported", "Flag": "Estonia", "MMSI": "276999904",
                    "Speed": "unknown", "Course": "012°", "Heading": "unknown",
                    "Rate of turn": "Turning to starboard (no turn indicator)",
                    "Position accuracy": "Worse than 10 m",
                    "Data credit": digitraffic.CREDIT}
    assert await source.describe("s:999") == [] and await source.describe("p:4ca123") == []


async def test_object_route_serves_a_digitraffic_ship(feed, service, aiohttp_client, dist):
    """Through the engine's own route, as the window asks for it."""
    from conftest import TOKEN
    from engine.app import Engine
    maats = Engine(token=TOKEN, dist=dist)
    source = feed(maats.world)
    maats.sources = [source]
    client = await aiohttp_client(maats.build_app())
    await client.get(f"/?token={TOKEN}")
    await client.post("/api/layers", json={"ships": True})
    await service.link()
    await until(lambda: "s:230999901" in maats.world.items)
    record = await (await client.get("/api/object/s:230999901")).json()
    assert record["name"] == "TESTI YKSI" and record["source"] == "Digitraffic (Finland)"
    assert ["Destination", "HELSINKI"] in record["fields"]
    await client.post("/api/layers", json={"ships": False})
    assert source.state == "off" and not maats.world.items


async def test_flipping_the_layer_costs_the_service_nothing_extra(feed, service):
    """Off and on six times in a moment: still one snapshot and one connection,
    and the next connection not before FIRST_WAIT has passed since the last."""
    source = feed(first_wait=0.4)
    began = time.monotonic()
    for _ in range(6):
        await source.start()
        await until(lambda: len(source.world.items) == 4)     # filled every time, from memory
        await asyncio.sleep(0.02)
        await source.stop()
        source.world.drop_source(source.id)       # what the engine does on switching off
    assert len(service.requests) == 2 and len(service.links) == 1
    await source.start()
    await service.link(2)
    assert time.monotonic() - began >= 0.35     # (the clock here ticks in steps of 15 ms)
    assert len(service.requests) == 2 and len(service.links) == 2
    assert source.state == "live" and len(source.world.items) == 4


async def test_a_pause_the_service_asked_for_survives_switching_off_and_on(feed, service):
    service.http_status = 429
    source = feed()
    pauses = []

    async def pause(seconds):
        pauses.append(seconds)
        await asyncio.sleep(30)

    source._pause = pause
    await source.start()
    await until(lambda: len(pauses) == 1)
    asked = len(service.requests)
    await source.stop()
    await source.start()
    await until(lambda: len(pauses) == 2)
    assert 100 <= pauses[1] <= 150 and source.state == "error"     # the rest of the 120 s asked for
    assert len(service.requests) == asked                          # and nothing was sent
