"""What must hold when things overlap or go wrong: quick switching, a window
that hangs, a page joining mid-change, and shutting down with a page open."""

import asyncio
import socket
import time

import aiohttp
from aiohttp import web

import engine.app
from conftest import TOKEN, layers, next_message, open_ws
from engine.app import Engine, serve
from engine.sources.base import Source

FLEET = 50


class SlowFeed(Source):
    """A feed that, like a real network feed, takes a while to hang up."""

    id, label, kind = "slow-ships", "Slow ships", "ships"

    async def run(self) -> None:
        now = time.time()
        self.world.update(self.id, [
            [f"s:{n}", 0, 1.0, 2.0, 10.0, 90.0, now, 90.0, 1, "NAME", 100, None]
            for n in range(FLEET)])
        self.state = "live"
        try:
            await asyncio.Event().wait()
        finally:
            await asyncio.sleep(0.3)

    async def describe(self, object_id):
        return []


async def start_with_slow_feed(aiohttp_client, dist):
    maats = Engine(token=TOKEN, dist=dist)
    maats.sources = [SlowFeed(maats.world)]
    client = await aiohttp_client(maats.build_app())
    await client.get(f"/?token={TOKEN}")
    return maats, client


async def test_off_then_on_while_the_feed_is_still_stopping_leaves_the_layer_full(aiohttp_client, dist):
    maats, client = await start_with_slow_feed(aiohttp_client, dist)
    await client.post("/api/layers", json={"ships": True})
    await asyncio.sleep(0.05)
    assert maats.world.count("slow-ships") == FLEET

    # The two requests overlap: "on" arrives while "off" is waiting for the feed.
    off = asyncio.create_task(client.post("/api/layers", json={"ships": False}))
    await asyncio.sleep(0.05)
    on = await client.post("/api/layers", json={"ships": True})
    assert await (await off).json() == layers()
    assert await on.json() == layers(ships=True)

    await asyncio.sleep(0.1)
    feed = maats.sources[0]
    assert maats.layers["ships"] is True and feed.state == "live"
    assert maats.world.count("slow-ships") == FLEET


class HungWindow:
    """Stands in for a window whose page has stopped reading."""

    def __init__(self):
        self.sends = 0

    async def send_str(self, text):
        self.sends += 1
        await asyncio.Event().wait()


async def test_a_window_that_stops_reading_is_dropped_and_the_others_keep_hearing(start, monkeypatch):
    monkeypatch.setattr(engine.app, "SEND_TIMEOUT_SECONDS", 0.3)
    client = await start(source="fake")
    maats = client.engine
    healthy = await open_ws(client)
    hung = HungWindow()
    maats._clients[hung] = None

    await client.post("/api/layers", json={"planes": True})
    assert len((await next_message(healthy, "upd"))["items"]) == 1500
    assert hung not in maats._clients and hung.sends >= 1
    # And the updates keep coming.
    for _ in range(3):
        await next_message(healthy, "upd", timeout=2.0)


async def test_a_page_joining_during_a_broadcast_misses_nothing(start, monkeypatch):
    client = await start(source="none")
    maats = client.engine
    world = maats.world
    now = time.time()
    world.update("feed", [[f"s:{n}", 0, 1.0, 2.0, 0.0, None, now, None, 1, None, None, None]
                          for n in range(3)])
    world.drain()

    # While the whole picture is on its way to the new page, an object leaves
    # and the broadcaster sends that out.
    send_str = web.WebSocketResponse.send_str
    interrupted = False

    async def send_and_interrupt(self, text, *args, **kwargs):
        nonlocal interrupted
        if interrupted or '"t":"upd"' not in text:
            return await send_str(self, text, *args, **kwargs)
        interrupted = True
        sending = asyncio.ensure_future(send_str(self, text, *args, **kwargs))
        await asyncio.sleep(0)
        world.remove("feed", ["s:1"])
        await maats._send_changes()
        await sending

    monkeypatch.setattr(web.WebSocketResponse, "send_str", send_and_interrupt)
    ws = await open_ws(client)
    picture = await next_message(ws, "upd")
    assert {item[0] for item in picture["items"]} == {"s:0", "s:1", "s:2"}
    assert (await next_message(ws, "gone"))["ids"] == ["s:1"]


async def test_shutting_down_with_a_page_connected_is_quick_and_stops_the_feeds():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    maats = Engine(token=TOKEN, source="fake", seed=1)
    ready, stop = asyncio.Event(), asyncio.Event()
    serving = asyncio.create_task(serve(maats, sock, on_ready=ready.set, stop=stop))
    await ready.wait()

    origin = f"http://127.0.0.1:{port}"
    async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as session:
        await session.get(f"{origin}/?token={TOKEN}")
        await session.post(f"{origin}/api/layers", json={"ships": True})
        ws = await session.ws_connect(f"{origin}/ws", headers={"Origin": origin})
        await next_message(ws, "upd")

        async def read_until_closed():
            while not ws.closed:
                await ws.receive()
        reading = asyncio.create_task(read_until_closed())

        started = time.monotonic()
        stop.set()
        await asyncio.wait_for(serving, timeout=10)
        assert time.monotonic() - started < 1.5
        assert [source.state for source in maats.sources] == ["off", "off"]
        # The page is told the engine is going, rather than left to time out.
        await asyncio.wait_for(reading, timeout=2)
        assert ws.close_code == aiohttp.WSCloseCode.GOING_AWAY
