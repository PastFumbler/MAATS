"""The Download buttons of the Map library (docs/ARCHITECTURE.md, "Map library",
"The job"), built on the pattern of placejob.py.

At most one map job at a time. With --source live the engine runs
tools/get_pack.py fetch --pack <id> --progress as a child process, exactly
the steps of a run by hand: its own interpreter, the repository as its
working folder, the engine's own environment (so the same data folder), no
console window, its output read line by line. A line "@progress <done>
<total> <step>" moves the progress bar; every other line is the job's
latest `line`. Exit code 0 is done, anything else failed. With --source fake
the job is made up and writes nothing.

The speed and the time left are worked out here, never by the tool, from
the "Downloading" progress of the last 20 s. A street map is a cut from a
remote file: it cannot pause or resume, so Cancel ends the tool (and with it
pmtiles) and throws the .part file away.
"""

import asyncio
import logging
import os
import re
import shutil
import subprocess
import sys
import time
from collections import deque
from pathlib import Path

from . import mapcatalog
from .packs import is_reparse
from .placejob import LINE_MOST, STOP_SECONDS

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "get_pack.py"
SPEED_WINDOW_SECONDS = 20.0
SPEED_LEAST_SECONDS = 2.0
LEFT_AFTER_SECONDS = 10.0
PART_TRIES_SECONDS = 3.0
LOCK = "download.lock"
FAKE_STEPS = (("Finding the newest map", 1), ("Measuring", 1), ("Checking the disk", 1),
              ("Downloading", 6), ("Checking", 1), ("Installing", 1))
FAKE_GAP_SECONDS = 0.55
FAKE_SPEED = 11_800_000            # made-up bytes a second, for the words only
FAKE_LINE = "Made-up download: nothing was downloaded."
CANCELLED_LINE = "Cancelled. Nothing was kept."
CANCELLED_KEPT_LINE = "Cancelled too late: the map was already installed, so it is kept."
# What the fonts and symbols step leaves when it is ended halfway (the tool's own names).
ASSET_PARTS = ("assets.zip.part", "assets.part")
CLOSED_LINE = "FAILED: stopped when Planeteer - MAATS closed."
_PROGRESS = re.compile(r"^@progress (\d+) (\d+) ?(.*)$")


class MapJob:
    """One download of one map, and what the tool said."""

    def __init__(self, entry: dict, scrub, clock=time.monotonic):
        self.id, self.name = entry["id"], entry["name"]
        self.state = "running"
        self.step = "Starting"
        self.done, self.total = 0, entry["bytes"]
        self.line = ""
        self.started, self.ended = time.time(), None
        self.cancelling = False
        self.fake_speed: int | None = None
        self._scrub = scrub
        self._clock = clock
        self._samples: deque[tuple[float, int]] = deque()
        self._downloading_since: float | None = None

    def hear(self, raw: str) -> None:
        """One line of the tool's output."""
        text = raw.strip()
        if not text:
            return
        found = _PROGRESS.match(text)
        if found:
            done, total, step = int(found.group(1)), int(found.group(2)), found.group(3).strip()
            self.progress(done, total, step)
            return
        self.line = self._scrub(text)

    def progress(self, done: int, total: int, step: str) -> None:
        if step:
            self.step = self._scrub(step)[:40]
        if total > 0:
            self.total = total
        self.done = min(done, self.total) if self.total else done
        if self.step == "Downloading":
            now = self._clock()
            if self._downloading_since is None:
                self._downloading_since = now
            self._samples.append((now, self.done))
            while self._samples and now - self._samples[0][0] > SPEED_WINDOW_SECONDS:
                self._samples.popleft()

    def speed(self) -> int | None:
        """Bytes a second over the last 20 s of downloading (at least 2 s of it), or None."""
        if self.fake_speed is not None:
            return self.fake_speed if self.step == "Downloading" else None
        if self.step != "Downloading" or len(self._samples) < 2:
            return None
        (first_at, first), (last_at, last) = self._samples[0], self._samples[-1]
        if last_at - first_at < SPEED_LEAST_SECONDS or last <= first:
            return None
        return int((last - first) / (last_at - first_at))

    def left(self) -> int | None:
        """Seconds left, once downloading has gone on for 10 s."""
        speed = self.speed()
        if not speed or self.total <= 0:
            return None
        if self.fake_speed is None and (self._downloading_since is None
                                        or self._clock() - self._downloading_since < LEFT_AFTER_SECONDS):
            return None
        return max(0, int(round((self.total - self.done) / speed)))

    def finish(self, state: str, line: str | None = None) -> None:
        self.state = state
        if line is not None:
            self.line = line
        if state == "done" and self.total:
            self.done = self.total
        self.ended = time.time()

    def answer(self) -> dict:
        """MAPJOB of the contract."""
        running = self.state == "running"
        return {"id": self.id, "name": self.name, "state": self.state, "step": self.step,
                "done": self.done, "total": self.total,
                "speed": self.speed() if running else None, "left_s": self.left() if running else None,
                "line": self.line, "can_pause": False, "started": self.started, "ended": self.ended}


class MapJobs:
    """Starts the map job, holds the last one, ends a running tool on the way out."""

    def __init__(self, home: Path, source: str, scrub, on_finished=None):
        self.home = Path(home)
        self.packs = self.home / "packs"
        self.source = source
        self._scrub = scrub
        self.on_finished = on_finished          # called with the job when it ends (any way)
        self.base_url: str | None = None        # tests only: a stand-in build host on 127.0.0.1
        self.tool: str | None = None            # tests only: a stand-in for pmtiles
        self.job: MapJob | None = None
        self._task: asyncio.Task | None = None
        self._process: asyncio.subprocess.Process | None = None

    @property
    def running(self) -> bool:
        return self.job is not None and self.job.state == "running"

    def start(self, entry: dict) -> MapJob:
        """Start a job now. The caller has checked everything else; a job
        already running is never replaced (it could no longer be cancelled)."""
        if self.running:
            raise RuntimeError("a map download is already running")
        self.job = MapJob(entry, self._scrub)
        self._task = asyncio.get_running_loop().create_task(self._guarded(self.job))
        return self.job

    async def _guarded(self, job: MapJob) -> None:
        try:
            await (self._fake(job) if self.source == "fake" else self._run(job))
        finally:
            if job.state == "running":
                # Stopped before the tool was even running (or by something unforeseen).
                if job.cancelling:
                    job.finish("cancelled", CANCELLED_LINE)
                else:
                    job.finish("failed", job.line if job.line.startswith("FAILED") else CLOSED_LINE)
            if self.on_finished is not None:
                try:
                    self.on_finished(job)
                except Exception:
                    log.exception("after the map download")

    async def _fake(self, job: MapJob) -> None:
        job.fake_speed = FAKE_SPEED
        total = job.total
        try:
            for step, count in FAKE_STEPS:
                for at in range(count):
                    if step == "Downloading":
                        job.progress(total * at // count, total, step)
                    else:
                        job.progress(total if step in ("Checking", "Installing") else 0, total, step)
                    job.line = f"Made-up step: {step}"
                    await asyncio.sleep(FAKE_GAP_SECONDS)
        except asyncio.CancelledError:
            job.finish("cancelled" if job.cancelling else "failed",
                       CANCELLED_LINE if job.cancelling else CLOSED_LINE)
            raise
        job.finish("done", FAKE_LINE)

    def command(self, job: MapJob) -> list[str]:
        command = [sys.executable, "-u", str(TOOL), "fetch", "--pack", job.id, "--progress"]
        if self.base_url:
            command += ["--base-url", self.base_url]
        if self.tool:
            command += ["--tool", self.tool]
        return command

    async def _run(self, job: MapJob) -> None:
        environment = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"}
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        try:
            self._process = await asyncio.create_subprocess_exec(
                *self.command(job), cwd=str(ROOT), env=environment, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, creationflags=flags)
        except (OSError, ValueError, NotImplementedError) as error:
            log.warning("the map tool could not be started: %s", type(error).__name__)
            job.finish("failed", "FAILED: the map tool could not be started.")
            return
        process = self._process
        try:
            while True:
                raw = await process.stdout.readline()
                if not raw:
                    break
                job.hear(raw.decode("utf-8", errors="replace"))
            code = await process.wait()
        except asyncio.CancelledError:
            await self._end(process)
            await self._throw_part_away(job)
            if job.cancelling and self._installed(job):
                # Cancel pressed in the last instant, after the map was put in place.
                job.finish("cancelled", CANCELLED_KEPT_LINE)
            else:
                job.finish("cancelled" if job.cancelling else "failed",
                           CANCELLED_LINE if job.cancelling else CLOSED_LINE)
            raise
        except Exception as error:
            # Say, a line longer than the reader takes (64 kB): the job must
            # never stay "running" for good, nor the tool run on unread.
            log.warning("the map tool's output could not be read: %s", type(error).__name__)
            await self._end(process)
            await self._throw_part_away(job)
            job.finish("failed", "FAILED: the map tool stopped.")
            return
        finally:
            self._process = None
        if code == 0:
            job.finish("done")
        else:
            job.finish("failed", job.line if job.line.startswith("FAILED") else "FAILED: the map tool stopped.")
        log.info("map download %s: %s", job.id, job.state)

    async def _end(self, process) -> None:
        if process.returncode is not None:
            return
        try:
            process.terminate()
        except ProcessLookupError:
            return
        try:
            async with asyncio.timeout(STOP_SECONDS):
                await process.wait()
        except TimeoutError:
            try:
                process.kill()
            except ProcessLookupError:
                pass

    def _installed(self, job: MapJob) -> bool:
        final = self.packs / mapcatalog.file_name(job.id)
        return final.is_file() and not is_reparse(final)

    def _throw_asset_parts_away(self, say_held: bool = True) -> tuple[list[str], list[str]]:
        """The half-fetched fonts and symbols of a tool that was ended (the
        installed ones are never touched). Answers the names gone and those
        Windows still holds."""
        gone: list[str] = []
        held: list[str] = []
        for name in ASSET_PARTS:
            path = self.packs / name
            try:
                if is_reparse(path):
                    continue
                if path.is_file():
                    path.unlink()
                elif path.is_dir():
                    shutil.rmtree(path)
                else:
                    continue
                gone.append(name)
            except OSError as error:
                held.append(name)
                if say_held:
                    log.warning("could not delete the left-over %s: %s", name, error.strerror)
        return gone, held

    async def _throw_part_away(self, job: MapJob) -> None:
        """The .part of a cut that was stopped: nothing of it can be used again.
        And the fonts and symbols fetched halfway, if the tool was ended in that
        step. The ended processes may hold them for a moment: tried for 3 s."""
        if is_reparse(self.packs):
            return
        part = self.packs / (mapcatalog.file_name(job.id) + ".part")
        deadline = time.monotonic() + PART_TRIES_SECONDS
        while True:
            last = time.monotonic() >= deadline
            if (self.packs / LOCK).exists():
                # The ended tool's lock goes with it; one still there is a run by hand's: its files stay.
                if last:
                    log.warning("a download by hand runs: its files were left alone")
                    return
                await asyncio.sleep(0.2)
                continue
            _gone, held = await asyncio.to_thread(self._throw_asset_parts_away, last)
            try:
                if not is_reparse(part):
                    part.unlink(missing_ok=True)
            except OSError:
                held.append(part.name)
                if last:
                    log.warning("could not delete %s after the download stopped", part.name)
            if not held or last:
                return
            await asyncio.sleep(0.2)

    async def cancel(self) -> MapJob | None:
        """Cancel the running job; answers it once it has ended."""
        task, job = self._task, self.job
        if job is None or job.state != "running" or task is None:
            return None
        job.cancelling = True
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self._ended_unstarted(job)
        return job

    def _ended_unstarted(self, job: MapJob) -> None:
        """A task cancelled before it ever ran never reaches its own ending."""
        if job.state != "running":
            return
        if job.cancelling:
            job.finish("cancelled", CANCELLED_LINE)
        else:
            job.finish("failed", CLOSED_LINE)
        if self.on_finished is not None:
            try:
                self.on_finished(job)
            except Exception:
                log.exception("after the map download")

    async def stop(self) -> None:
        """The engine is shutting down: end a running tool."""
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if self.job is not None:
            self._ended_unstarted(self.job)

    def clean_left_parts(self) -> list[str]:
        """At start: the .part of a catalogue map left by a crash can never be
        used (a cut cannot resume). Not while a download runs by hand (its
        lock is there), never through a link or junction. Answers the names gone."""
        gone: list[str] = []
        if not self.packs.is_dir() or is_reparse(self.packs) or (self.packs / LOCK).exists():
            return gone
        for entry in mapcatalog.ENTRIES:
            part = self.packs / (mapcatalog.file_name(entry["id"]) + ".part")
            try:
                if part.is_file() and not is_reparse(part):
                    part.unlink()
                    gone.append(part.name)
            except OSError as error:
                log.warning("could not delete the left-over %s: %s", part.name, error.strerror)
        return gone + self._throw_asset_parts_away()[0]
