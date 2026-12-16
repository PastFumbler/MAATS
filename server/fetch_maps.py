"""Fetch the two maps onto the server, by hand only (docs/SERVER.md, "Fetching the maps").

    python -m server.fetch_maps satellite|street|all [--config /opt/maats/server.toml]

It runs on the server as the map job (maats-packs@<which>.service, started by `deploy.ps1 fetch-maps`), never
on a timer. Satellite first, then the street map, one after the other ("all"). The unit's start has already
checked, read-only, that no team job is running; this script itself refuses:
- at quiet hours, 02:00 to 05:30 UTC (the team's backups);
- on a race day: a line with today's UTC date (YYYY-MM-DD), or the word "now", in <state>/race-days;
- when the disk would be 75% full or more at the job's peak, or /opt/maats would pass 100 GB (it warns from
  70%);
- when another map job runs (<state>/maps.lock).
The time and the race-day list are looked at again all the way through (at least once a minute): at 02:00 UTC,
or once a race day is flagged, the job stops where it is and says PAUSED (exit 3). A satellite download carries
on from there next time; a half-made map is deleted. `systemctl stop` (deploy.ps1 stop-maps) and the unit's
6-hour limit stop it the same way.

Satellite: the same range download as the app's Map library (tools/get_pack.py) of only the bytes of zoom 0 to
10 of VersaTiles' world file, which can pause and resume (run it again); its ETag must equal the pin (the app's
catalogue, or accept_etag under [maps.satellite] in server.toml once the owner has looked at a rebuilt file)
before the download and still after it. The file's own notes (its metadata: sources, attribution) go into the
map's notes. tools/make_satellite.py then copies the tiles unchanged into a map (every tile checked to be WebP),
and the download is deleted. A download that cannot be used (a tile that is not WebP, a piece that does not
fit) is thrown away, so the next run starts it afresh.
Street: the newest build named in Protomaps' build list, cut to zoom 13 with the pinned pmtiles program
(`pmtiles extract --maxzoom=13`). The build's address is asked first from here: if it sends the download
anywhere else (a redirect), it is refused, as pmtiles would follow the redirect by itself. Its final size must be within 2% of what the dry run said; then `pmtiles
verify` and a header check (zoom 13, gzip vector tiles).

Everything is made in <maps>/incoming/ and only a finished, checked file is ever renamed into <maps>/: first
its notes file (<file>.json: build, source, cut command, SHA-256), then the map. The server is then told to
look again (SIGHUP). The rebuild recipe of both maps (build, ETag, zooms, sizes, SHA-256) is written to
<state>/maps-recipe.json.

Only these hosts are ever asked: download.versatiles.org, build-metadata.protomaps.dev and
build.protomaps.com (https), never a live tile server; the map job's unit also keeps it off this machine's own
services and the private networks. The tests use a stand-in on 127.0.0.1 (--test-base).
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from . import config
from .pmtilesread import Damaged, read_start

HERE = Path(__file__).resolve().parent
RELEASE = HERE.parent                         # the release folder: server/, tools/, engine/, bin/
ALLOWED_HOSTS = ("download.versatiles.org", "build-metadata.protomaps.dev", "build.protomaps.com")
USER_AGENT = "MAATS-maps-fetch/1.0"
QUIET = (datetime.time(2, 0), datetime.time(5, 30))
DISK_MOST = 0.75
DISK_WARN = 0.70
MAATS_MOST = 100_000_000_000
SIZE_SLACK = 0.02
SATELLITE_ENTRY = "satellite-z10"
SATELLITE_MAXZOOM = 10
STREET_MAXZOOM = 13
PAUSED = 3
_SIZE = re.compile(r"archive size of ([\d.]+) ?([kMGT]?)B")
_SCALE = {"": 1, "k": 1e3, "M": 1e6, "G": 1e9, "T": 1e12}
CHECK_EVERY = 30.0                                # seconds between looks at the clock and the race-day list
META_MOST = 64 * 1024                             # the most of the satellite file's own notes that is read


class Refused(Exception):
    """Nothing was put in place; the message says why in plain words."""


class Paused(Exception):
    """The satellite download stopped for a reason that may pass; run the job again to carry on."""


class Stopped(BaseException):
    """The job stops where it is: quiet time began, a race day was flagged, or it was stopped by hand. A
    BaseException, so that no "try again" of the download tool catches it on its way out."""


def say(text: str) -> None:
    print(text, flush=True)


def gigabytes(count: float) -> str:
    return f"{count / 1e9:.2f} GB" if count >= 1e9 else f"{count / 1e6:.1f} MB"


def load_get_pack(tools: Path):
    """The app's own download tool (tools/get_pack.py), loaded by its path: its range download, ETag and If-Range
    handling and its satellite converter are reused as they are."""
    spec = importlib.util.spec_from_file_location("maats_get_pack", tools / "get_pack.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.USER_AGENT = USER_AGENT
    return module


# --- the hosts it may ask --------------------------------------------------------------------------------

def allowed(url: str, base: str | None) -> bool:
    """Whether `url` is one of the map publishers' (https), or in the tests the stand-in on 127.0.0.1."""
    parts = urllib.parse.urlsplit(url)
    if base is not None:
        return parts.scheme == "http" and parts.hostname == "127.0.0.1" and url.startswith(base)
    return parts.scheme == "https" and parts.hostname in ALLOWED_HOSTS and parts.port in (None, 443)


def check_url(url: str, base: str | None) -> str:
    if not allowed(url, base):
        raise Refused("refused to ask a host that is not one of the map publishers' download hosts")
    return url


class _Redirects(urllib.request.HTTPRedirectHandler):
    """Follows a redirect only to another allowed host."""

    def __init__(self, base: str | None) -> None:
        self.base = base

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed(newurl, self.base):
            raise Refused("a map publisher sent the download elsewhere (a redirect to another host); refused")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# --- the rules before any download -------------------------------------------------------------------------

def utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def folder_size(root: Path) -> int:
    """The bytes of every file under `root` (links not followed; folders it may not read are left out)."""
    total, todo = 0, [root]
    while todo:
        try:
            with os.scandir(todo.pop()) as listing:
                for one in listing:
                    if one.is_dir(follow_symlinks=False):
                        todo.append(Path(one.path))
                    elif one.is_file(follow_symlinks=False):
                        total += one.stat(follow_symlinks=False).st_size
        except OSError:
            continue
    return total


@dataclass
class Context:
    settings: config.Config
    base: str | None = None                          # tests: the stand-in on 127.0.0.1
    pmtiles: Path = RELEASE / "bin" / "pmtiles"
    tools: Path = RELEASE / "tools"
    now: Callable[[], datetime.datetime] = utc_now
    disk: Callable[[Path], tuple[int, int, int]] = shutil.disk_usage
    maats_size: Callable[[Path], int] = folder_size
    reload: Callable[[], str] | None = None
    accept_etag: str | None = None
    retry_waits: tuple[float, ...] | None = None
    said: list[str] = field(default_factory=list)
    check_every: float = CHECK_EVERY
    stop_reason: str | None = None                   # set once the job must stop (by the watch or a look)
    children: list = field(default_factory=list)     # the programs it started (pmtiles, the converter)

    @property
    def maps(self) -> Path:
        return self.settings.maps_folder

    @property
    def incoming(self) -> Path:
        return self.settings.maps_folder / "incoming"

    @property
    def root(self) -> Path:
        return self.settings.maps_folder.parent


def check_time(ctx: Context) -> None:
    now = ctx.now()
    if QUIET[0] <= now.time().replace(tzinfo=None) < QUIET[1]:
        raise Refused("it is the team's quiet time (02:00 to 05:30 UTC): start the map job after 05:30 UTC")
    race_days = ctx.settings.state / "race-days"
    try:
        lines = race_days.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return
    except OSError:
        raise Refused("the race-day list cannot be read, so a race day cannot be ruled out; nothing was done")
    today = now.strftime("%Y-%m-%d")
    for line in lines:
        word = line.split("#", 1)[0].strip()
        if word in (today, "now"):
            raise Refused("today is a race day: map jobs wait for another day")


def keep_going(ctx: Context) -> None:
    """Looks at the clock and the race-day list again while a map is fetched; Stopped once either says no."""
    if ctx.stop_reason is None:
        try:
            check_time(ctx)
        except Refused as problem:
            ctx.stop_reason = str(problem)
    if ctx.stop_reason is not None:
        raise Stopped(ctx.stop_reason)


class Watch:
    """A second thread that looks at the clock and the race-day list every `check_every` seconds while the job
    runs, and stops the programs it started (pmtiles, the satellite converter) once either says no; the job's
    own thread then stops at its next look (keep_going)."""

    def __init__(self, ctx: Context) -> None:
        self.ctx = ctx
        self.done = threading.Event()
        self.thread = threading.Thread(target=self._run, name="maats-maps-watch", daemon=True)

    def __enter__(self) -> "Watch":
        self.thread.start()
        return self

    def __exit__(self, *_exc) -> None:
        self.done.set()
        self.thread.join(timeout=5)

    def _run(self) -> None:
        while not self.done.wait(self.ctx.check_every):
            if self.ctx.stop_reason is None:
                try:
                    check_time(self.ctx)
                    continue
                except Refused as problem:
                    self.ctx.stop_reason = str(problem)
            stop_children(self.ctx)
            return


def stop_children(ctx: Context) -> None:
    for process in list(ctx.children):
        if process.poll() is None:
            try:
                process.kill()
            except OSError:
                pass


class _TrackedSubprocess:
    """The download tool's `subprocess`, with every program it starts noted (so the watch can stop it)."""

    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def __getattr__(self, name: str):
        return getattr(subprocess, name)

    def Popen(self, *args, **kwargs):  # noqa: N802 (the name subprocess has)
        process = subprocess.Popen(*args, **kwargs)
        self._ctx.children.append(process)
        return process


def watch_the_download_tool(ctx: Context, gp) -> None:
    """The download tool's progress and note writes (at least every second while bytes come, and after every
    range) look at the clock and the race-day list again first."""
    real_progress, real_write_note = gp.progress, gp.write_note

    def progress(*args, **kwargs):
        keep_going(ctx)
        return real_progress(*args, **kwargs)

    def write_note(*args, **kwargs):
        result = real_write_note(*args, **kwargs)
        keep_going(ctx)
        return result
    gp.progress, gp.write_note = progress, write_note
    gp.subprocess = _TrackedSubprocess(ctx)


def check_disk(ctx: Context, extra: int) -> None:
    """The disk rule: below 75% full at the job's peak (a warning from 70%), /opt/maats at most 100 GB."""
    total, used, free = ctx.disk(ctx.maps)
    after = (used + extra) / total
    if extra >= free or after >= DISK_MOST:
        raise Refused(f"the disk would be {after:.1%} full at the job's peak ({gigabytes(extra)} more); the rule"
                      f" is below {DISK_MOST:.0%}: nothing was downloaded")
    ours = ctx.maats_size(ctx.root) + extra
    if ours > MAATS_MOST:
        raise Refused(f"MAATS's folder would hold {gigabytes(ours)} at the job's peak; the most is"
                      f" {gigabytes(MAATS_MOST)}: nothing was downloaded")
    if after >= DISK_WARN:
        say(f"WARNING: the disk will be {after:.1%} full at the job's peak (over {DISK_WARN:.0%}).")
    say(f"Disk: {after:.1%} full at the job's peak; MAATS's folder {gigabytes(ours)} at most.")


class Lock:
    """<state>/maps.lock: one map job at a time (the kernel lets go when the job ends, however it ends)."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.fd: int | None = None

    def __enter__(self) -> "Lock":
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            if os.name == "posix":
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            else:
                import msvcrt
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        except OSError:
            os.close(fd)
            raise Refused("another map job is running; let it finish first") from None
        self.fd = fd
        return self

    def __exit__(self, *_exc) -> None:
        if self.fd is not None:
            if os.name != "posix":
                import msvcrt
                try:
                    msvcrt.locking(self.fd, msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            os.close(self.fd)
            self.fd = None


# --- putting a finished map in place ---------------------------------------------------------------------------

def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        while chunk := source.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def write_json(path: Path, value: dict) -> None:
    """A JSON file written whole beside its place, then renamed there."""
    staging = path.with_name("." + path.name + ".tmp")
    staging.write_text(json.dumps(value, indent=1) + "\n", encoding="utf-8")
    os.replace(staging, path)


def check_map(path: Path, map_id: str, maxzoom: int) -> None:
    """The server's own reader must take the file as this map's kind (what /health would say)."""
    expected = {"street": (1, 2), "satellite": (4, 1)}[map_id]
    try:
        with open(path, "rb") as source:
            header, _root = read_start(source)
    except Damaged as problem:
        raise Refused(f"the new {map_id} map is damaged ({problem}); it was not put in place") from None
    if (header.tile_type, header.tile_compression) != expected or header.maxzoom != maxzoom or header.minzoom != 0:
        raise Refused(f"the new {map_id} map is not what it should be (tile kind {header.tile_type}, zoom"
                      f" {header.minzoom} to {header.maxzoom}); it was not put in place")


def put_in_place(ctx: Context, map_id: str, made: Path, notes: dict) -> Path:
    """Renames the finished, checked file into the maps folder: its notes file first, then the map (both made
    in incoming/, the same disk). Nothing in the maps folder is ever written into or copied over."""
    final = ctx.maps / ctx.settings.maps[map_id].file
    notes_made = ctx.incoming / (final.name + ".json")
    write_json(notes_made, notes)
    os.replace(notes_made, final.with_name(final.name + ".json"))
    os.replace(made, final)
    recipe_path = ctx.settings.state / "maps-recipe.json"
    try:
        recipe = json.loads(recipe_path.read_text(encoding="utf-8"))
        if not isinstance(recipe, dict):
            recipe = {}
    except (OSError, ValueError):
        recipe = {}
    recipe[map_id] = {**notes, "file": final.name}
    ctx.settings.state.mkdir(parents=True, exist_ok=True)
    write_json(recipe_path, recipe)
    say(f"The {map_id} map is in place: {final.name}, {notes['bytes']:,} bytes, build {notes['build']},"
        f" SHA-256 {notes['sha256']}.")
    say(reload_server(ctx))
    return final


def reload_server(ctx: Context) -> str:
    """SIGHUP to the maps server (the same user), so it looks at the map files again."""
    if ctx.reload is not None:
        return ctx.reload()
    found = subprocess.run(["systemctl", "show", "--property=MainPID", "--value", "maats-server.service"],
                           capture_output=True, text=True, timeout=30)
    pid = int(found.stdout.strip() or 0) if found.returncode == 0 and found.stdout.strip().isdigit() else 0
    if pid <= 0:
        return "The maps server is not running: it takes the new map when it starts."
    os.kill(pid, signal.SIGHUP)
    return "The maps server was told to look at its maps again."


# --- satellite ---------------------------------------------------------------------------------------------

def satellite_meta(gp, file: dict, part: Path) -> dict | str | None:
    """The satellite file's own notes (its metadata block: sources, attribution), read from the publisher with
    the same ETag guard; None when it has none or they cannot be read (said, not fatal)."""
    try:
        with open(part, "rb") as source:
            header = gp.versatiles.read_header(source.read(gp.versatiles.HEADER_BYTES))
        if header.meta_length <= 0:
            return None
        data = gp.read_range(file, header.meta_offset, header.meta_offset + min(header.meta_length, META_MOST))
    except (OSError, ValueError, gp.Changed, gp.versatiles.NotUsable) as problem:
        say(f"Note: the satellite file's own notes could not be read ({type(problem).__name__}).")
        return None
    text = data.decode("utf-8", "replace")
    try:
        meta = json.loads(text)
    except ValueError:
        return "".join(one for one in text if one.isprintable() or one == "\n")[:4000]
    if isinstance(meta, dict):
        wanted = ("name", "description", "attribution", "sources", "source", "license", "licence", "version")
        return {key: meta[key] for key in wanted if key in meta} or meta
    return meta


def fetch_satellite(ctx: Context, gp) -> str:
    entry = json.loads(json.dumps(gp.mapcatalog.entry(SATELLITE_ENTRY)))
    pin = ctx.accept_etag or ctx.settings.maps["satellite"].accept_etag or entry["etags"]["imagery"]
    final = ctx.maps / ctx.settings.maps["satellite"].file
    done = read_recipe(ctx).get("satellite", {})
    if final.is_file() and done.get("etag") == pin:
        return "The satellite map from this very file (the same ETag) is already in place: nothing to do."
    part = ctx.incoming / "satellite.source.part"
    note_path = ctx.incoming / "satellite.download.json"
    made = ctx.incoming / (final.name + ".part")
    check_url(gp.source_url(entry["address"]["imagery"]), ctx.base)
    note = gp.read_note(note_path) if note_path.is_file() else None
    have = part.stat().st_size if part.is_file() else 0
    fresh = None
    if note is not None and part.is_file() and gp.mapcatalog.note_fits(note, entry) and have <= note["size"] \
            and note["files"]["imagery"].get("etag") == pin and gp.still_the_same(note):
        say(f"Carrying on with the satellite download at {gigabytes(have)} of {gigabytes(note['size'])}.")
    else:
        for left in (part, note_path):
            left.unlink(missing_ok=True)
        files, segments, fresh = gp.measure(entry)
        etag = files["imagery"].get("etag")
        if etag != pin:
            raise Refused(f"VersaTiles' satellite file is not the pinned one (its ETag is {etag}, the pin is {pin});"
                          " nothing was downloaded. If the owner has looked at the rebuilt file and takes it: write"
                          f" accept_etag = '{etag}' under [maps.satellite] in server.toml, then run the job again")
        note = {"id": entry["id"], "level": 0, "files": files, "segments": segments,
                "size": sum(end - start for _part, start, end in segments), "done": 0, "segments_done": 0}
        have = 0
    check_url(note["files"]["imagery"]["url"], ctx.base)
    say(f"Satellite: {gigabytes(note['size'])} to download in {len(note['segments'])} ranges (zoom 0 to"
        f" {SATELLITE_MAXZOOM}), ETag as pinned.")
    made.unlink(missing_ok=True)                       # a half-made map of a stopped job: not counted below
    check_disk(ctx, 2 * note["size"] - have)          # the download and the map, until the download goes
    if fresh is not None:
        with open(part, "wb") as out:
            for chunk in fresh:
                out.write(chunk)
        note["done"] = sum(map(len, fresh))
    gp.write_note(note_path, note)
    try:
        gp.download_ranges(part, note_path, note)
    except gp.Changed:
        for left in (part, note_path):
            left.unlink(missing_ok=True)
        raise Refused("VersaTiles' satellite file changed during the download (its ETag); what came was thrown"
                      " away and nothing was put in place") from None
    except gp.Paused as problem:
        raise Paused(f"the satellite download paused: {problem}. Run the map job again to carry on.") from None
    except gp.Damaged as problem:
        for left in (part, note_path):
            left.unlink(missing_ok=True)
        raise Refused("the satellite download could not be used and was thrown away"
                      f" ({str(problem).splitlines()[0]}); run the map job again to download it afresh") from None
    if part.stat().st_size != note["size"]:
        raise Refused("the satellite download is not complete; run the map job again")
    if not gp.still_the_same(note):
        for left in (part, note_path):
            left.unlink(missing_ok=True)
        raise Refused("VersaTiles' satellite file is no longer the pinned one after the download (its ETag"
                      " changed); what came was thrown away and nothing was put in place")
    meta = satellite_meta(gp, note["files"]["imagery"], part)
    keep_going(ctx)
    try:
        gp.convert_satellite(part, note_path, made, SATELLITE_MAXZOOM)
        check_map(made, "satellite", SATELLITE_MAXZOOM)
        notes = {
            "build": ctx.now().strftime("%Y%m%d"),
            "source": f"{entry['address']['imagery']} (VersaTiles satellite-raster), ETag {pin}",
            "cut": (f"the byte ranges of zoom 0 to {SATELLITE_MAXZOOM} of that file (tools/get_pack.py), tiles"
                    f" copied unchanged by tools/make_satellite.py --maxzoom {SATELLITE_MAXZOOM}"),
            "sha256": sha256_of(made), "bytes": made.stat().st_size, "etag": pin,
            "zooms": f"0-{SATELLITE_MAXZOOM}", "download_bytes": note["size"],
            "fetched": ctx.now().strftime("%Y-%m-%dT%H:%M:%SZ"), "source_meta": meta,
        }
    except gp.Damaged as problem:
        # Exit 1 with a FAILED line from the converter: what was downloaded can never make a map (a tile that is
        # not WebP ...). Thrown away, or every next run would convert the same bytes and fail the same way.
        for left in (made, part, note_path):
            remove(left)
        raise Refused("the satellite download could not be used and was thrown away"
                      f" ({str(problem).splitlines()[0]}); run the map job again to download it afresh") from None
    except gp.Failure as problem:
        remove(made)
        if ctx.stop_reason is not None:           # the watch stopped the converter: the download is kept
            raise Stopped(ctx.stop_reason) from None
        raise Refused(f"the satellite map could not be made: {str(problem).splitlines()[0]}") from None
    except BaseException:
        remove(made)
        raise
    for left in (part, note_path):                     # the download goes once the map is made and checked
        left.unlink(missing_ok=True)
    put_in_place(ctx, "satellite", made, notes)
    return "Satellite: done."


# --- street ------------------------------------------------------------------------------------------------

def run_pmtiles(ctx: Context, arguments: list[str], log: Path | None = None) -> tuple[int, str]:
    """The pinned pmtiles program (a stand-in .py file in the tests), to its end; stopped if this job stops,
    and at quiet time or a race day (it looks again every `check_every` seconds while it waits)."""
    exe = ctx.pmtiles
    command = [sys.executable, str(exe)] if exe.suffix == ".py" else [str(exe)]
    with open(log, "wb") if log else open(os.devnull, "wb") as sink:
        process = subprocess.Popen([*command, *arguments], stdout=subprocess.PIPE if log is None else sink,
                                   stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        ctx.children.append(process)
        try:
            while True:
                try:
                    output, _ = process.communicate(timeout=ctx.check_every)
                    break
                except subprocess.TimeoutExpired:
                    keep_going(ctx)
            keep_going(ctx)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    said = (output or b"").decode("utf-8", "replace") if log is None else log.read_text("utf-8", "replace")
    return process.returncode, said


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise Refused("the street build's address sent the download elsewhere (a redirect); pmtiles would follow"
                      " it unchecked, so nothing was downloaded")


def first_hand(url: str) -> None:
    """The build's address, asked from here (HEAD, no redirect followed): it must answer itself. pmtiles
    follows redirects on its own, anywhere, so a build that sends the download elsewhere is refused before
    pmtiles is given its address."""
    request = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    with urllib.request.build_opener(_NoRedirect()).open(request, timeout=60) as answer:
        if answer.status != 200:
            raise Refused(f"the street build's address answered {answer.status}; nothing was downloaded")


def remove(path: Path) -> None:
    """Deletes a file of the job; on Windows (the tests) a stopped program may hold it a moment longer."""
    for wait in (0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 0):
        try:
            path.unlink(missing_ok=True)
            return
        except PermissionError:
            if not wait:
                raise
            threading.Event().wait(wait)


def fetch_street(ctx: Context, gp) -> str:
    key = gp.newest_build()
    url = check_url(gp.BUILD_HOST + key, ctx.base)
    build = key[:8]
    final = ctx.maps / ctx.settings.maps["street"].file
    done = read_recipe(ctx).get("street", {})
    if final.is_file() and done.get("build") == build:
        return f"The street map of the newest build ({build}) is already in place: nothing to do."
    made = ctx.incoming / (final.name + ".part")
    made.unlink(missing_ok=True)
    first_hand(url)
    code, said = run_pmtiles(ctx, ["extract", url, str(made), f"--maxzoom={STREET_MAXZOOM}", "--dry-run"])
    found = _SIZE.search(said)
    if code != 0 or not found:
        raise Refused("the street map could not be measured at the publisher; nothing was downloaded\n"
                      + said[-800:])
    size = int(float(found.group(1)) * _SCALE[found.group(2)])
    say(f"Street map: Protomaps build {build}, zoom 0 to {STREET_MAXZOOM}, about {gigabytes(size)}.")
    check_disk(ctx, int(size * (1 + SIZE_SLACK)))
    log = ctx.incoming / "street.extract.log"
    try:
        code, said = run_pmtiles(ctx, ["extract", url, str(made), f"--maxzoom={STREET_MAXZOOM}"], log)
        if code != 0:
            raise Refused("the street map download stopped before the end; nothing was put in place\n"
                          + said.replace("\r", "\n")[-800:])
        arrived = made.stat().st_size
        if abs(arrived - size) > SIZE_SLACK * size:
            raise Refused(f"the street map came out {gigabytes(arrived)}, not about {gigabytes(size)} as measured"
                          f" (more than {SIZE_SLACK:.0%} apart); it was not put in place")
        code, said = run_pmtiles(ctx, ["verify", str(made)])
        if code != 0:
            raise Refused("pmtiles verify found the street map damaged; it was not put in place\n" + said[-800:])
        check_map(made, "street", STREET_MAXZOOM)
        notes = {
            "build": build, "source": url,
            "cut": f"pmtiles extract {url} {final.name} --maxzoom={STREET_MAXZOOM} (go-pmtiles"
                   f" {gp.PMTILES_VERSION})",
            "sha256": sha256_of(made), "bytes": arrived, "measured_bytes": size, "zooms": f"0-{STREET_MAXZOOM}",
            "fetched": ctx.now().strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    except BaseException:
        remove(made)
        raise
    finally:
        remove(log)
    put_in_place(ctx, "street", made, notes)
    return "Street map: done."


def read_recipe(ctx: Context) -> dict:
    try:
        recipe = json.loads((ctx.settings.state / "maps-recipe.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return recipe if isinstance(recipe, dict) else {}


# --- the job -----------------------------------------------------------------------------------------------

def run(which: str, ctx: Context) -> int:
    gp = load_get_pack(ctx.tools)
    if ctx.base is not None:
        if not allowed(ctx.base, ctx.base) or not ctx.base.endswith("/"):
            raise Refused("--test-base must be http://127.0.0.1:<port>/")
        gp.use_base_url(ctx.base)
    if ctx.retry_waits is not None:
        gp.RETRY_WAITS = ctx.retry_waits
    urllib.request.install_opener(urllib.request.build_opener(_Redirects(ctx.base)))
    watch_the_download_tool(ctx, gp)
    ctx.incoming.mkdir(parents=True, exist_ok=True)
    order = {"satellite": ["satellite"], "street": ["street"], "all": ["satellite", "street"]}[which]
    ctx.stop_reason, ctx.children = None, []
    with Lock(ctx.settings.state / "maps.lock"), Watch(ctx):
        for map_id in order:
            if not ctx.settings.maps[map_id].offered:
                say(f"The {map_id} map is not offered in the settings: skipped.")
                continue
            check_time(ctx)
            try:
                say((fetch_satellite if map_id == "satellite" else fetch_street)(ctx, gp))
            except gp.Failure as problem:              # the app tool's own plain sentence
                raise Refused(f"{map_id}: {problem}") from None
    return 0


def main(argv: list[str] | None = None, ctx: Context | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m server.fetch_maps", description="Fetch the maps onto the server.")
    parser.add_argument("which", choices=("satellite", "street", "all"))
    parser.add_argument("--config", help="the settings file (default /opt/maats/server.toml)")
    parser.add_argument("--accept-etag", help=argparse.SUPPRESS)   # the tests; on the server: server.toml
    parser.add_argument("--test-base", help=argparse.SUPPRESS)
    parser.add_argument("--pmtiles", help=argparse.SUPPRESS)
    parser.add_argument("--retry-waits", help=argparse.SUPPRESS)
    arguments = parser.parse_args(argv)
    if hasattr(os, "umask"):
        os.umask(0o077)

    def stopped_by_hand(_signum, _frame):
        raise Stopped("the map job was stopped (deploy.ps1 stop-maps, or its 6-hour limit)")
    by_hand = threading.current_thread() is threading.main_thread()
    before = signal.signal(signal.SIGTERM, stopped_by_hand) if by_hand else None
    try:
        if ctx is None:
            if os.environ.get("MAATS_TEAM_CHECKED") != "1":
                raise Refused("run this as the map job (deploy.ps1 fetch-maps): its start checks that no team job"
                              " is running")
            ctx = Context(config.load(arguments.config))
        ctx.base = arguments.test_base or ctx.base
        if arguments.pmtiles:
            ctx.pmtiles = Path(arguments.pmtiles)
        if arguments.retry_waits:
            ctx.retry_waits = tuple(float(one) for one in arguments.retry_waits.split(","))
        ctx.accept_etag = arguments.accept_etag or ctx.accept_etag
        return run(arguments.which, ctx)
    except Paused as problem:
        say(f"PAUSED: {problem}")
        return PAUSED
    except Stopped as problem:
        if ctx is not None:
            stop_children(ctx)
        say(f"PAUSED: stopped partway: {problem}. A satellite download carries on from here next time; a"
            " half-made map was deleted.")
        return PAUSED
    except (Refused, config.ConfigError) as problem:
        first, *rest = str(problem).splitlines() or ["stopped"]
        for line in rest:
            say(f"  {line}")
        say(f"FAILED: {first}")
        return 1
    except OSError as problem:
        say(f"FAILED: a file or the connection failed ({type(problem).__name__}: {problem})")
        return 1
    finally:
        if by_hand:
            signal.signal(signal.SIGTERM, before if before is not None else signal.SIG_DFL)


if __name__ == "__main__":
    sys.exit(main())
