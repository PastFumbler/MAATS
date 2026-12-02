"""City of Vancouver: traffic cameras, as markers that open the city's own page.

Free, no key, Open Government Licence - Vancouver. The list (checked live on
1 December 2026: 221 places) comes 100 at a time from the city's portal:

    {"total_count": 221, "results": [
      {"mapid": "TCM004", "name": "Rupert St and Grandview Hwy",
       "url": "https://trafficcams.vancouver.ca/grandview4.htm",
       "geo_local_area": "Renfrew-Collingwood",
       "geo_point_2d": {"lon": -123.033764228688, "lat": 49.2581519344414}, ...}]}

WHY LINK ONLY. The list gives a web page per place, not a picture. The picture
addresses (two to four per place, e.g. cameraimages/GrandviewRupertnorth.jpg)
are only on those pages, so showing pictures inside MAATS would take 221 more
requests to the city's server, about five minutes at one a second, which is
longer than the store allows one source. The licence also covers the list
more clearly than the pictures. So each place is a "link" camera: the marker
opens the city's page in the user's own browser, and MAATS reads no page.
"""

VANCOUVER = {
    "id": "ca-vancouver",
    "label": "City of Vancouver traffic cameras (opens the city's page)",
    "credit": "Contains information licensed under the Open Government Licence – Vancouver",
    "link": "https://opendata.vancouver.ca/pages/licence/",
    "licence": "Open Government Licence - Vancouver",
    "hosts": ["opendata.vancouver.ca"],
    "media_hosts": [],                    # nothing is loaded by the window
    "list_max_age": 7 * 24 * 3600,

    "urls": ["https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets/web-cam-url-links/records?limit=100"],
    "paging": {"param": "offset", "start": 0, "step": 100, "page_size": 100, "max_pages": 5},
    "max_bytes": 1024 * 1024,             # a page is about 33 kB

    "format": "json",
    "records": "results",
    "fields": {
        "id": "mapid",
        "name": "name",
        "lat": "geo_point_2d.lat",
        "lon": "geo_point_2d.lon",
        "url": "url",
        "extra": "geo_local_area",
    },
    # Only the city's own camera pages, never any other address a row might hold.
    "filters": [{"field": "url", "matches": r"^https://trafficcams\.vancouver\.ca/[A-Za-z0-9_.%-]+$"}],
    "bounds": [-123.35, 49.15, -122.95, 49.35],

    "kind": "city",
    "mode": "link",
}

SOURCES = [VANCOUVER]
