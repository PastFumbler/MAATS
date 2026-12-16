"""The maps server's bundle, made on the PC (docs/SERVER.md, "Shipping a new version").

    python server/deploy/bundle.py pin                       make the two pin files (needs the internet; once)
    python server/deploy/bundle.py build --commit <rev> --out <file.tar>
                                                              the bundle of that commit (fetches what it lacks)

deploy.ps1 runs `build`; the server then needs no internet for its own software, and reaches only the map
publishers (server/fetch_maps.py).

`pin` fetches, on this PC, the Linux wheel (CPython 3.12, x86_64) of every line of server/requirements.txt and
the go-pmtiles Linux zip, and writes their SHA-256s into server/deploy/requirements.lock and
server/deploy/pmtiles.lock. Each digest is checked against a second source first: PyPI's own list of the
release's files for a wheel, GitHub's listed digest for the zip. Review the two files, then commit them. It
never overwrites a pin file unless told to (--again).

`build` reads the pin files of the commit itself (a commit without them is refused), fetches into a cache
folder on this PC (%LOCALAPPDATA%\\MAATS-server-kit) any wheel or zip it lacks, checks every one against its pin,
and writes one tar (check_bundle.py describes it) with plain files only: no links, owner root, modes 644/755.
Nothing private goes into a bundle: no address, no key, no settings of the owner.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_bundle  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
AGENT = "MAATS-server-kit/1"
PLATFORMS = ("manylinux_2_28_x86_64", "manylinux_2_17_x86_64", "manylinux2014_x86_64", "manylinux1_x86_64")
CODE = ("server", *check_bundle.APP_TOOLS)
GITHUB_RELEASE = "https://api.github.com/repos/protomaps/go-pmtiles/releases/tags/v" + check_bundle.PMTILES_VERSION
PYPI_FILES = "https://pypi.org/pypi/{name}/{version}/json"
# Files the server's shell or systemd reads: a CR in them would break them there.
LF_ONLY = (".sh", "/maats-release", "/maats-team-busy", ".service", ".slice", ".sudoers")


class Refused(Exception):
    """Nothing was made; the message says why in plain words."""


def say(text: str) -> None:
    print(text, flush=True)


def cache_folder() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home())
    return Path(base) / "MAATS-server-kit"


def git(*arguments: str, repo: Path = REPO) -> bytes:
    """git in `repo`, with the files' line ends exactly as committed (LF): git for Windows' own default
    (core.autocrlf=true) would otherwise hand the server's shell scripts out with CRLF, which bash cannot run."""
    done = subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "core.eol=lf", "-C", str(repo), *arguments],
                          capture_output=True)
    if done.returncode != 0:
        raise Refused("git said: " + done.stderr.decode("utf-8", "replace").strip()[:300])
    return done.stdout


# --- fetching (replaced in the tests: no test reaches the internet) ------------------------------------------

def fetch_url(url: str, target: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": AGENT})
    with urllib.request.urlopen(request, timeout=120) as answer, open(target, "wb") as out:
        shutil.copyfileobj(answer, out)


def fetch_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as answer:
        return json.loads(answer.read())


def fetch_wheels(lines: list[str], target: Path, hashed: bool) -> None:
    """pip download of exactly these lines' Linux wheels (CPython 3.12, x86_64), no dependencies."""
    with tempfile.TemporaryDirectory() as folder:
        listed = Path(folder) / "requirements.txt"
        listed.write_text("\n".join(lines) + "\n", encoding="utf-8")
        command = [sys.executable, "-m", "pip", "download", "--no-deps", "--only-binary=:all:", "--python-version",
                   "3.12", "--implementation", "cp", "--abi", "cp312", "--abi", "abi3", "--abi", "none",
                   "--disable-pip-version-check", "--no-cache-dir", "-d", str(target), "-r", str(listed)]
        for platform in PLATFORMS:
            command += ["--platform", platform]
        if hashed:
            command.append("--require-hashes")
        done = subprocess.run(command, capture_output=True, text=True)
        if done.returncode != 0:
            raise Refused("pip could not fetch the wheels:\n" + (done.stdout + done.stderr)[-1500:])


# --- pin ---------------------------------------------------------------------------------------------------

def pin(repo: Path = REPO, again: bool = False) -> list[str]:
    lock_path = repo / check_bundle.LOCK
    pmtiles_path = repo / check_bundle.PMTILES_LOCK
    if not again and (lock_path.exists() or pmtiles_path.exists()):
        raise Refused("the pin files are already there; give --again to make them afresh")
    wanted = check_bundle.requirements((repo / check_bundle.REQUIREMENTS).read_text(encoding="utf-8"))
    lines = [f"{name}=={version}" for name, version in sorted(wanted.items())]
    with tempfile.TemporaryDirectory() as folder:
        wheels = Path(folder) / "wheels"
        wheels.mkdir()
        fetch_wheels(lines, wheels, hashed=False)
        found = {}
        for wheel in sorted(wheels.glob("*.whl")):
            name = check_bundle.name_of(wheel.name.split("-", 1)[0])
            if name in found:
                raise Refused(f"pip fetched two wheels of {name}")
            digest = check_bundle.sha256_of(wheel)
            listed = fetch_json(PYPI_FILES.format(name=name, version=wanted.get(name, "")))
            known = {one.get("filename"): one.get("digests", {}).get("sha256") for one in listed.get("urls", [])}
            if known.get(wheel.name) != digest:
                raise Refused(f"{wheel.name}: its SHA-256 is not the one PyPI lists; nothing was pinned")
            found[name] = digest
        missing = sorted(set(wanted) - set(found))
        if missing:
            raise Refused("no Linux wheel for: " + ", ".join(missing))
        zip_path = Path(folder) / check_bundle.PMTILES_ZIP
        fetch_url(check_bundle.PMTILES_URL, zip_path)
        zip_digest = check_bundle.sha256_of(zip_path)
        release = fetch_json(GITHUB_RELEASE)
        listed = {one.get("name"): one.get("digest") for one in release.get("assets", [])}
        if listed.get(check_bundle.PMTILES_ZIP) != f"sha256:{zip_digest}":
            raise Refused("the go-pmtiles zip's SHA-256 is not the one GitHub lists; nothing was pinned")
        binary = hashlib.sha256(pmtiles_program(zip_path)).hexdigest()
    lock = ["# The maps server's packages, each pinned to its one Linux wheel (CPython 3.12, x86_64) by SHA-256.",
            "# Made by `python server/deploy/bundle.py pin` on " + today() + ": checked against PyPI's own list.",
            *(f"{name}=={wanted[name]} --hash=sha256:{found[name]}" for name in sorted(found))]
    lock_path.write_text("\n".join(lock) + "\n", encoding="utf-8", newline="\n")
    pmtiles_path.write_text(json.dumps({
        "version": check_bundle.PMTILES_VERSION, "zip": check_bundle.PMTILES_ZIP, "url": check_bundle.PMTILES_URL,
        "zip_sha256": zip_digest, "binary_sha256": binary, "checked": f"{today()}, against GitHub's listed digest",
    }, indent=1) + "\n", encoding="utf-8", newline="\n")
    return [f"pinned {len(found)} wheels and go-pmtiles {check_bundle.PMTILES_VERSION}: review"
            f" {check_bundle.LOCK} and {check_bundle.PMTILES_LOCK}, then commit them"]


def today() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")


def pmtiles_program(zip_path: Path) -> bytes:
    with zipfile.ZipFile(zip_path) as bundle:
        names = [one for one in bundle.namelist() if one.rsplit("/", 1)[-1] == "pmtiles"]
        if len(names) != 1:
            raise Refused("the go-pmtiles zip does not hold exactly one pmtiles program")
        return bundle.read(names[0])


# --- build -------------------------------------------------------------------------------------------------

def from_commit(commit: str, path: str, repo: Path) -> str:
    try:
        return git("show", f"{commit}:{path}", repo=repo).decode("utf-8")
    except Refused:
        raise Refused(f"the commit has no {path}: make the pins first (bundle.py pin), commit them, then ship"
                      ) from None


def cached_wheels(lock: str, cache: Path) -> dict[str, Path]:
    """Every pinned wheel from the cache, fetched (pip --require-hashes) when one is missing. Answers
    digest -> path; every file is checked here again."""
    pinned = check_bundle.lock_hashes(lock)
    wheels = cache / "wheels"
    wheels.mkdir(parents=True, exist_ok=True)

    def have() -> dict[str, Path]:
        found = {}
        for wheel in wheels.glob("*.whl"):
            digest = check_bundle.sha256_of(wheel)
            if digest in pinned:
                found[digest] = wheel
        return found
    found = have()
    if {pinned[digest] for digest in found} != set(pinned.values()):
        fetch_wheels(check_bundle.logical_lines(lock), wheels, hashed=True)
        found = have()
    missing = sorted(set(pinned.values()) - {pinned[digest] for digest in found})
    if missing:
        raise Refused("these pinned wheels could not be had: " + ", ".join(missing))
    one_each = {}
    for digest, path in sorted(found.items(), key=lambda item: item[1].name):
        one_each.setdefault(pinned[digest], (digest, path))
    return dict(one_each.values())


def cached_pmtiles(pin_: dict, cache: Path) -> bytes:
    """The pmtiles program from the pinned zip (fetched when not in the cache), checked against both pins."""
    zip_path = cache / check_bundle.PMTILES_ZIP
    if not zip_path.is_file() or check_bundle.sha256_of(zip_path) != pin_["zip_sha256"]:
        part = zip_path.with_name(zip_path.name + ".part")
        fetch_url(pin_["url"], part)
        if check_bundle.sha256_of(part) != pin_["zip_sha256"]:
            part.unlink(missing_ok=True)
            raise Refused("the go-pmtiles zip that arrived is not the pinned one; nothing was made")
        os.replace(part, zip_path)
    program = pmtiles_program(zip_path)
    if hashlib.sha256(program).hexdigest() != pin_["binary_sha256"]:
        raise Refused("the pmtiles program in the zip is not the pinned one; nothing was made")
    return program


def _add(out: tarfile.TarFile, name: str, data: bytes, executable: bool = False) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = 0o755 if executable else 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    info.mtime = 0
    out.addfile(info, io.BytesIO(data))


def build(commit: str, out_path: Path, repo: Path = REPO, cache: Path | None = None) -> list[str]:
    cache = cache or cache_folder()
    full = git("rev-parse", "--verify", f"{commit}^{{commit}}", repo=repo).decode().strip()
    lock = from_commit(full, check_bundle.LOCK, repo)
    wanted = check_bundle.requirements(from_commit(full, check_bundle.REQUIREMENTS, repo))
    problems = check_bundle.lock_problems(lock, wanted)
    if problems:
        raise Refused("the commit's requirements.lock cannot be used: " + "; ".join(problems))
    pin_ = check_bundle.pmtiles_pin(from_commit(full, check_bundle.PMTILES_LOCK, repo))
    wheels = cached_wheels(lock, cache)
    program = cached_pmtiles(pin_, cache)
    code = git("archive", "--format=tar", full, "--", *CODE, repo=repo)
    part = out_path.with_name(out_path.name + ".part")
    note = {"commit": full, "made": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "wheels": {path.name: digest for digest, path in sorted(wheels.items(), key=lambda i: i[1].name)},
            "pmtiles": pin_["binary_sha256"]}
    with tarfile.open(fileobj=io.BytesIO(code)) as source, tarfile.open(part, "w", format=tarfile.PAX_FORMAT) as out:
        for member in source.getmembers():
            if member.isdir():
                continue
            if not member.isfile():
                raise Refused(f"the commit holds a link or special file in the bundle's code: {member.name}")
            data = source.extractfile(member).read()
            if member.name.endswith(LF_ONLY) and b"\r" in data:
                raise Refused(f"{member.name} has CRLF line ends in the bundle; the server's shell needs LF")
            _add(out, member.name, data, executable=bool(member.mode & 0o111))
        for digest, path in sorted(wheels.items(), key=lambda item: item[1].name):
            _add(out, f"wheels/{path.name}", path.read_bytes())
        _add(out, "bin/pmtiles", program, executable=True)
        _add(out, "BUNDLE.json", (json.dumps(note, indent=1) + "\n").encode("utf-8"))
    with tempfile.TemporaryDirectory() as folder:
        with tarfile.open(part) as made:
            made.extractall(folder, filter="data")
        said = check_bundle.check(Path(folder))
    os.replace(part, out_path)
    digest = check_bundle.sha256_of(out_path)
    # Beside the bundle, in sha256sum's form: deploy.ps1 has the server check it got exactly this file.
    out_path.with_name(out_path.name + ".sha256").write_bytes(f"{digest}  {out_path.name}\n".encode("ascii"))
    return [*said, f"bundle {out_path.name}: {out_path.stat().st_size:,} bytes, SHA-256 {digest}"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="The maps server's bundle, made on the PC.")
    commands = parser.add_subparsers(dest="command", required=True)
    pinning = commands.add_parser("pin", help="make the two pin files (needs the internet)")
    pinning.add_argument("--again", action="store_true", help="make them afresh")
    building = commands.add_parser("build", help="make the bundle of one commit")
    building.add_argument("--commit", required=True)
    building.add_argument("--out", required=True, type=Path)
    arguments = parser.parse_args(argv)
    try:
        lines = pin(again=arguments.again) if arguments.command == "pin" else build(arguments.commit, arguments.out)
    except (Refused, check_bundle.Problem) as problem:
        say(f"FAILED: {problem}")
        return 1
    for line in lines:
        say(line)
    say("SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
