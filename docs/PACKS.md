# Map packs

Planitir - MAATS draws its map from files on your own disk, so the map works with no
internet connection and no map server is contacted while you use the app.
Those files are called packs. They are large, so they are not part of this
repository: you download them once, yourself, with a small tool.

## What a pack is

A pack is one `.pmtiles` file holding the whole world as vector map data
(the Protomaps basemap, made from OpenStreetMap). Every map style in Planitir - MAATS
(operations, dark, light) is drawn from the same file, so changing the look
costs no extra space.

A pack is cut at a "deepest zoom". You can still zoom in past it; the map
just gets coarser instead of sharper.

| Deepest zoom | Size | What you see sharply |
|---|---|---|
| 5 | 15 MB | Continents and countries (used by the automated tests) |
| 8 | 0.6 GB | Countries, coastlines, big cities |
| 10 | 3.8 GB | Regions, large ports and airports |
| 11 | 8 GB | Ports, airports, rivers, towns |
| 13 | 36 GB | Harbour basins, runways, main streets |
| 14 | 69 GB | Every street, piers, taxiways |
| 15 | 140 GB | Buildings |

Sizes were measured in December 2026 and grow slowly as OpenStreetMap grows.

Next to the packs live the fonts and map symbols (about 18 MB). Without them
the map has no labels.

## Getting a pack

You need Windows (64-bit) and the project's Python environment.

```
.venv\Scripts\python.exe tools\get_pack.py --maxzoom 10 --dry-run
.venv\Scripts\python.exe tools\get_pack.py --maxzoom 10
.venv\Scripts\python.exe tools\get_pack.py list
```

The first line only tells you the size. The second downloads the pack and
the fonts and symbols. The third shows what is installed. More in
[tools/README.md](../tools/README.md).

The tool refuses to start unless the disk has room for the pack plus 5 GB.
A pack is always the newest daily build; there are no partial updates, so to
refresh a pack you delete it and download it again.

## Where packs live

In the Planitir - MAATS data folder, never in the repository:

```
%LOCALAPPDATA%\MAATS\
  packs\world-z10.pmtiles
  packs\assets\fonts\...        fonts
  packs\assets\sprites\v4\...   map symbols
  bin\pmtiles.exe               the download tool's helper
```

Set the `MAATS_HOME` environment variable, or pass `--home <folder>`, to use
another folder. To remove a pack, delete its file.

## Credits and licences

- **Map data: © OpenStreetMap contributors**, under the Open Database
  License (ODbL), <https://www.openstreetmap.org/copyright>. Planitir - MAATS shows this
  credit on the map.
- **Basemap: Protomaps**, <https://github.com/protomaps/basemaps>. The daily
  world file is published as an ODbL "produced work" that needs the
  OpenStreetMap credit. It also contains Natural Earth data (public domain).
  The Protomaps style code Planitir - MAATS uses is BSD 3-Clause licensed.
- **Fonts: Noto Sans** (Regular, Medium, Italic, Devanagari), under the SIL
  Open Font License 1.1. The licence text is saved next to the fonts as
  `packs\assets\fonts\OFL.txt`.
- **Map symbols**: from Protomaps' `basemaps-assets`, derived from the
  MIT-licensed Tangram icons, <https://github.com/tangrams/icons>.
- **pmtiles tool**: go-pmtiles by Protomaps, BSD 3-Clause.

## Honest notes

- **This repository redistributes nothing.** No map data, fonts, symbols or
  tools are stored here. Each person's copy comes straight from the
  publishers to their own PC.
- **The download host has no written terms.** The data's licence is clear,
  but the server the daily file sits on (`build.protomaps.com`) states no
  limits and no guarantee, and its documentation says addresses may change.
  So Planitir - MAATS keeps downloads polite: only when you start one, one at a time,
  nothing refreshed in the background. If you need many copies, download
  once and copy the file.
- **The download may stop working** if Protomaps moves or renames its files.
  The tool looks up the current file name each time, which covers the daily
  renaming but not a change of host.
- **If you pass a pack on to others**, the ODbL credit to OpenStreetMap must
  go with it.
