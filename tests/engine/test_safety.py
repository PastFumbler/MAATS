"""The safety rules of the local server: token, cookie, Origin, no path escapes."""

import asyncio

import pytest

from conftest import TOKEN, layers, next_message, open_ws

SECRET = "this must never be served"
UPGRADE = {"Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Version": "13",
           "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="}


async def test_everything_needs_the_cookie(start):
    client = await start(signed_in=False)
    for path in ("/", "/api/state", "/assets/app.js", "/packs/world.pmtiles", "/ws",
                 "/api/object/s:1", "/no-such-route"):
        reply = await client.get(path)
        assert reply.status == 401, path
    assert (await client.post("/api/layers", json={"ships": True})).status == 401
    assert (await client.put("/api/settings", json={"units": "nautical"})).status == 401


async def test_wrong_token_is_refused_and_sets_no_cookie(start):
    client = await start(signed_in=False)
    reply = await client.get("/?token=wrong")
    assert reply.status == 401
    assert "Set-Cookie" not in reply.headers
    assert (await client.get("/api/state")).status == 401


async def test_right_token_sets_the_cookie_and_serves_the_page(start):
    client = await start(signed_in=False)
    reply = await client.get(f"/?token={TOKEN}")
    assert reply.status == 200
    assert reply.content_type == "text/html"
    assert "<title>MAATS</title>" in await reply.text()
    cookie = reply.headers["Set-Cookie"]
    assert cookie.startswith(f"maats={TOKEN};")
    assert "HttpOnly" in cookie and "SameSite=Strict" in cookie
    # From now on the cookie is enough, for the page and for everything else.
    assert (await client.get("/")).status == 200
    assert (await client.get("/api/state")).status == 200
    script = await client.get("/assets/app.js")
    assert script.status == 200 and script.content_type == "text/javascript"


async def test_a_cookie_with_the_wrong_value_is_refused(start):
    client = await start(signed_in=False)
    reply = await client.get("/api/state", headers={"Cookie": "maats=guess"})
    assert reply.status == 401


async def test_missing_window_files_are_a_clean_404(start, tmp_path):
    client = await start(signed_in=False, dist=tmp_path / "not-built")
    reply = await client.get(f"/?token={TOKEN}")
    assert reply.status == 404
    assert "maats=" in reply.headers["Set-Cookie"]  # the API is still usable
    assert (await client.get("/assets/app.js")).status == 404
    assert (await client.get("/api/state")).status == 200


async def test_requests_that_name_another_site_are_refused_even_with_the_cookie(start):
    """The cookie is not the only lock: a request sent by some other web page
    names that page as its origin, and one that reached the port under
    another name carries that name as its host."""
    client = await start(source="fake")
    own = f"http://127.0.0.1:{client.port}"
    assert (await client.get("/api/state", headers={"Origin": own})).status == 200
    assert (await client.post("/api/layers", json={"ships": False}, headers={"Origin": own})).status == 200
    for origin in ("https://evil.example", "http://evil.example", f"http://localhost:{client.port}",
                   "http://127.0.0.1:1", f"https://127.0.0.1:{client.port}", "null"):
        refused = {"Origin": origin}
        assert (await client.get("/api/state", headers=refused)).status == 403, origin
        assert (await client.post("/api/layers", json={"cameras": True}, headers=refused)).status == 403, origin
        assert (await client.put("/api/settings", json={"cameras_on": []}, headers=refused)).status == 403, origin
        assert (await client.post("/api/open", json={"camera": "c:fake-cameras:00-3"},
                                  headers=refused)).status == 403, origin
        assert (await client.get(f"/?token={TOKEN}", headers=refused)).status == 403, origin
    for host in ("evil.example", f"localhost:{client.port}", f"evil.example:{client.port}", "127.0.0.1"):
        assert (await client.get("/api/state", headers={"Host": host})).status == 403, host
        assert (await client.post("/api/layers", json={"cameras": True}, headers={"Host": host})).status == 403, host
    state = await (await client.get("/api/state")).json()
    assert state["layers"]["cameras"] is False               # nothing was switched


async def test_websocket_refuses_other_origins(start):
    client = await start()
    for origin in ("http://evil.example", f"http://localhost:{client.port}",
                   "http://127.0.0.1:1", f"https://127.0.0.1:{client.port}", "null"):
        reply = await client.get("/ws", headers={"Origin": origin, **UPGRADE})
        assert reply.status == 403, origin
    assert (await client.get("/ws", headers=UPGRADE)).status == 403  # no Origin at all


async def test_websocket_accepts_its_own_origin_and_says_hello(start):
    client = await start()
    ws = await open_ws(client)
    hello = await next_message(ws, "hello")
    assert hello["v"] == 1 and isinstance(hello["now"], float)
    status = await next_message(ws, "status")
    assert status["layers"] == layers() and status["sources"] == []
    await ws.close()


ESCAPES = [
    "../settings.json", "%2e%2e/settings.json", "..%2fsettings.json", "..%5csettings.json",
    "assets/../../settings.json", "assets/%2e%2e/%2e%2e/settings.json",
    "assets%5c..%5c..%5csettings.json", "./../settings.json", "//settings.json",
    "..", "%2e%2e", "", "assets", "assets/",
    "C:%5cWindows%5cwin.ini", "C:/Windows/win.ini", "%5c%5clocalhost%5cc$%5cWindows%5cwin.ini",
    "/Windows/win.ini", "ok.json::$DATA",
]


async def raw_get(client, target):
    """GET with the address sent byte for byte as written, the way an attacker
    would; ordinary clients tidy "/a/../b" before sending. Returns (status, body)."""
    reader, writer = await asyncio.open_connection("127.0.0.1", client.port)
    writer.write(f"GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{client.port}\r\n"
                 f"Cookie: maats={TOKEN}\r\nConnection: close\r\n\r\n".encode())
    answer = (await reader.read()).decode("utf-8", "replace")
    writer.close()
    head, _, body = answer.partition("\r\n\r\n")
    return int(head.split()[1]), body


@pytest.mark.parametrize("base", ["/packs/", "/assets/"])
@pytest.mark.parametrize("escape", ESCAPES)
async def test_path_escapes_are_refused(start, home, dist, base, escape):
    (home / "settings.json").write_text(SECRET, encoding="utf-8")
    (dist.parent / "settings.json").write_text(SECRET, encoding="utf-8")
    for folder in (home / "packs", dist):
        (folder / "assets").mkdir(exist_ok=True)
        (folder / "ok.json").write_text("{}", encoding="utf-8")
    client = await start()
    status, body = await raw_get(client, base + escape)
    assert SECRET not in body
    # Refused; or the address simply means the page ("/packs/.." is "/"), which is no escape.
    assert status in (400, 404) or (status == 200 and "<title>MAATS</title>" in body)
    assert (await raw_get(client, base + "ok.json")) == (200, "{}")  # the folder itself works
