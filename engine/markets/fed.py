"""The broad US dollar index of the Federal Reserve (release H.10).

    GET https://www.federalreserve.gov/releases/h10/current/default.htm
    -> a web page (86 kB) with one table: a column per working day of the
       past week, a row per currency, and near its foot the row of the index:

       <div class="dates">Release Date: November 30, 2026    </div>
       <th id="a3">      Nov. 23 </th> ... <th id="a7">      Nov. 27 </th>
       <th class="shadestub2" id="r1" headers="a1">1) BROAD   </th>
       <td headers="a2 a1 r1">JAN06=100</td>
       <td headers="a3 a1 r1">      124.0404</td> ... <td>  ND </td> <td>  123.9881 </td>

"ND" is a day without data (a US holiday). The columns name the month and
the day only; the year is that of the release date (a column that would then
lie after the release date belongs to the year before: the turn of a year).

Asked every 12 hours at most, "only if changed" (If-Modified-Since; checked
on 2 December 2026: the page answered 304): the page changes once a week,
on Monday afternoon US time. No key, no sign-up. Terms: public domain,
"Please cite to the Board as the source" (docs/research/markets.md).

The page gives the index with four decimals; the ribbon shows two. The
change is the difference of the two figures as they are shown; the per cent
is worked out from the page's own four decimals.

Should the Fed change the page's layout, read_index() finds no figure, the
source says "the page holds no figure" and the index goes missing: MAATS
never guesses a figure. The same goes for a figure that cannot be believed
(dated in the future, outside 50 to 250, or more than 15 % from the one
before it): the source then says which of those it was.
"""

import re
from datetime import date, datetime, timezone

from ..cameras.base import SourceError
from ..news.sources.oil import read_number
from .base import BY_ID, MarketSource, pick

URL = "https://www.federalreserve.gov/releases/h10/current/default.htm"
MAX_BYTES = 512 * 1024              # the page was 86 kB on the day it was read
MAX_COLUMNS = 10

_MONTHS = {name: number for number, name in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), start=1)}
_RELEASE = re.compile(r"Release Date:\s*([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})")
# A column heading: "Nov. 23", "May 4", "Sept. 30".
_COLUMN = re.compile(r"<th[^<>]{0,80}>\s*([A-Z][a-z]{2})[a-z]{0,6}\.?\s+(\d{1,2})\s*</th>")
# The row of the broad index: its heading, the unit, then the cells.
_ROW = re.compile(r"<th[^<>]{0,120}>[^<>]{0,20}\bBROAD\b[^<>]{0,60}</th>\s*"
                  r"<td[^<>]{0,80}>[^<>]{0,30}</td>((?:\s*<td[^<>]{0,80}>[^<>]{0,30}</td>){1,10})")
_CELL = re.compile(r"<td[^<>]{0,80}>([^<>]{0,30})</td>")


def read_index(body: bytes) -> list[tuple[str, float]]:
    """(day, index) for every day of the page's week that has a figure."""
    text = body.decode("ascii", "replace")
    release = _RELEASE.search(text)
    row = _ROW.search(text)
    if release is None or row is None:
        return []
    try:
        released = date(int(release.group(3)), _MONTHS[release.group(1).lower()], int(release.group(2)))
    except (KeyError, ValueError):
        return []
    # The headings of the table the row stands in: the last ones before the row.
    columns = _COLUMN.findall(text[:row.start()])[-MAX_COLUMNS:]
    cells = [cell.replace("&nbsp;", " ").strip() for cell in _CELL.findall(row.group(1))]
    if len(cells) > len(columns):
        return []
    rows = []
    for (month, day), cell in zip(columns[-len(cells):], cells):
        value = read_number(cell)
        try:
            on = date(released.year, _MONTHS[month.lower()], int(day))
            if on > released:
                on = on.replace(year=released.year - 1)
        except (KeyError, ValueError):
            continue                # a heading that is no day
        if value is not None:       # else "ND", or something that is no plain number
            rows.append((on.isoformat(), value))
    return rows


class FedDollar(MarketSource):
    id, label = "fed-dollar", "Fed dollar index"
    credit, link = "Federal Reserve", URL
    credit_detail = ("Broad dollar index: Board of Governors of the Federal Reserve System, release "
                     "H.10 (public domain). Daily figures, released once a week.")
    figure_credit = "Source: Board of Governors of the Federal Reserve System (H.10)."
    hosts = ("www.federalreserve.gov",)
    period = 12 * 3600.0
    figures = ("usd-index",)
    url = URL

    def __init__(self):
        super().__init__()
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> None:
        answer = await fetcher.get(self.url, self.hosts, modified=self._modified,
                                   max_bytes=MAX_BYTES, accept="text/html")
        if not answer.changed:
            return                  # the page is as it was: the figure held stands
        today = datetime.fromtimestamp(now, timezone.utc).date()
        why: list[str] = []
        reading = pick(BY_ID["usd-index"], read_index(answer.body), today, why=why)
        if reading is None:
            self.readings = {}
            self._modified = None
            raise SourceError(why[0].split(": ", 1)[1] if why and "no figure was found" not in why[0]
                              else "the page holds no figure")
        self._modified = answer.modified
        self.readings = {"usd-index": reading}
