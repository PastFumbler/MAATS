# Map packs

Planeteer - MAATS draws its map from files on your own disk, so the map works with no
internet connection and no map server is contacted while you use the app
(unless you were given a map pass for a MAATS server: see "Maps from your
MAATS server" below).
Those files are called packs. They are large, so they are not part of this
repository: you download them once, yourself, with the Download buttons of
Settings → Data → Map library (or by hand with a small tool).

## What a pack is

A pack is one `.pmtiles` file holding the whole world as vector map data
(the Protomaps basemap, made from OpenStreetMap). The Operations look, and the
names, borders and streets of the Satellite, Terrain and Seabed looks, are
drawn from the same file, so changing the look costs no extra space.

A pack is cut at a "deepest zoom". You can still zoom in past it; the map
just gets coarser instead of sharper.

| Deepest zoom | Size | What you see sharply |
|---|---|---|
| 5 | 15 MB | Continents and countries (used by the automated tests) |
| 8 | 0.6 GB | Countries, coastlines, big cities |
| 10 | 3.8 GB | Regions, large ports and airports |
| 11 | 8 GB | Ports, airports, rivers, towns |
| 12 | 17.9 GB | Town streets, harbour shapes, smaller airports |
| 13 | 36 GB | Harbour basins, runways, main streets |
| 14 | 69 GB | Every street, piers, taxiways |
| 15 | 140 GB | Buildings |

Sizes were measured in December 2026 and grow slowly as OpenStreetMap grows.
They are the publisher's (powers of 1000); the Map library writes them the
way Windows does (the 8 GB map shows as 7.56 GB). The Map library offers
zoom 8, 10, 11, 12 and 13 ("Basic", "Standard", "Detailed", "Very detailed",
"Street level"); the others can still be cut by hand.

Next to the packs live the fonts and map symbols (about 18 MB). Without them
the map has no labels.

## Getting a pack

In the app: **Settings → Data → Map library**, press **Download** on a map.
A progress bar shows the bytes, the speed and the time left; Cancel throws
away what arrived; the map uses the new pack at once. **Installed · Remove**
deletes it again. The README's "Maps" section has the details.

By hand, which is what the button runs (Windows 64-bit and the project's
Python environment):

```
.venv\Scripts\python.exe tools\get_pack.py --pack world-z10 --dry-run
.venv\Scripts\python.exe tools\get_pack.py --pack world-z10
.venv\Scripts\python.exe tools\get_pack.py list
```

The first line only tells you the size. The second downloads the pack and
the fonts and symbols. The third shows what is installed. `--maxzoom N`
still works (it means `--pack world-zN`). More in
[tools/README.md](../tools/README.md).

The tool refuses to start unless the disk has room for the pack plus 5 GB.
A pack is always the newest daily build; there are no partial updates, so to
refresh a pack you delete it and download it again.

## Where packs live

In the Planeteer - MAATS data folder, never in the repository:

```
%LOCALAPPDATA%\MAATS\
  packs\world-z10.pmtiles
  packs\assets\fonts\...        fonts
  packs\assets\sprites\v4\...   map symbols
  bin\pmtiles.exe               the download tool's helper
```

Set the `MAATS_HOME` environment variable, or pass `--home <folder>`, to use
another folder. To remove a pack, press Remove in the Map library (or, with
the app closed, delete its file). Beside each pack the tool writes a small
`<name>.json` saying which build it came from.

Only a vector pack is ever drawn as the street map. A picture map (satellite,
terrain, seabed) dropped into the folder is listed and never drawn in its place.
(Satellite, terrain and seabed maps of the Map library are drawn as their own
looks; the satellite maps, `satellite-z9.pmtiles` and `satellite-z10.pmtiles`,
are VersaTiles' pictures copied unchanged on this PC by
`tools/make_satellite.py`; the seabed maps, `seabed-z6.pmtiles` and
`seabed-z7.pmtiles`, are converted on this PC from GEBCO's grid by
`tools/make_seabed.py`. While either downloads,
`<id>.source.part` and `<id>.download.json` stay in `packs\` for Resume.
The tectonic plates are one small file, `plates-pb2002.geojson`.)

## Credits and licences

- **Map data: © OpenStreetMap contributors**, under the Open Database
  License (ODbL), <https://www.openstreetmap.org/copyright>. Planeteer - MAATS shows this
  credit on the map.
- **Basemap: Protomaps**, <https://github.com/protomaps/basemaps>. The daily
  world file is published as an ODbL "produced work" that needs the
  OpenStreetMap credit. It also contains Natural Earth data (public domain).
  The Protomaps style code Planeteer - MAATS uses is BSD 3-Clause licensed.
- **Fonts: Noto Sans** (Regular, Medium, Italic, Devanagari), under the SIL
  Open Font License 1.1. The licence text is saved next to the fonts as
  `packs\assets\fonts\OFL.txt`.
- **Map symbols**: from Protomaps' `basemaps-assets`, derived from the
  MIT-licensed Tangram icons, <https://github.com/tangrams/icons>.
- **pmtiles tool**: go-pmtiles by Protomaps, BSD 3-Clause.
- **Sea floor: GEBCO** (public domain), <https://www.gebco.net/>: "Sea
  floor: GEBCO Compilation Group (2026) GEBCO_2026 Grid
  (doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). Not for navigation."
  Shown on the map while the sea floor is drawn. Depths are for looking, not
  for navigation. Downloaded from the public copy on Source Cooperative
  (`data.source.coop`), never from GEBCO's own host.
- **Satellite pictures: VersaTiles**, <https://versatiles.org/sources/>:
  "Imagery: VersaTiles (versatiles.org/sources) · Contains modified
  Copernicus Sentinel data (Sentinel-2 Global Mosaic, CC BY 4.0) · NASA
  Earth Observatory (Blue Marble)". Shown on the map while the Satellite look is on. Downloaded
  only from `download.versatiles.org` (whose robots rules allow it), never
  from its tile server; only zoom 0 to 9 or 10 of the world file, in three
  ranges. If you pass the file on, the credit must go with it.
- **Tectonic plates: PB2002**, Open Data Commons Attribution License 1.0,
  <https://github.com/fraxen/tectonicplates>: "Plate boundaries: Bird
  (2003), data by Hugo Ahlenius, Nordpil and Peter Bird, ODC-By 1.0". Shown
  on the map while the plates are drawn. If you pass the file on, the
  credit must go with it.

## Maps from your MAATS server

The owner of a MAATS server can give a map pass to the people they choose
(Settings → Your keys → Server maps). With one, the street map and
Satellite can come from that server a little at a time, without a pack, and
up to 1 GB or 2 GB of them is kept on this PC (the Map library's block
"From your MAATS server"). These are not packs: nothing is added to the
`packs` folder, apart from the map's fonts and symbols (`packs/assets`),
which the street map from the server needs ("Fetch fonts and symbols"). A
pack on this PC that is as sharp as the server's map is always used first,
and the packs are drawn at once whenever the server cannot be reached.
Without a street pack the map is then blank, so the block offers to
download Basic. Each map keeps its own credit and licence, as the server
gives them. More in the README.

## Honest notes

- **This repository redistributes nothing.** No map data, fonts, symbols or
  tools are stored here. Each person's copy comes straight from the
  publishers to their own PC.
- **The download host has no written terms.** The data's licence is clear,
  but the server the daily file sits on (`build.protomaps.com`) states no
  limits and no guarantee, and its documentation says addresses may change.
  So Planeteer - MAATS keeps downloads polite: only when you start one, one at a time,
  nothing refreshed in the background. If you need many copies, download
  once and copy the file.
- **The download may stop working** if Protomaps moves or renames its files.
  The tool looks up the current file name each time, which covers the daily
  renaming but not a change of host.
- **If you pass a pack on to others**, the ODbL credit to OpenStreetMap must
  go with it.
