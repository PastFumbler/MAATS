"""Start Planeteer - MAATS: the engine on 127.0.0.1 and the native window showing its page.

    python run.py                          the application, with the real feeds
    python run.py --source fake            the same with a made-up fleet, no internet
    python run.py --no-window --source fake --port 8765 --token test    for tests

An installed copy starts it as runtime\\Planeteer-MAATS.exe app\\run.py: a renamed
pythonw.exe, with no console. Its log lines then go to a file in the data
folder, and what the user must know goes into a message box.

The swap of the one-button update (engine/updater.py) starts it with
--after-update <ok-file> --updated-from <version> (the new version) or
--update-failed <version> (the old one again); see docs/ARCHITECTURE.md,
"Starting" and "Installing". Install.cmd starts a newer version over an older
one with --updated-from <version> too ("What's new").
"""

import argparse
import asyncio
import logging
import logging.handlers
import os
import secrets
import socket
import sys
import threading
import webbrowser
from pathlib import Path

import engine.install
import engine.shell
from engine import APP_NAME, __version__
from engine.app import Engine, serve
from engine.config import data_home
from engine.keys import guard_logs
from engine.sources import SOURCE_CHOICES

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
LOG_FILE = "maats.log"
LOG_BYTES = 1_000_000        # then maats.log.1, .2 and .3 are kept, the oldest dropped
LOG_COPIES = 3

NO_ENGINE = f"{APP_NAME} could not start: the part of it that works in the background did not come up."
NO_WEBVIEW2 = (f"{APP_NAME} needs Microsoft's WebView2, a free part of Windows that shows web pages "
               "inside apps. It is missing on this PC.\n\n"
               "Press OK to open Microsoft's download page; install it, then start "
               f"{APP_NAME} again.\nPress Cancel to try starting anyway.")
NO_WINDOW_PARTS = (f"{APP_NAME} could not open its window: a part it needs could not be loaded.\n\n"
                   "On Windows 11 a likely cause is Smart App Control, which blocks apps that are not "
                   "signed with a paid certificate (this one is not). It is shown in Windows Security, "
                   "App & browser control, Smart App Control.")
# After Cancel ("try anyway") on the WebView2 box, WebView2 is the likely cause.
NO_WINDOW_WEBVIEW2 = (f"{APP_NAME} could not open its window. Microsoft's WebView2 seems to be missing "
                      f"on this PC: install it from {engine.install.WEBVIEW2_PAGE}, then start "
                      f"{APP_NAME} again.")
UNEXPECTED = f"{APP_NAME} stopped because of an error it did not expect."


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Planeteer - MAATS: a live tracker of ships and planes.")
    parser.add_argument("--port", type=int, default=0, help="port on 127.0.0.1 (default: any free one)")
    parser.add_argument("--token", help="access token (default: a new random one)")
    parser.add_argument("--no-window", action="store_true", help="engine only, for tests and browsers")
    parser.add_argument("--source", choices=SOURCE_CHOICES, default="live",
                        help="what the layer switches drive: the real feeds (live, the default), "
                             "a made-up fleet (fake) or nothing (none)")
    parser.add_argument("--seed", type=int, default=0, help="seed of the fake fleet")
    parser.add_argument("--debug-port", type=int,
                        help="WebView2 remote debugging port; tests only, never in normal use")
    # Given only by the swap of the one-button update (engine/updater.py), never by a person.
    parser.add_argument("--after-update", metavar="OK_FILE",
                        help="started by an update: write this file once the page has connected")
    parser.add_argument("--update-failed", metavar="VERSION",
                        help="started again after the update to VERSION did not happen")
    # Given only by the swap (the new version's start) and by Install.cmd, never by a person.
    parser.add_argument("--updated-from", metavar="VERSION",
                        help="the version this one replaced: What's new lists every version since")
    parser.add_argument("--tour", action="store_true",
                        help="offer the first-open tour even with --source fake (tests and pictures only)")
    parser.add_argument("--no-tour", action="store_true",
                        help="never open the first-open tour by itself (pictures with the real data folder)")
    parser.add_argument("--whats-new", action="store_true",
                        help="open What's new by itself in a copy set up from the source too (tests and pictures only)")
    parser.add_argument("--no-whats-new", action="store_true",
                        help="never open What's new by itself (pictures with the real data folder)")
    return parser.parse_args()


def has_console() -> bool:
    """False under pythonw.exe (and so the installed Planeteer-MAATS.exe): there
    is no console, and sys.stderr is None."""
    return sys.stderr is not None


def log_path() -> Path:
    return data_home() / "logs" / LOG_FILE


def set_up_logging(console: bool) -> Path | None:
    """Log lines go to the console; without one, to <data folder>\\logs\\maats.log
    (1 MB, three older copies kept). Called BEFORE guard_logs, so the guard
    that blanks the user's keys out of log lines covers the file too. Answers
    the log file's path, or None when there is no file."""
    if console:
        logging.basicConfig(level=logging.INFO, format=LOG_FORMAT)
        return None
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    path = log_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handler = logging.handlers.RotatingFileHandler(path, maxBytes=LOG_BYTES, backupCount=LOG_COPIES,
                                                       encoding="utf-8")
    except OSError:
        return None
    handler.setFormatter(logging.Formatter(LOG_FORMAT))
    root.addHandler(handler)
    # With no console, an error nobody catches would vanish: write it down.
    sys.excepthook = lambda kind, error, trace: logging.critical(
        "Stopped by an error", exc_info=(kind, error, trace))
    threading.excepthook = lambda hook: logging.error(
        "Error in %s", hook.thread.name if hook.thread else "a thread",
        exc_info=(hook.exc_type, hook.exc_value, hook.exc_traceback))
    return path


def tell(message: str, console: bool, log_file: Path | None = None, ask: bool = False) -> bool:
    """Tell the user something they must know: on the console when there is
    one, else in a message box naming the log file. Written to the log as well.
    With `ask`, the box has OK and Cancel; answers True for OK."""
    logging.error(message.replace("\n\n", " ").replace("\n", " "))
    if console:
        print(message, file=sys.stderr)
        return False
    if log_file is not None:
        message += f"\n\nWhat happened is written in:\n{log_file}"
    return engine.shell.message_box(message, ask=ask)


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


async def engine_alone(maats: Engine, sock: socket.socket, url: str) -> None:
    """--no-window: the engine until Ctrl+C, or until an update closes the app. "running" is
    said once the site takes connections (whoever waits for that line may ask at once)."""
    stop = asyncio.Event()
    maats.quit = stop.set
    await serve(maats, sock, on_ready=lambda: print(f"Planeteer - MAATS engine running. Open {url}", flush=True),
                stop=stop)


def ended(maats: Engine, code: int) -> int:
    """The app has closed. When it closed for the one-button update, the
    process ends now: the swap waits for it to end, and a thread still
    finishing (a worker of the engine) must not keep it waiting."""
    if maats.updates.jobs.closing:
        logging.info("%s closed for the update", APP_NAME)
        logging.shutdown()
        os._exit(code)
    return code


def main() -> int:
    args = parse_arguments()
    console = has_console()
    log_file = set_up_logging(console)
    copy = engine.install.describe()
    logging.info("%s %s starting (%s copy, Python %s)", APP_NAME, __version__,
                 "installed" if copy["installed"] else "developer", sys.version.split()[0])

    webview2_missing = (not args.no_window and sys.platform == "win32"
                        and engine.install.webview2_version() is None)
    if webview2_missing:
        # Checked before anything starts: without it the window cannot open.
        # (This box offers a choice, so it does not point at the log file.)
        if console:
            print(f"{APP_NAME}: Microsoft's WebView2 seems to be missing ({engine.install.WEBVIEW2_PAGE}); "
                  "trying anyway.", file=sys.stderr)
        elif tell(NO_WEBVIEW2, console, ask=True):
            webbrowser.open(engine.install.WEBVIEW2_PAGE)
            return 1

    # Bound here and handed to the engine, so the port is known and ours
    # before the window is pointed at it. 127.0.0.1 only: never the network.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", args.port))
    except OSError as error:
        tell(f"Cannot use port {args.port} on 127.0.0.1: {error}", console, log_file)
        return 1
    port = sock.getsockname()[1]
    token = args.token or secrets.token_urlsafe(24)
    url = f"http://127.0.0.1:{port}/?token={token}"
    maats = Engine(token=token, source=args.source, seed=args.seed, tour=args.tour,
                   no_tour=args.no_tour, updated_from=args.updated_from, whats_new=args.whats_new,
                   no_whats_new=args.no_whats_new)
    # A second net: whatever writes a log line, the user's keys are blanked out of it.
    guard_logs(maats.keys)
    # The one-button update (docs/ARCHITECTURE.md, "The one-button update"): the run the
    # swap started, the old version started again, or an ordinary start that tidies up.
    if args.after_update:
        maats.updates.started_after_update(Path(args.after_update))
    elif args.update_failed:
        maats.updates.started_after_failure(args.update_failed)
    else:
        maats.updates.notes_from_last_swap()
        maats.updates.tidy_soon()

    if args.no_window:
        try:
            asyncio.run(engine_alone(maats, sock, url))
        except KeyboardInterrupt:
            pass
        return ended(maats, 0)

    # The update closes the window, which ends the app (as the user closing it does).
    maats.quit = engine.shell.close_window
    thread = EngineThread(maats, sock)
    thread.start()
    if not thread.ready.wait(timeout=10):
        tell(NO_ENGINE, console, log_file)
        return 1
    try:
        # The window is handed to the engine as its Save and Open boxes: Export and Import of the favourites
        # open them over the window, the engine itself choosing nothing (docs/ARCHITECTURE.md, "Favourites
        # (part 1b)"). With --no-window there are none.
        engine.shell.open_window(url, args.debug_port, on_minimised=maats.window_minimised,
                                 on_window=lambda window: maats.use_file_boxes(engine.shell.FileBoxes(window)))
    except Exception:
        logging.exception("The window could not open")
        tell(NO_WINDOW_WEBVIEW2 if webview2_missing else NO_WINDOW_PARTS, console, log_file)
        thread.shut_down()
        return 1
    thread.shut_down()
    logging.info("%s closed", APP_NAME)
    return ended(maats, 0)


def start() -> int:
    """main(), with anything unexpected written down and told rather than lost
    (an installed copy has no console to show a traceback on)."""
    try:
        return main()
    except Exception:
        logging.exception("Stopped by an error")
        tell(UNEXPECTED, has_console(), log_path() if not has_console() else None)
        return 1


if __name__ == "__main__":
    sys.exit(start())
