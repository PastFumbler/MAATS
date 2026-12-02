"""Quebec: the Ministère des Transports' road cameras (Québec 511). Link only.

Free, no key, CC BY 4.0. 683 cameras along Quebec's roads, bridges and border
crossings when checked live on 1 December 2026.

Link only, because the list gives no picture address: each camera has only
the ministry's own small viewer page, and that page answers 403 to anything
that is not a browser (checked the same day). So MAATS shows a marker with a
button, and the page opens in the user's own browser.

The list is one GeoJSON answer (about 400 kB) from the ministry's map server:

    {"type": "FeatureCollection", "numberMatched": 683, "name": "infos_cameras",
     "features": [
      {"type": "Feature", "id": 3887,
       "properties": {"IDEcamera": "3887", "NumeroCamera": "Q28901",
                      "DescriptionLocalisationFr": "Route 289 à la hauteur du chemin du Mont-Bleu (Pohénégamook)",
                      "DescriptionLocalisationEn": "Route 289 at chemin du Mont-Bleu (Pohénégamook)",
                      "DateDebutDiffusion": "2020/12/11", "NumeroRoute": "00289",
                      "NomRegionDiffusion": "Bas-Saint-Laurent—Gaspésie—Îles-de-la-Madeleine",
                      "OrdreAffichage": "0", "NomPosteFrontalier": "", "NomPontFrontalier": "",
                      "URL_FLUX_DONNEE": "https://www.quebec511.info/Carte/Fenetres/FenetreVideo.html?id=3887"},
       "geometry": {"type": "Point", "coordinates": [-69.39384, 47.54148]}}]}

Only the map server is contacted, once a week.
"""

QUEBEC = {
    "id": "ca-qc",
    "label": "Quebec road cameras (link only)",
    "credit": "Ministère des Transports et de la Mobilité durable du Québec (Québec 511)",
    "link": "https://www.quebec511.info/",
    "licence": "CC BY 4.0",
    "default_on": True,
    "hosts": ["ws.mapserver.transports.gouv.qc.ca"],   # the list; the viewer pages are never loaded
    "media_hosts": [],
    "list_max_age": 7 * 24 * 3600,

    "urls": ["https://ws.mapserver.transports.gouv.qc.ca/swtq?service=wfs&version=2.0.0&request=getfeature"
             "&typename=ms:infos_cameras&outputformat=geojson&srsname=EPSG:4326"],
    "max_bytes": 8 * 1024 * 1024,
    "max_cameras": 3000,

    "format": "geojson",
    "fields": {
        "id": "properties.IDEcamera",
        "name": ["properties.DescriptionLocalisationEn", "properties.DescriptionLocalisationFr",
                 "properties.NumeroCamera"],
        "url": "properties.URL_FLUX_DONNEE",
        "extra": ["properties.NomPosteFrontalier", "properties.NomPontFrontalier",
                  "properties.NomRegionDiffusion"],
    },
    "filters": [
        # Only the ministry's own viewer pages, whatever else may turn up in the list one day.
        {"field": "properties.URL_FLUX_DONNEE", "matches": r"^https://www\.quebec511\.info/"},
    ],
    "bounds": [-80.5, 44.5, -56.5, 63.0],   # Quebec, with a little room

    "kind": "road",
    "mode": "link",
}

SOURCES = [QUEBEC]
