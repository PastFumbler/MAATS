"""London: Transport for London's JamCams (traffic cameras).

Free, open licence (TfL Open Data, based on the Open Government Licence).
888 cameras listed, 804 marked available when checked; a new picture about
every 5 minutes.

Checked live on 1 December 2026: the list answered without a key (HTTP 200,
1.1 MB, Access-Control-Allow-Origin *), and one picture came back as a JPEG
that was 2 minutes old.

The list is a JSON list of places. What we need sits in a list of key/value
pairs inside each place:

    {"id": "JamCams_00002.00865", "commonName": "A406 Billet Upass E",
     "placeType": "JamCam", "lat": 51.60067, "lon": -0.01594,
     "additionalProperties": [
        {"category": "payload", "key": "available", "value": "true", ...},
        {"category": "payload", "key": "imageUrl",
         "value": "https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00002.00865.jpg", ...},
        {"category": "payload", "key": "videoUrl", "value": "https://...00002.00865.mp4", ...},
        {"category": "cameraView", "key": "view", "value": "West", ...}]}

The key. TfL answers without one, but its licence presumes a registered
user, so MAATS lets the user enter his own free key (never one of ours):
TFL.set_key("...") adds it to the list address as app_key. The pictures need
no key. TfL's limit is 500 calls a minute; this source makes one a day.
"""

import re
from dataclasses import replace
from urllib.parse import urlencode

from ..generic import GenericSource

LIST = "https://api.tfl.gov.uk/Place/Type/JamCam"
PICTURES = "https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/"
_KEY = re.compile(r"[A-Za-z0-9]{8,64}")


def _property(record, key):
    """The value of one key/value pair of a place, or None."""
    for item in record.get("additionalProperties") or []:
        if isinstance(item, dict) and item.get("key") == key:
            return item.get("value")
    return None


def tidy(camera, record, sub):
    """Drop a camera TfL marks as not available; note which way it looks."""
    if str(_property(record, "available")).strip().lower() == "false":
        return None
    view = _property(record, "view")
    view = " ".join(view.split())[:200] if isinstance(view, str) else ""
    return replace(camera, direction=view or None)


class TflSource(GenericSource):
    """The generic connector, plus the user's own optional key."""

    has_key = False

    def set_key(self, key) -> None:
        """Use this key from now on ("" or None: go without). A key that does
        not look like one is ignored, so nothing odd ends up in an address."""
        key = key.strip() if isinstance(key, str) else ""
        self.has_key = bool(_KEY.fullmatch(key))
        self.urls = [LIST + ("?" + urlencode({"app_key": key}) if self.has_key else "")]


TFL = TflSource({
    "id": "gb-tfl",
    "label": "London traffic cameras (TfL JamCams)",
    "credit": "Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 "
              "and Geomni UK Map data © and database rights [2019]",
    "link": "https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service",
    "licence": "TfL Open Data licence",
    "default_on": True,
    # The pictures are in TfL's bucket on Amazon's shared host: only that folder is ours.
    "hosts": ["api.tfl.gov.uk", "s3-eu-west-1.amazonaws.com"],
    "media_hosts": ["s3-eu-west-1.amazonaws.com"],
    "list_hosts": ["api.tfl.gov.uk"],      # the engine itself never asks Amazon's host
    "page_policy": {"img": [PICTURES]},    # the folder, not the whole shared host
    "list_max_age": 24 * 3600,

    "urls": [LIST],
    "max_bytes": 8 * 1024 * 1024,         # the real list is a little over one megabyte

    "format": "json",
    "each": "additionalProperties",       # one camera per key/value pair that is the picture
    "fields": {
        "id": [{"from": "id", "regex": r"^JamCams_(.+)$"}, "id"],
        "name": "commonName",
        "lat": "lat",
        "lon": "lon",
        "url": "sub.value",
    },
    "filters": [
        {"field": "placeType", "equals": "JamCam"},
        {"field": "sub.key", "equals": "imageUrl"},
        {"field": "sub.value", "matches": "^" + re.escape(PICTURES) + r"[A-Za-z0-9._-]+\.jpg$"},
    ],
    "bounds": [-0.75, 51.2, 0.55, 51.8],  # Greater London, with a little room

    "kind": "city",
    "mode": "image",
    "refresh_s": 300,
    "tidy": tidy,
})

SOURCES = [TFL]
