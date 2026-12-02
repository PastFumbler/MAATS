"""City of Toronto: traffic cameras.

Free, no key, Open Government Licence - Toronto. The list (checked live on
1 December 2026: 336 cameras) is a GeoJSON file from the city's open data:

    {"type": "Feature",
     "properties": {"_id": 1, "REC_ID": 8001, "MAINROAD": "YORK ST",
                    "CROSSROAD": "BREMNER BLVD / RAPTORS WAY",
                    "IMAGEURL": "https://opendata.toronto.ca/transportation/tmc/rescucameraimages/CameraImages/loc8001.jpg",
                    "DIRECTION1": "North", "REFURL1": "http://...", ...},
     "geometry": {"type": "MultiPoint", "coordinates": [[-79.3813860009273, 43.6431200069527]]}}

The position is a MultiPoint with one point in it. The REFURL pictures are old
comparison views over plain http and are not used. The picture checked was
3 minutes old; it is really a PNG sent under a ".jpg" name, which browsers
show all the same.
"""

TORONTO = {
    "id": "ca-toronto",
    "label": "City of Toronto traffic cameras",
    "credit": "Contains information licensed under the Open Government Licence – Toronto.",
    "link": "https://open.toronto.ca/open-data-licence/",
    "licence": "Open Government Licence - Toronto",
    "hosts": ["ckan0.cf.opendata.inter.prod-toronto.ca", "opendata.toronto.ca"],
    "media_hosts": ["opendata.toronto.ca"],
    "list_max_age": 7 * 24 * 3600,        # the file was a week old when checked

    "urls": ["https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/a3309088-5fd4-4d34-8297-77c8301840ac/"
             "resource/4a568300-c7f8-496d-b150-dff6f5dc6d4f/download/traffic-camera-list-4326.geojson"],
    "max_bytes": 4 * 1024 * 1024,         # the real file is about 0.28 MB

    "format": "geojson",
    "fields": {
        "id": "properties.REC_ID",
        "name": ["{properties.MAINROAD} / {properties.CROSSROAD}", "properties.MAINROAD"],
        "coords": "geometry.coordinates.0",   # the one point of the MultiPoint, longitude first
        "url": "properties.IMAGEURL",
    },
    "bounds": [-79.9, 43.4, -78.9, 44.0],

    "kind": "city",
    "mode": "image",
    "refresh_s": 300,
}

SOURCES = [TORONTO]
