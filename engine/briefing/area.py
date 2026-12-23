"""The facts of one watched area, for its short summary (docs/ARCHITECTURE.md, "Watched areas (part 2)").

    inp = AreaInput(...)                            # gathered on the engine's loop by app._area_summary_input
    sel, counts = await asyncio.to_thread(select_and_count, inp, now)
    built = build(inp, sel, counts, now)            # AreaFacts: numbered Facts F01.., their links, the stories

Only what the app already holds, and only what lies INSIDE the area (part 1's own maths: shape.contains):

- official alerts and chokepoints of the news (the World briefing's allow-lists): their own point inside, or found
  in the area by part 1's matching;
- hazards (USGS, the US National Weather Service): their point inside, a corner of their warning outline inside,
  or a point of the area inside their outline;
- outbreak notices and travel advice changes: country-wide, so for the countries with land inside the area (the
  countries at the area's points and at its places' points), or an outbreak symbol inside;
- the app's own counts of the area's new press stories: how many, how many name each of its places (the place
  lists' names, never a headline's words), how many are on a topic, and how many came from one source. No
  publisher is ever named in a fact;
- favourites inside the area now (memory only: never written, as in the World briefing).

And only what is new since the user last looked at the area (part 1's rule: published since, or first found
since). When nothing is new, the last FLOOR_HOURS hours instead, and the summary says so.

The facts are made by the World briefing's own builders (facts.py), one item at a time, so their words, their
cleaning and their places are the same. Press headlines are never in a fact: the stories are listed under the
summary by the engine, as their publishers wrote them, and a count fact links to the stories it counts.
"""

import math
from dataclasses import dataclass, field, replace
from typing import Callable

from ..news.area import find_in_area
from ..news.model import TAGS
from ..news.watched import FOUND_SECONDS, in_loop, wrap
from . import facts as F
from .facts import Fact, Held, piece, place_of

FLOOR_HOURS = 48
FLOOR_SECONDS = FLOOR_HOURS * 3600.0
# (kind, at most this many): the numbering follows this order.
AREA_QUOTAS = (("alert", 6), ("chokepoint", 2), ("hazard", 5), ("outbreak", 3), ("advisory", 3), ("count", 7),
               ("favourite", 3))
AREA_KINDS = tuple(kind for kind, _most in AREA_QUOTAS)
AREA_MOST = dict(AREA_QUOTAS)
UNDER_MOST = 5                      # new press stories listed under the summary
COUNT_STORIES_MOST = 10             # stories a count fact links to
STORIES_MOST = 40                   # stories a summary keeps (by link and publisher only)
PLACES_MOST = 3
TOPICS_MOST = 2
COUNT_MIN = 2                       # a place or topic named by fewer new stories is not a fact
RINGS_MOST = 20                     # of one warning's outline
POINTS_MOST = 24                    # of an area, for the outline and country tests
COUNT_CREDIT = "Counted by Planeteer - MAATS from the news it holds. No headline is given to the AI."
TOPIC_LABELS = {tag: label for tag, label in TAGS if tag != "other"}


@dataclass(frozen=True)
class PressItem:
    """What a count needs of a press story of the area, taken on the engine's loop: memory only, never written,
    never given to the model. It has the fields news/area.py's matching reads."""
    id: str
    source_id: str
    title: str
    place: str | None
    lat: float | None
    lon: float | None
    published: float
    seen: float | None
    tags: tuple
    kind: str = "press"
    text: None = None


@dataclass(frozen=True)
class AreaInput:
    area_id: str
    key: str                        # the shape's key when gathered: a redraw meanwhile drops the result
    bbox: tuple
    contains: Callable              # shape.contains(lat, lon)
    points: tuple                   # ((lat, lon), ...) inside or on the edge of the area
    last_looked: float
    found: dict                     # item id -> watched.Record (a copy)
    fresh: frozenset
    held: Held                      # app._briefing_held(now, world=False, press=False)
    press: tuple                    # PressItem of the area's press stories, newest first
    links: dict                     # press item id -> {"source_id", "publisher", "link"}: memory only
    keywords: tuple                 # the area's places (news/area.py Keyword)
    countries: frozenset            # country keys with land inside the area
    topics_off: frozenset = frozenset()
    new_now: int = 0                # the area's new count when gathered


@dataclass
class Selection:
    since: float
    floor: bool
    alerts: list = field(default_factory=list)
    chokepoints: list = field(default_factory=list)
    hazards: list = field(default_factory=list)
    outbreaks: list = field(default_factory=list)     # (notice, country key | None, symbol | None)
    advice: list = field(default_factory=list)        # (changed, gov, row, column)
    press: list = field(default_factory=list)         # PressItem, newest first
    favourites: list = field(default_factory=list)


@dataclass
class AreaFacts:
    facts: list                     # Fact, F01..
    links: dict                     # fact id -> {"open": {"news"|"hazard"|"advisory": id} | None, "stories": [n]}
    since: float
    floor: bool
    stories: list                   # {"n", "news_id", "source_id", "publisher", "link"}, newest first: memory
    off: list                       # the layers off now that would have given facts


# ------------------------------------------------------------ the area's points

def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def area_points(shape) -> tuple:
    """Points inside the area or on its edge, (lat, lon): a box's corners, middles of its sides and centre; a
    ring's corners (at most POINTS_MOST, evenly) and its box's centre when that lies inside."""
    west, south, east, north = shape.bbox
    width = east - west if west <= east else east + 360.0 - west
    middle_lon = wrap(west + width / 2.0)
    middle_lat = (south + north) / 2.0
    if shape.kind == "box":
        found = [(south, west), (south, east), (north, west), (north, east), (middle_lat, middle_lon),
                 (south, middle_lon), (north, middle_lon), (middle_lat, west), (middle_lat, east)]
    else:
        corners = [(lat, lon) for lon, lat in shape.points]
        step = max(1, math.ceil(len(corners) / POINTS_MOST))
        found = corners[::step]
        if shape.contains(middle_lat, middle_lon):
            found.append((middle_lat, middle_lon))
    return tuple((round(lat, 4), round(wrap(lon), 4)) for lat, lon in found)


def _ring_holds(ring: list, lat: float, lon: float) -> bool:
    """Is the point inside a warning's outline (its longitudes unwrapped, so maybe past 180)."""
    lons = [point[0] for point in ring]
    middle = (min(lons) + max(lons)) / 2.0
    x = lon + 360.0 * round((middle - lon) / 360.0)
    return in_loop(x, lat, ring)


def touches(record: dict, inp: AreaInput) -> bool:
    """A hazard lies in the area: its point inside, a corner of its outline inside, or a point of the area inside
    its outline (a warning that covers the whole area)."""
    if inp.contains(record.get("lat"), record.get("lon")):
        return True
    rings = record.get("area")
    if not isinstance(rings, list):
        return False
    for ring in rings[:RINGS_MOST]:
        if not isinstance(ring, list):
            continue
        points = [(float(point[0]), float(point[1])) for point in ring
                  if isinstance(point, (list, tuple)) and len(point) >= 2 and _number(point[0]) and _number(point[1])
                  and -90 <= point[1] <= 90]
        if len(points) < 3:
            continue
        if any(inp.contains(lat, wrap(lon)) for lon, lat in points):
            return True
        if any(_ring_holds(points, lat, lon) for lat, lon in inp.points):
            return True
    return False


# ------------------------------------------------------------ what is new, and inside (in a thread)

def since_of(last_looked: float, now: float) -> float:
    return min(max(last_looked, now - FOUND_SECONDS), now)


def _select(inp: AreaInput, now: float, since: float, floor: bool) -> Selection:
    held = inp.held
    found = inp.found

    def new(item_id: str, published) -> bool:
        record = found.get(item_id)
        if record is not None:
            return record.p > since or (not floor and record.n in inp.fresh)
        return _number(published) and published > since

    sel = Selection(since=since, floor=floor)
    alert_ids = F._ids(held, F.ALERT_IDS, F.MADE_UP_ALERT_IDS)
    chokepoint_ids = F._ids(held, F.CHOKEPOINT_IDS, F.MADE_UP_CHOKEPOINT_IDS)
    for item in held.news:
        if not F.official(item):
            continue
        if item.kind == "alert" and item.source_id in alert_ids:
            into = sel.alerts
        elif item.kind == "chokepoint" and item.source_id in chokepoint_ids:
            into = sel.chokepoints
        else:
            continue
        if item.id not in found and not inp.contains(item.lat, item.lon):
            continue
        if new(item.id, item.published):
            into.append(item)
    sources = F._hazard_sources(held)
    symbols = {}
    for record in held.hazards:
        if not isinstance(record, dict):
            continue
        if record.get("kind") == "outbreak":
            if isinstance(record.get("notice"), str) and inp.contains(record.get("lat"), record.get("lon")):
                symbols.setdefault(record["notice"], record)
            continue
        if record.get("source_id") not in sources or record.get("source_id") in F.NEVER_IDS:
            continue
        if held.usgs_in_news and record.get("source_id") == "usgs-quakes":
            continue
        if not _number(record.get("time")) or record["time"] <= since:
            continue
        if touches(record, inp):
            sel.hazards.append(record)
    allowed = F._ids(held, F.OUTBREAK_IDS, F.MADE_UP_OUTBREAK_IDS)
    for notice in held.outbreaks:
        if not isinstance(notice, dict) or notice.get("source_id") not in allowed \
                or notice.get("source_id") in F.NEVER_IDS or notice.get("source_id") not in held.outbreak_sources:
            continue
        if not _number(notice.get("time")) or notice["time"] <= since:
            continue
        shared = [key for key in notice.get("countries") or () if isinstance(key, str) and key in inp.countries]
        symbol = symbols.get(notice.get("id"))
        if shared or symbol is not None:
            sel.outbreaks.append((notice, shared[0] if shared else None, symbol))
    listing = held.advisories
    if isinstance(listing, dict):
        for gov in listing.get("govs") or ():
            if not isinstance(gov, dict) or not gov.get("id"):
                continue
            for row in listing.get("rows") or ():
                if not isinstance(row, dict) or row.get("key") not in inp.countries:
                    continue
                column = (row.get("advice") or {}).get(gov["id"])
                if not isinstance(column, dict) or not _number(column.get("changed")):
                    continue
                if column["changed"] <= since or now - column["changed"] > F.CHANGED_DAYS * 86400:
                    continue
                sel.advice.append((column["changed"], gov, row, column))
    sel.press = [item for item in inp.press if new(item.id, item.published)]
    sel.favourites = [row for row in held.favourites
                      if isinstance(row, dict) and row.get("state") == "live" and _number(row.get("seen"))
                      and inp.contains(row.get("lat"), row.get("lon"))]
    return sel


def _anything(sel: Selection) -> bool:
    return bool(sel.alerts or sel.chokepoints or sel.hazards or sel.outbreaks or sel.advice or sel.press)


def select(inp: AreaInput, now: float) -> Selection:
    """What is inside the area and new since the user last looked at it; when nothing is, what is from the last
    FLOOR_HOURS hours (`floor`). Runs in a thread: a winter-storm day holds thousands of warning outlines."""
    since = since_of(inp.last_looked, now)
    sel = _select(inp, now, since, False)
    if not _anything(sel) and since > now - FLOOR_SECONDS:
        sel = _select(inp, now, now - FLOOR_SECONDS, True)
    return sel


def place_counts(items, keywords, bbox, contains) -> list[tuple]:
    """(place name, keyword, [story ids, newest first]) of every place of the area the stories name: part 1's own
    matching (news/area.py), so the names are the place lists', never a headline's words. Runs in a thread."""
    by_name: dict[str, list[str]] = {}
    first = {}
    for keyword in keywords:
        first.setdefault(keyword.name, keyword)
    for found in find_in_area(list(items), list(keywords), list(bbox), contains=contains, most=None):
        for name in dict.fromkeys(found.why):
            if name in first:
                by_name.setdefault(name, []).append(found.item.id)
    return [(name, first[name], ids) for name, ids in by_name.items()]


def select_and_count(inp: AreaInput, now: float) -> tuple[Selection, list]:
    sel = select(inp, now)
    counts = place_counts(sel.press, inp.keywords, inp.bbox, inp.contains) if sel.press and inp.keywords else []
    return sel, counts


# ------------------------------------------------------------ the facts (on the loop: a few place lookups)

def _counts(inp: AreaInput, sel: Selection, counts: list, now: float, index: dict) -> list[tuple]:
    stories = sel.press
    n = len(stories)
    if n == 0:
        return []
    published = {item.id: item.published for item in stories}

    def part(text: str, ids: list, place=None) -> tuple:
        oldest = min(published[one] for one in ids)
        made = F._part("count", text, F.OWN_SOURCE, F.day_of(oldest), now, seconds=oldest, credit=COUNT_CREDIT,
                       place=place)
        return made, {"open": None, "stories": [index[one] for one in ids if one in index][:COUNT_STORIES_MOST]}

    every = [item.id for item in stories]
    found = [part("1 new news story was found in this area." if n == 1
                  else f"{n} new news stories were found in this area.", every)]
    named = sorted(((name, keyword, ids) for name, keyword, ids in counts if len(ids) >= COUNT_MIN and piece(name, 80)),
                   key=lambda one: (-len(one[2]), one[0]))
    for name, keyword, ids in named[:PLACES_MOST]:
        found.append(part(f"{len(ids)} new stories name {piece(name, 80)}.", ids,
                          place_of(name, keyword.lat, keyword.lon)))
    topics: dict[str, list[str]] = {}
    for item in stories:
        for tag in dict.fromkeys(item.tags):
            if tag in TOPIC_LABELS and tag not in inp.topics_off:
                topics.setdefault(tag, []).append(item.id)
    ranked = sorted(((tag, ids) for tag, ids in topics.items() if len(ids) >= COUNT_MIN),
                    key=lambda one: (-len(one[1]), TOPIC_LABELS[one[0]]))
    for tag, ids in ranked[:TOPICS_MOST]:
        found.append(part(f"{len(ids)} new stories are on the topic {TOPIC_LABELS[tag]}.", ids))
    if n >= 3:
        sources: dict[str, list[str]] = {}
        for item in stories:
            sources.setdefault(item.source_id, []).append(item.id)
        if len(sources) == 1:
            found.append(part(f"All {n} new stories came from one source.", every))
        else:
            top = max(sources.values(), key=len)
            if len(top) >= 2:
                found.append(part(f"One source gave {len(top)} of the {n} new stories.", top))
    return found


def build(inp: AreaInput, sel: Selection, counts: list, now: float) -> AreaFacts:
    """The area's facts, numbered F01.. in AREA_QUOTAS order, each kind at most its quota; cut to the quota BEFORE
    the builders (their place lookups run on the engine's loop)."""
    held = replace(inp.held, now=now)
    stories = []
    for item in sel.press:
        link = inp.links.get(item.id)
        if link is None or len(stories) >= STORIES_MOST:
            continue
        stories.append({"n": len(stories), "news_id": item.id, "source_id": link["source_id"],
                        "publisher": link["publisher"], "link": link["link"]})
    index = {entry["news_id"]: entry["n"] for entry in stories}
    parts: dict[str, list] = {kind: [] for kind in AREA_KINDS}

    def first(made: list) -> dict | None:
        return made[0] if made else None

    alerts = sorted(sel.alerts, key=lambda item: (-item.severity, -item.published, item.id))
    for item in alerts[:AREA_MOST["alert"]]:
        part = first(F._alerts(replace(held, news=[item])))
        if part:
            parts["alert"].append((part, {"open": {"news": item.id}, "stories": []}))
    chokepoints = sorted(sel.chokepoints, key=lambda item: (-item.severity, item.title, item.id))
    for item in chokepoints[:AREA_MOST["chokepoint"]]:
        part = first(F._chokepoints(replace(held, news=[item])))
        if part:
            parts["chokepoint"].append((part, {"open": {"news": item.id}, "stories": []}))
    hazards = sorted(sel.hazards, key=lambda record: (-(record.get("severity") or 0), -record["time"],
                                                      record.get("id") or ""))
    for record in hazards[:AREA_MOST["hazard"]]:
        part = first(F._hazards(replace(held, hazards=[record])))
        if part:
            opens = {"hazard": record["id"]} if isinstance(record.get("id"), str) else None
            parts["hazard"].append((part, {"open": opens, "stories": []}))
    outbreaks = sorted(sel.outbreaks, key=lambda one: (-one[0]["time"], one[0].get("id") or ""))
    for notice, key, symbol in outbreaks[:AREA_MOST["outbreak"]]:
        part = first(F._outbreaks(replace(held, outbreaks=[notice], where=None)))
        if not part:
            continue
        place = None
        if symbol is not None:
            place = place_of(symbol.get("place"), symbol.get("lat"), symbol.get("lon"))
        elif key is not None and held.where is not None:
            described = held.where.describe(key)
            if isinstance(described, dict):
                place = place_of(described.get("name"), described.get("lat"), described.get("lon"),
                                 described.get("bbox"))
        part["place"] = place
        opens = {"hazard": notice["id"]} if isinstance(notice.get("id"), str) else None
        parts["outbreak"].append((part, {"open": opens, "stories": []}))
    advice = sorted(sel.advice, key=lambda one: (-one[0], one[1].get("id") or "", one[2].get("key") or ""))
    for _changed, gov, row, column in advice[:AREA_MOST["advisory"]]:
        part = first(F._advice(replace(held, advisories={"govs": [{**gov, "answered": None}], "rows": [row]})))
        if part:
            opens = {"advisory": f"{gov['id']}:{row['key']}"} if column.get("page") else None
            parts["advisory"].append((part, {"open": opens, "stories": []}))
    parts["count"] = _counts(inp, sel, counts, now, index)
    for part in F._favourites(replace(held, favourites=sel.favourites))[:AREA_MOST["favourite"]]:
        parts["favourite"].append((part, {"open": None, "stories": []}))
    facts: list[Fact] = []
    links: dict = {}
    for kind, most in AREA_QUOTAS:
        for part, link in [(part, link) for part, link in parts[kind] if part["text"]][:most]:
            fact = Fact(id=f"F{len(facts) + 1:02d}", **part)
            facts.append(fact)
            links[fact.id] = link
    off = [layer for layer in held.off if layer in ("news", "hazards", "advisories")]
    return AreaFacts(facts, links, sel.since, sel.floor, stories, off)
