"""The limits (docs/SERVER.md, "Limits"): the per-device bucket and at-once limit, the
per-person day, the server's month at 50%, 90% and 100%, failed keys per address, and
the caller's address taken only from the web front's last X-Forwarded-For entry (a
made-up web front on 127.0.0.1 stands in for it). Every address is from the
documentation ranges."""

from __future__ import annotations

import asyncio
import calendar
import threading
from types import SimpleNamespace

import aiohttp
import pytest
from aiohttp import web

from serverkit import bearer, make_settings, person
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)
from server import config, limits
from server.app import caller
from server.limits import Limits
from server.store import Store

TILE = "/maps/v1/street/0/0/0.mvt"
NOON = calendar.timegm((2026, 12, 16, 12, 0, 0))


async def _status(client, key, path=TILE, **headers) -> int:
    return (await client.get(path, headers={**bearer(key), **headers})).status


async def test_the_bucket(tmp_path, maps_folder, make_client, clock):
    clock.freeze(NOON)
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"per_second": 2, "burst": 5}))
    key = person(client.maats)
    assert [await _status(client, key) for _ in range(5)] == [200] * 5
    answer = await client.get(TILE, headers=bearer(key))
    assert answer.status == 429 and answer.headers["Retry-After"] == "1"
    assert await answer.json() == {"why": "rate"}
    clock.move(1)                                     # 2 a second
    assert [await _status(client, key) for _ in range(3)] == [200, 200, 429]
    other = person(client.maats, "Bo")                # another device has its own bucket
    assert await _status(client, other) == 200


async def test_at_most_so_many_at_once(tmp_path, maps_folder, make_client):
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"at_once": 2}))
    key = person(client.maats)
    gate, waiting = threading.Event(), threading.Semaphore(0)
    registry = client.maats.registry
    real_read = registry.read

    def slow_read(*arguments):
        waiting.release()
        gate.wait(10)
        return real_read(*arguments)
    registry.read = slow_read
    first = asyncio.ensure_future(client.get(TILE, headers=bearer(key)))
    second = asyncio.ensure_future(client.get(TILE, headers=bearer(key)))
    for _ in range(2):
        await asyncio.get_running_loop().run_in_executor(None, waiting.acquire)
    third = await client.get(TILE, headers=bearer(key))
    assert third.status == 429 and (await third.json()) == {"why": "rate"}
    gate.set()
    assert [(await first).status, (await second).status] == [200, 200]
    registry.read = real_read
    assert await _status(client, key) == 200          # free again


async def test_bytes_a_day_per_person(tmp_path, maps_folder, make_client, clock):
    clock.freeze(NOON)
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"daily_bytes": 120}))
    laptop = person(client.maats, "Ada", label="Laptop")
    desktop = person(client.maats, "Ada", label="Desktop")
    other = person(client.maats, "Bo")
    statuses = [await _status(client, laptop, f"/maps/v1/street/2/{x}/0.mvt") for x in range(4)]
    assert statuses[:2] == [200, 200] and statuses[-1] == 429     # each tile is about 50 bytes
    answer = await client.get(TILE, headers=bearer(desktop))     # the same person's other PC
    assert answer.status == 429 and await answer.json() == {"why": "daily"}
    assert answer.headers["Retry-After"] == str(12 * 3600)        # until midnight UTC
    assert await _status(client, other) == 200                    # another person
    clock.move(12 * 3600)
    assert await _status(client, laptop) == 200                   # a new day


async def test_the_day_counts_what_was_written_before_a_restart(tmp_path, maps_folder, make_client, clock):
    clock.freeze(NOON)
    settings = make_settings(tmp_path, maps_folder, limits={"daily_bytes": 120})
    first = await make_client(settings)
    key = person(first.maats, "Ada")
    while await _status(first, key) == 200:
        pass
    first.maats.minute()                              # written to the database
    second = await make_client(settings)
    assert await _status(second, key) == 429


def _usage(store: Store, device_id: int, month_bytes: int, now: float) -> None:
    store.add_usage([(limits.day_of(now - 86400), device_id, 1, month_bytes)])    # yesterday, same month


async def test_the_month_at_90_and_100_percent(tmp_path, maps_folder, make_client, clock):
    clock.freeze(NOON)
    budget = 10_000_000
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"monthly_bytes": budget}))
    owner = person(client.maats, "Owner", owner=True)
    friend = person(client.maats, "Friend")
    owner_id = client.maats.store.devices("Owner")[0]["id"]
    _usage(client.maats.store, owner_id, int(budget * 0.9), clock())
    client.maats.limits._month = ""                   # as if the program started now: it reads the month again
    answer = await client.get(TILE, headers=bearer(friend))
    assert answer.status == 429 and await answer.json() == {"why": "monthly"}
    assert int(answer.headers["Retry-After"]) == calendar.timegm((2027, 1, 1, 0, 0, 0)) - NOON
    assert await _status(client, owner) == 200        # the owner still is
    _usage(client.maats.store, owner_id, int(budget * 0.1), clock())
    client.maats.limits._month = ""
    assert await _status(client, owner) == 429        # nobody at 100%
    clock.move(16 * 86400)                            # the 1st of January
    assert await _status(client, friend) == 200


def test_the_budget_is_said_once_a_month_at_each_step(tmp_path, clock):
    clock.freeze(NOON)
    store = Store(tmp_path / "maats.db")
    try:
        settings = config.Limits(monthly_bytes=1000)
        made = Limits(settings, store, clock)
        store.add_account("Ada", NOON)
        store.add_device(1, "f" * 64, "abcd", "Laptop", NOON)
        device = store.device_for("f" * 64)
        assert made.budget_notes() == []
        made.admit(device)
        made.done(device, 500)
        assert made.budget_notes() == ["monthly traffic budget half used"]
        assert made.budget_notes() == []
        made.admit(device)
        made.done(device, 450)
        assert made.budget_notes() == ["monthly traffic budget 90% used: only the owner is served now"]
        made._in_flight.clear()
        made.done(device, 100)
        assert made.budget_notes() == [
            "monthly traffic budget used up: maps are refused until the 1st (UTC)"]
        made.flush()
        assert store.month_bytes("2026-12") == 1050
    finally:
        store.close()


async def test_counts_are_written_once_a_minute(client, clock):
    key = person(client.maats)
    body = await (await client.get(TILE, headers=bearer(key))).read()
    store = client.maats.store
    assert store.db.execute("SELECT COUNT(*) FROM usage").fetchone()[0] == 0
    client.maats.minute()
    rows = store.db.execute("SELECT day, requests, bytes FROM usage").fetchall()
    assert rows == [(limits.day_of(clock()), 1, len(body))]
    assert client.maats.limits.used_today(store.account_id("Ada")) == len(body)       # still counted


async def test_failed_keys_per_address(tmp_path, maps_folder, make_client, clock):
    clock.freeze(NOON)
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"failed_keys_per_hour": 3}))
    good = person(client.maats)
    statuses = [await _status(client, "mts_wrong") for _ in range(5)]
    assert statuses == [401, 401, 401, 429, 429]
    answer = await client.get(TILE, headers=bearer("mts_wrong"))
    assert answer.headers["Retry-After"] == "3600" and await answer.json() == {"why": "rate"}
    assert await _status(client, good) == 200         # a good key from that address still works
    clock.move(3600)
    assert await _status(client, "mts_wrong") == 401  # the hour is over


def _request(remote: str, *forwarded: str):
    headers = SimpleNamespace(getall=lambda name, default: list(forwarded) or default)
    return SimpleNamespace(remote=remote, headers=headers)


@pytest.mark.parametrize(("remote", "forwarded", "expected"), [
    ("198.51.100.4", (), "198.51.100.4"),                                  # straight in (not through the front)
    ("198.51.100.4", ("203.0.113.9",), "198.51.100.4"),                    # a header from outside is ignored
    ("127.0.0.1", ("203.0.113.9",), "203.0.113.9"),                        # through the web front
    ("127.0.0.1", ("192.0.2.66, 203.0.113.9",), "203.0.113.9"),            # a caller's own entry is ignored
    ("127.0.0.1", ("192.0.2.66", "203.0.113.9"), "203.0.113.9"),           # two headers: the last one
    ("127.0.0.1", ("203.0.113.9, not-an-address",), "unknown"),
    ("::1", ("2001:db8::7",), "2001:db8::7"),
    ("127.0.0.1", (), "127.0.0.1"),
])
def test_the_callers_address(remote, forwarded, expected):
    assert caller(_request(remote, *forwarded)) == expected


async def test_the_callers_address_behind_a_made_up_web_front(tmp_path, maps_folder, make_client):
    """A made-up web front on 127.0.0.1 adds the address it saw as the last X-Forwarded-For entry, as
    the real one does. Callers who write their own X-Forwarded-For cannot dodge the failed-key limit."""
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"failed_keys_per_hour": 3}))
    good = person(client.maats)
    target = f"http://{client.host}:{client.port}"
    seen_as = {"address": "203.0.113.10"}

    async def forward(request: web.Request) -> web.Response:
        headers = {name: value for name, value in request.headers.items()
                   if name.lower() in ("authorization", "x-forwarded-for")}
        before = request.headers.get("X-Forwarded-For")
        headers["X-Forwarded-For"] = f"{before}, {seen_as['address']}" if before else seen_as["address"]
        async with aiohttp.ClientSession(auto_decompress=False) as session:
            async with session.get(target + request.path_qs, headers=headers) as answer:
                return web.Response(status=answer.status, body=await answer.read())
    front = web.Application()
    front.router.add_get("/{tail:.*}", forward)
    runner = web.AppRunner(front, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    try:
        async with aiohttp.ClientSession() as session:
            async def status(key: str, pretend: str | None = None) -> int:
                headers = bearer(key) | ({"X-Forwarded-For": pretend} if pretend else {})
                async with session.get(f"http://127.0.0.1:{port}{TILE}", headers=headers) as answer:
                    return answer.status
            pretending = [f"192.0.2.{n}" for n in range(1, 6)]
            assert [await status("mts_wrong", one) for one in pretending] == [401, 401, 401, 429, 429]
            assert await status(good) == 200
            seen_as["address"] = "203.0.113.20"          # another caller, as the front sees it
            assert await status("mts_wrong") == 401
    finally:
        await runner.cleanup()


def test_slow_password_checks_are_limited_to_two(settings, tmp_path):
    store = Store(tmp_path / "x.db")
    try:
        assert Limits(settings.limits, store).slow_hashes._value == 2
    finally:
        store.close()


def test_the_calendar_helpers():
    assert limits.seconds_to_midnight(NOON) == 12 * 3600
    assert limits.seconds_to_next_month(calendar.timegm((2026, 12, 31, 23, 59, 0))) == 60
    assert limits.seconds_to_next_month(calendar.timegm((2026, 2, 1, 0, 0, 0))) == 28 * 86400
    assert limits.day_of(NOON) == "2026-12-16" and limits.month_of(NOON) == "2026-12"


async def test_an_ipv6_caller_counts_by_its_64_network(tmp_path, clock):
    clock.freeze(NOON)
    settings = make_settings(tmp_path, tmp_path / "maps", limits={"failed_keys_per_hour": 3})
    store = Store(tmp_path / "x.db")
    try:
        checks = Limits(settings.limits, store, clock)
        for last in range(1, 4):                       # three addresses of one /64 network
            checks.note_failed(f"2001:db8:5:6::{last}")
        assert checks.blocked("2001:db8:5:6:ffff::9")
        assert checks.blocked("2001:db8:5:7::1") is None          # the next network is someone else
        assert Limits.caller_key("::ffff:203.0.113.9") == "203.0.113.9"
        assert Limits.caller_key("203.0.113.9") == "203.0.113.9"
        assert Limits.caller_key("unknown") == "unknown"
    finally:
        store.close()


async def test_a_month_or_day_refusal_takes_no_token(tmp_path, maps_folder, make_client, clock):
    clock.freeze(NOON)
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"per_second": 1, "burst": 2}))
    key = person(client.maats)
    today = (limits.day_of(NOON), client.maats.store.account_id("Ada"))
    client.maats.limits._day_bytes[today] = client.maats.settings.limits.daily_bytes   # the day used up
    assert [await _status(client, key) for _ in range(5)] == [429] * 5
    client.maats.limits._day_bytes[today] = 0          # (as after midnight)
    assert [await _status(client, key) for _ in range(3)] == [200, 200, 429]     # the full burst is still there
