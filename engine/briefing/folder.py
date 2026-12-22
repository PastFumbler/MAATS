"""The World briefings kept on this PC: the data folder's briefings\\ (docs/ARCHITECTURE.md, "World briefing
(part 1)" and "(part 2)").

    folder = BriefingFolder(home / "briefings")
    folder.write("2026-12-22.json", doc)           # atomic: a draft beside it, then put in place
    folder.read_day("2026-12-22")                   # that day's briefing, or None
    folder.read_before("2026-12-22")                # (the newest snapshot of the 7 days before, its day)
    folder.prune("2026-12-22")                      # files of days older than KEEP_DAYS go
    folder.days("2026-12-22")                       # the briefings kept, newest first, in short
    folder.read_daily() / folder.write_daily(day)   # the day of the last daily run (daily.json)
    folder.read_passed() / folder.write_passed(day, "07:00")   # a time chosen after it had passed that day

One briefing a day (YYYY-MM-DD.json: its facts, official or computed only,
the model's name, how long it took, what the checker dropped, its checked
sentences in written mode and how many were replaced, and of each press story
put under a theme only its publisher, its source's id and its link) and one
small snapshot a day (YYYY-MM-DD.snapshot.json: figures and levels only).
daily.json holds only the day of the last daily run, and the day and time of
a daily time that was chosen after it had passed that day. The days are the PC's
own. No publisher's headline or text is ever in them. This is the one
deliberate exception to "nothing of the news is kept". Every call does file
work: run it in a thread.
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
# {"format": 1, "day": "YYYY-MM-DD", "passed": {"day": "YYYY-MM-DD", "time": "HH:MM"}}: the day of the last daily
# run, and a time chosen after it had passed that day (that day waits for the next one). Either may be missing.
DAILY = "daily.json"
_HHMM = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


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
        if not (NAME.match(name) or name == DAILY) or name.endswith(".tmp"):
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
            if name != DAILY + ".tmp" and (found is None or not (found.group(3) or found.group(1) < first)):
                continue
            try:
                (self.folder / name).unlink()
                gone.append(name)
            except OSError as error:
                log.warning("an old World briefing file could not be removed: %s", type(error).__name__)
        return sorted(gone)

    def read_daily(self) -> str | None:
        """The day of the last daily run, or None."""
        doc = self._read(DAILY)
        day = doc.get("day") if doc is not None else None
        return day if isinstance(day, str) and _day(day) is not None and len(day) == 10 else None

    def write_daily(self, day: str) -> bool:
        """Note that the daily run has run on that day (a note of a passed time goes: the day has had its run)."""
        return self.write(DAILY, {"format": FORMAT, "day": day})

    def read_passed(self) -> tuple[str, str] | None:
        """(day, "HH:MM"): a daily time chosen on that day after it had passed; or None."""
        doc = self._read(DAILY)
        passed = doc.get("passed") if doc is not None else None
        if not isinstance(passed, dict):
            return None
        day, hhmm = passed.get("day"), passed.get("time")
        if not isinstance(day, str) or len(day) != 10 or _day(day) is None:
            return None
        return (day, hhmm) if isinstance(hhmm, str) and _HHMM.match(hhmm) else None

    def write_passed(self, day: str, hhmm: str) -> bool:
        """Note that the time `hhmm` was chosen on `day` after it had passed: no run for it that day. The day of
        the last run stays."""
        doc = {"format": FORMAT}
        ran = self.read_daily()
        if ran is not None:
            doc["day"] = ran
        doc["passed"] = {"day": day, "time": hhmm}
        return self.write(DAILY, doc)

    def days(self, today: str) -> list[dict]:
        """The briefings kept, newest first, at most KEEP_DAYS, each in short: {"day", "date", "made", "model",
        "mode", "by", "replaced", "kind"}. A file of part 1 reads as mode "facts", by "button", 0 replaced. "kind"
        says what was shown (kind_of)."""
        now = _day(today)
        if now is None:
            return []
        first = (now - timedelta(days=KEEP_DAYS - 1)).isoformat()
        try:
            names = [entry.name for entry in os.scandir(self.folder) if entry.is_file(follow_symlinks=False)]
        except OSError:
            return []
        found = []
        for name in names:
            match = NAME.match(name)
            if match is None or match.group(2) or match.group(3) or _day(match.group(1)) is None:
                continue
            if first <= match.group(1) <= today:
                found.append(match.group(1))
        listed = []
        for day in sorted(set(found), reverse=True)[:KEEP_DAYS]:
            doc = self.read_day(day)
            if doc is None:
                continue
            made = doc.get("made")
            model = doc.get("model")
            replaced = doc.get("replaced")
            listed.append({
                "day": day, "date": f"{_day(day).day} {_day(day):%b %Y}",
                "made": float(made) if isinstance(made, (int, float)) and not isinstance(made, bool) else None,
                "model": model if isinstance(model, str) else None,
                "mode": "written" if doc.get("mode") == "written" else "facts",
                "by": "daily" if doc.get("by") == "daily" else "button",
                "replaced": replaced if isinstance(replaced, int) and not isinstance(replaced, bool)
                and 0 <= replaced <= 99 else 0,
                "kind": kind_of(doc)})
        return listed


def kind_of(doc: dict) -> str:
    """What a kept briefing showed: "written" (the AI's checked sentences), "ordered" (the facts in the AI's order),
    "set-aside" (written mode, but too many sentences failed: the facts in its order instead) or "plain" (the plain
    list of facts: no AI, or its answer could not be used). A model is named on every path after one was chosen,
    so the model alone does not say whether its text was used."""
    themes = doc.get("themes")
    if not isinstance(doc.get("model"), str) or not isinstance(themes, list) or not themes:
        return "plain"
    if doc.get("why") == "written-discarded":
        return "set-aside"
    return "written" if doc.get("mode") == "written" else "ordered"
