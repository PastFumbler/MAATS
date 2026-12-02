"""Installed map packs: listing them, and serving files with byte ranges.

A pack can be tens of gigabytes and the map reads it in small pieces
(`Range: bytes=a-b`), so files are always streamed from disk, never loaded.
"""

import logging
import re
from pathlib import Path

from aiohttp import web

log = logging.getLogger(__name__)

# Fixed here because Windows guesses types from the registry, which can call
# a .js file text/plain and stop the page loading.
MIME_TYPES = {
    ".pmtiles": "application/vnd.pmtiles",
    ".pbf": "application/x-protobuf",
    ".json": "application/json",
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

# PMTiles version 3 header: 127 bytes, zoom range at bytes 100 and 101.
_PMTILES_HEADER_BYTES = 127
_PMTILES_MAGIC = b"PMTiles\x03"


def list_packs(packs_dir: Path) -> list[dict]:
    """The `packs` list of the contract: every readable .pmtiles file in the folder."""
    packs = []
    for path in sorted(packs_dir.glob("*.pmtiles")):
        try:
            with path.open("rb") as file:
                header = file.read(_PMTILES_HEADER_BYTES)
            size = path.stat().st_size
        except OSError as error:
            log.warning("cannot read map pack %s: %s", path.name, error)
            continue
        if len(header) < _PMTILES_HEADER_BYTES or not header.startswith(_PMTILES_MAGIC):
            log.warning("%s is not a PMTiles version 3 file, ignored", path.name)
            continue
        packs.append({
            "id": path.stem, "file": path.name,
            "kind": "basemap",  # the only kind of pack that exists so far
            "minzoom": header[100], "maxzoom": header[101], "bytes": size,
        })
    return packs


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
