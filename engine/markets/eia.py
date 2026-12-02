"""The five energy prices of the US Energy Information Administration (EIA).

Brent is NOT read here: `engine/news/sources/oil.py` stays the only reader
of the Brent page and there is ONE OilPrice object in the engine, the news
store's. This source is handed the news store and takes that object from
it. The `brent` figure of the ribbon and the oil line of the News panel are
both made from that object's one held answer, so they can never disagree.
While the News layer is asking the Brent page, this source leaves it alone;
while it is not (News off, or "oil" switched off in `news_off`), this source
runs the same object's fetch() with the same pacing (`next_at`, the ETag and
the back-off all live on the object).

The four sibling pages (WTI, natural gas, diesel, jet fuel) have the same
table as Brent's and are read with the same reader, `read_prices`:

    GET https://www.eia.gov/dnav/pet/hist/RWTCD.htm                           WTI
    GET https://www.eia.gov/dnav/ng/hist/rngwhhdD.htm                         natural gas (Henry Hub)
    GET https://www.eia.gov/dnav/pet/hist/EER_EPD2DXL0_PF4_Y35NY_DPGD.htm     diesel (New York Harbor)
    GET https://www.eia.gov/dnav/pet/hist/EER_EPJK_PF4_RGC_DPGD.htm           jet fuel (US Gulf Coast)

Each is asked every 6 hours at most and "only if changed" (If-None-Match /
If-Modified-Since): EIA releases the week's figures once a week, so nearly
every request is answered "not modified" (checked on 2 December 2026: the
WTI page answered 304 to its own ETag). No key, no sign-up. Terms: EIA's
reuse page allows use with an acknowledgment of EIA as the source and the
date, which every figure's credit gives ("Source: U.S. Energy Information
Administration (24 Nov 2026)"). EIA takes these daily spot prices from a
data company, and whether its "Protected materials" clause touches them is
an OPEN QUESTION written up in
docs/KNOWN-ISSUES.md; the credit therefore does not say "public domain".

The back-off belongs to the four sibling pages. A round in which only the
Brent page was due (it has its own pacing, on its own object) neither clears
nor adds to it: a sibling page that keeps failing waits 15 minutes, then
twice as long each time up to 6 hours, whatever the Brent page does
meanwhile, and the source goes on saying what is wrong.

A round ends at the first page that asks for a pause (429, 503) or cannot be
reached at all: the others would fare no better. Any other trouble costs
that one page: the others are still read, and the source then says what
went wrong and tries again later. A page that answers but holds no figure
(a new layout), or whose newest figure cannot be believed (dated in the
future, outside its band, or too far from the figure before it), loses its
figure: MAATS never guesses one.

THE CHART (engine/markets/history.py). The same five pages hold every week
since the 1980s; the history of each figure is read from its own page
(`address_of`), the whole page, at most once a day and only when a chart
asks. When a round here receives a whole sibling page (200), it hands the
answer to each callable in `bodies` (with the figure's id), as oil.py does
for Brent's page: the history reads it at once when it already keeps that
figure's history, and otherwise holds it in memory for the first chart of
that figure the same day. That never asks anybody.
"""

import logging
from datetime import datetime, timezone

from ..cameras.base import Busy, SourceError
from ..news.sources.oil import MAX_BYTES, read_prices
from ..news.store import note_answer, note_failure
from .base import BY_ID, MarketSource, Reading, pick

log = logging.getLogger(__name__)

PETROLEUM = "https://www.eia.gov/dnav/pet/hist/"
PAGES = {
    "wti": PETROLEUM + "RWTCD.htm",
    "natgas": "https://www.eia.gov/dnav/ng/hist/rngwhhdD.htm",
    "diesel": PETROLEUM + "EER_EPD2DXL0_PF4_Y35NY_DPGD.htm",
    "jet": PETROLEUM + "EER_EPJK_PF4_RGC_DPGD.htm",
}
BRENT_PAGE = PETROLEUM + "RBRTED.htm"


class Page:
    """One sibling page, with what to send next time ("only if changed")."""

    def __init__(self, figure_id: str, url: str):
        self.id, self.url = figure_id, url
        self.etag: str | None = None
        self.modified: str | None = None


class EiaPrices(MarketSource):
    id, label = "eia-prices", "EIA energy prices"
    credit, link = "U.S. EIA", "https://www.eia.gov/petroleum/"
    credit_detail = ("Source: U.S. Energy Information Administration, oil, gas and fuel spot prices. "
                     "Daily figures, released once a week, so up to about a week behind; each figure "
                     "carries its date.")
    figure_credit = "Source: U.S. Energy Information Administration ({date})"
    hosts = ("www.eia.gov",)
    period = 6 * 3600.0
    figures = ("brent", "wti", "natgas", "diesel", "jet")

    def __init__(self, news):
        super().__init__()
        self.news = news
        # The news store's own object for the Brent page (see the top of this file).
        self.brent = news.oil_source()
        if hasattr(self.brent, "listeners"):
            # The News layer fetched a new Brent figure: the ribbon shows it in the same breath.
            self.brent.listeners.append(lambda: self.changed and self.changed())
        self.pages = [Page(figure_id, url) for figure_id, url in PAGES.items()]
        self.pages_at = 0.0             # the four sibling pages are not asked before this moment
        self._asked_pages = False       # did the round now ending ask them?
        self.bodies: list = []          # called with (figure id, Answer) whenever a whole page came

    def address_of(self, figure_id: str) -> tuple[str, tuple[str, ...]] | None:
        """The page a figure's history is read from, and the hosts it may be on."""
        if figure_id == "brent":
            if self.brent is None or not hasattr(self.brent, "url"):
                return None
            return self.brent.url, tuple(self.brent.hosts)
        page = next((page for page in self.pages if page.id == figure_id), None)
        return (page.url, self.hosts) if page is not None else None

    def hand_over(self, take) -> None:
        """Have `take(figure id, Answer)` called with every whole page this
        source (or the news's Brent object) receives."""
        self.bodies.append(take)
        if self.brent is not None and hasattr(self.brent, "bodies"):
            self.brent.bodies.append(lambda answer: take("brent", answer))

    # The store reads `next_at` only through due_at(); it is kept as the pages' own time.

    def _runs_brent(self) -> bool:
        """Is the Brent page this source's to ask at present?"""
        return self.brent is not None and hasattr(self.brent, "url") and not self.news.runs(self.brent)

    def due_at(self) -> float:
        if self._runs_brent():
            return min(self.pages_at, self.brent.next_at)
        return self.pages_at

    def held(self) -> dict[str, Reading]:
        held = dict(self.readings)
        oil = getattr(self.brent, "oil", None)
        if oil:
            # Exactly the figure the News panel shows: the same value, previous value and day.
            held["brent"] = Reading(oil["brent"], oil["date"], oil["previous"],
                                    getattr(self.brent, "previous_date", None) if oil["previous"] is not None
                                    else None)
        return held

    def link_of(self, figure_id: str) -> str | None:
        return BRENT_PAGE if figure_id == "brent" else PAGES.get(figure_id)

    def trouble(self) -> str:
        if self.problem:
            return self.problem
        # The Brent page failing in the News layer's hands is this source's trouble too.
        return getattr(self.brent, "problem", "") if self.brent is not None else ""

    async def fetch(self, fetcher, now: float) -> None:
        self._asked_pages = False
        first: SourceError | None = None
        if self._runs_brent() and self.brent.next_at <= now:
            try:
                await self.brent.fetch(fetcher, now)
            except SourceError as error:
                note_failure(self.brent, error, now)
                if isinstance(error, Busy) or getattr(error, "unreachable", False):
                    raise
                first = error
            else:
                note_answer(self.brent, now)
        if self.pages_at <= now:
            self._asked_pages = True
            today = datetime.fromtimestamp(now, timezone.utc).date()
            for page in self.pages:
                try:
                    await self._read(page, fetcher, today)
                except SourceError as error:
                    if isinstance(error, Busy) or getattr(error, "unreachable", False):
                        raise
                    first = first or SourceError(f"{BY_ID[page.id].short}: {error}")
        if first is not None:
            raise first

    async def _read(self, page: Page, fetcher, today) -> None:
        spec = BY_ID[page.id]
        answer = await fetcher.get(page.url, self.hosts, etag=page.etag, modified=page.modified,
                                   max_bytes=MAX_BYTES, accept="text/html")
        if not answer.changed:
            return                      # the page is as it was: the figure held stands
        for take in list(self.bodies):
            try:
                take(page.id, answer)
            except Exception:
                log.exception("handing the %s page to the history failed", page.id)
        why: list[str] = []
        reading = pick(spec, read_prices(answer.body, spec.low, spec.high), today, why=why)
        if reading is None:
            # A new layout, or a figure that cannot be one: the figure goes
            # missing, and the whole page is asked for again next time.
            self.readings.pop(page.id, None)
            page.etag = page.modified = None
            raise SourceError(why[0].split(": ", 1)[1] if why and "no figure was found" not in why[0]
                              else "the page holds no figure")
        page.etag, page.modified = answer.etag, answer.modified
        self.readings[page.id] = reading

    def succeeded(self, now: float) -> None:
        asked, self._asked_pages = self._asked_pages, False
        if asked:
            note_answer(self, now)
            self.pages_at = self.next_at
        else:
            # Only the Brent page was due: the four others keep their own time,
            # their own count of failures and their own word on what is wrong.
            self.answered = now

    def failed(self, error, now: float) -> float:
        asked, self._asked_pages = self._asked_pages, False
        if not asked and self.pages_at > now:
            # Only the Brent page was asked, and its own object has taken note
            # (fetch()): the four others' back-off is not touched.
            return max(0.0, getattr(self.brent, "next_at", now) - now)
        pause = note_failure(self, error, now)
        self.pages_at = now + pause
        return pause
