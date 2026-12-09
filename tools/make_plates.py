"""Turn Peter Bird's plate model PB2002 into the tectonic plates' map file.

    python tools/make_plates.py --plates PB2002_plates.json --steps PB2002_steps.csv --out plates-pb2002.geojson

The Map library's Tectonic plates row downloads two small files of
github.com/fraxen/tectonicplates (Hugo Ahlenius, Nordpil and Peter Bird; Open
Data Commons Attribution 1.0), checked by their SHA-256, and
tools/get_pack.py runs this as its "Converting" step (docs/ARCHITECTURE.md,
"Tectonic plates (Map library)"):

- The boundary lines, from the 5,819 "steps" of PB2002_steps.csv (each a
  short arc with its class), joined while they connect and keep their kind:
  "ridge" (OSR, an oceanic spreading ridge, and CRB, a continental rift),
  "trench" (SUB, a subduction zone), "transform" (OTF and CTF, oceanic and
  continental transform faults) and "convergent" (OCB and CCB, the other
  convergent boundaries). A trench always runs with the overriding plate on
  its left (PB2002 says which with "/" or "\\" in its name), so the map can
  draw its teeth on that side. Longitudes run on across the 180 degree line
  (179.9 then 180.1), so no line crosses the whole map.
- The plates' names: one point per plate inside its largest part, as far
  from its edges as a coarse search finds, from PB2002_plates.json.

The output is one GeoJSON FeatureCollection, coordinates to 0.001 degrees
(PB2002's own precision). With --progress it prints "@progress" lines; the
last line is "SUCCESS" or "FAILED: <reason>" (exit code 1: the files cannot
be used). Needs numpy (requirements.txt). The data itself is never in the
repository.
"""

import argparse
import csv
import io
import json
import math
import sys
from pathlib import Path

import numpy as np

# PB2002's step classes, by the kind of line the map draws.
KINDS = {"OSR": "ridge", "CRB": "ridge", "SUB": "trench", "OTF": "transform", "CTF": "transform",
         "OCB": "convergent", "CCB": "convergent"}
COLUMNS = ("PlateBoundIdentifer", "PlateBoundContinuity", "StartLong", "StartLat", "FinalLong", "FinalLat",
           "VelocityLeft", "StepClass")
# How finely the plates' insides are searched for a place for the name (cells across the largest side),
# and how near the poles a name may stand (the flat map ends at 85 degrees).
SEARCH_CELLS = 60
NAME_LATITUDE_MOST = 75.0
MOST_BYTES = 16 * 1024 * 1024

PROGRESS = False


class Failure(Exception):
    """The files cannot be used: one plain line."""


def say(text=""):
    print(text, flush=True)


def progress(done, total, step):
    if PROGRESS:
        print(f"@progress {int(done)} {int(total)} {step}", flush=True)


def _number(row: dict, column: str) -> float:
    try:
        value = float(row[column])
    except (KeyError, TypeError, ValueError):
        raise Failure(f"the plate boundaries' file has a step without its {column}; nothing was converted") from None
    if not math.isfinite(value):
        raise Failure(f"the plate boundaries' file has a step without its {column}; nothing was converted")
    return value


def _near(lon: float, before: float) -> float:
    """`lon`, moved by whole turns to be within half a turn of `before` (lines run on across 180 degrees)."""
    while lon - before > 180:
        lon -= 360
    while lon - before < -180:
        lon += 360
    return lon


def boundary_lines(steps_text: str) -> list[dict]:
    """The boundary lines, each a GeoJSON Feature: {"kind", "plates", "mm_a"} and a LineString."""
    reader = csv.DictReader(io.StringIO(steps_text))
    if reader.fieldnames is None or any(column not in reader.fieldnames for column in COLUMNS):
        raise Failure("the plate boundaries' file is not PB2002's list of steps; nothing was converted")
    lines: list[dict] = []
    current = None
    for row in reader:
        kind = KINDS.get((row.get("StepClass") or "").strip())
        if kind is None:
            raise Failure("the plate boundaries' file has a step of an unknown class; nothing was converted")
        name = (row.get("PlateBoundIdentifer") or "").strip()[:12]
        start = (_number(row, "StartLong"), _number(row, "StartLat"))
        end = (_number(row, "FinalLong"), _number(row, "FinalLat"))
        speed = _number(row, "VelocityLeft")
        connected = (row.get("PlateBoundContinuity") or "").strip().upper() == "TRUE"
        if (current is not None and connected and current["kind"] == kind and current["plates"] == name
                and abs(_near(start[0], current["points"][-1][0]) - current["points"][-1][0]) < 1e-6
                and abs(start[1] - current["points"][-1][1]) < 1e-6):
            last = current["points"][-1][0]
            current["points"].append((_near(end[0], last), end[1]))
            current["speeds"].append(speed)
            continue
        first = start[0]
        current = {"kind": kind, "plates": name, "points": [start, (_near(end[0], first), end[1])], "speeds": [speed]}
        lines.append(current)
    if not lines:
        raise Failure("the plate boundaries' file holds no steps; nothing was converted")
    features = []
    for line in lines:
        points = line["points"]
        # "/": the plate on the right goes under the one on the left; "\": the other way. Overriding plate: left.
        if line["kind"] == "trench" and "\\" in line["plates"]:
            points = points[::-1]
        features.append({
            "type": "Feature",
            "properties": {"kind": line["kind"], "plates": line["plates"],
                           "mm_a": round(sum(line["speeds"]) / len(line["speeds"]), 1)},
            "geometry": {"type": "LineString", "coordinates": [[round(lon, 3), round(lat, 3)] for lon, lat in points]},
        })
    return features


def _ring_area(ring: np.ndarray) -> float:
    x, y = ring[:, 0], ring[:, 1]
    return 0.5 * abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))


def _unwrapped(ring) -> np.ndarray:
    points = np.asarray(ring, dtype=np.float64)[:, :2]
    if len(points) < 3:
        return points
    out = points.copy()
    for at in range(1, len(out)):
        out[at, 0] = _near(out[at, 0], out[at - 1, 0])
    return out


def _inside(ring: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Which of the points (x, y) lie inside the ring (even-odd rule)."""
    inside = np.zeros(x.shape, bool)
    x1, y1 = ring[:-1, 0], ring[:-1, 1]
    x2, y2 = ring[1:, 0], ring[1:, 1]
    for a, b, c, d in zip(x1, y1, x2, y2):
        crosses = (b > y) != (d > y)
        with np.errstate(divide="ignore", invalid="ignore"):
            at = a + (y - b) * (c - a) / (d - b)
        inside ^= crosses & (x < at)
    return inside


def _edge_distance(ring: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """The distance (degrees, the longitudes shrunk by the cosine of the latitude) to the ring's nearest edge."""
    shrink = np.cos(np.radians(np.clip(y, -89, 89)))
    best = np.full(x.shape, np.inf)
    ax, ay = ring[:-1, 0], ring[:-1, 1]
    bx, by = ring[1:, 0], ring[1:, 1]
    for chunk in range(0, len(ax), 256):
        cx, cy = ax[chunk:chunk + 256, None], ay[chunk:chunk + 256, None]
        dx, dy = bx[chunk:chunk + 256, None] - cx, by[chunk:chunk + 256, None] - cy
        length = dx * dx + dy * dy
        with np.errstate(divide="ignore", invalid="ignore"):
            t = np.clip(np.where(length > 0, ((x[None, :] - cx) * dx + (y[None, :] - cy) * dy) / length, 0), 0, 1)
        px, py = cx + t * dx, cy + t * dy
        distance = np.hypot((x[None, :] - px) * shrink[None, :], y[None, :] - py)
        best = np.minimum(best, distance.min(axis=0))
    return best


def label_point(geometry: dict) -> tuple[float, float, float] | None:
    """A point well inside the largest part of a plate's polygon: the inside cell of a coarse grid farthest
    from its edges (a rough "pole of inaccessibility"); its first point when the search finds none. With the
    part's area (square degrees)."""
    kind = geometry.get("type")
    polygons = [geometry.get("coordinates")] if kind == "Polygon" else geometry.get("coordinates") \
        if kind == "MultiPolygon" else None
    if not polygons:
        return None
    rings = [_unwrapped(polygon[0]) for polygon in polygons if polygon and len(polygon[0]) >= 4]
    if not rings:
        return None
    ring = max(rings, key=_ring_area)
    area = _ring_area(ring)
    if abs(ring[-1, 0] - ring[0, 0]) > 180:
        # A plate round a pole (North America, Antarctica): its outline goes once round the earth; it is closed
        # over that pole.
        pole = 90.0 if ring[:, 1].mean() > 0 else -90.0
        ring = np.vstack([ring, [[ring[-1, 0], pole], [ring[0, 0], pole]]])
    if not np.allclose(ring[0], ring[-1]):
        ring = np.vstack([ring, ring[:1]])
    west, south = ring.min(axis=0)
    east, north = ring.max(axis=0)
    south, north = max(south, -NAME_LATITUDE_MOST), min(north, NAME_LATITUDE_MOST)
    step = max(east - west, north - south) / SEARCH_CELLS or 1.0
    xs = np.arange(west + step / 2, east, step)
    ys = np.arange(south + step / 2, north, step)
    x, y = (one.ravel() for one in np.meshgrid(xs, ys))
    keep = _inside(ring, x, y)
    if not keep.any():
        lon, lat = ring[0]
    else:
        x, y = x[keep], y[keep]
        at = int(np.argmax(_edge_distance(ring, x, y)))
        lon, lat = x[at], y[at]
    lon = (lon + 180) % 360 - 180
    return round(float(lon), 3), round(float(lat), 3), area


def plate_names(plates_text: str) -> list[dict]:
    """One point Feature per plate: {"kind": "plate", "name": "Pacific Plate", "code": "PA"} (a plate in two
    features, across the 180 degree line, is named once, in its larger part)."""
    try:
        data = json.loads(plates_text)
    except ValueError:
        raise Failure("the plates' file is not GeoJSON; nothing was converted") from None
    if (not isinstance(data, dict) or data.get("type") != "FeatureCollection"
            or not isinstance(data.get("features"), list)):
        raise Failure("the plates' file is not PB2002's plates; nothing was converted")
    best: dict[str, tuple[float, dict]] = {}
    for feature in data["features"]:
        properties = feature.get("properties") or {} if isinstance(feature, dict) else {}
        name = str(properties.get("PlateName") or "").strip()[:40]
        code = str(properties.get("Code") or "").strip()[:4]
        point = label_point(feature.get("geometry") or {}) if isinstance(feature, dict) else None
        if not name or point is None:
            continue
        lon, lat, area = point
        named = {"type": "Feature", "properties": {"kind": "plate", "name": f"{name} Plate", "code": code},
                 "geometry": {"type": "Point", "coordinates": [lon, lat]}}
        key = code or name
        if key not in best or area > best[key][0]:
            best[key] = (area, named)
    names = [named for _area, named in best.values()]
    if not names:
        raise Failure("the plates' file holds no plates; nothing was converted")
    return names


def make_plates(plates: Path, steps: Path, out: Path) -> dict:
    for path in (plates, steps):
        if path.stat().st_size > MOST_BYTES:
            raise Failure("a plate file is far bigger than expected; nothing was converted")
    progress(0, 2, "Converting")
    lines = boundary_lines(steps.read_text(encoding="utf-8-sig"))
    progress(1, 2, "Converting")
    names = plate_names(plates.read_text(encoding="utf-8-sig"))
    collection = {"type": "FeatureCollection",
                  "attribution": ("Plate boundaries: Bird (2003), data by Hugo Ahlenius, Nordpil and Peter Bird,"
                                  " ODC-By 1.0"),
                  "features": lines + names}
    out.write_text(json.dumps(collection, separators=(",", ":")), encoding="utf-8")
    progress(2, 2, "Converting")
    counts = {kind: sum(1 for line in lines if line["properties"]["kind"] == kind)
              for kind in ("ridge", "trench", "transform", "convergent")}
    return {"lines": len(lines), "by_kind": counts, "plates": len(names), "bytes": out.stat().st_size}


def main(argv=None) -> int:
    global PROGRESS
    parser = argparse.ArgumentParser(description="Turn PB2002's plates and steps into the tectonic plates' map file.")
    parser.add_argument("--plates", required=True, help="PB2002_plates.json")
    parser.add_argument("--steps", required=True, help="PB2002_steps.csv")
    parser.add_argument("--out", required=True, help="the GeoJSON file to write")
    parser.add_argument("--progress", action="store_true", help="print @progress lines for a progress bar")
    arguments = parser.parse_args(argv)
    PROGRESS = arguments.progress
    out = Path(arguments.out)
    try:
        made = make_plates(Path(arguments.plates), Path(arguments.steps), out)
    except (Failure, OSError, ValueError, UnicodeDecodeError) as problem:
        out.unlink(missing_ok=True)
        reason = str(problem) if isinstance(problem, Failure) else \
            f"the plate files could not be read ({type(problem).__name__}); nothing was converted"
        say(f"FAILED: {reason}")
        return 1
    kinds = ", ".join(f"{count} {kind}" for kind, count in made["by_kind"].items())
    say(f"  {made['lines']} boundary lines ({kinds}), {made['plates']} plates, {made['bytes'] / 1e3:.0f} kB")
    say("SUCCESS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
