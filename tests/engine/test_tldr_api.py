"""TL;DR in a news item through the engine's own routes, with the made-up news
and the made-up pages of --source fake (docs/ARCHITECTURE.md, "TL;DR in a
news item"): the answers and their shape, what is refused, the test route,
the settings, and that nothing of a page or a TL;DR is ever written to disk,
logged, or sent in any other answer or message.

No network: the made-up pages are served by the engine itself (FakeWeb) and
the local AI is a small fake Ollama started by the test. Every word is made up.
"""

import asyncio
import logging
import logging.handlers

import pytest
from aiohttp import web

import engine.news.tldr.ollama as ollama_module
import engine.news.tldr.service as service_module
from conftest import next_message, open_ws

B1, B3, D5 = (f"n:fake-alerts:0000000000{ending}" for ending in ("b1", "b3", "d5"))
A1, B2, C1 = "n:fake-press:0000000000a1", "n:fake-alerts:0000000000b2", "n:fake-chokepoints:0000000000c1"
ANSWER_KEYS = {"id", "state", "step", "since", "kind", "from", "text", "model", "publisher", "credit", "reason"}


class FakeOllama:
    def __init__(self):
        self.answer = "Zorblat summary of the made-up notice. It has two sentences."
        self.asked = []
        self.fail = False

    async def tags(self, request):
        self.asked.append("/api/tags")
        return web.json_response({"models": [{"name": "custom-helper:latest", "size": 100_000_000},
                                             {"name": "qwen2.5:3b", "size": 1_900_000_000}]})

    async def generate(self, request):
        body = await request.json()
        self.asked.append(("/api/generate", body))
        return web.json_response({"model": body["model"], "response": self.answer, "done": True})

    async def anything(self, request):
        self.asked.append(request.path)
        return web.json_response({})


@pytest.fixture
async def fake_ollama(aiohttp_server):
    fake = FakeOllama()
    app = web.Application()
    app.router.add_get("/api/tags", fake.tags)
    app.router.add_post("/api/generate", fake.generate)
    app.router.add_route("*", "/{tail:.*}", fake.anything)
    server = await aiohttp_server(app)
    fake.base = f"http://127.0.0.1:{server.port}"
    return fake


async def news_on(client):
    answer = await client.post("/api/layers", json={"news": True})
    assert answer.status == 200


async def tldr(client, item_id, method="get"):
    answer = await getattr(client, method)(f"/api/news/{item_id}/tldr")
    assert answer.headers.get("Cache-Control") == "no-store", (item_id, answer.status)
    return answer.status, await answer.json()


async def finished(client, item_id, seconds=10.0):
    status, answer = await tldr(client, item_id, "post")
    assert status == 200, answer
    async with asyncio.timeout(seconds):
        while answer["state"] == "working":
            await asyncio.sleep(0.05)
            status, answer = await tldr(client, item_id)
            assert status == 200, answer
    assert set(answer) == ANSWER_KEYS
    return answer


async def use_test_route(client, body):
    answer = await client.post("/api/test/tldr", json=body)
    assert answer.headers.get("Cache-Control") == "no-store"
    return answer.status, await answer.json()


# ------------------------------------------------------------ t. routes

async def test_the_routes_and_what_they_refuse(start):
    client = await start(source="fake")
    # The layer off: nothing held.
    status, _ = await tldr(client, B1, "post")
    assert status == 404
    await news_on(client)
    for item_id, offered in ((B1, "held"), (B3, "page"), (D5, "page"), (A1, None), (B2, None), (C1, None)):
        answer = await client.get(f"/api/news/{item_id}")
        assert (await answer.json())["tldr"] == offered, item_id
    for method in ("get", "post"):
        status, _ = await tldr(client, "not-an-id", method)
        assert status == 400
        status, _ = await tldr(client, "n:fake-alerts:00000000ffff", method)
        assert status == 404
        status, said = await tldr(client, A1, method)
        assert (status, said["reason"]) == (409, "not-allowed")
    status, answer = await tldr(client, B1, "post")
    assert status == 200 and set(answer) == ANSWER_KEYS and answer["state"] == "working"
    cancelled = await client.post(f"/api/news/{B1}/tldr/cancel")
    assert cancelled.status == 204 and cancelled.headers.get("Cache-Control") == "no-store"
    assert (await client.post("/api/news/bad/tldr/cancel")).status == 400
    models = await client.get("/api/tldr/models")
    assert models.headers.get("Cache-Control") == "no-store"
    assert await models.json() == {"ollama": "absent", "automatic": None, "models": [], "sources": ["Test alerts"]}
    # tldr_on switched off after a job ended: 409 "off", for both.
    await finished(client, B3)
    assert (await client.put("/api/settings", json={"tldr_on": False})).status == 200
    for method in ("get", "post"):
        status, said = await tldr(client, B3, method)
        assert (status, said["reason"]) == (409, "off")
    assert (await (await client.get(f"/api/news/{B3}")).json())["tldr"] is None
    assert len(client.engine.tldr._cache) == 0
    for bad in ({"tldr_on": "yes"}, {"tldr_ai": 1}, {"tldr_model": "bad name!"}, {"tldr_model": "x" * 101},
                {"tldr_model": None}):
        assert (await client.put("/api/settings", json=bad)).status == 400, bad
    for good in ({"tldr_on": True}, {"tldr_ai": False}, {"tldr_model": "qwen2.5:3b"}, {"tldr_model": ""},
                 {"tldr_ai": True}):
        assert (await client.put("/api/settings", json=good)).status == 200, good


async def test_the_test_route_takes_only_a_loopback_address(start):
    client = await start(source="fake")
    for bad in ("http://10.0.0.1:1", "https://127.0.0.1:1", "http://127.0.0.1:1/x", "http://example.com:1",
                "127.0.0.1:11434", "http://127.0.0.1", "http://127.0.0.1.nip.io:1", "http://127.0.0.1:1@example.com",
                "http://user@127.0.0.1:1", "http://localhost.example.com:1", "http://2130706433:1",
                "http://0x7f000001:1", "http://127.0.0.1:1?x=1", "http://127.0.0.1:1#x", "http://127.0.0.1:99999", 5):
        status, _ = await use_test_route(client, {"ollama": bad})
        assert status == 400, bad
    for bad in ({}, {"forget": False}, {"other": 1}):
        status, _ = await use_test_route(client, bad)
        assert status == 400, bad
    status, said = await use_test_route(client, {"ollama": "http://127.0.0.1:1"})
    assert (status, said) == (200, {"ollama": "http://127.0.0.1:1"})
    status, said = await use_test_route(client, {"ollama": None, "forget": True})
    assert (status, said) == (200, {"ollama": None})
    none = await start(source="none")
    assert (await none.post("/api/test/tldr", json={"forget": True})).status in (404, 405)


async def test_source_none_never_asks_any_ollama(start, aiohttp_server, monkeypatch):
    seen = []

    async def record(request):
        seen.append(request.path)
        return web.json_response({"models": []})

    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", record)
    guard = await aiohttp_server(app)
    monkeypatch.setattr(ollama_module, "DEFAULT_ADDRESS", f"http://127.0.0.1:{guard.port}")
    monkeypatch.setenv("OLLAMA_HOST", f"127.0.0.1:{guard.port}")
    client = await start(source="none")
    answer = await client.get("/api/tldr/models")
    assert await answer.json() == {"ollama": "absent", "automatic": None, "models": [], "sources": []}
    assert seen == []
    # Fake, without the test route: no request either (it never uses OLLAMA_HOST or the usual address).
    fake = await start(source="fake")
    await news_on(fake)
    assert (await (await fake.get("/api/tldr/models")).json())["ollama"] == "absent"
    await finished(fake, B3)
    assert seen == []


async def test_the_models_are_asked_fresh_each_time(start, fake_ollama):
    client = await start(source="fake")
    await use_test_route(client, {"ollama": fake_ollama.base})
    for _ in range(2):
        answer = await (await client.get("/api/tldr/models")).json()
        assert answer["ollama"] == "running" and answer["automatic"] == "qwen2.5:3b"
        assert [model["name"] for model in answer["models"]] == ["custom-helper:latest", "qwen2.5:3b"]
    assert fake_ollama.asked.count("/api/tags") == 2
    # A job keeps the list a short while; "forget" drops it.
    await news_on(client)
    await finished(client, B1)
    tags = fake_ollama.asked.count("/api/tags")
    await use_test_route(client, {"forget": True})
    await finished(client, B1)
    assert fake_ollama.asked.count("/api/tags") == tags + 1


# ------------------------------------------------------------ u. the made-up pages

async def test_the_made_up_notices(start, fake_ollama):
    client = await start(source="fake")
    await news_on(client)
    web_asked = client.engine.tldr.reader.transport.asked
    # No Ollama: b1 (246 characters, shown below the block) has nothing to add.
    b1 = await finished(client, B1)
    assert (b1["state"], b1["kind"], b1["text"], b1["from"]) == ("done", None, None, "held")
    b3 = await finished(client, B3)
    assert (b3["state"], b3["kind"], b3["from"], b3["reason"]) == ("done", "extract", "page", "ollama-absent")
    assert b3["text"].startswith("This is made-up test data.") and len(b3["text"]) <= 350
    for word in ("Flumberton", "Press office", "@", "Wobbleton"):
        assert word not in b3["text"]
    assert web_asked == ["/robots.txt", "/alert/b3"]
    d5 = await finished(client, D5)
    assert (d5["state"], d5["reason"], d5["text"]) == ("failed", "robots", None)
    assert "/alert/d5" not in web_asked
    # With the fake Ollama: a summary, from the page already read.
    await use_test_route(client, {"ollama": fake_ollama.base, "forget": True})
    b3 = await finished(client, B3)
    assert (b3["kind"], b3["model"], b3["text"]) == ("ai", "qwen2.5:3b", fake_ollama.answer)
    prompt = fake_ollama.asked[-1][1]["prompt"]
    assert "Quibblewick" in prompt and "Flumberton" not in prompt and "Press office" not in prompt
    b1 = await finished(client, B1)
    assert (b1["kind"], b1["from"]) == ("ai", "held")
    # "Use a local AI" off: b1 gets no TL;DR at all; b3 the opening lines, with no new page read.
    reads = len(web_asked)
    assert (await client.put("/api/settings", json={"tldr_ai": False})).status == 200
    assert (await (await client.get(f"/api/news/{B1}")).json())["tldr"] is None
    b3 = await finished(client, B3)
    assert (b3["kind"], b3["reason"]) == ("extract", None)
    assert len(web_asked) <= reads + 2


# ------------------------------------------------------------ s. never kept, never logged, never sent

async def test_nothing_of_a_tldr_is_written_logged_or_sent(start, fake_ollama, home, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    log_file = home / "logs" / "maats.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(log_file, encoding="utf-8")
    handler.setLevel(logging.DEBUG)
    root = logging.getLogger()
    root.addHandler(handler)
    try:
        client = await start(source="fake")
        await news_on(client)
        ws = await open_ws(client)
        await use_test_route(client, {"ollama": fake_ollama.base})
        assert (await finished(client, B1))["text"].startswith("Zorblat")
        assert (await finished(client, B3))["text"].startswith("Zorblat")
        sent = [await (await client.get(path)).text() for path in ("/api/state", "/api/news", f"/api/news/{B3}",
                                                                   f"/api/news/{B1}")]
        sent.append(str(await next_message(ws, "news")))
        await ws.close()
        # An unexpected error inside a job, and inside the AI call: "failed", and no words anywhere.
        await use_test_route(client, {"forget": True})

        def broken(*args, **kwargs):
            raise ValueError("Quibblewick Zorblat")

        monkeypatch.setattr("engine.news.tldr.extract.body_text", broken)
        b3 = await finished(client, B3)
        assert (b3["state"], b3["reason"]) == ("failed", "failed")

        async def summarise(*args, **kwargs):
            raise RuntimeError("Zorblat")

        monkeypatch.setattr(client.engine.tldr.ollama, "summarise", summarise)
        monkeypatch.setattr(service_module, "EXTRACT_HELD_MIN", 100)
        await use_test_route(client, {"forget": True})
        b1 = await finished(client, B1)
        assert (b1["state"], b1["reason"]) == ("failed", "failed")
        await client.close()
    finally:
        root.removeHandler(handler)
        handler.close()
    files = b"".join(path.read_bytes() for path in home.rglob("*") if path.is_file())
    assert log_file.exists()
    for word in (b"Zorblat", b"Quibblewick"):
        assert word not in files
        assert all(word.decode() not in text for text in sent)
    for record in caplog.records:
        assert "Zorblat" not in record.getMessage() and "Quibblewick" not in record.getMessage()
        assert record.exc_info is None or "Zorblat" not in str(record.exc_info[1])
    assert "never retrieved" not in caplog.text
