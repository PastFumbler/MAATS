"""US Energy Information Administration, "Today in Energy": about one short
official article per working day; the ones about oil, fuel and their
shipping are taken.

    GET https://www.eia.gov/rss/todayinenergy.xml
    -> RSS 2.0: <item><title>..</title><link>https://www.eia.gov/todayinenergy/detail.php?id=..</link>
                <pubDate>Tue, 1 Dec 2026  09:00:00 EST</pubDate><description>one paragraph</description></item>

Asked once on 2 December 2026 with the plain name: 200, text/xml, 8.7 kB in
0.8 s, 13 items, each with a title, an https link on www.eia.gov, a date and
a one-paragraph description; an ETag and Last-Modified are given. No item
has a position, so these are never on the map.

This is the one feed whose own text MAATS shows: "U.S. government
publications are in the public domain and are not subject to copyright
protection. You may use and/or distribute any of our data, files, databases,
reports, graphs, charts, and other information products" (eia.gov,
copyrights and reuse; news.md), with an acknowledgment and the date asked
for. Pictures on EIA's pages may belong to others; none is ever loaded.

An article is taken when its title or its paragraph speaks of oil, fuel or
their movement (the words below); the rest (electricity, coal, solar) is not
about cargo. It stays for 7 days.
"""

import re
from datetime import datetime, timezone

from ..base import NewsSource
from ..feeds import read_feed, same_link
from ..model import ALERT_DAYS, NewsItem
from ..topics import tags_of

URL = "https://www.eia.gov/rss/todayinenergy.xml"
ABOUT_CARGO = re.compile(
    r"\b(crude|oil|petroleum|gasoline|diesel|jet fuel|fuels?|lng|lpg|propane|tankers?|refiner\w+|"
    r"exports?|imports?|pipelines?|strait|canal|maritime|shipping|shipments?|bunker\w*|barrels?|"
    r"brent|opec\+?|ports?)\b", re.IGNORECASE)


class Eia(NewsSource):
    id, label = "eia", "EIA Today in Energy"
    kind = "alert"
    credit, link = "U.S. EIA", "https://www.eia.gov/todayinenergy/"
    credit_detail = "Oil and fuel articles: U.S. Energy Information Administration (public domain)."
    hosts = ("www.eia.gov",)
    link_hosts = ("www.eia.gov",)
    period = 6 * 3600.0
    url = URL

    def __init__(self):
        super().__init__()
        self._etag: str | None = None
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   max_bytes=512 * 1024, accept="application/rss+xml, text/xml")
        if not answer.changed:
            return None
        items = self.read(answer.body, now)
        self._etag, self._modified = answer.etag, answer.modified
        return items

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        items: dict[str, NewsItem] = {}
        for entry in read_feed(body, with_text=True):
            published = min(entry.published, now) if entry.published is not None else now
            if published < now - ALERT_DAYS * 86400.0:
                continue
            if not ABOUT_CARGO.search(f"{entry.title} {entry.text or ''}"):
                continue
            address = self.usable(entry.link)
            day = datetime.fromtimestamp(published, timezone.utc)
            tags = [tag for tag in tags_of(entry.title) if tag != "other"]
            item = NewsItem(
                kind="alert", source_id=self.id, source="U.S. EIA",
                key=same_link(address) if address else entry.title, title=entry.title,
                published=published, tags=["oil", *tags], severity=0, link=address,
                text=entry.text or None,
                credit=f"Source: U.S. Energy Information Administration ({day.day} {day:%b %Y}).",
                credit_link=self.link, leaves=published + ALERT_DAYS * 86400.0)
            items.setdefault(item.id, item)
        return list(items.values())
