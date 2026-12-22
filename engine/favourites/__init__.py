"""Favourites, part 1 (docs/ARCHITECTURE.md, "Favourites (part 1)").

The user stars ships and planes; the app keeps where each one is seen while
it runs, from what it ALREADY receives: the ITEMs the engine sends the
window anyway (Engine._send_changes hands them to see()). No feed is asked
anything for a favourite, and nothing is kept while the app is closed.

This module holds the starred set in memory, the recorder (how often a
position is kept, and the hiding rule), the list's answer and the websocket
message. The file itself is store.py's, and every job on it runs in order on
ONE worker thread, never on the engine's loop.

The hiding rule: a plane its feed marks as hidden at its owner's request
(Source.hidden) can never be starred, nothing of it is ever recorded, and a
starred plane that becomes hidden loses at once every position kept of it,
in memory and in the file. Its entry stays (so the user sees why it went
quiet and can remove it), with no time and no place.

Part 1b (docs/ARCHITECTURE.md, "Favourites (part 1b): export and import"): every favourite and its positions
go into one file where the user chooses (exchange.py is the file's format), and such a file is merged back in
on the worker, in one transaction (store.merge). The engine asks Windows' own Save or Open box for the path;
nothing here opens one.

Part 2 (docs/ARCHITECTURE.md, "Favourites (part 2)"): one favourite's trips (trips.py works them out from its
points), its path for the map (thinned) and its own CSV or GPX file. Its points are read on the same one worker,
and the hiding rule comes first: a hidden plane has no trips, no path and no file.
"""

import asyncio
import copy
import logging
import math
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .. import __version__
from ..protocol import I_ALT, I_COURSE, I_ID, I_KIND, I_LAT, I_LON, I_NAME, I_SPEED, I_TS, KIND_PLANE, KIND_SHIP
from . import exchange, trips as trips_module
from .store import FAVOURITES_MOST, KEEP_DAYS, LAST_COLUMNS, Merged, Store, TooMany, Unavailable

log = logging.getLogger(__name__)

# How often a position is kept, per favourite: at most one point every SHIP_EVERY_S (a ship) or
# PLANE_EVERY_S (a plane); none while it stays within SAME_PLACE_M of the last one kept, but one
# every STILL_EVERY_S even then, so that a long stop shows where it began and ended.
SHIP_EVERY_S = 60
PLANE_EVERY_S = 15
STILL_EVERY_S = 30 * 60
SAME_PLACE_M = {"ship": 30.0, "plane": 150.0}
# Writes: every FLUSH_S, or once FLUSH_POINTS wait; at most PENDING_MOST wait in memory while the file
# cannot be written (the oldest go first).
FLUSH_S = 60
FLUSH_POINTS = 500
PENDING_MOST = 20_000
SWEEP_S = 10                    # the hiding rule's sweep, and a flush when one is due
TRIM_EVERY_S = 3600             # the trim by age
MOVING_KN = 0.5                 # slower than this is "stopped"
NEAR_KM = 30.0
NEAR_KINDS = ("port", "town")
NEAR_CACHE_MOST = 4000

KIND_NAMES = {KIND_SHIP: "ship", KIND_PLANE: "plane"}
LAYER_OF = {"ship": "ships", "plane": "planes"}
_ID = re.compile(r"(s):([0-9]{1,9})|(p):(~?[0-9a-f]{6})")

# The words (the window shows them as they are).
HIDDEN_WORDS = "Hidden at its owner's request: it cannot be a favourite"
HIDDEN_STARRED_WORDS = "Hidden at its owner's request: nothing about it is recorded. You can remove it."
NO_ADDRESS_WORDS = "This plane sends no fixed address, so it cannot be followed over time"
FULL_WORDS = f"You have {FAVOURITES_MOST} favourites, the most there can be. Remove one first."
NEWER_WORDS = "Your favourites were saved by a newer version of Planeteer - MAATS. Update to use them."
NOT_HELD_WORDS = "Not in the picture now: a ship or plane can be starred while the app receives it."
BAD_ID_WORDS = "That is not the id of a ship or a plane."
NOT_SAVED_WORDS = "Your favourites could not be saved on this PC just now. Try again in a minute."
NOT_STARRED_WORDS = "That is not one of your favourites."
# Export and import (part 1b).
NOTHING_TO_EXPORT_WORDS = "You have no favourites to export yet."
NOT_READ_WORDS = "Your favourites could not be read just now. Try again in a minute."
NOT_WRITTEN_WORDS = "The file could not be saved there. Choose another place or name, then try again."
NOT_IMPORTED_WORDS = ("Nothing was imported: your favourites could not be saved on this PC just now. "
                      "Try again in a minute.")

# One favourite's trips, path and file (part 2).
HIDDEN_ONE_WORDS = "Hidden at its owner's request: nothing about it is recorded."
NOTHING_RECORDED_WORDS = "Nothing is recorded for it in that time, so there is nothing to export."
NOT_WRITTEN_ONE_WORDS = NOT_WRITTEN_WORDS
CHANGED_WORDS = ("Its recorded positions changed while the Save box was open (cleared, removed, or hidden at its "
                 "owner's request), so nothing was exported. Try again.")
TRIPS_LIMIT = 100                        # GET /api/favourites/<id>/trips without ?limit=
# The places a trip's ends are named after: the nearest of the first kinds within the first distance, else of the
# next (from the place lists on this PC; none: no name, the window shows the point).
TRIP_PLACES = {"ship": ((("port",), 10.0), (("town",), 30.0)),
               "plane": ((("airport",), 8.0), (("town",), 30.0))}
EXPORT_TYPES = {"csv": ("CSV (*.csv)", "All files (*.*)"), "gpx": ("GPX (*.gpx)", "All files (*.*)")}

# The engine's Save and Open boxes (engine/app.py): "save" is Export's, "open" Import's.
FILE_BOX_WORDS = {
    "save": {"none": "Export is only available in the app's own window.",
             "failed": "Windows' Save box could not be opened.",
             "cancelled": "Not exported: the Save box was closed."},
    "open": {"none": "Import is only available in the app's own window.",
             "failed": "Windows' Open box could not be opened.",
             "cancelled": "Not imported: the Open box was closed."},
    "busy": "A Save or Open box is already open. Finish with it first.",
}


def plural(count: int, one: str, many: str) -> str:
    return f"{count:,} {one if count == 1 else many}"


def exported_words(favourites: int, points: int) -> str:
    return f"Exported {plural(favourites, 'favourite', 'favourites')} and {plural(points, 'position', 'positions')}."


def imported_words(added: int, updated: int, points: int) -> str:
    if not (added or updated or points):
        return "Nothing new: everything in the file was already in your Favourites."
    return (f"Added {plural(added, 'favourite', 'favourites')}, updated {updated:,}, "
            f"{plural(points, 'position', 'positions')} added.")


def exported_one_words(what: str, count: int) -> str:
    return (f"Exported {plural(count, 'trip', 'trips')}." if what == "trips"
            else f"Exported {plural(count, 'position', 'positions')}.")


def export_name(fav_name: str | None, ident: str, fmt: str, what: str, now: float) -> str:
    """The name offered in the Save box: the app's, the favourite's (letters, digits, spaces and - only), what it
    holds and the day (UTC)."""
    plain = " ".join(re.sub(r"[^0-9A-Za-z -]+", " ", fav_name or "").split())[:40].strip(" -") or ident
    day = time.strftime("%Y-%m-%d", time.gmtime(now))
    return f"Planeteer-MAATS {plain} {'trips' if what == 'trips' else 'positions'} {day}.{fmt}"


def too_many_words(would: int) -> str:
    return (f"Nothing was imported: that would make {would:,} favourites, and {FAVOURITES_MOST} is the most. "
            "Remove some first.")


def _put_together(stored: list, waiting: list, kind: str) -> list:
    """The points in the file and those still waiting in memory (the file's win on the same second), in time
    order and cleaned (trips.clean). Run in a thread: a year of positions takes a moment."""
    held = {point[0]: tuple(point) for point in stored}
    for point in waiting:
        held.setdefault(point[0], point)
    return trips_module.clean([held[t] for t in sorted(held)], kind)


def parse_id(object_id) -> tuple[str, str] | None:
    """("ship", MMSI) or ("plane", address) for a ship's or plane's id, else None."""
    if not isinstance(object_id, str):
        return None
    match = _ID.fullmatch(object_id)
    if not match:
        return None
    return ("ship", match.group(2)) if match.group(1) else ("plane", match.group(4))


def window_id(kind: str, ident: str) -> str:
    return ("s:" if kind == "ship" else "p:") + ident


def metres(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distance on the earth, close enough for "has it moved" (haversine)."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6_371_000.0 * math.asin(min(1.0, math.sqrt(a)))


@dataclass
class Fav:
    id: str
    kind: str
    ident: str
    name: str | None
    added: int
    hidden: bool = False
    # The last position seen: LAST_COLUMNS -> value; None when none is known.
    last: dict | None = None
    # The last point kept (t, lat, lon): the spacing and "same place" are measured from it.
    ref: tuple[int, float, float] | None = None
    stored: tuple[int, int | None] = (0, None)       # points in the file, and the oldest one's time
    gen: int = 0                                     # bumped whenever its positions are dropped
    purge_due: bool = False                          # its positions must still go from the file
    # Its trips worked out last ((generation, points, newest t), trips): not worked out again while that stays.
    trips_memo: tuple | None = None


class Favourites:
    """The starred ships and planes, and the recorder."""

    def __init__(self, folder: Path, world, source_of: Callable, layers: dict, places=None,
                 version: str = __version__, clock: Callable[[], float] = time.time):
        self.world = world
        self.source_of = source_of               # object id -> the Source that owns it now, or None
        self.layers = layers                     # the engine's layer switches (read only)
        self.places = places
        self.clock = clock
        self.store = Store(folder, version)
        self._worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="favourites")
        self._favs: dict[str, Fav] = {}
        self._pending: list[tuple[str, int, tuple]] = []       # (id, gen, store point), oldest first
        self._dirty: set[str] = set()                           # last position or name changed since a flush
        self.problem: str | None = None                         # "newer" or "set-aside"
        self.unsaved = False
        self.rev = 0
        self.on_change: Callable[[], None] = lambda: None
        # Told the object id of a starred plane the moment it becomes hidden (the World briefing forgets it).
        self.on_hidden: Callable[[str], None] = lambda _object_id: None
        self._flushed_at = clock()
        self._trimmed_at = clock()
        self._near: dict[tuple[float, float], str | None] = {}
        self._tasks: set[asyncio.Task] = set()
        self._flushing: asyncio.Task | None = None
        self._unread = False                     # the file could not be read at the start: tried again
        self._closing = False                    # close() has begun: nothing new is started
        self._closed = False
        # Held by an import (from its first write to what it changed in memory), a star, a removal and Clear,
        # so that none of them runs while another is half done: a favourite removed or cleared while a merge
        # runs would otherwise come back in memory (or keep a last position) from the merge's rows.
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------ plumbing

    async def _run(self, work, *args):
        """One job on the file, after every job handed over before it. Once closed, every job fails as a
        locked file would (each caller already says so and keeps what it must)."""
        if self._closed:
            raise sqlite3.OperationalError("the favourites are closed")
        try:
            return await asyncio.get_running_loop().run_in_executor(self._worker, work, *args)
        except RuntimeError as error:                    # the worker was shut down meanwhile
            raise sqlite3.OperationalError("the favourites are closed") from error

    def _spawn(self, work) -> None:
        if self._closing:
            work.close()                                 # close() does what is left itself
            return
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _changed(self) -> None:
        self.rev += 1
        try:
            self.on_change()
        except Exception:
            log.exception("favourites: telling the windows failed")

    def hidden_now(self, object_id: str) -> bool:
        """The hiding rule, as the feed that has the plane says now (False for a ship, or one not held)."""
        if not object_id.startswith("p:"):
            return False
        source = self.source_of(object_id)
        try:
            return source is not None and bool(source.hidden(object_id))
        except Exception:
            log.exception("favourites: the hiding rule could not be asked")
            return True                             # when in doubt, nothing is kept

    def starred(self) -> list[str]:
        """The ids starred and not hidden now (the websocket message: the hover card's star)."""
        return [fav.id for fav in self._favs.values() if not fav.hidden]

    def message(self) -> dict:
        return {"t": "favourites", "rev": self.rev, "starred": self.starred()}

    # ------------------------------------------------------------ start and end

    async def start(self) -> None:
        """Reads the file back if there is one (in the worker). No file: nothing until the first star."""
        try:
            opened = await self._run(self.store.open, self.clock())
        except (sqlite3.Error, OSError) as error:
            # Locked or unreadable just now: read again by the sweep (or at the next star) until it works.
            log.warning("favourites could not be read: %s", type(error).__name__)
            self.unsaved = True
            self._unread = True
            return
        self._take_opened(opened)

    def _take_opened(self, opened) -> None:
        """The favourites the file holds, added to those in memory (a later read adds only those not there)."""
        if opened.problem:
            self.problem = opened.problem
        added = 0
        for row in opened.favourites:
            object_id = window_id(row["kind"], row["ident"])
            if object_id in self._favs:
                continue
            fav = Fav(id=object_id, kind=row["kind"], ident=row["ident"],
                      name=row["name"], added=row["added_utc"], hidden=bool(row["hidden"]))
            if not fav.hidden and row["last_utc"] is not None:
                fav.last = {column: row[column] for column in LAST_COLUMNS}
                fav.ref = (row["last_utc"], row["last_lat"], row["last_lon"])
            self._favs[fav.id] = fav
            added += 1
        self._apply_counts(opened.counts)
        if added:
            log.info("favourites: %d read back", added)
            self._changed()

    async def _read_back(self) -> None:
        """The file could not be read at the start: tried again (quietly; the sweep tries every SWEEP_S)."""
        try:
            opened = await self._run(self.store.read_back, self.clock())
        except Unavailable:
            self._unread = False
            self.problem = "newer"
            return
        except (sqlite3.Error, OSError):
            return
        self._unread = False
        if not self._pending and not self._dirty:
            self.unsaved = False
        self._take_opened(opened)

    async def close(self) -> None:
        """At the app's end: a hidden plane's purge still due is done, what waits is written, and the file
        closed. From its first step nothing new is recorded or started (see, the sweep and the hiding rule's
        jobs stop), so that nothing is lost to a job begun after the last write."""
        if self._closed or self._closing:
            return
        self._closing = True
        if self._flushing is not None:
            await asyncio.gather(self._flushing, return_exceptions=True)
        await asyncio.gather(*list(self._tasks), return_exceptions=True)
        # A purge that failed (the file was locked) and waits for the sweep: tried once more now, or a plane
        # hidden at its owner's request would keep its positions on disk until it is next received.
        for fav in list(self._favs.values()):
            if fav.purge_due:
                await self._purge(fav)
        await self.flush()
        self._closed = True
        try:
            await asyncio.get_running_loop().run_in_executor(self._worker, self.store.close)
        except sqlite3.Error as error:
            log.warning("favourites could not be closed: %s", type(error).__name__)
        self._worker.shutdown(wait=True)

    # ------------------------------------------------------------ the recorder

    def see(self, items: list[list]) -> None:
        """The ITEMs the engine is about to send the window: those of a favourite may be kept."""
        if not self._favs or self._closing:
            return
        favs = self._favs
        for item in items:
            fav = favs.get(item[I_ID])
            if fav is not None:
                self._take(fav, item)

    def _take(self, fav: Fav, item: list) -> None:
        if fav.kind == "plane" and self.hidden_now(fav.id):
            self._hide(fav)
            return
        if fav.hidden:
            self._unhide(fav)
        name = item[I_NAME]
        if isinstance(name, str) and name and name != fav.name:
            fav.name = name
            self._dirty.add(fav.id)
        t = int(round(item[I_TS]))
        if fav.last is not None and t <= fav.last["last_utc"]:
            return
        lat, lon, speed, course = item[I_LAT], item[I_LON], item[I_SPEED], item[I_COURSE]
        alt = item[I_ALT] if fav.kind == "plane" and len(item) > I_ALT else None
        alt = int(round(alt)) if isinstance(alt, (int, float)) else None
        fav.last = {"last_utc": t, "last_lat": lat, "last_lon": lon, "last_speed_kn": speed,
                    "last_course": course, "last_alt_ft": alt}
        self._dirty.add(fav.id)
        if fav.ref is not None:
            gap = t - fav.ref[0]
            if gap < (PLANE_EVERY_S if fav.kind == "plane" else SHIP_EVERY_S):
                return
            if metres(fav.ref[1], fav.ref[2], lat, lon) < SAME_PLACE_M[fav.kind] and gap < STILL_EVERY_S:
                return
        fav.ref = (t, lat, lon)
        self._pending.append((fav.id, fav.gen, (fav.kind, fav.ident, t, lat, lon, speed, course, alt)))
        if len(self._pending) > PENDING_MOST:
            del self._pending[:len(self._pending) - PENDING_MOST]
        if len(self._pending) >= FLUSH_POINTS and not self.unsaved:
            self.flush_soon()                   # (while writes fail, the sweep tries again every FLUSH_S)

    def _hide(self, fav: Fav) -> None:
        """The hiding rule, at once: its waiting points and last position go from memory, it is marked
        hidden, and the file loses every position of it (a job of its own, not batched)."""
        was = fav.hidden
        self._pending = [entry for entry in self._pending if entry[0] != fav.id]
        fav.last = None
        fav.ref = None
        fav.hidden = True
        fav.stored = (0, None)
        fav.gen += 1
        self._dirty.discard(fav.id)
        if not was:
            fav.purge_due = True
            self._spawn(self._purge(fav))
            log.info("favourites: a starred plane is now hidden at its owner's request; its positions went")
            try:
                self.on_hidden(fav.id)
            except Exception as error:
                log.warning("favourites: forgetting a hidden plane elsewhere failed: %s", type(error).__name__)
            self._changed()

    async def _purge(self, fav: Fav) -> None:
        gen = fav.gen
        try:
            counts = await self._run(self.store.purge, fav.kind, fav.ident, self.clock())
        except (sqlite3.Error, OSError, Unavailable) as error:
            log.warning("favourites: a hidden plane's positions could not be deleted yet: %s",
                        type(error).__name__)
            self.unsaved = True
            return
        if fav.gen == gen:
            fav.purge_due = False
        self._apply_counts(counts)

    def _unhide(self, fav: Fav) -> None:
        # Recording starts again from nothing: no last position or spacing kept from before the hiding (an
        # import that ran meanwhile cannot have left one either: see _take_merged).
        fav.hidden = False
        fav.last = None
        fav.ref = None
        fav.gen += 1
        self._spawn(self._run_quietly(self.store.unhide, fav.kind, fav.ident, self.clock()))
        self._changed()

    async def _run_quietly(self, work, *args) -> None:
        try:
            await self._run(work, *args)
        except (sqlite3.Error, OSError, Unavailable) as error:
            log.warning("favourites could not be saved: %s", type(error).__name__)
            self.unsaved = True

    def _apply_counts(self, counts: dict) -> None:
        for fav in self._favs.values():
            fav.stored = (0, None) if fav.hidden else tuple(counts.get((fav.kind, fav.ident), (0, None)))

    # ------------------------------------------------------------ writing

    def flush_soon(self) -> None:
        if self._closing:
            return
        if self._flushing is None or self._flushing.done():
            self._flushing = asyncio.get_running_loop().create_task(self.flush())

    async def flush(self) -> None:
        """Writes what waits: one transaction (the points, and the last position of each one touched)."""
        if self._closed:
            return
        self._flushed_at = self.clock()
        if not self._pending and not self._dirty:
            return
        pending, self._pending = self._pending, []
        dirty, self._dirty = self._dirty, set()
        lasts = {}
        for object_id in dirty:
            fav = self._favs.get(object_id)
            if fav is None or fav.hidden:
                continue
            values = dict(fav.last) if fav.last is not None else {column: None for column in LAST_COLUMNS}
            values["name"] = fav.name
            lasts[(fav.kind, fav.ident)] = values
        try:
            counts = await self._run(self.store.write, [entry[2] for entry in pending], lasts, self.clock())
        except (sqlite3.Error, OSError, Unavailable) as error:
            log.warning("favourites could not be saved: %s", type(error).__name__)
            self.unsaved = True
            # Kept for the next try: only what still belongs to a favourite as it is now.
            kept = [entry for entry in pending
                    if (fav := self._favs.get(entry[0])) is not None and not fav.hidden and fav.gen == entry[1]]
            self._pending = (kept + self._pending)[-PENDING_MOST:]
            self._dirty |= {object_id for object_id in dirty
                            if (fav := self._favs.get(object_id)) is not None and not fav.hidden}
            return
        self.unsaved = False
        self._apply_counts(counts)

    async def sweep(self) -> None:
        """Every SWEEP_S: the hiding rule for each starred plane held now, a hidden plane's purge that
        could not be done yet, a flush when one is due (or a write failed), and the hourly trim. Also reads
        the file again when it could not be read at the start."""
        if self._closing:
            return
        if self._unread:
            await self._read_back()
        self.check_hidden()
        for fav in list(self._favs.values()):
            if fav.purge_due:
                await self._purge(fav)
        now = self.clock()
        if now - self._flushed_at >= FLUSH_S:
            await self.flush()
        if now - self._trimmed_at >= TRIM_EVERY_S:
            self._trimmed_at = now
            try:
                counts = await self._run(self.store.trim, now)
            except (sqlite3.Error, OSError) as error:
                log.warning("favourites could not be trimmed: %s", type(error).__name__)
                counts = None
            if counts is not None:
                self._apply_counts(counts)
                # A last position older than the year went from the file: from memory too.
                for fav in self._favs.values():
                    if fav.last is not None and fav.last["last_utc"] < now - KEEP_DAYS * 86400:
                        fav.last = None

    def check_hidden(self) -> None:
        if self._closing:
            return
        for fav in list(self._favs.values()):
            if fav.kind != "plane" or fav.id not in self.world.items:
                continue
            if self.hidden_now(fav.id):
                self._hide(fav)
            elif fav.hidden:
                self._unhide(fav)

    # ------------------------------------------------------------ starring

    def object_field(self, object_id: str) -> dict:
        """The "favourite" field of GET /api/object/<id>: starred, whether the star may be pressed, and why
        not (or what to know)."""
        fav = self._favs.get(object_id)
        if fav is not None:
            hidden = fav.hidden or (fav.kind == "plane" and self.hidden_now(object_id))
            return {"starred": True, "can": True, "why": HIDDEN_STARRED_WORDS if hidden else None}
        parsed = parse_id(object_id)
        why = None
        if parsed is None:
            why = BAD_ID_WORDS
        elif parsed[1].startswith("~"):
            why = NO_ADDRESS_WORDS
        elif self.problem == "newer":
            why = NEWER_WORDS
        elif parsed[0] == "plane" and self.hidden_now(object_id):
            why = HIDDEN_WORDS
        elif len(self._favs) >= FAVOURITES_MOST:
            why = FULL_WORDS
        return {"starred": False, "can": why is None, "why": why}

    async def star(self, object_id) -> tuple[int, str | None]:
        """Stars a ship or plane the app holds now: (201, None), or (status, the words of the refusal)."""
        async with self._lock:
            return await self._star(object_id)

    async def _star(self, object_id) -> tuple[int, str | None]:
        parsed = parse_id(object_id)
        if parsed is None:
            return 400, BAD_ID_WORDS
        kind, ident = parsed
        if ident.startswith("~"):
            return 409, NO_ADDRESS_WORDS
        if self.problem == "newer":
            return 409, NEWER_WORDS
        if object_id in self._favs:
            return 201, None
        item = self.world.items.get(object_id)
        if item is None or KIND_NAMES.get(item[I_KIND]) != kind:
            return 404, NOT_HELD_WORDS
        if kind == "plane" and self.hidden_now(object_id):
            return 409, HIDDEN_WORDS
        if len(self._favs) >= FAVOURITES_MOST:
            return 409, FULL_WORDS
        source = self.source_of(object_id)
        try:
            facts = dict(source.facts(object_id)) if source is not None else {}
        except Exception:
            log.exception("favourites: the feed's facts could not be read")
            facts = {}
        facts = {name: str(value)[:80] for name, value in facts.items()
                 if name in ("imo", "callsign", "registration", "type") and value}
        if isinstance(item[I_NAME], str) and item[I_NAME]:
            facts["name"] = item[I_NAME][:120]
        now = self.clock()
        try:
            await self._run(self.store.add, kind, ident, facts, now)
        except Unavailable:
            self.problem = "newer"
            return 409, NEWER_WORDS
        except (sqlite3.Error, OSError) as error:
            log.warning("favourites could not be saved: %s", type(error).__name__)
            return 500, NOT_SAVED_WORDS
        if object_id not in self._favs:
            self._favs[object_id] = Fav(id=object_id, kind=kind, ident=ident, name=facts.get("name"),
                                        added=int(now))
            # The first point: where it is now, from the ITEM held (asked again: the write took a moment).
            held = self.world.items.get(object_id)
            if held is not None:
                self._take(self._favs[object_id], held)
            self._changed()
        if self._unread:
            await self._read_back()             # the others the file holds, now that it could be opened
        return 201, None

    async def unstar(self, object_id: str) -> tuple[int, str | None]:
        """Removes one, and every position kept of it, at once."""
        async with self._lock:
            return await self._unstar(object_id)

    async def _unstar(self, object_id: str) -> tuple[int, str | None]:
        fav = self._favs.pop(object_id, None)
        if fav is None:
            return 404, NOT_STARRED_WORDS
        held = [entry for entry in self._pending if entry[0] == object_id]
        self._pending = [entry for entry in self._pending if entry[0] != object_id]
        self._dirty.discard(object_id)
        try:
            await self._run(self.store.remove, fav.kind, fav.ident, self.clock())
        except (sqlite3.Error, OSError, Unavailable) as error:
            log.warning("favourites could not be saved: %s", type(error).__name__)
            self._favs[object_id] = fav
            self._pending = held + self._pending
            return 500, NOT_SAVED_WORDS
        self._changed()
        return 200, None

    async def clear(self) -> bool:
        """Settings, Data, Clear: every recorded position goes; the favourites stay. False when the file
        could not be written."""
        async with self._lock:
            return await self._clear()

    async def _clear(self) -> bool:
        self._pending = []
        self._dirty = set()
        for fav in self._favs.values():
            fav.last = None
            fav.ref = None
            fav.stored = (0, None)
            fav.gen += 1
        try:
            counts = await self._run(self.store.clear, self.clock())
        except (sqlite3.Error, OSError, Unavailable) as error:
            log.warning("favourites could not be cleared: %s", type(error).__name__)
            return False
        self._apply_counts(counts)
        log.info("favourites: every recorded position cleared")
        self._changed()                         # an open list asks again at once
        return True

    # ------------------------------------------------------------ export and import (part 1b)

    def export_refusal(self) -> tuple[int, str] | None:
        """Why Export cannot be done now (asked before the Save box opens), or None."""
        if self.problem == "newer":
            return 409, NEWER_WORDS
        if not self._favs and not self._unread:
            return 409, NOTHING_TO_EXPORT_WORDS
        return None

    async def export_to(self, path) -> tuple[int, dict]:
        """Writes every favourite and its positions to the file the user chose in the Save box (the hiding rule
        first: a hidden plane goes with nothing but what keeps it hidden). (200, the counts and the words) or
        (status, {"error": words})."""
        self.check_hidden()
        await self.flush()
        hidden = {(fav.kind, fav.ident) for fav in self._favs.values() if fav.hidden}
        now = self.clock()
        try:
            exported = await self._run(self.store.export, hidden, now)
        except Unavailable:
            return 409, {"error": NEWER_WORDS}
        except (sqlite3.Error, OSError) as error:
            log.warning("favourites could not be read for an export: %s", type(error).__name__)
            return 500, {"error": NOT_READ_WORDS}
        if self._unread:
            await self._read_back()             # the file could be read now: the others it holds join the list
        if exported is None:
            return 409, {"error": NOTHING_TO_EXPORT_WORDS}
        store_id, rows = exported
        try:
            # The document is made and written in a thread: a year of positions takes a second or more.
            favourites, points = await asyncio.to_thread(exchange.write_document, path, store_id,
                                                         self.store.version, now, rows)
        except OSError as error:
            log.warning("favourites could not be exported: %s", type(error).__name__)
            return 500, {"error": NOT_WRITTEN_WORDS}
        log.info("favourites: %d exported, with %d positions", favourites, points)
        return 200, {"favourites": favourites, "points": points, "said": exported_words(favourites, points)}

    def import_refusal(self) -> tuple[int, str] | None:
        """Why Import cannot be done now (asked before the Open box opens), or None."""
        if self.problem == "newer":
            return 409, NEWER_WORDS
        return None

    async def import_from(self, path) -> tuple[int, dict]:
        """Reads and checks the file the user chose in the Open box, then merges it on the worker in ONE
        transaction (store.merge: its rules). (200, the counts and the words) or (status, {"error": words});
        a refusal or a failure changes nothing."""
        now = self.clock()
        try:
            incoming = await asyncio.to_thread(exchange.read_file, path, now)
        except exchange.Refused as refused:
            return 400, {"error": refused.words}
        async with self._lock:
            return await self._merge_in(incoming, now)

    async def _merge_in(self, incoming, now: float) -> tuple[int, dict]:
        """import_from's merge, under the lock."""
        if self._closing:
            return 500, {"error": NOT_IMPORTED_WORDS}
        # The hiding rule first: a plane hidden now (the feed's word, or marked here) gets no position.
        self.check_hidden()
        await self.flush()
        hidden_planes = {one.ident for one in incoming.favourites
                         if one.kind == "plane" and self.hidden_now(window_id("plane", one.ident))}
        hidden_planes |= {fav.ident for fav in self._favs.values() if fav.kind == "plane" and fav.hidden}
        # Each favourite's generation as the merge begins: one hidden (or shown again) while it runs takes no
        # last position from it (_take_merged).
        gens = {object_id: fav.gen for object_id, fav in self._favs.items()}
        try:
            merged = await self._run(self.store.merge, incoming.favourites, hidden_planes, now)
        except TooMany as too_many:
            return 409, {"error": too_many_words(too_many.would)}
        except Unavailable:
            self.problem = "newer"
            return 409, {"error": NEWER_WORDS}
        except (sqlite3.Error, OSError) as error:
            log.warning("favourites could not be imported: %s", type(error).__name__)
            return 500, {"error": NOT_IMPORTED_WORDS}
        self._take_merged(merged, gens)
        if self._unread:
            await self._read_back()             # the others the file holds, now that it could be opened
        log.info("favourites: imported, %d added, %d updated, %d positions added",
                 merged.added, merged.updated, merged.points)
        return 200, {"added": merged.added, "updated": merged.updated, "points": merged.points,
                     "said": imported_words(merged.added, merged.updated, merged.points)}

    def _take_merged(self, merged: Merged, gens: dict[str, int]) -> None:
        """What an import changed, into what is held here: new favourites, names, the hiding rule (a plane it
        hid loses every position held of it in memory too), last positions and counts. A favourite hidden here
        meanwhile, or whose generation changed while the merge ran (hidden, shown again), takes no last
        position: its purge, queued behind the merge on the worker, deletes what the merge wrote."""
        hidden_now = set(merged.hidden)
        for row in merged.rows:
            key = (row["kind"], row["ident"])
            object_id = window_id(*key)
            fav = self._favs.get(object_id)
            if fav is None:
                fav = Fav(id=object_id, kind=row["kind"], ident=row["ident"], name=row["name"],
                          added=row["added_utc"], hidden=bool(row["hidden"]))
                self._favs[object_id] = fav
            else:
                fav.name = row["name"] or fav.name
                fav.added = row["added_utc"]
            if row["hidden"]:
                if not fav.hidden or key in hidden_now:
                    self._pending = [entry for entry in self._pending if entry[0] != object_id]
                    self._dirty.discard(object_id)
                    fav.hidden = True
                    fav.gen += 1
                fav.last = None
                fav.ref = None
                fav.purge_due = fav.purge_due or (merged.purge_due and key in hidden_now)
                continue
            if fav.hidden or (object_id in gens and fav.gen != gens[object_id]):
                continue
            if row["last_utc"] is not None and (fav.last is None or row["last_utc"] > fav.last["last_utc"]):
                fav.last = {column: row[column] for column in LAST_COLUMNS}
                if fav.ref is None:
                    fav.ref = (row["last_utc"], row["last_lat"], row["last_lon"])
        self._apply_counts(merged.counts)
        self._changed()

    # ------------------------------------------------------------ one favourite: trips, path, file (part 2)

    def _hidden_one(self, fav: Fav) -> bool:
        """The hiding rule first, as the feed says now (it hides the favourite at once if so)."""
        if fav.kind == "plane" and not fav.hidden and self.hidden_now(fav.id):
            self._hide(fav)
        return fav.hidden

    async def _points_of(self, object_id: str, t_from: int | None, t_to: int | None) -> tuple[str, list, int]:
        """One favourite's points between two times (either may be None), oldest first and cleaned (trips.clean):
        those in the file (read on the worker) and those still waiting in memory, put together in a thread.
        ("ok", points, gen), ("missing", [], 0) not starred, ("hidden", [], 0) hidden at its owner's request, or
        ("failed", [], 0) the file could not be read. `gen` is the favourite's generation the points belong to."""
        fav = self._favs.get(object_id)
        if fav is None:
            return "missing", [], 0
        if self._hidden_one(fav):
            return "hidden", [], 0
        gen = fav.gen
        try:
            got = await self._run(self.store.points_of, fav.kind, fav.ident, t_from, t_to, self.clock())
        except (sqlite3.Error, OSError, Unavailable) as error:
            log.warning("favourites: positions could not be read: %s", type(error).__name__)
            return "failed", [], 0
        if self._unread:
            await self._read_back()
        if self._favs.get(object_id) is not fav:
            return "missing", [], 0
        if fav.hidden or (got is not None and got[0]) or self._hidden_one(fav):
            return "hidden", [], 0
        if fav.gen != gen:
            # Hidden and shown again, or Clear, while it was read: what was read is no longer its own.
            return "ok", [], fav.gen
        low = -(2 ** 62) if t_from is None else t_from
        high = 2 ** 62 if t_to is None else t_to
        waiting = [tuple(point[2:]) for entry_id, entry_gen, point in self._pending
                   if entry_id == object_id and entry_gen == gen and low <= point[2] <= high]
        stored = got[1] if got is not None else []
        points = await asyncio.to_thread(_put_together, stored, waiting, fav.kind)
        if self._favs.get(object_id) is not fav:
            return "missing", [], 0
        if fav.hidden or self._hidden_one(fav):
            return "hidden", [], 0
        return "ok", (points if fav.gen == gen else []), fav.gen

    async def path(self, object_id: str, t_from: int | None, t_to: int | None) -> tuple[int, dict]:
        """GET /api/favourites/<id>/path: its points between two times, at most trips.PATH_MOST (thinned, the
        first, the last and both sides of every gap kept), each [t, lat, lon, alt_ft]. A hidden plane: only that
        it is hidden."""
        status, points, _gen = await self._points_of(object_id, t_from, t_to)
        if status == "missing":
            return 404, {"error": NOT_STARRED_WORDS}
        if status == "failed":
            return 500, {"error": NOT_READ_WORDS}
        fav = self._favs[object_id]
        answer = {"id": object_id, "kind": fav.kind, "hidden": status == "hidden", "from": t_from, "to": t_to,
                  "total": 0, "gap_s": trips_module.gap_s(fav.kind), "points": []}
        if status == "hidden":
            return 200, answer
        shown = await asyncio.to_thread(
            lambda: [[t, lat, lon, alt] for t, lat, lon, _speed, _course, alt in trips_module.thin(points, fav.kind)])
        if self._hidden_one(fav):
            return 200, {**answer, "hidden": True}
        answer.update(total=len(points), points=shown)
        return 200, answer

    async def _trips_found(self, fav: Fav, points: list, gen: int) -> list[dict]:
        """trips.trips_of in a thread, kept per favourite while its generation, number of points and newest point
        stay the same (opening the same favourite again does not work them out again). Copies: the caller may
        name their ends."""
        key = (gen, len(points), points[-1][0] if points else None)
        if fav.trips_memo is None or fav.trips_memo[0] != key:
            found = await asyncio.to_thread(trips_module.trips_of, points, fav.kind, True)
            fav.trips_memo = (key, found)
        return copy.deepcopy(fav.trips_memo[1])

    async def trips(self, object_id: str, limit: int = TRIPS_LIMIT) -> tuple[int, dict]:
        """GET /api/favourites/<id>/trips: its voyages and port stays (a ship) or flights (a plane), newest first,
        at most `limit`, their ends named from the place lists on this PC. A hidden plane: only that it is hidden."""
        status, points, gen = await self._points_of(object_id, None, None)
        if status == "missing":
            return 404, {"error": NOT_STARRED_WORDS}
        if status == "failed":
            return 500, {"error": NOT_READ_WORDS}
        fav = self._favs[object_id]
        answer = {"id": object_id, "kind": fav.kind, "hidden": status == "hidden", "total": 0,
                  "named": self.places is not None, "trips": []}
        if status == "hidden":
            return 200, answer
        found = await self._trips_found(fav, points, gen)
        shown = trips_module.newest_first(found, limit)
        await self._name_ends(shown, fav.kind)
        if self._hidden_one(fav):
            return 200, {**answer, "hidden": True}
        answer.update(total=len(found), trips=shown)
        return 200, answer

    async def _name_ends(self, trips: list[dict], kind: str) -> None:
        """Each end of these trips named after the nearest port (a ship) or airport (a plane), else town, from the
        place lists on this PC (read in a thread). No lists, or none near: no name."""
        ends = trips_module.ends(trips)
        if self.places is None or not ends:
            return
        tiers = TRIP_PLACES[kind]

        def names() -> list[str | None]:
            spots = [(end["lat"], end["lon"]) for end in ends]
            found: list[str | None] = [None] * len(spots)
            for kinds, km in tiers:
                missing = [index for index, name in enumerate(found) if name is None]
                if not missing:
                    break
                for index, name in zip(missing, self.places.names_near([spots[i] for i in missing], km, kinds)):
                    found[index] = name
            return found

        try:
            found = await asyncio.to_thread(names)
        except Exception:
            log.exception("favourites: the place lists could not be read")
            return
        for end, name in zip(ends, found):
            end["name"] = name

    async def prepare_export(self, object_id: str, t_from: int | None, t_to: int | None) -> tuple[int, object]:
        """Before the Save box opens: (200, (object_id, fav, gen, points)) to export, or (status, words) refused (not
        starred, hidden at its owner's request, the file not read, nothing recorded in that time)."""
        if self.problem == "newer":
            return 409, NEWER_WORDS
        status, points, gen = await self._points_of(object_id, t_from, t_to)
        if status == "missing":
            return 404, NOT_STARRED_WORDS
        if status == "hidden":
            return 409, HIDDEN_ONE_WORDS
        if status == "failed":
            return 500, NOT_READ_WORDS
        if not points:
            return 409, NOTHING_RECORDED_WORDS
        return 200, (object_id, self._favs[object_id], gen, points)

    def export_name(self, object_id: str, fmt: str, what: str) -> str:
        fav = self._favs.get(object_id)
        return export_name(fav.name if fav else None, fav.ident if fav else "favourite", fmt, what, self.clock())

    def _export_refusal(self, object_id: str, fav: Fav, gen: int) -> tuple[int, dict] | None:
        """Why the points read before the Save box opened may no longer be written: the plane is hidden at its
        owner's request now, or the favourite was removed, starred again, hidden and shown again, or cleared
        (its generation changed) meanwhile. None when they may."""
        held = self._favs.get(object_id)
        if held is None:
            return 404, {"error": NOT_STARRED_WORDS}
        if self._hidden_one(held):
            return 409, {"error": HIDDEN_ONE_WORDS}
        if held is not fav or fav.gen != gen:
            return 409, {"error": CHANGED_WORDS}
        return None

    async def export_one(self, prepared: tuple, path, fmt: str, what: str, credit: str) -> tuple[int, dict]:
        """Writes one favourite's positions or trips (prepare_export's) as CSV or GPX to the file chosen in the Save
        box, with a credit line for the data sources. The hiding rule and the favourite's generation are asked
        again after the box closed, after the file's text was made (in a thread), and once more after it was
        written beside its place and before it is put there: a plane hidden, or positions cleared or removed,
        meanwhile are never written (the part written is deleted)."""
        object_id, fav, gen, points = prepared
        refused = self._export_refusal(object_id, fav, gen)
        if refused is not None:
            return refused
        kind, now = fav.kind, int(self.clock())
        what_words = "trips" if what == "trips" else "positions"
        title = (f"{fav.name or ('MMSI ' if kind == 'ship' else 'Address ') + fav.ident} ({kind} {fav.ident}): "
                 f"{what_words} recorded by Planeteer - MAATS on this PC, times in UTC, written {trips_module.iso(now)}")
        found: list[dict] = []
        if what == "trips":
            found = await self._trips_found(fav, points, gen)
            await self._name_ends(found, kind)

        def make() -> bytes:
            if what == "trips":
                names = [trips_module.trip_name(trip) for trip in found]
                text = (trips_module.trips_csv(title, credit, found) if fmt == "csv"
                        else trips_module.trips_gpx(title, credit, found, points, kind, now, names))
            else:
                text = (trips_module.path_csv(title, credit, points) if fmt == "csv"
                        else trips_module.path_gpx(title, credit, points, kind, now))
            # A name from a feed may hold what UTF-8 cannot (a lone surrogate): written as "?".
            return ("\ufeff" if fmt == "csv" else "").encode("utf-8") + text.encode("utf-8", errors="replace")

        part = None
        try:
            data = await asyncio.to_thread(make)
            refused = self._export_refusal(object_id, fav, gen)
            if refused is not None:
                return refused
            part = await asyncio.to_thread(exchange.write_part, path, data)
            refused = self._export_refusal(object_id, fav, gen)
            if refused is not None:
                await asyncio.to_thread(exchange.drop_part, part)
                return refused
            await asyncio.to_thread(exchange.put_in_place, part, path)
        except (OSError, UnicodeError, ValueError) as error:
            log.warning("a favourite could not be exported: %s", type(error).__name__)
            if part is not None:
                await asyncio.to_thread(exchange.drop_part, part)
            return 500, {"error": NOT_WRITTEN_ONE_WORDS}
        count = len(found) if what == "trips" else len(points)
        log.info("favourites: one exported, %d %s", count, what_words)
        return 200, {"points": len(points), "trips": len(found) if what == "trips" else None,
                     "said": exported_one_words(what, count)}

    async def seed_for_tests(self, object_id: str, points: list[tuple]) -> bool:
        """--source fake only (POST /api/test/favourites {"seed"}): made-up positions written for a starred
        favourite, as the recorder would have (a hidden one takes none). False when it is not starred."""
        fav = self._favs.get(object_id)
        if fav is None:
            return False
        rows = [(fav.kind, fav.ident, *point) for point in points]
        counts = await self._run(self.store.write, rows, {}, self.clock())
        self._apply_counts(counts)
        self._changed()
        return True

    # ------------------------------------------------------------ the list

    def _row(self, fav: Fav) -> dict:
        row = {"id": fav.id, "kind": fav.kind, "ident": fav.ident, "name": fav.name, "added": fav.added,
               "state": "none", "moving": None, "speed_kn": None, "seen": None, "lat": None, "lon": None,
               "near": None, "kept": 0, "since": None}
        if fav.hidden:
            row["state"] = "hidden"
            return row
        waiting = [entry[2][2] for entry in self._pending if entry[0] == fav.id]
        stored, oldest = fav.stored
        row["kept"] = stored + len(waiting)
        firsts = [t for t in (oldest, min(waiting) if waiting else None) if t is not None]
        row["since"] = min(firsts) if firsts else None
        item = self.world.items.get(fav.id)
        if item is not None:
            speed = item[I_SPEED]
            row.update(state="live", lat=item[I_LAT], lon=item[I_LON], seen=int(round(item[I_TS])),
                       speed_kn=speed, moving=None if speed is None else speed >= MOVING_KN)
        elif fav.last is not None:
            on = self.layers.get(LAYER_OF[fav.kind], False)
            row.update(state="away" if on else "off", lat=fav.last["last_lat"], lon=fav.last["last_lon"],
                       seen=fav.last["last_utc"], speed_kn=fav.last["last_speed_kn"])
        return row

    async def answer(self) -> dict:
        """GET /api/favourites."""
        self.check_hidden()
        rows = [self._row(fav) for fav in self._favs.values()]
        await self._fill_near(rows)
        problem = self.problem or ("unsaved" if self.unsaved else None)
        return {"rev": self.rev, "most": FAVOURITES_MOST, "keep_days": KEEP_DAYS, "problem": problem, "items": rows}

    async def _fill_near(self, rows: list[dict]) -> None:
        """"near": the nearest port or town within NEAR_KM, from the place lists on this PC (worked out in a
        thread, kept by the spot rounded to 0.01 degree)."""
        places = self.places
        if places is None:
            return
        spots = {(round(row["lat"], 2), round(row["lon"], 2)) for row in rows
                 if row["lat"] is not None and row["state"] != "hidden"}
        missing = [spot for spot in spots if spot not in self._near]
        if missing:
            try:
                names = await asyncio.to_thread(places.names_near, missing, NEAR_KM, NEAR_KINDS)
            except Exception:
                log.exception("favourites: the place lists could not be read")
                names = [None] * len(missing)
            if len(self._near) > NEAR_CACHE_MOST:
                self._near.clear()
            self._near.update(zip(missing, names))
        for row in rows:
            if row["lat"] is not None and row["state"] != "hidden":
                row["near"] = self._near.get((round(row["lat"], 2), round(row["lon"], 2)))

    def counts_for_tests(self) -> dict[str, tuple[int, int | None]]:
        return {fav.id: fav.stored for fav in self._favs.values()}

    def pending_for_tests(self) -> list[tuple]:
        return [entry[2] for entry in self._pending]
