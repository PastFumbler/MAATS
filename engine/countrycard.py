"""A country's card (docs/ARCHITECTURE.md, "Countries", "The card"): GET /api/country/<key>.

    shapes = CountryShapes(countries_answer(...)["countries"])
    card = country_card(shapes.get("KE"), about, items, hidden, layers, news, shapes, flags, lists)

What the card holds, besides the description and facts of engine/countryfacts.py:

- the flag: the two letters of its picture in the page's own files
  (window/dist/flags/<cc>.svg, from the flag-icons package), or null;
- the ships flagged there and the planes registered there among those the
  engine holds now, counted when the card asks (every few seconds while it
  is open, never per frame). A ship's flag is the country of its MMSI as its
  feed gives it (the ship filter's "Flag"); a plane's country is the one
  whose block of radio addresses holds its address (the plane filter's
  "Country"). A plane hidden at its owner's request is never counted, nor in
  the number held. Each count only while its layer is on;
- the news held that names the country, or whose own position lies inside
  it, newest first (the matching of "News for an area": whole words,
  with its care for names that are parts of other names), only while the
  News layer is on. Every country's names are matched together, so that a
  name inside a longer one is the longer one's ("Samoa" in "American
  Samoa", "Ireland" in "Northern Ireland").

Nothing here asks anybody anything.
"""

import functools
import json
from pathlib import Path

from .destination import country_spellings
from .news.area import COUNTRY_ALIASES, AreaMatcher, Keyword, _forms
from .placedb import normalise
from .protocol import I_COUNTRY, I_FLAG, I_ID, I_KIND, KIND_PLANE, KIND_SHIP

_DATA = Path(__file__).resolve().parent / "data"
NEWS_MOST = 30              # rows of the card's news, at most (the count says how many in all)


# ------------------------------------------------------------- the shapes

class CountryShapes:
    """The countries of GET /api/countries, ready for "is this point inside":
    each part's box worked out once; and every country's names in one
    matcher for the cards' news (built once, with the shapes, in a thread)."""

    def __init__(self, countries: list[dict]):
        self.by_key: dict[str, dict] = {}
        self._at: dict[str, int] = {}
        self.keywords: list[Keyword] = []
        self._namesakes: dict[str, frozenset[int]] = {}
        self._parts: dict[str, list[tuple[tuple[float, float, float, float], list[list[float]]]]] = {}
        for country in countries:
            self.by_key[country["key"]] = country
            parts = []
            for rings in country["parts"]:
                outer = rings[0]
                lons, lats = outer[0::2], outer[1::2]
                parts.append(((min(lons), min(lats), max(lons), max(lats)), rings))
            self._parts[country["key"]] = parts
            if country["key"] not in self._at:
                self._at[country["key"]] = len(self.keywords)
                self.keywords.append(news_keyword(country))
        self.matcher = AreaMatcher(self.keywords)

    def get(self, key: str) -> dict | None:
        return self.by_key.get(key)

    def keyword(self, key: str) -> Keyword | None:
        at = self._at.get(key)
        return None if at is None else self.keywords[at]

    def namesakes(self, key: str) -> frozenset[int]:
        """The matcher's keywords that are this country's: its own, and any other written the same way (the
        matcher gives a way of writing shared by two to the first of them only)."""
        found = self._namesakes.get(key)
        if found is None:
            at = self._at.get(key)
            if at is None:
                return frozenset()
            forms = set(self.keywords[at].forms)
            found = self._namesakes[key] = frozenset(
                index for index, keyword in enumerate(self.keywords) if index == at or forms & set(keyword.forms))
        return found

    def inside(self, key: str, lat: float, lon: float) -> bool:
        """Is the point in that country? The even-odd rule over each part's
        rings (a hole is not inside), its box first; any longitude wrapped."""
        lon = (lon + 180.0) % 360.0 - 180.0 if not -180.0 <= lon <= 180.0 else lon
        for (west, south, east, north), rings in self._parts.get(key, ()):
            if not (west <= lon <= east and south <= lat <= north):
                continue
            crossings = 0
            for ring in rings:
                crossings += _crossings(ring, lon, lat)
            if crossings % 2 == 1:
                return True
        return False


def _crossings(ring: list[float], x: float, y: float) -> int:
    count = 0
    n = len(ring) // 2
    j = n - 1
    for i in range(n):
        xi, yi, xj, yj = ring[2 * i], ring[2 * i + 1], ring[2 * j], ring[2 * j + 1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            count += 1
        j = i
    return count


# ------------------------------------------------------------- the counts

@functools.cache
def _codes_by_name() -> dict[str, str]:
    """A country's name as a ship's flag or a plane's country is written (mid.json's names) -> its two letters."""
    table = json.loads((_DATA / "mid.json").read_text(encoding="utf-8"))
    names: dict[str, str] = {}
    for cc, name in table.values():
        names.setdefault(name, cc)
    return names


def code_of(name) -> str | None:
    """The two letters of a country named as the feeds' facts name it ("Portugal (Madeira)": PT), or None."""
    if not isinstance(name, str) or not name:
        return None
    found = _codes_by_name().get(name)
    if found is None:
        found = country_spellings().get(normalise(name))
    return found


def counts(items: dict, hidden, layers: dict, cc: str | None) -> dict:
    """{"ships": {"on", "count", "held"}, "planes": {...}}: of the ships (planes)
    held now, how many fly this country's flag (are registered there), and how
    many are held in all. `hidden(id)`: a plane hidden at its owner's request,
    counted nowhere. A layer that is off counts nothing ("on": false)."""
    ships_on, planes_on = bool(layers.get("ships")), bool(layers.get("planes"))
    ships = planes = ships_held = planes_held = 0
    if (ships_on or planes_on) and cc:
        known: dict[str, str | None] = {}           # each name looked up once per count
        for item in items.values():
            kind = item[I_KIND]
            if kind == KIND_SHIP and ships_on:
                ships_held += 1
                name = item[I_FLAG] if len(item) > I_FLAG else None
            elif kind == KIND_PLANE and planes_on:
                if hidden(item[I_ID]):
                    continue
                planes_held += 1
                name = item[I_COUNTRY] if len(item) > I_COUNTRY else None
            else:
                continue
            if name is None:
                continue
            code = known.get(name, "")
            if code == "":
                code = known[name] = code_of(name)
            if code == cc:
                if kind == KIND_SHIP:
                    ships += 1
                else:
                    planes += 1
    elif ships_on or planes_on:
        # A place with no code of its own (Somaliland): nothing can be flagged or registered there.
        for item in items.values():
            if item[I_KIND] == KIND_SHIP and ships_on:
                ships_held += 1
            elif item[I_KIND] == KIND_PLANE and planes_on and not hidden(item[I_ID]):
                planes_held += 1
    return {"ships": {"on": ships_on, "count": ships, "held": ships_held},
            "planes": {"on": planes_on, "count": planes, "held": planes_held}}


# ------------------------------------------------------------- the news

def news_keyword(country: dict) -> Keyword:
    """The country as one keyword of "News for an area": its name, and the few
    other ways it is written in headlines (US, UK, Holland, ...)."""
    label = country.get("label") or [0.0, 0.0]
    cc = country.get("cc")
    return Keyword(country["name"], "country", float(label[1]), float(label[0]), 0.0,
                   _forms(country["name"], country=True, exact=COUNTRY_ALIASES.get(cc, ()) if cc else ()))


def country_news(news, shapes: CountryShapes, key: str, most: int = NEWS_MOST) -> dict:
    """The news held that names the country or lies in it (NewsStore.country), with every country's names
    matched together: a name inside a longer one is the longer one's."""
    keyword = shapes.keyword(key)
    if keyword is None:
        return {"count": 0, "rows": []}
    return news.country(shapes.matcher, shapes.namesakes(key), (keyword.lat, keyword.lon),
                        lambda lat, lon: shapes.inside(key, lat, lon), most)


# ------------------------------------------------------------- the card

def flag_of(cc: str | None, flags: Path | None) -> str | None:
    """The flag picture's name in the page's own files ("ke"), when it is there; Ascension Island's is sh-ac,
    copied as "ac" by the page's build."""
    if not cc or flags is None:
        return None
    name = cc.lower()
    return name if (flags / f"{name}.svg").is_file() else None


def country_card(country: dict, about: dict, items: dict, hidden, layers: dict, news, shapes: CountryShapes,
                 flags: Path | None, lists: str) -> dict:
    """GET /api/country/<key>: everything the card shows (docs/ARCHITECTURE.md, "Countries", "The card")."""
    key = country["key"]
    news_on = bool(layers.get("news"))
    found = country_news(news, shapes, key) if news_on else None
    return {
        "key": key, "cc": country.get("cc"), "name": country["name"], "label": country.get("label"),
        "flag": flag_of(country.get("cc"), flags), "lists": lists, "about": about,
        "counts": counts(items, hidden, layers, country.get("cc")),
        "news": {"on": news_on, "count": found["count"] if found else 0, "rows": found["rows"] if found else []},
    }
