"""A stand-in of the MAATS server (docs/SERVER.md, api 1) on 127.0.0.1, for the engine's tests of
"Maps from your server". It answers index.json and tiles as the contract says, with switches for every
way a server can go wrong: a refused key (401), limits (429 with Retry-After), a broken server (500),
slow answers, a dropped connection, a tile too big, the wrong type, the wrong bytes, a new build, a
redirect, a newer api, and index.json sent in two pieces (as a real network may deliver it). Nothing in it is real: made-up keys, made-up tiles.

    standin = StandIn(KEY)
    server = await aiohttp_server(standin.app())        # pytest-aiohttp, on 127.0.0.1
    engine.mapserver.link.base_override = str(server.make_url("")).rstrip("/")
"""

from __future__ import annotations

import asyncio
import gzip
import json
import re
import struct

from aiohttp import web

KEY = "mts_" + "MadeUpKeyForTheTests_0123456789abcdefghijkl"         # 43 characters after mts_
OTHER_KEY = "mts_" + "AnotherMadeUpKey_0123456789abcdefghijklmnop"
ADDRESS = "maps.example.org"
PASS = f"maats-pass:{ADDRESS}:{KEY}"
STREET_BUILD, SATELLITE_BUILD = "20261215", "20261210"
TILE = re.compile(r"/maps/v1/(street|satellite)/(\d+)/(\d+)/(\d+)\.(mvt|webp)")

assert len(KEY) == 47 and len(OTHER_KEY) == 47


def street_tile(z: int, x: int, y: int, build: str = STREET_BUILD) -> bytes:
    return gzip.compress(f"made-up vector tile {z}/{x}/{y} of {build}".encode(), mtime=0)


def satellite_tile(z: int, x: int, y: int, build: str = SATELLITE_BUILD) -> bytes:
    payload = f"made-up picture {z}/{x}/{y} of {build}".encode()
    return b"RIFF" + struct.pack("<I", len(payload) + 4) + b"WEBP" + payload


class StandIn:
    def __init__(self, key: str = KEY) -> None:
        self.key = key
        self.builds = {"street": STREET_BUILD, "satellite": SATELLITE_BUILD}
        self.maxzoom = {"street": 13, "satellite": 10}
        self.satellite_ready = True
        self.mode: str | None = None          # see answer(); None: a good server
        self.tile_mode: str | None = None     # the same, for tiles only (index.json stays good)
        self.why = "rate"                      # the 429's why
        self.retry_after = "1"
        self.slow = 0.0
        self.api = 1
        self.in_pieces = False                 # index.json in two writes 50 ms apart
        self.empty = set()                     # (map, z, x, y) with no tile there: 204
        self.asked: list[tuple[str, str]] = []  # (path, Authorization) of every request
        self.hosts: list[str] = []              # the Host header of every request

    def tile_paths(self) -> list[str]:
        return [path for path, _ in self.asked if path != "/maps/v1/index.json"]

    def index(self) -> dict:
        def entry(map_id: str) -> dict:
            ready = map_id == "street" or self.satellite_ready
            ext = "mvt" if map_id == "street" else "webp"
            return {"id": map_id, "kind": "basemap" if map_id == "street" else "satellite",
                    "tiles": "vector" if map_id == "street" else "webp",
                    "compression": "gzip" if map_id == "street" else "none",
                    "minzoom": 0 if ready else None, "maxzoom": self.maxzoom[map_id] if ready else None,
                    "tile_size": 512, "bounds": [-180.0, -85.0511287, 180.0, 85.0511287] if ready else None,
                    "build": self.builds[map_id] if ready else None,
                    "path": f"/maps/v1/{map_id}/{{z}}/{{x}}/{{y}}.{ext}", "ready": ready,
                    "why": None if ready else "licence-check",
                    "credit": ("© OpenStreetMap contributors, Protomaps" if map_id == "street" else
                               "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory"),
                    "link": ("https://www.openstreetmap.org/copyright" if map_id == "street" else
                             "https://versatiles.org/sources/"),
                    "licence": "Open Database License (ODbL) 1.0" if map_id == "street" else "Open data"}
        return {"api": self.api, "maps": [entry("street"), entry("satellite")],
                "limits": {"per_second": 40, "burst": 300, "at_once": 6, "daily_bytes": 1_500_000_000,
                           "used_today": 0}}

    def app(self) -> web.Application:
        application = web.Application()
        application.router.add_route("*", "/{tail:.*}", self.answer)
        return application

    async def answer(self, request: web.Request) -> web.StreamResponse:
        path = request.raw_path
        self.asked.append((path, request.headers.get("Authorization", "")))
        self.hosts.append(request.headers.get("Host", ""))
        is_index = path == "/maps/v1/index.json"
        mode = self.mode if is_index or self.tile_mode is None else self.tile_mode
        if mode == "slow" or self.slow:
            await asyncio.sleep(self.slow or 30.0)
        if mode == "drop":
            request.transport.close()
            return web.Response(status=500)
        if mode == "redirect":
            raise web.HTTPFound("http://127.0.0.1:9/elsewhere")
        if mode == "500":
            return web.json_response({"why": "error"}, status=500)
        if request.headers.get("Authorization") != f"Bearer {self.key}" or mode == "401":
            return web.json_response({"why": "key"}, status=401, headers={"WWW-Authenticate": 'Bearer realm="maats"'})
        if mode == "429":
            return web.json_response({"why": self.why}, status=429, headers={"Retry-After": self.retry_after})
        if "?" in path:
            return web.json_response({"why": "bad-request"}, status=400)
        if is_index:
            body = dict(self.index())
            body["api"] = self.api
            if self.in_pieces:
                data = json.dumps(body).encode()
                answer = web.StreamResponse(headers={"Cache-Control": "no-store", "Content-Type": "application/json"})
                answer.content_length = len(data)
                await answer.prepare(request)
                await answer.write(data[:100])
                await asyncio.sleep(0.05)
                await answer.write(data[100:])
                await answer.write_eof()
                return answer
            return web.json_response(body, headers={"Cache-Control": "no-store"})
        match = TILE.fullmatch(path)
        if match is None:
            return web.json_response({"why": "not-found"}, status=404)
        map_id, z, x, y = match.group(1), int(match.group(2)), int(match.group(3)), int(match.group(4))
        if z > self.maxzoom[map_id]:
            return web.json_response({"why": "not-found"}, status=404)
        if map_id == "satellite" and not self.satellite_ready:
            return web.json_response({"why": "licence-check"}, status=403)
        build = self.builds[map_id]
        headers = {"Cache-Control": "private, max-age=604800", "ETag": f'"{build}"', "X-Map-Build": build}
        if (map_id, z, x, y) in self.empty:
            return web.Response(status=204, headers=headers)
        if map_id == "street":
            body, headers["Content-Type"], headers["Content-Encoding"] = street_tile(z, x, y, build), \
                "application/vnd.mapbox-vector-tile", "gzip"
        else:
            body, headers["Content-Type"] = satellite_tile(z, x, y, build), "image/webp"
        if mode == "oversize":
            body = body + b"\x00" * (1024 * 1024 + 70 * 1024)
        elif mode == "wrong-type":
            headers["Content-Type"] = "text/html"
        elif mode == "wrong-magic":
            body = b"<html>not a tile</html>"
        return web.Response(status=200, body=body, headers=headers)


def index_bytes(standin: StandIn) -> bytes:
    return json.dumps(standin.index()).encode()
