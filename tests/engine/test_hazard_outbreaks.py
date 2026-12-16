"""Disease outbreaks (docs/ARCHITECTURE.md, "Disease outbreaks"): the CDC's
travel health notices read, placed at the countries their titles name, kept
on disk, asked for politely, and sent as the hazards message's `outbreaks`.

No network: the CDC's feed is played by a stand-in server on 127.0.0.1.
Every notice below is made up, in the shape of the real feed; no word of a
real notice is copied here.
"""

import asyncio
import json
import time
from datetime import datetime, timezone
from email.utils import formatdate

import pytest
from aiohttp import web

from engine import user_agent
from engine.cameras.base import Busy, SourceError
from engine.hazards import ALL_SOURCE_IDS, KINDS, HazardsStore, make_hazards
from engine.hazards import cdc
from engine.hazards.base import HAZARDS_MOST, HazardSource, hazard
from engine.hazards.fake import OUTBREAKS, FakeOutbreaks
from engine.hazards.store import OUTBREAK_SYMBOLS_MOST, OUTBREAKS_MOST
from engine.news.fetch import Fetcher
from engine.protocol import DEFAULT_SETTINGS, OUTBREAK_SORTS, hazard_filter_problem, outbreak_sort_problem

from conftest import next_message, open_ws

NOW = datetime(2026, 12, 15, 18, 0, tzinfo=timezone.utc).timestamp()
HOUR = 3600.0
DAY = 24 * HOUR
LOCAL = ("127.0.0.1",)
CDC = "https://wwwnc.cdc.gov/travel/notices"
# Made-up label points (lon, lat) for the countries the notices below name.
LABELS = {"CU": (-79.0, 21.6), "BF": (-1.5, 12.3), "CI": (-5.5, 7.6), "GH": (-1.0, 7.9), "CD": (23.6, -2.9),
          "UG": (32.4, 1.3), "SS": (30.4, 7.3), "KE": (37.8, 0.5), "TO": (-175.2, -21.1), "MX": (-102.5, 23.9),
          **cdc.OVERSEAS}
NOTICE_KEYS = {"id", "source_id", "agency", "agency_name", "level", "levels", "level_words", "title", "summary",
               "time", "scope", "where", "countries", "named", "named_more", "symbols", "site", "credit",
               "credit_link", "named_keys", "disease", "disease_key", "cite"}


def item(level, title, slug, when=NOW - DAY, words="Cases of an example illness were reported. Avoid sick animals.",
         link=None, title_level=True):
    link = link or f"{CDC}/level{level}/{slug}"
    head = f"Level {level} - {title}" if title_level else title
    return (f"<item><title>{head}</title><description><![CDATA[{words}]]></description><link>{link}</link>"
            f"<pubDate>{formatdate(when, usegmt=True)}</pubDate><guid>{link}</guid></item>")


def feed(*items) -> bytes:
    return ('<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Made-up notices</title>'
            f"<link>{CDC}</link>{''.join(items)}</channel></rss>").encode("utf-8")


LONG = ("Example fever is spreading quickly in several made-up provinces after a wet season. " * 3
        + "Travellers should take example precautions everywhere they go and see a doctor if they feel unwell. "
        + "More words follow here that will not fit in the summary at all, however they are cut.")
SHAPES = [
    item(2, "Example Fever in Cuba", "example-fever-cuba", NOW - 1 * DAY),
    item(2, "Sample Pox in Burkina Faso, C&#244;te d’Ivoire, and Ghana", "sample-pox-west", NOW - 2 * DAY),
    item(4, "Test Virus in Ituri and Nord-Kivu Provinces of the Democratic Republic of the Congo", "test-virus-provinces",
         NOW - 3 * DAY, words=LONG),
    item(2, "Test Virus in the Democratic Republic of the Congo and Uganda", "test-virus-cd-ug", NOW - 4 * DAY),
    item(2, "Sample Fever in the Republic of South Sudan", "sample-fever-ss", NOW - 5 * DAY),
    item(1, "Global Example Disease", "global-example", NOW - 6 * DAY,
         words="Example disease is around the world.  Country List :  Finland, Taiwan, United Kingdom, including "
               "England, Scotland, Wales, and Northern Ireland, Tanzania, including Zanzibar, Laos Country List :  "
               "Finland, Taiwan, United Kingdom, including England, Scotland, Wales, and Northern Ireland, Tanzania, "
               "including Zanzibar, Laos"),
    item(1, "Example Cough in Africa", "example-cough-africa", NOW - 7 * DAY,
         words="Example cough in Africa. Country List :  Chad, Mali, Niger Country List :  Chad, Mali, Niger"),
    item(2, "Example Chills in French Guiana", "example-chills-gf", NOW - 8 * DAY),
    item(1, "Example Rash in Atlantis", "example-rash-atlantis", NOW - 9 * DAY),
    item(1, "Example Rash in Peru", "example-rash-peru", NOW - 10 * DAY),          # no label point: list only
    item(2, "Example Ache in Kenya", "example-ache-kenya", NOW - 11 * DAY,
         link=f"{CDC}/level3/example-ache-kenya"),                                  # level 2 in words, 3 in the address
    item(3, "Example Ache in Mexico", "example-ache-mexico", NOW - 12 * DAY, title_level=False),
    item(1, "Elsewhere", "x", link="https://elsewhere.example/travel/notices/level1/x"),
    item(1, "Plain", "y", link="http://wwwnc.cdc.gov/travel/notices/level1/y"),
    item(1, "Odd", "z", link=f"{CDC}/level5/z"),
    item(1, "Odd page", "w", link="https://wwwnc.cdc.gov/travel/page/w"),
    item(1, "With a port", "v", link="https://wwwnc.cdc.gov:444/travel/notices/level1/v"),
]


# ------------------------------------------------------------------ reading

def test_each_shape_of_title_is_placed_or_listed():
    notices, symbols, counts = cdc.read(feed(*SHAPES), LABELS)
    by = {notice_id.split(":")[2]: notice for notice_id, notice in notices.items()}
    assert counts == {"notices": 12, "list_only": 2, "unplaced": 2, "unreadable": 5}
    assert all(set(notice) == NOTICE_KEYS | {"link"} for notice in notices.values())
    cuba = by["example-fever-cuba"]
    assert (cuba["scope"], cuba["where"], cuba["countries"], cuba["level"], cuba["levels"]) == \
        ("country", "Cuba", ["CU"], 2, 4)
    assert cuba["level_words"] == "Practice Enhanced Precautions" and cuba["agency"] == "cdc"
    assert cuba["symbols"] == ["h:cdc-notices:example-fever-cuba.CU"] and cuba["site"] == "wwwnc.cdc.gov"
    assert cuba["credit"] == "CDC Travelers' Health" and cuba["credit_link"] == cdc.NOTICES_PAGE
    assert cuba["link"] == f"{CDC}/level2/example-fever-cuba" and cuba["time"] == NOW - DAY
    symbol = symbols["h:cdc-notices:example-fever-cuba.CU"]
    assert (symbol["kind"], symbol["severity"], symbol["lon"], symbol["lat"]) == ("outbreak", 1, -79.0, 21.6)
    assert (symbol["notice"], symbol["level"], symbol["agency"], symbol["alert"]) == (cuba["id"], 2, "cdc", False)
    assert symbol["facts"] == [["CDC level", "Level 2: Practice Enhanced Precautions"]] and symbol["place"] == "Cuba"
    assert symbol["title"] == "Example Fever in Cuba" and symbol["link"] == cuba["link"]
    west = by["sample-pox-west"]
    assert west["scope"] == "countries" and west["countries"] == ["BF", "CI", "GH"] and len(west["symbols"]) == 3
    assert west["where"] == "Burkina Faso, Côte d’Ivoire, and Ghana"
    part = by["test-virus-provinces"]
    assert part["countries"] == ["CD"] and part["level"] == 4 and part["level_words"] == "Avoid All Travel"
    assert part["where"].startswith("Ituri and Nord-Kivu Provinces of")
    assert len(part["summary"]) <= 300 and part["summary"].endswith(".") and "More words" not in part["summary"]
    assert by["test-virus-cd-ug"]["countries"] == ["CD", "UG"]
    assert by["sample-fever-ss"]["countries"] == ["SS"]
    world = by["global-example"]
    assert (world["scope"], world["where"], world["symbols"], world["countries"]) == ("world", "Worldwide", [], [])
    assert world["named"] == ["Finland", "Taiwan",
                              "United Kingdom, including England, Scotland, Wales, and Northern Ireland",
                              "Tanzania, including Zanzibar", "Laos"]
    assert world["summary"] == "Example disease is around the world." and world["named_more"] == 0
    region = by["example-cough-africa"]
    assert (region["scope"], region["where"], region["named"]) == ("region", "Africa", ["Chad", "Mali", "Niger"])
    assert by["example-chills-gf"]["countries"] == ["GF"]
    assert symbols["h:cdc-notices:example-chills-gf.GF"]["lon"] == cdc.OVERSEAS["GF"][0]
    assert by["example-rash-atlantis"]["scope"] == "unplaced" and by["example-rash-peru"]["scope"] == "unplaced"
    assert by["example-ache-kenya"]["level"] == 2                 # the title's level: the one CDC shows
    assert by["example-ache-mexico"]["level"] == 3 and by["example-ache-mexico"]["title"] == "Example Ache in Mexico"
    assert list(by)[0] == "example-fever-cuba"                     # the newest first
    assert "x" not in by and "y" not in by and "z" not in by and "w" not in by and "v" not in by
    assert len(symbols) == 1 + 3 + 1 + 2 + 1 + 1 + 1 + 1
    assert all(symbol_id.startswith("h:cdc-notices:") and len(symbol_id.split(":")[2]) <= 64 for symbol_id in symbols)
    assert cdc.remark_of(counts) == ("2 notices are in the Outbreaks list only (worldwide or a region); "
                                     "2 could not be placed; 5 could not be read")


def test_where_a_title_points():
    assert cdc.where_of("Example in Bosnia and Herzegovina") == ("country", "Bosnia and Herzegovina", ["BA"])
    assert cdc.where_of("Example in parts of Greece") == ("country", "Parts of Greece", ["GR"])
    assert cdc.where_of("Example in the Republic of Tonga") == ("country", "The Republic of Tonga", ["TO"])
    assert cdc.where_of("Example in the Democratic Republic of the Congo and the Republic of the Congo")[2] == ["CD", "CG"]
    assert cdc.where_of("Example in the Caribbean")[0] == "region"
    assert cdc.where_of("Global Example")[0] == "world"
    assert cdc.where_of("Example Everywhere") == ("unplaced", "", [])        # CDC said nothing of where
    assert cdc.where_of("Example in Mayotte")[2] == ["YT"]
    assert cdc.where_of("Example in Guangdong Province, China") == ("country", "Guangdong Province, China", ["CN"])
    assert cdc.where_of("Example in Guangdong and Fujian Provinces, China")[2] == ["CN"]
    assert cdc.where_of("Example in Ituri Province and Uganda")[0] == "unplaced"     # never Uganda alone
    assert cdc.where_of("Example in Testville, China")[0] == "unplaced"              # not a part's word


def test_a_long_title_is_cut_at_a_word_on_its_symbols_only():
    title = ("Made-Up Example Fever in Ituri, Nord-Kivu, Sud-Kivu, Tshopo and Haut-Uele Provinces "
             "of the Democratic Republic of the Congo")
    assert 120 < len(title) <= cdc.TITLE_MOST
    notices, symbols, _ = cdc.read(feed(item(4, title, "made-up-long")), LABELS)
    notice = notices["h:cdc-notices:made-up-long"]
    assert notice["title"] == title and notice["countries"] == ["CD"]
    shown = symbols["h:cdc-notices:made-up-long.CD"]["title"]
    assert len(shown) <= cdc.SYMBOL_TITLE_MOST and shown.endswith("...") and title.startswith(shown[:-3])
    assert title[len(shown) - 3] == " "                                         # cut at a word
    short, _, _ = cdc.read(feed(item(2, "Example Fever in Cuba", "example-fever-cuba")), LABELS)
    assert short["h:cdc-notices:example-fever-cuba"]["title"] == "Example Fever in Cuba"


def test_the_agency_is_the_sources():
    other = cdc.Agency("made-up", "MUA", {1: "Look", 2: "Look closer", 3: "Stay home"})
    notices, symbols, _ = cdc.read(feed(item(2, "Example Fever in Cuba", "example-fever-cuba")), LABELS,
                                   agency=other)
    notice = notices["h:cdc-notices:example-fever-cuba"]
    assert (notice["agency"], notice["agency_name"], notice["levels"], notice["level_words"]) == \
        ("made-up", "MUA", 3, "Look closer")
    symbol = symbols["h:cdc-notices:example-fever-cuba.CU"]
    assert symbol["agency"] == "made-up" and symbol["facts"] == [["MUA level", "Level 2: Look closer"]]
    assert cdc.CdcNotices.agency == cdc.CDC_AGENCY and cdc.CDC_AGENCY.levels == cdc.LEVELS


def test_without_country_outlines_every_notice_is_in_the_list_only():
    notices, symbols, counts = cdc.read(feed(*SHAPES[:3]), {})
    assert symbols == {} and all(notice["scope"] == "unplaced" for notice in notices.values())
    assert cdc.remark_of(counts, outlines_missing=True).startswith("Country outlines could not be read")


def test_a_notice_keeps_its_id_when_its_level_changes():
    before, _, _ = cdc.read(feed(item(1, "Example Fever in Cuba", "example-fever-cuba")), LABELS)
    after, symbols, _ = cdc.read(feed(item(2, "Example Fever in Cuba", "example-fever-cuba", NOW)), LABELS)
    assert list(before) == list(after) == ["h:cdc-notices:example-fever-cuba"]
    assert after["h:cdc-notices:example-fever-cuba"]["level"] == 2 and list(symbols) == [
        "h:cdc-notices:example-fever-cuba.CU"]


def test_what_is_not_the_feed_is_refused():
    with pytest.raises(SourceError, match="not the notices feed"):
        cdc.read(b"<html><body>Hello</body></html>", LABELS)
    with pytest.raises(SourceError, match="declares entities"):
        cdc.read(b'<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "b">]><rss><channel><item>&a;</item></channel></rss>',
                 LABELS)
    notices, _, counts = cdc.read(feed(), LABELS)
    assert notices == {} and counts["notices"] == 0


def test_a_notice_without_a_date_that_can_be_read_is_left_out():
    body = feed(item(1, "Example Fever in Cuba", "example-fever-cuba", when=0),
                item(2, "Example Ache in Kenya", "example-ache-kenya"))
    notices, _, counts = cdc.read(body, LABELS)
    assert list(notices) == ["h:cdc-notices:example-ache-kenya"] and counts["unreadable"] == 1
    assert cdc.remark_of(counts) == "1 could not be read"


def test_at_most_so_many_notices_and_symbols():
    many = [item(2, "Example Pox in Burkina Faso, Ghana, and Cuba", f"pox-{number}", NOW - number) for number in range(200)]
    notices, symbols, _ = cdc.read(feed(*many), LABELS)
    assert len(notices) == cdc.NOTICES_MOST and len(symbols) == cdc.SYMBOLS_MOST
    assert sum(len(notice["symbols"]) for notice in notices.values()) == cdc.SYMBOLS_MOST
    assert OUTBREAKS_MOST == 200 and cdc.NOTICES_MOST == 150


def test_outbreak_symbols_are_never_pushed_off_the_map_by_natural_hazards():
    class Many(HazardSource):
        id, label = "many", "Many made-up fires"
    many = Many()
    many.items = {f"h:many:f{number}": hazard("many", f"f{number}", "wildfire", title="Made-up fire", severity=3,
                                               lat=0.0, lon=number / 10, time=NOW - number)
                  for number in range(HAZARDS_MOST + 100)}
    outbreaks = cdc.CdcNotices()
    outbreaks.notices, outbreaks.items, _ = cdc.read(feed(*SHAPES[:3]), LABELS)
    shown = HazardsStore([many, outbreaks], clock=Clock())._picture(NOW)[0]
    assert len(shown) == HAZARDS_MOST and sum(record["kind"] == "outbreak" for record in shown) == 5
    assert [record["severity"] for record in shown] == sorted((record["severity"] for record in shown), reverse=True)
    assert OUTBREAK_SYMBOLS_MOST == cdc.SYMBOLS_MOST < HAZARDS_MOST


# ------------------------------------------------------------------ stand-in

class StandIn:
    """The CDC's feed: no ETag, no Last-Modified, the wrong content type, as on 15 December 2026; `dated`: a
    304 to an If-Modified-Since of its own Date, as CDC answered on 16 December 2026."""
    DATE = "Tue, 15 Dec 2026 18:00:00 GMT"

    def __init__(self):
        self.body = feed(*SHAPES[:3])
        self.status: int | None = None
        self.headers: dict = {}
        self.validators = False
        self.dated = False
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        if self.status:
            return web.Response(status=self.status, headers=self.headers)
        if self.validators:
            if request.headers.get("If-None-Match") == '"one"':
                return web.Response(status=304)
            return web.Response(body=self.body, headers={"ETag": '"one"'}, content_type="text/html")
        if self.dated:
            if request.headers.get("If-Modified-Since") == self.DATE:
                return web.Response(status=304, headers={"Date": self.DATE})
            return web.Response(body=self.body, content_type="text/html",
                                headers={"Date": self.DATE, "Cache-Control": "no-cache"})
        return web.Response(body=self.body, content_type="text/html", headers={"Cache-Control": "no-cache"})


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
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


class Shapes:
    def __init__(self):
        self.by_key = {key: {"label": list(point)} for key, point in LABELS.items() if key not in cdc.OVERSEAS}


def source_for(service, folder=None, outlines="shapes"):
    async def load():
        return Shapes()
    source = cdc.CdcNotices(folder, load if outlines == "shapes" else outlines)
    source.url = f"{service.base}/travel/rss/notices.xml"
    source.hosts = LOCAL
    return source


async def wait_for(check, timeout=5.0):
    async with asyncio.timeout(timeout):
        while not check():
            await asyncio.sleep(0.01)


# ------------------------------------------------------------------ pacing

async def test_nothing_is_asked_while_off_or_switched_off(service, fetcher):
    source = source_for(service)
    store = HazardsStore([source], fetcher=fetcher, switched_off=["cdc-notices"], clock=Clock())
    await asyncio.sleep(0.1)
    assert service.seen == [] and store.listing()["outbreaks"] == []
    await store.start()
    try:
        await asyncio.sleep(0.2)
        assert service.seen == [] and store.listing()["outbreaks"] == []
        assert store.status()[0]["state"] == "off" and store.status()[0]["count"] == 0
        store.set_switches([])
        await wait_for(lambda: store.status()[0]["state"] == "live")
        assert len(service.seen) == 1
        request = service.seen[0]
        assert request.headers["User-Agent"] == user_agent() and "github" not in request.headers["User-Agent"]
        assert request.headers["Accept"].startswith("application/rss+xml") and not request.cookies
        listing = store.listing()
        assert [notice["id"] for notice in listing["outbreaks"]] == [
            "h:cdc-notices:example-fever-cuba", "h:cdc-notices:sample-pox-west", "h:cdc-notices:test-virus-provinces"]
        assert all(set(notice) == NOTICE_KEYS for notice in listing["outbreaks"])
        assert {record["kind"] for record in listing["hazards"]} == {"outbreak"} and len(listing["hazards"]) == 5
        assert store.message()["outbreaks"] == listing["outbreaks"]
        entry = store.status()[0]
        assert (entry["state"], entry["count"], entry["label"]) == ("live", 3, "CDC travel health notices")
        assert "public domain" in entry["credit_detail"] and "Not endorsed by CDC" in entry["credit_detail"]
        store.set_switches(["cdc-notices"])
        assert store.listing()["outbreaks"] == [] and store.listing()["hazards"] == []
    finally:
        await store.stop()
    assert store.listing() == {"on": False, "rev": 0, "hazards": [], "alerts": [], "outbreaks": []}


async def test_once_every_6_hours_and_the_back_off(service, fetcher):
    clock = Clock()
    source = source_for(service)
    store = HazardsStore([source], fetcher=fetcher, clock=clock)
    store._task = object()                  # as if on, without the loop: the rounds are driven by hand
    try:
        await store._poll(source)
        assert source.due_at() == NOW + 6 * HOUR and source.reads == 1 and len(source.notices) == 3
        clock.now += 6 * HOUR
        await store._poll(source)                       # the same answer: not read again
        assert len(service.seen) == 2 and source.reads == 1
        service.body = feed(*SHAPES[:4])
        clock.now += 6 * HOUR
        await store._poll(source)
        assert source.reads == 2 and len(source.notices) == 4
        service.status = 500
        pauses = []
        for _ in range(7):
            await store._poll(source)
            pauses.append(source.due_at() - clock.now)
        assert pauses == [900, 1800, 3600, 7200, 14400, 6 * HOUR, 6 * HOUR]
        assert store._state(source)[0] == "stale" and len(source.notices) == 4     # what it held stays
        service.status = None
        await store._poll(source)
        assert source.failures == 0 and source.due_at() == clock.now + 6 * HOUR
        service.status, service.headers = 429, {"Retry-After": "7200"}
        await store._poll(source)                       # Busy: as long as it asked, when longer than 15 minutes
        assert source.due_at() - clock.now == 7200
        service.status, service.headers = 503, {"Retry-After": "9000"}
        await store._poll(source)
        assert source.due_at() - clock.now == 9000
    finally:
        store._task = None
    assert isinstance(Busy(10), SourceError)


async def test_validators_are_sent_back_when_given(service, fetcher):
    service.validators = True
    source = source_for(service)
    store = HazardsStore([source], fetcher=fetcher, clock=Clock())
    store._task = object()
    try:
        await store._poll(source)
        await store._poll(source)
        assert service.seen[1].headers.get("If-None-Match") == '"one"' and source.reads == 1
        assert len(source.notices) == 3 and source.failures == 0
    finally:
        store._task = None


async def test_the_answers_date_goes_back_as_if_modified_since(service, fetcher, tmp_path):
    service.dated = True
    folder = tmp_path / "hazards"
    clock = Clock()
    source = source_for(service, folder)
    store = HazardsStore([source], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(source)
        clock.now += 6 * HOUR
        await store._poll(source)
        assert "If-Modified-Since" not in service.seen[0].headers
        assert service.seen[1].headers.get("If-Modified-Since") == StandIn.DATE     # its Date, never the PC's clock
        assert source.reads == 1 and len(source.notices) == 3 and source.failures == 0
        kept = json.loads((folder / "cdc-notices.json").read_text(encoding="utf-8"))
        assert (kept["modified"], kept["etag"], kept["read"]) == (StandIn.DATE, None, NOW + 6 * HOUR)
    finally:
        store._task = None


async def test_a_feed_none_of_whose_notices_can_be_read_keeps_the_last_good_list(service, fetcher, tmp_path):
    folder = tmp_path / "hazards"
    clock = Clock()
    source = source_for(service, folder)
    store = HazardsStore([source], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(source)
        kept = (folder / "cdc-notices.json").read_bytes()
        # The addresses change shape: not one notice can be read.
        service.body = feed(*(item(2, f"Example Fever {number} in Cuba", f"fever-{number}",
                                   link=f"{CDC}/alert-level2/fever-{number}") for number in range(8)))
        clock.now += 6 * HOUR
        await store._poll(source)
        assert source.problem == "none of its notices could be read" and store._state(source)[0] == "stale"
        assert len(source.notices) == 3 and len(source.items) == 5 and source.reads == 2
        assert (folder / "cdc-notices.json").read_bytes() == kept and source.due_at() == clock.now + 900
        clock.now = source.due_at()
        await store._poll(source)                       # read again: never skipped as the same answer
        assert source.reads == 3 and store._state(source)[0] == "stale"
    finally:
        store._task = None


async def test_an_answer_too_big_is_refused(service, fetcher):
    source = source_for(service)
    source.max_bytes = 500
    store = HazardsStore([source], fetcher=fetcher, clock=Clock())
    store._task = object()
    try:
        await store._poll(source)
        assert source.problem.startswith("the answer is larger than") and store._state(source)[0] == "error"
    finally:
        store._task = None
    assert cdc.CdcNotices.max_bytes == 512 * 1024


async def test_without_outlines_the_list_only_and_tried_again(service, fetcher):
    async def broken():
        raise OSError("no file")
    source = source_for(service, outlines=broken)
    store = HazardsStore([source], fetcher=fetcher, clock=Clock())
    store._task = object()
    try:
        await store._poll(source)
        assert source.items == {} and len(source.notices) == 3
        assert source.remark.startswith("Country outlines could not be read")
        source.outlines = lambda: asyncio.sleep(0, Shapes())
        store._clock.now += 6 * HOUR
        await store._poll(source)                          # the same answer, placed now
        assert len(source.items) == 5 and source.remark == ""
    finally:
        store._task = None


# ------------------------------------------------------------------ the kept file

async def test_the_last_good_list_is_kept_and_used(service, fetcher, tmp_path):
    folder = tmp_path / "hazards"
    clock = Clock()
    source = source_for(service, folder)
    store = HazardsStore([source], fetcher=fetcher, clock=clock)
    store._task = object()
    try:
        await store._poll(source)
    finally:
        store._task = None
    kept_text = (folder / "cdc-notices.json").read_text(encoding="utf-8")
    kept = json.loads(kept_text)
    assert kept["format"] == 1 and kept["read"] == NOW and len(kept["sha256"]) == 64 and kept["etag"] is None
    assert len(kept["notices"]) == 3 and "<item>" not in kept_text and "CDATA" not in kept_text
    assert all("symbols" not in notice for notice in kept["notices"])
    assert not list(folder.glob("*.tmp"))
    # A start 2 hours later: on the map at once, nothing asked.
    asked = len(service.seen)
    clock.now = NOW + 2 * HOUR
    again = source_for(service, folder)
    store = HazardsStore([again], fetcher=fetcher, clock=clock)
    await store.start()
    try:
        await wait_for(lambda: len(store.listing()["outbreaks"]) == 3)
        assert len(store.hazards()) == 5 and len(service.seen) == asked
        assert again.answered == NOW and again.due_at() == NOW + 6 * HOUR and store._state(again)[0] == "live"
        assert again.id in store._filled
    finally:
        await store.stop()
    # A start 7 hours later: on the map at once, and asked for straight away.
    clock.now = NOW + 7 * HOUR
    later = source_for(service, folder)
    store = HazardsStore([later], fetcher=fetcher, clock=clock)
    service.status = 503
    await store.start()
    try:
        await wait_for(lambda: len(service.seen) == asked + 1)
        await wait_for(lambda: later.problem != "")
        assert len(store.listing()["outbreaks"]) == 3 and store._state(later)[0] == "stale"
    finally:
        await store.stop()


async def test_an_unchanged_answer_counts_as_read_for_the_next_start(service, fetcher, tmp_path):
    folder = tmp_path / "hazards"
    clock = Clock()

    async def start_at(when):
        clock.now = when
        source = source_for(service, folder)
        await source.prepare(when)
        return source, HazardsStore([source], fetcher=fetcher, clock=clock)

    source, store = await start_at(NOW)
    store._task = object()
    try:
        await store._poll(source)
        source, store = await start_at(NOW + 7 * HOUR)        # older than 6 hours: asked at once
        assert source.due_at() == 0.0
        store._task = object()
        await store._poll(source)                               # the same answer, not read again
        assert source.reads == 0 and len(service.seen) == 2 and source.failures == 0
    finally:
        store._task = None
    source, store = await start_at(NOW + 8 * HOUR)            # an hour after that ask: nothing asked yet
    assert source.answered == NOW + 7 * HOUR and source.due_at() == NOW + 13 * HOUR and len(source.notices) == 3


@pytest.mark.parametrize("damage", ["broken", "huge", "future", "format", "link"])
async def test_a_kept_file_that_cannot_be_used_is_left_alone(service, fetcher, tmp_path, damage):
    folder = tmp_path / "hazards"
    folder.mkdir()
    good = {"slug": "example-fever-cuba", "level": 2, "title": "Example Fever in Cuba", "summary": "Made up.",
            "time": NOW - DAY, "named": [], "named_more": 0, "link": f"{CDC}/level2/example-fever-cuba"}
    body = {"format": 1, "read": NOW - HOUR, "sha256": None, "etag": None, "modified": None, "notices": [good]}
    if damage == "broken":
        text = "{not json"
    elif damage == "huge":
        text = json.dumps({**body, "pad": "x" * (cdc.KEEP_MOST_BYTES + 10)})
    elif damage == "future":
        text = json.dumps({**body, "read": NOW + 10 * DAY})
    elif damage == "format":
        text = json.dumps({**body, "format": 99})
    else:
        text = json.dumps({**body, "notices": [{**good, "link": "https://elsewhere.example/travel/notices/level2/x"}]})
    (folder / "cdc-notices.json").write_text(text, encoding="utf-8")
    source = source_for(service, folder)
    assert await source.prepare(NOW) is False
    assert source.notices == {} and source.answered is None and source.due_at() == 0.0


async def test_without_a_folder_nothing_is_written(service, fetcher, tmp_path):
    source = source_for(service, None)
    store = HazardsStore([source], fetcher=fetcher, clock=Clock())
    store._task = object()
    try:
        await store._poll(source)
    finally:
        store._task = None
    assert len(source.notices) == 3 and list(tmp_path.rglob("cdc-notices.json")) == []


# ------------------------------------------------------------------ the store's open route

async def test_the_open_address_of_a_symbol_and_of_a_notice(service, fetcher):
    body = feed(item(2, "Example Fever in Cuba", "example-fever-cuba"), item(1, "Global Example", "global-example"))
    service.body = body
    source = source_for(service)
    store = HazardsStore([source], fetcher=fetcher, clock=Clock())
    assert store.open_address("h:cdc-notices:global-example") is None                # off
    await store.start()
    try:
        await wait_for(lambda: len(store.listing()["outbreaks"]) == 2)
        assert store.open_address("h:cdc-notices:example-fever-cuba.CU") == f"{CDC}/level2/example-fever-cuba"
        assert store.open_address("h:cdc-notices:example-fever-cuba") == f"{CDC}/level2/example-fever-cuba"
        assert store.open_address("h:cdc-notices:global-example") == f"{CDC}/level1/global-example"
        assert store.open_address("h:cdc-notices:nothing") is None
        store.set_switches(["cdc-notices"])
        assert store.open_address("h:cdc-notices:global-example") is None              # switched off
    finally:
        await store.stop()


# ------------------------------------------------------------------ settings

async def test_the_outbreak_settings(start):
    assert DEFAULT_SETTINGS["outbreak_sort"] == "newest" and OUTBREAK_SORTS == ("newest", "level")
    assert outbreak_sort_problem("level") is None and outbreak_sort_problem("Level")
    assert hazard_filter_problem({"kinds_off": ["outbreak"]}) is None and "outbreak" == KINDS[-1]
    assert {"cdc-notices", "fake-outbreaks"} <= ALL_SOURCE_IDS
    client = await start(source="fake")
    for good in ({"outbreak_sort": "level"}, {"outbreak_sort": "newest"}, {"hazards_off": ["cdc-notices"]},
                 {"hazard_filter": {"kinds_off": ["outbreak"]}}, {"hazards_off": ["fake-outbreaks"]}):
        assert (await client.put("/api/settings", json=good)).status == 200, good
    for bad in ({"outbreak_sort": "oldest"}, {"outbreak_sort": 1}, {"outbreak_sort": None},
                {"hazards_off": ["cdc"]}, {"hazard_filter": {"kinds_off": ["disease"]}}):
        assert (await client.put("/api/settings", json=bad)).status == 400, bad
    await client.put("/api/settings", json={"outbreak_sort": "level"})
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["outbreak_sort"] == "level"


# ------------------------------------------------------------------ --source fake

async def test_the_made_up_outbreaks():
    fetcher = Fetcher()
    store = make_hazards("fake", type("News", (), {"fetcher": fetcher})(), switched_off=["fake-thp"])
    await store.start()
    try:
        await wait_for(lambda: len(store.listing()["outbreaks"]) == 8)
        listing = store.listing()
        by = {notice["id"].split(":")[2]: notice for notice in listing["outbreaks"]}
        assert [notice["id"].split(":")[2] for notice in listing["outbreaks"]] == [entry[2] for entry in OUTBREAKS]
        placed = sorted(record["id"].split(".")[-1] for record in listing["hazards"] if record["kind"] == "outbreak")
        assert placed == ["AU", "CZ", "FI", "FJ", "GR", "NO", "TO"]
        assert by["example-fever-greece"]["level"] == 4 and by["example-fever-greece"]["countries"] == ["GR"]
        assert by["test-cough-tonga"]["countries"] == ["TO"]
        assert by["made-up-pox-europe"]["countries"] == ["FI", "NO", "CZ"]
        assert by["global-example-disease"]["scope"] == "world"
        assert by["global-example-disease"]["named"] == [
            "Finland", "Kosovo", "Taiwan", "United Kingdom, including England, Scotland, Wales, and Northern Ireland"]
        assert by["sample-fever-africa"]["scope"] == "region"
        assert by["example-chills-atlantis"]["scope"] == "unplaced"
        assert all(notice["site"] == "hazards.example" and notice["credit"] == "Made-up outbreaks"
                   for notice in listing["outbreaks"])
        entry = next(entry for entry in store.status() if entry["id"] == "fake-outbreaks")
        assert entry["count"] == 8 and entry["label"] == "Test outbreaks"
        assert entry["detail"] == ("2 notices are in the Outbreaks list only (worldwide or a region); "
                                   "1 could not be placed")
        assert fetcher.requests == 0
        assert store.open_address("h:fake-outbreaks:global-example-disease") == \
            "https://hazards.example/travel/notices/level1/global-example-disease"
        source = next(source for source in store.sources if isinstance(source, FakeOutbreaks))
        assert source.folder is None
    finally:
        await store.stop()


async def test_the_fake_open_route_notes_a_notice(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: len(client.engine.hazards.listing()["outbreaks"]) == 13, timeout=8)   # CDC 8, UK 5
    ws = await open_ws(client)
    message = await next_message(ws, "hazards")
    while len(message["outbreaks"]) < 13:
        message = await next_message(ws, "hazards", timeout=8)
    assert all("link" not in notice for notice in message["outbreaks"])
    answer = await client.post("/api/open", json={"hazard": "h:fake-outbreaks:sample-fever-africa"})
    assert answer.status == 204
    assert client.engine.hazards.opened == ["https://hazards.example/travel/notices/level2/sample-fever-africa"]
    await ws.close()
    assert time.time() > 0
