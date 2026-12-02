"""New South Wales: the Live Traffic cameras of Transport for NSW (mostly Sydney).

Free, no key, CC BY. 251 cameras.

OFF BY DEFAULT FOR NOW, and not for a licence reason: when checked live on
1 December 2026 the list answered well (HTTP 200, 102 kB, 251 features), but
three real pictures in a row, over ten minutes, came back as a small web page
saying "The camera image you are looking for is temporarily unavailable"
(status 200, text/html). The research run earlier the same day saw pictures
only seconds old, so this looks like an outage at their end. Once somebody
has seen a picture load, set "default_on" to True below; nothing else needs
to change.

Because a missing picture arrives with status 200, the window must treat a
picture that fails to draw as "no picture just now", not as an error.

The list is GeoJSON:

    {"type": "FeatureCollection",
     "rights": {"copyright": "Transport for NSW",
                "licence": "https://opendata.transport.nsw.gov.au/dataset/live-traffic-cameras"},
     "features": [
       {"type": "Feature", "id": "023651ee-389c-4677-978e-d39b6c24c1e7",
        "geometry": {"type": "Point", "coordinates": [151.10533, -34.02977]},
        "properties": {"region": "SYD_SOUTH", "title": "5 Ways (Miranda)",
                       "view": "5 Ways at The Boulevarde looking west towards Sutherland.",
                       "direction": "W",
                       "href": "https://webcams.transport.nsw.gov.au/livetraffic-webcams/cameras/5_ways_miranda.jpeg"}}]}

"direction" is one of N, N-E, E, S-E, S, S-W, W, N-W. All but one picture
are on webcams.transport.nsw.gov.au; one (a camera switched off for road
works) is on data.livetraffic.com, the host of the list.
"""

from ._compass import with_bearing

NSW_TRAFFIC = {
    "id": "au-nsw",
    "label": "New South Wales traffic cameras",
    "credit": "Transport for NSW",
    "link": "https://opendata.transport.nsw.gov.au/dataset/live-traffic-cameras",
    "licence": "CC BY (pictures were unavailable when last checked, so this is off until switched on)",
    "default_on": False,                   # see the top of this file
    "hosts": ["data.livetraffic.com", "webcams.transport.nsw.gov.au"],
    "list_max_age": 24 * 3600,

    "urls": ["https://data.livetraffic.com/cameras/traffic-cam.json"],
    "max_bytes": 4 * 1024 * 1024,

    "format": "geojson",
    "fields": {
        "id": "id",
        "name": "properties.title",
        "url": "properties.href",
        "direction": "properties.direction",
        "extra": "properties.view",
    },
    "filters": [{"field": "properties.href", "matches": r"^https://"}],
    "bounds": [140.9, -37.6, 153.7, -28.1],

    "kind": "road",
    "mode": "image",
    "refresh_s": 60,
    "tidy": with_bearing,
}

SOURCES = [NSW_TRAFFIC]
