# tools

## get_pack.py

Downloads a map pack and the fonts and map symbols into the Planeteer - MAATS data
folder. What packs are, their sizes and the licences: [docs/PACKS.md](../docs/PACKS.md).

Python standard library only. Windows 64-bit only. Run it with the project's
own Python:

```
.venv\Scripts\python.exe tools\get_pack.py --pack world-z10
```

The app's **Settings → Data → Map library** runs this same tool, with
`--progress`, when you press a map's Download button; the maps it offers
are in `engine/mapcatalog.py`, which the tool reads too.

| Argument | Meaning |
|---|---|
| `--pack ID` | A map of the Map library: `world-z8`, `world-z10`, `world-z11`, `world-z12`, `world-z13` (street maps, from Protomaps); `terrain-z7`, `terrain-z8`, `terrain-z9` (terrain maps for the Terrain look, cut from Mapterhorn's world file; its first step reads only that file's 127-byte header). |
| `--maxzoom N` | Deepest zoom to store, 0 to 15; the same as `--pack world-zN`. One of the two is needed unless `--assets-only`. |
| `--dry-run` | Print the pack's size and free disk space, download no map data. |
| `--assets-only` | Fetch only the fonts and map symbols. |
| `--home <folder>` | Data folder. Default: `MAATS_HOME`, else `%LOCALAPPDATA%\MAATS`. |
| `--progress` | Also print `@progress <done> <total> <step>` lines (the Map library's progress bar). |
| `list` | Show installed packs: zoom range, kind, size. |

It asks no questions. The last line is `SUCCESS` (exit code 0) or
`FAILED: <reason>` (exit code 1).

What a normal run does, in order:

1. Fetches the `pmtiles` tool (go-pmtiles, version pinned in the script,
   SHA-256 checked) into `<data>\bin\`, unless that version is already there.
2. Reads Protomaps' build list and picks the newest daily world file.
3. Asks `pmtiles` how big the cut will be and prints it. Stops here with
   `--dry-run`. Refuses to go on if free disk space is under the pack size
   plus 5 GB.
4. Fetches the fonts and symbols, when they are not there yet, as one zip
   from `protomaps/basemaps-assets` (commit pinned in the script) and unpacks
   exactly the files the map styles use into `<data>\packs\assets\`. This
   comes before the map, so that nothing can fail once the map is in place.
5. Downloads with `pmtiles extract <url> <file> --maxzoom=N` into
   `<data>\packs\world-zN.pmtiles.part`, printing a progress line every 15
   seconds (with `--progress`, an `@progress` line every second), checks it
   with `pmtiles verify` and its header, writes `world-zN.json` (the build it
   came from; no path of your PC), and as the very last step renames the
   file to `world-zN.pmtiles`, only when it is complete.

Things worth knowing:

- An installed pack is never overwritten. Delete the file to fetch a fresh one.
- Only one pack download runs at a time (`packs\download.lock`, which Windows
  removes when the tool ends).
- Stopping or killing the tool also stops the download. A half-finished
  `world-zN.pmtiles.part` may stay behind; the next run for that zoom replaces
  it, or you can delete it (Planeteer - MAATS deletes one of a Map library map
  at its next start). A cut cannot be resumed: it starts again from zero.
- The last line is one plain sentence (`SUCCESS` or `FAILED: ...`); any
  details, such as what pmtiles said or the Python error, come on the lines
  before it. The common failures have their own sentences: no internet
  ("could not reach the map's server; ..."), an error from the server, a
  full disk, and a damaged download.
- Every `pmtiles` command the tool starts (the size check, the download and
  the check of the file) ends when the tool ends, however it ends.
- Download speed from the host varies a lot. On the day this was written the
  same connection saw anything from 0.25 to 10 MB a second.
- The tool's own requests carry a User-Agent naming MAATS (`MAATS-get-pack/0.1`). The requests made
  by `pmtiles` itself (the map data) carry that tool's own User-Agent, which
  cannot be changed; it uses four connections for one download.
- When @protomaps/basemaps is upgraded, re-check the font and symbol names at
  the top of the script against the new version.

## get_places.py

Downloads the free place lists once and builds the one search file the app
reads to turn a ship's destination text into a town and a country, to
show that place on the map, and to find places in the search box. Everything goes into `<data>\places\`, never
into the repository. The contract: docs/ARCHITECTURE.md, "Places and ship
destinations".

Python standard library only, plus the project's own `engine` package. Run it
with the project's own Python, from the repository folder:

```
.venv\Scripts\python.exe tools\get_places.py
```

| Command | Meaning |
|---|---|
| (none) | Download what is missing or older than 30 days, then build `places.sqlite`. |
| `--refresh` | Download every file again, then build. |
| `--dry-run` | Ask each file's size (one `HEAD` each; Wikidata is not asked) and say what a run would fetch. Writes nothing. |
| `--build-only` | Build from the files already in `places\raw\`. Asks nobody. |
| `list` | Say what is installed: the date, each list, the counts. Asks nobody. |

The data folder is `MAATS_HOME` when set, else `%LOCALAPPDATA%\MAATS`. The
last line is `SUCCESS` (exit code 0: everything arrived and was read),
`SUCCESS, with gaps: run the tool again later for what is missing` (exit
code 0: built, but a list, a part of Wikidata's list, or a downloaded file
that could not be read is missing; such a file is marked old, so the next run
fetches it again) or `FAILED: <reason>` (exit code 1: nothing could be built,
or another run of the tool is still going). A wrong command is exit code 2.
While it runs it holds `places\get_places.lock`, so that two runs never
write the same files.

What it fetches, one request at a time, at least 1 second apart, each naming
the app (`MAATS/<version> (desktop tracker)`; Wikidata's also the project's public
address, as Wikimedia asks):

| List | Files | Size (2 Dec 2026) | Terms |
|---|---|---|---|
| GeoNames | `cities1000.zip`, `countryInfo.txt`, `admin1CodesASCII.txt` | 11.3 MB | CC BY 4.0: the credit "GeoNames" is shown in the app's Credits panel |
| OurAirports | `airports.csv`, `regions.csv` | 13.3 MB | public domain |
| Natural Earth (tag v5.1.2) | ports, country outlines, seas (GeoJSON) | 5.1 MB | public domain |
| Wikidata | the port codes (UN/LOCODE): one question on which coded places are ports, then the list in six parts | 4.3 MB | CC0 |

Not fetched: the UN's own code file (its terms contradict themselves) and the
World Port Index (its site did not answer on 2 December 2026).

Things worth knowing:

- A whole run takes about 2 to 6 minutes, most of it waiting for Wikidata
  (2 December 2026: the eight files about 1 minute, Wikidata 50 seconds to
  5 minutes, the build about 20 seconds). The finished `places.sqlite` is about 71 MB; the
  downloaded files stay in `places\raw\` (about 38 MB), so a rebuild needs no
  internet.
- Wikidata's query service is slow and sometimes gives up (it answers 500 or
  504 after about a minute). A part that does not arrive is not asked again
  in that run; the run says which ("Port codes starting with D to E are
  missing; run the tool again later"), builds without it, and the next run
  asks only for what is missing. At most 7 Wikidata questions a run.
- A file is first written as `<file>.part` and renamed only when it is
  complete. A failed file is not asked again in that run.
- While Planeteer - MAATS is running it has `places.sqlite` open, so a new
  build is left beside it as `places-new.sqlite`; the app takes it in at its
  next start.
- `--base-url` exists only for the tests (a stand-in server on 127.0.0.1)
  and refuses any other host.
- Since 4 December 2026 the build also writes each airport's IATA and ICAO
  codes and each sea's outline box, for the search box's places
  (docs/ARCHITECTURE.md, "Place search"). A file built before still works,
  without them: `--build-only` (no internet) adds them in about 20 seconds
  (measured: 16 s, 72.3 MB).

## make_release.py

Builds the release zip, `dist-release\MAATS-windows-x64.zip`, and
`SHA256SUMS.txt` beside it (both git-ignored). The zip holds python.org's
small Python 3.14, the packages of `requirements-runtime.txt`, the app's
files known to git, the page built without source maps, and the installer
of `installer\`. Every download is checked against the SHA-256 written down
for it and kept in `dist-release\cache`. It refuses uncommitted changes
(`--allow-dirty` makes a trial), refuses the zip if anything private or for
developers got in, and ends by starting the zip's own engine once with
made-up data. Every package's licence text goes into the zip: one whose
package carries no licence file needs its project's licence in
`tools/licences/<name>.txt` (Python packages) or `window/licences/` (the
page's packages, named in `build.mjs`), or the build stops.
`--check-tag vX.Y.Z` only checks a release tag against the
version in `engine/__init__.py`. It publishes nothing. See
docs/ARCHITECTURE.md, "Installing".

## make_icon.py

Makes `planeteer.ico` next to `run.py` from the logo,
`docs/logo/planeteer-maats-logo.svg`: headless Microsoft Edge (through the
Playwright of `window\node_modules`, as the window tests use it) draws the
logo at 16, 24, 32, 48, 64, 128 and 256 pixels, and the tool packs them as
PNGs into one `.ico` (about 22 KB). Needs Node, `window\node_modules` and
Edge; nothing is downloaded. The window, the taskbar, the Start menu entry
and the page's icon all use the file. The release build makes it itself;
run it once in a developer copy to see the icon on the window too. Any
other `.ico` can take its place (`make_release.py --icon <file.ico>`).

## make_stars.py

Makes `window/src/hygstars.ts`, the bright stars of the globe's sky
(docs/ARCHITECTURE.md, "Sky and spin"), from the HYG Database v4.4 by
Astronexus (CC BY-SA 4.0). Only for the people who keep the repository: the
app never runs it and never fetches the catalogue. Download
`hyg_v44.csv.gz` by hand from
https://codeberg.org/astronexus/hyg/media/branch/main/data/hyg/CURRENT/hyg_v44.csv.gz,
then:

```
.venv\Scripts\python.exe tools\make_stars.py <path of hyg_v44.csv.gz>
```

It keeps the stars of magnitude 4.9 and brighter (the Sun left out), with
only their J2000 right ascension and declination and their magnitude,
brightest first. The file it writes is under CC BY-SA 4.0
(`window/licences/hyg-database.txt`); look at the difference before keeping
it. Python standard library only; the last line is `SUCCESS` or
`FAILED: <reason>`.
