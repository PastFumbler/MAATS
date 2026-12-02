"""The user's own keys for services that need one: <data folder>/keys.json.

    {"windy_webcams": "...", "windy_map_forecast": "..."}

The file is written by the user, by hand. MAATS only reads it, once, at start.
A missing, unreadable or malformed file simply means "no keys".

A key is a secret. The rules, kept here so they are kept in one place:

  * a key is only ever handed to the one part of the engine that sends it,
    and that part sends it in a request HEADER, never in an address;
  * it never goes to the window, into settings.json, a status entry, an
    error text or a log line. `Keys.redact()` blanks every key out of a text,
    and every text that comes back from a keyed service goes through it
    before anybody sees it; `KeyGuard` does the same for every log line, as
    a second net (run.py puts it on the log handlers);
  * printing or formatting a Keys object shows the names, never the values.

Names MAATS knows today: "windy_webcams" (the Windy camera source). The file
may hold other names ("windy_map_forecast" is for a later phase); they are
read, kept out of sight the same way, and not used.
"""

import json
import logging
import re
from pathlib import Path

log = logging.getLogger(__name__)

FILE_NAME = "keys.json"
MAX_FILE_BYTES = 64 * 1024
HIDDEN = "[key hidden]"
# What a key may look like: one run of plain visible characters. Anything else
# (a space, a line break, a quote) could not travel in a header safely.
_KEY_SHAPE = re.compile(r"[\x21-\x7e]{8,256}")
_NAME_SHAPE = re.compile(r"[a-z0-9_]{1,40}")


class Keys:
    """The keys found, by name. Hands one out with get(); hides them all with redact()."""

    def __init__(self, values: dict[str, str] | None = None):
        self._values = dict(values or {})

    def get(self, name: str) -> str | None:
        """The key of this name, or None. Only for the code that sends it."""
        return self._values.get(name)

    def has(self, name: str) -> bool:
        return name in self._values

    def names(self) -> list[str]:
        return sorted(self._values)

    def redact(self, text) -> str:
        """The text with every key blanked out. Safe to show or log."""
        text = str(text)
        # Longest first, in case one key happens to be part of another.
        for value in sorted(self._values.values(), key=len, reverse=True):
            text = text.replace(value, HIDDEN)
            # The same key as JSON writes it: a quote or a backslash in a key
            # gets a backslash before it there, and must be found all the same.
            as_json = json.dumps(value)[1:-1]
            if as_json != value:
                text = text.replace(as_json, HIDDEN)
        return text

    def __repr__(self) -> str:      # never the values
        return f"Keys({', '.join(self.names()) or 'none'})"

    __str__ = __repr__


def load_keys(home: Path) -> Keys:
    """Read <home>/keys.json. Never raises; says in the log which NAMES were found."""
    path = Path(home) / FILE_NAME
    try:
        with open(path, "rb") as file:
            raw = file.read(MAX_FILE_BYTES + 1)
    except OSError:
        return Keys()
    if len(raw) > MAX_FILE_BYTES:
        log.warning("%s is too large to be a list of keys; ignored", FILE_NAME)
        return Keys()
    try:
        stored = json.loads(raw.decode("utf-8-sig"))    # Notepad may add a byte-order mark
    except (ValueError, UnicodeError):
        # Not a word of the file's content here: it may be a key with a typing mistake.
        log.warning("%s is not readable JSON; no keys are in use", FILE_NAME)
        return Keys()
    if not isinstance(stored, dict):
        log.warning("%s must hold one JSON object; no keys are in use", FILE_NAME)
        return Keys()
    values = {}
    for name, value in stored.items():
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
