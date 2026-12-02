"""NOAA National Data Buoy Center: BuoyCAMs, cameras on weather buoys at sea.

Free, no key, public domain (crediting NOAA implies no endorsement by it).
The list (checked live on 1 December 2026: 82 buoys, 63 with a picture) is a
small JSON list:

    [{"id": "41004", "name": "EDISTO - 41 NM Southeast of Charleston, SC",
      "lat": 32.502, "lng": -79.099, "img": "Z20A_2026_12_01_2010.jpg",
      "width": 2880, "height": 300},
     {"id": "41013", "name": "Frying Pan Shoals, NC", "lat": 33.436, "lng": -77.764,
      "img": null, "width": null, "height": null}]

A buoy whose "img" is empty has no picture and is dropped. The picture is a
wide panorama (six views side by side), taken about once an hour and only in
daylight; NOAA asks not to be polled faster than every 15 minutes.
"""

NOAA_BUOYS = {
    "id": "us-buoys",
    "label": "NOAA buoy cameras",
    "credit": "NOAA National Data Buoy Center",
    "link": "https://www.ndbc.noaa.gov/buoycams.shtml",
    "licence": "Public domain",
    "hosts": ["www.ndbc.noaa.gov"],
    "list_max_age": 24 * 3600,

    "urls": ["https://www.ndbc.noaa.gov/buoycams.php"],
    "max_bytes": 1024 * 1024,             # the real list is about 12 kB

    "format": "json",
    "fields": {
        "id": "id",
        "name": ["name", "id"],
        "lat": "lat",
        "lon": "lng",
        "url": "https://www.ndbc.noaa.gov/buoycam.php?station={id}",
        "page": "https://www.ndbc.noaa.gov/station_page.php?station={id}",
        "extra": "=Panorama from a weather buoy, daylight only, about hourly",
    },
    "filters": [
        {"field": "img", "present": True},
        {"field": "id", "matches": r"^[A-Za-z0-9]{3,8}$"},
    ],

    "kind": "weather",
    "mode": "image",
    "refresh_s": 3600,
}

SOURCES = [NOAA_BUOYS]
