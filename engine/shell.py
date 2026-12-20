"""The native window: a pywebview window on WebView2 showing the engine's page."""

import sys

from . import APP_NAME
from .install import icon_path

WINDOW_TITLE = APP_NAME
# Painted before the page arrives, so start-up never flashes white.
BACKGROUND = "#05080d"

# Windows' MessageBoxW flags and answer (winuser.h).
MB_OK, MB_OKCANCEL = 0x0, 0x1
MB_ICONERROR, MB_ICONWARNING = 0x10, 0x30
MB_SETFOREGROUND, MB_TOPMOST = 0x10000, 0x40000
IDOK = 1


def open_window(url: str, debug_port: int | None = None, on_minimised=None, on_window=None) -> None:
    """Show the window and block until the user closes it. Call on the main thread.
    Raises whatever stops the window's parts from loading (run.py says so in a box).
    `on_minimised`, if given, is called (on a thread of pywebview's, with no
    arguments) each time the user minimises the window: the engine then tells
    the page, so that a live stream playing in it stops. `on_window`, if
    given, is called once with the window as soon as it is made (before it
    shows): run.py hands the engine its Save and Open boxes (FileBoxes)."""
    # Imported here: loading pywebview is slow and the engine alone never needs it.
    import webview

    if debug_port is not None:
        # Lets test tools drive the real window. Anything on this PC could use
        # it to control the application, so it is never on in normal runs.
        webview.settings["REMOTE_DEBUGGING_PORT"] = debug_port
    window = webview.create_window(WINDOW_TITLE, url, width=1600, height=900, min_size=(1000, 600),
                                   background_color=BACKGROUND)
    if on_minimised is not None and window is not None:
        # WebView2 does not always tell the page that its window was minimised;
        # pywebview's own event does (docs/ARCHITECTURE.md, "A live stream in the panel").
        window.events.minimized += on_minimised
    if on_window is not None and window is not None:
        on_window(window)
    icon = icon_path()
    # Private mode: nothing the page stores outlives the window. The port and
    # token change on every start anyway, so nothing stored could be reused.
    # The icon shows in the title bar and the taskbar instead of Python's.
    webview.start(gui="edgechromium", private_mode=True, icon=str(icon) if icon else None)


def _one_path(chosen) -> str | None:
    """pywebview answers a path, a tuple of paths, or None (Cancel)."""
    if isinstance(chosen, (list, tuple)):
        chosen = chosen[0] if chosen else None
    return chosen if isinstance(chosen, str) and chosen else None


class FileBoxes:
    """Windows' own Save and Open boxes over the app's window (pywebview's create_file_dialog), for the engine
    alone: the page never opens one and never learns a path (docs/ARCHITECTURE.md, "Favourites (part 1b)").
    Each call holds its thread until the user closes the box, so it is never called on the window's own thread
    (the engine calls it on a thread of its own). Each answers the path chosen, or None for Cancel."""

    def __init__(self, window):
        self.window = window

    def save(self, name: str, file_types) -> str | None:
        import webview

        return _one_path(self.window.create_file_dialog(webview.FileDialog.SAVE, save_filename=name,
                                                        file_types=tuple(file_types)))

    def open(self, file_types) -> str | None:
        import webview

        return _one_path(self.window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=False,
                                                        file_types=tuple(file_types)))


def close_window() -> None:
    """Closes the window from any thread (the one-button update does, once the
    swap is under way); open_window then returns and the app ends."""
    import webview

    for window in list(webview.windows):
        window.destroy()


def message_box(text: str, ask: bool = False) -> bool:
    """A plain Windows message box over everything, for when there is no other
    way to tell the user (no window yet, no console). With `ask` it has OK and
    Cancel and answers True for OK. Answers False where there are no boxes."""
    if sys.platform != "win32":
        return False
    import ctypes

    flags = (MB_OKCANCEL | MB_ICONWARNING if ask else MB_OK | MB_ICONERROR) | MB_SETFOREGROUND | MB_TOPMOST
    try:
        return ctypes.windll.user32.MessageBoxW(None, text, APP_NAME, flags) == IDOK
    except OSError:
        return False
