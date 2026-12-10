"""Download a Planeteer - MAATS map pack, and the fonts and symbols the map needs.

    python tools/get_pack.py --pack world-z10   a map of the Map library
    python tools/get_pack.py --pack terrain-z8  the terrain map (Mapterhorn) to zoom 8
    python tools/get_pack.py --pack seabed-z7   the seabed (GEBCO), converted on this PC
    python tools/get_pack.py --pack seabed-z7 --resume   carry on a paused download
    python tools/get_pack.py --pack satellite-z10   the satellite (VersaTiles), copied on this PC
    python tools/get_pack.py --pack satellite-z10 --resume   carry on a paused download
    python tools/get_pack.py --pack plates-pb2002   the tectonic plates (PB2002)
    python tools/get_pack.py --maxzoom 10       the same: whole world to zoom 10
    python tools/get_pack.py --maxzoom 10 --dry-run   only say how big it is
    python tools/get_pack.py --assets-only      fonts and symbols only
    python tools/get_pack.py list               what is installed

The Settings panel's Map library runs this same tool, with --progress (one
"@progress <done> <total> <step>" line per step, and once a second while
downloading). The maps it knows are in engine/mapcatalog.py.

A street or terrain map is a cut from a remote world file (pmtiles extract):
it cannot pause. The seabed is downloaded in ranges of its own: only the
tiles of one level of GEBCO's grid and of its Type Identifier (cogtiff.py
reads their layout from their first bytes), one connection at a time, in
long runs. It can pause and resume, even after a restart (If-Range with each
file's ETag, and <id>.download.json beside <id>.source.part); a dropped
connection is tried again 3 times (after 30 s, 2 min and 5 min), then the
download pauses with the reason ("PAUSED: ..." as its last line, exit code
3). It is then turned into a map pack by tools/make_seabed.py, run as the
"Converting" step. The satellite is downloaded the same way: only the
header, the block index and the blocks of zoom 0 to 9 or 10 of VersaTiles'
world file (versatiles.py reads their layout), then its tiles are copied
unchanged into a map pack by tools/make_satellite.py. The tectonic plates
are two small files checked by their SHA-256, turned into one GeoJSON file
by tools/make_plates.py.

Everything goes into the MAATS data folder (see docs/PACKS.md), never into
the repository. Standard library only, but the satellite's measuring needs
brotli (its indexes are packed with it; requirements.txt, and the installed
app carries it); make_seabed.py, make_satellite.py and make_plates.py, which
it starts, need numpy, pmtiles, and the seabed's Pillow.
Windows x86_64 only, because that is the build of the pmtiles tool it
fetches.
"""

import argparse
import ctypes
import datetime
import email.utils
import errno
import hashlib
import http.client
import importlib.util
import json
import os
import posixpath
import re
import shutil
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

# The catalogue the Settings panel's buttons read too, loaded by its path so
# that nothing of the engine's packages is needed.
_CATALOGUE = Path(__file__).resolve().parent.parent / "engine" / "mapcatalog.py"
_spec = importlib.util.spec_from_file_location("maats_mapcatalog", _CATALOGUE)
mapcatalog = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mapcatalog)
# The layout reader of tiled TIFFs (the seabed's files), beside this script, loaded the same way.
_spec = importlib.util.spec_from_file_location("maats_cogtiff", Path(__file__).resolve().parent / "cogtiff.py")
cogtiff = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cogtiff)
# The layout reader of VersaTiles files (the satellite's), loaded the same way.
_spec = importlib.util.spec_from_file_location("maats_versatiles", Path(__file__).resolve().parent / "versatiles.py")
versatiles = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(versatiles)

USER_AGENT = "MAATS-get-pack/0.1 (+https://github.com/PastFumbler/MAATS)"

# The pmtiles command-line tool. The release publishes no checksum file; the
# SHA-256 below is the digest GitHub lists for this exact release file.
PMTILES_VERSION = "1.31.2"
PMTILES_URL = (
    "https://github.com/protomaps/go-pmtiles/releases/download/"
    f"v{PMTILES_VERSION}/go-pmtiles_{PMTILES_VERSION}_Windows_x86_64.zip"
)
PMTILES_SHA256 = "a658baa4d7e55020aef6ca17bd9ff9faa1582671266b36f58c52db0ac8e785a1"

# Protomaps publishes one dated world file a day; the list names them.
BUILDS_URL = mapcatalog.PROTOMAPS_BUILDS
BUILD_HOST = mapcatalog.PROTOMAPS_HOST
# Mapterhorn's one world file of heights; a terrain map is cut from it.
MAPTERHORN_URL = mapcatalog.MAPTERHORN_FILE
# Tests only: the host the seabed's and the plates' files come from instead (their path kept).
FILE_BASE = None
# The converters, started as the "Converting" step with this same Python.
SEABED_CONVERTER = Path(__file__).resolve().parent / "make_seabed.py"
SATELLITE_CONVERTER = Path(__file__).resolve().parent / "make_satellite.py"
PLATES_CONVERTER = Path(__file__).resolve().parent / "make_plates.py"
# The first bytes of a tiled TIFF read to find its tile tables (GEBCO's: about 234 kB), and the most read.
HEADER_BYTES = 256 * 1024
HEADER_MOST = 16 * 1024 * 1024
# A dropped connection is tried again after these waits (seconds), then the download pauses.
RETRY_WAITS = (30.0, 120.0, 300.0)
# An attempt that brought at least this much before its connection dropped counts as progress: the tries start
# afresh (the satellite's pictures come in one range of several GB, so "afresh once a range is whole" alone
# would pause a long download after any four drops).
GOOD_ATTEMPT_BYTES = 64 * 1024 * 1024
NOTE_EVERY = 5.0                  # seconds between updates of <id>.download.json
PAUSED_CODE = 3                   # the exit code of a download that paused (kept for Resume)
# Set by --convert-maxzoom (tests only): a shallower seabed, converted in a moment.
CONVERT_MAXZOOM = None
# Tests only (--test-pins): the SHA-256 of the stand-in's made-up files, by part, in place of the catalogue's.
TEST_PINS = {}
# Tests only (--test-free-bytes): the free disk space, in place of the disk's own.
TEST_FREE_BYTES = None

# The satellite's plain sentences (the first line of a failure, or a line said on the way).
SAID_SAT_LAYOUT = ("the satellite file on the map's server is not laid out the way this app reads it; nothing was"
                   " downloaded (a newer version of the app may read it)")
SAID_SAT_NEWER = ("VersaTiles has updated its satellite file since this version of the app was made; the download"
                  " may be a little bigger or smaller than shown.")
SAID_SAT_GROW = ("the satellite file on the map's server has grown by more than a quarter since this version of"
                 " the app was made; nothing was downloaded (a newer version of the app may offer it)")
SAID_SAT_CHANGING = ("the satellite file on the map's server kept changing while it was measured; nothing was"
                     " downloaded; press Download to try again later")
SAID_NO_BROTLI = ("this copy of Planeteer - MAATS lacks a part it needs to read the satellite file (brotli);"
                  " install the app again")

# Fonts and symbols, pinned to one commit of protomaps/basemaps-assets and
# fetched as a single zip (one request instead of a thousand).
ASSETS_COMMIT = "028c18f713baecad011301ff7a69acc39bcc2ae7"
ASSETS_URL = f"https://github.com/protomaps/basemaps-assets/archive/{ASSETS_COMMIT}.zip"

# Exactly what the styles made by @protomaps/basemaps 5.7.2 ask for: three
# Noto Sans faces (base_layers.ts), the Devanagari face (language.ts) and the
# v4 symbol sheets for the light and dark flavours (generate_style.ts).
FONTSTACKS = (
    "Noto Sans Regular",
    "Noto Sans Medium",
    "Noto Sans Italic",
    "Noto Sans Devanagari Regular v1",
)
GLYPH_RANGES = tuple(f"{start}-{start + 255}" for start in range(0, 65536, 256))
SPRITES = tuple(
    f"{flavour}{density}.{ext}"
    for flavour in ("light", "dark")
    for density in ("", "@2x")
    for ext in ("json", "png")
)

SPARE_BYTES = mapcatalog.SPARE_BYTES  # disk space that must stay free after a pack lands
PROGRESS_SECONDS = 15
PROGRESS_EVERY_SECOND = 1   # with --progress: the bar is read this often

# Set by --progress: also print "@progress <done> <total> <step>" lines.
PROGRESS = False
# Set by --tool (tests only): a stand-in for the pmtiles tool.
TOOL_OVERRIDE = None


class Failure(Exception):
    """Something went wrong that the user should read as one plain line."""


class Damaged(Failure):
    """A download that can never be used: what arrived is thrown away, not kept for Resume."""


class Paused(Exception):
    """A resumable download stopped for a reason that may pass (the connection): kept for Resume."""


def say(text=""):
    print(text, flush=True)


def progress(done, total, step):
    """One line for the Settings panel's progress bar (only with --progress)."""
    if PROGRESS:
        print(f"@progress {int(done)} {int(total)} {step}", flush=True)


def use_base_url(base):
    """Tests only: the build list, the build, Mapterhorn's file, the seabed's and the plates' files and the
    fonts zip come from a stand-in on this PC."""
    global BUILDS_URL, BUILD_HOST, ASSETS_URL, MAPTERHORN_URL, FILE_BASE
    BUILDS_URL = base + "builds.json"
    BUILD_HOST = base
    MAPTERHORN_URL = base + "mapterhorn/planet.pmtiles"
    ASSETS_URL = f"{base}basemaps-assets/{ASSETS_COMMIT}.zip"
    FILE_BASE = base


# pmtiles is a console program. When this script itself has no console (the
# installed app starts it with a pythonw-style Python), Windows would give
# every pmtiles start its own visible black window, and closing that window
# would stop the download. This flag starts it with no window at all; its
# output always goes to a pipe or a log file.
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0


def command_of(exe):
    """How to start the pmtiles tool (a stand-in .py file runs with this Python)."""
    exe = Path(exe)
    return [sys.executable, str(exe)] if exe.suffix.lower() == ".py" else [str(exe)]


def gigabytes(count):
    return f"{count / 1e9:.2f} GB" if count >= 1e9 else f"{count / 1e6:.0f} MB"


def free_bytes(folder):
    """The free space of the disk a folder is on (in the tests: what --test-free-bytes says)."""
    return TEST_FREE_BYTES if TEST_FREE_BYTES is not None else shutil.disk_usage(folder).free


# --- folders ---------------------------------------------------------------

def data_home(argument):
    if argument:
        return Path(argument).resolve()
    if os.environ.get("MAATS_HOME"):
        return Path(os.environ["MAATS_HOME"]).resolve()
    local = os.environ.get("LOCALAPPDATA")
    if not local:
        raise Failure("no data folder: give --home or set MAATS_HOME")
    return Path(local) / "MAATS"


# --- plain downloads ---------------------------------------------------------

def open_url(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(request, timeout=60)


def download(url, target):
    """Fetch url into target and return the SHA-256 of what arrived."""
    digest = hashlib.sha256()
    with open_url(url) as response, open(target, "wb") as out:
        while chunk := response.read(1 << 20):
            digest.update(chunk)
            out.write(chunk)
    return digest.hexdigest()


# --- the pmtiles tool --------------------------------------------------------

def tool_version(exe):
    try:
        result = subprocess.run([str(exe), "version"], capture_output=True, text=True, timeout=30,
                                creationflags=NO_WINDOW)
    except (OSError, subprocess.SubprocessError):
        return None
    found = re.search(r"\d+\.\d+\.\d+", result.stdout + result.stderr)
    return found.group(0) if found else None


def ensure_tool(home):
    """Return the path of pmtiles.exe, fetching the pinned version if needed."""
    if TOOL_OVERRIDE is not None:
        return TOOL_OVERRIDE
    if sys.platform != "win32":
        raise Failure("this tool fetches the Windows build of pmtiles and only runs on Windows")
    exe = home / "bin" / "pmtiles.exe"
    if exe.exists() and tool_version(exe) == PMTILES_VERSION:
        return exe

    progress(0, 0, "Getting the map tool")
    say(f"Fetching the pmtiles tool {PMTILES_VERSION} ...")
    exe.parent.mkdir(parents=True, exist_ok=True)
    archive = exe.with_name("pmtiles.zip.part")
    try:
        if download(PMTILES_URL, archive) != PMTILES_SHA256:
            raise Failure("the map tool arrived damaged; press Download to try again"
                          "\nthe pmtiles tool download does not match its pinned checksum")
        with zipfile.ZipFile(archive) as bundle:
            part = exe.with_name("pmtiles.exe.part")
            with bundle.open("pmtiles.exe") as source, open(part, "wb") as out:
                shutil.copyfileobj(source, out)
        os.replace(part, exe)
    finally:
        archive.unlink(missing_ok=True)
    say(f"  saved {exe}")
    return exe


# --- fonts and symbols -------------------------------------------------------

def wanted_assets():
    """Path inside the assets repository -> path under packs/assets."""
    wanted = {"fonts/OFL.txt": "fonts/OFL.txt"}  # the fonts' licence travels with them
    for stack in FONTSTACKS:
        for glyph_range in GLYPH_RANGES:
            wanted[f"fonts/{stack}/{glyph_range}.pbf"] = f"fonts/{stack}/{glyph_range}.pbf"
    for name in SPRITES:
        wanted[f"sprites/v4/{name}"] = f"sprites/v4/{name}"
    return wanted


def read_member(bundle, name):
    """Read a file from the zip, following the repository's symbolic links.

    The Devanagari font folder links most of its ranges to Noto Sans Regular;
    in a zip such a link is a tiny file holding the path it points at.
    """
    info = bundle.getinfo(name)
    data = bundle.read(info)
    if stat.S_ISLNK(info.external_attr >> 16):
        target = posixpath.normpath(posixpath.join(posixpath.dirname(name), data.decode("utf-8")))
        return read_member(bundle, target)
    return data


def ensure_assets(home):
    assets = home / "packs" / "assets"
    wanted = wanted_assets()
    if all((assets / local).is_file() for local in wanted.values()):
        say(f"Fonts and symbols already installed in {assets}")
        return

    progress(0, 0, "Fonts and symbols")
    say("Fetching fonts and symbols (one zip from protomaps/basemaps-assets) ...")
    assets.parent.mkdir(parents=True, exist_ok=True)
    archive = assets.with_name("assets.zip.part")
    staging = assets.with_name("assets.part")
    try:
        download(ASSETS_URL, archive)
        shutil.rmtree(staging, ignore_errors=True)
        total = 0
        with zipfile.ZipFile(archive) as bundle:
            root = f"basemaps-assets-{ASSETS_COMMIT}/"
            for remote, local in wanted.items():
                try:
                    data = read_member(bundle, root + remote)
                except KeyError:
                    raise Failure("the fonts and symbols arrived incomplete; press Download to try again"
                                  f"\nthe assets download has no {remote}") from None
                target = staging / local
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                total += len(data)
        # Swap the finished folder in, so a half-written one is never used.
        shutil.rmtree(assets, ignore_errors=True)
        os.replace(staging, assets)
    finally:
        archive.unlink(missing_ok=True)
        shutil.rmtree(staging, ignore_errors=True)
    say(f"  saved {len(wanted)} files, {total / 1e6:.1f} MB, in {assets}")


# --- the pack ----------------------------------------------------------------

def newest_build():
    with open_url(BUILDS_URL) as response:
        builds = json.load(response)
    dated = [b["key"] for b in builds if re.fullmatch(r"\d{8}\.pmtiles", b.get("key", ""))]
    if not dated:
        raise Failure("the map's server lists no map to download; try again later"
                      "\nthe Protomaps build list names no dated world file")
    return max(dated)


def remote_header(url):
    """The PMTiles header of a remote file, with ONE small request (its first
    127 bytes), and the file's date as YYYYMMDD (its Last-Modified, else today)."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Range": "bytes=0-126"})
    with urllib.request.urlopen(request, timeout=60) as response:
        first = response.read(127)
        modified = response.headers.get("Last-Modified")
    header = header_of(first)
    if header is None:
        raise Failure("the map's server sent something that could not be read; press Download to try again later"
                      "\nthe remote file does not start with a PMTiles version 3 header")
    build = None
    if modified:
        try:
            build = email.utils.parsedate_to_datetime(modified).strftime("%Y%m%d")
        except (TypeError, ValueError):
            build = None
    return header, build or datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d")


def find_source(entry):
    """Where the map is cut from: (address, build, source name). One small request."""
    address = entry["address"]
    if "mapterhorn" in address:
        progress(0, 0, "Finding the map")
        header, build = remote_header(MAPTERHORN_URL)
        if header["type"] != entry["tiles"] or header["maxzoom"] < entry["maxzoom"]:
            raise Failure("the map's server sent something that could not be read; press Download to try again later"
                          f"\nthe terrain file holds {header['type']} tiles to zoom {header['maxzoom']},"
                          f" not {entry['tiles']} tiles to zoom {entry['maxzoom']}")
        say(f"Mapterhorn terrain file of {build}, whole world, zoom 0 to {entry['maxzoom']}")
        return MAPTERHORN_URL, build, "mapterhorn"
    progress(0, 0, "Finding the newest map")
    build = newest_build()
    say(f"Protomaps build {build[:8]}, whole world, zoom 0 to {entry['maxzoom']}")
    return BUILD_HOST + build, build[:8], "protomaps"


def run_tied(command):
    """Run a short pmtiles command to its end, tied to this script like the
    download (end_with_this_script), so that it never outlives a Cancel.
    Answers its exit code and its output."""
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               text=True, errors="replace", creationflags=NO_WINDOW)
    try:
        end_with_this_script(process)
        output, _ = process.communicate()
    finally:
        if process.poll() is None:  # interrupted: do not leave it running
            process.kill()
            process.wait()
    return process.returncode, output or ""


def pack_size(exe, url, target, maxzoom):
    """Ask pmtiles how big the pack will be, without downloading it."""
    code, output = run_tied(
        [*command_of(exe), "extract", url, str(target), f"--maxzoom={maxzoom}", "--dry-run"])
    found = re.search(r"archive size of ([\d.]+) ?([kMGT]?)B", output)
    if code != 0 or not found:
        raise Failure("could not measure the map at the map's server; check the internet connection,"
                      " then press Download again\npmtiles said:\n" + output[-1500:])
    scale = {"": 1, "k": 1e3, "M": 1e6, "G": 1e9, "T": 1e12}[found.group(2)]
    return int(float(found.group(1)) * scale)


# What pmtiles' own log says when the disk filled up or the connection went.
_DISK_FULL = re.compile(r"not enough space on the disk|no space left on device", re.IGNORECASE)
_NO_CONNECTION = re.compile(r"no such host|dial tcp|connection (?:reset|refused)|i/o timeout|"
                            r"network is unreachable|tls handshake timeout|unexpected eof", re.IGNORECASE)


def log_tail(log_path):
    """The end of the pmtiles log, with its redrawn bar split into lines."""
    with open(log_path, "rb") as log:
        log.seek(max(0, log_path.stat().st_size - 2000))
        return log.read().decode("utf-8", "replace").replace("\r", "\n")


_BAR = re.compile(r"(\d+)% \|[^(\n]*\(([^)\n]*)\) \[[^:\n]*:([^\]\n]*)\]")
# "1.7/3.8 GB", "1.7 GB/3.8 GB", "512 kB/3.8 GB": the bar's done and total.
_AMOUNTS = re.compile(r"([\d.]+)\s*([kKMGTP]?i?B)?\s*/\s*([\d.]+)\s*([kKMGTP]?i?B)")
_SCALE = {"": 1, "B": 1, "K": 1e3, "M": 1e6, "G": 1e9, "T": 1e12, "P": 1e15}


def _amount(number, unit):
    letter = (unit or "B")[0].upper()
    base = 1024 if "i" in (unit or "") else 1000
    power = "BKMGTP".index(letter) if letter in "BKMGTP" else 0
    return float(number) * base ** power


def progress_line(log_path):
    """The newest state of the pmtiles progress bar, as one plain line."""
    bars = _BAR.findall(log_tail(log_path))
    if not bars:
        return None
    percent, amounts, left = bars[-1]
    return f"  {percent:>3}%  {amounts}, about {left} left"


def bar_bytes(log_path, size):
    """How many of the measured `size` bytes pmtiles has fetched, from its own
    bar: its done/total pair scaled to the measured size (so its units do not
    matter), else its percent. None before the bar shows."""
    bars = _BAR.findall(log_tail(log_path))
    if not bars:
        return None
    percent, amounts, _left = bars[-1]
    found = _AMOUNTS.search(amounts)
    if found:
        unit_done = found.group(2) or found.group(4)
        done, total = _amount(found.group(1), unit_done), _amount(found.group(3), found.group(4))
        if total > 0:
            return int(min(1.0, done / total) * size)
    return int(min(100, int(percent)) / 100 * size)


def end_with_this_script(process):
    """Make Windows end the download whenever this script ends, however it ends.

    Without this, a script that is killed outright leaves pmtiles downloading
    gigabytes with nobody watching. A job object set to "kill on close" is
    closed by Windows when this script dies, which ends everything in it.
    """
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimits),
            ("IoInfo", ctypes.c_uint64 * 6),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    kill_on_job_close, extended_limit_information = 0x2000, 9
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    limits = ExtendedLimits()
    limits.BasicLimitInformation.LimitFlags = kill_on_job_close
    job = kernel.CreateJobObjectW(None, None)
    if not (
        job
        and kernel.SetInformationJobObject(
            job, extended_limit_information, ctypes.byref(limits), ctypes.sizeof(limits)
        )
        and kernel.AssignProcessToJobObject(job, int(process._handle))
    ):
        raise Failure("Windows refused to start the download safely; press Download to try again"
                      f"\ncould not tie the download to this script (Windows error {ctypes.get_last_error()})")
    # The job handle is deliberately never closed: it must live as long as this script.


def extract(exe, url, part, maxzoom, size=0):
    """Run the download, printing one plain progress line now and then.

    pmtiles reserves the whole file at the start, so the file's size says
    nothing about progress. Its own progress bar redraws many times a second,
    so that goes to a log file and only the newest state is printed: a plain
    line every 15 seconds, and with --progress an "@progress" line every
    second (bytes of the measured `size`).
    """
    started = time.monotonic()
    every = PROGRESS_EVERY_SECOND if PROGRESS else PROGRESS_SECONDS
    with tempfile.TemporaryDirectory() as folder:
        log_path = Path(folder) / "pmtiles.log"
        with open(log_path, "wb") as log:
            process = subprocess.Popen(
                [*command_of(exe), "extract", url, str(part), f"--maxzoom={maxzoom}"],
                stdout=log, stderr=subprocess.STDOUT, creationflags=NO_WINDOW,
            )
            try:
                end_with_this_script(process)
                said_at, sent = time.monotonic(), None
                while True:
                    try:
                        process.wait(timeout=every)
                        break
                    except subprocess.TimeoutExpired:
                        if PROGRESS:
                            done = bar_bytes(log_path, size)
                            if done is not None and done != sent:
                                progress(done, size, "Downloading")
                                sent = done
                        if time.monotonic() - said_at >= PROGRESS_SECONDS - 0.5:
                            said_at = time.monotonic()
                            line = progress_line(log_path)
                            if line:
                                say(line)
            finally:
                if process.poll() is None:  # interrupted: do not leave it downloading
                    process.kill()
                    process.wait()
        if process.returncode != 0:
            said = log_tail(log_path)[-1500:]
            if _DISK_FULL.search(said):
                first = "the disk became full during the download; free some space, then press Download again"
            elif _NO_CONNECTION.search(said):
                first = ("the connection to the map's server was lost; check the internet connection,"
                         " then press Download to start again from zero")
            else:
                first = "the download stopped before the end; press Download to start again from zero"
            raise Failure(first + "\npmtiles said:\n" + said)
    return time.monotonic() - started


def verify(exe, path):
    """pmtiles' own check of the archive's structure."""
    code, output = run_tied([*command_of(exe), "verify", str(path)])
    if code != 0:
        raise Failure("the downloaded map was damaged and was thrown away; press Download to try again"
                      "\npmtiles verify said:\n" + output[-800:])


def pack_entry(pack_id):
    """The catalogue entry for --pack, or a world map cut at --maxzoom N."""
    entry = mapcatalog.entry(pack_id)
    if entry is not None:
        return entry
    found = re.fullmatch(r"world-z(\d{1,2})", pack_id or "")
    if found and 0 <= int(found.group(1)) <= 15:
        maxzoom = int(found.group(1))
        return {"id": pack_id, "name": f"world to zoom {maxzoom}", "maxzoom": maxzoom,
                "tiles": "vector", "method": "extract", "address": {"protomaps": "newest"}}
    raise Failure(f"no map called {pack_id!r} (see engine/mapcatalog.py)")


def fetch_pack(home, exe, pack_id, dry_run):
    entry = pack_entry(pack_id)
    maxzoom = entry["maxzoom"]
    packs = home / "packs"
    final = packs / f"{entry['id']}.pmtiles"
    if final.exists():
        say(f"{final.name} is already installed. Delete it first to download a fresh one.")
        if not dry_run:
            ensure_assets(home)
        return

    url, build, source = find_source(entry)
    packs.mkdir(parents=True, exist_ok=True)
    part = final.with_name(final.name + ".part")
    progress(0, 0, "Measuring")
    size = pack_size(exe, url, part, maxzoom)
    progress(0, size, "Checking the disk")
    free = free_bytes(packs)
    say(f"Pack size: about {gigabytes(size)}. Free disk space: {gigabytes(free)}.")
    if dry_run:
        return
    if free < size + SPARE_BYTES:
        raise Failure(
            f"not enough disk space: the pack needs {gigabytes(size)} plus"
            f" {gigabytes(SPARE_BYTES)} spare, and {gigabytes(free)} is free"
        )

    # The download host has no written terms, so never two downloads at once.
    # O_TEMPORARY makes Windows delete the lock when this script ends, even if
    # it is killed, so a stale lock cannot block the next run.
    lock = packs / "download.lock"
    try:
        held = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY)
    except FileExistsError:
        raise Failure("another pack download is running (another window, or the tool by hand?);"
                      " let it finish, then try again") from None
    try:
        # The fonts and symbols first: once the map is in place, nothing is
        # left that could fail (a new PC has none of them yet).
        ensure_assets(home)
        part.unlink(missing_ok=True)
        progress(0, size, "Downloading")
        say("Downloading ...")
        seconds = extract(exe, url, part, maxzoom, size)
        progress(size, size, "Checking")
        say("Checking the file ...")
        verify(exe, part)
        header = read_header(part)
        if header is None or header["maxzoom"] != maxzoom or header["type"] != entry["tiles"]:
            raise Failure("the downloaded map was not complete and was thrown away; press Download to try again")
        progress(size, size, "Installing")
        # The note beside the map first, then the map: putting it in place is the very last step.
        write_sidecar(final, entry, build, part.stat().st_size, source)
        os.replace(part, final)
    finally:
        part.unlink(missing_ok=True)
        os.close(held)
    arrived = final.stat().st_size
    say(
        f"  saved {final} ({arrived:,} bytes) in {seconds / 60:.1f} min,"
        f" {arrived / max(seconds, 0.001) / 1e6:.1f} MB/s"
    )


# --- maps downloaded in ranges: pause, resume and retries -----------------------

def source_url(url):
    """Where one of a map's own files comes from (in the tests: the stand-in, with the same path)."""
    if FILE_BASE:
        return FILE_BASE + urllib.parse.urlsplit(url).path.lstrip("/")
    return url


def build_of(modified):
    """YYYYMMDD from an HTTP date, else today."""
    if modified:
        try:
            return email.utils.parsedate_to_datetime(modified).strftime("%Y%m%d")
        except (TypeError, ValueError):
            pass
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d")


def read_note(path):
    """<id>.download.json, or None: only a regular file under 64 kB holding the fields Resume needs."""
    try:
        info = path.stat(follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 64 * 1024:
            return None
        note = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return note if mapcatalog.note_usable(note) else None


def write_note(path, note):
    """The note beside the download: the files' addresses and ETags, the ranges and the bytes so far. No path
    of this PC."""
    staging = path.with_name(path.name + ".tmp")
    staging.write_text(json.dumps(note, indent=1) + "\n", encoding="utf-8")
    os.replace(staging, path)


def wait_words(seconds):
    return f"{seconds:.0f} s" if seconds < 60 else f"{seconds / 60:.0f} min"


def transient(problem):
    """A problem that may pass by itself: worth another try, then a pause (never a fresh start)."""
    if isinstance(problem, urllib.error.HTTPError):
        return problem.code >= 500 or problem.code in (408, 429)
    return isinstance(problem, (urllib.error.URLError, ConnectionError, TimeoutError, http.client.HTTPException,
                                ssl.SSLError))


_CONTENT_RANGE = re.compile(r"bytes (\d+)-(\d+)/(\d+)")


class Changed(Exception):
    """A file on the server is not the one the download began with: start again from zero."""


def read_prefix(url, length):
    """The first `length` bytes of a file, with one Range request: (bytes, {"etag", "modified", "size"})."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Range": f"bytes=0-{length - 1}"})
    with urllib.request.urlopen(request, timeout=60) as response:
        found = _CONTENT_RANGE.fullmatch(response.headers.get("Content-Range", "").strip())
        if response.status != 206 or not found or int(found.group(1)) != 0:
            raise Failure("the map's server does not send parts of its files, so the map cannot be downloaded;"
                          " nothing was downloaded")
        data = response.read(length + 1)
        info = {"etag": response.headers.get("ETag"), "modified": response.headers.get("Last-Modified"),
                "size": int(found.group(3))}
    if len(data) != min(length, info["size"]):
        raise ConnectionError(f"the first bytes of {url} came short")
    return data, info


def measure(entry):
    """What the map's download is: (files, segments, prefixes). Segments are [part, start, end] (end not
    included); prefixes the bytes already read of the first segments, in order (each exactly its segment)."""
    if entry["kind"] == "satellite":
        return measure_satellite(entry)
    return measure_seabed(entry)


def measure_seabed(entry):
    """The seabed's two files: their first bytes read (and read again, longer, while their tile tables go on
    past them), their ETags and sizes, and the ranges holding the tiles of the level the entry reads, the
    files' first bytes first."""
    files, prefixes, layers = {}, {}, {}
    for part in ("grid", "mask"):
        url = source_url(entry["address"][part])
        wanted = HEADER_BYTES
        while True:
            data, info = read_prefix(url, wanted)
            try:
                found = cogtiff.read_layers(data)
                break
            except cogtiff.NeedMore as more:
                if more.needed > HEADER_MOST or more.needed <= wanted or wanted >= info["size"]:
                    raise Damaged("the map's file is laid out in a way this app does not read; nothing was"
                                  " converted") from None
                wanted = min(info["size"], -(-more.needed // 65536) * 65536)
            except cogtiff.NotUsable as problem:
                raise Damaged(f"the map's file cannot be used ({problem}); nothing was converted") from None
        files[part] = {"url": url, **info}
        prefixes[part] = data
        layers[part] = found
    level = entry.get("level", 0)
    grid, mask = layers["grid"], layers["mask"]
    if level >= len(grid) or level >= len(mask):
        raise Damaged("the map's file has fewer levels than expected; nothing was converted")
    if not cogtiff.whole_world(grid[0]):
        raise Damaged("the map's file is not a grid of the whole world; nothing was converted")
    one, other = grid[level], mask[level]
    if ((one.width, one.height, one.tile_width, one.tile_height)
            != (other.width, other.height, other.tile_width, other.tile_height)
            or one.dtype() != "<i2" or other.dtype() not in ("|i1", "|u1") or one.samples != 1 or other.samples != 1):
        raise Damaged("the map's files are not the grid of depths this app reads; nothing was converted")
    for layer in (one, other):
        if layer.compression not in cogtiff.COMPRESSIONS or layer.predictor != 1:
            raise Damaged(f"the map's files are packed in a way this app does not read (TIFF compression"
                          f" {layer.compression}, predictor {layer.predictor}); nothing was downloaded")
    segments = [["grid", 0, len(prefixes["grid"])], ["mask", 0, len(prefixes["mask"])]]
    for part, layer in (("grid", one), ("mask", other)):
        segments += [[part, start, end] for start, end in cogtiff.plan_runs(layer.offsets, layer.counts)]
    return files, segments, [prefixes["grid"], prefixes["mask"]]


def read_range(file, start, end):
    """Bytes start to end (not included) of a file of the note, with one Range request guarded by If-Range
    (if_range). Anything but a 206 of exactly those bytes of a file of the note's size is Changed, and its
    body is never read: an If-Range that does not match is answered 200 with the WHOLE file (VersaTiles':
    1.7 TB)."""
    headers = {"User-Agent": USER_AGENT, "Range": f"bytes={start}-{end - 1}"}
    condition = if_range(file)
    if condition:
        headers["If-Range"] = condition
    request = urllib.request.Request(file["url"], headers=headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        found = _CONTENT_RANGE.fullmatch(response.headers.get("Content-Range", "").strip())
        if (response.status != 206 or not found or int(found.group(3)) != file.get("size")
                or int(found.group(1)) != start or int(found.group(2)) != end - 1):
            raise Changed()
        data = response.read(end - start + 1)
    if len(data) != end - start:
        raise ConnectionError(f"bytes {start}-{end - 1} of {file['url']} came short")
    return data


def measure_satellite(entry):
    """VersaTiles' world file: its header (66 bytes, with its ETag and size) and its block index, two small
    reads; then the runs of bytes holding the blocks of zoom 0 to the entry's maxzoom. Segments: the header,
    the block index, the runs. A file whose ETag is not the catalogue's is not refused (VersaTiles rebuilds it
    now and then); one whose download grew by more than SATELLITE_GROW_LIMIT is, before any tile is fetched."""
    url = source_url(entry["address"]["imagery"])
    for _attempt in range(3):
        data, info = read_prefix(url, versatiles.HEADER_BYTES)
        try:
            header = versatiles.read_header(data)
        except versatiles.NotUsable as problem:
            raise Damaged(SAID_SAT_LAYOUT + f"\n{problem}") from None
        if (header.tile_format != versatiles.WEBP or header.packing != versatiles.NO_PACKING
                or header.max_zoom < entry["maxzoom"] or header.min_zoom > 0
                or not 0 < header.index_length <= versatiles.INDEX_MOST
                or header.index_offset < versatiles.HEADER_BYTES
                or header.index_offset + header.index_length > info["size"]):
            raise Damaged(SAID_SAT_LAYOUT + f"\ntile format {header.tile_format}, packing {header.packing},"
                          f" zoom {header.min_zoom} to {header.max_zoom}, block index {header.index_length} bytes")
        file = {"url": url, **info}
        try:
            index = read_range(file, header.index_offset, header.index_offset + header.index_length)
        except Changed:
            continue                      # rebuilt between the two reads: measured again
        try:
            blocks = versatiles.needed(versatiles.read_blocks(versatiles.unbrotli(index)), entry["maxzoom"])
        except versatiles.NotUsable as problem:
            raise Damaged(SAID_SAT_LAYOUT + f"\n{problem}") from None
        except versatiles.NoBrotli:
            raise Failure(SAID_NO_BROTLI) from None
        if info["etag"] != entry.get("etags", {}).get("imagery"):
            say(SAID_SAT_NEWER)
        segments = [["imagery", 0, len(data)], ["imagery", header.index_offset, header.index_offset + len(index)],
                    *(["imagery", start, end] for start, end in versatiles.plan_runs(blocks))]
        size = sum(end - start for _part, start, end in segments)
        if size > mapcatalog.SATELLITE_GROW_LIMIT * entry["bytes"]:
            raise Damaged(SAID_SAT_GROW + f"\n{gigabytes(size)} to download, against {gigabytes(entry['bytes'])}"
                          " when this version of the app was made")
        return {"imagery": file}, segments, [data, index]
    raise Damaged(SAID_SAT_CHANGING)


def if_range(file):
    """The If-Range for a file of the note: its ETag, unless that is weak (W/...: If-Range never matches a
    weak one), then its Last-Modified; None when it has neither (the Content-Range's total is checked
    instead)."""
    etag = file.get("etag")
    if isinstance(etag, str) and etag and not etag.startswith("W/"):
        return etag
    modified = file.get("modified")
    return modified if isinstance(modified, str) and modified else None


def fetch_segment(file, start, end, have, out, note, note_path):
    """One range of a file (from `have` bytes into it), appended to the download. If-Range (if_range): a
    file that changed answers whole (200), which is never glued onto the old one (Changed); nor is a piece
    of a file whose size is not the note's."""
    headers = {"User-Agent": USER_AGENT, "Range": f"bytes={start + have}-{end - 1}"}
    condition = if_range(file)
    if condition:
        headers["If-Range"] = condition
    request = urllib.request.Request(file["url"], headers=headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        found = _CONTENT_RANGE.fullmatch(response.headers.get("Content-Range", "").strip())
        if response.status != 206 or not found or int(found.group(3)) != file.get("size"):
            raise Changed()
        if int(found.group(1)) != start + have or int(found.group(2)) != end - 1:
            raise Damaged("the map's server sent a piece that does not fit; press Download to start again"
                          f"\nasked for bytes {start + have}-{end - 1}, got {response.headers.get('Content-Range')}")
        sent = noted = said = time.monotonic()
        while chunk := response.read(min(1 << 20, end - start - have)):
            out.write(chunk)
            have += len(chunk)
            note["done"] += len(chunk)
            now = time.monotonic()
            if now - sent >= PROGRESS_EVERY_SECOND:
                sent = now
                progress(note["done"], note["size"], "Downloading")
            if now - noted >= NOTE_EVERY:
                noted = now
                out.flush()
                write_note(note_path, note)
            if now - said >= PROGRESS_SECONDS:
                said = now
                say(f"  {note['done'] * 100 // max(note['size'], 1):>3}%  {gigabytes(note['done'])}"
                    f" of {gigabytes(note['size'])}")
            if have >= end - start:
                break
    return have


def download_ranges(part_path, note_path, note):
    """Every segment the note names, one after another, appended to the download; one connection at a time.
    A dropped connection is tried again after 30 s, 2 min and 5 min (counted afresh once a segment is
    whole, or once an attempt brought GOOD_ATTEMPT_BYTES); after that the download pauses (Paused), kept for
    Resume."""
    tries = 0
    with open(part_path, "ab") as out:
        while True:
            out.flush()
            have_all = part_path.stat().st_size
            if have_all > note["size"]:
                raise Damaged("the download came out longer than it should; press Download to start again")
            note["done"] = have_all
            if have_all == note["size"]:
                break
            # The segment the download stopped in, and how far into it.
            before, at = 0, 0
            for at, (_part, start, end) in enumerate(note["segments"]):
                if before + (end - start) > have_all:
                    break
                before += end - start
            part, start, end = note["segments"][at]
            note["segments_done"] = at
            file = note["files"][part]
            try:
                fetch_segment(file, start, end, have_all - before, out, note, note_path)
                out.flush()
                if part_path.stat().st_size == before + (end - start):
                    tries = 0
                    note["segments_done"] = at + 1
                    write_note(note_path, note)
                    continue
                raise ConnectionError(f"the connection ended inside range {at + 1} of {len(note['segments'])}")
            except urllib.error.HTTPError as problem:
                if problem.code == 416:
                    raise Changed() from None
                if not transient(problem):
                    # Kept for Resume: a refusal (403, 404 ...) may pass, and what arrived is still good.
                    raise Paused(f"the map's server answered with an error (HTTP {problem.code});"
                                 " press Resume to try again later") from None
                reason = problem
            except (Failure, Changed):
                raise
            except Exception as problem:
                if not transient(problem):
                    raise
                reason = problem
            out.flush()
            write_note(note_path, note)
            attempt_began = have_all
            have_all = part_path.stat().st_size
            if have_all - attempt_began >= GOOD_ATTEMPT_BYTES:
                tries = 0                 # this attempt got somewhere: a drop now and then is no reason to pause
            if tries >= len(RETRY_WAITS):
                raise Paused(f"the connection to the map's server dropped {tries + 1} times, at"
                             f" {gigabytes(have_all)} of {gigabytes(note['size'])}; press Resume to carry on") from None
            wait = RETRY_WAITS[tries]
            tries += 1
            say(f"The connection dropped at {gigabytes(have_all)} of {gigabytes(note['size'])}"
                f" ({type(reason).__name__}): trying again in {wait_words(wait)}, try {tries} of {len(RETRY_WAITS)}.")
            progress(have_all, note["size"], "Waiting to try again")
            time.sleep(wait)
    write_note(note_path, note)
    progress(note["size"], note["size"], "Downloading")


def still_the_same(note):
    """Whether the files on the server are still the ones the note names (one HEAD each: ETag and size)."""
    for file in note["files"].values():
        request = urllib.request.Request(file["url"], method="HEAD", headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(request, timeout=60) as response:
            length = response.headers.get("Content-Length", "")
            if (response.headers.get("ETag") != file.get("etag")
                    or not length.isdigit() or int(length) != file.get("size")):
                return False
    return True


def convert_seabed(source, note_path, out_part, packs, maxzoom):
    """tools/make_seabed.py as the "Converting" step: its @progress lines and sentences passed on. It is tied
    to this script like pmtiles, so that it never outlives a Cancel or a Pause. The download stays until the
    pack is in place (a Pause, a close or a disk error while the pack is written keeps it for Resume); the
    disk check counts the download, the tiles and the pack together."""
    say("Converting the depths into map tiles on this PC (some minutes) ...")
    command = [sys.executable, "-u", str(SEABED_CONVERTER), str(source), str(note_path), str(out_part),
               "--maxzoom", str(maxzoom), "--work", str(packs)]
    if PROGRESS:
        command.append("--progress")
    run_converter(command)


def convert_satellite(source, note_path, out_part, maxzoom):
    """tools/make_satellite.py as the "Converting" step: the tiles copied unchanged from the download into the
    pack, in the pack's order. Tied to this script and keeping the download until the pack is in place, as the
    seabed's."""
    say("Copying the pictures into the map on this PC (a few minutes; longer on an older hard disk) ...")
    command = [sys.executable, "-u", str(SATELLITE_CONVERTER), str(source), str(note_path), str(out_part),
               "--maxzoom", str(maxzoom)]
    if PROGRESS:
        command.append("--progress")
    run_converter(command)


def run_converter(command):
    """A converter of this folder, its lines passed on. Exit code 1: what was downloaded cannot be used
    (Damaged); any other failure (memory, the disk) keeps the download."""
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                               text=True, encoding="utf-8", errors="replace", creationflags=NO_WINDOW,
                               env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    failed = None
    try:
        if sys.platform == "win32":
            end_with_this_script(process)
        for line in process.stdout:
            line = line.rstrip()
            if line.startswith("@progress "):
                if PROGRESS:
                    print(line, flush=True)
            elif line.startswith("FAILED: "):
                failed = line[len("FAILED: "):]
            elif line and line != "SUCCESS":
                say(line)
        code = process.wait()
    finally:
        if process.poll() is None:  # interrupted: do not leave it converting
            process.kill()
            process.wait()
    if code != 0:
        sentence = failed or "the map could not be converted; press Download to try again"
        # Exit 1 with a FAILED line: what was downloaded cannot be used (thrown away). Exit 1 without one is a
        # crash of the converter itself (a Python error): the download is kept for Resume.
        raise (Damaged if code == 1 and failed is not None else Failure)(sentence)


def throw_away(part, note_path):
    """Delete a download that can never be used, and its note. A file another program holds open stays (the
    fresh download overwrites it later)."""
    for path in (part, note_path):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def room_of(packs, entry, size, have, satellite):
    """(free space, room needed) for a map downloaded in ranges: the room it needs on the disk beyond the
    `have` bytes that have arrived."""
    free = free_bytes(packs)
    # The satellite's pack is about as big as its download: twice the download, also for a rebuilt file.
    made = 2 * size if satellite else size + entry.get("kept_bytes", 0)
    room = max(mapcatalog.room_needed(entry), made) - have
    return free, room


def enough_room(free, room):
    """Failure when the disk cannot hold the room needed plus the spare."""
    if free < room + SPARE_BYTES:
        raise Failure(f"not enough disk space: the map needs {gigabytes(room)} while it is converted, plus"
                      f" {gigabytes(SPARE_BYTES)} spare, and {gigabytes(free)} is free")


def fetch_ranges(home, entry, dry_run, resume):
    """A map downloaded in ranges of its own, then converted (the seabed, the satellite): Pause and Resume,
    retries, If-Range."""
    satellite = entry["kind"] == "satellite"
    packs = home / "packs"
    final = packs / mapcatalog.file_name(entry["id"])
    if final.exists():
        say(f"{final.name} is already installed. Delete it first to download a fresh one.")
        return
    packs.mkdir(parents=True, exist_ok=True)
    part = packs / mapcatalog.download_name(entry["id"])
    note_path = packs / mapcatalog.download_note_name(entry["id"])
    note = read_note(note_path) if resume else None
    have = part.stat().st_size if part.is_file() else 0
    progress(have if note else 0, note["size"] if note else 0, "Measuring")
    fresh = None
    if note is not None and part.is_file() and mapcatalog.note_fits(note, entry) and have <= note["size"]:
        if have == note["size"]:
            # Every byte is here: only the conversion is left, which needs no server (nor its files unchanged).
            say("The download is complete: only the conversion is left.")
        elif not still_the_same(note):
            say("The files on the map's server have changed since the download began: starting again from zero.")
            # What arrived can never be used: thrown away now, so that it neither takes the room the fresh
            # download needs nor stays offered for Resume when measuring again fails.
            throw_away(part, note_path)
            note = None
    elif resume:
        say("Nothing to resume: starting from zero.")
        note = None
    if note is None:
        files, segments, prefixes = measure(entry)
        size = sum(end - start for _part, start, end in segments)
        note = {"id": entry["id"], "level": entry.get("level", 0), "files": files, "segments": segments,
                "size": size, "done": 0, "segments_done": 0}
        fresh = prefixes
        have = 0
    # The kind's first file: its date is the pack's build (VersaTiles sends none: today).
    first = note["files"]["imagery" if satellite else "grid"]
    if satellite:
        say(f"VersaTiles satellite file: {gigabytes(note['size'])} to download ({len(note['segments'])} ranges),"
            f" copied on this PC into a map to zoom {entry['maxzoom']}")
    else:
        say(f"GEBCO grid of {build_of(first.get('modified'))}: {gigabytes(note['size'])} to download"
            f" ({len(note['segments'])} ranges of two files), converted on this PC to a map to zoom"
            f" {entry['maxzoom']}")
    progress(have, note["size"], "Checking the disk")
    free, room = room_of(packs, entry, note["size"], have, satellite)
    say(f"Download: {gigabytes(note['size'])}; the disk needs about {gigabytes(room)} more while it is"
        f" downloaded and converted. Free disk space: {gigabytes(free)}.")
    if dry_run:
        return
    enough_room(free, room)

    lock = packs / "download.lock"
    try:
        held = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY)
    except FileExistsError:
        raise Failure("another pack download is running (another window, or the tool by hand?);"
                      " let it finish, then try again") from None
    out_part = final.with_name(final.name + ".part")
    try:
        ensure_assets(home)
        for changed in range(3):
            if fresh is not None:
                if part.exists() and not resume:
                    say("An unfinished download of this map was thrown away: starting from zero"
                        " (--resume carries one on).")
                # The bytes measuring read are already here: they are the download's first ranges.
                with open(part, "wb") as out:
                    for chunk in fresh:
                        out.write(chunk)
                note["done"] = sum(map(len, fresh))
                write_note(note_path, note)
            elif have < note["size"]:
                say(f"Resuming at {gigabytes(have)} of {gigabytes(note['size'])}.")
                write_note(note_path, note)
            progress(note["done"] if fresh else have, note["size"], "Downloading")
            say("Downloading ...")
            started = time.monotonic()
            try:
                download_ranges(part, note_path, note)
                break
            except Changed:
                if changed == 2:
                    raise Damaged("the map's files kept changing on the server while they were downloaded;"
                                  " press Download to try again later") from None
                say("The files on the map's server have changed since the download began: starting again"
                    " from zero.")
                throw_away(part, note_path)
                files, segments, fresh = measure(entry)
                note = {"id": entry["id"], "level": entry.get("level", 0), "files": files, "segments": segments,
                        "size": sum(end - start for _part, start, end in segments), "done": 0, "segments_done": 0}
                # The new file may be bigger (up to the grow limit): the disk is asked again.
                enough_room(*room_of(packs, entry, note["size"], 0, satellite))
                resume = True
        seconds = time.monotonic() - started
        say(f"  downloaded {gigabytes(note['size'])} in {seconds / 60:.1f} min")
        progress(note["size"], note["size"], "Checking")
        if part.stat().st_size != note["size"]:
            raise Damaged("the download was not complete and was thrown away; press Download to try again")
        if satellite:
            # --convert-maxzoom is for the seabed only: the satellite's tests use a made-up file of every zoom.
            maxzoom = entry["maxzoom"]
            convert_satellite(part, note_path, out_part, maxzoom)
        else:
            maxzoom = entry["maxzoom"] if CONVERT_MAXZOOM is None else CONVERT_MAXZOOM
            convert_seabed(part, note_path, out_part, packs, maxzoom)
        header = read_header(out_part)
        if header is None or header["maxzoom"] != maxzoom or header["type"] != entry["tiles"]:
            raise Failure("the converted map was not complete and was thrown away; press Download to try again")
        kept = out_part.stat().st_size
        progress(kept, kept, "Installing")
        write_sidecar(final, entry, build_of(first.get("modified")), kept, "versatiles" if satellite else "gebco")
        os.replace(out_part, final)
        try:
            part.unlink(missing_ok=True)
            note_path.unlink(missing_ok=True)
        except OSError:
            # The map is installed; the download, held open for a moment by another program, goes at the
            # engine's next start.
            say("The map is installed; its download could not be deleted yet and will be deleted the next time"
                " the app starts.")
    except Damaged:
        part.unlink(missing_ok=True)
        note_path.unlink(missing_ok=True)
        raise
    finally:
        for left in (out_part, packs / f"{entry['id']}.tiles.part"):
            left.unlink(missing_ok=True)
        os.close(held)
    say(f"  saved {final} ({final.stat().st_size:,} bytes); the download was deleted")


# --- small files, checked by their SHA-256 (the tectonic plates) -----------------

def fetch_files(home, entry, dry_run):
    """A map of a few small files pinned by SHA-256 in the catalogue, converted on this PC (the plates)."""
    packs = home / "packs"
    final = packs / mapcatalog.file_name(entry["id"])
    if final.exists():
        say(f"{final.name} is already installed. Delete it first to download a fresh one.")
        return
    files = entry["address"]["files"]
    size = sum(one["bytes"] for one in files)
    progress(0, size, "Checking the disk")
    packs.mkdir(parents=True, exist_ok=True)
    free = free_bytes(packs)
    say(f"{entry['name']}: {len(files)} files, {gigabytes(size)}. Free disk space: {gigabytes(free)}.")
    if dry_run:
        return
    if free < size * 3 + SPARE_BYTES:
        raise Failure(f"not enough disk space: {gigabytes(SPARE_BYTES)} must stay free, and {gigabytes(free)} is free")
    lock = packs / "download.lock"
    try:
        held = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_TEMPORARY)
    except FileExistsError:
        raise Failure("another pack download is running (another window, or the tool by hand?);"
                      " let it finish, then try again") from None
    parts = [packs / f"{entry['id']}.{one['part']}.part" for one in files]
    out_part = final.with_name(final.name + ".part")
    try:
        done = 0
        progress(0, size, "Downloading")
        say("Downloading ...")
        for one, target in zip(files, parts):
            digest = download(source_url(one["url"]), target)
            done += target.stat().st_size
            progress(done, size, "Downloading")
            expected = TEST_PINS.get(one["part"], one["sha256"])
            if digest != expected:
                raise Failure("the map's server sent a different file than the one this app knows; nothing was"
                              " installed (a newer version of the app may know the new file)"
                              f"\n{one['url']}: SHA-256 {digest}, expected {expected}")
        progress(size, size, "Checking")
        command = [sys.executable, "-u", str(PLATES_CONVERTER), "--plates", str(parts[0]), "--steps", str(parts[1]),
                   "--out", str(out_part)]
        if PROGRESS:
            command.append("--progress")
        run_converter(command)
        kept = out_part.stat().st_size
        progress(kept, kept, "Installing")
        write_sidecar(final, entry, build_of(None), kept, "pb2002")
        os.replace(out_part, final)
    finally:
        for left in (*parts, out_part):
            left.unlink(missing_ok=True)
        os.close(held)
    say(f"  saved {final} ({final.stat().st_size:,} bytes)")


def write_sidecar(final, entry, build, size, source="protomaps"):
    """<id>.json beside the pack: where it came from. No path of this PC."""
    record = {"catalog": entry["id"] if mapcatalog.entry(entry["id"]) else None,
              "build": build[:8], "source": source, "bytes": size,
              "fetched": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    sidecar = final.with_suffix(".json")
    staging = sidecar.with_name(sidecar.name + ".tmp")
    staging.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    os.replace(staging, sidecar)


# --- listing -----------------------------------------------------------------

TILE_TYPES = {1: "vector", 2: "png", 3: "jpeg", 4: "webp", 5: "avif"}


def read_header(path):
    """The few PMTiles (version 3) header fields MAATS cares about, or None."""
    with open(path, "rb") as source:
        return header_of(source.read(127))


def header_of(header):
    """The same fields from the first 127 bytes of a PMTiles file, or None."""
    if len(header) < 127 or header[:7] != b"PMTiles" or header[7] != 3:
        return None
    west, south, east, north = (value / 1e7 for value in struct.unpack_from("<4i", header, 102))
    return {
        "type": TILE_TYPES.get(header[99], "unknown"),
        "minzoom": header[100],
        "maxzoom": header[101],
        "bounds": (west, south, east, north),
    }


def list_packs(home):
    packs = home / "packs"
    files = sorted(packs.glob("*.pmtiles"))
    if not files:
        say(f"No packs installed in {packs}")
        return
    say(f"Packs in {packs}:")
    for path in files:
        header = read_header(path)
        size = path.stat().st_size
        if header is None:
            say(f"  {path.stem:<14} not a PMTiles version 3 file  {gigabytes(size)}")
            continue
        say(
            f"  {path.stem:<14} zoom {header['minzoom']}-{header['maxzoom']:<3}"
            f" {header['type']:<7} {gigabytes(size):>9}  ({size:,} bytes)"
        )


# --- command line ------------------------------------------------------------

def parse_arguments(argv=None):
    parser = argparse.ArgumentParser(description="Download a Planeteer - MAATS map pack and its fonts and symbols.")
    parser.add_argument("command", nargs="?", choices=["fetch", "list"], default="fetch",
                        help="fetch (the default) or list the installed packs")
    parser.add_argument("--home", help="data folder (default: MAATS_HOME, else %%LOCALAPPDATA%%\\MAATS)")
    parser.add_argument("--pack", choices=[entry["id"] for entry in mapcatalog.ready()], metavar="ID",
                        help="a map of the Map library: " + ", ".join(
                            f"{entry['id']} ({entry['name']})" for entry in mapcatalog.ready()))
    parser.add_argument("--maxzoom", type=int, choices=range(0, 16), metavar="N",
                        help="deepest zoom to store, 0 to 15 (8 is 0.6 GB, 10 is 3.8 GB, 11 is 8 GB);"
                             " the same as --pack world-zN")
    parser.add_argument("--dry-run", action="store_true", help="print the pack size and stop")
    parser.add_argument("--assets-only", action="store_true", help="fetch only the fonts and symbols")
    parser.add_argument("--progress", action="store_true",
                        help="print @progress lines for a progress bar (the Settings panel uses this)")
    parser.add_argument("--resume", action="store_true",
                        help="carry on a paused download (only maps downloaded in ranges: the seabed, the satellite)")
    parser.add_argument("--base-url", help=argparse.SUPPRESS)   # tests only: a stand-in on this PC
    parser.add_argument("--retry-waits", help=argparse.SUPPRESS)  # tests only: "0.1,0.1,0.1"
    parser.add_argument("--convert-maxzoom", type=int, choices=range(0, 7), help=argparse.SUPPRESS)  # tests only
    parser.add_argument("--tool", help=argparse.SUPPRESS)       # tests only: a stand-in for pmtiles
    parser.add_argument("--test-pins", help=argparse.SUPPRESS)  # tests only: "part=sha256,..." of made-up files
    parser.add_argument("--test-free-bytes", type=int, help=argparse.SUPPRESS)  # tests only: the free space
    arguments = parser.parse_args(argv)
    if arguments.command == "fetch" and not arguments.assets_only:
        if arguments.pack is None and arguments.maxzoom is None:
            parser.error("give --pack ID or --maxzoom N (or --assets-only, or the command 'list')")
        if arguments.pack is not None and arguments.maxzoom is not None:
            parser.error("give --pack ID or --maxzoom N, not both")
        if arguments.resume and (arguments.pack is None or mapcatalog.entry(arguments.pack) is None
                                 or not mapcatalog.can_resume(mapcatalog.entry(arguments.pack))):
            parser.error("--resume is only for a map downloaded in ranges (a cut cannot pause or resume)")
    if arguments.retry_waits:
        try:
            arguments.retry_waits = tuple(float(wait) for wait in arguments.retry_waits.split(","))
        except ValueError:
            parser.error("--retry-waits takes seconds separated by commas")
    if arguments.base_url:
        parts = urllib.parse.urlsplit(arguments.base_url)
        if parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost"):
            parser.error("--base-url is for tests only and must be http://127.0.0.1:<port>/")
        if not arguments.base_url.endswith("/"):
            arguments.base_url += "/"
    if arguments.test_pins:
        if not arguments.base_url:
            parser.error("--test-pins is for tests only and needs --base-url")
        try:
            arguments.test_pins = dict(pin.split("=", 1) for pin in arguments.test_pins.split(","))
        except ValueError:
            parser.error("--test-pins takes part=sha256 pairs separated by commas")
    if arguments.test_free_bytes is not None:
        if not arguments.base_url:
            parser.error("--test-free-bytes is for tests only and needs --base-url")
        if arguments.test_free_bytes < 0:
            parser.error("--test-free-bytes takes a number of bytes")
    return arguments


_DISK_FULL_ERRORS = {112, 39}     # Windows: ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL


def plain_failure(problem):
    """The one plain sentence for what went wrong, and the details (printed
    before it, for a run by hand). The Map library shows only the sentence."""
    if isinstance(problem, Failure):
        first, *details = str(problem).splitlines() or ["stopped"]
        return first.rstrip(":"), details
    details = [f"{type(problem).__name__}: {problem}"]
    if isinstance(problem, urllib.error.HTTPError):
        return (f"the map's server answered with an error (HTTP {problem.code});"
                " press Download to try again later"), details
    if isinstance(problem, OSError) and (getattr(problem, "winerror", None) in _DISK_FULL_ERRORS
                                         or problem.errno == errno.ENOSPC):
        return "the disk became full; free some space, then press Download again", details
    if isinstance(problem, (urllib.error.URLError, ConnectionError, TimeoutError, http.client.HTTPException,
                            ssl.SSLError)):
        return ("could not reach the map's server; check the internet connection,"
                " then press Download again"), details
    if isinstance(problem, zipfile.BadZipFile):
        return "the fonts and symbols arrived damaged; press Download to try again", details
    if isinstance(problem, ValueError):
        return ("the map's server sent something that could not be read;"
                " press Download to try again later"), details
    reason = getattr(problem, "strerror", None) or "Windows refused"
    return f"a file in the data folder could not be written or read ({reason}); press Download to try again", details


def main(argv=None):
    global PROGRESS, TOOL_OVERRIDE, RETRY_WAITS, CONVERT_MAXZOOM, TEST_PINS, TEST_FREE_BYTES
    arguments = parse_arguments(argv)
    PROGRESS = arguments.progress
    CONVERT_MAXZOOM = arguments.convert_maxzoom
    TEST_PINS = arguments.test_pins or {}
    TEST_FREE_BYTES = arguments.test_free_bytes
    if arguments.retry_waits:
        RETRY_WAITS = arguments.retry_waits
    if arguments.base_url:
        use_base_url(arguments.base_url)
    if arguments.tool:
        TOOL_OVERRIDE = Path(arguments.tool)
    try:
        home = data_home(arguments.home)
        if arguments.command == "list":
            list_packs(home)
            return 0
        say(f"Data folder: {home}")
        if arguments.assets_only:
            ensure_assets(home)
        else:
            pack_id = arguments.pack or f"world-z{arguments.maxzoom}"
            entry = pack_entry(pack_id)
            if entry.get("method") == "ranges+convert":
                fetch_ranges(home, entry, arguments.dry_run, arguments.resume)
            elif entry.get("method") == "files+convert":
                fetch_files(home, entry, arguments.dry_run)
            else:
                exe = ensure_tool(home)
                fetch_pack(home, exe, pack_id, arguments.dry_run)
    except Paused as paused:
        say(f"PAUSED: {paused}")
        return PAUSED_CODE
    except KeyboardInterrupt:
        say("FAILED: stopped before it finished; nothing half-done was kept")
        return 1
    except (Failure, OSError, zipfile.BadZipFile, ValueError, http.client.HTTPException) as problem:
        # The details first, so that the last line is the one plain sentence.
        first, details = plain_failure(problem)
        for line in details:
            if line.strip():
                say(f"  {line.strip()}")
        say(f"FAILED: {first}")
        return 1
    say("SUCCESS: dry run only, nothing was downloaded" if arguments.dry_run else "SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
