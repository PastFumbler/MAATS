"""tools/make_release.py: what goes into the release zip, and what never does.

Offline: a tiny stand-in repository, Python and package set stand in for the
real ones (the real build, with its downloads, is run by hand and on GitHub)."""

import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath

import pytest

import engine

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import make_release  # noqa: E402
from make_release import BuildError, Pin  # noqa: E402

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not installed")


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                    "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)


# The stand-in's notes ("What's new"): its one version's entry.
STAND_IN_NOTES = json.dumps({"notes": [
    {"version": "1.2.3", "date": "2026-12-10", "lines": ["A stand-in version, for the tests."]},
    {"version": "1.2.2", "date": "2026-12-09", "lines": ["The version before it."]}]})


@pytest.fixture
def stand_in_repo(tmp_path):
    """A tiny repository shaped like the real one, with private files beside it."""
    repo = tmp_path / "repo"
    files = {
        "run.py": "print('run')\n",
        "LICENSE": "MIT licence of the app\n",
        "README.md": "# readme\n",
        ".gitignore": "keys.json\nsettings.json\nNOTES.md\ndocs/private/\n*.pmtiles\n",
        "engine/__init__.py": '__version__ = "1.2.3"\n',
        "engine/a.py": "A = 1\n",
        "engine/data/places.json": "{}\n",
        "engine/data/whats-new.json": STAND_IN_NOTES,
        "tools/get_pack.py": "# get_pack\n",
        "tools/get_places.py": "# get_places\n",
        "tools/cogtiff.py": "# cogtiff\n",
        "tools/make_seabed.py": "# make_seabed\n",
        "tools/make_plates.py": "# make_plates\n",
        "tools/make_release.py": "# the build itself stays out\n",
        "tools/licences/tiny.txt": "Tiny licence text, from its project\n",
        "server/admin.py": "# the maps server program: never in the app's zip\n",
        "tests/engine/test_a.py": "def test(): pass\n",
        "docs/ARCHITECTURE.md": "# docs\n",
        "window/src/main.ts": "export {};\n",
    }
    for name, text in files.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    for name in make_release.INSTALLER_FILES:
        (repo / "installer").mkdir(exist_ok=True)
        shutil.copyfile(REPO / "installer" / name, repo / "installer" / name)
    _git(repo, "init", "-q")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "stand-in")
    # Private files, ignored by git: never in the zip.
    (repo / "keys.json").write_text('{"windy_webcams": "FAKE"}', encoding="utf-8")
    (repo / "NOTES.md").write_text("private", encoding="utf-8")
    (repo / "docs" / "private").mkdir()
    (repo / "docs" / "private" / "notes.md").write_text("private", encoding="utf-8")
    (repo / "world.pmtiles").write_bytes(b"map")
    return repo


def _zip(path: Path, members: dict) -> Path:
    with zipfile.ZipFile(path, "w") as out:
        for name, data in members.items():
            out.writestr(name, data)
    return path


@pytest.fixture
def parts(tmp_path):
    """A stand-in embeddable Python, one wheel, one source-only package, a page."""
    folder = tmp_path / "parts"
    folder.mkdir()
    python = _zip(folder / "python-embed.zip", {
        "python.exe": b"console python", "pythonw.exe": b"windowless python", "python314.dll": b"dll",
        "python314.zip": b"stdlib", "python314._pth": "python314.zip\n.\n", "LICENSE.txt": "PSF licence text",
    })
    wheel = _zip(folder / "demo-1.0-py3-none-any.whl", {
        "demo/__init__.py": "DEMO = 1\n",
        "demo-1.0.dist-info/METADATA": "Name: demo\n",
        "demo-1.0.dist-info/licenses/LICENSE": "Demo licence text\n",
        "demo-1.0.dist-info/licenses/NOTICE": "Demo notice text\n",
        "demo-1.0.data/scripts/demo-tool.exe": b"a console script",
        "demo/tests/test_demo.py": "def test_demo(): pass\n",   # a package's own tests (numpy has some)
    })
    sdist = folder / "tiny-0.1.0.tar.gz"
    with tarfile.open(sdist, "w:gz") as out:
        for name, data in {"tiny-0.1.0/PKG-INFO": b"Name: tiny\nLicense: MIT\n",
                           "tiny-0.1.0/setup.py": b"setup()\n",
                           "tiny-0.1.0/tiny/__init__.py": b"TINY = 1\n"}.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            out.addfile(info, io.BytesIO(data))
    page = folder / "page"
    page.mkdir()
    (page / "index.html").write_text("<title>Planeteer - MAATS</title>", encoding="utf-8")
    (page / "app.js").write_text("app", encoding="utf-8")
    (page / "THIRD-PARTY-LICENSES.txt").write_text("maplibre-gl 6.20.0 (BSD-3-Clause)", encoding="utf-8")
    packages = [(Pin("demo", "https://files.pythonhosted.org/x/demo-1.0-py3-none-any.whl", "0" * 64), wheel),
                (Pin("tiny", "https://files.pythonhosted.org/x/tiny-0.1.0.tar.gz", "0" * 64), sdist)]
    return python, packages, page


# ---------------------------------------------------------------- versions and tags

def test_the_version_is_read_from_the_engine_without_importing_it():
    assert make_release.read_version(REPO) == engine.__version__


def test_a_release_tag_must_name_this_very_version():
    assert make_release.tag_problem("v1.2.3", "1.2.3") is None
    for tag in ("v1.2.4", "1.2.3", "v1.2", "v1.2.3-beta", "latest", ""):
        assert make_release.tag_problem(tag, "1.2.3")


@needs_git
def test_check_tag_answers_without_building(stand_in_repo, tmp_path, capsys):
    assert make_release.main(["--check-tag", "v1.2.3", "--repo", str(stand_in_repo)]) == 0
    assert make_release.main(["--check-tag", "v1.2.4", "--repo", str(stand_in_repo)]) == 1
    # A build for another tag stops before anything is fetched or written.
    out = tmp_path / "out"
    assert make_release.main(["--tag", "v9.9.9", "--repo", str(stand_in_repo), "--out", str(out)]) == 1
    assert "does not match" in capsys.readouterr().err and not out.exists()


@needs_git
def test_a_version_without_its_notes_is_neither_checked_nor_built(stand_in_repo, tmp_path, capsys):
    """Every release carries its own entry in engine/data/whats-new.json ("What's new")."""
    notes = stand_in_repo / "engine" / "data" / "whats-new.json"
    for broken, said in ((json.dumps({"notes": json.loads(STAND_IN_NOTES)["notes"][1:]}),
                          "there is no entry for 1.2.3 at the top"),
                         ("not json", "could not be read as JSON"),
                         ("[" * 100_000, "could not be read as JSON"),       # nested too deep for Python
                         (json.dumps({"notes": [{"version": "1.2.3", "date": "2026-12-10", "lines": ["<b>bold</b>."]}]}),
                          "a line holds one of"),
                         (None, "has no entry for 1.2.3: the file is missing")):
        if broken is None:
            notes.unlink()
        else:
            notes.write_text(broken, encoding="utf-8")
        assert make_release.main(["--check-tag", "v1.2.3", "--repo", str(stand_in_repo)]) == 1
        assert said in capsys.readouterr().out
        out = tmp_path / "out"
        assert make_release.main(["--tag", "v1.2.3", "--repo", str(stand_in_repo), "--out", str(out)]) == 1
        assert said in capsys.readouterr().err and not out.exists()
        assert make_release.main(["--release-notes", "v1.2.3", "--repo", str(stand_in_repo), "--out", str(out)]) == 1
        assert said in capsys.readouterr().err and not out.exists()


@needs_git
def test_the_notes_are_judged_by_the_rules_of_the_copy_being_built(stand_in_repo, capsys):
    rules = stand_in_repo / "engine" / "whatsnew.py"
    rules.write_text((REPO / "engine" / "whatsnew.py").read_text(encoding="utf-8")
                     + "\n\ndef notes_problems(raw, version=None):\n    return ['judged by its own rules']\n",
                     encoding="utf-8")
    assert make_release.main(["--check-tag", "v1.2.3", "--repo", str(stand_in_repo)]) == 1
    assert "judged by its own rules" in capsys.readouterr().out
    rules.unlink()      # none of its own: this tool's copy judges them
    assert make_release.main(["--check-tag", "v1.2.3", "--repo", str(stand_in_repo)]) == 0


@needs_git
def test_the_release_text_is_the_versions_notes_between_the_markers_the_app_reads(stand_in_repo, tmp_path):
    from engine.whatsnew import notes_from_release
    out = tmp_path / "out"
    assert make_release.main(["--release-notes", "v1.2.4", "--repo", str(stand_in_repo), "--out", str(out)]) == 1
    assert make_release.main(["--release-notes", "v1.2.3", "--repo", str(stand_in_repo), "--out", str(out)]) == 0
    written = (out / "release-notes.md").read_bytes()
    assert b"\r" not in written
    text = written.decode("utf-8")
    assert text.startswith("<!-- maats-notes 1.2.3 -->\nWhat's new in 1.2.3:\n\n- A stand-in version, for the tests.\n"
                           "<!-- /maats-notes -->\n")
    assert "download MAATS-windows-x64.zip below" in text and "The version before it" not in text
    # What the app reads back from GitHub's copy of it: the same lines, as plain text.
    assert notes_from_release(text, "1.2.3") == ["A stand-in version, for the tests."]
    assert notes_from_release(text.replace("\n", "\r\n"), "1.2.3") == ["A stand-in version, for the tests."]


def test_the_release_workflow_writes_the_release_text_from_the_notes():
    """GitHub's generated notes never; the text made from engine/data/whats-new.json, and still only the two files."""
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "--generate-notes" not in workflow
    assert 'python tools/make_release.py --release-notes "$env:TAG"' in workflow
    assert workflow.index("--release-notes") < workflow.index("gh release create")
    create = workflow[workflow.index("gh release create"):workflow.index("gh release edit")]
    assert "--notes-file dist-release/release-notes.md" in create
    assert [part for part in create.split() if part.startswith("dist-release/") and part != "dist-release/release-notes.md"] == [
        "dist-release/MAATS-windows-x64.zip", "dist-release/SHA256SUMS.txt"]
    assert 'python tools/make_release.py --check-tag "$env:TAG"' in workflow


def test_the_real_notes_pass_the_check_the_release_makes():
    assert make_release.notes_problem(REPO, engine.__version__) is None


# ---------------------------------------------------------------- the app's files

@needs_git
def test_only_the_apps_files_known_to_git_go_in(stand_in_repo):
    files, commit = make_release.app_files(stand_in_repo, allow_dirty=False)
    assert files == ["LICENSE", "engine/__init__.py", "engine/a.py", "engine/data/places.json",
                     "engine/data/whats-new.json", "run.py",
                     "tools/cogtiff.py", "tools/get_pack.py", "tools/get_places.py", "tools/make_plates.py",
                     "tools/make_seabed.py"]
    assert len(commit) == 40
    # A new file not yet committed makes the tree "dirty": refused, unless a trial.
    (stand_in_repo / "engine" / "new.py").write_text("NEW = 1\n", encoding="utf-8")
    with pytest.raises(BuildError, match="uncommitted"):
        make_release.app_files(stand_in_repo, allow_dirty=False)
    files, commit = make_release.app_files(stand_in_repo, allow_dirty=True)
    assert "engine/new.py" in files and commit.endswith("-dirty")
    assert not any(name in "".join(files) for name in ("keys.json", "NOTES.md", "private", "pmtiles", "tests",
                                                       "server/"))


# ---------------------------------------------------------------- the whole folder and the zip

@needs_git
def test_the_program_folder_is_put_together_and_zipped(stand_in_repo, parts, tmp_path):
    python, packages, page = parts
    files, commit = make_release.app_files(stand_in_repo, allow_dirty=False)
    top = tmp_path / "build" / make_release.TOP
    make_release.assemble(top, repo=stand_in_repo, files=files, commit=commit, version="1.2.3",
                          python_zip=python, packages=packages, page_dir=page, icon=b"icon bytes")
    assert make_release.deny_problems(top) == []

    runtime, app = top / "runtime", top / "app"
    assert (runtime / "Planeteer-MAATS.exe").read_bytes() == b"windowless python"     # the signed program, renamed
    # The names from before the rename, for 0.2.x (its update checks) and its shortcuts: the same bytes.
    assert (runtime / "Planitir-MAATS.exe").read_bytes() == b"windowless python"
    assert (runtime / "python314._pth").read_bytes() == b"python314.zip\r\n.\r\nLib\\site-packages\r\n..\\app\r\nimport site\r\n"
    site = runtime / "Lib" / "site-packages"
    assert (site / "demo" / "__init__.py").is_file() and (site / "tiny" / "__init__.py").is_file()
    assert not list(site.glob("*.data")) and not (site / "setup.py").exists()
    assert not (site / "demo" / "tests").exists()
    assert (app / "run.py").is_file() and (app / "engine" / "data" / "places.json").is_file()
    assert (app / "window" / "dist" / "index.html").is_file() and (app / "planeteer.ico").read_bytes() == b"icon bytes"
    assert (app / "planitir.ico").read_bytes() == b"icon bytes"
    assert not (app / "tests").exists() and not (app / "README.md").exists() and not (app / "window" / "src").exists()
    for name in make_release.INSTALLER_FILES + ("LICENSE",):
        assert (top / name).is_file()
    assert json.loads((top / "release.json").read_text(encoding="utf-8")) == {
        "version": "1.2.3", "commit": commit, "python": make_release.PYTHON_VERSION}
    notices = (top / "THIRD-PARTY-NOTICES.txt").read_text(encoding="utf-8")
    for expected in ("PSF licence text", "Demo licence text", "Demo notice text", "Tiny licence text, from its project",
                     "maplibre-gl 6.20.0", "WebView2"):
        assert expected in notices
    assert "carries no licence" not in notices
    assert not (app / "tools" / "licences").exists()                 # used by the build, not shipped

    archive = tmp_path / "out" / make_release.ZIP_NAME
    make_release.zip_folder(top, archive, (2026, 12, 4, 12, 0, 0))
    line = make_release.write_sums(archive)
    assert line == f"{hashlib.sha256(archive.read_bytes()).hexdigest()}  MAATS-windows-x64.zip\n"
    assert (archive.parent / "SHA256SUMS.txt").read_text(encoding="ascii") == line
    with zipfile.ZipFile(archive) as opened:
        names = opened.namelist()
        # The top folder keeps its name from before the rename: 0.2.x checks for it before it updates.
        assert make_release.TOP == "Planitir-MAATS"
        assert all(name.startswith("Planitir-MAATS/") for name in names)
        assert "Planitir-MAATS/Install.cmd" in names and "Planitir-MAATS/app/run.py" in names
        assert {"Planitir-MAATS/runtime/Planeteer-MAATS.exe", "Planitir-MAATS/runtime/Planitir-MAATS.exe",
                "Planitir-MAATS/app/planeteer.ico", "Planitir-MAATS/app/planitir.ico"} <= set(names)
        assert json.loads(opened.read("Planitir-MAATS/release.json"))["version"] == "1.2.3"
    # The same folder gives the same zip, byte for byte.
    again = tmp_path / "again" / make_release.ZIP_NAME
    make_release.zip_folder(top, again, (2026, 12, 4, 12, 0, 0))
    assert again.read_bytes() == archive.read_bytes()
    with zipfile.ZipFile(archive) as opened:
        assert {(info.create_system, info.date_time) for info in opened.infolist()} == {(0, (2026, 12, 4, 12, 0, 0))}
    with pytest.raises(BuildError, match="exists"):
        make_release.assemble(top, repo=stand_in_repo, files=files, commit=commit, version="1.2.3",
                              python_zip=python, packages=packages, page_dir=page, icon=b"")


@needs_git
def test_a_package_without_any_licence_text_stops_the_build(stand_in_repo, parts, tmp_path):
    python, packages, page = parts
    (stand_in_repo / "tools" / "licences" / "tiny.txt").unlink()
    files, commit = make_release.app_files(stand_in_repo, allow_dirty=True)
    with pytest.raises(BuildError, match=r"tiny-0\.1\.0\.tar\.gz carries no licence text"):
        make_release.assemble(tmp_path / "build" / make_release.TOP, repo=stand_in_repo, files=files, commit=commit,
                              version="1.2.3", python_zip=python, packages=packages, page_dir=page, icon=b"")


def test_the_licence_texts_kept_for_packages_without_their_own_are_whole():
    proxy = (REPO / "tools" / "licences" / "proxy_tools.txt").read_text(encoding="utf-8")
    assert "Copyright (c) 2014 Jonathan Tushman" in proxy and "Redistribution and use" in proxy
    page = REPO / "window" / "licences"
    for name, holder in (("loaders.gl.txt", "Copyright (c) vis.gl contributors"),
                         ("math.gl.txt", "Copyright (c) 2017 Uber Technologies, Inc."),
                         ("protomaps-basemaps.txt", "Copyright 2019-2023 Protomaps LLC"),
                         ("pmtiles.txt", "Copyright 2021 Protomaps LLC")):
        text = (page / name).read_text(encoding="utf-8")
        assert holder in text and ("Permission is hereby granted" in text or "Redistribution and use" in text), name
    # Every package of requirements-runtime.txt without a wheel has one.
    pins = make_release.parse_requirements((REPO / "requirements-runtime.txt").read_text(encoding="utf-8"))
    for pin in pins:
        if not pin.filename.endswith(".whl"):
            assert (REPO / "tools" / "licences" / f"{pin.name}.txt").is_file(), pin.name


@pytest.mark.skipif(shutil.which("node") is None or not (REPO / "window" / "node_modules").is_dir(),
                    reason="needs Node and window\\node_modules")
def test_the_release_page_build_carries_every_packages_licence_text(tmp_path):
    out = tmp_path / "page"
    done = subprocess.run([shutil.which("node"), "build.mjs", "--release", "--out", str(out)],
                          cwd=REPO / "window", capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stdout + done.stderr
    lines = (out / "THIRD-PARTY-LICENSES.txt").read_text(encoding="utf-8").splitlines()
    heads = [at for at in range(len(lines) - 1) if lines[at + 1] == "-" * 72]
    sections = {lines[at].split(" ")[0]: "\n".join(lines[at + 2:end - 1 if end < len(lines) else end])
                for at, end in zip(heads, heads[1:] + [len(lines) + 1])}
    assert len(sections) >= 30
    for name, body in sections.items():
        assert "carries no licence" not in body and len(body) > 200, name     # a whole licence text
    for package, holder in (("@math.gl/core", "Uber Technologies"), ("@math.gl/web-mercator", "Uber Technologies"),
                            ("@loaders.gl/core", "vis.gl contributors"), ("@loaders.gl/worker-utils", "vis.gl"),
                            ("@protomaps/basemaps", "Protomaps LLC, Kelso"), ("pmtiles", "Copyright 2021 Protomaps")):
        assert holder in sections[package], package
    assert not list(out.glob("*.map"))


def test_the_zip_dates_are_the_commit_time_in_utc_whatever_the_time_zone():
    # 2026-12-04 16:31:59 +0200 is 14:31:59 UTC: the same on a PC in Finland and on GitHub's machines.
    assert make_release.zip_time(1796394719) == (2026, 12, 4, 14, 31, 59)
    assert make_release.zip_time(0) == (1980, 1, 1, 0, 0, 0)           # a zip cannot say older than 1980


def test_the_deny_list_catches_what_must_never_be_shipped(tmp_path):
    top = tmp_path / "Planeteer-MAATS"
    planted = ["app/keys.json", "app/settings.json", "app/window/dist/app.js.map", "NOTES.md", "app/TODO.md",
               "app/docs/private/notes.md", "app/.git/config", "app/packs/world.pmtiles", "app/tests/test_a.py",
               "app/engine/__pycache__/a.cpython-314.pyc", "app/download.part"]
    allowed = ["app/run.py", "app/window/dist/app.js", "runtime/Lib/site-packages/a/__init__.py",
               "app/engine/cameras/README.md", "runtime/Lib/site-packages/idna-3.20.dist-info/licenses/LICENSE.md"]
    for name in planted + allowed:
        path = top / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    problems = make_release.deny_problems(top)
    for name in planted:
        assert any(name == problem or name.startswith(problem + "/") for problem in problems), name
    for name in allowed:
        assert not any(name == problem or name.startswith(problem + "/") for problem in problems), name


# ---------------------------------------------------------------- downloads and archives

def test_the_runtime_packages_are_pinned_by_address_and_hash():
    pins = make_release.parse_requirements((REPO / "requirements-runtime.txt").read_text(encoding="utf-8"))
    names = {pin.name for pin in pins}
    assert names == {"aiohappyeyeballs", "aiohttp", "aiosignal", "attrs", "bottle", "brotli", "cffi", "clr_loader", "frozenlist",
                     "h5py", "idna", "multidict", "numpy", "pillow", "pmtiles", "propcache", "proxy_tools", "pycparser",
                     "pythonnet", "pywebview", "typing_extensions", "yarl"}
    for pin in pins:
        assert pin.url.startswith("https://files.pythonhosted.org/") and len(pin.sha256) == 64
        assert pin.filename.endswith(("-cp314-win_amd64.whl", "-none-any.whl", ".tar.gz"))
    # The two the engine names in requirements.txt are the same versions in both files.
    developer = (REPO / "requirements.txt").read_text(encoding="utf-8")
    for name, prefix, said in (("pywebview", "pywebview-", "pywebview"), ("aiohttp", "aiohttp-", "aiohttp"),
                               ("pillow", "pillow-", "Pillow"), ("numpy", "numpy-", "numpy"),
                               ("pmtiles", "pmtiles-", "pmtiles"), ("brotli", "brotli-", "brotli"),
                               ("h5py", "h5py-", "h5py")):
        [pin] = [pin for pin in pins if pin.name == name]
        version = pin.filename[len(prefix):].split("-")[0]
        assert f"{said}=={version}" in developer
    assert make_release.PYTHON_URL.startswith("https://www.python.org/ftp/python/3.14.")
    assert len(make_release.PYTHON_SHA256) == 64


def test_every_file_under_a_wheels_licenses_folder_is_a_licence_text():
    # h5py's wheel (PEP 639) keeps HDF5's licence and its other notices there under names of their own.
    files = [PurePosixPath(name) for name in (
        "h5py/__init__.py", "h5py/hdf5.dll", "h5py-3.16.0.dist-info/METADATA", "h5py-3.16.0.dist-info/RECORD",
        "h5py-3.16.0.dist-info/licenses/LICENSE", "h5py-3.16.0.dist-info/licenses/licenses/hdf5.txt",
        "h5py-3.16.0.dist-info/licenses/licenses/pytables.txt", "h5py-3.16.0.dist-info/licenses/lzf/LICENSE.txt",
        "demo-1.0.dist-info/COPYING", "demo-1.0.dist-info/WHEEL", "demo/licenses/notes.txt")]
    assert [str(path) for path in make_release.licence_files(files)] == [
        "demo-1.0.dist-info/COPYING", "h5py-3.16.0.dist-info/licenses/LICENSE",
        "h5py-3.16.0.dist-info/licenses/licenses/hdf5.txt", "h5py-3.16.0.dist-info/licenses/licenses/pytables.txt",
        "h5py-3.16.0.dist-info/licenses/lzf/LICENSE.txt"]


def test_odd_requirement_lines_are_refused():
    good = "demo @ https://files.pythonhosted.org/x/demo-1.0-py3-none-any.whl \\\n    --hash=sha256:" + "a" * 64 + "\n"
    assert make_release.parse_requirements("# a comment\n\n" + good)[0].name == "demo"
    for bad in (good.replace("https://files.pythonhosted.org", "https://example.org"),
                good.replace("https://", "http://"), good + good, "demo==1.0\n", "",
                good.replace("a" * 64, "a" * 63)):
        with pytest.raises(BuildError):
            make_release.parse_requirements(bad)


def test_every_download_is_checked_and_only_from_the_two_hosts(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    cached = cache / "demo-1.0-py3-none-any.whl"
    cached.write_bytes(b"the wheel")
    good = hashlib.sha256(b"the wheel").hexdigest()
    # Already here and right: used without asking anyone.
    assert make_release.fetch("https://files.pythonhosted.org/x/demo-1.0-py3-none-any.whl", good, cache) == cached
    with pytest.raises(BuildError, match="SHA-256"):
        make_release.check_sha256(cached, "0" * 64)
    for url in ("http://files.pythonhosted.org/x/a.whl", "https://example.org/a.whl", "file:///C:/a.whl"):
        with pytest.raises(BuildError, match="will not download"):
            make_release.fetch(url, good, cache)


@pytest.mark.parametrize("name", ["../evil.py", "/evil.py", "C:/evil.py", "a/../../evil.py", "C:evil.py"])
def test_an_archive_that_would_write_outside_its_folder_is_refused(tmp_path, name):
    wheel = _zip(tmp_path / "bad-1.0-py3-none-any.whl", {"ok.py": "", name: "boo"})
    with pytest.raises(BuildError, match="unsafe"):
        make_release.unpack_wheel(wheel, tmp_path / "site")
    assert not (tmp_path / "evil.py").exists()


def test_links_inside_an_archive_are_refused(tmp_path):
    wheel = tmp_path / "link-1.0-py3-none-any.whl"
    with zipfile.ZipFile(wheel, "w") as out:
        info = zipfile.ZipInfo("link/to-elsewhere")
        info.external_attr = 0o120777 << 16
        out.writestr(info, "C:/Windows")
    with pytest.raises(BuildError, match="links"):
        make_release.unpack_wheel(wheel, tmp_path / "site")


# ---------------------------------------------------------------- the program's icon

def _tiny_ico(sizes=(16, 32)) -> bytes:
    """An .ico of made-up images (only the file's layout matters here)."""
    images = [bytes([size]) * (40 + size) for size in sizes]
    head = b"\0\0\1\0" + len(images).to_bytes(2, "little")
    offset, entries = 6 + 16 * len(images), b""
    for size, data in zip(sizes, images):
        entries += bytes([size, size, 0, 0]) + (1).to_bytes(2, "little") + (32).to_bytes(2, "little")
        entries += len(data).to_bytes(4, "little") + offset.to_bytes(4, "little")
        offset += len(data)
    return head + entries + b"".join(images)


def test_the_icon_images_are_read_and_a_bad_icon_is_refused():
    images = make_release.ico_images(_tiny_ico())
    assert [entry[0] for entry, _ in images] == [16, 32] and images[1][1] == bytes([32]) * 72
    for bad in (b"", b"PNG....", _tiny_ico()[:30], b"\0\0\1\0\0\0"):
        with pytest.raises(BuildError):
            make_release.ico_images(bad)


def test_a_stand_in_program_keeps_its_bytes(tmp_path):
    exe = tmp_path / "Planeteer-MAATS.exe"
    exe.write_bytes(b"windowless python")
    make_release.set_exe_icon(exe, _tiny_ico())
    assert exe.read_bytes() == b"windowless python"


@pytest.mark.skipif(sys.platform != "win32", reason="Windows programs only")
def test_the_program_gets_the_logo_in_place_of_pythons_icons(tmp_path):
    import ctypes
    from ctypes import wintypes

    exe = tmp_path / "Planeteer-MAATS.exe"
    shutil.copyfile(Path(sys.base_prefix) / "pythonw.exe", exe)
    make_release.set_exe_icon(exe, _tiny_ico((16, 32, 48)))
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LoadLibraryExW.restype = wintypes.HMODULE
    kernel.LoadLibraryExW.argtypes = (wintypes.LPCWSTR, wintypes.HANDLE, wintypes.DWORD)
    kernel.FindResourceW.restype = ctypes.c_void_p
    kernel.FindResourceW.argtypes = (wintypes.HMODULE, ctypes.c_void_p, ctypes.c_void_p)
    kernel.SizeofResource.argtypes = (wintypes.HMODULE, ctypes.c_void_p)
    kernel.LoadResource.restype = ctypes.c_void_p
    kernel.LoadResource.argtypes = (wintypes.HMODULE, ctypes.c_void_p)
    kernel.LockResource.restype = ctypes.c_void_p
    kernel.LockResource.argtypes = (ctypes.c_void_p,)
    kernel.FreeLibrary.argtypes = (wintypes.HMODULE,)
    module = kernel.LoadLibraryExW(str(exe), None, 0x2)
    try:
        found = kernel.FindResourceW(module, 1, 14)
        assert found
        group = ctypes.string_at(kernel.LockResource(kernel.LoadResource(module, found)),
                                 kernel.SizeofResource(module, found))
        assert int.from_bytes(group[4:6], "little") == 3 and [group[6 + 14 * i] for i in range(3)] == [16, 32, 48]
        assert not kernel.FindResourceW(module, 4, 3)     # none of Python's own images is left
    finally:
        kernel.FreeLibrary(module)
