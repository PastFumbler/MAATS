"""server/ never goes into the app's release zip (docs/SERVER.md, "In short"): the
release tool's own file choice is run, on this repository and on a stand-in one."""

from __future__ import annotations

import shutil
import subprocess
import sys

import pytest

from serverkit import REPO

sys.path.insert(0, str(REPO / "tools"))
import make_release  # noqa: E402

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not installed")


def _server_files() -> list[str]:
    return sorted(path.relative_to(REPO).as_posix() for path in (REPO / "server").rglob("*") if path.is_file())


def test_no_server_file_is_an_app_file():
    files = _server_files()
    assert "server/app.py" in files and "server/requirements.txt" in files
    assert not [path for path in files if make_release.is_app_file(path)]
    assert not [path for path in make_release.APP_TOOLS if path.startswith("server/")]


@needs_git
def test_the_release_tools_choice_on_this_repository_has_no_server_file():
    files, _commit = make_release.app_files(REPO, allow_dirty=True)
    assert files                                                   # it did choose the app's files
    assert "engine/__init__.py" in files and "run.py" in files
    assert not [path for path in files if path.startswith("server/") or path.startswith("tests/")]


@needs_git
def test_the_release_tools_choice_on_a_stand_in_repository(tmp_path):
    repo = tmp_path / "repo"
    for path in ("run.py", "LICENSE", "engine/__init__.py", "server/app.py", "server/maps.py",
                 "server/requirements.txt", "tests/server/test_x.py", "docs/SERVER.md"):
        (repo / path).parent.mkdir(parents=True, exist_ok=True)
        (repo / path).write_text("# made up\n", encoding="utf-8")

    def git(*arguments: str) -> None:
        subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "-c", "commit.gpgsign=false", *arguments], check=True, capture_output=True)
    git("init", "-q")
    git("add", "-A")
    git("commit", "-q", "-m", "made up")
    files, _commit = make_release.app_files(repo, allow_dirty=False)
    assert files == ["LICENSE", "engine/__init__.py", "run.py"]
