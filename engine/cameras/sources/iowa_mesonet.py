"""Iowa Environmental Mesonet (Iowa State University): sky and weather webcams.

Free, no key, public domain; the credit is appreciated. The list (checked
live on 1 December 2026: 31 cameras, all Iowa) is GeoJSON:

    {"type": "Feature", "id": "KCRG-032",
     "properties": {"valid": "2026-12-01T20:55:00Z", "cid": "KCRG-032",
                    "name": "Amana Colonies", "county": "Iowa", "state": "IA", "angle": 121,
                    "imgurl": "https://mesonet.agron.iastate.edu/archive/data/2026/12/01/camera/KCRG-032/KCRG-032_202612012055.jpg"},
     "geometry": {"type": "Point", "coordinates": [-91.9098, 41.8001]}}

"imgurl" is the address of ONE archived picture, which would be a day old by
the time the list is fetched again. The newest picture of a camera is always
at /data/camera/stills/<cid>.jpg (checked live), so that is used. A new
picture every 5 minutes. The cameras turn, so "angle" is not kept.
"""

IOWA_MESONET = {
    "id": "us-iem",
    "label": "Iowa Environmental Mesonet webcams",
    "credit": "Iowa Environmental Mesonet of Iowa State University",
    "link": "https://mesonet.agron.iastate.edu/current/webcam.php",
    "licence": "Public domain",
    "hosts": ["mesonet.agron.iastate.edu"],
    "list_max_age": 24 * 3600,

    "urls": ["https://mesonet.agron.iastate.edu/geojson/webcam.py?network=TV"],
    "max_bytes": 1024 * 1024,             # the real list is about 16 kB

    "format": "geojson",
    "fields": {
        "id": "properties.cid",
        "name": ["properties.name", "properties.cid"],
        "url": "https://mesonet.agron.iastate.edu/data/camera/stills/{properties.cid}.jpg",
    },
    "filters": [
        {"field": "properties.cid", "matches": r"^[A-Za-z0-9-]{3,20}$"},
        {"field": "properties.valid", "max_age_s": 24 * 3600},
    ],
    "bounds": [-104.5, 36.0, -86.0, 49.5],    # the Midwest: Iowa today, with room for neighbours

    "kind": "weather",
    "mode": "image",
    "refresh_s": 300,
}

SOURCES = [IOWA_MESONET]
