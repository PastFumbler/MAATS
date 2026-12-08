"""The interface every camera source implements, and the one way to download.

A camera source is one named service that publishes a list of cameras. It
says who it is, what credit its terms ask for, which hosts it may contact, and
how to fetch its list:

    class Somewhere(CameraSource):
        id = "somewhere"                       # short, lower case; part of every camera id
        label = "Somewhere road cameras"       # shown to the user
        credit = "Somewhere Roads Agency"      # the EXACT wording the terms ask for
        link = "https://roads.example"         # where the credit links to ("" if nowhere)
        licence = "CC BY 4.0"                  # a few words; shown beside the credit
        default_on = True                      # False = opt-in: off until the user switches it on
        hosts = ("api.roads.example", "img.roads.example")
        media_hosts = ("img.roads.example",)   # optional, see below
        list_max_age = 24 * 3600.0             # seconds a cached list is good for

        async def fetch(self, session) -> list[Camera]: ...

`hosts` are the ONLY host names the source may contact for its list and that
its pictures or video may come from. Exact names, lower case; "*.example.org"
means any name under example.org. `media_hosts` is the part of them the WINDOW
loads pictures or video from. Leave it out and it is the same as `hosts`.

Two things enforce this, so a source cannot stray by accident:

  * get_bytes() refuses an address whose host is not in `hosts`, follows a
    redirect only to a host that is, and stops reading at a size cap;
  * accept() (run by the store on every list) drops a camera in "image" or
    "hls" mode whose address is not on `media_hosts`.

A "link" camera may point anywhere public: it is only ever opened by the
user's own click, in the user's own browser, and MAATS never loads it. Even
so accept() runs every link through links.py and drops the ones that point
straight at a camera's own web server (a bare number address, an odd port, a
home-connection name). A "youtube" camera carries an id, not an address; a
source of those declares YouTube's player hosts as its media_hosts.

The page's Content-Security-Policy is built from policy(): by default every
media host as a picture source ("https://host"). A source whose video is on
an odd port, whose pictures share a host with strangers, or that is shown in
a frame says so in `page_policy` (see iowa_dot.py, london_tfl.py and
youtube_streams.py).

Most sources need no class at all: see generic.py and the README.

One kind of source is different: a service with far too many cameras for one
list, which is asked "which cameras are in this box?" instead. That is a
ViewSource (at the foot of this file; sources/windy.py is the one there is).
"""

import asyncio
import logging
from abc import ABC, abstractmethod
from dataclasses import replace
from urllib.parse import urljoin, urlsplit

import aiohttp

from .. import PLAIN_USER_AGENT
from .links import why_not
from .model import Camera, host_of

log = logging.getLogger(__name__)

# Sent with every request. A source adds the headers its service asks for.
HEADERS = {"User-Agent": PLAIN_USER_AGENT, "Accept-Encoding": "gzip, deflate"}

MAX_BYTES = 16 * 1024 * 1024        # one list, after unpacking; a source may ask for less
HARD_MAX_BYTES = 64 * 1024 * 1024   # ... or more, but never more than this
MAX_CAMERAS = 5000                  # one source; a source may ask for less
HARD_MAX_CAMERAS = 25000            # ... or more, but never more than this
REQUEST_SECONDS = 60.0              # give up on one request after this
MAX_REDIRECTS = 3
DEFAULT_RETRY_AFTER = 15 * 60.0     # when told to slow down without being told how long


class SourceError(Exception):
    """The service answered something this source cannot use. The text is shown to the user."""

    status: int | None = None       # the HTTP status, when that was the trouble


class Busy(SourceError):
    """HTTP 429 or 503: we were told to slow down."""

    def __init__(self, retry_after: float = DEFAULT_RETRY_AFTER):
        super().__init__("the service asked us to slow down")
        self.retry_after = retry_after


def host_allowed(host: str, hosts) -> bool:
    """Is this host name one of `hosts`? ("*.example.org" covers names under example.org.)"""
    host = host.lower().rstrip(".")
    for allowed in hosts:
        allowed = allowed.lower()
        if allowed.startswith("*."):
            if host.endswith(allowed[1:]) and len(host) > len(allowed) - 1:
                return True
        elif host == allowed:
            return True
    return False


async def get_bytes(session: aiohttp.ClientSession, url: str, hosts, *, headers=None,
                    max_bytes: int = MAX_BYTES, allow_http: bool = False,
                    seconds: float = REQUEST_SECONDS, redirects: int = MAX_REDIRECTS, before_hop=None) -> bytes:
    """Download one list, politely and within limits. Raises SourceError.

    Only https (plain http only if `allow_http`, which the tests use), only
    the hosts given, redirects followed by hand so that each hop is checked,
    and never more than `max_bytes` (counted after unpacking gzip). `seconds`
    is how long to wait for the whole answer (a slow map query may ask for
    more, never more than five minutes); `redirects` how many to follow.
    `before_hop`: awaited before each redirect is followed (a source that
    counts and spaces its requests counts that one too; it may raise to stop).
    """
    max_bytes = max(1, min(int(max_bytes), HARD_MAX_BYTES))
    sent = {**HEADERS, **(headers or {})}
    timeout = aiohttp.ClientTimeout(total=max(1.0, min(float(seconds), 300.0)))
    for hop in range(max(0, min(int(redirects), MAX_REDIRECTS)) + 1):
        parts = urlsplit(url)
        if parts.scheme != "https" and not (allow_http and parts.scheme == "http"):
            raise SourceError("the list address is not https")
        if not host_allowed(parts.hostname or "", hosts):
            raise SourceError(f"{parts.hostname or 'this address'} is not one of this source's hosts")
        if hop and before_hop is not None:
            await before_hop()
        try:
            async with session.get(url, headers=sent, timeout=timeout, allow_redirects=False) as answer:
                if answer.status in (301, 302, 303, 307, 308) and answer.headers.get("Location"):
                    url = urljoin(url, answer.headers["Location"])
                    continue
                if answer.status in (429, 503):
                    raise Busy(_retry_after(answer.headers.get("Retry-After")))
                if answer.status != 200:
                    refused = SourceError(f"the service answered HTTP {answer.status}")
                    refused.status = answer.status
                    raise refused
                parts_read, size = [], 0
                async for chunk in answer.content.iter_chunked(64 * 1024):
                    size += len(chunk)
                    if size > max_bytes:
                        raise SourceError(f"the list is larger than {max_bytes // 1024} kB")
                    parts_read.append(chunk)
                return b"".join(parts_read)
        except asyncio.TimeoutError:
            raise SourceError("the service did not answer in time") from None
        except aiohttp.ClientError as error:
            raise SourceError(f"could not reach the service ({type(error).__name__})") from None
    raise SourceError("too many redirects" if redirects > 0 else "the service sent us elsewhere, which is not followed")


def _retry_after(value) -> float:
    """Seconds from a Retry-After header (only the plain-seconds form is read)."""
    try:
        seconds = float(value)
    except (TypeError, ValueError):
        return DEFAULT_RETRY_AFTER
    return min(max(seconds, 60.0), 6 * 3600.0)


class CameraSource(ABC):
    id: str            # stable and short, e.g. "fi": lower-case letters, digits, "-"
    label: str         # shown to the user, e.g. "Finland road weather cameras"
    credit: str        # the exact attribution wording the source's terms ask for
    link = ""          # the address the credit links to
    licence = ""       # a few words on the terms, e.g. "CC BY 4.0"
    default_on = True  # False for an opt-in source: off until switched on in settings
    hosts: tuple[str, ...] = ()               # every host this source may contact or show
    media_hosts: tuple[str, ...] | None = None  # the hosts the window loads from; None = hosts
    # What the page's Content-Security-Policy must allow for this source, when
    # "every media host as a picture source" is not right: a dict with any of
    # "img", "media" (video, and hls.js fetching it) and "frame", each a list
    # of CSP sources such as "https://video.example:8888". None = the default.
    page_policy: dict | None = None
    list_max_age = 24 * 3600.0                # seconds a cached list is good for
    max_cameras = MAX_CAMERAS
    view_driven = False                       # True only for a ViewSource (below)
    # The map shows this source's cameras from this zoom on (a ViewSource is
    # also never asked while the map is zoomed out further). Only a short,
    # hand-picked list may show from further out (the YouTube streams: 5).
    min_zoom = 9

    @abstractmethod
    async def fetch(self, session: aiohttp.ClientSession) -> list[Camera]:
        """Fetch the whole list and return it as cameras.

        Called rarely (when the cached list is older than list_max_age). Use
        get_bytes() for every request. Raise SourceError (or let any error
        escape) when the list cannot be had: the store keeps the old list and
        tries again later, waiting longer each time.
        """

    def more_about(self, camera: Camera) -> dict:
        """Extra keys for this camera's detail record (none by default)."""
        return {}

    def page_hosts(self) -> tuple[str, ...]:
        """The hosts the window may load this source's pictures or video from."""
        return tuple(self.hosts if self.media_hosts is None else self.media_hosts)

    def policy(self) -> dict[str, list[str]]:
        """What the page's Content-Security-Policy must allow for this source:
        {"img": [...], "media": [...], "frame": [...]}, each a list of CSP
        sources ("https://host", with a port or a folder where it matters)."""
        if self.page_policy is not None:
            given = self.page_policy
        else:
            given = {"img": [f"https://{host}" for host in self.page_hosts()]}
        return {part: list(given.get(part, ())) for part in ("img", "media", "frame")}

    def accept(self, cameras) -> list[Camera]:
        """Keep the cameras that are really this source's and that may be shown.

        Dropped: anything that is not a Camera, a camera of another source, a
        second camera with the same id, a picture or video on a host this
        source did not declare, a link that points straight at a camera's own
        web server (see links.py), and everything past the camera cap. A
        `page` or `still` that fails the same checks is taken off the camera.
        """
        cap = max(1, min(int(self.max_cameras), HARD_MAX_CAMERAS))
        allowed = self.page_hosts()
        prefix = f"c:{self.id}:"
        kept: dict[str, Camera] = {}
        for camera in cameras or ():
            if not isinstance(camera, Camera) or camera.source != self.id:
                continue
            if not camera.id.startswith(prefix) or camera.id in kept:
                continue
            if camera.mode in ("image", "hls") and not host_allowed(host_of(camera.url), allowed):
                continue
            if camera.mode == "link" and why_not(camera.url) is not None:
                continue
            if camera.page is not None and why_not(camera.page) is not None:
                camera = replace(camera, page=None)
            if camera.still is not None and not host_allowed(host_of(camera.still), allowed):
                camera = replace(camera, still=None)
            kept[camera.id] = camera
            if len(kept) >= cap:
                break
        return list(kept.values())


class ViewSource(CameraSource):
    """A source that is asked for the area in view instead of one whole list.

    The store never calls fetch() on it and keeps no file for it. Instead:

      * when the window asks for the cameras in a box, the store calls
        cover(session, bbox, zoom, arrived). The source fetches what it does
        not yet hold for that box (keeping its own cache and its own request
        budget) and calls arrived() each time it has more to show;
      * cameras() is everything the source holds right now;
      * fresh(session, camera) is called when one camera's details are
        opened, for a service whose picture addresses stop working after a
        while: it answers the camera again with addresses that work now;
      * more_about(camera) adds keys to that camera's detail record.

    `error` is why the last request failed ("" if it did not), `detail` one
    line for the user, `answered` when the service last answered.
    """

    view_driven = True
    error = ""
    detail = ""
    answered: float | None = None

    async def fetch(self, session: aiohttp.ClientSession) -> list[Camera]:
        return []            # there is no whole list

    @abstractmethod
    async def cover(self, session: aiohttp.ClientSession, bbox, zoom: float, arrived=None) -> None:
        """Make sure the cameras of this box (west, south, east, north; west
        greater than east crosses the 180 degree line) are in hand, as far as
        the request budget allows. Must not raise for a failed request: keep
        what is held, and say why in `error`."""

    @abstractmethod
    def cameras(self) -> list[Camera]:
        """Every camera held right now."""

    async def fresh(self, session: aiohttp.ClientSession, camera: Camera) -> Camera:
        """The same camera with addresses that work now. Never raises."""
        return camera
