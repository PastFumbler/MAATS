"""YouTube live streams at ports, canals, straits and airports: a hand-picked list.

No open, official list of port or airport cameras exists anywhere, so this
one is made by hand: 30 long-running live streams (19 ports, canals and
straits, 9 airports, 2 city views), kept in youtube_streams.json beside this
file. Every stream was checked live on 1 December 2026; the file says how.

Nothing is downloaded: the list ships with MAATS. A stream is only ever
played in YouTube's own player, inside a frame, when the user clicks its
marker; that is the only moment YouTube is contacted. Each stream belongs to
its channel, which is named with it (`extra`) and must be shown as the credit.

A camera's `url` is not an address. It is the video id (11 characters) or,
for a channel that runs a single stream, the channel id ("UC" + 22), which
keeps working when the owner restarts the stream under a new video id.
`page` is the stream's page on YouTube, for "open in browser".

Made For Kids: YouTube marks some videos "Made For Kids", and its rules ask
an app to turn off tracking for those. MAATS itself tracks no one (no
analytics, and its only cookie is the window's sign-in key to its own
engine), but the list keeps none anyway: each
entry's "made_for_kids" is false (checked by hand on YouTube) or null (not
checked yet), and an entry marked true is never offered. A value that is
none of those three is dropped too.

Streams end, move and get their embedding switched off without notice. A
maintainer re-checks the list before each release (oEmbed only, plus
looking at each stream on YouTube by hand):

    .venv\\Scripts\\python.exe -m engine.cameras.tools.check_streams
"""

import asyncio
import json
import re
from pathlib import Path

from ..base import CameraSource, SourceError
from ..model import make_camera

LIST_FILE = Path(__file__).resolve().parent / "youtube_streams.json"
MAX_FILE_BYTES = 1024 * 1024
_OUR_ID = re.compile(r"[a-z0-9-]{1,48}")
_VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_CHANNEL_ID = re.compile(r"UC[A-Za-z0-9_-]{22}")


class YouTubeStreams(CameraSource):
    id = "youtube"
    label = "YouTube live streams: ports and airports"
    credit = "Live on YouTube; each stream belongs to the channel named with it"
    # YouTube's rules: a link to its Terms of Service wherever its player is shown.
    link = "https://www.youtube.com/t/terms"
    licence = "YouTube's own player only"
    default_on = True
    hosts = ()                           # the list ships with MAATS: nothing to contact
    # Where the window's frame may load the player from.
    media_hosts = ("www.youtube-nocookie.com", "www.youtube.com")
    page_policy = {"frame": ["https://www.youtube-nocookie.com", "https://www.youtube.com"]}
    list_max_age = 3600.0                # reading a shipped file costs nothing
    max_cameras = 200

    def __init__(self, path: Path = LIST_FILE):
        self.path = Path(path)
        self.report: dict = {}

    async def fetch(self, session):
        try:
            payload = await asyncio.to_thread(self._read_file)
        except OSError:
            raise SourceError("the list of YouTube streams is missing") from None
        return self.read(payload)

    def _read_file(self) -> bytes:
        with open(self.path, "rb") as file:
            return file.read(MAX_FILE_BYTES)

    def read(self, payload: bytes):
        """Turn the list file into cameras. A bad entry only costs itself."""
        try:
            listing = json.loads(payload)
        except (ValueError, UnicodeError):
            raise SourceError("the list of YouTube streams is not readable") from None
        streams = listing.get("streams") if isinstance(listing, dict) else None
        if not isinstance(streams, list):
            raise SourceError("the list of YouTube streams holds no streams")
        dropped: dict[str, int] = {}
        cameras = []
        for stream in streams:
            camera, why = self._camera(stream)
            if camera is None:
                dropped[why] = dropped.get(why, 0) + 1
            else:
                cameras.append(camera)
        kept = self.accept(cameras)
        if len(kept) < len(cameras):
            dropped["same id twice"] = len(cameras) - len(kept)
        self.report = {"records": len(streams), "cameras": len(kept), "dropped": dropped}
        return kept

    def _camera(self, stream):
        """One camera from one entry of the list, or None and the reason."""
        if not isinstance(stream, dict):
            return None, "not an entry"
        our_id, video, channel = stream.get("id"), stream.get("video_id"), stream.get("channel_id")
        if not isinstance(our_id, str) or not _OUR_ID.fullmatch(our_id):
            return None, "no usable id"
        if not isinstance(video, str) or not _VIDEO_ID.fullmatch(video):
            return None, "no video id"
        by_channel = stream.get("embed") == "channel"
        if by_channel and not (isinstance(channel, str) and _CHANNEL_ID.fullmatch(channel)):
            return None, "no channel id"
        owner = stream.get("channel")
        if not isinstance(owner, str) or not owner.strip():
            return None, "no channel name to credit"
        kids = stream.get("made_for_kids")
        if kids is True:
            return None, "made for kids"
        if kids is not None and kids is not False:
            return None, "made for kids: not true, false or null"
        camera = make_camera(
            self.id, our_id, stream.get("name"), stream.get("lat"), stream.get("lon"),
            kind=stream.get("kind"), mode="youtube", url=channel if by_channel else video,
            extra=f"YouTube channel: {owner.strip()}",
            page=f"https://www.youtube.com/watch?v={video}")
        return camera, "no position, or an unknown kind"


SOURCES = [YouTubeStreams()]
