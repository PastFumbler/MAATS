"""The Camera record: the one shape every camera source produces.

    id          "c:<source>:<their id>", e.g. "c:fi:C0150301". Unique, stable,
                safe in an address (letters, digits and . _ ~ - only after "c:")
    source      the id of the CameraSource it came from, e.g. "fi"
    name        what to call it, e.g. "vt2 Karkkila Korpi"
    lat, lon    degrees
    kind        what it looks at: one of KINDS
    mode        how it is shown: one of MODES
                  "image"    a still picture, shown in the app, reloaded every refresh_s
                  "hls"      live video (an .m3u8 playlist), shown in the app
                  "youtube"  YouTube's own player; url is the bare video id
                             (11 characters) or channel id ("UC" + 22 characters)
                  "link"     nothing shown in the app: url opens in the user's browser
    url         the picture, the playlist, the page, or the YouTube id (see mode)
    refresh_s   how often the picture changes, in seconds, or None if unknown or live
    direction   which way it looks, as the source words it ("North", "Towards Turku"), or None
    bearing     the same in degrees (0 = north, 90 = east), or None
    extra       one more short line worth showing ("View 02", "Daylight only"), or None
    page        the owner's own page for this camera, when the source wants a
                link shown (or it is simply useful), or None
    still       for live video only: a still picture of the same view, to show
                when the video cannot be played, or None

A source builds cameras with make_camera(), which tidies the values and
returns None for anything that cannot be shown: no coordinates, a private or
password-carrying address, an unknown kind or mode. So a bad row never becomes
a camera and never stops the rest of the list.
"""

import ipaddress
import math
import re
from dataclasses import asdict, dataclass
from urllib.parse import urlsplit

KINDS = ("road", "city", "port", "airport", "weather", "other")
MODES = ("image", "hls", "youtube", "link")

MAX_NAME = 160       # characters; longer names are cut
MAX_TEXT = 200       # direction and extra
MAX_URL = 2000

_UNSAFE_IN_ID = re.compile(r"[^A-Za-z0-9._~-]")
_SOURCE_ID = re.compile(r"[a-z0-9-]{1,24}")
_YOUTUBE_VIDEO = re.compile(r"[A-Za-z0-9_-]{11}")
_YOUTUBE_CHANNEL = re.compile(r"UC[A-Za-z0-9_-]{22}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")
# Host names that only mean something inside somebody's own network.
_PRIVATE_ENDINGS = (".local", ".lan", ".internal", ".intranet", ".home", ".localhost")


@dataclass(frozen=True, slots=True)
class Camera:
    id: str
    source: str
    name: str
    lat: float
    lon: float
    kind: str
    mode: str
    url: str
    refresh_s: int | None = None
    direction: str | None = None
    bearing: float | None = None
    extra: str | None = None
    page: str | None = None
    still: str | None = None

    def to_dict(self) -> dict:
        """The full record, as it is cached on disk and sent to the window."""
        return asdict(self)

    def marker(self) -> list:
        """The few values a map marker needs: [id, lat, lon, mode, kind]."""
        return [self.id, self.lat, self.lon, self.mode, self.kind]

    @staticmethod
    def from_dict(record) -> "Camera | None":
        """A camera read back from a cache file, checked again; None if it is not sound."""
        if not isinstance(record, dict):
            return None
        camera_id_ = record.get("id")
        source = record.get("source")
        if not isinstance(camera_id_, str) or not isinstance(source, str):
            return None
        prefix = f"c:{source}:"
        if not camera_id_.startswith(prefix):
            return None
        return make_camera(
            source, camera_id_[len(prefix):], record.get("name"), record.get("lat"), record.get("lon"),
            kind=record.get("kind"), mode=record.get("mode"), url=record.get("url"),
            refresh_s=record.get("refresh_s"), direction=record.get("direction"),
            bearing=record.get("bearing"), extra=record.get("extra"), page=record.get("page"),
            still=record.get("still"))


def camera_id(source: str, their_id) -> str:
    """ "c:<source>:<their id>", with anything unsafe in an address turned into "_"."""
    return f"c:{source}:{_UNSAFE_IN_ID.sub('_', str(their_id).strip())[:80]}"


def number(value) -> float | None:
    """A finite number from a number or from text ("60.05", " 60,05 "), else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) else None
    if isinstance(value, str):
        text = value.strip()
        if "," in text and "." not in text:
            text = text.replace(",", ".")      # a decimal comma
        try:
            found = float(text)
        except ValueError:
            return None
        return found if math.isfinite(found) else None
    return None


def text(value, limit: int = MAX_TEXT) -> str | None:
    """Tidy one line of text: no control characters, no doubled spaces, not too long."""
    if value is None or isinstance(value, (bool, dict, list)):
        return None
    cleaned = " ".join(_CONTROL.sub(" ", str(value)).split())
    return cleaned[:limit] or None


def public_address(url) -> str | None:
    """The address if it is a plain public web address, else None.

    Refused: anything but http and https, a user name or password in the
    address, a bare IP address that is private or this PC, "localhost" and
    names that only exist inside a home or office network.
    """
    if not isinstance(url, str):
        return None
    url = url.strip()
    if not url or len(url) > MAX_URL or _CONTROL.search(url) or " " in url:
        return None
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        parts.port      # raises on a port that is not a number
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    if parts.username is not None or parts.password is not None:
        return None
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if "." not in host or host == "localhost" or host.endswith(_PRIVATE_ENDINGS):
            return None
    else:
        if not address.is_global:
            return None
    return url


def host_of(url: str) -> str:
    """The host name of an address, lower case ("" if it has none)."""
    try:
        return (urlsplit(url).hostname or "").lower()
    except ValueError:
        return ""


def make_camera(source: str, their_id, name, lat, lon, *, kind: str, mode: str, url,
                refresh_s=None, direction=None, bearing=None, extra=None, page=None,
                still=None) -> Camera | None:
    """Build a camera from loosely typed values, or None if it cannot be shown."""
    if not isinstance(source, str) or not _SOURCE_ID.fullmatch(source):
        return None
    if their_id is None or isinstance(their_id, (bool, dict, list)) or not str(their_id).strip():
        return None
    if kind not in KINDS or mode not in MODES:
        return None
    lat, lon = number(lat), number(lon)
    if lat is None or lon is None or not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
        return None
    if lat == 0.0 and lon == 0.0:
        return None                      # "no position", as many lists write it
    if mode == "youtube":
        url = url.strip() if isinstance(url, str) else ""
        if not (_YOUTUBE_VIDEO.fullmatch(url) or _YOUTUBE_CHANNEL.fullmatch(url)):
            return None
    else:
        url = public_address(url)
        if url is None:
            return None
    refresh = number(refresh_s)
    bearing = number(bearing)
    return Camera(
        id=camera_id(source, their_id), source=source,
        name=text(name, MAX_NAME) or "Camera",
        lat=round(lat, 6), lon=round(lon, 6), kind=kind, mode=mode, url=url,
        refresh_s=int(refresh) if refresh is not None and 1 <= refresh <= 7 * 86400 else None,
        direction=text(direction),
        bearing=round(bearing % 360.0, 1) if bearing is not None else None,
        extra=text(extra),
        page=public_address(page),
        still=public_address(still) if mode == "hls" else None)
