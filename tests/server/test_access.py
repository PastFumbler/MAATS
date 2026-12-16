"""Who gets in (docs/SERVER.md, "Access: people, devices and keys"): every refused key
gets the same 401 after the same work; only fingerprints are kept; 90 days unused
expires a key; "last used" is written at most once an hour; scopes; people switched off."""

from __future__ import annotations

import hashlib
import statistics
import time

import pytest

from serverkit import bearer, make_settings, person
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)
from server import accounts
from server.accounts import Accounts

TILE = "/maps/v1/street/0/0/0.mvt"
DAY = 24 * 3600
MADE_UP_KEY = "mts_" + "A" * 43                       # the right shape, but nobody's


def test_a_key_looks_like_this():
    keys = {accounts.make_key() for _ in range(200)}
    assert len(keys) == 200
    assert all(accounts.SHAPE.fullmatch(key) for key in keys)
    assert all(key.startswith("mts_") and len(key) == 47 for key in keys)


@pytest.mark.parametrize(("header", "key"), [
    (None, ""), ("", ""), ("Bearer", ""), ("Bearer ", ""), ("Basic abc", ""), ("bearer  x ", "x"),
    ("Bearer mts_abc", "mts_abc"), ("BEARER k", "k"),
])
def test_the_key_from_the_header(header, key):
    assert accounts.bearer(header) == key


async def _refused_kinds(client, clock) -> dict[str, dict]:
    """Headers for each kind of refused key."""
    server = client.maats
    revoked = person(server, "Revoked person")
    _key, revoked_id = None, None
    for row in server.store.devices("Revoked person"):
        revoked_id = row["id"]
    server.store.revoke(revoked_id, int(clock()))
    expired = person(server, "Expired person")
    server.store.db.execute("UPDATE device SET created = ? WHERE id = (SELECT MAX(id) FROM device)",
                            (int(clock()) - 91 * DAY,))
    server.store.db.commit()
    switched_off = person(server, "Switched-off person")
    server.store.set_disabled("Switched-off person", True)
    server.accounts.add_person("Other scope")
    other_scope, _ = server.accounts.new_key("Other scope", "Laptop", scopes="history")
    good = person(server, "Good person")
    return {
        "no key": {}, "empty": {"Authorization": ""}, "not bearer": {"Authorization": f"Basic {good}"},
        "malformed": bearer("mts_short"), "too long": bearer(good + "x" * 500), "made up": bearer(MADE_UP_KEY),
        "good with one letter changed": bearer(good[:-1] + ("A" if good[-1] != "A" else "B")),
        "revoked": bearer(revoked), "expired": bearer(expired), "switched off": bearer(switched_off),
        "other scope": bearer(other_scope), "fingerprint as key": bearer(accounts.fingerprint(good)),
    }


async def test_every_refused_key_gets_the_same_401(client, clock):
    kinds = await _refused_kinds(client, clock)
    seen = set()
    for name, headers in kinds.items():
        answer = await client.get(TILE, headers=headers)
        body = await answer.read()
        shape = (answer.status, body, answer.headers.get("WWW-Authenticate"), answer.headers["Content-Type"],
                 tuple(sorted(name for name in answer.headers if name.lower() != "date")))
        seen.add(shape)
        assert answer.status == 401, name
    assert len(seen) == 1
    status, body, challenge, _type, _names = seen.pop()
    assert body == b'{"why":"key"}'
    assert challenge == 'Bearer realm="maats"'
    # The same answer for index.json and for an address that does not exist under /maps/v1/.
    for path in ("/maps/v1/index.json", "/maps/v1/nothing-here"):
        answer = await client.get(path, headers=kinds["revoked"])
        assert (answer.status, await answer.read()) == (401, b'{"why":"key"}')


async def test_every_refusal_does_the_same_work(client, clock, monkeypatch):
    kinds = await _refused_kinds(client, clock)
    store = client.maats.store
    looked_up, hashed = [], []
    real_lookup, real_hash = store.device_for, accounts.fingerprint
    monkeypatch.setattr(store, "device_for", lambda fingerprint: looked_up.append(1) or real_lookup(fingerprint))
    monkeypatch.setattr(accounts, "fingerprint", lambda key: hashed.append(1) or real_hash(key))
    for name, headers in kinds.items():
        looked_up.clear()
        hashed.clear()
        assert (await client.get(TILE, headers=headers)).status == 401
        assert (len(hashed), len(looked_up)) == (1, 1), name


async def test_refusals_take_about_the_same_time(tmp_path, maps_folder, make_client, clock):
    """A loose check only (timing on a shared PC is noisy): no kind of refusal is much quicker or slower."""
    client = await make_client(make_settings(tmp_path, maps_folder, limits={"failed_keys_per_hour": 100_000}))
    kinds = await _refused_kinds(client, clock)
    medians = {}
    for name, headers in kinds.items():
        times = []
        for _ in range(15):
            began = time.perf_counter()
            assert (await client.get(TILE, headers=headers)).status == 401
            times.append(time.perf_counter() - began)
        medians[name] = statistics.median(times)
    assert max(medians.values()) - min(medians.values()) < 0.02


async def test_a_good_key_works_and_only_its_fingerprint_is_kept(client, settings):
    key = person(client.maats, "Ada", label="Laptop")
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    rows = client.maats.store.devices()
    assert [(row["person"], row["label"], row["ends"], row["scopes"]) for row in rows] == \
        [("Ada", "Laptop", key[-4:], "maps")]
    stored = client.maats.store.db.execute("SELECT fingerprint FROM device").fetchone()[0]
    assert stored == hashlib.sha256(key.encode()).hexdigest()
    client.maats.store.db.execute("PRAGMA wal_checkpoint(FULL)")
    for path in settings.database.parent.iterdir():          # the database and its WAL: never the key
        assert key.encode() not in path.read_bytes()
        assert key[4:].encode() not in path.read_bytes()


async def test_last_used_is_written_at_most_once_an_hour(client, clock):
    clock.freeze()
    key = person(client.maats)

    def last_used():
        return client.maats.store.db.execute("SELECT last_used FROM device").fetchone()[0]
    assert last_used() is None
    await client.get(TILE, headers=bearer(key))
    first = last_used()
    assert first == int(clock())
    clock.move(3599)
    await client.get(TILE, headers=bearer(key))
    assert last_used() == first
    clock.move(2)
    await client.get(TILE, headers=bearer(key))
    assert last_used() == int(clock())


async def test_90_days_unused_expires_a_key(client, clock):
    clock.freeze()
    key = person(client.maats)
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    clock.move(89 * DAY)
    assert (await client.get(TILE, headers=bearer(key))).status == 200     # used: another 90 days
    clock.move(89 * DAY)
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    clock.move(90 * DAY)
    assert (await client.get(TILE, headers=bearer(key))).status == 401
    never_used = person(client.maats, "Bo")
    clock.move(90 * DAY)
    assert (await client.get(TILE, headers=bearer(never_used))).status == 401


async def test_switching_a_person_off_and_on(client):
    key = person(client.maats, "Ada")
    other = person(client.maats, "Ada", label="Desktop")
    client.maats.store.set_disabled("Ada", True)
    assert (await client.get(TILE, headers=bearer(key))).status == 401
    assert (await client.get(TILE, headers=bearer(other))).status == 401
    client.maats.store.set_disabled("Ada", False)
    assert (await client.get(TILE, headers=bearer(key))).status == 200


async def test_revoking_works_at_once(client):
    key = person(client.maats)
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    key_id = client.maats.store.devices()[0]["id"]
    client.maats.store.revoke(key_id, int(time.time()))
    assert (await client.get(TILE, headers=bearer(key))).status == 401


async def test_a_key_is_never_taken_from_the_address(client):
    key = person(client.maats)
    answer = await client.get(f"{TILE}?key={key}")
    assert answer.status == 401
    answer = await client.get(f"/maps/v1/{key}/0/0/0.mvt")
    assert answer.status == 401


async def test_health_needs_no_key_and_says_nothing_of_people(client):
    person(client.maats, "Ada")
    body = await (await client.get("/health")).text()
    assert "Ada" not in body and "mts_" not in body


def test_check_without_the_web_part(tmp_path):
    from server.store import Store
    store = Store(tmp_path / "maats.db")
    try:
        made = Accounts(store)
        made.add_person("Ada")
        key, key_id = made.new_key("Ada", "Laptop")
        found = made.check(f"Bearer {key}")
        assert found is not None and found.id == key_id and found.scopes == frozenset({"maps"})
        assert made.check(f"Bearer {key}", scope="history") is None
    finally:
        store.close()


async def test_a_busy_database_never_refuses_a_good_key(client, clock, monkeypatch):
    """"Last used" is not written while the owner's command holds the database: the key still works,
    and the program's own connection waits only briefly for the database."""
    import sqlite3
    clock.freeze()
    key = person(client.maats)

    def busy(*_arguments):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(client.maats.store, "touch", busy)
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    assert client.maats.store.db.execute("SELECT last_used FROM device").fetchone()[0] is None
    monkeypatch.undo()
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    assert client.maats.store.db.execute("SELECT last_used FROM device").fetchone()[0] == int(clock())
    assert client.maats.store.db.execute("PRAGMA busy_timeout").fetchone()[0] == 200
