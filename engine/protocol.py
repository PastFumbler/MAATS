"""Wire constants shared with the window. Mirror of window/src/protocol.ts:
change both together. See docs/ARCHITECTURE.md, "Websocket messages"."""

import re

PROTOCOL_VERSION = 1

KIND_SHIP = 0
KIND_PLANE = 1

# Positions of the fields inside an ITEM array.
I_ID, I_KIND, I_LAT, I_LON, I_SPEED, I_COURSE, I_TS = 0, 1, 2, 3, 4, 5, 6
I_HEADING, I_CLS, I_NAME, I_SIZE, I_ALT = 7, 8, 9, 10, 11   # (alt: planes only, and null if not sent)
ITEM_LENGTH = 12                # the twelve fields every ITEM starts with (the facts follow)
# A ship's ITEM carries four facts more, for the ship filter (docs/ARCHITECTURE.md,
# "Ship filters", "The facts"): flag (country name or null), AIS type number
# (0 = not reported), AIS class ("A", "B" or null), registry (text or null).
I_FLAG, I_TYPE, I_AIS_CLASS, I_REGISTRY = 12, 13, 14, 15
SHIP_ITEM_LENGTH = 16
SHIP_FACTS_EMPTY = (None, 0, None, None)     # positions 12 to 15 when nothing is known
# A plane's ITEM carries four facts more too, for the plane filter (docs/ARCHITECTURE.md,
# "Plane filters", "The facts"): airline designator (from the callsign), ICAO type code,
# country of the radio address, kind (one of PLANE_KINDS); null when not known.
I_AIRLINE, I_TYPE_CODE, I_COUNTRY, I_PLANE_KIND = 12, 13, 14, 15
# And one more, appended last on 5 December 2026: what the map draws the plane as, one of
# PLANE_SHAPES or null when nothing is known (docs/ARCHITECTURE.md, "Plane shapes"). A window
# older than that ignores it; a newer one draws the generic plane for an ITEM without it.
I_PLANE_SHAPE = 16
PLANE_ITEM_LENGTH = 17
PLANE_FACTS_EMPTY = (None, None, None, None, None)     # positions 12 to 16
PLANE_SHAPES = ("jet4", "widebody", "jet2", "rearjet", "turboprop2", "turboprop4", "prop1", "twinprop",
                "helicopter", "fighter", "glider", "balloon", "drone")

SHIP_CLASSES = ("Other", "Cargo", "Tanker", "Passenger", "Fishing", "Tug or service",
                "Pleasure", "High-speed")
PLANE_CLASSES = ("Other", "Airliner", "Light aircraft", "Helicopter", "Military",
                 "Business jet")

# How long a position is carried forward along its course, in seconds.
CARRY_SECONDS = {KIND_SHIP: 180, KIND_PLANE: 60}

# The switches of POST /api/layers. All off at start.
# "temperature" and "rain" are the weather maps (docs/ARCHITECTURE.md, "Weather maps"); "wind" the moving
# wind lines over them and "radar" the rain radar (round W2, the same section).
# "hazards" is the natural hazards (docs/ARCHITECTURE.md, "Natural hazards"); "ports" and "airports"
# their names and marks from the place lists ("Ports and airports on the map").
# "advisories" is the government travel advice and its panel (docs/ARCHITECTURE.md, "Travel advice").
# "clouds", "fires", "ash" and "aurora" are the From satellites layers (docs/ARCHITECTURE.md, "From satellites").
LAYERS = ("ships", "planes", "cameras", "weather", "news", "markets", "races", "hazards", "temperature", "rain",
          "wind", "radar", "ports", "airports", "advisories", "clouds", "fires", "ash", "aurora")

# Favourites (docs/ARCHITECTURE.md, "Favourites (part 1)"): how a favourite stands in GET /api/favourites
# ("live": received now; "away": its layer on, not received now; "off": its layer off; "hidden": a plane hidden at
# its owner's request, with no time and no place; "none": nothing recorded yet), and the most there can be
# (engine/favourites/store.py keeps the caps). The message {"t": "favourites", "rev", "starred": [ids]} carries
# no positions.
FAV_STATES = ("live", "away", "off", "hidden", "none")
FAVOURITES_MOST = 200

# Every camera is sent from this zoom on.
CAMERA_MIN_ZOOM = 9
# Nothing about cameras is sent while the map is zoomed out further than this.
# Between the two, only the cameras of a source whose own min_zoom allows it:
# the hand-picked YouTube streams at ports and airports (about 35 markers).
CAMERA_FIRST_ZOOM = 5
CAMERA_MODES = ("image", "hls", "youtube", "link")
CAMERA_KINDS = ("road", "city", "port", "airport", "weather", "other")

# cameras_on: opt-in camera sources the user switched on (Spain DGT is one).
# cameras_off: camera sources that are on by default and the user switched off.
# news_off: news sources switched off. EIA's article feed and GDACS start off (their
# robots files ask programs to stay away); every other news source starts on, except
# the opt-in ones (their terms allow personal use only, or the host refuses the app:
# `OPT_IN_IDS` in engine/news/sources/__init__.py).
# news_on: opt-in news sources the user switched on (docs/ARCHITECTURE.md, "News").
# news_alerts: flash a banner when serious news arrives (docs/ARCHITECTURE.md, "Alerts").
# ship_filter: which ships the map shows ({} = every ship; see "The setting ship_filter").
# plane_filter: which planes the map shows ({} = every plane; see "Plane filters").
# news_topics_off: the news topics the user unticked ([] = all ticked; see "News on the map:
# what shows when, topics, read pins"). The window filters with it; the engine only keeps it.
# (AMENDED, 16 December 2026: GET /api/news/busiest and /api/news/busiest/<key> count only what it
# lets through, with the list's rule.)
# chart: reserved for sea charts later; nothing reads it today and the panel
# does not show it. ("sound" was removed on 3 December 2026: nothing read it.)
# terrain_contours, terrain_tints: the Terrain look's two switches, Contour
# lines and Height colours (docs/ARCHITECTURE.md, "Terrain").
# terrain_seabed: "Sea floor in Terrain", the seabed drawn beneath the Terrain
# look's land while a seabed map is installed; seabed_contours: the Seabed
# look's depth contours (docs/ARCHITECTURE.md, "Seabed (Map library)"). Both
# true or false, on at first; only the page reads them.
# plates: the Tectonic plates switch (Settings, Display, or the key E): the
# plate boundaries and names over every look while the plates are installed
# ("Tectonic plates (Map library)"). True or false only; off at first.
# wxmap_opacity: the weather maps' opacity in percent, 20 to 100 ("Weather maps").
# check_updates: ask GitHub once a day whether a newer version is published
# (docs/ARCHITECTURE.md, "Installing", "Knowing about updates").
# tour_seen: the first-open tour was finished or skipped; it then opens by itself no
# more (docs/ARCHITECTURE.md, "The first-open tour"). True or false only.
# projection: the flat map ("mercator") or the earth as a ball ("globe";
# docs/ARCHITECTURE.md, "Globe"). Only the page reads it.
# daynight: the Day and night switch, the night side shaded with city lights
# (docs/ARCHITECTURE.md, "Day and night"). True or false only; only the page reads it.
# globe_spin: the old Spin switch (docs/ARCHITECTURE.md, "Sky and spin"). True or false only.
# Kept so that settings files that have it still load; the page no longer reads it (a fling sets the
# globe turning, with no switch).
# countries: the Countries switch (Settings, Display, or the key Y): every country's outline on the
# map, the one under the pointer lit up, the one clicked chosen (docs/ARCHITECTURE.md, "Countries").
# True or false only; off at first; only the page reads it.
# hazards_on: the Hazards layer was on when last switched: the page switches it on again
# at start (remembered, as Ports and Airports are; docs/ARCHITECTURE.md, "Natural hazards").
# hazards_off: the hazard sources the user switched off ([] = all on, but the opt-in ones).
# hazards_opt_in: the opt-in hazard sources the user switched on ([] = none). WHO's Disease Outbreak
# News is one: its terms allow extracts for private study only, so it starts off (`OPT_IN_IDS` in
# engine/hazards/__init__.py; docs/ARCHITECTURE.md, "Disease outbreaks").
# hazard_filter: which hazards the map shows and flashes ({} = every one; see "Hazard filters").
# The window filters with it; the engine only keeps it.
# outbreak_sort: how the Outbreaks list sorts its notices: "newest" (the default) or "level" (each agency's own
# level, the highest first; docs/ARCHITECTURE.md, "Disease outbreaks"). Only the page reads it.
# ports_on, airports_on: the Ports and the Airports layer were on when last switched: the page switches
# them on again at start, as Hazards (docs/ARCHITECTURE.md, "Ports and airports on the map").
# advisories_on: the Travel advice layer (its panel, the key V) was on when last switched: the page
# switches it on again at start, as Hazards (docs/ARCHITECTURE.md, "Travel advice").
# advisory_view: how the Travel advice panel sorts and filters its rows ({} = by name, every row; see
# "Travel advice", "The setting advisory_view"). Only the page reads it; the engine only keeps it.
# advisories_tint_on: "Map colours" (the Travel advice panel, Settings, Display): the countries on the map
# are tinted by their government travel advice (docs/ARCHITECTURE.md, "On the map and the country card").
# Off at first. True or false only; only the page reads it.
# advisories_tint_off: the governments left out of the map colours ([] = all three; at least one always
# stays). A list of ids from ADVISORY_GOVS, each once. Only the page reads it; the engine only keeps it.
# youtube_note_ok: the user agreed to the one-time note on YouTube's player (its privacy and its
# Terms) by pressing its Play; it is not shown again before a stream ("The note before the first
# stream"). True or false only; only the page reads it.
# tldr_on: "TL;DR in news items" (Settings, News): opening an allowed official notice shows a short
# TL;DR (docs/ARCHITECTURE.md, "TL;DR in a news item"). True or false only; on at first.
# tldr_ai: "Use a local AI (Ollama) when it is running": the TL;DR is written by Ollama on this PC
# (loopback only); off, or when Ollama is not there, it is the notice's opening lines. On at first.
# tldr_model: the Ollama model of the TL;DR: "" = Automatic (the smallest installed model of a few
# general families; never a model with another name), else a model name the user chose.
# briefing_mode: the World briefing's text (Settings, News): "written" = written by the local AI, every
# sentence checked against its facts; "facts" = the facts only, put in order (docs/ARCHITECTURE.md,
# "World briefing (part 2)"). The model is tldr_model's.
# briefing_daily: "Make one each day at": "" = off, else "HH:MM" on the PC's clock (00:00 to 23:59).
# clouds_on, fires_on, ash_on, aurora_on: the From satellites layers were on when last switched: the page
# switches them on again at start, as Hazards (docs/ARCHITECTURE.md, "From satellites"). aurora_radio: the
# Aurora layer's option "Where long-range radio fades" (D-RAP). All off at first; true or false only.
# areas_on_map: "Show my areas on the map" (News tab, Watched areas): the outlines of the watched areas are
# drawn while News is on. True or false only; on at first. Only the page reads it.
# area_summaries_on_open: "Write area summaries when the app opens" (Settings, News): one summary per watched area
# with new items, once per app start, one after another, only while plugged in (docs/ARCHITECTURE.md, "Watched
# areas (part 2)"). True or false only; off at first.
# busy_on_map: "Show the busiest places on the map" (Settings, News): soft rings at the ten places with the most
# stories of the last 24 hours, while News is on (docs/ARCHITECTURE.md, "Busy places on the map"). True or false
# only; on at first. Only the page reads it.
# whats_new_seen: the newest version whose What's new notes were shown ("X.Y.Z"; docs/ARCHITECTURE.md,
# "What's new"). NOT in DEFAULT_SETTINGS: absent until it is first saved, so that its absence says "never
# saved" (the engine then works out a value once, engine/whatsnew.py resolve_seen). Accepted by config.py.
DEFAULT_SETTINGS = {"map_style": "ops", "chart": "none", "units": "metric",
                    "cameras_on": [], "cameras_off": [], "news_off": ["eia", "gdacs"], "news_on": [],
                    "news_alerts": True, "ship_filter": {}, "plane_filter": {}, "news_topics_off": [],
                    "terrain_contours": True, "terrain_tints": True, "terrain_seabed": True,
                    "seabed_contours": True, "plates": False, "wxmap_opacity": 60, "check_updates": True,
                    "tour_seen": False, "projection": "mercator", "daynight": False, "globe_spin": False,
                    "countries": False, "hazards_on": False, "hazards_off": [], "hazards_opt_in": [],
                    "hazard_filter": {},
                    "outbreak_sort": "newest",
                    "ports_on": False, "airports_on": False, "youtube_note_ok": False,
                    "advisories_on": False, "advisory_view": {},
                    "advisories_tint_on": False, "advisories_tint_off": [],
                    "tldr_on": True, "tldr_ai": True, "tldr_model": "",
                    "briefing_mode": "written", "briefing_daily": "",
                    "clouds_on": False, "fires_on": False, "ash_on": False, "aurora_on": False,
                    "aurora_radio": False,
                    # Maps from your server (docs/ARCHITECTURE.md, "Maps from your server"): the switch and the
                    # map cache's size in MB. The server's map pass itself is a key (keys.json), never a setting.
                    "map_server_on": True, "map_cache_mb": 2048,
                    "areas_on_map": True, "area_summaries_on_open": False, "busy_on_map": True}
# The map cache's sizes to choose from, in MB (2 GB by default, or 1 GB).
MAP_CACHE_CHOICES = (1024, 2048)
# The states of the link to the user's server (engine/serverlink.py; GET /api/server "state").
SERVER_STATES = ("off", "checking", "online", "refused", "unreachable", "limited", "old")
# "satellite", "terrain" and "seabed" are accepted whatever is installed: the
# page falls back to "ops" while their map is not there. "dark", "light" and
# "neon" were taken out in 0.3.26: a settings.json still naming one loads as
# "ops" (config.py drops a value it does not accept), and the next save
# writes "ops".
MAP_STYLES = ("ops", "satellite", "terrain", "seabed")
# The two ways the map is drawn (the setting `projection`).
PROJECTIONS = ("mercator", "globe")


def projection_problem(value) -> str | None:
    """Why `value` cannot be the setting `projection`, or None if it can."""
    return None if isinstance(value, str) and value in PROJECTIONS else "projection must be mercator or globe"

# ------------------------------------------------------------- ship filter
# docs/ARCHITECTURE.md, "Ship filters". The ten type groups in the panel's
# order: (id, words, AIS type numbers). Every number 0 to 99 is in exactly one.
SHIP_TYPE_GROUPS = (
    ("cargo", "Cargo", tuple(range(70, 80))),
    ("tanker", "Tanker", tuple(range(80, 90))),
    ("passenger", "Passenger", tuple(range(60, 70))),
    ("fishing", "Fishing", (30,)),
    ("tug", "Tug or service", (31, 32, 33, 34, 50, 51, 52, 53, 54, 56, 57, 58, 59)),
    ("pleasure", "Pleasure", (36, 37)),
    ("highspeed", "High-speed", tuple(range(40, 50))),
    ("military", "Military or law enforcement", (35, 55)),
    ("other", "Other", tuple(range(1, 30)) + (38, 39) + tuple(range(90, 100))),
    ("none", "Not reported", (0,)),
)
NO_TYPE_WORDS = "Number not in the AIS list"     # the detailed row of 1 to 19, 38 and 39

SHIP_FILTER_KEYS = ("flag", "type", "registry", "class")
SHIP_FILTER_MOST = 400          # entries in one list, at most
SHIP_FILTER_TEXT_MOST = 80      # characters of one flag or registry, at most


def ship_types() -> list[dict]:
    """The type tree of GET /api/state (`ship_types`): each group with its
    detailed types, one per different wording of the AIS number, in the order
    of their lowest number. The wordings live in engine/sources/ais.py only."""
    from .sources import ais          # here, not above: the sources import this module
    tree = []
    for group_id, words, numbers in SHIP_TYPE_GROUPS:
        kinds: dict[str, list[int]] = {}
        for number in sorted(numbers):
            if number == 0:
                label = "Not reported"
            else:
                label = ais.ship_type_text(number) or NO_TYPE_WORDS
            kinds.setdefault(label, []).append(number)
        tree.append({"id": group_id, "label": words,
                     "kinds": [{"label": label, "numbers": found} for label, found in kinds.items()]})
    return tree


def _filter_entry_problem(key: str, entry) -> str | None:
    if key in ("flag", "registry"):
        if entry is None or (isinstance(entry, str) and 1 <= len(entry) <= SHIP_FILTER_TEXT_MOST):
            return None
        return f"ship_filter.{key}: each entry must be null or a text of 1 to {SHIP_FILTER_TEXT_MOST} characters"
    if key == "type":
        if isinstance(entry, int) and not isinstance(entry, bool) and 0 <= entry <= 99:
            return None
        return "ship_filter.type: each entry must be a whole number from 0 to 99"
    if entry in ("A", "B") or entry is None:
        return None
    return 'ship_filter.class: each entry must be "A", "B" or null'


def ship_filter_problem(value) -> str | None:
    """Why a `ship_filter` setting cannot be accepted, or None if it can.
    Shape: {"flag"|"type"|"registry"|"class": {"only": [...]} or {"except": [...]}}."""
    if not isinstance(value, dict):
        return "ship_filter must be an object"
    for key, choice in value.items():
        if key not in SHIP_FILTER_KEYS:
            return f"ship_filter: unknown choice {str(key)[:40]!r} (flag, type, registry or class)"
        if not isinstance(choice, dict) or len(choice) != 1 or next(iter(choice)) not in ("only", "except"):
            return f'ship_filter.{key} must be {{"only": [...]}} or {{"except": [...]}}'
        entries = next(iter(choice.values()))
        if not isinstance(entries, list):
            return f"ship_filter.{key} must hold a list"
        if len(entries) > SHIP_FILTER_MOST:
            return f"ship_filter.{key} lists more than {SHIP_FILTER_MOST} entries"
        for entry in entries:
            problem = _filter_entry_problem(key, entry)
            if problem:
                return problem
        if len(set(entries)) != len(entries):
            return f"ship_filter.{key} lists an entry twice"
    return None


# ------------------------------------------------------------- plane filter
# docs/ARCHITECTURE.md, "Plane filters". The kinds a plane can be (ITEM position
# 15) and the type families (the "Type" choice's groups), in the panel's order.
PLANE_KINDS = ("airliner", "cargo", "business", "light", "helicopter", "military", "glider", "other")
PLANE_FAMILIES = (
    ("narrow", "Airliners, narrow-body"),
    ("wide", "Airliners, wide-body"),
    ("regional", "Regional airliners"),
    ("business", "Business jets"),
    ("light", "Light aircraft"),
    ("helicopter", "Helicopters"),
    ("military", "Military"),
    ("gliders", "Gliders and balloons"),
    ("other", "Other types"),           # a type code that is not in engine/data/plane_types.txt
    ("none", "Not reported"),           # no type code at all
)
# The altitude bands of the "Altitude" choice: the window works them out from
# position 11 (0 on the ground; null not known).
ALTITUDE_BANDS = ("ground", "low", "mid", "high")
PLANE_FILTER_KEYS = ("airline", "type", "country", "kind", "altitude")
PLANE_FILTER_MOST = 1000        # entries in one list, at most (the type table alone has about 400 codes)
_AIRLINE_CODE = re.compile(r"[A-Z]{3}")
_TYPE_CODE = re.compile(r"[A-Z0-9]{2,4}")


def plane_types() -> list[dict]:
    """The family tree of GET /api/state (`plane_types`): each family with the
    ICAO type codes of engine/data/plane_types.txt in it, in the table's order.
    "other" holds no code (the window puts there every code it meets that is in
    no family); "none" holds null, "type not reported"."""
    from .sources import planefacts   # here, not above: the sources import this module
    codes: dict[str, list] = {family: [] for family, _ in PLANE_FAMILIES}
    for code, family in planefacts.TYPE_FAMILIES.items():
        codes[family].append(code)
    codes["none"] = [None]
    return [{"id": family, "label": words, "codes": codes[family]} for family, words in PLANE_FAMILIES]


def _plane_entry_problem(key: str, entry) -> str | None:
    if key == "airline":
        if entry is None or (isinstance(entry, str) and _AIRLINE_CODE.fullmatch(entry)):
            return None
        return "plane_filter.airline: each entry must be null or three capital letters"
    if key == "type":
        if entry is None or (isinstance(entry, str) and _TYPE_CODE.fullmatch(entry)):
            return None
        return "plane_filter.type: each entry must be null or a type code of 2 to 4 capital letters or digits"
    if key == "country":
        if entry is None or (isinstance(entry, str) and 1 <= len(entry) <= SHIP_FILTER_TEXT_MOST):
            return None
        return f"plane_filter.country: each entry must be null or a text of 1 to {SHIP_FILTER_TEXT_MOST} characters"
    if key == "kind":
        if entry is None or entry in PLANE_KINDS:
            return None
        return f"plane_filter.kind: each entry must be null or one of {', '.join(PLANE_KINDS)}"
    if entry is None or entry in ALTITUDE_BANDS:
        return None
    return f"plane_filter.altitude: each entry must be null or one of {', '.join(ALTITUDE_BANDS)}"


def plane_filter_problem(value) -> str | None:
    """Why a `plane_filter` setting cannot be accepted, or None if it can. Shape:
    {"airline"|"type"|"country"|"kind"|"altitude": {"only": [...]} or {"except": [...]}}."""
    if not isinstance(value, dict):
        return "plane_filter must be an object"
    for key, choice in value.items():
        if key not in PLANE_FILTER_KEYS:
            return f"plane_filter: unknown choice {str(key)[:40]!r} (airline, type, country, kind or altitude)"
        if not isinstance(choice, dict) or len(choice) != 1 or next(iter(choice)) not in ("only", "except"):
            return f'plane_filter.{key} must be {{"only": [...]}} or {{"except": [...]}}'
        entries = next(iter(choice.values()))
        if not isinstance(entries, list):
            return f"plane_filter.{key} must hold a list"
        if len(entries) > PLANE_FILTER_MOST:
            return f"plane_filter.{key} lists more than {PLANE_FILTER_MOST} entries"
        for entry in entries:
            problem = _plane_entry_problem(key, entry)
            if problem:
                return problem
        if len(set(entries)) != len(entries):
            return f"plane_filter.{key} lists an entry twice"
    return None


def news_topics_problem(value) -> str | None:
    """Why a `news_topics_off` setting cannot be accepted, or None if it can:
    a list of the news topic ids the user unticked, each one of the fixed
    tags (engine/news/model.py, TAGS), none twice."""
    from .news.model import TAG_IDS     # here, not above: the news package imports this module
    if not isinstance(value, list):
        return "news_topics_off must be a list of news topic ids"
    if len(value) > len(TAG_IDS):
        return f"news_topics_off lists more than {len(TAG_IDS)} topics"
    for entry in value:
        if not isinstance(entry, str) or entry not in TAG_IDS:
            return f"news_topics_off: unknown topic {str(entry)[:40]!r} (one of {', '.join(TAG_IDS)})"
    if len(set(value)) != len(value):
        return "news_topics_off names a topic twice"
    return None


# ------------------------------------------------------------- hazard filter
# docs/ARCHITECTURE.md, "Hazard filters". The kinds are those of engine/hazards/base.py (KINDS).
HAZARD_FILTER_KEYS = ("kinds_off", "min_severity")
HAZARD_SEVERITIES = (1, 2, 3)


def hazard_filter_problem(value) -> str | None:
    """Why a `hazard_filter` setting cannot be accepted, or None if it can: an
    object with no keys but `kinds_off` (the hazard kinds the user unticked,
    each a known kind, none twice) and `min_severity` (1, 2 or 3: every
    hazard, serious and up, severe only). Both are optional; {} filters
    nothing. A kind is listed when it is OFF, so a kind added later is shown."""
    from .hazards.base import KINDS     # here, not above: protocol.py imports no source code at load
    if not isinstance(value, dict):
        return "hazard_filter must be an object"
    for key in value:
        if key not in HAZARD_FILTER_KEYS:
            return f"hazard_filter: unknown key {str(key)[:40]!r} (only {', '.join(HAZARD_FILTER_KEYS)})"
    if "kinds_off" in value:
        kinds = value["kinds_off"]
        if not isinstance(kinds, list):
            return "hazard_filter.kinds_off must be a list of hazard kinds"
        if len(kinds) > len(KINDS):
            return f"hazard_filter.kinds_off lists more than {len(KINDS)} kinds"
        for entry in kinds:
            if not isinstance(entry, str) or entry not in KINDS:
                return f"hazard_filter.kinds_off: unknown kind {str(entry)[:40]!r} (one of {', '.join(KINDS)})"
        if len(set(kinds)) != len(kinds):
            return "hazard_filter.kinds_off names a kind twice"
    if "min_severity" in value:
        severity = value["min_severity"]
        if isinstance(severity, bool) or not isinstance(severity, int) or severity not in HAZARD_SEVERITIES:
            return "hazard_filter.min_severity must be 1, 2 or 3"
    return None

# The Outbreaks list's order (docs/ARCHITECTURE.md, "Disease outbreaks"): the setting outbreak_sort.
OUTBREAK_SORTS = ("newest", "level")


def outbreak_sort_problem(value) -> str | None:
    """Why an `outbreak_sort` setting cannot be accepted, or None if it can: "newest" or "level"."""
    if not isinstance(value, str) or value not in OUTBREAK_SORTS:
        return f"outbreak_sort must be one of {', '.join(OUTBREAK_SORTS)}"
    return None

# News (docs/ARCHITECTURE.md, "News"). The tags and their order are in
# engine/news/model.py (TAGS); a PIN is [id, lat, lon, severity, kind, title, tags, read];
# a SINK [id, lat, lon, severity, kind, title, placement, ship_id, tags, read]; an ALERT
# [id, severity, kind, title, source, published, seen, sinking, lat, lon].
NEWS_KINDS = ("press", "alert", "chokepoint")
NEWS_LIMIT = 300                # items in one answer of GET /api/news, at most (the store holds up to its CEILING)
NEWS_GROUPS = ("trucking",)     # GET /api/news?group=...: the US trucking part ("US trucking news")
NEWS_PUSH_SECONDS = 5.0         # the "news" message goes out at most this often
NEWS_READ_MOST = 50             # ids in one POST /api/news/read, at most
# Busiest places in the news (docs/ARCHITECTURE.md, "Busiest places in the news"): engine/news/busiest.py.
BUSIEST_HOURS = 24              # the stories of this many hours are counted
BUSIEST_PLACES_MOST = 20        # places in one answer of GET /api/news/busiest, at most
# A place's key: a country's (as the country card's) or "w:" and a named water's name in small letters.
BUSIEST_KEY = re.compile(r"^(?:[A-Z]{2}|A3:[A-Z0-9]{3}|w:[a-z0-9-]{1,80})$")
# World today from Wikipedia (docs/ARCHITECTURE.md, "World today from Wikipedia"): engine/news/worldtoday.py.
# An event's id: "wt:", its day (YYYYMMDD) and 12 hex of a hash of its group, topics and words.
WORLD_ID = re.compile(r"^wt:[0-9]{8}:[0-9a-f]{12}$")
WORLD_KEEP_DAYS = 3            # today (UTC) and the two days before it

# Markets (docs/ARCHITECTURE.md, "Markets"). The figures, their order and the
# classes of `age` are in engine/markets/base.py (SPECS).
MARKET_GROUPS = ("energy", "currency")
MARKET_AGES = ("new", "days", "old")
MARKETS_PUSH_SECONDS = 5.0      # the "markets" message goes out at most this often

# Races (docs/ARCHITECTURE.md, "Races"). The series, the states and the
# session words are in engine/races/base.py.
RACES_PUSH_SECONDS = 5.0        # the "races" message goes out at most this often
# docs/ARCHITECTURE.md, "Live race standings": engine/races/standings.py.
STANDINGS_PUSH_SECONDS = 2.0    # the "standings" message goes out at most this often

# Natural hazards (docs/ARCHITECTURE.md, "Natural hazards"). The kinds, the
# HAZARD and the sources are in engine/hazards; a HALERT is
# [id, severity, kind, title, source, time, seen, lat, lon].
HAZARDS_PUSH_SECONDS = 5.0      # the "hazards" message goes out at most this often

# Travel advice (docs/ARCHITECTURE.md, "Travel advice"). A ROW is {key, name, advice: {gov: ADVICE}}; a GOV
# {id, name, source, levels, answered}; an AALERT [id, gov, key, title, source, changed, seen].
ADVISORIES_PUSH_SECONDS = 5.0   # the "advisories" message goes out at most this often

# From satellites (docs/ARCHITECTURE.md, "From satellites"): the feeds are in engine/fromspace.
SPACE_PUSH_SECONDS = 5.0        # the "space" message goes out at most this often
ADVISORY_GOVS = ("us", "ca", "uk")    # whose advice is read, in the panel's order of columns
ADVISORY_SORTS = ("name", "changed", *ADVISORY_GOVS)
ADVISORY_VIEW_KEYS = ("sort", "min")


def advisory_tint_off_problem(value) -> str | None:
    """Why an `advisories_tint_off` setting cannot be accepted, or None if it can: a list of the governments
    left out of the map colours, each one of ADVISORY_GOVS, none twice, at least one left in."""
    if not isinstance(value, list) or not all(isinstance(gov, str) for gov in value):
        return f"advisories_tint_off must be a list of government ids ({', '.join(ADVISORY_GOVS)})"
    for gov in value:
        if gov not in ADVISORY_GOVS:
            return f"advisories_tint_off: unknown government {gov[:40]!r}"
    if len(set(value)) != len(value):
        return "advisories_tint_off names a government twice"
    if len(value) >= len(ADVISORY_GOVS):
        return "advisories_tint_off must leave at least one government"
    return None


def advisory_view_problem(value) -> str | None:
    """Why an `advisory_view` setting cannot be accepted, or None if it can: an object with no keys but
    `sort` (by "name", by the date of the last "changed", or by one government's level: "us", "ca", "uk") and
    `min` (per government, the least level of ITS scale a row must have in its column to be listed: the
    whole number 2, 3 or 4; a government left out filters nothing). Both are optional; {} sorts by name and
    lists every row."""
    if not isinstance(value, dict):
        return "advisory_view must be an object"
    for key in value:
        if key not in ADVISORY_VIEW_KEYS:
            return f"advisory_view: unknown key {str(key)[:40]!r} (only {', '.join(ADVISORY_VIEW_KEYS)})"
    if "sort" in value and value["sort"] not in ADVISORY_SORTS:
        return f"advisory_view.sort must be one of {', '.join(ADVISORY_SORTS)}"
    if "min" in value:
        least = value["min"]
        if not isinstance(least, dict):
            return "advisory_view.min must be an object of government ids and levels"
        for gov, level in least.items():
            if gov not in ADVISORY_GOVS:
                return f"advisory_view.min: unknown government {str(gov)[:40]!r} (one of {', '.join(ADVISORY_GOVS)})"
            if type(level) is not int or level not in (2, 3, 4):
                return f"advisory_view.min.{gov} must be 2, 3 or 4"
    return None
