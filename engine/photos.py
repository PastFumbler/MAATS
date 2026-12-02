"""One photo of a ship or plane, for the top of the details panel.

    photos = make_photos("live")
    answer = await photos.look("p:4ca87c", {"registration": "EI-EJG"})
    photos.page_of("p:4ca87c")            # the photo's own page, for POST /api/open
    photos.picture_sources()              # what the page's policy must let in (img-src)
    await photos.stop()

`look` answers the dict of GET /api/photo/<id> (docs/ARCHITECTURE.md,
"Photos"): {"found": False}, or

    {"found": True, "url": <the picture's address, unchanged>, "width", "height",
     "credit": <the line to show beside it>, "licence": <short name or None>,
     "licence_link": <the licence's page or None>, "page": <the photo's own page>,
     "source": <the service's name>}

It never raises and never answers an error: a photo that cannot be had is
simply not there.

Where it looks (docs/research/photos.md has the terms, word for word), and
what really came back on 2 December 2026:

  Planes
  1. Planespotters.net       GET https://api.planespotters.net/pub/photos/hex/<hex>
                             (/reg/<registration> when the address is not a real one)
       -> {"photos": [{"id": "..", "thumbnail": {"src": "https://t.plnspttrs.net/..",
           "size": {"width": 200, "height": 133}}, "thumbnail_large": {"src": ..,
           "size": {"width": 420, "height": 280}}, "link": "https://www.planespotters.net/
           photo/..?utm_source=api", "photographer": ".."}]}      ("photos": [] for none)
     Its terms: free, no key; the app's name must carry a contact address (it
     answers 403 otherwise; "MAATS/0.1 (<project address>)" was accepted); the
     photographer credited in text beside the picture; the picture a plain
     link to `link`; the addresses used unchanged; the picture fetched by the
     very program that shows it and never stored; the answer kept 24 hours at
     most.
  2. Wikimedia Commons       the category "<REGISTRATION> (aircraft)"
  3. Airport-Data.com        GET https://airport-data.com/api/ac_thumb.json?m=<HEX>&n=1&r=<REG>
       -> {"status": 200, "count": 1, "data": [{"image": "https://airport-data.com/
           images/aircraft/thumbnails/../...jpg", "link": "https://airport-data.com/
           aircraft/photo/..", "photographer": ".."}]}            (HTTP 404 for none)
     A 150-pixel thumbnail and a link; the permission is the site admin's
     word in a forum thread of 2015, so it comes last and is easy to drop:
     take "airportdata" out of PLANE_ORDER.

  Ships
  1. Wikimedia Commons       the file the ship's Open Waters record names
  2. Wikimedia Commons       the category that record names (usually "IMO <number>");
                             when it holds only sub-categories, the first of them
  3. Wikidata by IMO number  GET https://query.wikidata.org/sparql?format=json&query=...
       -> {"results": {"bindings": [{"img": {"value": "http://commons.wikimedia.org/
           wiki/Special:FilePath/<file name>"}, "cat": {"value": "IMO 9811000"}}]}}
     then step 1 or 2 with what it names.

  Wikimedia Commons          GET https://commons.wikimedia.org/w/api.php?action=query&..
       -> {"query": {"pages": {"<n>": {"ns": 6, "title": "File:..", "imageinfo": [{
           "thumburl": "https://thumb.wikimedia.org/..", "thumbwidth": 500,
           "thumbheight": 333, "descriptionurl": "https://commons.wikimedia.org/wiki/
           File:..", "mime": "image/jpeg", "extmetadata": {"Artist": {"value": "<html>"},
           "LicenseShortName": {"value": "CC BY-SA 2.0"}, "LicenseUrl": {"value":
           "https://creativecommons.org/licenses/by-sa/2.0"}, "AttributionRequired":
           {"value": "true"}}}]}}}}        (a sub-category is a page with "ns": 14)
     Each picture is under its own free licence, which asks for the author,
     the licence's name and a link to both: all three are in the answer.

Every other photo service is left out on its terms (photos.md, "Ruled out").

The rules this file keeps:

  * Asked only when a details panel opens for that one object. Nothing here
    runs by itself.
  * The engine asks for ADDRESSES only. It never fetches, stores or passes on
    a picture: the page loads it straight from the picture host.
  * Every answer, found or not, is remembered in memory for 24 hours (at most
    2,000 of them); for 10 minutes only when a service earlier in the line
    could not be asked. Nothing is written to disk.
  * One look-up asks at most SHIP_REQUESTS times, all services together.
  * Per service: never two requests within a second, a ceiling a minute and a
    ceiling a day (far under what each allows), and a pause after a failure
    (1, 2, 4 ... 30 minutes), a "slow down" (as long as it says) or a refusal
    (5, 10, 20, 30 minutes). A paused service is skipped.
  * Planespotters, Wikimedia Commons and Wikidata are sent
    engine.user_agent(with_address=True), the app's name with the project's
    public address, which they ask for. Airport-Data gets the plain name.
    Never an email address, never anything about the user.
  * An address is handed to the page only when it is https and on the hosts
    named here (PICTURE_HOSTS, PAGE_HOSTS, LICENCE_HOSTS); engine/policy.py
    lets the same picture hosts into the page's img-src and nothing else.
"""

import asyncio
import contextvars
import html
import json
import logging
import math
import re
import time
import unicodedata
from collections import OrderedDict, deque
from urllib.parse import quote, unquote, urlencode, urlsplit

import aiohttp

from . import user_agent
from .cameras.base import Busy, SourceError, get_bytes

log = logging.getLogger(__name__)

NOT_FOUND = {"found": False}
_PAGE_UNTIL = "_page_until"         # inside a remembered answer only: until when its page may be opened
_LEFT = contextvars.ContextVar("photo_requests_left")   # [how many requests this look-up may still make]

# ---------------------------------------------------------------- the services

PLANESPOTTERS_API = "https://api.planespotters.net/pub/photos"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
WIKIDATA_API = "https://query.wikidata.org/sparql"
AIRPORTDATA_API = "https://airport-data.com/api/ac_thumb.json"

# The hosts a picture may be loaded from by the page, per service. They are
# the ones seen in real answers; engine/policy.py lists the same names for the
# page's img-src (a test holds the two together).
PICTURE_HOSTS = {
    "planespotters": ("t.plnspttrs.net",),
    "commons": ("thumb.wikimedia.org", "upload.wikimedia.org"),
    "airportdata": ("airport-data.com",),
}
# The hosts a photo's own page may be on: the only addresses ever opened.
PAGE_HOSTS = {
    "planespotters": ("www.planespotters.net",),
    "commons": ("commons.wikimedia.org",),
    "airportdata": ("airport-data.com", "www.airport-data.com"),
}
# Where a licence's own page may be.
LICENCE_HOSTS = ("creativecommons.org", "www.creativecommons.org", "commons.wikimedia.org", "www.gnu.org")

SOURCE_NAMES = {"planespotters": "Planespotters.net", "commons": "Wikimedia Commons",
                "airportdata": "Airport-Data.com"}

# The order of looking. Take a name out and that service is never asked.
PLANE_ORDER = ("planespotters", "commons", "airportdata")

# (requests a minute, requests a day): our own ceilings, far under theirs.
# Planespotters publishes none ("reasonable limits"); Wikimedia allows 10 a
# minute to an app that does not name itself and 200 to one that does;
# Airport-Data's answers state 60 a minute.
CEILINGS = {"planespotters": (20, 1000), "commons": (10, 2000), "wikidata": (5, 500),
            "airportdata": (20, 1000)}

GAP_SECONDS = 1.0                   # between two requests to one service
REQUEST_SECONDS = 8.0               # give up on one request after this
QUEUE_SECONDS = 6.0                 # longer than this in line for a service: skip it this time
MAX_ANSWER_BYTES = 512 * 1024
KEEP_SECONDS = 24 * 3600.0          # an answer is remembered this long (Planespotters' maximum)
KEEP_UNSURE_SECONDS = 10 * 60.0     # "not found" while a service could not be asked
KEPT = 2000                         # answers remembered at most
SHIP_REQUESTS = 5                   # one look-up asks this often at most, all services together (a plane needs 3)
FIRST_RETRY = 60.0                  # after a failure; doubles each time
MAX_RETRY = 30 * 60.0
REFUSED_PAUSES = (300.0, 600.0, 1200.0, 1800.0)   # after a 401 or 403, as for Open Waters
THUMB_WIDTH = 500                   # asked of Commons; it answers in fixed widths
NAME_LENGTH = 60                    # a photographer's name is cut to this
PHOTO_TYPES = ("image/jpeg", "image/png", "image/webp")

_HEX = re.compile(r"[0-9a-f]{6}")
_REGISTRATION = re.compile(r"[A-Z0-9][A-Z0-9-]{1,9}")
_TAG = re.compile(r"<[^>]*>")
_SPACES = re.compile(r"\s+")
_JOINERS = "\u200c\u200d"
_IMO_IN_TITLE = re.compile(r"IMO[ _-]?([0-9]{7})(?![0-9])", re.IGNORECASE)
_FORBIDDEN_IN_TITLE = re.compile(r"[\x00-\x1f#<>\[\]{}|\x7f]")


# ------------------------------------------------------------- small helpers

def clean_name(text, limit: int = NAME_LENGTH) -> str:
    """A name as a service gave it (Commons gives HTML), as plain text: tags
    taken out, spaces tidied, cut to `limit` characters."""
    if not isinstance(text, str):
        return ""
    text = _TAG.sub(" ", text[:4000])
    text = _SPACES.sub(" ", html.unescape(text)).strip()
    # Nothing that could be mistaken for markup, wherever it ends up.
    text = text.replace("<", "").replace(">", "")
    # Nor anything unseen: control characters and the marks that turn the
    # reading direction round or hide between letters (a name could otherwise
    # read differently from what it says). The two joiners that Persian and
    # Indian names are written with stay.
    text = "".join(character for character in text
                   if character in _JOINERS or unicodedata.category(character) not in ("Cc", "Cf"))
    text = _SPACES.sub(" ", text).strip()
    if len(text) > limit:
        text = text[:limit - 1].rstrip() + "…"
    return text


def address_on(url, hosts) -> str | None:
    """`url` itself, unchanged, if it is a plain https address on one of
    `hosts` (exact names); else None."""
    if not isinstance(url, str) or len(url) > 2000 or url != url.strip():
        return None
    if any(character in url for character in " \t\r\n\"'<>\\`"):
        return None
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme != "https" or parts.username is not None or parts.password is not None:
        return None
    if port not in (None, 443) or (parts.hostname or "") not in hosts:
        return None
    return url


def licence_address(url) -> str | None:
    """The page of a licence, for the link under the picture. Commons still
    gives many of them as plain http ("http://creativecommons.org/licenses/
    by-sa/3.0/", seen on 2 December 2026); those hosts all answer on https,
    so the address is turned into https before it is checked like any other."""
    if isinstance(url, str) and url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    return address_on(url, LICENCE_HOSTS)


def real_hex(object_id: str) -> str | None:
    """The ICAO address inside a plane's id, when it is a real one: six hex
    digits, not a made-up address ("p:~...") and not one of the junk values
    the photo sites file strangers under (000000, 000001 and the like)."""
    if not isinstance(object_id, str) or not object_id.startswith("p:"):
        return None
    address = object_id[2:].lower()
    if not _HEX.fullmatch(address) or int(address, 16) < 0x100 or address == "ffffff":
        return None
    return address


def registration_of(value) -> str | None:
    """An aircraft registration fit to put into a request, or None."""
    if not isinstance(value, str):
        return None
    value = value.strip().upper()
    return value if _REGISTRATION.fullmatch(value) else None


def imo_of(value) -> str | None:
    """An IMO ship number (seven digits, the last one checking the others) as text, or None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        value = str(value)
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{6}", value.strip()):
        return None
    digits = [int(d) for d in value.strip()]
    if sum(d * weight for d, weight in zip(digits, range(7, 1, -1))) % 10 != digits[6]:
        return None
    return value.strip()


def commons_title(value, kind: str) -> str | None:
    """The bare name of a Commons file or category ("File" or "Category"),
    from a name, a title with its prefix, or the address of its page."""
    if not isinstance(value, str) or not value.strip() or len(value) > 600:
        return None
    value = value.strip()
    if value.startswith(("https://", "http://")):
        parts = urlsplit(value)
        if (parts.hostname or "") != "commons.wikimedia.org" or not parts.path.startswith("/wiki/"):
            return None
        value = unquote(parts.path[len("/wiki/"):])
        if value.startswith("Special:FilePath/"):
            value = "File:" + value[len("Special:FilePath/"):]
        if not value.startswith(kind + ":"):
            return None
    if value.startswith(kind + ":"):
        value = value[len(kind) + 1:]
    value = _SPACES.sub(" ", value.replace("_", " ")).strip()
    if not value or len(value) > 240 or _FORBIDDEN_IN_TITLE.search(value) or ":" in value[:1]:
        return None
    return value


def tidy_hints(object_id: str, hints) -> dict:
    """What is known about the object, checked and in one form: any of
    "hex", "registration" (planes), "imo", "file", "category" (ships)."""
    hints = hints if isinstance(hints, dict) else {}
    out: dict[str, str] = {}
    if object_id.startswith("p:"):
        address, registration = real_hex(object_id), registration_of(hints.get("registration"))
        if address:
            out["hex"] = address
        if registration:
            out["registration"] = registration
    elif object_id.startswith("s:"):
        for name, value in (("imo", imo_of(hints.get("imo"))),
                            ("file", commons_title(hints.get("commons_file"), "File")),
                            ("category", commons_title(hints.get("commons_category"), "Category"))):
            if value:
                out[name] = value
    return out


def names_another_ship(title: str, imo: str) -> bool:
    """True when a picture's name carries an IMO number and none of them is
    this ship's: Wikidata now and then files one ship's picture under
    another (seen on 2 December 2026: a dredger shown as her namesake)."""
    numbers = _IMO_IN_TITLE.findall(title) if imo else []
    return bool(numbers) and imo not in numbers


def _number(value) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return int(value) if 0 < value < 100000 else None


# ------------------------------------------------- reading the services' answers
# Each takes the decoded JSON and gives a photo answer or None. Anything that
# is not in the expected shape is "no photo", never an error.

def planespotters_photo(answer, picture_hosts=PICTURE_HOSTS["planespotters"],
                        page_hosts=PAGE_HOSTS["planespotters"]) -> dict | None:
    photos = answer.get("photos") if isinstance(answer, dict) else None
    for photo in photos if isinstance(photos, list) else ():
        if not isinstance(photo, dict):
            continue
        name = clean_name(photo.get("photographer"))
        page = address_on(photo.get("link"), page_hosts)
        if not name or page is None:
            continue        # no credit or no page: the terms cannot be met, so no picture
        for size in ("thumbnail_large", "thumbnail"):
            thumb = photo.get(size)
            url = address_on(thumb.get("src"), picture_hosts) if isinstance(thumb, dict) else None
            if url is None:
                continue
            given = thumb.get("size") if isinstance(thumb.get("size"), dict) else {}
            return {"found": True, "url": url,
                    "width": _number(given.get("width")), "height": _number(given.get("height")),
                    "credit": f"Photo: {name} / {SOURCE_NAMES['planespotters']}",
                    "licence": None, "licence_link": None, "page": page,
                    "source": SOURCE_NAMES["planespotters"]}
    return None


def airportdata_photo(answer, picture_hosts=PICTURE_HOSTS["airportdata"],
                      page_hosts=PAGE_HOSTS["airportdata"]) -> dict | None:
    data = answer.get("data") if isinstance(answer, dict) else None
    for photo in data if isinstance(data, list) else ():
        if not isinstance(photo, dict):
            continue
        name = clean_name(photo.get("photographer"))
        url = address_on(photo.get("image"), picture_hosts)
        page = address_on(photo.get("link"), page_hosts)
        if not name or url is None or page is None:
            continue
        path = urlsplit(url).path
        if "/thumbnails/" not in path or ".." in path or "%" in path or "//" in path:
            continue        # only the thumbnail may be shown elsewhere: no way back out of its folder
        return {"found": True, "url": url, "width": None, "height": None,
                "credit": f"Photo: {name} / {SOURCE_NAMES['airportdata']}",
                "licence": None, "licence_link": None, "page": page,
                "source": SOURCE_NAMES["airportdata"]}
    return None


def _meta(info: dict, name: str) -> str:
    entry = (info.get("extmetadata") or {}).get(name) if isinstance(info.get("extmetadata"), dict) else None
    value = entry.get("value") if isinstance(entry, dict) else None
    return value if isinstance(value, str) else ""


def commons_photo(answer, prefer: str = "", picture_hosts=PICTURE_HOSTS["commons"],
                  page_hosts=PAGE_HOSTS["commons"], imo: str = "") -> tuple[dict | None, str | None]:
    """(the photo, None) from a Commons answer, or (None, the first
    sub-category's name) when it holds no usable picture but a sub-category.
    Of several pictures, one whose name contains `prefer` (the registration
    or the IMO number) is taken first. For a ship, `imo` is its IMO number:
    a picture whose name carries another ship's number is passed over."""
    try:
        pages = list(answer["query"]["pages"].values())
    except (KeyError, TypeError, AttributeError):
        return None, None
    found: list[tuple[bool, dict]] = []
    subcategory = None
    for page in pages:
        if not isinstance(page, dict):
            continue
        title = page.get("title") if isinstance(page.get("title"), str) else ""
        if page.get("ns") == 14:
            subcategory = subcategory or commons_title(title, "Category")
            continue
        infos = page.get("imageinfo")
        info = infos[0] if isinstance(infos, list) and infos and isinstance(infos[0], dict) else None
        if info is None or info.get("mime") not in PHOTO_TYPES or names_another_ship(title, imo):
            continue
        url = address_on(info.get("thumburl"), picture_hosts)
        link = address_on(info.get("descriptionurl"), page_hosts)
        licence = clean_name(_meta(info, "LicenseShortName"), 40)
        if url is None or link is None or not licence:
            continue        # no stated licence: not ours to show
        author = clean_name(_meta(info, "Artist"))
        if not author and _meta(info, "AttributionRequired").strip().lower() != "false":
            continue        # the licence asks for the author and none is given
        credit = f"Photo: {author} / {SOURCE_NAMES['commons']}" if author else f"Photo: {SOURCE_NAMES['commons']}"
        photo = {"found": True, "url": url,
                 "width": _number(info.get("thumbwidth")), "height": _number(info.get("thumbheight")),
                 "credit": credit, "licence": licence,
                 "licence_link": licence_address(_meta(info, "LicenseUrl")),
                 "page": link, "source": SOURCE_NAMES["commons"]}
        named = bool(prefer) and prefer.lower() in title.lower()
        found.append((named, photo))
    for named, photo in found:
        if named:
            return photo, None
    if found:
        return found[0][1], None
    return None, subcategory


def wikidata_names(answer) -> tuple[str | None, str | None]:
    """(file name, category name) Wikidata gives for a ship; either may be None."""
    try:
        rows = answer["results"]["bindings"]
    except (KeyError, TypeError):
        return None, None
    file = category = None
    for row in rows if isinstance(rows, list) else ():
        if not isinstance(row, dict):
            continue
        for key, kind in (("img", "File"), ("cat", "Category")):
            value = row[key].get("value") if isinstance(row.get(key), dict) else None
            if not isinstance(value, str):
                continue
            if key == "img":
                # "http://commons.wikimedia.org/wiki/Special:FilePath/<name>"
                value = value.replace("http://", "https://", 1)
                file = file or commons_title(value, kind)
            else:
                category = category or commons_title(value, kind)
    return file, category


# ------------------------------------------------------------------ one service

class Spent(Exception):
    """This look-up has asked as often as one look-up may (SHIP_REQUESTS)."""


class Unavailable(Exception):
    """The service was not asked, or gave no usable answer: paused, over its
    ceiling, too long a queue, a failure. The chain goes on to the next one."""


class Service:
    """One photo service: its pacing, its ceilings and its pauses. They belong
    to the service for as long as the engine runs, not to one look-up."""

    def __init__(self, name: str, host: str, with_address: bool, clock=time.monotonic):
        self.name, self.host = name, host
        self.agent = user_agent(with_address=with_address)
        self.per_minute, self.per_day = CEILINGS[name]
        self.gap_seconds = GAP_SECONDS
        self.allow_http = False                     # the tests' stand-ins are plain http
        self._clock = clock
        self._line = asyncio.Lock()
        self._asked: deque[float] = deque()         # when, the last day
        self._last = -math.inf
        self._failures = 0
        self._refusals = 0
        self.paused_until = 0.0
        self.requests = 0                           # how many were ever made (for the tests)

    def ready(self) -> bool:
        """May it be asked now? (Not paused and under both ceilings.)"""
        now = self._clock()
        while self._asked and self._asked[0] <= now - 86400.0:
            self._asked.popleft()
        if now < self.paused_until or len(self._asked) >= self.per_day:
            return False
        return sum(1 for when in self._asked if when > now - 60.0) < self.per_minute

    async def ask(self, session: aiohttp.ClientSession, url: str, refusal=None) -> dict | None:
        """The decoded answer; None when the service says it has nothing
        (HTTP 404). Raises Unavailable in every other case. `refusal(answer)`
        may name what is wrong with an answer that reads well (Commons writes
        its errors inside an ordinary answer): that counts as a failure too."""
        if not self.ready():
            raise Unavailable(f"{self.name} is resting")
        try:
            async with asyncio.timeout(QUEUE_SECONDS):
                await self._line.acquire()
        except TimeoutError:
            raise Unavailable(f"{self.name} is busy") from None
        try:
            wait = self._last + self.gap_seconds - self._clock()
            if wait > 0:
                await asyncio.sleep(min(wait, self.gap_seconds))
            if not self.ready():
                raise Unavailable(f"{self.name} is resting")
            self._last = self._clock()
            self._asked.append(self._last)
            self.requests += 1
            try:
                payload = await get_bytes(
                    session, url, (self.host,),
                    headers={"User-Agent": self.agent, "Accept": "application/json"},
                    max_bytes=MAX_ANSWER_BYTES, allow_http=self.allow_http,
                    seconds=REQUEST_SECONDS, redirects=0)
            except SourceError as error:
                if error.status == 404:
                    self._failures = self._refusals = 0
                    return None
                self._failed(error)
                raise Unavailable(f"{self.name}: {error}") from None
            finally:
                self._last = self._clock()
        finally:
            self._line.release()
        try:
            answer = json.loads(payload)
        except (ValueError, UnicodeError, RecursionError):
            answer = None       # RecursionError: brackets nested thousands deep
        if not isinstance(answer, dict):
            self._failed(SourceError("the answer is not readable"))
            raise Unavailable(f"{self.name}: the answer is not readable")
        wrong = refusal(answer) if refusal is not None else None
        if wrong:
            # Before the count of failures starts over: a service that keeps
            # saying no is left alone longer each time.
            self._failed(SourceError(wrong))
            raise Unavailable(f"{self.name}: {wrong}")
        self._failures = self._refusals = 0
        return answer

    def _failed(self, error: SourceError) -> None:
        if error.status in (401, 403):
            pause = REFUSED_PAUSES[min(self._refusals, len(REFUSED_PAUSES) - 1)]
            self._refusals += 1
        else:
            self._failures += 1
            pause = min(FIRST_RETRY * 2 ** (self._failures - 1), MAX_RETRY)
            if isinstance(error, Busy):
                pause = max(pause, error.retry_after)
        self.paused_until = self._clock() + pause
        log.warning("photos: %s failed (%s); not asked again for %d s", self.name, error, pause)


# ------------------------------------------------------------------ the look-up

class Photos:
    """The real thing (--source live)."""

    source_names = tuple(SOURCE_NAMES.values())
    needs_hints = True          # look() wants to be told what the feeds know of the object

    def __init__(self, clock=time.monotonic, apis: dict | None = None):
        """`apis` replaces the services' addresses with stand-ins on this PC
        (the tests): any of "planespotters", "commons", "wikidata",
        "airportdata" -> base address."""
        self._clock = clock
        self._apis = {"planespotters": PLANESPOTTERS_API, "commons": COMMONS_API,
                      "wikidata": WIKIDATA_API, "airportdata": AIRPORTDATA_API, **(apis or {})}
        self.services: dict[str, Service] = {}
        for name, with_address in (("planespotters", True), ("commons", True),
                                   ("wikidata", True), ("airportdata", False)):
            host = urlsplit(self._apis[name]).hostname or ""
            service = Service(name, host, with_address, clock)
            service.allow_http = host == "127.0.0.1" and bool(apis and name in apis)
            self.services[name] = service
        self.wait_seconds = 12.0                    # how long one GET /api/photo waits
        self._session: aiohttp.ClientSession | None = None
        self._kept: OrderedDict[tuple, tuple[float, dict]] = OrderedDict()   # key -> (until, answer)
        self._pages: OrderedDict[str, tuple[float, str]] = OrderedDict()     # object id -> (until, page)
        self._running: dict[tuple, asyncio.Task] = {}
        self._closed = False

    # ------------------------------------------------------------- outside

    def picture_sources(self) -> list[str]:
        """The entries the page's img-src needs for the pictures."""
        return [f"https://{host}" for hosts in PICTURE_HOSTS.values() for host in hosts]

    async def look(self, object_id: str, hints: dict | None = None) -> dict:
        """The photo answer for one object. `hints` is what the feeds know of
        it: "registration" for a plane; "imo", "commons_file" and
        "commons_category" for a ship. Never raises."""
        try:
            if not isinstance(object_id, str) or self._closed:
                return dict(NOT_FOUND)
            known = tidy_hints(object_id, hints)
            if not known:
                return dict(NOT_FOUND)              # nothing to look with: nobody is asked
            key = (object_id[:1], *sorted(known.items()))
            now = self._clock()
            kept = self._kept.get(key)
            if kept is not None and kept[0] > now:
                return self._give(object_id, kept[1], kept[0])
            task = self._running.get(key)
            if task is None:
                task = asyncio.create_task(self._find(key, object_id[:1], known))
                self._running[key] = task
                task.add_done_callback(lambda done, key=key: self._finished(key, done))
            # The look-up goes on and is remembered even if this caller gives up.
            done, _ = await asyncio.wait({task}, timeout=self.wait_seconds)
            if not done or task.cancelled() or task.exception() is not None:
                return dict(NOT_FOUND)
            answer, until = task.result()
            return self._give(object_id, answer, until)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("photos: looking for %s failed", object_id)
            return dict(NOT_FOUND)

    def sample(self, name: str) -> bytes | None:
        """A made-up picture for GET /api/photo-sample/<name>: only the test photos have any."""
        return None

    def page_of(self, object_id: str) -> str | None:
        """The page of the photo last answered for this object, if it is
        still remembered and is on a host a photo's page may be on."""
        held = self._pages.get(object_id)
        if held is None or held[0] <= self._clock():
            return None
        return address_on(held[1], self._page_hosts())

    async def stop(self) -> None:
        self._closed = True
        tasks = list(self._running.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        session, self._session = self._session, None
        if session is not None:
            await session.close()

    # -------------------------------------------------------------- inside

    def _page_hosts(self) -> tuple[str, ...]:
        return tuple(host for hosts in PAGE_HOSTS.values() for host in hosts)

    def _give(self, object_id: str, answer: dict, until: float) -> dict:
        answer = dict(answer)
        until = answer.pop(_PAGE_UNTIL, until)
        if answer.get("found"):
            self._pages[object_id] = (until, answer["page"])
            self._pages.move_to_end(object_id)
            while len(self._pages) > KEPT:
                self._pages.popitem(last=False)
        else:
            self._pages.pop(object_id, None)
        return answer

    def _spend(self) -> None:
        """Counts one request of the look-up that is running; raises Spent
        when it has none left."""
        left = _LEFT.get()
        if left[0] <= 0:
            raise Spent()
        left[0] -= 1

    def _finished(self, key: tuple, task: asyncio.Task) -> None:
        if self._running.get(key) is task:
            del self._running[key]
        if not task.cancelled() and task.exception() is not None:
            log.error("photos: a look-up failed", exc_info=task.exception())

    async def _find(self, key: tuple, kind: str, known: dict) -> tuple[dict, float]:
        """Go down the chain, remember the answer, and say until when it holds."""
        if self._session is None:
            # No cookies are kept, and no address but the services' own is ever asked.
            self._session = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        unsure = False
        answer = None
        steps = self._plane_steps(known) if kind == "p" else self._ship_steps(known)
        # Look-ups run side by side, so the count of what this one may still
        # ask travels with its own task.
        _LEFT.set([SHIP_REQUESTS])
        for step in steps:
            try:
                answer = await step()
            except Unavailable as why:
                log.info("photos: %s", why)
                unsure = True
                continue
            except Spent:
                break           # asked often enough for one ship: no photo this time
            if answer is not None:
                break
        if answer is None:
            answer = dict(NOT_FOUND)
        # When a service earlier in the line could not be asked, the answer is
        # second best, found or not: it is kept ten minutes only, so that the
        # better service gets its turn the next time the panel opens.
        now = self._clock()
        until = now + (KEEP_UNSURE_SECONDS if unsure else KEEP_SECONDS)
        if answer["found"]:
            # The photo's page can be opened for as long as an answer may be
            # kept at all, also when the answer itself is soon asked for again.
            answer = {**answer, _PAGE_UNTIL: now + KEEP_SECONDS}
        self._kept[key] = (until, answer)
        self._kept.move_to_end(key)
        while len(self._kept) > KEPT:
            self._kept.popitem(last=False)
        return answer, until

    def _plane_steps(self, known: dict) -> list:
        address, registration = known.get("hex"), known.get("registration")
        steps = []
        for name in PLANE_ORDER:
            if name == "planespotters" and (address or registration):
                steps.append(lambda: self._planespotters(address, registration))
            elif name == "commons" and registration:
                steps.append(lambda: self._commons_category(f"{registration} (aircraft)", registration, False))
            elif name == "airportdata" and address and registration:
                # Never by the address alone: the site files strangers under junk addresses.
                steps.append(lambda: self._airportdata(address, registration))
        return steps

    def _ship_steps(self, known: dict) -> list:
        imo = known.get("imo", "")
        steps = []
        if known.get("file"):
            steps.append(lambda: self._commons_file(known["file"], imo))
        if known.get("category"):
            steps.append(lambda: self._commons_category(known["category"], imo, True))
        if imo:
            steps.append(lambda: self._wikidata(imo, known.get("file"), known.get("category")))
        return steps

    async def _planespotters(self, address: str | None, registration: str | None) -> dict | None:
        path = f"/hex/{address}" if address else f"/reg/{quote(registration, safe='-')}"
        answer = await self.services["planespotters"].ask(self._session, self._apis["planespotters"] + path)
        return planespotters_photo(answer, *self._hosts("planespotters")) if answer else None

    async def _airportdata(self, address: str, registration: str) -> dict | None:
        query = urlencode({"m": address.upper(), "n": "1", "r": registration})
        answer = await self.services["airportdata"].ask(self._session, f"{self._apis['airportdata']}?{query}")
        return airportdata_photo(answer, *self._hosts("airportdata")) if answer else None

    def _commons_query(self, **extra) -> str:
        return self._apis["commons"] + "?" + urlencode({
            "action": "query", "format": "json", **extra,
            "prop": "imageinfo", "iiprop": "url|size|mime|extmetadata",
            "iiurlwidth": str(THUMB_WIDTH),
            "iiextmetadatafilter": "Artist|LicenseShortName|LicenseUrl|AttributionRequired"})

    async def _ask_commons(self, url: str) -> dict | None:
        # The wiki says "no" inside an ordinary answer (too many requests, a fault of its own).
        self._spend()
        return await self.services["commons"].ask(
            self._session, url, lambda answer: "the wiki answered with an error" if "error" in answer else None)

    async def _commons_file(self, name: str, imo: str = "") -> dict | None:
        if names_another_ship(name, imo):
            return None                             # not worth a request
        answer = await self._ask_commons(self._commons_query(titles=f"File:{name}"))
        return commons_photo(answer, "", *self._hosts("commons"), imo=imo)[0] if answer else None

    async def _commons_category(self, name: str, prefer: str, into_sub: bool) -> dict | None:
        """A picture from a category; for a ship (`into_sub`, and `prefer` is
        its IMO number), when the category holds only sub-categories, from
        the first of those (one more request)."""
        for _round in range(2 if into_sub else 1):
            answer = await self._ask_commons(self._commons_query(
                generator="categorymembers", gcmtitle=f"Category:{name}",
                gcmtype="file|subcat" if into_sub else "file", gcmlimit="50"))
            if not answer:
                return None
            photo, sub = commons_photo(answer, prefer, *self._hosts("commons"),
                                       imo=prefer if into_sub else "")
            if photo is not None or not sub or sub == name:
                return photo
            name = sub
        return None

    async def _wikidata(self, imo: str, tried_file: str | None, tried_category: str | None) -> dict | None:
        """What Wikidata says about the ship with this IMO number, then the
        Commons file or category it names (unless that was tried already)."""
        query = ('SELECT ?item ?img ?cat WHERE { ?item wdt:P458 "%s". OPTIONAL{?item wdt:P18 ?img} '
                 'OPTIONAL{?item wdt:P373 ?cat} } LIMIT 5' % imo)       # imo is seven digits, checked
        self._spend()
        answer = await self.services["wikidata"].ask(
            self._session, self._apis["wikidata"] + "?" + urlencode({"format": "json", "query": query}))
        file, category = wikidata_names(answer) if answer else (None, None)
        if file and file != tried_file:
            photo = await self._commons_file(file, imo)
            if photo is not None:
                return photo
        if category and category != tried_category:
            return await self._commons_category(category, imo, True)
        return None

    def _hosts(self, name: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
        return PICTURE_HOSTS[name], PAGE_HOSTS[name]


# ------------------------------------------------------------ --source fake

FAKE_SOURCE = "Test photos"
FAKE_PAGE_HOST = "photos.maats.invalid"
FAKE_LICENCE_LINK = "https://licences.maats.invalid/by-sa/4.0/"
SAMPLE_PATH = "/api/photo-sample/"
# name -> (width, height). "missing" is named in answers but never served.
# "small" is the size of an Airport-Data thumbnail.
SAMPLES = {"landscape": (600, 400), "tall": (400, 600), "wide": (900, 300), "small": (150, 100)}
# The third is as long as a real credit gets (Commons authors run to 60
# characters): its credit takes two lines in the panel, plus the licence line.
_FAKE_NAMES = ("Ada Example", "Bo Sample",
               "Cy Madeup of the Made-up Harbour and Airfield Photographers, Testville", "Di Placeholder")


def sample_picture(name: str) -> bytes | None:
    """A made-up picture, drawn here: a sky, a sea, and its own size written
    on it, so a test can see that it is shown whole. None for an unknown name."""
    if name.endswith(".svg"):
        name = name[:-4]
    size = SAMPLES.get(name)
    if size is None:
        return None
    w, h = size
    horizon = round(h * 0.62)
    # A white line right at the edge, wide enough to be seen when the picture
    # is fitted into a small place: an edge that is cut off shows.
    line = max(4, round(max(w, h) / 40))
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
        f'<rect width="{w}" height="{h}" fill="#9cc3e6"/>'
        f'<rect y="{horizon}" width="{w}" height="{h - horizon}" fill="#1f4e79"/>'
        f'<circle cx="{round(w * 0.8)}" cy="{round(h * 0.22)}" r="{round(min(w, h) * 0.09)}" fill="#ffe08a"/>'
        f'<rect x="{line / 2}" y="{line / 2}" width="{w - line}" height="{h - line}" fill="none" '
        f'stroke="#ffffff" stroke-width="{line}"/>'
        f'<text x="{w / 2}" y="{round(h * 0.5)}" text-anchor="middle" font-family="sans-serif" '
        f'font-size="{round(min(w, h) * 0.1)}" fill="#ffffff">Test photo {w} x {h}</text>'
        "</svg>").encode("utf-8")


class FakePhotos(Photos):
    """--source fake: made-up photos worked out from the object's id alone.
    Nothing is contacted. The last character of the id, read as a hex digit,
    modulo 8: 0 to 2 a landscape picture, 3 a small one whose size is not
    stated (as Airport-Data's thumbnails come), 4 a tall one, 5 a wide one,
    6 no photo, 7 a photo whose picture cannot be loaded."""

    source_names = (FAKE_SOURCE,)
    needs_hints = False

    def __init__(self, clock=time.monotonic):
        super().__init__(clock)

    def picture_sources(self) -> list[str]:
        return []                                   # the samples come from the engine itself

    def sample(self, name: str) -> bytes | None:
        return sample_picture(name)

    def _page_hosts(self) -> tuple[str, ...]:
        return (FAKE_PAGE_HOST,)

    def variant(self, object_id: str) -> int | None:
        if not isinstance(object_id, str) or object_id[:2] not in ("s:", "p:") or len(object_id) < 3:
            return None
        try:
            return int(object_id[-1], 16) % 8
        except ValueError:
            return None

    async def look(self, object_id: str, hints: dict | None = None) -> dict:
        variant = self.variant(object_id)
        if variant is None or variant == 6:
            return self._give(str(object_id), dict(NOT_FOUND), 0.0)
        name = ("landscape", "landscape", "landscape", "small", "tall", "wide", "", "missing")[variant]
        # The small one comes without its size, as Airport-Data's answers do.
        width, height = SAMPLES.get(name, SAMPLES["landscape"]) if name != "small" else (None, None)
        # Three kinds of credit, as the real services give them: a free
        # licence with its page, a licence without one, and no licence at all.
        licence, link = ((("CC BY-SA 4.0", FAKE_LICENCE_LINK), (None, None))[variant % 2]
                         if variant != 4 else ("Public domain", None))
        answer = {"found": True, "url": f"{SAMPLE_PATH}{name}.svg", "width": width, "height": height,
                  "credit": f"Photo: {_FAKE_NAMES[variant % len(_FAKE_NAMES)]} / {FAKE_SOURCE}",
                  "licence": licence, "licence_link": link,
                  "page": f"https://{FAKE_PAGE_HOST}/photo/{quote(object_id.replace(':', '-'), safe='-~')}",
                  "source": FAKE_SOURCE}
        return self._give(object_id, answer, self._clock() + KEEP_SECONDS)


class NoPhotos(Photos):
    """--source none: there are no photos, and nobody is asked."""

    source_names = ()
    needs_hints = False

    def picture_sources(self) -> list[str]:
        return []

    async def look(self, object_id: str, hints: dict | None = None) -> dict:
        return dict(NOT_FOUND)


def make_photos(choice: str) -> Photos:
    """The photo look-up for the --source flag: live, fake or none."""
    return {"live": Photos, "fake": FakePhotos}.get(choice, NoPhotos)()
