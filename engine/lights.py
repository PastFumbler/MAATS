"""City lights for the Day and night overlay (docs/ARCHITECTURE.md, "Day and night").

The page shades the side of the world where it is night and lets the cities
on it glow. Where the cities are, and how many people live in them, comes
from the place lists already on this PC (GeoNames' towns in places.sqlite,
`engine/placedb.py`): nothing is downloaded for it, ever. Without the place
lists, or with place lists that hold no GeoNames towns, there are no lights
(the shading works the same).

The list is thinned once and kept in memory for the engine's life:

- only GeoNames towns of LIGHTS_FROM people or more;
- towns in the same cell of CELL degrees are one light, at the place of the
  biggest of them, with all their people (a big city's districts are listed
  as towns of their own: together they are one bright city);
- the MOST brightest lights at most, the brightest first;
- longitudes and latitudes to 3 decimals (about 100 m).

With --source fake the real file is never opened: a made-up crowd of lights
on rough boxes of land (`fake_lights`), so that every test runs without the
download.
"""

import math
import random

from .placedb import PlaceDB

LIGHTS_FROM = 20_000
CELL = 0.25
MOST = 12_000

# Rough boxes of land for the made-up lights of --source fake: (west, south,
# east, north, how many). The last two lie on both sides of the 180 degree
# line, for the tests of the map across it.
FAKE_LAND = (
    (-10.0, 37.0, 30.0, 58.0, 70),       # Europe
    (-122.0, 30.0, -75.0, 48.0, 60),     # North America
    (-70.0, -34.0, -40.0, -5.0, 30),     # South America
    (-10.0, 5.0, 40.0, 30.0, 40),        # Africa
    (68.0, 10.0, 120.0, 40.0, 80),       # Asia
    (130.0, 31.0, 141.0, 41.0, 20),      # Japan
    (115.0, -37.0, 152.0, -27.0, 15),    # Australia
    (172.0, -45.0, 180.0, -35.0, 6),     # east of the 180 degree line's west side
    (-180.0, -20.0, -172.0, -14.0, 6),   # and west of it
)
FAKE_SEED = 17


def _thin(rows) -> list[list]:
    """(lat, lon, people) of towns to lights: one per cell, the brightest first, MOST at most."""
    cells: dict[tuple[int, int], list] = {}
    for lat, lon, people in rows:
        if lat is None or lon is None or not people or people < LIGHTS_FROM:
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        key = (math.floor(lat / CELL), math.floor(lon / CELL))
        held = cells.get(key)
        if held is None:
            cells[key] = [lon, lat, people, people]          # where, all the people, the biggest town
        else:
            if people > held[3]:
                held[0], held[1], held[3] = lon, lat, people
            held[2] += people
    lights = sorted(cells.values(), key=lambda one: (-one[2], one[0], one[1]))[:MOST]
    return [[round(lon, 3), round(lat, 3), int(people)] for lon, lat, people, _ in lights]


def fake_lights() -> list[list]:
    """The made-up lights of --source fake: the same every time."""
    rng = random.Random(FAKE_SEED)
    rows = []
    for west, south, east, north, count in FAKE_LAND:
        for _ in range(count):
            people = int(LIGHTS_FROM * math.exp(rng.uniform(0.0, 5.5)))     # 20,000 to about 5 million
            rows.append((rng.uniform(south, north), rng.uniform(west, east), people))
    return _thin(rows)


def real_lights(places: PlaceDB) -> list[list]:
    """The lights of a downloaded place file (run in a thread: it reads the whole town list once)."""
    rows = places._apart(lambda connection: connection.execute(
        "SELECT lat, lon, size FROM place WHERE kind = 'town' AND id >= 'g:' AND id < 'g;' "
        "AND size >= ? AND lat IS NOT NULL AND lon IS NOT NULL", (LIGHTS_FROM,)).fetchall())
    return _thin(rows)


def lights_answer(places: PlaceDB | None, source: str) -> dict:
    """GET /api/lights: which lists the lights come from ("full", "fake" or "none") and the lights."""
    if source == "fake":
        return {"lists": "fake", "lights": fake_lights()}
    if places is None or places.lists != "full":
        return {"lists": "none", "lights": []}
    made = real_lights(places)
    if not made:
        # A place file can be complete without GeoNames' towns (tools/get_places.py notes
        # "source:geonames" as missing then): no lights, said the same way as no place lists.
        return {"lists": "none", "lights": []}
    return {"lists": "full", "lights": made}
