"""The sources added on 4 December 2026 (UKMTO, EASA, the Panama Canal
Authority's feed) and the nineteen press feeds added on 7 December 2026,
against stand-ins on this PC.

No network: every service is played by a small server on 127.0.0.1 that
answers in the shape of the real one. Every incident, place, ship, bulletin
and headline is made up ("Testland Strait", "MV EXAMPLE STAR").
"""

import json
import time
from datetime import datetime, timezone
from email.utils import format_datetime

import pytest
from aiohttp import web

from engine import PLAIN_USER_AGENT
from engine.cameras.base import Busy, SourceError
from engine.news.fetch import Fetcher
from engine.news.sources import LIVE_IDS, OPT_IN_IDS, live_sources
from engine.news.sources.easa import Easa, day_end, moment_of, point_of
from engine.news.sources.portwatch import CHOKEPOINTS
from engine.news.sources.press import FEEDS, PERIODS, PressFeed, press_feeds
from engine.news.sources.ukmto import Ukmto, position_of, when_of

NOW = datetime(2026, 12, 4, 12, 0, tzinfo=timezone.utc).timestamp()
HOUR, DAY = 3600.0, 86400.0
LOCAL = ("127.0.0.1",)
OGL = "UKMTO. Contains public sector information licensed under the Open Government Licence v3.0."
EASA_CREDIT = ("Source: European Union Aviation Safety Agency (EASA), Conflict Zone Information Bulletin. "
               "Advice to airlines; not for flight planning.")


def iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class StandIn:
    def __init__(self):
        self.answers: dict = {}
        self.seen: list[web.Request] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        answer = self.answers.get(request.path)
        if answer is None:
            return web.Response(status=404)
        if callable(answer):
            answer = answer(request)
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
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


# ----------------------------------------------------------------------- UKMTO

def incident(number=1, kind="Attack", colour="Red", at=NOW - 2 * HOUR, lat=12.5, lon=43.5, **more) -> dict:
    row = {"incidentIssuer": "UKMTO", "incidentNumber": number, "utcDateOfIncident": iso(at),
           "utcDateCreated": iso(at - 600), "pinColour": colour, "incidentTypeName": kind,
           "incidentTypeLevel": 1, "locationLatitude": lat, "locationLongitude": lon,
           "region": "IO", "place": "Testland Strait", "vesselName": "MV EXAMPLE STAR",
           "vesselType": "Bulk Carrier ", "otherDetails": f"UKMTO WARNING {number}-26 - {kind.upper()}\r\n"
           "This is made-up test data. A vessel reported an incident 20NM south of Testport.\r\n"
           "Vessels are advised to transit with caution.\r\n", "hideFromTicker": False}
    row.update(more)
    return row


def ukmto_body(*rows) -> bytes:
    return json.dumps(list(rows)).encode()


def test_ukmto_gives_one_located_security_item_per_incident():
    body = ukmto_body(
        incident(1, "Attack", "Red", NOW - 1 * HOUR),
        incident(2, "Hijack", "Red", NOW - 2 * HOUR, lat="13.25", lon="44.75"),
        incident(3, "Suspicious Activity", "Yellow", NOW - 3 * HOUR),
        incident(4, "Attempted Boarding", "Yellow", NOW - 4 * HOUR),
        incident(5, "Advisory", "Yellow", NOW - 5 * HOUR, place="", region="Gulf of Testland"),
    )
    items = Ukmto().read(body, NOW)
    assert [item.title for item in items] == [
        "UKMTO attack: Testland Strait", "UKMTO hijack: Testland Strait",
        "UKMTO suspicious activity: Testland Strait", "UKMTO attempted boarding: Testland Strait",
        "UKMTO advisory: Gulf of Testland"]
    assert [item.severity for item in items] == [2, 2, 1, 1, 1]
    assert [item.symbol for item in items] == ["security", "piracy", "piracy", "piracy", "security"]
    for item in items:
        assert (item.kind, item.tags, item.located, item.ping) == ("alert", ["security"], "source", True)
        assert item.credit == OGL and item.credit_link == "https://www.ukmto.org/"
        assert item.link == "https://www.ukmto.org/recent-incidents" and item.link_site == "www.ukmto.org"
        assert item.leaves == item.published + 7 * DAY
        assert item.text.startswith("UKMTO WARNING") and "This is made-up test data." in item.text
        assert "MV EXAMPLE STAR" not in item.title                  # the vessel's name never in the title
    assert items[0].text.endswith("Reported to UKMTO as: Attack, Bulk Carrier.")
    assert (items[0].lat, items[0].lon, items[0].place) == (12.5, 43.5, "Testland Strait")
    assert (items[1].lat, items[1].lon) == (13.25, 44.75)            # numbers written as text
    assert items[0].published == NOW - HOUR
    # The source's own words for what it is.
    source = Ukmto()
    assert source.hosts == ("sccd.royalnavy.mod.uk",) and source.link_hosts == ("www.ukmto.org",)
    assert source.url == "https://sccd.royalnavy.mod.uk/api/ukmto/all" and source.period == 1800
    assert "Open Government Licence v3.0" in source.credit_detail
    assert "not associated with or endorsed by UKMTO" in source.credit_detail
    assert "www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" in source.credit_detail


def test_ukmto_reads_its_times_in_every_form_and_keeps_a_week():
    forms = ["2026-12-04T09:30:00Z", "2026-12-04T09:30:00", "2026-12-04T09:30:00.000Z",
             "2026-12-04T09:30:00+00:00", "2026-12-04T09:30:00.1234567Z"]
    expected = datetime(2026, 12, 4, 9, 30, tzinfo=timezone.utc).timestamp()
    assert [when_of(form) for form in forms] == pytest.approx([expected] * 5)
    for junk in ("", "soon", None, 5, "2026-13-40T00:00:00Z", "x" * 50):
        assert when_of(junk) is None
    body = ukmto_body(
        incident(1, utcDateOfIncident="2026-12-04T09:30:00"),
        incident(2, at=NOW + 2 * HOUR),                         # in the future: a wrong time
        incident(3, at=datetime(1985, 1, 1, tzinfo=timezone.utc).timestamp()),
        incident(4, at=NOW - 8 * DAY),                          # older than a week
        incident(5, utcDateOfIncident=None, utcDateCreated=iso(NOW - HOUR)),   # the date it was created
        incident(6, at=NOW + 30 * 60),                          # a few minutes ahead: a clock apart
    )
    items = Ukmto().read(body, NOW)
    assert sorted(item.key for item in items) == ["1-2026", "5-2026", "6-2026"]
    assert all(item.published <= NOW for item in items)
    many = ukmto_body(*(incident(number, at=NOW - number * 60) for number in range(1, 41)))
    kept = Ukmto().read(many, NOW)
    assert len(kept) == 30 and [item.key for item in kept] == [f"{number}-2026" for number in range(1, 31)]


def test_ukmto_without_a_usable_position_is_in_the_list_only():
    assert position_of({"locationLatitude": "12.5", "locationLongitude": "43.5"}) == (12.5, 43.5)
    rows = [incident(1, lat=0, lon=0), incident(2, lat=95.0, lon=43.0), incident(3, lat=None, lon=None),
            incident(4, lat="north", lon="east"), incident(5, lat=True, lon=43.0)]
    del rows[2]["locationLatitude"]
    items = Ukmto().read(ukmto_body(*rows), NOW)
    assert len(items) == 5
    for item in items:
        assert (item.lat, item.lon, item.located, item.ping) == (None, None, None, False), item.key
        assert item.place == "Testland Strait" and item.text


def test_ukmto_refuses_what_is_not_its_list_and_one_bad_incident_costs_only_itself():
    for junk in (b"", b"<html>", b'{"incidents": []}', b"5", b"\xff\xfe"):
        with pytest.raises(SourceError):
            Ukmto().read(junk, NOW)
    assert Ukmto().read(b"[]", NOW) == []
    items = Ukmto().read(json.dumps(["a string", 5, None, {}, {"incidentNumber": 9}, incident(1)]).encode(), NOW)
    assert [item.key for item in items] == ["1-2026"]


async def test_ukmto_asks_politely_with_if_modified_since(service, fetcher):
    stamp = "Fri, 04 Dec 2026 04:39:59 GMT"

    def answer(request):
        if request.headers.get("If-Modified-Since") == stamp:
            return web.Response(status=304)
        return web.Response(body=ukmto_body(incident(1)), content_type="application/json",
                            headers={"Last-Modified": stamp, "Cache-Control": "public, max-age=60"})
    service.answers["/api/ukmto/all"] = answer
    source = Ukmto()
    source.url, source.hosts = service.base + "/api/ukmto/all", LOCAL
    first = await source.fetch(fetcher, NOW)
    assert [item.key for item in first] == ["1-2026"]
    assert await source.fetch(fetcher, NOW + 1800) is None           # "nothing new"
    first_request, second_request = service.seen
    assert "If-Modified-Since" not in first_request.headers
    assert second_request.headers["If-Modified-Since"] == stamp
    for request in service.seen:
        assert request.headers["User-Agent"] == PLAIN_USER_AGENT
        assert request.headers["Accept"] == "application/json"
        assert "Cookie" not in request.headers and "Referer" not in request.headers
        assert "Origin" not in request.headers and "Authorization" not in request.headers


def test_ukmto_text_keeps_words_not_markup_and_one_incident_is_one_item():
    marked = incident(1, otherDetails="<p>UKMTO WARNING 001-26</p><script>alert(1)</script>"
                      "<b>Made-up</b> attack &amp; fire ‮evil‬ reported.<br>Second line.",
                      vesselName="MV EXAMPLE STAR", place="<i>Testland</i> Strait")
    (item,) = Ukmto().read(ukmto_body(marked), NOW)
    assert "<" not in item.text and "‮" not in item.text and "&amp;" not in item.text
    assert "Made-up attack & fire" in item.text and "Second line." in item.text
    assert item.title == "UKMTO attack: Testland Strait"
    # The same number twice is one item; one UKMTO keeps off its ticker is left out.
    twice = ukmto_body(incident(7, at=NOW - HOUR), incident(7, at=NOW - 2 * HOUR), incident(8, hideFromTicker=True))
    assert [item.key for item in Ukmto().read(twice, NOW)] == ["7-2026"]
    # Without a number: the time and the rounded position make it one.
    nameless = incident(None, at=NOW - HOUR)
    a, = Ukmto().read(ukmto_body(nameless, dict(nameless)), NOW)
    assert a.key.startswith("at-")


def test_ukmto_finds_the_newest_reports_at_the_end_of_a_long_list():
    """The list runs oldest first: in a list longer than the part read, the
    newest reports are at its end and must not be the ones dropped."""
    old = [incident(number, at=NOW - 30 * DAY + number) for number in range(1000, 1450)]
    recent = [incident(number, at=NOW - number * HOUR) for number in range(1, 6)]
    items = Ukmto().read(ukmto_body(*old, *recent), NOW)
    assert [item.key for item in items] == [f"{number}-2026" for number in range(1, 6)]
    # The other order (newest first) works too.
    items = Ukmto().read(ukmto_body(*reversed(recent), *old), NOW)
    assert sorted(item.key for item in items) == sorted(f"{number}-2026" for number in range(1, 6))
    # A very long list is still read from its two ends only (the work stays bounded).
    middle = [incident(number, at=NOW - HOUR) for number in range(5000, 5010)]
    older = [incident(number, at=NOW - 20 * DAY) for number in range(2000, 2450)]
    items = Ukmto().read(ukmto_body(*old, *middle, *older, *recent), NOW)
    assert [item.key for item in items] == [f"{number}-2026" for number in range(1, 6)]


def test_ukmto_hide_from_ticker_written_as_text_is_hidden_too():
    rows = [incident(1, hideFromTicker="true"), incident(2, hideFromTicker="True "),
            incident(3, hideFromTicker="false"), incident(4, hideFromTicker=None), incident(5, hideFromTicker=0)]
    assert sorted(item.key for item in Ukmto().read(ukmto_body(*rows), NOW)) == ["3-2026", "4-2026", "5-2026"]


def test_ukmto_text_that_says_the_ship_sank_is_a_sinking():
    sank = incident(3, "Attack", "Red", otherDetails="This is made-up test data. The vessel was struck by a "
                    "projectile and sank. The crew were rescued.")
    (item,) = Ukmto().read(ukmto_body(sank), NOW)
    assert item.sinking and item.symbol == "sinking" and "security" in item.tags and item.severity == 2


# ------------------------------------------------------------------------ EASA

def bulletin(nid="90001", name="Airspace of Testland", status="Active", country="Testland",
             coordinates="15.5, 44.25", issued="2026-07-08T00:00:00+0300", until="31/01/2027",
             updated="2026-11-16T09:43:12+02:00", **more) -> dict:
    row = {"Nid": nid, "issued_date": issued, "valid_until_date": until,
           "field_easa_valid_until_descr": f"<p>{until}, unless reviewed earlier.&nbsp;</p>\n",
           "name": name, "status": status, "country": country, "coordinates": coordinates,
           "updated": f'<time datetime="{updated}">{updated}</time>\n'}
    row.update(more)
    return row


def easa_body(*rows, bare=False) -> bytes:
    return json.dumps(list(rows) if bare else {"conflict_zones": list(rows)}).encode()


def test_easa_takes_only_active_bulletins_still_valid():
    body = easa_body(
        bulletin("1"),
        bulletin("2", name="Airspace of Exampleland", status="Withdrawn"),
        bulletin("3", name="Airspace of Sampleland", until="30/11/2026"),          # valid-until day is over
        bulletin("4", name="Airspace of Demoland", until=""),                       # no end given: stays
        bulletin("5", name="Airspace of Mockland", until="04/12/2026"),            # still today
        "junk", {"status": "Active"}, None)
    items = Easa().read(body, NOW)
    assert [item.title for item in items] == [
        "Airspace advice for airlines: Testland (EASA)", "Airspace advice for airlines: Demoland (EASA)",
        "Airspace advice for airlines: Mockland (EASA)"]
    assert items[1].leaves is None and items[2].leaves == datetime(2026, 12, 5, tzinfo=timezone.utc).timestamp()
    # A bare list is read too.
    assert len(Easa().read(easa_body(bulletin("1"), bare=True), NOW)) == 1


def test_easa_places_a_bulletin_only_where_it_gives_a_point():
    assert point_of("15.5, 44.25") == (15.5, 44.25) and point_of(" -2.04,45.33 ") == (-2.04, 45.33)
    for junk in ("", "abc", "200, 10", "10, 200", "0, 0", "15.5", None, 5):
        assert point_of(junk) is None, junk
    body = easa_body(bulletin("1"), bulletin("2", coordinates=""), bulletin("3", coordinates="abc"),
                     bulletin("4", coordinates="200, 10"))
    located, *nowhere = Easa().read(body, NOW)
    assert (located.lat, located.lon, located.place, located.located, located.ping) == (
        15.5, 44.25, "Testland", "source", True)
    for item in nowhere:
        assert (item.lat, item.lon, item.place, item.located, item.ping) == (None, None, None, None, False)


def test_easa_item_words_tags_and_credit():
    (item,) = Easa().read(easa_body(bulletin(
        "143899", name="Airspace of the Gulf of Testland", country="Testland, Exampleland, Sampleland")), NOW)
    assert item.title == "Airspace advice for airlines: the Gulf of Testland (EASA)"
    assert (item.kind, item.tags, item.severity, item.symbol) == ("alert", ["security", "air"], 1, "security")
    assert "closure" not in item.tags
    assert item.credit == item.full()["credit"] == EASA_CREDIT
    assert item.link == "https://www.easa.europa.eu/en/domains/air-operations/czibs"
    # Published when EASA last updated it; it leaves at the end of its valid-until day.
    assert item.published == datetime(2026, 11, 16, 7, 43, 12, tzinfo=timezone.utc).timestamp()
    assert item.leaves == datetime(2027, 2, 1, tzinfo=timezone.utc).timestamp()
    # The issued day as EASA writes it (local midnight there is still the day before in UTC).
    assert item.text.split("\n") == [
        "Issued 8 Jul 2026, valid until 31 Jan 2027, unless reviewed earlier.",
        "Countries named: Testland, Exampleland, Sampleland.", "Read the full bulletin on EASA's site."]
    # The key is EASA's number: a revision of the same bulletin is the same item.
    revised = Easa().read(easa_body(bulletin("143899", name="Airspace of the Gulf of Testland (R1)")), NOW)
    assert revised[0].id == item.id
    assert moment_of("garbage") is None and day_end("31/02/2027") is None and day_end("2027-02-30") is None
    source = Easa()
    assert source.credit == "EASA" and source.credit_detail == EASA_CREDIT and source.period == 12 * 3600


def test_easa_reads_a_valid_until_day_written_year_first():
    assert day_end("2027-01-31") == day_end("31/01/2027") == datetime(2027, 2, 1, tzinfo=timezone.utc).timestamp()
    (item,) = Easa().read(easa_body(bulletin("1", until="2027-01-31")), NOW)
    assert item.leaves == datetime(2027, 2, 1, tzinfo=timezone.utc).timestamp()
    assert "valid until 31 Jan 2027" in item.text
    assert Easa().read(easa_body(bulletin("1", until="2026-11-30")), NOW) == []     # its day is over


def test_easa_a_time_ahead_of_now_does_not_date_a_bulletin_afresh_at_every_read():
    future = "2027-06-01T00:00:00+00:00"
    # An update time ahead of now: the issue time is used.
    (item,) = Easa().read(easa_body(bulletin("1", updated=future)), NOW)
    assert item.published == datetime(2026, 7, 7, 21, 0, tzinfo=timezone.utc).timestamp()
    # Both ahead (or none at all): the time it was first seen, kept through later reads.
    source = Easa()
    body = easa_body(bulletin("1", updated=future, issued=future), bulletin("2", updated="", issued=""))
    first = source.read(body, NOW)
    later = source.read(body, NOW + 12 * HOUR)
    assert [item.published for item in first] == [NOW, NOW]
    assert [item.published for item in later] == [NOW, NOW]
    # Once EASA no longer lists it, it is forgotten: listed again later, it is seen afresh.
    source.read(easa_body(), NOW + 24 * HOUR)
    (again,) = source.read(easa_body(bulletin("2", updated="", issued="")), NOW + 36 * HOUR)
    assert again.published == NOW + 36 * HOUR


def test_easa_never_asks_an_address_with_a_query_and_only_its_own_host():
    source = Easa()
    assert "?" not in source.url and source.url.startswith("https://www.easa.europa.eu/")
    assert source.hosts == ("www.easa.europa.eu",) and source.link_hosts == ("www.easa.europa.eu",)
    for junk in (b"", b"<html>", b'{"zones": []}', b'"text"', b"{"):
        with pytest.raises(SourceError):
            Easa().read(junk, NOW)


async def test_easa_asks_only_if_changed_and_stops_at_a_pause(service, fetcher):
    def answer(request):
        if request.headers.get("If-None-Match") == '"v1"':
            return web.Response(status=304)
        return web.Response(body=easa_body(bulletin("1")), content_type="application/json",
                            headers={"ETag": '"v1"', "Last-Modified": "Thu, 03 Dec 2026 16:42:43 GMT"})
    service.answers["/en/domains/air-operations/czibs/export-json"] = answer
    source = Easa()
    source.url, source.hosts = service.base + "/en/domains/air-operations/czibs/export-json", LOCAL
    assert len(await source.fetch(fetcher, NOW)) == 1
    assert await source.fetch(fetcher, NOW + 12 * HOUR) is None
    assert service.seen[1].headers["If-None-Match"] == '"v1"'
    assert service.seen[1].headers["If-Modified-Since"] == "Thu, 03 Dec 2026 16:42:43 GMT"
    assert all(request.query_string == "" for request in service.seen)
    # A 429: one request, nothing more asked, and the store's back-off takes over.
    service.answers["/en/domains/air-operations/czibs/export-json"] = lambda request: web.Response(
        status=429, headers={"Retry-After": "600"})
    asked = len(service.seen)
    with pytest.raises(Busy):
        await source.fetch(fetcher, NOW + 24 * HOUR)
    assert len(service.seen) == asked + 1


# --------------------------------------------------------- the Panama Canal feed

def rss(*stories) -> bytes:
    items = "".join(
        f"<item><title>{title}</title><link>{link}</link>"
        f"<pubDate>{format_datetime(datetime.fromtimestamp(when, timezone.utc))}</pubDate>"
        "<description>BODY TEXT THAT MUST NOT BE KEPT</description>"
        "<content:encoded><![CDATA[<p>ARTICLE TEXT THAT MUST NOT BE KEPT</p>]]></content:encoded></item>"
        for title, link, when in stories)
    return ('<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">'
            f"<channel>{items}</channel></rss>").encode()


def test_the_panama_canal_feed_is_an_opt_in_press_feed_asked_hourly():
    row = next(feed for feed in FEEDS if feed[0] == "press-pancanal")
    assert row == ("press-pancanal", "Panama Canal Authority", "https://pancanal.com/en/feed/",
                   ("pancanal.com",), ("pancanal.com", "www.pancanal.com"), "https://pancanal.com/")
    assert "press-pancanal" in LIVE_IDS and OPT_IN_IDS[:3] == ("ukmto", "diesel-retail", "press-pancanal")
    assert PERIODS["press-pancanal"] == 3600.0
    feed = next(source for source in live_sources() if source.id == "press-pancanal")
    assert (feed.period, feed.opt_in, feed.kind, feed.keeps) == (3600.0, True, "press", "add")
    assert feed.credit_detail == ("Headlines from Panama Canal Authority. Planeteer - MAATS shows the headline "
                                  "and links to the article.")
    # A press feed is never asked more often than every 15 minutes, whatever its row says.
    assert PressFeed("press-x", "X", "https://x.example/", ("x.example",), ("x.example",), "https://x.example/",
                     period=60).period == 900
    # Every other feed is asked every 15 minutes unless PERIODS says less often.
    assert all(source.period == PERIODS.get(source.id, 900) for source in press_feeds())


def test_a_panama_headline_stands_at_the_counted_panama_canal():
    panama = next((lat, lon) for name, lat, lon in CHOKEPOINTS.values() if name == "Panama Canal")
    feed = next(source for source in press_feeds() if source.id == "press-pancanal")
    items = feed.read(rss(
        ("Testing Panama Canal draft limit", "https://pancanal.com/en/testing-draft/?utm_source=rss", NOW - HOUR),
        ("A made-up story elsewhere", "https://evil.example.net/x", NOW - HOUR)), NOW)
    (item,) = items                                           # a link off its own site is not kept
    assert (item.lat, item.lon) == panama and item.place == "Panama Canal" and item.located == "headline"
    assert "chokepoint" in item.tags and item.text is None
    assert "MUST NOT" not in json.dumps(item.full())
    assert item.link_site == "pancanal.com" and item.key == "https://pancanal.com/en/testing-draft/"


async def test_the_panama_feed_is_asked_once_an_hour_by_the_store(service, fetcher):
    from engine.news.store import NewsStore

    service.answers["/en/feed/"] = rss(("Testing Panama Canal draft limit", "https://pancanal.com/en/t/", NOW))
    feed = PressFeed("press-pancanal", "Panama Canal Authority", service.base + "/en/feed/", LOCAL,
                     ("pancanal.com",), "https://pancanal.com/", period=3600.0, opt_in=True)
    clock = [time.time()]
    store = NewsStore([feed], clock=lambda: clock[0], fetcher=fetcher)
    try:
        await store.start()
        for _ in range(20):
            store._poke.set()
            await _pause()
        assert service.seen == []                           # opt-in and not in news_on: never asked
        store.set_switches([], ["press-pancanal"])
        for _ in range(20):
            await _pause()
            if service.seen:
                break
        assert len(service.seen) == 1
        clock[0] += 30 * 60                                 # half an hour: not yet
        for _ in range(5):
            store._poke.set()
            await _pause()
        assert len(service.seen) == 1
        clock[0] += 31 * 60                                 # an hour and a minute: asked again
        for _ in range(20):
            store._poke.set()
            await _pause()
            if len(service.seen) == 2:
                break
        assert len(service.seen) == 2
    finally:
        await store.stop()


async def _pause():
    import asyncio
    await asyncio.sleep(0.02)


# ------------------------------------------------ the feeds of 7 December 2026

NEW_FEEDS = ("press-maib", "press-aaib", "press-raib", "press-emsa", "press-baird", "press-ports-europe",
             "press-lng-prime", "press-global-trade", "press-dc-velocity", "press-land-line", "press-cargoforwarder",
             "press-payload-asia", "press-railway-gazette", "press-railfreight", "press-railwaypro",
             "press-transport-topics", "press-logistics-manager", "press-waterways-journal",
             "press-offshore-engineer")
# Opt-in: their terms allow personal use only.
NEW_OPT_IN = ("press-railway-gazette", "press-railfreight", "press-railwaypro", "press-transport-topics",
              "press-logistics-manager", "press-waterways-journal", "press-offshore-engineer")
# No terms page was found: on from the start, by the owner's choice (7 December 2026).
NO_TERMS = ("press-baird", "press-global-trade", "press-dc-velocity", "press-land-line", "press-cargoforwarder",
            "press-payload-asia")


def atom(*entries) -> bytes:
    """GOV.UK's organisation feeds are Atom, with a summary that must not be kept."""
    body = "".join(
        f'<entry><id>tag:www.gov.uk,2005:/{n}</id><updated>{iso(when)}</updated>'
        f'<link rel="alternate" type="text/html" href="{link}"/><title>{title}</title>'
        "<summary>SUMMARY THAT MUST NOT BE KEPT</summary></entry>"
        for n, (title, link, when) in enumerate(entries))
    return ('<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">'
            f"<id>https://www.gov.uk/x</id><title>Test</title><updated>{iso(NOW)}</updated>{body}</feed>").encode()


def test_the_new_feeds_have_their_own_ids_tight_hosts_and_the_right_switches():
    rows = {feed[0]: feed for feed in FEEDS}
    assert len(FEEDS) == 59 and len(LIVE_IDS) == 74 and len(set(LIVE_IDS)) == 74
    assert set(NEW_FEEDS) <= set(rows) and set(NEW_FEEDS) <= set(LIVE_IDS)
    # (The ten opt-in feeds of 10 December 2026: tests/engine/test_news_regional.py.)
    assert set(OPT_IN_IDS) == {"ukmto", "diesel-retail", "press-pancanal", *NEW_OPT_IN, "press-mpa", "press-manifold-times",
                               "press-logupdate-africa", "press-africanews", "press-egypt-independent", "press-aa",
                               "press-middle-east-eye", "press-bangkok-post", "press-antara", "press-economynext"}
    assert not set(NO_TERMS) & set(OPT_IN_IDS) and set(NO_TERMS) <= set(NEW_FEEDS)
    for source_id in NEW_FEEDS:
        _id, name, url, hosts, link_hosts, home = rows[source_id]
        host = url.split("/")[2]
        assert url.startswith("https://") and home.startswith("https://") and name
        assert hosts == (host,), source_id                      # only the feed's own host is asked
        assert link_hosts[0] == host and len(link_hosts) <= 2  # its articles: its own site only
        assert all(not other.startswith("*") and "." in other for other in link_hosts)
    sources = {source.id: source for source in press_feeds()}
    for source_id in NEW_FEEDS:
        source = sources[source_id]
        assert (source.kind, source.period, source.opt_in) == ("press", 900, source_id in NEW_OPT_IN)
    assert {source_id for source_id in NEW_FEEDS if sources[source_id].air} == {
        "press-aaib", "press-cargoforwarder", "press-payload-asia"}


def test_a_gov_uk_atom_feed_keeps_headline_and_link_only():
    feed = next(source for source in press_feeds() if source.id == "press-maib")
    items = feed.read(atom(
        ("Collision between a test tanker and a test barge in the Testland Strait",
         "https://www.gov.uk/maib-reports/collision-test", NOW - HOUR),
        ("A made-up page elsewhere", "https://www.gov.uk.evil.example/x", NOW - HOUR),
        ("Plain http is not kept", "http://www.gov.uk/maib-reports/plain", NOW - HOUR)), NOW)
    (item,) = items
    assert item.title.startswith("Collision between") and "accident" in item.tags
    assert item.link == "https://www.gov.uk/maib-reports/collision-test" and item.link_site == "www.gov.uk"
    assert item.text is None and "MUST NOT" not in json.dumps(item.full())
    assert item.source == "Marine Accident Investigation Branch (GOV.UK)"
    # The Open Government Licence's attribution goes with its credit.
    assert feed.credit_detail.endswith("Contains public sector information licensed under the Open Government "
                                       "Licence v3.0.")


@pytest.mark.parametrize("source_id, home", [
    ("press-emsa", "https://www.emsa.europa.eu/newsroom/latest-news/item/1-test.html"),
    ("press-railway-gazette", "https://www.railwaygazette.com/freight/test-story/1.article"),
    ("press-waterways-journal", "https://www.waterwaysjournal.net/2026/12/07/test-story/"),
    ("press-offshore-engineer", "https://www.oedigital.com/news/1-test-story"),
    ("press-cargoforwarder", "https://cargoforwarder.eu/2026/12/07/test-story/"),
])
def test_a_new_rss_feed_keeps_only_links_on_its_own_site(source_id, home):
    feed = next(source for source in press_feeds() if source.id == source_id)
    items = feed.read(rss(("Made-up headline about test cargo", home, NOW - HOUR),
                          ("A link off its site", "https://evil.example.net/x", NOW - HOUR),
                          ("A broken link", "https://" + home.split("/")[2] + "https%3A//x", NOW - HOUR)), NOW)
    assert [one.title for one in items] == ["Made-up headline about test cargo"]
    assert items[0].text is None and "MUST NOT" not in json.dumps(items[0].full())


def test_an_air_cargo_feed_does_not_put_its_headline_at_a_seaport():
    story = ("Freighter capacity grows at the Port of Rotterdam", "/2026/12/07/rotterdam/", NOW - HOUR)
    sea = next(source for source in press_feeds() if source.id == "press-ports-europe")
    air = next(source for source in press_feeds() if source.id == "press-cargoforwarder")
    (at_sea,) = sea.read(rss((story[0], "https://www.portseurope.com" + story[1], story[2])), NOW)
    (in_air,) = air.read(rss((story[0], "https://cargoforwarder.eu" + story[1], story[2])), NOW)
    assert at_sea.place == "Port of Rotterdam" and at_sea.lat is not None
    assert in_air.place is None and in_air.lat is None
