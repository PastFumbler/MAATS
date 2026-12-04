"""What happened: the one symbol a news item carries on the map
(docs/ARCHITECTURE.md, "News symbols: what happened, on every pin").

    symbol_of("Typhoon forces port closures in the Testland Strait", [...]) -> "storm"
    symbol_of("Tsunami of orders swamps the yards", [...])                  -> not "tsunami"
    storm_name_of("Red alert: tropical cyclone TESTONE", 18.5, 116.0)       -> "typhoon"

The colour of a pin says how serious it is; the symbol says what it is.
The first rule that fits gives it: a sinking; what an official source says
(a GDACS volcano alert's title may hold nothing but the volcano's name); a
hazard named in the headline (tsunami, earthquake, volcano, tropical storm,
flood, wildfire, in that order); piracy; and otherwise the item's topics.

The words are looked for as the topics look for theirs (topics.py): on the
title alone, whole words only, a word joined to another by a hyphen being
another word, and with the traps below taken out first: "tsunami of orders",
"flood of imports", "storm of criticism", "earthquake drill", "political
earthquake", "volcanic growth", "fire sale", "software piracy" and their
kin. topics.py takes the same traps out (FIGURATIVE). Keyword rules stay
keyword rules: now and then a headline will get the wrong symbol
(tests/engine/test_news_symbols.py measures it on made-up headlines).
"""

import re

# The set, in the legend's order (the window has the same list in newsglyphs.ts).
SYMBOLS = (
    "earthquake", "tsunami", "storm", "flood", "wildfire", "volcano", "weather",
    "strike", "closure", "collision", "sinking", "security", "piracy",
    "port", "chokepoint", "oil", "trade", "air", "other",
)
# The hazards a headline may name, in the order they win: a tsunami is what
# an earthquake at sea means for ships; an eruption's ash beats the rain.
HAZARDS = ("tsunami", "earthquake", "volcano", "storm", "flood", "wildfire")
# By topic, when no hazard and no piracy fits: (tag, symbol), the first wins.
BY_TOPIC = (
    ("security", "security"), ("accident", "collision"), ("strike", "strike"),
    ("closure", "closure"), ("weather", "weather"), ("chokepoint", "chokepoint"),
    ("port", "port"), ("oil", "oil"), ("air", "air"), ("trade", "trade"),
)
STORM_NAMES = ("hurricane", "typhoon", "cyclone")

_START = r"(?<![\w-])"          # a whole word starts here (not after a letter or a hyphen)
_END = r"(?![\w-])"             # ... and ends here


def _words(body: str, flags=re.IGNORECASE) -> re.Pattern:
    return re.compile(_START + "(?:" + body + ")" + _END, flags)


_HAZARD = {
    "tsunami": _words(r"tsunamis?"),
    "earthquake": _words(r"earthquakes?|quakes?|temblors?"),
    "volcano": _words(r"volcano(?:e?s)?|lava|eruptions?|ash\s+(?:clouds?|plumes?)"
                      r"|volcanic\s+(?:ash|eruptions?|activity|cloud|plume|alert|unrest)"),
    "storm": _words(r"hurricanes?|(?:super\s+)?typhoons?|cyclones?|(?:sub)?tropical\s+(?:storms?|depressions?)"),
    "flood": _words(r"floods?|flooding|flooded|floodwaters?|flash\s+flood(?:s|ing)?"),
    "wildfire": _words(r"wildfires?|bushfires?|(?:bush|forest|brush|grass|wild)\s+fires?"),
}
# "Erupts" is a volcano only beside one: "Etna erupts", not "Row erupts over fees".
_ERUPT = _words(r"erupt|erupts|erupted|erupting")
VOLCANO_NAMES = (
    "etna", "stromboli", "vesuvius", "kilauea", "mauna loa", "sakurajima", "merapi", "semeru", "krakatoa",
    "anak krakatau", "taal", "mayon", "kanlaon", "popocatepetl", "fuego", "hunga tonga", "ruang", "lewotobi",
    "ibu", "shiveluch", "klyuchevskoy", "bezymianny", "eyjafjallajokull", "grimsvotn", "reykjanes",
    "sundhnukur", "marapi", "sinabung", "ulawun", "manam", "erebus", "nyiragongo", "soufriere", "cumbre vieja",
    "hekla", "katla", "ruapehu", "whakaari",
)
# (Ash only as a volcano's: "ash cloud", "ashfall"; not "Ash Wednesday".)
_VOLCANO_NEAR = re.compile(
    _START + r"(?:volcano\w*|volcanic|lava|ash\s+(?:clouds?|plumes?|columns?|falls?)|ashfall|"
    + "|".join(name.replace(" ", r"\s+") for name in VOLCANO_NAMES) + r")" + _END, re.IGNORECASE)
# "Mount Testa erupts", "Mt. Testa, the island's peak, erupts": "Mount" with its capital, a name right
# after it, and "erupts" right after the name. Not "Tensions Mount As Protests Erupt" (ALL CAPS and Title
# Case headlines write every word with a capital), and not the port town of Mount Maunganui.
_MOUNT = re.compile(
    r"\b(?:Mount|MOUNT|Mt\.?|MT\.?)\s+"
    r"(?!(?i:as|on|in|at|over|up|to|and|the|of|for|after|amid|while|with|by|again|further|higher|high|"
    r"maunganui)\b)"
    r"[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?(?:,(?:\s+[\w'-]+){1,4},)?\s+(?i:erupt|erupts|erupted|erupting)\b")

_PIRACY = _words(r"piracy|pirates?|hijack|hijacks|hijacked|hijacking|hijackers|armed\s+robbery|armed\s+robbers"
                 r"|sea\s+robbers|suspicious\s+approach(?:es)?|attack\s+or\s+piracy")

_HAZARD_WORD = r"(?:tsunamis?|floods?|storms?|hurricanes?|typhoons?|cyclones?|earthquakes?|quakes?|avalanches?|deluges?)"
_MONEY_BEFORE = (
    r"political|electoral|economic|financial|market|markets|corporate|industry|regulatory|diplomatic|pricing|"
    r"price|tariff|trade|media|boardroom|management|legal|silver|data|digital|debt|paperwork|paper|order|orders|"
    r"cargo|import|imports|export|exports|container|box|capacity|tonnage|newbuilding|newbuildings|supply|retail|"
    r"demand|sales|layoff|layoffs|bankruptcy|bankruptcies|insolvency|insolvencies|claims|lawsuit|lawsuits|"
    r"litigation|red\s+tape|rate|rates|freight|booking|bookings")
_PRACTICE_AFTER = (
    r"drills?|exercises?|preparedness|insurance|insurers?|bonds?|cover|simulations?|resistance|resistant|"
    r"proofing|retrofits?|retrofitting|codes?|standards|defen[cs]es?|barriers?|walls?|gates?|protection|plains?|"
    r"prevention|control|maps?|models?|modell?ing")
_FLOODING = r"flood|floods|flooding|flooded"
_ON_BOARD = r"engine[\s-]+room|engine\s+rooms|holds?|cargo\s+holds?|compartments?|ballast\s+tanks?"
# Water coming into a ship: no flood, an accident (topics.py tags it so).
_ON_BOARD_FLOODING = (
    _START + r"(?:" + _ON_BOARD + r")\s+(?:" + _FLOODING + r")" + _END
    + r"|" + _START + r"(?:" + _FLOODING + r")\s+(?:(?:in|of|into)\s+(?:the\s+|its\s+|a\s+)?(?:" + _ON_BOARD
    + r")|on\s+board|onboard|aboard)" + _END)
ON_BOARD_FLOODING = re.compile(_ON_BOARD_FLOODING, re.IGNORECASE)
_GOODS = (r"cheap|imports?|exports?|orders?|goods|cargoes|containers?|capacity|tonnage|cash|money|buyers|sellers|"
          r"bookings|investors|applications|complaints|newbuildings|tonnes|steel|products")

# The traps: phrases that hold a hazard, piracy or accident word and mean
# something else. Taken out of a headline before any word is looked for,
# here and in topics.py.
FIGURATIVE = re.compile(
    # "tsunami of orders", "flood of imports", "storm of criticism" (not "earthquake of magnitude 6.4",
    # "storm of the century", "hurricane of category 4").
    _START + _HAZARD_WORD + r"\s+of" + _END + r"(?!\s+(?:category|force|magnitude|the|\d))"
    # "political earthquake", "silver tsunami", "order tsunami"
    + r"|" + _START + r"(?:" + _MONEY_BEFORE + r")\s+(?:tsunamis?|earthquakes?|quakes?|storms?|floods?)" + _END
    # "earthquake drill", "quake bonds", "flood defences"
    + r"|" + _START + r"(?:earthquakes?|quakes?|tsunamis?|floods?|flooding|hurricanes?|typhoons?|cyclones?|storms?)"
    + r"\s+(?:" + _PRACTICE_AFTER + r")" + _END
    + r"|" + _START + r"(?:perfect\s+storms?|storm\s+clouds?|weather(?:s|ed|ing)?\s+(?:the|this|a)\s+storm)" + _END
    # "flooded with orders", "floods the market", "cheap imports flood Europe"
    + r"|" + _START + r"flooded\s+with" + _END
    + r"|" + _START + r"(?:" + _FLOODING + r")\s+(?:(?:the|a|its|their)\s+)?markets?" + _END
    + r"|" + _START + r"(?:" + _GOODS + r")\s+(?:" + _FLOODING + r")" + _END
    # "market flooded by cheap steel" (the market stays: a trade story)
    + r"|" + _START + r"flooded\s+by\s+(?:" + _GOODS + r")" + _END
    # flooding on board a ship is an accident, not a flood
    + r"|" + _ON_BOARD_FLOODING
    + r"|" + _START + r"spread(?:s|ing)?\s+like\s+wild\s*fire" + _END
    # "volcanic growth", "eruption of violence"
    + r"|" + _START + r"volcanic" + _END + r"(?!\s+(?:ash|eruptions?|activity|cloud|plume|alert|unrest)" + _END + r")"
    + r"|" + _START + r"eruptions?\s+of\s+(?:violence|anger|protests?|unrest|fighting|demand|orders|cases|criticism|"
    + r"outrage|strikes?|clashes|support|enthusiasm)" + _END
    # the aircraft, not the storm
    + r"|" + _START + r"eurofighter(?:\s+typhoons?)?" + _END
    + r"|" + _START + r"(?:typhoons?|hurricanes?)\s+(?:jets?|fighters?|fighter\s+jets?|aircraft|squadrons?|warplanes?)"
    + _END
    # piracy of another kind, and hijacks of no ship
    + r"|" + _START + r"(?:software|music|film|films|movie|movies|video|digital|online|content|media|streaming|tv|"
    + r"television|book|books|sports|broadcast|game|games|brand|counterfeit)\s+(?:piracy|pirates?)" + _END
    + r"|" + _START + r"(?:pirated|pirate\s+(?:party|bay|radio|sites?|streams?|copies|software)|pirates\s+of\s+the\s+"
    + r"caribbean|pittsburgh\s+pirates)" + _END
    + r"|" + _START + r"hijack(?:s|ed|ing)?\s+(?:the\s+|a\s+)?(?:debate|talks|agenda|narrative|meeting|accounts?|"
    + r"websites?|emails?|domains?|data|process|summit|conversation)" + _END
    + r"|" + _START + r"(?:cyber|account|email|domain|dns|session|data)[\s-]+hijack\w*" + _END
    # the topics' "fire" that is no fire
    + r"|" + _START + r"fire\s+sales?" + _END
    + r"|" + _START + r"fires\s+(?:its\s+|the\s+|their\s+)?(?:ceo|chief(?:\s+executive)?|boss|staff|workers|crew|"
    + r"employees|managers?|directors?|executives?|head)" + _END,
    re.IGNORECASE)

# A winter storm is weather, but no tropical storm (the topics keep their "cyclone").
_NOT_TROPICAL = _words(r"bomb\s+cyclones?|extratropical\s+cyclones?")
# A tsunami that is not coming: the headline is about the earthquake.
_NO_TSUNAMI = re.compile(
    _START + r"(?:no\s+tsunamis?|tsunamis?\s+(?:warnings?|alerts?|threats?|advisor(?:y|ies)|watch(?:es)?)\s+"
    r"(?:lifted|cancelled|canceled|withdrawn|over|ended|ends|called\s+off))" + _END, re.IGNORECASE)
# History: "the 2011 tsunami", "1995 Testport earthquake", "ten years after the quake".
_YEAR_BEFORE = re.compile(r"\b(?:19|20)\d\d\s+(?:[\w'-]+\s+)?" + _HAZARD_WORD + _END, re.IGNORECASE)
_LOOKING_BACK = _words(r"anniversary|anniversaries|years\s+(?:after|since|on)|remember(?:s|ed|ing)?|memorial")
# The words of a hazard, any hazard: what a headline that looks back loses (without_past).
_ANY_HAZARD = _words(r"tsunamis?|floods?|flooding|flooded|floodwaters?|storms?|hurricanes?|typhoons?|cyclones?"
                     r"|earthquakes?|quakes?|temblors?|eruptions?|volcano(?:e?s)?|volcanic|wildfires?|bushfires?"
                     r"|avalanches?|deluges?")
# A season is no storm on its way: "rates cool as typhoon season ends" (still weather, by the topics).
_SEASON = _words(r"(?:hurricane|typhoon|cyclone|storm|monsoon|wildfire|bushfire|fire|flood)\s+seasons?")
# "Typhoon-hit", "quake-damaged", "flood-hit": a hazard and what it did, joined by a hyphen as the news
# writes it. Read as two words; "hurricane-force" and "quake-proof" stay one other word.
_HYPHENED = re.compile(
    _START + r"(tsunamis?|earthquakes?|quakes?|typhoons?|hurricanes?|cyclones?|storms?|floods?|wildfires?"
    r"|bushfires?|volcano(?:e?s)?|monsoons?)-(?=(?:hit|struck|stricken|battered|ravaged|damaged|affected|lashed"
    r"|triggered|induced|related|warnings?|alerts?)" + _END + r")", re.IGNORECASE)

# A storm too weak for the name of its sea keeps its own words.
_WEAK_STORM = _words(r"(?:sub)?tropical\s+(?:storms?|depressions?)|potential\s+tropical\s+cyclones?"
                     r"|post-tropical\s+cyclones?")
_STORM_WORD = _words(r"hurricanes?|typhoons?|cyclones?")
# Said of a storm still to come or of none in particular: "Tropical storm Testa: hurricane watch issued".
_STORM_NOTICE = _words(r"(?:hurricanes?|typhoons?|cyclones?)\s+(?:watch(?:es)?|warnings?|alerts?|seasons?)")
# "Tropical cyclone" is said of every sea (GDACS, the WMO): no name of its own.
_ANY_SEA = _words(r"tropical\s+cyclones?")


def unhyphened(title: str) -> str:
    """The headline with "Typhoon-hit", "quake-damaged" ... read as two words (topics.py does too)."""
    return _HYPHENED.sub(r"\1 ", title)


def without_past(text: str) -> str:
    """The headline without its hazards of the past: all of them when it looks
    back ("ten years after the tsunami", an anniversary), else those after a
    year ("the 2011 earthquake"). topics.py reads its weather words in this."""
    if _LOOKING_BACK.search(text):
        return _ANY_HAZARD.sub(" ", text)
    return _YEAR_BEFORE.sub(" ", text)


def _scrubbed(title) -> str:
    return FIGURATIVE.sub(" ", unhyphened(title)) if isinstance(title, str) else ""


def hazard_of(title) -> str | None:
    """The hazard a headline names (tsunami, earthquake, volcano, storm,
    flood, wildfire), or None. The traps are taken out first; a headline that
    looks back (an anniversary, "years after") names none, nor does a season."""
    text = _scrubbed(title)
    if not text.strip() or _LOOKING_BACK.search(text):
        return None
    text = _NOT_TROPICAL.sub(" ", _NO_TSUNAMI.sub(" ", _SEASON.sub(" ", _YEAR_BEFORE.sub(" ", text))))
    for hazard in HAZARDS:
        if _HAZARD[hazard].search(text):
            return hazard
        if hazard == "volcano" and _ERUPT.search(text) and (_VOLCANO_NEAR.search(text) or _MOUNT.search(text)):
            return hazard
    return None


def is_piracy(title) -> bool:
    """A piracy word, with the traps (software piracy, a hijacked debate) taken out."""
    return bool(_PIRACY.search(_scrubbed(title)))


def symbol_of(title, tags, given: str | None = None) -> str:
    """The one symbol of an item: the first rule that fits (see the module's words)."""
    have = set(tags or ())
    if "sinking" in have:
        return "sinking"
    if given in SYMBOLS and given != "sinking":
        return given
    hazard = hazard_of(title)
    if hazard is not None:
        return hazard
    if "security" in have and is_piracy(title):
        return "piracy"
    for tag, symbol in BY_TOPIC:
        if tag in have:
            return symbol
    return "other"


def _inland_sea(lat: float, lon: float) -> bool:
    """The Mediterranean, the Black Sea and the Caspian: no hurricanes, typhoons
    or cyclones of the oceans' kind there (a "medicane" is a tropical storm
    here). Rough boxes: not the Bay of Biscay, the Red Sea or the Gulf."""
    mediterranean = 30.0 <= lat <= 46.0 and -6.0 <= lon <= 36.5 and not (lat >= 43.0 and lon < 2.0)
    black_sea = 40.5 <= lat <= 47.5 and 27.0 <= lon <= 42.0
    caspian = 36.0 <= lat <= 47.5 and 46.5 <= lon <= 55.5
    return mediterranean or black_sea or caspian


def basin_word(lat, lon) -> str | None:
    """The name of a tropical storm in that sea: typhoon, cyclone, hurricane,
    or "" where none is used (the South Atlantic, the South East Pacific,
    the Mediterranean, the Black Sea, the Caspian). None when there is no
    position."""
    if lat is None or lon is None:
        return None
    if lon <= -180.0:
        lon += 360.0                             # the 180 degree line is one line
    if _inland_sea(lat, lon):
        return ""
    if lat >= 0:
        if 100.0 <= lon <= 180.0:
            return "typhoon"
        if 30.0 <= lon < 100.0:
            return "cyclone"
        return "hurricane"
    if lon >= 20.0 or lon <= -120.0:
        return "cyclone"
    return ""


def _name_of(found: re.Match) -> str:
    word = found.group(0).lower()
    return next(name for name in STORM_NAMES if word.startswith(name))


def storm_name_of(title, lat=None, lon=None, word_first: bool = False) -> str | None:
    """What a tropical storm is called: "hurricane", "typhoon", "cyclone",
    or None for "Tropical storm". By the sea it is in when there is a
    position; else by the headline's own word. With `word_first` (a press
    headline, placed at a port the headline names, which may lie far from the
    storm) the headline's own word comes first, and the sea only when it
    names none ("tropical cyclone" names none: it is said of every sea). A
    storm the headline calls weaker (a tropical storm, a depression) keeps
    that, whatever watch or warning it brings."""
    text = _scrubbed(title)
    if _WEAK_STORM.search(text) and not _STORM_WORD.search(_WEAK_STORM.sub(" ", _STORM_NOTICE.sub(" ", text))):
        return None
    if word_first:
        own = _STORM_WORD.search(_ANY_SEA.sub(" ", text))
        if own:
            return _name_of(own)
    by_sea = basin_word(lat, lon)
    if by_sea is not None:
        return by_sea or None
    found = _STORM_WORD.search(text)
    return _name_of(found) if found else None
