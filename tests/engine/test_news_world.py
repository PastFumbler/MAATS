"""World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): reading the Current events
portal page, the one polite request, the pacing, the kept copy, the places, the route GET /api/news/world and
POST /api/open {"world": ...} with --source fake, and the input for the World briefing.

No network: the page is a MADE-UP one in Wikipedia's shape (fixtures/worldtoday/portal.html), served by a
stand-in on this PC; the clock is the test's own. Every event, name and outlet in here is made up.
"""

import asyncio
import json
import math
import re
from datetime import date, datetime, timezone
from pathlib import Path

import pytest
from aiohttp import web

import engine
from engine.cameras.base import SourceError
from engine.countrycard import CountryShapes
from engine.news import FAKE_IDS, make_news
from engine.news.busiest import Busiest
from engine.news.fake import WORLD, made_up_world
from engine.news.fetch import Fetcher
from engine.news.sources.wikipedia import CurrentEvents
from engine.news.store import NewsStore, note_failure
from engine.news.worldtoday import (CITED_MOST, EVENTS_MOST, GROUPS_MOST, KEEP_MOST_BYTES, KEEP_NAME, LINKS_MOST,
                                    PORTAL, TEXT_CHARS, WorldPlaces, article_address, clean_days, day_page,
                                    event_id, read_days, read_kept, write_kept)
from engine.placedb import open_fake
from engine.protocol import WORLD_ID, WORLD_KEEP_DAYS

ROOT = Path(__file__).resolve().parents[2]
PAGE = (Path(__file__).parent / "fixtures" / "worldtoday" / "portal.html").read_bytes()
LONG = b"word " * 200
TODAY = date(2026, 12, 16)
NOW = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc).timestamp()
MINUTE = 60.0
MODIFIED = "Wed, 16 Dec 2026 11:00:00 GMT"
LOCAL = ("127.0.0.1",)


def page(body: bytes = PAGE) -> bytes:
    return body.replace(b"LONGTEXT", LONG)


def by_day(days):
    return {day["day"]: day for day in days}


def no_lists(body: bytes = PAGE) -> bytes:
    """The page with its headings left and its bullets turned into plain blocks (a layout the reader does not know)."""
    for old, new in ((b"<ul>", b"<div>"), (b"</ul>", b"</div>"), (b"<li>", b"<span>"), (b"</li>", b"</span>")):
        body = body.replace(old, new)
    return page(body)


def old_view(body: bytes = PAGE) -> bytes:
    """The page as the older read view writes it: articles as href="/wiki/<Title>" with no rel, outlets as
    a.external with rel="nofollow"."""
    body = re.sub(rb'rel="mw:WikiLink" href="(?:https://en\.wikipedia\.org/wiki/|\./)', b'href="/wiki/', body)
    body = body.replace(b'rel="mw:ExtLink nofollow"', b'rel="nofollow"').replace(b'rel="mw:ExtLink"', b'rel="nofollow"')
    return page(body)


# ------------------------------------------------------------------ reading the page

def test_the_days_groups_topics_and_events_come_out_exactly():
    days = read_days(page(), TODAY)
    # Today (empty: Wikipedia's day fills later), yesterday, the day before; not 3 days back, not 2 days ahead.
    assert [day["day"] for day in days] == ["2026-12-16", "2026-12-15", "2026-12-14"]
    assert WORLD_KEEP_DAYS == 3
    assert days[0]["groups"] == [] and days[0]["page"] == PORTAL + "/2026_December_16"
    assert days[2]["page"] == "https://en.wikipedia.org/wiki/Portal:Current_events/2026_December_14"
    fifteen = days[1]
    # Wikipedia's own groups, in its order; a bullet before any heading is in "" (the window says "Other"); the
    # same heading twice is one group; the class heading counts; the other way of writing a group stays as written.
    assert [(group["name"], len(group["events"])) for group in fifteen["groups"]] == [
        ("", 1), ("Armed conflicts and attacks", 2), ("Disasters and accidents", 4),
        ("Armed attacks and conflicts", 1), ("Science and technology", 1)]
    conflict = fifteen["groups"][1]["events"]
    assert conflict[0] == {
        "id": conflict[0]["id"],
        "text": "Officials in Sudan say that made-up shelling hit a depot outside Nyala, South Darfur, injuring 12 people.",
        "cited": ["Example Wire"],
        "links": [["Sudan", "Sudan"], ["Nyala", "Nyala, Sudan"], ["South Darfur", "South Darfur"]],
        "topics": [["Testland border war", "Testland border war (2025–present)"],
                   ["Northern Testland campaign", "Northern Testland campaign"]]}
    # Straight under a heading; two outlets; "./Title", a percent-encoded title, an underscore and a "#" part.
    assert conflict[1]["topics"] == [] and conflict[1]["cited"] == ["Example Daily", "Example Wire via Example Post"]
    assert conflict[1]["text"] == "A made-up patrol boat goes missing in the Gulf of Guinea near Café Testo & the old port."
    assert conflict[1]["links"] == [["Gulf of Guinea", "Gulf of Guinea"], ["Café Testo", "Café Testo"],
                                    ["old port", "Port of Testhaven"]]
    disasters = fifteen["groups"][2]["events"]
    # A bullet that cites AND has bullets below: an event, and the topic of the ones below.
    assert disasters[0]["text"] == "Storm Testa reaches the coast of Georgia."
    assert disasters[0]["links"] == [["Storm Testa", "Made-up Storm Testa"], ["Georgia", "Georgia (country)"]]
    # A topic line that links two articles keeps both (the first is its button; both give places).
    assert disasters[1]["topics"] == [["Storm Testa reaches the coast of Georgia.", "Made-up Storm Testa",
                                       "Georgia (country)"]]
    # No red link, no File:, Category:, Talk: or User talk: link, nothing hidden, no footnote, no style.
    assert disasters[1]["text"] == "Roads to Nowhere Testville are closed, see the map and storms and talk and a user."
    assert disasters[1]["links"] == []
    # The second "Disasters and accidents" heading's event is appended to the first.
    assert disasters[3]["text"] == "A second made-up storm reaches the same coast later in the day."
    # An id is "wt:", the day and 12 hex.
    for day in days:
        for group in day["groups"]:
            for event in group["events"]:
                assert WORLD_ID.match(event["id"]) and event["id"][3:11] == day["day"].replace("-", "")
    fourteen = days[2]["groups"]
    # Four topics deep: the path is cut to three.
    assert fourteen[0]["events"][0]["topics"] == [["Testland crisis", "Testland crisis"],
                                                  ["Testland war", "Testland war"],
                                                  ["Testland blockade", "Testland blockade"]]
    text = json.dumps(days)
    for never in ("HIDDEN", "[1]", "made-up{color", "news.example", "/w/index.php", "Made-up ongoing", "Made-up Person",
                  "MADE-UP WIKITEXT", "More December", "edit", "history"):
        assert never not in text, never


def test_plain_text_cuts_and_ceilings_hold():
    days = read_days(page(), TODAY)
    long = by_day(days)["2026-12-15"]["groups"][2]["events"][2]["text"]
    assert len(long) <= TEXT_CHARS and long.endswith("word…") and long.startswith("A very long made-up sentence")
    # Many groups, events, outlets and links: cut to the ceilings.
    groups = "".join(f"<p><b>Made-up group {n}</b></p><ul><li>Made-up event {n}. "
                     f"<a rel=\"mw:ExtLink\" href=\"https://x.example/\">(A{n})</a></li></ul>" for n in range(30))
    events = "".join(f"<li>Made-up event number {n} <a rel=\"mw:ExtLink\" href=\"https://x.example/\">(Wire)</a></li>"
                     for n in range(200))
    outlets = "".join(f'<a rel="mw:ExtLink" href="https://x.example/{n}">(Outlet {n})</a> ' for n in range(9))
    links = "".join(f'<a rel="mw:WikiLink" href="./Made_up_{n}">made up {n}</a> ' for n in range(30))
    body = (f'<div class="current-events-main" id="2026_December_16"><div class="current-events-content">'
            f'{groups}</div></div>'
            f'<div class="current-events-main" id="2026_December_15"><div class="current-events-content">'
            f'<ul>{events}</ul></div></div>'
            f'<div class="current-events-main" id="2026_December_14"><div class="current-events-content">'
            f'<ul><li>Made-up <b>&lt;sentence&gt;</b>‮ with \u0007 {links} {outlets}</li></ul></div></div>')
    many = by_day(read_days(body.encode(), TODAY))
    assert len(many["2026-12-16"]["groups"]) == GROUPS_MOST
    assert sum(len(group["events"]) for group in many["2026-12-15"]["groups"]) == EVENTS_MOST
    event = many["2026-12-14"]["groups"][0]["events"][0]
    assert len(event["cited"]) == CITED_MOST and len(event["links"]) == LINKS_MOST
    assert event["text"].startswith("Made-up sentence with made up 0") and "<" not in event["text"]
    assert "‮" not in event["text"] and "\u0007" not in event["text"]


def test_a_page_without_any_day_block_is_a_failure_not_nothing():
    for body in (b"", b"<html><body><p>Made-up page with another layout</p></body></html>",
                 b'<div class="current-events-main"><p>no day</p></div>', b"\xff\xfe<<<>>>"):
        with pytest.raises(SourceError, match="layout was not understood"):
            read_days(body, TODAY)
    # Blocks that can be read but are all outside the days kept: an answer with no day.
    assert read_days(b'<div class="current-events-main" id="2026_December_1"><div class="current-events-content">'
                     b'<ul><li>A made-up old event. <a rel="mw:ExtLink" href="https://x.example/">(Wire)</a></li></ul>'
                     b'</div></div>', TODAY) == []
    # Dated blocks without one event among them: their content block renamed, or the headings left without their
    # bullets. The layout changed: a failure, never empty days.
    for body in (b'<div class="current-events-main" id="2026_December_1"></div>',
                 PAGE.replace(b"current-events-content", b"current-events-body"),
                 no_lists()):
        with pytest.raises(SourceError, match="layout was not understood"):
            read_days(body, TODAY)


def test_the_same_page_gives_the_same_ids_and_one_edited_sentence_gives_one_new_id():
    first, again = read_days(page(), TODAY), read_days(page(), TODAY)
    assert first == again
    ids = [event["id"] for day in first for group in day["groups"] for event in group["events"]]
    assert len(ids) == len(set(ids)) == 11
    edited = read_days(page(PAGE.replace(b"injuring 12&#160;people", b"injuring 14&#160;people")), TODAY)
    changed = [event["id"] for day in edited for group in day["groups"] for event in group["events"]]
    assert len(set(changed) - set(ids)) == 1 and len(set(ids) - set(changed)) == 1
    # The id is the hash of the group, the topics and the words.
    sudan = first[1]["groups"][1]["events"][0]
    assert sudan["id"] == event_id(date(2026, 12, 15), "Armed conflicts and attacks",
                                   ["Testland border war", "Northern Testland campaign"], sudan["text"])


def test_the_older_read_view_gives_the_same_days():
    # Links as href="/wiki/<Title>" with no rel, outlets as a.external with rel="nofollow": the same days, links,
    # topics and outlets, so that Wikipedia switching views does not lose them without a word.
    older = old_view()
    assert b'href="/wiki/Sudan"' in older and b"mw:ExtLink" not in older
    assert read_days(older, TODAY) == read_days(page(), TODAY)
    # A link out that is no citation stays part of the sentence; a link with an "mw:" rel of another kind is no article.
    body = (b'<div class="current-events-main" id="2026_December_15"><div class="current-events-content"><ul><li>'
            b'A made-up <a class="external text" rel="nofollow" href="https://x.example/">report</a> on '
            b'<a rel="mw:WikiLink/Interwiki" href="/wiki/Made_up">a thing</a>. '
            b'<a class="external text" rel="nofollow" href="https://x.example/1">(Wire)</a></li></ul></div></div>')
    event = by_day(read_days(body, TODAY))["2026-12-15"]["groups"][0]["events"][0]
    assert (event["text"], event["cited"], event["links"]) == ("A made-up report on a thing.", ["Wire"], [])


def test_addresses_are_built_from_titles_on_wikipedia_only():
    assert article_address("Nyala, Sudan") == "https://en.wikipedia.org/wiki/Nyala,_Sudan"
    assert article_address("Testland border war (2025–present)") == (
        "https://en.wikipedia.org/wiki/Testland_border_war_(2025%E2%80%93present)")
    for title in ("", " x", "File:Made up.png", "Category:X", "User talk:Example", "a#b", "<script>", "x" * 201,
                  None, 5):
        assert article_address(title) is None, title
    assert day_page(date(2026, 1, 2)) == "https://en.wikipedia.org/wiki/Portal:Current_events/2026_January_2"


# ------------------------------------------------------------------ the one request

class StandIn:
    def __init__(self):
        self.seen = []
        self.answer = None

    async def handle(self, request):
        self.seen.append(request)
        answer = self.answer(request) if callable(self.answer) else self.answer
        return answer if isinstance(answer, web.StreamResponse) else web.Response(status=404)


@pytest.fixture
async def wiki(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    return stand_in


def portal_answer(body=None, modified=MODIFIED):
    def answer(request):
        if request.headers.get("If-Modified-Since") == modified:
            return web.Response(status=304)
        return web.Response(body=page() if body is None else body, content_type="text/html",
                            headers={"Last-Modified": modified})
    return answer


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


def wikipedia(wiki, folder=None) -> CurrentEvents:
    source = CurrentEvents(folder)
    source.url = wiki.base + "/wiki/Portal:Current_events"
    source.hosts = LOCAL
    return source


async def settle(store, rounds=8):
    for _ in range(rounds):
        store._poke.set()
        await asyncio.sleep(0.03)


@pytest.fixture
async def stores():
    made = []

    def make(*sources, clock=None, **more):
        store = NewsStore(list(sources), clock=clock or Clock(), fetcher=Fetcher(allow_http=True, gap=0.0), **more)
        made.append(store)
        return store
    yield make
    for store in made:
        await store.stop()
        await store.fetcher.close()


async def test_one_address_is_asked_politely_and_answered_again_only_if_changed(wiki, stores):
    wiki.answer = portal_answer()
    source = wikipedia(wiki)
    clock = Clock()
    store = stores(source, clock=clock)
    await store.start()
    await settle(store)
    assert [request.path for request in wiki.seen] == ["/wiki/Portal:Current_events"]
    request = wiki.seen[0]
    # The app's name, its version (0.3.37 when this was written) and the project's public address.
    assert request.headers["User-Agent"] == f"MAATS/{engine.__version__} (https://github.com/PastFumbler/MAATS)"
    assert "gzip" in request.headers["Accept-Encoding"] and request.headers["Accept"] == "text/html"
    assert "Cookie" not in request.headers and "If-Modified-Since" not in request.headers
    assert source.state == "live" and source.revision == 424242
    answer = store.world_today(None)
    assert [day["day"] for day in answer["days"]] == ["2026-12-16", "2026-12-15", "2026-12-14"]
    assert answer["state"] == "live" and answer["read"] == NOW and store.status()[0]["count"] == 11
    rev = store.rev
    # Not again for 30 minutes; then "only if changed": a 304 keeps what is held and counts as an answer.
    clock.now += 29 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 1
    clock.now += 2 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 2 and wiki.seen[1].headers["If-Modified-Since"] == MODIFIED
    assert store.rev == rev and source.answered == clock.now and store.world_today(None)["days"] == answer["days"]
    # The page changed: one more event.
    wiki.answer = portal_answer(page(PAGE.replace(b"injuring 12&#160;people", b"injuring 14&#160;people")),
                                "Wed, 16 Dec 2026 12:20:00 GMT")
    clock.now += 31 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 3 and store.rev == rev + 1
    assert "14 people" in json.dumps(store.world_today(None)["days"])


async def test_a_failure_waits_30_then_60_minutes_and_a_429_as_long_as_it_says(wiki, stores):
    wiki.answer = lambda request: web.Response(status=500)
    source = wikipedia(wiki)
    clock = Clock()
    store = stores(source, clock=clock)
    await store.start()
    await settle(store)
    assert len(wiki.seen) == 1 and source.state == "error"
    assert source.next_at == NOW + 30 * MINUTE and "trying again in 30 min" in source.detail
    assert store.world_today(None)["state"] == "error"
    clock.now = NOW + 29 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 1
    clock.now = NOW + 30 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 2 and source.next_at == clock.now + 60 * MINUTE
    # A 429 with a longer Retry-After is obeyed.
    wiki.answer = lambda request: web.Response(status=429, headers={"Retry-After": "10800"})
    clock.now = source.next_at
    await settle(store)
    assert len(wiki.seen) == 3 and source.next_at == clock.now + 3 * 3600
    # Other sources keep the store's own back-off (15 minutes doubling).
    other = type("Other", (), {"failures": 0, "next_at": 0.0, "problem": ""})()
    assert note_failure(other, SourceError("x"), 0.0) == 15 * MINUTE
    # The rest of the ladder: 120, 240, 360, 360 minutes.
    ladder = type("Ladder", (), {"failures": 2, "next_at": 0.0, "problem": "", "retry_floor": 30 * MINUTE})()
    assert [note_failure(ladder, SourceError("x"), 0.0) / MINUTE for _ in range(4)] == [120, 240, 360, 360]


async def test_a_body_over_the_cap_and_a_redirect_to_another_host_are_refused(wiki, stores):
    source = wikipedia(wiki)
    fetcher = Fetcher(allow_http=True, gap=0.0)
    try:
        wiki.answer = lambda request: web.Response(body=b"x" * (2 * 1024 * 1024 + 10))
        with pytest.raises(SourceError, match="larger than"):
            await source.fetch(fetcher, NOW)
        wiki.answer = lambda request: web.Response(status=302, headers={"Location": "https://elsewhere.example/x"})
        with pytest.raises(SourceError, match="not one of this source's hosts"):
            await source.fetch(fetcher, NOW)
        wiki.answer = portal_answer(b"<html><p>Made-up page with another layout</p></html>")
        with pytest.raises(SourceError, match="layout was not understood"):
            await source.fetch(fetcher, NOW)
    finally:
        await fetcher.close()
    assert source.days == [] and source._modified is None


async def test_the_layer_off_and_on_inside_30_minutes_asks_nobody_and_switched_off_asks_nobody(wiki, stores):
    wiki.answer = portal_answer()
    source = wikipedia(wiki)
    clock = Clock()
    store = stores(source, clock=clock)
    await store.start()
    await settle(store)
    await store.stop()
    assert store.world_today(None) == {
        "on": False, "rev": 0, "enabled": True, "state": "off", "detail": "", "read": None, "today": "2026-12-16",
        "lists": "none", "days": [], "credit": {"by": "Wikipedia's contributors", "licence": "CC BY-SA 4.0"}}
    assert store.world_brief() == {"source": "Wikipedia, Current events", "by": "Wikipedia's contributors",
                                   "licence": "CC BY-SA 4.0", "licence_link": "https://creativecommons.org/licenses/by-sa/4.0/",
                                   "read": None, "days": []}
    assert store.world_address("portal") is None
    clock.now += 20 * MINUTE
    await store.start()
    await settle(store)
    assert len(wiki.seen) == 1 and len(store.world_today(None)["days"]) == 3
    # Switched off in Settings > Sources: nothing shown, nobody asked, even when its time comes.
    store.set_switches(["wikipedia"])
    clock.now += 60 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 1
    off = store.world_today(None)
    assert (off["on"], off["enabled"], off["state"], off["days"]) == (True, False, "off", [])
    assert store.status()[0]["count"] == 0 and store.world_address("licence") is None
    other = stores(wikipedia(wiki), switched_off=["wikipedia"])
    await other.start()
    await settle(other)
    assert len(wiki.seen) == 1


# ------------------------------------------------------------------ the kept copy

async def test_the_kept_copy_is_written_after_a_good_answer_and_shown_at_the_next_start(wiki, stores, tmp_path):
    folder = tmp_path / "news"
    wiki.answer = portal_answer()
    source = wikipedia(wiki, folder)
    store = stores(source)
    await store.start()
    await settle(store)
    path = folder / KEEP_NAME
    kept = json.loads(path.read_text(encoding="utf-8"))
    assert set(kept) == {"format", "read", "modified", "etag", "revision", "days"}
    assert (kept["format"], kept["read"], kept["modified"], kept["etag"], kept["revision"]) == (
        1, NOW, MODIFIED, None, 424242)
    assert [day["day"] for day in kept["days"]] == ["2026-12-16", "2026-12-15", "2026-12-14"]
    raw = path.read_text(encoding="utf-8")
    assert "<" not in raw and "http" not in raw and "2026-12-13" not in raw
    assert not (folder / "world-today.json.tmp").exists() and source.kept_writes == 1
    shown = store.world_today(None)["days"]
    # The next start, 10 minutes later: shown at once, nobody asked.
    later = wikipedia(wiki, folder)
    clock = Clock(NOW + 10 * MINUTE)
    again = stores(later, clock=clock)
    await again.start()
    await settle(again)
    assert len(wiki.seen) == 1 and again.world_today(None)["days"] == shown
    assert again.world_today(None)["state"] == "live" and again.world_today(None)["read"] == NOW
    assert later.next_at == NOW + 30 * MINUTE and again.rev >= 2
    # 40 minutes after it was read: shown, and asked for at once with its Last-Modified (304: it stands, and the
    # kept copy's time moves on).
    old = wikipedia(wiki, folder)
    third = stores(old, clock=Clock(NOW + 40 * MINUTE))
    await third.start()
    await settle(third)
    assert len(wiki.seen) == 2 and wiki.seen[1].headers["If-Modified-Since"] == MODIFIED
    assert third.world_today(None)["days"] == shown and old.kept_writes == 1
    assert json.loads(path.read_text(encoding="utf-8"))["read"] == NOW + 40 * MINUTE


async def test_a_page_not_understood_keeps_the_copy_held_and_kept(wiki, stores, tmp_path):
    folder = tmp_path / "news"
    wiki.answer = portal_answer()
    source = wikipedia(wiki, folder)
    clock = Clock()
    store = stores(source, clock=clock)
    await store.start()
    await settle(store)
    path = folder / KEEP_NAME
    kept, held, shown = path.read_bytes(), source.days, store.world_today(None)["days"]
    assert len(shown) == 3 and source.kept_writes == 1
    # The content block renamed, then the headings left without their bullets: each a new Last-Modified.
    for n, body in enumerate((page(PAGE.replace(b"current-events-content", b"current-events-body")), no_lists())):
        wiki.answer = portal_answer(body, f"Wed, 16 Dec 2026 12:{10 + n}:00 GMT")
        clock.now = source.next_at
        await settle(store)
        assert len(wiki.seen) == 2 + n
        answer = store.world_today(None)
        assert answer["state"] == "stale" and "not understood" in answer["detail"]
        assert source.days == held and answer["days"] == shown
        assert path.read_bytes() == kept and source.kept_writes == 1


async def test_the_kept_file_follows_a_new_last_modified_and_a_304_once_a_period(wiki, stores, tmp_path):
    folder = tmp_path / "news"
    wiki.answer = portal_answer()
    source = wikipedia(wiki, folder)
    clock = Clock()
    store = stores(source, clock=clock)
    await store.start()
    await settle(store)
    path = folder / KEEP_NAME
    assert json.loads(path.read_text(encoding="utf-8"))["modified"] == MODIFIED
    # An edit outside the days kept: the same days, a new Last-Modified. The file follows, so that the next start
    # asks "only if changed" with it.
    wiki.answer = portal_answer(page(PAGE.replace(b"three days ago", b"three days back")), "Wed, 16 Dec 2026 12:20:00 GMT")
    clock.now += 31 * MINUTE
    await settle(store)
    kept = json.loads(path.read_text(encoding="utf-8"))
    assert (kept["modified"], kept["read"], source.kept_writes) == ("Wed, 16 Dec 2026 12:20:00 GMT", clock.now, 2)
    # "As it was" (304): the file's "read" moves on, so that a restart within 30 minutes asks nobody.
    clock.now += 31 * MINUTE
    await settle(store)
    assert len(wiki.seen) == 3 and wiki.seen[2].headers["If-Modified-Since"] == "Wed, 16 Dec 2026 12:20:00 GMT"
    kept = json.loads(path.read_text(encoding="utf-8"))
    assert (kept["modified"], kept["read"], source.kept_writes) == ("Wed, 16 Dec 2026 12:20:00 GMT", clock.now, 3)


def kept_body(**changes):
    days = read_days(page(), TODAY)
    body = {"format": 1, "read": NOW, "modified": MODIFIED, "etag": None, "revision": 1,
            "days": [{"day": day["day"], "groups": day["groups"]} for day in days]}
    body.update(changes)
    return body


def test_an_odd_kept_file_is_ignored(tmp_path):
    path = tmp_path / KEEP_NAME
    path.write_text(json.dumps(kept_body()), encoding="utf-8")
    good = read_kept(path, NOW)
    assert [day["day"] for day in good["days"]] == ["2026-12-16", "2026-12-15", "2026-12-14"]
    assert good["days"][1]["page"] == PORTAL + "/2026_December_15"
    # Days older than the days kept are dropped when it is read (two days later).
    assert [day["day"] for day in read_kept(path, NOW + 2 * 86400)["days"]] == ["2026-12-16"]
    bad_event = kept_body()
    bad_event["days"][1]["groups"][0]["events"][0]["text"] = "<b>made-up</b>"
    wrong_id = kept_body()
    wrong_id["days"][1]["groups"][0]["events"][0]["id"] = "wt:20261214:000000000000"
    bad_link = kept_body()
    bad_link["days"][1]["groups"][1]["events"][0]["links"][0][1] = "File:Made up.png"
    for odd in (kept_body(format=2), kept_body(read=NOW + 3600), kept_body(read="soon"), kept_body(read=True),
                kept_body(modified="x\n"), kept_body(days="none"), kept_body(revision=-1), bad_event, wrong_id,
                bad_link, [1, 2]):
        path.write_text(json.dumps(odd), encoding="utf-8")
        assert read_kept(path, NOW) is None, odd if not isinstance(odd, dict) else odd.get("format")
    path.write_text("{not json", encoding="utf-8")
    assert read_kept(path, NOW) is None
    path.write_text(" " * (KEEP_MOST_BYTES + 1), encoding="utf-8")
    assert read_kept(path, NOW) is None
    assert read_kept(tmp_path / "none.json", NOW) is None
    assert clean_days([{"day": "2026-12-15", "groups": [{"name": "x" * 61, "events": []}]}], TODAY) is None


def test_a_copy_too_big_is_not_written(tmp_path):
    path = tmp_path / "news" / KEEP_NAME
    days = read_days(page(), TODAY)
    assert write_kept(path, NOW, MODIFIED, None, 1, days) is True and path.is_file()
    big = [{"day": "2026-12-16", "page": "", "groups": [{"name": "x", "events": [
        {"id": f"wt:20261216:{n:012x}", "text": "y" * 600, "cited": [], "links": [], "topics": []}
        for n in range(500)]}]}]
    assert write_kept(path, NOW + 1, MODIFIED, None, 1, big) is False
    assert json.loads(path.read_text(encoding="utf-8"))["read"] == NOW


async def test_with_the_made_up_news_nothing_is_read_or_written(tmp_path):
    news = make_news("fake", world_folder=tmp_path / "news")
    (tmp_path / "news").mkdir()
    (tmp_path / "news" / KEEP_NAME).write_text(json.dumps(kept_body()), encoding="utf-8")
    await news.start()
    await asyncio.sleep(0.05)
    world = news.world_source()
    assert world.id == "fake-world" and not hasattr(world, "prepare")
    assert news.world_today(None)["days"][0]["events"] == 5
    await news.stop()
    assert sorted(path.name for path in (tmp_path / "news").iterdir()) == [KEEP_NAME]
    none = make_news("none")
    assert none.world_source() is None and none.world_today(None)["enabled"] is False


# ------------------------------------------------------------------ the places

def square(key, name, west, south, size=6.0, cc=None):
    east, north = west + size, south + size
    return {"key": key, "cc": cc if cc is not None else key, "name": name,
            "label": [west + size / 2, south + size / 2], "wikidata": None,
            "parts": [[[west, south, east, south, east, north, west, north, west, south]]]}


SHAPES = [square("SD", "Sudan", 22.0, 10.0), square("SS", "South Sudan", 28.0, 4.0), square("GN", "Guinea", -14.0, 8.0),
          square("GE", "Georgia", 40.0, 41.0), square("GR", "Greece", 20.0, 36.0),
          square("CZ", "Czechia", 12.0, 48.0), square("FJ", "Fiji", 176.0, -20.0, 3.0),
          square("TO", "Tonga", -176.0, -22.0, 3.0), square("NL", "Netherlands", 3.0, 50.0),
          square("A3:SOL", "Somaliland", 43.0, 8.0, 3.0, cc=""), square("PS", "Palestine", 34.0, 31.0, 1.0),
          square("GB", "United Kingdom", -6.0, 50.0)]
BUILTIN = [{"name": "Gulf of Guinea", "names": [], "lat": 2.0, "lon": 3.0, "kind": "sea"},
           {"name": "Strait of Testing", "names": [], "lat": 31.0, "lon": 31.0, "kind": "chokepoint"}]


def made(text, links=(), topics=()):
    return {"id": event_id(TODAY, "g", [topic[0] for topic in topics], text), "text": text, "cited": [],
            "links": [list(link) for link in links], "topics": [list(topic) for topic in topics]}


def places_of(world, event):
    world.prepare(world.pending([event]))
    return world.of(event)


def summary(found):
    return [(place["key"], place["kind"], place["how"]) for place in found["places"]], found["pin"]


@pytest.fixture
def lists():
    db = open_fake()
    yield db
    db.close()


def test_countries_by_link_and_by_name_and_a_water_is_no_country(lists):
    world = WorldPlaces(Busiest(CountryShapes(SHAPES), BUILTIN), lists)
    assert summary(places_of(world, made("Made-up shelling outside Nyala.", [("Sudan", "Sudan")]))) == (
        [("SD", "country", "link")], None)
    # "Georgia (country)" is Georgia's article; South Sudan is not Sudan; the Gulf of Guinea is not Guinea.
    assert summary(places_of(world, made("Made-up storm reaches the coast.", [("Georgia", "Georgia (country)")]))) == (
        [("GE", "country", "link")], None)
    assert summary(places_of(world, made("Made-up floods in South Sudan."))) == ([("SS", "country", "names")], None)
    gulf = places_of(world, made("A made-up boat goes missing in the Gulf of Guinea."))
    assert summary(gulf) == ([("w:gulf-of-guinea", "waters", "names")], [2.0, 3.0, "Gulf of Guinea"])
    assert gulf["places"][0]["bbox"] == [1.4991, 0.5, 4.5009, 3.5]
    # The topics' words and titles count too.
    assert summary(places_of(world, made("Made-up talks resume.", topics=[("Greece and its islands", None)]))) == (
        [("GR", "country", "names")], None)
    assert summary(places_of(world, made("Made-up talks resume.", topics=[("Talks", "Greece")]))) == (
        [("GR", "country", "link")], None)
    for place in gulf["places"]:
        assert set(place) == {"key", "name", "kind", "how", "lat", "lon", "bbox"}


def test_a_town_only_inside_a_named_country_and_two_far_places_give_no_marker(lists):
    world = WorldPlaces(Busiest(CountryShapes(SHAPES), BUILTIN), lists)
    kalimera = places_of(world, made("Floods cut the road between Kalimera and the coast, Greece.",
                                     [("Kalimera", "Kalimera"), ("Greece", "Greece")]))
    keys, pin = summary(kalimera)
    assert keys[0] == ("GR", "country", "link") and keys[1][1:] == ("town", "link") and keys[1][0].startswith("p:")
    assert pin == [37.95, 23.64, "Kalimera"] and kalimera["places"][1]["bbox"][1::2] == [37.7, 38.2]
    # A qualifier naming the event's country is fine; one naming another country is not taken.
    assert summary(places_of(world, made("A made-up road closes.", [("Brodvice", "Brodvice, Czechia"),
                                                                    ("Czechia", "Czechia")])))[1] == [
        49.95, 15.27, "Brodvice"]
    assert summary(places_of(world, made("A made-up road closes in Greece.", [("Brodvice", "Brodvice, Czechia")]))) == (
        [("GR", "country", "names")], None)
    # Anything else in brackets is not that town, nor is a town after a comma that is no region of it.
    for title in ("Kalimera (song)", "Kalimera (U.S. state)", "Kalimera, Ohio"):
        assert summary(places_of(world, made("A made-up bank opens in Greece.", [("Kalimera", title)]))) == (
            [("GR", "country", "names")], None), title
    # A town with no country named is never taken.
    assert summary(places_of(world, made("A made-up road closes.", [("Kalimera", "Kalimera")]))) == ([], None)
    # Two towns far apart: the chips, no marker.
    far = places_of(world, made("Ferries between Navutoka in Fiji and Ulavai in Tonga stop.",
                                [("Navutoka", "Navutoka"), ("Fiji", "Fiji"), ("Ulavai", "Ulavai"),
                                 ("Tonga", "Tonga")]))
    assert [place["name"] for place in far["places"]] == ["Fiji", "Tonga", "Navutoka", "Ulavai"] and far["pin"] is None
    # A key of three letters has no code, so no towns; and without place lists, countries only.
    assert summary(places_of(world, made("Made-up talks in Somaliland.", [("Testtown", "Testtown")]))) == (
        [("A3:SOL", "country", "names")], None)
    bare = WorldPlaces(Busiest(CountryShapes(SHAPES), BUILTIN), None)
    assert summary(places_of(bare, made("Floods near Kalimera, Greece.", [("Kalimera", "Kalimera")]))) == (
        [("GR", "country", "names")], None)


# Made-up towns and regions of a made-up part of Greece, for the rules of a title's qualifier and of namesakes.
TESTORIA = [{"id": "r:GR.90", "kind": "region", "code": "GR.90", "cc": "GR", "name": "Testoria"},
            {"id": "r:GR.91", "kind": "region", "code": "GR.91", "cc": "GR", "name": "Lamberia"},
            # A village called like the other region, and a town called like its own region.
            {"id": "g:9100001", "kind": "town", "name": "Testoria", "cc": "GR", "region": "GR.91", "lat": 38.5,
             "lon": 22.0, "size": 5000},
            {"id": "g:9100002", "kind": "town", "name": "Lamberia", "cc": "GR", "region": "GR.91", "lat": 39.0,
             "lon": 22.5, "size": 200000},
            # Two towns of one name far apart: one ten times the other, then two of a size.
            {"id": "g:9100003", "kind": "town", "name": "Portwell", "cc": "GR", "region": "GR.90", "lat": 37.0,
             "lon": 22.0, "size": 600000},
            {"id": "g:9100004", "kind": "town", "name": "Portwell", "cc": "GR", "region": "GR.91", "lat": 40.0,
             "lon": 23.0, "size": 60000},
            {"id": "g:9100005", "kind": "town", "name": "Santa Testa", "cc": "GR", "region": "GR.90", "lat": 37.5,
             "lon": 21.0, "size": 300000},
            {"id": "g:9100006", "kind": "town", "name": "Santa Testa", "cc": "GR", "region": "GR.91", "lat": 40.5,
             "lon": 21.5, "size": 70000},
            # A town of the same name in another country.
            {"id": "g:9100007", "kind": "town", "name": "Ferrytown", "cc": "GR", "region": "GR.90", "lat": 37.2,
             "lon": 22.2, "size": 40000},
            {"id": "g:9100008", "kind": "town", "name": "Ferrytown", "cc": "NL", "lat": 52.0, "lon": 5.0,
             "size": 40000}]


@pytest.fixture
def testoria(tmp_path, monkeypatch):
    from engine import placedb
    rows = json.loads(placedb.FAKE_FILE.read_text(encoding="utf-8")) + TESTORIA
    made_up = tmp_path / "places.json"
    made_up.write_text(json.dumps(rows), encoding="utf-8")
    monkeypatch.setattr(placedb, "FAKE_FILE", made_up)
    db = open_fake()
    yield db
    db.close()


def test_a_qualifier_a_region_and_namesakes_decide_the_town(testoria):
    world = WorldPlaces(Busiest(CountryShapes(SHAPES), BUILTIN), testoria)

    def town(title, text="A made-up fair opens in Greece."):
        found = places_of(world, made(text, [(title.split(",")[0].split(" (")[0], title)]))
        towns = [place["key"] for place in found["places"] if place["key"].startswith("p:")]
        return towns[0] if towns else None

    # A region after the comma: only a town inside it; a region it is not in, or none of that name: none.
    assert town("Portwell, Lamberia") == "p:g:9100004"
    assert town("Portwell, Testoria") == "p:g:9100003"
    assert town("Santa Testa, Lamberia") == "p:g:9100006"
    assert town("Portwell, Nowhere") is None
    # Anything else in brackets is not that town ("Georgia (U.S. state)", "Washington (state)").
    assert town("Portwell (state)") is None and town("Portwell (Testoria)") is None
    # A bare name: the biggest only when it is ten times each other; two of a size far apart: none.
    assert town("Portwell") == "p:g:9100003"
    assert town("Santa Testa") is None
    # A title that is also a region's name: only a town of that name inside that region (the village Testoria
    # lies in Lamberia, so it is not meant; the town Lamberia lies in Lamberia, so it is).
    assert town("Testoria") is None
    assert town("Lamberia") == "p:g:9100002"
    # Two countries named, a town of the name in each: none; one country named: its own.
    assert town("Ferrytown", "A made-up ferry links Greece and the Netherlands.") is None
    assert town("Ferrytown") == "p:g:9100007"


def test_parts_of_countries_namesakes_and_waters_only_from_the_sentence(lists):
    world = WorldPlaces(Busiest(CountryShapes(SHAPES), BUILTIN), lists)
    # Articles of a part of a country are that country.
    assert summary(places_of(world, made("Made-up strikes across the strip.", [("strip", "Gaza Strip")]))) == (
        [("PS", "country", "link")], None)
    assert summary(places_of(world, made("A made-up record in the north.", [("north", "England"), ("x", "Wales")]))) == (
        [("GB", "country", "link")], None)
    # Words linking a namesake of a country are not that country; the same words not linked are.
    state = made("A made-up storm hits Atlanta, Georgia, United Kingdom.", [("Georgia", "Georgia (U.S. state)")])
    assert summary(places_of(world, state)) == ([("GB", "country", "names")], None)
    assert summary(places_of(world, made("A made-up storm hits Batumi, Georgia."))) == ([("GE", "country", "names")], None)
    # A sea or strait only from the event's own sentence: a topic line that names one adds no marker.
    topic = made("A made-up ban on travel is announced.",
                 topics=[("Made-up relations, Gulf of Guinea crossings", "Made-up relations", "Gulf of Guinea crossings")])
    assert summary(places_of(world, topic)) == ([], None)
    # A topic line's second article gives its country too.
    assert summary(places_of(world, made("Made-up talks resume.", topics=[("Talks, Greece", "Made-up talks", "Greece")]))) == (
        [("GR", "country", "link")], None)


def test_places_are_worked_out_once_per_event_and_forgotten_with_it(lists):
    world = WorldPlaces(Busiest(CountryShapes(SHAPES), BUILTIN), lists)
    one, two = made("Made-up floods in Greece."), made("Made-up floods in Fiji.")
    assert world.pending([one, two]) == [one, two]
    world.prepare([one, two])
    assert world.pending([one, two]) == [] and world.of(two)["places"][0]["key"] == "FJ"
    world.pending([two])
    assert one["id"] not in world._cache
    assert world.of(one) == {"places": [], "pin": None}


# ------------------------------------------------------------------ through the engine, --source fake

async def news_on(client):
    answer = await client.post("/api/layers", json={"news": True})
    assert answer.status == 200


async def world(client):
    answer = await client.get("/api/news/world")
    assert answer.status == 200, await answer.text()
    return await answer.json()


def table(answer):
    """(day back, group, text start, place names, pin name)."""
    out = []
    for back, day in enumerate(answer["days"]):
        for group in day["groups"]:
            for event in group["events"]:
                out.append((back, group["name"], event["text"][:24], [place["name"] for place in event["places"]],
                            event["pin"][2] if event["pin"] else None))
    return out


# The made-up World today of --source fake (docs/ARCHITECTURE.md, "World today from Wikipedia", --source fake).
FAKE_TABLE = [
    (0, "Armed conflicts and attacks", "Truck convoys are stopped", ["Czech Republic", "Brodvice"], "Brodvice"),
    (0, "Armed conflicts and attacks", "A made-up patrol boat is", ["Gulf of Guinea"], "Gulf of Guinea"),
    (0, "Disasters and accidents", "Floods cut the road betw", ["Greece", "Kalimera"], "Kalimera"),
    (0, "Disasters and accidents", "Ferry services between N", ["Fiji", "Tonga", "Navutoka", "Ulavai"], None),
    (0, "Business and economy", "The Netherlands reports ", ["Netherlands"], None),
    (1, "Science and technology", "A made-up test satellite", [], None),
    (1, "Science and technology", "Researchers in Testhaven", ["Netherlands", "Testhaven"], "Testhaven"),
    (1, "Sports", "A made-up sailing race ar", ["Greece"], None),
]


async def test_the_made_up_world_today_gives_the_table_of_the_docs(start):
    client = await start(source="fake")
    off = await world(client)
    assert (off["on"], off["rev"], off["enabled"], off["state"], off["read"], off["days"]) == (
        False, 0, True, "off", None, [])
    await news_on(client)
    answer = await world(client)
    assert set(answer) == {"on", "rev", "enabled", "state", "detail", "read", "today", "lists", "days", "credit"}
    assert (answer["on"], answer["rev"], answer["enabled"], answer["state"], answer["lists"]) == (
        True, 1, True, "live", "fake")
    today = datetime.now(timezone.utc).date()
    assert answer["today"] == today.isoformat() and answer["days"][0]["day"] == today.isoformat()
    assert [day["events"] for day in answer["days"]] == [5, 3]
    assert [(back, group, text[:24], names, pin) for back, group, text, names, pin in table(answer)] == [
        (back, group, text[:24], names, pin) for back, group, text, names, pin in FAKE_TABLE]
    assert len(WORLD) == 8
    first = answer["days"][0]["groups"][0]["events"][0]
    assert set(first) == {"id", "text", "cited", "topics", "links", "places", "pin"}
    assert first["topics"] == [["Testland border dispute", True], ["Brodsko Uplands protests", False]]
    assert first["links"] == [["Brodvice", 0], ["Czech Republic", 1]] and first["cited"] == ["Example Wire"]
    assert first["pin"] == [49.95, 15.27, "Brodvice"]
    assert answer["credit"] == {"by": "Wikipedia's contributors", "licence": "CC BY-SA 4.0"}
    # No address of any kind in the answer.
    assert "http" not in json.dumps(answer) and "page" not in json.dumps(answer)
    status = next(entry for entry in (await (await client.get("/api/state")).json())["sources"]
                  if entry["id"] == "fake-world")
    assert (status["label"], status["count"], status["state"]) == ("Test world today", 8, "live")


async def test_switched_off_a_query_and_a_changed_copy(start):
    client = await start(source="fake")
    await news_on(client)
    answer = await client.get("/api/news/world?day=1")
    assert answer.status == 400 and (await answer.json()) == {"error": "wanted: nothing after the address"}
    before = await world(client)
    changed = await client.post("/api/test/news", json={"world": "next"})
    assert changed.status == 200 and (await changed.json()) == {"events": 9}
    after = await world(client)
    assert after["rev"] == before["rev"] + 1 and [day["events"] for day in after["days"]] == [6, 3]
    old = {event["id"] for day in before["days"] for group in day["groups"] for event in group["events"]}
    new = {event["id"] for day in after["days"] for group in day["groups"] for event in group["events"]}
    assert len(new - old) == 2 and len(old - new) == 1
    for wrong in ({"world": "again"}, {"world": "next", "add": ["serious"]}):
        assert (await client.post("/api/test/news", json=wrong)).status == 400
    await client.put("/api/settings", json={"news_off": ["fake-world"]})
    off = await world(client)
    assert (off["on"], off["enabled"], off["state"], off["days"]) == (True, False, "off", [])
    await client.post("/api/layers", json={"news": False})
    assert (await client.post("/api/test/news", json={"world": "next"})).status == 409


async def test_opening_world_today_pages_is_noted_with_the_made_up_news(start):
    client = await start(source="fake")
    engine_ = client.engine
    assert (await client.post("/api/open", json={"world": "portal"})).status == 404       # the layer is off
    await news_on(client)
    answer = await world(client)
    today = answer["days"][0]["day"]
    first = answer["days"][0]["groups"][0]["events"][0]
    asks = [f"page:{today}", f"{first['id']}/link:0", f"{first['id']}/link:1", f"{first['id']}/topic:0",
            "licence", "portal"]
    for which in asks:
        reply = await client.post("/api/open", json={"world": which})
        assert reply.status == 204, which
    stamp = date.fromisoformat(today)
    assert engine_.world_opened == [
        day_page(stamp), "https://en.wikipedia.org/wiki/Brodvice", "https://en.wikipedia.org/wiki/Czechia",
        "https://en.wikipedia.org/wiki/Testland_border_dispute", "https://creativecommons.org/licenses/by-sa/4.0/",
        "https://en.wikipedia.org/wiki/Portal:Current_events"]
    for which in ("page:2020-01-01", f"{first['id']}/topic:1", f"{first['id']}/link:2", "wt:20200101:000000000000/link:0",
                  "page:x", "http://example.com/", "Portal"):
        assert (await client.post("/api/open", json={"world": which})).status == 404, which
    assert (await client.post("/api/open", json={"world": 5})).status == 400
    assert (await client.post("/api/open", json={"world": "portal", "news": "x"})).status == 400
    assert len(engine_.world_opened) == 6


async def test_the_live_engine_keeps_its_copy_in_the_data_folder_and_never_asks_while_the_layer_is_off(start, home):
    client = await start(source="live")
    source = client.engine.news.world_source()
    assert source.id == "wikipedia" and source.folder == home / "news" and source.opt_in is False
    assert source.requests == 0
    answer = await world(client)
    assert (answer["on"], answer["state"], answer["days"]) == (False, "off", [])


# ------------------------------------------------------------------ the briefing's input

async def test_the_brief_is_plain_text_with_its_credit_and_each_days_page():
    news = make_news("fake")
    off = news.world_brief()
    assert (off["read"], off["days"], off["licence"]) == (None, [], "CC BY-SA 4.0")
    await news.start()
    from engine.news.places import load_places
    from engine.countries import countries_answer
    shapes = CountryShapes(countries_answer(None, Path("."), "fake")["countries"])
    lists = open_fake()
    try:
        places = WorldPlaces(Busiest(shapes, load_places()), lists)
        places.prepare(places.pending(news.world_events()))
        brief = news.world_brief(places)
        one_day = news.world_brief(places, days=1)
        news.set_switches(["fake-world"])
        switched_off = news.world_brief(places)
    finally:
        lists.close()
        await news.stop()
    assert set(brief) == {"source", "by", "licence", "licence_link", "read", "days"}
    assert (brief["source"], brief["by"], brief["licence"], brief["licence_link"]) == (
        "Wikipedia, Current events", "Wikipedia's contributors", "CC BY-SA 4.0",
        "https://creativecommons.org/licenses/by-sa/4.0/")
    assert [day["page"] for day in brief["days"]] == [day_page(date.fromisoformat(day["day"])) for day in brief["days"]]
    event = brief["days"][0]["groups"][0]["events"][0]
    event = dict(event)
    spot = event.pop("spot")
    assert event == {"text": WORLD[0][3], "topics": ["Testland border dispute", "Brodsko Uplands protests"],
                     "places": ["Czech Republic", "Brodvice"], "countries": ["CZ"], "keys": ["CZ", event["keys"][1]]}
    # The World briefing's place for "Show on the map" (part 2): the first place, described.
    assert event["keys"][1].startswith("p:") and spot["name"] == "Czech Republic" and len(spot["bbox"]) == 4
    assert set(spot) == {"name", "lat", "lon", "bbox"}
    assert '"id"' not in json.dumps(brief["days"]) and "Example Wire" not in json.dumps(brief)
    assert len(one_day["days"]) == 1 and one_day["days"][0] == brief["days"][0] and len(brief["days"]) == 2
    assert set(switched_off) == set(brief) and (switched_off["read"], switched_off["days"]) == (None, [])


def test_the_fake_ids_and_the_made_up_days():
    assert FAKE_IDS[-1] == "fake-world"
    days = made_up_world(NOW)
    assert [day["day"] for day in days] == ["2026-12-16", "2026-12-15"]
    assert clean_days(days, TODAY) == days
    assert "made-up" in json.dumps(made_up_world(NOW, changed=True))


# ------------------------------------------------------------------ What's new

def test_the_0_3_37_whats_new_entry_tells_of_world_today():
    entries = json.loads((ROOT / "engine" / "data" / "whats-new.json").read_text(encoding="utf-8"))
    entry = next(entry for entry in entries["notes"] if entry["version"] == "0.3.37")
    words = " ".join(entry["lines"])
    assert entry["date"] == "2026-12-16" and "World today" in words and "CC BY-SA 4.0" in words
    assert 2 <= len(entry["lines"]) <= 5
    for line in entry["lines"]:
        assert 10 <= len(line) <= 200 and line.endswith(".") and not set(line) & set("<>`*_[]#|")
