"""The map cache of "Maps from your server" (engine/tilecache.py): oldest-used out first past the cap, down
to 90%; the total after a restart; 204s kept; a new build drops only that map's tiles; a damaged file made
again; a locked file turns the cache off without breaking tiles; nothing written while the disk is short of
room; emptying it."""

import sqlite3

import pytest

from engine import tilecache
from engine.tilecache import MB, ROW_BYTES, DiskCache

BODY = b"\x1f\x8b" + b"t" * 998                                      # 1000 bytes


class Clock:
    def __init__(self):
        self.now = 1_000_000

    def __call__(self):
        self.now += 1
        return self.now


@pytest.fixture
def small(monkeypatch):
    """1 MB counts as 10,000 bytes here, so a cap of 1 "MB" is ten tiles of 1000 bytes and their rows."""
    monkeypatch.setattr(tilecache, "MB", 10_000)


async def opened(home, most_mb=2048, **options) -> DiskCache:
    cache = DiskCache(home, most_mb, clock=Clock(), **options)
    await cache.open()
    return cache


async def test_a_tile_is_kept_and_read_back_for_its_build_only(home):
    cache = await opened(home)
    try:
        assert cache.on and (home / "mapcache" / "tiles.db").is_file()
        cache.put("street", 3, 4, 5, "20261215", BODY)
        cache.put("street", 9, 1, 1, "20261215", b"")              # a 204: "no tile there"
        await cache.settle()
        assert await cache.get("street", 3, 4, 5, "20261215") == BODY
        assert await cache.get("street", 9, 1, 1, "20261215") == b""
        assert await cache.get("street", 3, 4, 5, "20270101") is None     # another build: not this tile
        assert await cache.get("satellite", 3, 4, 5, "20261215") is None
        assert (cache.tiles, cache.total) == (2, len(BODY) + 2 * ROW_BYTES)
        cache.put("street", 3, 4, 5, "20261215", BODY[:500])       # replaced: counted once
        await cache.settle()
        assert (cache.tiles, cache.total) == (2, 500 + 2 * ROW_BYTES)
    finally:
        await cache.close()
    again = await opened(home)                                     # the total after a restart
    try:
        assert (again.tiles, again.total) == (2, 500 + 2 * ROW_BYTES)
        assert again.answer() == {"on": True, "bytes": 500 + 2 * ROW_BYTES, "tiles": 2, "most": 2048 * MB,
                                  "choices": [1024 * MB, 2048 * MB], "writable": True}
    finally:
        await again.close()


async def test_past_the_cap_the_oldest_used_go_first_down_to_90_percent(home, small):
    cache = await opened(home, most_mb=1)                          # 10,000 "bytes"
    try:
        for n in range(9):
            cache.put("street", 5, n, 0, "b1", BODY)
        await cache.settle()
        assert cache.tiles == 9
        assert await cache.get("street", 5, 0, 0, "b1") == BODY    # tile 0 used again: now the newest
        cache._flushed_at = -1e9                                   # its "used" written at the next step
        cache.put("street", 5, 9, 0, "b1", BODY)                   # 10 x 1064 > 10,000: shrink to 9,000 or less
        await cache.settle()
        assert cache.total <= 9_000 and cache.tiles == 8
        assert await cache.get("street", 5, 0, 0, "b1") == BODY    # kept: used lately
        assert await cache.get("street", 5, 1, 0, "b1") is None    # the two oldest went
        assert await cache.get("street", 5, 2, 0, "b1") is None
        assert await cache.get("street", 5, 9, 0, "b1") == BODY
    finally:
        await cache.close()
    with sqlite3.connect(home / "mapcache" / "tiles.db") as db:
        assert db.execute("SELECT COUNT(*) FROM tile").fetchone()[0] == 8


async def test_a_smaller_cap_shrinks_at_once_and_the_file_gives_room_back(home, monkeypatch):
    monkeypatch.setattr(tilecache, "MB", 1_000_000)
    cache = await opened(home, most_mb=2)
    try:
        for n in range(18):
            cache.put("satellite", 6, n, 1, "b1", b"RIFF" + b"\x00" * 4 + b"WEBP" + bytes([n]) * 100_000)
        await cache.settle()
        assert cache.tiles == 18
        await cache._run(lambda: cache._db.execute("PRAGMA wal_checkpoint(TRUNCATE)"))   # all in the file itself
        before = (home / "mapcache" / "tiles.db").stat().st_size
        assert before > 18 * 100_000
        await cache.set_most(1)
        assert cache.total <= 900_000 and cache.tiles == 8
        await cache.close()
        assert (home / "mapcache" / "tiles.db").stat().st_size < before - 900_000
    finally:
        await cache.close()


async def test_a_new_build_drops_only_that_map_s_older_tiles(home):
    cache = await opened(home)
    try:
        cache.put("street", 1, 0, 0, "old", BODY)
        cache.put("street", 1, 1, 0, "new", BODY)
        cache.put("satellite", 1, 0, 0, "old", BODY)
        await cache.settle()
        assert await cache.purge("street", "new") == 1
        assert await cache.get("street", 1, 0, 0, "old") is None
        assert await cache.get("street", 1, 1, 0, "new") == BODY
        assert await cache.get("satellite", 1, 0, 0, "old") == BODY
        assert cache.tiles == 2
    finally:
        await cache.close()


async def test_emptying_it(home):
    cache = await opened(home)
    try:
        for n in range(5):
            cache.put("street", 4, n, 0, "b", BODY)
        await cache.clear()
        assert (cache.tiles, cache.total) == (0, 0)
        assert await cache.get("street", 4, 0, 0, "b") is None
        cache.put("street", 4, 0, 0, "b", BODY)                    # and it goes on working
        await cache.settle()
        assert cache.tiles == 1
    finally:
        await cache.close()


async def test_a_damaged_file_is_made_again(home, caplog):
    folder = home / "mapcache"
    folder.mkdir()
    (folder / "tiles.db").write_bytes(b"this is not a database at all, only words" * 100)
    cache = await opened(home)
    try:
        assert cache.on and cache.tiles == 0
        cache.put("street", 2, 1, 1, "b", BODY)
        await cache.settle()
        assert await cache.get("street", 2, 1, 1, "b") == BODY
        assert "damaged" in caplog.text
    finally:
        await cache.close()


async def test_a_locked_file_turns_the_cache_off_and_nothing_breaks(home, caplog):
    cache = await opened(home)
    await cache.close()
    holder = sqlite3.connect(home / "mapcache" / "tiles.db", isolation_level=None)
    holder.execute("PRAGMA locking_mode = EXCLUSIVE")
    holder.execute("BEGIN EXCLUSIVE")
    try:
        cache = await opened(home)
        cache.put("street", 2, 1, 1, "b", BODY)
        await cache.settle()
        assert cache.on is False
        assert await cache.get("street", 2, 1, 1, "b") is None
        cache.put("street", 2, 1, 1, "b", BODY)                    # off: nothing is tried
        await cache.settle()
        await cache.close()
        assert "off for this run" in caplog.text
    finally:
        holder.execute("ROLLBACK")
        holder.close()


async def test_nothing_is_written_while_the_disk_is_short_of_room(home):
    free = {"bytes": 4_000_000_000}
    cache = await opened(home, free_space=lambda folder: free["bytes"])
    try:
        cache.put("street", 2, 1, 1, "b", BODY)
        await cache.settle()
        assert cache.tiles == 0 and cache.answer()["writable"] is False
        free["bytes"] = 50_000_000_000
        cache._free_at = -1e9                                      # asked again at once, not in a minute
        cache.put("street", 2, 1, 1, "b", BODY)
        await cache.settle()
        assert cache.tiles == 1 and cache.answer()["writable"] is True
        free["bytes"] = 1                                          # what is kept is still read
        cache._free_at = -1e9
        assert await cache.get("street", 2, 1, 1, "b") == BODY
    finally:
        await cache.close()


async def test_nothing_is_made_on_disk_before_it_is_opened(home):
    cache = DiskCache(home)
    assert cache.on is False and await cache.get("street", 0, 0, 0, "b") is None
    cache.put("street", 0, 0, 0, "b", BODY)
    await cache.clear()
    await cache.close()
    assert not (home / "mapcache").exists()


async def test_the_cache_holds_the_tiles_of_one_pass(home):
    """A mark of the pass (never its address or key) is kept beside the tiles; another mark empties the file."""
    cache = await opened(home)
    try:
        cache.put("street", 3, 4, 5, "20261215", BODY)
        await cache.settle()
        assert await cache.claim("mark-of-pass-a") is True        # tiles and no mark: whose they are is unknown
        assert cache.tiles == 0
        cache.put("street", 3, 4, 5, "20261215", BODY)
        await cache.settle()
        assert await cache.claim("mark-of-pass-a") is False and cache.tiles == 1
    finally:
        await cache.close()
    again = await opened(home)                                     # after a restart: the same pass keeps them
    try:
        assert await again.claim("mark-of-pass-a") is False and again.tiles == 1
        assert await again.claim("mark-of-pass-b") is True         # another server or key: emptied first
        assert again.tiles == 0 and await again.get("street", 3, 4, 5, "20261215") is None
    finally:
        await again.close()
