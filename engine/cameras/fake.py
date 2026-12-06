"""Made-up cameras for development and tests (--source fake).

Eight cameras stand round each port of the made-up fleet (engine/sources/fake.py),
two of each way of showing: a still picture, live video, a YouTube stream and
a link. Nothing here is a real camera and nothing is contacted: the list is
built in memory, and every address is on a name ending in ".invalid", which
by the internet's own rules never leads anywhere. The window tests answer
those addresses themselves, or check that they are asked for.

The same list every time: nothing here is random.
"""

import math

from ..sources.fake import PORTS
from .base import CameraSource
from .model import make_camera

PICTURE_HOST = "pictures.maats-test.invalid"
VIDEO_HOST = "video.maats-test.invalid"
PAGE_HOST = "www.maats-test.invalid"
# In the shape of a YouTube video id (11 characters); no such video exists.
VIDEO_ID = "MAATStest00"
KINDS = ("port", "road", "city", "airport", "weather", "other", "port", "road")
MODES = ("image", "hls", "youtube", "link", "image", "hls", "youtube", "link")
RING_KM = 3.0                  # how far from the port's middle the cameras stand


class FakeCameras(CameraSource):
    id = "fake-cameras"
    label = "Test cameras"
    credit = ""                          # made up: nobody to credit
    link = ""
    licence = ""
    hosts = (PICTURE_HOST, VIDEO_HOST)
    media_hosts = (PICTURE_HOST, VIDEO_HOST)
    page_policy = {"img": [f"https://{PICTURE_HOST}"], "media": [f"https://{VIDEO_HOST}"],
                   "frame": ["https://www.youtube-nocookie.com", "https://www.youtube.com"]}
    list_max_age = 3600.0
    max_cameras = 2000

    async def fetch(self, session):
        return self.accept(self.build())

    def build(self) -> list:
        cameras = []
        for number, (port, lat, lon, _seaward, _weight) in enumerate(PORTS):
            for spot in range(len(MODES)):
                angle = math.radians(spot * 360.0 / len(MODES))
                at_lat = lat + math.cos(angle) * RING_KM / 111.32
                at_lon = lon + math.sin(angle) * RING_KM / (111.32 * math.cos(math.radians(lat)))
                mode, their_id = MODES[spot], f"{number:02d}-{spot}"
                url = {"image": f"https://{PICTURE_HOST}/{their_id}.jpg",
                       "hls": f"https://{VIDEO_HOST}/{their_id}/playlist.m3u8",
                       "youtube": VIDEO_ID,
                       "link": f"https://{PAGE_HOST}/camera/{their_id}"}[mode]
                cameras.append(make_camera(
                    self.id, their_id, f"{port} test camera {spot + 1}", at_lat, at_lon,
                    kind=KINDS[spot], mode=mode, url=url,
                    refresh_s=60 if mode == "image" else None,
                    direction=("North", "East", "South", "West")[spot % 4] if mode == "image" else None,
                    extra="YouTube channel: Planeteer - MAATS test channel" if mode == "youtube" else None,
                    page=f"https://{PAGE_HOST}/about/{their_id}" if spot % 2 == 0 else None,
                    still=f"https://{PICTURE_HOST}/{their_id}-still.jpg" if mode == "hls" else None))
        return [camera for camera in cameras if camera is not None]
