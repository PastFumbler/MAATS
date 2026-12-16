"""The map registry (docs/SERVER.md, "The maps and their notes files").

Two maps only: "street" (gzip vector tiles, zoom 0-13) and "satellite"
(WebP tiles, zoom 0-10). Each is one .pmtiles file with a notes file next to
it (<file>.json: build, source, cut command, SHA-256). At start and on
SIGHUP each file's header and root directory are read; the file itself is
opened at its first tile, and must then still be the very file that was
checked (else it is "damaged" until the next SIGHUP). A file swapped in by a
rename is picked up on SIGHUP and the old one closed once no request still
reads it. Damage found while serving stays until the file itself changes.

States: ready, "missing" (the file or its notes are not there), "damaged"
(not a readable file of the right kind, or bad notes), "licence-check"
(satellite, until the owner records the check in the settings).

Log lines name the map and its state only: never a tile's place.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path

from . import config
from .pmtilesread import Damaged, Header, Reader, identity_of, read_start

log = logging.getLogger("maats.server.maps")

BUILD = re.compile(r"^[A-Za-z0-9._-]{1,40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
NOTES_MOST = 64 * 1024
TILE_SIZE = 512


@dataclass(frozen=True)
class Kind:
    id: str
    kind: str
    tiles: str
    ext: str
    content_type: str
    tile_type: int
    tile_compression: int
    compression: str
    credit: str
    link: str
    licence: str
    words: str


KINDS = {
    "street": Kind("street", "basemap", "vector", "mvt", "application/vnd.mapbox-vector-tile", 1, 2, "gzip",
                   "© OpenStreetMap contributors, Protomaps", "https://www.openstreetmap.org/copyright",
                   "Open Database License (ODbL) 1.0", "gzip vector tiles"),
    "satellite": Kind("satellite", "satellite", "webp", "webp", "image/webp", 4, 1, "none",
                      "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory",
                      "https://versatiles.org/sources/",
                      "Open data: CC BY 4.0 (Sentinel-2 Global Mosaic) and public domain (NASA Blue Marble)",
                      "uncompressed WebP tiles"),
}


class MapState:
    """One offered map as last checked."""

    def __init__(self, setting: config.MapSetting, folder: Path) -> None:
        self.setting = setting
        self.kind = KINDS[setting.id]
        self.path = folder / setting.file
        self.notes_path = folder / (setting.file + ".json")
        self.why: str | None = "missing"
        self.problem = ""
        self.header: Header | None = None
        self.build: str | None = None
        self.identity: tuple | None = None
        self.reader: Reader | None = None
        self.retired = False                   # a reload put a newer state in its place

    @property
    def id(self) -> str:
        return self.setting.id

    def entry(self) -> dict:
        """This map's entry in index.json."""
        header = self.header if self.why in (None, "licence-check") else None
        return {
            "id": self.id, "kind": self.kind.kind, "tiles": self.kind.tiles, "compression": self.kind.compression,
            "minzoom": header.minzoom if header else None, "maxzoom": header.maxzoom if header else None,
            "tile_size": TILE_SIZE,
            "bounds": [round(value, 7) for value in header.bounds] if header else None,
            "build": self.build if header else None,
            "path": f"/maps/v1/{self.id}/{{z}}/{{x}}/{{y}}.{self.kind.ext}",
            "ready": self.why is None, "why": self.why,
            "credit": self.kind.credit, "link": self.kind.link, "licence": self.kind.licence,
        }


def read_notes(path: Path) -> str:
    """The build named in a notes file; raises Damaged when the notes are not valid."""
    raw = path.read_bytes()
    if len(raw) > NOTES_MOST:
        raise Damaged("the notes file is too big")
    try:
        notes = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise Damaged("the notes file is not valid JSON") from None
    if not isinstance(notes, dict):
        raise Damaged("the notes file is not a JSON object")
    build = notes.get("build")
    if not isinstance(build, str) or not BUILD.match(build):
        raise Damaged("the notes file has no valid build")
    for name in ("source", "cut", "sha256"):
        if name in notes and not isinstance(notes[name], str):
            raise Damaged(f"the notes' {name} is not text")
    if "sha256" in notes and not SHA256.match(notes["sha256"]):
        raise Damaged("the notes' sha256 is not 64 lower-case hex digits")
    return build


class Registry:
    def __init__(self, settings: config.Config) -> None:
        self.settings = settings
        self._lock = threading.Lock()
        self.maps: dict[str, MapState] = {}

    def get(self, map_id: str) -> MapState | None:
        """An offered map, or None."""
        return self.maps.get(map_id)

    def load(self) -> None:
        """Checks every offered map (at start and on SIGHUP). The hand-over from the old
        state to the new one is made under the registry's lock, so a tile being read in a
        worker thread meanwhile either holds the old file open until it is done, or finds
        the old state retired and asks again (`Damaged`)."""
        for map_id, setting in self.settings.maps.items():
            if not setting.offered:
                continue
            state = MapState(setting, self.settings.maps_folder)
            self._check(state)
            with self._lock:
                old = self.maps.get(map_id)
                if old is not None:
                    same_file = state.identity is not None and state.identity == old.identity
                    if same_file and old.why == "damaged" and old.header is not None \
                            and state.why in (None, "licence-check"):
                        state.why, state.problem = old.why, old.problem    # found while serving: kept until the file changes
                    old.retired = True
                    if old.reader is not None:
                        if same_file and state.why in (None, "licence-check"):
                            state.reader = old.reader          # the same file: keep it open
                        else:
                            old.reader.retire()
                        old.reader = None
                self.maps[map_id] = state
            if old is None or (old.why, old.build, old.problem) != (state.why, state.build, state.problem):
                self._say(state)

    def _check(self, state: MapState) -> None:
        try:
            source = open(state.path, "rb")
        except FileNotFoundError:
            state.why = "missing"
            return
        except OSError as problem:
            state.why, state.problem = "damaged", f"the file cannot be read ({type(problem).__name__})"
            return
        with source:                           # one open file: the one checked is the one whose identity is kept
            try:
                state.identity = identity_of(os.fstat(source.fileno()))
                if not state.notes_path.is_file():
                    state.why = "missing"
                    return
                state.build = read_notes(state.notes_path)
                header, _root = read_start(source)
                if header.tile_type != state.kind.tile_type or header.tile_compression != state.kind.tile_compression:
                    raise Damaged(f"the file does not hold {state.kind.words}")
            except Damaged as problem:
                state.why, state.problem = "damaged", str(problem)
                return
            except OSError as problem:
                state.why, state.problem = "damaged", f"the file cannot be read ({type(problem).__name__})"
                return
        state.header = header
        state.why = "licence-check" if state.id == "satellite" and not state.setting.licence_checked else None

    @staticmethod
    def _say(state: MapState) -> None:
        if state.why is None:
            log.info("%s: ready (build %s, zoom %d-%d)", state.id, state.build, state.header.minzoom,
                     state.header.maxzoom)
        elif state.why == "licence-check":
            log.info("%s: file ready (build %s); not served until the licence check is recorded", state.id,
                     state.build)
        elif state.why == "missing":
            log.warning("%s: missing (the map file or its notes file is not there)", state.id)
        else:
            log.error("%s: damaged: %s", state.id, state.problem)

    def mark_damaged(self, state: MapState, problem: str) -> None:
        """A file found damaged while serving: its tiles answer 503 until it is replaced (and SIGHUP;
        a SIGHUP with the same file keeps it damaged)."""
        if state.why == "damaged":
            return
        state.why, state.problem = "damaged", problem
        self._say(state)

    def health_why(self) -> str | None:
        """None while every offered map can be served (or waits only for its licence check)."""
        whys = {state.why for state in self.maps.values()}
        if "damaged" in whys:
            return "damaged"
        if "missing" in whys:
            return "missing"
        return None

    def read(self, state: MapState, z: int, x: int, y: int) -> bytes | None:
        """A tile's bytes as stored, or None (run in a worker thread). Raises Damaged."""
        with self._lock:
            if state.retired:
                raise Damaged("the file was replaced")
            reader = state.reader
            if reader is None:
                reader = state.reader = Reader(state.path, identity=state.identity, expect=state.header)
            reader.acquire()
        try:
            return reader.tile(z, x, y)
        finally:
            reader.release()

    def close(self) -> None:
        with self._lock:
            for state in self.maps.values():
                state.retired = True
                if state.reader is not None:
                    state.reader.retire()
                    state.reader = None
