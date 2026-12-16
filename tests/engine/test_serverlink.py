"""The link to the user's own MAATS server (engine/serverlink.py), against the stand-in of the M1 contract on
127.0.0.1: the states, the health check's backoff and the two-good-checks rule, refused keys, limits and
pauses, no redirect followed, the key only in its header and only to the pass's host, index.json read
strictly. Every address and key is made up; nothing leaves this PC (tests/engine/conftest.py)."""

import json
import sys
from pathlib import Path

import pytest

from engine import serverlink
from engine.serverlink import (LIMITED, OFF, OLD, ONLINE, REFUSED, UNREACHABLE, IndexProblem, LinkDown,
                               ServerLink, TooNew, read_index)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "helpers"))
from standin_server import ADDRESS, KEY, OTHER_KEY, PASS, StandIn, index_bytes  # noqa: E402


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
async def standin(aiohttp_server):
    made = StandIn()
    made.server = await aiohttp_server(made.app())
    made.base = str(made.server.make_url("")).rstrip("/")
    return made


@pytest.fixture
async def link(standin):
    clock = Clock()
    made = ServerLink(monotonic=clock)
    made.clock = clock
    made.base_override = standin.base
    made.configure(PASS, True)
    yield made
    await made.stop()


async def test_a_good_key_brings_the_maps_online(link, standin):
    changes = []
    link.on_change = lambda: changes.append(link.state)
    assert link.state == "checking" and link.wanted
    await link.check_now()
    assert link.state == ONLINE and changes == [ONLINE]
    assert link.said == "Your server: maps online"
    street, satellite = link.map("street"), link.map("satellite")
    assert (street.maxzoom, street.build, street.ext, street.tile_size) == (13, "20261215", "mvt", 512)
    assert (satellite.maxzoom, satellite.ext) == (10, "webp")
    assert street.credit == "© OpenStreetMap contributors, Protomaps"
    assert street.link == "https://www.openstreetmap.org/copyright"
    # The key went only in the Authorization header, only to the stand-in, and only index.json was asked.
    assert standin.asked == [("/maps/v1/index.json", f"Bearer {KEY}")]
    answer = await link.get_tile("/maps/v1/street/3/4/2.mvt", "application/vnd.mapbox-vector-tile")
    assert answer.status == 200 and answer.body.startswith(b"\x1f\x8b")
    assert answer.headers["Content-Encoding"] == "gzip" and answer.headers["X-Map-Build"] == "20261215"
    assert all(KEY not in path for path, _ in standin.asked)


async def test_a_refused_key_stops_every_request(link, standin):
    standin.key = OTHER_KEY
    await link.check_now()
    assert link.state == REFUSED and link.map("street") is None
    assert "refused this PC's key" in link.said
    asked = len(standin.asked)
    await link.check_now()
    with pytest.raises(LinkDown):
        await link.get_tile("/maps/v1/street/0/0/0.mvt", "x")
    assert len(standin.asked) == asked                      # not asked again until the pass changes


async def test_not_reachable_backs_off_and_comes_back_only_after_two_good_checks(link, standin):
    standin.mode = "500"
    waits = []
    for _ in range(5):
        await link.check_now()
        waits.append(link._next_check - link.clock.now)
        link.clock.now = link._next_check
    assert link.state == UNREACHABLE and waits == [30.0, 60.0, 120.0, 300.0, 300.0]
    assert link.said == "Your server is not reachable: the maps on this PC are used."
    standin.mode = None
    await link.check_now()                                  # one good check: not yet
    assert link.state == UNREACHABLE and link.said == "Your server answers again: its maps come back in a moment."
    assert link.map("street") is None
    link.clock.now += 10
    await link.check_now()                                  # too soon after the first
    assert link.state == UNREACHABLE
    link.clock.now += 25
    await link.check_now()                                  # 35 s after the first: back
    assert link.state == ONLINE and link.map("street") is not None
    assert link._next_check - link.clock.now == 300.0       # then every 5 minutes


async def test_failed_tiles_take_the_server_as_not_reachable(link, standin):
    await link.check_now()
    for _ in range(7):
        link.tile_failed()
    assert link.state == ONLINE
    link.clock.now += 31                                    # the old failures fall out of the window
    for _ in range(7):
        link.tile_failed()
    assert link.state == ONLINE
    link.tile_failed()
    assert link.state == UNREACHABLE and link._next_check - link.clock.now == 30.0


@pytest.mark.parametrize("mode", ["drop", "redirect", "slow"])
async def test_a_dropped_redirected_or_too_slow_server_is_not_reachable(link, standin, mode, monkeypatch):
    monkeypatch.setattr(serverlink, "REQUEST_SECONDS", 0.5)
    standin.mode = mode
    standin.slow = 2.0 if mode == "slow" else 0.0
    await link.check_now()
    assert link.state == UNREACHABLE
    # A redirect is never followed; a dropped connection is tried once more by the web library itself.
    assert len(standin.asked) == (2 if mode == "drop" else 1)


async def test_the_daily_allowance_and_the_rate_limit(link, standin):
    await link.check_now()
    standin.tile_mode, standin.why, standin.retry_after = "429", "rate", "3"
    answer = await link.get_tile("/maps/v1/street/0/0/0.mvt", "x")
    assert answer.status == 429
    link.slow_down("rate", answer.headers["Retry-After"])
    asked = len(standin.asked)
    with pytest.raises(LinkDown) as paused:
        await link.get_tile("/maps/v1/street/0/0/0.mvt", "x")
    assert paused.value.retry == 3.0 and len(standin.asked) == asked and link.state == ONLINE
    link.clock.now += 3.5
    standin.tile_mode = None
    assert (await link.get_tile("/maps/v1/street/0/0/0.mvt", "x")).status == 200
    # The daily allowance: no server maps until it renews; no request before Retry-After.
    standin.mode, standin.why, standin.retry_after = "429", "daily", "7200"
    link.clock.now += 400
    await link.check_now()
    assert link.state == LIMITED and link.map("street") is None and "until tomorrow" in link.said
    asked = len(standin.asked)
    link.clock.now += 3600
    await link.check_now()
    assert len(standin.asked) == asked
    standin.mode = None
    link.clock.now += 3601
    await link.check_now()
    assert link.state == ONLINE


async def test_a_newer_server_is_left_alone(link, standin):
    standin.api = 2
    await link.check_now()
    assert link.state == OLD and "update Planeteer - MAATS" in link.said
    asked = len(standin.asked)
    await link.check_now()
    assert len(standin.asked) == asked


async def test_a_new_pass_starts_over_and_the_old_key_never_goes_to_the_new_host(link, standin):
    await link.check_now()
    assert link.index is not None
    link.configure(f"maats-pass:other.example.org:{OTHER_KEY}", True)
    assert link.index is None and link.state == "checking" and link.address == "other.example.org"
    standin.key = OTHER_KEY
    await link.check_now()
    assert standin.asked[-1] == ("/maps/v1/index.json", f"Bearer {OTHER_KEY}")
    link.configure(None, True)
    assert link.state == OFF and not link.wanted
    with pytest.raises(LinkDown):
        await link.get_tile("/maps/v1/street/0/0/0.mvt", "x")
    link.configure(PASS, False)                             # the switch off: nothing asked
    assert link.state == OFF and not link.wanted


async def test_nothing_is_asked_with_source_none(standin):
    link = ServerLink(enabled=False)
    link.base_override = standin.base
    link.configure(PASS, True)
    await link.check_now()
    assert link.state == OFF and standin.asked == []


async def test_only_https_to_a_name_and_no_real_server_in_the_tests(monkeypatch):
    # The tests' guard (conftest): only 127.0.0.1.
    assert not serverlink.url_allowed(f"https://{ADDRESS}/maps/v1/index.json")
    assert serverlink.url_allowed("http://127.0.0.1:4300/maps/v1/index.json")
    monkeypatch.setattr(serverlink, "ONLY_HOSTS", None)
    assert serverlink.url_allowed(f"https://{ADDRESS}/maps/v1/index.json")
    for refused in (f"http://{ADDRESS}/x", f"https://ada:pw@{ADDRESS}/x", "ftp://127.0.0.1/x", "https:///x"):
        assert not serverlink.url_allowed(refused), refused


async def test_without_a_stand_in_the_guard_stops_the_request_before_it_is_made():
    link = ServerLink()
    link.configure(PASS, True)
    await link.check_now()                                  # https://maps.example.org: refused, never asked
    assert link.state == UNREACHABLE and list(link.requests) == ["/maps/v1/index.json"]
    await link.stop()


def test_index_json_is_read_strictly():
    standin = StandIn()
    index = read_index(index_bytes(standin))
    assert set(index.maps) == {"street", "satellite"} and index.per_second == 40 and index.at_once == 6
    standin.satellite_ready = False
    index = read_index(index_bytes(standin))
    satellite = index.maps["satellite"]
    assert (satellite.ready, satellite.why, satellite.maxzoom, satellite.build) == (False, "licence-check", None, None)
    good = standin.index()

    def changed(**change):
        data = json.loads(json.dumps(good))
        data["maps"][0].update(change)
        return json.dumps(data).encode()

    for body in (b"not json", b"[]", b'{"api": "1"}', changed(path="https://elsewhere.example/{z}/{x}/{y}.mvt"),
                 changed(path="/maps/v1/street/{z}/{x}/{y}.png"), changed(kind="satellite"),
                 changed(maxzoom=None), changed(build="no spaces allowed")):
        with pytest.raises(IndexProblem):
            read_index(body)
    with pytest.raises(TooNew):
        read_index(json.dumps({**good, "api": 2}).encode())
    # An unknown map is left out; a server's words are cut to plain text; a link must be https.
    data = json.loads(json.dumps(good))
    data["maps"].append({"id": "terrain", "kind": "terrain"})
    data["maps"][0]["credit"] = "<b>OSM</b>\n" + "x" * 500
    data["maps"][0]["link"] = "javascript:alert(1)"
    data["limits"]["per_second"] = 4000                    # never faster than this app's own pace
    index = read_index(json.dumps(data).encode())
    assert set(index.maps) == {"street", "satellite"}
    assert index.maps["street"].credit.startswith("b OSM /b x") and len(index.maps["street"].credit) == 200
    assert index.maps["street"].link == "" and index.per_second == 40


async def test_an_index_that_comes_in_two_pieces_is_read_whole_by_the_link_and_the_key_test(link, standin):
    from engine import keytest
    standin.in_pieces = True
    await link.check_now()
    assert link.state == ONLINE
    result, said = await keytest.ask_maats_server(ADDRESS, KEY, base=standin.base)
    assert result == keytest.ACCEPTED and said.startswith("Your server accepted this key."), said


async def test_tiles_that_disagree_with_the_index_never_make_one_check_per_tile(link, standin):
    await link.check_now()
    asked = len(standin.asked)
    await link.recheck()                                    # the first: at once
    assert len(standin.asked) == asked + 1
    for _ in range(20):                                     # then none within 30 s: the next check moves instead
        link.clock.now += 1
        await link.recheck()
    assert len(standin.asked) == asked + 1
    assert link._next_check == 1000.0 + serverlink.RECHECK_LEAST
    link.clock.now = 1000.0 + serverlink.RECHECK_LEAST
    await link.recheck()
    assert len(standin.asked) == asked + 2


async def test_the_same_pass_let_in_again_starts_the_link_over(link, standin):
    standin.key = OTHER_KEY
    await link.check_now()
    assert link.state == REFUSED
    assert link.configure(PASS, True) is False              # the same pass: nothing changed for configure
    standin.key = KEY                                       # the owner let this PC in again
    link.start_over()
    assert link.state == "checking" and link._next_check == 0.0
    await link.check_now()
    assert link.state == ONLINE
    standin.api = 2
    await link.check_now()
    assert link.state == OLD
    standin.api = 1                                         # the server is back to the api this app knows
    link.start_over()
    await link.check_now()
    assert link.state == ONLINE


async def test_never_more_requests_at_once_than_the_server_allows_and_only_a_short_list_kept():
    on_the_way, most = 0, 0

    async def fetch(path, headers):
        nonlocal on_the_way, most
        on_the_way += 1
        most = max(most, on_the_way)
        await __import__("asyncio").sleep(0.01)
        on_the_way -= 1
        if path == serverlink.INDEX_PATH:
            data = json.loads(index_bytes(StandIn()))
            data["limits"]["at_once"] = 2
            return 200, {"Content-Type": "application/json"}, json.dumps(data).encode()
        return 200, {"Content-Type": "image/webp"}, b"RIFF\x04\x00\x00\x00WEBP"

    import asyncio
    link = ServerLink(fetch=fetch)
    link.configure(PASS, True)
    await link.check_now()
    assert link.state == ONLINE
    answers = await asyncio.gather(*(link.get_tile(f"/maps/v1/satellite/9/{x}/1.webp", "image/webp")
                                     for x in range(250)))
    assert all(answer.status == 200 for answer in answers)
    assert most == 2                                        # the server's figure, lower than the app's 6
    assert len(link.requests) == 200                        # the last paths only (the tests), never a long record
    await link.stop()
