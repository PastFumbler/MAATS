"""The bundle and its pins (server/deploy/bundle.py and check_bundle.py; docs/SERVER.md, "Shipping a new
version"): every requirement line must carry a SHA-256, every wheel and the map tool must match their pins, and a
bundle holds plain files only. Made-up wheels, a made-up map tool zip and a stand-in git repository: nothing is
fetched (the fetch functions are replaced by ones that fail the test if called).
"""

from __future__ import annotations

import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

from serverkit import REPO

sys.path.insert(0, str(REPO / "server" / "deploy"))
import bundle  # noqa: E402
import check_bundle  # noqa: E402

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not installed")
H1, H2 = "a" * 64, "b" * 64


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# --- the lock ----------------------------------------------------------------------------------------------------

def test_a_line_without_a_hash_is_refused():
    lock = f"aiohttp==3.14.5 --hash=sha256:{H1}\nyarl==1.25.1\n"
    assert check_bundle.lock_problems(lock) == ['yarl: not pinned with a SHA-256 ("name==version --hash=sha256:...")']


@pytest.mark.parametrize("line", ["yarl>=1.25.1 --hash=sha256:" + H1, "yarl==1.25.1 --hash=md5:" + "a" * 32,
                                  "yarl==1.25.1 --hash=sha256:" + "A" * 64, "yarl==1.25.1 --hash=sha256:abc",
                                  "yarl", "-e git+https://example.org/x", "yarl==1.25.1 ; python_version>'3'"])
def test_every_kind_of_unpinned_line_is_refused(line):
    assert check_bundle.lock_problems(line + "\n")


def test_a_good_lock_with_comments_and_continuations():
    lock = (f"# made up\naiohttp==3.14.5 \\\n    --hash=sha256:{H1}\n\n"
            f"typing_extensions==4.16.0 --hash=sha256:{H2} --hash=sha256:{'c' * 64}  # two wheels\n")
    wanted = {"aiohttp": "3.14.5", "typing-extensions": "4.16.0"}
    assert check_bundle.lock_problems(lock, wanted) == []
    assert check_bundle.lock_hashes(lock) == {H1: "aiohttp", H2: "typing-extensions", "c" * 64: "typing-extensions"}


def test_the_lock_must_name_exactly_the_requirements():
    lock = f"aiohttp==3.14.4 --hash=sha256:{H1}\nextra==1.0 --hash=sha256:{H2}\nextra==1.0 --hash=sha256:{H2}\n"
    problems = check_bundle.lock_problems(lock, {"aiohttp": "3.14.5", "yarl": "1.25.1"})
    assert problems == ["extra: named twice", "aiohttp: 3.14.4 in the lock, 3.14.5 in the requirements",
                        "yarl: in the requirements but not in the lock", "extra: in the lock but not in the requirements"]
    assert check_bundle.lock_problems("# nothing\n") == ["the lock names no package"]


def test_the_servers_requirements_are_pinned_and_match_the_apps():
    server = check_bundle.requirements((REPO / "server" / "requirements.txt").read_text(encoding="utf-8"))
    assert {"aiohttp", "pmtiles", "brotli"} <= set(server)
    app = {}
    for line in (REPO / "requirements.txt").read_text(encoding="utf-8").splitlines():
        if "==" in line and not line.startswith("#"):
            name, version = line.split("==", 1)
            app[check_bundle.name_of(name.strip())] = version.split()[0].strip()
    for name, version in server.items():
        if name in app:
            assert app[name] == version, name


def test_the_committed_lock_when_there_is_one_pins_every_line():
    """The lock is made once with the internet (bundle.py pin) and committed; until then shipping refuses."""
    lock = REPO / check_bundle.LOCK
    if not lock.exists():
        pytest.skip("the pins are not made yet: bundle.py pin, before the first shipping")
    wanted = check_bundle.requirements((REPO / check_bundle.REQUIREMENTS).read_text(encoding="utf-8"))
    assert check_bundle.lock_problems(lock.read_text(encoding="utf-8"), wanted) == []
    check_bundle.pmtiles_pin((REPO / check_bundle.PMTILES_LOCK).read_text(encoding="utf-8"))


def test_the_map_tool_pin():
    good = {"version": "1.31.2", "zip": check_bundle.PMTILES_ZIP, "url": check_bundle.PMTILES_URL,
            "zip_sha256": H1, "binary_sha256": H2}
    assert check_bundle.pmtiles_pin(json.dumps(good)) == good
    assert check_bundle.PMTILES_URL.startswith("https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/")
    for bad in ({**good, "version": "1.30.0"}, {**good, "zip_sha256": ""}, {**good, "binary_sha256": "x" * 64},
                {**good, "url": "https://example.org/x.zip"}):
        with pytest.raises(check_bundle.Problem):
            check_bundle.pmtiles_pin(json.dumps(bad))
    with pytest.raises(check_bundle.Problem):
        check_bundle.pmtiles_pin("not json")


# --- the bundle -----------------------------------------------------------------------------------------------------

WHEELS = {name: f"made-up wheel of {name}".encode() for name in ("aiohttp", "pmtiles", "brotli")}
PROGRAM = b"\x7fELF made-up pmtiles program"


def tool_zip() -> bytes:
    held = io.BytesIO()
    # A fixed date: writestr with a bare name stamps the clock, so two calls a second apart would differ.
    with zipfile.ZipFile(held, "w") as made:
        made.writestr(zipfile.ZipInfo("LICENSE", date_time=(2026, 1, 1, 0, 0, 0)), "made up")
        made.writestr(zipfile.ZipInfo("pmtiles", date_time=(2026, 1, 1, 0, 0, 0)), PROGRAM)
    return held.getvalue()


def no_fetching(*_args, **_kwargs):
    pytest.fail("the bundle tried to fetch something, though the cache holds every pinned file")


@pytest.fixture
def stand_in(tmp_path, monkeypatch):
    """A stand-in repository with made-up pins of made-up wheels, and a cache holding them."""
    repo = tmp_path / "repo"
    files = {
        "server/__init__.py": "", "server/app.py": "# made up\n", "server/fetch_maps.py": "# made up\n",
        "server/requirements.txt": "aiohttp==3.14.5\npmtiles==3.8.1\nbrotli==1.2.1\n",
        "server/deploy/check_bundle.py": (REPO / "server" / "deploy" / "check_bundle.py").read_text(encoding="utf-8"),
        "server/deploy/requirements.lock": "".join(
            f"{name}=={version} --hash=sha256:{sha(WHEELS[name])}\n"
            for name, version in (("aiohttp", "3.14.5"), ("pmtiles", "3.8.1"), ("brotli", "1.2.1"))),
        "server/deploy/pmtiles.lock": json.dumps({
            "version": "1.31.2", "zip": check_bundle.PMTILES_ZIP, "url": check_bundle.PMTILES_URL,
            "zip_sha256": sha(tool_zip()), "binary_sha256": sha(PROGRAM)}),
        **{name: "# made up\n" for name in check_bundle.APP_TOOLS},
        "engine/app.py": "# the engine: never in the bundle\n", "README.md": "made up\n",
    }
    for name, content in files.items():
        (repo / name).parent.mkdir(parents=True, exist_ok=True)
        (repo / name).write_text(content, encoding="utf-8", newline="\n")

    def git(*arguments: str) -> None:
        subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", *arguments], check=True,
                       capture_output=True)
    git("init", "-q")
    git("add", "-A")
    git("commit", "-q", "-m", "made up")
    cache = tmp_path / "cache"
    (cache / "wheels").mkdir(parents=True)
    for name, data in WHEELS.items():
        (cache / "wheels" / f"{name}-1.0-py3-none-any.whl").write_bytes(data)
    (cache / "wheels" / "stray-1.0-py3-none-any.whl").write_bytes(b"a wheel no pin names")
    (cache / check_bundle.PMTILES_ZIP).write_bytes(tool_zip())
    monkeypatch.setattr(bundle, "fetch_wheels", no_fetching)
    monkeypatch.setattr(bundle, "fetch_url", no_fetching)
    return repo, cache, git


@needs_git
def test_a_bundle_of_plain_files_checked_against_every_pin(tmp_path, stand_in):
    repo, cache, _git = stand_in
    out = tmp_path / "maats-bundle.tar"
    said = bundle.build("HEAD", out, repo=repo, cache=cache)
    assert said[0].startswith("bundle of commit ") and "3 pinned wheels" in said[0]
    with tarfile.open(out) as made:
        members = made.getmembers()
        names = sorted(one.name for one in members)
        assert all(one.isfile() and one.uid == 0 and one.mode in (0o644, 0o755) for one in members)
        note = json.loads(made.extractfile("BUNDLE.json").read())
        assert made.extractfile("bin/pmtiles").read() == PROGRAM
        assert made.getmember("bin/pmtiles").mode == 0o755
    assert "engine/app.py" not in names and "README.md" not in names                 # the commit's code: only these
    assert {"server/app.py", "server/deploy/requirements.lock", "engine/mapcatalog.py", "tools/get_pack.py"} <= set(names)
    assert sorted(name for name in names if name.startswith("wheels/")) == [
        "wheels/aiohttp-1.0-py3-none-any.whl", "wheels/brotli-1.0-py3-none-any.whl", "wheels/pmtiles-1.0-py3-none-any.whl"]
    full = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    assert note["commit"] == full and note["pmtiles"] == sha(PROGRAM)
    assert not out.with_name(out.name + ".part").exists()
    # Beside it, its SHA-256 in sha256sum's form: the server checks it got exactly this file.
    assert out.with_name(out.name + ".sha256").read_bytes() == f"{sha(out.read_bytes())}  {out.name}\n".encode()
    # The server runs the same check on what it unpacked (as the user maats).
    folder = tmp_path / "unpacked"
    with tarfile.open(out) as made:
        made.extractall(folder, filter="data")
    assert check_bundle.main([str(folder)]) == 0


@needs_git
def test_a_commit_without_pins_is_refused_in_plain_words(tmp_path, stand_in):
    repo, cache, git = stand_in
    git("rm", "-q", "server/deploy/requirements.lock")
    git("commit", "-q", "-m", "no pins")
    with pytest.raises(bundle.Refused, match="make the pins first"):
        bundle.build("HEAD", tmp_path / "x.tar", repo=repo, cache=cache)
    assert not (tmp_path / "x.tar").exists()


@needs_git
def test_a_commit_with_an_unpinned_line_is_refused(tmp_path, stand_in):
    repo, cache, git = stand_in
    lock = repo / "server/deploy/requirements.lock"
    lock.write_text(lock.read_text().replace(f" --hash=sha256:{sha(WHEELS['brotli'])}", ""), encoding="utf-8")
    git("commit", "-q", "-am", "an unpinned line")
    with pytest.raises(bundle.Refused, match="brotli: not pinned with a SHA-256"):
        bundle.build("HEAD", tmp_path / "x.tar", repo=repo, cache=cache)


@needs_git
def test_a_wheel_or_tool_that_is_not_the_pinned_one_is_refused(tmp_path, stand_in, monkeypatch):
    repo, cache, _git = stand_in
    (cache / "wheels" / "brotli-1.0-py3-none-any.whl").write_bytes(b"changed")
    fetched = []

    def fetch_wheels(lines, target, hashed):
        fetched.append(hashed)                         # pip with --require-hashes would refuse it as well
    monkeypatch.setattr(bundle, "fetch_wheels", fetch_wheels)
    with pytest.raises(bundle.Refused, match="brotli"):
        bundle.build("HEAD", tmp_path / "x.tar", repo=repo, cache=cache)
    assert fetched == [True]
    (cache / "wheels" / "brotli-1.0-py3-none-any.whl").write_bytes(WHEELS["brotli"])
    (cache / check_bundle.PMTILES_ZIP).write_bytes(b"a changed zip")

    def fetch_url(url, target):
        assert url == check_bundle.PMTILES_URL
        Path(target).write_bytes(b"still not the pinned zip")
    monkeypatch.setattr(bundle, "fetch_url", fetch_url)
    with pytest.raises(bundle.Refused, match="not the pinned one"):
        bundle.build("HEAD", tmp_path / "x.tar", repo=repo, cache=cache)
    assert not (tmp_path / "x.tar").exists()


def unpacked(tmp_path) -> Path:
    folder = tmp_path / "bundle"
    for name in ("server/app.py", "server/fetch_maps.py", *check_bundle.APP_TOOLS):
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text("# made up\n", encoding="utf-8")
    (folder / "server/requirements.txt").write_text("aiohttp==3.14.5\n", encoding="utf-8")
    (folder / "server/deploy").mkdir(parents=True)
    (folder / "server/deploy/requirements.lock").write_text(
        f"aiohttp==3.14.5 --hash=sha256:{sha(WHEELS['aiohttp'])}\n", encoding="utf-8")
    (folder / "server/deploy/pmtiles.lock").write_text(json.dumps({
        "version": "1.31.2", "zip": check_bundle.PMTILES_ZIP, "url": check_bundle.PMTILES_URL,
        "zip_sha256": H1, "binary_sha256": sha(PROGRAM)}), encoding="utf-8")
    (folder / "wheels").mkdir()
    (folder / "wheels/aiohttp-1.0-py3-none-any.whl").write_bytes(WHEELS["aiohttp"])
    (folder / "bin").mkdir()
    (folder / "bin/pmtiles").write_bytes(PROGRAM)
    (folder / "BUNDLE.json").write_text(json.dumps({"commit": "c" * 40}), encoding="utf-8")
    return folder


def test_the_servers_check_of_an_unpacked_bundle(tmp_path):
    folder = unpacked(tmp_path)
    assert check_bundle.check(folder)
    cases = [
        (lambda f: (f / "extra.sh").write_text("made up"), "unexpected things: extra.sh"),
        (lambda f: (f / "bin/pmtiles").write_bytes(b"another program"), "not the pinned map tool"),
        (lambda f: (f / "wheels/evil-1.0-py3-none-any.whl").write_bytes(b"x"), "not one of the pinned wheels"),
        (lambda f: (f / "wheels/aiohttp-1.0-py3-none-any.whl").unlink(), "lacks the wheels of: aiohttp"),
        (lambda f: (f / "server/deploy/requirements.lock").write_text("aiohttp==3.14.5\n"), "not pinned"),
        (lambda f: (f / "BUNDLE.json").write_text("{}"), "names no commit"),
        (lambda f: (f / "server/fetch_maps.py").unlink(), "has no server/fetch_maps.py"),
    ]
    for at, (spoil, why) in enumerate(cases):
        folder = unpacked(tmp_path / str(at))
        spoil(folder)
        with pytest.raises(check_bundle.Problem, match=why):
            check_bundle.check(folder)


def test_a_link_in_a_bundle_is_refused(tmp_path):
    folder = unpacked(tmp_path)
    try:
        (folder / "server" / "link.py").symlink_to(folder / "server" / "app.py")
    except OSError:
        pytest.skip("this PC may not make links")
    with pytest.raises(check_bundle.Problem, match="not a plain file or folder"):
        check_bundle.check(folder)


@needs_git
def test_shipping_this_repository_before_the_pins_are_made_says_so(tmp_path, monkeypatch):
    if (REPO / check_bundle.LOCK).exists():
        pytest.skip("the pins are made")
    monkeypatch.setattr(bundle, "fetch_wheels", no_fetching)
    monkeypatch.setattr(bundle, "fetch_url", no_fetching)
    assert bundle.main(["build", "--commit", "HEAD", "--out", str(tmp_path / "x.tar")]) == 1


@needs_git
def test_the_bundle_keeps_lf_line_ends_whatever_the_pcs_git_does(tmp_path, stand_in, monkeypatch):
    repo, cache, git = stand_in
    script = repo / "server" / "deploy" / "install.sh"
    script.write_bytes(b"#!/bin/bash\nset -euo pipefail\necho made up\n")
    git("add", "-A")
    git("commit", "-q", "-m", "a shell script")
    # git for Windows' own default, as if set for the whole PC: line ends turned to CRLF on the way out.
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.autocrlf")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "true")
    plain = subprocess.run(["git", "-C", str(repo), "archive", "--format=tar", "HEAD", "--", "server/deploy/install.sh"],
                           capture_output=True, check=True).stdout
    with tarfile.open(fileobj=io.BytesIO(plain)) as made:
        assert b"\r\n" in made.extractfile("server/deploy/install.sh").read()      # what a plain archive does
    out = tmp_path / "maats-bundle.tar"
    bundle.build("HEAD", out, repo=repo, cache=cache)
    with tarfile.open(out) as made:
        for member in made.getmembers():
            if member.name.startswith("server/"):
                assert b"\r" not in made.extractfile(member).read(), member.name


@needs_git
def test_a_shell_script_committed_with_crlf_is_refused(tmp_path, stand_in):
    repo, cache, git = stand_in
    (repo / "server" / "deploy" / "maats-release").write_bytes(b"#!/bin/bash\r\necho made up\r\n")
    git("add", "-A")
    git("commit", "-q", "-m", "a script with CRLF")
    with pytest.raises(bundle.Refused, match="CRLF line ends"):
        bundle.build("HEAD", tmp_path / "x.tar", repo=repo, cache=cache)
    assert not (tmp_path / "x.tar").exists()
