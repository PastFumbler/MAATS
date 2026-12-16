"""The database's tables (docs/SERVER.md, "Access: people, devices and keys").

One SQLite file in WAL mode. A later password sign-in adds columns to
`account` and gives out rows of `device` the same way; it never adds another
key table. `usage` holds only bytes and requests per device per UTC day.
Times are whole seconds since 1970 (UTC).
"""

from __future__ import annotations

import sqlite3

VERSION = 1

TABLES = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0,
    owner INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS device (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES account(id),
    fingerprint TEXT NOT NULL UNIQUE,
    ends TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    scopes TEXT NOT NULL DEFAULT 'maps',
    created INTEGER NOT NULL,
    last_used INTEGER,
    revoked INTEGER
);
CREATE INDEX IF NOT EXISTS device_account ON device(account_id);
CREATE TABLE IF NOT EXISTS usage (
    day TEXT NOT NULL,
    device_id INTEGER NOT NULL REFERENCES device(id),
    requests INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, device_id)
);
"""


class SchemaError(Exception):
    """The database was made by a newer program."""


def migrate(connection: sqlite3.Connection) -> int:
    """Makes or upgrades the tables; returns the schema version."""
    connection.executescript(TABLES)
    row = connection.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    if row is None:
        connection.execute("INSERT INTO meta (key, value) VALUES ('schema_version', ?)", (str(VERSION),))
        connection.commit()
        return VERSION
    found = int(row[0])
    if found > VERSION:
        raise SchemaError(f"the database is of schema {found}, newer than this program's {VERSION}")
    return found
