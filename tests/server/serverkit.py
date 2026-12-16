"""Shared fixtures and helpers of the server's tests: made-up maps in a temporary folder,
settings pointing at it, a fake clock, and the program behind aiohttp's test client on
127.0.0.1. Not named conftest.py: the engine's tests import their own conftest by that
name, and both folders run in one pytest run. Each test file imports the fixtures it uses.
No test reaches the internet; every person, key and address in them is made up
(addresses only from the documentation ranges)."""

from __future__ import annotations

import socket
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import packmaker  # noqa: E402
from server import config  # noqa: E402
from server.app import Server  # noqa: E402

LICENCE_OK = "2026-12-16, made-up check for the tests"


class Clock:
    """A clock the tests move by hand: real time plus `ahead` seconds, or frozen."""

    def __init__(self) -> None:
        self.ahead = 0.0
        self.frozen: float | None = None

    def __call__(self) -> float:
        return self.frozen if self.frozen is not None else time.time() + self.ahead

    def freeze(self, at: float | None = None) -> None:
        self.frozen = time.time() if at is None else at

    def move(self, seconds: float) -> None:
        if self.frozen is not None:
            self.frozen += seconds
        else:
            self.ahead += seconds


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def maps_folder(tmp_path) -> Path:
    folder = tmp_path / "maps"
    packmaker.write_map(folder, "world-z13.pmtiles", packmaker.street_pack())
    packmaker.write_map(folder, "satellite-z10.pmtiles", packmaker.satellite_pack())
    return folder


def make_settings(tmp_path: Path, maps_folder: Path, *, licence: str = "", limits: dict | None = None,
                  server: dict | None = None, maps: dict | None = None) -> config.Config:
    raw = {
        "server": {"port": 4300, "database": str(tmp_path / "data" / "maats.db"),
                   "state": str(tmp_path / "state"), **(server or {})},
        "maps": {"folder": str(maps_folder), "satellite": {"licence_checked": licence}, **(maps or {})},
        "limits": limits or {},
    }
    return config.from_dict(raw)


@pytest.fixture
def settings(tmp_path, maps_folder) -> config.Config:
    return make_settings(tmp_path, maps_folder, licence=LICENCE_OK)


@pytest.fixture
def make_client(aiohttp_client, clock):
    """Starts the program (as a test server on 127.0.0.1) with these settings."""
    async def made(settings: config.Config):
        server = Server(settings, clock=clock)
        client = await aiohttp_client(server.app(), auto_decompress=False)
        client.maats = server
        return client
    return made


@pytest.fixture
async def client(make_client, settings):
    return await make_client(settings)


def person(server: Server, name: str = "Ada", owner: bool = False, label: str = "Laptop") -> str:
    """A made-up person with one key; returns the key."""
    try:
        server.accounts.add_person(name, owner)
    except Exception:  # already there: just another key
        pass
    key, _key_id = server.accounts.new_key(name, label)
    return key


def bearer(key: str) -> dict:
    return {"Authorization": f"Bearer {key}"}


def free_port() -> int:
    """A free port from 4300 to 4399 on 127.0.0.1 (the only ports the program accepts)."""
    for port in range(4300, 4400):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    pytest.skip("no free port from 4300 to 4399 on this PC")
