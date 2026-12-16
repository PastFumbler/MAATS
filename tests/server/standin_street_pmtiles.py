"""A stand-in for the pmtiles program in the tests of the map fetch (server/fetch_maps.py). It asks only the
address it is given (in the tests the stand-in build host on 127.0.0.1) and never anything else.

    standin_street_pmtiles.py extract <url> <out> --maxzoom=N [--dry-run]
    standin_street_pmtiles.py verify <file>

`extract` reads the first bytes of <url> (so the build really came from the stand-in), says the size it will
write as pmtiles' dry run does, and writes a tiny made-up street map (gzip vector tiles, zoom 0 to N) padded to
exactly that size. MAATS_STANDIN_STREET sets how it behaves: ok (default) | short (5% smaller than measured) |
fail (the download stops) | badverify (verify fails) | badzoom (the map stops one zoom short) | slow (it writes a
little, then waits a minute: the job must stop it).
"""

import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import packmaker  # noqa: E402

SIZE = 200_000


def made(maxzoom: int) -> bytes:
    tiles = {(0, 0, 0): packmaker.mvt("world"), (maxzoom, 3, 5): packmaker.mvt("a made-up harbour")}
    return packmaker.pack_bytes(tiles, maxzoom=maxzoom)


def extract(arguments: list[str]) -> int:
    url, out = arguments[0], Path(arguments[1])
    maxzoom = next(int(one.split("=", 1)[1]) for one in arguments if one.startswith("--maxzoom="))
    mode = os.environ.get("MAATS_STANDIN_STREET", "ok")
    request = urllib.request.Request(url, headers={"Range": "bytes=0-126"})
    with urllib.request.urlopen(request, timeout=10) as answer:
        if not answer.read(127).startswith(b"PMTiles\x03"):
            print("the remote file is not a PMTiles archive", flush=True)
            return 1
    if "--dry-run" in arguments:
        print(f"fetching 3 dirs, 3 chunks would result in an archive size of {SIZE / 1e3:.1f} kB.", flush=True)
        return 0
    if mode == "slow":                    # a long download: some bytes, then it waits (the job stops it)
        out.write_bytes(b"\x00" * 1000)
        print("fetching chunks ...", flush=True)
        time.sleep(60)
        return 1
    if mode == "fail":
        out.write_bytes(b"\x00" * 1000)
        print("failed to fetch chunk: server closed the stream", flush=True)
        return 1
    body = made(maxzoom - 1 if mode == "badzoom" else maxzoom)
    size = int(SIZE * 0.95) if mode == "short" else SIZE
    out.write_bytes(body + b"\x00" * (size - len(body)))
    print("Completed.", flush=True)
    return 0


def verify(arguments: list[str]) -> int:
    with open(arguments[0], "rb") as source:
        ok = source.read(127).startswith(b"PMTiles\x03") and os.environ.get("MAATS_STANDIN_STREET") != "badverify"
    print("Completed verify." if ok else "the archive is damaged", flush=True)
    return 0 if ok else 1


def main(arguments: list[str]) -> int:
    if arguments[:1] == ["extract"]:
        return extract(arguments[1:])
    if arguments[:1] == ["verify"]:
        return verify(arguments[1:])
    print("unknown command", flush=True)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
