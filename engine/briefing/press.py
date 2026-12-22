"""Press headlines under a World briefing theme (docs/ARCHITECTURE.md, "World briefing (part 2)").

    themes, entries = attach(themes, facts, press, now)

Attached by the app AFTER the model has answered: a headline is never given
to the model and never written to a file (service.py keeps only each story's
publisher, source and link in the day's file). Only stories of the publishers
the app already shows reach here (app.py chooses them: the sources switched
on, the topics ticked, the last PRESS_HOURS hours).

A story goes under the one theme it matches best:
  * a theme whose cited facts are about places (country and water keys): only
    a story about one of those places, scored higher when its topic matches too;
  * a theme of market or chokepoint facts with no place: a story of the same
    topic, at most TOPIC_PER_THEME of them.
A favourite's fact never pulls in a story.
"""

from ..news.model import TAG_IDS

PRESS_HOURS = 24
PER_THEME = 3
TOPIC_PER_THEME = 2
PRESS_MOST = 15
CANDIDATES_MOST = 300
MATCH_TAGS = frozenset(tag for tag in TAG_IDS if tag != "other")
TOPIC_KINDS = ("market", "chokepoint")


def candidates(press: list[dict], now: float) -> list[dict]:
    """The stories that may be attached: a headline, a link, of the last PRESS_HOURS hours; the newest first."""
    usable = [entry for entry in press if isinstance(entry, dict) and isinstance(entry.get("title"), str)
              and entry["title"] and isinstance(entry.get("link"), str) and entry["link"]
              and isinstance(entry.get("published"), (int, float))
              and 0 <= now - entry["published"] <= PRESS_HOURS * 3600]
    usable.sort(key=lambda entry: (-entry["published"], str(entry.get("news_id") or "")))
    return usable[:CANDIDATES_MOST]


def attach(themes: list[dict], facts, press: list[dict], now: float) -> tuple[list[dict], list[dict]]:
    """(the themes, each with "press": [n...], the stories attached [{"n", "source_id", "publisher", "link",
    "title", "published"}], in memory only)."""
    known = {fact.id: fact for fact in facts}
    looks = []
    for theme in themes:
        cited = [known[id_] for id_ in theme.get("facts") or () if id_ in known and known[id_].kind != "favourite"]
        keys = {key for fact in cited for key in fact.keys}
        tags = {tag for fact in cited for tag in fact.tags} & MATCH_TAGS
        topical = not keys and any(fact.kind in TOPIC_KINDS for fact in cited)
        looks.append((keys, tags, topical))
    chosen: list[list[tuple]] = [[] for _ in themes]
    for entry in candidates(press, now):
        story_keys = set(entry.get("keys") or ())
        story_tags = set(entry.get("tags") or ())
        best, best_at = 0, None
        for at, (keys, tags, topical) in enumerate(looks):
            tag_hit = bool(story_tags & tags)
            if keys:
                score = 2 + tag_hit if story_keys & keys else 0
            else:
                score = 1 if topical and tag_hit else 0
            if score > best:
                best, best_at = score, at
        if best_at is not None:
            chosen[best_at].append((best, entry))
    entries, shown = [], []
    for at, theme in enumerate(themes):
        keys, _tags, _topical = looks[at]
        picked = sorted(chosen[at], key=lambda pair: (-pair[0], -pair[1]["published"],
                                                       str(pair[1].get("news_id") or "")))
        picked = picked[:PER_THEME if keys else TOPIC_PER_THEME]
        numbers = []
        for _score, entry in picked:
            if len(entries) >= PRESS_MOST:
                break
            n = len(entries)
            entries.append({"n": n, "source_id": entry.get("source_id"), "publisher": entry.get("publisher"),
                            "link": entry["link"], "title": entry["title"], "published": entry["published"]})
            numbers.append(n)
        shown.append({**theme, "press": numbers})
    return shown, entries
