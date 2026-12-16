"""The pins of the maps server's bundle, and the check of a bundle (docs/SERVER.md, "Shipping a new version").

A bundle is one tar made on the PC by server/deploy/bundle.py from one commit:

    server/...                 the server program and this kit, from the commit (git archive)
    tools/get_pack.py, tools/cogtiff.py, tools/versatiles.py, tools/make_satellite.py, engine/mapcatalog.py
                               what the map fetch needs of the app's own tools, from the same commit
    wheels/*.whl               the Linux wheels of every package, each checked against requirements.lock
    bin/pmtiles                the map tool, from the pinned go-pmtiles Linux zip (pmtiles.lock)
    BUNDLE.json                the commit, and the SHA-256 of every wheel and of bin/pmtiles

Two pin files, made once on the PC with the internet (`python server/deploy/bundle.py pin`) and committed:
- server/deploy/requirements.lock: every line of server/requirements.txt with the SHA-256 of its one Linux
  wheel (pip's --require-hashes form). A line without a hash is refused here, by the bundle and by pip.
- server/deploy/pmtiles.lock: the go-pmtiles version, its Linux zip's name, address and SHA-256, and the
  SHA-256 of the pmtiles program inside it.

maats-release runs this file as the user maats on the server (`python3 -I check_bundle.py <folder>`) before it
makes the Python environment; bundle.py runs the same checks on the PC. Standard library only.
"""

from __future__ import annotations

import hashlib
import json
import re
import stat
import sys
from pathlib import Path

LOCK = "server/deploy/requirements.lock"
PMTILES_LOCK = "server/deploy/pmtiles.lock"
REQUIREMENTS = "server/requirements.txt"
APP_TOOLS = ("tools/get_pack.py", "tools/cogtiff.py", "tools/versatiles.py", "tools/make_satellite.py",
             "engine/mapcatalog.py")
TOP = {"server", "tools", "engine", "wheels", "bin", "BUNDLE.json"}
PMTILES_VERSION = "1.31.2"
PMTILES_ZIP = f"go-pmtiles_{PMTILES_VERSION}_Linux_x86_64.zip"
PMTILES_URL = f"https://github.com/protomaps/go-pmtiles/releases/download/v{PMTILES_VERSION}/{PMTILES_ZIP}"
SHA256 = re.compile(r"^[0-9a-f]{64}$")
PINNED = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([A-Za-z0-9.+!-]+)((?:\s+--hash=sha256:[0-9a-f]{64})+)$")
PLAIN = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([A-Za-z0-9.+!-]+)$")


class Problem(Exception):
    """The bundle or a pin file cannot be used; the message says why in plain words."""


def name_of(name: str) -> str:
    """A package name as pip compares them."""
    return re.sub(r"[-_.]+", "-", name).lower()


def logical_lines(text: str) -> list[str]:
    """The lines of a requirements file without comments and blank lines, with "\\" continuations joined."""
    joined, lines = "", []
    for raw in text.replace("\r\n", "\n").split("\n"):
        line = raw.split(" #", 1)[0].rstrip() if not raw.lstrip().startswith("#") else ""
        if line.endswith("\\"):
            joined += line[:-1] + " "
            continue
        line = (joined + line).strip()
        joined = ""
        if line:
            lines.append(" ".join(line.split()))
    if joined.strip():
        lines.append(" ".join(joined.split()))
    return lines


def requirements(text: str) -> dict[str, str]:
    """server/requirements.txt: package -> version (every line "name==version")."""
    found = {}
    for line in logical_lines(text):
        match = PLAIN.match(line)
        if not match:
            raise Problem(f"a line of the requirements is not \"name==version\": {line}")
        found[name_of(match.group(1))] = match.group(2)
    return found


def lock_problems(text: str, wanted: dict[str, str] | None = None) -> list[str]:
    """Why a requirements.lock cannot be used (empty: it can). Every line must pin one version with at least
    one SHA-256; with `wanted` (server/requirements.txt), exactly those packages at those versions."""
    problems, seen = [], {}
    lines = logical_lines(text)
    if not lines:
        problems.append("the lock names no package")
    for line in lines:
        match = PINNED.match(line)
        if not match:
            shown = re.split(r"[=<>!~;\s]", line, maxsplit=1)[0] or line
            problems.append(f"{shown}: not pinned with a SHA-256 (\"name==version --hash=sha256:...\")")
            continue
        name = name_of(match.group(1))
        if name in seen:
            problems.append(f"{name}: named twice")
        seen[name] = match.group(2)
    if wanted is not None:
        for name, version in sorted(wanted.items()):
            if name not in seen:
                problems.append(f"{name}: in the requirements but not in the lock")
            elif seen[name] != version:
                problems.append(f"{name}: {seen[name]} in the lock, {version} in the requirements")
        for name in sorted(set(seen) - set(wanted)):
            problems.append(f"{name}: in the lock but not in the requirements")
    return problems


def lock_hashes(text: str) -> dict[str, str]:
    """Every pinned SHA-256 of a usable lock -> its package."""
    found = {}
    for line in logical_lines(text):
        match = PINNED.match(line)
        if match:
            for digest in re.findall(r"sha256:([0-9a-f]{64})", match.group(3)):
                found[digest] = name_of(match.group(1))
    return found


def pmtiles_pin(text: str) -> dict:
    """pmtiles.lock: refused unless it pins the expected version with both SHA-256s."""
    try:
        pin = json.loads(text)
    except ValueError:
        raise Problem("pmtiles.lock is not valid JSON") from None
    if not isinstance(pin, dict) or pin.get("version") != PMTILES_VERSION or pin.get("zip") != PMTILES_ZIP \
            or pin.get("url") != PMTILES_URL:
        raise Problem(f"pmtiles.lock must pin go-pmtiles {PMTILES_VERSION} ({PMTILES_ZIP})")
    for name in ("zip_sha256", "binary_sha256"):
        if not isinstance(pin.get(name), str) or not SHA256.match(pin[name]):
            raise Problem(f"pmtiles.lock has no valid {name}")
    return pin


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        while chunk := source.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def check(folder: Path) -> list[str]:
    """Checks an unpacked bundle. Answers the lines to say; raises Problem."""
    for path in folder.rglob("*"):
        mode = path.lstat().st_mode
        if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
            raise Problem(f"the bundle holds something that is not a plain file or folder: {path.relative_to(folder)}")
    extra = sorted(one.name for one in folder.iterdir() if one.name not in TOP)
    if extra:
        raise Problem("the bundle holds unexpected things: " + ", ".join(extra))
    for name in ("BUNDLE.json", LOCK, PMTILES_LOCK, REQUIREMENTS, "server/app.py", "server/fetch_maps.py",
                 "bin/pmtiles", *APP_TOOLS):
        if not (folder / name).is_file():
            raise Problem(f"the bundle has no {name}")
    try:
        note = json.loads((folder / "BUNDLE.json").read_text(encoding="utf-8"))
    except ValueError:
        raise Problem("BUNDLE.json is not valid JSON") from None
    if not isinstance(note, dict) or not re.fullmatch(r"[0-9a-f]{40}", str(note.get("commit", ""))):
        raise Problem("BUNDLE.json names no commit")
    lock = (folder / LOCK).read_text(encoding="utf-8")
    problems = lock_problems(lock, requirements((folder / REQUIREMENTS).read_text(encoding="utf-8")))
    if problems:
        raise Problem("requirements.lock: " + "; ".join(problems))
    pinned = lock_hashes(lock)
    wheels = sorted((folder / "wheels").glob("*")) if (folder / "wheels").is_dir() else []
    covered = set()
    for wheel in wheels:
        digest = sha256_of(wheel)
        if not wheel.name.endswith(".whl") or digest not in pinned:
            raise Problem(f"wheels/{wheel.name} is not one of the pinned wheels")
        covered.add(pinned[digest])
    missing = sorted(set(pinned.values()) - covered)
    if missing:
        raise Problem("the bundle lacks the wheels of: " + ", ".join(missing))
    pin = pmtiles_pin((folder / PMTILES_LOCK).read_text(encoding="utf-8"))
    if sha256_of(folder / "bin" / "pmtiles") != pin["binary_sha256"]:
        raise Problem("bin/pmtiles is not the pinned map tool")
    return [f"bundle of commit {note['commit'][:12]}: {len(wheels)} pinned wheels, the pinned map tool"
            f" {pin['version']}"]


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 1:
        print("usage: check_bundle.py <unpacked bundle folder>")
        return 2
    try:
        for line in check(Path(argv[0])):
            print(line)
    except (Problem, OSError, UnicodeDecodeError) as problem:
        print(f"FAILED: {problem}")
        return 1
    print("SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
