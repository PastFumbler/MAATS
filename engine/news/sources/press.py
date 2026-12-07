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

Nineteen more feeds were added on 7 December 2026, each fetched ONCE with
the plain name "MAATS/0.3.3 (desktop tracker)", with its robots file and its
terms read (the quotes and the decisions are in docs/ARCHITECTURE.md, "More
news sources (7 December 2026)"). Every one answered 200 with every link
https on the publisher's own site (one EMSA item with a broken link was
dropped by the host rule, as it should be):

    id                         format  items  size     validators
    press-maib                 Atom    20      12 kB   none
    press-aaib                 Atom    20      11 kB   none
    press-raib                 Atom    20      12 kB   none
    press-emsa                 RSS     10      13 kB   Last-Modified
    press-baird                RSS      3      10 kB   none                   (opt-in)
    press-ports-europe         RSS     10      22 kB   ETag + Last-Modified
    press-lng-prime            RSS     10      22 kB   none
    press-global-trade         RSS     10     142 kB   ETag + Last-Modified   (opt-in)
    press-dc-velocity          RSS     30     110 kB   none                   (opt-in)
    press-land-line            RSS     10      12 kB   ETag + Last-Modified   (opt-in)
    press-cargoforwarder       RSS     10      68 kB   ETag                   (opt-in)
    press-payload-asia         RSS     10      15 kB   Last-Modified          (opt-in)
    press-railway-gazette      RSS     12      97 kB   none                   (opt-in)
    press-railfreight          RSS     10      69 kB   none                   (opt-in)
    press-railwaypro           RSS     30      40 kB   none                   (opt-in)
    press-transport-topics     RSS     20      12 kB   Last-Modified          (opt-in)
    press-logistics-manager    RSS     10      10 kB   none                   (opt-in)
    press-waterways-journal    RSS     10     104 kB   ETag + Last-Modified   (opt-in)
    press-offshore-engineer    RSS     15      12 kB   none                   (opt-in)

Thirteen are marked opt-in and start off like the Panama Canal Authority's:
the seven rail, road, waterways and offshore feeds say personal use in their
terms, and for six (Baird Maritime, Global Trade Magazine, DC Velocity, Land
Line, CargoForwarder Global and Payload Asia) no page granting or refusing
use was found, so they wait for the owner to switch them on in Settings (the
rule "only free sources that allow it"). Payload Asia's robots file asks
"Crawl-delay: 10", the Waterways Journal's 3 and the two ProMedia sites' 1:
every feed is asked at most every 15 minutes, well apart. A city in the
headlines of the AAIB, CargoForwarder Global and Payload Asia means its
airport (AIR below).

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
    # Added 7 December 2026 (the table above): accident investigators, rail,
    # road, inland waterways, offshore and LNG, air cargo and warehousing.
    ("press-maib", "Marine Accident Investigation Branch (GOV.UK)",
     "https://www.gov.uk/government/organisations/marine-accident-investigation-branch.atom",
     ("www.gov.uk",), ("www.gov.uk",),
     "https://www.gov.uk/government/organisations/marine-accident-investigation-branch"),
    ("press-aaib", "Air Accidents Investigation Branch (GOV.UK)",
     "https://www.gov.uk/government/organisations/air-accidents-investigation-branch.atom",
     ("www.gov.uk",), ("www.gov.uk",),
     "https://www.gov.uk/government/organisations/air-accidents-investigation-branch"),
    ("press-raib", "Rail Accident Investigation Branch (GOV.UK)",
     "https://www.gov.uk/government/organisations/rail-accident-investigation-branch.atom",
     ("www.gov.uk",), ("www.gov.uk",),
     "https://www.gov.uk/government/organisations/rail-accident-investigation-branch"),
    ("press-emsa", "European Maritime Safety Agency", "https://www.emsa.europa.eu/newsroom/latest-news.feed?type=rss",
     ("www.emsa.europa.eu",), ("www.emsa.europa.eu",), "https://www.emsa.europa.eu/"),
    ("press-baird", "Baird Maritime", "https://www.bairdmaritime.com/stories.rss",
     ("www.bairdmaritime.com",), ("www.bairdmaritime.com", "bairdmaritime.com"), "https://www.bairdmaritime.com/"),
    ("press-ports-europe", "Ports Europe", "https://www.portseurope.com/feed/",
     ("www.portseurope.com",), ("www.portseurope.com", "portseurope.com"), "https://www.portseurope.com/"),
    ("press-lng-prime", "LNG Prime", "https://lngprime.com/feed/",
     ("lngprime.com",), ("lngprime.com", "www.lngprime.com"), "https://lngprime.com/"),
    ("press-global-trade", "Global Trade Magazine", "https://www.globaltrademag.com/feed/",
     ("www.globaltrademag.com",), ("www.globaltrademag.com", "globaltrademag.com"),
     "https://www.globaltrademag.com/"),
    ("press-dc-velocity", "DC Velocity", "https://www.dcvelocity.com/feeds/feed.rss",
     ("www.dcvelocity.com",), ("www.dcvelocity.com", "dcvelocity.com"), "https://www.dcvelocity.com/"),
    ("press-land-line", "Land Line", "https://landline.media/feed/",
     ("landline.media",), ("landline.media", "www.landline.media"), "https://landline.media/"),
    ("press-cargoforwarder", "CargoForwarder Global", "https://cargoforwarder.eu/feed/",
     ("cargoforwarder.eu",), ("cargoforwarder.eu", "www.cargoforwarder.eu"), "https://cargoforwarder.eu/"),
    ("press-payload-asia", "Payload Asia", "https://payloadasia.com/feed/",
     ("payloadasia.com",), ("payloadasia.com", "www.payloadasia.com"), "https://payloadasia.com/"),
    ("press-railway-gazette", "Railway Gazette International", "https://www.railwaygazette.com/feed/",
     ("www.railwaygazette.com",), ("www.railwaygazette.com", "railwaygazette.com"),
     "https://www.railwaygazette.com/"),
    ("press-railfreight", "RailFreight.com", "https://www.railfreight.com/feed/",
     ("www.railfreight.com",), ("www.railfreight.com", "railfreight.com"), "https://www.railfreight.com/"),
    ("press-railwaypro", "RailwayPRO", "https://www.railwaypro.com/wp/feed/",
     ("www.railwaypro.com",), ("www.railwaypro.com", "railwaypro.com"), "https://www.railwaypro.com/"),
    ("press-transport-topics", "Transport Topics", "https://www.ttnews.com/rss.xml",
     ("www.ttnews.com",), ("www.ttnews.com", "ttnews.com"), "https://www.ttnews.com/"),
    ("press-logistics-manager", "Logistics Manager", "https://www.logisticsmanager.com/feed/",
     ("www.logisticsmanager.com",), ("www.logisticsmanager.com", "logisticsmanager.com"),
     "https://www.logisticsmanager.com/"),
    ("press-waterways-journal", "The Waterways Journal", "https://www.waterwaysjournal.net/feed/",
     ("www.waterwaysjournal.net",), ("www.waterwaysjournal.net", "waterwaysjournal.net"),
     "https://www.waterwaysjournal.net/"),
    ("press-offshore-engineer", "Offshore Engineer", "https://www.oedigital.com/news/latest?format=feed",
     ("www.oedigital.com",), ("www.oedigital.com", "oedigital.com"), "https://www.oedigital.com/"),
)

# The feeds asked less often than every 15 minutes: id -> seconds.
PERIODS = {"press-pancanal": 3600.0}
# The feeds that start off: a NEW source whose terms allow personal use only, or (7 December 2026) that
# has no terms page granting or refusing use.
OPT_IN = ("press-pancanal", "press-railway-gazette", "press-railfreight", "press-railwaypro",
          "press-transport-topics", "press-logistics-manager", "press-waterways-journal", "press-offshore-engineer",
          "press-baird", "press-global-trade", "press-dc-velocity", "press-land-line", "press-cargoforwarder",
          "press-payload-asia")

AIR = ("press-air-cargo-news", "press-stat-times", "press-aaib", "press-cargoforwarder", "press-payload-asia")

# What a source's licence asks to be said with its credit (GOV.UK's Open Government Licence).
OGL = " Contains public sector information licensed under the Open Government Licence v3.0."
CREDIT_MORE = {"press-maib": OGL, "press-aaib": OGL, "press-raib": OGL}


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
        self.credit_detail = (f"Headlines from {name}. Planeteer - MAATS shows the headline and links to the article."
                              + CREDIT_MORE.get(source_id, ""))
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
