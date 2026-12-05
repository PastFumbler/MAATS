"""The swap of the one-button update and of a reinstall (engine/updater.py),
for real, in pytest's scratch folder: never the real Programs folder, data
folder or entry in Settings > Apps (a throwaway registry key the test deletes).

The "app" is a stand-in: each program folder's app\\run.py is a tiny script,
started by this PC's own Python, that writes down how it was started and, as
the new version, writes the ok-file, never does, or ends at once."""

import json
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
    (folder / "runtime" / "Planitir-MAATS.exe").write_bytes(b"stand-in")
    (folder / "app").mkdir()
    (folder / "app" / "run.py").write_text(STAND_IN.replace("MODE", repr(mode)), encoding="utf-8")
    (folder / "release.json").write_text(json.dumps({"version": version}), encoding="utf-8")
    return folder


class Scene:
    """A program folder with 0.2.0, the new 0.2.1 beside it, and a data folder elsewhere."""

    def __init__(self, tmp_path: Path, mode: str = "good"):
        self.root = tmp_path / "Programs"
        self.program = make_program(self.root / "Planitir-MAATS", "0.2.0")
        self.new = make_program(self.root / "Planitir-MAATS.new", "0.2.1", mode)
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
    elsewhere = make_program(tmp_path / "Elsewhere" / "Planitir-MAATS.new", "0.2.1")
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

def test_a_good_update_swaps_starts_the_new_version_and_keeps_the_old_until_the_next_start(scene, tmp_path):
    (scene.program / "app" / "left-over.txt").write_text("from 0.2.0", encoding="utf-8")
    swap = scene.swap(restart=True)
    assert swap.run() == updater.OK
    assert version_in(scene.program) == "0.2.1" and not (scene.program / "app" / "left-over.txt").exists()
    assert version_in(updater.aside(scene.program, ".old")) == "0.2.0"      # kept until the new one started once
    assert not scene.new.exists()
    runs = scene.runs()
    assert [(run["version"], run["args"]) for run in runs] == [
        ("0.2.1", ["--after-update", str(updater.update_folder(scene.program) / "ok")])]
    result = result_of(scene.program)
    assert result["result"] == "ok" and result["version"] == "0.2.1"
    assert scene.data_untouched()
    log = (scene.data / "logs" / "update.log").read_text(encoding="utf-8")
    assert "update to 0.2.1" in log and "result: ok" in log
    # The next start of the new version tidies up: the old version and the download go.
    gone = updatejob.tidy(scene.program, seconds=2)
    assert set(gone) == {"Planitir-MAATS.old", "Planitir-MAATS.update"}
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
        assert scene.runs()[1]["args"] == ["--update-failed", "0.2.1"]
        assert result_of(scene.program)["result"] == "not-started"
        assert scene.data_untouched()
        # The old version, started again, tidies up what the update left.
        assert "Planitir-MAATS.failed" in updatejob.tidy(scene.program, seconds=2)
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
        assert "could not rename Planitir-MAATS to Planitir-MAATS.old" in (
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
        assert "could not rename Planitir-MAATS.new to Planitir-MAATS.ready" in (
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
        self.key = rf"{self.parent}\Planitir-MAATS"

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
        entry.write(DisplayName="Planitir - MAATS", DisplayVersion="0.2.0", InstallLocation=str(scene.program))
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


# ---------------------------------------------------------------- install (from the extracted zip)

def test_install_copies_swaps_and_clears_left_overs(tmp_path, scratch_temp):
    source = make_program(tmp_path / "zip" / "Planitir-MAATS", "0.2.1")
    target = make_program(tmp_path / "Programs" / "Planitir-MAATS", "0.2.0")
    (target / "app" / "old-only.txt").write_text("old", encoding="utf-8")
    # An interrupted update: its folders, and the copy of the updater its result.json names.
    for suffix in (".old", ".ready", ".failed", ".new"):
        make_program(tmp_path / "Programs" / f"Planitir-MAATS{suffix}", "0.1.0")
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
    fresh = tmp_path / "Fresh" / "Planitir-MAATS"
    updater.install(source, fresh, data)
    assert version_in(fresh) == "0.2.1"


def test_install_refuses_an_overlap_and_a_partial_folder(tmp_path):
    source = make_program(tmp_path / "zip" / "Planitir-MAATS", "0.2.1")
    with pytest.raises(updater.Refused, match="overlaps the data folder"):
        updater.install(source, tmp_path / "data" / "Planitir-MAATS", tmp_path / "data")
    with pytest.raises(updater.Refused, match="overlaps the data folder"):
        updater.install(source, source / "inside", tmp_path / "data")
    lone = tmp_path / "lone"
    lone.mkdir()
    with pytest.raises(updater.Refused, match="not a whole copy of the zip"):
        updater.install(lone, tmp_path / "Programs" / "Planitir-MAATS", tmp_path / "data")
    assert not (tmp_path / "Programs").exists()


def test_the_command_line_install_says_a_refusal_in_one_sentence(tmp_path):
    source = make_program(tmp_path / "zip" / "Planitir-MAATS", "0.2.1")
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
