"""The oil price: the official daily Brent spot price, with its date.

    GET https://www.eia.gov/dnav/pet/hist/RBRTED.htm
    -> the US Energy Information Administration's own history page of the
       series "Europe Brent Spot Price FOB (Dollars per Barrel)": an HTML
       table, one row a week, Monday to Friday:

       <td class='B6'>&nbsp;&nbsp;2026 Nov-23 to Nov-27</td>
       <td class='B3'>91.20</td> <td class='B3'>91.80</td> <td class='B3'></td> ...

Asked once on 2 December 2026 with the plain name "MAATS/0.1 (desktop
tracker)": 200, text/html, 454 kB, with an ETag and Last-Modified (25
November, the day of EIA's weekly release); the newest figure was 24 November
(91.80; 91.20 the day before). EIA publishes the week's figures once a week,
so the price is about a week behind. It is ALWAYS shown with its date; it is
not a live quote.

Asked every 6 hours at most, and "only if changed" (If-None-Match /
If-Modified-Since): the page changes once a week, so nearly every request is
answered with a few hundred bytes ("not modified") and the whole page is
fetched about once a week. No key, no sign-up.

Terms: EIA's reuse page says its publications are in the public domain and
may be used and distributed, with an acknowledgment of EIA as the source and
the date (eia.gov, copyrights and reuse; docs/research/news.md). The same
page has a "Protected materials" clause for material that others license to
EIA, and EIA takes these daily spot prices from a data company; whether that
clause touches them is an OPEN QUESTION (docs/KNOWN-ISSUES.md, "Markets";
docs/research/markets.md). The credit therefore names EIA and the date and
does not say "public domain". www.eia.gov/robots.txt (read on 2 December
2026) does not forbid /dnav/.

Why not FRED: FRED offers the same figures, but asks apps to use its API,
which needs an account. The EIA page is used instead.

What is believed: a cell counts only when it is plain digits with an
optional decimal point ("91.80"; not "9e2", "1_0" or "inf") and lies inside
the band a price of this page can have. A day after today (UTC) is no day.
A newest price more than twice, or less than half, the price before it is
not shown at all (the oil line and the ribbon's Brent go missing and the
source says why): no day's trading has ever moved Brent that far.

ONE object of OilPrice exists in the engine (the news store's). The market
ribbon's `brent` figure (engine/markets/eia.py) is made from the same held
answer, and when only the Markets layer is on it is the markets store that
runs fetch(). Two callers at the same moment make ONE request: the second
waits for the first and takes its outcome. read_prices() also reads the four
sibling pages of the ribbon (WTI, natural gas, diesel, jet fuel).

Should EIA change the page's layout, read_prices() finds no figure, the
source says "the page holds no price" and the oil line goes missing: MAATS
never guesses a price.
"""

import asyncio
import re
from datetime import date, datetime, timedelta, timezone

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import NewsItem

URL = "https://www.eia.gov/dnav/pet/hist/RBRTED.htm"
PAGE = URL
MAX_BYTES = 1024 * 1024             # the page was 454 kB on the day it was read
TAIL_BYTES = 40_000                 # the newest weeks are the page's last rows
CREDIT = "U.S. Energy Information Administration"

_MONTHS = {name: number for number, name in enumerate(
    ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"), start=1)}
# "2026 Nov-23 to Nov-27" and the five cells after it.
_WEEK = re.compile(
    r"(\d{4})\s+([A-Z][a-z]{2})-\s*(\d{1,2})\s+to\s+[A-Z][a-z]{2}-\s*\d{1,2}\s*</td>"
    r"((?:\s*<td[^<>]{0,60}>[^<>]{0,20}</td>){1,5})")
_CELL = re.compile(r"<td[^<>]{0,60}>([^<>]{0,20})</td>")
# A figure as a service writes one: digits, and perhaps a point and more digits.
_PLAIN = re.compile(r"\d{1,7}(?:\.\d{1,8})?")

# What a Brent price can be (dollars a barrel), and how far one day's price
# can lie from the price before it (as a factor, either way).
LOW, HIGH = 5.0, 400.0
SWING = 2.0


def read_number(text) -> float | None:
    """The number in a cell, or None. Python's own reader would also take
    "9e2", "1_0", "inf" and "nan" for numbers; a price page writes none of those."""
    if not isinstance(text, str):
        return None
    text = text.replace("&nbsp;", " ").strip()
    return float(text) if _PLAIN.fullmatch(text) else None


def swung(value: float, previous: float | None, swing: float) -> bool:
    """Is `value` too far from the figure before it to be believed?"""
    if previous is None or previous <= 0 or value <= 0:
        return False
    return max(value / previous, previous / value) > swing


def read_prices(body: bytes, low: float = LOW, high: float = HIGH) -> list[tuple[str, float]]:
    """(day, price) for every day with a figure in the page's last weeks,
    oldest first, exactly as the page writes it (some of the ribbon's pages
    give three decimals). `low` and `high` say what a figure of this page
    can be."""
    text = body[-TAIL_BYTES:].decode("ascii", "replace")
    rows: dict[str, float] = {}
    for year, month, day, cells in _WEEK.findall(text):
        try:
            monday = date(int(year), _MONTHS[month], int(day))
        except (KeyError, ValueError):
            continue
        for offset, cell in enumerate(_CELL.findall(cells)):
            price = read_number(cell)
            if price is not None and low <= price <= high:      # else: a day without a figure
                rows[(monday + timedelta(days=offset)).isoformat()] = price
    return sorted(rows.items())


class OilPrice(NewsSource):
    id, label = "oil", "Brent oil price"
    kind = "oil"
    credit, link = "U.S. EIA", PAGE
    credit_detail = ("Source: U.S. Energy Information Administration, Brent crude spot price. "
                     "A daily figure, published once a week, so about a week behind.")
    hosts = ("www.eia.gov",)
    link_hosts = ("www.eia.gov",)
    period = 6 * 3600.0
    url = URL

    def __init__(self):
        super().__init__()
        self.oil: dict | None = None
        self.oil_changed = False
        self.previous_date: str | None = None   # the day of oil["previous"] (for the ribbon)
        self.listeners: list = []               # called (no arguments) when the figure changed
        self._etag: str | None = None
        self._modified: str | None = None
        self._asking = asyncio.Lock()
        self._outcome: object = None            # of the request last finished: "ok", an error, or None

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        """One request, whoever asks. A caller that arrives while another's
        request is under way waits for it and shares its outcome ("nothing
        new for you", or the same failure); it asks itself only when the
        other was stopped half-way."""
        while self._asking.locked():
            async with self._asking:
                outcome = self._outcome
            if outcome == "ok":
                return None
            if isinstance(outcome, SourceError):
                raise outcome
        async with self._asking:
            self._outcome = None
            try:
                answer = await self._ask(fetcher, now)
            except SourceError as error:
                self._outcome = error
                raise
            self._outcome = "ok"
            return answer

    def _tell(self) -> None:
        for tell in list(self.listeners):
            tell()

    async def _ask(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   max_bytes=MAX_BYTES, accept="text/html")
        if not answer.changed:
            return None             # the page is as it was: the figure held stands
        # A day after today (UTC) is no day: a price is never shown as of a day that has not come.
        today = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
        rows = [(day, round(price, 2)) for day, price in read_prices(answer.body) if day <= today]
        if not rows:
            raise SourceError("the page holds no price")
        day, price = rows[-1]
        previous = rows[-2][1] if len(rows) > 1 else None
        if swung(price, previous, SWING):
            # Not a day's trading: a fault in the page. Nothing is shown rather than that,
            # and the whole page is asked for again next time.
            self._etag = self._modified = None
            if self.oil is not None:
                self.oil, self.oil_changed, self.previous_date = None, True, None
                self._tell()
            raise SourceError("the newest price is too far from the one before it to be believed; "
                              "no price is shown")
        self._etag, self._modified = answer.etag, answer.modified
        figure = {"brent": price, "previous": previous, "date": day, "credit": CREDIT, "link": PAGE}
        previous_date = rows[-2][0] if len(rows) > 1 else None
        if figure != self.oil or previous_date != self.previous_date:
            self.oil, self.oil_changed, self.previous_date = figure, True, previous_date
            self._tell()
        return []                   # the price is not an item of the list
