"""Favourites, part 2 (docs/ARCHITECTURE.md, "Favourites (part 2)"): voyages, port stays and flights worked out
from a favourite's recorded positions, and the path thinned for the map. Pure functions: no file, no clock, no
network; engine/favourites reads the points (on the store's one worker thread) and names the places.

A point is (t, lat, lon, speed_kn, course, alt_ft): t whole UTC seconds since 1970, oldest first.

Ships: a STAY is a stretch of at least STAY_MIN_S in which every point lies within STAY_KM of where it began
(one stray point that jumps away and back is noise and ignored); a stay at the very beginning or end of what
was recorded may be shorter (it was already there, or still is), at least STAY_EDGE_MIN_S, but only when most
of its points report a speed under STILL_KN (a ship sailing slowly past is no stay). A VOYAGE is what lies between two stays: from
the last point of one to the first of the next. Two stays with less than VOYAGE_MIN_KM of sailing between them
are one stay (a ship moving to another berth of the same port).

Planes: a point is ON THE GROUND when its altitude is GROUND_FT or less (the feed says "ground", read as 0)
at under GROUND_MOST_KN, or it moves slower than TAXI_KN with no altitude. A FLIGHT is a run of points in the
air lasting at least FLIGHT_MIN_S. Its take-off was seen when a point on the ground comes at most SEEN_S before
it (the landing the same after it); otherwise its first (last) point names the place only when it was low
(LOW_FT or less), else that end is "not seen".

Gaps: the app records only while it runs, and a feed covers only where its receivers are. A gap longer than
GAP_S inside a trip marks it ("gap": part not seen). A gap longer than SPLIT_S, or (planes) one across which the
plane would have flown slower than JOIN_KN, splits the record: nothing is guessed across it, so a voyage or a
flight ends "not seen" before it and begins "not seen" after it. A point that would mean an impossible speed
(more than MOST_KN to and from its neighbours, which agree with each other) is a stray and left out.

The year kept (store.KEEP_DAYS) cuts the oldest trip short: it then begins "not seen", as after a gap.
"""

import math
from bisect import bisect_left
from datetime import datetime, timezone

EARTH_KM = 6371.0

# Ships.
STAY_KM = 2.0
STAY_MIN_S = 2 * 3600
STAY_EDGE_MIN_S = 15 * 60          # a stay at the beginning or end of a stretch: at least this long, and slow
STILL_KN = 1.0                     # ... most of its points reporting under this speed
VOYAGE_MIN_KM = 3.0
SHIP_GAP_S = 6 * 3600
SHIP_SPLIT_S = 3 * 86400
SHIP_MOST_KN = 60.0
# Planes.
GROUND_FT = 200
GROUND_MOST_KN = 200.0
TAXI_KN = 40.0
LOW_FT = 2000
FLIGHT_MIN_S = 120
SEEN_S = 15 * 60
PLANE_GAP_S = 30 * 60
PLANE_SPLIT_S = 18 * 3600
JOIN_KN = 120.0
PLANE_MOST_KN = 1200.0

# The map's path: at most this many points (GET /api/favourites/<id>/path).
PATH_MOST = 5000
TRIPS_MOST = 500


def km_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(a)))


def _kn(a, b) -> float:
    """The speed (knots) a move from point a to point b would mean."""
    hours = max(1, b[0] - a[0]) / 3600
    return km_between(a[1], a[2], b[1], b[2]) / 1.852 / hours


def gap_s(kind: str) -> int:
    """A gap longer than this between two points is "part not seen" (and drawn as such on the map)."""
    return PLANE_GAP_S if kind == "plane" else SHIP_GAP_S


def clean(points: list, kind: str) -> list:
    """The points in time order, one per second, each with a place, strays left out (see the module's words)."""
    most = PLANE_MOST_KN if kind == "plane" else SHIP_MOST_KN
    rows, last_t = [], None
    for point in sorted(points, key=lambda one: one[0]):
        t, lat, lon = point[0], point[1], point[2]
        if t == last_t or not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        rows.append(tuple(point))
        last_t = t
    kept = []
    for index, point in enumerate(rows):
        if kept and index + 1 < len(rows):
            before, after = kept[-1], rows[index + 1]
            if _kn(before, point) > most and _kn(point, after) > most and _kn(before, after) <= most:
                continue
        kept.append(point)
    return kept


def _stretches(points: list, kind: str) -> list[list]:
    """The record split where nothing can be said across a gap (see the module's words)."""
    out: list[list] = []
    for point in points:
        if out:
            before = out[-1][-1]
            gap = point[0] - before[0]
            split = gap > (PLANE_SPLIT_S if kind == "plane" else SHIP_SPLIT_S)
            if kind == "plane" and gap > PLANE_GAP_S and _kn(before, point) < JOIN_KN:
                split = True
            if not split:
                out[-1].append(point)
                continue
        out.append([point])
    return out


def _gapped(points: list, kind: str) -> bool:
    limit = gap_s(kind)
    return any(b[0] - a[0] > limit for a, b in zip(points, points[1:]))


def _length_km(points: list) -> float:
    return sum(km_between(a[1], a[2], b[1], b[2]) for a, b in zip(points, points[1:]))


def _end(point) -> dict:
    return {"lat": round(point[1], 5), "lon": round(point[2], 5), "name": None}


def _middle(points: list) -> dict:
    """Where a stay was: the middle (median) of its points."""
    lats = sorted(point[1] for point in points)
    lons = sorted(point[2] for point in points)
    return {"lat": round(lats[len(lats) // 2], 5), "lon": round(lons[len(lons) // 2], 5), "name": None}


# ------------------------------------------------------------------ ships

def _still(points: list) -> bool:
    """Most of these points report a speed under STILL_KN (False when none reports one)."""
    speeds = [point[3] for point in points if isinstance(point[3], (int, float))]
    return bool(speeds) and sum(speed < STILL_KN for speed in speeds) * 2 > len(speeds)


def _cannot_last(points: list, times: list, i: int) -> bool:
    """True when no stay of at least STAY_MIN_S can begin at point i: the first point STAY_MIN_S later (or the
    one after it, if that one is a stray) lies beyond STAY_KM. Keeps the search fast (each point is looked at a
    few times, not once for every point before it)."""
    m = bisect_left(times, times[i] + STAY_MIN_S)
    if m >= len(points):
        return False                       # near the end: an edge stay may still begin here
    anchor = points[i]
    if km_between(anchor[1], anchor[2], points[m][1], points[m][2]) <= STAY_KM:
        return False
    return not (m + 1 < len(points) and km_between(anchor[1], anchor[2], points[m + 1][1], points[m + 1][2]) <= STAY_KM)


def _stays(points: list) -> list[list[int]]:
    """[first, last] index ranges of the stays of one stretch."""
    n, found, i = len(points), [], 0
    times = [point[0] for point in points]
    while i < n:
        if i > 0 and _cannot_last(points, times, i):
            i += 1
            continue
        anchor, j, k = points[i], i, i + 1
        while k < n:
            if km_between(anchor[1], anchor[2], points[k][1], points[k][2]) <= STAY_KM:
                j, k = k, k + 1
            elif (k + 1 < n and km_between(anchor[1], anchor[2], points[k + 1][1], points[k + 1][2]) <= STAY_KM
                  and points[k + 1][0] - points[k - 1][0] <= SHIP_GAP_S):
                j, k = k + 1, k + 2          # one stray point, back again at once
            else:
                break
        long = points[j][0] - points[i][0]
        edge = ((i == 0 or j == n - 1) and j > i and (long >= STAY_EDGE_MIN_S or (i == 0 and j == n - 1))
                and _still(points[i:j + 1]))
        if j > i and (long >= STAY_MIN_S or edge):
            found.append([i, j])
            i = j + 1
        else:
            i += 1
    # Two stays with hardly any sailing between them are one (another berth of the same port).
    merged: list[list[int]] = []
    for stay in found:
        if merged and _length_km(points[merged[-1][1]:stay[0] + 1]) < VOYAGE_MIN_KM:
            merged[-1][1] = stay[1]
        else:
            merged.append(stay)
    return merged


def _ship_trips(points: list) -> list[dict]:
    trips: list[dict] = []
    for stretch in _stretches(points, "ship"):
        n = len(stretch)
        stays = _stays(stretch)
        # A short stretch at either end that sailed hardly anywhere belongs to the stay beside it.
        if stays and stays[0][0] > 0 and _length_km(stretch[:stays[0][0] + 1]) < VOYAGE_MIN_KM:
            stays[0][0] = 0
        if stays and stays[-1][1] < n - 1 and _length_km(stretch[stays[-1][1]:]) < VOYAGE_MIN_KM:
            stays[-1][1] = n - 1
        places = [_middle(stretch[first:last + 1]) for first, last in stays]
        bounds = [None] + list(range(len(stays))) + [None]
        for before, after in zip(bounds, bounds[1:]):
            first = 0 if before is None else stays[before][1]
            last = n - 1 if after is None else stays[after][0]
            part = stretch[first:last + 1]
            if len(part) >= 2 and _length_km(part) >= VOYAGE_MIN_KM:
                trips.append({
                    "kind": "voyage", "start": part[0][0], "end": part[-1][0],
                    "from": None if before is None else dict(places[before]),
                    "to": None if after is None else dict(places[after]),
                    "at": None, "km": round(_length_km(part), 1), "max_alt_ft": None,
                    "gap": _gapped(part, "ship"), "ongoing": False,
                })
            if after is not None:
                part = stretch[stays[after][0]:stays[after][1] + 1]
                trips.append({
                    "kind": "stay", "start": part[0][0], "end": part[-1][0], "from": None, "to": None,
                    "at": dict(places[after]), "km": 0.0, "max_alt_ft": None, "gap": _gapped(part, "ship"),
                    "ongoing": False,
                })
    return trips


# ------------------------------------------------------------------ planes

def on_ground(point) -> bool:
    alt, speed = point[5], point[3]
    if isinstance(alt, (int, float)) and alt <= GROUND_FT:
        return not (isinstance(speed, (int, float)) and speed >= GROUND_MOST_KN)
    return alt is None and isinstance(speed, (int, float)) and speed < TAXI_KN


def _plane_trips(points: list) -> list[dict]:
    trips: list[dict] = []
    for stretch in _stretches(points, "plane"):
        n, i = len(stretch), 0
        while i < n:
            if on_ground(stretch[i]):
                i += 1
                continue
            j = i
            while j + 1 < n and not on_ground(stretch[j + 1]):
                j += 1
            air = stretch[i:j + 1]
            if air[-1][0] - air[0][0] >= FLIGHT_MIN_S and len(air) >= 2:
                before = stretch[i - 1] if i > 0 else None
                after = stretch[j + 1] if j + 1 < n else None
                takeoff = before is not None and air[0][0] - before[0] <= SEEN_S
                landing = after is not None and after[0] - air[-1][0] <= SEEN_S
                whole = ([before] if takeoff else []) + air + ([after] if landing else [])
                alts = [point[5] for point in air if isinstance(point[5], (int, float))]
                low = lambda point: isinstance(point[5], (int, float)) and point[5] <= LOW_FT  # noqa: E731
                trips.append({
                    "kind": "flight", "start": whole[0][0], "end": whole[-1][0],
                    "from": _end(before) if takeoff else (_end(air[0]) if low(air[0]) else None),
                    "to": _end(after) if landing else (_end(air[-1]) if low(air[-1]) else None),
                    "at": None, "km": round(_length_km(whole), 1),
                    "max_alt_ft": int(max(alts)) if alts else None, "gap": _gapped(whole, "plane"),
                    "ongoing": False, "landed": landing,
                })
            i = j + 1
    return trips


# ------------------------------------------------------------------ both

def trips_of(points: list, kind: str, cleaned: bool = False) -> list[dict]:
    """Every trip of one favourite, OLDEST first. Each: {"kind": "stay" | "voyage" | "flight", "start", "end"
    (UTC seconds), "from", "to" (a voyage's and a flight's ends), "at" (a stay's place), each {"lat", "lon",
    "name": None} or None when not seen, "km", "max_alt_ft" (a flight), "gap" (part not seen), "ongoing" (the
    record ends in it: still there, or still under way, when last seen)}. Names are filled in by the caller.
    `cleaned`: the points already went through clean()."""
    if not cleaned:
        points = clean(points, kind)
    if not points:
        return []
    trips = _plane_trips(points) if kind == "plane" else _ship_trips(points)
    if trips:
        last = trips[-1]
        if last["end"] == points[-1][0]:
            if kind == "plane":
                last["ongoing"] = not last["landed"]
            else:
                last["ongoing"] = True
                if last["kind"] == "voyage":
                    last["to"] = None
    for trip in trips:
        trip.pop("landed", None)
    return trips


def newest_first(trips: list[dict], limit: int) -> list[dict]:
    return list(reversed(trips))[:max(0, limit)]


def ends(trips: list[dict]) -> list[dict]:
    """Every place of these trips that wants a name (the caller fills "name" in)."""
    return [end for trip in trips for end in (trip["from"], trip["to"], trip["at"]) if end is not None]


def thin(points: list, kind: str, most: int = PATH_MOST) -> list:
    """At most `most` points for the map: the first and the last, the two either side of every gap, and as many
    of the others as fit, evenly by count."""
    n = len(points)
    if n <= most:
        return list(points)
    limit = gap_s(kind)
    must = {0, n - 1}
    for index in range(1, n):
        if points[index][0] - points[index - 1][0] > limit:
            must.update((index - 1, index))
    if len(must) >= most:
        return [points[index] for index in sorted(must)[:most - 1]] + [points[-1]]
    room = most - len(must)
    others = [index for index in range(n) if index not in must]
    step = len(others) / room
    chosen = {others[int(k * step)] for k in range(room)}
    return [points[index] for index in sorted(must | chosen)]


# ------------------------------------------------------------------ files (export)

def iso(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _csv_text(value) -> str:
    """One CSV cell: quoted when it must be, and a text a spreadsheet would run as a formula made plain."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, float):
        value = f"{value:.6f}".rstrip("0").rstrip(".")
    raw = str(value)
    text = raw.replace("\r", " ").replace("\n", " ")
    # A spreadsheet runs a cell as a formula when it starts with = + - @ (also after spaces, tabs or line
    # breaks), or with a tab or a carriage return: such a cell starts with ' and is plain text.
    if (raw[:1] in ("\t", "\r") or raw.lstrip()[:1] in ("=", "+", "-", "@")) and not _is_number(text):
        text = "'" + text
    if any(mark in text for mark in (",", '"')):
        text = '"' + text.replace('"', '""') + '"'
    return text


def _is_number(text: str) -> bool:
    try:
        float(text)
        return True
    except ValueError:
        return False


def _row(values) -> str:
    return ",".join(_csv_text(value) for value in values) + "\r\n"


PATH_COLUMNS = ("time_utc", "unix_time", "lat", "lon", "speed_kn", "course", "alt_ft")
TRIP_COLUMNS = ("kind", "start_utc", "end_utc", "hours", "from", "from_lat", "from_lon", "to", "to_lat", "to_lon",
                "km", "max_alt_ft", "part_not_seen", "ongoing")


def path_csv(title: str, credit: str, points: list) -> str:
    """Positions as CSV: two lines of words (each one cell starting with #: the title, the credit), the columns'
    names, then one line per position."""
    out = [_row((f"# {title}",)), _row((f"# {credit}",)), _row(PATH_COLUMNS)]
    for t, lat, lon, speed, course, alt in points:
        out.append(_row((iso(t), t, float(lat), float(lon), speed, course, alt)))
    return "".join(out)


def trips_csv(title: str, credit: str, trips: list[dict]) -> str:
    """Trips as CSV, oldest first. A stay's place goes in "from" (and "to" is empty)."""
    out = [_row((f"# {title}",)), _row((f"# {credit}",)), _row(TRIP_COLUMNS)]
    for trip in trips:
        first = trip["at"] if trip["kind"] == "stay" else trip["from"]
        second = None if trip["kind"] == "stay" else trip["to"]
        place = lambda end, key: None if end is None else end.get(key)  # noqa: E731
        out.append(_row((trip["kind"], iso(trip["start"]), iso(trip["end"]),
                         round((trip["end"] - trip["start"]) / 3600, 2),
                         place(first, "name"), place(first, "lat"), place(first, "lon"),
                         place(second, "name"), place(second, "lat"), place(second, "lon"),
                         trip["km"], trip["max_alt_ft"], trip["gap"], trip["ongoing"])))
    return "".join(out)


def _xml(text) -> str:
    text = "".join(ch for ch in str(text) if ch in "\t\n" or ord(ch) >= 32)
    return (text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))


def _trkpts(points: list, kind: str) -> list[str]:
    """<trkseg>s of points: a new one after every gap (nothing is drawn across what was not seen)."""
    out, limit, open_ = [], gap_s(kind), False
    previous = None
    for t, lat, lon, _speed, _course, alt in points:
        if previous is None or t - previous > limit:
            if open_:
                out.append("    </trkseg>\n")
            out.append("    <trkseg>\n")
            open_ = True
        ele = f"<ele>{round(alt * 0.3048, 1)}</ele>" if kind == "plane" and isinstance(alt, (int, float)) else ""
        out.append(f'      <trkpt lat="{float(lat):.6f}" lon="{float(lon):.6f}">{ele}<time>{iso(t)}</time></trkpt>\n')
        previous = t
    if open_:
        out.append("    </trkseg>\n")
    return out


def _gpx_head(title: str, credit: str, now: int) -> list[str]:
    return ['<?xml version="1.0" encoding="UTF-8"?>\n',
            '<gpx version="1.1" creator="Planeteer - MAATS" xmlns="http://www.topografix.com/GPX/1/1">\n',
            f"  <metadata>\n    <name>{_xml(title)}</name>\n    <desc>{_xml(credit)}</desc>\n"
            f"    <time>{iso(now)}</time>\n  </metadata>\n"]


def path_gpx(title: str, credit: str, points: list, kind: str, now: int) -> str:
    """The path as GPX 1.1: one track, a new segment after every gap; times UTC; a plane's height in metres."""
    out = _gpx_head(title, credit, now)
    out.append(f"  <trk>\n    <name>{_xml(title)}</name>\n")
    out.extend(_trkpts(points, kind))
    out.append("  </trk>\n</gpx>\n")
    return "".join(out)


def trips_gpx(title: str, credit: str, trips: list[dict], points: list, kind: str, now: int,
              names: list[str]) -> str:
    """Trips as GPX 1.1: a stay is a waypoint, a voyage or a flight a track of its own (named with its words)."""
    out = _gpx_head(title, credit, now)
    for trip, name in zip(trips, names):
        if trip["kind"] == "stay":
            at = trip["at"]
            out.append(f'  <wpt lat="{at["lat"]:.6f}" lon="{at["lon"]:.6f}"><time>{iso(trip["start"])}</time>'
                       f"<name>{_xml(name)}</name></wpt>\n")
    for trip, name in zip(trips, names):
        if trip["kind"] == "stay":
            continue
        part = [point for point in points if trip["start"] <= point[0] <= trip["end"]]
        if not part:
            continue
        out.append(f"  <trk>\n    <name>{_xml(name)}</name>\n")
        out.extend(_trkpts(part, kind))
        out.append("  </trk>\n")
    out.append("</gpx>\n")
    return "".join(out)


def _place_words(end: dict | None) -> str:
    if end is None:
        return "not seen"
    if end.get("name"):
        return end["name"]
    return f"{end['lat']:.3f}, {end['lon']:.3f}"


def _span(seconds: int) -> str:
    days, rest = divmod(max(0, seconds), 86400)
    hours, rest = divmod(rest, 3600)
    minutes = rest // 60
    if days:
        return f"{days} d {hours} h"
    if hours:
        return f"{hours} h {minutes} min"
    return f"{minutes} min"


def trip_name(trip: dict) -> str:
    """A trip in a few plain words, for a file (the window makes its own, the same)."""
    if trip["kind"] == "stay":
        return f"Stay near {_place_words(trip['at'])}, {_span(trip['end'] - trip['start'])}"
    what = "Flight" if trip["kind"] == "flight" else "Voyage"
    return f"{what} {_place_words(trip['from'])} to {_place_words(trip['to'])}, {_span(trip['end'] - trip['start'])}"
