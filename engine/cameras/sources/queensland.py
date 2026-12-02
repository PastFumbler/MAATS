"""Queensland: the QLDTraffic web cameras (Department of Transport and Main Roads).

Free, no key, CC BY 4.0. 135 cameras, a new picture about every minute.

Checked live on 1 December 2026: the list answered (HTTP 200, 73 kB, 135
features, every picture on cameras.qldtraffic.qld.gov.au), and one picture
came back as a JPEG that was 1 minute old.

The list is GeoJSON:

    {"type": "Feature",
     "geometry": {"type": "Point", "crs": {...}, "coordinates": [153.0086975, -27.5551796]},
     "properties": {"id": 1, "url": "https://api.qldtraffic.qld.gov.au/v1/webcams/1",
                    "description": "Archerfield - Ipswich Motorway & Granard Rd - North",
                    "direction": "NorthEast", "district": "Metropolitan", "locality": "Archerfield",
                    "postcode": "4108",
                    "image_url": "https://cameras.qldtraffic.qld.gov.au/Metropolitan/Archerfield_Ipswich_Mwy_sth.jpg",
                    "image_sourced_from": null, "isCustom": false, "extra_info": null}}

"image_sourced_from" names another owner when a picture is not the State's
own. It was empty for all 135 when checked; a camera that has one is left
out, because the credit below would then be wrong.
"""

from ._compass import with_bearing

QUEENSLAND = {
    "id": "au-qld",
    "label": "Queensland traffic cameras",
    "credit": "State of Queensland (Department of Transport and Main Roads)",
    "link": "https://qldtraffic.qld.gov.au/More/Data.html",
    "licence": "CC BY 4.0",
    "default_on": True,
    "hosts": ["data.qldtraffic.qld.gov.au", "cameras.qldtraffic.qld.gov.au"],
    "media_hosts": ["cameras.qldtraffic.qld.gov.au"],
    "list_max_age": 24 * 3600,

    "urls": ["https://data.qldtraffic.qld.gov.au/webcameras.geojson"],
    "max_bytes": 4 * 1024 * 1024,

    "format": "geojson",
    "fields": {
        "id": "properties.id",
        "name": ["properties.description", "properties.locality"],
        "url": "properties.image_url",
        "direction": "properties.direction",
        "extra": ["{properties.locality}, {properties.district}", "properties.locality"],
    },
    "filters": [{"field": "properties.image_sourced_from", "present": False}],
    "bounds": [137.9, -29.5, 153.7, -9.0],

    "kind": "road",
    "mode": "image",
    "refresh_s": 60,
    "tidy": with_bearing,
}

SOURCES = [QUEENSLAND]
