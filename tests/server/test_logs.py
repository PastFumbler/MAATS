"""The logging rules (docs/SERVER.md, "Privacy and logs"): the program as it really
starts (no access log), lots of requests of every kind, and then no key, no tile
address or coordinate and no caller's address in any log line; the database
keeps only counts."""

from __future__ import annotations

import asyncio
import io
import logging
import re
import struct

import aiohttp

import packmaker
from serverkit import bearer, free_port, make_settings, person
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)
from server import app

# Made-up places and addresses that must never show up in a log line.
PLACES = [(13, 4301, 2900), (13, 4300, 2899), (12, 2150, 1450), (4, 9, 5), (2, 3, 1)]
CALLER = "203.0.113.77"


def _place_words(z: int, x: int, y: int) -> list[str]:
    return [f"{z}/{x}/{y}", f"{x}/{y}", f"{z}, {x}, {y}", f"{z},{x},{y}", f"x={x}", f"{x}, {y}", f"{x} {y}"]


async def test_no_key_no_place_no_address_in_any_log_line(tmp_path, maps_folder):
    raw = bytearray(packmaker.street_pack(internal="none"))
    struct.pack_into("<Q", raw, 64, 10)                 # a damaged map: found while serving a tile
    packmaker.write_map(maps_folder / "damaged", "world-z13.pmtiles", bytes(raw))
    stream = io.StringIO()
    handler = app.setup_logging(stream)
    root = logging.getLogger()
    level = root.level
    root.setLevel(logging.DEBUG)                        # even debug lines of the web library are kept to the rules
    port = free_port()
    settings = make_settings(tmp_path, maps_folder, licence="ok", server={"port": port},
                             limits={"failed_keys_per_hour": 3, "burst": 40})
    running = await app.start(settings)
    key = person(running.server)
    base = f"http://127.0.0.1:{port}"
    try:
        async with aiohttp.ClientSession(auto_decompress=False) as session:
            async def get(path: str, headers: dict | None = None) -> int:
                async with session.get(base + path, headers={"X-Forwarded-For": CALLER, **(headers or {})}) as answer:
                    await answer.read()
                    return answer.status
            for z, x, y in PLACES:
                await get(f"/maps/v1/street/{z}/{x}/{y}.mvt", bearer(key))                      # 200 or 204
                await get(f"/maps/v1/street/{z}/{x}/{y}.mvt?where=here", bearer(key))           # 400
                await get(f"/maps/v1/satellite/{z}/{x}/{y}.webp", bearer(key))                   # 404 (past z10) or 200
                await get(f"/maps/v1/street/{z}/{x}/{y}.mvt", bearer("mts_" + "B" * 43))         # 401, then 429
                await get(f"/maps/v1/nowhere/{z}/{x}/{y}.mvt", bearer(key))                      # 404
                await get(f"/no/such/{z}/{x}/{y}")                                               # 404, no key
            await get("/maps/v1/index.json", bearer(key))
            for _ in range(45):                                                                  # past the bucket
                await get("/maps/v1/street/13/4301/2900.mvt", bearer(key))
            # A request that fails inside the program, with the place in its error message.
            registry = running.server.registry
            real_read = registry.read

            def broken(state, z, x, y):
                raise RuntimeError(f"failed at {z}/{x}/{y} for {key}")
            registry.read = broken
            running.server.limits._buckets.clear()
            assert await get("/maps/v1/street/13/4301/2900.mvt", bearer(key)) == 500
            registry.read = real_read
            # The damaged map, found while serving.
            running.server.registry.settings = make_settings(tmp_path, maps_folder / "damaged", licence="ok",
                                                             server={"port": port})
            running.server.reload()
            assert await get("/maps/v1/street/{}/{}/{}.mvt".format(*packmaker.LARGEST), bearer(key)) == 503
            # A request the web library itself refuses, with a place in its address.
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(b"GET /maps/v1/street/13/4301/2900.mvt HTTP/1.1\r\nHost: \x00bad\r\n\r\n")
            await writer.drain()
            await reader.read(1000)
            writer.close()
        running.server.minute()
    finally:
        await running.stop()
        root.removeHandler(handler)
        root.setLevel(level)
    text = stream.getvalue()
    assert "started: version" in text
    assert "last minute:" in text
    assert "street: damaged: a tile lies outside the tile data" in text
    assert "a request failed: RuntimeError" in text
    assert key not in text and "mts_" not in text
    assert CALLER not in text and "127.0.0.1" not in text
    assert "/maps/v1/" not in text and "GET " not in text and "where=here" not in text
    for place in PLACES:
        for words in _place_words(*place):
            assert words not in text, words
    assert not re.search(r"\b\d{1,2}/\d+/\d+\b", text)


async def test_the_database_keeps_only_counts(client):
    key = person(client.maats)
    for z, x, y in PLACES:
        await client.get(f"/maps/v1/street/{z}/{x}/{y}.mvt", headers=bearer(key))
    client.maats.minute()
    columns = [row[1] for row in client.maats.store.db.execute("PRAGMA table_info(usage)")]
    assert columns == ["day", "device_id", "requests", "bytes"]
    tables = {row[0] for row in client.maats.store.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert tables == {"meta", "account", "device", "usage"}
    dump = "\n".join(client.maats.store.db.iterdump())
    for place in PLACES:
        assert "{}/{}/{}".format(*place) not in dump


def test_the_web_librarys_own_lines_are_cut_down():
    app.PrivacyFilter.take_dropped()
    record = logging.LogRecord("aiohttp.web", logging.ERROR, __file__, 1,
                               "Error handling request from %s: %s", ("203.0.113.5", "/maps/v1/street/1/2/3.mvt"),
                               None)
    assert app.PrivacyFilter().filter(record)
    assert record.getMessage() == "a problem was reported (details are not logged)"
    # Lines about single requests (a malformed one, say) are not logged at all, only counted.
    for name in ("aiohttp.server", "aiohttp.web_protocol"):
        for level in (logging.DEBUG, logging.WARNING, logging.ERROR):
            single = logging.LogRecord(name, level, __file__, 1, "Error handling request from %s", ("203.0.113.5",),
                                       None)
            assert not app.PrivacyFilter().filter(single)
    assert app.PrivacyFilter.take_dropped() == 4                          # warnings and errors, not debug
    assert app.PrivacyFilter.take_dropped() == 0
    worst = logging.LogRecord("aiohttp.server", logging.CRITICAL, __file__, 1, "at %s", ("203.0.113.5",), None)
    assert app.PrivacyFilter().filter(worst)
    assert worst.getMessage() == "a problem was reported (details are not logged)"
    access = logging.LogRecord("aiohttp.access", logging.INFO, __file__, 1, "GET /maps/v1/street/1/2/3.mvt", (), None)
    assert not app.PrivacyFilter().filter(access)
    own = logging.LogRecord("maats.server", logging.INFO, __file__, 1, "started: version %s", ("0.1.0",), None)
    assert app.PrivacyFilter().filter(own) and own.getMessage() == "started: version 0.1.0"


async def test_malformed_requests_do_not_fill_the_log(tmp_path, maps_folder):
    """Bad requests need no key: the web library's line about each is dropped and only counted."""
    stream = io.StringIO()
    handler = app.setup_logging(stream)
    root = logging.getLogger()
    level = root.level
    port = free_port()
    running = await app.start(make_settings(tmp_path, maps_folder, licence="ok", server={"port": port}))
    try:
        app.PrivacyFilter.take_dropped()
        for _ in range(5):
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(b"GET /maps/v1/street/13/4301/2900.mvt HTTP/1.1\r\nHost: \x00bad\r\n\r\n")
            await writer.drain()
            await reader.read(1000)
            writer.close()
        running.server.minute()
    finally:
        await running.stop()
        root.removeHandler(handler)
        root.setLevel(level)
    text = stream.getvalue()
    assert "a problem was reported" not in text
    assert "/maps/v1/" not in text
    assert re.search(r"last minute: .* [1-9]\d* errors", text)        # counted instead
