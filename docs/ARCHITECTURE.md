# Planeteer - MAATS architecture and contracts

This is the contract every part of Planeteer - MAATS is built against. If code and this
file disagree, fix one of them in the same change. Plain decisions, no essays.

**The name.** The app is called "Planeteer - MAATS" wherever a person sees
it: the window's title (`engine.APP_NAME`, used by `engine/shell.py` and
`run.py`, and the page's `<title>`), the name in the top strip
(`h1.wordmark`: `.wordmark-main` "PLANETEER" over `.wordmark-sub`, a small,
widely spaced "MAATS" between two hairlines, both inside the left toolbar's
width so that the counters never move), the credits panel's title
("Planeteer - MAATS credits"), the lines it writes over the map and in its
panels ("Planeteer - MAATS keeps trying", "No picture inside
Planeteer - MAATS"), the credits it writes in its own name ("Recalculated
per US dollar by Planeteer - MAATS", "Test data: made up by
Planeteer - MAATS, from nobody."), these documents and `LICENSE`. The
technical names stay `MAATS`, because other things depend on them: the data
folder `%LOCALAPPDATA%\MAATS` (the user's keys and maps live there) and
`MAATS_HOME`; the name given to the services, `MAATS/<version>`
(`engine.user_agent()`: they already know it, and a product token cannot
hold spaces) and the header `Digitraffic-User: MAATS/<version>` (both from
`engine.PRODUCT`, built from `engine.__version__`); the Python
package `engine` and the npm package `maats-window`; file and folder names,
element ids, CSS classes, settings keys, the cookie `maats` and
`window.__maats`; and the project's GitHub address. Comments in the code
also still say "MAATS". Until 0.3.0 (6 December 2026) the app was called
"Planitir - MAATS"; what still carries that name, and why, is in "The
rename to Planeteer" under "Installing".

## Shape

One Python process ("the engine") and one native window showing a local
web page ("the window"). A copy set up from the source runs on the
developer's Python (3.12 on the owner's PC); the installed app runs on
python.org's Python 3.14 (see "Installing"). The code runs on both, and the
whole test suite passes on both.

```
run.py                  start everything
requirements.txt        pinned Python packages (developers: the engine and the tests)
requirements-runtime.txt  the release's packages only, each pinned by address and SHA-256
engine/                 Python package
  __init__.py           the version (__version__, the one true one), the app's name, user_agent()
  install.py            where this copy lives (installed or developer copy, release.json),
                        the icon's place, the WebView2 check (see "Installing")
  updates.py            knowing about updates: one question to GitHub about once a day,
                        "Check now", "Later" (see "Installing", "Knowing about updates")
  updatejob.py          the one-button update: download, checks, safe unpack, hand-over
                        (see "Installing", "The one-button update")
  updater.py            the swap (standard library only; run from a copy in %TEMP%, and by
                        install.ps1): wait, rename, health check, roll back
  app.py                aiohttp application: pages, API, websocket, map packs
  config.py             folders and settings.json
  keys.py               the user's own keys (keys.json): read once, never let out
  policy.py             the page's Content-Security-Policy, built in one place
  weather.py            the weather readout: Open-Meteo, averaged over the view
  wxmaps.py             the weather maps: NOAA GFS fields, kept on this PC, made into map tiles
                        (see "Weather maps"); grib2.py reads the fields, wxtiles.py draws the tiles
  photos.py             one photo of a ship or plane for the details panel (see "Photos")
  placedb.py            the place lists on this PC (places.sqlite), opened once, read-only;
                        the made-up list for --source fake (see "Places and ship destinations")
  destination.py        reads a ship's destination text into a place (same section); never online
  lights.py             the city lights of Day and night from the place lists, thinned once
                        (see "Day and night")
  infra.py              the ports and airports on the map: the marks of a view, a place's
                        card, the addresses it may open (see "Ports and airports on the map")
  news/                 the news that affects cargo (see "News"): store.py (the list in
                        memory), fetch.py (the one polite queue), feeds.py (RSS and Atom),
                        topics.py (tags), places.py (the headline matcher), sources/*.py
                        (one file per service, press.py for the feeds), fake.py
  markets/              the market figures of the bottom ribbon (see "Markets"): base.py
                        (the ten figures, what a source is), store.py (the figures in
                        memory), eia.py, fx.py, fed.py (one file per service), fake.py.
                        It shares the news's polite queue and its one reader of the
                        Brent page
  hazards/              the natural hazards (see "Natural hazards"): base.py (what a
                        hazard and a source are), store.py (the list in memory, the
                        alerts), usgs.py, eonet.py, nws.py (one file per service),
                        fake.py. It shares the news's polite queue
  protocol.py           wire constants shared with the window (see below)
  world.py              the live picture: every ship and plane currently known
  packs.py              installed map packs: listing and byte-range serving
  shell.py              the native window (pywebview / WebView2), with the app's icon;
                        the Windows message box run.py uses when there is no console;
                        it hands pywebview's "minimised" to the engine (see "Cameras",
                        "A live stream in the panel")
  sources/base.py       the Source interface every feed implements
  sources/fake.py       a made-up fleet for development and tests
  sources/adsbfi.py     real planes: adsb.fi (and routes by callsign from adsbdb.com)
  sources/openwaters.py real ships, world-wide: Open Waters AIS
  sources/digitraffic.py real ships around Finland: Fintraffic's Digitraffic
  sources/ais.py        what every ship feed needs: types, flags, "not available" values
  sources/planefacts.py the plane filter's facts: airline, type family, country, kind; and
                        the plane's shape (see "Plane shapes")
  data/                 small reference tables: mid.json (MMSI country numbers),
                        plane_types.txt (aircraft type -> class, wingspan, family, shape),
                        airlines.tsv (airline designators and names, from Wikidata, CC0),
                        icao_addresses.txt (radio address blocks per country, ICAO Annex 10),
                        places.json (ports, straits, canals, seas and cargo airports
                        for placing news headlines; written by hand, ours),
                        shorthand.json (crews' shorthands for port codes, ours),
                        fake_places.json (the made-up place list of --source fake)
  cameras/              the cameras (see "Cameras"; its README.md lists every source)
    store.py            every camera known, found by box, by id and by nearness
    base.py, model.py   what a source is (CameraSource, ViewSource) and what a camera is
    sources/*.py        one file per source; sources/windy.py only works with the user's key
    fake.py             made-up cameras for --source fake
window/                 the page shown in the window
  package.json          pinned: maplibre-gl 6.20.0, @deck.gl/* 9.4.2, pmtiles 4.5.0,
                        @protomaps/basemaps 5.7.2, esbuild, typescript
  build.mjs             esbuild bundle: src/main.ts -> dist/app.js, copies index.html, styles.css;
                        --release: minified, no source maps, THIRD-PARTY-LICENSES.txt beside it
  licences/             the licence texts of the page's packages that carry none of their own
  index.html            page skeleton (toolbars, strips, map container, card, details panel)
  styles.css            the operations-room look
  src/main.ts           wires the modules together, exposes window.__maats for tests
  src/bus.ts            typed publish/subscribe (GIVEN, do not change signatures)
  src/protocol.ts       wire types (GIVEN)
  src/net.ts            websocket client and API helpers
  src/map.ts            MapLibre map, PMTiles protocol, map styles
  src/fleet.ts          the fleet store, smooth motion, deck.gl layers, hover and click picking
                        (its parts: store, motion, layers, selection, shapes, palette, clock, scale)
  src/planeshapelogic.ts  the planes' shapes: which one a plane gets, its words, its outline
                        and its drawn size, tested without a browser (see "Plane shapes")
  src/cameras.ts        the camera markers: asks the engine per view, draws under the fleet
  src/camlogic.ts       the plain reckoning of cameras and weather (boxes, reload pacing,
                        which addresses may be shown), tested without a browser
  src/camgrouplogic.ts  the plain rules of camera groups (gathering by distance on screen,
                        the ring menu's shape and place, its short names), tested without a browser
  src/markergroups.ts   hazards and news close together: one group marker with a count
                        (see "Natural hazards", "Hazards and news close together: groups");
                        src/markergrouplogic.ts its plain rules (order, words, when to work
                        them out again), tested without a browser
  src/marketlogic.ts    the plain reckoning of the markets ribbon (checking a figure, its
                        words, whether the ticker runs), tested without a browser
  src/creditlogic.ts    what the credits panel lists, group by group, tested without a browser
  src/placelogic.ts     the plain rules of a ship's destination (checking it, its words, the
                        line's words, whether ship and place fit), tested without a browser
  src/places.ts         the shared map action "place:show": flight, ping, name and dashed line
  src/glyphs.ts         how the letters of every outlined map label are drawn, and words as one
                        picture (see "Rendering rules", "Letters on the map"); src/glyphlogic.ts
                        its plain rules, tested without a browser
  src/filterlogic.ts    the plain rules of the ship filter (checking it, judging a ship, the
                        rows, counts and words of the panel), tested without a browser
  src/tourlogic.ts      the first-open tour's steps, words and the card's place, tested without a
                        browser; src/ui/tour.ts the card and its ring (see "The first-open tour")
  src/wxmaps.ts         the weather maps' colour layer in the map's style (see "Weather maps");
                        src/wxlogic.ts its plain rules (checking, place in the style, legend, words),
                        tested without a browser; src/ui/wxcard.ts the two switches and the card
  src/daynight.ts       the night side and the city lights on the map (see "Day and night");
                        src/sunlogic.ts where the sun is and how dark the night is, tested
                        without a browser
  src/hazards.ts        the natural hazards on the map: symbols, storm tracks and the
                        warnings' outlines (see "Natural hazards"); src/hazardglyphs.ts their
                        symbols; src/hazardlogic.ts their plain rules (checking, words, the
                        zoom rule), tested without a browser; src/ui/hazardpanel.ts the card;
                        src/hazardfilterlogic.ts the hazard filters' rule and words, tested
                        without a browser; src/ui/hazardfilters.ts their button and block
                        (see "Hazard filters")
  src/infra.ts          the ports and airports on the map: rings, plane signs, names and the
                        airport outlines (see "Ports and airports on the map"); src/infralogic.ts
                        their plain rules, tested without a browser; src/ui/infrapanel.ts the card

  src/updatelogic.ts    the plain rules of knowing about updates (checking the engine's
                        UPDATE, when the top strip's line shows, every sentence of it and of
                        Settings > About), tested without a browser; ui/update.ts shows them
  src/ui/*.ts           toolbars, strips, hover card, details panel (ui/camerapanel.ts is
                        its camera form; ui/playerguard.ts keeps the page off a playing
                        player; ui/youtubenote.ts is the one-time note on YouTube's
                        player), the ring menu of a camera group (ui/camgroups.ts) and
                        of a group of hazards and news (ui/markergroups.ts), both
                        made by ui/ringmenu.ts,
                        the weather readout (ui/weather.ts), the ribbon
                        of market figures (ui/ribbon.ts), the credits panel (ui/creditspanel.ts),
                        the ship filter's button, panel and map note (ui/filters.ts)
tools/get_pack.py       downloads a map pack and the fonts/symbols into the data folder
tools/get_places.py     downloads the free place lists once and builds places/places.sqlite
tools/make_release.py   builds the release zip MAATS-windows-x64.zip and SHA256SUMS.txt (see "Installing")
tools/make_icon.py      makes planeteer.ico, the app's icon, from the logo (docs/logo/planeteer-maats-logo.svg)
                        with headless Edge (git-ignored: built, like the zip)
tools/licences/         the licence text of a runtime package that carries none (proxy_tools)
installer/              what goes into the zip's top folder: Install.cmd, install.ps1,
                        uninstall.ps1, README-FIRST.txt
.github/workflows/      release.yml (a pushed vX.Y.Z tag: tests, the zip, the release) and
                        tests.yml (every push: the engine's and the window's own tests);
                        see "Installing", "Building and publishing a release"
tests/engine/           pytest
tests/window/           Playwright (Node) against a headless Edge and the fake source:
                        e2e.test.mjs (the normal use), edge.test.mjs (what goes wrong or
                        overlaps), cameras.test.mjs (cameras and weather, answered by a
                        stand-in inside the test), camgroups.test.mjs (cameras close
                        together: groups and their ring menu, with made-up cameras; also
                        measures 2,000 of them), markergroups.test.mjs (hazards and
                        news close together: groups and their ring menu, with made-up
                        hazards and news), livecams.test.mjs (live cameras: crimson,
                        the player's size, nothing over it, every way it stops, the note
                        before the first stream, YouTube's Terms), photos.test.mjs (the photo in the
                        details panel, against the engine's own made-up photos),
                        news.test.mjs (the news), markets.test.mjs (the ribbon of market
                        figures and the credits panel, against the engine's own made-up figures),
                        destinations.test.mjs (a ship's destination row and click, against the
                        engine's own made-up destinations and made-up place list),
                        filters.test.mjs (the ship filter, against the engine's own made-up
                        facts; also measures 20,000 ships),
                        races.test.mjs (the race markers and the race form, in Tokyo time),
                        hazards.test.mjs (the natural hazards, see "Natural hazards"),
                        hazardfilters.test.mjs (the hazard filters, see "Hazard filters"),
                        ports.test.mjs (the ports and airports, see "Ports and airports
                        on the map"),
                        toolbars.test.mjs (the right toolbar fits at every window size,
                        see "The right toolbar's steps"),
                        racestandings.test.mjs (the standings in the race form, see
                        "Live race standings"),
                        weathermaps.test.mjs (the weather maps, see "Weather maps"),
                        update.test.mjs (the update line and Settings > About's Updates,
                        against the engine's made-up 9.9.9; Update and its notes with
                        the engine playing an installed copy),
                        tour.test.mjs (the first-open tour, see "The first-open tour"),
                        planeicons.test.mjs (each plane drawn as its shape, see "Plane shapes"),
                        showcase.mjs and real-window.mjs
                        (pictures, not verdicts),
                        live-window.mjs (pictures of the real window with the REAL feeds;
                        run by hand only, never by the tests)
tests/artifacts/        screenshots (git-ignored)
```

Data folder (never inside the repository): `%LOCALAPPDATA%\MAATS`, or the
folder named by the `MAATS_HOME` environment variable (tests always set it).

```
settings.json           the settings below (an "openwaters_token" here is moved to keys.json at start, see "The real feeds")
keys.json               optional: {"windy_webcams": "...", "openwaters_token": "..."}, written by hand or by the
                        engine when a key is saved or removed in the Settings panel (see "Keys", AMENDED)
cameras/<source id>.json  the list of each camera source, kept so that a start asks nobody
packs/<id>.pmtiles      map packs
packs/assets/fonts/{fontstack}/{range}.pbf
packs/assets/sprites/v4/{light,dark}{,@2x}.{json,png}
bin/pmtiles.exe         the extraction tool, fetched by tools/get_pack.py
places/raw/<source>/<file>  the place lists as downloaded by tools/get_places.py
places/places.sqlite    the one place file the engine reads (see "Places and ship destinations")
markets/history/        the market charts' past prices (see "History and the chart")
weather/gfs/<run>/      the weather maps' forecast fields, the newest two runs (see "Weather maps")
logs/maats.log          the log of a start without a console (the installed app): 1 MB,
                        then maats.log.1 to .3; keys blanked out (see "Starting")
update-check.json       when GitHub was last asked about a newer version, its ETag, the newest
                        release seen and the version "Later" was said to (see "Installing",
                        "Knowing about updates"); never with --source fake or none
```

## Starting

`python run.py` picks a free port on 127.0.0.1, makes a random token, starts
the engine and opens the window at `http://127.0.0.1:<port>/?token=<token>`.

Flags (all optional): `--port N`, `--token T`, `--no-window` (engine only, for
tests and browsers), `--source live|fake|none` (default `live`: the layer
switches drive the real feeds; `fake` makes them drive the made-up fleet,
made-up cameras, made-up weather and made-up news, with no internet at all; `none` gives
switches that drive nothing), `--seed N` (of
the fake fleet), `--debug-port N` (WebView2 remote debugging, tests only),
`--tour` (offer the first-open tour even with `--source fake`; tests and
pictures only, see "The first-open tour"), `--no-tour` (never open it by
itself, whatever the source; for pictures taken with the real data folder,
such as tests/window/live-window.mjs).

Nothing is contacted and nothing is shown until the user switches a layer on,
whatever the source: a feed makes its first connection when its layer is
switched on and closes every connection when it is switched off. One more
thing is asked only when the user asks: opening the details of a ship or
plane looks for one photo of it (see "Photos").

AMENDED, on purpose (2 December 2026, "Places and ship destinations"): a
DOWNLOAD THE USER STARTS is also allowed. Today that is
`tools/get_places.py`, run by hand, which fetches the free place lists
once into the data folder (a later Download button will run the same
steps, and only when pressed). Nothing else changes: the engine itself
never downloads the lists, never asks a place service, and reads a ship's
destination only from the file on this PC.

AMENDED again, on purpose (3 December 2026, "Settings panel"): two more
things are contacted, each ONLY WHEN THE USER PRESSES ITS BUTTON in the
Settings panel, whatever layer is on or off:

- **a key test.** Test (and Save of an Open Waters token, which tests
  first) asks that key's own service ONCE with that key: Windy's webcams
  API, or one short connection to the Open Waters stream. At most once per
  key per 30 s, never in a loop, never at start, never by itself;
- **a place-list download.** Download (or Update) place lists makes the
  engine run `tools/get_places.py` once, the same steps as by hand. It is
  the "later Download button" of the paragraph above.

Opening the panel contacts nothing. With `--source fake` neither contacts
anything (made-up answers); with `--source none` no test asks a service and
no download runs. Everything else in this rule stands.

The weather maps (4 December 2026, "Weather maps") follow the rule as it
stands: NOAA is asked only while Temperature or Rain is on, and only for
the field of the switch that is on.

AMENDED a third time, on purpose (December 2026, "Installing", "Knowing
about updates"): while the setting `check_updates` is on (the default), the
engine asks GitHub ONE question about once a day, whatever layer is on or
off: "what is the newest published release of PastFumbler/MAATS?"
(`GET https://api.github.com/repos/PastFumbler/MAATS/releases/latest`, no
key, no cookies; GitHub sees the internet address and
`MAATS/<version> (https://github.com/PastFumbler/MAATS)`). The first
question comes a minute after the start, and only when the last one is
over a day old. **It is the only contact made without the user pressing
anything**, and Settings > About says so beside its switch. Settings >
About's "Check now" asks too (at most once a minute), also while the switch
is off: pressing it is the user asking. Nothing is downloaded by itself: the
new version's zip is downloaded only when the user presses Update (the
one-button update, "Installing", "The one-button update"), from GitHub's own
addresses only. With `--source fake` the
answer is made up and asked for only by Check now; with `--source none`
nothing is asked. The page itself never talks to GitHub (its policy is
unchanged).

**Without a console** (December 2026, "Installing"). The installed app
starts as `runtime\Planeteer-MAATS.exe app\run.py`: a renamed `pythonw.exe`,
which has no console (`sys.stderr` is None). `run.py` then:

- writes its log lines to `<data folder>\logs\maats.log` (1 MB, then
  `maats.log.1` to `.3`, the oldest dropped), set up BEFORE `guard_logs`, so
  the guard that blanks the user's keys out of every line covers the file
  too; an error nobody catches (`sys.excepthook`, `threading.excepthook`)
  goes into the file instead of nowhere. The first line names the version,
  "installed" or "developer" copy and the Python version; nothing about the
  user;
- says what the user must know in a Windows message box (`engine.shell.
  message_box`, over everything): "Planeteer - MAATS could not start: the
  part of it that works in the background did not come up."; Microsoft's
  WebView2 missing (checked in the registry BEFORE the window opens: OK
  opens Microsoft's download page and stops, Cancel tries anyway, in case
  the check is wrong; this box offers a choice and does not name the log
  file); the window's parts could not be loaded (any error from
  `open_window`: the box names Smart App Control as a likely cause, without
  claiming it, and the details stay in the log; after Cancel on the
  WebView2 box it names WebView2 instead); "Planeteer - MAATS stopped because
  of an error it did not expect." (`run.start()`). All but the WebView2 box
  name the log file;
- the map tool (`tools/get_pack.py`, started by `engine/mapjob.py` with the
  same windowless Python) starts the console program `pmtiles.exe` with
  `CREATE_NO_WINDOW` (`get_pack.NO_WINDOW`). Without it Windows would give
  each start its own black window, open for the whole download, and closing
  it would stop the download. A developer copy never showed this: there the
  map tool runs under `python.exe` with a hidden console its children share.

With a console (`python run.py`, the developer copy and every test) nothing
changes: log lines and these sentences go to the console, and no box ever
opens (a box would stop a test). A missing WebView2 is then only a warning.
The window and the taskbar show the app's icon (`app\planeteer.ico`, made from
the logo by `tools/make_icon.py`) instead of Python's, when the file is there;
so does the page (`GET /favicon.ico`).

## Installing

How a person gets the app without Python or Node (December 2026). Built:
the program folder, the version in one place, the release build, the
installer and uninstaller (round 1); knowing about updates (asking GitHub
once a day, the line in the top strip, Settings > About), the icon made from
the logo, and the GitHub workflows that test and publish a release (round 2);
the one-button update, whose swap code Install uses too (round 3). The update check is the one
thing here that contacts anything when the app runs: see "Starting",
AMENDED a third time, and "Knowing about updates" below.

**The release zip** is `MAATS-windows-x64.zip`, always this name, so that
`https://github.com/PastFumbler/MAATS/releases/latest/download/MAATS-windows-x64.zip`
always gives the newest one (never rename it). About 16 MB; 36 MB, 534
files, unpacked. Beside it, `SHA256SUMS.txt` (`<hash>  MAATS-windows-x64.zip`).
Inside, one top folder, installed as `Planeteer-MAATS` (the zip's top
folder itself is still named `Planitir-MAATS`, for the 0.2.x versions'
update checks: see "The rename to Planeteer"):

```
Planitir-MAATS\
  Install.cmd              one line: starts install.ps1 with Windows PowerShell
  install.ps1, uninstall.ps1, README-FIRST.txt     (from installer\)
  release.json             {"version": "0.2.0", "commit": "<sha>", "python": "3.14.10"}
  LICENSE                  the app's MIT licence
  THIRD-PARTY-NOTICES.txt  Python's licence, each package's licence and notice files,
                           the WebView2 SDK note, the page's packages (THIRD-PARTY-LICENSES.txt)
  runtime\                 python.org's embeddable Python 3.14.10 + Lib\site-packages
    Planeteer-MAATS.exe     a copy of pythonw.exe with the app's logo as its icon
                           (taskbar, Alt+Tab, shortcuts; set by make_release.py's
                           set_exe_icon, added 5 December 2026, which drops the
                           Python Software Foundation's signature on this copy only;
                           python.exe and pythonw.exe stay signed). Task Manager
                           shows the app's name
    Planitir-MAATS.exe     the same bytes under the name from before the rename (0.2.x
                           checks for it; shortcuts made before the rename open it)
    python314._pth         python314.zip / . / Lib\site-packages / ..\app / import site
  app\
    run.py, LICENSE, engine\, tools\get_pack.py, tools\get_places.py
    window\dist\           the release page build: no source maps
    planeteer.ico
    planitir.ico           a copy, for shortcuts made before the rename
```

The `._pth` file makes that Python isolated: the PC's `PYTHON*` settings and
the user's own packages are never used, the script's folder is not added,
and `..\app` is what lets `from engine ...` work (also in the map and
place-list tools, which the engine starts with the same `sys.executable`).
`MAATS_HOME` still works (it is not a `PYTHON*` setting).

**Installed or developer copy** (`engine/install.py`). `release.json` beside
`app\`, and no `.git` in it: an installed copy (`is_installed()`,
`program_folder()` is the folder above `app\`). Anything else is a developer
copy set up from the source, which will never update itself. Nothing in
`engine/install.py` writes anywhere.

**The version** lives in one place, `__version__` in `engine/__init__.py`
(X.Y.Z, only ever going up: a fix adds 1 to Z, something new adds 1 to Y).
Everything else takes it from there: `release.json`, the name given to the
services (`engine.PRODUCT` = `MAATS/<version>`, in `PLAIN_USER_AGENT`,
`user_agent()` and the `Digitraffic-User` header), Settings > About (as
before, from `GET /api/status`). `window/package.json` stays `0.0.0`: it is
never published, and a second number to keep in step would only drift. A
release tag must be `v<version>`; the build refuses any other.

**The build** (`tools/make_release.py`, the same steps on this PC and, later,
on GitHub):

1. The tag, if given, must be `v<version>`. `--check-tag vX.Y.Z` only checks.
2. The app's files are the files git knows (`git ls-files`: committed, or new
   and not ignored), and of those only `run.py`, `LICENSE`, `engine/`,
   `tools/get_pack.py` and `tools/get_places.py`. Uncommitted changes are
   refused unless `--allow-dirty` (a trial; `release.json` then says
   `<sha>-dirty`). So private notes, keys, settings, packs, tests and docs
   can never get in.
3. The page: `node build.mjs --release --out <scratch>` (minified, no
   source maps; the licence comments in `app.js.LEGAL.txt` and every bundled
   package's licence text in `THIRD-PARTY-LICENSES.txt`). Needs
   `window\node_modules` (`--npm-ci` runs `npm ci` first). Twelve packages
   carry no licence file of their own (@loaders.gl/*, @math.gl/*,
   @protomaps/basemaps, pmtiles): their project's licence, copied from the
   project's repository, is kept in `window/licences/` and named in
   `LICENCE_TEXTS` (`build.mjs`). A package with no licence text from
   either place stops the release build.
4. Downloads, each pinned and checked by its SHA-256, kept in `<out>\cache`
   so a second build asks nobody: the embeddable Python (address and hash in
   `make_release.py`; the hash is the one on python.org's release page) and
   the 17 packages of `requirements-runtime.txt` (pywebview, aiohttp and
   what they need at run time; `name @ <files.pythonhosted.org address>
   --hash=sha256:...`, the cp314 win_amd64 wheels). Only those two hosts.
   proxy_tools has no wheel on PyPI: its source is checked the same way and
   its one folder of plain Python copied in. Its licence text, which the
   package does not carry, is `tools/licences/proxy_tools.txt`; a package
   with no licence file and no such text stops the build.
5. Unpacking refuses any path that could land outside its folder (absolute,
   `..`, a drive letter) and any link; a wheel's `*.data` folder (console
   scripts) is left out.
6. The deny list: nothing named `keys.json`, `settings.json`, `.git`,
   `tests`, `docs`, `node_modules`, `__pycache__`, `.env`, nothing ending
   `.map`, `.pmtiles`, `.mbtiles`, `.part`, `.token`, `.pyc`, `.tmp`,
   anywhere in the folder, and no Markdown file outside `app\engine\` (notes);
   otherwise no zip.
7. The zip (files in name order, each dated with the commit's time in UTC
   and marked as made on Windows, whatever the PC's time zone and system),
   `SHA256SUMS.txt`. The same folder gives the same bytes with the same
   Python; another Python's zlib may pack the same files differently, so a
   zip built here and one built on GitHub are not promised to match byte for
   byte.
8. The smoke test: the zip is unpacked into a scratch folder; its own Python
   loads the packages and .NET (pythonnet), then starts `app\run.py
   --no-window --source fake` with `MAATS_HOME` in scratch, and the page must
   answer 200 with its title within a minute.

The output folder `dist-release\` and `planeteer.ico` are git-ignored: the
zip and the icon are built, never stored in the repository.

**The icon** (`tools/make_icon.py`) is the logo, `docs/logo/planeteer-maats-logo.svg`,
drawn at 16, 24, 32, 48, 64, 128 and 256 pixels by headless Microsoft Edge
through the Playwright of `window\node_modules` (the window tests' own; no
new package): each size drawn from the SVG itself onto a canvas, its pixels
packed by the tool as PNGs into one `.ico` (about 22 KB; the tool refuses
one over 64 KB). Edge is told it can look up no host and is given nothing
but the SVG. The window and the taskbar (pywebview's `icon`), the Start menu
and desktop shortcuts and the entry in Settings > Apps (`app\planeteer.ico`,
`install.ps1`), and the page's own icon (`<link rel="icon" href="/favicon.ico">`,
answered by the engine) all use this one file. A copy without it (a
developer copy where the tool was never run) shows Python's icon, and
`/favicon.ico` answers 204. Making it needs Node, `window\node_modules`
and Edge, as the page build and the window tests do; the release build
stops with a plain sentence when they are missing (`--icon <file.ico>`
gives another picture).

**Install** (`install.ps1`, per Windows user, no administrator, Windows
PowerShell 5.1, plain ASCII so that it reads the same in every code page):

1. Refuses to run without `runtime\` and `release.json` beside it ("Please
   extract the zip first": Windows' zip view unpacks only the one file).
2. Needs 64-bit Windows and WebView2 (registry value `pv` above 0.0.0.0
   under `EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`, machine
   or user); if missing, says so, opens Microsoft's page, stops (exit 2).
3. Refuses a target that overlaps the data folder or its own folder, and a
   target that exists but holds no `release.json` (someone else's folder),
   saying to move or delete it. A target with no files in it at all (left by
   an interrupted uninstall) is removed and the install goes on.
4. Installed already: the app must be closed first (any process running
   from the folder); a zip older than the installed version asks first.
5. The file work is the swap code of the one-button update, run by the
   extracted folder's own Python: `runtime\python.exe -I app\engine\updater.py
   install --from <extracted folder> --to <target> --data <data folder>`
   (round 3; `-Python` gives another Python, for the tests, whose stand-in
   zip has none). It copies the extracted folder to `<target>.new`, renames
   the old one to `<target>.old`, the new one into place, removes `.old`: a
   failed copy changes nothing. Each rename is tried for 5 seconds (a window
   or helper that is just closing); if something still uses the folder (a
   window open in it, say), `.new` is removed and it says so in plain words:
   "Something is still using <folder> (a window open in it?). Close it, then
   run Install again. Nothing was changed." Leftover `.new`, `.ready`, `.old`,
   `.failed`, `.update` and `.removing` folders (an update cut off half-way)
   are removed first, with the updater's copy in `%TEMP%` that
   `.update\result.json` names and any `maats-updater-*` folder there over an
   hour old. It refuses a target that overlaps the data folder or the extracted
   folder, prints only plain sentences (UTF-8, read as such by install.ps1)
   and writes one line to `<data folder>\logs\update.log`. A folder without
   `app\engine\updater.py` or `runtime\python.exe` is "not a whole copy of
   the zip: extract the zip again". `Unblock-File` on the copy. Any other error
   ends in a plain sentence and "Press Enter to close this window" (a
   `trap`), never a window that closes at once.
6. Start menu entry `Planeteer - MAATS.lnk` (target `runtime\Planeteer-MAATS.exe`,
   argument `"<program>\app\run.py"`, working folder the program folder,
   icon `app\planeteer.ico`), a desktop shortcut unless the user says no (Enter = yes since 5 December
   2026; it then says "Desktop shortcut ... done"), and
   the entry in Settings > Apps under
   `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Planeteer-MAATS`
   (DisplayName, DisplayVersion, Publisher, InstallLocation, DisplayIcon,
   EstimatedSize, NoModify, NoRepair, URLInfoAbout, UninstallString running
   `uninstall.ps1`). A shortcut of the same name that opens something
   outside the program folder (one set up by hand for a developer copy) is
   never replaced: it is left as it is, and Install says so.
7. Offers to start the app.

The program goes to `%LOCALAPPDATA%\Programs\Planeteer-MAATS`, whose name
differs from the data folder `%LOCALAPPDATA%\MAATS` on purpose. The data
folder is never part of the program and never touched by installing.

A copy from before the rename beside it (`Programs\Planitir-MAATS` holding a
`release.json`) is replaced (0.3.0): it counts as the installed version (the
app must be closed, an older zip asks first), and once the new copy is in
place its shortcuts named `Planitir - MAATS.lnk` (only those that open it or
the new folder), its entry `...\Uninstall\Planitir-MAATS` (only when its
`InstallLocation` is that folder or the new one) and the folder itself, with
what its updates left beside it, are removed. Install says so: "The copy
from before the rename (Planitir - MAATS, <folder>) was replaced by this
one.", "Removed the old shortcuts: ...", "Settings > Apps: the old entry
'Planitir - MAATS' is replaced by 'Planeteer - MAATS'." A shortcut or an
entry of the old name that names something else is left as it is.

**Uninstall** (`uninstall.ps1`, from Settings > Apps): runs from a copy in
`%TEMP%` (a folder cannot be removed while the script inside it runs, nor
while it is a program's current folder: both the PowerShell location and
the process's own current folder move to `%TEMP%`), asks the user to close
the app (closes nothing by force), and acts only on a folder holding
`release.json`, `runtime\` and `app\`. It first renames that folder to
`<target>.removing` (tried for 5 seconds). If something still uses it, that
fails at once and nothing is removed: the Start menu entry, the entry in
Settings > Apps and the uninstaller all stay, so uninstalling again works.
Only then go the shortcuts (only those that open something inside the
program folder; one of the same name that opens something else is left and
named), the entry, and the renamed folder with what an update left beside
it (`.new`, `.ready`, `.old`, `.failed`, `.update` with its download) and
the updater's copy in `%TEMP%` that `.update\result.json` names (only a
`maats-updater-*` folder directly in the temporary folder, never through a
link); files still in use there are named for deleting later. Then it
names the data folder and its size and asks; only an exact `YES` deletes
it, anything else keeps it. Whichever name the copy has (0.3.0): the
shortcuts named `Planeteer - MAATS.lnk` or `Planitir - MAATS.lnk` that open
the program folder, and the entry under either key (`...\Planeteer-MAATS` or
`...\Planitir-MAATS`, beside the one it was given) whose `InstallLocation` is
the program folder (the key it was given also when it names no folder, as
before; an entry naming another folder is left and named). For a copy moved
to the new name by its update, what that update left beside the old folder
(`Planitir-MAATS.update` with the download) goes too, unless a folder
`Planitir-MAATS` is still there.

Every place either script touches can be passed in (`-Target`,
`-StartMenu`, `-Desktop`, `-RegistryKey`, `-DataFolder`, and `-*Answer` for
what the user would type, `-Quiet` to never wait for a key), so that
`tests/engine/test_install_script.py` runs them for real in pytest's scratch
folder with a throwaway registry key it deletes.

### Knowing about updates (`engine/updates.py`, round 2)

**The question.** `GET https://api.github.com/repos/PastFumbler/MAATS/releases/latest`
with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version:
2022-11-28`, `User-Agent: MAATS/<version> (https://github.com/PastFumbler/MAATS)`
and, once an answer was kept, `If-None-Match: <its ETag>` (with the same
Accept, or GitHub answers in full). No key, no cookies, nothing about the
user. GitHub's answer never includes drafts or pre-releases. 15 seconds at
most; redirects followed only to `https://api.github.com` (a renamed
repository answers 301), at most three; a body over 2 MB is not read.

**When.** A minute after the start if the last question is over a day old,
then once a day while the app is open (the timer looks at the clock at least
once an hour, so a PC that slept asks soon after it wakes); never while the
setting `check_updates` is off. Settings > About's Check now: at once, at
most once a minute counting every question (429 otherwise), also with the
setting off. Without a key GitHub allows 60 questions an hour per internet
address, and GitHub's documentation says a 304 still counts (not measured
here: the only live question so far got a 404): once a day is far below.

**The answers.**

| GitHub answers | The check says | Next question |
|---|---|---|
| 200, a release `vX.Y.Z` strictly newer than this version, with `MAATS-windows-x64.zip` at exactly `https://github.com/PastFumbler/MAATS/releases/download/<tag>/MAATS-windows-x64.zip` | `available` | in a day |
| 200, the same or an older version | `newest` | in a day |
| 200, a tag not of the form vX.Y.Z, or no such zip (a release made by hand, an upload that failed) | nothing newer from this answer, never a downgrade: a release found before stays as it was (`available` if it is newer than this version, else `newest`) | in a day |
| 304 to the saved ETag | what was kept stands (`available` or `newest`, judged against this version) | in a day |
| 404 | `none` (no version published yet) | in a day |
| 403 or 429 | `wait` until `Retry-After` seconds, or `X-RateLimit-Reset` when `X-RateLimit-Remaining` is 0; else an hour (at least a minute, at most a day) | then |
| anything else, or no answer | `offline` | in 6 hours |

`wait` and `offline` say only what happened to the last question: a newer
version found before stays on offer (`latest`, the line, What's new), also
across starts, until GitHub's next real answer replaces it.

The release kept is checked: its tag, its zip's address and size (at most
200 MB), and GitHub's own `digest` when it is `sha256:<64 hex>` (kept for the
one-button update; a release without one still counts). The page "What's
new" opens is built from the tag (`https://github.com/PastFumbler/MAATS/releases/tag/<tag>`),
never taken from the answer. No text of GitHub's (release notes, names) is
ever shown in the window.

**Kept** in `<data folder>\update-check.json` (`--source live` only; written
beside and swapped in, like settings.json): `checked_at`, `next_at`,
`result`, `etag`, `latest` (`{tag, version, page, zip, size, digest}`) and
`dismissed`. A damaged or hand-edited file is read as far as it is valid and
never stops the app. At the next start a kept "available" is judged again
against the version that runs (after an update it reads "newest").

**`--source fake`**: a made-up GitHub that has 9.9.9 (16.2 MB), asked ONLY by
Check now (never by itself, so that no window test sees a line it did not
ask for), after 0.3 s; nothing is contacted, nothing written. **`--source
none`**: nothing is asked; Check now answers 409 "Nothing is asked with
--source none."

**UPDATE** (the answer of `GET /api/update`, `update` in `GET /api/state`,
and the `update` websocket message):

```
UPDATE = {"current": "0.2.0", "installed": true | false,
          "folder": "%LOCALAPPDATA%\\Programs\\Planeteer-MAATS" | null,
          "on": true, "check": "off" | "never" | "checking" | "newest" | "available" | "none" | "wait" | "offline",
          "checked_at": 1764600000.0 | null, "next_at": 1764686400.0 | null,
          "latest": {"version": "0.2.1", "size": 16200000} | null,
          "dismissed": "0.2.1" | null,
          "can_update": true | false, "failed": "0.2.1" | null, "job": JOB | null,
          "after_update": "0.2.1" | null,
          "not_updated": {"version": "0.2.1", "why": "start" | "busy" | "closed" | "refused"} | null}
JOB    = {"version": "0.2.1", "state": "running" | "failed" | "done",
          "step": "Checking the disk" | "Downloading" | "Checking the download" | "Unpacking" | "Restarting",
          "done": 6400000, "total": 16200000, "speed": 500000 | null, "left_s": 19 | null,
          "line": "The update stopped: ... Nothing was changed." | "Restarting on 0.2.1…" | ""}
```

- `installed`: a copy unpacked from the release zip (`engine.install.is_installed()`).
  `folder` names the program folder only in an installed copy, and by
  `%LOCALAPPDATA%`, `%APPDATA%` or `%USERPROFILE%` when it is under one, so
  the user's name is not in it.
- `on` is the setting `check_updates`. `check` is `off` while it is off and
  Check now was not pressed since; `checking` while a question is on its way.
- `latest` only when the release kept is newer than this version and
  `check` is `available`, `checking` (the line does not blink while Check
  now asks again), `wait` or `offline` (a failed question does not hide a
  version already found). `next_at` only while the timer runs (on, and
  `--source live`).
- The one-button update's parts (round 3, "The one-button update" below):
  `can_update` is true only in an installed copy, with a newer version on
  offer, no update running, and that version not the one in `failed` (the
  version whose new copy did not start, kept in update-check.json: it is
  never offered as Update again, only What's new and the zip by hand);
  `job` is the update running, or the last one of this run; `after_update`
  names this run's version when the swap started it (`--after-update`);
  `not_updated` says, in the run that follows it, that an update did not
  happen and why (`start`: the new version did not start and was rolled
  back; `busy`: a file in the program folder stayed in use; `closed`: the
  app did not end in time; `refused`: the swap refused the downloaded copy).

**Routes**, behind the Settings panel's rules (`X-MAATS-Page: 1`, on a POST an
`Origin` that is present and is the engine's own, JSON bodies, answers
through `_reply`):

| Route | Body | Answer |
|---|---|---|
| `GET /api/update` | none | UPDATE |
| `POST /api/update/check` | `{}` | 200 UPDATE once GitHub has answered (or not). 429 `{"error": "Checked a moment ago. Try again in 42 s."}` within a minute of the last question; 409 with `--source none` |
| `POST /api/update/dismiss` | `{"version": "0.2.1"}` | "Later": 200 UPDATE with `dismissed` set (saved); 400 `{"error": "There is no newer version to put off."}` unless it names the version on offer |
| `POST /api/update/install` | `{"version": "0.2.1", "stop_downloads": false}` | Update (round 3): 202 `{"job": JOB}`, the job starts. 403 in a developer copy ("This copy was set up from the source: update it with git pull and a rebuild."); 400 unless it names the version on offer, or for the version whose update did not start before; 409 while an update runs, or with `--source none`; 428 `{"error": "A map download is running. Updating now stops it; you can start it again afterwards.", "ask": true}` (or the place lists') while one runs, until sent again with `"stop_downloads": true` |
| `POST /api/test/update` | `{"installed": true, "note": null \| "updated" \| "start" \| "busy" \| "closed" \| "refused"}` | `--source fake` only (the route does not exist otherwise): the engine plays an installed copy (or this copy again), so that the window tests see Update; the job it runs is made up and installs nothing; `note` shows a note of the one-button update for 9.9.9. 200 UPDATE |
| `POST /api/open` | `{"link": "release"}` | the engine opens the kept release's page in the PC's browser, only under `https://github.com/PastFumbler/MAATS/releases/`; 204; 404 when it holds none |

The setting `check_updates` (true or false, default true) is changed with
`PUT /api/settings` like any other; switched on, the timer wakes and asks
when due.

**The window** (`src/updatelogic.ts`, `src/ui/update.ts`):

- `#update-line` in the top strip, between the line of news and the
  weather (the line of news shortens to make room): "Version 0.2.1 is
  available · What's new · Later" in an installed copy, "Version 0.2.1 is on
  GitHub · What's new · Later" in a developer copy. Quiet: no flash, no
  sound, never takes the keyboard, not over the map, not the news alert
  banner. Shown while `latest` is newer than this version (`check`
  `available`, `checking`, `wait` or `offline`) and "Later" was not said to
  that version or a newer one. **Update** (round 3) shows beside What's new
  only while `can_update` (an installed copy); a developer copy never has
  it. The line's other kinds (`data-kind`, `updateLine` in updatelogic.ts),
  first that applies: the question while a map or place-list download runs
  ("A download is running. Updating now stops it; you can start it again
  afterwards. · Update now · Not now"); the update running ("Downloading
  0.2.1 · 6.10 MB of 15.4 MB · about 20 s left", then "Checking the download
  of 0.2.1", "Unpacking 0.2.1", "Restarting on 0.2.1…", with a small bar
  `#update-bar`, no buttons; "Planeteer - MAATS did not close by itself.
  Close it to finish the update to 0.2.1." when the app is still open 10 s
  after closing for it); the update that stopped (the engine's sentence,
  "Try again" when it may, a cross); "Updated to 0.2.1 · What's new · ×" in
  the run the swap started; "The update to 0.2.1 did not start; you are
  still on 0.2.0. Nothing of yours was changed. · Download it by hand · ×"
  (or why else it did not happen: a busy program folder names what to
  close, "another Planeteer - MAATS window, or a folder window open in it")
  in the run after one that did not happen. A note closed with the cross
  stays closed for this window, also over a reload (`sessionStorage`
  `maats-update-notes-closed`; the engine keeps the last update's note until
  the app closes). In the short and icon forms these say a few words
  instead, always with the version and the reason (`#update-brief`:
  "Downloading 0.2.1", "Restarting on 0.2.1…", "Close the app to finish",
  "Update to 0.2.1 stopped", "Updated to 0.2.1", "0.2.1 did not start",
  "0.2.1: program in use", "0.2.1: app did not close", "0.2.1 not
  installed"; "Download it by hand" becomes "Get the zip"); the whole
  sentence is in the tooltip.
  What's new: `POST /api/open {"link": "release"}`. Later: `POST
  /api/update/dismiss`; the line goes at once. **Room**: the line takes
  room only from the line of news. ui/update.ts measures the strip (when
  the line's sentence changes, and through a ResizeObserver whenever the
  window or a readout changes size) and shows the widest of its forms
  (`data-form`, `lineForm` in updatelogic.ts) with which the strip does not
  overflow and no other part of it (the name, the counters, the search
  button, the weather, the clock) is narrower than without the line:
  `full` "Version 0.2.1 is available · What's new · Later"; `short` "0.2.1
  is out · Later" (What's new says the version itself); `icon`, an arrow
  (What's new) and a cross (Later), their words kept for screen readers and
  in the tooltips; a note or the update running keeps its short words in
  `icon` ("0.2.1 did not start ×", "Downloading 0.2.1" and a shorter bar),
  in place of the arrow. Only when not even `icon` fits so may the weather's
  words ("Overcast") shorten for it (`#strip-top.is-update-tight`); after
  that comes `bare`, the arrow and the cross alone (a note's words gone too).
  When nothing fits (a 1,000 px window with Ships, Planes and Weather all on),
  the line waits for room; About still says it. While the keyboard is on
  one of the line's buttons, the fit waits until it leaves. Measured with
  Ships, Planes and Weather on at 1,000 to 1,920 px (tests/window/update.test.mjs).
  The sentence is also in `#update-said` (outside the strip, role
  `status`, seen by screen readers only), whatever the form.
- Settings > About (see "Settings panel", About).
- bus event `update` (sent by net): UPDATE, already checked (`cleanUpdate`),
  from the state and from every `update` message.

### The one-button update (`engine/updatejob.py`, `engine/updater.py`, round 3)

Update, pressed once in an installed copy, replaces the whole program
folder with the new version's and restarts the app on it. The data folder
(maps, settings, keys, place lists) is never part of it.

**Never in a developer copy.** A folder with `.git`, or without
`release.json` beside `app\`, never updates itself: the route answers 403,
the window shows no Update button, and the swap refuses such a program
folder as well.

**The job** (`engine/updatejob.py`, `UpdateJobs`, started by `POST
/api/update/install`; one at a time; its progress is UPDATE's `job`, sent at
most once a second):

0. *One at a time, whichever window*: the job first takes the lock
   `<program>.update\update.lock` (an open file with its first byte locked,
   `msvcrt.locking`; Windows lets go of it when the app ends, even after a
   crash), and holds it until the app ends (or the job stops). Held by
   another app (two windows, the app started twice): "The update stopped:
   another Planeteer - MAATS window is already updating. Close this one.
   Nothing was changed.", and nothing of the other one's is touched. The
   tidy-up at a start does nothing while the lock is held.
1. *Checking the disk*: at least four times the zip's size free on the
   program folder's drive. Leftover `<program>.new`, `<program>.ready` and
   what is in `<program>.update` (but the lock) are removed (never through
   a link).
2. *Downloading*, by the engine (aiohttp), into `<program>.update\` beside
   the program folder (never the data folder): first `SHA256SUMS.txt`, then
   `MAATS-windows-x64.zip`. Each from exactly
   `https://github.com/PastFumbler/MAATS/releases/download/<tag>/<name>` (built
   from the tag, never taken from GitHub's answer); redirects (at most five)
   only to `github.com`, `release-assets.githubusercontent.com` and
   `objects.githubusercontent.com`, HTTPS only, no other port, no user in the
   address; no cookies; `User-Agent: MAATS/<version> (https://github.com/PastFumbler/MAATS)`.
   The zip stops as soon as it grows past the size GitHub gave (never past
   200 MB), and must end at exactly that size ("cut short" otherwise); a
   connection with no byte for 60 s is given up. The tests point the
   address at a stand-in on 127.0.0.1 (`UpdateJobs.base`, plain http only to
   that same stand-in): the shipped app knows only GitHub's addresses.
3. *Checking the download*: its SHA-256 must equal its one line in
   `SHA256SUMS.txt`, and GitHub's `digest` when GitHub gives one (a release
   without it is still accepted: the first release's checking code stays in
   use for ever).
4. *Unpacking*, into `<program>.new\`: every member is checked before
   anything is written: all under the zip's one top folder (from 0.3.0
   `Planeteer-MAATS/` or `Planitir-MAATS/`, the same for every member;
   0.2.x takes only `Planitir-MAATS/`), no absolute path, no `..` or `.`, no drive letter or
   `:`, no backslash, no part ending in a dot or space, no control
   character, no name Windows takes as a device (`CON`, `PRN`, `AUX`, `NUL`,
   `COM0`-`COM9`, `LPT0`-`LPT9`, with any ending: `con.txt`), no link, no
   name twice, at most 20,000 files and 600 MB
   unpacked (a release is 537 files, 36.5 MB). The unpacked `release.json`
   must name the tag's version, and `runtime\pythonw.exe`,
   `runtime\Planeteer-MAATS.exe` or `runtime\Planitir-MAATS.exe` (either
   from 0.3.0; 0.2.x asks for `runtime\Planitir-MAATS.exe`), `app\run.py`
   and `app\engine\updater.py` must be there.
5. *Restarting*: a map or place-list download still running is stopped (the
   user said "Update now"; closing would stop it anyway). The NEW version's
   `runtime\` without `Lib\site-packages` (about 20 MB) and its
   `app\engine\updater.py` are copied to `%TEMP%\maats-updater-<random>\`
   and started from there, on their own (`DETACHED_PROCESS`, a new process
   group, no window): `runtime\pythonw.exe -I updater.py swap --program
   <program> --new <program>.new --data <data folder> --version 0.2.1
   --from-version 0.2.0 --wait-pid <this app> --restart`. A second later the
   app closes its window (`engine.shell.close_window`; with `--no-window`,
   the engine stops), which ends it: once closed for the update, run.py ends
   the process at once (`os._exit` after the log is flushed), so that a
   worker thread still finishing never keeps the swap waiting. Still open
   10 s later (a window that did not close): the line says "Planeteer - MAATS
   did not close by itself. Close it to finish the update to 0.2.1." (closed
   within the swap's minute, the update goes on); 70 s after closing, the
   swap has given up: the job ends "The update to 0.2.1 was not put in
   place: Planeteer - MAATS did not close in time. Nothing was changed. You
   can try again.", what the swap left goes (when its `result.json` says
   `not-closed`), the lock is let go, and Update may be pressed again.

Anything that stops the job before step 5 says why in one plain sentence
("The update stopped: <reason> Nothing was changed.") and removes `.new`
and what it put in `.update`; the app carries on, and Update may be
pressed again. The reasons: "there is not enough free disk space (it needs
64.3 MB)." (before), "there is not enough free disk space." (the disk
filled while downloading or unpacking, ENOSPC or Windows' error 112 or 39),
"the download did not arrive whole (no internet, or it was cut).", "the
download was cut short.", "the download is bigger than GitHub said.",
"GitHub sent the download somewhere else.", "the release's files are not
on GitHub (yet).", "GitHub did not hand out the download (it may be busy).
Try again later." (any other answer), "the release on GitHub has no
checksum for the download, so it cannot be checked.", "the download is not
the file that was published (it may have been damaged on the way). Try
again later." (either checksum), "the download does not look like a
release of Planeteer - MAATS." (an unsafe name, a link, a name twice, too
many files), "the download unpacks to far more than a release does.", "the
download says it is version X, not Y.", "the download is not a whole copy
of the program.", "the download could not be unpacked." (a file Windows
would not write: a name too long, a file where a folder goes), "the
download could not be saved on this PC.", "the part that puts it in place
could not be copied.". The detail (which file, which error, GitHub's
answer) goes to the log only.

**The swap** (`engine/updater.py`, standard library only, never imports
`engine`: it runs from the copy in `%TEMP%`, never from a folder it renames;
the same code does Install's file work, `updater.py install`):

1. Refuses, touching nothing, when the data folder is inside, equal to or
   above the program folder, the new folder, `.ready`, `.old` or `.failed`;
   when the new folder
   is not beside the program folder, or does not hold the version named; when
   the program folder has `.git` or no `release.json`. (With `--restart`,
   once the app has ended, the old version is started again.)
2. Waits for the app's process to end (60 s at most). If it does not:
   nothing is changed, nothing is started (the app is still there, and says
   so itself), and `result.json` says `not-closed` (the next start says so).
3. Moves `<program>.new` aside as `<program>.ready` first: a file held in
   the new copy (a virus scan of the new exe) is waited for while the
   program folder is still in place. Then renames `<program>` to
   `<program>.old` and at once `<program>.ready` to `<program>` (same
   folder, so each rename is one step): the program folder is missing for
   a moment only. A rename that fails because a file is busy (an Explorer
   window, an antivirus scan, another window of the app) is tried again
   every half second for 30 s; the second of the pair gets 2 s, and if it
   fails `.old` goes straight back and the pair is tried again until the
   30 s are up. If it never goes through, everything is as it was
   (`.ready` back to `.new`) and the old version is started again (`busy`).
4. Writes the new version as `DisplayVersion` of the entry in Settings >
   Apps, only when that entry's `InstallLocation` is this program folder (a
   copy elsewhere never changes another's entry). From 0.3.0 the entry is
   looked for under both names (see "The rename to Planeteer").
   A copy from before the rename (its folder named `Planitir-MAATS`) is
   moved to the new names instead of steps 3 and 4: see "The rename to
   Planeteer".
5. Starts the new version as its Start menu entry does,
   `runtime\Planeteer-MAATS.exe app\run.py --after-update <program>.update\ok`.
   The new app writes that ok-file once its page has connected to the
   engine (the first websocket; only that one path, beside its own program
   folder). No ok-file within 90 s, or the new app ended: it is stopped
   (with what it started, `taskkill /T`), `<program>` goes aside as
   `<program>.failed`, `.old` comes back, `DisplayVersion` goes back, and the
   old version starts with `--update-failed 0.2.1` (`not-started`).
6. Writes `<program>.update\result.json` (`{"result": "ok" | "not-started" |
   "busy" | "not-closed" | "refused", "version", "at", "helper"}`) and each
   step, folder names only, to `<data folder>\logs\update.log`.

**After the swap** (`run.py`, `UpdateCheck` in updates.py):

- `--after-update <ok-file>`: this run is the new version. UPDATE's
  `after_update` says so ("Updated to 0.2.1"); nothing is removed yet:
  `.old` is kept until the new version has started once.
- `--update-failed <version>`: the old version again. `not_updated` says why
  (read from `result.json`; `start` when it does not say); after `start` the
  version is kept as `failed` in update-check.json and never offered as
  Update again. What the update left goes, as below.
- Any other start of an installed copy: a `not-closed` result is said once;
  then, 5 s later and in a thread (the updater that started this run may
  still be ending), and only while no other window holds the update's
  lock: `<program>.old`, `<program>.failed`, `<program>.new` and
  `<program>.ready` (when a result is there, or when over an hour old: a
  swap cut off before it wrote one; a fresh one may be a swap under way),
  the updater's copy (only a `maats-updater-*` folder directly in
  `%TEMP%`, as `result.json` names it; any such folder over a day old too)
  and `<program>.update` are removed. In a copy named `Planeteer-MAATS`
  (0.3.0), what an update left beside a folder `Planitir-MAATS` that is no
  longer there (`Planitir-MAATS.update` with the download, and any `.new`,
  `.ready`, `.old`, `.failed`) goes too, once nothing holds its lock.

`%LOCALAPPDATA%\MAATS` is never touched by any of it, but for the log line.

**`--source fake`**: Update runs a made-up job (the same steps, about 4 s,
progress included) that downloads and installs nothing and ends with "Test
data: nothing was installed."; a developer copy still has no Update unless
the window tests make the engine play an installed copy (`POST
/api/test/update`). **`--source none`**: never (409).

**Tried for real** (4 December 2026, in a scratch folder: the program folder,
the data folder, `%TEMP%`, the Start menu and a throwaway registry key under
`HKCU\Software\MAATS-tests`, all removed afterwards). Two zips built by
`make_release.py` from this working copy (0.2.0, and a 0.2.1 made only for
the test), served by a stand-in GitHub on 127.0.0.1; the installed 0.2.0
started through a small harness that points its two GitHub addresses at
the stand-in. Install (through the swap code) put 0.2.0 in place; Check now
found 0.2.1; Update through `POST /api/update/install` downloaded, checked
and unpacked it, the 0.2.0 window closed by itself, the swap put 0.2.1 in
place in about 2 s, and 0.2.1 opened (`Planitir-MAATS.exe --after-update`)
and its page connected 8 s later; the entry said 0.2.1; the next start
removed `.old`, the download and the updater's copy. Then 0.2.0 was put back
by Install (asked first: older), a 0.2.1 whose `run.py` ends at once was
served, and Update rolled it back: the swap saw the new version end, put
0.2.0 back, set the entry back to 0.2.0 and started 0.2.0 with
`--update-failed 0.2.1`, which remembered 0.2.1 as failed and removed the
failed copy. The data folder's files were unchanged throughout.

### The rename to Planeteer (6 December 2026, 0.3.0)

The owner, 5 December 2026: "Rename every mention of planitir to Planeteer".
From 0.3.0 the app is "Planeteer - MAATS" everywhere a person sees it (the
window, the top strip's "PLANETEER" over "MAATS", every sentence and credit,
the installer, the shortcuts, Settings > Apps, the release's title on
GitHub, these documents, the logo `docs/logo/planeteer-maats-logo.svg` and
its text). A fresh install goes to `%LOCALAPPDATA%\Programs\Planeteer-MAATS`,
with `Planeteer - MAATS.lnk` opening `runtime\Planeteer-MAATS.exe`, the icon
`app\planeteer.ico` and the entry `...\Uninstall\Planeteer-MAATS`.

**The trap, and what is kept for it.** An update is checked by the version
already installed, and every copy installed so far is 0.2.x, whose check
asks for the zip's top folder `Planitir-MAATS/` and the file
`runtime/Planitir-MAATS.exe` ("the download does not look like a release of
Planitir - MAATS." otherwise). So 0.3.0's zip keeps its top folder named
`Planitir-MAATS` and ships `runtime\Planitir-MAATS.exe` (the same bytes as
`Planeteer-MAATS.exe`, the logo included) and `app\planitir.ico` (a copy of
`planeteer.ico`), which also keep a shortcut made before the rename working
when its copy is updated in place. From 0.3.0 the check takes either top
folder (one for the whole zip) and either program name
(`updatejob.TOPS`, `NEEDED_ONE_OF`), so a later release, once every copy
runs 0.3.0 or newer, may drop the old names. `tests/engine/test_updatejob.py`
runs 0.2.3's own unpack and checks (read from the commit of v0.2.3, 2c8dcba)
on a zip laid out as 0.3.0's, and shows that a zip under the new top folder
alone would be refused by 0.2.3.

**Moving a copy to the new names.** The swap is run by the NEW version's
`updater.py` (copied to `%TEMP%` from the download), with the program folder
the old version names. When that folder is named `Planitir-MAATS`, the swap
(`Swap._move_to_new_names`), once the app has ended:

1. Checks first, changing nothing: no folder `Planeteer-MAATS` beside it
   (and no link), the data folder not in the way; what a cut-off run left
   beside that name (`Planeteer-MAATS.new` ...) is removed; the shortcuts
   are read (`Planitir - MAATS.lnk` and `Planeteer - MAATS.lnk` in the Start
   menu folder and on the desktop, by Windows PowerShell's `WScript.Shell`,
   no window). A shortcut of the new name that opens something else where an
   old one of ours is to be replaced, or shortcuts that cannot be read: the
   update is done in place as before (below).
2. Renames `Planitir-MAATS.new` to `Planeteer-MAATS`, then `Planitir-MAATS`
   to `Planeteer-MAATS.old` (no moment without a program here: the two
   folders have different names).
3. Moves the entry in Settings > Apps (`...\Uninstall\Planitir-MAATS`, or the
   key it was given, or that key's sibling of the other name, whichever
   names the old folder as `InstallLocation`) to `...\Uninstall\Planeteer-MAATS`
   with every value kept but `InstallLocation`, `DisplayName`, `DisplayIcon`,
   `UninstallString` (`uninstall.ps1` of the new folder) and `DisplayVersion`.
4. Makes `Planeteer - MAATS.lnk` as Install does (target
   `runtime\Planeteer-MAATS.exe`, argument `"<new folder>\app\run.py"`, the
   new folder as working folder, icon `app\planeteer.ico`) and removes the
   old one: in the Start menu folder always (a Start menu entry is what
   Install makes; one named `Planeteer - MAATS.lnk` that opens something
   else is left alone there), on the desktop only where there was a
   shortcut of the old name opening the old folder. A shortcut of the old
   name that opens something else is never touched.
5. Starts the new version from the new folder with `--after-update
   Planeteer-MAATS.update\ok`; `result.json` goes to `Planeteer-MAATS.update`,
   where the new version looks.

A step of 2 to 4 that fails puts back everything done so far (the bytes of
each shortcut and every value of both registry keys, as they were) and the
update goes on in place, as before the rename: the folder, shortcuts and
entry keep the old name and still work (`Planitir-MAATS.exe` and
`planitir.ico` are in the new version), and the next update tries the move
again. The folders go back first: if the old copy cannot be put back (a
file held in it), nothing more is undone and the move goes on under the
new name, its other steps done as well as they can be, so a runnable copy
is never moved away; if the new copy cannot be moved back to
`Planitir-MAATS.new`, it is removed (else it would stop every later move)
and the old version is started again. A 0.2.x copy started
again after a failed update is started with its own
`runtime\Planitir-MAATS.exe` (`updater.app_exe`).
If the new version does not start (no ok-file within 90 s, or it
ended), all of it goes back: the new folder to `Planitir-MAATS.failed`,
`Planeteer-MAATS.old` back to `Planitir-MAATS`, the registry keys and the
shortcuts exactly as they were, `Planeteer-MAATS.update` removed, and the old
version started with `--update-failed` (`result.json` in
`Planitir-MAATS.update`, where it looks). The next start of the new version
removes `Planeteer-MAATS.old`, its own `.update` and the old folder's
`Planitir-MAATS.update` (with the download; its lock was let go when the old
version ended). `--start-menu`, `--desktop` and `--registry-key` name the
places (this user's own by default: `%APPDATA%\Microsoft\Windows\Start
Menu\Programs` and the desktop as Windows names it); the tests give scratch
folders and throwaway keys (`tests/engine/test_updater.py`: the move, a
start menu entry made and a desktop shortcut only where there was one,
shortcuts of someone else's, a folder of the new name already there, a step
that fails, both kinds of failed start). Install does the same move its own
way (above), and Uninstall removes either name.

**Tried for real** (6 December 2026, in a scratch folder: the program
folder, the data folder (`MAATS_HOME`), `%TEMP%`, the Start menu and desktop
folders and a throwaway registry key under
`HKCU\Software\PlanitirMAATS-RenameCheck`, all removed afterwards). The
published v0.2.3 zip from GitHub was installed by its own `install.ps1` into
`...\Programs\Planitir-MAATS` (Start menu entry, desktop shortcut, the entry
`...\Planitir-MAATS`). A 0.3.0 candidate built by `make_release.py
--allow-dirty` from this working copy (545 files; top folder
`Planitir-MAATS`) was served with its `SHA256SUMS.txt` and a latest-release
answer by a stand-in GitHub on 127.0.0.1. The installed 0.2.3 ran with
`--no-window --no-tour` through a small harness that points its two GitHub
addresses at the stand-in, names the throwaway key, and adds the scratch
`--start-menu`/`--desktop` to the updater's command (0.2.3 passes neither,
and the real ones must not be touched). Check now found 0.3.0; Update
(`POST /api/update/install {"version": "0.3.0"}`) downloaded, checked and
unpacked it with 0.2.3's own checks, and closed 0.2.3; the new updater
moved the copy (about 3 s: `Planeteer-MAATS` with 0.3.0,
`Planeteer-MAATS.old` with 0.2.3, both shortcuts now `Planeteer - MAATS.lnk`
opening `Planeteer-MAATS\runtime\Planeteer-MAATS.exe` with
`app\planeteer.ico`, the entry under `...\Planeteer-MAATS` naming the new
folder, `Planeteer - MAATS`, 0.3.0, its icon and uninstaller, the old key
gone) and started 0.3.0 from the new folder, whose page connected 9 s
later (`result: ok`). The next start (`--no-window --no-tour`) removed
`Planeteer-MAATS.old`, `Planeteer-MAATS.update`, `Planitir-MAATS.update` and
the updater's copy; `/api/update` said 0.3.0 installed in the new folder.
`uninstall.ps1` then removed the folder, both shortcuts and the entry,
and kept the data folder; in it only `logs\update.log` had changed (the
swap's lines). The real install, Start menu, desktop and entries were never
touched.

### Building and publishing a release (`.github/workflows/`, round 2)

Written, not yet run (they run only on GitHub).

**`release.yml`**, on a pushed tag `v[0-9]+.[0-9]+.[0-9]+`, on `windows-2025`:
`permissions: {}` at the top and `contents: write` only on its one job;
every action pinned by its commit (actions/checkout v7.0.1,
actions/setup-python v7.1.0, actions/setup-node v7.2.0; `persist-credentials:
false`); no secret but GitHub's own token. Steps: Python 3.14 (what the zip
ships) and Node 24; `make_release.py --check-tag <tag>`; `pip install -r
requirements.txt`; the engine tests; `npm ci`, the type check and the
window's unit tests; `make_release.py --tag <tag>` (the build, the deny
list, the smoke test, the checksums; the icon with the runner's Edge); then
`gh release create <tag> --draft --verify-tag --title "Planeteer - MAATS <tag>"
--generate-notes MAATS-windows-x64.zip SHA256SUMS.txt` and `gh release edit
<tag> --draft=false --latest`. Draft first: with release immutability on, a
published release takes no more files.

**`tests.yml`**, on every push to a branch and every pull request,
read-only: the engine tests on Python 3.12 and 3.14, and in `window\` `npm
ci`, the type check and the unit tests. Not `npm run test:window` (half an
hour with a real Edge: it stays on the PC).

Publishing needs the owner's "go": a tag is pushed only then.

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
- No route reads or writes outside the data folder and `window/dist` (and
  `GET /favicon.ico`, which reads the one icon file beside `run.py`).
- The page is served with a Content-Security-Policy (see "The page's policy"):
  the browser itself refuses anything the page asks for outside this PC,
  the named camera services and the named photo hosts.
- The user's keys never leave the engine (see "Keys").
- One exception to the cookie: `GET /favicon.ico`, the app's icon (it says
  nothing about anything), is answered without it; the Host and Origin
  checks still apply.

## HTTP routes

| Route | Meaning |
|---|---|
| `GET /` | the page (`window/dist/index.html`) |
| `GET /assets/<file>` | `window/dist/<file>` (app.js, styles.css, images) |
| `GET /api/state` | `{version, layers, sources, packs, settings}` (shapes below; later rounds added more keys, among them `tour_auto`, see "The first-open tour") |
| `POST /api/layers` | body: any subset of `{"ships": bool, "planes": bool, "cameras": bool, "weather": bool, "news": bool, "markets": bool, "races": bool, "temperature": bool, "rain": bool}`; starts or stops feeds; answers the new `layers` (all nine keys; the last two since 4 December 2026, see "Weather maps") |
| `GET /api/state` | `{version, layers, sources, packs, settings}` (shapes below), and later rounds' parts: `places`, `ship_types`, `update` (UPDATE, see "Installing", "Knowing about updates") |
| `GET /favicon.ico` | the app's icon (`planeteer.ico`), or 204 when this copy has none; no cookie needed |
| `GET /api/update`, `POST /api/update/check`, `POST /api/update/dismiss`, `POST /api/update/install` | knowing about updates and the one-button update (see "Installing", "Knowing about updates", "The one-button update") |
| `POST /api/layers` | body: any subset of `{"ships": bool, "planes": bool, "cameras": bool, "weather": bool, "news": bool, "markets": bool, "races": bool}`; starts or stops feeds; answers the new `layers` (all seven keys) |
| `PUT /api/settings` | body: partial settings object, merged and saved; answers all settings |
| `GET /api/object/<id>` | the full detail record of one ship or plane, 404 if unknown |
| `GET /api/cameras?bbox=w,s,e,n&zoom=z` | `{"cameras": [MARKER, ...], "more": bool, "min_zoom": 9, "first_zoom": 5}`; `cameras` is empty while the layer is off or `zoom` is under 5, and from 5 to 9 holds only the hand-picked live streams; at most 500 markers, `more` says there were more; 400 for a malformed `bbox` or `zoom` |
| `GET /api/camera/<id>` | the full record of one camera (shape below), 404 if unknown |
| `POST /api/open` | body `{"camera": "<id>"}`, `{"photo": "<object id>"}` or `{"news": "<id>"}` (exactly one of the three; 400 otherwise, naming the three forms): the ENGINE opens that camera's page, the page of the photo it last answered for that ship or plane, or the page it holds for that news item (see "News"), in the PC's default browser; 204. A photo's page is opened only when it is on one of the photo services' own page hosts (see "Photos"); 404 when the engine holds no photo for that object. For a `link` camera that is its `url` (the webcam's own page), for every other mode its `page`. Only an address the engine itself holds for that id, never one from the page, and only one that passes `engine/cameras/links.py`. 404 for an unknown camera or one with no page, 500 if the browser could not be started |
| `GET /api/photo/<id>` | one photo of the ship or plane with that object id (shape `photo` below, see "Photos"); always 200 for a signed-in page, `{"found": false}` when there is none, the object is unknown, or photos are not looked for |
| `GET /api/photo-sample/<name>` | `--source fake` only: a made-up picture (SVG) for the made-up photos; 404 otherwise, and 404 for the one sample that is meant to fail |
| `GET /api/weather` | the weather reading (shape below); every value null while unknown or the layer is off |
| `GET /api/news` | the news list, newest first, with the optional filters `bbox`, `tag`, `map` and `limit` (see "News", "Routes"); as if there were nothing while the layer is off |
| `GET /api/news/<id>` | one news item in full (see "News"); 404 when unknown or the layer is off |
| `POST /api/news/area` | body `{"bbox": [west, south, east, north]}`: the news held that names a place of the box or lies in it, with the keywords looked for and one circle per item (see "News for an area"); 400 for another body, a box too wide, or one whose west and east are equal, 409 while the News layer is off |
| `GET /api/markets` | `{"on": bool, "rev": n, "figures": [FIGURE, ...]}`: the market figures in their fixed order (see "Markets"); `{"on": false, "rev": 0, "figures": []}` while the layer is off |
| `GET /api/markets/history/<id>?range=1m\|3m\|1y\|5y` | the past of one market figure, for its chart (see "Markets", "History and the chart"); 400 for another range, 404 for an id that is not one of the ten figures, 409 while the Markets layer is off, 502 or 503 as said there |
| `GET /api/races` | `{"on": bool, "rev": n, "races": [RACE, ...], "next": {...} \| null}`: the motor races of the next 30 days (see "Races"); `{"on": false, "rev": 0, "races": [], "next": null}` while the layer is off |
| `GET /api/races/<id>/track` | the outline of that race's track, or why there is none (see "Races", "Track outlines"); 404 for an id not in the list or while the layer is off |
| `GET /api/races/standings` | `{"on": bool, "rev": n, "standings": [STANDINGS, ...]}`: the live standings and results the engine holds (see "Live race standings"); `{"on": false, "rev": 0, "standings": []}` while the Races layer is off |
| `GET /api/hazards` | `{"on": bool, "rev": n, "hazards": [HAZARD, ...], "alerts": [HALERT, ...]}`: the natural hazards (see "Natural hazards"); `{"on": false, "rev": 0, "hazards": [], "alerts": []}` while the layer is off. Also `POST /api/open {"hazard": "<id>"}` (the engine opens that hazard's page) and, with `--source fake` only, `POST /api/test/hazards {"arrive": true}` |
| `GET /api/infra?bbox=w,s,e,n&zoom=z`, `GET /api/infra/<id>` | the marks of the ports and airports in a view, and one place's card (see "Ports and airports on the map"); 400 for a box that cannot be read, 404 for a card while its layer is off. Also `POST /api/open {"place": "wikipedia:<id>" \| "site:<id>"}` (the engine opens that airport's page, checked again) |
| `GET /api/wx`, `POST /api/wx/time`, `GET /wx/map/...`, `GET /api/wx/field/wind/...`, `GET /wx/radar/...` | the weather maps (see "Weather maps", "Routes", "Wind (round W2)" and "Radar (round W2)") |
| `GET /api/lights` | `{"lists": "full" \| "fake" \| "none", "lights": [[lon, lat, people], ...]}`: the city lights of Day and night, from the place lists on this PC, worked out once and kept in memory; none without the place lists or without GeoNames towns in them; 404 for any query (see "Day and night") |
| `GET /packs/<path>` | a file under the data folder's `packs/`, with correct `Range` support (206, `Accept-Ranges: bytes`, `Content-Range`), `Cache-Control: no-store` for `.pmtiles` |
| `GET /ws` | the websocket |

Shapes:

```
layers   = {"ships": false, "planes": false, "cameras": false, "weather": false, "news": false,
            "markets": false, "races": false, "hazards": false, "temperature": false, "rain": false,
            "ports": false, "airports": false}
sources  = [{"id": "adsbfi", "label": "adsb.fi", "kind": "planes|ships|cameras|weather|news|markets|races|hazards",
             "state": "off|connecting|live|stale|error", "detail": "", "count": 0, "age": null,
             "credit": "adsb.fi", "link": "https://adsb.fi", "credit_detail": "Plane positions: ..."}]
           (no new kind for the race standings: their source `jolpica-f1` is of kind `races`,
           see "Live race standings")
packs    = [{"id": "world-z10", "file": "world-z10.pmtiles", "kind": "basemap",
             "minzoom": 0, "maxzoom": 10, "bytes": 3830000000}]
settings = {"map_style": "ops", "chart": "none", "units": "metric",
            "cameras_on": [], "cameras_off": [], "news_off": ["eia", "gdacs"]}
           ("sound" was removed on 3 December 2026, see "Settings panel"; later rounds added more keys)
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
one entry per news source (kind `news`, the same keys plus `enabled`, and
since 4 December 2026 `opt_in`; see "News", "Status entries and settings"),
its `age` rounded the same way.

Settings `cameras_on` and `cameras_off` are lists of camera source ids: the
opt-in sources the user switched on (today `es-dgt` and `au-nsw` are opt-in)
and the default sources the user switched off. They take effect at once.
`news_off` is a list of news source ids the user switched off, and
`news_on` (ADDED 4 December 2026, default `[]`) the opt-in news sources the
user switched on (see "News").
`daynight` (ADDED 6 December 2026, default `false`) is whether the night
side and the city lights are drawn (see "Day and night").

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
{"t": "races", "rev": n, "races": [RACE, ...], "next": {...} | null}
                                                       when a race changes (at most every 5 seconds),
                                                       when the Races layer is switched, and after
                                                       "status", "news" and "markets" (see "Races")
{"t": "standings", "rev": n, "standings": [STANDINGS, ...]}
                                                       when a race's table changes or is read again
                                                       (at most every 2 seconds), when the Races
                                                       layer is switched, and right after "races"
                                                       (see "Live race standings")
{"t": "hazards", "rev": n, "hazards": [HAZARD, ...], "alerts": [HALERT, ...]}
                                                       when the natural hazards change (at most every
                                                       5 seconds), when the Hazards layer is switched,
                                                       and after "status" to a window that connects
                                                       while it is on (see "Natural hazards")
{"t": "wxmaps", ...WXMAPS}                            the weather maps (see "Weather maps")
{"t": "markets", "rev": n, "figures": [FIGURE, ...]}   when a market figure changes (at most every
                                                       5 seconds), when the Markets layer is
                                                       switched, and after "status" (and "news")
                                                       to a window that connects while it is on
                                                       (see "Markets")
{"t": "update", ...UPDATE}                             to every window that connects (after the
                                                       layers' messages), and whenever the update
                                                       check changes: a question starts or ends,
                                                       Later, the setting (see "Installing",
                                                       "Knowing about updates")
{"t": "window", "state": "minimised"}                  each time the native window is minimised
                                                       (pywebview's event; never with --no-window);
                                                       nothing is sent when it comes back (see
                                                       "Cameras", "A live stream in the panel")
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
| 12 to 15 | flag, type, ais_class, registry | a ship's four facts (see "Ship filters", "The facts"); a ship's ITEM has 16 positions |
| 12 to 15 | airline, type_code, country, kind | a plane's four facts (see "Plane filters", "The facts"); a plane's ITEM had 16 positions from 4 December 2026 (12 before) |
| 16 | shape | planes only: what the plane is drawn as, one of `PLANE_SHAPES` or null (see "Plane shapes"); a plane's ITEM has 17 positions from 5 December 2026. Missing (an older engine) means null: the generic plane |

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
  hearing an object another source has leaves it on the map;
- a ship's four facts (positions 12 to 15) have rules of their own, among
  them that a dropped report still fills in a fact the held ship lacks
  (see "Ship filters", "The facts"); a plane's four facts follow the same
  rules (see "Plane filters", "The facts").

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
| `layers:set` | ui | the user toggled a layer: any of `{ships, planes, cameras, weather, news, markets, races, hazards, ports, airports}` as booleans; net posts it (and saves `hazards_on`, `ports_on` or `airports_on` when that layer is switched, see "Natural hazards" and "Ports and airports on the map") |
| `settings:set` | ui | a partial settings object to save (the camera source switches); net puts it |
| `cameras:shown` | cameras | `{count, more, sources[]}`: the cameras in view, whether the engine held some back, and the ids of their sources |
| `camera:hover` | cameras | `{id, x, y, kind, mode, name, count} | null` (pointer over a camera marker; `count` is how many cameras share its spot) |
| `camera:select` | cameras or ui | `{id} | null` (clicked: show it in the details panel; the map does not follow) |
| `window:minimised` | net | `{at}`: the engine said the native window was minimised (`at`: `performance.now()` when it was heard); a live stream playing in the camera panel stops (see "Cameras", "A live stream in the panel") |
| `camera:groups` | cameras | `{groups: [GROUP, ...]}`: the camera groups in view when the map rests (for their keyboard stops); `[]` the moment the map moves. GROUP is `{key, x, y, count, chosen, cameras: [{id, kind, mode, name, count}, ...]}`: the id of the camera drawn for it, its marker in page pixels, how many cameras, whether it holds the camera on show, and one entry per spot in ring order (`count`: cameras of that spot) (see "Cameras", "Cameras close together: groups") |
| `camera:group` | cameras or ui | `GROUP` with `via: "hover" | "click" | "key"`: open the ring menu of that group; `null`: close it now (the map moved, the group is gone, the layer is off) |
| `marker:groups` | markergroups | `{groups: [MGROUP, ...]}`: the groups of hazards and news in view when the map rests (for their keyboard stops); `[]` the moment the map moves (the small jumps of the camera following a ship, or of Spin, leave them, moved to where they are now with the `view` news). MGROUP is `{key, x, y, count, chosen, items: [{key, id, kind, severity, symbol, title, what, place, count, mates}, ...]}`: the key of the marker drawn for it, its place in page pixels, how many items, whether it holds the hazard or news item open in the panel, and one entry per marker in ring order (`kind`: `hazard`, `sinking` or `news`; `count`: items of that marker; `mates`: the other items of a news circle) (see "Natural hazards", "Hazards and news close together: groups") |
| `marker:group` | markergroups or ui | `MGROUP` with `via: "hover" | "click" | "key"`: open the ring menu of that group; `null`: close it now |
| `weather` | net | the latest weather reading, or null |
| `style:set` | ui | the user chose a map style id; map applies it, net saves the setting |
| `daynight:set` | ui (mapbar, the key D) | `boolean`: Day and night on or off; daynight follows it, net saves the setting `daynight` (see "Day and night") |
| `daynight:shown` | daynight | `{on, ms, follows: "now" \| "weather", lights: "on" \| "none" \| "loading" \| "failed"}`: what Day and night draws now; the switch's tooltip and the weather card's line follow it |
| `spin:shown` | spin | `{state}`: what Spin does now, `"turning"` or why not (`"off"`, `"reduced-motion"`, `"slow"`, `"flat"`, `"hidden"`, `"following"`, `"resting"`); the Settings switch's line follows it (see "Sky and spin") |
| `sky:hover` | sky | `{body, x, y, lat, lon, km} \| null`: the pointer on the Moon or the Sun beside the globe (or a click on it; `body` is `"moon"` or `"sun"`), with the point on the earth under it and its true distance; the hover card shows it (see "Sky and spin") |
| `projection:set` | ui (mapbar, the key G) | `"mercator" | "globe"`: the flat map or the ball; map applies it, net saves the setting `projection`, wxmaps switches to the globe's own weather tiles or back (see "Globe") |
| `map:look` | map | `{ style, wanted, fellBack }`: the look the map draws now, each time it builds its style; `fellBack` when the chosen look's map is missing and Operations is drawn (see "Terrain"); the toolbar, Settings and the credits follow it |
| `map:note` | map, contours | `{ words }`: a short line about the map for the toolbar's `#style-said`, said once by its sender: the terrain map looks damaged, or contour lines cannot be drawn (see "Terrain") |
| `fleet:counts` | fleet | `{ships, planes, shipsInView, planesInView}` about once a second |
| `fleet:hover` | fleet | `{id, x, y, item} | null` (pointer over an object) |
| `fleet:select` | fleet or ui | `{id} | null` (clicked: follow it and open details) |
| `fleet:camera` | fleet | `{id, name} | null`: the camera has let go of the selected object; the button "Center on <name>" shows (see "Tracking and looking around") |
| `fleet:center` | ui | `{id}`: centre the map on the selected object again and follow it |
| `fleet:news` | fleet | `{id, kind, name, what: "appeared" | "left", at}` one object inside the view arrived or left (not in batches of more than three, which is a layer or an area filling; not within 20 s of such a batch or of a layer being switched on; not within 15 s of the user moving the map). The top strip takes the line away 30 s after it was written |
| `view` | map | `{bbox, zoom, center}` when the view settles |
| `net:link` | net | `{up: boolean}` websocket connected or not |
| `news` | net | `{rev, total, pins, oil}`: the body of the latest `news` message; total 0 and no pins while the news layer is off (net sends that itself the moment the layer goes off, and drops a message that arrives after it) |
| `news:hover` | news | `{id, x, y, title, severity, kind, count} | null` (pointer over a news circle; `count` is how many items share the spot) |
| `news:select` | news or ui | `{id, from: "map" | "list", mates?: [id, ...]} | null` (show that item in the News tab; null closes the item view; `mates` are the other items of the circle that was clicked). It never touches `fleet:select` or `camera:select` |
| `news:area` | ui (areanews, newspanel) | `NewsArea \| null`: the answer of 'Look for news in this area', or null to end it (see "News for an area") |
| `markets` | net | `{rev, figures}`: the body of the latest `markets` message, already checked; `rev` 0 and no figures while the markets layer is off (see "Markets", "The window") |
| `market:select` | ui | `{id} | null`: the figure whose card is pinned open on the ribbon, or null. It touches nothing else |
| `market:chart` | ui (ribbon, chart) | `{id} | null`: open the chart of that figure's past, or close it (see "Markets", "History and the chart"). It touches nothing else |
| `races` | net | `{rev, races, next}`: the body of the latest `races` message (or the answer of `/api/races`), already checked (`cleanRaces`, `cleanNext`); `rev` 0, no races and `next` null while the races layer is off (net sends that itself the moment the layer goes off, and drops a message that arrives after it) (see "Races", "The window") |
| `race:hover` | races | `{key, ids, x, y} | null`: pointer over a race marker (`ids`: its races, the one shown first) |
| `race:select` | races or ui | `{ids} | null`: a race marker was clicked: show its races in the details panel's race form; null closes the form. It never touches `fleet:select`; the map moves only to show the track's outline when one is found (tracks.ts lets the camera go, as "Show on map" does; see "Races", "Track outlines"); it closes `camera:select` (and is closed by it) |
| `races:standings` | net | `{rev, standings}`: the body of the latest `standings` message (or the answer of `/api/races/standings`), already checked (`cleanStandings`); `rev` 0 and none while the races layer is off (net sends that itself the moment the layer goes off, and drops a message that arrives after it) (see "Live race standings") |
| `race:track` | tracks | `{id, state, words, source} | null`: the track asked for the race form (`state` "loading", "found", "none", "rally" or "failed"; `words` the form's line), or null when it is put away (see "Races", "Track outlines") |
| `hazards` | net | `{rev, hazards, alerts}`: the body of the latest `hazards` message (or the answer of `/api/hazards`), already checked; `rev` 0 and empty while the layer is off (see "Natural hazards", "Bus events") |
| `hazard:hover` | hazards | `{id, x, y} | null`: pointer over a hazard's symbol |
| `hazard:select` | hazards or ui | `{id, from: "map" | "alert"} | null`: show that hazard's card (from an alert the map flies there too); closes `camera:select` and `race:select` and is closed by them; never touches `fleet:select` |
| `hazard:locate` | ui | `{id}`: the card's "Show on map" |
| `hazard-filter:set` | ui (hazardfilters) | `{kindsOff, minSeverity}`, checked: the hazard filter in force, from the setting `hazard_filter` at the start and on every change; the hazards, the alert banner and the Hazards switch follow it (see "Hazard filters") |
| `infra:select` | infra, ui | `{id, kind, name} | null`: show that port's or airport's card; closes the camera, race and hazard cards and is closed by them (see "Ports and airports on the map") |
| `infra:hover` | infra | `{id, kind, name, code, x, y} | null`: pointer over a port or airport; the hover card shows its name and code |
| `infra:shown` | infra | `{ports, airports, lists}`: the marks drawn of each, and the place lists' state |
| `credits:open` | ui | `{open, group?}`: the credits panel was asked to open (at that group) or to close (see "The credits panel") |
| `photo:shown` | ui (photo) | `{id, credit, licence, licence_link, source, page} | null`: the photo now on show in the details panel, or null |
| `wxmaps` | net | the latest WXMAPS of the weather maps, checked by `cleanWx`; the empty one while both switches are off (see "Weather maps") |
| `wxmaps:time` | ui (wxcard) | `{ahead}`: the step the weather maps should show, in hours after "now"; net posts it |
| `maps:job` | ui (maplibrary, mapsbutton) | `MAPJOB | null`: the engine's map download as the page last heard of it, checked by `cleanMapJob`; the toolbar's Maps button marks a running one (see "The Maps button") |
| `tour:open` | ui (settings) | `{byKeyboard}`: open the first-open tour at its first step ("Show the tour again"; see "The first-open tour") |

| `update` | net, ui (update) | UPDATE, already checked (`cleanUpdate`): from the state at the start, then every `update` message, and the answers of Check now and Later (see "Installing", "Knowing about updates") |

Ownership: `map.ts`, `fleet.ts`, `net.ts`, `main.ts` are the map side.
`index.html`, `styles.css`, `ui/*.ts` are the interface side. The interface
side never touches the map or deck.gl objects, and the map side never creates
interface elements outside `#map`.

Fixed element ids in `index.html`: `#map` (fills the space between the
toolbars), `#toolbar-left`, `#toolbar-right`, `#strip-top`, `#strip-bottom`,
`#hover-card`, `#details` (the docked panel, on the right, hidden until
something is selected; `#details-credit` at its foot), `#source-notes` (over the top left corner of the map:
one line per running source that has a `detail` to show). `#details` has three
forms (four since 7 December 2026: `"hazard"`, `.form-hazard`, see "Natural
hazards"), `data-form="object"`, `"camera"` or `"race"` (parts marked `.form-object`,
`.form-camera` and `.form-race`; the race form is described in "Races", "The
window"; the camera form's elements are `#camera-title`, `#camera-views`
(the cameras that share the spot, as buttons), `#camera-stage` (the picture's
16:9 place; taller for a player, see "A live stream in the panel") with `#camera-media` in it (the picture or player; with the
class `is-large` it lies over the whole map instead),
`#camera-age`, `#camera-play-state` (a polite status: "Playing", or "Stopped" and why),
`#camera-actions` (with the Stop button while a player plays), `#camera-credit` and so on); `#details-near`
is the list of cameras near a tracked object. `#camera-ring` is the ring menu of
a camera group, `#camera-ring-more` its "+N more" list and `#camera-group-keys`
the groups' keyboard stops (see "Cameras"); `#marker-ring`, `#marker-ring-line`,
`#marker-ring-more` (with `#marker-ring-more-list`) and `#marker-group-keys` are
the same for the groups of hazards and news (see "Natural hazards", "Hazards
and news close together: groups"). `#details-photo` at the top of the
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
all markets sources together, in the same way (see "Markets", "The window"),
and one "Races" light for all races sources, whose word for sources that
answer is "answering", never "live" (see "Races", "The window"), and one
"Hazards" light for all hazard sources (see "Natural hazards").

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

For tests the page sets `window.__maats = {map, fleet, cameras, news, markets, races, bus, ready}` (later rounds added more, among them `hazards`, see "Natural hazards")
where `ready` is a promise that resolves when the first map style has loaded
and `cameras.list()` gives the markers on the map. The cameras are drawn in
the fleet's deck.gl overlay through `Fleet.addUnderlay()` (the `Underlay`
interface in `fleet.ts`), underneath ships and planes, so that a ship over a
camera wins the pointer. Its optional `above()` gives layers drawn over the
ships and planes: the camera on show, with its ring, so that it can be found
in a busy port (it cannot be pointed at there). `cameras.spots()` gives the
spots (one per position), and `cameras.groups()` the markers really drawn:
one per group of spots that lie too close to be told apart, with its place
on the page (see "Cameras", "Cameras close together: groups");
`cameras.groupingMs()` is how long the last gathering took.
`window.__maats.markerGroups.groups()` gives the groups of hazards and news
(`{key, keys, ids, kinds, count, lat, lon, x, y}`, a marker alone included as
a group of one) and `markerGroups.groupingMs()` how long their last gathering
took.

## Cameras

The layer "cameras" (off at start, key C). Planeteer - MAATS shows only what a camera's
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
  The frame is always Windy's own time-lapse player on
  `webcams.windy.com` (the day's, else the month's, the year's or the
  lifetime's, whichever the answer has). A camera's `live` player is often
  on its owner's own site: it is never framed and never makes the camera a
  live one (the camera keeps the colour of its kind); it becomes
  `live_link`, an https address that passes `links.why_not`, offered in the
  panel as "Open the live stream in your browser" (`target="_blank"`: the
  PC's browser, never this window). Windy's "Mention us" line, "Webcams
  provided by Windy.com · add a webcam", links to
  `https://www.windy.com/webcams` and stands once: in `#camera-terms` right
  under the picture and the player when Windy's time-lapse player is there
  (and then not again under Credit), else under Credit like any other
  credit.
- **Ids and markers.** A camera id is `c:<source id>:<the source's own id>`.
  A marker is `[id, lat, lon, mode, kind, name]`. `mode`: `image` (a still
  picture), `hls` (live video), `youtube`, `link` (only a page at the owner).
  `kind`: `road`, `city`, `port`, `airport`, `weather`, `other`. Markers are
  given from zoom 9 (`CAMERA_MIN_ZOOM`), the hand-picked YouTube streams
  already from zoom 5 (`CAMERA_FIRST_ZOOM`; each source's `min_zoom`, 9 but
  for the YouTube list's 5), nothing below 5; `/api/cameras` says both,
  `"min_zoom": 9, "first_zoom": 5`. Zoomed out, `store.query(bbox, limit,
  zoom)` reads only the few cameras of the sources shown there, not the
  whole grid. (The name rides along so that the hover card needs no request
  of its own.)
- **Colours.** A marker is drawn in the colour of its kind (greens and pale
  tones, `KIND_COLOURS` in `camlogic.ts`), except a camera whose live video
  plays inside the app (`playsLive`: today `youtube` only; Iowa's `hls`
  video cannot play yet and keeps its kind's colour): that one is a deep
  crimson, `LIVE_COLOUR` [184, 14, 60] (`--live` in `styles.css`), with a
  pale outline `LIVE_RIM` [255, 236, 240] in place of the dark rim, on the
  map and in the ring menu (its button gets `data-live="true"` and a pale
  edge round its glyph). The crimson is used for nothing else and lies well
  apart from the other reds (military planes [255, 88, 70], severe news
  [255, 72, 72], hazard areas `#e02828`, sinking ships [214, 36, 150]): at
  least 20 apart in CIE Lab (`camlogic.test.ts` works it out), with the
  pale outline at least 4.5 to 1 against it and 7 to 1 against the dark and
  neon grounds; on the pale looks the crimson itself is at least 4.5 to 1
  against the Light ground and Terrain's land, and 3 to 1 against Terrain's
  sea (`livecams.test.mjs` looks at it on all five looks). Colour is never the only sign: the hover card says "Live
  port camera" (its glyph crimson too) and "Shows: Live stream", the ring
  button's tooltip and screen-reader name end "live stream", and the panel's
  facts say "Shows: Live stream". `MODE_WORDS`: "Still picture", "Still of a
  video camera" (`hls`: never "live" while it cannot play), "Live stream",
  "Link to its page".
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
  picture), `credit_also` (`{text, link}`, the second half of Windy's
  courtesy line "Webcams provided by Windy.com - add a webcam") and
  `live_link` (the owner's live stream, for the PC's browser only); for a
  hand-picked YouTube stream `runs_it`, `operator` and `delay_min` (see
  "Who runs a stream's camera"). A source adds such keys through its
  `more_about(camera)`.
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
  on top where two spots lie close, is the one Planeteer - MAATS can show most of itself:
  a stream before a picture before live video before a link.
- **Cameras close together: groups** (`camgrouplogic.ts`, drawn by
  `cameras.ts`, the ring menu `ui/camgroups.ts`). Where markers would lie so
  close on screen that one hides the other, they become ONE group marker,
  and the user picks the camera from a small ring menu round it.
  - *Which.* The spots (above) are gathered by their distance on screen at
    the current zoom: spots closer than 24 px (times the interface scale,
    `scale.ts`) share a group. Measured: a camera glyph is 13 to 19 px wide
    (its body about three quarters of that), the stack adds 4 px, and the
    pointer finds a marker within 5 px (`PICK_RADIUS_PIXELS`); markers 24 px
    apart leave a clear gap that each can be pointed at, closer ones do not.
    The distance is measured in the map's own pixels at the zoom (the world
    512 px wide at zoom 0, as the news circles), across the 180 degree line
    too; turning the map changes no distance, and the map is never tilted.
    The spots are taken in drawing-on-top order, best first (a stream before
    a picture before live video before a link, then by id); each joins the
    nearest group whose first spot lies within 24 px, else it starts one.
    The group is drawn at its first spot, so it stands on a real camera and
    no two markers drawn lie closer than 24 px. A spot alone is drawn and
    behaves exactly as before (one camera, or a stack of views on one mast
    with the hover card "3 cameras here").
  - *When.* Worked out again only when the map comes to rest (`view`) at
    another zoom, when the camera list changes, or when the interface scale
    changes; never per frame. While a zoom is under way the groups of the
    last rest stay; zooming in splits them when the map rests.
  - *Drawn.* The group's best camera glyph, with the stack behind it and a
    round badge at its upper right: a dark disc with a light rim and the
    number of cameras in the group in white ("99+" beyond 99). Where the
    group holds the camera on show, the marker is drawn once more above the
    ships and planes with the ring of the camera on show (as a single
    camera on show is), and its button in the ring menu is marked.
  - *Opening.* The pointer resting on the group for 140 ms (no hover card;
    a pointer only passing over it opens nothing), clicking or tapping it,
    or Enter or Space on its keyboard stop opens the ring menu. At rest,
    every group in view (at most 40, the nearest to the middle of the map
    first, then in reading order) has an unseen button in `#camera-group-keys`,
    right after the map in Tab order, laid over its marker; it shows the
    focus ring when the keyboard is on it, and the pointer passes through it.
  - *The ring menu* (`#camera-ring`, `role="menu"`). One round button per
    spot of the group (the camera drawn for the spot), in the order above,
    clockwise from the top: up to 8; with more than 8 spots, 7 and a button
    "+N more" that opens `#camera-ring-more`, a short scrollable list of the
    rest. Each button shows the camera glyph as on the map (picture, video
    or link) in the colour of its kind, and the number of views where its
    spot holds several; beside it, on the side away from the middle, its
    name shortened to 20 characters at a word (`shortName`), or the kind
    ("Road camera") where the name is not known yet (it is asked for, as
    the hover card's is). Where shortening makes different names read the
    same, the part that tells them apart is kept and the middle given up
    ("Singapore…camera 6"), and where there is no space to cut at, the
    start and the letters where they part ("AAAAA…AAAAAAAAAAAAA1"); the
    same name twice gets " 2", " 3". The full
    name, the kind, what it shows and the number of views are its tooltip
    and its screen-reader name. Picking one sends `camera:select` with its id,
    exactly as a click on a single camera, and closes the ring.
  - *Where* (`placeRing`). Round the marker, and small: the ring grows to
    keep its names off each other only up to 3.5 button widths from its
    middle (about 105 to 130 px), never more. Every button and name must lie
    inside the map less 6 px at its edges, and 6 px clear of whatever stands
    over or beside the map (the alert banner, the News handle, the button
    "Center on <name>", the source notes, the ship filter's note and panel,
    the market card, the chart, the Settings and credits panels, the details
    panel), even one over the marker itself. Only the buttons and names
    count: the empty room between them may lie over such things. Tried in
    turn: the whole ring; a half ring, then a quarter ring, opening to where
    there is most room; a short column of buttons beside the marker, names
    on the far side (level with the marker, then hanging down or up). At
    an edge or a corner with 8 names the column is what usually fits: a
    half or quarter ring keeps all names on its open side, and they would
    lie on the next button unless it grew large. Where none fits as it is,
    the one that needs the shortest move to fit is moved, never over the
    marker; when that move is more than 12 px a thin line joins it to the
    marker. Only where the map is too small even for the column is it
    pushed inside on all four sides (top and left first). The "+N more"
    list opens level with its button, beside the ring (on the button's
    side first), else below or above it, else right beside the button;
    never on the group's marker nor on what stands over the map.
  - *Closing.* Esc (first in the Esc order, its "+N more" list before the
    ring; the keyboard goes back to the group's stop if it was in the menu);
    a press anywhere else (not on the group's own marker); a hand move of the
    map, or the marker moving more than 6 px under it (the map following a
    ship); the window changing size; the groups being worked out again
    without it; the Cameras layer off; a camera picked; the mouse wheel over
    the ring (it zooms the map there as anywhere else; over the "+N more"
    list it scrolls the list). A ring the pointer opened also closes when
    the pointer has been away for 300 ms from the marker, every button and
    name (12 px round them), the ways from the marker to each button and,
    when the ring was moved, the line to it, and the list; the rest of the
    ring's outline does not hold it. A click on the marker keeps it open
    until one of the above. A ring the keyboard opened also closes when Tab
    or Shift+Tab takes the keyboard out of it, except back to its own
    group's stop. Arrow keys go round the menu (and up and
    down the list), Home and End to the first and last, Enter or Space picks.
  - *Not grouped.* Ships, planes and places are untouched. News circles,
    sinking markers and hazards have groups of their own, made the same way
    and never mixed with cameras (see "Natural hazards", "Hazards and news
    close together: groups"). Link-only cameras (on ports, airports or anywhere) are
    camera markers like any other and are grouped with them.
  - *Cost.* Gathering uses a grid of 24 px cells: 2,000 cameras take a few
    milliseconds, once per rest. Drawing adds two small layers (the badges
    and their numbers) whose data change only when the groups do.
- **The window.** `cameras.ts` asks `/api/cameras` when the view rests, only
  with the layer on and from zoom 5 (`LIVE_CAMERAS_FROM_ZOOM`; every camera
  from zoom 9, `CAMERAS_FROM_ZOOM`), for a box a quarter larger than the view
  on every side; it asks again only when the view leaves that box, the zoom
  crosses 9, the camera sources' status changes, the engine said `more`, or
  five minutes have passed, and never more often than every 1.5 s. Zoomed
  out past 9 it drops every marker but the live streams
  (`markerShows` in `camlogic.ts`) at once, on the map's `zoom` event while
  the map still moves, not only when it rests. An answer counts for the zoom
  its request was sent at, not the zoom when it came back (a zoom across 9
  while the engine thinks asks again), and the zoom is sent cut down to one
  decimal (`zoomDown`), never rounded up: 8.96 is sent as 8.9, not as 9.0,
  which would have the engine read every camera, and Windy, for nothing.
  From zoom 5 to 9 the Cameras switch says how many live streams are in
  view, and "zoom in" while there is none (not "0", as if there were no
  cameras here at all). From zoom 5 to 9 the live streams keep
  the smallest glyph size; there are about 35 of them world-wide, so the
  groups and the map stay as quick as close in (`livecams.test.mjs` packs 35
  into one view at zoom 6). The source notes say "Only the live streams out
  here: zoom in to see every camera"; below zoom 5 "Zoom in to see
  cameras". The details panel shows, by
  mode: the picture in an image element with `referrerpolicy="no-referrer"`,
  loaded again every `refresh_s` seconds but never faster than every 30 s
  (the record is read again first; a plain address gets a `?t=n` counter, an
  address with a query is left as it is); for `hls` the still with a note,
  since live video is not played yet; for `youtube` YouTube's own player at
  `https://www.youtube-nocookie.com/embed/...?autoplay=1&widget_referrer=...`,
  made only when the user presses play (after the note, see "The note
  before the first stream"), in a sandboxed frame with
  `referrerpolicy="strict-origin-when-cross-origin"`, removed with the panel
  and whenever it can no longer be seen (see "A live stream in the panel");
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
- **A live stream in the panel** (`ui/camerapanel.ts`, `ui/playerguard.ts`;
  YouTube's rules for its embedded player: at least 200 by 200 px, nothing
  in front of any part of it, no playing where it cannot be seen). The same
  rules hold for an owner's player (Windy's) while it plays.
  - *Before Play.* The stage of a `youtube` camera is the player's size at
    once (`#camera-stage.is-player`), with the Play button, "In YouTube's own
    player. Nothing is fetched from YouTube until you press play." and a line
    on data use beside it ("A live stream uses data all the time it plays,
    often 0.5 to 1.5 GB an hour."). No frame exists and nothing is asked of
    YouTube until Play is pressed.
  - *Size.* `height: max(13.5rem, 212px)` over the panel's whole width: the
    frame is at least 200 by 200 px inside the stage's frame line at every
    window size (tested at 1000 by 560, 1366 by 768 and 1920 by 1080: the
    frame is 210 px high and wider than that). The panel keeps its width. While it
    plays the stage is `position: sticky` at the top of the panel's body
    (`.is-playing`): the rest of the panel scrolls under it, so it never
    slides out of sight and nothing of the panel lies over it. While it
    plays the panel's body has a `scroll-padding-top` of the body's own top
    padding, the stage's height and a little more, so a control the
    keyboard reaches (Stop, Open on YouTube, the two links beside the
    player) is scrolled to below the player, never under it (WCAG 2.4.11).
  - *While it plays.* A Stop button (`data-act="stop"`) comes first in
    `#camera-actions`, and `#camera-play-state` (`role="status"`,
    `aria-live="polite"`, kept on the page while empty) says "Playing. Press
    Stop to end the stream." Play and Stop pressed (and the note's Play) put
    the keyboard on whichever of the two is now there, since the button
    pressed goes away; a player that stops by itself does not move the
    keyboard. A picture of an owner's player's camera that arrives (or
    fails) while the player plays is not shown, and none is asked for:
    the picture comes back when the player stops.
  - *Nothing over it.* What appears beside the pointer asks
    `clearOfPlayer` for a place off the player: the hover card (the other
    side, then above; else not shown), the tooltips (the other side, below,
    above; else not shown: the words stay the control's description) and a
    market figure's card (just left of the player). The view buttons above
    the stage, the credit links and the entries of the camera ring
    (`camgroups.ts`) use the page's tooltip (`data-tip`), not the browser's
    own. Everything else is watched by `playerUnseen`: a
    MutationObserver on the whole page while a player plays (its answer
    comes before the next paint), every frame for 1.2 s after any
    transition or animation starts, on resize, scroll and
    `visibilitychange`, and once a second. It looks at 25 points across the
    stage (`elementFromPoint` must find the stage or what is in it) and at
    what lets the pointer through (the hover card and the tooltip are taken
    away where they lie on it; a market card, the tour's card or its shade
    stop the player). Play itself starts nothing where something already
    lies over the player's place ("Not started: something lies over the
    player's place. Close it, then press play.").
  - *It stops*, its frame taken off the page (the stream ends with it), the
    Stop button gone and Play offered again, when: Stop is pressed
    ("Stopped."); the panel closes or shows another camera (nothing said);
    the window is hidden (`visibilitychange`: "Stopped: the window was
    hidden. Press play to watch again."); the window is minimised (the
    engine's `{"t": "window", "state": "minimised"}`, bus
    `window:minimised`: "Stopped: the window was minimised. ..."); the News
    tab, a hidden panel or anything else makes it unseen ("Stopped: the
    player could no longer be seen. ..."); something is drawn over it, such
    as the Settings panel ("Stopped: something was shown over the player.
    ..."). It never starts again by itself: Play must be pressed.
  - *Minimised.* WebView2 does not always tell the page that its window was
    minimised, so `shell.open_window(..., on_minimised=...)` hooks
    pywebview's `window.events.minimized` (called on a thread of
    pywebview's) to `Engine.window_minimised`, which hands the message to the
    engine's loop and sends it to every window. Nothing is sent when the
    window comes back. `--no-window` has no such event.
- **The note before the first stream** (`ui/youtubenote.ts`; YouTube's
  Developer Policies III.A.1 and III.A.2: a link to YouTube's Terms of
  Service, a statement that users agree to be bound by them, and a privacy
  note the user agrees to). The first time Play is pressed on a `youtube`
  camera, the player's place shows the note instead of a player (it grows to
  hold the words: `#camera-stage.is-note`): "Before the first stream. The
  player is YouTube's own. YouTube sees which stream you watch, and may set
  cookies in this app's window. This window forgets them when it closes.
  What Google does with this: Google Privacy Policy. By playing a stream you
  agree to YouTube's Terms of Service.", with **Play** (`data-act="agree"`)
  and **Not now** (`data-act="not-now"`). The note takes the keyboard (its
  heading); Not now puts it back on the Play button. Nothing is asked of
  YouTube before its Play. Its Play saves `youtube_note_ok` (bool, default
  false, in `DEFAULT_SETTINGS`; anything but true or false is refused, a
  hand-edited one ignored; only the page reads it) and plays; a stream after
  that plays at once, also after a restart. Not now plays nothing and saves
  nothing. **Settings, Cameras** ("Live streams in YouTube's player") says
  whether it was agreed, shows the same note again ("Show the note" / "Hide
  the note", `aria-expanded`) and, once agreed, offers "Ask me again before
  the next stream" (saves false). The words never call the player
  "cookie-free": `youtube-nocookie.com` is YouTube's privacy-enhanced mode,
  which YouTube itself says is only for players on websites. The window is
  private (see "Installing"): what YouTube stores in it is gone when it
  closes.
  - *Links.* Beside the player, before and while it plays, `#camera-terms`
    (for an owner's player, Windy's, its credit instead):
    "YouTube's player: YouTube Terms of Service · Google Privacy Policy"
    (`https://www.youtube.com/t/terms`, `https://policies.google.com/privacy`),
    and the source's credit link is YouTube's Terms too, as the races'
    one. Every one is `target="_blank"` with `rel="noopener noreferrer"`:
    pywebview hands a new window to the PC's browser
    (`OPEN_EXTERNAL_LINKS_IN_BROWSER`, on by default), as the credit links.
  - *The player's own links.* YouTube's logo and the video's title open a
    new window, so the YouTube frame's sandbox is `allow-scripts
    allow-same-origin allow-presentation allow-popups`: the new window goes to
    the PC's browser like any other. Never `allow-top-navigation` (the player
    can never send the app window anywhere), nor
    `allow-popups-to-escape-sandbox` (not needed: the window opens in the
    browser, not here). An owner's player (Windy's) keeps the sandbox
    without `allow-popups`.
  - *Which app shows the player.* The address carries
    `widget_referrer=https://github.com/PastFumbler/MAATS` (`APP_HOME` in
    `camlogic.ts`), YouTube's player setting for an app whose Referer says
    nothing: the project's public home, the same on every PC and in every
    version, over https. `origin` is left out: it is for pages that drive
    the player from their own script (the IFrame API), which this page does
    not; a wrong one would break the player's own messages. The frame's
    `referrerpolicy` is unchanged, so YouTube receives: the Referer
    `http://127.0.0.1:<port>/` (the page's origin only, never its path or the
    token), the video or channel id, `autoplay=1`, the `widget_referrer`
    above, and what the player itself sends from inside its frame (its own
    cookies included). pywebview has no setting for the Referer of the
    page's requests, so `widget_referrer` is how the app names itself.
- **Made For Kids** (`sources/youtube_streams.py`). YouTube's policy asks an
  app to turn off tracking for every video marked Made For Kids. Planeteer -
  MAATS itself tracks no one: no analytics, no tracking cookies (its one
  cookie, `maats`, only signs the window in to its own engine on
  127.0.0.1), nothing sent anywhere about what is watched; what it stores
  stays on this PC. That meets the duty for
  every stream. The list keeps none anyway: each entry of
  `youtube_streams.json` has `made_for_kids`, false (checked by hand on
  YouTube) or null (not checked yet); an entry marked true is dropped
  ("made for kids" in the source's `report`), and any other value is
  dropped too. Today every entry is null: the status cannot be read without
  YouTube's Data API or a person looking, and nothing was fetched from
  YouTube to fill it in (see "Keeping the list").
- **Who runs a stream's camera** (`youtube_streams.json`, `about()` in
  `sources/youtube_streams.py`, `runByWords` and `delayWords` in
  `camlogic.ts`). A channel's name can sound official when it is not
  ("Vancouver Port Live" is a private rooftop camera), so every stream says
  who runs its camera: `runs_it` is `owner` (the port, airport or city
  itself, on its own channel), `channel` (a webcam channel or broadcaster
  running its own camera there) or `unknown`, and `operator` is the short
  name. Anything else, or `owner` or `channel` without a name, is read as
  `unknown`: never a guess. The panel says it under the player, as text
  only: "Run by the Port of Rotterdam"; "Run by StreamTime Live, not by the
  port" ("not by the airport", "not by the city" by its kind; a broadcaster
  is not called a webcam channel); "Who runs this camera is not known" (no
  name shown, nothing claimed). Where the
  owner delays the video on purpose, `delay_min` (whole minutes, 1 to 120,
  else dropped) says how much: Dublin Port's three streams run about ten
  minutes behind so that its Vessel Traffic Service can cut them, and the
  panel says "The video runs about 10 minutes behind real time", since the
  ships on the map are live. A stream that only re-broadcasts somebody else's camera
  does not belong in the list. Set on 8 December 2026 from the owners' and
  the channels' own pages where they say it, otherwise from directory and
  news sites (Flightradar24's own blog, for one, could not be read), each
  judgement read again by two doubters: a
  stream was added only when both agreed that the port or airport runs it
  itself, and where they did not agree `runs_it` is `unknown` (Prague
  airport's SlowTV stream, the Rotterdam cruise terminal and Shibuya). The
  list now has 33 streams: 22 ports, canals and straits, 9 airports, 2 city
  views; added were Dublin Port's Poolbeg Lighthouse and City views and the
  Port of Rotterdam's Amazonehaven west (Maasvlakte); none was dropped.
- **Keeping the list** (`engine/cameras/tools/check_streams.py`, run by a
  maintainer, never by the app). It asks YouTube's public oEmbed address
  only (`https://www.youtube.com/oembed?url=<the watch address>&format=json`),
  one request per stream about a second apart, with the User-Agent
  `MAATS/<version> (desktop tracker)`, no cookie (and none kept between
  requests), no redirects followed. 200 means it may be embedded (and gives
  the title and the channel's name), 401 or 403 that embedding is off, 404
  that the video is gone or private. A stream fails when it is not
  embeddable, oEmbed names another channel than the list, or it is marked
  Made For Kids. `--write` records the date and YouTube's title for those
  that passed; nothing is ever removed or renewed by itself. It never reads
  a watch page or a channel page. Before each release a maintainer also:
  1. runs the checker and looks at every failure;
  2. opens each stream on YouTube by hand: is it live, does the listed
     channel own the camera (and do `runs_it` and `operator` still say who
     runs it), and is it marked Made For Kids;
  3. sets `made_for_kids` to false for each one checked, and takes out any
     that is Made For Kids (the engine drops one marked true anyway);
  4. gives a stream that restarted its new video id by hand.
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
  a day and counts each point as one call, measured 2 December 2026), and backs off 1 to
  30 minutes after a failure, keeping the reading of the same view meanwhile.
- `at` is when the reading was taken (Unix seconds); the window dims a
  reading older than 25 minutes.

## Weather maps

Added 4 December 2026 (round W1). Two colour maps of the whole world, drawn
by the map itself UNDER its place names and borders: **Temperature** (2 m
above the ground) and **Rain** (the rate of all that falls at that moment,
snow counted as the water it melts to: the card calls it "Rain and snow
forecast"). Both are
forecasts of NOAA's Global Forecast System (GFS), for "now" and the next
48 hours in 3-hour steps. Round W2 (6 December 2026) added a third switch,
**Wind** (moving lines, from the same GFS runs, over either colour map or
alone), and a second view of Rain, the **radar** (RainViewer's pictures of
the last minutes): see "Wind (round W2)" and "Radar (round W2)" below,
which amend the parts before them. Where this section and an older part of
this file disagree, this section is right: `layers` has four more switches
(`temperature`, `rain`, `wind`, `radar`), the routes and the websocket
message below are added, the data folder holds `weather/`, `settings` holds
`wxmap_opacity`, and "Nothing they send is written to disk" ("The real
feeds") has one exception, named in "On this PC" below.

- **No key, no account.** NOAA's GFS files on the AWS Open Data copy
  (`noaa-gfs-bdp-pds`), public domain. Credited "Forecast based on NOAA GFS
  data" (never "NOAA data": the app rounds and recolours the numbers, and
  NOAA asks that changed data is not presented as original).
- **Nothing is contacted while both switches are off,** whatever the source,
  and nothing is fetched for a switch that is off.
- **The page's policy does not change.** The engine fetches, decodes and
  draws; the page reads map tiles from `127.0.0.1` only.
- **No new Python package.** The engine reads the few GRIB2 fields it needs
  with its own small decoder (`engine/grib2.py`) and writes the PNG tiles
  with Python's own `zlib`: no numpy, no GRIB library. (The plan's
  gribberish and numpy were not installed: the decoder of the templates GFS
  uses is about 300 lines, tested with made-up files.)

### The layers

`layers` gains `temperature` and `rain` (the eighth and ninth switches),
both off at start. The window shows one colour map at a time: switching one
on sends `{"temperature": true, "rain": false}` (or the other way round), in
one request. The engine itself accepts both on (it would serve both), and
`POST /api/layers` takes the two keys like the others.

### Where the forecast comes from (`engine/wxmaps.py`)

- Host `noaa-gfs-bdp-pds.s3.amazonaws.com` only, https only, no redirects
  followed, User-Agent `MAATS/0.1 (desktop tracker)`, one request at a time.
- A run is named by its date and hour in UTC, `YYYYMMDDHH` (hours 00, 06,
  12, 18). Its files for forecast hour `FFF` (three digits):
  `gfs.YYYYMMDD/HH/atmos/gfs.tHHz.pgrb2.0p25.fFFF` and the same with `.idx`.
- **Fields.** Temperature: the `.idx` line `TMP:2 m above ground:`. Rain:
  the line `PRATE:surface:` whose time words are not an average or a total
  (not `ave`, not `acc`): the rate at that moment, kg/m²/s, × 3600 = mm/h.
- **How one field is fetched:** the `.idx` (text, at most 512 KB) is read,
  the field's line found, and its bytes asked for with ONE request
  `Range: bytes=<its offset>-<next line's offset - 1>` (about 0.5 to 1 MB).
  The answer must be 206 with exactly that length (at most 8 MB), start
  with `GRIB` and end with `7777`. A range never goes "to the end": a field
  that is the last line of its `.idx` (which NOAA's never are) means the
  index is cut short, and is a failure. The `.idx` of a run and hour is read
  once and kept in memory while the run is in use and a map is on (switching
  Temperature to Rain or back keeps it: the engine switches the new map on
  before the old one off, so the two are never both off in between); after
  a failure of that step it is read afresh.
- **Which run:** the newest run at least 5 hours old (a run is complete
  about 3.5 to 5 hours after its hour). If its `.idx` answers 404, the run
  before it is tried; never more than two runs per look. A newer run is
  looked for only when the run in use is 11 hours old or more (a newer one
  should then be out), and at most every 30 minutes: so the forecast is
  replaced at most every 6 hours.
- **"Now"** is the forecast hour of the run in use nearest to the present
  time, in 3-hour steps (the run's hour + 0, 3, 6 ...). The time slider
  offers "now" and the 16 steps after it (+3 h to +48 h). Only the field of
  the switch that is on, at the step chosen, is fetched: one field, about
  0.5 to 1 MB. A step already on this PC is never fetched again.
- **Decoding** (`engine/grib2.py`) runs in a worker thread. It reads GRIB2
  edition 2 with grid template 3.0 (a latitude/longitude grid) and data
  templates 5.0 (simple packing), 5.2 and 5.3 (complex packing, with spatial
  differencing of order 1 or 2: what GFS uses), with or without a bitmap.
  It checks the field is what the `.idx` said (discipline 0; category 0
  number 0 for temperature, category 1 number 7 for the rain rate) and that
  the grid is 1440 x 721 points, 0.25 degrees apart. Anything else is
  refused ("NOAA sent a field that could not be read").
- **Failures** (no answer, 5xx, 403, an index that cannot be used, a part of
  the wrong size, the disk): the state is `error` (or `stale`, below) with a
  plain detail, WXMAPS `trouble` says it in the card's words and `retry_at`
  when, and the next try is after 1, 2, 4 ... 30 minutes, for every step. A
  429 or 503 waits at least as long as asked.
- **A step's own problems** hold up no other step and are not failures:
  - a 404 for a step of the run in use (NOAA running late): that step is
    `missing`, asked for again after 5, 10, 20, 30 minutes; the other steps
    are fetched as usual and the state stays `live`;
  - a field that cannot be read (a damaged one, or a packing the decoder
    does not read, such as JPEG 2000): that step is `unreadable` and is not
    asked for again while that run is in use (the same bytes would come);
    the state is `error` while it is the step chosen.
  Neither shows another time's picture meanwhile: the card says why.

### On this PC (the one exception to "nothing is written to disk")

- `<data folder>/weather/gfs/<run>/<layer>-<FFF>.bin`: one file per field
  and forecast hour, the newest **two** runs only; older run folders are
  deleted (only folders named as a run, only files named as a field). A
  field is 64 bytes of header and 1440 x 721 bytes, one byte per point
  (about 1 MB), rows from 90 N to 90 S, columns from 180 W eastwards.
  Written as `.tmp` and then renamed. As a rule a few MB; at the very most
  (every step of both maps looked at while a run was in use, "now" moving
  on from hour 6 to 12: 19 hours x 2 maps, for two runs) about 76 MB.
- **One byte per point.** 0 means "nothing to draw" (no data, or rain under
  0.05 mm/h). Temperature: 1 to 255 for -60 to +50 °C (steps of about
  0.43 °C). Rain: 1 to 255 for 0.05 to 100 mm/h on a log scale.
- **The header** (little-endian): `MAATSWX1`, the layer (16 bytes, ASCII),
  width and height (two 16-bit numbers), the run and the valid time (Unix
  seconds, 64-bit), the forecast hour (16-bit), when it was fetched (Unix
  seconds, 64-bit), zeros up to 64 bytes.
- **Offline:** at a switch-on the runs on this PC are read first. When NOAA
  cannot be reached, the newest run on this PC is shown: the step nearest
  the time chosen that is on this PC. The state is then `stale`, the
  detail says so, and the card says how old the forecast is.
- The map pictures (tiles) are made in memory from these files, in a worker
  thread, at most 32 MB of them kept; never written to disk.
- Settings, Data lists the folder: "Weather map forecasts" (id
  `weather-maps`), note "The newest two forecast runs, so that the maps open
  without the internet. Fetched again while a weather map is on." It cannot
  be cleared from the panel.

### The tiles

256-pixel PNG tiles in the map's own projection (Web Mercator), zoom 0 to
5 (one forecast point is about 28 km; the map enlarges zoom-5 tiles beyond).
Each pixel is worked out from the four nearest forecast points (bilinear,
across the 180 degree line too). A tile is a palette PNG: its 256 colours
are the layer's colour table, byte 0 fully see-through. (AMENDED
5 December 2026: the globe asks for its own tiles, the same address with
`?globe=1`, whose polar caps are one value from 84 degrees; the flat map's
tiles are unchanged. See "Globe", "The weather maps on the ball".)

- **Temperature colours** (°C, between them blended): -40 `#a35bd6`, -30
  `#6a52d9`, -20 `#3b6fe0`, -10 `#2fa6e6`, 0 `#3fcfc4`, 5 `#5cc97a`, 10
  `#a9d94a`, 15 `#efd84a`, 20 `#f5ad3b`, 25 `#ef7a2e`, 30 `#de4a2a`, 40
  `#a3172f`, 50 `#6b0a3d`; fully opaque.
- **Rain colours** (mm/h): under 0.1 see-through; 0.1 `#7cc4ff` (half
  see-through), 0.5 `#3d8bff`, 1 `#2563eb`, 2 `#16a34a`, 5 `#eab308`, 10
  `#f97316`, 20 `#dc2626`, 50 `#c026d3`, 100 `#f0abfc`.
- These colours are the same on every look; the opacity slider (and the
  map underneath) does the rest. They were checked on all five looks.

### Routes

| Route | Meaning |
|---|---|
| `GET /api/wx` | the WXMAPS shape below; always 200; `on` false and nothing in it while no forecast map (Temperature, Rain or Wind) is on; since round W2 its `radar` is filled while the radar is on, also alone |
| `POST /api/wx/time` | body `{"ahead": n}`, n one of 0, 3, ... 48: the step the maps show, in hours after "now"; answers WXMAPS. 400 for anything else, 409 while no forecast map (Temperature, Rain or Wind) is on: the radar alone counts as off (it is always the newest frame) |
| `GET /wx/map/<layer>/<run>/<hour>/<z>/<x>/<y>.png` | one tile (`image/png`, `Cache-Control: private, max-age=86400`: the address names the run and hour, so its picture never changes). 404 while that layer is off, for a field not on this PC, a zoom over 5, a tile outside the world, or a malformed address |

```
WXMAPS = {"on": true, "rev": 12,
          "run": "2026120406", "run_at": 1764828000,     the run in use (null, null: none yet)
          "ahead": 0, "now": 6,                          the step chosen; the run's forecast hour of "now"
          "steps": [{"ahead": 0, "hour": 6, "valid": 1764849600}, ...],   17 entries ([] without a run)
          "layers": {"temperature": LAYER, "rain": LAYER},
          "fetched": 1764845000,                         when a field of the run in use was last kept (null: none yet)
          "offline": false,                              a run kept on this PC is shown: NOAA was not reached
          "trouble": null, "retry_at": null,             the last failure's words ("NOAA has no recent forecast
                                                         run") and when NOAA is asked again, while it lasts
          "maxzoom": 5,
          "legends": {"temperature": {"unit": "°C", "stops": [[-40, "#a35bd6"], ...]},
                      "rain": {"unit": "mm/h", "stops": [[0.1, "#7cc4ff"], ...]}},
          "credit": "Forecast based on NOAA GFS data", "link": "https://registry.opendata.aws/noaa-gfs-bdp-pds/"}
LAYER  = {"on": true, "loading": false,
          "hour": 6, "valid": 1764849600,                the step shown (null while none is ready)
          "tiles": "/wx/map/temperature/2026120406/6/{z}/{x}/{y}.png",   null while none is ready
          "saved": [6, 9],                               the forecast hours of the run in use on this PC
          "problem": null, "again": null}                the step chosen: "missing" (not published yet; asked
                                                         again at `again`) or "unreadable" (never asked again)
```

`rev` grows with every change (since round W2, of the radar's RADAR too:
see "Radar (round W2)"). With both off: `{"on": false, "rev": n, "run":
null, "run_at": null, "ahead": 0, "now": null, "steps": [], "layers":
{"temperature": OFF, "rain": OFF}, "fetched": null, "offline": false,
"trouble": null, "retry_at": null, "maxzoom": 5, "legends": ..., "credit":
..., "link": ...}` with `OFF = {"on": false, "loading": false, "hour": null,
"valid": null, "tiles": null, "saved": [], "problem": null, "again": null}`.
`trouble` is given while a map is on also before any run is known. The
chosen step goes back to 0 ("now") when both are off.

### Websocket message

`{"t": "wxmaps", ...WXMAPS}`: whenever WXMAPS changes (at most every
second), when either switch is flipped, and after "status" to a window
that connects while one is on.

### Status entry

One entry in `sources` (kind `weather`, so the bottom strip and the credits
panel treat it as they treat the readout's): id `gfs`, label "NOAA GFS",
credit "Forecast based on NOAA GFS data", link
`https://registry.opendata.aws/noaa-gfs-bdp-pds/`, credit_detail "Forecast
based on NOAA GFS data (NOAA's Global Forecast System, public domain, from
the NOAA Open Data Dissemination Program on AWS). Rounded and coloured by
Planeteer - MAATS.". `state` off, `connecting` (a field is on its way and
none is shown), `live`, `stale` (a saved run is shown because NOAA could not
be reached), `error`; `count` the fields of the run in use on this PC;
`age` seconds since a field of the run in use was last kept (null while
none has been: a run found whose field then fails is never "fresh"). It is
of kind `weather`, but unlike the readout's its credit is NOT kept in the
strip (`#credits-kept`): the card, in sight whenever a weather map is
drawn, carries it in full as a link, and the credits panel's Weather group
lists it. (In the strip even "NOAA GFS" cut every light to a few letters at
1366 x 768 on Terrain, measured.) Its light in the bottom strip, when names give way to what a source is
for, says "Weather maps" (not "Weather 2" beside the readout's "Weather").

### Setting

`wxmap_opacity`: a whole number from 20 to 100, default 60, the colour
map's opacity in percent (the card's slider; saved at once).

### `--source fake` and `--source none`

`fake` (id `fake-gfs`, label "Test weather maps", no credit): made-up
fields worked out from latitude, longitude and the forecast hour (warm at
the equator, cold at the poles, bands of rain that move east with the
hours), for a made-up run at least 6 hours old, every step at once, in memory only:
nothing is contacted and nothing is written. `none`: the switches drive
nothing and there is no entry.

### The window

- **Switches:** in the right toolbar under the looks, a line, the heading
  "Weather maps" (`#wxmaps-label`) and two buttons
  `button.tool[data-wxmap="temperature"]` "Temperature" (key H, tip
  "Temperature forecast map (NOAA GFS), under the place names") and
  `button.tool[data-wxmap="rain"]` "Rain" (key U, tip "Rain and snow (as
  water) forecast map (NOAA GFS), under the place names"), `aria-pressed`. One on switches the
  other off; pressed again, it goes off. The readout switch (Weather, key
  W) is unchanged and independent.
- **The map** (`src/wxmaps.ts`): a raster source `wxmap` (the LAYER's
  `tiles`, `tileSize` 256, `maxzoom` 5) and a raster layer `wxmap`
  (`raster-opacity` the setting / 100, `raster-resampling` linear,
  `raster-fade-duration` 0) placed directly before the first symbol layer
  or border line of the style (`wxBeforeLayer` in `src/wxlogic.ts`), so
  that place names and borders are drawn over the colours. It is added
  again after every change of look. A new step or run changes the source's
  tiles; while it is on its way the picture before it stays, unless the
  step chosen is `missing` or `unreadable` (then no picture). Without a map
  pack the layer lies on the plain background.
- **Country names over the colours:** a look that writes them in a mid grey
  on a light halo (only Light: `#a3a3a3`) has them in `#3d3d3d` while a
  colour map is drawn, and gets its own grey back when it goes
  (`wxLabelInk`); the other looks keep theirs.
- **The card** `#wxcard` (bottom left over the map, `role="region"`,
  `aria-label="Weather map"`), shown while a weather map is on:
  `#wxcard-title` ("Temperature forecast" or "Rain and snow forecast"); the
  legend `#wxcard-legend` (a colour bar and its numbers in Settings' units:
  °C, or °F with imperial; mm/h, or in/h with imperial, one figure each:
  0.004, 0.04, 0.2, 0.8, 4); the time slider
  `#wxcard-time` (`input type="range"`, 0 to 16, steps of 3 hours) with
  `#wxcard-when` ("Thu 15:00, now" or "Fri 12:00, in 21 h", the user's own
  time); `#wxcard-opacity` (`input type="range"`, 20 to 100); `#wxcard-run`
  ("GFS run 06 UTC, valid 12:00 your time"), `#wxcard-age` ("Downloaded
  2 h ago", "Saved on this PC, 14 h old: NOAA could not be reached" (the
  `trouble` words), "NOAA has not published this time yet. Trying again in
  5 min.", "NOAA sent this time in a form this app cannot read. Try another
  time.", "NOAA has no recent forecast run. Trying again in 1 min." (the
  `trouble` words, with nothing on this PC), or "Loading the forecast...";
  in the warning colour, `#wxcard[data-warn="true"]`, when something is
  wrong) and `#wxcard-credit` "Forecast based on NOAA
  GFS data" (a link). The slider asks `POST /api/wx/time` a quarter of a
  second after it stops moving. Words in the card are put in with
  `textContent`.
- **Bus events:** `wxmaps` (net: the latest WXMAPS, already checked by
  `cleanWx`; the empty one while both are off) and `wxmaps:time`
  (`{ahead}`, ui: net posts it).
- `window.__maats.wxmaps()` gives the tests what is drawn: `{layer, tiles,
  before, opacity, loaded}` or null.

### Tests

- Engine (`tests/engine/test_wxmaps.py`), against a stand-in NOAA on
  127.0.0.1 with a made-up `.idx` and made-up GRIB2 fields of a few hundred
  bytes, written by the test (simple packing, and complex packing with
  spatial differencing of order 1 and 2, with and without a bitmap): the
  decoder; the byte range asked; only the field switched on is fetched;
  the run before when the newest answers 404; the files on disk and the
  clean-up to two runs; a start with NOAA gone uses the saved run
  (`stale`); a tile's colours; nothing fetched while both are off; the
  back-off; the card's words of a failure with nothing saved; a step not
  published yet (no other step held up); an unreadable field (not asked
  again); a cut-short index (asked afresh, no range without an end);
  Temperature to Rain and back (the step kept, no index read twice); the
  routes, the layers, the message, the status entry, fake and none. No real
  forecast is in the repository.
- Window (`tests/window/weathermaps.test.mjs`, `--source fake`, a scratch
  data folder): the two switches and their keys, one at a time; the colours
  are drawn under the place names (the layer's place in the style) on all
  five looks, and the layer survives a change of look; the card (legend in
  °C and °F, the slider, opacity, the run words, the credit); the strip's
  credit; no request leaves the PC; no page-policy violation; the frame
  times with the temperature map on (median at most 20 ms and at most 2 ms
  more than without). Screenshots to `tests/artifacts/weathermaps/`.

### Built and tried (4 December 2026)

Built to this section, engine and window together. Where building showed
more than the text above said:

- **No numpy, no gribberish.** Neither is in the engine's environment, and
  the round was not to add packages, so `engine/grib2.py` reads GRIB2
  itself: about 0.3 s for a whole 0.25-degree field (1,038,240 points) on
  this PC, in a worker thread. `engine/wxtiles.py` makes a tile in 5 to
  20 ms. `requirements.txt` is unchanged.
- **Real NOAA fields read right** (the live check, below): template 5.3,
  order 2, no bitmap, about 32,700 groups, for both fields. Temperature
  ran from -42.7 to +43.5 °C with Siberia at -37, the Sahara at +23 and
  Helsinki at +3.7; the rain rate up to 15.6 mm/h. The continents show in
  the colours where they should.
- **Sizes measured:** the 2 m temperature field 872,536 bytes, the rain
  rate 673,040 bytes (run 06 UTC, hour 6); each `.idx` 743 lines.
- **The colours go into every style** through `addToEveryStyle` in
  `map.ts`, so a change of look carries them over without a flash; the
  layer above them is `boundaries_country` on the street looks (borders and
  names on top).
- **Measured** in headless Edge (made-up fields, 1366 x 768, panning at
  zoom 3.5): the median frame 10.0 ms without a weather map and 10.0 ms
  with the temperature map.
- **The right toolbar** fits exactly at 1000 x 560 with all five looks and
  both switches (no scrolling); the switches sit closer below 640 pixels
  high as the looks do. (AMENDED 4 December 2026: the Maps button stands
  between the looks and the weather maps; it still fits, see "The Maps
  button".)
- **Live check** (4 December 2026, about 12:50 UTC, scratch data folders
  only): one `.idx` and two byte ranges by a check script, the same three
  in headless Edge with `--source live`, and one `.idx` and one byte range
  in the real WebView2 window from the build copy (open about 9 seconds).
  No page-policy violation, no request from the page outside this PC, the
  credit in the strip, "Weather maps" lit.
- **After the review** (same day): the card says what went wrong instead
  of "Loading" for ever (`trouble`, `problem`); a step not published yet
  or unreadable is that step's matter only, not a pause for all of them;
  no range without an end, and the `.idx` read afresh after a failure;
  Temperature to Rain no longer goes through "both off"; the age counts
  from a field kept, not an index found; Light's country names darkened
  over the colours; "Rain and snow forecast"; the credit only on the card
  and in the credits panel, no longer in the strip (it cut the lights at
  1366 x 768 on Terrain); the in/h legend in one figure. Engine tests in `tests/engine/test_wxmaps.py`
  and the window's in `weathermaps.test.mjs` (h2) cover each.

### Wind (round W2)

- **The switch:** `button.tool[data-wxmap="wind"]` "Wind" (key B, tip "Wind
  forecast (NOAA GFS): moving lines, over a colour map or alone"), third
  under "Weather maps". `layers.wind` is independent of the colour maps:
  Wind on leaves Temperature or Rain as they are, and Temperature or Rain
  leaves Wind as it is.
- **The field:** the `.idx` lines `UGRD:10 m above ground:` and, as the very
  next line (same level, same date and time words), `VGRD:10 m above
  ground:`: ONE byte range from the first to the line after the second,
  two GRIB2 messages back to back (category 2, numbers 2 and 3; the size of
  a real pair was not measured this round). A pair that is not adjacent is
  refused ("NOAA's index has no VGRD field next to UGRD"): never two
  ranges. Fetched only while Wind is on,
  for the run and step the card shows, as the colour maps are; the same
  back-off, `missing` and `unreadable`.
- **On this PC:** `<run>/wind-<FFF>.bin`, the same header with width 720 and
  height 361, then U and then V on a 0.5-degree grid (every other point of
  the 0.25-degree field, rows from 90 N, columns from 180 W): 519,904
  bytes. One byte per number: 128 + 2 x m/s (1 to 255, -63.5 to +63.5 m/s,
  steps of 0.5 m/s), 0 for no data. With the wind the folder can reach
  about 96 MB at the very most (was 76).
- **The route:** `GET /api/wx/field/wind/<run>/<hour>`: the header and the
  two grids as they are on this PC (`application/octet-stream`,
  `Cache-Control: private, max-age=86400`). 404 while Wind is off, for a
  step not on this PC, for any other layer and for any query. WXMAPS's
  `layers` gains `wind` (a LAYER whose `tiles` is null and whose new key
  `field` is that address; `field` is null for the colour maps), and the
  shape gains `radar` (below). `legends` stays the colour maps' only: the
  wind's legend is the page's own.
- **The page** (`src/wind.ts`, `src/windlogic.ts`): the lowest underlay of
  the fleet's deck.gl overlay (under the ships, planes, cameras, news and
  everything else of it), so the lines lie over the colour maps and under
  everything that can be clicked. About one particle per 400 square pixels
  of map (800 to 5,000; about 2,100 at 1366 x 768), each a line of six
  segments (seven places) that fades to its tail. They move 30 times a
  second on the CPU: the wind at each head is read bilinearly from the four
  nearest points (across the 180 degree line too), 0.13 pixel per m/s per
  millisecond; a particle lives up to 90 steps, then starts again at a
  random place in the view (evenly over the screen on the flat map, over
  the surface on the ball). The columns are handed to deck.gl as binary
  attributes (`LineLayer` "wind-lines", two sets in turn, a new set only
  after a step), 1.3 pixels wide, in the look's own label ink (dark on
  Light, pale on the dark looks) with the strength of the wind (25 m/s and
  more: full) as its opacity.
- **While the map moves** (dragged, zoomed, flying) nothing is drawn; at
  rest the particles start again from new places in the new view.
- **Still arrows** (`LineLayer` "wind-arrows", a shaft and a two-stroke
  head, 10 to 34 pixels long by the speed, none under 0.5 m/s, on a grid
  56 pixels apart, at most 1,500) stand in for the lines when the PC
  asks for less motion (`prefers-reduced-motion`), and when the first 90
  frames with the lines had a median over 34 ms or the particles' own work
  over 6 ms a step (then until Wind goes off).
- **The arrows lie on the ground, and cost nothing per frame:** the grid's
  columns are whole steps of longitude (a whole number of them round the
  world), its rows whole steps of Mercator latitude, so the same zoom gives
  the same arrows wherever the view is (`windArrows` in `src/windlogic.ts`).
  They are worked out for the view and a quarter of it again on each side
  (the whole ball counted as seen: the lines' far-side test leaves out what
  is behind it), the step widened on a screen so large that this box would
  hold over 1,500; and again only when the map rests with the view outside
  that box, at another zoom, size or projection, or for other numbers. So a
  map that follows a ship or plane (the camera moved a little every frame,
  without the map counting as moving) does not work them out again each
  frame, and they do not slide with the screen.
- **A step that will not come** (`missing` or `unreadable`: the LAYER's
  `field` null with a `problem`) draws no wind until a step with numbers is
  chosen, as the colour maps draw no picture then: the map never shows
  another time's wind. A step merely on its way keeps the lines of the one
  before meanwhile.
- **On the ball** the lines carry the far-side extension of the globe's
  other layers; a particle that goes round the edge starts again on the
  near side; the view's longitudes run on across the 180 degree line, so
  no trail jumps across the world. When the map numbers the same view a
  world apart (its centre goes from 180 to -180, or the ball and the flat
  map number it differently), each trail moves by whole turns of 360
  degrees (`windlogic.viewTurns`), so that it is drawn where it is and not
  a world away.
- **The card:** with Wind on, `#wxcard-wind` shows "Wind 10 m above the
  ground", a bar from faint to strong (to 25 m/s, 90 km/h) and its speeds
  in Settings' units (0 to 80 km/h, 0 to 40 kn with nautical units, 0 to
  50 mph with imperial). The time slider, the run and the age speak for the colour map
  when one is on, for the wind alone otherwise; one slider moves both. The
  card's title with Wind alone is "Wind forecast".
- `window.__maats.wind()` gives the tests what is drawn: `{mode
  ("particles" or "arrows"), reason, field, valid, paused, particles,
  lines, arrows, arrowBuilds, steps, stepMs, outside, sample}` or null.
  `arrowBuilds` counts the times the arrows were worked out since Wind came
  on; `outside` counts the heads drawn that the map itself (`map.project`)
  places off its canvas or behind the ball, so it does not take the
  particles' own view on trust.

### Radar (round W2)

- **The view:** with Rain on, the card shows a pair of radio buttons
  `#wxcard-rainview` "Forecast" and "Radar" (arrow keys move between them).
  Radar sends `{"rain": false, "radar": true}`, Forecast the other way
  round, in one request; Temperature switches both off. The Rain button is
  pressed while either is on, and pressed again brings back the view chosen
  last in this session. `layers.radar` is a switch of its own for the
  engine; the time slider is hidden while the radar is shown (it is always
  the newest frame), and so is the colour legend (RainViewer's colours, no
  numbers of ours).
- **Where it comes from** (`engine/wxradar.py`): RainViewer's public index
  `https://api.rainviewer.com/public/weather-maps.json` (no key), read when
  the radar comes on and every 10 minutes while it stays on; a failure is
  tried again after 1, 2, 4 ... 30 minutes, keeping the frame known (state
  `stale`). Its `host` must be `https://tilecache.rainviewer.com` and each
  frame path `/v2/radar/<id>`; the newest frame of `radar.past` is shown.
  Nothing is contacted while the radar is off.
- **The pictures** are fetched by the engine, only when the page asks for
  one: `<host><path>/256/<z>/<x>/<y>/2/1_1.png` (RainViewer's colour scheme
  2, smoothed, snow in its own colours), https only, no redirects followed,
  only on RainViewer's picture host and only for a frame of its index, zoom
  7 at most (RainViewer draws nothing finer; the map enlarges zoom-7
  pictures beyond). At most 100 a minute (a burst of 30), four at a time:
  RainViewer allows 500. A 429 or 503 stops every picture request for as
  long as asked (at least a minute, doubling with each pause, at most 30
  minutes; the answers of the requests already on their way, up to four,
  are the same pause: they may make it longer, never count again);
  meanwhile, and when a picture could not be asked for within 20 seconds,
  the page gets 503 at once. While the pause lasts, RADAR's `trouble` says
  "RainViewer asked to slow down" with `retry_at` its end, and the status
  entry is `stale` ("Radar: RainViewer asked to slow down; new pictures in
  5 min"), also over a good read of the index; the engine's loop wakes as
  it ends, and the card and the light say so at once. Pictures are kept in memory only (at
  most 16 MB, the oldest dropped first; a frame's pictures go with the
  frame), never on disk.
- **The route:** `GET /wx/radar/<frame>/<z>/<x>/<y>.png` (`image/png`,
  `Cache-Control: private, max-age=3600`); 404 while the radar is off, for a
  frame not in the index, a zoom over 7, a tile outside the world, any query
  or a malformed address; 503 (`no-store`) while RainViewer asked to slow
  down.
- **RADAR**, in WXMAPS as `radar` and in the "wxmaps" message (which is now
  sent while the radar alone is on too): `{"on": true, "frame": 1765034400,
  "tiles": "/wx/radar/1765034400/{z}/{x}/{y}.png", "maxzoom": 7, "frames":
  13, "loading": false, "fetched": 1765034700, "trouble": null,
  "retry_at": null, "credit": "Weather data by RainViewer", "link":
  "https://www.rainviewer.com/"}`; `frame` and `tiles` null while there is
  no frame. `trouble` and `retry_at`: a failure of the index while it
  lasts, or else a pause of the pictures. Off: `on` false, `frames` 0,
  `maxzoom`, `credit` and `link` as ever, the rest null or false.
- **WXMAPS `rev`** is the forecast's own rev plus the radar's (each only
  grows), so it grows with a change of the radar alone too. The page puts
  aside an answer older than the one it holds (`olderWx` in
  `src/wxlogic.ts`) whenever the forecast or the radar is on: a GET /api/wx
  answered before a newer "wxmaps" message never brings back "Loading the
  radar..." or an older frame.
- **The map:** the same raster layer `wxmap`, placed under the first place
  name or border as the colour maps are, with the radar's `tiles` and
  `maxzoom` 7 (the source is made afresh when the view changes, since a
  source's last zoom cannot change), at the opacity set; the same pictures
  on the ball (no `?globe=1`: the radar has nothing near the poles). A new
  frame replaces the tiles where they are.
- **The card:** title "Rain and snow radar", `#wxcard-radar` "Radar, 15:20"
  (the frame's time, the user's own), "Loading the radar...", "No radar
  now" (an index with no frame) or the trouble and when it tries again, in
  the warning colour (with a frame shown, both: "Radar, 15:20. RainViewer
  asked to slow down. Trying again in 5 min."); the opacity slider; and the
  credit "Weather data by
  RainViewer", a link to rainviewer.com (RainViewer makes it a condition).
- **Status entry:** id `rainviewer`, label "RainViewer", kind `weather`,
  credit and link as above, `credit_detail` "Weather data by RainViewer:
  rain and snow seen by weather radars over land in the last minutes
  (RainViewer's free weather maps, for personal and small-scale use).";
  `state` off, `connecting`, `live`, `stale`, `error`; `count` the frames,
  `age` seconds since the newest frame. Like NOAA's, its credit is on the
  card and in the credits panel, not in the strip; its light says "Radar".
  The state and the detail are worked out each time from what is known
  (the frames, the last read, a failure and its next try, a pause), never
  kept from before: switched off and on again within the 10 minutes, it is
  `live` at once without reading the index again; after a failure, `stale`
  (a frame known) or `error`, with the failure's words and the minutes
  left.
- **`--source fake`:** id `fake-rainviewer`, label "Test radar", no credit:
  thirteen made-up frames 10 minutes apart, the pictures made in the engine
  from the made-up rain field; nothing is contacted. The made-up wind is
  easterlies near the equator and westerlies further out, with waves that
  move east with the hours. **`none`:** the switches draw nothing and there
  are no entries.

### Tests (round W2)

- Engine: `tests/engine/test_wxmaps.py` (the wind's byte range from two
  adjacent `.idx` lines, its packing and range of numbers, fetched only
  while Wind is on and never while all is off, the route, fake and none)
  and `tests/engine/test_wxradar.py` (against a stand-in RainViewer on
  127.0.0.1: the index read, nothing while off, picture refusals (zoom,
  frame, other host, redirect, query), the pace, a 429's pause, answers on
  their way together as one pause, the pause on the card and the light
  until it is over (also over a good index read), switched off and on
  again (the state at once, after a failure too), the index's back-off and
  its 10 minutes, an empty list, the memory cap, the routes, WXMAPS `rev`
  with a change of the radar alone, fake and none).
- Window, unit: `src/windlogic.test.ts` (reading the field, bilinear and
  across the 180 degree line, moving and trails, starting again in the
  view, the ball's near side, counts, arrows thinned, the legend in each
  unit, the arrows on the ground and their box) and `src/wxlogic.test.ts`
  (the switches, Rain's view, the radar's words with a frame and trouble,
  an older answer put aside).
- Window, real (`tests/window/windradar.test.mjs`, `--source fake`): the
  third switch and the toolbar at 1000 x 560; the lines under the ships and
  planes on dark and light looks; units and slider; no wind for a step
  that will not come; over Temperature and Rain; nothing drawn while
  panning; arrows with reduced motion, not worked out again while the
  camera follows (jumpTo every frame); on the ball (near side only, across
  the 180 degree line) and on the flat map across it (both sides, both
  halves of the screen, every head on the canvas as the map places it); the
  frame times with about
  4,500 ships and planes; the radar under the names, kept over a change of
  look and on the ball, "No radar now"; no request leaves the PC, no
  page-policy violation. Screenshots to `tests/artifacts/windradar/`.

### Built and tried (6 December 2026, round W2)

- **The right toolbar at 1000 x 560:** with Wind the weather switches and
  the looks are a little lower below 640 pixels high (signs 1.3rem, the
  looks' swatches 1.2rem, their names 0.84rem): it fits with all five looks
  and the Terrain swatch, with about 13 px to spare. "Temperature" is too
  long to go beside its sign there, so the switches keep the sign above the
  name.
- **RainViewer checked** (6 December 2026, two requests with the plain
  User-Agent): the index answered 200, version 2.0, host
  `https://tilecache.rainviewer.com`, 13 past frames 10 minutes apart,
  `nowcast` empty; its API page gave the address pattern, sizes 256 and
  512 and "Maximum zoom level is 7".
- **The frames** on this PC (headless Edge, 1366 x 768, about 3,000 ships
  and 1,500 planes, zoom 3.5) were noisy from one run to the next: the
  median frame without Wind went from 7 to 21 ms at rest. In the last
  runs, with 2,139 particles: at rest 6.9 ms without Wind and 6.9 ms with
  it, panning 7.0 and 7.0 ms; Wind's own work 0.6 to 1.0 ms a step. See
  docs/KNOWN-ISSUES.md.
- **After the review** (same day): the radar's state and detail worked out
  from what is known (no "connecting" or empty "error" after off and on);
  one pause for answers on their way together (it was up to 480 s for one
  event); the pause on the card and the light until it ends; WXMAPS `rev`
  covering the radar, and the page's older-answer check with the radar
  alone; the arrows on a grid that lies on the ground, in a kept box (a
  followed ship or plane worked them out again every frame, measured: 148
  times in 1.5 s); no wind for a step that will not come; the probe's
  `outside` from the map's own placing. Each has a test (above).

## Photos

One photo of the selected ship or plane, at the top of the details panel.
`engine/photos.py` does every look-up; the page only loads the picture file
itself, straight from the picture host.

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
This section is the contract
the engine side and the window side are built against at the same time;
where it and an older table above disagree (routes, `layers`, bus events,
element ids), this section is right.

- **Three kinds of item.** `press`: a headline from a trade publisher's
  RSS or Atom feed. Planeteer - MAATS shows ONLY the headline as published, the
  publisher's name, the age, and a button that opens the article in the PC's
  browser. Never the article's text, never an excerpt, never a machine-made
  summary, never a picture: the engine throws everything else in the feed
  away as it reads it, so none of it can reach the window. `alert`: a notice
  from an official service whose text may be shown in full (GDACS, USGS,
  NOAA/NHC, NGA, FAA and EIA: all six are built; see "What was found" below;
  AMENDED, 4 December 2026: and UKMTO and EASA, see "More sources (4 December
  2026)");
  shown with its own text, its credit and, where it has one, its position.
  `chokepoint`: a plain fact Planeteer - MAATS works out itself from IMF PortWatch's
  daily transit counts, shown with the date of the data, the credit, and the
  words that the comparison is calculated by Planeteer - MAATS.
- **Left out for good:** GDELT, Google News, Bing News, and every feed that
  news.md marks "Off" or "ruled out". No key, no sign-up, no account.
- **Nothing is fetched until the layer is on, and every request stops when it
  is off.** What the engine already holds stays in its memory while the layer
  is off (so that off and on again within a feed's period asks nobody), but
  none of it is given out: with the layer off the routes below answer as if
  there were nothing. Nothing of the news is ever written to disk. (AMENDED,
  3 December 2026: only the ids of the items the user has read, with their
  severity and when, are kept in `news-read.json`; see "News on the map:
  what shows when, topics, read pins".)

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
            (AMENDED: [id, lat, lon, severity, kind, title, tags, read]; ROW gains "read";
             see "News on the map: what shows when, topics, read pins")
            (AMENDED, 4 December 2026: [..., read, symbol, storm_name]; ROW gains
             "symbol" and "storm_name"; see "News symbols: what happened, on every pin")
OIL       = {"brent": 80.25, "previous": 79.9 | null, "date": "2026-11-24",
             "credit": "U.S. Energy Information Administration",
             "link": "https://www.eia.gov/dnav/pet/hist/RBRTED.htm"}
```

| Key | Meaning |
|---|---|
| `id` | `n:<source id>:<hash>`: the id of the source that first gave the item, and 12 lower-case hex digits (the start of the SHA-256 of what makes the item the same item: a press story's link, an alert's own event id at its service, a chokepoint's own id at PortWatch). It always matches `^n:[a-z0-9-]+:[0-9a-f]{12}$` and stays the same for as long as the item is held (REVIEWED: also when a slower publisher's EARLIER telling of the same press story takes the story's place: it takes the id the story was held under, so the window does not flash it a second time) |
| `kind` | `press`, `alert` or `chokepoint` |
| `title` | plain text, one line, at most 300 characters; markup, control characters and the unseen marks that turn the reading direction round are taken out by the engine. For `press` it is the headline exactly as published otherwise; for `chokepoint` it is the sentence Planeteer - MAATS composed ("Suez Canal: 31 ships a day last week, 45 % below the same week a year ago") |
| `source` | the publisher's or service's name, ready to show |
| `source_id` | the id of its status entry (below) |
| `also` | names of other publishers whose feeds carried the same story (see "One story once"); empty otherwise |
| `published` | Unix seconds: when the source says it was published or issued, never in the future; when the source gives no time, when the engine first saw it. For `chokepoint` it is the end of the last day counted |
| `data_date` | `chokepoint` only: the last day the counts cover, `YYYY-MM-DD`; null for the other kinds |
| `tags` | one or more ids from the fixed set below, in that set's order; never empty (`other` when nothing else fits) |
| `severity` | 0 for information, 1 notice, 2 warning, 3 severe. Rules in "Severity" below |
| `lat`, `lon` | degrees, or both null when the item has no position |
| `place` | the place's name ready to show, or null |
| `located` | how the position was obtained: `source` (the official service gave the coordinates), `fixed` (a chokepoint's known position), `headline` (a place named in the headline, found in Planeteer - MAATS's own place list), or null when there is no position. The window words these as "Position given by <source>", "Position of the <place>" and "Place named in the headline: <place>" |
| `ping` | true: the item is on the map as a pinging circle. True exactly when it has a position AND is a disruption: an `alert` with `severity` 1 or more (an official item of severity 0, such as a ground delay programme or an earthquake its own service expects no damage from, is in the list with its position and has no circle); a `chokepoint` with `severity` 2 or 3; a `press` item placed by its headline and tagged `strike`, `accident`, `security`, `weather` or `closure`. A true `ping` always comes with `severity` 1 or more and with `lat` and `lon` |
| `link_site` | the host name of the page the engine would open for this item (`POST /api/open`), or null when there is none to open. The window is never given the address itself. A `press` item always has one (a press story without a usable link is not kept) |
| `text` | `alert` and `chokepoint`: the official text in full where the service writes one (NGA's warning, EIA's paragraph, GDACS's description); where its answer is figures and not prose (USGS, NOAA, the FAA) those figures set out in plain lines by Planeteer - MAATS; for `chokepoint` Planeteer - MAATS's own sentences about the counts. Plain text, line breaks kept as `\n`, at most 4,000 characters (cut at a word, ending "..." when cut). ALWAYS null for `press` |
| `credit` | the line that must be visible with the item, ready to show, plain text. For `press` the publisher's name; for the official kinds what the service asks (`Source: International Monetary Fund, PortWatch. The comparison is calculated by Planeteer - MAATS.`, `GDACS. Produced automatically; not for decisions without confirmation.`, `NGA Maritime Safety Information. Not for navigation.` and so on, see news.md) |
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
(`engine/news/topics.py`, whole words; the lists are constants there;
AMENDED, 4 December 2026: with the traps of "News symbols: what happened,
on every pin" taken out first, and `weather` added for a hazard). The
word "strike" gives `strike` only when the words beside it speak of work
("dockers' strike", "on strike"), `security` when they speak of weapons
("drone strike"), `accident` when a ship strikes or hits something solid
("strikes a pier"), and nothing otherwise ("strikes a deal"). "Closes" and
"closing" about a deal, a gap or a year ("closes the acquisition", "closes
in") are not a `closure`. An official
item's tags are given by its source: earthquakes, storms, floods and
volcanoes are `weather`; an FAA item `air` (and `weather` or `closure` as
its reason says); an NGA warning `accident` or `security`; an EIA article
`oil` plus what its title's keywords give; a chokepoint item `chokepoint`;
(AMENDED, 4 December 2026) a UKMTO report `security`; an EASA bulletin
`security` and `air` (never `closure`: it is advice to airlines, not a
closure).

**Severity.** `press`: 0 unless tagged `strike`, `accident`, `security`,
`weather` or `closure`. Such a disruption is 1 (a notice); it is 2 (a
warning) when it is a `strike` or a `closure`, or a `security` or
`accident` story whose headline says that something has happened (an
attack, a hijacking, an explosion, a sinking, a grounding, a collision,
ships hit). Never 3. `alert`: the service's own level mapped to 0 to 3:
GDACS orange 2, red 3; a tropical storm 2, a hurricane 3; a navigational
warning or an airport ground stop 1; a ground delay programme 0 (routine;
in the list only); an EIA article 0; (AMENDED, 4 December 2026) a UKMTO
report with a red pin 2 and with a yellow pin 1; an EASA bulletin 1. An
earthquake (only magnitude 6.0 and more is taken) is as severe as USGS's own damage estimate (PAGER) says:
green 0, yellow 1, orange 2, red 3; while USGS has given none, 1 from
magnitude 7.0 and else 0; and at least 1 when a port, strait, canal or
cargo airport of Planeteer - MAATS's place list lies within 100 km. Magnitude alone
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
| `POST /api/news/area` | ADDED 7 December 2026: the items held that name a place of a box, or lie in it (see "News for an area") |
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
`ping` true, newest first, at most 200 (AMENDED, 3 December 2026: past
200 the most severe are kept first, then the newest; see "News on the map:
what shows when, topics, read pins", 1); a pin's `title` is the item's title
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
<name>. Planeteer - MAATS shows the headline and links to the article."
(AMENDED, 7 December 2026: for `press-maib`, `press-aaib` and `press-raib`
it goes on " Contains public sector information licensed under the Open
Government Licence v3.0.")

Source ids with `--source live` (one may be left out on what is found,
and KNOWN-ISSUES then says so; none is added that news.md does not
allow): press feeds `press-gcaptain`, `press-splash247`,
`press-maritime-executive`, `press-marinelink`, `press-seatrade`,
`press-joc`, `press-container-news`, `press-marine-insight`,
`press-air-cargo-news`, `press-stat-times`, `press-oilprice`,
`press-loadstar`; official `gdacs`, `usgs`, `nhc`, `nga`, `faa`, `eia`;
`portwatch` (chokepoints); `oil` (Brent, from the EIA's own page). All
twenty are built and none was left out (see "What was found"). (AMENDED,
4 December 2026: twenty-three, with `ukmto`, `easa` and the press feed
`press-pancanal`; see "More sources (4 December 2026)". AMENDED again,
7 December 2026: forty-two, with nineteen more press feeds; see "More news
sources (7 December 2026)".)

(ADDED, 4 December 2026) Every news status entry also carries `opt_in`:
true for a source that starts off because its terms allow personal use
only (or, since 4 December 2026, because its host refuses the app: UKMTO),
and is on only while the user has switched it on (`news_on`, below);
false for every other source. The window reads it to know which setting a
switch saves; it keeps no list of its own. The opt-in sources
(`OPT_IN_IDS` in `engine/news/sources/__init__.py`) are, today, only
`press-pancanal` (AMENDED, 7 December 2026: and `ukmto` and the seven
personal-use feeds of "More news sources (7 December 2026)"; the six feeds
of that day without a terms page start on, by the owner's choice). The five older press feeds whose terms also say personal
use (JOC, MarineLink, Seatrade, STAT Times, OilPrice.com) stay on by
default, as before: the owner chose to keep them so.

A source that failed and is waiting for its next try keeps saying so when
the layer is switched off and on again: its state is `error` or `stale` with
the reason and "trying again in N min", not `connecting`.

Setting `news_off`: a list of news source ids the user switched off (default
`["eia", "gdacs"]`: these two start off because their robots files ask
programs to stay away; every other news source starts on). Checked like `cameras_off`,
takes effect at once (the source's items leave the list). It is one more
key of the `settings` object (`/api/state`, `PUT /api/settings`); any real or
made-up news source id may be named, whatever `--source` is in use; 400 for
an unknown id or one named twice. This round the window offers no switches
for it; it is there for a later sources panel and for removing a publisher
by hand (`"news_off": ["press-loadstar"]` in `settings.json`). (AMENDED,
3 December 2026: the News tab of the Settings panel now has one switch per
source, which saves `news_off`; see "Settings panel". The hand edit still
works.)

(ADDED, 4 December 2026) Setting `news_on`: a list of opt-in news source ids
the user switched on (default `[]`). Checked like `news_off` (a list of
known news source ids, real or made-up, none named twice; 400 otherwise),
saved in `settings.json`, sent in `/api/state` like every setting, takes
effect at once. A source is OFF when it is in `news_off`, or when it is
opt-in (`opt_in` true) and not in `news_on`; `news_off` wins when an id is
in both. Why a second list: `news_off` holds the user's own list from the
first time any setting is saved, so a new source added to its default would
start ON for everyone who already has a `settings.json`. An opt-in source
is off by the rule itself, for an old settings file and a new one alike. A
non-opt-in id in `news_on` is accepted and changes nothing. `eia` and
`gdacs` stay as they are (off through the default `news_off`, for their
robots files), so a user who switched them on keeps them on.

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
                          eia.py, portwatch.py, oil.py; ukmto.py, easa.py (4 December 2026)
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
  a bulk download). (AMENDED, 4 December 2026: UKMTO every 30 minutes with
  `If-Modified-Since`; EASA every 12 hours with `If-None-Match` and
  `If-Modified-Since`; the Panama Canal Authority's press feed every hour,
  not 15 minutes: it publishes a few items a month and its robots file asks
  `Crawl-delay: 10`, which one request an hour, two seconds or more from
  any other news request, keeps.) A failure, a 429 or a refusal backs that source off by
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
  after 7 days at the latest, 30 for a storm still running; AMENDED,
  4 December 2026: an EASA bulletin stays while EASA lists it as active and
  its valid-until date has not passed, which is months); a chokepoint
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
| FAA | 200, XML, three ground delay programmes, no ground stop; its "airport closures" were notes for private aircraft | ground stops AND ground delay programmes at 52 large US airports whose positions Planeteer - MAATS holds; closures left out. Terms not read |
| EIA | 200, RSS, 13 articles with a paragraph each | only the articles about oil, fuel and their movement, for 7 days; no position, so never on the map |
| PortWatch | 200 in 3.4 s; counts to 29 November, three days back | as "Chokepoints" above |
| FRED (oil) | FRED's terms welcome apps "through the free API", which needs an account | not used; the EIA page below gives the same figures |
| EIA (oil) | `RBRTED.htm`: 200 to the plain name, 454 kB, `ETag` and `Last-Modified`, the same figures as FRED (24 November: 91.80); robots.txt does not forbid `/dnav/`; EIA's reuse page allows use with an acknowledgment and the date (an open question about the daily spot prices is in "Markets" and in KNOWN-ISSUES) | the oil price is read from here, by the usual client |

### More sources (4 December 2026)

Asked by the owner after the topics Closure, Conflict and security and
Other showed 0: "Add more news sources to fill the empty categories". Each
source's terms were read first; a NEW source whose terms allow personal use
only starts off (`opt_in`, `news_on` above). Every other candidate failed on
its terms, its robots file, a paywall or a block, and is not built.

| id | label | kind | Address | Period | Default |
|---|---|---|---|---|---|
| `ukmto` | UKMTO security reports | alert | `https://sccd.royalnavy.mod.uk/api/ukmto/all` | 30 min | on |
| `easa` | EASA conflict-zone bulletins | alert | `https://www.easa.europa.eu/en/domains/air-operations/czibs/export-json` | 12 h | on |
| `press-pancanal` | Panama Canal Authority | press | `https://pancanal.com/en/feed/` | 1 h | OFF (opt-in) |

- **UKMTO** (UK Maritime Trade Operations, Royal Navy): the incidents it
  issued as a warning or advisory (attacks, hijackings, suspicious
  approaches, attempted boardings, advisories), each with its position. The
  address is the one the www.ukmto.org page's own script reads; it is not
  documented and may move. `hosts` `sccd.royalnavy.mod.uk` only;
  `link_hosts` `www.ukmto.org`, and each item's button opens
  `https://www.ukmto.org/recent-incidents`. One GET, `Accept:
  application/json`, the plain name and nothing else; `If-Modified-Since`
  with the `Last-Modified` it sends; at most 1 MB. If it ever refuses a
  plain request (asks for the page's own headers, a cookie, a token), the
  page is NOT imitated: the source shows the error.
  - **Reading** (everything untrusted): the body must be a JSON list (else
    `SourceError`, and the store keeps what it holds); a list of more than
    800 entries is looked at only in its first 400 and last 400 (it runs
    oldest first, so the newest are at its end; either order works); an
    entry that is not an object, or lacks what is needed,
    costs only itself. Time: `utcDateOfIncident`, else `utcDateCreated`,
    read as UTC with or without `Z`, `+00:00` or fractions of a second; more
    than an hour in the future or before 1990: the entry is dropped. Kept:
    the last 7 days, newest first, at most 30; an item leaves 7 days after
    its time. An entry with `hideFromTicker` true (or the text "true") is
    left out (UKMTO keeps
    it off its own ticker; 0 of 79 on 4 December). Key: `incidentNumber`,
    else the time and the rounded position. The same number twice is one
    item.
  - **The item:** title `UKMTO <type in lower case>: <place>` ("UKMTO attack:
    Strait of Hormuz"; `place`, else `region` when it is more than a code,
    else no place part); never the vessel's name in the title. Text:
    `otherDetails` in full (cleaned: markup and unseen marks out, at most
    4,000 characters), then "Reported to UKMTO as: <type>, <vessel type>."
    Position: `locationLatitude`/`locationLongitude` (numbers, or text
    holding a number) at the source (`located` `source`); out of range, both
    zero, missing or not a number: in the list without a position. `place`
    is the `place` field, else `region`. No headline placing.
  - **Tags, severity, symbol:** `security`; red pin 2 (a warning), yellow
    pin 1 (a notice). Symbol given by the source: Hijack, Attempted
    Boarding, Suspicious Activity `piracy`; Attack, Advisory and anything
    else `security`. A text that says the ship sank is still caught by the
    sinking rule (title and the first 500 characters of the text).
  - **Terms and credit:** the site is published under the Open Government
    Licence v3.0 ("you can reproduce information from the site as long as
    you obey the terms of that licence"), and it says it makes its
    information available "through feeds to third parties for use on
    websites or other applications". One line says the website is
    "maintained for your personal use"; that is read as being about the
    website, not a limit on the information (the owner accepted it; written
    in KNOWN-ISSUES). It forbids suggesting endorsement. Item credit:
    "UKMTO. Contains public sector information licensed under the Open
    Government Licence v3.0." `credit` "UKMTO", `link`
    `https://www.ukmto.org/`; `credit_detail` "Shipping security reports:
    UK Maritime Trade Operations (UKMTO). Contains public sector information
    licensed under the Open Government Licence v3.0
    (www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
    Planeteer - MAATS is not associated with or endorsed by UKMTO."
- **EASA** (the European Union Aviation Safety Agency): its Conflict Zone
  Information Bulletins, advice to airlines on airspace to avoid. Never an
  address with a query string (its robots file says `Disallow: /*?`).
  `hosts` and `link_hosts` `www.easa.europa.eu`; the button opens
  `https://www.easa.europa.eu/en/domains/air-operations/czibs`. Every 12
  hours with `If-None-Match` and `If-Modified-Since`. The CSV with each
  bulletin's full text is NOT read this round: the JSON gives the facts,
  and the button opens EASA's page for the rest.
  - **Reading:** the body is `{"conflict_zones": [...]}` (a bare list is
    read too); anything else is a `SourceError`. Per bulletin: `Nid` (its
    number at EASA: the key, kept through revisions), `name` ("Airspace of
    Syria"), `status` (only `Active` is kept), `country`, `coordinates`
    ("lat, lon" or empty), `issued_date` ("2017-03-31T00:00:00+0300"),
    `valid_until_date` ("30/04/2027", day/month/year, may be empty;
    "2027-04-30" is read too; a day that does not exist counts as none),
    `updated` (markup holding `<time datetime="2026-11-16T09:43:12+02:00">`).
    A bulletin whose valid-until day is over is left out. One bad bulletin
    costs only itself; at most 100 are looked at.
  - **The item:** title "Airspace advice for airlines: <name without its
    leading 'Airspace of '> (EASA)" ("Airspace advice for airlines: Syria
    (EASA)"). Published: `updated`, else `issued_date`; a time later than
    now is not used; with neither, the time the bulletin was first seen
    (kept through later answers while EASA lists it, so it is not dated
    afresh every 12 hours). Leaves: the end (24:00 UTC) of the valid-until day; with none it
    stays while EASA lists it as active (the source "replaces", so a
    withdrawn bulletin leaves at the next answer). Text: "Issued <day>,
    valid until <day>, unless reviewed earlier." (the second part only when
    a date is given), "Countries named: <country>." when the country list
    says more than the title, and "Read the full bulletin on EASA's site."
    Position: `coordinates` when present and in range (`located` `source`,
    `place` the `country`); empty or malformed: in the list without a
    position. A country alone is never a place in Planeteer - MAATS: no
    points are added by hand.
  - **Tags, severity, symbol:** `security` and `air`; severity 1 (a circle
    where there is a position, never a banner); symbol `security` by the
    topic rule.
  - **Terms and credit:** "Reproduction is authorised, provided the source
    is acknowledged, save where otherwise stated." Item credit and
    `credit_detail`: "Source: European Union Aviation Safety Agency (EASA),
    Conflict Zone Information Bulletin. Advice to airlines; not for flight
    planning." `credit` "EASA", `link`
    `https://www.easa.europa.eu/en/domains/air-operations/czibs`.
- **Panama Canal Authority**: one more row of the press feeds, read like
  every press feed (headline, link and time; never the text). Placed by its
  headline like every press feed: "Panama Canal" is one of the twelve
  counted chokepoints, so a headline naming it stands at PortWatch's own
  point. Its terms forbid "copying, distribution, transmission,
  reproduction or publication for commercial or lucrative purposes": so it
  is opt-in and starts off. Credit as for every press feed. Its Advisories
  to Shipping are PDF files with no feed: not read.

What answered on 4 December 2026 (one request each, the plain name):

| Source | Answer |
|---|---|
| UKMTO | 200 to a plain request by curl, `application/json`, 86 kB, a list of 79 incidents from 4 October to 2 December (Attack 62, Suspicious Activity 8, Advisory 6, Hijack 2, Attempted Boarding 1; Red 20, Yellow 59); times as `2026-10-04T07:45:00Z`; positions as numbers; `hideFromTicker` false for all 79; `Last-Modified` and `Cache-Control: public, max-age=60`, no ETag. No robots file. BUT the engine's own client (aiohttp, the same name and headers) got 403 and Cloudflare's "Attention Required!" page: the front door blocks it by the kind of program. Not imitated, no way round tried: the source shows the error (KNOWN-ISSUES, "More news sources") |
| EASA | 200, `application/json`, 2 kB compressed, `{"conflict_zones": [...]}` with 34 bulletins, 16 `Active`, 7 of the 16 with a point (a capital or a city); `ETag` and `Last-Modified` |
| Panama Canal Authority | 200, RSS 2.0, 12 items, 16 kB compressed; `ETag` and `Last-Modified`; robots `Crawl-delay: 10`, nothing disallowed |

### More news sources (7 December 2026)

Asked by the owner: "doubles the number of news sources (only free sources
that allow it, checked one by one), filling the thin categories". Nineteen
press-style feeds were added (23 sources before, 42 now), chosen for the
topics that had few items: accident investigations, rail, road, inland
waterways, offshore and LNG, air cargo and warehousing. Each is one more row
of `FEEDS` in `engine/news/sources/press.py`, read like every press feed
(headline, link and time; never the text, never a summary), with its own
id, status entry and switch in Settings, News, and `hosts` and `link_hosts`
of its own site only. None needs a key or a sign-up.

Each candidate was fetched ONCE with the plain name (`MAATS/0.3.3 (desktop
tracker)`), with its robots file, and its terms page was read where it has
one. A feed whose terms allow personal use only starts off (`opt_in`,
`news_on` above), as the Panama Canal Authority's does; one whose terms are
silent and whose robots file allows it starts on (KNOWN-ISSUES, "News for an
area and more sources"); one whose terms forbid automated use, or that
needs a key, is left out. (AMENDED, 7 December 2026, at review: one without
a terms page was made to start off too; AMENDED again the same day: the
owner chose to start them on; see the note under the table.)

| id | Label | Feed | Terms (as read on 7 December 2026) | Decision |
|---|---|---|---|---|
| `press-maib` | Marine Accident Investigation Branch (GOV.UK) | `https://www.gov.uk/government/organisations/marine-accident-investigation-branch.atom` | GOV.UK: "Most content on GOV.UK is subject to Crown copyright protection and is published under the Open Government Licence (OGL)"; "We make most of the content on GOV.UK available through feeds for other websites and applications to use." Robots: only `/*/print$` and `/search/all*` disallowed | on; its `credit_detail` adds "Contains public sector information licensed under the Open Government Licence v3.0." (so do AAIB and RAIB) |
| `press-aaib` | Air Accidents Investigation Branch (GOV.UK) | `https://www.gov.uk/government/organisations/air-accidents-investigation-branch.atom` | as MAIB (GOV.UK) | on; air (a city means its airport) |
| `press-raib` | Rail Accident Investigation Branch (GOV.UK) | `https://www.gov.uk/government/organisations/rail-accident-investigation-branch.atom` | as MAIB (GOV.UK) | on |
| `press-emsa` | European Maritime Safety Agency | `https://www.emsa.europa.eu/newsroom/latest-news.feed?type=rss` | "Reproduction is authorised, provided the source is acknowledged, save where otherwise stated." Robots: the feed is not disallowed | on |
| `press-baird` | Baird Maritime | `https://www.bairdmaritime.com/stories.rss` | no terms page found; robots `Allow: /` | on |
| `press-ports-europe` | Ports Europe | `https://www.portseurope.com/feed/` | its terms of use and disclaimer hold no limit on linking or reuse; robots: content signals `search=yes, ai-train=no` (MAATS trains nothing) | on |
| `press-lng-prime` | LNG Prime | `https://lngprime.com/feed/` | "Requests to reproduce any material should be addressed to our newsdesk." (MAATS reproduces nothing: headline and a link); robots: nothing disallowed | on |
| `press-global-trade` | Global Trade Magazine | `https://www.globaltrademag.com/feed/` | no terms page found; robots: nothing disallowed | on |
| `press-dc-velocity` | DC Velocity | `https://www.dcvelocity.com/feeds/feed.rss` | no terms page found; robots: only `/core/*`, `/r/*`, `/mnt/*` disallowed | on |
| `press-land-line` | Land Line | `https://landline.media/feed/` | no terms page found; robots: nothing disallowed | on |
| `press-cargoforwarder` | CargoForwarder Global | `https://cargoforwarder.eu/feed/` | no terms page found; robots: nothing disallowed | on; air |
| `press-payload-asia` | Payload Asia | `https://payloadasia.com/feed/` | no terms page found; robots `Crawl-delay: 10` (asked every 15 minutes at most) | on; air |
| `press-railway-gazette` | Railway Gazette International | `https://www.railwaygazette.com/feed/` | "grants you a non-exclusive licence to access and use the Materials for your personal purposes." "You may not reproduce or distribute any part of the content for commercial purposes." | OFF (opt-in) |
| `press-railfreight` | RailFreight.com | `https://www.railfreight.com/feed/` | the same publisher as Railway Gazette, the same terms | OFF (opt-in) |
| `press-railwaypro` | RailwayPRO | `https://www.railwaypro.com/wp/feed/` | "Siteowner grants you a non-exclusive licence to access and use the content for your personal purposes." | OFF (opt-in) |
| `press-transport-topics` | Transport Topics | `https://www.ttnews.com/rss.xml` | "You may access, browse, and use the Site ... for your own personal non-commercial use" | OFF (opt-in) |
| `press-logistics-manager` | Logistics Manager | `https://www.logisticsmanager.com/feed/` | "non-exclusive licence to access and use the content of this web site for your personal purposes." | OFF (opt-in) |
| `press-waterways-journal` | The Waterways Journal | `https://www.waterwaysjournal.net/feed/` | "permission to download one copy of the materials for personal, non-commercial transitory use."; robots `Crawl-delay: 3` | OFF (opt-in) |
| `press-offshore-engineer` | Offshore Engineer | `https://www.oedigital.com/news/latest?format=feed` | "You agree not to use this Newsletter or its content for any commercial use, without the prior written consent" | OFF (opt-in) |

(AMENDED, 7 December 2026: the owner chose to start them on. The six
feeds with no terms page, Baird Maritime, Global Trade Magazine, DC
Velocity, Land Line, CargoForwarder Global and Payload Asia, were made
opt-in at review, under the rule "only free sources that allow it", because
no page granting or refusing use was found; the owner then chose to have
them on from the start, like gCaptain, Splash247, The Maritime Executive and
Air Cargo News, also without a terms page and on since 2 December 2026.
They are not in `OPT_IN` of `press.py`. So 7 of the 19 start off, and 31 of
the 42 sources start on: all but the nine opt-in ones (`ukmto`,
`press-pancanal` and the seven personal-use feeds), `eia` and `gdacs`.)

Every one answered 200 to its one request, RSS or Atom, 3 to 30 items,
every link https on its own site (one EMSA item whose link was broken was
dropped by the host rule, as it should be); the sizes and validators are in
the comment at the top of `press.py`. Every feed is asked at most every 15
minutes, which keeps well within the crawl delays asked for.

Left out (each checked once on 7 December 2026):

| Candidate | Why |
|---|---|
| AeroTime | its terms forbid "any software or other automated means to access and gather information in the Site without express written permission" |
| Rigzone | its terms forbid any "robot, spider, site search/retrieval application" |
| Trucking Info | its terms: "not authorized to reproduce, distribute, ... download, store, or transmit any material" |
| Port Strategy | its terms forbid storing "any part or extract in any public or private electronic retrieval system" |
| Offshore Technology, Ship Technology, Railway Technology, Airport Technology | their terms forbid "any systematic or automated data collection activities, including scraping" |
| NTSB, Motor Transport, Riviera | their feeds declare XML entities, which the safe reader refuses |
| ATSB | the newest item of its feed is months old |
| Rail Business Daily, Inbound Logistics | one item from 2022; an empty feed |
| Maritime Professional | the same publisher and stories as MarineLink: a duplicate |
| GOV.UK MCA and ORR | guidance and statistics, little news |
| Railway Journal, Railway Age, Marine Log, Air Cargo World, Energy Voice, Trains, Trucknews, Logistics Business, TSB Canada | 403 to the plain request |
| Professional Mariner | 401 |
| Progressive Railroading, Ship & Bunker, AJOT, International Airport Review, the FAA newsroom feed, TAIC | 404 at the feed's address |
| ShipInsight | its certificate failed |

GDELT, Google News and Bing News stay out for good, and nothing of this
asks GDACS anything.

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
`news_off` moves it on; AMENDED: and a marking as read, `POST /api/news/read`). `published` is the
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
| `n:fake-press:0000000000a7` | press | Example Lines names a new chief executive | Example Freight Wire | 3 days | other | 0 | none | no | freight.example.org |
| `n:fake-alerts:0000000000b4` | alert | Security report: suspicious approach to a cargo ship in the Gulf of Testland | Test alerts | 4 days | security | 1 | none | no | null |
| `n:fake-alerts:0000000000b5` | alert | Notice: Testhaven anchorage closed to all traffic | Test alerts | 5 days | closure | 1 | none | no | null |
| `n:fake-press:0000000000a8` | press | Navutoka port extends its hours as cyclone season nears | Example Shipping Daily | 26 h | port | 0 | none | no | news.example.com |
| `n:fake-press:0000000000a9` | press | Ferry services between Fiji and Tonga cut back after engine failures | Example Freight Wire | 30 h | accident | 1 | none | no | freight.example.org |
| `n:fake-press:0000000000aa` | press | Truck drivers block the ring road around Brodvice | Example Freight Wire | 36 h | strike | 2 | none | no | freight.example.org |
| `n:fake-press:0000000000ab` | press | Rail freight through the Brodsko Uplands slowed by track works | Example Shipping Daily | 40 h | other | 0 | none | no | news.example.com |

(ADDED, 4 December 2026: a7, b4 and b5. Before them the made-up news had
nothing tagged `closure`, `security` or `other`, so those three topics
showed 0 in test mode. They are the oldest items, have no position, and
change no pin. Their symbols: a7 `other`, b4 `piracy`, b5 `closure`. The
text of b4 and b5 is one paragraph beginning "This is made-up test
data."; credit "Test alerts (made-up data)". With them `total` is 20 and
the tag counts are sinking 5, strike 1, closure 1, port 2, chokepoint 4,
weather 2, security 1, accident 7, oil 1, trade 1, air 1, other 1: every
topic has at least one item.)

(ADDED, 7 December 2026: a8 to ab, for "News for an area". They have no
position and change no pin; they name places of the made-up place list in
two areas, by the 180 degree line (Navutoka, Fiji, Tonga) and inland
(Brodvice, the Brodsko Uplands), and only the button "Look for news in this
area" puts them on the map. Their symbols: a8 `port`, a9 `collision`, aa
`strike`, ab `other`. With them `total` is 24 and the tag counts are
sinking 5, strike 2, closure 1, port 3, chokepoint 4, weather 2, security 1,
accident 8, oil 1, trade 1, air 1, other 2.)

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
Planeteer - MAATS."; both with `credit_link` null. `data_date` of the chokepoint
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
  `src/newslogic.ts`). (AMENDED, 3 December 2026: further out than zoom 6
  only the most breaking pins show, read circles stop pulsing, and "Show on
  map" marks an item's spot; see "News on the map: what shows when, topics,
  read pins".) One circle per pin, drawn in the fleet's deck.gl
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
  `#hover-card` shows the title, the kind in words and "and N more here"
  (AMENDED, 4 December 2026: the dot is 16 px with the item's symbol on it,
  and the card names the symbol first; see "News symbols: what happened, on
  every pin");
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
  | `#newspanel-filters` | one button per tag that has items, `data-tag="<id>"`, and "All" with `data-tag=""`; one is chosen at a time (`aria-pressed`). (AMENDED, 3 December 2026: twelve tick boxes that filter the list AND the map, all ticked at first and remembered as `news_topics_off`; see "News on the map: what shows when, topics, read pins") |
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
  | `#newsitem-note` | `press` only, one quiet line: "The article opens in your browser. Planeteer - MAATS shows only the headline." |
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
prices and the US dollar. This section is the contract the engine side and the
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
  none of it is given out. Nothing of the markets is ever written to disk,
  with ONE exception: the history a chart asks for (see "History and the
  chart"). The figures of the ribbon never are.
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
| `note` | one plain sentence the user should know, or null ("A US wholesale price, not a bunker price.", "Recalculated per US dollar by Planeteer - MAATS.", "Fetched through Frankfurter (frankfurter.dev).") |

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
Recalculated per US dollar by Planeteer - MAATS.`; Fed `Source: Board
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
| `ecb-fx` | ECB exchange rates | ECB (recalculated) | `https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html` | Exchange rates: European Central Bank, euro foreign exchange reference rates, recalculated per US dollar by Planeteer - MAATS. One figure each working day; for information only. |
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
  Planeteer - MAATS never guesses a figure and never shows an older one as newer: when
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
  Planeteer - MAATS keeps trying").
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

### History and the chart

The card of a figure gains a "Chart" button beside its source line. It
opens a panel with a line chart of that figure's past: 1 month, 3 months,
1 year or 5 years. This part is the contract the engine side and the window
side build against at the same time.

- **The same three services, no new one.** The history comes from the
  services the figures already come from (and the ECB's same stand-by): no
  key, no sign-up, no host that is not already a markets host. FRED and
  every other service stay out (see the start of "Markets").
- **Asked for only when a chart is.** Nothing is fetched at start, nor when
  the layer comes on: a history file is asked for the first time a chart of
  one of its figures is opened, and then at most once a day.
- **Kept on this PC, never in the repository.** What was fetched is kept in
  the data folder (`<data folder>\markets\history\`, see below). This is the
  ONE exception to "Nothing of the markets is ever written to disk" at the
  start of "Markets": the history alone is written; the figures of the
  ribbon still never are.
- **The page draws the chart itself and still fetches nothing.** One inline
  SVG built with `document.createElementNS` and attributes, no library, no
  outside host; `engine/policy.py` does not change.
- **The EIA question.** A chart of EIA's spot prices is the same kind of use
  as showing the figure. Whether EIA's "Protected materials" clause touches
  them stays the open question it is (KNOWN-ISSUES, "Markets", which says
  that the chart is now part of it); nothing here decides it.

**What each service offers** (checked on 2 December 2026 with a few
requests each, as `MAATS/0.1 (desktop tracker)`, no cookies; nothing of
what came back is kept anywhere):

| Figures | Address | What came back |
|---|---|---|
| `brent`, `wti`, `natgas`, `diesel`, `jet` | the five `/dnav/` pages the ribbon already reads (`link_of` in `eia.py`) | Brent's: 200, `text/html`, 453,879 bytes (47 kB gzipped on the wire), the whole page on one line. 2,054 rows of a week each, `<td class='B6'>&nbsp;&nbsp;2026 Nov-23 to Nov-27</td>` and five `<td class='B3'>` cells Monday to Friday (empty: no figure), from the week of 18 May 1987 to the week of 23 November 2026, oldest first. `ETag` and `Last-Modified` (25 November); asked again with both `If-None-Match` and `If-Modified-Since`: 304 (with `If-None-Match` alone and Brotli offered, a plain client got 200; the engine's queue sends both and offers gzip and deflate only). The ribbon's `read_prices` reads only the last 40,000 bytes, about three and a half years |
| `usd-eur`, `usd-gbp`, `usd-jpy`, `usd-cny` | `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip` | 200, `application/zip`, 644 kB, no `ETag`, `Last-Modified` (it moved to 14:56:53 GMT while being checked: the day's rates come at about 16:00 Central European time); asked again with `If-Modified-Since`: 304. One member, `eurofxref-hist.csv`, 1,935,926 bytes, ASCII, LF line ends: the heading `Date,USD,JPY,BGN,CYP,...,ZAR,` (41 currencies, some long gone, and a comma at the end), then one row per working day, NEWEST first, 7,148 days from 4 January 1999 to 1 December 2026; `N/A` where a currency has no rate that day. 1,281 days in the last five years, none without a USD or CNY rate. The plain `eurofxref-hist.xml` is 8,236,840 bytes (962 kB gzipped): over the queue's hard limit of 8 MB (counted unpacked), so it is not used |
| (the same four, stand-by) | `https://api.frankfurter.dev/v1/<from>..?base=USD&symbols=EUR,GBP,JPY,CNY` | asked from 25 November 2021: 200, `application/json`, 88,164 bytes (19 kB on the wire), a weak `ETag`, `cache-control: public, max-age=86400`; `{"amount":1.0,"base":"USD","start_date":"2021-11-25","end_date":"2026-12-01","rates":{"2021-11-25":{"CNY":...,"EUR":...,"GBP":...,"JPY":...},...}}`, 1,285 days, every working day (not thinned out). Over the ribbon's 64 kB cap for the stand-by |
| `usd-index` | the H.10 release's page of the daily broad index: `https://www.federalreserve.gov/releases/h10/summary/jrxwtfb_nb.htm` (linked from `.../releases/h10/summary/default.htm`, "Nominal Indexes", "Broad Dollar Index", "Daily") | checked on 8 December 2026, as `MAATS-research (desktop tracker)`: 200, `text/html`, gzipped on the wire (49,914 bytes; 900,135 bytes unpacked, about 43 kB more a year); no key, no cookie needed (the site sets two; none was sent). A site banner on one line of 2,222 characters, then `<div class="dates">Release Date: Monday, December 07, 2026     </div>`, `<h5 class="tablehead">Nominal Broad Dollar Index - Daily Index ...</h5>` and one table: its heading (`<th scope=col>Date</th><th scope=col>Rate</th>`, without `<tr>`), then per weekday `<tr><th id="r1" headers="a1"> 4-DEC-26 </th><td headers="a2 a1 r1">            124.5892   ...   </td></tr>` (one tag per line, the cell padded with spaces), OLDEST first, 5,460 days from 2 January 2006 to 4 December 2026, 215 of them `ND` (no figure). The day is D-MON-YY, a two-digit year. On every one of the 5,460 days the figure is, to the last digit, that of the Data Download Program's CSV the chart read before (below), asked again the same day for this comparison: it too held 5,460 days, to 4 December, with `ND` on the same days. `Last-Modified` (the release: Mondays, about 21:15 GMT) and no `ETag`; asked again with `If-Modified-Since`: 304, 0 bytes. No rate rules are published for the release pages, and there is no `robots.txt` (404). **Why this page (changed on 8 December 2026):** the Fed removes the Data Download Program's preformatted packages, and every bookmarked DDP address with them, on 31 March 2027, and the DDP pages on 1 July 2027 (its "DDP retirement" questions and answers, and the banner of the H.10 pages). Until then the chart read the package "H.10 Statistical Release - Daily Indexes", `https://www.federalreserve.gov/datadownload/Output.aspx?rel=H10&series=122e3bcb627e8e53f1bf72a1a09cfb81&lastobs=&from=&to=&filetype=csv&label=include&layout=seriescolumn&type=package` (203 kB of CSV, the column `JRXWTFB_N.B`; it could not be asked "only if changed"). What the Board names as remaining is FRED (another organisation, whose downloads need an account and whose API needs a key: it stays out) and the XML file on each release's page. This page is a plain page of the release, not of the DDP. Should it ever go, the route the Board promises to keep is that XML file, `https://www.federalreserve.gov/releases/h10/data/FRB_h10_xml.zip`: 200, `application/x-zip-compressed`, 2,091,051 bytes, `ETag` and `Last-Modified` (304 to either); its member `H10_data.xml` is 27 MB of SDMX "compact" XML with 87 series, the broad index being `SERIES_NAME="JRXWTFB_N.B"`, `<frb:Obs OBS_STATUS="A" OBS_VALUE="101.4155" TIME_PERIOD="2006-01-02" />`, and `OBS_STATUS="ND" OBS_VALUE="-9999"` for no figure (its figures too are those of the CSV; reading it would need the ZIP guards of `fx.py` and a reader of that one series) |

**The route.**

| Route | Meaning |
|---|---|
| `GET /api/markets/history/<id>?range=1m\|3m\|1y\|5y` | the HISTORY of one figure below; `range` may be left out (`5y`). 400 `{"error": "range must be one of 1m, 3m, 1y, 5y"}` for any other range; 404 `{"error": "unknown figure"}` for an id that is not one of the ten; 409 `{"error": "the Markets layer is off"}` while it is off; 502 `{"error": "<plain sentence>"}` when nothing is held and the source could not be asked or its answer could not be used (the sentence says which and when it tries again); 503 `{"error": "The history is still being fetched; try again in a moment"}` when the fetch is still under way after 45 seconds and nothing is held (it goes on, and what it brings is kept); when an older copy is held, that copy is answered instead (200, `stale` true, the note "The newest history is still being fetched; this is the history kept on this PC from 1 Dec 2026.") |
| `POST /api/test/markets-history` | `--source fake` only (with any other source the route does not exist, as `/api/test/news`): body `{"mode": "normal" \| "slow" \| "fail"}`, answers `{"mode": ...}`; 400 for anything else. From then on every history answer is given at once (`normal`, the start), after 3 seconds (`slow`), or as 502 `{"error": "Test markets: the history could not be fetched (made-up failure)."}` (`fail`) |

```
HISTORY = {"id": "brent", "range": "1y", "short": "Brent",
           "name": "Brent crude oil, spot price (Europe, FOB)",
           "unit": "USD/bbl", "decimals": 2,
           "points": [["2025-11-24", 63.1], ..., ["2026-11-24", 91.8]],
           "first": "2021-11-17" | null, "last": "2026-11-24" | null,
           "from": "2025-11-23", "to": "2026-11-24",
           "state": "ok|partial|none", "stale": false,
           "via": "eia-page|ecb-file|frankfurter|fed-page|fed-ddp|seen|fake|none",
           "checked": 1796223243.0 | null,
           "note": "..." | null,
           "credit": "Source: U.S. Energy Information Administration (24 Nov 2026)",
           "credit_link": "https://www.eia.gov/dnav/pet/hist/RBRTED.htm" | null,
           "source": "U.S. EIA", "source_id": "eia-prices"}
```

| Key | Meaning |
|---|---|
| `id`, `short`, `name`, `unit`, `decimals` | as in the FIGURE (from `SPECS`) |
| `range` | the range answered |
| `points` | `[day, value]` pairs, oldest first, one per day at most, only days from `from` to `to`; `day` is `YYYY-MM-DD`, `value` a finite number rounded to `decimals + 2` places, except the two days of the ribbon's reading, which carry the FIGURE's own `value` and `previous` (see "The last point is the ribbon's") (the window shows `decimals`; the change and the per cent are worked out as the window's summary says). Days without a figure (weekends, holidays, `ND`, `N/A`, an empty cell) are simply not there: the line joins the days on either side |
| `first`, `last` | the oldest and newest day the engine holds for this figure, whatever the range (`first` may lie up to 34 days before five years back: see "On disk and freshness"); null when it holds none |
| `from`, `to` | the days the range covers: `to` is `last` (today on the engine's clock in UTC when there is none) and `from` is `to` minus the range's days (`1m` 31, `3m` 92, `1y` 366, `5y` 1,827), both counted in |
| `state` | `ok`: the points reach back to `from`; `partial`: there are points, but `first` lies after `from` (or they are only the days seen, `via` `seen`); `none`: no points at all |
| `stale` | true when the source was due and could not be asked or its answer could not be used, and an older copy from the disk is answered (`note` then says so and when it was fetched) |
| `via` | where the points came from: the EIA page, the ECB's file, Frankfurter (the stand-by), the Fed's page of the daily index (`fed-page`), the Fed's retired Data Download Program (`fed-ddp`: only a file kept on a PC before December 2026, until the page's first good answer), `seen` (only the days the engine kept itself, see "The dollar index's fallback"), `fake`, or `none` |
| `checked` | when the source last answered (Unix seconds; a 304 counts), or null |
| `note` | one plain sentence, or null: "Fetched through Frankfurter (frankfurter.dev)."; "Only the days Planeteer - MAATS has kept itself: the Federal Reserve's history download did not answer."; "Could not reach <source> just now; this is the history kept on this PC from 1 Dec 2026." (`<source>` is the source's short credit without what follows in brackets: "U.S. EIA", "ECB", "Federal Reserve"; the date is that of `checked`); "<source> answered, but its newest history could not be used (<why>); this is the history kept on this PC from 1 Dec 2026." (the service answered, with something refused); "ECB answered, but its newest history of USD/JPY did not look right; this is the older history kept on this PC." (one rate refused, see "What is believed"); "The newest history is still being fetched; this is the history kept on this PC from 1 Dec 2026."; "No market sources are running, so there is no history." (`--source none`); "Made-up history: only the last 40 days." (fake `jet`) |
| `credit`, `credit_link`, `source`, `source_id` | the figure's own, word for word, so the chart says what the card says. EIA's `credit` carries the date of the last point, which is the figure's date (see "The last point is the ribbon's"). With `--source fake`: "Test markets (made-up data)", null, "Test markets", `fake-markets` |

**Where each history comes from** (`engine/markets/history.py` holds the
rules; each reader lives with its source):

| History file | Figures | Asked | Read with | Download cap | Only if changed |
|---|---|---|---|---|---|
| `eia-brent`, `eia-wti`, `eia-natgas`, `eia-diesel`, `eia-jet` | one each | the figure's own page (`link_of`) | `read_all_prices` in `oil.py`, over the WHOLE page (the ribbon's `read_prices` still reads only the tail), 4,000 rows of a week at most | 1 MB (unpacked) | `If-None-Match` and `If-Modified-Since` |
| `ecb-fx` | the four rates | `eurofxref-hist.zip` | `read_ecb_history` in `fx.py`: exactly one member, named `eurofxref-hist.csv`, stored or deflated, not encrypted; only its first 4 MB are ever unpacked (read with a limit; the size the ZIP declares is neither trusted nor needed: the newest days come first, so five years lie in its first 600 kB and the file may grow past 4 MB without harm); the columns found by their names in the heading (`Date`, `USD`, `GBP`, `JPY`, `CNY`; the euro is the base); at most 10,000 rows; recalculated per dollar exactly as `read_ecb` does | 2 MB | `If-Modified-Since` |
| (`ecb-fx`, stand-by) | the four rates | Frankfurter's time series from the oldest day kept (1,861 days back), ONLY when the ECB cannot be reached at all (the ribbon's rule: `unreachable`, not a 429, a 503 or any other answer) | `read_standby` | 512 kB | not asked; the ECB is tried first again at the next ask |
| `fed-dollar` | `usd-index` | the page of the daily index above | `read_daily_page` in `fed.py`: only after the heading "Nominal Broad Dollar Index - Daily" (the page of another index or of another frequency is refused), only inside the first `<table>` after it, up to its `</table>`; one row per `<tr>`, of at most 1,000 characters (a longer one refuses the page; the page's lines are not limited, its banner being 2,222 characters); the day `D-MON-YY` read as 20YY (19YY from 69 on, as C's `%y`); `ND` or an empty cell is no figure; a row of cells whose day cannot be read, or whose cell is no plain number, counts against the page (see "What is believed"); at most the newest 10,000 rows | 2 MB (unpacked) | `If-Modified-Since` (and `If-None-Match` should it ever send an `ETag`), only when what is held came from this page (`via` `fed-page`) |

- **The last point is the ribbon's.** While the markets store holds the
  figure, its reading (value on `date`, previous value on `previous_date`)
  is laid over the history at each answer (on the same day the reading
  wins), and days after the figure's `date` are left out of the answer. So
  the chart ends exactly where the card does, with the same date in its
  credit. The days laid over are also kept in the history file. In the
  answer, the reading's two days carry the value and the previous value
  rounded to `decimals`, exactly as the FIGURE has them (`on_show` in
  `history.py`; added while putting the two sides together: rounded only to
  `decimals + 2`, a rate of 0.92114979 was sent as 0.92115, which the
  window writes "0.9212" while the card, rounding once, says "0.9211"). The
  file keeps the reading as it came.
- **The dollar index's fallback.** If the Fed's page does not answer, or
  answers something that is not its table (an empty page, the page of
  another index, no row of the index), the answer is the days
  already in the history file plus the ribbon's reading: `via` `seen`,
  `state` `partial`, and the note "Only the days Planeteer - MAATS has kept
  itself: the Federal Reserve's history download did not answer." It is
  asked again at the next ask after the back-off below. This holds only
  while no download of the Fed's is kept: once one is, a failure is
  answered as for any other source (the kept copy, `via` `fed-page`,
  `stale` true, the "Could not reach" note). The days kept are the
  ribbon's dollar-index figures, each written into `fed-dollar.json` as it
  comes in (the store calls `history.took(source)` after every good round;
  it asks nobody), from the first time a dollar-index chart was opened on
  this PC, which makes the file; before that nothing is written. (Changed
  after review: the readings used to be written only when a chart was
  opened, so the fallback held only the days someone happened to look.)
- **Reuse of the EIA page.** When the ribbon's reader of an EIA page
  (`oil.py` for Brent, `eia.py` for the four others) receives the whole
  page (200) and the history of that figure is already held (in memory or
  on disk), it hands the body over (a list of callables on the reader, as
  `listeners` is) and the history reads it as if it had asked itself:
  points, validators, `checked`. The weekly release then reaches the chart
  without a second download. The handing over never creates a history file
  and never asks anybody. When the history of that figure is NOT held yet,
  the page is only kept in memory (`Kept.offered`, the last one received,
  with when), and the first chart of that figure reads it instead of asking
  EIA, provided the ribbon received it less than 24 hours before: `checked`
  is then the moment the ribbon received it, its validators are kept, and
  the file is written at that ask (a page that fails the checks is dropped
  and EIA is asked as usual). (Added while putting the two sides together:
  live, the first chart of each EIA figure had downloaded again the page
  the ribbon had downloaded seconds before. Now the five EIA charts cost no
  request at all on a day the ribbon has run.)

**On disk and freshness.**

- One file per history file of the table: `<data folder>\markets\history\<name>.json`
  (`data_home()` in `engine/config.py`: `%LOCALAPPDATA%\MAATS`, or
  `MAATS_HOME`, which every test sets). Never anything in the repository.
- `{"v": 1, "name": "ecb-fx", "via": "ecb-file|frankfurter|eia-page|fed-page|fed-ddp|seen",
  "checked": 1796223243.0, "etag": "..." | null, "modified": "..." | null,
  "series": {"usd-eur": [["2021-11-17", 0.8812], ...], ...}}`, UTF-8,
  points oldest first, values as the source gave them (the exchange rates
  recalculated per dollar, to 8 places). Written beside the file and
  swapped in (`.json.tmp`, then `os.replace`), so a crash never leaves half
  a file. A file that cannot be read, is of another `v`, or fails the
  checks below is as if it were not there, and is replaced at the next
  good answer. `fed-ddp` is the Fed's Data Download Program, where the
  dollar index's history came from until December 2026: a file kept from
  then is still read and answered, is asked for again when due without
  its validator, and becomes `fed-page` at the page's first good answer.
- Only days from 1,861 days before today (UTC; five years and 35 days) on
  are kept; older ones are dropped at every write. At most 2,000 points per
  figure. All files together stay under 1 MB (about 300 kB when checked
  live). (Changed while building: the contract first said 1,841 days. The
  dollar index is often 10 or more days behind today, and with only 14 days
  to spare the first day of its 5-year range could fall on a weekend before
  the oldest day kept, so that the range would show as "partial" for
  nothing.)
- **At most once a day.** A history file is asked again only when a chart
  of one of its figures is asked for AND its `checked` is 24 hours old or
  more; a 304 sets `checked` too. Opening, closing and reopening charts,
  and switching ranges, ask nobody in between.
- **After a failure** the file is not asked again for 15 minutes, then 30,
  60 and so on up to 6 hours (the ribbon's arithmetic, kept in memory
  only); asks meanwhile get the disk copy (`stale`) or the 502 that says
  when it tries again.
- **One fetch at a time per file.** Two asks for the same file at one
  moment (two figures of the ECB's file count as the same) make ONE
  request: the second waits and shares the outcome. Every request goes
  through the news's one polite queue (one request at a time, 2 seconds
  apart, only the source's declared hosts, `engine.user_agent()`, no
  cookies). The history joins the queue as its own user for the time of a
  fetch (`fetcher.join` / `leave`), so the layer going off does not cut a
  fetch half-way; what it brings is still kept.
- The history adds no status entry, never touches `rev`, the `markets`
  message or the ribbon's pacing, and its trouble is told in the chart
  only.

**What is believed.** Everything a service sends is untrusted, as for the
figures:

- A value counts only as plain digits with an optional decimal point
  (`read_number`) inside the figure's band in `SPECS`; a day only as a real
  `YYYY-MM-DD` (the EIA week turned into days as `read_prices` does), not
  after today (UTC) and not before the cut-off above. A cell with no figure
  is simply no point. A second row for the same day is not read (the first
  one stands).
- A lone jump is dropped: a point further than the figure's `swing`
  allows from EACH of its neighbours (the day before and the day after; at
  either end, the two nearest days on its one side). Each point is judged
  by its own neighbours. (Changed after review: the first rule measured
  each point against the last point KEPT, walking from the oldest day, so
  one wrong value on the oldest day, or a spike followed by a fall past the
  swing, made every later point look wrong and the whole answer was
  refused. Now one wrong value costs that value only, and a move that
  lasts two days or more is kept, as the card would take each step.)
- If more than 5 % of a figure's would-be points are dropped by these
  rules, or fewer than 20 remain, that figure's part of the answer is
  refused ("the history does not look like this figure's"): the disk keeps
  what it had for it. The four exchange rates share one file but are judged
  each on its own (`believe_each`): the rates that pass are taken, and the
  file counts as refused (a failure, with the back-off) only when no rate
  passes. A rate refused while the others are taken shows its older kept
  history, `stale` true, with the note "ECB answered, but its newest
  history of USD/JPY did not look right; this is the older history kept on
  this PC.", or, with none kept, the 502 "Could not use the history of
  USD/JPY: ECB answered, but the history does not look like this figure's.
  Planeteer - MAATS asks again in 24 h." (which rates were refused is kept
  in memory only; added after review: one bad column used to cost all
  four, with a note saying the ECB could not be reached).
- A ZIP is opened from memory, never written out, and only the one named
  member is read. A CSV line longer than 2,000 characters ends the reading
  of that file as refused.

**`--source fake` and `--source none`.**

- `none`: while the layer is on, every one of the ten ids answers 200 with
  no points, `state` `none`, `via` `none` and the note "No market sources
  are running, so there is no history." (there is no figure, so no card
  and no button). `credit`, `source` and `source_id` are "", `credit_link`
  null, `checked` null; `to` is today. Nothing is written.
- `fake`: nobody is contacted and nothing is written. Every fake figure has
  a deterministic made-up series, one point for EVERY calendar day, from
  1,841 days before its `date` up to its `date`, ending exactly on the fake
  table's `value` (and on `previous` the day before, where there is one).
  Going back from there, each day's value comes from the one after it by a
  small step drawn from `random.Random("maats-history-<id>")` (deterministic
  in every run), always inside the figure's band and its `swing`, never
  flat over any range. So the k-th day back from a figure's `date` has the
  same value whatever day the engine started and however often it is
  asked. `brent` ends on the fake news's 80.25 (79.9 the day before).
  `jet`, which has no previous value, is the PARTIAL one: its series covers
  only the 40 calendar days up to its `date`, without the day just before
  it (39 points: `1m` is full, `3m` partial, `1y` the same points), with
  the note "Made-up history: only the last 40 days." `via` is `fake`,
  `checked` the engine's start, `stale` false. Slow and failing answers for
  the window's tests: `POST /api/test/markets-history` above.

**The window.**

- **The button.** `#market-card-credit` moves into a new row
  `#market-card-foot` (flex, the credit taking the room, the button at the
  right, aligned with the credit's first line), and beside it
  `#market-card-chart`: `button`, the word "Chart" after a small line icon
  (`#i-chart`, drawn in `index.html` like the other icons), in the card's
  dim small type with the link colour on hover and focus;
  `aria-haspopup="dialog"`, `aria-controls="market-chart"`,
  `aria-expanded`, `aria-label` "Chart of Brent over time", tip "Show how
  this figure moved: 1 month to 5 years". It is shown for every figure. It
  can be clicked while the card is pinned (the card takes the pointer only
  then).
- **The keyboard reaches it.** While a card is pinned, Tab from its figure
  goes into the card (the credit's link, then `#market-card-chart`),
  Shift+Tab from there goes back to the figure, and Tab from the button
  goes on to the next figure. The card counts as part of the ribbon for the
  keyboard (the ticker stays still, the card stays).
- **The panel.** `#market-chart`, a `section` with `role="dialog"`,
  `aria-modal="false"`, `aria-labelledby="market-chart-title"`, `hidden`
  until asked for, `data-figure`, `data-range`, `data-state="loading|ready|error"`.
  A centred panel larger than the card: in the middle of the map's area
  (between the left toolbar and the right edge or the docked panel, between
  the top strip and the ribbon), `min(56rem, that width - 2rem)` wide and
  `min(34rem, that height - 2rem)` high, above the card and below the alert
  banner. Nothing in it is cut at 1920x1080, 1366x768 or 1000 px wide: the
  plot gives up height first (never under 8rem), then the summary goes to
  two columns. The app's dark panel colours (`--panel`, `--line`,
  `--line-lit`, `--text`, `--dim`), the line in `--accent`, gridlines in
  `--line`, up and down in `--up` and `--down` as on the ribbon (never
  colour alone: arrow and sign too).

  | Element | What it is |
  |---|---|
  | `#market-chart-title` | `h2`: the figure's `name` |
  | `#market-chart-unit` | the unit as the card writes it ("USD/bbl") |
  | `#market-chart-close` | the cross, `aria-label="Close the chart"` |
  | `#market-chart-ranges` | `role="group"`, `aria-label="Range"`, holding four `button.chart-range[data-range="1m\|3m\|1y\|5y"]` ("1M", "3M", "1Y", "5Y"), `aria-pressed` on the one shown. A range that would show exactly the points of the next smaller range (nothing earlier exists) is `disabled` with its `title` saying why ("No figures before 23 Oct 2026"); so is one with fewer than 2 points ("Not enough figures to draw"). `1m` is never disabled while there are 2 points |
  | `#market-chart-plot` | the drawing: one `svg` (`viewBox` in pixels of its box, drawn again only when the box's size, the range or the data change), `tabindex="0"`, `role="slider"` for the crosshair (`aria-valuemin` 0, `aria-valuemax` the last point's index, `aria-valuenow`, `aria-valuetext` "24 Nov 2026: 91.80 USD/bbl"), `aria-label` "<short> from <first day> to <last day>". Inside: `g.chart-grid` (4 to 6 light horizontal lines at round values), `text.chart-axis-y` (their values, with the figure's `decimals` at most), `text.chart-axis-x` (3 to 6 dates: day and month up to `3m`, month and year for `1y`, years for `5y`), `path.chart-line` (one path; at most two points per pixel column, the lowest and the highest of its days, so spikes stay), `g.chart-cross` (a vertical line and a dot on the point, `visibility` hidden until the pointer or the keyboard is on the plot) |
  | `#market-chart-readout` | the day and value under the crosshair ("24 Nov 2026: 91.80 USD/bbl"); the last point when the crosshair is not out |
  | `#market-chart-summary` | a `dl`: `dd[data-key="last"]` (the last value, unit and day), `dd[data-key="change"]` (the change over the range with arrow, sign and per cent, and the day it is counted from: "+3.20 (+3.61 %) since 25 Nov 2025"; "unchanged" when it is 0; `data-dir="up\|down\|flat"`), `dd[data-key="high"]` and `dd[data-key="low"]` (value and day; the earliest day when two are equal) |
  | `#market-chart-note` | the answer's `note`, and for a range shown in part "Figures from 23 Oct 2026 only"; `hidden` when there is nothing to say |
  | `#market-chart-status` | `role="status"`: "Fetching the history of Brent" while loading; on an error the engine's sentence (or "The engine did not answer") and `#market-chart-retry` ("Try again"), which asks once more; `hidden` when ready |
  | `#market-chart-credit` | the answer's `credit`, a link (`target="_blank"`, `rel="noopener noreferrer"`) when `credit_link` is `https://`, as on the card |

- **What it shows** (`src/chartlogic.ts`, no page needed, with its test):
  `cleanHistory` checks the answer once more (the id asked for, at most
  2,500 points, each a real `YYYY-MM-DD` and a finite number, sorted and
  one per day; `decimals` outside 0 to 4 becomes 2; a link only when
  `https://`); `cutRange` takes the days from `last` minus the range's days
  (the engine's numbers above) up to `last`; `rangeState` says for each
  range `full`, `partial` (`first` after its start) or `disabled` with the
  reason; `summary` gives last, change (the difference of the two values as
  shown, each rounded to `decimals`, rounded again; the per cent from the
  values as sent, two places), high and low; `ticks` gives the round values
  and dates of the axes; `thin` the points of the line. Every word goes in
  with `textContent` and every number through `numberText`.
- **One ask per figure.** The window asks `range=5y` once and cuts every
  range from that answer itself, so switching ranges never asks the engine.
  The answer is held in memory while the window runs and dropped when a
  `markets` message brings that figure with another `date`, `value`,
  `previous` or `previous_date` (a same-day revision), or the layer goes
  off; a failed answer is not held. While the chart is open and its figure
  changes so, it asks once more. An answer that is not the engine's last
  word (`stale` true, or `via` `seen`) is held as "soft": when the chart
  opens again it is shown at once AND the engine is asked again behind it
  (a failure of that ask leaves it on show); the newer answer replaces it in
  place. (Changed after review: such an answer used to be held until the
  figure's day changed, about a week for the dollar index, and nothing
  asked the engine again, so its back-off never got the chance to retry.) `api.ts` gains
  `getMarketHistory(id, range, signal)`; `protocol.ts` gains `MarketHistory`.
  The ask is given up after 60 seconds (the status then says so, with "Try
  again").
- **The range** shown first is `1y`; the range last chosen is kept while the
  window runs (never saved). When it is disabled for a figure, the widest
  smaller range that is not is shown.
- **The crosshair.** The pointer over the plot puts it on the nearest day
  (at most once per animation frame, only while the pointer moves; nothing
  runs per frame otherwise, so the map's frame rate does not change). With
  the plot focused: Left and Right one day, PageUp and PageDown a tenth of
  the range, Home and End the first and last day. Leaving the plot hides it.
- **Motion.** The panel appears without a transition, or with one fade of
  at most 150 ms that `prefers-reduced-motion: reduce` takes away. The line
  is never animated.
- **Opening and closing.** `#market-card-chart` sends `market:chart` with
  the id; the panel opens, the card stays pinned (and so the ticker stays
  still) and the focus goes to the pressed range button. It closes with Esc,
  with `#market-chart-close`, with a press of the button again, with a
  mouse press outside it and outside the card, when the card is put away
  (`market:select` null), when the figure goes missing, when the layer
  goes off, and on `search:go` (search, by keyboard too, taking the map to
  a ship or plane the chart would hide; added after review). After Esc, the cross or the button, the focus goes back to
  `#market-card-chart`; after a press outside, the focus is left where that
  press put it. A mouse press inside the panel is not "elsewhere" for the
  ribbon (it does not put the card away). Opening, closing or using it never
  sends `fleet:select`, `camera:select`, `news:select` or `credits:open`,
  never changes `#details` and never moves the map.
- **Bus events** (added to `bus.ts`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `market:chart` | ui (ribbon, chart) | `{id} \| null`: open the chart of that figure, or close it. The chart panel obeys it; the ribbon sets `#market-card-chart`'s `aria-expanded` from it |

- **Esc, the whole order,** becomes: the alert banner (while the keyboard is
  in it); the search box (while the keyboard is in it); the chart; the
  credits panel; a pinned market card; then as before.
- **For tests** `window.__maats.markets` gains `chart()`: `{id, range,
  state: "loading" | "ready" | "error", points}` (the points of the range
  shown) or null while the panel is closed. Screenshots of the window tests
  go to `tests/artifacts/charts/`.

**Who builds what.**

| Side | Files |
|---|---|
| Engine | `engine/markets/history.py` (new: the history files, freshness, back-off, one fetch per file, the overlay of the ribbon's reading, the cut-off and the believability rules, the answer), `engine/markets/eia.py` (the history of the four pages, the handing over of a body), `engine/news/sources/oil.py` (`read_prices` able to read the whole page; the handing over of Brent's body; nothing else of it changes), `engine/markets/fx.py` (`read_ecb_history`, the stand-by's history), `engine/markets/fed.py` (`read_daily_page`, the address; `read_ddp` and the Data Download Program's address until December 2026), `engine/markets/fake.py` (the made-up series, `jet` in part, the test modes), `engine/markets/base.py` and `__init__.py` where they need to, `engine/markets/store.py` (giving the history the readings it holds), `engine/app.py` (the two routes); tests `tests/engine/test_markets_history.py` (new: each reader on made-up bytes in the shapes recorded above, the limits, hostile data, the disk, once a day, the back-off, one fetch for two asks, the handing over, the fake series) and `tests/engine/test_markets_history_api.py` (new: the route with `--source fake` and `none`, and live against stand-ins for the services on 127.0.0.1, every price made up) |
| Window | `window/index.html` (`#market-card-foot`, `#market-card-chart`, `#market-chart` and its parts, `#i-chart`), `window/styles.css`, `src/ui/ribbon.ts` (the button, Tab into the card, a press in the panel not being "elsewhere"), `src/ui/marketchart.ts` (new: the panel and the SVG), `src/chartlogic.ts` and its test (new), `src/bus.ts`, `src/protocol.ts`, `src/api.ts`, `src/ui/shortcuts.ts` (Esc), `src/main.ts` and `src/ui/index.ts` (the probe, starting the panel); tests `tests/window/markets.test.mjs` (or a new `tests/window/charts.test.mjs` added to `test:window`) against `--source fake`, using the test route for slow and failing answers, at 1920x1080, 1366x768 and 1000 px wide, screenshots to `tests/artifacts/charts/`, and `tests/window/harness.mjs` where it needs to know the new file |

README and KNOWN-ISSUES are brought in line with this part, and so are the
line "Nothing of the markets is ever written to disk" at the start of
"Markets" and the table of "HTTP routes": they name this exception and the
new route.

**As built, the engine side (2 December 2026).** Built to the text above,
with these differences, each already written into it: the days kept are
1,861, not 1,841 (see "On disk and freshness"); a fetch still under way
after 45 seconds answers 503 only when nothing is held, else the held copy
marked `stale`; the dollar index shows the days seen only while no download
of the Fed's is kept; only the first 4 MB of the ECB's CSV is unpacked,
whatever size the ZIP declares; `--source none` answers empty credits. Also:
the ribbon's reading is compared with the kept points to 8 places (so that a
rate recalculated per dollar is not written again at every ask), and a page
handed over by the ribbon is not taken while a fetch of the same history
file is under way (that fetch brings the same page). Checked live once, in a
scratch data folder, with 9 requests in all: the five EIA pages (Brent 454
kB, WTI 471 kB, natural gas 340 kB, diesel 240 kB, jet fuel 419 kB, each
reaching back well before five years, with an `ETag` and `Last-Modified`),
the ECB's ZIP (644 kB; the day's rates of 2 December were already in it at
16:00 UTC) and the Fed's download (203 kB) each gave every range in full
(`state` `ok`; about 1,250 points for five years). Counted on the copies
of Brent's page, the ECB's file and the Fed's download, the checks refuse
no point at all; the four other EIA pages passed them (so fewer than 5 %
of their points were refused), the exact count was not taken. The ECB's ZIP and Brent's page each answered 304 to the
engine's own client when asked again "only if changed". The seven files came
to 301 kB. The stand-by (Frankfurter) was not asked live this time; its
answer's shape is the one recorded above.

**Changed on 8 December 2026: the dollar index's history from the H.10
page.** The Fed removes the Data Download Program's packages and addresses
on 31 March 2027 (see the `usd-index` row of "What each service offers"),
so the chart now reads the release's own page of the daily broad index
(`read_daily_page` in `fed.py`, `via` `fed-page`), asked "only if changed"
(`If-Modified-Since`). The address, the reader, the download cap (2 MB
unpacked: the page is 900 kB unpacked) and the validators changed; the
pacing (only when a chart asks, at most once a day, the same back-off), the
checks, the fallback to the days seen, the words and the host did not. No
key, no sign-up, no new host; FRED stays out. Read once from the real page
(one request, as `MAATS-research (desktop tracker)`; the copy was read in a
scratch folder and not kept): 5,245 figures (5,460 rows, 215 `ND`), none
refused by the checks, 1,271 kept for five years and a month. A file kept
from the download (`fed-ddp`) is still read and answered, and is replaced
at the page's first good answer.

**As built, the window side (2 December 2026).** Built to the text above
in `src/ui/marketchart.ts` (the panel and the SVG), `src/chartlogic.ts`
(with `chartlogic.test.ts`), `src/ui/ribbon.ts` (the button, Tab into the
card), `api.ts`, `protocol.ts`, `bus.ts`, `ui/shortcuts.ts`, `index.html`
and `styles.css`; tests in `tests/window/charts.test.mjs` (part of
`test:window`). Where the text left room, or where it had to give:

- **The dates along the bottom follow the days the line covers**, not the
  button pressed: a range shown in part (fake `jet`'s 3M is 39 days) gets
  Mondays, as 1M does, rather than two lone "1st and 15th" dates. Full
  ranges get exactly what the text says. The line runs from its first point
  to its last; the empty part of a range shown in part is not drawn (the
  note says from when the figures start).
- **The alert banner over the chart.** The banner (`z-index` 9) has always
  stood under the card (18) and the credits panel (16), so "above the card
  and below the banner" could not both hold. The chart is at 19, and while it
  is open the banner rises to 20, so a new alert is never hidden behind it.
- **The panel is opaque** (`--panel`), not 97 % like the card: no map label
  shows through the line.
- **The panel covers part of the pinned card**: its name and value at every
  size, and in a short window its Chart button too (seen at 600 and 560 px
  high, not at 700 or 768; the panel is above the card, as the text says).
  Esc, the cross and a press outside still close it, and Esc still gives
  the keyboard back to the button.
- **After review** (same day): the "since" day of the change never breaks
  inside the date (`white-space: nowrap`); gridlines at a step of 2 times a
  power of ten may sit half a step over (50, 70, 90) when that leaves less
  empty room (`valueTicks`); `dayTicks` can no longer loop forever when
  three New Years fall in a "months" span and only two dates fit.
- **The keyboard.** Left and Right move to the next day WITH a figure (a
  weekend has none); PageUp goes later and PageDown earlier, as on any
  slider. With the chart open, Tab from `#market-card-chart` goes on into
  the chart (it follows the card in the page) rather than to the next
  figure. Shift+Tab from the figure after a pinned one goes back to the
  pinned figure, as the page's order has it. When Esc puts a pinned card
  away while the keyboard is in it, the keyboard goes back to its figure.
- **Inside `#market-chart-status`** are `#market-chart-status-text` (the
  words) and `#market-chart-retry`. While loading and after an error, the
  summary shows dashes, so nothing jumps when the answer comes.
- **The summary's change** is two parts: the change in the ribbon's colours
  with arrow and sign, then "since 25 Nov 2025" in the dim type.
- **`api.getMarketHistory`** reads the engine's `{"error": ...}` sentence on
  a refusal and throws it as an `EngineSaid` (status and sentence), so that
  the chart can show the engine's own words. An answer that `cleanHistory`
  refuses (another figure's, no object at all) shows "The engine's answer
  could not be used."; one that takes over 60 seconds shows "The engine did
  not answer within a minute."; any other failure "The engine did not
  answer."; each with "Try again".
- **The window tests and the engine.** `charts.test.mjs` runs against the
  engine's own history answers (`--source fake`) and its test route for
  slow and failing answers; it first checks that the engine answers 409
  while the layer is off, and stops if it does not. (The stand-in series it
  carried while the two sides were built in parallel was removed when they
  were put together.) Only answers the engine never gives (markup, a link
  that is not https, points that are no points, another figure's answer)
  are staged, each made by spoiling one of the engine's own answers.

**Put together and tried live (2 December 2026).** The window's tests now
use the engine's own answers only (above). Tried for real in a scratch data
folder, with headless Edge against the live engine and only the Markets
layer on:

- All ten figures: each card's Chart button opened its chart, and every
  range of every figure was full (about 22 days for 1M, 63 to 67 for 3M,
  249 to 257 for 1Y, 1,248 to 1,282 for 5Y). The chart's last point, its
  readout and its credit (with the link) were the card's, for every figure,
  once the two fixes above were in (before them, the euro's chart said
  "0.9212" against the card's "0.9211").
- First opening, before the fixes: 0.35 to 2.9 seconds (one request each,
  2 seconds apart in the polite queue; the second, third and fourth
  exchange rates 41 to 48 ms, as the ECB's file was already held). After
  them, on a fresh start with the ECB's and the Fed's files on disk and the
  EIA pages handed over by the ribbon: 41 to 140 ms, and no request at all.
- Second opening in the same window: 24 to 39 ms, nothing asked of the
  engine. After reloading the page: 48 to 81 ms, nothing asked of any
  service. After restarting the engine on the same data folder: nothing
  asked of any service (the files are under a day old).
- Requests, first time, before the fixes: the ribbon's 7 (5 EIA pages, the
  ECB's 90-day file, the Fed's H.10 page) and the history's 7 (the 5 EIA
  pages again, the ECB's ZIP of 644 kB, the Fed's download of 203 kB),
  all as `MAATS/0.1 (desktop tracker)`. Each EIA page is about 11 kB on
  the wire (gzip). The second start, after the fixes: the ribbon's 7 and
  nothing else. The seven history files came to 301 kB.
- 1920x1080, 1366x768 and 1000x700: nothing of the panel cut, the panel
  inside the map, no sideways scrolling; the pointer and the keys (Home,
  End, arrows, PageUp) moved the crosshair and the readout; Esc gave the
  keyboard back to the Chart button. No policy violation, no page error,
  no request from the page to anywhere but the engine.
- The real window (`run.py --source fake` with a debugging port, 1586 by
  863 at 125 %): ships, planes, cameras ("zoom in"), weather, news, search,
  the ribbon and the credits panel worked; the chart opened and drew five
  years; no policy violation, no page error, nothing tried to open a tab.

## Races

The layer "races" (off at start, key R): a chequered flag on each track
with a motor race in the next 30 days, and a side form with the event's
sessions in the PC's own time and, where a series streams for free on its
own YouTube channel, a button that opens that channel. This section is the
contract the engine side and the window side are built against at the same
time; where it and an older table above disagree (routes, `layers`, the
forms of `POST /api/open`, the credits panel's groups), this section is
right and the older text is brought in line.

- **Nothing is contacted until the layer is switched on.** What the engine
  holds stays in its memory while the layer is off (so that off and on again
  asks nobody), but none of it is given out.
- **"Scheduled now", never "live".** No free service may be used to say a
  race is running. A session counts as on from its published start for its
  usual length (the table below). A red flag or a delay does not show.
  (7 December 2026: the race card may show standings where a series'
  timing may be read, see "Live race standings"; the "now" still comes
  from the published times.)
- **No key, no sign-up, no account.** The engine never asks YouTube
  anything (YouTube's terms forbid automated access); YouTube is reached
  only when the user clicks the Watch button, in the user's own browser.
- **The page fetches nothing itself.** `engine/policy.py` does not change;
  the window is never given an address. It plays no video.
- **Every time on the wire is Unix seconds (UTC).** The window writes them
  in the PC's own time zone; the engine never formats a time for the user.

### The series

| `series` | `tag` | `series_name` | How | `kind` | Free YouTube stream |
|---|---|---|---|---|---|
| `f1` | F1 | Formula 1 | automatic, folder `f1` | circuit | no |
| `f2` | F2 | FIA Formula 2 | automatic, folder `f2` | circuit | no |
| `f3` | F3 | FIA Formula 3 | automatic, folder `f3` | circuit | no |
| `f1-academy` | F1A | F1 Academy | automatic, folder `f1-academy` | circuit | no |
| `fe` | FE | Formula E | automatic, folder `fe` | circuit | practice only (`@FIAFormulaE`) |
| `indycar` | INDY | IndyCar | automatic, folder `indycar` | circuit | no |
| `motogp` | MotoGP | MotoGP | automatic, folder `motogp` | circuit | no |
| `gtwc-europe` | GT3 | GT World Challenge Europe | typed | circuit | races (`@GTWorld`) |
| `gtwc-america` | GT3 | GT World Challenge America | typed | circuit | races (`@GTWorld`) |
| `igtc` | GT3 | Intercontinental GT Challenge | typed | circuit | races (`@GTWorld`) |
| `gt4-europe` | GT4 | GT4 European Series | typed | circuit | races (`@GTWorld`) |
| `imsa` | IMSA | IMSA WeatherTech SportsCar Championship | typed | circuit | races (`@IMSA`), blocked in the USA |
| `wec` | WEC | FIA World Endurance Championship | typed | circuit | no |
| `nascar` | NASCAR | NASCAR Cup Series | typed | circuit | no |
| `wrc` | WRC | World Rally Championship | typed | rally | no |

The table is `SERIES` in `engine/races/base.py`. A rally's marker stands on
its service park town (`kind` "rally"); the stages around it are not drawn.

### The RACE (one series' event)

```
RACE = {"id": "r:sportstimes:f1-2026-23", "series": "f1", "tag": "F1", "series_name": "Formula 1",
        "kind": "circuit|rally", "name": "Abu Dhabi Grand Prix",
        "place": "Yas Marina" | null, "country": "United Arab Emirates" | null,
        "lat": 24.4821, "lon": 54.3482, "located": "source|circuit",
        "first_day": "2026-12-04", "last_day": "2026-12-06",
        "start": 1764840600.0, "end": 1765040400.0,
        "sessions": [{"name": "Race", "kind": "practice|qualifying|race",
                      "start": 1765026000.0, "minutes": 120}, ...],
        "status": "confirmed|provisional|tbc|cancelled",
        "state": "upcoming|weekend|now|done",
        "on_now": "Race" | null,
        "stream": {"channel": "GT World", "free": "races|practice", "open": true,
                   "blocked_in": "USA" | null, "site": "www.youtube.com"} | null,
        "timing": "live|result|none",
        "credit": "Calendar: f1calendar.com data (MIT licence)",
        "credit_link": "https://github.com/sportstimes/f1" | null,
        "source_id": "sportstimes", "read_at": 1764700000.0 | null,
        "checked": "2026-12-03" | null}
```

| Key | Meaning |
|---|---|
| `id` | `r:<source id>:<own id>`, matching `^r:[a-z0-9-]{1,24}:[a-z0-9-]{1,48}$`. Automatic: `<folder>-<year>-<round>` (`f1-academy-2026-3`); typed: the row's own `id`; made-up: `r:fake-races:<name>` |
| `series`, `tag`, `series_name` | from the table above |
| `kind` | `rally` for WRC (and any event placed on a circuit row of kind `rally-town`), `circuit` otherwise |
| `name` | the event's name, plain text, at most 80 characters. An F1 round whose `slug` ends in `grand-prix` gets " Grand Prix" after the file's name ("Abu Dhabi" becomes "Abu Dhabi Grand Prix"); every other name is the source's own |
| `place`, `country` | the track or town, and its country, where known: an automatic round gives its `location` and no country; a typed row and a corrected round give the circuit's name and country |
| `lat`, `lon` | where the flag stands. `located` says whether it came from the calendar itself (`source`) or from `circuits.json` (`circuit`). (AMENDED, 4 December 2026) Both null when an automatic round has no usable point and no circuit matches it (see "Reading a file"): such a race is in the list and the message like any other, with `located` `source`, and has no flag on the map |
| `first_day`, `last_day` | `YYYY-MM-DD`: a typed row's own days; for an automatic round the UTC days of its first and last session |
| `start`, `end` | Unix seconds. `start` is the first session's start, `end` the last session's end (start plus its minutes). A typed row without sessions counts from 00:00 UTC of `first_day` less 12 hours until 24:00 UTC of `last_day` plus 12 hours, because the track's time zone is not known |
| `sessions` | in time order, at most 15; empty for a typed row without `race_start`. `name` is ready to show ("Practice 1", "Sprint qualifying", "Race"), `minutes` its usual length (below) |
| `status` | `confirmed`; `provisional` (a typed row the series calls so); `tbc` (an automatic round marked `tbc`); `cancelled` (typed rows only) |
| `state` | worked out from the engine's clock for every answer and message (below) |
| `on_now` | the name of the session scheduled to be running now (the latest started when two overlap), or null |
| `stream` | present whenever the series' channel streams something free (`free` "races" or "practice"), so that the panel can say what will be there; null otherwise. `open` is true only while `state` is `weekend` or `now` and `status` is not `cancelled`: only then does `POST /api/open` open it. `blocked_in` names the main countries where the channel is known to be blocked, in plain words. It never holds an address |
| `credit`, `credit_link` | the source line, plain text, ready to show: automatic "Calendar: f1calendar.com data (MIT licence)" with `https://github.com/sportstimes/f1`; typed "Dates typed by Planeteer - MAATS from fiawec.com, checked 3 Dec 2026" (the host of the row's page and its checked day) with the row's page; made-up "Test races (made-up data)" with null |
| `timing` | (ADDED, 7 December 2026) what the race card can show of its standings: `live`, `result` or `none` (see "Live race standings") |
| `source_id` | the id of the status entry it comes from |
| `read_at` | when the automatic file it comes from was last answered by the service (200 or 304), Unix seconds; null for typed and made-up rows |
| `checked` | a typed row's checked day; null otherwise |

**The states**, from the engine's clock:

| `state` | When |
|---|---|
| `now` | a session is on: from its start until start plus its `minutes` |
| `weekend` | otherwise, from `start` less 72 hours until `end` |
| `upcoming` | from `start` less 30 days until `start` less 72 hours |
| `done` | from `end` until `end` plus 48 hours |

An event further away than 30 days, or finished more than 48 hours ago, is
not sent. A `cancelled` event is sent only while it would be `upcoming` or
`weekend`: never `now` (it is `weekend` then, with `on_now` null), never
`done`, and its stream is never open.

**The session words** (`session_words` in `engine/races/base.py`; the
lengths are the "scheduled now" rule and may be tuned):

| Name in the file | Shown as | Kind | Minutes |
|---|---|---|---|
| `fp1`, `fp2`, `fp3`, `practice`, `practice1`, ... | Practice 1, Practice 2, Practice 3, Practice, Practice 1, ... | practice | 60 |
| `qualifying`, `qualifying1`, `q1`, ... | Qualifying, Qualifying 1, ... | qualifying | 60; MotoGP's numbered ones 15 |
| `sprintQualifying` | Sprint qualifying | qualifying | 45 |
| `sprint` | Sprint | race | F1 45, F2 50, F3 45, MotoGP 30, others 45 |
| `gp` | Race | race | 120 |
| `feature` | Feature race | race | F2 75, F3 60, others 60 |
| `race`, `race1`, `race2` | Race, Race 1, Race 2 | race | F1A 40, FE 90, IndyCar 180, MotoGP 45, others 60 |
| `warmup` | Warm-up | practice | 15 |
| anything else (letters and digits, at most 31) | the name split into words, first letter capital ("shakedown" becomes "Shakedown") | practice | 60 |

A typed row's `race_start` is one session "Race" of kind `race`, `race_hours`
times 60 minutes long (2 hours when the row gives a start and no length).

### Routes

| Route | Meaning |
|---|---|
| `GET /api/races` | `{"on": bool, "rev": n, "races": [RACE, ...], "next": {"id", "name", "tag", "start", "first_day"} \| null}`: every race that is `upcoming`, `weekend`, `now` or `done`, ordered by `start`, then `id`, at most 200. `next` is the first event (not cancelled) that starts more than 30 days from now, for the map note, or null when none is known; its `first_day` is, for an event without session times (typed by hand), the event's first day as the series gives it (the note names that day, because such an event's `start` is 12 hours early), and null for an event with session times (the note names the day of `start` in the PC's own zone; an automatic calendar's days are UTC days). While the layer is off: `{"on": false, "rev": 0, "races": [], "next": null}` |
| `POST /api/layers` | the body may also hold `"races": bool`; the answer has all seven keys |
| `POST /api/open` | gains a sixth form, `{"race": "<id>"}`; the body must hold exactly one of `camera`, `photo`, `news`, `folder`, `link` and `race` (400 otherwise, the error naming the six forms). The ENGINE opens the stream address it builds for that race's series (below) in the PC's browser; 204. 404 when the id is unknown or malformed, the layer is off, or no stream is open for it at this moment (`stream` null or `open` false); 500 if the browser could not be started |
| `POST /api/test/races` | `--source fake` only (the route does not exist otherwise): `{"empty": true}` takes every race out of the list and keeps `next` (to test the map note); `{"empty": false}` brings them back. 409 while the layer is off, 400 for any other body. Answers `{"empty": bool}` |

`layers` becomes `{"ships", "planes", "cameras", "weather", "news",
"markets", "races"}`, all false at start. `LAYERS` in `protocol.py` and
`Layers` in `protocol.ts` gain `races` as the seventh name. There is no
setting for the races this round. The protocol version stays 1.

### Websocket message

```
{"t": "races", "rev": 4, "races": [RACE, ...], "next": {...} | null}
```

The whole list travels in the message (fewer than 60 small objects in
practice), so the window never needs the route to draw. It is sent to every
window when a race came, went or changed in any key (a new `state`,
`on_now` or `open` counts: the engine looks at the clock every 60 seconds),
at most once every 5 seconds (`RACES_PUSH_SECONDS`); after `status` (and
after `news` and `markets`) to a window that connects while the layer is
on; and once, at once, when the layer is switched on or off (switched off:
`{"t": "races", "rev": 0, "races": [], "next": null}`). `rev` grows by one
with every change and with every switching-on, so it is 1 or more whenever
the layer is on.

### Status entries

Kind `races`, the same keys as every entry. With `--source live`:

| `id` | `label` | `credit` | `link` | `credit_detail` |
|---|---|---|---|---|
| `sportstimes` | Race calendars (f1calendar.com) | f1calendar.com | `https://github.com/sportstimes/f1` | Race calendars: f1calendar.com data (github.com/sportstimes/f1), MIT licence, Copyright (c) 2021 Andrew Yates, Si Jobling, Andy Higgs. Published schedules, read once a day. |
| `races-typed` | Race calendar typed by Planeteer - MAATS | Series calendars | (empty) | Race dates typed by Planeteer - MAATS from each series' own published calendar; each event names its page and the day it was checked. |
| `youtube-races` | YouTube channels of the series | YouTube | `https://www.youtube.com/t/terms` | Streams open on YouTube, on each series' own channel. Planeteer - MAATS never asks YouTube anything. |
| `race-tracks` | Track outlines | f1-circuits, OpenStreetMap | `https://github.com/bacinger/f1-circuits` | see "Track outlines" below |
| `jolpica-f1` | F1 results (Jolpica F1 API) | Jolpica F1 API | `https://github.com/jolpica/jolpica-f1` | (ADDED, 7 December 2026) see "Live race standings" |

- `count`: the races from that source in the list at this moment (for
  `youtube-races`: the races whose `stream` is not null).
- `age`: the seconds since the source was last answered, rounded down to
  whole minutes; null for `races-typed`, `youtube-races` and before the
  first answer.
- `state`: `off` while the layer is off; `connecting` before the first
  file; `live` when every file is in hand; `stale` when the last round
  failed and an older file is in use (`detail`: "Using the calendars read
  on 2 Dec 2026; f1calendar.com: could not reach the service; trying again
  in 15 min"); `error` when the source holds nothing (the same line without
  "Using"). `races-typed` is `live` when its two files were read (rows that
  fail a check are left out and `detail` says how many) and `error` when a
  file cannot be read at all. `youtube-races` is `live` while the layer is
  on and the channel file read without fault, `error` otherwise.
- `detail` is one plain line, empty when there is nothing to say. A round of
  an automatic calendar that had to be left out is named there while the
  source is `live` ("Left out: motogp 2026 round 7 (no readable session)").

### How the engine gets the calendars (`engine/races/`)

```
engine/races/__init__.py        make_races(choice, news) -> the store with its sources, a fake, or none
engine/races/base.py            SERIES, session_words, the states, the RACE, RaceSource (what a source is)
engine/races/store.py           the races in memory, rev, the states from the clock, status, the message,
                                the stream address for the open route
engine/races/sportstimes.py     the automatic calendars: the f1calendar.com data on GitHub
engine/races/handlist.py        reads and checks calendar.json and circuits.json (never the network)
engine/races/streams.py         reads and checks youtube_channels.json; the one address rule
engine/races/fake.py            the made-up races of --source fake (and their made-up track shapes)
engine/races/tracks.py          the track outlines: f1-circuits, OpenStreetMap, kept in the data folder
                                (see "Track outlines" below)
engine/races/calendar.json      the typed list
engine/races/circuits.json      the circuits the typed list and the corrections need (positions: Wikidata, CC0)
engine/races/youtube_channels.json  the series' own YouTube channels
```

**The automatic calendars** (`sportstimes`):

- `https://raw.githubusercontent.com/sportstimes/f1/main/_db/<folder>/<year>.json`
  for the seven folders, for this year and next year (UTC): at most 14
  files. Host `raw.githubusercontent.com` and nothing else.
- Every request goes through the news's one polite queue (`news.fetcher`:
  one request at a time, 2 seconds apart, `engine.user_agent()`, no
  cookies), as the markets do: the store says `join()` when the layer comes
  on and `leave()` when it goes off. At most 256 kB a file.
- Each file at most once a day, "only if changed" (`If-None-Match`: GitHub's
  raw server sends an ETag, and a file that has not changed costs a 304). A
  404 for a file never read is normal (next year's file is missing until it
  is published): noted, not a fault, asked again the next day. A 404 for a
  file read before (one in use) is a failure: its kept copy stays in use,
  the status says `stale` ("the f1-2026 calendar is no longer found (HTTP
  404)"), and it is asked again after the back-off. A failure, a 429 or a 503 backs the
  source off by doubling, from 15 minutes up to 6 hours; the round ends at
  the first 429, 503 or server that cannot be reached; any other trouble
  with one file costs that file only. The pacing belongs to the source:
  switching the layer off and on brings no request forward.
- **Kept in the data folder, so that a start asks nobody:**
  `<data folder>\races\calendars\<folder>-<year>.json` (the file as
  fetched, written only after it was read without fault) and
  `<data folder>\races\fetched.json`
  (`{"version": 1, "files": {"f1-2026": {"etag": "...", "at": 1764800000.0, "missing": false}}}`).
  Both are written beside the old file and swapped in (`.tmp`, then
  `os.replace`). When the layer comes on, files answered less than a day
  ago are read from there and nobody is asked. A kept file or a
  `fetched.json` that cannot be read is ignored (the file is then asked
  again; a file nested too deeply to read counts as one that cannot be
  read). Nothing of it is ever in the repository. A file the service
  answers 404 for is kept while it was read before (see above).
- **Reading a file** (everything a service sends is untrusted): the body is
  `{"races": [ROUND, ...]}`. Each round needs a `name` (plain text: markup
  and control characters removed, at most 80 characters), `latitude` and
  `longitude` (numbers, or text holding a plain decimal number, as MotoGP
  writes them; within -90..90 and -180..180), `round` (1 to 40, once per
  file) and `sessions` (a map of name to a UTC time
  `YYYY-MM-DDTHH:MM:SSZ`). Optional: `location`, `tbc` (true makes the status
  `tbc`), `slug`. A session time that cannot be read costs that session; a
  round with no readable session, or no position, costs that round, and the
  status `detail` names it. More than 40 rounds or 15 sessions a round: the
  rest is dropped. A session more than 10 days from its round's middle
  session (the middle one in time order; the lower of the two middle ones
  for an even number) costs that session, and `detail` names it ("f1 2026
  round 1 Practice 1 on 2026-01-04 (too far from the other sessions)"), so
  that one typed date cannot keep a round "weekend" for months; when that
  leaves half the round or less, the round is left out ("(its sessions are
  too far apart)"). (The Indianapolis 500's first practice is about 8 days
  from its middle session.) A file that is not this shape costs that file.
  (AMENDED, 4 December 2026, for the position: the files give some rounds
  the point 0, 0, in the sea off West Africa: every IndyCar 2026 round, F2
  Miami and Montreal. A point of exactly 0, 0, a missing one and one that
  cannot be read or is out of range are all NO point, and no longer cost
  the round. Such a round is placed on its circuit when exactly one circuit
  of `circuits.json` of kind `track` matches its name or `location`: the
  circuit's name less its general words (circuit, street, course,
  international, raceway, speedway, superspeedway, motor, motorsports,
  park, autodromo, of, the, de, la; a part in brackets is a second name)
  stands as whole words, in order, in the round's name or location ("Acura
  Grand Prix of Long Beach" on "Long Beach Street Circuit"; "110th Running
  of the Indianapolis 500" on "Indianapolis Motor Speedway"); it then takes
  the circuit's point, name and country, `located` `circuit`. Two circuits
  matching, or none: the round keeps no point (`lat` and `lon` null). A
  `fix` row still comes first. The window draws no flag for a race without
  a point and keeps it everywhere else. The engine's log says so in ONE
  line per calendar file, once the circuits are known: "race calendar
  f1calendar indycar 2026: 14 rounds without a place are listed but not on
  the map" (4 December 2026; it was one line per round).)
- **Position corrections.** A circuit row may hold `"fix": [["fe",
  "London"]]`: that series' rounds of that name (as the file writes it,
  without regard to case) stand on the circuit's point, with its name and
  country, and `located` is `circuit`. Nothing is matched by name
  otherwise.

**The typed list** (`races-typed`): never the network. `calendar.json` and
`circuits.json` are read from the package when the layer comes on, and again
when either file changed on disk.

```
calendar.json = {"version": 1, "events": [
  {"id": "wec-2027-le-mans", "series": "wec", "name": "24 Hours of Le Mans",
   "circuit": "le-mans", "first_day": "2027-06-12", "last_day": "2027-06-13",
   "status": "confirmed|provisional|cancelled",
   "race_start": "2027-06-12T14:00:00Z" | null, "race_hours": 24 | null,
   "source": "https://www.fiawec.com/...", "checked": "2026-12-03"}, ...]}
circuits.json = {"version": 1, "circuits": [
  {"id": "le-mans", "name": "Circuit de la Sarthe", "country": "France",
   "lat": 47.95, "lon": 0.224, "wikidata": "Q1036" | null, "kind": "track|rally-town",
   "fix": [["fe", "London"], ...],              ("fix" optional)
   "outline": {"wec": "none", "motogp": 4.185, "nascar": {"oval": 4.023}, "*": ...}}, ...]}
                                                ("outline" optional: see "Track outlines", "Layout rules")
```

A row is left out (one line in the log, never the whole file) unless: `id`
matches `^[a-z0-9-]{1,48}$` and appears once; `series` is one of the typed
series; `name` is plain text of 1 to 80 characters; `circuit` is in
`circuits.json`; the days are real dates, `last_day` on or after
`first_day` and at most 16 days later; `status` is one of the three;
`race_start`, when given, is a UTC time on the days or one day either side;
`race_hours`, when given, is 0.5 to 30; `source` is `https://` and passes
`engine/cameras/links.py`; `checked` is a real date. A circuit row is left
out unless its `id` matches `^[a-z0-9-]{1,48}$` once, `name` (1 to 80) and
`country` (1 to 60) are plain text, `lat`/`lon` are numbers in range,
`wikidata` matches `^Q[0-9]{1,10}$` or is null, `kind` is `track` or
`rally-town`, and every `fix` names an automatic series and a name.

**The streams** (`youtube_channels.json`):

```
{"version": 1, "channels": [
  {"id": "gt-world", "name": "GT World", "handle": "GTWorld", "channel_id": "UC-yHapH6mW1ceZ_5PDUf1_g",
   "free_live": "races|practice|no", "blocked_in": "USA" | null,
   "series": ["gtwc-europe", "gtwc-america", "igtc", "gt4-europe"],
   "source": "https://...", "checked": "2026-12-03"}, ...]}
```

Each handle and channel id comes from a link on the series' own website,
and the file records that page. A series appears under one channel at most.
BTCC, the NLS and the Nürburgring 24 Hours are listed with no series (their
series are not in this round). **The one address rule**, checked when the
file is read and again just before anything is opened: the address is
built by the engine as `https://www.youtube.com/@<handle>/live`, the handle
matching `^[A-Za-z0-9._-]{3,30}$`, or, without a handle,
`https://www.youtube.com/channel/<UC and 22 letters, digits, - or _>/live`;
nothing else is ever opened. YouTube's own `/live` page shows the stream
that is on, or the channel's page when none is.

**Logs** name the file and the reason, never the user's folder path.

### `--source fake` and `--source none`

`none`: the layer can be switched on and nothing happens: no status entry,
`on` true, `rev` 1, no races, `next` null.

`fake`: nobody is contacted. One status entry, kind `races`, id
`fake-races`, label "Test races", state `live` while the layer is on,
`count` the races in the list, credits empty (so the "Test data" badge
shows). The races are made-up events at made-up circuits; every time is
counted from the moment the engine started, so the states hold for at least
60 minutes of a test run. The series are real ids (so tags and the stream
rules are the real ones, from the real `youtube_channels.json`), every
`credit` "Test races (made-up data)", `credit_link`, `read_at` and
`checked` null.

| own id | `series` | `name` | `place` (made up) | lat, lon | `state` and what it tests |
|---|---|---|---|---|---|
| `now-gp` | f1 | Test Grand Prix One | Testring Nord | 52.0, 9.0 | `now`: Race started 20 min ago, 120 min long; Practice 1, Practice 2, Practice 3 and Qualifying before it |
| `now-f2` | f2 | Test Feature Race One | Testring Nord | 52.0, 9.0 | `weekend` on the same circuit and weekend (its Feature race is in 2 hours): one marker "F1 · F2" |
| `weekend-gt` | gtwc-europe | Test GT Weekend | Prova Circuit | 44.0, 11.0 | `weekend`, first session in 5 hours; stream offered and open (GT World) |
| `weekend-imsa` | imsa | Test 24 Hours | Sunshine Speedway | 29.0, -81.0 | `weekend`: a typed row with its race in 30 hours, 24 hours long; stream open, `blocked_in` "USA" |
| `upcoming-nascar` | nascar | Test 400 | Oval of Nowhere | 35.0, -97.0 | `upcoming` in 10 days, days only, no stream |
| `upcoming-wrc` | wrc | Rally of Testland | Testville | 62.0, 25.7 | `upcoming` in 14 days, `kind` rally, days only |
| `done-fe` | fe | Test E-Prix | Harbour Street Circuit | -33.9, 151.2 | `done`, ended a day ago; practice stream present with `open` false |
| `upcoming-cancel` | wec | Test 6 Hours | Lakeside Park | 46.5, 7.5 | `upcoming` in 20 days, `cancelled` |
| `dateline` | motogp | Test Island GP | Dateline Ring | -17.7, 179.9 | `upcoming` in 6 days, near the 180 degree line, `provisional` |

`country` is "Testland" for every made-up race. `next` is `{"id":
"r:fake-races:season-opener", "name": "Test Season Opener", "tag": "F1",
"start": <45 days after the engine started>, "first_day": null}` (it has a session time). `POST /api/open {"race":
...}` with `fake` opens nothing at all (no browser is started, the address
is only noted inside the engine for the tests): 204 for `weekend-gt` and
`weekend-imsa`, 404 for the others.

### The window

Files: `src/raceslogic.ts` (all the reckoning, no page; tested by
`src/raceslogic.test.ts` in two time zones), `src/races.ts` (the markers),
`src/ui/racepanel.ts` (the race form and the map note), plus small parts of
`net.ts`, `api.ts`, `bus.ts`, `protocol.ts`, `ui/layers.ts`,
`ui/shortcuts.ts`, `ui/hovercard.ts`, `ui/details.ts`, `ui/newstabs.ts`,
`ui/bottomstrip.ts`, `creditlogic.ts` and `main.ts`.

- **What arrives is checked once more** (`cleanRaces`): the id pattern,
  finite numbers in range, known `state`, `status` and session kinds, real
  days, at most 200 races and 15 sessions each, each id once, plain text cut
  to length with control characters removed, `credit_link` only when it is
  https. A cancelled race is never `now` and its stream never open, whatever
  was sent. `stream` keeps only `channel`, `free`, `open`, `blocked_in` and
  `site`: an address sent by mistake is dropped. Every word is put on the
  page with `textContent` only.
- **The switch.** A seventh button in `#toolbar-left`, directly under
  Markets: `.tool[data-layer="races"]`, `#i-races` (a chequered flag on its
  pole), "Races", key R (`data-keys`, `aria-keyshortcuts`), tip "Show or hide
  motor races around the world: F1, GT, NASCAR, rally and more". Under its
  name: "off"; "loading" while there is no race yet and a races source is
  `connecting`; "1 now" (2 now, ...) while sessions are scheduled now; else
  how many races are held ("9"). `#start-hint` names Races and R. At 768 px
  high the seven switches and "4 more later" still fit without scrolling.
- **The markers** (`src/races.ts`, an `Underlay` of the fleet's overlay,
  added FIRST, so the lowest of all: under the news circles AND under the
  cameras, the ships and the planes, each of which wins the pointer over a
  race marker). One marker per track and weekend (`spotsOf`: races within
  1 km whose days overlap; across the 180 degree line too), at every zoom:
  a picture painted once into a canvas (a dark disc with a light rim, a
  white pole and a four by three black and white chequered cloth; nothing
  fetched), 24 px, and under it the tag in bold 11 px letters with the
  map's halo ("F1", "F1 · F2", with more than three series "F1 +3"; " · NOW"
  added in green while a session is scheduled now). The marker lists its
  races "now" first, then weekend, upcoming, done, then by start; it shows
  the most pressing state.

  | `state` | Look |
  |---|---|
  | `upcoming` | flag at 55 % (`looksOf`), tag a little faded, no ring |
  | `weekend` | full flag, one still white ring on a dark edge (reads on the light maps) |
  | `now` | full flag, a green ring (`--racing`, #2ed660; deeper on the light and neon maps) that grows and fades every 2 s, over a still green ring; at most 20 moving. With `prefers-reduced-motion: reduce`: two still green rings, nothing moves |
  | `done` | flag at 45 %, a small tick on its own disc at its lower right, no ring |

  The marker whose races are open in the form gets a white rim drawn above
  the ships (`races-chosen`), so that it can be found. Nothing is worked out
  per frame: the markers are gathered again only when the races change.
- **Hover** (`race:hover`, the shared `#hover-card`, no request): the
  event's name; the tag and the place; "When" with the state in words in
  the PC's own time ("Scheduled now: Race, started 14:00", "Next:
  Qualifying, Sat 5 Dec 18:00", "In 12 days, Sat 19 Dec", "Finished Sun 6
  Dec", "Race weekend: Fri 4 to Sun 6 Dec" for a typed event without times,
  "Cancelled. It was to start ..."); for a shared marker one more line per
  series (its tag, its event's name and its state). Never the word "live".
- **The race form** (`race:select`, `#details[data-form="race"]`; a click
  on a marker; nothing is tracked; the map moves only to show the track's
  outline, letting the camera go as "Show on map" does: see "Track
  outlines" below; it
  takes the panel from a camera on show and gives it up to one; Esc closes
  it at the camera's step; it closes itself when the layer goes off or every
  race of it has left the list):

  | Element | What |
  |---|---|
  | `#race-title`, `#race-kind` | the first race's place (or name); the tags and the country |
  | `#race-notice` | "Opened in your browser." (6 s), "No stream is offered for this race just now." (404), "The stream could not be opened." |
  | `#race-list` | one `section.race[data-race=id][data-state][data-status]` per race of the marker, "now" first |
  | `.race-series`, `.race-tag` | the tag, boxed, and the series' full name |
  | `.race-name` | the event's name (struck through, `<s>`, when cancelled) |
  | `.race-badge[data-status]` | "Provisional", "To be confirmed", "Cancelled"; none when confirmed |
  | `.race-when[data-state]` | the state in words, as on the hover card (green while now) |
  | `.race-where`, `.race-rally` | "Prova Circuit, Testland"; for a rally "A rally: the stages are spread over the roads around this town." |
  | `.race-days` | the days ("Fri 4 to Sun 6 Dec", `eventDaysWords`). For an event whose days were worked out from its session times (`first_day` and `last_day` are the UTC days of its first and last session: the automatic calendars), the days of those two sessions in the PC's own zone, so that they agree with the rows below; otherwise (typed by hand) the days as the series gives them, never moved into another zone. The hover's "Race weekend: ..." line follows the same rule |
  | `.race-sessions li[data-when="past|now|later"]` | `.session-day` ("Sun 6 Dec"), `.session-time` ("17:00", 24 hours), `.session-name`; past rows dimmed, the row on now marked "now" in green. The PC's own time zone (`Intl.DateTimeFormat` with no `timeZone`) |
  | `.race-zone` | "Times in your time zone (Europe/Helsinki)", naming the PC's zone |
  | `.race-notimes` | instead of the list, for a typed event without times: "Session times are not known to Planeteer - MAATS: see the series' own site." |
  | `.race-watch` | only when `stream` is not null: `button[data-act="watch"]` "Watch on YouTube" ("Watch practice on YouTube" for `free` "practice"), enabled only while `stream.open` (else `disabled`, with `.race-wait` "The button works on the race weekend"); `.race-watch-note` "Free stream on the series' YouTube channel (GT World). May be blocked in some countries (here: USA). If nothing is live, the channel page opens." A click sends `POST /api/open {"race": id}` and nothing else |
  | `.race-source` | `credit` (a link when `credit_link` is https), then "Checked 3 Dec 2026" when `checked` is set and the credit does not say it already, then "Last read 2 hours ago" when `read_at` is set |

  The form is looked at again every 30 seconds and with every `races`
  message, and built again only when what it says changed (the keyboard
  stays on its Watch button).
- **The map note** (`#races-note`, over the bottom left corner of the map,
  `role="status"`): only while the layer is on, the engine has answered
  (`rev` > 0) and no race is in the list: "No race in the next 30 days.
  Next: Test Season Opener (F1), Sat 17 Jan" (`next.first_day`, the day as
  the series gives it, for an event without session times; otherwise the
  PC's own day of `start`),
  or "No race calendar has been read yet" when `next` is null.
- **`window.__maats.races`**: `races()` (the races held, checked), `spots()`
  (the markers: `key`, `ids`, `state`, `tag`, `label`, `opacity`, `ring`,
  `tick`, `lat`, `lon` and `x`, `y` on the page), `moving()` (green rings
  moving now; 0 with reduced motion), `stillGreen()` (markers with the still
  double ring under reduced motion), `note()` (the map note's words or
  null).
- **Tests**: `src/raceslogic.test.ts` (checking with hostile input, markers,
  the 180 degree line, tags, looks, the words in `Europe/Helsinki` and
  `America/Los_Angeles`) and `tests/window/races.test.mjs` (Edge in the
  `Asia/Tokyo` zone; screenshots to `tests/artifacts/races/`). The engine
  answers everything in it itself (the layer, `/api/races`, the `races`
  message, the `fake-races` entry, the made-up races of the table above and
  the empty route); every expected time is read from the races the engine
  sent. Only `POST /api/open` is answered inside the test, as in every
  window test, so that no tab can open on the PC.
- **Low windows.** Below 700 px high each switch of `#toolbar-left` puts
  its sign beside its name, the value under both, so that the seven
  switches and "4 more later" fit down to 1000 x 560 without scrolling.

- **Credits panel**: a group `section.credits-group[data-group="races"]`,
  heading "Races", after Markets, while the layer is on: each races status
  entry that is not `off` and has a `credit`, its `credit_detail`, linked to
  its `link`; for the made-up races the usual "Test data: made up by
  Planeteer - MAATS, from nobody." The MIT notice of the calendar data is
  word for word in `sportstimes`' `credit_detail`. Since 7 December 2026
  also `jolpica-f1`'s line, naming the CC BY-NC-SA 4.0 licence of the F1
  results, with "Licence: CC BY-NC-SA 4.0" linked to the licence's page (see
  "Live race standings").
- **The bottom strip**: one "Races" light (`li[data-source="races"]`), its
  state word "answering", not "live"; its tooltip says "Race times are
  published schedules. Standings show only where a series' timing may be
  shown." (AMENDED, 7 December 2026: it said "Nothing here is a live timing
  feed." until the race standings; see "Live race standings".)

### Joined and tried (3 December 2026)

- `calendar.json` and `circuits.json` hold the typed 2027 seasons: 101
  events on 69 tracks and rally towns, each row with its page and checked
  day, every row's circuit present; `tests/engine/test_races.py` checks the
  real files.
- `next` gained `first_day` (see "Routes"): the map note and the hover card
  name a typed event's day as the series gives it, not the day of its
  widened `start`. After review, `first_day` is sent only for an event
  without session times (null otherwise), and an automatic event's days
  in the form are the PC's own days of its sessions (`.race-days`).
- After review, the automatic calendars' reader leaves out a session more
  than 10 days from its round's middle session, keeps using a file read
  before when the service answers 404 for it (`stale`), and treats a file
  nested too deeply to read as one that cannot be read.
- A marker's joined tag lists its series in the order of the series table
  ("F1 · F2"), each tag once.
- `tests/window/races.test.mjs` answers nothing in the engine's place; only
  `POST /api/open` is answered inside it.
- Tried live once (14 calendar files from `raw.githubusercontent.com`, Races
  only): see docs/KNOWN-ISSUES.md, "Races: joined".

### Track outlines (4 December 2026)

The owner asked: "Will it be possible to outline and show the racing track
on the map when clicking on the checkered flag icon for a race?" Decided
(on the owner's standing "go with your recommendations"):

- **A click on a race flag** opens the race form as before AND asks the
  engine for that race's track. When a shape is found, the map flies to the
  track at the zoom that fits the whole outline (11 to 15; about 13 to 15
  for a usual circuit) and draws it as a clear line, with a small chequered
  start/finish mark where the data gives one. The outline stays while the
  race form is open; Esc, the form's Close button, another flag, a ship, a
  plane or a camera chosen, and the layer switched off take it away (as a
  place on show goes). It works while something is tracked: the camera lets
  go (keeping its zoom), and the "Center on" button brings it back, as the
  news's "Show on map" does.
- **No shape:** the map does not move, and the form says so in one line
  ("No track outline available."). A rally never has one: "No track
  outline: a rally runs on many road stages around its base town." Nothing
  else changes.
- **Nothing is contacted while the Races layer is off.** The only download
  that is not asked for by a click is the one small file of Formula 1
  track shapes, once, when the layer is first switched on. An OpenStreetMap
  question is asked only for a track whose flag is clicked, once.

**Where the shapes come from**, in this order:

0. **The layout rules of `circuits.json`** (below): where a series races
   another layout than the one the steps below would give (NASCAR on an
   oval with a road course inside it, the 24 Hours of Le Mans), the rule
   says which, or that there is none to be had.
1. **f1-circuits** (github.com/bacinger/f1-circuits, MIT licence, Copyright
   (c) Tomislav Bacinger; unofficial, not approved or endorsed by Formula
   One Licensing B.V.): `f1-circuits.geojson` (about 116 kB, 40 tracks, each
   one LineString with `id` such as `gb-1948`, `Name`, `Location`) and its
   `LICENSE.md`, both from the commit
   `fda4a2f74728fa033c81ba8d3b628966a4a095d2` (23 Nov 2026), pinned:
   `https://raw.githubusercontent.com/bacinger/f1-circuits/<commit>/f1-circuits.geojson`
   and `.../<commit>/LICENSE.md`. Downloaded ONCE: when the Races layer is
   switched on and the file is not in the data folder yet (or, failing
   that, at the next flag click, at most once every 30 minutes). A pinned
   file never changes, so it is never asked again; a new pin in a later
   version downloads the new one once.
2. **OpenStreetMap**, through the public Overpass server
   (`https://overpass-api.de/api/interpreter`), only for a track that
   f1-circuits does not hold, only when its flag is clicked, and only once
   per track: the answer is kept (below) and a "nothing there" is kept
   too. ODbL: "© OpenStreetMap contributors". Never in the repository.
   Not asked for a Formula E round (`TOWN_SERIES`) whose point came from its
   calendar (`located` "source"): that file puts its rounds on the town, and
   a question there finds nothing (`none` at once). A Formula E round placed
   by `circuits.json` (`located` "circuit") is asked as any other.
3. **A rally** (`kind` "rally"): nothing is asked.

**Layout rules** (`circuits.json`, a circuit row's optional `outline`, read
by `engine/races/tracks.py` once, when the first outline is asked for). A
race stands under a circuit's rules when it is within 1.5 km of the
circuit's point (`RULE_KM`); its series' own rule applies, else the rule
`"*"` (any other series), else none:

| Rule | Meaning |
|---|---|
| `"none"` | the layout this series races is not to be had: `none`, and nobody is asked (the 24 Hours of Le Mans: the Circuit de la Sarthe is mostly public road, 13.6 km, and OpenStreetMap only holds the Bugatti circuit inside it; the 24 Hours of the Nürburgring: the Nordschleife reaches far beyond the 3 km question) |
| a number, 0.3 to 30 | a road course of that length in km: f1-circuits is not used; of OpenStreetMap's closed loops within 12 % of it (`LOOP_TOLERANCE`), the one nearest that length. None that near: `none` |
| `{"oval": km}` | an oval of that length: f1-circuits is not used; of the closed loops within 12 % of it, the one that encloses the most (the outer ring, without the chicanes and the infield road course). None that near: `none` |

The lengths are the series' published ones. In this version: NASCAR on
every oval of its typed calendar (`{"oval": ...}`), on its road layouts at
COTA (3.862), Watkins Glen (3.943) and Sonoma (3.203); IMSA on Daytona's
road course (5.729); GT World Challenge America at Sonoma (4.056); MotoGP at
Le Mans (the Bugatti circuit, 4.185), every other series there `"none"`;
the Intercontinental GT Challenge (the 24 Hours) at the Nürburgring `"none"`.
A value that cannot be read is left out with one line in the log; the
circuit row itself is unaffected.

**The data folder:**

```
<data folder>\races\tracks\f1-circuits.geojson   the f1-circuits file as downloaded, read without fault
<data folder>\races\tracks\LICENSE.md            its MIT licence, kept beside it
<data folder>\races\tracks\fetched.json          {"version": 1, "f1": {"commit": "fda4a2f...", "at": 1764800000.0}}
<data folder>\races\tracks\osm\<lat>_<lon>.json   one per track asked, <lat>_<lon> the point asked
                                                  with 3 decimals ("29.186_-81.071"):
    {"version": 2, "at": 1764800000.0, "lat": 29.186, "lon": -81.071, "found": true,
     "ways": [[[[lon, lat], ...], pit lane true|false], ...]}
```

What is kept of an Overpass answer is its ways, checked and cut down as
below, not a loop: the loop is picked at each click by the race's layout
rule (and kept in memory), so that NASCAR's oval and the Rolex 24's road
course at Daytona come from the one question. A file of another version
(the first kind held the loop itself) is not read: the track is asked again
at the next click.

Each is written beside the old file and swapped in (`.tmp`, then
`os.replace`). A file that cannot be read is ignored (f1-circuits is then
downloaded again; an OpenStreetMap file is asked again at the next click).
An OpenStreetMap file is used for any race within 1 km of its point, and
for 180 days; after that the next click asks once more. `fetched.json` with
another commit than the one pinned means the file is downloaded again.

**Matching a race to an f1-circuits track** (`match_f1`):

1. The track whose line passes nearest the race's point (the distance to
   its nearest point), if that is at most 3 km (`MATCH_KM`). When two
   tracks are that close, the one whose `Name` or `Location` appears in the
   race's place or name wins, else the nearer.
2. Only for the series of the Formula 1 weekend (F1, F2, F3, F1 Academy:
   `F1_WEEKEND`), failing 1: a track within 50 km (`NAME_KM`) whose `Name`
   or `Location` appears, as whole words, in the race's place or name
   (accents and case ignored: "Sao Paulo" is "São Paulo"). Measured on the
   real 2026 files (4 December 2026): f1calendar.com puts four of those
   rounds on the town rather than the track (Abu Dhabi 26 km from Yas
   Marina, Madrid 9 km, Las Vegas and Shanghai 5 km); with the names every
   F1, F2, F3 and F1 Academy round with a real point finds its track.
3. Never by name for the other series: Formula E races in the same towns on
   other tracks (São Paulo, Miami, Jeddah), so a name would give it a wrong
   outline. A race of another series that lies within 3 km of an F1 track
   (MotoGP at Austin, GT3 at Spa, Formula E at Monaco) gets the Formula 1
   layout, and the form says so, unless a layout rule says otherwise
   (NASCAR's oval at Indianapolis and its shorter layouts at COTA and
   Watkins Glen, the 24 Hours of the Nürburgring); otherwise OpenStreetMap
   is asked.

Typed rows (`circuits.json`) carry Wikidata's point for the track (about
300 m off at worst), so they need no name.

**The Overpass question** (one GET, `?data=` the text below, through the
news's one polite queue like every other request, with
`engine.user_agent(with_address=True)`: the project's address, as the
Overpass policy asks):

```
[out:json][timeout:25];
(
  way["highway"="raceway"](around:3000,<lat>,<lon>);
  way["leisure"="track"]["sport"="motor"](around:3000,<lat>,<lon>);
);
out geom;
```

- At most ONE Overpass question at a time, never two within 10 seconds
  (`OVERPASS_GAP`), never repeated in a loop: a failed question (no answer,
  an HTTP error, a 429 or 504, or the server's own "runtime error" remark)
  is not asked again for that track for 30 minutes (`RETRY_SECONDS`), and
  is never asked again by itself: only a later click asks. Two clicks on the
  same track while its question is under way share the one question.
- **"Slow down" holds back every track.** After a 429 or 503 (the Overpass
  policy's "this address asks too much"), no Overpass question at all goes
  out for 5 minutes (`BUSY_SECONDS`) or the server's `Retry-After` when
  longer (15 minutes when it gives none, at most 6 hours); a click meanwhile
  is answered `failed`, and a question already waiting its turn is not sent.
- An answer that cannot be worked out for any other reason counts as a
  failed question (held back 30 minutes), never as a crash.
- At most 2 MB an answer, at most 2,000 ways, 5,000 points a way, 20,000
  points in all; a way with a point out of range is skipped.
- **The main track: the longest closed loop.** The ways are joined where
  they share a point; the pieces between junctions are put together into
  every loop the junctions allow (with a limit on the search: 200,000 steps,
  `LOOP_STEPS_MOST`; the search keeps its own list of where it is, so no
  answer is too branched for it), and the longest loop is the main track,
  unless a layout rule (above) asks for another. A way whose name, `raceway` or `service`
  says "pit" is never part of the main track. Everything else found is drawn
  thinner (`extra`: other layouts, pit lanes, run-off roads). When no loop
  can be made (a drag strip, a hill climb), there is no main track and the
  pieces alone are drawn. When nothing is found at all: "no outline".
- OpenStreetMap has no common tag for the start/finish line: an outline from
  it has no start mark.
- A race at the point 0, 0 (some calendar files write that for a round
  whose place they do not give) is answered `none` without asking anybody.

#### The route

| Route | Meaning |
|---|---|
| `GET /api/races/<id>/track` | the track of the race with that id (TRACK below). It may take a while the first time (the f1-circuits file, or the one Overpass question): the engine waits up to 75 seconds and then answers `failed`, but the question goes on and its answer is kept for the next click. 404 when the id is malformed or not in the list, or the layer is off. Nothing is asked of anybody for a rally, nor for a track already kept |

```
TRACK = {"id": "r:sportstimes:f1-2026-23",
         "state": "found|none|rally|failed",
         "source": "f1-circuits|osm|test" | null,      (null unless found)
         "name": "Yas Marina Circuit" | null,            (f1-circuits' own name; null for OpenStreetMap)
         "main": [[lon, lat], ...] | null,               (the track: a closed loop where the data gives one)
         "extra": [[[lon, lat], ...], ...],               (other pieces, drawn thinner; OpenStreetMap only)
         "start": [lon, lat] | null,                     (the start/finish: f1-circuits' first point)
         "bbox": [west, south, east, north] | null}      (what the map flies to, below)
```

`bbox` is the main line's box, widened only by the points of the other
pieces within 2 km of it (`EXTRA_FIT_KM`): a long raceway passing by (a hill
climb, a tagged road) is drawn but not fitted, so the track stays large and
in the middle. With no main line, it is every piece's box. The window works
out the same box again from what it was sent (`fitBox`, tracklogic.ts).

`found`: `main` or `extra` holds at least one line of two points or more.
Coordinates have at most 6 decimals, longitudes -180..180 as the data gives
them (a track across the 180 degree line is put together by the window).

#### Status entry

One more entry of kind `races`, with `--source live` only:

| `id` | `label` | `credit` | `link` | `credit_detail` |
|---|---|---|---|---|
| `race-tracks` | Track outlines | f1-circuits, OpenStreetMap | `https://github.com/bacinger/f1-circuits` | Track outlines of the Formula 1 circuits: f1-circuits (github.com/bacinger/f1-circuits), MIT licence, Copyright (c) 2019-2025 Tomislav Bacinger (the full licence is kept beside the downloaded file, in the data folder's races\tracks\LICENSE.md); unofficial, not approved or endorsed by Formula One Licensing B.V. Other track outlines: © OpenStreetMap contributors, ODbL (openstreetmap.org/copyright), asked once per track when its flag is first clicked. |

The credit carries the MIT copyright line; the licence's full text (the
permission notice) is the `LICENSE.md` kept beside the copy downloaded.

`state`: `off` while the layer is off; `connecting` while the f1-circuits
file is on its way the first time; `live` when it is in hand; `error` when
it could not be downloaded and none is kept (`detail` says why and that it
is asked again at the next flag click). `count`: the f1-circuits tracks
held, plus the OpenStreetMap tracks with a shape found or read since the
engine started; `age` null. The
credits panel shows it in the Races group like the other entries.

#### `--source fake`

Nobody is contacted; no status entry is added (the "Test races" entry
covers it, so the "Test data" line shows). The made-up races have made-up
shapes, `source` "test":

| own id | TRACK |
|---|---|
| `now-gp`, `now-f2` | `found`: one closed loop of about 4 km round Testring Nord, with `start` (its first point), no `extra`, `name` "Testring Nord" |
| `weekend-gt` | `found`: a closed loop round Prova Circuit and two `extra` pieces (a "pit lane" beside it and a short cut), no `start` |
| `dateline` | `found`: a closed loop that crosses the 180 degree line (longitudes from 179.97 to -179.99) |
| `upcoming-wrc` | `rally` |
| the others | `none` |

#### The window

Files: `src/tracklogic.ts` (checking the answer, the words, putting a path
across the 180 degree line together, the box to fit; tested by
`src/tracklogic.test.ts`), `src/tracks.ts` (the outline on the map and the
flight), small parts of `api.ts` (`getRaceTrack`), `bus.ts` (`race:track`),
`ui/racepanel.ts` (the line in the form), `main.ts`, `index.html`,
`styles.css`.

- **When.** A non-null `race:select` asks `GET /api/races/<first id>/track`
  (the races of one marker share one track). A newer `race:select`, a null
  one, or the layer going off gives the question up (its answer, should it
  come, is ignored) and takes the outline away. Nothing is asked while the
  layer is off.
- **What arrives is checked once more** (`cleanTrack`): the four states,
  finite coordinates in range, at most 20,000 points in `main`, 300 pieces
  and 40,000 points in `extra`, pieces of fewer than two points dropped, a
  `found` with nothing left to draw read as `none`; `name` plain text cut to
  80 characters.
- **The flight** (only for `found`): the camera lets go of what it follows
  (keeping its zoom for "Center on"), then flies (1.5 s; a jump with
  reduced motion) to fit the outline's box, with 60 pixels round it plus
  whatever part of the details panel lies over the map, at zoom 11 to 15
  (`TRACK_ZOOM_LEAST`, `TRACK_ZOOM_MOST`).
- **The drawing** (`src/tracks.ts`, an `Underlay` added before the race
  markers, so the lowest of all; nothing in it can be pointed at): the main
  track as a 3 px line in the map's ring colour (amber on the dark and ops
  maps, deep amber on the light map, cyan on the neon map) on a 7 px edge in
  the map's halo colour; the `extra` pieces as a 1.5 px line in the same
  colour at 75 % on a 4 px edge; the start/finish as a small chequered
  square (16 px, painted once, nothing fetched) with a white rim. A path is
  put together across the 180 degree line (no longitude jumps more than 180
  degrees from the one before), and moved by 360 degrees as a whole so that
  the middle of its box lies within -180..180.
- **The form** (`#race-track`, a line at the top of `#race-form`,
  `role="status"`, `data-state` "loading|found|none|rally|failed"):

  | `state` | Words |
  |---|---|
  | loading | "Looking for the track outline…" |
  | found, f1-circuits | "Track outline on the map: the Formula 1 layout of Yas Marina Circuit, from f1-circuits (MIT licence)." |
  | found, osm | "Track outline on the map, from OpenStreetMap (© OpenStreetMap contributors)." and, with extra pieces, " Thin lines: other parts of the track (pit lane, other layouts)." |
  | found, test | "Track outline on the map: a made-up test shape." |
  | none | "No track outline available." |
  | rally | "No track outline: a rally runs on many road stages around its base town." |
  | failed | "No track outline available just now: it could not be downloaded. Click the flag again later to try once more." |

- **`window.__maats.tracks`**: `shown()`: `{id, state, source, points,
  pieces, start, bbox}` of the outline asked for or drawn (`points` in
  `main`, `pieces` in `extra`, `start` true when a mark is drawn), or null.
- **Tests**: `src/tracklogic.test.ts` (hostile answers, the words, the 180
  degree line, the box) and `tests/window/tracks.test.mjs` (Edge, the
  engine's made-up shapes; a `failed` answer staged by the test; while a
  ship is tracked; all four map styles; screenshots to
  `tests/artifacts/tracks/`).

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
  `aria-label="Planeteer - MAATS credits"`), `hidden` until asked for. It stands on the
  bottom strip (and on the ribbon when that is there) at the right end of
  the map (beside the docked panel when that is open, never over it), at
  most 30rem wide and never taller than the map; what does not
  fit scrolls inside it (`#credits-list`). Its head has the title "Planeteer - MAATS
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
| `races` | Races | while the layer is on: each races status entry that is not `off` and has a `credit`: its `credit_detail`, linked to its `link` (see "Races") |
| `hazards` | Hazards | while the layer is on: each hazards status entry that is not `off` and has a `credit`: its `credit_detail`, linked to its `link` (see "Natural hazards") |

  A group whose sources are made-up (ids starting with `fake`) has the one
  line "Test data: made up by Planeteer - MAATS, from nobody." (`data-source` the fake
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
  | `credits:open` | ui | `{open: boolean, group?: "map" | "ships" | "planes" | "cameras" | "weather" | "photos" | "news" | "markets" | "races"}`: the panel was asked to open (scrolled to that group when one is named) or to close. `#credits-button` and `#markets-sources` send it; the panel obeys it |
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

## Search

One box in the top strip finds a ship or a plane by its name, call sign,
IMO or MMSI number, registration or ICAO address, and takes the map to it.
This section, "Alerts" and "Sinking ships" are the contract the engine side
and the window side are built against at the same time; where they and an
older table above disagree (routes, settings, bus events, element ids, the
order of Esc), these three sections are right.

- **Only what transmits now can be found.** The engine searches the ships
  and planes it holds at this moment (the world, `world.py`), nothing it
  held before, and no register of ships or aircraft. A layer that is off
  is not searched: its objects are not held.
- **Ships: every ship held, world-wide.** With Open Waters that is the
  sample of a wide view and every ship of the places looked at closely; it
  can be 15,000 ships or more.
- **Planes: those held, then one question to adsb.fi.** The engine holds
  only the planes near the view (see "The real feeds"). When the query is
  shaped like a callsign, a registration or an ICAO address and nothing
  held already answers it (see "When it is asked"), the window may ask the engine to look that one
  aircraft up at adsb.fi: at most one remote lookup per settled query (the
  rules are under "The remote plane lookup"). A plane found that way is
  put into the world like any other, so that it can be flown to and
  tracked wherever it is.
- **Nothing is contacted for a search** except that one lookup, and only
  while the Planes layer is on: with it off, planes are not searched and
  nobody is asked.
- AMENDED (4 December 2026, "Place search" below): the same box also finds
  **places** (countries, towns, ports, airports, seas) from the place lists
  on this PC, and reads a **typed position**. "Only what transmits now can
  be found" stays true of ships and planes; places come from the file on
  this PC only, whatever layer is on, and asking for them contacts nothing.

### Route

| Route | Meaning |
|---|---|
| `GET /api/search?q=<text>` | the search (answer below). Optional: `limit=n` (1 to 50, default 20); `remote=1` (also look the query up at adsb.fi, see below; `remote=0` is the same as leaving it out). 400 when `q` is missing or longer than 64 characters, or `limit` or `remote` is not as described. Always answered from what is held at that moment, with or without a layer on |

```
answer = {"q": "silver test", "key": "SILVERTEST", "now": 1764600000.0, "short": false,
          "ships": "on|off", "planes": "on|off",
          "results": [RESULT, ...], "more": false,
          "remote": null | {"by": "callsign|registration|hex", "value": "BRL9001",
                            "state": "offered|found|none|failed|busy"}}
RESULT = {"id": "s:200000001", "kind": 0, "cls": 1, "name": "SILVER TESTWAVE" | null,
          "match": "imo|mmsi|hex|callsign|registration|name", "group": 0,
          "imo": "1111117" | null, "mmsi": "200000001" | null, "callsign": "QX7TW" | null,
          "flag": "Malta" | null, "registration": null, "hex": null,
          "type": "General cargo ship" | null, "operator": null,
          "lat": 45.8, "lon": -6.2, "ts": 1764599950.0,
          "near": "Port of Rotterdam" | null, "near_km": 12.3 | null,
          "from": "held|remote"}
```

| Key | Meaning |
|---|---|
| `q` | the query as received, trimmed of spaces at both ends |
| `key` | the query normalised (below); what was matched |
| `now` | the engine's clock, so that the window can say how old each position is |
| `short` | true when `key` has fewer than 2 characters: then `results` is empty and nothing was searched or asked |
| `ships`, `planes` | whether that layer is on (and so searched) |
| `results` | the matches in rank order, at most `limit`; `more` says there were more |
| `id`, `kind`, `cls` | as in an ITEM |
| `name` | what the map's label says: a ship's name; a plane's callsign, else its registration; null when neither is known |
| `match` | the field that matched best |
| `group` | the rank group (below), 0 best |
| `imo`, `mmsi`, `callsign`, `flag`, `type` | a ship's facts, each a string or null. `mmsi` is the nine digits of its id; `flag` the country, as the details panel says it |
| `callsign`, `registration`, `hex`, `type`, `operator` | a plane's facts, each a string or null. `hex` is the six digits of its id, lower case; null for a `p:~` id. A ship has `registration`, `hex` and `operator` null; a plane has `imo`, `mmsi` and `flag` null |
| `lat`, `lon`, `ts` | its last position and when that was true, on the engine's clock, taken from the world at the moment of the answer |
| `near`, `near_km` | the port, strait, canal or cargo airport of `engine/data/places.json` nearest to it within 100 km (`places.nearest_place`, seas left out), with the distance; both null otherwise. The window then shows the position as "45.80 N, 6.20 W" |
| `from` | `remote` for a plane found by the remote lookup of this very answer, `held` for everything else |
| `remote` | null when no remote lookup applies (Planes off, `short`, the query has none of the three shapes, no running plane source offers a lookup (`--source none`), the query is a ship's number written with its word ("IMO 1111117"), or something held at this moment already answers it, as "When it is asked" says: the index may be up to 5 s old, so an object it lists is only counted when the world still holds it). Otherwise the lookup the query is shaped for, and its `state`: `offered` (not asked: the request had no `remote=1`), `found` (adsb.fi, or the answer kept from a lookup less than 60 s old, has it; it is in `results` and in the world), `none` (adsb.fi knows no aircraft transmitting so now), `failed` (no answer, or the line is paused for longer than 10 s), `busy` (a remote lookup was started less than 2 s ago for another query; nothing was asked) |

**Normalising.** Letters lose their accents (Unicode NFKD), everything is
upper case, and every character that is not A to Z or 0 to 9 is left out:
"St. Test-Éclair" is `STTESTECLAIR`, "qx-tbb" is `QXTBB`. The same is done
to every name, call sign and registration held. Numbers are compared as
written: an IMO number is its seven digits, an MMSI its nine, a hex
address its six (upper case for the comparison). (REVIEWED, after the
first build:) a query whose key is the word IMO or MMSI followed by digits
only ("IMO 1111117", "imo:1111117", "MMSI 200000001", as the result rows
write the numbers) is searched as the digits alone, among ships only, and
never looked up at adsb.fi; `key` is then the digits. The word alone, or
followed by letters ("IMO TESTER"), is searched as typed. And an IMO number
a feed gives is kept only when its check digit is right (the first six
digits times 7 down to 2, added, the last digit of the sum equal to the
seventh): a placeholder such as 9999999 is shown as no IMO and found by
nothing.

**Ranking.** Every object held of a layer that is on is matched against
`key` and put in the best group it reaches:

| `group` | Matches |
|---|---|
| 0 | `key` is exactly its IMO number, its MMSI or its hex address |
| 1 | `key` is exactly its name, call sign or registration |
| 2 | its name, call sign or registration starts with `key` |
| 3 | its name, call sign or registration holds `key` anywhere; or `key` is 4 or more digits and its IMO or MMSI starts with it |

Within a group: the shorter matched field first (the closer match), then
`name` A to Z (objects without a name last), then `id`. `match` names the
field that put it in its group (for group 2 and 3 the name before the call
sign before the registration). Ships and planes are ranked together.

**The index** (`engine/search.py`). The answer is never worked out by
asking every source about every object. The engine keeps, for every object
held, one entry of its normalised name, call sign and registration and its
numbers, and three look-up tables from IMO, MMSI and hex address to ids.
The entries are made from the world's ITEMs and from what each source
already holds (`Source.facts`, below); the whole index is made again on
demand, when a search arrives and the world has changed since it was last
made, and at most once every 5 seconds (so a ship that appeared a moment
ago may be missing for up to 5 s). Positions are never taken from the
index: `lat`, `lon` and `ts` come from the world at the moment of the
answer. (BUILT SO, after the two halves were put together: "at most once
every 5 seconds" left the box finding nothing for up to 5 s after Ships or
Planes was switched on. Now the gap after one making is 20 times what that
making took, between 0.5 s (`REBUILD_MIN_SECONDS`) and 5 s
(`REBUILD_SECONDS`), so about 3 s with 15,000 ships and under 1 s with the
fake fleet; and the index is made again at once, whatever the gap, when the
layers or the running sources differ from those it was made under.)
(REVIEWED: made in one go, the index held the engine's one worker, and so
the feeds and the map updates, for 0.12 s with 15,000 made-up ships and
0.26 s with 30,000. Now it is made `BUILD_STEP` = 2,000 objects at a time,
the engine's other work let in between the steps; only one making runs at
a time, and the time counted for the gap is the making's own. A search
that comes while it is being made waits for it.)
Measured by `tests/engine/test_search.py` with 15,000 made-up ships
and 2,000 made-up planes, and printed: making the index must take under
500 ms and a search under 50 ms (95 in 100 of 200 searches) on this PC; the
figures measured are written into KNOWN-ISSUES.

**`Source.facts(object_id) -> dict`** (new in `sources/base.py`, default
`{}`): what this source already holds about one object, without fetching
anything, as any of the keys `imo`, `callsign`, `flag`, `type` (ships) or
`callsign`, `registration`, `type`, `operator` (planes), each a plain
string. Open Waters and Digitraffic give their own IMO and call sign and
`ais.flag_of(mmsi)`; adsb.fi gives `flight` (trimmed), `r`, the type as
the details panel writes it ("`desc` (`t`)", else whichever of the two it
sends: "Airbus A320neo (A20N)") and `ownOp` when the feed sends it; the
fake fleet its own facts. (BUILT SO: the first text said `desc`, else `t`;
the details panel's form was kept so that the two agree.) When two sources of a layer know an object, the one that
has it gives first and the other fills in the keys the first lacks, as for
the details panel.

### The remote plane lookup

What adsb.fi documents today (its own README, read on 2 December 2026, base
`https://opendata.adsb.fi/api/`, answers in the ADS-B Exchange v2 shape):
`/v2/hex/[hex]` and `/v2/icao/[hex]` (several addresses may be given,
joined by commas), `/v2/callsign/[callsign]`, `/v2/registration/[reg]`,
`/v2/sqk/[squawk]`, `/v2/mil`, `/v3/lat/[lat]/lon/[lon]/dist/[dist]` (up to
250 NM; the v2 form of it is deprecated) and, for people who feed it,
`/v2/snapshot`. One request a second for the public endpoints; answers 400,
401, 403, 404 and 429 count towards that limit, and making many invalid
requests earns a temporary block: so Planeteer - MAATS never asks for a
value that is not shaped like one.

**Which lookup, if any.** `R` is the query trimmed and in upper case, `K`
its `key`. The first rule that fits decides; none fits, no lookup:

| # | Shape | Lookup |
|---|---|---|
| 1 | `R` is `^[A-Z0-9]{1,2}-[A-Z0-9]{1,5}$` ("QX-FAR", "OH-ABC") | `registration`, value `R` with its hyphen: `/v2/registration/QX-FAR` |
| 2 | `K` is `^N[1-9][0-9]{0,4}[A-Z]{0,2}$` (a US registration) | `registration`, value `K` |
| 3 | `K` is `^[A-Z]{3}[0-9]{1,4}[A-Z]{0,2}$` (an airline's callsign) | `callsign`, value `K`: `/v2/callsign/BRL9001` |
| 4 | `K` is `^[0-9A-F]{6}$` | `hex`, value `K` in lower case: `/v2/hex/000b09` |
| 5 | `K` is `^[A-Z][A-Z0-9]{2,7}$` and holds a digit | `callsign`, value `K` |

So "ACA123" is looked up as a callsign, not as an address; "4CA123" and
"ABCDEF" as addresses. A query that only names a ship ("NORDIC") is never
sent anywhere.

**When it is asked.** Only with `remote=1`, only while the Planes layer is
on (with `--source live` that is the adsb.fi source while it runs), only
when nothing held already answers `K` (`Index.answers_already`; REVIEWED:
it used to be "no plane held matches `K` exactly in the field of the
lookup", so typing "EXS44" asked adsb.fi while EXS44UW was in the list, and
the first six digits of an MMSI were sent as an ICAO address): no plane held
whose callsign, registration or hex address STARTS with `K`, no ship held
whose call sign is exactly `K`, and, when `K` is all digits, no ship held
whose IMO or MMSI starts with it; and:

- through the adsb.fi source's ONE queue (`Line`, 1.2 s between any two
  requests, shared with the circles, the followed plane and the world
  lists, its pauses after a failure honoured); the lookup takes the next
  free slot, ahead of the circles;
- at most one remote lookup started in any 2 seconds, whatever it is for
  (a second one meanwhile answers `busy` and asks nothing);
- each `(by, value)` at most once a minute: what it answered, found or
  not, is kept 60 s in memory and given again (`found` or `none`) without
  a request;
- the answer waits for the lookup at most 10 s (`failed` after that; the
  request itself is not abandoned and its answer is kept for the next
  time).

**What counts as found.** Of the aircraft in the answer, only those with a
position no older than 60 s (`seen_pos`) whose own callsign (`flight`,
trimmed), registration (`r`) or address (`hex`), normalised, equals the
value looked up. Anything else in the answer is ignored. (On 2 December
2026 a registration lookup answered with an aircraft of another address
that carried no position at all.)

**What happens to it.** The source puts it into the world through its usual
path (same ITEM rules, same clock correction) and keeps it 120 s
(`FOUND_KEEP_SECONDS`) even when no circle lists it; when the user tracks
it, the followed-plane request keeps it from then on, as for any plane.

**`Source.lookup(by, value)`** (new, default: not offered): `async`, gives
the ids it put into the world (empty when none) or None when the service
failed. Only plane sources offer it. The caching, the 2 s rule and the
10 s wait are in `engine/search.py`, the same for the real source and the
fake one.

**What was found (2 December 2026, about 11:50 UTC).** Three requests,
2 seconds apart, with the plain name `MAATS/0.1 (desktop tracker)`:

| Request | Answer |
|---|---|
| `/v3/lat/60.3179/lon/24.9496/dist/40` (to pick one aircraft to look up) | 200, 4,018 bytes in 0.16 s, 8 aircraft; keys `ac`, `ctime`, `msg` ("No error"), `now`, `ptime`, `total` |
| `/v2/callsign/<that aircraft's callsign>` | 200, 407 bytes in 0.11 s: one aircraft, the same address, with its position; the same keys, the aircraft's fields those of the circle answer without `dir` and `dst` |
| `/v2/registration/<its registration, which has no hyphen>` | 200, 278 bytes in 0.11 s: one entry, but of ANOTHER address and with no position (no `lat`, `lon` or `flight`; only `alt_baro`, `hex`, `messages`, `mlat`, `nac_p`, `r`, `rssi`, `seen`, `sil`, `sil_type`, `t`, `tisb`, `type`) |

Not tried: a hex lookup (built and used daily for the followed plane, see
`tests/engine/fixtures/adsbfi/hex.json`), an answer with nothing in it from
the callsign and registration endpoints (taken to be the same empty `ac`
list as the other endpoints give), and lower-case values. No answer was
saved.

**Checked again once built (2 December 2026, early afternoon UTC).** Four
requests through the engine's own adsb.fi source and its line, one circle
around Helsinki-Vantaa (19 aircraft) to pick a plane in the air, then
`lookup` by its callsign, by its registration (a European one, WITH a
hyphen) and by its address: each of the three found that same aircraft,
with a fresh position, and put it into the world; each took 1.1 to 1.2 s
(the line's spacing). So the registration request does answer properly
for a registration written with its hyphen; the odd answer above was for
one without. Nothing was saved.

### `--source fake`

The search works on the made-up fleet with no internet. Among its 3,000
ships and 1,500 planes the fake fleet always holds these, at fixed places,
for as long as their layer is on (they never leave and never move more
than a few kilometres). (BUILT SO: the first text had them besides 3,000
random ships and 1,500 random planes. They are counted in instead, with
2,996 and 1,498 random ones, so that the counts README, the status line
and the existing window tests give (3,000 and 1,500) stay true; the random
craft are drawn exactly as before, the last four ships and two planes are
simply not drawn.)

| id | Name | Facts | Where |
|---|---|---|---|
| `s:200000001` | SILVER TESTWAVE | general cargo ship (class 1), IMO 1111117, MMSI 200000001, call sign QX7TW, flag Malta, 120 m | stopped at 45.80, -6.20 in the Bay of Biscay, status "Not under command" (the sinking ship of "Sinking ships") |
| `s:200000002` | NORTHERN TESTER | crude oil tanker (class 2), IMO 1234567, MMSI 200000002, call sign QX2NT, flag Norway, 250 m | at anchor at 1.20, 103.90 off Singapore |
| `s:200000003` | TESTWAVE PILOT | pilot vessel (class 5), no IMO, MMSI 200000003, call sign QX3TP, flag Finland, 22 m | moored at 60.15, 24.95, Helsinki |
| `s:200000004` | ST. TEST-ÉCLAIR | passenger ferry (class 3), IMO 1000007, MMSI 200000004, call sign QX4SE, flag Greece, 140 m | moored at 37.94, 23.63, Piraeus |
| `p:000b01` | BRL204 | airliner (class 1), registration QX-TBA, Airbus A320neo (A20N), operator Borealis Air | circling at 12,000 ft round 60.30, 24.90 |
| `p:000b02` | QXTBB | business jet (class 5), registration QX-TBB, Gulfstream G650 (GLF6), operator Charter operator | circling at 9,000 ft round 51.47, -0.45 |

and one plane that is NOT on the map until it is looked up: `p:000b09`,
callsign BRL9001, registration QX-FAR, Boeing 787-9 (B789), operator
Borealis Air, circling at 39,000 ft round -30.0, -20.0 over the South
Atlantic. The fake planes source offers `lookup`: it answers about this
plane (by callsign BRL9001, registration QX-FAR or hex 000b09) after a
pretended 0.3 s, puts it into the world and keeps it as a found plane
(120 s, `FOUND_KEEP_SECONDS` of `sources/fake.py`; while it is tracked it
is kept 120 s past every moment it is tracked); about any other value it
answers "none". The fake ships' source offers no lookup.
So `q=BRL9001` answers `remote.state` `offered`, and with `remote=1`
`found` and a result with `from` `remote`.

Every one of these is made up: MMSI numbers starting 200 are given to no
country, the IMO numbers are of a form no ship carries (1111117, 1234567
and 1000007 pass the check digit), no country's registrations start with
"QX-", the addresses are from a block given to nobody, and Borealis Air
(BRL) does not exist. No random craft takes an id, name, number, call sign
or registration of these (random MMSIs never start with 200, random
addresses are never in 000b00 to 000bff, random callsigns skip BRL204 and
BRL9001), and from now on the random ships' IMO numbers start with 1 (they
started with 9, the range real ships carry). So, for tests: "1111117" finds
SILVER TESTWAVE in group 0; "testwave" finds TESTWAVE PILOT (group 2)
before SILVER TESTWAVE (group 3); "st test eclair" finds ST. TEST-ÉCLAIR;
"200000002" and "qx2nt" find NORTHERN TESTER; "QX-TBB" finds the business
jet in group 1 (its callsign and its registration are the same letters)
with `remote` null, since a plane held already matches; "000b01" finds
BRL204 by address in group 0. TESTWAVE PILOT stands about 15 km from the
"Port of Helsinki" spot of the place list, so its `near` is that port.

`--source none`: nothing is held, so every search answers no results.

### The window

- **The box.** `#search` in `#strip-top`, after the Planes readout and
  before `#news`. Closed it is one button, `#search-open` (icon `#i-search`,
  a magnifier; the word "Search"; tip "Find a ship or plane by name, call
  sign, IMO, MMSI, registration or ICAO address"; `data-keys="/"`,
  `aria-keyshortcuts="/ Control+F"`). Open it is `#search-input`
  (`type="search"`, `role="combobox"`, `aria-expanded`,
  `aria-controls="search-results"`, `aria-activedescendant`, placeholder
  "Ship or plane: name, call sign, IMO, MMSI, registration"), with
  `#search-close` beside it. `#search` carries `data-open="true|false"`.
- **Opening.** "/" (when no text field has the keyboard), Ctrl+F (always;
  the browser's own find is kept from opening) or a click on
  `#search-open`: the box opens and the keyboard goes into it, the text
  of the last search selected.
- **As you type.** 250 ms after the last key, when the text has at least 2
  characters that count (as normalised), the window asks `GET
  /api/search?q=...`. Only the answer to the text now in the box is shown;
  an older answer that arrives late is dropped. When the answer's `remote`
  is `offered` and the text has not changed for 700 ms since the last key,
  the window asks once more with `remote=1`, once per text: it never asks
  `remote=1` twice for the same text, and never in a loop. The one
  exception: an answer `busy` is asked once more, 2 s later, if the text is
  still the same. (REVIEWED: "once per text" lasted the whole session, so a
  callsign answered "none" before take-off, or found once and gone from the
  view since, was never looked up again until the page was reloaded. Now a
  text asked is remembered for 60 s, `REMOTE_KEEP_MS`, as long as the
  engine keeps the answer; and a `failed` answer is forgotten at once, so
  typing the text again asks again. The window still asks only after a key
  was typed, the box was opened, or a layer was switched: never on a timer
  of its own.)
- **The list.** `#search-results` (`ul`, `role="listbox"`), standing under
  the top strip over the map, at most 8 rows in sight (the rest scroll),
  every row an `li.search-result` (`role="option"`, `id="search-r-<n>"`,
  `data-id`, `data-kind="ship|plane"`, `data-from="held|remote"`,
  `aria-selected`) holding: `.search-icon` (`#i-ship` or `#i-plane`, in the
  class colour of the map), `.search-name` (`name`, or the id's number when
  null), `.search-facts` (one line: for a ship "IMO 1111117 · MMSI
  200000001 · QX7TW · Malta"; for a plane "QX-TBA · 000B01 · Airbus A320neo
  (A20N) · Borealis Air"; the facts that are null left out, the field that
  matched in bold), `.search-where` (`near`: "12 km from Port of Rotterdam",
  or the position "45.80 N, 6.20 W") and `.search-age` ("position 40 s
  old", "position 3 min old"). A result found remotely adds "found at
  adsb.fi".
- **`#search-status`** (`role="status"`), one line under the box: "Type at
  least 2 letters or digits"; "Searching"; "Looking up BRL9001 at adsb.fi";
  "Nothing transmitting now matches "xyz". Only ships and planes sending
  their position now can be found."; "adsb.fi knows no plane transmitting
  as BRL9001 now"; "adsb.fi did not answer. Type it again in a moment to
  ask again."; "Ships are switched off: switch on Ships to search them"
  (and the same for planes; both when both are off); "The engine did not
  answer". Empty when the list says it all. "Looking up BRL9001 at adsb.fi"
  shows from the moment a lookup is planned (REVIEWED: until it was sent,
  700 ms after the last key, the line said "Nothing transmitting now
  matches").
- **Keys in the box.** Down and Up move the chosen row (`aria-selected`,
  `aria-activedescendant`; past the last row back to the box); Enter
  chooses the chosen row, or the first when none is chosen; Esc closes the
  box (the text is kept for next time) and gives the keyboard back to
  where it was. A click on a row chooses it. A click anywhere outside
  `#search` closes the list. Typing in the box never triggers the single
  key shortcuts (S, P, N ...), as for any text field.
- **Choosing a result** closes the box and sends `search:go` with the
  result's `id`, `kind`, `lat` and `lon`. The map side (`fleet.ts`) flies
  there (`flyTo`, about 1.5 s; a jump with `prefers-reduced-motion:
  reduce`), zooming in to at least 10 for a ship and 8 for a plane (never
  out), and then sends `fleet:select` with the id, exactly as a click on
  the map does: it is tracked, its trail drawn, its details opened, the
  Details tab in front. When the object is not in the fleet store when
  chosen (a plane found remotely a moment ago), the map side waits for it
  up to 3 s; when it has not come by then, or has left, it sends
  `search:missed` and `#search-status` says "That ship or plane is no
  longer transmitting" (the box is opened again to show it).
- **Bus events** (added to `bus.ts`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `search:go` | ui (search) or ui (newspanel) | `{id, kind: 0 \| 1, lat, lon}`: take the map to this object and track it. Only the map side acts on it |
  | `search:missed` | fleet | `{id}`: the object of a `search:go` was not in the picture within 3 s |

- **The rules without a page** (`src/searchlogic.ts`, tested by
  `src/searchlogic.test.ts`): the normalising (the same as the engine's),
  whether a text is long enough, `cleanAnswer` (a result with an id that is
  not `s:` nine digits or `p:` six hex digits or `p:~`, a `kind` other than
  0 or 1, or a position that is not two finite numbers is dropped; facts
  that are not strings are null; at most 50), the facts line, the place
  and age words, and the status line. Nothing of a result is ever put into
  the page as markup: `textContent` only.
- **Esc order.** The search box handles its own Esc while the keyboard is
  in it; the order of "The credits panel" is unchanged otherwise.
- **As built in the window (decided there, where the above left room):**
  - At 1500 px wide and less the closed button is the magnifier alone (the
    word "Search" is in its tooltip), one rem wide, framed by an outline that
    takes no room. The 1.8 rem it takes with its gap is given back exactly
    by spacing that is always there (the margins after the four counter
    units, the clock's spacing), so the counters stand where they stood
    before there was a search, at every width (`edge.test.mjs` checks 1366
    and 1000 px). Wider, it says "Search" beside the magnifier.
  - The open box is opaque (`--panel`): the strip under it must not show
    through.
  - A click outside `#search` closes the whole box, not only the list (an
    open box with no list says nothing); the keyboard stays where the click
    put it. Choosing a result takes the keyboard out of the box to the page
    itself (Esc then lets go of what is tracked). (REVIEWED: it used to give
    the keyboard back to where it was before, as Esc does; after a click on
    the Search button and Enter, that button's tooltip opened and stayed
    over the alert banner.) Esc and the cross still give it back.
  - With both layers off the status line is one sentence: "Ships and planes
    are switched off: switch them on to search them".
  - Ctrl+F means Ctrl+F only (not with Shift or Alt).

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/search.py` (new: normalising, shapes, index, ranking, the remote rules and cache), `engine/app.py` (the route), `engine/sources/base.py` (`facts`, `lookup`), `engine/sources/openwaters.py`, `digitraffic.py`, `adsbfi.py` (`facts`; adsb.fi also `lookup` and `FOUND_KEEP_SECONDS`), `engine/sources/fake.py` (the fixed craft, the hidden plane, its `lookup`, IMO numbers starting with 1); tests `tests/engine/test_search.py` (normalising, shapes, ranking, the index and its timing), `tests/engine/test_search_api.py` (the route with the fake fleet, and the remote rules against a stand-in for adsb.fi on 127.0.0.1, every aircraft made up) |
| Window | `window/index.html` (`#search` and its parts, `#i-search`), `window/styles.css`, `src/ui/search.ts` (new), `src/searchlogic.ts` and its test (new), `src/bus.ts`, `src/protocol.ts` (the answer's types), `src/api.ts` or `src/net.ts` (the request), `src/fleet.ts` (`search:go`), `src/ui/shortcuts.ts` ("/" and Ctrl+F), `src/ui/index.ts`; tests `tests/window/search.test.mjs` (new, against `--source fake`; screenshots to `tests/artifacts/search/`) and `tests/window/harness.mjs` where it needs to know the new file |

## Place search

Added 4 December 2026. The owner asked: "let the search bar also search
locations in the world". The search box of "Search" also finds places
(countries, towns and cities, ports, airports, seas, straits and gulfs) and
reads a typed position ("51.5, -0.1", "51°30'N 0°7'W"). Choosing one flies
the map there and pings it with the shared action `place:show`. This
section is the contract; where it and "Search" or "Places and ship
destinations" disagree, this section is right. Every name, code and
position in its examples is made up unless it is a country.

- **Offline only.** Places are read from `places.sqlite` (the made-up list
  with `--source fake`), opened once, read-only, as for destinations. No
  place service is ever asked, nothing is downloaded, and no request leaves
  the PC while typing. Places are searched whatever layers are on.
- **Without the place lists** (`places.lists` `none`) no place is found, and
  the list says so plainly, pointing to Settings > Data (below). A typed
  position still works: it needs no list.
- **Fast.** A place search must take under 50 ms on the real file (71 MB,
  690,000 names), the two-letter case included; measured by the engine
  tests on a made-up list and by hand on a scratch copy of the real file
  (figures in KNOWN-ISSUES).

### What can be found (`engine/placesearch.py`, new)

| `kind` | From | `what` (the row's word) |
|---|---|---|
| `country` | the 250 country names of `engine/data/mid.json` (as destinations write them) and the same few other spellings (USA, UK, UAE, Holland ...), each only when the `country` table has its box | "Country" |
| `town` | GeoNames towns (`g:`); and Wikidata's coded items that are no port (`q:`, kind `town`) | "City" from 100,000 people, else "Town"; a `q:` item "Place" (it may be a town, a terminal or an airfield that carries a port code) |
| `port` | Wikidata's ports and Natural Earth's ports | "Port" |
| `airport` | OurAirports (large, medium and small airports, seaplane bases) | "Airport" |
| `sea` | Natural Earth's marine areas; and, with the downloaded lists only (`full`), the 45 straits, canals and capes of `engine/data/places.json` (the "chokepoints" of the news, ids `b:<name>`, "b:strait-of-hormuz"), because Natural Earth lacks some that ships pass every day (the Strait of Hormuz, the Dover Strait) | the word in its name: "Strait", "Channel", "Sound", "Passage", "Canal", "Cape", "Gulf", "Bay", "Ocean", else "Sea" ("Strait" for a built-in one: "Bosporus") |

Regions are not searched in this round, nor the sea, strait and bay names
of the map pack (the research's idea of reading them when the lists are
built is left for later).

**Two new tables, no new schema.** `tools/get_places.py` now also writes,
from the files it already has:

| Table | Columns | Meaning |
|---|---|---|
| `place_box` | `place_id TEXT PRIMARY KEY, west, south, east, north REAL` | the box of each Natural Earth sea area (west greater than east across the 180 degree line) |
| `airport_code` | `code TEXT, kind TEXT, place_id TEXT` (index on `code`) | `kind` `icao` (OurAirports' `icao_code`, else its `gps_code` or `ident` when four letters) or `iata` (`iata_code`, three letters) |

"Later rounds ... may add tables" (schema 1 above): a file built before has
neither, and is still used. Then an airport is found by its ICAO code only
when its OurAirports `ident` is that code (`a:EGLL` style ids, most of the
airports with an ICAO code), never by an IATA code, and a sea is flown to
at its middle at the zoom of the table below. Running `tools\get_places.py
--build-only` (no internet: it builds from the files already downloaded),
or Update place lists in Settings, adds both.

### Matching

The query is normalised as place names are (`placedb.normalise`: accents
off, upper case, every other character a space, spaces squeezed); `compact`
is the same without spaces. Fewer than 2 characters of `compact`: nothing.

- **A country after a comma** narrows to that country: "Brindlemouth, US",
  "Brindlemouth, United Kingdom" (its two letters, its name or one of the
  other spellings). Only after a comma: "Testhaven NL" is a name.
  (REVIEWED, added by the fixer) **Or a region**: when the country finds
  nothing, or the text after the comma is no country, it is tried as a
  region of the `region` table, by its name ("Paris, Texas") or by the
  letters after the dot of its code ("Portland, ME" is US.ME, Maine, although
  ME is also Montenegro; "Portland, OR"); at most 3 countries' regions of
  that name, the United States first; the first that finds anything wins.
  Only GeoNames towns and airports have a region (Canada's codes are
  digits: "Victoria, BC" finds nothing, "Victoria, British Columbia" does).
  A text after the comma that is neither stays part of the name.
- **"St" and "Saint"** (and Ste/Sainte, Mt/Mount, Ft/Fort) are one word
  (REVIEWED, added by the fixer: "St John" did not find Saint John, New
  Brunswick): a key of two words or more is also asked with them swapped.
- **Rank groups**, the best one a place reaches (the same idea as ships'):

  | `group` | `match` | The place |
  |---|---|---|
  | 0 | `code` | `compact` is a port code of the code table (`NLQTH`, typed also `NL QTH` or `NL-QTH`): ONE row for the code, as the destination reader reads it (`DestinationReader.read_code`: the port item's point when there is one, the code's town as `town`); or three letters that are a LARGE airport's IATA code, or four letters (never digits: four digits are the start of an MMSI) that are a large airport's ICAO code. (BUILT SO: a medium or small airport's code ranks in group 1, as an exact name: "usa" is an airfield's IATA code, and the United States must come first) |
  | 1 | `name` or `other` | one of its names is the key (other names count: GeoNames' other spellings, a port's name without "Port of"), or a country's name or other spelling is. `other` (REVIEWED, added by the fixer): the key is only ANOTHER name of the place, not its own name nor the first words of it ("Victoria" is one of Hong Kong's other names; "New York" is the first words of New York City, its own); the answer then gives that name as typed in `also` |
  | 2 | `name` or `other` | one of its names starts with the key |
  | 3 | `name` | a later word of its name starts with the key ("heathrow" finds "London Heathrow Airport", "testland" the "Gulf of Testland"): only for seas, ports, airports with scheduled-size runways (large and medium), countries and the built-in straits. Towns are not matched so: their other spellings cover most needs, and 217,000 towns would cost too much |

- **Where a place is ranked** (`regroup`, BUILT SO after trying the real
  lists): for a key of 1 to 3 characters, an exact name of a place of
  `weight` under 15,000 ranks in group 2 (typing "lo" put the village of Lo,
  Belgium, before London, and would have put the places before the ships);
  for a key of 4 characters or more, a later word of a place of `weight`
  800,000 or more (large airports, seas, countries, the built-in straits)
  ranks in group 2, and in group 1 when the key is that WHOLE word and not
  a common one (`GENERIC_WORDS`: gulf, sea, strait, bay, airport, port,
  north, new, saint ...): "heathrow" gives London Heathrow Airport before
  the town of Heathrow, Florida, while "gulf" gives the gulfs by their names.
  A country is found by its start or a later word only from 3 characters,
  and at most 3 such countries are listed (else "sai" lists only the Saints).
  "US" is a spelling of the United States here, as "UK" and "USA" are.
  (REVIEWED, added by the fixer) For a key of 1 to 3 characters ANOTHER
  name (`other`) typed out ranks in group 2, and the start of another name
  is not offered at all ("xx" listed Oslo and Ottawa by junk spellings).
- **Within a group** (REVIEWED, added by the fixer: `tier_of`): first a
  code, or the place's own name of a place of `weight` 15,000 or more; then
  a later word moved up by `regroup`, and the own name of a smaller place,
  the two by weight; last another name (`other`). "indian ocean" gave
  British Indian Ocean Territory (a later word, moved up) before the ocean
  (its own name), "the hague" the airport before the city, and Enter flew
  there; "Victoria" put Hong Kong first. "heathrow" still gives London
  Heathrow Airport before the village of Heathrow, Florida. Then the more
  important first (`weight`), then how it was found (exact, start, later
  word), then the name A to Z, then the id.
  `weight`: a country 50,000,000; a sea 3,000,000; a built-in strait
  2,900,000; a town its population (a coded place without one 800); a
  Natural Earth port 20,000 times its size (1 to 10), a Wikidata port
  40,000; a large airport 800,000, a medium one 60,000, a small one 500.
- **One place, one row.** Two rows of the same family (towns and coded
  places together; ports together) with the same name (a port's without
  "Port of") within 30 km of each other are one row: the better ranked one,
  carrying the other's codes (Testhaven and its own coded item `NLQTH`; the
  Wikidata and the Natural Earth point of one port; two ports also when one
  name is the other with more letters on its last word, "Antwerp" and
  "Antwerpen", added by the fixer). Seas and built-in
  straits of one name are one row wherever their points lie (the Natural
  Earth one, which has a box, wins). A town and its port stay two rows:
  they are shown at different zooms.
- **At most 8 rows** (`PLACES_AT_MOST`).
- **Short keys stay fast.** At start the engine makes, in a thread of its
  own with its own read-only connection, a small index in memory of the
  notable places (towns of 15,000 people or more by their main name, every
  sea and port, large and medium airports; about 56,000 entries, 0.2 s, and
  0.5 s with the countries' views of the fly-to rule below): it
  answers group 2 for keys of up to 4 characters (the SQL prefix search
  takes up to 0.5 s for one letter and 0.18 s for two), and group 3 always.
  When it gives fewer than 8 places, the file is asked too. Until it is
  made (the first second after start), short keys find only exact names,
  codes, countries and built-in straits. Exact names, codes and longer
  prefixes are asked of the file (indexed: under 1 ms to 26 ms measured).
  With `--source fake` the index of the made-up list is made at once.

### Typed positions

Read FIRST, from the query as typed (`read_position` in
`engine/placesearch.py`). The forms:

1. **Two decimal numbers**, each perhaps signed and followed by a degree
   sign, separated by a comma, a semicolon, a slash or spaces, at least ONE
   of them with a decimal point: "51.5, -0.1", "51.5 -0.1", "-33.86;151.21",
   "51.5°, -0.1°". The first is the latitude, unless it cannot be one (more
   than 90 either way) while the second can: then they are swapped
   ("151.21, -33.86"). When both orders are valid, latitude first wins.
2. **With hemisphere letters**, each number group followed (or each
   preceded) by its letter, one of N and S and one of E and W, in either
   order: "51.5N 0.1W", "N51.5 W0.1", "51°30'N 0°7'W", "51 30 N 0 7 W",
   "51°30'15"N 0°7'30"W", "0 7 W, 51 30 N", and the form ships' warnings
   use, "53-36.00S 036-23.00W". Degrees, then minutes, then seconds;
   minutes and seconds under 60; minutes only after whole degrees and
   seconds only after whole minutes.

Never a position: two whole numbers with no letters ("12 34", "51, 0",
"1-2", "1 2"), one number alone (an MMSI "200000001", an IMO "1111117"),
anything with other letters or words ("GENOA", "IMO 1111117", "N 1 X"),
anything out of range (a latitude over 90, a longitude over 180), and
(REVIEWED, added by the fixer) a text with no decimal point and no space
or symbol at all, the shape of a call sign ("N1E2", "S6W3"; "N1 E2" and
"N1.5E2.5" are positions).
Upper or lower case is the same; the symbols ′ ″ º ’ ” are read as ' " °.

When a position is read, nothing else is searched: `results` and `places`
are empty and `remote` is null (a position is never a ship, a plane or a
place). `position.near` is the biggest town of 100,000 people or more
within 15 km (REVIEWED, added by the fixer: "51°30'N 0°7'W" was "near
Lambeth", a borough, not London), else the nearest town of the lists within
50 km, "Testhaven, Netherlands", with `near_km`; both null without lists or
with no town that near.

### The answer

`GET /api/search` gains four keys (an older window ignores them):

```
"places": [PLACE, ...],              at most 8, best first; [] when short, when a position was read, or without lists
"position": null | {"lat": 51.92, "lon": 4.3, "near": "Testhaven, Netherlands" | null, "near_km": 0.4 | null},
"place_lists": "full" | "fake" | "none"     as places.lists of GET /api/state
"places_old": false | true           the real lists lack place_box or airport_code (built before them)
PLACE = {"id": "g:9000001", "kind": "country|town|port|airport|sea", "what": "City",
         "name": "Testhaven", "town": null | "Testhaven", "region": "Test Holland" | null,
         "country": "Netherlands" | null, "cc": "NL" | null, "codes": ["NLQTH"],
         "match": "code|name|other", "group": 0, "also": null | "Victoria",
         "lat": 51.92, "lon": 4.3, "bbox": null | [west, south, east, north], "zoom": 10}
```

| Key | Meaning |
|---|---|
| `id` | the place's id of the place lists (`g:`, `q:`, `n:`, `a:`), `c:<cc>` for a country, `b:<name>` for a built-in strait |
| `name` | what the row and the ping say: a town's, airport's or sea's name (Natural Earth's names in capitals, "INDIAN OCEAN", as "Indian Ocean"); a port's own name ("Port of Testhaven"); a country's English name |
| `town` | only for a row found by its port code whose point is a port: the code's town ("Testhaven"); else null |
| `region` | a GeoNames town's region, an airport's region (OurAirports' name for it); a port's is that of the nearest GeoNames town of its country within 30 km (REVIEWED, added by the fixer: two rows read "Portland · Port · United States" alike); else null |
| `also` | with `match` `other` and the key typed out in full: the other name, as typed, each word with a capital ("Victoria"); else null |
| `country`, `cc` | the country's name as destinations write it, and its two letters; null for a sea, and for a port Natural Earth gives no country |
| `codes` | at most 3: a port code (UN/LOCODE) of the place or of the row folded into it; for an airport its IATA code then its ICAO code |
| `match`, `group` | as above |
| `lat`, `lon` | the point to ping: a country's is the middle of its box (below) |
| `bbox` | to fit instead of `zoom`: a country's box, a sea's (from `place_box`) |
| `zoom` | the zoom to fly to without a box (below) |

**The fly-to rule per kind:**

| Kind | Flown to |
|---|---|
| country | its box (fit, 60 px of room, at most zoom 11); a country without a Natural Earth box is not found. BUILT SO after trying the real lists: the box is where the country's GeoNames towns are, less its far-off parts, with 5 % of room (at least 0.3 degrees); Natural Earth's box only for a country of fewer than 20 towns (`country_views`). Natural Earth's box of France reaches from the Caribbean to Reunion, the Netherlands' from Aruba, the United States' from the Aleutians, Portugal's from the Azores: a fit showed half the world and the ping fell in the sea. A far-off part is cut at a gap of more than 5 degrees between neighbouring towns (north to south or east to west) when fewer than 15 % of the towns lie beyond it (the Azores and Madeira, Alaska and Hawaii, the Canaries, Easter Island; also, a price, East Malaysia and Kaliningrad). Made with the notable index, in its thread (0.5 s with the real lists); until then Natural Earth's box |
| sea | its box when the file has one; else its middle at zoom 7 for a strait, channel, sound or passage (and a built-in strait whose name says nothing, "Bosporus"; and, added by the fixer, Natural Earth's Bosporus, Dardanelles, Bab el Mandeb, Kattegat, Skagerrak and Øresund, and names with Selat or Estrecho, all "Strait"), 9 for a canal or a cape, 6 for a gulf or bay (also Golfo, Golfe, Bahía, Baía), 3 for an ocean, else 5 |
| town | zoom 9 from 1,000,000 people, 10 from 50,000, else 11 (a coded place 11) |
| port | zoom 12 |
| airport | zoom 12 |
| position | zoom 10 |

### The window

- **Words.** `#search-open`'s tip: "Find a ship or plane by name, call
  sign, IMO, MMSI, registration or ICAO address, or a place or a position".
  `#search-input`: placeholder "Ship, plane, place or position",
  `aria-label` "Find a ship, plane, place or position". `#search-results`:
  `aria-label` "Search results".
- **Rows.** Ships and planes as before (`li.search-result`). A place is an
  `li.search-place` (`role="option"`, `id="search-r-<n>"` in the SAME
  numbering as the other rows, `data-id`, `data-kind` its kind,
  `data-group`, `aria-selected`) holding `.search-icon` (`#i-locate`, the
  pin), `.search-name` (`name`; in the accent colour when it matched by
  its own name, `match` `name`, in group 0 or 1), `.search-facts` (one line: `what`, then the town
  for a code row, the region and the country, then the codes, then for
  `also` "also called Victoria", joined with
  " · ": "Port · Testhaven, Netherlands · NLQTH", "City · Test Holland,
  Netherlands", "Airport · Finland · QHX · QQHV"; the code that matched,
  and "also called ...", in bold) and `.search-where` ("Shows the whole country", "Shows the whole
  sea area" for a box, else nothing). A typed position is ONE row,
  `li.search-position` (`role="option"`, `id="search-r-0"`): `.search-icon`
  (`#i-center`), `.search-name` "51.50 N, 0.10 W", `.search-facts` "Typed
  position · near Testhaven, Netherlands" (or "Typed position" alone).
- **Sections** (`li.search-head`, `role="presentation"`, words only, `id`
  `search-h-<n>`; every option under one has `aria-describedby` that id, so
  a screen reader says "Places" with it, REVIEWED):
  "Ships and planes", "Places", "More ships and planes", "More places".
  The order (`layoutRows` in `src/searchlogic.ts`):
  1. A position: its row alone.
  2. Places come FIRST when the best place is in group 0 or 1 (a code or
     an exact name) and no ship or plane is in group 0 or 1. Otherwise
     ships and planes come first. So "Testhaven" shows the town first and a
     ship TESTHAVEN EXPRESS under it, while a ship named TESTHAVEN (exact)
     comes before the town, and "9234567" or "BRL204" show the craft first.
  3. When both kinds are there, the first section shows at most 5 rows
     (`FIRST_AT_MOST`), then the other section, then the rest of the first
     under "More ships and planes" or "More places". Nothing is buried
     more than 5 rows deep.
  4. With one kind only: ships and planes have no heading (as before);
     places have "Places".
  The keys (Down, Up, Enter, a click) walk the options in this order and
  skip the headings.
- **No lists.** When `place_lists` is `none` and the text is not a
  position, the STATUS LINE (`#search-status`, `role="status"`) ends with:
  "Places are not searched: the place lists are not downloaded. Get them in
  Settings > Data, Download place lists. Typed positions such as 51.5, -0.1
  work without them." (REVIEWED: it was a line of the list,
  `role="presentation"`, which a screen reader walking the options never
  read, and the box said "expanded" with no option.) The list is open, and
  `aria-expanded` "true", only while it holds an option.
- **Old lists.** When `places_old` is true and the key is three letters,
  the status line ends with "Airport codes such as LAX need newer place
  lists: Settings > Data, Update place lists" (REVIEWED: on such a file
  "LAX" listed towns starting with LAX, and Enter flew to one).
- **The status line.** Said only when no place and no position is shown
  either; the layers-off words stay (not with a position); with both
  layers off they are the whole story, as before. With place lists
  (REVIEWED: it said only ships and planes can be found): 'No ship, plane
  or place matches "xyz". Ships and planes are found only while they send
  their position.' Without them, as before: 'Nothing transmitting now
  matches "xyz". Only ships and planes sending their position now can be
  found.' Then, for a text with a digit and a comma or a degree sign: "A
  position reads like 51.5, -0.1 (latitude up to 90, longitude up to
  180)". A text of letters with no Latin one ("東京") says "Ships, planes
  and places are found by their names in Latin letters" instead of "Type at
  least 2 letters or digits".
- **Choosing a place** (Enter, a click) closes the box exactly as choosing
  a ship does (the keyboard goes to the page) and sends `place:show`
  `{lat, lon, label, sure: true, zoom, bbox}` with no `from`. `label` is
  `name, country` ("Testhaven, Netherlands"; a country or a sea alone;
  "Port of Testhaven, Netherlands"). A typed position sends its point,
  label "51.50 N, 0.10 W", zoom 10.
- **The map side** (`src/places.ts`) with a `place:show` without `from`,
  like "Show on map" of the news: the camera lets go of what it follows
  (it stays selected: ring, trail, details) and the zoom it had is kept for
  the way back (`letGo(true)`); the "Center on <name>" button shows and
  brings it back. The map flies to `bbox` (fit) or to the point at `zoom`,
  then pings and labels the place as for a destination. CHANGED (4
  December 2026, the owner: "after searching for djibouti, the ping on the
  map wont go away"): after the 6 s of the ping the dot and the label stay
  20 s more (`PLACE_STAY_MS`), then fade out over 1.5 s (`PLACE_FADE_MS`;
  with reduced motion no fade, they just go) and the map side puts the
  place away itself (`place:show` null, nothing flies back). Before that,
  something else puts them away at once: another place, a change of
  selection, a `search:go`, opening the search box for a new search
  (`ui/search.ts`), a click on the map (MapLibre's `click`, never a drag),
  `news:locate`, a race or a camera chosen (non-null `race:select`,
  `camera:select`), or the Center button (`fleet:center`, new
  here: a place without `from` is put away quietly, nothing flies back
  because the button's own flight goes back). A ship's destination (a
  `place:show` WITH `from`) keeps its own rule ("Places and ship
  destinations"): it is not timed and none of these new things put it
  away. `shown()` also gives `opacity` (1, falling to 0 in the fade) and
  `drawn` ("letters" or "picture", see "Letters on the map"). With nothing tracked there is
  no Center button: Esc then puts the place away (REVIEWED, added by the
  fixer: nothing could), the map staying where it is. In the Esc order
  (`ui/shortcuts.ts`) this step comes right after the Center button and
  before stopping the tracking (`putAwayFoundPlace`: the latest `place:show`
  has no `from`).
- **For tests** `window.__maats.places.shown()` also gives `bbox` and
  `zoom` of the `place:show` on show.
- **The rules without a page** (`src/searchlogic.ts`, tested by
  `src/searchlogic.test.ts`): `cleanPlace` (an id of the shapes above, a
  `kind` of the five, a finite point in range, a `bbox` of four finite
  numbers in range or null, a `zoom` from 1 to 16 else the kind's, strings
  or null, at most 8 places, at most 3 codes), `cleanPosition`,
  `layoutRows`, the place's facts line and ping label, and the status line.

### `--source fake`

`engine/data/fake_places.json` gains made-up rows (nothing real but the
countries' names and rough boxes):

| id | kind | name | where | codes |
|---|---|---|---|---|
| `c:FI`, `c:NL`, `c:GR` | country | Finland, Netherlands, Greece | a box each (`box`) | |
| `a:QQHV` | airport, large | Harjuvik Testfield Airport, FI | 60.32, 24.96 | IATA QHX, ICAO QQHV |
| `a:QQTH` | airport, medium | Testhaven Airport, NL | 51.96, 4.44 | IATA QTX, ICAO QQTH |
| `a:QQ12` | airport, small | Koskela Field, FI | 60.50, 26.80 | none |
| `n:9000301` | sea | Gulf of Testland | 59.9, 26.0, box 22.5, 59.2 to 30.3, 60.8 | |
| `n:9000302` | sea | Strait of Quellsund (no box) | 36.0, -5.6 | |

So "Testhaven" finds the Port of Testhaven and the town (group 1, the port
weightier), then Testhaven Airport (group 2); "NLQTH" the port (group 0);
"QHX" and "qqhv" the large airport (group 0), "QTX" the medium one (group
1); "Finland" the country, flown to as a box; "gulf" the Gulf of Testland
(group 2) and "testland" too (group 1, a whole later word of a big
place); "quellsund" the strait without a box (zoom 7); "Brindlemouth, US"
the American port and town only. A country row of the file goes only into
the `country` table. The built-in straits are never added to the made-up
list.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/placesearch.py` (new: the position reader, the matching, the notable index), `engine/placedb.py` (the two tables, the queries, `path`), `engine/destination.py` (`read_code`, the countries' names), `engine/search.py` (`places`, `position`, `place_lists`), `engine/app.py` (hands the place list to the search, makes the notable index at start), `engine/data/fake_places.json`, `tools/get_places.py` (the two tables), `tools/README.md`; tests `tests/engine/test_placesearch.py` (new: positions and their traps, matching, ranking, folding, the 8-row limit, no lists, a file built before the two tables, the built-in straits, the index made in a thread, the speed on a made-up list of about 356,000 names, the two-letter case), the new keys in `tests/engine/test_search.py`, `test_search_api.py` and `test_placedb.py`, the tables in `tests/engine/test_get_places.py` |
| Window | `window/index.html` (words), `window/styles.css` (`.search-place`, `.search-position`, `.search-head`), `src/protocol.ts` (`SearchPlace`, `SearchPosition`), `src/searchlogic.ts` and its test, `src/ui/search.ts` (the rows, the choice), `src/ui/shortcuts.ts` (Esc puts a found place away), `src/places.ts` (`letGo(true)`, `fleet:center`, `shown().bbox`; `fleet.ts` already lent `letGo(keepZoom)`); tests `tests/window/placesearch.test.mjs` (new, against `--source fake`: the rows and their order, the keys, the flight and the ping for a town, a country's box, a port code, an airport code, a typed position, a tracked ship let go and brought back by the Center button, the no-lists words with a staged answer, nothing leaving the PC; screenshots to `tests/artifacts/placesearch/`) |

## Alerts

While the app is open and the News layer is on, a NEW serious item makes a
banner flash at the top of the map. No sound, ever.

- **What alerts.** An item of severity 2 (orange, "warning") or 3 (red,
  "severe"), and every item tagged `sinking` (see "Sinking ships"), that
  ARRIVED while the layer was on: not one the engine found in a source's
  first answer after the layer was switched on (or after that source was
  switched back on in `news_off`). So switching News on, or starting the
  app with it on, floods nobody; only what turns up later flashes. An item
  whose `published` is more than 3 hours before it arrived does not alert
  either (a feed that adds an old story late).
- **Never in the way.** A banner never takes the keyboard, never changes
  the tab, never opens or closes the panel, never moves the map, never
  touches what is tracked or the camera on show. Only the user's click on
  it does anything.

### Engine

- **Arrival.** The store marks every item as it takes it in: `fill` when
  it came in the first successful answer of its source since that source
  was started (the layer switched on, or the source switched back on), else
  `new`, with the engine-clock moment it was taken in (`seen`). An item
  already held that changes keeps its mark and its `seen`; so does a story
  that another publisher told earlier and that takes the held telling's
  place (one story, one alert). An answer "nothing new" (304) counts as
  that first answer; a failed one does not. NOTE: each source's pacing
  outlasts switching the layer off and on ("News"), so the first answer
  after switching on may come up to that source's period later (15 minutes
  for a press feed asked just before); what it brings is still the fill
  and does not alert. That is the price of "nothing floods you at the
  start".
- **The `news` message gains `alerts`** (and `sinkings`, see "Sinking
  ships"):

  ```
  {"t": "news", "rev": n, "total": n, "pins": [...], "oil": {...} | null,
   "alerts": [ALERT, ...], "sinkings": [SINK, ...]}
  ALERT = [id, severity, kind, title, source, published, seen, sinking, lat, lon]
  ```

  `alerts` holds the items marked `new` that alert (above) and were taken
  in within the last 10 minutes, newest `seen` first (then by id), at most
  20. The list is worked out when a message is sent; no message is sent
  only because an alert grew older than 10 minutes. `title`
  is cut to 120 characters like a pin's; `source` is the item's `source`;
  `sinking` is true or false; `lat` and `lon` are the item's position or
  both null. An item that leaves the list leaves `alerts`. Empty while the
  layer is off (`{"t": "news", "rev": 0, "total": 0, "pins": [], "oil":
  null, "alerts": [], "sinkings": []}`). The engine sends `alerts` whatever
  the setting says: the setting is the window's. The protocol version
  stays 1.
- **Setting `news_alerts`**: true or false, default true; one more key of
  `settings` (`/api/state`, `PUT /api/settings`, 400 when not a boolean),
  in `DEFAULT_SETTINGS` in `protocol.py` and in `Settings` in
  `protocol.ts`. False: no banner at all, sinking ones included (the
  owner's switch is final); the News tab still says how many alerts came.

### `--source fake`: making a new item arrive

| Route | Meaning |
|---|---|
| `POST /api/test/news` | `--source fake` ONLY (404 with any other source, as if it did not exist). Body `{"add": [KIND, ...]}` (1 to 5 entries, `application/json` as every body), KIND one of `notice`, `serious`, `severe`, `sinking-ship`, `sinking-place`, `sinking-area`, `sinking-list`. Adds one made-up item per entry, all at once, as ARRIVED NOW (marked `new`, `published` and `seen` the moment of the request); `rev` grows by one; the `news` message follows within the usual 5 seconds. Answers `{"ids": [id, ...]}` in the order asked. 409 while the News layer is off; 400 for anything else. Nothing else in the engine can be changed through it |

The items it makes, each with a fresh id `n:fake-press:<12 hex digits>`
(or `n:fake-alerts:` for `severe`; the digits count up from
`00000000e001`), source "Example Shipping Daily" (`news.example.com`;
`severe` "Test alerts"), and N the running number of the request:

| KIND | Title | Tags | Sev. | Position |
|---|---|---|---|---|
| `notice` | "Test notice N: fog delays pilot boarding at the Port of Rotterdam" | weather, port (on the wire in the fixed order: `port`, `weather`) | 1 | Port of Rotterdam (headline, 51.95, 4.14), pinged |
| `serious` | "Test warning N: dock workers walk out at the Port of Antwerp" | strike, port | 2 | Port of Antwerp (headline, 51.27, 4.32), pinged |
| `severe` | "Test severe N: tropical cyclone TESTTWO near the Bay of Bengal" (an `alert`, text "This is made-up test data.") | weather | 3 | 15.0, 88.0 (source), pinged |
| `sinking-ship` | "Test sinking N: 'Northern Tester' taking on water off Singapore" | sinking, accident | 2 | the ship NORTHERN TESTER while Ships is on (placement `ship`, 1.20, 103.90); else the approximate area off Singapore (`area`, 1.2, 103.9) |
| `sinking-place` | "Test sinking N: tug capsizes in the Kiel Canal" | sinking, accident | 2 | Kiel Canal (`headline`, 54.17, 9.45) |
| `sinking-area` | "Test sinking N: trawler foundered off Cyprus" | sinking, accident | 2 | Sea off Cyprus (`area`, 34.5, 33.3) |
| `sinking-list` | "Test sinking N: MV Testmoor Grace aground and breaking up" | sinking, accident | 2 | none (`list`) |

So a test switches News on, waits for the list, and then makes a serious
item arrive. The made-up list otherwise stays as "News" and "Sinking ships"
say: its `rev` is 1 until this route, `news_off` or a ship placement (see
"Sinking ships") moves it on.

### The window

- **Which alerts flash** (`src/alertlogic.ts`, no page, tested by
  `src/alertlogic.test.ts`). The window remembers every alert id it has
  seen in this page. The ids in the FIRST `news` message it gets after the
  layer went on (or after the page loaded, or the link came back) are only
  remembered, never shown. Every later id not seen before is shown, unless
  `news_alerts` is false.
- **The banner.** `#alerts` (`role="region"`, `aria-label="News alerts"`,
  `aria-live="polite"`), at the top of the map, centred over it, below the
  top strip, at most 36rem wide, never over `#details` or `#credits-panel`;
  `hidden` while there is nothing to show. ONE banner, however many alerts:
  - one alert: `#alert-glyph` (the severity's ping glyph `#i-ping`, or the
    sinking glyph `#i-sinking`), `#alert-title` (the title), `#alert-meta`
    (source and age: "Example Shipping Daily · 2 min", the age counted on
    the engine's clock from `published`);
  - two or more: `#alert-title` says "3 new alerts" and `#alert-more` (a
    button, `aria-expanded`, "Show") opens `#alert-list` under it: one
    `li > button.alert-row` per alert (`data-news`, `data-severity`,
    `data-sinking`; glyph, title, age), sinkings and severe alerts first,
    then the others, newest first within each (REVIEWED: newest first alone
    put a red alert below an orange one), at most 5, then "and N more" when
    there are more;
  - `#alert-close` (the cross, `aria-label="Dismiss the alerts"`) puts
    away every alert of the banner;
  - `#alerts` carries `data-severity` (the highest of its alerts),
    `data-sinking` ("true" when one of them is a sinking: the sinking
    colour then wins), `data-count`, and `data-flash`.
- **The flash.** When an alert comes (the first, or one more joining the
  banner), `data-flash="true"` for 3 seconds: the banner's background
  flashes in its colour three times (a CSS animation of 1 s, three times),
  then it stays as a quiet banner: dark, with a coloured edge on the left.
  With `prefers-reduced-motion: reduce` nothing flashes: for those 3
  seconds it stands with a thicker steady edge of its colour instead.
- **How long it stays.** A banner holding only severity 2 alerts goes by
  itself 2 minutes after its newest alert came (`ALERT_QUIET_MS`); one
  holding a severity 3 or a sinking alert stays until dismissed. Dismissed:
  with `#alert-close`; with Esc while the keyboard is inside `#alerts`;
  and an alert leaves the banner when it is opened (below) or, a warning
  only, no longer in the engine's list (see the BUILT SO note at the end).
- **A click** on the single alert, or on a row of the list, sends
  `news:select` with `{id, from: "alert"}` (the News tab comes to the
  front on that item, as rule 2 of "News", "The window" says: whatever is
  tracked stays tracked) and takes that alert out of the banner. The map
  side then flies to the item's position when it has one and nothing is
  being followed: as for `from: "list"`, and it also zooms in to at least
  zoom 5. While something is followed the map does not move.
- **The News tab says so.** Until the News tab is in front with the panel
  open, `#tab-news` and `#dock-handle` carry `data-alert="true"` and show
  `#tab-news-alert` and `#dock-handle-alert` (the number of alerts not yet
  seen there, in the highest alert's colour); the tab label flashes with
  the banner (steady with reduced motion). Bringing the News tab to the
  front clears them. They work even with `news_alerts` false (then
  without any flashing).
- **The switch.** `#newspanel-alerts` in the News panel's controls, a
  button with `aria-pressed` ("Alerts" with a bell, `#i-bell`; tip "Flash
  a banner when serious news arrives"); it sends `settings:set` with
  `news_alerts`. Turning it off puts away a banner on show.
- **Bus events** (added to `bus.ts`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `news:alerts` | ui (alerts) | `{unseen: number, severity: 0 \| 2 \| 3, sinking: boolean}`: alerts not yet seen in the News tab, for the tab and the handle |
  | `news:select` | news or ui | as before, `from` may now also be `"alert"` |

  `net.ts` hands `alerts` and `sinkings` on inside the `news` event
  (`NewsBrief` gains both, checked by `cleanAlerts` and `cleanSinkings` in
  `src/newslogic.ts`).
- **Esc order** (`ui/shortcuts.ts`): first, while the keyboard is inside
  `#alerts`, Esc dismisses the banner and does nothing else; then
  everything as in "The credits panel".
- **As built in the window (decided there):** the flash is the banner's
  background eased to 58 % of its colour and back, once a second, three
  times; the quiet banner is 95 % opaque with a 4 px edge in its colour
  (0.65 rem and a faint tint of the colour for those 3 seconds with reduced
  motion). A banner of one alert is one button (`#alert-open`, glyph, title,
  source and age) beside `#alert-close`; of several, the same button opens
  the list as `#alert-more` does. The two minutes of an orange banner count
  from when its newest alert reached this window. The tab's and the
  handle's label flash with it (three times, when the count grows, and only
  with `news_alerts` true); the badge is a small pill in the gravest alert's
  colour (white on the sinking colour). BUILT SO, after the two halves were
  put together: the engine lists an alert for 10 minutes only, but a
  severe or sinking alert stays in the banner when the engine drops it
  (it stays until dismissed, as the owner asked, even when nobody was at
  the PC for those 10 minutes), and every alert stays in the "not yet seen"
  count until the News tab is brought to the front (or News is switched
  off). A warning (orange) still goes after its 2 minutes.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/news/store.py` (the arrival mark, `seen`, `alerts`), `engine/news/model.py`, `engine/app.py` (the message, the test route), `engine/news/fake.py` (the test route's items), `engine/protocol.py` and `engine/config.py` (`news_alerts`); tests `tests/engine/test_alerts_api.py` (new: fill and new, the 3-hour and 10-minute rules, the message, the test route and its 404 and 409, the setting) |
| Window | `window/index.html` (`#alerts` and its parts, `#i-bell`, the badges, `#newspanel-alerts`), `window/styles.css`, `src/ui/alerts.ts` (new), `src/alertlogic.ts` and its test (new), `src/ui/newstabs.ts` (the badges), `src/ui/newspanel.ts` (the switch), `src/ui/shortcuts.ts`, `src/news.ts` (flying for `from: "alert"`), `src/net.ts`, `src/bus.ts`, `src/protocol.ts`; tests `tests/window/alerts.test.mjs` (new, against `--source fake` and its test route; screenshots to `tests/artifacts/alerts/`) |

## Sinking ships

A news item about a ship sinking gets its own tag, its own marker on the
map, a filter chip of its own and a place in "Most serious on the map",
and it always alerts (see "Alerts").

### The tag

- **`sinking`**, label "Sinking", is a twelfth tag. It stands FIRST in the
  fixed order: `sinking`, `strike`, `closure`, `port`, `chokepoint`,
  `weather`, `security`, `accident`, `oil`, `trade`, `air`, `other`. The
  `tags` of `GET /api/news` list all twelve. An item's kind stays `press`,
  `alert` or `chokepoint`: `sinking` is a tag, not a kind.
- **Given by words** (`engine/news/sinking.py`, used by `topics.py`), on
  a press headline, and on an official item's title and the first 500
  characters of its `text`. Whole words only. A match needs BOTH a sinking
  phrase AND a vessel in the same headline:
  - phrases: `sinks`, `sank`, `sunk`, `sinking`; `capsizes`, `capsized`,
    `capsizing`; `foundered`, `foundering`; `going down`, `went down`,
    `goes down` (only right after a vessel word or name, "is" or "has"
    allowed between: "ferry went down"); `taking on water`, `takes on
    water`, `took on water`, `taking water`; `listing heavily`, `listing
    badly`, `listing dangerously`, `heavy list`, `severe list`; `abandon
    ship`, `abandons ship`, `abandoned ship`, crew `abandon`/`abandons`/
    `abandoned` (the) vessel or ship, `abandoned the vessel`; `aground and
    breaking up`, `breaking up after grounding`, `broke in two`, `breaks
    in two`, `broken in two`;
  - a vessel: one of ship, ships, vessel, vessels, boat, boats, tanker,
    bulk carrier, bulker, freighter, cargo ship, container ship,
    containership, boxship, ferry, tug, tugboat, trawler, fishing vessel,
    fishing boat, barge, dredger, yacht, dhow, ro-ro, coaster, crew,
    sailors, seafarers; or a ship's name in one of the forms below;
  - and NOT when, within the four words after the phrase, there is a
    figure with `%` or "per cent"/"percent", or one of the words value,
    price, prices, rate, rates, share, shares, stock, stocks, deal, deals,
    plan, plans, hopes, talks, bid, profit, profits, earnings, demand,
    market, markets, index, fund, cost, costs; nor when the phrase is the
    bare verb `sink` or the noun `founder`/`founders` (neither is in the
    list), nor inside a longer word ("unsinkable", "sinkhole").
  - BUILT SO, three more rules, each found with a made-up trap: one of
    those money words within the two words BEFORE the phrase also rules it
    out ("Tanker stocks sank on Monday", "Index sinks as tanker demand
    cools"; values, revenue, revenues, sales, valuation, investors, bids
    and funds were added to the list); a threat word before the phrase
    (threat..., vow, vows, vowed, pledge, pledges, "warns it will") rules
    it out ("Houthis vow to see more ships sunk"); a phrase joined to
    another word by a hyphen is another word ("abandon-ship routine").
    The rules live in `engine/news/sinking.py`.
  - REVIEWED, after two reviews with made-up headlines (8 of 33 traps were
    tagged, each one a banner that stays until closed, and 4 of 33 sinkings
    were missed; now `tests/engine/test_sinking.py` keeps the 35 sinkings
    and 42 traps of the reviews and checks that every sinking is found and
    no trap is tagged):
    - more words of money and moods, before or after the phrase: morale,
      orders, attendance, rivals, negotiations, confidence, spirits,
      fortunes, ratings, debt, debts; and the phrases "into the red", "into
      debt", "to a (new, record, all-time, two-year) low" and "the box
      office" just after it ("Ferry operator sinks into the red", "Boat show
      attendance sinks to record low", "Crew morale sinking"). "Red" alone
      is not one: "Cargo ship sinks in Red Sea" is a sinking;
    - history is not a sinking now: "in" or "during" and a year gone by
      within three words after the phrase ("the ship that sank in 1912"),
      or "the/a/its/of <year gone by>" right before it ("the 1998 sinking");
    - "abandoned ship" naming a hulk is not one: after "a", "an", "the",
      "ghost", "old", "derelict" ..., before "becomes", "drifts", "washed",
      "found", "museum" ..., or in a headline that says "ghost ship";
    - three more phrases the owner's list needs: `aground` and (up to two of
      is, was, now, already) `breaking up` ("ran aground and is breaking
      up", also "aground, breaking up"); `lost with all hands`; and, only
      right after a vessel word (as "went down"), `overturns`,
      `overturned`, `overturning` and `(partially, partly, half) submerged`
      ("Migrant boat overturns", "Ferry partially submerged"; "Court
      overturned the ban on ferries" is not one);
    - in an OFFICIAL item's title or text, a sentence that speaks of a wreck
      (`wreck`, `wrecks`), "depth over" or "marked by" is no sinking now: a
      navigation warning about a standing wreck ("DANGEROUS WRECK, VESSEL
      SUNK IN ...") had become a sinking banner. A sinking announced in the
      same sentence as a wreck is missed; one in its own sentence is not.
  - It does NOT match, and the tests say so with made-up headlines: "Sinking
    freight rates squeeze owners", "Carrier sinks deal with rival",
    "Capsized plans for new terminal", "Ship sinks 10 % in value", "Shares
    in ferry operator sink", "Submarine cable cut near the strait",
    "Unsinkable demand for boxships", "Sinking fund for new tonnage", "Rates
    going down for tankers", "Stock listing for tanker owner", "Founders of
    tanker firm meet", "Owners abandon plans for ship order", "Tanker ran
    aground off Malta" (an accident, not a sinking), "Threat to sink ships
    in the strait" (a threat). It DOES match: "Bulk carrier sinks off
    Malta, crew rescued", "Cargo ship 'Silver Testwave' taking on water",
    "MV Testmoor Grace capsized near the port", "Ferry listing heavily after
    collision", "Crew abandon ship in the Bay of Biscay", "Trawler
    foundered in heavy seas", "Tanker aground and breaking up", "Fishing
    boat went down off Crete", "Tug sunk in the Kiel Canal".
- **With it**: a press headline tagged `sinking` is also tagged `accident`
  unless it is tagged `security` (a ship sunk in an attack). Any item
  tagged `sinking` has severity at least 2 (a sinking is something that
  has happened); an official item keeps a higher severity of its own.
  (The older `accident` words of "News" hold "sinks", "sank", "sunk" and
  "capsize...", so an attack headline with those words is still tagged
  `accident` by them: "Tanker sunk in missile attack" carries `sinking`,
  `security` and `accident`. The rule above only means that `sinking`
  itself adds no `accident` to an attack.) The official items looked at
  are those of kind `alert`, never `chokepoint`; their text is cut into
  sentences and each sentence is looked at on its own.

### Where it stands: `placement`

The best of these, in this order, and the item says which:

| `placement` | How | `located` | The window says |
|---|---|---|---|
| `source` | an official item whose service gave the position | `source` | "Position given by <source>" (as today) |
| `ship` | the headline names a ship (below) that the engine holds now, by exactly one held ship whose normalised name (as in "Search") equals the normalised name in the headline: its last known position | `ship` | "Position: last known position of SILVER TESTWAVE, 2 min old" |
| `headline` | a port, strait, canal or sea of `places.json` named in the headline, by the matcher of "Placing a press headline", that is not one of its approximate areas | `headline` | "Place named in the headline: Kiel Canal" |
| `area` | one of the approximate sea areas of `places.json` (the entries whose name ends "(approximate area)") named in the headline | `headline` | "Approximate sea area: Sea off Malta" |
| `list` | none of these | null | "In the list only: no position could be found" |

**A ship's name in a headline** is any of: a quoted name of one to four
words ('Silver Testwave', "Silver Testwave", with straight or curly
quotes); `MV`, `MT`, `MS`, `M/V`, `M/T`, `SS`, `FV` or `RV` followed by one
to four words written with a capital or in capitals ("MV Testmoor Grace");
a vessel word followed by one to three words written with a capital,
stopping at a word in lower case or at "in", "off", "near", "at"
("tanker Northern Tester"); or a run of two to four words in CAPITALS of
which one has four letters or more, in a headline that is not written all
in capitals ("SILVER TESTWAVE"). Two held ships of that name, or two names
in one headline that are both held, give no `ship` placement (when in
doubt, the next rule). REVIEWED: the engine holds only some of the world's
ships, so a name may belong to another ship than the one in the news ("ferry
Star sinks" was pinned to a tanker STAR on another ocean). So a name of ONE
word is taken only when the headline also names a place (`headline` or
`area` above) and the held ship is within 500 km of it
(`ONE_WORD_NAME_KM`); a longer name is not taken when the headline names a
place and the ship is more than 1,000 km from it (`NAMED_SHIP_KM`); and a
run of capitals at the very start of a headline that ends with ":"
("BREAKING NEWS: ...") is a label, not a name. A two-word name in a headline
with no place ("Ship carrying STAR BULK cargo sinks") can still be pinned
to a held ship of that name: see KNOWN-ISSUES. BUILT SO: the vessel-word form is used only in a
headline that does not write every longer word with a capital ("Tanker
Northern Tester Sinks Off Crete" gives no name: "Sinks Off" could not be
told from a name); every form stops at a small word (in, off, near, at,
on, as, after, and, with, for, to, from, is, has ...) or a word of the
sinking phrases; and a run of capitals that is only a common abbreviation
(US, UK, EU, UN, IMO, LNG, VLCC, TEU, AIS, MSC, OPEC ...) is no name. A
name is compared with the ships held by its normalised form, as in
"Search".

- **A ship placement is kept up.** It is worked out when the item is taken
  in and again every 15 seconds while the layer is on (`SHIP_PLACE_SECONDS`):
  the position follows the ship, and `rev` grows when it moved more than
  1 km or the placement changed (BUILT SO: for 10 seconds after the Ships
  layer is switched, while its ships come in, every second instead,
  `SHIP_QUICK_SECONDS`). A ship placement stays when the ship is no
  longer held (the Ships layer went off, or it stopped transmitting): it is
  then its LAST known position, and `ship_ts` says how old. An item placed
  by `headline`, `area` or `list` becomes a `ship` placement when the ship
  turns up.
- **An item not tagged `sinking`** has `placement`, `ship_id`, `ship_name`
  and `ship_ts` null and is placed exactly as before.

### The item, the routes and the message

- **The item** (row and full) gains `"sinking": true|false`,
  `"placement": "source|ship|headline|area|list" | null`, `"ship_id":
  "s:200000001" | null`, `"ship_name": "SILVER TESTWAVE" | null` and
  `"ship_ts": 1764599950.0 | null` (the last three only with `ship`).
  `located` may now also be `ship`; then `place` is the ship's name.
- **`ping`** is true for an item tagged `sinking` whenever it has a
  position, whatever its kind and tags. Such an item is NOT in `pins` (it is
  no news circle); it is in `sinkings`. `GET /api/news?map=1` gives every
  item with `ping` true, circles and sinkings alike; `tag=sinking` filters
  as any tag.
- **`sinkings`** in the `news` message: every item tagged `sinking` that
  has a position, newest first, at most 50:
  `SINK = [id, lat, lon, severity, kind, title, placement, ship_id]`
  (`title` cut to 120 characters, `ship_id` null unless `ship`).

### `--source fake`

The made-up news gains five items, complete with the others when the layer
is switched on (`fill`: they never flash). So `total` is 17.

| id | kind | Title | Source | Age | Tags | Sev. | Placement | `link_site` |
|---|---|---|---|---|---|---|---|---|
| `n:fake-press:0000000000d1` | press | Crew abandon ship as 'Silver Testwave' takes on water in the Bay of Biscay | Example Shipping Daily | 30 min | sinking, accident | 2 | `ship` at the fake ship SILVER TESTWAVE (45.80, -6.20) while the Ships layer is on; otherwise `headline`, Bay of Biscay (45.5, -4.5) | news.example.com |
| `n:fake-press:0000000000d2` | press | Tug capsizes and sinks in the Kiel Canal | Example Freight Wire | 3 h | sinking, accident | 2 | `headline`, Kiel Canal (54.17, 9.45) | freight.example.org |
| `n:fake-press:0000000000d3` | press | Fishing vessel foundered off Malta, four crew rescued | Example Shipping Daily | 8 h | sinking, accident | 2 | `area`, Sea off Malta (approximate area) (35.8, 14.8) | news.example.com |
| `n:fake-press:0000000000d4` | press | MV Testmoor Grace aground and breaking up; crew taken off | Example Freight Wire | 1 day | sinking, accident | 2 | `list` (no ship of that name is held, no place) | freight.example.org |
| `n:fake-alerts:0000000000d5` | alert | Navigation warning: vessel reported sinking south of Crete | Test alerts | 1 h | sinking, accident | 2 | `source`, 34.20, 24.80 (`place` null) | alerts.example.org |

The `text` of d5 is one paragraph beginning "This is made-up test data.";
its credit is "Test alerts (made-up data)". So, with News on: `total` 17;
`pins` still the seven circles of "News"; `sinkings` four (d1, d5, d2, d3,
newest first); tag counts sinking 5, strike 1, closure 0, port 2,
chokepoint 4, weather 2, security 0, accident 7, oil 1, trade 1, air 1,
other 0 (AMENDED, 4 December 2026: with a7, b4 and b5 of "News", `total`
20 and closure 1, security 1, other 1). With Ships switched on after
News, d1 moves to the ship within 15 seconds (`rev` 2; about a second as built). With Ships already on when
News is switched on, d1 is at the ship from the first message (`rev` 1).

### The window

- **The marker** (`src/news.ts`, rules in `src/newslogic.ts`): one per
  SINK, drawn in the news underlay ABOVE the news circles and under ships,
  planes and cameras: the glyph of a ship in distress (a hull heeled over
  on a wave line, `#i-sinking` in `index.html`, drawn on the map from the
  same shape), about 20 px, white on a disc of the sinking colour, and a
  ring of the same colour that grows from it and fades once every 4
  seconds (slower than the circles' 2.4 s, so that it reads as another
  thing). The colour is its own: a deep magenta, `SINKING` in `palette.ts`
  (`[214, 36, 150]`) and `--sinking` in `styles.css` (`#d62496`), used for
  nothing else. With reduced motion the ring stands still. Markers are
  never merged with circles; two sinkings within 12 px are drawn as one
  (the newest on top, both in its `mates`). Hover sends `news:hover` (its
  payload gains `sinking: boolean`; the card says "Sinking ship" and the
  placement words); a click sends `news:select` with `from: "map"`. A ship
  or plane directly under the pointer still wins (so a click on the
  sinking ship itself tracks the ship).
- **For tests** `window.__maats.news` gains `sinkings()`: the markers
  really drawn, `[{id, ids, lat, lon, placement, x, y}]`, and
  `sinkingMoving()`, how many rings move (0 with reduced motion).
- **As built in the window (decided there):** the disc is 10 px in radius
  (20 px across) with the glyph 17 px on it, the ring grows from the disc to
  30 px and fades in the first 72 % of its 4 seconds (the circles' curve,
  slowed), at most 12 rings move at once (the newest), and with reduced
  motion every marker has one still ring of 15 px. The pointer finds a
  marker within 14 px. The card says "Sinking ship" and a few words of the
  placement ("Place named in the headline", "Last known position of the
  ship", "Approximate sea area", "Position given by the source"). In the
  item view the kind line reads "Sinking ship. Press headline" (or
  "Official alert"). `#newsitem-ship` asks `GET /api/object/<ship_id>` once
  each time the item is shown to know whether the ship is held now; a
  `search:missed` for that ship greys it out too.
- **The News panel.** The filter chip `data-tag="sinking"` ("Sinking") is
  there whenever such an item is, first after "All". A row of a sinking item
  carries `data-sinking="true"`, the sinking glyph as `.news-pin` in the
  sinking colour and that colour on its left edge. "Most serious on the
  map" (`li.news-top`) now lists, first, the sinking items on the map
  (newest first, at most three), then the others as before (severity 3,
  then 2, newest first), five in all; its rows carry `data-sinking`. The
  item view: `#newsitem-kind` adds "Sinking ship" with the glyph;
  `#newsitem-place` gives the words of the table above (an `area` place
  without its "(approximate area)"); with `placement` `ship`,
  `#newsitem-ship` is a button "Track SILVER TESTWAVE" that sends
  `search:go` with `ship_id` and the item's position (hidden otherwise,
  and greyed out with the words "no longer transmitting" when the fleet
  does not hold that ship).
- **The window checks what arrives**: `cleanRow` accepts `located` `ship`,
  the five `placement` values and `sinking`; `cleanSinkings` drops a SINK
  without a valid id or a finite position; a `ship_id` must be `s:` and
  nine digits or it is null.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/news/sinking.py` (new: the words, the ship names in a headline), `engine/news/topics.py`, `engine/news/model.py` (the tag, the fields, `ping`, `SINK`), `engine/news/store.py` (placement and its upkeep against the world, `sinkings`, `tag=sinking`), `engine/news/places.py` (telling an approximate area from a place), `engine/news/fake.py` (d1 to d5), `engine/app.py` (the store is handed the world); tests `tests/engine/test_sinking.py` (new: the words with the headlines above and more, made up, both ways; ship names; the placement order with a made-up world), and the counts in `tests/engine/test_news_api.py` |
| Window | `src/news.ts` (the marker layer, `sinkings()`), `src/newslogic.ts` and its test (the tag, the placement words, `topRows`, `cleanSinkings`, the marker spots), `src/palette.ts`, `src/protocol.ts`, `src/ui/newspanel.ts`, `src/ui/hovercard.ts`, `window/index.html` (`#i-sinking`, `#newsitem-ship`), `window/styles.css`; tests: the sinking parts of `tests/window/alerts.test.mjs` and the counts in `tests/window/news.test.mjs` |

## Places and ship destinations

A ship's Destination row says where the ship is going in words a person
reads ("FIQKO - Koskela, Finland", "probably Estro, Spain") instead of only
the text the crew typed, and a click on it shows that place on the map.
The place names come from free lists that the user downloads once with a
tool. This section is the contract the engine side and the window side are
built against at the same time; where it and an older table above disagree
(routes, shapes, bus events, element ids, the order of Esc, the credits
panel's groups, the folders), this section is right. Every code, name and
position in its examples is made up.

- **Never invented.** A destination is read only from the text the crew
  typed and the lists on this PC. Nothing is guessed from the ship's course,
  no spelling is "corrected", and when the reading is unsure the text is
  shown as sent and cannot be clicked. The words the crew typed are always
  on show.
- **Nothing is asked online to read a destination.** The engine reads only
  the file on this PC (`places.sqlite`, below) and its own small tables. It
  never downloads the lists itself and never asks a place service. Only the
  tool, started by the user, downloads (see "Starting", AMENDED).
- **Without the download the app works as before,** plus one thing: a port
  code still gives its country ("FIQHV - Finland").

### The place lists: folder, tool, file

**Folder.** `<data folder>\places\` (so `%LOCALAPPDATA%\MAATS\places\`, or
under `MAATS_HOME`). Never inside the repository, never in git. It holds:

```
places/raw/<source id>/<file>   the files as downloaded (kept, so that a rebuild needs no internet)
places/places.sqlite            the one search file the engine opens
places/places-new.sqlite        only when a new build could not replace places.sqlite (the app had it open)
places/places-building.sqlite   only while the tool is building
places/get_places.lock          only while the tool runs (added by the fixer)
```

**The tool: `tools/get_places.py`** (new, beside `tools/get_pack.py`; run
with the project's Python, `.venv\Scripts\python.exe tools\get_places.py`,
from the repository folder). It puts the repository folder on `sys.path`
and uses `engine.user_agent()`, `engine.config.data_home()` and nothing
outside the standard library and the project's own pinned packages.

| Command | What it does |
|---|---|
| `get_places.py` | downloads what is missing or older than 30 days, then builds `places.sqlite` |
| `get_places.py --refresh` | downloads every file again, then builds |
| `get_places.py --dry-run` | asks each file's size once (one `HEAD` each; Wikidata is not asked) and says what a run would fetch; writes nothing |
| `get_places.py --build-only` | builds from the files already in `raw\`, asks nobody |
| `get_places.py list` | says what is installed (from the file's `meta` table), asks nobody |
| `--base-url http://127.0.0.1:<port>/` | TESTS ONLY: every file is fetched from that one host at `<source id>/<file>`, and the Wikidata query is sent to `<base>wikidata/sparql`. Refused (exit 2) unless the host is `127.0.0.1` or `localhost` |

**What it downloads** (checked on 2 December 2026, see "What was checked"):

| Source id | File(s) | Address | Size | Terms | Used for |
|---|---|---|---|---|---|
| `geonames` | `cities1000.zip`, `countryInfo.txt`, `admin1CodesASCII.txt` | `https://download.geonames.org/export/dump/<file>` | 11,110,371 + 32,112 + 151,571 bytes | CC BY 4.0, "as is"; the credit "GeoNames" must be shown | towns and cities (172,233 on 2 December 2026; the readme still says about 130,000) with country and region; regions' names |
| `wikidata` | `locode.csv` (the answers of the questions below, put together), and `locode.missing` while a part is missing | `https://query.wikidata.org/sparql` | 4.3 MB (measured 2 December 2026: 45,869 codes) | CC0 | port codes (UN/LOCODE, property P1937) with a name, a point and whether the item is a port |
| `ourairports` | `airports.csv`, `regions.csv`, `runways.csv` (added 7 December 2026) | `https://davidmegginson.github.io/ourairports-data/<file>` | 12,767,386 + 485,265 bytes, and about 4 MB | public domain | airports (large, medium and small airports and seaplane bases; closed ones, heliports and balloon ports are left out; never matched to a ship's destination); their facts and runways for the airport card (see "Ports and airports on the map") |
| `naturalearth` | `ne_10m_ports.geojson`, `ne_50m_admin_0_countries.geojson`, `ne_10m_geography_marine_polys.geojson` | `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/<file>` (pinned to the v5.1.2 tag) | 279,075 + 3,083,490 + 1,692,635 bytes | public domain, "No permission is needed" | 1,081 ports with a size rank; a box per country; seas (stored now for later rounds) |

About 33.6 MB plus 4.3 MB from Wikidata in all, once (measured 2 December
2026), and since 7 December 2026 about 4 MB more for `runways.csv`: about
42 MB in all. NOT used: the World Port Index (its host
`msi.nga.mil` did not resolve on 2 December 2026; the tool does not ask it in
this round and a later round adds it when it answers), and the UN's own
UN/LOCODE file (its terms contradict themselves; never fetched, never
built from).

**How politely.**

- One request at a time, at least 1 s apart; every request sends
  `engine.user_agent()`, and the Wikidata query
  `engine.user_agent(with_address=True)` (the project's public address, as
  Wikimedia asks). Nothing about the user is sent.
- Each file goes to `<file>.part` first and is renamed only when it is
  complete (its length equal to `Content-Length` when the server gave one; a
  zip must open). A file that fails is not asked again in that run: the run
  goes on without it and says so at the end ("GeoNames: failed (timed out);
  run the tool again later"). Never a retry loop.
- **Wikidata** (CHANGED by the engine builder, 2 December 2026: the one
  whole query of the first version never answered; see below). At most 7
  questions a run, one at a time, each asked once, with `Accept: text/csv`;
  an answer may take up to 75 s:

  1. **The port test**, once for every coded item:

     ```
     SELECT DISTINCT ?item WHERE {
       ?kind wdt:P279* wd:Q44782 .
       ?item wdt:P31 ?kind .
       ?item wdt:P1937 [] .
     }
     ```

  2. **The code list in six parts** by the code's first letter, 5 s apart:
     A-C, D-E, F-G, H-L, M-S, T-Z (`FILTER(STRSTARTS(?code, "D") ||
     STRSTARTS(?code, "E"))` after the first line):

     ```
     SELECT ?item ?code ?name ?coord ?cc WHERE {
       ?item wdt:P1937 ?code .
       OPTIONAL { ?item rdfs:label ?name . FILTER(LANG(?name) = "en") }
       OPTIONAL { ?item wdt:P625 ?coord . }
       OPTIONAL { ?item wdt:P17 ?country . ?country wdt:P297 ?cc . }
     }
     ```

  `locode.csv` holds the parts' rows with a sixth column `port`, `true` for
  an item the port test named. A question that runs out of time (an HTTP
  500, 502, 503 or 504, the service's own timeout words in the answer, or no
  whole answer within 75 s) or whose answer is empty (the port test) or not
  CSV with exactly its columns is NOT asked again in that run; the end of the
  run names it ("Port codes starting with D to E are missing; run the tool
  again later") and `locode.missing` keeps it (`DE`, `ports`). A refusal or
  no connection at all (any other HTTP error, a name that does not resolve)
  stops the Wikidata questions for that run. The NEXT run asks only what
  `locode.missing` names (the port test always comes with a part, as the
  port column is filled from it) and keeps the rows already there. Rows whose
  code is not five characters of A-Z and 2-9 are dropped.

  Why it changed, measured on 2 December 2026 (11 Wikidata requests in all,
  never in a loop): the contract's first query, one question with the port
  test item by item (`BIND(EXISTS { ?item wdt:P31/wdt:P279* wd:Q44782 } AS
  ?port)`), answered HTTP 504 after about a minute; the same with the port
  test as an inner question answered 500; of its six parts (A-C, D-G, H-L,
  M-P, Q-S, T-Z, each with that inner question) D-G answered 504 and the
  other five 8,552, 8,154, 2,822, 1,282 and 12,488 rows in 311 s in all. The
  port test alone then gave 947 items, and D-E and F-G 12,087 and 2,261
  rows, in 50 s for the three. So the whole list is no longer asked at all,
  the heaviest part is cut in two, and the port test is asked once.
- **Exit code:** 0 when `places.sqlite` (or `places-new.sqlite`) was built,
  even with a source missing; 1 when nothing could be built (no source at
  all); 2 for a wrong command. Its lines are plain words for a person.

**Building.** Into `places-building.sqlite`; when it is complete the tool
writes `meta.complete = 1` and moves it over `places.sqlite`. When that
fails because Planeteer - MAATS has the file open, it keeps the build as
`places-new.sqlite` and says "Close Planeteer - MAATS and start it again: the
new lists are used from then". The engine, when it starts, first moves a
`places-new.sqlite` whose `meta.complete` is 1 over `places.sqlite`.

**`places.sqlite`, schema 1** (SQLite, built with the standard library):

| Table | Columns | Meaning |
|---|---|---|
| `meta` | `key TEXT PRIMARY KEY, value TEXT` | `schema` = `1`; `complete` = `1`; `built` (UTC, ISO 8601); per source `source:<id>` = `ok <date of the file>` or `missing: <why>`; `wikidata_missing` = what is missing of Wikidata's list, as in `locode.missing` (`DE FG`, `ports`), or empty |
| `country` | `cc TEXT PRIMARY KEY, west, south, east, north REAL` | a box per country from Natural Earth (west greater than east across the 180 degree line); null box when Natural Earth has none |
| `region` | `code TEXT PRIMARY KEY, cc TEXT, name TEXT` | regions by GeoNames' admin1 code (`FI.18`) and by OurAirports' ISO code (`US-TX`), as given |
| `place` | `id TEXT PRIMARY KEY, kind TEXT, name TEXT, cc TEXT, region TEXT, lat REAL, lon REAL, port INTEGER, size INTEGER, src TEXT` | one row per place. `kind`: `town`, `port`, `airport`, `sea`. `port` 1 for a Wikidata item that the port test named and every Natural Earth port. `kind` of a Wikidata item: `port` when `port` is 1, else `town` (whatever it is: a town, a terminal, an airport that carries the code). `name` of a Wikidata item with no English name: null. `size`: a town's population, a Natural Earth port's rank turned into "bigger is larger", else null. `cc` of a Natural Earth port: the country of the nearest GeoNames town within 100 km, else null |
| `name` | `key TEXT, place_id TEXT` (index on `key`) | every way a place is written, normalised (below): its name, GeoNames' ASCII name and its alternate names written in Latin letters (4 characters or more once normalised); for a port also its name without "Port of" in front or "Port", "Harbour", "Harbor" behind ("Port of Testhaven" is also `TESTHAVEN`, "Harjuvik Harbour" also `HARJUVIK`; a leading "Port" alone stays: Port Said is not `SAID`) |
| `locode` | `code TEXT, place_id TEXT, PRIMARY KEY (code, place_id)` | five characters, no space (`NLQTH`); one code may sit on several items (a town and its port) |

Place ids: `g:<GeoNames id>`, `q:<Wikidata Q number>` (`q:1757`),
`n:<Natural Earth ne_id>`, `a:<OurAirports ident>`; `c:<cc>` for a country.
Later rounds keep these ids (search, port cards, favourites) and may add
tables; a change to these tables raises `schema`.

**Normalised** (for `name.key` and for reading): accents removed (Unicode
NFKD), upper case, every character that is not A-Z or 0-9 a space, spaces
squeezed, trimmed. "Saint-Test Éclair" is `SAINT TEST ECLAIR`.

**The engine: `engine/placedb.py`** (new). At start the engine opens
`places.sqlite` ONCE, read-only (`mode=ro`), and keeps it open for its
whole life; it is never written by the engine. A file that is missing, that
is not schema 1, or whose `meta.complete` is not 1 is not used (one log
line), exactly as if there were none. With `--source fake` the engine never
opens the downloaded file: it builds the made-up list (below) in memory,
with the same tables. The size estimate was 30 to 60 MB; a lookup must take
under 5 ms. MEASURED with the real lists (2 December 2026): the file is
71.2 MB (GeoNames now holds 172,233 towns with their other names), built in
about 20 s; opening it takes 1 to 2 ms; one whole reading of a destination
takes 1.5 ms (median of 24 typical texts), the slowest 4 to 8 ms (a name
read for the first time); the towns near a point 0.6 to 0.9 ms; a name 0.05
to 0.1 ms.

**`GET /api/state` gains `places`:**

```
places = {"lists": "full" | "fake" | "none", "built": "2026-12-02T14:03:00Z" | null,
          "partial": false | true,
          "credits": [CREDIT, ...]}
CREDIT = {"id": "geonames", "credit": "GeoNames", "link": "https://www.geonames.org/",
          "licence": "CC BY 4.0",
          "credit_detail": "Town and city names: GeoNames (geonames.org), licence CC BY 4.0"}
```

`lists` is `full` with the downloaded file open, `fake` with `--source
fake`, `none` otherwise (then `built` is null and `credits` empty).
`partial` (added by the fixer) is true only with `full` when part of the
lists did not arrive: `meta.wikidata_missing` is not empty, or GeoNames or
Wikidata is not `ok`. With
`full`, `credits` holds, in this order: GeoNames (above; required by its
licence), then `{"id": "wikidata", "credit": "Wikidata", "credit_detail":
"Port codes: Wikidata, CC0", "link": "https://www.wikidata.org/", "licence":
"CC0"}`, `{"id": "naturalearth", "credit": "Natural Earth", "credit_detail":
"Ports and country outlines: Natural Earth, public domain", "link":
"https://www.naturalearthdata.com/", "licence": "public domain"}` and
`{"id": "ourairports", "credit": "OurAirports", "credit_detail": "Airports:
OurAirports, public domain", "link": "https://ourairports.com/data/",
"licence": "public domain"}`, each only when its source is `ok` in `meta`.
With `fake`: one entry `{"id": "fake-places", "credit": "", "credit_detail":
"", "link": "", "licence": null}`. It does not change while the engine runs
(a new download is used from the next start), so it is not in the `status`
message.

### Reading the destination text (`engine/destination.py`)

The engine reads the value of the record's own "Destination" row (as the
ship's sources give it today, already tidied by `ais.clean_text`), with the
ship's last position and speed. Steps:

1. **Tidy.** Normalised as above, except that `>`, `/`, `=`, `-`, `,` and
   `'` are kept for the splitting. When nothing is left at all, `to` is
   unread with `text` the raw text.
2. **Split** into parts at `>` (also written `>>`, `->`, `=>`), at `/`, at
   the words ` TO ` and ` VIA `, and at `-` ONLY when it has a space on both
   sides (`FI QHV - FI QKO`) or when both sides are whole codes
   (`EEQOT-FIQHV`). Otherwise the text stays whole: `ST-KALIMERA` and
   `FI-QHV` are not cut. The LAST part (that is not a ` VIA ` part) is where
   the ship is going (`to`); the FIRST part, when there are two or more, is
   where it came from (`from`). A part after ` VIA ` is a place on the way
   and never `to` or `from` (`HARJUVIK VIA KOSKELA` goes to Harjuvik). Empty
   parts, and (added when the halves were joined: live, "N/A" was shown as
   going to "A", from "N") parts with fewer than two letters, are dropped.
   A TWO-WAY sign (`<>`, `<=>`, `<->`, any `<` and `>` with only `-` or `=`
   between them) also cuts, and marks the text two-way: see "Two-way texts"
   under "Changed by the fixer" below.
3. **Not a place.** A part that is one of these, as a whole, is left unread:
   `FOR ORDERS`, `ORDERS`, `TBA`, `TBN`, `TBC`, `SEA`, `AT SEA`, `FISHING`,
   `FISHING GROUNDS`, `PATROL`, `SURVEY`, `SEA TRIALS`, `TRIALS`, `DREDGING`,
   `TOWAGE`, `HARBOUR TOWAGE`, `PILOTAGE`, `SAR`, `ANCHORAGE`, `OPL`, `NONE`,
   `NIL`, `NA`, `UNKNOWN`, `TEST`, `ROUTE`, and (added by the engine builder,
   all seen typed) `FOR ORDER`, `AWAITING ORDERS`, `TBD`, `FISHING GROUND`,
   `RESEARCH` (live, "RESEARCH" was read as a town in Australia), and any part
   with no letter, which is dropped at step 2 (the
   list lives in `destination.py` and may grow; a word is only ever added
   because crews really type it as "no port").
4. **A port code** is a part shaped `AAXXX`, `AA XXX` or `AA-XXX`, where
   `AA` is a real two-letter country (one the country table knows, below)
   and `XXX` three of A-Z and 2-9. Also a shorthand from
   `engine/data/shorthand.json` (ours, written by hand: `{"R'DAM": "NLRTM",
   ...}`, a few dozen common ones), which counts as the spaced form.
   - **In the code table** (`locode`): read, `sure`. When the code sits on
     several items: the point is a port item's when there is one, else the
     item in the code's own country, else the item with the lowest Q
     number. The `name` (the town), CHANGED by the engine builder because
     "the nearest town" named Rotterdam's port after a suburb and CNSHA
     after an airport's village: (a) a GeoNames town (`g:`) of the code's
     country within 30 km of the point whose name is the name of one of the
     code's items that is no port (NLRTM: "Rotterdam"; NLQTH: "Testhaven");
     else (b) the nearest GeoNames town of the code's country within 30 km,
     unless a town of 100,000 people or more and at least five times the
     nearest one's size is also within 30 km, which then names it
     (ADDED by the fixer, before this big-neighbour rule: a GeoNames town of
     the code's country within 30 km whose whole name stands in the name of
     one of the code's items, the biggest such town: "Port of Felixstowe" is
     Felixstowe, not Ipswich; words such as PORT, NEW, SAINT, BAY, HILL never
     count) (EEQOT:
     "Lahtla"; CNSHA, whose only item is an airport: "Shanghai"); else (c) the
     name of the code's item that is no port; else (d) the item's own name
     (SGQSM: "Port Sandmere"), or none (then the label is `<CODE> -
     <country>` with the point). `region` is the region of the nearest
     GeoNames town of the code's country within 30 km. `place` is the port
     item's name when it differs from `name`, else null.
   - **A bare `AAXXX` in the code table that is ALSO the name of a place**
     (added by the engine builder: live, "AUGST" is a code in Australia and
     a village on the Rhine): read both; the one less than half as far from
     the ship as the other wins, as `probably`; when neither is, unread.
   - **Not in the table, or no table:** the country only (`kind`
     `country`, no point, never clickable): `sure` for a shorthand, and for
     the spaced or dashed form when there is NO table; `probably` for the
     spaced or dashed form not in a table (CHANGED by the fixer: a code the
     table does not hold may be no code) and for the bare `AAXXX`. A spaced
     or dashed form not in the table is left UNREAD when its three letters
     are a word crews type (`CREW_WORDS`: SEA, ETA, ETD, TOW, ANC, OPL, TBA,
     TBN, TBC, TBD, ORD, DES, ARR, DEP, BER, POB, NIL, NON, ANY, ALL, FOR,
     THE, AND, VIA) or its two letters a short English word that is also a
     country (TO, NO, AT, IN, BY, MY, SO): "TO SEA" was shown as "TOSEA -
     Tonga", sure.
   - **A country's name is never a code** (added by the fixer): a bare
     word that is a country's name (`LIBYA`, `NIGER`, `SAMOA`, `CHINA`) is
     read as a name (step 5, which keeps it unread unless a place has that
     name in that country), never as the country of its first two letters
     ("LIBYA - Liechtenstein" was shown).
   - **A code followed by its own name** (added by the fixer): `EETLL
     TALLINN`, `FI QHV HARJUVIK` read as the code, `sure`, when the words
     after the code are the name of one of its items or of its town, or of
     a place of that name within 30 km of its point. Anything else after a
     code is read as a name (step 5).
   - **Five-letter names.** A bare `AAXXX` that is NOT in the code table but
     IS the name of a place is a name, not a code (step 5): `ESTRO` is the
     town Estro, not "Spain". (The same for a spaced `AA XXX` that is a
     place's name as a whole, such as a "LA PAZ".) Without the download, a
     bare `AAXXX` that is a name in `engine/data/places.json` (a name, an
     alternative name, or the name without "Port of") OR in the short list
     `FIVE_LETTER_NAMES` in `destination.py` is left unread: `DOVER` is never
     the Dominican Republic, `GENOA` never Georgia, `LAGOS` never Laos.
     (CHANGED: places.json turned out not to hold DOVER or TOKYO, only "Dover
     Strait"; so `destination.py` holds a hand list of about 80 well-known
     five-letter port and town names whose first two letters are a
     country: DOVER, TOKYO, BREDA, MALMO, CADIZ, ...; the fixer added 40
     more that a review found read as a country: PERTH, GALLE, GABES,
     PEMBA, BONNY, AMUAY, ...)
5. **A plain name** (only with the lists, and only with the ship's
   position). A trailing country, written as its two letters or its name
   after a comma or a space (`BRINDLEMOUTH, US`, `BRINDLEMOUTH UNITED
   STATES`, also `USA`, `UK`, `UAE`, `HOLLAND` and a few more), is taken off
   and kept as a filter; a text that is a country's name alone
   (`SINGAPORE`) is looked up among that country's places only. A leading
   "PORT OF" is taken off. The rest is looked up by `name.key` (and, when
   nothing has that name and it starts with `ST ` or `STE `, with `SAINT `
   or `SAINTE ` written out: `ST-NAZAIRE`). Added by the engine builder
   after the live trial, all to prefer silence:
   - two letters after a SPACE that name no place of that country were what
     is left of a word cut at 20 characters (`ROTTERDAM PRINSES AM`, `AM`
     being Armenia): the text is read as it is, without a filter. After a
     comma (`CAMERON, LA`) the filter stays, and finds nothing: unread;
   - when the whole text names nothing, its first two words, then its first
     word (4 letters or more, not a word of step 3), are tried, but only as
     a PORT or a town of 50,000 people or more, and only within 500 km of
     the ship (`ROTTERDAM BOTLEK BO` is Rotterdam; `NELSON MANDELABRUG`, a
     bridge in Rotterdam, is not Nelson in New Zealand);

   Then:
   - **ports first** (`port` = 1); only when no port has the name, towns
     (`kind` `town`). Airports and seas never. But (added by the fixer) when
     a town of that name lies less than half as far from the ship as the
     nearest port of that name, and more than 100 km from that port, the
     part is left unread ("NEWCASTLE" in the North Sea was Newcastle,
     Australia, 16,700 km away);
   - the place NEAREST to the ship wins;
   - when the group holds places in more than one country and the nearest
     in another country is less than twice as far as the nearest, the part
     is left unread (too unsure to point at); the same (added) for a place
     of the same country that lies more than 100 km from the nearest one and
     less than twice as far from the ship (Portland in Maine and in Oregon);
   - a TOWN (no port has the name) more than 1,500 km from the ship is left
     unread (added: live, "THAMES" was found only as a town in New Zealand);
     a port may be far, as ships sail far;
   - two places of the name within 30 km of each other are one place
     whatever country a list gave each (added by the fixer: Natural Earth's
     Algeciras point is tagged Gibraltar);
   - `probably`, always; `sure` only when the text named the country and
     exactly one place of that group has the name in that country (places
     within 30 km of each other count as one: a town and its own Wikidata
     item), and never when the place's name is the country's own name
     ("PANAMA", "SINGAPORE", even "SINGAPORE, SG": added by the fixer; a
     ship that typed "PANAMA" may be going through the canal);
   - the country is that of a GeoNames town of that name within 30 km of
     the point when there is one, else the place's own (added by the fixer:
     "Algeciras, Gibraltar" was shown); a place named as its country is
     written once ("Singapore (SGSIN)", "SGSIN - Singapore");
   - `name`: a GeoNames town of that name within 30 km of the point ("Port
     of Testhaven" lies by the town Testhaven), else the place's own name;
     `region` that town's region; `code` a code of that place, else of an
     item of the same name within 30 km (a town's own Wikidata item), the
     first in A-Z order, or null.
6. **Anything else** is left unread: `conf` null, only `text` filled in.

**Country names**, with or without the download, come from
`engine/data/mid.json`, which gains the 20 codes it lacks and one plain name
for a code it only names with a bracket. These go in as keys `cc:<code>`
(the ship flags only ever look up three digits, so they are not disturbed):
AQ Antarctica, AX Åland Islands, BL Saint Barthélemy, BQ Caribbean
Netherlands, BV Bouvet Island, EH Western Sahara, GG Guernsey, GS South
Georgia and the South Sandwich Islands, GU Guam, HM Heard Island and
McDonald Islands, IM Isle of Man, IO British Indian Ocean Territory, JE
Jersey, MF Saint Martin, NF Norfolk Island, SJ Svalbard and Jan Mayen, SX
Sint Maarten, TK Tokelau, UM United States Minor Outlying Islands, YT
Mayotte, and TF French Southern Territories. The name of a code is its
`cc:` entry, else the first name of that code in the file without a bracket
("Portugal", "United States"). "A real two-letter country" means one of
these 250 codes (`AC` Ascension included).

**The words.** `label` is what the details row shows, without "probably":

| The crew typed | `label` |
|---|---|
| a code (or a shorthand), found | `<CODE> - <name>, <country>`: "FIQKO - Koskela, Finland" |
| a name, found | `<name>, <country>`, then ` (<CODE>)` when the place has a code: "Testhaven, Netherlands (NLQTH)" |
| a code, country only | `<CODE> - <country>`: "FIQHV - Finland" (the code always written without its space or dash) |
| unread | null |

`km` is the great-circle distance from the ship's last position (in this
answer) to `to`'s point, one decimal; null when `to` has no point. `hours`
is `km / (speed_kn * 1.852)`, one decimal, only when `km` is known and the
ship's `speed_kn` is 1 or more; null otherwise. Both say nothing about the
sea route.

The reading of a text (steps 1 to 4) may be kept in memory, at most 5,000
texts; the choice of place (step 5), `km` and `hours` are worked out for
each answer, because they depend on where the ship is.

**Examples**, all with the made-up list of `--source fake` (below) unless
"no lists" is said:

| Text | Ship at | Result |
|---|---|---|
| `NLQTH` | anywhere | to: code NLQTH, `sure`, name Testhaven, place "Port of Testhaven", Netherlands, the port's point; label "NLQTH - Testhaven, Netherlands" |
| `NL QTH`, `NL-QTH` | anywhere | the same |
| `FI QHV > FI QKO` | 60.15, 24.95 | to: "FIQKO - Koskela, Finland", `sure`; from: "FIQHV - Harjuvik, Finland", `sure`; km about 115 |
| `EEQOT-FIQHV` | anywhere | cut at the dash (two codes); to: "FIQHV - Harjuvik, Finland"; from: "EEQOT - Lahtla, Estonia", place "Old Test Harbour" (its name is no town: the nearest town names it) |
| `SG QSM` | 1.20, 103.90 | to: "SGQSM - Port Sandmere, Singapore", `sure` (no town within 30 km: the port names itself) |
| `ESTRO` | 45.80, -6.20 | not a code (not in the table) but a name: to: "Estro, Spain", `probably`, km about 1,075 |
| `ESTRO` | 6.0, 3.0 | Estro is a town (no port of that name) about 2,600 km away: unread |
| `ESTRO` | no lists | not a name in places.json: country only, "ESTRO - Spain", `probably`, not clickable |
| `DOVER` | no lists | a name in `FIVE_LETTER_NAMES`: unread |
| `FIQHV` | no lists | "FIQHV - Finland", `probably`, not clickable |
| `FI QHV` | no lists | "FIQHV - Finland", `sure`, not clickable |
| `DEQZZ` | anywhere | not in the table, no place of that name: "DEQZZ - Germany", `probably`, not clickable |
| `DE QZZ` | anywhere | "DEQZZ - Germany", `probably` (CHANGED by the fixer: a table that does not hold it), not clickable |
| `DE QZZ` | no lists | "DEQZZ - Germany", `sure`, not clickable |
| `TO SEA`, `NO-ETA`, `US TBA` | anywhere, or no lists | a crew phrase, not a code: unread |
| `LIBYA` | anywhere, or no lists | a country's name, no place of that name: unread |
| `QUELLBURY` | 52.0, 3.0 | a port in Australia, and a town in England much nearer: unread |
| `QUELLBURY` | -30.0, 155.0 | "Quellbury, Australia", `probably` |
| `MARVALLA` | 36.0, -5.5 | the port point is tagged GI, the town Marvalla beside it is in Spain: "Marvalla, Spain", `probably` |
| `DEQKM` | anywhere | "DEQKM - Kleinmünde, Germany" (the town in the port's name, not the big city Grosstadt) |
| `DEQTF` | anywhere | "DEQTF - Grosstadt, Germany" (an airfield whose name holds no town: the big city within 30 km) |
| `DEQKM KLEINMUNDE` | anywhere | the code and its own name: "DEQKM - Kleinmünde, Germany", `sure` |
| `EEQOT<>FIQHV` | 59.8, 24.85, 12 kn, course 185 | two-way, heading south: to "EEQOT - Lahtla, Estonia", from Harjuvik, both `probably`; `two_way` "course" |
| `EEQOT<>FIQHV` | moored, or course across | two-way, unsure: both ends `probably`, `km` and `hours` null, `two_way` "unsure" (nothing to click) |
| `TESTHAVEN` | 52.0, 3.0 | a port's name (without "Port of"): "Testhaven, Netherlands (NLQTH)", `probably` |
| `KALIMERA` | 38.0, 24.0 | no port of that name, one town: "Kalimera, Greece (GRQKM)", `probably` |
| `BRINDLEMOUTH` | 52.0, 2.0 | two ports of that name; the British one is much nearer: "Brindlemouth, United Kingdom", `probably` |
| `BRINDLEMOUTH` | 45.0, -35.0 | the American one is less than twice as far as the British one: unread |
| `BRINDLEMOUTH, US` | 45.0, -35.0 | the country is named and one port matches: "Brindlemouth, United States", `sure` |
| `HARJUVIK VIA KOSKELA` | anywhere | to Harjuvik (the VIA part is on the way): "Harjuvik, Finland (FIQHV)", `probably`; from null |
| `ST-KALIMERA` | anywhere | not cut (neither side a code, no spaces); no place of that name, nor of "SAINT KALIMERA": unread |
| `TESTHAVEN NORTH BA` | 52.0, 3.5 | nothing has the whole name, `BA` is no country with such a place: the first word is a port within 500 km: "Testhaven, Netherlands (NLQTH)", `probably` |
| `TESTHAVEN NORTH BA` | 20.0, 60.0 | the same port, but too far for a reading by first words: unread |
| `KALIMERA EAST` | 38.0, 24.0 | the first word is only a small town: unread |
| `BRINDLEMOUTH, FI` | 52.0, 2.0 | no Brindlemouth in Finland: unread |
| `R'DAM` | anywhere | the shorthand NLRTM, not in the made-up table: "NLRTM - Netherlands", `sure`, not clickable |
| `FOR ORDERS`, `TBA`, `SEA TRIALS` | anywhere | not a place: unread |
| `QQABC` | anywhere | QQ is no country and no place has that name: unread |
| `XX XXX>?? ???` | anywhere | `?? ???` holds no letter and is dropped; `XX XXX` is no code (XX is no country) and no name: to unread, from null |
| no Destination row | | `destination` null |

### The destination in `GET /api/object/<id>`

The answer gains `destination`, beside everything it has today. The
"Destination" row of `fields` stays exactly as it is (the raw text), for
older windows and tests.

```
destination = null                      a plane (a later change may read plane destinations), or a ship with no Destination row
  | {"raw": "FI QHV > FI QKO",          the Destination row's value, exactly
     "to": READING,                     the place it is going to
     "from": READING | null,            only when the text names two places
     "km": 114.2 | null, "hours": 11.4 | null,
     "lists": "full" | "fake" | "none", which list read it (as in /api/state)
     "partial": false | true,           added by the fixer: as in /api/state
     "two_way": null | "course" | "unsure"}  added by the fixer: see "Two-way texts"
READING = {"text": "FI QKO",            the part of raw this reading is of, as typed
           "conf": "sure" | "probably" | null,     null: unread, and everything below is null
           "label": "FIQKO - Koskela, Finland" | null,
           "code": "FIQKO" | null, "name": "Koskela" | null, "place": "Port of Koskela" | null,
           "region": "Uusimaa" | null, "country": "Finland" | null, "cc": "FI" | null,
           "kind": "port" | "town" | "country" | null,
           "id": "q:9000104" | null, "lat": 60.45 | null, "lon": 26.95 | null}
```

(AMENDED 7 December 2026, "Ports and airports on the map": a plane has a
destination too. `destination` is null for a plane only when it is hidden
or no route of it is known; a plane's answer carries `"planned": true`
(left out for a ship), its `two_way` is always null and it has no "as sent"
text; READING's `kind` may also be `"airport"`.)

`kind` is `port` when the point is a port item's, `town` when it is a
town's, `country` for a country-only reading (no point), and `airport` for
the end of a plane's planned route (a plane's `from` is its departure
airport). A reading is
**clickable** when `conf` is not null and `lat` and `lon` are numbers.
Nothing is asked online for it; the answer is not slower by more than a few
milliseconds.

### `--source fake`: the made-up list and the made-up destinations

The made-up list is `engine/data/fake_places.json` (written by hand, every
name made up, the positions next to the fake fleet's own ports), loaded into
memory with the tables of `places.sqlite`:

| id | kind | name | cc | lat | lon | port | code |
|---|---|---|---|---|---|---|---|
| `g:9000001` | town | Testhaven | NL | 51.92 | 4.30 | | |
| `q:9000101` | port | Port of Testhaven | NL | 51.95 | 4.05 | 1 | NLQTH |
| `q:9000102` | town | Testhaven | NL | 51.92 | 4.30 | | NLQTH |
| `g:9000002` | town | Harjuvik | FI | 60.17 | 24.94 | | |
| `q:9000103` | port | Harjuvik Harbour | FI | 60.16 | 24.96 | 1 | FIQHV |
| `g:9000003` | town | Koskela | FI | 60.47 | 26.92 | | |
| `q:9000104` | port | Port of Koskela | FI | 60.45 | 26.95 | 1 | FIQKO |
| `g:9000004` | town | Lahtla | EE | 59.44 | 24.73 | | |
| `q:9000105` | port | Old Test Harbour | EE | 59.45 | 24.77 | 1 | EEQOT |
| `q:9000106` | port | Port Sandmere | SG | 1.26 | 103.82 | 1 | SGQSM |
| `g:9000005` | town | Kalimera | GR | 37.95 | 23.64 | | |
| `q:9000107` | town | Kalimera | GR | 37.95 | 23.64 | | GRQKM |
| `g:9000006` | town | Estro | ES | 36.14 | -5.44 | | |
| `g:9000007` | town | Brindlemouth | GB | 51.96 | 1.35 | | |
| `n:9000201` | port | Brindlemouth | GB | 51.95 | 1.32 | 1 | |
| `g:9000008` | town | Brindlemouth | US | 40.68 | -74.02 | | |
| `n:9000202` | port | Brindlemouth | US | 40.67 | -74.05 | 1 | |
| `n:9000203` | port | Quellbury | AU | -33.6 | 151.5 | 1 | |
| `g:9000009` | town | Quellbury | GB | 53.2 | 0.2 | | |
| `n:9000204` | port | Marvalla | GI | 36.16 | -5.38 | 1 | |
| `g:9000010` | town | Marvalla | ES | 36.18 | -5.43 | | |
| `g:9000011` | town | Grosstadt (600,000 people) | DE | 53.45 | 8.75 | | |
| `g:9000012` | town | Kleinmünde (3,000 people) | DE | 53.62 | 8.52 | | |
| `q:9000108` | port | Port of Kleinmünde | DE | 53.61 | 8.53 | 1 | DEQKM |
| `g:9000013` | town | Dorfheim (2,000 people) | DE | 53.50 | 8.62 | | |
| `q:9000109` | town | Testfeld Airfield | DE | 53.49 | 8.63 | | DEQTF |

(The last nine rows were added by the fixer, for the cases of "Changed by
the fixer"; `fake_places.json` may give a town's `size`.) Regions are null;
the country table has no boxes. `places.lists` is `fake`
and the credits panel shows the "Test data" line for it.

The fake fleet's Destination rows become made-up texts (none of the real
port names it uses today):

- **The four fixed ships**, always: SILVER TESTWAVE `ESTRO`; NORTHERN TESTER
  `SG QSM`; TESTWAVE PILOT `FI QHV > FI QKO`; ST. TEST-ÉCLAIR `FOR ORDERS`.
- **Every other ship**, picked by the seeded generator: about one in five
  has no Destination row at all (as real feeds); a ship whose lane ends, or
  which lies, at a fake port with a made-up place beside it gets a text that
  names that place (Rotterdam: `NLQTH`, `NL-QTH` or `TESTHAVEN`; Helsinki:
  `FIQHV`, `EEQOT-FIQHV` or `HARJUVIK VIA KOSKELA`; Piraeus: `KALIMERA` or
  `GRQKM`; Singapore: `SGQSM`; Algeciras: `ESTRO`; Felixstowe:
  `BRINDLEMOUTH`; New York: `BRINDLEMOUTH, US`); the others one of
  `ST-KALIMERA`, `DEQZZ`, `DE QZZ`, `R'DAM`, `QQABC`, `TBA`, `SEA TRIALS`,
  `XX XXX>?? ???`. Added by the fixer: Helsinki also `EEQOT<>FIQHV`;
  Algeciras also `MARVALLA`; Bremerhaven `DEQKM`, `DEQTF` or `DEQKM
  KLEINMUNDE`; the others also `TO SEA`, `NO-ETA`, `LIBYA` and `QUELLBURY`. So every case of the examples above is on the map, and
  ships under way to Testhaven are moving (their `hours` is a number).
- The engine tests and the window tests never need the real download.

### The window

**The details row** (`src/ui/details.ts`). When `detail.destination` is not
null, the "Destination" pair of `#details-fields` is drawn as follows
instead of the plain pair (all words with `textContent`; the shape is
checked first by `cleanDestination` in `src/placelogic.ts`, and a
destination that fails the check is shown as the plain pair, as today):

- **`to` clickable:** `button#details-dest` (class `dest-go`, a link look,
  `data-conf="sure|probably"`, `aria-label="Show <name>, <country> on the
  map"`) holding `span.dest-probably` "probably" (only for `probably`,
  visibly set apart: muted and italic) and then `label`. A click sends
  `place:show` (below).
- **`to` read, not clickable** (a country only): the same words in
  `span#details-dest` (no button), followed by `span.dest-note`: "town not
  known: the place lists are not downloaded" when `lists` is `none`, else
  "not in the place lists" (CHANGED by the fixer: "town not known yet: part
  of the place lists did not download" when `partial` is true; and for a
  country-only reading that is `probably`, no "probably" before the words,
  whose country is not in doubt, but "probably a port code; " before the
  note).
- **A two-way text** (added by the fixer): with `two_way` "course", the
  button as above with `span.dest-note` "a two-way route: the end the ship
  is heading for" after it; with "unsure", no button: `span#details-dest`
  "probably between <from's label> and <to's label>" (an unread end as
  typed) and the note "a two-way route: which way the ship is going is not
  clear"; no "from" line.
- **`to` unread:** the raw text alone, exactly as the plain pair shows it
  today. No "as sent" line.
- **`#details-dest-raw`** under it, whenever `to` is read: `as sent:
  "FI QHV > FI QKO"` (small, muted). The text the crew typed is therefore
  always in sight.
- **`#details-dest-from`**, only when `from` is not null: "from " and
  `from`'s label (with "probably" when so), or "from " and `from.text` when
  it is unread. Not clickable in this round.
- The panel is refreshed every 3 s: the row must keep the keyboard on
  `#details-dest` when it had it, and must not restart anything on the map.

**The shared map action `place:show`.** One bus event, one small map
layer. This round uses it for a ship's destination; later rounds use it
for place search, port and airport cards, favourites and the briefing, so
nothing in it is about ships except the optional `from`.

| Event | Sent by | Meaning |
|---|---|---|
| `place:show` | ui (details, shortcuts, search: see "Place search"), map (places) | `{lat, lon, label, sure, zoom?, bbox?, from?: {id, km, hours, speed_kn, plane?}} \| null`. Non-null: show that place. `label` is the ping's words ("Koskela, Finland": `name, country`); `sure` false puts "probably" before them; `zoom` the zoom to fly to when the place is shown alone (default 10); `bbox` `[west, south, east, north]` to fit instead (later rounds: a country, a sea); `from` the ship, or the plane, the place belongs to: the dashed line is drawn from it, and `km`, `hours` and `speed_kn` (as in its record when it was clicked) label the line; `plane` true when the line runs from a plane to its planned airport (see "Ports and airports on the map"): its words say "not the flight path" instead of "not the sea route". Null: put the place away and, when it had a `from` that is still the selected object, go back to it |

What the map side (`src/places.ts`, new) does with a non-null `place:show`:

1. **Stops following** (the ship stays selected, its ring, trail and
   details panel stay; exactly as a drag of the map does today).
2. **Flies** (about 1.5 s, `flyTo`/`fitBounds`; a jump with
   `prefers-reduced-motion: reduce`). With `from` and the ship in the
   picture: fits the ship's drawn position and the place, with 60 px of
   room on every side plus the width of `#details` on the right while it is
   open, at most zoom 11. When that fit would be below zoom 2 (too far apart
   to fit), it flies to the place alone at `zoom`. Without `from`: to `bbox`
   when given, else to the place at `zoom`. It remembers the zoom the map
   had before, for the way back.
3. **Pings** when the flight ends: a white ring (`[255, 255, 255]`) grows
   from the place and fades, four times in about 6 s (`PLACE_PING_MS`
   6000); with reduced motion one still white ring for those 6 s. Its
   timing is its own, not the news circles' 2.4 s. (CHANGED by the fixer: a
   review missed the pulses in a busy harbour. A steady white ring of 16 px,
   2.5 px wide on a 5 px dark edge, now stands for the whole 6 s, and the
   pulses, as wide, grow out of it to 38 px.)
4. **Labels** the place: `label` (with "probably" when `sure` is false) in
   white with a dark halo beside it. After the ping a small steady white dot
   with a dark edge and the label stay until the place is put away. (CHANGED
   4 December 2026: a place WITHOUT `from` fades out 20 s after its ping and
   goes by itself; see "Place search", "The map side".)
5. **Draws the line**, only with `from` and while the ship is in the
   picture: a dashed white line (about 70 % opaque, 1.5 px) from the ship's
   drawn position (followed each frame) to the place, along the great
   circle; dashes made of short pieces (no new package). At its middle, the
   words "<km> km in a straight line · not the sea route" ("1,075 km ...")
   and, only when `hours` is a number, a second line "about <time> at <speed>
   kn (rough, straight line)" ("about 11 h at 10.0 kn", "about 1 day 16 h at
   12.1 kn").
6. Nothing in this layer can be pointed at or clicked; it lies above the
   ships and planes (the `above()` of an `Underlay` added to the fleet).

What puts the place away (`place:show` null):

- **"Back to the ship"**: `button#details-back` in `.details-foot`, before
  `#details-stop`, words "Back to the ship" with `<kbd>Esc</kbd>`, `hidden`
  unless a place with a `from` equal to the object on show is shown. A
  click sends `place:show` null; the map side flies back to the ship (about
  1.5 s, at the zoom it had before) and follows it again. While it shows,
  the Esc sign stands on it, not on "Stop tracking".
- **Esc**, one step (`ui/shortcuts.ts`): after every step of the order in
  "The credits panel" and "Alerts" and before letting go of the tracking, a
  place shown with a `from` is put away with the way back above; the next
  Esc then stops the tracking as today.
- **The selection changes** (`fleet:select` with another id, the same id
  clicked again, or null; a `search:go`): the map side sends `place:show`
  null itself; with another object or none, nothing flies back.
- A new `place:show` replaces the one on show (flies and pings again).
- A drag of the map does NOT put it away; the button stays.

CHANGED (3 December 2026, "Tracking and looking around"): `#details-back`
is gone. The way back is the map's one button, `#map-center` ("Center on
<name>", with T and Esc), which shows whenever the camera has let go of the
tracked object, a destination on show included; pressed while the
destination of that ship is on show, it sends `place:show` null exactly as
"Back to the ship" did, and the flight back (now the fleet's `flyBack`, 1 s,
at the zoom the map had before the place) is the same as after a hand move.
The Esc order is unchanged.

**For tests** `window.__maats.places.shown()` gives `{lat, lon, label,
sure, line, pinging, alone, km, hours}` of the place on show (`line` true
while the dashed line is drawn, `pinging` true during the 6 s, `alone` true
when the ship did not fit), or null.

**The rules without a page** (`src/placelogic.ts`, tested by
`src/placelogic.test.ts`): `cleanDestination` (a READING whose `conf` is
not one of the three is unread; strings or null; `lat` within -90..90 and
`lon` within -180..180 and both finite, else no point; `label` at most 120
characters; `km` and `hours` finite and not negative, else null), whether a
reading is clickable, the row's words, the ping's label, the line's words
(km with a thousands comma; time in minutes under an hour, hours under a
day, then days and hours), whether two points fit (the zoom test above),
the great-circle points of the line and the ping's timing.

**As built in the window** (where it differs from, or adds to, the above;
this is right):

- **The line's words are lines, not one line with a "·".** A middle dot is
  lost at the size the map writes in, so the words are "<km> km in a
  straight line", then "not the sea route", then (only with `hours`) "about
  <time> at <speed> kn (rough, straight line)". They stand on a small dark
  box that interrupts the dashes, so they are never crossed out. When the
  place is shown alone, or the line is shorter than 240 px on screen, the
  same words go under the place's name instead. `shown().words` gives them,
  joined with line breaks.
- **The place's name** stands on the same dark box (it reads among the
  ships' names and is not taken for one). The fit leaves room for it on the
  right (about six tenths of the text size per letter), and for the line's
  words too when they will stand under it.
- **No room for `#details`:** the panel stands beside the map, not over it,
  so the map is already narrower; only a part of `#details` lying over the
  map would be added to the right padding (none today).
- **Above the ships' names:** an `Underlay` may set `aboveAlways` (its
  `above()` is then asked every frame, even when `layers()` gives nothing),
  and what `above()` gives is now drawn after the ships' name labels. The
  news circle and the camera that are chosen are therefore drawn above the
  names too.
- **The button** says "Show <name>, <country> on the map (probably)" to a
  screen reader when the reading is `probably`, and has the tooltip "Show on
  the map" (to its left, so that it never covers the text as sent).
- `shown()` also gives `landed` (the flight has ended), `words` and `from`
  (the ship's id). The fleet lends `letGo()` and `followAgain()`.

**The credits panel** gains a ninth group, last: `data-group="places"`,
heading "Places", while the Ships layer is on and `places.lists` is not
`none`: one `li.credit-line` per CREDIT (`data-source` its `id`), its
`credit_detail` with its `licence`, linked to its `link`, exactly like the
other groups. With `fake`, the one line "Test data: made up by
Planeteer - MAATS, from nobody." as every made-up group. The `credits:open`
group names gain `places`. The GeoNames line is the credit its licence asks
for; README.md names it too.

### Changed by the fixer (2 December 2026)

Two reviews of the joined work found wrong readings; these changes answer
them (each is also marked where its rule stands above, and each has tests
with made-up names and codes).

- **Two-way texts.** Ferries type both ends with a two-way sign
  (`EEVAN<>FIHEL`, `DOVER<=>CALAIS`); the reader took the last end as the
  destination, "sure", and live a ferry heading for Tallinn was shown going
  to Helsinki. Now `read()` also takes the ship's course over ground
  (`engine/app.py` passes it). When the text holds a two-way sign and names
  two ends: if the ship moves at 2 kn or more, has a course (0 to 359), both
  ends have a point, and exactly one end lies within 60 degrees of its
  course (bearing from the ship), that end is `to` and the other `from`
  (`two_way` "course"); otherwise the two are kept, `km` and `hours` are
  null and `two_way` is "unsure" (the window shows "between ... and ...",
  with nothing to click). Either way both ends are at most `probably`. This
  is the one place where the course is used, and only to choose between
  two places the crew typed: nothing is guessed.
- **Spaced codes and crew phrases, country names, five-letter names, a
  code followed by its own name, the town in a port's own name, a much
  nearer town of the name, the country of a port point, a country's name
  alone, a city-state named once:** see steps 4 and 5 above.
- **Junk at the end of a text** (`engine/sources/ais.py`, `clean_text`):
  two or more question marks, or question marks and one or two digits, at
  the very end are cut when a letter is left ("EEKND????0" is "EEKND"; a
  single "?" stays). The same ship's row flipped between the two.
- **`partial`** in `GET /api/state` `places` and in `destination`, and the
  window's note for it (above).
- **The window:** the Destination pair is drawn anew only when what it says
  changes (not at every new distance: a button drawn anew under a resting
  pointer brought its tooltip back), and while a place is on show the
  fields carry `data-tip-quiet` (no tooltip inside; `ui/tooltip.ts` skips
  such elements and `hideTooltip()` takes one away). The text as sent, and
  the row's words, are written without joined letters (`<>` is not drawn as
  an arrow). The ping: see step 3 of the map side.
- **The tool:** (1) a Natural Earth port takes the country of the nearest
  GeoNames town OF ITS OWN NAME within 100 km, else of the nearest town at
  all (the Algeciras point lay nearer a town of Gibraltar); the file on
  your PC changes only when the tool builds again (`--build-only` is
  enough); (2) a source whose downloaded file cannot be read when building
  is left out as before, and its files are now marked old, so that the next
  normal run fetches them again (they were kept as "already here" for 30
  days); (3) the last line says plain "SUCCESS" only when everything
  arrived and was read, else "SUCCESS, with gaps: run the tool again later
  for what is missing" (exit code 0 in both); (4) a failed write of
  `locode.csv` leaves no `.part` file; (5) `places\get_places.lock` is held
  while the tool downloads or builds (the system lets go of it however the
  run ends); a second run started meanwhile stops at once with "FAILED: the
  tool is already running".

### What was checked (2 December 2026)

One request each, with `MAATS/0.1 (desktop tracker)`: every file of the
table above answered 200 to a `HEAD` with the sizes given (GeoNames and
OurAirports dated 2 December 2026, about 02:50 GMT; Natural Earth at the
v5.1.2 tag the same size as on its main branch). GeoNames' readme: "This
work is licensed under a Creative Commons Attribution 4.0 License", "as
is", cities1000 "ca 130.000". OurAirports' data page: "All data is released
to the Public Domain". Natural Earth's terms: public domain, "No permission
is needed". Wikidata's licensing page: "All data in Wikidata has a CC0
license". The Wikidata query above, limited to codes starting with F and to
1,000 rows, answered in 10.3 s: 351 rows, 34 KB of CSV, 55 marked as ports;
`FIHEL` sits on two items (Helsinki, and Port of Helsinki marked as a port),
as step 4 expects. The full query was NOT run: its time is not known, which
is why the split exists. `msi.nga.mil` (World Port Index) did not resolve.

Measured by the engine builder the same day, into a scratch data folder
(never the owner's): the eight files arrived (33.6 MB) and were built with
Wikidata's list (4.3 MB, see "Wikidata" above for its 11 requests) into a
71.2 MB `places.sqlite` in about 20 s: 172,233 towns, 3,865 regions, 45,869
codes on 44,814 coded places (947 of them ports), 1,081 Natural Earth ports,
237 country boxes, 295 seas, 49,346 airports.

Then live ships were held in memory only, for about two minutes (Open
Waters without a token, North Sea, Singapore Strait and Gulf of Mexico one
after the other, and Digitraffic; nothing saved), three times while the
rules were tuned. The last time, with the rules as written here: 14,441
ships, 10,513 with a destination text; 18.3% of the texts read `sure`,
40.6% `probably`, 41.1% unread; 55.8% clickable; 3.1% a country only.
Without the download: 5.7% `sure`, 14.0% `probably` (countries only), 80.3%
unread. Read by eye: of 50 readings picked at random none was clearly
wrong and two were doubtful ("GENT<>ZWIJNDRECHT" read as the Dutch
Zwijndrecht, 20 km away, where the Belgian one by Antwerp may be meant;
"FRDKK" named "Fort-Mardyck", a quarter of Dunkirk); of the 15 farthest,
one is likely wrong ("AUGST", a code in Australia, is probably the village
on the Rhine, which is too small for the town list) and "MACAS" (Casablanca's
code) stays a typed code. The tuning removed, among others, "THAMES" and
"RESEARCH" read as towns on the other side of the world and "NELSON
MANDELABRUG" (a bridge in Rotterdam) read as Nelson, New Zealand. The most
common unread texts were "FOURCHON" (Port Fourchon is in no list),
Singapore's anchorages ("AEPB", "AEBB"), "FISHING GROUNDS", Dutch small harbours not in GeoNames' list
("LAUWERSOOG", "EEMSHAVEN") and template junk ("XX XXX>?? ???").

**Joined and tried by the integrator** (2 December 2026). The window's
tests now use only the engine's own readings and made-up list (the stand-in
readings they carried are gone; an answer without `destination`, or a state
without `places`, fails them); they still change a few answers on purpose
(a country-only reading, a wrong shape, markup, a place too far to fit, a
distance that changes). `tools/get_places.py` was run ONCE into the owner's
data folder: 8 files (33.6 MB) and Wikidata's port test and three of its six
parts (D-E, F-G, H-L: 22,502 rows, 2.0 MB) in 312 s in all, 15 requests;
the parts A-C and T-Z answered 504 and M-S 502, so codes starting with A to
C and M to Z give only their country until the tool is run again (it then
asks only those three parts). Built in 18 s into a 65.7 MB `places.sqlite`
(21,388 codes). Live, in a scratch folder with a copy of that file, 6,537
ships with a destination text in five busy areas: 10.5% read `sure`, 47.4%
`probably` (15.1% a country only), 42.1% unread, 42.8% clickable. Read with
the engine builder's complete file, the codes alone of the same texts give a
town 1,046 times instead of 220 (NLRTM, USHOU, SGSIN, NLAMS, BEANR are all in
the missing parts). The click worked at 1920 by 1080 and 1366 by 768 for
every place tried (23 km to 3,283 km): following stopped, both in view, the
ping, the line and its words, Esc and "Back to the ship". Reading a
destination asked nothing online.

### Who builds what

| Side | Files |
|---|---|
| Engine | `tools/get_places.py` (new), `engine/placedb.py` (new), `engine/destination.py` (new), `engine/data/mid.json` (the 21 `cc:` names), `engine/data/shorthand.json` (new, ours), `engine/data/fake_places.json` (new, made up), `engine/sources/fake.py` (the made-up destination texts), `engine/app.py` (open the list at start and move a `places-new.sqlite` in; `destination` in `GET /api/object`; `places` in `GET /api/state`), `engine/config.py` (the places folder), `tools/README.md` (the tool); tests `tests/engine/test_destination.py` (new: every example above and more, made up, both ways, with the made-up list and with no list), `tests/engine/test_placedb.py` (new: opening, a missing, broken, unfinished or wrong-schema file, `places-new.sqlite`, the made-up list, the lookup time), `tests/engine/test_get_places.py` (new: the tool against a stand-in on 127.0.0.1 with tiny made-up files: the downloads, `.part` files, a failed file, the Wikidata split and its at-most-7 requests, `--build-only`, `--dry-run`, `list`, `--base-url` refused for another host, `places-new.sqlite` when the file is in use; no real list is copied into the tests), and the new keys in `tests/engine/test_api.py` and `tests/engine/test_fake.py` |
| Window | `window/index.html` (`#details-back`), `window/styles.css` (`.dest-go`, `.dest-probably`, `.dest-note`, the raw and from lines), `src/protocol.ts` (`Destination`, `Reading`, `ObjectDetail.destination`, `State.places`), `src/placelogic.ts` and its test (new), `src/places.ts` (new: the map layer and its flight), `src/fleet.ts` (letting go of the camera and following again, for `places.ts`), `src/main.ts` (wiring, `window.__maats.places`), `src/bus.ts` (`place:show`), `src/ui/details.ts` (the row, the button), `src/ui/shortcuts.ts` (Esc), `src/creditlogic.ts` and its test, `src/ui/creditspanel.ts` (the Places group); tests `tests/window/destinations.test.mjs` (new, against `--source fake`: the four fixed ships' rows, a click on TESTWAVE PILOT's destination (following stops, the map shows both, the ping, the line and its words, the ship still selected), "Back to the ship" and Esc, a moving ship's rough time, "probably" on SILVER TESTWAVE, no button for ST. TEST-ÉCLAIR, no request leaving this PC; screenshots to `tests/artifacts/destinations/`), and `tests/window/harness.mjs` where it needs to know the new file |
| Joining the halves | `README.md` (how to fetch the place lists; the destination click; the GeoNames credit), `docs/KNOWN-ISSUES.md` (what stays unread, the Wikidata gaps, the World Port Index), and ONE run of `tools/get_places.py` into the owner's real data folder, once the tool's tests pass |

## Ship filters

The owner asked (2 December 2026): "For ships add filters for flag, type,
registered in, ais class". This section is the contract the engine side and
the window side are built against at the same time; where it and an older
table above disagree (the ITEM, `settings`, `GET /api/state`, a search
RESULT, bus events, element ids, the order of Esc), this section is right.

### Where the filtering happens, and why

- **In the window, once per report, never per frame.** The engine sends
  every ship it holds, as today, each with four more facts (below). The
  window judges a ship when a report of it arrives (inside the one pass it
  already makes over the items of each `upd`, never over the whole fleet),
  and judges the whole fleet once when the filter changes. A frame draws
  only the ships that passed and does no judging of its own.
- **Why not in the engine.** Every change of a tick box would then mean
  sending the whole picture again (1.5 MB for 16,000 ships, measured below)
  and waiting for it. In the window a change shows at once, and the panel's
  counts, "Filtered: N of M" and the search need every ship held anyway.
- **How (advice to the window builder; the outcome is the rule).** The
  fleet store keeps the ships that pass in its first slots (`shown` of
  `count`) and moves a ship across that line when its verdict changes, so
  that the deck.gl layers, the labels, the picking and `countInView` read
  slots `0` to `shown - 1` only. Hidden ships still move in the store: their
  position is needed when one is tracked or chosen in the search. Whatever
  the method: a hidden ship is not drawn, cannot be pointed at or clicked,
  carries no label, is not counted in view and is never announced in
  `fleet:news`.
- **Measured, and written into KNOWN-ISSUES** by the builders, with 20,000
  made-up ships: the size of the whole-picture `upd` before and after the
  four facts (engine test); the frame time (median and 95 in 100) with no
  filter and with a filter, before and after this change, and the time one
  change of the filter takes (window tests). Required: a change of the
  filter takes under 10 ms; frames are no slower than before by more than
  0.5 ms.

### What was measured (2 December 2026, about 22:20 local time)

One short live trial, in memory only (a scratch data folder, no token,
nothing saved): Open Waters and Digitraffic for 75 s with the whole world in
view (Open Waters then draws from its tiles), 40 s more with the Dover
Strait in view (Open Waters' area answer and stream), then 30 Open Waters
ships' own records (`GET /v1/vessels/<mmsi>`), 2 s apart.

| | Open Waters, world | Open Waters, + Dover Strait | Digitraffic |
|---|---|---|---|
| Ships held | 10,333 | 15,811 | 610 |
| Flag known (from the MMSI) | 10,277 (99.5%), 145 countries | 15,754 (99.6%), 149 countries | 609 (99.8%), 35 countries |
| Type not reported | 467 (4.5%) | 602 (3.8%) | 22 (3.6%) |
| AIS class | A 9,568, B 764, not known 1 | A 14,548, B 1,158, not known 105 | not known 610: the feed has no class |
| Registered in | 0 | 0 | 0: the feed has no registry |

- **Flag.** The most common, with the Dover Strait in view: Netherlands
  3,541, Norway 1,591, United States 1,224, Japan 859, Belgium 741, Brazil
  599, Panama 473, Liberia 468, United Kingdom 449, Marshall Islands 430.
- **Type.** 89 different type numbers among the 15,811 ships; the most
  common 70 (2,663), 30 (1,431), 37 (1,388), 80 (1,354), 52 (1,303). In the
  groups below: cargo 4,125, tug or service 2,516, pleasure 2,049, tanker
  1,945, other 1,612, fishing 1,431, passenger 1,184, not reported 602,
  high-speed 196, military or law 151. Digitraffic: cargo 195, tug or
  service 159, passenger 104, tanker 67, other 54, not reported 22,
  pleasure 5, military or law 4 (22 type numbers, among them 9 and 20).
- **AIS class.** Open Waters' tiles carry `class` ("A" or "B") on all but 2
  of 20,257 records. Its area answers carry no `class`: the class comes
  from the kind of message last heard (`msg_type`); 105 ships last heard
  through a "BinaryBroadcastMessage" stay "not known". Digitraffic sends no
  class in its locations or its metadata (checked against the source's
  reader and the samples of its tests; none of its 610 ships had one). 137
  ships were held by both feeds, and Open Waters knew the class of all 137:
  hence the world rule under "The facts".
- **Registered in.** Never in a tile or an area answer. Only the ship's own
  record carries it (`properties.particulars.registry`), and that record is
  fetched only when the ship's details are opened. Of the 30 records asked
  (20 ships with an IMO number, 10 without), 17 had particulars and 15 a
  registry (11 of the 20 with an IMO number, 4 of the 10 without). 4 of the
  15 differ from the country of the MMSI, and the registry names countries
  in its own words ("The Bahamas" and "Portugal" where the flag list says
  "Bahamas" and "Portugal (Madeira)"). DECIDED: the engine fetches no record
  for the filter (that would be one request per ship, 16,000 of them); the
  filter says for how many ships the registry is known, offers "Not known"
  as a box of its own, and never guesses it from the flag. In everyday use
  it is known for about half of the ships whose details were opened.
- **The fleet message now.** The whole-picture `upd` with 10,806 ships:
  980,684 bytes (90.8 bytes a ship); with 16,284: 1,460,960 bytes (89.7). The
  four facts add about 24 bytes a ship (an estimate from the flags held:
  27%), so about 1.8 MB becomes about 2.3 MB for 20,000 ships. The engine
  builder's test measures it exactly.
- **MEASURED by the engine builder** (`tests/engine/test_ship_filter.py`,
  the last test; run with `-s` to see the line), the whole-picture `upd`
  with 20,000 made-up ships (`--source fake`, seed 1): 1,802,525 bytes with
  12 fields (90.1 a ship), 2,302,548 bytes with 16 (115.1 a ship): 25.0
  bytes a ship more, +27.7%. Making the text took about 65 ms either way on
  the build PC. The test fails should the growth pass 35 bytes a ship or the
  message 2.6 MB. (The made-up fleet has a registry for about 30 in 100
  ships, live Open Waters for very few, so a live message grows a little
  less.)

### The facts

A ship's ITEM gains four positions; a plane's ITEM keeps its 12 (CHANGED on
4 December 2026: a plane's ITEM has four facts of its own at the same
positions, see "Plane filters"). The protocol version stays 1.

| # | Name | Meaning |
|---|---|---|
| 12 | flag | the country of the ship's MMSI, in the words of `ais.flag_of` (the same as the details panel's "Flag" and the search's `flag`); the fake fleet gives its own; null when the MMSI names no country |
| 13 | type | the AIS ship type number, 1 to 99; 0 when it is not reported (missing, 0, not a whole number, or outside 1 to 99) |
| 14 | ais_class | "A" (ships) or "B" (small craft), or null when not known. Open Waters: the `class` of a tile, else from the kind of message (`_CLASS_OF_MESSAGE`; the long-range message 27 is not in it, as class A and class B "SO" sets both send it: it leaves the class as it was, so it never flips a ship between A and B). Digitraffic: always null |
| 15 | registry | Open Waters' `particulars.registry` from the ship's own record, tidied by `ais.clean_text` and cut to 80 characters; null until that record has been fetched, and when it has none. Digitraffic: always null |

`engine/protocol.py`: `I_FLAG, I_TYPE, I_AIS_CLASS, I_REGISTRY = 12, 13, 14,
15` and `SHIP_ITEM_LENGTH = 16` (`ITEM_LENGTH` stays 12, the planes').
`window/src/protocol.ts`: `I.flag`, `I.type`, `I.aisClass`, `I.registry`, and
`Item` ends with the four, optional (`flag?: string | null, type?: number,
ais_class?: "A" | "B" | null, registry?: string | null`). An `upd` still
carries every field of its kind.

World rules (`world.py`), beside those of "Websocket messages":

- a ship ITEM of 12 positions is filled out with null, 0, null, null;
- as for the name, the size and the class code: a later report that gives
  null (or type 0) keeps the value held;
- NEW: a report that is dropped (older than the one held, or from another
  source and not 30 s newer) still gives the held item each of positions 12
  to 15 that it lacks (null, or type 0). The held item is then sent again,
  with its position unchanged and no new trail point. So a ship that
  Digitraffic has gets its class from Open Waters.

When Open Waters' record of a ship brings its registry (its details were
opened), the ship is sent again, as it is today for a new name.

### The type groups

Ten groups, in this order (the panel's order), each AIS number in exactly
one (`SHIP_TYPE_GROUPS` in `engine/protocol.py`; `ais.type_group(number)`
gives the id):

| id | Words | AIS type numbers |
|---|---|---|
| `cargo` | Cargo | 70 to 79 |
| `tanker` | Tanker | 80 to 89 |
| `passenger` | Passenger | 60 to 69 |
| `fishing` | Fishing | 30 |
| `tug` | Tug or service | 31 to 34, 50 to 54, 56 to 59 |
| `pleasure` | Pleasure | 36, 37 |
| `highspeed` | High-speed | 40 to 49 |
| `military` | Military or law enforcement | 35, 55 |
| `other` | Other | 1 to 29, 38, 39, 90 to 99 |
| `none` | Not reported | 0 |

The map's colours stay the class codes of "Websocket messages"; only the
filter uses these groups. **The detailed type** (the second level) is one
row per different wording of `ais.ship_type_text(number)` within a group,
holding every number with that wording: "Cargo ship" is 70 and 75 to 79,
"Cargo ship, hazard category A" is 71. The numbers that have no wording (1
to 19, 38, 39) are one row "Number not in the AIS list" in `other`; `none`
has the one row "Not reported" (0). The engine is the only place the
wordings live: `GET /api/state` gains

```
ship_types = [{"id": "cargo", "label": "Cargo",
               "kinds": [{"label": "Cargo ship", "numbers": [70, 75, 76, 77, 78, 79]},
                         {"label": "Cargo ship, hazard category A", "numbers": [71]}, ...]},
              ..., {"id": "none", "label": "Not reported",
                    "kinds": [{"label": "Not reported", "numbers": [0]}]}]
```

in the order above, the kinds in the order of their lowest number.

### The setting `ship_filter`

One more key of `settings` (`GET /api/state`, `PUT /api/settings`), default
`{}` (no filter), saved in `settings.json`, remembered between starts.
The Settings panel of a later round shows the same value, so it stays this
simple:

```
ship_filter = {"flag":     {"only": ["Finland", "Malta", null]},
               "type":     {"except": [37, 36, 0]},
               "registry": {"only": ["Finland"]},
               "class":    {"only": ["A"]}}
```

- Each of the four keys is optional; a key left out means every ship passes
  that choice. `{"only": [...]}` passes the ships whose value is in the
  list; `{"except": [...]}` passes every ship whose value is not. A ship
  passes the filter when it passes every choice that is there (and within
  one choice, any value listed counts).
- The values are those of the ITEM: `flag` and `registry` a string, or null
  for "not known"; `type` a number 0 to 99 (0 "not reported"); `class` "A",
  "B" or null. Strings are compared exactly as the engine sends them.
- `{"only": []}` passes no ship at all (the user pressed "None");
  `{"except": []}` is the same as leaving the key out.
- **Which of the two the window writes** (CHANGED after the reviews; it
  used to depend on how many boxes were ticked). After every change, of
  the values listed in that choice (those of the ships held, and those
  already in the setting), the kind follows what the user did: every one
  ticked, the key is left out; the rule before was `only` (the user
  pressed "None", or ticked from there), `only` with the ticked ones;
  otherwise (no rule before, or `except`: the user unticked from
  everything), `except` with the ones not ticked. So "only Finland" stays
  only Finland when a ship of another flag arrives, "everything but
  pleasure craft" lets in a value never seen before, one more untick never
  changes what happens to a value never seen, and unticking the box "Not
  known" of Registered in, while no registry is known yet, writes
  `{"except": [null]}` ("only the ships whose registry is known"), which
  lets a ship in once its registry arrives (it used to write `{"only": []}`,
  which hid every ship for good, saved). Should the list of that kind be
  longer than 400, the other kind is written when it fits; only with more
  than 800 values listed is the list cut to 400 (never seen: there are
  about 250 countries).
- **Checked in the engine** (`ship_filter_problem(value)` in
  `engine/protocol.py`, called from `config.py`): an object with no keys but
  `flag`, `type`, `registry`, `class`; each value an object with exactly one
  key, `only` or `except`, holding a list of at most 400 entries with no
  entry twice; `flag` and `registry` entries null or a string of 1 to 80
  characters; `type` entries whole numbers 0 to 99 (never true or false);
  `class` entries "A", "B" or null. `PUT /api/settings` answers 400 with the
  reason for anything else and changes nothing; a `ship_filter` in
  `settings.json` that fails is ignored at start (no filter), as for every
  other key. A `PUT` replaces the whole `ship_filter`; nothing inside it is
  merged.
- **Saving.** The window sends `settings:set` with `{"ship_filter": ...}`
  500 ms after the last change in the panel (the map follows every tick at
  once), and at once for Clear. Should the page go away (the window closes
  or reloads) while a save is waiting, it is sent at once on `pagehide`
  with `api.saveSettingsOnLeave` (a `keepalive` request, which the browser
  finishes after the page has gone; nothing is read back).

### The window

- **The Filter button.** `button#ship-filter-open` in `#toolbar-left`,
  straight under the Ships switch, one compact row: the icon `#i-filter`
  (new, a funnel) and the word "Filter"; `aria-expanded`,
  `aria-controls="ship-filter"`, `aria-keyshortcuts="F"`, `data-keys="F"`,
  tip "Choose which ships to show: flag, type, registered in, AIS class".
  While a filter is set it carries `data-active="true"` and says "Filter
  on". While Ships is off it is `disabled`, tip "Switch on Ships to filter
  them". It must not push anything in the toolbar out of sight at 1366 by
  768 or at 1000 px wide (the edge tests keep passing).
- **The panel.** `#ship-filter` (`role="dialog"`, not modal,
  `aria-label="Ship filter"`, `data-open="true|false"`), `hidden` until
  asked for, standing over the map beside the left toolbar at its top, at
  most 22rem wide and never taller than the map (its list scrolls inside).
  Head: the title "Ship filter", the line "Shows only the ships you tick.
  The search still finds every ship.", and `#ship-filter-close` (the cross,
  `aria-label="Close the ship filter"`). It closes with the cross, with Esc,
  with F, with a second press of the Filter button, and when Ships is
  switched off. A click on the map does NOT close it: the user pans and
  watches the dots change. Opened with the keyboard, the keyboard goes into
  it (to the tab in front) and, when it closes, back to where it was asked
  for; opened with a click, closing it gives the focus to nothing (as the
  credits panel does).
- **The four choices** are tabs: `#ship-filter-tabs` (`role="tablist"`),
  four `button[role="tab"][data-choice="flag|type|registry|class"]` with
  the words "Flag", "Type", "Registered in", "AIS class", each with
  `data-active="true"` and a small dot while that choice restricts; Left
  and Right move between the tabs. Under them, for the tab in front:
  - `#ship-filter-find` (`type="search"`, placeholder "Find a flag" or
    "Find a registry"), only on Flag and Registered in: it narrows the rows
    to the names holding the text (letters compared without case or
    accents);
  - `#ship-filter-all` "All" and `#ship-filter-none` "None": they tick or
    untick the rows on show (with nothing in the find box: the whole
    choice; "All" then leaves the key out);
  - `#ship-filter-coverage`, one line, shown when some ships held have no
    value for this choice: "Known for 2,931 of 18,900 ships". On Registered
    in it always shows and adds: "Only ships whose details you opened. Never
    guessed from the flag.";
  - `#ship-filter-list` (`ul`): one `li.filter-row` per value
    (`data-value`, the value as JSON: `"Finland"`, `null`, `70`), holding a
    `label` with an `input[type=checkbox]`, `.filter-name` and
    `.filter-count` (the number of ships held with that value, whatever the
    other choices say). Flag and Registered in: by count, most first, then
    A to Z; the row for null last, "Unknown flag" and "Not known". AIS
    class: "A (ships)", "B (small craft)", "Not known", in that order. A
    value in the setting that no ship held has stays listed with 0. Type:
    one `li.filter-group` per group of `ship_types` in its order, with its
    count, a checkbox that is mixed (`indeterminate`) when only some of its
    detailed types are ticked, and `button.filter-expand` (`aria-expanded`)
    that shows its detailed types as `li.filter-row.filter-sub` under it,
    each with its count; groups that no ship held has and the setting does
    not name are left out.
  - Foot: `#ship-filter-summary` ("Showing 1,204 of 18,900 ships", or
    "Showing every ship: 18,900") and `#ship-filter-clear` "Clear filter"
    (`disabled` while nothing is set).
  Every word is put in with `textContent`. A tick takes effect on the map
  at once.
- **The counts** come from the map side, which holds the ships: while the
  panel is open it sends `ship-filter:counts` when the panel opens and
  then at most once a second, only when something changed.
- **The line on the map.** `#ship-filter-note` (`role="status"`), over the
  top left corner of the map, above `#source-notes`, shown while Ships is
  on, a filter is set and the panel is closed: `#ship-filter-note-open`, a
  button whose words are "Filtered: 1,204 of 18,900 ships" (opens the
  panel), and `#ship-filter-note-clear` "Clear" (tip "Show every ship
  again"), which sets `{}`, saves at once and hides the line. N counts the
  ships held that pass; M every ship held. While a news alert banner
  (`#alerts`, centred at the top of the map) would lie over it (a narrow
  map), `filters.ts` sets `--filter-note-shift` on the root, and the line
  (and `#source-notes` under it) stand 0.4rem below the banner instead; it
  is `0px` again when the banner goes.
- **The counters.** `fleet:counts` gains `shipsHeld` (every ship held) and
  `hiddenTracked` (below); `ships` and `shipsInView` count only the ships
  that pass. The Ships readout in the top strip and the Ships switch show
  those; while a filter is set the readout's word "known" becomes
  "filtered" and its tip says "1,204 of 18,900 ships held pass your
  filter".
- **A tracked ship is always shown.** The ship being tracked is drawn,
  with its trail, ring and label, even when it does not pass (chosen in
  the search, or a sinking item's "Track"); it is not counted in N or in
  view. `hiddenTracked` is its id while that is so, else null, and the
  details panel then shows `#details-filtered` (`role="status"`): "Hidden
  by your ship filter: shown while you track it." Let go, it disappears.
- **The search.** It still finds every ship held. A search RESULT of a ship
  gains `ship_facts`: positions 12 to 15 of its ITEM, taken from the world
  at the moment of the answer (null for a plane). The window judges it
  with the filter in force; a ship that does not pass gets
  `data-hidden="true"` on its `li.search-result` and `.search-hidden`
  "hidden by your filter" after its facts line. Choosing it works as for
  any ship: the map flies there and tracks it, so it is shown.
- **Keys.** F (when no text field has the keyboard, and only while Ships
  is on) opens and closes the panel. In the panel: Tab moves through the
  tabs, the find box, All, None, the boxes and the group buttons, Clear
  and the cross; Space ticks; Enter or Space opens a group.
- **Esc, the whole order,** becomes: the alert banner (while the keyboard
  is in it); the search box (while the keyboard is in it); the ship filter
  panel (while it is open; one press closes it, whatever is in its find
  box); the chart; the credits panel; a pinned market card; then as before.
  Esc that closes the panel never stops the tracking.
- **Bus events** (added to `bus.ts`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `ship-filter:set` | ui (filters) | `ShipFilter`, already checked: the filter in force from now on. Sent once at the start from `settings.ship_filter` of the first `state`, then on every change. The map side judges the whole fleet once |
  | `ship-filter:panel` | ui (filters) | `{open: boolean}`: the panel opened or closed (the map side sends counts only while it is open) |
  | `ship-filter:counts` | fleet | `{held, shown, flag: [[value, n], ...], type: [[number, n], ...], ais_class: [[value, n], ...], registry: [[value, n], ...]}`: ships held per value (null for "not known"), every ship held counted |
  | `fleet:counts` | fleet | as before plus `shipsHeld` and `hiddenTracked`; also sent at once after a change of the filter |

- **The rules without a page** (`src/filterlogic.ts`, tested by
  `src/filterlogic.test.ts`): `cleanFilter` (the engine's checks again;
  anything malformed is `{}`), a compiled judge (`Set`s, made once per
  change of the filter) and `passes(judge, flag, type, aisClass,
  registry)`, the only-or-except rule, the type tree from `ship_types`, the
  finding of a row by its words, and the words of the summary, the note
  and the coverage line.
- **For tests** `window.__maats.fleet` gains `filtered()`: `{held, shown,
  isShown(id)}`.

### `--source fake`

The made-up ships carry made-up facts, drawn from a generator of their own
seeded by the ship's MMSI (`random.Random(f"filter:{mmsi}")`, as
`destination_text` does), so that the fleet's own draws, and with them every
position, name and test that exists, stay exactly as they are:

- **flag**: the ship's own (`facts["flag"]`, the twenty countries of
  `FLAGS`), except for 5 in 100 of the small craft (classes 5 and 6),
  whose flag is null, as live for an MMSI that names no country; their
  details have no "Flag" row (CHANGED after the reviews, so that the
  window tests see "Unknown flag"; drawn last from the ship's own
  generator, so every other made-up fact stays as it was);
- **type**, by its class code and type: 1 (cargo) 70, or 71, 72, 73, 74
  (5 in 100 each); 2 (tanker) 80 (60 in 100), or 81 to 84 (10 each); 3
  (passenger) 60, or 69 (15 in 100); 4 (fishing) 30; 5 Tug 52, Pilot
  vessel 50, Offshore supply ship 53, Dredger 33, but 10 in 100 of class 5
  are 55 (law enforcement); 6 Sailing yacht 36, Motor yacht 37; 7 40; 0
  (other) 90 (50 in 100), 35 (military, 25 in 100) or 0 (not reported, 25
  in 100). Every number agrees with the ship's class code through
  `ais.ship_class`;
- **AIS class**: null for 3 in 100; else B for 90 in 100 of class 6, 40 in
  100 of class 4 and 20 in 100 of class 5, and A for the rest;
- **registry**: only ships with an IMO number (classes 0 to 3), 40 in 100
  of them: the flag's country for 85 in 100 of those, another of `FLAGS`
  for the rest; null for every other ship. Unlike Open Waters, the made-up
  registry is there from the start: the tests need it without opening
  details.

The four fixed ships:

| id | Name | flag | type | class | registry |
|---|---|---|---|---|---|
| `s:200000001` | SILVER TESTWAVE | Malta | 70 | A | Malta |
| `s:200000002` | NORTHERN TESTER | Norway | 80 | A | null |
| `s:200000003` | TESTWAVE PILOT | Finland | 50 | B | null |
| `s:200000004` | ST. TEST-ÉCLAIR | Greece | 60 | A | Cyprus (registered elsewhere than its flag) |

So, for tests: Flag "Greece" keeps ST. TEST-ÉCLAIR, Registered in "Cyprus"
keeps it too, AIS class "B" keeps TESTWAVE PILOT, the group "Tug or service"
keeps TESTWAVE PILOT, and "Registered in: Not known" keeps NORTHERN TESTER
(and TESTWAVE PILOT: its registry is null too; corrected by the engine
builder). The engine's tests check every promise above for seed 1; the
counts are the fleet's, read by the window tests from the page, never
written into them.

A made-up ship's details panel keeps its old "Type" words: one of the 10 in
100 tugs and service ships sent as 55 still says "Tug" (or "Pilot vessel",
...) there, and an "other" ship sent as 35 or 0 still says "Research
vessel" (or "Cable layer", "Heavy-lift ship"). Changing those words would
have changed what the search and its tests show; the filter goes by the
number only.

### What the engine builder added or decided (2 December 2026)

- `engine/protocol.py` also has `SHIP_FACTS_EMPTY = (None, 0, None, None)`,
  `SHIP_FILTER_KEYS`, `SHIP_FILTER_MOST` (400), `SHIP_FILTER_TEXT_MOST` (80)
  and `NO_TYPE_WORDS`. `ship_types()` reads the wordings from
  `engine/sources/ais.py` when called (the sources import `protocol.py`,
  so it cannot be imported at the top); `engine/app.py` makes the tree
  once at start (`SHIP_TYPES`).
- `engine/sources/ais.py`: `type_number(raw)` (1 to 99, else 0),
  `type_group(raw)` (the group id; "none" for 0) and `registry_text(raw)`
  (`clean_text`, cut to 80 characters).
- The reasons `PUT /api/settings` gives for a bad `ship_filter` start with
  `ship_filter` and name the choice (for example `ship_filter.type: each
  entry must be a whole number from 0 to 99`). Any other key sent in the
  same `PUT` is not saved either (as before: a `PUT` is taken whole or not
  at all).
- The world: a dropped report gives a fact only to a ship ITEM of 16
  positions; the held ITEM is replaced by a new list (one already sent is
  never changed afterwards); `world.version` still grows with every report
  received, as before.
- Open Waters sends a ship again when only its AIS class changed through
  the stream (for example a ship whose class was not known, as after a
  "binary broadcast" in an area answer, that then sends its static data
  without moving), and when its own record brings a registry.
- Digitraffic sends a ship again when its type number changes within the
  same class (70 to 71: the filter's detailed types tell them apart).
- `GET /api/search`: `ship_facts` is null for a plane, and for a ship the
  four facts as the world holds them at the answer ([null, 0, null, null]
  when nothing is known).

### Joined and tried (2 December 2026)

- **No staged answers are left.** `tests/window/filters.test.mjs` now only
  listens to the websocket (it records the ITEMs the engine sends, for its
  own counting) and changes nothing: the facts, `ship_types`, the saved
  `ship_filter` and the search's `ship_facts` all come from the engine. It
  also checks that every ship ITEM the page gets has 16 positions, the type
  tree's ten ids in order, the facts of ST. TEST-ÉCLAIR and TESTWAVE PILOT
  and of SILVER TESTWAVE in a search answer, and that a broken
  `ship_filter` in `settings.json` comes back from the engine as `{}` (no
  longer "`{}` or the broken value").
- **Layers are not remembered between starts** (the window starts empty),
  the filter is: after a restart the filter is in force at once, the Filter
  button is greyed (Ships is off) but already says "Filter on", and the
  ships that arrive when Ships is switched on are judged as they come.
- **Tried in headless Edge** against the engine of the build copy, in a
  scratch data folder, at 1920 by 1080 and 1366 by 768, with the made-up
  fleet and (one short run) the real feeds: every count of the panel equal
  to a count of the ITEMs the engine sent, on every tab; the ships shown,
  the Ships counter and the Ships switch equal to the engine's ITEMs that
  pass, for each choice alone and for all four at once. See KNOWN-ISSUES,
  "Ship filters: the two halves together", for the numbers.

### After the two reviews (3 December 2026)

- The kind the panel writes (`only` or `except`) now follows what the user
  did, not the number of boxes ticked (under "The setting `ship_filter`").
- Message 27 no longer sets the AIS class (under "The facts").
- A waiting save is sent as the page goes (under "The setting").
- The filter's line on the map moves below a news alert banner that would
  cover it (under "The window").
- The fake fleet has a few small craft with an unknown flag (under
  "`--source fake`").
- `tests/window/filters.test.mjs` gained: i, made-up reports (STAGED, handed
  to the page's websocket) whose class turns from B to A and back, and a
  registry that comes later, checked on the map, the hover card and the
  counts; j, a made-up alert banner (STAGED) at 1000, 1366 and 1920 px wide,
  the line below it and its Clear clickable; in f, a tick and a reload at
  once, the tick saved; in h, the 20,000 ships now come as one message
  (STAGED) through the page's own reading, and the reading, the taking-in, a
  second report of all of them with half changing class, a change of the
  filter with the panel open and the page's memory are timed and printed.
  The previous version against this one, with the same 20,000 ships, was
  measured once by hand (KNOWN-ISSUES, "Ship filters: after the two
  reviews").
- `tests/engine/test_search.py`: the index build's time is held by its
  median of five (under 0.5 s) and its slowest (under 1 s), not by the
  slowest under 0.5 s, which failed on a busy PC.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/protocol.py` (`I_FLAG` to `I_REGISTRY`, `SHIP_ITEM_LENGTH`, `SHIP_TYPE_GROUPS`, `ship_types()`, `ship_filter` in `DEFAULT_SETTINGS`, `ship_filter_problem`), `engine/config.py` (the check), `engine/sources/ais.py` (`type_group`, the type number as 0 to 99), `engine/sources/openwaters.py` (the four facts, `class` of a tile, the registry from the record and sending the ship again), `engine/sources/digitraffic.py` (the four facts), `engine/sources/fake.py` (the made-up facts and the fixed ships'), `engine/world.py` (filling out, keeping, and the facts of a dropped report), `engine/search.py` (`ship_facts`), `engine/app.py` (`ship_types` in `GET /api/state`); tests `tests/engine/test_ship_filter.py` (new: the setting's checks, good and bad, through `PUT /api/settings` and a broken `settings.json`; every number 0 to 99 in exactly one group and `ship_types`; each source's ITEM from its samples; the world rules; the fake fleet's promises; the size of the whole-picture `upd` with 20,000 made-up ships with 12 and with 16 fields, printed) and the tests that today expect a ship ITEM of 12 (`test_world.py`, `test_api.py`, `test_fake.py`, `test_search_api.py`, the Open Waters and Digitraffic tests) |
| Window | `window/index.html` (`#ship-filter-open`, `#i-filter`, `#ship-filter` and its parts, `#ship-filter-note`, `#details-filtered`), `window/styles.css`, `src/ui/filters.ts` (new: the button, the panel, the note), `src/filterlogic.ts` and its test (new), `src/store.ts` (the facts per slot, shown first), `src/fleet.ts` (judging per report and per change, the tracked ship, the counts, `filtered()`), `src/layers.ts` (drawing only the shown), `src/ui/layers.ts` (the button's state), `src/ui/topstrip.ts` (the readout), `src/ui/details.ts` (`#details-filtered`), `src/ui/search.ts` and `src/searchlogic.ts` (the hidden mark), `src/ui/shortcuts.ts` (F, Esc), `src/ui/index.ts`, `src/bus.ts`, `src/protocol.ts` (`Item`, `I`, `ShipFilter`, `ShipTypeGroup`, `State.ship_types`, `Settings.ship_filter`, `SearchResult.ship_facts`), `src/main.ts`; tests `tests/window/filters.test.mjs` (new, added to `test:window`, against `--source fake`: the button, the panel and its counts against the page's fleet, ticks and their combinations, the unknown rows, All and None, the find box, the note and Clear, the counters, no hover or click on a hidden ship, the search's mark and choosing a hidden ship, the details line, remembered after a reload, a broken `ship_filter` in the test's `settings.json` giving no filter, F and Esc, at 1920 by 1080, 1366 by 768 and 1000 px wide; and the frame times and the time of a change with 20,000 made-up ships, sent to the page as one message by the test itself, printed; after the reviews also i, j and the save on leaving, see "After the two reviews"; screenshots to `tests/artifacts/filters/`), and `tests/window/harness.mjs` where it needs to know the new file |
| Joining the halves | `README.md` (the filters; "filters" taken off what is missing), `docs/KNOWN-ISSUES.md` (Registered in known only after details are opened; Digitraffic sends no class; the measured sizes and times) |

## Plane filters

The owner asked (3 December 2026): "add plane filters too later", after the
ship filters. Decided by the lead (the owner's standing "go with your
recommendations"): the same Filter panel gains a Planes side with five
choices: Airline, Type, Country, Kind and Altitude. Everything "Ship filters"
says holds for planes too unless this section says otherwise; where the two
disagree, this section is right about planes.

### Where the filtering happens

Exactly as for ships ("Ship filters", "Where the filtering happens, and
why"): in the window, once per report (inside the one pass over each `upd`)
and once over every plane when the filter changes, never per frame. The plane
store keeps the planes that pass in its first slots; a hidden plane still
moves in the store, is not drawn, cannot be pointed at or clicked, carries no
label, is not counted in view and is never announced in `fleet:news`. A
tracked plane is always shown. The altitude band is worked out when a report
arrives, so a plane that climbs from one band into another is judged again
with that report, not by the frame.

### What was measured (4 December 2026)

- **One minute of adsb.fi, in memory only** (a scratch script with a scratch
  `MAATS_HOME`, nothing saved; 22 answers of the 250 nm circle round London
  Heathrow, 2.5 s apart): 677 aircraft. Type code (`t`) 673 (99.4%); size
  category 636 (93.9%); callsign 652 (96.3%), of them 553 airline-style
  (three letters and the flight number) with 153 different designators
  (Ryanair 68, easyJet 51, British Airways 41, KLM 30, Air France 17);
  registration 674 (99.6%); `ownOp` (the registered owner) only 49 (7.2%),
  so it is not used: the airline comes from the callsign. `dbFlags` on 39: 21
  military, 18 "blocked on request" (none "privacy address"). No address with
  "~". 156 on the ground, 2 in the air at exactly 0 ft, 2 with no altitude.
  31 records were ground vehicles and towers (category C, type `GND`/`TWR`),
  which the source already leaves out. Callsigns that are not airline-style:
  registrations ("GPFLY", "N964NK") and crews' words ("SAVAGE92", "BTNIA12").
- **The live check** (headless Edge against the build copy's engine with the
  real feed, Planes only, about 30 s, London at zoom 6.3): 779 planes held;
  161 designators, 630 planes with one, 530 of them (84%) with a name in the
  list (the ones without: "SHT" British Airways' shuttle, "NAX" and a few
  small operators), 149 "Private or unknown"; 150 type codes, 8 planes with
  none; 51 countries (United Kingdom 248, Ireland 80, United States 66,
  France 64); kinds: airliner 510, cargo 4, business 43, light 62, helicopter
  23, military 129 (the world-wide military list is held too), glider 2,
  other 6; bands: ground 109, below 10,000 ft 220, 10,000 to 30,000 ft 201,
  above 30,000 ft 249. "Only British Airways and easyJet" kept 97 of 783 in
  0.10 ms on the map side.
- **MEASURED by the engine test** (`tests/engine/test_plane_filter.py`, the
  last test; `-s` prints it), the whole-picture `upd` with 10,000 made-up
  planes: 864,109 bytes with 12 fields (86.4 a plane), 1,174,566 with 16
  (117.5): 31.0 bytes a plane more, +35.9%. A live message grows a little
  more (live planes nearly always have a country, the made-up ones often
  not): about 35 bytes a plane. The test fails should the growth pass 50
  bytes a plane or the message 1.6 MB.
- **MEASURED by the window test** (`tests/window/planefilters.test.mjs`, h;
  printed), 10,000 made-up planes sent to the page as one message: one change
  of the plane filter takes 0.9 ms on the map side (median of 10; worst 2.2
  ms), 1.0 ms with every listener, 2.2 ms with the panel open; the fleet takes
  the 1.64 MB message in in 11.3 ms, and the same planes again (a third of
  them climbing into another band) in 8.4 ms; the work of a frame is 1.4 ms
  (median) with no filter and 1.2 ms with a filter keeping 5,150. Required: a
  change under 10 ms, a frame no slower by more than 0.5 ms.

### The facts

A plane's ITEM gains four positions, the same 12 to 15 as a ship's, with
meanings of their own. The protocol version stays 1.

| # | Name | Meaning |
|---|---|---|
| 12 | airline | the ICAO airline designator the callsign starts with ("BAW" for "BAW123"), only for an airline-style callsign (three letters, a digit, up to four more letters or digits: `planefacts.AIRLINE_CALLSIGN`); null for a registration as callsign, a crew's word, or no callsign ("Private or unknown") |
| 13 | type_code | the feed's ICAO type code (`t`), upper case, 2 to 4 letters or digits ("A20N"); null when the feed sends none |
| 14 | country | the country whose block of radio addresses holds the plane's address (`engine/data/icao_addresses.txt`), in the words of the ships' flags; null for an address in no block, and for one the feed marks as not a real ICAO address ("~") |
| 15 | kind | one of `airliner`, `cargo`, `business`, `light`, `helicopter`, `military`, `glider`, `other` (`PLANE_KINDS`), or null when nothing is known (below) |

`engine/protocol.py`: `I_AIRLINE, I_TYPE_CODE, I_COUNTRY, I_PLANE_KIND = 12,
13, 14, 15`, `PLANE_ITEM_LENGTH = 16`, `PLANE_FACTS_EMPTY = (None, None, None,
None)`. `window/src/protocol.ts`: `I.airline`, `I.typeCode`, `I.country`,
`I.planeKind`; the four last positions of `Item` are named `fact12` to
`fact15` and serve both kinds.

World rules (`world.py`): the same as a ship's facts ("Ship filters", "The
facts"): a plane's ITEM of 12 positions is filled out with four nulls; a
later report that gives null keeps the fact held; a dropped report still
gives the held plane each fact it lacks (sent again, unmoved, no trail
point). EXCEPT the airline (AMENDED 4 Dec 2026, review fix): the world
never keeps or lends a plane's airline, because null there means two
things, "no callsign sent" and "a callsign that names no airline". The
adsb.fi source tells them apart: a report with no callsign (or rubbish
in its place) keeps the airline it last sent, with the kind worked out
again with it (so a cargo airline stays `cargo`); a callsign that is not
airline-style (a registration such as GEUPA) gives null at once, so a
plane that was BAW123 and now flies as GEUPA moves to "Private or
unknown". The adsb.fi source sends a plane again when only one of its facts
changed in the same position report, and a plane once on the world-wide
military list stays of kind `military`, as it stays of class 4.

**Hidden at the owner's request.** Nothing about a plane is looked up
anywhere for these facts: they come from the feed's own record. A plane
"blocked on request" (`dbFlags` 8) or with a privacy address (4) gets exactly
the facts its record shows, as any other; an address the feed marks with
"~" gets no country.

### The three tables

All in `engine/data/`, read once when `engine/sources/planefacts.py` is first
imported; a table that cannot be read is empty and its facts are then null.

| File | What | Size | Licence |
|---|---|---|---|
| `airlines.tsv` | 1,633 airline designators with their English names, and "cargo" for the 48 that Wikidata files as cargo airlines; built by `tools/make_airlines.py` from Wikidata (one question; living airlines only, a designator several carry goes to the oldest item) | 36 KB | Wikidata's data is public domain (CC0 1.0); said in the file's head |
| `icao_addresses.txt` | 188 blocks of radio addresses, first and last address and country, hand-written from ICAO Annex 10, Volume III (the allocation of aircraft addresses to states). Territories that a state hands addresses out from its own block (Bermuda, Hong Kong) read as that state | 5 KB | part of Planeteer - MAATS (MIT); the blocks are facts of a public standard |
| `plane_types.txt` | gains a fourth column, the type's family (below), and the two ICAO codes for a balloon (`BALL`) and an airship (`SHIP`), with "-" for no wingspan | 9 KB | part of Planeteer - MAATS (MIT), as before |

Looked at and not used: OpenFlights' airline list (its own page says its
airline data, taken from Wikipedia, "may be subject to" the GNU FDL: not a
clean licence); ICAO Doc 8585 (not free). Without a name, a designator is
shown as itself and says so: "NAX (name not in the list)".

### The type families

The "Type" choice groups the type codes into ten families, in this order
(`PLANE_FAMILIES` in `engine/protocol.py`; each code of `plane_types.txt` in
exactly one, named in its fourth column):

| id | Words | Codes (examples) |
|---|---|---|
| `narrow` | Airliners, narrow-body | A320 family, 737s, 757s, 717, MD-80s, C919, Tu-154 |
| `wide` | Airliners, wide-body | A300 to A380, 747 to 787, MD-11, DC-10, Il-96, Il-76, An-124, An-225 |
| `regional` | Regional airliners | CRJs, E-jets, Fokkers, BAe 146, Superjet, ATRs, Dash 8s, Saab, Dornier, Beech 1900 |
| `business` | Business jets | Citations, Challengers, Globals, Gulfstreams, Falcons, Learjets, Phenoms |
| `light` | Light aircraft | Cessnas, Pipers, Cirrus, Diamonds, King Airs, PC-12, TBMs, ultralights (ULAC) |
| `helicopter` | Helicopters | every civil helicopter of the table |
| `military` | Military | the table's military types, their helicopters included |
| `gliders` | Gliders and balloons | GLID, BALL, SHIP |
| `other` | Other types | every code met that is in no family (the engine lists none; the window adds each code it meets) |
| `none` | Not reported | null: no type code |

`GET /api/state` gains `plane_types = [{"id": "narrow", "label":
"Airliners, narrow-body", "codes": ["A19N", ...]}, ..., {"id": "other",
"label": "Other types", "codes": []}, {"id": "none", "label": "Not
reported", "codes": [null]}]` (`plane_types()`, made once at start), and
`plane_airlines = {"AAE": "Air Atlanta Europe", ...}` (about 42 KB of JSON):
the names of `airlines.tsv`; with `--source fake` the names of the made-up
airlines instead, so that no made-up flight shows under a real airline's
name; and `plane_airlines_from`, `"wikidata"` or (with `--source fake`)
`"made-up"`, so the panel says truthfully where the names come from (the
window says nothing about it for any other value, or none). The second
level of "Type" is the code itself, one row per code.

### The kind

Worked out by `planefacts.kind_of(cls, category, airline, type_code)` from
the class code (which already weighs the type table, the size category and
the military marks), the ADS-B size category and the airline, first rule
that fits:

| Kind | Words | When |
|---|---|---|
| `military` | Military | class 4 (the military flag, the military list, or a military type) |
| `glider` | Glider, balloon or drone | category B1, B2 or B6, or a type of the family `gliders` |
| `helicopter` | Helicopter | class 3, or category A7 |
| `cargo` | Cargo airline | class 1 and the airline is a cargo airline of `airlines.tsv` ("if knowable": only the 48 that Wikidata files so; FedEx and UPS yes, Cargolux not) |
| `airliner` | Airliner | class 1 |
| `business` | Business jet | class 5 |
| `light` | Light aircraft | class 2 (category A1, B4, or a light type) |
| `other` | Other | anything else with a category (other than A0 and B0, "no information") or a type code |
| null | Not known | nothing to go by |

### The altitude bands

The window works the band out from position 11, when a report arrives:
`ground` (0, which the wire uses for "on the ground"; a plane in the air at
exactly 0 ft counts as on the ground: 2 of 677 in the measurement), `low`
(below 10,000 ft, below sea level included), `mid` (10,000 to 30,000 ft, both
ends in), `high` (above 30,000 ft), null (the plane does not say).

### The setting `plane_filter`

One more key of `settings`, default `{}`, saved and remembered as
`ship_filter` is, with the same shape and the same "only or except" rule
(the window writes the kind that follows what the user did):

```
plane_filter = {"airline":  {"only": ["BAW", "EZY", null]},
                "type":     {"except": ["A320", "B38M", null]},
                "country":  {"only": ["Ireland"]},
                "kind":     {"except": ["military"]},
                "altitude": {"except": ["ground"]}}
```

Checked in the engine (`plane_filter_problem(value)` in `engine/protocol.py`,
called from `config.py`): no keys but the five; each an object with exactly
one key, `only` or `except`, holding a list of at most 1,000 entries
(`PLANE_FILTER_MOST`: the type table alone has about 400 codes, and unticking
a family lists all its codes) with no entry twice; `airline` entries null or
three capital letters; `type` null or 2 to 4 capital letters or digits;
`country` null or 1 to 80 characters; `kind` null or one of the kinds;
`altitude` null or one of the bands. The reasons start with `plane_filter`
and name the choice. A broken `plane_filter` in `settings.json` is ignored at
start (no filter). Every value is compared exactly as the engine sends it.
A type code never met that is in no family passes an `except` rule (like a
flag never seen before); unticking "Other types" lists the codes held then.

### The window

- **The second Filter button.** `button#plane-filter-open` in
  `#toolbar-left`, straight under the Planes switch, the same compact row as
  the ships' (`#ship-filter-open` stays straight under the Ships switch);
  `aria-controls="ship-filter"`; tip "Choose which planes to show: airline,
  type, country, kind, altitude"; `data-active` and "Filter on" while a plane
  filter is set; `disabled` while Planes is off (tip "Switch on Planes to
  filter them"). A press opens the panel on its Planes side, brings the
  Planes side to the front when the panel is open on Ships, and closes it
  when it is open on Planes. The ships' button does the same for Ships.
- **One panel, two sides.** `#ship-filter` keeps its id and every part of
  it. Under its head, `#filter-sides` (`role="tablist"`): two
  `button[role="tab"]`, `#filter-side-ships` "Ships" and
  `#filter-side-planes` "Planes", each with the small dot while its filter is
  set, `disabled` while its layer is off; Left and Right switch side.
  `#ship-filter` carries `data-side="ships|planes"`, and its `aria-label`,
  its head ("Plane filter", "Shows only the planes you tick. The search still
  finds every plane."), the cross's words ("Close the plane filter") and the
  list's `aria-label` follow the side in front. The ships' tabs
  (`#ship-filter-tabs`) show on the Ships side only; the planes' are
  `#plane-filter-tabs`: five `button[role="tab"][data-choice="airline|type|
  country|kind|altitude"]`, ids `plane-filter-tab-<choice>`, "Airline",
  "Type", "Country", "Kind", "Altitude". The find box, All, None, the
  coverage line, the list, the summary and Clear filter serve the side in
  front. The panel closes when the layer of the side in front is switched
  off. Each side remembers its tab while the window is open.
- **The rows.** Airline: by count, most first, "Private or unknown" (null)
  last; words "British Airways (BAW)", or "NAX (name not in the list)"; the
  find box ("Find an airline") finds by those words, so by name or by
  designator. Country: by count, "Not known" last; find box "Find a
  country". Kind: every kind always listed, in the order of the table above,
  then "Not known". Altitude: "On the ground", "Below 10,000 ft", "10,000 to
  30,000 ft", "Above 30,000 ft", "Altitude not known", always all five. Type:
  one `li.filter-group` per family that a plane held has (or the setting
  names), its box mixed when only some of its codes are ticked, and
  `button.filter-expand` showing one `li.filter-row.filter-sub` per code
  (`data-value` the JSON of `[code]`) that a plane held has, or that an
  `only` rule names (a code that only an `except` names is not listed: one
  untick of a family names every code of it); a code that joins or leaves
  "Other types" while the list is open (or one that takes another's place,
  the number of rows staying the same) builds the list again where it stood
  (AMENDED 4 Dec 2026, review fix: the list is rebuilt whenever the codes of
  any row change, `treeShapeKey`, not only when a family's number of rows
  does, so a row never keeps the words and value of a code that has left).
  A family with nothing to unfold ("Not reported", whose one row would say
  the same) has no `button.filter-expand`, but a `span.filter-expand-gap`
  of the same width, so its count stays in line (`canUnfold`).
- **The coverage line.** On Airline always: "Known for 630 of 779 planes.
  From the first three letters of the callsign. Names from Wikidata." (with
  `--source fake`: "Names made up, like the planes."; from
  `plane_airlines_from`). On
  Country always: "Known for ... planes. The country that gave the plane its
  radio address. Never looked up anywhere else." On Type, Kind and Altitude
  only when some plane has no value.
- **The line on the map.** `#plane-filter-note` (`role="status"`), with
  `#plane-filter-note-open` ("Filtered: 97 of 783 planes"; opens the panel on
  Planes) and `#plane-filter-note-clear` "Clear" (tip "Show every plane
  again"), shown while Planes is on, a plane filter is set, and the panel is
  not open on its Planes side. It stands under the ships' line when both
  show, and `#source-notes` under both; a news alert banner moves both down
  (`--filter-note-shift`). The ships' line now also shows while the panel is
  open on its Planes side.
- **The counters.** `fleet:counts` gains `planesHeld`; `planes` and
  `planesInView` count only the planes that pass (the Planes switch and the
  Planes readout show those); while a plane filter is set the Planes
  readout's word "known" becomes "filtered" and its tip says "97 of 783
  planes held pass your filter". `hiddenTracked` is the tracked ship or
  plane while its filter would hide it, and `#details-filtered` then says
  "Hidden by your plane filter: shown while you track it." for a plane.
- **The search.** A RESULT gains `plane_facts`: positions 12 to 15 and the
  altitude (position 11) of a plane's ITEM at the moment of the answer (null
  for a ship); a plane the plane filter hides gets `data-hidden="true"` and
  "hidden by your filter", as a ship does.
- **Keys.** F opens and closes the panel, on the side last shown while its
  layer is on, else on the other side (Ships off and Planes on: Planes); Esc
  closes it on either side. The Settings panel's "Open the ship filter" still
  opens the Ships side.
- **Bus events** (added to `bus.ts`):

  | Event | Sent by | Meaning |
  |---|---|---|
  | `plane-filter:set` | ui (filters) | `PlaneFilter`, already checked (`cleanPlaneFilter`): the plane filter in force; once at the start from `settings.plane_filter`, then on every change. The map side judges every plane once |
  | `plane-filter:counts` | fleet | `{held, shown, airline, type, country, kind, altitude}`, each a list of `[value, planes]` (null: not known), every plane held counted; sent like `ship-filter:counts` (the map side counts ships and planes while the panel is open) |
  | `ship-filter:panel` | ui (filters) | gains `side: "ships" | "planes"`: the side in front; sent again when the open panel changes side |

- **The rules without a page** (`src/planefilterlogic.ts`, tested by
  `src/planefilterlogic.test.ts`): `cleanPlaneFilter`, `compilePlaneFilter`
  and `passesPlane` (made once per change, `Set`s), `altitudeBand`, the
  families' tree (`cleanFamilies`, `familyTree`), the airlines' names, the
  rows and every word above. `writeRule` and the new `treeRows` of
  `filterlogic.ts` serve both sides. The panel's code (`src/ui/filters.ts`)
  is one controller with two "sides".
- **For tests** `window.__maats.fleet` gains `planesFiltered()`: `{held,
  shown, isShown(id), changeMs}`.

### `--source fake`

The made-up planes carry made-up facts, drawn without disturbing the
fleet's own draws (`plane_filter_facts`, a generator seeded by the address):
the airline from the callsign (the airliners' made-up airlines; business
jets and light aircraft fly under their registration: "Private or
unknown"); the type code of the plane, none for 3 in 100 (the fixed planes
always send theirs); the country of the made-up address from the real table
(many made-up addresses lie in no block: "Not known"); the kind from the
class, with "Pelican Global" (PLC) the made-up cargo airline. The fixed
planes: BRL204 (`p:000b01`) BRL, A20N, no country, airliner; QXTBB
(`p:000b02`) no airline, GLF6, no country, business; the hidden BRL9001 BRL,
B789, no country, airliner. No made-up plane is military, a helicopter or a
glider, and none is on the ground at the start. (AMENDED 5 December 2026,
"Plane shapes": the fourteen planes of the made-up flight line stand on the
ground, and among them are military planes, a helicopter, a glider, a
balloon and a drone.)

### Built and tried (4 December 2026)

- Engine and window built in one round, against this contract;
  `tests/engine/test_plane_filter.py` (new) and
  `tests/window/planefilters.test.mjs` (new, in `test:window`) check it; the
  tests that expected a plane ITEM of 12 now expect 16.
- Tried in headless Edge against the build copy's engine with the real
  feed (see "What was measured"), and the real window opened once from the
  build copy in a scratch data folder with the made-up fleet: the Planes
  side, a tick, the line on the map. Screenshots in the git-ignored
  `tests/artifacts/planefilters/`.
- Review fixes (4 December 2026): the Type list rebuilt when its codes
  change (window test i, unit test of `treeShapeKey`); "Not reported"
  without "+"; the airline of a plane follows its callsign (world and
  adsb.fi, above); `plane_airlines_from`; `planefilters.test.mjs` runs in a
  scratch data folder of its own (`maats-planefilters-*` in the system's
  temporary folder, the map pack copied in) and never touches
  `tests/data/settings.json`.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/protocol.py` (`I_AIRLINE` to `I_PLANE_KIND`, `PLANE_ITEM_LENGTH`, `PLANE_KINDS`, `PLANE_FAMILIES`, `ALTITUDE_BANDS`, `plane_types()`, `plane_filter` in `DEFAULT_SETTINGS`, `plane_filter_problem`), `engine/config.py`, `engine/sources/planefacts.py` (new), `engine/sources/adsbfi.py` (the four facts), `engine/sources/fake.py` (the made-up facts, `fake_airline_names`), `engine/world.py` (both kinds' facts), `engine/search.py` (`plane_facts`), `engine/app.py` (`plane_types`, `plane_airlines`), `engine/data/` (`airlines.tsv` and `icao_addresses.txt` new, `plane_types.txt` a column more), `tools/make_airlines.py` (new); tests `tests/engine/test_plane_filter.py` (new) and the tests that expected a plane ITEM of 12 or the settings without `plane_filter` |
| Window | `window/index.html` (`#plane-filter-open`, `#filter-sides`, `#plane-filter-tabs`, `#plane-filter-note`), `window/styles.css`, `src/planefilterlogic.ts` and its test (new), `src/filterlogic.ts` (`treeRows`, `writeRule`'s limit), `src/ui/filters.ts` (two sides), `src/store.ts` (a plane's facts and band per slot), `src/fleet.ts`, `src/ui/topstrip.ts`, `src/ui/details.ts`, `src/ui/search.ts` and `src/searchlogic.ts`, `src/ui/camgroups.ts`, `src/bus.ts`, `src/protocol.ts`; tests `tests/window/planefilters.test.mjs` (new), `src/store.test.ts` |

## Plane shapes

The owner asked (4 December 2026): "Can you also queue a job to create
custom icons for aircraft? 4/2 engine jets, propeler, helicopter, etc."
Decided by the lead (the owner's standing "go with your recommendations"):
every plane is drawn with a SHAPE of its own, chosen from what is known of
it. The shape is a fact of its own, beside the kind: the kind still decides
the plane filter's "Kind" and nothing about filtering changes; the colour
still comes from the class code, as before. Built 5 December 2026.

### The shapes

| id | Words (hover card, details) | What it is drawn as | Examples |
|---|---|---|---|
| `jet4` | Four-engine jet | swept wings, four engines under them | A380, 747, A340, 707 and E-3, Il-76, BAe 146, C-17 |
| `widebody` | Twin-engine wide-body jet | swept wings, two large engines, a broad body | 777, 787, A330, A350, 767, MD-11, DC-10 |
| `jet2` | Twin-engine jet | swept wings, two small engines under them | A320 family, 737, 757, E-jets, A220 |
| `rearjet` | Jet with engines at the tail | swept wings, no engines on them, two at the tail, T-tail | CRJ, ERJ-145, MD-80/90, Fokker 70/100, 717, business jets |
| `turboprop2` | Twin turboprop | straight wings, two engines with propellers | ATR, Dash 8, Saab 340, King Air, Beech 1900, C-295 |
| `turboprop4` | Four-engine turboprop | straight wings, four engines with propellers | C-130, A400M, Il-18, P-3, An-12, Dash 7 |
| `prop1` | Single-engine propeller plane | straight wings, a propeller at the nose | Cessna, Piper, Cirrus, PC-12, TBM, Caravan |
| `twinprop` | Light twin propeller plane | short body, straight wings, two small engines with propellers | Baron, Seneca, DA42, Cessna 310 |
| `helicopter` | Helicopter | a body, a tail boom and two crossed rotor blades | every helicopter |
| `fighter` | Fast military jet | a long pointed body, short swept wings | F-16, Typhoon, Rafale, Hawk, A-10, B-1 |
| `glider` | Glider | very long thin straight wings, a slim body | GLID |
| `balloon` | Balloon or airship | a round envelope with its seams | BALL, SHIP |
| `drone` | Drone | four arms, each with its rotor ring | Q4, Q9, ADS-B category B6 |
| (null) | Not known | the plane silhouette drawn before 5 December 2026 | nothing known about the plane |

`PLANE_SHAPES` in `engine/protocol.py` holds the thirteen ids in this order;
`window/src/planeshapelogic.ts` holds the same thirteen and `"generic"` (the
window's name for null), their words, and how they are drawn. Every shape
is drawn by Planeteer - MAATS from its own outlines (no icon of anyone else),
MIT like the rest.

### On the wire

A plane's ITEM gains position 16, `shape`: one of `PLANE_SHAPES`, or null
when nothing is known. A plane's ITEM has 17 positions (a ship's stays at
16). The protocol version stays 1: a window older than this ignores the
position, and this window draws the generic plane for an ITEM of 16
positions (an older engine), for null and for any value it does not know.
`engine/protocol.py`: `I_PLANE_SHAPE = 16`, `PLANE_ITEM_LENGTH = 17`,
`PLANE_FACTS_EMPTY` gains a fifth None, `PLANE_SHAPES`.
`window/src/protocol.ts`: `I.planeShape`, the ITEM's `fact16`.
`GET /api/object/<id>` gains `shape` (the same value; null for a ship).

World rules (`world.py`): the shape is kept and lent as the four facts are
("Plane filters", "The facts"): a plane's ITEM of 12 positions is filled
out with five nulls and one of 16 with one; a report that gives null keeps
the shape held, and a dropped report gives the held plane a shape it lacks.
The adsb.fi source sends a plane again when only its shape changed in the
same position report.

### Which shape (`planefacts.shape_of(type_code, category, cls)`)

First rule that gives one:

1. **The type.** `engine/data/plane_types.txt` gains a fifth column, the
   shape, hand-assigned for every one of its codes from the manufacturers'
   public facts (how many engines, jet or propeller, where they hang). Not
   when the table says light aircraft or helicopter (class 2 or 3) and the
   plane itself says it is large (category A3, A4 or A5): the register was
   wrong, as `classify` already believes the plane about its size.
   **A business jet (class 5)** comes next, `rearjet`: class 5 is only ever
   known from the type table, so it beats a vague size guess (a made-up
   business jet that lost its type code but still says A2 was drawn as a
   twin turboprop; fixed 5 December 2026).
2. **The ADS-B emitter category the plane sends.** A1 (light) `prop1`; A2
   (small, 7 to 34 t) `turboprop2`; A3 (large) and A4 (757-class) `jet2`; A5
   (heavy) `widebody`; A6 (high performance) `fighter`; A7 `helicopter`; B1
   `glider`; B2 `balloon`; B4 (ultralight) `prop1`; B6 (unmanned) `drone`.
   A0, B0, B3 (parachutist), B5, B7 (space) give none.
3. **The class code.** 1 airliner `jet2`; 2 light `prop1`; 3 helicopter
   `helicopter`; 5 business jet `rearjet`. Military (4) and other (0) give
   none: a military plane is drawn as a fighter only when its category says
   A6 (rule 2).
4. Otherwise null.

A plane on the military list keeps its type's shape (a C-130 stays a
four-engine turboprop).

### The window

- **Dots, then shapes, as before.** Below zoom 8.5 every plane is a dot,
  exactly as today: thousands of dots cost nothing and shapes there would
  only crowd. From 8.5 each plane is drawn as its shape, turned by its
  heading (else its course, as before), in its class colour, over the dark
  rim, as the single silhouette was. The smallest size grows from 20 px at
  8.5 to 26 px three zoom levels in (planes were 16 to 22 px: the shapes need
  a little more room to be told apart). Zoomed further in, a plane is drawn
  at its real size once that is larger: its wingspan (`size_m`, from
  `plane_types.txt`) is the width of its shape's wings (a shape whose wings
  are narrower than its length, the fighter, is drawn longer by as much); a
  plane whose wingspan is not known is drawn at its shape's typical span
  (`TYPICAL_SPAN_M`, 35 m for the generic plane as before).
- **How it is drawn.** One picture (`src/shapes.ts`, painted once at start
  on a canvas, from the outlines in `planeshapelogic.ts`): the ship's two
  cells as before, then one 384 px cell per plane shape and one for its rim
  (a fatter twin), 64 px apart (192 px, 32 apart, until the review of 5
  December 2026: zoomed far in, a big plane was a picture stretched up to
  2.8 times, with soft edges 2 to 3 px wide; now at most 1.4 times at zoom
  18 in Finland. The picture is 3,072 by 1,920 px: painted and decoded once
  at start in about 170 ms, about 50 ms more than before, and about 31 MB
  on the graphics card with its reduced copies, 23 MB more). The planes'
  two IconLayers (`planes-shapes`
  and its rim) keep their ids; the cell of each plane is handed to deck.gl
  as one more column of the store (`instanceIconDefs`, seven numbers per
  plane, written only when a report changes it, never per frame), so that
  no function is called per plane per frame and nothing is allocated per
  frame. Picking, hover, the hover ring, the selection ring and trail, the
  labels and the filters are untouched: the same layers, the same slots.
  `instanceIconDefs` is deck.gl's own column, not public API (checked
  against `@deck.gl/layers` 9.4.2): a test in `planeshapelogic.test.ts`
  ("npm test") reads deck.gl's IconLayer and fails if the column is renamed,
  resized or reordered, so an upgrade cannot quietly draw every plane as the
  generic plane.
- **Globe.** Nothing here depends on the flat map: an IconLayer flat on
  the ground in metres with an atlas works the same on MapLibre's globe.
- **Words.** The hover card of a plane gains a first row "Shape" with the
  shape's words ("Four-engine jet"; "Not known" for the generic plane). The
  details panel gains the row "Shape" right after "Class" (or "Type", or
  first), from `shape` of `GET /api/object/<id>`; no row when the engine
  sent none (an older engine). The hover card agrees (5 December 2026): the
  store notes whether the engine sends shapes at all (`shapesSent`, any
  plane ITEM with position 16), and only then gives position 16 back from
  `itemAt`; an older engine's items come back with 16 positions and the
  hover card has no "Shape" row either (`hoverShapeRow`).
- **For tests** `window.__maats.fleet` gains `planeShapes()`: for every
  plane drawn, `{id, shape, angle, metres}` (the store's own columns), and
  `shapesPicture()`: `{url, mapping}`, the picture and where each cell is.

### `--source fake`

The made-up planes get a spread of types, drawn from generators of their
own seeded by the address (so the fleet's own draws are not disturbed): a
quarter of the short-haul airliners fly an ATR 72, a Dash 8-400 (both then
cruise no faster than 300 kn and no higher than 25,000 ft) or a CRJ900
instead; a third of the light aircraft a DA42, a Baron, a PC-12 or a King
Air 350 (the business jets all have their engines at the tail already).
And a FLIGHT LINE: fourteen fixed
planes (`p:000b10` to `p:000b1d`, callsigns QXSHA to QXSHN, registrations
QX-SHA to QX-SHN, operator "Flight line (made-up)") parked in two rows of
seven at a made-up apron at 60.380 N, 25.100 E (north of Helsinki), 300 m
apart, every one pointing to 045 degrees, on the ground: one per shape in
the order of the table above, the last one with no type code and no class
(the generic plane). Their types: A388, B77W, A20N, CRJ9, AT76, C30J, C172,
DA42, EC35, EUFI, GLID, BALL, Q9, none. They count among the 1,500
(`PLANE_COUNT`). Made-up planes are therefore now sometimes military, a
helicopter or a glider (AMENDS "Plane filters", "`--source fake`").

### What was measured (5 December 2026)

- **Frames, before and after** (a scratch script in the style of the
  window tests, run twice on the build of `main` 892bc55 and twice on this
  one: headless Edge at 1366x768 on the owner's PC, the made-up fleet with
  Planes on, and 10,000 made-up planes of every shape handed to the page as
  one message, 3,000 of them in a box of 1.5 by 1 degrees round 50.5 N 8.5 E).
  Gaps between frames: median 6.9 ms everywhere, before and after (the
  screen's 144 a second). The page's own work per frame, median (95 in 100
  under): dots at zoom 2, before 1.3 and 1.4 ms (2.1, 2.2), after 1.3 and
  1.5 ms (2.0, 2.2); shapes at zoom 9 over the 3,000, before 2.4 and 2.4 ms
  (3.7, 3.9), after 2.4 and 2.5 ms (3.8, 3.6); shapes at zoom 12, before 2.1
  and 2.0 ms (3.4, 3.3), after 2.2 and 2.1 ms (3.2, 3.4). No change beyond
  the run-to-run spread: the shapes cost nothing measurable.
- **Allocation**: the planes' cells are written into two arrays that are
  reused (they grow by doubling) and only when slots move or a shape
  changes; nothing is allocated per plane per frame. The window test's heap
  over 12 seconds of 11,500 planes at zoom 9, collected before each reading:
  +470 KB in one run, -4,531 KB in another: no growth.
- **The message**: the whole-picture `upd` of 10,000 made-up planes grows
  from 1,174,341 to 1,264,330 bytes, 9.0 bytes a plane (+7.7%)
  (`tests/engine/test_plane_shapes.py`, printed with `-s`).
- **Telling them apart** (`planeicons.test.mjs` c, printed): close up (zoom
  16.5), each plane of the flight line shares 0.75 to 0.96 of its pixels
  with its own shape's drawing and at most 0.79 with any other's; the
  closest pairs are the twin turboprop and the four-engine one (0.87 against
  0.78), the single-engine and the twin propeller planes (0.76 against 0.62,
  0.79 against 0.64). At zoom 14.5, where the small ones are drawn at the
  smallest size, the two most alike (the twin jet and the jet with engines
  at the tail) still differ by 44 pixels.
- **After the review (5 December 2026)**: the four-engine jet's pods made
  larger and hung further ahead, the wide-body's body and pod made fatter,
  the picture painted at 384 px a shape. Close up the jets now stand
  further apart: four-engine jet 0.96 against 0.74 for the next (the twin
  jet; was 0.79), wide-body 0.97 against 0.69, twin jet 0.92 against 0.74.
  The other shapes as before (0.76 to 0.94 own, at most 0.77 other). Frames
  with the 10,000 planes in the same full window-test run: work per frame
  median 1.4 ms (dots, zoom 2), 2.2 ms (zoom 9), 2.0 ms (zoom 12); heap
  over 12 s -4,460 KB: the larger picture costs no frames.

### Tests

- `tests/engine/test_plane_shapes.py` (new): every row of `plane_types.txt`
  has exactly five columns and a shape of `PLANE_SHAPES`, every shape but
  none is used, a sample of well-known types, the category and class
  fallbacks, the register that was wrong, the wire position (an ITEM of 17,
  appended last), the world keeping and lending the shape and filling out
  an older ITEM, adsb.fi sending again when only the shape changed, the
  made-up flight line, `shape` in `GET /api/object/<id>`.
- `src/planeshapelogic.test.ts` (new): the shape a value gives (null,
  missing, unknown: generic), the words, the drawn size by zoom and by
  wingspan, the outlines inside their cells; `src/store.test.ts`: the shape
  column follows its plane through slots.
- `tests/window/planeicons.test.mjs` (new, in `test:window`): the flight
  line at zoom 14.5 on a screenshot, each plane matched against every
  shape's own drawing turned the same way (each must look most like its
  own, and no two alike); dots below 8.5; the size by zoom and wingspan;
  hover card and details words; picking, hover and tracking a plane of
  each shape; the filter still hides and shows; frame times and heap with
  10,000 made-up planes (printed); no page errors, no policy violations,
  nothing asked of another machine. Screenshots in
  `tests/artifacts/planeicons/`.

### Built and tried (5 December 2026)

- Engine and window built in one round against this contract. Every one
  of the 377 codes of `plane_types.txt` has its shape; the engine tests that
  expected a plane ITEM of 16 now expect 17; `planefilters.test.mjs` counts
  plane ITEMs of 17.
- How the window hands each plane's cell to deck.gl: deck.gl 9.4.2 takes an
  attribute given by its own name in `data.attributes` as it is
  (`setExternalBuffer`), skipping `getIcon` and its per-object mapping, so
  the IconLayer is not subclassed and no deck.gl code is changed. A shape
  changes only with a report, so the column is written a few times a second
  at most, never per frame.
- The real window opened once from the build copy, with a scratch data
  folder, `--source fake --seed 1 --no-tour`: the map ready 4.0 s after
  start, the flight line at zoom 14.5, the hover card of the helicopter
  ("Shape: Helicopter"), Europe at zoom 9.5; no page errors. Pictures in the
  git-ignored `tests/artifacts/planeicons/` (`real-window-*.png`).

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/protocol.py`, `engine/data/plane_types.txt` (fifth column), `engine/sources/planefacts.py` (`TYPE_SHAPES`, `shape_of`), `engine/sources/adsbfi.py`, `engine/sources/fake.py` (the spread, the flight line), `engine/world.py`, `engine/app.py` (`shape`); tests `tests/engine/test_plane_shapes.py` (new) and the tests that expected a plane ITEM of 16 |
| Window | `src/planeshapelogic.ts` and its test (new), `src/shapes.ts`, `src/layers.ts`, `src/store.ts`, `src/fleet.ts`, `src/protocol.ts`, `src/ui/hovercard.ts`, `src/ui/details.ts`; tests `tests/window/planeicons.test.mjs` (new), `src/store.test.ts`, and the window tests that expected a plane ITEM of 16 |

## Settings panel

A gear at the foot of the right toolbar opens one sheet that brings
together the switches that already exist, the user's own keys and the data
on this PC. The owner asked for it ("Add a settings button in the app,
there, the user can input api keys, turn on/off settings, etc."; "Put the
api keys fields in settings, I'll input them there through the app") and
said "go ahead with the settings panel" on 3 December 2026. This section is
the contract the engine side and the window side are built against at the
same time. Where it and an older part of this file disagree, this section
is right: the data-folder list in "Shape" (keys.json is now also written by
the engine; settings.json no longer holds the Open Waters token), the
`settings` shape in "HTTP routes" (`sound` is gone), the routes table (the
routes below are added; `POST /api/open` has two more forms), "Status
entries and settings" of the News ("no switches for it": there are now),
the order of Esc, and the Starting, Keys and Open Waters rules, each of
which carries a visible AMENDED paragraph. Every key, name and number in
the examples is made up.

- **Nothing new is contacted by itself.** Opening the panel asks the engine
  only. A service is asked only when the user presses Test (or Save of an
  Open Waters token, which tests first) or Download place lists (see
  "Starting", AMENDED again).
- **A key goes from the page to the engine, never back.** The page can send
  a key; no answer, message, error, log line or status entry ever carries it
  (see "Keys", AMENDED).
- **The map keeps working underneath.** The sheet does not stop tracking,
  feeds, the details panel or the ribbon.

### What was decided while writing this (3 December 2026)

The owner accepted every recommendation of the plan (2 December 2026,
17:29); these follow from them, or were decided where nothing was said:

- **`sound` is removed** from the settings: no code reads it, and the alerts
  make no sound by design. A `settings.json` that still holds it loads as
  before (the key is ignored and dropped at the next save); `PUT
  /api/settings` with `sound` answers 400 "unknown setting: sound".
- **`chart` stays, hidden.** Checked against the code as it is now: nothing
  reads it. The market charts (see "History and the chart") are opened per
  figure and do not use it. It stays in the defaults, reserved for sea
  charts later, and the panel does not show it.
- **Units are offered with an honest note:** they change only the weather
  readout today.
- **The last four characters of a saved key are shown**, and only for a key
  of 20 characters or more ("Set · ends a1b2"); a shorter key shows "Set".
- **The Open Waters token moves to keys.json** automatically at the first
  start (see "The real feeds", AMENDED).
- **The Windy map forecast key is listed as "not used yet"**: its state and
  a Remove button only, no box to type into and no Test (its free tier is
  for development only and it would need the key inside the page). No other
  key is offered: no other part of the code uses one.
- **A Windy webcams key is saved without a test** (a new Windy key may take
  a few minutes to work everywhere); an Open Waters token is saved only after
  Open Waters accepted it.
- **Only the camera lists can be cleared.** Map packs, place lists, the
  market history and the map tool are shown with their sizes but cannot be
  deleted from the panel (the market history holds days of the dollar index
  that cannot be fetched again; deleting map packs is not in this version).
  (AMENDED 4 December 2026: maps can now be downloaded and removed in the
  Data tab's Map library; see "Map library". The rest stands.)
- **A new place-list download is used from the next start**, exactly as
  when the tool is run by hand: the engine keeps `places.sqlite` open, so
  the tool leaves `places-new.sqlite`, which the engine moves in at its
  next start. The panel says so.
- **The ship filter is not repeated here.** The Ships tab shows its state
  and opens the ship filter panel.
- **No "reset all settings" and no "remember the layers"** in this version.
- **The full path of the data folder is never shown** (it holds the Windows
  user name and would end up in screenshots): the panel writes
  `%LOCALAPPDATA%\MAATS`, or "the folder named by MAATS_HOME", with an Open
  folder button.

### The button and the keys

- `#settings-open`, the last thing in `#toolbar-right`, under the map
  styles and the "4 more later" line (which keeps `margin-top: auto`, so
  the gear sits at the very foot). A gear icon `#i-gear` (drawn for
  Planeteer - MAATS, in the sprite) over the label "Settings";
  `aria-controls="settings-panel"`, `aria-expanded`, `aria-keyshortcuts=",
  Control+,"`, `data-keys=","`, `data-tip="Settings: display, news and
  camera sources, your own keys, the data on this PC"`. (AMENDED 7
  December 2026: it said "In a window lower than 640 px the toolbar
  scrolls and the gear is reached by scrolling or with the key". The
  toolbar no longer scrolls: from 560 pixels high up, at every width and
  with the ribbon on, the gear is wholly in sight; see "The right
  toolbar's steps".)
- **`,`** opens or closes the panel. **`Ctrl+,`** does the same, and is let
  through the shortcut handler's "no Ctrl" rule as `Ctrl+F` is; pressed
  while typing in a text box it only OPENS the panel (it never closes it,
  so a half-typed key is never lost by it). Neither key was used before.
- **Esc**, one step at a time (the whole chain, replacing the one in
  `shortcuts.ts`): the alert banner while the keyboard is in it; the search
  box while the keyboard is in it; while the keyboard is in the Settings
  panel, a key box with text in it is emptied (and nothing else happens),
  else the Settings panel closes; then the ship filter panel; then the
  Settings panel; then, as before, the chart of a market figure, the
  credits panel, a pinned market card, the list of camera sources, the
  news, a picture shown large, the camera, a destination shown on the map,
  the tracking. The panel handles Esc in its own text boxes itself (the
  shortcut handler ignores keys while typing). (AMENDED 4 December 2026:
  while the first-open tour is open, Esc skips it before anything else,
  except that Esc in the search box closes the search first; see "The
  first-open tour".)
- **Never two sheets on the same side.** Opening Settings closes the ship
  filter panel and the credits panel, and (ADDED after review) the chart of
  a market figure, which otherwise lay over the sheet's left edge; opening
  the filter or the credits (with F, the
  Filter button, the Credits button, or from inside Settings) closes
  Settings. A click on the map does not close it; the ✕ button
  (`#settings-close`), `,`, `Ctrl+,` (outside a text box), the gear and Esc
  do.
- **Focus.** Opened with the keyboard, the focus goes to the tab in front;
  closed, it goes back to the gear (or where the panel was opened from),
  as the credits panel does. Opened with the mouse, nothing is focused.
- **Closing empties every key box** and puts each back to hidden text. The
  tab in front is remembered while the page lives (in memory), and opens
  first next time; at the start of the app it is Display.

### The sheet

`#settings-panel`, a `section` with `role="dialog"`, `aria-modal="false"`,
`aria-labelledby="settings-title"` (`h2#settings-title` "Settings"),
`data-open`, `hidden` while closed. Fixed over the right of the map like the
credits panel: `right: var(--bar)`, from under the top strip to above the
ribbon and the bottom strip, `width: min(34rem, calc(100vw - 2 * var(--bar)
- 1rem))`, z-index above the details panel (it covers the details panel,
which carries on underneath). The style of the credits panel: dark,
`--line-lit` border, the accent on top.

- A header with the title and `#settings-close`.
- A row of tabs, `#settings-tabs` (`role="tablist"`): **Display · Ships ·
  News · Cameras · Your keys · Data · About**, buttons `role="tab"`
  `#settings-tab-<id>` with `data-section` `display`, `ships`, `news`,
  `cameras`, `keys`, `data`, `about`; arrow keys move between tabs. The row
  wraps onto a second line when it does not fit, never scrolls sideways and
  never cuts a word. (AMENDED 7 December 2026: a tab **Hazards**,
  `hazards`, after News; see "Natural hazards".)
- One `role="tabpanel"` per tab, `#settings-<id>`, only the one in front
  shown; it scrolls inside the sheet. The header and the tabs stay put.
- Every switch is a `button role="switch" aria-checked`, as in the camera
  list of the bottom strip. A change takes effect at once and says so beside
  the switch in a `.setting-said` line (`role="status"`): "Saved" for 2 s,
  or the engine's own sentence in plain words when it refused. No Save
  button except for keys.
- Every word is put in as plain text (never HTML), including names that
  come from the engine.

**At 1000 px wide** the sheet covers the details panel and about half of
the map, as the credits panel does (accepted in KNOWN-ISSUES). (CHANGED
after review: this said 34rem, 544 px, and two lines of tabs. Measured, the
sheet is 442 px wide at 1000 px, 443 at 1366 and 490 at 1920, and the tabs
fit on one line down to 1000 px; the row wraps if it ever does not fit.) A
key row puts its buttons under the box. Nothing is cut or overlaps at 1000 by 700, 1366 by 768 and 1920 by
1080, with the ribbon on or off. **At 1366 by 768** the sheet is about 690
px high with the ribbon off, and the Data and News tabs scroll inside it.

#### Display (`#settings-display`)

- **Map style**: four choices in `#settings-style` (`role="radiogroup"`,
  each `data-style`): Operations, Dark, Light, Neon, with the same swatches
  and tips as the toolbar. A choice is the toolbar's own (`chooseStyle`,
  bus `style:set`), and both follow `style:set`. With no map installed the
  four are disabled and the line reads "No map installed: see Data".
  (AMENDED 4 December 2026: a fifth choice, Terrain, and the Terrain
  switches; see "Terrain".)
  (AMENDED 8 December 2026: under Terrain, the group `#settings-globe`
  "Globe" with the switch "Spin the globe slowly"; see "Sky and spin".)
- **Units**: three choices in `#settings-units` (`data-units`): "Metric
  (km/h, °C)", "Nautical (knots, °C)", "Imperial (mph, °F)", saved as
  `units`. Under them, `#settings-units-note`: "For now this changes only
  the weather readout in the top strip and the weather maps' legend. Speeds
  of ships and planes are always in knots." (the weather maps' words added
  4 December 2026, see "Weather maps")

#### Ships (`#settings-ships`)

- `#settings-filter-state`, one line from the filter in force
  (`ship-filter:set`) and the counts (`fleet:counts`): "Off: every ship is
  shown"; "On (Flag, Type): showing 1,204 of 18,900 ships" (the choices
  that hold a rule, in the panel's order and words); with Ships off "Ships
  are off. Your filter is kept for when you switch them on." (or "No filter
  is set" when none is).
- `#settings-filter-open` "Open the ship filter": closes Settings and opens
  the ship filter panel (a new `openShipFilter()` in `ui/filters.ts`, which
  opens and never closes). Disabled while Ships is off, with the tip
  "Switch on Ships to filter them". Nothing of the filter itself is shown
  or changed here.

#### News (`#settings-news`)

- **Alerts**: `#settings-news-alerts`, "Flash a banner when serious news
  arrives" (`news_alerts`, the same as the bell of the News tab; both
  follow the setting).
- **Topics** (ADDED 3 December 2026): `#settings-news-topics`, the same
  twelve tick boxes as the News tab, between the alerts and the sources;
  see "News on the map: what shows when, topics, read pins".
- **Sources**: `#settings-news-list`, one row per status entry of kind
  `news` (`li[data-source="<id>"]`), whether the News layer is on or off
  (the engine lists every source either way, state `off` while the layer
  is off). Each row: the plain name, a switch (on = not in `news_off`), the
  state light and the age, as in the bottom strip. A switch saves
  `news_off` through `PUT /api/settings`; it takes effect at once. In four
  groups, by id (made-up ids of `--source fake` in brackets):
  - **Trade press** (`press-*`; `fake-press`): the publisher's name as the
    entry's `label` says. Under the group: "Planeteer - MAATS shows only the
    headline and a link to the article. JOC, MarineLink, Seatrade, STAT
    Times and OilPrice.com allow personal use only." (AMENDED, 4 December
    2026: "Planeteer - MAATS shows only the headline and a link to the
    article. JOC, MarineLink, Seatrade, STAT Times, OilPrice.com and the
    Panama Canal Authority allow personal use only. The Panama Canal
    Authority starts off: switching it on is your choice." The
    `press-pancanal` row carries the line "Off at first: its terms allow
    personal use only. Asked at most once an hour." AMENDED, 7 December
    2026: the note goes on "Seven feeds whose terms say the same start off
    too: Railway Gazette International, RailFreight.com, RailwayPRO,
    Transport Topics, Logistics Manager, The Waterways Journal and Offshore
    Engineer."; each of those rows carries "Off at first: its terms allow
    personal use only.", and each new feed without a terms page "Its terms
    could not be found; its robots file lets programs read its feed."
    AMENDED again, 7 December 2026, at review: the note goes on "Six feeds
    whose terms could not be found start off as well: Baird Maritime,
    Global Trade Magazine, DC Velocity, Land Line, CargoForwarder Global
    and Payload Asia.", and their rows now carry "Off at first: its terms
    could not be found. Its robots file lets programs read its feed;
    switching it on is your choice." AMENDED, 7 December 2026: the owner
    chose to start those six on; that sentence is gone from the note, and
    their rows carry "Its terms could not be found; its robots file lets
    programs read its feed." again.)
  - **Official alerts** (`fake-alerts`): `usgs` "USGS earthquakes", `nhc`
    "NOAA hurricane centre", `nga` "NGA navigation warnings", (ADDED
    4 December 2026) `ukmto` "UKMTO shipping security reports", `easa`
    "EASA conflict-zone airspace advice", `faa` "FAA
    airport status", `gdacs` "GDACS disaster alerts", `eia` "EIA energy
    articles". UKMTO's line: "Royal Navy reports of attacks, hijackings and
    suspicious approaches, each with its position. Its address is not a
    published service and may stop working without notice." EASA's line:
    "The EU air safety agency's advice to airlines on war-zone airspace.
    Bulletins that name only a country are in the list without a place on
    the map." GDACS and EIA carry a line: "Off at first. This site's robots
    file asks programs to stay away (GDACS: visits only 04:00 to 06:45 UTC;
    EIA: its articles feed). Switching it on is your choice." FAA: "Its terms
    could not be found; US government work is normally public domain."
  - **Chokepoints** (`fake-chokepoints`): `portwatch` "IMF PortWatch".
  - **Oil price** (`fake-oil`): `oil` "Brent oil price in the News panel",
    with the line "The Markets ribbon has its own Brent figure and keeps
    it; to hide the ribbon, switch Markets off."
  - An id the window does not know goes into the group of its kind by its
    prefix, else under "Other", with the entry's `label`.
  - `eia` and `gdacs` stay off by default (`news_off` `["eia", "gdacs"]`,
    unchanged).
  - (ADDED, 4 December 2026) **Opt-in rows.** A row whose entry says
    `opt_in: true` is on when its id is in `news_on` and not in
    `news_off`. Its switch saves `news_on` (and takes the id out of
    `news_off` when switched on), never adds it to `news_off`: copied from
    the cameras' `switchCameraSource`. Every other row saves `news_off` as
    before. The patch sent is `{"news_off": [...], "news_on": [...]}`.
- With `--source none` there are no news sources: "No news sources are
  running (--source none)."

#### Cameras (`#settings-cameras`)

- `#settings-camera-list`: one row per status entry of kind `cameras`
  (`li[data-source]`), the same rows and the same rule as the list of the
  bottom strip (`switchCameraSource` in `camlogic.ts`, `cameras_on` and
  `cameras_off`), with name, switch, state light, licence, and the count.
  Under `es-dgt`: "Its legal notice speaks of personal and private use."
  The Windy row exists only while a Windy webcams key is set; it carries
  "Your own key: see Your keys".
- A line at the top: "Cameras appear when you zoom in (zoom 9 or closer)
  while the Cameras layer is on. The hand-picked live streams at ports and
  airports show from zoom 5."
- "Live streams in YouTube's player": `#settings-youtube-state` gives the
  state in words (the note agreed or not yet). `#settings-youtube-show`
  reads "Show the note" or "Hide the note"; its `aria-expanded` and
  `aria-controls` point at `#settings-youtube-note`, which shows the same
  note as the player's place, with its two links (Google's Privacy Policy
  and YouTube's Terms). `#settings-youtube-ask` ("Ask me again before the
  next stream") is there only once the note has been agreed; it saves
  `youtube_note_ok` false, then hides itself, and the keyboard moves on to
  `#settings-youtube-show`. `#settings-youtube-said` is the status line
  that says the save went through. See "The note before the first
  stream".

#### Your keys (`#settings-keys`)

`#settings-key-list`, one `li[data-key="<name>"]` per key, in this order,
filled from `GET /api/keys` each time the tab is shown (never from the
state, never kept in the page):

| Name | Shown as | What it adds (the row's line) | Where to get one (a button; the engine opens it) |
|---|---|---|---|
| `windy_webcams` | "Windy webcams key" | "Tens of thousands more cameras, from zoom 9." | "Get a free key at api.windy.com" (`{"link": "windy-keys"}`) |
| `openwaters_token` | "Open Waters token" | "Higher limits for ships world-wide: a larger area at a time. Ships work without it." | "Make one at openwaters.io: in your browser, no account" (`{"link": "openwaters-token"}`) |
| `windy_map_forecast` | "Windy map forecast key (not used yet)" | "Planeteer - MAATS does not use this key. Its free version is for development only." | none |

Each of the first two rows has:

- `.key-state`: **"Set · ends a1b2"** (a key of 20 characters or more),
  **"Set"** (a shorter one), or **"Not set"**; after a test this session,
  "· accepted 14:02" or "· refused 14:02" (the time of `test.at`, local).
- `input.key-input#key-input-<name>`: `type="password"`,
  `autocomplete="off"`, `spellcheck="false"`, `autocapitalize="off"`,
  `maxlength="256"`, placeholder "Paste a new key" (or "Paste a new token"),
  inside NO `form` element (so the browser offers to keep nothing). A
  `button.key-show` "Show" / "Hide" turns the text visible for checking what
  was pasted; emptying the box hides it again.
- `button.key-test` "Test": tests the text in the box, or, with an empty
  box and a key set, the saved key. Disabled with an empty box and no key
  set, and for 30 s after a test of that key (the engine counts too).
- `button.key-save` "Save": disabled with an empty box. The Open Waters
  row's button reads "Test and save".
- `button.key-remove` "Remove", only while set. It asks in the row, never
  in a browser dialog: "Remove the Windy webcams key from this PC?" with
  "Remove" and "Keep".
- `.key-said` (`role="status"`): the engine's sentence of the last action.

The `windy_map_forecast` row has `.key-state` and, while set,
`.key-remove`; no box, no Test, no Save.

**The box is emptied the moment the engine answers** a Save or a Test,
whatever the answer, and when the panel closes. The page never puts a key
back into it from anywhere: it never has one. The request that carries a
key is never logged by the page, and an error the page logs names only the
method, the path and the status (as `api.ts` does today).

**Wording** (the engine's `said`, shown as it comes):

| Moment | Sentence |
|---|---|
| Windy key saved, first one | "Saved. The window reloads once to let Windy's pictures in." |
| Windy key saved, replacing one | "Saved. Windy's cameras use the new key from now on." |
| Open Waters token accepted and saved | "Open Waters accepted the token. Saved." (with Ships on: "... Saved. Ships from Open Waters reload for a moment.") |
| Open Waters token refused | "Not saved: Open Waters refused this token. If it is right, too many connections may be open: close any other copy of Planeteer - MAATS and try again in a minute. Ships carry on as before." (CHANGED after review: Open Waters closes with the same code, 1008, for a bad token and for too many connections) |
| Open Waters did not answer on save | "Not saved: Open Waters did not answer, so the token could not be checked. Try again later." |
| Test, Windy accepted | "Windy accepted this key." |
| Test, Windy refused | "Windy refused this key. A key made in the last few minutes may not work yet." |
| Test, Open Waters accepted | "Open Waters accepted this token." |
| Test, Open Waters refused | "Open Waters refused this token. If it is right, too many connections may be open: close any other copy of Planeteer - MAATS and try again in a minute." (CHANGED after review, as above) |
| Test, no answer | "Windy did not answer. Try again later." / "Open Waters did not answer. Try again later." |
| Removed | "Removed from this PC." (Windy: "... Windy's cameras are gone."; Open Waters with Ships on: "... Ships from Open Waters reload for a moment.") |
| Too soon | "Tested a moment ago. Try again in 25 s." |
| keys.json unreadable | "keys.json could not be read, so nothing was changed. Fix or delete it by hand." |
| Not the shape of a key | "A key is 8 to 1,024 letters, digits or signs, with no spaces." |
| settings.json cannot be written (ADDED after review; any setting) | "settings.json could not be written, so nothing was changed. Close any program that has it open, then try again." (500) |
| Removing the Open Waters token while settings.json holds a copy it cannot drop (ADDED after review) | "Not removed: settings.json still holds a copy of the token and could not be changed, so the token would come back at the next start. Close any program that has settings.json open, then try again." (500; keys.json is not touched) |

**The 30-second wait, in the page** (ADDED after review). While it runs, a
line under the key's buttons (`.key-wait`) counts it down, once a second:
"One test every 30 seconds: you can test again in 12 s." For the Open
Waters token, whose "Test and save" asks Open Waters first, "Test and save"
waits too ("Open Waters is asked once every 30 seconds: you can test or
save again in 12 s."), so the page never sends a save it knows will be
refused and never empties the box for nothing. One exception: right after
the Test button had a token accepted, "Test and save" stays ready ("To save
this token, paste it again and press Test and save. Another test in 12
s."), and the engine saves **that very token** without asking Open Waters
again (below). A Windy key is saved without a test, so its Save never waits.

**The reload after a Windy key.** The page's security policy is fixed when
the page loads, so Windy's picture and player hosts are let in only by a
new load. When `PUT /api/keys/windy_webcams` answers `"reload": true`, the
panel shows the sentence for 1.5 s, notes in `sessionStorage` (inside
try/catch; nothing happens without it) that Settings should open at Your
keys, and calls `location.reload()`. The cookie is still valid. After the
reload the panel opens at Your keys with the line "Windy webcams key saved.
Windy's cameras show from zoom 9 while Cameras is on." The reload closes the
details panel and stops the tracking; the layers stay on (the engine holds
them). (ADDED after review: the map comes back where it was. The page
keeps the map's last centre and zoom in a second `sessionStorage` note,
`maats-settings-view-before-reload`; `map.ts` reads it once as the map is
made, checks it, uses it instead of the start view and removes it. Without
storage the map starts at the world view as before.) Replacing a key and removing one never reload (on removal the old
hosts stay allowed until the next start, and nothing asks them).

#### Data (`#settings-data`)

From `GET /api/storage` (asked when the tab is shown) and the state's
`packs` and `places`. Sizes in Windows' wording: powers of 1024 named KB,
MB, GB, TB, three significant figures, cut rather than rounded ("7.56 GB",
"6.84 MB", "56.0 MB"), and whole bytes under 1 KB ("118 bytes"). Written by
`windowsSize(bytes)` in `settingslogic.ts`.

- **Map packs** (AMENDED 4 December 2026: replaced by the Map library,
  `#settings-maps`, with Download and Remove buttons; see "Map library").
  It was `#settings-packs`, one row per pack:
  "world-z11 · zoom 0 to 11 · 7.56 GB". With none: "No map installed. To
  get one, run `tools\get_pack.py` (see the README)." Then the line "To get
  another map: run `python tools\get_pack.py --maxzoom N`. See the README."
  No download and no delete here.
- **Place lists**: `#settings-places`. `#settings-places-state`: "Built 2
  Dec 2026 · 71.2 MB" (`places.built`, local date; the size from storage),
  "Built 2 Dec 2026, with gaps: Update fetches what is missing" when
  `partial`, "Not downloaded. Ships' destinations show the port code's
  country only." when `none`, "Made-up lists (test data)" with `--source
  fake`, and "A newer download is waiting: it is used from the next start."
  when storage says `waiting`. Under it: "About 42 MB, once, from GeoNames,
  Wikidata, OurAirports and Natural Earth. Takes a few minutes. Used from
  the next start of Planeteer - MAATS."
  - `#settings-places-get`: **"Download place lists"** when none, **"Update
    place lists"** otherwise. Pressed: `POST /api/places/download`. While a
    job runs the button is disabled and reads "Downloading…", and
    `#settings-places-progress` (a `progress` element, `max` = `of`,
    `value` = `step`) with `#settings-places-line` (the job's `line`) shows
    under it; the page asks `GET /api/places/download` once a second while
    the job runs and the Data tab is in front (and once when the tab is
    shown). Done: "Downloaded. Close Planeteer - MAATS and start it again
    to use the new lists." (or "... with gaps: some parts did not arrive;
    Update later fetches them."); failed: the job's `line` (the tool's own
    FAILED sentence). The job goes on when the panel closes.
- **Data folder**: `#settings-folder` "%LOCALAPPDATA%\MAATS" (or "the folder
  named by MAATS_HOME"), from storage's `folder`; `#settings-folder-open`
  "Open folder" (`POST /api/open {"folder": "data"}`).
- **On this PC**: `#settings-caches`, one row per storage part
  (`li[data-part]`): its words, size and file count, and its note. Only
  `camera-lists` has a button, `.part-clear` "Clear", disabled while the
  Cameras layer is on with the tip "Switch Cameras off first". Pressed:
  `POST /api/storage/clear {"what": "camera-lists"}`, then the row shows
  the new size and "Cleared. Each list is fetched again, at most once a day,
  when you next switch Cameras on."
- The line "Kept in memory only, gone when you close the app: the news,
  Windy's camera squares, photos and the market figures."

#### About (`#settings-about`)

- `#settings-version`: "Planeteer - MAATS 0.1.0" (the state's `version`),
  and "Not for navigation."
- `#settings-licence`: "MIT licence. The data each service sends keeps its
  own terms: see the credits."
- `#settings-credits` "Open the credits": closes Settings and opens the
  credits panel (bus `credits:open`).
- `#settings-project` "Project page": `POST /api/open {"link": "project"}`
  (the engine opens `PROJECT_URL`).
- ADDED December 2026 ("Installing", "Knowing about updates"; filled by
  `ui/update.ts`): `#settings-copy` under the version, "Installed in
  %LOCALAPPDATA%\Programs\Planeteer-MAATS" or "Developer copy, set up from the
  source: update it with git pull and a rebuild."; the head "Updates" with
  the switch `#settings-check-updates` "Check for updates" (the setting
  `check_updates`, saved at once, "Saved" beside it) and under it the
  sentence "Once a day the app asks GitHub whether there is a newer version.
  GitHub sees your internet address and the app's version, nothing else.";
  `#settings-update-check` "Check now"; `#settings-update-whatsnew` "What's
  new" (only while a newer version is on offer, also after Later);
  `#settings-update-install` "Update" (round 3: only while `can_update` and
  no update runs; "Update now" after the question about a running
  download, which the result line then says); and the
  line `#settings-update-result`: "Not checked yet.", "Asking GitHub…", "You
  have the newest version (checked today at 16:40).", "Version 0.2.1 is
  available (15.4 MB). Update downloads it and restarts the app on it: your
  maps, settings and keys stay." (after its update did not start: "... Its
  update did not start before: download it by hand from its page and run
  Install; your maps, settings and keys stay."), the update running
  ("Downloading 0.2.1 · 6.10 MB of 15.4 MB · about 20 s left.") or its
  engine's sentence when it stopped, the notes "Updated to 0.2.1." or "The
  update to 0.2.1 did not start; …" before what the last check found (a developer copy: "Version 0.2.1 is
  on GitHub.", the way to update it being in the line above), "No version
  has been published yet (checked …).", "GitHub asks us to wait; next try
  today at 17:05.", "Could not reach GitHub; next try today at 22:40." (both
  after the sentence of a newer version found before, when there is one),
  "Checking is off.", or the engine's refusal ("Checked a moment ago. Try
  again in 42 s.").
- (ADDED 4 December 2026) `#settings-tour` "Show the tour again": closes
  Settings and opens the first-open tour at its first step (see "The
  first-open tour").

### Routes

All behind the existing guard (Host `127.0.0.1:<port>`, an `Origin` header
either absent or the engine's own, the cookie `maats`). **The routes of this
section also need:**

- the header **`X-MAATS-Page: 1`** on every request, GET included (403
  `{"error": "not from the page"}` without it). The page's `fetch` adds it;
  another site's page could send it only after asking the engine first (a
  CORS preflight), and the engine never answers one;
- on `PUT`, `POST` and `DELETE`, an **`Origin` header that is present** and
  is `http://127.0.0.1:<port>` (403 `{"error": "wrong origin"}` when it is
  missing). Not on GET: the browser sends no Origin on a same-origin GET;
- a body sent as `application/json` where there is a body (415 otherwise),
  as every route;
- **every answer of them, errors included, goes through `_reply`** (and so
  through `Keys.redact`), never a bare `web.json_response`. (ADDED after
  review: so do `PUT /api/settings` and `POST /api/layers`, which the panel
  uses too; a name they repeat in an error is cut to 40 characters.)

Plus the two new forms of `POST /api/open` (which keeps its own rules).

| Route | Body | Answer |
|---|---|---|
| `GET /api/keys` | none | `{"keys": [KEYROW, KEYROW, KEYROW]}`, the three names in the order above, whether set or not |
| `PUT /api/keys/<name>` | `{"value": "<key>"}` | 200 `{"saved": bool, "key": KEYROW, "test": TEST \| null, "reload": bool, "said": "<sentence>"}`. `windy_webcams`: saved without a test; `reload` true when this save created the Windy camera source (it did not exist before). `openwaters_token`: tested first (counts as that key's test for the 30 s rule); saved only when the test is `accepted`, else `saved` false with the test and the sentence. Errors: 400 `{"error": "unknown key name"}`; 400 for `windy_map_forecast` ("This key is not used by Planeteer - MAATS yet"); 400 for a `value` that is missing or not 8 to 1,024 plain visible characters once trimmed (`_KEY_SHAPE`; the sentence of the table, never the value); 409 keys.json unreadable; 429 too soon (Open Waters only) |
| `POST /api/keys/<name>/test` | `{"value": "<key>"}` or `{}` | 200 `{"key": KEYROW, "test": TEST, "said": "<sentence>"}`. With `value`: tests that text and saves nothing. With `{}`: tests the saved key (400 "No key is set to test" when none). At most one test per name per 30 s, whoever asked (429 `{"error": "Tested a moment ago. Try again in 25 s."}`). 400 unknown name, `windy_map_forecast` ("This key cannot be tested"), or a bad value |
| `DELETE /api/keys/<name>` | none | 200 `{"key": KEYROW, "said": "<sentence>"}` (`set` now false); removing a key that is not set answers the same. 400 unknown name; 409 keys.json unreadable |
| `GET /api/storage` | none | STORAGE |
| `POST /api/storage/clear` | `{"what": "camera-lists"}` | 200 STORAGE after clearing. 400 `{"error": "only the camera lists can be cleared"}` for anything else; 409 `{"error": "Switch Cameras off first"}` while the Cameras layer is on |
| `POST /api/places/download` | `{}` | 202 `{"job": JOB}` (started). 409 `{"error": "The place lists are already being downloaded"}` while a job of this engine runs. (CHANGED while building the engine: when the tool is already running by hand, the engine cannot see that before starting it, so the POST answers 202 and the job fails at once with the tool's own sentence, "FAILED: the tool is already running (another window?); let it finish, then try again".) 409 `{"error": "Nothing is downloaded with --source none"}` |
| `GET /api/places/download` | none | `{"job": JOB \| null}`: the running job, or the last one of this engine's life, or null |
| `POST /api/open` | `{"folder": "data"}` | NEW FORM: the engine opens the data folder in Windows' Explorer (`os.startfile` on that one fixed folder; never a path from the page); 204, 500 if it could not |
| `POST /api/open` | `{"link": "windy-keys" \| "openwaters-token" \| "project"}` | NEW FORM: the engine opens that fixed address in the PC's browser: `https://api.windy.com/keys`, `https://openwaters.io/ais/`, `PROJECT_URL`; 204; 400 for another id. The 400 for a wrong body now names the five forms. (ADDED 4 December 2026, "The first-open tour": `"openwaters-token-page"` opens `https://openwaters.io/ais/token`.) |

```
KEYROW  = {"name": "windy_webcams", "label": "Windy webcams key", "set": true, "ends": "a1b2" | null,
           "used": true, "testable": true, "test": TEST | null}
TEST    = {"result": "accepted" | "refused" | "no answer", "said": "Windy accepted this key.",
           "at": 1764600000.0}
STORAGE = {"folder": "%LOCALAPPDATA%\\MAATS" | "the folder named by MAATS_HOME",
           "parts": [PART, ...], "memory_only": ["news", "windy squares", "photos", "market figures"]}
PART    = {"id": "camera-lists", "label": "Camera lists", "bytes": 7130000, "files": 26,
           "clear": true, "note": "Fetched again, at most once a day, when Cameras is on."}
JOB     = {"state": "running" | "done" | "failed", "step": 3, "of": 10,
           "line": "GeoNames cities1000.zip: 10.6 MB", "gaps": false,
           "started": 1764600000.0, "ended": 1764600300.0 | null, "restart": false}
```

- `ends`: the last four characters, only when the key is 20 characters or
  longer, else null; null when not set. Nothing else of a key is ever in an
  answer. `used` is false and `testable` false for `windy_map_forecast`.
  `test` is the last test of that name in this engine's life (memory only,
  never written), or null.
- STORAGE `parts`, in this order, each counted fresh at every answer (in a
  thread, not on the engine's loop; links and junctions are read for their
  sizes only and never cleared through): `packs` "Map packs, fonts and
  symbols" (`packs/`; note "Delete a pack by hand in the folder, with the
  app closed.", AMENDED 4 December 2026 to "Remove maps in the Map library
  above."), `places` "Place lists" (`places/`, with `"waiting": true`
  when `places-new.sqlite` is there), `camera-lists` "Camera lists" (the
  `*.json` files directly in `cameras/`; the only one with `clear` true),
  `market-history` "Market chart history" (`markets/history/`; note "Kept
  so the charts open without asking again. Part of the dollar index's past
  cannot be fetched again."), `tools` "Map tool (pmtiles.exe)" (`bin/`). A
  part whose folder is missing is there with 0 bytes and 0 files.
- **Clearing the camera lists** removes only the regular files
  `cameras/*.json` and `cameras/*.json.tmp` directly in that folder, never a
  folder, never through a link or junction, never anything else. (ADDED
  while building the engine: when `cameras/` is itself a link or junction,
  nothing is cleared. The camera store also forgets the lists it holds in
  memory, so each list really is fetched again when Cameras is next on; a
  source that failed lately still waits out its pause first.)
- JOB `step` and `of` come from the tool's progress lines (below); `line`
  is the tool's last plain line with the data folder's full path replaced
  by `%LOCALAPPDATA%\MAATS` or "the MAATS_HOME folder", cut to 200
  characters, and redacted; `gaps` is true for "SUCCESS, with gaps";
  `restart` is true when the job is done (the new lists are used from the
  next start).

### The engine

- **`engine/keys.py`.** A fixed table `KNOWN` of the three names (name,
  label, used, testable). `Keys.set(name, value)`, `Keys.remove(name)`
  (the value moves to a "retired" list) and `Keys.watch(value)` (a value
  that was only tested). `redact` blanks every key held, retired or
  watched, until the app closes; `KeyGuard` keeps working on the same
  object, so it sees them at once. **A value received by a key route is
  watched before it is sent to a service or saved.** (CHANGED after review.
  It used to be watched before anything else, whatever it was: then a plain
  word sent by mistake, to an unknown name, refused for its shape or for
  coming too soon, was blanked out of every later answer, and a value that
  happened to be a piece of the engine's own JSON, such as `{"version":`,
  broke every later answer. Now only a value that passed the name, shape
  and 30-second checks is watched, just before it goes to a service or into
  keys.json; a value refused before that goes nowhere, is never repeated
  and needs no blanking. At most 32 watched values and 32 retired keys are
  remembered, the oldest forgotten first; the keys in use are always
  blanked.) **What goes to the window is blanked inside its string values,
  never in the finished JSON text** (ADDED after review): `_text` writes
  the JSON, and only when a key appears anywhere in it writes it again from
  a copy whose strings (names of objects included) have every key replaced
  by "[key hidden]". So a blanked value can never break the JSON or blank
  one of its names. A key that is all digits is not looked for inside
  numbers.
  `save_keys(home, name, value | None)`: reads the current file; when the
  file exists and cannot be read as one JSON object (unreadable, over
  64 kB, not JSON, not an object), REFUSES (nothing is written; the route
  answers 409). Otherwise changes that one name, keeps every other name and
  value exactly as found (unknown names and values included), writes
  `keys.json.tmp` (UTF-8, indent 2) and swaps it in with `os.replace`. A
  missing file is created.
- **The testers** (in `keys.py`, or a small `engine/keytest.py`), one
  request each, 10 s at most, no redirect followed, the key only in a
  header:
  - Windy webcams: `GET https://api.windy.com/webcams/api/v3/webcams?limit=1`
    with `x-windy-api-key`. 200 = accepted; 401 or 403 = refused; anything
    else, a timeout or no connection = no answer.
  - Open Waters: its OWN short websocket to `wss://ais.openwaters.io/v1/stream`
    with `Authorization: Bearer <token>` and the User-Agent with the
    project's address, never the live source's connection (which carries the
    old token or none). The first frame `{"type": "welcome", ...}` within
    10 s = accepted; a refused handshake (401, 403) or a close with code
    1008 = refused; anything else = no answer. Then it hangs up at once. It
    takes one connection from the Open Waters source's own stream budget
    (never more than 6 a minute together).
  - Nothing of a service's answer is passed on: the sentence is the
    engine's own (table above). Errors are logged as `str()`, never `repr()`
    (see `_safe` in `openwaters.py`), and through the redaction anyway.
  - With `--source fake` no service is ever contacted: a made-up tester
    answers after 0.3 s: a key containing `accept` is accepted, one
    containing `silent` gets no answer, any other is refused. With
    `--source none` every test answers "no answer" with the sentence "No
    service is asked with --source none." Only `--source live` asks the
    real services. The addresses the testers use are attributes of the
    Engine (`windy_api`, `openwaters_base`) that only the tests change, to a
    stand-in on 127.0.0.1.
- **After a save or a removal.**
  - `windy_webcams` with `--source live`: the camera store gains
    `add_source()` and `remove_source()`; a first key adds a
    `WindyWebcams` (it joins at once when Cameras is on), a new key replaces
    it, a removal removes it (its cameras leave the map). The page policy
    (`store.page_policy()`) follows at the next page load. With `fake` or
    `none` only the file changes; `reload` is true when the key went from
    not set to set, so that the page's reload can be tested.
  - `openwaters_token`: `OpenWaters.set_token(token | None)`. With Ships
    on, the source is stopped and started again (its ships blink out for a
    moment; its pacing and pauses outlive this, as they outlive a switch off
    and on). With Ships off the token is used at the next start of the
    layer. (CHANGED while building the engine: a pause that was for a
    REFUSED token, 401 or 403, ends when the token changes, because the
    token it refused is gone; a pause for "slow down" or a broken service
    stands.)
- **Order at start** (`Engine.__init__`): the keys are loaded BEFORE the
  sources are made, the Open Waters token is moved (see "The real feeds",
  AMENDED), and `make_sources` takes the token from `Keys`
  (`saved_token()` goes).
- **`engine/protocol.py`**: `sound` leaves `DEFAULT_SETTINGS`; `chart`
  stays. **`engine/config.py`**: `sound` leaves `_problem` (so it is an
  unknown setting); `PRIVATE_KEYS` stays only so that a token the move
  could not take (keys.json unreadable) is kept in settings.json and still
  used, and removed from there when the user removes the token.
- **The place-list job** (`engine/placejob.py`, new). At most one at a
  time. With `--source live` the engine runs `tools/get_places.py
  --progress` as a child process: `sys.executable`, the repository folder as
  its working folder, the engine's own environment (so the same data
  folder), no console window (`CREATE_NO_WINDOW`), stdout and stderr
  together, read line by line. `--base-url` is added only from the
  Engine's attribute `places_base_url`, which only the tests set (to a
  stand-in on 127.0.0.1; the tool refuses any other host). A line
  `@progress <done> <total> <words>` sets `step`, `of` and `line`; every
  other line sets `line`. Exit code 0 = done, anything else = failed. When
  the engine shuts down, a running tool is ended (the tool's own rules
  leave nothing half-done in use). With `--source fake`: a made-up job of
  four steps 0.5 s apart that writes nothing and ends done with the line
  "Made-up lists: nothing was downloaded." With `--source none`: 409.
- **`tools/get_places.py`** gains `--progress`: before each file, before
  Wikidata and before the build it prints `@progress <done> <total>
  <words>` (total 10 today: 8 files, Wikidata, the build), and nothing else
  changes.

### The window

- `src/ui/settings.ts` (new): the gear, the sheet, the seven tabs, the key
  rows, the Data tab's job. Exports `toggleSettings(byKeyboard)`,
  `openSettings(section?)`, `closeSettings(): boolean` and
  `settingsEscape(): boolean` (the keyboard-in-panel step of Esc).
- `src/settingslogic.ts` (new) with `settingslogic.test.ts`: the plain
  rules, tested without a browser: the news groups and plain names, the
  filter state's words, `windowsSize`, the key state's words (`Set · ends
  a1b2`, `Set`, `Not set`, the test time), checking a KEYROW, TEST,
  STORAGE and JOB from the engine (untrusted: anything else is dropped), and
  the Data tab's words.
- `src/api.ts`: `getKeys()`, `saveKey(name, value)`, `testKey(name,
  value?)`, `removeKey(name)`, `getStorage()`, `clearStorage(what)`,
  `startPlaces()`, `getPlacesJob()`, `openFolder()`, `openLink(id)`; each
  sends `X-MAATS-Page: 1`, and a refusal throws `EngineSaid` with the
  engine's sentence. The existing signatures do not change.
- `src/net.ts`: a `saveSettingsNow(patch): Promise<Settings>` that saves,
  publishes the new state, and rejects with the engine's sentence, for the
  panel's "Saved" or error line. `settings:set` stays as it is for the
  others.
- `src/protocol.ts`: `sound` leaves `Settings`; the KEYROW, TEST, STORAGE
  and JOB types. `window/devserver.mjs` loses `sound` too.

### Tests

- **Engine** (`tests/engine/test_settings_panel.py`, new; every key made
  up, `MAATS_HOME` a test folder, the services played by a stand-in on
  127.0.0.1):
  - each route's answers and errors; the header and Origin rules (no
    `X-MAATS-Page`, no Origin on a write, a foreign Origin: 403);
  - a made-up key, once saved, tested, refused, replaced and removed,
    appears in no answer (routes, `/api/state`, `/api/keys` beyond `ends`),
    websocket message, status entry, log line (with `KeyGuard` on, and with
    a refused handshake raising an aiohttp error whose `repr` holds the
    header), exception text, `settings.json` or any file but `keys.json`;
  - keys.json: other names kept exactly; a broken file is refused and left
    untouched byte for byte; a failure while writing leaves the old file
    whole (`.tmp` then swap);
  - a refused Open Waters token is not saved and the running source keeps
    its old token; an accepted one restarts the source with Ships on;
  - the move of `openwaters_token` from settings.json at start: moved and
    removed; kept where it is when keys.json is unreadable; a different
    token already in keys.json wins and the old one is left, unused;
  - the 30 s rule; `--source fake` testers contact nothing; `--source none`;
  - storage: sizes, clearing only `cameras/*.json`, 409 with Cameras on, a
    junction never followed by the clearing;
  - the place job against the stand-in with `places_base_url`, its
    progress, its scrubbed lines, one at a time, the fake job, 409 with
    `none`; the tool's `--progress` lines;
  - `sound` gone (400 on PUT; an old settings.json still loads); the tests
    that used `sound` as a harmless setting use `units` instead.
- **Window** (`tests/window/settings.test.mjs`, new, added to
  `test:window`; against `--source fake`, made-up keys only, screenshots to
  `tests/artifacts/settings/`, never with a key box holding text): the gear,
  `,`, `Ctrl+,` (and from a text box: opens only), Esc in its order (a key
  box first, then the panel, the ship filter before Settings); the tabs and
  their wrap; a map style and units from the panel, in step with the
  toolbar; a news switch and a camera switch taking effect (`news_off`,
  `cameras_off` in the engine's answer); the Ships tab's words and its
  button handing over to the ship filter; a key saved, tested (accepted,
  refused, no answer), replaced and removed, the box empty after every
  answer, the made-up key nowhere in the page's DOM, its inputs' values or
  the console afterwards; the reload after a first Windy key, the panel
  back at Your keys; the Data tab's sizes, the fake download's progress and
  its end, Clear refused with Cameras on; About's credits button; the
  layout at 1920 by 1080, 1366 by 768 and 1000 by 700 with the ribbon on
  and off. `tests/window/harness.mjs` where it needs to know the file.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/keys.py` (`KNOWN`, `set`, `remove`, `watch`, the retired list, `save_keys`, the testers, or a new `engine/keytest.py` for them), `engine/app.py` (the routes, the header and Origin rule, `_reply` everywhere, keys before sources, the move of the token, the two new `/api/open` forms, the tester and job attributes), `engine/config.py` (`sound` out; `PRIVATE_KEYS` for the move only), `engine/protocol.py` (`sound` out of `DEFAULT_SETTINGS`), `engine/sources/__init__.py` and `engine/sources/openwaters.py` (token from `Keys`, `set_token`, restart, `saved_token` gone), `engine/cameras/store.py` (`add_source`, `remove_source`), `engine/cameras/sources/windy.py` (as needed for that), `engine/storage.py` (new: the parts and the clearing), `engine/placejob.py` (new), `tools/get_places.py` (`--progress`); tests `tests/engine/test_settings_panel.py` (new) and the tests that use `sound` (`conftest.py`, `test_api.py`, `test_safety.py`, `test_news_api.py`, `test_world.py`) |
| Window | `window/index.html` (`#i-gear`, `#settings-open`, `#settings-panel` and every id above), `window/styles.css`, `src/ui/settings.ts` (new), `src/settingslogic.ts` and its test (new), `src/ui/shortcuts.ts` (`,`, `Ctrl+,`, the Esc chain), `src/ui/mapbar.ts` (the gear's place, if wired there), `src/ui/filters.ts` (`openShipFilter`, closing Settings), `src/ui/creditspanel.ts` (closing Settings), `src/api.ts`, `src/net.ts`, `src/protocol.ts`, `src/ui/index.ts`, `src/main.ts`, `window/devserver.mjs`; tests `tests/window/settings.test.mjs` (new, in `test:window`) and `tests/window/harness.mjs` |
| Joining the halves | `README.md` (the Settings panel; "edit settings.json" and "create keys.json" replaced by the switch or the key row where one now exists, the hand edit kept as a second way), `docs/KNOWN-ISSUES.md` (what was and was not tried; the units note; the reload; keys.json stays plain text) |

### The engine as built (3 December 2026)

The engine side was built to this section. Where building it showed a gap,
the engine does the following, and the text above is marked CHANGED or
ADDED where it stands:

- **Two answers the tables above did not name.** A failure to WRITE
  keys.json (a full disk, a file in use) answers 500 `{"error": "keys.json
  could not be written, so nothing was changed."}`, and the old file stays
  whole. A panel route whose body is not a JSON object sent as
  `application/json` answers 415 or 400 `{"error": "the body must be a JSON
  object sent as application/json"}`, through `_reply` like every other
  answer of these routes. The 403s of the header and Origin rule also go
  through `_reply`.
- **The 30 s rule counts from the moment a test starts**, so two presses at
  once give one test and one 429. A Windy save does not count (it tests
  nothing). The last test of a name (KEYROW `test`) is forgotten when a
  new Windy key is saved or a key is removed: it would describe another key.
- **The Open Waters tester takes the source's stream budget inside its
  10 s**: if the budget is spent, the test answers "no answer" rather than
  waiting longer.
- **`POST /api/open {"folder": "data"}`** creates the data folder first if
  it does not exist yet. Its errors are logged by their type only, since an
  error about a folder names its full path.
- **keys.json as the engine writes it:** UTF-8 without a byte-order mark,
  indent 2, names in the order they were found, letters outside English
  kept as they are. A removal of a name that is not in the file writes
  nothing; a removal with no file creates none.
- **The place job's own failure lines:** "FAILED: the place-list tool could
  not be started." and "FAILED: stopped when Planeteer - MAATS closed." The
  scrubbing of a line also replaces the user's own folder
  (`%USERPROFILE%`), not only the data folder. The size count of a part
  stops after 200,000 files.
- **The made-up job** answers `of` 4 from the first answer.
- **Engine attributes for the tests:** `windy_api`, `openwaters_base`,
  `places_base_url` (a property that sets the job's `--base-url`) and
  `open_folder` (what opens the folder; `os.startfile` on Windows).
- **The token move at start**, as "The real feeds", AMENDED says, plus: a
  token in settings.json that is not the shape of a key is neither moved
  nor used (one log line, without it), and is blanked like a key.

### The window as built, and the two halves joined (3 December 2026)

The window side was built to this section, against the engine's real
routes. Where the text above said nothing, or the window does a little
more, it does the following:

- **The sheet is solid**, not slightly see-through as the credits panel is:
  the news list showed through it and made it hard to read.
- **A news alert banner stands in the free part of the map** while the
  sheet is open (only its place changes), so that its close button is never
  under the sheet.
- **With News or Cameras off**, the source rows keep their switches but
  hide their state lights, and one line says "News is off: no source is
  asked until you switch it on." (the same for Cameras), instead of every
  row saying "off" beside a switch saying on.
- **GDACS and EIA each get their own "Off at first" line** (the two halves
  of the combined sentence above).
- **Enter in a key box does what Save does** ("Test and save" for Open
  Waters). The page never checks a key's shape itself: it always sends the
  key and shows the engine's own sentence.
- **Leaving the Your keys tab also empties the key boxes**, not only
  closing the panel. After a keyboard user saves or tests, the keyboard
  stays in that row.
- **The answer line is green** for "Saved" and accepted, **red** for a
  refusal or no answer.
- **Sizes of 1000 or more of one unit are written in the next unit**, as
  Explorer does ("0.97 MB", never "1000 KB").
- **A `folder` from the engine that is neither of its two forms** is shown
  as "the data folder", so that a full path can never appear.
- **The made-up download ends with its own line**, "Made-up lists: nothing
  was downloaded.", instead of "Downloaded...".
- **`api.saveSettingsSaying`** was added beside `api.saveSettings` (which
  keeps its signature): `saveSettingsNow` in `net.ts` uses it, to show the
  engine's refusal sentence.
- **The tabs fit on one line** at 1000, 1366 and 1920 px wide, not two as
  expected above: the sheet is narrower than the 544 px guessed there
  (measured 442 px wide at 1000 by 700, 443 at 1366 by 768, 490 at 1920 by
  1080). They would wrap if they did not fit. Measured heights, ribbon off and on: 1012 and 982 px at 1920 by
  1080, 707 and 680 at 1366 by 768, 639 and 612 at 1000 by 700.
- **Joined:** `tests/window/settings.test.mjs` had a stand-in for the
  panel's routes while the engine half did not exist yet; it is gone, and
  the test fails if the engine does not answer them itself (see "Tests").
  No route, shape or sentence of the engine had to change to fit the
  window, nor the reverse.

### Found in review and fixed (3 December 2026)

Two reviews of the joined panel found the following; each is fixed, with a
test, and marked CHANGED or ADDED where it stands above:

- **A settings.json that cannot be written never stops the app.** It used
  to: the token move at start rewrites settings.json, and a read-only file,
  or one held for a moment by antivirus or a sync tool, stopped the engine
  before the window opened, at every start. Now `Settings.drop_private`
  answers False and changes nothing when it cannot write; the token is
  still copied to keys.json and used, the copy in settings.json stays
  (unused, blanked) and is taken out at a later start. `Settings.merge`
  puts its values back when the save fails, and `PUT /api/settings`
  answers 500 with the sentence of the table. A failed save leaves no
  `settings.json.tmp` behind. Removing the Open Waters token takes the copy
  out of settings.json FIRST, and when it cannot, removes nothing (500):
  the copy would otherwise move back into keys.json at the next start.
- **The redaction** blanks keys inside the values of a message, never in
  its JSON text, and remembers only values that reached a service or
  keys.json, at most 32 of them (see "The engine", `engine/keys.py`).
- **"Test, then Test and save" of the same Open Waters token** is no longer
  refused for 30 s. The engine remembers, in memory only, a salted SHA-256
  of the token the Test button last had accepted, for 30 s; a save of that
  very token within them is saved at once with that test, without asking
  Open Waters again, and the memory is used once. Any other token still
  waits its 30 s (429). The page's side is "The 30-second wait, in the
  page", above.
- **A place-list download can no longer stay "running" for good.** A line
  of the tool longer than the reader takes (64 kB), or any other failure
  reading its output, ends the tool and the job with "FAILED: the
  place-list tool stopped."; a new download can then be started.
- **The Open Waters tester** treats a "welcome" whose role is "anonymous"
  as refused (a token is never let in as a visitor without one), and its
  refusal sentence says that too many connections give the same answer.
- **Not changed:** two engine timing tests (`test_placedb.py`'s lookup and
  `test_search.py`'s index of 17,000) and the window's filter speed test
  can fail while the PC is busy and pass when run alone; nothing in the
  Settings work touches them.

## Map library

Added 4 December 2026. The owner asked: "The settings show maps in data,
but only the command to download the detailed map. I want more map types,
like topography, natgeo, atlas, etc. Find the maps and provide easy buttons
for download. Show download progress in that section too." The work comes
in five rounds; this section is round 1 (the library itself and the street
maps). Terrain, Atlas, Explorer and Satellite are later rounds: the panel
only says they are coming, and no code for them exists yet. Where this
section and an older part of this file disagree, this section is right:
"Settings panel" (Data: map packs could not be downloaded or deleted from
the panel; they now can), the `packs` list of `GET /api/state` (it gains
fields, and `kind` is no longer always `basemap`), "Map styles" (only a
vector pack is ever the street map) and the routes table (the routes below
are added; `POST /api/open` has one more form).

- **Nothing downloads unless the user presses Download**, one map at a
  time, never in the background, never refreshed by itself. Every map is
  downloaded once into the data folder and drawn from there; nothing
  streams from the internet while the map is used.
- **No map data ever goes into the repository**: the catalogue holds only
  names, addresses, sizes and credits.

### The hidden fault, fixed first

`list_packs` used to call every `.pmtiles` file `"kind": "basemap"`, and the
page drew the deepest one as the street map. The moment a second kind of map
(a picture map such as terrain or satellite, sharper than the street map)
lay in `packs\`, the page would have loaded a picture file as the street map
and the map would break. Now:

- `engine/packs.py` reads the PMTiles header's tile type (byte 99: 1 vector,
  2 png, 3 jpeg, 4 webp, 5 avif; anything else "unknown"). Only a **vector**
  pack is `kind: "basemap"`; any other pack is `kind: "other"`: listed,
  counted, never drawn.
- The page's `chooseStreetPack(packs)` (`maplibrarylogic.ts`, used by
  `map.ts`, the toolbar and Settings) takes the deepest pack that is both
  `kind: "basemap"` and, when the engine says so, `tiles: "vector"`. So the
  page stays right even with an engine that says less.
- Tests: a webp pack deeper than the vector one is never the street map, in
  the engine (`test_maplib.py`) and in the window (`maplib.test.mjs`, the
  map's style keeps the vector pack).

```
PACK = {"id": "world-z11", "file": "world-z11.pmtiles", "kind": "basemap" | "other",
        "tiles": "vector" | "png" | "jpeg" | "webp" | "avif" | "unknown",
        "minzoom": 0, "maxzoom": 11, "bytes": 8120679024,
        "catalog": "world-z11" | null, "build": "20261203" | null}
```

`catalog` is the catalogue entry this file is (same file name and tile
type), else null. `build` is read from the sidecar `<id>.json` the tool
writes beside a pack it installed (a regular file under 64 kB holding a JSON
object), else null.

### The catalogue (`engine/mapcatalog.py`)

Words, addresses and numbers only; `tools/get_pack.py` reads the same file,
so a button and a run by hand always agree. Round 1 has five entries, the
street map at five levels of detail, each cut from the newest Protomaps
world build (`pmtiles extract --maxzoom N`, as the tool did before):

| id | name | sharp to | bytes (measured 3 Dec 2026, decimal) |
|---|---|---|---|
| `world-z8` | Basic | zoom 8 | 560,000,000 |
| `world-z10` | Standard | zoom 10 | 3,800,000,000 |
| `world-z11` | Detailed | zoom 11 | 8,120,000,000 |
| `world-z12` | Very detailed | zoom 12 | 17,900,000,000 |
| `world-z13` | Street level | zoom 13 | 36,200,000,000 |

```
ENTRY = {"id", "group": "street", "name", "about", "sharp_to": 8,
         "sharp_words": "country and region views", "kind": "basemap", "tiles": "vector",
         "method": "extract", "address": {"protomaps": "newest"}, "maxzoom": 8,
         "bytes": 560000000, "measured_on": "2026-12-03", "check": "header",
         "licence": "Open data, credit required", "credit": "© OpenStreetMap contributors, Protomaps",
         "publisher": "Protomaps", "link": "https://protomaps.com/",
         "adds": ["ops", "dark", "light", "neon"], "needs": [], "ready": true}
```

The file of an entry is `<id>.pmtiles`. `ready: false` would hide an entry
(none in round 1). Every address is https on a named host.

### The tool (`tools/get_pack.py fetch --pack <id> --progress`)

Standard library only, as before. `--maxzoom N` still works and means the
pack `world-zN` (any N from 0 to 15, as before). Also kept: `--dry-run`,
`list`, `--assets-only`, `--home`, the lock `packs\download.lock`
(`O_TEMPORARY`), the Windows job object that ends pmtiles with the script,
pmtiles 1.31.2 pinned by its SHA-256, and the rule "the pack's size plus
5 GB must stay free" (5,000,000,000 bytes, 4.65 GB in Windows' units).

Steps, each announced with `--progress` as `@progress <done> <total>
<step words>`:

1. "Finding the newest map": builds.json, the newest dated world file.
2. "Measuring": `pmtiles extract --dry-run` (the exact size).
3. "Checking the disk": free space of the packs folder's own disk.
3a. "Fonts and symbols", only when they are not there yet (a new PC),
   inside the lock. AMENDED after review: this step came last, after the
   map was in place, so a failure or a Cancel there said "FAILED" or
   "Nothing was kept" about a map that was installed and in use. Now
   nothing can fail once the map is in place.
4. "Downloading": pmtiles' progress bar is read once a second and turned
   into bytes: its "done/total" pair scaled to the measured size (its own
   units do not matter), else its percent. The `.part` file's size is
   useless for this: pmtiles reserves the whole file at the start.
5. "Checking": `pmtiles verify`, then the header must be a vector pack with
   the asked deepest zoom.
6. "Installing": the sidecar `<id>.json` is written: `{"catalog", "build",
   "source": "protomaps", "bytes", "fetched"}` (no path of this PC), then
   the `.part` file is renamed into place: the very last step.

Every other line is a plain sentence, ending in "SUCCESS" or "FAILED:
<reason>", as before. AMENDED after review: the reason is plain words, never
a Python error. No internet: "could not reach the map's server; check the
internet connection, then press Download again"; an HTTP error: "the map's
server answered with an error (HTTP 404); press Download to try again
later"; a full disk (Windows' error, or pmtiles saying so): "the disk became
full ...; free some space, then press Download again"; a damaged file: "the
downloaded map was damaged and was thrown away; press Download to try
again"; a wrong zoom or kind: "the downloaded map was not complete and was
thrown away; ...". The Python error and what pmtiles said are printed as
details before that line, for a run by hand. `pmtiles extract --dry-run` and
`pmtiles verify` are tied to the script by the same Windows job object as
the download, so a Cancel while Measuring or Checking ends them too. Two
options are for tests only and hidden from
`--help`: `--base-url http://127.0.0.1:<port>/` (the build list, the build
and the fonts zip come from a stand-in; any other host is refused) and
`--tool <path>` (a stand-in for pmtiles; a `.py` file is run with the same
Python).

Street maps are cuts: they **cannot pause or resume** (pmtiles extract has
no way to) and have no published checksum. They only have Cancel, which
throws the `.part` away; a new Download starts from zero. Pause and Resume
come with the first whole-file download (round 3); until then no route,
button or job state for them exists.

### The job (`engine/mapjob.py`, the pattern of `placejob.py`)

- **One map job at a time** per engine (409 otherwise), plus the tool's
  lock (a run by hand and a button never overlap: the job fails at once
  with the tool's own sentence). A map download may run beside a
  place-list download. AMENDED after review: the checks are made again
  after the free space was read (it is read off the engine's loop), so two
  presses at the same moment start one download, and the other hears
  "Another map is downloading"; `MapJobs.start` itself refuses while a job
  runs, so a job can never be replaced and lose its Cancel.
- `--source live`: the engine runs `get_pack.py fetch --pack <id>
  --progress` as a hidden child (the same Python, the repository as its
  working folder, the engine's environment, `CREATE_NO_WINDOW`), reads its
  lines and scrubs them as the place job does (no data-folder path, no user
  folder, at most 200 characters, redacted). `--base-url` and `--tool` are
  passed only from the Engine's attributes `maps_base_url` and `maps_tool`,
  which only the tests set.
- `--source fake`: a made-up job of about 6 s through the same steps, with
  made-up bytes, speed and time left; it writes nothing and ends with the
  line "Made-up download: nothing was downloaded." The rows always tell the
  truth about the files really in `packs\`. `--source none`: 409.
- **Speed and time left are the engine's**, from the `Downloading` progress
  over the last 20 s (at least 2 s of it). Time left only once downloading
  has gone on for 10 s.
- **Cancel** ends the tool (and with it pmtiles), then deletes
  `packs\<id>.pmtiles.part` and the half-fetched fonts (`assets.zip.part`,
  `assets.part`), tried for up to 3 s, and only once the ended tool's lock
  has gone (a lock still there is a run by hand's: its files stay). The
  job ends `cancelled`, line "Cancelled. Nothing was kept." A Cancel in the
  last instant, after the map was put in place: "Cancelled too late: the
  map was already installed, so it is kept."
- **The app closing** ends a running tool the same way; the job's line is
  "FAILED: stopped when Planeteer - MAATS closed." A `.part` of a catalogue
  entry (and the half-fetched fonts) left by a crash is deleted at the next
  start, unless the lock file is there (a run by hand) or the packs folder
  is a link or junction.
- **After an install** the engine sends the websocket message
  `{"t": "packs", "packs": [PACK, ...]}` (also after the made-up job, with
  the real list).

```
MAPJOB = {"id": "world-z12", "name": "Very detailed",
          "state": "running" | "done" | "failed" | "cancelled",
          "step": "Downloading", "done": 1300000000, "total": 17900000000,
          "speed": 11800000 | null, "left_s": 160 | null, "line": "<the tool's last plain line, scrubbed>",
          "can_pause": false, "started": 1764600000.0, "ended": null}
```

### The free-space rule

A Download is refused before it starts when the free space of the disk the
packs folder is on (the real disk of the data folder: the nearest folder of
`packs\` that exists, a junction followed) is less than the entry's size
plus 5,000,000,000 bytes. The engine reads free space through its attribute
`free_space(path) -> bytes` (`shutil.disk_usage`), which only the tests
replace. The tool checks again with the measured size. Words, in Windows'
units: "Needs 21.3 GB free; only 9.31 GB is free".

### Remove

`DELETE /api/maps/<id>`:

- Only an entry of the catalogue, and only its two regular files directly
  in `packs\`: `<id>.pmtiles` and its sidecar `<id>.json`. Never through a
  link or junction: refused when `packs\` itself is one, or when the file is
  one (409 "This map is reached through a link: remove it by hand.").
- Refused while that map downloads (409), when it is not installed (409
  "Not installed"), and for anything outside the catalogue (400); the fonts
  and symbols are not in the catalogue, so they can never be removed here.
- The order: the engine marks it as going (it leaves every `packs` list),
  sends `packs` without it so the page stops drawing it, waits 1 s, then
  deletes, trying for up to 2 s. If Windows still holds the file, its name
  goes into `packs\remove-at-start.txt`; it stays out of every list, and the
  next start deletes it (names checked against the catalogue again). The
  answer says `"later": true` and the row "Removed when Planeteer - MAATS
  next starts".
- AMENDED after review: during that 1 s wait, a second Remove or a
  Download of the same map is refused with 409 "This map is being
  removed." (it used to say "Removed when Planeteer - MAATS next starts",
  which was untrue).

### How an installed pack becomes used

No restart. The page's state takes the `packs` message (`net.ts`), and
`map.ts` takes the deepest vector pack again: a different file (or the same
name with a different size) rebuilds the style. The pmtiles address carries
`?v=<bytes>`, so a pack removed and downloaded again under the same name is
never read through the old file's cached directory. The `/packs/` route
ignores the query. `GET /api/state` reads the folder fresh, as before.

### Routes

All behind the Settings panel's rules (`X-MAATS-Page: 1`, an `Origin` on
writes, JSON bodies, every answer through `_reply`).

| Route | Body | Answer |
|---|---|---|
| `GET /api/maps` | none | `{"maps": [MAPROW, ...], "others": [PACK, ...], "job": MAPJOB \| null, "used": 8120679024, "free": 176000000000 \| null, "spare": 5000000000, "folder": "%LOCALAPPDATA%\\MAATS"}` |
| `POST /api/maps/download` | `{"id": "world-z12"}` | 202 `{"job": MAPJOB}`; 400 unknown id; 409 "Another map is downloading" / "Already installed" / "This map is being removed." / "Removed when Planeteer - MAATS next starts: download it again after that." / "Nothing is downloaded with --source none"; 507 "Needs 21.3 GB free; only 9.31 GB is free" |
| `GET /api/maps/download` | none | `{"job": MAPJOB \| null}`: the running job, or the last one of this engine's life |
| `POST /api/maps/download/cancel` | `{}` | 200 `{"job": MAPJOB}` (`cancelled`); 409 "No map is downloading" |
| `DELETE /api/maps/<id>` | none | 200 `{"maps": [MAPROW, ...], "later": bool, "said": "Removed. 16.6 GB freed."}` (or "Removed when Planeteer - MAATS next starts."); 400 unknown; 409 as above |
| `POST /api/open` | `{"link": "map:<id>"}` | NEW FORM: opens that catalogue entry's own `link`; never an address from the page; 400 for an id outside the catalogue |
| websocket | | `{"t": "packs", "packs": [PACK, ...]}` after an install, the made-up job, and a removal |

```
MAPROW = {"id", "group", "name", "about", "sharp_to", "sharp_words", "bytes", "licence",
          "credit", "publisher", "adds", "needs",
          "state": "available" | "installed" | "downloading" | "removing",
          "in_use": bool, "blocked": null | "<why the Download button cannot be pressed>",
          "installed_bytes": n | null}
```

- `others`: the packs in the folder that are not a catalogue entry (a pack
  cut by hand, a picture map): listed, never removed from the panel.
- `in_use`: this row's pack is the one the map draws (the deepest vector
  pack; ties: the first by file name).
- `blocked` (rows not installed only): "Another map is downloading",
  "Needs 21.3 GB free; only 9.31 GB is free", "Nothing is downloaded with
  --source none", or null.
- `used`: the bytes of every pack listed; `free`: null when it could not be
  read.

### The window

`#settings-maps` in the Data tab replaces `#settings-packs` and the
`get_pack.py` line. Built by `src/ui/maplibrary.ts` (new), its words and
checks in `src/maplibrarylogic.ts` (new, with its test); `settings.ts`
tells it when the Data tab is shown or left.

- **Top**: `#maps-top` "Maps use 7.56 GB · 164 GB free on this disk"; the
  rule "A download needs its own size plus 4.65 GB to stay free. One map
  downloads at a time. It carries on while Settings is closed and stops
  when Planeteer - MAATS closes."
- **Street map** group (`section[data-group="street"]`, the line "Every
  look in the toolbar is drawn from it; the sharpest one installed is
  used."), one `li.map-row[data-map="<id>"]` per entry:
  - the name and size ("Very detailed · 16.6 GB"), the about line and
    "Sharp to zoom 12 (streets of a town)";
  - the licence and credit, and `button.map-link` "Protomaps' page"
    (`POST /api/open {"link": "map:<id>"}`);
  - one button `.map-get`: "Download · 16.6 GB"; disabled, its words the
    engine's `blocked`; while this map downloads, hidden; installed:
    "Installed · Remove", with `.map-use` "In use" or "Not used: a sharper
    street map is installed";
  - while downloading, `.map-progress`: a `progress` element (bytes), the
    words "1.21 GB of 16.6 GB · 11.3 MB/s · about 3 min left", the step
    ("Measuring", "Downloading", ...), and `.map-cancel` "Cancel";
  - **in-row confirmations**, never a browser dialog: "Cancel? The 1.21 GB
    already downloaded is thrown away. A new download starts from zero."
    [Cancel download] [Keep going]; "Remove Very detailed (16.6 GB)? You
    can download it again later." [Remove] [Keep]; when it is the street
    map in use and no other street map is installed, the question adds "It
    is the only street map: the map will be blank until you download one."
    Each question's group is named by its own words (`aria-labelledby`);
  - `.map-said` (`role="status"`): "Installed. The map uses it now: no
    restart needed." (or "... Not used: a sharper street map is
    installed."), the job's own failure sentence (without "FAILED: ",
    starting with a capital, in red), "Cancelled. Nothing was kept.", the
    made-up line, "Removed. 16.6 GB freed." or "Removed when Planeteer -
    MAATS next starts." A map installed all the same is never "Nothing was
    kept": "Cancelled too late: the map was already installed, so it is
    kept.", or "The map is installed, but the last step went wrong: ...".
  - **Screen readers and the keyboard** (AMENDED after review): the bar is
    named "Download of Standard" and its `aria-valuetext` is the step and
    the progress words; the link is named "Protomaps' page, for Standard"
    and Cancel "Cancel the download of Standard". When Download (or the end
    of a download) hides the button that has the keyboard focus, the focus
    goes to the row's Cancel (or back to its button), never to the page.
- `#maps-others`: "world-z5 · zoom 0 to 5 · 14.3 MB · not from the library"
  (a picture map adds "· not a street map: never drawn yet").
- `#maps-later`: "Coming later: Terrain, Atlas, Explorer and Satellite."
- The page asks `GET /api/maps` when the tab is shown and when a job ends;
  `GET /api/maps/download` once a second while a job runs and the Data tab
  is in front. The job goes on when the panel closes; its progress shows
  again when the tab is opened. (AMENDED 4 December 2026: the library
  tells the bus what it heard, `maps:job`, and the toolbar's Maps button
  asks every 2 s by itself while a download runs and the library is not
  asking; see "The Maps button".)
- The `#no-map` tip and the Display line now point to Settings, Data, Map
  library. (AMENDED 4 December 2026: the note is a button that opens it;
  see "The Maps button".)

### Tests

- Engine (`tests/engine/test_maplib.py`; tiny made-up PMTiles from
  `tests/helpers/tinypacks.py`; stand-ins on 127.0.0.1 only): kinds and the
  multi-pack fault; the catalogue's shape; Windows' units; progress, speed
  and time left; scrubbing; the routes' guard, 400, 409 and 507 (free space
  through `free_space`); the made-up job; the real job against a stand-in
  build host and a stand-in pmtiles (`tests/helpers/standin_pmtiles.py`):
  installed with its sidecar and the `packs` message, a slow one cancelled
  (the tool really ended, the `.part` gone), a failing one, the app closing
  mid-job; Remove (links, junctions, a file Windows holds, the next start);
  the tool by hand (`--maxzoom N`, the lock, the disk rule). Added after
  review: two presses at the same moment; the fonts before the map on a new
  PC (failing, and cancelled); Cancel while Measuring and while Checking
  (pmtiles really ended); a Cancel too late; a second Remove during the
  removal; the plain failure sentences (no internet, HTTP error, full disk,
  damaged file).
- Window (`tests/window/maplib.test.mjs`, `--source fake`, a scratch data
  folder with a copy of the test pack's fonts and symbols and tiny made-up
  packs): the rows; Download, progress, speed, time left and the end;
  Cancel and Remove with their in-row confirmations; another row disabled
  while one downloads; the job going on while Settings is closed; a pack
  that arrives being used without a reload; a deeper picture pack never
  drawn; the keyboard focus after Download and Cancel, and the names a
  screen reader hears; no request leaves the PC. Screenshots to
  `tests/artifacts/maplib/`.

### Built and tried (4 December 2026)

Built to this section, engine and window together. Where building showed
more than the text above said:

- **The tool's last line is its one plain sentence.** A failure with
  details (what pmtiles said) prints the details first and `FAILED: ...`
  last, so the job's line is the sentence: "FAILED: the download stopped
  before the end; press Download to start again from zero" (the row shows
  it as "The download stopped before the end; ..."). A lock held by
  a run by hand: "FAILED: another pack download is running (another window,
  or the tool by hand?); let it finish, then try again".
- **The made-up job** takes about 6 s (11 steps of 0.55 s) and reports a
  made-up speed (11.8 MB a second) and time left from its first
  "Downloading" step, so the window tests see every word without waiting 10 s.
- **Every end of a job sends `packs`** (done, failed, cancelled, made up):
  the list is read fresh each time, so it is never wrong.
- **The rows are asked for again** when the tab is shown, after Download,
  Cancel and Remove, when a job ends, and when the state's packs change
  (a `packs` message while the tab is in front).
- **`?v=<bytes>`** on the pmtiles address was tried in headless Edge and in
  the real WebView2 window: no request failed and no page-policy error.
- **Measured**: `pmtiles verify` on the installed 8 GB map took 0.3 s, so
  the Checking step is short.

## Terrain (Map library, round 2)

Added 4 December 2026, round 2 of the Map library. The owner can download a
terrain map in the Map library and switch to a new look, **Terrain**:
shaded mountains, gentle height colours and contour lines, with the street
map's names and borders on top. Where this section and "Map library" or
"Map styles" disagree, this section is right: the catalogue has a second
group, a pack can be `kind: "terrain"`, `map_style` may be `terrain`, the
toolbar's looks are no longer a fixed four, and `#maps-later` names three
looks to come (Atlas, Explorer, Satellite: later rounds, no code for them).

The same rules as round 1: nothing downloads unless the user presses
Download, one map at a time, nothing streams from the internet while the map
is used, and no map data ever goes into the repository.

### The catalogue: the Landscape group

`GROUPS` gains `"landscape": "Landscape"`. Three entries, each cut from
Mapterhorn's world file `https://download.mapterhorn.com/planet.pmtiles`
(355.6 GB, zoom 0 to 12, 512-pixel terrarium tiles in WebP) with `pmtiles
extract --maxzoom N`, exactly like the street map:

| id | name | sharp to | bytes (measured 1 to 3 Dec 2026, decimal) |
|---|---|---|---|
| `terrain-z7` | Terrain, small | zoom 7 (continents and countries) | 948,000,000 |
| `terrain-z8` | Terrain | zoom 8 (country and region views), **recommended** | 3,200,000,000 |
| `terrain-z9` | Terrain, sharp | zoom 9 (a region at a glance) | 10,520,000,000 |

```
ENTRY (terrain) = {"id": "terrain-z8", "group": "landscape", "name": "Terrain",
    "about": "Shaded mountains, contour lines and height colours. Land only: the sea floor is flat.",
    "sharp_to": 8, "sharp_words": "country and region views", "kind": "terrain", "tiles": "webp",
    "tiles_also": ["png"], "method": "extract", "address": {"mapterhorn": "planet.pmtiles"},
    "maxzoom": 8, "bytes": 3200000000, "measured_on": "2026-12-03", "check": "header",
    "licence": "Open data, credit required", "credit": "© Mapterhorn, Copernicus",
    "publisher": "Mapterhorn", "link": "https://mapterhorn.com/attribution",
    "adds": ["terrain"], "needs": ["street"], "recommended": true, "ready": true}
```

- `HOSTS` gains `download.mapterhorn.com` and `mapterhorn.com`;
  `MAPTERHORN_FILE` is the address above.
- `tiles_also`: a terrain pack may also hold PNG terrarium tiles (one cut by
  hand, or the tests' made-up pack); the page draws both the same way. A
  download from the button is always checked for WebP.
- `recommended` (every entry; true only for `terrain-z8`) goes into MAPROW.
- The credits, word for word (Mapterhorn names no single licence: every one
  of its 151 sources is open, attribution or public domain, none
  non-commercial or share-alike): "© Mapterhorn" linked to
  `https://mapterhorn.com/attribution`, "Terrain data: various open-data
  sources, see mapterhorn.com/attribution", and the Copernicus sentence
  "Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus
  Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European
  Union and ESA; all rights reserved." `TERRAIN_CREDIT_DETAIL` in
  `mapcatalog.py` holds the last two; the page holds the same words.

### The packs: `kind: "terrain"`

`list_packs` calls a pack `kind: "terrain"` when it is a terrain entry of
the catalogue (its file name) and its header's tile type is the entry's
`tiles` or one of its `tiles_also`; its `catalog` is then the entry's id. A
picture pack that is not one stays `kind: "other"`, never drawn. A vector
pack is still the only `basemap`, but a vector pack whose file name is a
catalogue entry that is not a street map (a street map copied by hand as
`terrain-z9.pmtiles`) is `kind: "other"` too: never the street map, however
deep. `terrain_pack(packs)` (engine) and
`chooseTerrainPack(packs)` (page) take the deepest terrain pack (ties: the
first by file name).

### The tool

`get_pack.py fetch --pack terrain-z8 --progress` (and `--pack` with any
ready id). For an entry whose address is `{"mapterhorn": ...}`:

1. "Finding the map": ONE small request, `Range: bytes=0-126`, for the
   remote file's PMTiles header. It must be a PMTiles v3 file of WebP tiles
   reaching at least the entry's zoom ("the map's server sent something that
   could not be read; press Download to try again later" otherwise). The
   build is the `Last-Modified` date of that answer as `YYYYMMDD` (else
   today's date in UTC).
2. to 6. as for the street map: "Measuring" (`--dry-run`), "Checking the
   disk", fonts and symbols when missing, "Downloading", "Checking"
   (`pmtiles verify`, then the header must be WebP with the asked zoom),
   "Installing" (sidecar `{"catalog", "build", "source": "mapterhorn",
   "bytes", "fetched"}`, then the rename).

A terrain cut, like a street map, cannot pause or resume: Cancel only. The
test option `--base-url` also moves Mapterhorn's file to
`<base>mapterhorn/planet.pmtiles` on the stand-in.

### Routes and rows

- `GET /api/maps`: rows for every ready entry, the street rows first, then
  the landscape rows. MAPROW gains `"recommended": bool`.
- `in_use` of a landscape row: it is the terrain pack the Terrain look draws
  (the deepest terrain pack).
- `blocked` gains "Needs a street map first" (a row whose entry `needs`
  `street` while no vector pack is installed), and `POST
  /api/maps/download` answers it with 409. A terrain pack already installed
  stays usable once a street map arrives.
- `DELETE /api/maps/<id>`, the `packs` message, remove-at-start: unchanged,
  now for the terrain files too.

### Settings

- `MAP_STYLES` gains `terrain` (accepted whatever is installed: the page
  falls back, below).
- Two new keys, both booleans, both true by default: `terrain_contours`
  (Contour lines) and `terrain_tints` (Height colours).

### The window: the Terrain look

The street styles move from `map.ts` into `src/styles/street.ts`, unchanged;
the new look is `src/styles/terrain.ts`. Both are pure functions of the
packs, the options and the page's address, unit-tested in
`src/styles/terrain.test.ts`. `assertLocal` stays on every style.

`terrainStyle(street, terrain, {contours, tints}, origin)`:

- **Sources**: `basemap` (the street pack, as before); `terrain-dem`
  (`raster-dem`, `pmtiles://<origin>/packs/<file>?v=<bytes>`, `encoding:
  "terrarium"`, `tileSize: 512`); with contours on, `terrain-contours`
  (vector, `tiles: ["contour://<file>@<bytes>/{z}/{x}/{y}"]`, `tileSize:
  512`, `minzoom` 5, `maxzoom` the terrain pack's own). With contours off
  there is no contour source at all, so nothing is worked out.
- **Base**: the light flavour of `@protomaps/basemaps`, cream land
  (`#f4f1e8`), with fewer roads: no minor roads, service roads, piers,
  buildings, one-way arrows, minor road names, addresses or points of
  interest. Motorways, main roads, links and railways stay.
- **Order, bottom to top**: background, earth, landcover and land use;
  `terrain-tints` (`color-relief`, only with tints on); `terrain-hillshade`
  (`hillshade`, `hillshade-method: "igor"`, shadow `#5b4a3a`, highlight
  white, exaggeration 0.35); the contour lines; water, rivers; roads and
  railways; borders; the contour labels; then every label of the street map
  (places, waters, islands, main roads). So the street map's names and
  borders always sit on top.
- **Height colours**: soft greens at sea level to light browns and white on
  the high peaks, opacity 0.3 (under 0.35): -50 m and below transparent;
  0 m `#cfe3c0`; 300 m `#e2e6bd`; 800 m `#ead9b0`; 1,500 m `#ddc19a`;
  2,500 m `#c9a98a`; 3,500 m `#e8e1da`; 5,000 m `#ffffff`.
- **Contour lines** (`#8a6a4a`, opacity 0.55): three line layers by zoom,
  each with its index lines a little thicker (0.9 px) than the others
  (0.45 px): zoom 5 to 7 every 500 m (index every 1,000 m); zoom 7 to 9
  every 200 m (index 1,000 m); zoom 9 and closer every 100 m (index
  500 m). The index lines are labelled ("1500 m", `Noto Sans Regular`,
  10 px, brown on a cream halo) from zoom 8. Sea level (0 m) has no line.
- **Tone**: `light` (whatever is drawn over the map picks dark ink).

### The contour lines, inside the page policy

maplibre-contour is NOT in the project (not in `node_modules`), so no copy
of it is added. The contour lines are drawn by the project's own small code,
on the same plan as maplibre-contour: marching squares over the terrain
pack's own heights, in the page, no download:

- `src/contourlogic.ts` (pure, tested in `contourlogic.test.ts`): the
  terrarium decoding (`R*256 + G + B/256 - 32768` metres), the interval for
  a tile's zoom (500 m to zoom 6, 200 m at 7 and 8, 100 m from 9, and
  100 m in the terrain pack's deepest tiles, which the map enlarges beyond
  their zoom), marching squares on a 257 x 257 grid of heights (every
  second pixel of the 512-pixel tile, and the first column and row of the
  tiles to the right and below; a missing neighbour, the sea, repeats the
  tile's own edge), the pieces joined into lines, and the lines written as
  a Mapbox Vector Tile (layer `contours`, extent 4096, each line with `ele`
  in metres).
- `src/contourworker.ts`, built by `build.mjs` into
  `dist/contour-worker.js` and served by the engine at
  `/assets/contour-worker.js`, as MapLibre's own `map-worker.js` is. The
  page's `worker-src 'self'` already covers it: **the policy is not
  changed, and no `blob:` is ever used.** The worker reads the terrain
  pack's tiles itself (the `pmtiles` library, byte ranges from `/packs/`,
  `connect-src 'self'`), only addresses under this page's own
  `/packs/`, and decodes them with `createImageBitmap` and an
  `OffscreenCanvas`. The engine sends this one file with a policy of its
  own, `default-src 'none'; connect-src 'self'` (`WORKER_POLICY` in
  `policy.py`), so the worker can reach nothing but the engine.
- `src/contours.ts`: `addProtocol("contour", ...)`; MapLibre asks it for a
  tile, it asks the worker and hands back the vector tile. A tile MapLibre
  gives up (its abort signal, while the map pans) is given up in the worker
  too (`{cancel: id}`): the worker makes at most `CONTOURS_AT_ONCE` (6)
  tiles at once, in order (`TileQueue` in `contourlogic.ts`), and a tile
  given up before its turn is never read, decoded or drawn.
- If the worker cannot be started (or fails), there are **no contour lines**
  (empty tiles; the hillshade and the colours are still drawn) and the
  toolbar line says once "Contour lines cannot be drawn on this PC: Terrain
  is shown without them." They are never made on the page's own thread: at
  80 ms to 1 s a tile, that would stall the map while it pans.

### The window: the chooser, the switches, the fallback

- `availableStyles(packs)` (`maplibrarylogic.ts`): the four street looks
  with a street map, plus `terrain` when a terrain pack is installed too.
- **Toolbar**: a fifth button, `button[data-style="terrain"]` "Terrain"
  (swatch `swatch-terrain`, key `5`, tip "Terrain: shaded mountains,
  contour lines and height colours"), hidden while Terrain is not
  available. Key 5 does nothing then.
- **Settings, Display**: the five looks are always listed; Terrain is
  disabled while not available, with `#settings-style-terrain-note` "Download
  Terrain in Data → Map library" and the button `#settings-style-get`
  "Open the Map library" (opens the Data tab). Under the looks, the group
  `#settings-terrain` "Terrain" with two switches: `#settings-contours`
  "Contour lines" and `#settings-tints` "Height colours" (saved at once as
  `terrain_contours` and `terrain_tints`, with "Saved" beside them; usable
  whatever look is shown; the map follows at once when Terrain is shown).
- **Fallback**: the map draws Terrain only when the look chosen is
  `terrain` and a street map and a terrain pack are both installed. When
  the chosen look is `terrain` but no terrain pack is (it was removed, or
  settings.json says so by hand), the map draws Operations, the toolbar
  marks Operations, and the line `#style-said` (`role="status"`) in the
  toolbar says once per page life "The Terrain map is not installed:
  showing Operations." (also in `#settings-style-said`). The saved setting
  is not changed: when a terrain pack comes back, Terrain is drawn again.
  The map tells the rest of the page which look it draws with the bus event
  `map:look` (`{ style, wanted, fellBack }`). "Once per page life" means
  the line comes back at each start while Terrain stays chosen and no
  terrain map is installed: the plan keeps only `terrain_contours` and
  `terrain_tints` as new settings, so nothing remembers it across starts.
- **A damaged terrain map**: when `DAMAGED_AFTER` (4) tiles of the terrain
  map in use fail (its height tiles or its contour tiles; not a tile the map
  gave up itself: `terrainTileFailed` in `styles/terrain.ts`), the same
  toolbar line says once per terrain map and page life "The Terrain map looks
  damaged: remove it in Data → Map library and download it again." The
  toolbar line takes such notes from the bus event `map:note` (`{ words }`).
- **Credits**: with Terrain drawn, the bottom strip adds the group
  `[data-credit="terrain"]` "Terrain: © Mapterhorn, Copernicus" (linked to
  mapterhorn.com/attribution), and the credits panel's Map group adds three
  lines: "© Mapterhorn" (link mapterhorn.com/attribution), "Terrain data:
  various open-data sources, see mapterhorn.com/attribution" and the
  Copernicus sentence.
- **Map library**: a second group `section[data-group="landscape"]`
  "Landscape" with its own list `#maps-landscape-list` (the line "Adds the
  Terrain look to the map toolbar. Names and borders come from the street
  map, so it needs one."). A row marked recommended says so (`.map-tag`
  "Recommended"). Installed: "In use" or "Not used: a sharper terrain map
  is installed". After a download: "Installed. The Terrain look is now in
  the map toolbar." `#maps-later`: "Coming later: Atlas, Explorer and
  Satellite." Removing the terrain map in use asks the plain question, and
  adds "The Terrain look goes with it." when it is the only one.

### Tests

- Engine (`tests/engine/test_terrain.py`): the entries' shape, hosts and
  credits; `kind: "terrain"` by name and tile type (webp and png yes,
  jpeg no, a name outside the catalogue no); the rows (group order,
  `recommended`, `in_use`, "Needs a street map first" and its 409); the
  settings `terrain`, `terrain_contours`, `terrain_tints`; the tool against
  a stand-in Mapterhorn on 127.0.0.1 (the one header request, the build
  from `Last-Modified`, a wrong tile type refused, the cut and its sidecar
  through the stand-in pmtiles, which now copies the source's tile type);
  the job through the engine, installed and announced by `packs`; the
  worker's own policy header. `tests/helpers/tinypacks.py` gains a made-up
  terrain pack: real 512-pixel terrarium PNG tiles of two made-up cone
  mountains, only where there is land.
- Window logic (`npm test`): `styles/terrain.test.ts` (sources, the layer
  order, labels on top, the two switches, the four street looks
  unchanged, which map errors count towards "looks damaged"),
  `contourlogic.test.ts` (decoding, intervals, a cone gives closed rings at
  the right heights, the vector tile reads back, the worker's queue drops a
  tile given up, and a hill on the 180° line: the last tile of a row takes
  its neighbour from x = 0 and the lines meet there), and
  `maplibrarylogic.test.ts` (`chooseTerrainPack`, `availableStyles`, the
  landscape words).
- Window (`tests/window/terrain.test.mjs`, `--source fake`, a scratch data
  folder with copies of the test pack's fonts, symbols and `world-z5`, and
  the made-up terrain pack): Terrain appears only when the pack is
  installed; the look draws hillshade, tints and contours; the two switches;
  labels on top; the four other looks unchanged; the fallback after Remove,
  said once; a damaged terrain map said once; the contour worker refused
  (its file answered 404): Terrain without contour lines, said once, no
  errors; the credits; no page-policy violation (`securitypolicyviolation`
  events and the console); no request leaves the PC; the frame times with
  hillshade and contours on, panning. Screenshots to
  `tests/artifacts/terrain/`.

### Built and tried (4 December 2026)

Built to this section, engine and window together. Where building showed
more than the text above said:

- **maplibre-contour is not used**: it is not in `node_modules`, so no copy
  of it was added (the plan's rule). The contour lines are the project's
  own code (`contourlogic.ts`, `contourread.ts`, `contourworker.ts`,
  `contours.ts`), on the plan's first way: a worker file of the engine.
- **The four street looks are byte for byte what they were**: their styles
  were built by the old `map.ts` code and the new `styles/street.ts` and
  compared as JSON, all four the same; the window test compares each
  look's sources and layers before and after a terrain map arrives.
- **`tests/helpers/standin_pmtiles.py`** now writes its made-up pack with
  the source's own tile type (vector for a street map, webp for a terrain
  map), so the tool's check of the tile type is tested for both.
- **`build.mjs`** runs the tests in folders too (`src/styles/`).
- **`window.__maats.contours()`** gives the tests and the console how many
  contour tiles were made, how long they took, how many were given up, and
  where (`worker`, `off` when the worker could not run, `none` before the
  first tile).
- **Measured** (headless Edge, and the real WebView2 window, on the made-up
  terrain map at zoom 7.2 to 7.4, panning): the median frame 10 ms with
  hillshade, colours and contours on, the same as the Light look; a contour
  tile 80 to 170 ms on average in the worker (the slowest about 280 ms).
  No page-policy violation in either.
- **Live**: Mapterhorn's world file was asked once for its 127-byte header:
  WebP, zoom 0 to 12, Last-Modified 11 September 2026, as the research
  found. Nothing else was fetched from Mapterhorn.

## The Maps button

The owner asked on 4 December 2026: "Add a button to view and download maps
on the right toolbar, under map styles". Built the same day
(`src/ui/mapsbutton.ts`, words in `maplibrarylogic.ts`).

- **Where.** `button.tool#maps-open` "Maps", directly under the map style
  buttons and above the line and "Weather maps". Its sign `#i-maps` is three
  maps stacked. `aria-controls="settings-panel"`, `aria-keyshortcuts="L"`,
  `data-keys="L"`, tip "Maps: see, download and remove maps (Settings,
  Data, Map library)". It is there whatever look is chosen (all five) and
  with no map installed.
- **What it does.** A click, Enter, or the key **L** (free before; L for
  library, Shift+L too, never while typing) opens Settings on the Data tab
  (`openMapLibrary` in `settings.ts`), scrolled to its top, the Map
  library, with the focus on its heading `h3#maps-head` (`tabindex="-1"`).
  It never closes the panel (Esc, ✕, the gear and `,` do). Closed with the
  keyboard, the focus goes back to where it was opened from, as for the
  gear (after L: the gear).
- **While a map downloads**, a small amber dot `#maps-busy` stands on the
  sign (it blinks slowly; steady with less motion asked for) and
  `data-busy="true"`; the tooltip and `aria-description` say "A map is
  downloading: Standard. Downloading: 1.21 GB of 3.53 GB · 11.2 MB/s ·
  about 3 min left. Click to see it.", and change while the tooltip is on
  show (`retip` in `tooltip.ts`). The page hears of the download from the
  Map library (bus `maps:job`) and asks `GET /api/maps/download` itself:
  once when the page starts (a download may be running from before a
  reload), when the link to the engine comes back, and every 2 s while a
  download runs and the library has not asked for that long. Nobody but the
  engine is asked.
- **"No map installed"** (`#no-map`): its words are now a button
  `#no-map-open` that does what the Maps button does; its tip "Open the Map
  library (Settings, Data) to download a map: ...", key L.
- **Room.** Up to 820 px high the Maps button puts its sign beside its
  word, as the Globe and Day and night buttons do (see "Day and night");
  below 640 px high the note does too, those three buttons sit a little
  lower, the looks' swatches are 1.35rem high and the line
  above "Weather maps" has less margin. Measured in headless Edge: at
  1000 x 560 the toolbar has 499 px; five looks, Maps, both weather maps,
  "4 more later" and the gear take 482 px (17 to spare); with no map, four
  looks and the note, 479 px. At 1366 x 768 nothing changed but the button
  (52 px). The fallback line `#style-said`, shown for 8 s, can still make
  the toolbar scroll at 1000 x 560, as before.
- **Tests:** `tests/window/mapsbutton.test.mjs` (its place, words and tip;
  a click opens Settings Data at the library with the focus on it on each
  of the five looks; L, Shift+L, Enter and Esc; the dot and the tooltip's
  progress during the made-up download with Settings closed; a download
  running before a reload is marked; the toolbar fits at 1000 x 560 and
  1366 x 768; with no map, the note opens the library and the toolbar fits;
  nothing leaves the PC). Screenshots to `tests/artifacts/mapsbutton/`.
  The tooltip's words are tested in `maplibrarylogic.test.ts`.
- **Reviewed** (4 December 2026, headless Edge at 1000 x 560, 1366 x 768
  and 1920 x 1080 on all five looks). Fixed: at 1000 x 560 the dot's dark
  ring touched the M of "Maps" (the gap is wider and the dot nearer the
  sign); the focus box of the library's heading lay on its letters (now
  0.2rem clear); and Esc after the note had gone (a map came in meanwhile)
  left the keyboard nowhere: the panel now gives it back only to an opener
  that can still be seen (`checkVisibility` in `settings.ts`), else to the
  gear. Checked in `mapsbutton.test.mjs` c, f and g. A download is only
  ever started from the Map library, so the page always hears of it.

## The right toolbar's steps

Added 7 December 2026, after version 0.3.8. The right toolbar (the map
looks, Globe, Day and night, Maps, the weather maps, the "later" line and
the Settings gear at its foot) chose its compact steps by the window's
height (820 and 640 pixels). But the page's rem grows with the window's
width, and the markets ribbon's line comes off the toolbar's height, so in
wide windows, and with the ribbon on, the toolbar was taller than its room
and the gear at its foot was partly cut off. Measured before the change
(every 10 pixels from 560 to 1440 high, and every pixel at 1000 and 1366
wide), it was cut in bands, worst just above each of the two old steps.
With four looks and the ribbon on, the gear was cut at 1600 wide up to
about 710 pixels high (1600 x 700 among them), at 1920 up to about 850 and
at 3840 up to about 1010; with five looks (a terrain map installed) or "No
map installed", up to about 870, 920 and 1090. At 1366 wide (every pixel)
it was cut with five looks from 641 to 708 pixels high without the ribbon,
and from 560 to 582, 641 to 735 and 821 to 827 with it; with the note from
641 to 718, and 560 to 585, 641 to 745 and 821 to 837; even with four looks
from 641 to 654, and 641 to 681. At 1366 x 768 it fitted.

- **A size container, as the left toolbar.** `#toolbar-right` is a size
  container (`container: toolbar-right / size`); its width is the grid's
  `--bar` column and its height the map's row, so neither comes from what
  is in it. Its steps are `@container toolbar-right (max-height: ...)`
  rules in `styles.css`. No rule for either toolbar goes by the window's
  height any more: the window-height rule for every switch at 640 pixels
  (on the left the left toolbar's own steps always outweighed it; on the
  right it decided only the gear's padding) and the gear's own at 640
  pixels went, and what they did is in the steps.
- **Measured** in headless Edge at every height from 560 to 1440 pixels,
  1000 to 3840 wide, ribbon off and on, with the most the toolbar can hold
  (five looks, or four looks and "No map installed"; the taller of the two
  counts), in rem inside the toolbar: everything one above the other takes
  56.7rem; with the first step 49.6rem; the second 37.3rem; the third
  29.6rem; the fourth 24.1rem. The lowest toolbar there is (560 pixels
  high, 2960 wide or more, where the lettering stops growing, with the
  ribbon on) is 25.1rem inside.
- **The steps**, each from where the one before no longer fits (with about
  0.4rem to spare), and the window heights where each is in use (that
  height or lower):

  | Inside the toolbar | What changes | 1366 wide, ribbon off / on | 1920 wide, ribbon off / on |
  |---|---|---|---|
  | 57.1rem or less | Globe, Day and night and Maps put their sign beside their words (Day and night's on two short lines); "Weather maps" on one line | 817 / 844 px | 904 / 934 px |
  | 50rem or less | "No map installed" puts its sign beside its words; the looks, the weather switches, the headings, the line, the "later" line and the gear sit a little closer (the sizes of the old 640 pixel rules) | 724 / 752 px | 802 / 832 px |
  | 37.75rem or less | lower swatches, every row closer, the gear's sign beside its word | 565 / 592 px | 625 / 655 px |
  | 30rem or less | smaller signs and lettering, every row as low as it can be, the Maps button's download dot smaller, the lit bar of what is on (and of the gear while Settings is open) shorter | never from 560 px | never from 560 px |

  The last step is only for wide, low windows: at 2560 wide from 571
  pixels high down without the ribbon and 604 with it, at 3840 from 606
  and 642. "Temperature" is still too long to go beside its sign, so the
  weather switches keep the sign above the name at every step.
- **Roomy where there is room:** at 1920 x 1080 and 1366 x 900, ribbon off
  or on, everything stands one above the other, as before.
- **Checked afterwards** at every height from 560 to 1440 pixels, one pixel
  at a time, at 1000, 1280, 1366, 1600, 1920, 2560 and 3840 wide, ribbon
  off and on, with four looks, five, and four with "No map installed":
  everything fits at every one, nothing scrolls, and the gear and the
  "later" line are wholly in sight above the ribbon. The left toolbar is
  unchanged: its steps begin at the same heights as before.
- **Not counted:** the line under the Maps button that says something
  once, for 8 seconds (`#style-said`): that the chosen look's map is
  missing, that the terrain map looks damaged, that contour lines cannot be
  drawn, or that the port and airport lists are not downloaded yet. Each
  step leaves only about 0.4rem to spare, much less than the line takes,
  so while it shows the toolbar scrolls at many sizes and the gear is
  partly cut off. Measured every 10 pixels from 560 to 1440 high, at 1000,
  1366, 1920, 2560 and 3840 wide, ribbon off and on: with four looks, the
  missing-map line makes it scroll at about one height in nine, by up to
  50 pixels, and the lists' line (the longest) at nearly half of them, by
  up to 140 pixels; with five looks or "No map installed", by up to 100 and
  190 pixels. Before these steps it was worse almost everywhere (at 1366
  and 1920 wide the lists' line made it scroll by up to 340 pixels), apart
  from a few heights where a step now begins a little lower, such as 1366 x
  820 without the ribbon. The gear can still be reached by scrolling or
  with the key `,`, and the line goes after 8 seconds.
- **Tests:** `tests/window/toolbars.test.mjs` (new, in `test:window`): two
  engines with `--source fake` in scratch data folders, one with a copy of
  the test map and the made-up terrain map (five looks), one empty (no
  map: the note). On both, the right toolbar on both sides of every step's
  edge (1000, 1366, 1600, 1920, 2560 and 3840 wide, ribbon off and on) and
  at 1366 x 570, 1366 x 660, 1600 x 700, 1920 x 800 and 3840 x 560 with
  the ribbon on (where the gear was cut before; with the old stylesheet in
  its place, a and b fail at each of them, c at the first):
  nothing scrolls; every row, sign, swatch and name wholly in sight and in
  its row; the gear and the "later" line in sight above the ribbon with
  nothing over them; the toolbar's own size the grid's. Roomy at 1366 x 900
  and 1920 x 1080; the left toolbar fits at 1000, 1920 and 3840 by 560 with
  the ribbon on. Nothing is staged in it. Screenshots go to
  `tests/artifacts/toolbars/`.

## The first-open tour

The owner asked on 4 December 2026: "Add a little first open tutorial to
show the user around the capabilities, explain settings, explain how and
where to get api keys. Make sure the user can skip it at any point. The
tutorial should only appear once, on first open." Decided on his standing
"go with your recommendations": a short guided tour of eight steps, each a
small card beside the real control it is about, with a soft ring round that
control and the map still visible. It ships in the release after the first
installer. This section is the contract.

**The setting.** `tour_seen` (bool, default `false`) in `DEFAULT_SETTINGS`
(`engine/protocol.py`); `engine/config.py` accepts only `true` or `false`
("tour_seen must be true or false", 400). The page saves it `true` when
the tour is finished (Done), skipped (Skip tour, Esc), left through one of
its own buttons (Open the Map library, Open Your keys), or when the page
goes away while the tour is open (the window closes or reloads:
`api.saveSettingsOnLeave`). So it appears once, whatever way it ends. A
settings.json from before this section has no `tour_seen`, so a user who
upgrades sees the tour once too (on purpose).

**When it opens by itself.** `GET /api/state` gains `tour_auto` (bool):
true with `--source live` and `--source none`; false with `--source fake`
unless the engine was started with the new flag `--tour` ("offer the
first-open tour even with --source fake", for its own tests and for
pictures); always false with `--no-tour` (added 5 December 2026, so that
tests/window/live-window.mjs, which uses the real data folder, neither
shows the tour in its pictures nor uses up the one tour by skipping it). The page opens the tour by itself once per page life, on the
first state whose `tour_auto` is true and whose `settings.tour_seen` is
`false` (an older engine that sends neither: never). It waits two frames
after that state, so that the toolbars are laid out. So the window tests,
which all run `--source fake` without `--tour`, never see it, and nothing
in their data folders changes.

**Show it again.** Settings, About gains `#settings-tour` "Show the tour
again" (under the credits and project buttons): it closes Settings and
opens the tour at step 1 (the keyboard on Next when it was pressed with
the keyboard). Nothing is saved by opening it; ending it saves `tour_seen`
`true` again only when it was not already.

**The steps** (`STEPS` in `src/tourlogic.ts`, ids in `data-step`). Each
card says "Step N of 8", a title, a few plain lines, and the buttons Back
(disabled on step 1), Next ("Done" on step 8) and Skip tour. The ring goes
round the union of the step's targets that can be seen (`checkVisibility`
and a size); a target inside a toolbar that scrolls is scrolled into view
first.

| # | id | Points at | Title | What the card says |
|---|---|---|---|---|
| 1 | `welcome` | nothing: the card stands in the middle of the map | Welcome to Planeteer - MAATS | A live map of ships and planes, with cameras, weather, news, markets, motor races, natural hazards, ports and airports. This short tour shows where things are. Skip it at any time with Esc; it is in Settings, About if you want it again. |
| 2 | `layers` | `#toolbar-left` | What to show | Switch ships, planes, cameras, weather, news, markets, races, hazards, ports and airports on or off here, or with the keys S, P, C, W, N, M, R, Z, O and A. Nothing is fetched from the internet until you switch a layer on. |
| 3 | `search` | `#search` and, while it is open, `#search-box` (AMENDED 5 December 2026: the card then stands below the box and off its help line) | Search | Find a ship or plane by name, call sign or number, a place such as a port or a city, or a position such as 59.4, 24.7. Press / or Ctrl+F. Ships and planes are found while their layer is on. Places need the free place lists (Settings, Data). |
| 4 | `tracking` | `#map` (the card stands inside it, at its top middle) | Follow a ship or plane | Click a ship or plane to track it: the map follows it and its details open on the right. Drag the map to look around; a Center button then takes you back (or press T). Esc stops tracking. |
| 5 | `maps` | the looks' group, `#maps-open`, `#wxmaps-label` and its group, `#no-map` | Maps | Choose how the map looks here (keys 1 to 4; "1 to 5" while the Terrain look is in the toolbar: the number is counted from the looks shown). The Maps button opens the Map library, to download more maps (key L). Weather maps lay temperature or rain (forecast or radar) over the map, and moving wind (keys H, U and B). Day and night shades where it is night now, with city lights (key D). With no street map installed it says first: "No map is installed yet, so the map is blank. Download one in the Map library: it is used at once, no restart." and offers `#tour-maps` "Open the Map library" |
| 6 | `filters` | `#ship-filter-open`, `#plane-filter-open` | Filters | Each Filter button chooses which ships or planes the map shows: by flag, type, airline, country, altitude and more. Switch Ships or Planes on first. F opens the ship filter. |
| 7 | `settings` | `#settings-open` | Settings | The gear (or the , key) opens Settings: the map's look and units, news and camera sources, your own keys, the maps and data on this PC, and About. |
| 8 | `keys` | `#settings-open` | Free keys for more | Planeteer - MAATS works without any key. Two free ones add more. **Open Waters token**: adds more ships at once. No account needed: on the token page, copy the long token that starts with ak1., then paste it in Settings, Your keys, and press Test and save. `#tour-openwaters` "Get an Open Waters token". **Windy webcams key**: adds Windy's cameras. Make a free account at api.windy.com/keys, then paste the key in Settings, Your keys, and press Save. `#tour-windy` "Get a Windy key". And `#tour-keys` "Open Your keys". |

**The buttons that leave the page.** `#tour-openwaters` and `#tour-windy`
ask the engine to open a fixed address in the PC's browser through the
existing `POST /api/open {"link": ...}` (`api.openLink`): `windy-keys`
(`https://api.windy.com/keys`, as Settings has it) and a new id
`openwaters-token-page`, added to `LINKS` in `engine/app.py`:
`https://openwaters.io/ais/token` (the page the engine's own sentence
`OPENWATERS_INVALID` already names; Settings' `openwaters-token`, which
opens `https://openwaters.io/ais/`, is unchanged). The page never holds
the address. `#tour-said` (`role="status"`) says "Opened in your browser."
or the engine's refusal. The tour stays open. `#tour-keys` ends the tour
(seen) and opens Settings at Your keys (`openSettings("keys")`);
`#tour-maps` ends it and opens the Map library (`openMapLibrary`).

**Elements** (`window/index.html`, after `#settings-panel`):
`#tour-ring` (`aria-hidden`, `pointer-events: none`): a 2 px accent ring
round the target with a soft shade over the rest (`box-shadow`, about 45%
black), so the map is still seen; hidden on step 1. `#tour`, a `section`
with `role="dialog"`, `aria-modal="false"`, `aria-labelledby="tour-title"`,
`aria-describedby="tour-words"`, `data-step`, `hidden` while closed:
`#tour-count`, `h2#tour-title` (`tabindex="-1"`), `#tour-words`,
`#tour-extra` (the step's own buttons, built per step), `#tour-said`,
and the row `#tour-back`, `#tour-next`, `#tour-skip`. `#tour-live`
(`aria-live="polite"`, seen by screen readers only) says the new step's
count and title when the step changes. z-index: the ring 26, the card 27,
both above the panels and the search box, under the tooltip (30). While
one of the panels a step may lead to is open (`#settings-panel` with the
Map library, `#ship-filter`, `#credits-panel`), the ring has
`data-plain="true"` and loses its shade (the glow stays), so that the
panel is not darkened. Every word is put in as plain text.

**Where the card stands** (`placeCard` in `src/tourlogic.ts`, tested
without a browser). The card is `min(23rem, 100vw - 2rem)` wide and never
taller than the window less 24 px (it scrolls inside then). It is tried on
each side of the ring in the step's order (left toolbar: right of it; the
right toolbar and the gear: left of it; search: below), 14 px away, kept
12 px inside the window; the first side where it fits whole and does not
touch the ring wins; failing that, the side where it covers the least of
the ring. Step 1 stands in the middle of the map; step 4 inside the map at
its top middle, 16 px under its top edge (the map is the thing described,
and the card covers only a part of it). It is placed again when the window
changes size, when the state changes (the no-map note comes or goes), and
when the step changes. It fits at 1000 x 560 and 1366 x 768, every step.

AMENDED 5 December 2026 (found in review: the Maps button, the gear and
the Filter buttons open a panel under the card, and the card stood on
it). **The card stays off an open panel.** `placeCard` takes the boxes of
the panels open at the moment (`#settings-panel`, `#ship-filter`,
`#credits-panel`, as they can be seen): on a side where a panel is in the
way, the card stands past the panel, 14 px from it (left of Settings, on
the map side; right of the filter); the first side where it then fits
whole, off the ring and off every open panel, wins; failing that, the
least of the ring is covered, then the least of the panels. Step 1 and
step 4 move sideways off an open panel when there is room. The card is
placed again when one of those panels or `#search-box` opens or closes
(a `MutationObserver` on `hidden` and `data-open`) and when the search box
changes size.

**Keys.** Esc skips the tour: it is the FIRST step of the Esc chain in
`ui/shortcuts.ts` (before the camera ring), and the card handles Esc
itself too (so it works from a focused button of the card). One thing
comes before it (AMENDED 5 December 2026): while the keyboard is in the
search box, Esc is the box's own (`ui/search.ts`): it closes the search,
the keyboard goes back where it was (Next, when the search was opened
from the card), and the tour stays; the next Esc skips it. While the
keyboard is in the card, ArrowRight and ArrowLeft are Next and Back. Tab
moves through the card's buttons in order; the dialog is not modal (the
map, the toolbars and every shortcut keep working; a click elsewhere does
not close it). When the tour opens, the keyboard goes to Next; after Back
or Next it stays on that button (on Next when Back becomes disabled);
when it closes it goes back where it was before the tour opened if that
can still be seen (to the gear after "Show the tour again" by keyboard),
else (the first open, where nothing had it) to the Ships switch, the top
of the left toolbar (AMENDED 5 December 2026; it was "to nothing", which
left a keyboard user at the start of the page).

**Bus**: `tour:open` `{byKeyboard}` (ui, from Settings About): open the
tour at step 1. Added to "The window's internal contract".

**Files**: `engine/protocol.py`, `engine/config.py`, `engine/app.py`
(`tour_auto`, the link), `run.py` (`--tour`); `window/index.html`,
`window/styles.css`, `src/tourlogic.ts` (steps, words, when it shows,
where the card stands) and `src/tourlogic.test.ts`, `src/ui/tour.ts` (new;
`initTour`, `openTour(byKeyboard)`, `tourEscape()`, `tourIsOpen()`),
`src/ui/settings.ts` (the About button), `src/ui/shortcuts.ts` (Esc),
`src/ui/index.ts`, `src/bus.ts`, `src/protocol.ts` (`tour_seen`,
`tour_auto`, the link id), `window/devserver.mjs` (`tour_seen`).

**Tests**: `tests/engine/test_tour.py` (the setting's default, its check,
saved and kept; `tour_auto` with each source and with `--tour`; the new
link opens only its fixed address); `src/tourlogic.test.ts` (eight steps
in order with their targets, the words with and without a map, when it
opens by itself, `placeCard` at 1000 x 560 and 1366 x 768 never on the ring
and inside the window); `tests/window/tour.test.mjs` (new, in
`test:window`; an engine with `--source fake --tour` in a scratch data
folder with a copy of the test map pack, and a second one with an empty
folder: shown on first open; every step points at a visible control and
the card never covers it; Back, Next, Skip tour and Esc; shown once (a
reload after skipping, and `tour_seen` true in the engine); Show the tour
again; the fresh install without a map; 1000 x 560 and 1366 x 768; the
keyboard alone; the two link buttons send only their ids; no request
leaves the PC, no page error, no policy violation; and, added 5 December
2026, test k: the Map library, the ship filter and Settings opened during
steps 5 to 8, and the search box opened on step 3, at both sizes: the card
never touches them, the ring takes the search box in, the shade goes while
a panel is open, Esc in the search box closes only the search, the Maps
step names the looks shown, and the keyboard lands on Ships when the
first-open tour ends). `src/tourlogic.test.ts` also places the card with
Settings or the filter open at both sizes. Screenshots to
`tests/artifacts/tour/`. (AMENDED 7 December 2026: before it measures the
card and the ring, or clicks a button on the card, `tour.test.mjs` waits
until both stand still, the same place and size for six frames running,
in place of a fixed pause; b, c, d and k sometimes failed on a busy PC.)

**Built and tried (4 December 2026).** Built to this section; nothing in
it had to change. Also: the step 1 card has no shade round it (there is no
ring); the no-map line is in the accent colour; the card's words can be
selected (the rest of the page cannot). In headless Edge every step's card
fits whole, without scrolling inside, at 1000 x 560 and 1366 x 768 (the
last step's card is the tallest: about 370 px at 1000 x 560). Opened once
in the real window (WebView2, 1584 x 861, `--source none`, a scratch data
folder with a copy of the test map): the tour opened by itself, all eight
cards stood inside the window beside their controls, and Skip tour wrote
`"tour_seen": true` into that folder's settings.json.

## Tracking and looking around

Added 3 December 2026. The owner asked: "when the user is tracking something
and moves the screen, don't immediately return to the tracking target. When
moving away, show a button to center the object again."

**Words.** *Selected*: the object has its ring, its trail and the details
panel. *Following*: the camera keeps it in the middle of the map. *Tracking*
is both. The camera can *let go* while the object stays selected.

**Why the map went back by itself (found first, each case tried in
`tests/window/freelook.test.mjs` against the window as it was).** A drag
already let go (`dragstart` in `src/fleet.ts`), and + and - already zoomed
round the middle. Everything else did not:

- **The mouse wheel, a double-click and a two-finger pinch** zoom round the
  pointer (or the fingers). The fleet paused the camera during the zoom
  (`userZooming`) and, as soon as the zoom ended, pulled the tracked object
  back to the middle in about half a second: a jump of 71 px after one turn
  of the wheel 300 px from the middle, 273 px after a double-click, 721 px
  after a pinch. That is the snap the owner saw.
- **The arrow keys** slide the map with a short MapLibre animation that has
  no `dragstart`. The fleet moves the camera every frame while it follows,
  and every such move stops a running animation: the map barely moved and
  the camera never let go.
- **Turning the map** (right button, or Ctrl and a drag) and **Shift and a
  drag** (zoom into a box) did not let go either.

**The rules.**

1. **A hand move that slides or turns the map lets go**: a drag with the
   mouse, a drag with one or more fingers, the arrow keys (they slide),
   Shift and an arrow key (turns or tilts), turning with the right button or
   Ctrl and a drag, and Shift and a drag (zoom into a box). The object stays
   selected: ring, trail and details panel stay. The camera then never moves
   by itself.
2. **A zoom keeps tracking, and zooms round the tracked object**: the mouse
   wheel or touchpad, a double-click (Shift and a double-click zooms out), +
   and -, and two fingers pinched without sliding. While the camera follows,
   all of them zoom round the middle of the map, where the object is, never
   round the pointer; so nothing jumps afterwards. With nothing followed they
   zoom round the pointer as always. How: `scrollZoom` and `touchZoomRotate`
   are enabled with `{around: "center"}` while following and without it
   otherwise (switched in the frame step, only when following changes); a
   `dblclick` on the map is taken over while following (`preventDefault`,
   then `easeTo` one zoom step round the middle, 300 ms as MapLibre's own);
   the keys already zoom round the middle. A finger sliding during a pinch is
   a slide, and lets go (rule 1).
3. **Other ways the camera lets go** (as before): a ship's destination shown
   on the map (`place:show`), a flight from the search box (until it lands
   and selects), the tracked object leaving the picture. A later "Show on
   map" for a news item while tracking would let go the same way. A flight
   from the search box (or "Track" on a news item) that a drag, an arrow key
   or the wheel stops on the way, or a hand move while it waits for the
   object, still selects the object but does not follow it: the map stays
   where the user put it and the button shows, its way back going to the
   zoom the flight was going to (10 for a ship, 8 for a plane, or closer).
   Before, the object was followed at once and the map snapped to it. (When
   the details panel opens on that selection the map narrows, and MapLibre
   drops a drag still under way when the map changes size: the map then
   stays where the flight stopped.)
4. **One way back: the button.** `button#map-center` stands over the map at
   its bottom middle, 0.9rem above the map's lower edge (so above the bottom
   strip, and above the markets ribbon while it shows; the alert banner is at
   the top), never wider than the map less 2rem. Words: "Center on <name>"
   and the key sign `T`; `aria-label` "Center the map on <name> and follow it
   again", `aria-keyshortcuts="T Escape"`. It shows while an object is
   selected, the camera does not follow it and the object is in the picture,
   except during a flight from the search box and during its own flight
   back. `<name>` is the object's name from its last report, else its id as
   the details panel writes it (the number or the code in capitals); a name
   longer than 24 characters is cut at the last space that leaves at least 12
   (else after 23 characters) and ends with "…"; the `aria-label` carries it
   whole.
5. **Click, T or Esc** (while it shows): the button goes at once and the map
   flies back to where the object is (`flyTo`, 1 s; a jump with
   `prefers-reduced-motion: reduce`), at the zoom the map had when the camera
   let go, then follows it again. A hand move during that flight (a drag,
   an arrow key, the wheel) stops it and the button comes back; the next way
   back still goes to the same zoom. MapLibre ends a stopped flight with
   `moveend` just as one that arrived, and tells the hand move only after
   it, so a flight that ends before its time (`stoppedOnTheWay`) counts as
   stopped, not by where the map stands (near the poles at a low zoom
   MapLibre cannot put the object in the middle at all). When the camera let
   go because the ship's destination is on show, the same button puts the
   place away (`place:show` null) and `src/places.ts` flies back with the
   same flight (the fleet's `flyBack`), at the zoom the map had before the
   place was shown. The destinations' own "Back to
   the ship" (`#details-back` in the details panel) is gone: there is one way
   back.
6. **It goes** when the camera follows again (the button, T, Esc, a click on
   the object on the map, choosing it in the search box), when the object is
   no longer selected (another object, "Stop tracking", its layer switched
   off), or when it leaves the picture. It does **not** go when the user
   brings the object back near the middle by hand, and the camera does not
   take it back then: catching it by itself would grab the map while the user
   is still looking round. Only the user starts following again.
7. **Keys.** C already switches the Cameras layer, so the key is **T** (for
   "track"); T does nothing while the button is not shown. **Esc** keeps its
   order (see `ui/shortcuts.ts`): after the panels, the camera sources, the
   news and the camera, in the place where "a ship's destination shown on
   the map" stood, Esc now presses the button whenever it shows (destination
   or not); the next Esc stops the tracking. While the button shows, the Esc
   sign stands on it (its `aria-keyshortcuts`) and not on "Stop tracking",
   as it did for "Back to the ship". Pressed with the keyboard, the keyboard
   then goes to the destination it came from (destination case) or to the
   map.
8. **A click that just misses a ship or plane.** deck.gl takes the pixel
   nearest the pointer within the 5 px pick radius, so a news circle's
   invisible wide halo (or a camera) under the pointer won over a ship 4 px
   away (tried: the news item opened). Now, when what the pointer hits
   belongs to something drawn under the fleet, the ships' and planes' own
   layers are picked again in the same 5 px, and a ship or plane found there
   wins, for the click and for the hover card alike. This costs one more
   pick only on such a click or pointer move; nothing per frame.

**Events** (also in "The window's internal contract"):

| Event | Sent by | Meaning |
|---|---|---|
| `fleet:camera` | fleet | `{id, name} \| null`: the camera has let go of the selected object and it can be centred again (the button shows), or null. `name` is from its last report, or null |
| `fleet:center` | ui | `{id}`: centre the map on that object again and follow it (ignored when it is no longer the one selected, or already followed) |

**The rules without a page** (`src/followlogic.ts`, tested by
`src/followlogic.test.ts`): the button's words and `aria-label`
(`centerWords`, `centerLabel`, `shortName`), when it shows (`centerShows`),
which keys are a hand move (`isHandKey`), the zoom step of a double-click
(`dblclickZoom`), and whether a flight was stopped on the way
(`stoppedOnTheWay`).

**For tests**: `window.__maats.fleet.following` and `.selectedId` as before;
`bus.latest("fleet:camera")` is what the button shows.

**What it costs**: in the frame step two comparisons and one look-up of the
selected object (to know whether the button shows); no layer, nothing drawn.

## News on the map: what shows when, topics, read pins

Added 3 December 2026. The owner asked, in four related requests (all
decided on his standing "go with your recommendations"):

1. "When zoomed out show the most breaking news. When the user zooms in,
   show more pings for strikes, closures, wars, etc if the user selects them
   in news filters. Show all pings by default."
2. "when opening news from the sidebar add a button to locate the news on
   map if it has a ping"
3. "When clicking on a news ping for the first time, stop its ping once
   closed, that way the user can easily tell new pings from read ones"
4. Nothing changes in how the news is fetched or which sources are on.

This section is the contract. Where it and "News", "Alerts" or "Sinking
ships" disagree (the shape of a PIN and a SINK, a ROW's keys, the topic
buttons of the News tab, "nothing of the news is ever written to disk",
`rev` of the made-up news), this section is right; those places carry an
AMENDED note.

### Words

- **Pin**: a news circle or a sinking marker on the map.
- **Rank**: the order in which pins are chosen when not all of them can
  show: the most severe first (3, then 2, then 1), and among the same
  severity the newest first. Read or not does not change the rank. One
  exception, for steadiness: when the choice is worked out again at the
  same zoom with the same pins (after a pan), the pins drawn until then
  come first among the same severity (see 1).
- **Topic**: one of the twelve tags of "News" (`sinking`, `strike`,
  `closure`, `port`, `chokepoint`, `weather`, `security` "Conflict and
  security" (wars), `accident`, `oil`, `trade`, `air`, `other`).
- **Read**: an item whose item view in the News tab has been opened and
  then closed.

### 1. What shows at which zoom (level of detail)

Rules without a page in `src/newslogic.ts` (`rankPins`, `pinBudget`,
`choosePins`), tested by `src/newslogic.test.ts`; the map side in
`src/news.ts`.

- **Zoom 6 and closer: every pin shows** (the circles closer than 12 px
  still share one circle, as before). `FULL_FROM_ZOOM = 6`.
- **Further out than zoom 6, only the most breaking.** Of the pins inside
  the view (widened by 20 % of its width and height on each side, so that
  a ring at the edge is not cut), in rank order, a pin is:
  - **kept** when no kept pin lies within `PIN_SPACING_PIXELS` (44 px, a
    little more than a moving ring's full width of 42 px) of it on screen,
    and fewer than the budget are kept;
  - **put with** a kept pin it lies within 12 px of (it shares that circle,
    and is listed under "Also at this spot", exactly as before);
  - **thinned** (not drawn) otherwise: it is too close to a higher-ranked
    pin, or the budget is used up. Zooming in brings it back.
- **The budget** (`pinBudget(zoom)`): 10 pins up to zoom 2 (the whole
  world), then twice as many for every zoom level further in: 20 at zoom 3,
  40 at zoom 4, 80 at zoom 5; everything from zoom 6. The numbers were
  measured with a crowd of 150 made-up pins (and the 7 of the made-up
  news) at 1366 by 768 and at 1920 by 1080, and checked again with 200
  (see "What was measured" below).
- **Shown whatever the zoom and the budget** (never thinned), as long as
  one of their topics is ticked (see 2): every sinking marker; every pin
  whose item is in the alert banner's list (`alerts` of the `news` message:
  it arrived in the last 10 minutes and is a warning, severe, or a sinking;
  see "Alerts"); the item open in the News tab; the item just shown with
  "Show on map" (below); and the item just closed, until the map next
  moves (so that it is seen turning into a still, read dot instead of
  vanishing; after the move it takes its chance like any other). These do
  not use up the budget and push no other pin away (an item left open must
  not hide a severe pin beside it). Only the item open and the item shown
  with "Show on map" are drawn even when their topics are all unticked
  (the user asked for that very item); an alert of the banner whose topics
  are all unticked is hidden like any other pin (it still stands in the
  banner itself, which the topics do not touch).
- **Steadiness after a pan.** When the choice is worked out again at the
  same zoom (within 0.05) and the engine's pins are the same ids and
  severities as at the last choice, the pins drawn until then rank ahead
  of the others of the SAME severity (`choosePins(..., before)`), leaving
  out those drawn only because they had to be (the list above). So a short
  pan does not swap one pin for another of the same severity. A more severe
  pin coming into the widened view still takes its place, and a pin leaving
  it can let another one in. New pins or another zoom: ranked afresh,
  newest first.
- **What the engine sends.** `pins` of the `news` message holds at most
  200 (`PINS_MAX`); when more items have a position, the engine keeps the
  most severe first and then the newest (the same rank), and sends those
  newest first. (AMENDED: before, it kept simply the newest 200, so an
  older severe item could be missing from the map at every zoom.)
- **Nothing pops in or out while the map sits still.** Which pins show is
  worked out again only: when the map has come to rest after a move or a
  zoom (`moveend`, then 150 ms without another move), at most once a second
  while the map keeps moving by itself (the camera following a ship), when
  the pins change (a `news` message), when the topics change, and when the
  item open or the banner's list changes. Never per frame. During a zoom
  the pins of the zoom it started at stay, and the 12 px sharing of circles
  follows the zoom as before.
- **For tests**: `window.__maats.news.detail()` gives `{zoom, budget,
  inView, shown, thinned, always}` as of the last working out (`inView`:
  pins in the widened view after the topics; `shown`: pins drawn, mates
  included; `thinned`: pins in the widened view not drawn); `news.spots()`
  as before gives the circles drawn, now with `read`.

### 2. Topics: tick boxes for the list and the map

- **The News tab.** The single-choice topic buttons of `#newspanel-filters`
  are gone. In their place, in `.news-controls`, a button
  `#newspanel-topics-open` (`aria-expanded`, `aria-controls=
  "newspanel-filters"`) that says "Topics: all" or "Topics: 9 of 12" (and
  carries `data-active="true"` when not all are ticked), and under it,
  folded away until pressed, `#newspanel-filters` (`role="group"`,
  `aria-label="Topics shown in the list and on the map"`): twelve tick
  boxes, `label.news-topic > input[type=checkbox][data-tag="<id>"]` with the
  topic's label and the number of items held that carry it (topics with no
  items stay, greyed, so that a choice can be made before such news comes),
  in the fixed order, then two buttons `button[data-topics="all"]` "All"
  and `button[data-topics="none"]` "None". All are ticked at first.
- **What a tick does.** An item shows, in the list AND on the map, when
  ANY of its tags is ticked. So with only "Strike" ticked, a dock strike
  also tagged `port` shows; with "Port" unticked and "Strike" ticked it
  still shows. With nothing ticked nothing shows ("Nothing matches these
  filters"), on the map too: no circle and no sinking marker, also none of
  the alert banner's (only the item open and the item just shown with
  "Show on map" stay). A pin the engine sent without tags (an older engine) always
  passes. "On the map only" stays and works with the topics. The block
  "Most serious on the map" shows over the list whenever "On the map only"
  is off, from the items the topics let through (it used to show only with
  no topic chosen).
- **Remembered between starts**: the setting `news_topics_off`, a list of
  the topic ids the user UNticked (default `[]`: all ticked; a topic added
  in a later version is therefore ticked). Checked in the engine by
  `news_topics_problem(value)` in `engine/protocol.py`, called from
  `config.py`: a list of at most twelve strings, each one of the twelve
  ids, none twice. `PUT /api/settings` answers 400 with the reason for
  anything else; a value in `settings.json` that fails is ignored at start
  (all ticked), as for every other key. The engine itself filters nothing
  with it: the routes, the message and the alerts are as before. The
  window saves it through `settings:set` 500 ms after the last tick (the
  list and the map follow every tick at once), and at once on `pagehide`
  with `api.saveSettingsOnLeave`, like `ship_filter`.
- **The Settings panel's News tab** shows the same state, clearly apart
  from the sources: a heading "Topics shown in the list and on the map"
  with the line "Which kinds of news you see. Sources (below) decide what
  is fetched at all.", then `#settings-news-topics` with the same twelve
  tick boxes (`input[data-tag]`) and All and None, then the heading
  "Sources" and the switches as before. A tick in either place is the same
  setting; both follow the bus event `news:topics`.
- **Bus event** `news:topics`: `{off: NewsTag[]}`, the topics unticked now.
  Sent once at the start from the settings and on every change (by
  `src/ui/newstopics.ts`, which owns the state and the saving). The map
  side, the list and the Settings panel listen.

### 3. "Show on map"

- **Where.** Every item that has a position (`lat` and `lon` not null),
  whether or not it is a circle on the map:
  - in the list, a small button beside the row, `button.news-locate`
    (`data-locate="<id>"`, the icon `#i-locate`, `aria-label="Show on map:
    <title>"`, tip "Show on map"). The row itself stays the button it was
    (`li > button.news-row`, then `button.news-locate`): nothing new is put
    inside it. Rows without a position have no such button;
  - in the block "Most serious on the map" over the list, the same small
    button beside each row with a position, `button.news-top-locate`
    (`data-locate="<id>"`, same icon, label and tip), the two in a
    `div.news-top-line`;
  - in the item view, `button#newsitem-locate.action` "Show on map", above
    "Open at ...", hidden without a position.
- **What it does** (bus event `news:locate` `{id, lat, lon}`, the map side
  in `src/news.ts`):
  1. While a ship or plane is followed, the camera lets go of it, exactly
     as a drag of the map does (it stays selected: ring, trail, details),
     and the zoom it had is kept for the way back. The button "Center on
     <name>" of "Tracking and looking around" then shows, and brings it
     back at that zoom.
  2. The map flies to the item (`flyTo`, 1.5 s; a jump with
     `prefers-reduced-motion: reduce`) at zoom 6 when it is further out,
     at zoom 8 when it is further in, otherwise at the zoom it has.
  3. On arrival the item's own spot is marked for 6 seconds the way a place
     on show is: a steady white ring with a dark edge, and (not with reduced
     motion) a white ring growing out of it and fading, four times. Then the
     marking goes. The item is drawn whatever the level of detail (see 1),
     so a circle is there to be found; an item that is no circle (a plain
     fact with a position) is marked all the same.
  4. A plain click on a row does what it did: it opens the item, and the
     map eases to it only when it lies outside the view and nothing is
     followed. The button is the explicit way.
  It does not open the item view by itself (the list stays where it was);
  from the item view the item is already open. It never changes what is
  selected or the tab.
- **For tests**: `window.__maats.news.marked()` gives `{id, lat, lon,
  until}` of the marking on show, or null.

### 4. Read pins stop pulsing

- **When an item becomes read.** Its item view was opened (from the map,
  the list, the "Most serious" block, the banner or "Also at this spot")
  and then closed: Back, Esc, choosing another item, another tab brought to
  the front, or the news side closed. Merely showing in the list, being
  hovered, or being shown with "Show on map" does not make it read.
- **On the map.** A circle whose items are ALL read stops pulsing: no
  moving ring, and a still dot in its severity's colour at 75 % opacity
  with its rim (checked to stay visible on Operations, Dark, Light and
  Neon). A circle with ANY unread item keeps its ring. The at most 20
  moving rings go to unread circles only. A sinking marker that is read
  keeps its disc and glyph and loses its ring. With `prefers-reduced-motion:
  reduce` an unread circle has its one still ring and a read one has none:
  the difference stays without motion.
- **In the list**, rows carry `data-read="true|false"`; the marker glyph of
  a read row shows its dot without the ring (`.news-pin.is-read`); the
  sinking glyph of a read sinking row is paler (opacity 0.55), as its marker
  on the map loses its ring.
- **Remembered between starts, by the engine** (the page talks only to
  the engine, and every window of the PC then agrees):
  `engine/news/readmarks.py`, `ReadMarks`, the file `news-read.json` in
  the data folder: `{"version": 1, "read": {"<id>": [severity, at], ...}}`
  (`at` Unix seconds of the marking). Only ids, severities and times: no
  title, no address, no place. At most 2,000 entries (the oldest marking
  goes first) and none older than 40 days. A file that is missing,
  unreadable or of another shape counts as empty and is replaced at the
  next marking; an entry that is not an id and a severity 0 to 3 is
  dropped. Written beside and swapped in (`news-read.json.tmp`, then
  `os.replace`); a failure to write is logged by type only and the marks
  stay in memory (written again at the next change).
- **Pruned when items leave.** After each answer of a source and when the
  layer goes on, the marks of ids whose source (the part between the two
  colons) has answered since the engine started, is switched on, and no
  longer holds the item, are forgotten. A mark of an id from a source that
  has not answered yet stays (the item may come back), until the 40 days.
- **An item that comes back worse is unread again.** An item is read when
  its mark's severity is at least its severity now. When an item is updated
  with a higher severity (a storm upgraded from orange to red) it pulses
  again; a lower one stays read.
- **The wire.**
  - `POST /api/news/read` with `{"ids": [id, ...]}` (1 to 50 different
    ids, each matching the id pattern; `application/json` as every body):
    marks each id that is held and shown now with its present severity.
    Answers 200 `{"read": [ids now read]}` (ids not held are left out; with
    the layer off the list is empty). 400 for anything else. When a mark
    changed, `rev` grows by one and the `news` message follows within the
    usual 5 seconds. (So the `rev` of the made-up news also moves on with
    a marking: AMENDED.)
  - ROW gains `"read": bool` (and so does the full item).
  - PIN becomes `[id, lat, lon, severity, kind, title, tags, read]`, SINK
    `[id, lat, lon, severity, kind, title, placement, ship_id, tags, read]`:
    `tags` the item's tags (a list, in the fixed order; the window needs
    them for the topics), `read` true or false. The protocol version stays
    1; a window that reads only the first six (or eight) places is not
    disturbed.
- **In the window, at once.** The page does not wait for the engine: on
  closing, it marks the item read in its own memory (`news:read` on the
  bus, `{id, severity}`) and the pin stops at once; the engine's next
  message agrees. A pin is read for the window when the engine says so or
  when the window marked it with a severity at least the pin's.
- **For tests**: `window.__maats.news.spots()` gives `read` per circle,
  `window.__maats.news.moving()` counts only unread circles' rings, and
  `window.__maats.news.stillRings()` the still rings with reduced motion.
- **Close together** (added 8 December 2026): where circles, sinking
  markers and hazards' symbols lie too close to be pointed at one by one,
  they are drawn as one group marker with a count and picked from a ring
  menu (see "Natural hazards", "Hazards and news close together: groups").
  `news.spots()` and `news.sinkings()` give `group` per marker: the key of
  the group it is gathered in, or null where it stands alone.

### Bus events (added to `bus.ts`)

| Event | Sent by | Meaning |
|---|---|---|
| `news:topics` | ui (newstopics) | `{off: NewsTag[]}`: the topics unticked now |
| `news:locate` | ui (newspanel) | `{id, lat, lon}`: "Show on map" was pressed for that item |
| `news:read` | ui (newspanel) | `{id, severity}`: that item's view was closed: it is read |

### `--source fake`: a crowd

`POST /api/test/news` (fake only, see "Alerts") also takes `{"crowd": n}`
(n 1 to 200, instead of `add`): n made-up press items with a position,
spread over the world by a fixed rule (the same n gives the same items),
severity 1, 2, 1, 3, 1, 2 and so on in turn, tags taken in turn from
`strike`, `closure`, `security`, `weather`, `accident` (each with `port`
every third item), titles "Test crowd N: made-up disruption number N",
on `news.example.com`, ids `n:fake-press:0000000c<4 hex digits of N>`,
published one minute apart before the request, marked `fill` (so they do
not alert), `ping` true. Answers `{"ids": [...]}`; 409 with the layer off.
A second crowd replaces the first. For measuring and for the tests of the
level of detail only.

### What was measured (3 December 2026)

See KNOWN-ISSUES, "News on the map": the pins shown and how many rings
would touch, at world view and at zooms 3, 4 and 5, at 1366 by 768 and
1920 by 1080, with the made-up crowd; and the frame times with the fake
ships, planes and the crowd on.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/news/readmarks.py` (new), `engine/news/store.py` (marks, `read` in rows, pins and sinks, pruning), `engine/news/model.py`, `engine/news/fake.py` (the crowd), `engine/app.py` (`POST /api/news/read`, the crowd), `engine/protocol.py` and `engine/config.py` (`news_topics_off`); tests `tests/engine/test_news_read.py` (new) and the news tests that compare pins |
| Window | `src/newslogic.ts` (ranking, budget, choosing, topics, read) and its test, `src/news.ts`, `src/ui/newstopics.ts` (new), `src/ui/newspanel.ts`, `src/ui/settings.ts`, `src/fleet.ts` (`letGo` keeping the zoom), `src/main.ts`, `src/net.ts`, `src/api.ts`, `src/bus.ts`, `src/protocol.ts`, `index.html`, `styles.css`; tests `tests/window/newsmap.test.mjs` (new; screenshots to `tests/artifacts/newsmap/`, in a scratch data folder of its own) |

## News symbols: what happened, on every pin

Added 4 December 2026. The owner asked (3 December 2026): "Make a set of
news pings for main categories: tsunami, earthquake, typhoon, cyclone,
strike, closures, collisions, etc." Decided on his standing "go with your
recommendations":

- Every news pin on the map (the circles and the sinking marker) carries a
  small symbol for WHAT happened. Its colour still says HOW SERIOUS it is
  (yellow notice, orange warning, red severe; the sinking marker keeps its
  magenta). The colours do not change.
- The symbols are simple shapes drawn for Planeteer - MAATS (no icon library,
  no artwork of anyone else's), in ONE window module, `src/newsglyphs.ts`,
  so that the natural-hazards layer planned later uses the same set.
- The engine works out the symbol from the headline's words, with the same
  careful word rules as the topics. The twelve topic tick boxes stay as they
  are: the symbol is extra information, never a filter.

This section is the contract. Where it and "News", "Sinking ships" or "News
on the map" disagree (a ROW's keys, the shape of a PIN, the size of a
circle's dot, the hover card's second line, `#newsitem-kind`), this section
is right; those places carry an AMENDED note.

### The set

One symbol per item, by its id on the wire, in this order (the legend's
order):

| id | Name shown | What it stands for | The shape |
|---|---|---|---|
| `earthquake` | Earthquake | an earthquake | a seismograph's jagged line |
| `tsunami` | Tsunami | a tsunami | a breaking wave |
| `storm` | Tropical storm (Hurricane, Typhoon or Cyclone, see below) | a tropical cyclone of any strength | the storm sign: a middle and two curved arms |
| `flood` | Flood | flooding on land or in a port | a roof over two wave lines |
| `wildfire` | Wildfire | a forest, bush or grass fire | a flame over a line of ground |
| `volcano` | Volcano | an eruption, ash | a mountain with three puffs over its top |
| `weather` | Weather | fog, gales, ice, heat, drought, low water and every other weather story | a cloud |
| `strike` | Strike | a labour strike, a walkout | a picket sign |
| `closure` | Closure | a port, a canal, an airport closed, halted, suspended | a no-entry sign |
| `collision` | Collision or accident | a collision, a grounding, a fire on board, anything of the `accident` topic | a burst |
| `sinking` | Sinking ship | the sinking marker's own sign (unchanged) | a hull heeled over on a wave line |
| `security` | Conflict and security | attacks, seizures, mines, sanctions, jamming | a shield |
| `piracy` | Piracy | piracy and armed robbery at sea, hijackings | a skull over crossed bones |
| `port` | Port | port news | an anchor |
| `chokepoint` | Canal or strait | canal and strait news, the traffic counts | two banks with a narrow passage |
| `oil` | Oil and fuel | oil, fuel, gas | a drop |
| `trade` | Rates and trade | rates, tariffs, trade | a line rising to an arrow |
| `air` | Air cargo | air cargo, airports, flights | an aeroplane |
| `other` | Other | anything else | a folded newspaper |

`weather` ("Weather") is one more than the owner's list: without it a fog
or a gale story would have had to borrow the sign of a port or of nothing.
The shapes as built (4 December 2026): the collision's burst has sharp,
narrow points and the wildfire's flame an open inner tongue, so that on the
map neither is taken for the drop of oil (the window test measures how far
apart every two glyphs are in pixels on the map).

### Which symbol an item gets (`engine/news/symbols.py`)

The first that fits, in this order:

1. `sinking`: the item is tagged `sinking`.
2. A symbol its official source gives (below), if any.
3. A hazard named in the headline (the title alone, whole words, the traps
   below taken out first), in this order: `tsunami`, `earthquake`,
   `volcano`, `storm`, `flood`, `wildfire`.
4. `piracy`: tagged `security` AND the headline holds a piracy word.
5. By the item's topics, in this order: `security` gives `security`,
   `accident` gives `collision`, `strike`, `closure`, `weather` gives
   `weather`, `chokepoint`, `port`, `oil`, `air`, `trade`.
6. `other`.

So a typhoon that closes ports is a `storm` (the cause), a dock strike that
shuts a terminal is a `strike`, a collision in a canal is a `collision`, a
ground stop at an airport is a `closure`, and fog at a port with nothing
closed is `weather`.

**Given by the source.** GDACS by its event type (tropical cyclone `storm`,
earthquake `earthquake`, flood `flood`, volcano `volcano`: a volcano
alert's title may hold only the volcano's name); USGS `earthquake`; NOAA's
hurricane centre `storm`. Every other source (NGA, the FAA, EIA,
PortWatch, the press) goes by the words and the topics.

**The hazard words** (whole words only; a word joined to another by a
hyphen is another word, so "earthquake-proof" and "hurricane-force" are
not hazards; AMENDED after the review of 4 December 2026: except the way
the news joins a hazard to what it did, "-hit", "-struck", "-stricken",
"-battered", "-ravaged", "-damaged", "-affected", "-lashed", "-triggered",
"-induced", "-related", "-warning(s)", "-alert(s)": "Typhoon-hit ports",
"quake-damaged berths" and "flood-hit barges" are read as two words, by
the symbols and by the topics):

| Symbol | Words |
|---|---|
| `tsunami` | tsunami, tsunamis |
| `earthquake` | earthquake, earthquakes, quake, quakes, temblor, temblors |
| `volcano` | volcano, volcanoes, volcanos, lava, eruption, eruptions, ash cloud(s), ash plume(s), volcanic followed by ash, eruption(s), activity, cloud, plume, alert or unrest; and erupt, erupts, erupted, erupting only when the headline also says volcano, volcanic, lava, ash cloud, plume, column or fall, ashfall, or names a volcano of a short list (Etna, Stromboli, Kilauea, Sakurajima, Merapi and about thirty more), or says "Mount X erupts" (Mount or Mt with its capital, a name right after it that is not a short word such as "As", "On", "Over", nor Maunganui (a port town), and erupts right after the name or after a phrase between commas: "Mount Testa, the island's peak, erupts"). AMENDED after the review: before, any "Mount" followed by a capital and bare "ash" counted, so "TENSIONS MOUNT AS PROTESTS ERUPT" and "Ash Wednesday ... row erupts" were volcanoes |
| `storm` | hurricane(s), typhoon(s), super typhoon, cyclone(s), tropical cyclone(s), tropical storm(s), tropical depression(s), subtropical storm(s) |
| `flood` | flood, floods, flooding, flooded, floodwater(s), flash flood(s), flash flooding |
| `wildfire` | wildfire(s), bushfire(s), bush fire(s), forest fire(s), brush fire(s), grass fire(s), wild fire(s) |

**The piracy words**: piracy, pirate, pirates, hijack, hijacks, hijacked,
hijacking, hijackers, armed robbery, armed robbers, sea robbers, suspicious
approach(es), and NGA's own words "attack or piracy". A headline with a
piracy word (the traps below taken out) is tagged `security` by the topics
too (AMENDED after the review: "Armed robbers board tanker" had no
security word of the topics, so it never got the piracy symbol).

**The traps** (taken out before the words are looked for; each one is in
the tests with a made-up headline):

- a hazard word followed by "of" and anything but a figure, "category",
  "force", "magnitude" or "the": "tsunami of orders", "flood of imports",
  "storm of criticism", "hurricane of complaints" (but "Earthquake of
  magnitude 6.4" and "storm of the century" stay);
- a word of money, trade or politics just before: "political earthquake",
  "market earthquake", "silver tsunami", "data tsunami", "order tsunami",
  "regulatory tsunami";
- a word of practice, insurance or building just after: "earthquake drill",
  "tsunami exercise", "earthquake insurance", "quake bonds", "flood
  defences", "flood barrier", "flood insurance", "flood plain";
- "perfect storm", "storm clouds", "weather the storm", "brainstorm" (a
  longer word); "bomb cyclone" (a winter storm, not a tropical one: it is
  `weather`);
- figures of speech of flooding: "flooded with" (orders, bookings ...),
  "flood(s, ed, ing) the market", and imports, exports, orders, goods,
  cargo, containers, capacity, tonnage, cash, money, buyers or bookings
  "flood(ing)" somewhere, and "flooded by" cheap goods, imports, steel ...
  ("Market flooded by cheap steel" is trade); and flooding ON BOARD
  ("engine room flooding", "flooding in the hold", "flooded compartment")
  is an accident, not a flood (the topics tag it `accident`);
- "spread(s) like wildfire";
- volcanic as a figure ("volcanic growth", "volcanic temper"); "eruption of"
  violence, anger, protests, unrest, fighting, demand, orders or cases;
  "erupts" without a volcano ("Row erupts over port fees", "Protests erupt
  at the terminal");
- "no tsunami" and a tsunami warning that is "lifted", "cancelled",
  "canceled", "withdrawn" or "over": the headline is about the earthquake
  ("Earthquake off Testland, no tsunami threat" is an `earthquake`);
- history: a year before the hazard word ("the 2011 tsunami", "1995 Testport
  earthquake"), or "anniversary", "years after", "years since",
  "remembering" or "memorial" in the headline (the topics leave such a
  hazard out too, so it is no `weather` either); and a season ("typhoon
  season", "hurricane season", "monsoon season"): weather by the topics,
  but no storm on its way;
- "Eurofighter", and "Typhoon" or "Hurricane" followed by jet(s),
  fighter(s), aircraft, squadron(s), the aircraft, not the storm;
- piracy of another kind: software, music, film, movie, video, digital,
  online, content, media, streaming, TV or book piracy; "pirated"; "Pirate
  Party", "Pirate Bay", "Pirates of the Caribbean", "Pittsburgh Pirates";
  and a hijack that is not of a ship: hijack(s, ed, ing) the debate, talks,
  agenda, narrative, meeting, account(s), website, email(s), domain or
  data; "cyber hijack", "account hijacking";
- for the topics, too: "fire sale" is not an `accident` (the old word
  "fire" made it one), and "fires" its chief executive, its staff or its
  crew is not either.

**The topics take the same traps.** `topics.py` takes the trap phrases out
before it looks for its words, so "Tsunami of orders hits yards" is no
longer tagged `weather`, "Shipowner holds fire sale" no longer `accident`,
"Software piracy fines" no longer `security`. And a headline in which the
words above find a hazard is tagged `weather` too when it was not ("Etna
erupts; Catania airport closed": "erupts" is not one of the old weather
words). After the review of the same day, also: hyphened hazards
("Storm-hit Testport") are `weather`, a hazard of the past is not, a
piracy word gives `security`, and water on board gives `accident`.
Nothing else about the topics changes: twelve tags, the same tick boxes,
the same severity rules.

### The storm's name by its sea

A tropical storm is called by the word of its sea. With a position (an
official alert always has one; a press item when its headline names a
place):

| Where | Word |
|---|---|
| north of the equator, 100 E to 180 (the North West Pacific, the South China Sea) | `typhoon` |
| north of the equator, 30 E to 100 E (the Arabian Sea, the Bay of Bengal) | `cyclone` |
| north of the equator, anywhere else (the Atlantic, the Caribbean, the Gulf of Mexico, the North East and central Pacific) | `hurricane` |
| south of the equator, 20 E eastwards to 120 W (the Indian Ocean, Australia, the South Pacific) | `cyclone` |
| south of the equator, anywhere else (the South Atlantic, the South East Pacific) | none: "Tropical storm" |
| the Mediterranean (30 to 46 N, 6 W to 36.5 E, not the Bay of Biscay), the Black Sea, the Caspian | none: "Tropical storm" (a "medicane") |

Longitude 180 W is 180 E (the same line, the same word).

Without a position, the headline's own word (the first of "hurricane",
"typhoon", "cyclone" it holds). A weaker storm keeps its own words: when
the headline says "tropical storm", "tropical depression", "subtropical
storm", "subtropical depression", "potential tropical cyclone" or
"post-tropical cyclone" and none of hurricane, typhoon or (another)
cyclone, there is no word and the window says "Tropical storm"; a
"hurricane watch", "typhoon warning" or "cyclone alert" in the same
headline does not count ("Tropical Storm Testa: hurricane watch issued"
stays a tropical storm). GDACS's "tropical cyclone", said of every sea, is
not such a word: its position decides.

**Whose position.** Only an item whose position comes from its source
(`located` = `source`: GDACS, NOAA) is named by the sea first. A press
headline is placed at a port or place it names, which may lie far from the
storm ("Typhoon in Testland delays cargo to Testport" placed at a European
port), so there the headline's own word comes first, and the sea only when
it names none ("tropical cyclone" names none). AMENDED after the review of
4 December 2026: before, every position decided, so that typhoon was
called a hurricane.

### On the wire

- **ROW** (and the full item) gains `"symbol": "<id of the set>"` (always
  one of the nineteen) and `"storm_name": "hurricane" | "typhoon" |
  "cyclone" | null` (null unless `symbol` is `storm`).
- **PIN** becomes `[id, lat, lon, severity, kind, title, tags, read, symbol,
  storm_name]`. A window that reads only the first eight places is not
  disturbed; the protocol version stays 1.
- **SINK** and **ALERT** do not change (a sinking marker's symbol is always
  `sinking`).
- `--source fake`: the seventeen made-up items get their symbols by the
  rules (a1 `strike`, a2 `trade`, a3 `collision`, a4 `air`, a5 `oil`, a6
  `port`, b1 `storm` with `typhoon` (the South China Sea), b2 `earthquake`,
  b3 `collision`, c1 to c3 `chokepoint`, d1 to d5 `sinking`; AMENDED,
  4 December 2026: twenty, with a7 `other`, b4 `piracy`, b5 `closure`); the test
  route's `notice` is `weather`, `serious` `strike`, `severe` `storm` with
  `cyclone` (the Bay of Bengal). The crowd (`{"crowd": n}`) gives crowd item
  N the symbol number N of the set in turn, `sinking` left out (eighteen in
  turn, so a crowd of 18 or more shows every symbol a circle can carry),
  whatever its tags say: it is made up for measuring and for the tests.
  Each round of eighteen starts one symbol later (AMENDED after the review:
  with the six-step severity pattern, each symbol used to come in one
  colour only), so a crowd of 36 still holds two of each and a crowd of 108
  holds every symbol in yellow, orange and red.

### The window

- **`src/newsglyphs.ts`**, the one place the symbols are drawn: the set
  (`NEWS_SYMBOLS` and their names), every glyph as a few path outlines in a
  box of 24 by 24 units (the same outline language as the icons of
  `index.html`), `glyphSvg()` (an SVG element for the page), `pinSign()`
  (the glyph on a disc of its colour, with a ring, for the list, the card,
  the item view and the legend), and the atlas: every glyph painted ONCE
  into one picture of 64 by 64 pixels a glyph (`glyphAtlas()`), which the map
  draws from. The natural-hazards layer, when it comes, takes its glyphs
  from here.
- **On the map** (`src/news.ts`): a circle's dot grows from 12 to 16 pixels
  across (`DOT_RADIUS` 8) to make room for its glyph, 12 pixels, drawn in
  the dark of the old dark middle (`NEWS_GLYPH_INK`, `[16, 20, 28]`) on the
  severity's colour, in place of that middle (it still tells a news circle
  from a plane's dot). A read circle's glyph is drawn at 80 % (its dot at
  75 %, as before). The ring grows from the dot's edge to the same 21
  pixels as before; the still ring of reduced motion stands at 11.5. The
  chosen rim is 10.5. The circles still share one when closer than 12
  pixels; a shared circle shows the symbol of the item a click chooses (the
  most severe, then the newest). The sinking marker draws its glyph from
  the same atlas. With reduced motion nothing of the symbols moves: they
  never move at all; the rings behave as before.
- **What it costs.** The atlas is painted once per page (`glyphAtlasDraws()`
  says how often: 1). The glyphs are one more layer of the same circles,
  handed to the graphics card when the circles change and never per frame.
  Measured with the made-up crowd (see KNOWN-ISSUES, "News symbols").
- **Legible on every map style.** The dot keeps its dark rim, so the dot
  stands out from Operations, Dark, Light and Neon as before; the glyph is
  the dark ink on the severity's colour, whatever the map. The contrast of
  ink and colour is at least 4.5 to 1 for all three colours (worked out in
  the unit tests from the colours themselves, and measured on screenshots
  of all four map styles in `tests/window/newsicons.test.mjs`).
- **The hover card** shows the pin's sign (the glyph on its colour) and its
  second line names the symbol first: "Strike. Press headline, notice",
  "Typhoon. Official alert, severe", "Canal or strait. Ship traffic count,
  warning". For `other` nothing is put in front ("Press headline, notice").
  A sinking marker's card is as before. `news:hover` gains `symbol` and
  `storm`.
- **The item view.** `#newsitem-kind` reads the same way ("Typhoon.
  Official alert, severe"; "Rates and trade. Press headline" for an item
  not on the map), after the pin's sign for an item on the map, or the
  plain glyph for one that is not; `#newsitem-kind` carries
  `data-symbol`. A sinking item reads as before ("Sinking ship. Press
  headline").
- **The list.** The sign beside a row on the map (`.news-pin`), in the
  block "Most serious on the map" and under "Also at this spot" is the
  pin's own: the glyph on the severity's colour, with the ring (no ring
  when read, as before). It carries `data-symbol`. The sinking sign is as
  before. The row itself says nothing more.
- **The legend.** In `.news-controls`, after the Alerts switch: a button
  `#newspanel-symbols-open` "Symbols" (`aria-expanded`,
  `aria-controls="newspanel-symbols"`, the icon `#i-legend`, a key of three
  dots and lines: not a symbol of the set, whose storm sign beside the word
  read like a dollar sign), and
  under it, folded away until pressed, `#newspanel-symbols`
  (`role="group"`, `aria-label="What the symbols on the map mean"`): one
  line saying that the colour says how serious ("Yellow notice, orange
  warning, red severe"), with the three dots; then one `li[data-symbol]`
  per symbol, in the order of the set, the sign on a neutral grey disc
  (the sinking one on its magenta) and its name. It opens and closes like
  the topics; it changes nothing on the map.
- **The window checks what arrives**: a `symbol` not of the set becomes the
  one its tags give (as the engine's step 5) or `other`; a `storm_name`
  not one of the three becomes null, and is null unless the symbol is
  `storm`. A pin of an older engine (eight places) gets its symbol from its
  tags the same way.
- **For tests**: `window.__maats.news.spots()` gives `symbol` and `storm`
  per circle; `window.__maats.news.atlasDraws()` how often the atlas was
  painted.

### Who builds what

| Side | Files |
|---|---|
| Engine | `engine/news/symbols.py` (new: the set, the words and traps, the order, the storm's name), `engine/news/model.py` (`symbol`, `storm_name`, ROW and PIN), `engine/news/topics.py` (the traps, `weather` for a hazard, `security` for piracy, `accident` for water on board, hyphened hazards, hazards of the past), `engine/news/sources/gdacs.py`, `usgs.py`, `nhc.py` (their symbols), `engine/news/fake.py` (the crowd); tests `tests/engine/test_news_symbols.py` (new: true cases and traps, made up) and the news tests that compare rows and pins |
| Window | `src/newsglyphs.ts` (new) and its test, `src/newslogic.ts` (checking, the spot's symbol, the words), `src/news.ts`, `src/protocol.ts`, `src/bus.ts`, `src/palette.ts`, `src/ui/newspanel.ts`, `src/ui/hovercard.ts`, `index.html` (the Symbols button and its icon `#i-legend`), `styles.css`; tests `tests/window/newsicons.test.mjs` (new; screenshots to `tests/artifacts/newsicons/`, in a scratch data folder of its own) |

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

AMENDED, on purpose (3 December 2026, "Settings panel"): keys.json is no
longer only written by hand and only read.

- **The engine writes it too**, only when the user saves or removes a key
  in the Settings panel: it reads the file first, changes that one name,
  keeps every other name and value exactly as found, writes `keys.json.tmp`
  and swaps it in. It NEVER writes over a file it could not read (the
  change is refused and the file left as it is). A hand-written file still
  works as before.
- **The page can send a key; nothing sends one back.** Keys come in only
  through the write-only routes of "Settings panel" (`PUT`, `POST .../test`,
  `DELETE /api/keys/<name>`), which need the cookie, the header
  `X-MAATS-Page: 1` and the engine's own `Origin`. Answers say only whether
  a key is set and, for a key of 20 characters or more, its last four
  characters; never more, in no answer, message, status entry, error text,
  log line or file other than keys.json.
- **Names:** `windy_webcams`, `openwaters_token` (moved here from
  settings.json, see "The real feeds", AMENDED) and `windy_map_forecast`
  (still not used: listed as "not used yet", it cannot be entered from the
  page and can be removed).
- **Each key goes only to its own service, in a header:** the Windy key in
  `x-windy-api-key` to `api.windy.com`, the Open Waters token in
  `Authorization: Bearer` to `ais.openwaters.io`; never in an address.
- **The redaction knows a key the moment it arrives**, before anything else
  is done with it, also a key that is only tested or is refused; a removed
  key stays redacted until the app closes.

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
plain User-Agent `MAATS/<version> (desktop tracker)` (today `MAATS/0.2.0`;
until December 2026 it was `MAATS/0.1`, the name the dated checks in
this file were made with) and nothing that identifies the
user. One exception is prepared: Open Waters asks every app to name a web
address or an email in its User-Agent, and says it will answer 403 to those
that do not from 2027. The project's public address is in `PROJECT_URL` in
`engine/__init__.py`, and `MAATS/<version> (<that address>)` is sent to Open Waters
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
pause a service asked for. Nothing they send is written to disk (AMENDED
4 December 2026: except the weather maps' forecast fields, the newest two
runs, see "Weather maps", "On this PC"). The figures
below are constants at the top of each file.

**Planes: `adsbfi` (opendata.adsb.fi).** The service answers "the planes
within N nautical miles of a point" (N at most 250) and allows one request a
second. So Planeteer - MAATS never has the whole world:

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
  (the service counts per internet address, so two copies of Planeteer - MAATS on one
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
- there is no "where has it been" request: a plane's trail starts when Planeteer - MAATS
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
- Optional: a personal token raises the service's limits. Planeteer - MAATS never needs
  one. A user who has one adds `"openwaters_token": "..."` to `settings.json`
  by hand; the engine sends it as a Bearer header, keeps it when it saves the
  settings, never sends it to the window and offers no API to set it.

  AMENDED, on purpose (3 December 2026, "Settings panel"): the token now
  lives in keys.json as `openwaters_token` and is entered in Settings, Your
  keys. It is tested with Open Waters before it is saved, and a token Open
  Waters refuses (or that could not be checked) is NEVER saved, so a wrong
  token cannot stop the ships. Saving or removing it with Ships on restarts
  this source with the new token or none. It is in the redaction like every
  key. **The move:** at start, before the sources are made, a token found
  in settings.json is copied into keys.json when keys.json has none, and
  then taken out of settings.json. When keys.json already holds one, that
  one is used; the settings.json copy is taken out only if it is the same,
  else left there unused (one log line, without the token). When keys.json
  cannot be read, nothing is moved and the token is used from settings.json
  as before. Writing the token into settings.json by hand still works (it is
  moved at the next start).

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

(AMENDED 4 December 2026: only a vector pack is ever the street map, and a
pack installed or removed from the Map library is taken without a restart;
see "Map library". AMENDED again the same day: a fifth look, `terrain`,
drawn from the street map and a terrain pack, and the styles now live in
`src/styles/`; see "Terrain".)

One vector basemap pack (Protomaps schema), every style drawn from it:
`ops` (the default: near-black land, deep blue sea, thin borders, few labels),
`dark`, `light`, `neon` (a bright sunset-coast style: sand land, deep
teal sea, green parks, pink motorways, white places on a purple halo; places
and waters only, like `ops`). Styles are built in `map.ts` from `@protomaps/basemaps`
layers; fonts and sprites come from `/packs/assets/...`, never from the
internet. With no pack installed the map shows a plain dark background and the
interface says that no map is installed.

## Globe

Added 5 December 2026 (round 16g; the owner asked on 4 December for "globe
mode" and that "the weather layers draw properly on the globe"). The map can
be drawn as a ball: MapLibre's own globe projection. Zoomed in, it turns into
the flat map by itself (MapLibre's preset `globe`: the ball up to zoom 10,
blended into the flat map between 10 and 12, flat from 12). Everything else
on the map follows it. Wind lines, radar and country outlines (later rounds)
are to follow it the same way: a MapLibre layer needs nothing, a deck.gl
layer needs what "The spike" below says.

### The spike: deck.gl on the globe (decided first)

The question was whether the fleet's overlay (`MapLibreOverlay` of
`@deck.gl/maplibre` 9.4.2, overlaid, `interleaved: false`: its own canvas
over the map's) follows MapLibre 6.20's globe, or must become interleaved.

- **It follows it, as it is.** The overlay reads `map.getProjection().type`
  at every frame the map draws and gives deck.gl a `GlobeView` while it is
  `globe` (a `MapView` otherwise); deck.gl's `GlobeView` uses a
  `GlobeViewport` up to zoom 12 and a flat `WebMercatorViewport` beyond.
- **Measured** (headless Edge, 1366 x 768, the made-up fleet on): deck.gl's
  viewport and MapLibre's `map.project` agree to under 0.01 pixel for every
  point compared, at zooms 1.2, 1.6, 2.5, 3, 4, 6, 8, 9.9, 10.5, 11, 11.5,
  11.9, 12.1, 13 and 16, centred on the equator, 60 N and 80 N, on the 180
  degree line and turned by 30 degrees. Between zoom 10 and 12 (where
  MapLibre blends and deck.gl does not) the two still agree: at those zooms
  the curve of the earth across one window is far below a pixel.
- **The far side.** deck.gl 9.4.2 hides a dot, icon or letter that faces
  the viewer (`billboard: true`) and whose anchor lies behind the ball
  (`project_globe_is_occluded` in the billboard branch of its Scatterplot,
  Icon and Text layers), so the ship and plane dots, cameras and their
  groups' badges, news circles and symbols, race markers, the place on show,
  the tracking and hover rings and every label need nothing (every
  ScatterplotLayer faces the viewer since the review: see "Found while
  building"). The ship and plane shapes lie flat on the ground
  (`billboard: false`, so that a heading stays a heading), and that branch
  has no such test; they were checked by picking over the whole window with
  Europe's fleet directly behind the ball at zooms 4, 6, 8 and 9: nothing
  behind the ball was ever picked or seen. A line
  (deck.gl's PathLayer) has no such test: the selected object's trail, a
  race track's outline and the line to a ship's destination carry the
  extension `FAR_SIDE` (`src/globe.ts`), which leaves out every piece of the
  line behind the ball (worked out per point and per pixel, so a line that
  crosses the edge of the ball ends at it).
- **Picking, hover and tracking** go through deck.gl's own viewport, the
  same one it draws with, so they need nothing either.
- **Found while building, fixed after the review: dots and rings must face
  the viewer.** deck.gl's ScatterplotLayer lies flat on the ground by
  default (`billboard: false`). On the ball a flat circle is squeezed
  towards the edge, along the line to the middle, by the cosine of its angle
  from the middle (a dot of 20 pixels radius was drawn 10 pixels across that
  way 60 degrees out), so the 1.4-pixel dots of the world zoom vanished in
  the outer part of the ball and could not be pointed at, and the news, race
  and place rings became thin ellipses beside upright symbols. Every
  ScatterplotLayer (the fleet's dots, the tracking, hover and chosen rings,
  the news and sinking circles and rings, the race rings, the place's dot and
  rings, and the warm-up ring) now carries `billboard: true`, a documented
  deck.gl prop: they keep their size on screen all the way to the edge of
  the ball. On the flat map, which is never tilted, nothing changes.
  Measured: at zoom 1.6 every lone ship and plane in the band 60 to 80
  degrees from the middle is picked where `map.project` puts it (with flat
  dots the review counted 36 of 210 near 70 degrees and 6 of 159 near 80).
  Icons and letters already faced the viewer.
- **Decision: the overlay stays overlaid** (not interleaved). Interleaving
  was not needed, and would have put deck.gl into MapLibre's canvas and
  depth for no gain; the tests of every other round keep running against
  the overlay they were written for.

### The setting `projection`

`"mercator"` (the flat map, the default) or `"globe"`, kept in settings.json
like the others and sent in the state. Checked in `engine/protocol.py`
(`PROJECTIONS`, `projection_problem`): anything else is refused with 400
"projection must be mercator or globe", and a hand-edited file with another
value keeps the default. Nothing in the engine reads it: the view the page
sends (`view`) is the box of what is seen, on the ball as on the flat map.

### The window

- **The button.** `button.tool#globe-toggle` in the right toolbar, directly
  under the map styles and above Maps: a globe sign and the word "Globe",
  `aria-pressed`, key **G** (`aria-keyshortcuts="G"`, `data-keys="G"`), tip
  "Globe: show the earth as a ball (zoomed in, it turns into the flat
  map)". A press, or G, switches between the ball and the flat map at once
  (the view stays where it is) and saves the setting. It works with every
  look and with no map installed (a plain ball). In a low window (820
  pixels high or less) its sign stands beside its word, as Maps' does.
- **Bus event** `projection:set` (`"mercator" | "globe"`, ui): map.ts draws
  it, net.ts saves `{projection}`; the button follows this event and, at
  start, the state's setting.
- **The map** (`src/map.ts`, rules in `src/globelogic.ts`): every style the
  map builds carries `projection: {type}` and a `sky` (so a change of look
  keeps the ball), and a switch calls `map.setProjection` and `map.setSky`
  on the style that is drawn. `#map` carries `data-projection` ("globe" or
  "mercator") and `data-look` (the look drawn; "none" without a map).
- **Space and air.** Round the ball the page shows space: a radial gradient
  from a look's own dark (Operations `#02050a`, Dark `#08090b`, Light
  `#0c1524`, Neon `#160822`, Terrain `#0b1520`, no map `#05080d`) to black,
  painted by `styles.css` on `#map[data-projection="globe"]`. The air is
  MapLibre's atmosphere, lit from the upper left (MapLibre's default
  light): a thin glow on that edge of the ball, its strength by look
  (Operations 0.45, Dark 0.4, Light 0.7, Neon 0.75, Terrain 0.6, no map
  0.35) at zoom 0, 70 % of that at zoom 3, gone from zoom 6, so that it
  never tints what is looked at closely (`skyFor` in `globelogic.ts`).
- **"In view" on the ball** means on the side facing the viewer:
  `nearSide(map)` in map.ts (the rule, `horizonOf` and `isNearSide` in
  `globelogic.ts`: the ball's radius at this zoom and latitude as MapLibre
  works it out, and the camera's distance from the field of view and the
  window's height) answers for a point. The fleet's "in view" counts and
  the News list's "is it on the map already" use it; on the flat map it is
  always true. (The cameras need nothing: they show from zoom 9, the live
  streams from zoom 5, where the edge of the ball is outside the window.) The rule counts on a map
  that is never tilted: the map is made with `maxPitch: 0` (since the
  review), which also stops MapLibre's own Shift+Up and Shift+Down keys,
  which used to tilt the flat map too.
- **`map.project` on the ball.** For a point behind the ball, or far
  outside the view, MapLibre's `map.project` can still give a position
  inside the window (the review found such far objects pinned to fixed
  pixels while zooming). deck.gl never draws or picks them there, so
  nothing is drawn wrong, but a position from `map.project` on the ball
  means something only for a point that `nearSide` accepts and that lies in
  the view box. Today's users are the test probes (`news.spots`,
  `races.spots`, `cameras.groups`; the globe tests filter them with
  `nearSide`), the camera groups and the label crowding, both from zoom 9,
  where the edge of the ball is far outside the window. Anything new that
  works out pixel places itself (the wind lines, radar and country outlines
  to come) must check `nearSide` first.
- `window.__maats.globe()` gives the tests `{projection, viewport,
  horizon}` (what the map draws, deck.gl's viewport class, and the
  near-side rule's figures), and `window.__maats.nearSide(lon, lat)`.

### The weather maps on the ball

- MapLibre draws a raster layer on the ball as on the flat map: under the
  place names and borders as before, at the opacity set, with the card,
  legend and time slider unchanged. The tiles wrap at the 180 degree line
  (they did on the flat map already): no seam.
- **The poles.** Web Mercator tiles stop at 85.0511 degrees. MapLibre fills
  the rest of the ball (the caps) by drawing each top tile's top row of
  pixels, and each bottom tile's bottom row, out to the pole. Left alone,
  that drew the colours of 85 degrees out to the pole as a fan of wedges
  (rain looked like a pinwheel; seen in the spike). Making only that edge
  row even was not enough: the graphics card's smaller copies of a tile
  (mipmaps), which it uses where the cap squeezes a whole tile's width into
  a few pixels near the pole, mix the rows under the edge back in, and the
  wedges came back inside the disc.
- **The globe's own tiles (since the review).** On the ball the page asks
  for the same tile address with `?globe=1` (`wxTilesFor` in `wxlogic.ts`;
  `wxmaps.ts` follows `projection:set`); the engine answers 404 to any other
  query, and keeps the two kinds apart in its tile cache. The flat map's
  tiles are exactly as before the globe: the forecast up to the edge of the
  world. In a globe tile (`wxtiles.tile_rows(..., globe=True)`):
  - every pixel from 84 degrees to the pole (`CAP_FROM`) is ONE value, the
    cap's (`cap_byte`), so the stretched edge and its mipmaps are one even
    colour;
  - from 80 degrees (`FADE_FROM`) to 84 the forecast fades into that value
    (a smoothstep, `fade_share`), so there is no hard ring where the cap
    starts;
  - temperature: the cap is the forecast's area-weighted mean from 84
    degrees to the pole, over the points with data;
  - rain: the cap is see-through, as any dry area, unless at least half of
    it (by area, `CAP_WET_SHARE`) is wet (drawn, 0.1 mm/h or more); then it
    is the area-weighted mean rate, dry points as 0. So the dry gaps between
    showers stay dry to the pole, and showers fade out between 80 and 84
    degrees instead of meeting a disc of another colour. (The first build
    made every rain cap the mean rate: with the made-up showers that was a
    solid green plug over the dry sectors, and the flat map showed it as a
    band from 84 to 85 degrees; the review caught both.)
- **The Antarctic of the base map.** MapLibre fills the ball's caps from the
  edge of the street map's tiles in the same way, and the street map draws
  the Ross Ice Shelf as sea, which touches the edge (85.05 S) near the 180
  degree line: on the ball a wedge of sea ran across the ice to the pole (in
  every look; the review found it). On the ball only, every street look
  (Terrain too) gets the layer `globe-antarctic-ice` (`withProjection` in
  `globelogic.ts`): a GeoJSON band from 84.75 S to the edge, all the way
  round, filled with the look's own ice (the "glacier" colour of its
  `landcover` layer, `iceColourOf`), directly above the map's water. The
  pole is then one even ice colour; the last 0.3 degree of the ice shelf
  is drawn as ice. The flat map's style has no such layer. A switch to
  the ball and back adds and removes it (map.ts).
- Terrain (hillshade, height colours, contour lines) and every Map library
  pack are MapLibre layers and draw on the ball the same way.
- (Round W2.) The wind's moving lines and arrows are deck.gl layers with the
  far-side extension, and particles start again only on the near side; the
  radar's pictures are the same on the ball as on the flat map (no
  `?globe=1`): see "Weather maps", "Wind (round W2)" and "Radar (round W2)".

### Tests

- Engine (`tests/engine/test_globe.py`): the default, saved and kept, the
  values refused, a hand-edited value ignored; the flat map's tiles are the
  forecast up to their edge (worked out pixel by pixel in the test); the
  globe's tiles: every pixel from 84 degrees one value, the area-weighted
  mean, the fade from 80 degrees, no step of more than a few bytes down a
  column (no hard ring), temperature skips points without data, the rain
  cap wet only where most of it is wet, a dry sector next to the cap stays
  dry to the pole and showers fade out into it. `test_wxmaps.py`: the
  zoom-0 tile's top row is the forecast at 85 N again, and the route serves
  `?globe=1` and refuses any other query.
- Window unit tests (`src/globelogic.test.ts`, `src/wxlogic.test.ts`): the
  setting read, the sky by look, the style carrying projection and sky, the
  Antarctic ice band (on the ball only, in each look's ice, directly above
  the water), the horizon and the near side (against worked figures), and
  the globe's tile address.
- Window (`tests/window/globe.test.mjs`, `--source fake`, a scratch data
  folder with copies of the test pack and the made-up terrain pack): the
  button, G, the setting saved and kept over a reload; deck.gl's drawing
  against the map's at many places (the date line included) by picking at
  the spot `map.project` gives, out to the edge of the ball (every lone dot
  within 15 degrees of the edge is checked); the far side hidden (nothing
  picked there, nothing counted in view, a trail behind the ball not
  drawn); Shift+Up does not tilt the ball; hover, click, tracking and
  Center; the weather maps at the date line, the Arctic, the Antarctic and
  Europe (the globe's own tiles on the ball, no seam, the caps one colour,
  colours as on the flat map); legend and slider; all five looks, the South
  Pole seen across the 180 degree line one even ice colour in each street
  look, and the ice band gone on the flat map; the frame times flat
  and on the ball; no page error, no policy violation, nothing leaving this
  PC. Screenshots to `tests/artifacts/globe/`.

### Built and tried (5 December 2026)

- **Lined up:** at seven views (Europe and Africa at zoom 1.6, the 180
  degree line at 2.5 and at 55 N, the Arctic, Australia, New York, the
  North Sea at 9) every lone ship and plane checked (28 to 66 a view) was
  picked where `map.project` puts it, within 3 pixels; so were 16 news
  circles, 12 race markers and the Helsinki cameras; none behind the ball
  was ever picked. The tracking ring sits within 3 pixels of the tracked
  plane, the place on show within 3 pixels of its spot. A ship's line to a
  port on the far side: 640 pixels drawn in front of the ball, none behind.
- **Weather maps:** no step above 40 (of 765) in the colours across the
  180 degree line at 5, 30 and 45 N, temperature and rain; each cap 100 %
  one colour at the Arctic and the Antarctic for both maps; over Europe the
  colours on the ball match the flat map's (median difference 0).
- **Frame times** (headless Edge, 1366 x 768, 3,000 made-up ships and 1,500
  planes, panning): flat map median 10.0 ms, 99th percentile 10.7 ms; the
  ball at zoom 3.5 median 10.0 ms, 99th 10.7 ms; the whole ball at zoom 1.6
  median 10.0 ms, 99th 10.7 ms (this PC draws at 100 frames a second: the
  ball costs no frame).
- **Frame times with the 100-a-second cap lifted** (after the review's fixes;
  headless Edge with vsync off, the same fleet panning, medians of two
  runs each): at 1366 x 768 flat 1.4 to 1.5 ms (zoom 3.5) and 1.8 ms (zoom
  9), the ball 2.0 to 2.1 ms (3.5), 2.3 ms (9) and 1.1 to 1.2 ms (the whole
  ball at 1.6); at 1920 x 1080 flat 1.5 to 1.6 and 2.0 to 2.1 ms, the ball
  2.4 to 2.6, 2.6 to 2.7 and 1.2 to 1.4 ms. The slowest 1 % stayed at or
  under 4.8 ms. The ball costs about 0.5 to 1 ms a frame at zoom 3.5 to 9,
  and less than the flat map at world zoom.
- **After the review** (the same day): the dots and rings face the viewer
  and are picked right up to the edge of the ball; the globe's weather tiles
  are its own (the flat map's are as before), with a faded cap and a rain
  cap that is see-through unless most of it is wet; the South Pole is one
  ice colour across the 180 degree line in every street look; Shift+Up no
  longer tilts the map. `globe.test.mjs` 10 of 10.
- **The right toolbar** still fits at 1000 x 560 with five looks, the Globe
  button, Maps, both weather maps and the gear: the headings and the
  "later" line sit a little closer below 640 pixels high.

## Day and night

Added 6 December 2026 (round 17d; the owner asked to "show the part of the
globe that lit by sun and where its night", "how google earth does it").
The switch **Day and night** on the right toolbar (under Globe; the key
**D**) shades the side of the world where it is night: a deep blue-black,
a soft twilight band along the line between day and night, and city
lights on the dark side. It is off at first; the choice is remembered (the
setting `daynight`). It works on the flat map, its world copies and the
ball alike. `src/sunlogic.ts` holds everything that is worked out (tested
without a browser), `src/daynight.ts` puts it on the map, and
`engine/lights.py` gives the lights.

### Where the sun is

`subsolar(ms)` gives the point on the earth where the sun stands straight
overhead at a moment, from NOAA's solar formulas (after Meeus): the sun's
declination is that point's latitude, and its longitude is
`(720 - minutes of the day in UTC - equation of time) / 4` degrees, put
into -180 to 180. The sun's height over the horizon at any place is then
`asin(sin lat sin dec + cos lat cos dec cos(lon - sun lon))`, the same for
every place on earth and both sides of the 180 degree line. Air bending
the light near the horizon (about half a degree) is left out: it moves the
line by about 50 km, inside the soft band.

- **The night side:** none at sun height 0 and above, full at -12 degrees
  and below (nautical dusk: the sky is dark), smoothly in between
  (`nightShare`, a smoothstep, so the band has no hard edge on either
  side). This is Google Earth's look: day untouched, a gradual dusk, then
  an even night.
- **The lights:** none until the sun is 2 degrees down, full from 10
  degrees down (`lightsShare`), so they come on through the dusk.

### How it is drawn, and why so

- **The night side is a raster source made in the page.** A MapLibre
  protocol (`addProtocol("daynight", ...)`) answers each tile of
  `daynight://<minute>/{z}/{x}/{y}` with a picture worked out there and
  then (`shadeTile`: the night's colour `[3, 8, 30]` in every pixel, its
  see-through-ness `nightShare` of that pixel's sun height), handed to the
  map as an ImageBitmap. Tiles go up to zoom 4; the map enlarges them
  smoothly beyond. A tile's picture is 256 pixels across for the whole
  world, 128 at zoom 1 and 64 from zoom 2 (`shadePixels`): never more than
  about 1.4 degrees of longitude a pixel against a band 12 degrees wide,
  so nothing is lost and a tile costs a sixteenth of the work.
  - Why tiles: they are drawn by the map exactly as its own, on the flat
    map, on every world copy and on the ball, across the 180 degree line
    (a pixel's place is worked out from its tile, so tiles meet without a
    seam), with the ball's far side hidden and its poles filled by the
    map itself. A single picture of the world (an image source) is not
    repeated on the world copies and squeezes the latitudes on the ball;
    a deck.gl layer is drawn over the map's place names, borders and
    weather colours (its canvas is above the map's), which the night must
    lie under.
  - Why a protocol: the picture never has an address, so nothing is
    fetched and no `blob:` or `data:` URL is made; the page's policy did
    not change.
  - Per look: the night's opacity at full night and the brightest its
    colour may be (`raster-opacity` and `raster-brightness-max`,
    `nightLook`): 0.45 on Light and Terrain, 0.5 on Neon, and 0.6 with the
    colour darkened nearly to black on Operations and Dark (a blue night
    over a dark map looked bluer, not darker).
- **The lights are a GeoJSON circle layer:** one soft warm glow
  (`#ffcf7a`, `circle-blur` 1) per town, its size by the square root of
  its people, its opacity its `lightsShare`; at the whole world only towns
  of 100,000 people and more show, more of the smaller ones closer in.
  Lights that would not glow are left out of the data.
- **Nothing is worked out per frame.** Once a minute (and when the weather
  card's time changes) the tile address names the new minute (`setTiles`:
  the old tiles stay on show until the new ones come), and the lights that
  glow are worked out again (`setData`, only when they change). A map that
  stays still makes no tile.

### Where it lies

From the bottom up, on every look and over a change of look (the layers
are added to every style the map builds, `addToEveryStyle`):

1. the base map (land, water and every road, bridges too; Terrain's
   relief and shading). The street map draws its bridges over the
   borders; every look moves them to just under the first border
   (`bridgesUnderBorders` in `src/styles/street.ts`), so that no road
   stays bright over the night side or the weather colours;
2. `daynight-shade`, the night side;
3. `daynight-lights`, the city lights;
4. `wxmap`, the weather colours (temperature, rain or the radar);
5. the borders and place names (the first `boundaries...` line or symbol
   layer);
6. everything deck.gl draws (on its own canvas over the map's): the wind,
   ships, planes, cameras, news, races, trails and labels.

(AMENDED 7 December 2026: the warnings' outlines of "Natural hazards",
`hazard-areas-fill` and `hazard-areas-line`, lie between 4 and 5, and the
hazards' symbols among what deck.gl draws.)

Our two go directly before `wxmap` when it is there, else before the first
border or place name (`wxBeforeLayer`); the weather maps go before the first
symbol, so whichever comes first, the order is the same.

### The time drawn

- **Now**, from the PC's clock, looked at every minute (on the minute).
- **The weather card's time** while the forecast is on (Temperature,
  Rain's forecast or Wind: `wxForecastOn`) and a later step is chosen: the
  night of that step's hour. The radar alone (its newest picture) keeps now.
  Back to now when "now" is chosen or the maps go off (`shadingTime`).
- **The card's line** "Day and night follows this time"
  (`#wxcard-daynight`) shows whenever a forecast map and Day and night are
  both on; the night follows a later time once one is chosen on the card.
- The switch's tooltip says the time drawn ("Shown for Sun 16:00, now." or
  "..., the weather map's time.").

### The lights' towns (engine)

`GET /api/lights` answers `{"lists": "full" | "fake" | "none", "lights":
[[lon, lat, people], ...]}`: the towns of 20,000 people and more from the
place lists on this PC (GeoNames' towns, `engine/placedb.py`), those
within the same quarter degree merged into one light (their people added,
at the place of the biggest town: a big city's districts are listed as
towns of their own), at most 12,000, the brightest first. Worked out
once (in a thread) and kept in memory. Without the place lists, or with
place lists that hold no GeoNames towns (`tools/get_places.py` can finish
a file without them), there are no lights (`"lists": "none"`) and the
tooltip says so plainly ("No city lights: they come from the free place
lists (Settings, Data)."). When the page could not read the answer (no
answer, or not 200), that is not the same: the tooltip says "City lights
could not be read just now; trying again." and the page asks again at
every turn of the minute while Day and night is on, until it has them. With
`--source fake`, made-up lights over made-up land (`fake_lights`). Any
query is a 404; the page asks once for each start of the page (again
only after a failure).

### Settings and bus

- Setting `daynight` (bool, default false): saved when the switch changes,
  read at start.
- Bus `daynight:set` (ui: the switch, the key D): on or off; net saves it.
- Bus `daynight:shown` (daynight): `{on, ms, follows, lights}`, what is
  drawn now; the switch's tooltip and the weather card follow it.
- `window.__maats.daynight`: `probe()` (what is drawn: the time, the point
  under the sun, the tile address, tiles made and their cost, the lights,
  the layer order), `nightAt(lon, lat)` and `clock(ms | null)` (a test's
  clock).

### Tests

- Window unit tests (`src/sunlogic.test.ts`): the point under the sun at
  the 2026 equinoxes and solstices, at J2000 and at the equation of time's
  turning points; its longitude near 0 at 12:00 UTC; heights at the poles;
  the line between day and night across the 180 degree line; the band's
  softness; tiles' rows and columns, no seam across 180, the small
  pictures against the big; the lights; the time drawn; the tooltip.
- Engine (`tests/engine/test_daynight.py`): the setting (default, saved,
  kept, refused, an old settings file); the lights from a made-up place
  file, merged, kept in memory, capped; none without lists, and none from
  a place file without GeoNames towns; the made-up lights; the route's
  refusals and sign-in.
- Style (`src/styles/terrain.test.ts`): in all five looks no road line,
  bridges included, lies above the point where the night side and the
  weather colours go in.
- Window (`tests/window/daynight.test.mjs`, `--source fake`, a scratch data
  folder, the clock set by the test): the switch, D, remembered over a
  reload, the toolbar fitting at 1366 x 768 and 1000 x 560; the dark side
  where an independent sun formula says the sun is down, measured in
  pixels, and day untouched; the band soft; lights only at night; the
  layer order over a change of look (no road over the night side or the
  weather colours) and the fleet over it all; the 180
  degree line and its world copies; the ball (near side, poles); following
  the weather card's time and back; no tiles while still; the frame times;
  no policy violation, no blob: or data: address made, the lights asked
  for once for each start of the page with it on, and nothing leaving
  this PC; lights that could not be read said plainly and asked for again
  at the next minute. Screenshots to `tests/artifacts/daynight/`.

### Built and tried (6 December 2026)

- **The night where the sun is down:** at the March equinox at noon UTC on
  the Light look, the map's brightness across the band at 5 S, from the
  sun 5.8 degrees up to 16 degrees down, went 1.00, 1.00, 1.00, 0.98, 0.92,
  0.85, 0.78, 0.70, 0.63, 0.58, 0.57, 0.57 of the day's: untouched in day,
  no step anywhere, an even night from -12 degrees. The sun's height there
  was worked out in the test by a formula of its own, not the app's.
- **Tiles:** 35 tiles for a new minute at 1366 x 768, 1.4 ms each on
  average (64 pixels across from zoom 2). Made 256 across at every zoom
  they took 16.8 ms each, about 0.6 s of the page's time every minute and
  a slower pan; hence `shadePixels`. A map that stays still makes none.
- **Frame times** (headless Edge, 1366 x 768, 3,000 made-up ships and 1,500
  planes, Europe at zoom 3.5 in the evening, off and on measured in turn,
  twice each, the better kept): at rest median 6.9 ms without and with
  (99th percentile 7.4 and 7.5 ms); panning median 6.9 ms without and 7.0
  ms with (99th 13.9 and 20.9 ms: now and then one screen refresh more
  while new tiles are made). This PC draws 144 frames a second.
- **The 180 degree line and the ball:** the same night on both sides of
  the line and on the world copies, no seam; on the ball the near side
  shaded where the sun is down, the far side hidden, no ring or seam round
  either pole.
- **The right toolbar** fits at 1920 x 1080, 1366 x 768, 1280 x 720 and
  1000 x 560 (below 820 pixels high the Globe, Day and night and Maps
  buttons put their sign beside their words).
- **Looked at** (`tests/artifacts/daynight/`): on the Light, Terrain and
  Neon looks the night side and its dusk look like Google Earth's; on
  Operations and Dark the night is subtle (the map is dark already) and the
  city lights carry it.

## Sky and spin

Added 8 December 2026 (step 19G; the owner asked for "a Spin switch that
turns the globe slowly", "a starry sky: real bright stars at their true
places in the sky, turning with the Earth" and "the Moon as a plain grey
sphere in the direction it really is right now, worked out on this PC"). The
Sun was added the same day (the owner asked: "add a sun to the globe too.
Use the current scale of the moon to place the sun"). On the ball only: the
flat map is as before. `src/skylogic.ts` and
`src/spinlogic.ts` hold everything that is worked out (tested without a
browser), `src/sky.ts` draws the sky, `src/spin.ts` turns the globe, and
`src/hygstars.ts` is the star list.

### The stars

- **The list:** the 1,446 stars of visual magnitude 4.9 and brighter of the
  HYG Database v4.4 by Astronexus (codeberg.org/astronexus/hyg), the Sun
  left out, with only their J2000 right ascension and declination (degrees,
  to 0.001) and magnitude (to 0.01), brightest first: three numbers a star
  in `src/hygstars.ts` (31 KB), part of the page's own code, so nothing is
  fetched. Made by `tools/make_stars.py` from the catalogue downloaded by
  hand (the app never runs it).
- **Its licence:** CC BY-SA 4.0. That file alone is under it (its header
  says so, and `window/licences/hyg-database.txt` says who made it, where
  it comes from, the licence and its address, and what was changed); the
  rest of the app keeps its own licence. The release's
  THIRD-PARTY-LICENSES.txt carries that notice (`build.mjs`). While the
  ball is drawn, the credits panel's Map group has the line "Stars: HYG
  Database v4.4 by Astronexus. Reduced to the stars of magnitude 4.9 and
  brighter, with position and brightness only.", linked to the source, with
  "Licence: CC BY-SA 4.0" linked to the licence (`starsCreditLine` in
  `creditlogic.ts`). The other bright star lists were not taken: the Yale
  Bright Star Catalogue's terms are unclear (two official pages disagree)
  and ESA's Hipparcos is for non-commercial use only. HYG is itself built
  largely from Hipparcos; the README says so.
- **Their places:** once a page (again after 30 days) each star is brought
  from J2000 to the equinox of the date (`precess`, Meeus eq. 21.2 and
  21.4; left as they were they would be 0.35 degree out in 2026) and made a
  unit vector (`starField`). A star stands straight overhead where its
  right ascension equals the local sidereal time, so over longitude
  right ascension - GMST (`gmst`: IAU 1982, Meeus eq. 12.4). The sky turns
  west over the earth by 360.9856 degrees a day.
- **Drawn:** the view the map draws is turned into the sky frame
  (`skyView`): the point in the middle of the window stands under right
  ascension longitude + GMST; the camera looks straight at the earth's
  centre through it (the map is never tilted), from (radius + distance) /
  radius earth radii, the radius and distance of `horizonOf` ("Globe"), so
  the focal length is (0.5 / tan(fov / 2)) x the map's height. A star
  (a direction, no parallax) lands at middle + focal x (its parts along the
  window's right and up) / its depth (`projectStar`); the bearing turns the
  window's right and up as MapLibre's does. Because the view is turned by
  sidereal time and nothing else, the stars move with the ball when it is
  dragged, turned or spun.
- **Size and brightness by magnitude:** six groups (`STAR_GROUPS`), from a
  disc 2.8 pixels across at full strength (the ten brightest) to a square
  of 1 pixel at 40 %, a cool white. On the lighter spaces round the ball
  (Light 70 %, Neon and Terrain 80 %) they are fainter.

### The Moon

- **Where:** `moonAt` is the Astronomical Almanac's low-precision Moon
  (section D): ecliptic longitude, latitude and parallax from a few terms,
  turned into right ascension and declination of the date, and the distance
  6378.14 km / sin(parallax). Checked against JPL Horizons over 2020 to 2040
  (3,002 times): median 0.09 degree, worst 0.36; the distance within about
  400 km. The point under it (`subLunar`, the card's words) is latitude =
  declination, longitude = right ascension - GMST, east positive, as the
  point under the sun. Time is the PC's clock (as Day and night's), looked
  at every 20 seconds while the sky is drawn.
- **How:** a plain grey sphere in its true direction from the earth's
  centre, but at 2.5 earth radii (`MOON_DISTANCE_RADII`; at its true 60
  radii it would be on the screen only when straight behind the earth) and
  0.1 earth radius across (`MOON_SIZE_RADII`, about 20 pixels of radius at
  world zoom; its true size at that distance would be a dot). Seen from the
  camera at that place (`moonDrawn`: the camera is 5 to 6 earth radii out
  at world zoom, under 2.5 from about zoom 3.5, when a Moon behind the
  camera is not drawn). It is lit from the Sun's side (the Sun's place is
  `sunAt`, see "The Sun" below); the lit part is the half disc towards the
  Sun and the half ellipse of the line between its day and night, as wide
  as the cosine of the angle Sun - Moon - camera. Dark side `#34363b`, lit
  side `#b8b8b3`.
- **Its card:** the pointer on the Moon (or a click or tap on it), where
  the Moon is not behind the ball and the pointer is not on the ball's disc
  (there it is over the earth and what is tracked on it, even where the
  Moon's disc reaches behind the earth's edge; `onBody`), shows the hover
  card: "The Moon", "The
  Moon is overhead at 25.85 S, 164.67 E" (the search box's way of writing
  a position, `positionWords`), its true distance ("Distance 402,500 km",
  to 100 km) and "Drawn much nearer than it is, so that it fits on the
  screen". No place name: the page has no place lookup of its own, and
  the point is most often over the sea. Bus `sky:hover` (`body` "moon"),
  sent again only when the pointer moves or the sky's time moves on, not on
  every frame while the Moon slides under a resting pointer.
- **Pointer only:** the keyboard does not reach the Moon's card (the sky is
  a picture behind the map, `aria-hidden`, with no keyboard stop), and its
  place and distance are not said anywhere else. A known limit.
- Where its direction faces the viewer it lies between the camera and the
  ball and is hidden by the ball (it is drawn under the map, as the stars).

### The Sun

- **Where:** `sunAt` is the point under the sun of Day and night
  (`subsolar`, NOAA's solar calculator after Meeus) turned into the sky:
  right ascension = its longitude + GMST, declination = its latitude (an
  apparent place of the date). Checked against Meeus's example 25.a (1992
  October 13.0 TD, right ascension 198.38083 and declination -7.78507
  degrees): 0.008 degree out. Its distance is Meeus's eq. 25.5 from the same
  mean anomaly and equation of the centre (`subsolar`'s `au`; 1 au =
  149,597,871 km, `AU_KM`).
- **At the Moon's scale:** the Moon is drawn at 2.5 earth radii instead of
  its mean 384,400 km (60.27 earth radii), and 0.1 earth radius across
  instead of its true 1,737.4 km (0.2724). The Sun is brought in and grown by
  the same shares (`skylogic.ts`):
  `SUN_DISTANCE_RADII = MOON_DISTANCE_RADII x (AU_KM / MOON_MEAN_KM)`, about
  973 earth radii, and
  `SUN_SIZE_RADII = MOON_SIZE_RADII x (SUN_RADIUS_KM / MOON_RADIUS_KM)`
  (696,000 km over 1,737.4), about 40 earth radii. Seen from the earth's
  centre the two then look the same size within 3 %, as they truly do (0.27
  and 0.26 degree of radius). From the camera, which is 5 to 6 earth radii
  out at world zoom, the Moon at 2.5 is farther than from the earth's
  centre and the Sun hardly so: on the screen the Sun is about 50 pixels of
  radius at world zoom, the Moon about 20.
- **Why it shows only near the night side:** the camera always looks at the
  earth's centre from straight above the middle of the map, so the sky in
  sight round the ball is the sky behind the earth. The Sun is in sight
  beside the ball only when it is behind the earth and a little off its
  edge: when the middle of the map is on the night side, some 150 to 170
  degrees from the point under the sun (near local midnight at world zoom).
  Then it is beside the ball, or half hidden at its edge. Looking at the day
  side it is behind the camera (`sunDrawn` gives null, as for a depth under
  its size); straight at the night side's middle it is hidden by the ball.
- **How:** a pale yellow-white disc (`#fff4d6`) with a soft glow round it to
  3 of its radii (`SUN_GLOW_RADII`; `rgb(255, 232, 176)`, 34 % at its edge
  fading to nothing, weaker on the lighter spaces: Light 18 %, Neon and
  Terrain 26 %). No rays, no lens flare. The glow is one radial gradient
  made for a Sun of radius 1 and scaled to the Sun's, so it is made again
  only when the look changes. Drawn after the stars and before the Moon
  (which may pass in front of it), cut to the window outside the ball's disc
  (nothing of it is drawn on the disc, where the map's ball would hide it
  anyway). `sunDrawn` shares `moonDrawn`'s perspective (`bodyAt`) and is
  null when it is behind the camera or when neither it nor its glow reaches
  the window.
- **Its card:** the pointer on any part of the Sun that shows beside the
  ball (or a click or tap on it), never on the ball's disc nor on its glow.
  Unlike the Moon, its middle need not be clear of the ball: it is often
  half hidden at the ball's edge, a crescent up to about 50 pixels wide.
  The Moon comes first where it is in front, and the part of a Moon that
  shows at the ball's edge (its middle behind the ball, so it has no card
  itself) still hides the Sun's card (`pointedBody`, tested in
  `skylogic.test.ts`). The card: "The Sun", "The Sun is overhead at 22.69
  S, 177.92 E", its true distance ("Distance 147.4 million km", to 0.1
  million km) and "Drawn much nearer than it is, at the Moon's scale", with
  a sun icon (`i-sun`). Bus `sky:hover` (`body` "sun"). Pointer only, as
  the Moon's.

### Where the sky lies, and when it is drawn

- **One 2D canvas `#sky`, the first child of `#map`:** under the map's
  canvas (whose ball is opaque: whatever lies behind it is hidden, and its
  air glows over the stars at the edge) and under deck.gl's (ships, planes,
  labels, rings), `pointer-events: none`, `aria-hidden`. So nothing of the
  sky is ever drawn over the earth, over what the app tracks, or over a
  panel. Stars inside the ball's disc on the screen (`disc`: focal /
  sqrt(k^2 - 1) for a camera k earth radii out) are not even drawn. The
  space round the ball is still the look's own dark of `styles.css`.
- **Only on the ball, and only where space shows:** on the flat map, at
  zoom 12 and beyond, and wherever the ball's disc covers the whole window
  (from about zoom 4.5 at 1366 x 768), the canvas is hidden
  (`display: none`) and nothing is worked out.
- **With the map's own frames:** drawn on MapLibre's `render` (and on a
  resize or a change of look), only when the view (middle, zoom, bearing,
  size, pixel ratio, look) or the sky's time changed; the sky's time moves
  on every 20 seconds (0.08 degree: under half a pixel at world zoom) while
  it is drawn. A frame projects the 1,446 unit vectors with a few sums each,
  six paths and six fills: nothing is made per star. Then the Sun (a clip,
  two fills) and the Moon, when they are in the window. The canvas is the
  map's size times the pixel ratio.

### Spin

- **The switch:** Settings, Display, under the heading "Globe": "Spin the
  globe slowly" (`#settings-spin`, `role="switch"`, saved at once as the
  setting `globe_spin`, with "Saved" beside it), and under it what it does
  (`#settings-spin-words`: "On the globe: about one turn in four minutes,
  eastward as the earth turns. It stops while you use the map, follow a
  ship or plane, or the window is hidden, and goes on after a few seconds
  of rest.") and, when it is not plain to see, why the globe stays still
  (`#settings-spin-said`, `spinNote`). Off at first. It is not on the right
  toolbar: that is full (see "The right toolbar's steps").
- **How fast, which way:** at world zoom one turn in 240 seconds, 1.5
  degrees of longitude a second; closer in never more than 10 pixels a
  second at the middle of the window (`spinDegreesPerSecond`; the middle
  moves 512 x 2^zoom / 360 pixels a degree at any latitude). Eastward as the
  earth: the ground moves right, the middle of the map comes to lie further
  west (`spunLongitude`). The latitude, zoom and bearing are left alone. A
  step at most every 33 ms (`map.jumpTo` of the middle, about 30 a second:
  0.2 to 0.3 pixel a step).
- **When (`spinState`, the first that holds):** `reduced-motion` (Windows
  asks for less motion: it never turns, said even while switched off),
  `off`, `slow`, `flat` (the flat map, or zoom 12 and beyond), `hidden`
  (the page is hidden, or the engine said the window was minimised:
  `window:minimised`, heeded only while switched on; there is no word when
  it comes back, so the window getting the focus, the page shown again, the
  pointer on the map, or switching Spin on ends it), `following` (a ship or plane is selected: following wins),
  `resting` (the user touched the map less than 5 seconds ago), `turning`.
- **Never fighting the user:** a pointer pressed or moved on the map, the
  wheel, a key on the map or the page (not typing in a panel), and any move
  of the map that is not Spin's own (a drag, a zoom, the arrow keys,
  MapLibre's glide after a drag, a flight from News, Hazards, the search
  box or "Show on map", the camera following something) stop it at once
  and start a rest of 5 seconds (`REST_MS`); it goes on only when the rest
  is over with nothing new. Its own steps are told apart from all others by
  a flag set around its `jumpTo`. A touch while it already rests only moves
  the rest's start on: the one timer pending works out, when it comes, how
  much rest is left (a moving pointer is not a new timer 60 times a second).
- **Too slow a PC:** the first 90 frames while it turns are watched, as the
  wind's are; a median frame over 34 ms stops it for the page's life, and
  the switch says "Stopped: this PC drew the map too slowly while it
  turned. It tries again when the app is opened again."
- **Cost:** switched off it adds nothing: no listener, no timer, no frame.
  While it turns the map is drawn again about 30 times a second (as while a
  ship is followed); `moveend` comes with each step, so the Ports and
  Airports names are placed from the `view` event (4 a second) while it
  turns, and News and Hazards choose which pins and symbols show at most
  once a second (`FOLLOW_CHOOSE_MS`; else they would wait for the map to
  rest, and the part of the world turning into view would have none), as
  while following (`spinning()` in `spin.ts`).
- **The engine hears of the view at most every 15 seconds while it turns**
  (`SPIN_VIEW_INTERVAL_MS` in `net.ts`), and at once (the usual twice a
  second) when it stops. Told twice a second, the planes' feed would plan
  its circles afresh each time: the middle moves 0.75 degree, about 45
  nautical miles, in half a second at world zoom, more than a circle may
  move and keep its times (`SAME_CIRCLE_SHARE`, see "The real feeds"), so
  every circle would be "never asked", the middle one asked again and again
  as fast as adsb.fi allows, the others and the world lists (military,
  emergencies) never. Every 15 seconds, each new flower of seven circles is
  asked in about 8 seconds and the world lists keep their turn.
- `window.__maats.spin()` gives `{state, steps, reducedMotion, slow,
  listening}`.

### Settings and bus

- Setting `globe_spin` (bool, default false; `engine/protocol.py`,
  `engine/config.py`: anything but true or false is refused with 400
  "globe_spin must be true or false", and a hand-edited value keeps the
  default). Only the page reads it.
- Bus `spin:shown` (spin) and `sky:hover` (sky): see "The window's
  internal contract".
- `window.__maats.sky`: `probe()` (drawn or not, the stars drawn, the
  disc's radius, the time and sidereal time, the Moon and the Sun as drawn,
  each `{x, y, r, clear, lat, lon, km}` with the point under it, or null)
  and `clock(ms | null)` (a test's clock).

### Tests

- Window unit tests (`src/skylogic.test.ts`): sidereal time against Meeus's
  examples 12.a and 12.b and J2000 (to 0.0001 degree); the Moon against
  JPL Horizons at five moments and Meeus's example 47.a (within 0.4
  degree), its distance; the point under the Moon on 8 December 2026 at
  00:00 UTC; precession against Meeus's example 21.b (0.0001 degree); the
  star list (1,446 stars, brightest first, every one in the sky); the star
  field's groups; a star straight behind the earth in the middle of the
  window at any bearing; the bearing's direction; the stars turning with
  the earth; the disc against the near-side rule; the Moon beside the ball,
  hidden behind it, its phase, pointing at it (not on the ball's disc where
  it reaches behind the earth's edge), and behind the camera close in; the
  Sun against Meeus's example 25.a (within 0.05 degree) and its distance,
  the point under it, the scale's constants equal to their formulas (about
  973 and 40 earth radii) and the same size as the Moon from the earth's
  centre (within 10 %), beside the ball, hidden by it, not drawn behind the
  camera or off the window (but drawn for its glow alone just off the
  edge), pointing at it (its crescent at the ball's edge too), bigger than
  the Moon from the camera, its card's words; which card the pointer shows
  (the Moon's in front of the Sun, none through the rim of a Moon at the
  ball's edge). `src/spinlogic.test.ts`: the speed at each zoom (never over
  10 pixels a second), eastward, across 180, the states in order, the
  frames watched, the words. `src/creditlogic.test.ts`: the stars' credit
  on the ball only.
- Engine (`tests/engine/test_spin_settings.py`): the setting's default,
  saved and kept, refused, an old or hand-edited settings file.
  `tests/engine/test_adsbfi.py`: a spinning globe's views (one every 15
  seconds, 22.5 degrees apart at world zoom) get every circle of every
  flower asked, and the world lists too.
- Window (`tests/window/sky.test.mjs`, `--source fake`, a scratch data
  folder, the sky's clock set by the test): Spin off at first and listening
  to nothing; switched on it turns eastward at about 1.5 degrees a second,
  remembered over a reload; a drag, the wheel, a key and a flight stop it
  and it goes on after the rest; a click on a plane tracks it and Spin
  waits while it is selected; the minimised word stops it until the window
  has the focus again, and an old minimise from while it was off is not
  heeded; less motion keeps it still and the switch says so; the flat map
  and back; the page hidden and shown again (a stand-in `document.hidden`);
  it turns under a pointer resting on the map; while it turns the engine is
  told of the view once in 15 seconds at the most (the views noted on their
  way out) and at once when it stops, and News and Hazards choose again;
  the stars only on the ball, the earth's disc the same to the pixel with
  and without the sky, nothing on the sky's own canvas inside the disc (but
  the Moon behind the earth), the disc where MapLibre's own projection and
  the ball's pixels put its edge, Sirius where a formula of the test's own
  puts it;
  gone when the ball fills the window; the Moon grey, beside the ball, its
  card's words, gone off it, none behind the ball; the Sun (the view's
  middle on the night side, 20 degrees from straight opposite the Sun)
  clear of the ball where the probe says, pale yellow-white with a glow
  that ends by 3 radii, the earth's disc the same with and without it and
  nothing of it on the sky's canvas there, its card's words (and none on its
  glow or on the ball), weaker on Light, hidden behind the ball, none on the
  day side or on the flat map; the credit; no page
  error, no policy violation, nothing leaving this PC. Screenshots to
  `tests/artifacts/sky/`.

## Natural hazards

The layer "hazards" (off at start, key Z; round W3, 7 December 2026):
earthquakes, wildfires, storms and cyclones, volcanoes, floods and
icebergs around the world, and tornado and flood warnings in the United
States, each with its own symbol on the map and a card in the side panel.
A big new one flashes on the alert banner like serious news. Free, no key,
no sign-up; nobody is asked anything until the layer is switched on.

What it is not: a warning service. The light's tooltip says so ("Not a
warning service: for safety, follow your local authorities."), and nothing
here makes a sound or takes the keyboard.

### The sources (`engine/hazards/`)

One file per service; each is its own status entry (kind `hazards`) with
its own switch in Settings (`hazards_off`). All go through the news's one
polite queue (`engine/news/fetch.py`): https only, redirects only to the
source's own hosts (`hosts`), an answer cut off at a size, one request at a
time across news, markets and hazards. Each is asked only while the layer
is on; switching the layer off and on brings no request forward (the pacing
lives on the source). A failed round waits its period, then twice as long
each time, up to an hour (or what a 429 or 503 asked for, if longer), and
the light says why in plain words. An answer is read record by record: one
record of an unexpected shape (a list where a word should be, a number
that is not one) is left out alone, and the rest of the answer stands.
What a source holds stays in memory only, at most 400 hazards a source and
600 in all. Nothing is written to disk.

| Source (`id`) | Asked | Every | Terms (read on 6 December 2026) | Credit |
|---|---|---|---|---|
| USGS earthquakes (`usgs-quakes`) | `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson` (magnitude 2.5 and up, past day; `If-Modified-Since`) and `.../significant_week.geojson` (the significant ones of the week) | 5 minutes; the week's list 30 minutes | "USGS-authored or produced data and information are considered to be in the U.S. Public Domain"; the credit asked for is "U.S. Geological Survey" (usgs.gov, "Copyrights and Credits") | "USGS"; in the credits panel "Earthquakes: U.S. Geological Survey (public domain). Automatic figures may change. Credit: U.S. Geological Survey." |
| NASA EONET (`nasa-eonet`) | `https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=severeStorms,volcanoes,floods,seaLakeIce` and `...?status=open&category=wildfires&days=14` | 30 minutes | the EONET v3 documentation states no terms of use; NASA's data are open; each event names its own sources (JTWC, NHC, the Smithsonian's volcano programme, InciWeb, the US National Ice Center and others), which the card credits; its rate limit is 60 requests an hour, and this asks 4 | "NASA EONET, from <the event's sources>"; in the credits panel "Wildfires, storms, volcanoes, floods and ice: NASA's Earth Observatory Natural Event Tracker (EONET), with each event's own sources named on its card." |
| US Weather Service warnings (`nws-alerts`) | `https://api.weather.gov/alerts/active?event=Tornado%20Warning,Flash%20Flood%20Warning,Flood%20Warning` (`Accept: application/geo+json`, `If-None-Match`) | 2 minutes | "All of the information presented via the API is intended to be open data, free to use for any purpose"; "A User Agent is required to identify your application" (weather.gov, "API Web Service") | "US National Weather Service"; in the credits panel "Tornado and flood warnings in the United States: the National Weather Service (api.weather.gov), open data, free to use for any purpose." |

The User-Agent is the engine's plain one, `MAATS/<version> (desktop
tracker)`, except for the Weather Service, which requires one that
identifies the application: it gets `MAATS/<version> (<PROJECT_URL>)`, the
project's public address, as Open Waters does (see "The real feeds"). Never
a personal address. Answers are cut off at 2 MB (USGS), 4 MB (EONET) and
6 MB (the Weather Service).

**GDACS is not a source.** Its robots file asks programs to stay away, so
this layer never asks it anything, and a link to GDACS in an EONET event is
never opened (it is not on the list of pages a card may open). The News
layer's own GDACS source is a separate matter, off by default (see "News").

**USGS.** Every feature of type "earthquake" with a point; other types
(quarry blasts, explosions) are left out. The day's list and the week's
significant ones are joined by the USGS id. Facts: the magnitude with its
type, the depth, PAGER's damage estimate when there is one, and USGS's
tsunami mark (the fact "Tsunami mark: Set: a large earthquake at sea. It
does not say that a tsunami happened"), which does not raise the severity:
USGS says it "does not indicate if a tsunami actually did or will exist". The page the card opens
is the event's own page on `earthquake.usgs.gov`.

**EONET.** Asked on 6 December 2026, every open event of the five kinds at
once was 5 MB, nearly all of it 7,000 wildfires the fire services never
closed; so the wildfires are asked apart, for the past 14 days only. Left
out: prescribed burns ("Prescribed Fire", "RX"), a wildfire not seen for 14
days, an iceberg not seen for a year. The symbol stands at the event's
latest point; a storm also gets its last 40 points as a track. The page the
card opens is the event's first source page on a host on the engine's
short list (`LINK_HOSTS`: the agencies EONET names, such as the Hurricane
Center, InciWeb and the Smithsonian's volcano programme), or none.

**The Weather Service.** Only Tornado Warnings, Flash Flood Warnings and
Flood Warnings, each with its polygon (a warning without one is left out).
Decided, and why:

- **Severe Thunderstorm Warnings are not asked.** On a spring afternoon
  there can be hundreds; they would bury the tornadoes and floods the
  layer is for. A tornado that a thunderstorm warning mentions is not a
  Tornado Warning; the Weather Service issues one when there is one.
- **Watches are not asked.** Asked once, the tornado watches came with no
  polygon (they name counties), and a watch is not a warning.
- Only `status` "Actual" (never "Test" or "Exercise"); a "Cancel" message
  is left out.
- A warning keeps one id through its updates: the office, kind and number
  of its VTEC code with the year it was sent (`h:nws-alerts:KBMX-TO-W-0052-2026`).
- It leaves the map at its `ends`, or its `expires` when it has no end,
  even before the next answer (the store looks at the clock every 30
  seconds).
- Polygons are thinned to at most 300 points a ring, 8 rings and 1,200
  points a warning. The symbol stands in the middle of the ring with the
  most points.
- The page the card opens is the Weather Service's forecast page for that
  point (`https://forecast.weather.gov/MapClick.php?lat=..&lon=..`).

### Severity and alerts

Every hazard has a severity, 1 (minor, yellow), 2 (serious, orange) or 3
(severe, red): the news symbols' three colours. Thresholds:

| Kind | 3, severe | 2, serious | 1, minor | Flashes as an alert |
|---|---|---|---|---|
| Earthquake (USGS) | magnitude 7.0 or more, or a PAGER estimate of orange or red | magnitude 6.0 or more, or PAGER yellow | the rest (2.5 and up) | severity 2 or 3 |
| Storm or cyclone (EONET) | 96 knots or more (category 3 and up) | 64 knots or more (hurricane strength) | the rest | severity 2 or 3 |
| Wildfire (EONET) | 100,000 acres or more | 10,000 acres or more | the rest, or no size | never |
| Volcano, flood (EONET) | | always | | never |
| Ice (EONET) | | | always | never |
| Tornado Warning (Weather Service) | always | | | always |
| Flash Flood Warning (Weather Service) | a "catastrophic" damage threat (a flash flood emergency) | otherwise | | only a flash flood emergency |
| Flood Warning (Weather Service) | | | always | never |

How an alert comes (`engine/hazards/store.py`): a source's first answer
after the layer comes on (or after the source is switched on again) only
fills the map, and so does what it still holds from before when it is not
due to be asked again yet (but not when the source is failing and that
answer is more than one period old: then its next real answer is the one
that only fills). After that, a hazard marked `alert` that the
store has not alerted about before is listed as an alert if its own time
is at most 6 hours old; the list keeps each alert for 10 minutes (at most
50). The ids alerted about are kept for 7 days (at most 5,000) across the
layer going off and on, so nothing flashes twice. The page then treats
them as it treats news alerts ("Alerts"): once each, through
`alertlogic.ts`, with the bell and the setting `news_alerts` ("Flash a
banner when serious news arrives") switching them off too. A hazard's alert
has the Hazards sign on the banner, opens the hazard's card (and the map
eases there) instead of the News tab, and is not counted on the News tab.
Only while the Hazards layer is on, and only for a hazard that passes the
hazard filter (AMENDED 7 December 2026, see "Hazard filters").

### The HAZARD

```
HAZARD = {"id": "h:usgs-quakes:us7000abcd", "kind": "earthquake", "source_id": "usgs-quakes",
          "title": "M 6.1 earthquake", "severity": 2, "lat": 38.1, "lon": 142.9,
          "time": 1796173583.4, "until": null, "place": "48 km SSW of Somewhere",
          "facts": [["Magnitude", "6.1 (mww)"], ["Depth", "24 km"]],
          "site": "earthquake.usgs.gov", "credit": "USGS", "credit_link": "https://earthquake.usgs.gov/",
          "area": null, "track": null, "alert": true}
HALERT = [id, severity, kind, "title: place", credit, time, seen, lat, lon]
```

- `id` is `h:<source id>:<the source's own id>` (`^h:[a-z0-9-]{1,24}:[A-Za-z0-9._-]{1,64}$`).
- `kind` is one of `earthquake`, `tornado`, `flood`, `storm`, `wildfire`,
  `volcano`, `ice`.
- `time` is when it happened (an earthquake), was last reported (an EONET
  event) or was issued (a warning); `until` when a warning ends, or null.
- `facts` are at most 8 `[label, value]` lines of plain text (a value at
  most 160 characters); `title` at most 80, `place` at most 120.
- `site` is only the host of the page the card opens; the address itself
  stays in the engine (`POST /api/open {"hazard": id}`). An address from a
  feed is kept only when it is a plain https address on that source's list
  of hosts: no backslash, no name or password before the host, no port (a
  browser could read the host of such an address otherwise than the check
  does). What is kept is built again from the parts the check read, and it
  is checked again, against its `site`, before it is opened.
- `area` is a warning's outline: rings of `[lon, lat]`, whose longitudes
  run on past 180 (179, 181) when it crosses the 180 degree line; `track` a
  storm's last points, the same way. Both null otherwise.
- Every text is plain (markup and control characters taken out); every
  number is checked for being finite and in range. The page checks it all
  again (`cleanHazard` in `src/hazardlogic.ts`). A longitude given up to a
  whole turn past the 180 degree line (190, -200) is written back within it
  (-170, 160); one further out leaves the point out.

### Routes, message, status, settings

| Route | Meaning |
|---|---|
| `GET /api/hazards` | `{"on": bool, "rev": n, "hazards": [HAZARD, ...], "alerts": [HALERT, ...]}`, the gravest and newest first; `{"on": false, "rev": 0, "hazards": [], "alerts": []}` while the layer is off |
| `POST /api/open` with `{"hazard": "<id>"}` | the ENGINE opens that hazard's page (the address it read from the feed and checked) in the PC's browser; 204; 404 while the layer is off, for an id it does not hold or one without a page. With `--source fake` it notes the address and opens nothing |
| `POST /api/test/hazards` | `--source fake` only (404 otherwise): `{"arrive": true}` makes one strong made-up earthquake arrive now (an alert); 409 while the layer is off or before the made-up hazards are in; 400 for any other body |

The websocket message, at most every 5 seconds (`HAZARDS_PUSH_SECONDS`)
when the list changes, at once when the layer is switched, and after
"status" to a window that connects while it is on:

```
{"t": "hazards", "rev": n, "hazards": [HAZARD, ...], "alerts": [HALERT, ...]}
```

With the layer off it is `{"t": "hazards", "rev": 0, "hazards": [],
"alerts": []}`.

Status entries: one per source, `kind: "hazards"`, with the usual `state`,
`detail`, `count` and `age`, and `enabled` (false when switched off in
Settings). The bottom strip shows them as ONE light, "Hazards", like the
news's: "16 from 3 of 3 sources" and the names in its tooltip. With an
eighth light the strip ran out of room beside the three credits that never
give way (1000 to 1600 pixels wide, with cameras and the weather on), so
the lights' fitting (`fitLights` in `src/ui/bottomstrip.ts`) has a fifth
step: after the short names, the lights of what is switched off go (the
toolbar says it is off).

Settings (both in `engine/config.py` and `engine/protocol.py`):

- `hazards_on`: true or false, default false. The Hazards layer was on when
  last switched: the page switches it on again when it starts (the page's
  `layers:set` saves it); if the link to the engine is down just then, as
  soon as it is back up. The only layer that is remembered; it was asked
  for ("default off, and remembered"). (Since 7 December 2026 Ports and
  Airports are remembered the same way, `ports_on` and `airports_on`: see
  "Ports and airports on the map".)
- `hazards_off`: the ids of the sources switched off, default `[]`. A list
  naming an unknown id, or one id twice, is refused (400); in a hand-edited
  settings.json such a list is ignored whole. A change takes effect at
  once, layer on or off; a source switched on again fills the map first.
- `hazard_filter`: which hazards the map shows and flashes, default `{}`;
  `{"kinds_off": [...], "min_severity": 1 | 2 | 3}`, checked by
  `hazard_filter_problem` (added 7 December 2026, see "Hazard filters").

### `--source fake` and `--source none`

`--source fake` has one source, `fake-hazards` ("Test hazards", credited
"Made-up hazards"), with 16 made-up hazards of every kind, the same at
every start (counted from the moment the layer first comes on): among them
a severe earthquake off Honshu, a typhoon whose track crosses the 180
degree line, an earthquake at 179.9 E, a volcano at 179.4 W and an iceberg
at 179.5 E, a tornado warning over Birmingham, Alabama, a flash flood
warning over Houston and a flood warning in the Aleutians whose outline
spans the 180 degree line. Their pages are under `https://hazards.example/`,
and are never opened. `POST /api/test/hazards {"arrive": true}` brings a
new one (see above). `--source none` has no source: the layer can be
switched on and shows nothing, and Settings says "No hazard sources are
running".

### The window

- **The switch.** The eighth switch of the left toolbar, under Races:
  "Hazards", a warning triangle, key **Z** (H, the first letter, is the
  temperature map's), tip "Show or hide
  natural hazards: earthquakes, storms, fires, volcanoes, floods, ice, US
  tornado and flood warnings". Its value is the count, or "loading"; while
  a hazard filter is set, "12 of 16" (AMENDED 7 December 2026, see "Hazard
  filters", which also put a compact Filter button under it). The
  left toolbar's switches sit side by side with their names when the
  toolbar itself is too low for them one above the other (its own height
  chooses, the markets ribbon and the size of the lettering included: see
  "Hazard filters"), so all ten (Ports and Airports came after it) and the
  "1 more later" line fit from 560 pixels high up, at every width.
- **The symbols** (`src/hazards.ts`, `src/hazardglyphs.ts`): a diamond plate
  in the severity's colour with a dark rim, and on it, in the news symbols'
  dark ink, the glyph of the kind: the news symbols' own earthquake, storm,
  flood, wildfire and volcano, and two drawn for the hazards, a tornado
  (a funnel) and ice (an iceberg at the water line). Painted once into an
  atlas of their own. The least severe are drawn first, so the worst lie on
  top. A storm's track is a thin line in its colour with a dark edge.
- **What shows at which zoom**: the news pins' rule ("News on the map", 1,
  `choosePins`): far out, a symbol too near one already kept is thinned, the
  most severe and newest kept first; close in, every one. The hazard on its
  card, the one just shown and those on the alert banner always show.
- **Warnings' outlines** are a MapLibre GeoJSON source `hazard-areas` with
  two layers, `hazard-areas-fill` (the severity's colour at 0.16 opacity) and
  `hazard-areas-line` (thin, 1 to 1.6 pixels), added to every style the map
  builds (`addToEveryStyle`).
- **The hover card** names it, its kind and severity ("Tornado warning,
  severe"), the place, and when it happened or was last reported
  ("Happened: 2 h ago"), or for a warning in force when it ends ("Until:
  Ends in 25 min (14:30)").
- **The card** (`src/ui/hazardpanel.ts`, the details panel's form
  `hazard`): the sign, the title, the kind and severity, the place, then
  the facts: how serious, the time in the PC's own time zone ("Happened",
  "Last reported" or "Issued"), "Ends in 25 min (14:30)" for a warning, and
  the source's facts, as plain words (a fact that looks like a web address
  is never made a link); who it comes from ("Source: USGS", linked to the
  service); **Show on map** (the map lets go of what it follows, flies there
  and marks the spot for six seconds, as the news's "Show on map" does) and
  **Open on <site>**, which the engine opens. A hazard takes the panel from
  a camera or a race, and gives it up to them; Esc closes it; it closes
  when its hazard leaves the list or the layer goes off.
- **Across the 180 degree line**: the flat map draws its world copies, and
  deck.gl draws the symbols on each; tracks and outlines run on past 180
  (the engine unwraps them), so a typhoon's track and the Aleutian outline
  are unbroken.
- **On the globe**: symbols and tracks behind the ball are neither drawn nor
  picked (`FAR_SIDE`, `billboard`), as the news circles; the outlines lie
  on the ball as MapLibre draws them.
- **Settings**, tab **Hazards** (after News): the folded hazard filters
  (`#hazard-filters-open`, `#hazard-filters`; see "Hazard filters"), what
  flashes as an alert, then one row and switch per source
  (`#settings-hazards-list`; its light says "16 held"), whether the layer
  is on or off.
- **Credits**: a group "Hazards" (after Races) with each source in use and
  its `credit_detail`.

**Where it lies** (decided): from the bottom up,

1. the base map;
2. Day and night's night side and lights;
3. the weather colours (`wxmap`);
4. `hazard-areas-fill`, then `hazard-areas-line`: over the weather colours
   and the night side, so that a warning is never hidden by them;
5. the borders and place names (the outlines go before the first symbol
   layer or `boundaries` line, `hazardAreasBefore` in `src/wxlogic.ts`; the
   weather colours now go before the outlines when they are there,
   `wxBeforeLayer`);
6. deck.gl's canvas: the wind, the outline of a chosen race's track, the
   race markers, then the hazards (tracks, symbols), then the news, the
   groups of hazards and news, the cameras and the place on show, then the ships and planes. The ring of the hazard
   on its card and the "Show on map" mark are drawn above the ships.

### Hazards and news close together: groups

Added 8 December 2026. The owner asked: "when hazards or news overlap like
in the screenshot, make a group, same as cameras" (the screenshot: an
earthquake's yellow diamond on top of another marker by the Caribbean).
An earthquake and the news of it often lie on the same spot, and then
neither could be pointed at.

- **What takes part**: the hazards' symbols, the news circles and the
  sinking markers, together in one kind of group (cameras keep their own,
  "Cameras close together: groups"; ships, planes and places are never
  grouped). Only what the layers really show: each layer hands over its
  markers after its own filter, topics and zoom rule (`hazards.ts`,
  `news.ts`), so a hazard filtered out or a news topic switched off is in
  no group. On the globe only what lies on the side of the ball facing the
  viewer takes part.
- **Which** (`markergrouplogic.ts`, `groupMarkers`, on the cameras'
  `gatherNear` in `camgrouplogic.ts`): markers closer than 24 px (times the
  interface scale) on screen share a group, measured as the cameras'
  (the map's own pixels at the zoom, the world 512 px wide at zoom 0,
  across the 180 degree line too; on the globe, on the screen). They are
  taken best first: the most severe, then a hazard before a sinking marker
  before a news circle, then the layer's own order (the newest first);
  each joins the nearest group whose first marker lies within 24 px, else
  it starts one. The group is drawn at its first marker, so no two markers
  drawn lie closer than 24 px. A marker alone is drawn and behaves exactly
  as before.
- **When**: worked out again only when a layer's list changes (new items,
  a filter, an item read) or the map comes to rest at another zoom (on the
  globe, after every turn of the ball, since turning it moves everything on
  the screen), or the interface scale changes; never per frame. At rest
  means not moved for 150 ms, as the news and the hazards judge it. The
  camera following a ship and Spin move the map by small jumps, each a
  whole move of its own many times a second, so the map never rests: then
  the groups are worked out at most once a second. While a zoom is under
  way the groups of the last rest stay. A list counts as changed when a
  layer has made its markers anew (an item more or another in a circle, a
  title put right, an item read): nothing of the old groups is kept.
- **Drawn** (`markergroups.ts`, an underlay of the fleet like the cameras,
  after the news and before the cameras): the first marker's own sign, a
  hazard's diamond, a news circle or a sinking marker, in its severity's
  colour (a news circle at full strength while any circle in the group is
  unread), and at its upper right the cameras' badge: a dark disc, a light
  rim and the number of items in the group in white ("99+" beyond 99). The
  members are not drawn on their own. A group holding an unread news
  circle or sinking marker carries its ring, as that marker alone does
  (`newsRingLayer`, `sinkRingLayer` in `news.ts`): the sinking marker's if
  there is an unread one, else the ring of its most serious unread circle,
  in that circle's colour; pulsing, or standing still for those who asked
  for less motion. Where the group holds the hazard or news item open in
  the panel, a white ring is drawn round it above the ships and planes, and
  its button in the ring menu is marked; with a hazard's card and a news
  item open at once, each in another group, both groups get the ring.
- **The ring menu** (`ui/markergroups.ts`; `ui/ringmenu.ts` is the ring
  itself, shared with the cameras): everything the cameras' ring does, in
  the same look: it opens on the pointer resting 140 ms on the group (no
  hover card), a click, or Enter or Space on its keyboard stop
  (`#marker-group-keys`, after the cameras' stops in Tab order); up to 8
  buttons, else 7 and "+N more"; the same places to stand, ways to move
  round it and ways to close (Esc, at the cameras' place in the Esc order;
  a press elsewhere, a map move, the pointer away for 300 ms). Only one ring
  is open at a time: a camera ring opening closes this one, and back. Each
  button shows the marker's sign in its severity's colour, with the number
  of items where a news circle holds several; beside it the title,
  shortened as the cameras' names are. Its tooltip and screen-reader name
  is the title, what it is ("Earthquake, severe", "Hurricane. Official
  alert, warning", "Sinking ship"), the place and the number of items. The
  ring says what it holds: "5 hazards and news items close together:
  choose one", "3 news items ...", "2 hazards ..."; "+N more" counts the
  items of the markers in its list ("9 more news items here" for three
  circles of three). Every title comes from a feed and is put on the page
  as plain text.
- **Picking** does what a click on that marker alone does: a hazard's card
  (`hazard:select`), a news item with the others of its circle
  (`news:select`, from `"map"`), and closes the ring. A ship or plane over a
  group still wins the pointer.
- **Cost**: gathering 850 markers takes a few milliseconds, once per rest
  or change (about once a second while the globe is turned by small
  jumps); drawing adds a few small layers whose data change only when the
  groups do.
- **Bus events**: `marker:groups` and `marker:group` (see "The window's
  internal contract"). **For tests**: `window.__maats.markerGroups.groups()`
  (each with the `ring` its marker carries: `"news"`, `"sinking"` or
  null), `groupingMs()` and `groupingCount()` (how many times the markers
  have been gathered); `hazards.spots()`, `news.spots()` and
  `news.sinkings()` give each marker's `group`.
- **Files**: `src/markergrouplogic.ts` and its test (new), `src/markergroups.ts`
  (new), `src/ui/ringmenu.ts` (new: the ring of `ui/camgroups.ts`, now
  shared), `src/ui/markergroups.ts` (new); changed: `camgrouplogic.ts`
  (`gatherNear`, the badge's figures), `cameras.ts`, `hazards.ts`,
  `news.ts`, `newslogic.ts` (`spotsKey` counts a title put right),
  `main.ts`, `bus.ts`, `ui/camgroups.ts`, `ui/index.ts`,
  `ui/shortcuts.ts`, `index.html`, `styles.css`.
- **Tests**: `src/markergrouplogic.test.ts` and `src/camgrouplogic.test.ts`
  (which markers join, their order, the words, the cost);
  `tests/window/markergroups.test.mjs`: made-up hazards and news handed to
  the page by a stand-in for the engine's messages, an earthquake and its
  news on one spot made one group, the rings of the unread, the ring menu
  and its order and words, picking, a hazard and a news item open in two
  groups, a circle's items and a title put right by the feed, the filters
  and topics, "+N more", the keyboard, zooming in, the globe (a group
  behind the ball, while it turns, is never picked), a camera group beside
  one (one ring at a time), and the frame times, on the globe turned by
  small jumps too (the groups gathered about once a second).
  Its screenshots go to `tests/artifacts/markergroups/`.

### Bus events

| Event | Sent by | Meaning |
|---|---|---|
| `hazards` | net | `{rev, hazards, alerts}`: the body of the latest `hazards` message (or the answer of `/api/hazards`), already checked (`cleanHazards`, `cleanHazardAlerts`); `rev` 0 and empty while the layer is off (net sends that itself the moment the layer goes off) |
| `hazard:hover` | hazards | `{id, x, y} | null`: pointer over a symbol |
| `hazard:select` | hazards, ui (alerts) | `{id, from: "map" | "alert"} | null`: show that hazard's card; from an alert the map also flies there. It never touches `fleet:select`; it closes `camera:select` and `race:select` (and is closed by them) |
| `hazard:locate` | ui (the card) | `{id}`: Show on map |
| `hazard-filter:set` | ui (hazardfilters) | `{kindsOff, minSeverity}`: the hazard filter in force (see "Hazard filters") |

For tests the page has `window.__maats.hazards`: `hazards()`, `spots()`
(each symbol shown, with where it is on the page and `group`: the key of
the group it is gathered in, or null where it stands alone), `detail()` (the zoom
rule's figures), `areas()` (a promise: what the map itself holds of the
outlines, its source, its two layers and the features the source gives
back, and where they lie among the map's layers), `tracks()`, `marked()`
and `atlasDraws()`.

### Files

| Part | Files |
|---|---|
| Engine | `engine/hazards/` (`__init__.py`, `base.py`, `store.py`, `usgs.py`, `eonet.py`, `nws.py`, `fake.py`); `engine/app.py` (routes, message, layer, settings, open); `engine/protocol.py` (layer, settings, `HAZARDS_PUSH_SECONDS`); `engine/config.py` (`hazards_on`, `hazards_off`) |
| Window | `src/hazards.ts` (the map), `src/hazardglyphs.ts` (the symbols), `src/hazardlogic.ts` (checking, words, the zoom rule, tested without a browser in `src/hazardlogic.test.ts`), `src/ui/hazardpanel.ts` (the card); changed: `protocol.ts`, `api.ts`, `bus.ts`, `net.ts`, `main.ts`, `wxlogic.ts`, `newsglyphs.ts`, `alertlogic.ts`, `creditlogic.ts`, `settingslogic.ts`, `tourlogic.ts`, `ui/alerts.ts`, `ui/bottomstrip.ts`, `ui/details.ts`, `ui/hovercard.ts`, `ui/index.ts`, `ui/kit.ts` (`fillPairs` with `plainText`), `ui/layers.ts`, `ui/newstabs.ts`, `ui/settings.ts`, `ui/shortcuts.ts`, `index.html`, `styles.css`; the filters: see "Hazard filters", "Files" |
| Tests | `tests/engine/test_hazards.py` (each feed against stand-in answers: what is read, left out and bounded; one odd record left out alone; a link kept only when plain; the intervals, back-off and size limits against a stand-in server on 127.0.0.1; alerts once and never from a first answer, nor from what a source held; the 180 degree line; the routes, message, settings and the made-up hazards); `tests/window/hazards.test.mjs` |

### Tests

`hazards.test.mjs` runs against the engine with `--source fake` in a
scratch data folder of its own (a copy of the test map pack, deleted
afterwards): the eighth switch, Z, nothing asked while off and the toolbar
at four sizes from 1000 by 560; on and off remembered over a new start of
the page; every kind held; each symbol drawn where the map puts it
(picked) in its severity's colour (its pixels); the zoom rule far out and
close in; the outlines under the names and borders and over the rain map,
filled and outlined; the hover card, the card, the source's page and Show
on map; the 180 degree line (symbols, the typhoon's track by its pixels,
the Aleutian outline on both sides); the globe (nothing picked through the
ball); an alert flashing once, opening its card, and never with the alerts
switched off, nor again after the layer goes off and on (even when a
message lists it again); a fact like a web address shown as words; a source's switch in Settings; the frame times with the
made-up fleet, Hazards off and on, at rest and panning (at most 2 ms more);
no page-policy violation, nothing leaving the PC, no error. Only listened
to, never staged. Its screenshots go to `tests/artifacts/hazards/`.

### Built and tried (7 December 2026, round W3)

Each service was asked once or twice on 6 December 2026, with the
User-Agents above, to see the formats and read the terms (the figures are
in each file's top comment): USGS 44 earthquakes in 31.5 kB; EONET 2
storms, 32 volcanoes, 34 ice areas and no flood in 122 kB, the wildfires
apart; the Weather Service 41 warnings in 321 kB, every one with its
polygon.

## Hazard filters

The owner asked (7 December 2026): "add filters for hazards". Decided by
the lead (the owner's standing "go with your recommendations") and built the
same day: a tick box per kind, how serious a hazard must be, remembered
between starts. Everything "Natural hazards" says holds unless this section
says otherwise; where the two disagree (the Hazards switch's value, what
flashes, the Settings tab, bus events, element ids), this section is right.

### What can be chosen

- **Kind**: one tick box per kind the app knows (`HAZARD_KINDS`, the seven of
  `engine/hazards/base.py`, `KINDS`), in that order: Earthquakes, Tornado
  warnings, Floods and flood warnings, Storms, Wildfires, Volcanoes, Icebergs
  and sea ice. EONET's floods and the Weather Service's Flood and Flash Flood
  Warnings are one kind, `flood`, so they share a box ("Floods and flood
  warnings"); there is no separate "flood warning" kind to tick. Each box
  shows the kind's sign (the map's glyph on a plain grey plate: the box is
  about the kind, not a severity) and how many hazards of that kind are held,
  whatever the filter says (greyed at 0, so a choice can be made before one
  comes). "All" and "None" beside them. All are ticked at first.
- **How serious**: "All" (severity 1 and up, the default), "Serious and up"
  (2 and up) or "Severe only" (3).
- **The rule**: a hazard passes when its kind is ticked AND its severity is
  at least the one chosen (`passes` in `src/hazardfilterlogic.ts`).
- **Not built: an earthquake's least magnitude.** The HAZARD carries the
  magnitude only as words, in its title ("M 7.2 earthquake") and its facts
  (`["Magnitude", "7.2 (mww)"]`), never as a number. Reading it back out of
  the words would lean on the feeds' wording, so it was left out (decided).
  To add it later, the engine would send the magnitude as a number of its
  own in the HAZARD.

### Where, and why (decided)

A folded "Filters" block at the top of Settings > Hazards, the news topics'
pattern ("News on the map", 2), reached from a compact **Filter** button
straight under the Hazards switch, as the ships' and planes' Filter buttons
stand under theirs. Not a third side of the Filter panel (`#ship-filter`),
because that panel does not take one cleanly:

1. every choice there is an only-or-except list of values counted by the
   fleet store (`ship-filter:counts`), with a find box, a coverage line and,
   for types, a tree; "How serious" is one choice of three, not a list;
2. its counts, its "Filtered: N of M" line over the map, its Clear and its
   F key are made for what `fleet.ts` holds; the hazards are held by
   `hazards.ts`;
3. seven boxes and three choices fit in a few lines: tabs and a panel of
   their own would be heavier than what they hold.

The Settings sheet is not modal and stands over the right of the map only:
the map stays in sight and follows every tick at once.

### What a filter does

- **In the window, never per frame.** The hazards that pass are picked out
  (`filterHazards`, in `Hazards.applyFilter` in `src/hazards.ts`) when a
  `hazards` message arrives, when the filter changes and when the card opens
  or closes; the zoom rule, the symbols, the tracks and the outlines then
  work on those only. The engine keeps polling, holding and sending every
  hazard as before. The per-source switches (`hazards_off`) stay as they
  are, apart from the filter: they decide what is fetched at all, the filter
  what is shown.
- **A hazard that does not pass** has no symbol, no track and no outline
  (the outlines' source is given only those that pass; with none, the source
  and its two layers leave the map), cannot be pointed at or clicked (it is
  not in the data of the layers that are picked), is not counted on the
  Hazards switch, and does not flash.
- **The hazard open on its card stays**, drawn whatever the filter (and the
  zoom) says, as the news item open stays ("News on the map", 2). It is
  judged again when the card closes. It is not counted on the switch.
- **Alerts** (`src/ui/alerts.ts`): an alert of the engine flashes only when
  its hazard passes the filter in force when it arrives. It is remembered as
  seen all the same, so a hazard left out never flashes later, when the
  filter lets it in. An alert on the banner whose hazard a change of the
  filter leaves out goes from the banner. The news's alerts are not touched.
  The banner keeps each hazard alert's kind and severity while the engine
  lists it or the banner shows it (`nextHazardFacts`) and judges by them
  with `alertPasses`, both in `src/hazardfilterlogic.ts` and tested there:
  it has no rule of its own.
- **The Hazards switch** says "12 of 16" (those that pass, of those held)
  while a filter is set, and carries `data-filtered="true"` (on or off);
  without a filter it says the count, as before. The Filter button under it
  carries `data-active="true"` and says "Filter on".
- **Unchanged**: the bottom strip's Hazards light ("16 from 1 of 1 source")
  counts what the sources sent; in Settings each source's row now says "16
  held" (it said "16 on the map", which a filter can make untrue); the
  credits; the engine's alerts and routes.

### The setting `hazard_filter`

One more key of `settings` (`GET /api/state`, `PUT /api/settings`), default
`{}` (no filter), saved in `settings.json`, remembered between starts:

```
hazard_filter = {"kinds_off": ["wildfire", "ice"], "min_severity": 2}
```

- Both keys are optional; a key left out filters nothing. `kinds_off` lists
  the kinds the user UNticked, so a kind added in a later version is shown.
  `min_severity` is 1, 2 or 3.
- **Checked in the engine** (`hazard_filter_problem(value)` in
  `engine/protocol.py`, called from `config.py`): an object with no keys
  but `kinds_off` and `min_severity`; `kinds_off` a list of at most seven
  entries, each one of the kinds, none twice; `min_severity` a whole number
  1 to 3 (never true or false, never 2.0). `PUT /api/settings` answers 400
  with the reason (starting `hazard_filter`) for anything else and changes
  nothing; a `hazard_filter` in `settings.json` that fails is ignored at
  start (no filter), as for every other key. A `PUT` replaces it whole. The
  engine filters nothing with it.
- **What the window writes**: only what filters (`settingOf`): `{}` with
  every kind ticked and "All"; the kinds in their own order. It checks what
  it reads again (`cleanHazardFilter`): anything malformed is no filter.
- **Saving**, as `ship_filter` and `news_topics_off`: `settings:set` 500 ms
  after the last change (the map follows every change at once), and at once
  on `pagehide` with `api.saveSettingsOnLeave` when a save is waiting. A
  state that brings another value (another window) is taken in, unless a
  change of this one is waiting or was made in the last 3 seconds.

### The window

- **The Filter button.** `button#hazard-filter-open.filter-open` in
  `#toolbar-left`, straight under the Hazards switch, the ships' compact
  row: the icon `#i-filter` and `#hazard-filter-open-text`, "Filter" or
  "Filter on"; `data-active`; `aria-controls="hazard-filters"`; tip "Choose
  which hazards to show: kind and how serious". While Hazards is off it is
  `disabled`, tip "Switch on Hazards to filter them". A press opens Settings
  on its Hazards tab with the block unfolded and in view; pressed with the
  keyboard, the keyboard goes to the first tick box. It has no key of its
  own. The left toolbar's steps are now chosen by its own height, not the
  window's (it was a window of 740 pixels high or less): `#toolbar-left`
  is a size container (`container: toolbar-left / size`; its width is the
  grid's `--bar` column and its height the map's row, so neither comes from
  what is in it). No rule for the left toolbar goes by the window's height
  (the Filter rows' own step at 640 pixels went too; the container steps
  make them lower). With the ten switches (Ports and Airports, 7 December
  2026; measured again for them), the three Filter rows and "1 more later":
  `@container toolbar-left (max-height: 62.75rem)` puts each switch's sign
  beside its name, the value under both, where the inside of the toolbar
  is 62.75rem high or less (one above the other they measure 62.3rem; with
  eight switches it was 51.5rem and the step 52rem); a second step,
  `(max-height: 38.6rem)` (side by side they measure 38.1rem), makes every
  row a little lower (32.1rem); a third, `(max-height: 32.6rem)`, gives
  smaller signs and lettering and the lowest rows (24.6rem), for the
  lowest toolbar there is: 560 pixels high, 2960 wide or more (where the
  lettering stops growing), with the ribbon on, 25.1rem inside. The rem is
  the page's, which grows with the window's width, and the markets
  ribbon's line comes off the toolbar's height, so both count: side by
  side from 890 pixels high down at 1366 wide without the ribbon, 918 with
  it, 985 and 1015 at 1920; the lower rows from 576 down at 1366 without
  the ribbon, 603 with it, 637 and 668 at 1920; the smallest only in wide
  windows: from 581 down at 1920 with the ribbon (never without it), at
  2560 from 612 without it and 646 with it, at 2960 and wider from 651 and
  686 (never at 1366 from 560 up). (A window-height step at 750 pixels left
  the toolbar overflowing with the ribbon on from 751 to 770 pixels high
  at 1366 wide, 1366 x 768 among them, and up to 852 at wider windows.)
  Measured at every height from 560 to 1300 pixels, 1000 to 3840 wide,
  ribbon on and off, Ships, Planes and Hazards on and off: it fits at
  every one, "1 more later" in sight.
- **The block**, in `#settings-hazards` after its first note:
  `button#hazard-filters-open` (`aria-expanded`, `aria-controls=
  "hazard-filters"`, `data-active`), whose `#hazard-filters-words` say
  "Filters: all hazards", "Filters: 5 of 7 kinds", "Filters: serious and
  up", "Filters: 6 of 7 kinds, severe only" or "Filters: no kind ticked";
  folded at first, its own press folds and unfolds it. Under it
  `#hazard-filters` (`role="group"`, `aria-label="Hazards shown on the
  map"`): the line "Which hazards the map shows and flashes. Sources (below)
  decide what is fetched at all."; "Kinds", `#hazard-filter-kinds`: seven
  `label.news-topic.hazard-kind[data-kind]`, each with an
  `input[type=checkbox][data-kind]`, the sign (`svg.hazard-sign`, from
  `hazardSignSvg`), `.news-topic-name` and `.news-topic-count`, then
  `button[data-kinds="all"]` "All" and `button[data-kinds="none"]` "None"
  (each `disabled` when it would change nothing; when the one the keyboard
  is on becomes `disabled`, pressed or changed from another window, the
  keyboard goes to the other, so it is never left nowhere); "How serious",
  `#hazard-filter-severity` (`role="radiogroup"`): three
  `button[role="radio"][data-severity="1|2|3"]`, "All", "Serious and up",
  "Severe only" (Left, Right, Up and Down move the choice);
  `#hazard-filter-summary` (`role="status"`): "Showing every hazard held:
  16" or "Showing 9 of 16 hazards". Every word is put in with
  `textContent`.
- **For tests** `window.__maats.hazards` gains `filtered()`: `{held, shown,
  ids}`, the hazards that take part (those that pass, and the one open on
  its card); `hazards()` stays every hazard held.

### Bus event (added to `bus.ts`)

| Event | Sent by | Meaning |
|---|---|---|
| `hazard-filter:set` | ui (hazardfilters) | `HazardFilter` (`{kindsOff, minSeverity}`), already checked: the filter in force from now on. Sent once at the start (no filter), then from `settings.hazard_filter` of the first `state`, then on every change. The map side (`hazards.ts`), the alert banner, the Hazards switch and the block listen |

### `--source fake`

Nothing new: its 16 made-up hazards are of every kind and every severity
(earthquakes 4, floods 3, storms, wildfires, volcanoes and ice 2 each, a
tornado warning 1; 4 severe, 5 serious, 7 minor), two have a storm track (one
severe, one minor) and three a warning's outline (one of each severity), so
every choice changes what is drawn; `POST /api/test/hazards {"arrive": true}`
brings a severe earthquake for the alerts.

### Files

| Part | Files |
|---|---|
| Engine | `engine/protocol.py` (`hazard_filter` in `DEFAULT_SETTINGS`, `HAZARD_FILTER_KEYS`, `HAZARD_SEVERITIES`, `hazard_filter_problem`), `engine/config.py` |
| Window | new: `src/hazardfilterlogic.ts` (the rule, the alert banner's facts and their rule, the setting checked and written, the counts and words; tested without a browser in `src/hazardfilterlogic.test.ts`), `src/ui/hazardfilters.ts` (the state, the saving, the button and the block); changed: `protocol.ts` (`HazardFilterSetting`), `bus.ts`, `hazardlogic.ts` (`switchWords` takes how many pass), `hazards.ts`, `ui/alerts.ts`, `ui/layers.ts`, `ui/settings.ts` ("held"), `ui/index.ts`, `index.html`, `styles.css`, `package.json` (`test:window`) |
| Tests | `tests/engine/test_hazard_filter.py` (new: the check, saved and read back, a refused PUT changes nothing, a bad value in `settings.json` ignored, the engine filters nothing); `tests/engine/conftest.py` and `tests/engine/test_world.py` (the settings' keys); `src/hazardfilterlogic.test.ts`; `tests/window/hazardfilters.test.mjs` (new) |

### Tests

`hazardfilters.test.mjs` runs against the engine with `--source fake` in a
scratch data folder of its own (a copy of the test map pack, deleted
afterwards): the Filter button under the Hazards switch, greyed while off,
opening the block with the mouse and with the keyboard, every kind with its
sign and count, the left toolbar at 36 sizes from 1000 by 560 to 3840 by
560, with the markets ribbon off and on (1366 by 768 with the ribbon among
them, and either side of each height where its steps change, whose step
is checked too); unticking floods,
storms and tornado warnings (their symbols, tracks and outlines gone, the
switch "13 of 16", then "11 of 16", then "10 of 16", nothing picked or
hovered where they lie) and ticking them back; None, then All, with the
mouse, then with Enter and Space, the keyboard going each time to the other
button of the pair; "Serious and up" and "Severe only", with a kind
unticked too, and the arrow keys; an earthquake left out arriving without a
flash, and not flashing when let in later, one let in flashing, and one on
the banner leaving it when the filter changes; the earthquake open on its
card staying, and going when the card closes; the setting saved, kept over a
reload, and a change made just before the reload not lost; the globe and the
flat map across the 180 degree line; the frame times with the made-up fleet
with a filter and without (at most 2 ms more, at rest and panning; four
rounds, the order turned round each time, the better of each side kept); no
page-policy violation, nothing leaving the PC, no error. Nothing is staged
in it. Its screenshots go to `tests/artifacts/hazardfilters/`.

### Built and tried (7 December 2026)

With the made-up fleet (more than 2,500 ships and 1,000 planes) and the
made-up hazards, at 1366 by 768: frames at rest 6.9 ms median with and
without a filter; panning 6.9 to 7.0 ms median either way.

## News for an area

Asked by the owner on 7 December 2026: "When you zoom into an area, a 'Look
for news in this area' button appears. It searches the news sources with
keywords for that area (the country, region, cities, ports and seas in
view, from the place lists) and shows what it finds in the News list and as
pings on the map."

### What it does

- **The button** `#area-news`, "Look for news in this area", stands at the
  top middle of the map while the News layer is on and the map is at zoom
  4 or more (`AREA_MIN_ZOOM` in `newslogic.ts`), on the flat map and on the
  globe alike. At zoom 4 a window 1920 pixels wide shows about 85 degrees of
  longitude: a few countries, not a continent. The alert banner, when one
  flashes, stands over it for its while. Nothing is asked before it is
  pressed, and never with the News layer off.
- **Pressed**, the page sends the view's box (`view` on the bus; west
  greater than east when it spans the 180 degree line), cut around the
  middle of the view to at most 150 by 85 degrees (`areaBox`), to
  `POST /api/news/area`. The engine works out the names of what lies in the
  box (the KEYWORDS) from the place lists on this PC, and matches the news
  it ALREADY HOLDS against them, in memory. It asks nobody: no publisher's
  search is used (see "Why no search feeds" below).
- **The answer** opens the News tab in "area" mode: the title says "News
  for this area", a block over the list says how many items were found,
  what was looked for ("Looked for: Fiji, Tonga, Vatoa Passage, Navutoka,
  Port of Navutoka") and has the button "Back to all news". Each row shows,
  under its headline, why it is there ("Names Fiji and Tonga", or "On the
  map in this area" for an item whose own position lies in the view), then
  publisher, age and topics as always. The topics and "On the map only"
  still apply; "Most serious on the map" is not shown over an area's items.
  "Show on map" beside a row takes the map to the item's circle.
- **On the map** the area's circles stand instead of the usual ones (the
  same circles, colours and symbols as "News on the map" and "News
  symbols"): one per item, at its own position when that lies in the view,
  else at the most precise place it names (a town or port before a sea,
  a sea before a region, a region before a country). The sinking markers
  stay as they are: a sinking ship's item keeps its own marker and has no
  circle here.
- **The way back**: "Back to all news" (the keyboard goes to the list),
  closing the news side (its close button or Esc), or switching the News
  layer off; a new press of the button replaces the answer. Nothing of it is
  kept anywhere: it lives in the page until then. A search still on its way
  when the area's news ends in one of these ways is dropped: its answer
  never shows (nor opens the news side again), and the button is itself
  again at once.

The answer's block is `#newspanel-area` (`#newspanel-area-count`,
`role="status"`; `#newspanel-area-words`; the button
`#newspanel-area-back`); the button's words are `#area-news-words`, a live
region (`aria-live="polite"`), so "Looking for news in this area" and a
failure ("The engine did not answer. Try again", for 4 seconds) are said
aloud. While a search is on its way the button has `aria-busy="true"` and
`aria-disabled="true"` (dimmed, not `disabled`, so the keyboard stays on
it), and pressing it again does nothing.

What is shown of a press story is still only its headline, its publisher,
its age and the button that has the ENGINE open the article: the page never
holds an address, and no article text, excerpt or summary is read or shown.

### The keywords (`engine/news/area.py`)

Only from the place lists on this PC ("Places and ship destinations"): the
downloaded lists when there are some (the made-up list with `--source
fake`), and always the built-in list `engine/data/places.json`. Worked out
in a thread for each press (5 to 190 ms on the full lists), at most 32 in
all, most important first:

| Kind | From | At most | Taken when | Ranked by |
|---|---|---|---|---|
| country | the countries of the lists | 8 | a town of it lies in the view, or at least a quarter of its box does (an island state in the sea; the two pieces of a box across the 180 degree line count together) | first of all; among them, the people of their towns in view |
| sea | the seas, straits and channels of the lists and of the built-in list | 6 | its point or part of its box lies in the view | after the countries; nearness to the middle of the view |
| region | the regions (first-level divisions) | 6 | a town of it lies in the view; not a name made only of words like "Western", "District", "Province" | after the seas; the people of its towns in view |
| port | the ports of the built-in list (and its cargo airports), then those of the lists | 6 | in the view | built-in ones by nearness to the middle; the lists' by size |
| city | the towns | 8 | in the view, with at least 250,000 people (view wider than 40 degrees), 100,000 (wider than 12) or 20,000 | people |

A keyword's point (where an item that names only it is pinged) always lies
inside the view: a country's or region's largest town in view, else the
middle of its overlap with the view. The ways of writing a keyword
("forms") are its name (and, for the built-in list, its other names there), accents folded
("Göteborg" is "Goteborg"), brackets dropped ("Ho Chi Minh City (HCMC)"); a
port is also found by its town's name ("Port of Navutoka" by "Navutoka")
unless a keyword ranked higher has that form already. A few countries have
other common names (`COUNTRY_ALIASES`: "UK", "U.S.", "UAE", "Czechia",
"Holland"...); a form of fewer than four letters counts only exactly as
written ("US", never "us"). Left out: a single word that is also an
ordinary word or a first name (`COMMON_WORDS`: "Mobile", "Split", "Hull",
"Darwin", "Victoria", "Reading", "Nice", "Said"...; their longer names
still count); a country whose name is a word ("Chad", "Turkey", "China")
counts only with its capital.

### The matching

Whole words, whatever the case and the accents, in the headline and the
place of every item held and shown (a source switched off is not matched;
an official item's text is looked at in its first 600 characters, a press
story's never: it has none). A name does not count when it is part of
something else:

- part of a longer word ("Fijiana", "Antifiji") or of a longer place name
  ("South Sudan" is not Sudan: North, South, Upper, Saint, San, Fort, Lake,
  Cape and the like before a one-word name, `PART_BEFORE`). "New", "Great",
  "Old" and "Little" are also ordinary words: before a one-word name they
  make it part of a longer one only in a headline in sentence case and not
  as its first word ("New Fiji Rules Hit Exporters" and "New Fiji rules hit
  exporters" name Fiji), except "New" before a name it makes another place
  of (`NEW_PLACES`: "New York" is never York, nor "New Mexico" Mexico);
- part of a compound after a hyphen: "Trans-", "Pan-", "Non-", "Ex-",
  "Sub-", "Saint-" or "St-" ("Trans-Tonga Line"). Any other hyphen before a
  name is no bar: "China-US talks" names the US, "Fiji-Tonga cable" Tonga;
- an adjective of a country (an alias such as "Indian", "French", "German",
  "British", "Dutch") before a word that makes it another place
  (`ADJECTIVE_NOT`: "Indian Ocean" is not India, "French Polynesia" not
  France, "German Bight" not Germany; also Sea, Gulf, Guiana, Riviera,
  Columbia, Antilles, Harbor and a few more);
- a ship's or company's name: "MSC Fiji", "Maersk Tonga", "MV ..." before
  it; "Fiji Express", "Tonga Maru", "Tonga II" after it (`SHIP_AFTER`);
  "Spirit of Tonga"; a name in quotes ('Fiji Star'). The words after it
  that are also ordinary words ("Tonga Star", "Fiji Leader", "Queen",
  "Highway"..., `SHIP_AFTER_PLAIN`) count only in a headline in sentence
  case: in a headline in Title Case, where at least 80 % of the words
  (small ones like "of" and "in" aside) begin with a capital, every word
  has one ("Fiji Leader Calls Snap Election" names Fiji, "Texas Highway
  Crash" Texas). A quote counts only when it closes after one to three
  words with a capital ('Fiji Star' does; '"Fiji will reopen," minister
  says' names Fiji), and an apostrophe after a letter is no quote
  ("Dockers' Brodvice blockade" names Brodvice);
- a flag or an owner ("Fiji-flagged", "Tonga-registered", "-owned"): the
  ship may be anywhere.

Each rule looks only at the line the name is in: the headline, the place
and an official item's text are matched as lines of their own, so a quote
that ends a headline does not reach the place under it.

An item is in the answer when it names at least one keyword, or when its
own position lies in the box. At most 100, newest first; with each, the
keywords it names (at most 3, in the order it names them).

### Why no search feeds

No publisher's search is asked. Of the sources in use, none says in its
terms that a program may send it search queries, and the robots files of
several forbid exactly that (Port Strategy `Disallow: /*?s=`, Offshore
Technology `Disallow: /?s=*`, gCaptain `Disallow: /?*`); the others' terms
speak of personal use or say nothing. So the button matches only the news
the engine already holds (from every source switched on), and says so in
KNOWN-ISSUES. GDELT, Google News, Bing News and GDACS have no part in it.

### Route

| Route | Meaning |
|---|---|
| `POST /api/news/area` | body exactly `{"bbox": [west, south, east, north]}` (numbers, none larger than 360 either way; west greater than east spans the 180 degree line; west and east not equal; at most 150 by 85 degrees). Answer `{"on": true, "bbox": [...], "keywords": [{"name", "kind"}, ...], "lists": "full" \| "fake" \| "none", "online": false, "total": n, "items": [ROW + "area", ...], "pins": [PIN, ...]}`: `items` newest first, each a ROW of `GET /api/news` with `"area": {"why": [names], "in_view": bool, "at": "own" or the keyword it is pinged at}`; `pins` one per item, in the shape of the "news" message's pins, at its spot in the view. `lists` says where the keywords came from ("none": the built-in list only). 400 for any other body or a box that is not as described (the error says why); 409 while the News layer is off |

No address is in the answer (a ROW holds only `link_site`), and nothing of
it is written to disk.

### Bus event (added to `bus.ts`)

| Event | Payload | Sent by | Heard by |
|---|---|---|---|
| `news:area` | `NewsArea` (`newslogic.ts`, checked by `cleanArea`): `{bbox, keywords, lists, rows: [{row, why, inView}], pins}`, or null to end it | `ui/areanews.ts` (the button; null when the news side closes or the layer goes off), `ui/newspanel.ts` (null: "Back to all news") | `ui/newspanel.ts` (the list), `news.ts` (the circles), `ui/areanews.ts` (null: a search on its way is dropped and the button is itself again) |

`window.__maats.news.area()` tells the tests whether the circles are an
area's and how many.

### `--source fake` and `--source none`

`fake`: the made-up place list (`engine/data/fake_places.json`) holds two
areas, and four made-up press items (a8 to ab, "News", `--source fake`)
name their places:

| Area | Places of the made-up list | Items |
|---|---|---|
| by the 180 degree line | the countries Fiji (`FJ`) and Tonga (`TO`) as boxes, the towns Navutoka (Fiji, 150,000 people) and Ulavai (Tonga), the port "Port of Navutoka", the sea "Vatoa Passage" (its box spans the 180 degree line) | a8 "Navutoka port extends its hours as cyclone season nears", a9 "Ferry services between Fiji and Tonga cut back after engine failures" |
| inland | the country Czech Republic (`CZ`) as a box, the region "Brodsko Uplands" (`CZ.88`), its towns Brodvice (120,000) and Malinov | aa "Truck drivers block the ring road around Brodvice", ab "Rail freight through the Brodsko Uplands slowed by track works" |

A box round Fiji (170, -26, -170, -10) gives the keywords Fiji, Tonga,
Vatoa Passage, Navutoka and Port of Navutoka, and the items a8 (names
Navutoka) and a9 (names Fiji and Tonga). A box round Brodvice gives Czech
Republic, Brodsko Uplands, Brodvice, Malinov, and the items aa and ab.

`none`: the button works and finds nothing (no news is held); the keywords
come from the downloaded lists if there are some, else the built-in list.

### Files

`engine/news/area.py` (keywords, matching), `engine/placedb.py`
(`area_facts`, `lon_ranges`), `engine/news/store.py` (`area`),
`engine/app.py` (the route), `window/src/ui/areanews.ts` (the button),
`window/src/ui/newspanel.ts` and `window/src/news.ts` (area mode),
`window/src/newslogic.ts` (`areaBox`, `cleanArea`, the words).

### Tests

- `tests/engine/test_news_area.py`: the box rules (a box of no width, a
  number too large to be a float); the keywords of both made-up areas,
  without the place lists, capped by kind and in all; the share of a
  country's box across the 180 degree line (both pieces); common words,
  short names, accents and brackets; whole words only, short aliases
  exactly as written, countries that are words, ships, companies and flags
  named after a place, a one-word name inside a longer one ("New York"
  in Title Case too), a name after a hyphen, adjectives of another place,
  headlines in Title Case, quotes (a quotation, a plural possessive, a
  quote on another line); the order and the cap of the results; an official item's text looked at, a
  press story's never; the route (409 with the layer off, 400 for every
  wrong body, both made-up areas, an item found by its own position, a
  source switched off, `--source none`), and no address in any answer.
- `tests/engine/test_news_more_sources.py`: the nineteen feeds' ids, tight
  hosts, switches and air rule; a GOV.UK Atom sample and RSS samples of
  five of them (only links on the feed's own site, never a text).
- `src/newslogic.test.ts`: the zoom rule, the box (across the 180 degree
  line, cut to the engine's widest, near a pole), `cleanArea` (no address
  kept, circles only for the answer's own items, none for a sinking item)
  and the words.
- `tests/window/areanews.test.mjs`, against the engine with `--source
  fake` in a scratch data folder of its own: the button shows and hides
  with the zoom and the layer and asks nothing before it is pressed; pressed
  on the flat map across the 180 degree line, inland, and on the globe; the
  list with why, the circles, "Show on map" (on the globe, a box across
  the 180 degree line and that answer, not the one before); the way back;
  closing the news side and the layer switched off take it all away; a
  late answer (held back on purpose) after "Back to all news" or after
  the news side was closed is dropped, and while busy the button keeps the
  keyboard and its words are a live region; the frame times
  over the made-up fleet (at most 2 ms more with an area's circles, at rest
  and panning); no page-policy violation, nothing leaving the PC, only boxes
  sent. Screenshots go to `tests/artifacts/areanews/`.

## Live race standings

The owner asked (round 17r): "Where a free, allowed live source exists, a
race that is on shows its live standings in the race card: position,
driver/car, gap and laps, refreshed every few seconds, plus the latest
result after the finish. [...] series with no allowed source keep the
schedule and the stream link only, and say so." This section is the
contract; where it and "Races" disagree (the RACE, the status entries, the
light's tooltip), this section is right.

- **What the check found (7 December 2026, table below): no series has a
  live timing source that is free, needs no key, sign-up or account, and
  whose terms or robots rules let a program read it.** One source may be
  read for a result after the finish: the Jolpica F1 API, for F1's races
  and sprints. So today F1's race card shows the final result of its latest
  race or sprint; every other series keeps its schedule and stream button,
  and its card says "No live timing that may be shown here."
- **The live half is built all the same**, for the made-up timing of
  `--source fake` and for any source allowed later (one file, a
  `StandingsSource` with `live = True`): a live table asked for every 5
  seconds while a session is scheduled on, kept in memory, sent to the
  windows at most every 2 seconds.
- **Asked only while the Races layer is on, and only for a race on now or
  just finished.** Nothing is asked for a race further away, nothing while
  the layer is off, nothing for a race that already has its result.
- **In memory only.** Nothing of it is written to disk. Held tables stay in
  memory while the layer is off (so that off and on again asks nobody
  sooner), but none of it is given out.
- **The page fetches nothing itself.** `engine/policy.py` does not change.
  Every word reaches the page with `textContent` only.
- **"Scheduled now" stays.** The green "NOW" of the marker and the form
  still comes from the published times. "Live standings" is written only
  over a table a live source sent.

### The sources and their terms (checked on 7 December 2026)

Each candidate was fetched at most twice, with the engine's plain
User-Agent, to see its format; its terms and robots file were read. "None"
means the series keeps its schedule and stream button, and the card says so.

| Series | Looked at | Terms or robots rules (quoted) | Outcome |
|---|---|---|---|
| F1 | Jolpica F1 API, `https://api.jolpi.ca/ergast/f1/<year>/<round>/results/` and `/sprint/` (the successor of the Ergast API) | `github.com/jolpica/jolpica-f1/blob/main/TERMS.md` ("Last updated: December 5, 2026"): "The API is freely available for **non-commercial use**."; "The data is licensed under Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)."; reselling or repackaging it for paid access is forbidden. `docs/rate_limits.md`: "Burst Limit: `4 requests per second`", "Sustained Limit: `500 requests per hour`". `api.jolpi.ca/robots.txt`: `User-agent: *` `Allow: /` (AI training crawlers are refused, which this is not). Answers carry `Cache-Control: max-age=600` | **Used** (`jolpica-f1`): F1 race and sprint results after the finish; no live timing. Planeteer - MAATS is free and sells nothing; the credit names the licence |
| F1 | OpenF1, `https://api.openf1.org/v1/...` | `openf1.org`: "Licensed under CC BY-NC-SA 4.0"; "intended for educational purposes, personal learning projects, research, and non-commercial fan engagement"; live data is the paid Sponsor tier ("Live data during sessions with REST, MQTT, and WebSocket", 9.90 euros a month): "Data is considered live from 30 minutes before a session starts until 30 minutes after it ends"; historical data needs "No API keys, no credit cards, and no signup" | **Not used**: the live data costs money; its free results come 30 minutes after a session and need three questions (session, result, drivers) for what Jolpica gives in one |
| F1 | F1's own timing (`livetiming.formula1.com`, `formula1.com` results) | formula1.com "Legal Notices": "all materials on this Site, including, but not limited to live timing data, historical race data" are protected; "The material and content provided on the Site is for your personal, non-commercial use only"; users may not "modify, copy, reproduce, republish, upload, frame, post, transmit or distribute by any means" without "prior written consent". `livetiming.formula1.com/robots.txt` answered 403; its feed is undocumented | **Not used** |
| F2, F3, F1 Academy | the series' own sites and apps; Jolpica and OpenF1 | no open timing or results service was found; Jolpica and OpenF1 cover F1 only; the series' timing is that of their own apps, undocumented | **None** |
| Formula E | `fiaformulae.com` | robots.txt: `User-Agent: *` `Disallow: /api/`; its results come from the site's own undocumented service | **None** |
| IndyCar | `indycar.com` | Terms of Use (effective 10 September 2025): a user may not "use an automatic device (such as a robot or spider) or manual process to copy or "scrape" the Services"; "you may not use, reproduce, duplicate, distribute, create derivative works based upon" its content without written consent | **None** |
| MotoGP | `motogp.com` | Legal notice: "You are only authorised to use Our Channels for personal purposes."; "You are not permitted to provide, copy, exchange, modify, sell or transmit any Content"; "the Content may not be downloaded" unless expressly authorised | **None** |
| NASCAR Cup | NASCAR's live feed (`cf.nascar.com/live/feeds/live-feed.json`, undocumented) | `cf.nascar.com/robots.txt` answered 403; the "NASCAR Digital Media Network Terms of Use" page answered 403, so no permission could be read; NASCAR licenses its timing and scoring to data companies | **None** |
| WEC | `fiawec.com`; its timing by Al Kamel Systems (`fiawec.alkamelsystems.com`) | no published terms or service for programs; the site's legal notice could not be read (404); Al Kamel's pages state no permission | **None** |
| IMSA | `imsa.com`; its timing by Al Kamel Systems | `imsa.com/terms-of-use/` answered 403, so no permission could be read; no documented open service | **None** |
| GT World Challenge Europe and America, Intercontinental GT Challenge, GT4 European Series | SRO's sites and their live timing | "© SRO Motorsports Group. All Rights Reserved."; no terms allowing reuse were found; the timing pages are undocumented | **None** |
| WRC | `wrc.com` and its results service | `www.wrc.com/robots.txt` answered 403; WRC Promoter gives competitors its timing data "solely for internal and private purposes"; the results service is undocumented | **None** |
| Any | Wikipedia and Wikidata, for a result after the finish | free to reuse (CC BY-SA, CC0), and their programming interfaces allow programs; but a race's result is typed in by hand hours or days later, in tables whose shape differs from article to article (reading them would be page scraping), and Wikidata's race items mostly hold no result | **Not used** |

No private or undocumented app service was taken apart, no page whose
robots rules or terms forbid it was read, and no key, sign-up or account
was used.

### What a race card shows (`timing`)

The RACE gains one key, `timing`, worked out by the engine from the
standings sources it has (`Standings.timing(series, calendar source)`):

| `timing` | Meaning | Today |
|---|---|---|
| `live` | a live table while a session is scheduled on, and the result after the finish | `--source fake`: the made-up F1 and Formula E races |
| `result` | only the result after the finish | F1 rounds of the automatic calendars (`r:sportstimes:f1-...`) |
| `none` | no timing that may be shown here | every other series, and F1 from any other calendar |

The race form, under each race's heading (`.race-timing[data-race][data-timing][data-kind]`):

| Case | What it says |
|---|---|
| a table is held | the table (below) |
| `none` | `.race-notiming` "No live timing that may be shown here." |
| `result`, before or during the race | "No live timing that may be shown here. The result shows here after the race." |
| `result` or `live`, finished, result not in yet | "... The result shows here once it is published." (`live`: without the first sentence) |
| `live`, a session on, no table yet | "Waiting for the live timing." |
| `live`, no session on | "Live standings show here while a session is on." |
| cancelled | nothing |

### The STANDINGS

```
STANDINGS = {"race": "r:sportstimes:f1-2026-23", "session": "Race", "kind": "live|ended|final",
             "laps": 58 | null,
             "rows": [{"pos": 1, "number": "3" | null, "driver": "...", "team": "..." | null,
                       "gap": "+1.672" | "Leader" | "+1 Lap" | "Retired" | "1:27:36.635" | null,
                       "laps": 58 | null, "status": "Retired" | null}, ...],
             "updated": 1765040000.0, "source_id": "jolpica-f1",
             "credit": "Result: Jolpica F1 API",
             "credit_link": "https://github.com/jolpica/jolpica-f1" | null,
             "licence": "CC BY-NC-SA 4.0" | "",
             "licence_link": "https://creativecommons.org/licenses/by-nc-sa/4.0/" | null,
             "changes": "gaps of lapped cars shown as laps" | ""}
```

| Key | Meaning |
|---|---|
| `race` | the RACE's id |
| `session` | the session the table is of ("Race", "Sprint"), plain text, at most 40 |
| `kind` | `live` while its session is scheduled on; `ended` once that session is over and before its result is in (the last live table, kept); `final` the result |
| `laps` | the leader's laps (a live table: the lap the leader is on), or null |
| `rows` | in order of position, each position once, at most 60. `pos` 1 to 99 and `driver` (plain, at most 48) are needed: a row without them is left out ALONE, never the table. `number` letters and digits, at most 4; `team` plain, at most 48; `gap` plain, at most 20 (the gap to the leader as the source writes it; the winner's time in a result; "+N Lap(s)" for a car laps down; why a car is out); `laps` 0 to 2000; `status` why a car is out (a classified car, or one laps down, has none) |
| `updated` | when the engine last read it (Unix seconds) |
| `credit`, `credit_link` | the line under the table, ready to show; the link only when https |
| `licence`, `licence_link`, `changes` | (ADDED in review, 7 December 2026) the data's licence, shown in brackets after the credit and linked to where it is written out (https only), and what Planeteer - MAATS changed in the data, after a semicolon; "" (the link null) where a source has none. The window shows "Result: Jolpica F1 API (CC BY-NC-SA 4.0); gaps of lapped cars shown as laps", the source and the licence each a link: CC BY-NC-SA 4.0 section 3(a)(1) asks for the licence's address (C) and for changes to be indicated (B) |

A table with no row that can be read is not kept. Rows past 60 are dropped.

### The engine (`engine/races/standings.py`, `jolpica.py`; the fake in `fake.py`)

- **The keeper** (`Standings`) belongs to the races store: started after
  the store's own start, stopped before its own stop. Once a second it
  looks at the races on show and asks, through the news's one polite queue
  (`news.fetcher`: one request at a time, 2 seconds apart, https only, the
  source's own hosts only, `engine.user_agent()`, no cookies):
  - **live**: for a race whose `state` is `now`, with a source that is
    `live`: the session on now, at most every 5 seconds (`LIVE_SECONDS`);
  - **result**: for a race (not cancelled) whose latest session of kind
    `race` has ended (by its published start and usual length) within the
    last 48 hours (`RESULT_FOR`, the time a race stays `done`), with a
    source that gives `results`, until its `final` is held: every 10
    minutes (`RESULT_SECONDS`), every hour once the session ended more than
    6 hours ago. Once the final result of a session is held, that session
    is never asked about again.
- **A held table stays** while its race is in the list and its last race
  ended at most 48 hours ago (`RESULT_FOR`), and goes with it (with the
  race's note of when it is next due); the next session's table takes its
  place. A live table whose session is no longer on becomes `ended` until
  the result comes.
- **A failure** of a source pauses that source: a live source 30 seconds,
  doubling up to 15 minutes; a results source 15 minutes, doubling up to 6
  hours; after a 429 or 503 at least as long as the service's
  `Retry-After` asks (up to 6 hours). The pacing lives on the source
  object: switching the layer off and on brings no question forward. The
  failures in a row are counted up to 1000 and the doubling stops at 2 to
  the 20th (the pause is capped long before), so the pause can never
  overflow; should it still not be worked out, the longest pause is taken,
  never none.
- **Jolpica** (`jolpica-f1`): only for a RACE `r:sportstimes:f1-<year>-<round>`
  and its sessions "Race" (`/results/`) and "Sprint" (`/sprint/`). The
  calendar and Jolpica may number a season's rounds differently (after a
  race is called off, say), so the round is found by its DAY (AMENDED in
  review, 7 December 2026; it was the calendar's number): the season's list
  `https://api.jolpi.ca/ergast/f1/<year>/races/?format=json&limit=100` is
  asked for once and kept in memory (`SEASON_FOR`, a day; `SEASON_MISSED_FOR`,
  an hour, when a race could not be found in it), and the round is the one
  whose race falls on the calendar's days (one day either side; of two, the
  nearer the last day). Then
  `https://api.jolpi.ca/ergast/f1/<year>/<round>/results/?format=json&limit=60`,
  at most 256 kB each, both through the same polite queue. No race of the
  list on those days: no result is asked for, and the source fails with
  "its 2026 list has no race on the days of <race name>" (its status
  `error`, the usual pause). An answer without races, or without results,
  means "not in yet". An answer for another season or round, or whose race
  is not on the calendar's days, is refused. A car laps down is written
  "+1 Lap" (Jolpica gives such a car a time that is not a gap to the
  winner). At most 11 questions in the first hour after a race (one of them
  the season's list, once a day), against a limit of 500 an hour.
- **Logs** name the source and the reason; rows left out are counted in
  one line per table.

### Route, message, status entries

| Route | Meaning |
|---|---|
| `GET /api/races/standings` | `{"on": bool, "rev": n, "standings": [STANDINGS, ...]}` (ordered by race id); `{"on": false, "rev": 0, "standings": []}` while the layer is off. Signed in like every route |

```
{"t": "standings", "rev": n, "standings": [STANDINGS, ...]}
```

The message carries every table held (a few at most). It goes to every
window when a table came, changed, was read again or went, at most every 2
seconds (`STANDINGS_PUSH_SECONDS`); right after the `races` message to a
window that connects while the layer is on; and once, at once, when the
layer is switched on or off (off: `{"t": "standings", "rev": 0,
"standings": []}`). `rev` grows with every change and every switching-on.

Status entries, kind `races`, one per listed standings source:

| `id` | `label` | `credit` | `link` | `credit_detail` |
|---|---|---|---|---|
| `jolpica-f1` | F1 results (Jolpica F1 API) | Jolpica F1 API | `https://github.com/jolpica/jolpica-f1` | F1 race and sprint results: Jolpica F1 API (api.jolpi.ca), the data under the CC BY-NC-SA 4.0 licence, used without charge and not for sale; the gaps of lapped cars are shown as laps. Asked only after a race has finished. |

A standings source with a licence adds two keys to its entry (ADDED in
review, 7 December 2026): `licence` ("CC BY-NC-SA 4.0") and `licence_link`
(`https://creativecommons.org/licenses/by-nc-sa/4.0/`, or null when not
https). The other races entries do not have them.

`state`: `off` while the layer is off; `live` while it is on and the
source is not in trouble (`detail` "Asked only after an F1 race or sprint
has finished" until it has been asked once; it is never `connecting`, so
the Races switch never says "loading" for it); `stale` (it failed, and a
table of it is held) or `error` (it failed, none held), `detail` "Jolpica
F1 API: the service asked us to slow down; trying again in 2 h". `count`:
the tables of it held; `age`: seconds since it last answered, or null.

The credits panel's Races group lists it like every races entry (its
`credit_detail`, linked to its `link`), with "Licence: CC BY-NC-SA 4.0"
linked to the licence's page; the table's own line names and links the
licence too. The Races light's tooltip now ends "Race times are published
schedules. Standings show only where a series' timing may be shown."

### `--source fake` and `--source none`

`none`: no standings source; every race's `timing` is `none` (there are no
races either); the route answers `{"on": true, "rev": 1, "standings": []}`
with the layer on.

`fake`: nobody is contacted. `FakeStandings` (`fake-standings`, no status
entry of its own: the `fake-races` entry covers it, so the credits show the
usual "Test data" line) serves the made-up F1 and Formula E races
(`timing` `live`); every other made-up race is `none`.

| Race | Table |
|---|---|
| `now-gp` (Race on now) | `live`: 20 made-up cars ("Test Driver A", "Test Team Red" ...; the third car's name is 48 letters long, as long as a name may be, "Test Driver Christabel Wolfeschlegel-Steinhausen", its team 48 too, "Test Team Blue Endurance Motorsport Works Racing", to try the narrow columns), the leader "Leader", gaps "+0.400" ..., the last two "+1 Lap"; the lap counted from the session's start (90 seconds a lap). Every 5 seconds (`FAKE_STEP`) two neighbours change places and every gap moves |
| `done-fe` (finished a day ago) | `final`: 22 made-up cars (the long name and team among them), 36 laps, the winner "45:12.345", one car "+1 Lap", the last two out: "Retired" and "Suspension failure" |

The credit under both tables is "Test standings (made-up data)", with no link.

### The window

Files: `src/standingslogic.ts` (checking with `cleanStandings`, the words;
tested by `src/standingslogic.test.ts`), the table in `src/ui/racepanel.ts`,
and small parts of `protocol.ts`, `raceslogic.ts` (`timing`, the tooltip),
`api.ts`, `bus.ts`, `net.ts` and `styles.css`.

- **What arrives is checked once more**: the race id's pattern, a known
  `kind`, a finite `updated`; each row as in the table above, a bad row
  left out alone; each race once, at most 200 tables and 60 rows; the
  credit's link only when https.
- **The bus**: `races:standings` `{rev, standings}` from net (the message,
  or the route asked with the races as the safety net); `rev` 0 and empty
  the moment the layer goes off, and a message arriving after that is
  dropped.
- **The table** (`table.race-standings`, columns Pos, No., Driver (the
  team in small letters under the name), Gap (or why the car is out), Laps;
  `tr[data-pos]`, `tr[data-out="true"]` for a car that is out, dimmed): a
  heading `.timing-label[data-kind]` "Live standings" (green), "Final
  result" or "Last standings before the finish", then `.timing-session`
  ("Race, lap 14"; "Race, 36 laps"); under it `.timing-foot` with
  `.timing-stamp` "Updated 4 s ago" ("just now", seconds to 2 minutes, then
  minutes, then hours) and the source's line: the credit, the licence in
  brackets and what was changed after a semicolon ("Result: Jolpica F1 API
  (CC BY-NC-SA 4.0); gaps of lapped cars shown as laps"), the credit and
  the licence each a link when https, opened like every credit link (in
  the PC's own browser). Fixed columns: the side panel never scrolls
  sideways; a long name or team (`.st-name`, `.st-team`) or a long gap
  ends in an ellipsis, and carries its whole words as its tooltip
  (`data-tip`, the app's own tooltip; quiet, `data-tip-quiet`, while the
  words show whole); a Gap that holds why a car is out rather than a time
  (`td.st-gap[data-reason="true"]`, `gapIsReason`) takes a second line
  instead of being cut. About 30 px a row.
- **Updating**: only the races' `.race-timing` boxes are looked at again
  when a `races:standings` event comes; a box is built again only when what
  it shows changed (the reading time aside), so the rest of the form, the
  keyboard and the scroll stay put; when a box is built again while the
  keyboard is on its credit's link, the same link (by its address) takes
  the keyboard back, without scrolling. The stamp's words are put right every
  second while the form is open. Nothing is worked out per frame.

### Files

| Part | Files |
|---|---|
| Engine | `engine/races/standings.py` (new: the keeper, the rows, `StandingsSource`), `engine/races/jolpica.py` (new), `engine/races/fake.py` (`FakeStandings`), `engine/races/base.py` (`timing` in the RACE), `engine/races/store.py`, `engine/races/__init__.py`; `engine/app.py` (route, message, push); `engine/protocol.py` (`STANDINGS_PUSH_SECONDS`) |
| Window | `src/standingslogic.ts` (new, with `src/standingslogic.test.ts`), `src/ui/racepanel.ts`, `src/protocol.ts`, `src/raceslogic.ts`, `src/api.ts`, `src/bus.ts`, `src/net.ts`, `styles.css`; `src/creditlogic.ts` (the results' licence in the credits panel, tested in `src/creditlogic.test.ts`) |
| Tests | `tests/engine/test_race_standings.py` (new: rows read one at a time and capped; Jolpica's answers, made up in its shape: read, not in yet, another race or day refused, not its shape refused; its one address per race or sprint and nothing for qualifying, live or another calendar; https and its own host only; the 256 kB cap; a 429 with `Retry-After` and the doubling; asking only while the layer is on and only a race on now or just finished; the result asked until it is in, then never again; hourly later; `ended`; a live source's 30 seconds doubling; the route, the message and the made-up standings; added in review: the season's list read race by race, the round found by its day when the calendar says 22 and Jolpica 21, no race on the days a status problem naming the race, the season's list kept a day, the result neither asked for nor kept after 48 hours, the due times going with their race, 5000 failures in a row without an overflow); `tests/engine/test_races.py` and `test_races_api.py` (the `timing` key, the `jolpica-f1` entry, the message order); `tests/window/racestandings.test.mjs` (new), `tests/window/races.test.mjs` (the light's tooltip) |

### Tests

`racestandings.test.mjs` runs against the engine with `--source fake` in a
scratch data folder of its own (a copy of the test map pack, deleted
afterwards): the live table of the made-up F1 race (20 rows, its heading,
lap and age) changing with the engine's without the form being built
again; the final result of the made-up E-Prix with the cars that are out
marked; "No live timing that may be shown here." for the F2, GT3, NASCAR
and WRC races and nothing for the cancelled one; the form at 1000 pixels
wide, for the live table and the result: no cell whose words run out of
it, no table wider than its list, the 48-letter name cut and every cut
name, team or gap carrying its whole words as its tooltip (shown by the
pointer; none on a name shown whole), "Suspension failure" on two lines;
the layer switched off (the form,
every table and the messages gone, a late message dropped); the frame
times over the made-up fleet with the live table open and without it (at
most 2 ms more); no page-policy violation, nothing leaving the PC, no
error. Only `POST /api/open` is answered inside it. Its screenshots go to
`tests/artifacts/racestandings/`.

### Built and tried (7 December 2026, round 17r)

- Jolpica was asked once for the latest result (13 kB: Abu Dhabi, 6
  December 2026, 22 cars, 58 laps); the reader was tried on it (6 cars
  "Lapped" with a time that is no gap: hence "+N Lap"). Nothing else was
  asked of any series' service beyond its robots file and terms page.
- Frame times over the made-up fleet on this PC (1366 x 768): median 6.9 ms
  without the table and 6.9 ms with the live table open.

## Ports and airports on the map

Two layers, "ports" and "airports" (both off at start and remembered, keys
**O** and **A**; round 19, 7 December 2026): the ports and airports of the
place lists already on this PC, drawn on the map with their names, and a
card for each in the details panel. Nothing new is fetched from outside:
every mark comes from `places.sqlite` ("Places and ship destinations"),
and a card's live part only from what the engine already holds (the ships
and planes in memory, the routes a plane feed has already learnt, the
cameras and news held, the weather of the view).

### What the lists give

`tools/get_places.py` now also fetches OurAirports' `runways.csv`
(`https://davidmegginson.github.io/ourairports-data/runways.csv`, about
4 MB, public domain), and builds two more tables (no new schema, as
`place_box` and `airport_code`; a file built before has neither and is
still used, its cards just say less):

| Table | Columns | Meaning |
|---|---|---|
| `airport_info` | `place_id TEXT PRIMARY KEY, type TEXT, town TEXT, elevation_ft INTEGER, scheduled INTEGER, wikipedia TEXT, home TEXT` | one row per airport kept: OurAirports' `type`, `municipality`, `elevation_ft`, `scheduled_service` (1 for "yes"), `wikipedia_link` and `home_link` (each kept only when a plain https address: no backslash, no name or password, no port; else null) |
| `runway` | `place_id TEXT, name TEXT, length_ft INTEGER, width_ft INTEGER, surface TEXT, lighted INTEGER, closed INTEGER` (index on `place_id`) | the runways of the airports kept; `name` is both ends' idents ("04L/22R"); a row of an airport not kept, or with neither name nor length, is left out; a row that cannot be read is left out alone; a file that cannot be read to its end (a byte that is no UTF-8, a broken CSV) is left out whole and alone: no runway is kept, the airports stay, the source reads "ok DATE (without runways.csv)", and only that file is marked old, so that the next run fetches it again |

`PlaceDB.runways_known` is true only when the file has the `runway` table
and `runways.csv` was not missing at the build: otherwise an airport's
card says nothing of runways rather than "none". A file built before has
no index on `airport_code (place_id)` either, and the engine opens it read
only: the codes of a view's airports are read in a few queries (500 ids at
a time), not one per mark. The Settings line now
reads "About 42 MB, once, ..." (it was 38).

### The marks (`engine/infra.py`, `GET /api/infra`)

| Route | Answer |
|---|---|
| `GET /api/infra?bbox=w,s,e,n&zoom=z` | `{"ports": bool, "airports": bool, "lists": "full" \| "fake" \| "none" \| "broken", "zoom": z, "marks": [MARK, ...], "more": bool}`; no marks while both layers are off or the lists are not on this PC; 400 for a box or zoom that cannot be read (west may be greater than east across the 180 degree line); "broken" when the file could not be read. Lists with a part missing are not a value of their own here: they show as `partial` in `/api/state` `places` |
| `GET /api/infra/<id>` | the card of that port or airport (below); 404 when its layer is off or the id is not a located port or airport. Ids: `a:`, `n:`, `q:` and `g:` ids only, at most 40 plain characters |
| `POST /api/open {"place": "wikipedia:<id>" \| "site:<id>"}` | the engine opens the airport's Wikipedia page or its own site, the address taken again from the place list and checked again (`link_of`): https only, no name or password, no port, a plain public host, Wikipedia only under `*.wikipedia.org`, and the cameras' host rules. Refused (404) when that place's layer is off, the id is unknown or there is no such address. With `--source fake` the address is noted, never opened |

```
MARK = {"id": "a:EFHK", "kind": "airport" | "port", "lat": 60.3, "lon": 24.9,
        "size": "large" | "medium" | "small" | "very small", "rank": 3,
        "code": "HEL" | null, "name": "...", "mark_from": 4, "name_from": 7}
```

`size` is in words ("very small" only for ports); `rank` runs from 3
(large) to 0 (very small).

**What shows at which zoom** (decided):

| Place | Mark from zoom | Name from zoom |
|---|---|---|
| Large airport | 4 | 7 |
| Medium airport | 7 | 9 |
| Small airport with scheduled flights | 9 | 10 |
| Large port (Natural Earth size 7 or more, size = 11 - scalerank) | 4 | 5 |
| Medium port (5 or 6) | 6 | 7 |
| Small port (4) | 8 | 9 |
| Very small port, or a coded port with no rank | 9 | 10 |

Small airports without scheduled flights, heliports, seaplane bases off the
lists and closed airports are never drawn. An airport's mark carries its
code (IATA, else ICAO) from its mark's zoom; its full name later. A
Wikidata port within 3 km of a ranked Natural Earth port is the same port,
drawn once, and lends it its code. At most 300 marks per answer: the larger
first, then spread over a grid of the box so that one crowded coast does
not take them all; `more` says some were held back, and the page asks
again closer in.

### The cards (`GET /api/infra/<id>`)

Both kinds: `id, kind, name, lat, lon, title` (the name and its codes),
`codes, where` ("Town, Region, Country": an airport's own town, else the
nearest GeoNames town within 30 km), `size` (in words), `facts` ([label,
words] pairs), `ships` (`{on, km: 10, count, stopped, moving}`: the ships
held within 10 km, stopped below 0.5 knots), `cameras_near` (up to 5
within 10 km, only while Cameras is on, else null), `news_near` (up to 5
within 50 km or naming the place, only while News is on, else null),
`weather` (`{on, in_view, reading}`: the readout of the view, given only
while Weather is on and the place is in the view), `links` (the host of
each address the engine would open, or null), `boards`, `lists` and
`credits`.

- **An airport**: its size and whether it has scheduled flights, its
  elevation in feet and metres, its codes; its runways (at most 12: name,
  length and width in metres, surface in words, lit, closed), null when
  the lists do not say; `planes` (`{on, km: 20, count, ground, low}`:
  the planes within 20 km, on the ground and below 3,000 ft); `arriving`
  and `leaving` (`{on, km: 100, near, known, count, rows}`, rows `[id,
  name, the other end in words, km, altitude]`, at most 30, nearest
  first): the planes within 100 km whose feed already holds a route to or
  from this airport (by IATA or ICAO code). `boards`: "Departure and
  arrival boards are not available from free sources." Credits:
  "Airport data: OurAirports (public domain)".
- **A port**: its size class in words, its port codes (its own and those
  of coded places within 5 km), who lists it; `planes` as an airport's
  (the planes within 20 km, on the ground and low; the ask named "ships and
  planes nearby" for both kinds of card); `heading`: the ships held
  whose own Destination text reads, by the rules of "Places and ship
  destinations", as this port (its reading is the port or lies within
  10 km of it); a cheap test on the text's codes and words comes first, so
  most ships are never read. Credits: "Port data: Natural Earth (public
  domain), Wikidata (CC0)".
- "Town names: GeoNames (CC BY 4.0)" is added when a GeoNames town named
  the place; with `--source fake` the one credit is "Test data: made up by
  Planeteer - MAATS, from nobody."

**Hidden planes** (a plane its feed marks as hidden at its owner's request,
adsb.fi's `dbFlags` 4 or 8; one made-up plane in twenty with `--source
fake`) are never counted, listed, or given a route here or in their own
destination row.

**Sources** (`engine/sources/base.py`): three new hooks, each without
fetching anything: `destination_of(id)` (a ship's own Destination text:
Digitraffic, Open Waters, the made-up fleet), `route_of(id)` (a plane's
route as the feed holds it: adsb.fi from the routes its details already
looked up, the made-up fleet from its own) and `hidden(id)`.

### A plane's destination

A plane's destination row (`destination` in `GET /api/object/<id>`) now shows the
airport its route is planned to, when its feed holds one
(`infra.plane_destination`): kind `airport`, the distance and time left
at its speed, `planned: true`, never a "two-way" or "as sent" line; its
"from" is the departure airport. Under it: "Planned route, may be out of
date" (the route databases keep a flight number's usual route, which a
given day's flight may not fly), and the line drawn to it is said not to
be the flight path (`place:show` `from.plane: true`). A click on it flies there, as a ship's destination
does. In live mode a route is known only
after that plane's details were opened once (adsb.fi's route look-up);
the card says so plainly ("... by their planned route (of 12 with a known route)", or "No route is known for the
  14 planes within 100 km: a plane's route is read when its details are opened, and not every flight has one.").

### The window

- **The switches.** The ninth and tenth switches of the left toolbar,
  under Hazards: "Ports" (an anchor, key **O**, tip "Show or hide ports:
  their names, and a card with the ships and planes near and the ships
  heading there") and
  "Airports" (a plane over a runway, key **A**, tip "Show or hide airports:
  outlines, runways, names, and a card with the planes arriving and
  leaving"); the value is the number of marks drawn, "zoom in" below zoom
  4, "no lists" or "unreadable". The line under them now says "1 more
  later". The toolbar's own height still chooses its steps (see "Hazard
  filters", measured again for ten): names beside the switches where the
  inside of the toolbar is 62.75rem high or less (a window of 890 pixels
  at 1366 wide without the ribbon, 985 at 1920), every row lower at 38.6rem,
  and smaller signs and lettering at 32.6rem, so that all ten and the line
  under them fit from 560 pixels high up at every width, the ribbon on or
  off.
- **Not downloaded yet**: with no place lists, a switch says "no lists",
  and the map notes once "Port and airport lists not downloaded yet.
  Download them in Settings, Data, Place lists."
- **The marks** (`src/infra.ts`, an underlay of the fleet's deck.gl
  overlay, as the cameras): a port is a ring sized by its class with a
  dark rim; an airport a small plane sign from a canvas atlas; their names
  are SDF text. Ships and planes are drawn above them and win the pointer
  (`fleetFirst`), and they share `fleet.ts`'s one picking pass. Why not
  MapLibre symbols: those cannot lie under deck.gl's canvas, so a click on
  a port's name could never reach a ship moored in front of it.
- **Names** are given room when the map comes to rest, never per frame
  (`chooseLabels` in `src/infralogic.ts`): the larger places first; a name
  never overlaps another name, nor the mark of a place as large or larger;
  an airport whose name has no room keeps its code; a name with no room is
  left out, its mark stays. While the camera follows a ship or plane the
  map never rests (its `moveend` comes every frame): the names are then
  placed again only with the `view` event (at most four times a second),
  and when the marks and words chosen are the ones drawn already the drawn
  rows are kept, so deck.gl builds nothing again. A ship's or plane's name
  that would cross a port's or airport's name is left out (`fleet.ts` asks
  each underlay's `nameBoxes()`, worked out again from where the map puts
  them, each time it places its own names, twice a second), so the place's
  name stays readable in a busy harbour; the ships' marks still lie on top.
- **Pointing** at a mark shows the hover card with its name, "Port" or
  "Airport", its code, and "Click for details" (`infra:hover`), also where
  its name is not drawn.
- **Asking**: for the view plus a quarter on each side, again only when
  the view leaves the box asked for, on a new whole zoom, or when the last
  answer said `more`. Nothing below zoom 4. At most one ask every 400 ms,
  and one waiting is never put off again (while the camera follows, the
  view changes four times a second: a wait begun anew each time never
  ended, and the marks along the way never came). After a failed ask it is
  tried again after 10 s, sooner when the view moves.
- **Airport outlines and runways** (Airports on): three MapLibre layers on
  the street map's own source (`basemap`), added to every style
  (`addToEveryStyle`): `infra-aerodrome-fill` and `infra-aerodrome-line`
  (land of kind `aerodrome`, from zoom 6) and `infra-runways` (roads of
  kind_detail `runway`, from zoom 8), in a tone taken from the style's
  land colour, before `hazardAreasBefore` (under the borders and place
  names). Each style is built with the Airports switch as the engine last
  said it, so they show after a new start or a reload with Airports
  remembered; a switch while a style is still loading is set once its
  layers are there. Ports have no outline: the lists hold no port areas.
- **The card** (`src/ui/infrapanel.ts`, the details panel's form `infra`):
  sign, title, kind; where; the facts; runways; planes and ships near (or
  "Switch Planes on to see ..." when off); Arriving and Leaving, or
  "Ships heading here" for a port, each row a button that selects that
  ship or plane (the one already tracked too: the panel goes back to it,
  as it does when that ship or plane is chosen again on the map or in
  the search, from a camera, race or hazard card as well); a row's facts
  wrap onto more lines rather than lose the distance and altitude at
  their end; when a list is filled again the keyboard stays on the same
  row, else on the row now in its place, else on the card; the weather when Weather is on; cameras and news near,
  each a button; **Wikipedia** and **Website**, which the engine opens;
  the boards sentence; the credits. Every text is put in with
  `textContent`. It is asked again every 10 seconds and when a layer
  changes; it closes when its layer goes off, with Esc, or when another
  form takes the panel.
- **Across the 180 degree line and on the globe**: the engine's box may
  have west greater than east; deck.gl draws the marks on each world copy;
  on the ball what lies behind it is neither drawn nor picked.

**Where it lies**: the outlines lie with the hazard outlines, under the
borders and place names; the marks lie in deck.gl's canvas above the
hazards and under the news, the cameras, the ships and planes. The ring of
the place on its card is drawn above the ships.

### Settings

- `ports_on`, `airports_on`: true or false, default false. The layer was
  on when last switched; the page switches it on again at start, as
  Hazards (`hazards_on` is no longer the only layer remembered).

### Bus events

| Event | Sent by | Meaning |
|---|---|---|
| `infra:select` | infra, ui | `{id, kind, name} | null`: show that place's card; it closes the camera, race and hazard cards, and they close it |
| `infra:hover` | infra | `{id, kind, name, code, x, y} | null`: pointer over a mark; the hover card shows its name and code |
| `infra:shown` | infra | `{ports, airports, lists}`: how many marks of each are drawn, and the lists' state, for the switches |

For tests the page has `window.__maats.infra`: `on()`, `lists()`,
`marks()` (each drawn, with where it is on the page and whether its name
shows), `held()`, `outlines()` (a promise: the outline layers in the map
and where they lie), `asked()` (the requests made), `rebuilt()` (how often
the drawn rows were built anew) and `nameBoxes()` (where the names drawn
lie); `window.__maats.fleet.labelBoxes()` gives where the ships' and
planes' names lie.

### `--source fake` and `--source none`

The made-up place list has five airports (Harjuvik Testfield Airport
`QQHV`/`QHX`, large, where the made-up fleet's Helsinki flights land and
leave; Testhaven, Koskela Field, Ulvak at 179.78 E and Sedna Cove Airstrip
at 179.70 W, the last two across the 180 degree line) and five Natural
Earth ports of every size. The addresses of three airports are made
unfit on purpose (a host only like Wikipedia's, http, a name and password,
a port, a backslash) and are never offered. With `--source none` the lists are "none".

### Files

| Part | Files |
|---|---|
| Engine | `engine/infra.py` (new); `engine/app.py` (routes, open, the plane's destination); `engine/placedb.py` (`airport_info`, `runway`, `runways_known`); `engine/news/store.py` (`near`); `engine/sources/` (`base.py`, `adsbfi.py`, `digitraffic.py`, `openwaters.py`, `fake.py`); `engine/protocol.py`, `engine/config.py`; `engine/data/fake_places.json`; `tools/get_places.py` (`runways.csv`) |
| Window | `src/infra.ts` (the map), `src/infralogic.ts` (checking, the zoom rule, names' room, words; tested without a browser in `src/infralogic.test.ts`), `src/ui/infrapanel.ts` (the card); changed: `protocol.ts`, `api.ts`, `bus.ts`, `net.ts`, `main.ts`, `placelogic.ts`, `places.ts`, `settingslogic.ts`, `tourlogic.ts`, `ui/details.ts`, `ui/index.ts`, `ui/layers.ts`, `ui/shortcuts.ts`, `ui/hovercard.ts`, `fleet.ts` and `layers.ts` (the ships' names give way), `index.html`, `styles.css` |
| Tests | `tests/engine/test_infra.py` (the zoom rule, the box across the 180 degree line, the 300 cap and spreading, links, the cards' counts, Arriving and Leaving, hidden planes, ships heading there, the routes and settings, the lists not there, the codes of a view read in a few queries from a file built before this round, each source's credit); `tests/engine/test_get_places.py` (`runways.csv`, `airport_info`, a damaged `runways.csv` left out alone); `tests/window/ports.test.mjs` |

### Tests

`ports.test.mjs` runs against the engine with `--source fake` in a scratch
data folder of its own (a copy of the test map pack, deleted afterwards):
the two switches, O and A, nothing asked while off, under Hazards and its
Filter row, the toolbar at 1000 by 560, 1366 by 768 and 3840 by 560 among
others; ports by zoom and remembered over a new start;
airports, their codes and names, and the outlines under the names and
borders; the airport card (facts, runways, planes, Arriving and Leaving,
the engine opening its pages, its rows within the card, the keyboard kept
on a row when the list is filled again, the tracked plane's row giving
the panel back to it); the hover card on a mark without its name; the port
card, its planes line and its rows selecting their ships; the outlines
after a reload with Airports remembered; asking on while the camera
follows a ship, the drawn rows kept meanwhile; the ships' names giving way
to a port's name; the 180 degree line and the globe; the frame times with and without
the two layers, at rest and panning; and switched off, everything gone, no
page-policy violation, nothing leaving this PC, no page error. Nothing is
staged in it: `POST /api/open` goes to the engine, whose made-up lists
note the address and open nothing. Its screenshots go to
`tests/artifacts/ports/`.

## Rendering rules

- Ships and planes are deck.gl layers over MapLibre (`MapLibreOverlay`), fed
  from typed arrays. Never a MapLibre GeoJSON source for the fleet. On the
  globe the same overlay draws them on the ball (see "Globe").
- **Letters on the map** (added 4 December 2026). Every outlined (SDF)
  deck.gl TextLayer spreads `SDF_TEXT` of `src/glyphs.ts` into its props:
  the font and deck.gl's `_getFontRenderer`, a renderer of our own. deck.gl
  keeps ONE picture of letters ("font atlas") per font, weight and
  settings, shared by every TextLayer that has them (the ships' names, the
  warm-up label and the place on show share one), so every such layer must
  draw letters the same way. Why: deck.gl 9.4.2 sets aside room for a letter
  by its own measure while @mapbox/tiny-sdf 2.3.0, which draws it, crops
  the drawing to the ink; a letter whose ink starts left of the pen ("j")
  spilled into the next letter's room and was drawn over ("Djibouti" read
  "D", a mark and the stem of a "k"; so did "y" and "z", "0" and "/"), and
  every letter lost the gap before its ink. The renderer draws each letter
  once with tiny-sdf and measures it from that very drawing
  (`glyphRoom` in `src/glyphlogic.ts`): the room is the drawing, a letter
  whose ink starts right of the pen gets that gap as empty columns, and one
  whose ink starts left of the pen stands at the pen and moves the pen on
  by as much more (its tail no longer tucks under the letter before;
  nothing is cut or overlaps). Names are put in one fixed form first
  (`drawableText`, NFC: an accent typed as a separate mark joins its
  letter). Latin with accents, Greek, Cyrillic, Chinese and Japanese are
  drawn letter by letter (the browser picks a font of this machine for a
  letter Segoe UI lacks). Writing that letters drawn one by one cannot show
  (`needsShaping`: Arabic, Hebrew and other right-to-left scripts, the
  Indian and South-East Asian scripts, marks left separate, emoji) is drawn
  for the place on show as ONE picture by the browser (`wordsPicture`, an
  IconLayer `place-label-picture`, same box, same place), which joins and
  orders it as any page does. Ships' names and race tags are plain ASCII and
  never need that. The camera counts (not outlined, figures only) keep
  deck.gl's own drawing. Tests: `src/glyphlogic.test.ts`, and
  `tests/window/placesearch.test.mjs` "l" (reads deck.gl's picture of
  letters back for made-up names with every letter a to z and A to Z, the
  digits, accents, Greek, Cyrillic, Chinese and Japanese: no two rooms
  overlap, each holds its letter as the browser draws it, each stands where
  the font puts it) and "m" (Arabic, Hebrew, Devanagari as a picture).
- Below zoom 8.5: dots, 3 to 6 px across, coloured by class. From zoom 8.5:
  oriented shapes (ship outline scaled to `size_m` when close enough to
  matter; each plane its own shape, scaled to its wingspan, see "Plane
  shapes"), and from zoom 9 name labels for what is in view.
  A shape is never drawn shorter than a smallest size, which is 9 px for a
  ship where shapes begin and grows to 18 px three zoom levels further in
  (planes 20 to 26 px since 5 December 2026; 16 to 22 px before): with real
  traffic, 18 px shapes at zoom 7 ran together into bands of colour.
- Small sets (the selected trail, bookmarks) may use ordinary MapLibre layers.

## Tests

- `tests/engine`: pytest, no network. The weather maps (`test_wxmaps.py`, see
  "Weather maps": NOAA played by a stand-in with made-up GRIB2 fields written
  by `tests/helpers/gribmaker.py`). Token and Origin rules, byte ranges,
  layer switching, the fake source, message shapes, the camera sources and
  routes, the weather, the photo look-up (`test_photos.py`: the four photo
  services are played by one stand-in on this PC; every registration, name
  and address in it is made up), the news (`test_news_rules.py`: the item,
  the tags, the place matcher, RSS and Atom; `test_news_sources.py`: every
  source and the polite queue against a stand-in on this PC;
  `test_news_more_sources.py`: UKMTO, EASA and the Panama Canal feed of
  4 December 2026, and the nineteen feeds of 7 December 2026, against a
  stand-in, every incident, bulletin and headline made up;
  `test_news_area.py`: "News for an area", its keywords, its matching and
  its route, with the made-up place list;
  `test_news_store.py`: pacing, back-off, one story once, the ceiling, the
  opt-in switch (`news_on`);
  `test_news_api.py`: the routes and the websocket with the made-up news;
  every headline in them is made up and every publisher lives on an example
  host), the market figures (`test_markets.py`: the figure, the readers of
  the ECB's file, the stand-by's answer and the Fed's page, the three
  sources and the store against a stand-in on this PC, and the Brent page
  shared with the news; `test_markets_api.py`: the route, the sixth layer
  and the websocket with the made-up figures; every number in them is made
  up), the race standings (`test_race_standings.py`: the rows, the Jolpica
  F1 results against a stand-in on this PC, the pacing and the rule of
  asking only while the layer is on and a race is on now or just finished;
  every driver and team in it is made up, see "Live race standings"),
  the page's policy, and that a made-up key shows up in
  no answer, message, log line or file. Installing (see "Installing"):
  `test_window_minimised.py` (the window's "minimised" handed to the engine
  through a stand-in pywebview, the message on the websocket, harmless
  before and after the engine serves), `test_youtube_rules.py` (the setting
  `youtube_note_ok`: default, saved, kept, only true or false; a stream
  marked Made For Kids never offered; every shipped stream says whether it
  is), the stream checker in `cameras/test_sources_ports-airports-links.py`
  (oEmbed answers read, each failure in words, only what passed recorded,
  the oEmbed address and the honest User-Agent with no cookie, and a whole
  run, `--write` included, against a stand-in session: no network), `test_install.py` (the version in one place, `engine/install.py` against
  stand-in program folders and a stand-in registry, `run.py` without a
  console: the log file with a made-up key blanked out, each message box
  played by a stand-in, the icon, and the map tool starting a console
  program from a windowless Python for real: it gets no window),
  `test_make_release.py` (a tiny stand-in repository, Python and package
  set: only the app's files known to git go in, the deny list, the pins,
  unsafe archives, the zip, its UTC dates and its checksum, a package with
  no licence text stops the build; no download; and the real release page
  build, every package's section a whole licence text),
  `test_install_script.py` (`install.ps1` and `uninstall.ps1` run by
  Windows PowerShell with every place in pytest's scratch folder and a
  throwaway registry key under `HKCU\Software\MAATS-tests`, deleted
  afterwards; also a folder held by another program, an empty leftover
  folder, uninstall started from inside the program folder, a shortcut
  of the same name that opens something else, a reinstall through the swap
  code that clears what a cut-off update left, and an uninstall that clears
  it too, the updater's copy in `%TEMP%` included, never a folder outside
  it). The one-button update
  (round 3): `test_updatejob.py` (a stand-in GitHub download host on
  127.0.0.1 serving made-up release zips: a good one, a checksum or digest
  that differs, a digest missing, a download bigger than said or cut short,
  a redirect elsewhere, a start address not the project's, too little disk,
  a disk that fills while downloading or unpacking, a busy GitHub, no
  checksum line, unsafe paths and device names, a link, too much data, a
  zip Windows cannot write, the wrong version, a partial program; a second
  window refused while one holds the lock, two windows at once, an app that
  does not close, the process ended at once after closing for the update,
  the tidy-up of what a cut-off swap left; the route's refusals, the
  question while a map downloads, the
  made-up job, the ok-file and the remembered failure), `test_updater.py`
  (the swap for real in pytest's scratch folder with a stand-in app started
  by this PC's Python: a good update and the tidy-up at the next start, a new
  version that never connects or ends at once rolled back with the old one
  started again, a folder held by another program tried again then left as
  it was, a file held in the new copy waited for with the program folder in
  place all along, the new copy taken hold of between the two renames, the
  app that does not end, every overlap with the data folder
  refused, the entry in Settings > Apps under a throwaway key, Install's
  copy, and that it needs only the standard library). The real feeds are tested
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
  `livecams.test.mjs` (in a data folder of its own, screenshots to
  `tests/artifacts/livecams/`) does the same with five made-up cameras (one with an owner's player, as
  Windy's) and
  a stand-in page for YouTube's player answered inside the test: the crimson
  and its outline sampled from the drawn pixels on all five map looks, "Live" in
  the hover card, no frame before Play, the player's size at three window
  sizes with nothing over it (`elementFromPoint` at 49 points, the hover
  card and a right-toolbar tooltip kept off it), and each way it stops
  (Stop, the panel closing, the window hidden, the engine's "minimised"
  message, the News tab, the Settings panel) with no restart 1.5 s later;
  a second play after a Stop while something moved is still looked at
  every frame; an owner's player (Windy's) keeps its place against a late
  picture and stops when hidden, minimised or covered;
  the note before the first stream (shown once at Play, with no frame
  before its Play; Not now fetches and saves nothing; agreed is saved, plays
  at once after a reload; Settings shows it again and can ask again), the
  links to YouTube's Terms and Google's Privacy Policy (`target="_blank"`;
  a click opens a new window, answered by a stand-in, and the app window
  stays where it is), the frame's sandbox, and `widget_referrer` with no
  `origin` in the player's address;
  no breach of the page's policy (`securitypolicyviolation`).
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
  `newsmap.test.mjs` runs against the engine's own made-up news and its
  made-up crowd of pins (`POST /api/test/news {"crowd": n}`), in a scratch
  data folder of its own (a copy of the test map pack, deleted afterwards):
  the level of detail, the topics, "Show on map" while tracking, read pins
  on all four map styles and with reduced motion, and the frame times.
  Nothing is staged in it. Its screenshots go to `tests/artifacts/newsmap/`.
  `newsicons.test.mjs` runs against the engine's own made-up news and a
  made-up crowd whose pins carry every symbol in turn, in a scratch data
  folder of its own (a copy of the test map pack, deleted afterwards): each
  kind's glyph on its circle (its dark pixels, and how far apart every two
  glyphs are), every glyph on every severity's colour (a crowd of 108), the
  severity colours unchanged, the contrast of glyph to dot
  and of dot to map measured on all four map styles, reduced motion, the
  hover card, the item view and the list's signs, the legend, the sinking
  marker, the atlas painted once, and the frame times with a crowd of 200.
  Nothing is staged in it. Its screenshots go to `tests/artifacts/newsicons/`.
  `races.test.mjs` runs in the `Asia/Tokyo` time zone, in a scratch data
  folder of its own (a copy of the test map pack, deleted afterwards): the
  seventh switch, the eight markers of the nine made-up races and their
  looks (also with reduced motion), the hover card, the race form with Tokyo
  times, the Watch button, the credits group, the map note, the layer off,
  all four map styles at 1920x1080 and 1366x768 and the form at 1000 px.
  The engine answers everything itself; only `POST /api/open` is answered
  inside the test, so that no tab opens. Its screenshots go to
  `tests/artifacts/races/`.
  `settings.test.mjs` runs against the engine's own Settings routes (keys,
  storage, the place-list job) with made-up keys only, in a scratch data
  folder of its own (a copy of the test map pack, deleted afterwards, so
  that the keys.json and settings.json it makes land nowhere else). It
  fails at once if the engine does not answer `GET /api/keys`. One thing
  only is answered inside the test: `POST /api/open` with `{"folder": ...}`
  or `{"link": ...}`, because the engine would otherwise open Explorer or
  a browser tab on the PC; the body the page sent is checked there. Its
  screenshots go to `tests/artifacts/settings/` and never show a key box
  with text in it.
  `tour.test.mjs` starts the engine with `--source fake --tour` (the only
  window test that sees the first-open tour), in a scratch data folder of
  its own (a copy of the test map pack, deleted afterwards), and a second
  engine with an empty folder for the fresh install without a map. Only
  `POST /api/open` is answered inside the test; the body the page sent is
  checked there. It also listens for `securitypolicyviolation` events.
  Its screenshots go to `tests/artifacts/tour/`.
  `planeicons.test.mjs` runs against the engine's own made-up fleet and its
  made-up flight line ("Plane shapes"), in a scratch data folder of its own
  (a copy of the test map pack, deleted afterwards), with the browser's
  garbage collector within reach for the heap. Staged inside the test, each
  marked where it is used: a plane as an older engine sends it, two planes
  alone over the Atlantic for the sizes, and 10,000 made-up planes for the
  frame times. It listens for `securitypolicyviolation` events. Its
  screenshots go to `tests/artifacts/planeicons/`.
  `globe.test.mjs` runs against the engine's own made-up world in a scratch
  data folder of its own (copies of the test pack and the made-up terrain
  pack, deleted afterwards): the Globe button and G, the setting kept over a
  reload, deck.gl's drawing against the map's by picking, the far side, the
  line behind the ball, hover, tracking and Center, the weather maps at the
  date line and both poles, every look, and the frame times flat and on the
  ball (see "Globe"). Staged inside the test: `POST /api/open`, and a ship's
  destination on the far side put on the map through the bus. It listens
  for `securitypolicyviolation` events. Its screenshots go to
  `tests/artifacts/globe/`.
  `daynight.test.mjs` runs against the engine with `--source fake` (its
  made-up city lights) in a temporary data folder of its own (copies of the
  test pack and the made-up terrain pack, deleted at the end), with its own
  clock (`window.__maats.daynight.clock(ms)`), so that where it is night is
  known: Day and night ("Day and night") on every look, at the 180 degree
  line, on the ball, with the weather card's time, and its frame times.
  Only `POST /api/open` is answered inside the test, and once, marked where
  it is used, the lights' answer is made to fail to see it asked for again.
  It listens for `securitypolicyviolation` events, notes every blob: or
  data: address the page makes and how often it asks for the lights. Its
  screenshots go to `tests/artifacts/daynight/`.
  `hazards.test.mjs` runs against the engine with `--source fake` (its
  made-up hazards) in a scratch data folder of its own (a copy of the test
  map pack, deleted afterwards): the Hazards switch, the symbols, the zoom
  rule, the warnings' outlines, the card and "Show on map", the 180 degree
  line, the globe, an alert flashing once, the Settings switches and the
  frame times (see "Natural hazards", "Tests"). Nothing is staged in it.
  It listens for `securitypolicyviolation` events. Its screenshots go to
  `tests/artifacts/hazards/`.
  `hazardfilters.test.mjs` runs against the engine with `--source fake`
  (its made-up hazards of every kind and severity) in a scratch data
  folder of its own: the Filter button and the folded block, kinds
  unticked and ticked (symbols, outlines, tracks, picking, the count),
  None and All, how serious, what flashes, the card that stays, the
  setting over a reload, the globe and the 180 degree line, and the frame
  times (see "Hazard filters", "Tests"). Nothing is staged in it. It
  listens for `securitypolicyviolation` events. Its screenshots go to
  `tests/artifacts/hazardfilters/`.
  `markergroups.test.mjs` runs against the engine with `--source fake` in
  a scratch data folder of its own; the engine's news and hazards messages
  are held back and the test hands the page made-up ones of its own, so
  that what lies on one spot is known: hazards and news close together as
  one group with a count, its ring menu and picking, the filters and
  topics, "+N more", the keyboard, zooming in, the globe, a camera group
  beside one, and the frame times (see "Natural hazards",
  "Hazards and news close together: groups"). Its screenshots go to
  `tests/artifacts/markergroups/`.
  `ports.test.mjs` runs against the engine with `--source fake` (its
  made-up place list and fleet) in a scratch data folder of its own: the
  Ports and Airports switches, the marks by zoom, the names' room, the
  airport outlines, both cards, the 180 degree line, the globe and the
  frame times (see "Ports and airports on the map", "Tests"). Nothing is
  staged in it. It listens for `securitypolicyviolation` events. Its
  screenshots go to `tests/artifacts/ports/`.
  `toolbars.test.mjs` runs against two engines with `--source fake`, in
  scratch data folders of their own (one with the test map and the made-up
  terrain map, one empty): the right toolbar fits whole, the gear and the
  "later" line in sight above the ribbon, on both sides of every step's
  edge (see "The right toolbar's steps", "Tests"). Nothing is staged in
  it. Its screenshots go to `tests/artifacts/toolbars/`.
  `areanews.test.mjs` runs against the engine with `--source fake` (its
  made-up news of two areas and the made-up place list) in a scratch data
  folder of its own: the button "Look for news in this area" on the flat
  map across the 180 degree line, inland and on the globe, the list and the
  circles, the way back, and the frame times (see "News for an area",
  "Tests"). Nothing is staged in it. It listens for
  `securitypolicyviolation` events. Its screenshots go to
  `tests/artifacts/areanews/`.
  `racestandings.test.mjs` runs against the engine with `--source fake`
  (its made-up live table and final result) in a scratch data folder of
  its own: the live table changing, the final result, the line of a series
  with no timing that may be shown, the form at 1000 pixels, the layer
  switched off, and the frame times (see "Live race standings", "Tests").
  Only `POST /api/open` is answered inside it. It listens for
  `securitypolicyviolation` events. Its screenshots go to
  `tests/artifacts/racestandings/`.
- The real feeds themselves are checked by hand (`npm run live-window`, or a
  throwaway script): pictures of real positions stay in `tests/artifacts/`.

## Phase 0 is done when

1. `python run.py` opens the window in under 3 seconds with nothing on the map
   and both toolbars visible.
2. With a real pack installed, the map draws from disk in `ops`, `dark`,
   `light` and `neon`, with labels, and no request leaves the machine.
3. Switching Ships and Planes on (fake source) shows thousands of objects that
   glide without jumping, at 60 frames a second or the screen's rate.
4. Hover shows a card; click follows the object, shows its trail and opens the
   docked details panel.
5. The engine tests and the window tests pass, and the screenshots look right.
