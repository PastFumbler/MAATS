"""Shared fixtures. Every test runs against a temporary data folder, never the real one."""

import asyncio
import json

import pytest

import engine.news.tldr.ollama
import engine.serverlink
import engine.updates
from engine.app import Engine
from engine.mapjob import MapJobs

TOKEN = "test-token"


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    """The data folder (MAATS_HOME) for this test."""
    folder = tmp_path / "home"
    (folder / "packs").mkdir(parents=True)
    monkeypatch.setenv("MAATS_HOME", str(folder))
    return folder


@pytest.fixture(autouse=True)
def no_github(monkeypatch):
    """No test ever asks GitHub, even by mistake: the update check's address
    is a closed port on this PC (the tests of updates.py use their own stand-in)."""
    monkeypatch.setattr(engine.updates, "API_URL", "http://127.0.0.1:9/repos/PastFumbler/MAATS/releases/latest")


@pytest.fixture(autouse=True)
def no_ollama(monkeypatch):
    """No test ever asks a real Ollama (a TL;DR's local AI), even by mistake: its usual address is a
    closed port on this PC and OLLAMA_HOST is unset (the TL;DR tests start their own fake Ollama)."""
    monkeypatch.setattr(engine.news.tldr.ollama, "DEFAULT_ADDRESS", "http://127.0.0.1:9")
    monkeypatch.delenv("OLLAMA_HOST", raising=False)


@pytest.fixture(autouse=True)
def no_map_server(monkeypatch):
    """No test ever asks a map's server (download.versatiles.org, Protomaps, Source.coop...), even by
    mistake: every map job starts with a closed port on this PC as its stand-in; the tests of a download
    put their own stand-in there."""
    made = MapJobs.__init__

    def guarded(self, *args, **kwargs):
        made(self, *args, **kwargs)
        self.base_url = "http://127.0.0.1:9/"
    monkeypatch.setattr(MapJobs, "__init__", guarded)


@pytest.fixture(autouse=True)
def no_real_maats_server(monkeypatch):
    """No test ever asks a real MAATS server ("Maps from your server"), even by mistake: the link and the key
    test may reach only 127.0.0.1 (the tests' stand-ins); any other address is refused before it is asked."""
    monkeypatch.setattr(engine.serverlink, "ONLY_HOSTS", frozenset({"127.0.0.1"}))


@pytest.fixture
def dist(tmp_path):
    """A stand-in for window/dist with a page and one script."""
    folder = tmp_path / "dist"
    folder.mkdir()
    (folder / "index.html").write_text("<!doctype html><title>MAATS</title>", encoding="utf-8")
    (folder / "app.js").write_text("console.log('maats')", encoding="utf-8")
    return folder


@pytest.fixture
def start(aiohttp_client, dist):
    """Start an engine and return a client for it; signed in unless told otherwise."""
    async def start_engine(source="none", seed=1, signed_in=True, dist=dist):
        engine = Engine(token=TOKEN, source=source, seed=seed, dist=dist)
        client = await aiohttp_client(engine.build_app())
        client.engine = engine  # for the tests that look inside
        if signed_in:
            await client.get(f"/?token={TOKEN}")
        return client
    return start_engine


def layers(**on):
    """The layers object of the contract: every switch off but the ones named."""
    return {"ships": False, "planes": False, "cameras": False, "weather": False, "news": False,
            "markets": False, "races": False, "hazards": False, "temperature": False, "rain": False, "wind": False,
            "radar": False, "ports": False, "airports": False, "advisories": False, "clouds": False,
            "fires": False, "ash": False, "aurora": False, **on}


ALL_SETTINGS = {"map_style": "ops", "chart": "none", "units": "metric",
                "cameras_on": [], "cameras_off": [], "news_off": ["eia", "gdacs"], "news_on": [],
                "news_alerts": True, "ship_filter": {}, "plane_filter": {}, "news_topics_off": [],
                "terrain_contours": True, "terrain_tints": True, "terrain_seabed": True, "seabed_contours": True,
                "plates": False, "wxmap_opacity": 60, "check_updates": True,
                "tour_seen": False, "projection": "mercator", "daynight": False, "globe_spin": False,
                "countries": False, "hazards_on": False, "hazards_off": [], "hazards_opt_in": [],
                "hazard_filter": {},
                "outbreak_sort": "newest",
                "ports_on": False, "airports_on": False, "youtube_note_ok": False,
                "advisories_on": False, "advisory_view": {},
                "advisories_tint_on": False, "advisories_tint_off": [],
                "tldr_on": True, "tldr_ai": True, "tldr_model": "",
                "briefing_mode": "written", "briefing_daily": "",
                "clouds_on": False, "fires_on": False, "ash_on": False, "aurora_on": False,
                "aurora_radio": False, "map_server_on": True, "map_cache_mb": 2048,
                "areas_on_map": True, "area_summaries_on_open": False, "busy_on_map": True}


async def open_ws(client):
    """The websocket, opened the way the engine's own page would."""
    return await client.ws_connect("/ws", headers={"Origin": f"http://127.0.0.1:{client.port}"})


async def next_message(ws, kind, timeout=5.0):
    """The next websocket message of one kind, skipping the others."""
    async with asyncio.timeout(timeout):
        while True:
            message = json.loads(await ws.receive_str())
            if message["t"] == kind:
                return message
