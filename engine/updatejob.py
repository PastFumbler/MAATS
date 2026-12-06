"""The one-button update: download, check, unpack, then hand over to the swap
(docs/ARCHITECTURE.md, "Installing", "The one-button update"). Built like the
map job (mapjob.py): one job at a time, progress in the UPDATE the window sees.

1. Free space: at least four times the zip's size on the program folder's drive.
2. The download, by the engine: the start address must be exactly
   https://github.com/PastFumbler/MAATS/releases/download/<tag>/MAATS-windows-x64.zip
   (and SHA256SUMS.txt beside it); redirects are followed only to GitHub's own
   download hosts, HTTPS only; no cookies. The download stops when it grows
   past the size GitHub gave (and never goes past 200 MB). Into
   <program folder>.update, beside the program, never the data folder.
3. The check: the download's own SHA-256 must equal its line in
   SHA256SUMS.txt, and GitHub's `digest` when GitHub gives one.
4. The unpack, into <program folder>.new: no absolute paths, no "..", no
   drive letters, no links, a cap on the size and the number of files; the
   unpacked release.json must name the tag's version.
5. The swap: runtime\\ of the NEW folder (without its packages) and its
   app\\engine\\updater.py are copied to %TEMP%\\maats-updater-<random>\\ and
   started from there, on their own, with no window; then the app closes.
   Should the app still be open 10 s later, the line asks the user to close
   it; once the swap has given up waiting (60 s), the update is said to have
   stopped, and Update may be pressed again.

One update at a time, whichever window: the job holds the lock file
<program folder>.update\\update.lock from its start until the app ends (or
the job stops). A second window's Update is refused while it is held, and
never touches the first one's folders.

A developer copy never updates itself (the route refuses before this runs).
--source fake: a made-up job, with progress, that downloads and installs
nothing.
"""

import asyncio
import errno
import hashlib
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from collections import deque
from pathlib import Path, PurePosixPath
from urllib.parse import urljoin, urlsplit

import aiohttp

from . import PROJECT_URL, user_agent
from . import updater
from .install import version_tuple

log = logging.getLogger(__name__)

ZIP_NAME = "MAATS-windows-x64.zip"          # never renamed (updates.ZIP_NAME)
SUMS_NAME = "SHA256SUMS.txt"
# The zip's one top folder (tools/make_release.py): either name. 0.3.0 still ships the
# former one, which 0.2.x checks for; a later release may use the new one.
TOPS = ("Planeteer-MAATS", "Planitir-MAATS")
TOP = TOPS[0]
GITHUB_HOST = "github.com"
# Where GitHub's download link sends the browser on (the second is the older host).
ASSET_HOSTS = ("release-assets.githubusercontent.com", "objects.githubusercontent.com")
MOST_ZIP_BYTES = 200 * 1024 * 1024
MOST_SUMS_BYTES = 64 * 1024
MOST_UNPACKED_BYTES = 600 * 1024 * 1024     # the zip unpacks to about 36 MB
MOST_FILES = 20_000                         # about 540 today
MOST_REDIRECTS = 5
SPACE_TIMES = 4                             # free space wanted: four times the zip
CONNECT_SECONDS = 30.0
READ_SECONDS = 60.0                         # with no byte arriving: given up
PROGRESS_SECONDS = 1.0
SPEED_WINDOW_SECONDS = 20.0
SPEED_LEAST_SECONDS = 2.0
QUIT_AFTER_SECONDS = 1.0                    # "Restarting on 0.2.1…" is seen before the window closes
STUCK_SECONDS = 10.0                        # the app still open this long after closing for the update: asked to close
GIVE_UP_SECONDS = updater.WAIT_EXIT_SECONDS + 10.0  # by then the swap has given up waiting for the app
STALE_NEW_SECONDS = 3600.0                  # a .new or .ready no swap is using (it was cut off)
STALE_HELPER_SECONDS = 86400.0              # an updater's copy in %TEMP% no result.json names
NEEDED = ("runtime/pythonw.exe", "app/run.py", "app/engine/updater.py")
# The app's own program, under either name (0.3.0 ships both; a later release may drop the former).
NEEDED_ONE_OF = ("runtime/Planeteer-MAATS.exe", "runtime/Planitir-MAATS.exe")
FAKE_STEPS = (("Checking the disk", 1), ("Downloading", 6), ("Checking the download", 1), ("Unpacking", 1),
              ("Restarting", 1))
FAKE_GAP_SECONDS = 0.45
FAKE_LINE = "Test data: nothing was installed."

STEP_SPACE, STEP_DOWNLOAD, STEP_CHECK, STEP_UNPACK, STEP_RESTART = (
    "Checking the disk", "Downloading", "Checking the download", "Unpacking", "Restarting")

_SUM_LINE = re.compile(r"([0-9a-fA-F]{64}) [ *]?(\S.*)")
_DIGEST = re.compile(r"sha256:([0-9a-f]{64})")
# Names Windows takes as a device (CON, COM1, con.txt...), never as a file.
_DEVICE = re.compile(r"(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])",
                     re.IGNORECASE)

DETACHED = 0x00000008 | 0x00000200 | 0x08000000   # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW

# The reasons an update stops, as the line and About say them (after "The update stopped: ").
SAID_NOT_A_RELEASE = "the download does not look like a release of Planeteer - MAATS."
SAID_NOT_PUBLISHED = ("the download is not the file that was published (it may have been damaged on the way). "
                      "Try again later.")
SAID_DISK_FULL = "there is not enough free disk space."
SAID_OTHER_WINDOW = ("The update stopped: another Planeteer - MAATS window is already updating. Close this one. "
                     "Nothing was changed.")
SAID_CLOSE_IT = "Planeteer - MAATS did not close by itself. Close it to finish the update to {version}."
SAID_NOT_CLOSED = ("The update to {version} was not put in place: Planeteer - MAATS did not close in time. "
                   "Nothing was changed. You can try again.")


class Stop(Exception):
    """The update stops; the message is the reason, in plain words, ending with a full stop.
    `detail` (a file name, an error's name) goes to the log only."""

    def __init__(self, words: str, detail: str | None = None):
        super().__init__(words)
        self.detail = detail


def disk_full(error: OSError) -> bool:
    """ENOSPC, or Windows' "the disk is full" (112) and "reached the end of the disk" (39)."""
    return error.errno == errno.ENOSPC or getattr(error, "winerror", None) in (39, 112)


def write_problem(error: OSError, words: str) -> Stop:
    """A file that could not be written: the disk is full, or the other reason given."""
    detail = f"{type(error).__name__} {getattr(error, 'winerror', None) or error.errno}"
    return Stop(SAID_DISK_FULL if disk_full(error) else words, detail)


def address(base: str, tag: str, name: str) -> str:
    """The one address a release's file may be downloaded from."""
    return f"{base}/releases/download/{tag}/{name}"


def address_allowed(where: str, start: str) -> bool:
    """HTTPS to github.com or its download hosts, no port, no user; or, for the
    tests only, plain http to the same stand-in on this PC as the start."""
    parts, first = urlsplit(where), urlsplit(start)
    if parts.username or parts.password:
        return False
    if first.scheme == "http":
        return (first.hostname == "127.0.0.1" and parts.scheme == "http" and parts.hostname == "127.0.0.1"
                and parts.port == first.port)
    return parts.scheme == "https" and parts.port is None and parts.hostname in (GITHUB_HOST, *ASSET_HOSTS)


def base_allowed(base: str) -> bool:
    """The project's own address; only tests use a stand-in on 127.0.0.1."""
    return base == PROJECT_URL or (base.startswith("http://127.0.0.1:") and base.count("/") >= 3)


def read_sums(text: str, name: str = ZIP_NAME) -> str | None:
    """The SHA-256 SHA256SUMS.txt gives for `name` (lower case), or None if it
    gives none, or more than one."""
    found = []
    for line in text.splitlines():
        match = _SUM_LINE.fullmatch(line.strip())
        if match and match.group(2).strip() == name:
            found.append(match.group(1).lower())
    return found[0] if len(set(found)) == 1 else None


def megabytes(count: int) -> str:
    return f"{count / 1_000_000:.1f} MB"


# ---------------------------------------------------------------- the safe unpack

def member_path(name: str, tops: tuple[str, ...] = TOPS) -> PurePosixPath:
    """A path inside the zip, below its top folder (one of `tops`); Stop if it
    could land anywhere else or is not a plain name Windows takes as it is."""
    unsafe = Stop(SAID_NOT_A_RELEASE, f"an unsafe path {name[:80]!r}")
    if (not name or "\\" in name or name.startswith("/") or ":" in name
            or any(ord(char) < 32 for char in name)):
        raise unsafe
    # Split by hand: PurePosixPath would quietly drop "." and empty parts.
    parts = name[:-1].split("/") if name.endswith("/") else name.split("/")
    if (parts[0] not in tops or any(part in ("", ".", "..") for part in parts)
            or any(part != part.rstrip(" .") for part in parts)
            or any(_DEVICE.fullmatch(part.split(".")[0].rstrip(" ")) for part in parts)):
        raise unsafe
    return PurePosixPath(*parts[1:]) if len(parts) > 1 else PurePosixPath()


def unpack(archive: Path, into: Path, version: str) -> int:
    """The zip's top folder into `into` (which must not exist), every member
    checked before anything is written. Answers the number of files."""
    if into.exists():
        raise Stop("a folder from an earlier update is in the way.", into.name)
    try:
        opened = zipfile.ZipFile(archive)
    except (OSError, zipfile.BadZipFile):
        raise Stop("the download is damaged.", "not a zip") from None
    with opened:
        infos = opened.infolist()
        if len(infos) > MOST_FILES:
            raise Stop(SAID_NOT_A_RELEASE, f"{len(infos)} files")
        seen, total, plan = set(), 0, []
        tops = TOPS
        for info in infos:
            inner = member_path(info.filename, tops)
            tops = (info.filename.split("/")[0],)          # one top folder: every member under the first's
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise Stop(SAID_NOT_A_RELEASE, f"a link {info.filename[:80]!r}")
            key = str(inner).casefold()
            if key in seen and not info.is_dir():
                raise Stop(SAID_NOT_A_RELEASE, f"a name twice {info.filename[:80]!r}")
            seen.add(key)
            total += info.file_size
            if total > MOST_UNPACKED_BYTES:
                raise Stop("the download unpacks to far more than a release does.")
            plan.append((info, inner))
        root = os.path.normcase(os.path.abspath(into))
        files = 0
        try:
            into.mkdir(parents=True)
            for info, inner in plan:
                if not inner.parts:
                    continue
                target = into.joinpath(*inner.parts)
                if not os.path.normcase(os.path.abspath(target)).startswith(root + os.sep):
                    raise Stop(SAID_NOT_A_RELEASE, f"an unsafe path {info.filename[:80]!r}")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                try:
                    with opened.open(info) as source, open(target, "xb") as out:
                        shutil.copyfileobj(source, out, 1 << 20)
                except (zipfile.BadZipFile, ValueError):
                    raise Stop("the download is damaged.", info.filename[:80]) from None
                files += 1
        except OSError as error:
            # A full disk, a name too long for this PC, a file where a folder goes...
            raise write_problem(error, "the download could not be unpacked.") from None
    found = updater.read_version(into)
    if found != version:
        raise Stop(f"the download says it is version {found or 'unknown'}, not {version}.")
    missing = [name for name in NEEDED if not into.joinpath(*name.split("/")).is_file()]
    if not any(into.joinpath(*name.split("/")).is_file() for name in NEEDED_ONE_OF):
        missing.append(" or ".join(NEEDED_ONE_OF))
    if missing:
        raise Stop("the download is not a whole copy of the program.", "lacks " + ", ".join(missing))
    return files


def copy_helper(new: Path, temp: Path | None = None) -> Path:
    """The small Python of the NEW version (without its packages) and its
    updater.py, in a folder of their own in %TEMP%: the swap runs from there."""
    helper = Path(tempfile.mkdtemp(prefix=updater.HELPER_PREFIX, dir=str(temp) if temp else None))
    runtime = new / "runtime"
    packages = runtime / "Lib" / "site-packages"

    def leave_out(folder, names):
        return {"site-packages"} if Path(folder) == packages.parent and "site-packages" in names else set()

    try:
        shutil.copytree(runtime, helper / "runtime", ignore=leave_out)
        shutil.copyfile(new / "app" / "engine" / "updater.py", helper / "updater.py")
    except BaseException:
        updater.remove_tree(helper)
        raise
    return helper


def launch_detached(command: list[str], folder: Path) -> None:
    """Starts the updater on its own: no window, no console, not ended with the app."""
    flags = DETACHED if sys.platform == "win32" else 0
    subprocess.Popen(command, cwd=str(folder), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, close_fds=True, creationflags=flags)


# ---------------------------------------------------------------- the job

class UpdateJob:
    """One update: its step, its progress, and what it said last."""

    def __init__(self, version: str, size: int, clock=time.monotonic):
        self.version = version
        self.state = "running"                     # "running", "failed", "done" (made-up only)
        self.step = STEP_SPACE
        self.done, self.total = 0, size
        self.line = ""
        self.fake_speed: int | None = None
        self._clock = clock
        self._samples: deque[tuple[float, int]] = deque()

    def progress(self, done: int) -> None:
        self.done = done
        now = self._clock()
        self._samples.append((now, done))
        while self._samples and now - self._samples[0][0] > SPEED_WINDOW_SECONDS:
            self._samples.popleft()

    def speed(self) -> int | None:
        if self.step != STEP_DOWNLOAD:
            return None
        if self.fake_speed is not None:
            return self.fake_speed
        if len(self._samples) < 2:
            return None
        (first_at, first), (last_at, last) = self._samples[0], self._samples[-1]
        if last_at - first_at < SPEED_LEAST_SECONDS or last <= first:
            return None
        return int((last - first) / (last_at - first_at))

    def left(self) -> int | None:
        speed = self.speed()
        if not speed or self.total <= 0:
            return None
        return max(0, int(round((self.total - self.done) / speed)))

    def finish(self, state: str, line: str) -> None:
        self.state, self.line = state, line

    def answer(self) -> dict:
        """JOB of UPDATE."""
        running = self.state == "running"
        return {"version": self.version, "state": self.state, "step": self.step, "done": self.done,
                "total": self.total, "speed": self.speed() if running else None,
                "left_s": self.left() if running else None, "line": self.line}


class UpdateJobs:
    """Starts the update job, holds the last one."""

    def __init__(self, home: Path, source: str, program: Path | None):
        self.home = Path(home)
        self.source = source
        self.program = program
        self.base = PROJECT_URL                     # tests only: a stand-in on 127.0.0.1
        self.temp: Path | None = None               # where the updater's copy goes (default %TEMP%)
        self.registry_key: str | None = None        # tests only: a throwaway key
        self.launch = launch_detached
        self.free_space = lambda folder: shutil.disk_usage(folder).free
        self.quit = lambda: None                    # closes the app (run.py)
        self.before_restart = None                  # async: stops a map or place-list download
        self.on_change = lambda: None
        self.job: UpdateJob | None = None
        # True once the app was told to close for the swap: run.py then ends the process
        # at once, whatever thread is still finishing (the swap waits for it to end).
        self.closing = False
        self._task: asyncio.Task | None = None
        self._lock: int | None = None             # updater.take_lock's handle while a job holds it
        self._said = 0.0

    @property
    def running(self) -> bool:
        return self.job is not None and self.job.state == "running"

    def answer(self) -> dict | None:
        return self.job.answer() if self.job is not None else None

    def start(self, release: dict, current: str) -> UpdateJob:
        """Starts a job for this release (checked by the caller: newer, allowed)."""
        if self.running:
            raise RuntimeError("an update is already running")
        self.job = UpdateJob(release["version"], release["size"])
        work = self._fake(self.job) if self.source == "fake" else self._run(self.job, release, current)
        self._task = asyncio.get_running_loop().create_task(self._guarded(self.job, work))
        self.on_change()
        return self.job

    async def _guarded(self, job: UpdateJob, work) -> None:
        try:
            await work
        except asyncio.CancelledError:
            if job.state == "running":
                job.finish("failed", "The update stopped when Planeteer - MAATS closed. Nothing was changed.")
            raise
        except Exception:
            log.exception("the update stopped")
            if job.state == "running":
                job.finish("failed", "The update stopped because of an error it did not expect. Nothing was changed.")
        finally:
            self.on_change()

    def _tell(self, force: bool = False) -> None:
        now = time.monotonic()
        if force or now - self._said >= PROGRESS_SECONDS:
            self._said = now
            self.on_change()

    def _step(self, job: UpdateJob, step: str) -> None:
        job.step = step
        self._tell(force=True)

    async def _fake(self, job: UpdateJob) -> None:
        job.fake_speed = 11_800_000
        for step, count in FAKE_STEPS:
            job.step = step
            for at in range(count):
                if step == STEP_DOWNLOAD:
                    job.progress(job.total * at // count)
                elif step != STEP_SPACE:
                    job.progress(job.total)
                if step == STEP_RESTART and self.before_restart is not None:
                    await self.before_restart()
                self._tell(force=True)
                await asyncio.sleep(FAKE_GAP_SECONDS)
        job.finish("done", FAKE_LINE)

    # ------------------------------------------------------------ the real one

    def _folders(self) -> tuple[Path, Path, Path]:
        program = self.program
        return program, updater.aside(program, updater.NEW_SUFFIX), updater.update_folder(program)

    def _release(self) -> None:
        lock, self._lock = self._lock, None
        updater.release_lock(lock)

    async def _run(self, job: UpdateJob, release: dict, current: str) -> None:
        if self.program is None or not base_allowed(self.base):
            job.finish("failed", "This copy cannot update itself. Nothing was changed.")
            return
        program, new, work = self._folders()
        # One update at a time, whichever window: another one's folders are never touched.
        self._lock = await asyncio.to_thread(updater.take_lock, program)
        if self._lock is None:
            log.info("update to %s: another app holds the update's lock", job.version)
            job.finish("failed", SAID_OTHER_WINDOW)
            return
        handed_over = False
        try:
            await self._prepare(job, release, program, new, work)
            self._step(job, STEP_RESTART)
            if self.before_restart is not None:
                await self.before_restart()
            try:
                helper = await asyncio.to_thread(copy_helper, new, self.temp)
            except OSError as error:
                raise write_problem(error, "the part that puts it in place could not be copied.") from None
            command = [str(helper / "runtime" / "pythonw.exe"), "-I", str(helper / "updater.py"), "swap",
                       "--program", str(program), "--new", str(new), "--data", str(self.home),
                       "--version", job.version, "--from-version", current, "--wait-pid", str(os.getpid()),
                       "--restart"]
            if self.registry_key:
                command += ["--registry-key", self.registry_key]
            try:
                self.launch(command, helper)
            except OSError as error:
                log.warning("the updater could not be started: %s", type(error).__name__)
                await asyncio.to_thread(updater.remove_tree, helper)
                raise Stop("the part that puts it in place could not be started.") from None
            handed_over = True
            job.line = f"Restarting on {job.version}…"
            log.info("update to %s: the updater runs; closing", job.version)
            self._tell(force=True)
            await asyncio.sleep(QUIT_AFTER_SECONDS)
            self.closing = True
            self.quit()
            await self._until_closed(job, new, work)
        except Stop as stop:
            log.info("update to %s stopped: %s%s", job.version, stop, f" ({stop.detail})" if stop.detail else "")
            job.finish("failed", f"The update stopped: {stop} Nothing was changed.")
        finally:
            if not handed_over:
                await asyncio.to_thread(self._clear, new, work)
                self._release()
                await asyncio.to_thread(updater.remove_tree, work)

    async def _until_closed(self, job: UpdateJob, new: Path, work: Path) -> None:
        """The app was told to close and normally ends within a second (this task
        with it). Still here: the user is asked to close it, and once the swap
        has given up waiting, the update has stopped and may be tried again."""
        await asyncio.sleep(STUCK_SECONDS)
        log.warning("update to %s: the app is still open after closing for it", job.version)
        job.line = SAID_CLOSE_IT.format(version=job.version)
        self._tell(force=True)
        await asyncio.sleep(max(0.0, GIVE_UP_SECONDS - STUCK_SECONDS))
        self.closing = False
        job.finish("failed", SAID_NOT_CLOSED.format(version=job.version))
        # The swap said so in result.json: what it left goes (the next Update would clear it too).
        program = self.program
        result = read_result(program)
        if result and result.get("result") == updater.NOT_CLOSED and result.get("version") == job.version:
            helper = updater.helper_named(result)
            await asyncio.to_thread(self._clear, new, work, helper)
            self._release()
            await asyncio.to_thread(updater.remove_tree, work)
        else:
            self._release()

    @staticmethod
    def _clear(new: Path, work: Path, *more: Path | None) -> None:
        """Removes this job's folders, and what is in the update folder but the
        lock file (still held: it goes with the folder once let go of)."""
        for folder in (new, *(path for path in more if path is not None)):
            if not updater.remove_tree(folder, 3.0):
                log.warning("could not remove the left-over %s", folder.name)
        if updater.is_link(work) or not work.is_dir():
            return
        try:
            inside = list(work.iterdir())
        except OSError:
            inside = []
        for path in inside:
            if path.name == updater.LOCK_FILE:
                continue
            if path.is_dir() and not updater.is_link(path):
                gone = updater.remove_tree(path, 3.0)
            else:
                try:
                    path.unlink()
                    gone = True
                except OSError:
                    gone = False
            if not gone:
                log.warning("could not remove the left-over %s", path.name)

    async def _prepare(self, job: UpdateJob, release: dict, program: Path, new: Path, work: Path) -> None:
        tag, size = release["tag"], release["size"]
        if version_tuple(job.version) is None or tag != f"v{job.version}":
            raise Stop("the release's name is not one this app can use.")
        self._step(job, STEP_SPACE)
        try:
            free = await asyncio.to_thread(self.free_space, program.parent)
        except OSError:
            free = None
        if free is not None and free < SPACE_TIMES * size:
            raise Stop(f"there is not enough free disk space (it needs {megabytes(SPACE_TIMES * size)}).")
        # What an earlier update left (this job holds the lock: no other one is using it).
        await asyncio.to_thread(self._clear, new, work, updater.aside(program, updater.READY_SUFFIX))
        if any(path.exists() for path in (new, updater.aside(program, updater.READY_SUFFIX))) or [
                path for path in work.iterdir() if path.name != updater.LOCK_FILE]:
            raise Stop("a folder from an earlier update is still in use (a window open in it?). Close it and "
                       "try again.", new.name)
        archive = work / ZIP_NAME

        self._step(job, STEP_DOWNLOAD)
        async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar(),
                                         timeout=aiohttp.ClientTimeout(total=None, sock_connect=CONNECT_SECONDS,
                                                                       sock_read=READ_SECONDS)) as session:
            sums = await self._fetch(session, address(self.base, tag, SUMS_NAME), None, MOST_SUMS_BYTES)
            expected = read_sums(sums.decode("utf-8", errors="replace"))
            if expected is None:
                raise Stop("the release on GitHub has no checksum for the download, so it cannot be checked.",
                           f"{SUMS_NAME} names no single checksum")
            got = await self._fetch(session, address(self.base, tag, ZIP_NAME), archive, size, job)
        self._step(job, STEP_CHECK)
        if got["bytes"] != size:
            raise Stop("the download was cut short.")
        if got["sha256"] != expected:
            raise Stop(SAID_NOT_PUBLISHED, f"not the checksum in {SUMS_NAME}")
        digest = release.get("digest")
        if digest is not None:
            match = _DIGEST.fullmatch(digest) if isinstance(digest, str) else None
            if match is None or match.group(1) != got["sha256"]:
                raise Stop(SAID_NOT_PUBLISHED, "not GitHub's digest")
        self._step(job, STEP_UNPACK)
        files = await asyncio.to_thread(unpack, archive, new, job.version)
        log.info("update to %s: downloaded, checked and unpacked (%d files)", job.version, files)

    async def _fetch(self, session: aiohttp.ClientSession, start: str, out: Path | None, most: int,
                     job: UpdateJob | None = None):
        """One file of the release: only from its one address and GitHub's
        download hosts, at most `most` bytes. Into `out` (answering its size
        and SHA-256), or into memory (answering the bytes)."""
        if not base_allowed(self.base) or not address_allowed(start, start):
            raise Stop("the download address is not GitHub's.")
        where = start
        headers = {"User-Agent": user_agent(with_address=True), "Accept": "application/octet-stream"}
        try:
            for _hop in range(MOST_REDIRECTS + 1):
                if not address_allowed(where, start):
                    raise Stop("GitHub sent the download somewhere else.")
                async with session.get(where, headers=headers, allow_redirects=False) as reply:
                    if reply.status in (301, 302, 303, 307, 308) and reply.headers.get("Location"):
                        where = urljoin(where, reply.headers["Location"])
                        continue
                    if reply.status == 404:
                        raise Stop("the release's files are not on GitHub (yet).")
                    if reply.status != 200:
                        raise Stop("GitHub did not hand out the download (it may be busy). Try again later.",
                                   f"answer {reply.status}")
                    if reply.content_length is not None and reply.content_length > most:
                        raise Stop("the download is bigger than GitHub said.")
                    return await self._read(reply, out, most, job)
        except Stop:
            raise
        except (aiohttp.ClientError, OSError, TimeoutError) as error:
            log.info("update download: %s", type(error).__name__)
            raise Stop("the download did not arrive whole (no internet, or it was cut).") from None
        raise Stop("GitHub sent the download on too many times.")

    async def _read(self, reply, out: Path | None, most: int, job: UpdateJob | None):
        digest = hashlib.sha256()
        count = 0
        kept = bytearray()
        # A file that cannot be written (a full disk) is not "no internet": said apart.
        try:
            sink = open(out, "wb") if out is not None else None
        except OSError as error:
            raise write_problem(error, "the download could not be saved on this PC.") from None
        try:
            async for block in reply.content.iter_chunked(1 << 16):
                count += len(block)
                if count > most:
                    raise Stop("the download is bigger than GitHub said.")
                digest.update(block)
                if sink is not None:
                    try:
                        sink.write(block)
                    except OSError as error:
                        raise write_problem(error, "the download could not be saved on this PC.") from None
                else:
                    kept.extend(block)
                if job is not None:
                    job.progress(count)
                    self._tell()
            if sink is not None:
                try:
                    sink.close()                                # the last bytes are written here
                except OSError as error:
                    raise write_problem(error, "the download could not be saved on this PC.") from None
        finally:
            if sink is not None and not sink.closed:
                try:
                    sink.close()
                except OSError:
                    pass
        if out is None:
            return bytes(kept)
        return {"bytes": count, "sha256": digest.hexdigest()}

    async def stop(self) -> None:
        """The app closes: a job running stops. Once handed over to the swap, the
        lock stays held until this process has ended (the swap waits for that)."""
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if not self.closing:
            self._release()


# ---------------------------------------------------------------- after an update, at the next start

def read_result(program: Path) -> dict | None:
    """What the last swap left in <program>.update\\result.json, or None."""
    result = updater.read_result(program)
    if result is None or result.get("result") not in (
            updater.OK, updater.NOT_STARTED, updater.BUSY, updater.NOT_CLOSED, updater.REFUSED):
        return None
    if version_tuple(result.get("version")) is None:
        return None
    return result


def _older_than(path: Path, seconds: float) -> bool:
    try:
        return time.time() - path.stat().st_mtime > seconds
    except OSError:
        return False


def tidy(program: Path, seconds: float = 10.0) -> list[str]:
    """At a start of an installed copy that is not the first after an update:
    the old version, a new one that did not start, the download and the
    updater's copy go; also what a cut-off update left (a .new or .ready over
    an hour old, an updater's copy in %TEMP% over a day old). Nothing while
    another window is preparing an update. Answers the names removed."""
    if not updater.lock_is_free(program):
        log.info("another window is updating: nothing is tidied")
        return []
    result = read_result(program)
    gone = []
    folders = [updater.aside(program, updater.OLD_SUFFIX), updater.aside(program, updater.FAILED_SUFFIX)]
    # A .new or .ready with no result: a swap may be under way (it is minutes old), or was cut off.
    for suffix in (updater.NEW_SUFFIX, updater.READY_SUFFIX):
        folder = updater.aside(program, suffix)
        if result is not None or _older_than(folder, STALE_NEW_SECONDS):
            folders.append(folder)
    folders.append(updater.helper_named(result))
    folders.extend(updater.stale_helpers(STALE_HELPER_SECONDS))
    for folder in folders:
        if folder is not None and folder.exists() and not updater.is_link(folder):
            if updater.remove_tree(folder, seconds):
                gone.append(folder.name)
            else:
                log.warning("could not remove the left-over %s", folder.name)
    work = updater.update_folder(program)
    if work.exists() and not updater.is_link(work) and not any(
            updater.aside(program, suffix).exists() for suffix in (updater.OLD_SUFFIX, updater.FAILED_SUFFIX)):
        if updater.remove_tree(work, seconds):
            gone.append(work.name)
    gone.extend(tidy_former(program, seconds))
    return gone


def tidy_former(program: Path, seconds: float = 10.0) -> list[str]:
    """A copy moved to the new name by its update (Planitir-MAATS to
    Planeteer-MAATS): what that update left beside the former folder (the
    download in Planitir-MAATS.update, say) goes too, once the former folder
    itself is gone and nothing holds its update's lock."""
    if program.name.casefold() != updater.FOLDER_NAME.casefold():
        return []
    former = program.with_name(updater.FORMER_FOLDER_NAME)
    if former.exists() or updater.is_link(former) or not updater.lock_is_free(former):
        return []
    gone = []
    for suffix in updater.LEFTOVER_SUFFIXES:
        folder = updater.aside(former, suffix)
        if folder.exists() and not updater.is_link(folder):
            if updater.remove_tree(folder, seconds):
                gone.append(folder.name)
            else:
                log.warning("could not remove the left-over %s", folder.name)
    return gone
