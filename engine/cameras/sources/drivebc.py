"""DriveBC: the highway webcams of British Columbia.

Free, no key, Open Government Licence - British Columbia. The official list
(checked live on 1 December 2026: 1,045 cameras) is a CSV file from the
province's data catalogue; it changes rarely, so it is fetched once a week:

    "id","cam_group","camName","links_camDetailsPage","links_imageURL","highway_number",
    "caption","credit","region_name","orientation","latitude","longitude","elevation"
    "999","998","Haney Bypass - SE","https://www.drivebc.ca/cameras/999",
    "https://www.drivebc.ca/images/999.jpg","7","Highway 7 ... looking southeast.","",
    "Lower Mainland","SE","49.211874","-122.602518","15"

A new picture about every 15 minutes. The "credit" column is mostly notes
("relies on solar power ..."), now and then another owner's name; it is shown
after the caption, with any HTML taken out.
"""

import re
from dataclasses import replace

from ..model import text

_TAG = re.compile(r"<[^>]*>")


def tidy(camera, record, sub):
    note = text(_TAG.sub(" ", record.get("credit") or ""))
    if not note:
        return camera
    return replace(camera, extra=text(f"{camera.extra} {note}" if camera.extra else note))


DRIVEBC = {
    "id": "ca-bc",
    "label": "DriveBC highway webcams (British Columbia)",
    "credit": "Contains information licensed under the Open Government Licence – British Columbia",
    "link": "https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc",
    "licence": "Open Government Licence - British Columbia",
    "hosts": ["catalogue.data.gov.bc.ca", "www.drivebc.ca"],
    "media_hosts": ["www.drivebc.ca"],
    "list_max_age": 7 * 24 * 3600,

    "urls": ["https://catalogue.data.gov.bc.ca/dataset/6b39a910-6c77-476f-ac96-7b4f18849b1c/resource/"
             "a9d52d85-8402-4ce7-b2ac-a2779837c48a/download/webcams.csv"],
    "max_bytes": 4 * 1024 * 1024,         # the real file is about 0.26 MB

    "format": "csv",
    "fields": {
        "id": "id",
        "name": ["camName", "caption"],
        "lat": "latitude",
        "lon": "longitude",
        "url": "links_imageURL",
        "page": "links_camDetailsPage",
        "direction": "orientation",
        "extra": "caption",
    },
    "bounds": [-140.0, 48.0, -113.5, 60.5],   # British Columbia, with a little room

    "kind": "road",
    "mode": "image",
    "refresh_s": 900,
    "tidy": tidy,
}

SOURCES = [DRIVEBC]
