"""Finland: Fintraffic's Digitraffic road weather cameras.

Free, no key, open licence (CC BY 4.0). About 2,280 views at 810 stations
along the Finnish roads, a new picture about every 10 minutes.

The list (checked live on 1 December 2026) is GeoJSON: one feature per camera
STATION, and inside it one "preset" per VIEW. Each view is a camera here:

    {"type": "Feature", "id": "C01503",
     "geometry": {"type": "Point", "coordinates": [23.99616, 60.05374, 0.0]},
     "properties": {"id": "C01503", "name": "kt51_Inkoo",
                    "collectionStatus": "GATHERING", "state": null,
                    "dataUpdatedTime": "2026-12-01T15:25:37Z",
                    "presets": [{"id": "C0150301", "inCollection": true}, ...]}}

The picture of a view is https://weathercam.digitraffic.fi/<preset id>.jpg.
Which way a view looks is only in the per-station answer (810 more requests),
so it is not fetched: the view number is shown instead.

Their limit is 60 requests a minute per address without the Digitraffic-User
header, more with it. This source makes one request a day.
"""

from dataclasses import replace

from ... import PRODUCT


def tidy(camera, record, sub):
    """ "vt2_Karkkila_Korpi" reads better as "vt2 Karkkila Korpi"; the last two
    digits of a view's id are its number at the station."""
    name = camera.name.replace("_", " ")
    view = str(sub.get("id", ""))[-2:] if isinstance(sub, dict) else ""
    return replace(camera, name=name, extra=f"View {view}" if view.isdigit() else None)


FINLAND = {
    "id": "fi",
    "label": "Finland road weather cameras",
    "credit": "Source: Fintraffic / digitraffic.fi, license CC 4.0 BY",
    "link": "https://www.digitraffic.fi/en/road-traffic/",
    "licence": "CC BY 4.0",
    "default_on": True,
    "hosts": ["tie.digitraffic.fi", "weathercam.digitraffic.fi"],
    "media_hosts": ["weathercam.digitraffic.fi"],
    "list_max_age": 24 * 3600,

    "urls": ["https://tie.digitraffic.fi/api/weathercam/v1/stations"],
    # Digitraffic wants the application named, and no personal data.
    "headers": {"Digitraffic-User": PRODUCT},
    "max_bytes": 8 * 1024 * 1024,         # the real list is about half a megabyte
    "max_cameras": 6000,

    "format": "geojson",
    "each": "properties.presets",
    "fields": {
        "id": "sub.id",
        "name": ["properties.name", "properties.id"],
        "url": "https://weathercam.digitraffic.fi/{sub.id}.jpg",
    },
    "filters": [
        # A view that is not being collected has no fresh picture.
        {"field": "sub.inCollection", "equals": True},
        # Every station said GATHERING when checked. The two names below, for
        # a station taken out of use, are from memory of their documentation
        # and were NOT seen live: if they are wrong this filter does nothing.
        {"field": "properties.collectionStatus", "not_in": ["REMOVED_TEMPORARILY", "REMOVED_PERMANENTLY"]},
        {"field": "sub.id", "matches": r"^C\d{7}$"},
    ],
    "bounds": [19.0, 59.3, 31.7, 70.2],   # Finland, with a little room

    "kind": "road",
    "mode": "image",
    "refresh_s": 600,
    "tidy": tidy,
}

SOURCES = [FINLAND]
