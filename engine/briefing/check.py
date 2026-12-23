"""The World briefing's checker and its choice of model (docs/ARCHITECTURE.md, "World briefing (part 1)" and
"(part 2)").

    name, problem = choose_for_briefing(models, client.cloud, chosen)
    checked = check(raw, facts)         # facts mode: what of the model's choice and order may be shown
    written = check_written(raw, facts) # written mode: every sentence checked against the facts it cites

The model's answer is untrusted. Every fact it cites must exist (an unknown,
malformed or repeated citation is dropped and recorded); the app shows the
facts' own sentences, never numbers of the model's. A theme title, and the
lead sentence, may hold no digit, no number word that is not in the facts
they cite, and no name that is not there either; the lead may not say
"today" about a fact that is not from today. A failed title is replaced by
a plain heading of the app's; a failed lead is dropped (the window shows a
plain one). When nothing usable is left, or more than a third of the
citations were wrong, the whole answer is discarded and the plain fact
sheet is shown.
"""

import json
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, InvalidOperation

from ..news.tldr.ollama import choose, cloud_name
from .facts import clean
from .prompt import ANSWER_MOST, SENTENCE_CHARS

THEMES_MOST = 5
THEME_FACTS_MOST = 12
LEAD_FACTS_MOST = 6
DROPPED_MOST = 50
FACT_ID = re.compile(r"^F\d{2}$")
WORD = re.compile(r"[^\W_]+(?:['’-][^\W_]+)*")
DIGIT = re.compile(r"\d")

NUMBER_WORDS = frozenset((
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
    "twenty", "thirty", "forty", "fifty", "hundred", "hundreds", "thousand", "thousands", "million", "millions",
    "billion", "dozen", "dozens", "half", "percent"))
COMMON_CAPS = frozenset((
    "A", "An", "The", "This", "These", "That", "Those", "There", "Here", "It", "Its", "In", "On", "At", "Of", "For",
    "From", "With", "And", "But", "Or", "As", "By", "Across", "Around", "Over", "Under", "After", "Before", "While",
    "Some", "Several", "Many", "Most", "Few", "More", "Less", "Other", "Others", "Prices", "Markets", "Shipping",
    "Ships", "Trade", "Travel", "Advice", "Official", "Alerts", "Hazards", "Outbreaks", "Weather", "Storms", "Oil",
    "Energy", "Fuel", "Currencies", "Your", "Favourites", "Meanwhile", "Also", "Elsewhere", "Overall", "Today",
    "Now", "Still", "No", "New", "Higher", "Lower", "Rising", "Falling", "Steady", "Calm", "Quiet", "Busy", "World",
    "Events"))
# The first word of a sentence, and any word of a title, is capitalised anyway: it passes when it is one of these
# everyday words (or in its facts, or in COMMON_CAPS). A name the model made up does not.
EVERYDAY = frozenset(word.lower() for word in COMMON_CAPS) | frozenset((
    "tensions", "tension", "conflict", "conflicts", "fighting", "war", "attacks", "attack", "unrest", "security",
    "storm", "earthquake", "earthquakes", "quake", "quakes", "floods", "flood", "flooding", "fires", "wildfires",
    "volcano", "volcanoes", "tornado", "tornadoes", "warnings", "warning", "disruption", "disruptions", "delays",
    "delay", "concerns", "concern", "risks", "risk", "health", "disease", "diseases", "outbreak", "alert",
    "market", "price", "currency", "dollar", "crude", "gas", "diesel", "jet", "shipping", "lanes", "lane",
    "traffic", "canal", "canals", "straits", "strait", "chokepoints", "chokepoint", "ports", "port", "airports",
    "flights", "aviation", "air", "sea", "seas", "maritime", "navigation", "global", "key", "major", "main",
    "severe", "serious", "heavy", "strong", "continued", "ongoing", "recent", "latest", "fresh", "slower", "slow",
    "faster", "fast", "mixed", "stable", "rise", "rises", "rose", "fall", "falls", "fell", "drop", "drops",
    "slump", "climb", "climbs", "growth", "watch", "updates", "update", "changes", "change", "levels", "level",
    "notices", "notice", "advisories", "advisory", "governments", "government", "favourite", "planes", "plane",
    "ship", "fleet", "your", "what", "where", "how", "why", "big", "small", "wide", "widespread", "regional",
    "local", "international", "natural", "public", "political", "economic", "economy", "news", "highlights",
    "summary", "overview", "picture", "situation", "status", "outlook", "front", "focus", "headlines", "day",
    "week", "yesterday", "watchlist", "safety", "danger", "dangers", "threat", "threats", "crisis", "crises",
    "emergency", "emergencies", "relief", "aid", "humanitarian", "volatility", "pressure", "costs", "cost",
    "supply", "supplies", "demand", "exchange", "rates", "rate", "figures", "figure", "numbers", "data", "facts",
    "only", "just", "all", "both", "each", "every", "few", "any", "its", "their", "despite", "amid", "following",
    "ahead", "behind", "near", "far", "east", "west", "north", "south", "eastern", "western", "northern",
    "southern", "central", "is", "are", "was", "were", "remain", "remains", "stay", "stays", "keep", "keeps",
    "travellers", "travelers", "people", "residents", "visitors", "authorities", "officials", "crews", "vessels",
    "tankers"))


@dataclass
class Checked:
    usable: bool
    lead: dict | None
    themes: list[dict] = field(default_factory=list)
    dropped: dict = field(default_factory=dict)
    retitled: int = 0


def choose_for_briefing(models: list[dict], cloud: frozenset, chosen: str) -> tuple[str | None, str | None]:
    """(model, None) or (None, "model-cloud" | "model-missing" | "no-model"). The TL;DR's own rule (Automatic:
    the smallest model of the usual families), so that Settings names the model used; a model that runs
    online is never used, even when chosen."""
    if chosen and (cloud_name(chosen) or chosen in cloud):
        return None, "model-cloud"
    return choose(models, chosen)


def _words(text: str) -> list[str]:
    return WORD.findall(text)


def _fact_words(cited) -> tuple[frozenset, frozenset]:
    words = set()
    for fact in cited:
        words.update(_words(fact.text))
        words.update(_words(fact.source))
    return frozenset(words), frozenset(word.lower() for word in words)


def _numbered(text: str, lower: frozenset) -> bool:
    """A digit, or a number word that its facts do not have."""
    if DIGIT.search(text):
        return True
    if "per cent" in " ".join(_words(text.lower())):
        return True
    return any(word.lower() in NUMBER_WORDS and word.lower() not in lower for word in _words(text))


def _known_word(word: str, exact: frozenset, lower: frozenset, first: bool) -> bool:
    if not word[0].isupper() or word in COMMON_CAPS or word in exact:
        return True
    if first:
        return word.lower() in lower or word.lower() in EVERYDAY
    return False


def _title_problem(title: str, cited) -> bool:
    exact, lower = _fact_words(cited)
    if not title or _numbered(title, lower) or favourite_problem(title, cited):
        return True
    return not all(_known_word(word, exact, lower, True) for word in _words(title))


def _lead_problem(text: str, cited) -> str | None:
    if not cited:
        return "no-facts"
    if not text:
        return "empty"
    exact, lower = _fact_words(cited)
    if _numbered(text, lower):
        return "number"
    words = _words(text)
    if not all(_known_word(word, exact, lower, index == 0) for index, word in enumerate(words)):
        return "unknown-word"
    if any(word.lower() == "today" for word in words) and any(fact.age_days >= 1 for fact in cited):
        return "today"
    if favourite_problem(text, cited):
        return "favourite-word"
    return None


def _unusable(why: str, dropped: dict | None = None) -> Checked:
    dropped = dropped or {"citations": [], "lead": None, "titles": 0}
    return Checked(False, None, [], {**dropped, "unusable": why}, 0)


def check(raw, facts) -> Checked:
    known = {fact.id: fact for fact in facts}
    dropped = {"citations": [], "lead": None, "titles": 0, "unusable": None}

    def drop(value, why: str) -> None:
        if len(dropped["citations"]) < DROPPED_MOST:
            dropped["citations"].append({"cited": str(value)[:8], "why": why})

    if not isinstance(raw, str) or len(raw) > ANSWER_MOST:
        return _unusable("not-json")
    try:
        answer = json.loads(raw)
    except ValueError:
        return _unusable("not-json")
    if not isinstance(answer, dict) or not isinstance(answer.get("lead"), dict) \
            or not isinstance(answer.get("themes"), list):
        return _unusable("wrong-shape")
    total = wrong = 0
    used: set[str] = set()
    themes = []
    for theme in answer["themes"][:THEMES_MOST]:
        if not isinstance(theme, dict):
            continue
        cited = theme.get("facts") if isinstance(theme.get("facts"), list) else []
        kept = []
        for value in cited:
            total += 1
            why = None
            if not isinstance(value, str) or not FACT_ID.match(value):
                why = "not-a-fact"
            elif value not in known:
                why = "unknown"
            elif value in used:
                why = "duplicate"
            elif len(kept) >= THEME_FACTS_MOST:
                why = "too-many"
            if why:
                wrong += why != "too-many"
                drop(value, why)
                continue
            used.add(value)
            kept.append(value)
        if kept:
            themes.append((theme.get("title"), kept))
    lead = answer["lead"]
    lead_cited = lead.get("facts") if isinstance(lead.get("facts"), list) else []
    lead_facts = []
    for value in lead_cited[:LEAD_FACTS_MOST * 2]:
        total += 1
        if isinstance(value, str) and value in known:
            if value not in lead_facts:
                lead_facts.append(value)
            continue
        wrong += 1
        drop(value, "unknown" if isinstance(value, str) and FACT_ID.match(value) else "not-a-fact")
    lead_facts = lead_facts[:LEAD_FACTS_MOST]
    if not themes:
        return _unusable("no-theme", dropped)
    if 3 * wrong > total:
        return _unusable("too-many-wrong", dropped)
    shown = []
    retitled = 0
    for title, kept in themes:
        title = clean(title, 60, end=False).rstrip(" .") if isinstance(title, str) else ""
        if _title_problem(title, [known[one] for one in kept]):
            title, retitled = None, retitled + 1
        shown.append({"title": title, "kind": known[kept[0]].kind, "facts": kept})
    dropped["titles"] = retitled
    text = clean(lead.get("text"), 300) if isinstance(lead.get("text"), str) else ""
    problem = _lead_problem(text, [known[one] for one in lead_facts])
    if problem:
        dropped["lead"] = problem
        checked_lead = None
    else:
        checked_lead = {"text": text, "facts": lead_facts}
    return Checked(True, checked_lead, shown, dropped, retitled)


# ------------------------------------------------------------ written mode (part 2)
#
# The model writes 1 to 3 short sentences per theme, each listing the facts it rests on. Every sentence is checked
# against ITS OWN cited facts, in this order (the first failure is its code):
#   no-facts      it cites no fact that exists
#   empty         nothing is left of it
#   too-long      over SENTENCE_CHARS characters or SENTENCE_WORDS_MOST words (never cut: cutting could change it)
#   number        a number (digits, written out, a percentage, a date, a time, a span of hours or days, a vague
#                 amount such as "halved") that is not in a cited fact
#   unknown-word  a capitalised word that is not in a cited fact nor an everyday word
#   time-word     "today", "now", "this morning"... about a fact older than the briefing's day; "yesterday"
#                 without a fact of the day before
#   cause-word    a word of cause, forecast or advice that no cited fact has
#   meaning-word  a word of direction (up or down), a negation, or a unit or currency that no cited fact has
#   favourite-word  "your" or "favourite" without a cited fact of a favourite (checked first, after too-long: a
#                 favourite is never written to a file, so no sentence may speak of one while citing other facts).
#                 Theme titles and the opening line follow the same rule, in both modes.
# A sentence that fails is replaced by its facts' own sentences (marked); more than a third failing sets the whole
# text aside for the order view.

SENTENCES_MOST = 3
SENTENCE_FACTS_MOST = 4             # the written schema's own maxItems
SENTENCE_WORDS_MOST = 40
LEAD_CHARS = 300
MARKER = re.compile(r"\s*[\[(]\s*F\d{2}(?:\s*(?:,|;|/|&|and)\s*F\d{2})*\s*[\])]|\bF\d{2}\b")
_MARKER_ID = re.compile(r"F\d{2}")

MONTHS = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "sept": 9,
          "oct": 10, "nov": 11, "dec": 12, "january": 1, "february": 2, "march": 3, "april": 4, "june": 6,
          "july": 7, "august": 8, "september": 9, "october": 10, "november": 11, "december": 12}
_MONTH = (r"(?:January|Jan|February|Feb|March|Mar|April|Apr|May|June|Jun|July|Jul|August|Aug|September|Sept|Sep|"
          r"October|Oct|November|Nov|December|Dec)")
SMALL = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
         "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
         "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19}
TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80,
        "ninety": 90}
SCALES = {"hundred": 100, "thousand": 10**3, "million": 10**6, "billion": 10**9, "trillion": 10**12}
SUFFIX_SCALES = {"k": 10**3, "m": 10**6, "mn": 10**6, "bn": 10**9, "tn": 10**12}
# Amounts in words that must themselves be in a cited fact.
VAGUE_NUMBER_WORDS = frozenset((
    "half", "halved", "halves", "quarter", "quarters", "third", "thirds", "fifth", "fifths", "dozen", "dozens",
    "double", "doubled", "doubles", "twice", "triple", "tripled", "treble", "trebled", "hundreds", "thousands",
    "millions", "billions", "percent"))
ONE_NOT_BEFORE = frozenset(("no", "any", "every", "each", "some", "which", "this", "that", "the", "another"))
ONE_NOT_AFTER = frozenset(("of", "another"))
YEAR_BEFORE = frozenset(("in", "since", "until", "during", "of"))

TIME_WORDS = ("today", "tonight", "now", "currently", "at present", "presently", "right now", "at the moment",
              "this morning", "this afternoon", "this evening", "so far today", "so far", "overnight",
              "this week", "as of")
CAUSE_WORDS = ("because", "due to", "owing to", "as a result", "result of", "resulted in", "resulting in", "caused",
               "causing", "causes", "led to", "leading to", "leads to", "thanks to", "driven by", "fuelled by",
               "fueled by", "triggered", "sparked", "amid", "prompted", "forced", "in response to", "linked to",
               "therefore", "hence")
FORECAST_WORDS = ("will", "won't", "would", "could", "may", "might", "expected", "expects", "expect", "likely",
                  "unlikely", "forecast", "forecasts", "forecasted", "predicted", "predicts", "set to", "poised to",
                  "soon", "tomorrow", "next week", "next month", "going to")
ADVICE_WORDS = ("should", "shouldn't", "must", "need to", "needs to", "advised", "advise", "advises", "recommend",
                "recommended", "recommends", "avoid", "consider", "ought", "urge", "urges", "urged")
# Travel advice IS advice: with a travel-advice fact cited, these say what the fact says.
ADVISORY_ADVICE = frozenset(("advise", "advises", "advised"))
# A sentence's word of one of these groups needs a word of the SAME group in a cited fact.
MEANING_GROUPS = {
    "up": ("up", "rose", "rise", "rises", "rising", "risen", "higher", "increase", "increased", "increases",
           "climb", "climbed", "climbs", "gain", "gained", "gains", "jumped", "jump", "surged", "soared", "grew",
           "above"),
    "down": ("down", "fell", "fall", "falls", "falling", "fallen", "dropped", "drop", "drops", "lower",
             "decrease", "decreased", "declined", "decline", "declines", "eased", "slipped", "slid", "sank",
             "below", "plunged", "tumbled"),
    "not": ("not", "no", "never", "none", "without", "n't", "nothing", "nobody"),
    "dollar": ("$", "dollar", "dollars", "usd"),
    "euro": ("€", "euro", "euros", "eur"),
    "pound": ("£", "pound", "pounds", "gbp", "sterling"),
    "yen": ("¥", "yen", "jpy"),
    "yuan": ("yuan", "cny", "renminbi"),
    "barrel": ("barrel", "barrels", "bbl"),
    "gallon": ("gallon", "gallons"),
    "km": ("km", "kilometre", "kilometres", "kilometer", "kilometers"),
    "mile": ("mile", "miles"),
    "knot": ("knot", "knots"),
}
WRITTEN_CAPS = COMMON_CAPS | frozenset(("However", "Separately", "Further", "Together", "Both", "Neither", "Either"))

_SPACES = re.compile(r"\s+")
_PUNCT_SPACE = re.compile(r"\s+([.,;:!?])")
_FOLD = str.maketrans({"\u2212": "-", "\u2013": "-", "\u2014": "-", "\u00a0": " ", "\u2009": " ", "\u202f": " ",
                       "\u2019": "'", "\u2018": "'"})
_ISO = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")
_DAY_MONTH = re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH})\b\.?(?:,?\s+(\d{{4}})\b)?")
_MONTH_DAY = re.compile(rf"\b({_MONTH})\b\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?:,?\s+(\d{{4}})\b)?")
_MONTH_YEAR = re.compile(rf"\b({_MONTH})\b\.?,?\s+(\d{{4}})\b")
_CLOCK = re.compile(r"\b([01]?\d|2[0-3]):([0-5]\d)\b")
_AM_PM = re.compile(r"\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)", re.IGNORECASE)
_NUMBER = re.compile(r"(?<![^\W\d_])(?<!\d)(\d{1,3}(?:,\d{3})+(?!\d)|\d+)(\.\d+)?")
_AFTER_NUMBER = re.compile(
    r"(?P<suffix>k|mn|m|bn|tn)?(?:st|nd|rd|th)?\b"
    r"(?:\s+(?P<scale>hundred|thousand|million|billion|trillion)\b)?"
    r"(?:(?P<pct>\s*%|\s*percent\b|\s+per\s+cent\b|\s*pc\b)|(?P<pp>\s+percentage\s+points?\b)"
    r"|[\s-]+(?P<span>hours?|days?)\b)?", re.IGNORECASE)
_TOKEN = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)*|%")


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text or "").translate(_FOLD)


def markers(text: str) -> tuple[str, list[str]]:
    """(the text without its fact markers, spaces folded; the fact ids the markers named, in order)."""
    found: list[str] = []
    for match in MARKER.finditer(text or ""):
        for one in _MARKER_ID.findall(match.group(0)):
            if one not in found:
                found.append(one)
    bare = MARKER.sub(" ", text or "")
    bare = _PUNCT_SPACE.sub(r"\1", _SPACES.sub(" ", bare)).strip()
    return bare, found


def _canon(value: Decimal) -> str:
    return format(abs(value).normalize(), "f")


def _iso_of(year: int, month: int, day: int) -> str | None:
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _blank(work: str, start: int, end: int) -> str:
    return work[:start] + " " * (end - start) + work[end:]


def _dates(work: str, found: set) -> str:
    for match in list(_ISO.finditer(work)):
        iso = _iso_of(int(match.group(1)), int(match.group(2)), int(match.group(3)))
        found.add(("d", iso) if iso else ("bad", match.group(0)))
        work = _blank(work, match.start(), match.end())
    for pattern, day_at, month_at in ((_DAY_MONTH, 1, 2), (_MONTH_DAY, 2, 1)):
        for match in list(pattern.finditer(work)):
            day, month = int(match.group(day_at)), MONTHS[match.group(month_at).lower()]
            year = match.group(3)
            if year:
                iso = _iso_of(int(year), month, day)
                found.add(("d", iso) if iso else ("bad", match.group(0)))
            else:
                found.add(("dm", f"{month:02d}-{day:02d}") if _iso_of(2024, month, day) else ("bad", match.group(0)))
            work = _blank(work, match.start(), match.end())
    for match in list(_MONTH_YEAR.finditer(work)):
        found.add(("my", f"{int(match.group(2)):04d}-{MONTHS[match.group(1).lower()]:02d}"))
        work = _blank(work, match.start(), match.end())
    for match in list(_CLOCK.finditer(work)):
        found.add(("t", f"{int(match.group(1)):02d}:{match.group(2)}"))
        work = _blank(work, match.start(), match.end())
    for match in list(_AM_PM.finditer(work)):
        found.add(("t", f"{int(match.group(1))}{'am' if match.group(2).lower().startswith('a') else 'pm'}"))
        work = _blank(work, match.start(), match.end())
    return work


_WORD_BEFORE = re.compile(r"([^\W\d_]+)\s+$")


def _year(work: str, match: re.Match, whole: str) -> bool:
    """A year: four digits from 1900 to 2100 after "in", "since", "until", "during" or "of"."""
    if len(whole) != 4 or match.group(2) or not 1900 <= int(whole) <= 2100:
        return False
    before = _WORD_BEFORE.search(work, 0, match.start())
    return before is not None and before.group(1).lower() in YEAR_BEFORE


def _digits(work: str, found: set) -> str:
    spans = []
    for match in _NUMBER.finditer(work):
        whole = match.group(1).replace(",", "")
        try:
            value = Decimal(whole + (match.group(2) or ""))
        except InvalidOperation:
            continue
        after = _AFTER_NUMBER.match(work, match.end())
        end = match.end()
        kind = "n"
        if after is not None:
            if after.group("suffix"):
                value *= SUFFIX_SCALES[after.group("suffix").lower()]
            if after.group("scale"):
                value *= SCALES[after.group("scale").lower()]
            if after.group("pct"):
                kind = "p"
            elif after.group("pp"):
                kind = "pp"
            elif after.group("span"):
                kind = "dur"
            end = after.end()
        if kind == "dur":
            unit = "hour" if after.group("span").lower().startswith("h") else "day"
            found.add(("dur", f"{_canon(value)} {unit}"))
        elif kind == "n" and _year(work, match, whole):
            found.add(("y", whole))
        else:
            found.add((kind, _canon(value)))
        spans.append((match.start(), end))
    for start, end in spans:
        work = _blank(work, start, end)
    return work


def _words_of(work: str, found: set) -> None:
    lowered = work.lower().replace("-", " ")
    tokens = [(match.group(0), match.start(), match.end()) for match in _TOKEN.finditer(lowered)]

    def joined(at: int) -> bool:        # only spaces between token at-1 and token at
        return at > 0 and lowered[tokens[at - 1][2]:tokens[at][1]].strip() == ""

    def word(at: int) -> str:
        return tokens[at][0] if 0 <= at < len(tokens) else ""

    index = 0
    while index < len(tokens):
        here = tokens[index][0]
        starts = here in SMALL or here in TENS or here == "hundred" or (here in SCALES and word(index - 1) == "a")
        if not starts:
            if here in VAGUE_NUMBER_WORDS:
                found.add(("w", here))
            index += 1
            continue
        total, current, last, at = 0, 0, None, index
        if here in SCALES:
            current, last = 1, "small"
        while at < len(tokens):
            if at > index and not joined(at):
                break
            one = tokens[at][0]
            if one in SMALL:
                if last in (None, "and", "hundred", "scale") or (last == "tens" and SMALL[one] < 10):
                    current += SMALL[one]
                    last = "small"
                    at += 1
                    continue
                break
            if one in TENS:
                if last in (None, "and", "hundred", "scale"):
                    current += TENS[one]
                    last = "tens"
                    at += 1
                    continue
                break
            if one == "hundred":
                if last in ("small", "tens") and 0 < current < 100:
                    current *= 100
                    last = "hundred"
                    at += 1
                    continue
                break
            if one in SCALES:
                if last in ("small", "tens", "hundred") and current > 0:
                    total += current * SCALES[one]
                    current, last = 0, "scale"
                    at += 1
                    continue
                break
            if one == "and" and last in ("hundred", "scale") and (word(at + 1) in SMALL or word(at + 1) in TENS) \
                    and joined(at + 1):
                last = "and"
                at += 1
                continue
            break
        value = total + current
        run = [tokens[k][0] for k in range(index, at)]
        nxt = word(at)
        if run == ["one"] and (word(index - 1) in ONE_NOT_BEFORE or nxt in ONE_NOT_AFTER):
            index = at
            continue
        kind = "n"
        if nxt in ("%", "percent") or (nxt == "per" and word(at + 1) == "cent"):
            kind = "p"
        elif nxt == "percentage" and word(at + 1) in ("point", "points"):
            kind = "pp"
        elif nxt in ("hour", "hours", "day", "days"):
            found.add(("dur", f"{value} {'hour' if nxt.startswith('h') else 'day'}"))
            index = at
            continue
        found.add((kind, str(value)))
        index = at


def number_tokens(text: str) -> set[tuple[str, str]]:
    """Every number in some text, as (kind, value): "n" a number, "p" a percentage, "pp" percentage points, "y" a
    year after in/since/until/during/of, "dur" a span of hours or days, "d" a date (ISO), "dm" a day and month
    ("MM-DD"), "my" a month and year ("YYYY-MM"), "t" a time, "w" a vague amount in words, "bad" a date that is
    not one. Ordinal words (first, second...) are not read."""
    found: set = set()
    work = _fold(text)
    work = _dates(work, found)
    work = _digits(work, found)
    _words_of(work, found)
    return found


def fact_tokens(cited) -> set[tuple[str, str]]:
    """The numbers of the cited facts: their text, date and age. A date gives its day and month, its month and
    year and its year as dates only, never as bare numbers."""
    found: set = set()
    for fact in cited:
        for text in (fact.text, fact.date, fact.age):
            found |= number_tokens(text or "")
    for kind, value in list(found):
        if kind == "d":
            found.update({("dm", value[5:]), ("my", value[:7]), ("y", value[:4])})
    return found


_MATCHES = {"n": ("n",), "p": ("p",), "pp": ("p", "pp"), "y": ("y", "n"), "dur": ("dur",), "d": ("d",),
            "dm": ("dm",), "my": ("my",), "t": ("t",), "w": ("w",)}


def number_problem(text: str, cited) -> bool:
    """True when a number of the sentence is in none of its cited facts."""
    have = fact_tokens(cited)
    for kind, value in number_tokens(text):
        if not any((one, value) in have for one in _MATCHES.get(kind, ())):
            return True
    return False


def _cited_words(cited, known=()) -> tuple[frozenset, frozenset]:
    words = set()
    for fact in cited:
        for text in (fact.text, fact.source, fact.date, fact.credit, (fact.place or {}).get("name") or ""):
            words.update(_words(_fold(text)))
    for text in known:                  # names the caller allows besides the facts' own words (none by default)
        if isinstance(text, str):
            words.update(_words(_fold(text)))
    words |= {_possessive(word) for word in words}
    return frozenset(words), frozenset(word.lower() for word in words)


def _possessive(word: str) -> str:
    return word[:-2] if len(word) > 2 and word[-2:] in ("'s", "’s") else word


def _is_first(text: str, start: int) -> bool:
    before = text[:start].rstrip()
    if not before:
        return True
    if before[-1] in ".!?:;":
        return True
    return before.strip("\"'([{“‘ ") == ""


def _word_passes(word: str, exact, lower, first: bool) -> bool:
    if word in WRITTEN_CAPS or word in exact or word.lower() in lower:
        return True
    low = word.lower()
    if low in MONTHS:
        number = MONTHS[low]
        names = [name.title() for name, value in MONTHS.items() if value == number]
        if any(name in exact for name in names):
            return True
    if first and (low in EVERYDAY or low in SMALL or low in TENS or low in SCALES or low in VAGUE_NUMBER_WORDS):
        return True
    parts = [part for part in re.split(r"[-'’]", word) if part]
    if len(parts) > 1:
        return all(not part[0].isupper() or _word_passes(part, exact, lower, first and at == 0)
                   for at, part in enumerate(parts))
    return False


def word_problem(text: str, cited, known=()) -> bool:
    """True when a capitalised word is in none of the cited facts (in any case), nor an everyday word, nor `known`."""
    exact, lower = _cited_words(cited, known)
    text = _fold(text)
    for match in WORD.finditer(text):
        word = _possessive(match.group(0))
        if not word[0].isupper():
            continue
        if not _word_passes(word, exact, lower, _is_first(text, match.start())):
            return True
    return False


def _phrase(words: str) -> re.Pattern:
    return re.compile(r"(?<![\w'])" + r"\s+".join(re.escape(part) for part in words.split()) + r"(?![\w'])",
                      re.IGNORECASE)


_TIME = [(words, _phrase(words)) for words in TIME_WORDS]
# The words that speak of the user's own favourites ("Your favourite plane ..."): only with a favourite's fact cited.
_FAVOURITE = re.compile(r"(?<![\w'])(?:yours?|favou?rites?)(?![\w'])", re.IGNORECASE)


def favourite_problem(text: str, cited) -> bool:
    """True for "your" or "favourite" when no cited fact is of a favourite: the model sees the favourites' facts, so a
    sentence citing other facts could still speak of one, and be written to the day's file."""
    return bool(_FAVOURITE.search(_fold(text or ""))) and not any(fact.kind == "favourite" for fact in cited)
_YESTERDAY = _phrase("yesterday")
_CAUSES = [(words, _phrase(words)) for words in CAUSE_WORDS + FORECAST_WORDS + ADVICE_WORDS if words != "may"]
_MAY = re.compile(r"(?<![\w'])may(?![\w'])")


def time_problem(text: str, cited) -> bool:
    """True for "today", "now"... about a fact older than the briefing's day (unless every such fact says the same
    words), or "yesterday" without a fact of the day before (or one that says yesterday)."""
    text = _fold(text)
    old = [fact for fact in cited if fact.age_days >= 1]
    for words, pattern in _TIME:
        if pattern.search(text) and old and not all(pattern.search(_fold(fact.text)) for fact in old):
            return True
    if _YESTERDAY.search(text) and not any(fact.age_days == 1 or _YESTERDAY.search(_fold(fact.text))
                                           for fact in cited):
        return True
    return False


def cause_problem(text: str, cited) -> bool:
    """True for a word of cause, forecast or advice that no cited fact has ("may" in small letters only: the month
    May is not one)."""
    text = _fold(text)
    facts = [_fold(fact.text) for fact in cited]
    advisory = any(fact.kind == "advisory" for fact in cited)
    for words, pattern in _CAUSES:
        if not pattern.search(text):
            continue
        if advisory and words in ADVISORY_ADVICE:
            continue
        if not any(pattern.search(one) for one in facts):
            return True
    if _MAY.search(text) and not any(_MAY.search(one) for one in facts):
        return True
    return False


def _groups(text: str) -> set[str]:
    lowered = _fold(text).lower()
    words = set(re.findall(r"[^\W\d_]+", lowered))
    found = set()
    for name, members in MEANING_GROUPS.items():
        if any((member in words) if member.isalpha() else (member in lowered) for member in members):
            found.add(name)
    return found


def meaning_problem(text: str, cited) -> bool:
    """True when the sentence has a word of direction, negation or a unit or currency whose group no cited fact
    has a word of ("fell" with a fact that says "up")."""
    have = set()
    for fact in cited:
        have |= _groups(fact.text)
    return bool(_groups(text) - have)


def sentence_problem(text: str, cited: list, most: int = SENTENCE_CHARS, known=()) -> str | None:
    """Why a sentence of the model's may not be shown, or None. `text` without its fact markers."""
    if not cited:
        return "no-facts"
    if not text or not WORD.search(text):
        return "empty"
    if len(text) > most or len(WORD.findall(text)) > SENTENCE_WORDS_MOST:
        return "too-long"
    if favourite_problem(text, cited):
        return "favourite-word"
    if number_problem(text, cited):
        return "number"
    if word_problem(text, cited, known):
        return "unknown-word"
    if time_problem(text, cited):
        return "time-word"
    if cause_problem(text, cited):
        return "cause-word"
    if meaning_problem(text, cited):
        return "meaning-word"
    return None


@dataclass
class Written:
    usable: bool                    # anything of the model's to show
    written: bool                   # its sentences are kept (False: the order view of its themes)
    lead: dict | None               # {"text", "facts", "replaced", "why"}: text None when replaced by its facts
    themes: list[dict] = field(default_factory=list)
    dropped: dict = field(default_factory=dict)
    retitled: int = 0
    replaced: int = 0               # sentences shown as their facts instead, the opening line included
    left_out: int = 0               # sentences left out whole: they cited no fact the app holds


def _written_unusable(why: str, dropped: dict | None = None) -> Written:
    dropped = dropped or {"citations": [], "sentences": [], "lead": None, "titles": 0, "unusable": None,
                          "written": None}
    return Written(False, False, None, [], {**dropped, "unusable": why}, 0, 0)


def _answer_of(raw):
    """The model's answer as JSON, or None when it is not JSON (or too long to look at)."""
    if not isinstance(raw, str) or len(raw) > ANSWER_MOST:
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return None


def check_written(raw, facts) -> Written:
    """What of the model's written answer may be shown (docs/ARCHITECTURE.md, "World briefing (part 2)")."""
    answer = _answer_of(raw)
    if answer is None:
        return _written_unusable("not-json")
    if not isinstance(answer, dict) or not isinstance(answer.get("lead"), dict) \
            or not isinstance(answer.get("themes"), list):
        return _written_unusable("wrong-shape")
    return _check_answer(answer, facts)


AREA_SENTENCES_MOST = 4             # an area summary: one lead and at most 4 sentences (SCHEMA_AREA)


def check_area(raw, facts, *, known_words=()) -> Written:
    """What of the model's area summary may be shown (docs/ARCHITECTURE.md, "Watched areas (part 2)"): the very
    checks of the World briefing's written mode, on one untitled theme of at most AREA_SENTENCES_MOST sentences."""
    answer = _answer_of(raw)
    if answer is None:
        return _written_unusable("not-json")
    if not isinstance(answer, dict) or not isinstance(answer.get("lead"), dict) \
            or not isinstance(answer.get("sentences"), list):
        return _written_unusable("wrong-shape")
    return _check_answer({"lead": answer["lead"], "themes": [{"title": "", "sentences": answer["sentences"]}]},
                         facts, sentences_most=AREA_SENTENCES_MOST, themes_most=1, titled=False,
                         known_words=known_words)


def _check_answer(answer: dict, facts, *, sentences_most: int = SENTENCES_MOST, themes_most: int = THEMES_MOST,
                  titled: bool = True, known_words=()) -> Written:
    """The checks of a written answer already read as {"lead", "themes"}. `titled` False: no theme has a title
    (none is asked for, none is counted as taken away)."""
    known = {fact.id: fact for fact in facts}
    dropped = {"citations": [], "sentences": [], "lead": None, "titles": 0, "unusable": None, "written": None}

    def drop(value, why: str) -> None:
        if len(dropped["citations"]) < DROPPED_MOST:
            dropped["citations"].append({"cited": str(value)[:8], "why": why})

    def one(value, listed, most_chars: int, most_facts: int):
        """(shown sentence or None when removed, problem or None, valid ids)."""
        text = clean(value, 4000, end=False) if isinstance(value, str) else ""
        bare, found = markers(text)
        cited, bad = [], False
        listed = listed if isinstance(listed, list) else []
        for entry in [*listed, *found][:most_facts * 2]:
            if entry in cited:
                continue
            if not isinstance(entry, str) or not FACT_ID.match(entry):
                drop(entry, "not-a-fact")
                bad = True
            elif entry not in known:
                drop(entry, "unknown")
                bad = True
            else:
                cited.append(entry)
        valid = cited[:most_facts]
        if not valid:
            return None, "no-facts", []
        if bad:
            return {"text": None, "facts": valid, "replaced": True, "why": "unknown-fact"}, "unknown-fact", valid
        problem = sentence_problem(bare, [known[id_] for id_ in valid], most_chars, known_words)
        if problem:
            return {"text": None, "facts": valid, "replaced": True, "why": problem}, problem, valid
        return {"text": clean(bare, most_chars + 10), "facts": valid, "replaced": False, "why": None}, None, valid

    total = failed = replaced = left_out = 0
    kept_themes = []
    order = []                       # (title, every valid citation) per theme, for the fallback
    for at, theme in enumerate(answer["themes"][:themes_most]):
        if not isinstance(theme, dict):
            continue
        sentences = theme.get("sentences") if isinstance(theme.get("sentences"), list) else []
        kept, cited_all = [], []
        for place, sentence in enumerate(sentences[:sentences_most]):
            total += 1
            if not isinstance(sentence, dict):
                failed += 1
                left_out += 1
                if len(dropped["sentences"]) < DROPPED_MOST:
                    dropped["sentences"].append({"theme": at, "at": place, "why": "wrong-shape"})
                continue
            shown, problem, valid = one(sentence.get("text"), sentence.get("facts"), SENTENCE_CHARS,
                                        SENTENCE_FACTS_MOST)
            cited_all += [id_ for id_ in valid if id_ not in cited_all]
            if problem:
                failed += 1
                if len(dropped["sentences"]) < DROPPED_MOST:
                    dropped["sentences"].append({"theme": at, "at": place, "why": problem})
            if shown is None:
                left_out += 1
                continue
            replaced += shown["replaced"]
            kept.append(shown)
        order.append((theme.get("title"), cited_all))
        if kept:
            kept_themes.append((theme.get("title"), kept))
    lead = answer["lead"]
    lead_text = lead.get("text") if isinstance(lead.get("text"), str) else ""
    checked_lead = None
    if clean(lead_text, 4000, end=False):
        total += 1
        shown, problem, _valid = one(lead_text, lead.get("facts"), LEAD_CHARS, LEAD_FACTS_MOST)
        if problem:
            failed += 1
            dropped["lead"] = problem
        if shown is None:
            left_out += 1           # it cited no fact the app holds: nothing to show in its place
        else:
            # Like a theme's sentence: shown with its facts' numbers, or, when it failed, as its facts, marked.
            checked_lead = shown
            replaced += shown["replaced"]

    def title_of(title, cited) -> tuple[str | None, int]:
        if not titled:
            return None, 0
        title = clean(title, 60, end=False).rstrip(" .") if isinstance(title, str) else ""
        if _title_problem(title, [known[id_] for id_ in cited]):
            return None, 1
        return title, 0

    if not kept_themes or 3 * failed > total:
        used: set = set()
        themes, retitled = [], 0
        for title, cited in order:
            mine = [id_ for id_ in cited if id_ not in used][:THEME_FACTS_MOST]
            if not mine:
                continue
            used.update(mine)
            title, again = title_of(title, mine)
            retitled += again
            themes.append({"title": title, "kind": known[mine[0]].kind, "facts": mine, "sentences": []})
        dropped["titles"] = retitled
        dropped["written"] = "too-many-replaced" if kept_themes else "no-theme"
        if not themes:
            return _written_unusable("no-theme", dropped)
        return Written(True, False, None, themes, dropped, retitled, 0)
    themes, retitled = [], 0
    for title, kept in kept_themes:
        cited = []
        for sentence in kept:
            cited += [id_ for id_ in sentence["facts"] if id_ not in cited]
        title, again = title_of(title, cited)
        retitled += again
        themes.append({"title": title, "kind": known[cited[0]].kind, "facts": cited, "sentences": kept})
    dropped["titles"] = retitled
    return Written(True, True, checked_lead, themes, dropped, retitled, replaced, left_out)
