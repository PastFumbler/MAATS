"""ALERTCalifornia (UC San Diego): hilltop cameras over California.

Free, no key. Licence CC BY-NC-ND 4.0: fine for a free app, pictures shown
unaltered, and the credit wording below is required. It must be switched off
in any paid version of MAATS.

The list (checked live on 1 December 2026: 1,310 cameras, 1,258 with a
picture from the last day) is GeoJSON, one feature per camera:

    {"type": "Feature",
     "geometry": {"type": "Point", "coordinates": [-118.620451, 34.122602, 534]},
     "properties": {"id": "africalookout-cam01", "name": "Africa Lookout 1",
                    "az_current": 197.54, "state": "CA", "county": "losangeles",
                    "last_frame_ts": 1796158380, ...}}

The picture is .../public-camera-data/<id>/latest-frame.jpg, which redirects
to the newest frame on the same host (about one a minute). The cameras turn,
so "az_current" is not kept as a bearing: it would be wrong an hour later.
The list address is not documented by its owner and may change.
"""

ALERTCALIFORNIA = {
    "id": "us-alertca",
    "label": "ALERTCalifornia hilltop cameras",
    "credit": "ALERTCalifornia | UC San Diego",
    "link": "https://alertcalifornia.org/",
    "licence": "CC BY-NC-ND 4.0 (non-commercial, pictures unaltered)",
    "hosts": ["cameras.alertcalifornia.org"],
    "list_max_age": 24 * 3600,

    "urls": ["https://cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json"],
    "max_bytes": 8 * 1024 * 1024,         # the real list is about 0.7 MB

    "format": "geojson",
    "fields": {
        "id": "properties.id",
        "name": ["properties.name", "properties.id"],
        "url": "https://cameras.alertcalifornia.org/public-camera-data/{properties.id}/latest-frame.jpg",
    },
    # A camera with no frame in the last day is down.
    "filters": [{"field": "properties.last_frame_ts", "max_age_s": 24 * 3600}],
    "bounds": [-125.5, 32.0, -109.0, 44.0],   # California, and the few in Wyoming

    "kind": "other",
    "mode": "image",
    "refresh_s": 60,
}

SOURCES = [ALERTCALIFORNIA]
