"""Knowing about updates (docs/ARCHITECTURE.md, "Installing", "Knowing about updates").

GitHub is played by a stand-in on 127.0.0.1: nothing here leaves this PC
(and conftest.py points the real address at a closed port besides). Every
data folder is a test folder (MAATS_HOME).
"""

import asyncio
import json
import time

import pytest
from aiohttp import web

from conftest import TOKEN, next_message, open_ws
from engine import PROJECT_URL, __version__
from engine import app as app_module
from engine import updates
from engine.updates import UpdateCheck, is_newer, page_address, read_release, where_installed, zip_address

REPO_PATH = "/repos/PastFumbler/MAATS/releases/latest"
ETAG = '"made-up-etag-0001"'


def release(tag="v0.4.0", zip_name=updates.ZIP_NAME, url=None, size=16_200_000, digest="sha256:" + "ab" * 32,
            **extra) -> dict:
    """A made-up "latest release" answer of the shape GitHub gives."""
    return {"tag_name": tag, "name": f"Planeteer - MAATS {tag}", "draft": False, "prerelease": False,
            "html_url": f"https://github.com/PastFumbler/MAATS/releases/tag/{tag}",
            "body": "Made-up release notes.",
            "assets": [{"name": "SHA256SUMS.txt", "size": 90,
                        "browser_download_url": f"{PROJECT_URL}/releases/download/{tag}/SHA256SUMS.txt"},
                       {"name": zip_name, "size": size, "digest": digest,
                        "browser_download_url": url or zip_address(tag)}],
            **extra}


class StandInGitHub:
    """Answers GET /repos/PastFumbler/MAATS/releases/latest as told, and writes down each question."""

    def __init__(self):
        self.asked: list[dict] = []
        self.reply = lambda request: web.json_response(release(), headers={"ETag": ETAG})

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get(REPO_PATH, self._latest)
        app.router.add_get("/moved", self._latest)
        return app

    async def _latest(self, request: web.Request) -> web.StreamResponse:
        self.asked.append({"path": request.path, "headers": dict(request.headers)})
        return self.reply(request)


@pytest.fixture
async def github(aiohttp_server):
    stand_in = StandInGitHub()
    stand_in.server = await aiohttp_server(stand_in.app())
    stand_in.url = f"http://127.0.0.1:{stand_in.server.port}{REPO_PATH}"
    return stand_in


def checker(home, github=None, source="live", on=True, **options) -> UpdateCheck:
    check = UpdateCheck(home, source, on=on, installed=options.pop("installed", False), **options)
    if github is not None:
        check.api = github.url
    return check


def page(client, write=True) -> dict:
    headers = {"X-MAATS-Page": "1"}
    if write:
        headers["Origin"] = f"http://127.0.0.1:{client.port}"
    return headers


# ---------------------------------------------------------------- reading GitHub's answer

def test_only_a_strictly_newer_version_counts():
    assert is_newer("0.4.0", "0.2.0") and is_newer("0.2.1", "0.2.0") and is_newer("1.0.0", "0.99.99")
    assert is_newer("0.10.0", "0.9.0")                  # numbers, not text
    assert not is_newer("0.2.0", "0.2.0")               # the same: nothing newer
    assert not is_newer("0.1.9", "0.2.0")               # never a downgrade
    assert not is_newer("latest", "0.2.0") and not is_newer(None, "0.2.0") and not is_newer("0.3", "0.2.0")


def test_a_release_is_read_only_with_a_vxyz_tag_and_the_zip_at_its_one_address():
    found = read_release(json.dumps(release("v0.4.0")).encode())
    # (Its body has no notes between markers: none.)
    assert found == {"tag": "v0.4.0", "version": "0.4.0", "page": f"{PROJECT_URL}/releases/tag/v0.4.0",
                     "zip": f"{PROJECT_URL}/releases/download/v0.4.0/MAATS-windows-x64.zip",
                     "size": 16_200_000, "digest": "sha256:" + "ab" * 32, "notes": None}
    for wrong in (release("v0.3"), release("latest"), release("v0.4.0-beta"), release("0.4.0"),
                  release(zip_name="MAATS-0.4.0.zip"),                                   # no zip of the fixed name
                  release(url="https://evil.example/MAATS-windows-x64.zip"),             # the zip somewhere else
                  release(url=zip_address("v9.9.9")),                                    # another tag's zip
                  release(size=0), release(size=10 ** 10), release(size="16 MB"),
                  release(draft=True), release(prerelease=True)):
        assert read_release(json.dumps(wrong).encode()) is None, wrong
    assert read_release(b"<html>not json</html>") is None
    assert read_release(b"[]") is None
    # Plain digits only: Python's \d would take Arabic-Indic or full-width digits, which int() reads.
    for odd in ("v٠.٣.٠", "v０.３.０", "v0.٣.0"):
        assert read_release(json.dumps(release(odd)).encode()) is None, odd
        assert not is_newer(odd[1:], "0.2.0")
    # GitHub's own digest is kept only when it has the expected form; a release without one still counts.
    assert read_release(json.dumps(release(digest=None)).encode())["digest"] is None
    assert read_release(json.dumps(release(digest="md5:00")).encode())["digest"] is None
    # The page "What's new" opens is built from the tag, never taken from the answer.
    sneaky = release("v0.4.0", html_url="https://evil.example/")
    assert read_release(json.dumps(sneaky).encode())["page"] == page_address("v0.4.0")


def test_the_program_folder_is_named_without_the_users_name(monkeypatch, tmp_path):
    profile = tmp_path / "Users" / "someone"
    local = profile / "AppData" / "Local"
    monkeypatch.setenv("USERPROFILE", str(profile))
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.delenv("APPDATA", raising=False)
    assert where_installed(local / "Programs" / "Planeteer-MAATS") == "%LOCALAPPDATA%\\Programs\\Planeteer-MAATS"
    assert where_installed(profile / "Apps" / "Planeteer-MAATS") == "%USERPROFILE%\\Apps\\Planeteer-MAATS"
    assert where_installed(tmp_path / "Apps" / "Planeteer-MAATS") == str(tmp_path / "Apps" / "Planeteer-MAATS")
    # Only a whole folder name counts: "someone2" is not inside "someone".
    assert where_installed(tmp_path / "Users" / "someone2") == str(tmp_path / "Users" / "someone2")


# ---------------------------------------------------------------- one question

async def test_a_newer_release_is_available_and_the_question_names_only_the_app(home, github):
    check = checker(home, github)
    assert check.answer()["check"] == "never"
    await check.check_now()
    answer = check.answer()
    assert answer["check"] == "available" and answer["latest"] == {"version": "0.4.0", "size": 16_200_000,
                                                                   "notes": None}
    assert answer["current"] == __version__ and answer["installed"] is False and answer["folder"] is None
    assert answer["checked_at"] == pytest.approx(time.time(), abs=5)
    assert answer["next_at"] == pytest.approx(answer["checked_at"] + 24 * 3600)
    [asked] = github.asked
    headers = {name.lower(): value for name, value in asked["headers"].items()}
    assert headers["user-agent"] == f"MAATS/{__version__} ({PROJECT_URL})"
    assert headers["accept"] == "application/vnd.github+json"
    assert headers["x-github-api-version"] == "2022-11-28"
    # Nothing about the user: no cookie, no key, no ETag the first time.
    assert "cookie" not in headers and "authorization" not in headers and "if-none-match" not in headers
    # Kept for the next start: when, the ETag, the release; nothing else.
    kept = json.loads((home / "update-check.json").read_text(encoding="utf-8"))
    assert set(kept) == {"checked_at", "next_at", "result", "etag", "latest", "dismissed", "failed"}
    assert kept["etag"] == ETAG and kept["result"] == "available" and kept["latest"]["version"] == "0.4.0"
    assert check.release_page() == f"{PROJECT_URL}/releases/tag/v0.4.0"


@pytest.mark.parametrize("tag", ["v" + __version__, "v0.1.0", "v0.0.1"])
async def test_the_same_or_an_older_release_means_the_newest_version(home, github, tag):
    github.reply = lambda request: web.json_response(release(tag))
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "newest" and check.answer()["latest"] is None


async def test_a_release_without_the_zip_or_with_an_odd_tag_offers_nothing(home, github):
    for answer in (release("v9.0.0", zip_name="other.zip"), release("latest"), {"message": "odd"}):
        github.reply = lambda request, answer=answer: web.json_response(answer)
        check = checker(home, github)
        await check.check_now()
        assert check.answer()["check"] == "newest", answer
        assert check.release_page() is None


async def test_an_unchanged_answer_304_keeps_what_was_seen_and_the_etag_goes_with_the_same_accept(home, github):
    await checker(home, github).check_now()

    def unchanged(request):
        assert request.headers["If-None-Match"] == ETAG
        assert request.headers["Accept"] == "application/vnd.github+json"
        return web.Response(status=304, headers={"ETag": ETAG})
    github.reply = unchanged
    # A new start reads the file, and asks with the ETag.
    check = checker(home, github)
    assert check.answer()["check"] == "available"           # from the file, before asking
    before = check.answer()["checked_at"]
    await asyncio.sleep(0.01)
    await check.check_now()
    assert len(github.asked) == 2
    assert check.answer()["check"] == "available" and check.answer()["latest"]["version"] == "0.4.0"
    assert check.answer()["checked_at"] > before


async def test_no_release_yet_is_said_and_forgets_what_was_seen(home, github):
    await checker(home, github).check_now()
    github.reply = lambda request: web.json_response({"message": "Not Found"}, status=404)
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "none" and check.answer()["latest"] is None and check.release_page() is None
    assert json.loads((home / "update-check.json").read_text(encoding="utf-8"))["etag"] is None


async def test_github_asking_to_wait_is_respected(home, github):
    now = time.time()
    github.reply = lambda request: web.json_response(
        {"message": "API rate limit exceeded"}, status=403,
        headers={"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(int(now + 1800))})
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "wait"
    assert check.answer()["next_at"] == pytest.approx(now + 1800, abs=5)
    github.reply = lambda request: web.Response(status=429, headers={"Retry-After": "120"})
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "wait" and check.answer()["next_at"] == pytest.approx(time.time() + 120, abs=5)
    # A wait of a second is taken as a minute; one of weeks as a day.
    github.reply = lambda request: web.Response(status=429, headers={"Retry-After": "1"})
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["next_at"] == pytest.approx(time.time() + 60, abs=5)
    github.reply = lambda request: web.Response(status=429, headers={"Retry-After": str(30 * 86400)})
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["next_at"] == pytest.approx(time.time() + 86400, abs=5)


async def test_no_answer_means_another_try_in_six_hours(home, github):
    check = UpdateCheck(home, "live", on=True, installed=False)
    check.api = "http://127.0.0.1:9" + REPO_PATH                  # a closed port
    await check.check_now()
    assert check.answer()["check"] == "offline"
    assert check.answer()["next_at"] == pytest.approx(time.time() + 6 * 3600, abs=5)
    github.reply = lambda request: web.Response(status=502, text="bad gateway")
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "offline"


@pytest.mark.parametrize("failure", ["closed port", "502", "403 wait", "429 wait"])
async def test_a_newer_version_already_found_stays_on_offer_when_a_later_question_fails(home, github, failure):
    # 0.4.0 is found; then the PC is offline, or GitHub has trouble or asks us to wait.
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "available"
    if failure == "closed port":
        check.api = "http://127.0.0.1:9" + REPO_PATH
    elif failure == "502":
        github.reply = lambda request: web.Response(status=502, text="bad gateway")
    elif failure == "403 wait":
        github.reply = lambda request: web.json_response(
            {"message": "API rate limit exceeded"}, status=403,
            headers={"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(int(time.time() + 1800))})
    else:
        github.reply = lambda request: web.Response(status=429, headers={"Retry-After": "120"})
    await check.check_now()
    said = "offline" if failure in ("closed port", "502") else "wait"
    answer = check.answer()
    # The attempt says what happened; the version found stays known (the line and What's new stay).
    assert answer["check"] == said and answer["latest"] == {"version": "0.4.0", "size": 16_200_000, "notes": None}
    assert check.release_page() == f"{PROJECT_URL}/releases/tag/v0.4.0"
    # Also after a restart (the file holds the failed attempt and the release).
    kept = json.loads((home / "update-check.json").read_text(encoding="utf-8"))
    assert kept["result"] == said and kept["latest"]["version"] == "0.4.0"
    again = checker(home, github)
    assert again.answer()["check"] == said and again.answer()["latest"]["version"] == "0.4.0"
    # Unless this copy has since become 0.4.0 itself: then nothing is on offer.
    updated = UpdateCheck(home, "live", on=True, installed=False, current="0.4.0")
    assert updated.answer()["latest"] is None
    # Later still works on it.
    assert again.dismiss("0.4.0") and again.answer()["dismissed"] == "0.4.0"


async def test_a_release_without_the_zip_keeps_the_one_found_before(home, github):
    check = checker(home, github)
    await check.check_now()                                          # 0.4.0, with its zip
    github.reply = lambda request: web.json_response(release("v0.4.0", zip_name="other.zip"),
                                                     headers={"ETag": '"made-up-etag-0002"'})
    await check.check_now()
    assert check.answer()["check"] == "available" and check.answer()["latest"]["version"] == "0.4.0"
    # Unchanged since (304): what was kept still stands.
    github.reply = lambda request: web.Response(status=304)
    await check.check_now()
    assert github.asked[-1]["headers"]["If-None-Match"] == '"made-up-etag-0002"'
    assert check.answer()["check"] == "available" and check.answer()["latest"]["version"] == "0.4.0"


async def test_a_redirect_is_followed_only_within_github_and_not_for_ever(home, github):
    github.reply = lambda request: (web.json_response(release(), headers={"ETag": ETAG}) if request.path == "/moved"
                                    else web.Response(status=301, headers={"Location": "/moved"}))
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "available" and [one["path"] for one in github.asked] == [REPO_PATH, "/moved"]
    # Elsewhere: refused, as if there were no answer.
    github.asked.clear()
    github.reply = lambda request: web.Response(status=302, headers={"Location": "https://evil.example/latest"})
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "offline" and len(github.asked) == 1
    # Round and round: given up after a few.
    github.asked.clear()
    github.reply = lambda request: web.Response(status=301, headers={"Location": "/moved"})
    check = checker(home, github)
    await check.check_now()
    assert check.answer()["check"] == "offline" and len(github.asked) == updates.MOST_REDIRECTS + 1


async def test_only_https_to_api_github_com_or_the_tests_own_stand_in_is_asked(home):
    assert updates._address_allowed(updates.API_URL if updates.API_URL.startswith("https") else
                                    "https://api.github.com/repos/PastFumbler/MAATS/releases/latest",
                                    "https://api.github.com/x")
    assert not updates._address_allowed("http://api.github.com/x", "https://api.github.com/x")
    assert not updates._address_allowed("https://api.github.com.evil.example/x", "https://api.github.com/x")
    assert not updates._address_allowed("https://api.github.com:8443/x", "https://api.github.com/x")
    assert not updates._address_allowed("http://127.0.0.1:81/x", "https://api.github.com/x")
    assert updates._address_allowed("http://127.0.0.1:81/y", "http://127.0.0.1:81/x")
    assert not updates._address_allowed("http://127.0.0.1:82/y", "http://127.0.0.1:81/x")


def test_the_real_address_is_githubs_releases_latest_of_the_project():
    # (conftest.py points API_URL at a closed port for the tests; the class's own default is read here.)
    import importlib.util
    spec = importlib.util.find_spec("engine.updates")
    text = open(spec.origin, encoding="utf-8").read()
    assert 'API_URL = "https://api.github.com/repos/PastFumbler/MAATS/releases/latest"' in text


# ---------------------------------------------------------------- the file

async def test_a_damaged_or_hand_edited_file_never_stops_the_app(home):
    path = home / "update-check.json"
    for text in ("not json", "[]", json.dumps({"checked_at": "yesterday", "latest": {"tag": "v9.9.9"},
                                                  "etag": "no quotes", "dismissed": "soon", "result": "hacked"})):
        path.write_text(text, encoding="utf-8")
        answer = UpdateCheck(home, "live", on=True, installed=False).answer()
        assert answer["check"] == "never" and answer["latest"] is None and answer["dismissed"] is None


async def test_after_the_app_was_updated_a_kept_release_is_judged_again(home, github):
    await checker(home, github).check_now()                         # 0.4.0 seen
    check = UpdateCheck(home, "live", on=True, installed=False, current="0.4.0")
    assert check.answer()["check"] == "newest" and check.answer()["latest"] is None


async def test_fake_and_none_write_nothing(home):
    for source in ("fake", "none"):
        check = UpdateCheck(home, source, on=True, installed=False)
        if source == "fake":
            await check.check_now()
            assert check.answer()["check"] == "available" and check.answer()["latest"]["version"] == "9.9.9"
            assert check.answer()["next_at"] is None                 # no timer: nothing asked by itself
            assert check.dismiss("9.9.9") and check.answer()["dismissed"] == "9.9.9"
    assert not (home / "update-check.json").exists()


# ---------------------------------------------------------------- once a day

async def test_the_timer_asks_a_minute_after_the_start_then_once_a_day(home, github, monkeypatch):
    monkeypatch.setattr(updates, "FIRST_DELAY_SECONDS", 0.2)
    check = checker(home, github)
    check.start()
    try:
        await asyncio.sleep(0.1)
        assert github.asked == []                                    # not at once
        for _ in range(50):
            if github.asked:
                break
            await asyncio.sleep(0.05)
        await asyncio.sleep(0.3)
        assert len(github.asked) == 1 and check.answer()["check"] == "available"
    finally:
        await check.stop()
    # A new start within the day asks nothing: the next question is a day after the last.
    again = checker(home, github)
    again.start()
    try:
        await asyncio.sleep(0.6)
        assert len(github.asked) == 1
    finally:
        await again.stop()


async def test_the_timer_asks_nothing_while_the_setting_is_off_nor_with_fake_or_none(home, github, monkeypatch):
    monkeypatch.setattr(updates, "FIRST_DELAY_SECONDS", 0.1)
    off = checker(home, github, on=False)
    assert off.answer()["check"] == "off" and off.answer()["next_at"] is None
    fake = UpdateCheck(home, "fake", on=True, installed=False)
    none = UpdateCheck(home, "none", on=True, installed=False)
    for check in (off, fake, none):
        check.start()
    try:
        await asyncio.sleep(0.5)
        assert github.asked == []
        assert fake.answer()["check"] == "never" and none.answer()["check"] == "never"
        # Switched on: the timer wakes and asks.
        off.set_on(True)
        for _ in range(40):
            if github.asked:
                break
            await asyncio.sleep(0.05)
        assert len(github.asked) == 1
    finally:
        for check in (off, fake, none):
            await check.stop()


# ---------------------------------------------------------------- the routes

async def live_engine(start, github):
    client = await start(source="live")
    client.engine.updates.api = github.url
    return client


async def test_the_update_routes_follow_the_panels_rules(start, github):
    client = await live_engine(start, github)
    assert (await client.get("/api/update")).status == 403                     # no X-MAATS-Page
    assert (await client.post("/api/update/check", json={}, headers={"X-MAATS-Page": "1"})).status == 403
    foreign = {"X-MAATS-Page": "1", "Origin": "https://evil.example"}
    assert (await client.post("/api/update/check", json={}, headers=foreign)).status == 403
    reply = await client.post("/api/update/check", data="x", headers=page(client))
    assert reply.status == 415 and "error" in await reply.json()
    assert (await client.post("/api/update/dismiss", data="{}", headers=page(client))).status == 415
    assert github.asked == []
    reply = await client.get("/api/update", headers=page(client, write=False))
    assert reply.status == 200 and (await reply.json())["check"] == "never"


async def test_check_now_asks_at_once_and_at_most_once_a_minute(start, github):
    client = await live_engine(start, github)
    reply = await client.post("/api/update/check", json={}, headers=page(client))
    answer = await reply.json()
    assert reply.status == 200 and answer["check"] == "available" and answer["latest"]["version"] == "0.4.0"
    # While a question is on its way, what was found stays (the line does not blink).
    engine = client.engine
    engine.updates._busy = True
    assert engine.updates.answer()["check"] == "checking" and engine.updates.answer()["latest"]["version"] == "0.4.0"
    engine.updates._busy = False
    reply = await client.post("/api/update/check", json={}, headers=page(client))
    assert reply.status == 429
    said = (await reply.json())["error"]
    assert said.startswith("Checked a moment ago. Try again in ") and said.endswith(" s.")
    assert len(github.asked) == 1
    # The state carries it too.
    state = await (await client.get("/api/state")).json()
    assert state["update"]["check"] == "available"


async def test_check_now_works_while_the_setting_is_off(start, github):
    client = await live_engine(start, github)
    reply = await client.put("/api/settings", json={"check_updates": False})
    assert reply.status == 200 and (await reply.json())["check_updates"] is False
    answer = await (await client.get("/api/update", headers=page(client, write=False))).json()
    assert answer["on"] is False and answer["check"] == "off"
    answer = await (await client.post("/api/update/check", json={}, headers=page(client))).json()
    assert answer["check"] == "available" and answer["on"] is False   # pressing it is the user asking
    assert (await client.put("/api/settings", json={"check_updates": "yes"})).status == 400


async def test_later_hides_that_version_only(start, github):
    client = await live_engine(start, github)
    assert (await client.post("/api/update/dismiss", json={"version": "0.4.0"}, headers=page(client))).status == 400
    await client.post("/api/update/check", json={}, headers=page(client))
    for wrong in ({"version": "0.2.9"}, {"version": "9.9.9"}, {"version": 3}, {}, {"version": "0.4.0", "x": 1}):
        reply = await client.post("/api/update/dismiss", json=wrong, headers=page(client))
        assert reply.status == 400 and (await reply.json())["error"] == updates.SAID_NOTHING_NEWER
    reply = await client.post("/api/update/dismiss", json={"version": "0.4.0"}, headers=page(client))
    assert reply.status == 200 and (await reply.json())["dismissed"] == "0.4.0"
    kept = json.loads((client.engine.home / "update-check.json").read_text(encoding="utf-8"))
    assert kept["dismissed"] == "0.4.0"


async def test_whats_new_opens_only_the_releases_page_the_engine_holds(start, github):
    client = await live_engine(start, github)
    opened = []
    client.engine.open_in_browser = opened.append
    reply = await client.post("/api/open", json={"link": "release"})
    assert reply.status == 404 and opened == []                               # nothing seen yet
    await client.post("/api/update/check", json={}, headers=page(client))
    assert (await client.post("/api/open", json={"link": "release"})).status == 204
    assert opened == [f"{PROJECT_URL}/releases/tag/v0.4.0"]
    assert opened[0].startswith("https://github.com/PastFumbler/MAATS/releases/")


async def test_with_source_none_nothing_is_asked_and_fake_makes_9_9_9_up(start, github):
    client = await start(source="none")
    reply = await client.post("/api/update/check", json={}, headers=page(client))
    assert reply.status == 409 and (await reply.json())["error"] == "Nothing is asked with --source none."
    client = await start(source="fake")
    client.engine.updates.api = github.url                                    # never used by the fake
    answer = await (await client.post("/api/update/check", json={}, headers=page(client))).json()
    assert answer["check"] == "available" and answer["latest"]["version"] == "9.9.9"
    assert github.asked == [] and not (client.engine.home / "update-check.json").exists()


async def test_the_windows_hear_of_it_at_once(start, github):
    client = await live_engine(start, github)
    ws = await open_ws(client)
    first = await next_message(ws, "update")
    assert first["check"] == "never"
    await client.post("/api/update/check", json={}, headers=page(client))
    seen = []
    async with asyncio.timeout(5):
        while not seen or seen[-1]["check"] != "available":
            seen.append(await next_message(ws, "update"))
    assert seen[-1]["latest"]["version"] == "0.4.0"
    await ws.close()


async def test_an_installed_copy_says_where_it_is_and_a_developer_copy_does_not(home, monkeypatch, tmp_path):
    local = tmp_path / "Local"
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    installed = UpdateCheck(home, "live", on=True, installed=True, folder=local / "Programs" / "Planeteer-MAATS")
    assert installed.answer()["installed"] is True
    assert installed.answer()["folder"] == "%LOCALAPPDATA%\\Programs\\Planeteer-MAATS"
    developer = UpdateCheck(home, "live", on=True, installed=False, folder=local / "anything")
    assert developer.answer()["installed"] is False and developer.answer()["folder"] is None


# ---------------------------------------------------------------- the page's icon

async def test_the_page_icon_is_the_apps_icon_or_nothing(start, monkeypatch, tmp_path):
    client = await start(signed_in=False)
    monkeypatch.setattr(app_module, "icon_path", lambda: None)
    reply = await client.get("/favicon.ico")
    assert reply.status == 204
    icon = tmp_path / "planeteer.ico"
    icon.write_bytes(b"\0\0\1\0made-up")
    monkeypatch.setattr(app_module, "icon_path", lambda: icon)
    reply = await client.get("/favicon.ico")                                  # no cookie needed for the icon
    assert reply.status == 200 and reply.headers["Content-Type"] == "image/x-icon"
    assert await reply.read() == b"\0\0\1\0made-up"
    # Nothing else is let in without the cookie.
    assert (await client.get("/api/state")).status == 401
    assert (await client.get(f"/?token={TOKEN}")).status in (200, 404)
