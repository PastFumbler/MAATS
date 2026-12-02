"""City of Calgary: traffic cameras.

Free, no key, Open Government Licence - City of Calgary. The list (checked
live on 1 December 2026: 221 cameras) is plain JSON from the city's portal:

    {"camera_url": {"url": "https://trafficcam.calgary.ca/loc0.jpg", "description": "Camera 1"},
     "quadrant": "SW/SE", "camera_location": "Glenmore Trail / Macleod Trail S",
     "point": {"type": "Point", "coordinates": [-114.0715855, 50.993989]}}

There is no id column, so the number in the picture's name is the id. How
often a picture changes is not published; the one checked was a minute old.
"""

CALGARY = {
    "id": "ca-calgary",
    "label": "City of Calgary traffic cameras",
    "credit": "Contains information licensed under the Open Government Licence – City of Calgary.",
    "link": "https://data.calgary.ca/stories/s/Open-Calgary-Terms-of-Use/u45n-7awa",
    "licence": "Open Government Licence - City of Calgary",
    "hosts": ["data.calgary.ca", "trafficcam.calgary.ca"],
    "media_hosts": ["trafficcam.calgary.ca"],
    "list_max_age": 24 * 3600,

    "urls": ["https://data.calgary.ca/resource/k7p9-kppz.json?$limit=5000"],
    "max_bytes": 2 * 1024 * 1024,         # the real list is about 80 kB

    "format": "json",
    "fields": {
        "id": {"from": "camera_url.url", "regex": r"/loc(\d+)\.jpg$"},
        "name": ["camera_location", "camera_url.description"],
        "coords": "point.coordinates",        # longitude first
        "url": "camera_url.url",
        "extra": "camera_url.description",
    },
    "bounds": [-114.5, 50.7, -113.7, 51.3],

    "kind": "city",
    "mode": "image",
    "refresh_s": 120,
}

SOURCES = [CALGARY]
