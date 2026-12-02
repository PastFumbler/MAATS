# Planitir - MAATS architecture and contracts

This is the contract every part of Planitir - MAATS is built against. If code and this
file disagree, fix one of them in the same change. Plain decisions, no essays.

**The name.** The app is called "Planitir - MAATS" wherever a person sees
it: the window's title (`engine.APP_NAME`, used by `engine/shell.py` and
`run.py`, and the page's `<title>`), the name in the top strip
(`h1.wordmark`: `.wordmark-main` "PLANITIR" over `.wordmark-sub`, a small,
widely spaced "MAATS" between two hairlines, both inside the left toolbar's
width so that the counters never move), the credits panel's title
("Planitir - MAATS credits"), the lines it writes over the map and in its
panels ("Planitir - MAATS keeps trying", "No picture inside
Planitir - MAATS"), the credits it writes in its own name ("Recalculated
per US dollar by Planitir - MAATS", "Test data: made up by
Planitir - MAATS, from nobody."), these documents and `LICENSE`. The
technical names stay `MAATS`, because other things depend on them: the data
folder `%LOCALAPPDATA%\MAATS` (the user's keys and maps live there) and
`MAATS_HOME`; the name given to the services, `MAATS/<version>`
(`engine.user_agent()`: they already know it, and a product token cannot
hold spaces) and the header `Digitraffic-User: MAATS/0.1`; the Python
package `engine` and the npm package `maats-window`; file and folder names,
element ids, CSS classes, settings keys, the cookie `maats` and
`window.__maats`; and the project's GitHub address. Comments in the code
also still say "MAATS".

## Shape

One Python 3.12 process ("the engine") and one native window showing a local
web page ("the window").

```
run.py                  start everything
requirements.txt        pinned Python packages
engine/                 Python package
  app.py                aiohttp application: pages, API, websocket, map packs
  config.py             folders and settings.json
  keys.py               the user's own keys (keys.json): read once, never let out
  policy.py             the page's Content-Security-Policy, built in one place
  weather.py            the weather readout: Open-Meteo, averaged over the view
  photos.py             one photo of a ship or plane for the details panel (see "Photos")
  news/                 the news that affects cargo (see "News"): store.py (the list in
                        memory), fetch.py (the one polite queue), feeds.py (RSS and Atom),
                        topics.py (tags), places.py (the headline matcher), sources/*.py
                        (one file per service, press.py for the feeds), fake.py
  markets/              the market figures of the bottom ribbon (see "Markets"): base.py
                        (the ten figures, what a source is), store.py (the figures in
                        memory), eia.py, fx.py, fed.py (one file per service), fake.py.
                        It shares the news's polite queue and its one reader of the
                        Brent page
  protocol.py           wire constants shared with the window (see below)
  world.py              the live picture: every ship and plane currently known
  packs.py              installed map packs: listing and byte-range serving
  shell.py              the native window (pywebview / WebView2)
  sources/base.py       the Source interface every feed implements
  sources/fake.py       a made-up fleet for development and tests
  sources/adsbfi.py     real planes: adsb.fi (and routes by callsign from adsbdb.com)
  sources/openwaters.py real ships, world-wide: Open Waters AIS
  sources/digitraffic.py real ships around Finland: Fintraffic's Digitraffic
  sources/ais.py        what every ship feed needs: types, flags, "not available" values
  data/                 small reference tables: mid.json (MMSI country numbers),
                        plane_types.txt (aircraft type -> class and wingspan),
                        places.json (ports, straits, canals, seas and cargo airports
                        for placing news headlines; written by hand, ours)
  cameras/              the cameras (see "Cameras"; its README.md lists every source)
    store.py            every camera known, found by box, by id and by nearness
    base.py, model.py   what a source is (CameraSource, ViewSource) and what a camera is
    sources/*.py        one file per source; sources/windy.py only works with the user's key
    fake.py             made-up cameras for --source fake
window/                 the page shown in the window
  package.json          pinned: maplibre-gl 6.20.0, @deck.gl/* 9.4.2, pmtiles 4.5.0,
                        @protomaps/basemaps 5.7.2, esbuild, typescript
  build.mjs             esbuild bundle: src/main.ts -> dist/app.js, copies index.html, styles.css
  index.html            page skeleton (toolbars, strips, map container, card, details panel)
  styles.css            the operations-room look
  src/main.ts           wires the modules together, exposes window.__maats for tests
  src/bus.ts            typed publish/subscribe (GIVEN, do not change signatures)
  src/protocol.ts       wire types (GIVEN)
  src/net.ts            websocket client and API helpers
  src/map.ts            MapLibre map, PMTiles protocol, map styles
  src/fleet.ts          the fleet store, smooth motion, deck.gl layers, hover and click picking
                        (its parts: store, motion, layers, selection, shapes, palette, clock, scale)
  src/cameras.ts        the camera markers: asks the engine per view, draws under the fleet
  src/camlogic.ts       the plain reckoning of cameras and weather (boxes, reload pacing,
                        which addresses may be shown), tested without a browser
  src/marketlogic.ts    the plain reckoning of the markets ribbon (checking a figure, its
                        words, whether the ticker runs), tested without a browser
  src/creditlogic.ts    what the credits panel lists, group by group, tested without a browser
  src/ui/*.ts           toolbars, strips, hover card, details panel (ui/camerapanel.ts is
                        its camera form), the weather readout (ui/weather.ts), the ribbon
                        of market figures (ui/ribbon.ts), the credits panel (ui/creditspanel.ts)
tools/get_pack.py       downloads a map pack and the fonts/symbols into the data folder
tests/engine/           pytest
tests/window/           Playwright (Node) against a headless Edge and the fake source:
                        e2e.test.mjs (the normal use), edge.test.mjs (what goes wrong or
                        overlaps), cameras.test.mjs (cameras and weather, answered by a
                        stand-in inside the test), photos.test.mjs (the photo in the
                        details panel, against the engine's own made-up photos),
                        news.test.mjs (the news), markets.test.mjs (the ribbon of market
                        figures and the credits panel, against the engine's own made-up figures),
                        showcase.mjs and real-window.mjs
                        (pictures, not verdicts),
                        live-window.mjs (pictures of the real window with the REAL feeds;
                        run by hand only, never by the tests)
tests/artifacts/        screenshots (git-ignored)
```

Data folder (never inside the repository): `%LOCALAPPDATA%\MAATS`, or the
folder named by the `MAATS_HOME` environment variable (tests always set it).

```
settings.json           the settings below; may also hold "openwaters_token" (see "The real feeds")
keys.json               optional, written by the user by hand: {"windy_webcams": "..."} (see "Keys")
cameras/<source id>.json  the list of each camera source, kept so that a start asks nobody
packs/<id>.pmtiles      map packs
packs/assets/fonts/{fontstack}/{range}.pbf
packs/assets/sprites/v4/{light,dark}{,@2x}.{json,png}
bin/pmtiles.exe         the extraction tool, fetched by tools/get_pack.py
```

## Starting

`python run.py` picks a free port on 127.0.0.1, makes a random token, starts
the engine and opens the window at `http://127.0.0.1:<port>/?token=<token>`.

Flags (all optional): `--port N`, `--token T`, `--no-window` (engine only, for
tests and browsers), `--source live|fake|none` (default `live`: the layer
switches drive the real feeds; `fake` makes them drive the made-up fleet,
made-up cameras, made-up weather and made-up news, with no internet at all; `none` gives
switches that drive nothing), `--seed N` (of
the fake fleet), `--debug-port N` (WebView2 remote debugging, tests only).

Nothing is contacted and nothing is shown until the user switches a layer on,
whatever the source: a feed makes its first connection when its layer is
switched on and closes every connection when it is switched off. One more
thing is asked only when the user asks: opening the details of a ship or
plane looks for one photo of it (see "Photos").

## Safety of the local server

- Binds 127.0.0.1 only.
- `GET /?token=T` with the right token sets cookie `maats=T` (HttpOnly,
  SameSite=Strict) and serves the page. Every other route needs that cookie:
  401 without it.
- The websocket additionally requires the `Origin` header to be the engine's
  own `http://127.0.0.1:<port>`.
- Every route refuses (403) a request whose `Host` header is not
  `127.0.0.1:<port>`, or that carries an `Origin` header other than
  `http://127.0.0.1:<port>`, whatever cookie it carries: the cookie is not
  the only lock. (A request with no `Origin` at all, such as the first page
  load, is let through to the cookie check.)
- A `POST` or `PUT` body is read only when it is sent as `application/json`
  (415 otherwise): a form on some other web page cannot send that without
  asking first.
- No route reads or writes outside the data folder and `window/dist`.
- The page is served with a Content-Security-Policy (see "The page's policy"):
  the browser itself refuses anything the page asks for outside this PC,
  the named camera services and the named photo hosts.
- The user's keys never leave the engine (see "Keys").

## HTTP routes

| Route | Meaning |
|---|---|
| `GET /` | the page (`window/dist/index.html`) |
| `GET /assets/<file>` | `window/dist/<file>` (app.js, styles.css, images) |
| `GET /api/state` | `{version, layers, sources, packs, settings}` (shapes below) |
| `POST /api/layers` | body: any subset of `{"ships": bool, "planes": bool, "cameras": bool, "weather": bool, "news": bool, "markets": bool}`; starts or stops feeds; answers the new `layers` (all six keys) |
| `PUT /api/settings` | body: partial settings object, merged and saved; answers all settings |
| `GET /api/object/<id>` | the full detail record of one ship or plane, 404 if unknown |
| `GET /api/cameras?bbox=w,s,e,n&zoom=z` | `{"cameras": [MARKER, ...], "more": bool, "min_zoom": 9}`; `cameras` is empty while the layer is off or `zoom` is under 9; at most 500 markers, `more` says there were more; 400 for a malformed `bbox` or `zoom` |
| `GET /api/camera/<id>` | the full record of one camera (shape below), 404 if unknown |
| `POST /api/open` | body `{"camera": "<id>"}`, `{"photo": "<object id>"}` or `{"news": "<id>"}` (exactly one of the three; 400 otherwise, naming the three forms): the ENGINE opens that camera's page, the page of the photo it last answered for that ship or plane, or the page it holds for that news item (see "News"), in the PC's default browser; 204. A photo's page is opened only when it is on one of the photo services' own page hosts (see "Photos"); 404 when the engine holds no photo for that object. For a `link` camera that is its `url` (the webcam's own page), for every other mode its `page`. Only an address the engine itself holds for that id, never one from the page, and only one that passes `engine/cameras/links.py`. 404 for an unknown camera or one with no page, 500 if the browser could not be started |
| `GET /api/photo/<id>` | one photo of the ship or plane with that object id (shape `photo` below, see "Photos"); always 200 for a signed-in page, `{"found": false}` when there is none, the object is unknown, or photos are not looked for |
| `GET /api/photo-sample/<name>` | `--source fake` only: a made-up picture (SVG) for the made-up photos; 404 otherwise, and 404 for the one sample that is meant to fail |
| `GET /api/weather` | the weather reading (shape below); every value null while unknown or the layer is off |
| `GET /api/news` | the news list, newest first, with the optional filters `bbox`, `tag`, `map` and `limit` (see "News", "Routes"); as if there were nothing while the layer is off |
| `GET /api/news/<id>` | one news item in full (see "News"); 404 when unknown or the layer is off |
| `GET /api/markets` | `{"on": bool, "rev": n, "figures": [FIGURE, ...]}`: the market figures in their fixed order (see "Markets"); `{"on": false, "rev": 0, "figures": []}` while the layer is off |
| `GET /packs/<path>` | a file under the data folder's `packs/`, with correct `Range` support (206, `Accept-Ranges: bytes`, `Content-Range`), `Cache-Control: no-store` for `.pmtiles` |
| `GET /ws` | the websocket |

Shapes:

```
layers   = {"ships": false, "planes": false, "cameras": false, "weather": false, "news": false,
            "markets": false}
sources  = [{"id": "adsbfi", "label": "adsb.fi", "kind": "planes|ships|cameras|weather|news|markets",
             "state": "off|connecting|live|stale|error", "detail": "", "count": 0, "age": null,
             "credit": "adsb.fi", "link": "https://adsb.fi", "credit_detail": "Plane positions: ..."}]
packs    = [{"id": "world-z10", "file": "world-z10.pmtiles", "kind": "basemap",
             "minzoom": 0, "maxzoom": 10, "bytes": 3830000000}]
settings = {"map_style": "ops", "chart": "none", "units": "metric", "sound": true,
            "cameras_on": [], "cameras_off": [], "news_off": []}
MARKER   = [id, lat, lon, mode, kind, name]
camera   = {"id", "name", "mode", "kind", "lat", "lon", "url", "still_url", "refresh_s",
            "direction", "source", "credit", "credit_link", "licence", "page",
            "source_id", "bearing", "extra", "list_fetched", "player", "updated", "reask",
            "credit_also", "same_place"}
photo    = {"found": true, "url": "https://...", "width": 500, "height": 333,
            "credit": "Photo: Jane Doe / Planespotters.net", "licence": "CC BY-SA 4.0" | null,
            "licence_link": "https://..." | null, "page": "https://...", "source": "Planespotters.net"}
           or {"found": false}
weather  = {"temp_c": 5.2, "wind_kmh": 24.1, "wind_deg": 187, "code": 53, "text": "Drizzle",
            "points": 9, "scope": "view|centre", "at": 1764600000}
```

In a source: `detail` is one short line for the user (a hint such as "A sample
of the ships: zoom in to see all", or why the feed failed and when it tries
again), empty when there is nothing to say. `count` is how many objects on the map are held
from this source's report; `age` is whole seconds since it last delivered
anything. `credit`, `link` and `credit_detail` are what the feed's terms ask
to be shown: a few words for the bottom strip, the address they link to, and
the full wording (it can grow as data arrives: Open Waters names the networks
it heard each ship through). All three are empty for the fake fleet. The ids
of the real sources are `openwaters`, `digitraffic` (both ships) and `adsbfi`.

`sources` also holds one entry per camera source (kind `cameras`, the ids in
`engine/cameras/README.md`, plus `windy` when the user has a key) and one for
the weather (kind `weather`, id `open-meteo`). A camera entry has the same
keys plus `error`, `licence`, `default_on` and `enabled`; its `count` is the
cameras in its list, its `age` the seconds since that list was fetched, and
its state may be `stale` (an older list is shown because the last fetch
failed). The `age` of camera and weather entries is rounded down to whole
minutes, so that the status is not sent again every second. There is also
one entry per news source (kind `news`, the same keys plus `enabled`; see
"News", "Status entries and settings"), its `age` rounded the same way.

Settings `cameras_on` and `cameras_off` are lists of camera source ids: the
opt-in sources the user switched on (today `es-dgt` and `au-nsw` are opt-in)
and the default sources the user switched off. They take effect at once.
`news_off` is a list of news source ids the user switched off (see "News").

`GET /api/object/<id>` answers `{"id", "kind", "cls", "name", "fields": [[label, value], ...],
"lat", "lon", "speed_kn", "course", "ts", "source", "trail": [[lat, lon, ts], ...]}`.
`fields` is an ordered list so the engine decides what the details panel shows;
a value that is an `https://` address is shown as a link that names only the
site, and the "Data credit" row is written out as a sentence at the foot of
the panel (`#details-credit`), its addresses as links. The rows come from
the source whose report is on the map; any other running source of the same
layer that knows the object adds the rows the first lacks (never rows about
its own report, such as who heard it), and the "Data credit" row then names
both. `source` is the labels of the sources that gave rows, ready to show.
`cameras_near` is `[[id, name, km, mode], ...]`: up to 5 cameras within 10 km,
nearest first; always present, and empty while the Cameras layer is off.

## Websocket messages

Text frames, JSON. Times are Unix seconds (float). Protocol version 1.

Engine to window:

```
{"t": "hello", "v": 1, "now": 1764600000.0}
{"t": "upd", "now": ..., "items": [ITEM, ...]}        changes as they arrive, batched about 4 times a second
{"t": "gone", "ids": ["s:123456789", ...]}
{"t": "status", "layers": {...}, "sources": [...]}     whenever either changes
{"t": "weather", ...the weather shape...}              whenever the reading changes, and after
                                                       "status" to a window that connects while
                                                       the Weather layer is on
{"t": "news", "rev": n, "total": n, "pins": [...], "oil": {...} | null}
                                                       when the news list changes (at most every
                                                       5 seconds), when the News layer is switched,
                                                       and after "status" to a window that connects
                                                       while it is on (see "News")
{"t": "markets", "rev": n, "figures": [FIGURE, ...]}   when a market figure changes (at most every
                                                       5 seconds), when the Markets layer is
                                                       switched, and after "status" (and "news")
                                                       to a window that connects while it is on
                                                       (see "Markets")
```

`ITEM` is an array, positions fixed (see `protocol.py` / `protocol.ts`):

| # | Name | Meaning |
|---|---|---|
| 0 | id | `"s:<MMSI>"` for ships (nine digits), `"p:<hex>"` for planes (six hex digits, lower case; `"p:~<hex>"` for an address that is not a real ICAO one) |
| 1 | kind | 0 ship, 1 plane |
| 2 | lat | degrees |
| 3 | lon | degrees |
| 4 | speed_kn | knots over ground; 0 when the feed does not say (a plane that sends only its speed through the air is given that) |
| 5 | course | degrees true the object is moving along, or null |
| 6 | ts | when this position was true, on the engine's clock |
| 7 | heading | degrees the bow or nose points, or null |
| 8 | cls | class code (below) |
| 9 | name | or null |
| 10 | size_m | length for ships, wingspan for planes, or null |
| 11 | alt_ft | planes only (0 on the ground, null when the plane does not say), else null |

Class codes. Ships: 0 other, 1 cargo, 2 tanker, 3 passenger, 4 fishing, 5 tug or
service, 6 pleasure, 7 high-speed. Planes: 0 other, 1 airliner, 2 light, 3
helicopter, 4 military, 5 business jet.

Window to engine:

```
{"t": "view", "bbox": [west, south, east, north], "zoom": 5.2, "center": [lon, lat]}    at most twice a second
{"t": "follow", "id": "p:4ca123"}    or "id": null
```

An `upd` item always carries every field (no partial items). A full picture for
a newly switched-on layer arrives as ordinary `upd` batches. A window that
connects (or connects again) while layers are on gets the whole picture as one
`upd` after `hello` and `status`. A layer switched off sends `gone` for
everything it had brought in.

In a `view`, west greater than east means the box spans the 180 degree line.
`center` is the point in the middle of the screen. It is optional, and it is
what tells a feed where the user is looking once the box is as wide as the
world (`Source.centre`, as (lat, lon)).

`ts` is on the engine's clock: a source works it out as "now minus how old the
feed says the position is" instead of copying the feed's own timestamp, and
the engine never lets it lie in the future. "Now" is the moment the feed's
ages count from, which is not always the moment its answer arrived: adsb.fi
hands out a picture up to two seconds old and says in each answer what its
clock showed, so the planes source learns how far the two clocks are apart
(the smallest difference seen lately) and counts from the answer's own time. Layer switches are carried out one
at a time, in the order they arrive.

Several sources may report the same object (two ship feeds overlap around
Finland). The rules, all in `world.py`:

- a report older than the one held is dropped;
- the source whose report is held "has" the object, and another source takes
  it over only with a report at least 30 seconds newer (`TAKEOVER_SECONDS`),
  so an object heard by both does not change hands with every report;
- a name, size or class already known is kept when a later report gives none;
- only the source that has an object can remove it. A source that stops
  hearing an object another source has leaves it on the map.

## Smooth motion (the rule that makes it feel alive)

Feeds are sparse: a ship may report once a minute. The window therefore never
draws the last reported position; every frame it draws where the object should
be now:

- shown position = reported position moved along `course` at `speed_kn` for
  `now - ts` seconds, where `now` is the engine's clock (the window keeps the
  offset between its own clock and the `now` in messages);
- the carry-forward is capped: 180 s for ships, 60 s for planes; after the cap
  the object stops, and after 3 times the cap it fades to 40% opacity. A ship
  that reported itself standing still is not faded: moored ships report
  rarely, and are still where they said;
- when a new report arrives, the shown position slides to the new track over
  1 second instead of jumping;
- objects with null course or speed under 0.3 kn do not move.

## The window's internal contract

`bus.ts` is the only way modules talk to each other. Events (payload types in
`bus.ts`):

| Event | Sent by | Meaning |
|---|---|---|
| `state` | net | answer of `/api/state`, and every later `status` message merged in |
| `layers:set` | ui | the user toggled a layer: any of `{ships, planes, cameras, weather, news, markets}` as booleans; net posts it |
| `settings:set` | ui | a partial settings object to save (the camera source switches); net puts it |
| `cameras:shown` | cameras | `{count, more, sources[]}`: the cameras in view, whether the engine held some back, and the ids of their sources |
| `camera:hover` | cameras | `{id, x, y, kind, mode, name, count} | null` (pointer over a camera marker; `count` is how many cameras share its spot) |
| `camera:select` | cameras or ui | `{id} | null` (clicked: show it in the details panel; the map does not follow) |
| `weather` | net | the latest weather reading, or null |
| `style:set` | ui | the user chose a map style id; map applies it, net saves the setting |
| `fleet:counts` | fleet | `{ships, planes, shipsInView, planesInView}` about once a second |
| `fleet:hover` | fleet | `{id, x, y, item} | null` (pointer over an object) |
| `fleet:select` | fleet or ui | `{id} | null` (clicked: follow it and open details) |
| `fleet:news` | fleet | `{id, kind, name, what: "appeared" | "left", at}` one object inside the view arrived or left (not in batches of more than three, which is a layer or an area filling; not within 20 s of such a batch or of a layer being switched on; not within 15 s of the user moving the map). The top strip takes the line away 30 s after it was written |
| `view` | map | `{bbox, zoom, center}` when the view settles |
| `net:link` | net | `{up: boolean}` websocket connected or not |
| `news` | net | `{rev, total, pins, oil}`: the body of the latest `news` message; total 0 and no pins while the news layer is off (net sends that itself the moment the layer goes off, and drops a message that arrives after it) |
| `news:hover` | news | `{id, x, y, title, severity, kind, count} | null` (pointer over a news circle; `count` is how many items share the spot) |
| `news:select` | news or ui | `{id, from: "map" | "list", mates?: [id, ...]} | null` (show that item in the News tab; null closes the item view; `mates` are the other items of the circle that was clicked). It never touches `fleet:select` or `camera:select` |
| `markets` | net | `{rev, figures}`: the body of the latest `markets` message, already checked; `rev` 0 and no figures while the markets layer is off (see "Markets", "The window") |
| `market:select` | ui | `{id} | null`: the figure whose card is pinned open on the ribbon, or null. It touches nothing else |
| `credits:open` | ui | `{open, group?}`: the credits panel was asked to open (at that group) or to close (see "The credits panel") |
| `photo:shown` | ui (photo) | `{id, credit, licence, licence_link, source, page} | null`: the photo now on show in the details panel, or null |

Ownership: `map.ts`, `fleet.ts`, `net.ts`, `main.ts` are the map side.
`index.html`, `styles.css`, `ui/*.ts` are the interface side. The interface
side never touches the map or deck.gl objects, and the map side never creates
interface elements outside `#map`.

Fixed element ids in `index.html`: `#map` (fills the space between the
toolbars), `#toolbar-left`, `#toolbar-right`, `#strip-top`, `#strip-bottom`,
`#hover-card`, `#details` (the docked panel, on the right, hidden until
something is selected; `#details-credit` at its foot), `#source-notes` (over the top left corner of the map:
one line per running source that has a `detail` to show). `#details` has two
forms, `data-form="object"` or `"camera"` (parts marked `.form-object` and
`.form-camera`; the camera form's elements are `#camera-title`, `#camera-views`
(the cameras that share the spot, as buttons), `#camera-stage` (the picture's
fixed 16:9 place) with `#camera-media` in it (the picture or player; with the
class `is-large` it lies over the whole map instead),
`#camera-age`, `#camera-actions`, `#camera-credit` and so on); `#details-near`
is the list of cameras near a tracked object. `#details-photo` at the top of the
object form is the photo of the ship or plane (see "Photos"). `#weather` in the top strip is
the weather readout; `#camera-sources` is the list of every camera source,
opened from "Cameras" in the bottom strip. The bottom strip's credits are in
two parts: `#credits-kept` (the credits that must stay in sight) and `#credits`
(only the "Test data" badge); `#credits-button` beside them opens
`#credits-panel`, where every credit is listed in full (see "The credits
panel"). `#markets` is the ribbon of market figures, one line directly above
`#strip-bottom` and hidden while the Markets layer is off, and `#market-card`
the card of one figure (see "Markets", "The window"). While the News
layer is on, `#details` also has two tabs (`data-tab="details|news"`, the tab
bar `#dock-tabs`, the News tab's content `#newspanel`) and `#dock-handle`
stands at the right edge of the map while the panel is hidden; see "News",
"The window". With the layer off none of that is there and `#details` is
exactly the panel described here. Whether `#details` is hidden is decided in
one place, `ui/newstabs.ts` (rules in `newslogic.ts`, `dockStep`):
`ui/details.ts` only says whether it has something to show.

Credits: the bottom strip always names the map. Every source that is not off
is named in the credits panel (`#credits-panel`, opened with the "Credits"
button in the strip; see "The credits panel"), with its `credit_detail` (or
`credit`) in full and a link to its `link`. Links carry `target="_blank"`,
which the native window hands to the PC's own browser. The "Test data" badge
(in `#credits`) shows only while a source whose id starts with `fake` is
running.

The bottom strip has one "News" light for all news sources together (how
many items from how many of the sources; the sources by name, and which are
not answering, in its tooltip); a line over the map is written only when
none of them answered. It has one "Cameras" light for all camera sources together;
while lists are still being fetched it says how many ("3 still loading"), a
line over the map says "Fetching the camera lists: 22 of 25 are in", and the
Cameras switch reads "loading" instead of 0. It has one "Markets" light for
all markets sources together, in the same way (see "Markets", "The window").

Three credits must be in sight for as long as their data is, so they stand in
`#credits-kept`, which never scrolls and gives way to nothing: the map's
(always), "Weather data by Open-Meteo.com" as a link while the weather is on,
and Windy's line "Webcams provided by Windy.com" as a link while Windy
cameras are in view. No other credit is in the strip: they are in the credits
panel. When room runs out the source lights give way: above 1500 px they
shorten their figures; from 1500 px down a light is its shape and its name
(its figures are in its tooltip, "off" and "live" are said by the shape and
the colour, and "Engine connected" is only its sign), and the "Test data"
badge goes, whole, before a light loses a letter; from 1250 px down the shape
alone says the state.

For tests the page sets `window.__maats = {map, fleet, cameras, news, markets, bus, ready}`
where `ready` is a promise that resolves when the first map style has loaded
and `cameras.list()` gives the markers on the map. The cameras are drawn in
the fleet's deck.gl overlay through `Fleet.addUnderlay()` (the `Underlay`
interface in `fleet.ts`), underneath ships and planes, so that a ship over a
camera wins the pointer. Its optional `above()` gives layers drawn over the
ships and planes: the camera on show, with its ring, so that it can be found
in a busy port (it cannot be pointed at there). `cameras.spots()` gives the
markers really drawn: one per spot (see "Cameras").

## Cameras

The layer "cameras" (off at start, key C). Planitir - MAATS shows only what a camera's
owner already publishes for everyone, stores no picture, and never uses a
list of unsecured cameras. `engine/cameras/README.md` lists every source,
its licence and its credit line; `engine/cameras/INTEGRATION.md` records what
was checked live.

- **Sources.** 27 built-in ones (`all_sources()`), each one file under
  `engine/cameras/sources/`. Each fetches its whole list at most once a day
  (most once a week, OpenStreetMap once a month), keeps it in
  `<data folder>/cameras/<source id>.json`, and names the hosts it may
  contact; nothing else is ever asked. `es-dgt` (Spain) and `au-nsw` are
  opt-in (`cameras_on`). Nothing is fetched until the layer is on; a later
  start reads the files and asks nobody.
- **Windy Webcams** (`sources/windy.py`, id `windy`) exists only when
  `keys.json` holds `windy_webcams` and `--source live`. It is a "view
  source" (`ViewSource`): there is no whole list. `/api/cameras` first lets it
  fetch the area asked for (`store.look`), in fixed one-degree squares, at
  most 150 cameras a square (three requests) and 24 squares a view; a square
  is kept in memory for six hours and nothing of Windy's is written to disk.
  A fetch slower than 3 s is not waited for: the source's `count` in the next
  `status` changes when its cameras arrive, and the window asks again. Its
  own ceilings are 60 requests a minute and 3,000 a day (Windy's answers
  state 300 a minute). `/api/camera/<id>` asks Windy for that one camera
  again, because its picture and player addresses stop working after about
  ten minutes; a camera asked less than four minutes ago is answered from
  memory. A Windy camera within 30 m of an official one is left out.
- **Ids and markers.** A camera id is `c:<source id>:<the source's own id>`.
  A marker is `[id, lat, lon, mode, kind, name]`. `mode`: `image` (a still
  picture), `hls` (live video), `youtube`, `link` (only a page at the owner).
  `kind`: `road`, `city`, `port`, `airport`, `weather`, `other`. Markers are
  given from zoom 9 only. (The name rides along so that the hover card needs
  no request of its own.)
- **The record** (`GET /api/camera/<id>`): `url` is the picture's address,
  for `youtube` the bare video id (11 characters) or channel id (`UC` and 22
  more), for `link` the page's address. `still_url` is a still to show in
  place of live video, or null. `refresh_s` is how often the owner renews the
  picture (null: do not reload). `source` is the source's label, `source_id`
  its id. `credit`, `credit_link` and `licence` must be shown with the camera;
  for a YouTube stream `credit` starts with the channel. `page` is the
  owner's page about the camera, or null. Also, each possibly null:
  `bearing`, `extra`, `list_fetched` (Unix seconds; some terms ask for the
  date beside the credit), and for Windy `player` (its own player, shown in a
  frame only when on `https://webcams.windy.com`), `updated` (when the
  picture was taken), `reask: true` (read the record again before each new
  picture) and `credit_also` (`{text, link}`, the second half of Windy's
  courtesy line "Webcams provided by Windy.com - add a webcam").
  `same_place` is `[[id, name, mode, direction], ...]`: every camera within
  16 m of this one, itself included, sorted by id (at most 24); empty when it
  stands alone.
- **Cameras on one spot.** Many owners publish several views from one mast
  at exactly the same position (about a third of all picture cameras). The
  window draws ONE marker for all cameras whose positions are equal to four
  decimals (`spotsOf` in `camlogic.ts`), with a second glyph behind it as a
  small stack; the hover card says how many there are, and the panel lists
  them as buttons (`same_place`), named by where each looks, else by name,
  else "View 1", "View 2". The marker shown for a spot, and the marker drawn
  on top where two spots lie close, is the one Planitir - MAATS can show most of itself:
  a stream before a picture before live video before a link.
- **The window.** `cameras.ts` asks `/api/cameras` when the view rests, only
  with the layer on and from zoom 9, for a box a quarter larger than the view
  on every side; it asks again only when the view leaves that box, the camera
  sources' status changes, the engine said `more`, or five minutes have
  passed, and never more often than every 1.5 s. The details panel shows, by
  mode: the picture in an image element with `referrerpolicy="no-referrer"`,
  loaded again every `refresh_s` seconds but never faster than every 30 s
  (the record is read again first; a plain address gets a `?t=n` counter, an
  address with a query is left as it is); for `hls` the still with a note,
  since live video is not played yet; for `youtube` YouTube's own player at
  `https://www.youtube-nocookie.com/embed/...`, made only when the user
  presses play, in a sandboxed frame with
  `referrerpolicy="strict-origin-when-cross-origin"`, removed with the panel;
  for `link` no picture and a button. "Open in browser" always goes through
  `POST /api/open`: the window is never sent anywhere; the note beside the
  button names the site it leads to (the `url` of a `link` camera, else
  `page`) and says "(not a secure page)" for a plain http address. A picture
  is fitted whole into its 16:9 place, whatever its own shape. A click on a
  picture that has more to show than that place has room for shows it over
  the whole map, at its own size or smaller (a click or Esc puts it back).
  Windy's pictures are never drawn larger than they come and are never
  enlarged: a click on one opens its page on Windy through `POST /api/open`,
  as Windy's terms ask ("link every image to the webcam page").
- **Which links are offered** (`engine/cameras/links.py`, run on every link
  camera and every `page`, also on lists read back from disk, and once more
  before anything is opened). Refused: anything but http and https; a user
  name or password in the address, or a password in its question part; a
  bare number address; a port other than 80 and 443; home-connection and
  tunnel names (dynamic DNS, network disks, ngrok and the like); names that
  stand for any number (`nip.io`, `localtest.me` ...); a camera's own
  built-in page (maker's paths such as `/axis-cgi/`, `/jpg/image.jpg`,
  `/local/viewer/`); a page that wraps an address which is one of these; and
  every page of a directory of unsecured cameras or a search engine for open
  devices (`DIRECTORY_SITES`: insecam, opentopia, shodan and the like).
- **Near a ship or plane.** `/api/object/<id>` carries `cameras_near`; the
  panel lists them, and choosing one shows the camera with a way back while
  the tracking carries on.

## The weather readout

The layer "weather" (off at start, key W), `engine/weather.py`. One line in
the top strip: temperature, wind speed and direction, and the conditions in
plain words, for the area in view.

- Source: Open-Meteo (`api.open-meteo.com`, no key; free for non-commercial
  use; data CC BY 4.0), credited as "Weather data by Open-Meteo.com" with a
  link to https://open-meteo.com/.
- The engine uses the latest `view` the window sent. Nine points (three by
  three) across the view are asked in ONE request and averaged; the wind
  direction is averaged as arrows weighted by speed. A view wider or taller
  than 1,500 km gets only its middle point, and `scope` is then `"centre"`
  (the readout says "at centre") instead of `"view"`.
- A request goes out when the view has been still for 2 s (every 30 s while
  the map follows something and never rests), never within 10 s of the one
  before, and again every 15 minutes. Views are rounded to a coarse grid and
  their readings kept 15 minutes, so small pans and coming back ask nothing.
  When the view moves to another place, the old reading is taken off (all
  values null) at once, without waiting for the view to rest, until the new
  one arrives: better none than the wrong one. A view that is still about
  the same place (its middle lies inside the view the reading was made for,
  and it is between half and twice its size: a small drag, or the details
  panel opening) keeps the reading on show until the new one is in.
- The readout says "at centre" at every window width; "average in view" gives
  way to the tooltip below 1,500 px.
- It stops for the day at 9,000 points asked (Open-Meteo allows 10,000 calls
  a day and does not say how a nine-point request counts), and backs off 1 to
  30 minutes after a failure, keeping the reading of the same view meanwhile.
- `at` is when the reading was taken (Unix seconds); the window dims a
  reading older than 25 minutes.

## Photos

One photo of the selected ship or plane, at the top of the details panel.
`engine/photos.py` does every look-up; the page only loads the picture file
itself, straight from the picture host. `docs/research/photos.md` is the
research behind the choices.

- **The route.** `GET /api/photo/<object id>` (the same id as
  `/api/object/<id>`). The window asks it once when a details panel opens for
  a ship or plane, never for hover and never for objects merely on the map,
  and does not wait for it before showing the text. It answers within about
  20 seconds at worst (up to 10 for the feeds to say what they know of the
  object, up to 12 for the photo services; a look-up slower than that goes
  on and is remembered for the next opening). Whatever goes wrong inside,
  the answer is `{"found": false}`, never an error.
- **The answer.** `{"found": false}`, or:

  | Key | Meaning |
  |---|---|
  | `found` | `true` |
  | `url` | the picture's address, exactly as the service gave it (never changed, never shortened). `https://` on one of the picture hosts below. With `--source fake` it is a path on the engine itself, `/api/photo-sample/<name>.svg` |
  | `width`, `height` | the picture's size in pixels as the service states it, or null when it does not say. For the shape of the placeholder only; the picture is always shown whole |
  | `credit` | the line that MUST be visible beside the picture, ready to show, plain text (no HTML), at most about 90 characters: `Photo: <photographer> / Planespotters.net`, `Photo: <author> / Wikimedia Commons` (`Photo: Wikimedia Commons` where the licence asks for no author and none is given), `Photo: <photographer> / Airport-Data.com`. A name is plain text of at most 60 characters, without control characters or the unseen marks that turn the reading direction round |
  | `licence` | the licence's short name (`CC BY-SA 4.0`, `Public domain`), or null when the service states none (Planespotters, Airport-Data: all rights stay with the photographer). Shown after the credit |
  | `licence_link` | the licence's own page (only ever `https://` on `creativecommons.org`, `www.creativecommons.org`, `commons.wikimedia.org` or `www.gnu.org`), or null. The licence name links to it. Commons gives many of these as plain `http://`; the engine hands them on as `https://` |
  | `page` | the photo's own page at the service. The picture and the credit lead there |
  | `source` | the service's name, ready to show: `Planespotters.net`, `Wikimedia Commons`, `Airport-Data.com` (`Test photos` with `--source fake`) |

- **Opening the photo's page.** Always in the PC's own browser, never in
  the window. The picture and the credit are plain links to `page` with
  `target="_blank"` and `rel="noopener"` (never `nofollow`, never
  `referrerpolicy="no-referrer"`: Planespotters' terms ask for a plain
  link), and a click on either sends `POST /api/open` with
  `{"photo": "<object id>"}`: the engine opens the `page` it holds for the
  photo it last answered for that object, as it does for a camera's page;
  the window sends no address. Only if the engine refuses (it no longer
  holds the page) does the window open the link itself, as it opens every
  other `target="_blank"` link. The engine only ever hands out, and only ever opens, a
  `page` on `www.planespotters.net`, `commons.wikimedia.org`,
  `airport-data.com` or `www.airport-data.com`.
- **Where it looks**, stopping at the first hit:

  | For | Step | Asked | With |
  |---|---|---|---|
  | planes | 1 | Planespotters.net, `api.planespotters.net/pub/photos/hex/<hex>` (`/reg/<registration>` when the id is `p:~...`) | the id |
  | planes | 2 | Wikimedia Commons, category `<registration> (aircraft)` | the "Registration" row of the details |
  | planes | 3 | Airport-Data.com thumbnail, by hex together with the registration | both |
  | ships | 1 | Wikimedia Commons, the file named in the ship's Open Waters record | `Source.photo_hints()` |
  | ships | 2 | Wikimedia Commons, the category named in that record; when it holds only sub-categories, the first of them | `Source.photo_hints()` |
  | ships | 3 | Wikidata by IMO number, then the Commons file or category it names | the "IMO" row of the details |

  At most three requests for a plane and five for a ship
  (`SHIP_REQUESTS`), usually one. A ship needs four when everything agrees
  (file, category, its sub-category, Wikidata); when Wikidata names another
  file or category than the ship's record there is one more request, and
  then the look-up stops with what it has, which is remembered like any
  other answer. A
  step is skipped when what it needs is not known: a plane without a
  registration is asked of Planespotters only; Airport-Data is never asked
  by the address alone (it files strangers under junk addresses); a plane
  with neither a real address nor a registration, and a ship with neither an
  IMO number nor a Commons address, asks nobody. Addresses that are not six
  hex digits, or are `000000`, `0000xx` or `ffffff`, are not believed. From a
  Commons category the picture whose name contains the registration or the
  IMO number is taken, else the first; only JPEG, PNG and WebP pictures with
  a stated licence and (where the licence asks for one) a stated author. For
  a ship, a picture whose name carries another ship's IMO number
  ("... IMO 9546617 ...") is passed over, wherever it was named (Wikidata was
  seen to file one ship's picture under her namesake).

  What it needs to know about the object (registration, IMO number, the
  Commons addresses) comes from the feeds' own detail rows and from the
  optional `Source.photo_hints(object_id)`; the photo route and
  `/api/object/<id>` share one description of an object when both are asked
  at once, so a feed is not asked twice. Every ship-photo site and every
  other plane-photo service is left out on its terms (photos.md, "Ruled out").
- **Pictures are never fetched, saved or passed on by the engine.** It asks
  the services for an address and hands that address to the page.
- **Memory.** Every answer, found or not, is kept in memory for 24 hours
  (Planespotters' stated maximum), at most 2,000 of them; reopening a panel
  asks nobody. Nothing of the photo services is written to disk. An answer
  reached while a service earlier in the line could not be asked (paused,
  over its ceiling, too long a queue, no answer) is kept for 10 minutes
  only, found or not: a photo from a later service is second best, and the
  better service gets its turn at the next opening. The page of a photo on
  show can be opened for 24 hours all the same.
- **Being polite.** Per service: never two requests within a second, and our
  own ceilings of 20 a minute and 1,000 a day for Planespotters and
  Airport-Data, 10 a minute and 2,000 a day for Wikimedia Commons, 5 a minute
  and 500 a day for Wikidata. A failure pauses that service for 1, 2, 4 ...
  30 minutes (an answer that cannot be read, however it is broken, and an
  error that Commons writes inside an ordinary answer are failures like any
  other, and the pause grows for them too); a 429 for as long as it says; a refusal (401 or 403) for 5, 10,
  20, then 30 minutes. A paused service is skipped and the next one is tried.
- **What is sent.** Planespotters, Wikimedia Commons and Wikidata get
  `engine.user_agent(with_address=True)`: the app's name and the project's
  public address, which they ask for. Airport-Data gets the plain name.
  Never an email address, never anything about the user. Each look-up does
  tell the service the PC's internet address and which plane or ship was
  looked at.
- **Picture hosts** in the page's `img-src` (`PHOTO_HOSTS` in
  `engine/policy.py`, each with its reason; only with `--source live`):
  `https://t.plnspttrs.net` (Planespotters), `https://thumb.wikimedia.org`
  and `https://upload.wikimedia.org` (Wikimedia Commons: the 500-pixel copy,
  and the original when that is smaller) and `https://airport-data.com`
  (Airport-Data). `connect-src` does not grow. A picture on any other host
  is not handed to the page: that photo counts as not there and the next
  service is tried. Of Airport-Data only an address inside its
  `/thumbnails/` folder is handed on, and none that climbs out of it again
  (`..`, `%`, `//` in the path).
- **Checked against the real services on 2 December 2026**, a dozen single
  requests: Planespotters answered 200 to `MAATS/0.1 (https://github.com/PastFumbler)`
  with one photo (`thumbnail` 200 x 133 and `thumbnail_large` 420 x 280 on
  `t.plnspttrs.net`, `link`, `photographer`; an empty list for an address it
  does not know); Commons answered with `thumburl` on `thumb.wikimedia.org`
  (500 px wide), `descriptionurl`, and Artist, LicenseShortName and
  LicenseUrl; Wikidata by IMO number gave a file name and a category;
  Airport-Data gave one 150 px thumbnail, its page and the photographer. One
  picture from each of the three hosts loaded when asked for the way a page
  on this PC asks (`Referer: http://127.0.0.1:8000/`). The exact answers are
  written out at the top of `engine/photos.py`.
- **`--source fake`**: made-up photos worked out from the object's id alone,
  nothing contacted. The last character of the id, read as a hex digit, modulo
  8, decides: 0 to 2 a landscape picture (600 x 400), 3 a small one
  (150 x 100, with `width` and `height` null, as Airport-Data's thumbnails
  come), 4 a tall one
  (400 x 600), 5 a wide one (900 x 300), 6 no photo (`{"found": false}`), 7 a
  photo whose picture fails to load (`/api/photo-sample/missing.svg` answers
  404). The pictures are drawn by the engine (`/api/photo-sample/...`, each
  with a white line right at its edge, so a test can see that nothing is cut
  off), the
  credit names a made-up photographer (the one of kind 2 has a name as long
  as a real credit gets, so its credit takes two lines), `page` is on `photos.maats.invalid`
  and `source` is `Test photos`. `POST /api/open` opens that made-up page
  like a real one (the tests put a recorder in place of the browser).
- **`--source none`**: always `{"found": false}`, nobody is asked.
- **The window** (`ui/photo.ts`, rules that need no page in `photologic.ts`).
  `<figure id="details-photo">` is the first thing in the body of the object
  form: `#details-photo-stage`, the picture's fixed 3:2 place, and
  `#details-photo-credit` beneath it, which always keeps room for three
  lines (a long credit takes two, the licence one more). So the
  panel does not jump whatever the answer is. `data-state` on the figure
  says what is on show:

  | `data-state` | Shown |
  |---|---|
  | `looking` | "Looking for a photo", from the moment the panel opens |
  | `found` | the picture, whole (`object-fit: contain`; one far smaller than the place, such as a 150 px thumbnail, at its own size instead of blown up). The picture is a plain link to `page`; beneath it the `credit`, itself a link to `page`, then "Licence" and its name (a link when `licence_link` is given; left out when the credit already names the licence) |
  | `none` | the faint outline of a ship or plane and "No photo found", small |
  | `failed` | "The photo did not load" (the credit and its link stay), or "The photo could not be looked up" when the route itself failed or took over 30 s |
  | `idle` | nothing: the panel is closed, or the object is gone |

  The route is asked once per opening of a panel, after the first answer of
  `/api/object/<id>` is on show (never before the words, never again at the
  3-second refresh, never for hover). The picture is loaded off the page and
  put in only once it has arrived. Every opening has a number: an answer or a
  picture that arrives for an object no longer on show is dropped, and the
  question still running is given up. A click on the picture or the credit
  asks the engine to open the photo's page (`POST /api/open`, see above). An
  answer without a credit, with
  a `page` that is not `https://`, or with a `url` that is not `https://`,
  `data:image/` or a path on the engine itself is treated as "none": every
  service's terms need the credit and the link beside the picture. A photo
  that fails never raises the panel's notice.

## News

The layer "news" (off at start, key N): what affects the movement of cargo.
Press headlines, official alerts, chokepoint traffic and the oil price.
`docs/research/news.md` is the research behind every choice here, and is the
more exact text where this section is silent. This section is the contract
the engine side and the window side are built against at the same time;
where it and an older table above disagree (routes, `layers`, bus events,
element ids), this section is right.

- **Three kinds of item.** `press`: a headline from a trade publisher's
  RSS or Atom feed. Planitir - MAATS shows ONLY the headline as published, the
  publisher's name, the age, and a button that opens the article in the PC's
  browser. Never the article's text, never an excerpt, never a machine-made
  summary, never a picture: the engine throws everything else in the feed
  away as it reads it, so none of it can reach the window. `alert`: a notice
  from an official service whose text may be shown in full (GDACS, USGS,
  NOAA/NHC, NGA, FAA and EIA: all six are built; see "What was found" below);
  shown with its own text, its credit and, where it has one, its position.
  `chokepoint`: a plain fact Planitir - MAATS works out itself from IMF PortWatch's
  daily transit counts, shown with the date of the data, the credit, and the
  words that the comparison is calculated by Planitir - MAATS.
- **Left out for good:** GDELT, Google News, Bing News, and every feed that
  news.md marks "Off" or "ruled out". No key, no sign-up, no account.
- **Nothing is fetched until the layer is on, and every request stops when it
  is off.** What the engine already holds stays in its memory while the layer
  is off (so that off and on again within a feed's period asks nobody), but
  none of it is given out: with the layer off the routes below answer as if
  there were nothing. Nothing of the news is ever written to disk.

### The item

```
news item = {"id": "n:gdacs:3f9a1c0b7d2e", "kind": "press|alert|chokepoint",
             "title": "...", "source": "GDACS", "source_id": "gdacs", "also": [],
             "published": 1764600000.0, "data_date": "2026-11-29" | null,
             "tags": ["weather"], "severity": 0,
             "lat": 18.5, "lon": 116.0, "place": "South China Sea" | null,
             "located": "source|fixed|headline" | null, "ping": false,
             "link_site": "www.gdacs.org" | null,
             "text": "..." | null, "credit": "...", "credit_link": "https://..." | null}
ROW       = the same object without "text", "credit" and "credit_link"
PIN       = [id, lat, lon, severity, kind, title]
OIL       = {"brent": 80.25, "previous": 79.9 | null, "date": "2026-11-24",
             "credit": "U.S. Energy Information Administration",
             "link": "https://www.eia.gov/dnav/pet/hist/RBRTED.htm"}
```

| Key | Meaning |
|---|---|
| `id` | `n:<source id>:<hash>`: the id of the source that first gave the item, and 12 lower-case hex digits (the start of the SHA-256 of what makes the item the same item: a press story's link, an alert's own event id at its service, a chokepoint's own id at PortWatch). It always matches `^n:[a-z0-9-]+:[0-9a-f]{12}$` and stays the same for as long as the item is held |
| `kind` | `press`, `alert` or `chokepoint` |
| `title` | plain text, one line, at most 300 characters; markup, control characters and the unseen marks that turn the reading direction round are taken out by the engine. For `press` it is the headline exactly as published otherwise; for `chokepoint` it is the sentence Planitir - MAATS composed ("Suez Canal: 31 ships a day last week, 45 % below the same week a year ago") |
| `source` | the publisher's or service's name, ready to show |
| `source_id` | the id of its status entry (below) |
| `also` | names of other publishers whose feeds carried the same story (see "One story once"); empty otherwise |
| `published` | Unix seconds: when the source says it was published or issued, never in the future; when the source gives no time, when the engine first saw it. For `chokepoint` it is the end of the last day counted |
| `data_date` | `chokepoint` only: the last day the counts cover, `YYYY-MM-DD`; null for the other kinds |
| `tags` | one or more ids from the fixed set below, in that set's order; never empty (`other` when nothing else fits) |
| `severity` | 0 for information, 1 notice, 2 warning, 3 severe. Rules in "Severity" below |
| `lat`, `lon` | degrees, or both null when the item has no position |
| `place` | the place's name ready to show, or null |
| `located` | how the position was obtained: `source` (the official service gave the coordinates), `fixed` (a chokepoint's known position), `headline` (a place named in the headline, found in Planitir - MAATS's own place list), or null when there is no position. The window words these as "Position given by <source>", "Position of the <place>" and "Place named in the headline: <place>" |
| `ping` | true: the item is on the map as a pinging circle. True exactly when it has a position AND is a disruption: an `alert` with `severity` 1 or more (an official item of severity 0, such as a ground delay programme or an earthquake its own service expects no damage from, is in the list with its position and has no circle); a `chokepoint` with `severity` 2 or 3; a `press` item placed by its headline and tagged `strike`, `accident`, `security`, `weather` or `closure`. A true `ping` always comes with `severity` 1 or more and with `lat` and `lon` |
| `link_site` | the host name of the page the engine would open for this item (`POST /api/open`), or null when there is none to open. The window is never given the address itself. A `press` item always has one (a press story without a usable link is not kept) |
| `text` | `alert` and `chokepoint`: the official text in full where the service writes one (NGA's warning, EIA's paragraph, GDACS's description); where its answer is figures and not prose (USGS, NOAA, the FAA) those figures set out in plain lines by Planitir - MAATS; for `chokepoint` Planitir - MAATS's own sentences about the counts. Plain text, line breaks kept as `\n`, at most 4,000 characters (cut at a word, ending "..." when cut). ALWAYS null for `press` |
| `credit` | the line that must be visible with the item, ready to show, plain text. For `press` the publisher's name; for the official kinds what the service asks (`Source: International Monetary Fund, PortWatch. The comparison is calculated by Planitir - MAATS.`, `GDACS. Produced automatically; not for decisions without confirmation.`, `NGA Maritime Safety Information. Not for navigation.` and so on, see news.md) |
| `credit_link` | the service's or publisher's home page, `https://` only, or null. An ordinary `target="_blank"` link in the window |

**Tags** (fixed; the id is on the wire, the label is what the window shows):

| id | Label | id | Label |
|---|---|---|---|
| `strike` | Strike | `accident` | Accident |
| `closure` | Closure | `oil` | Oil and fuel |
| `port` | Port | `trade` | Rates and trade |
| `chokepoint` | Canal or strait | `air` | Air cargo |
| `weather` | Weather and hazards | `other` | Other |
| `security` | Conflict and security | | |

The fixed order is: `strike`, `closure`, `port`, `chokepoint`, `weather`,
`security`, `accident`, `oil`, `trade`, `air`, `other`.

A press headline's tags are given by keyword rules on the title alone
(`engine/news/topics.py`, whole words; the lists are constants there). The
word "strike" gives `strike` only when the words beside it speak of work
("dockers' strike", "on strike"), `security` when they speak of weapons
("drone strike"), `accident` when a ship strikes or hits something solid
("strikes a pier"), and nothing otherwise ("strikes a deal"). "Closes" and
"closing" about a deal, a gap or a year ("closes the acquisition", "closes
in") are not a `closure`. An official
item's tags are given by its source: earthquakes, storms, floods and
volcanoes are `weather`; an FAA item `air` (and `weather` or `closure` as
its reason says); an NGA warning `accident` or `security`; an EIA article
`oil` plus what its title's keywords give; a chokepoint item `chokepoint`.

**Severity.** `press`: 0 unless tagged `strike`, `accident`, `security`,
`weather` or `closure`. Such a disruption is 1 (a notice); it is 2 (a
warning) when it is a `strike` or a `closure`, or a `security` or
`accident` story whose headline says that something has happened (an
attack, a hijacking, an explosion, a sinking, a grounding, a collision,
ships hit). Never 3. `alert`: the service's own level mapped to 0 to 3:
GDACS orange 2, red 3; a tropical storm 2, a hurricane 3; a navigational
warning or an airport ground stop 1; a ground delay programme 0 (routine;
in the list only); an EIA article 0. An earthquake (only magnitude 6.0 and
more is taken) is as severe as USGS's own damage estimate (PAGER) says:
green 0, yellow 1, orange 2, red 3; while USGS has given none, 1 from
magnitude 7.0 and else 0; and at least 1 when a port, strait, canal or
cargo airport of Planitir - MAATS's place list lies within 100 km. Magnitude alone
never makes a circle, and neither does USGS's `tsunami` mark (it is set for
every large earthquake in an ocean region). `chokepoint`:
the average of 7 days counted against the same days a year before:
under 70 % of it is 2, under 50 % is 3, anything else 0 (a plain fact in
the list, not on the map). The exact figures are constants at the top of the
source's file and may be tuned, but the meaning of 0 to
3 and the rule for `ping` are fixed.

### Routes

| Route | Meaning |
|---|---|
| `GET /api/news` | `{"on": bool, "rev": n, "total": n, "items": [ROW, ...], "tags": [[id, label, count], ...], "oil": OIL or null}`. `items` newest first by `published` (ties by `id`). Optional, all combinable: `bbox=w,s,e,n` (only items with a position inside the box; west greater than east spans the 180 degree line), `tag=<id>` (only items carrying that tag), `map=1` (only items with `ping` true), `limit=n` (1 to 300, default 300). `total` is how many items are held before any filter; `tags` always lists all eleven tags in the fixed order with the count of held items carrying each, whatever the filter. While the layer is off: `{"on": false, "rev": 0, "total": 0, "items": [], "tags": [the eleven, each with 0], "oil": null}`. 400 for a malformed `bbox`, an unknown `tag`, or a `map` or `limit` that is not as described |
| `GET /api/news/<id>` | the full item (shape above). 404 when the id is unknown or the layer is off |
| `POST /api/open` | gains a third form, `{"news": "<id>"}`. The body must hold exactly one of `camera`, `photo` and `news` (400 otherwise, with the wanted forms in the error). The ENGINE opens the page it holds for that item in the PC's default browser; 204. 404 when the id is unknown, the layer is off, or the item has no page (`link_site` null); 500 if the browser could not be started |
| `POST /api/layers` | the body may now also hold `"news": bool`; the answer has all five keys |

Which addresses the engine keeps for opening (checked when the item is
read from the feed and once more before anything is opened): `https://` only
(a plain http address is not kept: a press story with one is dropped, an
official item keeps its text and loses its button); it passes
`engine/cameras/links.py`; and its host is one the source itself declares as
its pages' home (`link_hosts`, for example a publisher's own site), so a
feed that has been tampered with cannot send the PC's browser somewhere else.
The engine never fetches an article's page.

`layers` becomes `{"ships", "planes", "cameras", "weather", "news"}`, all
false at start. `LAYERS` in `protocol.py` and `Layers` in `protocol.ts` gain
`news` as the fifth name.

### Websocket message

```
{"t": "news", "rev": 12, "total": 87, "pins": [PIN, ...], "oil": OIL | null}
```

Sent to every window when the held list changes in any way a window could
see (an item came, went or changed; the oil figure changed), at most once
every 5 seconds; after `status` to a window that connects while the layer is
on; and once, at once, when the layer is switched on or off (switched off:
`{"t": "news", "rev": 0, "total": 0, "pins": [], "oil": null}`). `rev` is a
counter that grows by one with every change, and with every switching-on of
the layer (so it is 1 or more whenever the layer is on, and a window that
saw the layer go off and on reads the list again); it is the same number
`GET /api/news` answers; the window reads the list again only when the `rev`
it holds differs and the News tab needs it. `pins` holds every item with
`ping` true, newest first, at most 200; a pin's `title` is the item's title
cut to 120 characters, so that hover needs no request. The list itself never
travels in this message. The protocol version stays 1.

### Status entries and settings

One entry in `sources` per news source, kind `news`, with the same keys as
every entry plus `enabled`. `count` is the items held from it (a story two
publishers carried counts for the one whose telling is kept; for the oil
price 1 or 0), `age` the seconds since it last answered, rounded down to
whole minutes like cameras and weather. `state`: `off` (layer off or source
switched off), `connecting` (first answer not in yet), `live`, `stale` (an
older answer is shown because the last request failed), `error` (nothing to
show, with a plain `detail` line and when it tries again). `credit`, `link`
and `credit_detail` carry what the service asks to be shown; for a press
feed they are the publisher's name, its home page, and "Headlines from
<name>. Planitir - MAATS shows the headline and links to the article."

Source ids with `--source live` (one may be left out on what is found,
and KNOWN-ISSUES then says so; none is added that news.md does not
allow): press feeds `press-gcaptain`, `press-splash247`,
`press-maritime-executive`, `press-marinelink`, `press-seatrade`,
`press-joc`, `press-container-news`, `press-marine-insight`,
`press-air-cargo-news`, `press-stat-times`, `press-oilprice`,
`press-loadstar`; official `gdacs`, `usgs`, `nhc`, `nga`, `faa`, `eia`;
`portwatch` (chokepoints); `oil` (Brent, from the EIA's own page). All
twenty are built and none was left out (see "What was found").

A source that failed and is waiting for its next try keeps saying so when
the layer is switched off and on again: its state is `error` or `stale` with
the reason and "trying again in N min", not `connecting`.

Setting `news_off`: a list of news source ids the user switched off (default
`[]`; every news source is on by default). Checked like `cameras_off`,
takes effect at once (the source's items leave the list). It is one more
key of the `settings` object (`/api/state`, `PUT /api/settings`); any real or
made-up news source id may be named, whatever `--source` is in use; 400 for
an unknown id or one named twice. This round the window offers no switches
for it; it is there for a later sources panel and for removing a publisher
by hand (`"news_off": ["press-loadstar"]` in `settings.json`).

### How the engine fetches (`engine/news/`)

```
engine/news/__init__.py   make_news(choice) -> the store with its sources, or a fake, or nothing
engine/news/model.py      the item, the tags, the caps
engine/news/store.py      the list in memory, one story once, the ceiling, rev, pins, filters
engine/news/base.py       what a news source is: id, label, hosts, link_hosts, period, status
engine/news/fetch.py      the one polite queue every news request goes through
engine/news/feeds.py      reading RSS and Atom safely (headline, link, time; nothing else kept)
engine/news/topics.py     tags by keyword
engine/news/places.py     the place list and the headline matcher
engine/news/sources/*.py  press.py (the feed list), gdacs.py, usgs.py, nhc.py, nga.py, faa.py,
                          eia.py, portwatch.py, oil.py
engine/news/fake.py       the made-up news for --source fake
engine/data/places.json   ports, straits, canals, seas: name, other names, lat, lon, kind
                          ({"name", "names": [...], "lat", "lon", "kind"}; kind is chokepoint,
                          waterway, port, airport or sea; 448 entries)
```

- **Hosts.** Every source names the hosts it may contact (`hosts`) and the
  hosts its links may lead to (`link_hosts`); nothing else is ever asked and
  nothing else is ever opened. A redirect to a host outside `hosts` is not
  followed.
- **Pacing.** One queue for all news requests, one at a time, never two
  within 2 seconds. Each press feed at most every 15 minutes, with
  `If-None-Match` / `If-Modified-Since` when the feed gave an `ETag` or
  `Last-Modified`; USGS every 15 minutes; GDACS, NHC and FAA every 30
  minutes (GDACS "only if changed" too, whenever it gives something to ask
  with); NGA every 6 hours, EIA every 6 hours, the oil price every 6
  hours ("only if changed": the page changes once a week), PortWatch once a
  day (always filtered by chokepoint and date, never
  a bulk download). A failure, a 429 or a refusal backs that source off by
  doubling, from 15 minutes up to 6 hours (a 429 for as long as it says, if
  longer). The pacing belongs to the source, not to one run of it:
  switching the layer off and on does not bring a request forward. A source
  that reads several files (NGA: five) ends its round at the first 429 or
  503 and at the first failure to reach the server at all: it never asks
  the next file of a server that has just asked for a pause.
- **One client.** Every news request is made by the engine's usual client
  (aiohttp) under the rules above. A service that does not answer it is not
  used; there is no second client to get through with.
- **What is sent.** `engine.user_agent()`, the plain name. None of these
  services asks for a contact address; should one be found to, it gets
  `engine.user_agent(with_address=True)` (the project's public address) and
  the source's file says why. Never an email address, never anything about
  the user. No cookies are kept.
- **Everything a feed sends is untrusted.** An answer larger than 2 MB is
  given up (PortWatch 4 MB); at most 60 entries are read from one feed; XML
  is read without external entities or DTD fetching; titles are stripped of
  markup and entities are decoded once; only the title, link and time of a
  press entry are ever kept in memory. A document that declares a DOCTYPE
  or an entity is refused outright, in whatever encoding it is written:
  the bytes are searched AND the XML reader is told to stop at the first
  such declaration; UTF-16 and UTF-32 documents (anything with zero bytes)
  are not read at all. The headline is the entry's own `<title>` (RSS, RSS
  1.0 or Atom), never a `<media:title>` (a picture's caption). A date or a
  number that makes no sense (the year 99999, a time of `NaN`) costs that
  one date or that one item, never the source's whole answer.
- **One story once.** The same link (ignoring its fragment and `utm_`
  parts) is the same item. Two press headlines from DIFFERENT publishers
  published within 48 hours of each other are one story when they share at
  least half of their significant words (at least three words, and half of
  all the significant words the two hold between them; "ships" and "ship"
  count as one word), or, for a long headline and a short one, at least
  four words that make up 55 % of the shorter headline's (three words when
  both headlines were placed at the same spot). The earlier one is kept,
  the other publisher's name goes into its `also`. Two headlines placed at
  two DIFFERENT spots are never one story. One publisher's own two
  headlines are one story only when they are nearly the same (four words in
  common, 60 % of all their words), name the same numbers and lie within 12
  hours; a daily column or a numbered series stays separate. A publisher
  that changes a headline keeps the item's id. The constants are at the top
  of `store.py`. Official items are never merged
  with press items.
- **The ceiling.** At most 300 items held. A press item leaves after 7
  days; an alert leaves when its service no longer lists it as running (and
  after 7 days at the latest, 30 for a storm still running); a chokepoint
  item is replaced by the next day's. When the ceiling is reached the
  oldest `press` items with `ping` false go first (and are not taken in
  again while their feed still carries them).
- **Chokepoints.** Twelve of PortWatch's 28: Suez Canal, Panama Canal,
  Bosporus, Bab el-Mandeb, Strait of Malacca, Strait of Hormuz, Cape of Good
  Hope, Strait of Gibraltar, Dover Strait, Oresund, Taiwan Strait and Korea
  Strait. One item each, at the position PortWatch's own table gives
  (`located: "fixed"`), `link_site` null. Two requests a day: the last 18
  days, and the same seven days 364 days earlier (so that the weekdays
  match). "Last week" in the sentence is the seven days up to the day
  BEFORE the newest day PortWatch lists: the newest day is often still
  being counted (1 ship where every other day has 21 to 69) and is always
  left out; the item's text names the days counted and the day left out,
  and `data_date` is the last day counted. A chokepoint with fewer than
  five of those days counted gets no item; one with no counts of a year before gets the plain count and
  severity 0.
- **Placing a press headline** (`places.py`, rules 1 to 6 of news.md's
  "Placing stories on the map"): the headline only; whole words as written;
  the longest match wins; a country, a continent or a capital used for a
  government gives no position; a place that is part of a ship's or
  company's name gives none; a name that is also an ordinary word or a
  person gives none; two different places in one headline give none. When in
  doubt, no position. `engine/data/places.json` is written by hand from
  general knowledge (a few hundred entries at most) and is ours. Twenty of
  its entries are knowingly rough: "off Bulgaria", "off the Yemeni coast"
  and the like give the sea off that short coast, under a `place` that says
  so ("Sea off Bulgaria (approximate area)"); long or two-sea coasts ("off
  Egypt", "off Somalia") are not in the list. A headline that names one of
  the twelve counted chokepoints stands at the count's own position, so
  that there is one Strait of Hormuz on the map. A port
  whose name is also a country, a capital, an ordinary word or a person is
  in the list only as "Port of ..." (Singapore, Santos, Mobile, Hull). The
  two air-cargo publishers are placed at airports only, and so is any
  headline tagged `air` without `port` or `chokepoint`: a city in an
  air-cargo story means its airport, not its seaport.
- **The oil price.** The US Energy Information Administration's own
  history page of the daily Brent spot price
  (`https://www.eia.gov/dnav/pet/hist/RBRTED.htm`, public domain, no key):
  the newest day with a figure in the page's table, and the one before it
  as `previous`. EIA releases the week's figures once a week, so the price
  is about a week behind and is always shown with its date. Asked every 6
  hours "only if changed"; the whole page (454 kB) is fetched about once a
  week. If the page's layout changes the source says "the page holds no
  price" and the oil line goes missing. (First built on FRED's chart
  download; see "What was found".)
- **The page's policy does not change.** The page loads nothing from any
  news service: no picture, no logo, no frame. `engine/policy.py` gains no
  host.

### What was found (2 December 2026)

Each service was asked once or twice with the plain name
`MAATS/0.1 (desktop tracker)`; the exact answers are written at the top of
each file under `engine/news/sources/`. Where what was built differs from
what this section first said:

| Source | Found | So |
|---|---|---|
| 12 press feeds | every one 200, RSS or Atom, 10 to 77 entries, no entry with a position, every link https on the publisher's own site. Nine give an `ETag` or `Last-Modified` | all twelve are in. JOC's feed has moved to `/rssfeed` and its articles to `joc.com`; STAT Times' feed to `/rss`. JOC sends a header of 8,945 bytes, over aiohttp's usual limit, so the news queue accepts headers up to 64 kB |
| The Loadstar | its licensing page, read again: "You may use our RSS feeds to create links back to our website"; its ban on automated use is about AI training, scraping and data mining | kept, headline and link only |
| GDACS | 200, 56 events, every one `iscurrent: "false"` | built; nothing to show that day, rightly. `text` is GDACS's own description and severity line plus the dates |
| USGS | the "significant" feed held a magnitude 4.4 and missed one of four strong earthquakes | the feed of magnitude 4.5 and more for the past week is used, taking 6.0 and more |
| NOAA/NHC | `CurrentStorms.json` answered `{"activeStorms": []}`: the season was over | the JSON list is used (it gives positions as numbers; the text feeds do not). No storm was seen: read against made-up storms only |
| NGA | `DailyMemLAN.txt` answered 200 with 93 warnings; twenty minutes later the name `msi.nga.mil` no longer resolved, and in the live run it was in `error` | built for all five lists; only the warnings that touch cargo, the 30 newest of 7 days; `link_site` always null. May vanish (the files sit in a folder named `apology_objects`) |
| FAA | 200, XML, three ground delay programmes, no ground stop; its "airport closures" were notes for private aircraft | ground stops AND ground delay programmes at 52 large US airports whose positions Planitir - MAATS holds; closures left out. Terms not read |
| EIA | 200, RSS, 13 articles with a paragraph each | only the articles about oil, fuel and their movement, for 7 days; no position, so never on the map |
| PortWatch | 200 in 3.4 s; counts to 29 November, three days back | as "Chokepoints" above |
| FRED (oil) | FRED's terms welcome apps "through the free API", which needs an account | not used; the EIA page below gives the same figures |
| EIA (oil) | `RBRTED.htm`: 200 to the plain name, 454 kB, `ETag` and `Last-Modified`, the same figures as FRED (24 November: 91.80); robots.txt does not forbid `/dnav/`; EIA's reuse page allows use with an acknowledgment and the date (an open question about the daily spot prices is in "Markets" and in KNOWN-ISSUES) | the oil price is read from here, by the usual client |

### `--source fake` and `--source none`

`none`: the layer can be switched on and nothing happens: no status
entries, `on` true, `total` 0, no pins, `oil` null.

`fake`: nobody is contacted. Four status entries, kind `news`, state `live`
while the layer is on: `fake-press` ("Test press"), `fake-alerts` ("Test
alerts"), `fake-chokepoints` ("Test chokepoints"), `fake-oil` ("Test oil
price"); their credits are empty like the fake fleet's, and the "Test data"
badge shows. The list is the twelve items below, complete at the moment the
layer is switched on (the answer to `POST /api/layers` already has them
behind it) and then unchanged: `rev` is 1 and stays 1 (only a change of
`news_off` moves it on). `published` is the
moment the engine started minus the age given, so ages on screen are steady.
Every press link is on `news.example.com`, `freight.example.org` or
`aircargo.example.net`; `POST /api/open` opens such a made-up address like a
real one (the tests put a recorder in place of the browser).

| id | kind | Title | Source | Age | Tags | Sev. | Position (`located`) | `ping` | `link_site` |
|---|---|---|---|---|---|---|---|---|---|
| `n:fake-press:0000000000a1` | press | Dock workers walk out at the Port of Rotterdam | Example Shipping Daily | 12 min | strike, port | 1 | 51.95, 4.14 "Port of Rotterdam" (headline) | yes | news.example.com |
| `n:fake-press:0000000000a2` | press | Container rates ease on Asia to Europe lanes | Example Freight Wire | 45 min | trade | 0 | none | no | freight.example.org |
| `n:fake-press:0000000000a3` | press | Tanker and bulk carrier collide in the Singapore Strait | Example Shipping Daily (`also`: Example Freight Wire) | 2 h | chokepoint, accident | 1 | 1.20, 103.85 "Singapore Strait" (headline) | yes | news.example.com |
| `n:fake-press:0000000000a4` | press | Air freight volumes rise ahead of the holidays | Example Air Cargo | 3 h | air | 0 | none | no | aircargo.example.net |
| `n:fake-press:0000000000a5` | press | Fuel costs: is $90 < the new normal? Owners & traders disagree | Example Freight Wire | 5 h | oil | 0 | none | no | freight.example.org |
| `n:fake-press:0000000000a6` | press | New cranes arrive at the Port of Mombasa | Example Shipping Daily | 6 h | port | 0 | -4.05, 39.65 "Port of Mombasa" (headline) | no | news.example.com |
| `n:fake-alerts:0000000000b1` | alert | Red alert: tropical cyclone TESTONE in the South China Sea | Test alerts | 20 min | weather | 3 | 18.5, 116.0 "South China Sea" (source) | yes | alerts.example.org |
| `n:fake-alerts:0000000000b2` | alert | Earthquake of magnitude 6.4 east of Honshu | Test alerts | 90 min | weather | 2 | 38.3, 142.4 (source; `place` null) | yes | null |
| `n:fake-alerts:0000000000b3` | alert | Navigation warning: drifting containers west of Gibraltar | Test alerts | 4 h | accident | 1 | 36.0, -6.5 (source; `place` null) | yes | alerts.example.org |
| `n:fake-chokepoints:0000000000c1` | chokepoint | Suez Canal: 31 ships a day last week, 45 % below the same week a year ago | Test chokepoints | 2 days | chokepoint | 2 | 30.46, 32.35 "Suez Canal" (fixed) | yes | null |
| `n:fake-chokepoints:0000000000c2` | chokepoint | Panama Canal: 34 ships a day last week, about the same as a year ago | Test chokepoints | 2 days | chokepoint | 0 | 9.08, -79.68 "Panama Canal" (fixed) | no | null |
| `n:fake-chokepoints:0000000000c3` | chokepoint | Strait of Hormuz: 12 ships a day last week, 68 % below the same week a year ago | Test chokepoints | 2 days | chokepoint | 3 | 26.57, 56.25 "Strait of Hormuz" (fixed) | yes | null |

So: `total` 12; seven pins (a1, a3, b1, b2, b3, c1, c3), in `pins` newest
first; one item of every severity on the map (1: a1, a3, b3; 2: b2, c1;
3: b1, c3). The tag counts are strike 1, closure 0, port 2, chokepoint 4,
weather 2, security 0, accident 2, oil 1, trade 1, air 1, other 0. The
title of a5 holds `<`, `&` and `$` as plain characters on purpose: the
window must show them as written. The `text` of b1 is three short
paragraphs separated by blank lines, the first being "This is made-up test
data."; b2 and b3 have one paragraph each; the chokepoint items have two
lines of counts and the line "Counted to <data_date>."; every press item has
`text` null. Credits: press items their source's name with `credit_link`
`https://<link_site>/`; alerts "Test alerts (made-up data)"; chokepoints
"Test chokepoints (made-up data). The comparison is calculated by
Planitir - MAATS."; both with `credit_link` null. `data_date` of the chokepoint
items is the day two days before the engine started. Oil:
`{"brent": 80.25, "previous": 79.9, "date": <seven days before the start>,
"credit": "Test oil price (made-up data)", "link": null}` (`link` may be
null only here).

### The window

- **The switch.** A fifth button in `#toolbar-left`,
  `.tool[data-layer="news"]`, key N, icon `#i-news`, tip "Show or hide news
  that affects cargo". It behaves like the other four.
- **Bus events** (added to `bus.ts`; `layers:set` may carry `news`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `news` | net | `{rev, total, pins, oil}`: the body of the latest `news` message; with `total` 0 and no pins when the layer is off |
  | `news:hover` | news | `{id, x, y, title, severity, kind, count} | null`: pointer over a circle (`count`: how many items share the spot) |
  | `news:select` | news or ui | `{id, from: "map" | "list", mates?: [id, ...]} | null`: show that item in the News tab; null closes the item view. It never touches `fleet:select` or `camera:select` |

- **The map** (`src/news.ts`, rules that need no page in
  `src/newslogic.ts`). One circle per pin, drawn in the fleet's deck.gl
  overlay UNDER ships, planes and cameras (so those win the pointer), at
  every zoom while the layer is on: a steady dot about 12 px across with a
  dark middle (so that it is not taken for a plane's dot) and a
  ring that grows from it and fades, once every 2.4 seconds. Colour by
  severity (1 yellow, 2 orange, 3 red; the three colours are named in
  `palette.ts`). Pins within 12 px of each other on screen are drawn as one,
  in the colour of the most severe, and a click on it chooses the most
  severe, then the newest. At most 20 rings move at once (the most severe,
  then the newest); the others keep their dot. With
  `prefers-reduced-motion: reduce` no ring moves: each dot gets one still
  ring. The moving ring is not pickable; the dot is, and so is an unseen
  disc of 12 px round it (layer `news-halo`), so that a circle can be
  pointed at where its dot is half covered. A ship, plane or camera
  directly under the pointer still wins. Hover sends `news:hover` and
  `#hover-card` shows the title, the kind in words and "and N more here";
  click sends `news:select` with `from: "map"` and, as `mates`, the other
  items of that circle. When an item is chosen from
  the list (`from: "list"`) and it has a pin that lies outside the view, the
  map eases to it without changing the zoom; it never moves otherwise, and
  never while something is being followed. The chosen pin has a white rim
  (drawn above the ships and planes, like the camera on show, so that it can
  be found in a busy port). All rings move in step: a ring is on its way for
  the first 1.7 seconds of the 2.4 and then rests unseen, which is what makes
  it calm. The dots are handed to the graphics card once and left alone; the
  ring's size and fade are two plain numbers per frame for the whole layer,
  so nothing is worked out per circle. `Fleet.addUnderlay()` takes the news
  first and the cameras second: what is added first lies lowest.
  The cost in frame rate is measured with the fake ships and planes on,
  with and without the news, and written down in KNOWN-ISSUES; the rings
  must not take the map below the screen's rate.
- **For tests** `window.__maats` gains `news`: `news.pins()` gives the PINs
  held, `news.spots()` the circles really drawn as
  `[{id, ids, lat, lon, severity, x, y}]` (x, y in page pixels), and
  `news.moving()` how many rings are being animated (0 with reduced motion).
- **The panel gets two tabs.** `#details` stays the one docked panel on the
  right and gains `data-tab="details|news"`. `data-form="object|camera"`
  keeps its meaning and says which form the Details tab holds.

  | Element | What it is |
  |---|---|
  | `#dock-tabs` | the tab bar (`role="tablist"`), first thing in `#details`. Hidden while the News layer is off: the panel then looks and behaves exactly as before |
  | `#tab-details`, `#tab-news` | the two tabs (`role="tab"`, `aria-selected`); `#tab-news-count` inside the second is `total` |
  | `#details-empty` | on the Details tab when nothing is tracked and no camera is on show: "Nothing is selected. Click a ship, a plane or a camera on the map." |
  | `#dock-handle` | a small button at the right edge of the map, "News" and the count (`#dock-handle-count`), shown only while the News layer is on and `#details` is hidden; it opens the panel on the News tab |
  | `#newspanel` | everything of the News tab (class `tab-news`; the existing parts are shown only with `data-tab="details"`) |
  | `#newspanel-oil` | the header line "Brent 80.25 USD a barrel, 24 Nov" with the change from `previous`; the credit as its tooltip and as a link; hidden when `oil` is null |
  | `#newspanel-filters` | one button per tag that has items, `data-tag="<id>"`, and "All" with `data-tag=""`; one is chosen at a time (`aria-pressed`) |
  | `#newspanel-onmap` | the switch "On the map only" (`aria-pressed`) |
  | `#newspanel-list > li.news-top` | only over the whole list (no topic chosen, "On the map only" off) and only when there is something to put in it: the block "Most serious on the map", at most five buttons `.news-top-row` with `data-top="<id>"` and `data-severity`, for the items with `ping` true and `severity` 2 or 3, the most severe first and then the newest; one line each (glyph, title, age). They are NOT rows of the list: every one of them also stands in the newest-first list below. A click chooses the item like a row does |
  | `#newspanel-list` | the list (`ul`), newest first. Each row is `li > button.news-row` with `data-news="<id>"`, `data-kind`, `data-severity` and `data-onmap="true|false"`, holding `.news-title`, then one line `.news-facts` with `.news-source` (with "also in ..." when `also` is not empty), `.news-age` and `.news-tags` (for an `alert` or a `chokepoint` the first chip says so: "Official alert", or "Official report" for an `alert` of severity 0, and "Traffic count"), and, when `ping` is true, the marker glyph `.news-pin` (a dot with its ring, in the severity's colour; rows on the map also carry that colour on their left edge) |
  | `#newspanel-empty` | one line in place of the list: "Fetching the news" until the first list is in, "No news at the moment", or "Nothing matches these filters" |
  | `#newspanel-item` | the item view, in place of the list while an item is chosen; `data-kind`, `data-news="<id>"` |
  | `#newsitem-back` | back to the list (also Esc) |
  | `#newsitem-also` | only for an item whose circle or whose very place (within 0.05 degrees) holds other items: the heading "Also at this spot on the map" and a list `#newsitem-also-list` of buttons `.news-mate` with `data-mate="<id>"`, each the other item's title; a click shows that item. Empty and hidden otherwise |
  | `#newsitem-kind` | what the item is, in words: "Press headline", "Official alert" ("Official report" for an `alert` of severity 0), or "Ship traffic count", and for an item on the map its severity ("notice", "warning", "severe") with the marker glyph |
  | `#newsitem-title`, `#newsitem-meta` | the title; source, age and tags |
  | `#newsitem-place` | how it was placed, in the words given under `located`; hidden without a position |
  | `#newsitem-text` | the `text`, for `alert` and `chokepoint` only (line breaks kept); hidden for `press` |
  | `#newsitem-open` | the button "Open at <link_site>"; hidden when `link_site` is null. It sends `POST /api/open` with `{"news": id}` and nothing else: the window is never sent anywhere and holds no address |
  | `#newsitem-note` | `press` only, one quiet line: "The article opens in your browser. Planitir - MAATS shows only the headline." |
  | `#newsitem-credit` | the `credit`, a link when `credit_link` is given; for `chokepoint` also "Data to <data_date>" |
  | `#newsitem-notice` | what went wrong ("The engine did not answer", "This item is no longer in the news", "The browser could not be opened") |
  | `#newspanel-close` | closes the News tab's side of the panel (also Esc from the list) |

  The ids `#news`, `#news-time` and `#news-text` in the top strip are the
  older "Latest" line about ships and planes arriving (`fleet:news`); they
  stay as they are and have nothing to do with this layer.
- **Which tab is in front, and when the panel is open.** The panel is open
  when a ship or plane is tracked, a camera is on show, or the news side is
  open. The news side opens when the user switches the layer on, presses
  `#dock-handle` or `#tab-news`, or chooses an item (`news:select`); it
  closes with `#newspanel-close`, with Esc from the list, and when the layer
  goes off. Rules that must hold:
  1. Clicking a ship, plane or camera (`fleet:select` or `camera:select`
     with an id) always brings the Details tab to the front, as before.
  2. `news:select` with an id brings the News tab to the front and does
     nothing else: whatever is tracked stays tracked, its panel is there
     again under the Details tab, the map keeps following it.
  3. A `news` message, a new list, a status change or a reconnect never
     changes the tab, never opens the panel and never closes an item view,
     except that an item no longer held shows `#newsitem-notice`.
  4. Switching the layer on opens the News tab only when nothing is tracked
     and no camera is on show; otherwise the tab bar appears and Details
     stays in front.
  5. Esc acts on the tab in front. On News: from the item view back to the
     list; from the list, close the news side (then Details is in front if
     something is tracked, else the panel hides). On Details: exactly as
     today. Esc on the News tab never stops the tracking.
  6. With the layer off there is no tab bar, no handle, and `data-tab` is
     `details`.
  7. When the tracking ends or the camera
     closes while the news side is open, the News tab comes to the front,
     since Details has nothing left to show; with the news side closed the
     panel hides as before.
  8. Esc on the Details tab while it shows
     `#details-empty` closes the news side, so that the panel can always be
     put away with Esc.

  These rules are one small function without a page, `dockStep` in
  `src/newslogic.ts`, with a test for each; `ui/newstabs.ts` feeds it what
  happens and puts the outcome on the page; `ui/newspanel.ts` is the list
  and the item view. `ui/details.ts` no longer hides or shows `#details`
  itself: it tells `newstabs.ts` whether it has something to show. Esc in
  `ui/shortcuts.ts` asks the news first (after the list of camera sources):
  with the News tab in front the news handles it, otherwise everything is as
  it was.
- **The list is read** from `GET /api/news` (no options: the window filters
  the at most 300 rows itself) when the news side opens and whenever a
  `news` message brings another `rev` while it is open; the item view reads
  `GET /api/news/<id>` once when an item is chosen. Ages are counted on the
  engine's clock and written as "12 min", "3 h", "2 days" ("now" under a
  minute, "1 day" from 24 hours). A list the engine answers with `on: false`
  (the switch was flipped a moment before) or does not answer at all is asked
  for again after 4 seconds while the News tab is still in front.
- **The window checks what arrives once more** (`cleanRow`, `cleanItem`,
  `cleanPins`, `cleanOil` in `src/newslogic.ts`): an id that does not match
  the pattern, an unknown kind or an empty title is not a row; unknown tags
  are dropped and the labels shown are the window's own; a `ping` without a
  position or a severity is no circle; `link_site` must be a plain host name
  or there is no button; `credit_link` and the oil `link` become links only
  when they are `https://`; and a `press` item's `text` is thrown away
  whatever was sent.
- **Nothing a feed sent is ever put into the page as markup**: `textContent`
  only, never `innerHTML`; no address from the news is ever an `href`, a
  `src` or a place the window goes to, except `credit_link` and the oil
  `link`, which are `https://` or left out.
- **The bottom strip** has ONE "News" light for all news sources together
  (as for cameras), with the publishers and services named in its tooltip.
  The official sources that hold items are named in the credits panel, in
  its News group, by their `credit_detail` and `link` (PortWatch's and the
  EIA's are there whenever their data is on show; the News panel itself
  also names the source beside each item and beside the oil price);
  publishers are named beside their own headlines, and in the credits panel
  under "Headlines from:". See "The credits panel".

## Markets

The layer "markets" (off at start, key M): a slim ribbon along the bottom of
the window with the figures that move the cost of moving cargo: oil and fuel
prices and the US dollar. `docs/research/markets.md` is the research behind
every choice here. This section is the contract the engine side and the
window side are built against at the same time; where it and an older table
above disagree (routes, `layers`, bus events, element ids, the bottom
strip's credits), this section and "The credits panel" are right and the
older text is to be brought in line.

- **No figure is live, and none is shown as if it were.** The exchange rates
  are a working day old; the energy prices and the dollar index are released
  once a week. Every figure carries its date and the ribbon always shows it.
- **Nothing is fetched until the layer is on, and every request stops when
  it is off.** What the engine holds stays in its memory while the layer is
  off (so that off and on again within a source's period asks nobody), but
  none of it is given out. Nothing of the markets is ever written to disk.
- **No key, no sign-up, no account.** Left out for that or for their terms:
  EIA's API, FRED, every live quote, bunker prices and every freight index
  (markets.md, "Left out").
- **An open question about EIA's terms.** EIA republishes its daily spot
  prices from a data company (LSEG, formerly Refinitiv), and its reuse page
  has a "Protected materials" clause for material others license to it.
  Whether that touches these figures is not known (markets.md, EIA). The
  credits therefore name EIA and the date, as EIA asks, and never say
  "public domain" of them; settling it means asking EIA, which is the
  owner's to do.
- **The page fetches nothing itself.** `engine/policy.py` gains no host.

### The figure

```
FIGURE = {"id": "brent", "short": "Brent", "name": "Brent crude oil, spot price (Europe, FOB)",
          "group": "energy|currency",
          "value": 91.8, "unit": "USD/bbl", "decimals": 2,
          "previous": 91.2 | null, "previous_date": "2026-11-23" | null,
          "change": 0.6 | null, "change_pct": 0.66 | null,
          "date": "2026-11-24", "age_days": 8, "age": "new|days|old",
          "credit": "Source: U.S. Energy Information Administration (24 Nov 2026)",
          "credit_link": "https://www.eia.gov/dnav/pet/hist/RBRTED.htm" | null,
          "source": "U.S. EIA", "source_id": "eia-prices", "note": "..." | null}
```

| Key | Meaning |
|---|---|
| `id` | fixed, from the table below; matches `^[a-z0-9-]{1,24}$` |
| `short` | the name on the ribbon, at most 12 characters |
| `name` | the full name, for the card and the credits |
| `group` | `energy` or `currency`; the ribbon puts a small gap between the two |
| `value` | a finite number, rounded by the engine to `decimals` places |
| `unit` | ready to show, from the table below. For a currency it is the currency bought with ONE US dollar, so "up" always means a stronger dollar |
| `decimals` | how many places the window writes `value`, `previous` and `change` with (0 to 4) |
| `previous`, `previous_date` | the figure of the working day before `date` that has one, and that day; both null when the source gives none |
| `change` | `value - previous` as both are shown (each rounded to `decimals` places), rounded again to `decimals`; 0 when they are equal; null without a `previous`. The engine keeps the source's numbers unrounded until this moment, so the change is never the sum of two roundings |
| `change_pct` | the same change in per cent of `previous`, two places, worked out from the source's own unrounded numbers; 0 when `change` is 0; null without a `previous` |
| `date` | the day the figure is FOR (`YYYY-MM-DD`), as the source says; never the day it was fetched |
| `age_days` | whole days from `date` to today, on the engine's clock in UTC; never negative |
| `age` | `new` (0 to 3 days: a daily figure, a weekend allowed for), `days` (4 to 10: the usual lag of a weekly release), `old` (11 or more: later than its source normally runs). The engine works it out afresh for every answer and message |
| `credit` | the line the source asks for, plain text, ready to show (EIA's carries the figure's own date, as EIA's acknowledgment asks) |
| `credit_link` | the source's own page for this figure, `https://` only, or null |
| `source`, `source_id` | the source's short name, and the id of its status entry |
| `note` | one plain sentence the user should know, or null ("A US wholesale price, not a bunker price.", "Recalculated per US dollar by Planitir - MAATS.", "Fetched through Frankfurter (frankfurter.dev).") |

The ten figures with `--source live`, in the fixed order they are always
given in (a figure the engine does not hold is simply not in the list; the
order of the others stays):

| # | `id` | `short` | `name` | `unit` | `decimals` | `group` | Source |
|---|---|---|---|---|---|---|---|
| 1 | `brent` | Brent | Brent crude oil, spot price (Europe, FOB) | `USD/bbl` | 2 | energy | `eia-prices` |
| 2 | `wti` | WTI | WTI crude oil, spot price (Cushing, Oklahoma, FOB) | `USD/bbl` | 2 | energy | `eia-prices` |
| 3 | `natgas` | Nat gas | Natural gas, Henry Hub spot price | `USD/MMBtu` | 2 | energy | `eia-prices` |
| 4 | `diesel` | Diesel | Diesel, New York Harbor ultra-low-sulfur No 2, spot price | `USD/gal` | 3 | energy | `eia-prices` |
| 5 | `jet` | Jet fuel | Jet fuel, US Gulf Coast kerosene-type, spot price (FOB) | `USD/gal` | 3 | energy | `eia-prices` |
| 6 | `usd-eur` | USD/EUR | Euros for one US dollar | `EUR` | 4 | currency | `ecb-fx` |
| 7 | `usd-gbp` | USD/GBP | British pounds for one US dollar | `GBP` | 4 | currency | `ecb-fx` |
| 8 | `usd-jpy` | USD/JPY | Japanese yen for one US dollar | `JPY` | 2 | currency | `ecb-fx` |
| 9 | `usd-cny` | USD/CNY | Chinese yuan for one US dollar | `CNY` | 4 | currency | `ecb-fx` |
| 10 | `usd-index` | USD index | US dollar index, broad (January 2006 = 100) | `index` | 2 | currency | `fed-dollar` |

Diesel and jet fuel have three places because EIA publishes them with
three: value, previous value and change are then exactly EIA's.

Credits (`credit`, word for word): EIA `Source: U.S. Energy Information
Administration (24 Nov 2026)`, the date being the figure's own `date`;
ECB `Source: European Central Bank, euro foreign exchange reference rates.
Recalculated per US dollar by Planitir - MAATS.`; Fed `Source: Board
of Governors of the Federal Reserve System (H.10).` `diesel` and `jet` carry
the note "A US wholesale price, not a bunker price."; the four exchange
rates carry no note unless Frankfurter was used.

A figure may be left out on what is found (KNOWN-ISSUES then says so);
none is added that markets.md does not keep.

### Route, websocket message, layer

| Route | Meaning |
|---|---|
| `GET /api/markets` | `{"on": bool, "rev": n, "figures": [FIGURE, ...]}`, in the fixed order. While the layer is off: `{"on": false, "rev": 0, "figures": []}` |
| `POST /api/layers` | the body may now also hold `"markets": bool`; the answer has all six keys |

```
{"t": "markets", "rev": 3, "figures": [FIGURE, ...]}
```

The whole list travels in the message (ten small objects), so the window
never needs the route to draw the ribbon; the route is there for a window
that wants to ask, and for tests. Sent to every window when a figure came,
went or changed in any key (a new `age` counts: the engine looks every 30
seconds, so a figure grows a day older within half a minute of midnight
UTC), at most once every 5 seconds; after `status` (and after `news`) to a
window that connects while the layer is on; and once, at once, when the
layer is switched on or off (switched off: `{"t": "markets", "rev": 0,
"figures": []}`). `rev` grows by one with every change and with every
switching-on, so it is 1 or more whenever the layer is on. The protocol
version stays 1.

`layers` becomes `{"ships", "planes", "cameras", "weather", "news",
"markets"}`, all false at start. `LAYERS` in `protocol.py` and `Layers` in
`protocol.ts` gain `markets` as the sixth name. There is no setting for
the markets this round.

### Status entries

Kind `markets`, with the same keys as every entry. With `--source live`:

| `id` | `label` | `credit` (short) | `link` | `credit_detail` |
|---|---|---|---|---|
| `eia-prices` | EIA energy prices | U.S. EIA | `https://www.eia.gov/petroleum/` | Source: U.S. Energy Information Administration, oil, gas and fuel spot prices. Daily figures, released once a week, so up to about a week behind; each figure carries its date. |
| `ecb-fx` | ECB exchange rates | ECB (recalculated) | `https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html` | Exchange rates: European Central Bank, euro foreign exchange reference rates, recalculated per US dollar by Planitir - MAATS. One figure each working day; for information only. |
| `fed-dollar` | Fed dollar index | Federal Reserve | `https://www.federalreserve.gov/releases/h10/current/default.htm` | Broad dollar index: Board of Governors of the Federal Reserve System, release H.10 (public domain). Daily figures, released once a week. |

`count` is the figures held from the source, `age` the seconds since it
last answered, rounded down to whole minutes. `state`: `off` (layer off),
`connecting` (no answer yet), `live`, `stale` (its last round failed or
failed in part and it still holds a figure: a figure on show is then from
an older answer, or one of its figures has gone missing; `detail` names the
page), `error` (its last round failed and it holds nothing), both with a
plain `detail` line that says when it tries again. The Brent page failing
in the News layer's hands makes `eia-prices` `stale` in the same way. A source that failed
and is waiting keeps saying so when the layer goes off and on again. When
the exchange rates came through Frankfurter, `ecb-fx` says so in `detail`
("The ECB could not be reached; the same rates were fetched through
Frankfurter") and adds "Fetched through Frankfurter (frankfurter.dev)." to
its `credit_detail`.

### How the engine fetches (`engine/markets/`)

```
engine/markets/__init__.py   make_markets(choice, news) -> the store with its sources, a fake, or nothing
engine/markets/base.py       the ten figures (SPECS), a reading, the FIGURE, what a source is
engine/markets/store.py      the figures in memory, rev, ages, status, the message
engine/markets/eia.py        the four sibling pages of Brent's, read with the news's own reader
engine/markets/fx.py         the ECB's rates per dollar; Frankfurter as the stand-by
engine/markets/fed.py        the broad dollar index from the H.10 page
engine/markets/fake.py       the made-up figures for --source fake
```

(Built as the package above. As built, on 2 December 2026, all ten figures
are kept; none was left out.)

- **Brent is read in ONE place.** `engine/news/sources/oil.py` stays the
  only reader of the Brent page, and there is ONE `OilPrice` object in the
  engine: the news store's. `make_markets` is handed the news store and
  takes that object from it; it never builds a second. What the News panel
  shows (`oil` in the `news` message and route) and the `brent` figure are
  both made from that object's one held answer, so value, previous value
  and date are the same at every moment. Its pacing (`next_at`, the
  `ETag`, the back-off) lives on the object: with both layers on the page
  is asked once per period, never twice, and never by both stores at the
  same moment (two callers of `OilPrice.fetch` at one moment make one
  request: the second waits and shares the first's outcome). With only
  Markets on, the markets store runs it and the
  news's own status entry `oil` stays `off`. The moment the News layer
  stops asking the page (it goes off, or `oil` is switched off in
  `news_off`) the markets store takes it over, and the other way round;
  `news.runs(source)` says who has it. The back-off arithmetic is one pair
  of functions (`note_answer`, `note_failure` in `engine/news/store.py`)
  used by both stores. `news_off: ["oil"]` takes
  Brent out of the News panel only. `--source fake`: the same promise, the
  made-up figure of the fake news (80.25, 79.9, seven days before the
  start).
- **The sibling pages** are read with `read_prices` from that same file
  (it read all four unchanged on 2 December 2026): the newest day with a
  figure is the value, the day with a figure before it the previous value.
- **One queue.** Every markets request goes through the news's one polite
  queue (the same `Fetcher` object: one request at a time, never two within
  2 seconds, only declared hosts, redirects only to declared hosts, size
  caps, no cookies, `engine.user_agent()`, never an email or anything about
  the user). There is no second client. Each store says `fetcher.join()`
  when its layer comes on and `fetcher.leave()` when it goes off; the
  connections are closed when the last one has left, so the News layer
  going off never cuts a markets request half-way (which would otherwise
  look like "the ECB cannot be reached").
- **Hosts.** `eia-prices`: `www.eia.gov`. `ecb-fx`: `www.ecb.europa.eu` and
  `api.frankfurter.dev`. `fed-dollar`: `www.federalreserve.gov`. Nothing
  else is ever asked. The window is never given an address to fetch.
- **Addresses.** In markets.md, "Kept": four EIA pages beside Brent's; the
  ECB's `eurofxref-hist-90d.xml` (the newest day and the one before it);
  the Fed's `releases/h10/current/default.htm` (the row "BROAD", the last
  two columns that are not "ND", the year from the release date).
- **Pacing, fitted to how often each figure really changes.** Each EIA page
  every 6 hours "only if changed" (`If-None-Match` / `If-Modified-Since`;
  they change once a week). The ECB's file every 4 hours with
  `If-Modified-Since` (it changes once a working day). The Fed's page every
  12 hours with `If-Modified-Since` (once a week). A failure, a 429 or a
  refusal backs that source off by doubling, from 15 minutes up to 6 hours
  (a 429 for as long as it says, if longer). The pacing belongs to the
  source, not to one run of it: switching the layer off and on brings no
  request forward. A source of several pages (EIA) ends its round at the
  first 429 or 503 and at the first failure to reach the server; any other
  trouble with one page (a 404, a 500, a page without its table) costs
  that page only: the others are still read, and the four sibling pages
  then back off together and the source says which page it was. The Brent
  page keeps its own clock and its own back-off on its object (so that it
  is one clock for both layers); the four sibling pages share the
  source's. A round in which only the Brent page was due neither clears
  nor adds to the sibling pages' back-off or their word on what is wrong:
  a sibling page that keeps failing waits 15 minutes, then twice as long
  each time up to 6 hours, whatever the Brent page does meanwhile. All three services were asked a second
  time "only if changed" on 2 December 2026 and each answered "not
  modified" (304).
- **The stand-by.** Only when the ECB cannot be reached at all (a
  certificate or connection failure, as seen once on 2 December 2026, or
  no answer within the queue's 40 seconds; not a 429, a 503 or any other
  answer of the ECB's; the queue marks such a failure `unreachable`) the same round asks
  `https://api.frankfurter.dev/v1/<ten days back>..?base=USD&symbols=EUR,GBP,JPY,CNY`
  once: the same rates, already per dollar. The figures then carry the
  Frankfurter note. The ECB is tried first again next time (at its usual 4
  hours: the stand-by having answered is not a failure). When the stand-by
  fails too, the ECB's failure is the one told and backed off from.
- **Everything a service sends is untrusted.** An answer over 1 MB is
  given up (the ECB's and the Fed's over 512 kB, the stand-by's over 64
  kB); XML is read without
  DOCTYPE, entities or external fetching (the news's own guard); a number
  counts only when it is plain digits with an optional decimal point
  ("91.80"; never "9e2", "1_0", "inf" or "nan"), and it costs that one
  figure, never the source's whole answer, when it lies outside the band
  the figure can have or further from the figure before it than a day can
  move it (`SPECS` in `engine/markets/base.py`: oil 5 to 400 US dollars a
  barrel and at most twice or half the day before; natural gas 0.3 to 80
  and six times; diesel and jet fuel 0.3 to 15 and twice; USD/EUR and
  USD/GBP 0.3 to 3, USD/JPY 50 to 500, USD/CNY 3 to 20, each within a
  factor of 1.25 of the day before, either way; the dollar index 50 to 250
  and a factor of 1.15). A date in the
  future (UTC) or one that cannot be read costs the figure too. The source
  then says which figure it left out and why. When a page's layout changes
  the source says "the page holds no figure" and the figure goes missing.
  Planitir - MAATS never guesses a figure and never shows an older one as newer: when
  the newest day's number cannot be used, the day before is NOT shown in
  its place. `brent` is checked in `oil.py` itself, by the same rules
  (plain digits, 5 to 400, a day after today is no day, at most twice or
  half the price before it), so that the News panel's oil line and the
  ribbon are protected alike and still cannot differ: a Brent figure that
  cannot be believed is shown in neither.
- **What a refusal repeats.** When a service redirects to a host that is
  not one of the source's, the refusal names that host, cut to its first
  60 characters, so that a server's text never fills a status line.

### `--source fake` and `--source none`

`none`: the layer can be switched on and nothing happens: no status entry,
`on` true, `rev` 1, no figures.

`fake`: nobody is contacted. One status entry, kind `markets`, id
`fake-markets`, label "Test markets", state `live` while the layer is on,
`count` 10, credits empty like the fake fleet's (so the "Test data" badge
shows). The ten figures below are complete at the moment the layer is
switched on (the answer to `POST /api/layers` already has them behind it)
and never change: `rev` is 1 and stays 1. Dates are counted back from the
UTC day the engine started, and `age_days` and `age` are counted against
that same day, so they stay as written for as long as the engine runs.
Every `credit` is "Test markets (made-up data)", every `credit_link` null,
`source` "Test markets", `source_id` `fake-markets`; `short`, `name`,
`unit`, `decimals` and `group` are those of the live table.

| `id` | `value` | `previous` | `change` | `change_pct` | `date` (days back) | `previous_date` | `age` | `note` |
|---|---|---|---|---|---|---|---|---|
| `brent` | 80.25 | 79.9 | 0.35 | 0.44 | 7 | 8 | `days` | null |
| `wti` | 76.1 | 77.0 | -0.9 | -1.17 | 7 | 8 | `days` | null |
| `natgas` | 3.3 | 3.3 | 0 | 0 | 7 | 8 | `days` | null |
| `diesel` | 2.45 | 2.41 | 0.04 | 1.66 | 7 | 8 | `days` | "This is made-up test data." |
| `jet` | 2.2 | null | null | null | 7 | null | `days` | null |
| `usd-eur` | 0.92 | 0.915 | 0.005 | 0.55 | 1 | 2 | `new` | null |
| `usd-gbp` | 0.78 | 0.7825 | -0.0025 | -0.32 | 1 | 2 | `new` | null |
| `usd-jpy` | 150.25 | 149.75 | 0.5 | 0.33 | 1 | 2 | `new` | null |
| `usd-cny` | 7.1 | 7.09 | 0.01 | 0.14 | 1 | 2 | `new` | null |
| `usd-index` | 120.5 | 121.0 | -0.5 | -0.41 | 12 | 13 | `old` | null |

So: five figures up (`brent`, `diesel`, `usd-eur`, `usd-jpy`, `usd-cny`),
three down (`wti`, `usd-gbp`, `usd-index`), one unchanged (`natgas`), one
with no previous value (`jet`); every `age` class is there. `brent` is the
fake news's oil figure: with News on as well, `#newspanel-oil` and the
ribbon say 80.25, from 79.9, for the same day.

### The window

- **The switch.** A sixth button in `#toolbar-left`,
  `.tool[data-layer="markets"]`, key M, icon `#i-markets`, tip "Show or hide
  oil prices and the dollar, in a ribbon at the bottom". Under its name it
  says how many figures are held, or "loading" while there are none and a
  markets source is `connecting`. It behaves like the other five.
- **Bus events** (added to `bus.ts`; `layers:set` may carry `markets`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `markets` | net | `{rev, figures}`: the body of the latest `markets` message, already checked; `rev` 0 and no figures while the layer is off (net sends that itself the moment the layer goes off, and drops a message that arrives after it) |
  | `market:select` | ui | `{id} | null`: the figure whose card is pinned open, or null when it is put away. It touches nothing else |

- **The ribbon** (`ui/ribbon.ts`; the rules that need no page in
  `src/marketlogic.ts`):

  | Element | What it is |
  |---|---|
  | `#markets` | the ribbon: one line, the full width of the window, directly above `#strip-bottom` (`role="region"`, `aria-label="Market figures"`). `hidden` while the layer is off, and then it takes no room: the map has the height back. `data-ticker="true|false"` says whether the figures are shown as a ticker (they do not fit), `data-moving="true|false"` whether the ticker is running at this moment. At its left end stands its own sign (`.markets-label`: the Markets icon and, above 1250 px, the word) |
  | `#markets-track` | the list (`ul`) of figures inside the ribbon's window `#markets-view`. While it is a ticker, `data-round` is the length of one round in pixels |
  | `#markets-back`, `#markets-on` | two small arrow buttons at the two ends of `#markets-view`, shown ONLY while the list stands still (less motion was asked for) and holds more figures than fit; `#markets` then carries `data-more="true"` and the ends of the list fade as a running ticker's do. Each brings the next figures on its side into sight and is greyed out (`disabled`) at its end of the list. Without them six of the ten figures would be out of sight at 1366 px with nothing to say so |
  | `button.market` | one figure, in `#markets-track > li`: `data-figure="<id>"`, `data-group`, `data-dir="up|down|flat|none"` (`none`: no previous value), `data-age="new|days|old"`. It holds `.market-name` (`short`), `.market-value` (`value` with `decimals` places), `.market-unit` (`hidden` where the short name already says the unit: "USD/EUR 0.9200", not "USD/EUR 0.9200 EUR"; the card always gives it), `.market-change` (an arrow up or down in `.market-arrow`, then the change with its sign and the per cent: "+0.35 (+0.44 %)" after the up arrow, "-0.90 (-1.17 %)" after the down arrow, and "unchanged" after an equals sign for `flat` (not "0.00", which reads as a figure); empty for `none`), `.market-date` (a `time` element: "24 Nov"; with the year when it is not this year's). `aria-pressed` says whether its card is pinned. Its `aria-label` says all of it in words ("Brent, 80.25 US dollars a barrel, up 0.35 since the day before, figure of 24 November"; a figure of age `old` adds "older than usual") |
  | `#markets-empty` | in place of the list: "Fetching the market figures" until the first figures are in, "No market figures at the moment" when the sources answered with nothing |
  | `#markets-sources` | at the right end of the ribbon, never moving: "Sources: U.S. EIA, ECB (recalculated), Federal Reserve" (the `credit` of each markets status entry that holds figures; where no entry gives one, as with the made-up figures, the `source` the figures themselves carry: "Sources: Test markets"), a button that opens the credits panel at its Markets group, and puts a pinned card away first (the card would lie over the very credits it opens; the panel gives the same credit in full). Hidden while there are no figures. This is what keeps the acknowledgment in sight beside the figures |
  | `#market-card` | the card of one figure, standing on the ribbon above its figure: `#market-card-name` (`name`), `#market-card-value` (value and unit), `#market-card-date` ("Figure of 24 November 2026", and for `days` and `old` how many days ago that is; `old` adds "Later than this source usually runs"), `#market-card-previous` ("Before: 79.90 on 23 November 2026", or "No earlier figure"), `#market-card-note` (`note`; hidden when null), `#market-card-credit` (`credit`, a link when `credit_link` is `https://`). `data-figure="<id>"`, `data-pinned="true|false"`, `hidden` when no figure is pointed at or pinned. It stands wholly inside the window at every width. While it is only pointed at it never takes the pointer; pinned, its text can be marked and its link clicked |

  The date is part of every figure at every width and is never dropped to
  make room. A figure of age `days` shows its date in the ordinary text
  colour instead of the dim one; `old` is dimmed as a whole and its date
  carries the warning colour. Up and down have two colours named in the
  stylesheet, and never colour alone: the arrow and the sign say the same.
- **Hover, focus and click.** Pointing at a figure, or reaching it with
  the keyboard, shows its card; leaving takes it away. A click (or Enter)
  pins the card (`market:select` with the id): it stays until Esc, a click
  elsewhere, a click on the same figure, or the layer going off
  (`market:select` null). A pinned card never changes what is tracked, the
  camera on show, or the Details and News tabs.
- **Only the keyboard is ever "in" the ribbon.** A figure clicked with the
  mouse does not keep the focus (it is let go at once), so no focus box
  rides along with the ticker. When the list is built again (new figures,
  another width, midnight UTC) a focus that is given back to the same
  figure is NOT taken for the keyboard arriving: the keyboard counts as in
  the ribbon afterwards only if it was before. So a card never comes up by
  itself and the ticker never waits for nobody.
- **The ticker.** When the figures fit the ribbon they stand still, the
  energy group first. When they do not (ten figures do not at 1366 px), the
  track moves slowly to the left as a ticker, about 40 px a second, in an
  endless loop: the list is followed by one copy of itself (`li` with
  `data-copy="true"`, `aria-hidden="true"`, its buttons out of the tab
  order), so tests count `button.market` outside `[data-copy]`. It is ONE
  CSS animation of the track's `transform`, which the browser runs off the
  page's own thread: no script runs per frame, nothing is laid out again,
  and the map's frame rate is the same with the ribbon on (measured with
  the fake ships and planes, written into KNOWN-ISSUES). It pauses while
  the pointer is over the ribbon, while the keyboard is in it, and while a
  card is pinned. Half the round is out of sight at any moment, so nobody
  is made to wait for a figure: while the pointer holds the ticker the
  wheel pushes the figures along, forwards or backwards, round and round
  (it sets where the one animation stands; it never zooms the map), and a
  figure reached with Tab or the arrow keys is brought into sight in the
  same way. With `prefers-reduced-motion: reduce` nothing moves and
  there is no copy: when the figures do not fit, the two arrow buttons
  (`#markets-back`, `#markets-on`) and the faded ends say so, and the
  ribbon is pushed sideways with them, the wheel, the arrow keys or the
  Tab key (the focused figure is brought into sight).
  Whether it runs is decided again when the figures or the window's width
  change, not per frame. The ends of a running ticker fade into the dark.
- **For tests** `window.__maats` gains `markets`: `markets.figures()` gives
  the figures held, `markets.moving()` whether the ticker is running.
- **The window checks what arrives once more** (`cleanFigures` in
  `src/marketlogic.ts`, with its test): an id that does not match the
  pattern, a value that is not a finite number, a date that is not
  `YYYY-MM-DD`, or an unknown `age` is no figure; `decimals` outside 0 to
  4 becomes 2; `credit_link` becomes a link only when it is `https://`;
  at most 24 figures are taken. Nothing of a figure is ever put into the
  page as markup: `textContent` only.
- **The News panel's oil line** (`#newspanel-oil`) stays as it is and
  stays fed by the `news` message; the engine sees to it that it and the
  ribbon's `brent` agree.
- **The bottom strip** has ONE "Markets" light for all markets sources
  together (`li[data-source="markets"]`, like News: how many figures from
  how many of the sources, who they are and which is not answering in its
  tooltip). Its state word is "answering", not "live", when the sources
  answer: no figure of theirs is of this moment (the tooltip adds "None of
  these figures is live: each carries its date"). A line over the map is
  written only when none of them answered ("No market source answered.
  Planitir - MAATS keeps trying").
- **The lights are fitted to the room left** beside the credits that never
  give way (`fitLights` in `ui/bottomstrip.ts`), at every width, measured
  only when the lights, the kept credits or the strip's width change:
  `#sources` carries `data-fit="0"` to `"4"`. Each step gives up something
  before any letter of a name is cut: first the figures, then the words
  "live" and "off" (the light's shape and colour say those), then every
  state word, and last a long source name is replaced by what the source is
  for (`.source-short`: "Ships", "Ships 2" where two sources do one job,
  "Planes", "Weather"). The full name is always in the tooltip and in the
  credits panel.
- **Esc** puts a pinned card away before it does anything else of the
  older order (see "The credits panel" for the whole order).

## The credits panel

With every layer on, the credits did not fit the bottom strip at narrow
widths and scrolled out of sight. They now live in a panel.

- **What stays in the strip, in sight, exactly as before:** `#credits-kept`
  with the three credits whose terms ask to be in sight beside the data:
  the map's (always), "Weather data by Open-Meteo.com" as a link while the
  weather is on, and Windy's "Webcams provided by Windy.com" as a link
  while Windy cameras are in view. The ribbon's own `#markets-sources`
  line does the same for the market figures.
- **What leaves the strip:** the groups "Ships:", "Planes:", "Cameras:"
  and "News:" of `#credits`, the "+N more" tooltip, the sideways scrolling
  with the wheel and the fade (`is-clipped`). `#credits` stays as an
  element and holds only the "Test data" badge (`.credit-test`, while a
  source whose id starts with `fake` is running).
- **The button.** `#credits-button` in `#strip-bottom`, after
  `#credits-kept`: the word "Credits", always there, `aria-expanded`,
  `aria-controls="credits-panel"`, tip "Who the data on show comes from".
  The "Test data" badge goes before this button or a kept credit loses
  room, and whole: it is never shown cut in half.
- **The panel.** `#credits-panel` (`role="dialog"`, not modal,
  `aria-label="Planitir - MAATS credits"`), `hidden` until asked for. It stands on the
  bottom strip (and on the ribbon when that is there) at the right end of
  the map (beside the docked panel when that is open, never over it), at
  most 30rem wide and never taller than the map; what does not
  fit scrolls inside it (`#credits-list`). Its head has the title "Planitir - MAATS
  credits" over the line "Who the data on show comes from", and
  `#credits-close` beside both. It closes with `#credits-close`, with Esc, with a
  click outside it, and with a second press of the button. When it was
  asked for with the keyboard, the keyboard goes into it (to
  `#credits-close`) and, when it closes, back to where it was asked for
  (the button, or the ribbon's "Sources" line). When it was asked for with
  a click, closing it gives the focus to nothing: otherwise the ribbon's
  ticker would wait for a keyboard that is not there.
- **What it lists:** every credit for what is on at that moment, in full,
  one `section.credits-group[data-group="<name>"]` per group that has
  something to say, in this fixed order, each with a heading (`h3`) and a
  list of `li.credit-line` (`data-source="<source id>"`, holding
  `.credit-words`, then `.credit-licence` where there is a licence, and
  the link, whose words are the address in short: "openwaters.io/ais").
  A list may also hold `li.credit-head`, a small heading for the lines
  after it ("In view now", "Headlines from:"). What is listed is worked
  out in `src/creditlogic.ts`, with its test:

  | `data-group` | Heading | Lines |
  |---|---|---|
  | `map` | Map | always: the copyright sign and "OpenStreetMap contributors", as the strip writes it (link `https://www.openstreetmap.org/copyright`) and "Protomaps" (link `https://protomaps.com/`) |
  | `ships` | Ships | each status entry of kind `ships` that is not `off` and has a `credit`: its `credit_detail` (or `credit`), linked to its `link` |
  | `planes` | Planes | the same for kind `planes` |
  | `cameras` | Cameras | while the layer is on: each camera source that is in use (not `off`) and has a `credit`, with its `licence`; those whose cameras are in view first, marked `data-inview="true"` and headed "In view now"; the others follow, headed "Other sources in use" when there are both. When more than three sources are in use but not in view, their lines are folded away behind that heading, which is then a button (`button.credit-fold[data-fold="cameras"]`, `aria-expanded`, "Other sources in use (23)"): a click opens them, another folds them again, and they are folded again when the panel closes. Otherwise two dozen camera sources from the other side of the world would push Weather, Photos, News and Markets two or three screens down |
  | `weather` | Weather | the weather entry while it is not `off`: `credit_detail` (or `credit`), linked |
  | `photos` | Photos | while a photo is on show in the details panel: its `credit`, its `licence` (linked to `licence_link`), and a link "The photo's page at <service>" (`source`) |
  | `news` | News | while the layer is on: first the official sources and data that hold items (as `creditedNews` picks them), each with its `credit_detail`; then "Headlines from:" and the publishers that hold items, each by name and linked to its home page |
  | `markets` | Markets | while the layer is on: each markets status entry that is not `off` and has a `credit`: its `credit_detail`, linked to its `link` |

  A group whose sources are made-up (ids starting with `fake`) has the one
  line "Test data: made up by Planitir - MAATS, from nobody." (`data-source` the fake
  id) and no link. The panel is built again when the state, the cameras in
  view, the news, the markets or the photo on show change while it is
  open, keeping its scroll position; while it is closed nothing is built.
- **Links.** Exactly as the strip's credit links work today: an ordinary
  `a` with `target="_blank"` and `rel="noopener noreferrer"`, made only
  when the address is `https://` (plain text otherwise), which the native
  window hands to the PC's own browser. A photo's credit keeps its own way
  (`POST /api/open` with `{"photo": id}`, as `ui/photo.ts` does it). The
  page still fetches nothing and its policy does not change. Every word in
  the panel is put in with `textContent`. An `https://` address that
  stands inside a credit's words (Open Waters' line names AISHub's
  address, and Open Waters asks for AISHub to be credited "with a link")
  becomes a link of its own in the same way (`wordsAndLinks` in
  `src/creditlogic.ts`); anything else in the words stays words.
- **The ship credits are one click away from the map.** Open Waters'
  guidance lets the notice go "with the map or in the caption or
  credits"; the owner chose the panel (2 December 2026) knowing that the
  ship and plane credits then leave the strip. Each ship's own credit is
  still in its details panel.
- **Bus events** (added to `bus.ts`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `credits:open` | ui | `{open: boolean, group?: "map" | "ships" | "planes" | "cameras" | "weather" | "photos" | "news" | "markets"}`: the panel was asked to open (scrolled to that group when one is named) or to close. `#credits-button` and `#markets-sources` send it; the panel obeys it |
  | `photo:shown` | ui (photo) | `{id, credit, licence, licence_link, source, page} | null`: the photo now on show in the details panel (`page` is the photo's own page as the engine gave it, shown as the link's address only; a click asks the engine), or null when there is none |

- **It disturbs nothing.** Opening, closing or scrolling the panel never
  sends `fleet:select`, `camera:select`, `news:select` or `market:select`,
  never changes `#details` (`hidden`, `data-tab`, `data-form`), never
  moves the map and never stops the ticker for longer than the pointer is
  over the ribbon. A status message, a reconnect or a layer switch never
  opens or closes it.
- **Esc, the whole order,** one step per press (`ui/shortcuts.ts`): the
  credits panel; then a pinned market card; then the list of camera
  sources; then, with the News tab in front, the news item and the news
  side; then a picture shown large, the camera, the tracking. Esc that
  closes the credits panel or a card never stops the tracking and never
  changes the tab.
- **For tests** `#credits-panel` carries `data-open="true|false"`, and
  every link in it is an `a.credit-link`.

## Keys

`<data folder>/keys.json` is written by the user, by hand, and only read:
`{"windy_webcams": "...", "windy_map_forecast": "..."}`. A missing, broken or
oversized file means no keys. `windy_webcams` is the user's own free Windy
Webcams key; `windy_map_forecast` is for a later phase and is not used.

A key is handed only to the part of the engine that sends it, in a request
header (`x-windy-api-key`), to `api.windy.com` only, never in an address and
never through a redirect. It never goes to the window, a status entry, an
error text, `settings.json` or a log line: every answer and websocket message
passes through `Keys.redact` (which also finds a key in the form JSON writes
it, with a backslash before a quote or a backslash), and `run.py` puts the
same guard on the log handlers. No real key is in the repository (the tests use a made-up one);
`keys.json` is git-ignored.

## The page's policy

`GET /` carries a Content-Security-Policy header built in `engine/policy.py`,
the one place to adjust it. What the page needs for itself is listed there
with a reason beside each entry: scripts, workers and fonts from the engine
only; styles from the engine and inline (MapLibre); images from the engine
and `data:`; connections to the engine, its websocket and `data:`. The camera
sources add their own picture hosts to `img-src` and the players to
`frame-src` (`store.page_policy()`): YouTube's two player hosts always,
`https://webcams.windy.com` and `https://imgproxy.windy.com` only when the
Windy source exists. With `--source live` the picture hosts of the photo
services (`PHOTO_HOSTS` in `policy.py`, four names, see "Photos") are added to
`img-src` and to nothing else. No wildcard, no bare `https:`. The hosts of live video
are not let in until the window can play it. Checked in the real WebView2
window with every layer on: no violation.

## The real feeds

All three are free and need no key, no account and no sign-up. Each sends the
plain User-Agent `MAATS/0.1 (desktop tracker)` and nothing that identifies the
user. One exception is prepared: Open Waters asks every app to name a web
address or an email in its User-Agent, and says it will answer 403 to those
that do not from 2027. The project's public address is in `PROJECT_URL` in
`engine/__init__.py`, and `MAATS/0.1 (<that address>)` is sent to Open Waters
and to the photo services that ask for the same (Planespotters, Wikimedia
Commons and Wikidata, see "Photos"), to nobody else. Never a personal
address, never an email address.

Each feed keeps well under its service's published limits, backs off
(doubling, up to 5 minutes) when the service fails or answers 429, and shows
that as state `error` with a plain `detail` line. A refusal (401 or 403) from
Open Waters is shown at once as "Open Waters refused this app", stops the
round it happened in, and is tried again only after 5, 10, 20, then 30
minutes. The pacing belongs to the source, not to one run of it: switching a
layer off and on does not reset a request budget, a connection spacing or a
pause a service asked for. Nothing they send is written to disk. The figures
below are constants at the top of each file.

**Planes: `adsbfi` (opendata.adsb.fi).** The service answers "the planes
within N nautical miles of a point" (N at most 250) and allows one request a
second. So Planitir - MAATS never has the whole world:

- the view is covered with as few circles as possible, at most 15. A wider
  view (wider than about a 1080p screen between zoom 5 and 6) gets seven
  circles (about 1,300 km across) and a detail line that says where they
  are: round the plane being followed; else round the place last looked at
  closely, while that is still in view (zooming out from Europe keeps
  Europe's planes live); else round the middle of the screen, which the
  window names in its `view` message. (Fully zoomed out the map forces its
  middle onto the equator, so the middle alone would show nothing.) Circles
  that only moved a little with a drifting view carry on where they were
  instead of being asked afresh;
- every request goes through one queue, never closer together than 1.2 s
  (the service counts per internet address, so two copies of Planitir - MAATS on one
  connection share its one request a second and will be told to wait now and
  then). A
  circle is asked again after 5 s (10 s once the view has been still for two
  minutes), and a view of many circles is swept more slowly, so that upkeep
  never takes more than one request per 2 s;
- the followed plane gets a request of its own when no circle listed it for 4 s;
- military planes (class 4) and planes squawking 7700, 7600 or 7500 are
  fetched world-wide, at any zoom, every 45 to 60 s;
- a plane no answer has listed for 60 s is removed;
- the class and wingspan come from the type the service's register gives for
  the address, except that a "light aircraft" or "helicopter" that itself
  reports an airliner's size category is believed about its size;
- a plane that sends no speed over the ground is drawn with its speed through
  the air; one that sends neither is not carried forward at all;
- the route (airline, origin, destination) in the details comes from
  adsbdb.com by callsign, asked once per callsign, at most one request per
  2 s, kept in memory only. It can be out of date, and says so;
- there is no "where has it been" request: a plane's trail starts when Planitir - MAATS
  first sees it.

**Ships, world-wide: `openwaters` (ais.openwaters.io).**

- A wide view (more than 95 square degrees, the world included) is drawn from
  the service's map tiles, at most 64 a round, refreshed every 60 s. Crowded
  tiles are thinned by the service to a sample, positions are rounded, and
  the detail line says "A sample of the ships: zoom in to see all".
- A close view is filled by one area answer (every ship in it, with its
  details), then kept live by the service's stream for the same box, and
  filled again every 5 minutes. The time in an area answer is when the ship
  last sent anything, which may be its name and size minutes after the
  position: a moving ship reported at the very same spot as before keeps the
  time it had.
- The followed ship is on the stream wherever it is. Its own record (owner,
  builder, photo link where one exists) and its trail of the last 24 hours are
  fetched once when its details are opened.
- A ship not delivered for 10 minutes is removed. Reports older than 24 hours
  are never asked for. Buoys, shore stations and aircraft are left out.
- Optional: a personal token raises the service's limits. Planitir - MAATS never needs
  one. A user who has one adds `"openwaters_token": "..."` to `settings.json`
  by hand; the engine sends it as a Bearer header, keeps it when it saves the
  settings, never sends it to the window and offers no API to set it.

**Ships around Finland: `digitraffic` (meri.digitraffic.fi).** About 900
ships, always the whole feed whatever the view: one snapshot over HTTP (never
more than once a minute, the service caches it that long; a layer switched
off and on within that minute is filled from the copy kept in memory), then
the live stream (MQTT over a websocket, spoken by hand in the source; never
two connections within 15 s of each other). A ship not heard
for 30 minutes is removed. No trail history; where Open Waters also knows the
ship, the trail comes from there. Licence CC BY 4.0, credited as "Source:
Fintraffic / digitraffic.fi, license CC 4.0 BY".

Values that cannot be true are treated as "not known" by every ship feed
(`ais.py`): a speed over 70 knots, a length over 500 m, a beam over 100 m.

## Map styles

One vector basemap pack (Protomaps schema), every style drawn from it:
`ops` (the default: near-black land, deep blue sea, thin borders, few labels),
`dark`, `light`. Styles are built in `map.ts` from `@protomaps/basemaps`
layers; fonts and sprites come from `/packs/assets/...`, never from the
internet. With no pack installed the map shows a plain dark background and the
interface says that no map is installed.

## Rendering rules

- Ships and planes are deck.gl layers over MapLibre (`MapLibreOverlay`), fed
  from typed arrays. Never a MapLibre GeoJSON source for the fleet.
- Below zoom 8.5: dots, 3 to 6 px across, coloured by class. From zoom 8.5:
  oriented shapes (ship outline scaled to `size_m` when close enough to
  matter, plane silhouette), and from zoom 9 name labels for what is in view.
  A shape is never drawn shorter than a smallest size, which is 9 px for a
  ship where shapes begin and grows to 18 px three zoom levels further in
  (planes 16 to 22 px): with real traffic, 18 px shapes at zoom 7 ran
  together into bands of colour.
- Small sets (the selected trail, bookmarks) may use ordinary MapLibre layers.

## Tests

- `tests/engine`: pytest, no network. Token and Origin rules, byte ranges,
  layer switching, the fake source, message shapes, the camera sources and
  routes, the weather, the photo look-up (`test_photos.py`: the four photo
  services are played by one stand-in on this PC; every registration, name
  and address in it is made up), the news (`test_news_rules.py`: the item,
  the tags, the place matcher, RSS and Atom; `test_news_sources.py`: every
  source and the polite queue against a stand-in on this PC;
  `test_news_store.py`: pacing, back-off, one story once, the ceiling;
  `test_news_api.py`: the routes and the websocket with the made-up news;
  every headline in them is made up and every publisher lives on an example
  host), the market figures (`test_markets.py`: the figure, the readers of
  the ECB's file, the stand-by's answer and the Fed's page, the three
  sources and the store against a stand-in on this PC, and the Brent page
  shared with the news; `test_markets_api.py`: the route, the sixth layer
  and the websocket with the made-up figures; every number in them is made
  up), the page's policy, and that a made-up key shows up in
  no answer, message, log line or file. The real feeds are tested
  against stand-ins for their services and hand-made samples in the exact
  shape of the real answers (`tests/engine/fixtures/`); a saved real answer
  never goes into the repository.
- `tests/window`: Playwright with `channel: "msedge"`, headless, against
  `python run.py --no-window --source fake --port 8765 --token test --seed 1`
  with `MAATS_HOME` pointing at a test data folder. Each test saves a
  screenshot to `tests/artifacts/`. The window tests always name `--source
  fake`, and fail on any request that would leave this PC. In
  `cameras.test.mjs` the camera and weather traffic is answered by a stand-in
  inside the test; the made-up cameras' media sit on `.invalid` hosts.
  `photos.test.mjs` runs against the engine's own made-up photos: what the
  page shows is what the engine answered, and the pictures are the engine's
  own. Three things only are staged inside the test, each marked where it
  is used: an answer or a picture is held back for a moment and then let
  through unchanged (to see the panel meanwhile); a refusal and answers the
  engine never gives (no credit, no page, a plain http picture); and
  `POST /api/open` is noted and answered there, because the engine would
  otherwise open a tab in the PC's browser. Its screenshots go to
  `tests/artifacts/photos/`. Mind the made-up photo that is meant to fail
  (ids ending in 7 or f): its picture answers 404, which a test that tracks
  such an object and then checks for page errors would have to allow for.
  `news.test.mjs` runs against the engine's own made-up news (the twelve
  items of "News", "`--source fake`") and fails at once if the engine does
  not answer the news itself. Staged inside the test, each marked where it
  is used: `POST /api/open` (so that no tab opens), a list that changes, an
  item that is gone, thirty circles at once, answers the engine never gives
  (markup in a headline, an article's text, an address that is not https),
  and one made-up camera. Its screenshots go to `tests/artifacts/news/`;
  the ones named `live-...` and `real-...` there are from trials with the
  real feeds and hold real headlines, which is why that folder is never
  committed.
  `markets.test.mjs` runs against the engine's own ten made-up figures and
  fails at once if the engine does not answer the markets itself. Staged
  inside the test, each marked "staged" where it is used: `POST /api/open`
  (so that no tab opens); figures that change, that fit without a ticker,
  that are of another year, and answers the engine never gives (markup in
  a name, an address that is not https, a value that is no number); status
  entries as real sources would give them, every name under example.org,
  to see the credits panel with words in it; and which camera sources have
  cameras in view. It measures the frame times with the ticker moving,
  standing still and off, and prints them. Its screenshots go to
  `tests/artifacts/markets/`.
- The real feeds themselves are checked by hand (`npm run live-window`, or a
  throwaway script): pictures of real positions stay in `tests/artifacts/`.

## Phase 0 is done when

1. `python run.py` opens the window in under 3 seconds with nothing on the map
   and both toolbars visible.
2. With a real pack installed, the map draws from disk in `ops`, `dark` and
   `light`, with labels, and no request leaves the machine.
3. Switching Ships and Planes on (fake source) shows thousands of objects that
   glide without jumping, at 60 frames a second or the screen's rate.
4. Hover shows a card; click follows the object, shows its trail and opens the
   docked details panel.
5. The engine tests and the window tests pass, and the screenshots look right.
