"""Which countries a point at sea lies near: within a distance of a
country's land, as the country outlines of "Countries" draw it (Natural
Earth's admin-0 countries at 1:50 million, engine/countries.py; the place
lists' file, never downloaded for this).

"Near" is measured to the outline: a point inside the outline is at 0; else
the shortest distance to any edge of any of its parts (the mainland and
every island the file holds). So it is the distance to the country's land
as that map draws it, about 100 m to a few km off the real coast; it is NOT
the country's territorial sea or exclusive economic zone, which the file
does not hold. Natural Earth cuts every shape at the 180 degree line: an
edge that lies along that cut is no coast and is not measured to.

The rows of Travel advice are two-letter keys; the file also holds three
lands with no such code, each folded into the country whose row its
governments' advice covers (FOLDED): Somaliland into Somalia, Northern
Cyprus into Cyprus, the Siachen Glacier into India. A point off Berbera is
near Somalia, as the advice for Somalia includes Somaliland.

The distance is worked out on a flat map around the point (each vertex
placed by its own longitude difference times the cosine of the mean
latitude): within about 1% at a few hundred kilometres, well under the
error of the outlines themselves. Each ring is cut into chunks of
CHUNK edges with their own box, so that a point far from a chunk costs one
comparison; and the countries are indexed by CELL-degree cells of their box
grown by the distance, so that a point is only compared with the few
countries whose grown box covers its cell.

    reach = Reach(shapes, km=370.4)        # shapes: engine/countrycard.CountryShapes
    reach.near(lat, lon)                   # {"YE", "SA", ...}
"""

import math

EARTH_KM_PER_DEGREE = 6371.0088 * math.pi / 180.0
CHUNK = 32                          # edges of one chunk
ON_CUT = 179.999                    # a longitude at least this far out lies on the 180 degree cut
CELL = 10.0                         # degrees of one cell of the index of countries
_KEY_LENGTH = 2                     # only the two-letter keys (the rows of Travel advice) are measured to
# Lands of the file with no two-letter code, measured as part of the country their advice comes under.
FOLDED = {"A3:SOL": "SO", "A3:CYN": "CY", "A3:KAS": "IN"}


def _wrap(degrees: float) -> float:
    return (degrees + 180.0) % 360.0 - 180.0


class _Chunk:
    __slots__ = ("west", "south", "east", "north", "points")

    def __init__(self, points: list[float]):
        lons, lats = points[0::2], points[1::2]
        self.west, self.east, self.south, self.north = min(lons), max(lons), min(lats), max(lats)
        self.points = points


class Reach:
    def __init__(self, shapes, km: float):
        self.km = float(km)
        self.shapes = shapes
        self._by_key: dict[str, tuple[tuple[float, float, float, float], list[_Chunk]]] = {}
        self._members: dict[str, list[str]] = {}       # row key -> the file's keys measured for it
        held = getattr(shapes, "by_key", {})
        for key in held:
            if not isinstance(key, str):
                continue
            row = key if len(key) == _KEY_LENGTH else FOLDED.get(key)
            if row is not None and (row == key or row in held):
                self._members.setdefault(row, []).append(key)
        for row, members in self._members.items():
            chunks: list[_Chunk] = []
            for key in members:
                chunks.extend(self._chunks(held[key]))
            if chunks:
                box = (min(chunk.west for chunk in chunks), min(chunk.south for chunk in chunks),
                       max(chunk.east for chunk in chunks), max(chunk.north for chunk in chunks))
                self._by_key[row] = (box, chunks)
        self._cells: dict[tuple[int, int], list[str]] = {}
        for row, (box, _chunks) in self._by_key.items():
            for cell in self._cells_of(box):
                self._cells.setdefault(cell, []).append(row)

    @staticmethod
    def _chunks(country: dict) -> list[_Chunk]:
        chunks: list[_Chunk] = []
        for rings in country.get("parts", []):
            for ring in rings:
                count = len(ring) // 2
                if count < 2:
                    continue
                closed = list(ring) + list(ring[:2])        # the edge back to the first point
                for start in range(0, count, CHUNK):
                    piece = closed[2 * start: 2 * (start + CHUNK) + 2]
                    if len(piece) >= 4:
                        chunks.append(_Chunk(piece))
        return chunks

    def _cells_of(self, box) -> set[tuple[int, int]]:
        """The cells a point may lie in and still pass `_box_near` for this box (for any point's latitude)."""
        west, south, east, north = box
        dlat = self.km / EARTH_KM_PER_DEGREE
        # (`_box_near` takes the point's own latitude too, which can lie up to dlat further poleward.)
        poleward = min(89.0, max(abs(south), abs(north)) + 2 * dlat)
        dlon = min(dlat / max(math.cos(math.radians(poleward)), 0.02), 360.0)
        rows = range(self._cell_row(south - dlat), self._cell_row(north + dlat) + 1)
        if dlon >= 180.0 or east - west >= 360.0 - 2 * dlon:
            columns = range(int(360.0 // CELL))
        else:
            first, last = math.floor((west - dlon + 180.0) / CELL), math.floor((east + dlon + 180.0) / CELL)
            columns = [column % int(360.0 // CELL) for column in range(first, last + 1)]
        return {(row, column) for row in rows for column in columns}

    @staticmethod
    def _cell_row(lat: float) -> int:
        return math.floor((max(-90.0, min(90.0, lat)) + 90.0) / CELL)

    def _candidates(self, lat: float, lon: float) -> list[str]:
        column = math.floor((_wrap(lon) + 180.0) / CELL) % int(360.0 // CELL)
        return self._cells.get((self._cell_row(lat), column), [])

    def _inside(self, row: str, lat: float, lon: float) -> bool:
        return any(self.shapes.inside(key, lat, lon) for key in self._members.get(row, ()))

    def __len__(self) -> int:
        return len(self._by_key)

    def near(self, lat: float, lon: float, known: set[str] | frozenset[str] = frozenset()) -> set[str]:
        """The two-letter keys of the countries whose land lies within `km` of the point (those in `known`,
        already found for another point of the same notice, are not measured again and not returned)."""
        found = set()
        for key in self._candidates(lat, lon):
            if key in known:
                continue
            box, chunks = self._by_key[key]
            if not self._box_near(box, lat, lon):
                continue
            if self._edges_near(box, chunks, lat, lon) or self._inside(key, lat, lon):
                found.add(key)
        return found

    def distance(self, key: str, lat: float, lon: float) -> float | None:
        """The distance in km from the point to the country's land (0 inside it); None for a key not held."""
        held = self._by_key.get(key)
        if held is None:
            return None
        if self._inside(key, lat, lon):
            return 0.0
        best = math.inf
        for chunk in held[1]:
            best = min(best, self._chunk_distance(chunk, lat, lon))
        return best

    # ------------------------------------------------------------------ inside

    def _reach_degrees(self, lat: float, south: float, north: float) -> tuple[float, float]:
        """How far `km` is in degrees of latitude, and (at the most poleward latitude concerned) of longitude."""
        dlat = self.km / EARTH_KM_PER_DEGREE
        poleward = min(89.0, max(abs(lat), abs(south), abs(north)) + dlat)
        dlon = dlat / max(math.cos(math.radians(poleward)), 0.02)
        return dlat, min(dlon, 360.0)

    def _box_near(self, box, lat: float, lon: float) -> bool:
        west, south, east, north = box
        dlat, dlon = self._reach_degrees(lat, south, north)
        if lat < south - dlat or lat > north + dlat:
            return False
        if dlon >= 180.0 or east - west >= 360.0 - 2 * dlon:
            return True
        # The longitude's distance to [west, east] on the circle.
        for shifted in (lon, lon - 360.0, lon + 360.0):
            if west - dlon <= shifted <= east + dlon:
                return True
        return False

    def _edges_near(self, box, chunks: list[_Chunk], lat: float, lon: float) -> bool:
        # One reach in degrees for every chunk, taken at the country's most poleward latitude (each chunk's
        # own would be no larger): a chunk passed over here could not be within `km`.
        dlat, dlon = self._reach_degrees(lat, box[1], box[3])
        every_lon = dlon >= 180.0
        lon = _wrap(lon)
        shifted = (lon, lon - 360.0, lon + 360.0)
        for chunk in chunks:
            if lat < chunk.south - dlat or lat > chunk.north + dlat:
                continue
            if not every_lon and chunk.east - chunk.west < 360.0 - 2 * dlon:
                west, east = chunk.west - dlon, chunk.east + dlon
                if not (west <= shifted[0] <= east or west <= shifted[1] <= east or west <= shifted[2] <= east):
                    continue
            if self._chunk_distance(chunk, lat, lon) <= self.km:
                return True
        return False

    @staticmethod
    def _chunk_distance(chunk: _Chunk, lat: float, lon: float) -> float:
        # Each edge is laid out from its first end, its second end placed by the edge's own (short) longitude
        # difference: an edge on the far side of the globe (across the point's antimeridian) stays there,
        # never drawn back across the point.
        points = chunk.points
        best = math.inf
        previous = None
        for index in range(0, len(points), 2):
            plon, plat = points[index], points[index + 1]
            degrees = _wrap(plon - lon)
            if previous is not None and not (abs(previous[2]) >= ON_CUT and abs(plon) >= ON_CUT):
                start_degrees, start_lat, start_lon = previous
                end_degrees = start_degrees + _wrap(plon - start_lon)
                ax = start_degrees * math.cos(math.radians((start_lat + lat) / 2.0)) * EARTH_KM_PER_DEGREE
                ay = (start_lat - lat) * EARTH_KM_PER_DEGREE
                bx = end_degrees * math.cos(math.radians((plat + lat) / 2.0)) * EARTH_KM_PER_DEGREE
                by = (plat - lat) * EARTH_KM_PER_DEGREE
                best = min(best, _to_segment(ax, ay, bx, by))
            previous = (degrees, plat, plon)
        return best


def _to_segment(ax: float, ay: float, bx: float, by: float) -> float:
    """The distance from (0, 0) to the segment from (ax, ay) to (bx, by)."""
    dx, dy = bx - ax, by - ay
    length = dx * dx + dy * dy
    if length <= 0.0:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / length))
    return math.hypot(ax + t * dx, ay + t * dy)
