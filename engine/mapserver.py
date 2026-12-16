"""Maps from the user's own MAATS server, the engine's half
(docs/ARCHITECTURE.md, "Maps from your server", "The app's engine side").

On top of serverlink.py (the link) and tilecache.py (the map cache):

  * virtual_packs(): the server's maps as entries of the PACK list ("via":
    "server", "file": null, a "tile_url" on the engine's own address), only
    while the link is online, the switch map_server_on is on and the map is
    ready on the server. The page draws them like any pack.
  * The tie rule (decision D7): a local pack of the same kind at least as
    sharp as the server's map wins; the server's map is then not offered.
    So per look: a local pack as sharp or sharper, else the server's map,
    else a shallower local pack (Basic), else the empty map.
  * The street map from the server is offered only when the fonts and
    symbols (packs\\assets) are complete on this PC: the styles take them
    from there, and without them names and symbols would be missing.
  * tile(): memory -> map cache -> ONE request to the server (ten asks for
    one tile make one request) -> checks -> kept -> answered. A failed check
    is a failed tile, never kept.
  * A map whose build changed: its cached tiles go, and "packs" is sent again
    with the new tile_url. The same is looked at on the first map list of a
    run and after the server was away (the build may have changed meanwhile).
  * The map cache holds the tiles of one pass: a pass for another server (or
    another key) empties it first (tilecache.DiskCache.claim), so one
    server's tiles are never shown as another's.
  * Nothing is fetched ahead and nothing in the background: a tile is asked
    for only when the page asks for it. Never a tile's place in a log line,
    and the page is told not to keep the tiles itself ("no-store"): the map
    cache is the one copy, its size kept and emptied from Settings.

With --source fake a made-up server inside the engine answers (MadeUpServer),
switched by POST /api/test/server; with --source none nothing is asked.
"""

from __future__ import annotations

import asyncio
import base64
import gzip
import hashlib
import hmac
import json
import logging
import math
import re
from dataclasses import dataclass, field
from pathlib import Path

from . import serverlink
from .serverlink import (CHECKING, KEY_NAME, LIMITED, OFF, OLD, ONLINE, REFUSED, UNREACHABLE, LinkDown, MapInfo,
                         ServerLink)
from .tilecache import DiskCache
from .wxtiles import TileCache

log = logging.getLogger(__name__)

STATUS_ID = "maats-server"
STATUS_LABEL = "Your server"
MEMORY_MOST = 32 * 1024 * 1024
TILE_CACHE = "no-store"                  # the map cache is the one copy on this PC (never WebView2's own cache)
RETRY_SECONDS = 30
GZIP_MAGIC = b"\x1f\x8b"
SAID_NO_PASS = "No server maps: paste a map pass under Your keys, Server maps."
SAID_SWITCHED_OFF = "Server maps are switched off: the maps on this PC are used."
SAID_NOT_ASKED = "No server is asked with --source none."
SAID_NO_ASSETS = ("The street map from your server needs the map's fonts and symbols on this PC: download any "
                  "street map in the Map library once (or fetch the fonts and symbols alone).")

# The fonts and symbols the styles take from packs\assets: the same list as tools/get_pack.py
# (wanted_assets; tests/engine/test_mapserver.py checks they agree).
FONTSTACKS = ("Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic", "Noto Sans Devanagari Regular v1")
GLYPH_RANGES = tuple(f"{start}-{start + 255}" for start in range(0, 65536, 256))
SPRITES = tuple(f"{flavour}{density}.{ext}" for flavour in ("light", "dark") for density in ("", "@2x")
                for ext in ("json", "png"))
ASSET_FILES = (("fonts/OFL.txt",)
               + tuple(f"fonts/{stack}/{glyphs}.pbf" for stack in FONTSTACKS for glyphs in GLYPH_RANGES)
               + tuple(f"sprites/v4/{name}" for name in SPRITES))


def assets_complete(packs_dir: Path) -> bool:
    """Every font and symbol file the styles ask for is in packs\\assets."""
    assets = Path(packs_dir) / "assets"
    return all((assets / relative).is_file() for relative in ASSET_FILES)


@dataclass
class TileAnswer:
    status: int
    body: bytes = b""
    headers: dict = field(default_factory=dict)


def _unavailable(retry: float = RETRY_SECONDS) -> TileAnswer:
    return TileAnswer(503, b"", {"Retry-After": str(max(1, math.ceil(retry))), "Cache-Control": "no-store"})


NOT_HERE = TileAnswer(404, b"", {"Cache-Control": "no-store"})


class MapServer:
    def __init__(self, home: Path, packs_dir: Path, source: str, map_pass: str | None, on: bool,
                 cache_mb: int, free_space=None):
        self.packs_dir = Path(packs_dir)
        self.source = source
        self.made_up = MadeUpServer() if source == "fake" else None
        self.link = ServerLink(enabled=source in ("live", "fake"),
                               fetch=self.made_up.fetch if self.made_up is not None else None)
        self.cache = DiskCache(home, cache_mb, free_space)
        self.memory = TileCache(MEMORY_MOST)
        self.on_change = None                    # the engine: "packs" and the status again
        self._fetching: dict[tuple, asyncio.Future] = {}
        self._tasks: set[asyncio.Task] = set()
        self._assets: bool | None = None
        self._opening: asyncio.Task | None = None      # the map cache being opened (and claimed for the pass)
        self._purged: dict[str, str] = {}               # map -> the build its cached tiles were last made to match
        if self.made_up is not None:
            self.link.good_gap = 2.0             # the made-up server: back online after two checks 2 s apart
        self.link.on_change = self._link_changed
        self.link.on_builds = self._builds_changed
        self.link.configure(map_pass, on)

    # ------------------------------------------------------------ outside

    async def start(self) -> None:
        if self.has_pass:
            await self._ready_cache()           # made only once a server is set: nothing on disk before
        await self.refresh_assets()
        await self.link.start()

    async def stop(self) -> None:
        await self.link.stop()
        if self._opening is not None:
            await asyncio.gather(self._opening, return_exceptions=True)
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self.cache.close()

    def configure(self, map_pass: str | None, on: bool) -> bool:
        """The pass from keys.json (or None) and the switch map_server_on."""
        owner = self._owner()
        changed = self.link.configure(map_pass, on)
        if changed:
            self.memory.clear()
            if self._owner() != owner:
                self._purged.clear()
            if self.has_pass and (not self.cache.tried or self._owner() != owner):
                try:
                    self._opening = asyncio.get_running_loop().create_task(self._ready_cache(self._opening))
                except RuntimeError:            # no loop yet (at start): start() opens it
                    pass
        return changed

    def _owner(self) -> str | None:
        """Whose tiles the map cache may hold: a mark made of the pass (its key as the secret, its address as
        the words), so the cache keeps neither; None without a pass."""
        key, address = self.link._key, self.link.address
        if key is None or address is None:
            return None
        return hmac.new(key.encode(), address.encode(), hashlib.sha256).hexdigest()[:32]

    async def _ready_cache(self, before: asyncio.Task | None = None) -> None:
        """Opens the map cache (once a run) and empties it if it held another pass's tiles."""
        if before is not None and not before.done():
            await asyncio.gather(before, return_exceptions=True)
        await self.cache.open()
        owner = self._owner()
        if owner is not None:
            if await self.cache.claim(owner):
                self.memory.clear()

    @property
    def has_pass(self) -> bool:
        return self.link.address is not None

    async def refresh_assets(self) -> bool:
        """Looks at packs\\assets again (at start, after a map download, when the page asks)."""
        ready = await asyncio.to_thread(assets_complete, self.packs_dir)
        if ready != self._assets:
            was, self._assets = self._assets, ready
            if was is not None:
                self._changed()
        return ready

    @property
    def assets_ready(self) -> bool:
        return self._assets is True

    def virtual_packs(self, local: list[dict]) -> list[dict]:
        """The PACK entries of the server's maps drawn now (see the module's words)."""
        made = []
        for map_id in ("street", "satellite"):
            info = self._offered(map_id, local)
            if info is None:
                continue
            made.append({
                "id": f"server-{map_id}", "file": None, "kind": info.kind, "tiles": info.tiles,
                "minzoom": info.minzoom, "maxzoom": info.maxzoom, "bytes": None, "catalog": None,
                "build": info.build, "via": "server",
                "tile_url": f"/maptiles/{map_id}/{{z}}/{{x}}/{{y}}.{info.ext}?b={info.build}",
                "tile_size": info.tile_size, "credit": info.credit, "link": info.link, "licence": info.licence,
            })
        return made

    def _offered(self, map_id: str, local: list[dict]) -> MapInfo | None:
        info = self.link.map(map_id)
        if info is None or info.maxzoom is None:
            return None
        if map_id == "street" and not self.assets_ready:
            return None
        sharpest = max((pack["maxzoom"] for pack in local if pack.get("kind") == info.kind
                        and (info.kind != "basemap" or pack.get("tiles", "vector") == "vector")), default=-1)
        return None if sharpest >= info.maxzoom else info

    def status(self) -> dict | None:
        """The `sources` entry (kind "maps"), only while a pass is set. Never the address."""
        if not self.has_pass:
            return None
        state = self.link.state
        shown = {OFF: "off", CHECKING: "connecting", ONLINE: "live", UNREACHABLE: "stale", LIMITED: "stale",
                 REFUSED: "error", OLD: "error"}[state]
        return {"id": STATUS_ID, "label": STATUS_LABEL, "kind": "maps", "state": shown,
                "detail": self.said(), "count": self.link.tiles_fetched, "age": None,
                "credit": "", "link": "", "credit_detail": "", "server_state": state}

    def said(self) -> str:
        if not self.link.enabled:
            return SAID_NOT_ASKED
        if not self.has_pass:
            return SAID_NO_PASS
        if not self.link.on:
            return SAID_SWITCHED_OFF
        return self.link.said

    def answer(self, key_set: bool, ends: str | None, local: list[dict]) -> dict:
        """SERVERINFO of GET /api/server. Never the address."""
        offered = {pack["id"][len("server-"):] for pack in self.virtual_packs(local)}
        index = self.link.index
        maps = []
        if index is not None:
            for map_id in ("street", "satellite"):
                info = index.maps.get(map_id)
                if info is not None:
                    maps.append({**info.answer(), "used": map_id in offered})
        return {"set": key_set, "ends": ends, "on": self.link.on, "state": self.link.state, "said": self.said(),
                "maps": maps, "assets_ready": self.assets_ready,
                "assets_said": "" if self.assets_ready else SAID_NO_ASSETS,
                "cache": self.cache.answer(), "fetched": self.link.tiles_fetched,
                "checked_at": int(self.link.checked_at) if self.link.checked_at else None}

    async def clear_cache(self) -> None:
        self.memory.clear()
        await self.cache.clear()

    async def set_cache_mb(self, most_mb: int) -> None:
        await self.cache.set_most(most_mb)

    # ------------------------------------------------------------ tiles

    async def tile(self, map_id: str, z: int, x: int, y: int, build: str | None) -> TileAnswer:
        """One tile for the page's /maptiles route."""
        info = self.link.map(map_id)
        if info is None:
            known = self.link.index is not None and map_id in self.link.index.maps
            if known and self.link.wanted and self.link.state != OFF:
                return _unavailable(self.link.paused_for() or RETRY_SECONDS)
            return NOT_HERE
        if build != info.build or info.minzoom is None or info.maxzoom is None:
            return NOT_HERE
        if not info.minzoom <= z <= info.maxzoom or not (0 <= x < 1 << z and 0 <= y < 1 << z):
            return NOT_HERE
        if self._opening is not None and not self._opening.done():
            # The map cache is still being opened (or emptied for a new pass): it is ready first, and the
            # tile is looked at again (the pass may have changed meanwhile).
            await asyncio.gather(asyncio.shield(self._opening), return_exceptions=True)
            return await self.tile(map_id, z, x, y, build)
        key = (map_id, info.build, z, x, y)
        body = self.memory.get(key)
        if body is None:
            body = await self.cache.get(map_id, z, x, y, info.build)
            if body is not None:
                self.memory.put(key, body)
        if body is not None:
            return self._answer(info, body)
        waiting = self._fetching.get(key)
        if waiting is not None:
            return await asyncio.shield(waiting)
        future = asyncio.get_running_loop().create_future()
        self._fetching[key] = future
        try:
            made = await self._fetch(info, z, x, y)
            future.set_result(made)
            return made
        except BaseException as error:
            future.set_exception(error)
            future.exception()                  # (read: never "never retrieved")
            raise
        finally:
            self._fetching.pop(key, None)

    @staticmethod
    def _answer(info: MapInfo, body: bytes, cache: str = TILE_CACHE) -> TileAnswer:
        if not body:
            return TileAnswer(204, b"", {"Cache-Control": cache})
        headers = {"Content-Type": info.content_type, "Cache-Control": cache}
        if info.ext == "mvt":
            headers["Content-Encoding"] = "gzip"
        return TileAnswer(200, body, headers)

    async def _fetch(self, info: MapInfo, z: int, x: int, y: int) -> TileAnswer:
        path = f"/maps/v1/{info.id}/{z}/{x}/{y}.{info.ext}"
        generation = self.link.generation
        try:
            answer = await self.link.get_tile(path, info.content_type)
        except LinkDown as down:
            return _unavailable(down.retry)
        if generation != self.link.generation:  # the pass changed while it was asked: nothing of it is kept
            return _unavailable()
        if answer is None:
            self.link.tile_failed()
            return _unavailable()
        status = answer.status
        if status in (200, 204):
            built = _build_of(answer.headers)
            if status == 200 and not _looks_right(info, answer):
                log.info("your server sent a %s tile that is not what the map holds; not kept", info.id)
                self.link.tile_failed()
                return _unavailable()
            body = answer.body if status == 200 else b""
            self.link.tile_ok()
            if built is not None and built != info.build:
                # A new build: index.json is read again (its tiles then come under the new address).
                self._soon(self.link.recheck())
                return self._answer(info, body, cache="no-store")
            self.memory.put((info.id, info.build, z, x, y), body)
            self.cache.put(info.id, z, x, y, info.build, body)
            return self._answer(info, body)
        if status == 401:
            self.link.refused()
            return _unavailable()
        if status == 403:
            self._soon(self.link.recheck())
            return _unavailable()
        if status == 429:
            why = serverlink._why_of(answer.body)
            self.link.slow_down(why, answer.headers.get("Retry-After"))
            return _unavailable(self.link.paused_for() or RETRY_SECONDS)
        if status in (400, 404):
            return NOT_HERE
        self.link.tile_failed()                  # 5xx, a redirect, anything else
        return _unavailable()

    # ------------------------------------------------------------ inside

    def _soon(self, work) -> None:
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _changed(self) -> None:
        if self.on_change is None:
            return
        try:
            self.on_change()
        except Exception:
            log.exception("the server maps' on_change failed")

    def _link_changed(self) -> None:
        self._drop_old_builds()
        self._changed()

    def _builds_changed(self, map_ids: list[str]) -> None:
        self._drop_old_builds()

    def _drop_old_builds(self) -> None:
        """Every ready map whose build is not the one its cached tiles were last matched to: the tiles of
        other builds go (a build changed now, while the app was closed, or while the server was away)."""
        index = self.link.index
        if index is None or self.link.state != ONLINE:
            return
        for map_id, info in index.maps.items():
            build = info.build
            if not info.ready or build is None or self._purged.get(map_id) == build:
                continue
            self._purged[map_id] = build
            self.memory.drop_where(lambda key, gone=map_id, keep=build: key[0] == gone and key[1] != keep)
            try:
                self._soon(self._purge(map_id, build))
            except RuntimeError:                 # no loop (a test outside one)
                self._purged.pop(map_id, None)

    async def _purge(self, map_id: str, build: str) -> None:
        if self._opening is not None and not self._opening.done():
            await asyncio.gather(self._opening, return_exceptions=True)
        await self.cache.purge(map_id, build)


def _build_of(headers: dict) -> str | None:
    built = (headers.get("X-Map-Build") or "").strip()
    if not built:
        built = (headers.get("ETag") or "").strip().removeprefix("W/").strip('"')
    return built or None


def _looks_right(info: MapInfo, answer: serverlink.Answer) -> bool:
    body = answer.body
    if not body or len(body) > 1024 * 1024:
        return False
    if not answer.headers.get("Content-Type", "").lower().startswith(info.content_type):
        return False
    if info.ext == "mvt":
        return body.startswith(GZIP_MAGIC) and answer.headers.get("Content-Encoding", "").lower() == "gzip"
    return body[:4] == b"RIFF" and body[8:12] == b"WEBP"


# ------------------------------------------------------------ --source fake

def _varint(value: int) -> bytes:
    out = bytearray()
    while True:
        part = value & 0x7F
        value >>= 7
        if value:
            out.append(part | 0x80)
        else:
            out.append(part)
            return bytes(out)


def _field(number: int, kind: int, payload: bytes | int) -> bytes:
    if kind == 0:
        return _varint(number << 3) + _varint(payload)
    return _varint(number << 3 | 2) + _varint(len(payload)) + payload


def _zigzag(value: int) -> int:
    return (value << 1) ^ (value >> 31)


def made_up_vector_tile() -> bytes:
    """A gzip vector tile with one layer, "earth", holding one square that covers the tile:
    the made-up server's street map is land everywhere."""
    extent = 4096
    geometry = [_varint(9), _varint(_zigzag(0)), _varint(_zigzag(0)),           # MoveTo(0, 0)
                _varint(26), _varint(_zigzag(extent)), _varint(_zigzag(0)),     # LineTo x 3
                _varint(_zigzag(0)), _varint(_zigzag(extent)),
                _varint(_zigzag(-extent)), _varint(_zigzag(0)),
                _varint(15)]                                                   # ClosePath
    feature = _field(1, 0, 1) + _field(3, 0, 3) + _field(4, 2, b"".join(geometry))
    layer = _field(15, 0, 2) + _field(1, 2, b"earth") + _field(2, 2, feature) + _field(5, 0, extent)
    return gzip.compress(_field(3, 2, layer), mtime=0)


# A 1 x 1 WebP picture (lossy, one grey pixel): the made-up server's satellite map.
MADE_UP_WEBP = base64.b64decode("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")


class MadeUpServer:
    """--source fake: a made-up MAATS server inside the engine, answering as docs/SERVER.md says.
    A key holding "accept" is let in (as keytest's made-up tester). Switched by POST /api/test/server."""

    BUILD = "20261215"

    def __init__(self) -> None:
        self.reachable = True
        self.refuse = False
        self.limit: str | None = None            # None, "rate", "daily" or "monthly"
        self.build = self.BUILD
        self.satellite_ready = True
        self.asked = 0
        self._street = made_up_vector_tile()

    def switch(self, body: dict) -> dict:
        if "reachable" in body:
            self.reachable = body["reachable"]
        if "refuse" in body:
            self.refuse = body["refuse"]
        if "limit" in body:
            self.limit = body["limit"]
        if "build" in body:
            self.build = body["build"]
        if "satellite_ready" in body:
            self.satellite_ready = body["satellite_ready"]
        return self.answer()

    def answer(self) -> dict:
        return {"reachable": self.reachable, "refuse": self.refuse, "limit": self.limit, "build": self.build,
                "satellite_ready": self.satellite_ready, "asked": self.asked}

    def index(self) -> dict:
        def entry(map_id: str, maxzoom: int, ready: bool) -> dict:
            known = serverlink.MAPS[map_id]
            return {"id": map_id, "kind": known["kind"], "tiles": known["tiles"],
                    "compression": "gzip" if map_id == "street" else "none",
                    "minzoom": 0 if ready else None, "maxzoom": maxzoom if ready else None, "tile_size": 512,
                    "bounds": [-180.0, -85.0511287, 180.0, 85.0511287] if ready else None,
                    "build": self.build if ready else None,
                    "path": f"/maps/v1/{map_id}/{{z}}/{{x}}/{{y}}.{known['ext']}", "ready": ready,
                    "why": None if ready else "licence-check",
                    "credit": ("© OpenStreetMap contributors, Protomaps" if map_id == "street" else
                               "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory"),
                    "link": ("https://www.openstreetmap.org/copyright" if map_id == "street" else
                             "https://versatiles.org/sources/"),
                    "licence": ("Open Database License (ODbL) 1.0" if map_id == "street" else
                                "Open data: CC BY 4.0 (Sentinel-2 Global Mosaic) and public domain "
                                "(NASA Blue Marble)")}
        return {"api": 1, "maps": [entry("street", 13, True), entry("satellite", 10, self.satellite_ready)],
                "limits": {"per_second": 40, "burst": 300, "at_once": 6, "daily_bytes": 1_500_000_000,
                           "used_today": 0}}

    async def fetch(self, path: str, headers: dict) -> tuple[int, dict, bytes]:
        await asyncio.sleep(0)
        self.asked += 1
        if not self.reachable:
            raise OSError("the made-up server is switched off")
        key = headers.get("Authorization", "").removeprefix("Bearer ")
        if self.refuse or "accept" not in key:
            return 401, {"Content-Type": "application/json"}, b'{"why":"key"}'
        if self.limit:
            return 429, {"Content-Type": "application/json", "Retry-After": "1" if self.limit == "rate" else "3600"}, \
                json.dumps({"why": self.limit}).encode()
        if path == serverlink.INDEX_PATH:
            return 200, {"Content-Type": "application/json"}, json.dumps(self.index()).encode()
        match = re.fullmatch(r"/maps/v1/(street|satellite)/(\d+)/(\d+)/(\d+)\.(mvt|webp)", path)
        if match is None:
            return 404, {"Content-Type": "application/json"}, b'{"why":"not-found"}'
        map_id = match.group(1)
        if map_id == "satellite" and not self.satellite_ready:
            return 403, {"Content-Type": "application/json"}, b'{"why":"licence-check"}'
        built = {"ETag": f'"{self.build}"', "X-Map-Build": self.build, "Cache-Control": "private, max-age=604800"}
        if map_id == "street":
            return 200, {**built, "Content-Type": "application/vnd.mapbox-vector-tile",
                         "Content-Encoding": "gzip"}, self._street
        return 200, {**built, "Content-Type": "image/webp"}, MADE_UP_WEBP
