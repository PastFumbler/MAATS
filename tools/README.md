# tools

## get_pack.py

Downloads a map pack and the fonts and map symbols into the Planitir - MAATS data
folder. What packs are, their sizes and the licences: [docs/PACKS.md](../docs/PACKS.md).

Python standard library only. Windows 64-bit only. Run it with the project's
own Python:

```
.venv\Scripts\python.exe tools\get_pack.py --maxzoom 10
```

| Argument | Meaning |
|---|---|
| `--maxzoom N` | Deepest zoom to store, 0 to 15. Needed unless `--assets-only`. |
| `--dry-run` | Print the pack's size and free disk space, download no map data. |
| `--assets-only` | Fetch only the fonts and map symbols. |
| `--home <folder>` | Data folder. Default: `MAATS_HOME`, else `%LOCALAPPDATA%\MAATS`. |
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
4. Downloads with `pmtiles extract <url> <file> --maxzoom=N` into
   `<data>\packs\world-zN.pmtiles.part`, printing a progress line every 15
   seconds, and renames it to `world-zN.pmtiles` only when it is complete.
5. Fetches the fonts and symbols as one zip from `protomaps/basemaps-assets`
   (commit pinned in the script) and unpacks exactly the files the map styles
   use into `<data>\packs\assets\`.

Things worth knowing:

- An installed pack is never overwritten. Delete the file to fetch a fresh one.
- Only one pack download runs at a time (`packs\download.lock`, which Windows
  removes when the tool ends).
- Stopping or killing the tool also stops the download. A half-finished
  `world-zN.pmtiles.part` may stay behind; the next run for that zoom replaces
  it, or you can delete it.
- Download speed from the host varies a lot. On the day this was written the
  same connection saw anything from 0.25 to 10 MB a second.
- The tool's own requests carry a User-Agent naming MAATS (`MAATS-get-pack/0.1`). The requests made
  by `pmtiles` itself (the map data) carry that tool's own User-Agent, which
  cannot be changed; it uses four connections for one download.
- When @protomaps/basemaps is upgraded, re-check the font and symbol names at
  the top of the script against the new version.
