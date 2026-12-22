"""What Planeteer - MAATS keeps on this PC, for the Data tab of the Settings
panel (docs/ARCHITECTURE.md, "Settings panel", `GET /api/storage`).

Sizes are counted fresh at every answer, in a thread (never on the engine's
loop). Links and junctions are read for their sizes only (a packs folder may
be a junction to another disk) and never cleared through. Only the camera
lists can be cleared (only the regular files `cameras/*.json` and
`cameras/*.json.tmp` directly in that folder), the positions recorded for
the favourites (engine/favourites clears them: the favourites stay), and the
map cache of "Maps from your server" (engine/tilecache.py empties its one
file). The World briefings (engine/briefing) remove their own old files.

The full path of the data folder is never in an answer: it holds the Windows
user name and would end up in screenshots.
"""

import logging
import os
import stat
from pathlib import Path

log = logging.getLogger(__name__)

# (id, words, folder inside the data folder, note); "camera-lists" counts
# only the files directly in its folder, the others everything below theirs.
PARTS = (
    ("packs", "Map packs, fonts and symbols", "packs",
     "Remove maps in the Map library above."),
    ("places", "Place lists", "places", ""),
    ("camera-lists", "Camera lists", "cameras",
     "Fetched again, at most once a day, when Cameras is on."),
    ("market-history", "Market chart history", os.path.join("markets", "history"),
     "Kept so the charts open without asking again. Part of the dollar index's past "
     "cannot be fetched again."),
    ("weather-maps", "Weather map forecasts", "weather",
     "The newest two forecast runs, so that the maps open without the internet. Fetched again while "
     "a weather map is on."),
    ("country-facts", "Country descriptions", "countries",
     "From Wikipedia, each read once when its country's card first opens, and again after 30 days."),
    ("advisories", "Travel advice", "advisories",
     "The newest US, Canadian and UK travel advice, so the panel opens at once. Read again every 6 hours at "
     "most while Travel advice is on (the UK's a page per country, only those that changed)."),
    ("favourites", "Favourites' recorded positions", "favourites",
     "Where your favourites were seen while the app ran, kept for up to a year (the oldest go first past "
     "1,000,000 positions or 80 MB). Clearing keeps your favourites."),
    ("tools", "Map tool (pmtiles.exe)", "bin", ""),
    ("map-cache", "Map cache", "mapcache",
     "Map pictures from your own MAATS server, the oldest removed first. Emptying it only makes places load "
     "a little slower once."),
    ("briefings", "World briefings", "briefings",
     "One file a day with its facts (never your favourites' positions, never a headline), made when you press "
     "Make today's briefing or by the daily run. Files older than 30 days are removed when the next one is made."),
)
CLEARABLE = ("camera-lists", "favourites", "map-cache")
MEMORY_ONLY = ["news", "windy squares", "photos", "market figures"]
NEW_PLACES = "places-new.sqlite"
MOST_FILES = 200_000           # a folder that holds more is counted no further


_UNITS = ("KB", "MB", "GB", "TB")


def windows_size(count: int) -> str:
    """A size the way Windows writes it, as the page's windowsSize does: powers
    of 1024 named KB, MB, GB, TB, three significant figures, cut rather than
    rounded ("7.56 GB"), whole bytes under 1 KB, and 1000 or more of a unit
    written in the next one ("0.97 MB")."""
    whole = int(count) if count and count > 0 else 0
    if whole < 1024:
        return "1 byte" if whole == 1 else f"{whole} bytes"
    value, unit = whole / 1024, 0
    while value >= 1000 and unit < len(_UNITS) - 1:
        value /= 1024
        unit += 1
    places = 0 if value >= 100 else 1 if value >= 10 else 2
    factor = 10 ** places
    return f"{int(value * factor + 1e-9) / factor:.{places}f} {_UNITS[unit]}"


def folder_words() -> str:
    """How the data folder is named to the user: never its full path."""
    return "the folder named by MAATS_HOME" if os.environ.get("MAATS_HOME") else "%LOCALAPPDATA%\\MAATS"


def is_link(path: Path) -> bool:
    """A symbolic link or a junction (a Windows folder link)."""
    try:
        if path.is_symlink():
            return True
        isjunction = getattr(os.path, "isjunction", None)
        return bool(isjunction and isjunction(path))
    except OSError:
        return False


def _count(folder: Path, top_only: bool) -> tuple[int, int]:
    """(bytes, files) below a folder, links and junctions followed for their
    sizes, each real folder counted once."""
    total = files = 0
    seen: set[str] = set()
    waiting = [folder]
    while waiting and files < MOST_FILES:
        current = waiting.pop()
        try:
            real = os.path.realpath(current)
        except OSError:
            continue
        if real in seen:
            continue
        seen.add(real)
        try:
            entries = list(os.scandir(current))
        except OSError:
            continue
        for entry in entries:
            try:
                if entry.is_dir():                  # follows a link or junction: sizes only
                    if not top_only:
                        waiting.append(Path(entry.path))
                elif entry.is_file():
                    total += entry.stat().st_size
                    files += 1
            except OSError:
                continue
    return total, files


def _camera_list_files(folder: Path) -> list[Path]:
    """The camera lists that may be counted and cleared: regular files named
    *.json or *.json.tmp directly in the folder, never a link."""
    found = []
    try:
        entries = list(os.scandir(folder))
    except OSError:
        return found
    for entry in entries:
        name = entry.name.lower()
        if not (name.endswith(".json") or name.endswith(".json.tmp")):
            continue
        try:
            info = entry.stat(follow_symlinks=False)
        except OSError:
            continue
        reparse = getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        if stat.S_ISREG(info.st_mode) and not reparse:
            found.append(Path(entry.path))
    return found


def storage(home: Path) -> dict:
    """STORAGE of the contract. Slow on a big folder: run it in a thread."""
    home = Path(home)
    parts = []
    for part_id, words, relative, note in PARTS:
        folder = home / relative
        if part_id in ("map-cache", "briefings") and not folder.is_dir():
            continue                     # server maps or the World briefing never used here: nothing to show
        if part_id == "camera-lists":
            lists = [] if is_link(folder) else _camera_list_files(folder)
            size = 0
            for path in lists:
                try:
                    size += path.stat().st_size
                except OSError:
                    pass
            counted = (size, len(lists))
        else:
            counted = _count(folder, top_only=False) if folder.is_dir() else (0, 0)
        part = {"id": part_id, "label": words, "bytes": counted[0], "files": counted[1],
                "clear": part_id in CLEARABLE, "note": note}
        if part_id == "places":
            part["waiting"] = (folder / NEW_PLACES).is_file()
        parts.append(part)
    return {"folder": folder_words(), "parts": parts, "memory_only": list(MEMORY_ONLY)}


def clear_camera_lists(home: Path) -> int:
    """Remove the saved camera lists. Never a folder, never through a link or
    junction, never anything else. Answers how many files went."""
    folder = Path(home) / "cameras"
    if is_link(folder) or not folder.is_dir():
        return 0
    gone = 0
    for path in _camera_list_files(folder):
        try:
            path.unlink()
            gone += 1
        except OSError as error:
            log.warning("could not remove the camera list %s: %s", path.name, error.strerror)
    return gone
