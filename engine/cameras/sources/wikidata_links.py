"""Wikidata: places whose entry names a webcam page (property P4238). Link only.

NOT SWITCHED IN YET (see the last lines of this file). The description and
the reading are finished and tested, and the query was checked live on
1 December 2026, but only with another program (curl): the very same request
sent by MAATS's own downloader (aiohttp) is refused by Wikimedia with
"HTTP 403, please respect our robot policy". Their policy asks every program
to name a way to contact its makers in its User-Agent (a project web address
or an e-mail), and "MAATS/0.1 (desktop tracker)" names none. That is the
likely reason, not a proven one: curl got through with the same User-Agent.
Once MAATS has a public home to name there, add it to "headers" below, check
it live once with MAATS's own downloader, and put WIKIDATA into SOURCES.

Free, no key, CC0. 622 places worldwide when checked (701 rows, as some
places name several pages; 606 pass the link checks): landmarks, squares,
ski resorts, mountain huts, 33 airports and 11 ports.

Link only: the pages belong to hundreds of different owners, so MAATS shows a
marker with a button and the page opens in the user's own browser. Nothing
but the Wikidata query service is ever contacted, once a month, with one
query. The answer (about 300 kB) is the standard SPARQL JSON:

    {"head": {"vars": ["item", "itemLabel", "coord", "url", "types"]},
     "results": {"bindings": [
      {"item": {"type": "uri", "value": "http://www.wikidata.org/entity/Q243"},
       "itemLabel": {"xml:lang": "en", "type": "literal", "value": "Eiffel Tower"},
       "coord": {"datatype": "http://www.opengis.net/ont/geosparql#wktLiteral",
                 "type": "literal", "value": "Point(2.294479 48.858296)"},
       "url": {"type": "uri", "value": "https://www.example.org/webcam/eiffel.html"},
       "types": {"type": "literal", "value": "Q1440300 Q2319498"}}]}}

"types" is what the place is (its "instance of" entries); it decides the
kind of marker. A place with no English name comes with its number as its
name ("Q123"), which is replaced by "Webcam".

The marker stands where Wikidata puts the PLACE, not the camera. For a city
or a whole region that is its middle, which can be far from any camera.
"""

import re
from dataclasses import replace
from urllib.parse import urlencode

from ..links import first_good_link

# One query: every item with a webcam page and a position on Earth.
QUERY = """
SELECT ?item ?itemLabel ?coord ?url
       (GROUP_CONCAT(DISTINCT STRAFTER(STR(?type), "entity/"); separator=" ") AS ?types)
WHERE {
  ?item wdt:P4238 ?url ; wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P31 ?type }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" . ?item rdfs:label ?itemLabel }
}
GROUP BY ?item ?itemLabel ?coord ?url
""".strip()

# "Instance of" entries that make a place an airport or a port.
AIRPORT_TYPES = frozenset({
    "Q1248784",    # airport
    "Q644371",     # international airport
    "Q837800",     # domestic airport
    "Q94993988",   # commercial traffic aerodrome
    "Q2516330",    # commercial airfield
    "Q62447",      # aerodrome
    "Q695850",     # airbase
})
PORT_TYPES = frozenset({
    "Q44782",      # port
    "Q283202",     # harbor
    "Q15310171",   # seaport
    "Q721207",     # marina
})
ROAD_TYPES = frozenset({
    "Q34442",      # road
    "Q269949",     # highway
    "Q537127",     # road bridge
    "Q2354973",    # road tunnel
    "Q133056",     # mountain pass
})
CITY_TYPES = frozenset({
    "Q174782",     # square
    "Q79007",      # street
    "Q1549591",    # big city
    "Q123705",     # neighborhood
})

_ONLY_A_NUMBER = re.compile(r"Q\d+")


def kind_of(types) -> str:
    """The kind of marker for a place, from its "instance of" entries."""
    found = set(types.split()) if isinstance(types, str) else set()
    if found & AIRPORT_TYPES:
        return "airport"
    if found & PORT_TYPES:
        return "port"
    if found & ROAD_TYPES:
        return "road"
    if found & CITY_TYPES:
        return "city"
    return "other"


def tidy(camera, record, sub):
    """Drop links that are not safe to offer, name the nameless, and set the kind."""
    link, _why = first_good_link(camera.url)
    if link is None:
        return None
    types = record.get("types")
    types = types.get("value") if isinstance(types, dict) else None
    name = "Webcam" if _ONLY_A_NUMBER.fullmatch(camera.name) else camera.name
    return replace(camera, url=link, name=name, kind=kind_of(types))


WIKIDATA = {
    "id": "wikidata",
    "label": "Wikidata webcam links (link only)",
    "credit": "Wikidata",
    "link": "https://www.wikidata.org/wiki/Property:P4238",
    "licence": "CC0",
    "default_on": True,
    "hosts": ["query.wikidata.org"],      # the list; the webcam pages are never loaded
    "media_hosts": [],
    "list_max_age": 30 * 24 * 3600,       # once a month

    "urls": ["https://query.wikidata.org/sparql?" + urlencode({"format": "json", "query": QUERY})],
    "headers": {"Accept": "application/sparql-results+json"},
    "max_bytes": 8 * 1024 * 1024,
    "max_cameras": 5000,

    "format": "json",
    "records": "results.bindings",
    "fields": {
        "id": {"from": "item.value", "regex": r"/entity/(Q\d+)$"},
        "name": "itemLabel.value",
        # "Point(longitude latitude)". A place on the Moon or Mars starts with
        # the name of that world instead, and is filtered out below.
        "coords": {"from": "coord.value", "regex": r"^Point\(([-0-9.eE]+ [-0-9.eE]+)\)$"},
        "url": "url.value",
        "page": "item.value",             # the Wikidata entry, for whoever wants to correct it
    },
    "filters": [
        {"field": "coord.value", "matches": r"^Point\("},
        {"field": "url.value", "matches": r"^https?://"},
    ],

    "kind": "other",
    "mode": "link",
    "tidy": tidy,
}

# Not switched in: Wikimedia refuses MAATS's downloader until its User-Agent
# names a contact (see the top of this file). When that is settled:
#     SOURCES = [WIKIDATA]
SOURCES = []
