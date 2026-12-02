"""New South Wales: the maritime web cameras of Transport for NSW.

Free, no key, CC BY. 23 cameras at river bars and harbour entrances: live
video in a small player page run for Transport for NSW by Coastalcoms.

The licence covers the LIST, not the video, so MAATS does not play the video
itself: each marker is a link to that player page, opened in the user's
browser. (With a mode that shows an owner's page in a frame, this source
could show it inside MAATS: change "mode" and declare widget.coastalcoms.com.)

Checked live on 1 December 2026: the list answered (HTTP 200, 10 kB, 23
features), and one player page answered (HTTP 200, a video player). The
Transport for NSW page named in "LINK" refused a plain program (HTTP 403), so
it is kept only as the secondary "page" and is NOT known to open.

The list is GeoJSON, last changed in December 2025, so it is fetched weekly:

    {"type": "FeatureCollection", "name": "Maritime_Web_Camera",
     "features": [
       {"type": "Feature",
        "geometry": {"type": "Point", "coordinates": [149.9186463814, -36.8885642128]},
        "properties": {"LOCATION": "Merimbula",
                       "LINK": "https://roads-waterways.transport.nsw.gov.au/maritime/using-waterways/conditions/web-cameras/merimbula.html",
                       "WEB_CAMERA_ID": 1,
                       "LIVE_FEED": "https://widget.coastalcoms.com/video/3d3a9ea9-8000-4d4e-9e87-5de98f2a15e0"}}]}
"""

NSW_MARITIME = {
    "id": "au-nsw-maritime",
    "label": "New South Wales harbour and river bar cameras",
    "credit": "Transport for NSW",
    "link": "https://opendata.transport.nsw.gov.au/",
    "licence": "CC BY for the list of cameras; the video stays on the owner's player page",
    "default_on": True,
    "hosts": ["opendata.transport.nsw.gov.au"],
    "media_hosts": [],                     # nothing is loaded by the window
    "list_max_age": 7 * 24 * 3600,

    "urls": ["https://opendata.transport.nsw.gov.au/data/dataset/8a7bf1ca-6c3c-447f-94eb-4205069a81db"
             "/resource/0a414134-8f38-4c12-854c-f5b02f67b25f/download/maritime_web_camera.geojson"],
    "max_bytes": 1024 * 1024,

    "format": "geojson",
    "fields": {
        "id": "properties.WEB_CAMERA_ID",
        "name": "properties.LOCATION",
        "url": "properties.LIVE_FEED",
        "page": "properties.LINK",
    },
    "filters": [{"field": "properties.LIVE_FEED", "matches": r"^https://widget\.coastalcoms\.com/video/[0-9a-f-]+$"}],
    "bounds": [140.9, -37.6, 153.7, -28.1],

    "kind": "port",
    "mode": "link",
}

SOURCES = [NSW_MARITIME]
