"""Wire constants shared with the window. Mirror of window/src/protocol.ts:
change both together. See docs/ARCHITECTURE.md, "Websocket messages"."""

PROTOCOL_VERSION = 1

KIND_SHIP = 0
KIND_PLANE = 1

# Positions of the fields inside an ITEM array.
I_ID, I_KIND, I_LAT, I_LON, I_SPEED, I_COURSE, I_TS = 0, 1, 2, 3, 4, 5, 6
I_HEADING, I_CLS, I_NAME, I_SIZE, I_ALT = 7, 8, 9, 10, 11   # (alt: planes only, and null if not sent)
ITEM_LENGTH = 12

SHIP_CLASSES = ("Other", "Cargo", "Tanker", "Passenger", "Fishing", "Tug or service",
                "Pleasure", "High-speed")
PLANE_CLASSES = ("Other", "Airliner", "Light aircraft", "Helicopter", "Military",
                 "Business jet")

# How long a position is carried forward along its course, in seconds.
CARRY_SECONDS = {KIND_SHIP: 180, KIND_PLANE: 60}

# The switches of POST /api/layers. All off at start.
LAYERS = ("ships", "planes", "cameras", "weather", "news", "markets")

# Nothing about cameras is sent while the map is zoomed out further than this.
CAMERA_MIN_ZOOM = 9
CAMERA_MODES = ("image", "hls", "youtube", "link")
CAMERA_KINDS = ("road", "city", "port", "airport", "weather", "other")

# cameras_on: opt-in camera sources the user switched on (Spain DGT is one).
# cameras_off: camera sources that are on by default and the user switched off.
# news_off: news sources switched off. EIA's article feed and GDACS start off (their
# robots files ask programs to stay away); every other news source starts on.
# news_alerts: flash a banner when serious news arrives (docs/ARCHITECTURE.md, "Alerts").
DEFAULT_SETTINGS = {"map_style": "ops", "chart": "none", "units": "metric", "sound": True,
                    "cameras_on": [], "cameras_off": [], "news_off": ["eia", "gdacs"], "news_alerts": True}
MAP_STYLES = ("ops", "dark", "light")

# News (docs/ARCHITECTURE.md, "News"). The tags and their order are in
# engine/news/model.py (TAGS); a PIN is [id, lat, lon, severity, kind, title];
# a SINK [id, lat, lon, severity, kind, title, placement, ship_id]; an ALERT
# [id, severity, kind, title, source, published, seen, sinking, lat, lon].
NEWS_KINDS = ("press", "alert", "chokepoint")
NEWS_LIMIT = 300                # items in one answer of GET /api/news, and held, at most
NEWS_PUSH_SECONDS = 5.0         # the "news" message goes out at most this often

# Markets (docs/ARCHITECTURE.md, "Markets"). The figures, their order and the
# classes of `age` are in engine/markets/base.py (SPECS).
MARKET_GROUPS = ("energy", "currency")
MARKET_AGES = ("new", "days", "old")
MARKETS_PUSH_SECONDS = 5.0      # the "markets" message goes out at most this often
