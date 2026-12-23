"""The news held right now: the list in memory, one story once, the ceiling,
the counter `rev`, the pins and the filters.

    store = NewsStore(sources, switched_off=settings["news_off"], switched_on=settings["news_on"])
    store.on_change = callback            # called (no arguments) whenever `rev` grows
    await store.start()                   # the News layer was switched on
    store.listing(bbox, tag, map_only, limit)   # the dict of GET /api/news
    store.listing(..., group="trucking")  # GET /api/news?group=trucking: the US trucking part, with the diesel price
    store.get(item_id)                    # the full item, or None
    store.link_of(item_id)                # the address the ENGINE may open, or None
    store.message()                       # the body of the websocket message "news"
    store.status()                        # one entry per source for the `sources` list
    await store.stop()                    # the layer was switched off
    store.world = world                   # the ships held, for placing a sinking at its ship
    store.ships_changed()                 # the Ships layer was switched: place sinkings again now
    store.marks = ReadMarks(path)         # which items the user has read (the one thing kept on disk)
    store.mark_read(ids)                  # POST /api/news/read
    store.busiest(busy, off, lists)       # GET /api/news/busiest (engine/news/busiest.py does the counting)
    store.busy_place(busy, key, off, lists)   # GET /api/news/busiest/<key>, or None
    store.world_today(places, lists)      # GET /api/news/world (engine/news/worldtoday.py works out the places)
    store.world_address(which)            # what POST /api/open {"world": ...} may open, or None
    store.world_brief(places)             # World today as plain text, for the World briefing (engine/briefing)
    store.brief_items()                   # the items held from the sources switched on, for the World briefing
    store.watch_items()                   # the same, for the watched areas (engine/news/watched.py)
    store.answered_ids()                  # the sources switched on that have answered since the engine started
    store.held_ids()                      # the ids of every item held, of sources switched off too
    store.rows_of(ids)                    # the ROWs of those of these items that are on show now
    store.waiting()                       # some source switched on has not answered yet

Every item taken in is marked: "fill" when it came in its source's first
answer since that source was started, else "new", with the moment (`seen`).
A new item that is serious, or about a ship sinking, is an alert for ten
minutes (docs/ARCHITECTURE.md, "Alerts"). An item about a ship sinking is
placed by the best of: its official position, the ship it names (when the
world holds exactly one ship of that name; kept up every 15 seconds), the
place its headline names, the approximate sea area it names, or nowhere
("Sinking ships").

Nothing is fetched until start(), and every request stops with stop(). What
is held stays in memory across stop() and start(), and so does each source's
pacing: off and on again inside a feed's period asks nobody. While stopped,
nothing is given out. NOTHING OF THE NEWS IS EVER WRITTEN TO DISK: only the
ids of the items the user has read, with their severity and when, through
ReadMarks ("News on the map: what shows when, topics, read pins"); and ONE
stated exception, World today's last good copy (the days read from
Wikipedia's Current events, never the page), kept by its own source in the
data folder's news\\world-today.json ("World today from Wikipedia"); and a
second one, the watched areas' file areas.json in the data folder
(engine/news/watched.py): the areas themselves and, per area, only the ids of
the items found there, their source ids, publish times and addresses, never a
headline, a place or a text ("Watched areas (part 1)").
"""

import asyncio
import logging
import math
import re
import time

from ..cameras.base import Busy, SourceError
from ..protocol import BUSIEST_HOURS, I_KIND, I_LAT, I_LON, I_NAME, I_TS, KIND_SHIP
from .area import _texts as area_texts, find_in_area
from .busiest import ROWS_MOST as BUSY_ROWS_MOST
from .base import NewsSource, link_allowed
from .fetch import Fetcher
from .model import CEILING, PINS_MAX, PRESS_PER_SOURCE_MAX, TAGS, NewsItem
from .places import is_area
from .readmarks import ReadMarks
from .sources import TRUCKING_IDS
from .sinking import ship_names
from .worldtoday import BY as WORLD_BY, LICENCE as WORLD_LICENCE, LICENCE_LINK as WORLD_LICENCE_LINK
from .worldtoday import PORTAL as WORLD_PORTAL, SOURCE_NAME as WORLD_SOURCE_NAME
from .worldtoday import article_address as world_article, kept_window as world_window, today_of

log = logging.getLogger(__name__)

# The items of GET /api/news?group=trucking: the US trucking sources' (and --source fake's made-up ones).
GROUP_IDS = {"trucking": frozenset(TRUCKING_IDS + ("fake-trucking", "fake-diesel"))}
# The flags a source raises when something that is no item changed (the oil price, World today's days, the
# US diesel price): the store's `rev` goes up for them too.
CHANGE_FLAGS = ("oil_changed", "world_changed", "diesel_changed")

FIRST_RETRY = 15 * 60.0             # after a failure; doubles each time
MAX_RETRY = 6 * 3600.0
MERGE_SECONDS = 48 * 3600.0         # two headlines further apart are two stories
MERGE_SHARE = 0.5                   # of their significant words, taken together
MERGE_MIN_WORDS = 3                 # ... and at least this many words in common
# Or, looser, for a long headline and a short one about the same thing: most
# of the SHORTER one's words, and four in common (three when both headlines
# were placed at the same spot on the map). Two headlines placed at two
# DIFFERENT spots are never one story, however alike their words.
LOOSE_SHARE = 0.55
LOOSE_MIN_WORDS = 4
# One publisher telling its own story twice (two links): only when the two
# headlines are nearly the same, name the same numbers, and lie half a day
# apart at most. A daily column ("... index rises", "... index falls") and a
# numbered series ("... week 48", "... week 49") must stay separate stories.
OWN_SHARE = 0.6
OWN_MIN_WORDS = 4
OWN_SECONDS = 12 * 3600.0
ALSO_MAX = 6                        # other publishers named beside one story, at most
PUSHED_OUT_MAX = 12_000             # the links of stories pushed out, remembered at most (59 feeds' lists)
IDLE_SECONDS = 30.0                 # the loop looks round at least this often
# Alerts (docs/ARCHITECTURE.md, "Alerts").
ALERT_SEVERITY = 2                  # severity 2 and 3 alert; so does every sinking
ALERT_SECONDS = 10 * 60.0           # an alert stays in the message this long after it arrived
ALERT_STALE_SECONDS = 3 * 3600.0    # published longer than this before it arrived: no alert
ALERTS_MAX = 20
# busiest(): its answer is kept for the rest of the minute while nothing else changes (the busiest view and the
# map's rings both ask).
BUSY_MEMO_SECONDS = 60
SINKINGS_MAX = 50
# Sinking ships: the ship placement is worked out again this often, and
# counts as moved past this distance.
SHIP_PLACE_SECONDS = 15.0
SHIP_MOVED_KM = 1.0
# A ship held is taken for the one a headline names only near the place the
# headline names: within this for a one-word name (and never without a place),
# within this for a longer one (_ship_named).
ONE_WORD_NAME_KM = 500.0
NAMED_SHIP_KM = 1000.0
# Just after the Ships layer is switched, the ships come in over a few
# seconds: the placements are looked at every second for this long.
SHIP_QUICK_SECONDS = 10.0

_TOKEN = re.compile(r"[a-z0-9]+")
_NUMBER = re.compile(r"[0-9]+")
# Words that say nothing about which story a headline is.
_SMALL_WORDS = frozenset((
    "the", "and", "for", "with", "from", "that", "this", "into", "over", "after", "amid", "says",
    "said", "new", "its", "are", "has", "have", "will", "more", "than", "but", "not", "was", "were",
    "been", "their", "his", "her", "out", "off", "per", "via", "how", "why", "what", "who", "when",
    "can", "may", "set", "sets", "gets", "get", "could", "would", "about", "amidst", "against",
    "between", "under", "near", "first", "year", "years", "week", "day", "days", "update", "report",
))


def _singular(word: str) -> str:
    """"ships" and "ship", "strikes" and "strike" are one word here."""
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    return word


def numbers_in(title: str) -> frozenset[str]:
    return frozenset(_NUMBER.findall(title))


def significant_words(title: str) -> frozenset[str]:
    return frozenset(_singular(word) for word in _TOKEN.findall(title.lower())
                     if len(word) >= 3 and word not in _SMALL_WORDS)


def same_story(a: frozenset[str], b: frozenset[str], same_place: bool = False,
               same_publisher: bool = False, strict: bool = False) -> bool:
    """Do two headlines tell one story? Half of their significant words in
    common; or most of the shorter headline's words (see the constants).
    `strict`: the half-of-all-words rule only (a general-news feed's telling:
    short agency headlines about two countries share words too easily)."""
    shared = len(a & b)
    if same_publisher:
        return shared >= OWN_MIN_WORDS and shared >= OWN_SHARE * len(a | b)
    if shared < MERGE_MIN_WORDS:
        return False
    if shared >= MERGE_SHARE * len(a | b):
        return True
    if strict:
        return False
    need = MERGE_MIN_WORDS if same_place else LOOSE_MIN_WORDS
    return shared >= need and shared >= LOOSE_SHARE * min(len(a), len(b))


def empty_tags() -> list[list]:
    return [[tag, label, 0] for tag, label in TAGS]


def off_listing(group: str | None = None) -> dict:
    """GET /api/news while the layer is off (a group's answer: the same, with its name and no diesel price)."""
    listing = {"on": False, "rev": 0, "total": 0, "items": [], "tags": empty_tags(), "oil": None}
    return {**listing, "group": group, "diesel": None} if group else listing


def busiest_off(lists: str = "none") -> dict:
    """GET /api/news/busiest while the layer is off."""
    return {"on": False, "rev": 0, "hours": BUSIEST_HOURS, "since": None, "lists": lists, "stories": 0,
            "placed": 0, "places": []}


WORLD_STATES = {"live": "live", "stale": "stale", "error": "error", "connecting": "waiting", "off": "off"}
WORLD_CREDIT = {"by": WORLD_BY, "licence": WORLD_LICENCE}
# What POST /api/open {"world": ...} may name: a day held, an article an event links or a topic above it.
_WORLD_OPEN = re.compile(r"^(?:page:([0-9]{4}-[0-9]{2}-[0-9]{2})|(wt:[0-9]{8}:[0-9a-f]{12})/(link|topic):([0-9]{1,2}))$")


def world_off(enabled: bool, now: float, lists: str = "none") -> dict:
    """GET /api/news/world while the layer is off."""
    return {"on": False, "rev": 0, "enabled": enabled, "state": "off", "detail": "", "read": None,
            "today": today_of(now).isoformat(), "lists": lists, "days": [], "credit": dict(WORLD_CREDIT)}


OFF_MESSAGE = {"t": "news", "rev": 0, "total": 0, "pins": [], "oil": None, "alerts": [], "sinkings": []}


def note_failure(source, error, now: float) -> float:
    """A source failed: it waits longer each time (15 minutes doubling up to
    6 hours; a 429 for as long as it says, if longer). Answers the pause.
    A source with a `retry_floor` (World today: 30 minutes) starts from that
    instead and never waits less. The market figures (engine/markets) keep
    their pacing with these two functions too, and the Brent page has ONE
    pacing whoever asks it."""
    source.failures += 1
    floor = float(getattr(source, "retry_floor", 0.0) or 0.0)
    pause = min(max(FIRST_RETRY, floor) * 2 ** (source.failures - 1), max(MAX_RETRY, floor))
    if isinstance(error, Busy):
        pause = max(pause, error.retry_after)
    source.next_at = now + pause
    source.problem = str(error)
    return pause


def note_answer(source, now: float) -> None:
    source.failures = 0
    source.problem = ""
    source.answered = now
    source.next_at = now + source.period


class NewsStore:
    listed = True                   # has entries in the `sources` list

    def __init__(self, sources: list[NewsSource], switched_off=(), clock=time.time,
                 fetcher: Fetcher | None = None, switched_on=()):
        self.sources = list(sources)
        self.fetcher = fetcher or Fetcher()
        self._clock = clock
        self._off_list = set(switched_off or ())        # the setting `news_off`
        self._on_list = set(switched_on or ())          # the setting `news_on` (opt-in sources)
        self._off = self._disabled()
        self._items: dict[str, NewsItem] = {}       # by id
        self._by_key: dict[str, str] = {}           # press: link -> the id of the item that holds it
        self._words: dict[str, frozenset[str]] = {}  # press: id -> significant words
        self._numbers: dict[str, frozenset[str]] = {}  # press: id -> the numbers its headline names
        # Press stories pushed out by the ceiling (or by their feed's own cap): not taken in again at the
        # feed's next answer.
        self._pushed_out: dict[str, None] = {}
        self._task: asyncio.Task | None = None
        self._poke = asyncio.Event()
        self.rev = 0
        self.merged = 0                 # stories found in a second feed and folded in (for the report)
        self.on_change = None
        self.world = None               # the engine's world: the ships a sinking may be placed at
        self._ship_task: asyncio.Task | None = None
        self._ship_poke = asyncio.Event()
        self._quick_until = float("-inf")       # look every second until then (ships_changed)
        self._names_at = float("-inf")
        self._names: dict[str, list[str]] = {}   # normalised ship name -> ids held
        # Which items the user has read: in memory only unless the engine hands
        # over one kept in the data folder ("News on the map").
        self.marks = ReadMarks(None)
        # The last answer of busiest(), with what it was made from (the busiest view and the map's rings both
        # ask; asked again with nothing changed, the count is not made again). In memory only.
        self._busy_memo: tuple[object, tuple, dict] | None = None

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    def source_ids(self) -> list[str]:
        return [source.id for source in self.sources]

    async def start(self) -> None:
        if self._task is not None:
            return
        now = self._clock()
        for source in self.sources:
            self._rest(source, now)
            source.filled = False       # its next answer is the fill again
        self._expire(now)
        self._place_all()
        self._prune_marks()
        self.fetcher.join(self)
        self.rev += 1                   # from nothing to what is held: a change a window can see
        self._task = asyncio.create_task(self._run())
        self._ship_task = asyncio.create_task(self._keep_ships_placed())

    async def stop(self) -> None:
        task, self._task = self._task, None
        ship_task, self._ship_task = self._ship_task, None
        for running in (task, ship_task):
            if running is not None:
                running.cancel()
                await asyncio.gather(running, return_exceptions=True)
        # The connections close unless the market figures are still using the queue.
        await self.fetcher.leave(self)
        for source in self.sources:
            source.state, source.detail = "off", ""
        self._busy_memo = None

    def set_switches(self, switched_off, switched_on=None) -> None:
        """The settings `news_off` and `news_on` (None: `news_on` unchanged): take effect at once."""
        self._off_list = set(switched_off or ())
        if switched_on is not None:
            self._on_list = set(switched_on or ())
        off = self._disabled()
        if off == self._off:
            return
        self._off = off
        for source in self.sources:
            if not self._enabled(source):
                source.state, source.detail = "off", ""
            elif self.running and source.state == "off":
                self._rest(source, self._clock())
                source.filled = False
        if self.running:
            self._changed()
            self._poke.set()

    def status(self) -> list[dict]:
        now = self._clock()
        counts: dict[str, int] = {}
        if self.running:
            for item in self._visible():
                counts[item.source_id] = counts.get(item.source_id, 0) + 1
        entries = []
        for source in self.sources:
            shown = self.running and self._enabled(source)
            count = counts.get(source.id, 0)
            if source.kind == "oil":
                count = 1 if shown and getattr(source, "oil", None) else 0
            elif source.kind == "diesel":
                count = 1 if shown and getattr(source, "reading", None) is not None else 0
            elif source.kind == "world":
                count = sum(len(group["events"]) for day in self._world_days(source)
                            for group in day["groups"]) if shown else 0
            entries.append({
                "id": source.id, "label": source.label, "kind": "news",
                "state": source.state if shown else "off", "detail": source.detail if shown else "",
                "count": count,
                "age": int(now - source.answered) if shown and source.answered is not None else None,
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_detail,
                "enabled": self._enabled(source), "opt_in": bool(getattr(source, "opt_in", False)),
            })
        return entries

    def source_of(self, source_id: str) -> NewsSource | None:
        """The object of one source, by its id (the Travel advice panel reads EASA's, NGA's and UKMTO's)."""
        return next((source for source in self.sources if source.id == source_id), None)

    def wake(self) -> None:
        """Look again at once (the Travel advice panel finished asking one of these sources)."""
        if self.running:
            self._poke.set()

    def enabled(self, source: NewsSource) -> bool:
        """Is the source switched on in the settings `news_off` and `news_on` (whether or not News is on)?"""
        return self._enabled(source)

    def oil_source(self) -> NewsSource | None:
        """The one object that holds the Brent price (None with --source
        none). The market figures take their `brent` from it, whether or not
        the News layer is on or the source is switched off in `news_off`."""
        return next((source for source in self.sources if source.kind == "oil"), None)

    def runs(self, source: NewsSource) -> bool:
        """Is this store asking that source at present? (When it is not, the
        market figures ask the Brent page themselves.)"""
        return self.running and self._enabled(source)

    def oil(self) -> dict | None:
        if not self.running:
            return None
        for source in self.sources:
            if source.kind == "oil" and self._enabled(source):
                figure = getattr(source, "oil", None)
                return dict(figure) if figure else None
        return None

    def diesel(self) -> dict | None:
        """The US diesel price as a market FIGURE, or None (the layer or the source is off, nothing is held, or
        the figure is too old: sources/diesel.py)."""
        if not self.running:
            return None
        for source in self.sources:
            if source.kind == "diesel" and self._enabled(source):
                made = getattr(source, "figure", None)
                return made(self._clock()) if callable(made) else None
        return None

    def listing(self, bbox=None, tag: str | None = None, map_only: bool = False,
                limit: int = CEILING, group: str | None = None) -> dict:
        """GET /api/news. With `group` ("trucking"), only that group's items, its tags counted among them,
        and the diesel price; without, the answer is as it always was."""
        if not self.running:
            return off_listing(group)
        held = self._sorted()
        if group is not None:
            members = GROUP_IDS.get(group, frozenset())
            held = [item for item in held if item.source_id in members]
        counts = {tag_id: 0 for tag_id, _label in TAGS}
        for item in held:
            for own in item.tags:
                counts[own] += 1
        chosen = [item for item in held
                  if (tag is None or tag in item.tags)
                  and (not map_only or item.ping)
                  and (bbox is None or item.inside(bbox))]
        answer = {"on": True, "rev": self.rev, "total": len(held),
                  "items": [item.row(self._read(item)) for item in chosen[:limit]],
                  "tags": [[tag_id, label, counts[tag_id]] for tag_id, label in TAGS],
                  "oil": self.oil()}
        if group is not None:
            answer.update(group=group, diesel=self.diesel())
        return answer

    def area(self, bbox, keywords, lists: str = "none") -> dict:
        """POST /api/news/area (docs/ARCHITECTURE.md, "News for an area"): the
        items held that name one of the keywords of the view, or whose own
        position lies in it, newest first; each with the keywords it named,
        and one pin per item at its own position in the view or at the most
        precise place it named. Nobody is asked: only what is held is matched."""
        found = find_in_area(self._visible(), keywords, bbox) if self.running else []
        items, pins = [], []
        for one in found:
            read = self._read(one.item)
            items.append({**one.item.row(read), "area": {"why": list(one.why), "in_view": one.in_view,
                                                         "at": one.at}})
            pin = one.item.pin(read)
            pin[1], pin[2] = one.lat, one.lon
            pins.append(pin)
        return {"on": self.running, "bbox": list(bbox), "keywords": [keyword.wire() for keyword in keywords],
                "lists": lists, "online": False, "total": len(found), "items": items, "pins": pins}

    def near(self, lat: float, lon: float, km: float, names=(), most: int = 5) -> list[list]:
        """The items held whose own position lies within `km` of a point, or
        whose title names one of `names` (normalised, whole words), newest
        first, as [id, title, km or None]: the port and airport card's "news
        near" ("Ports and airports on the map"). Nothing is asked."""
        if not self.running:
            return []
        from ..placedb import km_between, normalise
        found = []
        for item in self._sorted():
            distance = None
            if item.lat is not None and item.lon is not None:
                distance = km_between(lat, lon, item.lat, item.lon)
                if distance > km:
                    distance = None
            if distance is None:
                title = f" {normalise(item.title or '')} "
                if not any(name and f" {name} " in title for name in names):
                    continue
            found.append([item.id, item.title, None if distance is None else round(distance, 1)])
            if len(found) >= most:
                break
        return found

    def country(self, matcher, mine, point, inside, most: int = 30) -> dict:
        """A country's card ("Countries", "The card"): the items held whose own
        position lies in the country (`inside(lat, lon)`), or whose words name
        it, newest first. `matcher`: every country's names in one AreaMatcher
        (matched as "News for an area" matches, so that a name inside a longer
        one, "Samoa" in "American Samoa", is the longer one's); `mine`: the
        indexes of its keywords that are this country's (engine/countrycard.py).
        {"count": how many in all, "rows": at most `most` of them, each [id,
        title, publisher, published, lat, lon, how]}: its own position, else
        the country's `point` (lat, lon); `how` "in" (its position) or "names".
        Nothing is asked."""
        if not self.running:
            return {"count": 0, "rows": []}
        rows, count = [], 0
        for item in self._sorted():
            own = item.lat is not None and item.lon is not None
            lies_in = own and inside(item.lat, item.lon)
            if not lies_in and not mine.intersection(matcher.find(area_texts(item))):
                continue
            count += 1
            if len(rows) < most:
                lat, lon = (item.lat, item.lon) if own else point
                rows.append([item.id, item.title, item.source, item.published, lat, lon, "in" if lies_in else "names"])
        return {"count": count, "rows": rows}

    def busy_pending(self, busy, off=()) -> list[tuple]:
        """What engine/news/busiest.py has still to work out (taken now, worked out in a thread)."""
        return busy.pending(self._visible(), self._clock(), frozenset(off or ())) if self.running else []

    def busiest(self, busy, off=(), lists: str = "none") -> dict:
        """GET /api/news/busiest (docs/ARCHITECTURE.md, "Busiest places in the news"): the places with the
        most stories held of the last 24 hours, from the sources switched on, with the topics `off` left out.
        Nothing is asked."""
        if not self.running:
            return busiest_off(lists)
        now = self._clock()
        off = frozenset(off or ())
        # The same news, topics, lists, sources and counting within the same minute: the same answer (the 24
        # hours slide on, so a new minute counts again).
        key = (self.rev, off, lists, frozenset(self._off), int(now // BUSY_MEMO_SECONDS))
        memo = self._busy_memo
        if memo is not None and memo[0] is busy and memo[1] == key:
            return memo[2]
        answer = {"on": True, "rev": self.rev, "lists": lists, **busy.tally(self._visible(), now, off)}
        self._busy_memo = (busy, key, answer)
        return answer

    def busy_place(self, busy, key: str, off=(), lists: str = "none") -> dict | None:
        """GET /api/news/busiest/<key>: one place's stories of the last 24 hours, newest first, in the shape
        of POST /api/news/area (the window shows them the same way). Each row's `area` says how it counts:
        "in" (its own position lies in the country), "names", "port" (at a port just off its coast) or "at"
        (placed at the named water). One pin per story, at its own position when it lies at the place,
        else at the place's point; none for a sinking ship's story (it keeps its marker). None for a key
        that is no place, or while the layer is off."""
        if not self.running:
            return None
        found = busy.place(self._visible(), key, self._clock(), frozenset(off or ()))
        if found is None:
            return None
        place = found["place"]
        items, pins = [], []
        for item, how in found["found"][:BUSY_ROWS_MOST]:
            read = self._read(item)
            own = item.lat is not None and item.lon is not None and how != "names"
            lat, lon = (item.lat, item.lon) if own else (place["lat"], place["lon"])
            items.append({**item.row(read), "area": {"why": [place["name"]] if how == "names" else [],
                                                     "in_view": how == "in", "at": "own" if own else place["name"],
                                                     "how": how}})
            if not item.sinking:
                pin = item.pin(read)
                pin[1], pin[2] = lat, lon
                pins.append(pin)
        return {"on": True, "bbox": list(place["bbox"]),
                "keywords": [{"name": place["name"], "kind": "country" if place["kind"] == "country" else "sea"}],
                "lists": lists, "online": False, "place": place, "total": found["total"], "items": items,
                "pins": pins}

    # ---------------------------------------------------- World today (news/worldtoday.py)

    def world_source(self) -> NewsSource | None:
        """The one source of kind "world" (World today), or None (--source none)."""
        return next((source for source in self.sources if source.kind == "world"), None)

    def _world_days(self, source: NewsSource | None = None) -> list[dict]:
        """The days held that are shown now: the layer on, the source switched on, today (UTC, by the
        store's clock) and the days kept before it; newest first."""
        source = source or self.world_source()
        if not self.running or source is None or not self._enabled(source):
            return []
        first, last = world_window(today_of(self._clock()))
        return [day for day in (getattr(source, "days", None) or ())
                if first.isoformat() <= day["day"] <= last.isoformat()]

    def world_events(self) -> list[dict]:
        """Every event of the days shown (taken on the engine's loop; their places are worked out in a thread)."""
        return [event for day in self._world_days() for group in day["groups"] for event in group["events"]]

    def world_today(self, places, lists: str = "none") -> dict:
        """GET /api/news/world (docs/ARCHITECTURE.md, "World today from Wikipedia"): the days held, newest first,
        each event with the places it names and its marker (`places`: a worldtoday.WorldPlaces, its events
        prepared). No address is in it. Nobody is asked."""
        now = self._clock()
        source = self.world_source()
        enabled = source is not None and self._enabled(source)
        if not self.running:
            return world_off(enabled, now, lists)
        days = []
        for day in self._world_days(source):
            groups, count = [], 0
            for group in day["groups"]:
                events = []
                for event in group["events"]:
                    found = places.of(event) if places is not None else {"places": [], "pin": None}
                    events.append({
                        "id": event["id"], "text": event["text"], "cited": list(event["cited"]),
                        "topics": [[topic[0], topic[1] is not None] for topic in event["topics"]],
                        "links": [[link[0], index] for index, link in enumerate(event["links"])],
                        "places": [dict(place) for place in found["places"]], "pin": found["pin"]})
                count += len(events)
                groups.append({"name": group["name"], "events": events})
            days.append({"day": day["day"], "events": count, "groups": groups})
        state = WORLD_STATES.get(source.state, "waiting") if enabled else "off"
        return {"on": True, "rev": self.rev, "enabled": enabled, "state": state,
                "detail": source.detail if enabled else "",
                "read": source.answered if enabled and source.answered is not None else None,
                "today": today_of(now).isoformat(), "lists": lists, "days": days, "credit": dict(WORLD_CREDIT)}

    def world_address(self, which) -> str | None:
        """The page POST /api/open {"world": which} may open, built by the engine: "portal", "licence",
        "page:<day held>", or "<event id>/link:<n>" or "/topic:<n>" (an article the event held links). None for
        anything else, while the layer is off, or while the source is switched off."""
        if not isinstance(which, str) or not self.running:
            return None
        source = self.world_source()
        if source is None or not self._enabled(source):
            return None
        if which == "portal":
            return WORLD_PORTAL
        if which == "licence":
            return WORLD_LICENCE_LINK
        found = _WORLD_OPEN.match(which)
        if found is None:
            return None
        days = self._world_days(source)
        if found.group(1):
            return next((day["page"] for day in days if day["day"] == found.group(1)), None)
        event = next((event for day in days for group in day["groups"] for event in group["events"]
                      if event["id"] == found.group(2)), None)
        if event is None:
            return None
        listed = event["links"] if found.group(3) == "link" else event["topics"]
        index = int(found.group(4))
        if index >= len(listed):
            return None
        title = listed[index][1]
        return world_article(title) if title else None

    def world_brief(self, places=None, days: int = 2):
        """World today as plain text, for the World briefing (engine/briefing): the
        newest `days` days held, each with its page's address for the credit, each event's words, topics,
        place names and country keys; also "keys" (every place's key: countries, towns "p:..." and waters
        "w:...", for putting press headlines under a theme) and "spot" (its first place, {"name", "lat", "lon",
        "bbox"}, or None, for "Show on the map"). Whatever is made from it must say "Text from Wikipedia, CC BY-SA
        4.0" with the day's page. The same shape with no day and no "read" while the layer is off or the source
        switched off."""
        source = self.world_source()
        brief = {"source": WORLD_SOURCE_NAME, "by": WORLD_BY, "licence": WORLD_LICENCE,
                 "licence_link": WORLD_LICENCE_LINK, "read": None, "days": []}
        if source is None or not self.running or not self._enabled(source):
            return brief
        held = self._world_days(source)[:max(0, int(days))]
        out = []
        for day in held:
            groups = []
            for group in day["groups"]:
                events = []
                for event in group["events"]:
                    found = places.of(event) if places is not None else {"places": []}
                    first = found["places"][0] if found["places"] else None
                    spot = ({"name": first["name"], "lat": first["lat"], "lon": first["lon"], "bbox": first.get("bbox")}
                            if first else None)
                    events.append({"text": event["text"], "topics": [topic[0] for topic in event["topics"]],
                                   "places": [place["name"] for place in found["places"]],
                                   "countries": [place["key"] for place in found["places"]
                                                 if place["kind"] == "country"],
                                   "keys": [place["key"] for place in found["places"]], "spot": spot})
                groups.append({"name": group["name"], "events": events})
            out.append({"day": day["day"], "page": day["page"], "groups": groups})
        return {**brief, "read": source.answered, "days": out}

    def brief_items(self) -> list[NewsItem]:
        """The items held from the sources switched on, newest first, for the World briefing: it turns only
        official items into facts (its own allow-list); press items are matched to its themes by app.py and
        never reach the model. Nothing while the layer is off."""
        return self._sorted() if self.running else []

    def watch_items(self) -> list[NewsItem]:
        """The items held from the sources switched on, newest first, for the watched areas
        (engine/news/watched.py). Nothing while the layer is off."""
        return self._sorted() if self.running else []

    def answered_ids(self) -> set[str]:
        """The ids of the sources switched on that have answered since the engine started: an item of one
        of them that is not held any more has left the news (the rule of the read marks)."""
        return {source.id for source in self.sources if source.answered is not None and self._enabled(source)}

    def held_ids(self) -> frozenset[str]:
        """The ids of every item held, those of sources switched off too (they come back when switched on)."""
        return frozenset(self._items)

    def holds(self, item_id: str) -> bool:
        return item_id in self._items

    def rows_of(self, ids) -> list[dict]:
        """The ROWs of the items of `ids` that are on show now (by the rule of get()), in that order."""
        return [item.row(self._read(item)) for item_id in ids if (item := self._held(item_id)) is not None]

    def waiting(self) -> bool:
        """The layer is on and a source switched on has not answered yet: more may come."""
        return self.running and any(self._enabled(source) and source.state == "connecting"
                                    for source in self.sources)

    def press_link(self, source_id: str, link: str) -> str | None:
        """A press story's address kept by a World briefing, checked again before it is opened or its
        headline shown: its source is still a press source of this store and switched on, and the address
        passes link_allowed for that source's hosts. None otherwise. (The layer need not be on.)"""
        if not isinstance(source_id, str) or not isinstance(link, str):
            return None
        source = self.source_of(source_id)
        if source is None or getattr(source, "kind", "") != "press" or not self._enabled(source):
            return None
        return link if link_allowed(link, self._link_hosts(source_id)) else None

    def get(self, item_id: str) -> dict | None:
        item = self._held(item_id)
        return item.full(self._read(item)) if item is not None else None

    def item(self, item_id: str) -> NewsItem | None:
        """The item itself, by the same rule as get(): the layer on, the item held, its source not
        switched off (the TL;DR reads it: news/tldr)."""
        return self._held(item_id)

    def link_of(self, item_id: str) -> str | None:
        """The page the engine may open for this item: only the address it
        holds itself, checked once more before it is used."""
        item = self._held(item_id)
        if item is None or not item.link:
            return None
        if not link_allowed(item.link, self._link_hosts(item.source_id)):
            return None
        return item.link

    def message(self) -> dict:
        if not self.running:
            return {**OFF_MESSAGE, "alerts": [], "sinkings": []}
        held = self._sorted()
        # At most PINS_MAX pins: the most severe kept first, then the newest
        # (the window's own ranking, "News on the map", 1), so an older severe
        # pin is never pushed out by newer milder ones; sent newest first.
        pinned = [item for item in held if item.ping and not item.sinking]
        kept = {id(item) for item in sorted(pinned, key=lambda item: -item.severity)[:PINS_MAX]}
        pins = [item.pin(self._read(item)) for item in pinned if id(item) in kept]
        sinkings = [item.sink(self._read(item)) for item in held
                    if item.sinking and item.lat is not None][:SINKINGS_MAX]
        return {"t": "news", "rev": self.rev, "total": len(held), "pins": pins, "oil": self.oil(),
                "alerts": [item.alert() for item in self.alerts()], "sinkings": sinkings}

    def alerts(self) -> list[NewsItem]:
        """The items that alert now: arrived NEW (not in a source's first
        answer), serious or about a sinking, taken in within ALERT_SECONDS,
        and published at most ALERT_STALE_SECONDS before they arrived.
        Newest arrival first."""
        if not self.running:
            return []
        now = self._clock()
        chosen = [item for item in self._visible()
                  if item.arrival == "new" and item.seen is not None
                  and (item.severity >= ALERT_SEVERITY or item.sinking)
                  and now - item.seen <= ALERT_SECONDS
                  and item.seen - item.published <= ALERT_STALE_SECONDS]
        chosen.sort(key=lambda item: (-item.seen, item.id))
        return chosen[:ALERTS_MAX]

    def mark_read(self, ids) -> list[str]:
        """POST /api/news/read: each id held and shown now is marked read at
        its present severity. Answers the ids that are read now (those not
        held are left out). A change a window can see moves `rev` on."""
        now, read, changed = self._clock(), [], False
        for item_id in ids:
            item = self._held(item_id)
            if item is None:
                continue
            changed = self.marks.mark(item.id, item.severity, now) or changed
            read.append(item.id)
        if changed:
            self._changed()
        return read

    def ships_changed(self) -> None:
        """The Ships layer was switched (or a test wants it now): place the sinkings again soon."""
        self._names_at = float("-inf")
        self._quick_until = time.monotonic() + SHIP_QUICK_SECONDS
        self._ship_poke.set()

    # ---------------------------------------------------------------- inside

    def _rest(self, source: NewsSource, now: float) -> None:
        """The state of a source that is not being asked this moment, as the
        layer comes on. One that failed and is still waiting for its next
        try says so (it is not "still loading"): switching the layer off
        and on must not hide that a source does not answer."""
        if not self._enabled(source):
            source.state, source.detail = "off", ""
        elif source.failures and source.problem and source.next_at > now:
            source.state = "stale" if source.answered is not None else "error"
            source.detail = (f"{source.label}: {source.problem}; "
                             f"trying again in {_minutes(source.next_at - now)}")
        else:
            source.state, source.detail = ("live" if source.answered is not None else "connecting"), ""

    def _read(self, item: NewsItem) -> bool:
        """Read: marked at a severity at least its own now (worse news is unread again)."""
        return self.marks.is_read(item.id, item.severity)

    def _prune_marks(self) -> None:
        """The items gone from a source that has answered since the engine
        started, and is switched on, are forgotten by the read marks. A mark
        of a source that has not answered yet stays: its item may come back."""
        answered = self.answered_ids()
        if not answered or not len(self.marks):
            return
        gone = [item_id for item_id in self.marks.ids()
                if item_id.split(":")[1] in answered and item_id not in self._items]
        if gone:
            self.marks.forget(gone)

    def _disabled(self) -> set[str]:
        """The ids of the sources switched off: named in `news_off`, or opt-in
        and not named in `news_on` (docs/ARCHITECTURE.md, "Status entries and
        settings"). An id in `news_off` that no source has stays in the set
        too: its items, if any were held, stay out of sight."""
        off = set(self._off_list)
        for source in self.sources:
            if getattr(source, "opt_in", False) and source.id not in self._on_list:
                off.add(source.id)
        return off

    def _enabled(self, source: NewsSource) -> bool:
        return source.id not in self._off

    def _link_hosts(self, source_id: str) -> tuple[str, ...]:
        for source in self.sources:
            if source.id == source_id:
                return tuple(source.link_hosts)
        return ()

    def _visible(self) -> list[NewsItem]:
        """What is held from the sources that are not switched off."""
        if not self._off:
            return list(self._items.values())
        return [item for item in self._items.values() if item.source_id not in self._off]

    def _sorted(self) -> list[NewsItem]:
        return sorted(self._visible(), key=lambda item: (-item.published, item.id))

    def _held(self, item_id) -> NewsItem | None:
        if not self.running or not isinstance(item_id, str):
            return None
        item = self._items.get(item_id)
        if item is None or item.source_id in self._off:
            return None
        return item

    # ---------------------------------------------------- arrival and placement

    @staticmethod
    def _mark(item: NewsItem, source: NewsSource, now: float) -> None:
        """An item taken in for the first time: the fill, or new."""
        item.arrival = "new" if source.filled else "fill"
        item.seen = now

    @staticmethod
    def _carry(held: NewsItem, item: NewsItem) -> None:
        """An item already held comes again (changed, or told earlier by
        another): it keeps its arrival mark, and a ship placement it had."""
        item.arrival, item.seen = held.arrival, held.seen
        if (item.sinking and held.placement == "ship" and item.located != "source"
                and (item.placement != "ship" or item.ship_id == held.ship_id)):
            item.lat, item.lon, item.located, item.place = held.lat, held.lon, held.located, held.place
            item.placement, item.ship_id = held.placement, held.ship_id
            item.ship_name, item.ship_ts = held.ship_name, held.ship_ts

    def _ship_index(self) -> dict[str, list[str]]:
        """Normalised name -> ids of the ships the world holds (made at most once a second)."""
        if self.world is None:
            return {}
        now = time.monotonic()
        if now - self._names_at >= 1.0:
            names: dict[str, list[str]] = {}
            for object_id, item in list(self.world.items.items()):
                if item[I_KIND] == KIND_SHIP and isinstance(item[I_NAME], str):
                    key = _normalise(item[I_NAME])
                    if key:
                        names.setdefault(key, []).append(object_id)
            self._names, self._names_at = names, now
        return self._names

    def _ship_named(self, title: str, spot: tuple[float, float] | None = None) -> list | None:
        """The one ship held that the headline names, as its ITEM, or None
        (no name, a name not held, a name two ships carry, or two names held).
        The engine holds only some of the world's ships, so a name may be
        another ship's (REVIEWED: "ferry Star sinks" was pinned to a tanker
        STAR on another ocean). So a name of ONE word is taken only when the
        headline also names a place (`spot`) and the ship is within
        ONE_WORD_NAME_KM of it, and a longer name is not taken when the ship
        is more than NAMED_SHIP_KM from the place the headline names."""
        names = self._ship_index()
        if not names:
            return None
        held = {}
        for written in ship_names(title):
            key = _normalise(written)
            if names.get(key):
                held[key] = (written, names[key])
        if len(held) != 1:
            return None
        written, ids = next(iter(held.values()))
        if len(ids) != 1:
            return None
        ship = self.world.items.get(ids[0])
        if ship is None:
            return None
        one_word = len(written.split()) == 1
        if spot is None:
            return None if one_word else ship
        apart = _km(spot[0], spot[1], ship[I_LAT], ship[I_LON])
        return ship if apart <= (ONE_WORD_NAME_KM if one_word else NAMED_SHIP_KM) else None

    def _place(self, item: NewsItem) -> bool:
        """Work out where a sinking item stands. True when that changed in a
        way a window should hear of (another placement, or the ship moved
        more than SHIP_MOVED_KM)."""
        if not item.sinking:
            item.placement = item.ship_id = item.ship_name = item.ship_ts = None
            return False
        before = (item.placement, item.ship_id, item.lat, item.lon)
        if item.located == "source":
            item.placement, item.ship_id, item.ship_name, item.ship_ts = "source", None, None, None
            return before[0] != "source"
        spot = (item.spot_lat, item.spot_lon) if item.spot_lat is not None and item.spot_lon is not None else None
        ship = self._ship_named(item.title, spot)
        if ship is not None:
            lat, lon = ship[I_LAT], ship[I_LON]
            moved = (item.lat is None or item.placement != "ship" or item.ship_id != ship[0]
                     or _km(item.lat, item.lon, lat, lon) > SHIP_MOVED_KM)
            if moved:
                item.lat, item.lon = lat, lon
            item.located, item.place = "ship", ship[I_NAME]
            item.placement, item.ship_id, item.ship_name, item.ship_ts = "ship", ship[0], ship[I_NAME], ship[I_TS]
            return moved
        if item.placement == "ship":
            return False                # its LAST known position stays
        if item.located == "headline" and item.lat is not None:
            item.placement = "area" if is_area(item.place) else "headline"
        else:
            item.placement = "list"
        item.ship_id = item.ship_name = item.ship_ts = None
        return (item.placement, item.ship_id, item.lat, item.lon) != before

    def _place_all(self) -> bool:
        changed = False
        for item in list(self._items.values()):
            if item.sinking:
                changed = self._place(item) or changed
        return changed

    async def _keep_ships_placed(self) -> None:
        """Every SHIP_PLACE_SECONDS (or at once when poked): the ship
        placements follow their ships, and a ship that turned up takes in
        the items that name it."""
        try:
            while True:
                self._ship_poke.clear()
                quick = time.monotonic() < self._quick_until
                try:
                    async with asyncio.timeout(1.0 if quick else SHIP_PLACE_SECONDS):
                        await self._ship_poke.wait()
                except TimeoutError:
                    pass
                if self._place_all():
                    self._changed()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("placing the sinking ships stopped")

    def _changed(self) -> None:
        self.rev += 1
        if self.on_change is not None:
            try:
                self.on_change()
            except Exception:
                log.exception("the news store's on_change failed")

    async def _prepare(self) -> None:
        """A source that keeps a last good copy on disk (World today) reads it once, when it is first run."""
        for source in self.sources:
            prepare = getattr(source, "prepare", None)
            if prepare is None or getattr(source, "_prepared", True) or not self._enabled(source):
                continue
            try:
                took = await prepare(self._clock())
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("news source %s: its kept copy could not be read", source.id)
                continue
            if took:
                self._rest(source, self._clock())
            if getattr(source, "world_changed", False):
                source.world_changed = False
                self._changed()

    async def _run(self) -> None:
        try:
            while True:
                await self._prepare()
                now = self._clock()
                adopted = self._adopt(now)
                if self._expire(now) or adopted:
                    self._prune_marks()
                    self._changed()
                due = [source for source in self.sources
                       if self._enabled(source) and source.next_at <= now and not getattr(source, "asking", False)]
                if not due:
                    # (A source the Travel advice panel is asking is left out: `wake` ends the wait when
                    # that is done.)
                    waits = [source.next_at - now for source in self.sources
                             if self._enabled(source) and not getattr(source, "asking", False)]
                    self._poke.clear()
                    try:
                        async with asyncio.timeout(max(0.05, min([IDLE_SECONDS, *waits]))):
                            await self._poke.wait()
                    except TimeoutError:
                        pass
                    continue
                await self._poll(min(due, key=lambda source: source.next_at))
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the news store stopped")
            for source in self.sources:
                if source.state != "off":
                    source.state, source.detail = "error", "News: stopped after an unexpected fault"

    def _adopt(self, now: float) -> bool:
        """Take in what the Travel advice panel's own asking brought (see base.py) for the sources this store
        runs: as a first answer (a fill: never an alert). True when a window could see a difference."""
        changed = False
        for source in self.sources:
            handed = getattr(source, "handed", None)
            if handed is None or not self._enabled(source):
                continue
            source.handed = None
            kept = [item for item in handed if isinstance(item, NewsItem) and item.source_id == source.id]
            before = self._signature()
            source.filled = False
            self._take(source, kept, now)
            source.filled = True
            if source.answered is not None and not source.problem:
                source.state, source.detail = "live", ""
            changed = self._signature() != before or changed
        return changed

    async def _poll(self, source: NewsSource) -> None:
        """Ask one source, in its turn, and take in what it answers."""
        source.requests += 1
        source.asking = True
        try:
            items = await source.fetch(self.fetcher, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("news source %s failed", source.id)
                error = SourceError("its answer could not be read")
            pause = note_failure(source, error, self._clock())
            # An older answer is still on show (stale), or there is nothing (error).
            source.state = "stale" if source.answered is not None else "error"
            source.detail = f"{source.label}: {error}; trying again in {_minutes(pause)}"
            log.warning("news source %s failed: %s (next try in %d s)", source.id, error, pause)
            # The oil or diesel price was taken off show (a figure that could not be believed).
            if self._flagged(source):
                self._changed()
            return
        finally:
            source.asking = False
        now = self._clock()
        note_answer(source, now)
        source.handed = None            # this answer is newer than anything handed over before it
        source.state, source.detail = "live", ""
        before = self._signature()
        if items is not None:
            kept = [item for item in items if isinstance(item, NewsItem) and item.source_id == source.id]
            self._take(source, kept, now)
        source.filled = True            # what it brings from now on arrived while the layer was on
        self._expire(now)
        changed = self._signature() != before
        if self._flagged(source):
            changed = True                    # the oil or diesel price, or World today's days (no items)
        self._prune_marks()
        if changed:
            self._changed()

    @staticmethod
    def _flagged(source: NewsSource) -> bool:
        """Did something of the source that is no item change (CHANGE_FLAGS)? The flags are lowered."""
        flagged = False
        for flag in CHANGE_FLAGS:
            if getattr(source, flag, False):
                setattr(source, flag, False)
                flagged = True
        return flagged

    def _signature(self) -> tuple:
        """Everything a window could see of the list, to tell whether an answer changed it."""
        return tuple((item.id, item.title, tuple(item.also), item.published, item.severity,
                      item.lat, item.lon, item.text, item.link, tuple(item.tags), item.credit,
                      item.placement)
                     for item in self._items.values())

    def _take(self, source: NewsSource, items: list[NewsItem], now: float) -> bool:
        """Fold one answer into the list. True when a window could see a difference."""
        changed = False
        if source.keeps == "replace":
            listed = {item.id for item in items}
            for held_id in [i for i, held in self._items.items()
                            if held.source_id == source.id and i not in listed]:
                self._drop(held_id)
                changed = True
            for item in items:
                held = self._items.get(item.id)
                self._place(item)
                if held is None:
                    self._mark(item, source, now)
                else:
                    self._carry(held, item)
                if held is None or held.full() != item.full() or held.link != item.link:
                    self._items[item.id] = item
                    changed = True
            return self._trim() or changed
        # A press feed: the oldest first, so that of two tellings the earlier is the one kept.
        for item in sorted(items, key=lambda entry: entry.published):
            if (item.leaves is not None and item.leaves <= now) or item.key in self._pushed_out:
                continue
            holder_id = self._by_key.get(item.key)
            holder = self._items.get(holder_id) if holder_id else None
            if holder is not None:
                if holder.source_id == item.source_id:
                    if holder.key == item.key and holder.title != item.title:
                        # The publisher changed its headline: show it as it now stands.
                        fresh = item
                        fresh.id, fresh.also, fresh.published = holder.id, holder.also, holder.published
                        if holder.also:
                            # Another publisher's telling may have lifted it: a lift is never lowered.
                            fresh.severity = max(fresh.severity, holder.severity)
                        self._place(fresh)
                        self._carry(holder, fresh)
                        self._items[holder.id] = fresh
                        self._words[holder.id] = significant_words(fresh.title)
                        self._numbers[holder.id] = numbers_in(fresh.title)
                        changed = True
                else:
                    if (item.source not in holder.also and item.source != holder.source
                            and len(holder.also) < ALSO_MAX):
                        holder.also.append(item.source)
                        changed = True
                    changed = self._worse(holder, item.severity, source, now) or changed
                continue
            words = significant_words(item.title)
            twin = self._twin(item, words)
            self._place(item)
            if twin is None:
                self._mark(item, source, now)
                self._add(item, words)
            elif twin.published <= item.published:
                # Told before (mostly by another publisher): that telling stays, this name is added.
                if (item.source != twin.source and item.source not in twin.also
                        and len(twin.also) < ALSO_MAX):
                    twin.also.append(item.source)
                # ... and the worse of the two severities is kept (a regional feed's telling is capped at 1).
                self._worse(twin, item.severity, source, now)
                self._by_key[item.key] = twin.id
                self.merged += 1
            else:
                # This telling is the earlier one: it takes the other's place.
                item.also = [name for name in [twin.source, *twin.also]
                             if name != item.source][:ALSO_MAX]
                item.arrival, item.seen = twin.arrival, twin.seen     # the same story: no second alert
                # ... unless this telling is the worse one, and lifts the story to an alert: then it
                # alerts once, now (the worse of the two severities is kept).
                before, item.severity = twin.severity, max(item.severity, twin.severity)
                if before < ALERT_SEVERITY <= item.severity and source.filled:
                    item.arrival, item.seen = "new", now
                # ... and the same id: the windows know an alert, a selection and
                # a pin by it (REVIEWED: a new id flashed the story a second time,
                # and left a row in the banner pointing at an item no longer held).
                item.id = twin.id
                keys = [key for key, held_id in self._by_key.items() if held_id == twin.id]
                self._drop(twin.id)
                self._add(item, words)
                for key in keys:
                    self._by_key[key] = item.id
                self.merged += 1
            changed = True
        return self._trim() or changed

    def _worse(self, kept: NewsItem, severity: int, source: NewsSource, now: float) -> bool:
        """Another telling of a story held came, of this severity: the story keeps the worse of the two.
        When that lifts it to an alert, and the worse telling arrived new, it alerts once, now. True when
        the severity changed. A lower telling never lowers it."""
        if severity <= kept.severity:
            return False
        before, kept.severity = kept.severity, severity
        if before < ALERT_SEVERITY <= severity and source.filled:
            kept.arrival, kept.seen = "new", now
        return True

    def _twin(self, item: NewsItem, words: frozenset[str]) -> NewsItem | None:
        """A press story already held that tells the same thing: from another
        publisher, or the same publisher's own second telling."""
        numbers = numbers_in(item.title)        # once per new story (3,000 may be held)
        general = {source.id for source in self.sources if getattr(source, "general", False)}
        trucking = GROUP_IDS["trucking"]
        for held_id, held_words in self._words.items():
            held = self._items[held_id]
            if (item.source_id in trucking) != (held.source_id in trucking):
                # A US trucking telling and another publisher's are never one item: the earlier would take the
                # other's place (same id, its own source), and the story would leave the US trucking part, or a
                # telling from outside it would be shown there. Each stays an item of its own.
                continue
            own = held.source == item.source or held.source_id == item.source_id
            apart = abs(held.published - item.published)
            if apart > (OWN_SECONDS if own else MERGE_SECONDS):
                continue
            if item.spot is not None and held.spot is not None and item.spot != held.spot:
                continue                # a walkout at one port is not the walkout at another
            if own and numbers != self._numbers.get(held_id):
                continue
            same_place = item.spot is not None and item.spot == held.spot
            strict = item.source_id in general or held.source_id in general
            if same_story(words, held_words, same_place, own, strict):
                return held
        return None

    def _add(self, item: NewsItem, words: frozenset[str]) -> None:
        self._items[item.id] = item
        self._by_key[item.key] = item.id
        self._words[item.id] = words
        self._numbers[item.id] = numbers_in(item.title)

    def _drop(self, item_id: str) -> None:
        self._items.pop(item_id, None)
        self._words.pop(item_id, None)
        self._numbers.pop(item_id, None)
        for key in [key for key, held_id in self._by_key.items() if held_id == item_id]:
            del self._by_key[key]

    def _expire(self, now: float) -> bool:
        gone = [item_id for item_id, item in self._items.items()
                if item.leaves is not None and item.leaves <= now]
        for item_id in gone:
            self._drop(item_id)
        return bool(gone)

    def _trim(self) -> bool:
        """First each press feed's own cap: its PRESS_PER_SOURCE_MAX newest
        stories stay, its older ones go (a busy feed must not push every
        other feed's stories out). Then the ceiling: the oldest press stories
        that are not on the map go first, then the oldest press stories, then
        the oldest of anything. What goes is marked pushed out. (The caps are
        read from this module's names when it runs: a test may change them.)"""
        gone: list[NewsItem] = []
        by_feed: dict[str, list[NewsItem]] = {}
        for item in self._items.values():
            if item.kind == "press":
                by_feed.setdefault(item.source_id, []).append(item)
        for source_id, stories in by_feed.items():
            cap = self._feed_cap(source_id)
            if len(stories) > cap:
                stories.sort(key=lambda item: (-item.published, item.id))
                gone += stories[cap:]
        for item in gone:
            self._push_out(item)
        over = len(self._items) - CEILING
        if over > 0:
            oldest = sorted(self._items.values(), key=lambda item: (item.published, item.id))
            order = ([item for item in oldest if item.kind == "press" and not item.ping]
                     + [item for item in oldest if item.kind == "press" and item.ping]
                     + [item for item in oldest if item.kind != "press"])
            for item in order[:over]:
                self._push_out(item)
        while len(self._pushed_out) > PUSHED_OUT_MAX:
            self._pushed_out.pop(next(iter(self._pushed_out)))
        return bool(gone) or over > 0

    def _feed_cap(self, source_id: str) -> int | float:
        """How many stories of one press feed are held at most (read when it runs)."""
        return PRESS_PER_SOURCE_MAX

    def _push_out(self, item: NewsItem) -> None:
        if item.kind == "press":
            for key in [key for key, held_id in self._by_key.items() if held_id == item.id]:
                self._pushed_out[key] = None
        self._drop(item.id)


def _km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    a, b = math.radians(lat1), math.radians(lat2)
    half = (math.sin((b - a) / 2) ** 2
            + math.cos(a) * math.cos(b) * math.sin(math.radians(lon2 - lon1) / 2) ** 2)
    return 12742.0 * math.asin(min(1.0, math.sqrt(half)))


def _normalise(text) -> str:
    # The search's own (engine/search.py), imported when first needed: the
    # search imports the place list from this package.
    from ..search import normalise
    return normalise(text)


def _minutes(seconds: float) -> str:
    minutes = max(1, round(seconds / 60.0))
    if minutes >= 120:
        return f"{round(minutes / 60.0)} h"
    return f"{minutes} min"
