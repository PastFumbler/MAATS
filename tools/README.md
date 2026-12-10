# tools

## get_pack.py

Downloads a map pack and the fonts and map symbols into the Planeteer - MAATS data
folder. What packs are, their sizes and the licences: [docs/PACKS.md](../docs/PACKS.md).

Python standard library only (the seabed, the satellite and the tectonic
plates are then converted by `make_seabed.py`, `make_satellite.py` and
`make_plates.py`, below, which need numpy, Pillow, pmtiles or brotli; the
satellite's measuring step needs brotli too, to read the file's block
index). Windows 64-bit only. Run it with the project's own
Python:

```
.venv\Scripts\python.exe tools\get_pack.py --pack world-z10
```

The app's **Settings → Data → Map library** runs this same tool, with
`--progress`, when you press a map's Download button; the maps it offers
are in `engine/mapcatalog.py`, which the tool reads too.

| Argument | Meaning |
|---|---|
| `--pack ID` | A map of the Map library: `world-z8`, `world-z10`, `world-z11`, `world-z12`, `world-z13` (street maps, from Protomaps); `terrain-z7`, `terrain-z8`, `terrain-z9` (terrain maps for the Terrain look, cut from Mapterhorn's world file; its first step reads only that file's 127-byte header); `seabed-z6`, `seabed-z7` (the Seabed look: only the needed parts of GEBCO's grid, downloaded in ranges and converted on this PC by `make_seabed.py`); `satellite-z9`, `satellite-z10` (the Satellite look: only zoom 0 to 9 or 10 of VersaTiles' world file, downloaded in ranges and copied into a map on this PC by `make_satellite.py`); `plates-pb2002` (the tectonic plates: two small files checked by their SHA-256, converted by `make_plates.py`). |
| `--maxzoom N` | Deepest zoom to store, 0 to 15; the same as `--pack world-zN`. One of the two is needed unless `--assets-only`. |
| `--dry-run` | Print the pack's size and free disk space, download no map data. |
| `--resume` | Only with a map downloaded in ranges (`seabed-z6`, `seabed-z7`, `satellite-z9`, `satellite-z10`): carry on an unfinished download from where it stopped, if the publisher's files are still the same ones (their ETags). Without it, an unfinished download is thrown away first. |
| `--assets-only` | Fetch only the fonts and map symbols. |
| `--home <folder>` | Data folder. Default: `MAATS_HOME`, else `%LOCALAPPDATA%\MAATS`. |
| `--progress` | Also print `@progress <done> <total> <step>` lines (the Map library's progress bar). |
| `list` | Show installed packs: zoom range, kind, size. |

It asks no questions. The last line is `SUCCESS` (exit code 0) or
`FAILED: <reason>` (exit code 1), or, for a seabed or satellite map whose download could
not go on (the connection kept dropping, or the server refused),
`PAUSED: <reason>` (exit code 3: run it again with `--resume`).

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

A seabed map (`--pack seabed-z7`, `seabed-z6`) goes differently. Its
requests are the tool's own, one at a time on one connection:

1. "Measuring": the first 256 kB of GEBCO's grid and of its Type
   Identifier grid, from their public copy on Source Cooperative
   (`data.source.coop`), read by `cogtiff.py`: the layout, and where the
   tiles of the level the map needs lie. Then the disk check: about 7.6 GB
   (seabed-z7) or 2.4 GB (seabed-z6) more while it is converted (the
   download, the tiles and the pack at once), plus 5 GB.
2. The download into `<data>\packs\<id>.source.part`, in 54 ranges
   (seabed-z7; 19 for seabed-z6), with `<id>.download.json` beside it (the
   files' addresses, ETags and sizes, the ranges and the bytes so far). Both
   stay when the tool is stopped, so `--resume` carries on, asking each file
   again (HEAD; not when the download is already whole: then it only
   converts) and every range with `If-Range` (the ETag, or the
   Last-Modified when the ETag is weak); if the files changed, it
   starts again from zero and says so. A dropped connection is tried again
   after 30 s, 2 min and 5 min, then the tool pauses (exit code 3).
3. `make_seabed.py` converts it into `<id>.pmtiles`; the download and its
   note are deleted once the map is installed (kept if the conversion is
   stopped or the disk fails, so `--resume` converts again).

A satellite map (`--pack satellite-z10`, `satellite-z9`) goes the same way,
from VersaTiles' world file of satellite pictures
(`download.versatiles.org/satellite-raster/satellite-raster.versatiles`,
1.7 TB; never its tile server):

1. "Measuring": the file's 66-byte header and its block index (about
   33 kB), read by `versatiles.py`: the layout (VersaTiles v2, WebP
   pictures, no packing) and where the blocks of zoom 0 to 9 or 10 lie.
   The ETag the download begins with is kept; if VersaTiles has rebuilt
   the file since the catalogue was measured, the tool says so in one line
   and goes on, unless the download has grown by more than a quarter (then
   it stops before any picture is fetched). Then the disk check: twice the
   download (it and the map at once), plus 5 GB.
2. The download into `<data>\packs\<id>.source.part`, in three ranges
   today (the header, the block index and one long run of blocks), with
   `<id>.download.json` beside it, exactly as for the seabed: `--resume`
   carries on with `If-Range`; an answer that is not the exact range asked
   for is never read (a stale `If-Range` is answered with the whole 1.7 TB
   file), and the download starts again from zero instead.
3. `make_satellite.py` copies the pictures into `<id>.pmtiles`; the
   download and its note are deleted once the map is installed.

The tectonic plates (`--pack plates-pb2002`) are two small files of
`github.com/fraxen/tectonicplates`, each checked against the SHA-256 the
catalogue pins, then converted by `make_plates.py` into
`plates-pb2002.geojson`.

## cogtiff.py

Reads the layout of a Cloud Optimized GeoTIFF (BigTIFF or classic, little
endian, tiled) from its first bytes: each level's size and the offsets and
byte counts of its tiles; `plan_runs` joins a level's tiles into ranges to
download, `inflate` unpacks one tile. Python standard library only; used by
`get_pack.py` and `make_seabed.py`.

## make_seabed.py

Turns what `get_pack.py` downloaded of GEBCO's grid into the seabed map:
Web Mercator, 512-pixel tiles sampled bilinearly, the land (Type Identifier
0) and anything above the sea 0 m, whole metres as terrarium colours in
lossless WebP (method 2), each zoom above the deepest the 2 x 2 average of
the one below, tiles without sea stored once, one PMTiles v3 file. Up to 4
threads, under 400 MB of memory. Needs numpy, Pillow and pmtiles
(`requirements.txt`). `get_pack.py` runs it; by hand:

```
.venv\Scripts\python.exe tools\make_seabed.py seabed-z7.source.part seabed-z7.download.json seabed-z7.pmtiles --progress
```

| Argument | Meaning |
|---|---|
| `source` | The download (`<id>.source.part`). |
| `note` | Its note (`<id>.download.json`): the files, the level and the ranges. |
| `out` | The PMTiles file to write. |
| `--maxzoom N` | Deepest zoom, 0 to 9 (default 7). |
| `--work <folder>` | Where the tiles wait while they are made (default: beside `out`). |
| `--workers N` | Threads, 1 to 8 (default 4). |
| `--delete-source` | Delete the download once the pack is written (get_pack.py does not use it: it deletes the download itself once the pack is in place). |
| `--progress` | Also print `@progress` lines ("Converting", in tiles). |

Exit code 0 done, 1 the download cannot be used, 4 memory, disk or
interrupted (keep the download and try again). A made-up grid of 10,800 x
5,400 cells to zoom 4 took 26 s on a 20-thread PC; the real seabed-z7
should take about 25 to 35 minutes on an ordinary PC.

## versatiles.py

Reads the layout of a VersaTiles v2 file from its first 66 bytes and its
block index: the zooms, the blocks (256 x 256 tiles each) and, from a
block's own tile index, where each picture lies. `needed` lists the blocks
of zoom 0 to N (refusing a file that lacks a zoom), `plan_runs` joins them
into ranges to download. Python standard library plus brotli, imported only
when an index is unpacked; used by `get_pack.py` and `make_satellite.py`.

## make_satellite.py

Turns what `get_pack.py` downloaded of VersaTiles' file into the satellite
map: every picture of zoom 0 to N copied unchanged (WebP, checked to be
one), in tile-id order, into one clustered PMTiles v3 file; a picture two
tiles share is stored once. Needs pmtiles and brotli (`requirements.txt`).
`get_pack.py` runs it; by hand:

```
.venv\Scripts\python.exe tools\make_satellite.py satellite-z10.source.part satellite-z10.download.json satellite-z10.pmtiles --maxzoom 10 --progress
```

| Argument | Meaning |
|---|---|
| `source` | The download (`<id>.source.part`). |
| `note` | Its note (`<id>.download.json`): the file, its ETag and the ranges. |
| `out` | The PMTiles file to write. |
| `--maxzoom N` | Deepest zoom, 0 to 12 (default 10). |
| `--delete-source` | Delete the download once the pack is written (get_pack.py deletes it itself once the pack is in place). |
| `--progress` | Also print `@progress` lines ("Converting", in tiles). |

Exit code 0 done, 1 the download cannot be used (damaged pictures or
layout; the half-written map is deleted), 4 memory, disk, interrupted or
brotli missing (keep the download and try again). Its reads go block by
block in tile-id order, random only within one block: fine on an SSD,
slower on a spinning disk.

## make_plates.py

Turns PB2002 (`PB2002_plates.json` and `PB2002_steps.csv`) into
`plates-pb2002.geojson`: the boundary lines joined by kind (`ridge`,
`trench`, `transform`, `convergent`; a trench with the plate on top on its
left), longitudes running on across the 180 degree line, and one name point
per plate. Needs numpy. `get_pack.py` runs it; by hand:

```
.venv\Scripts\python.exe tools\make_plates.py --plates PB2002_plates.json --steps PB2002_steps.csv --out plates-pb2002.geojson
```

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

## make_moon.py

Makes the Moon's pictures, `window/textures/moon-2k.webp`, `moon-4k.webp`
(its colours) and `moon-relief-2k.webp` (its hills and craters as a normal
map), for the globe (docs/ARCHITECTURE.md, "The Moon"), from NASA's
Scientific Visualization Studio "CGI Moon Kit"
(https://svs.gsfc.nasa.gov/4720/, public domain). Only for the people who
keep the repository: the app never runs it and never fetches anything.
Download two files of the kit by hand:

- https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_16bit_srgb_4k.tif
  (the LRO LROC WAC colour mosaic, 59 MB)
- https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/ldem_16_uint.tif
  (the LOLA elevation, 32 MB)

then, with a Python that has Pillow, numpy, `tifffile` and `imagecodecs`
(the last two are for this script only and are not in the app's
requirements: `pip install tifffile imagecodecs` into a Python of your own):

```
python tools\make_moon.py <lroc_color_16bit_srgb_4k.tif> <ldem_16_uint.tif>
```

Each map wraps round at 180 degrees so that no line shows there; the relief
fades to flat within 5 degrees of the poles. Look at the pictures before
keeping them, and keep `window/licences/nasa-moon.txt` saying what was
changed. The last line is `SUCCESS` or `FAILED: <reason>`.
