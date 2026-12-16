"""Busiest places in the news (docs/ARCHITECTURE.md, "Busiest places in the news"): of the news held, the
places with the most separate stories in the last 24 hours. Nothing here asks anybody anything: only the
headlines, times and places the news store already holds are counted.

    busy = Busiest(shapes, load_places())        # once the country outlines are read (a thread: it reads files)
    busy.prepare(snapshots)                      # in a thread: where each new story belongs (the slow part)
    busy.tally(items, now, off)                  # on the engine's loop: GET /api/news/busiest
    busy.place(items, key, now, off)             # ... GET /api/news/busiest/<key>, or None for no place

A place is one of two things, nothing finer:

- a COUNTRY, one of the country outlines (the country card's keys, "GR", "A3:SOL"). A story counts for
  it when its own position lies inside the outline ("in"), when its words name the country ("names":
  the card's own matching, every country's names matched together, so that "South Sudan" is South
  Sudan's only), or when it was placed at a port or cargo airport of the built-in list that lies just
  off the coast, in no outline, and the country's outline is the nearest within PORT_NEAR_KM ("port":
  a 1:50m outline leaves many harbours a little out at sea). Towns, ports and regions roll up into
  their country this way;
- a named WATER of the built-in list: a sea, strait, canal or waterway. A story counts for it when the
  place it was given is that entry ("at": the headline named it, or an official service did), or when its
  words name it ("names": "Suez Canal traffic falls as Red Sea attacks continue" counts for both). A
  water's name is no country's: "Gulf of Guinea", "Gulf of Mexico" and "Sea of Japan" do not name Guinea,
  Mexico or Japan (only the rough "Sea off Malta" areas are left as they are: "off Malta" names Malta).

One story can count for several places ("Greece and Norway sign ..." counts for both). One story held is
one story: the store's own merging (one link, the same story from several publishers, one publisher's
retelling, one alert per event) is the only rule. Only press stories and official notices count, never
the chokepoint traffic figures or the oil price; only those published in the last WINDOW_SECONDS; only
those the user's News topics let through (shown when any of their tags is ticked).
"""

import math
import re
import threading

from ..protocol import BUSIEST_HOURS, BUSIEST_KEY, BUSIEST_PLACES_MOST
from .area import TEXT_LOOKED_AT
from .places import AREA_SUFFIX, Matcher, _fold

WINDOW_SECONDS = BUSIEST_HOURS * 3600
PLACES_MOST = BUSIEST_PLACES_MOST
ROWS_MOST = 100                     # stories of one place's answer, at most (as "News for an area")
PORT_NEAR_KM = 50.0
WATER_KINDS = ("sea", "chokepoint", "waterway")
PORT_KINDS = ("port", "airport")
COUNTED_KINDS = ("press", "alert")
WATER_HALF_DEGREES = 1.5            # a water's box: this many degrees of latitude either side of its point
GRID_DEGREES = 10.0                 # the cells of the quick "which outlines may hold this point"
KEY_MOST = 80                       # characters of a water's slug, at most

_NOT_SLUG = re.compile(r"[^a-z0-9]+")
KEY = BUSIEST_KEY


def water_key(name: str) -> str:
    """"w:" and the entry's name in small letters, digits and hyphens: "w:strait-of-hormuz"."""
    return "w:" + _NOT_SLUG.sub("-", name.lower()).strip("-")[:KEY_MOST].strip("-")


def snapshot(item) -> tuple:
    """What of an item decides where it belongs, taken on the engine's loop (the work runs in a thread)."""
    text = item.text[:TEXT_LOOKED_AT] if item.kind != "press" and item.text else None
    return (item.id, item.title, item.place, item.spot, item.located, item.lat, item.lon, item.kind, text)


def counted(item, now: float, off) -> bool:
    """Does this item count at all: a press story or an official notice, of the last 24 hours, with a tag
    that is ticked."""
    if item.kind not in COUNTED_KINDS or not 0 <= now - item.published <= WINDOW_SECONDS:
        return False
    return not off or any(tag not in off for tag in item.tags)


def _box(rings) -> tuple[float, float, float, float]:
    outer = rings[0]
    lons, lats = outer[0::2], outer[1::2]
    return min(lons), min(lats), max(lons), max(lats)


def _km_to_segment(lat: float, lon: float, ring: list[float]) -> float:
    """The shortest distance (km) from a point to a ring's edges, on a flat map round the point."""
    across = 111.32 * math.cos(math.radians(lat))
    best = math.inf
    n = len(ring) // 2
    if n == 0:
        return best
    px = py = 0.0
    previous = None
    for i in range(n + 1):
        x = (((ring[2 * (i % n)] - lon) + 180.0) % 360.0 - 180.0) * across
        y = (ring[2 * (i % n) + 1] - lat) * 110.57
        if previous is not None:
            ax, ay = previous
            dx, dy = x - ax, y - ay
            length = dx * dx + dy * dy
            t = 0.0 if length == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length))
            cx, cy = ax + t * dx, ay + t * dy
            best = min(best, math.hypot(cx - px, cy - py))
        previous = (x, y)
    return best


class Busiest:
    """The places and where each story belongs (worked out once per story, kept while it is held)."""

    def __init__(self, shapes, builtin: list[dict]):
        self.shapes = shapes
        # Every country of the outlines, with its keyword's index in the shared matcher.
        self._countries: dict[str, dict] = {}
        self._of_keyword: dict[int, list[str]] = {}
        self._grid: dict[tuple[int, int], list[str]] = {}
        self._parts: list[tuple[str, tuple[float, float, float, float], list]] = []
        if shapes is not None:
            for key, country in shapes.by_key.items():
                self._countries[key] = country
                for index in shapes.namesakes(key):
                    self._of_keyword.setdefault(index, []).append(key)
                for rings in country["parts"]:
                    west, south, east, north = box = _box(rings)
                    self._parts.append((key, box, rings))
                    for cell in self._cells(west, south, east, north):
                        held = self._grid.setdefault(cell, [])
                        if key not in held:
                            held.append(key)
        # The named waters, and the ports and cargo airports, of the built-in list.
        self._waters: dict[str, tuple[str, str, float, float]] = {}     # name -> (key, name, lat, lon)
        self._by_key: dict[str, tuple[str, str, float, float]] = {}
        self._ports: dict[str, tuple[float, float]] = {}
        for entry in builtin:
            name, kind = entry["name"], entry["kind"]
            if kind in WATER_KINDS:
                key = water_key(name)
                if name in self._waters or key in self._by_key or not KEY.match(key):
                    continue
                water = (key, name, float(entry["lat"]), float(entry["lon"]))
                self._waters[name] = self._by_key[key] = water
            elif kind in PORT_KINDS:
                self._ports.setdefault(name, (float(entry["lat"]), float(entry["lon"])))
        # Every water's ways of writing: a story that names one counts for it ("names"), and they are blanked
        # before the countries are looked for ("Gulf of Guinea" is not Guinea), but for the rough areas.
        waters = [entry for entry in builtin if entry["kind"] in WATER_KINDS and entry["name"] in self._waters]
        self._water_names = Matcher(waters)
        forms = {" ".join(_fold(form).split()) for entry in waters if not entry["name"].endswith(AREA_SUFFIX)
                 for form in (entry["name"], *entry.get("names", ())) if isinstance(form, str) and form.strip()}
        self._water_words = re.compile(r"(?<!\w)(?:" + "|".join(re.escape(form) for form in sorted(
            forms, key=len, reverse=True)) + r")(?!\w)", re.IGNORECASE) if forms else None
        self._port_country: dict[str, str | None] | None = None
        self._cache: dict[str, tuple[tuple, tuple[tuple[str, str], ...]]] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------ where a story belongs

    @staticmethod
    def _cells(west: float, south: float, east: float, north: float):
        for x in range(math.floor(west / GRID_DEGREES), math.floor(east / GRID_DEGREES) + 1):
            for y in range(math.floor(south / GRID_DEGREES), math.floor(north / GRID_DEGREES) + 1):
                yield (x, y)

    def countries_at(self, lat: float, lon: float) -> list[str]:
        """The countries whose outline holds the point (mostly one, none at sea)."""
        cell = (math.floor(lon / GRID_DEGREES), math.floor(lat / GRID_DEGREES))
        return [key for key in self._grid.get(cell, ()) if self.shapes.inside(key, lat, lon)]

    def _nearest_country(self, lat: float, lon: float) -> str | None:
        """The country whose outline is nearest to the point, within PORT_NEAR_KM; None when none is."""
        reach_lat = PORT_NEAR_KM / 110.57
        reach_lon = PORT_NEAR_KM / max(1.0, 111.32 * math.cos(math.radians(lat)))
        best, best_km = None, PORT_NEAR_KM
        for key, (west, south, east, north), rings in self._parts:
            if not (south - reach_lat <= lat <= north + reach_lat and west - reach_lon <= lon <= east + reach_lon):
                continue
            for ring in rings:
                km = _km_to_segment(lat, lon, ring)
                if km <= best_km:
                    best, best_km = key, km
        return best

    def _ports_table(self) -> dict[str, str | None]:
        """Each built-in port and cargo airport in no outline -> the nearest country within PORT_NEAR_KM
        (worked out once; about half a second with the full outlines)."""
        with self._lock:
            if self._port_country is None:
                table: dict[str, str | None] = {}
                if self._countries:
                    for name, (lat, lon) in self._ports.items():
                        if not self.countries_at(lat, lon):
                            table[name] = self._nearest_country(lat, lon)
                self._port_country = table
            return self._port_country

    def port_country(self, name: str) -> str | None:
        """The country a built-in port or airport just off the coast counts for, or None."""
        return self._ports_table().get(name)

    def where(self, snap: tuple) -> tuple[tuple[str, str], ...]:
        """The places a story counts for, as (key, how): how "in", "names", "port" or "at". Kept per story
        while what decides it stays the same."""
        held = self._cache.get(snap[0])
        if held is not None and held[0] == snap:
            return held[1]
        found = self._work_out(snap)
        self._cache[snap[0]] = (snap, found)
        return found

    def named_places(self, words: str) -> list[tuple[str, str]]:
        """The countries and named waters some words name, as (key, "names"), in the order they are found:
        the countries first (every water's name blanked before they are looked for, so "Gulf of Guinea" is not
        Guinea), then the waters. Also used by World today (engine/news/worldtoday.py)."""
        found: dict[str, str] = {}
        if self._countries:
            # A water's name is blanked first (as long, so that the rest stays where it was).
            blanked = _fold(words) if self._water_words is None else self._water_words.sub(
                lambda match: " " * len(match.group(0)), _fold(words))
            for index in self.shapes.matcher.find(blanked):
                for key in self._of_keyword.get(index, ()):
                    found.setdefault(key, "names")
        for named in self._water_names.find_all(words):
            water = self._waters.get(named.name)
            if water is not None:
                found.setdefault(water[0], "names")
        return list(found.items())

    def _work_out(self, snap: tuple) -> tuple[tuple[str, str], ...]:
        _id, title, place, spot, located, lat, lon, kind, text = snap
        found: dict[str, str] = {}
        words = "\n".join([title or "", place or "", *([text] if text else [])])
        named = self.named_places(words)
        if self._countries:
            inside = self.countries_at(lat, lon) if lat is not None and lon is not None else []
            for key in inside:
                found.setdefault(key, "in")
            for key, how in named:
                if not key.startswith("w:"):
                    found.setdefault(key, how)
            if located == "headline" and spot in self._ports and not inside:
                key = self.port_country(spot)
                if key is not None:
                    found.setdefault(key, "port")
        water = self._waters.get(spot if spot else place) if (spot or place) else None
        if water is not None:
            found.setdefault(water[0], "at")
        for key, how in named:
            if key.startswith("w:"):
                found.setdefault(key, how)
        return tuple(found.items())

    def prepare(self, snaps: list[tuple]) -> None:
        """Works out where each story belongs (in a thread: the first time for up to 3,000 stories, about a
        second). The port table is made here too, once."""
        self._ports_table()
        for snap in snaps:
            self.where(snap)

    def pending(self, items, now: float, off) -> list[tuple]:
        """The snapshots of the stories that count and are not worked out yet (taken on the engine's loop)."""
        wanted = []
        for item in items:
            if not counted(item, now, off):
                continue
            snap = snapshot(item)
            held = self._cache.get(item.id)
            if held is None or held[0] != snap:
                wanted.append(snap)
        return wanted

    @property
    def ready(self) -> bool:
        return self._port_country is not None

    # ------------------------------------------------------------ the places

    def _country_box(self, country: dict) -> list[float]:
        """The box of the outline part that holds the label point, else of its largest part."""
        label = country.get("label") or [0.0, 0.0]
        lon, lat = float(label[0]), float(label[1])
        boxes = [_box(rings) for rings in country["parts"]]
        for box in boxes:
            if box[0] <= lon <= box[2] and box[1] <= lat <= box[3]:
                return [round(value, 4) for value in box]
        if not boxes:
            return _water_box(lat, lon)
        largest = max(boxes, key=lambda box: (box[2] - box[0]) * (box[3] - box[1]))
        return [round(value, 4) for value in largest]

    def _describe(self, key: str) -> dict | None:
        """A place's own facts: key, name, kind, point and box; None for a key that is no place."""
        if key.startswith("w:"):
            water = self._by_key.get(key)
            if water is None:
                return None
            _key, name, lat, lon = water
            return {"key": key, "name": name, "kind": "waters", "lat": lat, "lon": lon, "bbox": _water_box(lat, lon)}
        country = self._countries.get(key)
        if country is None:
            return None
        label = country.get("label") or [0.0, 0.0]
        return {"key": key, "name": country["name"], "kind": "country", "lat": float(label[1]),
                "lon": float(label[0]), "bbox": self._country_box(country)}

    def _gather(self, items, now: float, off) -> tuple[int, int, dict[str, list]]:
        """The stories that count, and per place [(item, how), ...]. The cache keeps only the stories held."""
        stories = placed = 0
        per: dict[str, list] = {}
        held = set()
        for item in items:
            held.add(item.id)
            if not counted(item, now, off):
                continue
            stories += 1
            places = self.where(snapshot(item))
            if places:
                placed += 1
            for key, how in places:
                per.setdefault(key, []).append((item, how))
        for gone in [item_id for item_id in list(self._cache) if item_id not in held]:
            self._cache.pop(gone, None)
        return stories, placed, per

    def tally(self, items, now: float, off=()) -> dict:
        """GET /api/news/busiest, without "on", "rev" and "lists": the places with the most stories, at most
        PLACES_MOST, ranked by count, then the most serious story, then the newest, then the name."""
        off = frozenset(off or ())
        stories, placed, per = self._gather(items, now, off)
        places = []
        for key, found in per.items():
            place = self._describe(key)
            if place is None:
                continue
            press = sum(1 for item, _how in found if item.kind == "press")
            # The first of the place's own news (newest first, then by id): the same story when it opens.
            newest = min(found, key=lambda one: (-one[0].published, one[0].id))[0]
            places.append({
                "key": key, "name": place["name"], "kind": place["kind"], "count": len(found),
                "press": press, "official": len(found) - press,
                "severity": max(item.severity for item, _how in found),
                "newest": [newest.id, newest.title, newest.source, newest.published],
                "lat": place["lat"], "lon": place["lon"], "bbox": place["bbox"],
            })
        places.sort(key=lambda one: (-one["count"], -one["severity"], -one["newest"][3], one["name"].casefold(),
                                     one["key"]))
        return {"hours": BUSIEST_HOURS, "since": now - WINDOW_SECONDS, "stories": stories, "placed": placed,
                "places": places[:PLACES_MOST]}

    def place(self, items, key: str, now: float, off=()) -> dict | None:
        """One place's stories (GET /api/news/busiest/<key>): {"place", "found": [(item, how), ...] newest
        first, "total"}; None for a key that is no place."""
        if not isinstance(key, str) or not KEY.match(key):
            return None
        place = self._describe(key)
        if place is None:
            return None
        off = frozenset(off or ())
        _stories, _placed, per = self._gather(items, now, off)
        found = sorted(per.get(key, ()), key=lambda one: (-one[0].published, one[0].id))
        press = sum(1 for item, _how in found if item.kind == "press")
        newest = found[0][0] if found else None
        summary = {**place, "count": len(found), "press": press, "official": len(found) - press,
                   "severity": max((item.severity for item, _how in found), default=0),
                   "newest": [newest.id, newest.title, newest.source, newest.published] if newest else None}
        return {"place": summary, "found": found, "total": len(found)}


def _water_box(lat: float, lon: float) -> list[float]:
    """About WATER_HALF_DEGREES of latitude either side of the point, as wide on the ground."""
    across = WATER_HALF_DEGREES / max(0.1, math.cos(math.radians(lat)))
    west = max(-180.0, lon - across)
    east = min(180.0, lon + across)
    return [round(west, 4), round(max(-85.0, lat - WATER_HALF_DEGREES), 4), round(east, 4),
            round(min(85.0, lat + WATER_HALF_DEGREES), 4)]
