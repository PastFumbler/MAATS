"""The news held right now: the list in memory, one story once, the ceiling,
the counter `rev`, the pins and the filters.

    store = NewsStore(sources, switched_off=settings["news_off"])
    store.on_change = callback            # called (no arguments) whenever `rev` grows
    await store.start()                   # the News layer was switched on
    store.listing(bbox, tag, map_only, limit)   # the dict of GET /api/news
    store.get(item_id)                    # the full item, or None
    store.link_of(item_id)                # the address the ENGINE may open, or None
    store.message()                       # the body of the websocket message "news"
    store.status()                        # one entry per source for the `sources` list
    await store.stop()                    # the layer was switched off

Nothing is fetched until start(), and every request stops with stop(). What
is held stays in memory across stop() and start(), and so does each source's
pacing: off and on again inside a feed's period asks nobody. While stopped,
nothing is given out. NOTHING HERE IS EVER WRITTEN TO DISK.
"""

import asyncio
import logging
import re
import time

from ..cameras.base import Busy, SourceError
from .base import NewsSource, link_allowed
from .fetch import Fetcher
from .model import CEILING, PINS_MAX, TAGS, NewsItem

log = logging.getLogger(__name__)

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
IDLE_SECONDS = 30.0                 # the loop looks round at least this often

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
               same_publisher: bool = False) -> bool:
    """Do two headlines tell one story? Half of their significant words in
    common; or most of the shorter headline's words (see the constants)."""
    shared = len(a & b)
    if same_publisher:
        return shared >= OWN_MIN_WORDS and shared >= OWN_SHARE * len(a | b)
    if shared < MERGE_MIN_WORDS:
        return False
    if shared >= MERGE_SHARE * len(a | b):
        return True
    need = MERGE_MIN_WORDS if same_place else LOOSE_MIN_WORDS
    return shared >= need and shared >= LOOSE_SHARE * min(len(a), len(b))


def empty_tags() -> list[list]:
    return [[tag, label, 0] for tag, label in TAGS]


def off_listing() -> dict:
    """GET /api/news while the layer is off."""
    return {"on": False, "rev": 0, "total": 0, "items": [], "tags": empty_tags(), "oil": None}


OFF_MESSAGE = {"t": "news", "rev": 0, "total": 0, "pins": [], "oil": None}


def note_failure(source, error, now: float) -> float:
    """A source failed: it waits longer each time (15 minutes doubling up to
    6 hours; a 429 for as long as it says, if longer). Answers the pause.
    The market figures (engine/markets) keep their pacing with these two
    functions too, and the Brent page has ONE pacing whoever asks it."""
    source.failures += 1
    pause = min(FIRST_RETRY * 2 ** (source.failures - 1), MAX_RETRY)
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
                 fetcher: Fetcher | None = None):
        self.sources = list(sources)
        self.fetcher = fetcher or Fetcher()
        self._clock = clock
        self._off = set(switched_off or ())
        self._items: dict[str, NewsItem] = {}       # by id
        self._by_key: dict[str, str] = {}           # press: link -> the id of the item that holds it
        self._words: dict[str, frozenset[str]] = {}  # press: id -> significant words
        # Press stories pushed out by the ceiling: not taken in again at the feed's next answer.
        self._pushed_out: dict[str, None] = {}
        self._task: asyncio.Task | None = None
        self._poke = asyncio.Event()
        self.rev = 0
        self.merged = 0                 # stories found in a second feed and folded in (for the report)
        self.on_change = None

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
        self._expire(now)
        self.fetcher.join(self)
        self.rev += 1                   # from nothing to what is held: a change a window can see
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        # The connections close unless the market figures are still using the queue.
        await self.fetcher.leave(self)
        for source in self.sources:
            source.state, source.detail = "off", ""

    def set_switches(self, switched_off) -> None:
        """The setting `news_off`: takes effect at once."""
        off = set(switched_off or ())
        if off == self._off:
            return
        self._off = off
        for source in self.sources:
            if not self._enabled(source):
                source.state, source.detail = "off", ""
            elif self.running and source.state == "off":
                self._rest(source, self._clock())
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
            entries.append({
                "id": source.id, "label": source.label, "kind": "news",
                "state": source.state if shown else "off", "detail": source.detail if shown else "",
                "count": count,
                "age": int(now - source.answered) if shown and source.answered is not None else None,
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_detail,
                "enabled": self._enabled(source),
            })
        return entries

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

    def listing(self, bbox=None, tag: str | None = None, map_only: bool = False,
                limit: int = CEILING) -> dict:
        if not self.running:
            return off_listing()
        held = self._sorted()
        counts = {tag_id: 0 for tag_id, _label in TAGS}
        for item in held:
            for own in item.tags:
                counts[own] += 1
        chosen = [item for item in held
                  if (tag is None or tag in item.tags)
                  and (not map_only or item.ping)
                  and (bbox is None or item.inside(bbox))]
        return {"on": True, "rev": self.rev, "total": len(held),
                "items": [item.row() for item in chosen[:limit]],
                "tags": [[tag_id, label, counts[tag_id]] for tag_id, label in TAGS],
                "oil": self.oil()}

    def get(self, item_id: str) -> dict | None:
        item = self._held(item_id)
        return item.full() if item is not None else None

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
            return dict(OFF_MESSAGE)
        held = self._sorted()
        pins = [item.pin() for item in held if item.ping][:PINS_MAX]
        return {"t": "news", "rev": self.rev, "total": len(held), "pins": pins, "oil": self.oil()}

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

    def _changed(self) -> None:
        self.rev += 1
        if self.on_change is not None:
            try:
                self.on_change()
            except Exception:
                log.exception("the news store's on_change failed")

    async def _run(self) -> None:
        try:
            while True:
                now = self._clock()
                if self._expire(now):
                    self._changed()
                due = [source for source in self.sources
                       if self._enabled(source) and source.next_at <= now]
                if not due:
                    waits = [source.next_at - now for source in self.sources if self._enabled(source)]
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

    async def _poll(self, source: NewsSource) -> None:
        """Ask one source, in its turn, and take in what it answers."""
        source.requests += 1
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
            if getattr(source, "oil_changed", False):
                # The oil price was taken off show (a figure that could not be believed).
                source.oil_changed = False
                self._changed()
            return
        now = self._clock()
        note_answer(source, now)
        source.state, source.detail = "live", ""
        before = self._signature()
        if items is not None:
            kept = [item for item in items if isinstance(item, NewsItem) and item.source_id == source.id]
            self._take(source, kept, now)
        self._expire(now)
        changed = self._signature() != before
        if getattr(source, "oil_changed", False):
            source.oil_changed = False
            changed = True
        if changed:
            self._changed()

    def _signature(self) -> tuple:
        """Everything a window could see of the list, to tell whether an answer changed it."""
        return tuple((item.id, item.title, tuple(item.also), item.published, item.severity,
                      item.lat, item.lon, item.text, item.link, tuple(item.tags), item.credit)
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
                        self._items[holder.id] = fresh
                        self._words[holder.id] = significant_words(fresh.title)
                        changed = True
                elif (item.source not in holder.also and item.source != holder.source
                      and len(holder.also) < ALSO_MAX):
                    holder.also.append(item.source)
                    changed = True
                continue
            words = significant_words(item.title)
            twin = self._twin(item, words)
            if twin is None:
                self._add(item, words)
            elif twin.published <= item.published:
                # Told before (mostly by another publisher): that telling stays, this name is added.
                if (item.source != twin.source and item.source not in twin.also
                        and len(twin.also) < ALSO_MAX):
                    twin.also.append(item.source)
                self._by_key[item.key] = twin.id
                self.merged += 1
            else:
                # This telling is the earlier one: it takes the other's place.
                item.also = [name for name in [twin.source, *twin.also]
                             if name != item.source][:ALSO_MAX]
                keys = [key for key, held_id in self._by_key.items() if held_id == twin.id]
                self._drop(twin.id)
                self._add(item, words)
                for key in keys:
                    self._by_key[key] = item.id
                self.merged += 1
            changed = True
        return self._trim() or changed

    def _twin(self, item: NewsItem, words: frozenset[str]) -> NewsItem | None:
        """A press story already held that tells the same thing: from another
        publisher, or the same publisher's own second telling."""
        for held_id, held_words in self._words.items():
            held = self._items[held_id]
            own = held.source == item.source or held.source_id == item.source_id
            apart = abs(held.published - item.published)
            if apart > (OWN_SECONDS if own else MERGE_SECONDS):
                continue
            if item.place is not None and held.place is not None and item.place != held.place:
                continue                # a walkout at one port is not the walkout at another
            if own and numbers_in(item.title) != numbers_in(held.title):
                continue
            same_place = item.place is not None and item.place == held.place
            if same_story(words, held_words, same_place, own):
                return held
        return None

    def _add(self, item: NewsItem, words: frozenset[str]) -> None:
        self._items[item.id] = item
        self._by_key[item.key] = item.id
        self._words[item.id] = words

    def _drop(self, item_id: str) -> None:
        self._items.pop(item_id, None)
        self._words.pop(item_id, None)
        for key in [key for key, held_id in self._by_key.items() if held_id == item_id]:
            del self._by_key[key]

    def _expire(self, now: float) -> bool:
        gone = [item_id for item_id, item in self._items.items()
                if item.leaves is not None and item.leaves <= now]
        for item_id in gone:
            self._drop(item_id)
        return bool(gone)

    def _trim(self) -> bool:
        """The ceiling: the oldest press stories that are not on the map go
        first, then the oldest press stories, then the oldest of anything."""
        over = len(self._items) - CEILING
        if over <= 0:
            return False
        oldest = sorted(self._items.values(), key=lambda item: (item.published, item.id))
        order = ([item for item in oldest if item.kind == "press" and not item.ping]
                 + [item for item in oldest if item.kind == "press" and item.ping]
                 + [item for item in oldest if item.kind != "press"])
        for item in order[:over]:
            if item.kind == "press":
                for key in [key for key, held_id in self._by_key.items() if held_id == item.id]:
                    self._pushed_out[key] = None
            self._drop(item.id)
        while len(self._pushed_out) > 4000:
            self._pushed_out.pop(next(iter(self._pushed_out)))
        return True


def _minutes(seconds: float) -> str:
    minutes = max(1, round(seconds / 60.0))
    if minutes >= 120:
        return f"{round(minutes / 60.0)} h"
    return f"{minutes} min"
