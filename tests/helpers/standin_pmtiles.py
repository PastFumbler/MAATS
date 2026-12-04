"""A stand-in for the pmtiles command, for the tests of tools/get_pack.py and
the Map library job. It never contacts anything but the address it is given,
which in the tests is a stand-in build host on 127.0.0.1.

    standin_pmtiles.py version
    standin_pmtiles.py extract <url> <out> --maxzoom=N [--dry-run]
    standin_pmtiles.py verify <file>

`extract` reads the first bytes of <url> (so the build really came from the
stand-in host), says a made-up size like pmtiles' dry run, holds <out> open
while it prints pmtiles' progress bar, and writes a tiny made-up pack of zoom
0 to N with the source's own tile type (a street map is vector, a terrain
map webp). How it behaves is set by environment variables:

    MAATS_STANDIN_PMTILES   fast (default) | slow (about 15 s) | fail | badzoom
                            | diskfull (stops as on a full disk) | damaged (writes
                            a file that is not a pack) | slowmeasure (the dry run
                            takes 60 s) | slowverify (verify takes 60 s)
    MAATS_STANDIN_SIZE      the made-up size in bytes (default 2,500,000)
    MAATS_STANDIN_PIDFILE   a file to write this process's id into (verify
                            writes it into that name plus ".verify")
"""

import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tinypacks import TILE_TYPES, tiny_pack_bytes  # noqa: E402

TILE_NAMES = {number: name for name, number in TILE_TYPES.items()}


def _bar(done: int, total: int) -> str:
    percent = int(done * 100 / total) if total else 0
    filled = percent // 5
    return (f"\rfetching chunks {percent:3d}% |{'█' * filled}{' ' * (20 - filled)}| "
            f"({done / 1e6:.1f}/{total / 1e6:.1f} MB, 1.0 MB/s) [1s:2s]")


def extract(arguments: list[str]) -> int:
    url, out = arguments[0], Path(arguments[1])
    maxzoom = next(int(one.split("=", 1)[1]) for one in arguments if one.startswith("--maxzoom="))
    dry_run = "--dry-run" in arguments
    mode = os.environ.get("MAATS_STANDIN_PMTILES", "fast")
    size = int(os.environ.get("MAATS_STANDIN_SIZE", "2500000"))
    pidfile = os.environ.get("MAATS_STANDIN_PIDFILE")
    if pidfile:
        Path(pidfile).write_text(str(os.getpid()), encoding="ascii")
    request = urllib.request.Request(url, headers={"Range": "bytes=0-126"})
    with urllib.request.urlopen(request, timeout=10) as response:
        first = response.read(127)
        if not first.startswith(b"PMTiles\x03"):
            print("the remote file is not a PMTiles archive", flush=True)
            return 1
    tiles = TILE_NAMES.get(first[99], "unknown")
    if dry_run:
        if mode == "slowmeasure":
            time.sleep(60)
        print(f"fetching 3 dirs, 3 chunks would result in an archive size of {size / 1e6:.1f} MB.", flush=True)
        return 0
    steps, gap = (60, 0.25) if mode == "slow" else (4, 0.05)
    with open(out, "wb") as held:                    # reserved at the start, as pmtiles does
        held.write(b"\x00" * 1024)
        held.flush()
        for step in range(steps + 1):
            sys.stdout.buffer.write(_bar(size * step // steps, size).encode("utf-8"))
            sys.stdout.buffer.flush()
            if mode == "fail" and step == 2:
                print("\nfailed to fetch chunk: server closed the stream", flush=True)
                return 1
            if mode == "diskfull" and step == 2:
                print("\nwrite failed: There is not enough space on the disk.", flush=True)
                return 1
            time.sleep(gap)
    if mode == "damaged":
        out.write_bytes(b"\x00not a map at all\x00" * 64)
        print("\nCompleted.", flush=True)
        return 0
    out.write_bytes(tiny_pack_bytes(maxzoom - 1 if mode == "badzoom" else maxzoom, tiles))
    print("\nCompleted.", flush=True)
    return 0


def verify(arguments: list[str]) -> int:
    pidfile = os.environ.get("MAATS_STANDIN_PIDFILE")
    if pidfile:
        Path(pidfile + ".verify").write_text(str(os.getpid()), encoding="ascii")
    if os.environ.get("MAATS_STANDIN_PMTILES") == "slowverify":
        with open(arguments[0], "rb"):             # held open meanwhile, as a real check would
            time.sleep(60)
    with open(arguments[0], "rb") as source:
        ok = source.read(127).startswith(b"PMTiles\x03")
    print("Completed verify." if ok else "not a PMTiles archive", flush=True)
    return 0 if ok else 1


def main(arguments: list[str]) -> int:
    if arguments[:1] == ["version"]:
        print("pmtiles 1.31.2 (stand-in)")
        return 0
    if arguments[:1] == ["extract"]:
        return extract(arguments[1:])
    if arguments[:1] == ["verify"]:
        return verify(arguments[1:])
    print("unknown command", flush=True)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
