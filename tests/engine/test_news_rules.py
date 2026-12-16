"""The news rules that ask nobody: what an item is, the tags by keyword, the
place list and the headline matcher, and the reading of RSS and Atom.

Every headline here is made up; every address is on an example host.
"""

import json

import pytest

from engine.cameras.base import SourceError
from engine.news.base import link_allowed
from engine.news.feeds import MAX_ENTRIES, parse_time, read_feed, same_link
from engine.news.model import (ID_PATTERN, TAG_IDS, TAGS, NewsItem, clean_line, clean_text, make_id,
                               ordered_tags)
from engine.news.places import PLACES_FILE, Matcher, load_places, nearest_place, place_of
from engine.news.topics import press_severity, tags_of


def press(title="A made-up headline", **more):
    values = dict(kind="press", source_id="press-test", source="Example Shipping Daily",
                  key="https://news.example.com/a", title=title, published=1000.0, tags=["other"],
                  link="https://news.example.com/a", credit="Example Shipping Daily")
    values.update(more)
    return NewsItem(**values)


# ------------------------------------------------------------------ the item

def test_the_twelve_tags_in_their_fixed_order():
    assert TAG_IDS == ("sinking", "strike", "closure", "port", "chokepoint", "weather", "security", "accident",
                       "oil", "trade", "air", "other")
    assert dict(TAGS)["chokepoint"] == "Canal or strait" and dict(TAGS)["oil"] == "Oil and fuel"
    assert ordered_tags(["air", "strike", "nonsense", "port"]) == ["strike", "port", "air"]
    assert ordered_tags([]) == ["other"] and ordered_tags(["other", "oil"]) == ["oil"]


def test_an_id_is_the_source_and_twelve_hex_digits_and_stays_the_same():
    first = make_id("press-test", "https://news.example.com/a")
    assert ID_PATTERN.match(first) and first.startswith("n:press-test:")
    assert first == make_id("press-test", "https://news.example.com/a")
    assert first != make_id("press-test", "https://news.example.com/b")
    assert press().id == first


def test_titles_lose_markup_control_characters_and_direction_marks():
    assert clean_line("<b>Port</b> of <i>Example</i> &amp; Sons") == "Port of Example & Sons"
    assert clean_line("Line one\nline\ttwo\x00\x07 end") == "Line one line two end"
    assert clean_line("Evil\u202e txt.exe \u200fname\u2066") == "Evil txt.exe name"
    assert clean_line("<script>alert(1)</script>Headline") == "alert(1)Headline"
    assert clean_line(None) == "" and clean_line(12) == ""
    long = clean_line("word " * 200)
    assert len(long) <= 300 and long.endswith("...")
    # Entities are decoded once, not twice: what is left is plain text either way.
    assert clean_line("5 &lt; 6 &amp;amp; so on") == "5 < 6 &amp; so on"


def test_text_keeps_its_line_breaks_and_is_cut_at_a_word():
    assert clean_text("One.<br>Two.<p>Three.</p>\n\n\n\nFour.") == "One.\nTwo.\nThree.\n\nFour."
    cut = clean_text("alpha beta gamma " * 400)
    assert len(cut) <= 4000 and cut.endswith("...") and not cut.endswith(" ...")


def test_a_press_item_never_carries_text_whatever_it_is_given():
    item = press(text="The whole article, which must never travel.")
    assert item.text is None and item.full()["text"] is None
    assert "text" not in item.row() and "credit" not in item.row()


def test_the_window_gets_the_site_and_never_the_address():
    item = press(link="https://news.example.com/story/1?x=1")
    assert item.link_site == "news.example.com"
    assert "https://news.example.com/story" not in json.dumps(item.full())
    assert press(link=None).link_site is None


def test_ping_needs_a_position_and_a_disruption():
    here = dict(lat=51.95, lon=4.14, place="Port of Example", located="headline")
    assert press(tags=["strike", "port"], severity=1, **here).ping is True
    assert press(tags=["port"], severity=0, **here).ping is False              # placed, no disruption
    assert press(tags=["strike"], severity=1).ping is False                    # a disruption, no place
    alert = dict(kind="alert", text="x", located="source", lat=1.0, lon=2.0)
    assert press(severity=2, **alert).ping is True
    assert press(severity=0, **alert).ping is False                            # ping always means severity 1+
    assert press(kind="alert", severity=3, text="x").ping is False             # no position
    choke = dict(kind="chokepoint", text="x", located="fixed", lat=30.0, lon=32.0)
    assert press(severity=2, **choke).ping and press(severity=3, **choke).ping
    assert press(severity=0, **choke).ping is False


def test_a_position_that_makes_no_sense_is_no_position():
    item = press(lat=95.0, lon=4.0, place="Nowhere", located="headline")
    assert (item.lat, item.lon, item.located, item.place) == (None, None, None, None)
    assert press(lat=True, lon=4.0, located="headline").lat is None
    assert press(lat=10.0, lon=20.0, located="guess").located is None


def test_inside_a_box_also_across_the_180_degree_line():
    item = press(lat=-17.0, lon=178.0, located="headline", place="Somewhere")
    assert item.inside((170.0, -30.0, -170.0, 0.0))        # west greater than east
    assert not item.inside((-170.0, -30.0, 170.0, 0.0))
    assert item.inside((-180.0, -90.0, 180.0, 90.0))
    assert not press().inside((-180.0, -90.0, 180.0, 90.0))   # no position: in no box


def test_a_pin_carries_a_short_title():
    item = press(title="word " * 50, lat=1.0, lon=2.0, located="headline", tags=["strike"], severity=1)
    pin = item.pin()
    assert pin[:5] == [item.id, 1.0, 2.0, 1, "press"] and len(pin[5]) <= 120


# ------------------------------------------------------------------ the tags

@pytest.mark.parametrize("title, tags", [
    ("Dock workers walk out at the Port of Rotterdam", ["strike", "port"]),
    ("Container rates ease on Asia to Europe lanes", ["trade"]),
    ("Tanker and bulk carrier collide in the Singapore Strait", ["chokepoint", "accident"]),
    ("Air freight volumes rise ahead of the holidays", ["air"]),
    ("Fuel costs: is $90 < the new normal? Owners & traders disagree", ["oil"]),
    ("New cranes arrive at the Port of Mombasa", ["port"]),
    ("Union calls three-day strike at Example terminal", ["strike", "port"]),
    ("Dockers on strike for a second week", ["strike", "port"]),
    ("Pilots on strike for a second week", ["strike"]),
    ("Drone strike on tanker off Example coast", ["security"]),
    ("Navy forces strike smuggling boat", ["security"]),
    ("Carrier strikes a deal for six new ships", ["other"]),
    # A ship that hits something solid is an accident, not a labour strike.
    ("Bulk carrier strikes pier while berthing", ["accident"]),
    ("Loaded grain ship strikes pier at Exampleville port", ["port", "accident"]),
    ("Ferry hits the quay in Exampleville", ["port", "accident"]),
    ("Tanker grounds during storm off Exampleland", ["weather", "accident"]),
    ("Tariffs hit vessel orders", ["trade"]),
    # "Closes" that closes no port: deals, gaps, years.
    ("Examplecorp closes Otherco acquisition, creating a drilling giant", ["other"]),
    ("Closing 2026 together: the free December edition", ["other"]),
    ("Schedule reliability: Alpha leads, but Beta closes in", ["other"]),
    ("Market closes higher on rate hopes", ["trade"]),
    ("Carrier closes its Exampleville terminal", ["closure", "port"]),
    ("Examplecorp closes $2bn deal as canal closed", ["closure", "chokepoint"]),
    ("Canal closed after ship runs aground in fog", ["closure", "chokepoint", "weather", "accident"]),
    ("Typhoon shuts terminals for two days", ["closure", "port", "weather"]),
    ("Crew rescued after fire on container ship", ["accident"]),
    ("Chief executive to step down next year", ["other"]),
    ("", ["other"]),
])
def test_tags_by_keyword(title, tags):
    assert tags_of(title) == tags


def test_words_are_whole_words():
    assert tags_of("Ceasefire talks resume") == ["security"]           # not "fire"
    assert tags_of("Airport-style scanners for exporters") == ["other"]   # not "airport", not "port"
    assert tags_of("Transport ministers meet") == ["other"]            # not "port"
    assert tags_of(None) == ["other"]


def test_a_press_story_is_a_notice_only_when_it_is_a_disruption():
    # A strike or a closure is a warning; weather alone, and a security or accident
    # story whose headline does not say that something happened, is a notice.
    assert press_severity(["strike", "port"]) == 2 and press_severity(["closure"]) == 2
    assert press_severity(["weather"]) == 1 and press_severity(["security"]) == 1
    assert press_severity(["security"], "Navies discuss shadow fleet sanctions") == 1
    assert press_severity(["security"], "Cargo ship hijacked in the Gulf of Example") == 2
    assert press_severity(["security"], "Two tankers hit near the Strait of Example") == 2
    assert press_severity(["accident"], "Bulk carrier runs aground off Testland") == 2
    assert press_severity(["accident"], "Crew member rescued after fall") == 1
    assert press_severity(["accident"], "New fire safety rules for car carriers") == 1
    assert press_severity(["security", "accident"], "Tanker explodes at anchor") == 2
    assert max(press_severity(tags, "Port closed after missile attack sinks ship")
               for tags in (["closure"], ["security"], ["strike"])) == 2      # never severe
    assert press_severity(["port", "trade", "oil", "air", "chokepoint"]) == 0
    assert press_severity(["other"]) == 0


# ---------------------------------------------------------------- the places

def test_the_place_list_is_sound():
    places = load_places()
    assert 200 <= len(places) <= 500
    names = [place["name"] for place in places]
    assert len(set(names)) == len(names)
    for place in places:
        assert set(place) == {"name", "names", "lat", "lon", "kind"}
        assert -90 <= place["lat"] <= 90 and -180 <= place["lon"] <= 180
        assert place["kind"] in ("chokepoint", "waterway", "port", "airport", "sea")
    assert PLACES_FILE.read_bytes().isascii()
    # No way of writing belongs to two places.
    forms: dict[str, str] = {}
    for place in places:
        for form in [place["name"], *place["names"]]:
            assert forms.setdefault(form, place["name"]) == place["name"], form


@pytest.mark.parametrize("headline, place", [
    ("Dock workers walk out at the Port of Rotterdam", "Port of Rotterdam"),
    ("Tanker and bulk carrier collide in the Singapore Strait", "Singapore Strait"),
    ("New cranes arrive at the Port of Mombasa", "Port of Mombasa"),
    ("Two ships hit near Hormuz", "Strait of Hormuz"),                      # another name for it
    ("Convoy attacked in the Strait of Hormuz", "Strait of Hormuz"),        # the longest match
    ("Crew taken off ship in the Gulf of Aden", "Gulf of Aden"),            # not the port of Aden
    ("Crew Taken Off Ship In The Gulf Of Aden", "Gulf of Aden"),            # every word capitalised
    ("Fog halts traffic on the Bosphorus", "Bosporus"),
    ("Low water on the Rhine cuts barge loads", "Rhine"),
    ("Fire at Santos port terminal", "Port of Santos"),
    ("Storm closes Felixstowe for a day", "Port of Felixstowe"),
    ("Backlog grows at Los Angeles and Long Beach", "Ports of Los Angeles and Long Beach"),
    ("Li\u00e8ge Airport handles record tonnage", "Liege Airport"),               # accents do not matter
    ("Rotterdam\u2019s tugs stay in port", "Port of Rotterdam"),
])
def test_a_headline_that_names_one_place_is_put_there(headline, place):
    found = place_of(headline)
    assert found is not None and found.name == place


@pytest.mark.parametrize("headline", [
    "Container rates ease on Asia to Europe lanes",            # no place at all
    "Singapore to tighten bunker rules",                       # a country alone
    "Panama raises tolls for large ships",
    "Egypt reports record revenue",
    "MSC Hamburg loses containers in heavy weather",           # part of a ship's name
    "Maersk Rotterdam delayed by a week",
    "Hong Kong-flagged bulker detained",                       # a flag, not a place
    "Rotterdam-based operator orders two ships",
    "Hong Kong Airlines adds freighter",                       # a company
    "Hamburg S\u00fcd to drop the route",
    "Shanghai Containerized Freight Index falls again",
    "Rotterdam Express rejoins the loop",
    "Baltic III refloated after grounding",                    # "Baltic" alone is not in the list
    "Rotterdam says volumes will recover",                     # a place that speaks
    "Fleet to be based East of Suez",
    "Santos signs gas supply deal",                            # a company or a person
    "Split decision on the new tax",                           # an ordinary word
    "Mobile cranes ordered for new terminal",
    "Darwin award for clumsy pilot",
    "Ships divert from Rotterdam to Antwerp",                  # two different places
    "ROTTERDAM STRIKE ENDS",                                   # not as the name is written
    "Turkish Cargo signs deal with Shenzhen Airport",          # an airport that is not in the list
    "Storm hits Norfolk Island",                               # an island of the same name
    "",
])
def test_when_in_doubt_there_is_no_position(headline):
    assert place_of(headline) is None


def test_the_matcher_takes_any_list_and_survives_an_empty_one():
    matcher = Matcher([{"name": "Port of Testhaven", "names": ["Testhaven"], "lat": 1.0, "lon": 2.0,
                        "kind": "port"}])
    assert matcher.find("Strike at Testhaven port").name == "Port of Testhaven"
    assert matcher.find("Strike at the port of Testhaven").lat == 1.0
    assert matcher.find("Nothing here") is None
    assert Matcher([]).find("Strike at Testhaven") is None
    assert place_of(None) is None
    # Every place named, in order, with the same care ("MSC Testhaven" is a ship).
    assert [one.name for one in matcher.find_all("Testhaven port and port of Testhaven")] == ["Port of Testhaven"]
    assert matcher.find_all("MSC Testhaven sails") == [] and Matcher([]).find_all("Testhaven") == []
    assert matcher.find_all(None) == []


def test_a_damaged_place_list_gives_no_places(tmp_path):
    path = tmp_path / "places.json"
    path.write_text("{ not json", encoding="utf-8")
    assert load_places(path) == []
    path.write_text(json.dumps([{"name": "A", "lat": 99, "lon": 0, "kind": "port"}, "x",
                                {"name": "B", "lat": 1, "lon": 2, "kind": "moon"},
                                {"name": "C", "names": ["c", 5], "lat": 1, "lon": 2, "kind": "sea"}]),
                    encoding="utf-8")
    assert load_places(path) == [{"name": "C", "names": ["c"], "lat": 1.0, "lon": 2.0, "kind": "sea"}]


# ----------------------------------------------------------------- the feeds

RSS = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/">
 <channel>
  <title>Example Shipping Daily</title><link>https://news.example.com/</link>
  <item>
   <title><![CDATA[Dock workers walk out at the Port of <b>Rotterdam</b>]]></title>
   <link>https://news.example.com/story/1?utm_source=rss&amp;utm_medium=feed#top</link>
   <dc:creator>A. Writer</dc:creator>
   <pubDate>Tue, 01 Dec 2026 18:44:32 GMT</pubDate>
   <description><![CDATA[<p>SECRET BODY that must never be kept.</p>]]></description>
   <content:encoded><![CDATA[<p>THE WHOLE ARTICLE.</p>]]></content:encoded>
   <media:thumbnail url="https://news.example.com/picture.jpg"/>
   <enclosure url="https://news.example.com/picture.jpg" type="image/jpeg"/>
  </item>
  <item><title>Rates &amp;amp; tariffs: what&#8217;s next</title>
   <link>https://news.example.com/story/2</link><pubDate>Tue, 01 Dec 2026 12:00:00 Z</pubDate></item>
  <item><title>   </title><link>https://news.example.com/story/3</link></item>
  <item><title>No link here</title></item>
 </channel>
</rss>"""

ATOM = b"""<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
 <title>Example Freight Wire</title>
 <entry>
  <title type="html">Canal closed after ship runs aground</title>
  <link rel="enclosure" href="https://freight.example.org/picture.jpg"/>
  <link rel="alternate" href="https://freight.example.org/story/9"/>
  <id>tag:freight.example.org,2026:9</id>
  <updated>2026-12-01T20:32:53-05:00</updated>
  <summary>SECRET SUMMARY that must never be kept.</summary>
 </entry>
</feed>"""


def test_rss_gives_headline_link_and_time_and_nothing_else():
    entries = read_feed(RSS)
    assert [entry.title for entry in entries] == [
        "Dock workers walk out at the Port of Rotterdam", "Rates & tariffs: what\u2019s next",
        "No link here"]
    assert entries[0].link == "https://news.example.com/story/1?utm_source=rss&utm_medium=feed#top"
    assert entries[0].published == 1796150672.0 and entries[1].published == 1796126400.0
    assert entries[2].link is None and entries[2].published is None
    # Nothing of the body, the picture or the author is anywhere in what was read.
    assert all(entry.text is None for entry in entries)
    assert "SECRET" not in repr(entries) and "ARTICLE" not in repr(entries)
    assert "picture" not in repr(entries) and "Writer" not in repr(entries)


def test_atom_takes_the_alternate_link_and_the_time_with_its_zone():
    (entry,) = read_feed(ATOM)
    assert entry.title == "Canal closed after ship runs aground"
    assert entry.link == "https://freight.example.org/story/9"
    assert entry.published == 1796175173.0                 # 20:32:53 at -05:00 is 01:32:53 UTC
    assert entry.text is None and "SECRET" not in repr(entry)


def test_an_official_feed_may_have_its_text_read():
    (entry,) = read_feed(ATOM, with_text=True)
    assert entry.text == "SECRET SUMMARY that must never be kept."


def test_entities_and_doctypes_are_refused_outright():
    bomb = (b'<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]>'
            b"<rss><channel><item><title>&b;</title><link>https://news.example.com/1</link></item>"
            b"</channel></rss>")
    with pytest.raises(SourceError):
        read_feed(bomb)
    outside = (b'<?xml version="1.0"?><!DOCTYPE rss SYSTEM "http://127.0.0.1:1/evil.dtd">'
               b"<rss><channel></channel></rss>")
    with pytest.raises(SourceError):
        read_feed(outside)
    with pytest.raises(SourceError):
        read_feed(b"<html><body>Please enable JavaScript")
    with pytest.raises(SourceError):
        read_feed(b"")


def test_no_more_than_sixty_entries_are_read():
    items = "".join(f"<item><title>Story {n}</title><link>https://news.example.com/{n}</link></item>"
                    for n in range(200))
    entries = read_feed(f"<rss><channel>{items}</channel></rss>".encode())
    assert len(entries) == MAX_ENTRIES == 60 and entries[-1].title == "Story 59"


@pytest.mark.parametrize("text, stamp", [
    ("Tue, 01 Dec 2026 18:44:32 GMT", 1796150672.0),
    ("Tue, 01 Dec 2026 18:44:32 +0000", 1796150672.0),
    ("Tue, 01 Dec 2026 18:44:32 Z", 1796150672.0),
    ("Tue, 1 Dec 2026  13:44:32 EST", 1796150672.0),
    ("Wed, 02 Dec 2026 00:14:32 +0530", 1796150672.0),
    ("2026-12-01T18:44:32Z", 1796150672.0),
    ("2026-12-01T18:44:32.123+00:00", 1796150672.0),
    ("2026-12-01 13:44:32-05:00", 1796150672.0),
    ("yesterday", None), ("", None), (None, None), ("2026-13-45T99:00:00Z", None),
])
def test_feed_dates(text, stamp):
    assert parse_time(text) == stamp


def test_the_same_link_whatever_its_tracking_parts():
    assert same_link("https://News.Example.com/story/1?utm_source=rss&id=7&utm_medium=x#top") == \
        "https://news.example.com/story/1?id=7"
    assert same_link("https://news.example.com/story/1?id=7") == "https://news.example.com/story/1?id=7"


@pytest.mark.parametrize("address, ok", [
    ("https://news.example.com/story/1", True),
    ("https://www.news.example.com/story/1", False),        # not a host the source declares
    ("http://news.example.com/story/1", False),             # not https
    ("https://evil.example.net/story/1", False),
    ("https://news.example.com.evil.example.net/x", False),
    ("https://user:pw@news.example.com/x", False),
    ("https://news.example.com:8443/x", False),
    ("javascript:alert(1)", False), ("file:///C:/Windows/win.ini", False),
    ("https://news.example.com/a b", False), ("https://news.example.com/\nx", False),
    ("https://93.184.216.34/x", False),
    ("", False), (None, False), ("https://news.example.com/" + "a" * 700, False),
])
def test_which_addresses_the_engine_keeps_for_opening(address, ok):
    assert link_allowed(address, ("news.example.com",)) is ok


# ------------------------------------------- what two reviewers found (2 December 2026)

@pytest.mark.parametrize("title, tags", [
    # "Navy", "naval", "military", "warship" and "armed" are not incidents by themselves.
    ("Navy tender calls at Testland for a refit", ["other"]),
    ("Example Naval signs a training contract", ["other"]),
    ("Shipping line donates to military charities", ["other"]),
    ("Warship seen at Testland shipyard", ["other"]),
    ("Armed robbery reported at Testland anchorage", ["port", "security"]),
    # Words that meant something else.
    ("Regulators debate greenhouse gas rules", ["other"]),
    ("Natural gas exports rise as new gas carriers are delivered", ["oil", "trade"]),
    ("Spot the difference: two made-up hull designs", ["other"]),
    ("Spot rates fall on the transpacific", ["trade"]),
    ("Less ice each summer on the northern route, survey finds", ["other"]),
    ("Made-up barge drifts from its mooring", ["other"]),
    ("Museum buys an old aircraft carrier", ["other"]),
    ("Carrier orders two freighter aircraft", ["air"]),
    ("New collision avoidance rules to help crews avoid collisions", ["other"]),
    ("New fire safety rules as carmaker fires up plant", ["other"]),
    ("Trade war fears ease", ["other"]),
    ("Example Line raises container charges at Testport", ["trade"]),
    ("New chairman takes charge", ["other"]),
    # What was missed.
    ("Oil bounces as Northland-Southland strikes escalate", ["security", "oil"]),
    ("Testland threatens to hit export terminals", ["port", "security", "trade"]),
    ("Testland threatens to close the strait", ["chokepoint", "security"]),
    ("Two tankers hit near the strait", ["chokepoint", "accident"]),
    ("Tanker crosses the blockade", ["closure", "security"]),
    ("Strike on patrol boat kills four", ["security"]),
    ("Congestion builds at made-up terminals", ["port"]),
    # A storm or a walkout that threatens ports is not a security story.
    ("Storm threatens ports along the coast", ["port", "weather"]),
    ("Dockers' strike threatens port operations", ["strike", "port"]),
])
def test_tags_after_a_day_of_real_headlines_was_read(title, tags):
    assert tags_of(title) == tags


def test_a_picture_caption_is_never_the_headline():
    feed = ('<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Feed</title>'
            '<item><media:title>A caption that is not the headline</media:title>'
            '<media:description>Words under a picture</media:description>'
            '<title>The made-up headline</title><link>https://news.example.com/a</link>'
            '<description>The story itself</description></item>'
            '<item><media:title>Only a caption here</media:title><link>https://news.example.com/b</link></item>'
            '</channel></rss>').encode()
    (entry,) = read_feed(feed)                              # the item with nothing but a caption is no story
    assert (entry.title, entry.text) == ("The made-up headline", None)
    (official,) = read_feed(feed, with_text=True)
    assert official.text == "The story itself"
    # Atom's and RSS 1.0's own <title> still count.
    atom = ('<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>An Atom headline</title>'
            '<link href="https://news.example.com/c"/></entry></feed>').encode()
    rdf = ('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">'
           '<item><title>An RSS 1.0 headline</title><link>https://news.example.com/d</link></item></rdf:RDF>').encode()
    assert [entry.title for entry in read_feed(atom) + read_feed(rdf)] == ["An Atom headline", "An RSS 1.0 headline"]


DECLARES = ('<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "EXPANDED">]><rss><channel><item>'
            '<title>x &a; y</title><link>https://news.example.com/a</link></item></channel></rss>')


@pytest.mark.parametrize("body", [
    DECLARES.encode("utf-8"),
    DECLARES.encode("utf-16"),                              # with a byte-order mark
    DECLARES.replace("?>", ' encoding="utf-16"?>', 1).encode("utf-16-le"),
    DECLARES.replace("?>", ' encoding="utf-16"?>', 1).encode("utf-16-be"),
    DECLARES.encode("utf-32"),
    DECLARES.replace('1.0"', '1.0" encoding="windows-1252"').encode("cp1252"),
    DECLARES.replace('1.0"', '1.0" encoding="cp037"').encode("cp037"),
    b'<?xml version="1.0" encoding="utf-7"?>' + DECLARES.split("?>", 1)[1].encode("utf-7"),
], ids=["utf-8", "utf-16", "utf-16-le", "utf-16-be", "utf-32", "windows-1252", "ebcdic", "utf-7"])
def test_a_doctype_is_refused_in_whatever_encoding_it_is_written(body):
    with pytest.raises(SourceError):
        read_feed(body)


def test_a_plain_feed_without_a_doctype_is_still_read_in_other_encodings():
    feed = '<?xml version="1.0" encoding="iso-8859-1"?><rss><channel><item><title>Caf\u00e9 strike</title>' \
           '<link>https://news.example.com/a</link></item></channel></rss>'
    assert read_feed(feed.encode("latin-1"))[0].title == "Caf\u00e9 strike"
    # UTF-16 is not read at all, with or without a DOCTYPE: nothing MAATS uses is written in it.
    with pytest.raises(SourceError, match="encoding"):
        read_feed("<rss><channel><item><title>Fine</title></item></channel></rss>".encode("utf-16"))


def test_one_absurd_date_costs_the_date_and_never_the_feed():
    dates = ["Tue, 01 Dec 99999 10:00:00 GMT", "0001-01-01T00:00:00Z", "9999-12-31T23:59:59-23:59",
             "Mon, 01 Jan 9999999999 00:00:00 GMT", "1 Jan 1970 00:00:00 -9999", "2026-13-45T99:99:99Z",
             "1653-01-01T00:00:00Z", "Tue, 01 Dec 2026 10:00:00 GMT"]
    feed = "<rss><channel>" + "".join(
        f"<item><title>Story {number}</title><link>https://news.example.com/{number}</link>"
        f"<pubDate>{when}</pubDate></item>" for number, when in enumerate(dates)) + "</channel></rss>"
    entries = read_feed(feed.encode())
    assert len(entries) == len(dates)                       # every story was taken
    assert [entry.published for entry in entries[:-1]] == [None] * (len(dates) - 1)
    assert entries[-1].published == 1796119200.0
    for when in dates[:-1]:
        assert parse_time(when) is None


@pytest.mark.parametrize("headline, place", [
    ("Ferry runs aground off Bulgaria", "Sea off Bulgaria (approximate area)"),
    ("Skiff approaches bulker off Yemen's coast", "Sea off Yemen (approximate area)"),
    ("Trawler Crew Rescued From A Raft Off Crete", "Sea off Crete (approximate area)"),
    ("Ferry adrift off the Maltese coast", "Sea off Malta (approximate area)"),
    ("Collision off the coast of Sri Lanka", "Sea off Sri Lanka (approximate area)"),
])
def test_a_short_coast_named_with_off_gives_the_sea_off_it(headline, place):
    found = place_of(headline)
    assert found is not None and (found.name, found.kind) == (place, "sea")


@pytest.mark.parametrize("headline", [
    "Bulgaria raises port fees",                            # the country alone is still no place
    "Barge lost off Egypt",                                 # two seas: not in the list
    "Pirates attack bulker off Somalia",                    # two thousand kilometres of coast
    "Yemen says ports stay open",
    "Tanker hit off Yemen while another burns off Crete",   # two places: none
    "Trade-off Cyprus must weigh",
])
def test_off_a_long_coast_or_a_country_alone_is_still_no_position(headline):
    assert place_of(headline) is None


def test_the_nearest_place_of_the_list():
    place, km = nearest_place(52.0, 4.4, 100.0)
    assert place.name == "Port of Rotterdam" and 15 < km < 30
    assert nearest_place(52.0, -170.0, 100.0) is None       # the open ocean
    assert nearest_place(-45.0, 100.0, 300.0) is None
    # A sea is an area, not a spot: the middle of the Mediterranean is near nothing.
    middle = next(entry for entry in load_places() if entry["name"] == "Mediterranean Sea")
    near = nearest_place(middle["lat"], middle["lon"], 30.0)
    assert near is None or near[0].kind != "sea"
