"""What a piece of government travel advice is, and what an advice source is.

Travel advice is what a government tells its own citizens about travelling
to a country. It is NOT a military alert state, and nothing here turns it
into one: each government's levels are kept on that government's own scale
and in its own words, side by side, never added up, averaged or blended
into a score of the app's own (docs/ARCHITECTURE.md, "Travel advice").

    class Somewhere(AdvisorySource):
        id = "somewhere"                    # the id of its status entry
        gov = "xx"                          # whose advice: the key of the row's `advice`
        label = "Somewhere travel advice"   # shown to the user
        credit = "Somewhere"                # a few words for the light's tooltip
        link = "https://advice.example/"    # where the credit links to
        credit_detail = "..."               # the full wording for the credits panel
        levels = ("...", "...", "...", "...")   # its four levels in its own words, lowest first
        hosts = ("data.advice.example",)    # nothing else is ever asked
        page_hosts = ("advice.example",)    # its own pages: the only ones ever opened
        period = 6 * 3600.0                 # never asked more often than this

        async def fetch(self, fetcher, now) -> None: ...    # replaces self.entries

`fetch` asks through `fetcher.get(url, self.hosts, ...)` (the news's one
polite queue, engine/news/fetch.py: one request at a time, whatever the
source) and replaces `self.entries`, by country key (engine/advisories/codes.py),
with what `entry()` makes. It raises SourceError when the answer cannot be
used: what the source held stays, and it tries again later.

Every government ranks its advice in four steps, here 1 (the lowest) to 4
(the top: the US "Level 4: Do Not Travel", Canada's "Avoid all travel", the
UK's "Advises against all travel to the whole country"; the UK's steps are
read from its own flags, engine/advisories/uk.py).
The number is only a position on THAT government's scale, for sorting and
filtering its own column; the page never shows one government's number
beside another's as if they were the same thing. (The map colours, round
AD4, line the four steps up by position in the window only: tintlogic.ts.)

Each column also says `whole`, the level of the whole-country entry (None
when the government gives none, as the US for the West Bank and Gaza), and
`part`, the highest level of a part of the country when it is higher than
`whole` (else None): the map colours a country at `whole` and stripes it at
`part`, never the whole country at a part's level.
"""

import math
import re
from datetime import datetime, timezone

from ..cameras.base import Busy
from ..hazards.base import link_ok
from ..races.base import plain

TOP = 4                             # the top of every scale: "do not travel"
NAME_MOST = 80
WORDS_MOST = 120
NOTE_MOST = 160
PART_MOST = 40
ENTRIES_MOST = 400                  # entries of one answer, at most (about 230 on the day it was read)
PARTS_MOST = 8                      # entries of one government for one country, at most
FIRST_RETRY = 15 * 60.0             # after a failure; doubles each time, up to the source's period
_KEY = re.compile(r"^[A-Z]{2}$")


def text(value, most: int) -> str | None:
    """Plain text (markup and control characters removed, spaces folded), at most `most` characters."""
    return plain(value, most)


def iso_seconds(value) -> float | None:
    """An ISO 8601 time with its zone as Unix seconds; None otherwise."""
    if not isinstance(value, str) or not 10 <= len(value) <= 40:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


def seconds(value) -> float | None:
    """A Unix time in seconds that could be a date of advice (1990 to 2100); None otherwise."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value) if 631152000 <= value <= 4102444800 else None


def entry(*, name: str, level: int, words: str, changed: float | None, link: str | None,
          hosts: tuple[str, ...], own: bool, regional: bool = False, note: str | None = None,
          part: str | None = None) -> dict | None:
    """One government's advice for one place, as a source holds it; None when it cannot be used.
    `own`: the place is the whole country of its key (not a part, such as Gaza or the Azores).
    `part`: the source's own key of this entry (Canada's "PT-20", the US advisory's name), what a
    rise is told by (store.py, "Alerts"); its name when not given."""
    name = text(name, NAME_MOST)
    words = text(words, WORDS_MOST)
    if not name or not words or type(level) is not int or level not in (1, 2, 3, 4):
        return None
    part = text(part, PART_MOST) or name.lower()
    return {"name": name, "level": level, "words": words, "changed": seconds(changed),
            "link": link_ok(link, hosts) if link else None, "own": own, "regional": bool(regional),
            "note": text(note, NOTE_MOST), "part": part}


def merge(found: dict[str, list[dict]]) -> dict[str, dict]:
    """One government's entries, gathered by country key, as its column of the rows: where it gives
    several for one country (the US for the West Bank and for Gaza), the column holds the highest of
    THEIR levels, in their words, and lists every one of them in `parts`. Nothing of another
    government's is ever mixed in."""
    merged: dict[str, dict] = {}
    for key, entries in found.items():
        if not _KEY.match(key) or not entries:
            continue
        entries = sorted(entries, key=lambda one: (-one["level"], not one["own"], one["name"]))
        # The whole-country entry and the highest part are found before the list is cut to PARTS_MOST (the
        # sort puts higher parts first, so the cut could drop the whole country's own entry).
        own = next((one for one in entries if one["own"]), None)
        part_levels = [one["level"] for one in entries if not one["own"]]
        whole = own["level"] if own is not None else None
        part = max(part_levels) if part_levels else None
        if part is not None and whole is not None and part <= whole:
            part = None
        entries = entries[:PARTS_MOST]
        top = entries[0]
        changes = [one["changed"] for one in entries if one["changed"] is not None]
        merged[key] = {
            "name": (own or top)["name"], "level": top["level"], "words": top["words"],
            "changed": max(changes) if changes else None,
            "link": (own or top)["link"] or next((one["link"] for one in entries if one["link"]), None),
            "regional": any(one["regional"] for one in entries),
            "note": (own or top)["note"],
            "whole": whole, "part": part,
            "parts": [[one["name"], one["level"], one["words"]] for one in entries] if len(entries) > 1 else [],
            # Every entry by the source's own key, for telling a rise apart from the highest of the parts.
            "pieces": {one["part"]: [one["name"], one["level"], one["words"]] for one in entries},
        }
    return merged


def public(column: dict) -> dict:
    """A column as the rows carry it (the address stays in the engine: POST /api/open opens it)."""
    return {"level": column["level"], "words": column["words"], "changed": column["changed"],
            "regional": column["regional"], "note": column["note"], "parts": column["parts"],
            "whole": column.get("whole"), "part": column.get("part"),
            "page": column["link"] is not None}


class AdvisorySource:
    id: str
    gov: str
    label: str
    name = ""                       # the government, as a column heading says it ("US", "Canada")
    kind = "advisories"
    # True for a source of notices for ships and planes (the FAA's list, faa.py): its entries are no column.
    notice = False
    credit = ""
    link = ""
    credit_detail = ""
    licence: str | None = None
    licence_link: str | None = None
    levels: tuple[str, str, str, str] = ("", "", "", "")
    hosts: tuple[str, ...] = ()       # of its data service: nothing else is ever asked
    page_hosts: tuple[str, ...] = ()  # of its own pages: the only addresses the open route opens
    period = 6 * 3600.0
    # Everything the source last listed is held (the UK's, read a page at a time, is not until its round of
    # pages is done): kept with the cache, so that a start after a half-read round asks again at once.
    complete = True

    def __init__(self):
        # Owned by the store (see the top of this file).
        self.next_at = 0.0          # not asked before this moment (Unix seconds)
        self.failures = 0
        self.problem = ""
        self.answered: float | None = None   # when it last answered (kept with the cache across starts)
        self.fetched = False        # it answered while this engine runs (the cache does not count)
        self.requests = 0
        self.detail = ""
        self.remark = ""
        self.entries: dict[str, dict] = {}   # country key -> column (merge())
        self.validators: dict[str, str | None] = {"etag": None, "modified": None}

    async def fetch(self, fetcher, now: float) -> None:
        """Ask the service; replace `self.entries`. Raises SourceError."""
        raise NotImplementedError

    def due_at(self) -> float:
        return self.next_at

    def succeeded(self, now: float) -> None:
        self.failures = 0
        self.problem = ""
        self.answered = now
        self.fetched = True
        self.next_at = now + self.period

    def failed(self, error, now: float) -> float:
        """A failed round; the pause until the next: 15 minutes, twice as long after each failure
        in a row, the source's period at most (or as long as a 429 or 503 asked, if longer)."""
        self.failures += 1
        pause = min(FIRST_RETRY * 2 ** min(self.failures - 1, 20), self.period)
        if isinstance(error, Busy):
            pause = max(pause, error.retry_after)
        self.next_at = now + pause
        self.problem = str(error)
        return pause

    def gov_entry(self) -> dict:
        """What the window is told about this government: GOV of the contract."""
        return {"id": self.gov, "name": self.name, "source": self.credit, "levels": list(self.levels),
                "answered": self.answered, "reading": self.reading()}

    def reading(self) -> list[int] | None:
        """[read, all] while its pages are still being read one by one (the UK's), else None."""
        return None
