"""The native window minimised: the engine tells the page, so that a live
stream playing in it stops (docs/ARCHITECTURE.md, "A live stream in the panel").
The real window is never opened here: pywebview is a stand-in."""

import asyncio
import inspect
import sys
import threading
import types

import engine.shell
import run
from conftest import next_message, open_ws


def test_the_window_hands_its_minimised_event_to_the_engine(monkeypatch):
    from webview.event import Event

    made = {}

    def create_window(*args, **options):
        window = types.SimpleNamespace()
        window.events = types.SimpleNamespace(minimized=Event(window))
        made["window"] = window
        return window

    stand_in = types.SimpleNamespace(settings={}, create_window=create_window, start=lambda **options: None)
    monkeypatch.setitem(sys.modules, "webview", stand_in)
    monkeypatch.setattr(engine.shell, "icon_path", lambda: None)
    told = threading.Event()
    engine.shell.open_window("http://127.0.0.1:1/?token=t", on_minimised=told.set)
    # What pywebview does when the user minimises the window (on a thread of its own).
    made["window"].events.minimized.set()
    assert told.wait(5)


def test_without_a_handler_nothing_is_hooked(monkeypatch):
    from webview.event import Event

    window = types.SimpleNamespace()
    window.events = types.SimpleNamespace(minimized=Event(window))
    stand_in = types.SimpleNamespace(settings={}, create_window=lambda *a, **k: window, start=lambda **options: None)
    monkeypatch.setitem(sys.modules, "webview", stand_in)
    monkeypatch.setattr(engine.shell, "icon_path", lambda: None)
    engine.shell.open_window("http://127.0.0.1:1/?token=t")
    assert len(window.events.minimized) == 0


def test_the_pinned_pywebview_has_the_minimised_event():
    import webview.platforms.winforms as winforms
    import webview.window

    assert "self.events.minimized = Event(self)" in inspect.getsource(webview.window.Window.__init__)
    assert "events.minimized.set()" in inspect.getsource(winforms)


def test_run_gives_the_window_the_engines_handler(monkeypatch):
    seen = {}

    def stand_in_window(url, debug_port, on_minimised=None, on_window=None):
        seen["handler"] = on_minimised

    monkeypatch.setattr(engine.shell, "open_window", stand_in_window)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    assert run.main() == 0
    handler = seen["handler"]
    assert handler.__name__ == "window_minimised" and type(handler.__self__).__name__ == "Engine"
    # Called by pywebview with no arguments.
    assert len(inspect.signature(handler).parameters) == 0


async def test_the_page_is_told_when_the_window_is_minimised(start):
    client = await start()
    ws = await open_ws(client)
    await next_message(ws, "status")
    # From another thread, as pywebview calls it.
    caller = threading.Thread(target=client.engine.window_minimised)
    caller.start()
    caller.join(5)
    assert await next_message(ws, "window") == {"t": "window", "state": "minimised"}
    # Nothing at all is said when the window comes back.
    await ws.close()


async def test_minimised_before_or_after_the_engine_serves_is_harmless(start):
    from engine.app import Engine

    alone = Engine(token="t", source="none")
    alone.window_minimised()                      # not serving yet: nothing to tell, nothing breaks
    client = await start()
    loop = client.engine._loop
    assert loop is asyncio.get_running_loop()
    await client.close()
    assert client.engine._loop is None
    client.engine.window_minimised()              # stopped: nothing breaks
