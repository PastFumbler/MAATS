"""Build the release of Planeteer - MAATS: MAATS-windows-x64.zip and SHA256SUMS.txt.

    python tools/make_release.py                      build into dist-release\\ (git-ignored)
    python tools/make_release.py --out DIR            build into DIR instead
    python tools/make_release.py --tag v0.2.0         build, refusing unless the tag names this version
    python tools/make_release.py --check-tag v0.2.0   only check that the tag names this version
                                                      and that the notes have its entry
    python tools/make_release.py --release-notes v0.2.0
                                                      write <out>\\release-notes.md, the text of the
                                                      release on GitHub, from the notes
    python tools/make_release.py --allow-dirty        a trial build from uncommitted files
                                                      (release.json then says "-dirty")

What goes in (docs/ARCHITECTURE.md, "Installing"):

    Planitir-MAATS\\                  the zip's top folder (the name from before the rename,
                                      which 0.2.x checks for); installed as Planeteer-MAATS
      Install.cmd, install.ps1, uninstall.ps1, README-FIRST.txt     from installer\\
      release.json                    {"version", "commit", "python"}
      LICENSE, THIRD-PARTY-NOTICES.txt
      runtime\\                        python.org's embeddable Python + Lib\\site-packages
        Planeteer-MAATS.exe           a copy of pythonw.exe with the app's logo as its icon
        Planitir-MAATS.exe            the same under the name from before the rename (0.2.x
                                      checks for it; shortcuts made before it open it)
        python314._pth
      app\\                            run.py, LICENSE, engine\\, tools\\get_pack.py and
                                      get_places.py (files known to git only),
                                      window\\dist\\ (the release page build), planeteer.ico
                                      and planitir.ico (the same, for shortcuts made before
                                      the rename)

Everything downloaded is pinned and checked by its SHA-256: the embeddable
Python below, the packages in requirements-runtime.txt. Downloads are kept in
<out>\\cache, so a second build asks for nothing. A deny list refuses the zip
if anything private or for developers got in (keys, settings, maps, source
maps, tests, private notes). Last, the zip is unpacked into a scratch folder
and its own Python starts the engine (--no-window --source fake) until the
page answers 200.

Every version has its entry at the top of engine/data/whats-new.json ("What's
new"): a build for a tag, and --check-tag, refuse a version without one. The
notes are checked with engine/whatsnew.py, loaded by its path (the engine is
not imported); --release-notes writes that entry between the markers the app
reads back from GitHub, for the Release workflow (`gh release create
--notes-file`).

Needs git, and Node with window\\node_modules installed (npm ci); --npm-ci
runs that first. The icon is made from the logo by tools/make_icon.py, which
also needs Microsoft Edge (as the window tests do).
"""

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "tools"))
import make_icon  # noqa: E402  (beside this file)

ZIP_NAME = "MAATS-windows-x64.zip"          # never renamed: the README's link and every installed copy use it
SUMS_NAME = "SHA256SUMS.txt"
# The zip's top folder keeps its name from before the rename to "Planeteer - MAATS"
# (6 December 2026): the 0.2.x versions check for it, and for runtime\Planitir-MAATS.exe,
# before they update. Once every copy runs 0.3.0 or later (which takes either name),
# a release may name it Planeteer-MAATS and drop the FORMER_* copies.
TOP = "Planitir-MAATS"
EXE_NAME = "Planeteer-MAATS.exe"
FORMER_EXE_NAME = "Planitir-MAATS.exe"
FORMER_ICON_NAME = "planitir.ico"
RELEASE_FILE = "release.json"
RELEASE_NOTES_NAME = "release-notes.md"     # the text of the release on GitHub (--release-notes)
NOTES_PATH = "engine/data/whats-new.json"
NOTICES_FILE = "THIRD-PARTY-NOTICES.txt"
PAGE_LICENSES = "THIRD-PARTY-LICENSES.txt"  # written by window/build.mjs --release

# python.org's "Windows embeddable package (64-bit)", signed by the Python
# Software Foundation; the SHA-256 is the one on python.org's release page.
PYTHON_VERSION = "3.14.10"
PYTHON_URL = f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-embed-amd64.zip"
PYTHON_SHA256 = "90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159"
PTH_NAME = "python314._pth"
# Where the small Python looks for modules: its own library, its folder, the
# packages, and the app (so "from engine import ..." works). Isolated: the
# PC's PYTHON* settings and the user's own packages are never used.
PTH_LINES = ("python314.zip", ".", r"Lib\site-packages", r"..\app", "import site")

INSTALLER_FILES = ("Install.cmd", "install.ps1", "uninstall.ps1", "README-FIRST.txt")
APP_TOOLS = ("tools/get_pack.py", "tools/get_places.py",     # started by the engine (mapjob, placejob)
             "tools/cogtiff.py", "tools/make_seabed.py",     # and by get_pack.py (the seabed,
             "tools/versatiles.py", "tools/make_satellite.py",  # the satellite
             "tools/make_plates.py")                        # and the tectonic plates)
DOWNLOAD_HOSTS = ("https://files.pythonhosted.org/", "https://www.python.org/ftp/python/")
MOST_BYTES = 200 * 1024 * 1024                              # no single download is near this

# Never in the zip, wherever they are (lower case). Nor any Markdown file
# outside app/engine/ (the cameras' README is part of the engine; notes are not).
DENY_NAMES = {"keys.json", "settings.json", ".git", ".github", ".venv", "node_modules",
              "__pycache__", "tests", "docs", ".env", "desktop.ini", "thumbs.db"}
DENY_SUFFIXES = (".map", ".pmtiles", ".mbtiles", ".part", ".token", ".pyc", ".tmp")
NOTES_ALLOWED_UNDER = "app/engine/"


class BuildError(Exception):
    """The build cannot go on; the message says why in plain words."""


@dataclass(frozen=True)
class Pin:
    name: str
    url: str
    sha256: str

    @property
    def filename(self) -> str:
        return self.url.rsplit("/", 1)[-1]


# ---------------------------------------------------------------- versions

def read_version(repo: Path = REPO) -> str:
    """engine.__version__, read from the file (the engine is not imported)."""
    text = (repo / "engine" / "__init__.py").read_text(encoding="utf-8")
    found = re.search(r'^__version__ = "([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})"$', text, re.M)
    if not found:
        raise BuildError("engine/__init__.py has no __version__ of the form X.Y.Z")
    return found.group(1)


def tag_problem(tag: str, version: str) -> str | None:
    """Why a release tag cannot be used for this version, or None."""
    # Plain digits only: \d would take any script's digits.
    if not re.fullmatch(r"v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", tag or ""):
        return f"the tag {tag!r} is not of the form vX.Y.Z"
    if tag != f"v{version}":
        return f"the tag {tag} does not match the app's version {version} (engine/__init__.py)"
    return None


def _whatsnew(repo: Path = REPO):
    """engine/whatsnew.py of the copy being built (`repo`; this tool's own copy when that has none), loaded
    by its path, so that its notes are judged by its own rules: standard library only, and nothing of the
    engine package (which is not imported here)."""
    rules = repo / "engine" / "whatsnew.py"
    if not rules.is_file():
        rules = REPO / "engine" / "whatsnew.py"
    spec = importlib.util.spec_from_file_location("maats_whatsnew", rules)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def notes_problem(repo: Path, version: str) -> str | None:
    """Why the notes of `repo` (engine/data/whats-new.json) cannot go with this version, or None."""
    try:
        raw = json.loads((repo / NOTES_PATH).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return f"{NOTES_PATH} has no entry for {version}: the file is missing"
    except (OSError, ValueError, RecursionError):
        return f"{NOTES_PATH} could not be read as JSON"
    problems = _whatsnew(repo).notes_problems(raw, version)
    return f"{NOTES_PATH}: " + "; ".join(problems[:5]) if problems else None


def release_notes(repo: Path, version: str) -> str:
    """The text of the release on GitHub: the version's notes between the markers, and how to install."""
    problem = notes_problem(repo, version)
    if problem:
        raise BuildError(problem)
    entry = json.loads((repo / NOTES_PATH).read_text(encoding="utf-8"))["notes"][0]
    return _whatsnew(repo).release_body(version, entry["lines"])


# ---------------------------------------------------------------- the app's own files

def git(repo: Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8")
    if done.returncode:
        raise BuildError(f"git {' '.join(args)} failed: {done.stderr.strip()}")
    return done.stdout


def is_app_file(path: str) -> bool:
    """Whether a file known to git goes into app\\ (paths with forward slashes)."""
    return path in ("run.py", "LICENSE") or path.startswith("engine/") or path in APP_TOOLS


def app_files(repo: Path, allow_dirty: bool) -> tuple[list[str], str]:
    """The app's files known to git (committed, or new and not ignored), and
    the commit they come from. Refuses uncommitted changes unless allowed."""
    changes = git(repo, "status", "--porcelain", "--untracked-files=all").strip()
    if changes and not allow_dirty:
        raise BuildError("there are uncommitted changes (git status); commit them, or pass --allow-dirty "
                         "for a trial build")
    commit = git(repo, "rev-parse", "HEAD").strip() + ("-dirty" if changes else "")
    listed = git(repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0")
    files = sorted({path for path in listed if path and is_app_file(path) and (repo / path).is_file()})
    return files, commit


# ---------------------------------------------------------------- downloads

def parse_requirements(text: str) -> list[Pin]:
    """requirements-runtime.txt: "name @ <https address> --hash=sha256:<hex>"
    entries (a backslash continues a line). Only PyPI's file host is allowed."""
    pins, seen = [], set()
    for line in text.replace("\\\n", " ").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        found = re.fullmatch(r"([A-Za-z0-9_.-]+)\s*@\s*(\S+)\s+--hash=sha256:([0-9a-f]{64})", line)
        if not found:
            raise BuildError(f"requirements-runtime.txt: cannot read {line[:80]!r}")
        name, url, digest = found.groups()
        if not url.startswith("https://files.pythonhosted.org/"):
            raise BuildError(f"requirements-runtime.txt: {name} is not from PyPI's file host")
        if name.lower() in seen:
            raise BuildError(f"requirements-runtime.txt names {name} twice")
        seen.add(name.lower())
        pins.append(Pin(name, url, digest))
    if not pins:
        raise BuildError("requirements-runtime.txt names no package")
    return pins


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def check_sha256(path: Path, expected: str) -> None:
    actual = sha256_of(path)
    if actual != expected:
        raise BuildError(f"{path.name}: SHA-256 is {actual}, expected {expected}; not used")


def fetch(url: str, sha256: str, cache: Path) -> Path:
    """A pinned file, from the cache or downloaded, always checked."""
    if not url.startswith(DOWNLOAD_HOSTS):
        raise BuildError(f"will not download from {url}")
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / url.rsplit("/", 1)[-1]
    if path.is_file() and sha256_of(path) == sha256:
        return path
    part = path.with_name(path.name + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": f"MAATS-release-build/{read_version()}"})
    print(f"  downloading {path.name}", flush=True)
    try:
        with urllib.request.urlopen(request, timeout=60) as reply, open(part, "wb") as out:
            total = 0
            for block in iter(lambda: reply.read(1 << 16), b""):
                total += len(block)
                if total > MOST_BYTES:
                    raise BuildError(f"{path.name} is bigger than {MOST_BYTES} bytes")
                out.write(block)
    except (OSError, urllib.error.URLError) as error:
        part.unlink(missing_ok=True)
        raise BuildError(f"could not download {url}: {error}") from error
    try:
        check_sha256(part, sha256)
    except BuildError:
        part.unlink(missing_ok=True)
        raise
    os.replace(part, path)
    return path


# ---------------------------------------------------------------- unpacking

def safe_member(name: str) -> PurePosixPath:
    """A path from inside an archive, refused if it could land outside the folder."""
    path = PurePosixPath(name.replace("\\", "/"))
    if not name or path.is_absolute() or ".." in path.parts or re.match(r"^[A-Za-z]:", name) \
            or any(part.endswith(":") for part in path.parts):
        raise BuildError(f"unsafe path in an archive: {name!r}")
    return path


def unpack_zip(archive: Path, folder: Path, skip=lambda path: False) -> list[PurePosixPath]:
    """Every file of a zip (a wheel is one) into the folder, refusing unsafe paths."""
    written = []
    with zipfile.ZipFile(archive) as opened:
        for info in opened.infolist():
            path = safe_member(info.filename)
            if info.is_dir() or skip(path):
                continue
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise BuildError(f"{archive.name}: links are not allowed ({info.filename})")
            target = folder.joinpath(*path.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with opened.open(info) as source, open(target, "wb") as out:
                shutil.copyfileobj(source, out)
            written.append(path)
    return written


def unpack_wheel(wheel: Path, site: Path) -> list[PurePosixPath]:
    """A wheel into site-packages. Its *.data folder (scripts for a console) is left out, and so are
    the package's own test folders (numpy carries some): nothing in the app runs them."""
    return unpack_zip(wheel, site, skip=lambda path: path.parts[0].endswith(".data")
                      or "tests" in (part.lower() for part in path.parts[:-1]))


def unpack_sdist_package(sdist: Path, site: Path) -> str:
    """A package that PyPI has only as source (proxy_tools): its one folder of
    plain Python into site-packages. Answers the licence named in its PKG-INFO."""
    licence = "not named"
    with tarfile.open(sdist, "r:gz") as opened:
        members = opened.getmembers()
        roots = {safe_member(member.name).parts[0] for member in members}
        if len(roots) != 1:
            raise BuildError(f"{sdist.name}: expected one top folder")
        root = roots.pop()
        package = sdist.name.split("-")[0]
        for member in members:
            path = safe_member(member.name)
            if member.issym() or member.islnk():
                raise BuildError(f"{sdist.name}: links are not allowed ({member.name})")
            if path.parts == (root, "PKG-INFO"):
                text = opened.extractfile(member).read().decode("utf-8", "replace")
                found = re.search(r"^License: (.+)$", text, re.M)
                licence = found.group(1).strip() if found else licence
            if len(path.parts) > 2 and path.parts[1] == package and member.isfile():
                target = site.joinpath(*path.parts[1:])
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(opened.extractfile(member).read())
    if not (site / package / "__init__.py").is_file():
        raise BuildError(f"{sdist.name}: no {package} folder inside")
    return licence


def write_pth(runtime: Path) -> None:
    (runtime / PTH_NAME).write_bytes(("\r\n".join(PTH_LINES) + "\r\n").encode("ascii"))


# ---------------------------------------------------------------- notices

def licence_files(wheel_files: list[PurePosixPath]) -> list[PurePosixPath]:
    """The licence and notice files a wheel carries in its .dist-info folder: the ones named so, and every
    file under its licenses folder (PEP 639), whatever its name (h5py's carries HDF5's licence there as
    licenses/hdf5.txt, beside the notices of what else it contains)."""
    return sorted(path for path in wheel_files
                  if path.parts[0].endswith(".dist-info")
                  and (re.match(r"(licen[cs]e|copying|notice|authors)", path.name, re.I)
                       or (len(path.parts) > 2 and path.parts[1] == "licenses")))


def notices_text(runtime: Path, site: Path, packages: list[tuple[Pin, list[PurePosixPath], str | None]],
                 page_dir: Path, extra_licences: Path) -> str:
    """THIRD-PARTY-NOTICES.txt: whose work is inside, and the licence texts.
    A package that carries no licence file of its own (proxy_tools) takes its
    project's licence from extra_licences/<name>.txt; one with neither stops
    the build, because every licence text must go with the copies."""
    rule = "=" * 78
    parts = [
        "Planeteer - MAATS is under the MIT licence (LICENSE). It contains the work of",
        "others, each under its own licence, listed here with the licence texts.",
        "",
        rule,
        f"Python {PYTHON_VERSION} (runtime\\), from python.org: the Python Software Foundation",
        "licence, which also lists what Python itself contains (OpenSSL, libffi, SQLite,",
        "zlib, expat and others).",
        rule,
        (runtime / "LICENSE.txt").read_text(encoding="utf-8", errors="replace").strip(),
        "",
    ]
    for pin, files, licence in packages:
        parts += [rule, f"{pin.filename} (runtime\\Lib\\site-packages)", rule]
        texts = [site.joinpath(*path.parts) for path in licence_files(files)]
        extra = extra_licences / f"{pin.name}.txt"
        if not texts and extra.is_file():
            texts = [extra]
        if not texts:
            raise BuildError(f"{pin.filename} carries no licence text (its package names {licence or 'none'}):"
                             f" add its project's licence as {extra}")
        for text in texts:
            parts += [f"--- {text.name}", text.read_text(encoding="utf-8", errors="replace").strip(), ""]
    parts += [
        rule,
        "Microsoft.Web.WebView2.Core.dll, Microsoft.Web.WebView2.WinForms.dll and",
        "WebView2Loader.dll (inside pywebview, runtime\\Lib\\site-packages\\webview\\lib):",
        "from Microsoft's WebView2 SDK, redistributable under Microsoft's WebView2 SDK",
        "licence (https://www.nuget.org/packages/Microsoft.Web.WebView2/).",
        rule,
        "",
    ]
    page = page_dir / PAGE_LICENSES
    if page.is_file():
        parts += [rule, "The page (app\\window\\dist): the JavaScript packages built into it", rule,
                  page.read_text(encoding="utf-8").strip(), ""]
    return "\n".join(parts).replace("\r\n", "\n").replace("\n", "\r\n")


# ---------------------------------------------------------------- the deny list

def deny_problems(folder: Path) -> list[str]:
    """Every file or folder in the build that must never be shipped."""
    problems = []
    for path in sorted(folder.rglob("*")):
        relative = path.relative_to(folder).as_posix()
        lowered = relative.lower()
        name = path.name.lower()
        notes = name.endswith(".md") and path.is_file() and not lowered.startswith(NOTES_ALLOWED_UNDER) \
            and not lowered.startswith("runtime/")
        if name in DENY_NAMES or name.endswith(DENY_SUFFIXES) or notes:
            problems.append(relative)
    return problems


# ---------------------------------------------------------------- the zip

def zip_time(seconds: int) -> tuple[int, int, int, int, int, int]:
    """The date every entry gets: the commit's time in UTC, so that it does
    not depend on the time zone of the PC that builds (zips start in 1980)."""
    return max(time.gmtime(seconds)[:6], (1980, 1, 1, 0, 0, 0))


def zip_folder(top: Path, archive: Path, when: tuple[int, int, int, int, int, int]) -> None:
    """The folder as a zip with it as the top folder; same input, same bytes
    (with the same Python: another zlib may pack the same files differently)."""
    archive.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as out:
        for path in sorted(top.rglob("*"), key=lambda p: p.relative_to(top).as_posix()):
            if path.is_dir():
                continue
            info = zipfile.ZipInfo(f"{top.name}/{path.relative_to(top).as_posix()}", date_time=when)
            info.create_system = 0                   # "made on Windows" wherever it is built
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(path, "rb") as source, out.open(info, "w") as target:
                shutil.copyfileobj(source, target, 1 << 20)


def write_sums(archive: Path) -> str:
    """SHA256SUMS.txt beside the zip, in the usual "<hash>  <name>" form."""
    line = f"{sha256_of(archive)}  {archive.name}\n"
    (archive.parent / SUMS_NAME).write_text(line, encoding="ascii", newline="\n")
    return line


# ---------------------------------------------------------------- the program's icon

def ico_images(ico: bytes) -> list[tuple[bytes, bytes]]:
    """The images of an .ico: (its 12-byte directory entry without the
    offset, the image bytes) each. BuildError when it is not an .ico."""
    if len(ico) < 6 or ico[:4] != b"\0\0\1\0":
        raise BuildError("the icon is not an .ico file")
    count = int.from_bytes(ico[4:6], "little")
    images = []
    for i in range(count):
        entry = ico[6 + 16 * i: 22 + 16 * i]
        if len(entry) < 16:
            raise BuildError("the icon's list of images is cut short")
        size, offset = int.from_bytes(entry[8:12], "little"), int.from_bytes(entry[12:16], "little")
        if offset + size > len(ico) or size == 0:
            raise BuildError("an image of the icon lies outside the file")
        images.append((entry[:12], ico[offset:offset + size]))
    if not images:
        raise BuildError("the icon has no images")
    return images


def set_exe_icon(exe: Path, ico: bytes) -> None:
    """Replaces every icon of a Windows program with the images of `ico`
    (Windows only; a file that is not a Windows program, such as a test's
    stand-in, is left as it is). Changing the program drops Python's
    signature on this copy only; python.exe and pythonw.exe stay signed."""
    if exe.read_bytes()[:2] != b"MZ":
        return
    if sys.platform != "win32":
        raise BuildError("the program's icon can only be set on Windows")
    import ctypes
    from ctypes import wintypes

    images = ico_images(ico)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LoadLibraryExW.restype = wintypes.HMODULE
    kernel.LoadLibraryExW.argtypes = (wintypes.LPCWSTR, wintypes.HANDLE, wintypes.DWORD)
    kernel.FreeLibrary.argtypes = (wintypes.HMODULE,)
    kernel.BeginUpdateResourceW.restype = wintypes.HANDLE
    kernel.BeginUpdateResourceW.argtypes = (wintypes.LPCWSTR, wintypes.BOOL)
    kernel.UpdateResourceW.argtypes = (wintypes.HANDLE, ctypes.c_void_p, ctypes.c_void_p, wintypes.WORD,
                                       ctypes.c_void_p, wintypes.DWORD)
    kernel.EndUpdateResourceW.argtypes = (wintypes.HANDLE, wintypes.BOOL)
    names_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMODULE, ctypes.c_void_p, ctypes.c_void_p,
                                    ctypes.c_void_p)
    langs_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMODULE, ctypes.c_void_p, ctypes.c_void_p,
                                    wintypes.WORD, ctypes.c_void_p)
    kernel.EnumResourceNamesW.argtypes = (wintypes.HMODULE, ctypes.c_void_p, names_proc, ctypes.c_void_p)
    kernel.EnumResourceLanguagesW.argtypes = (wintypes.HMODULE, ctypes.c_void_p, ctypes.c_void_p, langs_proc,
                                              ctypes.c_void_p)
    rt_icon, rt_group_icon, english = 3, 14, 1033

    # Every icon and icon group there now, with its language (only numbered
    # names are expected in Python's programs; a named one is refused).
    old: list[tuple[int, int, int]] = []
    module = kernel.LoadLibraryExW(str(exe), None, 0x2)           # LOAD_LIBRARY_AS_DATAFILE
    if not module:
        raise BuildError(f"could not read the program's resources (error {ctypes.get_last_error()})")
    try:
        for kind in (rt_group_icon, rt_icon):
            names: list[int] = []

            def on_name(_module, _kind, name, _param, names=names):
                # (An error raised here would be lost inside Windows: noted as -1 instead.)
                names.append(-1 if name is None or name >> 16 else name)
                return True

            kernel.EnumResourceNamesW(module, kind, names_proc(on_name), None)
            if -1 in names:
                raise BuildError("the program has an icon with a text name")
            for name in names:
                def on_lang(_module, _kind, _name, lang, _param, name=name, kind=kind):
                    old.append((kind, name, lang))
                    return True

                kernel.EnumResourceLanguagesW(module, kind, name, langs_proc(on_lang), None)
    finally:
        kernel.FreeLibrary(module)
    group_lang = next((lang for kind, _name, lang in old if kind == rt_group_icon), english)

    handle = kernel.BeginUpdateResourceW(str(exe), False)
    if not handle:
        raise BuildError(f"could not open the program to change its icon (error {ctypes.get_last_error()})")
    ok = True
    for kind, name, lang in old:
        ok = ok and bool(kernel.UpdateResourceW(handle, kind, name, lang, None, 0))
    group = bytearray(b"\0\0\1\0" + len(images).to_bytes(2, "little"))
    keep = []
    for number, (entry, data) in enumerate(images, start=1):
        buffer = ctypes.create_string_buffer(data, len(data))
        keep.append(buffer)
        ok = ok and bool(kernel.UpdateResourceW(handle, rt_icon, number, group_lang, buffer, len(data)))
        group += entry + number.to_bytes(2, "little")
    group_buffer = ctypes.create_string_buffer(bytes(group), len(group))
    ok = ok and bool(kernel.UpdateResourceW(handle, rt_group_icon, 1, group_lang, group_buffer, len(group)))
    if not kernel.EndUpdateResourceW(handle, not ok) or not ok:
        raise BuildError(f"could not change the program's icon (error {ctypes.get_last_error()})")


# ---------------------------------------------------------------- putting it together

def assemble(top: Path, *, repo: Path, files: list[str], commit: str, version: str, python_zip: Path,
             packages: list[tuple[Pin, Path]], page_dir: Path, icon: bytes) -> None:
    """The whole program folder at `top`, from parts already at hand (no
    downloads, no page build: tests hand in small stand-ins)."""
    if top.exists():
        raise BuildError(f"{top} exists already")
    app, runtime = top / "app", top / "runtime"
    for path in files:
        target = app.joinpath(*PurePosixPath(path).parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(repo / path, target)
    shutil.copytree(page_dir, app / "window" / "dist")
    (app / make_icon.OUT.name).write_bytes(icon)
    (app / FORMER_ICON_NAME).write_bytes(icon)          # shortcuts made before the rename point at it

    unpack_zip(python_zip, runtime)
    for needed in ("pythonw.exe", "python.exe", "LICENSE.txt"):
        if not (runtime / needed).is_file():
            raise BuildError(f"the embeddable Python has no {needed}")
    write_pth(runtime)
    # The same program under the app's name, so Task Manager says what it is, and
    # with the app's logo in place of Python's (taskbar, Alt+Tab, shortcuts).
    shutil.copyfile(runtime / "pythonw.exe", runtime / EXE_NAME)
    set_exe_icon(runtime / EXE_NAME, icon)
    # The same under its name from before the rename: 0.2.x checks for it, old shortcuts open it.
    shutil.copyfile(runtime / EXE_NAME, runtime / FORMER_EXE_NAME)
    site = runtime / "Lib" / "site-packages"
    site.mkdir(parents=True, exist_ok=True)
    unpacked = []
    for pin, archive in packages:
        if archive.name.endswith(".whl"):
            unpacked.append((pin, unpack_wheel(archive, site), None))
        else:
            unpacked.append((pin, [], unpack_sdist_package(archive, site)))

    for name in INSTALLER_FILES:
        shutil.copyfile(repo / "installer" / name, top / name)
    shutil.copyfile(repo / "LICENSE", top / "LICENSE")
    info = {"version": version, "commit": commit, "python": PYTHON_VERSION}
    (top / RELEASE_FILE).write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8", newline="\n")
    (top / NOTICES_FILE).write_text(notices_text(runtime, site, unpacked, page_dir, repo / "tools" / "licences"),
                                    encoding="utf-8", newline="")


def build_page(repo: Path, out: Path, npm_ci: bool) -> None:
    window = repo / "window"
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    node = shutil.which("node")
    if not node:
        raise BuildError("Node is needed to build the page (node not found)")
    if npm_ci:
        if not npm:
            raise BuildError("npm not found")
        subprocess.run([npm, "ci"], cwd=window, check=True)
    if not (window / "node_modules").is_dir():
        raise BuildError("window\\node_modules is missing: run npm ci in window\\ (or pass --npm-ci)")
    done = subprocess.run([node, "build.mjs", "--release", "--out", str(out)], cwd=window)
    if done.returncode:
        raise BuildError("the page build failed (node build.mjs --release)")


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def smoke_test(archive: Path, work: Path, seconds: float = 60) -> str:
    """Unpack the zip and let its own Python start the engine with made-up
    data; the page must answer 200. Answers what it saw, raises if not."""
    folder = work / "unpacked"
    unpack_zip(archive, folder)
    top = folder / TOP
    python = top / "runtime" / "python.exe"
    # The parts the window needs must load too (.NET through pythonnet).
    check = subprocess.run([str(python), "-c", "import aiohttp, webview, clr_loader, pythonnet; pythonnet.load(); "
                                               "import clr, engine.app, engine.shell; print('parts load')"],
                           cwd=top, capture_output=True, text=True, timeout=120)
    if check.returncode or "parts load" not in check.stdout:
        raise BuildError(f"smoke test: the packages do not load: {check.stderr.strip()[-600:]}")
    port, token = free_port(), "smoke-test"
    environment = {**os.environ, "MAATS_HOME": str(work / "home")}
    for name in [name for name in environment if name.upper().startswith("PYTHON")]:
        environment.pop(name)
    engine = subprocess.Popen([str(python), str(top / "app" / "run.py"), "--no-window", "--source", "fake",
                               "--port", str(port), "--token", token], cwd=top, env=environment,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if engine.poll() is not None:
                raise BuildError(f"smoke test: the engine stopped: {engine.stdout.read().decode(errors='replace')[-600:]}")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/?token={token}", timeout=5) as reply:
                    page = reply.read()
                    if reply.status == 200 and b"<title>Planeteer - MAATS</title>" in page:
                        return f"the engine of the zip answered 200 with the page ({len(page):,} bytes)"
            except (OSError, urllib.error.URLError):
                time.sleep(0.5)
        raise BuildError("smoke test: the page did not answer within a minute")
    finally:
        engine.kill()
        engine.wait(timeout=10)


def build(args) -> int:
    repo = args.repo
    version = read_version(repo)
    if args.tag:
        problem = tag_problem(args.tag, version) or notes_problem(repo, version)
        if problem:
            raise BuildError(problem)
    out = args.out.resolve()
    cache = (args.cache or out / "cache").resolve()
    files, commit = app_files(repo, args.allow_dirty)
    print(f"Planeteer - MAATS {version}, commit {commit[:12]}{' (trial: uncommitted files)' if commit.endswith('-dirty') else ''}")
    pins = parse_requirements((repo / "requirements-runtime.txt").read_text(encoding="utf-8"))

    print("Fetching the pinned downloads (SHA-256 checked)")
    python_zip = fetch(PYTHON_URL, PYTHON_SHA256, cache)
    packages = [(pin, fetch(pin.url, pin.sha256, cache)) for pin in pins]

    with tempfile.TemporaryDirectory(prefix="maats-release-", ignore_cleanup_errors=True) as scratch:
        scratch = Path(scratch)
        print("Building the page (no source maps)")
        page = scratch / "page"
        build_page(repo, page, args.npm_ci)
        try:
            icon = args.icon.read_bytes() if args.icon else make_icon.make_icon()
        except make_icon.IconError as error:
            raise BuildError(f"the icon: {error}") from error
        top = scratch / TOP
        print("Putting the program folder together")
        assemble(top, repo=repo, files=files, commit=commit, version=version, python_zip=python_zip,
                 packages=packages, page_dir=page, icon=icon)
        problems = deny_problems(top)
        if problems:
            raise BuildError("these must never be shipped: " + ", ".join(problems[:20]))
        out.mkdir(parents=True, exist_ok=True)
        archive = out / ZIP_NAME
        when = zip_time(int(git(repo, "log", "-1", "--format=%ct").strip() or time.time()))
        print(f"Zipping into {archive}")
        archive.unlink(missing_ok=True)
        zip_folder(top, archive, when)
        sums = write_sums(archive)
        files_count = sum(1 for path in top.rglob("*") if path.is_file())
        unpacked = sum(path.stat().st_size for path in top.rglob("*") if path.is_file())
        if not args.no_smoke:
            print("Smoke test: the zip's own Python starts the engine")
            print("  " + smoke_test(archive, scratch / "smoke"))
    print(f"Done: {archive} ({archive.stat().st_size / 1e6:.1f} MB; {files_count} files, "
          f"{unpacked / 1e6:.1f} MB unpacked)")
    print(f"      {out / SUMS_NAME}: {sums.strip()}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Build MAATS-windows-x64.zip and SHA256SUMS.txt.")
    parser.add_argument("--out", type=Path, default=REPO / "dist-release", help="where the zip goes")
    parser.add_argument("--cache", type=Path, help="where downloads are kept (default: <out>\\cache)")
    parser.add_argument("--tag", help="the release tag (vX.Y.Z); the build refuses one that differs from the version")
    parser.add_argument("--check-tag", metavar="TAG",
                        help="only check the tag against the version, and the notes, then stop")
    parser.add_argument("--release-notes", metavar="TAG",
                        help=f"only write <out>\\{RELEASE_NOTES_NAME}, the release's text on GitHub, then stop")
    parser.add_argument("--allow-dirty", action="store_true", help="a trial build from uncommitted files")
    parser.add_argument("--npm-ci", action="store_true", help="run npm ci in window\\ first")
    parser.add_argument("--icon", type=Path, help="an .ico to use instead of the one made from the logo")
    parser.add_argument("--no-smoke", action="store_true", help="skip the smoke test")
    parser.add_argument("--repo", type=Path, default=REPO, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)        # in step with what node prints
    try:
        if args.check_tag is not None:
            version = read_version(args.repo)
            problem = tag_problem(args.check_tag, version) or notes_problem(args.repo, version)
            print(problem or f"{args.check_tag} names this version, and the notes have its entry.")
            return 1 if problem else 0
        if args.release_notes is not None:
            version = read_version(args.repo)
            problem = tag_problem(args.release_notes, version)
            if problem:
                raise BuildError(problem)
            text = release_notes(args.repo, version)
            out = args.out.resolve()
            out.mkdir(parents=True, exist_ok=True)
            (out / RELEASE_NOTES_NAME).write_text(text, encoding="utf-8", newline="\n")
            print(f"Wrote {out / RELEASE_NOTES_NAME}")
            return 0
        return build(args)
    except BuildError as error:
        print(f"Not built: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
