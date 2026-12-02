"""AviationWX.org: weather cameras at small airfields, mostly in the USA.

Free, no key; a volunteer project. The credit wording below is required. The
list (checked live on 1 December 2026: 54 airfields, 113 cameras) is JSON, one
record per airfield with its cameras inside:

    {"success": true, "meta": {"attribution": "Weather data from AviationWX.org", ...},
     "airports": [
       {"id": "02id", "name": "Morgan Ranch Airport", "lat": 44.55117, "lon": -115.30583,
        "maintenance": false, "unlisted": false, "url": "https://02id.aviationwx.org/",
        "webcams": [
          {"index": 0, "name": "02ID - North", "refresh_seconds": 60, "captured_at": 1796158450,
           "approximate_heading": 0,
           "image_url": "https://api.aviationwx.org/v1/airports/02id/webcams/0/image", ...}]}]}

BE GENTLE. Their limit is 50 requests a minute, 500 an hour and 2,000 a day
per address, AND EVERY PICTURE COUNTS. The cameras make a new picture every
minute, but MAATS reloads one only every 5 minutes, and asks for the 720-line
size rather than the full one. The list is fetched once a day.
"""

AVIATIONWX = {
    "id": "us-aviationwx",
    "label": "AviationWX.org airfield cameras",
    "credit": "Weather data from AviationWX.org",
    "link": "https://aviationwx.org/",
    "licence": "Free with this credit; limited to 2,000 requests a day",
    "hosts": ["api.aviationwx.org"],
    "list_max_age": 24 * 3600,

    "urls": ["https://api.aviationwx.org/v1/weathercam/bulk"],
    "max_bytes": 4 * 1024 * 1024,         # the real list is about 0.15 MB

    "format": "json",
    "records": "airports",
    "each": "webcams",
    "fields": {
        "id": "{id}-{sub.index}",
        "name": ["sub.name", "name"],
        "lat": "lat",
        "lon": "lon",
        "url": "https://api.aviationwx.org/v1/airports/{id}/webcams/{sub.index}/image?size=720",
        "bearing": "sub.approximate_heading",
        "extra": "name",
        "page": "url",
    },
    "filters": [
        {"field": "maintenance", "not_equals": True},
        {"field": "unlisted", "not_equals": True},
        {"field": "id", "matches": r"^[A-Za-z0-9-]{2,24}$"},
        {"field": "sub.index", "matches": r"^\d{1,2}$"},
        {"field": "sub.captured_at", "max_age_s": 24 * 3600},   # no picture in a day: the camera is down
    ],

    "kind": "airport",
    "mode": "image",
    "refresh_s": 300,                     # slower than the cameras, on purpose (see above)
}

SOURCES = [AVIATIONWX]
