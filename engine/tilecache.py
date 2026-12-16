"""The map cache: tiles from the user's own MAATS server, kept on this PC
(docs/ARCHITECTURE.md, "Maps from your server", "The app's engine side").

One SQLite file, <data folder>\\mapcache\\tiles.db: one row per tile, the
oldest-used rows removed first once the total passes the size chosen in
Settings (map_cache_mb: 2 GB by default, or 1 GB). Why one file and not one
file per tile: tens of thousands of small files are slow to write, delete
and scan on Windows, and waste disk clusters; one file is easy to count and
to empty.

  * Every database step runs on ONE worker thread of its own, never on the
    engine's loop. When a tile was last used is kept in memory and written
    every 30 s and at close (no write for every read).
  * Past the cap, the oldest-used rows go in batches of 500 down to 90% of
    it, then the file gives the room back (incremental vacuum).
  * A 204 (the server has no tile there, open sea) is kept too, as an empty
    body, so it is not asked again.
  * Nothing is written while the data folder's disk has less than 5 GB free
    (the Map library's rule); what is kept is still read.
  * A damaged file is deleted and made again (it is only a cache). A locked
    or unwritable one: the cache is off for this run; tiles still pass
    through.
  * A map's new build drops only that map's older rows.
  * The file holds the tiles of one map pass: a mark made of the pass (never
    its address or its key) is kept beside them, and a pass with another
    mark empties the file first (claim), so one server's tiles are never
    shown as another's.

Tile places are never logged: they say where the user looks.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .mapcatalog import SPARE_BYTES        # below this free on the disk, nothing is written

log = logging.getLogger(__name__)

FOLDER = "mapcache"
FILE = "tiles.db"
MB = 1024 * 1024
CHOICES_MB = (1024, 2048)
DEFAULT_MB = 2048
BATCH = 500
SHRINK_TO = 0.9
ROW_BYTES = 64                         # what a row costs besides its body (a 204 is not free)
FLUSH_EVERY = 30.0
FREE_EVERY = 60.0
BUSY_MS = 500

SCHEMA = """
CREATE TABLE IF NOT EXISTS tile (
    map TEXT NOT NULL, z INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL,
    build TEXT NOT NULL, body BLOB NOT NULL, bytes INTEGER NOT NULL, used INTEGER NOT NULL,
    UNIQUE (map, z, x, y));
CREATE INDEX IF NOT EXISTS tile_used ON tile (used);
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


class DiskCache:
    """The map cache. Every method that touches the file is a coroutine run on the worker thread."""

    def __init__(self, home: Path, most_mb: int = DEFAULT_MB, free_space=None, clock=time.time):
        self.folder = Path(home) / FOLDER
        self.path = self.folder / FILE
        self.most = int(most_mb) * MB
        self.free_space = free_space            # (folder) -> free bytes; None: not checked
        self.clock = clock
        self.on = False                         # False: closed, or off for this run (locked, unwritable)
        self.total = 0                          # bytes of the rows, ROW_BYTES each included
        self.tiles = 0
        self.writable = True                    # False while the disk is short of room
        self.tried = False                      # open() was tried once this run
        self._closed = False
        self._db: sqlite3.Connection | None = None
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="maats-mapcache")
        self._used: dict[tuple, int] = {}
        self._flushed_at = 0.0
        self._free_at = -FREE_EVERY
        self._pending: set[asyncio.Future] = set()

    # ------------------------------------------------------------ outside (coroutines)

    async def _run(self, work, *args):
        if self._closed and work != self._close:
            return None                          # closed (the app is ending): nothing more is done
        return await asyncio.get_running_loop().run_in_executor(self._pool, work, *args)

    async def open(self) -> None:
        """Opens (or makes) the file once a run; the folder is made only now, when a server is set."""
        if self.tried:
            return
        self.tried = True
        await self._run(self._open)

    async def get(self, map_id: str, z: int, x: int, y: int, build: str) -> bytes | None:
        """The body kept for that tile of that build (b"" for "no tile there"), or None."""
        if not self.on:
            return None
        return await self._run(self._get, map_id, z, x, y, build)

    def put(self, map_id: str, z: int, x: int, y: int, build: str, body: bytes) -> None:
        """Keeps a tile (on the worker thread; the caller does not wait)."""
        if not self.on:
            return
        future = asyncio.ensure_future(self._run(self._put, map_id, z, x, y, build, body))
        self._pending.add(future)
        future.add_done_callback(self._pending.discard)

    async def settle(self) -> None:
        """Waits for the writes handed over so far (the tests)."""
        while self._pending:
            await asyncio.gather(*list(self._pending), return_exceptions=True)

    async def purge(self, map_id: str, keep_build: str) -> int:
        """Drops that map's rows of any other build. Answers how many went."""
        if not self.on:
            return 0
        return await self._run(self._purge, map_id, keep_build)

    async def claim(self, owner: str) -> bool:
        """The tiles are for this pass's mark from now on. A file that holds another mark's tiles (or tiles
        and no mark) is emptied first. Answers whether it was."""
        if not self.on:
            return False
        await self.settle()
        return bool(await self._run(self._claim, owner))

    async def clear(self) -> None:
        """Every row goes and the file gives its room back."""
        await self.settle()
        await self._run(self._clear)

    async def set_most(self, most_mb: int) -> None:
        self.most = int(most_mb) * MB
        if self.on:
            await self._run(self._shrink)

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        await self.settle()
        await self._run(self._close)
        self._pool.shutdown(wait=True)

    def answer(self) -> dict:
        return {"on": self.on, "bytes": self.total, "tiles": self.tiles, "most": self.most,
                "choices": [choice * MB for choice in CHOICES_MB], "writable": self.writable}

    # ------------------------------------------------------------ the worker thread

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=BUSY_MS / 1000, isolation_level=None, check_same_thread=False)
        try:
            db.execute("PRAGMA auto_vacuum = INCREMENTAL")   # only takes on a new file (before the table)
            db.execute("PRAGMA page_size = 8192")
            db.execute("PRAGMA journal_mode = WAL")
            db.execute("PRAGMA synchronous = NORMAL")
        except BaseException:
            db.close()                                       # else Windows keeps the file and it cannot go
            raise
        return db

    def _open(self) -> None:
        if self._db is not None:
            return
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            log.warning("the map cache is off for this run: its folder cannot be made (%s)", type(error).__name__)
            return
        for attempt in (1, 2):
            db = None
            try:
                db = self._connect()
                checked = db.execute("PRAGMA quick_check").fetchone()
                if not checked or checked[0] != "ok":
                    raise sqlite3.DatabaseError("quick_check failed")
                db.executescript(SCHEMA)
                row = db.execute("SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM tile").fetchone()
                self.tiles, self.total = int(row[0]), int(row[1]) + int(row[0]) * ROW_BYTES
                self._db, self.on = db, True
                self._flushed_at = time.monotonic()
                self._shrink()
                return
            except sqlite3.OperationalError as error:
                if db is not None:
                    db.close()
                if _locked(error) or attempt == 2:
                    log.warning("the map cache is off for this run: its file is in use or cannot be written")
                    return
                self._remove_files()
            except sqlite3.DatabaseError:
                if db is not None:
                    db.close()
                if attempt == 2:
                    log.warning("the map cache is off for this run: its file could not be made again")
                    return
                log.warning("the map cache was damaged; it is made again (it holds only copies)")
                self._remove_files()
            except OSError as error:
                if db is not None:
                    db.close()
                log.warning("the map cache is off for this run (%s)", type(error).__name__)
                return

    def _remove_files(self) -> None:
        for name in (FILE, FILE + "-wal", FILE + "-shm", FILE + "-journal"):
            try:
                (self.folder / name).unlink(missing_ok=True)
            except OSError:
                pass

    def _off(self, error: Exception) -> None:
        log.warning("the map cache is off for this run (%s)", type(error).__name__)
        self.on = False
        if self._db is not None:
            try:
                self._db.close()
            except sqlite3.Error:
                pass
            self._db = None

    def _get(self, map_id: str, z: int, x: int, y: int, build: str) -> bytes | None:
        if self._db is None:
            return None
        try:
            row = self._db.execute("SELECT build, body FROM tile WHERE map = ? AND z = ? AND x = ? AND y = ?",
                                   (map_id, z, x, y)).fetchone()
        except sqlite3.Error as error:
            self._off(error)
            return None
        if row is None or row[0] != build:
            return None
        self._used[(map_id, z, x, y)] = int(self.clock())
        self._flush_if_due()
        return bytes(row[1])

    def _room(self) -> bool:
        """Whether the disk has room to write: asked at most once a minute."""
        if self.free_space is None:
            return True
        now = time.monotonic()
        if now - self._free_at >= FREE_EVERY:
            self._free_at = now
            try:
                free = self.free_space(self.folder)
            except OSError:
                free = None
            was = self.writable
            self.writable = not (isinstance(free, (int, float)) and free < SPARE_BYTES)
            if was and not self.writable:
                log.warning("the map cache stops growing: less than 5 GB is free on its disk")
        return self.writable

    def _put(self, map_id: str, z: int, x: int, y: int, build: str, body: bytes) -> None:
        if self._db is None or not self._room():
            return
        now = int(self.clock())
        try:
            old = self._db.execute("SELECT bytes FROM tile WHERE map = ? AND z = ? AND x = ? AND y = ?",
                                   (map_id, z, x, y)).fetchone()
            self._db.execute("INSERT INTO tile (map, z, x, y, build, body, bytes, used) VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                             "ON CONFLICT (map, z, x, y) DO UPDATE SET build = excluded.build, body = excluded.body, "
                             "bytes = excluded.bytes, used = excluded.used",
                             (map_id, z, x, y, build, body, len(body), now))
        except sqlite3.Error as error:
            self._off(error)
            return
        self._used.pop((map_id, z, x, y), None)
        if old is None:
            self.tiles += 1
            self.total += len(body) + ROW_BYTES
        else:
            self.total += len(body) - int(old[0])
        if self.total > self.most:
            self._shrink()
        else:
            self._flush_if_due()

    def _flush_if_due(self) -> None:
        if time.monotonic() - self._flushed_at >= FLUSH_EVERY:
            self._flush()

    def _flush(self) -> None:
        self._flushed_at = time.monotonic()
        if self._db is None or not self._used:
            self._used.clear()
            return
        rows = [(used, *key) for key, used in self._used.items()]
        self._used.clear()
        try:
            self._db.execute("BEGIN")
            self._db.executemany("UPDATE tile SET used = ? WHERE map = ? AND z = ? AND x = ? AND y = ?", rows)
            self._db.execute("COMMIT")
        except sqlite3.Error as error:
            self._rollback()
            if _locked(error):
                return                      # written next time
            self._off(error)

    def _rollback(self) -> None:
        try:
            if self._db is not None and self._db.in_transaction:
                self._db.execute("ROLLBACK")
        except sqlite3.Error:
            pass

    def _shrink(self) -> None:
        """Oldest-used rows out, 500 at a time, until the total is 90% of the cap or less."""
        if self._db is None or self.total <= self.most:
            return
        self._flush()
        target = int(self.most * SHRINK_TO)
        try:
            while self.total > target and self.tiles > 0:
                rows = self._db.execute("SELECT rowid, bytes FROM tile ORDER BY used, rowid LIMIT ?",
                                        (BATCH,)).fetchall()
                if not rows:
                    break
                gone, freed = [], 0
                for rowid, size in rows:
                    gone.append((rowid,))
                    freed += int(size) + ROW_BYTES
                    if self.total - freed <= target:
                        break
                self._db.execute("BEGIN")
                self._db.executemany("DELETE FROM tile WHERE rowid = ?", gone)
                self._db.execute("COMMIT")
                self.tiles -= len(gone)
                self.total -= freed
            self._db.execute("PRAGMA incremental_vacuum").fetchall()
        except sqlite3.Error as error:
            self._rollback()
            self._off(error)

    def _purge(self, map_id: str, keep_build: str) -> int:
        if self._db is None:
            return 0
        self._flush()
        try:
            row = self._db.execute("SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM tile WHERE map = ? AND build != ?",
                                   (map_id, keep_build)).fetchone()
            self._db.execute("DELETE FROM tile WHERE map = ? AND build != ?", (map_id, keep_build))
            self._db.execute("PRAGMA incremental_vacuum").fetchall()
        except sqlite3.Error as error:
            self._off(error)
            return 0
        count = int(row[0])
        self.tiles -= count
        self.total -= int(row[1]) + count * ROW_BYTES
        if count:
            log.info("the map cache dropped %d tiles of an older %s build", count, map_id)
        return count

    def _claim(self, owner: str) -> bool:
        if self._db is None:
            return False
        try:
            row = self._db.execute("SELECT value FROM meta WHERE name = 'owner'").fetchone()
            if row is not None and row[0] == owner:
                return False
            emptied = self.tiles > 0
            if emptied:
                self._used.clear()
                self._db.execute("DELETE FROM tile")
                self._db.execute("PRAGMA incremental_vacuum").fetchall()
                self.tiles = self.total = 0
                log.info("the map cache was emptied: its tiles were of another server or key")
            self._db.execute("INSERT INTO meta (name, value) VALUES ('owner', ?) "
                             "ON CONFLICT (name) DO UPDATE SET value = excluded.value", (owner,))
        except sqlite3.Error as error:
            self._off(error)
            return False
        return emptied

    def _clear(self) -> None:
        self._used.clear()
        if self._db is None:
            # Off for this run (or never opened): the file is still emptied if it can be.
            if not self.path.exists():
                return
            try:
                db = self._connect()
                try:
                    db.execute("DELETE FROM tile")
                    db.execute("PRAGMA incremental_vacuum").fetchall()
                finally:
                    db.close()
            except sqlite3.Error:
                pass
            return
        try:
            self._db.execute("DELETE FROM tile")
            self._db.execute("PRAGMA incremental_vacuum").fetchall()
            self._db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error as error:
            self._off(error)
            return
        self.tiles = self.total = 0

    def _close(self) -> None:
        if self._db is None:
            return
        self._flush()
        try:
            self._db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error:
            pass
        self._db.close()
        self._db = None
        self.on = False


def _locked(error: Exception) -> bool:
    words = str(error).lower()
    return "locked" in words or "busy" in words or "unable to open" in words or "readonly" in words \
        or "read-only" in words
