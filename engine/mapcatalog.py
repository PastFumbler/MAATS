"""The Map library's catalogue (docs/ARCHITECTURE.md, "Map library").

Words, addresses and numbers only: no map data is ever in the repository.
The Settings panel's Download buttons and tools/get_pack.py both read this
file, so a button and a run by hand always agree. Standard library only:
the tool imports it without the engine's packages.

Round 1 offers the street map at five levels of detail, each cut from the
newest Protomaps world build. Round 2 adds the terrain map at three levels,
each cut from Mapterhorn's world file (docs/ARCHITECTURE.md, "Terrain").
Atlas, Explorer and Satellite come in later rounds.
"""

# Disk space that must stay free after a map lands: the rule of get_pack.py.
SPARE_BYTES = 5_000_000_000

# Protomaps publishes one dated world file a day; the list names them.
PROTOMAPS_BUILDS = "https://build-metadata.protomaps.dev/builds.json"
PROTOMAPS_HOST = "https://build.protomaps.com/"

# Mapterhorn's world file of heights: 355.6 GB, zoom 0 to 12, 512-pixel
# terrarium tiles in WebP. A terrain map is cut from it like a street map.
MAPTERHORN_FILE = "https://download.mapterhorn.com/planet.pmtiles"

# The hosts an entry's address or link may name.
HOSTS = ("build-metadata.protomaps.dev", "build.protomaps.com", "protomaps.com",
         "download.mapterhorn.com", "mapterhorn.com")

GROUPS = {"street": "Street map", "landscape": "Landscape"}

# What the credits say of a terrain map, word for word (the page holds the
# same words). Mapterhorn names no single licence: its sources are all open,
# attribution or public domain, listed at its attribution page.
TERRAIN_CREDIT = "© Mapterhorn, Copernicus"
TERRAIN_CREDIT_DETAIL = (
    "Terrain data: various open-data sources, see mapterhorn.com/attribution. "
    "Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
    "2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.")

_STREET = {
    "group": "street", "kind": "basemap", "tiles": "vector", "method": "extract",
    "address": {"protomaps": "newest"}, "measured_on": "2026-12-03", "check": "header",
    "licence": "Open data, credit required",
    "credit": "© OpenStreetMap contributors, Protomaps",
    "publisher": "Protomaps", "link": "https://protomaps.com/",
    "adds": ["ops", "dark", "light", "neon"], "needs": [], "recommended": False, "ready": True,
}

_TERRAIN = {
    "group": "landscape", "kind": "terrain", "tiles": "webp", "tiles_also": ["png"], "method": "extract",
    "address": {"mapterhorn": "planet.pmtiles"}, "measured_on": "2026-12-03", "check": "header",
    "about": "Shaded mountains, contour lines and height colours. Land only: the sea floor is flat.",
    "licence": "Open data, credit required", "credit": TERRAIN_CREDIT,
    "publisher": "Mapterhorn", "link": "https://mapterhorn.com/attribution",
    "adds": ["terrain"], "needs": ["street"], "recommended": False, "ready": True,
}


def _street(maxzoom: int, name: str, about: str, sharp_words: str, size: int) -> dict:
    return {**_STREET, "id": f"world-z{maxzoom}", "name": name, "about": about,
            "sharp_to": maxzoom, "sharp_words": sharp_words, "maxzoom": maxzoom, "bytes": size,
            "address": dict(_STREET["address"]), "adds": list(_STREET["adds"]), "needs": []}


def _terrain(maxzoom: int, name: str, sharp_words: str, size: int, recommended: bool = False) -> dict:
    return {**_TERRAIN, "id": f"terrain-z{maxzoom}", "name": name, "sharp_to": maxzoom,
            "sharp_words": sharp_words, "maxzoom": maxzoom, "bytes": size, "recommended": recommended,
            "tiles_also": list(_TERRAIN["tiles_also"]), "address": dict(_TERRAIN["address"]),
            "adds": list(_TERRAIN["adds"]), "needs": list(_TERRAIN["needs"])}


# Sizes measured with `pmtiles extract --dry-run` on 3 December 2026 (decimal
# bytes); they grow slowly as OpenStreetMap grows. The tool measures again
# before every download.
ENTRIES = (
    _street(8, "Basic", "Countries, coastlines and big cities.", "country and region views",
            560_000_000),
    _street(10, "Standard", "Regions, large ports and airports.", "a region at a glance",
            3_800_000_000),
    _street(11, "Detailed", "Ports, airports, rivers and towns.", "a port or a town",
            8_120_000_000),
    _street(12, "Very detailed", "Town streets, harbour shapes and smaller airports.",
            "the streets of a town", 17_900_000_000),
    _street(13, "Street level", "Harbour basins, runways and main streets.", "a harbour basin",
            36_200_000_000),
    # Sizes from `pmtiles extract --dry-run` and the directory read of 1 and
    # 3 December 2026 (decimal bytes).
    _terrain(7, "Terrain, small", "continents and countries", 948_000_000),
    _terrain(8, "Terrain", "country and region views", 3_200_000_000, recommended=True),
    _terrain(9, "Terrain, sharp", "a region at a glance", 10_520_000_000),
)

BY_ID = {entry["id"]: entry for entry in ENTRIES}


def entry(entry_id: str) -> dict | None:
    """The catalogue entry with this id that may be offered, or None."""
    found = BY_ID.get(entry_id) if isinstance(entry_id, str) else None
    return found if found is not None and found["ready"] else None


def file_name(entry_id: str) -> str:
    """The file an entry is installed as, directly in packs/."""
    return f"{entry_id}.pmtiles"


def ready() -> list[dict]:
    """The entries offered, in the catalogue's order."""
    return [one for one in ENTRIES if one["ready"]]


def tiles_fit(entry_: dict, tiles: str) -> bool:
    """Whether a pack of this tile type can be this entry (a terrain pack may
    also hold PNG terrarium tiles: one cut by hand, or the tests' own)."""
    return tiles == entry_["tiles"] or tiles in entry_.get("tiles_also", ())
