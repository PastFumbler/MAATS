"""The news sources added on 10 December 2026 ("More news sources (10
December 2026)" in docs/ARCHITECTURE.md): a coast guard, an air safety
agency, ports, regional and local news, NOAA's tsunami messages and NASA's
natural events, the bad-point check, the larger store and the worse severity
kept when two tellings are merged.

No network: every service is played by a small server on 127.0.0.1 that
answers in the shape of the real one. Every headline, place, link path and
event below is made up ("Testport", "Brodvice", "Navutoka"); only the
publishers' own host names are real, because the app keeps only links on them.
"""

import asyncio
import json
import re
import sqlite3
import time
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path

import pytest
from aiohttp import web

from engine.cameras.base import SourceError
from engine.hazards import eonet as hazards_eonet
from engine.news.area import COUNTRY_ALIASES, AreaMatcher, Keyword, _forms
from engine.news.base import NewsSource
from engine.news.fake import CROWD_MOST, FakeNews
from engine.news.fetch import Fetcher
from engine.news.model import NewsItem
from engine.news.placecheck import FIT_KM, PlaceCheck
from engine.news.sources import LIVE_IDS, OFFICIAL_IDS, OPT_IN_IDS, live_sources
from engine.news.sources.eonet import NEWS_URL, Eonet
from engine.news.sources.press import AIR, FEEDS, GENERAL, OGL, PERIODS, PressFeed, press_feeds
from engine.news.sources.tsunami import Tsunami
from engine.news.store import ALERT_SEVERITY, NewsStore, same_story, significant_words
from engine.placedb import PlaceDB, create_indexes, create_tables, open_fake

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc).timestamp()
MINUTE, HOUR, DAY = 60.0, 3600.0, 86400.0
LOCAL = ("127.0.0.1",)
REPO = Path(__file__).resolve().parents[2]

# The rows of 10 December 2026, as the plan's tables give them.
TRADE = ("press-mca", "press-easa-news", "press-ships-and-ports", "press-freight-news", "press-maritime-gateway",
         "press-mpa", "press-manifold-times", "press-logupdate-africa")
REGIONAL = ("press-mercopress", "press-mexico-news-daily", "press-tico-times", "press-batimes",
            "press-agencia-brasil", "press-premium-times", "press-africanews", "press-egypt-independent",
            "press-aa", "press-middle-east-eye", "press-ukrinform", "press-err",
            "press-notes-from-poland", "press-iceland-review", "press-vnexpress", "press-bangkok-post",
            "press-antara", "press-economynext", "press-post-courier")
NEW_OPT_IN = ("press-mpa", "press-manifold-times", "press-logupdate-africa", "press-africanews",
              "press-egypt-independent", "press-aa", "press-middle-east-eye", "press-bangkok-post", "press-antara",
              "press-economynext")
OLD_OPT_IN = ("ukmto", "press-pancanal", "press-railway-gazette", "press-railfreight", "press-railwaypro",
              "press-transport-topics", "press-logistics-manager", "press-waterways-journal",
              "press-offshore-engineer")
NEW_PERIODS = {
    "press-mca": 3600, "press-easa-news": 3600, "press-ships-and-ports": 3600, "press-freight-news": 1800,
    "press-maritime-gateway": 1800, "press-mpa": 3600, "press-manifold-times": 1800, "press-logupdate-africa": 3600,
    "press-mercopress": 3600, "press-mexico-news-daily": 1800, "press-tico-times": 1800, "press-batimes": 3600,
    "press-agencia-brasil": 3600, "press-premium-times": 900, "press-africanews": 1800,
    "press-egypt-independent": 1800, "press-aa": 1800, "press-middle-east-eye": 1800,
    "press-ukrinform": 1800, "press-err": 3600, "press-notes-from-poland": 3600, "press-iceland-review": 1800,
    "press-vnexpress": 3600, "press-bangkok-post": 1800, "press-antara": 1800, "press-economynext": 1800,
    "press-post-courier": 1800, "tsunami": 900, "eonet": 3600,
}


def iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def rfc(seconds: float) -> str:
    return format_datetime(datetime.fromtimestamp(seconds, timezone.utc))


def feed(source_id: str) -> PressFeed:
    return next(source for source in press_feeds() if source.id == source_id)


# ------------------------------------------------------------------ the stand-in

class StandIn:
    """`files` maps a request's path with its query, as sent, to (bytes, content type); it sends a
    Last-Modified of its own for each and answers 304 to it."""

    def __init__(self):
        self.files: dict[str, tuple[bytes, str]] = {}
        self.status: dict[str, int] = {}
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        key = request.raw_path
        if key in self.status:
            return web.Response(status=self.status[key])
        if key not in self.files:
            return web.Response(status=404)
        body, content_type = self.files[key]
        stamp = f"Thu, 10 Dec 2026 {sorted(self.files).index(key) % 24:02d}:{len(body) % 60:02d}:00 GMT"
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


# ------------------------------------------------------------------ made-up feeds

def wordpress(*stories) -> bytes:
    """F1: WordPress RSS 2.0 with a by-line, a category, a description and the whole article."""
    items = "".join(
        f"<item><title>{title}</title><link>{link}</link>"
        + (f"<dc:creator><![CDATA[{creator}]]></dc:creator>" if creator else "")
        + f"<pubDate>{rfc(when)}</pubDate><category><![CDATA[News]]></category>"
        "<description><![CDATA[<p>BODY TEXT THAT MUST NOT BE KEPT</p>]]></description>"
        "<content:encoded><![CDATA[<p>ARTICLE TEXT THAT MUST NOT BE KEPT</p>]]></content:encoded></item>"
        for title, link, when, creator in stories)
    return ('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" '
            'xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">'
            f"<channel><title>Test</title>{items}</channel></rss>").encode("utf-8")


def plain_rss(*stories, encoding="utf-8", mark=b"") -> bytes:
    """F2 and F3: plain RSS (dates as written, a byte-order mark if given, any encoding)."""
    items = "".join(f"<item><title>{title}</title><link>{link}</link><pubDate>{date}</pubDate>"
                    "<description>BODY TEXT THAT MUST NOT BE KEPT</description></item>"
                    for title, link, date in stories)
    text = (f'<?xml version="1.0" encoding="{encoding}"?>\n<rss version="2.0"><channel><title>Test</title>'
            f"<lastBuildDate>Thu, 10 Dec 2026 19:00:00</lastBuildDate>{items}</channel></rss>")
    return mark + text.encode(encoding)


def gov_uk_atom(*entries) -> bytes:
    """F6: a GOV.UK search Atom feed."""
    body = "".join(
        f'<entry><id>tag:www.gov.uk,2005:/{n}</id><updated>{iso(when)}</updated>'
        f'<link rel="alternate" type="text/html" href="{link}"/><title>{title}</title>'
        "<summary>SUMMARY THAT MUST NOT BE KEPT</summary></entry>"
        for n, (title, link, when) in enumerate(entries))
    return ('<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">'
            f"<id>https://www.gov.uk/x</id><title>Test</title><updated>{iso(NOW)}</updated>{body}</feed>").encode()


def tsunami_entry(uid, place, category, when, lat="-15.500", lon="-172.250") -> str:
    """F7: one tsunami message: the CAP link FIRST, then the bulletin."""
    return (f"<entry><title>{place}</title><updated>{iso(when)}</updated>"
            f"<geo:lat>{lat}</geo:lat><geo:long>{lon}</geo:long>"
            '<summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">'
            f"<strong>Category:</strong> {category}<br/><strong>Preliminary Magnitude: </strong>7.9(Mwp)<br/>"
            "<strong>Affected Region: </strong>Made-up test region<br/><b>Note:</b> * A made-up test message.<br/>"
            f'<a href="https://www.tsunami.gov/events/TEST/{uid}/bulletin.txt">View bulletin</a> </div></summary>'
            f"<id>urn:uuid:test-{uid}</id>"
            f'<link rel="related" title="CapXML document" href="https://www.tsunami.gov/events/TEST/{uid}/cap.xml" '
            'type="application/cap+xml"/>'
            f'<link rel="alternate" title="Bulletin" href="https://www.tsunami.gov/events/TEST/{uid}/bulletin.txt" '
            'type="application/xml"/></entry>')


def tsunami_feed(*entries) -> bytes:
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" '
            'xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#"><id>urn:uuid:test-feed</id>'
            f"<title>Test message</title><updated>{iso(NOW)}</updated>{''.join(entries)}</feed>").encode()


def eonet_event(number, category, title, days, lon, lat, magnitude=None, unit=None, source=("JTWC", None)):
    """F8: one EONET event (its newest point `days` ago)."""
    source_id, url = source
    return {"id": f"EONET_{number}", "title": title, "description": None, "closed": None,
            "link": f"https://eonet.gsfc.nasa.gov/api/v3/events/EONET_{number}",
            "categories": [{"id": category, "title": category}],
            "sources": [{"id": source_id, "url": url or f"https://www.metoc.navy.mil/jtwc/test{number}"}],
            "geometry": [{"magnitudeValue": magnitude, "magnitudeUnit": unit, "date": iso(NOW - days * DAY),
                          "type": "Point", "coordinates": [lon, lat]}]}


def eonet_answer(*events) -> bytes:
    return json.dumps({"title": "EONET Events", "events": list(events)}).encode()


# ================================================================== A. the list

def test_the_new_sources_their_switches_hosts_and_periods():
    sources = live_sources()
    ids = [source.id for source in sources]
    assert ids == list(LIVE_IDS) and len(ids) == 74 == len(set(ids)) and len(FEEDS) == 59
    # (World today from Wikipedia, 16 December 2026, comes after them: tests/engine/test_news_world.py.)
    # (The US trucking ones, 23 December 2026, come after them: tests/engine/test_news_trucking.py.)
    assert OFFICIAL_IDS[10:13] == ("tsunami", "eonet", "wikipedia") and ids[10:13] == ["tsunami", "eonet", "wikipedia"]
    # (23 December 2026: the US diesel price starts off too, tests/engine/test_news_trucking.py.)
    assert set(OPT_IN_IDS) == {*OLD_OPT_IN, *NEW_OPT_IN, "diesel-retail"} and len(OPT_IN_IDS) == 20
    assert sum(1 for source in sources if not source.opt_in) == 54     # 52 on, and EIA and GDACS off by news_off
    rows = {row[0]: row for row in FEEDS}
    assert [row[0] for row in FEEDS[32:]] == [*TRADE, *REGIONAL]
    for source_id in (*TRADE, *REGIONAL):
        _id, name, url, hosts, link_hosts, home = rows[source_id]
        host = url.split("/")[2]
        assert url.startswith("https://") and name, source_id
        assert hosts == (host,), source_id                          # only the feed's own host is asked
        assert link_hosts[0] == host and len(link_hosts) <= 2, source_id
        assert home.startswith(f"https://{link_hosts[0]}/"), source_id
    by_id = {source.id: source for source in sources}
    for source_id, period in NEW_PERIODS.items():
        assert by_id[source_id].period == period, source_id
        assert by_id[source_id].opt_in == (source_id in NEW_OPT_IN), source_id
    assert all(source.period >= 900 for source in sources)
    assert PERIODS["press-pancanal"] == 3600 and "press-premium-times" not in PERIODS
    assert tuple(GENERAL) == REGIONAL
    assert "press-easa-news" in AIR and by_id["press-easa-news"].air
    assert all(by_id[source_id].general for source_id in REGIONAL)
    assert not any(by_id[source_id].general for source_id in TRADE)
    # The official ones.
    assert (by_id["tsunami"].label, by_id["tsunami"].kind, by_id["tsunami"].hosts) == (
        "NOAA tsunami warning centres", "alert", ("www.tsunami.gov",))
    assert (by_id["eonet"].label, by_id["eonet"].kind, by_id["eonet"].hosts, by_id["eonet"].credit) == (
        "NASA natural events (EONET)", "alert", ("eonet.gsfc.nasa.gov",), "NASA EONET")
    # Left out: CNA (Mediacorp's terms forbid robots), Panama America, Asharq Al-Awsat, PIB India; and never
    # a news search.
    everything = " ".join(host for source in sources for host in (*source.hosts, *source.link_hosts))
    everything += " " + " ".join(row[2] for row in FEEDS)
    for banned in ("channelnewsasia", "mediacorp", "panamaamerica", "aawsat", "pib.gov.in", "gdelt", "google",
                   "bing", "yahoo", "reliefweb.int/updates", "api.weather.gov"):
        assert banned not in everything, banned
    # The EASA news feed is never asked with a "?" (its robots file refuses those).
    assert "?" not in rows["press-easa-news"][2]


def test_every_new_source_has_its_credit_and_the_opt_in_ones_start_off():
    by_id = {source.id: source for source in live_sources()}
    store = NewsStore(list(by_id.values()))
    entries = {entry["id"]: entry for entry in store.status()}
    for source_id in (*TRADE, *REGIONAL, "tsunami", "eonet"):
        entry = entries[source_id]
        assert entry["credit"] and entry["credit_detail"] and entry["link"].startswith("https://"), source_id
        assert (entry["enabled"], entry["opt_in"]) == (source_id not in NEW_OPT_IN, source_id in NEW_OPT_IN)
    assert by_id["press-easa-news"].credit_detail.endswith(
        "Source: European Union Aviation Safety Agency (EASA). Reproduction is authorised, provided the source is "
        "acknowledged.")
    assert by_id["press-agencia-brasil"].credit_detail.endswith(
        "In Portuguese. Agência Brasil's English page allows its stories to be reproduced with credit to the "
        "source; stories it marks as from partner agencies are left out.")
    assert by_id["press-bangkok-post"].credit_detail.endswith(
        "International news and stories from AP, AFP and Reuters are left out where the feed shows them, as its "
        "terms ask.")
    assert by_id["press-ukrinform"].credit_detail.endswith(
        "Each headline links to the story on ukrinform.net, as Ukrinform asks.")
    assert by_id["tsunami"].credit_detail == (
        "Tsunami messages: NOAA/NWS Pacific Tsunami Warning Center and National Tsunami Warning Center (public "
        "domain). For what to do where you are, follow your local authorities.")
    assert by_id["eonet"].credit_detail == (
        "Natural events in the News list: NASA's Earth Observatory Natural Event Tracker (EONET), read for the whole "
        "world. A point far from the place its title names is left out. Planeteer - MAATS is not endorsed by NASA.")


# ================================================================== B. headline, link, time only

def test_a_wordpress_feed_keeps_the_headline_the_link_and_the_time_only():
    source = feed("press-ships-and-ports")
    (item,) = source.read(wordpress(("Made-up dredging work begins at Testport", "https://shipsandports.com.ng/made-up-one/",
                                     NOW - HOUR, "Fulano Testwriter")), NOW)
    assert (item.title, item.link, item.published) == (
        "Made-up dredging work begins at Testport", "https://shipsandports.com.ng/made-up-one/", NOW - HOUR)
    assert item.text is None and item.kind == "press" and item.source == "Ships & Ports"
    whole = json.dumps(item.full())
    assert "MUST NOT" not in whole and "Fulano" not in whole and "Testwriter" not in whole
    assert not hasattr(item, "byline") and "creator" not in whole


# ================================================================== C. Agência Brasil

def test_agencia_brasil_leaves_out_partner_stories_and_its_portuguese_names_are_found():
    source = feed("press-agencia-brasil")
    base = "https://agenciabrasil.ebc.com.br/geral/noticia/2026-12/"
    items = source.read(wordpress(
        ("Chuvas fecham estradas no sul do Brasil", base + "chuvas-teste", NOW - HOUR, "Agência Brasil"),
        ("Navio de teste chega aos EUA", base + "navio-teste", NOW - 2 * HOUR,
         "Fulana Teste - Repórter da Agência Brasil"),
        ("Notícia de agência parceira sobre Testlândia", base + "parceira-teste", NOW - 3 * HOUR, "Agência Lusa"),
        ("Porto de teste abre sem assinatura", base + "sem-assinatura", NOW - 4 * HOUR, None)), NOW)
    assert [item.title for item in items] == ["Chuvas fecham estradas no sul do Brasil", "Navio de teste chega aos EUA",
                                              "Porto de teste abre sem assinatura"]
    assert all("Fulana" not in json.dumps(item.full()) for item in items)
    brazil = Keyword("Brazil", "country", 0, 0, 1, _forms("Brazil", country=True, exact=COUNTRY_ALIASES["BR"]))
    usa = Keyword("United States", "country", 0, 0, 1,
                  _forms("United States", country=True, exact=COUNTRY_ALIASES["US"]))
    matcher = AreaMatcher([brazil, usa])
    assert matcher.find(items[0].title) == [0] and matcher.find(items[1].title) == [1]
    assert matcher.find("navio de teste chega aos eua") == []      # the short form only as written


# ================================================================== D. Bangkok Post

def test_the_bangkok_post_leaves_out_world_news_and_agency_stories():
    source = feed("press-bangkok-post")
    assert source.opt_in and source.general
    body = plain_rss(
        ("Made-up port fees rise at Testport", "https://www.bangkokpost.com/business/1-test",
         "Thu, 10 Dec 2026 14:45:00 +0700"),
        ("Made-up summit far away", "https://www.bangkokpost.com/world/2-test", "Thu, 10 Dec 2026 13:00:00 +0700"),
        ("(AFP) Made-up storm story", "https://www.bangkokpost.com/thailand/3-test", "Thu, 10 Dec 2026 12:00:00 +0700"),
        ("Reuters: made-up market story", "https://www.bangkokpost.com/business/4-test",
         "Thu, 10 Dec 2026 11:00:00 +0700"),
        ("Made-up rapport between two testers", "https://www.bangkokpost.com/business/5-test",
         "Thu, 10 Dec 2026 10:00:00 +0700"),
        mark=b"\xef\xbb\xbf")
    items = source.read(body, NOW)
    assert [item.title for item in items] == ["Made-up port fees rise at Testport",
                                              "Made-up rapport between two testers"]
    assert items[0].published == datetime(2026, 12, 10, 7, 45, tzinfo=timezone.utc).timestamp()


# ================================================================== E. https for Africanews only

def test_africanews_http_links_on_its_own_site_are_read_as_https():
    body = wordpress(
        ("Made-up port reopens in Testland", "http://www.africanews.com/2026/12/10/made-up-one/", NOW - HOUR, None),
        ("Made-up link elsewhere", "http://www.example-elsewhere.com/2026/12/10/made-up-two/", NOW - HOUR, None),
        ("Made-up link already https", "https://www.africanews.com/2026/12/10/made-up-three/", NOW - HOUR, None))
    items = feed("press-africanews").read(body, NOW)
    assert [item.link for item in items] == ["https://www.africanews.com/2026/12/10/made-up-one/",
                                            "https://www.africanews.com/2026/12/10/made-up-three/"]
    # Any other feed keeps dropping plain http links.
    other = wordpress(("Made-up plain link", "http://en.mercopress.com/2026/12/10/made-up-one", NOW - HOUR, None))
    assert feed("press-mercopress").read(other, NOW) == []


# ================================================================== F. ISO-8859-1 and paid items

def test_a_latin_1_feed_keeps_its_accents_and_paid_press_releases_are_left_out():
    body = plain_rss(("Navio de teste chega à Vatoa", "https://en.antaranews.com/news/1/made-up-test",
                      "Thu, 10 Dec 2026 15:00:00 +0700"), encoding="ISO-8859-1")
    (item,) = feed("press-antara").read(body, NOW)
    assert item.title == "Navio de teste chega à Vatoa"
    items = feed("press-premium-times").read(wordpress(
        ("Made-up promoted story", "https://www.premiumtimesng.com/promoted/1-made-up.html", NOW - HOUR, "Press Release"),
        ("Made-up flood closes Testport road", "https://www.premiumtimesng.com/news/2-made-up.html", NOW - HOUR,
         "Fulano Testreporter")), NOW)
    assert [item.title for item in items] == ["Made-up flood closes Testport road"]


# ================================================================== G. general news and the banner

class Scripted(NewsSource):
    """A press feed that answers what the test gives it (items made by the real feed's reader)."""
    kind = "press"
    keeps = "add"

    def __init__(self, source_id: str, period: float = MINUTE):
        super().__init__()
        real = feed(source_id)
        self.id, self.label, self.period = source_id, real.label, period
        self.hosts, self.link_hosts, self.credit, self.link = ("127.0.0.1",), real.link_hosts, real.label, real.link
        self.credit_detail, self.general = real.credit_detail, real.general
        self.real = real
        self.answers: list = []

    async def fetch(self, fetcher, now):
        return self.answers.pop(0) if self.answers else []


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


async def settle(store):
    for _ in range(4):
        store._poke.set()
        await asyncio.sleep(0.02)


@pytest.fixture
async def stores():
    made: list[NewsStore] = []

    def make(*sources, clock=None):
        made.append(NewsStore(list(sources), clock=clock or Clock(), fetcher=Fetcher(allow_http=True, gap=0.0)))
        return made[-1]
    yield make
    for store in made:
        await store.stop()


def ukrinform_story(title, number, when):
    return wordpress((title, f"https://www.ukrinform.net/rubric-x/{number}-test.html", when, None))


def gcaptain_story(title, number, when):
    return wordpress((title, f"https://gcaptain.com/made-up-{number}/", when, None))


async def test_general_news_never_raises_the_banner_but_a_sinking_does(stores):
    title = "Made-up attack hits Testport"
    (trade,) = feed("press-gcaptain").read(gcaptain_story(title, 1, NOW), NOW)
    (regional,) = feed("press-ukrinform").read(ukrinform_story(title, 1, NOW), NOW)
    assert (trade.severity, regional.severity) == (2, 1)
    clock = Clock()
    ukrinform = Scripted("press-ukrinform")
    store = stores(ukrinform, clock=clock)
    await store.start()
    await settle(store)                         # its first answer (nothing): the fill
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(title, 1, clock.now + MINUTE), clock.now + MINUTE)]
    clock.now += MINUTE
    await settle(store)
    assert store.listing()["total"] == 1 and store.alerts() == []
    sinking = "Cargo ship sinks off Testport"
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(sinking, 2, clock.now + MINUTE), clock.now + MINUTE)]
    clock.now += MINUTE
    await settle(store)
    (alert,) = store.alerts()
    assert (alert.title, alert.severity, alert.sinking) == (sinking, 2, True)


# ================================================================== G2. the worse severity is kept

async def test_merging_two_tellings_keeps_the_worse_severity_and_alerts_once(stores):
    title = "Made-up attack hits tanker off Testport"
    clock = Clock()
    ukrinform, gcaptain = Scripted("press-ukrinform"), Scripted("press-gcaptain")
    store = stores(ukrinform, gcaptain, clock=clock)
    await store.start()
    await settle(store)
    first = clock.now + MINUTE
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(title, 1, first), first)]
    clock.now = first
    await settle(store)
    (held,) = store._items.values()
    assert held.severity == 1 and store.alerts() == []
    later = first + HOUR
    gcaptain.answers = [gcaptain.real.read(gcaptain_story(title, 1, later), later)]
    clock.now = later
    await settle(store)
    (held,) = store._items.values()
    assert (held.source_id, held.severity, held.arrival, held.seen) == ("press-ukrinform", 2, "new", later)
    assert held.also == ["gCaptain"] and [one.id for one in store.alerts()] == [held.id]
    # A later, lower telling never lowers it.
    again = later + 2 * MINUTE
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(title, 2, again), again)]
    clock.now = again
    await settle(store)
    assert [(one.severity, one.seen) for one in store._items.values()] == [(2, later)]
    # Ukrinform changes its headline on the same link: the story keeps the lift and stays an alert.
    changed = again + 2 * MINUTE
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(title + ", crew safe", 1, first), changed)]
    clock.now = changed
    await settle(store)
    (held,) = [one for one in store._items.values() if one.title.endswith("crew safe")]
    assert held.severity == 2 and [one.id for one in store.alerts()] == [held.id]


async def test_the_earlier_but_milder_telling_arriving_second_keeps_the_alert(stores):
    title = "Made-up attack hits tanker off Testport"
    clock = Clock()
    ukrinform, gcaptain = Scripted("press-ukrinform"), Scripted("press-gcaptain")
    store = stores(ukrinform, gcaptain, clock=clock)
    await store.start()
    await settle(store)
    first = clock.now + MINUTE
    gcaptain.answers = [gcaptain.real.read(gcaptain_story(title, 1, first), first)]
    clock.now = first
    await settle(store)
    (alert,) = store.alerts()
    assert alert.severity == 2
    # Ukrinform told it an hour EARLIER, but its answer comes now: its telling takes the place, and the story
    # keeps severity 2 and its one alert.
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(title, 1, first - HOUR), first + MINUTE)]
    clock.now = first + MINUTE
    await settle(store)
    (held,) = store._items.values()
    assert (held.source_id, held.severity, held.id, held.seen) == ("press-ukrinform", 2, alert.id, first)
    assert [one.id for one in store.alerts()] == [alert.id]
    assert ALERT_SEVERITY == 2


async def test_two_stories_about_two_countries_from_a_general_feed_stay_two(stores):
    # 4 words in common of 7 and 6: most of the shorter headline (the loose rule), but not half of all
    # their words. With a general-news feed on either side only the half-of-all-words rule counts.
    nigerian, thai = "Nigerian ports authority tests a made-up gate system", "Thai ports test a made-up customs system"
    assert same_story(significant_words(nigerian), significant_words(thai))
    assert not same_story(significant_words(nigerian), significant_words(thai), strict=True)
    clock = Clock()
    ukrinform, gcaptain = Scripted("press-ukrinform"), Scripted("press-gcaptain")
    store = stores(ukrinform, gcaptain, clock=clock)
    await store.start()
    await settle(store)
    first = clock.now + MINUTE
    gcaptain.answers = [gcaptain.real.read(gcaptain_story(nigerian, 1, first), first)]
    clock.now = first
    await settle(store)
    ukrinform.answers = [ukrinform.real.read(ukrinform_story(thai, 1, first + MINUTE), first + MINUTE)]
    clock.now = first + MINUTE
    await settle(store)
    assert sorted(one.title for one in store._items.values()) == [nigerian, thai]
    assert all(one.also == [] for one in store._items.values())


# ================================================================== H. the store holds more

def made_up_word(number: int) -> str:
    letters = ""
    for _ in range(4):
        number, digit = divmod(number, 26)
        letters += chr(ord("a") + digit)
    return "q" + letters


def press_story(source_id, number, published, label=None):
    title = f"Made-up {made_up_word(3 * number)} {made_up_word(3 * number + 1)} {made_up_word(3 * number + 2)} {number}"
    return NewsItem(kind="press", source_id=source_id, source=label or source_id, key=f"https://{source_id}.example/{number}",
                    title=title, published=published, tags=["other"], link=f"https://{source_id}.example/{number}",
                    credit=label or source_id, leaves=published + 7 * DAY)


def test_one_feed_holds_its_hundred_newest_stories_and_those_pushed_out_stay_out():
    busy, quiet = Scripted("press-aa"), Scripted("press-err")
    store = NewsStore([busy, quiet], clock=Clock())
    stories = [press_story("press-aa", n, NOW - n * 1.1 * HOUR, "Anadolu Agency") for n in range(150)]
    store._take(quiet, [press_story("press-err", 1000 + n, NOW - n * 5 * HOUR, "ERR News") for n in range(20)], NOW)
    assert store._take(busy, stories, NOW) is True
    held = sorted((item for item in store._items.values() if item.source_id == "press-aa"),
                  key=lambda item: -item.published)
    assert len(held) == 100 and {item.title for item in held} == {story.title for story in stories[:100]}
    assert sum(1 for item in store._items.values() if item.source_id == "press-err") == 20
    # Its next answer still lists them all: nothing pushed out comes back.
    assert store._take(busy, [press_story("press-aa", n, NOW - n * 1.1 * HOUR, "Anadolu Agency")
                              for n in range(150)], NOW) is False
    assert len(store._items) == 120
    assert set(store._numbers) == set(store._words) == set(store._items)


def test_taking_an_answer_with_three_thousand_stories_held_is_quick():
    sources = [Scripted("press-aa") for _ in range(51)]
    for number, source in enumerate(sources):
        source.id = f"press-test-{number}"
    store = NewsStore(sources, clock=Clock())
    for number in range(3000):
        story = press_story(f"press-test-{number % 50}", number, NOW - (number % 144) * HOUR)
        store._add(story, significant_words(story.title))
    assert len(store._items) == 3000
    answer = [press_story("press-test-50", 5000 + n, NOW - n * MINUTE) for n in range(60)]
    started = time.perf_counter()
    store._take(sources[50], answer, NOW)
    assert time.perf_counter() - started < 1.0
    assert len(store._items) == 3000          # the ceiling: 60 of the oldest went


def test_the_made_up_crowd_of_the_test_route_is_not_cut_by_the_per_feed_cap():
    # The window's tests put up to 200 made-up pins on the map through fake-press: all of them stay.
    news = FakeNews()
    ids = news.add_crowd(CROWD_MOST)
    assert len(ids) == CROWD_MOST > 100 and all(one in news._items for one in ids)


# ================================================================== I. tsunami messages

def tsunami_paths(service, source):
    source.feeds = (service.base + "/events/xml/PHEBAtom.xml", service.base + "/events/xml/PAAQAtom.xml")
    source.hosts = LOCAL
    return "/events/xml/PHEBAtom.xml", "/events/xml/PAAQAtom.xml"


async def test_tsunami_messages_are_read_at_their_earthquake(service, fetcher):
    source = Tsunami()
    pheb, paaq = tsunami_paths(service, source)
    service.files[pheb] = (tsunami_feed(
        tsunami_entry("1", "Made-up coast near Navutoka", "Warning", NOW - 20 * MINUTE),
        tsunami_entry("3", "An old made-up message", "Warning", NOW - 8 * DAY)), "text/xml")
    service.files[paaq] = (tsunami_feed(
        tsunami_entry("2", "60 miles SE of Testisle I., Alaska", "Information", NOW - HOUR, lat="51.500",
                      lon="176.400"),
        tsunami_entry("4", "A made-up place without a usable position", "Information", NOW - 2 * HOUR,
                      lat="north", lon="176.400")), "text/xml")
    items = {item.title: item for item in await source.fetch(fetcher, NOW)}
    assert set(items) == {"Tsunami warning: Made-up coast near Navutoka",
                          "Tsunami information: 60 miles SE of Testisle I., Alaska",
                          "Tsunami information: A made-up place without a usable position"}
    warning = items["Tsunami warning: Made-up coast near Navutoka"]
    assert (warning.severity, warning.lat, warning.lon, warning.located, warning.kind, warning.symbol) == (
        3, -15.5, -172.25, "source", "alert", "tsunami")
    assert warning.ping and warning.link == "https://www.tsunami.gov/events/TEST/1/bulletin.txt"
    assert "cap.xml" not in json.dumps(warning.full())
    assert warning.text.startswith("Category: Warning\nPreliminary Magnitude: 7.9(Mwp)")
    assert "View bulletin" not in warning.text and "<" not in warning.text
    assert warning.credit.startswith("NOAA/NWS tsunami warning centre.")
    information = items["Tsunami information: 60 miles SE of Testisle I., Alaska"]
    assert (information.severity, information.lat, information.lon, information.ping) == (0, 51.5, 176.4, False)
    broken = items["Tsunami information: A made-up place without a usable position"]
    assert (broken.lat, broken.lon, broken.located) == (None, None, None)
    # Each feed is asked again with its own Last-Modified: "not changed" keeps what was read.
    sent = [request.headers.get("If-Modified-Since") for request in service.seen]
    assert sent == [None, None]
    again = await source.fetch(fetcher, NOW + 15 * MINUTE)
    assert len(again) == 3
    assert all(request.headers.get("If-Modified-Since") for request in service.seen[2:])
    assert service.seen[2].headers["If-Modified-Since"] != service.seen[3].headers["If-Modified-Since"]


async def test_one_tsunami_feed_failing_keeps_the_other_and_both_failing_is_an_error(service, fetcher):
    source = Tsunami()
    pheb, paaq = tsunami_paths(service, source)
    service.files[pheb] = (tsunami_feed(tsunami_entry("1", "Made-up coast", "Watch", NOW - HOUR)), "text/xml")
    (item,) = await source.fetch(fetcher, NOW)                 # PAAQ answers 404
    assert (item.title, item.severity) == ("Tsunami watch: Made-up coast", 2)
    lonely = Tsunami()
    tsunami_paths(service, lonely)
    service.status[pheb] = 404
    with pytest.raises(SourceError):
        await lonely.fetch(fetcher, NOW)
    # PHEB unreadable: PAAQ is still asked, and its message comes through.
    unreadable = Tsunami()
    tsunami_paths(service, unreadable)
    service.status.pop(pheb)
    service.files[pheb] = (b"<html>not a feed", "text/xml")
    service.files[paaq] = (tsunami_feed(tsunami_entry("2", "Made-up isle", "Information", NOW - HOUR)), "text/xml")
    (item,) = await unreadable.fetch(fetcher, NOW)
    assert item.title == "Tsunami information: Made-up isle"
    # One unreadable and the other failing: an error.
    neither = Tsunami()
    tsunami_paths(service, neither)
    service.status[paaq] = 404
    with pytest.raises(SourceError):
        await neither.fetch(fetcher, NOW)
    assert Tsunami().feeds == ("https://www.tsunami.gov/events/xml/PHEBAtom.xml",
                               "https://www.tsunami.gov/events/xml/PAAQAtom.xml")


async def test_a_new_tsunami_warning_alerts_and_the_area_button_finds_a_message_by_its_position(service, stores):
    source = Tsunami()
    pheb, paaq = tsunami_paths(service, source)
    service.files[paaq] = (tsunami_feed(tsunami_entry("2", "60 miles SE of Testisle I., Alaska", "Information",
                                                      NOW - HOUR, lat="51.500", lon="176.400")), "text/xml")
    clock = Clock()
    store = stores(source, clock=clock)
    await store.start()
    for _ in range(50):
        await settle(store)
        if source.answered is not None:
            break
    assert store.listing()["total"] == 1 and store.alerts() == []        # the fill never alerts
    service.files[pheb] = (tsunami_feed(tsunami_entry("1", "Made-up coast near Navutoka", "Warning",
                                                      NOW + 10 * MINUTE)), "text/xml")
    clock.now += 15 * MINUTE + 1
    for _ in range(50):
        await settle(store)
        if store.alerts():
            break
    (alert,) = store.alerts()
    assert alert.title == "Tsunami warning: Made-up coast near Navutoka" and alert.severity == 3
    # The Information message names nothing the view holds, but lies in it.
    found = store.area([170.0, 45.0, 179.0, 55.0], [])
    assert [row["title"] for row in found["items"]] == ["Tsunami information: 60 miles SE of Testisle I., Alaska"]
    assert found["items"][0]["area"]["in_view"] is True


# ================================================================== J. NASA EONET in the News

def eonet_path(service, source):
    path = NEWS_URL.replace("https://eonet.gsfc.nasa.gov", "")
    source.url = service.base + path
    source.hosts = LOCAL
    return path


def eonet_files(service, path):
    rss = "application/rss+xml; charset=utf-8"        # what EONET says, though it sends JSON
    service.files[path] = (eonet_answer(
        eonet_event(3, "severeStorms", "Typhoon Testname", 0.5, 150.0, 15.0, 85, "kts"),
        eonet_event(4, "seaLakeIce", "Iceberg Z99", 1, -40.0, -65.0, 250, "NM^2", ("NATICE", "https://usicecenter.gov/x")),
        eonet_event(5, "volcanoes", "Testmount Volcano, Testland", 40, 10.0, 10.0, source=("SIVolcano", "https://volcano.si.edu/volcano.cfm?vn=1")),
        eonet_event(6, "volcanoes", "Testmount Two Volcano, Testland", 2, 11.0, 11.0, source=("SIVolcano", "https://volcano.si.edu/volcano.cfm?vn=2")),
        eonet_event(8, "floods", "Floods in Testland", 1, 12.0, 12.0, source=("GDACS", "https://www.gdacs.org/x")),
        eonet_event(1, "wildfires", "Prescribed Fire 12 RX, Testcounty, Brodsko Uplands", 1, 15.27, 49.95, 50, "acres",
                    ("IRWIN", "https://irwin.doi.gov/observer/1")),
        eonet_event(2, "wildfires", "Wildfire Old, Testcounty, Brodsko Uplands", 40, 15.27, 49.95, 50, "acres",
                    ("IRWIN", "https://irwin.doi.gov/observer/2")),
        eonet_event(7, "wildfires", "Wildfire Test, Brodsko Uplands", 1, 15.27, 49.95, 1200, "acres",
                    ("IRWIN", "https://irwin.doi.gov/observer/7")),
        eonet_event(9, "wildfires", "Wildfire Nowhere, Nowhereland", 1, -40.0, -45.0, 10, "acres",
                    ("EVIL", "https://evil.example.net/x"))), rss)


async def test_eonet_in_the_news_reads_the_whole_world_once_an_hour(service, fetcher):
    # One fixed address of its own: open events of the four kinds, the last 30 days, at most 200; no box.
    assert Eonet().url == NEWS_URL == ("https://eonet.gsfc.nasa.gov/api/v3/events?status=open"
                                       "&category=severeStorms,volcanoes,floods,wildfires&days=30&limit=200")
    assert NEWS_URL not in (hazards_eonet.OTHERS_URL, hazards_eonet.FIRES_URL) and "seaLakeIce" not in NEWS_URL
    assert "bbox" not in Eonet().url and Eonet().period == 3600
    source = Eonet()
    path = eonet_path(service, source)
    eonet_files(service, path)
    items = {item.title: item for item in await source.fetch(fetcher, NOW)}
    assert [request.raw_path for request in service.seen] == [path]
    assert all("bbox" not in request.raw_path for request in service.seen)
    # The planned burn, the old fire, the old volcano and the iceberg are left out of the News.
    assert set(items) == {"Typhoon Testname", "Testmount Two Volcano, Testland", "Floods in Testland",
                          "Wildfire Test, Brodsko Uplands", "Wildfire Nowhere, Nowhereland"}
    for item in items.values():
        assert (item.kind, item.severity, item.located, item.source_id, item.ping) == (
            "alert", 0, "source", "eonet", False)
        assert item.text.endswith("Position as NASA EONET gives it.")
        assert item.credit.endswith("Planeteer - MAATS is not endorsed by NASA.")
        assert item.link is None or item.link_site in hazards_eonet.LINK_HOSTS
    storm = items["Typhoon Testname"]
    assert (storm.symbol, storm.lat, storm.lon, storm.place) == ("storm", 15.0, 150.0, None)
    assert storm.text.split("\n") == ["Wind: 85 knots (157 km/h).", "Reported by: Joint Typhoon Warning Center.",
                                      "Position as NASA EONET gives it."]
    assert storm.id == "n:eonet:" + storm.id.rsplit(":", 1)[1] and storm.key == "EONET_3"
    fire = items["Wildfire Test, Brodsko Uplands"]
    assert (fire.symbol, fire.place, fire.link_site) == ("wildfire", "Brodsko Uplands", "irwin.doi.gov")
    assert items["Testmount Two Volcano, Testland"].symbol == "volcano"
    assert (items["Floods in Testland"].symbol, items["Floods in Testland"].link) == ("flood", None)
    assert items["Wildfire Nowhere, Nowhereland"].link is None


async def test_eonet_failing_or_unreadable_is_an_error_and_keeps_its_last_answer(service, fetcher):
    source = Eonet()
    path = eonet_path(service, source)
    eonet_files(service, path)
    assert len(await source.fetch(fetcher, NOW)) == 5
    service.status[path] = 404
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW + HOUR)
    assert len(source.items(NOW + HOUR)) == 5
    service.status.pop(path)
    service.files[path] = (b"{not json", "application/json")
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW + 2 * HOUR)
    assert len(source.items(NOW + 2 * HOUR)) == 5


# ================================================================== K. the bad-point check

def tiny_places() -> PlaceDB:
    """A place list in memory with one region, "Testline Islands", whose one town lies just west of the
    180 degree line."""
    connection = sqlite3.connect(":memory:", check_same_thread=False)
    create_tables(connection)
    connection.executemany("INSERT INTO meta VALUES (?, ?)", [("schema", "1"), ("complete", "1"), ("built", "")])
    connection.execute("INSERT INTO region VALUES ('TL.01', 'TL', 'Testline Islands')")
    connection.execute("INSERT INTO place VALUES ('g:1', 'town', 'Testline Town', 'TL', 'TL.01', -17.0, 179.8, 0, "
                       "1500, 'fake')")
    connection.execute("INSERT INTO country VALUES ('TL', NULL, NULL, NULL, NULL)")
    create_indexes(connection)
    connection.commit()
    return PlaceDB(connection, "fake")


def record(title, lat, lon):
    return {"id": f"h:eonet:EONET_{abs(hash(title)) % 1000}", "title": title, "lat": lat, "lon": lon}


def test_a_point_far_from_the_region_its_title_names_is_left_out():
    check = PlaceCheck(open_fake())
    assert FIT_KM == 1000
    assert check.fits("Wildfire Test, Brodsko Uplands", 49.95, 15.27) is True
    assert check.fits("Wildfire Test, Brodsko Uplands", 3.0, 1.0) is False
    assert check.fits("Wildfire Test, Brodsko Uplands", 57.1, 15.27) is True        # 800 km north: loose
    # Country names are never checked; nothing checkable means kept.
    for title in ("Wildfire in Fiji", "Volcano Test, Fiji", "Iceberg Z99", "Wildfire Nowhere, Nowhereland"):
        assert check.fits(title, 20.0, -40.0) is None, title
    records = [record("Wildfire Test, Brodsko Uplands", 49.95, 15.27), record("Wildfire Test, Brodsko Uplands", 3.0, 1.0),
               record("Wildfire in Fiji", 20.0, -40.0), record("Volcano Test, Fiji", 20.0, -40.0),
               record("Iceberg Z99", -70.0, 10.0), record("Wildfire Nowhere, Nowhereland", 0.0, 0.0)]
    kept, dropped = check.keep(records)
    assert dropped == 1 and kept == [records[0], *records[2:]]
    assert PlaceCheck(None).keep(records) == (records, 0) and PlaceCheck(None).fits(records[1]["title"], 3, 1) is None


def test_the_check_reaches_across_the_180_degree_line():
    check = PlaceCheck(tiny_places())
    assert check.fits("Wildfire Test, Testline Islands", -17.0, -179.8) is True
    assert check.fits("Wildfire Test, Testline Islands", -17.0, 160.0) is False       # about 2,100 km away


def state_places() -> PlaceDB:
    """A place list in memory with the US states "Georgia" and "Kansas", each with one made-up town, and a
    second "Kansas" without towns (the airport list adds such a region for each US state)."""
    connection = sqlite3.connect(":memory:", check_same_thread=False)
    create_tables(connection)
    connection.executemany("INSERT INTO meta VALUES (?, ?)", [("schema", "1"), ("complete", "1"), ("built", "")])
    connection.executemany("INSERT INTO region VALUES (?, ?, ?)",
                           [("US.GA", "US", "Georgia"), ("US.KS", "US", "Kansas"), ("US-KS", "US", "Kansas")])
    connection.executemany("INSERT INTO place VALUES (?, 'town', ?, 'US', ?, ?, ?, 0, 1500, 'fake')",
                           [("g:1", "Testvale", "US.GA", 33.0, -83.5), ("g:2", "Testfield", "US.KS", 38.5, -98.0)])
    connection.execute("INSERT INTO country VALUES ('US', NULL, NULL, NULL, NULL)")
    create_indexes(connection)
    connection.commit()
    return PlaceDB(connection, "fake")


def test_a_country_named_like_a_region_somewhere_is_never_checked():
    check = PlaceCheck(state_places())
    # Georgia the country: a point at Tbilisi, far from any town of the US state, is kept.
    assert check.fits("Wildfire Test, Georgia", 41.7, 44.8) is None
    assert check.keep([record("Wildfire Test, Georgia", 41.7, 44.8)])[1] == 0
    # A US state still is checked, and its second, townless region changes nothing.
    assert check._named("Wildfire Test, Kansas") == [("US", "US.KS")]
    assert check.fits("Wildfire Test, Kansas", 38.0, -99.0) is True
    assert check.fits("Wildfire Test, Kansas", 30.0, 15.0) is False


def test_the_place_list_answers_many_town_questions_on_one_connection(monkeypatch):
    places = open_fake()
    calls = []
    real = places._apart
    monkeypatch.setattr(places, "_apart", lambda read: calls.append(1) or real(read))
    answers = places.have_towns_near([("CZ", "CZ.88", 49.95, 15.27, 50.0), ("CZ", "CZ.88", 3.0, 1.0, 1000.0),
                                      ("CZ", "CZ.99", 49.95, 15.27, 50.0)])
    assert answers == [True, False, False] and len(calls) == 1
    assert places.has_towns("CZ", "CZ.88") is True and places.has_towns("CZ", "CZ.99") is False
    # The older question is untouched: the towns within 50 km, nearest first.
    assert [town.name for _km, town in places.towns_near(49.95, 15.27, 50.0)][:1] == ["Brodvice"]


# ================================================================== K2. the window's list of regional feeds

def test_the_windows_regional_group_is_the_engines_general_news():
    text = (REPO / "window" / "src" / "settingslogic.ts").read_text(encoding="utf-8")
    block = re.search(r"export const REGIONAL_NEWS: readonly string\[\] = \[(.*?)\];", text, re.S)
    assert block is not None
    assert re.findall(r'"([a-z0-9-]+)"', block.group(1)) == list(GENERAL)


# ================================================================== M. HM Coastguard

async def test_the_coastguard_feed_is_asked_exactly_as_written_and_keeps_headline_and_link(service, fetcher):
    source = feed("press-mca")
    assert source.url.endswith("?organisations%5B%5D=maritime-and-coastguard-agency")
    path = "/search/news-and-communications.atom?organisations%5B%5D=maritime-and-coastguard-agency"
    source.url, source.hosts = service.base + path, LOCAL
    service.files[path] = (gov_uk_atom(
        ("Made-up rescue off the Testland coast", "https://www.gov.uk/government/news/made-up-rescue", NOW - HOUR)),
        "application/atom+xml")
    (item,) = await source.fetch(fetcher, NOW)
    assert service.seen[0].raw_path == path
    assert (item.title, item.link, item.text) == ("Made-up rescue off the Testland coast",
                                                  "https://www.gov.uk/government/news/made-up-rescue", None)
    assert "MUST NOT" not in json.dumps(item.full())
    assert source.credit_detail.endswith(OGL.strip())


# ================================================================== N. the routes

async def test_the_routes_list_every_source_and_switch_an_opt_in_one(start, home):
    (home / "settings.json").write_text(json.dumps({"news_off": ["eia", "gdacs"]}), encoding="utf-8")
    client = await start(source="live")
    state = await (await client.get("/api/state")).json()
    news = [entry for entry in state["sources"] if entry["kind"] == "news"]
    assert [entry["id"] for entry in news] == list(LIVE_IDS)
    assert all(entry["credit"] and entry["credit_detail"] and "opt_in" in entry for entry in news)
    bangkok = next(entry for entry in news if entry["id"] == "press-bangkok-post")
    assert (bangkok["enabled"], bangkok["opt_in"]) == (False, True)
    assert (await client.put("/api/settings", json={"news_on": ["press-bangkok-post"]})).status == 200
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["news_on"] == ["press-bangkok-post"]
    assert state["settings"]["news_off"] == ["eia", "gdacs"]
    bangkok = next(entry for entry in state["sources"] if entry["id"] == "press-bangkok-post")
    assert (bangkok["enabled"], bangkok["state"]) == (True, "off")          # the layer is off: nobody asked
    assert client.engine.news.fetcher.requests == 0
