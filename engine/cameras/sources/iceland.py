"""Iceland: the road webcams of Vegagerdin (the Icelandic Road and Coastal Administration).

Free, no key, CC BY 4.0. 499 views at about 166 places, a new picture every
minute or two.

Checked live on 1 December 2026: the list answered (HTTP 200, 138 kB, 499
rows, every one with a position and a picture address), and one picture came
back as a JPEG that was 1 minute old.

The list is a plain JSON list, one row per VIEW. A row has no id of its own
(Maelist_nr is the measuring station, shared by its views), so the file name
of the picture is used:

    {"Maelist_nr": 7001, "Myndavel": "Hellisheiði", "Vegheiti": "Hringvegur",
     "NrVegur": "1", "Skyring": "Hellisheiði séð til vesturs",
     "Slod": "https://www.vegagerdin.is/vgdata/vefmyndavelar/hellisheidi_1.jpg",
     "PntX": 385465.0, "PntY": 392681.0, "Breidd": 64.018296, "Lengd": -21.342636}

Breidd is the latitude, Lengd the longitude, Slod the picture, Skyring a
line on what the view shows, Vegheiti the name of the road.
"""

ICELAND = {
    "id": "is",
    "label": "Iceland road webcams",
    # Their terms ask for the owner, the dataset, the date obtained and the licence.
    # The date is the day the list was fetched, which the store knows.
    "credit": "Icelandic Road and Coastal Administration (Vegagerðin), road webcams (vefmyndavélar), CC BY 4.0",
    "link": "https://www.vegagerdin.is/",
    "licence": "CC BY 4.0",
    "default_on": True,
    "hosts": ["gagnaveita.vegagerdin.is", "www.vegagerdin.is"],
    "media_hosts": ["www.vegagerdin.is"],
    "list_max_age": 24 * 3600,

    "urls": ["https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1"],
    "max_bytes": 4 * 1024 * 1024,

    "format": "json",
    "fields": {
        "id": {"from": "Slod", "regex": r"/([^/?#]+)\.jpe?g$"},
        "name": ["Skyring", "Myndavel"],
        "lat": "Breidd",
        "lon": "Lengd",
        "url": "Slod",
        "extra": ["{Vegheiti} ({NrVegur})", "Vegheiti"],
    },
    "filters": [{"field": "Slod", "matches": r"^https://www\.vegagerdin\.is/"}],
    "bounds": [-25.5, 62.8, -12.5, 67.2],

    "kind": "road",
    "mode": "image",
    "refresh_s": 300,
}

SOURCES = [ICELAND]
