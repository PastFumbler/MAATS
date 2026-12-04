"""Tags by keyword: which of the twelve fixed tags a headline carries.

Plain rules on the TITLE ALONE, whole words, nothing learned and nothing
guessed by a machine. The lists are the constants below; tune them here.
A headline that matches nothing is `other`.

"Strike" is the awkward word: a port strike and a drone strike are different
stories, and "strikes a deal" or "strikes a pier" is neither. So the word
gives `strike` only when the words beside it speak of work ("dockers'
strike", "on strike", "strike vote"), `security` when they speak of weapons,
`accident` when a ship strikes something solid ("strikes a pier"), and
nothing at all otherwise.

Two more awkward words, found when real headlines were read on 2 December
2026: "closes" and "closing" are mostly business ("closes the acquisition",
"closes in on", "closing the year"), so such phrases are taken out before
the closure words are looked for; and a ship that "grounds" off a coast is
an accident although "grounded" alone (aircraft) is a closure.

And after a reviewer read a day's 233 real headlines tag by tag (the same
day): a third of the `security` tags were not incidents, because "navy",
"naval", "military", "warship" and "armed" also stand in stories about
repairs, contracts and gifts; those words no longer count by themselves.
"Gas" (greenhouse gas), "spot" (spot the difference), "ice" (melting ice),
"drifts" and the "aircraft" of an aircraft carrier were dropped the same
way, and the phrases in _NOT_WHAT_IT_SEEMS ("trade war", "collision
avoidance", "fire safety") are taken out before the words are looked for.
So are the traps of the news symbols (symbols.FIGURATIVE: "tsunami of
orders", "flood of imports", "earthquake drill", "fire sale", "software
piracy"; 4 December 2026), and a headline in which symbols.py finds a
hazard is `weather` too. With them: "Typhoon-hit" and "quake-damaged" are
read as two words, a hazard of the past ("ten years after the tsunami",
"the 2011 earthquake") is no weather, piracy ("armed robbers board a
tanker") is `security`, and water in a ship's hold is an `accident`.
Keyword rules stay keyword rules: some tags will still be wrong.
"""

import re

from .model import DISRUPTION_TAGS, ordered_tags
from .sinking import is_sinking
from .symbols import FIGURATIVE, ON_BOARD_FLOODING, hazard_of, is_piracy, unhyphened, without_past

# tag -> words and phrases, lower case; a trailing "*" lets the word go on
# ("flood*" matches floods, flooding, flooded).
WORDS: dict[str, tuple[str, ...]] = {
    "strike": (
        "walkout", "walkouts", "walk out", "walks out", "walked out", "walk-out", "industrial action",
        "work stoppage", "stoppage", "stoppages", "lockout", "lock-out", "locked out", "picket*",
        "go-slow", "work-to-rule", "strikers", "labour dispute", "labor dispute", "down tools",
        "downed tools",
    ),
    "closure": (
        "closed", "closure", "closures", "closes", "closing", "shut", "shuts", "shutdown", "shut down",
        "suspended", "suspends", "suspension", "suspend", "halted", "halts", "halt", "blocked",
        "blocks", "blockade*", "blockage", "standstill", "paralysed", "paralyzed", "out of action",
        "force majeure", "ground stop", "grounded",
    ),
    "port": (
        "port", "ports", "terminal", "terminals", "harbour", "harbor", "harbours", "harbors", "berth",
        "berths", "quay", "quays", "dock", "docks", "dockers", "dockworkers", "dock workers",
        "longshore*", "stevedor*", "wharf", "anchorage", "cranes", "crane", "congestion", "congested",
    ),
    "chokepoint": (
        "canal", "canals", "strait", "straits", "suez", "hormuz", "bab el-mandeb", "bab al-mandab",
        "malacca", "bosporus", "bosphorus", "dardanelles", "cape of good hope", "chokepoint*",
        "choke point", "choke points", "transits", "transit slots",
    ),
    "weather": (
        "storm", "storms", "hurricane*", "typhoon*", "cyclone*", "flood*", "earthquake*", "quake*",
        "tsunami*", "volcano*", "volcanic", "eruption*", "fog", "gale", "gales", "blizzard*",
        "snowstorm*", "heatwave*", "drought*", "wildfire*", "low water", "ice storm", "ice jam",
        "pack ice", "iceberg*", "monsoon*", "tornado*", "landslide*", "heavy weather", "rough seas",
    ),
    "security": (
        "attack", "attacks", "attacked", "missile*", "drone", "drones", "houthi*", "piracy", "pirate*",
        "hijack*", "seized", "seizes", "seizure", "seizures", "boarding", "boarded", "war",
        "sanction*", "naval mine", "naval mines", "mines", "limpet", "shadow fleet", "dark fleet",
        "conflict", "ceasefire", "hostage*", "gunmen", "armed robbery", "armed men", "armed attack",
        "detained", "detains", "blockade*",
        "embargo*", "airstrike*", "air strike", "air strikes", "bomb*", "torpedo*", "sabotage*",
        "jamming", "spoofing", "smuggl*", "stowaway*", "robbery",
    ),
    "accident": (
        "collision*", "collide", "collides", "collided", "grounding", "groundings", "aground",
        "fire", "fires", "blaze", "explosion*", "explodes", "exploded", "sinks", "sank", "sunk",
        "sinking", "capsize*", "spill", "spills", "crash", "crashes", "crashed", "derail*",
        "overboard", "casualty", "casualties", "rescue", "rescued", "rescues", "missing", "dead",
        "killed", "dies", "died", "adrift", "drifting", "allision", "wreck", "wrecked",
        "salvage", "abandon ship", "abandoned", "leak", "leaks", "injured", "stranded", "distress",
    ),
    "oil": (
        "oil", "crude", "brent", "wti", "opec", "opec+", "lng", "lpg", "fuel", "fuels", "bunker",
        "bunkers", "bunkering", "diesel", "gasoline", "petrol", "refinery", "refineries", "refining",
        "pipeline", "pipelines", "natural gas", "gas carrier*", "gas tanker*", "gas field*",
        "gas prices", "petroleum", "barrel", "barrels", "jet fuel", "kerosene",
        "naphtha", "vlcc", "vlccs",
    ),
    "trade": (
        "rate", "rates", "tariff*", "trade", "index", "spot rate*", "spot market*", "surcharge*",
        "container charge*", "handling charge*", "port charges", "charges", "demurrage", "levy", "levies",
        "customs", "exports",
        "imports", "export", "import", "blank sailing", "blank sailings", "capacity", "market",
        "markets", "demand", "duties", "duty", "quota*", "trade war", "trade deal", "freight rates",
        "prices", "pricing", "earnings", "profit", "profits", "throughput",
    ),
    "air": (
        "air cargo", "air freight", "airfreight", "freighter", "freighters", "airline", "airlines",
        "airport", "airports", "cargo flight", "cargo flights", "aircraft", "airways", "belly",
        "aviation", "boeing", "airbus", "flights", "flight", "runway", "airlift",
    ),
}

# Phrases that hold a keyword and mean something else; taken out of a
# headline before the words above are looked for.
_NOT_WHAT_IT_SEEMS = re.compile(
    r"\b(trade|price|rate|tariff|bidding|fare|talent)\s+wars?\b"
    r"|\bcollision[\s-]+(avoidance|warning|detection|prevention)\b"
    r"|\b(avoid|avoids|avoiding|prevent|prevents|preventing)\s+collisions?\b"
    r"|\b(takes?|took|taking|in)\s+charge\b|\b(criminal|faces?|facing|fraud|bribery|drops?|denies)\s+charges\b"
    r"|\bcharges\s+(against|dropped|filed)\b"
    r"|\bfire[\s-]+(safety|fighting|protection|suppression|detection|drill|drills)\b"
    r"|\b(under|came\s+under|comes\s+under|draws|drew)\s+fire\b|\bfires?\s+up\b"
    r"|\baircraft\s+carriers?\b",
    re.IGNORECASE)
_BOMB_CYCLONE = re.compile(r"\bbomb\s+(cyclones?)\b", re.IGNORECASE)
# A threat to attack or to close something is a security story although no
# word of the list stands in it.
_THREAT = re.compile(
    r"\bthreat(s|ens|en|ened|ening)?\s+(to\s+)?(attack|strike|hit|target|bomb|sink|mine|seize|close|block)\b"
    r"|\bthreatens?\s+(\w+\s+){0,5}(ports?|terminals?|pipelines?|ships|shipping|tankers?|vessels?|"
    r"strait|canal)\b",
    re.IGNORECASE)
# "Houthi-Saudi strikes", "Israel-Iran strikes": two names joined, then strikes.
_BETWEEN_TWO = re.compile(r"\b[A-Z][a-z]+-[A-Z][a-z]+\s+strikes?\b")
# What makes a security or accident story a WARNING (2) and not a notice (1):
# something has happened to a ship, a port or a passage.
_HARD = re.compile(
    r"\b(attack(s|ed)?|hijack\w*|seiz(ed|es|ure)|missile\s+(attacks?|strikes?)|drone\s+strikes?|airstrikes?|air\s+strikes?|"
    r"explosions?|explode[sd]?|blasts?|s[ai]nks?|sunk|sinking|capsiz\w*|aground|grounding|collisions?|"
    r"collide[sd]?|torpedo\w*|mines?|hit\s+by|struck\s+by|blockade\w*|ablaze|on\s+fire)\b"
    r"|\b(ships?|vessels?|tankers?|carriers?|bulkers?|freighters?)\s+(hit|struck|damaged)\b",
    re.IGNORECASE)

# "Four vessels hit", "tanker damaged": something happened to a ship,
# whatever did it. An accident unless the headline speaks of weapons.
_SHIPS_HIT = re.compile(r"(?i:(ships?|vessels?|tankers?|carriers?|bulkers?|freighters?)) (hit|struck|damaged)(?![a-z])")

# "strike" itself. It is a labour strike only when the words around it say
# so; when they speak of weapons it is `security`; otherwise ("strikes a
# deal", "strikes a pier") the word gives no tag at all.
_STRIKE = re.compile(r"\bstrik(e|es|ing)\b", re.IGNORECASE)
_WEAPON = re.compile(
    r"\b(drone|drones|missile|missiles|air|military|rocket|naval|israeli|israel|us|u\.s\.|russian|russia|"
    r"ukrainian|ukraine|iranian|iran|houthi|houthis|saudi|yemeni|syrian|turkish|chinese|pakistani|"
    r"indian|retaliatory|pre-emptive|preemptive|artillery|bomb|"
    r"bombing|nuclear|forces|jets|warplanes|troops|navy|army|centcom|coalition)\s+strik(e|es|ing)\b"
    r"|\bstrik(e|es|ing)\s+(on|against|kill|kills|killed|target|targets|targeted|damage|damages)\b"
    r"|\bstrik(e|es)\b[^.;:]{0,40}\b(kills?|killed)\b",
    re.IGNORECASE)
_LABOUR = re.compile(
    r"\b(on|workers|workers'|dockers|dockworkers|union|unions|labor|labour|port|ports|rail|railway|"
    r"truckers|drivers|pilots|crew|crews|seafarers|staff|general|wildcat|customs|longshore|"
    r"longshoremen|ila|ilwu|terminal|nationwide|national|planned|looming|ongoing|indefinite|"
    r"\w+-(day|hour|week)|day|hour|week)\s+strik(e|es|ing)\b"
    r"|\bstrik(e|es)\s+(action|vote|votes|notice|threat|ballot|mandate|deadline|ends|ended|looms|loom|"
    r"over|called|averted|begins|began|continues|halts|paralyses|paralyzes|shuts|closes|cripples|"
    r"disrupts|threatens|enters|at|by)\b"
    r"|\bstriking\s+(workers|dockers|dockworkers|staff|crews?|pilots|drivers|truckers|unions?)\b",
    re.IGNORECASE)


# A ship that hits something solid, or runs onto the bottom: an accident,
# whatever verb the headline uses.
_HITS_SOMETHING = re.compile(
    r"\b(strikes?|struck|striking|hits?|hitting|rams?|rammed|ramming|slams?\s+into|slammed\s+into|"
    r"crash(es|ed)?\s+into|ploughs?\s+into|plows?\s+into)\s+(into\s+)?((a|an|the|another|moored|anchored)\s+)*"
    r"(pier|piers|quay|quays|quayside|berth|jetty|jetties|wharf|bridge|bridges|crane|cranes|"
    r"breakwater|lock\s+gate|reef|buoy|seabed|sandbank|shoal|iceberg)\b"
    r"|\bgrounds\s+(during|off|in|near|on|at|outside|after)\b",
    re.IGNORECASE)
# "Closes" and "closing" that close no port: deals, gaps, years, books.
_NOT_A_CLOSURE = re.compile(
    r"\bclos(e|es|ed|ing)\s+(in\b|out\b|on\b|the\s+(gap|deal|book|books|year|quarter|loop|door)\b|"
    r"(its\s+|a\s+|the\s+|\$?[\w.]+\s+)?(\w+\s+)?(acquisition|deal|merger|sale|purchase|takeover|buyout|"
    r"financing|funding|round|transaction|offering|order|orders|contract|gap)\b|"
    r"(19|20)\d\d\b|higher\b|lower\b|up\b|down\b|flat\b|at\s+\$)",
    re.IGNORECASE)


def _pattern(words) -> re.Pattern:
    parts = []
    for word in sorted(words, key=len, reverse=True):
        if word.endswith("*"):
            parts.append(re.escape(word[:-1]).replace(r"\ ", r"\s+") + r"\w*")
        else:
            parts.append(re.escape(word).replace(r"\ ", r"\s+"))
    return re.compile(r"(?<![\w-])(?:" + "|".join(parts) + r")(?![\w-])", re.IGNORECASE)


_PATTERNS = {tag: _pattern(words) for tag, words in WORDS.items()}


def tags_of(title: str) -> list[str]:
    """The tags of a headline, in the fixed order; ["other"] when nothing fits."""
    if not isinstance(title, str):
        return ["other"]
    # The traps of the symbols too ("tsunami of orders", "fire sale", "software piracy"; symbols.py), with
    # "Typhoon-hit" read as two words and the hazards of the past ("ten years after the tsunami") left out.
    seen = without_past(FIGURATIVE.sub(" ", _NOT_WHAT_IT_SEEMS.sub(" ", unhyphened(title))))
    # A "bomb cyclone" is a winter storm, not a bomb.
    seen = _BOMB_CYCLONE.sub(r"\1", seen)
    found = {tag for tag, pattern in _PATTERNS.items() if pattern.search(seen)}
    # A hazard the symbols find is weather and hazards too ("Etna erupts": "erupts" is no weather word here).
    if hazard_of(title) is not None:
        found.add("weather")
    # Piracy is a security story ("armed robbers board tanker"), and water in a ship's hold an accident.
    if is_piracy(title):
        found.add("security")
    if ON_BOARD_FLOODING.search(title):
        found.add("accident")
    # (A storm or a walkout that "threatens ports" is a weather or a strike story.)
    if _BETWEEN_TWO.search(title) or (_THREAT.search(title) and not {"weather", "strike"} & found
                                      and not _LABOUR.search(title)):
        found.add("security")
    if "closure" in found and not _PATTERNS["closure"].search(_NOT_A_CLOSURE.sub(" ", title)):
        found.discard("closure")
    if _STRIKE.search(title):
        if _WEAPON.search(title):
            found.add("security")
        elif _LABOUR.search(title):
            found.add("strike")
    if (_HITS_SOMETHING.search(title) or _SHIPS_HIT.search(title)) and "security" not in found:
        found.add("accident")
    if is_sinking(title):
        # A ship sinking (sinking.py): an accident too, unless it was an attack.
        found.add("sinking")
        if "security" not in found:
            found.add("accident")
    return ordered_tags(found)


def press_severity(tags, title: str = "") -> int:
    """A press story is information (0) unless it is a disruption. A
    disruption is a notice (1); it is a warning (2) when it is a strike or a
    closure, or when its headline says that something has happened (an
    attack, a hijacking, an explosion, a sinking, a grounding ...). Never
    severe (3): that is kept for what an official service or the counts say.
    A sinking is always a warning."""
    if "sinking" in tags:
        return 2
    if not DISRUPTION_TAGS.intersection(tags):
        return 0
    if {"strike", "closure"}.intersection(tags):
        return 2
    if {"security", "accident"}.intersection(tags) and isinstance(title, str) \
            and _HARD.search(_NOT_WHAT_IT_SEEMS.sub(" ", title)):
        return 2
    return 1
