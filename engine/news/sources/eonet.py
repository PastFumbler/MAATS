"""NASA EONET in the News: the wildfires, storms, volcanoes and floods going
on now, read for the whole world, so that the Area button finds them where
they are.

The Hazards layer already reads EONET (engine/hazards/eonet.py): this source
reads with the same reader, so there is one way of reading EONET, but asks
one address of its own, NEWS_URL: the open events of the four kinds the News
shows, of the last NEWS_DAYS days, at most MAX_ITEMS of them (no ice, which
the News never shows). NEVER the user's view: the address is fixed, no box is
ever sent. Asked once an hour (24 a day); with the Hazards layer on too, EONET
is asked at most five times an hour (its own header allows 60).

What the News list gets: one item per event whose newest point is at most
NEWS_DAYS old, at that point, severity 0 always (no circle and no banner in
News: the Hazards layer draws these and alerts for strong storms; the Area
button still finds them by their position). Prescribed burns are left out (the
reader does), and so are icebergs: an iceberg takes the time of its newest
point, so the dozen icebergs would jump to the top of the list each time the
ice service moves them (the Hazards layer still draws them). A point far from
the region its title names is left out (engine/news/placecheck.py).

EONET states no terms of use (its documentation, read 6 and 9 December 2026);
each event names its own sources, which the item's text and credit repeat.
"""

import asyncio

from ..base import NewsSource
from ..model import NewsItem
from ..placecheck import PlaceCheck

NEWS_DAYS = 30
MAX_ITEMS = 200
NEWS_URL = ("https://eonet.gsfc.nasa.gov/api/v3/events?status=open"
            "&category=severeStorms,volcanoes,floods,wildfires&days=30&limit=200")
MAX_BYTES = 4 * 1024 * 1024
DAY = 86400.0
SYMBOLS = {"wildfire": "wildfire", "storm": "storm", "volcano": "volcano", "flood": "flood"}
CREDIT_DETAIL = ("Natural events in the News list: NASA's Earth Observatory Natural Event Tracker (EONET), read "
                 "for the whole world. A point far from the place its title names is left out. Planeteer - MAATS "
                 "is not endorsed by NASA.")
POSITION_LINE = "Position as NASA EONET gives it."


def _reader():
    """engine/hazards/eonet.py, imported when first needed: the hazards package imports the news package
    (through the races) as it loads."""
    from ...hazards import eonet
    return eonet


class Eonet(NewsSource):
    id, label = "eonet", "NASA natural events (EONET)"
    kind = "alert"
    credit, link = "NASA EONET", "https://eonet.gsfc.nasa.gov/"
    credit_detail = CREDIT_DETAIL
    hosts = ("eonet.gsfc.nasa.gov",)
    period = 3600.0

    def __init__(self, places=None):
        super().__init__()
        self.check = PlaceCheck(places)
        self.url = NEWS_URL                         # fixed: never the user's view (a test puts its stand-in's)
        self._held: list[dict] = []                 # the last answer's records that passed the check

    @property
    def link_hosts(self) -> tuple[str, ...]:
        return _reader().LINK_HOSTS

    async def fetch(self, fetcher, now: float) -> list[NewsItem]:
        """One answer; a failed or unreadable one raises (SourceError, or Busy when asked to slow down) and
        the last records stay held."""
        answer = await fetcher.get(self.url, self.hosts, accept="application/json", max_bytes=MAX_BYTES)
        if answer.changed:
            # (The reader ignores the Content-Type: EONET answered "application/rss+xml" with JSON.)
            self._held = await asyncio.to_thread(self._read, answer.body, now)
        return self.items(now)

    def _read(self, body: bytes, now: float) -> list[dict]:
        records = [record for record in _reader().read(body, self.id, now).values() if record["kind"] in SYMBOLS]
        return self.check.keep(records)[0]

    def items(self, now: float) -> list[NewsItem]:
        found: dict[str, NewsItem] = {}
        for record in self._held:
            item = self._item(record, now)
            if item is not None:
                found[item.id] = item
        return sorted(found.values(), key=lambda item: (-item.published, item.id))[:MAX_ITEMS]

    def _item(self, record: dict, now: float) -> NewsItem | None:
        if record.get("kind") not in SYMBOLS or now - record["time"] > NEWS_DAYS * DAY:
            return None
        title = record["title"]
        published = min(record["time"], now)
        place = title.split(",", 1)[1].strip() if "," in title else None
        lines = [f"{label}: {str(value).rstrip('.')}." for label, value in record.get("facts") or ()]
        lines.append(POSITION_LINE)
        link = record.get("link")
        return NewsItem(
            kind="alert", source_id=self.id, source="NASA EONET", key=record["id"].rsplit(":", 1)[-1],
            title=title, published=published, tags=["weather"], severity=0,
            lat=record["lat"], lon=record["lon"], place=place or None, located="source",
            link=self.usable(link) if link else None, text="\n".join(lines),
            credit=f"{record.get('credit') or 'NASA EONET'}. Planeteer - MAATS is not endorsed by NASA.",
            credit_link="https://eonet.gsfc.nasa.gov/", leaves=published + NEWS_DAYS * DAY,
            symbol=SYMBOLS[record["kind"]])
