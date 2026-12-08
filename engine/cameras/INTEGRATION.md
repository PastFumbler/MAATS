# Cameras: how the camera engine was wired in (a record)

Kept as a record of the step that connected `engine/cameras/` to the rest of
Planeteer - MAATS, and of what was checked live then. The contract today is
`docs/ARCHITECTURE.md`, "Cameras". What follows was written before that step,
for whoever would connect it. The camera engine
is finished and tested on its own (`tests/engine/cameras`, 252 tests, no
network). Nothing outside `engine/cameras/` and `tests/engine/cameras/` has
been touched: `engine/app.py`, `engine/protocol.py`, `engine/config.py`, the
window, the README and `docs/ARCHITECTURE.md` know nothing about cameras yet.

Checked live on 1 December 2026 (see "What was checked live" at the end).

## 0. Since then: the engine side is wired in (2 December 2026)

Sections 2 to 4 below are done in `engine/app.py`, `engine/protocol.py`,
`engine/config.py` and `engine/policy.py`, with these differences from what
they propose:

- "Open in browser" is `POST /api/open` with body `{"camera": "<id>"}`
  (answer 204), not `POST /api/camera/<id>/open`. It opens the camera's
  `url` when the mode is `link` (as section 3 says), else its `page`. (For a
  day it opened `page` first, which for every OpenStreetMap link camera is
  the map's own entry about the node, not the webcam; fixed on 2 December.)
- `GET /api/cameras` answers `{"cameras": [...markers], "more": bool, "min_zoom": 9}`
  (since 8 December 2026 also `"first_zoom": 5`: see below).
- `GET /api/camera/<id>` renames three keys for the window: `source` is the
  source's label (the id is `source_id`), `still_url` is `still`. For a
  YouTube stream `credit` starts with the channel ("YouTube channel: ...").
- `cameras_near` is `[[id, name, km, mode], ...]`, up to 5 within 10 km.
- The TfL key setting is not built.
- New: a source that is asked per view instead of as one list (`ViewSource`
  in `base.py`; `sources/windy.py`, which exists only with the user's own key
  in `<data folder>/keys.json`). The store asks it through `look(bbox, zoom)`
  and `describe_fresh(id)`.
- New: `--source fake` has made-up cameras (`fake.py`), `--source none` has
  no camera source at all. Only `--source live` uses the sources below.
- The page's Content-Security-Policy is built in `engine/policy.py`, the one
  place to adjust it. It takes only `img-src` and `frame-src` from the
  store: live video is not played yet, so its hosts are not let in.
- A marker carries the camera's name as a sixth value, so the window's hover
  card asks nothing.
- Windy: a camera asked for less than four minutes ago is answered from
  memory (`FRESH_FOR` in `sources/windy.py`).

On 8 December 2026:

- Each source has a `min_zoom` (9 by default, in `base.py`). The hand-picked
  YouTube list has 5: from zoom 5 `GET /api/cameras` answers that list's
  streams only (`store.query(bbox, limit, zoom)` reads them from the
  source's own few cameras, not the whole grid), from zoom 9 every camera,
  below 5 nothing. The answer says both: `"min_zoom": 9, "first_zoom": 5`.
- `more_about(camera)` is on every source now, not only on a view source:
  its keys join the detail record. The YouTube list sends `runs_it`
  (`owner`, `channel` or `unknown`), `operator` (a short name) and
  `delay_min` (whole minutes the owner delays the video on purpose, or
  null); `GET /api/camera/<id>` carries the three (null for every other
  source). A value that is not sound becomes `unknown` or null, never a
  guess.
- Windy: the frame is always Windy's own time-lapse player (day, else month,
  year or lifetime) on `webcams.windy.com`. A camera's `live` player is never
  framed and never makes the camera a live one: it is `live_link` in the
  detail record (https only, through `links.why_not`), which the window
  offers as "Open the live stream in your browser". Windy's credit links to
  `https://www.windy.com/webcams` and stands once: right under its picture
  and player when its time-lapse player is there, else under Credit.

After a review the same day:

- `GET /api/camera/<id>` also carries `same_place`: the cameras within 16 m,
  for the many masts with several views at one position (3,450 of the 9,838
  picture cameras share a position with another). The window draws one
  marker per spot and lists the views in the panel.
- `links.py` refuses more: directories of unsecured cameras and search
  engines for open devices (`DIRECTORY_SITES`), names that stand for any
  number (`nip.io`, `localtest.me`), more home-connection and tunnel names,
  a password in the question part, more built-in camera paths, and a page
  that wraps an address which is one of these. A user name alone in the
  question part is NOT refused: ASFINAG's 147 official pages carry
  `user=webcamstartseite`.
- The local server checks `Host` and `Origin` on every route and reads only
  `application/json` bodies; `Keys.redact` also finds a key as JSON writes it.

Tried in the real WebView2 window the same day (the window side is built):
the policy gave no violation with every layer on; pictures showed from
London, Finland, Hong Kong, British Columbia, Toronto (the PNG labelled
JPEG draws), Iceland, Queensland (and its second picture a minute later) and
Windy; one YouTube stream played at `youtube-nocookie.com` in a sandboxed
frame on `http://127.0.0.1`; Windy's player loaded in its frame; "Open in
browser" opened a Luxembourg camera's page in the PC's default browser.
What is still untried is in `docs/KNOWN-ISSUES.md`; where section 9 below
says "not tried in the window", read it with that list.

## 1. What exists

27 sources, found automatically by `all_sources()`. With the default set
switched on the store holds **21,109 cameras**: 9,838 still pictures, 690 live
video (Iowa), 30 YouTube streams (33 since 8 December 2026) and 10,551 link-only markers.

| id | what | cameras | shown as | default |
|---|---|---|---|---|
| `fi` | Finland road weather cameras | 2,276 | picture | on |
| `us-alertca` | ALERTCalifornia hilltop cameras | 1,258 | picture | on |
| `us-iowa` | Iowa DOT | 1,250 | 560 pictures, 690 live video | on |
| `ca-bc` | DriveBC, British Columbia | 1,045 | picture | on |
| `hk` | Hong Kong | 1,013 | picture | on |
| `us-austin` | City of Austin | 824 | picture | on |
| `gb-tfl` | London (TfL JamCams) | 804 | picture | on |
| `is` | Iceland | 499 | picture | on |
| `es-madrid` | Madrid | 357 | picture | on |
| `ca-toronto` | Toronto | 336 | picture | on |
| `ca-calgary` | Calgary | 221 | picture | on |
| `us-ashcam` | USGS Ashcam, Alaska (119 FAA airfields) | 196 | picture | on |
| `au-qld` | Queensland | 135 | picture | on |
| `us-aviationwx` | AviationWX airfields | 106 | picture | on |
| `us-buoys` | NOAA buoy cameras | 63 | picture | on |
| `es-basque` | Basque Country (Bizkaia only) | 60 | picture | on |
| `us-glerl` | NOAA Great Lakes | 39 | picture | on |
| `us-iem` | Iowa Mesonet | 31 | picture | on |
| `fr-lyon` | Lyon | 15 | picture | on |
| `youtube` | hand-picked live streams: ports, airports (from zoom 5) | 33 | YouTube player | on |
| `osm` | OpenStreetMap `contact:webcam` | 9,901 (371 hidden as doubles) | link | on |
| `ca-qc` | Quebec 511 | 683 | link | on |
| `ca-vancouver` | Vancouver | 221 | link | on |
| `lu` | Luxembourg (CITA) | 94 | link | on |
| `au-nsw-maritime` | NSW harbour entrances | 23 | link | on |
| `es-dgt` | Spain DGT | 1,982 | picture | **off: opt-in** (owner's decision, legal notice) |
| `au-nsw` | New South Wales roads | 251 | picture | **off**: its pictures do not load (see section 9) |

Not in the list: Wikidata (built in `sources/wikidata_links.py`, `SOURCES = []`,
see section 9) and Singapore (not built).

## 2. `engine/protocol.py` and `engine/config.py`

- Add `"cameras"` to `LAYERS` (off by default, like the others) and to the
  window's `protocol.ts`.
- Camera sources have one state more than feeds: `"stale"` (an older list is
  shown because the last fetch failed). The window's source-state type and
  the status strip need it.
- Two new settings, both lists of source ids, validated against
  `{source.id for source in all_sources()}`:
  - `cameras_on`: opt-in sources the user switched on. Default `[]`. Today
    the opt-in ids are `es-dgt` and `au-nsw`.
  - `cameras_off`: default sources the user switched off. Default `[]`.
- Optional, private (add to `PRIVATE_KEYS`, never sent to the window):
  `tfl_app_key`, the user's own free TfL key. London works without it.

## 3. `engine/app.py`

```python
from .cameras import CameraStore, all_sources

self.camera_sources = all_sources()
self.cameras = CameraStore(home / "cameras", self.camera_sources,
                           switched_on=self.settings.values["cameras_on"],
                           switched_off=self.settings.values["cameras_off"])
self.cameras.on_change = ...     # schedule the existing status broadcast; it is called from the event loop
```

Making the store contacts nothing and reads no file.

- **Layer switch.** In `_switch("cameras", on)`: `await self.cameras.start()`
  or `await self.cameras.stop()`. `start()` returns at once; lists arrive in
  the background (about 40 s the very first time, 1 s from the cache after
  that). Call `stop()` at shutdown too: it closes the store's own session.
- **Status.** Append `self.cameras.status()` to `sources` in `_status()`.
  Each entry has the usual keys (`id`, `label`, `kind` = `"cameras"`,
  `state`, `detail`, `count`, `age`, `credit`, `link`, `credit_detail`) plus
  `error`, `licence`, `default_on`, `enabled`. `age` is seconds since the list
  was fetched (hours or days, not seconds as for feeds).
- **Settings changed.** When `cameras_on` or `cameras_off` change:
  `self.cameras.set_switches(on, off)`.
- **TfL key**, if the setting is built:
  `next(s for s in self.camera_sources if s.id == "gb-tfl").set_key(key)` at
  start and on change. It only affects the next list fetch.

### Routes

| Route | Answer |
|---|---|
| `GET /api/cameras?bbox=west,south,east,north&zoom=z` | `[] ` when the layer is off or `zoom < 9`; else `[c.marker() for c in store.query(bbox, 500)]`. A marker is `[id, lat, lon, mode, kind]`. `west > east` means the box crosses the 180 degree line; the store handles it. A bad `bbox` gives `[]` from the store, answer 400 if you prefer. |
| `GET /api/camera/<id>` | `store.describe(id)` or 404. The camera record (`id, source, name, lat, lon, kind, mode, url, refresh_s, direction, bearing, extra, page, still`) plus `source_label`, `credit`, `credit_link`, `licence`, `list_fetched` (seconds since 1970). |
| `POST /api/camera/<id>/open` (body `{"what": "url" \| "page"}`) | For "open in browser". Look the camera up by id and open **its stored** `url` (mode `link` only) or `page` with `webbrowser.open`. Never accept an address from the window. 404 if unknown. For mode `youtube` open `page` (the watch page). |

Camera ids look like `c:fi:C0150301` and are safe in a path as they are
(letters, digits, `. _ ~ -` and the two colons).

**No picture relay is needed.** Every picture checked live came back as
`image/jpeg` from the host the source declares and shows in a plain image
tag. Do not build `GET /api/camera/<id>/image` now. (If `au-nsw` is ever
wanted while its host answers "unavailable" pages, a relay would not help
either: there is no picture behind it.)

**Cameras near a ship or plane.** `store.near(lat, lon, km, limit)` gives
`[(Camera, km), ...]`, nearest first, for `"cameras_near": [[id, name, km], ...]`
in `GET /api/object/<id>` (5 km for a ship, 15 km for a low plane, as the
research sketched). It answers `[]` while the layer is off.

## 4. The page's Content-Security-Policy

The page has no Content-Security-Policy today. The camera layer needs one,
because it is what keeps the window from loading a picture from anywhere but
the named services. `store.page_policy()` gives the camera part, ready to
join with spaces:

```python
policy = self.cameras.page_policy()      # every known source, opt-in ones included,
                                         # so switching one on needs no page reload
```

| Directive | From the store, on 1 December 2026 | Add yourself |
|---|---|---|
| `img-src` | the 22 entries below | `'self' data: blob:` (the map's own needs) |
| `media-src` | `https://video2.iowadot.gov:8888 https://video3.iowadot.gov:8888 https://video4.iowadot.gov:8888` | `blob:` (hls.js plays through a blob) |
| `connect-src` | the same three Iowa entries (hls.js fetches the video itself) | `'self'` and the page's own websocket |
| `frame-src` | `https://www.youtube-nocookie.com https://www.youtube.com` | nothing |

`img-src` entries:

```
https://api.aviationwx.org                 us-aviationwx
https://atmsqf.iowadot.gov                 us-iowa (stills)
https://avo-volcview.wr.usgs.gov           us-ashcam
https://cameras.alertcalifornia.org        us-alertca (redirects stay on this host)
https://cameras.qldtraffic.qld.gov.au      au-qld
https://cctv.austinmobility.io             us-austin
https://data.livetraffic.com               au-nsw (opt-in)
https://download.data.grandlyon.com        fr-lyon
https://etraffic.dgt.es                    es-dgt (opt-in)
https://informo.madrid.es                  es-madrid
https://mesonet.agron.iastate.edu          us-iem
https://opendata.toronto.ca                ca-toronto
https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/    gb-tfl (the folder, not Amazon's whole host)
https://tdcctv.data.one.gov.hk             hk
https://trafficcam.calgary.ca              ca-calgary
https://weathercam.digitraffic.fi          fi
https://webcams.transport.nsw.gov.au       au-nsw (opt-in)
https://www.bizkaimove.eus                 es-basque
https://www.drivebc.ca                     ca-bc
https://www.glerl.noaa.gov                 us-glerl
https://www.ndbc.noaa.gov                  us-buoys
https://www.vegagerdin.is                  is
```

Take the lists from `page_policy()`, not from this file: they follow the
source files. The policy must also cover everything the page already does
(scripts, styles, workers, map tiles from the engine), so build it once, load
the real window and look at the console before trusting it. Iowa's video is
on port 8888: an entry without the port would not match.

Hosts the **engine** itself asks, each at most once a day (most once a week,
OpenStreetMap once a month), for the README's list of named services:

```
tie.digitraffic.fi  cameras.alertcalifornia.org  services.arcgis.com (Iowa)
catalogue.data.gov.bc.ca  static.data.gov.hk  data.austintexas.gov  api.tfl.gov.uk
gagnaveita.vegagerdin.is  informo.madrid.es  ckan0.cf.opendata.inter.prod-toronto.ca
data.calgary.ca  avo-volcview.wr.usgs.gov  data.qldtraffic.qld.gov.au  api.aviationwx.org
www.ndbc.noaa.gov  api.euskadi.eus  www.glerl.noaa.gov  mesonet.agron.iastate.edu
data.grandlyon.com  postpass.geofabrik.de (then overpass-api.de if that fails)
ws.mapserver.transports.gouv.qc.ca  opendata.vancouver.ca  www.cita.lu
opendata.transport.nsw.gov.au
opt-in only: nap.dgt.es  data.livetraffic.com
```

YouTube is contacted only by the window, and only when the user opens a
stream. Link-only pages are never contacted by Planeteer - MAATS at all.

## 5. The window

Markers: ask `GET /api/cameras` when the view settles and the layer is on,
nothing below zoom 5, only the hand-picked live streams from 5 to 9. `mode` and `kind` are in the marker, so the symbol can
differ (a picture, a play sign, an arrow out; road, city, port, airport,
weather, other). `bearing`, where a camera has one, is only in the full record.

Details panel, by `mode` (one camera at a time, nothing saved):

- **`image`**: `<img referrerpolicy="no-referrer">`, loaded again every
  `refresh_s` seconds while the panel is open (add a `?t=` or `&t=` counter),
  never faster; when `refresh_s` is null, do not reload. When the picture
  fails to draw, say "no picture just now", not an error: owners answer a
  missing picture in odd ways. Do not preload pictures for markers
  (AviationWX allows 2,000 requests a day per user, pictures included).
- **`hls`** (Iowa only): `hls.js` on a `<video>`; `hls.js` is not in the
  window's packages yet. If it cannot play, show `still` as an image
  (reload every 300 s) instead. Not tried in WebView2.
- **`youtube`**: `url` is not an address. 11 characters: frame
  `https://www.youtube-nocookie.com/embed/<url>`. `UC` + 22 characters:
  frame `https://www.youtube-nocookie.com/embed/live_stream?channel=<url>`
  (both with `autoplay=1` and `widget_referrer=https://github.com/PastFumbler/MAATS`
  since 7 December 2026: see docs/ARCHITECTURE.md, "The note before the
  first stream").
  The frame must send a Referer (`referrerpolicy="strict-origin-when-cross-origin"`,
  never `no-referrer`). Show `extra` ("YouTube channel: ...") as the credit
  and `page` as "Open on YouTube". Say who runs the camera from `runs_it`
  and `operator` ("Run by the Port of Rotterdam"; "Run by StreamTime Live,
  not by the port"; "Who runs this camera is not known"), and `delay_min` as
  "The video runs about 10 minutes behind real time"; all as text only. **Must be tried in the real window**: a
  page on `http://127.0.0.1` may be refused by the player, and nothing here
  could test that.
- **`link`**: no picture. Name, credit and a button "Open at the owner's
  page" that calls `POST /api/camera/<id>/open`. Never navigate the window
  or a frame to the address. Say once that Planeteer - MAATS has not checked these pages.

With every camera show `credit` (linked to `credit_link`) and `licence`. For
`is` and `fr-lyon` the terms ask for a date beside the credit: show the day of
`list_fetched`. `page`, when present, is a second link ("More at the owner").

Settings: a "Camera sources" list from `/api/state` `sources` with
`kind == "cameras"`: label, count, state, and a switch that edits
`cameras_on` (when `default_on` is false) or `cameras_off`. Show `licence`
beside the opt-in ones; for `es-dgt` it explains why it is off.

## 6. Credit lines (exact wording, as in the source files)

| id | credit | licence |
|---|---|---|
| `fi` | Source: Fintraffic / digitraffic.fi, license CC 4.0 BY | CC BY 4.0 |
| `us-alertca` | ALERTCalifornia \| UC San Diego | CC BY-NC-ND 4.0: free app only; switch off in any paid version |
| `us-iowa` | Iowa DOT | CC BY 4.0 |
| `ca-bc` | Contains information licensed under the Open Government Licence – British Columbia | OGL British Columbia |
| `hk` | Traffic Snapshot Images, Transport Department, Hong Kong. Credit: the Government, the Relevant Organisations and DATA.GOV.HK | DATA.GOV.HK terms (they include an indemnity: one line in the README) |
| `us-austin` | City of Austin | public domain |
| `gb-tfl` | Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data © and database rights [2019] | TfL Open Data licence |
| `is` | Icelandic Road and Coastal Administration (Vegagerðin), road webcams (vefmyndavélar), CC BY 4.0 (+ date) | CC BY 4.0 |
| `es-madrid` | Ayuntamiento de Madrid | CC BY 4.0 |
| `ca-toronto` | Contains information licensed under the Open Government Licence – Toronto. | OGL Toronto |
| `ca-calgary` | Contains information licensed under the Open Government Licence – City of Calgary. | OGL Calgary |
| `us-ashcam` | Credit: U.S. Geological Survey. Airfield cameras: FAA. | public domain |
| `au-qld` | State of Queensland (Department of Transport and Main Roads) | CC BY 4.0 |
| `us-aviationwx` | Weather data from AviationWX.org | free with this credit |
| `us-buoys` | NOAA National Data Buoy Center | public domain |
| `es-basque` | Open Data Euskadi, Basque Government (Eusko Jaurlaritza): traffic cameras. Pictures: Bizkaiko Foru Aldundia (BizkaiMove) | CC BY 4.0 |
| `us-glerl` | NOAA GLERL | public domain |
| `us-iem` | Iowa Environmental Mesonet of Iowa State University | public domain |
| `fr-lyon` | Métropole de Lyon (+ date) | Licence Ouverte 2.0 |
| `youtube` | Live on YouTube; each stream belongs to the channel named with it (the channel is in `extra`) | YouTube's own player only |
| `osm` | © OpenStreetMap contributors (link to openstreetmap.org/copyright) | ODbL |
| `ca-qc` | Ministère des Transports et de la Mobilité durable du Québec (Québec 511) | CC BY 4.0 |
| `ca-vancouver` | Contains information licensed under the Open Government Licence – Vancouver | OGL Vancouver |
| `lu` | CITA / Administration des Ponts et Chaussées | CC0 for the list |
| `au-nsw-maritime`, `au-nsw` | Transport for NSW | CC BY |
| `es-dgt` | DGT (Dirección General de Tráfico) | opt-in: legal notice says personal and private use |

Always read them from `status()` or `describe()`; this table is for the
README and `docs/ARCHITECTURE.md`.

## 7. Documents to update

`docs/ARCHITECTURE.md` and `README.md`: the layer, the three routes, the
camera id form `c:<source>:<id>`, the marker form, the cache at
`<data folder>/cameras/<source id>.json`, the two settings, the named hosts
(section 4), the credits (section 6). Say that Planeteer - MAATS shows only what the
owner already publishes, stores no picture, and that link markers open pages
Planeteer - MAATS has not checked.

## 8. Things to know

- **Doubles.** A link-only camera within 30 m of a picture, video or stream
  camera of another source is left out of `query`, `near` and `get` (371 of
  OpenStreetMap's today). Its source's `count` still says what the list holds.
- **Too many in view.** `query` keeps the same cameras every time and
  prefers the ones shown inside Planeteer - MAATS over link-only ones.
- **Packaging.** `all_sources()` finds files with `pkgutil`; a frozen build
  must keep that working and must include `sources/youtube_streams.json`.
- **Tests.** `tests/engine/conftest.py` imports `engine.app`, so the camera
  tests cannot even be collected while `app.py` is broken.
- **Upkeep.** `python -m engine.cameras.tools.check_streams` re-checks the
  YouTube list before each release: one request per stream to YouTube's
  public oEmbed address only (since 7 December 2026: no watch page, no
  channel page, no cookie), about 30 requests in half a minute. oEmbed says
  whether a video may be embedded and whose it is, not whether it is live
  or Made For Kids: those are checked by hand on YouTube
  (docs/ARCHITECTURE.md, "Keeping the list"). A failed stream is never
  removed for you.

## 9. What is left, honestly

- **Nothing was shown in a browser or the Planeteer - MAATS window.** "Loads" means
  HTTP 200, an `image/*` content type and picture bytes, fetched by Python.
  First job of the window step: one picture per source, one Iowa video and
  one YouTube stream in the real WebView2 window.
- **`au-nsw` (251 cameras) is off.** Every picture asked for on 1 December
  (three by its builder, four in this check, about an hour apart) came back as a 307-byte web page "temporarily
  unavailable", status 200. To switch it in later: `"default_on": True` in
  `sources/nsw_traffic.py`, and the two tests that name it.
- **Wikidata (606 link markers) is not switched in.** Wikimedia answers Planeteer - MAATS's
  downloader with HTTP 403 (seen again in this check). Their policy wants a
  contact address in the User-Agent, and Planeteer - MAATS has none until the project has
  a public home (`PROJECT_URL` in `engine/__init__.py`). Then: add
  `"User-Agent"` to `headers` in `sources/wikidata_links.py`, try once, set
  `SOURCES = [WIKIDATA]`, change `test_wikidata_is_not_switched_in_yet` and
  the count of 27 in `test_cameras_together.py`.
- **Basque Country shows 60 of about 390 cameras** (Bizkaia). The other four
  owners' picture servers refused or did not answer; add a host to
  `PICTURE_HOSTS` in `sources/basque.py` once its pictures are seen to load.
- **Vancouver, Luxembourg and NSW harbours are link-only**, though the
  research hoped for pictures or a frame. A `frame` mode does not exist.
- **Singapore is not built** (8 cameras, picture address changes at every
  capture).
- **Iowa live video was never played.** The playlists answer (HTTP 200, a
  real playlist, cross-origin allowed); no segment was fetched.
- **Toronto sends PNG pictures labelled `image/jpeg`.** Browsers show that;
  not tried in the window.
- **YouTube positions are approximate** (set by hand at the place each
  stream names).
- **OpenStreetMap comes from Postpass** (Geofabrik); its terms were not
  read. The Overpass fallback has never completed through Planeteer - MAATS's own code.
- **Reload intervals** for Austin, Toronto, Calgary, Ashcam, Great Lakes and
  several European sources are estimates from one or two pictures.
- A camera that dies stays on the map until its list is fetched again (a day).

## What was checked live (1 December 2026, from this PC)

One start of the real store with every source switched on, in an empty
scratch folder; then two pictures per source; then a second start.

| id | cameras | list: time, size, requests | two pictures (type, size, age) |
|---|---|---|---|
| `us-alertca` | 1,258 | 0.5 s, 739 kB, 1 | image/jpeg 136 and 279 kB, under 1 min; one redirect, same host |
| `us-austin` | 824 | 1.3 s, 868 kB, 1 | image/jpeg 284 and 142 kB, 4 min |
| `us-aviationwx` | 106 | 0.5 s, 152 kB, 1 | image/jpeg 163 and 63 kB, 1 min |
| `es-basque` | 60 | 38.5 s, 108 kB, 25 | image/jpeg 19 and 31 kB, 2 to 5 min |
| `ca-calgary` | 221 | 7.7 s, 80 kB, 1 | image/jpeg 85 and 117 kB, 1 min |
| `ca-bc` | 1,045 | 1.6 s, 258 kB, 1 | image/jpeg 100 and 50 kB, no date sent |
| `fi` | 2,276 | 0.4 s, 466 kB, 1 | image/jpeg 74 and 273 kB, 3 to 4 min |
| `us-glerl` | 39 | 0.6 s, 54 kB, 1 | image/jpeg 363 and 301 kB, 8 and 18 min |
| `hk` | 1,013 | 0.7 s, 405 kB, 1 | image/jpeg 9 and 8 kB, 2 to 4 min |
| `is` | 499 | 0.7 s, 138 kB, 1 | image/jpeg 25 and 43 kB, 3 and 8 min |
| `us-iowa` | 1,250 | 2.8 s, 788 kB, 2 | stills image/jpeg 11 and 48 kB, 4 to 6 min; 2 playlists HTTP 200 on port 8888, their stills 2 min old |
| `us-iem` | 31 | 1.3 s, 16 kB, 1 | image/jpeg 62 and 57 kB, 3 min |
| `gb-tfl` | 804 | 0.5 s, 1,146 kB, 1 | image/jpeg 17 and 15 kB, 2 min |
| `lu` | 94 | 0.2 s, 67 kB, 1 | link-only: never fetched |
| `fr-lyon` | 15 | 0.3 s, 10 kB, 1 | image/jpeg 152 and 358 kB, no date sent |
| `es-madrid` | 357 | 0.4 s, 239 kB, 1 | image/jpeg 151 and 172 kB, 5 min |
| `us-buoys` | 63 | 0.4 s, 12 kB, 1 | image/jpeg 82 and 93 kB, no date sent |
| `au-nsw-maritime` | 23 | 2.1 s, 10 kB, 1 | link-only: never fetched |
| `au-nsw` (off) | 251 | 1.2 s, 102 kB, 1 | **text/html, 307 bytes: not a picture**, both |
| `osm` | 9,901 | 2.0 s, 5,321 kB, 1 (Postpass) | link-only: never fetched |
| `ca-qc` | 683 | 2.1 s, 456 kB, 1 | link-only: never fetched |
| `au-qld` | 135 | 1.4 s, 73 kB, 1 | image/jpeg 10 and 9 kB, 1 min |
| `es-dgt` (opt-in) | 1,982 | 0.3 s, 3,756 kB, 1 | image/jpeg 78 and 33 kB, 4 to 5 min |
| `ca-toronto` | 336 | 1.4 s, 278 kB, 1 | image/jpeg (really PNG) 116 and 118 kB, 7 to 8 min |
| `us-ashcam` | 196 | 1.5 s, 579 kB, 1 | image/jpeg 98 and 25 kB, 31 and 2 min |
| `ca-vancouver` | 221 | 3.0 s, 73 kB, 3 | link-only: never fetched |
| `youtube` | 30 | shipped file, 0 requests | checker: 30 of 30 live and embeddable |

All 27 lists arrived in 39 s (three sources at a time; the Basque list's 25
small pages set the pace). Second start on the same folder: 1.3 s, **no
request at all**, the same 23,160 cameras (21,109 with the default set).
Boxes: London 682, Helsinki 79, Vancouver 339, Hong Kong 861, Sydney 144
(141 of them `au-nsw`), across the 180 degree line in the Aleutians 52, in
the south Pacific 510; each answered in under a millisecond.
`Access-Control-Allow-Origin: *` was sent with pictures by Finland, DriveBC,
Hong Kong, Madrid, AviationWX, Iowa Mesonet and Ashcam, and with Iowa's
playlists; the others send none, which an image tag does not need.
