"""The favourites' own file for moving them (docs/ARCHITECTURE.md, "Favourites (part 1b): export and import").

One file holds every favourite and its recorded positions: JSON, packed with gzip (a plain JSON file is read
too). It says what it is, the version of its format, the store_id of the file it came from, the app version
that wrote it and when (whole UTC seconds). The server of a later part takes the same document.

Here are the document's shape, writing it and reading it back STRICTLY: the size of the file, the format, every
field's type and the shape of every key. Nothing here touches favourites.sqlite (store.py does), and no path is
ever chosen here: the engine asks Windows' own Save or Open box for it.
"""

import gzip
import io
import json
import math
import os
import re
import time
import zlib
from dataclasses import dataclass, field
from pathlib import Path

from ..protocol import FAVOURITES_MOST
from .store import FACT_COLUMNS, KINDS, POINTS_EACH_MOST, POINTS_MOST

FORMAT = 1
WHAT = "Planeteer - MAATS favourites"
# The file as it lies on disk, and once unpacked: the most positions kept (POINTS_MOST, about 50 bytes each as
# written here) fit inside both.
FILE_MOST_BYTES = 64 * 1024 * 1024
JSON_MOST_BYTES = 96 * 1024 * 1024
# What the JSON text may hold before it is read into memory, counted in its bytes: lists and objects ("[" and
# "{"), and values (","). A real file holds one list per point and a few per favourite, and six values per point
# and some twenty per favourite; the slack is for these characters inside names. Many tiny values ("[],[],...")
# would otherwise take far more memory than their bytes.
TEXT_SLACK = 100_000
BRACKETS_MOST = POINTS_MOST + 4 * FAVOURITES_MOST + TEXT_SLACK
COMMAS_MOST = 6 * POINTS_MOST + 30 * FAVOURITES_MOST + TEXT_SLACK
# Windows' Save and Open boxes show these (pywebview's form: "Description (*.ext;*.ext)").
FILE_TYPES = ("Favourites (*.json.gz;*.json)", "All files (*.*)")
NAME_MOST = 120
FACT_MOST = 80
WRITTEN_BY_MOST = 40

_TOP = {"what", "format", "store_id", "written_by", "exported_utc", "favourites"}
_FAV = {"kind", "ident", *FACT_COLUMNS, "added_utc", "changed_utc", "hidden", "last", "points"}
_LAST = ("utc", "lat", "lon", "speed_kn", "course", "alt_ft")
_IDENT = {"ship": re.compile(r"[0-9]{1,9}"), "plane": re.compile(r"[0-9a-f]{6}")}
_STORE_ID = re.compile(r"[0-9a-f]{32}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")

# The words (the window shows them as they are).
NOT_A_FILE_WORDS = "This is not a favourites file of Planeteer - MAATS, or it is damaged."
NEWER_FILE_WORDS = ("This file was written by a newer version of Planeteer - MAATS. Update the app to import "
                    "it.")
TOO_BIG_WORDS = "This file is too big to be a favourites file of Planeteer - MAATS."
UNREADABLE_WORDS = "The file could not be read. Check that it is still there, then try again."


class Refused(Exception):
    """The file cannot be imported: its words say why, in plain words."""

    def __init__(self, words: str):
        super().__init__(words)
        self.words = words


@dataclass
class Incoming:
    """One favourite of a file, checked. `points` are (t, lat, lon, speed_kn, course, alt_ft), as read."""
    kind: str
    ident: str
    facts: dict
    added_utc: int
    changed_utc: int
    hidden: bool
    last: tuple | None
    points: list[tuple] = field(default_factory=list)


@dataclass
class Imported:
    """A file read back and checked."""
    format: int
    store_id: str | None
    written_by: str | None
    exported_utc: int
    favourites: list[Incoming]


def suggested_name(now: float) -> str:
    """The name offered in the Save box: the app's and the day's (UTC)."""
    return f"Planeteer-MAATS favourites {time.strftime('%Y-%m-%d', time.gmtime(now))}.json.gz"


def _clean(value, most: int) -> str | None:
    """Text as the file takes it: no control characters, at most `most` characters, None when empty."""
    if not isinstance(value, str):
        return None
    value = " ".join(_CONTROL.sub(" ", value).split())[:most]
    return value or None


def favourite_out(row: dict, now: float) -> dict:
    """One favourite as store.export gives it, in the file's form. What the file could not take back is left
    out (a point with no place, a last position timed more than a day ahead by a feed's wrong clock), and a
    time ahead of `now` (this PC's clock set back since) is written as `now`, so that every file written here
    can be imported again. A hidden one keeps only what keeps it hidden: no fact, no last position, no point."""
    out = {"kind": row["kind"], "ident": row["ident"]}
    hidden = bool(row["hidden"])
    for name in FACT_COLUMNS:
        out[name] = None if hidden else _clean(row.get(name), NAME_MOST if name == "name" else FACT_MOST)
    out.update(added_utc=max(1, min(int(row["added_utc"]), int(now))),
               changed_utc=max(1, min(int(row["changed_utc"]), int(now))), hidden=hidden, last=None, points=[])
    if hidden:
        return out
    last = tuple(row.get(f"last_{name}") for name in _LAST)
    if _time(last[0], now) and _place(*last[1:]):
        out["last"] = dict(zip(_LAST, last))
    out["points"] = [list(point) for point in row["points"] if _int(point[0]) and point[0] > 0 and _place(*point[1:])]
    return out


def document(store_id: str | None, written_by: str, now: float, rows: list[dict]) -> dict:
    """The whole file's document, from store.export's rows."""
    return {"what": WHAT, "format": FORMAT, "store_id": store_id, "written_by": written_by[:WRITTEN_BY_MOST],
            "exported_utc": int(now), "favourites": [favourite_out(row, now) for row in rows]}


def write_document(path: str | os.PathLike, store_id: str | None, written_by: str, now: float,
                   rows: list[dict]) -> tuple[int, int]:
    """document() and write_file() together, in the caller's thread (never the engine's loop: a year of
    positions takes a second or more). The favourites and points written."""
    doc = document(store_id, written_by, now, rows)
    write_file(path, doc)
    return len(doc["favourites"]), sum(len(one["points"]) for one in doc["favourites"])


def write_file(path: str | os.PathLike, doc: dict) -> None:
    """Writes the document where the user chose, packed with gzip: first beside it under another name, then put
    in its place at once, so that a file already there is never left half written."""
    target = Path(path)
    temporary = target.with_name(f"{target.name}.part")
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    try:
        with open(temporary, "wb") as raw:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=int(doc["exported_utc"])) as packed:
                packed.write(text)
            raw.flush()
            os.fsync(raw.fileno())
        os.replace(temporary, target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def write_part(path: str | os.PathLike, data: bytes) -> Path:
    """One favourite's own file (part 2: CSV or GPX), written first beside its place under another name
    (<name>.part) and flushed to disk. The caller then puts it in place (put_in_place) or deletes it (drop_part),
    so that a file already there is never left half written, and nothing is put there the hiding rule refuses."""
    target = Path(path)
    temporary = target.with_name(f"{target.name}.part")
    try:
        with open(temporary, "wb") as raw:
            raw.write(data)
            raw.flush()
            os.fsync(raw.fileno())
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def put_in_place(part: Path, path: str | os.PathLike) -> None:
    try:
        os.replace(part, Path(path))
    except BaseException:
        Path(part).unlink(missing_ok=True)
        raise


def drop_part(part: Path) -> None:
    try:
        Path(part).unlink(missing_ok=True)
    except OSError:
        pass


def _unpack(raw: bytes) -> bytes:
    """The JSON text: gzip unpacked (never past JSON_MOST_BYTES), or the bytes as they are."""
    if raw[:2] != b"\x1f\x8b":
        return raw
    out = io.BytesIO()
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as packed:
            while chunk := packed.read(1024 * 1024):
                out.write(chunk)
                if out.tell() > JSON_MOST_BYTES:
                    raise Refused(TOO_BIG_WORDS)
    except MemoryError as error:
        raise Refused(TOO_BIG_WORDS) from error
    except (OSError, EOFError, gzip.BadGzipFile, zlib.error) as error:
        raise Refused(NOT_A_FILE_WORDS) from error
    return out.getvalue()


def _no_constant(name: str):
    raise ValueError(f"not a number: {name}")


def read_file(path: str | os.PathLike, now: float) -> Imported:
    """Reads a file the user chose and checks every part of it. Raises Refused (plain words) when it is not a
    favourites file, too big, damaged, of a newer format, or not as the format says."""
    try:
        with open(path, "rb") as handle:
            raw = handle.read(FILE_MOST_BYTES + 1)
    except OSError as error:
        raise Refused(UNREADABLE_WORDS) from error
    if len(raw) > FILE_MOST_BYTES:
        raise Refused(TOO_BIG_WORDS)
    text = _unpack(raw)
    if len(text) > JSON_MOST_BYTES:
        raise Refused(TOO_BIG_WORDS)
    if text.count(b"[") + text.count(b"{") > BRACKETS_MOST or text.count(b",") > COMMAS_MOST:
        raise Refused(TOO_BIG_WORDS)
    try:
        doc = json.loads(text.decode("utf-8"), parse_constant=_no_constant)
    except MemoryError as error:
        raise Refused(TOO_BIG_WORDS) from error
    except (UnicodeDecodeError, ValueError, RecursionError) as error:
        raise Refused(NOT_A_FILE_WORDS) from error
    return check(doc, now)


def _int(value) -> bool:
    return type(value) is int


def _number(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _text(value, most: int) -> bool:
    return value is None or (isinstance(value, str) and 0 < len(value) <= most and not _CONTROL.search(value))


def _time(value, now: float) -> bool:
    return _int(value) and 0 < value <= int(now) + 86400


def _place(lat, lon, speed, course, alt) -> bool:
    return (_number(lat) and -90 <= lat <= 90 and _number(lon) and -180 <= lon <= 180
            and (speed is None or (_number(speed) and 0 <= speed < 10_000))
            and (course is None or (_number(course) and -360 <= course <= 720))
            and (alt is None or (_int(alt) and -2_000 <= alt <= 200_000)))


def check(doc, now: float) -> Imported:
    """The document, checked as strictly as the format allows; a newer format is refused in plain words."""
    if not isinstance(doc, dict) or doc.get("what") != WHAT:
        raise Refused(NOT_A_FILE_WORDS)
    version = doc.get("format")
    if not _int(version) or version < 1:
        raise Refused(NOT_A_FILE_WORDS)
    if version > FORMAT:
        raise Refused(NEWER_FILE_WORDS)
    if set(doc) != _TOP:
        raise Refused(NOT_A_FILE_WORDS)
    store_id, written_by, exported = doc["store_id"], doc["written_by"], doc["exported_utc"]
    if store_id is not None and not (isinstance(store_id, str) and _STORE_ID.fullmatch(store_id)):
        raise Refused(NOT_A_FILE_WORDS)
    if not _text(written_by, WRITTEN_BY_MOST) or not _time(exported, now):
        raise Refused(NOT_A_FILE_WORDS)
    favourites = doc["favourites"]
    if not isinstance(favourites, list) or len(favourites) > FAVOURITES_MOST:
        raise Refused(NOT_A_FILE_WORDS)
    seen: set[tuple[str, str]] = set()
    total = 0
    checked = []
    for raw in favourites:
        one = _check_one(raw, now)
        key = (one.kind, one.ident)
        if key in seen:
            raise Refused(NOT_A_FILE_WORDS)
        seen.add(key)
        total += len(one.points)
        if total > POINTS_MOST:
            raise Refused(TOO_BIG_WORDS)
        checked.append(one)
    return Imported(version, store_id, written_by, exported, checked)


def _check_one(raw, now: float) -> Incoming:
    if not isinstance(raw, dict) or set(raw) != _FAV:
        raise Refused(NOT_A_FILE_WORDS)
    kind, ident = raw["kind"], raw["ident"]
    # A ship's MMSI (as the app names ships: up to nine digits) or a plane's fixed address (six lower-case hex
    # digits): never a plane with no fixed address ("~"), which cannot be followed over time.
    if kind not in KINDS or not isinstance(ident, str) or not _IDENT[kind].fullmatch(ident):
        raise Refused(NOT_A_FILE_WORDS)
    facts = {}
    for name in FACT_COLUMNS:
        value = raw[name]
        if not _text(value, NAME_MOST if name == "name" else FACT_MOST):
            raise Refused(NOT_A_FILE_WORDS)
        facts[name] = value
    added, changed, hidden = raw["added_utc"], raw["changed_utc"], raw["hidden"]
    if not _time(added, now) or not _time(changed, now) or type(hidden) is not bool:
        raise Refused(NOT_A_FILE_WORDS)
    if hidden and kind != "plane":
        # Only a plane is hidden at its owner's request: a ship marked hidden is not as the format says.
        raise Refused(NOT_A_FILE_WORDS)
    last = raw["last"]
    if last is not None:
        if not isinstance(last, dict) or set(last) != set(_LAST):
            raise Refused(NOT_A_FILE_WORDS)
        last = tuple(last[name] for name in _LAST)
        if not _time(last[0], now) or not _place(*last[1:]):
            raise Refused(NOT_A_FILE_WORDS)
    points = raw["points"]
    if not isinstance(points, list) or len(points) > POINTS_EACH_MOST:
        raise Refused(NOT_A_FILE_WORDS)
    checked = []
    for point in points:
        if not isinstance(point, list) or len(point) != 6 or not _int(point[0]) or point[0] <= 0:
            raise Refused(NOT_A_FILE_WORDS)
        if not _place(*point[1:]):
            raise Refused(NOT_A_FILE_WORDS)
        checked.append(tuple(point))
    if hidden:
        # A plane marked hidden at its owner's request comes in hidden, with no position of any kind, and no
        # name or fact either (only what keeps it hidden).
        last, checked = None, []
        facts = {name: None for name in FACT_COLUMNS}
    return Incoming(kind, ident, facts, added, changed, hidden, last, checked)


class FolderBoxes:
    """--source fake only (POST /api/test/favourites {"boxes"}): made-up Save and Open boxes that answer at once
    with a file of one folder of the data folder (test-boxes), or Cancel (None). The browser tests use them: no
    real box is ever opened by a test."""

    NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")

    @classmethod
    def wanted(cls, boxes) -> bool:
        return (isinstance(boxes, dict) and set(boxes) <= {"save", "open"}
                and all(value is None or (isinstance(value, str) and cls.NAME.fullmatch(value) and ".." not in value)
                        for value in boxes.values()))

    def __init__(self, folder: Path, save: str | None, open_: str | None):
        self.folder = Path(folder)
        self.names = {"save": save, "open": open_}
        self.asked: list[tuple] = []

    def _answer(self, which: str) -> str | None:
        name = self.names[which]
        if name is None:
            return None
        self.folder.mkdir(parents=True, exist_ok=True)
        return str(self.folder / name)

    def save(self, name: str, file_types) -> str | None:
        self.asked.append(("save", name, tuple(file_types)))
        return self._answer("save")

    def open(self, file_types) -> str | None:
        self.asked.append(("open", tuple(file_types)))
        return self._answer("open")
