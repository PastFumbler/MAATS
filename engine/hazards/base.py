"""What a hazard is, and what a hazard source is.

The tables here are those of docs/ARCHITECTURE.md ("Natural hazards");
nothing here contacts anything.

    class Somewhere(HazardSource):
        id = "somewhere"                    # the id of its status entry
        label = "Somewhere hazards"         # shown to the user
        credit = "Somewhere"                # a few words for the credits
        link = "https://hazards.example/"   # where the credit links to
        credit_detail = "..."               # the full wording for the credits panel
        hosts = ("hazards.example",)        # nothing else is ever asked
        period = 600.0                      # seconds between two rounds

        async def fetch(self, fetcher, now) -> None: ...   # fills self.items

`fetch` makes its requests through `fetcher.get(url, self.hosts, ...)` (the
news's one polite queue, engine/news/fetch.py) and replaces `self.items`
(id -> HAZARD, see `hazard()`) when it has read an answer. It raises
SourceError when the round failed: the store keeps what the source holds,
says why, and tries again later, waiting twice as long each time up to an
hour (`failed`). The pacing lives on the source object, so switching the
layer off and on brings no request forward.
"""

import math
import re
from datetime import datetime, timezone
from urllib.parse import urlsplit, urlunsplit

from ..cameras.base import Busy, host_allowed
from ..races.base import plain

# "outbreak" (a disease outbreak: an agency's travel health notice, engine/hazards/cdc.py) came last, so that
# the order of the others stays put.
KINDS = ("earthquake", "tornado", "flood", "storm", "wildfire", "volcano", "ice", "outbreak")
ID_PATTERN = re.compile(r"^h:[a-z0-9-]{1,24}:[A-Za-z0-9._-]{1,64}$")
OWN_ID = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

HAZARDS_MOST = 600                  # HAZARDs in one answer, at most
SOURCE_MOST = 400                   # held by one source, at most
FACTS_MOST = 8                      # [label, value] lines of one hazard
FACT_MOST = 160                     # characters of one value
TITLE_MOST = 80
PLACE_MOST = 120
RING_POINTS_MOST = 300              # points of one outline (more are thinned evenly)
AREA_POINTS_MOST = 1200             # points of all the outlines of one hazard
RINGS_MOST = 8
TRACK_POINTS_MOST = 40              # the latest points of a storm's track
RETRY_MOST = 3600.0                 # a failing source waits at most this long between tries


def finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def place_of(lon, lat) -> tuple[float, float] | None:
    """(lon, lat) when it is a usable point, else None. A longitude written
    up to a whole turn past the 180 degree line (190, -200) is brought back
    within it (-170, 160)."""
    if not finite(lon) or not finite(lat) or not -90.0 <= lat <= 90.0:
        return None
    if 180.0 < lon < 540.0:
        lon -= 360.0
    elif -540.0 < lon < -180.0:
        lon += 360.0
    return (lon, lat) if -180.0 <= lon <= 180.0 else None


def text(value, most: int) -> str | None:
    """Plain text (markup and control characters removed, spaces folded), at most `most` characters."""
    return plain(value, most)


def iso_time(value) -> float | None:
    """An ISO 8601 time with its zone ("2026-12-06T17:30:00-06:00", "...Z") as Unix seconds; None otherwise."""
    if not isinstance(value, str) or not 10 <= len(value) <= 40:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


def link_ok(address, hosts) -> str | None:
    """`address` when it is a plain https address on one of `hosts`, else
    None. Plain: no backslash, no name or password before the host, no port
    (a browser may read the host of such an address otherwise than this
    check does). What is given back is built again from the parts read, so
    the address opened is the one checked."""
    if not isinstance(address, str) or len(address) > 500 or "\\" in address:
        return None
    if any(ord(character) < 33 or ord(character) > 126 for character in address):
        return None
    try:
        parts = urlsplit(address)
    except ValueError:
        return None
    if parts.scheme != "https" or not parts.hostname or parts.netloc.lower() != parts.hostname:
        return None
    if not host_allowed(parts.hostname, hosts):
        return None
    return urlunsplit(("https", parts.hostname, parts.path, parts.query, parts.fragment))


def thin(points: list, most: int) -> list:
    """At most `most` points, taken evenly; the first and the last are kept."""
    if len(points) <= most:
        return points
    step = (len(points) - 1) / (most - 1)
    return [points[round(index * step)] for index in range(most)]


def unwrap(points: list) -> list:
    """A line's longitudes made continuous across the 180 degree line
    (177, -179 becomes 177, 181), so that it is drawn the short way round."""
    out = []
    for lon, lat in points:
        if out:
            before = out[-1][0]
            while lon - before > 180.0:
                lon -= 360.0
            while before - lon > 180.0:
                lon += 360.0
        out.append([round(lon, 4), round(lat, 4)])
    return out


def ring_centre(ring: list) -> tuple[float, float]:
    """(lon, lat): the middle of an outline's points, worked out across the 180 degree line."""
    points = unwrap(ring)
    lon = sum(point[0] for point in points) / len(points)
    lat = sum(point[1] for point in points) / len(points)
    lon = ((lon + 180.0) % 360.0) - 180.0
    return round(lon, 4), round(lat, 4)


def hazard(source_id: str, own_id: str, kind: str, *, title: str, severity: int, lat: float, lon: float,
           time: float, until: float | None = None, place: str | None = None, facts=(),
           link: str | None = None, credit: str = "", credit_link: str | None = None,
           area: list | None = None, track: list | None = None, alert: bool = False,
           notice: str | None = None, level: int | None = None, agency: str | None = None,
           title_most: int = TITLE_MOST) -> dict:
    """The HAZARD of the contract. `link` is what POST /api/open {"hazard"}
    opens: it stays in the engine (the window is told only its `site`).
    `notice`, `level` and `agency` are an outbreak's only (null for every
    other kind): the id of the agency's notice it marks, the agency's own
    level of it (null when the agency gives no levels), and the agency's id. `title_most`: the title's length, at
    most (an outbreak's, cut at a word by its source, may be longer)."""
    lines = []
    for label, value in list(facts)[:FACTS_MOST]:
        value = text(value, FACT_MOST)
        if value:
            lines.append([label, value])
    return {
        "id": f"h:{source_id}:{own_id}", "kind": kind, "source_id": source_id,
        "title": text(title, title_most) or kind.capitalize(), "severity": max(1, min(3, int(severity))),
        "lat": round(lat, 4), "lon": round(lon, 4), "time": time, "until": until,
        "place": text(place, PLACE_MOST), "facts": lines,
        "site": urlsplit(link).hostname if link else None,
        "credit": credit, "credit_link": credit_link,
        # An outline's longitudes run on across the 180 degree line (179, 181), as a track's do.
        "area": [unwrap(ring) for ring in area] if area else None, "track": track or None, "alert": bool(alert),
        "notice": notice, "level": level, "agency": agency,
        # An outbreak's: the ids of the other agencies' notices of the same disease in the same country, which its
        # symbol stands for too (the store fills it in; [] when alone). null for every other kind.
        "also": [] if kind == "outbreak" else None,
        "link": link,
    }


def public(record: dict) -> dict:
    """The HAZARD as sent: without the address the open route opens."""
    return {key: value for key, value in record.items() if key != "link"}


class HazardSource:
    id: str
    label: str
    kind = "hazards"
    credit = ""                     # short
    link = ""
    credit_detail = ""              # the full wording, for the credits panel
    hosts: tuple[str, ...] = ()
    period = 600.0
    # True: off until the user switches it on (the setting `hazards_opt_in`; WHO's outbreak news, whose terms
    # allow extracts for private study only).
    opt_in = False

    async def prepare(self, now: float) -> bool:
        """Once, as the layer first comes on, before anything is asked: what a source kept on disk at an
        earlier start (engine/hazards/cdc.py keeps its list). True when it took something."""
        return False

    def __init__(self):
        # Owned by the store (see the top of this file).
        self.next_at = 0.0          # not asked before this moment (Unix seconds)
        self.failures = 0
        self.problem = ""           # why it last failed; "" once it has answered again
        self.answered: float | None = None
        self.requests = 0           # rounds of fetch() ever started (for the tests)
        self.detail = ""            # the line shown while it is in trouble
        self.remark = ""            # a line shown although it answered
        self.items: dict[str, dict] = {}

    async def fetch(self, fetcher, now: float) -> None:
        """Ask what is due; replace `self.items`. Raises SourceError."""
        raise NotImplementedError

    def due_at(self) -> float:
        return self.next_at

    def succeeded(self, now: float) -> None:
        self.failures = 0
        self.problem = ""
        self.answered = now
        self.next_at = now + self.period

    def failed(self, error, now: float) -> float:
        """Take note of a failed round; the pause until the next one: the
        usual period, twice as long after each failure in a row, an hour at
        most (or as long as a 429 or 503 asked, if longer)."""
        self.failures += 1
        # (The power is held down: after a thousand failures in a row it would overflow.)
        pause = min(self.period * 2 ** min(self.failures - 1, 20), max(RETRY_MOST, self.period))
        if isinstance(error, Busy):
            pause = max(pause, error.retry_after)
        self.next_at = now + pause
        self.problem = str(error)
        return pause
