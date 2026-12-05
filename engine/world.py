"""The live picture: every ship and plane currently known.

Sources push ITEM arrays in; the websocket side drains what changed about four
times a second. Everything here runs on the engine's one event loop, so there
are no locks.
"""

import time
from array import array

from .protocol import (I_AIRLINE, I_CLS, I_FLAG, I_ID, I_KIND, I_LAT, I_LON, I_NAME, I_PLANE_SHAPE, I_SIZE,
                       I_TS, ITEM_LENGTH, KIND_PLANE, KIND_SHIP, PLANE_FACTS_EMPTY, PLANE_ITEM_LENGTH,
                       SHIP_FACTS_EMPTY, SHIP_ITEM_LENGTH)

# The positions of the four facts of a ship (for the ship filter; docs/ARCHITECTURE.md,
# "Ship filters", "The facts") and of a plane (the plane filter; "Plane filters"):
# the same positions 12 to 15, and a plane's shape at 16 ("Plane shapes"); for each
# kind the value of each that means "not known".
_FACTS_EMPTY = {KIND_SHIP: SHIP_FACTS_EMPTY, KIND_PLANE: PLANE_FACTS_EMPTY}
_FACTS = {KIND_SHIP: tuple(range(I_FLAG, SHIP_ITEM_LENGTH)), KIND_PLANE: tuple(range(I_FLAG, I_PLANE_SHAPE + 1))}
_UNKNOWN = {kind: dict(zip(_FACTS[kind], empty)) for kind, empty in _FACTS_EMPTY.items()}
# The facts kept from the held ITEM when a report lacks them. Not a plane's airline: an
# empty one may mean a callsign that names no airline ("Private or unknown"), and only
# the source can tell that from a report with no callsign at all (adsbfi keeps it then).
_KEPT = {KIND_SHIP: _FACTS[KIND_SHIP],
         KIND_PLANE: tuple(position for position in _FACTS[KIND_PLANE] if position != I_AIRLINE)}
# A ship's or a plane's ITEM with all its facts.
FACTS_ITEM_LENGTH = {KIND_SHIP: SHIP_ITEM_LENGTH, KIND_PLANE: PLANE_ITEM_LENGTH}


def _whole(item: list) -> bool:
    """Whether an ITEM carries every fact of its kind."""
    return len(item) == FACTS_ITEM_LENGTH.get(item[I_KIND])

# A trail is what is drawn behind a followed object, nothing more: it is thinned
# and capped so thousands of objects cost a few megabytes, not hundreds.
TRAIL_POINTS = 180
TRAIL_SPACING_SECONDS = 30.0

# When two feeds know the same object, the one that has it keeps it for as
# long as it keeps reporting: another feed takes it over only with a report
# this much newer. Without this a ship heard by both would change hands every
# few seconds, and its details panel with it.
TAKEOVER_SECONDS = 30.0


class World:
    def __init__(self):
        self.items: dict[str, list] = {}         # object id -> its latest ITEM
        self._owner: dict[str, str] = {}         # object id -> source id
        self._trails: dict[str, array] = {}      # object id -> flat lat, lon, ts triples
        self._counts: dict[str, int] = {}        # source id -> objects it owns
        self._heard: dict[str, float] = {}       # source id -> clock time of its last update
        self._changed: dict[str, list] = {}      # waiting to be sent as "upd"
        self._gone: dict[str, None] = {}         # waiting to be sent as "gone" (ordered set)
        # Grows whenever anything changes: the search makes its index again only then.
        self.version = 0

    def update(self, source_id: str, items: list[list]) -> None:
        """Take new reports from a source. Each item carries every field.

        Several sources may report the same object. A report older than the
        one already held is dropped, so a slower source never moves an object
        backwards; the source whose report is held owns the object, and
        another source takes it over only with a clearly newer report
        (TAKEOVER_SECONDS). A name, size or class already known is kept when
        a later report does not give one.

        A ship's ITEM has four facts more (flag, type number, AIS class,
        registry; "Ship filters"), and a plane's five (airline, type code,
        country, kind; "Plane filters"; and its shape, "Plane shapes"): one
        that lacks them (12 positions, or a plane's 16 from a source older
        than the shape) is filled out with "not known"; a fact already known is kept when a later report
        does not give it (but not a plane's airline, which follows its
        callsign: the source keeps it while no callsign is sent); and a dropped report still gives the held object
        each fact it lacks, which sends the held object again, unmoved and
        with no new trail point (so a ship Digitraffic has gets its class
        from Open Waters).
        """
        now = time.time()
        for item in items:
            object_id = item[I_ID]
            empty = _FACTS_EMPTY.get(item[I_KIND])
            if empty is not None and ITEM_LENGTH <= len(item) < ITEM_LENGTH + len(empty):
                item.extend(empty[len(item) - ITEM_LENGTH:])
            # The window carries a position forward by the engine's clock: a
            # report stamped ahead of it would stand still until the clock caught up.
            if item[I_TS] > now:
                item[I_TS] = now
            held = self.items.get(object_id)
            previous = self._owner.get(object_id)
            if held is not None:
                wait = 0.0 if previous == source_id else TAKEOVER_SECONDS
                if item[I_TS] < held[I_TS] + wait:
                    self._lend_facts(object_id, held, item)
                    continue
                # One feed may know the name and the other not (yet).
                if item[I_NAME] is None:
                    item[I_NAME] = held[I_NAME]
                if item[I_SIZE] is None:
                    item[I_SIZE] = held[I_SIZE]
                if item[I_CLS] == 0:
                    item[I_CLS] = held[I_CLS]
                if _whole(item) and _whole(held) and held[I_KIND] == item[I_KIND]:
                    unknown = _UNKNOWN[item[I_KIND]]
                    for position in _KEPT[item[I_KIND]]:
                        if item[position] == unknown[position]:
                            item[position] = held[position]
            if previous != source_id:
                if previous is not None:
                    self._counts[previous] -= 1
                self._owner[object_id] = source_id
                self._counts[source_id] = self._counts.get(source_id, 0) + 1
            self.items[object_id] = item
            self._changed[object_id] = item
            self._gone.pop(object_id, None)
            self._extend_trail(object_id, item)
        if items:
            self._heard[source_id] = now
            self.version += 1

    def _lend_facts(self, object_id: str, held: list, dropped: list) -> None:
        """A report too old to move the ship (or plane) may still know a fact
        the held ITEM lacks: give it, and send the held ITEM again."""
        if not _whole(held) or not _whole(dropped) or held[I_KIND] != dropped[I_KIND]:
            return
        unknown = _UNKNOWN[held[I_KIND]]
        lent = [position for position in _KEPT[held[I_KIND]]
                if held[position] == unknown[position] and dropped[position] != unknown[position]]
        if not lent:
            return
        # A new list: one already handed out (drained, or kept by a source) never changes under it.
        held = list(held)
        for position in lent:
            held[position] = dropped[position]
        self.items[object_id] = held
        self._changed[object_id] = held

    def _extend_trail(self, object_id: str, item: list) -> None:
        trail = self._trails.setdefault(object_id, array("d"))
        lat, lon, ts = item[I_LAT], item[I_LON], item[I_TS]
        if trail:
            moved = (trail[-3], trail[-2]) != (lat, lon)
            if not moved or ts - trail[-1] < TRAIL_SPACING_SECONDS:
                return
        trail.extend((lat, lon, ts))
        if len(trail) > TRAIL_POINTS * 3:
            del trail[:3]

    def seed_trail(self, object_id: str, points: list[tuple[float, float, float]]) -> None:
        """Put earlier positions (lat, lon, ts) in front of a known object's
        trail, for sources that can fetch or work out where it has been."""
        trail = self._trails.get(object_id)
        if trail is None:
            return
        first_ts = trail[2] if trail else float("inf")
        earlier = array("d")
        for point in sorted(points, key=lambda p: p[2]):
            if point[2] < first_ts:
                earlier.extend(point)
        merged = earlier + trail
        self._trails[object_id] = merged[-TRAIL_POINTS * 3:]

    def remove(self, source_id: str, object_ids) -> None:
        """Forget objects a source no longer hears, and tell the window they
        are gone. An object another source reported last is left alone: that
        source still has it."""
        for object_id in object_ids:
            if self._owner.get(object_id) != source_id:
                continue
            del self.items[object_id], self._owner[object_id]
            self._counts[source_id] -= 1
            self._trails.pop(object_id, None)
            self._changed.pop(object_id, None)
            self._gone[object_id] = None
            self.version += 1

    def drop_source(self, source_id: str) -> None:
        """Forget everything a source brought in (its layer was switched off)."""
        self.remove(source_id, [oid for oid, owner in self._owner.items() if owner == source_id])
        self._heard.pop(source_id, None)

    def drain(self) -> tuple[list[list], list[str]]:
        """What changed since the last call: (items to send, ids that are gone)."""
        items, gone = list(self._changed.values()), list(self._gone)
        self._changed.clear()
        self._gone.clear()
        return items, gone

    def owner(self, object_id: str) -> str | None:
        return self._owner.get(object_id)

    def trail(self, object_id: str) -> list[list[float]]:
        flat = self._trails.get(object_id, ())
        return [list(flat[i:i + 3]) for i in range(0, len(flat), 3)]

    def count(self, source_id: str) -> int:
        return self._counts.get(source_id, 0)

    def age(self, source_id: str) -> float | None:
        """Seconds since the source last delivered anything, or None if it never has."""
        heard = self._heard.get(source_id)
        return None if heard is None else max(0.0, time.time() - heard)
