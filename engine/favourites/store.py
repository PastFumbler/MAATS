"""The one file of Favourites (docs/ARCHITECTURE.md, "Favourites (part 1)").

Everything that touches favourites.sqlite is here: its tables, its version,
reading it back, writing, the caps, Clear and the purge of a plane hidden at
its owner's request. Nothing here runs on the engine's loop: engine/favourites
hands each job to ONE worker thread, in order, so the file has one writer.

The stable key of a favourite outside this file is (kind, ident): "ship" and
its MMSI, or "plane" and its ICAO address (six lower-case hex digits). Every
time is a whole number of UTC seconds since 1970. The file says which version
of its tables it holds (PRAGMA user_version); a file of a newer version is
never written.
"""

import logging
import os
import sqlite3
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from ..protocol import FAVOURITES_MOST

log = logging.getLogger(__name__)

FILE_NAME = "favourites.sqlite"
SCHEMA = 1
# From-version -> the step that brings a file of that version one version up. Empty while there is one version.
MIGRATIONS: dict[int, Callable[[sqlite3.Connection], None]] = {}

# The caps (stated in the README and the Data row's note), with FAVOURITES_MOST (engine/protocol.py).
KEEP_DAYS = 365
POINTS_EACH_MOST = 200_000
POINTS_MOST = 1_000_000
FILE_MOST_BYTES = 80 * 1024 * 1024
TRIM_SHARE = 0.10                      # over a total cap: the oldest tenth of all points go
# An import leaves out a position more than this far ahead of this PC's clock (the recorder keeps only newer ones).
AHEAD_MOST_S = 600

KINDS = ("ship", "plane")
LAST_COLUMNS = ("last_utc", "last_lat", "last_lon", "last_speed_kn", "last_course", "last_alt_ft")
FACT_COLUMNS = ("name", "imo", "callsign", "registration", "type")

_TABLES = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE favourite (
    fav INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('ship', 'plane')),
    ident TEXT NOT NULL,
    name TEXT, imo TEXT, callsign TEXT, registration TEXT, type TEXT,
    added_utc INTEGER NOT NULL, changed_utc INTEGER NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    last_utc INTEGER, last_lat REAL, last_lon REAL, last_speed_kn REAL, last_course REAL, last_alt_ft INTEGER,
    UNIQUE (kind, ident));
CREATE TABLE point (
    fav INTEGER NOT NULL REFERENCES favourite(fav) ON DELETE CASCADE,
    t INTEGER NOT NULL,
    lat REAL NOT NULL, lon REAL NOT NULL, speed_kn REAL, course REAL, alt_ft INTEGER,
    PRIMARY KEY (fav, t)) WITHOUT ROWID;
CREATE INDEX point_t ON point(t);
"""

Key = tuple[str, str]                   # (kind, ident)
# One point waiting to be written: (kind, ident, t, lat, lon, speed_kn, course, alt_ft).
Point = tuple[str, str, int, float, float, float | None, float | None, int | None]


class Unavailable(Exception):
    """The file cannot be written now: a newer version's file, or set aside and not yet made again."""


class TooMany(Exception):
    """An import would bring the favourites past FAVOURITES_MOST: nothing was imported."""

    def __init__(self, would: int):
        super().__init__(would)
        self.would = would


@dataclass
class Merged:
    """What an import did: favourites added and updated, positions added, the favourites it touched (each as a
    dict of its row now), those it hid (their positions went), whether the log still has to be emptied (the
    sweep's purge does it), and every favourite's stored points as (count, oldest t)."""
    added: int = 0
    updated: int = 0
    points: int = 0
    rows: list[dict] = field(default_factory=list)
    hidden: list[Key] = field(default_factory=list)
    purge_due: bool = False
    counts: dict[Key, tuple[int, int | None]] = field(default_factory=dict)


@dataclass
class Opened:
    """What open() read: the problem to tell the user (None, "newer" or "set-aside"), each favourite as a
    dict of its row, and each one's stored points as (count, oldest t)."""
    problem: str | None
    favourites: list[dict] = field(default_factory=list)
    counts: dict[Key, tuple[int, int | None]] = field(default_factory=dict)


def _utc_stamp(now: float) -> str:
    return time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(now))


class Store:
    """The file. Every method runs on the one worker thread (engine/favourites)."""

    def __init__(self, folder: Path, version: str):
        self.folder = Path(folder)
        self.path = self.folder / FILE_NAME
        self.version = version
        self._db: sqlite3.Connection | None = None
        self._newer = False                      # a newer version's file: never written
        self._ids: dict[Key, int] = {}           # (kind, ident) -> fav, of the open file
        self._counts: dict[int, list] = {}       # fav -> [points, oldest t]

    # ------------------------------------------------------------ opening

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, isolation_level=None, timeout=5.0)
        try:
            db.execute("PRAGMA busy_timeout = 5000")
            db.execute("PRAGMA foreign_keys = ON")
            # Deleted rows are overwritten with zeros: a purged position leaves nothing behind in the file.
            db.execute("PRAGMA secure_delete = ON")
        except sqlite3.Error:
            db.close()
            raise
        return db

    def _drop_set_aside(self, before: float | None = None) -> None:
        """Deletes the copies of a broken file set aside (they may hold positions too): every one, or those last
        written before `before` (older than the year kept). Settings' Clear and a hidden plane's purge delete
        every one, so that no position the user cleared, or of a plane now hidden, stays in them."""
        if not self.folder.is_dir():
            return
        for path in self.folder.glob("favourites-broken-*.sqlite*"):
            try:
                if before is None or path.stat().st_mtime < before:
                    path.unlink()
                    log.info("favourites: a copy set aside was deleted")
            except OSError as error:
                log.warning("favourites: a copy set aside could not be deleted: %s", type(error).__name__)

    def _set_aside(self, now: float) -> None:
        """Moves a file that cannot be read out of the way (with its -wal and -shm), under a name of its own."""
        stamp = _utc_stamp(now)
        for suffix in ("", "-wal", "-shm"):
            source = Path(f"{self.path}{suffix}")
            if source.exists():
                os.replace(source, self.folder / f"favourites-broken-{stamp}.sqlite{suffix}")

    def open(self, now: float) -> Opened:
        """Reads the file back, if there is one (none is made here: the first star makes it). A file that
        fails its check or is no SQLite file is set aside; a newer version's file is left untouched."""
        if not self.path.exists():
            return Opened(None)
        try:
            db = self._connect()
        except sqlite3.OperationalError:
            raise                                    # locked or unreadable just now: not broken
        except sqlite3.DatabaseError:
            self._set_aside(now)
            return Opened("set-aside")
        try:
            check = db.execute("PRAGMA quick_check").fetchone()
            version = db.execute("PRAGMA user_version").fetchone()[0]
        except sqlite3.OperationalError as error:
            db.close()
            if "locked" in str(error) or "busy" in str(error):
                raise
            self._set_aside(now)
            return Opened("set-aside")
        except sqlite3.DatabaseError:
            db.close()
            self._set_aside(now)
            return Opened("set-aside")
        if not check or check[0] != "ok":
            db.close()
            self._set_aside(now)
            return Opened("set-aside")
        if version > SCHEMA:
            db.close()
            self._newer = True
            return Opened("newer")
        if version == 0:
            # Made, but its tables never finished (a crash at the first star): made again.
            tables = db.execute("SELECT count(*) FROM sqlite_master WHERE type = 'table'").fetchone()[0]
            db.close()
            if tables:
                self._set_aside(now)
                return Opened("set-aside")
            for suffix in ("", "-wal", "-shm"):
                Path(f"{self.path}{suffix}").unlink(missing_ok=True)
            return Opened(None)
        while version < SCHEMA:
            MIGRATIONS[version](db)
            version += 1
            db.execute(f"PRAGMA user_version = {version}")
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA synchronous = NORMAL")
        self._db = db
        try:
            self._cleanup_hidden()
            self._trim_age(now)
            opened = self._read()
        except BaseException:
            self._db = None
            db.close()
            raise
        self._drop_set_aside(before=now - KEEP_DAYS * 86400)
        return opened

    def read_back(self, now: float) -> Opened:
        """open() once more, after it failed at the start (the file was locked): what the file holds. When the
        file was opened since (by a star), its rows are read from that."""
        if self._newer:
            raise Unavailable("newer")
        if self._db is None:
            return self.open(now)
        return self._read()

    def _create(self, now: float) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        db = self._connect()
        try:
            db.execute("PRAGMA auto_vacuum = INCREMENTAL")         # before the first table
            db.execute("PRAGMA journal_mode = WAL")
            db.execute("PRAGMA synchronous = NORMAL")
            db.execute("BEGIN IMMEDIATE")
            for statement in _TABLES.split(";"):
                if statement.strip():
                    db.execute(statement)
            db.executemany("INSERT INTO meta (key, value) VALUES (?, ?)", [
                ("schema", str(SCHEMA)), ("created_utc", str(int(now))), ("store_id", uuid.uuid4().hex),
                ("written_by", self.version)])
            db.execute(f"PRAGMA user_version = {SCHEMA}")
            db.execute("COMMIT")
        except BaseException:
            db.close()
            raise
        self._db = db
        self._ids, self._counts = {}, {}

    def _ready(self, now: float, create: bool) -> sqlite3.Connection | None:
        """The open file; made first when `create` and there is none. None when there is none."""
        if self._newer:
            raise Unavailable("newer")
        if self._db is None and create:
            if self.path.exists():
                opened = self.open(now)
                if opened.problem == "newer":
                    raise Unavailable("newer")
            if self._db is None:
                self._create(now)
        return self._db

    def _read(self) -> Opened:
        db = self._db
        db.row_factory = sqlite3.Row
        try:
            rows = [dict(row) for row in db.execute("SELECT * FROM favourite ORDER BY fav")]
        finally:
            db.row_factory = None
        self._ids = {(row["kind"], row["ident"]): row["fav"] for row in rows}
        self._recount()
        return Opened(None, rows, self.counts())

    def _recount(self) -> None:
        self._counts = {fav: [count, oldest] for fav, count, oldest in
                        self._db.execute("SELECT fav, count(*), min(t) FROM point GROUP BY fav")}

    def counts(self) -> dict[Key, tuple[int, int | None]]:
        """Each favourite's stored points and the time of its oldest."""
        by_fav = {fav: key for key, fav in self._ids.items()}
        return {key: tuple(self._counts.get(fav, (0, None))) for fav, key in by_fav.items()}

    def file_bytes(self) -> int:
        if self._db is None:
            return 0
        pages = self._db.execute("PRAGMA page_count").fetchone()[0]
        size = self._db.execute("PRAGMA page_size").fetchone()[0]
        return pages * size

    # ------------------------------------------------------------ the favourites themselves

    def add(self, kind: str, ident: str, facts: dict, now: float) -> None:
        """Stars one, written at once. Its facts: any of FACT_COLUMNS (from what the app holds)."""
        db = self._ready(now, create=True)
        values = [facts.get(name) for name in FACT_COLUMNS]
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute(f"INSERT INTO favourite (kind, ident, {', '.join(FACT_COLUMNS)}, added_utc, changed_utc) "
                       f"VALUES (?, ?, {', '.join('?' * len(FACT_COLUMNS))}, ?, ?) "
                       "ON CONFLICT (kind, ident) DO NOTHING", (kind, ident, *values, int(now), int(now)))
            self._written_by()
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        fav = db.execute("SELECT fav FROM favourite WHERE kind = ? AND ident = ?", (kind, ident)).fetchone()[0]
        self._ids[(kind, ident)] = fav

    def remove(self, kind: str, ident: str, now: float) -> None:
        """Takes one out of the Favourites, and every point of it (written at once)."""
        db = self._ready(now, create=False)
        fav = self._ids.pop((kind, ident), None)
        if db is None or fav is None:
            return
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute("DELETE FROM point WHERE fav = ?", (fav,))
            db.execute("DELETE FROM favourite WHERE fav = ?", (fav,))
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            self._ids[(kind, ident)] = fav
            raise
        self._counts.pop(fav, None)

    def _written_by(self) -> None:
        self._db.execute("UPDATE meta SET value = ? WHERE key = 'written_by'", (self.version,))

    # ------------------------------------------------------------ positions

    def write(self, points: list[Point], lasts: dict[Key, dict], now: float) -> dict[Key, tuple[int, int | None]]:
        """One flush, one transaction: the waiting points, and the last position and name of each favourite
        touched. Points of a favourite that is gone or marked hidden are not written. Then the caps."""
        db = self._ready(now, create=False)
        if db is None:
            return {}
        hidden = {fav for (fav,) in db.execute("SELECT fav FROM favourite WHERE hidden = 1")}
        added: dict[int, list] = {}
        db.execute("BEGIN IMMEDIATE")
        try:
            for (kind, ident), last in lasts.items():
                fav = self._ids.get((kind, ident))
                if fav is None or fav in hidden:
                    continue
                # changed_utc says when the favourite itself was edited (its name here), never a new position.
                name = last.get("name")
                db.execute(f"UPDATE favourite SET name = coalesce(?, name), "
                           f"changed_utc = CASE WHEN ? IS NOT NULL AND ? IS NOT name THEN ? ELSE changed_utc END, "
                           f"{', '.join(f'{column} = ?' for column in LAST_COLUMNS)} WHERE fav = ?",
                           (name, name, name, int(now), *(last.get(column) for column in LAST_COLUMNS), fav))
            for kind, ident, t, lat, lon, speed, course, alt in points:
                fav = self._ids.get((kind, ident))
                if fav is None or fav in hidden:
                    continue
                cursor = db.execute("INSERT OR IGNORE INTO point (fav, t, lat, lon, speed_kn, course, alt_ft) "
                                    "VALUES (?, ?, ?, ?, ?, ?, ?)", (fav, t, lat, lon, speed, course, alt))
                if cursor.rowcount == 1:
                    one = added.setdefault(fav, [0, t])
                    one[0] += 1
                    one[1] = min(one[1], t)
            self._written_by()
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        for fav, (count, oldest) in added.items():
            held = self._counts.setdefault(fav, [0, oldest])
            held[0] += count
            held[1] = oldest if held[1] is None else min(held[1], oldest)
        self._caps(set(added))
        return self.counts()

    def _caps(self, touched: set[int], vacuum: bool = True) -> bool:
        """Past a cap the oldest points go: a favourite's own beyond POINTS_EACH_MOST, then, past POINTS_MOST
        in all or FILE_MOST_BYTES of file, the oldest tenth of all points. With `vacuum` False (inside a
        transaction: an import) the file is not made smaller here; True when anything went."""
        db = self._db
        trimmed = False
        for fav in touched:
            count = self._counts.get(fav, [0, None])[0]
            if count > POINTS_EACH_MOST:
                cut = db.execute("SELECT t FROM point WHERE fav = ? ORDER BY t LIMIT 1 OFFSET ?",
                                 (fav, count - POINTS_EACH_MOST)).fetchone()
                if cut:
                    db.execute("DELETE FROM point WHERE fav = ? AND t < ?", (fav, cut[0]))
                    trimmed = True
        if trimmed:
            self._recount()
        total = sum(count for count, _ in self._counts.values())
        if total > POINTS_MOST or self.file_bytes() > FILE_MOST_BYTES:
            share = max(1, int(total * TRIM_SHARE))
            cut = db.execute("SELECT t FROM point ORDER BY t LIMIT 1 OFFSET ?", (share,)).fetchone()
            if cut:
                db.execute("DELETE FROM point WHERE t < ?", (cut[0],))
            else:
                db.execute("DELETE FROM point")
            trimmed = True
            self._recount()
        if trimmed:
            log.info("favourites: the oldest positions went (a cap was reached)")
            if vacuum:
                db.execute("PRAGMA incremental_vacuum")
        return trimmed

    def _trim_age(self, now: float) -> bool:
        """Points (and last positions) older than KEEP_DAYS go. True when anything went."""
        oldest = int(now) - KEEP_DAYS * 86400
        db = self._db
        db.execute("BEGIN IMMEDIATE")
        try:
            gone = db.execute("DELETE FROM point WHERE t < ?", (oldest,)).rowcount
            gone += db.execute(f"UPDATE favourite SET {', '.join(f'{c} = NULL' for c in LAST_COLUMNS)} "
                               "WHERE last_utc < ?", (oldest,)).rowcount
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        if gone:
            db.execute("PRAGMA incremental_vacuum")
        return gone > 0

    def trim(self, now: float) -> dict[Key, tuple[int, int | None]] | None:
        """The hourly trim by age. The new counts when anything went, else None."""
        if self._db is None:
            return None
        self._drop_set_aside(before=now - KEEP_DAYS * 86400)
        if self._trim_age(now):
            self._recount()
            return self.counts()
        return None

    def _forget_positions(self, where: str, args: tuple) -> None:
        """Deletes points and clears last positions, then copies the log into the file and empties it, so
        that no copy of a deleted position stays in the -wal file."""
        db = self._db
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute(f"DELETE FROM point WHERE {where}", args)
            db.execute(f"UPDATE favourite SET {', '.join(f'{c} = NULL' for c in LAST_COLUMNS)} WHERE {where}", args)
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise

    def _checkpoint(self) -> None:
        """Copies the log into the file and empties it. Raises when a reader held the file, so that the log
        was not emptied (a purge is then tried again by the sweep)."""
        busy, *_ = self._db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        if busy:
            raise sqlite3.OperationalError("the log could not be emptied: the file is busy")

    def _cleanup_hidden(self) -> None:
        """At opening: a favourite marked hidden that still has points (left by a crash) loses them first."""
        db = self._db
        left = db.execute("SELECT count(*) FROM point WHERE fav IN (SELECT fav FROM favourite WHERE hidden = 1)"
                          ).fetchone()[0]
        if left:
            self._forget_positions("fav IN (SELECT fav FROM favourite WHERE hidden = 1)", ())
            db.execute("PRAGMA incremental_vacuum")
            self._checkpoint()

    def purge(self, kind: str, ident: str, now: float) -> dict[Key, tuple[int, int | None]]:
        """A plane now hidden at its owner's request: marked hidden, every point of it and its last position
        deleted (overwritten with zeros), the log emptied into the file. Written at once."""
        db = self._ready(now, create=False)
        fav = self._ids.get((kind, ident))
        if db is None or fav is None:
            return self.counts() if db is not None else {}
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute("UPDATE favourite SET hidden = 1, changed_utc = ? WHERE fav = ?", (int(now), fav))
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        self._forget_positions("fav = ?", (fav,))
        self._counts.pop(fav, None)
        db.execute("PRAGMA incremental_vacuum")
        self._checkpoint()
        self._drop_set_aside()
        return self.counts()

    def unhide(self, kind: str, ident: str, now: float) -> None:
        """Seen again not hidden: recording starts afresh (nothing old comes back: it was deleted)."""
        db = self._ready(now, create=False)
        fav = self._ids.get((kind, ident))
        if db is None or fav is None:
            return
        db.execute("UPDATE favourite SET hidden = 0, changed_utc = ? WHERE fav = ?", (int(now), fav))

    def clear(self, now: float) -> dict[Key, tuple[int, int | None]]:
        """Settings, Data, Clear: every point and every last position goes; the favourites stay. The file
        is made small again at once."""
        db = self._ready(now, create=False)
        self._drop_set_aside()
        if db is None:
            return {}
        self._forget_positions("1 = 1", ())
        self._counts = {}
        self._checkpoint()
        db.execute("VACUUM")
        self._checkpoint()
        return self.counts()

    # ------------------------------------------------------------ export and import (part 1b)

    def export(self, hidden: set[Key], now: float) -> tuple[str | None, list[dict]] | None:
        """Everything the file holds, read in one transaction: its store_id, and each favourite as a dict of its
        row with its points (t, lat, lon, speed_kn, course, alt_ft), oldest first. A favourite marked hidden, or
        in `hidden` (the hiding rule says so now), is given with no fact, no point and no last position: only
        enough to stay hidden. None when there is no file."""
        if self._db is None and not self._newer and self.path.exists():
            self.open(now)                       # not read at the start (it was locked): read now
        db = self._ready(now, create=False)
        if db is None:
            return None
        db.execute("BEGIN")
        try:
            found = db.execute("SELECT value FROM meta WHERE key = 'store_id'").fetchone()
            db.row_factory = sqlite3.Row
            try:
                rows = [dict(row) for row in db.execute("SELECT * FROM favourite ORDER BY fav")]
            finally:
                db.row_factory = None
            out = []
            for row in rows:
                if row["hidden"] or (row["kind"], row["ident"]) in hidden:
                    out.append({"kind": row["kind"], "ident": row["ident"], "added_utc": row["added_utc"],
                                "changed_utc": row["changed_utc"], "hidden": True, "points": []})
                    continue
                row["hidden"] = False
                row["points"] = db.execute("SELECT t, lat, lon, speed_kn, course, alt_ft FROM point WHERE fav = ? "
                                           "ORDER BY t", (row["fav"],)).fetchall()
                out.append(row)
        finally:
            db.execute("COMMIT")
        return (found[0] if found else None), out

    # ------------------------------------------------------------ reading one favourite's positions (part 2)

    def points_of(self, kind: str, ident: str, t_from: int | None, t_to: int | None,
                  now: float) -> tuple[bool, list[tuple]] | None:
        """One favourite's stored points (t, lat, lon, speed_kn, course, alt_ft), oldest first, between two times
        (either may be None), for its trips, its path and its files. (True, []) for one marked hidden: nothing of
        it is ever read. None when it is not here (or there is no file)."""
        if self._db is None and not self._newer and self.path.exists():
            self.open(now)                       # not read at the start (it was locked): read now
        db = self._ready(now, create=False)
        if db is None:
            return None
        row = db.execute("SELECT fav, hidden FROM favourite WHERE kind = ? AND ident = ?", (kind, ident)).fetchone()
        if row is None:
            return None
        fav, hidden = row
        if hidden:
            return True, []
        low = -(2 ** 62) if t_from is None else int(t_from)
        high = 2 ** 62 if t_to is None else int(t_to)
        points = db.execute("SELECT t, lat, lon, speed_kn, course, alt_ft FROM point WHERE fav = ? AND t BETWEEN ? AND ? "
                            "ORDER BY t", (fav, low, high)).fetchall()
        return False, points

    def merge(self, incoming: list, hidden_planes: set[str], now: float) -> "Merged":
        """Imports checked favourites (exchange.Incoming) into the file: ONE transaction; anything failing
        changes nothing (the file and what is held of it here). By (kind, ident): a new one is added; for one
        already here the newer changed_utc wins for its own fields (name and facts; ours on a tie) and the
        earlier added_utc stays; points are a union by (fav, t), the point already here winning on the same t;
        last_* becomes the newest of the last position held, the file's and the newest point. A favourite the file
        marks hidden brings no name or fact (only what keeps it hidden). The hiding rule
        first: a plane hidden here (or in `hidden_planes`, the feed's word now) gets no point and no last
        position; one the file marks hidden comes in hidden, and if it was here and not hidden, it is hidden now
        and its positions go as a purge's do. Points older than KEEP_DAYS or more than AHEAD_MOST_S ahead (another
        PC's clock) are left out; then the caps."""
        db = self._ready(now, create=True)
        new_keys = {(one.kind, one.ident) for one in incoming} - set(self._ids)
        if len(self._ids) + len(new_keys) > FAVOURITES_MOST:
            raise TooMany(len(self._ids) + len(new_keys))
        ids_before = dict(self._ids)
        counts_before = {fav: list(held) for fav, held in self._counts.items()}
        oldest, newest = int(now) - KEEP_DAYS * 86400, int(now) + AHEAD_MOST_S
        merged = Merged()
        touched: set[int] = set()
        point_sql = "INSERT OR IGNORE INTO point (fav, t, lat, lon, speed_kn, course, alt_ft) VALUES (?, ?, ?, ?, ?, ?, ?)"
        db.execute("BEGIN IMMEDIATE")
        try:
            for one in incoming:
                key = (one.kind, one.ident)
                hide = one.hidden or (one.kind == "plane" and one.ident in hidden_planes)
                facts = [one.facts.get(name) for name in FACT_COLUMNS]
                row = db.execute("SELECT fav, added_utc, changed_utc, hidden FROM favourite WHERE kind = ? AND ident = ?",
                                 key).fetchone()
                changed = False
                if row is None:
                    fav = db.execute(
                        f"INSERT INTO favourite (kind, ident, {', '.join(FACT_COLUMNS)}, added_utc, changed_utc, hidden) "
                        f"VALUES (?, ?, {', '.join('?' * len(FACT_COLUMNS))}, ?, ?, ?)",
                        (*key, *facts, one.added_utc, one.changed_utc, int(hide))).lastrowid
                    self._ids[key] = fav
                    merged.added += 1
                else:
                    fav, our_added, our_changed, our_hidden = row
                    if one.changed_utc > our_changed and not one.hidden:
                        db.execute(f"UPDATE favourite SET {', '.join(f'{c} = ?' for c in FACT_COLUMNS)}, changed_utc = ? "
                                   "WHERE fav = ?", (*facts, one.changed_utc, fav))
                        changed = True
                    if one.added_utc < our_added:
                        db.execute("UPDATE favourite SET added_utc = ? WHERE fav = ?", (one.added_utc, fav))
                        changed = True
                    if hide and not our_hidden:
                        db.execute("UPDATE favourite SET hidden = 1, changed_utc = max(changed_utc, ?) WHERE fav = ?",
                                   (int(now), fav))
                        db.execute("DELETE FROM point WHERE fav = ?", (fav,))
                        db.execute(f"UPDATE favourite SET {', '.join(f'{c} = NULL' for c in LAST_COLUMNS)} "
                                   "WHERE fav = ?", (fav,))
                        merged.hidden.append(key)
                        changed = True
                    hide = hide or bool(our_hidden)
                touched.add(fav)
                if not hide:
                    added = 0
                    for t, lat, lon, speed, course, alt in one.points:
                        if oldest <= t <= newest:
                            added += db.execute(point_sql, (fav, t, lat, lon, speed, course, alt)).rowcount
                    merged.points += added
                    changed = changed or added > 0
                    if self._newest_last(fav, one.last, oldest, newest):
                        changed = True
                if row is not None and changed:
                    merged.updated += 1
            self._recount()
            trimmed = self._caps(touched, vacuum=False)
            self._written_by()
            db.execute("COMMIT")
        except BaseException:
            if db.in_transaction:
                db.execute("ROLLBACK")
            self._ids, self._counts = ids_before, counts_before
            raise
        if trimmed or merged.hidden:
            try:
                db.execute("PRAGMA incremental_vacuum")
                if merged.hidden:
                    self._checkpoint()
            except sqlite3.OperationalError as error:
                # Written and committed; only the log could not be emptied yet: the sweep's purge tries again.
                log.warning("favourites: after an import, the log could not be emptied yet: %s", type(error).__name__)
                merged.purge_due = bool(merged.hidden)
        if merged.hidden:
            self._drop_set_aside()
        db.row_factory = sqlite3.Row
        try:
            marks = ", ".join("?" * len(touched))
            merged.rows = [dict(row) for row in db.execute(f"SELECT * FROM favourite WHERE fav IN ({marks}) ORDER BY fav",
                                                         tuple(touched))] if touched else []
        finally:
            db.row_factory = None
        merged.counts = self.counts()
        return merged

    def _newest_last(self, fav: int, theirs: tuple | None, oldest: int, newest: int) -> bool:
        """last_* of one favourite after an import: the newest of the one held, the file's and the newest point
        (none older than KEEP_DAYS or more than AHEAD_MOST_S ahead). True when it changed."""
        db = self._db
        held = db.execute(f"SELECT {', '.join(LAST_COLUMNS)} FROM favourite WHERE fav = ?", (fav,)).fetchone()
        candidates = [held] if held[0] is not None else []
        point = db.execute("SELECT t, lat, lon, speed_kn, course, alt_ft FROM point WHERE fav = ? ORDER BY t DESC "
                           "LIMIT 1", (fav,)).fetchone()
        if point is not None:
            candidates.append(point)
        if theirs is not None and oldest <= theirs[0] <= newest:
            candidates.append(tuple(theirs))
        if not candidates:
            return False
        best = max(candidates, key=lambda one: one[0])
        if held[0] is not None and best[0] <= held[0]:
            return False
        db.execute(f"UPDATE favourite SET {', '.join(f'{c} = ?' for c in LAST_COLUMNS)} WHERE fav = ?", (*best, fav))
        return True

    def close(self) -> None:
        if self._db is not None:
            try:
                self._db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            except sqlite3.Error:
                pass
            self._db.close()
            self._db = None
