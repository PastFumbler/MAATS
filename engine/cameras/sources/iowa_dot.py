"""Iowa DOT traffic cameras: still pictures, and live video for about half.

Free, no key, CC BY 4.0. The list (checked live on 1 December 2026: 1,251
views, 690 of them with live video) is GeoJSON from the state's ArcGIS
service, asked for 1,000 at a time:

    {"type": "Feature", "id": 964509,
     "geometry": {"type": "Point", "coordinates": [-91.086669, 41.643584]},
     "properties": {"Desc_": "Parking Only: I-80 EB MM 268 near Wilton",
                    "ImageName": "RA80EB268 - Center", "Route": "I-80",
                    "ImageURL": "https://atmsqf.iowadot.gov/snapshots/Public/RestAreas/RA80EB268-01-CENTER.jpg",
                    "VideoURL": null, "Type": "Rest Area/Parking", "FID": 964509, ...}}

Where "VideoURL" is given it is an HLS playlist such as
https://video3.iowadot.gov:8888/ankeny/80tv080lb/playlist.m3u8, and the
camera is shown as live video; its still picture is kept as the camera's
"still", so there is something to show if the video does not play.

The video hosts answer on port 8888, not the usual one, and a page policy
entry without a port only covers the usual one: "page_policy" below says so.
"""

from dataclasses import replace

from ..base import host_allowed
from ..model import host_of, public_address

VIDEO_HOSTS = ("video2.iowadot.gov", "video3.iowadot.gov", "video4.iowadot.gov")
VIDEO_PORT = 8888


def tidy(camera, record, sub):
    """Live video where the list gives a playlist on a host we know; else the still."""
    properties = record.get("properties") or {}
    video = public_address(properties.get("VideoURL"))
    if video and video.startswith("https://") and video.endswith(".m3u8") \
            and host_allowed(host_of(video), VIDEO_HOSTS):
        return replace(camera, mode="hls", url=video, refresh_s=None, still=camera.url)
    return camera


IOWA_DOT = {
    "id": "us-iowa",
    "label": "Iowa DOT traffic cameras",
    "credit": "Iowa DOT",
    "link": "https://data.iowadot.gov/",
    "licence": "CC BY 4.0",
    "hosts": ["services.arcgis.com", "atmsqf.iowadot.gov", *VIDEO_HOSTS],
    "media_hosts": ["atmsqf.iowadot.gov", *VIDEO_HOSTS],
    "list_hosts": ["services.arcgis.com"],
    "page_policy": {"img": ["https://atmsqf.iowadot.gov"],
                    "media": [f"https://{host}:{VIDEO_PORT}" for host in VIDEO_HOSTS]},
    "list_max_age": 24 * 3600,

    "urls": ["https://services.arcgis.com/8lRhdTsQyJpO52F1/arcgis/rest/services/Traffic_Cameras_View/"
             "FeatureServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=geojson"
             "&orderByFields=FID&resultRecordCount=1000"],
    "paging": {"param": "resultOffset", "start": 0, "step": 1000, "page_size": 1000, "max_pages": 5},
    "max_bytes": 8 * 1024 * 1024,         # a full page is about 0.7 MB

    "format": "geojson",
    "fields": {
        # The picture's file name (".jpg" or ".jpeg") is the steadiest id the list has.
        "id": {"from": "properties.ImageURL", "regex": r"(?i)/([^/]+)\.jpe?g$"},
        "name": ["properties.Desc_", "properties.ImageName"],
        "url": "properties.ImageURL",
        "extra": "properties.ImageName",
    },
    "bounds": [-97.0, 40.0, -89.8, 43.8],     # Iowa, with a little room

    "kind": "road",
    "mode": "image",
    "refresh_s": 300,
    "tidy": tidy,
}

SOURCES = [IOWA_DOT]
