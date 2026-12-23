"""News symbols (docs/ARCHITECTURE.md, "News symbols: what happened, on every
pin"): the words that find a hazard or piracy in a headline, the traps that
must not, the order in which a symbol is chosen, the storm's name by its sea,
the new keys of a row and a pin, and the made-up news.

Every headline here is MADE UP, both the ones that must match and the traps
that must not; every place and name is invented. No network.
"""

import time

import pytest

from engine.news.fake import CROWD_SYMBOLS, FakeNews, crowd_symbol, made_up_items
from engine.news.model import NewsItem
from engine.news.sources.gdacs import Gdacs
from engine.news.symbols import (
    HAZARDS, STORM_NAMES, SYMBOLS, basin_word, hazard_of, is_piracy, storm_name_of, symbol_of,
)
from engine.news.topics import press_severity, tags_of

# ------------------------------------------------------------------ the set

def test_the_set_is_the_contracts():
    assert SYMBOLS == ("earthquake", "tsunami", "storm", "flood", "wildfire", "volcano", "weather",
                       "strike", "closure", "collision", "sinking", "security", "piracy",
                       "port", "chokepoint", "oil", "trade", "air", "other")
    assert HAZARDS == ("tsunami", "earthquake", "volcano", "storm", "flood", "wildfire")
    assert STORM_NAMES == ("hurricane", "typhoon", "cyclone")


# ------------------------------------------------------------------ hazards: true cases

HAZARD_CASES = [
    ("Earthquake of magnitude 6.4 east of Testshu", "earthquake"),
    ("Strong quake rattles the Port of Testhaven, cranes halted", "earthquake"),
    ("6.8-magnitude quake hits off the Testland coast", "earthquake"),
    ("Temblor shakes Testport; terminals checked for damage", "earthquake"),
    ("Earthquakes damage berths at two Testland ports", "earthquake"),
    ("Earthquake triggers tsunami warning along the Testland coast", "tsunami"),
    ("Tsunami waves reach the Port of Testhaven", "tsunami"),
    ("Tsunami alert issued after undersea quake", "tsunami"),
    ("Typhoon TESTMA forces port closures in the Testland Strait", "storm"),
    ("Super typhoon heads for the Testland coast", "storm"),
    ("Hurricane Testa makes landfall, Gulf ports shut", "storm"),
    ("Cyclone Testo nears the Bay of Testland", "storm"),
    ("Red alert: tropical cyclone TESTONE in the South China Sea", "storm"),
    ("Tropical storm Testina strengthens off the Testland coast", "storm"),
    ("Tropical depression forms east of the Testland islands", "storm"),
    ("Storm of the century? Hurricane Testa grows", "storm"),
    ("Floods close the Port of Testhaven", "flood"),
    ("Flash flooding swamps container yard at Testport", "flood"),
    ("Floodwaters cut rail link to Testport terminal", "flood"),
    ("River flooding halts barge traffic on the Testrhine", "flood"),
    ("Wildfire forces evacuation near Testport", "wildfire"),
    ("Bushfires close highway to the Port of Testhaven", "wildfire"),
    ("Forest fires threaten rail line to the coast", "wildfire"),
    ("Volcano erupts near Testport; flights grounded", "volcano"),
    ("Ash cloud from Testland eruption closes airspace", "volcano"),
    ("Etna erupts again, Catania airport closed", "volcano"),
    ("Mount Testmore erupts, ships told to keep clear", "volcano"),
    ("Lava reaches the sea near Testhaven harbour", "volcano"),
    ("Volcanic ash halts air cargo flights over Testland", "volcano"),
    ("EARTHQUAKE OF MAGNITUDE 7.1 NEAR TESTLAND", "earthquake"),
]


@pytest.mark.parametrize("headline, hazard", HAZARD_CASES)
def test_a_hazard_is_seen(headline, hazard):
    assert hazard_of(headline) == hazard
    tags = tags_of(headline)
    assert "weather" in tags, tags            # a hazard is a weather and hazards story too
    assert symbol_of(headline, tags) == hazard


# ------------------------------------------------------------------ hazards: traps

HAZARD_TRAPS = [
    "Tsunami of orders swamps Testland yards",
    "Silver tsunami: seafarers near retirement",
    "Data tsunami hits shipping lines' back offices",
    "Order tsunami lifts boxship builders",
    "Regulatory tsunami awaits tanker owners",
    "Flood of imports drives box rates down",
    "Cheap imports flood the Testland market",
    "Terminal flooded with bookings ahead of holidays",
    "Carriers flood the market with new tonnage",
    "Storm of criticism over port fees",
    "A perfect storm for container lines",
    "Storm clouds gather over transpacific trade",
    "Box lines weather the storm as rates slide",
    "Hurricane of complaints over terminal charges",
    "Earthquake drill held at the Port of Testhaven",
    "Tsunami exercise planned for Testland ports",
    "Political earthquake shakes Testland shipping ministry",
    "Market earthquake as two carriers merge",
    "Quake bonds draw interest from insurers",
    "Earthquake insurance costs rise for terminals",
    "Port invests in flood defences",
    "Flood barrier contract awarded to Testbuild",
    "Volcanic growth in e-commerce volumes",
    "Eruption of violence near the terminal gates",
    "Row erupts over port fees",
    "Protests erupt at the Testland container terminal",
    "Tensions mount as dockers' anger erupts",
    "Rumours spread like wildfire through the market",
    "Engine room flooding forces tanker to anchor",
    "Crew fight flooding in the hold of bulk carrier",
    "Ten years after the tsunami, Testport rebuilt",
    "Anniversary of the great Testland earthquake",
    "The 2011 tsunami and what ports learned",
    "Testland orders Eurofighter Typhoon jets",
    "Typhoon fighters escort tanker convoy",
    "Bomb cyclone brings snow to the Testland coast",       # a winter storm: weather, not tropical
    "Brainstorming session on port automation",
    "Hurricane-force winds expected in the Test Sea",       # a hyphenated word is another word
    "Earthquake-proof cranes for Testport",
]


@pytest.mark.parametrize("headline", HAZARD_TRAPS)
def test_a_trap_names_no_hazard(headline):
    assert hazard_of(headline) is None
    tags = tags_of(headline)
    assert symbol_of(headline, tags) not in HAZARDS, (tags, symbol_of(headline, tags))


def test_the_figures_of_speech_no_longer_tag_weather():
    for headline in ("Tsunami of orders swamps Testland yards", "Flood of imports drives box rates down",
                     "Storm of criticism over port fees", "Earthquake drill held at the Port of Testhaven",
                     "Volcanic growth in e-commerce volumes", "Political earthquake shakes Testland shipping ministry"):
        assert "weather" not in tags_of(headline), headline
    # A winter storm stays weather; it is no tropical storm.
    assert tags_of("Bomb cyclone brings snow to the Testland coast") == ["weather"]
    assert symbol_of("Bomb cyclone brings snow to the Testland coast", ["weather"]) == "weather"


def test_no_tsunami_means_the_earthquake():
    for headline in ("Earthquake off Testland, no tsunami threat",
                     "Quake hits Testshu; tsunami warning lifted",
                     "Strong earthquake near Testport, tsunami alert cancelled"):
        assert hazard_of(headline) == "earthquake", headline


# ------------------------------------------------------------------ piracy

PIRACY_CASES = [
    "Pirates board tanker off the Testland coast",
    "Tanker hijacked in the Gulf of Testland",
    "Armed robbery reported on bulk carrier at Testport anchorage",
    "Piracy attack on chemical tanker, crew safe",
    "Navigation warning: an attack or piracy reported, Gulf of Testland (HYDROPAC 1234/26)",
    "Hijackers release crew of seized cargo ship",
]
PIRACY_TRAPS = [
    "Software piracy fines for Testland logistics firm",
    "Film piracy ring busted at Testport warehouse",
    "Pittsburgh Pirates sign shipping sponsor",
    "Pirate Party wins seat in Testland port city",
    "Protesters hijack the debate on port fees",
    "Account hijacking hits freight forwarder",
    "Pirated spare parts seized at the border",
]


@pytest.mark.parametrize("headline", PIRACY_CASES)
def test_piracy_is_seen(headline):
    assert is_piracy(headline)
    tags = tags_of(headline) if not headline.startswith("Navigation warning") else ["security"]
    assert "security" in tags, tags
    assert symbol_of(headline, tags) == "piracy"


@pytest.mark.parametrize("headline", PIRACY_TRAPS)
def test_a_piracy_trap_is_not_piracy(headline):
    assert not is_piracy(headline)
    assert symbol_of(headline, tags_of(headline)) != "piracy"


def test_piracy_needs_the_security_topic():
    # The word alone, on an item not tagged security (an official item whose source says otherwise), is not enough.
    assert symbol_of("Pirates board tanker", ["accident"]) == "collision"


# ------------------------------------------------------------------ the topics' own traps

def test_fire_sale_and_a_fired_chief_are_no_accident():
    for headline in ("Shipowner holds fire sale of tankers", "Testline fires its chief executive",
                     "Box carrier fires staff as rates slump"):
        tags = tags_of(headline)
        assert "accident" not in tags, (headline, tags)
        assert press_severity(tags, headline) == 0
    assert "accident" in tags_of("Fire on car carrier off Testport")


# ------------------------------------------------------------------ the order

ORDER_CASES = [
    # (headline, the symbol): the cause wins over what it closes
    ("Typhoon forces port closures in the Testland Strait", "storm"),
    ("Dock strike shuts the Port of Testhaven", "strike"),
    ("Tanker and bulk carrier collide in the Testland Canal", "collision"),
    ("Drone attack on tanker in the Test Sea", "security"),
    ("Ground stop at Testfield airport: thunderstorms", "closure"),
    ("Fog delays pilot boarding at the Port of Testhaven", "security"),   # the old "boarding" word: a known oddity
    ("Gale halts ferries across the Test Strait", "closure"),
    ("Heavy fog at the Testland Canal", "weather"),
    ("Congestion builds at Testport terminals", "port"),
    ("Transits of the Testland Canal recover", "chokepoint"),
    ("Brent crude rises on supply worries", "oil"),
    ("Air cargo volumes rise ahead of the holidays", "air"),
    ("Container rates ease on Asia to Europe lanes", "trade"),
    ("New chief for Testline", "other"),
    ("Earthquake damages Testport cranes; dockers strike over safety", "earthquake"),
    ("Pirates hijack tanker carrying crude", "piracy"),
]


@pytest.mark.parametrize("headline, symbol", ORDER_CASES)
def test_the_first_rule_that_fits_gives_the_symbol(headline, symbol):
    assert symbol_of(headline, tags_of(headline)) == symbol, tags_of(headline)


def test_a_sinking_and_a_given_symbol_come_first():
    assert symbol_of("Tanker sinks in typhoon", ["sinking", "weather", "accident"]) == "sinking"
    assert symbol_of("Red alert: Testmountain in Testland", ["weather"], "volcano") == "volcano"
    # A source cannot give the sinking sign, nor a symbol not of the set.
    assert symbol_of("Navigation warning: drifting containers", ["accident"], "sinking") == "collision"
    assert symbol_of("Navigation warning: drifting containers", ["accident"], "meteor") == "collision"


# ------------------------------------------------------------------ the storm's name

@pytest.mark.parametrize("lat, lon, word", [
    (18.5, 116.0, "typhoon"),        # South China Sea
    (25.0, 140.0, "typhoon"),        # North West Pacific
    (15.0, 88.0, "cyclone"),         # Bay of Bengal
    (15.0, 65.0, "cyclone"),         # Arabian Sea
    (25.0, -80.0, "hurricane"),      # Atlantic, off Florida
    (25.0, -90.0, "hurricane"),      # Gulf of Mexico
    (15.0, -110.0, "hurricane"),     # North East Pacific
    (20.0, -160.0, "hurricane"),     # central Pacific
    (-18.0, 40.0, "cyclone"),        # Mozambique Channel
    (-15.0, 125.0, "cyclone"),       # off Australia
    (-17.0, 178.0, "cyclone"),       # South Pacific
    (-17.0, -150.0, "cyclone"),      # South Pacific, east of the 180 degree line
    (-25.0, -40.0, ""),              # South Atlantic: no name
])
def test_the_name_of_the_sea(lat, lon, word):
    assert basin_word(lat, lon) == word


def test_the_storm_name_by_sea_by_word_and_for_a_weak_storm():
    # GDACS's "tropical cyclone" is said of every sea: the position decides.
    assert storm_name_of("Red alert: tropical cyclone TESTONE in the South China Sea", 18.5, 116.0) == "typhoon"
    assert storm_name_of("Orange alert: tropical cyclone TESTA in Testland", 25.0, -80.0) == "hurricane"
    assert storm_name_of("Orange alert: tropical cyclone TESTA", -25.0, -40.0) is None
    # No position: the headline's own word.
    assert storm_name_of("Typhoon Testma nears the coast") == "typhoon"
    assert storm_name_of("Hurricane Testa grows") == "hurricane"
    assert storm_name_of("Tropical cyclone Testo heads south") == "cyclone"
    # A weaker storm keeps its words, whatever the sea.
    assert storm_name_of("Tropical storm TESTINA", 25.0, -80.0) is None
    assert storm_name_of("Tropical depression TWO-E", 15.0, -110.0) is None
    assert storm_name_of("Post-tropical cyclone TESTO", 40.0, -60.0) is None
    assert storm_name_of("Tropical storm Testina becomes a typhoon", 20.0, 130.0) == "typhoon"


def test_an_item_carries_its_symbol_and_storm_name_on_the_wire():
    item = NewsItem(kind="alert", source_id="test", source="Test alerts", key="k1",
                    title="Red alert: tropical cyclone TESTONE in the South China Sea", published=1.0,
                    tags=["weather"], severity=3, lat=18.5, lon=116.0, located="source")
    assert (item.symbol, item.storm_name) == ("storm", "typhoon")
    assert (item.row()["symbol"], item.row()["storm_name"]) == ("storm", "typhoon")
    assert item.full()["symbol"] == "storm"
    assert item.pin()[8:] == ["storm", "typhoon"]
    assert len(item.sink()) == 10                     # SINK does not change
    other = NewsItem(kind="press", source_id="test", source="Test", key="k2", title="New chief for Testline",
                     published=1.0, tags=["other"])
    assert (other.row()["symbol"], other.row()["storm_name"]) == ("other", None)


def test_gdacs_gives_its_event_type():
    body = (b'{"features": [{"geometry": {"type": "Point", "coordinates": [14.9, 37.7]},'
            b' "properties": {"eventtype": "VO", "eventid": 77, "name": "Testmountain", "alertlevel": "Orange",'
            b' "iscurrent": "true", "country": "Testland", "fromdate": "2026-12-01T00:00:00"}}]}')
    [item] = Gdacs().read(body, time.time())
    assert item.title == "Orange alert: Testmountain in Testland"
    assert item.symbol == "volcano"                   # the title alone names no volcano


# ------------------------------------------------------------------ the made-up news

def test_the_made_up_news_has_the_contracts_symbols():
    symbols = {item.id[-2:]: (item.symbol, item.storm_name) for item in made_up_items(time.time())}
    assert symbols == {
        "a1": ("strike", None), "a2": ("trade", None), "a3": ("collision", None), "a4": ("air", None),
        "a5": ("oil", None), "a6": ("port", None), "b1": ("storm", "typhoon"), "b2": ("earthquake", None),
        "b3": ("collision", None), "c1": ("chokepoint", None), "c2": ("chokepoint", None),
        "c3": ("chokepoint", None), "d1": ("sinking", None), "d2": ("sinking", None), "d3": ("sinking", None),
        "d4": ("sinking", None), "d5": ("sinking", None),
        # 4 December 2026: one item for each topic that had none.
        "a7": ("other", None), "b4": ("piracy", None), "b5": ("closure", None),
        # 7 December 2026: the made-up news of two areas ("News for an area").
        "a8": ("port", None), "a9": ("collision", None), "aa": ("strike", None), "ab": ("other", None),
        # 16 December 2026: the made-up news of "Busiest places in the news".
        "e1": ("strike", None), "e2": ("port", None), "e3": ("trade", None), "e4": ("oil", None),
        "e5": ("weather", None), "e6": ("weather", None), "e7": ("other", None), "e8": ("air", None),
        # 23 December 2026: the made-up US trucking news ("US trucking news").
        "f1": ("closure", None), "f2": ("strike", None), "f3": ("oil", None), "f4": ("trade", None),
        "f5": ("other", None), "f6": ("other", None),
    }


def test_the_test_route_and_the_crowd_carry_symbols():
    news = FakeNews()
    notice, serious, severe = news.add_test(["notice", "serious", "severe"])
    held = news._items
    assert (held[notice].symbol, held[serious].symbol) == ("weather", "strike")
    assert (held[severe].symbol, held[severe].storm_name) == ("storm", "cyclone")
    ids = news.add_crowd(len(CROWD_SYMBOLS) + 2)
    # The set in turn; the second round one on.
    assert [held[one].symbol for one in ids] == [*CROWD_SYMBOLS, *CROWD_SYMBOLS[1:3]]
    assert "sinking" not in CROWD_SYMBOLS and len(CROWD_SYMBOLS) == len(SYMBOLS) - 1
    # Every crowd pin carries its symbol, and a storm its name by its sea.
    assert all(held[one].pin()[8] == held[one].symbol for one in ids)
    storm = next(held[one] for one in ids if held[one].symbol == "storm")
    assert storm.pin()[9] == storm.storm_name and storm.storm_name in (*STORM_NAMES, None)


def test_the_crowd_shows_every_symbol_in_every_colour():
    # Two of each symbol in the first 36 (the window's tests count on it), and every symbol in every
    # severity's colour within 108, so that the tests can see a thin glyph on red too.
    news = FakeNews()
    held = news._items
    ids = news.add_crowd(len(CROWD_SYMBOLS) * 6)
    first = [held[one].symbol for one in ids[:len(CROWD_SYMBOLS) * 2]]
    assert all(first.count(symbol) == 2 for symbol in CROWD_SYMBOLS)
    for symbol in CROWD_SYMBOLS:
        assert {held[one].severity for one in ids if held[one].symbol == symbol} == {1, 2, 3}, symbol
    assert [crowd_symbol(number) for number in (1, 18, 19, 36, 37)] == [
        CROWD_SYMBOLS[0], CROWD_SYMBOLS[17], CROWD_SYMBOLS[1], CROWD_SYMBOLS[0], CROWD_SYMBOLS[2]]


# ------------------------------------------------------------------ found by the review (4 December 2026)

# A capital "Mount" beside "erupt" is a volcano only as "Mount Testa erupts".
MOUNT_TRAPS = [
    "TENSIONS MOUNT AS PROTESTS ERUPT AT TESTPORT DOCKS",
    "Tensions Mount As Protests Erupt At Testport Docks",
    "Protests erupt at Mount Maunganui wharf",
    "Mount Maunganui protests erupt over pay",
    "Clashes Erupt Near Mount Testa Terminal",
    "Costs Mount Further, Anger Erupts At Testport",
    "Ash Wednesday sailings cancelled as row erupts",
]
MOUNT_CASES = [
    "Mount Testmore erupts, ships told to keep clear",
    "MOUNT TESTMORE ERUPTS AGAIN",
    "Mount Testa Erupts, Flights Halted",
    "Mt. Testa erupts near the Testland coast",
    "Mount Testa, Testland's tallest peak, erupts",
    "Ash cloud drifts as Testmountain erupts",
]


@pytest.mark.parametrize("headline", MOUNT_TRAPS)
def test_a_mount_that_is_no_volcano(headline):
    assert hazard_of(headline) is None
    tags = tags_of(headline)
    assert "weather" not in tags, tags
    assert symbol_of(headline, tags) != "volcano"


@pytest.mark.parametrize("headline", MOUNT_CASES)
def test_a_mount_that_erupts(headline):
    assert hazard_of(headline) == "volcano"


# "Typhoon-hit", "quake-damaged": the news joins a hazard to what it did with a hyphen.
HYPHENED_CASES = [
    ("Typhoon-hit Testland ports reopen", "storm"),
    ("Quake-damaged berths at Testport reopen", "earthquake"),
    ("Flood-hit Testrhine barges stranded", "flood"),
    ("Typhoon-battered Testport reopens", "storm"),
    ("Tsunami-hit Testport reopens", "tsunami"),
    ("Earthquake-hit Testport reopens", "earthquake"),
    ("Wildfire-ravaged rail line to Testport reopens", "wildfire"),
    ("Volcano-related ash closes Testfield airport", "volcano"),
    ("Cyclone-lashed Testhaven counts the cost", "storm"),
]


@pytest.mark.parametrize("headline, hazard", HYPHENED_CASES)
def test_a_hyphened_hazard_is_seen(headline, hazard):
    assert hazard_of(headline) == hazard
    tags = tags_of(headline)
    assert "weather" in tags, tags
    assert symbol_of(headline, tags) == hazard


def test_a_hyphened_storm_is_weather_and_force_and_proof_stay_traps():
    assert tags_of("Storm-hit Testport reopens") == ["weather"]
    for headline in ("Hurricane-force winds expected in the Test Sea", "Earthquake-proof cranes for Testport",
                     "Flood-resistant warehouses for Testport", "Typhoon-class frigate visits Testport"):
        assert hazard_of(headline) is None, headline


def test_the_flood_hit_barges_are_a_flood_on_the_map():
    item = NewsItem(kind="press", source_id="test", source="Test", key="k", title="Flood-hit Testrhine barges stranded",
                    published=1.0, tags=tags_of("Flood-hit Testrhine barges stranded"), severity=1,
                    lat=50.0, lon=7.6, located="headline")
    assert item.symbol == "flood"


# A press headline's place is a port it names: the headline's own word names the storm.
def test_a_storm_in_a_headline_placed_far_away_keeps_its_own_word():
    typhoon = NewsItem(kind="press", source_id="test", source="Test", key="k1",
                       title="Typhoon in Testland delays cargo to Testport", published=1.0,
                       tags=["weather"], severity=1, lat=51.9, lon=4.1, located="headline")
    assert (typhoon.symbol, typhoon.storm_name) == ("storm", "typhoon")
    hurricane = NewsItem(kind="press", source_id="test", source="Test", key="k2",
                         title="Hurricane Testa: Gulf ports shut, carriers reroute via Testport", published=1.0,
                         tags=["weather"], severity=1, lat=1.3, lon=103.8, located="headline")
    assert hurricane.storm_name == "hurricane"
    # "Tropical cyclone" names no sea: the place decides, as for the official alerts.
    generic = NewsItem(kind="press", source_id="test", source="Test", key="k3",
                       title="Tropical cyclone Testo nears Testport", published=1.0,
                       tags=["weather"], severity=1, lat=18.5, lon=116.0, located="headline")
    assert generic.storm_name == "typhoon"
    # An official alert's position is the storm's own: it decides.
    alert = NewsItem(kind="alert", source_id="test", source="Test", key="k4",
                     title="Orange alert: hurricane TESTA", published=1.0,
                     tags=["weather"], severity=2, lat=18.5, lon=116.0, located="source")
    assert alert.storm_name == "typhoon"
    assert storm_name_of("Typhoon in Testland delays cargo to Testport", 51.9, 4.1, word_first=True) == "typhoon"


@pytest.mark.parametrize("lat, lon, word", [
    (32.5, 22.6, ""),              # off Testland in the Mediterranean: a "medicane" is a tropical storm here
    (40.0, 15.0, ""),              # Tyrrhenian Sea
    (43.0, 34.0, ""),              # Black Sea
    (42.0, 50.0, ""),              # Caspian
    (36.0, -5.5, ""),              # Strait of Gibraltar
    (45.0, -4.0, "hurricane"),     # Bay of Biscay: the Atlantic
    (20.0, 38.0, "cyclone"),       # Red Sea
    (27.0, 51.0, "cyclone"),       # the Gulf
    (15.0, 180.0, "typhoon"),      # the 180 degree line is one line
    (15.0, -180.0, "typhoon"),
    (-15.0, 180.0, "cyclone"),
    (-15.0, -180.0, "cyclone"),
])
def test_the_name_of_the_sea_at_the_edges(lat, lon, word):
    assert basin_word(lat, lon) == word


def test_a_weak_storm_keeps_its_name_whatever_watch_it_brings():
    assert storm_name_of("Tropical Storm Testa: hurricane watch issued for coast", 25.0, -80.0) is None
    assert storm_name_of("Typhoon warning raised as tropical depression nears Testland", 20.0, 130.0) is None
    assert storm_name_of("Tropical storm Testina becomes a typhoon", 20.0, 130.0, word_first=True) == "typhoon"
    assert storm_name_of("Hurricane watch issued for the Testland coast", 25.0, -80.0) == "hurricane"


def test_piracy_words_are_security_and_piracy():
    for headline in ("Armed robbers board tanker in the Testland Strait", "Sea robbers board tanker off Testland",
                     "Suspicious approach reported off Testport"):
        tags = tags_of(headline)
        assert "security" in tags, (headline, tags)
        assert symbol_of(headline, tags) == "piracy", headline
    assert "security" not in tags_of("Software piracy fines for Testland logistics firm")


def test_a_market_flooded_by_goods_is_trade_not_a_flood():
    for headline in ("Market flooded by cheap steel from Testland", "Testland flooded by imports, says minister"):
        assert hazard_of(headline) is None, headline
        assert "weather" not in tags_of(headline), headline
    assert "trade" in tags_of("Market flooded by cheap steel from Testland")
    assert hazard_of("Testport flooded by storm surge") == "flood"


def test_the_past_and_a_season_are_no_hazard_on_the_way():
    for headline in ("Ten years after the tsunami, Testport is busier than ever",
                     "2011 earthquake lessons shape new Testland port code",
                     "Anniversary of the great Testland earthquake"):
        tags = tags_of(headline)
        assert "weather" not in tags, (headline, tags)
        assert symbol_of(headline, tags) != "weather"
    # A season is weather, but no storm on its way.
    tags = tags_of("Freight rates cool as typhoon season ends")
    assert "weather" in tags and symbol_of("Freight rates cool as typhoon season ends", tags) == "weather"
    # A current storm beside a season still is one.
    assert hazard_of("Typhoon Testma opens the typhoon season") == "storm"


def test_water_in_a_ship_is_an_accident():
    for headline in ("Engine room flooding forces crew to abandon bulker",
                     "Crew fight flooding in the hold of bulk carrier"):
        tags = tags_of(headline)
        assert "accident" in tags and "weather" not in tags, (headline, tags)
        assert symbol_of(headline, tags) == "collision", headline
