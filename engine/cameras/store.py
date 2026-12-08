"""CameraStore: every camera MAATS knows, kept fresh and found fast.

    store = CameraStore(data_home() / "cameras", all_sources(),
                        switched_on=["es-dgt"], switched_off=[])
    await store.start()            # the cameras layer was switched on
    store.query((west, south, east, north), limit=500)   -> [Camera, ...]
    store.near(lat, lon, km=5, limit=20)                  -> [(Camera, km), ...]
    store.get("c:fi:C0150301")                            -> Camera or None
    store.describe("c:fi:C0150301")                       -> dict for the details panel
    store.status()                                        -> one dict per source
    store.page_policy()                                   -> what the page's CSP must allow
    await store.stop()             # the layer was switched off

Rules it keeps:

  * Nothing is contacted, and no file is read, before start(). start()
    returns at once: the cached lists are read and the stale ones fetched in
    the background.
  * A source is used if it is default_on and not in `switched_off`, or if it
    is opt-in (default_on False) and in `switched_on`. set_switches() changes
    that while running.
  * Each list is cached as <folder>/<source id>.json with the time it was
    fetched, and fetched again only when older than the source's
    list_max_age. Switching the layer off and on again fetches nothing.
  * A source that fails keeps its old list (state "stale") or has none (state
    "error"); the reason is in status(). It is tried again after 5 minutes,
    then 10, 20 and so on up to 6 hours, or as long as the service asked.
  * A list that comes back empty counts as a failure: a service that is down
    often answers with an empty list, and that must not wipe the map.
  * Pictures are never fetched or stored here.

Finding: cameras sit in a grid of half-degree cells. A box that crosses the
180 degree line is given the way the window gives it, west greater than east.
When a box holds more cameras than the limit, the same ones are returned every
time (each camera has a fixed rank), so markers do not flicker while panning;
cameras shown inside MAATS come before link-only ones.

View sources: a service too large for one list (Windy) is a ViewSource. It
is never fetched as a list and has no cache file. look(bbox, zoom) asks every
such source to cover the box in view; what it brings joins the same index, so
query(), near() and get() need not know the difference. describe_fresh() asks
such a source for picture addresses that work now.

Doubles: the link-only lists (OpenStreetMap above all) name many cameras that
an official source already shows inside MAATS. A link-only camera of one
source that stands within 30 metres of a picture, video or stream camera of
another is left out of the answers (it stays in its list and its cache).
The same goes for a view source's camera: Windy lists many of the official
road cameras again, and the official one is the one to show.
"""

import asyncio
import json
import logging
import math
import os
import time
import zlib
from pathlib import Path

import aiohttp

from .base import Busy, CameraSource
from .model import Camera

log = logging.getLogger(__name__)

CACHE_VERSION = 1
CELLS_PER_DEGREE = 2            # half-degree cells: about 55 km north to south
FIRST_RETRY = 5 * 60.0          # wait after the first failure; doubles each time
MAX_RETRY = 6 * 3600.0
FETCH_SECONDS = 300.0           # give up on one source's whole list after this
AT_ONCE = 3                     # sources fetched side by side (each talks to its own hosts)
MAX_SLEEP = 3600.0              # look at the clock at least this often
EARTH_KM = 6371.0
DOUBLE_METRES = 30.0            # a link-only camera this near an in-app one is the same camera
LOOK_SECONDS = 3.0              # how long an answer waits for a view source before going without
_FINE = 2000                    # cells per degree for finding doubles: about 55 m north to south


class _Entry:
    """What the store holds for one source."""

    def __init__(self, source: CameraSource):
        self.source = source
        self.cameras: list[Camera] = []
        self.fetched: float | None = None    # when the list in hand was fetched
        self.error = ""                      # why the last fetch failed ("" if it did not)
        self.failures = 0
        self.retry_at = 0.0                  # no new attempt before this time
        self.busy = False                    # a fetch is under way
        self.cache_read = False


class CameraStore:
    def __init__(self, folder: Path, sources: list[CameraSource],
                 switched_on=(), switched_off=(), clock=time.time):
        self.folder = Path(folder)
        self._entries: dict[str, _Entry] = {}
        for source in sources:
            if source.id in self._entries:
                raise ValueError(f"camera source id {source.id!r} is used twice")
            self._entries[source.id] = _Entry(source)
        self._on = set(switched_on)
        self._off = set(switched_off)
        self._clock = clock
        self._running = False
        self._task: asyncio.Task | None = None
        self._session: aiohttp.ClientSession | None = None
        self._wake = asyncio.Event()
        self._first_round = asyncio.Event()
        self._looks: set[asyncio.Task] = set()      # view sources being asked right now
        self._hidden = 0                 # link-only doubles left out (see the top of this file)
        self._by_id: dict[str, Camera] = {}
        self._grid: dict[tuple[int, int], list[Camera]] = {}
        # Called with no arguments whenever status() would answer differently
        # (a list arrived, a source failed), so the engine can tell the window.
        self.on_change = None

    # --------------------------------------------------------------- switches

    def enabled(self, source_id: str) -> bool:
        """Is this source in use (by default, or because the user switched it on)?"""
        entry = self._entries.get(source_id)
        if entry is None:
            return False
        if entry.source.default_on:
            return source_id not in self._off
        return source_id in self._on

    def set_switches(self, switched_on=(), switched_off=()) -> None:
        """The user's choice changed: ids of opt-in sources switched on, and
        of default sources switched off. Takes effect at once."""
        self._on, self._off = set(switched_on), set(switched_off)
        self._rebuild()
        self._wake.set()

    # ------------------------------------------- sources added at run time

    def has_source(self, source_id: str) -> bool:
        return source_id in self._entries

    def add_source(self, source: CameraSource) -> None:
        """A source that joins while the app runs (Windy, once the user saved
        a key in the Settings panel); one of the same id is replaced. It
        joins at once when the layer is on."""
        old = self._entries.get(source.id)
        self._entries[source.id] = _Entry(source)
        if old is not None:
            log.info("camera source %s replaced", source.id)
        self._rebuild()
        self._wake.set()
        self._changed()

    def remove_source(self, source_id: str) -> bool:
        """A source that leaves while the app runs: its cameras leave the map.
        Answers whether there was one."""
        if self._entries.pop(source_id, None) is None:
            return False
        self._rebuild()
        self._wake.set()
        self._changed()
        return True

    def forget_lists(self) -> None:
        """The saved lists were cleared (Settings panel, Data): forget the
        copies in memory too, so that each list is fetched again when the
        layer is next on (a source that failed lately still waits out its
        pause). Only while the layer is off."""
        if self._running:
            raise RuntimeError("the camera lists are in use")
        for entry in self._lists():
            entry.cameras, entry.fetched = [], None
            entry.cache_read = False
        self._rebuild()

    # ------------------------------------------------------- starting, stopping

    @property
    def running(self) -> bool:
        return self._running

    async def start(self) -> None:
        """The layer was switched on. Returns at once; the work is in the background."""
        if self._running:
            return
        self._running = True
        self._rebuild()
        self._task = asyncio.create_task(self._run())

    async def first_round(self) -> None:
        """Wait until the saved lists are read and every due list was tried
        once since start(). For tests and scripts; the engine never waits."""
        await self._first_round.wait()

    async def stop(self) -> None:
        """The layer was switched off: no more requests, and nothing to find.
        The lists stay in memory, so switching on again costs nothing."""
        self._running = False
        self._first_round.clear()
        task, self._task = self._task, None
        tasks = [*self._looks] + ([task] if task is not None else [])
        self._looks.clear()
        for running in tasks:
            running.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()
        for entry in self._entries.values():
            entry.busy = False
        self._rebuild()

    async def _run(self) -> None:
        try:
            while True:
                self._wake.clear()
                await self.refresh()
                self._first_round.set()
                pause = max(1.0, min(self._next_due() - self._clock(), MAX_SLEEP))
                try:
                    async with asyncio.timeout(pause):
                        await self._wake.wait()
                except TimeoutError:
                    pass
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the camera store stopped refreshing")

    def _next_due(self) -> float:
        """When the next list wants fetching."""
        times = [self._due_at(entry) for entry in self._lists() if self.enabled(entry.source.id)]
        return min(times, default=self._clock() + MAX_SLEEP)

    def _due_at(self, entry: _Entry) -> float:
        if entry.failures:
            return entry.retry_at
        if entry.fetched is None:
            return max(0.0, entry.retry_at)
        return max(entry.fetched + entry.source.list_max_age, entry.retry_at)

    def _lists(self) -> list[_Entry]:
        """The sources that come as one whole list (all but the view sources)."""
        return [entry for entry in self._entries.values() if not entry.source.view_driven]

    def _session_now(self) -> aiohttp.ClientSession:
        if self._session is None:
            # No cookies are kept: nothing a service sends is remembered.
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        return self._session

    # ----------------------------------------------------------- view sources

    async def look(self, bbox, zoom: float, wait: float = LOOK_SECONDS) -> None:
        """The window is looking at this box: let every view source in use
        fetch what it lacks there. Waits at most `wait` seconds; a slow
        service carries on in the background, and on_change tells when its
        cameras have arrived. Does nothing while the store is stopped."""
        if not self._running:
            return
        entries = [entry for entry in self._entries.values()
                   if entry.source.view_driven and self.enabled(entry.source.id)
                   and zoom >= entry.source.min_zoom]
        if not entries:
            return
        task = asyncio.create_task(self._look(entries, bbox, zoom))
        self._looks.add(task)
        task.add_done_callback(self._looks.discard)
        try:
            await asyncio.wait_for(asyncio.shield(task), max(0.0, wait))
        except TimeoutError:
            pass

    async def _look(self, entries: list[_Entry], bbox, zoom: float) -> None:
        session = self._session_now()

        async def one(entry: _Entry):
            before = (entry.source.error, entry.source.detail)

            def arrived():
                entry.cameras = entry.source.accept(entry.source.cameras())
                entry.fetched = entry.source.answered
                self._rebuild()
                self._changed()
            try:
                await entry.source.cover(session, bbox, zoom, arrived)
            except asyncio.CancelledError:
                raise
            except Exception:           # a view source must not raise; if it does, it is its own loss
                log.exception("camera source %s could not cover the view", entry.source.id)
            if (entry.source.error, entry.source.detail) != before:
                self._changed()
        await asyncio.gather(*(one(entry) for entry in entries))

    async def describe_fresh(self, camera_id: str) -> dict | None:
        """describe(), but a view source's camera is first asked for again,
        because its picture and player addresses stop working after a while."""
        camera = self._by_id.get(camera_id)
        if camera is None:
            return None
        source = self._entries[camera.source].source
        if not source.view_driven:
            return self.describe(camera_id)
        try:
            kept = source.accept([await source.fresh(self._session_now(), camera)])
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("camera source %s could not refresh a camera", source.id)
            kept = []
        return self.describe(camera_id, kept[0] if kept and kept[0].id == camera_id else camera)

    # ------------------------------------------------------------- refreshing

    async def refresh(self, force: bool = False) -> None:
        """One round: read the caches not yet read, then fetch every enabled
        source whose list is missing or too old (all of them if `force`).
        The background loop calls this; the tests call it directly."""
        entries = [entry for entry in self._lists() if self.enabled(entry.source.id)]
        unread = [entry for entry in entries if not entry.cache_read]
        if unread:
            for entry in unread:
                await asyncio.to_thread(self._read_cache, entry)
            self._rebuild()
            self._changed()
        now = self._clock()
        due = [entry for entry in entries
               if not entry.busy and (force or self._due_at(entry) <= now)]
        if not due:
            return
        self._session_now()
        gate = asyncio.Semaphore(AT_ONCE)

        async def one(entry: _Entry):
            async with gate:
                await self._fetch(entry)
        for entry in due:
            entry.busy = True
        self._changed()
        await asyncio.gather(*(one(entry) for entry in due))

    async def _fetch(self, entry: _Entry) -> None:
        source = entry.source
        try:
            async with asyncio.timeout(FETCH_SECONDS):
                cameras = source.accept(await source.fetch(self._session))
            if not cameras:
                raise ValueError("the list came back empty")
        except asyncio.CancelledError:
            entry.busy = False
            raise
        except Exception as error:
            entry.failures += 1
            wait = min(FIRST_RETRY * 2 ** (entry.failures - 1), MAX_RETRY)
            if isinstance(error, Busy):
                wait = max(wait, error.retry_after)
            entry.retry_at = self._clock() + wait
            entry.error = "no answer in time" if isinstance(error, TimeoutError) \
                else (str(error) or type(error).__name__)
            log.warning("camera source %s failed: %s (next try in %d s)", source.id, entry.error, wait)
        else:
            entry.cameras, entry.fetched = cameras, self._clock()
            entry.failures, entry.error, entry.retry_at = 0, "", 0.0
            try:
                await asyncio.to_thread(self._write_cache, entry)
            except OSError as error:           # a full disk must not cost the cameras
                log.warning("camera list %s could not be saved: %s", source.id, error)
            self._rebuild()
        finally:
            entry.busy = False
        self._changed()

    def _changed(self) -> None:
        if self.on_change is not None:
            try:
                self.on_change()
            except Exception:
                log.exception("the camera store's on_change failed")

    # -------------------------------------------------------------- the cache

    def _cache_path(self, entry: _Entry) -> Path:
        return self.folder / f"{entry.source.id}.json"

    def _read_cache(self, entry: _Entry) -> None:
        """Take the list saved last time, if it is sound. Never raises."""
        entry.cache_read = True
        if entry.fetched is not None:
            return                              # a fresh list is already in hand
        try:
            saved = json.loads(self._cache_path(entry).read_text(encoding="utf-8"))
            if saved["v"] != CACHE_VERSION or saved["source"] != entry.source.id:
                return
            fetched = float(saved["fetched"])
            cameras = entry.source.accept(
                camera for camera in map(Camera.from_dict, saved["cameras"]) if camera is not None)
        except (OSError, ValueError, KeyError, TypeError):
            return
        # A time in the future (the PC's clock was wrong) would keep the list for ever.
        if cameras and math.isfinite(fetched) and fetched <= self._clock():
            entry.cameras, entry.fetched = cameras, fetched

    def _write_cache(self, entry: _Entry) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        path = self._cache_path(entry)
        # Write beside the file and swap, so a crash never leaves half a file.
        draft = path.with_suffix(".json.tmp")
        draft.write_text(json.dumps({
            "v": CACHE_VERSION, "source": entry.source.id, "fetched": entry.fetched,
            "cameras": [camera.to_dict() for camera in entry.cameras],
        }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(draft, path)

    # -------------------------------------------------------------- the index

    def _rebuild(self) -> None:
        """Build the grid again from every enabled source (13,000 cameras take
        a few milliseconds). Empty while the store is stopped."""
        by_id: dict[str, Camera] = {}
        grid: dict[tuple[int, int], list[Camera]] = {}
        self._hidden = 0
        if self._running:
            used = [entry for entry in self._entries.values() if self.enabled(entry.source.id)]
            shown = [camera for entry in used for camera in entry.cameras]
            # The cameras that give way to a double: every link-only one, and
            # every camera of a view source.
            yielding = {entry.source.id for entry in used if entry.source.view_driven}
            # Where the other cameras shown inside MAATS stand, in a fine grid.
            in_app: dict[tuple[int, int], list[Camera]] = {}
            for camera in shown:
                if camera.mode != "link" and camera.source not in yielding:
                    in_app.setdefault(_fine(camera.lat, camera.lon), []).append(camera)
            for camera in shown:
                if (camera.mode == "link" or camera.source in yielding) and _is_double(camera, in_app):
                    self._hidden += 1
                    continue
                by_id[camera.id] = camera
                grid.setdefault(_cell(camera.lat, camera.lon), []).append(camera)
        self._by_id, self._grid = by_id, grid

    def _in_box(self, west: float, south: float, east: float, north: float) -> list[Camera]:
        """Every camera in a box that does not cross the 180 degree line."""
        south, north = max(south, -90.0), min(north, 90.0)
        west, east = max(west, -180.0), min(east, 180.0)
        if south > north or west > east:
            return []
        row0, col0 = _cell(south, west)
        row1, col1 = _cell(north, east)
        if (row1 - row0 + 1) * (col1 - col0 + 1) > len(self._grid):
            cells = [cameras for (row, col), cameras in self._grid.items()
                     if row0 <= row <= row1 and col0 <= col <= col1]
        else:
            cells = [self._grid[key] for row in range(row0, row1 + 1) for col in range(col0, col1 + 1)
                     if (key := (row, col)) in self._grid]
        return [camera for cameras in cells for camera in cameras
                if south <= camera.lat <= north and west <= camera.lon <= east]

    def _in_view(self, bbox) -> list[Camera]:
        """Every camera in a box as the window gives it (it may cross 180, or wrap)."""
        try:
            west, south, east, north = (float(value) for value in bbox)
        except (TypeError, ValueError):
            return []
        if not all(math.isfinite(value) for value in (west, south, east, north)):
            return []
        if abs(east - west) >= 360.0:
            return self._in_box(-180.0, south, 180.0, north)
        west, east = _wrap(west), _wrap(east)
        if west <= east:
            return self._in_box(west, south, east, north)
        return self._in_box(west, south, 180.0, north) + self._in_box(-180.0, south, east, north)

    # ------------------------------------------------------------ the answers

    def query(self, bbox, limit: int = 500, zoom: float | None = None) -> list[Camera]:
        """The cameras inside (west, south, east, north), at most `limit`.
        West greater than east means the box crosses the 180 degree line.
        With a `zoom`, only the cameras of sources shown at that zoom (each
        source's min_zoom): zoomed out, that is a short hand-picked list, read
        from its own few cameras instead of the whole grid."""
        if zoom is not None:
            entries = [entry for entry in self._entries.values() if self.enabled(entry.source.id)]
            if any(zoom < entry.source.min_zoom for entry in entries):
                shown = [camera for entry in entries if zoom >= entry.source.min_zoom
                         for camera in entry.cameras if self._by_id.get(camera.id) is camera]
                found = [camera for camera in shown if _holds(bbox, camera.lat, camera.lon)]
                if len(found) > limit:
                    found.sort(key=_rank)
                    del found[max(0, limit):]
                return found
        found = self._in_view(bbox)
        if len(found) > limit:
            found.sort(key=_rank)
            del found[max(0, limit):]
        return found

    def near(self, lat: float, lon: float, km: float, limit: int = 20) -> list[tuple[Camera, float]]:
        """The cameras within `km` of a point, nearest first, each with its distance in km."""
        if not (-90.0 <= lat <= 90.0) or not math.isfinite(lon) or not km > 0:
            return []
        reach = math.degrees(km / EARTH_KM)                 # degrees of latitude
        south, north = lat - reach, lat + reach
        shrink = math.cos(math.radians(min(89.9, max(abs(south), abs(north)))))
        wide = reach / shrink if shrink > 0 else 360.0
        if north >= 90.0 or south <= -90.0 or wide >= 180.0:
            box = (-180.0, south, 180.0, north)             # round a pole: every longitude
        else:
            box = (lon - wide, south, lon + wide, north)
        found = [(camera, _distance_km(lat, lon, camera.lat, camera.lon)) for camera in self._in_view(box)]
        found = [(camera, round(distance, 2)) for camera, distance in found if distance <= km]
        found.sort(key=lambda pair: (pair[1], pair[0].id))
        return found[:max(0, limit)]

    def get(self, camera_id: str) -> Camera | None:
        """One camera by its id ("c:<source>:<their id>"), or None."""
        return self._by_id.get(camera_id)

    def describe(self, camera_id: str, camera: Camera | None = None) -> dict | None:
        """The full record of one camera plus what must be shown with it: its
        source's label, credit, link and licence. None if unknown. (`camera`
        is a fresher copy of the same camera, from describe_fresh.)"""
        if camera is None:
            camera = self._by_id.get(camera_id)
        if camera is None:
            return None
        entry = self._entries[camera.source]
        source = entry.source
        # What the source adds of its own: Windy's player, a YouTube stream's
        # operator and delay (sources/youtube_streams.py).
        more = source.more_about(camera)
        # list_fetched (seconds since 1970): some terms ask for "the date
        # obtained" beside the credit (Iceland, Lyon).
        return {**camera.to_dict(), "source_label": source.label, "credit": source.credit,
                "credit_link": source.link, "licence": source.licence, "list_fetched": entry.fetched,
                **more}

    def count(self) -> int:
        """How many cameras can be found right now."""
        return len(self._by_id)

    def hidden_doubles(self) -> int:
        """How many link-only cameras are left out as doubles of in-app ones."""
        return self._hidden

    def status(self) -> list[dict]:
        """One entry per source, switched on or not, in the shape of the
        `sources` list of the contract, plus what only cameras have.

        state: "off" (not in use, or the layer is off), "connecting" (first
        list on its way), "live", "stale" (showing an older list because the
        last fetch failed), "error" (no list at all).
        """
        now = self._clock()
        answer = []
        for entry in self._entries.values():
            source = entry.source
            used = self._running and self.enabled(source.id)
            if source.view_driven:
                answer.append(self._view_status(entry, used, now))
                continue
            if not used:
                state = "off"
            elif entry.failures:
                state = "stale" if entry.cameras else "error"
            elif entry.cameras:
                state = "live"
            else:
                state = "connecting"
            detail = ""
            if used and entry.failures:
                again = max(1, round((entry.retry_at - now) / 60.0))
                kept = "showing the saved list" if entry.cameras else "no cameras yet"
                detail = f"{source.label}: {entry.error}; {kept}, trying again in {again} min"
            answer.append({
                "id": source.id, "label": source.label, "kind": "cameras",
                "state": state, "detail": detail, "error": entry.error if used else "",
                "count": len(entry.cameras) if used else 0,
                # Whole seconds since the list in hand was fetched.
                "age": int(now - entry.fetched) if used and entry.fetched is not None else None,
                "credit": source.credit, "link": source.link,
                "credit_detail": f"{source.label}: {source.credit}"
                                 + (f" ({source.licence})" if source.licence else ""),
                "licence": source.licence,
                "default_on": source.default_on, "enabled": self.enabled(source.id),
            })
        return answer

    def _view_status(self, entry: _Entry, used: bool, now: float) -> dict:
        """The status entry of a view source. It is "live" as soon as it is in
        use: it has nothing to fetch until the map is zoomed in somewhere."""
        source = entry.source
        if not used:
            state = "off"
        elif source.error:
            state = "stale" if entry.cameras else "error"
        else:
            state = "live"
        return {
            "id": source.id, "label": source.label, "kind": "cameras",
            "state": state, "detail": source.detail if used else "",
            "error": source.error if used else "",
            "count": len(entry.cameras) if used else 0,
            "age": int(now - source.answered) if used and source.answered is not None else None,
            "credit": source.credit, "link": source.link,
            "credit_detail": f"{source.label}: {source.credit}"
                             + (f" ({source.licence})" if source.licence else ""),
            "licence": source.licence,
            "default_on": source.default_on, "enabled": self.enabled(source.id),
        }

    def media_hosts(self, enabled_only: bool = False) -> list[str]:
        """The hosts the window may load pictures and video from, for the
        page's Content-Security-Policy. By default every known source's, so
        the page need not be loaded again when an opt-in source is switched on."""
        hosts = set()
        for entry in self._entries.values():
            if not enabled_only or self.enabled(entry.source.id):
                hosts.update(entry.source.page_hosts())
        return sorted(hosts)

    def page_policy(self, enabled_only: bool = False) -> dict[str, list[str]]:
        """What the page's Content-Security-Policy must allow for cameras, as
        lists of CSP sources ready to be joined with spaces:

            "img-src"      still pictures
            "media-src"    live video (add "blob:" yourself, hls.js needs it)
            "connect-src"  the same hosts again: hls.js fetches the video itself
            "frame-src"    YouTube's player

        By default for every known source (see media_hosts)."""
        parts: dict[str, set[str]] = {"img": set(), "media": set(), "frame": set()}
        for entry in self._entries.values():
            if not enabled_only or self.enabled(entry.source.id):
                for part, allowed in entry.source.policy().items():
                    parts[part].update(allowed)
        return {"img-src": sorted(parts["img"]), "media-src": sorted(parts["media"]),
                "connect-src": sorted(parts["media"]), "frame-src": sorted(parts["frame"])}


def _cell(lat: float, lon: float) -> tuple[int, int]:
    return math.floor(lat * CELLS_PER_DEGREE), math.floor(lon * CELLS_PER_DEGREE)


def _wrap(lon: float) -> float:
    """A longitude brought into -180..180 (180 itself stays 180)."""
    if -180.0 <= lon <= 180.0:
        return lon
    return (lon + 180.0) % 360.0 - 180.0


def _holds(bbox, lat: float, lon: float) -> bool:
    """Is the point inside a box as the window gives it (it may cross 180, or wrap)?
    The same rule as CameraStore._in_view, for one point."""
    try:
        west, south, east, north = (float(value) for value in bbox)
    except (TypeError, ValueError):
        return False
    if not all(math.isfinite(value) for value in (west, south, east, north)):
        return False
    if not max(south, -90.0) <= lat <= min(north, 90.0):
        return False
    if abs(east - west) >= 360.0:
        return True
    west, east = _wrap(west), _wrap(east)
    if west <= east:
        return west <= lon <= east
    return lon >= west or lon <= east


def _rank(camera: Camera) -> tuple[bool, int]:
    """Which cameras stay when there are too many: those shown inside MAATS
    before the link-only ones, and within each a fixed, evenly scattered
    number per camera."""
    return camera.mode == "link", zlib.crc32(camera.id.encode())


def _fine(lat: float, lon: float) -> tuple[int, int]:
    return math.floor(lat * _FINE), math.floor(lon * _FINE)


def _is_double(link: Camera, in_app: dict) -> bool:
    """Does a camera of ANOTHER source, shown inside MAATS, stand within
    DOUBLE_METRES of this link-only one?"""
    row, col = _fine(link.lat, link.lon)
    # One fine cell is about 55 m tall, but narrow near the poles: look wider there.
    reach = min(8, math.ceil(1.0 / max(0.125, math.cos(math.radians(link.lat)))))
    for near_row in (row - 1, row, row + 1):
        for near_col in range(col - reach, col + reach + 1):
            for camera in in_app.get((near_row, near_col), ()):
                if camera.source != link.source and \
                        _distance_km(link.lat, link.lon, camera.lat, camera.lon) * 1000.0 <= DOUBLE_METRES:
                    return True
    return False


def _distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance (haversine)."""
    a, b = math.radians(lat1), math.radians(lat2)
    half = (math.sin((b - a) / 2) ** 2
            + math.cos(a) * math.cos(b) * math.sin(math.radians(lon2 - lon1) / 2) ** 2)
    return 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(half)))
