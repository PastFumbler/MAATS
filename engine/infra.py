"""Ports and airports on the map (docs/ARCHITECTURE.md, "Ports and airports on the map").

Two layers, "ports" and "airports", drawn from the place lists already on
this PC (engine/placedb.py: OurAirports' airports and runways, Wikidata's
coded ports, Natural Earth's ports with a size rank). Nothing here asks
anyone anything: the marks of the area in view come from the place file,
and a card's live part only from what the engine already holds (the ships
and planes in memory, the routes a plane feed has learnt, the cameras and
news held, the weather of the view).

    view(db, bbox, zoom, ports, airports)   the marks of one view (GET /api/infra)
    Card(...).answer(place_id)              one card (GET /api/infra/<id>)
    link_of(db, place_id, which)            the one address POST /api/open {"place": ...} may open

Hidden planes (a privacy or blocking mark from their feed) are never
listed or counted here.
"""

import math
import re
from urllib.parse import urlsplit, urlunsplit

from .cameras.links import why_not
from .destination import _shorthand, _squash, country_name
from .placedb import PlaceDB, Place, km_between, name_keys, normalise
from .protocol import I_ALT, I_ID, I_KIND, I_LAT, I_LON, I_NAME, I_SPEED, I_COURSE, KIND_PLANE, KIND_SHIP

# ------------------------------------------------------------- the rules

# An airport by its size (3 large, 2 medium, 1 small with scheduled flights):
# its mark (a small plane and its code) from this zoom, its full name from that one.
AIRPORT_ZOOMS = {3: (4, 7), 2: (7, 9), 1: (9, 10)}
AIRPORT_WORDS = {3: "Large airport", 2: "Medium airport", 1: "Small airport"}
# A port by its size class: (class, least Natural Earth size, ring from, name from). Natural
# Earth's size is 11 minus its scalerank (3 to 8 in its list: 8 the largest). A port without
# a rank (Wikidata's coded ports) is drawn as a very small one.
PORT_CLASSES = (("large", 7, 4, 5), ("medium", 5, 6, 7), ("small", 4, 8, 9), ("very small", 1, 9, 10))
PORT_RANK = {"large": 3, "medium": 2, "small": 1, "very small": 0}
PORT_WORDS = {"large": "Large port", "medium": "Medium port", "small": "Small port", "very small": "Very small port"}
UNRANKED_WORDS = "Port (its size is not in the lists)"

MARKS_MOST = 300            # marks in one answer, at most
ROWS_ASKED = 1500           # rows read from the file per kind before the marks are chosen
SAME_PORT_KM = 3.0          # a coded port this close to a ranked one is the same port, drawn once
SPREAD_COLUMNS, SPREAD_ROWS = 8, 6

PLANES_KM = 20.0            # "planes within 20 km now"
LOW_FEET = 3000             # "low": below this, not on the ground
SHIPS_KM = 10.0             # "ships within 10 km now"
STOPPED_KN = 0.5            # a ship slower than this is stopped
ROUTES_KM = 100.0           # Arriving and Leaving: planes within 100 km
ROWS_MOST = 30              # rows of a card's list, at most
HEADING_KM = 10.0           # a ship's destination this close to the port names it
CODED_NEAR_KM = 5.0         # coded places this near a port lend it their codes
TOWNS_NEAR_KM = 30.0        # the town a port is "in"
NEWS_KM = 50.0              # news within 50 km, or naming the place
NEWS_MOST = 5
CAMERAS_KM = 10.0
CAMERAS_MOST = 5

BOARDS = "Departure and arrival boards are not available from free sources."
CREDIT_AIRPORTS = "Airport data: OurAirports (public domain)"
CREDIT_PORTS = "Port data: Natural Earth (public domain), Wikidata (CC0)"
CREDIT_GEONAMES = "Town names: GeoNames (CC BY 4.0)"
CREDIT_FAKE = "Test data: made up by Planeteer - MAATS, from nobody."

PLACE_ID = re.compile(r"^[agnq]:[A-Za-z0-9._-]{1,40}$")
_HOST = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")

_SURFACES = {"ASP": "asphalt", "ASPH": "asphalt", "ASPHALT": "asphalt", "BIT": "asphalt", "CON": "concrete",
             "CONC": "concrete", "CONCRETE": "concrete", "PEM": "asphalt or concrete", "GRS": "grass",
             "GRASS": "grass", "TURF": "grass", "GRE": "gravel", "GRV": "gravel", "GVL": "gravel",
             "GRAVEL": "gravel", "DIRT": "dirt", "SAND": "sand", "WATER": "water", "SNOW": "snow",
             "ICE": "ice", "COR": "coral", "CORAL": "coral", "CLA": "clay", "CLAY": "clay", "MATS": "metal mats"}


def surface_words(text) -> str | None:
    """A runway surface as words: "ASP" is asphalt; an unknown one as the list gives it."""
    if not isinstance(text, str) or not text.strip():
        return None
    key = re.sub(r"[^A-Z]", "", text.upper())
    return _SURFACES.get(key) or text.strip().lower()[:40]


def port_class(size: int | None) -> str:
    """large, medium, small or very small, by Natural Earth's size (None: very small)."""
    if size is None:
        return "very small"
    for name, least, _ring, _name in PORT_CLASSES:
        if size >= least:
            return name
    return "very small"


# ------------------------------------------------------------- the view


def bbox_problem(bbox, zoom) -> str | None:
    """Why a box and zoom cannot be answered (a 400), or None."""
    if (len(bbox) != 4 or not all(isinstance(v, float) and math.isfinite(v) for v in bbox)
            or not isinstance(zoom, float) or not math.isfinite(zoom)):
        return "wanted: bbox=west,south,east,north and zoom, as numbers"
    west, south, east, north = bbox
    if not (-90 <= south <= north <= 90) or not (-180 <= west <= 180) or not (-180 <= east <= 180):
        return "the box lies outside the world"
    if not 0 <= zoom <= 24:
        return "zoom must be from 0 to 24"
    return None


def _spread(rows: list[dict], bbox, limit: int) -> tuple[list[dict], bool]:
    """At most `limit` marks, the larger first; within the size that no
    longer fits whole, taken in turn from each part of the view, so that the
    marks are spread over it rather than piled into its first corner."""
    if len(rows) <= limit:
        return rows, False
    west, south, east, north = bbox
    width = (east - west) % 360.0 or 360.0
    height = max(1e-9, north - south)
    out: list[dict] = []
    for rank in sorted({row["rank"] for row in rows}, reverse=True):
        tier = [row for row in rows if row["rank"] == rank]
        if len(out) + len(tier) <= limit:
            out += tier
            continue
        cells: dict[tuple[int, int], list[dict]] = {}
        for row in tier:
            column = min(SPREAD_COLUMNS - 1, int(((row["lon"] - west) % 360.0) / width * SPREAD_COLUMNS))
            line = min(SPREAD_ROWS - 1, max(0, int((row["lat"] - south) / height * SPREAD_ROWS)))
            cells.setdefault((column, line), []).append(row)
        queues = [cells[key] for key in sorted(cells)]
        while len(out) < limit and queues:
            for queue in list(queues):
                if len(out) >= limit:
                    break
                out.append(queue.pop(0))
                if not queue:
                    queues.remove(queue)
        break
    return out, True


def _airport_marks(db: PlaceDB, bbox, zoom: float) -> list[dict]:
    sizes = tuple(size for size in (3, 2) if zoom >= AIRPORT_ZOOMS[size][0])
    small = zoom >= AIRPORT_ZOOMS[1][0]
    if not sizes and not small:
        return []
    marks = []
    for place_id, name, lat, lon, size, iata, icao, _flights in db.airports_in(bbox, sizes, small, ROWS_ASKED):
        size = size if size in AIRPORT_ZOOMS else 1
        mark_from, name_from = AIRPORT_ZOOMS[size]
        marks.append({"id": place_id, "kind": "airport", "lat": lat, "lon": lon,
                      "size": AIRPORT_WORDS[size].split()[0].lower(), "rank": size,
                      "code": iata or icao, "name": name, "mark_from": mark_from, "name_from": name_from})
    return marks


def _port_marks(db: PlaceDB, bbox, zoom: float) -> list[dict]:
    least = None
    for _name, size, ring_from, _name_from in PORT_CLASSES:
        if zoom >= ring_from:
            least = size
    unranked = zoom >= PORT_CLASSES[-1][2]
    if least is None and not unranked:
        return []
    found = db.ports_in(bbox, least, unranked, ROWS_ASKED)
    ranked = [row for row in found if row[4] is not None]
    marks, codes = [], {}
    for place_id, name, lat, lon, size, code in found:
        if size is None:
            # A coded port at the spot of a ranked one is that port: drawn once, its code lent.
            twin = next((row for row in ranked if km_between(lat, lon, row[2], row[3]) <= SAME_PORT_KM), None)
            if twin is not None:
                if code and twin[0] not in codes:
                    codes[twin[0]] = code
                continue
        kind = port_class(size)
        _class, _least, ring_from, name_from = next(row for row in PORT_CLASSES if row[0] == kind)
        marks.append({"id": place_id, "kind": "port", "lat": lat, "lon": lon, "size": kind,
                      "rank": PORT_RANK[kind], "code": code, "name": name, "mark_from": ring_from,
                      "name_from": name_from})
    for mark in marks:
        if mark["code"] is None and mark["id"] in codes:
            mark["code"] = codes[mark["id"]]
    return marks


def view(db: PlaceDB | None, bbox, zoom: float, ports: bool, airports: bool) -> dict:
    """GET /api/infra: the marks of the layers that are on, inside the box,
    at this zoom (the larger first, at most MARKS_MOST). Nothing while both
    layers are off or the lists are not on this PC."""
    answer = {"ports": ports, "airports": airports, "lists": db.lists if db is not None else "none",
              "zoom": zoom, "marks": [], "more": False}
    if db is None or not (ports or airports):
        return answer
    marks = (_airport_marks(db, bbox, zoom) if airports else []) + (_port_marks(db, bbox, zoom) if ports else [])
    marks.sort(key=lambda mark: (-mark["rank"], mark["kind"] != "airport", mark["id"]))
    chosen, more = _spread(marks, bbox, MARKS_MOST)
    answer["marks"], answer["more"] = chosen, more
    return answer


# ------------------------------------------------------------- links


def link_ok(address, wikipedia: bool = False) -> str | None:
    """`address` when the engine may open it, else None: a plain https
    address (no backslash, no name or password before the host, no port, only
    plain characters), on a public host; with `wikipedia`, on a host under
    wikipedia.org. What is given back is built again from the parts checked."""
    if not isinstance(address, str) or len(address) > 500 or "\\" in address:
        return None
    if any(ord(character) < 33 or ord(character) > 126 for character in address):
        return None
    try:
        parts = urlsplit(address)
        port = parts.port
    except ValueError:
        return None
    host = parts.hostname or ""
    if parts.scheme != "https" or port is not None or parts.netloc.lower() != host or not _HOST.match(host):
        return None
    if wikipedia and not (host.endswith(".wikipedia.org") and len(host) > len(".wikipedia.org")):
        return None
    if why_not(address) is not None:
        return None
    return urlunsplit(("https", host, parts.path, parts.query, parts.fragment))


def _links(db: PlaceDB, place_id: str) -> dict:
    info = db.airport_info(place_id) if place_id.startswith("a:") else None
    wiki = link_ok(info.get("wikipedia"), wikipedia=True) if info else None
    site = link_ok(info.get("home")) if info else None
    return {"wikipedia": urlsplit(wiki).hostname if wiki else None, "site": urlsplit(site).hostname if site else None}


def link_of(db: PlaceDB | None, place_id: str, which: str) -> str | None:
    """The address POST /api/open {"place": "wikipedia:<id>" | "site:<id>"} opens: the
    one the place list gives, checked again; None when there is none to open."""
    if db is None or which not in ("wikipedia", "site") or not PLACE_ID.match(place_id or ""):
        return None
    info = db.airport_info(place_id) if place_id.startswith("a:") else None
    if not info:
        return None
    return link_ok(info.get("wikipedia"), wikipedia=True) if which == "wikipedia" else link_ok(info.get("home"))


# ------------------------------------------------------------- the card


def _near(items: dict, lat: float, lon: float, km: float, kind: int):
    """(item, distance) of the held objects of one kind within `km`."""
    dlat = km / 111.0
    dlon = km / (111.0 * max(0.01, math.cos(math.radians(min(89.9, abs(lat))))))
    for item in items.values():
        if item[I_KIND] != kind:
            continue
        ilat, ilon = item[I_LAT], item[I_LON]
        if abs(ilat - lat) > dlat or abs((ilon - lon + 180.0) % 360.0 - 180.0) > dlon:
            continue
        distance = km_between(lat, lon, ilat, ilon)
        if distance <= km:
            yield item, distance


def _end_words(end: dict | None) -> str | None:
    if not end:
        return None
    code = end.get("iata") or end.get("icao")
    name = end.get("name")
    words = f"{name} ({code})" if name and code else name or code
    if words and end.get("town") and end["town"].lower() not in words.lower():
        words += f", {end['town']}"
    return words


def end_matches(end: dict | None, codes: set[str]) -> bool:
    """A route end names this airport: its ICAO or its IATA code is one of the airport's."""
    if not end:
        return False
    return any(isinstance(end.get(key), str) and end[key].upper() in codes for key in ("icao", "iata"))


class Card:
    """One card: the place list's facts, and what the engine already holds near it."""

    def __init__(self, db: PlaceDB, world, sources: dict, destinations, layers: dict,
                 cameras_near=None, news_near=None, weather=None):
        self.db = db
        self.world = world
        self.sources = sources            # source id -> source
        self.destinations = destinations
        self.layers = layers
        self.cameras_near = cameras_near  # (lat, lon, km, most) -> [[id, name, km, mode]]
        self.news_near = news_near        # (lat, lon, km, names, most) -> [[id, title, km | None]]
        self.weather = weather            # (lat, lon) -> {"on", "in_view", "reading"}

    def _source(self, object_id: str):
        return self.sources.get(self.world.owner(object_id))

    def _hidden(self, object_id: str) -> bool:
        source = self._source(object_id)
        return source is not None and source.hidden(object_id)

    def answer(self, place_id: str) -> dict | None:
        place = self.db.place(place_id) if PLACE_ID.match(place_id or "") else None
        if place is None or not place.located or place.kind not in ("airport", "port"):
            return None
        if place.kind == "airport":
            return self._airport(place)
        return self._port(place)

    # -- what both kinds share

    def _where(self, place: Place, town: str | None) -> tuple[str | None, bool]:
        """"Town, Region, Country", and whether GeoNames' names were used."""
        region = self.db.region_name(place.region)
        used = False
        if town is None:
            near = self.db.towns_near(place.lat, place.lon, TOWNS_NEAR_KM, place.cc)
            if near:
                town = near[0][1].name
                region = region or self.db.region_name(near[0][1].region)
                used = True
        parts = [part for part in (town, region, country_name(place.cc)) if part]
        unique = [part for index, part in enumerate(parts) if part not in parts[:index]]
        return (", ".join(unique) or None), used

    def _shared(self, place: Place) -> dict:
        names = [key for key in name_keys(place.name or "", place.kind == "port") if len(key) >= 5]
        names = [key for key in names if key not in ("AIRPORT", "HARBOUR", "HARBOR")]
        return {
            "id": place.id, "kind": place.kind, "name": place.name, "lat": place.lat, "lon": place.lon,
            "cameras_near": (self.cameras_near(place.lat, place.lon, CAMERAS_KM, CAMERAS_MOST)
                             if self.layers.get("cameras") and self.cameras_near else None),
            "news_near": (self.news_near(place.lat, place.lon, NEWS_KM, _news_names(place), NEWS_MOST)
                          if self.layers.get("news") and self.news_near else None),
            "weather": self.weather(place.lat, place.lon) if self.weather else
            {"on": bool(self.layers.get("weather")), "in_view": False, "reading": None},
            "links": _links(self.db, place.id),
            "boards": BOARDS if place.kind == "airport" else None,
            "lists": self.db.lists, "_names": names,
        }

    def _ships(self, place: Place) -> dict:
        on = bool(self.layers.get("ships"))
        count = stopped = 0
        if on:
            for item, _km in _near(self.world.items, place.lat, place.lon, SHIPS_KM, KIND_SHIP):
                count += 1
                stopped += (item[I_SPEED] or 0) < STOPPED_KN
        return {"on": on, "km": SHIPS_KM, "count": count, "stopped": stopped, "moving": count - stopped}

    # -- an airport

    def _airport(self, place: Place) -> dict:
        info = self.db.airport_info(place.id) or {}
        codes = self.db.airport_codes(place.id)
        iata = next((code for code in codes if len(code) == 3), None)
        icao = next((code for code in codes if len(code) == 4), None)
        title = f"{place.name} ({' / '.join(codes)})" if codes else place.name
        where, geonames = self._where(place, info.get("town"))
        size = AIRPORT_WORDS.get(place.size, "Airport")
        if info.get("type") == "seaplane_base":
            size = "Seaplane base"
        if info:
            size += ", scheduled flights" if info.get("scheduled") else ", no scheduled flights"
        facts = []
        if isinstance(info.get("elevation_ft"), int):
            feet = info["elevation_ft"]
            facts.append(["Elevation", f"{feet:,} ft ({round(feet * 0.3048):,} m)"])
        if iata or icao:
            facts.append(["Codes", ", ".join(f"{kind} {code}" for kind, code in (("IATA", iata), ("ICAO", icao))
                                             if code)])
        runways = None
        if self.db.runways_known:
            runways = [{"name": runway["name"], "length_m": _metres(runway["length_ft"]),
                        "width_m": _metres(runway["width_ft"]), "surface": surface_words(runway["surface"]),
                        "lit": runway["lighted"], "closed": runway["closed"]}
                       for runway in (self.db.runways(place.id) or [])][:12]
        planes, arriving, leaving = self._planes(place, set(codes))
        credits = [CREDIT_FAKE] if self.db.lists == "fake" else [CREDIT_AIRPORTS] + ([CREDIT_GEONAMES] if geonames else [])
        card = self._shared(place)
        card.pop("_names")
        return {**card, "title": title, "codes": codes, "where": where, "size": size, "facts": facts,
                "runways": runways, "planes": planes, "ships": self._ships(place), "heading": None,
                "arriving": arriving, "leaving": leaving, "credits": credits}

    def _planes_near(self, place: Place) -> dict:
        """The planes held within PLANES_KM (hidden ones never counted): on
        the ground, low (below LOW_FEET) and in all. Both kinds of card."""
        on = bool(self.layers.get("planes"))
        count = ground = low = 0
        if on:
            for item, _km in _near(self.world.items, place.lat, place.lon, PLANES_KM, KIND_PLANE):
                if self._hidden(item[I_ID]):
                    continue
                altitude = item[I_ALT] if len(item) > I_ALT else None
                count += 1
                if altitude == 0:
                    ground += 1
                elif isinstance(altitude, (int, float)) and altitude < LOW_FEET:
                    low += 1
        return {"on": on, "km": PLANES_KM, "count": count, "ground": ground, "low": low}

    def _planes(self, place: Place, codes: set[str]) -> tuple[dict, dict, dict]:
        on = bool(self.layers.get("planes"))
        near = known = 0
        arriving, leaving = [], []
        if on:
            for item, km in _near(self.world.items, place.lat, place.lon, ROUTES_KM, KIND_PLANE):
                object_id = item[I_ID]
                if self._hidden(object_id):
                    continue
                altitude = item[I_ALT] if len(item) > I_ALT else None
                near += 1
                source = self._source(object_id)
                route = source.route_of(object_id) if source is not None else None
                if not route:
                    continue
                known += 1
                row = [object_id, item[I_NAME] or object_id[2:].upper(), None, round(km, 1),
                       altitude if isinstance(altitude, (int, float)) else None]
                if end_matches(route.get("destination"), codes):
                    arriving.append([*row[:2], _end_words(route.get("origin")), *row[3:]])
                if end_matches(route.get("origin"), codes):
                    leaving.append([*row[:2], _end_words(route.get("destination")), *row[3:]])
        for rows in (arriving, leaving):
            rows.sort(key=lambda row: (row[3], row[0]))
        shared = {"on": on, "km": ROUTES_KM, "near": near, "known": known}
        return (self._planes_near(place), {**shared, "count": len(arriving), "rows": arriving[:ROWS_MOST]},
                {**shared, "count": len(leaving), "rows": leaving[:ROWS_MOST]})

    # -- a port

    def _port(self, place: Place) -> dict:
        coded = [(km, other) for km, other in self.db.places_near(place.lat, place.lon, CODED_NEAR_KM, ("port", "town"))
                 if other.id[:2] == "q:"]
        codes = []
        for _km, other in [(0.0, place)] + coded:
            for code in self.db.codes_of(other.id):
                if code not in codes and (other.id == place.id or other.port or not codes):
                    codes.append(code)
        title = f"{place.name} ({' / '.join(codes[:3])})" if codes else place.name
        where, geonames = self._where(place, None)
        kind = port_class(place.size)
        size = PORT_WORDS[kind] if place.size is not None else UNRANKED_WORDS
        facts = []
        if codes:
            facts.append(["Port code" if len(codes) == 1 else "Port codes", ", ".join(codes[:5])])
        source = self.db.source_of(place.id)
        if source == "naturalearth" or (source == "fake" and place.id.startswith("n:")):
            facts.append(["Listed by", f"Natural Earth, size rank {11 - place.size} (1 is the largest)"
                          if place.size is not None else "Natural Earth"])
        elif place.id.startswith("q:"):
            facts.append(["Listed by", "Wikidata, as a place with a port code"])
        card = self._shared(place)
        names = card.pop("_names")
        credits = [CREDIT_FAKE] if self.db.lists == "fake" else [CREDIT_PORTS] + ([CREDIT_GEONAMES] if geonames else [])
        return {**card, "title": title, "codes": codes, "where": where, "size": size, "facts": facts,
                "runways": None, "planes": self._planes_near(place), "ships": self._ships(place),
                "heading": self._heading(place, codes, names), "arriving": None, "leaving": None,
                "credits": credits}

    def _heading(self, place: Place, codes: list[str], names: list[str]) -> dict:
        """The ships held that name this port as their destination (the
        destination rules of "Places and ship destinations": their reading
        lies within HEADING_KM of the port, or is the port itself)."""
        on = bool(self.layers.get("ships"))
        if not on:
            return {"on": False, "count": 0, "rows": []}
        squashed = set(codes) | {short for short, code in _shorthand().items() if code in codes}
        towns = [town.name for _km, town in self.db.towns_near(place.lat, place.lon, HEADING_KM)]
        words = {normalise(name) for name in towns if len(normalise(name)) >= 4} | set(names)
        words = {word for word in words if word}
        rows = []
        for item in self.world.items.values():
            if item[I_KIND] != KIND_SHIP:
                continue
            source = self._source(item[I_ID])
            raw = source.destination_of(item[I_ID]) if source is not None else None
            if not raw or not _may_name(raw, squashed, words):
                continue
            try:
                read = self.destinations.read(raw, item[I_LAT], item[I_LON], item[I_SPEED], item[I_COURSE])
            except Exception:  # one odd text must not cost the card its list
                continue
            to = read.get("to") or {}
            if to.get("conf") is None or to.get("lat") is None or read.get("two_way") == "unsure":
                continue
            if to.get("id") != place.id and km_between(place.lat, place.lon, to["lat"], to["lon"]) > HEADING_KM:
                continue
            km = round(km_between(item[I_LAT], item[I_LON], place.lat, place.lon), 1)
            rows.append([item[I_ID], item[I_NAME] or item[I_ID][2:], raw, km, to["conf"]])
        rows.sort(key=lambda row: (row[3], row[0]))
        return {"on": True, "count": len(rows), "rows": rows[:ROWS_MOST]}


def _may_name(raw: str, codes: set[str], words: set[str]) -> bool:
    """A quick look before the destination rules read a text: does it hold one
    of the port's codes (or a shorthand of one), or one of its names?"""
    key = normalise(raw)
    squashed = _squash(key)
    if any(code in squashed for code in codes):
        return True
    padded = f" {key} "
    return any(f" {word} " in padded for word in words)


def _news_names(place: Place) -> list[str]:
    """The names a news item may name the place by: its name, and for an
    airport or port also without its "Airport", "International", "Port of"."""
    key = normalise(place.name or "")
    names = {key}
    trimmed = re.sub(r"\b(INTERNATIONAL|AIRPORT|AIRFIELD|AERODROME|AIRSTRIP|FIELD)\b", " ", key)
    trimmed = re.sub(r"^(PORT OF|HARBOUR OF|HARBOR OF) ", "", " ".join(trimmed.split()))
    trimmed = re.sub(r" (PORT|HARBOUR|HARBOR|PIER)$", "", trimmed)
    names.add(trimmed)
    return sorted(name for name in names if len(name) >= 5)


def _metres(feet) -> int | None:
    return round(feet * 0.3048) if isinstance(feet, (int, float)) else None


# ------------------------------------------------------------- a plane's planned route


def _airport_reading(db: PlaceDB | None, end: dict | None) -> dict | None:
    """One end of a plane's held route as a reading of the destination rules
    (READING_KEYS), kind "airport": found in the place list by its ICAO code,
    then its IATA code; else at the point the route itself gives."""
    if not end:
        return None
    code = end.get("iata") or end.get("icao")
    text = code or end.get("name")
    if not text:
        return None
    place = None
    if db is not None:
        for kind in ("icao", "iata"):
            value = end.get(kind)
            if isinstance(value, str) and value:
                found = [p for p in db.airports_by_code(value.upper(), kind) if p.located]
                if found:
                    place = found[0]
                    break
    name = (place.name if place else None) or end.get("name")
    country = (country_name(place.cc) if place else None) or end.get("country")
    lat = place.lat if place else end.get("lat")
    lon = place.lon if place else end.get("lon")
    point = (isinstance(lat, (int, float)) and isinstance(lon, (int, float))
             and -90 <= lat <= 90 and -180 <= lon <= 180)
    words = ", ".join(part for part in (name, country) if part) or text
    return {"text": text, "conf": "sure", "label": f"{code} - {words}" if code else words, "code": code,
            "name": name, "place": end.get("town"), "region": None, "country": country,
            "cc": place.cc if place else None, "kind": "airport", "id": place.id if place else None,
            "lat": lat if point else None, "lon": lon if point else None}


def plane_destination(db: PlaceDB | None, route: dict | None, lat, lon, speed_kn) -> dict | None:
    """`destination` of GET /api/object for a plane: where the route its feed
    already holds says it is going ("planned": the route was filed for the
    flight number and may be out of date). None without a held destination."""
    if not route:
        return None
    to = _airport_reading(db, route.get("destination"))
    if to is None:
        return None
    origin = _airport_reading(db, route.get("origin"))
    km = hours = None
    if to["lat"] is not None and isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
        km = round(km_between(lat, lon, to["lat"], to["lon"]), 1)
        if isinstance(speed_kn, (int, float)) and speed_kn >= 50:
            hours = round(km / (speed_kn * 1.852), 1)
    return {"raw": to["text"], "to": to, "from": origin, "km": km, "hours": hours,
            "lists": db.lists if db is not None else "none", "partial": bool(db is not None and db.partial),
            "two_way": None, "planned": True}
