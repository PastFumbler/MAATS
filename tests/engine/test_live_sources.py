"""The real feeds as the engine sees them: registered behind "--source live",
silent until a layer is switched on, and two ship feeds sharing one layer.
No network: the feeds here are stand-ins, or real ones that are never started."""

import sys
import time

import aiohttp

import engine.shell
import run
from conftest import TOKEN
from engine.app import Engine
from engine.sources import SOURCE_CHOICES, make_sources
from engine.sources.base import Source
from engine.world import World


def test_live_is_a_choice_and_lists_every_real_feed():
    assert SOURCE_CHOICES == ("live", "fake", "none")
    sources = make_sources("live", World(), seed=0)
    assert [(s.id, s.kind) for s in sources] == [
        ("openwaters", "ships"), ("digitraffic", "ships"), ("adsbfi", "planes")]
    for source in sources:
        status = source.status()
        assert status["state"] == "off" and status["count"] == 0
        # Every real feed's terms ask for a credit: a few words, an address, the full wording.
        assert status["credit"] and status["link"].startswith("https://") and status["credit_detail"]
    credits = " ".join(s.status()["credit"] + " " + s.status()["credit_detail"] for s in sources)
    for wanted in ("adsb.fi", "adsbdb.com", "Open Waters AIS",
                   "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY"):
        assert wanted in credits
    # The made-up fleet needs no credit.
    assert all(s.status()["credit"] == "" for s in make_sources("fake", World(), seed=0))


def test_a_plain_start_uses_the_real_feeds_and_contacts_nobody(monkeypatch):
    """`python run.py` with no flags: the real feeds are there, all off, and
    not one connection is opened before a layer is switched on."""
    opened = []
    monkeypatch.setattr(aiohttp.ClientSession, "__init__",
                        lambda self, *a, **k: opened.append("session"))
    seen = {}

    def stand_in_window(url, debug_port, on_minimised=None, on_window=None):
        seen["url"] = url

    engines = []
    real_engine = run.Engine
    monkeypatch.setattr(run, "Engine", lambda **k: engines.append(real_engine(**k)) or engines[-1])
    monkeypatch.setattr(engine.shell, "open_window", stand_in_window)
    monkeypatch.setattr(sys, "argv", ["run.py"])
    assert run.main() == 0
    assert [s.id for s in engines[0].sources] == ["openwaters", "digitraffic", "adsbfi"]
    assert all(s.state == "off" for s in engines[0].sources)
    assert opened == [] and "token=" in seen["url"]


class Told(Source):
    """A stand-in feed that reports what it is told to and describes it with fixed rows."""
    kind = "ships"

    def __init__(self, world, source_id, label, rows):
        super().__init__(world)
        self.id, self.label, self.rows = source_id, label, rows
        self.asked = []

    async def run(self):
        self.state = "live"
        await self._forever()

    async def _forever(self):
        import asyncio
        await asyncio.Event().wait()

    async def describe(self, object_id):
        self.asked.append(object_id)
        return self.rows.get(object_id, [])


def ship(oid, ts, name=None, cls=0, size=None):
    return [oid, 0, 60.0, 25.0, 10.0, 90.0, ts, 90.0, cls, name, size, None]


async def two_feeds(aiohttp_client, dist):
    maats = Engine(token=TOKEN, source="none", dist=dist)
    wide = Told(maats.world, "wide", "World feed", {
        "s:230000001": [("Type", "Cargo ship"), ("MMSI", "230000001"), ("Speed", "9.0 kn"),
                        ("Operator", "Sample Line"), ("Heard through", "a volunteer receiver"),
                        ("Data credit", "World feed credit. Local feed credit")],
        "s:230000002": [("Type", "Tanker"), ("Data credit", "World feed credit")],
    })
    local = Told(maats.world, "local", "Local feed", {
        "s:230000001": [("Name", "SAMPLE ONE"), ("Type", "Cargo ship, hazard category A"),
                        ("MMSI", "230000001"), ("Speed", "10.0 kn"), ("Position from", "GPS"),
                        ("Data credit", "Local feed credit")],
    })
    maats.sources = [wide, local]
    client = await aiohttp_client(maats.build_app())
    await client.get(f"/?token={TOKEN}")
    return client, maats, wide, local


async def test_two_feeds_on_one_layer_start_stop_and_are_listed_together(aiohttp_client, dist):
    client, maats, wide, local = await two_feeds(aiohttp_client, dist)
    state = await (await client.get("/api/state")).json()
    assert [(s["id"], s["state"]) for s in state["sources"]] == [("wide", "off"), ("local", "off")]

    await client.post("/api/layers", json={"ships": True})
    now = time.time()
    wide.world.update("wide", [ship("s:230000001", now - 100), ship("s:230000002", now - 50, "TWO")])
    local.world.update("local", [ship("s:230000001", now - 5, "SAMPLE ONE", 1, 120)])
    state = await (await client.get("/api/state")).json()
    assert [(s["id"], s["state"], s["count"]) for s in state["sources"]] == [
        ("wide", "live", 1), ("local", "live", 1)]

    await client.post("/api/layers", json={"ships": False})
    state = await (await client.get("/api/state")).json()
    assert [(s["state"], s["count"]) for s in state["sources"]] == [("off", 0), ("off", 0)]
    assert not maats.world.items


async def test_details_come_from_the_feed_on_the_map_and_the_other_adds_what_it_lacks(
        aiohttp_client, dist):
    client, maats, wide, local = await two_feeds(aiohttp_client, dist)
    await client.post("/api/layers", json={"ships": True})
    now = time.time()
    wide.world.update("wide", [ship("s:230000001", now - 100), ship("s:230000002", now - 50, "TWO")])
    local.world.update("local", [ship("s:230000001", now - 5, "SAMPLE ONE", 1, 120)])

    detail = await (await client.get("/api/object/s:230000001")).json()
    assert detail["source"] == "Local feed, World feed" and detail["cls"] == 1
    assert detail["fields"] == [
        # The feed whose report is on the map, in its own order and words...
        ["Name", "SAMPLE ONE"], ["Type", "Cargo ship, hazard category A"], ["MMSI", "230000001"],
        ["Speed", "10.0 kn"], ["Position from", "GPS"],
        # ...then what only the other feed knows, but nothing about its own report...
        ["Operator", "Sample Line"],
        # ...and both are credited, once.
        ["Data credit", "Local feed credit. World feed credit"],
    ]

    # A ship only one feed knows: the other is asked, has nothing, and is not named.
    detail = await (await client.get("/api/object/s:230000002")).json()
    assert detail["source"] == "World feed"
    assert detail["fields"] == [["Type", "Tanker"], ["Data credit", "World feed credit"]]
    assert local.asked[-1] == "s:230000002"

    # A feed that breaks while describing does not empty the panel.
    async def broken(object_id):
        raise RuntimeError("no answer")
    wide.describe = broken
    detail = await (await client.get("/api/object/s:230000001")).json()
    assert detail["source"] == "Local feed" and detail["fields"][0] == ["Name", "SAMPLE ONE"]
    await client.post("/api/layers", json={"ships": False})


async def test_the_window_can_say_where_the_middle_of_its_screen_is(start):
    """A view as wide as the world has no middle of its own; the planes feed
    needs to know where the user is looking."""
    client = await start(source="live")
    engine = client.engine
    world_wide = '{"t":"view","bbox":[-180,-70,180,80],"zoom":1.2,'
    engine._from_window(world_wide + '"center":[2.5,47.0]}')
    assert all(source.centre == (47.0, 2.5) for source in engine.sources)
    assert all(source.view == ((-180, -70, 180, 80), 1.2) for source in engine.sources)
    # An older page, or a malformed middle: the view still counts, without one.
    for tail in ('"center":"here"}', '"center":[2.5]}', '"center":[2.5,470]}', '"zoom":3}'):
        engine._from_window(world_wide + tail)
        assert all(source.centre is None and source.view is not None for source in engine.sources)
    assert all(source.state == "off" for source in engine.sources)       # and nothing was started
