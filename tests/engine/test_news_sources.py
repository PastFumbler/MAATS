"""The news sources and the polite queue, against stand-ins on this PC.

No network: every service is played by a small server on 127.0.0.1 that
answers in the shape of the real one, with made-up headlines, made-up
alerts and made-up counts. Publishers live on example hosts.
"""

import asyncio
import json
import time
from datetime import date, datetime, timedelta, timezone
from email.utils import format_datetime

import pytest
from aiohttp import web

from engine import PLAIN_USER_AGENT
from engine.cameras.base import Busy, SourceError
from engine.news.fetch import Fetcher
from engine.news.sources import LIVE_IDS, OPT_IN_IDS, live_sources
from engine.news.sources.eia import Eia
from engine.news.sources.faa import Faa
from engine.news.sources.gdacs import Gdacs
from engine.news.sources.nga import Nga, issued_at, one_spot, positions
from engine.news.sources.nhc import Nhc
from engine.news.sources.oil import OilPrice, read_prices
from engine.news.sources.portwatch import CHOKEPOINTS, PortWatch, sentence, severity_of
from engine.news.sources.press import FEEDS, PressFeed
from engine.news.sources.usgs import Usgs

NOW = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc).timestamp()
LOCAL = ("127.0.0.1",)


class StandIn:
    """One server that plays any service. `answers` maps a path to what it
    gives: bytes, or a function of the request."""

    def __init__(self):
        self.answers: dict = {}
        self.seen: list[web.Request] = []
        self.times: list[float] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        self.times.append(time.monotonic())
        answer = self.answers.get(request.path)
        if answer is None:
            return web.Response(status=404)
        if callable(answer):
            answer = answer(request)
        if asyncio.iscoroutine(answer):
            answer = await answer
        if isinstance(answer, web.StreamResponse):
            return answer
        return web.Response(body=answer)


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    stand_in.port = server.port
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


# ------------------------------------------------------------ the polite queue

async def test_a_request_names_maats_and_nothing_about_the_user(service, fetcher):
    service.answers["/feed"] = lambda request: web.Response(
        body=b"hello", headers={"Set-Cookie": "track=1; Path=/", "ETag": '"v1"',
                                "Last-Modified": "Tue, 01 Dec 2026 10:00:00 GMT"})
    answer = await fetcher.get(service.base + "/feed", LOCAL)
    assert (answer.changed, answer.body, answer.etag) == (True, b"hello", '"v1"')
    assert answer.modified == "Tue, 01 Dec 2026 10:00:00 GMT"
    await fetcher.get(service.base + "/feed", LOCAL)
    for request in service.seen:
        assert request.headers["User-Agent"] == PLAIN_USER_AGENT
        assert "Cookie" not in request.headers            # no cookies are kept
        assert "Referer" not in request.headers and "From" not in request.headers
        assert "@" not in " ".join(request.headers.values())
    assert fetcher.requests == 2


async def test_nothing_new_is_asked_for_politely(service, fetcher):
    def feed(request):
        if request.headers.get("If-None-Match") == '"v1"':
            return web.Response(status=304)
        return web.Response(body=b"hello", headers={"ETag": '"v1"'})
    service.answers["/feed"] = feed
    first = await fetcher.get(service.base + "/feed", LOCAL)
    second = await fetcher.get(service.base + "/feed", LOCAL, etag=first.etag,
                               modified="Tue, 01 Dec 2026 10:00:00 GMT")
    assert second.changed is False and second.body == b"" and second.etag == '"v1"'
    assert service.seen[1].headers["If-Modified-Since"] == "Tue, 01 Dec 2026 10:00:00 GMT"
    # A validator that could smuggle a header in is not sent back.
    await fetcher.get(service.base + "/feed", LOCAL, etag='"x"\r\nX-Evil: 1')
    assert "If-None-Match" not in service.seen[2].headers and "X-Evil" not in service.seen[2].headers


async def test_only_the_declared_hosts_and_only_https(service, fetcher):
    service.answers["/feed"] = b"hello"
    with pytest.raises(SourceError, match="not one of this source's hosts"):
        await fetcher.get(service.base + "/feed", ("feeds.example.com",))
    strict = Fetcher(gap=0.0)                       # as the engine really runs: https only
    try:
        with pytest.raises(SourceError, match="not https"):
            await strict.get(service.base + "/feed", LOCAL)
    finally:
        await strict.close()
    assert service.seen == []                       # nothing was asked at all


async def test_a_redirect_is_followed_only_to_a_declared_host(service, fetcher):
    service.answers["/old"] = lambda request: web.Response(status=301, headers={"Location": "/new"})
    service.answers["/new"] = b"moved here"
    assert (await fetcher.get(service.base + "/old", LOCAL)).body == b"moved here"
    # "localhost" is this very server under another name: not a declared host, so not followed.
    service.answers["/away"] = lambda request: web.Response(
        status=302, headers={"Location": f"http://localhost:{service.port}/new"})
    asked = len(service.seen)
    with pytest.raises(SourceError, match="not one of this source's hosts"):
        await fetcher.get(service.base + "/away", LOCAL)
    assert len(service.seen) == asked + 1
    service.answers["/loop"] = lambda request: web.Response(status=302, headers={"Location": "/loop"})
    with pytest.raises(SourceError, match="too many times"):
        await fetcher.get(service.base + "/loop", LOCAL)


async def test_refusals_and_slow_down_and_oversize(service, fetcher):
    service.answers["/busy"] = lambda request: web.Response(status=429, headers={"Retry-After": "7200"})
    with pytest.raises(Busy) as busy:
        await fetcher.get(service.base + "/busy", LOCAL)
    assert busy.value.retry_after == 7200.0
    service.answers["/no"] = lambda request: web.Response(status=403)
    with pytest.raises(SourceError) as refused:
        await fetcher.get(service.base + "/no", LOCAL)
    assert refused.value.status == 403
    service.answers["/big"] = b"x" * 5000
    with pytest.raises(SourceError, match="larger than"):
        await fetcher.get(service.base + "/big", LOCAL, max_bytes=4096)
    with pytest.raises(SourceError):
        await fetcher.get("http://127.0.0.1:1/nobody-listens", LOCAL)


async def test_one_request_at_a_time_and_never_two_close_together(service):
    running = most = 0

    async def slow(request):
        nonlocal running, most
        running += 1
        most = max(most, running)
        await asyncio.sleep(0.05)
        running -= 1
        return web.Response(body=b"ok")
    paced = Fetcher(allow_http=True, gap=0.25)
    try:
        service.answers["/a"] = slow
        await asyncio.gather(*(paced.get(service.base + "/a", LOCAL) for _ in range(3)))
    finally:
        await paced.close()
    gaps = [later - earlier for earlier, later in zip(service.times, service.times[1:])]
    assert len(service.times) == 3 and min(gaps) >= 0.24
    assert most == 1


def test_there_is_one_client_and_no_way_round_it():
    # A second client (urllib) existed for one day, to reach a service that did
    # not answer the first. A service that does not answer is not used instead.
    import inspect

    from engine.news import fetch
    assert "plain" not in inspect.signature(Fetcher.get).parameters
    assert not hasattr(Fetcher, "_plain") and not hasattr(fetch, "urllib")


# -------------------------------------------------------------------- the list

def test_the_live_sources_are_the_ones_the_contract_names():
    sources = live_sources()
    assert [source.id for source in sources] == list(LIVE_IDS)
    assert set(LIVE_IDS) == {
        "press-gcaptain", "press-splash247", "press-maritime-executive", "press-marinelink",
        "press-seatrade", "press-joc", "press-container-news", "press-marine-insight",
        "press-air-cargo-news", "press-stat-times", "press-oilprice", "press-loadstar",
        "gdacs", "usgs", "nhc", "nga", "faa", "eia", "portwatch", "oil",
        # 4 December 2026: two official sources and one opt-in press feed.
        "ukmto", "easa", "press-pancanal",
        # 7 December 2026: nineteen press feeds, seven of them opt-in ("More news sources").
        "press-maib", "press-aaib", "press-raib", "press-emsa", "press-baird", "press-ports-europe",
        "press-lng-prime", "press-global-trade", "press-dc-velocity", "press-land-line", "press-cargoforwarder",
        "press-payload-asia", "press-railway-gazette", "press-railfreight", "press-railwaypro",
        "press-transport-topics", "press-logistics-manager", "press-waterways-journal", "press-offshore-engineer",
        # 10 December 2026: two official sources and twenty-seven press feeds, ten of them opt-in ("More news
        # sources (10 December 2026)").
        "tsunami", "eonet", "press-mca", "press-easa-news", "press-ships-and-ports", "press-freight-news",
        "press-maritime-gateway", "press-mpa", "press-manifold-times", "press-logupdate-africa", "press-mercopress",
        "press-mexico-news-daily", "press-tico-times", "press-batimes", "press-agencia-brasil", "press-premium-times",
        "press-africanews", "press-egypt-independent", "press-aa", "press-middle-east-eye",
        "press-ukrinform", "press-err", "press-notes-from-poland", "press-iceland-review", "press-vnexpress",
        "press-bangkok-post", "press-antara", "press-economynext", "press-post-courier",
        # 16 December 2026: World today from Wikipedia's Current events (no items; "World today from Wikipedia").
        "wikipedia",
        # 23 December 2026: the FMCSA rules and the US diesel price ("US trucking news").
        "fmcsa", "diesel-retail"}
    assert len(LIVE_IDS) == 74
    for source in sources:
        assert source.hosts and all("*" not in host for host in source.hosts)
        assert source.link == "" or source.link.startswith("https://")
        assert source.credit and source.credit_detail and "@" not in source.credit_detail
        # Never more often than the contract says.
        least = {"press": 900, "oil": 6 * 3600, "diesel": 6 * 3600, "chokepoint": 86400}.get(source.kind, 900)
        assert source.period >= least
    by_id = {source.id: source for source in sources}
    assert by_id["nhc"].period == by_id["faa"].period == 1800
    assert by_id["nga"].period == by_id["eia"].period == 6 * 3600
    assert by_id["ukmto"].period == 1800 and by_id["easa"].period == 12 * 3600
    assert by_id["press-pancanal"].period == 3600            # Crawl-delay 10, a few items a month
    # Only the NEW personal-use feeds start off; the five older personal-use ones stay on, and so do the
    # new ones without a terms page, as the owner chose.
    assert [source.id for source in sources if source.opt_in] == [
        "ukmto",
        # 23 December 2026: the US diesel price, until the app's own client has read EIA's page.
        "diesel-retail",
        "press-pancanal", "press-railway-gazette", "press-railfreight",
        "press-railwaypro", "press-transport-topics", "press-logistics-manager", "press-waterways-journal",
        "press-offshore-engineer",
        # 10 December 2026: personal-use terms, terms that could not be read, or a news seller without terms.
        "press-mpa", "press-manifold-times", "press-logupdate-africa", "press-africanews",
        "press-egypt-independent", "press-aa", "press-middle-east-eye", "press-bangkok-post", "press-antara",
        "press-economynext"] == list(OPT_IN_IDS)
    for kept_on in ("press-joc", "press-marinelink", "press-seatrade", "press-stat-times", "press-oilprice",
                    "press-marine-insight", "press-baird", "press-global-trade", "press-dc-velocity",
                    "press-land-line", "press-cargoforwarder", "press-payload-asia"):
        assert by_id[kept_on].opt_in is False and by_id[kept_on].period == 900
    # Left out for good.
    everything = " ".join(host for source in sources for host in (*source.hosts, *source.link_hosts))
    for banned in ("gdelt", "google", "bing", "freightwaves", "hellenic", "aircargoweek", "yahoo",
                   "aerotime", "rigzone", "truckinginfo", "portstrategy", "offshore-technology", "ship-technology",
                   # 23 December 2026, US trucking: out on their terms, or they turn programs away.
                   "overdriveonline", "ccjdigital", "fleetowner", "bulktransporter", "trailer-bodybuilders",
                   "americantrucker", "truckingdive", "cdllife", "thetrucker", "fmcsa.dot.gov",
                   "transportation.gov", "govdelivery"):
        assert banned not in everything


def test_every_press_feed_is_https_and_opens_only_its_own_site():
    for source_id, name, url, hosts, link_hosts, home in FEEDS:
        assert url.startswith("https://") and home.startswith("https://")
        assert url.split("/")[2] in hosts and home.split("/")[2] in link_hosts
        assert source_id.startswith("press-") and name


# ------------------------------------------------------------------- the press

def rss(*stories) -> bytes:
    items = "".join(
        f"<item><title>{title}</title><link>{link}</link>"
        + (f"<pubDate>{format_datetime(datetime.fromtimestamp(when, timezone.utc))}</pubDate>"
           if when is not None else "")
        + "<description>BODY TEXT THAT MUST NOT BE KEPT</description></item>"
        for title, link, when in stories)
    return f'<?xml version="1.0"?><rss version="2.0"><channel>{items}</channel></rss>'.encode()


def example_feed(service) -> PressFeed:
    return PressFeed("press-test", "Example Shipping Daily", service.base + "/feed", LOCAL,
                     ("news.example.com",), "https://news.example.com/")


async def test_a_press_feed_gives_headline_source_time_and_place(service, fetcher):
    service.answers["/feed"] = rss(
        ("Dock workers walk out at the Port of Rotterdam", "https://news.example.com/s/1?utm_source=x", NOW - 600),
        ("Container rates ease on Asia to Europe lanes", "https://news.example.com/s/2", NOW - 3600),
        ("New cranes arrive at the Port of Mombasa", "https://news.example.com/s/3", None),
    )
    source = example_feed(service)
    items = await source.fetch(fetcher, NOW)
    first, second, third = items
    assert first.row() == {
        "id": first.id, "kind": "press", "title": "Dock workers walk out at the Port of Rotterdam",
        "source": "Example Shipping Daily", "source_id": "press-test", "also": [],
        "published": NOW - 600, "data_date": None, "tags": ["strike", "port"], "severity": 2,
        "lat": 51.95, "lon": 4.14, "place": "Port of Rotterdam", "located": "headline", "ping": True,
        "link_site": "news.example.com", "sinking": False, "placement": None, "ship_id": None,
        "ship_name": None, "ship_ts": None, "read": False, "symbol": "strike", "storm_name": None}
    assert first.full()["text"] is None and first.full()["credit"] == "Example Shipping Daily"
    assert first.full()["credit_link"] == "https://news.example.com/"
    assert first.link == "https://news.example.com/s/1?utm_source=x"       # held, never sent
    assert (second.tags, second.severity, second.lat, second.ping) == (["trade"], 0, None, False)
    assert (third.place, third.located, third.ping) == ("Port of Mombasa", "headline", False)
    assert third.published == NOW                                           # no time given: first seen
    assert all("BODY" not in json.dumps(item.full()) for item in items)
    assert all(item.leaves == item.published + 7 * 86400 for item in items)


async def test_stories_with_a_bad_link_or_too_old_are_not_kept(service, fetcher):
    service.answers["/feed"] = rss(
        ("Plain http is not kept", "http://news.example.com/s/1", NOW - 60),
        ("Another site is not kept", "https://evil.example.net/s/2", NOW - 60),
        ("A script is not kept", "javascript:alert(1)", NOW - 60),
        ("A number address is not kept", "https://93.184.216.34/s/4", NOW - 60),
        ("Eight days old is not kept", "https://news.example.com/s/5", NOW - 8 * 86400),
        ("From the future is counted as now", "https://news.example.com/s/6", NOW + 5000),
        ("The same story twice", "https://news.example.com/s/7", NOW - 60),
        ("The same story twice", "https://news.example.com/s/7#comments", NOW - 60),
    )
    items = await example_feed(service).fetch(fetcher, NOW)
    assert [item.title for item in items] == ["From the future is counted as now", "The same story twice"]
    assert items[0].published == NOW


async def test_a_press_feed_asks_for_news_only_when_there_is_some(service, fetcher):
    body = rss(("Dock workers walk out at the Port of Rotterdam", "https://news.example.com/s/1", NOW - 60))

    def feed(request):
        if request.headers.get("If-None-Match") == '"a"':
            return web.Response(status=304)
        return web.Response(body=body, headers={"ETag": '"a"'})
    service.answers["/feed"] = feed
    source = example_feed(service)
    assert len(await source.fetch(fetcher, NOW)) == 1
    assert await source.fetch(fetcher, NOW + 900) is None          # "nothing new"
    assert service.seen[1].headers["If-None-Match"] == '"a"'


async def test_a_broken_feed_is_an_error_and_is_asked_for_whole_next_time(service, fetcher):
    service.answers["/feed"] = lambda request: web.Response(body=b"<html>Please enable JavaScript",
                                                            headers={"ETag": '"junk"'})
    source = example_feed(service)
    with pytest.raises(SourceError):
        await source.fetch(fetcher, NOW)
    service.answers["/feed"] = rss(("Rates ease", "https://news.example.com/s/1", NOW - 60))
    assert len(await source.fetch(fetcher, NOW)) == 1
    assert "If-None-Match" not in service.seen[1].headers


async def test_an_air_cargo_publisher_is_placed_at_airports_only(service):
    feed = PressFeed("press-air-cargo-news", "Example Air Cargo", service.base + "/feed", LOCAL,
                     ("aircargo.example.net",), "https://aircargo.example.net/")
    items = feed.read(rss(
        ("Fire closes cargo shed at Shanghai", "https://aircargo.example.net/1", NOW - 60),
        ("Fire closes cargo shed at Heathrow", "https://aircargo.example.net/2", NOW - 60)), NOW)
    assert [(item.place, item.ping) for item in items] == [(None, False), ("Heathrow", True)]
    # A shipping publisher writing about air freight: the city's seaport is not the place either.
    items = example_feed(service).read(rss(
        ("Freighter flights to Shanghai suspended", "https://news.example.com/1", NOW - 60)), NOW)
    assert items[0].place is None and items[0].tags == ["closure", "air"]


# ----------------------------------------------------------------- the alerts

def gdacs_event(**changes):
    properties = {
        "eventtype": "TC", "eventid": 1009001, "name": "Tropical Cyclone TESTONE-26",
        "htmldescription": "Red Tropical Cyclone TESTONE-26 in <b>Testland</b> from: 30 Nov 2026 to: 03 Dec 2026 .",
        "alertlevel": "Red", "iscurrent": "true", "country": "Testland",
        "fromdate": "2026-11-30T00:00:00", "todate": "2026-12-03T06:00:00",
        "datemodified": "2026-12-02T06:00:00", "source": "JTWC",
        "url": {"report": "https://www.gdacs.org/report.aspx?eventid=1009001&episodeid=3&eventtype=TC"},
        "severitydata": {"severitytext": "Hurricane/Typhoon > 74 mph (maximum wind speed of 160 km/h)"}}
    properties.update(changes)
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [116.0, 18.5]},
            "properties": properties}


def test_gdacs_takes_orange_and_red_events_that_are_still_running():
    body = json.dumps({"features": [
        gdacs_event(),
        gdacs_event(eventid=2, eventtype="FL", name="Flood in Testland", alertlevel="Orange"),
        gdacs_event(eventid=3, iscurrent="false"),                       # over
        gdacs_event(eventid=4, alertlevel="Green"),                      # not a warning
        gdacs_event(eventid=5, eventtype="DR"),                          # a kind not asked for
        "junk", {"properties": None},
    ]}).encode()
    red, orange = Gdacs().read(body, NOW)
    assert red.title == "Red alert: Tropical Cyclone TESTONE-26 in Testland"
    assert (red.kind, red.severity, red.tags, red.located, red.ping) == ("alert", 3, ["weather"], "source", True)
    assert (red.lat, red.lon, red.place) == (18.5, 116.0, "Testland")
    assert red.link_site == "www.gdacs.org" and red.link.startswith("https://www.gdacs.org/report.aspx")
    assert red.text.split("\n") == [
        "Red Tropical Cyclone TESTONE-26 in Testland from: 30 Nov 2026 to: 03 Dec 2026 .",
        "Hurricane/Typhoon > 74 mph (maximum wind speed of 160 km/h)",
        "From 30 Nov 2026 to 3 Dec 2026 (UTC).", "Reported to GDACS by JTWC.", "GDACS alert level: Red."]
    assert red.credit == "GDACS. Produced automatically; not for decisions without confirmation."
    assert red.credit_link == "https://www.gdacs.org/"
    assert red.published == datetime(2026, 12, 2, 6, 0, tzinfo=timezone.utc).timestamp()
    assert (orange.severity, orange.title) == (2, "Orange alert: Flood in Testland")
    assert red.id != orange.id and red.id.startswith("n:gdacs:")
    # A storm may stay 30 days, anything else 7.
    assert red.leaves - orange.leaves == 23 * 86400


def test_gdacs_drops_a_link_that_leads_elsewhere_and_refuses_junk():
    body = json.dumps({"features": [gdacs_event(url={"report": "https://evil.example.net/x"})]}).encode()
    (item,) = Gdacs().read(body, NOW)
    assert item.link is None and item.link_site is None and item.text   # the text stays, the button goes
    for junk in (b"", b"<html>", b"[]", b'{"features": 5}'):
        with pytest.raises(SourceError):
            Gdacs().read(junk, NOW)


def quake(event_id, magnitude, **changes):
    properties = {"mag": magnitude, "place": "120 km E of Testville, Testland",
                  "time": (NOW - 5400) * 1000, "url": f"https://earthquake.usgs.gov/earthquakes/eventpage/{event_id}",
                  "alert": "green", "tsunami": 0, "status": "reviewed", "magType": "mww",
                  "type": "earthquake"}
    properties.update(changes)
    return {"type": "Feature", "id": event_id, "properties": properties,
            "geometry": {"type": "Point", "coordinates": [142.4, 38.3, 30.2]}}


def test_usgs_takes_magnitude_six_and_more():
    body = json.dumps({"features": [
        quake("us1", 5.9), quake("us2", 6.4), quake("us3", 7.1, tsunami=1),
        quake("us4", 6.6, type="explosion"), quake("us5", None), quake("us6", "big"), "junk",
    ]}).encode()
    warning, severe = Usgs().read(body, NOW)
    assert warning.title == "Earthquake of magnitude 6.4, 120 km E of Testville, Testland"
    # USGS itself expects no damage ("green"): both are in the list, with their position, without a
    # circle, whatever the magnitude. The tsunami mark (set for every large earthquake in an ocean
    # region) is explained in the text and raises nothing.
    assert (warning.severity, severe.severity) == (0, 0)
    assert (warning.lat, warning.lon, warning.located, warning.ping) == (38.3, 142.4, "source", False)
    assert severe.ping is False
    assert warning.published == NOW - 5400 and warning.link_site == "earthquake.usgs.gov"
    assert warning.text.split("\n") == [
        "Magnitude 6.4 (mww).", "Where: 120 km E of Testville, Testland.", "Depth: 30 km.",
        "Time: 2 Dec 2026, 10:30 UTC.", "USGS estimate of the damage (PAGER): green.",
        "Status of the figures: reviewed."]
    assert "does not say that there is a tsunami" in severe.text and "tsunami" not in warning.text
    assert warning.leaves == warning.published + 7 * 86400
    with pytest.raises(SourceError):
        Usgs().read(b"not json", NOW)


def test_an_earthquake_is_as_severe_as_usgs_says_the_damage_is():
    from engine.news.sources.usgs import severity_of
    # PAGER decides; the magnitude is only a floor while there is no PAGER level yet.
    assert [severity_of(7.4, alert, False) for alert in ("green", "yellow", "orange", "red")] == [0, 1, 2, 3]
    assert [severity_of(magnitude, None, False) for magnitude in (6.0, 6.9, 7.0, 8.2)] == [0, 0, 1, 1]
    assert severity_of(6.1, "green", True) == 1                     # a place of the list within 100 km
    assert severity_of(7.9, "RED", True) == 3 and severity_of(6.5, "purple", False) == 0
    body = json.dumps({"features": [
        quake("far", 7.4, place="295 km W of Nowhere Island", tsunami=1),     # green, open sea, "tsunami" mark
        quake("deep", 6.8, alert="orange"),
        quake("fresh", 7.2, alert=None),
        # 20 km from the Port of Rotterdam of MAATS's own place list: a notice although "green".
        {**quake("near", 6.2), "geometry": {"type": "Point", "coordinates": [4.4, 52.0, 10.0]}},
    ]}).encode()
    far, deep, fresh, near = Usgs().read(body, NOW)
    assert [(item.severity, item.ping) for item in (far, deep, fresh, near)] == [
        (0, False), (2, True), (1, True), (1, True)]
    assert "km from Port of Rotterdam (reckoned by Planeteer - MAATS)." in near.text
    assert "km from" not in far.text


def test_one_absurd_time_costs_one_earthquake_not_the_whole_answer():
    odd = [quake("a", 6.5, time=-1e30), quake("b", 6.5, time=float("nan")), quake("c", 6.5, time=1e30),
           quake("d", 6.5, time="yesterday"), quake("e", 6.5, time=0), quake("ok", 6.5, alert="yellow")]
    body = json.dumps({"features": odd}).encode()
    items = Usgs().read(body, NOW)
    # (A time in the far future is taken as "now": the engine never shows an item from the future.)
    assert [item.key for item in items] == ["c", "ok"] and items[0].published == NOW
    # Absurd positions cost the position only.
    lost = {**quake("p", 6.5, alert="red"), "geometry": {"type": "Point", "coordinates": [999, 999]}}
    (item,) = Usgs().read(json.dumps({"features": [lost]}).encode(), NOW)
    assert (item.lat, item.lon, item.ping) == (None, None, False)


def test_one_absurd_date_costs_gdacs_nothing_but_that_date():
    odd = [gdacs_event(eventid=1, fromdate="0001-01-01T00:00:00", todate="9999-12-31T23:59:59",
                       datemodified="0001-01-01T00:00:00"),
           gdacs_event(eventid=2, fromdate="not a date", todate=None, datemodified=5),
           gdacs_event(eventid=3)]
    items = Gdacs().read(json.dumps({"features": odd}).encode(), NOW)
    assert len(items) == 3 and all(item.published <= NOW for item in items)
    assert all(NOW <= item.leaves <= NOW + 40 * 86400 for item in items)


async def test_gdacs_is_asked_every_half_hour_and_only_if_changed(service, fetcher):
    def events(request):
        if request.headers.get("If-None-Match") == '"g1"':
            return web.Response(status=304)
        return web.json_response({"features": [gdacs_event()]}, headers={"ETag": '"g1"'})
    service.answers["/events"] = events
    source = Gdacs()
    source.url, source.hosts = service.base + "/events", LOCAL
    assert source.period == 30 * 60
    assert len(await source.fetch(fetcher, NOW)) == 1
    assert await source.fetch(fetcher, NOW + 1800) is None          # "nothing new": what is held stands
    assert service.seen[1].headers["If-None-Match"] == '"g1"'


def test_nhc_storms_by_their_class():
    def storm(storm_id, name, kind, **more):
        return {"id": storm_id, "name": name, "classification": kind, "intensity": "90",
                "pressure": "968", "latitudeNumeric": 25.4, "longitudeNumeric": -71.2,
                "movementDir": 315, "movementSpeed": 12, "lastUpdate": "2026-12-02T09:00:00.000Z",
                "publicAdvisory": {"advNum": "012", "url": "https://www.nhc.noaa.gov/text/MIATCPAT5.shtml"},
                **more}
    body = json.dumps({"activeStorms": [
        storm("al052026", "Testone", "HU"), storm("al062026", "Testtwo", "TS"),
        storm("ep072026", "Seven", "TD"), storm("al082026", "Nowhere", "HU", latitudeNumeric=None),
        "junk"]}).encode()
    hurricane, tropical, depression = Nhc().read(body, NOW)
    assert (hurricane.title, hurricane.severity) == ("Hurricane Testone", 3)
    assert (tropical.title, tropical.severity) == ("Tropical storm Testtwo", 2)
    assert (depression.title, depression.severity) == ("Tropical depression Seven", 1)
    assert hurricane.text.split("\n") == [
        "Hurricane Testone, at 25.4 N, 71.2 W.", "Highest sustained wind: 90 knots.",
        "Lowest pressure: 968 mb.", "Moving towards 315 degrees at 12 knots.",
        "Public advisory number 012."]
    assert (hurricane.lat, hurricane.lon, hurricane.ping) == (25.4, -71.2, True)
    assert hurricane.link_site == "www.nhc.noaa.gov" and "Not an official NOAA product" in hurricane.credit
    assert Nhc().read(b'{"activeStorms": []}', NOW) == []
    with pytest.raises(SourceError):
        Nhc().read(b'{"storms": []}', NOW)


WARNINGS = b"""HYDROLANT IN FORCE AS OF 021100Z DEC 26.

A notice about how to receive these warnings,
which is not a warning.

020830Z DEC 26
HYDROLANT 9001/26(24).
NORTH ATLANTIC.
GULF OF TESTING.
DNC 09.
1. DERELICT M/V EXAMPLE STAR ADRIFT IN
   36-00.00N 006-30.00W AT 020600Z DEC.
2. CANCEL THIS MSG 050830Z DEC 26.

011200Z DEC 26
HYDROLANT 9002/26.
SOUTH ATLANTIC.
1. SURVEY OPERATIONS IN PROGRESS BY M/V EXAMPLE SURVEYOR
   IN AREA BOUND BY 10-00.00S 020-00.00W, 11-00.00S 021-00.00W.

301000Z NOV 26
HYDROLANT 9003/26.
EASTERN MEDITERRANEAN.
HAZARDOUS OPERATIONS, MISSILE FIRING 01 THRU 05 DEC
IN AREA BOUND BY
34-00.00N 030-00.00E, 34-00.00N 031-00.00E,
35-00.00N 031-00.00E, 35-00.00N 030-00.00E.

011500Z DEC 26
HYDROLANT 9004/26.
NORTH ATLANTIC.
1. ICEBERGS AND MINES REPORTED IN:
   A. 53-36.00S 036-23.00W.
   B. 10-00.00N 040-00.00W.

151200Z NOV 26
HYDROLANT 9005/26.
RED SEA.
VESSEL ATTACKED IN 14-30.00N 042-00.00E.

011600Z DEC 26
HYDROLANT 9006/26.
NORTH SEA.
UNLIT BUOY ADRIFT, POSITION NOT KNOWN.
"""


def test_nga_warning_times_and_positions():
    assert issued_at("011404Z DEC 26") == datetime(2026, 12, 1, 14, 4, tzinfo=timezone.utc).timestamp()
    assert issued_at("321404Z DEC 26") is None and issued_at("011404Z XXX 26") is None
    assert positions("IN 53-36.00S 036-23.00W AND 04-33.71N 050-01.26E.") == [
        (pytest.approx(-53.6), pytest.approx(-36.3833, abs=1e-3)),
        (pytest.approx(4.5618, abs=1e-3), pytest.approx(50.021, abs=1e-3))]
    assert positions("PHONE 3512 9628 1777, 95-00.00N 190-00.00W") == []
    assert one_spot([(34.0, 30.0), (34.0, 31.0), (35.0, 31.0), (35.0, 30.0)]) == (34.5, 30.5)
    assert one_spot([(-53.6, -36.4), (10.0, -40.0)]) == (-53.6, -36.4)     # far apart: the first
    assert one_spot([]) is None


def test_nga_takes_only_the_warnings_that_touch_cargo():
    items = Nga().read(WARNINGS, NOW)
    assert [item.key for item in items] == ["HYDROLANT 9001/26", "HYDROLANT 9003/26",
                                            "HYDROLANT 9004/26", "HYDROLANT 9005/26"]
    adrift, firing, mines, attack = items
    assert adrift.title == ("Navigation warning: a vessel or object adrift, wrecked or in distress, "
                            "North Atlantic (HYDROLANT 9001/26)")
    assert (adrift.kind, adrift.severity, adrift.tags, adrift.located) == ("alert", 1, ["accident"], "source")
    assert (adrift.lat, adrift.lon, adrift.place) == (36.0, -6.5, "North Atlantic, Gulf of Testing")
    assert adrift.text.startswith("020830Z DEC 26\nHYDROLANT 9001/26(24).\nNORTH ATLANTIC.")
    assert adrift.text.endswith("2. CANCEL THIS MSG 050830Z DEC 26.")
    assert adrift.link is None and adrift.link_site is None
    assert adrift.credit == "NGA Maritime Safety Information. Not for navigation."
    assert adrift.published == datetime(2026, 12, 2, 8, 30, tzinfo=timezone.utc).timestamp()
    assert adrift.leaves == datetime(2026, 12, 5, 8, 30, tzinfo=timezone.utc).timestamp()   # when it is cancelled
    assert (firing.tags, firing.lat, firing.lon) == (["security"], 34.5, 30.5)    # the middle of the area
    assert "hazardous operations" in firing.title
    assert (mines.tags, mines.lat) == (["security"], -53.6) and "mines reported" in mines.title
    assert "an attack or piracy reported" in attack.title and attack.place == "Red Sea"


async def test_nga_reads_five_lists_keeps_a_week_and_survives_a_missing_file(service, fetcher):
    service.answers["/nga/DailyMemLAN.txt"] = lambda request: web.Response(body=WARNINGS, headers={"ETag": '"l1"'})
    service.answers["/nga/DailyMemPAC.txt"] = (WARNINGS.replace(b"HYDROLANT", b"HYDROPAC"))
    source = Nga()
    source.base, source.hosts = service.base + "/nga/", LOCAL
    items = await source.fetch(fetcher, NOW)
    assert [request.path.rsplit("/", 1)[1] for request in service.seen] == [
        "DailyMemLAN.txt", "DailyMemPAC.txt", "DailyMemIV.txt", "DailyMemXII.txt", "DailyMemARC.txt"]
    # Three of four from each of the two files: the attack of 15 November is over a week old.
    assert sorted(item.key for item in items) == [
        "HYDROLANT 9001/26", "HYDROLANT 9003/26", "HYDROLANT 9004/26",
        "HYDROPAC 9001/26", "HYDROPAC 9003/26", "HYDROPAC 9004/26"]
    assert [item.published for item in items] == sorted((item.published for item in items), reverse=True)
    # Next time the first file says "nothing new": what it gave before is still counted.
    service.answers["/nga/DailyMemLAN.txt"] = lambda request: web.Response(
        status=304 if request.headers.get("If-None-Match") == '"l1"' else 500)
    assert len(await source.fetch(fetcher, NOW + 6 * 3600)) == 6
    # Later the cancelled warnings are gone.
    later = datetime(2026, 12, 6, tzinfo=timezone.utc).timestamp()
    assert "HYDROLANT 9001/26" not in [item.key for item in await source.fetch(fetcher, later)]
    # Every file failing is a failure of the source.
    service.answers.clear()
    with pytest.raises(SourceError):
        await Nga.fetch(_pointed(Nga(), service), fetcher, NOW)


async def test_nga_asked_to_slow_down_asks_nothing_more_that_round(service, fetcher):
    service.answers["/nga/DailyMemLAN.txt"] = lambda request: web.Response(
        status=429, headers={"Retry-After": "3600"})
    with pytest.raises(Busy) as refused:
        await Nga.fetch(_pointed(Nga(), service), fetcher, NOW)
    assert refused.value.retry_after == 3600
    assert [request.path for request in service.seen] == ["/nga/DailyMemLAN.txt"]   # one, not five
    # A server that cannot be reached at all: one try, not five.
    fetcher.requests = 0
    unreachable = Nga()
    unreachable.base, unreachable.hosts = "http://127.0.0.1:9/nga/", LOCAL
    with pytest.raises(SourceError, match="could not reach|did not answer"):
        await unreachable.fetch(fetcher, NOW)
    assert fetcher.requests == 1
    # A file the server does not have (404) is skipped; the next one is still read.
    service.seen.clear()
    service.answers["/nga/DailyMemLAN.txt"] = lambda request: web.Response(status=404)
    service.answers["/nga/DailyMemPAC.txt"] = b""
    await Nga.fetch(_pointed(Nga(), service), fetcher, NOW)
    assert len(service.seen) == 5



async def test_a_headline_about_a_counted_chokepoint_stands_where_the_count_stands(service, fetcher):
    service.answers["/feed"] = rss(
        ("Two tankers hit near the Strait of Hormuz", "https://news.example.com/s/1", NOW - 600),
        ("Bulk carrier strikes pier at the Port of Rotterdam", "https://news.example.com/s/2", NOW - 700),
    )
    hormuz, rotterdam = await example_feed(service).fetch(fetcher, NOW)
    counted = CHOKEPOINTS["chokepoint6"]
    assert counted[0] == "Strait of Hormuz" and (hormuz.lat, hormuz.lon) == (counted[1], counted[2])
    assert (hormuz.place, hormuz.located, hormuz.severity, hormuz.ping) == (
        "Strait of Hormuz", "headline", 2, True)            # something happened: a warning
    assert (rotterdam.lat, rotterdam.lon, rotterdam.severity) == (51.95, 4.14, 1)   # a notice

def _pointed(source, service):
    source.base, source.hosts = service.base + "/nga/", LOCAL
    return source


FAA = b"""<AIRPORT_STATUS_INFORMATION><Update_Time>Wed Dec 2 12:00:00 2026 GMT</Update_Time>
<Dtd_File>http://www.fly.faa.gov/AirportStatus.dtd</Dtd_File>
<Delay_type><Name>Ground Delay Programs</Name><Ground_Delay_List>
 <Ground_Delay><ARPT>MEM</ARPT><Reason>thunderstorms</Reason><Avg>1 hour and 5 minutes</Avg><Max>2 hours</Max></Ground_Delay>
 <Ground_Delay><ARPT>ZZZ</ARPT><Reason>wind</Reason><Avg>10 minutes</Avg><Max>20 minutes</Max></Ground_Delay>
</Ground_Delay_List></Delay_type>
<Delay_type><Name>Ground Stops</Name><Ground_Stop_List>
 <Program><ARPT>SDF</ARPT><Reason>equipment outage</Reason><End_Time>2:30 pm EST</End_Time></Program>
</Ground_Stop_List></Delay_type>
<Delay_type><Name>Airport Closures</Name><Airport_Closure_List>
 <Airport><ARPT>LAX</ARPT><Reason>!LAX 05/277 LAX AD AP CLSD TO NON SKED TRANSIENT GA ACFT</Reason></Airport>
</Airport_Closure_List></Delay_type></AIRPORT_STATUS_INFORMATION>"""


def test_faa_ground_stops_and_delay_programmes_at_known_airports():
    source = Faa()
    delay, stop = source.read(FAA, NOW)
    assert delay.title == "Ground delay programme at Memphis (MEM): thunderstorms"
    # A delay programme is routine: in the list with its position, without a circle.
    assert (delay.tags, delay.severity, delay.place) == (["weather", "air"], 0, "Memphis (MEM)")
    assert (delay.lat, delay.lon, delay.located, delay.ping) == (35.04, -89.98, "source", False)
    assert (stop.severity, stop.ping) == (1, True)              # a ground stop is a notice on the map
    assert "Average delay: 1 hour and 5 minutes. Longest: 2 hours." in delay.text
    assert stop.title == "Ground stop at Louisville (SDF): equipment outage"
    assert stop.tags == ["closure", "air"] and "Expected to last until 2:30 pm EST." in stop.text
    assert stop.link_site == "nasstatus.faa.gov" and stop.published == NOW
    # Asked again later it is the same item, first seen when it was first seen.
    again = source.read(FAA, NOW + 1800)
    assert [item.id for item in again] == [delay.id, stop.id] and again[0].published == NOW
    # Still listed a day later: dropped all the same.
    assert source.read(FAA, NOW + 90000) == []
    with pytest.raises(SourceError):
        Faa().read(b'<!DOCTYPE x [<!ENTITY a "b">]><AIRPORT_STATUS_INFORMATION/>', NOW)
    with pytest.raises(SourceError):
        Faa().read(b"not xml", NOW)


def test_eia_articles_about_oil_and_fuel_are_shown_with_their_text():
    def item(title, text, days_ago, link):
        when = format_datetime(datetime.fromtimestamp(NOW - days_ago * 86400, timezone.utc))
        return (f"<item><title>{title}</title><link>{link}</link><pubDate>{when}</pubDate>"
                f"<description>{text}</description></item>")
    body = ("<rss><channel>"
            + item("Test island imports fuel by sea", "A made-up paragraph about tankers &#8212; and jet fuel.",
                   1, "https://www.eia.gov/todayinenergy/detail.php?id=1")
            + item("Electricity generation doubled", "A made-up paragraph about power plants.",
                   2, "https://www.eia.gov/todayinenergy/detail.php?id=2")
            + item("Old crude oil story", "About crude oil.", 9, "https://www.eia.gov/todayinenergy/detail.php?id=3")
            + item("Diesel prices rise", "About diesel.", 3, "http://www.eia.gov/todayinenergy/detail.php?id=4")
            + "</channel></rss>").encode()
    fuel, diesel = Eia().read(body, NOW)
    assert (fuel.kind, fuel.severity, fuel.ping, fuel.lat) == ("alert", 0, False, None)
    assert fuel.tags == ["oil", "trade"] and fuel.title == "Test island imports fuel by sea"
    assert fuel.text == "A made-up paragraph about tankers — and jet fuel."
    assert fuel.credit == "Source: U.S. Energy Information Administration (1 Dec 2026)."
    assert fuel.link_site == "www.eia.gov"
    # A plain http link is not kept: the item keeps its text and loses its button.
    assert diesel.link is None and diesel.link_site is None and diesel.text == "About diesel."


# -------------------------------------------------------------- the chokepoints

def counts(per_day: dict, last: date, days=10) -> list[dict]:
    return [{"attributes": {"date": (last - timedelta(days=back)).isoformat(), "portid": portid,
                            "n_total": ships}}
            for portid, ships in per_day.items() for back in range(days)]


def test_the_sentence_and_the_severity_of_a_chokepoint():
    assert sentence("Suez Canal", 31.2, 0.55) == \
        "Suez Canal: 31 ships a day last week, 45 % below the same week a year ago"
    assert sentence("Strait of Hormuz", 12, 0.32) == \
        "Strait of Hormuz: 12 ships a day last week, 68 % below the same week a year ago"
    assert sentence("Panama Canal", 34, 0.97) == "Panama Canal: 34 ships a day last week, about the same as a year ago"
    assert sentence("Dover Strait", 160, 1.25) == \
        "Dover Strait: 160 ships a day last week, 25 % above the same week a year ago"
    assert sentence("Oresund", 50, None) == "Oresund: 50 ships a day last week"
    assert sentence("Strait of Hormuz", 1.4, 0.03) == (
        "Strait of Hormuz: 1 ship a day last week, 97 % below the same week a year ago")
    assert [severity_of(share) for share in (0.49, 0.5, 0.69, 0.7, 1.0, 1.4, None)] == [3, 2, 2, 0, 0, 0, 0]


async def test_portwatch_asks_twice_and_works_out_its_own_facts(service, fetcher):
    last = date(2026, 11, 29)
    now_counts = {"chokepoint1": 31, "chokepoint2": 34, "chokepoint6": 12, "chokepoint10": 50,
                  "chokepoint999": 5}
    then_counts = {"chokepoint1": 56, "chokepoint2": 35, "chokepoint6": 38}

    def query(request):
        where = request.query["where"]
        year_before = "2025" in where
        rows = counts(then_counts, last - timedelta(days=364)) if year_before else counts(now_counts, last)
        if not year_before:
            # The newest day is still being counted: one ship so far at Suez.
            for row in rows:
                if row["attributes"] == {"date": "2026-11-29", "portid": "chokepoint1", "n_total": 31}:
                    row["attributes"]["n_total"] = 1
        return web.json_response({"features": rows})
    service.answers["/query"] = query
    source = PortWatch()
    source.api, source.hosts = service.base + "/query", LOCAL
    items = {item.place: item for item in await source.fetch(fetcher, NOW)}
    assert len(service.seen) == 2                           # two requests, never more
    for request in service.seen:
        where = request.query["where"]
        assert all(f"'{portid}'" in where for portid in CHOKEPOINTS)   # always by chokepoint ...
        assert "date >= DATE '" in where and "date <= DATE '" in where  # ... and by date
        assert request.query["outFields"] == "date,portid,n_total"
    assert "2026-11-14" in service.seen[0].query["where"] and "2026-12-02" in service.seen[0].query["where"]
    assert "2025-11-30" in service.seen[1].query["where"]   # 29 Nov 2026 less 364 days: the same weekday

    suez = items["Suez Canal"]
    assert suez.title == "Suez Canal: 31 ships a day last week, 45 % below the same week a year ago"
    assert (suez.kind, suez.severity, suez.tags, suez.located, suez.ping) == (
        "chokepoint", 2, ["chokepoint"], "fixed", True)
    # The newest day listed (29 Nov, 1 ship so far) is left out: the week ends on the 28th.
    assert suez.data_date == "2026-11-28" and suez.link is None
    assert suez.published == datetime(2026, 11, 29, tzinfo=timezone.utc).timestamp()   # the end of the last day
    assert suez.text.split("\n")[:4] == [
        "Last 7 days counted: 31 ships a day on average (217 in all).",
        "Days counted: 22 Nov 2026 to 28 Nov 2026.",
        "The same days a year before: 56 ships a day on average.",
        "Left out: 29 Nov 2026, the newest day PortWatch lists (1 ship so far). "
        "The newest day is often still being counted."]
    assert suez.credit == ("Source: International Monetary Fund, PortWatch. "
                           "The comparison is calculated by Planeteer - MAATS.")
    assert suez.credit_link == "https://portwatch.imf.org/"
    assert (items["Strait of Hormuz"].severity, items["Strait of Hormuz"].ping) == (3, True)
    panama = items["Panama Canal"]
    assert panama.title.endswith("about the same as a year ago") and (panama.severity, panama.ping) == (0, False)
    oresund = items["Oresund"]                              # nothing to compare with: still a fact
    assert oresund.title == "Oresund: 50 ships a day last week" and oresund.severity == 0
    assert "No counts of a year before" in oresund.text
    assert set(items) == {"Suez Canal", "Panama Canal", "Strait of Hormuz", "Oresund"}
    assert suez.id.startswith("n:portwatch:")


async def test_portwatch_failures(service, fetcher):
    source = PortWatch()
    source.api, source.hosts = service.base + "/query", LOCAL
    service.answers["/query"] = lambda request: web.json_response({"error": {"code": 400}})
    with pytest.raises(SourceError, match="refused"):
        await source.fetch(fetcher, NOW)
    service.answers["/query"] = lambda request: web.json_response({"features": []})
    with pytest.raises(SourceError, match="no counts"):
        await source.fetch(fetcher, NOW)
    # Too few days counted: no item rather than an average of almost nothing.
    few = {"chokepoint1": {date(2026, 11, 29): 40, date(2026, 11, 28): 41}}
    assert source.work_out(few, {}, NOW) == []


# -------------------------------------------------------------------- the oil

def week(words: str, *cells: str) -> str:
    """One row of the history page as EIA writes it: the week, then Monday to Friday."""
    return ("<tr> <td class='B6'>&nbsp;&nbsp;" + words + "</td>\n"
            + "".join(f" <td class='B3'>{cell}</td>\n" for cell in cells) + " </tr>\n")


# (Made-up figures in the page's real layout.)
PAGE = ("<!DOCTYPE HTML><html><body><table>\n"
        + week("2025 Dec-29 to Jan- 2", "70.10", "70.20", "", "", "70.50")
        + week("2026 Nov-16 to Nov-20", "92.90", "92.94", "92.88", "95.17", "92.76")
        + week("2026 Nov-23 to Nov-27", "91.20", "91.80", "", "", "")
        + "</table><td class='F2'>Release Date: 11/25/2026</td></body></html>").encode()


def test_oil_rows_with_a_figure():
    rows = read_prices(PAGE)
    assert rows[-3:] == [("2026-11-20", 92.76), ("2026-11-23", 91.2), ("2026-11-24", 91.8)]
    # A week that runs over the turn of the year: Friday is 2 January of the next year.
    assert rows[:3] == [("2025-12-29", 70.1), ("2025-12-30", 70.2), ("2026-01-02", 70.5)]
    assert read_prices(b"<html>blocked</html>") == [] and read_prices(b"") == []
    # Figures that cannot be a price, and a date that is no date, give nothing.
    assert read_prices(week("2026 Nov-23 to Nov-27", "-5", "99999", "NA", "W", "0").encode()) == []
    assert read_prices(week("2026 Foo-23 to Foo-27", "80.00").encode()) == []
    assert read_prices(week("2026 Feb-31 to Mar- 4", "80.00").encode()) == []


async def test_the_oil_price_is_the_newest_figure_with_its_date(service, fetcher):
    def page(request):
        if request.headers.get("If-None-Match") == '"w48"':
            return web.Response(status=304)
        return web.Response(body=PAGE, content_type="text/html", headers={"ETag": '"w48"'})
    service.answers["/dnav/pet/hist/RBRTED.htm"] = page
    source = OilPrice()
    source.url, source.hosts = service.base + "/dnav/pet/hist/RBRTED.htm", LOCAL
    assert await source.fetch(fetcher, NOW) == []           # the price is not an item of the list
    assert source.oil == {"brent": 91.8, "previous": 91.2, "date": "2026-11-24",
                          "credit": "U.S. Energy Information Administration",
                          "link": "https://www.eia.gov/dnav/pet/hist/RBRTED.htm"}
    assert source.oil_changed is True
    (request,) = service.seen
    assert request.headers["User-Agent"] == PLAIN_USER_AGENT
    assert request.query_string == ""                       # no key, no question at all
    source.oil_changed = False
    # Asked again: "only if changed", and the answer "not changed" changes nothing.
    assert await source.fetch(fetcher, NOW + 6 * 3600) is None
    assert service.seen[1].headers["If-None-Match"] == '"w48"'
    assert source.oil_changed is False and source.oil["brent"] == 91.8
    # A page without the table (a new layout, a block page): said so, the older figure kept,
    # and the whole page is asked for again next time.
    service.answers["/dnav/pet/hist/RBRTED.htm"] = b"<html>new layout</html>"
    source._etag = None
    with pytest.raises(SourceError, match="no price"):
        await source.fetch(fetcher, NOW)
    assert source.oil["brent"] == 91.8


def test_the_oil_price_comes_from_its_publisher_and_from_nobody_else():
    source = OilPrice()
    assert source.hosts == ("www.eia.gov",) and source.link_hosts == ("www.eia.gov",)
    assert "fred" not in (source.url + source.credit + source.credit_detail).lower()
