"""The Settings panel's engine side (docs/ARCHITECTURE.md, "Settings panel").

Every key here is MADE UP, every data folder is a test folder (MAATS_HOME),
and every service is a stand-in on 127.0.0.1: nothing leaves this PC.
"""

import asyncio
import json
import logging
import os
import stat
import sys
import time
from pathlib import Path

import pytest
from aiohttp import web

from conftest import ALL_SETTINGS, TOKEN, next_message, open_ws
from engine import app as app_module
from engine import keys as keys_module
from engine import keytest as keytest_module
from engine.keys import HIDDEN, KeyGuard, Keys, KeysFileUnreadable, load_keys, save_keys
from engine.placejob import FAKE_LINE, PlaceJobs
from engine.sources import openwaters
from engine.sources.openwaters import OpenWaters
from test_get_places import StandIn, load_tool, made_up_files
from test_openwaters import make_tile

# Made up. In --source fake a key with "accept" in it is accepted, one with
# "silent" gets no answer, any other is refused. The stand-in below accepts
# a key or token with "good" in it.
WINDY_A = "MADEUP-accept-windy-0123456789abcdef"
WINDY_B = "MADEUP-accept-windy-replacement-9876"
WINDY_BAD = "MADEUP-refuse-windy-55555555555555"
OW_GOOD = "MADEUP-accept-good-openwaters-tok1"
OW_OTHER = "MADEUP-accept-good-openwaters-tok2"
OW_BAD = "MADEUP-bad-openwaters-token-77777"
OW_SILENT = "MADEUP-silent-openwaters-tok-3333"
SHORT = "MADEUPk1"          # 8 characters: a key, but too short to show its end
EVERY_KEY = (WINDY_A, WINDY_B, WINDY_BAD, OW_GOOD, OW_OTHER, OW_BAD, OW_SILENT)
OW_REFUSED = ("Open Waters refused this token. If it is right, too many connections may be open: "
              "close any other copy of Planeteer - MAATS and try again in a minute.")
# What the panel says for each kind of refusal (the stand-in's "bad token" close, a 403, a visitor's welcome).
OW_SAID_BAD = "Open Waters closed the connection and said: “bad token”."
OW_SAID_403 = ("Open Waters turned the connection away (HTTP 403): it does not take this token "
               "from this app.")
OW_SAID_VISITOR = ("Open Waters let the app in only as a visitor without a token, so it did not take "
                   "this one as a token.")


def page(client, write=True) -> dict:
    """The headers the engine's own page sends with the panel's requests."""
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


async def answer(reply) -> tuple[int, dict, str]:
    text = await reply.text()
    return reply.status, json.loads(text) if text else {}, text


# ----------------------------------------------------------- the stand-ins


class Services:
    """Plays api.windy.com and ais.openwaters.io, and remembers what was asked."""

    def __init__(self):
        self.windy: list[tuple[str, str]] = []        # address asked, key header
        self.streams: list[str] = []                   # the Authorization header of each connection
        self.other: list[tuple[str, str]] = []         # (path, Authorization) of the feed's other requests

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/webcams/api/v3/webcams", self._webcams),
                        web.get("/v1/stream", self._stream),
                        web.get("/v1/vessels/tiles/{z}/{x}/{y}", self._tile),
                        web.get("/v1/vessels", self._vessels)])
        return app

    async def _webcams(self, request):
        key = request.headers.get("x-windy-api-key", "")
        self.windy.append((request.path_qs, key))
        if "good" in key:
            return web.json_response({"total": 0, "webcams": []})
        if "broken" in key:
            return web.Response(status=500, text=f"trouble with {key}")
        # A careless service repeats the key it refused: none of it may be passed on.
        return web.json_response({"message": f"Invalid API key {key}"}, status=401)

    async def _stream(self, request):
        authorization = request.headers.get("Authorization", "")
        self.streams.append(authorization)
        if "forbidden" in authorization:
            return web.Response(status=403, text=f"refused {authorization}")
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        if "anonymous" in authorization:
            # Never seen from Open Waters: a token let in only as a visitor without one.
            await ws.send_json({"type": "welcome", "role": "anonymous"})
            await ws.close()
        elif "good" in authorization:
            await ws.send_json({"type": "welcome", "role": "personal",
                                "limits": {"conns": 2, "rate": 50, "area": 400, "mmsis": 50}})
            async for _frame in ws:
                pass
        elif "invalidtok" in authorization:
            # What Open Waters really sends for a token it does not know (seen 3 Dec 2026).
            await ws.send_json({"type": "error", "error": "invalid token"})
            await ws.close(code=1008, message=b"invalid token")
        elif "busytok" in authorization:
            await ws.close(code=1008, message=b"too many connections")
        else:
            await ws.send_json({"type": "error", "error": f"bad token {authorization}"})
            await ws.close(code=1008, message=b"bad token")
        return ws

    async def _tile(self, request):
        self.other.append((request.path, request.headers.get("Authorization", "")))
        return web.Response(body=make_tile([]), content_type="application/vnd.mapbox-vector-tile")

    async def _vessels(self, request):
        self.other.append((request.path, request.headers.get("Authorization", "")))
        return web.json_response({"type": "FeatureCollection", "features": []})


@pytest.fixture
async def services(aiohttp_server):
    services = Services()
    services.server = await aiohttp_server(services.app())
    services.base = str(services.server.make_url("")).rstrip("/")
    return services


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """The Open Waters feed's waits, shortened; the made-up tester, quicker."""
    for name, seconds in (("VIEW_SETTLE_SECONDS", 0.01), ("TICK_SECONDS", 0.03),
                          ("BACKOFF_FIRST_SECONDS", 0.05), ("STREAM_CHECK_SECONDS", 0.02),
                          ("PRUNE_EVERY_SECONDS", 0.03)):
        monkeypatch.setattr(openwaters, name, seconds)
    monkeypatch.setattr("engine.keytest.FAKE_SECONDS", 0.01)


async def live(start, services):
    """An engine with the real feeds, every service it could ask pointed at the stand-ins."""
    client = await start(source="live")
    engine = client.engine
    engine.windy_api = services.base + "/webcams/api/v3"
    engine.openwaters_base = services.base
    for source in engine.sources:
        if isinstance(source, OpenWaters):
            source._base = services.base
    return client


def feed_of(engine) -> OpenWaters:
    return next(source for source in engine.sources if isinstance(source, OpenWaters))


async def ships_on_openwaters_only(engine):
    """Ships on, but only the Open Waters feed started (the stand-in plays it):
    the other ship feed would ask the real Digitraffic."""
    engine.layers["ships"] = True
    engine._view = ((24.0, 60.0, 25.0, 60.5), 9.0, None)
    source = feed_of(engine)
    source.set_view(*engine._view)
    await source.start()
    return source


async def until(condition, timeout=8.0):
    async with asyncio.timeout(timeout):
        while not condition():
            await asyncio.sleep(0.02)


# ------------------------------------------------------ the header and Origin


async def test_every_panel_route_needs_the_page_header_and_a_write_its_own_origin(start):
    client = await start(source="fake")
    own = f"http://127.0.0.1:{client.port}"
    reads = ["/api/keys", "/api/storage", "/api/places/download"]
    writes = [("put", "/api/keys/windy_webcams", {"value": WINDY_A}),
              ("post", "/api/keys/windy_webcams/test", {"value": WINDY_A}),
              ("delete", "/api/keys/windy_webcams", None),
              ("post", "/api/storage/clear", {"what": "camera-lists"}),
              ("post", "/api/places/download", {})]
    for path in reads:
        status, body, _ = await answer(await client.get(path))
        assert (status, body) == (403, {"error": "not from the page"}), path
        assert (await client.get(path, headers={"X-MAATS-Page": "yes"})).status == 403
        assert (await client.get(path, headers=page(client, write=False))).status == 200, path
    for method, path, body in writes:
        call = getattr(client, method)
        sent = {"json": body} if body is not None else {}
        # No page header; the header without an Origin; another site's Origin.
        status, said, _ = await answer(await call(path, headers={"Origin": own}, **sent))
        assert (status, said) == (403, {"error": "not from the page"}), path
        status, said, _ = await answer(await call(path, headers={"X-MAATS-Page": "1"}, **sent))
        assert (status, said) == (403, {"error": "wrong origin"}), path
        foreign = {"X-MAATS-Page": "1", "Origin": "https://evil.example"}
        assert (await call(path, headers=foreign, **sent)).status == 403, path
    # Nothing was saved or started by any of those.
    assert not (client.engine.home / "keys.json").exists()
    assert client.engine.place_jobs.job is None
    # Not signed in: the cookie is still the first lock.
    stranger = await start(source="fake", signed_in=False)
    assert (await stranger.get("/api/keys", headers=page(stranger, write=False))).status == 401
    assert (await stranger.put("/api/keys/windy_webcams", json={"value": WINDY_A},
                               headers=page(stranger))).status == 401


async def test_a_body_that_is_not_json_is_refused_through_the_redaction(start):
    client = await start(source="fake")
    reply = await client.put("/api/keys/windy_webcams", data=WINDY_A.encode(),
                             headers={**page(client), "Content-Type": "text/plain"})
    assert reply.status == 415 and WINDY_A not in await reply.text()
    reply = await client.put("/api/keys/windy_webcams", data=b"[1]",
                             headers={**page(client), "Content-Type": "application/json"})
    assert reply.status == 400


# ------------------------------------------------------------- GET /api/keys


async def test_the_key_list_says_set_or_not_and_at_most_the_last_four(start, home):
    (home / "keys.json").write_text(json.dumps({"windy_webcams": WINDY_A, "openwaters_token": SHORT,
                                                "someone_elses": "MADEUP-other-key-000000"}),
                                    encoding="utf-8")
    client = await start(source="fake")
    status, body, text = await answer(await client.get("/api/keys", headers=page(client, write=False)))
    assert status == 200
    assert [row["name"] for row in body["keys"]] == ["windy_webcams", "openwaters_token", "maats_server",
                                                     "windy_map_forecast"]
    windy, token, server, forecast = body["keys"]
    assert server == {"name": "maats_server", "label": "Server maps", "set": False, "ends": None,
                      "used": True, "testable": True, "test": None}
    assert windy == {"name": "windy_webcams", "label": "Windy webcams key", "set": True, "ends": "cdef",
                     "used": True, "testable": True, "test": None}
    assert token["set"] is True and token["ends"] is None            # shorter than 20: no end shown
    assert forecast == {"name": "windy_map_forecast", "label": "Windy map forecast key (not used yet)",
                        "set": False, "ends": None, "used": False, "testable": False, "test": None}
    for secret in (WINDY_A, SHORT, "MADEUP-other-key"):
        assert secret not in text


# --------------------------------------------- a key never leaves the engine


async def test_a_made_up_key_appears_in_no_answer_message_log_or_file(start, home, caplog):
    caplog.set_level(logging.DEBUG)
    client = await start(source="fake")
    engine = client.engine
    ws = await open_ws(client)
    texts: list[str] = []

    async def call(method, path, body=None):
        sent = {"json": body} if body is not None else {}
        reply = await getattr(client, method)(path, headers=page(client, write=method != "get"), **sent)
        texts.append(await reply.text())
        return reply.status, json.loads(texts[-1])

    # Saved, tested, replaced, refused and removed; tested with a typed key; a key of the wrong shape.
    status, body = await call("put", "/api/keys/windy_webcams", {"value": f"  {WINDY_A}\n"})
    assert status == 200 and body["saved"] is True and body["reload"] is True
    assert body["said"] == "Saved. The window reloads once to let Windy's pictures in."
    assert body["key"]["set"] is True and body["key"]["ends"] == "cdef" and body["test"] is None
    status, body = await call("post", "/api/keys/windy_webcams/test", {})
    assert status == 200 and body["test"]["result"] == "accepted" and body["said"] == "Windy accepted this key."
    engine._tested_at.clear()
    status, body = await call("post", "/api/keys/windy_webcams/test", {"value": WINDY_BAD})
    assert body["test"]["result"] == "refused" and body["key"]["ends"] == "cdef"     # nothing saved
    status, body = await call("put", "/api/keys/windy_webcams", {"value": WINDY_B})
    assert body["reload"] is False and body["said"] == "Saved. Windy's cameras use the new key from now on."
    status, body = await call("put", "/api/keys/openwaters_token", {"value": OW_BAD})
    assert status == 200 and body["saved"] is False and body["test"]["result"] == "refused"
    assert body["said"] == "Not saved: " + OW_REFUSED + " Ships carry on as before."
    engine._tested_at.clear()
    status, body = await call("put", "/api/keys/openwaters_token", {"value": OW_SILENT})
    assert body["saved"] is False and body["test"]["result"] == "no answer"
    assert body["said"].startswith("Not saved: Open Waters did not answer")
    engine._tested_at.clear()
    status, body = await call("put", "/api/keys/openwaters_token", {"value": OW_GOOD})
    assert body["saved"] is True and body["said"] == "Open Waters accepted the token. Saved."
    status, body = await call("put", "/api/keys/windy_webcams", {"value": "MADEUP with a space 123"})
    assert status == 400 and body == {"error": "A key is 8 to 1,024 letters, digits or signs, with no spaces."}
    status, body = await call("delete", "/api/keys/windy_webcams")
    assert status == 200 and body["key"]["set"] is False
    assert body["said"] == "Removed from this PC. Windy's cameras are gone."
    status, body = await call("get", "/api/keys")
    status, body = await call("get", "/api/state")
    status, body = await call("get", "/api/storage")

    # The websocket, for whatever it said meanwhile.
    try:
        async with asyncio.timeout(0.5):
            while True:
                texts.append((await ws.receive()).data or "")
    except TimeoutError:
        pass
    await ws.close()

    secrets = (WINDY_A, WINDY_B, WINDY_BAD, OW_GOOD, OW_BAD, OW_SILENT, "MADEUP with a space 123")
    for text in texts:
        for secret in secrets:
            assert secret not in text, text[:200]
    for secret in secrets:
        assert secret not in caplog.text                       # not even before the log guard
        assert secret not in repr(engine.keys) and secret not in str(engine.keys)
    # The one file that holds keys holds exactly the ones in use; no other file holds any.
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == {"openwaters_token": OW_GOOD}
    for path in home.rglob("*"):
        if path.is_file() and path.name != "keys.json":
            content = path.read_bytes()
            assert not any(secret.encode() in content for secret in secrets), path
    # Every value that passed through stays blanked until the app closes, the removed one too.
    for secret in (WINDY_A, WINDY_B, WINDY_BAD, OW_BAD, OW_SILENT, OW_GOOD):
        assert engine.keys.redact(f"x {secret} y") == f"x {HIDDEN} y"


async def test_a_refused_handshake_puts_no_token_in_a_log_line_even_through_repr(start, services, caplog):
    caplog.set_level(logging.DEBUG)
    client = await live(start, services)
    guard = KeyGuard(client.engine.keys)
    caplog.handler.addFilter(guard)
    try:
        token = "MADEUP-forbidden-token-0123456789"
        status, body, text = await answer(await client.post(
            "/api/keys/openwaters_token/test", json={"value": token}, headers=page(client)))
        assert status == 200 and body["test"]["result"] == "refused"
        assert body["said"] == OW_SAID_403
        assert services.streams == [f"Bearer {token}"]          # one connection, the token in a header
        assert token not in text and token not in caplog.text
    finally:
        caplog.handler.removeFilter(guard)
    # And without the guard: the engine's own lines never held it in the first place.
    assert all(token not in record.getMessage() for record in caplog.records)


# ------------------------------------------------------------- the testers


async def test_the_real_testers_ask_once_with_the_key_in_a_header(start, services):
    client = await live(start, services)
    engine = client.engine
    results = []
    for name, value in (("windy_webcams", "MADEUP-good-windy-key-0123456789"),
                        ("windy_webcams", "MADEUP-wrong-windy-key-012345678"),
                        ("windy_webcams", "MADEUP-broken-windy-key-01234567"),
                        ("openwaters_token", "MADEUP-good-token-0123456789abc"),
                        ("openwaters_token", "MADEUP-wrong-token-0123456789ab")):
        engine._tested_at.clear()
        status, body, text = await answer(await client.post(
            f"/api/keys/{name}/test", json={"value": value}, headers=page(client)))
        assert status == 200 and value not in text
        results.append((body["test"]["result"], body["said"]))
    assert results == [
        ("accepted", "Windy accepted this key."),
        ("refused", "Windy refused this key. A key made in the last few minutes may not work yet."),
        ("no answer", "Windy did not answer. Try again later."),
        ("accepted", "Open Waters accepted this token."),
        ("refused", OW_SAID_BAD),
    ]
    # One request each; the key never in the address, only in its header.
    assert [asked for asked, _ in services.windy] == ["/webcams/api/v3/webcams?limit=1"] * 3
    assert [key for _, key in services.windy] == ["MADEUP-good-windy-key-0123456789",
                                                  "MADEUP-wrong-windy-key-012345678",
                                                  "MADEUP-broken-windy-key-01234567"]
    assert services.streams == ["Bearer MADEUP-good-token-0123456789abc",
                                "Bearer MADEUP-wrong-token-0123456789ab"]
    # Nothing was saved by a test.
    assert not (engine.home / "keys.json").exists()
    assert services.other == []            # and the ship feed itself asked nothing


async def test_a_service_that_does_not_answer_is_no_answer(start, services, monkeypatch):
    client = await live(start, services)
    engine = client.engine
    engine.windy_api = "http://127.0.0.1:9/webcams/api/v3"        # nothing listens there
    engine.openwaters_base = "http://127.0.0.1:9"
    for name in ("windy_webcams", "openwaters_token"):
        status, body, _ = await answer(await client.post(
            f"/api/keys/{name}/test", json={"value": "MADEUP-good-but-unheard-01234"}, headers=page(client)))
        assert status == 200 and body["test"]["result"] == "no answer"
    # An address that is not https (and not this PC) is never asked at all.
    engine._tested_at.clear()
    engine.windy_api = "http://api.example/webcams/api/v3"
    status, body, _ = await answer(await client.post(
        "/api/keys/windy_webcams/test", json={"value": "MADEUP-good-but-unheard-01234"}, headers=page(client)))
    assert body["test"]["result"] == "no answer"


async def test_made_up_and_no_sources_contact_nothing(start, services):
    for choice in ("fake", "none"):
        client = await start(source=choice)
        client.engine.windy_api = services.base + "/webcams/api/v3"
        client.engine.openwaters_base = services.base
        seen = []
        for value in ("MADEUP-good-accept-key-0001", "MADEUP-good-silent-key-0002", "MADEUP-good-other-key-0003"):
            client.engine._tested_at.clear()
            status, body, _ = await answer(await client.post(
                "/api/keys/openwaters_token/test", json={"value": value}, headers=page(client)))
            assert status == 200
            seen.append((body["test"]["result"], body["said"]))
        if choice == "fake":
            assert [result for result, _ in seen] == ["accepted", "no answer", "refused"]
        else:
            assert seen == [("no answer", "No service is asked with --source none.")] * 3
            client.engine._tested_at.clear()
            status, body, _ = await answer(await client.put(
                "/api/keys/openwaters_token", json={"value": "MADEUP-good-accept-key-0004"}, headers=page(client)))
            assert body["saved"] is False and "--source none" in body["said"]
    assert services.windy == [] and services.streams == []


async def test_one_test_per_key_per_30_seconds_whoever_asked(start, home):
    (home / "keys.json").write_text(json.dumps({"windy_webcams": WINDY_A}), encoding="utf-8")
    client = await start(source="fake")
    engine = client.engine
    assert (await client.post("/api/keys/windy_webcams/test", json={}, headers=page(client))).status == 200
    status, body, _ = await answer(await client.post(
        "/api/keys/windy_webcams/test", json={"value": WINDY_B}, headers=page(client)))
    assert status == 429 and body["error"].startswith("Tested a moment ago. Try again in ")
    assert body["error"].endswith(" s.") and 25 <= int(body["error"].split()[-2]) <= 30
    # The other key is not held up by it.
    assert (await client.post("/api/keys/openwaters_token/test", json={"value": OW_GOOD},
                              headers=page(client))).status == 200
    # Saving an Open Waters token is a test too.
    status, body, _ = await answer(await client.put(
        "/api/keys/openwaters_token", json={"value": OW_OTHER}, headers=page(client)))
    assert status == 429
    assert not engine.keys.has("openwaters_token")
    # 30 s later it may be tested again.
    engine._tested_at = {name: when - 31 for name, when in engine._tested_at.items()}
    assert (await client.post("/api/keys/windy_webcams/test", json={}, headers=page(client))).status == 200


async def test_what_cannot_be_tested_or_saved_says_so(start):
    client = await start(source="fake")
    cases = [
        ("post", "/api/keys/nope/test", {}, 400, "unknown key name"),
        ("put", "/api/keys/nope", {"value": WINDY_A}, 400, "unknown key name"),
        ("delete", "/api/keys/nope", None, 400, "unknown key name"),
        ("put", "/api/keys/windy_map_forecast", {"value": WINDY_A}, 400,
         "This key is not used by Planeteer - MAATS yet"),
        ("post", "/api/keys/windy_map_forecast/test", {}, 400, "This key cannot be tested"),
        ("post", "/api/keys/windy_webcams/test", {}, 400, "No key is set to test"),
        ("put", "/api/keys/windy_webcams", {}, 400, "A key is 8 to 1,024 letters, digits or signs, with no spaces."),
        ("put", "/api/keys/windy_webcams", {"value": "short"}, 400,
         "A key is 8 to 1,024 letters, digits or signs, with no spaces."),
        ("put", "/api/keys/windy_webcams", {"value": "x" * 1025}, 400,
         "A key is 8 to 1,024 letters, digits or signs, with no spaces."),
        ("put", "/api/keys/windy_webcams", {"value": 12345678}, 400,
         "A key is 8 to 1,024 letters, digits or signs, with no spaces."),
        ("post", "/api/keys/openwaters_token/test", {"value": "MADEUP\r\nX-Injected: 1"}, 400,
         "A key is 8 to 1,024 letters, digits or signs, with no spaces."),
    ]
    for method, path, body, status, said in cases:
        sent = {"json": body} if body is not None else {}
        reply = await getattr(client, method)(path, headers=page(client), **sent)
        got, payload, _ = await answer(reply)
        assert (got, payload) == (status, {"error": said}), path
    assert not (client.engine.home / "keys.json").exists()
    # Removing a key that is not set answers as a removal.
    status, body, _ = await answer(await client.delete("/api/keys/windy_map_forecast", headers=page(client)))
    assert status == 200 and body["key"]["set"] is False and body["said"] == "Removed from this PC."


# ------------------------------------------------------------- keys.json


def test_save_keys_keeps_every_other_name_and_value_exactly(home):
    found = {"windy_map_forecast": "MADEUP-forecast-0000000000", "Not A Key Name": [1, {"x": None}],
             "note": "written by hand: ünïcode", "number": 12.5, "windy_webcams": WINDY_A}
    (home / "keys.json").write_text(json.dumps(found), encoding="utf-8")
    assert save_keys(home, "windy_webcams", WINDY_B) is True
    stored = json.loads((home / "keys.json").read_text(encoding="utf-8"))
    assert stored == {**found, "windy_webcams": WINDY_B} and list(stored) == list(found)
    assert save_keys(home, "windy_webcams", None) is True
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == \
        {k: v for k, v in found.items() if k != "windy_webcams"}
    assert save_keys(home, "windy_webcams", None) is False            # nothing to take out
    assert not (home / "keys.json.tmp").exists()


def test_save_keys_creates_a_missing_file_and_reads_a_notepad_one(home):
    assert save_keys(home, "openwaters_token", None) is False and not (home / "keys.json").exists()
    assert save_keys(home, "openwaters_token", OW_GOOD) is True
    assert load_keys(home).get("openwaters_token") == OW_GOOD
    (home / "keys.json").write_bytes(b"\xef\xbb\xbf" + json.dumps({"windy_webcams": WINDY_A}).encode())
    save_keys(home, "openwaters_token", OW_GOOD)
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == \
        {"windy_webcams": WINDY_A, "openwaters_token": OW_GOOD}


@pytest.mark.parametrize("broken", [b'{"windy_webcams": "MADEUP-cut-off', b"[1, 2]", b'"text"', b"",
                                    b"\xff\xfe{}", b'{"pad": "' + b"x" * 70000 + b'"}'])
async def test_a_file_that_cannot_be_read_is_never_written_over(start, home, broken):
    path = home / "keys.json"
    path.write_bytes(broken)
    with pytest.raises(KeysFileUnreadable):
        save_keys(home, "windy_webcams", WINDY_A)
    client = await start(source="fake")
    unreadable = "keys.json could not be read, so nothing was changed. Fix or delete it by hand."
    for method, route, body in (("put", "/api/keys/windy_webcams", {"value": WINDY_A}),
                                ("put", "/api/keys/openwaters_token", {"value": OW_GOOD}),
                                ("delete", "/api/keys/windy_webcams", None),
                                ("delete", "/api/keys/openwaters_token", None)):
        sent = {"json": body} if body is not None else {}
        status, said, _ = await answer(await getattr(client, method)(route, headers=page(client), **sent))
        assert (status, said) == (409, {"error": unreadable}), route
    assert path.read_bytes() == broken                         # untouched, byte for byte
    assert not (home / "keys.json.tmp").exists()
    assert client.engine._tested_at == {}                       # refused before any test was spent


async def test_a_failure_while_writing_leaves_the_old_file_whole(start, home, monkeypatch):
    path = home / "keys.json"
    path.write_text(json.dumps({"windy_webcams": WINDY_A, "other": "kept"}), encoding="utf-8")
    before = path.read_bytes()
    client = await start(source="fake")

    def full_disk(*_args, **_kwargs):
        raise OSError(28, f"No space left on device: {home}")
    monkeypatch.setattr(keys_module.os, "replace", full_disk)
    status, body, text = await answer(await client.put(
        "/api/keys/windy_webcams", json={"value": WINDY_B}, headers=page(client)))
    assert status == 500 and body == {"error": "keys.json could not be written, so nothing was changed."}
    assert str(home) not in text
    assert path.read_bytes() == before and not (home / "keys.json.tmp").exists()
    assert client.engine.keys.get("windy_webcams") == WINDY_A     # the key in use did not change


# ------------------------------------------------------------- Open Waters


async def test_a_refused_token_is_not_saved_and_the_ships_keep_flowing(start, services, home):
    (home / "keys.json").write_text(json.dumps({"openwaters_token": OW_GOOD}), encoding="utf-8")
    client = await live(start, services)
    engine = client.engine
    source = await ships_on_openwaters_only(engine)
    await until(lambda: services.streams and source.state == "live")
    connections = len(services.streams)
    task = source._task
    for wrong, why in (("MADEUP-bad-token-000000000000001", OW_SAID_BAD),
                       ("MADEUP-forbidden-token-0000000002", OW_SAID_403)):
        engine._tested_at.clear()
        status, body, text = await answer(await client.put(
            "/api/keys/openwaters_token", json={"value": wrong}, headers=page(client)))
        assert status == 200 and body["saved"] is False and body["test"]["result"] == "refused"
        assert body["said"] == "Not saved: " + why + " Ships carry on as before."
        assert body["key"]["set"] is True and body["key"]["ends"] == OW_GOOD[-4:]
        assert wrong not in text
    # Not saved, not handed to the feed, and the feed was never stopped.
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == {"openwaters_token": OW_GOOD}
    assert source._token == OW_GOOD and source._task is task and source.state == "live"
    assert services.streams[:connections] == [f"Bearer {OW_GOOD}"] * connections
    assert services.streams[connections:] == ["Bearer MADEUP-bad-token-000000000000001",
                                               "Bearer MADEUP-forbidden-token-0000000002"]
    await source.stop()


async def test_an_accepted_token_restarts_the_feed_with_ships_on(start, services, home):
    client = await live(start, services)
    engine = client.engine
    source = await ships_on_openwaters_only(engine)
    await until(lambda: services.other)
    assert services.other[0][1] == ""                           # no token yet
    old_task = source._task
    status, body, _ = await answer(await client.put(
        "/api/keys/openwaters_token", json={"value": OW_GOOD}, headers=page(client)))
    assert status == 200 and body["saved"] is True
    assert body["said"] == "Open Waters accepted the token. Saved. Ships from Open Waters reload for a moment."
    assert source._token == OW_GOOD and source._task is not old_task and source._task is not None
    asked = len(services.other)
    await until(lambda: len(services.other) > asked)
    assert all(authorization == f"Bearer {OW_GOOD}" for _, authorization in services.other[asked:])
    assert json.loads((home / "keys.json").read_text(encoding="utf-8")) == {"openwaters_token": OW_GOOD}
    # Removed: started again without one.
    status, body, _ = await answer(await client.delete("/api/keys/openwaters_token", headers=page(client)))
    assert body["said"] == "Removed from this PC. Ships from Open Waters reload for a moment."
    assert source._token is None and json.loads((home / "keys.json").read_text(encoding="utf-8")) == {}
    asked = len(services.other)
    await until(lambda: len(services.other) > asked)
    assert all(authorization == "" for _, authorization in services.other[asked:])
    await source.stop()


async def test_with_ships_off_the_token_waits_for_the_next_start(start, services):
    client = await live(start, services)
    engine = client.engine
    status, body, _ = await answer(await client.put(
        "/api/keys/openwaters_token", json={"value": OW_GOOD}, headers=page(client)))
    assert body["saved"] is True and body["said"] == "Open Waters accepted the token. Saved."
    source = feed_of(engine)
    assert source._token == OW_GOOD and source._task is None and services.other == []
    status, body, _ = await answer(await client.put(
        "/api/keys/openwaters_token", json={"value": "MADEUP-no-such-good-0000000001"}, headers=page(client)))
    assert status == 429                                         # the 30 s rule covers a save too


def test_a_pause_for_a_refused_token_ends_with_a_new_token():
    from engine.world import World
    feed = OpenWaters(World(), token="MADEUP-old-token-0000000000000")
    feed._failed(openwaters.refusal(401))
    assert feed._wait_until > time.monotonic()
    feed.set_token("MADEUP-old-token-0000000000000")             # the same token: the pause stands
    assert feed._wait_until > time.monotonic()
    feed.set_token(OW_GOOD)
    assert feed._wait_until == 0.0
    feed._failed(openwaters.Trouble("Open Waters asked us to slow down", 60, busy=True))
    feed.set_token(OW_OTHER)                                      # a pause for being busy stands
    assert feed._wait_until > time.monotonic()


# ------------------------------------------- the token moves to keys.json


def settings_file(home, **values):
    (home / "settings.json").write_text(json.dumps({"map_style": "terrain", **values}), encoding="utf-8")


def stored(home, name):
    return json.loads((home / name).read_text(encoding="utf-8"))


async def test_the_token_moves_from_settings_to_keys_at_start(start, home, caplog):
    caplog.set_level(logging.DEBUG)
    settings_file(home, openwaters_token=f" {OW_GOOD} ")
    (home / "keys.json").write_text(json.dumps({"windy_webcams": WINDY_A}), encoding="utf-8")
    client = await start(source="live")
    assert stored(home, "keys.json") == {"windy_webcams": WINDY_A, "openwaters_token": OW_GOOD}
    assert stored(home, "settings.json") == {**ALL_SETTINGS, "map_style": "terrain"}
    assert feed_of(client.engine)._token == OW_GOOD
    assert OW_GOOD not in caplog.text and "moved" in caplog.text
    # Started again: nothing more to move.
    again = await start(source="live")
    assert feed_of(again.engine)._token == OW_GOOD


async def test_the_token_stays_where_it_is_when_keys_json_cannot_be_read(start, home):
    settings_file(home, openwaters_token=OW_GOOD)
    (home / "keys.json").write_bytes(b"{ broken")
    client = await start(source="live")
    assert (home / "keys.json").read_bytes() == b"{ broken"
    assert stored(home, "settings.json")["openwaters_token"] == OW_GOOD
    assert feed_of(client.engine)._token == OW_GOOD              # still used, as before
    status, body, text = await answer(await client.get("/api/keys", headers=page(client, write=False)))
    assert body["keys"][1]["set"] is True and OW_GOOD not in text
    state = await (await client.get("/api/state")).text()
    assert OW_GOOD not in state and "openwaters_token" not in state


async def test_a_different_token_in_keys_json_wins(start, home, caplog):
    caplog.set_level(logging.DEBUG)
    settings_file(home, openwaters_token=OW_OTHER)
    (home / "keys.json").write_text(json.dumps({"openwaters_token": OW_GOOD}), encoding="utf-8")
    client = await start(source="live")
    assert feed_of(client.engine)._token == OW_GOOD
    assert stored(home, "settings.json")["openwaters_token"] == OW_OTHER     # left, unused
    assert stored(home, "keys.json") == {"openwaters_token": OW_GOOD}
    assert OW_OTHER not in caplog.text and OW_GOOD not in caplog.text
    assert client.engine.keys.redact(OW_OTHER) == HIDDEN                    # and blanked all the same
    # The same token in both: taken out of settings.json.
    settings_file(home, openwaters_token=OW_GOOD)
    await start(source="live")
    assert "openwaters_token" not in stored(home, "settings.json")


async def test_removing_the_token_takes_a_copy_out_of_settings_json(start, home):
    settings_file(home, openwaters_token=OW_OTHER)
    (home / "keys.json").write_text(json.dumps({"openwaters_token": OW_GOOD}), encoding="utf-8")
    client = await start(source="live")
    status, _body, _ = await answer(await client.delete("/api/keys/openwaters_token", headers=page(client)))
    assert status == 200
    assert "openwaters_token" not in stored(home, "settings.json")
    assert stored(home, "keys.json") == {}
    assert feed_of(client.engine)._token is None


# -------------------------------------------------------- Windy at run time


async def test_a_windy_key_adds_replaces_and_removes_the_camera_source(start, services):
    client = await live(start, services)
    engine = client.engine
    assert not engine.cameras.has_source("windy")
    policy = (await client.get("/")).headers["Content-Security-Policy"]
    assert "windy" not in policy
    key = "MADEUP-good-windy-runtime-0000001"
    status, body, _ = await answer(await client.put("/api/keys/windy_webcams", json={"value": key},
                                                    headers=page(client)))
    assert body["saved"] is True and body["reload"] is True and body["test"] is None
    assert engine.cameras.has_source("windy")
    state = await (await client.get("/api/state")).json()
    assert any(entry["id"] == "windy" for entry in state["sources"])
    policy = (await client.get("/")).headers["Content-Security-Policy"]     # the page loaded again
    assert "https://imgproxy.windy.com" in policy and key not in policy
    status, body, _ = await answer(await client.put("/api/keys/windy_webcams",
                                                    json={"value": "MADEUP-good-windy-runtime-0000002"},
                                                    headers=page(client)))
    assert body["reload"] is False and engine.cameras._entries["windy"].source._key.endswith("0000002")
    status, body, _ = await answer(await client.delete("/api/keys/windy_webcams", headers=page(client)))
    assert not engine.cameras.has_source("windy")
    state = await (await client.get("/api/state")).json()
    assert not any(entry["id"] == "windy" for entry in state["sources"])
    assert services.windy == []                 # saved without a test: Windy was never asked


# ------------------------------------------------------------- storage


def junction(link: Path, target: Path) -> bool:
    if os.name != "nt":
        link.symlink_to(target, target_is_directory=True)
        return True
    import _winapi
    _winapi.CreateJunction(str(target), str(link))
    return True


def remove_link(link: Path) -> None:
    """The link itself, never what it points to."""
    try:
        os.rmdir(link) if os.name == "nt" else link.unlink()
    except OSError:
        pass


def write(path: Path, size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)


async def test_storage_counts_each_part(start, home, tmp_path):
    write(home / "packs" / "world.pmtiles", 1000)
    write(home / "packs" / "assets" / "fonts" / "a.pbf", 24)
    write(home / "places" / "places.sqlite", 50)
    write(home / "cameras" / "fi.json", 10)
    write(home / "cameras" / "uk.json.tmp", 5)
    write(home / "cameras" / "notes.txt", 7)                   # not a camera list
    write(home / "markets" / "history" / "brent.json", 4)
    write(home / "bin" / "pmtiles.exe", 6)
    elsewhere = tmp_path / "elsewhere"
    write(elsewhere / "more.pmtiles", 300)
    junction(home / "packs" / "linked", elsewhere)
    try:
        client = await start(source="none")
        status, body, text = await answer(await client.get("/api/storage", headers=page(client, write=False)))
    finally:
        remove_link(home / "packs" / "linked")
    assert status == 200 and str(home) not in text and str(tmp_path) not in text
    assert body["folder"] == "the folder named by MAATS_HOME"
    assert body["memory_only"] == ["news", "windy squares", "photos", "market figures"]
    parts = {part["id"]: part for part in body["parts"]}
    assert list(parts) == ["packs", "places", "camera-lists", "market-history", "weather-maps", "country-facts",
                          "advisories", "favourites", "tools"]
    assert (parts["packs"]["bytes"], parts["packs"]["files"]) == (1324, 3)     # through the junction too
    assert (parts["places"]["bytes"], parts["places"]["waiting"]) == (50, False)
    assert (parts["camera-lists"]["bytes"], parts["camera-lists"]["files"]) == (15, 2)
    assert (parts["market-history"]["bytes"], parts["tools"]["bytes"]) == (4, 6)
    assert [part["clear"] for part in body["parts"]] == [False, False, True, False, False, False, False, True, False]
    assert parts["camera-lists"]["note"] == "Fetched again, at most once a day, when Cameras is on."
    write(home / "places" / "places-new.sqlite", 9)
    body = await (await client.get("/api/storage", headers=page(client, write=False))).json()
    assert body["parts"][1]["waiting"] is True


async def test_storage_with_nothing_there_and_the_folder_words(start, home, monkeypatch):
    client = await start(source="none")
    body = await (await client.get("/api/storage", headers=page(client, write=False))).json()
    assert all(part["bytes"] == 0 and part["files"] == 0 for part in body["parts"])
    from engine.storage import folder_words
    monkeypatch.delenv("MAATS_HOME")
    assert folder_words() == "%LOCALAPPDATA%\\MAATS"


async def test_clearing_removes_only_the_camera_lists(start, home, tmp_path):
    write(home / "cameras" / "fi.json", 10)
    write(home / "cameras" / "uk.json.tmp", 5)
    write(home / "cameras" / "notes.txt", 7)
    write(home / "cameras" / "sub" / "deep.json", 3)
    write(home / "packs" / "world.json", 2)
    outside = tmp_path / "outside"
    write(outside / "precious.json", 11)
    junction(home / "cameras" / "trap.json", outside)          # a junction named like a list
    try:
        client = await start(source="fake")
        await client.post("/api/layers", json={"cameras": True})
        status, body, _ = await answer(await client.post("/api/storage/clear", json={"what": "camera-lists"},
                                                         headers=page(client)))
        assert (status, body) == (409, {"error": "Switch Cameras off first"})
        assert (home / "cameras" / "fi.json").exists()
        await client.post("/api/layers", json={"cameras": False})
        for wrong in ({"what": "packs"}, {"what": "places"}, {}, {"what": "camera-lists", "also": 1}):
            status, body, _ = await answer(await client.post("/api/storage/clear", json=wrong,
                                                             headers=page(client)))
            assert (status, body) == (400, {"error": "only the camera lists, the favourites' positions and the map "
                                                     "cache can be cleared"}), wrong
        status, body, _ = await answer(await client.post("/api/storage/clear", json={"what": "camera-lists"},
                                                         headers=page(client)))
        assert status == 200 and body["parts"][2]["bytes"] == 0
        assert not (home / "cameras" / "fi.json").exists() and not (home / "cameras" / "uk.json.tmp").exists()
        for kept in ("cameras/notes.txt", "cameras/sub/deep.json", "packs/world.json"):
            assert (home / kept).exists(), kept
        assert (outside / "precious.json").read_bytes() == b"x" * 11
        assert (home / "cameras" / "trap.json").exists()        # the link itself stays too
    finally:
        remove_link(home / "cameras" / "trap.json")


async def test_a_camera_folder_that_is_a_junction_is_never_cleared_through(start, home, tmp_path):
    outside = tmp_path / "outside"
    write(outside / "precious.json", 11)
    junction(home / "cameras", outside)
    try:
        client = await start(source="fake")
        status, _, _ = await answer(await client.post("/api/storage/clear", json={"what": "camera-lists"},
                                                      headers=page(client)))
        assert status == 200
        assert (outside / "precious.json").exists()
    finally:
        remove_link(home / "cameras")


async def test_cleared_lists_are_fetched_again_next_time(start, home):
    client = await start(source="fake")
    engine = client.engine
    await client.post("/api/layers", json={"cameras": True})
    await engine.cameras.first_round()
    assert (home / "cameras" / "fake-cameras.json").exists()
    await client.post("/api/layers", json={"cameras": False})
    await client.post("/api/storage/clear", json={"what": "camera-lists"}, headers=page(client))
    assert not (home / "cameras" / "fake-cameras.json").exists()
    await client.post("/api/layers", json={"cameras": True})
    await engine.cameras.first_round()
    assert (home / "cameras" / "fake-cameras.json").exists()
    await client.post("/api/layers", json={"cameras": False})


# ------------------------------------------------------------- POST /api/open


async def test_the_two_new_forms_of_open(start, home):
    client = await start(source="none")
    opened, folders = [], []
    client.engine.open_in_browser = opened.append
    client.engine.open_folder = folders.append
    for link, address in (("windy-keys", "https://api.windy.com/keys"),
                          ("openwaters-token", "https://openwaters.io/ais/"),
                          ("project", app_module.PROJECT_URL)):
        assert (await client.post("/api/open", json={"link": link})).status == 204
        assert opened[-1] == address
    assert (await client.post("/api/open", json={"folder": "data"})).status == 204
    assert folders == [str(home)]
    for wrong in ({"link": "https://evil.example"}, {"folder": "C:\\Windows"}, {"folder": "data", "link": "project"},
                  {"link": 1}, {}):
        reply = await client.post("/api/open", json=wrong)
        assert reply.status == 400, wrong
        assert '{"folder": "data"}' in (await reply.json())["error"]
    assert len(opened) == 3 and len(folders) == 1

    def cannot(_path):
        raise OSError(f"cannot open {home}")
    client.engine.open_folder = cannot
    reply = await client.post("/api/open", json={"folder": "data"})
    assert reply.status == 500 and str(home) not in await reply.text()


# ------------------------------------------------------------- place lists


async def wait_for_job(client, timeout=90.0) -> tuple[dict, list[tuple[int, int]]]:
    seen = []
    async with asyncio.timeout(timeout):
        while True:
            body = await (await client.get("/api/places/download", headers=page(client, write=False))).json()
            job = body["job"]
            seen.append((job["step"], job["of"]))
            if job["state"] != "running":
                return job, seen
            await asyncio.sleep(0.1)


def lay_out_raw_files(home: Path, leave_out: str) -> None:
    """Every downloaded file already here and fresh, but one."""
    files = made_up_files()
    for path, content in files.items():
        if path == "wikidata":
            target = home / "places" / "raw" / "wikidata" / "locode.csv"
        else:
            target = home / "places" / "raw" / path
        if path == leave_out:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)


async def test_the_download_runs_the_tool_against_the_stand_in(start, home):
    stand_in = StandIn(made_up_files())
    try:
        lay_out_raw_files(home, leave_out="ourairports/regions.csv")
        client = await start(source="live")
        client.engine.places_base_url = stand_in.base
        assert (await (await client.get("/api/places/download", headers=page(client, write=False))).json()) == \
            {"job": None}
        status, body, _ = await answer(await client.post("/api/places/download", json={}, headers=page(client)))
        assert status == 202 and body["job"]["state"] == "running" and body["job"]["restart"] is False
        job, seen = await wait_for_job(client)
    finally:
        stand_in.close()
    assert job["state"] == "done", job
    assert job["line"] == "SUCCESS" and job["gaps"] is False and job["restart"] is True
    assert (job["step"], job["of"]) == (11, 11) and job["ended"] >= job["started"]
    assert all(of in (0, 11) for _, of in seen)
    # Only the missing file was fetched, from the stand-in; the lists were built.
    gets = [request for request in stand_in.requests if request[0] == "GET"]
    assert [request[1] for request in gets] == ["ourairports/regions.csv"]
    assert (home / "places" / "places.sqlite").is_file()


async def test_a_failed_download_says_the_tools_own_sentence(start, home):
    tool = load_tool()
    client = await start(source="live")
    client.engine.places_base_url = "http://127.0.0.1:9/"
    with tool.Lock(home / "places"):                # as if the tool were already running by hand
        await client.post("/api/places/download", json={}, headers=page(client))
        job, _ = await wait_for_job(client)
    assert job["state"] == "failed" and job["restart"] is False
    assert job["line"] == "FAILED: the tool is already running (another window?); let it finish, then try again"


async def test_one_job_at_a_time_and_the_made_up_one(start, home):
    client = await start(source="fake")
    status, body, _ = await answer(await client.post("/api/places/download", json={}, headers=page(client)))
    assert status == 202 and body["job"]["of"] == 4
    status, body, _ = await answer(await client.post("/api/places/download", json={}, headers=page(client)))
    assert (status, body) == (409, {"error": "The place lists are already being downloaded"})
    job, seen = await wait_for_job(client)
    assert job["state"] == "done" and job["line"] == FAKE_LINE and job["restart"] is True
    assert (job["step"], job["of"]) == (4, 4) and len({step for step, _ in seen}) > 1
    assert not (home / "places").exists()                       # nothing was written
    # Done: another may start.
    assert (await client.post("/api/places/download", json={}, headers=page(client))).status == 202
    none = await start(source="none")
    status, body, _ = await answer(await none.post("/api/places/download", json={}, headers=page(none)))
    assert (status, body) == (409, {"error": "Nothing is downloaded with --source none"})


async def test_a_running_tool_is_ended_when_the_engine_closes(home):
    from engine.placejob import PlaceJob
    jobs = PlaceJobs(home, "live")

    async def sleeper(job: PlaceJob):
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-c", "import time; print('@progress 1 10 Waiting', flush=True); time.sleep(60)",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
        jobs._process = process
        try:
            while line := await process.stdout.readline():
                job.hear(line.decode())
            await process.wait()
        except asyncio.CancelledError:
            await jobs._end(process)
            job.finish(False)
            raise
    jobs.job = PlaceJob(jobs.scrub)
    jobs._task = asyncio.get_running_loop().create_task(sleeper(jobs.job))
    await until(lambda: jobs.job.step == 1)
    process = jobs._process
    await jobs.stop()
    assert process.returncode is not None and jobs.job.state == "failed"


def test_a_line_of_the_tool_never_shows_the_data_folder_or_a_key(home):
    keys = Keys({"windy_webcams": WINDY_A})
    jobs = PlaceJobs(home, "live", redact=keys.redact)
    assert jobs.scrub(f"Place lists folder: {home / 'places'}") == \
        "Place lists folder: the MAATS_HOME folder\\places"
    assert jobs.scrub(f"failed ({home.as_posix()}/x)") == "failed (the MAATS_HOME folder/x)"
    assert jobs.scrub(f"odd {WINDY_A}") == f"odd {HIDDEN}"
    long = jobs.scrub("y" * 500)
    assert len(long) == 200 and long.endswith("…")
    from engine.placejob import PlaceJob
    job = PlaceJob(jobs.scrub)
    for line in ("Place lists folder: " + str(home / "places"), "@progress 3 10 GeoNames cities1000.zip",
                 "  GeoNames cities1000.zip: 10.6 MB", "", "SUCCESS, with gaps: run the tool again later"):
        job.hear(line)
    assert (job.step, job.of, job.gaps) == (3, 10, True)
    assert job.line == "SUCCESS, with gaps: run the tool again later"


def test_the_tool_prints_its_progress_only_when_asked(home, capsys, monkeypatch):
    tool = load_tool()
    for name in ("GAP_SECONDS", "PART_GAP_SECONDS"):
        monkeypatch.setattr(tool, name, 0.0)
    lay_out_raw_files(home, leave_out="nothing")
    nowhere = ["--base-url", "http://127.0.0.1:9/"]        # were anything asked, it would go nowhere
    assert tool.main(["--progress", *nowhere]) == 0         # everything is here: nobody is asked
    lines = [line for line in capsys.readouterr().out.splitlines() if line.startswith("@progress")]
    assert lines == [f"@progress {step} 11 {words}" for step, words in enumerate([
        "GeoNames cities1000.zip", "GeoNames countryInfo.txt", "GeoNames admin1CodesASCII.txt",
        "OurAirports airports.csv", "OurAirports regions.csv", "OurAirports runways.csv",
        "Natural Earth ne_10m_ports.geojson",
        "Natural Earth ne_50m_admin_0_countries.geojson", "Natural Earth ne_10m_geography_marine_polys.geojson",
        "Wikidata port codes", "Building places.sqlite"])]
    assert tool.main(nowhere) == 0
    assert "@progress" not in capsys.readouterr().out
    with pytest.raises(SystemExit):
        tool.main(["list", "--progress"])


# ------------------------------------------------------------- sound is gone


async def test_sound_is_no_longer_a_setting(start, home):
    (home / "settings.json").write_text(json.dumps({"sound": False, "units": "imperial"}), encoding="utf-8")
    client = await start(source="none")
    state = await (await client.get("/api/state")).json()
    assert "sound" not in state["settings"] and state["settings"]["units"] == "imperial"
    status, body, _ = await answer(await client.put("/api/settings", json={"sound": True}))
    assert (status, body) == (400, {"error": "unknown setting: sound"})
    assert (await client.put("/api/settings", json={"units": "metric"})).status == 200
    assert "sound" not in stored(home, "settings.json")          # dropped at the next save
    assert stored(home, "settings.json") == {**ALL_SETTINGS}


async def test_nothing_of_a_key_reaches_a_window_message(start, home):
    """The status entries and the websocket, while a key is saved and removed."""
    client = await start(source="fake")
    ws = await open_ws(client)
    await next_message(ws, "status")
    await client.put("/api/keys/windy_webcams", json={"value": WINDY_A}, headers=page(client))
    await client.post("/api/layers", json={"cameras": True})
    message = await next_message(ws, "status")
    assert WINDY_A not in json.dumps(message)
    await client.delete("/api/keys/windy_webcams", headers=page(client))
    await client.post("/api/layers", json={"cameras": False})
    message = await next_message(ws, "status")
    assert WINDY_A not in json.dumps(message)
    await ws.close()
    assert TOKEN                                          # the engine's own token is not a user key


# ------------------------------------------- found in review: the fixes


def read_only(path: Path, on: bool) -> None:
    os.chmod(path, stat.S_IREAD if on else stat.S_IREAD | stat.S_IWRITE)


async def test_a_settings_file_that_cannot_be_written_never_stops_the_start(start, home, caplog):
    """Read-only, or held for a moment by another program: the token is copied
    to keys.json all the same, the copy in settings.json is left (unused),
    and the app starts, this time and every time after."""
    caplog.set_level(logging.DEBUG)
    settings_file(home, openwaters_token=OW_GOOD)
    path = home / "settings.json"
    before = path.read_bytes()
    read_only(path, True)
    try:
        client = await start(source="live")
        assert stored(home, "keys.json") == {"openwaters_token": OW_GOOD}
        assert path.read_bytes() == before
        assert feed_of(client.engine)._token == OW_GOOD
        assert not list(home.glob("*.tmp"))                         # no draft left behind
        assert OW_GOOD not in caplog.text and "could not be changed" in caplog.text
        # The next start finds the token in both files: it starts all the same.
        client = await start(source="live")
        assert feed_of(client.engine)._token == OW_GOOD
        # Removing the token is refused whole: the copy left in settings.json
        # would bring it back at the next start.
        status, body, text = await answer(await client.delete("/api/keys/openwaters_token", headers=page(client)))
        assert status == 500 and body == {"error": app_module.SAID_TOKEN_STAYS} and OW_GOOD not in text
        assert stored(home, "keys.json") == {"openwaters_token": OW_GOOD}
        assert client.engine.keys.has("openwaters_token")
        # A setting that cannot be saved is not changed in memory either, and says so in plain words.
        status, body, _ = await answer(await client.put("/api/settings", json={"units": "imperial"}))
        assert status == 500 and body == {"error": app_module.SAID_SETTINGS_UNWRITABLE}
        assert (await (await client.get("/api/state")).json())["settings"]["units"] == "metric"
        assert path.read_bytes() == before and not list(home.glob("*.tmp"))
    finally:
        read_only(path, False)
    # Writable again: the removal goes through, and takes the copy out of settings.json too.
    status, _body, _ = await answer(await client.delete("/api/keys/openwaters_token", headers=page(client)))
    assert status == 200
    assert "openwaters_token" not in stored(home, "settings.json")
    assert stored(home, "keys.json") == {}


def test_drop_private_answers_false_and_changes_nothing_when_it_cannot_write(home):
    from engine.config import Settings
    settings_file(home, openwaters_token=OW_GOOD)
    path = home / "settings.json"
    read_only(path, True)
    try:
        settings = Settings(path)
        assert settings.drop_private("openwaters_token") is False
        assert settings.private("openwaters_token") == OW_GOOD          # memory and file still agree
        assert not list(home.glob("*.tmp"))
    finally:
        read_only(path, False)
    assert settings.drop_private("openwaters_token") is True
    assert "openwaters_token" not in stored(home, "settings.json")
    assert settings.drop_private("openwaters_token") is True            # nothing to drop


def test_a_blanked_value_never_breaks_the_json_or_its_names():
    keys = Keys()
    for odd in ('{"version":', '"layers":{', "accepted", WINDY_A):
        keys.watch(odd)
    message = {"version": "1", "layers": {"ships": True}, "test": {"result": "refused"},
               "note": f"a {WINDY_A} b", "list": [WINDY_A, 12345678, None], WINDY_A: "a name"}
    text = keys.redact_json(message, app_module._compact)
    assert json.loads(text) == {"version": "1", "layers": {"ships": True}, "test": {"result": "refused"},
                                "note": f"a {HIDDEN} b", "list": [HIDDEN, 12345678, None], HIDDEN: "a name"}
    # A message with no key in it is written once, exactly as it is.
    plain = {"t": "status", "sources": [{"id": "fake", "state": "live"}]}
    assert keys.redact_json(plain, app_module._compact) == app_module._compact(plain)
    # A key with a quote in it is found in every value all the same.
    quoted = Keys({"windy_webcams": 'MADEUP"quote\\slash1'})
    text = quoted.redact_json({"said": 'x MADEUP"quote\\slash1 y'}, app_module._compact)
    assert json.loads(text) == {"said": f"x {HIDDEN} y"} and "MADEUP" not in text


def test_only_the_shape_of_a_key_is_remembered_and_never_without_end():
    keys = Keys()
    for value in ("short", "with a space 1234", "x" * 1025, 12345678, None):
        keys.watch(value)
    assert keys._needles == ((), ())
    values = [f"MADEUP-watched-{n:04d}" for n in range(keys_module.WATCH_MOST + 8)]
    for value in values:
        keys.watch(value)
    assert keys.redact(values[0]) == values[0]                      # the oldest forgotten
    assert keys.redact(values[-1]) == HIDDEN
    assert sum(keys.redact(value) == HIDDEN for value in values) == keys_module.WATCH_MOST
    # Keys in use are never forgotten; removed ones are kept up to a limit.
    keys.set("windy_webcams", WINDY_A)
    for n in range(keys_module.RETIRED_MOST + 5):
        keys.set("windy_webcams", f"MADEUP-replaced-{n:04d}")
    for value in values:
        keys.watch(value)
    assert keys.redact(WINDY_A) == WINDY_A                          # retired long ago, forgotten
    assert keys.redact(f"MADEUP-replaced-{keys_module.RETIRED_MOST + 4:04d}") == HIDDEN
    assert len(keys._needles[0]) <= 1 + keys_module.WATCH_MOST + keys_module.RETIRED_MOST


async def test_a_value_refused_before_it_goes_anywhere_is_not_remembered(start):
    client = await start(source="fake")
    engine = client.engine
    structure = '{"version":'
    # An unknown name, a key that cannot be saved here, a test too soon: none of them is remembered.
    assert (await client.put("/api/keys/nope", json={"value": structure}, headers=page(client))).status == 400
    assert (await client.post("/api/keys/nope/test", json={"value": "accepted"}, headers=page(client))).status == 400
    assert (await client.put("/api/keys/windy_map_forecast", json={"value": "openwaters"},
                             headers=page(client))).status == 400
    assert (await client.post("/api/keys/openwaters_token/test", json={"value": OW_BAD},
                              headers=page(client))).status == 200
    assert (await client.post("/api/keys/openwaters_token/test", json={"value": "digitraffic"},
                              headers=page(client))).status == 429
    for value in (structure, "accepted", "openwaters", "digitraffic"):
        assert engine.keys.redact(value) == value
    assert engine.keys.redact(OW_BAD) == HIDDEN                     # it was sent to a service
    state = await (await client.get("/api/state")).json()
    assert state["version"]
    # A value that was sent to a service and happens to be a piece of the JSON breaks nothing.
    engine._tested_at.clear()
    status, body, _ = await answer(await client.post(
        "/api/keys/windy_webcams/test", json={"value": '"layers":{'}, headers=page(client)))
    assert status == 200 and body["test"]["result"] == "refused"
    state = await (await client.get("/api/state")).json()
    assert state["version"] and isinstance(state["layers"], dict)
    ws = await open_ws(client)
    await next_message(ws, "status")
    await ws.close()


async def test_test_then_test_and_save_of_the_same_token_is_not_held_up(start, monkeypatch):
    client = await start(source="fake")
    engine = client.engine
    asked = []
    real = keytest_module.ask_fake

    async def counting(key):
        asked.append(key)
        return await real(key)
    monkeypatch.setattr(keytest_module, "ask_fake", counting)
    status, body, _ = await answer(await client.post(
        "/api/keys/openwaters_token/test", json={"value": OW_GOOD}, headers=page(client)))
    assert status == 200 and body["test"]["result"] == "accepted"
    # The very token, at once: saved without asking Open Waters again.
    status, body, text = await answer(await client.put(
        "/api/keys/openwaters_token", json={"value": f" {OW_GOOD} "}, headers=page(client)))
    assert status == 200 and body["saved"] is True and body["test"]["result"] == "accepted"
    assert OW_GOOD not in text and asked == [OW_GOOD]
    assert stored(engine.home, "keys.json") == {"openwaters_token": OW_GOOD}
    # Used once: a second save, or another token, waits its 30 s as before.
    assert (await client.put("/api/keys/openwaters_token", json={"value": OW_GOOD},
                             headers=page(client))).status == 429
    engine._tested_at.clear()
    assert (await client.post("/api/keys/openwaters_token/test", json={"value": OW_OTHER},
                              headers=page(client))).status == 200
    assert (await client.put("/api/keys/openwaters_token", json={"value": OW_GOOD},
                             headers=page(client))).status == 429
    # A refused test leaves nothing to save without asking.
    engine._tested_at.clear()
    assert (await client.post("/api/keys/openwaters_token/test", json={"value": OW_BAD},
                              headers=page(client))).status == 200
    assert (await client.put("/api/keys/openwaters_token", json={"value": OW_BAD},
                             headers=page(client))).status == 429
    # Nor does an accepted test that is more than 30 s old.
    engine._tested_at.clear()
    assert (await client.post("/api/keys/openwaters_token/test", json={"value": OW_OTHER},
                              headers=page(client))).status == 200
    engine._accepted = {name: (seen, when - 31) for name, (seen, when) in engine._accepted.items()}
    assert (await client.put("/api/keys/openwaters_token", json={"value": OW_OTHER},
                             headers=page(client))).status == 429
    assert stored(engine.home, "keys.json") == {"openwaters_token": OW_GOOD}
    # The engine keeps a salted hash of the token only, never the token.
    assert all(OW_OTHER.encode() not in seen for seen, _ in engine._accepted.values())


async def test_open_waters_own_reason_is_told_in_the_engines_words(start, services, caplog):
    """Open Waters names its reason ("invalid token", seen 3 Dec 2026): the panel says that,
    in the engine's own fixed words, never the service's words and never the token."""
    client = await live(start, services)
    invalid, busy = "MADEUP-invalidtok-0123456789abcd", "MADEUP-busytok-0123456789abcdef"
    status, body, text = await answer(await client.post(
        "/api/keys/openwaters_token/test", json={"value": invalid}, headers=page(client)))
    assert status == 200 and body["test"]["result"] == "refused"
    assert body["said"] == keytest_module.OPENWATERS_INVALID and invalid not in text
    client.engine._tested_at.clear()
    status, body, text = await answer(await client.put(
        "/api/keys/openwaters_token", json={"value": busy}, headers=page(client)))
    assert status == 200 and body["saved"] is False and body["test"]["result"] == "refused"
    assert body["said"] == "Not saved: " + keytest_module.OPENWATERS_BUSY + " Ships carry on as before."
    assert busy not in text and invalid not in caplog.text and busy not in caplog.text


def test_a_long_token_fits():
    """Open Waters' personal tokens are over 300 characters (one seen on 3 Dec 2026 was 319):
    the box once stopped at 256 and cut them, so Open Waters called them invalid."""
    made_up = "ak1." + "A" * 228 + "." + "B" * 86
    assert len(made_up) == 319 and keys_module._KEY_SHAPE.fullmatch(made_up)
    assert keys_module._KEY_SHAPE.fullmatch("x" * 1024) and not keys_module._KEY_SHAPE.fullmatch("x" * 1025)


def test_open_waters_reasons_map_to_fixed_sentences():
    reason = keytest_module.openwaters_reason
    assert reason("invalid token") == keytest_module.OPENWATERS_INVALID
    assert reason("Too many connections") == keytest_module.OPENWATERS_BUSY
    assert reason("bad token") is None and reason(None) is None and reason(1008) is None


async def test_a_welcome_as_a_visitor_without_a_token_is_not_accepted(start, services):
    client = await live(start, services)
    status, body, _ = await answer(await client.post(
        "/api/keys/openwaters_token/test", json={"value": "MADEUP-anonymous-token-01234567"}, headers=page(client)))
    assert status == 200 and body["test"]["result"] == "refused" and body["said"] == OW_SAID_VISITOR


async def test_a_tool_line_too_long_to_read_ends_the_job_as_failed(home, tmp_path, monkeypatch):
    from engine import placejob
    tool = tmp_path / "long_line_tool.py"
    tool.write_text("import sys, time\nsys.stdout.write('@progress 1 10 ' + 'y' * 70000 + '\\n')\n"
                    "sys.stdout.flush()\ntime.sleep(60)\n", encoding="utf-8")
    monkeypatch.setattr(placejob, "TOOL", tool)
    made = []
    real = asyncio.create_subprocess_exec

    async def spy(*args, **kwargs):
        made.append(await real(*args, **kwargs))
        return made[-1]
    monkeypatch.setattr(placejob.asyncio, "create_subprocess_exec", spy)
    jobs = PlaceJobs(home, "live")
    job = jobs.start()
    async with asyncio.timeout(30):
        while job.state == "running":
            await asyncio.sleep(0.05)
    assert job.state == "failed" and job.line == "FAILED: the place-list tool stopped."
    assert jobs.running is False and jobs._process is None
    assert len(made) == 1 and made[0].returncode is not None        # the tool was ended, not left running
    await jobs.stop()


async def test_the_older_routes_answer_through_the_redaction_and_cut_long_names(start):
    client = await start(source="fake")
    await client.put("/api/keys/windy_webcams", json={"value": WINDY_A}, headers=page(client))
    for path, method in (("/api/settings", "put"), ("/api/layers", "post")):
        status, body, text = await answer(await getattr(client, method)(path, json={WINDY_A: True}))
        assert status == 400 and WINDY_A not in text and HIDDEN in body["error"], path
        status, body, _ = await answer(await getattr(client, method)(path, json={"x" * 500: True}))
        assert status == 400 and body["error"].endswith(": " + "x" * 40), path
    status, body, _ = await answer(await client.post("/api/layers", json={"ships": True}))
    assert status == 200 and body["ships"] is True
