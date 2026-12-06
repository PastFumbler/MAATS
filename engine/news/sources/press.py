"""Press headlines: the trade publishers' own RSS and Atom feeds.

For a press story MAATS keeps and shows ONLY the headline as published, the
publisher's name, the time, and (inside the engine) the article's address,
which the engine opens in the PC's browser when asked. Never the article's
text, never an excerpt, never a summary, never a picture: read_feed() does
not even look at those parts of a feed, so none of it can reach the window.
Each publisher's own terms were read before it was added.

Each feed is asked at most every 15 minutes, with If-None-Match /
If-Modified-Since when the feed gave an ETag or Last-Modified, so that most
rounds cost a few hundred bytes.

The feeds, as each answered ONE request with the plain name "MAATS/0.1
(desktop tracker)" on 2 December 2026 (every one: 200, no item with a
position, every link https on the publisher's own site):

    id                         format  items  size     validators
    press-gcaptain             RSS     12      12 kB   ETag + Last-Modified
    press-splash247            RSS     10      19 kB   ETag + Last-Modified
    press-maritime-executive   Atom    77      66 kB   Last-Modified
    press-marinelink           RSS     10       8 kB   Last-Modified
    press-seatrade             RSS     50      77 kB   Last-Modified
    press-joc                  RSS     40      32 kB   none
    press-container-news       RSS     10      80 kB   ETag + Last-Modified
    press-marine-insight       RSS     15     101 kB   Last-Modified
    press-air-cargo-news       RSS     10      40 kB   none
    press-stat-times           RSS     50     226 kB   Last-Modified
    press-oilprice             RSS     15      16 kB   none
    press-loadstar             RSS     10      21 kB   ETag + Last-Modified
    press-pancanal             RSS     12      72 kB   ETag + Last-Modified   (4 December 2026)

The Panama Canal Authority's news feed (added 4 December 2026) answered 200,
RSS 2.0, 12 items (16 kB compressed), every link https on pancanal.com with
utm_ parts (same_link drops them). Its terms (pancanal.com/en/terms-of-use/,
read 4 December 2026): "copying, distribution, transmission, reproduction or
publication for commercial or lucrative purposes is prohibited". Personal use
only, so it is OPT-IN (OPT_IN below): off until the user switches it on
(`news_on`). It publishes two to four items a month and its robots file asks
"Crawl-delay: 10", so it is asked at most once an hour (PERIODS below), never
within two seconds of any other news request. Its Advisories to Shipping are
PDF files with no feed: not read.

JOC, MarineLink, Seatrade, STAT Times and OilPrice.com also say personal use
in their terms; they stay ON by default, as they were (the owner chose so on
4 December 2026). Only a NEW personal-use source starts off.

Two addresses had moved since the research and are written here as they are
now: JOC's feed is at /rssfeed (/rss.xml answers 308 to it) and its articles
are on joc.com without "www"; STAT Times' feed is at /rss (/feed answers 301
to it). JOC also sends a header longer than aiohttp usually accepts (see
fetch.py).

The Loadstar's licensing page was read again on 2 December 2026: "You may use
our RSS feeds to create links back to our website. This does not permit
copying or republishing of full articles." Its ban on automated use is about
"training, developing or operating artificial intelligence systems ...
scraping, text and data mining, or ingestion into large language models".
A headline with a link back is what it allows, so it stays, link only.

Left out on their terms (news.md): Air Cargo Week, FreightWaves, Hellenic
Shipping News, Supply Chain Dive, WorldCargo News, and every general
publisher; GDELT, Google News and Bing News for good.
"""

from ..base import NewsSource
from ..feeds import read_feed, same_link
from ..model import PRESS_DAYS, NewsItem
from ..places import place_of
from ..topics import press_severity, tags_of
from .portwatch import CHOKEPOINTS

# A headline that names a chokepoint PortWatch counts is put where the count
# is, so that there is one Strait of Hormuz on the map and not two.
COUNTED_AT = {name: (lat, lon) for name, lat, lon in CHOKEPOINTS.values()}

PERIOD = 15 * 60.0
MAX_BYTES = 2 * 1024 * 1024

# (id, the publisher's name, the feed, the hosts asked, the hosts its articles are on, its home page)
# The two air-cargo publishers are named in AIR below: a city in their
# headlines means its airport, so only airports are placed for them.
FEEDS = (
    ("press-gcaptain", "gCaptain", "https://gcaptain.com/feed/",
     ("gcaptain.com",), ("gcaptain.com", "www.gcaptain.com"), "https://gcaptain.com/"),
    ("press-splash247", "Splash247", "https://splash247.com/feed/",
     ("splash247.com",), ("splash247.com", "www.splash247.com"), "https://splash247.com/"),
    ("press-maritime-executive", "The Maritime Executive", "https://maritime-executive.com/articles.rss",
     ("maritime-executive.com",), ("maritime-executive.com", "www.maritime-executive.com"),
     "https://maritime-executive.com/"),
    ("press-marinelink", "MarineLink", "https://www.marinelink.com/news/rss",
     ("www.marinelink.com",), ("www.marinelink.com", "marinelink.com"), "https://www.marinelink.com/"),
    ("press-seatrade", "Seatrade Maritime", "https://www.seatrade-maritime.com/rss.xml",
     ("www.seatrade-maritime.com",), ("www.seatrade-maritime.com", "seatrade-maritime.com"),
     "https://www.seatrade-maritime.com/"),
    ("press-joc", "Journal of Commerce", "https://www.joc.com/rssfeed",
     ("www.joc.com", "joc.com"), ("joc.com", "www.joc.com"), "https://www.joc.com/"),
    ("press-container-news", "Container News", "https://container-news.com/feed/",
     ("container-news.com",), ("container-news.com", "www.container-news.com"),
     "https://container-news.com/"),
    ("press-marine-insight", "Marine Insight", "https://www.marineinsight.com/feed/",
     ("www.marineinsight.com",), ("www.marineinsight.com", "marineinsight.com"),
     "https://www.marineinsight.com/"),
    ("press-air-cargo-news", "Air Cargo News", "https://www.aircargonews.net/feed/",
     ("www.aircargonews.net",), ("www.aircargonews.net", "aircargonews.net"),
     "https://www.aircargonews.net/"),
    ("press-stat-times", "STAT Times", "https://www.stattimes.com/rss",
     ("www.stattimes.com",), ("www.stattimes.com", "stattimes.com"), "https://www.stattimes.com/"),
    ("press-oilprice", "OilPrice.com", "https://oilprice.com/rss/main",
     ("oilprice.com",), ("oilprice.com", "www.oilprice.com"), "https://oilprice.com/"),
    ("press-loadstar", "The Loadstar", "https://theloadstar.com/feed/",
     ("theloadstar.com",), ("theloadstar.com", "www.theloadstar.com"), "https://theloadstar.com/"),
    ("press-pancanal", "Panama Canal Authority", "https://pancanal.com/en/feed/",
     ("pancanal.com",), ("pancanal.com", "www.pancanal.com"), "https://pancanal.com/"),
)

# The feeds asked less often than every 15 minutes: id -> seconds.
PERIODS = {"press-pancanal": 3600.0}
# The feeds that start off: a NEW source whose terms allow personal use only.
OPT_IN = ("press-pancanal",)

AIR = ("press-air-cargo-news", "press-stat-times")


class PressFeed(NewsSource):
    kind = "press"
    keeps = "add"
    period = PERIOD

    def __init__(self, source_id: str, name: str, url: str, hosts, link_hosts, home: str,
                 period: float = PERIOD, opt_in: bool = False):
        super().__init__()
        self.period = max(PERIOD, float(period))     # never more often than every 15 minutes
        self.opt_in = bool(opt_in)
        self.air = source_id in AIR
        self.id, self.label, self.url = source_id, name, url
        self.hosts, self.link_hosts = tuple(hosts), tuple(link_hosts)
        self.credit, self.link = name, home
        self.credit_detail = f"Headlines from {name}. Planeteer - MAATS shows the headline and links to the article."
        self._etag: str | None = None
        self._modified: str | None = None

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   max_bytes=MAX_BYTES,
                                   accept="application/rss+xml, application/atom+xml, application/xml, text/xml")
        if not answer.changed:
            return None
        items = self.read(answer.body, now)
        # Only once the answer was readable: a broken one is asked for whole again.
        self._etag, self._modified = answer.etag, answer.modified
        return items

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        """The feed's stories of the last week: headline, link, time. Nothing else."""
        items: dict[str, NewsItem] = {}
        for entry in read_feed(body):            # with_text=False: the text is never read
            address = self.usable(entry.link)
            if address is None:
                continue                         # no https link on the publisher's own site: not kept
            published = min(entry.published, now) if entry.published is not None else now
            if published < now - PRESS_DAYS * 86400.0:
                continue
            tags = tags_of(entry.title)
            place = place_of(entry.title)
            if place is not None and place.kind != "airport" and (
                    self.air or ("air" in tags and not {"port", "chokepoint"}.intersection(tags))):
                place = None                     # an air-cargo story: the city's seaport is the wrong spot
            spot = COUNTED_AT.get(place.name, (place.lat, place.lon)) if place else (None, None)
            item = NewsItem(
                kind="press", source_id=self.id, source=self.label, key=same_link(address),
                title=entry.title, published=published, tags=tags,
                severity=press_severity(tags, entry.title), lat=spot[0], lon=spot[1],
                place=place.name if place else None, located="headline" if place else None,
                link=address, credit=self.label, credit_link=self.link,
                leaves=published + PRESS_DAYS * 86400.0)
            items.setdefault(item.id, item)
        return list(items.values())


def press_feeds() -> list[PressFeed]:
    return [PressFeed(*feed, period=PERIODS.get(feed[0], PERIOD), opt_in=feed[0] in OPT_IN) for feed in FEEDS]
