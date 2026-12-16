"""The server's settings: /opt/maats/server.toml (docs/SERVER.md, "Settings").

Every setting has a default. An unknown name is refused, so a typing slip is
caught at start. The program listens only on 127.0.0.1 and only on a port
from 4300 to 4399; anything else is refused here.

Secrets: the service manager reads /opt/maats/secrets.env (root only) and
hands its lines to the program as environment variables. `secrets()` gives
those back, and also reads the file when this user may (the owner's command
run as root). Nothing needs a secret yet. A secret is never logged.
"""

from __future__ import annotations

import os
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_PATH = Path("/opt/maats/server.toml")
SECRETS_PATH = Path("/opt/maats/secrets.env")
HOST = "127.0.0.1"
PORTS = range(4300, 4400)
MAP_IDS = ("street", "satellite")
SECRET_NAME = re.compile(r"^MAATS_[A-Z0-9_]{1,64}$")


class ConfigError(Exception):
    """The settings cannot be used; the message says why in plain words."""


@dataclass(frozen=True)
class MapSetting:
    id: str
    offered: bool
    file: str
    licence_checked: str = ""
    accept_etag: str = ""          # satellite only: a rebuilt VersaTiles file the owner has looked at and takes


@dataclass(frozen=True)
class Limits:
    per_second: float = 40.0
    burst: int = 300
    at_once: int = 6
    daily_bytes: int = 1_500_000_000
    monthly_bytes: int = 200_000_000_000
    failed_keys_per_hour: int = 20
    slow_hashes: int = 2


@dataclass(frozen=True)
class Config:
    host: str = HOST
    port: int = 4300
    database: Path = Path("/opt/maats/data/maats.db")
    state: Path = Path("/opt/maats/state")
    maintenance: bool = False
    maps_folder: Path = Path("/opt/maats/maps")
    maps: dict[str, MapSetting] = field(default_factory=lambda: {
        "street": MapSetting("street", True, "world-z13.pmtiles"),
        "satellite": MapSetting("satellite", True, "satellite-z10.pmtiles"),
    })
    limits: Limits = Limits()

    def __post_init__(self) -> None:
        check_address(self.host, self.port)


def check_address(host: str, port: int) -> None:
    """Refuses any address but 127.0.0.1 and any port outside 4300-4399."""
    if host != HOST:
        raise ConfigError(f"the program listens only on {HOST}; the web front passes requests to it")
    if not isinstance(port, int) or isinstance(port, bool) or port not in PORTS:
        raise ConfigError("the port must be a whole number from 4300 to 4399 (MAATS's ports on the server)")


_SECTIONS = {
    "server": {"host", "port", "database", "state", "maintenance"},
    "maps": {"folder", "street", "satellite"},
    "limits": {"per_second", "burst", "at_once", "daily_bytes", "monthly_bytes", "failed_keys_per_hour",
               "slow_hashes"},
}
_MAP_KEYS = {"offered", "file", "licence_checked", "accept_etag"}
_FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.pmtiles$")


def _unknown(where: str, given: dict, known: set[str]) -> None:
    extra = sorted(set(given) - known)
    if extra:
        raise ConfigError(f"unknown setting{'s' if len(extra) > 1 else ''} in [{where}]: {', '.join(extra)}")


def _of(value, kind, name: str):
    if kind is int and (not isinstance(value, int) or isinstance(value, bool)):
        raise ConfigError(f"{name} must be a whole number")
    if kind is float and (not isinstance(value, (int, float)) or isinstance(value, bool)):
        raise ConfigError(f"{name} must be a number")
    if kind is bool and not isinstance(value, bool):
        raise ConfigError(f"{name} must be true or false")
    if kind is str and not isinstance(value, str):
        raise ConfigError(f"{name} must be text in quotes")
    return float(value) if kind is float else value


def _path(value, name: str) -> Path:
    text = _of(value, str, name)
    if not text:
        raise ConfigError(f"{name} must not be empty")
    return Path(text)


def from_dict(raw: dict) -> Config:
    """The settings from a parsed server.toml."""
    _unknown("the file", raw, set(_SECTIONS))
    server = raw.get("server", {})
    maps = raw.get("maps", {})
    limits = raw.get("limits", {})
    for where, given in (("server", server), ("maps", maps), ("limits", limits)):
        if not isinstance(given, dict):
            raise ConfigError(f"[{where}] must be a section")
        _unknown(where, given, _SECTIONS[where])
    defaults = Config()
    map_settings = {}
    for map_id in MAP_IDS:
        given = maps.get(map_id, {})
        if not isinstance(given, dict):
            raise ConfigError(f"[maps.{map_id}] must be a section")
        _unknown(f"maps.{map_id}", given, _MAP_KEYS)
        for only_satellite in ("licence_checked", "accept_etag"):
            if only_satellite in given and map_id != "satellite":
                raise ConfigError(f"{only_satellite} belongs to [maps.satellite] only")
        accept_etag = _of(given.get("accept_etag", ""), str, f"maps.{map_id}.accept_etag").strip()
        if len(accept_etag) > 200 or any(ord(one) < 32 or ord(one) == 127 for one in accept_etag):
            raise ConfigError(f"maps.{map_id}.accept_etag must be an ETag as the map job printed it")
        default = defaults.maps[map_id]
        file = _of(given.get("file", default.file), str, f"maps.{map_id}.file")
        if not _FILE_NAME.match(file):
            raise ConfigError(f"maps.{map_id}.file must be a plain file name ending in .pmtiles")
        map_settings[map_id] = MapSetting(
            map_id, _of(given.get("offered", default.offered), bool, f"maps.{map_id}.offered"), file,
            _of(given.get("licence_checked", ""), str, f"maps.{map_id}.licence_checked").strip(), accept_etag)
    if map_settings["street"].file == map_settings["satellite"].file:
        raise ConfigError("the two maps must be different files")
    limit_values = {}
    for name, kind in (("per_second", float), ("burst", int), ("at_once", int), ("daily_bytes", int),
                       ("monthly_bytes", int), ("failed_keys_per_hour", int), ("slow_hashes", int)):
        value = _of(limits.get(name, getattr(defaults.limits, name)), kind, f"limits.{name}")
        if value <= 0:
            raise ConfigError(f"limits.{name} must be more than 0")
        limit_values[name] = value
    return Config(
        host=_of(server.get("host", HOST), str, "server.host"),
        port=server.get("port", defaults.port),
        database=_path(server.get("database", str(defaults.database)), "server.database"),
        state=_path(server.get("state", str(defaults.state)), "server.state"),
        maintenance=_of(server.get("maintenance", False), bool, "server.maintenance"),
        maps_folder=_path(maps.get("folder", str(defaults.maps_folder)), "maps.folder"),
        maps=map_settings,
        limits=Limits(**limit_values),
    )


def load(path: Path | str | None = None) -> Config:
    """The settings from `path`, else $MAATS_SERVER_CONFIG, else /opt/maats/server.toml.
    Only the last may be missing (then every setting is its default): a file named by
    `path` or $MAATS_SERVER_CONFIG that is not there is refused, so a slip in its name
    never quietly means the defaults."""
    named = path or os.environ.get("MAATS_SERVER_CONFIG")
    chosen = Path(named or DEFAULT_PATH)
    try:
        text = chosen.read_bytes().decode("utf-8")
    except FileNotFoundError:
        if named:
            raise ConfigError("the settings file named is not there") from None
        return Config()
    except (OSError, UnicodeDecodeError) as problem:
        raise ConfigError(f"the settings file cannot be read ({type(problem).__name__})") from None
    try:
        raw = tomllib.loads(text)
    except tomllib.TOMLDecodeError as problem:
        raise ConfigError(f"the settings file is not valid TOML: {problem}") from None
    return from_dict(raw)


def secrets(path: Path | str = SECRETS_PATH, environ=None) -> dict[str, str]:
    """MAATS_* secrets: those the service manager handed over in the environment,
    plus the file's own lines when this user may read it. Never logged."""
    found: dict[str, str] = {}
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        lines = []
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name, value = name.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if SECRET_NAME.match(name):
            found[name] = value
    environ = os.environ if environ is None else environ
    for name, value in environ.items():
        if SECRET_NAME.match(name) and name != "MAATS_SERVER_CONFIG":
            found[name] = value
    return found
