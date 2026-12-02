"""The native window: a pywebview window on WebView2 showing the engine's page."""

from . import APP_NAME

WINDOW_TITLE = APP_NAME
# Painted before the page arrives, so start-up never flashes white.
BACKGROUND = "#05080d"


def open_window(url: str, debug_port: int | None = None) -> None:
    """Show the window and block until the user closes it. Call on the main thread."""
    # Imported here: loading pywebview is slow and the engine alone never needs it.
    import webview

    if debug_port is not None:
        # Lets test tools drive the real window. Anything on this PC could use
        # it to control the application, so it is never on in normal runs.
        webview.settings["REMOTE_DEBUGGING_PORT"] = debug_port
    webview.create_window(WINDOW_TITLE, url, width=1600, height=900, min_size=(1000, 600),
                          background_color=BACKGROUND)
    # Private mode: nothing the page stores outlives the window. The port and
    # token change on every start anyway, so nothing stored could be reused.
    webview.start(gui="edgechromium", private_mode=True)
