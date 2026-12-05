"""The swap of a new program folder into place: the one-button update and a
reinstall from the zip use this one code (docs/ARCHITECTURE.md, "Installing",
"The one-button update").

Standard library only, and it never imports `engine`: it runs from a copy of
the small Python in %TEMP% (the update) or from the folder extracted from the
zip (Install), never from the program folder it swaps (Windows does not
rename a folder while a program runs from it).

    python -I updater.py install --from <extracted folder> --to <program folder> --data <data folder>
    python -I updater.py swap --program <program folder> --new <program folder>.new --data <data folder>
                              --version 0.2.1 [--from-version 0.2.0] [--wait-pid <pid>] [--restart]

install: clears what an earlier update left (`.new`, `.ready`, `.old`,
`.failed`, `.update` and the updater's copy in %TEMP%), copies the extracted
folder beside the program folder (`.new`), swaps it in (the old one renamed
aside as `.old` until the new one is in place) and removes the old one.
install.ps1 does everything else (questions, shortcuts, the entry in
Settings > Apps).

swap (the Update button): waits for the app to end (60 s at most; else
nothing is changed and a note is left), moves `.new` aside as `.ready` (a
file held in the new copy, say by a virus scan, is waited for while the
program folder is still in place), then renames the program folder to `.old`
and `.ready` into its place straight after, so the program folder is missing
for a moment only. A rename that fails because a file is busy is tried again
for 30 s; the second of the pair gets 2 s, and if it fails the first is undone
at once and the pair tried again. Then it writes the
new version into the entry in Settings > Apps, and with --restart starts the
new version with `--after-update <ok-file>`. The new app writes the ok-file
once its page has connected to the engine. No ok-file within 90 s, or the new
app ended: it is stopped, the folders are renamed back, and the old version is
started with `--update-failed <version>`. The new app removes `.old`, the
update folder and this copy of the updater at its next start.

The data folder (maps, settings, keys) is never touched: both commands refuse
to run when it is inside, equal to or above a folder they would rename. What
happened is written to <data folder>\\logs\\update.log (folder names and steps,
nothing else) and to `<program folder>.update\\result.json`, which the app
reads at its next start.
"""

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

RELEASE_FILE = "release.json"
UPDATE_SUFFIX = ".update"             # the download, the ok-file and result.json
NEW_SUFFIX = ".new"
READY_SUFFIX = ".ready"               # the new folder, moved aside just before the swap
OLD_SUFFIX = ".old"
FAILED_SUFFIX = ".failed"             # a new folder that did not start, until the app removes it
OK_FILE = "ok"
RESULT_FILE = "result.json"
LOCK_FILE = "update.lock"             # in <program>.update: one update at a time, whichever window
HELPER_PREFIX = "maats-updater-"      # the copy of the small Python and this file in %TEMP%
# Everything an update may leave beside the program folder (Install and Uninstall remove them all).
LEFTOVER_SUFFIXES = (NEW_SUFFIX, READY_SUFFIX, OLD_SUFFIX, FAILED_SUFFIX, UPDATE_SUFFIX)
APP_EXE = r"runtime\Planitir-MAATS.exe"
APP_SCRIPT = r"app\run.py"
LOG_FILE = "update.log"
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Planitir-MAATS"

WAIT_EXIT_SECONDS = 60.0              # for the app to end after its window closed
BUSY_SECONDS = 30.0                   # a busy file (an Explorer window, an antivirus scan): tried again this long
GAP_SECONDS = 2.0                     # the most the program folder is missing for, per try of the swap
INSTALL_BUSY_SECONDS = 5.0            # Install: a person is waiting, and is told what to close
HEALTH_SECONDS = 90.0                 # for the new version's page to connect
TRY_GAP_SECONDS = 0.5

# result.json's "result", and what the app says about it at its next start.
OK, NOT_STARTED, BUSY, NOT_CLOSED, REFUSED = "ok", "not-started", "busy", "not-closed", "refused"

_VERSION = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}")

# Windows' process flags: the started app belongs to no console and no group of ours.
DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200


class Refused(Exception):
    """Nothing was done; the message says why in plain words."""


# ---------------------------------------------------------------- small parts

def full(path) -> str:
    """A folder as Windows compares it: absolute, no trailing separator, any case."""
    return os.path.normcase(os.path.abspath(str(path))).rstrip("\\/")


def within(inner, outer) -> bool:
    """True when `inner` is `outer` or a folder inside it."""
    inner, outer = full(inner), full(outer)
    return inner == outer or inner.startswith(outer + os.sep)


def overlaps(one, other) -> bool:
    return within(one, other) or within(other, one)


def read_version(folder: Path) -> str | None:
    """The version release.json in this folder names, or None."""
    try:
        info = json.loads((Path(folder) / RELEASE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    version = info.get("version") if isinstance(info, dict) else None
    return version if isinstance(version, str) and _VERSION.fullmatch(version) else None


def is_link(path: Path) -> bool:
    """A symbolic link or a junction: never renamed or removed through."""
    try:
        return path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction())
    except OSError:
        return False


def aside(program: Path, suffix: str) -> Path:
    return program.with_name(program.name + suffix)


def update_folder(program: Path) -> Path:
    return aside(program, UPDATE_SUFFIX)


class Log:
    """update.log in the data folder's logs folder; a line that cannot be written is skipped."""

    def __init__(self, data: Path | None, echo=None):
        self.path = Path(data) / "logs" / LOG_FILE if data else None
        self.echo = echo

    def __call__(self, text: str) -> None:
        if self.echo is not None:
            self.echo(text)
        if self.path is None:
            return
        stamp = datetime.datetime.now().isoformat(timespec="seconds")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.path, "a", encoding="utf-8") as file:
                file.write(f"{stamp} {text}\n")
        except OSError:
            pass


def rename(source: Path, target: Path, seconds: float, log=None) -> bool:
    """One rename, tried again while something holds a file in the folder.
    False when it still fails after `seconds` (or when `target` is in the way)."""
    deadline = time.monotonic() + seconds
    while True:
        try:
            os.rename(source, target)
            return True
        except FileExistsError:
            return False
        except OSError as error:
            if time.monotonic() >= deadline:
                if log:
                    log(f"could not rename {source.name} to {target.name}: {type(error).__name__} "
                        f"{getattr(error, 'winerror', None) or error.errno}")
                return False
            time.sleep(TRY_GAP_SECONDS)


def remove_tree(path: Path, seconds: float = 0.0) -> bool:
    """Removes a folder of ours (read-only files too), never through a link.
    True when it is gone."""
    path = Path(path)
    if is_link(path):
        return False
    if not path.exists():
        return True

    def writable_again(function, name, _error):
        try:
            os.chmod(name, 0o700)
            function(name)
        except OSError:
            pass

    deadline = time.monotonic() + seconds
    while True:
        try:
            if sys.version_info >= (3, 12):
                shutil.rmtree(path, onexc=writable_again)
            else:                                                   # pragma: no cover
                shutil.rmtree(path, onerror=writable_again)
        except OSError:
            pass
        if not path.exists():
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(TRY_GAP_SECONDS)


def wait_for_exit(pid: int, seconds: float) -> bool:
    """True when the process has ended (or never was) within `seconds`."""
    if pid <= 0:
        return True
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
        kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
        synchronize = 0x00100000
        handle = kernel.OpenProcess(synchronize, False, pid)
        if not handle:
            return True                     # gone already (or never ours to wait for)
        try:
            return kernel.WaitForSingleObject(handle, int(seconds * 1000)) == 0
        finally:
            kernel.CloseHandle(handle)
    deadline = time.monotonic() + seconds                              # pragma: no cover
    while time.monotonic() < deadline:                                 # pragma: no cover
        try:
            os.kill(pid, 0)
        except OSError:
            return True
        time.sleep(TRY_GAP_SECONDS)
    return False                                                       # pragma: no cover


def app_command(program: Path, *extra: str) -> list[str]:
    """How the installed app is started (as its Start menu entry does), with extra arguments."""
    return [str(program / APP_EXE), str(program / APP_SCRIPT), *extra]


def launch(command: list[str], folder: Path) -> subprocess.Popen:
    """Starts a program on its own: no console, no group shared with this one."""
    flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP if sys.platform == "win32" else 0
    return subprocess.Popen(command, cwd=str(folder), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, close_fds=True, creationflags=flags)


def end(process: subprocess.Popen) -> None:
    """Stops a started app and whatever it started."""
    if process.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=0x08000000)
    try:
        process.kill()
    except OSError:
        pass
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        pass


def set_display_version(key: str, program: Path, version: str) -> bool:
    """The version in Settings > Apps, written only when that entry is this
    program folder's (so a copy elsewhere never changes another's entry)."""
    try:
        import winreg
    except ImportError:
        return False
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_READ | winreg.KEY_SET_VALUE) as handle:
            location, _kind = winreg.QueryValueEx(handle, "InstallLocation")
            if not isinstance(location, str) or full(location) != full(program):
                return False
            winreg.SetValueEx(handle, "DisplayVersion", 0, winreg.REG_SZ, version)
            return True
    except OSError:
        return False


def write_result(program: Path, **result) -> None:
    """<program>.update\\result.json, read by the app at its next start."""
    folder = update_folder(program)
    try:
        folder.mkdir(exist_ok=True)
        (folder / RESULT_FILE).write_text(json.dumps(result, indent=2), encoding="utf-8")
    except OSError:
        pass


def helper_folder() -> str | None:
    """This copy of the updater's folder in %TEMP% (removed by the app later), or None."""
    here = Path(__file__).resolve().parent
    return str(here) if here.name.startswith(HELPER_PREFIX) else None


def read_result(program: Path) -> dict | None:
    """What the last swap left in <program>.update\\result.json (a dict), or None."""
    try:
        result = json.loads((update_folder(program) / RESULT_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return result if isinstance(result, dict) else None


def helper_named(result: dict | None) -> Path | None:
    """The updater's copy in %TEMP% that result.json names: only a folder
    named maats-updater-* directly inside the temp folder, never a link."""
    import tempfile

    named = result.get("helper") if result else None
    if not isinstance(named, str):
        return None
    path = Path(named)
    if not path.name.startswith(HELPER_PREFIX) or full(path.parent) != full(tempfile.gettempdir()):
        return None
    return None if is_link(path) else path


def stale_helpers(older_than_seconds: float) -> list[Path]:
    """Copies of the updater in %TEMP% older than this (one whose swap was cut off
    leaves no result.json naming it). A running swap's copy is minutes old."""
    import tempfile

    temp = Path(tempfile.gettempdir())
    found = []
    try:
        for path in temp.glob(HELPER_PREFIX + "*"):
            if path.is_dir() and not is_link(path) and time.time() - path.stat().st_mtime > older_than_seconds:
                found.append(path)
    except OSError:
        pass
    return found


# ---------------------------------------------------------------- one update at a time

def take_lock(program: Path, create: bool = True) -> int | None:
    """The lock of <program>.update\\update.lock: an open file handle with its
    first byte locked, held until release_lock or until this process ends
    (Windows lets go of it then, even after a crash). None when another app
    holds it (or, with create=False, when there is no lock file at all: -1)."""
    folder = update_folder(program)
    path = folder / LOCK_FILE
    if not create and not path.exists():
        return -1
    try:
        if is_link(folder):
            return None
        folder.mkdir(exist_ok=True)
        handle = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        return None
    try:
        if sys.platform == "win32":
            import msvcrt
            msvcrt.locking(handle, msvcrt.LK_NBLCK, 1)
        else:                                                          # pragma: no cover
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(handle)
        return None
    return handle


def release_lock(handle: int | None) -> None:
    if handle is None or handle < 0:
        return
    try:
        if sys.platform == "win32":
            import msvcrt
            os.lseek(handle, 0, os.SEEK_SET)
            msvcrt.locking(handle, msvcrt.LK_UNLCK, 1)
    except OSError:
        pass
    try:
        os.close(handle)
    except OSError:
        pass


def lock_is_free(program: Path) -> bool:
    """True when no app is preparing an update of this program folder now."""
    handle = take_lock(program, create=False)
    if handle is None:
        return False
    release_lock(handle)
    return True


# ---------------------------------------------------------------- install (from the extracted zip)

def install(source: Path, target: Path, data: Path, busy_seconds: float = INSTALL_BUSY_SECONDS,
            log=None) -> None:
    """Copies `source` to `<target>.new` and swaps it in. Raises Refused with
    the sentence for install.ps1 (which says "stopped." before it); nothing
    is changed then."""
    log = log or Log(None)
    source, target, data = Path(source), Path(target), Path(data)
    if read_version(source) is None or not (source / "runtime").is_dir():
        raise Refused(f"{source} is not a whole copy of the zip. Extract the zip again, then run Install again.")
    if overlaps(data, target) or overlaps(source, target):
        raise Refused(f"Cannot install into {target}: it overlaps the data folder or this folder.")
    new, old = aside(target, NEW_SUFFIX), aside(target, OLD_SUFFIX)
    # What an update left (a cut-off one too): its folders, and the copy of the updater it ran from.
    helper = helper_named(read_result(target))
    for leftover in (*(aside(target, suffix) for suffix in LEFTOVER_SUFFIXES), aside(target, ".removing")):
        if is_link(leftover) or not remove_tree(leftover, busy_seconds):
            raise Refused(f"Something is still using {leftover} (a window open in it?). Close it, then run "
                          "Install again. Nothing was changed.")
    for left in ([helper] if helper else []) + stale_helpers(3600.0):
        remove_tree(left)
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        shutil.copytree(source, new)
    except (OSError, shutil.Error) as error:
        remove_tree(new, busy_seconds)
        raise Refused(f"could not copy: {type(error).__name__}. Nothing was changed.") from None
    had_old = target.exists()
    if had_old and (is_link(target) or not rename(target, old, busy_seconds, log)):
        remove_tree(new, busy_seconds)
        raise Refused(f"Something is still using {target} (a window open in it?). Close it, then run Install "
                      "again. Nothing was changed.")
    if not rename(new, target, busy_seconds, log):
        if had_old:
            rename(old, target, BUSY_SECONDS, log)
        remove_tree(new, busy_seconds)
        raise Refused("The new copy could not be put in place. Run Install again. Nothing was changed.")
    if had_old:
        remove_tree(old, busy_seconds)
    log(f"installed {read_version(target)} into {target.name}")


# ---------------------------------------------------------------- swap (the Update button)

class Swap:
    """One update's swap. Every step can be replaced in tests (`launch`,
    `command`, the waits), never the rules."""

    def __init__(self, program: Path, new: Path, data: Path, version: str, from_version: str | None = None,
                 wait_pid: int = 0, restart: bool = False, registry_key: str = UNINSTALL_KEY, log=None):
        self.program, self.new, self.data = Path(program), Path(new), Path(data)
        self.version, self.from_version = version, from_version
        self.wait_pid, self.restart = wait_pid, restart
        self.registry_key = registry_key
        self.log = log or Log(self.data)
        self.wait_exit_seconds = WAIT_EXIT_SECONDS
        self.busy_seconds = BUSY_SECONDS
        self.gap_seconds = GAP_SECONDS
        self.health_seconds = HEALTH_SECONDS
        self.launch = launch
        self.command = app_command

    @property
    def old(self) -> Path:
        return aside(self.program, OLD_SUFFIX)

    @property
    def failed(self) -> Path:
        return aside(self.program, FAILED_SUFFIX)

    @property
    def ready(self) -> Path:
        return aside(self.program, READY_SUFFIX)

    @property
    def ok_file(self) -> Path:
        return update_folder(self.program) / OK_FILE

    def refusal(self) -> str | None:
        """Why this swap must not run at all, or None."""
        program, new, data = self.program, self.new, self.data
        if not _VERSION.fullmatch(self.version or ""):
            return "the version is not of the form X.Y.Z"
        if any(overlaps(data, folder) for folder in (program, new, self.old, self.ready, self.failed)):
            return "the data folder overlaps the program folder"
        if full(new.parent) != full(program.parent) or full(new) == full(program):
            return "the new folder is not beside the program folder"
        if is_link(program) or is_link(new) or not program.is_dir() or not new.is_dir():
            return "the program folder or the new folder is missing"
        if (program / ".git").exists() or read_version(program) is None:
            return "the program folder is not an installed copy"
        if read_version(new) != self.version:
            return "the new folder does not hold the version named"
        return None

    def run(self) -> str:
        """Does the swap; answers the result written to result.json."""
        self.log(f"update to {self.version}: {self.program.name} <- {self.new.name}")
        why = self.refusal()
        if why is not None:
            self.log(f"refused: {why}")
            # The app closed for the update: it is started again, as it was.
            if self.restart and wait_for_exit(self.wait_pid, self.wait_exit_seconds) and read_version(self.program):
                return self._finish(REFUSED, restart_old=True)
            return self._finish(REFUSED)
        if not wait_for_exit(self.wait_pid, self.wait_exit_seconds):
            self.log("the app did not end in time: nothing was changed")
            return self._finish(NOT_CLOSED)
        for leftover in (self.old, self.failed, self.ready):
            if not remove_tree(leftover, self.busy_seconds):
                self.log(f"a left-over {leftover.name} could not be removed: nothing was changed")
                return self._finish(BUSY, restart_old=True)
        swapped = self._swap_folders()
        if swapped is not None:
            return swapped
        self.log(f"swapped: {self.program.name} holds {read_version(self.program)}")
        if set_display_version(self.registry_key, self.program, self.version):
            self.log("Settings > Apps names the new version")
        if not self.restart:
            return self._finish(OK)
        if self._started():
            self.log("the new version started")
            return self._finish(OK)
        return self._roll_back()

    def _swap_folders(self) -> str | None:
        """The two renames, with the program folder missing for a moment only:
        the new copy is first moved aside as `.ready` (a file held in it is
        waited for while the program is still in place), then the program
        goes to `.old` and `.ready` takes its place straight after (2 s at
        most; else the old one goes straight back and the pair is tried again
        until the busy time is up). None when done, else what to finish with."""
        if not rename(self.new, self.ready, self.busy_seconds, self.log):
            return self._finish(BUSY, restart_old=True)
        deadline = time.monotonic() + self.busy_seconds
        while True:
            if not rename(self.program, self.old, max(0.0, deadline - time.monotonic()), self.log):
                rename(self.ready, self.new, self.busy_seconds, self.log)
                return self._finish(BUSY, restart_old=True)
            if rename(self.ready, self.program, self.gap_seconds, self.log):
                return None
            # Something took hold of the new copy in the moment between: the old one goes back at once.
            if not rename(self.old, self.program, self.busy_seconds, self.log):
                self.log(f"CRITICAL: the old program is left as {self.old.name}")
                return self._finish(BUSY)
            if time.monotonic() >= deadline:
                rename(self.ready, self.new, self.busy_seconds, self.log)
                return self._finish(BUSY, restart_old=True)
            time.sleep(TRY_GAP_SECONDS)

    def _started(self) -> bool:
        """Starts the new version; True once its page has connected (the ok-file)."""
        try:
            self.ok_file.unlink(missing_ok=True)
            update_folder(self.program).mkdir(exist_ok=True)
        except OSError:
            pass
        try:
            process = self.launch(self.command(self.program, "--after-update", str(self.ok_file)), self.program)
        except OSError as error:
            self.log(f"the new version could not be started: {type(error).__name__}")
            return False
        deadline = time.monotonic() + self.health_seconds
        while time.monotonic() < deadline:
            if self.ok_file.is_file():
                return True
            if process.poll() is not None:
                self.log(f"the new version ended at once (exit {process.returncode})")
                break
            time.sleep(0.25)
        else:
            self.log(f"the new version's page did not connect within {self.health_seconds:.0f} s")
        if self.ok_file.is_file():
            return True
        end(process)
        return False

    def _roll_back(self) -> str:
        """The new version did not start: the old one goes back in place."""
        if not rename(self.program, self.failed, self.busy_seconds, self.log):
            self.log(f"CRITICAL: the new version could not be moved aside; {self.old.name} is kept")
            return self._finish(NOT_STARTED)
        if not rename(self.old, self.program, self.busy_seconds, self.log):
            rename(self.failed, self.program, self.busy_seconds, self.log)
            self.log(f"CRITICAL: the old version could not be put back; {self.old.name} is kept")
            return self._finish(NOT_STARTED)
        if self.from_version:
            set_display_version(self.registry_key, self.program, self.from_version)
        self.log(f"rolled back to {read_version(self.program)}")
        return self._finish(NOT_STARTED, restart_old=True)

    def _finish(self, result: str, restart_old: bool = False) -> str:
        write_result(self.program, result=result, version=self.version, at=time.time(), helper=helper_folder())
        if restart_old and self.restart and read_version(self.program):
            try:
                self.launch(self.command(self.program, "--update-failed", self.version), self.program)
                self.log("the old version was started again")
            except OSError as error:
                self.log(f"the old version could not be started again: {type(error).__name__}")
        self.log(f"result: {result}")
        return result


# ---------------------------------------------------------------- the command line

def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Swap a new Planitir - MAATS program folder into place.")
    commands = parser.add_subparsers(dest="command", required=True)
    put = commands.add_parser("install", help="copy an extracted zip into place (install.ps1)")
    put.add_argument("--from", dest="source", type=Path, required=True)
    put.add_argument("--to", dest="target", type=Path, required=True)
    put.add_argument("--data", type=Path, required=True)
    swap = commands.add_parser("swap", help="swap a downloaded update into place (the Update button)")
    swap.add_argument("--program", type=Path, required=True)
    swap.add_argument("--new", type=Path, required=True)
    swap.add_argument("--data", type=Path, required=True)
    swap.add_argument("--version", required=True)
    swap.add_argument("--from-version")
    swap.add_argument("--wait-pid", type=int, default=0)
    swap.add_argument("--restart", action="store_true")
    swap.add_argument("--registry-key", default=UNINSTALL_KEY)
    args = parser.parse_args(argv)
    if sys.stdout is not None and hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")        # install.ps1 reads it as UTF-8 (any folder name)
    if args.command == "install":
        try:
            install(args.source, args.target, args.data, log=Log(args.data))
        except Refused as refused:
            print(str(refused), flush=True)
            return 1
        except Exception as error:                      # the installer says it in a plain sentence
            print(f"could not copy: {type(error).__name__}. Nothing was changed.", flush=True)
            return 1
        return 0
    done = Swap(args.program, args.new, args.data, args.version, args.from_version, args.wait_pid, args.restart,
                args.registry_key).run()
    return 0 if done == OK else 1


if __name__ == "__main__":
    sys.exit(main())
