"""Times one screen of tiles from the program on this machine (docs/SERVER.md, "Testing").

    MAATS_SPEEDTEST_KEY=<a key> python -m server.speedtest [--port 4300] [--map street] [--z 12]
                                                          [--x N --y N]

Asks only 127.0.0.1, 6 tiles at once (as the app does), for a screen of
8 x 5 tiles round the given tile, and prints the time and the answers'
counts. The key is read from MAATS_SPEEDTEST_KEY and never printed.
The tests run the same `screen()` against made-up files.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
import time
from collections import Counter

import aiohttp

HOST = "127.0.0.1"
ENDINGS = {"street": "mvt", "satellite": "webp"}


def screen_tiles(z: int, x: int, y: int, columns: int = 8, rows: int = 5) -> list[tuple[int, int, int]]:
    """The tiles of a screen of columns x rows round (x, y) at zoom z."""
    side = 1 << z
    left, top = x - columns // 2, y - rows // 2
    return [(z, (left + column) % side, min(side - 1, max(0, top + row)))
            for row in range(rows) for column in range(columns)]


async def screen(port: int, key: str, map_id: str, tiles: list[tuple[int, int, int]], at_once: int = 6) -> dict:
    """Fetches the tiles from 127.0.0.1:<port>: {"seconds", "answers" (status: count), "bytes"}."""
    ending = ENDINGS[map_id]
    answers: Counter = Counter()
    sent = 0
    connector = aiohttp.TCPConnector(limit=at_once)
    async with aiohttp.ClientSession(connector=connector, cookie_jar=aiohttp.DummyCookieJar(),
                                     auto_decompress=False,
                                     headers={"Authorization": f"Bearer {key}"}) as session:
        gate = asyncio.Semaphore(at_once)

        async def one(z: int, x: int, y: int) -> None:
            nonlocal sent
            async with gate:
                async with session.get(f"http://{HOST}:{port}/maps/v1/{map_id}/{z}/{x}/{y}.{ending}",
                                       allow_redirects=False) as response:
                    body = await response.read()
                    answers[response.status] += 1
                    sent += len(body)

        began = time.perf_counter()
        await asyncio.gather(*(one(*tile) for tile in tiles))
        seconds = time.perf_counter() - began
    return {"seconds": seconds, "answers": dict(answers), "bytes": sent}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m server.speedtest", description=__doc__.split("\n")[0])
    parser.add_argument("--port", type=int, default=4300)
    parser.add_argument("--map", choices=sorted(ENDINGS), default="street")
    parser.add_argument("--z", type=int, default=12)
    parser.add_argument("--x", type=int, default=2148)
    parser.add_argument("--y", type=int, default=1436)
    arguments = parser.parse_args(argv)
    key = os.environ.get("MAATS_SPEEDTEST_KEY", "")
    if not key:
        print("Set MAATS_SPEEDTEST_KEY to a key first (it is not printed).")
        return 2
    result = asyncio.run(screen(arguments.port, key, arguments.map,
                                screen_tiles(arguments.z, arguments.x, arguments.y)))
    print(f"{sum(result['answers'].values())} tiles in {result['seconds']:.3f} s, "
          f"{result['bytes'] / 1e6:.2f} MB; answers {result['answers']}")
    return 0 if set(result["answers"]) <= {200, 204} else 1


if __name__ == "__main__":
    sys.exit(main())
