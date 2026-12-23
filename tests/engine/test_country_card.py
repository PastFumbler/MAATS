"""A country's card (docs/ARCHITECTURE.md, "Countries", "The card"): its
description and key facts read from a Wikipedia article page, kept on this
PC and refreshed after 30 days; the ships flagged and planes registered
there among those held (hidden planes never); the news held that names it or
lies in it; and the route GET /api/country/<key>.

No network: Wikipedia is played by a small server on this PC that answers
article pages in the shape of the real ones (made-up countries, made-up
words). Every name, figure and address in here is made up.
"""

import asyncio
import json
import time
from urllib.parse import unquote

import pytest
from aiohttp import web

from conftest import open_ws, next_message
from engine import PRODUCT, PROJECT_URL
from engine import countryfacts
from engine.countrycard import CountryShapes, code_of, counts, country_news
from engine.countryfacts import (ARTICLE_BASE, FIRST_PAUSE, KEEP_DAYS, PER_MINUTE, RETRY_SECONDS, CountryFacts,
                                 FakeCountryFacts,
                                 NoCountryFacts, article_address, file_of, infobox_facts, make_country_facts, plain,
                                 read_article, read_kept, shorten, tidy)
from engine.news.model import NewsItem
from engine.news.store import NewsStore
from engine.protocol import KIND_PLANE, KIND_SHIP

DAY = 86400.0


# ------------------------------------------------------------------ made-up article pages

def article(title="Testland", paragraphs=None, rows=None, short="Made-up country in the Test Sea",
            disambiguation=False, revision=4242):
    """An article page in the shape of Wikipedia's: the canonical address and the revision in the head, the short
    description, an infobox, the lead's paragraphs, then a section the description must not reach."""
    paragraphs = paragraphs if paragraphs is not None else [
        'Testland<sup class="mw-ref reference"><a href="#cite_note-1">[1]</a></sup>, officially the '
        '<b>Republic of Testland</b> <span class="rt-commentedText nowrap">(<span class="IPA nopopups noexcerpt">'
        '/ˈtɛstlənd/</span>)</span>, is a made-up country in the Test Sea.<sup class="noprint Inline-Template">'
        '[<i>citation needed</i>]</sup> Its capital is <a href="./Testville">Testville</a>.',
        'It has an area of 1,234 km<sup>2</sup> and borders Sampleland to the north.',
    ]
    rows = rows if rows is not None else [
        ('<th class="infobox-label">Capital<div class="ib-country-largest">and largest city</div></th>',
         '<td class="infobox-data">Testville<br><span class="plainlinks nourlexpansion"><span class="geo-inline">'
         '<span class="geo-dms">1°N 2°E</span></span></span></td>'),
        ('<th class="infobox-label">Official\xa0languages</th>',
         '<td class="infobox-data"><div class="plainlist"><ul><li>Testish</li><li>Sampleese'
         '<sup class="reference">[a]</sup></li></ul></div></td>'),
        ('<th colspan="2" class="infobox-header">Population</th>', ''),
        ('<th class="infobox-label">•\xa02026 estimate</th>',
         '<td class="infobox-data">1,234,567<sup class="reference">[4]</sup> (190th)</td>'),
        ('<th class="infobox-label">•\xa02020\xa0census</th>', '<td class="infobox-data">1,100,000</td>'),
        ('<th class="infobox-label">•\xa0Density</th>', '<td class="infobox-data">12/km2</td>'),
        ('<th class="infobox-label"><a href="./Currency">Currency</a></th>',
         '<td class="infobox-data">Test crown (TST)</td>'),
    ]
    infobox = "".join(f"<tr>{label}{value}</tr>" for label, value in rows)
    lead = "".join(f'<p id="mw{n}">{paragraph}</p>' for n, paragraph in enumerate(paragraphs))
    marker = '<meta property="mw:PageProp/disambiguation">' if disambiguation else ""
    return (
        f'<!DOCTYPE html><html><head><title>{title} - Wikipedia</title>'
        f'<link rel="canonical" href="https://en.wikipedia.org/wiki/{title.replace(" ", "_")}">'
        f'<script>RLCONF={{"wgPageName":"{title}","wgRevisionId":{revision}}};</script></head><body>'
        '<div class="mw-parser-output"><p>A notice of the site round the article, not its words.</p></div>'
        '<div id="mw-content-text" class="mw-body-content"><div class="mw-content-ltr mw-parser-output">'
        f'<section data-mw-section-id="0">{marker}'
        f'<div class="shortdescription nomobile noexcerpt noprint searchaux" style="display:none">{short}</div>'
        '<div role="note" class="hatnote navigation-not-searchable">For the song, see Testland (song).</div>'
        f'<p class="mw-empty-elt"></p><table class="infobox ib-country vcard"><tbody>{infobox}</tbody></table>'
        f'{lead}<style>.x{{color:red}}</style></section>'
        '<section data-mw-section-id="1"><div class="mw-heading mw-heading2"><h2 id="History">History</h2></div>'
        '<p>The history of Testland is long and none of it belongs in the description.</p></section>'
        '</div></div></body></html>')


def disambiguation_page(title):
    return article(title, paragraphs=[f"{title} may refer to several made-up places, listed below for the test."],
                   rows=[], short="Topics referred to by the same term", disambiguation=True)


# ------------------------------------------------------------------ reading a page

def test_the_description_is_the_leads_plain_text_without_footnotes_or_pronunciation():
    read = read_article(article())
    assert read["title"] == "Testland" and read["revision"] == 4242
    assert read["short"] == "Made-up country in the Test Sea"
    assert read["description"] == (
        "Testland, officially the Republic of Testland, is a made-up country in the Test Sea. "
        "Its capital is Testville.\n\nIt has an area of 1,234 km2 and borders Sampleland to the north.")
    assert read["shortened"] is False and read["disambiguation"] is False
    assert "History" not in read["description"] and "notice" not in read["description"]


def test_the_key_facts_come_from_the_infobox_with_the_populations_year():
    assert read_article(article())["facts"] == [
        ["Capital", "Testville"], ["Population", "1,234,567 (2026 estimate)"], ["Currency", "Test crown (TST)"],
        ["Official languages", "Testish, Sampleese"]]


def test_a_population_without_a_year_says_so_and_missing_facts_are_left_out():
    facts = infobox_facts([("Population", "0 (uninhabited)"), ("Official language", "Testish")])
    assert facts == [["Population", "0 (year not given)"], ["Official language", "Testish"]]
    assert infobox_facts([]) == []
    assert infobox_facts([("Population (2019)", "45,000")]) == [["Population", "45,000 (2019)"]]


def test_a_long_lead_is_cut_after_a_whole_sentence_and_said_to_be_shortened():
    sentence = "Testland grows made-up apples on every one of its made-up hills. "
    text, cut = shorten([sentence * 30, "A second paragraph."])
    assert cut and len(text) <= countryfacts.DESCRIPTION_MOST and text.endswith("hills.")
    text, cut = shorten(["One.", "Two.", "Three."])
    assert cut and text.count("\n\n") == 1             # at most two paragraphs


def test_hostile_markup_comes_out_as_plain_words_only():
    page = article(paragraphs=[
        'Evil<script>alert(1)</script><img src=x onerror="alert(2)"> land <b onclick="x()">is</b> made up '
        '&lt;script&gt;alert(3)&lt;/script&gt; <iframe src="https://example.invalid/"></iframe>for the test '
        'javascript:alert(4) ‮evil‬ <span style="display: none">hidden words</span>right here.'])
    read = read_article(page)
    text = read["description"]
    assert "<" not in text and ">" not in text and "alert(1)" not in text and "hidden words" not in text
    assert "‮" not in text and "onerror" not in text
    assert text.startswith("Evil land is made up scriptalert(3)/script for the test javascript:alert(4) evil right here.")


def test_plain_and_tidy():
    assert plain("a\x00b​c  d", 20) == "abc d"
    assert plain("x" * 50 + " " + "y" * 50, 60).endswith("…")
    assert len(plain("word " * 100, 60)) <= 60
    assert plain("one\n\ntwo", 50, paragraphs=True) == "one\n\ntwo"
    assert plain(None, 10) == ""
    assert tidy("Testland ( ; ) , is[1] here [a].") == "Testland, is here."


def test_a_broken_page_gives_what_it_could_read():
    read = read_article("<html><body><div id='mw-content-text'><p>" + "Unclosed words of a made-up land " * 3)
    assert read["title"] == "" and read["facts"] == []
    assert read_article("")["description"] == ""


def test_addresses_are_built_only_from_a_plain_title():
    assert article_address("Ivory Coast") == "https://en.wikipedia.org/wiki/Ivory_Coast"
    assert article_address("Côte d'Ivoire") == "https://en.wikipedia.org/wiki/C%C3%B4te_d'Ivoire"
    assert article_address("Georgia (country)") == "https://en.wikipedia.org/wiki/Georgia_(country)"
    for bad in ("", "a/b", "x#y", "<b>", "a\nb", "x" * 200, None, "Special:Random|x"):
        assert article_address(bad) is None
    assert file_of("A3:SOL") == "A3-SOL.json" and file_of("FI") == "FI.json"


# ------------------------------------------------------------------ Wikipedia played on this PC

class Wikipedia:
    """Article pages by title; counts what was asked and with which headers."""

    def __init__(self):
        self.pages: dict[str, str | int] = {}
        self.moved: dict[str, str] = {}             # a title -> the title it redirects to (301)
        self.asked: list[str] = []
        self.headers: list[dict] = []
        self.status = 200
        self.retry_after = None

    def app(self):
        async def page(request):
            title = unquote(request.match_info["title"]).replace("_", " ")
            self.asked.append(title)
            self.headers.append(dict(request.headers))
            if self.status != 200:
                headers = {"Retry-After": str(self.retry_after)} if self.retry_after else {}
                return web.Response(status=self.status, headers=headers)
            if title in self.moved:
                return web.Response(status=301, headers={"Location": f"/wiki/{self.moved[title].replace(' ', '_')}"})
            found = self.pages.get(title, 404)
            if isinstance(found, int):
                return web.Response(status=found)
            return web.Response(text=found, content_type="text/html", headers={"Set-Cookie": "session=x"})
        app = web.Application()
        app.router.add_get("/wiki/{title}", page)
        return app


class Clock:
    def __init__(self, now=1_800_000_000.0):
        self.now = now

    def __call__(self):
        return self.now


@pytest.fixture
async def wiki(aiohttp_server):
    stand_in = Wikipedia()
    server = await aiohttp_server(stand_in.app())
    stand_in.base = f"http://127.0.0.1:{server.port}/wiki/"
    return stand_in


@pytest.fixture
async def facts(wiki, home):
    clock, ticks = Clock(), Clock(1000.0)
    found = CountryFacts(home / "countries", clock=clock, base=wiki.base, monotonic=ticks)
    found.clock, found.ticks = clock, ticks
    yield found
    await found.stop()


async def settled(facts, seconds=3.0):
    """Waits until the look-up has nothing left to do."""
    for _ in range(int(seconds * 100)):
        if not facts._queue:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the look-up did not finish")


async def test_the_first_card_fetches_once_keeps_it_on_this_pc_and_never_asks_again(wiki, facts, home):
    wiki.pages["Testland"] = article()
    assert facts.about("TL", "Testland") == {"state": "fetching"}
    assert facts.about("TL", "Testland") == {"state": "fetching"}      # one fetch, however often asked
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about["state"] == "kept" and about["title"] == "Testland" and about["link"] == "wikipedia"
    assert about["description"].startswith("Testland, officially") and about["facts"][0] == ["Capital", "Testville"]
    assert about["fetched"] == time.strftime("%Y-%m-%d", time.gmtime(facts.clock.now)) and about["old"] is False
    assert wiki.asked == ["Testland"] and facts.requests == 1
    kept = json.loads((home / "countries" / "TL.json").read_text(encoding="utf-8"))
    assert kept["key"] == "TL" and kept["found"] is True and kept["revision"] == 4242
    assert facts.page_of("TL") == "https://en.wikipedia.org/wiki/Testland"
    # A new engine reads the kept copy and asks nobody.
    again = CountryFacts(home / "countries", clock=facts.clock, base=wiki.base)
    assert again.about("TL", "Testland")["state"] == "kept"
    await asyncio.sleep(0.05)
    assert wiki.asked == ["Testland"]
    await again.stop()


async def test_wikipedia_is_told_the_app_and_its_address_and_keeps_no_cookie(wiki, facts):
    wiki.pages["Testland"] = article()
    facts.about("TL", "Testland")
    await settled(facts)
    wiki.pages["Sampleland"] = article("Sampleland")
    facts.about("SL", "Sampleland")
    await settled(facts)
    headers = wiki.headers
    assert len(wiki.asked) == 2
    assert headers[0]["User-Agent"] == f"{PRODUCT} ({PROJECT_URL})"
    assert "gzip" in headers[0]["Accept-Encoding"]
    assert "Cookie" not in headers[1]


async def test_a_copy_older_than_30_days_is_read_again_in_the_background(wiki, facts):
    wiki.pages["Testland"] = article(revision=1)
    facts.about("TL", "Testland")
    await settled(facts)
    facts.clock.now += (KEEP_DAYS - 1) * DAY
    assert facts.about("TL", "Testland")["old"] is False
    await asyncio.sleep(0.05)
    assert len(wiki.asked) == 1
    facts.clock.now += 2 * DAY
    wiki.pages["Testland"] = article(revision=2)
    about = facts.about("TL", "Testland")
    assert about["state"] == "kept" and about["old"] is True and about["refreshing"] is True
    assert about["revision"] == 1                                # the old copy is shown meanwhile
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about["revision"] == 2 and about["old"] is False and len(wiki.asked) == 2


async def test_a_refresh_that_fails_keeps_the_old_copy(wiki, facts, home):
    wiki.pages["Testland"] = article(revision=1)
    facts.about("TL", "Testland")
    await settled(facts)
    facts.clock.now += (KEEP_DAYS + 1) * DAY
    wiki.status = 500
    facts.about("TL", "Testland")
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about["state"] == "kept" and about["revision"] == 1 and about["old"] is True and not about["refreshing"]
    assert json.loads((home / "countries" / "TL.json").read_text(encoding="utf-8"))["revision"] == 1


def unreadable(page: str) -> str:
    """An article page whose layout the reader does not know: the article's own part is not marked."""
    return page.replace('id="mw-content-text"', 'id="a-new-layout"')


async def test_a_page_that_gives_no_words_is_a_failure_never_no_article(wiki, facts, home):
    assert read_article(unreadable(article()))["description"] == ""
    wiki.pages["Testland"] = unreadable(article())
    facts.about("TL", "Testland")
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about == {"state": "failed", "why": "Wikipedia's page could not be read."}
    assert not (home / "countries" / "TL.json").exists() and facts.paused_until == 0.0
    # Asked again after RETRY_SECONDS, not 30 days later.
    wiki.pages["Testland"] = article()
    facts.ticks.now += RETRY_SECONDS + 1
    facts.about("TL", "Testland")
    await settled(facts)
    assert facts.about("TL", "Testland")["state"] == "kept" and len(wiki.asked) == 2


async def test_a_refresh_that_gives_no_words_keeps_the_old_copy(wiki, facts, home):
    wiki.pages["Testland"] = article(revision=1)
    facts.about("TL", "Testland")
    await settled(facts)
    facts.clock.now += (KEEP_DAYS + 1) * DAY
    wiki.pages["Testland"] = unreadable(article(revision=2))
    facts.about("TL", "Testland")
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about["state"] == "kept" and about["revision"] == 1 and about["link"] == "wikipedia"
    kept = json.loads((home / "countries" / "TL.json").read_text(encoding="utf-8"))
    assert kept["found"] is True and kept["revision"] == 1


async def test_offline_with_nothing_kept_says_so_in_words_and_waits_before_asking_again(wiki, facts):
    wiki.status = 503
    wiki.retry_after = 120
    facts.about("TL", "Testland")
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about["state"] == "failed" and about["why"] == "Wikipedia asked to wait; tried again later."
    assert facts.paused_until >= facts.ticks.now + 120
    # Not asked again before RETRY_SECONDS, nor while paused.
    assert facts.about("TL", "Testland")["state"] == "failed" and len(wiki.asked) == 1
    wiki.status = 200
    wiki.pages["Testland"] = article()
    facts.ticks.now += RETRY_SECONDS + 1
    facts.about("TL", "Testland")
    await settled(facts)
    assert facts.about("TL", "Testland")["state"] == "kept"


async def test_an_unreachable_wikipedia_is_said_plainly(home):
    facts = CountryFacts(home / "countries", base="http://127.0.0.1:9/wiki/")     # a closed port
    facts.about("TL", "Testland")
    await settled(facts)
    about = facts.about("TL", "Testland")
    assert about == {"state": "failed", "why": "Wikipedia could not be reached (no internet?)."}
    await facts.stop()


async def test_offline_every_country_opened_during_the_pause_is_told_why_and_asked_once_it_ends(home):
    ticks = Clock(1000.0)
    facts = CountryFacts(home / "countries", base="http://127.0.0.1:9/wiki/", monotonic=ticks)     # a closed port
    offline = {"state": "failed", "why": "Wikipedia could not be reached (no internet?)."}
    facts.about("TL", "Testland")
    await settled(facts, seconds=15.0)
    assert facts.about("TL", "Testland") == offline and facts.requests == 1
    # A second country, opened during the pause: not asked, and told the same reason (not "asked to wait").
    facts.about("SL", "Sampleland")
    await settled(facts)
    assert facts.about("SL", "Sampleland") == offline and facts.requests == 1
    # Asked again once the pause ends, not RETRY_SECONDS later; the one that failed waits its RETRY_SECONDS.
    ticks.now += FIRST_PAUSE + 1
    facts.about("TL", "Testland")
    facts.about("SL", "Sampleland")
    await settled(facts, seconds=15.0)
    assert facts.requests == 2
    await facts.stop()


async def test_no_article_is_kept_as_none_and_a_list_of_meanings_leads_to_the_country(wiki, facts):
    facts.about("NX", "Nowhereland")
    await settled(facts)
    about = facts.about("NX", "Nowhereland")
    assert about["state"] == "none" and about["link"] is None and facts.page_of("NX") is None
    wiki.pages["Georgiana"] = disambiguation_page("Georgiana")
    wiki.pages["Georgiana (country)"] = article("Georgiana (country)")
    facts.about("GG", "Georgiana")
    await settled(facts)
    assert wiki.asked[-2:] == ["Georgiana", "Georgiana (country)"]
    assert facts.about("GG", "Georgiana")["title"] == "Georgiana (country)"


async def test_the_titles_of_countries_whose_name_is_another_article(wiki, facts):
    wiki.pages["Republic of Ireland"] = article("Republic of Ireland")
    facts.about("IE", "Ireland")
    await settled(facts)
    assert wiki.asked == ["Republic of Ireland"]


async def test_pacing_a_minutes_ceiling_and_one_at_a_time(wiki, facts, monkeypatch):
    monkeypatch.setattr(countryfacts, "GAP_SECONDS", 0.0)            # the gap is tested below; here only the ceiling
    for n in range(PER_MINUTE + 2):
        wiki.pages[f"Land {n}"] = article(f"Land {n}")
    for n in range(PER_MINUTE + 2):
        facts.about(f"L{chr(65 + n)}", f"Land {n}")
    await settled(facts)
    assert len(wiki.asked) == PER_MINUTE
    states = [facts.about(f"L{chr(65 + n)}", f"Land {n}")["state"] for n in range(PER_MINUTE + 2)]
    assert states.count("kept") == PER_MINUTE and states.count("failed") == 2
    assert facts.about("LK", "Land 10")["why"] == "Many countries were opened this minute; tried again in a moment."
    # The two left over are asked once the minute is over, not RETRY_SECONDS later.
    facts.ticks.now += 61.0
    for n in (PER_MINUTE, PER_MINUTE + 1):
        facts.about(f"L{chr(65 + n)}", f"Land {n}")
    await settled(facts)
    assert len(wiki.asked) == PER_MINUTE + 2
    assert all(facts.about(f"L{chr(65 + n)}", f"Land {n}")["state"] == "kept" for n in range(PER_MINUTE + 2))


async def test_a_redirect_followed_is_a_request_counted_and_spaced(wiki, facts):
    wiki.moved["Old Testland"] = "Testland"
    wiki.pages["Testland"] = article()
    started = time.monotonic()
    facts.about("TL", "Old Testland")
    await settled(facts, seconds=5.0)
    assert wiki.asked == ["Old Testland", "Testland"] and facts.about("TL", "Old Testland")["state"] == "kept"
    assert facts.requests == 2 and len(facts._asked) == 2
    assert time.monotonic() - started >= countryfacts.GAP_SECONDS * 0.9           # the gap kept between the two


async def test_two_requests_are_never_closer_than_the_gap(wiki, home):
    wiki.pages["Testland"] = article()
    wiki.pages["Sampleland"] = article("Sampleland")
    facts = CountryFacts(home / "countries", base=wiki.base)          # the real clock
    started = time.monotonic()
    facts.about("TL", "Testland")
    facts.about("SL", "Sampleland")
    await settled(facts, seconds=5.0)
    assert len(wiki.asked) == 2 and time.monotonic() - started >= countryfacts.GAP_SECONDS * 0.9
    await facts.stop()


async def test_a_kept_copy_is_checked_again_when_read(home):
    folder = home / "countries"
    folder.mkdir(parents=True)
    (folder / "TL.json").write_text(json.dumps({"key": "XX", "found": True, "fetched": 1.0, "title": "T"}), "utf-8")
    assert read_kept(folder / "TL.json", "TL") is None                 # another country's
    (folder / "TL.json").write_text("{not json", "utf-8")
    assert read_kept(folder / "TL.json", "TL") is None
    (folder / "TL.json").write_text(json.dumps({"key": "TL", "found": True, "fetched": 1.0, "title": "a/b"}), "utf-8")
    assert read_kept(folder / "TL.json", "TL") is None                 # no article could have that title
    (folder / "TL.json").write_text(json.dumps({
        "key": "TL", "found": True, "fetched": 1.0, "title": "Testland", "revision": True,
        "description": "<b>bold</b>\x07 words", "facts": [["Capital", "<i>T</i>"], ["bad"], [1, 2]]}), "utf-8")
    kept = read_kept(folder / "TL.json", "TL")
    assert kept["description"] == "bbold/b words" and kept["facts"] == [["Capital", "iT/i"]] and kept["revision"] is None


async def test_made_up_and_none_ask_nobody():
    fake = FakeCountryFacts()
    assert fake.about("FI", "Finland") == {"state": "fetching"}
    about = fake.about("FI", "Finland")
    assert about["state"] == "kept" and "made-up" in about["description"] and about["title"] == "Finland (test)"
    # Said to be made up, with no article to open: never credited to Wikipedia.
    assert about["made_up"] is True and about["link"] is None
    fake.about("AQ", "Antarctica")
    assert fake.about("AQ", "Antarctica")["state"] == "failed"
    fake.about("A3:SOL", "Somaliland")
    assert fake.about("A3:SOL", "Somaliland")["state"] == "none"
    assert fake.requests == 0
    assert NoCountryFacts().about("FI", "Finland") == {"state": "off"}
    assert isinstance(make_country_facts("live", __import__("pathlib").Path(".")), CountryFacts)
    assert isinstance(make_country_facts("none", __import__("pathlib").Path(".")), NoCountryFacts)


# ------------------------------------------------------------------ counts and news, without the engine

SQUARE = {"key": "TL", "cc": "FI", "name": "Finland", "label": [25.0, 62.0], "wikidata": None,
          "parts": [[[20.0, 60.0, 30.0, 60.0, 30.0, 70.0, 20.0, 70.0, 20.0, 60.0],
                     [24.0, 64.0, 26.0, 64.0, 26.0, 66.0, 24.0, 66.0, 24.0, 64.0]]]}


def test_inside_a_country_its_hole_is_not():
    shapes = CountryShapes([SQUARE])
    assert shapes.inside("TL", 61.0, 21.0) and not shapes.inside("TL", 65.0, 25.0)
    assert not shapes.inside("TL", 50.0, 21.0) and not shapes.inside("XX", 61.0, 21.0)
    assert shapes.inside("TL", 61.0, 21.0 + 360.0)                     # another world copy


def ship(number, flag):
    return [f"s:{number}", KIND_SHIP, 60.0, 25.0, 0, 0, 0, None, 1, "S", 100, None, flag, 70, "A", None]


def plane(number, country):
    return [f"p:{number}", KIND_PLANE, 60.0, 25.0, 400, 90, 0, None, 1, "P", 30, 30000, None, None, country, None, None]


def test_ships_by_their_flag_planes_by_their_address_hidden_planes_never():
    items = {item[0]: item for item in (ship(1, "Finland"), ship(2, "Portugal (Madeira)"), ship(3, None),
                                        plane("a1", "Finland"), plane("a2", "Finland"), plane("a3", "Sweden"))}
    hidden = lambda object_id: object_id == "p:a2"
    assert counts(items, hidden, {"ships": True, "planes": True}, "FI") == {
        "ships": {"on": True, "count": 1, "held": 3}, "planes": {"on": True, "count": 1, "held": 2}}
    assert counts(items, hidden, {"ships": True, "planes": True}, "PT")["ships"]["count"] == 1
    assert counts(items, hidden, {"ships": False, "planes": False}, "FI") == {
        "ships": {"on": False, "count": 0, "held": 0}, "planes": {"on": False, "count": 0, "held": 0}}
    # A place with no code of its own: nothing flagged there, the totals still said.
    assert counts(items, hidden, {"ships": True, "planes": True}, None)["planes"] == {"on": True, "count": 0, "held": 2}
    assert code_of("United States (Alaska)") == "US" and code_of("Nowhere") is None and code_of(None) is None


def news_item(title, number, age=0.0, lat=None, lon=None):
    return NewsItem("press", "fake-press", "Example Shipping Daily", f"k{number}", title, time.time() - age,
                    ["other"], lat=lat, lon=lon, located="source" if lat is not None else None,
                    id=f"n:fake-press:{number:012x}")


def test_the_news_that_names_the_country_or_lies_in_it_newest_first():
    store = NewsStore([])
    store._task = object()                         # running, with no source to ask
    for item in (news_item("Ferries cut in Finland", 1, age=50),
                 news_item("Quake felt far away", 2, age=10, lat=61.0, lon=21.0),       # inside, names nothing
                 news_item("Quake in the hole", 3, age=5, lat=65.0, lon=25.0),          # in the hole: not inside
                 news_item("MSC Finland calls at Testhaven", 4, age=1),                 # a ship's name
                 news_item("Finland-flagged tanker detained abroad", 5, age=2),         # a flag: anywhere
                 news_item("New rules for Finland's ports", 6, age=100, lat=10.0, lon=10.0)):
        store._items[item.id] = item
    shapes = CountryShapes([SQUARE])
    found = country_news(store, shapes, "TL", most=2)
    assert found["count"] == 3
    assert [row[1] for row in found["rows"]] == ["Quake felt far away", "Ferries cut in Finland"]
    assert found["rows"][0][4:] == [61.0, 21.0, "in"]
    assert found["rows"][1][4:] == [62.0, 25.0, "names"]          # no position of its own: the country's point
    assert found["rows"][0][2] == "Example Shipping Daily"
    store._task = None
    assert country_news(store, shapes, "TL") == {"count": 0, "rows": []}


def square(key, cc, name, lon):
    """A made-up country: a small square, far from the others."""
    return {"key": key, "cc": cc, "name": name, "label": [lon + 0.5, -10.5], "wikidata": None,
            "parts": [[[lon, -11.0, lon + 1.0, -11.0, lon + 1.0, -10.0, lon, -10.0, lon, -11.0]]]}


def test_a_name_inside_a_longer_countrys_name_is_the_longer_ones():
    store = NewsStore([])
    store._task = object()
    for item in (news_item("Tanker grounded off American Samoa", 1, age=1),
                 news_item("Ferry strike in Northern Ireland", 2, age=2),
                 news_item("Port of Guinea-Bissau closed by storm", 3, age=3),
                 news_item("Storm hits Equatorial Guinea", 4, age=4),
                 news_item("Samoa and American Samoa brace for a cyclone", 5, age=5),
                 news_item("New port opens in Guinea", 6, age=6)):
        store._items[item.id] = item
    shapes = CountryShapes([square("WS", "WS", "Samoa", 10.0), square("AS", "AS", "American Samoa", 20.0),
                            square("IE", "IE", "Ireland", 30.0), square("GN", "GN", "Guinea", 40.0),
                            square("GW", "GW", "Guinea-Bissau", 50.0), square("GQ", "GQ", "Equatorial Guinea", 60.0)])
    titles = lambda key: [row[1] for row in country_news(store, shapes, key)["rows"]]
    assert titles("WS") == ["Samoa and American Samoa brace for a cyclone"]
    assert titles("AS") == ["Tanker grounded off American Samoa", "Samoa and American Samoa brace for a cyclone"]
    assert titles("IE") == []
    assert titles("GN") == ["New port opens in Guinea"]
    assert titles("GW") == ["Port of Guinea-Bissau closed by storm"]
    assert titles("GQ") == ["Storm hits Equatorial Guinea"]
    assert country_news(store, shapes, "XX") == {"count": 0, "rows": []}


# ------------------------------------------------------------------ the route

async def test_the_card_is_404_for_an_unknown_country_and_served_with_the_switch_off(start):
    client = await start(source="fake")
    # The place bar opens a country's card with the outlines off (stage R1): the switch does not hide it.
    off = await client.get("/api/country/FI")
    assert off.status == 200 and (await off.json())["name"] == "Finland"
    for bad in ("XX", "fi", "A3:ZZZ"):
        assert (await client.get(f"/api/country/{bad}")).status == 404, bad
    assert (await client.put("/api/settings", json={"countries": True})).status == 200
    for bad in ("XX", "fi", "A3:ZZZ", "A3%3Aso", "FIN", "F1"):
        assert (await client.get(f"/api/country/{bad}")).status == 404, bad
    assert (await client.get("/api/country/FI?x=1")).status == 404


async def test_the_card_of_a_made_up_country(start, dist):
    (dist / "flags").mkdir()
    (dist / "flags" / "fi.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
    client = await start(source="fake")
    await client.put("/api/settings", json={"countries": True})
    card = await (await client.get("/api/country/FI")).json()
    assert card["key"] == "FI" and card["cc"] == "FI" and card["name"] == "Finland" and card["flag"] == "fi"
    assert card["about"] == {"state": "fetching"} and card["lists"] == "fake"
    card = await (await client.get("/api/country/FI")).json()
    assert card["about"]["state"] == "kept" and card["about"]["facts"][1] == ["Population", "1,234,567 (2026 estimate)"]
    assert card["counts"]["ships"]["on"] is False and card["news"] == {"on": False, "count": 0, "rows": []}
    flag = await client.get("/assets/flags/fi.svg")
    assert flag.status == 200 and flag.content_type == "image/svg+xml"
    assert flag.headers["Content-Security-Policy"] == "default-src 'none'; style-src 'unsafe-inline'"
    # The same file by another way of writing its address (Windows ignores case; a backslash parts folders too).
    for other in ("/assets/Flags/FI.SVG", "/assets/flags%5Cfi.svg"):
        again = await client.get(other)
        if again.status == 200:
            assert again.headers["Content-Security-Policy"] == "default-src 'none'; style-src 'unsafe-inline'", other
    # No flag picture: none named.
    assert (await (await client.get("/api/country/NO")).json())["flag"] is None
    norway = await (await client.get("/api/country/A3:SOL")).json()
    assert norway["cc"] is None and norway["flag"] is None


async def test_the_cards_counts_and_news_with_the_made_up_fleet(start, monkeypatch):
    client = await start(source="fake")
    await client.put("/api/settings", json={"countries": True})
    ws = await open_ws(client)
    await client.post("/api/layers", json={"ships": True, "planes": True, "news": True})
    await next_message(ws, "upd")
    for _ in range(100):
        if client.engine.news._items:
            break
        await asyncio.sleep(0.05)
    items = client.engine.world.items
    planes_source = next(s for s in client.engine.sources if s.kind == "planes")
    hidden = {object_id for object_id, item in items.items() if item[1] == KIND_PLANE and planes_source.hidden(object_id)}
    card = await (await client.get("/api/country/FI")).json()
    held_planes = sum(1 for item in items.values() if item[1] == KIND_PLANE) - len(hidden)
    assert card["counts"]["planes"]["held"] == held_planes
    assert card["counts"]["ships"]["held"] == sum(1 for item in items.values() if item[1] == KIND_SHIP)
    finnish = sum(1 for item in items.values() if item[1] == KIND_SHIP and code_of(item[12]) == "FI")
    assert card["counts"]["ships"]["count"] == finnish
    # Every plane hidden: none counted, not even in the number held.
    monkeypatch.setattr(type(planes_source), "hidden", lambda self, object_id: True)
    card = await (await client.get("/api/country/FI")).json()
    assert card["counts"]["planes"] == {"on": True, "count": 0, "held": 0}
    # Fiji is named by a made-up headline.
    fiji = await (await client.get("/api/country/FJ")).json()
    assert fiji["news"]["on"] and any("Fiji" in row[1] and row[6] == "names" for row in fiji["news"]["rows"])
    await ws.close()


async def test_the_engine_opens_the_article_and_the_licence_with_the_switch_on_or_off(start):
    client = await start(source="fake")
    engine = client.engine
    # Switch off (the default): the place bar's Country card still carries its links (stage R1).
    assert (await client.post("/api/open", json={"country": "wikipedia:FI"})).status == 204
    assert (await client.post("/api/open", json={"country": "licence"})).status == 204
    await client.put("/api/settings", json={"countries": True})
    assert (await client.post("/api/open", json={"country": "wikipedia:FI"})).status == 204
    assert (await client.post("/api/open", json={"country": "licence"})).status == 204
    assert engine.countries_opened == ["https://pages.maats.invalid/wiki/FI",
                                       "https://creativecommons.org/licenses/by-sa/4.0/"] * 2
    for bad in ("wikipedia:", "wikipedia:fi", "licence:FI", "site:FI", "wikipedia:AQ"):
        assert (await client.post("/api/open", json={"country": bad})).status == 404, bad
    assert (await client.post("/api/open", json={"country": "licence", "place": "x"})).status == 400


def test_the_real_article_address_is_rebuilt_from_its_kept_title(home):
    facts = CountryFacts(home / "countries")
    facts._kept["TL"] = {"key": "TL", "found": True, "fetched": 1.0, "title": "Test land"}
    assert facts.page_of("TL") == ARTICLE_BASE + "Test_land"
