"""Device keys (docs/SERVER.md, "Access: people, devices and keys").

A key is "mts_" plus 43 random characters (32 random bytes, base64url). It is
shown once, when the owner makes it, and never stored: the database keeps its
SHA-256 fingerprint and its last 4 characters. A long random key needs no
slow hash. A key unused for 90 days expires; "last used" is written at most
once an hour.

Every refusal does the same work (one hash, one look-up) and gets the same
answer, whatever was wrong: no key, a malformed one, an unknown, revoked or
expired one, a key without the scope, or a person switched off.
"""

from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import time

from .store import DeviceRow, Store

PREFIX = "mts_"
SHAPE = re.compile(r"mts_[A-Za-z0-9_-]{43}")
HEADER_MOST = 200
EXPIRES_AFTER = 90 * 24 * 3600
TOUCH_EVERY = 3600
MAPS = "maps"


def make_key() -> str:
    return PREFIX + secrets.token_urlsafe(32)


def fingerprint(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8", "surrogatepass")).hexdigest()


def bearer(authorization: str | None) -> str:
    """The key in an Authorization header ("Bearer <key>"), or "" when there is none."""
    if not authorization:
        return ""
    text = authorization[:HEADER_MOST]
    scheme, _, key = text.partition(" ")
    if scheme.lower() != "bearer":
        return ""
    return key.strip()


class Accounts:
    def __init__(self, store: Store, clock=time.time) -> None:
        self.store = store
        self.clock = clock

    def check(self, authorization: str | None, scope: str = MAPS) -> DeviceRow | None:
        """The device of a good key, or None. The same work for every refusal."""
        key = bearer(authorization)
        shaped = SHAPE.fullmatch(key) is not None
        # A malformed key is hashed too (with a mark that no real key starts with), and looked up.
        row = self.store.device_for(fingerprint(key if shaped else "!" + key))
        now = int(self.clock())
        good = (shaped and row is not None and row.revoked is None and not row.disabled
                and scope in row.scopes and now - (row.last_used or row.created) < EXPIRES_AFTER)
        if not good:
            return None
        if row.last_used is None or now - row.last_used >= TOUCH_EVERY:
            try:
                self.store.touch(row.id, now)
            except sqlite3.OperationalError:    # the database is busy: "last used" is written next time
                pass
        return row

    def add_person(self, name: str, owner: bool = False) -> int:
        return self.store.add_account(name, int(self.clock()), owner)

    def new_key(self, name: str, label: str, scopes: str = MAPS) -> tuple[str, int]:
        """A new key for that person: (the key, its id). The key itself is not kept."""
        account = self.store.account_id(name)
        key = make_key()
        device = self.store.add_device(account, fingerprint(key), key[-4:], label, int(self.clock()), scopes)
        return key, device
