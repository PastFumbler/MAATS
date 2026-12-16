# The MAATS server: maps (server side)

This is the contract of the small MAATS server program in `server/`. It
serves two map packs, tile by tile, to people the owner has let in. The
app's side (`engine/serverlink.py`, `engine/tilecache.py`,
`engine/mapserver.py`) is described in `docs/ARCHITECTURE.md`, "Maps from
your server"; this page is the server side only. If code and this page
disagree, fix one of them in the same change.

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
| `server/fetch_maps.py` | Fetches the two maps onto the server, by hand only ("Fetching the maps") |
| `server/requirements.txt` | The pinned packages |
| `server/deploy/` | The install kit: the install script, the services, the sudo rules, root's helpers, the web address tool and the owner's deploy script ("The install kit") |
| `tests/server/` | The tests (no internet, no server needed) |

## Where things live on the server

| Path | What |
|---|---|
| `/opt/maats/server.toml` | The settings (below) |
| `/opt/maats/secrets.env` | Secrets, readable by root only; the service manager hands them to the program at start. Nothing needs one yet |
| `/opt/maats/maps/` | The two map files and their notes files |
| `/opt/maats/maps/incoming/` | Where a new map file is made before it is swapped in by a rename |
| `/opt/maats/data/maats.db` | People, devices and daily counts |
| `/opt/maats/state/` | Small state files: the maintenance switch, the race-day list (`race-days`), the maps' rebuild recipe (`maps-recipe.json`) and the map job's lock |
| `/opt/maats/releases/<id>/` | The program's releases (the newest three), each with its own Python environment; root's, read-only for `maats` |
| `/opt/maats/current` | A link to the release that runs |
| `/opt/maats/incoming/` | Where the deploy user uploads a bundle |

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
accept_etag = ""                    # a rebuilt satellite file the owner takes ("Fetching the maps")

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
| `python -m server.admin new-key <name> --label "Laptop" --address <web address>` | The same, printed inside a map pass, `maats-pass:<web address>:<key>`: the one line the person pastes into the app (Settings, Your keys, Server maps). A web address that is not `https`, or is a bare IP address, is refused and no key is made |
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

## The install kit

Everything needed to put the program on the shared server is in
`server/deploy/`. No file there holds the server's address, a host name or a
key: those come only from the owner's private settings on the PC
(`%USERPROFILE%\.maats-server\server.json`, outside the repository, which the
deploy script reads and never writes):

```json
{"host": "<the server's address>", "key": "<full path of the MAATS deploy key>",
 "root_key": "<full path of the MAATS root key>",
 "web_host": "maats.<name>", "team_hosts": ["<the team site's names>"]}
```

Two MAATS keys: `key` logs in only as the deploy user (shipping, map jobs,
status); `root_key`, a different key, only as root (`install` and
`web-address`). So a stolen deploy key cannot reach root through the deploy
user's narrow sudo rules. Without `root_key` the deploy key is used for root
too and `deploy.ps1` warns: then the owner removes root's MAATS line between
installs. The script refuses the same key given twice.

| File | What it is |
|---|---|
| `install.sh` | Run once as root (and again after any change to the kit). Makes what is listed below and nothing else |
| `maats.slice` | The totals for all MAATS services together |
| `maats-server.service` | The program, as the user `maats` |
| `maats-packs@.service` | One map job, by hand only (`@satellite`, `@street` or `@all`); never on a timer |
| `maats.sudoers` | Installed as `/etc/sudoers.d/maats` once `visudo -cf` passes |
| `maats-release` | Root's release switch, installed as `/usr/local/sbin/maats-release` |
| `maats-team-busy` | Root's read-only check for a running team job, `/usr/local/sbin/maats-team-busy` |
| `caddy_change.py`, `maats.caddy.template` | The web address tool, `/usr/local/sbin/maats-caddy-change`, and its template |
| `server.toml` | The starting settings, written once as `/opt/maats/server.toml` and never overwritten |
| `bundle.py`, `check_bundle.py` | The bundle of a release, made and checked on the PC; checked again on the server with root's copy, `/usr/local/share/maats/check_bundle.py` |
| `deploy.ps1` | The owner's PC side: `check`, `install`, `ship`, `fetch-maps`, `stop-maps`, `status`, `web-address` (`-DryRun` shows the commands without running any) |

What `install.sh` makes:

- The user `maats`, which runs the program: no login, never in a group that
  is as good as root (`root`, `docker`, `sudo`, `admin`, `wheel`, `adm`,
  `systemd-journal`, `lxd`, `disk`, `shadow`: the script stops if it is; the
  same holds for `maats-deploy`).
- The user `maats-deploy`, for shipping releases: key login only. Its one
  login key is written with the `restrict` option in front (no forwarding of
  any kind, no terminal), in a file owned by root, so that user cannot change
  it.
- `/opt/maats` and its folders, with their owners (the table above). Only
  folders inside root's own folders: one inside a folder of `maats` (like
  `maps/incoming`) is made by `maats` itself, and a link where a folder
  should be is refused, so root never changes the owner of anything through a
  link `maats` could have put there.
- The apt package `python3.12-venv`, if it is missing.
- Root's three helpers, the template and root's copy of the bundle check, the
  three units and the sudo rules. After the sudo file is in place, the whole
  of sudo's settings must pass `visudo -c`, or the file is removed at once.

It never touches the team's folder, units or users, the web front's own
settings, the firewall, Docker, the SSH or fail2ban files, the apt settings,
`/etc/hosts` or the team's own tools, and it never edits root's login keys:
the owner adds MAATS's root key there by hand, as an extra line starting
with `restrict`. The script only reads that file, to say when the deploy key
is there too and to warn when `restrict` is missing. A test checks all of this, and the install is tried into a made-up
root folder (`install.sh --prefix <folder>` writes there and only shows the
system commands).

### SSH from the PC

Every `ssh` and `scp` of `deploy.ps1` uses `-F none -i <the MAATS key of
that user> -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes
-o UserKnownHostsFile=%USERPROFILE%\.maats-server\known_hosts
-o GlobalKnownHostsFile=<the same file> -o StrictHostKeyChecking=yes`, plus
one connection attempt and no forwarding. So only a MAATS key is ever offered
(never the team's key, and never one held by an SSH agent), the PC's own SSH
settings and its own known hosts are ignored, nothing is asked, and the server
must be the one whose host key the owner checked and wrote into that
`known_hosts` file. A failed login stops at once, with no
second try, so the server's ban on repeated failures never locks the owner's
PC out.

### What the deploy user may run as root

Exact commands only: a `*` in sudo rules also matches spaces, so it could name
other services.

| Command | What for |
|---|---|
| `/usr/local/sbin/maats-release <12 hex digits>` | Switch to a new release |
| `/usr/local/sbin/maats-team-busy` (no arguments) | Is a team job running? |
| `/usr/bin/systemctl restart maats-server.service` | Restart the program |
| `/usr/bin/systemctl --no-block start maats-packs@satellite.service` (and `@street`, `@all`) | Start a map job |
| `/usr/bin/systemctl stop maats-packs@satellite.service` (and `@street`, `@all`) | Stop a map job |
| `/usr/bin/journalctl --no-pager -n 40 -o short-iso -u maats-packs@satellite.service` (and `@street`, `@all`) | The map job's last 40 lines, for `status` |

`systemctl status` is not on the list: it works without sudo. The deploy user
is in none of the journal's groups, so the map job's own lines (what it
fetched, why it stopped) come only through the three `journalctl` lines,
never with a pager.

### Race days first

The team's live timing comes first. All MAATS services together run in
`maats.slice`, which caps them at 2 of the server's processors
(`CPUQuota=200%`) and 2 GB of memory (`MemoryMax=2G`, slowing from 1.5 GB),
256 tasks, and a low share of the processors and the disk when the team's
services want them (`CPUWeight=20`, `IOWeight=20`). The program's own unit
has the same caps, `Nice=5` and reads of at most 60 MB/s from the disk. A
map job is gentler still: `Nice=19`, at most 1 processor and 1 GB, the
lowest disk class, reads and writes of at most 40 MB/s each, and at most 6
hours. The steps of a release switch that run as `maats` (unpacking, the
check, pip) run in `maats.slice` too.

The program's unit also writes only its database and state folder, makes its
files readable by `maats` alone (`UMask=0077`), and may talk only to this
machine (`IPAddressAllow=localhost`), with the usual service hardening. Until
the first release is shipped it is skipped quietly (no restart loop after a
reboot). The map job writes only the maps and state folders and may reach
only the internet: never this machine's own services (the team's included),
the private and Docker networks or the cloud's link-local addresses; only the
local name lookup (`127.0.0.53`) is allowed.

A known limit: "this machine" for the program includes the team's own
services on `127.0.0.1` (a firewall rule for addresses cannot name ports). The
program asks nothing of them, but a break-in into it could. The later fix is
for the web front to hand the program its listening socket (systemd socket
activation), so the program itself needs no network at all; that needs a
change to the program and waits until the server is live.

### Never in the team's way

The team's jobs run one at a time under a lock file of theirs. The file stays
there between jobs, so "the file is there" says nothing, and taking it to test
it would make a team job that starts at that moment fail as busy. So MAATS
never opens, creates or takes that lock. `maats-team-busy` (root) looks the
file up read-only (its device and inode number) in the kernel's list of held
locks, `/proc/locks`: exit 0 means no team job runs, 10 means one does, 2
means it cannot tell (treated as busy). It runs before every map job (the
unit's start), inside every release switch (which waits up to 30 minutes for
a team job to end) and before every change of the web address.

## Shipping a new version

The server needs no internet for its own software: everything is fetched and
checked on the PC, then sent.

1. **The pins, once** (and again when a version in `server/requirements.txt`
   changes): `python server/deploy/bundle.py pin` on the PC, with the
   internet. It fetches the Linux wheel (CPython 3.12, x86_64) of every line
   of `server/requirements.txt` and the go-pmtiles 1.31.2 Linux zip, checks
   each SHA-256 against a second source (PyPI's own file list; GitHub's
   listed digest), and writes `server/deploy/requirements.lock` (every line
   `name==version --hash=sha256:...`) and `server/deploy/pmtiles.lock`.
   Review them, then commit them. Until they are committed, shipping refuses
   with plain words. A line without a hash is refused by the tests, by the
   bundle and by pip itself.
2. **Ship**: `deploy.ps1 ship [-Commit <rev>]`. On the PC, `bundle.py build`
   makes one tar of that commit: `server/`, the few app tools the map fetch
   uses (`tools/get_pack.py`, `cogtiff.py`, `versatiles.py`,
   `make_satellite.py`, `engine/mapcatalog.py`), the pinned wheels and the
   pinned `pmtiles` program, each checked against the commit's own pins
   (fetched into `%LOCALAPPDATA%\MAATS-server-kit` when missing). Plain files
   only: no links, owner root, line ends exactly as committed (a shell script
   or unit with CRLF is refused). Its SHA-256 is written beside it. It is sent
   as `maats-deploy` into `/opt/maats/incoming/`; the server checks the
   SHA-256 of what arrived, then `maats-release <id>` runs.
3. **The switch** (`maats-release`, root, installed by the kit and never taken
   from a release). Root never runs, imports or unpacks anything that was
   uploaded. As the user `maats`, in a fresh folder, each step a short-lived
   unit of its own in `maats.slice` (read-only system, no network, writing
   only that folder, and every process it started ends with it): unpack the
   bundle, check it again with root's copy of `check_bundle.py`, make the
   Python environment, and install the wheels with `pip --no-index
   --require-hashes --only-binary=:all:`. Then root shuts `maats` out of the
   finished folder, refuses it if a file in it has two names, and hands it
   over read-only (root's, readable by the group `maats`: folders 750, files
   640), points `current` at it, restarts the program and asks `/health` on
   its port. A release that does not answer within about three minutes is
   switched back to the one before. The newest three releases stay.

## Fetching the maps

`deploy.ps1 fetch-maps -Maps all` starts the map job on the server; `status`
shows how it goes (the job's last lines); `stop-maps` stops it (without
`-Maps`, whichever runs). It runs only by hand. `all` fetches
Satellite first, then the street map, one after the other
(`server/fetch_maps.py`):

- **Satellite**: the same download as the app's Map library: only the bytes
  of zoom 0 to 10 of VersaTiles' world file (about 9 GB), in ranges that can
  pause and resume (run the job again to carry on). The file's ETag must be
  the pinned one (the app's catalogue) before the download and still after
  it. A rebuilt file is refused, and the job says its ETag: once the owner
  has looked at it, the owner writes that ETag as `accept_etag` under
  `[maps.satellite]` in `/opt/maats/server.toml` (as root), then runs the job
  again. The file's own notes (its sources and credits, as VersaTiles wrote
  them) go into the map's notes, for the licence check. The tiles are then
  copied unchanged into the map, each checked to be a WebP picture, and the
  download is deleted. A download that can never make a map (a tile that is
  not a picture, a piece that does not fit) is thrown away, so the next run
  starts afresh.
- **Street map**: the newest build in Protomaps' build list, cut to zoom 13
  (about 36 GB) with the pinned `pmtiles` program. Its final size must be
  within 2% of what the dry run said; then `pmtiles verify`, and the header
  must say zoom 0 to 13, gzip vector tiles.

Both are made in `/opt/maats/maps/incoming/`. Only a finished, checked file
is ever renamed into `/opt/maats/maps/`: first its notes file (build, source,
the cut command, SHA-256, size), then the map. The program is then told to
look again (SIGHUP). The rebuild recipe of both maps (build, ETag, zooms,
sizes, SHA-256) is kept in `/opt/maats/state/maps-recipe.json`. A map that is
already in place from the same file (the same ETag, or the same street
build) is not fetched again.

The job refuses to start:

- at the team's quiet time, 02:00 to 05:30 UTC (start it after 05:30 UTC);
- on a race day: a line with today's UTC date (`YYYY-MM-DD`) or the word
  `now` in `/opt/maats/state/race-days`;
- when the disk would be 75% full or more at the job's peak (the download and
  the map together, for Satellite), or `/opt/maats` would hold more than
  100 GB; from 70% it warns;
- while another map job runs;
- when run by hand instead of as the map job (the job's start is what checks
  for a team job).

It looks at the clock and the race-day list again all the way through (at
least every half minute): at 02:00 UTC, or once a race day is flagged, it
stops where it is and says `PAUSED`. `stop-maps` and the 6-hour limit stop it
the same way. A satellite download carries on from there next time; a
half-made map is deleted.

It asks only `download.versatiles.org`, `build-metadata.protomaps.dev` and
`build.protomaps.com`, over HTTPS, never a live tile server, with a plain
`MAATS-maps-fetch` User-Agent. Its own requests follow a redirect only to
those hosts. The `pmtiles` program follows redirects by itself, so the street
build's address is asked first, and any redirect there is refused before
`pmtiles` gets it; the map job's unit also keeps it off this machine's
services and the private networks.

## The web address

MAATS's web address is one file on the server,
`/etc/caddy/sites.d/maats.caddy`, made from `maats.caddy.template`: the
address `maats.<name>` passing requests to `127.0.0.1:4300`, plus the HSTS
header. No log, no `encode`. `deploy.ps1 web-address` runs
`maats-caddy-change --host <the web address>` as root (`-Remove` takes it
off). The tool:

1. checks the new file against the team's rules for that folder and MAATS's
   stricter own (one site block; its address exactly MAATS's name, no
   wildcard, port or path; no team name; no catch-all; no `import`, no
   `{$...}`, no global options; requests only to `127.0.0.1` on a port from
   4300 to 4399; inside the block only `reverse_proxy` and the HSTS header),
   and checks read-only that no team job is running;
2. writes `maats.caddy.new` (a name the web front does not read);
3. checks it on its own: a scratch copy of the web front's settings without
   the folder's import line, plus an import of the new file, must pass
   `caddy validate`; if not, the new file is deleted and nothing changed;
4. renames it to `maats.caddy` and checks the whole settings; if that fails,
   the old file is put back (or the new one removed) at once;
5. reloads the web front (`systemctl reload caddy`, never a restart);
6. checks that the settings still import the folder; if not, the slot is off
   and the owner is told.

`maats-caddy-change --check <file> --host maats.<name>` runs only the rule
check.

## If the server is lost

The server holds only the two maps and the small file of access keys. Nothing
is backed up: after a rebuild of the server, the owner adds the MAATS root key
line to root's login keys again, runs `deploy.ps1 install`, ships the release,
fetches the maps again (`fetch-maps -Maps all`, with the recipe in the
owner's notes to compare) and makes new access keys for everyone
(`server.admin add-person`, then `new-key`).

## Not watched yet

The program writes "monthly traffic budget half used" (and the 90% and 100%
steps) to its log, but nothing on the server tells the owner yet: there is no
mail on the shared server and the team's status tool is theirs. It is settled
when the server goes live, with the owner. Until then
`python -m server.admin usage` shows the month against the budget.

## Testing

`python -m pytest -q tests/server` on a PC: no internet and no server. The
tests make tiny made-up map files (with leaf directories and run-length
entries), start the program on `127.0.0.1`, and check every answer above,
the keys, the limits, the log rules, the settings and that `server/` never
goes into the app's release zip. The kit's tests read the units, the sudo
rules and the scripts, run the web address rules and steps against made-up
files, build a bundle from a stand-in repository with made-up wheels, and run
the deploy script with `-DryRun` and made-up private settings. The map fetch
is tested against stand-ins of the publishers on `127.0.0.1` with a tiny
made-up satellite file and a stand-in `pmtiles`. On Linux they also parse the
shell scripts, install the kit into a made-up root folder and run the team
check against a lock held by another process.

A speed test fetches a 40-tile screen from the program on `127.0.0.1`;
`python -m server.speedtest` runs the same
test against the real files on the server (it reads the key from
`MAATS_SPEEDTEST_KEY` and only ever asks `127.0.0.1`).
