"""The US diesel price: the weekly average pump price of No. 2 diesel across
the US, all taxes included, from the U.S. Energy Information Administration
(round s15h, 23 December 2026; docs/ARCHITECTURE.md, "US trucking news").

    GET https://www.eia.gov/dnav/pet/pet_pri_gnd_a_epd2d_pte_dpgal_w.htm
    -> EIA's HTML table "Weekly Retail On-Highway No 2 Diesel Prices
       (Dollars per Gallon)": a header row with the last six Mondays (written
       MM/DD/YY: 11/16/26 ... 12/21/26) and a "View History" column, then one
       row per area, "U.S." first, then the regions and, under a "States"
       heading row, a few states. Above the table: "Release Date: 12/22/2026"
       and "Next Release Date: 12/29/2026".

Read on 23 December 2026 (U.S. row 5.937 ... 5.015, 4.786 for 21 December,
released 22 December). EIA publishes it once a week, usually on the Monday or
the Tuesday after the Monday it is for. It is asked every 6 hours at most,
"only if changed" (If-None-Match / If-Modified-Since), so nearly every request
costs a few hundred bytes. No key, no sign-up.

Terms: www.eia.gov/robots.txt has one group for every program and does not
forbid /dnav/ (it forbids /rss, which this does not touch). EIA's reuse page
says US government publications are in the public domain and asks for EIA to
be named with the date. These are EIA's own survey figures (Form EIA-888),
not prices EIA buys from others. The credit names EIA and the date (the
page's own release date when it gives one, else the Monday the figure is
for). Some networks are turned away by EIA's web host (HTTP 403): then there
is no figure, the source says why and waits longer each time; nothing tries
to get round it.

How the terms were read: a plain request from the PC this was built on got
a 403 from EIA's web host for every page, robots.txt included, so
robots.txt, the reuse page and the table were read through a separate fetch
tool. The check with the app's own client (its User-Agent, a plain request)
is still to come: its first live read. Until that read gets a 200, this
source starts OFF (opt_in) and is on only when switched on in Settings, the
same rule that keeps out sources whose robots or terms only answered 403.

What is believed ("never guess"):
  * the dates are taken ONLY from header cells that are nothing but a date
    MM/DD/YY; they must follow each other a week apart (one day either way);
  * the "U.S." row is the row whose first cell with words in it is "U.S.":
    empty cells before it (a spacer that indents a row's name) are skipped;
    the cells after its name must be exactly the header's cells from the
    first date on (the six weeks and View History), and are lined up with
    the dates by their place after the name;
  * a cell is a figure only when it is written like 4.786; "W", "NA", "-",
    "--" and an empty cell mean "no figure that week"; anything else means the
    table is not what it was, and nothing is shown;
  * a week after today (UTC) is dropped; the band (1 to 10 dollars) and the
    swing (more than 1.25 times, or under 1/1.25 of, the week before) are
    markets.base.pick()'s rules. A newest figure too far from the week before
    is not shown at all, and the whole page is asked for again next time.

The figure is no item of the list (fetch answers []). The store gives it, in
the shape of a market FIGURE (markets.base.figure()), only in the US trucking
answer (GET /api/news?group=trucking, "diesel"), and only while this source
is on. It is NOT one of the Markets ribbon's figures: the ribbon's "Diesel" is
the New York Harbor wholesale spot price, which is a different thing.
"""

import re
from datetime import date, datetime, timezone

from ...cameras.base import SourceError
from ..base import NewsSource

URL = "https://www.eia.gov/dnav/pet/pet_pri_gnd_a_epd2d_pte_dpgal_w.htm"
PAGE = "https://www.eia.gov/petroleum/gasdiesel/"
MAX_BYTES = 512 * 1024
STALE_DAYS = 21                     # a figure for a Monday longer ago than this is not shown at all
CREDIT = "Source: U.S. Energy Information Administration ({date})"
NOTE = ("Average pump price of No. 2 diesel across the US, all taxes included. Not the wholesale diesel price "
        "on the markets ribbon.")

# One cell (or one row's start), in the page's order. A cell's own text ends at its first </td> or </th>: a
# table held inside a cell gives that cell the inner table's first cell, and the inner table's other cells come
# next in the row. An inner table that indents a name starts with an empty spacer cell: so a row's name is its
# first cell with words in it (_named).
_PIECE = re.compile(r"<tr\b|<(td|th)\b[^<>]{0,400}>(.*?)</(?:td|th)\s*>", re.IGNORECASE | re.DOTALL)
_TAG = re.compile(r"<[^<>]{0,400}>")
_HEADER_DATE = re.compile(r"^(\d{2})/(\d{2})/(\d{2})$")
_FIGURE = re.compile(r"^\d{1,2}\.\d{3}$")
NO_FIGURE = frozenset(("", "W", "NA", "-", "--"))
_RELEASE = re.compile(r"(?<!Next )(?<!Next&nbsp;)Release Date:\s*(?:<[^<>]{0,200}>\s*)*(\d{1,2})/(\d{1,2})/(\d{4})")


def _text(cell: str) -> str:
    return " ".join(_TAG.sub(" ", cell).replace("&nbsp;", " ").replace("\xa0", " ").split())


def _rows(text: str) -> list[list[str]]:
    rows: list[list[str]] = []
    for piece in _PIECE.finditer(text):
        if piece.group(1) is None:
            rows.append([])
        elif rows:
            rows[-1].append(_text(piece.group(2)))
    return rows


def _named(row: list[str]) -> list[str]:
    """The row from its first cell with words in it: empty cells before a name (spacers) are no cells of it."""
    at = 0
    while at < len(row) and row[at] == "":
        at += 1
    return row[at:]


def _monday(cell: str) -> date | None:
    found = _HEADER_DATE.match(cell)
    if not found:
        return None
    month, day, year = (int(part) for part in found.groups())
    try:
        return date(2000 + year, month, day)
    except ValueError:
        return None


def read_table(body: bytes) -> tuple[list[tuple[str, float]], str | None]:
    """The U.S. row as (Monday "YYYY-MM-DD", dollars a gallon), oldest first, with no row for a week without
    a figure; and the page's own release day, or None. Raises SourceError when the table is not what it was."""
    text = body.decode("utf-8", "replace")
    rows = _rows(text)
    header = next((row for row in rows if any(_monday(cell) for cell in row)), None)
    us_row = next((named for named in map(_named, rows) if named and named[0] == "U.S."), None)
    if header is None or us_row is None:
        raise SourceError("the page holds no diesel price")
    columns = [(at, _monday(cell)) for at, cell in enumerate(header) if _HEADER_DATE.match(cell)]
    if any(day is None for _at, day in columns) or not 1 <= len(columns) <= 6:
        raise SourceError("the diesel table's dates cannot be read")
    places = [at for at, _day in columns]
    if places != list(range(places[0], places[0] + len(places))):
        raise SourceError("the diesel table's dates cannot be read")
    for (_at, earlier), (_later_at, later) in zip(columns, columns[1:]):
        if not 6 <= (later - earlier).days <= 8:
            raise SourceError("the diesel table's dates are not a week apart")
    # The cells after the row's name are the header's cells from the first date on: the dates, then View History.
    first = places[0]
    after = us_row[1:]
    if len(after) != len(header) - first:
        raise SourceError("the diesel table's U.S. row does not match its dates")
    figures: list[tuple[str, float]] = []
    for at, day in columns:
        cell = after[at - first]
        if cell in NO_FIGURE:
            continue                            # no figure that week
        if not _FIGURE.match(cell):
            raise SourceError("the diesel table holds something that is not a price")
        figures.append((day.isoformat(), float(cell)))
    release = None
    found = _RELEASE.search(text)
    if found:
        month, day, year = (int(part) for part in found.groups())
        try:
            release = date(year, month, day).isoformat()
        except ValueError:
            release = None
    return figures, release


def spec():
    """The figure's description, in the markets' shape. Not one of the ribbon's SPECS."""
    from ...markets.base import Spec
    return Spec("diesel-retail", "US diesel", "US diesel at the pump, weekly average", "USD a gallon", 3,
                "energy", 1.0, 10.0, 1.25, NOTE)


class DieselPrice(NewsSource):
    id, label = "diesel-retail", "US diesel price (EIA)"
    kind = "diesel"
    opt_in = True                       # off until switched on: the app's own client has not read EIA yet
    credit, link = "U.S. EIA", PAGE
    credit_detail = ("Source: U.S. Energy Information Administration, weekly retail on-highway No. 2 diesel "
                     "price, US average, all taxes included. Published once a week.")
    hosts = ("www.eia.gov",)
    link_hosts = ("www.eia.gov",)
    period = 6 * 3600.0
    url = URL

    def __init__(self):
        super().__init__()
        self.reading = None             # markets.base.Reading: the newest week and the week before
        self.release: str | None = None  # the page's own release day, when it gave one
        self.diesel_changed = False
        self._etag: str | None = None
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> list:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   max_bytes=MAX_BYTES, accept="text/html")
        if not answer.changed:
            return None                 # the page is as it was: the figure held stands
        try:
            self.take(answer.body, now)
        except SourceError:
            self._etag = self._modified = None      # the whole page is asked for again next time
            raise
        self._etag, self._modified = answer.etag, answer.modified
        return []                       # the price is not an item of the list

    def take(self, body: bytes, now: float) -> None:
        from ...markets.base import pick
        today = datetime.fromtimestamp(now, timezone.utc).date()
        rows, release = read_table(body)
        # A week after today is no week.
        rows = [(day, value) for day, value in rows if day <= today.isoformat()]
        why: list[str] = []
        reading = pick(spec(), rows, today, why=why)
        if reading is None:
            if any("too far" in reason for reason in why) and self.reading is not None:
                # Not a week's change: a fault in the page. Nothing is shown rather than that.
                self.reading, self.release, self.diesel_changed = None, None, True
            raise SourceError("the page holds no diesel price that can be believed")
        if release is not None and not reading.date <= release <= today.isoformat():
            release = None
        if (reading, release) != (self.reading, self.release):
            self.reading, self.release, self.diesel_changed = reading, release, True

    def figure(self, now: float) -> dict | None:
        """The FIGURE to show now, or None (nothing held, or its Monday is more than STALE_DAYS ago)."""
        if self.reading is None:
            return None
        from ...markets.base import date_words, figure
        today = datetime.fromtimestamp(now, timezone.utc).date()
        if (today - date.fromisoformat(self.reading.date)).days > STALE_DAYS:
            return None
        credit = CREDIT.replace("{date}", date_words(self.release or self.reading.date))
        return figure(spec(), self.reading, today, credit=credit, credit_link=PAGE, source="U.S. EIA",
                      source_id=self.id)
