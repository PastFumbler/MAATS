"""Where a World briefing fact is (docs/ARCHITECTURE.md, "World briefing (part 2)").

    where = BusyWhere(busy)                 # busy: the busiest places' own matching (engine/news/busiest.py)
    where.named("Storm warning for ...")    # the country and water keys some words name
    where.at(18.5, 116.0)                   # the countries whose outline holds a point
    where.describe("GR")                    # {"key", "name", "kind", "lat", "lon", "bbox"} or None

A fact's place feeds "Show on the map"; its keys only put press headlines under
the right theme (press.py). A lookup never fails a briefing: every method
answers [] or None on any error. Tests use a stand-in with the same three
methods.
"""


class Where:
    """The interface: what facts.py asks."""

    def named(self, words: str) -> list[str]:
        return []

    def at(self, lat: float, lon: float) -> list[str]:
        return []

    def describe(self, key: str) -> dict | None:
        return None


class BusyWhere(Where):
    def __init__(self, busy):
        self.busy = busy

    def named(self, words: str) -> list[str]:
        try:
            return [key for key, _how in self.busy.named_places(words or "")]
        except Exception:
            return []

    def at(self, lat: float, lon: float) -> list[str]:
        try:
            return list(self.busy.countries_at(lat, lon))
        except Exception:
            return []

    def describe(self, key: str) -> dict | None:
        try:
            found = self.busy._describe(key)        # the same use as engine/news/worldtoday.py
        except Exception:
            return None
        return found if isinstance(found, dict) else None
