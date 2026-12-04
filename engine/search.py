"""The search of the top strip: find a ship or a plane held now by its name,
call sign, IMO or MMSI number, registration or ICAO address
(docs/ARCHITECTURE.md, "Search"); and, by engine/placesearch.py, places of
the place lists on this PC and typed positions ("Place search").

    search = Search(world, sources, layers)
    await search.answer("silver test", limit=20, remote=False)   # GET /api/search

Only what the world holds at this moment can be found: no register of ships
or aircraft, nothing held before. The one exception is the remote plane
lookup: when the query is shaped like a callsign, a registration or an ICAO
address and nothing held already answers it (Index.answers_already: no plane
held whose callsign, registration or address starts with it, no ship with
that call sign, no ship number starting with its digits), the plane source
may be asked (adsb.fi has a request for each of the three). The rules that keep that
polite live here, the same for the real source and the fake one: at most one
lookup started in any 2 seconds, each answer kept 60 seconds, and no answer
waited for longer than 10 seconds.

The index is made from the world's ITEMs and from what each source already
holds (Source.facts); it is made again on demand when the world changed: at
once after a layer was switched, otherwise at most every 0.5 to 5 seconds,
depending on how long making it takes, and in steps of BUILD_STEP objects
so that the feeds and the map updates are not held up meanwhile.
"IMO 1111117" and "MMSI 200000001" are searched as the number alone, among ships.
Positions are never taken from it: they come from the world at the moment of
the answer.
"""

import asyncio
import heapq
import logging
import re
import time
import unicodedata
from dataclasses import dataclass

from .news.places import nearest_place
from .placesearch import PlaceSearch, read_position
from .protocol import (I_AIRLINE, I_ALT, I_CLS, I_FLAG, I_KIND, I_LAT, I_LON, I_NAME, I_PLANE_KIND,
                       I_REGISTRY, I_TS, KIND_PLANE, KIND_SHIP, PLANE_ITEM_LENGTH, SHIP_ITEM_LENGTH)

log = logging.getLogger(__name__)

Q_MAX = 64                      # characters of a query, at most
LIMIT_DEFAULT = 20
LIMIT_MAX = 50
SHORTEST_KEY = 2                # characters of a normalised query that are searched
REBUILD_SECONDS = 5.0           # the index is made again at most this often ...
REBUILD_MIN_SECONDS = 0.5       # ... or, when making it is quick, as often as this:
REBUILD_COST_FACTOR = 20.0      # the gap is 20 times what the last making took (5 % of the time at most)
NEAR_KM = 100.0                 # "near": the nearest place within this distance
REMOTE_SPACING_SECONDS = 2.0    # at most one remote lookup started in this time
REMOTE_KEEP_SECONDS = 60.0      # what a remote lookup answered is given again for this long
REMOTE_WAIT_SECONDS = 10.0      # the answer waits for a lookup at most this long
NUMBER_PREFIX_DIGITS = 4        # a query of this many digits finds IMO and MMSI numbers starting so
BUILD_STEP = 2000               # objects indexed between two pauses that let the engine's other work in

# Which facts a source may give (Source.facts), per kind.
SHIP_FACTS = ("imo", "callsign", "flag", "type")
PLANE_FACTS = ("callsign", "registration", "type", "operator")

_NOT_KEPT = re.compile(r"[^A-Z0-9]")


def normalise(text) -> str:
    """Accents off (NFKD), upper case, nothing but A to Z and 0 to 9:
    "St. Test-Éclair" is "STTESTECLAIR"."""
    if not isinstance(text, str):
        return ""
    decomposed = unicodedata.normalize("NFKD", text[:400])
    bare = "".join(c for c in decomposed if not unicodedata.combining(c))
    return _NOT_KEPT.sub("", bare.upper())


# "IMO 1111117", "imo:1111117", "MMSI 200000001": the word in front is how
# people write a number (and how a result row shows it); only the digits are searched.
_NUMBER_WORD = re.compile(r"^(?:IMO|MMSI)(?=[0-9]+$)")


def valid_imo(number: str) -> bool:
    """Seven digits whose last digit checks the first six (the same rule as
    sources.ais.valid_imo, which cannot be imported here: the sources import this module)."""
    if not (isinstance(number, str) and len(number) == 7 and number.isascii() and number.isdigit()
            and number[0] != "0"):
        return False
    return sum(int(d) * weight for d, weight in zip(number, range(7, 1, -1))) % 10 == int(number[6])


def search_key(text) -> tuple[str, bool]:
    """The key a query is searched by, and whether it was a ship's number
    written with its word ("IMO 1111117" is ("1111117", True))."""
    key = normalise(text)
    word = _NUMBER_WORD.match(key)
    if word:
        return key[word.end():], True
    return key, False


# ---------------------------------------------------- the remote lookup shapes

_REGISTRATION_HYPHEN = re.compile(r"^[A-Z0-9]{1,2}-[A-Z0-9]{1,5}$")
_US_REGISTRATION = re.compile(r"^N[1-9][0-9]{0,4}[A-Z]{0,2}$")
_AIRLINE_CALLSIGN = re.compile(r"^[A-Z]{3}[0-9]{1,4}[A-Z]{0,2}$")
_HEX = re.compile(r"^[0-9A-F]{6}$")
_OTHER_CALLSIGN = re.compile(r"^[A-Z][A-Z0-9]{2,7}$")


def lookup_shape(query: str) -> tuple[str, str] | None:
    """Which remote lookup a query is shaped for, as (by, value), or None.
    The first rule that fits decides (the table of "The remote plane lookup")."""
    if not isinstance(query, str):
        return None
    raw, key = query.strip().upper(), normalise(query)
    if search_key(query)[1]:
        return None                     # "IMO 1111117": a ship's number, never a plane
    if _REGISTRATION_HYPHEN.match(raw):
        return "registration", raw
    if _US_REGISTRATION.match(key):
        return "registration", key
    if _AIRLINE_CALLSIGN.match(key):
        return "callsign", key
    if _HEX.match(key):
        return "hex", key.lower()
    if _OTHER_CALLSIGN.match(key) and any(c.isdigit() for c in key):
        return "callsign", key
    return None


# ------------------------------------------------------------------ the index

@dataclass(slots=True)
class Entry:
    """One object held, as the search sees it."""
    id: str
    kind: int
    name: str | None
    name_key: str           # normalised name (ships; "" for planes, whose name is a callsign)
    callsign_key: str
    registration_key: str
    imo: str                # "" when unknown
    mmsi: str
    hex: str                # upper case, "" when none
    facts: dict
    sort_name: str          # normalised displayed name, for the A to Z order
    blob: str               # everything above joined: a quick first sieve


def _fact_strings(facts) -> dict:
    """Only plain, non-empty strings, trimmed."""
    if not isinstance(facts, dict):
        return {}
    kept = {}
    for key, value in facts.items():
        if isinstance(value, int) and not isinstance(value, bool):
            value = str(value)
        if isinstance(key, str) and isinstance(value, str) and value.strip():
            kept[key] = value.strip()[:80]
    return kept


def make_entry(object_id: str, item: list, facts: dict) -> Entry:
    kind, name = item[I_KIND], item[I_NAME] if isinstance(item[I_NAME], str) else None
    if kind == KIND_SHIP:
        allowed = SHIP_FACTS
        mmsi = object_id[2:] if object_id[2:].isdigit() else ""
        hex_address = ""
        name_key = normalise(name)
    else:
        allowed = PLANE_FACTS
        mmsi = ""
        address = object_id[2:]
        hex_address = address.upper() if re.fullmatch(r"[0-9a-f]{6}", address) else ""
        name_key = ""
    facts = {key: value for key, value in facts.items() if key in allowed}
    callsign_key = normalise(facts.get("callsign"))
    registration_key = normalise(facts.get("registration")) if kind == KIND_PLANE else ""
    if kind == KIND_PLANE and not callsign_key and not registration_key and name:
        callsign_key = normalise(name)      # a plane source without facts: its label is its callsign
    imo = facts.get("imo", "") if kind == KIND_SHIP else ""
    # Only a number whose check digit is right: placeholders such as 9999999 are no IMO.
    imo = imo if valid_imo(imo) else ""
    blob = "|".join((name_key, callsign_key, registration_key, imo, mmsi, hex_address))
    return Entry(object_id, kind, name, name_key, callsign_key, registration_key, imo, mmsi,
                 hex_address, facts, normalise(name), blob)


def rank(entry: Entry, key: str) -> tuple[int, str, int] | None:
    """(group, the field that matched, its length) or None (no match)."""
    if key in (entry.imo, entry.mmsi, entry.hex) and key:
        field = "imo" if key == entry.imo else "mmsi" if key == entry.mmsi else "hex"
        return 0, field, len(key)
    fields = (("name", entry.name_key), ("callsign", entry.callsign_key),
              ("registration", entry.registration_key))
    for field, value in fields:
        if value and value == key:
            return 1, field, len(value)
    best = None
    for field, value in fields:
        if value and value.startswith(key) and (best is None or len(value) < best[2]):
            best = (2, field, len(value))
    if best:
        return best
    for field, value in fields:
        if value and key in value and (best is None or len(value) < best[2]):
            best = (3, field, len(value))
    if best:
        return best
    if key.isdigit() and len(key) >= NUMBER_PREFIX_DIGITS:
        for field, value in (("imo", entry.imo), ("mmsi", entry.mmsi)):
            if value and value.startswith(key) and (best is None or len(value) < best[2]):
                best = (3, field, len(value))
    return best


def order(entry: Entry, ranked: tuple[int, str, int]) -> tuple:
    """Within a group: the shorter matched field, then the name A to Z
    (objects without a name last), then the id."""
    return ranked[0], ranked[2], entry.sort_name == "", entry.sort_name, entry.id


class Index:
    """Every object held, by the words it can be found by."""

    def __init__(self, entries: list[Entry]):
        self.entries = entries
        self.blobs = [entry.blob for entry in entries]
        self.by_number: dict[str, list[Entry]] = {}      # IMO and MMSI -> ships
        self.by_ship_callsign: dict[str, list[Entry]] = {}
        self.planes: list[Entry] = []
        for entry in entries:
            if entry.kind == KIND_PLANE:
                self.planes.append(entry)
            else:
                for number in (entry.imo, entry.mmsi):
                    if number:
                        self.by_number.setdefault(number, []).append(entry)
                if entry.callsign_key:
                    self.by_ship_callsign.setdefault(entry.callsign_key, []).append(entry)

    def find(self, key: str, kinds: set[int], limit: int) -> tuple[list[tuple[Entry, tuple]], bool]:
        """The best `limit` matches in rank order, and whether there were more."""
        entries = self.entries
        sieved = [entries[i] for i, blob in enumerate(self.blobs) if key in blob]
        matched = []
        for entry in sieved:
            if entry.kind not in kinds:
                continue
            ranked = rank(entry, key)
            if ranked is not None:
                matched.append((order(entry, ranked), entry, ranked))
        best = heapq.nsmallest(limit + 1, matched, key=lambda m: m[0])
        return [(entry, ranked) for _, entry, ranked in best[:limit]], len(matched) > limit

    def answers_already(self, key: str, held) -> bool:
        """Is what was typed already found among what is held, so that asking
        adsb.fi would be needless? (REVIEWED: typing "EXS44" asked adsb.fi
        while EXS44UW was in the list, and the first six digits of an MMSI
        were sent as an ICAO address.) True when a plane held has a callsign,
        registration or address STARTING with the key, a ship held has
        exactly that call sign, or the key is all digits and a ship's IMO or
        MMSI starts with it."""
        if not key:
            return False
        for entry in self.planes:
            if entry.id in held and (entry.callsign_key.startswith(key) or entry.registration_key.startswith(key)
                                     or entry.hex.startswith(key)):
                return True
        if any(entry.id in held for entry in self.by_ship_callsign.get(key, ())):
            return True
        if key.isdigit():
            for number, ships in self.by_number.items():
                if number.startswith(key) and any(entry.id in held for entry in ships):
                    return True
        return False


def _empty_index() -> Index:
    return Index([])


# ------------------------------------------------------------------ the search

class Search:
    def __init__(self, world, sources, layers: dict, clock=time.monotonic, places: PlaceSearch | None = None):
        self.world = world
        self.sources = list(sources)
        self.layers = layers                    # the engine's own switches, read live
        self._clock = clock
        # Places of the place lists on this PC, and typed positions ("Place search").
        self.places = places if places is not None else PlaceSearch(None)
        self._index = _empty_index()
        self._built_at = float("-inf")
        self._built_version = -1
        self._built_switches: tuple = ()
        self.builds = 0                        # for the tests
        self.last_build_seconds = 0.0
        self._making_lock = asyncio.Lock()
        # The remote lookups: (by, value) -> (ids found, or [] for none; when answered).
        self._answers: dict[tuple[str, str], tuple[list[str], float]] = {}
        self._running: dict[tuple[str, str], asyncio.Task] = {}
        self._started_at = float("-inf")        # when the last remote lookup was started
        self.lookups = 0                        # remote lookups started (for the tests)

    # ---- the index

    def gap(self) -> float:
        """How long after one making of the index the next may come: 20 times
        what the last one took, between 0.5 and 5 seconds (BUILT SO, see
        "The index": about 3 s with 15,000 ships, under 1 s with the fake fleet)."""
        return min(REBUILD_SECONDS, max(REBUILD_MIN_SECONDS, REBUILD_COST_FACTOR * self.last_build_seconds))

    def _switches(self) -> tuple:
        """The layers and running sources the index was made under: when they
        change (a layer switched on or off), the index is made again at once."""
        return (bool(self.layers.get("ships")), bool(self.layers.get("planes")),
                tuple(sorted(s.id for s in self.sources if s.state != "off")))

    def _due(self, force: bool) -> tuple | None:
        """(now, version, switches) when the index is to be made again, else None:
        when the world changed and the gap has passed, or at once when a layer
        or source was switched since it was made."""
        now = self._clock()
        version = getattr(self.world, "version", None)
        stale = version is None or version != self._built_version
        switches = self._switches()
        if force or (stale and (now - self._built_at >= self.gap() or switches != self._built_switches)):
            return now, version, switches
        return None

    def _made(self, index: Index, due: tuple, seconds: float) -> Index:
        self._index = index
        self.last_build_seconds = seconds
        self._built_at, self._built_version, self._built_switches = due
        self.builds += 1
        return index

    def index(self, force: bool = False) -> Index:
        """The index, made again (in one go) when it is due (see _due)."""
        due = self._due(force)
        if due is not None:
            started = time.perf_counter()
            index = self.build()
            self._made(index, due, time.perf_counter() - started)
        return self._index

    async def index_in_steps(self, force: bool = False) -> Index:
        """The index, made again when it is due, BUILD_STEP objects at a time
        with the engine's other work let in between (REVIEWED: made in one
        go, 15,000 to 30,000 ships held everything else up for 0.1 to 0.3 s).
        Only one making at a time; the time counted is the making's own."""
        async with self._making_lock:
            due = self._due(force)
            if due is None:
                return self._index
            making, spent = self._making(), 0.0
            while True:
                started = time.perf_counter()
                try:
                    next(making)
                except StopIteration as done:
                    spent += time.perf_counter() - started
                    return self._made(done.value, due, spent)
                spent += time.perf_counter() - started
                await asyncio.sleep(0)

    def build(self) -> Index:
        making = self._making()
        while True:
            try:
                next(making)
            except StopIteration as done:
                return done.value

    def _making(self):
        """Makes the index: a generator that pauses after every BUILD_STEP
        objects and returns the Index. What the world holds is taken at the
        start; positions are read from the world again at the answer anyway."""
        by_id = {source.id: source for source in self.sources}
        running = {kind: [s for s in self.sources if s.kind == kind and s.state != "off"]
                   for kind in ("ships", "planes")}
        entries = []
        for n, (object_id, item) in enumerate(list(self.world.items.items())):
            if n and n % BUILD_STEP == 0:
                yield
            owner = by_id.get(self.world.owner(object_id))
            facts = self._facts(owner, object_id)
            for other in running["ships" if item[I_KIND] == KIND_SHIP else "planes"]:
                if other is owner:
                    continue
                for key, value in self._facts(other, object_id).items():
                    facts.setdefault(key, value)
            entries.append(make_entry(object_id, item, facts))
        return Index(entries)

    @staticmethod
    def _facts(source, object_id: str) -> dict:
        if source is None:
            return {}
        try:
            return _fact_strings(source.facts(object_id))
        except Exception:  # one feed's trouble must not stop the search
            log.exception("source %s gave no facts for %s", source.id, object_id)
            return {}

    # ---- the answer

    async def answer(self, query: str, limit: int = LIMIT_DEFAULT, remote: bool = False) -> dict:
        q = query.strip()
        key, ship_number = search_key(q)
        ships_on, planes_on = bool(self.layers.get("ships")), bool(self.layers.get("planes"))
        reply = {"q": q, "key": key, "now": time.time(), "short": len(key) < SHORTEST_KEY,
                 "ships": "on" if ships_on else "off", "planes": "on" if planes_on else "off",
                 "results": [], "more": False, "remote": None,
                 "places": [], "position": None, "place_lists": self.places.lists,
                 "places_old": self.places.old_file}
        if reply["short"]:
            return reply
        # A typed position is read first, and then nothing else is searched: it is
        # never a ship, a plane or a place ("Place search", "Typed positions").
        position = read_position(q)
        if position is not None:
            reply["position"] = self.places.near(*position)
            return reply
        if not ship_number:
            reply["places"] = self.places.find(q)
        kinds = ({KIND_SHIP} if ships_on else set()) | ({KIND_PLANE} if planes_on else set())
        if ship_number:
            kinds &= {KIND_SHIP}            # "IMO 1111117": only ships
        index = await self.index_in_steps()
        found_remotely: set[str] = set()
        shape = lookup_shape(q) if planes_on and self._looker() is not None else None
        if shape is not None and not index.answers_already(normalise(q), self.world.items):
            by, value = shape
            state = "offered"
            if remote:
                state, ids = await self._remote(by, value)
                if state == "found":
                    found_remotely = set(ids)
                    index = await self.index_in_steps(force=True)
            reply["remote"] = {"by": by, "value": value, "state": state}
        matches, more = index.find(key, kinds, limit)
        results = []
        for entry, ranked in matches:
            result = self._result(entry, ranked, "remote" if entry.id in found_remotely else "held")
            if result is not None:
                results.append(result)
        reply["results"], reply["more"] = results, more
        reply["now"] = time.time()
        return reply

    def _result(self, entry: Entry, ranked: tuple, came_from: str) -> dict | None:
        item = self.world.items.get(entry.id)
        if item is None:
            return None                         # gone since the index was made
        lat, lon = item[I_LAT], item[I_LON]
        near = nearest_place(lat, lon, NEAR_KM)
        facts = entry.facts
        ship = entry.kind == KIND_SHIP
        return {
            "id": entry.id, "kind": entry.kind, "cls": item[I_CLS],
            "name": item[I_NAME] if isinstance(item[I_NAME], str) else None,
            "match": ranked[1], "group": ranked[0],
            "imo": (entry.imo or None) if ship else None,
            "mmsi": (entry.mmsi or None) if ship else None,
            "callsign": facts.get("callsign"),
            "flag": facts.get("flag") if ship else None,
            "registration": None if ship else facts.get("registration"),
            "hex": None if ship else (entry.hex.lower() or None),
            "type": facts.get("type"),
            "operator": None if ship else facts.get("operator"),
            "lat": lat, "lon": lon, "ts": item[I_TS],
            "near": near[0].name if near else None,
            "near_km": round(near[1], 1) if near else None,
            "from": came_from,
            # Positions 12 to 15 of the ship's ITEM at this moment (flag, type number,
            # AIS class, registry), for the window's ship filter; null for a plane.
            "ship_facts": list(item[I_FLAG:I_REGISTRY + 1])
            if ship and len(item) == SHIP_ITEM_LENGTH else None,
            # Positions 12 to 15 of the plane's ITEM (airline, type code, country, kind) and
            # its altitude (position 11), for the plane filter ("Plane filters"); null for a ship.
            "plane_facts": [*item[I_AIRLINE:I_PLANE_KIND + 1], item[I_ALT]]
            if not ship and len(item) == PLANE_ITEM_LENGTH else None,
        }

    # ---- the remote lookup

    def _looker(self):
        """The running plane source that offers a lookup, or None."""
        for source in self.sources:
            if source.kind == "planes" and source.state != "off" and getattr(source, "offers_lookup", False):
                return source
        return None

    async def _remote(self, by: str, value: str) -> tuple[str, list[str]]:
        """("found" | "none" | "failed" | "busy", ids found)."""
        now = self._clock()
        for old in [k for k, (_, at) in self._answers.items() if now - at >= REMOTE_KEEP_SECONDS]:
            del self._answers[old]
        wanted = (by, value)
        kept = self._answers.get(wanted)
        if kept is not None:
            ids = [i for i in kept[0] if i in self.world.items]
            if not kept[0]:
                return "none", []
            if ids:
                return "found", ids
            del self._answers[wanted]           # found then, gone since: ask again
        task = self._running.get(wanted)
        if task is None:
            source = self._looker()
            if source is None:
                return "failed", []
            if now - self._started_at < REMOTE_SPACING_SECONDS:
                return "busy", []
            self._started_at = now
            self.lookups += 1
            task = asyncio.get_running_loop().create_task(self._look_up(source, wanted))
            self._running[wanted] = task
        try:
            async with asyncio.timeout(REMOTE_WAIT_SECONDS):
                ids = await asyncio.shield(task)
        except TimeoutError:
            return "failed", []
        if ids is None:
            return "failed", []
        ids = [i for i in ids if i in self.world.items]
        return ("found", ids) if ids else ("none", [])

    async def _look_up(self, source, wanted: tuple[str, str]) -> list[str] | None:
        try:
            ids = await source.lookup(*wanted)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the remote lookup at %s failed", source.id)
            ids = None
        finally:
            self._running.pop(wanted, None)
        if ids is not None:
            self._answers[wanted] = (list(ids), self._clock())
        return ids

    async def close(self) -> None:
        tasks = list(self._running.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._running.clear()
