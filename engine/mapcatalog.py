"""The Map library's catalogue (docs/ARCHITECTURE.md, "Map library").

Words, addresses and numbers only: no map data is ever in the repository.
The Settings panel's Download buttons and tools/get_pack.py both read this
file, so a button and a run by hand always agree. Standard library only:
the tool imports it without the engine's packages.

Round 1 offers the street map at five levels of detail, each cut from the
newest Protomaps world build. Round 2 adds the terrain map at three levels,
each cut from Mapterhorn's world file (docs/ARCHITECTURE.md, "Terrain").
The Sea group adds the seabed at two levels (GEBCO's grid of depths: only the
parts needed are downloaded, with ranges, so the download can pause and
resume; then converted on this PC by tools/make_seabed.py) and the Geology
group the tectonic plates (two small files, converted by
tools/make_plates.py): docs/ARCHITECTURE.md, "Seabed (Map library)" and
"Tectonic plates (Map library)". The Satellite group adds VersaTiles' world
file of satellite pictures at two levels: only the bytes of zoom 0 to 9 or
10 are downloaded, with ranges, so it can pause and resume; then copied tile
by tile into a map pack on this PC by tools/make_satellite.py
(docs/ARCHITECTURE.md, "Satellite (Map library)"). Atlas and Explorer were
taken off the plan by the owner on 9 December 2026.
"""

# Disk space that must stay free after a map lands: the rule of get_pack.py.
SPARE_BYTES = 5_000_000_000

# Protomaps publishes one dated world file a day; the list names them.
PROTOMAPS_BUILDS = "https://build-metadata.protomaps.dev/builds.json"
PROTOMAPS_HOST = "https://build.protomaps.com/"

# Mapterhorn's world file of heights: 355.6 GB, zoom 0 to 12, 512-pixel
# terrarium tiles in WebP. A terrain map is cut from it like a street map.
MAPTERHORN_FILE = "https://download.mapterhorn.com/planet.pmtiles"

# GEBCO's 2026 grid of the world's heights and depths (public domain), in the
# public copy on Source.coop: one Cloud Optimized GeoTIFF (BigTIFF, int16
# metres, 512 x 512 tiles packed with DEFLATE, nodata -32767, plate carree)
# of 86,400 x 43,200 cells (15 arc seconds) and six smaller copies of it, and
# beside it the grid's Type Identifier (TID) of the same size, int8, where 0
# is land. Asked on 9 December 2026 (HEAD and the first 256 kB of each): the
# grid 4,641,674,238 bytes, ETag "9b96f5d55a5387faa90a436b4150b4ba-886" (an
# upload in parts: not an MD5), Accept-Ranges: bytes; the TID 221,788,664
# bytes. Only the tiles of one level of each are downloaded, with ranges.
GEBCO_FILE = "https://data.source.coop/giswqs/gebco-bathymetry/gebco_2026/gebco_2026.tif"
GEBCO_TID_FILE = "https://data.source.coop/giswqs/gebco-bathymetry/gebco_2026_tid/gebco_2026_tid.tif"

# Peter Bird's plate model PB2002 as packaged by Hugo Ahlenius (Nordpil) on
# GitHub, Open Data Commons Attribution 1.0. Two files, pinned by SHA-256
# (fetched once on 9 December 2026 to measure them).
PLATES_BASE = "https://raw.githubusercontent.com/fraxen/tectonicplates/master/"
PLATES_FILES = (
    {"part": "plates", "url": PLATES_BASE + "GeoJSON/PB2002_plates.json", "bytes": 327_718,
     "sha256": "922918f970baf7e645821a4a728b945dbb5eeac1337d71d087fba021bcc79e21"},
    {"part": "steps", "url": PLATES_BASE + "original/PB2002_steps.csv", "bytes": 558_825,
     "sha256": "840dd47195723826ad5c918925edf66734e5227d776a6f027bcb02d28cb5865a"},
)

# VersaTiles' world file of satellite pictures ("Satellite Imagery (Alpha)"):
# a VersaTiles version 2 file, 512-pixel WebP tiles (no extra packing), zoom
# 0 to 19, made from the Sentinel-2 Global Mosaic (CC BY 4.0) and NASA's Blue
# Marble (public domain), with aerial photos of some countries at the closest
# zooms (nearly all left out: the maps stop at zoom 10). Asked on 10 December 2026
# with a few small Range reads: 1,716,911,593,666 bytes, the ETag below (an
# upload in parts: not an MD5), Accept-Ranges: bytes, no Last-Modified. The
# blocks of zoom 0 to 10 lie in one run of bytes from byte 493, in zoom
# order (zoom 0 to 9 end at byte 2,849,621,415; zoom 10 at 9,120,113,287); the
# open sea has tiles only to zoom 8. Only download.versatiles.org is ever
# asked (its tile server's robots rules forbid robots). A download whose ETag
# is not this one is not refused (VersaTiles rebuilds the file now and then),
# but one that grew by more than SATELLITE_GROW_LIMIT is (tools/get_pack.py).
VERSATILES_FILE = "https://download.versatiles.org/satellite-raster/satellite-raster.versatiles"
VERSATILES_ETAG = '"ca9ae31dbd7b37478abf8b848449a580-344"'
VERSATILES_BYTES = 1_716_911_593_666
SATELLITE_GROW_LIMIT = 1.25

# The hosts an entry's address or link may name.
HOSTS = ("build-metadata.protomaps.dev", "build.protomaps.com", "protomaps.com",
         "download.mapterhorn.com", "mapterhorn.com", "data.source.coop", "www.gebco.net",
         "raw.githubusercontent.com", "github.com", "download.versatiles.org", "versatiles.org")

GROUPS = {"street": "Street map", "satellite": "Satellite", "landscape": "Landscape", "sea": "Sea",
          "geology": "Geology"}

# What the credits say of a terrain map, word for word (the page holds the
# same words). Mapterhorn names no single licence: its sources are all open,
# attribution or public domain, listed at its attribution page.
TERRAIN_CREDIT = "© Mapterhorn, Copernicus"
TERRAIN_CREDIT_DETAIL = (
    "Terrain data: various open-data sources, see mapterhorn.com/attribution. "
    "Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
    "2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.")

# What the credits say of the seabed, word for word (the page holds the same
# words). GEBCO's grid is public domain; its terms ask for this credit, and
# that nothing suggests GEBCO endorses the app. Depths are for looking at.
SEABED_CREDIT = "GEBCO Compilation Group (2026)"
SEABED_CREDIT_DETAIL = (
    "Sea floor: GEBCO Compilation Group (2026) GEBCO_2026 Grid (doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). "
    "Not for navigation.")
NOT_FOR_NAVIGATION = "Depths are for looking, not for navigation."

# What the credits say of the tectonic plates, word for word.
PLATES_CREDIT = "Bird (2003); Hugo Ahlenius, Nordpil and Peter Bird"
PLATES_CREDIT_DETAIL = "Plate boundaries: Bird (2003), data by Hugo Ahlenius, Nordpil and Peter Bird, ODC-By 1.0"

# What the credits say of the satellite pictures, word for word (the page
# holds the same words; the pack's own metadata carries the long line).
# VersaTiles lists the sources and their licences at versatiles.org/sources;
# Copernicus asks for "Contains modified Copernicus Sentinel data", NASA for
# "NASA Earth Observatory".
SATELLITE_CREDIT = "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory"
SATELLITE_CREDIT_DETAIL = (
    "Imagery: VersaTiles (versatiles.org/sources) · Contains modified Copernicus Sentinel data "
    "(Sentinel-2 Global Mosaic, CC BY 4.0) · NASA Earth Observatory (Blue Marble)")

_STREET = {
    "group": "street", "kind": "basemap", "tiles": "vector", "method": "extract",
    "address": {"protomaps": "newest"}, "measured_on": "2026-12-03", "check": "header",
    "licence": "Open data, credit required",
    "credit": "© OpenStreetMap contributors, Protomaps",
    "publisher": "Protomaps", "link": "https://protomaps.com/",
    "adds": ["ops"], "needs": [], "recommended": False, "ready": True,
}

_TERRAIN = {
    "group": "landscape", "kind": "terrain", "tiles": "webp", "tiles_also": ["png"], "method": "extract",
    "address": {"mapterhorn": "planet.pmtiles"}, "measured_on": "2026-12-03", "check": "header",
    "about": "Shaded mountains, contour lines and height colours. Land only: the sea floor is flat.",
    "licence": "Open data, credit required", "credit": TERRAIN_CREDIT,
    "publisher": "Mapterhorn", "link": "https://mapterhorn.com/attribution",
    "adds": ["terrain"], "needs": ["street"], "recommended": False, "ready": True,
}


# The seabed: only the tiles of one level of GEBCO's grid and of its TID are
# downloaded, in long runs of ranges ("ranges+convert"), so it can pause and
# resume; then converted on this PC into terrarium WebP tiles of depths (the
# land 0 m). `level` is the level of the grid read (0: the full 15 arc
# seconds; 1: 30 arc seconds, enough for zoom 6). `bytes` is the download,
# measured from the two files' tile tables on 9 December 2026 (the first
# 256 kB of each, twice, and every tile of that level); `kept_bytes` what
# stays once converted and `work_bytes` the most the disk holds at once (the
# download, the tiles and the pack, while the pack is written): both estimates
# (plus or minus 30 %) from real tiles of the grid, encoded as the converter
# does. The free-space rule counts `work_bytes`.
_SEABED = {
    "group": "sea", "kind": "seabed", "tiles": "webp", "tiles_also": ["png"], "method": "ranges+convert",
    "address": {"grid": GEBCO_FILE, "mask": GEBCO_TID_FILE}, "measured_on": "2026-12-09", "check": "etag",
    "licence": "Public domain, credit asked", "credit": SEABED_CREDIT,
    "publisher": "GEBCO", "link": "https://www.gebco.net/",
    "adds": ["seabed"], "needs": ["street"], "recommended": False, "ready": True,
}

# The satellite: only the blocks of zoom 0 to `maxzoom` of VersaTiles' file are
# downloaded, in long runs of ranges ("ranges+convert": the file's header, its
# block index, then the blocks), so it can pause and resume; then its tiles
# are copied unchanged, in the order of a PMTiles file, into the map pack.
# `bytes` is the download, measured from the file's block index on 10
# December 2026 (the 66-byte header, the 33,103-byte block index and the
# blocks); `kept_bytes` the pack (the different pictures and their directory:
# an estimate, plus or minus 1 MB); `work_bytes` the most the disk holds at
# once (the download and the pack, before the download is deleted): exactly
# twice the download, the rule the tool keeps too. The free-space rule counts
# `work_bytes`. A pack may also hold PNG tiles: only the tests' own do.
_SATELLITE = {
    "group": "satellite", "kind": "satellite", "tiles": "webp", "tiles_also": ["png"],
    "method": "ranges+convert", "address": {"imagery": VERSATILES_FILE}, "etags": {"imagery": VERSATILES_ETAG},
    "measured_on": "2026-12-10", "check": "etag",
    "licence": "Open data (CC BY 4.0 and public domain), credit required", "credit": SATELLITE_CREDIT,
    "publisher": "VersaTiles", "link": "https://versatiles.org/sources/",
    "adds": ["satellite"], "needs": ["street"], "recommended": False, "ready": True,
}
ABOUT_9 = ("Photos of the whole earth from space, sharp to zoom 9. Zoomed in to a region, they fade into the "
           "street map. Downloaded once in parts that can pause, then kept on this PC.")
ABOUT_10 = ("Photos of the whole earth from space, sharp to zoom 10. Zoomed in to a city, they fade into the "
            "street map. Downloaded once in parts that can pause, then kept on this PC.")

# The tectonic plates: two small files, checked by SHA-256 and turned on this
# PC into one GeoJSON file of boundary lines by kind and the plates' names.
PLATES = {
    "id": "plates-pb2002", "group": "geology", "kind": "plates", "tiles": "geojson", "ext": "geojson",
    "method": "files+convert", "address": {"files": [dict(one) for one in PLATES_FILES]},
    "measured_on": "2026-12-09", "check": "sha256", "name": "Tectonic plates",
    "about": ("Where the earth's plates meet: spreading ridges, trenches and transform faults, and the plates' "
              "names. Drawn over any look with the Tectonic plates switch (Settings, Display)."),
    "sharp_to": 6, "sharp_words": "points about 45 km apart along the boundaries",
    "maxzoom": 0, "bytes": sum(one["bytes"] for one in PLATES_FILES),
    "licence": "Open data (ODC-By 1.0), credit required", "credit": PLATES_CREDIT,
    "publisher": "Nordpil", "link": "https://github.com/fraxen/tectonicplates",
    "adds": ["plates"], "needs": [], "recommended": False, "ready": True,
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


def _seabed(maxzoom: int, level: int, name: str, sharp_words: str, kept: str, size: int, kept_bytes: int,
            work_bytes: int, recommended: bool = False) -> dict:
    about = ("The sea floor: depth colours, shading and depth contours, under the land of the Terrain or street "
             f"map. Only the parts needed are downloaded, then converted on this PC; it keeps about {kept}.")
    return {**_SEABED, "id": f"seabed-z{maxzoom}", "name": name, "about": about, "sharp_to": maxzoom,
            "sharp_words": sharp_words, "maxzoom": maxzoom, "level": level, "bytes": size,
            "kept_bytes": kept_bytes, "work_bytes": work_bytes, "recommended": recommended,
            "tiles_also": list(_SEABED["tiles_also"]), "address": dict(_SEABED["address"]),
            "adds": list(_SEABED["adds"]), "needs": list(_SEABED["needs"])}


def _satellite(maxzoom: int, name: str, sharp_words: str, about: str, size: int, kept_bytes: int,
               work_bytes: int, recommended: bool = False) -> dict:
    return {**_SATELLITE, "id": f"satellite-z{maxzoom}", "name": name, "about": about, "sharp_to": maxzoom,
            "sharp_words": sharp_words, "maxzoom": maxzoom, "bytes": size, "kept_bytes": kept_bytes,
            "work_bytes": work_bytes, "recommended": recommended,
            "tiles_also": list(_SATELLITE["tiles_also"]), "address": dict(_SATELLITE["address"]),
            "etags": dict(_SATELLITE["etags"]), "adds": list(_SATELLITE["adds"]),
            "needs": list(_SATELLITE["needs"])}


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
    # Downloads measured from VersaTiles' block index on 10 December 2026: the
    # header (66 bytes), the block index (33,103 bytes) and the blocks of zoom
    # 0 to 9 (2,849,620,922 bytes) or 0 to 10 (9,120,112,794 bytes). The room
    # needed while it is made is twice the download (the download and the pack).
    _satellite(9, "Satellite, small", "countries and regions", ABOUT_9, 2_849_654_091, 2_849_300_000,
               5_699_308_182),
    _satellite(10, "Satellite", "a region or a large city", ABOUT_10, 9_120_145_963, 9_119_200_000,
               18_240_291_926, recommended=True),
    # Sizes from `pmtiles extract --dry-run` and the directory read of 1 and
    # 3 December 2026 (decimal bytes).
    _terrain(7, "Terrain, small", "continents and countries", 948_000_000),
    _terrain(8, "Terrain", "country and region views", 3_200_000_000, recommended=True),
    _terrain(9, "Terrain, sharp", "a region at a glance", 10_520_000_000),
    # Downloads measured from GEBCO's tile tables on 9 December 2026: the
    # first 256 kB of both files, then every tile of the level read (level 1,
    # 30 arc seconds, for zoom 6; level 0, 15 arc seconds, for zoom 7).
    _seabed(6, 1, "Seabed, small", "ocean and sea views", "480 MB", 1_062_830_481, 500_000_000,
            2_400_000_000),
    _seabed(7, 0, "Seabed", "a sea or a coast at a glance", "1.5 GB", 3_370_531_294, 1_600_000_000,
            7_600_000_000, recommended=True),
    PLATES,
)

BY_ID = {entry["id"]: entry for entry in ENTRIES}


def entry(entry_id: str) -> dict | None:
    """The catalogue entry with this id that may be offered, or None."""
    found = BY_ID.get(entry_id) if isinstance(entry_id, str) else None
    return found if found is not None and found["ready"] else None


def file_name(entry_id: str) -> str:
    """The file an entry is installed as, directly in packs/ (a PMTiles pack; the plates: a GeoJSON file)."""
    found = BY_ID.get(entry_id) if isinstance(entry_id, str) else None
    return f"{entry_id}.{found.get('ext', 'pmtiles') if found else 'pmtiles'}"


def can_resume(entry_: dict) -> bool:
    """A map downloaded in ranges of its own (the seabed, the satellite): it can pause and resume. A cut cannot."""
    return entry_["method"] == "ranges+convert"


def download_name(entry_id: str) -> str:
    """What a resumable download has fetched so far, kept over a pause and a restart."""
    return f"{entry_id}.source.part"


def download_note_name(entry_id: str) -> str:
    """Beside the download: the files' addresses and ETags, the ranges asked for and the bytes so far."""
    return f"{entry_id}.download.json"


def part_names(entry_: dict) -> list[str]:
    """Every .part a download of the entry writes in packs/ that a stop leaves of no use: the map's own and,
    of a map made from a few files (the plates), each file's (<id>.<part>.part)."""
    files = entry_.get("address", {}).get("files", [])
    return [file_name(entry_["id"]) + ".part", *(f"{entry_['id']}.{one['part']}.part" for one in files)]


def _whole(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def note_usable(note) -> bool:
    """Whether a resumable download's note (<id>.download.json, read) holds all Resume needs: the id and
    level, the files' addresses, the ranges and the size they add up to. One rule for the tool (Resume) and
    the engine (the Resume button)."""
    if not isinstance(note, dict) or not isinstance(note.get("id"), str) or not _whole(note.get("level")):
        return False
    files, segments, size = note.get("files"), note.get("segments"), note.get("size")
    if not isinstance(files, dict) or not files or not _whole(size) or size <= 0:
        return False
    if not all(isinstance(one, dict) and isinstance(one.get("url"), str) and _whole(one.get("size"))
               for one in files.values()):
        return False
    if not isinstance(segments, list) or not segments:
        return False
    total = 0
    for one in segments:
        if (not isinstance(one, list) or len(one) != 3 or one[0] not in files or not _whole(one[1])
                or not _whole(one[2]) or one[2] <= one[1]):
            return False
        total += one[2] - one[1]
    return total == size


def note_fits(note, entry_: dict) -> bool:
    """A usable note of this entry's download (its id and level, and the files of its address)."""
    return (note_usable(note) and note["id"] == entry_["id"] and note["level"] == entry_.get("level", 0)
            and set(note["files"]) == set(entry_.get("address", {})))


def room_needed(entry_: dict) -> int:
    """The most the download takes on the disk at once (a converted map: its download, its tiles and the
    pack)."""
    return int(entry_.get("work_bytes", entry_["bytes"]))


def ready() -> list[dict]:
    """The entries offered, in the catalogue's order."""
    return [one for one in ENTRIES if one["ready"]]


def tiles_fit(entry_: dict, tiles: str) -> bool:
    """Whether a pack of this tile type can be this entry (a terrain pack may
    also hold PNG terrarium tiles: one cut by hand, or the tests' own)."""
    return tiles == entry_["tiles"] or tiles in entry_.get("tiles_also", ())
