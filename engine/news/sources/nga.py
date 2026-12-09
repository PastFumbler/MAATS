"""NGA navigational warnings: the in-force broadcast warnings of the US
National Geospatial-Intelligence Agency, as plain-text lists.

    GET https://msi.nga.mil/apology_objects/DailyMemLAN.txt     HYDROLANT (Atlantic)
        .../DailyMemPAC.txt  HYDROPAC      .../DailyMemIV.txt   NAVAREA IV
        .../DailyMemXII.txt  NAVAREA XII   .../DailyMemARC.txt  HYDROARC
    -> text; after a notice, one warning per paragraph:

        011404Z DEC 26                          when it was issued: day, hour, minute, UTC
        HYDROLANT 2430/26.                      its number
        SOUTH ATLANTIC.                         where, in words
        SCOTIA SEA.
        1. ICEBERGS REPORTED IN:
           A. A81,  53-36.00S 036-23.00W.       positions: degrees-minutes, hemisphere
        2. CANCEL THIS MSG 021400Z DEC 26.

Asked on 2 December 2026 with the plain name: DailyMemLAN.txt answered 200,
text/plain, 38 kB, with an ETag, "HYDROLANT IN FORCE AS OF 011420Z DEC 26"
and 93 warnings in the shape above. The other four files could NOT be
checked: twenty minutes later the name msi.nga.mil no longer resolved at all
(tried twice). NGA's proper API answered 503 "under maintenance" (as in the
research), and the files sit in a folder called `apology_objects`, which
looks like a stand-in for the time of the outage. So this source may vanish
without notice. (On 2 and 3 December the name did not resolve; on 4 December
2026 it resolved again, and the Pacific and NAVAREA IV lists were seen to
answer: DailyMemPAC.txt 200, 46 kB, 161 warnings, and DailyMemIV.txt 200,
32 kB, 101 warnings. Their header line no longer carries a year ("HYDROPAC IN
FORCE AS OF 031535Z DEC."); each warning's own line still does ("031513Z DEC
26"), and that is the line read here. The API still answered 503.) A file
the server says it does not have (an HTTP answer such as 404) is skipped and the others are still read; but when the server asks
for a pause (429 or 503) or cannot be reached at all, the round ends there
and then: the other files are NOT asked.

Most warnings do not touch cargo (surveys, cables, icebergs far south, buoys
off station). MAATS takes only those that speak of something adrift, wrecked
or in distress, of mines, of firing, rockets and other hazardous operations,
of attacks, and of satellite-navigation interference; of those the 30 newest
of the last 7 days. Each is shown with NGA's own text in full.

The Travel advice panel ("For ships and planes", engine/advisories/
notices.py) counts, per country, the warnings of those same kinds that are
in force (every age, not only the last 7 days; until the time a warning
says it cancels itself), each with ALL its positions: `in_force()`, from
the same files, whoever asked them (the News layer, or Travel advice while
News does not run this source).

robots.txt (https://msi.nga.mil/robots.txt), asked on 9 December 2026: 503,
the portal's maintenance ("apology") page; no robots file could be read. By
RFC 9309 a server error there means a crawler should take everything as
disallowed; the files above are the ones the maintenance page itself serves
to mariners. Not changed here: docs/KNOWN-ISSUES.md ("More news sources"
and "For ships and planes") records it for the owner's decision.

Terms: no terms page could be read (the portal is under maintenance). The
file itself says the service "does not relieve Masters / Captains of the
requirement to receive Navigational Warnings through IMO approved broadcast
services". Works of the US government are normally in the public domain;
that is not confirmed in writing here. The credit says "Not for navigation".
"""

import re
from datetime import datetime, timezone

from ...cameras.base import Busy, SourceError
from ..base import NewsSource
from ..model import ALERT_DAYS, NewsItem, clean_line

FILES = ("DailyMemLAN.txt", "DailyMemPAC.txt", "DailyMemIV.txt", "DailyMemXII.txt", "DailyMemARC.txt")
BASE = "https://msi.nga.mil/apology_objects/"
MAX_ITEMS = 30
SAME_SPOT_DEGREES = 3.0             # positions closer than this are averaged into one
POINTS_MOST = 40                    # positions of one warning kept for Travel advice, at most
RECORDS_MOST = 400                  # warnings of one file kept for Travel advice, at most
CREDIT = "NGA Maritime Safety Information. Not for navigation."

_ISSUED = re.compile(r"^(\d{2})(\d{2})(\d{2})Z ([A-Z]{3}) (\d{2})$")
_NUMBER = re.compile(r"^(HYDROLANT|HYDROPAC|HYDROARC|NAVAREA [IVX]{1,4}) (\d{1,5}/\d{2})\b")
_POSITION = re.compile(r"\b(\d{2})-(\d{2}(?:\.\d+)?)(?:-\d{2})?\s?([NS])\s+(\d{3})-(\d{2}(?:\.\d+)?)(?:-\d{2})?\s?([EW])\b")
_CANCEL = re.compile(r"CANCEL THIS MSG (\d{6}Z [A-Z]{3} \d{2})")
_MONTHS = {name: number for number, name in enumerate(
    ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"), start=1)}

# What a warning must speak of to be taken: (words, what MAATS calls it, tag). The first that fits.
SUBJECTS = (
    (re.compile(r"\b(PIRA\w+|ROBBER\w*|ATTACK\w*|HIJACK\w*|ARMED|BOARDED|SUSPICIOUS APPROACH\w*)\b"),
     "an attack or piracy reported", "security"),
    (re.compile(r"\b(MINES?|MINED|MINEFIELD\w*)\b"), "mines reported", "security"),
    (re.compile(r"\b(GPS|GNSS|JAMMING|SPOOFING)\b|INTERFERENCE"),
     "satellite navigation interference", "security"),
    (re.compile(r"\b(DERELICT\w*|ADRIFT|DRIFTING|CAPSIZED|SUNK|SUNKEN|WRECK\w*|AGROUND|CONTAINERS?|"
                r"ABANDONED|DISABLED|OVERDUE|DISTRESS|OVERBOARD|UNMANNED)\b"),
     "a vessel or object adrift, wrecked or in distress", "accident"),
    (re.compile(r"\b(MISSILES?|ROCKETS?|GUNNERY|FIRING|LIVE FIRE|HAZARDOUS OPERATIONS|"
                r"MILITARY EXERCISES?|NAVAL EXERCISES?|SPACE DEBRIS)\b"),
     "hazardous operations (firing, rockets or exercises)", "security"),
)


def issued_at(text: str) -> float | None:
    """Unix seconds of "011404Z DEC 26" (1 December 2026, 14:04 UTC)."""
    match = _ISSUED.match(text.strip())
    if not match or match.group(4) not in _MONTHS:
        return None
    day, hour, minute, month, year = match.groups()
    try:
        return datetime(2000 + int(year), _MONTHS[month], int(day), int(hour), int(minute),
                        tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


def positions(text: str) -> list[tuple[float, float]]:
    """Every "53-36.00S 036-23.00W" in a warning, as (lat, lon)."""
    found = []
    for lat_d, lat_m, north, lon_d, lon_m, east in _POSITION.findall(text):
        lat, lon = int(lat_d) + float(lat_m) / 60.0, int(lon_d) + float(lon_m) / 60.0
        if lat > 90 or lon > 180 or float(lat_m) >= 60 or float(lon_m) >= 60:
            continue
        found.append((lat if north == "N" else -lat, lon if east == "E" else -lon))
    return found


def one_spot(points: list[tuple[float, float]]) -> tuple[float, float] | None:
    """One position for a warning: the middle of its points when they lie
    close together (an area), else the first one named."""
    if not points:
        return None
    lats, lons = [p[0] for p in points], [p[1] for p in points]
    if max(lats) - min(lats) <= SAME_SPOT_DEGREES and max(lons) - min(lons) <= SAME_SPOT_DEGREES:
        return sum(lats) / len(lats), sum(lons) / len(lons)
    return points[0]


def _words(line: str) -> str:
    """"SOUTH ATLANTIC." -> "South Atlantic"."""
    words = [word.capitalize() for word in line.strip(" .").split()]
    return " ".join(word.lower() if index and word in ("Of", "And", "The") else word
                    for index, word in enumerate(words))


class Nga(NewsSource):
    id, label = "nga", "NGA navigation warnings"
    kind = "alert"
    credit, link = "NGA", "https://msi.nga.mil/"
    credit_detail = ("Navigational warnings: NGA Maritime Safety Information. Not for navigation; "
                     "it does not replace the warnings broadcast through IMO approved services.")
    hosts = ("msi.nga.mil",)
    link_hosts = ()                 # nothing of NGA's is opened: its portal is under maintenance
    period = 6 * 3600.0
    base = BASE

    def __init__(self):
        super().__init__()
        # file -> (ETag, Last-Modified, its items for the News layer, its warnings in force for Travel advice)
        self._seen: dict[str, tuple[str | None, str | None, list[NewsItem], list[dict]]] = {}

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        failures, last = 0, None
        for name in FILES:
            etag, modified, _, _ = self._seen.get(name, (None, None, [], []))
            try:
                answer = await fetcher.get(self.base + name, self.hosts, etag=etag, modified=modified,
                                           accept="text/plain")
            except Busy:
                raise                   # asked to slow down: nothing more is asked this round
            except SourceError as error:
                if getattr(error, "status", None) is None:
                    raise               # not reached at all: the other four would fare no better
                failures, last = failures + 1, error
                continue
            if answer.changed:
                self._seen[name] = (answer.etag, answer.modified, self.read(answer.body, now),
                                    self.records(answer.body, now))
        if failures == len(FILES) and last is not None:
            raise last
        week = now - ALERT_DAYS * 86400.0
        items = {item.id: item for _, _, held, _ in self._seen.values() for item in held
                 if item.published >= week and (item.leaves is None or item.leaves > now)}
        return sorted(items.values(), key=lambda item: -item.published)[:MAX_ITEMS]

    @staticmethod
    def _blocks(body: bytes) -> list[str]:
        text = body[:2 * 1024 * 1024].decode("utf-8", "replace").replace("\r\n", "\n").replace("\r", "\n")
        return [block.strip("\n") for block in re.split(r"\n[ \t]*\n", text)]

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        """The warnings of one file that MAATS takes (see the top of this file)."""
        items = []
        for block in self._blocks(body):
            item = self._item(block, now)
            if item is not None:
                items.append(item)
        return items

    def records(self, body: bytes, now: float) -> list[dict]:
        """The warnings of one file of the kinds MAATS takes, of every age, for Travel advice:
        [{"id": "HYDROLANT 2430/26", "issued", "until": its own cancel time or None, "points": [(lat, lon)]}]."""
        found = []
        for block in self._blocks(body):
            lines = [line.rstrip() for line in block.split("\n")]
            if len(lines) < 3:
                continue
            published, number = issued_at(lines[0]), _NUMBER.match(lines[1].strip())
            if published is None or number is None or published > now + 3600.0:
                continue
            rest = "\n".join(lines[2:])
            points = positions(rest)[:POINTS_MOST]
            if not points or not any(pattern.search(rest) for pattern, _what, _tag in SUBJECTS):
                continue
            cancel = _CANCEL.search(rest)
            until = issued_at(cancel.group(1)) if cancel else None
            found.append({"id": f"{number.group(1)} {number.group(2)}", "issued": min(published, now),
                          "until": until, "points": points})
            if len(found) >= RECORDS_MOST:
                break
        return found

    def in_force(self, now: float) -> list[dict]:
        """Every warning held (all the files read) that is still in force now, each once."""
        held: dict[str, dict] = {}
        for _, _, _, records in self._seen.values():
            for record in records:
                if record["until"] is None or record["until"] > now:
                    held.setdefault(record["id"], record)
        return list(held.values())

    def _item(self, block: str, now: float) -> NewsItem | None:
        lines = [line.rstrip() for line in block.split("\n")]
        if len(lines) < 3:
            return None
        published, number = issued_at(lines[0]), _NUMBER.match(lines[1].strip())
        if published is None or number is None or published > now + 3600.0:
            return None
        body = "\n".join(lines[2:])
        subject = next(((what, tag) for pattern, what, tag in SUBJECTS if pattern.search(body)), None)
        spot = one_spot(positions(body))
        if subject is None or spot is None:
            return None
        # The lines that say where, in words: short, all capitals, before the numbered part.
        where = []
        for line in lines[2:5]:
            stripped = line.strip()
            if not stripped or stripped[0].isdigit() or len(stripped) > 60 or not stripped.endswith("."):
                break
            if stripped != stripped.upper() or _POSITION.search(stripped):
                break
            if re.match(r"^(DNC|CHART) ", stripped):
                continue            # a chart number, not a place
            where.append(_words(stripped))
        name = f"{number.group(1)} {number.group(2)}"
        title = f"Navigation warning: {subject[0]}" + (f", {where[0]}" if where else "") + f" ({name})"
        leaves = published + ALERT_DAYS * 86400.0
        cancel = _CANCEL.search(body)
        if cancel:
            until = issued_at(cancel.group(1))
            if until is not None:
                leaves = min(leaves, until)
        return NewsItem(
            kind="alert", source_id=self.id, source="NGA", key=name, title=title,
            published=min(published, now), tags=[subject[1]], severity=1,
            lat=spot[0], lon=spot[1], place=clean_line(", ".join(where), 80) or None, located="source",
            link=None, text=block, credit=CREDIT, credit_link=self.link, leaves=leaves)
