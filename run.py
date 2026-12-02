"""Start Planitir - MAATS: the engine on 127.0.0.1 and the native window showing its page.

    python run.py                          the application, with the real feeds
    python run.py --source fake            the same with a made-up fleet, no internet
    python run.py --no-window --source fake --port 8765 --token test    for tests

See docs/ARCHITECTURE.md, "Starting".
"""

import argparse
import asyncio
import logging
import secrets
import socket
import sys
import threading

from engine.app import Engine, serve
from engine.keys import guard_logs
from engine.sources import SOURCE_CHOICES


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Planitir - MAATS: a live tracker of ships and planes.")
    parser.add_argument("--port", type=int, default=0, help="port on 127.0.0.1 (default: any free one)")
    parser.add_argument("--token", help="access token (default: a new random one)")
    parser.add_argument("--no-window", action="store_true", help="engine only, for tests and browsers")
    parser.add_argument("--source", choices=SOURCE_CHOICES, default="live",
                        help="what the layer switches drive: the real feeds (live, the default), "
                             "a made-up fleet (fake) or nothing (none)")
    parser.add_argument("--seed", type=int, default=0, help="seed of the fake fleet")
    parser.add_argument("--debug-port", type=int,
                        help="WebView2 remote debugging port; tests only, never in normal use")
    return parser.parse_args()


class EngineThread(threading.Thread):
    """The engine on its own event loop, because the window needs the main thread."""

    def __init__(self, engine: Engine, sock: socket.socket):
        super().__init__(name="engine", daemon=True)
        self.engine, self.sock = engine, sock
        self.ready = threading.Event()

    def run(self) -> None:
        asyncio.run(self._main())

    async def _main(self) -> None:
        self._engine_loop = asyncio.get_running_loop()
        self._closing = asyncio.Event()
        await serve(self.engine, self.sock, on_ready=self.ready.set, stop=self._closing)

    def shut_down(self) -> None:
        self._engine_loop.call_soon_threadsafe(self._closing.set)
        self.join(timeout=5)


def main() -> int:
    args = parse_arguments()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    # Bound here and handed to the engine, so the port is known and ours
    # before the window is pointed at it. 127.0.0.1 only: never the network.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", args.port))
    except OSError as error:
        print(f"Cannot use port {args.port} on 127.0.0.1: {error}", file=sys.stderr)
        return 1
    port = sock.getsockname()[1]
    token = args.token or secrets.token_urlsafe(24)
    url = f"http://127.0.0.1:{port}/?token={token}"
    engine = Engine(token=token, source=args.source, seed=args.seed)
    # A second net: whatever writes a log line, the user's keys are blanked out of it.
    guard_logs(engine.keys)

    if args.no_window:
        print(f"Planitir - MAATS engine running. Open {url}", flush=True)
        try:
            asyncio.run(serve(engine, sock))
        except KeyboardInterrupt:
            pass
        return 0

    thread = EngineThread(engine, sock)
    thread.start()
    if not thread.ready.wait(timeout=10):
        print("The engine did not start.", file=sys.stderr)
        return 1
    from engine.shell import open_window
    open_window(url, args.debug_port)
    thread.shut_down()
    return 0


if __name__ == "__main__":
    sys.exit(main())
