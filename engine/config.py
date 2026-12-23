"""Where things live on disk, and the user's settings.json."""

import copy
import functools
import json
import os
import re
from pathlib import Path

from .protocol import (DEFAULT_SETTINGS, MAP_CACHE_CHOICES, MAP_STYLES, advisory_tint_off_problem, advisory_view_problem,
                       hazard_filter_problem, news_topics_problem, outbreak_sort_problem, plane_filter_problem,
                       projection_problem, ship_filter_problem)

# The built page. The only folder outside the data folder that is ever served.
WINDOW_DIST = Path(__file__).resolve().parent.parent / "window" / "dist"

UNITS = ("metric", "nautical", "imperial")
_CHART_ID = re.compile(r"[a-z0-9-]{1,40}")
_VERSION = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}")    # plain digits only
_MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}")      # an Ollama model name (tldr_model)
_BRIEFING_TIME = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")     # briefing_daily: "HH:MM"
# Keys a user may add to settings.json by hand. They are kept when the file is
# saved, but are never sent to the window and cannot be set through the API.
# Since the Settings panel the Open Waters token lives in keys.json and is
# moved there at start (docs/ARCHITECTURE.md, "The real feeds", AMENDED); it
# stays here only when the move could not take it (keys.json unreadable), or
# when keys.json already held a different token.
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
    """Every news source id the settings `news_off` and `news_on` may name:
    the real ones and the made-up ones of --source fake."""
    from .news import ALL_SOURCE_IDS
    return ALL_SOURCE_IDS


def _problem(key: str, value) -> str | None:
    """Why this setting cannot be accepted, or None if it can."""
    if key == "map_style":
        # A saved "dark", "light" or "neon" (looks taken out in 0.3.26) is refused here, so it loads as "ops".
        return None if value in MAP_STYLES else f"map_style must be one of {', '.join(MAP_STYLES)}"
    if key == "projection":
        # The flat map or the ball (docs/ARCHITECTURE.md, "Globe").
        return projection_problem(value)
    if key == "chart":
        ok = isinstance(value, str) and _CHART_ID.fullmatch(value)
        return None if ok else "chart must be a short lower-case id"
    if key == "units":
        return None if value in UNITS else f"units must be one of {', '.join(UNITS)}"
    if key in ("news_alerts", "terrain_contours", "terrain_tints", "terrain_seabed", "seabed_contours", "plates",
               "check_updates", "tour_seen", "daynight", "globe_spin", "countries", "hazards_on", "ports_on", "airports_on", "youtube_note_ok",
               "advisories_on", "advisories_tint_on", "tldr_on", "tldr_ai", "clouds_on", "fires_on", "ash_on",
               "aurora_on", "aurora_radio", "map_server_on", "areas_on_map", "area_summaries_on_open",
               "busy_on_map"):
        return None if isinstance(value, bool) else f"{key} must be true or false"
    if key == "tldr_model":
        # "" = Automatic (docs/ARCHITECTURE.md, "TL;DR in a news item").
        ok = isinstance(value, str) and (value == "" or _MODEL.fullmatch(value))
        return None if ok else ("tldr_model must be empty (Automatic) or a model name of up to 100 letters, "
                                "digits and . _ : / + -")
    if key == "briefing_mode":
        # docs/ARCHITECTURE.md, "World briefing (part 2)".
        return None if value in ("written", "facts") else "briefing_mode must be written or facts"
    if key == "briefing_daily":
        ok = isinstance(value, str) and (value == "" or _BRIEFING_TIME.fullmatch(value))
        return None if ok else "briefing_daily must be empty (off) or a time as HH:MM, 00:00 to 23:59"
    if key == "map_cache_mb":
        # The map cache of "Maps from your server": 2 GB or 1 GB.
        ok = isinstance(value, int) and not isinstance(value, bool) and value in MAP_CACHE_CHOICES
        return None if ok else "map_cache_mb must be 1024 or 2048"
    if key == "wxmap_opacity":
        ok = isinstance(value, int) and not isinstance(value, bool) and 20 <= value <= 100
        return None if ok else "wxmap_opacity must be a whole number from 20 to 100"
    if key in ("cameras_on", "cameras_off"):
        if not isinstance(value, list) or not all(isinstance(name, str) for name in value):
            return f"{key} must be a list of camera source ids"
        if len(set(value)) != len(value):
            return f"{key} names a camera source twice"
        unknown = sorted(set(value) - camera_source_ids())
        if unknown:
            return f"{key}: unknown camera source {unknown[0][:40]!r}"
        return None
    if key in ("news_off", "news_on"):
        if not isinstance(value, list) or not all(isinstance(name, str) for name in value):
            return f"{key} must be a list of news source ids"
        if len(set(value)) != len(value):
            return f"{key} names a news source twice"
        unknown = sorted(set(value) - news_source_ids())
        if unknown:
            return f"{key}: unknown news source {unknown[0][:40]!r}"
        return None
    if key == "hazards_off":
        # The hazard sources switched off (docs/ARCHITECTURE.md, "Natural hazards").
        if not isinstance(value, list) or not all(isinstance(name, str) for name in value):
            return "hazards_off must be a list of hazard source ids"
        if len(set(value)) != len(value):
            return "hazards_off names a hazard source twice"
        from .hazards import ALL_SOURCE_IDS
        unknown = sorted(set(value) - ALL_SOURCE_IDS)
        if unknown:
            return f"hazards_off: unknown hazard source {unknown[0][:40]!r}"
        return None
    if key == "hazards_opt_in":
        # The opt-in hazard sources switched on (docs/ARCHITECTURE.md, "Disease outbreaks").
        if not isinstance(value, list) or not all(isinstance(name, str) for name in value):
            return "hazards_opt_in must be a list of hazard source ids"
        if len(set(value)) != len(value):
            return "hazards_opt_in names a hazard source twice"
        from .hazards import FAKE_OPT_IN_IDS, OPT_IN_IDS
        unknown = sorted(set(value) - set(OPT_IN_IDS) - set(FAKE_OPT_IN_IDS))
        if unknown:
            return f"hazards_opt_in: {unknown[0][:40]!r} is not a hazard source that starts off"
        return None
    if key == "ship_filter":
        # Replaced whole by a PUT; nothing inside it is merged (docs/ARCHITECTURE.md, "Ship filters").
        return ship_filter_problem(value)
    if key == "plane_filter":
        # The same, for planes (docs/ARCHITECTURE.md, "Plane filters").
        return plane_filter_problem(value)
    if key == "news_topics_off":
        # Replaced whole by a PUT (docs/ARCHITECTURE.md, "News on the map").
        return news_topics_problem(value)
    if key == "hazard_filter":
        # Replaced whole by a PUT; nothing inside it is merged (docs/ARCHITECTURE.md, "Hazard filters").
        return hazard_filter_problem(value)
    if key == "outbreak_sort":
        # How the Outbreaks list sorts (docs/ARCHITECTURE.md, "Disease outbreaks").
        return outbreak_sort_problem(value)
    if key == "advisory_view":
        # Replaced whole by a PUT; nothing inside it is merged (docs/ARCHITECTURE.md, "Travel advice").
        return advisory_view_problem(value)
    if key == "advisories_tint_off":
        # Replaced whole by a PUT (docs/ARCHITECTURE.md, "On the map and the country card").
        return advisory_tint_off_problem(value)
    if key == "whats_new_seen":
        # The newest version whose notes were shown (docs/ARCHITECTURE.md, "What's new"); absent until saved.
        ok = isinstance(value, str) and _VERSION.fullmatch(value)
        return None if ok else "whats_new_seen must be a version such as 0.3.24"
    return f"unknown setting: {key[:40]}"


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
        # (A setting no longer known, such as "sound", is dropped at the next save.)
        for key, value in stored.items():
            if key in PRIVATE_KEYS:
                if isinstance(value, str):
                    self._private[key] = value
            elif _problem(key, value) is None:
                self.values[key] = value

    def private(self, key: str) -> str | None:
        """A private key found in the file (trimmed), or None. Never for the window."""
        value = self._private.get(key)
        return value.strip() if isinstance(value, str) and value.strip() else None

    def drop_private(self, key: str) -> bool:
        """Take a private key out of the file (it moved to keys.json, or was
        removed). Answers False, the file and this object as they were, when
        settings.json could not be written (read-only, or held by another
        program for a moment); never raises for that."""
        value = self._private.pop(key, None)
        if value is None:
            return True
        try:
            self._save()
        except OSError:
            self._private[key] = value
            return False
        return True

    def merge(self, patch) -> dict:
        """Apply a partial settings object and save. Raises ValueError, changing
        nothing, if any key is unknown or any value is not allowed, and
        OSError, changing nothing, if settings.json could not be written."""
        if not isinstance(patch, dict):
            raise ValueError("settings must be an object")
        for key, value in patch.items():
            problem = _problem(key, value)
            if problem:
                raise ValueError(problem)
        before = copy.deepcopy(self.values)
        self.values.update(copy.deepcopy(patch))
        try:
            self._save()
        except OSError:
            self.values.clear()
            self.values.update(before)
            raise
        return copy.deepcopy(self.values)

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Write beside the file and swap, so a crash never leaves half a file;
        # a failure leaves the old file whole and no draft behind.
        draft = self.path.with_suffix(".json.tmp")
        try:
            draft.write_text(json.dumps({**self.values, **self._private}, indent=2), encoding="utf-8")
            os.replace(draft, self.path)
        except BaseException:
            try:
                draft.unlink()
            except OSError:
                pass
            raise
