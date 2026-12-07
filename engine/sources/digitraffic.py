"""Real ships from Fintraffic's Digitraffic: Finland and the Baltic around it.

Free, no key, open licence (CC BY 4.0; credit "Source: Fintraffic /
digitraffic.fi, license CC 4.0 BY"). About 900 ships.

How it works:

1. One snapshot over HTTP: every ship's details (/vessels), then every
   ship's latest position (/locations). The answers are cached for a minute
   on their side, so a snapshot is never asked for more often than that.
2. Then the live stream: MQTT over a websocket, every ship's new positions
   and details as they are broadcast. MQTT is spoken here by hand (see "the
   stream's language" below): listening needs six kinds of packet, which is
   less code than a new dependency would be to vet and pin.
3. If the stream breaks, wait, take a fresh snapshot, connect again. While the
   stream cannot be reached at all the snapshot alone keeps the picture
   alive, refreshed once a minute.

Units, as the real service answers (checked 1 December 2026):
  sog       knots, already scaled; 102.3 means "not known" (102.2 is junk too)
  cog       degrees, already scaled; 360.0 means "not known"
  heading   whole degrees; 511 means "not known"
  rot       the raw AIS number -128..127 (not degrees), see rate_of_turn_text
  draught   tenths of a metre; 0 means "not known"
  eta       the raw AIS number: month, day, hour, minute packed in 20 bits
  times     /locations timestampExternal and every metadata timestamp are
            milliseconds; the stream's location "time" is whole SECONDS, and
            is about the moment the message was sent to us

The feed is the same for every view, so the view and the followed ship are
not used: everything it has is always sent.

Layout of this file: settings, reading AIS values, the stream's language,
the source.
"""

import asyncio
import json
import logging
import math
import random
import secrets
import time
from dataclasses import dataclass
from email.utils import parsedate_to_datetime

import aiohttp

from .. import PLAIN_USER_AGENT, PRODUCT
from ..protocol import KIND_SHIP
from ..world import World
from . import ais
from .base import Source

log = logging.getLogger(__name__)

# ---------------------------------------------------------------- settings

REST_URL = "https://meri.digitraffic.fi/api/ais/v1"
STREAM_URL = "wss://meri.digitraffic.fi:443/mqtt"
STREAM_TOPIC = "vessels-v2/#"   # every ship's positions and details, and the feed's status
# The wording the licence (CC BY 4.0) asks for wherever the data is shown.
CREDIT = "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY"

# Who is asking. Digitraffic wants the application named, and no personal data.
HEADERS = {
    "User-Agent": PLAIN_USER_AGENT,
    "Digitraffic-User": PRODUCT,
    "Accept-Encoding": "gzip",   # compression is mandatory there (406 without it)
}

# Their limits without the header are 60 requests and 5 stream connections a
# minute. This source stays far below both: two requests a minute at the very
# most, and never two connection attempts within FIRST_WAIT of each other.
# Both hold across a switch off and on again: the time of the last connection
# and the last snapshot itself are remembered (in memory), so flipping the
# layer many times a minute costs the service nothing extra.
SNAPSHOT_SECONDS = 60.0    # their answers are cached this long: asking sooner is pointless
FIRST_WAIT = 15.0          # pause before the first retry; doubles on each failure
MAX_WAIT = 300.0
STEADY_SECONDS = 120.0     # a connection that held this long earns a quick first retry again
REQUEST_SECONDS = 30.0     # give up on one request or on connecting after this

# A ship not heard for this long is taken off the map. Ships at anchor report
# every three minutes and the window already fades a ship after nine, so this
# allows for a few lost reports and for sailing through a gap between receivers.
STALE_SECONDS = 30 * 60.0

TICK_SECONDS = 15.0        # how often the housekeeping runs (keep-alive, stale ships)
KEEPALIVE_SECONDS = 60     # promised to the broker: it hears from us at least this often
SILENCE_SECONDS = 90.0     # a stream this quiet is taken for dead (it normally never rests)
MAX_PACKET = 64 * 1024     # real packets are a few hundred bytes


_STREAM_DOWN = "Live updates interrupted, refreshing every minute"


class FeedError(Exception):
    """The service answered something this source cannot use."""


class Busy(FeedError):
    """HTTP 429: we were told to slow down."""

    def __init__(self, retry_after: float):
        super().__init__("Digitraffic asked us to slow down")
        self.retry_after = retry_after


# ------------------------------------------------------- reading AIS values
#
# The conversions every ship source needs are shared, in ais.py. Only what is
# particular to how Digitraffic packs a value lives here.


def _whole(value) -> int | None:
    """A whole number, or None for anything else (true and false included)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value) if math.isfinite(value) and value == int(value) else None


def _ship_number(mmsi) -> bool:
    """A ship's own MMSI, as the whole number this feed sends it as."""
    return isinstance(mmsi, int) and ais.valid_mmsi(mmsi)


def eta_text(eta) -> str | None:
    """The crew's own arrival time. Digitraffic passes on the raw AIS number:
    month (4 bits), day (5), hour (5) and minute (6) packed together."""
    eta = _whole(eta)
    if eta is None or eta < 0:
        return None
    return ais.eta_text(eta >> 16 & 15, eta >> 11 & 31, eta >> 6 & 31, eta & 63)


# What the ship fixes her own position with.
_POSITION_DEVICES = {1: "GPS", 2: "GLONASS", 3: "GPS and GLONASS", 4: "Loran-C", 5: "Chayka",
                     6: "Integrated navigation system", 7: "Surveyed position", 8: "Galileo",
                     15: "Satellite receiver built into the transponder"}


def _degrees(value: float | None) -> str:
    return "unknown" if value is None else f"{round(value) % 360:03d}°"


def _ago(seconds: float) -> str:
    seconds = max(0, int(seconds))
    if seconds < 90:
        return f"{seconds} s ago"
    if seconds < 90 * 60:
        return f"{seconds // 60} min ago"
    return f"{seconds // 3600} h ago"


# ------------------------------------------------- the stream's language
#
# MQTT 3.1.1, only what listening takes. Every packet is one byte saying what
# it is, the length of the rest (7 bits per byte, the top bit meaning "more
# follows"), then the rest. Packets ride in binary websocket messages, and a
# packet may be split over two messages or share one with others.

_CONNECT, _CONNACK, _PUBLISH, _SUBSCRIBE, _SUBACK, _PINGRESP = 1, 2, 3, 8, 9, 13
PING_PACKET = b"\xc0\x00"
GOODBYE_PACKET = b"\xe0\x00"


def _packet(first_byte: int, body: bytes) -> bytes:
    length, size = bytearray(), len(body)
    while True:
        size, low = divmod(size, 128)
        length.append(low | (0x80 if size else 0))
        if not size:
            return bytes([first_byte]) + bytes(length) + body


def _text(text: str) -> bytes:
    raw = text.encode("utf-8")
    return len(raw).to_bytes(2, "big") + raw


def connect_packet(client_id: str) -> bytes:
    """Hello: protocol "MQTT" level 4, a clean session (nothing is kept for us
    between connections), the keep-alive promise, our name. No user, no password."""
    return _packet(_CONNECT << 4, _text("MQTT") + bytes([4, 0x02])
                   + KEEPALIVE_SECONDS.to_bytes(2, "big") + _text(client_id))


def subscribe_packet(packet_id: int, topic: str) -> bytes:
    """Ask for a topic, delivered at most once (quality 0: nothing to acknowledge)."""
    return _packet(_SUBSCRIBE << 4 | 0x02, packet_id.to_bytes(2, "big") + _text(topic) + b"\x00")


def take_packets(buffer: bytearray) -> list[tuple[int, int, bytes]]:
    """Cut every complete packet off the front of the buffer: (kind, flags, body)."""
    packets = []
    while len(buffer) >= 2:
        length, at = 0, 1
        while True:
            if at == len(buffer):
                return packets            # the length itself has not all arrived
            byte = buffer[at]
            length |= (byte & 0x7F) << (7 * (at - 1))
            at += 1
            if not byte & 0x80:
                break
            if at > 4:
                raise FeedError("The live stream sent a packet with a broken length")
        if length > MAX_PACKET:
            raise FeedError("The live stream sent an oversized packet")
        if len(buffer) < at + length:
            break
        packets.append((buffer[0] >> 4, buffer[0] & 0x0F, bytes(buffer[at:at + length])))
        del buffer[:at + length]
    return packets


def read_publish(flags: int, body: bytes) -> tuple[str, bytes]:
    """A delivered message: (topic, payload)."""
    size = int.from_bytes(body[:2], "big")
    if len(body) < 2 + size:
        raise FeedError("The live stream sent a broken message")
    start = 2 + size
    if flags & 0x06:      # sent at a higher quality than asked for: skip its number
        start += 2
    return body[2:2 + size].decode("utf-8", "replace"), body[start:]


# ------------------------------------------------------------- the source


@dataclass(slots=True)
class Ship:
    """The latest position report of one ship."""
    lat: float
    lon: float
    speed: float | None
    course: float | None
    heading: float | None
    status: int | None        # AIS navigational status number
    turn: int | None          # AIS rate of turn, coded
    accurate: bool | None     # position good to 10 metres
    feed_time: float          # when, by the feed's clock
    ts: float                 # the same moment on the engine's clock


@dataclass(slots=True)
class Details:
    """What a ship says about herself (broadcast every six minutes)."""
    name: str | None = None
    call_sign: str | None = None
    imo: int | None = None
    type_no: int = 0
    destination: str | None = None
    eta: int | None = None
    draught: float | None = None      # metres
    length: int | None = None         # metres
    beam: int | None = None
    position_device: int | None = None
    feed_time: float = 0.0

    def shown(self) -> tuple:
        """The part that is drawn on the map or filtered by: a change here
        means sending the ship again. (The class code follows from the type.)"""
        return self.name, ais.type_number(self.type_no), self.length


class Digitraffic(Source):
    id = "digitraffic"
    label = "Digitraffic (Finland)"
    kind = "ships"
    credit = "Fintraffic / digitraffic.fi, CC 4.0 BY"
    link = "https://www.digitraffic.fi/en/marine-traffic/"
    credit_detail = CREDIT

    def __init__(self, world: World, *, rest_url: str = REST_URL, stream_url: str = STREAM_URL,
                 first_wait: float = FIRST_WAIT, max_wait: float = MAX_WAIT,
                 snapshot_seconds: float = SNAPSHOT_SECONDS, tick_seconds: float = TICK_SECONDS):
        super().__init__(world)
        self._rest_url, self._stream_url = rest_url.rstrip("/"), stream_url
        self._first_wait, self._max_wait = first_wait, max_wait
        self._snapshot_seconds, self._tick_seconds = snapshot_seconds, tick_seconds
        self._ships: dict[int, Ship] = {}
        self._details: dict[int, Details] = {}
        # Engine clock minus feed clock, measured at each snapshot from the
        # answer's Date header: `ts` is then "now minus how old the feed says
        # the position is" even when this PC's clock is off.
        self._clock_ahead = 0.0
        self._snapshot_at: float | None = None    # monotonic time of the last good snapshot
        self._ws: aiohttp.ClientWebSocketResponse | None = None
        self._heard = 0.0                         # monotonic time the stream last said anything
        self._stream_down = False                 # the snapshot works but the stream does not
        # These three outlive a switch off and on again (see the settings above).
        self._connected_at: float | None = None   # monotonic time of the last stream connection
        self._kept: tuple[list, dict, float | None, float] | None = None   # the last snapshot, as answered
        self._hold_until = 0.0                    # the service said "slow down": nothing before this

    # -- the loop

    async def run(self) -> None:
        ticker = None
        try:
            async with aiohttp.ClientSession(headers=HEADERS) as session:
                ticker = asyncio.create_task(self._tick())
                wait = self._first_wait
                rest = self._hold_until - time.monotonic()
                if rest > 0:
                    # Switched on again inside a pause the service asked for: wait it out.
                    self.state = "error"
                    self.detail = "Digitraffic asked us to slow down. Trying again shortly"
                    await self._pause(rest)
                    self.state, self.detail = "connecting", ""
                while True:
                    began = time.monotonic()
                    try:
                        await self._snapshot(session)
                        self.state = "live"
                        self.detail = _STREAM_DOWN if self._stream_down else ""
                        await self._listen(session)
                        problem = "The live stream closed"
                    except Busy as busy:
                        problem, wait = str(busy), max(wait, busy.retry_after)
                        self._hold_until = time.monotonic() + wait
                    except (aiohttp.ClientError, TimeoutError, OSError, ValueError,
                            FeedError) as error:
                        problem = str(error) or type(error).__name__
                    log.info("digitraffic: %s; trying again in about %.0f s", problem, wait)
                    if time.monotonic() - began > STEADY_SECONDS:
                        wait = self._first_wait
                    # Is what the map shows still fresh, from the snapshot or the stream?
                    fresh = time.monotonic() - 3 * self._snapshot_seconds
                    have_picture = (self._snapshot_at is not None
                                    and max(self._snapshot_at, self._heard) > fresh)
                    if have_picture:
                        # The picture stays, at worst a minute behind, while we try again.
                        self._stream_down = True
                        self.state, self.detail = "live", _STREAM_DOWN
                    else:
                        self.state, self.detail = "error", f"{problem}. Trying again shortly"
                    # A little randomness, so that many copies of the app do not all return at once.
                    await self._pause(wait * random.uniform(1.0, 1.25))
                    wait = min(wait * 2, self._snapshot_seconds if have_picture else self._max_wait)
                    wait = max(wait, self._first_wait)
                    if not have_picture:
                        self.state, self.detail = "connecting", ""
        finally:
            if ticker is not None:
                ticker.cancel()
                await asyncio.gather(ticker, return_exceptions=True)
            self._ships.clear()
            self._details.clear()
            self._snapshot_at, self._ws, self._stream_down = None, None, False

    async def _pause(self, seconds: float) -> None:
        await asyncio.sleep(seconds)

    async def _tick(self) -> None:
        """Housekeeping for as long as the feed runs."""
        while True:
            await asyncio.sleep(self._tick_seconds)
            self._drop_stale()
            ws = self._ws
            if ws is None or ws.closed:
                continue
            try:
                if time.monotonic() - self._heard > SILENCE_SECONDS:
                    await ws.close()          # ends _listen, which then starts over
                else:
                    await ws.send_bytes(PING_PACKET)
            except (aiohttp.ClientError, ConnectionError, RuntimeError):
                pass                          # it is closing already

    def _drop_stale(self) -> None:
        """Take ships not heard for a long time off the map. The world only
        removes those this source reported last: a ship another source still
        hears stays (see World.remove)."""
        now = time.time()
        stale = [mmsi for mmsi, ship in self._ships.items() if now - ship.ts > STALE_SECONDS]
        for mmsi in stale:
            del self._ships[mmsi]
        if stale:
            self.world.remove(self.id, [f"s:{mmsi}" for mmsi in stale])
        # Details are kept for ships that may come back, but not for ever.
        if len(self._details) > 20_000:
            self._details = {m: d for m, d in self._details.items() if m in self._ships}

    # -- the snapshot

    async def _get(self, session: aiohttp.ClientSession, path: str):
        """One polite GET: (the decoded JSON, how far our clock is ahead of theirs or None)."""
        timeout = aiohttp.ClientTimeout(total=REQUEST_SECONDS)
        async with session.get(self._rest_url + path, timeout=timeout) as answer:
            arrived = time.time()
            if answer.status == 429:
                raise Busy(_retry_after(answer.headers.get("Retry-After")))
            if answer.status != 200:
                raise FeedError(f"Digitraffic answered HTTP {answer.status}")
            ahead = None
            try:
                # Date is when the answer was made; Age is how long a cache has held
                # it since (their cache keeps answers for up to a minute). Each is cut
                # to whole seconds: on average the truth is half a second later.
                made = parsedate_to_datetime(answer.headers["Date"]).timestamp() + 0.5
                if "Age" in answer.headers:
                    made += float(answer.headers["Age"]) + 0.5
                ahead = arrived - made
            except (KeyError, TypeError, ValueError):
                pass
            return await answer.json(content_type=None), ahead

    async def _snapshot(self, session: aiohttp.ClientSession) -> None:
        if (self._snapshot_at is not None
                and time.monotonic() - self._snapshot_at < self._snapshot_seconds):
            return
        kept = self._kept
        if kept is not None and time.monotonic() - kept[3] < self._snapshot_seconds:
            # The layer was switched off and on again within the minute: the
            # service would only hand out the same cached answers. Use ours.
            vessels, locations, ahead, fetched_at = kept
        else:
            self._kept = None
            # Details first, so that the positions go out complete.
            vessels, _ = await self._get(session, "/vessels")
            if not isinstance(vessels, list):
                raise FeedError("Digitraffic answered in an unknown shape")
            locations, ahead = await self._get(session, "/locations")
            if not isinstance(locations, dict):
                raise FeedError("Digitraffic answered in an unknown shape")
            fetched_at = time.monotonic()
            self._kept = (vessels, locations, ahead, fetched_at)
        if ahead is not None:
            self._clock_ahead = ahead
        for record in vessels:
            if isinstance(record, dict):
                self._take_details(record.get("mmsi"), record)
        items = []
        features = locations.get("features")
        for feature in features if isinstance(features, list) else ():
            try:
                lon, lat = feature["geometry"]["coordinates"][:2]
                facts = feature["properties"]
                feed_time = facts["timestampExternal"] / 1000     # milliseconds here
            except (KeyError, TypeError, ValueError, IndexError):
                continue
            item = self._take_location(feature.get("mmsi"), lat, lon, facts, feed_time)
            if item is not None:
                items.append(item)
        self.world.update(self.id, items)
        self._snapshot_at = fetched_at

    # -- the stream

    async def _listen(self, session: aiohttp.ClientSession) -> None:
        """Connect, subscribe and take messages until the stream ends."""
        # Never two connections within FIRST_WAIT of each other, also not when
        # the layer was switched off and on in between.
        if self._connected_at is not None:
            rest = self._connected_at + self._first_wait - time.monotonic()
            if rest > 0:
                await self._pause(rest)
        self._connected_at = time.monotonic()
        async with asyncio.timeout(REQUEST_SECONDS):
            # ws_close: switching the layer off never waits long for their goodbye.
            ws = await session.ws_connect(self._stream_url, protocols=("mqtt",),
                                          max_msg_size=4 * MAX_PACKET,
                                          timeout=aiohttp.ClientWSTimeout(ws_close=2.0))
        try:
            self._heard = time.monotonic()
            # Packets may follow the hello without waiting for its answer.
            await ws.send_bytes(connect_packet("MAATS-" + secrets.token_hex(6)))
            await ws.send_bytes(subscribe_packet(1, STREAM_TOPIC))
            self._ws = ws
            buffer = bytearray()
            async for message in ws:
                if message.type is not aiohttp.WSMsgType.BINARY:
                    continue
                self._heard = time.monotonic()
                buffer += message.data
                for kind, flags, body in take_packets(buffer):
                    self._take_packet(kind, flags, body)
        finally:
            self._ws = None
            if not ws.closed:
                try:
                    await ws.send_bytes(GOODBYE_PACKET)
                except (aiohttp.ClientError, ConnectionError, RuntimeError):
                    pass
                await ws.close()

    def _take_packet(self, kind: int, flags: int, body: bytes) -> None:
        if kind == _PUBLISH:
            topic, payload = read_publish(flags, body)
            try:
                facts = json.loads(payload)
            except ValueError:
                return
            if isinstance(facts, dict):
                self._take_message(topic, facts)
        elif kind == _CONNACK:
            if len(body) < 2 or body[1] != 0:
                raise FeedError("The live stream refused the connection")
        elif kind == _SUBACK:
            if len(body) < 3 or body[2] & 0x80:
                raise FeedError("The live stream refused the subscription")
            self._stream_down, self.detail = False, ""
        # Anything else (the answer to a keep-alive) only shows the stream is alive.

    def _take_message(self, topic: str, facts: dict) -> None:
        """One message of the stream: vessels-v2/<MMSI>/location or /metadata."""
        parts = topic.split("/")
        if len(parts) != 3 or parts[0] != "vessels-v2" or not parts[1].isdecimal():
            return                        # vessels-v2/status and anything new
        mmsi = int(parts[1])
        if parts[2] == "location":
            # Seconds here, unlike everywhere else in this feed.
            feed_time = facts.get("time")
            if isinstance(feed_time, bool) or not isinstance(feed_time, (int, float)):
                return
            item = self._take_location(mmsi, facts.get("lat"), facts.get("lon"), facts, feed_time)
            if item is not None:
                self.world.update(self.id, [item])
        elif parts[2] == "metadata":
            # A new name, type or length changes how a ship we hold is drawn.
            if self._take_details(mmsi, facts) and mmsi in self._ships:
                self.world.update(self.id, [self._item(mmsi)])

    # -- merging

    def _take_location(self, mmsi, lat, lon, facts: dict, feed_time: float) -> list | None:
        """Keep one position report. The ITEM to send, or None if it is unusable,
        stale, or older than the one already held."""
        if not _ship_number(mmsi) or not ais.valid_position(lat, lon):
            return None
        ts = min(feed_time + self._clock_ahead, time.time())
        if time.time() - ts > STALE_SECONDS:
            return None
        held = self._ships.get(mmsi)
        if held is not None and held.feed_time >= feed_time:
            return None
        accurate = facts.get("posAcc")
        self._ships[mmsi] = Ship(
            lat=float(lat), lon=float(lon),
            speed=ais.speed_kn(facts.get("sog")), course=ais.course_deg(facts.get("cog")),
            heading=ais.heading_deg(facts.get("heading")), status=_whole(facts.get("navStat")),
            turn=_whole(facts.get("rot")),
            accurate=accurate if isinstance(accurate, bool) else None,
            feed_time=feed_time, ts=ts)
        return self._item(mmsi)

    def _take_details(self, mmsi, facts: dict) -> bool:
        """Keep what a ship says about herself. True if what the map draws changed.

        The HTTP answer and the stream name four fields differently:
        referencePointA..D and shipType there, refA..D and type here.
        """
        if not _ship_number(mmsi):
            return False
        feed_time = (_whole(facts.get("timestamp")) or 0) / 1000      # always milliseconds
        old = self._details.get(mmsi)
        if old is not None and old.feed_time > feed_time:
            return False

        def reference(letter: str):
            return facts.get("ref" + letter, facts.get("referencePoint" + letter))

        # The four distances from the antenna to bow, stern, port and starboard.
        length, beam = ais.length_beam(*(reference(letter) for letter in "ABCD"))
        imo, draught = _whole(facts.get("imo")), _whole(facts.get("draught"))
        new = Details(
            name=ais.clean_text(facts.get("name")),
            call_sign=ais.clean_text(facts.get("callSign")),
            imo=imo if ais.valid_imo(imo) else None,     # junk such as 912974400 occurs
            type_no=_whole(facts.get("type", facts.get("shipType"))) or 0,
            destination=ais.clean_text(facts.get("destination")),
            eta=_whole(facts.get("eta")),
            draught=ais.draught_m(draught / 10) if draught else None,   # tenths of a metre
            length=None if length is None else int(length),
            beam=None if beam is None else int(beam),
            position_device=_whole(facts.get("posType")),
            feed_time=feed_time)
        self._details[mmsi] = new
        return old is None or old.shown() != new.shown()

    def _item(self, mmsi: int) -> list:
        """The 16-field ship ITEM. This feed sends neither an AIS class nor a
        registry: both are null (docs/ARCHITECTURE.md, "Ship filters")."""
        ship, details = self._ships[mmsi], self._details.get(mmsi)
        name, type_no, length = details.shown() if details else (None, 0, None)
        return [
            f"s:{mmsi}", KIND_SHIP, round(ship.lat, 5), round(ship.lon, 5),
            ship.speed or 0.0, ship.course, round(ship.ts, 2), ship.heading,
            ais.ship_class(type_no), name, length, None,
            ais.flag_of(mmsi), type_no, None, None,
        ]

    # -- the details panel

    def destination_of(self, object_id: str) -> str | None:
        """The Destination the ship sent, as held; nothing fetched."""
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdecimal() else None
        details = self._details.get(mmsi) if mmsi in self._ships else None
        return details.destination if details is not None and details.destination else None

    def facts(self, object_id: str) -> dict:
        """For the search: what the ship has said about herself, nothing fetched."""
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdecimal() else None
        if mmsi not in self._ships:
            return {}
        details = self._details.get(mmsi) or Details()
        facts = {"imo": None if details.imo is None else str(details.imo),
                 "callsign": details.call_sign, "flag": ais.flag_of(mmsi),
                 "type": ais.ship_type_text(details.type_no)}
        return {key: value for key, value in facts.items() if value}

    async def describe(self, object_id: str) -> list[tuple[str, str]]:
        mmsi = int(object_id[2:]) if object_id[:2] == "s:" and object_id[2:].isdecimal() else None
        ship = self._ships.get(mmsi)
        if ship is None:
            return []
        details = self._details.get(mmsi) or Details()
        rows: list[tuple[str, str | None]] = [
            ("Name", details.name),
            ("Type", ais.ship_type_text(details.type_no) or "Not reported"),
            ("Flag", ais.flag_of(mmsi)),
            ("MMSI", str(mmsi)),
            ("IMO", None if details.imo is None else str(details.imo)),
            ("Call sign", details.call_sign),
        ]
        if details.length and details.beam:
            rows.append(("Length and beam", f"{details.length} m × {details.beam} m"))
        elif details.length:
            rows.append(("Length", f"{details.length} m"))
        rows += [
            ("Draught", None if details.draught is None else f"{details.draught:.1f} m"),
            ("Destination", details.destination),
            ("ETA", eta_text(details.eta)),
            ("Status", ais.nav_status_text(ship.status)),
            ("Speed", "unknown" if ship.speed is None else f"{ship.speed:.1f} kn"),
            ("Course", _degrees(ship.course)),
            ("Heading", _degrees(ship.heading)),
            ("Rate of turn", ais.rate_of_turn_text(ship.turn, ship.speed)),
            ("Position accuracy", None if ship.accurate is None else
             "Within 10 m" if ship.accurate else "Worse than 10 m"),
            ("Position from", _POSITION_DEVICES.get(details.position_device)),
        ]
        # (How old the position is, the window works out itself from the report.)
        if details.feed_time:
            age = time.time() - (details.feed_time + self._clock_ahead)
            rows.append(("Ship details reported", _ago(age)))
        rows.append(("Data credit", CREDIT))
        return [(label, value) for label, value in rows if value]


def _retry_after(header: str | None) -> float:
    """How long a 429 asks us to stay away, kept between one and ten minutes."""
    try:
        seconds = float(header)
    except (TypeError, ValueError):
        seconds = 60.0
    return min(max(seconds, 60.0), 600.0)
