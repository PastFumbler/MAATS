"""Country outlines for the map (docs/ARCHITECTURE.md, "Countries").

The map can draw every country's outline, light up the country under the
pointer and mark the one clicked. The shapes are Natural Earth's admin-0
countries at the 1:50 million scale (public domain), the very file
tools/get_places.py downloads with the place lists and keeps as it came, in
<data folder>\\places\\raw\\naturalearth\\. Nothing is downloaded for it,
ever. The app also carries its own copy (engine/data/countries_naturalearth.geojson:
v5.1.2, only the properties read here kept; trimmed, it gives exactly the same
countries), so the outlines work straight after install: the place lists' file
is used when it is there and can be read, else the app's own copy.

The file is read once, the first time the page asks (in a thread), trimmed,
and kept in memory for the engine's life:

- one entry per country KEY: Natural Earth's ISO_A2_EH when it is two
  letters, else ISO_A2 when it is, else "A3:" and ADM0_A3. Its ISO_A2 is
  "-99" for France, Norway and Kosovo (ISO_A2_EH has FR, NO and XK) and for a
  few places with no code of their own (Somaliland, Northern Cyprus, the
  Siachen Glacier: "A3:SOL", "A3:CYN", "A3:KAS", with no `cc`). Features that
  share a key are one country (Australia and its two small territories);
- `cc`: the two letters, or null; `name`: the English name the rest of the
  app uses for those letters (engine/data/mid.json), else Natural Earth's
  NAME_EN; `label`: Natural Earth's point for the name; `wikidata`: its
  WIKIDATAID, or null;
- `parts`: every polygon as a list of rings (the outer ring first, then its
  holes), each ring flat [lon, lat, lon, lat, ...], to 3 decimals (about
  100 m), a point equal to the one before left out. Natural Earth already
  cuts every shape at the 180 degree line (Russia, Fiji, Antarctica), so no
  ring crosses it; the page leaves the cut's straight edge out of the
  outline it draws. A point within ON_LINE of the line is put on it, so that
  every edge of a cut lies exactly on 180 or -180.

With --source fake the real file is never opened: a few made-up shapes in
the same form (engine/data/fake_countries.json), so that every test runs
without the download.
"""

import json
import logging
import math
import re
from pathlib import Path

from .destination import country_name
from .placedb import PlaceDB

log = logging.getLogger(__name__)

# Where tools/get_places.py keeps the file it downloaded, under <data folder>\places\.
SHAPES_FILE = Path("raw") / "naturalearth" / "ne_50m_admin_0_countries.geojson"
FAKE_FILE = Path(__file__).resolve().parent / "data" / "fake_countries.json"
# The app's own copy, for a PC without the place lists (or with a missing or broken file in them).
BUILT_IN_FILE = Path(__file__).resolve().parent / "data" / "countries_naturalearth.geojson"
# A file larger than this is not Natural Earth's (3,083,490 bytes for v5.1.2).
MOST_BYTES = 40_000_000
DECIMALS = 3
# A longitude this close to the 180 degree line is on it. Natural Earth's cuts are not all exactly at 180 (Fiji's
# seam has points at 179.999219 and -179.999951), and rounding to 3 decimals would leave some at 179.999, beside
# the line, where the page would draw the cut's straight edge as a border. More than the rounding step.
ON_LINE = 0.0015
NAME_MOST = 80
_TWO_LETTERS = re.compile(r"[A-Z]{2}")
_A3 = re.compile(r"[A-Z0-9]{3}")
_WIKIDATA = re.compile(r"Q[1-9][0-9]{0,11}")

CREDIT = {"id": "naturalearth", "credit": "Natural Earth", "link": "https://www.naturalearthdata.com/",
          "licence": "public domain", "credit_detail": "Country outlines: Natural Earth, public domain"}
FAKE_CREDIT = {"id": "fake-countries", "credit": "", "link": "", "licence": None,
               "credit_detail": "Test data: made up by Planeteer - MAATS, from nobody."}


class ShapesUnreadable(Exception):
    """The file is there but is not a list of country shapes."""


def key_of(props: dict) -> tuple[str, str | None] | None:
    """(key, cc) of a feature's properties, or None when it has no usable code at all."""
    for name in ("ISO_A2_EH", "ISO_A2", "iso_a2"):
        value = props.get(name)
        if isinstance(value, str) and _TWO_LETTERS.fullmatch(value):
            return value, value
    a3 = props.get("ADM0_A3") or props.get("adm0_a3")
    if isinstance(a3, str) and _A3.fullmatch(a3):
        return f"A3:{a3}", None
    return None


def _name_of(props: dict, cc: str | None) -> str:
    for name in (country_name(cc), props.get("NAME_EN"), props.get("NAME"), props.get("ADMIN")):
        if isinstance(name, str) and name.strip():
            return " ".join(name.split())[:NAME_MOST]
    return cc or "?"


def _number(value) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) \
        and math.isfinite(value) else None


def _ring(points) -> list[float] | None:
    """A ring as flat [lon, lat, ...], rounded, without repeated points; None when it is no ring."""
    if not isinstance(points, list):
        return None
    flat: list[float] = []
    last = None
    for point in points:
        if not isinstance(point, list) or len(point) < 2:
            return None
        lon, lat = _number(point[0]), _number(point[1])
        if lon is None or lat is None or not (-180 <= lon <= 180 and -90 <= lat <= 90):
            return None
        if abs(lon) > 180 - ON_LINE:
            lon = math.copysign(180.0, lon)
        here = (round(lon, DECIMALS), round(lat, DECIMALS))
        if here != last:
            flat += here
            last = here
    # At least three corners (a closed ring repeats its first point: four).
    return flat if len(flat) >= 8 else None


def _polygons(geometry) -> list[list[list[float]]]:
    """Every polygon of a Polygon or MultiPolygon, each a list of rings (the outer one first)."""
    if not isinstance(geometry, dict):
        return []
    kind, coordinates = geometry.get("type"), geometry.get("coordinates")
    if not isinstance(coordinates, list):
        return []
    polygons = [coordinates] if kind == "Polygon" else coordinates if kind == "MultiPolygon" else []
    found = []
    for polygon in polygons:
        if not isinstance(polygon, list) or not polygon:
            continue
        outer = _ring(polygon[0])
        if outer is None:
            continue
        holes = [ring for ring in (_ring(points) for points in polygon[1:]) if ring is not None]
        found.append([outer, *holes])
    return found


def trim(collection) -> list[dict]:
    """Natural Earth's countries (a GeoJSON FeatureCollection) as the page gets them, in the file's order."""
    if not isinstance(collection, dict) or not isinstance(collection.get("features"), list):
        raise ShapesUnreadable("not a GeoJSON FeatureCollection")
    by_key: dict[str, dict] = {}
    for feature in collection["features"]:
        if not isinstance(feature, dict):
            continue
        props = feature.get("properties") if isinstance(feature.get("properties"), dict) else {}
        found = key_of(props)
        parts = _polygons(feature.get("geometry"))
        if found is None or not parts:
            continue
        key, cc = found
        held = by_key.get(key)
        if held is not None:
            # The same country again (Australia's territories): one more set of parts; its name and label stay.
            held["parts"].extend(parts)
            continue
        x, y = _number(props.get("LABEL_X")), _number(props.get("LABEL_Y"))
        if x is None or y is None or not (-180 <= x <= 180 and -90 <= y <= 90):
            # No label point: the middle of its first ring's box.
            lons, lats = parts[0][0][0::2], parts[0][0][1::2]
            x, y = (min(lons) + max(lons)) / 2, (min(lats) + max(lats)) / 2
        wikidata = props.get("WIKIDATAID")
        by_key[key] = {
            "key": key, "cc": cc, "name": _name_of(props, cc),
            "label": [round(x, DECIMALS), round(y, DECIMALS)],
            "wikidata": wikidata if isinstance(wikidata, str) and _WIKIDATA.fullmatch(wikidata) else None,
            "parts": parts,
        }
    return list(by_key.values())


def _read(path: Path) -> list[dict]:
    if path.stat().st_size > MOST_BYTES:
        raise ShapesUnreadable(f"{path.name} is larger than any country file")
    try:
        collection = json.loads(path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise ShapesUnreadable(str(error)) from error
    countries = trim(collection)
    if not countries:
        raise ShapesUnreadable(f"{path.name} holds no country")
    return countries


def countries_answer(places: PlaceDB | None, home: Path, source: str) -> dict:
    """GET /api/countries: where the shapes come from and the shapes (run in a thread: it reads a 3 MB file once).

    `lists`: "fake" (made up) or "full" (Natural Earth's countries: the place lists' file when it is
    there and can be read, else the app's own copy). Only when the app's own copy cannot be read either
    (a damaged install): "none" (no place lists on this PC), "missing" (place lists without the
    countries' file) or "broken" (that file could not be read), with no countries.
    """
    if source == "fake":
        return {"lists": "fake", "credits": [dict(FAKE_CREDIT)], "countries": _read(FAKE_FILE)}
    why = "none"
    if places is not None and places.lists == "full":
        path = home / "places" / SHAPES_FILE
        if not path.is_file():
            log.info("countries: the place lists hold no country outlines (%s is missing)", path.name)
            why = "missing"
        else:
            try:
                return {"lists": "full", "credits": [dict(CREDIT)], "countries": _read(path)}
            except (OSError, ShapesUnreadable) as error:
                log.warning("countries: %s could not be read (%s)", path, error)
                why = "broken"
    try:
        countries = _read(BUILT_IN_FILE)
    except (OSError, ShapesUnreadable) as error:
        log.warning("countries: the app's own copy %s could not be read (%s); no country outlines",
                    BUILT_IN_FILE.name, error)
        return {"lists": why, "credits": [], "countries": []}
    log.info("countries: the app's own copy of the outlines (place lists: %s)", why)
    return {"lists": "full", "credits": [dict(CREDIT)], "countries": countries}
