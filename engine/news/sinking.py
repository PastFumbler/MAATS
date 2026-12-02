"""Is a headline about a ship sinking, and which ship does it name?
(docs/ARCHITECTURE.md, "Sinking ships".)

    is_sinking("Bulk carrier sinks off Malta, crew rescued")      -> True
    is_sinking("Sinking freight rates squeeze owners")            -> False
    ship_names("Cargo ship 'Silver Testwave' taking on water")   -> ["Silver Testwave"]

Plain word rules, whole words, nothing learned. A match needs BOTH a sinking
phrase ("sinks", "capsized", "taking on water", "abandon ship" ...) AND a
vessel (a word such as ship, tanker, ferry, crew, or a ship's name) in the
same headline or sentence, and no word of money, plans or moods right beside
the phrase ("sinks 10 %", "sinking fund", "capsized plans", "stocks sank",
"crew morale sinking", "sinks into the red", "sank the box office"), no year
gone by ("sank in 1912"), and not "abandoned ship" naming a hulk ("an
abandoned ship becomes a museum"). "Overturned" and "submerged" count only
right after a vessel word ("boat overturns"). In an official text, a
sentence about a wreck ("DANGEROUS WRECK, VESSEL SUNK IN ...") is no sinking
now. "Sink" and "founder" alone are not in the list (threats, firms), nor is
"ran aground" alone (an accident, not a sinking; "ran aground and is
breaking up" is). Keyword rules stay keyword rules: now and then a headline
will be tagged wrongly (tests/engine/test_sinking.py measures it on a set of
made-up headlines).
"""

import re
import time

# The phrases. "going down", "went down" and "goes down" are only a sinking
# right after a vessel word (see _GOING_DOWN).
_PHRASES = (
    r"sinks|sank|sunk|sinking"
    r"|capsizes|capsized|capsizing"
    r"|foundered|foundering"
    r"|taking\s+on\s+water|takes\s+on\s+water|took\s+on\s+water|taking\s+water"
    r"|listing\s+(?:heavily|badly|dangerously)|heavy\s+list|severe\s+list"
    r"|abandon\s+ship|abandons\s+ship|abandoned\s+ship"
    r"|crews?\s+(?:abandon|abandons|abandoned)\s+(?:the\s+)?(?:vessel|ship)"
    r"|abandoned\s+the\s+vessel"
    # "aground and breaking up", "ran aground and is breaking up", "aground, breaking up"
    r"|aground(?:\s*,\s*|\s+and\s+)(?:(?:is|was|now|already)\s+){0,2}breaking\s+up"
    r"|breaking\s+up\s+after\s+grounding"
    r"|broke\s+in\s+two|breaks\s+in\s+two|broken\s+in\s+two"
    r"|lost\s+with\s+all\s+hands"
)
_PHRASE = re.compile(r"(?<![\w-])(?:" + _PHRASES + r")(?![\w-])", re.IGNORECASE)

# The vessel words (plurals too).
VESSEL_WORDS = (
    "ship", "ships", "vessel", "vessels", "boat", "boats", "tanker", "tankers", "bulk carrier",
    "bulk carriers", "bulker", "bulkers", "freighter", "freighters", "cargo ship", "cargo ships",
    "container ship", "container ships", "containership", "containerships", "boxship", "boxships",
    "ferry", "ferries", "tug", "tugs", "tugboat", "tugboats", "trawler", "trawlers",
    "fishing vessel", "fishing boat", "barge", "barges", "dredger", "dredgers", "yacht", "yachts",
    "dhow", "dhows", "ro-ro", "coaster", "coasters", "crew", "crews", "sailors", "seafarers",
)
_VESSEL_ALTERNATIVES = "|".join(re.escape(word).replace(r"\ ", r"\s+")
                                for word in sorted(VESSEL_WORDS, key=len, reverse=True))
_VESSEL = re.compile(r"(?<![\w-])(?:" + _VESSEL_ALTERNATIVES + r")(?![\w-])", re.IGNORECASE)
_GOING_DOWN = re.compile(r"(?<![\w-])(?:" + _VESSEL_ALTERNATIVES + r")\s+(?:is\s+|has\s+)?"
                         r"(?:going|went|goes|gone)\s+down(?![\w-])", re.IGNORECASE)
# Words that are a sinking only right after a vessel word: "boat overturns",
# "ferry partially submerged" ("court overturned the ban on ferries" is not).
_RIGHT_AFTER_VESSEL = re.compile(
    r"(?<![\w-])(?:" + _VESSEL_ALTERNATIVES + r")\s+(?:has\s+|had\s+|was\s+|is\s+)?"
    r"(?:overturns|overturned|overturning|(?:(?:partially|partly|half)[\s-]+)?submerged)(?![\w-])",
    re.IGNORECASE)

# Money, plans and moods: such a word within four words after the phrase (or
# two words before it) means the phrase is about prices, firms or hopes.
MONEY_WORDS = frozenset((
    "value", "values", "price", "prices", "rate", "rates", "share", "shares", "stock", "stocks",
    "deal", "deals", "plan", "plans", "hopes", "talks", "bid", "bids", "profit", "profits", "earnings",
    "demand", "market", "markets", "index", "fund", "funds", "cost", "costs", "revenue", "revenues",
    "sales", "valuation", "investors",
    # REVIEWED: made-up traps that were tagged ("crew morale sinking", "ship orders capsized
    # by tariffs", "boat show attendance sank", "crew sinks rivals", "sinks negotiations").
    "morale", "orders", "attendance", "rivals", "negotiations", "confidence", "spirits", "fortunes",
    "ratings", "debt", "debts",
))
# Phrases after the phrase that say the same: "sinks into the red", "sinks to a
# record low", "sank the box office".
_MONEY_AFTER = re.compile(
    r"^\W*(?:\S+\s+){0,2}?(?:into\s+(?:the\s+)?(?:red|debt)|to\s+(?:an?\s+|the\s+)?(?:new\s+|record\s+|"
    r"all-time\s+|[\w-]+-year\s+)?lows?\b|(?:the\s+)?box[\s-]+office)", re.IGNORECASE)
_WORDS = re.compile(r"[A-Za-z0-9%][\w%.'-]*")
_PERCENT = re.compile(r"\d\s*%|%|\bper\s*cent\b|\bpercent\b", re.IGNORECASE)
# A threat is not a sinking ("vows to see ships sunk"): a threat word before the phrase.
_THREAT = re.compile(r"\b(?:threat\w*|vows?|vowed|pledges?|warns?\s+it\s+will)\b", re.IGNORECASE)
# History is not a sinking now: "the ship that sank in 1912", "the 1998 sinking".
_YEAR_AFTER = re.compile(r"^\W*(?:\S+\s+){0,2}?(?:in|during|back\s+in)\s+((?:1[6-9]|20)\d\d)\b", re.IGNORECASE)
_YEAR_BEFORE = re.compile(r"\b(?:the|a|its|of)\s+((?:1[6-9]|20)\d\d)\W*$", re.IGNORECASE)
# "an abandoned ship becomes a tourist attraction": "abandoned ship" as a name for a hulk.
_ABANDONED_SHIP = re.compile(r"abandoned\s+ship", re.IGNORECASE)
_HULK_BEFORE = re.compile(r"\b(?:an?|the|this|that|ghost|old|derelict|rusting|rusty|famous|historic)\s*$",
                          re.IGNORECASE)
_HULK_AFTER = re.compile(r"^\s*(?:becomes?|becoming|drifts?|drifting|drifted|washes|washed|rusting|rusts|found|"
                         r"turned|turns|attracts|sits|lies|draws|haunts?|museum|tours?)\b", re.IGNORECASE)
_GHOST_SHIP = re.compile(r"\bghost\s+ships?\b", re.IGNORECASE)
# An official notice of a wreck that has long been there (NGA: "DANGEROUS
# WRECK, VESSEL SUNK IN ...", "DEPTH OVER WRECK ...") is no sinking now.
_STANDING_WRECK = re.compile(r"\b(?:wrecks?|depth\s+over|marked\s+by)\b", re.IGNORECASE)


def _past_year(year: str) -> bool:
    return int(year) < time.gmtime().tm_year


def _clear_of_money(text: str, start: int, end: int) -> bool:
    after = text[end:]
    after_words = _WORDS.findall(after)[:4]
    if any(word.lower().strip(".'") in MONEY_WORDS for word in after_words):
        return False
    # "10 %" or "per cent" within the four words after
    stretch = " ".join(after_words)
    if _PERCENT.search(stretch) or re.match(r"\s*(?:\S+\s+){0,3}%", after):
        return False
    if _MONEY_AFTER.match(after):
        return False
    before_words = _WORDS.findall(text[:start])[-2:]
    if any(word.lower().strip(".'") in MONEY_WORDS for word in before_words):
        return False
    return True


def _now_not_history(text: str, start: int, end: int) -> bool:
    """Not "sank in 1912" nor "the 1998 sinking"."""
    after = _YEAR_AFTER.match(text[end:])
    if after and _past_year(after.group(1)):
        return False
    before = _YEAR_BEFORE.search(text[:start])
    return not (before and _past_year(before.group(1)))


def _a_hulk(text: str, start: int, end: int) -> bool:
    """"Abandoned ship" naming a hulk, not a crew abandoning ship."""
    if not _ABANDONED_SHIP.fullmatch(text[start:end]):
        return False
    return bool(_GHOST_SHIP.search(text) or _HULK_BEFORE.search(text[:start]) or _HULK_AFTER.match(text[end:]))


def _one(text: str, official: bool = False) -> bool:
    """One headline, or one sentence of an official text. For an official
    one, a sentence about a wreck is no sinking now (REVIEWED: NGA notices of
    standing wrecks became sinking banners)."""
    if official and _STANDING_WRECK.search(text):
        return False
    if not _THREAT.search(text) and (_GOING_DOWN.search(text) or _RIGHT_AFTER_VESSEL.search(text)):
        return True
    has_vessel = bool(_VESSEL.search(text)) or bool(ship_names(text))
    if not has_vessel:
        return False
    for match in _PHRASE.finditer(text):
        if _THREAT.search(text[:match.start()]):
            continue
        if _a_hulk(text, match.start(), match.end()):
            continue
        if (_clear_of_money(text, match.start(), match.end())
                and _now_not_history(text, match.start(), match.end())):
            return True
    return False


_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")


def is_sinking(title, text=None, official: bool = False) -> bool:
    """Is this about a ship sinking? The title, and (for an official item,
    `official`) each sentence of the first 500 characters of its text."""
    if isinstance(title, str) and _one(title[:400], official):
        return True
    if isinstance(text, str) and text:
        return any(_one(sentence, official) for sentence in _SENTENCE_END.split(text[:500]) if sentence)
    return False


# ------------------------------------------------------- a ship's name in it

_QUOTES_OPEN = "'\"‘“"
_QUOTES_CLOSE = "'\"’”"
# A quoted name of one to four words, the first written with a capital.
_QUOTED = re.compile(
    r"(?:^|(?<=[\s(\[,:;]))[" + _QUOTES_OPEN + r"]"
    r"([A-Z0-9][\w.'&-]*(?:\s+[\w.'&-]+){0,3})"
    r"[" + _QUOTES_CLOSE + r"](?![A-Za-z])")
# MV, MT ... followed by one to four words written with a capital or in capitals.
_PREFIXED = re.compile(
    r"(?<![\w/])(?:MV|MT|MS|M/V|M/T|SS|FV|RV)\.?\s+"
    r"((?:[A-Z0-9][\w.'&-]*)(?:\s+(?!(?:In|Off|Near|At|On|As|After|And|With|For|To|From|Is|Has)\b)"
    r"[A-Z0-9][\w.'&-]*){0,3})")
# A vessel word followed by one to three words written with a capital.
_AFTER_VESSEL = re.compile(
    r"(?<![\w-])(?:" + _VESSEL_ALTERNATIVES + r")\s+"
    r"((?:[A-Z][\w.'&-]*)(?:\s+[A-Z][\w.'&-]*){0,2})")
# Two to four words in capitals.
_CAPITALS = re.compile(r"(?<![\w-])((?:[A-Z][A-Z0-9.'&-]*)(?:\s+[A-Z][A-Z0-9.'&-]*){1,3})(?![\w-])")
# Words that end a name or cannot be one.
_STOP = frozenset((
    "in", "off", "near", "at", "on", "as", "after", "and", "with", "for", "to", "from", "is", "has",
    "was", "the", "a", "an", "of", "by", "into", "amid", "while", "but", "says", "said", "crew",
    "sinks", "sank", "sunk", "sinking", "capsizes", "capsized", "capsizing", "foundered",
    "foundering", "taking", "takes", "took", "listing", "abandon", "abandons", "abandoned",
    "aground", "breaking", "broke", "breaks", "broken", "goes", "went", "going", "rescued",
    "rescue", "missing", "fire", "hit", "struck", "collides", "collision", "explosion", "seized",
    "attacked", "attack", "carrier", "ship", "vessel", "tanker", "ferry", "boat",
))
# Capitals that are never a ship's name (bodies, units, acronyms of the trade).
_NOT_NAMES = frozenset((
    "US", "UK", "EU", "UN", "IMO", "NATO", "USA", "UAE", "LNG", "LPG", "VLCC", "ULCC", "TEU", "TEUS",
    "AIS", "MSC", "CMA", "CGM", "BIMCO", "OPEC", "P&I", "MARAD", "MAIB", "NTSB", "USCG", "IMB",
))


def _trimmed(words: list[str]) -> list[str]:
    kept = []
    for word in words:
        if word.lower().strip(".,'") in _STOP:
            break
        kept.append(word.strip(",;:"))
    return kept


def _title_case(text: str) -> bool:
    """Is every longer word written with a capital ("Ferry Sinks Off Crete")?"""
    longer = [word for word in re.findall(r"[A-Za-z][\w'-]*", text) if len(word) >= 4]
    return bool(longer) and all(word[0].isupper() for word in longer)


def ship_names(headline) -> list[str]:
    """The ships' names a headline holds, as written, first seen first:
    a quoted name; MV/MT/MS/M/V/M/T/SS/FV/RV and a name; a vessel word and a
    name ("tanker Northern Tester", only in a headline that is not written
    with a capital on every word); or two to four words in capitals in a
    headline that is not all capitals ("SILVER TESTWAVE")."""
    if not isinstance(headline, str):
        return []
    text = headline[:400]
    found: list[str] = []

    def add(name: str) -> None:
        name = name.strip(" .,;:'\"")
        if name and name.upper() not in _NOT_NAMES and name not in found:
            found.append(name)

    for match in _QUOTED.finditer(text):
        add(match.group(1))
    for match in _PREFIXED.finditer(text):
        add(" ".join(_trimmed(match.group(1).split())))
    if not _title_case(text):
        for match in _AFTER_VESSEL.finditer(text):
            add(" ".join(_trimmed(match.group(1).split())))
    letters = [c for c in text if c.isalpha()]
    if letters and not all(c.isupper() for c in letters):
        for match in _CAPITALS.finditer(text):
            if match.start() == 0 and text[match.end():].lstrip().startswith(":"):
                continue                # "BREAKING NEWS: ship sinks": a label, not a name
            words = match.group(1).split()
            if any(len(word.strip(".'&-")) >= 4 for word in words) and not all(
                    word in _NOT_NAMES for word in words):
                add(match.group(1))
    return found
