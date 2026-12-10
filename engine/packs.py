"""Installed map packs: listing them, and serving files with byte ranges.

A pack can be tens of gigabytes and the map reads it in small pieces
(`Range: bytes=a-b`), so files are always streamed from disk, never loaded.
"""

import json
import logging
import os
import re
import stat
from pathlib import Path

from aiohttp import web

from . import mapcatalog

log = logging.getLogger(__name__)

# Fixed here because Windows guesses types from the registry, which can call
# a .js file text/plain and stop the page loading.
MIME_TYPES = {
    ".pmtiles": "application/vnd.pmtiles",
    ".pbf": "application/x-protobuf",
    ".json": "application/json",
    ".geojson": "application/geo+json",
    ".png": "image/png",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".map": "application/json",
    ".svg": "image/svg+xml",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}

# PMTiles version 3 header: 127 bytes, the tile type at byte 99 and the zoom
# range at bytes 100 and 101.
_PMTILES_HEADER_BYTES = 127
_PMTILES_MAGIC = b"PMTiles\x03"
TILE_TYPES = {1: "vector", 2: "png", 3: "jpeg", 4: "webp", 5: "avif"}
SIDECAR_MOST = 64 * 1024
_BUILD = re.compile(r"^\d{8}$")
# The most a GeoJSON map of the catalogue (the tectonic plates: about 0.4 MB) may be to be listed.
GEOJSON_MOST = 16 * 1024 * 1024


def _sidecar_build(path: Path) -> str | None:
    """The build named by the sidecar <id>.json the tool writes beside a pack,
    or None: only a regular file under 64 kB holding a JSON object."""
    sidecar = path.with_suffix(".json")
    try:
        info = sidecar.stat(follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_size > SIDECAR_MOST:
            return None
        data = json.loads(sidecar.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    build = data.get("build") if isinstance(data, dict) else None
    return build if isinstance(build, str) and _BUILD.match(build) else None


def list_packs(packs_dir: Path, leave_out: frozenset[str] | set[str] = frozenset()) -> list[dict]:
    """The `packs` list of the contract (PACK): every readable .pmtiles file in
    the folder, but the file names in `leave_out` (maps being removed).

    Only a vector pack is a street map ("basemap"): a picture map (terrain,
    satellite...) deeper than the street map must never be drawn as one, which
    is what broke the map before every pack was called a basemap. A terrain
    entry of the catalogue, with a tile type that entry allows, is "terrain"
    (the Terrain look draws it), a seabed entry "seabed" (the Seabed look
    draws it, and Terrain beneath its land), a satellite entry "satellite"
    (the Satellite look draws it); any other picture map, and a
    vector file named after a catalogue entry that is not a street map, is
    "other", never drawn.

    And the catalogue's GeoJSON maps (the tectonic plates): <id>.geojson named
    after an entry of `ext` "geojson", "tiles": "geojson", zoom 0 to 0."""
    packs = []
    for path in sorted(packs_dir.glob("*.pmtiles")):
        if path.name in leave_out:
            continue
        try:
            with path.open("rb") as file:
                header = file.read(_PMTILES_HEADER_BYTES)
            size = path.stat().st_size
        except OSError as error:
            log.warning("cannot read map pack %s: %s", path.name, error.strerror)
            continue
        if len(header) < _PMTILES_HEADER_BYTES or not header.startswith(_PMTILES_MAGIC):
            log.warning("%s is not a PMTiles version 3 file, ignored", path.name)
            continue
        tiles = TILE_TYPES.get(header[99], "unknown")
        entry = mapcatalog.entry(path.stem)
        catalog = path.stem if entry is not None and mapcatalog.tiles_fit(entry, tiles) else None
        if tiles == "vector" and (entry is None or entry["kind"] == "basemap"):
            # A vector file named after a terrain entry is not a street map, however deep.
            kind = "basemap"
        elif catalog is not None and entry["kind"] in ("terrain", "seabed", "satellite"):
            kind = entry["kind"]
        else:
            kind = "other"
        packs.append({
            "id": path.stem, "file": path.name,
            "kind": kind,
            "tiles": tiles,
            "minzoom": header[100], "maxzoom": header[101], "bytes": size,
            "catalog": catalog, "build": _sidecar_build(path),
        })
    for path in sorted(packs_dir.glob("*.geojson")):
        entry = mapcatalog.entry(path.stem)
        if path.name in leave_out or entry is None or entry.get("ext") != "geojson":
            continue
        try:
            info = path.stat(follow_symlinks=False)
        except OSError as error:
            log.warning("cannot read map %s: %s", path.name, error.strerror)
            continue
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= GEOJSON_MOST:
            continue
        packs.append({"id": path.stem, "file": path.name, "kind": entry["kind"], "tiles": "geojson",
                      "minzoom": 0, "maxzoom": 0, "bytes": info.st_size, "catalog": path.stem,
                      "build": _sidecar_build(path)})
    return packs


def street_pack(packs: list[dict]) -> dict | None:
    """The pack the map draws: the deepest vector pack (ties: the first by file name)."""
    streets = [pack for pack in packs if pack["kind"] == "basemap" and pack.get("tiles", "vector") == "vector"]
    return min(streets, key=lambda pack: (-pack["maxzoom"], pack["file"]), default=None)


def terrain_pack(packs: list[dict]) -> dict | None:
    """The pack the Terrain look draws: the deepest terrain pack (ties: the first by file name)."""
    terrains = [pack for pack in packs if pack["kind"] == "terrain"]
    return min(terrains, key=lambda pack: (-pack["maxzoom"], pack["file"]), default=None)


def seabed_pack(packs: list[dict]) -> dict | None:
    """The pack the Seabed look draws (and Terrain beneath its land): the deepest seabed pack."""
    seabeds = [pack for pack in packs if pack["kind"] == "seabed"]
    return min(seabeds, key=lambda pack: (-pack["maxzoom"], pack["file"]), default=None)


def satellite_pack(packs: list[dict]) -> dict | None:
    """The pack the Satellite look draws: the deepest satellite pack (ties: the first by file name)."""
    satellites = [pack for pack in packs if pack["kind"] == "satellite"]
    return min(satellites, key=lambda pack: (-pack["maxzoom"], pack["file"]), default=None)


def plates_pack(packs: list[dict]) -> dict | None:
    """The tectonic plates' file the overlay draws, or None."""
    return next((pack for pack in packs if pack["kind"] == "plates"), None)


def is_reparse(path: Path) -> bool:
    """A symbolic link or a junction (or any other reparse point): never deleted through."""
    try:
        info = os.lstat(path)
    except OSError:
        return False
    reparse = getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    return bool(reparse) or stat.S_ISLNK(info.st_mode)


def resolve_inside(root: Path, relative: str) -> Path | None:
    """The existing file `relative` names under `root`, or None.

    Refuses anything that could step outside: empty or dot parts, parent
    parts, drive letters and alternate streams (":"), and links that lead out.
    """
    parts = re.split(r"[\\/]", relative)
    if any(part in ("", ".", "..") or ":" in part for part in parts):
        return None
    try:
        base = root.resolve(strict=True)
        path = base.joinpath(*parts).resolve(strict=True)
    except OSError:
        return None
    if not path.is_relative_to(base) or not path.is_file():
        return None
    return path


def file_response(root: Path, relative: str, cache_control: str | None = None) -> web.FileResponse:
    """Answer with a file under `root`, or raise 404.

    aiohttp's FileResponse does the range work: it sends only the bytes asked
    for straight from disk, understands "bytes=a-b", "bytes=a-" and
    "bytes=-n", answers 206 with Content-Range, and 416 when out of range.
    """
    path = resolve_inside(root, relative)
    if path is None:
        raise web.HTTPNotFound()
    headers = {
        "Content-Type": MIME_TYPES.get(path.suffix.lower(), "application/octet-stream"),
        "Accept-Ranges": "bytes",
    }
    if cache_control:
        headers["Cache-Control"] = cache_control
    return web.FileResponse(path, headers=headers)
