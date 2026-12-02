"""City of Austin, Texas: traffic cameras at junctions.

Free, no key, public domain; the city is credited out of politeness. The list
(checked live on 1 December 2026: 1,009 listed, 824 switched on) is plain JSON
from the city's open data portal:

    {"camera_id": "715", "location_name": " WILLIAM CANNON DR / CIRCLE S RD",
     "camera_status": "TURNED_ON",
     "screenshot_address": "https://cctv.austinmobility.io/image/715.jpg",
     "location": {"type": "Point", "coordinates": [-97.777596, 30.192722]}, ...}

Only cameras marked TURNED_ON are kept (the rest are planned, void or removed).
How often a picture changes is not published; the one checked was 5 minutes old.
"""

AUSTIN = {
    "id": "us-austin",
    "label": "City of Austin traffic cameras",
    "credit": "City of Austin",
    "link": "https://data.austintexas.gov/Transportation-and-Mobility/Traffic-Cameras/b4k4-adkb",
    "licence": "Public domain",
    "hosts": ["data.austintexas.gov", "cctv.austinmobility.io"],
    "media_hosts": ["cctv.austinmobility.io"],
    "list_max_age": 24 * 3600,

    "urls": ["https://data.austintexas.gov/resource/b4k4-adkb.json?$limit=5000"],
    "max_bytes": 8 * 1024 * 1024,         # the real list is about 0.9 MB

    "format": "json",
    "fields": {
        "id": "camera_id",
        "name": "location_name",
        "coords": "location.coordinates",     # longitude first
        "url": "screenshot_address",
    },
    "filters": [{"field": "camera_status", "equals": "TURNED_ON"}],
    "bounds": [-98.3, 29.9, -97.2, 30.8],

    "kind": "city",
    "mode": "image",
    "refresh_s": 300,
}

SOURCES = [AUSTIN]
