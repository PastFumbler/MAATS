"""Byte-range serving of files under the data folder's packs/."""

import subprocess
import sys

import pytest

DATA = bytes(range(256)) * 40  # 10,240 bytes, every position recognisable
BIG = "/packs/big.pmtiles"


@pytest.fixture
async def client(start, home):
    (home / "packs" / "world.pmtiles").write_bytes(DATA)
    return await start()


async def fetch(client, range_header, path="/packs/world.pmtiles"):
    reply = await client.get(path, headers={"Range": range_header})
    return reply, await reply.read()


async def test_whole_file(client):
    reply = await client.get("/packs/world.pmtiles")
    assert reply.status == 200
    assert await reply.read() == DATA
    assert reply.headers["Accept-Ranges"] == "bytes"
    assert reply.headers["Content-Length"] == str(len(DATA))
    assert reply.headers["Cache-Control"] == "no-store"
    assert reply.headers["Content-Type"] == "application/vnd.pmtiles"


@pytest.mark.parametrize("header, first, last", [
    ("bytes=0-0", 0, 0),
    ("bytes=0-126", 0, 126),           # the PMTiles header read
    ("bytes=100-199", 100, 199),
    ("bytes=10239-10239", 10239, 10239),
    ("bytes=5000-", 5000, 10239),      # from a position to the end
    ("bytes=0-", 0, 10239),
    ("bytes=-1", 10239, 10239),        # the last n bytes
    ("bytes=-500", 9740, 10239),
    ("bytes=10000-99999", 10000, 10239),  # an end past the file is cut to the file
    ("bytes=-99999", 0, 10239),           # more than the file has: all of it
])
async def test_range_forms(client, header, first, last):
    reply, body = await fetch(client, header)
    assert reply.status == 206
    assert body == DATA[first:last + 1]
    assert reply.headers["Content-Range"] == f"bytes {first}-{last}/{len(DATA)}"
    assert reply.headers["Content-Length"] == str(last - first + 1)
    assert reply.headers["Accept-Ranges"] == "bytes"
    assert reply.headers["Cache-Control"] == "no-store"
    assert reply.headers["Content-Type"] == "application/vnd.pmtiles"


@pytest.mark.parametrize("header", ["bytes=10240-", "bytes=10240-10300", "bytes=99999-",
                                    "bytes=200-100"])
async def test_out_of_range_is_416(client, header):
    reply, _ = await fetch(client, header)
    assert reply.status == 416
    assert reply.headers["Content-Range"] == f"bytes */{len(DATA)}"


async def test_head_reports_the_size_without_a_body(client):
    reply = await client.head("/packs/world.pmtiles")
    assert reply.status == 200
    assert reply.headers["Content-Length"] == str(len(DATA))
    assert reply.headers["Accept-Ranges"] == "bytes"


@pytest.mark.parametrize("name, mime, cache", [
    ("assets/fonts/Noto Sans Regular/0-255.pbf", "application/x-protobuf", None),
    ("assets/sprites/v4/dark.json", "application/json", None),
    ("assets/sprites/v4/dark@2x.png", "image/png", None),
    ("other.pmtiles", "application/vnd.pmtiles", "no-store"),
])
async def test_mime_types(start, home, name, mime, cache):
    path = home / "packs" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"0123456789")
    client = await start()
    reply = await client.get("/packs/" + name, headers={"Range": "bytes=2-5"})
    assert reply.status == 206 and await reply.read() == b"2345"
    assert reply.headers["Content-Type"] == mime
    assert reply.headers.get("Cache-Control") == cache


def make_sparse_file(path, size, marks):
    """A file of `size` bytes that takes almost no disk space, with a few known bytes in it."""
    path.touch()
    if sys.platform == "win32":
        # Without this flag NTFS would really write every zero.
        done = subprocess.run(["fsutil", "sparse", "setflag", str(path)], capture_output=True)
        if done.returncode != 0:
            pytest.skip("cannot make a sparse file here")
    with path.open("r+b") as file:
        for offset, mark in marks.items():
            file.seek(offset)
            file.write(mark)
        file.truncate(size)


async def test_ranges_in_a_file_larger_than_4_gb(start, home):
    size = 6 * 1024 ** 3 + 12345  # past both the 2 GB and the 4 GB limits of 32-bit sizes
    marks = {0: b"HEAD-MARK", 2 ** 31 + 7: b"TWO-GIG-MARK", 2 ** 32 + 99: b"FOUR-GIG-MARK",
             size - 9: b"TAIL-MARK"}
    make_sparse_file(home / "packs" / "big.pmtiles", size, marks)
    client = await start()

    for offset, mark in marks.items():
        last = offset + len(mark) - 1
        reply, body = await fetch(client, f"bytes={offset}-{last}", BIG)
        assert reply.status == 206 and body == mark
        assert reply.headers["Content-Range"] == f"bytes {offset}-{last}/{size}"

    reply, body = await fetch(client, "bytes=-9", BIG)
    assert reply.status == 206 and body == b"TAIL-MARK"
    assert reply.headers["Content-Range"] == f"bytes {size - 9}-{size - 1}/{size}"

    reply, body = await fetch(client, f"bytes={size - 9}-", BIG)
    assert reply.status == 206 and body == b"TAIL-MARK"

    reply, _ = await fetch(client, f"bytes={size}-", BIG)
    assert reply.status == 416 and reply.headers["Content-Range"] == f"bytes */{size}"

    head = await client.head(BIG)
    assert head.headers["Content-Length"] == str(size)
