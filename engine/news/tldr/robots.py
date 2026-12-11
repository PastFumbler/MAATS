"""robots.txt: read, matched and obeyed in code before any page is read for a TL;DR.

The rules of RFC 9309: groups of "User-agent" lines followed by "Allow" and
"Disallow" rules; the group naming the app's own product token ("MAATS")
applies, else the "*" group; the longest matching rule wins, Allow winning a
tie; "*" matches any run of characters and a "$" at the end anchors the
pattern. Python's urllib.robotparser is NOT used: it does not understand "*"
and "$" (GOV.UK has "Disallow: /*/print$", EASA "Disallow: /*?").

Beyond the RFC: a site that says no to an AI crawler (ClaudeBot, GPTBot,
Google-Extended and the like) for the path is taken as saying no to the
TL;DR as well, and a Crawl-delay over CRAWL_DELAY_MOST seconds means no read.

Patterns and paths are compared as given (no percent-decoding). Nothing here
makes a request: page.py fetches the file, RobotsCache remembers the answer
in memory for a few hours.
"""

import time

TOKEN = "maats"                     # the app's product token (its User-Agent starts "MAATS/")
AI_SIGNAL_AGENTS = ("claudebot", "anthropic-ai", "claude-web", "gptbot", "google-extended", "ccbot")
ROBOTS_KEEP = 3 * 3600.0            # a robots file (or a lasting refusal to give one) is kept this long
RETRY_AFTER = 600.0                 # a robots file that could not be REACHED is asked again after this
CRAWL_DELAY_MOST = 10.0             # a longer Crawl-delay: the page is not read

UNREADABLE = "unreadable"           # a lasting refusal (403, too large, sent elsewhere)
UNREACHABLE = "unreachable"         # passing trouble (no answer, 429, 5xx)


class Group:
    __slots__ = ("agents", "rules", "crawl_delay")

    def __init__(self, agents: list[str]):
        self.agents = agents
        self.rules: list[tuple[bool, str]] = []
        self.crawl_delay: float | None = None


def parse(text: str) -> list[Group]:
    """The groups of a robots file, in order. Lines it does not know are skipped."""
    if text.startswith("﻿"):
        text = text[1:]
    groups: list[Group] = []
    current: Group | None = None
    taking_agents = False
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key, value = key.strip().lower(), value.strip()
        if key == "user-agent":
            if current is None or not taking_agents:
                current = Group([])
                groups.append(current)
            current.agents.append(value.lower())
            taking_agents = True
            continue
        if current is None:
            continue
        taking_agents = False
        if key in ("allow", "disallow"):
            if not value or not (value.startswith("/") or value.startswith("*")):
                continue            # an empty Disallow disallows nothing; odd patterns are ignored
            current.rules.append((key == "allow", value))
        elif key == "crawl-delay":
            try:
                delay = float(value)
            except ValueError:
                continue
            if delay == delay and delay >= 0 and current.crawl_delay is None:
                current.crawl_delay = delay
    return groups


def group_for(groups: list[Group], token: str, fall_back: bool = True) -> Group | None:
    """The rules for `token`: every group naming it, merged; else (fall_back) the "*" groups merged;
    else None."""
    token = token.lower()
    for wanted in (token, "*") if fall_back else (token,):
        found = [group for group in groups if wanted in group.agents]
        if found:
            merged = Group([wanted])
            for group in found:
                merged.rules.extend(group.rules)
                if merged.crawl_delay is None:
                    merged.crawl_delay = group.crawl_delay
            return merged
    return None


RULE_LONGEST = 500                  # a longer rule is skipped (no real site needs one)
RULES_MOST = 1000                   # at most this many rules of a group are looked at


def _matches(rule: str, path: str) -> bool:
    """Does the robots pattern match the start of the path? "*" is any run of characters, a final "$"
    anchors the end. Linear: no regular expression, so no pattern can make it slow."""
    anchored = rule.endswith("$")
    pieces = (rule[:-1] if anchored else rule).split("*")
    if not path.startswith(pieces[0]):
        return False
    at = len(pieces[0])
    if len(pieces) == 1:
        return at == len(path) if anchored else True
    for piece in pieces[1:-1]:
        found = path.find(piece, at)
        if found < 0:
            return False
        at = found + len(piece)
    last = pieces[-1]
    if anchored:
        return path.endswith(last) and len(path) - len(last) >= at
    return path.find(last, at) >= 0


def allowed(rules, path: str) -> bool:
    """RFC 9309: the longest matching rule decides, Allow wins a tie; no match: allowed."""
    if path == "/robots.txt":
        return True
    best_length, best_allow = -1, True
    for allow, rule in rules[:RULES_MOST]:
        if len(rule) > RULE_LONGEST:
            continue
        if _matches(rule, path):
            if len(rule) > best_length or (len(rule) == best_length and allow):
                best_length, best_allow = len(rule), allow
    return best_allow


def verdict(groups: list[Group], path: str) -> tuple[str, float]:
    """("ok" or "robots", the crawl delay to honour). "robots": the app's group (or "*") denies the
    path, an AI-signal group denies it, or the crawl delay is too long."""
    own = group_for(groups, TOKEN)
    if own is not None and not allowed(own.rules, path):
        return "robots", 0.0
    for agent in AI_SIGNAL_AGENTS:
        group = group_for(groups, agent, fall_back=False)
        if group is not None and not allowed(group.rules, path):
            return "robots", 0.0
    delay = own.crawl_delay if own is not None and own.crawl_delay is not None else 0.0
    if delay > CRAWL_DELAY_MOST:
        return "robots", delay
    return "ok", delay


class RobotsCache:
    """Per host: the groups, or UNREADABLE (kept ROBOTS_KEEP), or UNREACHABLE (kept RETRY_AFTER).
    In memory only."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._held: dict[str, tuple[float, object]] = {}

    def get(self, host: str):
        held = self._held.get(host)
        if held is None:
            return None
        at, value = held
        keep = RETRY_AFTER if value == UNREACHABLE else ROBOTS_KEEP
        if self._clock() - at >= keep:
            del self._held[host]
            return None
        return value

    def put(self, host: str, value) -> None:
        if len(self._held) >= 100 and host not in self._held:
            self._held.pop(next(iter(self._held)))
        self._held[host] = (self._clock(), value)

    def clear(self) -> None:
        self._held.clear()
