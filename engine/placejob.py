"""The "Download place lists" button of the Settings panel (docs/ARCHITECTURE.md,
"Settings panel", "The place-list job").

At most one job at a time. With --source live the engine runs
tools/get_places.py --progress as a child process, exactly the steps of a run
by hand: its own interpreter, the repository as its working folder, the
engine's own environment (so the same data folder), no console window, its
output read line by line. A line "@progress <done> <total> <words>" moves the
progress bar; every other line is the job's latest `line`. Exit code 0 is
done, anything else failed. With --source fake the job is made up and
writes nothing.

A new download is used from the next start: the engine keeps places.sqlite
open, so the tool leaves places-new.sqlite, which the engine moves in when
it starts again.
"""

import asyncio
import logging
import os
import re
import subprocess
import sys
import time
from pathlib import Path

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "get_places.py"
LINE_MOST = 200
STOP_SECONDS = 3.0
FAKE_STEPS = 4
FAKE_GAP_SECONDS = 0.5
FAKE_LINE = "Made-up lists: nothing was downloaded."
_PROGRESS = re.compile(r"^@progress (\d+) (\d+) ?(.*)$")


class PlaceJob:
    """One run of the place-list tool, and what it said."""

    def __init__(self, scrub):
        self.state = "running"
        self.step, self.of = 0, 0
        self.line = ""
        self.gaps = False
        self.started, self.ended = time.time(), None
        self._scrub = scrub

    def hear(self, raw: str) -> None:
        """One line of the tool's output."""
        text = raw.strip()
        if not text:
            return
        found = _PROGRESS.match(text)
        if found:
            self.step, self.of = int(found.group(1)), int(found.group(2))
            text = found.group(3).strip()
            if not text:
                return
        self.line = self._scrub(text)
        if text.startswith("SUCCESS, with gaps"):
            self.gaps = True

    def finish(self, worked: bool) -> None:
        self.state = "done" if worked else "failed"
        if worked and self.of:
            self.step = self.of
        self.ended = time.time()

    def answer(self) -> dict:
        """JOB of the contract."""
        return {"state": self.state, "step": self.step, "of": self.of, "line": self.line,
                "gaps": self.gaps, "started": self.started, "ended": self.ended,
                "restart": self.state == "done"}


class PlaceJobs:
    """Starts the job, holds the last one, ends a running tool on the way out."""

    def __init__(self, home: Path, source: str, redact=str):
        self.home = Path(home)
        self.source = source
        self._redact = redact
        self.base_url: str | None = None        # tests only: a stand-in on 127.0.0.1
        self.job: PlaceJob | None = None
        self._task: asyncio.Task | None = None
        self._process: asyncio.subprocess.Process | None = None

    @property
    def running(self) -> bool:
        return self.job is not None and self.job.state == "running"

    def scrub(self, text: str) -> str:
        """A line of the tool for the page: no full path of the data folder or
        of the user's own folder, at most 200 characters, and redacted."""
        named = "the MAATS_HOME folder" if os.environ.get("MAATS_HOME") else "%LOCALAPPDATA%\\MAATS"
        variants = set()
        for path in (self.home, self.home.resolve() if self.home.exists() else self.home):
            variants.update({str(path), str(path).replace("\\", "/"), path.as_posix()})
        for variant in sorted(variants, key=len, reverse=True):
            if len(variant) > 3:
                text = text.replace(variant, named)
        profile = os.environ.get("USERPROFILE") or os.path.expanduser("~")
        if profile and len(profile) > 3:
            text = text.replace(profile, "%USERPROFILE%").replace(profile.replace("\\", "/"), "%USERPROFILE%")
        text = self._redact(text)
        return text if len(text) <= LINE_MOST else text[:LINE_MOST - 1] + "…"

    def start(self) -> PlaceJob:
        """Start a job now. The caller has checked that none runs and that the source allows one."""
        self.job = PlaceJob(self.scrub)
        if self.source == "fake":
            self.job.of = FAKE_STEPS
        work = self._fake(self.job) if self.source == "fake" else self._run(self.job)
        self._task = asyncio.get_running_loop().create_task(work)
        return self.job

    async def _fake(self, job: PlaceJob) -> None:
        job.of = FAKE_STEPS
        for step in range(FAKE_STEPS):
            job.step, job.line = step, f"Made-up step {step + 1} of {FAKE_STEPS}"
            await asyncio.sleep(FAKE_GAP_SECONDS)
        job.line = FAKE_LINE
        job.finish(True)

    async def _run(self, job: PlaceJob) -> None:
        command = [sys.executable, "-u", str(TOOL), "--progress"]
        if self.base_url:
            command += ["--base-url", self.base_url]
        environment = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"}
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        try:
            self._process = await asyncio.create_subprocess_exec(
                *command, cwd=str(ROOT), env=environment, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, creationflags=flags)
        except (OSError, ValueError, NotImplementedError) as error:
            log.warning("the place-list tool could not be started: %s", type(error).__name__)
            job.line = "FAILED: the place-list tool could not be started."
            job.finish(False)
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
            job.line = "FAILED: stopped when Planeteer - MAATS closed."
            job.finish(False)
            raise
        except Exception as error:
            # Say, a line longer than the reader takes (64 kB): the job must
            # never stay "running" for good, nor the tool run on unread.
            log.warning("the place-list tool's output could not be read: %s", type(error).__name__)
            await self._end(process)
            job.line = "FAILED: the place-list tool stopped."
            job.finish(False)
            return
        finally:
            self._process = None
        if code != 0 and not job.line.startswith("FAILED"):
            job.line = job.line or "FAILED: the place-list tool stopped."
        job.finish(code == 0)
        log.info("place-list download %s", job.state)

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

    async def stop(self) -> None:
        """The engine is shutting down: end a running tool."""
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
