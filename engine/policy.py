"""The page's Content-Security-Policy: what the window may load, and from where.

Sent as a header with the page (GET /). It is what makes "the window only
talks to this PC and to the named camera services" a rule the browser itself
enforces, instead of a habit of the code.

THIS IS THE ONE PLACE TO ADJUST IT. `OWN` below is everything the page needs
for itself, one line per directive, each entry with its reason. `PHOTO_HOSTS`
is where the photo of a ship or plane may be loaded from. The camera
hosts are not written here: they come from the camera store
(`store.page_policy()`), which collects them from the source files, so a new
source brings its own host and nothing else may be loaded.

If something is blocked, the window's console says which directive and which
address ("Refused to load ... because it violates the following
Content-Security-Policy directive ..."). Add the narrowest entry that fixes
it, here, with a word on why. Never "*", never a bare "https:".

Tried in the real WebView2 window on 2 December 2026 with the real map pack,
every layer on and all three map styles: no violation. Each entry of `OWN`
was also taken out in turn to see whether the page misses it; the ones it
did not miss (blob: for workers, images, connections and media) are gone.
"""

# directive -> [(entry, why)]
OWN: dict[str, list[tuple[str, str]]] = {
    "default-src": [
        ("'self'", "anything not named below: only from the engine itself"),
    ],
    "script-src": [
        ("'self'", "/assets/app.js, the one script of the page (a module)"),
        # Neither MapLibre nor deck.gl needs 'unsafe-eval' or 'wasm-unsafe-eval'.
    ],
    "worker-src": [
        ("'self'", "/assets/map-worker.js, MapLibre's tile worker; /assets/contour-worker.js, the "
                   "Terrain look's contour lines (no blob: worker, ever)"),
    ],
    "style-src": [
        ("'self'", "/assets/styles.css"),
        ("'unsafe-inline'", "map.ts puts MapLibre's stylesheet into the page as a <style> element, "
                            "and the map sets style attributes on its own elements"),
    ],
    "img-src": [
        ("'self'", "sprites and icons from /packs and /assets"),
        ("data:", "the empty page icon in index.html, the camera glyphs, small images the map builds"),
    ],
    "font-src": [
        ("'self'", "none are loaded today (map letters arrive as data); kept to the engine"),
    ],
    "media-src": [
        # Nothing: the page plays no video of its own yet (YouTube's and
        # Windy's players are frames). When live video (hls.js) is built:
        # "blob:" here, and "media-src" and "connect-src" into FROM_CAMERAS.
    ],
    "connect-src": [
        ("'self'", "the API, the map packs (/packs, read in byte ranges), the letters and sprites"),
        # The page's own websocket is added per request, with the real port: see page_policy().
        ("data:", "the map reads small built-in resources through fetch"),
    ],
    "frame-src": [
        # Only what the camera sources bring: YouTube's player always (the
        # hand-picked streams), Windy's player only when the user has a key.
    ],
    "object-src": [("'none'", "no plug-ins, ever")],
    "base-uri": [("'none'", "no <base> element may redirect the page's addresses")],
    "form-action": [("'none'", "the page has no forms that post anywhere")],
    "frame-ancestors": [("'none'", "no other page may show MAATS inside a frame")],
}

# The hosts the photo of a ship or plane is loaded from (engine/photos.py;
# docs/ARCHITECTURE.md, "Photos"). Pictures only: they go into img-src and
# nowhere else, and only when the engine looks for photos at all (--source
# live). The engine does every look-up itself, so connect-src does not grow.
# Each name was seen in a real answer on 2 December 2026, and one picture
# from each loaded when asked for with this PC's page as the referrer.
PHOTO_HOSTS: list[tuple[str, str]] = [
    ("https://t.plnspttrs.net", "Planespotters.net's thumbnails: the host in every answer of its "
                                "API (its documentation's cdn.planespotters.net was not seen)"),
    ("https://thumb.wikimedia.org", "Wikimedia Commons: the 500-pixel copies its answers name"),
    ("https://upload.wikimedia.org", "Wikimedia Commons: a picture smaller than that is named "
                                     "at its original address"),
    ("https://airport-data.com", "Airport-Data.com's thumbnails (/images/aircraft/thumbnails/)"),
]

# The directives that take entries from the camera sources: pictures and the
# owners' players. The store also names the hosts of live video ("media-src",
# "connect-src"); they are left out until the window can play it.
FROM_CAMERAS = ("img-src", "frame-src")

# The contour worker's own policy (docs/ARCHITECTURE.md, "Terrain"). A worker
# started from a file of the engine follows the policy sent with that file,
# not the page's: this one may only read the terrain map from the engine.
WORKER_POLICY = "default-src 'none'; connect-src 'self'"
WORKER_FILES = ("contour-worker.js",)

# The order the directives are written in (the browser does not care; people do).
ORDER = ("default-src", "script-src", "worker-src", "style-src", "img-src", "font-src",
         "media-src", "connect-src", "frame-src", "object-src", "base-uri", "form-action",
         "frame-ancestors")


def page_policy(port: int, cameras: dict[str, list[str]] | None = None,
                photos=()) -> str:
    """The header's value.

    `port` is the engine's own, for the page's websocket. `cameras` is
    `CameraStore.page_policy()`: {"img-src": [...], "media-src": [...],
    "connect-src": [...], "frame-src": [...]}, already holding YouTube's two
    player hosts and, only when the Windy source exists, Windy's. Only the
    directives in FROM_CAMERAS are taken from it. `photos` is
    `Photos.picture_sources()`: the picture hosts of the photo services, let
    into img-src only, and only the ones PHOTO_HOSTS above names.
    """
    cameras = cameras or {}
    named = [entry for entry, _why in PHOTO_HOSTS]
    parts = []
    for directive in ORDER:
        entries = [entry for entry, _why in OWN[directive]]
        if directive == "connect-src":
            # Chromium counts a websocket to the page's own host and port as
            # 'self'; named all the same, so that it does not depend on that.
            entries.append(f"ws://127.0.0.1:{int(port)}")
        if directive == "img-src":
            entries += [entry for entry in named if entry in photos]
        for entry in cameras.get(directive, ()) if directive in FROM_CAMERAS else ():
            if _safe(entry) and entry not in entries:
                entries.append(entry)
        if not entries:
            entries = ["'none'"]
        parts.append(f"{directive} {' '.join(entries)}")
    return "; ".join(parts)


def _safe(entry: str) -> bool:
    """A camera entry must be one plain https address: no wildcard, nothing
    that could end the directive or start another."""
    return (isinstance(entry, str) and entry.startswith("https://") and "*" not in entry
            and not any(character in entry for character in " ;,'\"\r\n\t"))
