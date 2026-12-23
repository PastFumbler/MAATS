"""What's new (docs/ARCHITECTURE.md, "What's new"): the notes of each version
in engine/data/whats-new.json and their rules, the setting whats_new_seen and
how it is worked out the first time, GET /api/whats-new, the state's
whats_new_auto, run.py's arguments, and the notes of an offered release read
from its text on GitHub. Every data folder is a test folder (MAATS_HOME)."""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

import engine.shell
import engine.updates
import run
from conftest import TOKEN
from engine import __version__, whatsnew
from engine.app import Engine
from engine.config import Settings
from engine.updates import FAKE_NOTES, FAKE_VERSION, UpdateCheck, read_release, zip_address
from engine.whatsnew import (load_notes, notes_from_release, notes_problems, plain_line, release_body, resolve_seen,
                             version_key)

REPO = Path(__file__).resolve().parents[2]
NOTES = REPO / "engine" / "data" / "whats-new.json"


def shipped() -> dict:
    return json.loads(NOTES.read_text(encoding="utf-8"))


# The version before this one, as the shipped notes say (the entry under this version's own).
BEFORE = shipped()["notes"][1]["version"]


def entry(version="0.3.24", date="2026-12-10", lines=None) -> dict:
    return {"version": version, "date": date, "lines": ["A line that keeps every rule."] if lines is None else lines}


def page(client, write=False) -> dict:
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


# ---------------------------------------------------------------- the file that ships

def test_the_shipped_notes_keep_every_rule_and_this_version_is_at_the_top():
    """Fails on any version bump without its entry: every release carries its own notes."""
    raw = shipped()
    assert notes_problems(raw, __version__) == []
    assert raw["notes"][0]["version"] == __version__


def test_the_notes_go_back_to_0_3_0_and_every_published_version_has_an_entry():
    versions = [one["version"] for one in shipped()["notes"]]
    assert versions[-1] == "0.3.0"
    if shutil.which("git") is None:
        pytest.skip("git is not installed")
    tags = subprocess.run(["git", "-C", str(REPO), "tag", "--list", "v*"], capture_output=True, text=True).stdout.split()
    # One way only: every tag from 0.3.0 has its entry (this version's entry comes before its tag; a
    # checkout of one tag knows only that tag).
    published = [tag[1:] for tag in tags if version_key(tag[1:]) and version_key(tag[1:]) >= (0, 3, 0)]
    assert [version for version in published if version not in versions] == []
    # And each entry is dated the day of its tag's commit (the day it was published).
    dates = {one["version"]: one["date"] for one in shipped()["notes"]}
    for version in published:
        day = subprocess.run(["git", "-C", str(REPO), "log", "-1", "--format=%cs", f"v{version}"],
                             capture_output=True, text=True).stdout.strip()
        assert day == dates[version], f"{version} is dated {dates[version]}; its tag's commit is of {day}"


def test_the_shipped_lines_are_plain_short_sentences():
    for one in shipped()["notes"]:
        assert 1 <= len(one["lines"]) <= 5, one["version"]
        for line in one["lines"]:
            assert 10 <= len(line) <= 200 and line.endswith(".") and line == line.strip(), line
            assert not any(sign in line for sign in "<>`*_[]#|"), line
            assert plain_line(line) == line, line
            # Words the user sees: no developer words.
            for word in (".md", "docs/", "pytest", "engine/", "window/", "src/"):
                assert word not in line, line


def test_the_rules_refuse_what_github_or_the_window_would_show_wrongly():
    good = {"notes": [entry("0.3.24"), entry("0.3.23", "2026-12-09")]}
    assert notes_problems(good, "0.3.24") == []
    assert notes_problems(good) == []
    assert notes_problems(good, "0.3.25") == ["there is no entry for 0.3.25 at the top"]
    wrongs = [
        [], {"notes": []}, {"notes": [entry()], "more": 1}, {"notes": "0.3.24"},
        {"notes": [{**entry(), "extra": 1}]}, {"notes": [{"version": "0.3.24", "date": "2026-12-10"}]},
        {"notes": [entry("v0.3.24")]}, {"notes": [entry("0.3")]}, {"notes": [entry("٠.٣.٠")]},
        {"notes": [entry(date="2026-13-01")]}, {"notes": [entry(date="10 Dec 2026")]}, {"notes": [entry(date=None)]},
        {"notes": [entry(lines=[])]}, {"notes": [entry(lines=["A line that keeps every rule."] * 6)]},
        {"notes": [entry(lines=["Too short."[:9]])]}, {"notes": [entry(lines=["A" * 200 + "."])]},
        {"notes": [entry(lines=["No full stop at the end"])]}, {"notes": [entry(lines=[" Spaces round it."])]},
        {"notes": [entry(lines=["Two  spaces in a row."])]}, {"notes": [entry(lines=["Two lines\nin one."])]},
        {"notes": [entry(lines=["A tab\tinside it."])]}, {"notes": [entry(lines=["A <b>tag</b> in it."])]},
        {"notes": [entry(lines=["A [link](x) in it."])]}, {"notes": [entry(lines=["Some *bold* words."])]},
        {"notes": [entry(lines=["A # heading sign."])]}, {"notes": [entry(lines=["A | table sign."])]},
        {"notes": [entry(lines=["Code `like this` here."])]}, {"notes": [entry(lines=["snake_case words here."])]},
        {"notes": [entry(lines=["A bidi ‮ override."])]}, {"notes": [entry(lines=["A zero​width space."])]},
        {"notes": [entry(lines=[7])]},
        {"notes": [entry("0.3.23"), entry("0.3.24")]},                                   # oldest first
        {"notes": [entry("0.3.24"), entry("0.3.24")]},                                   # twice
    ]
    for wrong in wrongs:
        assert notes_problems(wrong), wrong


def test_loading_is_lenient_so_the_app_always_starts(tmp_path, caplog):
    path = tmp_path / "whats-new.json"
    assert load_notes("0.3.24", path) == ([], "The notes of this version could not be read.")   # missing
    path.write_text("not json", encoding="utf-8")
    assert load_notes("0.3.24", path) == ([], "The notes of this version could not be read.")
    path.write_text(json.dumps({"notes": "none"}), encoding="utf-8")
    assert load_notes("0.3.24", path)[1] is not None
    path.write_text('{"notes": ' + "[" * 100_000, encoding="utf-8")         # nested too deep for Python
    assert load_notes("0.3.24", path) == ([], "The notes of this version could not be read.")
    path.write_text(json.dumps({"notes": [entry("0.3.25"), entry("0.3.24"), entry("0.3.24", lines=["Again."]),
                                          entry("0.3.23"), {"version": 1}, entry("0.3.22")]}), encoding="utf-8")
    notes, problem = load_notes("0.3.24", path)
    # A newer version's entry and the broken ones are left out; the others kept, newest first.
    assert problem is None and [one["version"] for one in notes] == ["0.3.24", "0.3.23", "0.3.22"]
    assert "left out" in caplog.text
    # This version's own entry broken: the others can still be listed, but the notes are not whole (not marked seen).
    path.write_text(json.dumps({"notes": [entry("0.3.24", lines=["<b>broken</b>."]), entry("0.3.23"),
                                          entry("0.3.22")]}), encoding="utf-8")
    notes, problem = load_notes("0.3.24", path)
    assert problem == "The notes of this version could not be read."
    assert [one["version"] for one in notes] == ["0.3.23", "0.3.22"]
    # Nothing kept at all.
    path.write_text(json.dumps({"notes": [{"version": "0.3.24", "date": "2026-12-10", "lines": {"a": 1}}]}),
                    encoding="utf-8")
    assert load_notes("0.3.24", path) == ([], "The notes of this version could not be read.")
    notes, problem = load_notes(__version__)
    assert problem is None and notes[0]["version"] == __version__ and len(notes) == len(shipped()["notes"])


def test_the_version_seen_is_worked_out_once_for_a_user_without_the_setting():
    versions = ["0.3.24", "0.3.23", "0.3.22", "0.3.21", "0.3.20"]
    # Updated (the button, or Install over an older copy): every version since the one replaced.
    assert resolve_seen("0.3.24", versions, "0.3.20", first_install=False) == "0.3.20"
    assert resolve_seen("0.3.24", versions, "0.3.20", first_install=True) == "0.3.20"
    # The first start ever: nothing (the first-open tour opens).
    assert resolve_seen("0.3.24", versions, None, first_install=True) == "0.3.24"
    # An earlier version ran here, nothing says which: only this version's notes, once.
    assert resolve_seen("0.3.24", versions, None, first_install=False) == "0.3.23"
    assert resolve_seen("0.3.24", ["0.3.24"], None, first_install=False) == "0.3.24"
    assert resolve_seen("0.3.24", [], None, first_install=False) == "0.3.24"
    # An --updated-from that is not older, or not a version, counts for nothing.
    for odd in ("0.3.24", "0.3.25", "0.3", "v0.3.20", ""):
        assert resolve_seen("0.3.24", versions, odd, first_install=True) == "0.3.24", odd
        assert resolve_seen("0.3.24", versions, odd, first_install=False) == "0.3.23", odd


# ---------------------------------------------------------------- the setting

async def test_the_setting_is_absent_until_saved_and_takes_only_a_version(start, home):
    client = await start(source="none")
    state = await (await client.get("/api/state")).json()
    assert "whats_new_seen" not in state["settings"]
    for wrong in ("", "1.2", "v1.2.3", "1.2.3.4", "12345.0.0", "٠.٣.٠", 3, None, ["0.3.24"], True):
        reply = await client.put("/api/settings", json={"whats_new_seen": wrong})
        assert reply.status == 400, wrong
        assert "whats_new_seen must be a version" in await reply.text()
    reply = await client.put("/api/settings", json={"whats_new_seen": "0.3.24"})
    assert reply.status == 200 and (await reply.json())["whats_new_seen"] == "0.3.24"
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["whats_new_seen"] == "0.3.24"
    assert Settings(home / "settings.json").values["whats_new_seen"] == "0.3.24"
    # A hand-edited value that is not a version is left out, as if never saved.
    (home / "settings.json").write_text(json.dumps({"whats_new_seen": "soon"}), encoding="utf-8")
    assert "whats_new_seen" not in Settings(home / "settings.json").values


def installed_copy(monkeypatch, tmp_path):
    """The engine plays an installed copy (its program folder a scratch one)."""
    program = tmp_path / "Programs" / "Planeteer-MAATS"
    program.mkdir(parents=True)
    monkeypatch.setattr(engine.updates, "is_installed", lambda: True)
    monkeypatch.setattr(engine.updates, "program_folder", lambda: program)


def stored(home) -> dict | None:
    path = home / "settings.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


@pytest.mark.parametrize(("files", "updated_from", "since"), [
    ({}, None, __version__),                                         # the first start ever
    ({}, "0.3.20", "0.3.20"),                                        # updated, with no file of its own yet
    ({"settings.json": {"units": "nautical"}}, "0.3.21", "0.3.21"),  # updated from 0.3.21
    ({"settings.json": {"units": "nautical"}}, None, BEFORE),        # an earlier version, which one unknown
    ({"update-check.json": {}}, None, BEFORE),
    ({"settings.json": {"units": "nautical"}}, "9.9.9", BEFORE),     # not older: left aside
    ({"settings.json": {"whats_new_seen": "0.3.18"}}, "0.3.21", "0.3.18"),   # the setting is kept as it is
])
def test_an_installed_copy_works_the_version_out_once_and_saves_it(monkeypatch, tmp_path, home, files,
                                                                    updated_from, since):
    installed_copy(monkeypatch, tmp_path)
    for name, value in files.items():
        (home / name).write_text(json.dumps(value), encoding="utf-8")
    maats = Engine(token=TOKEN, source="live", updated_from=updated_from)
    assert maats.whats_new_auto is True and maats.whats_new_since == since
    assert stored(home)["whats_new_seen"] == since
    assert stored(home).get("units", "metric") == maats.settings.values["units"]
    # The next start reads it back, whatever it is told.
    again = Engine(token=TOKEN, source="live", updated_from="0.3.10")
    assert again.whats_new_since == since


def test_a_developer_copy_or_a_picture_never_writes_it_into_the_data_folder(monkeypatch, tmp_path, home):
    """A copy set up from the source shares the data folder with the installed one: it must not use up its notes."""
    (home / "settings.json").write_text(json.dumps({"units": "nautical"}), encoding="utf-8")
    for source in ("live", "fake", "none"):
        maats = Engine(token=TOKEN, source=source)
        assert maats.whats_new_since == BEFORE and maats.whats_new_auto is False
        assert "whats_new_seen" not in stored(home) and "whats_new_seen" not in maats.settings.values
    # A setting saved later does not carry it along either.
    maats.settings.merge({"units": "imperial"})
    assert "whats_new_seen" not in stored(home)
    # An installed copy started for pictures (--no-whats-new) leaves it too.
    installed_copy(monkeypatch, tmp_path)
    maats = Engine(token=TOKEN, source="live", no_whats_new=True)
    assert maats.whats_new_auto is False and "whats_new_seen" not in stored(home)


def test_an_unwritable_settings_file_does_not_stop_the_start(monkeypatch, tmp_path, home, caplog):
    installed_copy(monkeypatch, tmp_path)

    def refuse(self):
        raise PermissionError("held by another program")

    monkeypatch.setattr(Settings, "_save", refuse)
    maats = Engine(token=TOKEN, source="live", updated_from="0.3.20")
    assert maats.whats_new_since == "0.3.20" and "settings.json could not be written" in caplog.text
    assert stored(home) is None


def test_notes_that_cannot_be_read_are_not_marked_seen(monkeypatch, tmp_path, home):
    installed_copy(monkeypatch, tmp_path)
    monkeypatch.setattr("engine.app.load_notes", lambda current: whatsnew.load_notes(current, tmp_path / "missing.json"))
    (home / "settings.json").write_text(json.dumps({"units": "nautical"}), encoding="utf-8")
    maats = Engine(token=TOKEN, source="live")
    assert maats.whats_new_problem == whatsnew.SAID_UNREADABLE and maats.whats_new_notes == []
    assert "whats_new_seen" not in stored(home)          # shown once the notes can be read again


@pytest.mark.parametrize(("source", "installed", "whats_new", "no_whats_new", "auto"), [
    ("live", False, False, False, False), ("none", False, False, False, False), ("fake", False, False, False, False),
    ("fake", False, True, False, True), ("live", False, True, False, True),
    ("live", True, False, False, True), ("live", True, False, True, False), ("fake", False, True, True, False),
])
async def test_whats_new_auto_is_for_an_installed_copy_or_the_tests(monkeypatch, tmp_path, aiohttp_client, dist,
                                                                     source, installed, whats_new, no_whats_new, auto):
    if installed:
        installed_copy(monkeypatch, tmp_path)
    maats = Engine(token=TOKEN, source=source, seed=1, dist=dist, whats_new=whats_new, no_whats_new=no_whats_new)
    client = await aiohttp_client(maats.build_app())
    await client.get(f"/?token={TOKEN}")
    assert (await (await client.get("/api/state")).json())["whats_new_auto"] is auto


async def test_the_notes_route_is_the_pages_only_and_answers_every_version(start, home):
    (home / "settings.json").write_text(json.dumps({"whats_new_seen": "0.3.18"}), encoding="utf-8")
    client = await start(source="fake")
    assert (await client.get("/api/whats-new")).status == 403                 # not from the page
    reply = await client.get("/api/whats-new", headers=page(client))
    assert reply.status == 200
    answer = await reply.json()
    assert set(answer) == {"current", "since", "notes", "problem"}
    assert answer["current"] == __version__ and answer["since"] == "0.3.18" and answer["problem"] is None
    assert answer["notes"] == shipped()["notes"]
    # The page saves what it showed; "since" stays what it was when this run started.
    assert (await client.put("/api/settings", json={"whats_new_seen": __version__})).status == 200
    assert (await (await client.get("/api/whats-new", headers=page(client))).json())["since"] == "0.3.18"


def test_run_py_hands_its_three_arguments_to_the_engine(monkeypatch):
    made = {}
    real = run.Engine

    def engine_of(**options):
        made.update(options)
        return real(**options)

    monkeypatch.setattr(run, "Engine", engine_of)
    monkeypatch.setattr(engine.shell, "open_window", lambda url, debug_port, **_: None)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none", "--updated-from", "0.3.20", "--whats-new",
                                      "--no-whats-new"])
    assert run.main() == 0
    assert (made["updated_from"], made["whats_new"], made["no_whats_new"]) == ("0.3.20", True, True)
    monkeypatch.setattr(sys, "argv", ["run.py", "--source", "none"])
    assert run.main() == 0
    assert (made["updated_from"], made["whats_new"], made["no_whats_new"]) == (None, False, False)


# ---------------------------------------------------------------- the release's text on GitHub

def github_answer(body, tag="v0.4.0") -> bytes:
    return json.dumps({"tag_name": tag, "draft": False, "prerelease": False, "body": body,
                       "assets": [{"name": "MAATS-windows-x64.zip", "size": 16_200_000,
                                   "browser_download_url": zip_address(tag)}]}).encode()


def test_the_release_text_and_its_notes_read_back_agree():
    lines = ["First thing that changed.", "Second thing that changed."]
    body = release_body("0.4.0", lines)
    assert body.startswith("<!-- maats-notes 0.4.0 -->\nWhat's new in 0.4.0:\n\n- First thing that changed.\n")
    assert notes_from_release(body, "0.4.0") == lines
    assert notes_from_release(body.replace("\n", "\r\n"), "0.4.0") == lines      # GitHub may keep CRLF
    assert read_release(github_answer(body))["notes"] == lines
    # Every shipped entry survives the trip.
    for one in shipped()["notes"]:
        assert notes_from_release(release_body(one["version"], one["lines"]), one["version"]) == one["lines"]


def test_no_markers_or_another_versions_markers_give_no_notes():
    assert notes_from_release("Made-up release notes.", "0.4.0") is None
    assert notes_from_release(release_body("0.3.9", ["Old notes here."]), "0.4.0") is None
    assert notes_from_release("<!-- maats-notes 0.4.0 -->\n- No end marker.", "0.4.0") is None
    assert notes_from_release("<!-- maats-notes 0.4.0 -->\nNo dash lines.\n<!-- /maats-notes -->", "0.4.0") is None
    for body in (None, 7, ["- a"], {"x": 1}):
        assert notes_from_release(body, "0.4.0") is None
        assert read_release(github_answer(body))["notes"] is None
    assert notes_from_release(release_body("0.4.0", ["Fine."]), "0.4") is None
    # Lines outside the block, and lines without "- ", are not taken.
    body = "- Before.\n" + release_body("0.4.0", ["Inside."]).replace("\n- Inside.", "\nNot a dash.\n- Inside.") + "- After."
    assert notes_from_release(body, "0.4.0") == ["Inside."]


def test_notes_from_github_are_plain_capped_text():
    hostile = ["<img src=x onerror=alert(1)>", "<b>x</b>", "A bidi ‮override‬ here.",
               "Zero​width and \u0007bell and \x00nul.", "  lots   of\tspace  ", "　wide space　"]
    found = notes_from_release(release_body("0.4.0", hostile), "0.4.0")
    # The same literal text (never read as HTML), the invisible characters gone, spaces folded.
    assert found == ["<img src=x onerror=alert(1)>", "<b>x</b>", "A bidi override here.", "Zerowidth and bell and nul.",
                     "lots of space", "wide space"]
    # Nine lines: eight kept. A 500-character line: cut on a word at 200, ending with "…".
    long_line = " ".join(["word"] * 100)
    found = notes_from_release(release_body("0.4.0", [long_line] + [f"Line {n}." for n in range(9)]), "0.4.0")
    assert len(found) == 8 and len(found[0]) <= 200 and found[0].endswith("word…") and found[1] == "Line 0."
    # Never more than 2,000 characters in all.
    found = notes_from_release(release_body("0.4.0", [long_line] * 20), "0.4.0")
    assert len(found) == 8 and sum(map(len, found)) <= 2000
    assert plain_line("‮​") == ""
    assert notes_from_release(release_body("0.4.0", ["​", "Real."]), "0.4.0") == ["Real."]


async def test_an_offered_releases_notes_are_kept_and_sent(home, aiohttp_server):
    from aiohttp import web
    lines = ["What 0.4.0 brings."]

    async def latest(request):
        if request.headers.get("If-None-Match") == '"e1"':
            return web.Response(status=304)
        return web.Response(body=github_answer(release_body("0.4.0", lines)), headers={"ETag": '"e1"'},
                            content_type="application/json")

    app = web.Application()
    app.router.add_get("/latest", latest)
    server = await aiohttp_server(app)
    check = UpdateCheck(home, "live", on=True, installed=False)
    check.api = f"http://127.0.0.1:{server.port}/latest"
    await check.check_now()
    assert check.answer()["latest"] == {"version": "0.4.0", "size": 16_200_000, "notes": lines}
    kept = json.loads((home / "update-check.json").read_text(encoding="utf-8"))
    assert kept["latest"]["notes"] == lines
    # Read back at the next start, and kept through an unchanged answer (304).
    again = UpdateCheck(home, "live", on=True, installed=False)
    again.api = check.api
    assert again.answer()["latest"]["notes"] == lines
    again._asked_at = -1e9
    await again.check_now()
    assert again.etag == '"e1"' and again.answer()["latest"]["notes"] == lines
    # A file from before 0.3.24 (no notes) loads; one with odd notes is not believed.
    del kept["latest"]["notes"]
    (home / "update-check.json").write_text(json.dumps(kept), encoding="utf-8")
    assert UpdateCheck(home, "live", on=True, installed=False).answer()["latest"]["notes"] is None
    for odd in ("text", [1], ["<ok>", "‮"], ["x" * 300], ["a"] * 9):
        kept["latest"]["notes"] = odd
        (home / "update-check.json").write_text(json.dumps(kept), encoding="utf-8")
        assert UpdateCheck(home, "live", on=True, installed=False).latest is None, odd


async def test_the_made_up_github_offers_9_9_9_with_notes_and_the_test_hook_changes_them(start):
    client = await start(source="fake")
    reply = await client.post("/api/update/check", headers=page(client, write=True), json={})
    assert (await reply.json())["latest"] == {"version": FAKE_VERSION, "size": 16_200_000, "notes": FAKE_NOTES}
    hook = {"installed": False, "notes": ["<b>x</b>", "Two‮ lines."]}
    answer = await (await client.post("/api/test/update", json=hook)).json()
    assert answer["latest"]["notes"] == ["<b>x</b>", "Two lines."]
    answer = await (await client.post("/api/test/update", json={"installed": False, "notes": []})).json()
    assert answer["latest"]["notes"] is None
    for wrong in ({"installed": False, "notes": "x"}, {"installed": False, "notes": [1]},
                  {"installed": False, "notes": ["a"] * 21}):
        assert (await client.post("/api/test/update", json=wrong)).status == 400


def test_the_0_3_39_whats_new_entry_tells_of_settings_and_the_spin():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.39")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-20" and "Settings" in words and "globe" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_40_whats_new_entry_tells_of_maps_from_your_server_for_people_given_a_key():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.40")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-20" and "server" in words and "key" in words and "Server maps" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_42_whats_new_entry_tells_of_trips_tracks_and_files_of_a_favourite():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.42")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-22" and "Favourites list" in words and "Show track" in words
    assert "voyages" in words and "flights" in words and "CSV or GPX" in words and "hidden" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_48_whats_new_entry_tells_of_busy_places_on_the_map():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.48")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-23" and "rings" in words and "24 hours" in words and "Watch" in words
    assert "Back to busiest places" in words and "Show the busiest places on the map" in words
    # The switch shows the rings: switching it off hides them.
    assert "To hide the rings, switch off Show the busiest places on the map" in words
    assert "turns the rings off" not in words
    # A sea's box is small round its point: the notes say so, as the naming step does.
    assert "only the waters near its point are watched" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_46_whats_new_entry_tells_of_area_summaries():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.46")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-23" and "Write a summary" in words and "official notices" in words
    assert "Headlines are never given to the AI" in words and "plugged in" in words
    # What a fact's number does, as the app does it (an official fact's opens its notice, a count's lists its
    # stories), and that the favourites in the area are given to the AI too.
    assert "open its notice" in words and "list the stories it counts" in words and "Show on the map" in words
    assert "see its place on the map" not in words and "where your favourites in the area are" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_45_whats_new_entry_tells_of_watched_areas():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.45")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-23" and "Draw an area" in words and "freehand" in words
    assert "never their headlines" in words and "while you were away" in words and "Show my areas on the map" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_44_whats_new_entry_tells_of_the_written_briefing():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.44")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-22" and "checks" in words and "Past briefings" in words and "Stop" in words
    assert "Make one each day at" in words and "never given to the AI" in words and "plugged in" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_43_whats_new_entry_tells_of_the_world_briefing():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.43")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-22" and "Make today's briefing" in words and "Ollama" in words
    assert "30 days" in words and "Today's figures" in words and "online" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_41_whats_new_entry_tells_of_export_and_import_of_favourites():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.41")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-20" and "Export favourites" in words and "Import favourites" in words
    assert "hidden" in words and "Settings, Data" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")


def test_the_0_3_49_whats_new_entry_tells_of_us_trucking_news():
    entry = next(one for one in shipped()["notes"] if one["version"] == "0.3.49")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-23" and "US trucking" in words and "Land Line" in words
    assert "FMCSA" in words and "diesel" in words and "Settings, News, under US trucking" in words
    assert "diesel pump price" in words and "It is off at first." in words      # opt-in until EIA is read live
    assert "Transport Topics" not in words
    assert shipped()["notes"][0]["version"] == "0.3.49"
