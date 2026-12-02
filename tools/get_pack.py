"""Download a Planitir - MAATS map pack, and the fonts and symbols the map needs.

    python tools/get_pack.py --maxzoom 10       whole world to zoom 10
    python tools/get_pack.py --maxzoom 10 --dry-run   only say how big it is
    python tools/get_pack.py --assets-only      fonts and symbols only
    python tools/get_pack.py list               what is installed

Everything goes into the MAATS data folder (see docs/PACKS.md), never into
the repository. Standard library only. Windows x86_64 only, because that is
the build of the pmtiles tool it fetches.
"""

import argparse
import ctypes
import hashlib
import json
import os
import posixpath
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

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
BUILDS_URL = "https://build-metadata.protomaps.dev/builds.json"
BUILD_HOST = "https://build.protomaps.com/"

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

SPARE_BYTES = 5 * 10**9  # disk space that must stay free after a pack lands
PROGRESS_SECONDS = 15


class Failure(Exception):
    """Something went wrong that the user should read as one plain line."""


def say(text=""):
    print(text, flush=True)


def gigabytes(count):
    return f"{count / 1e9:.2f} GB" if count >= 1e9 else f"{count / 1e6:.0f} MB"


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
        result = subprocess.run([str(exe), "version"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    found = re.search(r"\d+\.\d+\.\d+", result.stdout + result.stderr)
    return found.group(0) if found else None


def ensure_tool(home):
    """Return the path of pmtiles.exe, fetching the pinned version if needed."""
    if sys.platform != "win32":
        raise Failure("this tool fetches the Windows build of pmtiles and only runs on Windows")
    exe = home / "bin" / "pmtiles.exe"
    if exe.exists() and tool_version(exe) == PMTILES_VERSION:
        return exe

    say(f"Fetching the pmtiles tool {PMTILES_VERSION} ...")
    exe.parent.mkdir(parents=True, exist_ok=True)
    archive = exe.with_name("pmtiles.zip.part")
    try:
        if download(PMTILES_URL, archive) != PMTILES_SHA256:
            raise Failure("the pmtiles tool download does not match its pinned checksum")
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
                    raise Failure(f"the assets download has no {remote}") from None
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
        raise Failure("the Protomaps build list names no dated world file")
    return max(dated)


def pack_size(exe, url, target, maxzoom):
    """Ask pmtiles how big the pack will be, without downloading it."""
    result = subprocess.run(
        [str(exe), "extract", url, str(target), f"--maxzoom={maxzoom}", "--dry-run"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
    )
    found = re.search(r"archive size of ([\d.]+) ?([kMGT]?)B", result.stdout)
    if result.returncode != 0 or not found:
        raise Failure("could not get the pack size from pmtiles:\n" + result.stdout[-1500:])
    scale = {"": 1, "k": 1e3, "M": 1e6, "G": 1e9, "T": 1e12}[found.group(2)]
    return int(float(found.group(1)) * scale)


def log_tail(log_path):
    """The end of the pmtiles log, with its redrawn bar split into lines."""
    with open(log_path, "rb") as log:
        log.seek(max(0, log_path.stat().st_size - 2000))
        return log.read().decode("utf-8", "replace").replace("\r", "\n")


def progress_line(log_path):
    """The newest state of the pmtiles progress bar, as one plain line."""
    bars = re.findall(r"(\d+)% \|[^(\n]*\(([^)\n]*)\) \[[^:\n]*:([^\]\n]*)\]", log_tail(log_path))
    if not bars:
        return None
    percent, amounts, left = bars[-1]
    return f"  {percent:>3}%  {amounts}, about {left} left"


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
        raise Failure(f"could not tie the download to this script (Windows error {ctypes.get_last_error()})")
    # The job handle is deliberately never closed: it must live as long as this script.


def extract(exe, url, part, maxzoom):
    """Run the download, printing one plain progress line now and then.

    pmtiles reserves the whole file at the start, so the file's size says
    nothing about progress. Its own progress bar redraws many times a second,
    so that goes to a log file and only the newest state is printed.
    """
    started = time.monotonic()
    with tempfile.TemporaryDirectory() as folder:
        log_path = Path(folder) / "pmtiles.log"
        with open(log_path, "wb") as log:
            process = subprocess.Popen(
                [str(exe), "extract", url, str(part), f"--maxzoom={maxzoom}"],
                stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                end_with_this_script(process)
                while True:
                    try:
                        process.wait(timeout=PROGRESS_SECONDS)
                        break
                    except subprocess.TimeoutExpired:
                        line = progress_line(log_path)
                        if line:
                            say(line)
            finally:
                if process.poll() is None:  # interrupted: do not leave it downloading
                    process.kill()
                    process.wait()
        if process.returncode != 0:
            raise Failure("pmtiles extract failed:\n" + log_tail(log_path)[-1500:])
    return time.monotonic() - started


def fetch_pack(home, exe, maxzoom, dry_run):
    packs = home / "packs"
    final = packs / f"world-z{maxzoom}.pmtiles"
    if final.exists():
        say(f"{final.name} is already installed. Delete it first to download a fresh one.")
        return

    build = newest_build()
    url = BUILD_HOST + build
    say(f"Protomaps build {build[:8]}, whole world, zoom 0 to {maxzoom}")
    packs.mkdir(parents=True, exist_ok=True)
    part = final.with_name(final.name + ".part")
    size = pack_size(exe, url, part, maxzoom)
    free = shutil.disk_usage(packs).free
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
        raise Failure(f"another pack download is running ({lock} exists)") from None
    try:
        part.unlink(missing_ok=True)
        say("Downloading ...")
        seconds = extract(exe, url, part, maxzoom)
        header = read_header(part)
        if header is None or header["maxzoom"] != maxzoom:
            raise Failure("the downloaded file is not a complete pack")
        os.replace(part, final)
    finally:
        part.unlink(missing_ok=True)
        os.close(held)
    arrived = final.stat().st_size
    say(
        f"  saved {final} ({arrived:,} bytes) in {seconds / 60:.1f} min,"
        f" {arrived / seconds / 1e6:.1f} MB/s"
    )


# --- listing -----------------------------------------------------------------

TILE_TYPES = {1: "vector", 2: "png", 3: "jpeg", 4: "webp", 5: "avif"}


def read_header(path):
    """The few PMTiles (version 3) header fields MAATS cares about, or None."""
    with open(path, "rb") as source:
        header = source.read(127)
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

def parse_arguments():
    parser = argparse.ArgumentParser(description="Download a Planitir - MAATS map pack and its fonts and symbols.")
    parser.add_argument("command", nargs="?", choices=["fetch", "list"], default="fetch",
                        help="fetch (the default) or list the installed packs")
    parser.add_argument("--home", help="data folder (default: MAATS_HOME, else %%LOCALAPPDATA%%\\MAATS)")
    parser.add_argument("--maxzoom", type=int, choices=range(0, 16), metavar="N",
                        help="deepest zoom to store, 0 to 15 (8 is 0.6 GB, 10 is 3.8 GB, 11 is 8 GB)")
    parser.add_argument("--dry-run", action="store_true", help="print the pack size and stop")
    parser.add_argument("--assets-only", action="store_true", help="fetch only the fonts and symbols")
    arguments = parser.parse_args()
    if arguments.command == "fetch" and not arguments.assets_only and arguments.maxzoom is None:
        parser.error("give --maxzoom N (or --assets-only, or the command 'list')")
    return arguments


def main():
    arguments = parse_arguments()
    try:
        home = data_home(arguments.home)
        if arguments.command == "list":
            list_packs(home)
            return 0
        say(f"Data folder: {home}")
        if arguments.assets_only:
            ensure_assets(home)
        else:
            exe = ensure_tool(home)
            fetch_pack(home, exe, arguments.maxzoom, arguments.dry_run)
            if not arguments.dry_run:
                ensure_assets(home)
    except KeyboardInterrupt:
        say("FAILED: stopped before it finished; nothing half-done was kept")
        return 1
    except (Failure, OSError, zipfile.BadZipFile, ValueError) as problem:
        say(f"FAILED: {problem}")
        return 1
    say("SUCCESS: dry run only, nothing was downloaded" if arguments.dry_run else "SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
