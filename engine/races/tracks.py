"""The outline of a race's track (docs/ARCHITECTURE.md, "Races", "Track outlines").

    finder = TrackFinder(data_home() / "races" / "tracks")
    finder.layer_on(fetcher)                # the Races layer came on: the f1-circuits file, once
    await finder.track(race, fetcher)       # TRACK for one RACE (GET /api/races/<id>/track)
    finder.status(running)                  # the status entry `race-tracks`
    await finder.layer_off()                # the layer went off: whatever is under way stops

Where a shape comes from, in this order:

0. The layout rules of circuits.json ("outline"): for a series at a
   circuit, either "none" (the layout it races is not to be had: the 24 Hours
   of Le Mans) or the layout's length in km (NASCAR on the ovals): then
   f1-circuits is not used, and OpenStreetMap's closed loop nearest that
   length, within 12 %, is the track, or there is none.
1. f1-circuits (github.com/bacinger/f1-circuits, MIT licence): one file of
   the Formula 1 tracks, pinned to one commit, downloaded ONCE into the
   data folder with its LICENSE.md. A race is matched to the track whose
   line passes within 3 km of its point.
2. OpenStreetMap, through the public Overpass server: ONE small question
   for a track f1-circuits lacks, only when its flag is clicked, only once
   (the ways are kept in the data folder, a "nothing there" too). The
   longest closed loop is the main track; the other pieces are drawn thinner.
   Not asked for a Formula E round its calendar puts on the town.
3. A rally: no outline, and nobody is asked.

Every request goes through the news's one polite queue (engine/news/fetch.py).
Nothing of it is ever in the repository. Everything a service sends is
untrusted and checked here.
"""

import asyncio
import json
import logging
import math
import os
import re
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

from ..cameras.base import Busy, SourceError
from .base import SERIES, finite, plain
from .handlist import CIRCUITS_FILE

log = logging.getLogger(__name__)

# ------------------------------------------------------------ f1-circuits

F1_HOST = "raw.githubusercontent.com"
F1_COMMIT = "fda4a2f74728fa033c81ba8d3b628966a4a095d2"      # 23 Nov 2026; pinned
F1_BASE = f"https://{F1_HOST}/bacinger/f1-circuits/{F1_COMMIT}"
F1_FILE = "f1-circuits.geojson"
LICENCE_FILE = "LICENSE.md"
FETCHED_FILE = "fetched.json"
F1_MAX_BYTES = 1024 * 1024
LICENCE_MAX_BYTES = 64 * 1024
F1_TRACKS_MOST = 100
MATCH_KM = 3.0                  # a race is matched to an f1-circuits track whose line passes this near
NAME_KM = 50.0                  # ... or, for the Formula 1 weekend's series, one this near that it names
F1_WEEKEND = frozenset({"f1", "f2", "f3", "f1-academy"})    # the series that race on the Formula 1 layouts
CLOSE_KM = 0.3                 # a line whose ends are this near is closed into a loop

# ---------------------------------------------------------- OpenStreetMap

OVERPASS_HOST = "overpass-api.de"
OVERPASS_URL = f"https://{OVERPASS_HOST}/api/interpreter"
AROUND_METRES = 3000
OVERPASS_GAP = 10.0             # never two Overpass questions within this many seconds
OVERPASS_MAX_BYTES = 2 * 1024 * 1024
WAYS_MOST = 2000
POINTS_PER_WAY = 5000
POINTS_MOST = 20000
PIECES_MOST = 300
REUSE_KM = 1.0                  # a kept answer serves any race this near its point
KEEP_SECONDS = 180 * 24 * 3600.0
RETRY_SECONDS = 30 * 60.0       # a failed download is not tried again sooner (only a click tries)
LOOP_STEPS_MOST = 200_000       # the search for the longest loop stops after this many steps
LOOP_TOLERANCE = 0.12           # a layout of a given length: a loop within 12 % of it
EXTRA_FIT_KM = 2.0              # the flight fits the main line and the other pieces' points this near it
BUSY_SECONDS = 5 * 60.0         # after Overpass's "slow down" (429, 503): no question to it for this long, at least
TRACK_WAIT_SECONDS = 75.0       # the route waits this long, then answers "failed" (the download goes on)
TOWN_SERIES = frozenset({"fe"})  # their calendar puts a round on the town: OpenStreetMap is not asked there
RULE_KM = 1.5                   # a race is under a circuit's layout rules when it stands this near the circuit
SHAPES_KEPT = 64                # loops worked out, kept in memory

QUERY = """[out:json][timeout:25];
(
  way["highway"="raceway"](around:{metres},{lat},{lon});
  way["leisure"="track"]["sport"="motor"](around:{metres},{lat},{lon});
);
out geom;"""

STATES = ("found", "none", "rally", "failed")
_KEY = re.compile(r"^(-?[0-9]{1,2}\.[0-9]{3})_(-?[0-9]{1,3}\.[0-9]{3})$")
_F1_ID = re.compile(r"^[a-z0-9-]{1,24}$")
_PIT = re.compile(r"(^|[^a-z])pit")
_OVERPASS_TROUBLE = re.compile(r"error|timed out|out of memory", re.IGNORECASE)

CREDIT = "f1-circuits, OpenStreetMap"
LINK = "https://github.com/bacinger/f1-circuits"
CREDIT_DETAIL = ("Track outlines of the Formula 1 circuits: f1-circuits (github.com/bacinger/f1-circuits), "
                 "MIT licence, Copyright (c) 2019-2025 Tomislav Bacinger (the full licence is kept beside the "
                 "downloaded file, in the data folder's races\\tracks\\LICENSE.md); unofficial, not approved or "
                 "endorsed by Formula One Licensing B.V. Other track outlines: © OpenStreetMap contributors, "
                 "ODbL (openstreetmap.org/copyright), asked once per track when its flag is first clicked.")

Point = tuple[float, float]     # (lon, lat)


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in km."""
    rad = math.pi / 180
    a = (math.sin((lat2 - lat1) * rad / 2) ** 2
         + math.cos(lat1 * rad) * math.cos(lat2 * rad) * math.sin((lon2 - lon1) * rad / 2) ** 2)
    return 2 * 6371.0 * math.asin(min(1.0, math.sqrt(a)))


def _line_km(points: list[Point]) -> float:
    return sum(km(a[1], a[0], b[1], b[0]) for a, b in zip(points, points[1:]))


def _out(points) -> list[list[float]]:
    """A line for the wire: [[lon, lat], ...], at most 6 decimals."""
    return [[round(lon, 6), round(lat, 6)] for lon, lat in points]


def _point(lon, lat) -> Point | None:
    if not finite(lon) or not finite(lat) or not -180 <= lon <= 180 or not -90 <= lat <= 90:
        return None
    return float(lon), float(lat)


def box_of(lines) -> list[float] | None:
    """[west, south, east, north] of every line; across the 180 degree line
    the lines are put together first (east may then pass 180)."""
    points = [point for line in lines if line for point in line]
    if not points:
        return None
    reference = points[0][0]
    lons = [lon + 360 * round((reference - lon) / 360) for lon, _ in points]
    lats = [lat for _, lat in points]
    west, east = min(lons), max(lons)
    if west < -180:
        west, east = west + 360, east + 360
    elif west >= 180:
        west, east = west - 360, east - 360
    return [round(west, 6), round(min(lats), 6), round(east, 6), round(max(lats), 6)]


def fit_box(main, extra) -> list[float] | None:
    """The box the map flies to: the main line's, widened only by the points
    of the other pieces within EXTRA_FIT_KM of it (a long raceway passing by
    is drawn, not fitted); with no main line, every piece's."""
    if not main:
        return box_of(extra)
    reference = main[0][0]

    def put(point) -> tuple[float, float]:
        return point[0] + 360 * round((reference - point[0]) / 360), point[1]

    line = [put(point) for point in main]
    west, east = min(lon for lon, _ in line), max(lon for lon, _ in line)
    south, north = min(lat for _, lat in line), max(lat for _, lat in line)
    lat_pad = EXTRA_FIT_KM / 110.57
    lon_pad = EXTRA_FIT_KM / (111.32 * max(0.01, math.cos(math.radians((south + north) / 2))))
    near = [point for piece in extra for point in map(put, piece)
            if west - lon_pad <= point[0] <= east + lon_pad and south - lat_pad <= point[1] <= north + lat_pad]
    return box_of([line, near])


def answer(race_id: str, state: str, source: str | None = None, name: str | None = None,
           main=None, extra=(), start=None) -> dict:
    """TRACK of the contract."""
    extra = [list(piece) for piece in extra]
    found = state == "found"
    return {"id": race_id, "state": state, "source": source if found else None,
            "name": name if found else None, "main": main if found else None,
            "extra": extra if found else [], "start": start if found else None,
            "bbox": fit_box(main, extra) if found else None}


# ------------------------------------------------------------ f1-circuits

@dataclass(frozen=True)
class F1Track:
    id: str
    name: str
    location: str
    points: tuple[Point, ...]       # in the file's order: the first is the start/finish


def read_f1(body: bytes) -> list[F1Track]:
    """The tracks of f1-circuits.geojson. Raises SourceError when it is not that file."""
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise SourceError("the f1-circuits file is not JSON") from None
    features = data.get("features") if isinstance(data, dict) else None
    if not isinstance(features, list):
        raise SourceError("the f1-circuits file holds no list of tracks")
    tracks, seen = [], set()
    for feature in features[:F1_TRACKS_MOST]:
        if not isinstance(feature, dict):
            continue
        properties = feature.get("properties") if isinstance(feature.get("properties"), dict) else {}
        geometry = feature.get("geometry") if isinstance(feature.get("geometry"), dict) else {}
        track_id = properties.get("id")
        if not isinstance(track_id, str) or not _F1_ID.match(track_id) or track_id in seen:
            continue
        lines = geometry.get("coordinates")
        if geometry.get("type") == "MultiLineString" and isinstance(lines, list):
            lines = max((line for line in lines if isinstance(line, list)), key=len, default=None)
        elif geometry.get("type") != "LineString":
            continue
        if not isinstance(lines, list) or not 2 <= len(lines) <= POINTS_PER_WAY:
            continue
        points = []
        for pair in lines:
            point = _point(pair[0], pair[1]) if isinstance(pair, list) and len(pair) >= 2 else None
            if point is None:
                break
            points.append(point)
        else:
            seen.add(track_id)
            tracks.append(F1Track(track_id, plain(properties.get("Name")) or track_id,
                                  plain(properties.get("Location")) or "", tuple(points)))
    if not tracks:
        raise SourceError("the f1-circuits file holds no readable track")
    return tracks


def _nearest_km(track: F1Track, lat: float, lon: float) -> float:
    return min(km(lat, lon, point[1], point[0]) for point in track.points)


def _folded(text: str) -> str:
    """Text for comparing names: no accents, no case, single spaces ("São Paulo" is "sao paulo")."""
    bare = "".join(letter for letter in unicodedata.normalize("NFKD", text) if not unicodedata.combining(letter))
    return " ".join(re.sub(r"[^\w]+", " ", bare.casefold()).split())


def match_f1(tracks: list[F1Track], lat: float, lon: float, words: str = "", by_name: bool = False) -> F1Track | None:
    """The track whose line passes nearest the race's point, if within
    MATCH_KM. Of two that near, the one whose name or place appears in the
    race's own words (its place and name) wins, else the nearer.

    `by_name` (a series of the Formula 1 weekend: F1, F2, F3, F1 Academy):
    failing that, a track within NAME_KM whose name or place appears in the
    race's words. The calendars put some of those rounds on the town rather
    than the track (Abu Dhabi: 26 km from Yas Marina)."""
    folded = f" {_folded(words)} "

    def named(track: F1Track) -> bool:
        return any(part and f" {_folded(part)} " in folded for part in (track.name, track.location))

    near = [(distance, track) for track in tracks
            if (distance := _nearest_km(track, lat, lon)) <= MATCH_KM]
    if not near and by_name:
        near = [(distance, track) for track in tracks
                if named(track) and (distance := _nearest_km(track, lat, lon)) <= NAME_KM]
    if not near:
        return None
    near.sort(key=lambda one: (not named(one[1]), one[0], one[1].id))
    return near[0][1]


def f1_answer(race_id: str, track: F1Track) -> dict:
    points = list(track.points)
    if points[0] != points[-1] and km(points[0][1], points[0][0], points[-1][1], points[-1][0]) <= CLOSE_KM:
        points.append(points[0])
    return answer(race_id, "found", "f1-circuits", track.name, _out(points), (), _out(points[:1])[0])


# ----------------------------------------------------------- layout rules

@dataclass(frozen=True)
class Layouts:
    """One circuit's "outline" of circuits.json: series id (or "*", any
    other) -> "none", or (shape, km): the layout it races, "road" (a length:
    the loop nearest it) or "oval" ({"oval": km}: of the loops near that
    length, the one enclosing the most, the outer ring without the infield's
    chicanes)."""
    id: str
    lat: float
    lon: float
    rules: dict


def _length(value) -> float | None:
    return float(value) if finite(value) and 0.3 <= value <= 30 else None


def _layout(value):
    if value == "none":
        return "none"
    if _length(value) is not None:
        return "road", _length(value)
    if isinstance(value, dict) and len(value) == 1 and _length(value.get("oval")) is not None:
        return "oval", _length(value["oval"])
    return None


def read_layouts(path: Path = CIRCUITS_FILE) -> list[Layouts]:
    """The layout rules of circuits.json. A rule that cannot be read is left
    out (with a warning); the file not readable at all: none."""
    try:
        rows = json.loads(path.read_bytes().decode("utf-8")).get("circuits")
    except (OSError, ValueError, UnicodeDecodeError, RecursionError, AttributeError):
        log.warning("%s: the layout rules could not be read", path.name)
        return []
    found = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict) or "outline" not in row:
            continue
        outline, lat, lon = row.get("outline"), row.get("lat"), row.get("lon")
        rules = {}
        if isinstance(outline, dict) and _point(lon, lat) is not None:
            rules = {series: _layout(value) for series, value in outline.items()
                     if (series == "*" or series in SERIES) and _layout(value) is not None}
        if not rules or len(rules) != len(outline):     # (outline is a dict whenever rules is not empty)
            log.warning("%s: a layout rule of %s was left out", path.name, row.get("id"))
        if rules:
            found.append(Layouts(str(row.get("id")), float(lat), float(lon), rules))
    return found


def layout_of(layouts: list[Layouts], race: dict):
    """The rule for this race: "none", ("road" or "oval", km), or None (no
    rule: f1-circuits, else OpenStreetMap's longest loop). The race must stand
    within RULE_KM of the circuit; its series' own rule first, then "*"."""
    if not layouts:
        return None
    distance, nearest = min(((km(race["lat"], race["lon"], one.lat, one.lon), one) for one in layouts),
                            key=lambda pair: (pair[0], pair[1].id))
    if distance > RULE_KM:
        return None
    rules = nearest.rules
    return rules.get(race.get("series"), rules.get("*"))


# ---------------------------------------------------------- OpenStreetMap

def overpass_query(lat: float, lon: float) -> str:
    return QUERY.format(metres=AROUND_METRES, lat=f"{lat:.5f}", lon=f"{lon:.5f}")


def _is_pit(tags) -> bool:
    if not isinstance(tags, dict):
        return False
    return any(isinstance(tags.get(key), str) and _PIT.search(tags[key].lower())
               for key in ("name", "raceway", "service"))


def read_overpass(body: bytes, target: float | None = None) -> tuple[list | None, list]:
    """(the main track, the other pieces) of an Overpass answer, as wire
    lines (see shape_of). Raises SourceError when the answer is not one, or
    the server says it could not finish."""
    return shape_of(read_ways(body), target)


def read_ways(body: bytes) -> list[tuple[list[Point], bool]]:
    """The ways of an Overpass answer, checked and cut down: [(points, pit
    lane?), ...]. Raises SourceError when the answer is not one, or the
    server says it could not finish."""
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise SourceError("the OpenStreetMap answer is not JSON") from None
    if not isinstance(data, dict) or not isinstance(data.get("elements"), list):
        raise SourceError("the OpenStreetMap answer holds no list of ways")
    remark = data.get("remark")
    if isinstance(remark, str) and _OVERPASS_TROUBLE.search(remark):
        raise SourceError("the OpenStreetMap server could not finish the question")
    ways: list[tuple[list[Point], bool]] = []
    total = 0
    for element in data["elements"][:WAYS_MOST]:
        if not isinstance(element, dict) or element.get("type") != "way":
            continue
        geometry = element.get("geometry")
        if not isinstance(geometry, list) or not 2 <= len(geometry) <= POINTS_PER_WAY:
            continue
        points = []
        for node in geometry:
            point = _point(node.get("lon"), node.get("lat")) if isinstance(node, dict) else None
            if point is None:
                points = []
                break
            points.append((round(point[0], 6), round(point[1], 6)))     # as kept and as sent
        if len(points) < 2:
            continue
        if total + len(points) > POINTS_MOST:
            break
        total += len(points)
        ways.append((points, _is_pit(element.get("tags"))))
    return ways


def _edge(a: Point, b: Point) -> tuple[Point, Point]:
    return (a, b) if a < b else (b, a)


def shape_of(ways: list[tuple[list[Point], bool]], target: float | None = None,
             oval: bool = False) -> tuple[list | None, list]:
    """The ways joined where they share a point, cut at every junction into
    pieces; the longest closed loop of pieces that are not pit lanes is the
    main track, every other piece an extra (longest first, at most 300).
    With a `target` length in km (a layout rule): of the loops within
    LOOP_TOLERANCE of it, the nearest it, or with `oval` the one enclosing
    the most; none (main None) when no loop is that near."""
    near: dict[Point, set[Point]] = {}
    pit_edge: dict[tuple[Point, Point], bool] = {}
    for points, pit in ways:
        for a, b in zip(points, points[1:]):
            if a == b:
                continue
            near.setdefault(a, set()).add(b)
            near.setdefault(b, set()).add(a)
            edge = _edge(a, b)
            pit_edge[edge] = pit_edge.get(edge, True) and pit
    if not near:
        return None, []
    junctions = {point for point, others in near.items() if len(others) != 2}
    seen: set[tuple[Point, Point]] = set()

    def walk(start: Point, step: Point) -> list[Point]:
        path, before, here = [start, step], start, step
        while here not in junctions and here != start:
            one, two = near[here]
            ahead = two if one == before else one
            edge = _edge(here, ahead)
            if edge in seen:
                break
            seen.add(edge)
            path.append(ahead)
            before, here = here, ahead
        return path

    pieces: list[list[Point]] = []
    for start in [*sorted(junctions), *sorted(set(near) - junctions)]:
        for step in sorted(near[start]):
            if _edge(start, step) in seen:
                continue
            seen.add(_edge(start, step))
            pieces.append(walk(start, step))
    lengths = [_line_km(piece) for piece in pieces]
    pits = []
    for piece, length in zip(pieces, lengths):
        on_pit = sum(km(a[1], a[0], b[1], b[0]) for a, b in zip(piece, piece[1:]) if pit_edge[_edge(a, b)])
        pits.append(length > 0 and on_pit > length / 2)
    loop = _best_loop(pieces, lengths, [index for index, pit in enumerate(pits) if not pit], target, oval)
    if loop is None:
        loop = _best_loop(pieces, lengths, list(range(len(pieces))), target, oval)
    main = None
    used: set[int] = set()
    if loop is not None:
        points: list[Point] = []
        for index, forward in loop:
            piece = pieces[index] if forward else pieces[index][::-1]
            points.extend(piece if not points else piece[1:])
            used.add(index)
        main = _out(points)
    others = sorted((index for index in range(len(pieces)) if index not in used), key=lambda i: -lengths[i])
    return main, [_out(pieces[index]) for index in others[:PIECES_MOST]]


def _sweeps(pieces, allowed: list[int]) -> dict[int, float]:
    """Each allowed piece's share of the area of a loop it is part of (the
    shoelace sum, in km², walked forward; backward it is the negative)."""
    if not allowed:
        return {}
    reference_lon, reference_lat = pieces[allowed[0]][0]
    across = 111.32 * math.cos(math.radians(reference_lat))
    sweeps = {}
    for index in allowed:
        xy = [((lon - reference_lon + 540) % 360 - 180) * across for lon, _ in pieces[index]]
        ys = [(lat - reference_lat) * 110.57 for _, lat in pieces[index]]
        sweeps[index] = sum(x1 * y2 - x2 * y1 for x1, y1, x2, y2 in zip(xy, ys, xy[1:], ys[1:])) / 2
    return sweeps


def _best_loop(pieces, lengths, allowed: list[int], target: float | None = None,
               oval: bool = False) -> list[tuple[int, bool]] | None:
    """The best closed loop made of the allowed pieces, each used once and no
    junction passed twice: [(piece, forward), ...], or None. Best is the
    longest; with a `target` length, of the loops within LOOP_TOLERANCE of
    it the nearest it, or with `oval` the one enclosing the most. The search
    keeps its own list of where it is (no recursion, however branched the
    ways), and stops after LOOP_STEPS_MOST steps with the best found by then."""
    best: list = [math.inf, None]           # (how far from best, the loop)
    longest = None if target is None else target * (1 + LOOP_TOLERANCE)
    sweeps = _sweeps(pieces, allowed) if oval else {}

    def offer(total: float, loop: list) -> None:
        if target is None:
            score = -total
        elif abs(total - target) > target * LOOP_TOLERANCE:
            return
        elif oval:
            score = -abs(sum(sweeps[index] if forward else -sweeps[index] for index, forward in loop))
        else:
            score = abs(total - target)
        if score < best[0]:
            best[:] = [score, loop]

    ends: dict[Point, list[tuple[int, Point, bool]]] = {}
    for index in allowed:
        start, end = pieces[index][0], pieces[index][-1]
        if start == end:
            if len(pieces[index]) > 3:
                offer(lengths[index], [(index, True)])
            continue
        ends.setdefault(start, []).append((index, end, True))
        ends.setdefault(end, []).append((index, start, False))
    rank = {point: number for number, point in enumerate(sorted(ends))}
    steps = 0
    for first in sorted(ends):
        # Each frame: (the junction reached, what is left to try from it, the length so far).
        stack = [(first, iter(ends[first]), 0.0)]
        path: list[tuple[int, bool]] = []
        used: set[int] = set()
        visited = {first}
        while stack and steps <= LOOP_STEPS_MOST:
            here, options, length = stack[-1]
            for index, there, forward in options:
                steps += 1
                if steps > LOOP_STEPS_MOST:
                    break
                if index in used:
                    continue
                total = length + lengths[index]
                if there == first:
                    offer(total, [*path, (index, forward)])
                elif there not in visited and rank[there] > rank[first] and (longest is None or total < longest):
                    used.add(index)
                    visited.add(there)
                    path.append((index, forward))
                    stack.append((there, iter(ends[there]), total))
                    break
            else:
                stack.pop()
                if path:                    # back from `here` to where the step to it was taken
                    index, _ = path.pop()
                    used.discard(index)
                    visited.discard(here)
        if steps > LOOP_STEPS_MOST:
            break
    return best[1]


def _key(lat: float, lon: float) -> str:
    return f"{lat:.3f}_{lon:.3f}".replace("-0.000", "0.000")


def _write_beside(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    spare = path.with_name(path.name + ".tmp")
    spare.write_bytes(data)
    os.replace(spare, path)


def _kept_line(raw) -> list[Point] | None:
    if not isinstance(raw, list) or not 2 <= len(raw) <= POINTS_PER_WAY:
        return None
    points = []
    for pair in raw:
        point = _point(pair[0], pair[1]) if isinstance(pair, list) and len(pair) == 2 else None
        if point is None:
            return None
        points.append(point)
    return points


def kept_body(lat: float, lon: float, at: float, ways) -> bytes:
    """What is kept of one Overpass answer: its ways (not the loop picked from
    them, which depends on the race's layout rule)."""
    return json.dumps({"version": 2, "at": at, "lat": round(lat, 3), "lon": round(lon, 3),
                       "found": bool(ways), "ways": [[_out(points), pit] for points, pit in ways]}).encode("utf-8")


def read_kept(body: bytes) -> dict | None:
    """A kept OpenStreetMap answer, checked: {"at", "found", "ways"}; None
    when it cannot be read (an older kind of file too: it is asked again)."""
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None
    if not isinstance(data, dict) or data.get("version") != 2 or not finite(data.get("at")):
        return None
    raw = data.get("ways")
    if not isinstance(raw, list) or len(raw) > WAYS_MOST:
        return None
    ways, total = [], 0
    for one in raw:
        if not isinstance(one, list) or len(one) != 2 or not isinstance(one[1], bool):
            return None
        points = _kept_line(one[0])
        if points is None:
            return None
        total += len(points)
        if total > POINTS_MOST:
            return None
        ways.append((points, one[1]))
    return {"at": float(data["at"]), "found": bool(ways), "ways": ways}


# ------------------------------------------------------------- the finder

async def _outcome(task: asyncio.Task):
    """What a task gave, waiting without ever cancelling it; None when it
    was cancelled or failed."""
    await asyncio.wait({task})
    if task.cancelled():
        return None
    if task.exception() is not None:
        log.warning("a track outline could not be had: %s", type(task.exception()).__name__)
        return None
    return task.result()


class TrackFinder:
    """The track outlines of --source live, kept in <data folder>/races/tracks."""

    id, label = "race-tracks", "Track outlines"

    def __init__(self, folder: Path, f1_base: str = F1_BASE, overpass: str = OVERPASS_URL, clock=time.time,
                 circuits: Path = CIRCUITS_FILE):
        self.folder = Path(folder)
        self.circuits = Path(circuits)
        self.layouts: list[Layouts] = []                    # the layout rules of circuits.json, read once
        self.f1_base = f1_base
        self.f1_hosts: tuple[str, ...] = (F1_HOST,)
        self.overpass = overpass
        self.overpass_hosts: tuple[str, ...] = (OVERPASS_HOST,)
        self.gap = OVERPASS_GAP
        self._clock = clock
        self.f1: list[F1Track] | None = None
        self.f1_problem = ""
        self.f1_tried_at: float | None = None
        self._f1_task: asyncio.Task | None = None
        self._loaded = False
        self._kept: dict[str, Point] | None = None         # OpenStreetMap answers kept: key -> (lon, lat)
        self._found: set[str] = set()                       # ... and which of them hold a shape
        self._failed: dict[str, float] = {}                 # key -> when its question failed
        self._asking: dict[str, asyncio.Task] = {}
        self._overpass_turn = asyncio.Lock()
        self._overpass_last = -math.inf
        self._busy_until = -math.inf                        # Overpass said "slow down": nobody asks it until then
        self._shapes: dict[tuple, tuple] = {}               # (kept key, kept at, target, oval) -> (main, extra)
        self.overpass_asked = 0                             # questions ever sent (for the tests)
        self.running = False

    # ------------------------------------------------------------ outside

    def layer_on(self, fetcher) -> None:
        """The Races layer came on: the f1-circuits file, unless it is kept."""
        self.running = True
        self._load()
        if self.f1 is None and self._f1_due():
            self._start_f1(fetcher)

    async def layer_off(self) -> None:
        self.running = False
        tasks = [task for task in (self._f1_task, *self._asking.values()) if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def status(self, running: bool) -> dict:
        if not running:
            state, detail = "off", ""
        elif self.f1 is not None:
            state, detail = "live", ""
        elif self.f1_problem and (self._f1_task is None or self._f1_task.done()):
            state = "error"
            detail = (f"Track outlines (f1-circuits): {self.f1_problem}; asked again at the next "
                      f"flag click, at most every {int(RETRY_SECONDS // 60)} minutes")
        else:
            state, detail = "connecting", ""
        return {"id": self.id, "label": self.label, "kind": "races", "state": state, "detail": detail,
                "count": (len(self.f1 or []) + len(self._found)) if running else 0, "age": None,
                "credit": CREDIT, "link": LINK, "credit_detail": CREDIT_DETAIL}

    async def track(self, race: dict, fetcher) -> dict:
        """TRACK for one RACE (as the store sends it)."""
        race_id = race["id"]
        if race.get("kind") == "rally":
            return answer(race_id, "rally")
        self._load()
        lat, lon = race["lat"], race["lon"]
        if abs(lat) < 1e-6 and abs(lon) < 1e-6:
            # Some calendar files give the point 0, 0 for "not known": nobody is asked about the sea.
            return answer(race_id, "none")
        layout = layout_of(self.layouts, race)
        if layout == "none":
            return answer(race_id, "none")          # the layout it races is not to be had: nobody is asked
        if layout is not None:
            shape_kind, target = layout
        else:
            shape_kind, target = "road", None
        if target is None:
            if self.f1 is None:
                if self._f1_task is None or self._f1_task.done():
                    if not self._f1_due():
                        return answer(race_id, "failed")
                    self._start_f1(fetcher)
                await _outcome(self._f1_task)
                if self.f1 is None:
                    return answer(race_id, "failed")
            words = " ".join(part for part in (race.get("place"), race.get("name")) if isinstance(part, str))
            matched = match_f1(self.f1, lat, lon, words, by_name=race.get("series") in F1_WEEKEND)
            if matched is not None:
                return f1_answer(race_id, matched)
        if race.get("series") in TOWN_SERIES and race.get("located") != "circuit":
            # Its calendar puts the round on the town, not the track: a question there finds nothing.
            return answer(race_id, "none")
        kept = self._kept_near(lat, lon)
        if kept is None:
            key = _key(lat, lon)
            task = self._asking.get(key)
            if task is None:
                failed_at = self._failed.get(key)
                if failed_at is not None and self._clock() - failed_at < RETRY_SECONDS:
                    return answer(race_id, "failed")
                if self._clock() < self._busy_until:
                    return answer(race_id, "failed")
                task = asyncio.get_running_loop().create_task(self._ask_osm(key, lat, lon, fetcher))
                self._asking[key] = task
                task.add_done_callback(lambda _done, key=key: self._asking.pop(key, None))
            kept = await _outcome(task)
            if kept is None:
                return answer(race_id, "failed")
        if not kept["found"]:
            return answer(race_id, "none")
        shape = await self._shape(kept, target, shape_kind == "oval")
        if shape is None:
            return answer(race_id, "failed")
        main, extra = shape
        if main is None and (target is not None or not extra):
            return answer(race_id, "none")          # no loop of that layout's length in what OpenStreetMap holds
        return answer(race_id, "found", "osm", None, main, extra, None)

    async def _shape(self, kept: dict, target: float | None, oval: bool) -> tuple | None:
        """(main, extra) of kept ways for that layout rule, worked out away
        from the engine's loop and kept in memory; None when it could not be."""
        memo = (kept["key"], kept["at"], target, oval)
        if memo not in self._shapes:
            try:
                shape = await asyncio.to_thread(shape_of, kept["ways"], target, oval)
            except Exception as error:          # never expected; a click must still get its answer
                log.warning("a track outline could not be worked out: %s", type(error).__name__)
                return None
            if len(self._shapes) >= SHAPES_KEPT:
                self._shapes.pop(next(iter(self._shapes)))
            self._shapes[memo] = shape
        return self._shapes[memo]

    # ------------------------------------------------------- f1-circuits

    def _f1_due(self) -> bool:
        return self.f1_tried_at is None or self._clock() - self.f1_tried_at >= RETRY_SECONDS

    def _start_f1(self, fetcher) -> None:
        self._f1_task = asyncio.get_running_loop().create_task(self._download_f1(fetcher))

    def _load(self) -> None:
        """What is kept in the data folder, read once."""
        if self._loaded:
            return
        self._loaded = True
        self.layouts = read_layouts(self.circuits)
        try:
            note = json.loads((self.folder / FETCHED_FILE).read_bytes().decode("utf-8"))
            if not isinstance(note, dict) or note.get("version") != 1 or not isinstance(note.get("f1"), dict) \
                    or note["f1"].get("commit") != F1_COMMIT or not (self.folder / LICENCE_FILE).is_file():
                raise ValueError("not this commit")
            self.f1 = read_f1((self.folder / F1_FILE).read_bytes())
        except FileNotFoundError:
            pass
        except (OSError, ValueError, UnicodeDecodeError, RecursionError, SourceError) as error:
            log.warning("the kept f1-circuits file could not be used (%s): it is downloaded again",
                        type(error).__name__)
        self._kept = {}
        try:
            names = [path.stem for path in (self.folder / "osm").glob("*.json")]
        except OSError:
            names = []
        for name in names:
            found = _KEY.match(name)
            if found:
                self._kept[name] = (float(found.group(2)), float(found.group(1)))

    async def _download_f1(self, fetcher) -> None:
        self.f1_tried_at = self._clock()
        try:
            licence = await fetcher.get(f"{self.f1_base}/{LICENCE_FILE}", self.f1_hosts,
                                        max_bytes=LICENCE_MAX_BYTES, accept="text/plain")
            if not licence.body.strip():
                raise SourceError("its licence file is empty")
            shapes = await fetcher.get(f"{self.f1_base}/{F1_FILE}", self.f1_hosts,
                                       max_bytes=F1_MAX_BYTES, accept="application/json")
            tracks = read_f1(shapes.body)
        except asyncio.CancelledError:
            self.f1_tried_at = None             # the layer went off on the way: tried again when it comes on
            raise
        except SourceError as error:
            self.f1_problem = str(error)
            log.warning("the f1-circuits file could not be downloaded: %s", error)
            return
        try:
            _write_beside(self.folder / LICENCE_FILE, licence.body)
            _write_beside(self.folder / F1_FILE, shapes.body)
            _write_beside(self.folder / FETCHED_FILE, json.dumps(
                {"version": 1, "f1": {"commit": F1_COMMIT, "at": self._clock()}}, indent=1).encode("utf-8"))
        except OSError as error:
            log.warning("the f1-circuits file could not be kept (%s)", type(error).__name__)
        self.f1, self.f1_problem = tracks, ""
        log.info("f1-circuits: %d track outlines", len(tracks))

    # ----------------------------------------------------- OpenStreetMap

    def _kept_near(self, lat: float, lon: float) -> dict | None:
        """A kept OpenStreetMap answer for this point (within REUSE_KM, not
        older than KEEP_SECONDS), or None."""
        near = sorted((km(lat, lon, point[1], point[0]), key) for key, point in (self._kept or {}).items())
        for distance, key in near:
            if distance > REUSE_KM:
                break
            try:
                kept = read_kept((self.folder / "osm" / f"{key}.json").read_bytes())
            except OSError:
                kept = None
            if kept is None or self._clock() - kept["at"] > KEEP_SECONDS:
                continue
            if kept["found"]:
                self._found.add(key)
            return {**kept, "key": key}
        return None

    async def _ask_osm(self, key: str, lat: float, lon: float, fetcher) -> dict | None:
        """The one Overpass question for one track; None when it failed."""
        async with self._overpass_turn:
            if self._clock() < self._busy_until:
                return None                     # "slow down" came while this one waited its turn
            wait = self._overpass_last + self.gap - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            self.overpass_asked += 1
            try:
                reply = await fetcher.get(f"{self.overpass}?data={quote(overpass_query(lat, lon), safe='')}",
                                          self.overpass_hosts, max_bytes=OVERPASS_MAX_BYTES,
                                          accept="application/json", with_address=True)
                ways = read_ways(reply.body)
            except Busy as error:
                # The server's "slow down" is about this address: no question to it at all for a while.
                self._failed[key] = self._clock()
                self._busy_until = self._clock() + max(BUSY_SECONDS, error.retry_after)
                log.warning("OpenStreetMap asked us to slow down: no track question for %d minutes",
                            round((self._busy_until - self._clock()) / 60))
                return None
            except SourceError as error:
                self._failed[key] = self._clock()
                log.warning("OpenStreetMap track question failed: %s", error)
                return None
            except Exception as error:          # never expected: still a failure, held back like one
                self._failed[key] = self._clock()
                log.warning("OpenStreetMap track answer could not be read: %s", type(error).__name__)
                return None
            finally:
                self._overpass_last = time.monotonic()
        at = self._clock()
        try:
            _write_beside(self.folder / "osm" / f"{key}.json", kept_body(lat, lon, at, ways))
        except OSError as error:
            log.warning("an OpenStreetMap track could not be kept (%s)", type(error).__name__)
        if self._kept is not None:
            self._kept[key] = (round(lon, 3), round(lat, 3))
        if ways:
            self._found.add(key)
        self._failed.pop(key, None)
        return {"key": key, "at": at, "found": bool(ways), "ways": ways}
