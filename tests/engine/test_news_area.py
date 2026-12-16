"""News for an area (docs/ARCHITECTURE.md, "News for an area"): the keywords
made from the place lists on this PC, the matching of the news held against
them, and the route POST /api/news/area. With the made-up place list and
the made-up news of --source fake.

No network: the keywords come from the place lists on this PC, and only the
news already held is matched (no publisher's search is asked).
"""

import time

import pytest

from engine.news.area import (COUNTRIES_MAX, KEYWORDS_MAX, RESULTS_MAX, WHY_MAX, AreaMatcher, Keyword,
                              _forms, _overlap, area_keywords, bbox_problem, city_people, find_in_area, inside)
from engine.news.model import NewsItem
from engine.placedb import open_fake

FIJI = [170.0, -26.0, -170.0, -10.0]        # across the 180 degree line
BOHEMIA = [12.0, 48.0, 19.0, 52.0]          # inland
NOWHERE = [-40.0, -50.0, -30.0, -40.0]      # open South Atlantic: nothing of the lists


def keyword(name, kind="city", lat=0.0, lon=0.0, weight=1.0, country=False, exact=()):
    return Keyword(name, kind, lat, lon, weight, _forms(name, country=country, exact=exact))


def names(text, *keywords):
    matcher = AreaMatcher(list(keywords))
    return [keywords[index].name for index in matcher.find(text)]


def item(title, number=1, age=0.0, lat=None, lon=None, kind="press", place=None, text=None):
    return NewsItem(kind, "fake-press", "Example Shipping Daily", f"k{number}", title, time.time() - age,
                    ["other"], lat=lat, lon=lon, place=place, located="source" if lat is not None else None, text=text, id=f"n:fake-press:{number:012x}")


# ------------------------------------------------------------------ the box

@pytest.mark.parametrize("bbox, problem", [
    (FIJI, None), (BOHEMIA, None), ([-180, -85, -30, 0], None),
    ([1, 2, 3], "four numbers"), ("1,2,3,4", "four numbers"), ([1, 2, 3, "4"], "four numbers"),
    ([1, 2, 3, True], "four numbers"), ([1, 2, 3, float("nan")], "four numbers"),
    ([1, 2, 3, 10**400], "four numbers"), ([1, 2, 3, float("inf")], "four numbers"),
    ([0, 10, 10, 5], "outside the world"), ([0, -91, 10, 0], "outside the world"),
    ([181, 0, 10, 5], "outside the world"),
    ([-80, 0, 80, 10], "wider than"), ([0, -50, 10, 40], "wider than"), ([100, 0, -100, 10], "wider than"),
    ([10, 40, 10, 50], "no width"), ([180, -20, -180, -10], "no width"), ([-180, -20, 180, -10], "wider than"),
])
def test_the_box_asked_about(bbox, problem):
    answer = bbox_problem(bbox)
    assert answer is None if problem is None else problem in answer


def test_a_box_of_no_width_still_has_a_town_size():
    # (bbox_problem refuses it first; the size of a "larger town" never fails anyway.)
    assert city_people([10.0, 40.0, 10.0, 50.0]) == 20_000


def test_the_share_of_a_box_across_the_180_degree_line_adds_up_both_pieces():
    share, middle = _overlap((170.0, -20.0, -170.0, -10.0), [160.0, -30.0, -160.0, 0.0])
    assert share == pytest.approx(1.0)
    assert inside(*middle, [160.0, -30.0, -160.0, 0.0])
    half, _middle = _overlap((170.0, -20.0, -170.0, -10.0), [175.0, -30.0, -175.0, 0.0])
    assert half == pytest.approx(0.5)


def test_inside_a_box_across_the_180_degree_line():
    assert inside(-18.0, 179.0, FIJI) and inside(-18.0, -175.0, FIJI)
    assert not inside(-18.0, 0.0, FIJI) and not inside(0.0, 179.0, FIJI)


# -------------------------------------------------------------- the keywords

def test_keywords_across_the_180_degree_line_come_from_the_lists():
    found = area_keywords(FIJI, open_fake())
    assert [(one.name, one.kind) for one in found] == [
        ("Fiji", "country"), ("Tonga", "country"), ("Vatoa Passage", "sea"),
        ("Navutoka", "city"), ("Port of Navutoka", "port")]
    # Every one has a point inside the view: where an item that names it is pinged.
    assert all(inside(one.lat, one.lon, FIJI) for one in found)
    # The port is also found by its town's name, but that form is the town's (ranked higher).
    port = found[-1]
    assert [form for form, _capital in port.forms] == ["Port of Navutoka"]


def test_keywords_of_an_inland_region():
    found = area_keywords(BOHEMIA, open_fake())
    assert [one.name for one in found][:2] == ["Czech Republic", "Brodsko Uplands"]
    assert {"Brodvice", "Malinov"} <= {one.name for one in found}
    czech = found[0]
    assert {form for form, _capital in czech.forms} >= {"Czech Republic", "Czechia", "Czech"}
    assert found[1].kind == "region" and inside(found[1].lat, found[1].lon, BOHEMIA)


def test_keywords_without_the_place_lists_come_from_the_built_in_list_only():
    found = area_keywords([0.0, 48.0, 10.0, 54.0], None)
    assert found and all(one.kind in ("port", "airport", "sea") for one in found)
    assert "Port of Rotterdam" in {one.name for one in found}
    assert area_keywords(NOWHERE, None) == []


def test_keywords_are_capped_by_kind_and_in_all():
    many = [{"kind": "port", "name": f"Port of Testplace{n:02d}", "lat": 50.0 + n / 100, "lon": 5.0}
            for n in range(40)]
    found = area_keywords([0.0, 45.0, 10.0, 55.0], None, builtin=many)
    assert 0 < len(found) <= KEYWORDS_MAX and sum(one.kind == "port" for one in found) <= 6
    # The ones nearest the middle of the view first (equal weight otherwise).
    assert found[0].name == "Port of Testplace00"


def test_the_countries_of_a_wide_view_are_capped():
    found = area_keywords([-20.0, 30.0, 60.0, 70.0], open_fake())
    assert sum(one.kind == "country" for one in found) <= COUNTRIES_MAX


def test_a_name_that_is_a_common_word_or_too_short_is_left_out():
    assert _forms("Mobile") == () and _forms("Split") == () and _forms("Bar") == ()
    assert _forms("Port of Mobile") == (("Port of Mobile", False),)
    assert _forms("Ube") == ()                                  # fewer than four letters
    assert _forms("Göteborg") == (("Goteborg", False),)         # accents folded
    assert _forms("Ho Chi Minh City (HCMC)") == (("Ho Chi Minh City", False),)
    assert _forms("China", country=True) == (("China", True),)  # only with its capital


# -------------------------------------------------------------- the matching

def test_whole_words_whatever_the_case_and_the_accents():
    fiji, goteborg = keyword("Fiji"), keyword("Göteborg")
    assert names("Ferry services between FIJI and Tonga cut back", fiji) == ["Fiji"]
    assert names("Strike at the port of Göteborg", goteborg) == ["Göteborg"]
    assert names("Strike at the port of Goteborg", goteborg) == ["Göteborg"]
    assert names("Fijiana Lines orders two ferries", fiji) == []           # not a part of a word
    assert names("Antifiji protest", fiji) == []
    assert names("Cyclone hits Fiji.", fiji) == ["Fiji"]


def test_a_short_alias_counts_only_as_written():
    us = keyword("United States", kind="country", country=True, exact=("US", "U.S."))
    assert names("New tariffs on US imports", us) == ["United States"]
    assert names("Let us look at rates", us) == []
    assert names("U.S. ports brace for a strike", us) == ["United States"]


def test_a_country_that_is_a_word_needs_its_capital():
    china, turkey = keyword("China", kind="country", country=True), keyword("Turkey", kind="country", country=True)
    assert names("Exports from China fall", china) == ["China"]
    assert names("Fine china shipments rise", china) == []
    assert names("Turkey closes the Bosporus", turkey) == ["Turkey"]
    assert names("Turkey prices before the holidays", turkey) == ["Turkey"]     # (a capital: it counts)
    assert names("Roast turkey prices", turkey) == []


@pytest.mark.parametrize("text", [
    "MSC Fiji loads at Lautoka", "Maersk Tonga diverted", "Fiji-flagged tanker detained", "Fiji Express sails",
    "Spirit of Tonga back in service", "Tonga II delivered", "Crew of 'Fiji Star' rescued",
])
def test_a_ship_company_or_flag_named_after_the_place_is_not_the_place(text):
    assert names(text, keyword("Fiji"), keyword("Tonga")) == []


def test_a_one_word_name_inside_a_longer_place_name_is_not_it():
    york, new_york = keyword("York"), keyword("New York")
    assert names("Storm closes New York harbour", york) == []
    assert names("Storm Closes New York Harbour", york) == []           # in Title Case too
    assert names("Storm closes New York harbour", york, new_york) == ["New York"]
    assert names("Rail strike in York", york) == ["York"]
    assert names("Floods close South Tonga ports", keyword("Tonga")) == []


def test_a_name_after_a_hyphen_counts_but_not_in_a_compound():
    us = keyword("United States", kind="country", country=True, exact=("US", "U.S."))
    china = keyword("China", kind="country", country=True)
    assert names("China-US talks on port fees", china, us) == ["China", "United States"]
    assert names("Fiji-Tonga cable repaired", keyword("Fiji"), keyword("Tonga")) == ["Fiji", "Tonga"]
    assert names("Trans-Tonga Line orders a ship", keyword("Tonga")) == []


def test_an_adjective_of_a_country_before_another_place_is_not_the_country():
    india = keyword("India", kind="country", country=True, exact=("Indian",))
    france = keyword("France", kind="country", country=True, exact=("French",))
    germany = keyword("Germany", kind="country", country=True, exact=("German",))
    assert names("Cyclone forms in the Indian Ocean", india) == []
    assert names("Ferry strike in French Polynesia", france) == []
    assert names("Wind farm traffic in the German Bight", germany) == []
    assert names("Indian exports rise", india) == ["India"]
    assert names("French ports strike again", france) == ["France"]
    assert names("German Ports Brace for Strike", germany) == ["Germany"]


@pytest.mark.parametrize("text, found", [
    ("Fiji Leader Calls Snap Election", ["Fiji"]),
    ("New Fiji Rules Hit Exporters", ["Fiji"]),
    ("New Fiji rules hit exporters", ["Fiji"]),
    ("Texas Highway Crash", ["Texas"]),
    ("Fiji leader calls snap election", ["Fiji"]),
    ("Tonga Star rescued after the storm", []),             # in sentence case a capital after it is a ship's name
    ("Fiji Express Sails Again", []),                       # a ship's word that is not an ordinary one: always
    ("MSC Fiji Loads at Lautoka", []),
    ("Spirit of Tonga Back in Service", []),
])
def test_a_headline_in_title_case(text, found):
    assert names(text, keyword("Fiji"), keyword("Tonga"), keyword("Texas", kind="region")) == found


def test_a_quoted_name_and_what_is_not_one():
    fiji, brodvice = keyword("Fiji"), keyword("Brodvice")
    assert names("Crew of 'Fiji Star' rescued", fiji) == []
    assert names("Crew of “Fiji Star” rescued", fiji) == []
    assert names('"Fiji will reopen," minister says', fiji) == ["Fiji"]
    assert names("Dockers' Brodvice blockade enters its third day", brodvice) == ["Brodvice"]
    # The title and the place are lines of their own: a quote ending the title does not reach the place.
    assert names("Port closed after 'unrest'\nFiji", fiji) == ["Fiji"]


def test_georgia_in_a_strait_or_a_ports_authority_is_not_the_country():
    georgia = keyword("Georgia", kind="country", country=True)
    assert names("Strait of Georgia ferry cancelled in the storm", georgia) == []
    assert names("Georgia Ports Authority adds cranes at Savannah", georgia) == []
    assert names("Georgia signs a transit deal with Azerbaijan", georgia) == ["Georgia"]
    assert names("Tbilisi: Georgia ports reopen", georgia) == ["Georgia"]


def test_matching_finds_the_names_in_the_order_written():
    assert names("Ferry services between Fiji and Tonga", keyword("Tonga"), keyword("Fiji")) == ["Fiji", "Tonga"]


def test_found_items_newest_first_with_their_spot_in_the_view():
    keywords = area_keywords(FIJI, open_fake())
    items = [
        item("Ferry services between Fiji and Tonga cut back", 1, age=3600),
        item("Navutoka port extends its hours", 2, age=60),
        item("Rates ease on Asia to Europe lanes", 3, age=30),
        item("Cyclone warning east of the islands", 4, age=7200, lat=-19.0, lon=-178.5, kind="alert"),
        item("Cyclone far away", 5, age=10, lat=10.0, lon=60.0, kind="alert"),
    ]
    found = find_in_area(items, keywords, FIJI)
    assert [one.item.title[:12] for one in found] == ["Navutoka por", "Ferry servic", "Cyclone warn"]
    navutoka, ferry, cyclone = found
    assert (navutoka.why, navutoka.in_view, navutoka.at) == (["Navutoka"], False, "Navutoka")
    assert ferry.why == ["Fiji", "Tonga"] and ferry.at == "Fiji"
    assert (cyclone.why, cyclone.in_view, cyclone.at, cyclone.lat, cyclone.lon) == ([], True, "own", -19.0, -178.5)
    assert all(inside(one.lat, one.lon, FIJI) for one in found)


def test_an_official_items_text_is_looked_at_but_not_a_press_items():
    keywords = [keyword("Navutoka", lat=-17.8, lon=177.4)]
    official = item("Navigation warning", 1, kind="alert", text="Buoy adrift off Navutoka.")
    press = item("Navigation warning", 2, text="Buoy adrift off Navutoka.")
    assert [one.item.id for one in find_in_area([official, press], keywords, FIJI)] == [official.id]


def test_results_and_reasons_are_capped():
    keywords = [keyword(name, lat=-18.0, lon=178.0) for name in ("Alpha", "Bravo", "Charlie", "Delta")]
    many = [item(f"Alpha Bravo Charlie Delta {n}", n + 1, age=n) for n in range(RESULTS_MAX + 20)]
    found = find_in_area(many, keywords, FIJI)
    assert len(found) == RESULTS_MAX and all(len(one.why) == WHY_MAX for one in found)


# ------------------------------------------------------------------ the route

async def test_the_route_answers_only_while_the_layer_is_on(start):
    client = await start(source="fake")
    answer = await client.post("/api/news/area", json={"bbox": FIJI})
    assert answer.status == 409
    assert (await client.post("/api/layers", json={"news": True})).status == 200
    for body in ({}, {"bbox": FIJI, "more": 1}, {"bbox": [1, 2, 3]}, {"bbox": [-80, 0, 80, 10]}, {"box": FIJI},
                 {"bbox": [10, 40, 10, 50]}, {"bbox": [180, -20, -180, -10]}, {"bbox": [1, 2, 3, 10**400]}):
        assert (await client.post("/api/news/area", json=body)).status == 400, body
    assert (await client.post("/api/news/area", data="bbox")).status == 415


async def test_the_made_up_news_of_two_areas(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"news": True})
    answer = await (await client.post("/api/news/area", json={"bbox": FIJI})).json()
    assert set(answer) == {"on", "bbox", "keywords", "lists", "online", "total", "items", "pins"}
    assert (answer["on"], answer["lists"], answer["online"], answer["total"]) == (True, "fake", False, 2)
    assert answer["keywords"][:2] == [{"name": "Fiji", "kind": "country"}, {"name": "Tonga", "kind": "country"}]
    assert [row["id"] for row in answer["items"]] == ["n:fake-press:0000000000a8", "n:fake-press:0000000000a9"]
    assert [row["area"]["why"] for row in answer["items"]] == [["Navutoka"], ["Fiji", "Tonga"]]
    # One pin per item, in the shape of the "news" message's pins, inside the view.
    assert [pin[0] for pin in answer["pins"]] == [row["id"] for row in answer["items"]]
    assert all(len(pin) == 10 and inside(pin[1], pin[2], FIJI) for pin in answer["pins"])
    # Headline, publisher and age only: never an address, never a text.
    assert all("link" not in row and "text" not in row for row in answer["items"])
    assert "example.com/" not in str(answer) and "example.org/" not in str(answer)

    inland = await (await client.post("/api/news/area", json={"bbox": BOHEMIA})).json()
    assert [row["title"] for row in inland["items"]] == ["Truck drivers block the ring road around Brodvice",
                                                         "Rail freight through the Brodsko Uplands slowed by track works"]
    assert [row["area"]["at"] for row in inland["items"]] == ["Brodvice", "Brodsko Uplands"]

    nothing = await (await client.post("/api/news/area", json={"bbox": NOWHERE})).json()
    assert (nothing["total"], nothing["items"], nothing["pins"], nothing["keywords"]) == (0, [], [], [])


async def test_an_item_with_its_own_position_in_the_view_is_found_without_a_name(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"news": True})
    answer = await (await client.post("/api/news/area", json={"bbox": [110.0, 10.0, 125.0, 25.0]})).json()
    row = next(row for row in answer["items"] if row["id"] == "n:fake-alerts:0000000000b1")
    assert (row["area"]["in_view"], row["area"]["at"]) == (True, "own")
    pin = next(pin for pin in answer["pins"] if pin[0] == row["id"])
    assert (pin[1], pin[2]) == (18.5, 116.0)


async def test_switched_off_sources_and_topics_are_not_searched(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"news": True})
    assert (await client.put("/api/settings", json={"news_off": ["fake-press"]})).status == 200
    answer = await (await client.post("/api/news/area", json={"bbox": FIJI})).json()
    assert answer["total"] == 0 and answer["keywords"]


async def test_with_source_none_there_is_nothing(start):
    client = await start(source="none")
    await client.post("/api/layers", json={"news": True})
    answer = await (await client.post("/api/news/area", json={"bbox": FIJI})).json()
    assert (answer["total"], answer["items"], answer["pins"], answer["lists"]) == (0, [], [], "none")


# ----------------------------------------------- names written the local way (10 December 2026)

@pytest.mark.parametrize("cc, country, text, found", [
    ("BR", "Brazil", "Floods close roads in southern Brasil", True),
    ("TR", "Turkey", "Türkiye opens a new port", True),
    ("TR", "Turkey", "Turkiye opens a new port", True),
    ("PL", "Poland", "Polska ports report a busy year", True),
    ("PL", "Poland", "Crews polish the deck before the visit", False),
    ("EE", "Estonia", "Eesti ferry line adds a sailing", True),
    ("VN", "Vietnam", "Việt Nam exports rise", True),
    ("PG", "Papua New Guinea", "PNG port deal signed", True),
    ("PG", "Papua New Guinea", "Saved as a png picture", False),
    ("FK", "Falkland Islands", "Falklands fishing season opens", True),
    ("US", "United States", "Chuvas atrasam navios nos EUA", True),
    ("US", "United States", "a palavra eua em minúsculas", False),
    ("PY", "Paraguay", "Hidrovia do Paraguai tem nível baixo", True),
    ("AR", "Argentina", "Argentine Sea patrol finds a made-up trawler", False),
    ("AR", "Argentina", "Argentine ports brace for a strike", True),
    ("IQ", "Iraq", "Iraqi oil exports resume", True),
    ("LY", "Libya", "Libyan Sea patrol stops a made-up boat", False),
    ("MZ", "Mozambique", "Porto de Moçambique reabre", True),
    ("ZA", "South Africa", "Navio da África do Sul chega", True),
    ("IR", "Iran", "Irã e Iraque discutem rota de navios", True),
    ("IQ", "Iraq", "Irã e Iraque discutem rota de navios", True),
    ("IR", "Iran", "Irate crews walk off a made-up ship", False),
    ("NZ", "New Zealand", "Navio de teste chega à Nova Zelândia", True),
    ("KP", "North Korea", "Coreia do Norte testa um navio", True),
    ("KR", "South Korea", "Coreia do Norte testa um navio", False),
    ("KE", "Kenya", "Porto do Quênia amplia o cais", True),
    ("TH", "Thailand", "Thai ports test a made-up system", True),
    ("TH", "Thailand", "Floods hit Thai Nguyen province", False),
    ("TH", "Thailand", "Storm nears Thái Bình coast", False),
])
def test_names_written_the_local_way_count_for_their_country(cc, country, text, found):
    from engine.news.area import COUNTRY_ALIASES
    one = keyword(country, kind="country", country=True, exact=COUNTRY_ALIASES[cc])
    assert names(text, one) == ([country] if found else [])


class RegionLists:
    """Just enough of the place lists for area_keywords: three regions with a town each in the view."""

    def area_facts(self, bbox, city_people, cities, ports):
        return {"groups": {("UA", "UA.98"): [1, 5000, 5000, 50.5, 30.5], ("ZA", "ZA.03"): [1, 4000, 4000, 50.4, 30.4],
                           ("BR", "BR.07"): [1, 3000, 3000, 50.3, 30.3], ("KE", "KE.01"): [1, 2000, 2000, 50.2, 30.2]},
                "regions": {"UA.98": "Testova Oblast", "ZA.03": "Free State", "BR.07": "Federal District",
                            "KE.01": "Central Region"},
                "cities": [], "ports": [], "seas": [], "countries": {}}


def test_a_region_is_found_by_its_short_name_only_with_its_capital():
    found = {one.name: one for one in area_keywords([30.0, 50.0, 31.0, 51.0], RegionLists(), builtin=[])
             if one.kind == "region"}
    assert set(found) == {"Testova Oblast", "Free State", "Federal District"}     # "Central Region" says nothing
    testova = found["Testova Oblast"]
    assert names("Drones strike Testova overnight", testova) == ["Testova Oblast"]
    assert names("Drones strike testova overnight", testova) == []
    assert names("Floods in the Testova Oblast", testova) == ["Testova Oblast"]
    # "State" and "District" are no ending that is left off: "Free" and "Federal" find nothing.
    assert names("A free trade deal is signed", found["Free State"]) == []
    assert names("Free ports for all", found["Free State"]) == []
    assert names("The federal budget is cut", found["Federal District"]) == []
    assert names("Federal ports agency", found["Federal District"]) == []
    assert names("Rain in the Free State", found["Free State"]) == ["Free State"]
