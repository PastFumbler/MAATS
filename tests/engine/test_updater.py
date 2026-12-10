"""The swap of the one-button update and of a reinstall (engine/updater.py),
for real, in pytest's scratch folder: never the real Programs folder, data
folder or entry in Settings > Apps (a throwaway registry key the test deletes).

The "app" is a stand-in: each program folder's app\\run.py is a tiny script,
started by this PC's own Python, that writes down how it was started and, as
the new version, writes the ok-file, never does, or ends at once."""

import json
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

import pytest

from engine import updatejob, updater

PYTHON = Path(getattr(sys, "_base_executable", sys.executable))

STAND_IN = r'''
import json, sys, time, pathlib
here = pathlib.Path(__file__).resolve().parent.parent
with open(pathlib.Path(sys.argv[1]), "a", encoding="utf-8") as record:
    record.write(json.dumps({"version": json.loads((here / "release.json").read_text())["version"],
                             "args": sys.argv[2:]}) + "\n")
mode = MODE
args = sys.argv[2:]
if "--after-update" in args:
    ok = pathlib.Path(args[args.index("--after-update") + 1])
    if mode == "good":
        ok.write_text("ok")
        time.sleep(1)
    elif mode == "exit":
        sys.exit(3)
    else:
        time.sleep(120)
'''


def make_program(folder: Path, version: str, mode: str = "good") -> Path:
    """A stand-in program folder: release.json, runtime\\, app\\run.py (the stand-in app)."""
    (folder / "runtime").mkdir(parents=True)
    (folder / "runtime" / "Planeteer-MAATS.exe").write_bytes(b"stand-in")
    (folder / "app").mkdir()
    (folder / "app" / "run.py").write_text(STAND_IN.replace("MODE", repr(mode)), encoding="utf-8")
    (folder / "release.json").write_text(json.dumps({"version": version}), encoding="utf-8")
    return folder


class Scene:
    """A program folder with 0.2.0, the new 0.2.1 beside it, and a data folder elsewhere."""

    def __init__(self, tmp_path: Path, mode: str = "good", name: str = "Planeteer-MAATS"):
        self.root = tmp_path / "Programs"
        self.program = make_program(self.root / name, "0.2.0")
        self.new = make_program(self.root / f"{name}.new", "0.2.1", mode)
        self.data = tmp_path / "data" / "MAATS"
        (self.data / "packs").mkdir(parents=True)
        (self.data / "settings.json").write_text('{"mine": true}', encoding="utf-8")
        (self.data / "packs" / "world.pmtiles").write_bytes(b"a map")
        self.record = tmp_path / "started.jsonl"
        self.started: list[subprocess.Popen] = []

    def data_untouched(self) -> bool:
        return ((self.data / "settings.json").read_text(encoding="utf-8") == '{"mine": true}'
                and (self.data / "packs" / "world.pmtiles").read_bytes() == b"a map")

    def swap(self, **options) -> updater.Swap:
        swap = updater.Swap(self.program, self.new, self.data, "0.2.1", from_version="0.2.0", **options)
        swap.command = lambda program, *extra: [str(PYTHON), "-I", str(program / "app" / "run.py"),
                                                str(self.record), *extra]

        def launch(command, folder):
            process = subprocess.Popen(command, cwd=str(folder), creationflags=subprocess.CREATE_NO_WINDOW)
            self.started.append(process)
            return process

        swap.launch = launch
        swap.health_seconds = 8
        swap.busy_seconds = 1
        swap.wait_exit_seconds = 5
        return swap

    def runs(self) -> list[dict]:
        """How each stand-in app was started, once each has had time to write it down."""
        for process in self.started:
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                pass
        if not self.record.exists():
            return []
        return [json.loads(line) for line in self.record.read_text(encoding="utf-8").splitlines()]

    def close(self) -> None:
        for process in self.started:
            if process.poll() is None:
                process.kill()
                process.wait()


@pytest.fixture
def scene(tmp_path):
    made = Scene(tmp_path)
    yield made
    made.close()


@pytest.fixture(autouse=True)
def scratch_temp(tmp_path, monkeypatch):
    """%TEMP% as Install and the tidy-up see it: a scratch folder (never this PC's own)."""
    temp = tmp_path / "system-temp"
    temp.mkdir()
    monkeypatch.setattr(updatejob.tempfile, "gettempdir", lambda: str(temp))
    return temp


class Watch:
    """Looks at the program folder every few milliseconds during a swap: the longest
    time it was missing."""

    def __init__(self, program: Path):
        self.program, self.longest, self._gone_at = program, 0.0, None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self._stop.is_set():
            now = time.monotonic()
            if self.program.exists():
                self._gone_at = None
            elif self._gone_at is None:
                self._gone_at = now
            else:
                self.longest = max(self.longest, now - self._gone_at)
            time.sleep(0.005)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join()


def version_in(folder: Path) -> str | None:
    return updater.read_version(folder)


def result_of(program: Path) -> dict:
    return json.loads((updater.update_folder(program) / updater.RESULT_FILE).read_text(encoding="utf-8"))


# ---------------------------------------------------------------- refusals

def test_the_data_folder_inside_equal_or_above_is_refused_before_anything_is_touched(scene, tmp_path):
    for data in (scene.program / "data", scene.program, scene.root, scene.new / "x", scene.root.parent):
        swap = updater.Swap(scene.program, scene.new, data, "0.2.1", log=lambda text: None)
        assert swap.refusal() == "the data folder overlaps the program folder", data
        assert swap.run() == updater.REFUSED
        assert version_in(scene.program) == "0.2.0" and version_in(scene.new) == "0.2.1"
    assert scene.data_untouched()


def test_other_refusals_change_nothing(scene, tmp_path):
    elsewhere = make_program(tmp_path / "Elsewhere" / "Planeteer-MAATS.new", "0.2.1")
    assert updater.Swap(scene.program, elsewhere, scene.data, "0.2.1").refusal() == \
        "the new folder is not beside the program folder"
    assert updater.Swap(scene.program, scene.new, scene.data, "0.2.2").refusal() == \
        "the new folder does not hold the version named"
    assert updater.Swap(scene.program, scene.new, scene.data, "latest").refusal() == \
        "the version is not of the form X.Y.Z"
    (scene.program / ".git").mkdir()                        # a developer copy never updates itself
    assert updater.Swap(scene.program, scene.new, scene.data, "0.2.1").refusal() == \
        "the program folder is not an installed copy"


def test_a_refused_swap_with_restart_starts_the_old_version_again(scene):
    (scene.new / "release.json").write_text(json.dumps({"version": "0.2.9"}), encoding="utf-8")
    swap = scene.swap(restart=True)
    assert swap.run() == updater.REFUSED
    assert [(run["version"], run["args"]) for run in scene.runs()] == [("0.2.0", ["--update-failed", "0.2.1"])]
    assert result_of(scene.program)["result"] == "refused"


# ---------------------------------------------------------------- the swap

def test_the_new_version_is_told_the_version_it_replaced_only_when_that_is_a_version(scene, tmp_path):
    """--updated-from goes only to the new version's start, and only with a --from-version of the form X.Y.Z."""
    started = []
    for given in (None, "", "0.2", "v0.2.0", "0.2.0; del"):
        swap = scene.swap(restart=True)
        swap.from_version = given
        swap.launch = lambda command, folder: started.append(command) or subprocess.Popen(
            [str(PYTHON), "-c", "pass"], creationflags=subprocess.CREATE_NO_WINDOW)
        swap.health_seconds = 0.5
        assert not swap._started()
        assert "--updated-from" not in started[-1] and "--after-update" in started[-1], given
    swap = scene.swap(restart=True)
    swap.launch = lambda command, folder: started.append(command) or subprocess.Popen(
        [str(PYTHON), "-c", "pass"], creationflags=subprocess.CREATE_NO_WINDOW)
    swap.health_seconds = 0.5
    swap._started()
    assert started[-1][-4:] == ["--after-update", str(swap.ok_file), "--updated-from", "0.2.0"]


def test_a_good_update_swaps_starts_the_new_version_and_keeps_the_old_until_the_next_start(scene, tmp_path):
    (scene.program / "app" / "left-over.txt").write_text("from 0.2.0", encoding="utf-8")
    swap = scene.swap(restart=True)
    assert swap.run() == updater.OK
    assert version_in(scene.program) == "0.2.1" and not (scene.program / "app" / "left-over.txt").exists()
    assert version_in(updater.aside(scene.program, ".old")) == "0.2.0"      # kept until the new one started once
    assert not scene.new.exists()
    runs = scene.runs()
    # Started with the version it replaced, for its What's new ("What's new").
    assert [(run["version"], run["args"]) for run in runs] == [
        ("0.2.1", ["--after-update", str(updater.update_folder(scene.program) / "ok"), "--updated-from", "0.2.0"])]
    result = result_of(scene.program)
    assert result["result"] == "ok" and result["version"] == "0.2.1"
    assert scene.data_untouched()
    log = (scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    assert "update to 0.2.1" in log and "result: ok" in log
    # The next start of the new version tidies up: the old version and the download go.
    gone = updatejob.tidy(scene.program, seconds=2)
    assert set(gone) == {"Planeteer-MAATS.old", "Planeteer-MAATS.update"}
    assert version_in(scene.program) == "0.2.1" and scene.data_untouched()


@pytest.mark.parametrize("mode", ["never", "exit"])
def test_a_new_version_that_does_not_start_is_rolled_back_and_the_old_one_started(tmp_path, mode):
    scene = Scene(tmp_path, mode)
    try:
        swap = scene.swap(restart=True)
        swap.health_seconds = 4
        began = time.monotonic()
        assert swap.run() == updater.NOT_STARTED
        if mode == "exit":
            assert time.monotonic() - began < 4               # an app that ended is not waited for
        assert version_in(scene.program) == "0.2.0"
        assert version_in(updater.aside(scene.program, ".failed")) == "0.2.1"
        assert not updater.aside(scene.program, ".old").exists()
        runs = [(run["version"], run["args"][0]) for run in scene.runs()]
        assert runs == [("0.2.1", "--after-update"), ("0.2.0", "--update-failed")]
        # The old version is started with --update-failed alone: never --updated-from, which its run.py does not know.
        assert scene.runs()[1]["args"] == ["--update-failed", "0.2.1"]
        assert result_of(scene.program)["result"] == "not-started"
        assert scene.data_untouched()
        # The old version, started again, tidies up what the update left.
        assert "Planeteer-MAATS.failed" in updatejob.tidy(scene.program, seconds=2)
        assert not updater.update_folder(scene.program).exists()
    finally:
        scene.close()


def _hold(folder: Path) -> subprocess.Popen:
    """Something that keeps a folder in use, as an Explorer or console window opened in it does."""
    return subprocess.Popen([str(PYTHON), "-I", "-c", "import time; time.sleep(300)"], cwd=folder,
                            creationflags=subprocess.CREATE_NO_WINDOW)


def test_a_file_in_use_is_tried_again_and_then_nothing_is_changed(scene):
    holder = _hold(scene.program / "app")
    try:
        swap = scene.swap(restart=True)
        assert swap.run() == updater.BUSY
        assert version_in(scene.program) == "0.2.0" and version_in(scene.new) == "0.2.1"
        assert not updater.aside(scene.program, ".old").exists()
        assert [(run["version"], run["args"]) for run in scene.runs()] == [("0.2.0", ["--update-failed", "0.2.1"])]
        assert result_of(scene.program)["result"] == "busy"
        assert "could not rename Planeteer-MAATS to Planeteer-MAATS.old" in (
            scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    finally:
        holder.kill()
        holder.wait()
    assert scene.data_untouched()


def test_a_folder_freed_while_it_is_tried_again_is_swapped(scene):
    holder = _hold(scene.program / "app")
    threading.Timer(1.5, holder.kill).start()
    try:
        swap = scene.swap()
        swap.busy_seconds = 15
        assert swap.run() == updater.OK
        assert version_in(scene.program) == "0.2.1"
    finally:
        holder.kill()
        holder.wait()


def test_a_file_held_in_the_new_copy_is_waited_for_while_the_program_stays_in_place(scene):
    """A virus scan of the freshly unpacked program (here: a process sitting in it) holds
    the new copy: the program folder must not be missing meanwhile."""
    holder = _hold(scene.new / "app")
    try:
        swap = scene.swap(restart=True)
        swap.busy_seconds = 2
        with Watch(scene.program) as watch:
            assert swap.run() == updater.BUSY
        assert watch.longest == 0.0, f"the program folder was missing for {watch.longest:.2f} s"
        assert version_in(scene.program) == "0.2.0" and version_in(scene.new) == "0.2.1"
        assert not updater.aside(scene.program, ".ready").exists() and not updater.aside(scene.program, ".old").exists()
        assert [(run["version"], run["args"]) for run in scene.runs()] == [("0.2.0", ["--update-failed", "0.2.1"])]
        assert "could not rename Planeteer-MAATS.new to Planeteer-MAATS.ready" in (
            scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    finally:
        holder.kill()
        holder.wait()
    # Freed while it is tried again: swapped, with the program folder missing for a moment only.
    holder = _hold(scene.new / "app")
    threading.Timer(1.5, holder.kill).start()
    try:
        swap = scene.swap()
        swap.busy_seconds = 15
        with Watch(scene.program) as watch:
            assert swap.run() == updater.OK
        assert version_in(scene.program) == "0.2.1" and watch.longest < 0.5
    finally:
        holder.kill()
        holder.wait()


def test_a_new_copy_taken_hold_of_between_the_two_renames_puts_the_old_back_at_once(scene, monkeypatch):
    real, tries = updater.rename, []

    def rename(source, target, seconds, log=None):
        if source.name.endswith(".ready") and target == scene.program and not tries:
            tries.append(seconds)
            return False                                           # something grabbed it in that moment
        return real(source, target, seconds, log)

    monkeypatch.setattr(updater, "rename", rename)
    swap = scene.swap()
    swap.busy_seconds = 10
    began = time.monotonic()
    assert swap.run() == updater.OK
    assert tries == [updater.GAP_SECONDS]                            # the gap is short, then the old goes back
    assert version_in(scene.program) == "0.2.1" and version_in(updater.aside(scene.program, ".old")) == "0.2.0"
    assert time.monotonic() - began < 5


def test_a_new_copy_never_free_between_the_renames_leaves_the_old_in_place(tmp_path, monkeypatch):
    scene = Scene(tmp_path)
    real = updater.rename

    def rename(source, target, seconds, log=None):
        if source.name.endswith(".ready") and target == scene.program:
            return False
        return real(source, target, seconds, log)

    monkeypatch.setattr(updater, "rename", rename)
    try:
        swap = scene.swap(restart=True)
        swap.busy_seconds = 1.5
        assert swap.run() == updater.BUSY
        assert version_in(scene.program) == "0.2.0" and version_in(scene.new) == "0.2.1"
        assert not updater.aside(scene.program, ".ready").exists() and not updater.aside(scene.program, ".old").exists()
        assert [run["version"] for run in scene.runs()] == ["0.2.0"]
    finally:
        scene.close()


def test_an_app_that_does_not_end_leaves_everything_as_it_was(scene):
    app = subprocess.Popen([str(PYTHON), "-I", "-c", "import time; time.sleep(60)"],
                           creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        swap = scene.swap(restart=True, wait_pid=app.pid)
        swap.wait_exit_seconds = 1
        assert swap.run() == updater.NOT_CLOSED
        assert version_in(scene.program) == "0.2.0" and version_in(scene.new) == "0.2.1"
        assert scene.runs() == []                                     # nothing started: the old app still runs
        assert result_of(scene.program)["result"] == "not-closed"
    finally:
        app.kill()
        app.wait()


def test_the_swap_waits_for_the_app_to_end(scene):
    app = subprocess.Popen([str(PYTHON), "-I", "-c", "import time; time.sleep(1.5)"],
                           creationflags=subprocess.CREATE_NO_WINDOW)
    swap = scene.swap(wait_pid=app.pid)
    began = time.monotonic()
    assert swap.run() == updater.OK
    assert time.monotonic() - began >= 1.0 and app.poll() is not None
    assert version_in(scene.program) == "0.2.1"


# ---------------------------------------------------------------- the entry in Settings > Apps

class ThrowawayKey:
    def __init__(self):
        self.parent = rf"Software\MAATS-tests\{uuid.uuid4().hex}"
        self.key = rf"{self.parent}\Planeteer-MAATS"

    def write(self, **values) -> None:
        import winreg
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, self.key) as handle:
            for name, value in values.items():
                winreg.SetValueEx(handle, name, 0, winreg.REG_SZ, value)

    def read(self, name: str):
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.key) as handle:
            return winreg.QueryValueEx(handle, name)[0]

    def remove(self) -> None:
        import winreg
        for path in (self.key, self.parent):
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, path)
            except OSError:
                pass
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, r"Software\MAATS-tests")     # only if now empty
        except OSError:
            pass


@pytest.fixture
def entry():
    key = ThrowawayKey()
    yield key
    key.remove()


@pytest.mark.skipif(sys.platform != "win32", reason="the registry is Windows'")
def test_the_entry_in_settings_apps_names_the_new_version_and_the_old_again_after_a_roll_back(tmp_path, entry):
    scene = Scene(tmp_path)
    try:
        entry.write(DisplayName="Planeteer - MAATS", DisplayVersion="0.2.0", InstallLocation=str(scene.program))
        assert scene.swap(registry_key=entry.key).run() == updater.OK
        assert entry.read("DisplayVersion") == "0.2.1"
    finally:
        scene.close()
    failing = Scene(tmp_path / "second", "exit")
    try:
        entry.write(DisplayVersion="0.2.0", InstallLocation=str(failing.program))
        swap = failing.swap(restart=True, registry_key=entry.key)
        assert swap.run() == updater.NOT_STARTED
        assert entry.read("DisplayVersion") == "0.2.0"
    finally:
        failing.close()


@pytest.mark.skipif(sys.platform != "win32", reason="the registry is Windows'")
def test_an_entry_of_another_folder_is_never_changed(scene, entry):
    entry.write(DisplayVersion="0.1.0", InstallLocation=r"C:\Somewhere\Else")
    assert not updater.set_display_version(entry.key, scene.program, "0.2.1")
    assert scene.swap(registry_key=entry.key).run() == updater.OK
    assert entry.read("DisplayVersion") == "0.1.0"


# ---------------------------------------------------------------- the move to the new names (the rename, 0.3.0)

POWERSHELL = shutil.which("powershell.exe")
needs_windows = pytest.mark.skipif(sys.platform != "win32" or POWERSHELL is None,
                                   reason="shortcuts and the registry are Windows'")


def _quoted(text) -> str:
    return "'" + str(text).replace("'", "''") + "'"


def make_link(path: Path, target: Path) -> bytes:
    """A shortcut as 0.2.x's install.ps1 made it (or one set up by hand); answers its bytes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    script = (f"$l = (New-Object -ComObject WScript.Shell).CreateShortcut({_quoted(path)}); "
              f"$l.TargetPath = {_quoted(target)}; $l.Save()")
    subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", script], capture_output=True,
                   timeout=60, check=True)
    return path.read_bytes()


def link_of(path: Path) -> dict:
    script = (f"$l = (New-Object -ComObject WScript.Shell).CreateShortcut({_quoted(path)}); "
              "@{target=$l.TargetPath; arguments=$l.Arguments; folder=$l.WorkingDirectory; icon=$l.IconLocation}"
              " | ConvertTo-Json")
    done = subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", script], capture_output=True,
                          text=True, timeout=60, check=True)
    return json.loads(done.stdout)


class Before:
    """A copy installed by 0.2.x: Programs\\Planitir-MAATS with 0.2.0, the new version beside
    it, its Start menu entry and desktop shortcut "Planitir - MAATS" (scratch folders), its
    entry in Settings > Apps under the former name (a throwaway key), and its download
    beside it in Planitir-MAATS.update."""

    def __init__(self, tmp_path: Path, mode: str = "good", start: bool = True, desktop: bool = True):
        self.scene = Scene(tmp_path, mode, name="Planitir-MAATS")
        self.program, self.target = self.scene.program, self.scene.root / "Planeteer-MAATS"
        exe = self.program / "runtime" / "Planitir-MAATS.exe"
        exe.write_bytes(b"stand-in")
        (self.program / "runtime" / "Planeteer-MAATS.exe").unlink()      # 0.2.x had only the former name's
        download = updater.update_folder(self.program)
        download.mkdir()
        (download / "MAATS-windows-x64.zip").write_bytes(b"the download")
        (download / "update.lock").write_bytes(b"")
        self.start_menu, self.desktop = tmp_path / "StartMenu", tmp_path / "Desktop"
        self.start_menu.mkdir()
        self.desktop.mkdir()
        self.links = {}
        if start:
            self.links[self.start_menu] = make_link(self.start_menu / "Planitir - MAATS.lnk", exe)
        if desktop:
            self.links[self.desktop] = make_link(self.desktop / "Planitir - MAATS.lnk", exe)
        self.parent = rf"Software\MAATS-tests\{uuid.uuid4().hex}"
        self.former_key, self.new_key = rf"{self.parent}\Planitir-MAATS", rf"{self.parent}\Planeteer-MAATS"
        uninstall = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{}"'
        assert updater.write_key(self.former_key, [
            ("DisplayName", "Planitir - MAATS", 1), ("DisplayVersion", "0.2.0", 1), ("Publisher", "PastFumbler", 1),
            ("InstallLocation", str(self.program), 1), ("DisplayIcon", str(self.program / "app" / "planitir.ico"), 1),
            ("URLInfoAbout", "https://github.com/PastFumbler/MAATS", 1),
            ("UninstallString", uninstall.format(self.program / "uninstall.ps1"), 1),
            ("EstimatedSize", 36000, 4), ("NoModify", 1, 4), ("NoRepair", 1, 4)])
        self.entry_before = updater.read_key(self.former_key)
        self.uninstall = uninstall

    def swap(self, **options) -> updater.Swap:
        # The key the 0.2.x engine names: none, so the updater's own (the new name's), here under a throwaway parent.
        options.setdefault("registry_key", self.new_key)
        return self.scene.swap(start_menu=self.start_menu, desktop=self.desktop, **options)

    def entry(self, key: str) -> dict | None:
        values = updater.read_key(key)
        return None if values is None else {name: value for name, value, _kind in values}

    def close(self) -> None:
        self.scene.close()
        import winreg
        for path in (self.new_key, self.former_key, self.parent, r"Software\MAATS-tests"):
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, path)          # the last only if now empty
            except OSError:
                pass


@pytest.fixture
def before(tmp_path):
    made = Before(tmp_path)
    yield made
    made.close()


def test_the_entry_under_either_name_is_found():
    assert updater.key_pair(r"Software\X\Planitir-MAATS") == (r"Software\X\Planeteer-MAATS",
                                                              r"Software\X\Planitir-MAATS")
    assert updater.key_pair(updater.UNINSTALL_KEY) == (
        updater.UNINSTALL_KEY, r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Planitir-MAATS")
    assert updater.key_pair(r"Software\MAATS-tests\abc") == (r"Software\MAATS-tests\abc", None)


@needs_windows
def test_a_copy_installed_before_the_rename_is_moved_to_the_new_names_by_its_update(before):
    swap = before.swap(restart=True)
    assert swap.run() == updater.OK
    program, target = before.program, before.target
    # The new version under the new name, the old one aside until the next start.
    assert not program.exists() and version_in(target) == "0.2.1" and not before.scene.new.exists()
    assert version_in(updater.aside(target, ".old")) == "0.2.0"
    ok = updater.update_folder(target) / "ok"
    assert [(run["version"], run["args"]) for run in before.scene.runs()] == [
        ("0.2.1", ["--after-update", str(ok), "--updated-from", "0.2.0"])]
    assert result_of(target)["result"] == "ok"
    # The shortcuts: the new name, opening the new folder with the new icon.
    for folder in (before.start_menu, before.desktop):
        assert not (folder / "Planitir - MAATS.lnk").exists()
        assert link_of(folder / "Planeteer - MAATS.lnk") == {
            "target": str(target / "runtime" / "Planeteer-MAATS.exe"), "arguments": f'"{target / "app" / "run.py"}"',
            "folder": str(target), "icon": f"{target / 'app' / 'planeteer.ico'},0"}
    # The entry in Settings > Apps: under the new key, naming the new folder, the rest kept.
    assert before.entry(before.former_key) is None
    assert before.entry(before.new_key) == {
        "DisplayName": "Planeteer - MAATS", "DisplayVersion": "0.2.1", "Publisher": "PastFumbler",
        "InstallLocation": str(target), "DisplayIcon": str(target / "app" / "planeteer.ico"),
        "URLInfoAbout": "https://github.com/PastFumbler/MAATS",
        "UninstallString": before.uninstall.format(target / "uninstall.ps1"),
        "EstimatedSize": 36000, "NoModify": 1, "NoRepair": 1}
    assert before.scene.data_untouched()
    log = (before.scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    assert "moving to the new name: Planitir-MAATS -> Planeteer-MAATS" in log and "result: ok" in log
    # The next start of the new version tidies up: the old copy, and the download beside the old folder.
    assert set(updatejob.tidy(target, seconds=2)) == {"Planeteer-MAATS.old", "Planeteer-MAATS.update",
                                                      "Planitir-MAATS.update"}
    assert sorted(path.name for path in before.scene.root.iterdir()) == ["Planeteer-MAATS"]


@needs_windows
@pytest.mark.parametrize("mode", ["exit", "never"])
def test_a_moved_copy_that_does_not_start_goes_back_with_its_shortcuts_and_entry(tmp_path, mode):
    before = Before(tmp_path, mode)
    try:
        swap = before.swap(restart=True)
        swap.health_seconds = 4
        assert swap.run() == updater.NOT_STARTED
        program, target = before.program, before.target
        assert version_in(program) == "0.2.0" and version_in(updater.aside(program, ".failed")) == "0.2.1"
        assert not target.exists() and not updater.aside(target, ".old").exists()
        assert not updater.update_folder(target).exists()
        runs = before.scene.runs()
        assert [(run["version"], run["args"][0]) for run in runs] == [("0.2.1", "--after-update"),
                                                                      ("0.2.0", "--update-failed")]
        assert runs[0]["args"][1] == str(updater.update_folder(target) / "ok")
        # Every shortcut and the entry exactly as they were.
        for folder, data in before.links.items():
            assert (folder / "Planitir - MAATS.lnk").read_bytes() == data
            assert not (folder / "Planeteer - MAATS.lnk").exists()
        assert updater.read_key(before.former_key) == before.entry_before
        assert updater.read_key(before.new_key) is None
        assert result_of(program)["result"] == "not-started"
        assert before.scene.data_untouched()
        assert "Planitir-MAATS.failed" in updatejob.tidy(program, seconds=2)
    finally:
        before.close()


@needs_windows
def test_a_start_menu_entry_is_made_and_a_desktop_shortcut_only_where_there_was_one(tmp_path):
    before = Before(tmp_path, start=False, desktop=False)
    try:
        assert before.swap().run() == updater.OK
        assert link_of(before.start_menu / "Planeteer - MAATS.lnk")["target"] == str(
            before.target / "runtime" / "Planeteer-MAATS.exe")
        assert list(before.desktop.iterdir()) == []
    finally:
        before.close()


@needs_windows
def test_a_shortcut_that_opens_something_else_is_never_touched(tmp_path):
    before = Before(tmp_path, desktop=False)
    try:
        mine = make_link(before.desktop / "Planitir - MAATS.lnk", tmp_path / "Elsewhere" / "run.exe")
        assert before.swap().run() == updater.OK
        assert version_in(before.target) == "0.2.1"
        assert (before.desktop / "Planitir - MAATS.lnk").read_bytes() == mine
        assert not (before.desktop / "Planeteer - MAATS.lnk").exists()
        assert not (before.start_menu / "Planitir - MAATS.lnk").exists()
        assert (before.start_menu / "Planeteer - MAATS.lnk").is_file()
    finally:
        before.close()


def _kept_its_name(before: Before, links_before: dict) -> None:
    """Updated in place, as before the rename: the folder, shortcuts and entry keep their names."""
    assert version_in(before.program) == "0.2.1" and version_in(updater.aside(before.program, ".old")) == "0.2.0"
    for folder, data in links_before.items():
        assert (folder / "Planitir - MAATS.lnk").read_bytes() == data
    entry = before.entry(before.former_key)
    assert entry["DisplayVersion"] == "0.2.1" and entry["InstallLocation"] == str(before.program)
    assert before.entry(before.new_key) is None
    assert result_of(before.program)["result"] == "ok"
    assert before.scene.data_untouched()


@needs_windows
def test_a_new_name_taken_by_someone_elses_shortcut_or_folder_keeps_the_old_name(tmp_path):
    before = Before(tmp_path / "shortcut")
    try:
        theirs = make_link(before.start_menu / "Planeteer - MAATS.lnk", tmp_path / "Elsewhere" / "run.exe")
        assert before.swap().run() == updater.OK
        _kept_its_name(before, before.links)
        assert not before.target.exists()
        assert (before.start_menu / "Planeteer - MAATS.lnk").read_bytes() == theirs
    finally:
        before.close()
    before = Before(tmp_path / "folder")
    try:
        other = before.target / "theirs.txt"
        other.parent.mkdir()
        other.write_text("someone else's", encoding="utf-8")
        assert before.swap().run() == updater.OK
        _kept_its_name(before, before.links)
        assert [path.name for path in before.target.iterdir()] == ["theirs.txt"]
        assert "Planeteer-MAATS exists already" in (before.scene.data / "logs" / "update.log").read_text(
            encoding="utf-8")
    finally:
        before.close()


@needs_windows
@pytest.mark.parametrize("step", ["shortcut", "entry"])
def test_a_step_of_the_move_that_fails_is_undone_and_the_update_goes_on_in_place(tmp_path, monkeypatch, step):
    before = Before(tmp_path)
    try:
        if step == "shortcut":
            made, real = [], updater.make_link

            def half_made(link, program):         # the first shortcut is made, the second fails
                if made:
                    return False
                made.append(link)
                return real(link, program)

            monkeypatch.setattr(updater, "make_link", half_made)
        else:
            monkeypatch.setattr(updater, "write_key", lambda key, values, real=updater.write_key: (
                False if values and key.endswith("Planeteer-MAATS") else real(key, values)))
        assert before.swap(restart=True).run() == updater.OK
        _kept_its_name(before, before.links)
        assert not before.target.exists() and not updater.aside(before.target, ".old").exists()
        for folder in before.links:
            assert not (folder / "Planeteer - MAATS.lnk").exists()
        assert [(run["version"], run["args"]) for run in before.scene.runs()] == [
            ("0.2.1", ["--after-update", str(updater.update_folder(before.program) / "ok"), "--updated-from", "0.2.0"])]
        assert "the move is undone, and the folder keeps its name" in (
            before.scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    finally:
        before.close()


def test_a_copy_installed_before_the_rename_is_started_with_its_own_program_file(tmp_path):
    old = make_program(tmp_path / "Planitir-MAATS", "0.2.0")
    (old / "runtime" / "Planeteer-MAATS.exe").unlink()
    (old / "runtime" / "Planitir-MAATS.exe").write_bytes(b"stand-in")
    assert updater.app_command(old, "--update-failed", "0.3.0") == [
        str(old / "runtime" / "Planitir-MAATS.exe"), str(old / "app" / "run.py"), "--update-failed", "0.3.0"]
    new = make_program(tmp_path / "Planeteer-MAATS", "0.3.0")
    (new / "runtime" / "Planitir-MAATS.exe").write_bytes(b"stand-in")     # 0.3.0 ships both: its own first
    assert updater.app_command(new)[0] == str(new / "runtime" / "Planeteer-MAATS.exe")


@needs_windows
def test_the_old_version_is_started_again_with_a_program_file_it_has(tmp_path):
    """After a failed update from 0.2.x the old copy is started again: the command
    the real updater would use names a file that is there."""
    before = Before(tmp_path, "exit")
    try:
        swap = before.swap(restart=True)
        stand_in, missing = swap.command, []

        def checked(program, *extra):
            if not Path(updater.app_command(program, *extra)[0]).is_file():
                missing.append(program)
            return stand_in(program, *extra)

        swap.command = checked
        assert swap.run() == updater.NOT_STARTED
        assert missing == []
        assert [run["args"][0] for run in before.scene.runs()] == ["--after-update", "--update-failed"]
    finally:
        before.close()


def _second_link_fails_once(monkeypatch) -> None:
    """The second shortcut made fails, once; every other one is made."""
    calls, real = [], updater.make_link

    def flaky(link, program):
        calls.append(link)
        return False if len(calls) == 2 else real(link, program)

    monkeypatch.setattr(updater, "make_link", flaky)


def _rename_held(monkeypatch, source_name: str, target_name: str, times: int | None = None) -> None:
    """A rename of one folder to one name fails (held by something), always or the first `times` times."""
    failed, real = [], updater.rename

    def held(source, target, seconds, log=None):
        if Path(source).name == source_name and Path(target).name == target_name and (
                times is None or len(failed) < times):
            failed.append(source)
            return False
        return real(source, target, seconds, log)

    monkeypatch.setattr(updater, "rename", held)


def _restored(before: Before) -> None:
    """The shortcuts and the entry in Settings > Apps exactly as 0.2.x left them."""
    for folder, data in before.links.items():
        assert (folder / "Planitir - MAATS.lnk").read_bytes() == data
        assert not (folder / "Planeteer - MAATS.lnk").exists()
    assert updater.read_key(before.former_key) == before.entry_before
    assert updater.read_key(before.new_key) is None


@needs_windows
def test_an_old_copy_that_cannot_be_put_back_leaves_the_move_going_on_under_the_new_name(tmp_path, monkeypatch):
    """A shortcut fails, and the old folder is held so it cannot go back: the new
    copy is not moved away too, but the move is finished as well as it can be
    and the new version started from the new folder."""
    before = Before(tmp_path)
    try:
        _second_link_fails_once(monkeypatch)
        _rename_held(monkeypatch, "Planeteer-MAATS.old", "Planitir-MAATS")
        assert before.swap(restart=True).run() == updater.OK
        target = before.target
        assert version_in(target) == "0.2.1" and version_in(updater.aside(target, ".old")) == "0.2.0"
        assert not before.program.exists() and not updater.aside(before.program, ".new").exists()
        assert [(run["version"], run["args"][0]) for run in before.scene.runs()] == [("0.2.1", "--after-update")]
        assert result_of(target)["result"] == "ok"
        for folder in (before.start_menu, before.desktop):
            assert not (folder / "Planitir - MAATS.lnk").exists()
            assert link_of(folder / "Planeteer - MAATS.lnk")["target"] == str(
                target / "runtime" / "Planeteer-MAATS.exe")
        assert before.entry(before.former_key) is None
        assert before.entry(before.new_key)["InstallLocation"] == str(target)
        assert "the move goes on under the new name" in (before.scene.data / "logs" / "update.log").read_text(
            encoding="utf-8")
    finally:
        before.close()


@needs_windows
def test_a_move_gone_on_under_the_new_name_that_does_not_start_still_goes_all_the_way_back(tmp_path, monkeypatch):
    """As above, but the old folder is free again by the time the new version has
    failed to start: everything goes back, and 0.2.x is started with its own program file."""
    before = Before(tmp_path, "exit")
    try:
        _second_link_fails_once(monkeypatch)
        _rename_held(monkeypatch, "Planeteer-MAATS.old", "Planitir-MAATS", times=1)
        swap = before.swap(restart=True)
        stand_in, missing = swap.command, []

        def checked(program, *extra):
            if not Path(updater.app_command(program, *extra)[0]).is_file():
                missing.append(program)
            return stand_in(program, *extra)

        swap.command = checked
        assert swap.run() == updater.NOT_STARTED
        assert missing == []
        program, target = before.program, before.target
        assert version_in(program) == "0.2.0" and version_in(updater.aside(program, ".failed")) == "0.2.1"
        assert not target.exists() and not updater.aside(target, ".old").exists()
        _restored(before)
        assert [(run["version"], run["args"][0]) for run in before.scene.runs()] == [
            ("0.2.1", "--after-update"), ("0.2.0", "--update-failed")]
        assert result_of(program)["result"] == "not-started"
    finally:
        before.close()


@needs_windows
def test_a_new_copy_that_cannot_be_moved_back_is_removed_and_the_old_version_started_again(tmp_path, monkeypatch):
    before = Before(tmp_path)
    try:
        _second_link_fails_once(monkeypatch)
        _rename_held(monkeypatch, "Planeteer-MAATS", "Planitir-MAATS.new")
        assert before.swap(restart=True).run() == updater.BUSY
        assert version_in(before.program) == "0.2.0" and not before.target.exists()
        _restored(before)
        assert result_of(before.program)["result"] == "busy"
        assert [(run["version"], run["args"][0]) for run in before.scene.runs()] == [("0.2.0", "--update-failed")]
        assert "so it was removed" in (before.scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    finally:
        before.close()


@needs_windows
def test_an_old_folder_that_cannot_be_moved_aside_is_updated_in_place(tmp_path, monkeypatch):
    before = Before(tmp_path)
    try:
        _rename_held(monkeypatch, "Planitir-MAATS", "Planeteer-MAATS.old")
        assert before.swap(restart=True).run() == updater.OK
        _kept_its_name(before, before.links)
        assert not before.target.exists()
        assert "the program folder could not be moved aside: the move is undone" in (
            before.scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    finally:
        before.close()


@needs_windows
def test_a_shortcut_that_cannot_be_put_back_still_leaves_the_update_in_place(tmp_path, monkeypatch):
    """The folders went back but a shortcut did not: the update goes on in place,
    and its result is written where the old engine looks."""
    before = Before(tmp_path)
    try:
        monkeypatch.setattr(updater, "make_link", lambda link, program: False)
        monkeypatch.setattr(updater, "put_bytes", lambda path, data: False)
        assert before.swap(restart=True).run() == updater.OK
        assert version_in(before.program) == "0.2.1" and not before.target.exists()
        assert result_of(before.program)["result"] == "ok"
        assert not updater.update_folder(before.target).exists()
        log = (before.scene.data / "logs" / "update.log").read_text(encoding="utf-8")
        assert "could not be put back" in log and "the move is undone" in log
    finally:
        before.close()


@needs_windows
def test_the_command_line_names_the_places_of_the_shortcuts(before):
    code = updater.main(["swap", "--program", str(before.program), "--new", str(before.scene.new),
                         "--data", str(before.scene.data), "--version", "0.2.1", "--from-version", "0.2.0",
                         "--registry-key", before.new_key, "--start-menu", str(before.start_menu),
                         "--desktop", str(before.desktop)])
    assert code == 0 and version_in(before.target) == "0.2.1" and not before.program.exists()
    assert (before.desktop / "Planeteer - MAATS.lnk").is_file()
    assert (before.start_menu / "Planeteer - MAATS.lnk").is_file()
    assert before.entry(before.new_key)["InstallLocation"] == str(before.target)


def test_a_copy_of_another_name_is_never_moved(scene):
    """Only a folder named Planitir-MAATS moves; one named otherwise (a test, a copy put
    elsewhere by hand) is updated in place, as always."""
    assert scene.program.name == "Planeteer-MAATS"
    assert scene.swap().run() == updater.OK
    assert version_in(scene.program) == "0.2.1"
    assert sorted(path.name for path in scene.root.iterdir()) == [
        "Planeteer-MAATS", "Planeteer-MAATS.old", "Planeteer-MAATS.update"]


# ---------------------------------------------------------------- install (from the extracted zip)

def test_install_copies_swaps_and_clears_left_overs(tmp_path, scratch_temp):
    source = make_program(tmp_path / "zip" / "Planeteer-MAATS", "0.2.1")
    target = make_program(tmp_path / "Programs" / "Planeteer-MAATS", "0.2.0")
    (target / "app" / "old-only.txt").write_text("old", encoding="utf-8")
    # An interrupted update: its folders, and the copy of the updater its result.json names.
    for suffix in (".old", ".ready", ".failed", ".new"):
        make_program(tmp_path / "Programs" / f"Planeteer-MAATS{suffix}", "0.1.0")
    helper = scratch_temp / "maats-updater-left"
    helper.mkdir()
    updater.write_result(target, result="ok", version="0.2.0", helper=str(helper))
    data = tmp_path / "data"
    data.mkdir()
    (data / "keys.json").write_text("{}", encoding="utf-8")
    updater.install(source, target, data)
    assert version_in(target) == "0.2.1" and not (target / "app" / "old-only.txt").exists()
    for suffix in updater.LEFTOVER_SUFFIXES:
        assert not updater.aside(target, suffix).exists(), suffix
    assert not helper.exists()
    assert version_in(source) == "0.2.1"                                      # the extracted folder stays
    assert (data / "keys.json").read_text(encoding="utf-8") == "{}"
    # A first install: nothing to swap out.
    fresh = tmp_path / "Fresh" / "Planeteer-MAATS"
    updater.install(source, fresh, data)
    assert version_in(fresh) == "0.2.1"


def test_install_refuses_an_overlap_and_a_partial_folder(tmp_path):
    source = make_program(tmp_path / "zip" / "Planeteer-MAATS", "0.2.1")
    with pytest.raises(updater.Refused, match="overlaps the data folder"):
        updater.install(source, tmp_path / "data" / "Planeteer-MAATS", tmp_path / "data")
    with pytest.raises(updater.Refused, match="overlaps the data folder"):
        updater.install(source, source / "inside", tmp_path / "data")
    lone = tmp_path / "lone"
    lone.mkdir()
    with pytest.raises(updater.Refused, match="not a whole copy of the zip"):
        updater.install(lone, tmp_path / "Programs" / "Planeteer-MAATS", tmp_path / "data")
    assert not (tmp_path / "Programs").exists()


def test_the_command_line_install_says_a_refusal_in_one_sentence(tmp_path):
    source = make_program(tmp_path / "zip" / "Planeteer-MAATS", "0.2.1")
    done = subprocess.run([str(PYTHON), "-I", str(Path(updater.__file__)), "install", "--from", str(source),
                           "--to", str(tmp_path / "data" / "P"), "--data", str(tmp_path / "data")],
                          capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert done.returncode == 1 and done.stderr == ""
    assert done.stdout.strip() == f"Cannot install into {tmp_path / 'data' / 'P'}: it overlaps the data folder or this folder."


def test_the_updater_needs_only_the_standard_library():
    """It runs from a copy of the small Python without its packages, beside nothing of the engine."""
    text = Path(updater.__file__).read_text(encoding="utf-8")
    imported = {line.split()[1].split(".")[0] for line in text.splitlines()
                if line.startswith(("import ", "from "))}
    assert imported <= set(sys.stdlib_module_names), imported - set(sys.stdlib_module_names)
    assert not any(line.startswith(("from .", "from engine", "import engine")) for line in text.splitlines())
