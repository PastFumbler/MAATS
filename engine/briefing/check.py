"""The World briefing's checker and its choice of model (docs/ARCHITECTURE.md, "World briefing (part 1)").

    name, problem = choose_for_briefing(models, client.cloud, chosen)
    checked = check(raw, facts)         # what of the model's answer may be shown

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
from dataclasses import dataclass, field

from ..news.tldr.ollama import choose, cloud_name
from .facts import clean
from .prompt import ANSWER_MOST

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
    "southern", "central", "is", "are", "was", "were", "remain", "remains", "stay", "stays", "keep", "keeps"))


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
    if not title or _numbered(title, lower):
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
