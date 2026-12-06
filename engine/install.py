"""Where this copy of the app lives, and what it needs from Windows.

Two kinds of copy run the same code (docs/ARCHITECTURE.md, "Installing"):

- an INSTALLED copy, unpacked from the release zip:

      <program folder>\\                 %LOCALAPPDATA%\\Programs\\Planeteer-MAATS
        release.json                    {"version": "0.2.0", "commit": "...", "python": "3.14.10"}
        runtime\\                        the small Python the app runs on
        app\\                            run.py, engine\\, tools\\, window\\dist\\, planeteer.ico

- a DEVELOPER copy: a folder set up from the source (git clone, Python, Node).
  It has no release.json beside it, or it has a .git folder.

The data folder (%LOCALAPPDATA%\\MAATS, engine.config.data_home()) is never
inside the program folder, and nothing here writes anywhere.
"""

import json
import re
from pathlib import Path

from . import __version__

# The folder holding run.py and engine\ (the repository, or <program>\app).
APP_FOLDER = Path(__file__).resolve().parent.parent

RELEASE_FILE = "release.json"
ICON_FILE = "planeteer.ico"
_VERSION = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}")   # plain digits only (\d takes any script's)

# Microsoft's WebView2 runtime, which shows the page inside the window. Its
# installers write the version they installed as the value "pv" under one of
# these keys (Microsoft's "Distribute your app and the WebView2 Runtime").
WEBVIEW2_CLIENT = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
WEBVIEW2_KEYS = (
    ("HKEY_LOCAL_MACHINE", r"SOFTWARE\WOW6432Node" + "\\" + WEBVIEW2_CLIENT),
    ("HKEY_LOCAL_MACHINE", r"SOFTWARE" + "\\" + WEBVIEW2_CLIENT),
    ("HKEY_CURRENT_USER", r"Software" + "\\" + WEBVIEW2_CLIENT),
)
WEBVIEW2_PAGE = "https://developer.microsoft.com/microsoft-edge/webview2/consumer/"


def version_tuple(text) -> tuple[int, int, int] | None:
    """(X, Y, Z) of a version written "X.Y.Z", or None for anything else."""
    if not isinstance(text, str) or not _VERSION.fullmatch(text):
        return None
    major, minor, patch = (int(part) for part in text.split("."))
    return major, minor, patch


def release_info(app: Path = APP_FOLDER) -> dict | None:
    """What the release.json beside the app folder says, or None when there is
    none or it cannot be read (a developer copy, or a damaged one)."""
    try:
        info = json.loads((app.parent / RELEASE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(info, dict) or version_tuple(info.get("version")) is None:
        return None
    return info


def is_installed(app: Path = APP_FOLDER) -> bool:
    """True in a copy unpacked from the release zip: release.json beside the
    app folder, and no .git in it. A developer copy never updates itself."""
    if (app / ".git").exists():
        return False
    return release_info(app) is not None


def program_folder(app: Path = APP_FOLDER) -> Path:
    """The folder that is the whole program: <program folder> when installed,
    the repository in a developer copy."""
    return app.parent if is_installed(app) else app


def icon_path(app: Path = APP_FOLDER) -> Path | None:
    """The app's icon (made by tools/make_icon.py), or None if it is missing."""
    path = app / ICON_FILE
    return path if path.is_file() else None


def describe(app: Path = APP_FOLDER) -> dict:
    """What Settings > About and the log may say about this copy. Nothing
    about the user: the folder is the one the program is in."""
    info = release_info(app) if is_installed(app) else None
    return {
        "version": __version__,
        "installed": info is not None,
        "folder": str(program_folder(app)),
        "python": info.get("python") if info else None,
    }


def _read_registry(root: str, key: str, value: str) -> str | None:
    """One text value from the Windows registry, or None (missing, or not Windows)."""
    try:
        import winreg
    except ImportError:
        return None
    try:
        with winreg.OpenKey(getattr(winreg, root), key, 0, winreg.KEY_READ) as handle:
            found, kind = winreg.QueryValueEx(handle, value)
    except OSError:
        return None
    return found if kind in (winreg.REG_SZ, winreg.REG_EXPAND_SZ) and isinstance(found, str) else None


def webview2_version(read=_read_registry) -> str | None:
    """The WebView2 runtime's version ("158.0.4370.45"), or None when it is
    not installed. `read(root, key, value)` is replaced in tests."""
    for root, key in WEBVIEW2_KEYS:
        found = read(root, key, "pv")
        if not isinstance(found, str):
            continue
        found = found.strip()
        parts = found.split(".")
        if len(parts) == 4 and all(part.isdigit() for part in parts) and any(int(part) for part in parts):
            return found
    return None
