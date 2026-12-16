"""The user's own keys for services that need one: <data folder>/keys.json.

    {"windy_webcams": "...", "openwaters_token": "...", "windy_map_forecast": "..."}

The file may be written by hand, and since the Settings panel (3 December
2026) the engine writes it too, but only when the user saves or removes a key
there (docs/ARCHITECTURE.md, "Keys", AMENDED, and "Settings panel"). It is
read once at start. A missing, unreadable or malformed file means "no keys";
the engine never writes over a file it could not read.

A key is a secret. The rules, kept here so they are kept in one place:

  * a key is only ever handed to the one part of the engine that sends it,
    and that part sends it in a request HEADER, never in an address;
  * it never goes to the window, into settings.json, a status entry, an
    error text or a log line. `Keys.redact()` blanks every key out of a text,
    and every text that comes back from a keyed service goes through it
    before anybody sees it; `KeyGuard` does the same for every log line, as
    a second net (run.py puts it on the log handlers). What goes to the
    window is blanked by `Keys.redact_json()`, inside the string values of
    the message, never in the finished JSON text, so a blanked value can
    never break the JSON or blank one of its names;
  * a key that arrives from the page is known to the redaction BEFORE it is
    sent to a service or saved (`Keys.watch`), also one that is only tested
    or is refused by the service; a value refused before that (unknown key
    name, not the shape of a key, a test too soon) goes nowhere and is not
    remembered. A removed key stays blanked until the app closes. At most
    `WATCH_MOST` tested values and `RETIRED_MOST` removed keys are
    remembered, the oldest forgotten first;
  * printing or formatting a Keys object shows the names, never the values.

Names MAATS knows (`KNOWN`): "windy_webcams" (the Windy camera source),
"openwaters_token" (the Open Waters ship feed; moved here from settings.json),
"maats_server" (Server maps: the map pass of the user's own MAATS server,
"maats-pass:<host>[:<port>]:<key>", which holds both its address and the
access key; engine/serverlink.py) and "windy_map_forecast" (not used; it can
only be removed from the page). A map pass's two parts, the address and the
key, are blanked on their own too, wherever a pass is.
The file may hold other names; they are read, kept out of sight the same
way, kept exactly as they are when the engine writes the file, and not used.
"""

import json
import logging
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path

log = logging.getLogger(__name__)

FILE_NAME = "keys.json"
MAX_FILE_BYTES = 64 * 1024
HIDDEN = "[key hidden]"
# What a key may look like: one run of plain visible characters. Anything else
# (a space, a line break, a quote) could not travel in a header safely.
_KEY_SHAPE = re.compile(r"[\x21-\x7e]{8,1024}")
_NAME_SHAPE = re.compile(r"[a-z0-9_]{1,40}")
# The last four characters of a key are shown only for a key at least this long.
ENDS_FROM = 20
# A map pass (engine/serverlink.py): its address and its key are blanked on their own as well
# (the address whatever its length; the key only from this length on).
PASS_PREFIX = "maats-pass:"
PART_LEAST = 6
# How many values that only passed through (tested, refused by the service),
# and how many removed or replaced keys, the redaction remembers: each one is
# looked for in every message, so the list must not grow without end.
WATCH_MOST = 32
RETIRED_MOST = 32


@dataclass(frozen=True)
class KeyName:
    name: str
    label: str
    used: bool          # some part of MAATS sends it
    testable: bool      # the Settings panel can test it and enter it


KNOWN = (
    KeyName("windy_webcams", "Windy webcams key", used=True, testable=True),
    KeyName("openwaters_token", "Open Waters token", used=True, testable=True),
    KeyName("maats_server", "Server maps", used=True, testable=True),
    KeyName("windy_map_forecast", "Windy map forecast key (not used yet)", used=False, testable=False),
)
BY_NAME = {known.name: known for known in KNOWN}


def key_shape_ok(value) -> bool:
    """Is this (already trimmed) text the shape of a key?"""
    return isinstance(value, str) and _KEY_SHAPE.fullmatch(value) is not None


class KeysFileUnreadable(Exception):
    """keys.json exists but is not one readable JSON object. Never says why in its words."""

    def __init__(self):
        super().__init__("keys.json could not be read")


class Keys:
    """The keys found, by name. Hands one out with get(); hides them all with redact().

    Besides the keys in use it remembers, until the app closes, the keys
    that were removed or replaced ("retired") and the values that only
    passed through (`watch`: tested, or refused by the service), so that
    none of them can ever leave the engine either."""

    def __init__(self, values: dict[str, str] | None = None):
        self._values = dict(values or {})
        self._retired: list[str] = []
        self._watched: dict[str, None] = {}     # in the order they came, oldest first
        self._lock = threading.Lock()
        # (the keys as they are, the keys as they are and as JSON writes them),
        # longest first; one pair, swapped whole on a change.
        self._needles: tuple[tuple[str, ...], tuple[str, ...]] = ((), ())
        # False when keys.json exists but could not be read (load_keys says).
        self.file_readable = True
        self._rebuild()

    def get(self, name: str) -> str | None:
        """The key of this name, or None. Only for the code that sends it."""
        return self._values.get(name)

    def has(self, name: str) -> bool:
        return name in self._values

    def names(self) -> list[str]:
        return sorted(self._values)

    def ends(self, name: str) -> str | None:
        """The last four characters, only for a key of ENDS_FROM characters or more."""
        value = self._values.get(name)
        return value[-4:] if value is not None and len(value) >= ENDS_FROM else None

    # ------------------------------------------------------------ changes

    def watch(self, value) -> None:
        """A value from the page that is about to be sent to a service or
        saved: blanked from now on, whatever becomes of it. Only the shape of
        a key is taken on (anything else is refused before it goes anywhere)."""
        if not isinstance(value, str):
            return
        trimmed = value.strip()
        if not key_shape_ok(trimmed):
            return
        with self._lock:
            self._watched.pop(trimmed, None)
            self._watched[trimmed] = None
            while len(self._watched) > WATCH_MOST:
                del self._watched[next(iter(self._watched))]
            self._rebuild()

    def set(self, name: str, value: str) -> None:
        """Use this key from now on (the one it replaces stays blanked)."""
        self.watch(value)
        with self._lock:
            old = self._values.get(name)
            if old is not None and old != value:
                self._retire(old)
            self._values[name] = value
            self._rebuild()

    def remove(self, name: str) -> None:
        """No key of this name from now on; its value stays blanked until the app closes."""
        with self._lock:
            old = self._values.pop(name, None)
            if old is not None:
                self._retire(old)
            self._rebuild()

    def _retire(self, old: str) -> None:
        if old in self._retired:
            self._retired.remove(old)
        self._retired.append(old)
        del self._retired[:-RETIRED_MOST]

    def _rebuild(self) -> None:
        raw, both = set(), set()
        for value in [*self._values.values(), *self._retired, *self._watched]:
            for needle in (value, *_pass_parts(value)):
                raw.add(needle)
                both.add(needle)
                # The same key as JSON writes it: a quote or a backslash in a key
                # gets a backslash before it there, and must be found all the same.
                both.add(json.dumps(needle)[1:-1])
        # Longest first, in case one key happens to be part of another.
        self._needles = (tuple(sorted(raw, key=len, reverse=True)),
                         tuple(sorted(both, key=len, reverse=True)))

    # ------------------------------------------------------------ hiding

    def redact(self, text) -> str:
        """The text with every key blanked out. Safe to show or log."""
        text = str(text)
        for value in self._needles[1]:      # one tuple, swapped whole on a change
            if value in text:
                text = text.replace(value, HIDDEN)
        return text

    def redact_json(self, data, dumps) -> str:
        """`dumps(data)`, with every key blanked out of every string in it
        (the names of objects too), never out of the JSON text itself: a
        blanked value can then never break the JSON or blank one of its names.
        Most messages hold no key at all and are written once, as they are."""
        raw, both = self._needles
        text = dumps(data)
        if not any(value in text for value in both):
            return text
        return dumps(self._clean(data, raw))

    @staticmethod
    def _clean(item, needles):
        if isinstance(item, str):
            for value in needles:
                if value in item:
                    item = item.replace(value, HIDDEN)
            return item
        if isinstance(item, dict):
            return {Keys._clean(name, needles) if isinstance(name, str) else name: Keys._clean(value, needles)
                    for name, value in item.items()}
        if isinstance(item, (list, tuple)):
            return [Keys._clean(value, needles) for value in item]
        return item

    def __repr__(self) -> str:      # never the values
        return f"Keys({', '.join(self.names()) or 'none'})"

    __str__ = __repr__


def _pass_parts(value: str) -> tuple[str, ...]:
    """A map pass's address and key, blanked on their own as well; () for any other value.

    The address is taken as written and as the link uses it (lower case, without https:// or a last /),
    with and without its port, whatever its length: a server's name is never short enough to be harmless.
    Only the key part must be PART_LEAST long (a key cut short is not a key)."""
    if not value.lower().startswith(PASS_PREFIX):
        return ()
    address, _, key = value[len(PASS_PREFIX):].strip().rpartition(":")
    bare = address.strip()
    if bare.lower().startswith("https://"):
        bare = bare[len("https://"):]
    bare = bare.rstrip("/")
    used = bare.lower()
    parts = {address, bare, bare.partition(":")[0], used, used.partition(":")[0]}
    found = [part for part in parts if len(part) >= 3 and "." in part]
    if len(key) >= PART_LEAST:
        found.append(key)
    return tuple(found)


# ------------------------------------------------------------------ the file


def read_keys_file(home: Path) -> dict | None:
    """The whole of keys.json as found (every name, every value), None when
    there is no file. Raises KeysFileUnreadable when the file exists but is
    not one readable JSON object of at most 64 kB."""
    path = Path(home) / FILE_NAME
    try:
        with open(path, "rb") as file:
            raw = file.read(MAX_FILE_BYTES + 1)
    except FileNotFoundError:
        return None
    except OSError:
        raise KeysFileUnreadable() from None
    if len(raw) > MAX_FILE_BYTES:
        raise KeysFileUnreadable()
    try:
        stored = json.loads(raw.decode("utf-8-sig"))    # Notepad may add a byte-order mark
    except (ValueError, UnicodeError):
        raise KeysFileUnreadable() from None
    if not isinstance(stored, dict):
        raise KeysFileUnreadable()
    return stored


def load_keys(home: Path) -> Keys:
    """Read <home>/keys.json. Never raises; says in the log which NAMES were found."""
    try:
        stored = read_keys_file(home)
    except KeysFileUnreadable:
        # Not a word of the file's content here: it may be a key with a typing mistake.
        log.warning("%s could not be read as one JSON object; no keys are in use", FILE_NAME)
        keys = Keys()
        keys.file_readable = False
        return keys
    values = {}
    for name, value in (stored or {}).items():
        if not isinstance(name, str) or not _NAME_SHAPE.fullmatch(name):
            continue
        if isinstance(value, str) and _KEY_SHAPE.fullmatch(value.strip()):
            values[name] = value.strip()
        elif value not in ("", None):
            log.warning("%s: the value of %r does not look like a key; ignored", FILE_NAME, name)
    keys = Keys(values)
    if values:
        log.info("keys found in %s: %s", FILE_NAME, ", ".join(keys.names()))
    return keys


def save_keys(home: Path, name: str, value: str | None) -> bool:
    """Set (or, with None, take out) one name in keys.json, keeping every
    other name and value exactly as found. Written beside the file and
    swapped in, so a failure leaves the old file whole. Raises
    KeysFileUnreadable (nothing written) when the file exists but could not
    be read, and OSError when the disk refused. Answers whether it wrote."""
    home = Path(home)
    stored = read_keys_file(home)
    if stored is None:
        if value is None:
            return False                    # nothing to take out of a file that is not there
        stored = {}
    if value is None:
        if name not in stored:
            return False
        del stored[name]
    else:
        stored[name] = value
    home.mkdir(parents=True, exist_ok=True)
    path = home / FILE_NAME
    draft = home / (FILE_NAME + ".tmp")
    try:
        with open(draft, "w", encoding="utf-8", newline="\n") as file:
            file.write(json.dumps(stored, indent=2, ensure_ascii=False) + "\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(draft, path)
    except BaseException:
        try:
            draft.unlink()
        except OSError:
            pass
        raise
    return True


# ------------------------------------------------------------------ the logs


class KeyGuard(logging.Filter):
    """Blanks every key out of every log line, whatever wrote it. A second
    net: nothing in MAATS puts a key into a log line in the first place."""

    def __init__(self, keys: Keys):
        super().__init__()
        self.keys = keys

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:
            message = str(record.msg)
        record.msg, record.args = self.keys.redact(message), None
        if record.exc_info:
            # Write the traceback out now, so that it can be cleaned as well.
            record.exc_text = self.keys.redact(logging.Formatter().formatException(record.exc_info))
            record.exc_info = None
        elif record.exc_text:
            record.exc_text = self.keys.redact(record.exc_text)
        return True


def guard_logs(keys: Keys) -> None:
    """Put a KeyGuard on every log handler in use (call after logging is set up)."""
    for handler in logging.getLogger().handlers:
        handler.addFilter(KeyGuard(keys))
