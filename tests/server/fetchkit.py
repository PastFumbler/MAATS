"""Stand-ins for the tests of the map fetch (server/fetch_maps.py): the map publishers on 127.0.0.1, a tiny
made-up VersaTiles file of made-up "pictures", and the settings and context of a made-up server. Nothing here
reaches the internet and no real map data is used. Standard library plus brotli (server/requirements.txt).
"""

from __future__ import annotations

import datetime
import json
import re
import struct
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import brotli

import packmaker
from serverkit import REPO, make_settings
from server import fetch_maps

HERE = Path(__file__).resolve().parent
STANDIN_PMTILES = HERE / "standin_street_pmtiles.py"
SAT_PATH = "/satellite-raster/satellite-raster.versatiles"
PIN = '"made-up-pin-344"'
BUILDS = ["20261213.pmtiles", "20261215.pmtiles", "20261214.pmtiles"]
NEWEST = "20261215"
GB = 1_000_000_000
RANGE = re.compile(r"bytes=(\d+)-(\d*)")


def picture(z: int, x: int, y: int) -> bytes:
    """A made-up "WebP picture": the RIFF/WEBP marks round some words (nothing decodes it)."""
    body = b"VP8L" + f"made-up picture {z}/{x}/{y} ".encode() * 3
    return b"RIFF" + struct.pack("<I", len(body) + 4) + b"WEBP" + body


def tiles_of_zoom(z: int) -> list[tuple[int, int]]:
    side = 1 << z
    if z <= 2:
        return [(x, y) for y in range(side) for x in range(side)]
    return [(side // 2, side // 3), (side // 2 + 1, side // 3)]


def made_up_versatiles(maxzoom: int = 11, not_webp: tuple[int, int, int] | None = None
                       ) -> tuple[bytes, dict[tuple[int, int, int], bytes]]:
    """A VersaTiles version 2 file laid out as VersaTiles' world file is (tools/versatiles.py): the 66-byte header,
    one block per zoom (its tiles, then its tile index packed with Brotli), the block index at the end. The tile
    `not_webp` (if given) is not a WebP picture: a file that can never make a map."""
    tiles: dict[tuple[int, int, int], bytes] = {}
    out = bytearray(66)
    meta = b'{"made up": true}'
    out += meta
    entries = []
    for z in range(maxzoom + 1):
        places = tiles_of_zoom(z)
        bx, by = places[0][0] // 256, places[0][1] // 256
        col_min = min(x for x, _ in places) - bx * 256
        col_max = max(x for x, _ in places) - bx * 256
        row_min = min(y for _, y in places) - by * 256
        row_max = max(y for _, y in places) - by * 256
        width = col_max - col_min + 1
        slots = [(0, 0)] * (width * (row_max - row_min + 1))
        start = len(out)
        for x, y in sorted(places, key=lambda place: (place[1], place[0])):
            data = picture(z, x, y) if (z, x, y) != not_webp else b"made-up bytes that are no picture at all"
            slots[(y - by * 256 - row_min) * width + (x - bx * 256 - col_min)] = (len(out) - start, len(data))
            out += data
            tiles[(z, x, y)] = data
        tiles_length = len(out) - start
        index = brotli.compress(b"".join(struct.pack(">QI", offset, length) for offset, length in slots))
        out += index
        entries.append(struct.pack(">BIIBBBBQQI", z, bx, by, col_min, row_min, col_max, row_max, start,
                                   tiles_length, len(index)))
    block_index = brotli.compress(b"".join(entries))
    index_offset = len(out)
    out += block_index
    header = bytearray(b"versatiles_v02")
    header += bytes([0x12, 0, 0, maxzoom])
    header += struct.pack(">4i", -1800000000, -850511287, 1800000000, 850511287)
    header += struct.pack(">4Q", 66, len(meta), index_offset, len(block_index))
    out[:66] = header
    return bytes(out), tiles


SATELLITE_FILE, SATELLITE_TILES = made_up_versatiles()
PLANET = packmaker.pack_bytes({(0, 0, 0): packmaker.mvt("planet")}, maxzoom=15)


class Publishers:
    """Plays download.versatiles.org, build-metadata.protomaps.dev and build.protomaps.com on 127.0.0.1."""

    def __init__(self) -> None:
        self.data = SATELLITE_FILE
        self.etag = PIN
        self.requests: list[dict] = []
        self.drops = 0                    # the next n block reads end halfway (the connection drops)
        self.change_on_blocks = False     # the file is rebuilt (a new ETag) just before the blocks are read
        self.change_after = False         # the file was rebuilt once the download ended (HEAD then differs)
        self.redirect_builds = False      # builds.json answers with a redirect to another address
        self.redirect_build = False       # the build's own address answers with a redirect (same host)
        self.on_block = None              # called once as the first block read is answered (then cleared)
        self.lock = threading.Lock()
        publishers = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args) -> None:
                pass

            def do_HEAD(self) -> None:
                publishers.answer(self, head=True)

            def do_GET(self) -> None:
                publishers.answer(self, head=False)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}/"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def paths(self) -> list[str]:
        return [one["path"] for one in self.requests]

    def block_reads(self) -> list[dict]:
        index_offset = int.from_bytes(self.data[50:58], "big")
        return [one for one in self.requests if one["path"] == SAT_PATH and one["method"] == "GET"
                and one["start"] not in (0, index_offset)]

    def _send(self, handler, status: int, body: bytes, headers: dict, head: bool) -> None:
        handler.send_response(status)
        for name, value in headers.items():
            handler.send_header(name, value)
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        if not head:
            handler.wfile.write(body)

    def answer(self, handler, head: bool) -> None:
        path = handler.path
        found = RANGE.fullmatch(handler.headers.get("Range") or "")
        one = {"method": "HEAD" if head else "GET", "path": path, "agent": handler.headers.get("User-Agent", ""),
               "start": int(found.group(1)) if found else None, "if_range": handler.headers.get("If-Range")}
        with self.lock:
            self.requests.append(one)
        if path == "/builds.json":
            if self.redirect_builds:
                handler.send_response(302)
                handler.send_header("Location", "http://127.0.0.2:9/builds.json")
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return
            body = json.dumps([{"key": key, "size": len(PLANET)} for key in BUILDS] + [{"key": "notes.txt"}]).encode()
            return self._send(handler, 200, body, {"Content-Type": "application/json"}, head)
        if path.startswith("/2026") and path.endswith(".pmtiles"):
            if self.redirect_build:
                handler.send_response(302)
                handler.send_header("Location", "/elsewhere/" + path.lstrip("/"))
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return
            body = PLANET
            if found:
                end = int(found.group(2)) + 1 if found.group(2) else len(body)
                return self._send(handler, 206, body[one["start"]:end],
                                  {"Content-Range": f"bytes {one['start']}-{end - 1}/{len(body)}"}, head)
            return self._send(handler, 200, body, {}, head)
        if path != SAT_PATH:
            return self._send(handler, 404, b"", {}, head)
        index_offset = int.from_bytes(self.data[50:58], "big")
        blocks = found is not None and one["start"] not in (0, index_offset)
        if blocks and self.change_on_blocks:
            self.etag = '"made-up-rebuilt-345"'
        if blocks and not head and self.on_block is not None:
            call, self.on_block = self.on_block, None
            call()
        headers = {"Accept-Ranges": "bytes", "ETag": self.etag, "Content-Type": "application/octet-stream"}
        if head:
            if self.change_after:
                headers["ETag"] = self.etag = '"made-up-rebuilt-346"'
            return self._send(handler, 200, self.data, headers, True)
        if found and (one["if_range"] is None or one["if_range"] == self.etag):
            start = one["start"]
            end = min(len(self.data), int(found.group(2)) + 1) if found.group(2) else len(self.data)
            data = self.data[start:end]
            headers["Content-Range"] = f"bytes {start}-{end - 1}/{len(self.data)}"
            if blocks and self.drops > 0:
                self.drops -= 1
                handler.send_response(206)
                for name, value in headers.items():
                    handler.send_header(name, value)
                handler.send_header("Content-Length", str(len(data)))
                handler.end_headers()
                handler.wfile.write(data[:len(data) // 2])
                handler.wfile.flush()
                handler.close_connection = True
                return
            return self._send(handler, 206, data, headers, False)
        # An If-Range that no longer matches: the whole file, as the real server answers.
        self._send(handler, 200, self.data, headers, False)


def fixed_now(hour: int = 10, minute: int = 0, day: int = 16) -> datetime.datetime:
    return datetime.datetime(2026, 12, day, hour, minute, tzinfo=datetime.timezone.utc)


class FakeServer:
    """Stands for the running maps server: counts the SIGHUPs it was sent."""

    def __init__(self) -> None:
        self.reloads = 0

    def __call__(self) -> str:
        self.reloads += 1
        return "The maps server was told to look at its maps again (made up)."


def context(tmp_path: Path, publishers: Publishers, *, used: float = 0.30, maats: int = 2 * GB,
            now: datetime.datetime | None = None) -> fetch_maps.Context:
    """A made-up server: its maps folder, state and settings under tmp_path, a disk of 300 GB `used` full,
    MAATS's folder `maats` bytes, the time `now` (10:00 UTC on a weekday by default)."""
    maps = tmp_path / "opt-maats" / "maps"
    maps.mkdir(parents=True, exist_ok=True)
    settings = make_settings(tmp_path / "opt-maats", maps)
    total = 300 * GB
    return fetch_maps.Context(
        settings, base=publishers.base, pmtiles=STANDIN_PMTILES, tools=REPO / "tools",
        now=lambda: now or fixed_now(), disk=lambda _path: (total, int(total * used), total - int(total * used)),
        maats_size=lambda _path: maats, reload=FakeServer(), retry_waits=(0.01, 0.01, 0.01))


def run(ctx: fetch_maps.Context, which: str, *extra: str) -> int:
    return fetch_maps.main([which, *extra], ctx=ctx)


sys.modules.setdefault("fetchkit", sys.modules[__name__])
