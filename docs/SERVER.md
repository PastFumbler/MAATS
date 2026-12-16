# The MAATS server: maps (server side)

This is the contract of the small MAATS server program in `server/`. It
serves two map packs, tile by tile, to people the owner has let in. The app
side (the app asking this server for tiles) comes later; this page is the
server side only. If code and this page disagree, fix one of them in the
same change.

No real address, host name or key appears in this repository. Examples use
`maps.example.org` and made-up keys.

## In short

- One Python 3.12 program (aiohttp), one process, listening only on
  `127.0.0.1`, port 4300 (any port from 4300 to 4399 may be set; nothing
  else). A web front on the same machine (Caddy) adds HTTPS and passes
  requests on; the program never faces the internet directly.
- Two maps: `street` (the Protomaps street map made from OpenStreetMap,
  vector tiles, zoom 0 to 13) and `satellite` (VersaTiles' satellite
  pictures, WebP tiles, zoom 0 to 10). Each is one `.pmtiles` file on the
  server's disk.
- Only people the owner adds get in: each PC or laptop has its own access
  key, made by the owner's command on the server.
- Tiles go out exactly as stored: no re-encoding and no second compression.
- Nothing about where anyone looks is written down: no tile address, no
  coordinates, no key and no caller's address in any log. The database keeps
  only bytes and requests per device per day.
- The program is not part of the app: `server/` never goes into the app's
  release zip (a test checks this).

## Files

| File | What it does |
|---|---|
| `server/app.py` | The routes, the key check, the limits, the caller's address, `/health`, starting and stopping, the logging rules |
| `server/maps.py` | The map registry: the two maps, their notes files, ready or why not, reload on SIGHUP |
| `server/pmtilesread.py` | A small PMTiles version 3 reader: header, root and leaf directories (kept in memory), run-length entries, the file read with plain reads |
| `server/accounts.py` | Device keys: making them, their fingerprints, checking a key |
| `server/schema.py`, `server/store.py` | The SQLite database (WAL): tables `meta`, `account`, `device` and `usage` |
| `server/limits.py` | Rate, at-once, daily and monthly limits, and failed keys per address |
| `server/admin.py` | The owner's command: people, keys, usage |
| `server/config.py` | Reads the settings file and the secrets handed over at start |
| `server/speedtest.py` | Times one screen of tiles against the program on this machine |
| `server/requirements.txt` | The pinned packages |
| `tests/server/` | The tests (no internet, no server needed) |

## Where things live on the server

| Path | What |
|---|---|
| `/opt/maats/server.toml` | The settings (below) |
| `/opt/maats/secrets.env` | Secrets, readable by root only; the service manager hands them to the program at start. Nothing needs one yet |
| `/opt/maats/maps/` | The two map files and their notes files |
| `/opt/maats/maps/incoming/` | Where a new map file is made before it is swapped in by a rename |
| `/opt/maats/data/maats.db` | People, devices and daily counts |
| `/opt/maats/state/` | Small state files (the maintenance switch) |

Run as the `maats` user: `python -m server.app` (or
`python -m server.app --config <file>`). `MAATS_SERVER_CONFIG` may name
another settings file. A settings file named that way must be there: only
the default `/opt/maats/server.toml` may be missing (then every setting is
its default).

The database and anything else the program or the owner's command makes is
readable by the `maats` user only. The owner's command refuses to run as
root (a database made by root could not be written by the program).

## Settings (`server.toml`)

Every setting has a default; a file may leave any of them out. An unknown
name is refused, so a typing slip is caught at start.

```toml
[server]
host = "127.0.0.1"                  # the only value allowed
port = 4300                         # 4300 to 4399 only
database = "/opt/maats/data/maats.db"
state = "/opt/maats/state"
maintenance = false                 # true: the maps answer 503

[maps]
folder = "/opt/maats/maps"

[maps.street]
offered = true
file = "world-z13.pmtiles"

[maps.satellite]
offered = true
file = "satellite-z10.pmtiles"
licence_checked = ""                # e.g. "2026-12-20, owner OK"; empty = not served yet

[limits]
per_second = 40                     # tiles a second per device, steady
burst = 300                         # tiles at once per device after a quiet spell
at_once = 6                         # requests in flight per device
daily_bytes = 1500000000            # per person, a UTC day
monthly_bytes = 200000000000        # the whole server, a UTC month
failed_keys_per_hour = 20           # per caller's address
slow_hashes = 2                     # kept ready for password sign-in; unused now
```

The program refuses to start with any other host or a port outside 4300 to
4399. The settings are read at start: after changing them (recording the
licence check, say), restart the program. SIGHUP looks at the map files
again, not at the settings.

Maintenance: `maintenance = true`, or a file named `maintenance` in the state
folder (looked at every few seconds), makes every map route and `/health`
answer 503 until it is gone.

## The maps and their notes files

Each map file has a notes file next to it, named after it plus `.json`
(`world-z13.pmtiles.json`). It records where the file came from, which the
street map's licence asks for:

```json
{"build": "20261215", "source": "the publisher's file it was cut from",
 "cut": "the command that cut it", "sha256": "the file's SHA-256"}
```

`build` is required (letters, digits, `.`, `_` and `-`, at most 40). The
program does not hash 45 GB at each start; the tool that makes the file
checks the SHA-256.

A map is in one of these states:

| State | When | Tiles answer |
|---|---|---|
| ready | the file and its notes are there and readable | 200 or 204 |
| `missing` | the file or its notes file is not there | 503 |
| `damaged` | the file is not a PMTiles version 3 file of the right kind (street: gzip vector tiles; satellite: WebP tiles), its directories cannot be read, or its notes are not valid | 503 |
| `licence-check` | satellite only: `licence_checked` is empty | 403 |

A map with `offered = false` is not listed and its addresses answer 404.

At start each map's header and root directory are read; the file itself is
opened at its first tile. On SIGHUP the program looks at the files again: a
file swapped in by a rename is picked up, and the old one is closed once no
request still reads it. A file found damaged while serving is marked
`damaged` at once, and stays so after a SIGHUP until the file itself is
replaced.

Only ever put a new map file in place by renaming a finished file over the
old one, then send SIGHUP. Never copy over, write into or cut short a map
file the program has open. The file opened at the first tile must be the
very file checked at start or at the last SIGHUP: a file swapped in without
a SIGHUP is not served under the old build; its map answers 503 `damaged`
until the next SIGHUP.

## Routes (api 1)

Every answer except a tile is JSON. Every answer carries
`X-Content-Type-Options: nosniff`; the program names itself only as
`MAATS` in `Server`.

### `GET /health` (no key)

`200 {"ok": true, "api": 1, "version": "0.1.0"}` when every offered map is
ready or waiting for its licence check. Otherwise
`503 {"ok": false, "api": 1, "version": "0.1.0", "why": "missing" | "damaged" | "maintenance"}`.
Nothing secret is in it; a watcher may ask it.

### `GET /maps/v1/index.json` (key needed)

```json
{"api": 1,
 "maps": [
   {"id": "street", "kind": "basemap", "tiles": "vector", "compression": "gzip",
    "minzoom": 0, "maxzoom": 13, "tile_size": 512,
    "bounds": [-180.0, -85.0511287, 180.0, 85.0511287], "build": "20261215",
    "path": "/maps/v1/street/{z}/{x}/{y}.mvt", "ready": true, "why": null,
    "credit": "© OpenStreetMap contributors, Protomaps",
    "link": "https://www.openstreetmap.org/copyright",
    "licence": "Open Database License (ODbL) 1.0"},
   {"id": "satellite", "kind": "satellite", "tiles": "webp", "compression": "none",
    "minzoom": 0, "maxzoom": 10, "tile_size": 512, "...": "...",
    "path": "/maps/v1/satellite/{z}/{x}/{y}.webp", "ready": false, "why": "licence-check"}],
 "limits": {"per_second": 40, "burst": 300, "at_once": 6,
            "daily_bytes": 1500000000, "used_today": 52428800}}
```

`used_today` is this person's bytes since midnight UTC. A map that is not
ready still appears, with `ready: false` and `why`; its `minzoom`,
`maxzoom`, `bounds` and `build` are null while the file is missing or
damaged. `Cache-Control: no-store`.

### `GET /maps/v1/{map}/{z}/{x}/{y}.{mvt|webp}` (key needed)

`street` tiles end in `.mvt`, `satellite` tiles in `.webp`. No query is
allowed.

| Answer | When |
|---|---|
| 200 | The tile, byte for byte as stored. Street: `Content-Type: application/vnd.mapbox-vector-tile` and `Content-Encoding: gzip` (the file's own compression). Satellite: `Content-Type: image/webp`. Always `Cache-Control: private, max-age=604800`, `ETag: "<build>"` and `X-Map-Build: <build>` |
| 204 | No tile at that place (open sea at the deep zooms). The same `Cache-Control`, `ETag` and `X-Map-Build` |
| 400 `{"why": "bad-request"}` | A query, a number that is not a plain whole number, or `x` or `y` outside the zoom's grid |
| 401 `{"why": "key"}` | No key, a malformed key, an unknown, revoked or expired key, a key without the `maps` scope, or a person switched off. The same answer, with `WWW-Authenticate: Bearer realm="maats"`, every time, after the same work |
| 403 `{"why": "licence-check"}` | Satellite while its licence check is not recorded |
| 404 `{"why": "not-found"}` | An unknown map, a map not offered, a zoom outside the map's zooms, the wrong ending, and every other address or method |
| 429 `{"why": "rate" \| "daily" \| "monthly"}` | A limit (below), always with `Retry-After` in seconds |
| 503 `{"why": "maintenance" \| "missing" \| "damaged"}` | Maintenance, or the map's file is missing or damaged, with `Retry-After` |

The build is not part of the tile's address. A client keeps the build from
`index.json` and drops its stored tiles of a map when that map's build
changes; `ETag` and `X-Map-Build` say which build a tile came from.

Never served: a whole `.pmtiles` file, byte ranges of one (a `Range` header
is ignored: a tile is always sent whole, never as 206), the notes files,
folder lists, or any address not listed here.

Order of checks on a map address: maintenance (503), the key (401, or 429
after too many failed keys from one address), the device's at-once limit,
the monthly and daily limits, then the device's rate (all 429), then the
address itself (400, 404), then the map's state (403, 503), then the tile.

## Access: people, devices and keys

- The owner adds people and makes keys on the server with
  `python -m server.admin` (below). There is no sign-up page.
- A key's label (which PC it is for) is at most 60 characters, with no
  control characters.
- A key is `mts_` followed by 43 random characters (32 random bytes). It is
  shown once, when it is made, and never stored: the database keeps only its
  SHA-256 fingerprint and its last 4 characters (so the owner can tell keys
  apart).
- A key is sent only as `Authorization: Bearer mts_...`, never in an
  address.
- A device's key works while it is not revoked, its person is not switched
  off, it has the `maps` scope, and it was used in the last 90 days (a key
  unused for 90 days expires). "Last used" is written at most once an hour.
- The tables are `meta` (the schema version), `account` (a person: name,
  created, switched off, owner), `device` (one key: person, fingerprint,
  last 4 characters, label, scopes (default `maps`), created, last used,
  revoked) and `usage` (bytes and requests per device per UTC day). A later
  password sign-in adds columns and gives out the same kind of device key;
  it adds no other key table.

### The owner's command

Run on the server as the `maats` user:

| Command | What it does |
|---|---|
| `python -m server.admin add-person <name> [--owner]` | Adds a person. `--owner` marks the owner (still served when the month is 90% used) |
| `python -m server.admin new-key <name> --label "Laptop"` | Makes a key for that person and prints it once. It is not stored or logged anywhere |
| `python -m server.admin keys [<name>]` | Lists keys: id, person, label, last 4 characters, scopes, made, last used, state |
| `python -m server.admin revoke <key id>` | Revokes a key at once |
| `python -m server.admin switch-off <name>` / `switch-on <name>` | Stops or restarts all of a person's keys |
| `python -m server.admin usage` | Bytes and requests per person, today and this month, and the server's month against its budget |

Every command takes `--config <file>` like the program.

## Limits

- Per device: 40 tiles a second with bursts of up to 300, and at most 6
  requests at once. Over it: 429 `rate`, `Retry-After: 1`.
- Per person: 1.5 GB a UTC day across all their devices. Over it: 429
  `daily` until midnight UTC.
- Whole server: a monthly budget (200 GB by default). From 50% used the log
  says so once a month; from 90% only the owner is served (others get 429
  `monthly`); at 100% nobody is, until the 1st of the next month (UTC).
- Failed keys: after 20 failed key checks from one caller's address within
  an hour, a failed key from that address gets 429 `rate` instead of 401
  until the hour is over. A good key from that address still works. An IPv6
  caller counts by its /64 network. This only brakes noise (a PC with an
  old key asking again and again); it is not what stops guessing: a key's
  32 random bytes are.
- The caller's address is the last entry of `X-Forwarded-For`, which the web
  front adds, and only when the request comes from this machine; otherwise
  the connection's own address. It is kept in memory for an hour at most and
  never written.
- Counts are kept in memory and written to the database once a minute and
  at stop.
- At most 2 slow password checks at once (kept ready for password sign-in;
  nothing uses it yet).

## Privacy and logs

Tile requests show where someone is looking. So:

- The program writes no access log. Its log (to the service manager) holds
  start, stop, the maps' states, errors, the budget warnings and one line of
  counts per minute (tiles, empty tiles, refused, limited, errors, bytes).
- Never in a log: a key, a tile address, a zoom, x or y, a person's name
  next to a request, or a caller's address. Messages of the web library
  itself are cut down to a fixed line for the same reason; its messages
  about single requests (a malformed one, say) are not logged at all but
  counted among the minute's errors, so nobody can fill the log with them.
- The database keeps per device per UTC day only the number of requests and
  of bytes.
- The web front's own access log is off for the MAATS site.

## Credits and licences

| Map | Credit (the app shows it on every view of that map) | Link | Licence |
|---|---|---|---|
| `street` | © OpenStreetMap contributors, Protomaps | https://www.openstreetmap.org/copyright | Open Database License (ODbL) 1.0 |
| `satellite` | VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory | https://versatiles.org/sources/ | Open data: CC BY 4.0 (Sentinel-2 Global Mosaic) and public domain (NASA Blue Marble) |

The words are the same as the app's own map list. Tiles are sent unchanged,
with no copy protection and no extra terms. The street map's notes file
records the build and the cut command, so anyone who asks can be pointed to
the same data under the ODbL. Satellite is served only once the owner has
recorded the licence check in `licence_checked`.

## Testing

`python -m pytest -q tests/server` on a PC: no internet and no server. The
tests make tiny made-up map files (with leaf directories and run-length
entries), start the program on `127.0.0.1`, and check every answer above,
the keys, the limits, the log rules, the settings and that `server/` never
goes into the app's release zip. A speed test fetches a 40-tile screen from
the program on `127.0.0.1`; `python -m server.speedtest` runs the same
test against the real files on the server (it reads the key from
`MAATS_SPEEDTEST_KEY` and only ever asks `127.0.0.1`).
