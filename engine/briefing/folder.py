"""The World briefings kept on this PC: the data folder's briefings\\ (docs/ARCHITECTURE.md, "World briefing
(part 1)").

    folder = BriefingFolder(home / "briefings")
    folder.write("2026-12-22.json", doc)           # atomic: a draft beside it, then put in place
    folder.read_day("2026-12-22")                   # that day's briefing, or None
    folder.read_before("2026-12-22")                # (the newest snapshot of the 7 days before, its day)
    folder.prune("2026-12-22")                      # files of days older than KEEP_DAYS go

One briefing a day (YYYY-MM-DD.json: its facts, official or computed only,
the model's name, how long it took, what the checker dropped) and one small
snapshot a day (YYYY-MM-DD.snapshot.json: figures and levels only). The
days are the PC's own. No publisher's headline or text is ever in them.
This is the one deliberate exception to "nothing of the news is kept".
Every call does file work: run it in a thread.
"""

import json
import logging
import os
import re
from datetime import date, timedelta
from pathlib import Path

log = logging.getLogger(__name__)

KEEP_DAYS = 30                      # today and the 29 days before
READ_MOST = 1_048_576               # bytes of one file, at most
BEFORE_DAYS = 7                     # an older snapshot is not compared
FORMAT = 1
NAME = re.compile(r"^(\d{4}-\d{2}-\d{2})(\.snapshot)?\.json(\.tmp)?$")


def _day(text: str) -> date | None:
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


class BriefingFolder:
    def __init__(self, folder: Path):
        self.folder = Path(folder)

    def write(self, name: str, doc: dict) -> bool:
        """Write one file whole or not at all. False (logged by type only) when it could not be written."""
        if not NAME.match(name) or name.endswith(".tmp"):
            raise ValueError("not a briefing file name")
        path = self.folder / name
        draft = path.with_name(name + ".tmp")
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            try:
                with open(draft, "w", encoding="utf-8", newline="\n") as out:
                    out.write(json.dumps(doc, ensure_ascii=False, indent=1))
                    out.flush()
                    os.fsync(out.fileno())
                os.replace(draft, path)
            except BaseException:
                try:
                    draft.unlink()
                except OSError:
                    pass
                raise
        except OSError as error:
            log.warning("a World briefing file could not be written: %s", type(error).__name__)
            return False
        return True

    def _read(self, name: str) -> dict | None:
        path = self.folder / name
        try:
            if not path.is_file() or path.stat().st_size > READ_MOST:
                return None
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log.warning("a World briefing file could not be read: %s", type(error).__name__)
            return None
        return doc if isinstance(doc, dict) and doc.get("format") == FORMAT else None

    def read_day(self, day: str) -> dict | None:
        """The briefing made on that day, or None."""
        if _day(day) is None:
            return None
        doc = self._read(f"{day}.json")
        return doc if doc is not None and doc.get("day") == day else None

    def read_snapshot(self, day: str) -> dict | None:
        """That day's snapshot, or None."""
        if _day(day) is None:
            return None
        doc = self._read(f"{day}.snapshot.json")
        return doc if doc is not None and doc.get("day") == day else None

    def read_before(self, today: str) -> tuple[dict | None, str | None]:
        """(the newest snapshot of a day before today, at most BEFORE_DAYS back, its day) or (None, None)."""
        now = _day(today)
        if now is None:
            return None, None
        for back in range(1, BEFORE_DAYS + 1):
            day = (now - timedelta(days=back)).isoformat()
            doc = self.read_snapshot(day)
            if doc is not None:
                return doc, day
        return None, None

    def prune(self, today: str) -> list[str]:
        """Remove the files of days before the KEEP_DAYS kept, and any draft left behind. Never touches a
        file of another name. The names removed."""
        now = _day(today)
        if now is None:
            return []
        first = (now - timedelta(days=KEEP_DAYS - 1)).isoformat()
        gone = []
        try:
            names = [entry.name for entry in os.scandir(self.folder) if entry.is_file(follow_symlinks=False)]
        except OSError:
            return gone
        for name in names:
            found = NAME.match(name)
            if found is None or not (found.group(3) or found.group(1) < first):
                continue
            try:
                (self.folder / name).unlink()
                gone.append(name)
            except OSError as error:
                log.warning("an old World briefing file could not be removed: %s", type(error).__name__)
        return sorted(gone)
