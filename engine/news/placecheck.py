"""The bad-point check: a natural event whose position is nowhere near the
region its title names is left out.

    check = PlaceCheck(places)                  # a PlaceDB, or None without the place lists
    check.fits("Test Wildfire, Somecounty, Brodsko Uplands", 49.9, 15.3)   # True, False, or None
    kept, dropped = check.keep(records)         # EONET's records (engine/hazards/eonet.py read())

NASA EONET gives some points far from where their event is: on 9 December
2026 a box over Africa and the Atlantic held two US wildfires, "...,
Washington" at 3 N 1 E and "..., Kansas" at 30 N 15 E, about 10,000 to
12,000 km off. The check is there only for such gross misplacements, never to judge a
point a few hundred km out:

  * the names looked at are the title's comma-separated parts after the
    first ("<name> Wildfire, <county>, <state>");
  * only FIRST-LEVEL REGIONS of the place lists are checked (a US state, a
    Canadian province ...): a region named counts when it has at least one
    town in the lists (a second region of the same name without towns, as
    the airport list adds for each US state, is not looked at). Country
    names are NEVER checked, even where a region somewhere has the same name
    (Georgia, Mexico, Panama, Niger ...: "..., Georgia" may be the country):
    a volcano's title names the country that rules an island far from its
    mainland ("..., France" for a volcano on Reunion), and the lists file
    such towns under the island's own code;
  * a point fits when a town of ANY region named lies within the box of
    FIT_KM round it (the lists hold towns of 1,000 people or more; the
    nearest Alaska town to a volcano of the Aleutians may be 700 km away);
  * nothing checkable named, or no place lists: the point is kept.

Runs in a thread (it reads the place file). docs/ARCHITECTURE.md, "More news
sources (10 December 2026)", "The bad-point check".
"""

import logging

from ..destination import country_spellings
from ..placedb import normalise

log = logging.getLogger(__name__)

FIT_KM = 1000.0


class PlaceCheck:
    def __init__(self, places=None):
        self.places = places
        self._regions: dict[str, list[tuple[str, str]]] | None = None    # normalised name -> [(cc, code)]
        self._countries: frozenset[str] = frozenset()                     # every country spelling, normalised

    def _named(self, title) -> list[tuple[str, str]]:
        """The regions (cc, code) with towns that the title names after its first comma, each once
        (a part that is a country's name is skipped)."""
        if self.places is None or not isinstance(title, str) or "," not in title:
            return []
        if self._regions is None:
            regions: dict[str, list[tuple[str, str]]] = {}
            for code, cc, name in self.places.regions():
                key = normalise(name)
                if key:
                    regions.setdefault(key, []).append((cc, code))
            self._regions = regions
            self._countries = frozenset(country_spellings())
        named: list[tuple[str, str]] = []
        for part in title.split(",")[1:]:
            key = normalise(part)
            if key in self._countries:          # a country's name: never checked
                continue
            for region in self._regions.get(key, ()):
                if region not in named and self.places.has_towns(*region):
                    named.append(region)
        return named

    def fits(self, title, lat: float, lon: float) -> bool | None:
        """True: a town of a region the title names is near; False: regions were named, but none has a
        town near; None: nothing in the title could be checked."""
        named = self._named(title)
        if not named:
            return None
        return any(self.places.have_towns_near([(cc, code, lat, lon, FIT_KM) for cc, code in named]))

    def keep(self, records: list[dict]) -> tuple[list[dict], int]:
        """The records whose point fits the place their title names (or names nothing checkable), and how
        many were left out. All the questions of one answer are asked on one connection."""
        if self.places is None:
            return list(records), 0
        named = [self._named(record.get("title")) for record in records]
        questions = [(cc, code, record["lat"], record["lon"], FIT_KM)
                     for record, regions in zip(records, named) for cc, code in regions]
        answers = iter(self.places.have_towns_near(questions) if questions else [])
        kept = []
        for record, regions in zip(records, named):
            near = [next(answers) for _region in regions]
            if regions and not any(near):
                continue
            kept.append(record)
        dropped = len(records) - len(kept)
        if dropped:
            log.info("EONET: %d points left out, far from the place their title names", dropped)
        return kept, dropped
