"""Government travel advice: the three readers, the store's pacing and kept
files, the alerts and the routes (docs/ARCHITECTURE.md, "Travel advice").

No network: the State Department's, Canada's and GOV.UK's services are
played by a stand-in server on 127.0.0.1. Every advisory below is made up,
small and in the shape of the real answers; no real list or page is copied
here.
"""

import asyncio
import json
from datetime import datetime, timezone

import pytest
from aiohttp import web

from engine import user_agent
from engine.advisories import (LIVE_IDS, TOP, AdvisoriesStore, ForeignOffice, GlobalAffairsCanada, StateDepartment,
                               make_advisories)
from engine.advisories import canada, uk, us
from engine.advisories.base import FIRST_RETRY, PARTS_MOST
from engine.advisories.codes import FIPS, ISO3, UK_SLUGS, canada_key, uk_keys, us_key, us_page
from engine.advisories.store import ALERT_LIST_SECONDS, CACHE_FORMAT
from engine.cameras.base import SourceError
from engine.destination import country_name
from engine.news.fetch import Fetcher
from engine.protocol import advisory_view_problem

from conftest import layers, next_message, open_ws

NOW = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc).timestamp()
HOUR = 3600.0
LOCAL = ("127.0.0.1",)
PAGE = "https://travel.state.gov/content/tsg_aem/us/en/home/international-travel/travel-advisories/destination.{}.html"
US_WORDS = {1: "Exercise Normal Precautions", 2: "Exercise Increased Caution", 3: "Reconsider Travel",
            4: "Do Not Travel"}
CA_WORDS = {0: "Exercise normal security precautions", 1: "Exercise a high degree of caution",
            2: "Avoid non-essential travel", 3: "Avoid all travel"}


# ------------------------------------------------------------- made-up answers

def advisory(name, level, iso3, fips="XX", updated="2026-11-30T19:00:00-05:00", link=None):
    return {"Title": f"{name} - Level {level}: {US_WORDS[level]}", "Link": link or PAGE.format(iso3),
            "Category": [fips], "Summary": "<p>Made-up text.</p>", "id": link or PAGE.format(iso3),
            "Published": updated, "Updated": updated}


def us_body(*entries) -> bytes:
    return json.dumps(list(entries)).encode()


def advice(code, name, state, slug=None, when=1796155603, regional=0, note="Editorial change"):
    return code, {"country-iso": code, "country-eng": name, "advisory-state": state,
                  "date-published": {"timestamp": when, "date": "2026-12-01 15:06:43"},
                  "has-advisory-warning": int(state == 3), "has-regional-advisory": regional, "has-content": 1,
                  "recent-updates-type": "Editorial change",
                  "eng": {"name": name, "url-slug": slug or name.lower().replace(" ", "-"),
                          "advisory-text": CA_WORDS.get(state, "Made-up words") + (" (with regional advisories)" if regional else ""),
                          "recent-updates": note},
                  "fra": {"name": name, "url-slug": "x", "advisory-text": "x", "recent-updates": "x"}}


def ca_body(*entries) -> bytes:
    return json.dumps({"metadata": {"generated": {"timestamp": 1796760016, "date": "2026-12-08 15:00:16"}},
                       "data": dict(entries)}).encode()


US_FIRST = us_body(advisory("Testland Republic", 2, "fra", "FR"), advisory("Mexico Travel Advisory", 2, "mex", "MX"),
                   advisory("Egypt", 3, "egy", "EG"))
CA_FIRST = ca_body(advice("FR", "France", 1), advice("EG", "Egypt", 2, regional=1), advice("MX", "Mexico", 1))


# ------------------------------------------------------------------ stand-in

class StandIn:
    """The two services: `files` maps a path to its bytes. A path in `tagged` sends an ETag and answers 304
    to it (Canada's does; the State Department's does not)."""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.status: dict[str, int] = {}
        self.headers: dict[str, dict] = {}
        self.tagged = {"/ca"}
        self.seen: list[web.Request] = []
        self.busy = 0
        self.overlapped = False

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        self.busy += 1
        self.overlapped = self.overlapped or self.busy > 1
        try:
            await asyncio.sleep(0.01)
            if request.path in self.status:
                return web.Response(status=self.status[request.path], headers=self.headers.get(request.path, {}))
            body = self.files.get(request.path)
            if body is None:
                return web.Response(status=404)
            if request.path not in self.tagged:
                return web.Response(body=body, headers={"Cache-Control": "no-cache"})
            tag = f'"{abs(hash(body)) % 10 ** 12}"'
            if request.headers.get("If-None-Match") == tag:
                return web.Response(status=304)
            return web.Response(body=body, headers={"ETag": tag, "Last-Modified": "Tue, 08 Dec 2026 20:00:16 GMT"})
        finally:
            self.busy -= 1

    def paths(self) -> list[str]:
        return [request.path for request in self.seen]


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    stand_in.files.update({"/us": US_FIRST, "/ca": CA_FIRST})
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


def live_sources(service):
    state, gac = StateDepartment(), GlobalAffairsCanada()
    state.url, gac.url = f"{service.base}/us", f"{service.base}/ca"
    state.hosts = gac.hosts = LOCAL
    return [state, gac]


async def wait_for(check, timeout=5.0):
    async with asyncio.timeout(timeout):
        while not check():
            await asyncio.sleep(0.01)


# ------------------------------------------------------------------ the codes

def test_the_country_keys():
    assert len(ISO3) == 253 and len(set(ISO3.values())) == 250          # ISO 3166-1, and the Department's own four
    assert us_key(PAGE.format("irn"), "IR") == "IR" and us_key(PAGE.format("irl"), "EI") == "IE"
    assert us_key(PAGE.format("ukr"), "UP") == "UA" and us_key(PAGE.format("xks"), "KV") == "XK"
    assert us_key(PAGE.format("xgz"), "IS") == us_key(PAGE.format("xwb"), "IS") == "PS"
    assert us_key("https://travel.state.gov/x/tonga-travel-advisory.html", "TN") == "TO"
    assert us_key("https://travel.state.gov/x/french-west-indies-travel-advisory.html", "A3") is None
    assert us_key(PAGE.format("zzz"), "ZZ") is None and us_key(None, None) is None
    assert [canada_key(code) for code in ("FR", "PT-20", "IC", "fr", "FRA", 3, "PT-ABCD")] == [
        "FR", "PT", "ES", None, None, None, None]


# ------------------------------------------------------------------ the readers

def test_the_state_department_reader():
    later = "2026-12-05T19:00:00-05:00"
    columns, unplaced = us.read_advisories(us_body(
        advisory("Testland Republic", 2, "fra", "FR"),
        advisory("Mexico Travel Advisory", 2, "mex", "MX"),
        advisory("Gaza", 4, "xgz", "IS"), advisory("The West Bank", 3, "xwb", "IS"),
        advisory("Tonga", 1, "ton", "TN"), advisory("Tonga", 1, "", "TN", updated=later,
                                                     link="https://travel.state.gov/x/tonga-travel-advisory.html"),
        advisory("French West Indies", 1, "", "A3", link="https://travel.state.gov/x/fwi-travel-advisory.html"),
        {"Title": "Nowhere - Level 9: Run", "Link": PAGE.format("nor")}, "nonsense",
    ))
    assert set(columns) == {"FR", "MX", "PS", "TO"} and unplaced == 3
    france = columns["FR"]
    assert france["level"] == 2 and france["words"] == "Level 2: Exercise Increased Caution"
    assert france["name"] == "Testland Republic" and france["link"] == PAGE.format("fra")
    assert france["changed"] == datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc).timestamp()
    assert france["parts"] == [] and france["regional"] is False
    assert columns["MX"]["name"] == "Mexico"                                    # "Travel Advisory" left out
    palestine = columns["PS"]                                                   # the highest of the two, both listed
    assert palestine["level"] == 4 and palestine["link"] == PAGE.format("xgz")
    assert palestine["parts"] == [["Gaza", 4, "Level 4: Do Not Travel"], ["The West Bank", 3, "Level 3: Reconsider Travel"]]
    assert columns["TO"]["changed"] == datetime(2026, 12, 6, 0, 0, tzinfo=timezone.utc).timestamp()   # the newer page
    for body in (b"not json", b"[]", b'{"a": 1}', us_body({"Title": "x"})):
        with pytest.raises(SourceError):
            us.read_advisories(body)


def test_a_page_elsewhere_and_odd_text_are_not_kept():
    odd = advisory("<b>Testland</b>‮" + "x" * 100, 1, "deu", "GM",
                   link="https://elsewhere.example/destination.deu.html")
    column = us.read_advisories(us_body(odd))[0]["DE"]
    assert column["link"] is None and "<" not in column["name"] and "‮" not in column["name"]
    assert len(column["name"]) <= 80


def test_the_canada_reader():
    columns, unplaced = canada.read_advice(ca_body(
        advice("FR", "France", 1), advice("EG", "Egypt", 2, regional=1),
        advice("PT", "Portugal", 0), advice("PT-20", "Azores", 0, when=1796200000),
        advice("ES", "Spain", 1), advice("IC", "Canary Islands", 0),
        advice("YE", "Yemen", 3), advice("ZZ", "Nowhere", 7), advice("DE", "Germany", 0, slug="../evil"),
        ("??", "nonsense"),
    ))
    assert set(columns) == {"FR", "EG", "PT", "ES", "YE", "DE"} and unplaced == 2
    assert columns["YE"]["level"] == TOP and columns["YE"]["words"] == "Avoid all travel"
    assert columns["EG"]["level"] == 3 and columns["EG"]["regional"] is True
    assert columns["EG"]["words"] == "Avoid non-essential travel (with regional advisories)"
    assert columns["FR"]["link"] == "https://travel.gc.ca/destinations/france" and columns["FR"]["note"] == "Editorial change"
    assert columns["DE"]["link"] is None                                         # a slug that is no slug
    assert columns["PT"]["name"] == "Portugal" and columns["PT"]["changed"] == 1796200000
    assert columns["PT"]["parts"] == [["Azores", 1, CA_WORDS[0]], ["Portugal", 1, CA_WORDS[0]]] or \
        columns["PT"]["parts"] == [["Portugal", 1, CA_WORDS[0]], ["Azores", 1, CA_WORDS[0]]]
    assert [part[0] for part in columns["ES"]["parts"]] == ["Spain", "Canary Islands"]
    for body in (b"<html>", b"{}", b'{"data": []}', ca_body(("ZZ", {"advisory-state": 1}))):
        with pytest.raises(SourceError):
            canada.read_advice(body)


# ------------------------------------------------------------------ the store

async def test_nothing_is_asked_while_the_layer_is_off(service, fetcher, tmp_path):
    store = AdvisoriesStore(live_sources(service), folder=tmp_path / "advisories", fetcher=fetcher, clock=Clock())
    await asyncio.sleep(0.1)
    assert service.seen == [] and store.listing() == {"on": False, "rev": 0, "govs": [], "rows": [], "alerts": []}
    assert [entry["state"] for entry in store.status()] == ["off", "off"]
    await store.start()
    try:
        await wait_for(lambda: all(source.fetched for source in store.sources))
        assert sorted(service.paths()) == ["/ca", "/us"] and not service.overlapped      # one at a time
        assert [entry["state"] for entry in store.status()] == ["live", "live"]
    finally:
        await store.stop()
    await asyncio.sleep(0.1)
    assert len(service.seen) == 2 and store.listing()["rows"] == []
    assert all(request.headers["User-Agent"] == user_agent() for request in service.seen)
    assert all(request.method == "GET" and not request.cookies for request in service.seen)
    assert all(request.headers.get("Accept") == "application/json" for request in service.seen)


async def test_the_rows_keep_each_government_apart(service, fetcher):
    store = AdvisoriesStore(live_sources(service), fetcher=fetcher, clock=Clock())
    store._task = object()                 # as if on, without the loop: the rounds are driven by hand
    try:
        for source in store.sources:
            await store._poll(source)
        listing = store.listing()
        assert [gov["id"] for gov in listing["govs"]] == ["us", "ca"]
        assert listing["govs"][0]["levels"] == list(US_WORDS.values()) and listing["govs"][1]["levels"] == list(CA_WORDS.values())
        rows = {row["key"]: row for row in listing["rows"]}
        assert [row["name"] for row in listing["rows"]] == ["Egypt", "France", "Mexico"]      # the app's names
        egypt = rows["EG"]
        assert set(egypt) == {"key", "name", "advice"} and set(egypt["advice"]) == {"us", "ca"}
        assert egypt["advice"]["us"] == {"level": 3, "words": "Level 3: Reconsider Travel",
                                         "changed": egypt["advice"]["us"]["changed"], "regional": False, "note": None,
                                         "parts": [], "whole": 3, "part": None, "page": True}
        assert egypt["advice"]["ca"]["level"] == 3 and egypt["advice"]["ca"]["regional"] is True
        # Nothing of the one government is ever mixed into the other's column, and no score of the app's own.
        text = json.dumps(listing)
        for made_up in ("score", "combined", "tension", "average", "defcon", "link"):
            assert made_up not in text.lower()
    finally:
        store._task = None


async def test_the_pacing_the_conditional_question_and_the_back_off(service, fetcher):
    clock = Clock()
    state, gac = live_sources(service)
    store = AdvisoriesStore([state, gac], fetcher=fetcher, clock=clock)
    assert state.period == gac.period == 6 * HOUR
    store._task = object()
    try:
        await store._poll(state)
        await store._poll(gac)
        assert state.due_at() == gac.due_at() == NOW + 6 * HOUR
        clock.now += 6 * HOUR
        await store._poll(gac)
        assert service.seen[-1].headers.get("If-None-Match")             # "only if changed": and it was not
        assert gac.entries and gac.failures == 0
        service.status["/us"] = 500
        pauses = []
        for _ in range(7):
            await store._poll(state)
            pauses.append(state.due_at() - clock.now)
        assert pauses == [FIRST_RETRY, 2 * FIRST_RETRY, 4 * FIRST_RETRY, 8 * FIRST_RETRY, 16 * FIRST_RETRY,
                          6 * HOUR, 6 * HOUR]
        assert store._state(state)[0] == "stale" and "trying again" in store._state(state)[1]
        assert len(store.listing()["rows"]) == 3                          # what was read stays on show
        del service.status["/us"]
        await store._poll(state)
        assert state.failures == 0 and state.due_at() == clock.now + 6 * HOUR
        service.status["/us"] = 429                                       # "slow down": as long as it asks
        service.headers["/us"] = {"Retry-After": "7200"}
        await store._poll(state)
        assert state.due_at() - clock.now == 7200
    finally:
        store._task = None


async def test_alerts_come_only_from_a_rise_between_two_answers(service, fetcher):
    clock = Clock()
    state, gac = live_sources(service)
    service.files["/us"] = us_body(advisory("Egypt", 4, "egy", "EG"), advisory("France", 2, "fra", "FR"))
    store = AdvisoriesStore([state, gac], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(state)                                          # the first answer: Egypt at 4 only fills
        assert store.listing()["alerts"] == []
        clock.now += 6 * HOUR
        service.files["/us"] = us_body(advisory("Egypt", 4, "egy", "EG"), advisory("France", 4, "fra", "FR"),
                                       advisory("Mexico", 4, "mex", "MX"))
        await store._poll(state)                                          # France rises; Mexico is new: no rise
        alerts = store.listing()["alerts"]
        assert len(alerts) == 1
        alert = alerts[0]
        assert alert[0] == f"a:us:FR:{int(clock.now)}0" and alert[1:3] == ["us", "FR"]
        assert alert[3] == "France: US travel advice is now Level 4: Do Not Travel"
        assert alert[4] == "US State Department" and alert[6] == clock.now
        clock.now += 6 * HOUR
        await store._poll(state)                                          # still at 4: no new alert
        assert store.listing()["alerts"] == [] and store.alerted == 1     # (and the first one is over 10 minutes old)
        service.files["/ca"] = ca_body(advice("FR", "France", 2))
        await store._poll(gac)
        clock.now += ALERT_LIST_SECONDS
        service.files["/ca"] = ca_body(advice("FR", "France", 3))         # Canada's own top: its own alert
        await store._poll(gac)
        assert [alert[1:4] for alert in store.listing()["alerts"]] == [
            ["ca", "FR", "France: Canada travel advice is now Avoid all travel"]]
    finally:
        store._task = None


async def test_the_kept_files(service, fetcher, tmp_path):
    folder = tmp_path / "advisories"
    clock = Clock()
    store = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    await store.start()
    try:
        await wait_for(lambda: (folder / "us-state.json").exists() and (folder / "ca-travel.json").exists())
    finally:
        await store.stop()
    kept = json.loads((folder / "ca-travel.json").read_text(encoding="utf-8"))
    assert kept["format"] == CACHE_FORMAT and kept["source"] == "ca-travel" and kept["answered"] == NOW and kept["etag"]
    assert set(kept["entries"]) == {"FR", "EG", "MX"} and "Summary" not in json.dumps(kept)
    # The next start: on show at once, and nobody is asked before the 6 hours are up.
    asked = len(service.seen)
    clock.now += HOUR
    later = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    await later.start()
    try:
        await asyncio.sleep(0.2)
        assert len(service.seen) == asked
        assert len(later.listing()["rows"]) == 3 and [entry["state"] for entry in later.status()] == ["live", "live"]
        assert later.status()[0]["age"] == HOUR
        assert [source.due_at() for source in later.sources] == [NOW + 6 * HOUR] * 2
        # The first answer of this run only fills, whatever the kept file held.
        service.files["/us"] = us_body(advisory("Egypt", 4, "egy", "EG"))
        later.sources[0].next_at = 0
        later.poke()
        await wait_for(lambda: len(service.seen) == asked + 1)
        await wait_for(lambda: later.sources[0].fetched)
        assert later.listing()["alerts"] == []
    finally:
        await later.stop()
    # A file that cannot be read is no file.
    for broken in ("not json", json.dumps({"format": 2}), json.dumps({"format": CACHE_FORMAT, "source": "us-state",
                                                                      "answered": NOW, "entries": {"EG": {"level": 9}}})):
        (folder / "us-state.json").write_text(broken, encoding="utf-8")
        fresh = AdvisoriesStore(live_sources(service)[:1], folder=folder, fetcher=fetcher, clock=clock)
        fresh._load(fresh.sources[0])
        assert fresh.sources[0].entries == {} and fresh.sources[0].due_at() == 0


async def test_a_kept_file_that_cannot_be_used_never_stops_the_start(service, fetcher, tmp_path):
    folder = tmp_path / "advisories"
    clock = Clock()
    store = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    await store.start()
    try:
        await wait_for(lambda: (folder / "us-state.json").exists() and (folder / "ca-travel.json").exists())
    finally:
        await store.stop()
    good = json.loads((folder / "us-state.json").read_text(encoding="utf-8"))
    deep = "[" * 200000 + "]" * 200000                              # json.loads: RecursionError
    not_a_list = json.loads(json.dumps(good))
    not_a_list["entries"]["EG"]["parts"] = 5                        # iterated: TypeError, before
    odd_types = json.loads(json.dumps(good))
    odd_types["entries"]["EG"].update(pieces=[1], regional="yes", changed="today", note=7)
    for broken in (f'{{"format": {CACHE_FORMAT}, "source": "us-state", "answered": {NOW}, "entries": {{"EG": {deep}}}}}',
                   json.dumps(not_a_list), json.dumps(odd_types)):
        (folder / "us-state.json").write_text(broken, encoding="utf-8")
        asked = len(service.seen)
        fresh = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
        await fresh.start()                                         # never raises
        try:
            assert fresh.running
            # The broken file is as no file: the source is asked afresh, in full (no validators).
            await wait_for(lambda: len(service.seen) > asked)
            assert service.seen[asked].path == "/us" and "If-None-Match" not in service.seen[asked].headers
            await wait_for(lambda: fresh.sources[0].fetched)
            assert {row["key"] for row in fresh.listing()["rows"]} == {"FR", "EG", "MX"}
        finally:
            await fresh.stop()


async def test_a_partly_broken_kept_file_is_asked_again_in_full(service, fetcher, tmp_path):
    folder = tmp_path / "advisories"
    clock = Clock()
    store = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    await store.start()
    try:
        await wait_for(lambda: (folder / "ca-travel.json").exists())
    finally:
        await store.stop()
    kept = json.loads((folder / "ca-travel.json").read_text(encoding="utf-8"))
    assert kept["etag"] and kept["modified"]
    # Every entry good: the validators come back, and nothing is asked before the 6 hours are up.
    whole = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    whole._load(whole.sources[1])
    assert whole.sources[1].validators["etag"] == kept["etag"] and whole.sources[1].due_at() == NOW + 6 * HOUR
    # One entry broken: the rest is shown, but asked again now, in full (a 304 would keep the hole).
    kept["entries"]["MX"]["level"] = 7
    (folder / "ca-travel.json").write_text(json.dumps(kept), encoding="utf-8")
    partly = AdvisoriesStore(live_sources(service), folder=folder, fetcher=fetcher, clock=clock)
    partly._load(partly.sources[1])
    source = partly.sources[1]
    assert set(source.entries) == {"FR", "EG"} and source.validators == {"etag": None, "modified": None}
    assert source.due_at() == 0
    asked = len(service.seen)
    await partly.start()
    try:
        await wait_for(lambda: source.fetched)
        question = [request for request in service.seen[asked:] if request.path == "/ca"][0]
        assert "If-None-Match" not in question.headers and "If-Modified-Since" not in question.headers
        assert set(source.entries) == {"FR", "EG", "MX"}
    finally:
        await partly.stop()


async def test_a_failing_start_leaves_the_layer_off_and_the_other_switches_go_ahead(start):
    client = await start(source="fake")

    async def broken():
        raise RuntimeError("made-up fault")
    client.engine.advisories.start = broken
    answer = await (await client.post("/api/layers", json={"advisories": True, "hazards": True})).json()
    assert answer["advisories"] is False and answer["hazards"] is True
    assert not client.engine.advisories.running
    assert (await (await client.get("/api/advisories")).json())["on"] is False


async def test_rises_are_told_per_part_never_by_the_highest_of_the_parts(service, fetcher):
    clock = Clock()
    state, gac = live_sources(service)
    palestine = country_name("PS")
    store = AdvisoriesStore([state, gac], fetcher=fetcher, clock=clock)
    store._task = object()

    async def answer(source, path, body):
        clock.now += 6 * HOUR
        service.files[path] = body
        await store._poll(source)
        return [alert[3] for alert in store.listing()["alerts"]]
    try:
        # Gaza at the top already, the West Bank below it: one row, Palestine, at 4.
        assert await answer(state, "/us", us_body(advisory("Gaza", 4, "xgz", "IS"),
                                                  advisory("The West Bank", 3, "xwb", "IS"))) == []
        # The West Bank rises: the row was at 4 already, but the part rose. Named with its country.
        assert await answer(state, "/us", us_body(advisory("Gaza", 4, "xgz", "IS"),
                                                  advisory("The West Bank", 4, "xwb", "IS"))) == [
            f"The West Bank ({palestine}): US travel advice is now Level 4: Do Not Travel"]
        # A part that leaves one answer and comes back at the top is no rise (it was not in the answer before).
        clock.now += ALERT_LIST_SECONDS
        assert await answer(state, "/us", us_body(advisory("The West Bank", 3, "xwb", "IS"))) == []
        assert await answer(state, "/us", us_body(advisory("Gaza", 4, "xgz", "IS"),
                                                  advisory("The West Bank", 3, "xwb", "IS"))) == []
        clock.now += ALERT_LIST_SECONDS
        # Canada: the Canary Islands (its own entry "IC") at the top, Spain below; then Spain rises.
        assert await answer(gac, "/ca", ca_body(advice("ES", "Spain", 0), advice("IC", "Canary Islands", 1))) == []
        assert await answer(gac, "/ca", ca_body(advice("ES", "Spain", 0), advice("IC", "Canary Islands", 3))) == [
            "Canary Islands (Spain): Canada travel advice is now Avoid all travel"]
        clock.now += ALERT_LIST_SECONDS
        assert await answer(gac, "/ca", ca_body(advice("ES", "Spain", 3), advice("IC", "Canary Islands", 3))) == [
            "Spain: Canada travel advice is now Avoid all travel"]
        alerts = store.listing()["alerts"]
        assert alerts[0][2] == "ES" and alerts[0][0].startswith("a:ca:ES:")
        row = next(row for row in store.listing()["rows"] if row["key"] == "ES")
        assert "pieces" not in row["advice"]["ca"]                    # kept in the engine, not sent
    finally:
        store._task = None


async def test_changes_while_the_layer_was_off_never_flash(service, fetcher):
    clock = Clock()
    store = AdvisoriesStore(live_sources(service), fetcher=fetcher, clock=clock)
    state = store.sources[0]
    await store.start()
    try:
        await wait_for(lambda: state.fetched)
    finally:
        await store.stop()
    # While off, Egypt rises. Back on: the first answer is a new baseline, and fills only.
    service.files["/us"] = us_body(advisory("Testland Republic", 2, "fra", "FR"), advisory("Egypt", 4, "egy", "EG"))
    state.next_at = 0.0
    await store.start()
    try:
        assert not state.fetched
        asked = state.requests
        await wait_for(lambda: state.requests > asked and state.fetched)
        assert store.listing()["alerts"] == [] and store.alerted == 0
        # A rise seen after that, between two answers of this run, flashes.
        service.files["/us"] = us_body(advisory("Testland Republic", 4, "fra", "FR"), advisory("Egypt", 4, "egy", "EG"))
        state.next_at = 0.0
        store.poke()
        await wait_for(lambda: store.alerted == 1)
        assert [alert[2] for alert in store.listing()["alerts"]] == ["FR"]
    finally:
        await store.stop()


def test_the_state_department_pages_codes_and_dates():
    slug = "https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/{}-travel-advisory.html"
    columns, unplaced = us.read_advisories(us_body(
        # An http address on the Department's site: the same page, kept as https.
        advisory("Iceland", 1, "", "IC", link="http://travel.state.gov/content/x/destination.isl.html"),
        # A page of the other shape: its `Category` code, its alone in this answer (FIPS "KE" is Kenya).
        advisory("Kenya", 3, "", "KE", link=slug.format("kenya")),
        # The other shape again, with a code two advisories carry: placed by its name instead.
        advisory("Peru", 2, "", "ZZ", link=slug.format("peru")),
        advisory("Chile", 1, "", "ZZ", link=slug.format("chile")),
        # A page elsewhere is no page (and not https upgraded); its code still places it.
        advisory("Japan", 1, "", "JA", link="http://travel.example/destination.jpn.html"),
        # Dates outside 1990 to 2100 are none.
        advisory("Norway", 1, "nor", "NO", updated="1912-04-15T00:00:00+00:00"),
        advisory("Laos", 2, "lao", "LA", updated="2200-01-01T00:00:00+00:00"),
    ))
    assert unplaced == 0
    assert set(columns) == {"IS", "KE", "PE", "CL", "JP", "NO", "LA"}
    assert columns["IS"]["link"] == "https://travel.state.gov/content/x/destination.isl.html"
    assert columns["KE"]["link"] == slug.format("kenya") and columns["KE"]["level"] == 3
    assert columns["JP"]["link"] is None
    assert columns["NO"]["changed"] is None and columns["LA"]["changed"] is None
    assert columns["IS"]["changed"] == datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc).timestamp()
    assert us_page("http://travel.state.gov/a.html") == "https://travel.state.gov/a.html"
    for wrong in ("https://travel.state.gov.example/a.html", "ftp://travel.state.gov/a", "https://user@travel.state.gov/",
                  "https://travel.state.gov:8443/a", "//travel.state.gov/a", None, 3, "x" * 500):
        assert us_page(wrong) is None
    # The full FIPS 10-4 table, with the Department's own letters where they differ.
    assert len(FIPS) > 250 and FIPS["EI"] == "IE" and FIPS["SZ"] == "CH" and FIPS["SR"] == "CH"
    assert FIPS["GZ"] == FIPS["WE"] == "PS" and FIPS["UP"] == "UA" and FIPS["TA"] == FIPS["TN"] == "TO"
    assert set(FIPS.values()) <= set(ISO3.values()) | {"XK"}
    # A code the answer shares is not trusted; the name is.
    assert us_key(slug.format("israel"), "IS", "Gaza", fips_alone=False) is None
    assert us_key(slug.format("israel"), "IS", "Israel", fips_alone=False) == "IL"


def test_make_advisories_and_the_view_setting(tmp_path):
    class News:
        fetcher = None
    assert [source.id for source in make_advisories("live", News(), tmp_path).sources] == list(LIVE_IDS)
    assert make_advisories("none", News(), tmp_path).sources == []
    # The three governments' columns, and the made-up list in the FAA's shape (notices, never a column).
    assert [(source.gov, source.notice) for source in make_advisories("fake", News(), tmp_path).sources] == [
        ("us", False), ("ca", False), ("uk", False), ("faa", True)]
    for good in ({}, {"sort": "name"}, {"sort": "ca", "min": {"us": 3}}, {"min": {"us": 2, "ca": 4}},
                 {"sort": "uk", "min": {"uk": 2}}, {"min": {"us": 4, "ca": 3, "uk": 4}}):
        assert advisory_view_problem(good) is None
    # Only the whole numbers 2 to 4: no 1 (it filters nothing: left out instead), no bools, no floats.
    for bad in ([], {"sort": "score"}, {"min": {"fr": 2}}, {"min": {"us": 5}}, {"min": {"us": True}}, {"min": []},
                {"order": "name"}, {"min": {"us": 1}}, {"min": {"ca": 3.0}}, {"min": {"us": 2.5}}, {"min": {"us": "3"}},
                {"min": {"ca": False}}, {"min": {"uk": 1}}, {"min": {"uk": 5}}, {"min": {"uk": 2.0}},
                {"min": {"uk": True}}, {"min": {"uk": "4"}}, {"min": {"uk": None}}, {"sort": "gb"}):
        assert advisory_view_problem(bad)


# ------------------------------------------------------------------ the routes

async def test_the_layer_the_route_and_the_message(start):
    client = await start(source="fake")
    state = await (await client.get("/api/state")).json()
    assert state["layers"] == layers() and list(state["layers"])[-1] == "advisories"
    assert state["settings"]["advisories_on"] is False and state["settings"]["advisory_view"] == {}
    entries = [entry for entry in state["sources"] if entry["kind"] == "advisories"]
    # (and the made-up notices for ships and planes, in the FAA's shape: test_advisory_notices.py)
    assert [entry["id"] for entry in entries] == ["fake-us-advice", "fake-ca-advice", "fake-uk-advice", "fake-notices"]
    assert all(entry["state"] == "off" for entry in entries)
    assert await (await client.get("/api/advisories")).json() == {"on": False, "rev": 0, "govs": [], "rows": [],
                                                                  "alerts": []}
    ws = await open_ws(client)
    assert await (await client.post("/api/layers", json={"advisories": True})).json() == layers(advisories=True)
    message = await next_message(ws, "advisories")
    # The three made-up governments answered (one at a time: the US-shaped rows may come first).
    while (len(message["rows"]) < 19 or sum("ca" in row["advice"] for row in message["rows"]) < 18
           or sum("uk" in row["advice"] for row in message["rows"]) < 19):
        message = await next_message(ws, "advisories", timeout=8)
    assert [gov["id"] for gov in message["govs"]] == ["us", "ca", "uk"] and message["alerts"] == []
    assert message["govs"][2]["levels"] == list(uk.LEVELS) and message["govs"][2]["name"] == "UK"
    russia = next(row for row in message["rows"] if row["key"] == "RU")
    assert russia["advice"]["us"]["level"] == 4 and russia["advice"]["ca"]["words"] == "Avoid all travel"
    assert russia["advice"]["uk"]["words"] == "Advises against all travel to the whole country"
    egypt = next(row for row in message["rows"] if row["key"] == "EG")["advice"]["uk"]
    assert egypt["level"] == 2 and egypt["regional"] is True and [part[0] for part in egypt["parts"]] == [
        "Made-up border area", "Made-up desert"]
    assert "ca" not in next(row for row in message["rows"] if row["key"] == "PS")["advice"]
    listing = await (await client.get("/api/advisories")).json()
    assert listing["on"] is True and listing["rows"] == message["rows"]
    await client.post("/api/layers", json={"advisories": False})
    message = await next_message(ws, "advisories")
    while message["rev"] != 0:
        message = await next_message(ws, "advisories")
    assert message == {"t": "advisories", "rev": 0, "govs": [], "rows": [], "alerts": []}
    await ws.close()


async def test_a_rise_is_an_alert(start):
    client = await start(source="fake")
    assert (await client.post("/api/test/advisories", json={"rise": True})).status == 409     # layer off
    await client.post("/api/layers", json={"advisories": True})
    await wait_for(lambda: client.engine.advisories.sources[0].fetched)
    ws = await open_ws(client)
    await next_message(ws, "advisories")
    risen = await (await client.post("/api/test/advisories", json={"rise": True})).json()
    assert risen == {"key": "EG", "gov": "us"}
    message = await next_message(ws, "advisories", timeout=8)
    assert [alert[1:4] for alert in message["alerts"]] == [["us", "EG", "Egypt: US travel advice is now Level 4: Do Not Travel"]]
    assert (await client.post("/api/test/advisories", json={"rise": "yes"})).status == 400
    await ws.close()


async def test_the_open_route_and_the_settings(start):
    client = await start(source="fake")
    assert (await client.post("/api/open", json={"advisory": "us:FR"})).status == 404          # layer off
    await client.post("/api/layers", json={"advisories": True})
    await wait_for(lambda: all(source.fetched for source in client.engine.advisories.sources))
    assert (await client.post("/api/open", json={"advisory": "us:FR"})).status == 204
    assert (await client.post("/api/open", json={"advisory": "ca:FR"})).status == 204
    assert (await client.post("/api/open", json={"advisory": "uk:FR"})).status == 204
    assert client.engine.advisories.opened == ["https://advice.example/us/fr", "https://advice.example/ca/fr",
                                               "https://advice.example/uk/fr"]
    for wrong in ("ca:PS", "us:ZZ", "gb:FR", "uk:ZZ", "https://elsewhere.example/", "us:fr", "uk:fr"):
        assert (await client.post("/api/open", json={"advisory": wrong})).status == 404
    assert (await client.post("/api/open", json={"advisory": 3})).status == 400
    for good in ({"advisories_on": True}, {"advisory_view": {"sort": "uk", "min": {"uk": 2}}},
                 {"advisory_view": {"sort": "us", "min": {"ca": 3}}}):
        assert (await client.put("/api/settings", json=good)).status == 200
    for bad in ({"advisories_on": "yes"}, {"advisory_view": {"sort": "danger"}}, {"advisory_view": None},
                {"advisory_view": {"min": {"uk": 2.0}}}):
        assert (await client.put("/api/settings", json=bad)).status == 400
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["advisories_on"] is True
    assert state["settings"]["advisory_view"] == {"sort": "us", "min": {"ca": 3}}


# ------------------------------------------------------------------ the UK (FCDO, GOV.UK's Content API)

def uk_child(slug, name, updated="2026-12-01T11:49:27Z", **extra):
    """One country of the made-up index, in the shape of GOV.UK's (no advice in it: only the date)."""
    return {"api_path": f"/api/content/foreign-travel-advice/{slug}", "base_path": f"/foreign-travel-advice/{slug}",
            "document_type": "travel_advice", "schema_name": "travel_advice", "title": f"{name} travel advice",
            "details": {"country": {"name": name, "slug": slug, "synonyms": []}, "change_description": "Made up."},
            "public_updated_at": updated, "withdrawn": False, **extra}


def uk_index(*children) -> bytes:
    return json.dumps({"base_path": "/foreign-travel-advice", "document_type": "travel_advice_index",
                       "details": {"max_cache_time": 10}, "links": {"children": list(children)}}).encode()


def areas(all_travel=(), essential=()) -> str:
    """A made-up "Warnings and insurance" part in the page's shape: its parts under their two headings."""
    body = ('<div role="note" class="application-notice help-notice"><p>Your travel insurance could be '
            'invalidated if you travel against advice.</p></div>')
    if all_travel:
        body += ('<h2 id="areas-where-fcdo-advises-against-travel">Areas where <abbr title="Foreign, Commonwealth '
                 '&amp; Development Office">FCDO</abbr> advises against travel</h2>')
        for name in all_travel:
            body += f'<h3 id="x">{name}</h3>\n<p><abbr title="x">FCDO</abbr> advises against all travel to {name}.</p>'
    if essential:
        body += ('<h2>Areas where <abbr title="x">FCDO</abbr> advises against all but essential travel</h2>'
                 '<p>FCDO advises against all but essential travel to:</p>')
        for name in essential:
            body += f"<h3>{name}:</h3><ul><li>A made-up district</li></ul>"
    return body + "<h2>Before you travel</h2><h3>Travel insurance</h3><p>No travel can be guaranteed safe.</p>"


def uk_page(slug, name, flags=(), warnings="", updated="2026-12-01T11:49:27Z", note="Made-up change.") -> bytes:
    """One country's made-up page, in the shape of GOV.UK's."""
    return json.dumps({
        "base_path": f"/foreign-travel-advice/{slug}", "document_type": "travel_advice", "schema_name": "travel_advice",
        "title": f"{name} travel advice", "public_updated_at": updated,
        "details": {"alert_status": list(flags), "change_description": note,
                    "country": {"name": name, "slug": slug, "synonyms": []}, "max_cache_time": 10,
                    "parts": [{"slug": "warnings-and-insurance", "title": "Warnings and insurance", "body": warnings},
                              {"slug": "entry-requirements", "title": "Entry requirements", "body": "<p>Made up.</p>"}]},
    }).encode()


LATER = "2026-12-05T10:00:00Z"


def uk_files(strip=3, france=(), palestine_updated="2026-12-01T11:49:27Z", france_updated="2026-12-01T11:49:27Z"):
    """The made-up service: an index of four pages (one about three places) and the pages."""
    essential = ["The Made-up Strip"] if strip == 3 else []
    return {
        "/uk": uk_index(uk_child("palestine", "Palestine", palestine_updated), uk_child("israel", "Israel"),
                        uk_child("france", "France", france_updated),
                        uk_child("cook-islands-tokelau-and-niue", "Cook Islands, Tokelau and Niue")),
        "/uk/palestine": uk_page("palestine", "Palestine", [uk.ALL_PARTS, uk.ESSENTIAL_PARTS],
                                 areas(["North Testarea"] + (["The Made-up Strip"] if strip == 4 else []), essential),
                                 updated=palestine_updated),
        "/uk/israel": uk_page("israel", "Israel", [uk.ALL_PARTS], areas(["Areas near the made-up line"])),
        "/uk/france": uk_page("france", "France", france, updated=france_updated),
        "/uk/cook-islands-tokelau-and-niue": uk_page("cook-islands-tokelau-and-niue", "Cook Islands, Tokelau and Niue"),
    }


def uk_source(service, per_round=40):
    fcdo = ForeignOffice()
    fcdo.index_url, fcdo.page_url = f"{service.base}/uk", f"{service.base}/uk/{{}}"
    fcdo.hosts = LOCAL
    fcdo.pages_per_round = per_round
    service.tagged.add("/uk")           # GOV.UK's index sends an ETag and answers 304 to it
    return fcdo


def test_the_uk_pages_and_their_country_keys():
    # Israel and Palestine: pages, and rows, of their own (whatever parts each page names).
    assert uk_keys("israel", "Israel") == ("IL",) and uk_keys("palestine", "Palestine") == ("PS",)
    # Renamed, or written otherwise than the place lists write them.
    assert uk_keys("czechia", "Czechia") == ("CZ",) and uk_keys("eswatini", "Eswatini") == ("SZ",)
    assert uk_keys("myanmar", "Myanmar (Burma)") == ("MM",) and uk_keys("turkey", "Turkey") == ("TR",)
    assert uk_keys("naoero", "Naoero") == ("NR",) and uk_keys("cape-verde", "Cape Verde") == ("CV",)
    assert uk_keys("usa", "USA") == ("US",) and uk_keys("the-gambia", "The Gambia") == ("GM",)
    assert uk_keys("cote-d-ivoire", "Côte d'Ivoire") == ("CI",) and uk_keys("kosovo", "Kosovo") == ("XK",)
    # The two Congos are never mixed up.
    assert uk_keys("congo", "Congo") == ("CG",) and uk_keys("democratic-republic-of-the-congo",
                                                              "Democratic Republic of the Congo") == ("CD",)
    # Territories, and pages about several places: a row for each.
    assert uk_keys("cook-islands-tokelau-and-niue", "Cook Islands, Tokelau and Niue") == ("CK", "TK", "NU")
    assert uk_keys("st-martin-and-st-barthelemy", "St Martin and St Barthélemy") == ("MF", "BL")
    assert uk_keys("antarctica-british-antarctic-territory", "Antarctica/British Antarctic Territory") == ("AQ",)
    assert uk_keys("bonaire-sint-eustatius-saba", "Bonaire/Sint Eustatius/Saba") == ("BQ",)
    assert uk_keys("st-helena-ascension-and-tristan-da-cunha", "St Helena, Ascension and Tristan da Cunha") == ("SH",)
    assert uk_keys("hong-kong", "Hong Kong") == ("HK",) and uk_keys("reunion", "Réunion") == ("RE",)
    # Anything else by its name, else by its address's word read as a name; never by a page's other names.
    assert uk_keys("ghana", "Ghana") == ("GH",) and uk_keys("sierra-leone", None) == ("SL",)
    assert uk_keys("kiribati", "Kiribati") == ("KI",)
    for nowhere in (("atlantis", "Atlantis"), ("../evil", "France"), ("France", "France"), (None, "France"), (3, None)):
        assert uk_keys(*nowhere) == ()
    assert all(len(keys) >= 1 and all(country_name(key) or key == "XK" for key in keys) for keys in UK_SLUGS.values())


def test_the_uk_index_reader():
    listed, unplaced = uk.read_index(uk_index(
        uk_child("palestine", "Palestine"), uk_child("cook-islands-tokelau-and-niue", "Cook Islands, Tokelau and Niue"),
        uk_child("atlantis", "Atlantis"),                                   # no such country: counted
        uk_child("../evil", "France"),                                      # no address: counted
        uk_child("old-page", "Old Testland", withdrawn=True),               # withdrawn: not a country to show
        uk_child("palestine-again", "Palestine"),                           # a key already given: counted
        {**uk_child("ghana", "Ghana"), "base_path": "/elsewhere/ghana"},    # not one of the advice's pages
        uk_child("japan", "Japan", updated="2200-01-01T00:00:00Z"),         # a date that cannot be: none
        "nonsense",
    ))
    assert listed == {"palestine": (("PS",), datetime(2026, 12, 1, 11, 49, 27, tzinfo=timezone.utc).timestamp()),
                      "cook-islands-tokelau-and-niue": (("CK", "TK", "NU"), listed["cook-islands-tokelau-and-niue"][1]),
                      "japan": (("JP",), None)}
    assert unplaced == 5
    for body in (b"not json", b"[]", b'{"links": {}}', uk_index(), uk_index(uk_child("atlantis", "Atlantis"))):
        with pytest.raises(SourceError):
            uk.read_index(body)


def test_the_uk_page_reader():
    when = datetime(2026, 12, 1, 11, 49, 27, tzinfo=timezone.utc).timestamp()
    # Parts named under both headings; a heading's own text says "all travel" even under the second.
    israel = uk.read_page(uk_page("israel", "Israel", [uk.ALL_PARTS, uk.ESSENTIAL_PARTS],
                                  areas(["North Testarea", "The &lt;b&gt;Made-up&lt;/b&gt; Strip"], ["West Testbank"])),
                          "israel")
    assert israel["level"] == 2 and israel["regional"] is True
    assert israel["words"] == "Advises against all travel to parts, and all but essential travel to other parts"
    assert israel["parts"] == [["North Testarea", 4, "Advises against all travel"],
                               ["The Made-up Strip", 4, "Advises against all travel"],     # markup: none kept
                               ["West Testbank", 3, "Advises against all but essential travel"]]
    assert israel["link"] == "https://www.gov.uk/foreign-travel-advice/israel" and israel["changed"] == when
    assert israel["name"] == "Israel" and israel["note"] == "Made-up change."
    # Each part, and the whole country, is a piece of its own on the place's own scale.
    assert israel["pieces"]["the whole country"] == ["Israel", 1, "No advice against travel to the whole country"]
    assert israel["pieces"]["north testarea"][1] == TOP and israel["pieces"]["west testbank"][1] == 3
    # The whole country, at the top; and at "all but essential", with parts at "all travel".
    russia = uk.read_page(uk_page("russia", "Russia", [uk.ALL_WHOLE], "<h2>FCDO advises against all travel to Russia</h2>"),
                          "russia")
    assert (russia["level"], russia["words"], russia["parts"]) == (TOP, "Advises against all travel to the whole country", [])
    ukraine = uk.read_page(uk_page("ukraine", "Ukraine", [uk.ESSENTIAL_WHOLE, uk.ALL_PARTS], areas(["Crimea-like"])),
                           "ukraine")
    assert ukraine["level"] == 3
    assert ukraine["words"] == "Advises against all travel to parts, and all but essential travel to the whole country"
    assert ukraine["parts"] == [["Crimea-like", 4, "Advises against all travel"],
                                ["Ukraine", 3, "Advises against all but essential travel to the whole country"]]
    # No flag: no advice against travel, whatever the text says; a part's advice no flag gives is not kept.
    france = uk.read_page(uk_page("france", "France", [], areas(["Somewhere"])), "france")
    assert (france["level"], france["words"], france["parts"], france["regional"]) == (1, "No advice against travel", [],
                                                                                       False)
    kenya = uk.read_page(uk_page("kenya", "Kenya", [uk.ESSENTIAL_PARTS], areas(["Not flagged"], ["The coast"])), "kenya")
    assert kenya["parts"] == [["The coast", 3, "Advises against all but essential travel"]]
    # A flag no part was read for: "Some areas" stands in, at that advice.
    egypt = uk.read_page(uk_page("egypt", "Egypt", [uk.ALL_PARTS], "<p>Made-up words with no headings.</p>"), "egypt")
    assert egypt["parts"] == [["Some areas", 4, "Advises against all travel"]] and egypt["level"] == 2
    # Never more pieces than a column holds, with room kept for "Some areas".
    many = uk.read_page(uk_page("chad", "Chad", [uk.ALL_PARTS, uk.ESSENTIAL_PARTS],
                                areas([f"Area {n}" for n in range(12)])), "chad")
    assert len(many["pieces"]) == PARTS_MOST and many["pieces"]["some areas|3"][1] == 3
    assert many["pieces"]["the whole country"][0] == "Chad"
    # Not this page, no level, a flag this does not know (never shown as "no advice"), not JSON: none.
    for body, slug in ((uk_page("israel", "Israel"), "palestine"), (b"<html>", "chad"), (b"[]", "chad"),
                       (uk_page("chad", "Chad", ["avoid_all_travel_to_the_moon"]), "chad"),
                       (json.dumps({"base_path": "/foreign-travel-advice/chad", "details": {}}).encode(), "chad"),
                       (uk_page("chad", "", []), "chad"),
                       (b"[" * 100_000, "chad")):                                   # too deep to read: none
        with pytest.raises(SourceError):
            uk.read_page(body, slug)
    # The made-up warnings are read as text only: markup in a heading is text, a script is nothing.
    assert uk.read_parts('<h2>Areas where FCDO advises against travel</h2><h3>A<script>x</script></h3>'
                         '<p>FCDO advises against all travel.</p>') == [("Ax", TOP)]
    assert uk.read_parts(None) == [] and uk.read_parts("<h3>Orphan</h3><p>advises against all travel</p>") == []


async def test_the_uk_pages_are_read_a_round_at_a_time_and_only_when_changed(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service, per_round=2)
    service.files.update(uk_files())
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(fcdo)                                           # the index and two pages
        assert service.paths() == ["/uk", "/uk/palestine", "/uk/israel"] and not service.overlapped
        assert fcdo.pending == ["france", "cook-islands-tokelau-and-niue"] and not fcdo.complete
        assert not fcdo.fetched and fcdo.due_at() == NOW + uk.NEXT_ROUND_SECONDS
        assert store.status()[0]["state"] == "live" and store.status()[0]["detail"] == "2 countries still to read"
        clock.now += uk.NEXT_ROUND_SECONDS
        await store._poll(fcdo)                                           # the rest: not the index again
        assert service.paths()[3:] == ["/uk/france", "/uk/cook-islands-tokelau-and-niue"]
        assert fcdo.fetched and fcdo.complete and fcdo.due_at() == clock.now + 6 * HOUR
        assert store.status()[0]["detail"] == ""
        assert all(request.headers["User-Agent"] == user_agent() and request.headers.get("Accept") == "application/json"
                   for request in service.seen)
        listing = store.listing()
        assert listing["govs"] == [{"id": "uk", "name": "UK", "source": "UK Foreign, Commonwealth & Development Office",
                                    "levels": list(uk.LEVELS), "answered": clock.now, "reading": None}]
        rows = {row["key"]: row["advice"]["uk"] for row in listing["rows"]}
        assert set(rows) == {"PS", "IL", "FR", "CK", "TK", "NU"}
        assert rows["CK"] == rows["NU"] and rows["CK"]["level"] == 1 and rows["CK"]["page"] is True
        assert rows["PS"]["parts"] == [["North Testarea", 4, "Advises against all travel"],
                                       ["The Made-up Strip", 3, "Advises against all but essential travel"]]
        assert store.open_address("uk:PS") == "https://www.gov.uk/foreign-travel-advice/palestine"
        # 6 hours on, nothing changed: the index alone, "only if changed".
        clock.now += 6 * HOUR
        asked = len(service.seen)
        await store._poll(fcdo)
        assert service.paths()[asked:] == ["/uk"] and service.seen[asked].headers.get("If-None-Match")
        # One page changed: the index, then that page only.
        service.files.update(uk_files(france=[uk.ESSENTIAL_WHOLE], france_updated=LATER))
        clock.now += 6 * HOUR
        await store._poll(fcdo)
        assert service.paths()[asked + 1:] == ["/uk", "/uk/france"]
        assert store.listing()["rows"][[row["key"] for row in store.listing()["rows"]].index("FR")]["advice"]["uk"][
            "words"] == "Advises against all but essential travel to the whole country"
        # A page that leaves the index takes its country out of the rows.
        service.files["/uk"] = uk_index(uk_child("palestine", "Palestine"), uk_child("israel", "Israel"),
                                        uk_child("france", "France", LATER))
        clock.now += 6 * HOUR
        await store._poll(fcdo)
        assert {row["key"] for row in store.listing()["rows"]} == {"PS", "IL", "FR"}
        status = store.status()[0]
        assert status["licence"] == "Open Government Licence v3.0"
        assert status["licence_link"] == "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
        assert "Contains public sector information licensed under the Open Government Licence v3.0." in status[
            "credit_detail"]
        assert "not a military alert state" in status["credit_detail"]
    finally:
        store._task = None


async def test_the_uk_says_how_far_its_reading_has_got_until_every_page_is_read(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service, per_round=2)
    service.files.update(uk_files())
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        assert fcdo.gov_entry()["reading"] is None                   # nothing listed yet
        await store._poll(fcdo)
        listed = len(fcdo.listed)
        assert listed > 2 and fcdo.gov_entry()["reading"] == [2, listed]
        assert fcdo.due_at() == clock.now + uk.NEXT_ROUND_SECONDS <= clock.now + 5
        while fcdo.pending:
            clock.now = fcdo.due_at()
            await store._poll(fcdo)
        assert fcdo.gov_entry()["reading"] is None and fcdo.complete
        govs = store.listing()["govs"]
        assert [gov["reading"] for gov in govs] == [None]
    finally:
        store._task = None


async def test_uk_rises_flash_per_part_and_for_the_whole_country_never_in_the_first_round(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service, per_round=1)
    service.files.update(uk_files())
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()

    async def answer(files=None, step=6 * HOUR):
        clock.now += step
        if files:
            service.files.update(files)
        await store._poll(fcdo)
        return [alert[3] for alert in store.listing()["alerts"]]
    try:
        assert await answer(step=0) == []                                 # the index and Palestine: the strip at 3
        # The strip rises while the first round of pages is still being read: that round only fills.
        service.files.update(uk_files(strip=4, palestine_updated=LATER))
        for _ in range(3):
            assert await answer(step=uk.NEXT_ROUND_SECONDS) == []
        assert fcdo.fetched and fcdo.complete
        # The next round reads the changed page: the strip rose, and flashes by its own name with its country.
        assert await answer() == [f"The Made-up Strip ({country_name('PS')}): UK travel advice is now "
                                  "Advises against all travel"]
        alert = store.listing()["alerts"][0]
        assert alert[1:3] == ["uk", "PS"] and alert[0].startswith(f"a:uk:PS:{int(clock.now)}")
        assert alert[4] == "UK Foreign, Commonwealth & Development Office"
        # The whole country rises to "all travel": its own alert.
        clock.now += ALERT_LIST_SECONDS
        assert await answer(uk_files(strip=4, palestine_updated=LATER, france=[uk.ALL_WHOLE],
                                     france_updated=LATER)) == [
            "France: UK travel advice is now Advises against all travel to the whole country"]
        # A part newly named at "all travel" is no rise (it was not in the answer before); nor is staying there.
        clock.now += ALERT_LIST_SECONDS
        files = uk_files(strip=4, palestine_updated="2026-12-07T10:00:00Z", france=[uk.ALL_WHOLE], france_updated=LATER)
        files["/uk/palestine"] = uk_page("palestine", "Palestine", [uk.ALL_PARTS],
                                         areas(["North Testarea", "The Made-up Strip", "A New Testarea"]),
                                         updated="2026-12-07T10:00:00Z")
        assert await answer(files) == [] and store.alerted == 2
    finally:
        store._task = None


async def test_a_uk_page_that_fails_or_cannot_be_read(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service, per_round=5)
    service.files.update(uk_files())
    service.status["/uk/israel"] = 500
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(fcdo)                       # Palestine read, Israel fails: the round ends there, no failure
        assert fcdo.failures == 0 and set(fcdo.entries) == {"PS"}
        assert fcdo.pending == ["france", "cook-islands-tokelau-and-niue", "israel"]      # Israel: after the others
        assert fcdo.due_at() == NOW + uk.NEXT_ROUND_SECONDS
        service.status["/uk/france"] = 500
        clock.now = fcdo.due_at()
        await store._poll(fcdo)                       # nothing read at all: a failed round, which backs off
        assert fcdo.failures == 1 and fcdo.due_at() == clock.now + FIRST_RETRY
        assert fcdo.pending == ["cook-islands-tokelau-and-niue", "israel", "france"]
        assert store._state(fcdo)[0] == "stale" and "trying again" in store._state(fcdo)[1]
        del service.status["/uk/france"]
        clock.now = fcdo.due_at()
        await store._poll(fcdo)                       # the Cook Islands read; Israel fails a second time
        assert fcdo.failures == 0 and fcdo.pending == ["france", "israel"]
        clock.now = fcdo.due_at()
        await store._poll(fcdo)                       # France read; Israel's third failure: left until the next index
        assert fcdo.failures == 0 and fcdo.complete and fcdo.fetched
        assert set(fcdo.entries) == {"PS", "FR", "CK", "TK", "NU"}
        assert store.status()[0]["detail"] == "1 page could not be read"
        assert service.paths().count("/uk/israel") == uk.PAGE_TRIES
        assert fcdo.validators["etag"] is None        # not every page was read: the next index is asked in full
        # 6 hours on: the whole index again (no ETag), and Israel again. Gone (404): its country leaves the rows;
        # a page that cannot be read (here, too deep to read at all): what was held stays, not shown anew, counted.
        service.status["/uk/israel"] = 404
        service.files.update(uk_files(france_updated=LATER))
        service.files["/uk/france"] = b"[" * 100_000
        clock.now += 6 * HOUR
        asked = len(service.seen)
        await store._poll(fcdo)
        assert service.paths()[asked:] == ["/uk", "/uk/israel", "/uk/france"]
        assert "If-None-Match" not in service.seen[asked].headers
        assert fcdo.failures == 0 and fcdo.complete
        assert set(fcdo.entries) == {"PS", "FR", "CK", "TK", "NU"}
        assert store.status()[0]["detail"] == "2 pages could not be read"
        # A busy service (429) while pages are being read: what was read stands, and the next round waits.
        del service.status["/uk/israel"]
        service.files.update(uk_files(palestine_updated=LATER))
        service.files["/uk"] = uk_index(uk_child("palestine", "Palestine", LATER), uk_child("israel", "Israel"),
                                        uk_child("france", "France"))
        service.status["/uk/israel"] = 429
        service.headers["/uk/israel"] = {"Retry-After": "900"}
        clock.now += 6 * HOUR
        await store._poll(fcdo)
        assert fcdo.failures == 0 and fcdo.pending == ["israel", "france"] and fcdo.due_at() == clock.now + 900
    finally:
        store._task = None


async def test_a_uk_page_that_keeps_failing_never_holds_up_the_others(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service, per_round=1)
    service.files.update(uk_files())
    service.status["/uk/israel"] = 500                # first in the queue after Palestine, and never answers
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    flashed = []

    async def until_read(most=12):
        for _ in range(most):
            clock.now = max(clock.now, fcdo.due_at())
            await store._poll(fcdo)
            flashed.extend(alert[3] for alert in store.listing()["alerts"] if alert[3] not in flashed)
            if fcdo.complete:
                return
        raise AssertionError(f"still to read: {fcdo.pending}")
    try:
        await until_read()
        # Every other page was read, the first reading is done (so rises flash from now on), Israel is counted.
        assert set(fcdo.entries) == {"PS", "FR", "CK", "TK", "NU"} and fcdo.fetched
        assert service.paths().count("/uk/israel") == uk.PAGE_TRIES and fcdo.unread == {"israel"}
        # France rises while Israel still fails: noticed at the next reading of the index, which is asked in full.
        service.files.update(uk_files(france=[uk.ALL_WHOLE], france_updated=LATER))
        clock.now += 6 * HOUR
        asked = len(service.seen)
        await until_read()
        assert "If-None-Match" not in service.seen[asked].headers
        assert "/uk/france" in service.paths()[asked:]
        assert flashed == ["France: UK travel advice is now Advises against all travel to the whole country"]
        # Israel answers again: read at the next reading of the index, after which the index's ETag is used.
        del service.status["/uk/israel"]
        clock.now += 6 * HOUR
        await until_read()
        assert "IL" in fcdo.entries and not fcdo.unread and fcdo.validators["etag"]
        clock.now += 6 * HOUR
        asked = len(service.seen)
        await store._poll(fcdo)
        assert service.paths()[asked:] == ["/uk"] and service.seen[asked].headers.get("If-None-Match")
    finally:
        store._task = None


async def test_a_uk_page_older_than_the_index_said_is_asked_again(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service)
    service.files.update(uk_files())
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(fcdo)
        assert fcdo.complete and fcdo.validators["etag"]
        # The index already has France's new date; its page is still the copy from before.
        service.files["/uk"] = uk_files(france_updated=LATER)["/uk"]
        clock.now += 6 * HOUR
        await store._poll(fcdo)
        assert fcdo.complete and fcdo.validators["etag"] is None
        # So the next reading asks for the whole index, and France again, now renewed.
        service.files.update(uk_files(france=[uk.ESSENTIAL_WHOLE], france_updated=LATER))
        clock.now += 6 * HOUR
        asked = len(service.seen)
        await store._poll(fcdo)
        assert service.paths()[asked:] == ["/uk", "/uk/france"] and "If-None-Match" not in service.seen[asked].headers
        assert fcdo.entries["FR"]["level"] == 3 and fcdo.validators["etag"]
    finally:
        store._task = None


async def test_a_uk_page_that_breaks_the_reader_never_loses_the_round(service, fetcher, monkeypatch):
    clock = Clock()
    fcdo = uk_source(service)
    service.files.update(uk_files())
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    reader = uk.read_page

    def broken(body, slug):
        if slug == "france":
            raise RuntimeError("made-up fault")
        return reader(body, slug)
    try:
        await store._poll(fcdo)
        monkeypatch.setattr(uk, "read_page", broken)
        service.files.update(uk_files(strip=4, palestine_updated=LATER, france_updated=LATER))
        clock.now += 6 * HOUR
        await store._poll(fcdo)
        assert fcdo.failures == 0 and fcdo.unread == {"france"}
        assert [alert[3] for alert in store.listing()["alerts"]] == [
            f"The Made-up Strip ({country_name('PS')}): UK travel advice is now Advises against all travel"]
    finally:
        store._task = None


async def test_a_busy_or_unreachable_uk_page_is_not_given_up(service, fetcher, monkeypatch):
    clock = Clock()
    fcdo = uk_source(service)
    service.files.update(uk_files())
    service.status["/uk/israel"] = 503                # told to slow down, more times than PAGE_TRIES
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        for _ in range(uk.PAGE_TRIES + 1):
            clock.now = max(clock.now, fcdo.due_at())
            await store._poll(fcdo)
            assert fcdo.pending[0] == "israel" and "israel" not in fcdo.unread    # still first, never given up
        assert not fcdo.complete and fcdo.failures >= 1
        # The network down while asking for Israel: no try counted either.
        del service.status["/uk/israel"]
        ask = fetcher.get

        async def down(url, *args, **kwargs):
            if url.endswith("/israel"):
                failure = SourceError("could not reach the service (ClientConnectorError)")
                failure.unreachable = True
                raise failure
            return await ask(url, *args, **kwargs)
        monkeypatch.setattr(fetcher, "get", down)
        for _ in range(uk.PAGE_TRIES + 1):
            clock.now = max(clock.now, fcdo.due_at())
            await store._poll(fcdo)
        assert fcdo.pending[0] == "israel" and "israel" not in fcdo.unread
        monkeypatch.setattr(fetcher, "get", ask)
        while not fcdo.complete:
            clock.now = max(clock.now, fcdo.due_at())
            await store._poll(fcdo)
        assert "IL" in fcdo.entries and not fcdo.unread and fcdo.validators["etag"]
    finally:
        store._task = None


async def test_a_uk_page_stopped_mid_request_is_still_read(service, fetcher, monkeypatch):
    clock = Clock()
    fcdo = uk_source(service)
    service.files.update(uk_files())
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    ask = fetcher.get

    async def stopped(url, *args, **kwargs):
        if url.endswith("/israel"):
            raise asyncio.CancelledError      # the layer switched off while Israel was being asked
        return await ask(url, *args, **kwargs)
    try:
        monkeypatch.setattr(fetcher, "get", stopped)
        with pytest.raises(asyncio.CancelledError):
            await store._poll(fcdo)
        assert fcdo.pending[0] == "israel"
        monkeypatch.setattr(fetcher, "get", ask)
        while not fcdo.complete:
            clock.now = max(clock.now, fcdo.due_at())
            await store._poll(fcdo)
        assert "IL" in fcdo.entries and fcdo.validators["etag"]
    finally:
        store._task = None


async def test_uk_whole_country_alerts_name_the_row_not_the_page(service, fetcher):
    clock = Clock()
    fcdo = uk_source(service)
    congo = ("democratic-republic-of-the-congo", "Democratic Republic of the Congo")
    service.files.update(uk_files())
    service.files["/uk"] = uk_index(uk_child(*congo), uk_child("cook-islands-tokelau-and-niue",
                                                               "Cook Islands, Tokelau and Niue"))
    service.files["/uk/" + congo[0]] = uk_page(*congo, [uk.ESSENTIAL_WHOLE])
    store = AdvisoriesStore([fcdo], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(fcdo)
        assert fcdo.fetched and set(fcdo.entries) == {"CD", "CK", "TK", "NU"}
        service.files["/uk"] = uk_index(uk_child(*congo, LATER),
                                        uk_child("cook-islands-tokelau-and-niue", "Cook Islands, Tokelau and Niue", LATER))
        service.files["/uk/" + congo[0]] = uk_page(*congo, [uk.ALL_WHOLE], updated=LATER)
        service.files["/uk/cook-islands-tokelau-and-niue"] = uk_page(
            "cook-islands-tokelau-and-niue", "Cook Islands, Tokelau and Niue", [uk.ALL_WHOLE], updated=LATER)
        clock.now += 6 * HOUR
        await store._poll(fcdo)
        assert sorted(alert[3] for alert in store.listing()["alerts"]) == sorted(
            f"{country_name(key)}: UK travel advice is now Advises against all travel to the whole country"
            for key in ("CD", "CK", "TK", "NU"))
        assert country_name("CD") != congo[1]      # (the page's name is not the row's)
    finally:
        store._task = None


def test_uk_parts_are_told_apart_by_their_whole_name_and_some_areas_by_its_level():
    north = "Within 10km of the border with Testland in the north"
    south = "Within 10km of the border with Testland in the south"
    assert north[:40] == south[:40] and uk.part_key(north) != uk.part_key(south)
    assert len(uk.part_key(north)) <= 40 and uk.part_key("Gaza") == "gaza"

    def kenya(all_travel=(), essential=(), flags=(uk.ALL_PARTS, uk.ESSENTIAL_PARTS)):
        return uk.read_page(uk_page("kenya", "Kenya", list(flags), areas(all_travel, essential)), "kenya")

    def alerts(before, after):
        fcdo = ForeignOffice()
        store = AdvisoriesStore([fcdo])
        fcdo.entries = {"KE": after}
        store._took(fcdo, {"KE": before}, True, NOW)
        return [alert[3] for alert in store._alerts]
    first = kenya([north], [south])
    assert len(first["pieces"]) == 3 and sorted(piece[1] for piece in first["pieces"].values()) == [1, 3, 4]
    # The south part rises: its own alert, by its own name.
    assert alerts(first, kenya([north, south])) == [
        f"{south} (Kenya): UK travel advice is now Advises against all travel"]
    # The south part goes: no rise of the north part (once one piece with the south's level).
    assert alerts(first, kenya([north], flags=(uk.ALL_PARTS,))) == []
    # "Some areas" stands in at one level, then at the other, with the same flags: no rise.
    border, coast = kenya(["Border"]), kenya([], ["Coast"])
    assert border["pieces"]["some areas|3"][1] == 3 and coast["pieces"]["some areas|4"][1] == TOP
    assert alerts(border, coast) == []


def kept_complete(path) -> bool:
    try:
        return json.loads(path.read_text(encoding="utf-8"))["complete"] is True
    except (OSError, ValueError, KeyError):
        return False                # (being swapped in just now)


async def test_a_uk_round_not_finished_is_asked_again_at_the_next_start(service, fetcher, tmp_path):
    folder = tmp_path / "advisories"
    clock = Clock()
    service.files.update(uk_files())
    store = AdvisoriesStore([uk_source(service, per_round=1)], folder=folder, fetcher=fetcher, clock=clock)
    await store.start()
    try:
        await wait_for(lambda: (folder / "uk-fcdo.json").exists())
    finally:
        await store.stop()
    kept = json.loads((folder / "uk-fcdo.json").read_text(encoding="utf-8"))
    assert kept["complete"] is False and set(kept["entries"]) == {"PS"} and "body" not in json.dumps(kept)
    # The next start: what was read is on show, and the rest is asked for at once, in full (no 304).
    later = AdvisoriesStore([uk_source(service, per_round=40)], folder=folder, fetcher=fetcher, clock=clock)
    later._load(later.sources[0])
    source = later.sources[0]
    assert set(source.entries) == {"PS"} and source.due_at() == 0 and source.validators["etag"] is None
    asked = len(service.seen)
    await later.start()
    try:
        await wait_for(lambda: source.fetched)
        assert service.paths()[asked:] == ["/uk", "/uk/israel", "/uk/france", "/uk/cook-islands-tokelau-and-niue"]
        assert "If-None-Match" not in service.seen[asked].headers
        assert later.listing()["alerts"] == []
        # Finished: kept as complete.
        await wait_for(lambda: kept_complete(folder / "uk-fcdo.json"))
    finally:
        await later.stop()
    # The start after that asks nobody for 6 hours.
    third = AdvisoriesStore([uk_source(service)], folder=folder, fetcher=fetcher, clock=clock)
    third._load(third.sources[0])
    assert third.sources[0].due_at() == NOW + 6 * HOUR and third.sources[0].validators["etag"]
    assert len(third.sources[0].entries) == 6
