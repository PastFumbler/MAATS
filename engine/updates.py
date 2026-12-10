"""Knowing about updates: is a newer Planeteer - MAATS published on GitHub?

docs/ARCHITECTURE.md, "Installing", "Knowing about updates", and the third
amendment to "Starting". ONE question, about once a day, while the setting
`check_updates` is on (the default):

    GET https://api.github.com/repos/PastFumbler/MAATS/releases/latest

with no key and no cookies. GitHub sees the internet address and
"MAATS/<version> (https://github.com/PastFumbler/MAATS)", nothing else.
That answer never includes drafts or pre-releases. Nothing is downloaded
here: this module says whether a newer version exists, and whether Update
may run for it.

The only text of GitHub's shown in the window is the notes block of the
offered release's body, which our own release workflow writes from
engine/data/whats-new.json: plain text, at most 8 lines of 200 characters,
never as HTML (engine/whatsnew.py, notes_from_release). The release's name
and its page address in the answer are never read.

When: a minute after the start if the last question is over a day old, then
once a day while the app is open; and Settings > About's "Check now", at most
once a minute (counting every question). An answer of "wait" (403 or 429)
is respected; no answer means another try in 6 hours.

Kept in the data folder as update-check.json (live only): when it last
asked, GitHub's ETag (sent back as If-None-Match, with the same Accept
header, so an unchanged answer is a short 304), the newest release seen,
the version the user said "Later" to, and the version whose update did not
start (not offered as Update again).

The one-button update itself (download, check, unpack) is updatejob.py; the
swap is updater.py. This module says whether it may run (an installed copy,
a newer version, not one that failed) and what the window is told about it.

--source fake: a made-up GitHub that has 9.9.9 (with one line of made-up
notes, or the lines POST /api/test/update gave), asked only by "Check now"
(never by itself, so that the window tests see no line they did not ask
for), and nothing is written; Update runs a made-up job that installs
nothing. --source none: nothing is ever asked.
"""

import asyncio
import json
import logging
import math
import os
import re
import threading
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import aiohttp

from . import PROJECT_URL, __version__, updatejob, updater, user_agent
from .install import is_installed, program_folder, version_tuple
from .whatsnew import notes_from_release, offer_notes_ok, release_body

log = logging.getLogger(__name__)

# Where the question goes. Only the tests change it, to a stand-in on 127.0.0.1.
API_URL = "https://api.github.com/repos/PastFumbler/MAATS/releases/latest"
API_HOST = "api.github.com"
API_VERSION = "2022-11-28"
ACCEPT = "application/vnd.github+json"
# The release's page and its zip: built here from the tag, never taken from the answer.
RELEASES = PROJECT_URL + "/releases/"
ZIP_NAME = "MAATS-windows-x64.zip"          # never renamed: every installed copy looks for it
STATE_FILE = "update-check.json"

FIRST_DELAY_SECONDS = 60.0                  # after the start, before the first question
EVERY_SECONDS = 24 * 3600.0                 # then once a day
OFFLINE_SECONDS = 6 * 3600.0                # no answer: try again in 6 hours
WAIT_DEFAULT_SECONDS = 3600.0               # "wait" without saying how long
WAIT_LEAST_SECONDS = 60.0
CHECK_GAP_SECONDS = 60.0                    # Check now: at most once a minute
ASK_SECONDS = 15.0                          # the whole question, redirects included
NAP_MOST_SECONDS = 3600.0                   # the timer looks at the clock at least this often (sleep, clock changes)
MOST_BODY_BYTES = 2 * 1024 * 1024           # a release's JSON is a few kB; generated notes make it more
MOST_REDIRECTS = 3
MOST_ZIP_BYTES = 200 * 1024 * 1024          # a release zip is about 16 MB
FAKE_VERSION = "9.9.9"
FAKE_SECONDS = 0.3
FAKE_NOTES = ["A made-up version, for the tests."]

# The answer's states (CHECK of the contract).
OFF, NEVER, CHECKING = "off", "never", "checking"
NEWEST, AVAILABLE, NONE_YET, WAIT, OFFLINE = "newest", "available", "none", "wait", "offline"
SAVED_RESULTS = (NEWEST, AVAILABLE, NONE_YET, WAIT, OFFLINE)

_TAG = re.compile(r"v([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})")   # plain digits only (\d takes any script's)
_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
_ETAG = re.compile(r'(W/)?"[\x21\x23-\x7e]{1,200}"')

SAID_TOO_SOON = "Checked a moment ago. Try again in {seconds} s."
SAID_NOT_WITH_NONE = "Nothing is asked with --source none."
SAID_NOTHING_NEWER = "There is no newer version to put off."
# The one-button update's refusals (POST /api/update/install).
SAID_DEVELOPER = "This copy was set up from the source: update it with git pull and a rebuild."
SAID_NO_UPDATE = "There is no newer version to install."
SAID_FAILED_BEFORE = ("The update to {version} did not start before. Download it by hand from its page "
                      "and run Install.")
SAID_RUNNING = "An update is already running."
SAID_ASK_MAP = "A map download is running. Updating now stops it; you can start it again afterwards."
SAID_ASK_PLACES = "A place-list download is running. Updating now stops it; you can start it again afterwards."
TIDY_AFTER_SECONDS = 5.0                    # the updater that started this app is still ending
# The ways an update can fail to happen, as result.json names them (updater.py).
NOT_UPDATED_WHY = {updater.NOT_STARTED: "start", updater.BUSY: "busy", updater.NOT_CLOSED: "closed",
                   updater.REFUSED: "refused"}


def zip_address(tag: str) -> str:
    """The one address a release's zip may have: GitHub's download link of that tag."""
    return f"{PROJECT_URL}/releases/download/{tag}/{ZIP_NAME}"


def page_address(tag: str) -> str:
    """The release's page on GitHub, for "What's new"."""
    return f"{RELEASES}tag/{tag}"


def is_newer(version: str | None, than: str | None) -> bool:
    """Strictly newer, X.Y.Z compared as numbers. Anything unreadable is not newer: never a downgrade."""
    mine, theirs = version_tuple(than), version_tuple(version)
    return mine is not None and theirs is not None and theirs > mine


def read_release(body: bytes) -> dict | None:
    """The parts of GitHub's "latest release" answer the app uses, checked; or
    None when it names nothing the app could offer (a tag not of the form
    vX.Y.Z, no MAATS-windows-x64.zip at its one allowed address, a draft or a
    pre-release, or not JSON at all). Its `notes`: the lines between the
    notes markers of its body, as plain text (engine/whatsnew.py), or None."""
    try:
        data = json.loads(body)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("draft") is True or data.get("prerelease") is True:
        return None
    tag = data.get("tag_name")
    found = _TAG.fullmatch(tag) if isinstance(tag, str) else None
    if not found:
        return None
    assets = data.get("assets")
    if not isinstance(assets, list):
        return None
    asset = next((one for one in assets if isinstance(one, dict) and one.get("name") == ZIP_NAME), None)
    if asset is None or asset.get("browser_download_url") != zip_address(tag):
        return None
    size = asset.get("size")
    if not isinstance(size, int) or isinstance(size, bool) or not 0 < size <= MOST_ZIP_BYTES:
        return None
    digest = asset.get("digest")
    version = found.group(1)
    return {"tag": tag, "version": version, "page": page_address(tag), "zip": zip_address(tag),
            "size": size, "digest": digest if isinstance(digest, str) and _DIGEST.fullmatch(digest) else None,
            "notes": notes_from_release(data.get("body"), version)}


def _release_ok(value) -> bool:
    """A release as kept in update-check.json (a hand-edited file must not stop the app). A file
    written before 0.3.24 has no `notes`: read as none."""
    if not isinstance(value, dict):
        return False
    tag = value.get("tag")
    found = _TAG.fullmatch(tag) if isinstance(tag, str) else None
    size = value.get("size")
    digest = value.get("digest")
    return (found is not None and value.get("version") == found.group(1)
            and value.get("page") == page_address(tag) and value.get("zip") == zip_address(tag)
            and isinstance(size, int) and not isinstance(size, bool) and 0 < size <= MOST_ZIP_BYTES
            and (digest is None or (isinstance(digest, str) and _DIGEST.fullmatch(digest) is not None))
            and offer_notes_ok(value.get("notes")))


def _time_ok(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def _address_allowed(address: str, start: str) -> bool:
    """https to api.github.com; or plain http to the same stand-in on this
    PC as the starting address (the tests only)."""
    parts = urlsplit(address)
    if parts.scheme == "https":
        return parts.hostname == API_HOST and parts.port is None
    first = urlsplit(start)
    return (parts.scheme == "http" and parts.hostname == "127.0.0.1" and first.scheme == "http"
            and first.hostname == "127.0.0.1" and parts.port == first.port)


def _words(error: BaseException) -> str:
    """An error for the log: its type only (an aiohttp error's text repeats the headers)."""
    return type(error).__name__


def where_installed(folder: Path) -> str:
    """The program folder as Settings > About names it: under the user's own
    folders by its %NAME% (so the user's name is not in it), else as it is."""
    text = str(folder)
    for name in ("LOCALAPPDATA", "APPDATA", "USERPROFILE"):
        base = os.environ.get(name)
        if base and (text.lower() == base.lower() or text.lower().startswith(base.lower().rstrip("\\") + "\\")):
            return f"%{name}%" + text[len(base.rstrip("\\")):]
    return text


class Answer:
    """What GitHub answered: the status and the few headers that matter, and the body of a 200."""

    def __init__(self, status: int, headers: dict[str, str], body: bytes = b""):
        self.status, self.headers, self.body = status, headers, body


async def ask_github(api: str, etag: str | None, seconds: float = ASK_SECONDS) -> Answer:
    """The one question. No cookies, no key; redirects only to api.github.com
    (a renamed repository answers 301), at most three; a body over 2 MB is
    not read. Raises aiohttp.ClientError, OSError or TimeoutError when there
    is no answer."""
    headers = {"Accept": ACCEPT, "X-GitHub-Api-Version": API_VERSION,
               "User-Agent": user_agent(with_address=True)}
    if etag:
        headers["If-None-Match"] = etag
    address = api
    async with asyncio.timeout(seconds):
        async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar()) as session:
            for _hop in range(MOST_REDIRECTS + 1):
                if not _address_allowed(address, api):
                    raise aiohttp.InvalidURL(address)
                async with session.get(address, headers=headers, allow_redirects=False) as reply:
                    kept = {name: reply.headers[name] for name in
                            ("ETag", "Retry-After", "X-RateLimit-Remaining", "X-RateLimit-Reset", "Location")
                            if name in reply.headers}
                    if reply.status in (301, 302, 307, 308) and "Location" in kept:
                        address = urljoin(address, kept["Location"])
                        continue
                    body = b""
                    if reply.status == 200:
                        body = await reply.content.read(MOST_BODY_BYTES + 1)
                        if len(body) > MOST_BODY_BYTES:
                            raise aiohttp.ClientPayloadError("the answer is too big")
                    return Answer(reply.status, kept, body)
    raise aiohttp.ClientError("too many redirects")


async def ask_fake(api: str, etag: str | None, seconds: float = ASK_SECONDS,
                   notes: list[str] | None = None) -> Answer:
    """--source fake: a made-up GitHub that has 9.9.9, its body written as the
    release workflow writes it (with `notes`, FAKE_NOTES unless given; None:
    a body with no notes). Contacts nothing."""
    await asyncio.sleep(FAKE_SECONDS)
    tag = f"v{FAKE_VERSION}"
    lines = FAKE_NOTES if notes is None else notes
    body = json.dumps({"tag_name": tag, "draft": False, "prerelease": False,
                       "body": release_body(FAKE_VERSION, lines) if lines else "Made-up notes with no markers.",
                       "assets": [{"name": ZIP_NAME, "browser_download_url": zip_address(tag), "size": 16_200_000,
                                   "digest": None}]})
    return Answer(200, {}, body.encode())


class UpdateCheck:
    """The update check of one engine: the timer, Check now, Later, and the
    state the window sees (UPDATE of the contract, `answer()`)."""

    def __init__(self, home: Path, source: str, on: bool, *, installed: bool | None = None,
                 folder: Path | None = None, current: str = __version__, clock=time.time):
        self.home = home
        self.source = source
        self.on = on
        self.current = current
        self.installed = is_installed() if installed is None else installed
        self.folder = (folder or program_folder()) if self.installed else None
        self.clock = clock
        self.api = API_URL
        # --source fake: the made-up release's notes (POST /api/test/update can change them; [] for none).
        self.fake_notes: list[str] = list(FAKE_NOTES)
        self.ask = self._ask_fake if source == "fake" else ask_github
        # Told when the answer changes (the engine sends it to the windows).
        self.on_change = lambda: None
        self.checked_at: float | None = None      # when GitHub last answered with a release (or none)
        self.next_at: float | None = None         # the timer's next question
        self.result: str = NEVER
        self.etag: str | None = None
        self.latest: dict | None = None           # the newest release seen (checked), even when not newer
        self.dismissed: str | None = None         # "Later" was said to this version
        self.failed: str | None = None            # the update to this version did not start: no Update for it
        self.after_update: str | None = None      # this run is the new version, started by its update
        self.not_updated: dict | None = None      # this run follows an update that did not happen: {version, why}
        self.ok_file: Path | None = None          # written once the page has connected (--after-update)
        # The one-button update (updatejob.py): only an installed copy's job ever swaps anything.
        self.jobs = updatejob.UpdateJobs(home, source, self.folder)
        self.jobs.on_change = lambda: self.on_change()
        self.asked_while_off = False              # Check now was pressed while the setting is off
        self._asked_at = -math.inf                # time.monotonic() of the last question
        self._busy = False                        # a question is on its way
        self._checking: asyncio.Task | None = None
        self._timer: asyncio.Task | None = None
        self._wake: asyncio.Event | None = None
        self._load()

    # ------------------------------------------------------------ the file

    @property
    def keeps_file(self) -> bool:
        """Only --source live keeps update-check.json: fake and none write nothing."""
        return self.source == "live"

    def _path(self) -> Path:
        return self.home / STATE_FILE

    def _load(self) -> None:
        if not self.keeps_file:
            return
        try:
            stored = json.loads(self._path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(stored, dict):
            return
        now = self.clock()
        checked = stored.get("checked_at")
        if _time_ok(checked) and checked <= now + 60:
            self.checked_at = float(checked)
        upcoming = stored.get("next_at")
        if _time_ok(upcoming):
            # A clock set back must not hold the next question off for long.
            self.next_at = min(float(upcoming), now + EVERY_SECONDS)
        if _release_ok(stored.get("latest")):
            self.latest = dict(stored["latest"])
        etag = stored.get("etag")
        if isinstance(etag, str) and _ETAG.fullmatch(etag) and self.latest is not None:
            self.etag = etag
        if version_tuple(stored.get("dismissed")) is not None:
            self.dismissed = stored["dismissed"]
        if version_tuple(stored.get("failed")) is not None:
            self.failed = stored["failed"]
        result = stored.get("result")
        if result in SAVED_RESULTS:
            self.result = result
        if self.result in (NEWEST, AVAILABLE):
            # The app may have been updated since: judge the release kept against this version.
            self.result = AVAILABLE if self.latest and is_newer(self.latest["version"], self.current) else NEWEST
        if self.result in (NEWEST, AVAILABLE, NONE_YET) and self.checked_at is None:
            self.result = NEVER

    def _save(self) -> None:
        if not self.keeps_file:
            return
        data = {"checked_at": self.checked_at, "next_at": self.next_at,
                "result": self.result if self.result in SAVED_RESULTS else None,
                "etag": self.etag, "latest": self.latest, "dismissed": self.dismissed, "failed": self.failed}
        path = self._path()
        draft = path.with_suffix(".json.tmp")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            draft.write_text(json.dumps(data, indent=2), encoding="utf-8")
            os.replace(draft, path)
        except OSError as error:
            # The type only: the error names the file's full path, and with it the user's name.
            log.warning("%s could not be written: %s", STATE_FILE, type(error).__name__)
            try:
                draft.unlink()
            except OSError:
                pass

    # ------------------------------------------------------------ what the window sees

    def answer(self) -> dict:
        """UPDATE of the contract."""
        if self._busy:
            check = CHECKING
        elif not self.on and not self.asked_while_off:
            check = OFF
        else:
            check = self.result
        latest = None
        # A newer version once found stays on offer while a new question is on its way (so that
        # the line does not blink), and when the last question got no answer or a "wait": the
        # release is still there. Only GitHub's next real answer replaces it.
        if (check in (AVAILABLE, CHECKING, WAIT, OFFLINE) and self.latest is not None
                and is_newer(self.latest["version"], self.current)):
            # Its notes: plain text from between the markers of the release's text, or None.
            latest = {"version": self.latest["version"], "size": self.latest["size"],
                      "notes": self.latest.get("notes")}
        return {
            "current": self.current,
            "installed": self.installed,
            "folder": where_installed(self.folder) if self.folder is not None else None,
            "on": self.on,
            "check": check,
            "checked_at": self.checked_at,
            # When the timer asks next: only while it runs (on, and --source live).
            "next_at": self.next_at if self.on and self.source == "live" else None,
            "latest": latest,
            "dismissed": self.dismissed,
            # The one-button update.
            "can_update": latest is not None and self.install_problem(latest["version"]) is None,
            "failed": self.failed,
            "job": self.jobs.answer(),
            "after_update": self.after_update,
            "not_updated": self.not_updated,
        }

    async def _ask_fake(self, api: str, etag: str | None, seconds: float = ASK_SECONDS) -> Answer:
        return await ask_fake(api, etag, seconds, notes=self.fake_notes)

    def set_fake_notes(self, lines: list[str]) -> None:
        """--source fake (POST /api/test/update): the made-up release's notes from now on, also for the
        release already found (read back through the markers, as a real one would be)."""
        self.fake_notes = list(lines)
        if self.latest is not None and self.latest["version"] == FAKE_VERSION:
            self.latest = {**self.latest, "notes": notes_from_release(release_body(FAKE_VERSION, lines), FAKE_VERSION)
                           if lines else None}
            self.on_change()

    def release_page(self) -> str | None:
        """The page "What's new" opens: the newest release's, only under the project's releases."""
        if self.latest is None or not self.latest["page"].startswith(RELEASES):
            return None
        return self.latest["page"]

    def dismiss(self, version) -> bool:
        """"Later": the line is hidden until a version newer than this one appears."""
        if self.latest is None or version != self.latest["version"] or not is_newer(version, self.current):
            return False
        if self.dismissed != version:
            self.dismissed = version
            self._save()
            self.on_change()
        return True

    def set_on(self, on: bool) -> None:
        """The setting check_updates changed."""
        if on == self.on:
            return
        self.on = on
        self.asked_while_off = False
        if self._wake is not None:
            self._wake.set()
        self.on_change()

    # ------------------------------------------------------------ the one-button update

    def install_problem(self, version) -> tuple[int, str] | None:
        """Why Update cannot run for this version now (the status and the
        sentence of POST /api/update/install), or None."""
        if self.source == "none":
            return 409, SAID_NOT_WITH_NONE
        if not self.installed:
            # A developer copy never updates itself (with --source fake neither: the window
            # tests make the engine play an installed copy through POST /api/test/update).
            return 403, SAID_DEVELOPER
        if self.jobs.running:
            return 409, SAID_RUNNING
        if (self.latest is None or version != self.latest["version"]
                or not is_newer(version, self.current)):
            return 400, SAID_NO_UPDATE
        if version == self.failed and self.source != "fake":
            return 400, SAID_FAILED_BEFORE.format(version=version)
        return None

    def start_update(self) -> dict:
        """Starts the update to the release on offer (install_problem said yes). Answers JOB."""
        return self.jobs.start(self.latest, self.current).answer()

    def started_after_update(self, ok_file: Path) -> None:
        """run.py --after-update: this run is the new version. Its ok-file is
        written once the page has connected (page_connected); only the one
        file the swap waits for, beside this very program."""
        self.after_update = self.current
        if self.folder is not None and updater.full(ok_file) == updater.full(
                updater.update_folder(self.folder) / updater.OK_FILE):
            self.ok_file = Path(ok_file)
        else:
            log.warning("--after-update names a file that is not this program's; it is not written")

    def page_connected(self) -> None:
        """A page connected to the engine: after an update, the swap is told the new version works."""
        ok, self.ok_file = self.ok_file, None
        if ok is None:
            return
        try:
            ok.write_text(self.current, encoding="utf-8")
            log.info("updated to %s: the page connected", self.current)
        except OSError as error:
            log.warning("the update's ok-file could not be written: %s", type(error).__name__)

    def started_after_failure(self, version: str) -> None:
        """run.py --update-failed: the update to `version` did not happen; this
        run is the old version again. It is not offered as Update again (if
        the new one did not start), and the window says why once."""
        if version_tuple(version) is None:
            return
        result = updatejob.read_result(self.folder) if self.folder is not None else None
        why = NOT_UPDATED_WHY.get(result.get("result")) if result and result.get("version") == version else None
        why = why or "start"
        self.not_updated = {"version": version, "why": why}
        if why == "start":
            self.failed = version
            self._save()
        self.tidy_soon()

    def notes_from_last_swap(self) -> None:
        """At an ordinary start: an update the app closed for but that could not
        be put in place (the app did not end in time) is said once."""
        if self.folder is None:
            return
        result = updatejob.read_result(self.folder)
        if result and result.get("result") == updater.NOT_CLOSED:
            self.not_updated = {"version": result["version"], "why": "closed"}

    def tidy_soon(self) -> None:
        """In an installed copy: what the last update left (the old version, the
        download, the updater's copy) goes, a few seconds from now and in a
        thread, once the updater that may have started this run has ended."""
        if self.folder is None or self.after_update is not None:
            return
        folder = self.folder

        def tidy():
            gone = updatejob.tidy(folder)
            if gone:
                log.info("after the update: removed %s", ", ".join(gone))

        timer = threading.Timer(TIDY_AFTER_SECONDS, tidy)
        timer.daemon = True
        timer.start()

    # ------------------------------------------------------------ asking

    def too_soon(self) -> float | None:
        """Seconds still to wait before Check now may ask, or None."""
        waited = time.monotonic() - self._asked_at
        return CHECK_GAP_SECONDS - waited if waited < CHECK_GAP_SECONDS else None

    async def check_now(self) -> None:
        """Settings > About's "Check now" (the caller has checked too_soon and the source)."""
        if not self.on:
            self.asked_while_off = True
        await self._check()

    async def _check(self) -> None:
        """One question, or the one already on its way."""
        if self._checking is None or self._checking.done():
            self._busy = True
            self._checking = asyncio.get_running_loop().create_task(self._ask_once())
            self.on_change()
        await asyncio.shield(self._checking)

    async def _ask_once(self) -> None:
        self._asked_at = time.monotonic()
        self._busy = True
        try:
            await self._ask_and_settle()
        finally:
            if self._busy:
                self._busy = False
                self.on_change()

    async def _ask_and_settle(self) -> None:
        etag = self.etag if self.latest is not None else None
        try:
            answer = await self.ask(self.api, etag)
        except (aiohttp.ClientError, OSError, TimeoutError, ValueError) as error:
            log.info("update check: GitHub could not be asked: %s", _words(error))
            self._settle(OFFLINE, self.clock() + OFFLINE_SECONDS)
            return
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("update check: unexpected error")
            self._settle(OFFLINE, self.clock() + OFFLINE_SECONDS)
            return
        now = self.clock()
        if answer.status == 200:
            release = read_release(answer.body)
            if release is not None:
                self.latest = release
            else:
                # Nothing this app could use (a release made by hand without the zip, an upload
                # that failed, an odd tag): it offers nothing, and a release found before (still
                # there, with its zip) stays as it was.
                log.info("update check: the newest release offers nothing this app could use")
            etag = answer.headers.get("ETag")
            self.etag = etag if self.latest is not None and isinstance(etag, str) and _ETAG.fullmatch(etag) else None
            self.checked_at = now
            newer = self.latest is not None and is_newer(self.latest["version"], self.current)
            self._settle(AVAILABLE if newer else NEWEST, now + EVERY_SECONDS)
        elif answer.status == 304 and etag is not None:
            # Unchanged since the last answer: what was kept stands.
            self.checked_at = now
            newer = self.latest is not None and is_newer(self.latest["version"], self.current)
            self._settle(AVAILABLE if newer else NEWEST, now + EVERY_SECONDS)
        elif answer.status == 404:
            # No release published yet (or the repository is gone).
            self.latest, self.etag, self.checked_at = None, None, now
            self._settle(NONE_YET, now + EVERY_SECONDS)
        elif answer.status in (403, 429):
            self._settle(WAIT, now + self._wait_seconds(answer.headers, now))
        else:
            log.info("update check: GitHub answered HTTP %d", answer.status)
            self._settle(OFFLINE, now + OFFLINE_SECONDS)

    @staticmethod
    def _wait_seconds(headers: dict[str, str], now: float) -> float:
        """How long GitHub asks us to wait: Retry-After, or until X-RateLimit-Reset."""
        wait = None
        try:
            if "Retry-After" in headers:
                wait = float(headers["Retry-After"])
            elif headers.get("X-RateLimit-Remaining") == "0" and "X-RateLimit-Reset" in headers:
                wait = float(headers["X-RateLimit-Reset"]) - now
        except ValueError:
            wait = None
        if wait is None or not math.isfinite(wait):
            wait = WAIT_DEFAULT_SECONDS
        return min(max(wait, WAIT_LEAST_SECONDS), EVERY_SECONDS)

    def _settle(self, result: str, next_at: float) -> None:
        self.result, self.next_at = result, next_at
        self._busy = False
        log.info("update check: %s%s", result,
                 f" ({self.latest['version']})" if result == AVAILABLE and self.latest else "")
        self._save()
        self.on_change()

    # ------------------------------------------------------------ the timer

    def start(self) -> None:
        """Starts the once-a-day timer (--source live only; fake and none never ask by themselves)."""
        if self.source != "live" or self._timer is not None:
            return
        self._wake = asyncio.Event()
        started = self.clock()
        if self.next_at is None:
            self.next_at = started + FIRST_DELAY_SECONDS      # (not written down: only a question is)
        self._timer = asyncio.get_running_loop().create_task(self._run(started))

    async def stop(self) -> None:
        tasks = [task for task in (self._timer, self._checking) if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._timer = None
        await self.jobs.stop()

    def _due(self, started: float) -> float | None:
        """When the timer asks next, or None while the setting is off."""
        if not self.on:
            return None
        return max(started + FIRST_DELAY_SECONDS, self.next_at or 0.0)

    async def _run(self, started: float) -> None:
        assert self._wake is not None
        while True:
            due = self._due(started)
            nap = None if due is None else min(max(0.0, due - self.clock()), NAP_MOST_SECONDS)
            if nap == 0.0:
                try:
                    await self._check()
                except Exception:
                    log.exception("update check failed")
                    self.next_at = self.clock() + OFFLINE_SECONDS
                continue
            try:
                async with asyncio.timeout(nap):
                    await self._wake.wait()
            except TimeoutError:
                continue
            self._wake.clear()
