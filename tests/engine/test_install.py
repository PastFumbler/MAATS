"""The installed copy: the version in one place, where am I (engine.install), the
log file and the message boxes of run.py when there is no console, the icon."""

import importlib.util
import json
import logging
import re
import shutil
import struct
import subprocess
import sys
import threading
import types
import zlib
from pathlib import Path

import pytest

import engine
import engine.install
import engine.shell
import run
from engine.install import release_info, version_tuple, webview2_version
from engine.keys import HIDDEN

FAKE = "FAKEKEY0123456789abcdefFAKEKEY99"      # made up; no real key is ever in the repository


# ---------------------------------------------------------------- the version

def test_the_version_lives_in_one_place_and_names_the_app_to_services():
    assert re.fullmatch(r"\d+\.\d+\.\d+", engine.__version__)
    assert engine.PRODUCT == f"MAATS/{engine.__version__}"
    assert engine.PLAIN_USER_AGENT == f"MAATS/{engine.__version__} (desktop tracker)"
    assert engine.user_agent(with_address=True) == f"MAATS/{engine.__version__} ({engine.PROJECT_URL})"
    # Nothing about the user in it.
    assert "@" not in engine.PLAIN_USER_AGENT


def test_versions_are_read_as_three_numbers():
    assert version_tuple("0.2.0") == (0, 2, 0) and version_tuple("10.0.12") == (10, 0, 12)
    assert version_tuple("0.10.0") > version_tuple("0.9.9")
    for odd in ("v0.2.0", "0.2", "0.2.0-beta", "", None, 2, "0.2.0 "):
        assert version_tuple(odd) is None


# ---------------------------------------------------------------- where am I

def _installed(tmp_path, info=None):
    """A stand-in program folder: release.json beside app\\."""
    program = tmp_path / "Planeteer-MAATS"
    app = program / "app"
    (app / "engine").mkdir(parents=True)
    (program / "release.json").write_text(json.dumps(info or {"version": "0.2.0", "commit": "abc",
                                                               "python": "3.14.10"}), encoding="utf-8")
    return program, app


def test_a_copy_unpacked_from_the_zip_knows_it_is_installed(tmp_path):
    program, app = _installed(tmp_path)
    assert release_info(app)["version"] == "0.2.0"
    assert engine.install.is_installed(app)
    assert engine.install.program_folder(app) == program
    assert engine.install.describe(app) == {"version": engine.__version__, "installed": True,
                                            "folder": str(program), "python": "3.14.10"}


def test_a_developer_copy_is_never_taken_for_an_installed_one(tmp_path):
    # No release.json: a folder set up from the source.
    app = tmp_path / "repo"
    app.mkdir()
    assert release_info(app) is None and not engine.install.is_installed(app)
    assert engine.install.program_folder(app) == app
    # A release.json beside a git checkout does not make it an installed copy either.
    program, app = _installed(tmp_path / "other")
    (app / ".git").write_text("gitdir: elsewhere", encoding="utf-8")
    assert not engine.install.is_installed(app)
    # This very copy is a developer copy (tests run from the source).
    assert engine.install.describe()["installed"] is False


@pytest.mark.parametrize("text", ["", "not json", "[]", '{"version": "0.2"}', '{"version": 2}', '{"commit": "a"}'])
def test_a_damaged_release_file_counts_as_none(tmp_path, text):
    program, app = _installed(tmp_path)
    (program / "release.json").write_text(text, encoding="utf-8")
    assert release_info(app) is None and not engine.install.is_installed(app)


def test_the_icon_is_found_beside_run_py_when_it_is_there(tmp_path):
    assert engine.install.icon_path(tmp_path) is None
    (tmp_path / "planeteer.ico").write_bytes(b"\0\0\1\0")
    assert engine.install.icon_path(tmp_path) == tmp_path / "planeteer.ico"


def test_webview2_is_found_by_the_version_its_installer_wrote():
    keys = {}

    def read(root, key, value):
        assert value == "pv"
        return keys.get((root, key))

    machine = engine.install.WEBVIEW2_KEYS[0]
    user = engine.install.WEBVIEW2_KEYS[2]
    assert webview2_version(read) is None                                 # never installed
    keys[machine] = "0.0.0.0"                                              # uninstalled: Microsoft leaves this
    assert webview2_version(read) is None
    keys[machine] = "not a version"
    assert webview2_version(read) is None
    keys[user] = "158.0.4370.45"                                           # installed for this user only
    assert webview2_version(read) == "158.0.4370.45"
    keys[machine] = " 159.0.1.2 "
    assert webview2_version(read) == "159.0.1.2"
    assert "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" in machine[1] and machine[0] == "HKEY_LOCAL_MACHINE"
    assert user[0] == "HKEY_CURRENT_USER"


def test_webview2_on_this_pc_is_read_without_error():
    found = webview2_version()
    assert found is None or re.fullmatch(r"\d+\.\d+\.\d+\.\d+", found)


# ---------------------------------------------------------------- run.py without a console

@pytest.fixture
def no_console(monkeypatch):
    """run.py as started by the installed Planeteer-MAATS.exe (pythonw): no
    console. The log set-up it does is undone afterwards."""
    root = logging.getLogger()
    handlers, level = list(root.handlers), root.level
    monkeypatch.setattr(sys, "excepthook", sys.excepthook)
    monkeypatch.setattr(threading, "excepthook", threading.excepthook)
    monkeypatch.setattr(run, "has_console", lambda: False)
    boxes = []

    def stand_in_box(text, ask=False):
        boxes.append((text, ask))
        return boxes_answer[0]

    boxes_answer = [False]
    monkeypatch.setattr(engine.shell, "message_box", stand_in_box)
    monkeypatch.setattr(engine.install, "webview2_version", lambda: "158.0.4370.45")
    yield types.SimpleNamespace(boxes=boxes, answer=boxes_answer)
    for handler in root.handlers:
        if handler not in handlers:
            handler.close()
    root.handlers[:] = handlers
    root.setLevel(level)


def test_without_a_console_the_log_goes_to_a_file_with_the_keys_blanked(home, no_console, monkeypatch):
    (home / "keys.json").write_text(json.dumps({"windy_webcams": FAKE}), encoding="utf-8")

    def stand_in_window(url, debug_port, on_minimised=None, on_window=None):
        logging.getLogger("test").warning("a line that should never hold %s, and yet", FAKE)

    monkeypatch.setattr(engine.shell, "open_window", stand_in_window)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    assert run.main() == 0
    for handler in logging.getLogger().handlers:
        handler.flush()
    log = (home / "logs" / "maats.log").read_text(encoding="utf-8")
    assert f"Planeteer - MAATS {engine.__version__} starting (developer copy" in log
    assert "a line that should never hold" in log and FAKE not in log and HIDDEN in log
    assert no_console.boxes == []
    handler = next(h for h in logging.getLogger().handlers if isinstance(h, logging.handlers.RotatingFileHandler))
    assert handler.maxBytes == 1_000_000 and handler.backupCount == 3


def test_an_error_nobody_catches_is_written_down_not_lost(home, no_console):
    path = run.set_up_logging(console=False)
    assert path == home / "logs" / "maats.log"
    try:
        raise RuntimeError("made up for the test")
    except RuntimeError:
        sys.excepthook(*sys.exc_info())
    thread = threading.Thread(target=lambda: 1 / 0, name="worker")
    thread.start()
    thread.join()
    for handler in logging.getLogger().handlers:
        handler.flush()
    log = path.read_text(encoding="utf-8")
    assert "made up for the test" in log and "Error in worker" in log and "ZeroDivisionError" in log


def test_a_window_that_cannot_load_its_parts_says_so_in_a_box(home, no_console, monkeypatch):
    def broken_window(url, debug_port, on_minimised=None, on_window=None):
        raise RuntimeError("Failed to resolve Python.Runtime.Loader.Initialize")   # as pythonnet says it

    monkeypatch.setattr(engine.shell, "open_window", broken_window)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    assert run.main() == 1
    [(text, ask)] = no_console.boxes
    assert "could not open its window" in text and "Smart App Control" in text and not ask
    assert str(home / "logs" / "maats.log") in text                  # where to look
    log = (home / "logs" / "maats.log").read_text(encoding="utf-8")
    assert "Python.Runtime.Loader.Initialize" in log                 # the details are in the log, not the box
    assert "Python.Runtime" not in text


def test_an_engine_that_does_not_start_says_so_in_a_box(home, no_console, monkeypatch):
    class NeverReady(threading.Event):
        def wait(self, timeout=None):
            return False                                    # as after the ten seconds run.py waits

    class Stuck(run.EngineThread):
        def __init__(self, *args):
            super().__init__(*args)
            self.ready = NeverReady()

        def run(self):
            self.sock.close()                               # an engine that never comes up

    monkeypatch.setattr(run, "EngineThread", Stuck)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    assert run.main() == 1
    [(text, ask)] = no_console.boxes
    assert text.startswith("Planeteer - MAATS could not start: the part of it that works in the background")
    assert "maats.log" in text and "engine" not in text.split("\n\n")[0].lower()


def test_an_error_at_start_is_told_in_a_box_too(home, no_console, monkeypatch):
    def broken():
        raise OSError("made up")

    monkeypatch.setattr(run, "main", broken)
    assert run.start() == 1
    [(text, ask)] = no_console.boxes
    assert text.startswith("Planeteer - MAATS stopped because of an error it did not expect.")
    assert "did not start" not in text and "engine" not in text.split("\n\n")[0].lower() and "maats.log" in text


@pytest.mark.parametrize("answer", [True, False])
def test_missing_webview2_is_named_and_its_page_offered(home, no_console, monkeypatch, answer):
    opened, windows = [], []
    monkeypatch.setattr(engine.install, "webview2_version", lambda: None)
    monkeypatch.setattr(run.webbrowser, "open", opened.append)
    monkeypatch.setattr(engine.shell, "open_window", lambda url, port, **_: windows.append(url))
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    no_console.answer[0] = answer
    result = run.main()
    [(text, ask)] = no_console.boxes
    assert "needs Microsoft's WebView2" in text and ask
    if answer:                      # OK: Microsoft's page, and no window
        assert result == 1 and opened == [engine.install.WEBVIEW2_PAGE] and windows == []
    else:                           # Cancel: try anyway
        assert result == 0 and opened == [] and len(windows) == 1


def test_a_window_that_fails_after_try_anyway_names_webview2_not_smart_app_control(home, no_console, monkeypatch):
    def broken_window(url, debug_port, on_minimised=None, on_window=None):
        raise RuntimeError("WebView2 runtime not found")

    monkeypatch.setattr(engine.install, "webview2_version", lambda: None)
    monkeypatch.setattr(engine.shell, "open_window", broken_window)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    no_console.answer[0] = False                        # Cancel: try anyway
    assert run.main() == 1
    [(first, ask), (second, _)] = no_console.boxes
    assert "needs Microsoft's WebView2" in first and ask
    assert "WebView2 seems to be missing" in second and engine.install.WEBVIEW2_PAGE in second
    assert "Smart App Control" not in second and "maats.log" in second


def test_with_a_console_nothing_pops_up(monkeypatch, capsys):
    boxes = []
    monkeypatch.setattr(engine.shell, "message_box", lambda text, ask=False: boxes.append(text))
    assert run.tell("Something to say.", console=True) is False
    assert boxes == [] and "Something to say." in capsys.readouterr().err


# ---------------------------------------------------------------- no black windows from the map tool

def _get_pack():
    spec = importlib.util.spec_from_file_location("get_pack_no_window",
                                                  engine.install.APP_FOLDER / "tools" / "get_pack.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_every_pmtiles_start_asks_for_no_window(monkeypatch, tmp_path):
    get_pack = _get_pack()
    assert get_pack.NO_WINDOW == subprocess.CREATE_NO_WINDOW
    flags = []
    real_popen = subprocess.Popen

    def spy_run(command, **options):
        flags.append(("version", options.get("creationflags")))
        return types.SimpleNamespace(stdout="pmtiles 1.31.2", stderr="")

    def spy_popen(command, **options):
        flags.append((command[-2] if "verify" in command else "extract", options.get("creationflags")))
        return real_popen(command, **options)

    monkeypatch.setattr(get_pack.subprocess, "run", spy_run)
    monkeypatch.setattr(get_pack.subprocess, "Popen", spy_popen)
    tool = tmp_path / "pmtiles.py"                          # a stand-in that ends at once
    tool.write_text("print('ok')\n", encoding="utf-8")
    assert get_pack.tool_version(tmp_path / "pmtiles.exe") == "1.31.2"
    get_pack.extract(tool, "http://127.0.0.1:1/x.pmtiles", tmp_path / "x.part", 2)
    assert get_pack.run_tied([*get_pack.command_of(tool), "verify", "x"])[0] == 0
    assert flags == [("version", subprocess.CREATE_NO_WINDOW), ("extract", subprocess.CREATE_NO_WINDOW),
                     ("verify", subprocess.CREATE_NO_WINDOW)]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_a_console_program_started_by_the_map_tool_in_the_installed_app_shows_no_window(tmp_path):
    """The real chain of the installed copy: the map tool runs under a Python with
    no console (pythonw, as Planeteer-MAATS.exe is) and starts a console program.
    That program must not get a window of its own."""
    base = Path(getattr(sys, "_base_executable", sys.executable))
    python, pythonw = base.with_name("python.exe"), base.with_name("pythonw.exe")
    if not (python.is_file() and pythonw.is_file()):
        pytest.skip("this Python has no pythonw.exe beside python.exe")
    driver = tmp_path / "driver.py"
    driver.write_text(
        "import importlib.util, pathlib, sys\n"
        "spec = importlib.util.spec_from_file_location('gp', sys.argv[1])\n"
        "tool = importlib.util.module_from_spec(spec)\n"
        "spec.loader.exec_module(tool)\n"
        "probe = 'import ctypes; print(\"window\", bool(ctypes.windll.kernel32.GetConsoleWindow()))'\n"
        "code, said = tool.run_tied([sys.argv[2], '-I', '-c', probe])\n"
        "pathlib.Path(sys.argv[3]).write_text(f'{code} {said.strip()}', encoding='utf-8')\n",
        encoding="utf-8")
    answer = tmp_path / "answer.txt"
    subprocess.run([str(pythonw), "-I", str(driver), str(engine.install.APP_FOLDER / "tools" / "get_pack.py"),
                    str(python), str(answer)], timeout=60, check=True)
    # Without the flag Windows opens a console for it (visible in a plain
    # console host; in Windows Terminal a new terminal window): "window True".
    assert answer.read_text(encoding="utf-8") == "0 window False"


# ---------------------------------------------------------------- the window's icon

def test_the_window_is_given_the_apps_icon(monkeypatch, tmp_path):
    started = {}
    stand_in = types.SimpleNamespace(settings={}, create_window=lambda *a, **k: None,
                                     start=lambda **options: started.update(options))
    monkeypatch.setitem(sys.modules, "webview", stand_in)
    icon = tmp_path / "planeteer.ico"
    icon.write_bytes(b"\0\0\1\0")
    monkeypatch.setattr(engine.shell, "icon_path", lambda: icon)
    engine.shell.open_window("http://127.0.0.1:1/?token=t")
    assert started == {"gui": "edgechromium", "private_mode": True, "icon": str(icon)}
    monkeypatch.setattr(engine.shell, "icon_path", lambda: None)
    engine.shell.open_window("http://127.0.0.1:1/?token=t")
    assert started["icon"] is None                      # Python's own icon then


def load_make_icon():
    sys.path.insert(0, str(engine.install.APP_FOLDER / "tools"))
    try:
        import make_icon
    finally:
        sys.path.pop(0)
    return make_icon


def ico_sizes(data: bytes) -> list[int]:
    """The sizes in an .ico of PNGs, checked whole: every directory entry and every PNG chunk."""
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    assert (reserved, kind) == (0, 1)
    sizes = []
    for index in range(count):
        width, height, _, _, planes, bits, length, offset = struct.unpack("<BBBBHHII", data[6 + 16 * index:22 + 16 * index])
        png = data[offset:offset + length]
        assert png.startswith(b"\x89PNG\r\n\x1a\n") and planes == 1 and bits == 32
        side = struct.unpack(">I", png[16:20])[0]
        assert side == (width or 256) == (height or 256)
        at = 8
        while at < len(png):
            size = struct.unpack(">I", png[at:at + 4])[0]
            assert struct.unpack(">I", png[at + 8 + size:at + 12 + size])[0] == zlib.crc32(png[at + 4:at + 8 + size])
            at += 12 + size
        sizes.append(side)
    return sizes


def test_the_icon_packs_every_size_of_the_logo_small_and_whole(tmp_path):
    make_icon = load_make_icon()
    asked = []

    def stand_in(svg, sizes):
        # A plain square of the logo's dark colour at each size (no browser here).
        asked.append((svg, tuple(sizes)))
        return {size: bytes((15, 26, 36, 255)) * size * size for size in sizes}
    data = make_icon.make_icon(draw=stand_in)
    assert ico_sizes(data) == [16, 24, 32, 48, 64, 128, 256]
    assert len(data) < 64 * 1024
    # Drawn from the logo itself.
    logo = engine.install.APP_FOLDER / "docs" / "logo" / "planeteer-maats-logo.svg"
    assert asked[0][0] == logo.read_text(encoding="utf-8")
    assert make_icon.make_icon(draw=stand_in) == data                 # the same pictures give the same bytes
    # A missing size, or a logo that cannot be read, is said plainly.
    with pytest.raises(make_icon.IconError):
        make_icon.make_icon(draw=lambda svg, sizes: {16: bytes(16 * 16 * 4)})
    with pytest.raises(make_icon.IconError):
        make_icon.make_icon(tmp_path / "no-logo.svg", draw=stand_in)


def test_the_icon_is_the_logo_drawn_by_edge(tmp_path):
    """The real drawing, as the release build does it (needs Node, window/node_modules and Edge)."""
    make_icon = load_make_icon()
    if shutil.which("node") is None or not (make_icon.WINDOW / "node_modules" / "playwright").is_dir():
        pytest.skip("Node and window/node_modules are needed to draw the icon")
    try:
        pictures = make_icon.render(make_icon.LOGO.read_text(encoding="utf-8"), (16, 256))
    except make_icon.IconError as error:
        pytest.skip(f"Edge could not draw here: {error}")
    big = pictures[256]

    def pixel(x, y):
        at = (y * 256 + x) * 4
        return tuple(big[at:at + 4])
    assert pixel(0, 0)[3] == 0                                         # the rounded corner is see-through
    assert pixel(20, 128) == (15, 26, 36, 255)                         # the dark tile, #0f1a24
    red, green, blue, alpha = pixel(128, 46)                           # on the amber ring, #ffb84d
    assert alpha == 255 and abs(red - 255) < 8 and abs(green - 184) < 8 and abs(blue - 77) < 8
    assert len(pictures[16]) == 16 * 16 * 4
    out = tmp_path / "planeteer.ico"
    assert make_icon.main(["--out", str(out)]) == 0
    assert ico_sizes(out.read_bytes()) == [16, 24, 32, 48, 64, 128, 256] and out.stat().st_size < 64 * 1024
