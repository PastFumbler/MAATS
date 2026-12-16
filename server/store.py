"""The database (docs/SERVER.md, "Access: people, devices and keys"): people,
devices (one key each, kept only as a fingerprint) and daily counts.

SQLite in WAL mode, so the owner's command can write while the program
reads. The program uses one connection from its event loop; the owner's
command opens its own.
"""

from __future__ import annotations

import os
import re
import sqlite3
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from . import schema

NAME = re.compile(r"^[\w][\w .'-]{0,59}$")
LABEL_MOST = 60


class StoreError(Exception):
    """A request to the database cannot be done; the message says why in plain words."""


@dataclass(frozen=True)
class DeviceRow:
    id: int
    account_id: int
    scopes: frozenset[str]
    created: int
    last_used: int | None
    revoked: int | None
    disabled: bool
    owner: bool


class Store:
    def __init__(self, path: Path | str, busy_ms: int = 5000) -> None:
        """`busy_ms`: how long a write waits while another connection writes (the program
        itself waits only briefly, so a request never stalls behind the owner's command)."""
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(self.path), timeout=busy_ms / 1000)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute(f"PRAGMA busy_timeout={int(busy_ms)}")
        self.version = schema.migrate(self.db)
        self._owner_only()

    def _owner_only(self) -> None:
        """People's names, labels and counts: readable by the program's own user only (Linux)."""
        if os.name != "posix":
            return
        for suffix in ("", "-wal", "-shm"):
            try:
                os.chmod(f"{self.path}{suffix}", 0o600)
            except OSError:
                pass

    def close(self) -> None:
        self.db.close()

    # -- people

    def add_account(self, name: str, now: int, owner: bool = False) -> int:
        name = name.strip()
        if not NAME.match(name):
            raise StoreError("a name is 1 to 60 letters, digits, spaces, dots, dashes or apostrophes")
        try:
            with self.db:
                cursor = self.db.execute("INSERT INTO account (name, created, owner) VALUES (?, ?, ?)",
                                         (name, now, int(owner)))
        except sqlite3.IntegrityError:
            raise StoreError("there is already a person of that name") from None
        return cursor.lastrowid

    def account_id(self, name: str) -> int:
        row = self.db.execute("SELECT id FROM account WHERE name = ?", (name.strip(),)).fetchone()
        if row is None:
            raise StoreError("there is no person of that name")
        return row[0]

    def set_disabled(self, name: str, disabled: bool) -> None:
        account = self.account_id(name)
        with self.db:
            self.db.execute("UPDATE account SET disabled = ? WHERE id = ?", (int(disabled), account))

    # -- devices

    def add_device(self, account_id: int, fingerprint: str, ends: str, label: str, now: int,
                   scopes: str = "maps") -> int:
        label = " ".join(label.split())
        if any(unicodedata.category(character)[0] == "C" for character in label):
            raise StoreError("a label may not hold control characters")
        if len(label) > LABEL_MOST:
            raise StoreError(f"a label is at most {LABEL_MOST} characters")
        with self.db:
            cursor = self.db.execute(
                "INSERT INTO device (account_id, fingerprint, ends, label, scopes, created) VALUES (?, ?, ?, ?, ?, ?)",
                (account_id, fingerprint, ends, label, scopes, now))
        return cursor.lastrowid

    def device_for(self, fingerprint: str) -> DeviceRow | None:
        row = self.db.execute(
            "SELECT device.id, device.account_id, device.scopes, device.created, device.last_used, device.revoked, "
            "account.disabled, account.owner FROM device JOIN account ON account.id = device.account_id "
            "WHERE device.fingerprint = ?", (fingerprint,)).fetchone()
        if row is None:
            return None
        return DeviceRow(row[0], row[1], frozenset(row[2].split()), row[3], row[4], row[5], bool(row[6]),
                         bool(row[7]))

    def touch(self, device_id: int, now: int) -> None:
        with self.db:
            self.db.execute("UPDATE device SET last_used = ? WHERE id = ?", (now, device_id))

    def revoke(self, device_id: int, now: int) -> None:
        with self.db:
            cursor = self.db.execute("UPDATE device SET revoked = ? WHERE id = ? AND revoked IS NULL",
                                     (now, device_id))
        if cursor.rowcount == 0:
            exists = self.db.execute("SELECT 1 FROM device WHERE id = ?", (device_id,)).fetchone()
            raise StoreError("that key is already revoked" if exists else "there is no key with that id")

    def devices(self, name: str | None = None) -> list[dict]:
        query = ("SELECT device.id, account.name, device.label, device.ends, device.scopes, device.created, "
                 "device.last_used, device.revoked, account.disabled FROM device "
                 "JOIN account ON account.id = device.account_id")
        arguments: tuple = ()
        if name is not None:
            query += " WHERE account.id = ?"
            arguments = (self.account_id(name),)
        rows = self.db.execute(query + " ORDER BY device.id", arguments).fetchall()
        keys = ("id", "person", "label", "ends", "scopes", "created", "last_used", "revoked", "disabled")
        return [dict(zip(keys, row)) for row in rows]

    # -- counts

    def add_usage(self, rows: list[tuple[str, int, int, int]]) -> None:
        """Adds (day, device id, requests, bytes) to the daily counts, in one go."""
        if not rows:
            return
        with self.db:
            self.db.executemany(
                "INSERT INTO usage (day, device_id, requests, bytes) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (day, device_id) DO UPDATE SET requests = requests + excluded.requests, "
                "bytes = bytes + excluded.bytes", rows)

    def account_bytes(self, day: str, account_id: int) -> int:
        row = self.db.execute(
            "SELECT COALESCE(SUM(usage.bytes), 0) FROM usage JOIN device ON device.id = usage.device_id "
            "WHERE usage.day = ? AND device.account_id = ?", (day, account_id)).fetchone()
        return int(row[0])

    def month_bytes(self, month: str) -> int:
        row = self.db.execute("SELECT COALESCE(SUM(bytes), 0) FROM usage WHERE substr(day, 1, 7) = ?",
                              (month,)).fetchone()
        return int(row[0])

    def usage_report(self, day: str, month: str) -> list[dict]:
        rows = self.db.execute(
            "SELECT account.name, "
            "COALESCE(SUM(CASE WHEN usage.day = ? THEN usage.requests END), 0), "
            "COALESCE(SUM(CASE WHEN usage.day = ? THEN usage.bytes END), 0), "
            "COALESCE(SUM(CASE WHEN substr(usage.day, 1, 7) = ? THEN usage.requests END), 0), "
            "COALESCE(SUM(CASE WHEN substr(usage.day, 1, 7) = ? THEN usage.bytes END), 0) "
            "FROM account LEFT JOIN device ON device.account_id = account.id "
            "LEFT JOIN usage ON usage.device_id = device.id GROUP BY account.id ORDER BY account.name",
            (day, day, month, month)).fetchall()
        keys = ("person", "requests_today", "bytes_today", "requests_month", "bytes_month")
        return [dict(zip(keys, row)) for row in rows]
