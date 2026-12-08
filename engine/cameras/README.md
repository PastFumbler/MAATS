# Cameras: how to add a source

Read this, then `sources/finland.py` (the first real source, 60 lines).

## The parts

| File | What it is |
|---|---|
| `model.py` | The `Camera` record. `make_camera()` builds one and returns `None` for anything that cannot be shown. |
| `base.py` | The `CameraSource` interface, and `get_bytes()`: the only way a source downloads. |
| `generic.py` | `GenericSource`: one connector for plain lists (JSON, GeoJSON, CSV, KML, XML), driven by a description dict. |
| `store.py` | `CameraStore`: cache on disk, rare refresh, back-off, grid index, `query` / `near` / `get` / `status`. |
| `sources/*.py` | One file per source. Found automatically: no list to edit anywhere. |
| `links.py` | Which links are safe to offer: the check every link-only camera and every `page` goes through. |
| `tools/check_streams.py` | For a maintainer: re-checks the hand-picked YouTube streams. Planeteer - MAATS never runs it. |
| `INTEGRATION.md` | A record of how the camera engine was wired into the rest of Planeteer - MAATS (layer, routes, settings, page policy, credits), and what was checked live then. |

## Rules that are not up for discussion

- Only official, public sources with written terms. Never a site that lists
  unsecured or private cameras, never OpenStreetMap `man_made=surveillance`.
- `credit` is the exact wording the source's terms ask for.
- `hosts` lists every host name the source contacts or shows pictures from.
  `get_bytes()` refuses any other host (redirects included), and the store
  drops any "image" or "hls" camera whose address is on another host. If your
  cameras vanish, this is the first thing to check (`source.report` says why).
- An opt-in source (Spain DGT) sets `"default_on": False`.
- Lists are fetched rarely: `list_max_age` is a day unless the list changes
  more slowly still (then make it a week). Never fetch pictures in the engine.
- No keys, no personal data, no new packages. XML only through `parse_xml()`
  in `generic.py` (it refuses DOCTYPE and entities, and caps depth and size).
- Tests use hand-made samples in the exact shape of the real answer, with
  invented cameras. A saved real answer never goes into the repository.

## Adding a source: a worked example

Say the (invented) city of Somewhere publishes this at
`https://opendata.somewhere.example/api/cameras.json`:

```json
{"updated": "2026-12-01T10:00:00Z",
 "result": [
   {"camera_id": 17, "location": "Main St / 1st Ave", "status": "TURNED_ON",
    "position": {"lat": "49.2827", "lng": "-123.1207"}, "facing": "NE",
    "image": "https://cams.somewhere.example/live/17.jpg"}
 ]}
```

**1. Write `sources/somewhere.py`.** The whole file:

```python
"""Somewhere: the city's traffic cameras.

Free, no key, Open Government Licence - Somewhere. About 220 cameras, a new
picture every 5 minutes. (Say here what you checked live, and when.)
"""

SOMEWHERE = {
    "id": "ca-somewhere",                  # lower case, digits, "-"; part of every camera id
    "label": "Somewhere traffic cameras",  # shown to the user
    "credit": "Contains information licensed under the Open Government Licence - Somewhere.",
    "link": "https://opendata.somewhere.example/licence",
    "licence": "Open Government Licence - Somewhere",
    "hosts": ["opendata.somewhere.example", "cams.somewhere.example"],
    "media_hosts": ["cams.somewhere.example"],     # where the PICTURES are; the page's CSP is built from this

    "urls": ["https://opendata.somewhere.example/api/cameras.json"],
    "format": "json",
    "records": "result",                   # where the list is inside the answer
    "fields": {
        "id": "camera_id",
        "name": "location",
        "lat": "position.lat",             # text or number, decimal point or comma: both are read
        "lon": "position.lng",
        "url": "image",                    # or a template: "https://cams.somewhere.example/live/{camera_id}.jpg"
        "direction": "facing",
    },
    "filters": [{"field": "status", "equals": "TURNED_ON"}],
    "bounds": [-123.3, 49.1, -122.9, 49.4],   # west, south, east, north: drops strays, fixes swapped lat/lon

    "kind": "city",                        # road | city | port | airport | weather | other
    "mode": "image",                       # image | hls | youtube | link
    "refresh_s": 300,                      # how often the picture changes
}

SOURCES = [SOMEWHERE]
```

That is all the code. Everything a description can say (templates, patterns,
"first of several", one camera per item of an inner list, paging, filters on
a time, CSV separators, XML attributes) is listed at the top of `generic.py`.

**2. Write `tests/engine/cameras/test_cameras_somewhere.py`.** Copy
`test_cameras_finland.py`: a hand-made sample with a good row and every kind
of bad row you saw or can imagine, then

```python
source = next(s for s in all_sources(strict=True) if s.id == "ca-somewhere")
cameras = source.read(SAMPLE)              # bytes in, cameras out, no network
assert [c.to_dict() for c in cameras] == [...]
assert source.report == {"records": 4, "cameras": 1, "dropped": {...}}
```

Name test files `test_cameras_<something>.py` (file names must be unique
across `tests/engine`). Run only these:
`.venv\Scripts\python.exe -m pytest tests/engine/cameras -q`

**3. Check it live once, from a throwaway script** (not a test): one request
for the list, one for a picture.

```python
import asyncio, aiohttp
from engine.cameras import all_sources

async def main():
    source = next(s for s in all_sources(strict=True) if s.id == "ca-somewhere")
    async with aiohttp.ClientSession() as session:
        cameras = await source.fetch(session)
    print(len(cameras), source.report, cameras[0])

asyncio.run(main())
```

Look at `source.report["dropped"]`: it counts every dropped record by reason.

## When a description is not enough

- **One odd thing per camera** (clean a name, pick the kind from the record,
  switch some cameras to "hls"): add `"tidy": function` to the description.
  It gets `(camera, record, sub)` and returns a changed copy
  (`dataclasses.replace`) or `None`. See `finland.py`.
- **A list that needs real code** (a page read per place, coordinates in
  metres): write a class. Download only through `get_bytes()`, build cameras
  only through `make_camera()`:

```python
from ..base import CameraSource, get_bytes
from ..generic import parse_xml, find_all      # if it is XML
from ..model import make_camera

class Somewhere(CameraSource):
    id, label = "somewhere", "Somewhere cameras"
    credit, link, licence = "Somewhere Roads Agency", "https://roads.example", "CC BY 4.0"
    hosts = ("api.roads.example", "img.roads.example")
    media_hosts = ("img.roads.example",)
    list_max_age = 7 * 24 * 3600.0

    async def fetch(self, session):
        payload = await get_bytes(session, "https://api.roads.example/cams", self.hosts)
        return self.read(payload)

    def read(self, payload: bytes):            # separate, so the tests need no network
        cameras = [make_camera(self.id, ..., kind="road", mode="image", url=...) for ... in ...]
        return self.accept(camera for camera in cameras if camera is not None)

SOURCES = [Somewhere()]
```

  Raise `SourceError("plain words")` when the answer cannot be used: the
  store keeps the old list, shows your words to the user and tries again
  later. Wait at least a second between two requests to one host.

- **A list shipped with Planeteer - MAATS**: for the generic connector put the file in
  `engine/cameras/data/` and use `"files": ["name.json"]` instead of `"urls"`.
  Nothing is contacted. (The one shipped list today, the hand-made YouTube
  list, has its own small reader and sits beside it:
  `sources/youtube_streams.json`. It must go into any packaged build. Each
  of its 33 streams also says who runs the camera, `runs_it` and
  `operator`, and Dublin Port's say how many minutes they run late,
  `delay_min`; the file's `fields` explains each. A stream that only
  re-broadcasts somebody else's camera does not belong in it.)
- **Zoom.** A source's cameras show from zoom 9 (`min_zoom` in `base.py`).
  Only a short hand-picked list may show from further out: the YouTube list
  has `min_zoom = 5` (33 markers world-wide).

## The four modes

| mode | `url` holds | hosts to declare |
|---|---|---|
| `image` | the picture's address | the picture host(s), in `media_hosts` |
| `hls` | the `.m3u8` playlist's address | the playlist and segment host(s), in `media_hosts` |
| `youtube` | the bare video id (11 characters) or channel id (`UC` + 22), never an address | YouTube's own player hosts, in `media_hosts` |
| `link` | the owner's page; opened in the user's browser, never loaded by Planeteer - MAATS | none needed: `"hosts": [], "media_hosts": []` for a shipped file |

Addresses that are private (192.168.x, 10.x, localhost), that carry a user
name or password, or that are not http(s) are refused for every mode. A
`link` (and every `page`) is also run through `links.py`, which refuses what
points straight at a camera's own web server: a bare number address, an odd
port, a home-connection or tunnel name, a name that stands for any number
(`nip.io`), a password in the question part, a camera maker's built-in page,
or a page that wraps one of these. It also refuses every page of a directory
of unsecured cameras or a search engine for open devices (`DIRECTORY_SITES`):
Planeteer - MAATS never sends anybody there. Add to those lists when a new one turns up;
each has its test cases in `test_sources_ports-airports-links.py`.

A live-video camera may carry a `still`: a picture of the same view on one of
the source's media hosts, for the window to show when the video cannot play.

What the page may load is declared per source and collected by
`store.page_policy()`. The default is right for plain pictures. Say
`page_policy` (a class attribute, or a key of the description) when it is
not: video on an odd port (`iowa_dot.py`), pictures in one folder of a shared
host (`london_tfl.py`), a player in a frame (`youtube_streams.py`).
`list_hosts` in a description narrows the hosts the ENGINE itself may ask to
the list's own.

## What the store gives the rest of the engine

```python
store = CameraStore(data_home() / "cameras", all_sources(),
                    switched_on=[...], switched_off=[...])   # from settings
await store.start()                    # layer on; returns at once
store.query((west, south, east, north), limit=500)   # [Camera]; west > east crosses the 180 line
store.query(bbox, limit=500, zoom=6)   # only the sources shown at that zoom (each source's min_zoom)
store.near(lat, lon, km=5, limit=20)   # [(Camera, km)] nearest first
store.get(id)  /  store.describe(id)   # Camera / dict with credit, licence, source label,
                                       # and whatever the source's more_about(camera) adds
store.status()                         # one dict per source: state off|connecting|live|stale|error
store.page_policy()                    # for the page's Content-Security-Policy (img, media, connect, frame)
store.hidden_doubles()                 # link-only cameras left out because an in-app camera stands there
store.set_switches(on, off)            # the user changed which sources are in use
store.on_change = callback             # called when status() would answer differently
await store.stop()                     # layer off
```

Cache files are `<data folder>/cameras/<source id>.json`. Delete one to force
a fresh fetch of that source.
