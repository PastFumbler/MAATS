"""USGS Ashcam: the Alaska Volcano Observatory's cameras, with the FAA's
airfield weather cameras in Alaska that it republishes.

Free, no key, U.S. government work. The list (checked live on 1 December
2026: 464 listed, 193 with a position and a picture from the last day, 116 of
those FAA airfield cameras) is JSON:

    {"webcams": [
      {"webcamCode": "akutan_aksd", "webcamName": "Akutan [AKS, 720 ft]",
       "latitude": 54.11047, "longitude": -165.6969, "bearingDeg": 290,
       "externalUrl": null, "faaInd": "N", "vName": "Akutan", "hasImages": "Y",
       "lastImageTimestamp": 1796155200,
       "currentImageUrl": "https://avo-volcview.wr.usgs.gov/ashcam-api/images/webcams/akutan_aksd/current.jpg",
       ...}], "meta": {"webcamTotal": 464}}

Many entries are old: no pictures at all, a last picture from years ago, or
latitude and longitude 0. Those are dropped. An FAA camera ("faaInd": "Y") is
an airfield camera, kind "airport"; the rest look at volcanoes, kind "other".
Pictures are 3 to 60 minutes old. The cameras reach across the 180 degree
line (the Aleutians), so there is no bounding box.
"""

from dataclasses import replace


def tidy(camera, record, sub):
    if str(record.get("faaInd") or "").upper() == "Y":
        return replace(camera, kind="airport", extra="FAA airfield weather camera")
    volcano = record.get("vName")
    return replace(camera, extra=f"Volcano: {volcano.strip()}" if isinstance(volcano, str) and volcano.strip() else None)


ASHCAM = {
    "id": "us-ashcam",
    "label": "USGS Ashcam: Alaska volcano and FAA airfield cameras",
    "credit": "Credit: U.S. Geological Survey. Airfield cameras: FAA.",
    "link": "https://avo.alaska.edu/",
    "licence": "U.S. government work, public domain",
    "hosts": ["avo-volcview.wr.usgs.gov"],
    "list_max_age": 24 * 3600,

    "urls": ["https://avo-volcview.wr.usgs.gov/ashcam-api/webcamApi/webcams"],
    "max_bytes": 8 * 1024 * 1024,         # the real list is about 0.6 MB

    "format": "json",
    "records": "webcams",
    "fields": {
        "id": "webcamCode",
        "name": ["webcamName", "webcamCode"],
        "lat": "latitude",
        "lon": "longitude",
        "url": "currentImageUrl",
        "bearing": "bearingDeg",
        "page": "externalUrl",
    },
    "filters": [
        {"field": "hasImages", "equals": "Y"},
        {"field": "lastImageTimestamp", "max_age_s": 24 * 3600},
    ],

    "kind": "other",
    "mode": "image",
    "refresh_s": 600,
    "tidy": tidy,
}

SOURCES = [ASHCAM]
