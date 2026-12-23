"""US trucking news (round s15h, 23 December 2026; docs/ARCHITECTURE.md, "US
trucking news"): Land Line as US trucking, the US place matcher, the FMCSA
rules from the Federal Register, the weekly US diesel price from EIA, the
group answer GET /api/news?group=trucking, and what never happens to them
(no press words kept, nothing written to disk, nothing given to the AI).

No network: every service is played by a small server on 127.0.0.1 that
answers in the shape of the real one. Every headline, rule, number and
figure below is made up; only the publishers' own host names are real,
because the app keeps only links on them.
"""

import json
import re
import zlib
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path

import pytest
from aiohttp import web

from engine.briefing import facts as F
from engine.cameras.base import SourceError
from engine.config import news_source_ids
from engine.news import FAKE_IDS, TRUCKING_IDS
from engine.news.fetch import Fetcher
from engine.news.model import NewsItem
from engine.news.places import is_area, place_of, us_place_of
from engine.news.sources import LIVE_IDS, OFFICIAL_IDS, OPT_IN_IDS, live_sources
from engine.news.sources.diesel import STALE_DAYS, DieselPrice, read_table
from engine.news.sources.fmcsa import FmcsaRules, query, short_text
from engine.news.sources.press import GENERAL, TLDR_FEEDS, TRUCKING, press_feeds
from engine.news.store import GROUP_IDS, NewsStore
from engine.news.tldr.allow import ALLOWED, MADE_UP, OFFICIAL_PRESS, allowance

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc).timestamp()
MINUTE, HOUR, DAY = 60.0, 3600.0, 86400.0
LOCAL = ("127.0.0.1",)
REPO = Path(__file__).resolve().parents[2]
SECRET = "MUST NOT BE KEPT"


def rfc(seconds: float) -> str:
    return format_datetime(datetime.fromtimestamp(seconds, timezone.utc))


def feed(source_id: str):
    return next(source for source in press_feeds() if source.id == source_id)


# ------------------------------------------------------------------ the stand-in

class StandIn:
    """`files` maps a request's path with its query, as sent, to (bytes, content type); it sends a
    Last-Modified of its own and answers 304 to it. `moved` maps a path to where a redirect sends it."""

    def __init__(self):
        self.files: dict[str, tuple[bytes, str]] = {}
        self.moved: dict[str, str] = {}
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        key = request.raw_path
        if key in self.moved:
            return web.Response(status=302, headers={"Location": self.moved[key]})
        if key not in self.files:
            return web.Response(status=404)
        body, content_type = self.files[key]
        mark = zlib.crc32(body)
        stamp = f"Tue, 22 Dec 2026 {mark % 24:02d}:{mark // 24 % 60:02d}:{mark // 1440 % 60:02d} GMT"
        if request.headers.get("If-Modified-Since") == stamp:
            return web.Response(status=304)
        return web.Response(body=body, headers={"Content-Type": content_type, "Last-Modified": stamp})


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


def rss(*stories, date=rfc) -> bytes:
    """RSS 2.0 as WordPress writes it, each story with a description and its whole text (never kept)."""
    items = "".join(
        f"<item><title>{title}</title><link>{link}</link><pubDate>{when if isinstance(when, str) else date(when)}"
        f"</pubDate><description>{SECRET}: the start of the story.</description>"
        f"<content:encoded><![CDATA[<p>{SECRET}: the whole story.</p>]]></content:encoded></item>"
        for title, link, when in stories)
    return ('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" '
            'xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Made-up</title>'
            f"{items}</channel></rss>").encode("utf-8")


# ================================================================== A. the sources and their ids

def test_the_us_trucking_sources_and_their_switches():
    assert TRUCKING == ("press-land-line",)
    assert TRUCKING_IDS == ("press-land-line", "fmcsa", "diesel-retail")
    assert OFFICIAL_IDS[-2:] == ("fmcsa", "diesel-retail") and len(LIVE_IDS) == 74
    by_id = {source.id: source for source in live_sources()}
    fmcsa, diesel = by_id["fmcsa"], by_id["diesel-retail"]
    # The FMCSA rules are on at first (US government work, read through the app's own kind of request). The
    # diesel price starts OFF: EIA's pages answered 403 to a plain request from the PC this was built on, and
    # the app's own client has not read them yet. Transport Topics stays off at first, in the trade press.
    assert not fmcsa.opt_in and diesel.opt_in and "diesel-retail" in OPT_IN_IDS
    assert "press-transport-topics" in OPT_IN_IDS and "press-transport-topics" not in TRUCKING_IDS
    assert (fmcsa.hosts, fmcsa.link_hosts, fmcsa.period) == (("www.federalregister.gov",),) * 2 + (6 * 3600.0,)
    assert (diesel.hosts, diesel.link_hosts, diesel.period) == (("www.eia.gov",),) * 2 + (6 * 3600.0,)
    assert by_id["press-land-line"].period == 900 and by_id["press-land-line"].trucking is True
    assert by_id["press-transport-topics"].trucking is False
    # The settings may name them; the made-up ones too.
    assert {"fmcsa", "diesel-retail", "fake-trucking", "fake-diesel"} <= news_source_ids()
    assert FAKE_IDS[-2:] == ("fake-trucking", "fake-diesel")
    assert GROUP_IDS["trucking"] == frozenset(TRUCKING_IDS + ("fake-trucking", "fake-diesel"))
    # Out on their terms, or because they turn programs away: none of these hosts is ever asked or opened.
    everything = " ".join(host for source in live_sources() for host in (*source.hosts, *source.link_hosts))
    for banned in ("overdriveonline", "ccjdigital", "fleetowner", "truckinginfo", "truckingdive", "cdllife",
                   "thetrucker", "freightwaves", "fmcsa.dot.gov", "transportation.gov", "govdelivery",
                   "unblock.federalregister.gov", "api.eia.gov"):
        assert banned not in everything


def test_the_settings_accept_the_new_switches():
    from engine.config import _problem
    assert _problem("news_off", ["fmcsa", "diesel-retail"]) is None
    assert _problem("news_on", ["fake-trucking", "fake-diesel"]) is None
    assert _problem("news_off", ["press-overdrive"]) is not None


def test_the_windows_trucking_group_is_the_engines():
    text = (REPO / "window" / "src" / "settingslogic.ts").read_text(encoding="utf-8")
    block = re.search(r"export const TRUCKING_NEWS: readonly string\[\] = \[(.*?)\];", text, re.S)
    assert block is not None
    assert re.findall(r'"([a-z0-9-]+)"', block.group(1)) == [*TRUCKING_IDS, "fake-trucking", "fake-diesel"]


# ================================================================== B. the US place matcher

@pytest.mark.parametrize("headline, place", [
    ("Snow closes Interstate 80 near Cheyenne", "Cheyenne, Wyoming"),
    ("Snow closes Interstate 80 near Cheyenne, Wyoming", "Cheyenne, Wyoming"),
    ("Crash near Cheyenne, Wyo., shuts the road", "Cheyenne, Wyoming"),
    ("Crash closes I-40 in Memphis", "Memphis, Tennessee"),                 # the city, not the airport
    ("Fire at a Columbus, Ohio, warehouse", "Columbus, Ohio"),
    ("Strike at the Port of Houston", "Port of Houston"),                   # the port keeps its own name
    ("Fog on the Houston Ship Channel", "Houston Ship Channel"),
    ("Freight demand climbs in Dallas-Fort Worth", "Dallas-Fort Worth, Texas"),
])
def test_the_us_matcher_names_a_town(headline, place):
    found = us_place_of(headline)
    assert found is not None and found.name == place and not is_area(found)


@pytest.mark.parametrize("headline", [
    "Wyoming storm slows freight",            # a state alone is no place
    "Georgia raises its fuel tax", "Washington weighs a new truck rule", "New York traffic worsens",
    "Texas sues over emissions rule", "California's emissions rule takes effect",
    "Dallas Cowboys fans clog the roads", "Texas Trucking Association backs the bill",
    "Detroit Diesel recalls engines", "Ohio River flooding slows barges", "Indiana Toll Road crash",
    "Chicago sues three carriers", "Columbus warehouse fire",                  # Columbus needs its state
    "Trucks from Laredo to Dallas wait longer",                               # two places: none
    "I-95 closed after a crash",                                              # interstates are lines
    "Kansas City Southern adds trains",
])
def test_the_us_matcher_prefers_silence(headline):
    assert us_place_of(headline) is None


def test_other_feeds_keep_the_world_matcher():
    assert place_of("Snow closes Interstate 80 near Cheyenne") is None
    assert place_of("Crash closes I-40 in Memphis").name == "Memphis International Airport"


# ================================================================== C. Land Line and Transport Topics

async def test_land_line_is_us_trucking_placed_and_never_raises_the_banner(service, fetcher):
    source = feed("press-land-line")
    source.url, source.hosts = service.base + "/feed/", LOCAL
    service.files["/feed/"] = (rss(
        ("Snow closes Interstate 80 near Cheyenne, Wyo.", "https://landline.media/made-up-snow/", NOW - HOUR),
        ("Drivers strike at a Laredo truck yard", "https://landline.media/made-up-strike/", NOW - 2 * HOUR),
        ("Made-up story on another site", "https://example.com/elsewhere/", NOW - HOUR)), "application/rss+xml")
    items = await source.fetch(fetcher, NOW)
    assert [(item.title, item.place, item.severity, item.ping, item.text) for item in items] == [
        ("Snow closes Interstate 80 near Cheyenne, Wyo.", "Cheyenne, Wyoming", 1, True, None),
        ("Drivers strike at a Laredo truck yard", "Laredo, Texas", 1, True, None)]
    assert SECRET not in json.dumps([item.full() for item in items])
    # The same closure in a trade-press feed is a warning (2): US trucking is capped at a notice.
    (other,) = feed("press-dc-velocity").read(rss(
        ("Snow closes Interstate 80 near Cheyenne", "https://www.dcvelocity.com/made-up/", NOW - HOUR)), NOW)
    assert (other.severity, other.place) == (2, None)
    # A sinking still is a warning.
    (sinking,) = source.read(rss(("Barge sinks in the Houston Ship Channel", "https://landline.media/made-up-sink/",
                                  NOW - HOUR)), NOW)
    assert sinking.severity == 2 and sinking.sinking


def test_transport_topics_two_digit_year_reads_as_2026():
    source = feed("press-transport-topics")
    (item,) = source.read(rss(("Made-up carriers add trucks", "https://www.ttnews.com/articles/made-up",
                               "Tue, 22 Dec 26 16:55:54 EST")), NOW)
    assert datetime.fromtimestamp(item.published, timezone.utc) == datetime(2026, 12, 22, 21, 55, 54,
                                                                            tzinfo=timezone.utc)
    assert item.text is None and source.trucking is False and source.opt_in is True


# ================================================================== D. FMCSA rules (Federal Register)

def document(number="2026-25469", title="Made-up Hours of Service Rule", kind="Rule", day="2026-12-21",
             url=None, action="Final rule", abstract="FMCSA makes up a rule for this test."):
    return {"title": title, "type": kind, "action": action, "abstract": abstract, "publication_date": day,
            "html_url": url or f"https://www.federalregister.gov/documents/2026/12/21/{number}/made-up",
            "document_number": number}


def fmcsa_answer(*documents) -> bytes:
    return json.dumps({"count": len(documents), "results": list(documents)}).encode()


async def test_the_fmcsa_rules_are_asked_exactly_and_read_strictly(service, fetcher):
    source = FmcsaRules()
    source.base, source.hosts = service.base + "/api/v1/documents.json", LOCAL
    path = "/api/v1/documents.json?" + query(NOW)
    assert "%5Bagencies%5D%5B%5D=federal-motor-carrier-safety-administration" in path
    assert "conditions%5Bpublication_date%5D%5Bgte%5D=2026-11-23" in path and "[" not in path
    long_abstract = " ".join(["This made-up sentence explains one more detail of the rule."] * 12)
    service.files[path] = (fmcsa_answer(
        document(),
        document("2026-25470", "Made-up Broker Bond Rule", "Proposed Rule", "2026-12-18", abstract=long_abstract),
        document("2026-25471", "Made-up notice", "Notice"),                         # not a rule
        document("26-1", "Made-up bad number"),                                     # not a document number
        document("2026-25472", url="https://example.com/made-up"),                  # not the Federal Register's
        document("2026-25473", day="2026-12-24"),                                   # tomorrow
        document("2026-25474", "Made-up Driver; Application for Exemption"),        # names people
        document("2026-25475", "Made-up " + "very long " * 40 + "title")),          # cut, not dropped
        "application/json")
    items = await source.fetch(fetcher, NOW)
    assert service.seen[0].raw_path == path               # the brackets went out as %5B and %5D
    assert [item.key for item in items] == ["fr:2026-25469", "fr:2026-25470", "fr:2026-25475"]
    rule, proposed, long_one = items
    assert (rule.kind, rule.severity, rule.ping, rule.source_id) == ("alert", 0, False, "fmcsa")
    assert rule.title == "Rule: Made-up Hours of Service Rule"
    assert rule.text == "Final rule. FMCSA makes up a rule for this test."
    assert rule.link.startswith("https://www.federalregister.gov/documents/")
    assert datetime.fromtimestamp(rule.published, timezone.utc) == datetime(2026, 12, 21, 12, tzinfo=timezone.utc)
    assert rule.credit.startswith("Source: Federal Register, document 2026-25469")
    assert proposed.title.startswith("Proposed rule: ") and len(proposed.text) <= 400
    assert proposed.text.endswith(".")
    assert len(long_one.title) <= 300 and long_one.title.endswith("...")


def test_the_fmcsa_text_is_cut_at_a_sentence():
    assert short_text("Proposed rule", "One. Two.") == "Proposed rule. One. Two."
    cut = short_text("Final rule", "A" * 50 + ". " + "word " * 200)
    assert cut == "Final rule. " + "A" * 50 + "."
    assert short_text(None, None) is None


async def test_the_fmcsa_rules_refuse_a_broken_answer_and_another_host(service, fetcher):
    source = FmcsaRules()
    source.base, source.hosts = service.base + "/api/v1/documents.json", LOCAL
    path = "/api/v1/documents.json?" + query(NOW)
    service.files[path] = (b"<html>not json</html>", "text/html")
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW)
    service.files[path] = (b'{"results": "none"}', "application/json")
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW)
    # Sent to the "unblock" page: another host, refused, and the source waits (never a way round).
    del service.files[path]
    service.moved[path] = "https://unblock.federalregister.gov/"
    store = NewsStore([source], fetcher=fetcher, clock=lambda: NOW)
    await store._poll(source)
    assert source.failures == 1 and source.next_at == NOW + 15 * MINUTE and source.state == "error"
    assert "is not one of this source's hosts" in source.problem


# ================================================================== E. the US diesel price (EIA)

DATES = ("11/16/26", "11/23/26", "11/30/26", "12/07/26", "12/14/26", "12/21/26")
US_ROW = ("5.937", "5.802", "5.611", "5.286", "5.015", "4.786")


def eia_page(us=US_ROW, dates=DATES, us_label="U.S.", extra_us_cell=False, release="12/22/2026",
             spacers=0) -> bytes:
    """EIA's area table in the shape of the real page: the release dates above it, a header row of dates and
    View History, the U.S. row with its name in a table of its own, regions, a States heading and a state.
    `spacers`: the inner table of a name starts with that many empty cells, which indent it (the U.S. row
    has `spacers`, a region under an area one more)."""
    head = "".join(f"<th class='Series5'>{day}</th>" for day in dates)

    def row(name, cells, nested=False, indent=0):
        pads = "<td width='0%'></td>" * indent
        stub = (f"<td class='DataStub'><table><tr>{pads}<td class='DataStub1'>&nbsp;&nbsp;{name}</td></tr></table></td>"
                if nested else f"<td class='DataStub1'>{name}</td>")
        values = "".join(f"<td class='DataB'>{cell}</td>" for cell in cells)
        return f"<tr class='DataRow'>{stub}{values}<td class='DataHist'><a href='./hist/x.htm'>1994-2026</a></td></tr>"

    us_cells = list(us) + (["9.999"] if extra_us_cell else [])
    return (
        "<html><head><title>Weekly Retail On-Highway No 2 Diesel Prices</title></head><body>"
        f"<div class='Release'>Release Date: {release}</div><div>Next Release Date: 12/29/2026</div>"
        "<table class='data1'>"
        f"<tr><th class='Series5'>Area</th>{head}<th class='Series5'>View<br>History</th></tr>"
        + row(us_label, us_cells, nested=True, indent=spacers)
        + row("East Coast", ("6.001",) * len(dates), nested=bool(spacers), indent=spacers)
        + row("New England", ("6.201",) * len(dates), nested=bool(spacers), indent=spacers + 1)
        + "<tr><td class='DataStub1' colspan='8'>States</td></tr>"
        + row("California", ("7.101",) * len(dates))
        + "</table></body></html>").encode("utf-8")


def diesel_at(service, page=None) -> DieselPrice:
    source = DieselPrice()
    source.url, source.hosts = service.base + "/dnav/diesel.htm", LOCAL
    service.files["/dnav/diesel.htm"] = (page or eia_page(), "text/html")
    return source


def test_the_diesel_table_is_read_by_its_own_header_cells():
    rows, release = read_table(eia_page())
    assert rows[-2:] == [("2026-12-14", 5.015), ("2026-12-21", 4.786)] and len(rows) == 6
    assert release == "2026-12-22"                      # not the "Next Release Date"
    # A week without a figure ("W", "NA", "-", "--") is no row, not a broken page.
    rows, _release = read_table(eia_page(us=("5.937", "5.802", "NA", "-", "--", "W")))
    assert rows == [("2026-11-16", 5.937), ("2026-11-23", 5.802)]


@pytest.mark.parametrize("spacers", [1, 2])
def test_a_name_indented_by_spacer_cells_is_still_read(spacers):
    # A name held in a table of its own that starts with empty spacer cells (a region under an area has one
    # more): the row's name is its first cell with words in it, and its figures are lined up after it.
    rows, release = read_table(eia_page(spacers=spacers))
    assert rows == [(f"2026-{day[:2]}-{day[3:5]}", float(value)) for day, value in zip(DATES, US_ROW)]
    assert release == "2026-12-22"
    rows, _release = read_table(eia_page(spacers=spacers, us=("5.937", "5.802", "NA", "-", "--", "W")))
    assert rows == [("2026-11-16", 5.937), ("2026-11-23", 5.802)]
    for broken in (eia_page(spacers=spacers, extra_us_cell=True), eia_page(spacers=spacers, us_label="USA")):
        with pytest.raises(SourceError):
            read_table(broken)


@pytest.mark.parametrize("page", [
    eia_page(us_label="United States"),                                       # no U.S. row
    eia_page(extra_us_cell=True),                                             # the cells do not line up
    eia_page(us=("5.937", "5.802", "5.611", "5.286", "5.015", "4,786")),     # a cell that is no price
    eia_page(dates=("11/16/26", "11/23/26", "12/07/26", "12/14/26", "12/21/26", "12/28/26")),   # a gap
    b"<html><body>Release Date: 12/22/2026</body></html>",
])
def test_a_changed_table_is_refused_cleanly(page):
    with pytest.raises(SourceError):
        read_table(page)


async def test_the_diesel_price_its_week_change_and_credit(service, fetcher):
    source = diesel_at(service)
    assert await source.fetch(fetcher, NOW) == []
    figure = source.figure(NOW)
    assert (figure["value"], figure["date"], figure["previous"], figure["previous_date"]) == (
        4.786, "2026-12-21", 5.015, "2026-12-14")
    assert (figure["change"], figure["age"], figure["age_days"], figure["unit"]) == (-0.229, "new", 2, "USD a gallon")
    assert figure["credit"] == "Source: U.S. Energy Information Administration (22 Dec 2026)"
    assert figure["credit_link"] == "https://www.eia.gov/petroleum/gasdiesel/"
    assert (figure["id"], figure["source_id"], figure["decimals"]) == ("diesel-retail", "diesel-retail", 3)
    assert "Not the wholesale diesel price" in figure["note"]
    # Not modified: the figure held stands.
    assert await source.fetch(fetcher, NOW + HOUR) is None and source.figure(NOW + HOUR)["value"] == 4.786
    # Age classes: days, old, and nothing at all after three weeks.
    assert source.figure(NOW + 5 * DAY)["age"] == "days"
    assert source.figure(NOW + 10 * DAY)["age"] == "old"
    # (The figure is for 21 December: two days before NOW.)
    assert source.figure(NOW + (STALE_DAYS - 2) * DAY) is not None
    assert source.figure(NOW + (STALE_DAYS - 1) * DAY) is None


@pytest.mark.parametrize("newest", ["0.500", "12.000"])
async def test_a_price_outside_the_band_is_refused(service, fetcher, newest):
    source = diesel_at(service, eia_page(us=US_ROW[:5] + (newest,)))
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW)
    assert source.figure(NOW) is None and source._modified is None


async def test_a_swing_shows_nothing_and_asks_the_whole_page_again(service, fetcher):
    source = diesel_at(service)
    await source.fetch(fetcher, NOW)
    source.diesel_changed = False
    service.files["/dnav/diesel.htm"] = (eia_page(us=US_ROW[:5] + ("3.000",), release="12/23/2026"), "text/html")
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW)
    assert source.figure(NOW) is None and source.diesel_changed is True
    assert source._etag is None and source._modified is None


async def test_a_week_after_today_is_dropped(service, fetcher):
    source = diesel_at(service)
    await source.fetch(fetcher, datetime(2026, 12, 18, 12, tzinfo=timezone.utc).timestamp())
    assert source.reading.date == "2026-12-14" and source.reading.value == 5.015
    assert source.release is None                       # released after "today": the week's own date is used


async def test_the_store_shows_the_diesel_price_only_in_the_trucking_answer(service, fetcher):
    source = diesel_at(service)
    source.next_at = float("inf")                       # asked only by this test
    clock = [NOW]
    store = NewsStore([source], fetcher=fetcher, clock=lambda: clock[0])
    await store.start()
    try:
        # Off until switched on (`news_on`): no figure.
        assert store.listing(group="trucking")["diesel"] is None and store.status()[0]["enabled"] is False
        store.set_switches([], ["diesel-retail"])
        await store._poll(source)
        first = store.rev
        answer = store.listing(group="trucking")
        assert answer["group"] == "trucking" and answer["diesel"]["value"] == 4.786
        assert "diesel" not in store.listing() and "group" not in store.listing()
        assert [(entry["id"], entry["count"]) for entry in store.status()] == [("diesel-retail", 1)]
        # A new figure moves `rev`, so that the window reads the part again.
        service.files["/dnav/diesel.htm"] = (eia_page(us=US_ROW[:5] + ("4.901",)), "text/html")
        await store._poll(source)
        assert store.rev > first and store.listing(group="trucking")["diesel"]["value"] == 4.901
        # Switched off: no figure, no count.
        store.set_switches(["diesel-retail"])
        assert store.listing(group="trucking")["diesel"] is None and store.status()[0]["count"] == 0
    finally:
        await store.stop()
    assert store.listing(group="trucking") == {**store.listing(), "group": "trucking", "diesel": None}


@pytest.mark.parametrize("other_first", [False, True])
async def test_a_story_told_outside_us_trucking_never_takes_it_out_of_the_part(service, fetcher, other_first):
    # The same story from Land Line and from another trade paper, the other's telling the earlier one. Merged,
    # the earlier telling would take the item's place with its own source: the story would leave the US trucking
    # part (Land Line first), or never reach it (the other first). Each stays an item of its own.
    land_line, other = feed("press-land-line"), feed("press-dc-velocity")
    for source, path in ((land_line, "/landline/"), (other, "/dcv/")):
        source.url, source.hosts, source.next_at = service.base + path, LOCAL, float("inf")
    title = "FMCSA proposes new broker bond rule"
    service.files["/landline/"] = (rss((title, "https://landline.media/made-up-bond/", NOW - HOUR)),
                                   "application/rss+xml")
    service.files["/dcv/"] = (rss((title, "https://www.dcvelocity.com/made-up-bond/", NOW - 3 * HOUR)),
                              "application/rss+xml")
    store = NewsStore([land_line, other], fetcher=fetcher, clock=lambda: NOW)
    await store.start()
    try:
        for source in ((other, land_line) if other_first else (land_line, other)):
            await store._poll(source)
        part = store.listing(group="trucking")
        assert [(row["title"], row["source_id"]) for row in part["items"]] == [(title, "press-land-line")]
        assert part["items"][0]["link_site"] == "landline.media"
        everything = store.listing()
        assert sorted(row["source_id"] for row in everything["items"]) == ["press-dc-velocity", "press-land-line"]
    finally:
        await store.stop()


# ================================================================== F. the route, the window's answer

async def news_on(client):
    answer = await client.post("/api/layers", json={"news": True})
    assert answer.status == 200


async def test_the_group_answer_holds_only_trucking_items_with_the_diesel_price(start, home):
    (home / "settings.json").write_text(json.dumps({"news_on": ["fake-trucking", "fake-diesel"]}), encoding="utf-8")
    client = await start(source="fake")
    off = await (await client.get("/api/news?group=trucking")).json()
    assert (off["on"], off["group"], off["diesel"], off["items"]) == (False, "trucking", None, [])
    await news_on(client)
    answer = await (await client.get("/api/news?group=trucking")).json()
    assert answer["group"] == "trucking" and answer["total"] == 6
    assert {row["source_id"] for row in answer["items"]} == {"fake-trucking"}
    assert [row["id"][-2:] for row in answer["items"]] == ["f1", "f2", "f3", "f4", "f5", "f6"]
    counts = {tag: count for tag, _label, count in answer["tags"]}
    assert (counts["closure"], counts["strike"], counts["port"], counts["sinking"]) == (1, 1, 0, 0)
    assert answer["diesel"]["value"] == 4.786 and answer["diesel"]["previous"] == 5.015
    pinned = [row for row in answer["items"] if row["ping"]]
    assert [(row["place"], row["located"]) for row in pinned] == [
        ("Cheyenne, Wyoming", "headline"), ("Laredo, Texas", "headline")]
    limited = await (await client.get("/api/news?group=trucking&limit=2&tag=strike")).json()
    assert [row["id"][-2:] for row in limited["items"]] == ["f2"]
    # Without the group the answer is as it always was: no diesel key, every source's items.
    whole = await (await client.get("/api/news")).json()
    assert "diesel" not in whole and "group" not in whole and whole["total"] == 38
    refused = await client.get("/api/news?group=lorries")
    assert refused.status == 400
    assert (await refused.json())["error"].endswith("limit=1 to 300, group=trucking")
    # The rule's own text is shown (an official notice); press stories have none.
    rule = await (await client.get(f"/api/news/{answer['items'][4]['id']}")).json()
    assert rule["text"].startswith("This is made-up test data.") and rule["tldr"] is None
    story = await (await client.get(f"/api/news/{answer['items'][0]['id']}")).json()
    assert story["text"] is None and story["tldr"] is None


async def test_off_by_default_the_made_up_trucking_changes_nothing(start):
    client = await start(source="fake")
    await news_on(client)
    answer = await (await client.get("/api/news?group=trucking")).json()
    assert (answer["total"], answer["items"], answer["diesel"]) == (0, [], None)
    assert (await (await client.get("/api/news")).json())["total"] == 32


async def test_nothing_of_the_trucking_news_is_written_to_disk(start, home):
    (home / "settings.json").write_text(json.dumps({"news_on": ["fake-trucking", "fake-diesel"]}), encoding="utf-8")
    client = await start(source="fake")
    await news_on(client)
    answer = await (await client.get("/api/news?group=trucking")).json()
    ids = [row["id"] for row in answer["items"]]
    assert (await client.post("/api/news/read", json={"ids": ids})).status == 200
    await client.post("/api/layers", json={"news": False})
    words = [row["title"] for row in answer["items"]] + ["Example Road Freight News", "4.786", "broker"]
    for path in home.rglob("*"):
        if path.is_file():
            text = path.read_bytes().decode("utf-8", "replace")
            assert not any(word in text for word in words), path


# ================================================================== G. never the AI's

def test_no_trucking_item_is_a_briefing_or_area_fact_or_gets_a_tldr():
    for source_id in ("fmcsa", "diesel-retail", "press-land-line", "fake-trucking", "fake-diesel"):
        assert source_id not in F.ALERT_IDS + F.MADE_UP_ALERT_IDS + F.CHOKEPOINT_IDS + F.MADE_UP_CHOKEPOINT_IDS
        assert source_id not in TLDR_FEEDS and source_id not in OFFICIAL_PRESS
        assert source_id not in ALLOWED and source_id not in MADE_UP
        assert allowance(source_id) is None and allowance(source_id, made_up=True) is None
    assert "press-land-line" not in GENERAL
    rule = NewsItem(kind="alert", source_id="fmcsa", source="FMCSA rules (Federal Register)", key="fr:2026-00001",
                    title="Rule: Made-up rule about trucks in Memphis", published=NOW - HOUR, tags=["other"],
                    severity=0, text="Final rule. Made-up text.", lat=35.15, lon=-90.05, place="Memphis, Tennessee",
                    located="headline")
    made_up = NewsItem(kind="alert", source_id="fake-trucking", source="Test trucking rules", key="f5",
                       title="Proposed rule: FMCSA proposes a new broker rule", published=NOW - HOUR, tags=["other"],
                       severity=0, text="This is made-up test data.")
    control = NewsItem(kind="alert", source_id="fake-alerts", source="Test alerts", key="b9",
                       title="Made-up control notice", published=NOW - HOUR, tags=["weather"], severity=2,
                       text="This is made-up test data.", lat=1.0, lon=2.0, located="source")
    for made in (True, False):
        built = F.build(F.Held(now=NOW, news=[rule, made_up, control], made_up=made))
        words = " ".join(fact.text for fact in built)
        assert "broker" not in words and "Memphis" not in words and "trucks" not in words
        alert_ids = F._ids(F.Held(now=NOW, made_up=made), F.ALERT_IDS, F.MADE_UP_ALERT_IDS)
        assert "fmcsa" not in alert_ids and "fake-trucking" not in alert_ids
    assert any("control" in fact.text for fact in F.build(F.Held(now=NOW, news=[control], made_up=True)))
