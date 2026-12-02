"""Lyon: the Criter web cameras of the Métropole de Lyon (tunnels and ring roads).

Free, no key, Licence Ouverte 2.0. 15 cameras, a new picture every minute.

Checked live on 1 December 2026: the list answered (HTTP 200, 10 kB, 15
features, its "last_update" under a minute old), and one picture came back as
a JPEG (the picture host sends no Last-Modified, so its age was not seen).

The list is GeoJSON from their map server:

    {"type": "Feature", "id": "pvo_patrimoine_voirie.pvocameracriter.41",
     "geometry": {"type": "Point", "coordinates": [4.80278803, 45.76352375]},
     "properties": {"nom": "A7 - Paris", "libellelong": "Tunnel sous Fourvière",
                    "identifiant": 261, "numeromaintenance": "CWL9801", "typecamera": "Web",
                    "fournisseur": "CRITER", "observation": "Direction : M6 - Paris",
                    "url": "https://download.data.grandlyon.com/files/rdata/.../CWL9801.JPG",
                    "gid": 41, "last_update": "2026-12-01T21:54:02+01:00"}}
"""

LYON = {
    "id": "fr-lyon",
    "label": "Lyon traffic cameras",
    # Licence Ouverte asks for the source and the date of last update: the
    # pictures are live, so the date is the day they are looked at.
    "credit": "Métropole de Lyon",
    "link": "https://data.grandlyon.com/",
    "licence": "Licence Ouverte 2.0",
    "default_on": True,
    "hosts": ["data.grandlyon.com", "download.data.grandlyon.com"],
    "media_hosts": ["download.data.grandlyon.com"],
    "list_max_age": 24 * 3600,

    "urls": ["https://data.grandlyon.com/geoserver/metropole-de-lyon/ows?SERVICE=WFS&VERSION=2.0.0"
             "&request=GetFeature&typename=metropole-de-lyon:pvo_patrimoine_voirie.pvocameracriter"
             "&outputFormat=application/json&SRSNAME=EPSG:4326"],
    "max_bytes": 2 * 1024 * 1024,

    "format": "geojson",
    "fields": {
        "id": ["properties.numeromaintenance", "properties.identifiant"],
        "name": ["{properties.libellelong}: {properties.nom}", "properties.libellelong", "properties.nom"],
        "url": "properties.url",
        "extra": "properties.observation",
    },
    "bounds": [4.5, 45.5, 5.3, 46.0],

    "kind": "road",
    "mode": "image",
    "refresh_s": 60,
}

SOURCES = [LYON]
