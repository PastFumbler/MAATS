"""installer/install.ps1 and uninstall.ps1, run for real by Windows PowerShell,
with every place they touch pointed at pytest's scratch folder and a
throwaway registry key that the test deletes (never the real Programs
folder, Start menu, desktop, data folder or Settings > Apps)."""

import json
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
POWERSHELL = shutil.which("powershell.exe")
# The stand-in zip has no Python of its own: install.ps1 runs the updater with this PC's
# base Python instead (not the virtual environment's launcher; the updater needs only the
# standard library).
PYTHON = Path(getattr(sys, "_base_executable", sys.executable))

pytestmark = pytest.mark.skipif(sys.platform != "win32" or POWERSHELL is None,
                                reason="the installer is for Windows PowerShell")


def _extracted(folder: Path, version: str) -> Path:
    """A stand-in for the folder extracted from the release zip."""
    top = folder / "Planeteer-MAATS"
    (top / "runtime").mkdir(parents=True)
    (top / "runtime" / "Planeteer-MAATS.exe").write_bytes(b"stand-in program")
    (top / "app" / "engine").mkdir(parents=True)
    (top / "app" / "run.py").write_text("# stand-in\n", encoding="utf-8")
    (top / "app" / "planeteer.ico").write_bytes(b"\0\0\1\0")
    shutil.copyfile(REPO / "engine" / "updater.py", top / "app" / "engine" / "updater.py")
    for name in ("Install.cmd", "install.ps1", "uninstall.ps1", "README-FIRST.txt"):
        shutil.copyfile(REPO / "installer" / name, top / name)
    (top / "release.json").write_text(json.dumps({"version": version, "commit": "test", "python": "3.14.10"}),
                                      encoding="utf-8")
    return top


class Places:
    """Where a test install goes: all inside tmp_path, and one throwaway registry key."""

    def __init__(self, tmp_path: Path):
        self.root = tmp_path
        self.target = tmp_path / "Programs" / "Planeteer-MAATS"
        self.start_menu = tmp_path / "StartMenu"
        self.desktop = tmp_path / "Desktop"
        self.data = tmp_path / "data" / "MAATS"
        self.test_key = rf"Software\MAATS-tests\{uuid.uuid4().hex}"
        self.key = rf"{self.test_key}\Planeteer-MAATS"
        self.temp = tmp_path / "temp"
        self.temp.mkdir()

    def common(self) -> list[str]:
        return ["-Target", str(self.target), "-StartMenu", str(self.start_menu), "-Desktop", str(self.desktop),
                "-RegistryKey", rf"HKCU:\{self.key}", "-DataFolder", str(self.data), "-Quiet"]

    def run_install(self, script: Path, *extra: str) -> subprocess.CompletedProcess:
        return self.run(script, "-Python", str(PYTHON), *extra)

    def run(self, script: Path, *extra: str, cwd: Path | None = None) -> subprocess.CompletedProcess:
        environment = {**os.environ, "TEMP": str(self.temp), "TMP": str(self.temp)}
        environment.pop("MAATS_HOME", None)
        return subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                               "-File", str(script), *self.common(), *extra],
                              capture_output=True, text=True, timeout=120, env=environment, cwd=cwd or self.root)

    def make_shortcut(self, path: Path, target: Path) -> None:
        """A shortcut set up by hand, as the owner's own one to a developer copy."""
        path.parent.mkdir(parents=True, exist_ok=True)
        quoted = "'" + str(path).replace("'", "''") + "'"
        aim = "'" + str(target).replace("'", "''") + "'"
        script = (f"$l = (New-Object -ComObject WScript.Shell).CreateShortcut({quoted}); "
                  f"$l.TargetPath = {aim}; $l.Save()")
        subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", script],
                       capture_output=True, text=True, timeout=60, check=True)

    def entry(self) -> dict | None:
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.key) as key:
                values, index = {}, 0
                while True:
                    try:
                        name, value, _ = winreg.EnumValue(key, index)
                    except OSError:
                        return values
                    values[name] = value
                    index += 1
        except OSError:
            return None

    def shortcut(self, path: Path) -> dict:
        quoted = "'" + str(path).replace("'", "''") + "'"
        script = (f"$l = (New-Object -ComObject WScript.Shell).CreateShortcut({quoted}); "
                  "@{target=$l.TargetPath; arguments=$l.Arguments; folder=$l.WorkingDirectory; icon=$l.IconLocation}"
                  " | ConvertTo-Json")
        done = subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", script],
                              capture_output=True, text=True, timeout=60, check=True)
        return json.loads(done.stdout)

    def remove_key(self) -> None:
        import winreg

        def remove(path: str) -> None:
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path) as key:
                    children = []
                    while True:
                        try:
                            children.append(winreg.EnumKey(key, len(children)))
                        except OSError:
                            break
            except OSError:
                return
            for child in children:
                remove(rf"{path}\{child}")
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, path)

        remove(self.test_key)
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, r"Software\MAATS-tests")     # only if now empty
        except OSError:
            pass


@pytest.fixture
def places(tmp_path):
    made = Places(tmp_path)
    made.data.mkdir(parents=True)
    (made.data / "settings.json").write_text("{}", encoding="utf-8")
    (made.data / "packs").mkdir()
    (made.data / "packs" / "world.pmtiles").write_bytes(b"a map")
    yield made
    made.remove_key()


def test_install_reinstall_and_uninstall(places, tmp_path):
    first = _extracted(tmp_path / "zip-0.2.0", "0.2.0")
    done = places.run_install(first / "install.ps1", "-DesktopAnswer", "Y", "-StartAnswer", "N")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "Planeteer - MAATS 0.2.0: installing for you (no administrator needed)." in done.stdout
    assert "Checking Microsoft WebView2 ... found (version" in done.stdout
    assert f"Your maps, settings and keys are in {places.data} (not touched)." in done.stdout
    target = places.target
    assert (target / "runtime" / "Planeteer-MAATS.exe").read_bytes() == b"stand-in program"
    assert (target / "uninstall.ps1").is_file() and (target / "release.json").is_file()
    for link in (places.start_menu / "Planeteer - MAATS.lnk", places.desktop / "Planeteer - MAATS.lnk"):
        shortcut = places.shortcut(link)
        assert Path(shortcut["target"]) == target / "runtime" / "Planeteer-MAATS.exe"
        assert shortcut["arguments"] == f'"{target / "app" / "run.py"}"'
        assert Path(shortcut["folder"]) == target
        assert shortcut["icon"] == f"{target / 'app' / 'planeteer.ico'},0"
    entry = places.entry()
    assert entry["DisplayName"] == "Planeteer - MAATS" and entry["DisplayVersion"] == "0.2.0"
    assert entry["Publisher"] == "PastFumbler" and entry["InstallLocation"] == str(target)
    assert entry["NoModify"] == 1 and entry["NoRepair"] == 1 and entry["EstimatedSize"] >= 1
    assert entry["URLInfoAbout"] == "https://github.com/PastFumbler/MAATS"
    assert entry["UninstallString"] == f'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{target / "uninstall.ps1"}"'

    # A newer zip installs over it; an older one asks first.
    (target / "app" / "left-over.txt").write_text("from 0.2.0", encoding="utf-8")
    newer = _extracted(tmp_path / "zip-0.2.1", "0.2.1")
    done = places.run_install(newer / "install.ps1", "-DesktopAnswer", "N", "-StartAnswer", "N")
    assert done.returncode == 0 and "Replaced version 0.2.0 with 0.2.1." in done.stdout, done.stdout + done.stderr
    assert json.loads((target / "release.json").read_text(encoding="utf-8"))["version"] == "0.2.1"
    assert not (target / "app" / "left-over.txt").exists()            # the whole folder is replaced
    assert not Path(f"{target}.old").exists() and not Path(f"{target}.new").exists()
    assert places.entry()["DisplayVersion"] == "0.2.1"
    done = places.run_install(first / "install.ps1", "-OlderAnswer", "N", "-StartAnswer", "N")
    assert done.returncode == 0 and "This zip is older (0.2.0) than the installed version (0.2.1)" in done.stdout
    assert "Nothing was changed." in done.stdout
    assert json.loads((target / "release.json").read_text(encoding="utf-8"))["version"] == "0.2.1"

    # Uninstall: only an exact YES deletes the maps, settings and keys.
    done = places.run(target / "uninstall.ps1", "-DataAnswer", "yes")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "Removing Planeteer - MAATS 0.2.1 (program, Start menu entry, desktop shortcut)." in done.stdout
    assert "Your maps, settings and keys are kept." in done.stdout
    assert not target.exists() and places.entry() is None
    assert not (places.start_menu / "Planeteer - MAATS.lnk").exists() and not (places.desktop / "Planeteer - MAATS.lnk").exists()
    assert (places.data / "packs" / "world.pmtiles").read_bytes() == b"a map"
    assert list(places.temp.iterdir()) == []                          # the copy it ran from is gone

    places.run_install(newer / "install.ps1", "-StartAnswer", "N")
    done = places.run(target / "uninstall.ps1", "-DataAnswer", "")
    assert done.returncode == 0 and "kept" in done.stdout and places.data.is_dir()
    places.run_install(newer / "install.ps1", "-StartAnswer", "N")
    done = places.run(target / "uninstall.ps1", "-DataAnswer", "YES")
    assert done.returncode == 0 and "Your maps, settings and keys are deleted." in done.stdout
    assert not places.data.exists() and not target.exists()


LEFTOVERS = (".old", ".failed", ".new", ".ready", ".update")


def _leave_update_leftovers(places: Places) -> Path:
    """What updates leave beside the program folder: an old copy, one that did not
    start, a download, ...; and the updater's copy in %TEMP% that result.json names."""
    for leftover in LEFTOVERS:
        folder = Path(f"{places.target}{leftover}") / "app"
        folder.mkdir(parents=True)
        (folder / "run.py").write_text("# left over\n", encoding="utf-8")
    helper = places.temp / "maats-updater-abc123"
    (helper / "runtime").mkdir(parents=True)
    (helper / "updater.py").write_text("# a copy\n", encoding="utf-8")
    work = Path(f"{places.target}.update")
    (work / "MAATS-windows-x64.zip").write_bytes(b"a download")
    (work / "result.json").write_text(json.dumps({"result": "ok", "version": "0.2.1", "helper": str(helper)}),
                                      encoding="utf-8")
    return helper


def test_uninstall_removes_what_an_update_left_and_only_that(places, tmp_path):
    first = _extracted(tmp_path / "zip-0.2.0", "0.2.0")
    assert places.run_install(first / "install.ps1", "-StartAnswer", "N").returncode == 0
    helper = _leave_update_leftovers(places)
    # A folder of the same kind of name outside the temporary folder is not the update's: left alone.
    stranger = tmp_path / "maats-updater-elsewhere"
    stranger.mkdir()
    work = Path(f"{places.target}.update")
    (work / "result.json").write_text(json.dumps({"result": "ok", "version": "0.2.1", "helper": str(helper)}),
                                      encoding="utf-8")
    done = places.run(places.target / "uninstall.ps1", "-DataAnswer", "")
    assert done.returncode == 0 and "The program is removed." in done.stdout, done.stdout + done.stderr
    assert not places.target.exists() and places.entry() is None
    for leftover in LEFTOVERS:
        assert not Path(f"{places.target}{leftover}").exists(), leftover
    assert not helper.exists() and stranger.is_dir()
    assert list(places.target.parent.iterdir()) == []
    assert (places.data / "packs" / "world.pmtiles").read_bytes() == b"a map"
    # A result.json naming a folder outside the temporary folder: that folder is never removed.
    places.run_install(first / "install.ps1", "-StartAnswer", "N")
    work.mkdir()
    (work / "result.json").write_text(json.dumps({"result": "ok", "version": "0.2.1", "helper": str(stranger)}),
                                      encoding="utf-8")
    done = places.run(places.target / "uninstall.ps1", "-DataAnswer", "")
    assert done.returncode == 0 and not work.exists() and stranger.is_dir(), done.stdout + done.stderr


def test_a_reinstall_goes_through_the_swap_code_and_clears_what_an_update_left(places, tmp_path):
    first = _extracted(tmp_path / "zip-0.2.0", "0.2.0")
    assert places.run_install(first / "install.ps1", "-StartAnswer", "N").returncode == 0
    # An update that was cut off (the PC switched off mid-swap) left its folders beside the program,
    # and the copy of the updater it ran from in the temporary folder.
    helper = _leave_update_leftovers(places)
    newer = _extracted(tmp_path / "zip-0.2.1", "0.2.1")
    done = places.run_install(newer / "install.ps1", "-StartAnswer", "N")
    assert done.returncode == 0 and "Replaced version 0.2.0 with 0.2.1." in done.stdout, done.stdout + done.stderr
    assert json.loads((places.target / "release.json").read_text(encoding="utf-8"))["version"] == "0.2.1"
    assert (places.target / "app" / "engine" / "updater.py").is_file()
    for leftover in LEFTOVERS:
        assert not Path(f"{places.target}{leftover}").exists(), leftover
    assert not helper.exists()
    # The data folder: only the swap's log line was added.
    assert (places.data / "settings.json").read_text(encoding="utf-8") == "{}"
    assert (places.data / "packs" / "world.pmtiles").read_bytes() == b"a map"
    assert "installed 0.2.1 into Planeteer-MAATS" in (places.data / "logs" / "update.log").read_text(encoding="utf-8")


def test_the_app_is_told_the_version_it_replaced_only_over_an_older_one(places, tmp_path):
    """--updated-from on the start line ("What's new"): only when a newer version goes over an older one."""
    def start_line(zip_folder: Path, *extra: str) -> str:
        done = places.run_install(zip_folder / "install.ps1", "-StartAnswer", "Y", "-ShowStart", *extra)
        assert done.returncode == 0, done.stdout + done.stderr
        [line] = [line for line in done.stdout.splitlines() if line.startswith("Start: ")]
        return line

    run_py = f'"{places.target / "app" / "run.py"}"'
    older = _extracted(tmp_path / "zip-0.3.9", "0.3.9")
    assert start_line(older) == f"Start: {run_py}"                                     # the first install
    newer = _extracted(tmp_path / "zip-0.3.24", "0.3.24")
    assert start_line(newer) == f"Start: {run_py} --updated-from 0.3.9"                # numbers, not text
    assert start_line(newer) == f"Start: {run_py}"                                     # the same again
    assert start_line(older, "-OlderAnswer", "Y") == f"Start: {run_py}"                # an older one over it


def test_a_folder_without_the_swap_code_asks_to_extract_again(places, tmp_path):
    source = _extracted(tmp_path / "zip", "0.2.0")
    (source / "app" / "engine" / "updater.py").unlink()
    done = places.run_install(source / "install.ps1", "-StartAnswer", "N")
    assert done.returncode == 1
    assert "This folder is not a whole copy of the zip. Extract the zip again, then run Install again." in done.stdout
    assert not places.target.exists() and places.entry() is None


def test_install_from_inside_the_zip_view_asks_to_extract_first(places, tmp_path):
    lone = tmp_path / "zip-view"
    lone.mkdir()
    shutil.copyfile(REPO / "installer" / "install.ps1", lone / "install.ps1")       # Windows unpacks only this one
    done = places.run_install(lone / "install.ps1", "-StartAnswer", "N")
    assert done.returncode == 1 and "Please extract the zip first: right-click it, Extract All." in done.stdout
    assert not places.target.exists() and places.entry() is None


def test_install_without_webview2_names_it_and_changes_nothing(places, tmp_path):
    source = _extracted(tmp_path / "zip", "0.2.0")
    done = places.run_install(source / "install.ps1", "-StartAnswer", "N",
                      "-WebView2Keys", r"HKCU:\Software\MAATS-tests\no-such-key")
    assert done.returncode == 2
    assert "needs Microsoft's WebView2, a free part of Windows that shows web pages inside apps" in done.stdout
    assert not places.target.exists() and places.entry() is None


def test_install_refuses_a_target_that_overlaps_the_data_folder(places, tmp_path):
    source = _extracted(tmp_path / "zip", "0.2.0")
    places.target = places.data / "Planeteer-MAATS"
    done = places.run_install(source / "install.ps1", "-StartAnswer", "N")
    assert done.returncode == 1 and "overlaps the data folder" in done.stdout
    assert not places.target.exists() and places.entry() is None


def test_uninstall_never_removes_a_folder_that_is_not_the_program(places, tmp_path):
    somebody = tmp_path / "Documents"
    somebody.mkdir()
    (somebody / "letter.txt").write_text("keep me", encoding="utf-8")
    places.target = somebody
    done = places.run(REPO / "installer" / "uninstall.ps1", "-DataAnswer", "YES")
    assert done.returncode == 1 and "does not hold Planeteer - MAATS. Nothing was removed." in done.stdout
    assert (somebody / "letter.txt").read_text(encoding="utf-8") == "keep me" and places.data.is_dir()


def _hold(folder: Path) -> subprocess.Popen:
    """Something that keeps a folder in use, as a console window opened in it
    does: a Python sitting there as its current folder. (The base Python, not
    the virtual environment's launcher, so that killing it frees the folder.)"""
    python = Path(getattr(sys, "_base_executable", sys.executable))
    return subprocess.Popen([str(python), "-I", "-c", "import time; time.sleep(300)"], cwd=folder,
                            creationflags=subprocess.CREATE_NO_WINDOW)


def test_a_folder_in_use_stops_install_and_uninstall_in_plain_words_and_changes_nothing(places, tmp_path):
    first = _extracted(tmp_path / "zip-0.2.0", "0.2.0")
    assert places.run_install(first / "install.ps1", "-DesktopAnswer", "Y", "-StartAnswer", "N").returncode == 0
    target = places.target
    holder = _hold(target / "app")
    try:
        # Install over it: a plain sentence, not a PowerShell error, and the old copy as it was.
        newer = _extracted(tmp_path / "zip-0.2.1", "0.2.1")
        done = places.run_install(newer / "install.ps1", "-StartAnswer", "N")
        assert done.returncode == 1, done.stdout + done.stderr
        assert f"Something is still using {target} (a window open in it?)" in done.stdout
        assert "Nothing was changed." in done.stdout and "Press Enter to close this window" in done.stdout
        assert done.stderr == ""
        assert json.loads((target / "release.json").read_text(encoding="utf-8"))["version"] == "0.2.0"
        assert not Path(f"{target}.new").exists() and not Path(f"{target}.old").exists()

        # Uninstall: refused before anything is removed, so uninstalling again still works.
        done = places.run(target / "uninstall.ps1", "-DataAnswer", "")
        assert done.returncode == 1, done.stdout + done.stderr
        assert f"Something is still using {target}" in done.stdout and "Nothing was removed." in done.stdout
        assert (target / "release.json").is_file() and (target / "uninstall.ps1").is_file()
        assert places.entry()["DisplayVersion"] == "0.2.0"
        assert (places.start_menu / "Planeteer - MAATS.lnk").exists() and (places.desktop / "Planeteer - MAATS.lnk").exists()
    finally:
        holder.kill()
        holder.wait()
    done = places.run(target / "uninstall.ps1", "-DataAnswer", "")
    assert done.returncode == 0 and "The program is removed." in done.stdout, done.stdout + done.stderr
    assert not target.exists() and not Path(f"{target}.removing").exists() and places.entry() is None
    assert not (places.start_menu / "Planeteer - MAATS.lnk").exists() and not (places.desktop / "Planeteer - MAATS.lnk").exists()


def test_an_empty_folder_left_where_the_program_goes_does_not_block_install(places, tmp_path):
    (places.target / "app").mkdir(parents=True)                    # folders only, no files
    source = _extracted(tmp_path / "zip", "0.2.0")
    done = places.run_install(source / "install.ps1", "-StartAnswer", "N")
    assert done.returncode == 0, done.stdout + done.stderr
    assert (places.target / "release.json").is_file()
    # A folder with something in it is still refused, with what to do.
    shutil.rmtree(places.target)
    places.target.mkdir()
    (places.target / "notes.txt").write_text("mine", encoding="utf-8")
    places.remove_key()
    done = places.run_install(source / "install.ps1", "-StartAnswer", "N")
    assert done.returncode == 1 and "Move or delete that folder if you do not need it" in done.stdout
    assert (places.target / "notes.txt").read_text(encoding="utf-8") == "mine"


def test_uninstall_works_when_started_from_inside_the_program_folder(places, tmp_path):
    source = _extracted(tmp_path / "zip", "0.2.0")
    assert places.run_install(source / "install.ps1", "-StartAnswer", "N").returncode == 0
    done = places.run(places.target / "uninstall.ps1", "-DataAnswer", "", cwd=places.target)
    assert done.returncode == 0 and "The program is removed." in done.stdout, done.stdout + done.stderr
    assert not places.target.exists() and places.entry() is None


def test_a_shortcut_of_the_same_name_that_opens_something_else_is_left_alone(places, tmp_path):
    own = tmp_path / "Desktop-copy" / "run.py"                    # the owner's own copy, set up by hand
    own.parent.mkdir()
    own.write_text("# stand-in\n", encoding="utf-8")
    desk, menu = places.desktop / "Planeteer - MAATS.lnk", places.start_menu / "Planeteer - MAATS.lnk"
    places.make_shortcut(desk, own)
    places.make_shortcut(menu, own)
    source = _extracted(tmp_path / "zip", "0.2.0")
    done = places.run_install(source / "install.ps1", "-DesktopAnswer", "Y", "-StartAnswer", "N")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "left alone: a Start menu entry named 'Planeteer - MAATS' already opens something else." in done.stdout
    assert "The desktop already has a shortcut named 'Planeteer - MAATS' that opens something else." in done.stdout
    for link in (desk, menu):
        assert Path(places.shortcut(link)["target"]) == own
    done = places.run(places.target / "uninstall.ps1", "-DataAnswer", "")
    assert done.returncode == 0, done.stdout + done.stderr
    assert f"Left {desk} as it is: it opens something else." in done.stdout
    for link in (desk, menu):
        assert Path(places.shortcut(link)["target"]) == own
    assert not places.target.exists() and places.entry() is None


# ---------------------------------------------------------------- the rename (0.3.0): a copy from before it

RELEASED_0_2_3 = "2c8dcba"          # the commit of v0.2.3, the last release named "Planitir - MAATS"


def _released(path: str) -> bytes:
    try:
        return subprocess.run(["git", "-C", str(REPO), "show", f"{RELEASED_0_2_3}:{path}"], capture_output=True,
                              check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        pytest.skip(f"the code of {RELEASED_0_2_3} is not in this clone")


def _extracted_0_2_3(folder: Path) -> Path:
    """A stand-in for the folder extracted from the 0.2.3 zip, with 0.2.3's own installer and updater."""
    top = folder / "Planitir-MAATS"
    (top / "runtime").mkdir(parents=True)
    (top / "runtime" / "Planitir-MAATS.exe").write_bytes(b"stand-in program 0.2.3")
    (top / "app" / "engine").mkdir(parents=True)
    (top / "app" / "run.py").write_text("# stand-in\n", encoding="utf-8")
    (top / "app" / "planitir.ico").write_bytes(b"\0\0\1\0")
    (top / "app" / "engine" / "updater.py").write_bytes(_released("engine/updater.py"))
    for name in ("Install.cmd", "install.ps1", "uninstall.ps1", "README-FIRST.txt"):
        (top / name).write_bytes(_released(f"installer/{name}"))
    (top / "release.json").write_text(json.dumps({"version": "0.2.3", "commit": "test", "python": "3.14.10"}),
                                      encoding="utf-8")
    return top


class Before:
    """Where 0.2.3's installer put the copy: Programs\\Planitir-MAATS, and its entry under the
    former name, beside the new one (the same throwaway parent key)."""

    def __init__(self, places: Places):
        self.places = places
        self.program = places.target.with_name("Planitir-MAATS")
        self.key = rf"{places.test_key}\Planitir-MAATS"

    def args(self) -> list[str]:
        places = self.places
        return ["-Target", str(self.program), "-StartMenu", str(places.start_menu), "-Desktop", str(places.desktop),
                "-RegistryKey", rf"HKCU:\{self.key}", "-DataFolder", str(places.data), "-Quiet"]

    def install(self, tmp_path: Path) -> None:
        old = _extracted_0_2_3(tmp_path / "zip-0.2.3")
        environment = {**os.environ, "TEMP": str(self.places.temp), "TMP": str(self.places.temp)}
        environment.pop("MAATS_HOME", None)
        done = subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
                               str(old / "install.ps1"), *self.args(), "-Python", str(PYTHON),
                               "-DesktopAnswer", "Y", "-StartAnswer", "N"],
                              capture_output=True, text=True, timeout=120, env=environment, cwd=self.places.root)
        assert done.returncode == 0, done.stdout + done.stderr
        assert (self.program / "runtime" / "Planitir-MAATS.exe").is_file()
        for link in self.links():
            assert Path(self.places.shortcut(link)["target"]) == self.program / "runtime" / "Planitir-MAATS.exe"
        assert self.entry()["InstallLocation"] == str(self.program)

    def links(self) -> list[Path]:
        return [self.places.start_menu / "Planitir - MAATS.lnk", self.places.desktop / "Planitir - MAATS.lnk"]

    def entry(self) -> dict | None:
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.key) as key:
                return {winreg.EnumValue(key, i)[0]: winreg.EnumValue(key, i)[1]
                        for i in range(winreg.QueryInfoKey(key)[1])}
        except OSError:
            return None


def test_install_over_a_copy_from_before_the_rename_replaces_it_and_says_so(places, tmp_path):
    before = Before(places)
    before.install(tmp_path)
    download = Path(f"{before.program}.update")                         # what its updates left beside it
    download.mkdir()
    (download / "MAATS-windows-x64.zip").write_bytes(b"a download")
    new = _extracted(tmp_path / "zip-0.3.0", "0.3.0")
    done = places.run_install(new / "install.ps1", "-DesktopAnswer", "Y", "-StartAnswer", "N")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "Replaced version 0.2.3 with 0.3.0." in done.stdout
    assert f"The copy from before the rename (Planitir - MAATS, {before.program}) was replaced by this one." in done.stdout
    assert "Settings > Apps: the old entry 'Planitir - MAATS' is replaced by 'Planeteer - MAATS'." in done.stdout
    # The new copy, its shortcuts and its entry; nothing of the old one is left.
    assert json.loads((places.target / "release.json").read_text(encoding="utf-8"))["version"] == "0.3.0"
    assert sorted(path.name for path in places.target.parent.iterdir()) == ["Planeteer-MAATS"]
    for link in before.links():
        assert not link.exists()
    for link in (places.start_menu / "Planeteer - MAATS.lnk", places.desktop / "Planeteer - MAATS.lnk"):
        assert Path(places.shortcut(link)["target"]) == places.target / "runtime" / "Planeteer-MAATS.exe"
    assert before.entry() is None
    assert places.entry()["InstallLocation"] == str(places.target)
    assert places.entry()["DisplayName"] == "Planeteer - MAATS"
    assert (places.data / "packs" / "world.pmtiles").read_bytes() == b"a map"
    assert (places.data / "settings.json").read_text(encoding="utf-8") == "{}"


def test_install_leaves_a_shortcut_or_entry_of_the_old_name_that_names_something_else(places, tmp_path):
    places.make_shortcut(places.desktop / "Planitir - MAATS.lnk", tmp_path / "MyCopy" / "run.exe")
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"{places.test_key}\Planitir-MAATS") as key:
        winreg.SetValueEx(key, "InstallLocation", 0, winreg.REG_SZ, str(tmp_path / "MyCopy"))
    source = _extracted(tmp_path / "zip", "0.3.0")
    done = places.run_install(source / "install.ps1", "-DesktopAnswer", "Y", "-StartAnswer", "N")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "before the rename" not in done.stdout
    assert Path(places.shortcut(places.desktop / "Planitir - MAATS.lnk")["target"]) == tmp_path / "MyCopy" / "run.exe"
    assert Before(places).entry() == {"InstallLocation": str(tmp_path / "MyCopy")}


def test_uninstall_removes_a_copy_that_kept_the_old_name(places, tmp_path):
    """A copy updated to 0.3.0 in place (its folder, shortcuts and entry kept the old
    name): Settings > Apps runs 0.3.0's uninstall.ps1 with its own key, the new name's."""
    before = Before(places)
    before.install(tmp_path)
    shutil.copyfile(REPO / "installer" / "uninstall.ps1", before.program / "uninstall.ps1")
    done = subprocess.run(
        [POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
         str(before.program / "uninstall.ps1"), "-Target", str(before.program), "-StartMenu",
         str(places.start_menu), "-Desktop", str(places.desktop), "-RegistryKey", rf"HKCU:\{places.key}",
         "-DataFolder", str(places.data), "-Quiet", "-DataAnswer", ""],
        capture_output=True, text=True, timeout=120, cwd=places.root,
        env={**os.environ, "TEMP": str(places.temp), "TMP": str(places.temp)})
    assert done.returncode == 0 and "The program is removed." in done.stdout, done.stdout + done.stderr
    assert not before.program.exists() and before.entry() is None and places.entry() is None
    for link in before.links():
        assert not link.exists()
    assert (places.data / "packs" / "world.pmtiles").read_bytes() == b"a map"


def test_uninstall_of_a_moved_copy_removes_what_its_update_left_by_the_old_folder(places, tmp_path):
    source = _extracted(tmp_path / "zip", "0.3.0")
    assert places.run_install(source / "install.ps1", "-StartAnswer", "N").returncode == 0
    download = places.target.with_name("Planitir-MAATS.update")
    download.mkdir()
    (download / "MAATS-windows-x64.zip").write_bytes(b"a download")
    done = places.run(places.target / "uninstall.ps1", "-DataAnswer", "")
    assert done.returncode == 0 and "The program is removed." in done.stdout, done.stdout + done.stderr
    assert list(places.target.parent.iterdir()) == []
