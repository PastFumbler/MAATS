"""Which links are safe to offer: the check every link-only camera goes through.

Used by the link-only sources (OpenStreetMap, Wikidata) to pick an address,
and by CameraSource.accept() in base.py as the last word on EVERY "link"
camera and every `page`, whatever source it came from.

A link-only camera is a marker with a button that opens the owner's page in
the user's own browser. MAATS never loads the page. Even so, the lists these
links come from are edited by anybody, and some entries point straight at a
camera's own built-in web server: a bare number address, an odd port, a
home-connection name, a maker's control page. Those are exactly the cameras
nobody meant to publish, so they are dropped here, however public they look.

So are the web sites that collect such cameras (directories of unsecured
cameras, and the search engines for devices left open): MAATS never sends
anybody there, whatever a list says.
"""

import ipaddress
import re
from urllib.parse import parse_qsl, unquote, urlsplit

from .model import public_address

# Host names handed out to home connections ("dynamic DNS"). A camera behind
# one of these is somebody's own device, not a published web page.
HOME_CONNECTION_ENDINGS = (
    ".dyndns.org", ".dyndns.info", ".dyndns.tv", ".dyndns.biz", ".dyndns-ip.com", ".dyndns-home.com",
    ".dnsalias.com", ".dnsalias.net", ".dnsalias.org", ".homeip.net", ".selfip.com", ".selfip.net",
    ".ddns.net", ".ddnsking.com", ".no-ip.org", ".no-ip.biz", ".no-ip.info", ".noip.me", ".hopto.org",
    ".zapto.org", ".sytes.net", ".servebeer.com", ".serveftp.com", ".servehttp.com", ".myftp.org",
    ".duckdns.org", ".dynv6.net", ".dynu.net", ".freeddns.org", ".mooo.com", ".myfritz.net",
    ".synology.me", ".myqnapcloud.com", ".selfhost.eu", ".selfhost.de", ".spdns.de", ".spdns.org",
    ".homelinux.net", ".homelinux.org", ".homeunix.net", ".homeunix.org", ".webhop.net", ".ignorelist.com",
    ".tplinkdns.com", ".asuscomm.com", ".dlinkddns.com", ".mynetgear.com", ".dvrdns.org", ".camdvr.org",
    # Network disks and recorders at home (Synology, QNAP, WD, camera makers' own services).
    ".myds.me", ".dsmynas.com", ".dsmynas.net", ".dsmynas.org", ".diskstation.me", ".i234.me",
    ".familyds.com", ".familyds.net", ".familyds.org", ".remotewd.com", ".hik-online.com",
    ".dahuaddns.com", ".quickddns.com", ".myfoscam.org", ".casacam.net", ".accesscam.org",
    ".keenetic.link", ".keenetic.pro", ".asuscomm.cn",
    # More dynamic-DNS services.
    ".no-ip.com", ".3utilities.com", ".bounceme.net", ".redirectme.net", ".serveblog.net",
    ".servegame.com", ".myvnc.com", ".gotdns.ch", ".gotdns.com", ".gotdns.org", ".ddns.me", ".ddns.info",
    ".ddns.us", ".ddns.name", ".ddnsfree.com", ".dynu.com", ".dns.army", ".dns.navy", ".v6.army", ".v6.navy",
    ".nsupdate.info", ".dedyn.io", ".freemyip.com", ".chickenkiller.com", ".strangled.net",
    ".twilightparadox.com", ".us.to", ".mywire.org", ".ooguy.com", ".kozow.com", ".gleeze.com",
    ".theworkpc.com", ".giize.com", ".dynamic-dns.net",
    # Tunnels from a PC or a device at home to the internet.
    ".ngrok.io", ".ngrok.app", ".ngrok-free.app", ".trycloudflare.com", ".loca.lt", ".serveo.net",
)

# Web sites that list cameras nobody meant to publish, and the search engines
# for devices left open. Never offered, whatever page of theirs is named.
DIRECTORY_SITES = (
    "insecam.org", "insecam.com", "insecam.cc", "insecam.net", "opentopia.com", "shodan.io",
    "censys.io", "censys.com", "zoomeye.org", "zoomeye.ai", "zoomeye.hk", "fofa.info", "fofa.so",
    "binaryedge.io", "criminalip.io", "onyphe.io", "leakix.net", "netlas.io", "hunter.how",
)
# A name that holds one of these words is such a site under another ending.
_DIRECTORY_WORDS = ("insecam", "opentopia", "shodan")

# Names that answer with whatever number is written into them
# ("192.168.1.5.nip.io"), or that always mean this very PC.
ANY_NUMBER_NAMES = (
    "nip.io", "sslip.io", "xip.io", "localtest.me", "lvh.me", "vcap.me", "lacolhost.com",
    "traefik.me", "local.gd", "fuf.me", "localho.st",
)

# A question part that carries a password: the page is not a public one. (A
# user name alone is not counted: official pages use "user=" for other things.)
_LOGIN_WORDS = frozenset(("pwd", "pass", "passwd", "password", "pw", "loginpas"))

# Pages and streams that camera makers build into the camera itself.
_CAMERA_OWN_PAGE = re.compile(
    r"/axis-cgi/|/mjpg/|/nphmotionjpeg|/snapshotjpeg|viewerframe|/view/(view|index|viewer_index)\.shtml"
    r"|/cgi-bin/(viewer/|snapshot\.cgi|video\.cgi|mjpg|camera|guest/)|/(snapshot|videostream|video|image|mjpeg)\.cgi"
    r"|/onvif|/control/userimage|/streaming/channels/|/isapi/|/webcapture\.jpg|/img/video\.mjpeg|/live/index\.html\?language"
    r"|/jpg/(\d+/)?image\.jpg|/local/viewer/|videostream\.(asf|cgi)|faststream|oneshotimage|/cgi-bin/[^?]*\.jpe?g"
    r"|/image/jpeg\.cgi|/tmpfs/(auto|snap)\.jpg|/-wvhttp-01-/|/record/current\.jpg|/video\.mjpe?g|/live\.sdp",
    re.IGNORECASE)
# An address written inside another one ("...?cam=http://80.1.2.3:81/image.jpg").
_INNER_ADDRESS = re.compile(r"https?://[^\s\"'<>]+", re.IGNORECASE)


def _under(host: str, sites) -> bool:
    """Is the host one of these sites, or a name under one of them?"""
    return any(host == site or host.endswith("." + site) for site in sites)


def why_not(url) -> str | None:
    """Why this one address may not be offered as a link; None if it may.

    Refused: anything public_address() refuses (not http or https, a user name
    or password in it, a private address), and on top of that every address
    whose host is a bare number, that names a port other than the web's own
    80 and 443, that sits on a home-connection name or on a name that stands
    for any number, that belongs to a directory of unsecured cameras, that
    carries a password in its question part, that is a camera's own built-in
    page, or that
    wraps another address which is one of these.
    """
    if public_address(url) is None:
        return "not a public web address"
    parts = urlsplit(url.strip())
    reason = _why_not_host(parts)
    if reason is not None:
        return reason
    rest = parts.path + ("?" + parts.query if parts.query else "")
    if any(name.lower() in _LOGIN_WORDS for name, _ in parse_qsl(parts.query, keep_blank_values=True)):
        return "sign-in details in the address"
    if _CAMERA_OWN_PAGE.search(rest):
        return "a camera's own built-in page"
    # A page that only wraps a camera's own server is no better than that server.
    for inner in _INNER_ADDRESS.findall(unquote(unquote(rest))):
        if public_address(inner) is None:
            return "it wraps an address that is not public"
        try:
            inner_parts = urlsplit(inner)
            inner_parts.port
        except ValueError:
            return "it wraps an address that is not public"
        reason = _why_not_host(inner_parts)
        if reason is not None:
            return "it wraps " + reason
    return None


def _why_not_host(parts) -> str | None:
    """What is wrong with the host and port of an address already split; None if nothing."""
    host = (parts.hostname or "").lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
        return "a bare number address"
    except ValueError:
        pass
    if host.replace(".", "").isdigit() or host.startswith("0x"):
        return "a bare number address"
    if _under(host, DIRECTORY_SITES) or any(word in host for word in _DIRECTORY_WORDS):
        return "a directory of unsecured cameras"
    if _under(host, ANY_NUMBER_NAMES):
        return "a name that stands for any number"
    if parts.port not in (None, 80, 443):
        return "an unusual port"
    if ("." + host).endswith(HOME_CONNECTION_ENDINGS):
        return "a home-connection name"
    return None


def first_good_link(value) -> tuple[str | None, str | None]:
    """(address, None) for the first usable address in a value, else (None, why not).

    A value may hold several addresses separated by ";" (OpenStreetMap does
    that). If ANY of them carries a password, the whole value is refused: the
    entry is not one a careful person wrote.
    """
    if not isinstance(value, str) or not value.strip():
        return None, "no address"
    choices = [part.strip() for part in value.split(";") if part.strip()]
    for choice in choices:
        if "@" in choice.split("?", 1)[0] and _has_login(choice):
            return None, "a password in the address"
    reason = "no address"
    for choice in choices[:4]:
        reason = why_not(choice)
        if reason is None:
            return choice, None
    return None, reason


def _has_login(url: str) -> bool:
    try:
        parts = urlsplit(url)
        return parts.username is not None or parts.password is not None
    except ValueError:
        return True
