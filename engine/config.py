"""Where things live on disk, and the user's settings.json."""

import copy
import functools
import json
import os
import re
from pathlib import Path

from .protocol import DEFAULT_SETTINGS, MAP_STYLES, ship_filter_problem

# The built page. The only folder outside the data folder that is ever served.
WINDOW_DIST = Path(__file__).resolve().parent.parent / "window" / "dist"

UNITS = ("metric", "nautical", "imperial")
_CHART_ID = re.compile(r"[a-z0-9-]{1,40}")
# Keys a user may add to settings.json by hand. They are kept when the file is
# saved, but are never sent to the window and cannot be set through the API.
PRIVATE_KEYS = ("openwaters_token",)


def data_home() -> Path:
    """The data folder: MAATS_HOME if set (tests always set it), else %LOCALAPPDATA%\\MAATS."""
    override = os.environ.get("MAATS_HOME")
    if override:
        return Path(override)
    return Path(os.environ["LOCALAPPDATA"]) / "MAATS"


@functools.cache
def camera_source_ids() -> frozenset[str]:
    """Every camera source id a setting may name: the built-in ones, the one
    that exists only with the user's own key (Windy), and the made-up one of
    --source fake."""
    # Imported here: loading every camera source file takes a moment, and
    # only the two camera settings ever need it.
    from .cameras import all_sources
    from .cameras.fake import FakeCameras
    from .cameras.sources.windy import SOURCE_ID as windy
    return frozenset({source.id for source in all_sources()} | {windy, FakeCameras.id})


@functools.cache
def news_source_ids() -> frozenset[str]:
    """Every news source id the setting `news_off` may name: the real ones
    and the made-up ones of --source fake."""
    from .news import ALL_SOURCE_IDS
    return ALL_SOURCE_IDS


def _problem(key: str, value) -> str | None:
    """Why this setting cannot be accepted, or None if it can."""
    if key == "map_style":
        return None if value in MAP_STYLES else f"map_style must be one of {', '.join(MAP_STYLES)}"
    if key == "chart":
        ok = isinstance(value, str) and _CHART_ID.fullmatch(value)
        return None if ok else "chart must be a short lower-case id"
    if key == "units":
        return None if value in UNITS else f"units must be one of {', '.join(UNITS)}"
    if key == "sound":
        return None if isinstance(value, bool) else "sound must be true or false"
    if key == "news_alerts":
        return None if isinstance(value, bool) else "news_alerts must be true or false"
    if key in ("cameras_on", "cameras_off"):
        if not isinstance(value, list) or not all(isinstance(name, str) for name in value):
            return f"{key} must be a list of camera source ids"
        if len(set(value)) != len(value):
            return f"{key} names a camera source twice"
        unknown = sorted(set(value) - camera_source_ids())
        if unknown:
            return f"{key}: unknown camera source {unknown[0][:40]!r}"
        return None
    if key == "news_off":
        if not isinstance(value, list) or not all(isinstance(name, str) for name in value):
            return "news_off must be a list of news source ids"
        if len(set(value)) != len(value):
            return "news_off names a news source twice"
        unknown = sorted(set(value) - news_source_ids())
        if unknown:
            return f"news_off: unknown news source {unknown[0][:40]!r}"
        return None
    if key == "ship_filter":
        # Replaced whole by a PUT; nothing inside it is merged (docs/ARCHITECTURE.md, "Ship filters").
        return ship_filter_problem(value)
    return f"unknown setting: {key}"


class Settings:
    """The settings object of the contract, kept in <data folder>/settings.json."""

    def __init__(self, path: Path):
        self.path = path
        self.values = copy.deepcopy(DEFAULT_SETTINGS)
        self._private: dict[str, str] = {}
        self._load()

    def _load(self) -> None:
        try:
            stored = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(stored, dict):
            return
        # A hand-edited file must not stop the program: keep what is valid.
        for key, value in stored.items():
            if key in PRIVATE_KEYS:
                if isinstance(value, str):
                    self._private[key] = value
            elif _problem(key, value) is None:
                self.values[key] = value

    def merge(self, patch) -> dict:
        """Apply a partial settings object and save. Raises ValueError, changing
        nothing, if any key is unknown or any value is not allowed."""
        if not isinstance(patch, dict):
            raise ValueError("settings must be an object")
        for key, value in patch.items():
            problem = _problem(key, value)
            if problem:
                raise ValueError(problem)
        self.values.update(copy.deepcopy(patch))
        self._save()
        return copy.deepcopy(self.values)

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Write beside the file and swap, so a crash never leaves half a file.
        draft = self.path.with_suffix(".json.tmp")
        draft.write_text(json.dumps({**self.values, **self._private}, indent=2), encoding="utf-8")
        os.replace(draft, self.path)
