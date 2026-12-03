"""Which news items the user has read, remembered between starts.

docs/ARCHITECTURE.md, "News on the map: what shows when, topics, read pins".
An item is read once its item view in the News tab has been opened and then
closed; its circle then stops pulsing. Kept in `news-read.json` in the data
folder:

    {"version": 1, "read": {"n:fake-press:0000000000a1": [1, 1764600000.0], ...}}

Only the item's id, the severity it had when it was read, and when. Never a
title, an address or a place. An item that comes back with a HIGHER severity
is unread again (`is_read`).

    marks = ReadMarks(home / "news-read.json")    # None: in memory only
    marks.mark(item_id, severity, now)            # True when that changed anything
    marks.is_read(item_id, severity)
    marks.forget(ids)                             # the items left the news

A file that is missing, unreadable or of another shape counts as empty. A
failure to write is logged by its type only; the marks stay in memory and
are written again at the next change.
"""

import json
import logging
import os
import time
from pathlib import Path

from .model import ID_PATTERN

log = logging.getLogger(__name__)

VERSION = 1
MOST = 2000                     # marks kept at most; the oldest marking goes first
KEEP_SECONDS = 40 * 86400.0     # ... and none older than this
FILE_BYTES_AT_MOST = 1_000_000  # a larger file is not read (2,000 marks take about 120 kB)


def _severity(value) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 3:
        return None
    return value


def _moment(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        return None
    if value in (float("inf"), float("-inf")):
        return None
    return float(value)


class ReadMarks:
    def __init__(self, path: Path | None = None, clock=time.time):
        self.path = path
        self._clock = clock
        self._marks: dict[str, tuple[int, float]] = {}
        self._load()

    # ----------------------------------------------------------------- outside

    def __len__(self) -> int:
        return len(self._marks)

    def ids(self) -> list[str]:
        return list(self._marks)

    def is_read(self, item_id: str, severity: int) -> bool:
        """Read: marked, with a severity at least the item's now."""
        mark = self._marks.get(item_id)
        return mark is not None and mark[0] >= severity

    def mark(self, item_id: str, severity: int, now: float | None = None) -> bool:
        """Marks an item read at its present severity. True when that changed
        whether the item counts as read, or the severity it was read at."""
        if not isinstance(item_id, str) or not ID_PATTERN.match(item_id) or _severity(severity) is None:
            return False
        held = self._marks.get(item_id)
        if held is not None and held[0] >= severity:
            return False
        at = self._clock() if now is None else now
        self._marks.pop(item_id, None)          # (newest last: the dict keeps the order of marking)
        self._marks[item_id] = (severity, at)
        self._trim(at)
        self._save()
        return True

    def forget(self, ids) -> bool:
        """The items left the news: their marks go. True when one did."""
        gone = [item_id for item_id in ids if item_id in self._marks]
        for item_id in gone:
            del self._marks[item_id]
        if gone:
            self._save()
        return bool(gone)

    # ------------------------------------------------------------------ inside

    def _trim(self, now: float) -> None:
        for item_id in [item_id for item_id, (_sev, at) in self._marks.items() if now - at > KEEP_SECONDS]:
            del self._marks[item_id]
        while len(self._marks) > MOST:
            oldest = min(self._marks, key=lambda item_id: self._marks[item_id][1])
            del self._marks[oldest]

    def _load(self) -> None:
        if self.path is None:
            return
        try:
            if self.path.stat().st_size > FILE_BYTES_AT_MOST:
                log.warning("news-read.json is too large to read: no item counts as read")
                return
            stored = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        except (OSError, ValueError) as error:
            log.warning("news-read.json could not be read (%s): no item counts as read", type(error).__name__)
            return
        if not isinstance(stored, dict) or stored.get("version") != VERSION or not isinstance(stored.get("read"), dict):
            log.warning("news-read.json is not of the expected shape: no item counts as read")
            return
        entries = []
        for item_id, mark in stored["read"].items():
            if not isinstance(item_id, str) or not ID_PATTERN.match(item_id):
                continue
            if not isinstance(mark, list) or len(mark) != 2:
                continue
            severity, at = _severity(mark[0]), _moment(mark[1])
            if severity is None or at is None:
                continue
            entries.append((at, item_id, severity))
        for at, item_id, severity in sorted(entries):
            self._marks[item_id] = (severity, at)
        self._trim(self._clock())

    def _save(self) -> None:
        if self.path is None:
            return
        draft = self.path.with_name(self.path.name + ".tmp")
        body = {"version": VERSION, "read": {item_id: [severity, at] for item_id, (severity, at) in self._marks.items()}}
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            draft.write_text(json.dumps(body, separators=(",", ":")), encoding="utf-8")
            os.replace(draft, self.path)
        except OSError as error:
            # The type only: the error names the data folder's full path.
            log.warning("news-read.json could not be written (%s): the marks are kept in memory", type(error).__name__)
            try:
                draft.unlink()
            except OSError:
                pass
