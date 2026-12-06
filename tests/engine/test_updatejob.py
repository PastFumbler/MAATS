"""The one-button update's download, checks and unpack (engine/updatejob.py),
and its route (POST /api/update/install).

GitHub's download host is played by a stand-in on 127.0.0.1 that serves
made-up release zips: nothing here leaves this PC. The program folder is a
scratch folder (never the real Programs folder), the updater is never really
started (the launch is written down instead) and the app is never closed."""

import asyncio
import errno
import hashlib
import json
import os
import subprocess
import sys
import time
import types
import zipfile
from pathlib import Path

import pytest
from aiohttp import web

import run
from engine import PROJECT_URL, mapcatalog, updatejob, updater
from engine.updatejob import UpdateJobs, address_allowed, member_path, read_sums, unpack

TAG, VERSION = "v0.2.1", "0.2.1"
TOP = updatejob.TOP
UPDATER = Path(updater.__file__).read_bytes()
REPO = Path(__file__).resolve().parents[2]
RELEASED_0_2_3 = "2c8dcba"          # the commit of v0.2.3, the last release named "Planitir - MAATS"


def members(version: str = VERSION) -> list[tuple[str, bytes]]:
    """The files of a made-up release zip, in its one top folder."""
    return [(f"{TOP}/release.json", json.dumps({"version": version}).encode()),
            (f"{TOP}/runtime/python.exe", b"stand-in"),
            (f"{TOP}/runtime/pythonw.exe", b"stand-in"),
            (f"{TOP}/runtime/Planeteer-MAATS.exe", b"stand-in"),
            (f"{TOP}/runtime/python314._pth", b"python314.zip\n.\nLib\\site-packages\n..\\app\nimport site\n"),
            (f"{TOP}/runtime/Lib/site-packages/aiohttp/__init__.py", b"# a package\n"),
            (f"{TOP}/app/run.py", b"# stand-in\n"),
            (f"{TOP}/app/engine/__init__.py", b"# stand-in\n"),
            (f"{TOP}/app/engine/updater.py", UPDATER)]


def make_zip(path: Path, entries=None, links=()) -> bytes:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries if entries is not None else members():
            archive.writestr(name, data)
        for name in links:
            info = zipfile.ZipInfo(name)
            info.external_attr = 0o120777 << 16                  # a symbolic link, as Unix zip tools write it
            archive.writestr(info, "../../somewhere")
    return path.read_bytes()


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class StandInReleases:
    """Serves /PastFumbler/MAATS/releases/download/<tag>/<name>, as told."""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.asked: list[str] = []
        self.redirect = None               # name -> where GitHub's link sends the browser on
        self.cut = False                   # says the whole length, then hangs up halfway
        self.no_length = False             # sends without Content-Length
        self.busy = False                  # answers 503, as GitHub does when it is busy
        self.slow = 0.0                    # seconds before each answer
        self.headers: list[dict] = []

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/PastFumbler/MAATS/releases/download/{tag}/{name}", self._link)
        app.router.add_get("/assets/{name}", self._asset)
        return app

    async def _link(self, request: web.Request) -> web.StreamResponse:
        self.asked.append(request.path)
        self.headers.append(dict(request.headers))
        if self.slow:
            await asyncio.sleep(self.slow)
        if self.busy:
            raise web.HTTPServiceUnavailable()
        if request.match_info["tag"] != TAG:
            raise web.HTTPNotFound()
        if self.redirect is not None:
            raise web.HTTPFound(self.redirect(request.match_info["name"]))
        return await self._serve(request, request.match_info["name"])

    async def _asset(self, request: web.Request) -> web.StreamResponse:
        self.asked.append(request.path)
        return await self._serve(request, request.match_info["name"])

    async def _serve(self, request: web.Request, name: str) -> web.StreamResponse:
        if name not in self.files:
            raise web.HTTPNotFound()
        data = self.files[name]
        reply = web.StreamResponse()
        if not self.no_length:
            reply.content_length = len(data)
        await reply.prepare(request)
        if self.cut and name == updatejob.ZIP_NAME:
            await reply.write(data[: len(data) // 2])
            request.transport.close()
            return reply
        await reply.write(data)
        await reply.write_eof()
        return reply


@pytest.fixture
async def github(aiohttp_server):
    stand_in = StandInReleases()
    stand_in.server = await aiohttp_server(stand_in.app())
    stand_in.base = f"http://127.0.0.1:{stand_in.server.port}/PastFumbler/MAATS"
    return stand_in


class Setup:
    """An installed 0.2.0 in a scratch Programs folder, and an update job pointed at the stand-in."""

    def __init__(self, tmp_path: Path, home: Path, github: StandInReleases):
        self.program = tmp_path / "Programs" / "Planeteer-MAATS"
        (self.program / "runtime").mkdir(parents=True)
        (self.program / "release.json").write_text(json.dumps({"version": "0.2.0"}), encoding="utf-8")
        self.temp = tmp_path / "temp"
        self.temp.mkdir()
        self.github = github
        self.jobs = UpdateJobs(home, "live", self.program)
        self.jobs.base = github.base
        self.jobs.temp = self.temp
        self.launched: list[tuple[list[str], Path]] = []
        self.quits = 0
        self.jobs.launch = lambda command, folder: self.launched.append((command, Path(folder)))

        def quit_app():
            self.quits += 1

        self.jobs.quit = quit_app
        self.zip_path = tmp_path / "made" / updatejob.ZIP_NAME
        self.zip_path.parent.mkdir()

    def publish(self, entries=None, links=(), sums: str | None = None) -> dict:
        """Puts a made-up release on the stand-in; answers the release as the update check keeps it."""
        data = make_zip(self.zip_path, entries, links)
        self.github.files[updatejob.ZIP_NAME] = data
        self.github.files[updatejob.SUMS_NAME] = (sums if sums is not None
                                                  else f"{sha(data)}  {updatejob.ZIP_NAME}\n").encode()
        return {"tag": TAG, "version": VERSION, "size": len(data), "digest": f"sha256:{sha(data)}",
                "page": f"{PROJECT_URL}/releases/tag/{TAG}", "zip": f"{PROJECT_URL}/releases/download/{TAG}/x"}

    async def run(self, release: dict) -> dict:
        """The job until it stops, or until it closes the app for the swap (the app, and this
        job with it, would end there: the job is then ended as the app's closing does)."""
        job = self.jobs.start(release, "0.2.0")
        task = self.jobs._task
        deadline = time.monotonic() + 20
        while not task.done() and self.quits == 0:
            assert time.monotonic() < deadline, "the job neither stopped nor closed the app"
            await asyncio.sleep(0.01)
        answer = job.answer()
        if not task.done():
            await self.end_app()
        return answer

    async def end_app(self) -> None:
        """What the app's end does to the job: it stops, and Windows lets go of its lock."""
        await self.jobs.stop()
        self.jobs.closing = False
        self.jobs._release()

    @property
    def new(self) -> Path:
        return updater.aside(self.program, ".new")

    @property
    def work(self) -> Path:
        return updater.update_folder(self.program)

    def nothing_left(self) -> bool:
        return not self.new.exists() and not self.work.exists() and list(self.temp.iterdir()) == []


@pytest.fixture(autouse=True)
def scratch_temp(tmp_path, monkeypatch):
    """%TEMP% as the tidy-up sees it: a scratch folder (never this PC's own)."""
    temp = tmp_path / "system-temp"
    temp.mkdir()
    monkeypatch.setattr(updatejob.tempfile, "gettempdir", lambda: str(temp))
    return temp


@pytest.fixture
async def setup(tmp_path, home, github, monkeypatch):
    monkeypatch.setattr(updatejob, "QUIT_AFTER_SECONDS", 0.0)
    made = Setup(tmp_path, home, github)
    yield made
    await made.end_app()


# ---------------------------------------------------------------- the addresses

def test_only_githubs_own_hosts_over_https_are_allowed():
    start = f"{PROJECT_URL}/releases/download/{TAG}/{updatejob.ZIP_NAME}"
    assert address_allowed(start, start)
    assert address_allowed("https://release-assets.githubusercontent.com/github-production-release-asset/1?x=1", start)
    assert address_allowed("https://objects.githubusercontent.com/github-production-release-asset-2e65be/1", start)
    for refused in ("http://release-assets.githubusercontent.com/x",          # plain http
                    "https://evil.example/MAATS-windows-x64.zip",            # another host
                    "https://github.com.evil.example/x",
                    "https://release-assets.githubusercontent.com:8443/x",   # another port
                    "https://user:secret@github.com/x",                      # a user in the address
                    "ftp://github.com/x", "file:///C:/Windows/notepad.exe"):
        assert not address_allowed(refused, start), refused
    # The tests' stand-in: plain http, but only to the same port on this PC.
    local = "http://127.0.0.1:5000/PastFumbler/MAATS/releases/download/v0.2.1/x"
    assert address_allowed("http://127.0.0.1:5000/assets/x", local)
    assert not address_allowed("http://127.0.0.1:5001/assets/x", local)
    assert not address_allowed("http://localhost:5000/assets/x", local)
    assert not address_allowed("http://127.0.0.1:5000/x", start)              # a GitHub start never goes to plain http
    assert updatejob.base_allowed(PROJECT_URL) and not updatejob.base_allowed("https://evil.example/PastFumbler/MAATS")


def test_sha256sums_gives_one_checksum_for_the_zip():
    digest = "ab" * 32
    assert read_sums(f"{digest}  MAATS-windows-x64.zip\n") == digest
    assert read_sums(f"{digest.upper()} *MAATS-windows-x64.zip\r\n") == digest       # binary mark, Windows ends
    assert read_sums(f"{'cd' * 32}  other.zip\n") is None
    assert read_sums(f"{digest}  MAATS-windows-x64.zip\n{'cd' * 32}  MAATS-windows-x64.zip\n") is None
    assert read_sums("not a checksum file") is None


def test_unsafe_member_names_are_refused():
    assert member_path(f"{TOP}/app/run.py").parts == ("app", "run.py")
    for name in ("../evil.txt", f"{TOP}/../evil.txt", "/etc/passwd", f"/{TOP}/x", "C:/Windows/x",
                 f"{TOP}/C:/x", f"{TOP}\\..\\x", f"{TOP}/app/run.py:stream", f"{TOP}/a./x", f"{TOP}/a /x",
                 "Other/app/run.py", f"{TOP}/./x", f"{TOP}//x", f"{TOP}/x\x01",
                 # Names Windows takes as a device, with any ending and in any case.
                 f"{TOP}/app/CON", f"{TOP}/app/com1", f"{TOP}/app/con.txt", f"{TOP}/Aux/x.py", f"{TOP}/app/LPT9.log",
                 f"{TOP}/app/nul", f"{TOP}/app/PRN.tar.gz", f"{TOP}/app/COM¹"):
        with pytest.raises(updatejob.Stop):
            member_path(name)
    # Names that only begin like one are plain files.
    for name in ("console.py", "common.txt", "connect", "auxiliary.json", "nullable.py", "com10", "lpt"):
        assert member_path(f"{TOP}/app/{name}").name == name


# ---------------------------------------------------------------- the rename: either name, and 0.2.x's checks

def released_updatejob(commit: str = RELEASED_0_2_3) -> types.ModuleType:
    """engine/updatejob.py as that release shipped it, its checks untouched, with
    that release's updater.py beside it (only the package imports are pointed at
    this copy's engine for what the checks do not use)."""
    def show(path: str) -> str:
        try:
            return subprocess.run(["git", "-C", str(REPO), "show", f"{commit}:{path}"], capture_output=True,
                                  check=True, encoding="utf-8").stdout
        except (OSError, subprocess.CalledProcessError):
            pytest.skip(f"the code of {commit} is not in this clone")

    old_updater = types.ModuleType("released_updater")
    old_updater.__file__ = str(REPO / "released" / "updater.py")
    exec(compile(show("engine/updater.py"), "released/updater.py", "exec"), old_updater.__dict__)
    source = show("engine/updatejob.py")
    for package, plain in (("from . import PROJECT_URL, user_agent", "from engine import PROJECT_URL, user_agent"),
                           ("from . import updater\n", "\n"),
                           ("from .install import version_tuple", "from engine.install import version_tuple")):
        assert source.count(package) == 1, package
        source = source.replace(package, plain)
    module = types.ModuleType("released_updatejob")
    module.__dict__["updater"] = old_updater
    exec(compile(source, "released/updatejob.py", "exec"), module.__dict__)
    return module


def members_as_0_3_0(version: str = "0.3.0") -> list[tuple[str, bytes]]:
    """A release zip laid out as tools/make_release.py lays out 0.3.0: the top folder and
    the program under their names from before the rename, and the new names beside."""
    sys.path.insert(0, str(REPO / "tools"))
    try:
        import make_release
    finally:
        sys.path.remove(str(REPO / "tools"))
    top = make_release.TOP
    entries = [(f"{top}/{name.split('/', 1)[1]}", data) for name, data in members(version)]
    return entries + [(f"{top}/runtime/{make_release.FORMER_EXE_NAME}", b"stand-in"),
                      (f"{top}/app/planeteer.ico", b"\0\0\1\0"),
                      (f"{top}/app/{make_release.FORMER_ICON_NAME}", b"\0\0\1\0")]


def test_a_zip_laid_out_as_0_3_0_passes_the_checks_of_0_2_3(tmp_path):
    """The update is checked by the version already installed: a 0.2.3 must take
    0.3.0's zip, or no copy installed before the rename could ever update."""
    old = released_updatejob()
    # What 0.2.3 asks of a release (read from its own code, not copied here).
    assert old.TOP == "Planitir-MAATS" and "runtime/Planitir-MAATS.exe" in old.NEEDED
    archive = tmp_path / "MAATS-windows-x64.zip"
    make_zip(archive, members_as_0_3_0())
    assert old.unpack(archive, tmp_path / "by-0.2.3", "0.3.0") == len(members_as_0_3_0())
    for name in old.NEEDED:
        assert (tmp_path / "by-0.2.3").joinpath(*name.split("/")).is_file()
    # And this version takes it too.
    assert unpack(archive, tmp_path / "by-this", "0.3.0") == len(members_as_0_3_0())
    # A zip under the new top folder alone would be refused by 0.2.3: hence the old name, for now.
    renamed = tmp_path / "renamed.zip"
    make_zip(renamed, members("0.3.0"))
    with pytest.raises(old.Stop):
        old.unpack(renamed, tmp_path / "renamed-by-0.2.3", "0.3.0")


@pytest.mark.parametrize("top", updatejob.TOPS)
@pytest.mark.parametrize("program", ["Planeteer-MAATS.exe", "Planitir-MAATS.exe"])
def test_this_version_takes_either_top_folder_and_either_program_name(tmp_path, top, program):
    """So that a later release can drop the names from before the rename."""
    entries = [(f"{top}/{name.split('/', 1)[1]}", data) for name, data in members()
               if not name.endswith("/Planeteer-MAATS.exe")] + [(f"{top}/runtime/{program}", b"stand-in")]
    archive = tmp_path / "release.zip"
    make_zip(archive, entries)
    assert unpack(archive, tmp_path / "new", VERSION) == len(entries)
    assert (tmp_path / "new" / "runtime" / program).is_file()


def test_a_zip_without_the_program_under_either_name_or_with_two_top_folders_is_refused(tmp_path):
    archive = tmp_path / "release.zip"
    make_zip(archive, [entry for entry in members() if not entry[0].endswith("/Planeteer-MAATS.exe")])
    with pytest.raises(updatejob.Stop, match="not a whole copy"):
        unpack(archive, tmp_path / "a", VERSION)
    other = "Planitir-MAATS" if TOP == "Planeteer-MAATS" else "Planeteer-MAATS"
    make_zip(archive, [*members(), (f"{other}/app/extra.py", b"x")])
    with pytest.raises(updatejob.Stop):
        unpack(archive, tmp_path / "b", VERSION)
    assert not (tmp_path / "b").exists()


# ---------------------------------------------------------------- the job, end to end

async def test_a_good_release_is_downloaded_checked_unpacked_and_handed_to_the_swap(setup, github, home):
    release = setup.publish()
    github.redirect = lambda name: f"/assets/{name}"                 # GitHub's link sends the browser on
    seen = []
    setup.jobs.on_change = lambda: seen.append(setup.jobs.answer()["step"])
    answer = await setup.run(release)
    assert answer["state"] == "running" and answer["step"] == "Restarting"
    assert answer["line"] == "Restarting on 0.2.1…" and answer["done"] == answer["total"] == release["size"]
    for step in ("Checking the disk", "Downloading", "Checking the download", "Unpacking", "Restarting"):
        assert step in seen, step
    assert updater.read_version(setup.new) == "0.2.1"
    assert (setup.new / "app" / "engine" / "updater.py").read_bytes() == UPDATER
    assert setup.quits == 1
    [(command, folder)] = setup.launched
    assert folder.parent == setup.temp and folder.name.startswith("maats-updater-")
    assert command[:3] == [str(folder / "runtime" / "pythonw.exe"), "-I", str(folder / "updater.py")]
    assert command[3:] == ["swap", "--program", str(setup.program), "--new", str(setup.new), "--data", str(home),
                           "--version", "0.2.1", "--from-version", "0.2.0", "--wait-pid", str(os.getpid()),
                           "--restart"]
    # The copy of the small Python leaves its packages behind; the updater is the NEW version's.
    assert (folder / "runtime" / "pythonw.exe").is_file() and (folder / "updater.py").read_bytes() == UPDATER
    assert not (folder / "runtime" / "Lib" / "site-packages").exists()
    # Only the two files, from their one address, then GitHub's download host; no cookie, the app's name.
    assert github.asked == [f"/PastFumbler/MAATS/releases/download/{TAG}/SHA256SUMS.txt", "/assets/SHA256SUMS.txt",
                            f"/PastFumbler/MAATS/releases/download/{TAG}/MAATS-windows-x64.zip",
                            "/assets/MAATS-windows-x64.zip"]
    headers = {name.lower(): value for name, value in github.headers[0].items()}
    assert headers["user-agent"].startswith("MAATS/") and "cookie" not in headers
    assert not (home / "packs" / updatejob.ZIP_NAME).exists()          # never into the data folder


async def test_a_release_without_githubs_digest_is_still_accepted(setup):
    release = setup.publish()
    release["digest"] = None
    assert (await setup.run(release))["step"] == "Restarting" and setup.launched


async def test_a_download_that_does_not_match_sha256sums_is_refused(setup):
    release = setup.publish(sums=f"{'00' * 32}  {updatejob.ZIP_NAME}\n")
    answer = await setup.run(release)
    assert answer["state"] == "failed"
    assert answer["line"] == NOT_PUBLISHED
    assert setup.launched == [] and setup.quits == 0 and setup.nothing_left()


NOT_PUBLISHED = ("The update stopped: the download is not the file that was published (it may have been damaged "
                 "on the way). Try again later. Nothing was changed.")


async def test_a_download_that_does_not_match_githubs_digest_is_refused(setup):
    release = setup.publish()
    release["digest"] = "sha256:" + "00" * 32
    answer = await setup.run(release)
    assert answer["line"] == NOT_PUBLISHED
    assert setup.launched == [] and setup.nothing_left()


async def test_a_release_without_a_checksum_line_or_a_busy_github_is_said_in_plain_words(setup, github):
    release = setup.publish(sums="nothing useful\n")
    answer = await setup.run(release)
    assert answer["line"] == ("The update stopped: the release on GitHub has no checksum for the download, so it "
                              "cannot be checked. Nothing was changed.")
    assert setup.nothing_left()
    github.busy = True
    answer = await setup.run(setup.publish())
    assert answer["line"] == ("The update stopped: GitHub did not hand out the download (it may be busy). "
                              "Try again later. Nothing was changed.")
    assert "503" not in answer["line"] and setup.nothing_left()


class _FullDisk:
    """A file that takes no bytes: the disk is full (as Windows says it, error 112)."""

    def __init__(self):
        self.closed = False

    def write(self, data):
        error = OSError(errno.ENOSPC, "There is not enough space on the disk")
        error.winerror = 112
        raise error

    def close(self):
        self.closed = True


async def test_a_full_disk_while_downloading_or_unpacking_is_said_as_such(setup, monkeypatch):
    real_open, downloading_fills = open, [True]

    def opened(path, mode="r", *args, **options):
        if downloading_fills[0] and str(path).endswith(updatejob.ZIP_NAME) and "w" in mode:
            return _FullDisk()
        return real_open(path, mode, *args, **options)

    monkeypatch.setattr(updatejob, "open", opened, raising=False)
    answer = await setup.run(setup.publish())
    assert answer["line"] == "The update stopped: there is not enough free disk space. Nothing was changed."
    assert setup.launched == [] and setup.nothing_left()
    downloading_fills[0] = False

    def full(source, out, length=0):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(updatejob.shutil, "copyfileobj", full)
    answer = await setup.run(setup.publish())
    assert answer["line"] == "The update stopped: there is not enough free disk space. Nothing was changed."
    assert setup.launched == [] and setup.nothing_left()


def test_a_zip_that_cannot_be_written_here_is_said_in_plain_words(tmp_path):
    # A file where the zip has a folder of the same name: Windows refuses the second.
    archive = tmp_path / "a.zip"
    make_zip(archive, [*members(), (f"{TOP}/app/thing", b"x"), (f"{TOP}/app/thing/inside.txt", b"y")])
    with pytest.raises(updatejob.Stop) as stopped:
        unpack(archive, tmp_path / "new", VERSION)
    assert str(stopped.value) == "the download could not be unpacked."
    # A name too long for this PC.
    make_zip(archive, [*members(), (f"{TOP}/app/" + "a" * 300, b"x")])
    with pytest.raises(updatejob.Stop) as stopped:
        unpack(archive, tmp_path / "new2", VERSION)
    assert str(stopped.value) == "the download could not be unpacked."


@pytest.mark.parametrize("length", [True, False])
async def test_a_download_bigger_than_github_said_stops(setup, github, length):
    release = setup.publish()
    release["size"] -= 100
    github.no_length = not length
    answer = await setup.run(release)
    assert answer["line"] == "The update stopped: the download is bigger than GitHub said. Nothing was changed."
    assert setup.launched == [] and setup.nothing_left()


async def test_a_cut_download_is_refused(setup, github):
    release = setup.publish()
    github.cut = True
    answer = await setup.run(release)
    assert answer["state"] == "failed"
    assert answer["line"] == ("The update stopped: the download did not arrive whole (no internet, or it was cut). "
                              "Nothing was changed.")
    assert setup.launched == [] and setup.nothing_left()


async def test_a_short_download_without_a_length_is_refused(setup, github):
    release = setup.publish()
    release["size"] += 100
    github.no_length = True
    answer = await setup.run(release)
    assert answer["line"] == "The update stopped: the download was cut short. Nothing was changed."


async def test_a_redirect_to_another_host_is_refused(setup, github):
    release = setup.publish()
    github.redirect = lambda name: f"http://127.0.0.1:{github.server.port + 1}/assets/{name}"
    answer = await setup.run(release)
    assert answer["line"] == "The update stopped: GitHub sent the download somewhere else. Nothing was changed."
    assert len(github.asked) == 1 and setup.nothing_left()


async def test_a_start_address_other_than_the_projects_is_refused(setup, github):
    release = setup.publish()
    setup.jobs.base = "https://evil.example/PastFumbler/MAATS"
    answer = await setup.run(release)
    assert answer["line"] == "This copy cannot update itself. Nothing was changed."
    assert github.asked == [] and setup.nothing_left()


async def test_too_little_disk_space_stops_before_anything_is_downloaded(setup, github):
    release = setup.publish()
    setup.jobs.free_space = lambda folder: release["size"] * 3
    answer = await setup.run(release)
    assert answer["line"].startswith("The update stopped: there is not enough free disk space (it needs ")
    assert github.asked == [] and setup.nothing_left()


UNSAFE = {
    "dot-dot": [*members(), (f"{TOP}/../evil.txt", b"x")],
    "absolute": [*members(), ("/evil.txt", b"x")],
    "drive": [*members(), ("C:/evil.txt", b"x")],
    "other top": [*members(), ("Elsewhere/evil.txt", b"x")],
    "twice": [*members(), (f"{TOP}/APP/run.py", b"x")],
    "other version": members("0.2.9"),
    "not whole": [entry for entry in members() if not entry[0].endswith("updater.py")],
}


@pytest.mark.parametrize("kind", list(UNSAFE))
async def test_unsafe_or_wrong_zips_are_refused_and_nothing_is_written_outside(setup, tmp_path, kind):
    release = setup.publish(UNSAFE[kind])
    answer = await setup.run(release)
    assert answer["state"] == "failed", kind
    assert answer["line"].startswith("The update stopped: ") and answer["line"].endswith(" Nothing was changed.")
    assert setup.launched == [] and setup.nothing_left()
    assert not (tmp_path / "evil.txt").exists() and not (tmp_path / "Programs" / "evil.txt").exists()
    assert updater.read_version(setup.program) == "0.2.0"


async def test_a_link_in_the_zip_is_refused(setup):
    release = setup.publish(links=[f"{TOP}/app/link"])
    answer = await setup.run(release)
    assert answer["line"] == ("The update stopped: the download does not look like a release of Planeteer - MAATS. "
                              "Nothing was changed.")


async def test_a_zip_that_unpacks_to_too_much_is_refused(setup, monkeypatch):
    monkeypatch.setattr(updatejob, "MOST_UNPACKED_BYTES", 10_000)
    release = setup.publish([*members(), (f"{TOP}/app/big.bin", b"\0" * 50_000)])
    answer = await setup.run(release)
    assert answer["line"] == ("The update stopped: the download unpacks to far more than a release does. "
                              "Nothing was changed.")


def test_unpack_checks_every_member_before_writing_any(tmp_path):
    archive = tmp_path / "a.zip"
    make_zip(archive, [*members(), (f"{TOP}/../late-evil.txt", b"x")])
    with pytest.raises(updatejob.Stop):
        unpack(archive, tmp_path / "new", VERSION)
    assert not (tmp_path / "new").exists() and not (tmp_path / "late-evil.txt").exists()


# ---------------------------------------------------------------- one update at a time; an app that stays open

OTHER_WINDOW = ("The update stopped: another Planeteer - MAATS window is already updating. Close this one. "
                "Nothing was changed.")


async def test_a_second_window_is_refused_and_never_touches_the_first_ones_folders(setup):
    release = setup.publish()
    # Another app (window) holds the lock: it is preparing an update into these folders.
    theirs = updater.take_lock(setup.program)
    assert theirs is not None
    setup.new.mkdir()
    (setup.new / "theirs.txt").write_text("unpacking", encoding="utf-8")
    (setup.work / updatejob.ZIP_NAME).write_bytes(b"their download")
    try:
        answer = await setup.run(release)
        assert answer["state"] == "failed" and answer["line"] == OTHER_WINDOW
        assert (setup.new / "theirs.txt").is_file() and (setup.work / updatejob.ZIP_NAME).is_file()
        assert setup.github.asked == [] and setup.launched == []
        assert updatejob.tidy(setup.program, seconds=1) == []           # nothing is tidied meanwhile either
        assert (setup.new / "theirs.txt").is_file()
    finally:
        updater.release_lock(theirs)
    # Once it has let go, this window may update (and clears what is left).
    answer = await setup.run(release)
    assert answer["step"] == "Restarting" and len(setup.launched) == 1
    assert not (setup.new / "theirs.txt").exists() and updater.read_version(setup.new) == "0.2.1"


async def test_two_windows_pressing_update_at_once_one_updates_the_other_is_told(setup, home, github):
    release = setup.publish()
    github.slow = 0.2
    other = UpdateJobs(home, "live", setup.program)
    other.base, other.temp = setup.jobs.base, setup.temp
    other_launched, other_quits = [], []
    other.launch = lambda command, folder: other_launched.append(command)
    other.quit = lambda: other_quits.append(1)
    first = setup.jobs.start(release, "0.2.0")
    second = other.start(release, "0.2.0")
    deadline = time.monotonic() + 20
    while not (setup.quits or other_quits) or (first.state == "running" and second.state == "running"):
        assert time.monotonic() < deadline
        await asyncio.sleep(0.01)
    try:
        answers = sorted([first.answer()["line"], second.answer()["line"]])
        assert answers == sorted([OTHER_WINDOW, "Restarting on 0.2.1…"]), answers
        assert len(setup.launched) + len(other_launched) == 1
        assert updater.read_version(setup.new) == "0.2.1"                # the winner's copy is whole
    finally:
        await other.stop()
        other.closing = False
        other._release()


async def test_an_app_that_does_not_close_asks_to_be_closed_then_lets_update_be_tried_again(setup, monkeypatch):
    monkeypatch.setattr(updatejob, "STUCK_SECONDS", 0.3)
    monkeypatch.setattr(updatejob, "GIVE_UP_SECONDS", 1.0)
    release = setup.publish()
    job = setup.jobs.start(release, "0.2.0")
    seen = []
    setup.jobs.on_change = lambda: seen.append(job.line)
    deadline = time.monotonic() + 20
    while setup.quits == 0:
        assert time.monotonic() < deadline
        await asyncio.sleep(0.01)
    assert setup.jobs.closing is True                                    # run.py ends the process when it can
    while job.line == "Restarting on 0.2.1…":
        assert time.monotonic() < deadline
        await asyncio.sleep(0.01)
    assert job.state == "running"
    assert job.line == "Planeteer - MAATS did not close by itself. Close it to finish the update to 0.2.1."
    # The swap gave up waiting (as updater.py does after 60 s) and said so.
    updater.write_result(setup.program, result=updater.NOT_CLOSED, version="0.2.1", helper=None)
    await asyncio.wait_for(setup.jobs._task, 10)
    assert job.state == "failed" and job.line == ("The update to 0.2.1 was not put in place: Planeteer - MAATS did "
                                                   "not close in time. Nothing was changed. You can try again.")
    assert not setup.jobs.running and setup.jobs.closing is False
    assert not setup.new.exists() and not setup.work.exists()             # what the swap left is gone
    assert updater.lock_is_free(setup.program)                             # Update may be pressed again
    assert "Planeteer - MAATS did not close by itself. Close it to finish the update to 0.2.1." in seen


def test_the_process_ends_at_once_after_closing_for_the_update(monkeypatch):
    ended = []
    monkeypatch.setattr(run.os, "_exit", ended.append)
    monkeypatch.setattr(run.logging, "shutdown", lambda: None)
    app = types.SimpleNamespace(updates=types.SimpleNamespace(jobs=types.SimpleNamespace(closing=False)))
    assert run.ended(app, 0) == 0 and ended == []                         # an ordinary close: as before
    app.updates.jobs.closing = True
    run.ended(app, 0)
    assert ended == [0]


# ---------------------------------------------------------------- after the update, at the next start

def test_tidy_removes_only_what_the_update_left(tmp_path, monkeypatch):
    program = tmp_path / "Programs" / "Planeteer-MAATS"
    program.mkdir(parents=True)
    (program / "release.json").write_text('{"version": "0.2.1"}', encoding="utf-8")
    old = updater.aside(program, ".old")
    old.mkdir()
    temp = tmp_path / "temp"
    helper = temp / "maats-updater-abc"
    helper.mkdir(parents=True)
    stranger = tmp_path / "maats-updater-elsewhere"                        # not in the temp folder: left alone
    stranger.mkdir()
    monkeypatch.setattr(updatejob.tempfile, "gettempdir", lambda: str(temp))
    updater.write_result(program, result="ok", version="0.2.1", helper=str(helper))
    assert updatejob.read_result(program)["result"] == "ok"
    assert sorted(updatejob.tidy(program, seconds=1)) == sorted(
        ["Planeteer-MAATS.old", "maats-updater-abc", "Planeteer-MAATS.update"])
    assert program.is_dir() and stranger.is_dir()
    updater.write_result(program, result="ok", version="0.2.1", helper=str(stranger))
    updatejob.tidy(program, seconds=1)
    assert stranger.is_dir()


def test_tidy_also_clears_what_a_cut_off_swap_left_once_it_is_old(tmp_path, scratch_temp):
    """A swap stopped mid-way (the PC switched off) writes no result.json: what it left
    goes once it is clearly not in use (a .new or .ready an hour old, an updater's copy
    in %TEMP% a day old); a fresh one may be a swap under way, and stays."""
    program = tmp_path / "Programs" / "Planeteer-MAATS"
    program.mkdir(parents=True)
    hour_ago, day_ago = time.time() - 2 * 3600, time.time() - 2 * 86400

    def made(path: Path, when: float | None = None) -> Path:
        path.mkdir(parents=True)
        (path / "file.txt").write_text("x", encoding="utf-8")
        if when is not None:
            os.utime(path, (when, when))
        return path

    new, ready = made(updater.aside(program, ".new"), hour_ago), made(updater.aside(program, ".ready"), hour_ago)
    old_helper = made(scratch_temp / "maats-updater-old", day_ago)
    fresh_helper = made(scratch_temp / "maats-updater-fresh")
    other = made(scratch_temp / "something-else", day_ago)
    assert sorted(updatejob.tidy(program, seconds=1)) == ["Planeteer-MAATS.new", "Planeteer-MAATS.ready",
                                                          "maats-updater-old"]
    assert not new.exists() and not ready.exists() and fresh_helper.is_dir() and other.is_dir()
    # Fresh ones (a swap may be under way right now) stay.
    fresh_new = made(updater.aside(program, ".new"))
    assert updatejob.tidy(program, seconds=1) == [] and fresh_new.is_dir()


def test_tidy_after_the_move_to_the_new_name_clears_what_the_update_left_by_the_old_folder(tmp_path, scratch_temp):
    """The update that moved Planitir-MAATS to Planeteer-MAATS left its download beside the
    old folder: it goes at the next start too, once the old folder is gone."""
    root = tmp_path / "Programs"
    program = root / "Planeteer-MAATS"
    program.mkdir(parents=True)
    (program / "release.json").write_text('{"version": "0.3.0"}', encoding="utf-8")
    old = updater.aside(program, ".old")                                   # the old copy, moved aside
    old.mkdir()
    download = root / "Planitir-MAATS.update"
    download.mkdir()
    (download / "MAATS-windows-x64.zip").write_bytes(b"zip")
    (download / "update.lock").write_bytes(b"")
    updater.write_result(program, result="ok", version="0.3.0")
    assert sorted(updatejob.tidy(program, seconds=1)) == sorted(
        ["Planeteer-MAATS.old", "Planeteer-MAATS.update", "Planitir-MAATS.update"])
    assert program.is_dir() and not old.exists() and not download.exists()
    # While a copy under the old name is still there (it kept its name), its folders are its own.
    former = root / "Planitir-MAATS"
    former.mkdir()
    kept = updater.aside(former, ".update")
    kept.mkdir()
    assert updatejob.tidy(program, seconds=1) == [] and kept.is_dir()
    # And a copy that kept the old name never tidies anything of another name.
    assert updatejob.tidy_former(former, seconds=1) == []


# ---------------------------------------------------------------- the route

async def test_a_developer_copy_never_updates_itself(start):
    client = await start(source="fake")
    page = {"X-MAATS-Page": "1", "Origin": f"http://127.0.0.1:{client.port}"}
    await client.post("/api/update/check", json={}, headers=page)
    assert (await (await client.get("/api/update", headers=page)).json())["can_update"] is False
    reply = await client.post("/api/update/install", json={"version": "9.9.9"}, headers=page)
    assert reply.status == 403
    assert (await reply.json())["error"] == "This copy was set up from the source: update it with git pull and a rebuild."


async def test_the_route_refuses_without_the_pages_header_origin_or_json(start):
    client = await start(source="fake")
    origin = {"Origin": f"http://127.0.0.1:{client.port}"}
    assert (await client.post("/api/update/install", json={"version": "9.9.9"}, headers=origin)).status == 403
    assert (await client.post("/api/update/install", json={"version": "9.9.9"},
                              headers={"X-MAATS-Page": "1", "Origin": "https://evil.example"})).status == 403
    assert (await client.post("/api/update/install", data="version=9.9.9",
                              headers={"X-MAATS-Page": "1", **origin})).status in (400, 415)


async def test_the_made_up_update_asks_first_while_a_map_downloads_then_stops_it(start, monkeypatch):
    monkeypatch.setattr(updatejob, "FAKE_GAP_SECONDS", 0.05)
    client = await start(source="fake")
    page = {"X-MAATS-Page": "1", "Origin": f"http://127.0.0.1:{client.port}"}
    played = await client.post("/api/test/update", json={"installed": True}, headers=page)
    assert played.status == 200 and (await played.json())["installed"] is True
    # Nothing on offer yet.
    reply = await client.post("/api/update/install", json={"version": "9.9.9"}, headers=page)
    assert reply.status == 400 and (await reply.json())["error"] == "There is no newer version to install."
    checked = await (await client.post("/api/update/check", json={}, headers=page)).json()
    assert checked["can_update"] is True and checked["latest"]["version"] == "9.9.9"
    assert (await client.post("/api/update/install", json={"version": "9.9.8"}, headers=page)).status == 400
    # A map download runs: the question first; "Update now" stops it.
    engine = client.engine
    engine.map_jobs.start(mapcatalog.ENTRIES[0])
    reply = await client.post("/api/update/install", json={"version": "9.9.9"}, headers=page)
    assert reply.status == 428
    said = await reply.json()
    assert said == {"error": "A map download is running. Updating now stops it; you can start it again afterwards.",
                    "ask": True}
    reply = await client.post("/api/update/install", json={"version": "9.9.9", "stop_downloads": True}, headers=page)
    assert reply.status == 202 and (await reply.json())["job"]["state"] == "running"
    again = await client.post("/api/update/install", json={"version": "9.9.9", "stop_downloads": True}, headers=page)
    assert again.status == 409 and (await again.json())["error"] == "An update is already running."
    await asyncio.wait_for(engine.updates.jobs._task, 10)
    answer = await (await client.get("/api/update", headers=page)).json()
    assert answer["job"]["state"] == "done" and answer["job"]["line"] == "Test data: nothing was installed."
    assert engine.map_jobs.job.state == "cancelled"


async def test_after_a_failed_update_that_version_is_not_offered_again(home, tmp_path):
    from engine.updates import UpdateCheck

    # Running 0.2.0 whatever the app's own version is: the offer is 0.2.1.
    program = tmp_path / "Programs" / "Planeteer-MAATS"
    program.mkdir(parents=True)
    check = UpdateCheck(home, "live", on=True, installed=True, folder=program, current="0.2.0")
    check.latest = {"tag": TAG, "version": VERSION, "page": f"{PROJECT_URL}/releases/tag/{TAG}",
                    "zip": f"{PROJECT_URL}/releases/download/{TAG}/{updatejob.ZIP_NAME}", "size": 1000, "digest": None}
    check.result = "available"
    check.checked_at = 1.0
    assert check.answer()["can_update"] is True
    updater.write_result(program, result="not-started", version=VERSION)
    check.started_after_failure(VERSION)
    answer = check.answer()
    assert answer["can_update"] is False and answer["failed"] == VERSION
    assert answer["not_updated"] == {"version": VERSION, "why": "start"}
    assert check.install_problem(VERSION) == (400, "The update to 0.2.1 did not start before. Download it by hand "
                                                   "from its page and run Install.")
    # Kept across starts (live only).
    assert UpdateCheck(home, "live", on=True, installed=True, folder=program, current="0.2.0").failed == VERSION
    # A folder in use is not the new version's fault: it may be tried again.
    other = UpdateCheck(home, "live", on=True, installed=True, folder=program, current="0.2.0")
    other.failed = None
    updater.write_result(program, result="busy", version="0.2.2")
    other.started_after_failure("0.2.2")
    assert other.not_updated == {"version": "0.2.2", "why": "busy"} and other.failed is None


async def test_the_ok_file_is_written_once_the_page_connects_and_only_the_swaps_own(home, tmp_path):
    from engine.updates import UpdateCheck

    program = tmp_path / "Programs" / "Planeteer-MAATS"
    (updater.update_folder(program)).mkdir(parents=True)
    ok = updater.update_folder(program) / "ok"
    check = UpdateCheck(home, "live", on=True, installed=True, folder=program)
    check.started_after_update(ok)
    assert check.answer()["after_update"] == check.current and not ok.exists()
    check.page_connected()
    assert ok.read_text(encoding="utf-8") == check.current
    ok.unlink()
    check.page_connected()                                                # once only
    assert not ok.exists()
    stray = tmp_path / "elsewhere.txt"
    other = UpdateCheck(home, "live", on=True, installed=True, folder=program)
    other.started_after_update(stray)
    other.page_connected()
    assert not stray.exists()
