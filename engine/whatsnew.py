"""What's new: a few plain lines about each version, shown in the window once
after an update (docs/ARCHITECTURE.md, "What's new").

The notes are written by hand with every release, in engine/data/whats-new.json,
newest first; the release's own entry is at the top:

    {"notes": [{"version": "0.3.24", "date": "2026-12-10", "lines": ["...", "..."]}, ...]}

They ship inside the app (engine/** goes into the zip), so the panel never needs
GitHub. The same file makes the text of the release on GitHub: the Release
workflow runs tools/make_release.py --release-notes, which writes the newest
entry between two fixed markers (`release_body`). A copy that is offered that
release reads its notes back from between those markers (`notes_from_release`,
engine/updates.py) and shows them, as plain text only, in the update offer.

Standard library only, and nothing imported from the engine package:
tools/make_release.py loads this very file by its path to check the notes before
anything is installed.
"""

import datetime
import json
import logging
import re
import unicodedata
from pathlib import Path

log = logging.getLogger(__name__)

NOTES_FILE = Path(__file__).resolve().parent / "data" / "whats-new.json"
# The rules of the file (`notes_problems`): 1 to 5 lines a version, each one
# sentence or two of 10 to 200 characters, ending with a full stop, with none
# of the signs GitHub would read as formatting.
MOST_LINES = 5
LINE_LEAST, LINE_MOST = 10, 200
NOT_IN_LINES = "<>`*_[]#|"
# The notes of an offered release, read from GitHub's text (`notes_from_release`).
OFFER_MOST_LINES = 8
OFFER_LINE_MOST = 200
OFFER_MOST_CHARACTERS = 2000
# The markers of the notes in a release's text on GitHub. Written by
# `release_body` and read by `notes_from_release`, so the two always agree.
BEGIN = "<!-- maats-notes {version} -->"
END = "<!-- /maats-notes -->"
INSTALL_WORDS = ("To install: download MAATS-windows-x64.zip below, extract it and double-click Install. "
                 "Already installed? Press Update in the app.")
SAID_UNREADABLE = "The notes of this version could not be read."

_VERSION = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}")   # plain digits only (\d takes any script's)
_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# Characters never kept: control and format characters (bidi marks, zero-width
# ones), private-use and lone surrogates.
_HIDDEN = ("Cc", "Cf", "Co", "Cs")


def version_key(text) -> tuple[int, int, int] | None:
    """(X, Y, Z) of "X.Y.Z" with plain digits, or None for anything else."""
    if not isinstance(text, str) or not _VERSION.fullmatch(text):
        return None
    major, minor, patch = (int(part) for part in text.split("."))
    return major, minor, patch


def is_newer(version, than) -> bool:
    """Strictly newer, compared as numbers. Anything unreadable is not newer."""
    mine, theirs = version_key(than), version_key(version)
    return mine is not None and theirs is not None and theirs > mine


def _hidden(character: str) -> bool:
    return unicodedata.category(character) in _HIDDEN


# ---------------------------------------------------------------- the file

def line_problem(line) -> str | None:
    """Why one line of the notes breaks the rules, or None."""
    if not isinstance(line, str):
        return "a line is not text"
    if not LINE_LEAST <= len(line) <= LINE_MOST:
        return f"a line has {len(line)} characters (10 to 200): {line[:40]!r}"
    if any(_hidden(character) for character in line):
        return f"a line holds a control or invisible character: {line[:40]!r}"
    if line != line.strip() or "  " in line or any(character.isspace() and character != " " for character in line):
        return f"a line has spaces at an end, two in a row, or another kind of space: {line[:40]!r}"
    if any(sign in line for sign in NOT_IN_LINES):
        return f"a line holds one of {NOT_IN_LINES}: {line[:40]!r}"
    if not line.endswith("."):
        return f"a line does not end with a full stop: {line[:40]!r}"
    return None


def entry_problems(entry) -> list[str]:
    """Why one entry of the notes breaks the rules ([] when it keeps them)."""
    if not isinstance(entry, dict) or set(entry) != {"version", "date", "lines"}:
        return ['an entry must hold exactly "version", "date" and "lines"']
    problems = []
    version = entry["version"]
    if version_key(version) is None:
        problems.append(f"the version {str(version)[:20]!r} is not of the form X.Y.Z")
    date = entry["date"]
    try:
        if not isinstance(date, str) or not _DATE.fullmatch(date):
            raise ValueError
        datetime.date.fromisoformat(date)
    except ValueError:
        problems.append(f"{version}: the date {str(date)[:20]!r} is not a real day written YYYY-MM-DD")
    lines = entry["lines"]
    if not isinstance(lines, list) or not 1 <= len(lines) <= MOST_LINES:
        problems.append(f"{version}: there must be 1 to {MOST_LINES} lines")
    else:
        problems += [f"{version}: {problem}" for problem in map(line_problem, lines) if problem]
    return problems


def notes_problems(raw, version: str | None = None) -> list[str]:
    """Every way the notes (the file, read as JSON) break the rules; [] when
    they keep them. With `version`, its entry must be the first: every
    release carries its own notes (pytest, and make_release before a build)."""
    if not isinstance(raw, dict) or set(raw) != {"notes"}:
        return ['the file must be an object holding only "notes"']
    notes = raw["notes"]
    if not isinstance(notes, list) or not notes:
        return ['"notes" must be a list with at least one entry']
    problems = []
    for entry in notes:
        problems += entry_problems(entry)
    keys = [version_key(entry.get("version")) if isinstance(entry, dict) else None for entry in notes]
    if None not in keys and any(newer <= older for newer, older in zip(keys, keys[1:])):
        problems.append("the versions must each be there once, newest first")
    first = notes[0].get("version") if isinstance(notes[0], dict) else None
    if version is not None and first != version:
        problems.append(f"there is no entry for {version} at the top")
    return problems


def read_notes(path: Path = NOTES_FILE):
    """The file, read as JSON (raises OSError or ValueError; RecursionError when nested too deep)."""
    return json.loads(Path(path).read_text(encoding="utf-8"))


def load_notes(current: str, path: Path = NOTES_FILE) -> tuple[list[dict], str | None]:
    """The notes the window may show, newest first, and None; or [] and the
    sentence that says they could not be read. Lenient, as the app must start
    whatever the file holds: an entry that breaks the rules is left out (and
    logged), the others kept; an entry newer than this version is left out.
    When this version's own entry is not among those kept, the sentence comes
    with them: what is there can still be listed, but it is not marked seen."""
    try:
        raw = read_notes(path)
    except (OSError, ValueError, RecursionError) as error:
        log.warning("whats-new.json could not be read: %s", type(error).__name__)
        return [], SAID_UNREADABLE
    notes = raw.get("notes") if isinstance(raw, dict) else None
    if not isinstance(notes, list):
        log.warning("whats-new.json holds no list of notes")
        return [], SAID_UNREADABLE
    kept: dict[str, dict] = {}
    for entry in notes:
        problems = entry_problems(entry)
        if problems:
            log.warning("whats-new.json: an entry was left out: %s", problems[0])
            continue
        if is_newer(entry["version"], current) or entry["version"] in kept:
            continue
        kept[entry["version"]] = {"version": entry["version"], "date": entry["date"], "lines": list(entry["lines"])}
    listed = sorted(kept.values(), key=lambda entry: version_key(entry["version"]), reverse=True)
    if current not in kept:
        log.warning("whats-new.json has no usable entry for %s", current)
        return listed, SAID_UNREADABLE
    return listed, None


def resolve_seen(current: str, versions: list[str], updated_from: str | None, first_install: bool) -> str:
    """The version whose notes a user with no `whats_new_seen` yet has seen
    (the setting is new in 0.3.24), worked out once:

    - started by an update or by Install over an older version (`updated_from`,
      older than this one): that version, so every version since shows;
    - the first start ever on this PC (`first_install`): this one, so nothing
      shows (the first-open tour does);
    - else (an earlier version ran here, nothing says which): the version
      before this one in the notes, so this version's notes show, once."""
    if is_newer(current, updated_from):
        return updated_from
    if first_install:
        return current
    older = [version for version in versions if is_newer(current, version)]
    return max(older, key=version_key) if older else current


# ---------------------------------------------------------------- the release's text on GitHub

def release_body(version: str, lines: list[str]) -> str:
    """The text of the release on GitHub: its notes between the markers, then how to install."""
    return "\n".join([BEGIN.format(version=version), f"What's new in {version}:", "",
                      *(f"- {line}" for line in lines), END, "", INSTALL_WORDS, ""])


def plain_line(text: str, most: int = OFFER_LINE_MOST) -> str:
    """One line of someone else's text as plain words: every kind of space as
    one space, control and invisible characters dropped, trimmed, and cut on
    a word at `most` characters (ending with "…")."""
    text = "".join(" " if character.isspace() else character for character in text)
    text = re.sub(" +", " ", "".join(character for character in text if not _hidden(character))).strip()
    if len(text) <= most:
        return text
    cut = text[:most - 1]
    space = cut.rfind(" ")
    if space >= most // 2:
        cut = cut[:space]
    return cut.rstrip(" ,;:.") + "…"


def notes_from_release(body, version: str) -> list[str] | None:
    """The notes of `version` in a release's text on GitHub: the lines that
    start with "- " between its markers, as plain text (plain_line), at most 8
    of them and 2,000 characters in all. None when there are none: no markers
    (a release made before 0.3.24, or by hand), markers of another version, or
    not text at all. Never anything but plain strings: the window shows them
    as text, never as HTML."""
    if not isinstance(body, str) or version_key(version) is None:
        return None
    begin = BEGIN.format(version=version)
    rows = body.splitlines()
    try:
        start = next(at for at, row in enumerate(rows) if row.strip() == begin)
        end = next(at for at in range(start + 1, len(rows)) if rows[at].strip() == END)
    except StopIteration:
        return None
    picked: list[str] = []
    total = 0
    for row in rows[start + 1:end]:
        row = row.strip()
        if not row.startswith("- "):
            continue
        line = plain_line(row[2:])
        if not line:
            continue
        if len(picked) == OFFER_MOST_LINES or total + len(line) > OFFER_MOST_CHARACTERS:
            break
        picked.append(line)
        total += len(line)
    return picked or None


def offer_notes_ok(value) -> bool:
    """Notes of an offered release as kept in update-check.json: none, or what notes_from_release could give."""
    if value is None:
        return True
    return (isinstance(value, list) and 1 <= len(value) <= OFFER_MOST_LINES
            and all(isinstance(line, str) and line and plain_line(line) == line for line in value)
            and sum(len(line) for line in value) <= OFFER_MOST_CHARACTERS)
