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
    press-baird                RSS      3      10 kB   none
    press-ports-europe         RSS     10      22 kB   ETag + Last-Modified
    press-lng-prime            RSS     10      22 kB   none
    press-global-trade         RSS     10     142 kB   ETag + Last-Modified
    press-dc-velocity          RSS     30     110 kB   none
    press-land-line            RSS     10      12 kB   ETag + Last-Modified
    press-cargoforwarder       RSS     10      68 kB   ETag
    press-payload-asia         RSS     10      15 kB   Last-Modified
    press-railway-gazette      RSS     12      97 kB   none                   (opt-in)
    press-railfreight          RSS     10      69 kB   none                   (opt-in)
    press-railwaypro           RSS     30      40 kB   none                   (opt-in)
    press-transport-topics     RSS     20      12 kB   Last-Modified          (opt-in)
    press-logistics-manager    RSS     10      10 kB   none                   (opt-in)
    press-waterways-journal    RSS     10     104 kB   ETag + Last-Modified   (opt-in)
    press-offshore-engineer    RSS     15      12 kB   none                   (opt-in)

Seven are marked opt-in and start off like the Panama Canal Authority's:
the rail, road, waterways and offshore feeds say personal use in their
terms. For six (Baird Maritime, Global Trade Magazine, DC Velocity, Land
Line, CargoForwarder Global and Payload Asia) no page granting or refusing
use was found; the owner chose on 7 December 2026 to start them on, like
gCaptain, Splash247, The Maritime Executive and Air Cargo News, which have
no terms page either and have been on since 2 December 2026. Payload
Asia's robots file asks "Crawl-delay: 10", the Waterways Journal's 3 and the
two ProMedia sites' 1: every feed is asked at most every 15 minutes, well
apart. A city in the headlines of the AAIB, CargoForwarder Global and Payload Asia means its
airport (AIR below).

Left out on their terms (news.md): Air Cargo Week, FreightWaves, Hellenic
Shipping News, Supply Chain Dive, WorldCargo News; GDELT, Google News and
Bing News for good.

US trucking (round s15h, 23 December 2026; docs/ARCHITECTURE.md, "US trucking
news"). Land Line (TRUCKING below) is also gathered in the News tab's own US
trucking part, with the official FMCSA rules (fmcsa.py) and the weekly US
diesel price (diesel.py). Its headlines are placed by the US matcher
(places.us_place_of: US freight cities as well as the world list) and never
raise the alert banner (severity at most 1, like the regional news; a ship
sinking still does). Transport Topics stays where it was, in the trade press
and off at first: its robots file names and blocks two AI crawlers, and its
publisher's terms ask permission for "republishing, displaying ... or
transmitting" its content, so whether it stays at all is the owner's choice
(docs/KNOWN-ISSUES.md). Its dates have a two-digit year and a zone name ("Tue,
22 Dec 26 16:55:54 EST"); read_feed reads them as 2026.

Checked for the US trucking part and left out on their terms: FleetOwner
and the other Endeavor titles (Bulk Transporter, Trailer/Body Builders,
American Trucker: automated collection banned), Trucking Info (displaying or
transmitting banned), Trucking Dive (automatic programs banned), CDLLife
(automated means banned), The Trucker (turns a plain request away),
FreightWaves (already out); FMCSA's own site, transportation.gov and
GovDelivery (they turn programs away or need a session). Overdrive and CCJ
(Randall-Reilly): terms unreadable (403 to a plain request), undecided; not
added.

Twenty-seven more feeds were added on 10 December 2026, so that the Area
button finds more of the world (docs/ARCHITECTURE.md, "More news sources
(10 December 2026)"): a coast guard, an air safety agency, ports and
regional and local news from Latin America, Africa, the Middle East, Asia,
the Pacific and Europe. Each answered ONE request with the plain name
"MAATS-dev-build (desktop tracker)" after its robots file was read (no robots
file blocks ClaudeBot, anthropic-ai or Claude-Web, none forbids the feed; the
Maritime and Port Authority of Singapore has no robots file):

    id                         format  items  size     validators
    press-mca                  Atom    20      13 kB   ETag
    press-easa-news            RSS     50      35 kB   ETag + Last-Modified
    press-ships-and-ports      RSS     10      44 kB   ETag + Last-Modified
    press-freight-news         RSS     10      11 kB   none
    press-maritime-gateway     RSS     10      55 kB   ETag + Last-Modified
    press-mpa                  RSS     50      81 kB   none                   (opt-in)
    press-manifold-times       RSS     10      48 kB   ETag + Last-Modified   (opt-in)
    press-logupdate-africa     RSS     50     178 kB   Last-Modified          (opt-in)
    press-mercopress           RSS     10      16 kB   none
    press-mexico-news-daily    RSS     10      23 kB   ETag + Last-Modified
    press-tico-times           RSS     10      11 kB   Last-Modified
    press-batimes              RSS    100     216 kB   ETag
    press-agencia-brasil       RSS     10      77 kB   ETag + Last-Modified   (Portuguese)
    press-premium-times        RSS     15      45 kB   ETag + Last-Modified
    press-africanews           RSS     50      49 kB   Last-Modified          (opt-in; http links)
    press-egypt-independent    RSS     10      98 kB   ETag + Last-Modified   (opt-in)
    press-aa                   RSS     30      19 kB   none                   (opt-in)
    press-middle-east-eye      RSS     20     158 kB   ETag + Last-Modified   (opt-in)
    press-ukrinform            RSS     30      26 kB   none
    press-err                  RSS     50      37 kB   none
    press-notes-from-poland    RSS     12     146 kB   ETag + Last-Modified
    press-iceland-review       RSS      9      42 kB   Last-Modified
    press-vnexpress            RSS     60      60 kB   none
    press-bangkok-post         RSS     10       6 kB   ETag + Last-Modified   (opt-in)
    press-antara               RSS     50      35 kB   ETag + Last-Modified   (opt-in; ISO-8859-1)
    press-economynext          RSS     20      62 kB   ETag + Last-Modified   (opt-in)
    press-post-courier         RSS     10      57 kB   ETag + Last-Modified

The regional and local feeds (GENERAL below) are general news: their
headlines never raise the alert banner (a ship sinking still does), or war
and crime news would flash it all day. A few feeds have a rule of their own
(SKIP below): the Bangkok Post's international news and agency stories, which
its terms do not let others republish; Agência Brasil's stories from partner
agencies; Premium Times' paid "Press Release" items. For those three only the
by-line is read, to decide, and is never kept. Africanews writes its links
with plain http on its own site: they are read as https on the same host
(HTTPS_LINKS). Left out: CNA (its terms forbid robots), Panama America (its
feed holds only opinion columns), Asharq Al-Awsat (300 items a read), and the
Indian government's PIB (its English feed turns into the Hindi one).
"""

import re
import unicodedata
from urllib.parse import urlsplit

from ..base import NewsSource
from ..feeds import read_feed, same_link
from ..model import PRESS_DAYS, NewsItem
from ..places import place_of, us_place_of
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
    # Added 10 December 2026 (the table above): a coast guard, an air safety agency, ports ...
    ("press-mca", "HM Coastguard (Maritime and Coastguard Agency, GOV.UK)",
     "https://www.gov.uk/search/news-and-communications.atom?organisations%5B%5D=maritime-and-coastguard-agency",
     ("www.gov.uk",), ("www.gov.uk",),
     "https://www.gov.uk/government/organisations/maritime-and-coastguard-agency"),
    ("press-easa-news", "EASA news (European Union Aviation Safety Agency)",
     "https://www.easa.europa.eu/en/newsroom-and-events/news/feed.xml",
     ("www.easa.europa.eu",), ("www.easa.europa.eu",), "https://www.easa.europa.eu/en/newsroom-and-events/news"),
    ("press-ships-and-ports", "Ships & Ports", "https://shipsandports.com.ng/feed/",
     ("shipsandports.com.ng",), ("shipsandports.com.ng", "www.shipsandports.com.ng"), "https://shipsandports.com.ng/"),
    ("press-freight-news", "Freight News", "https://freightnews.co.za/functions/rssFeed",
     ("freightnews.co.za",), ("freightnews.co.za", "www.freightnews.co.za"), "https://freightnews.co.za/"),
    ("press-maritime-gateway", "Maritime Gateway", "https://www.maritimegateway.com/feed/",
     ("www.maritimegateway.com",), ("www.maritimegateway.com", "maritimegateway.com"),
     "https://www.maritimegateway.com/"),
    ("press-mpa", "Maritime and Port Authority of Singapore", "https://www.mpa.gov.sg/feeds/media-releases",
     ("www.mpa.gov.sg",), ("www.mpa.gov.sg", "mpa.gov.sg"), "https://www.mpa.gov.sg/"),
    ("press-manifold-times", "Manifold Times", "https://www.manifoldtimes.com/feed/",
     ("www.manifoldtimes.com",), ("www.manifoldtimes.com", "manifoldtimes.com"), "https://www.manifoldtimes.com/"),
    ("press-logupdate-africa", "Logistics Update Africa", "https://www.logupdateafrica.com/rss",
     ("www.logupdateafrica.com",), ("www.logupdateafrica.com", "logupdateafrica.com"),
     "https://www.logupdateafrica.com/"),
    # ... and regional and local news (GENERAL below).
    ("press-mercopress", "MercoPress", "https://en.mercopress.com/rss/",
     ("en.mercopress.com",), ("en.mercopress.com",), "https://en.mercopress.com/"),
    ("press-mexico-news-daily", "Mexico News Daily", "https://mexiconewsdaily.com/feed/",
     ("mexiconewsdaily.com",), ("mexiconewsdaily.com", "www.mexiconewsdaily.com"), "https://mexiconewsdaily.com/"),
    ("press-tico-times", "The Tico Times", "https://ticotimes.net/feed",
     ("ticotimes.net",), ("ticotimes.net", "www.ticotimes.net"), "https://ticotimes.net/"),
    ("press-batimes", "Buenos Aires Times", "https://www.batimes.com.ar/feed",
     ("www.batimes.com.ar",), ("www.batimes.com.ar", "batimes.com.ar"), "https://www.batimes.com.ar/"),
    ("press-agencia-brasil", "Agência Brasil", "https://agenciabrasil.ebc.com.br/rss/ultimasnoticias/feed.xml",
     ("agenciabrasil.ebc.com.br",), ("agenciabrasil.ebc.com.br",), "https://agenciabrasil.ebc.com.br/"),
    ("press-premium-times", "Premium Times", "https://www.premiumtimesng.com/feed",
     ("www.premiumtimesng.com",), ("www.premiumtimesng.com", "premiumtimesng.com"), "https://www.premiumtimesng.com/"),
    ("press-africanews", "Africanews", "https://www.africanews.com/feed/rss",
     ("www.africanews.com",), ("www.africanews.com", "africanews.com"), "https://www.africanews.com/"),
    ("press-egypt-independent", "Egypt Independent", "https://www.egyptindependent.com/feed/",
     ("www.egyptindependent.com",), ("www.egyptindependent.com", "egyptindependent.com"),
     "https://www.egyptindependent.com/"),
    ("press-aa", "Anadolu Agency", "https://www.aa.com.tr/en/rss/default?cat=guncel",
     ("www.aa.com.tr",), ("www.aa.com.tr", "aa.com.tr"), "https://www.aa.com.tr/"),
    ("press-middle-east-eye", "Middle East Eye", "https://www.middleeasteye.net/rss",
     ("www.middleeasteye.net",), ("www.middleeasteye.net", "middleeasteye.net"), "https://www.middleeasteye.net/"),
    ("press-ukrinform", "Ukrinform", "https://www.ukrinform.net/rss/block-lastnews",
     ("www.ukrinform.net",), ("www.ukrinform.net", "ukrinform.net"), "https://www.ukrinform.net/"),
    ("press-err", "ERR News", "https://news.err.ee/rss",
     ("news.err.ee",), ("news.err.ee",), "https://news.err.ee/"),
    ("press-notes-from-poland", "Notes from Poland", "https://notesfrompoland.com/feed/",
     ("notesfrompoland.com",), ("notesfrompoland.com", "www.notesfrompoland.com"), "https://notesfrompoland.com/"),
    ("press-iceland-review", "Iceland Review", "https://www.icelandreview.com/feed/",
     ("www.icelandreview.com",), ("www.icelandreview.com", "icelandreview.com"), "https://www.icelandreview.com/"),
    ("press-vnexpress", "VnExpress International", "https://e.vnexpress.net/rss/news.rss",
     ("e.vnexpress.net",), ("e.vnexpress.net",), "https://e.vnexpress.net/"),
    ("press-bangkok-post", "Bangkok Post", "https://www.bangkokpost.com/rss/data/topstories.xml",
     ("www.bangkokpost.com",), ("www.bangkokpost.com", "bangkokpost.com"), "https://www.bangkokpost.com/"),
    ("press-antara", "ANTARA News", "https://en.antaranews.com/rss/news.xml",
     ("en.antaranews.com",), ("en.antaranews.com",), "https://en.antaranews.com/"),
    ("press-economynext", "EconomyNext", "https://economynext.com/feed/",
     ("economynext.com",), ("economynext.com", "www.economynext.com"), "https://economynext.com/"),
    ("press-post-courier", "Post-Courier", "https://www.postcourier.com.pg/feed/",
     ("www.postcourier.com.pg",), ("www.postcourier.com.pg", "postcourier.com.pg"), "https://www.postcourier.com.pg/"),
)

# The feeds asked less often than every 15 minutes: id -> seconds. A feed that publishes a few items a
# day, asks for a crawl-delay, or is heavy for what it brings is asked every 30 or 60 minutes.
PERIODS = {
    "press-pancanal": 3600.0,
    "press-mca": 3600.0, "press-easa-news": 3600.0, "press-ships-and-ports": 3600.0, "press-freight-news": 1800.0,
    "press-maritime-gateway": 1800.0, "press-mpa": 3600.0, "press-manifold-times": 1800.0,
    "press-logupdate-africa": 3600.0, "press-mercopress": 3600.0, "press-mexico-news-daily": 1800.0,
    "press-tico-times": 1800.0, "press-batimes": 3600.0, "press-agencia-brasil": 3600.0,
    "press-africanews": 1800.0, "press-egypt-independent": 1800.0, "press-aa": 1800.0,
    "press-middle-east-eye": 1800.0, "press-ukrinform": 1800.0, "press-err": 3600.0,
    "press-notes-from-poland": 3600.0, "press-iceland-review": 1800.0, "press-vnexpress": 3600.0,
    "press-bangkok-post": 1800.0, "press-antara": 1800.0, "press-economynext": 1800.0,
    "press-post-courier": 1800.0,
}
# The feeds that start off: a NEW source whose terms allow personal use only (or could not be read, or
# whose owner sells its news and has no terms to read). A feed with no terms page starts on (the owner's
# choice, 7 December 2026).
OPT_IN = ("press-pancanal", "press-railway-gazette", "press-railfreight", "press-railwaypro",
          "press-transport-topics", "press-logistics-manager", "press-waterways-journal", "press-offshore-engineer",
          # 10 December 2026
          "press-mpa", "press-manifold-times", "press-logupdate-africa", "press-africanews",
          "press-egypt-independent", "press-aa", "press-middle-east-eye", "press-bangkok-post", "press-antara",
          "press-economynext")

AIR = ("press-air-cargo-news", "press-stat-times", "press-aaib", "press-cargoforwarder", "press-payload-asia",
       "press-easa-news")

# Regional and local news (the Settings group "Regional and local news"): general news, whose
# headlines never raise the alert banner (only a ship sinking does).
GENERAL = ("press-mercopress", "press-mexico-news-daily", "press-tico-times", "press-batimes",
           "press-agencia-brasil", "press-premium-times", "press-africanews", "press-egypt-independent",
           "press-aa", "press-middle-east-eye", "press-ukrinform", "press-err",
           "press-notes-from-poland", "press-iceland-review", "press-vnexpress", "press-bangkok-post",
           "press-antara", "press-economynext", "press-post-courier")

# US trucking (the Settings group "US trucking", and the News tab's US trucking part): placed by the US
# matcher (US freight cities as well as the world list); headlines never raise the alert banner (only a ship
# sinking does). The official FMCSA rules and the US diesel price join them in sources.TRUCKING_IDS.
TRUCKING = ("press-land-line",)

# The feeds whose links are written with plain http on their own site: read as https on the same host.
HTTPS_LINKS = ("press-africanews",)

# The official publishers among these feeds whose notices may get a TL;DR (the page is read when the user
# opens one: engine/news/tldr). The same six ids as engine/news/tldr/allow.py's OFFICIAL_PRESS, which is
# the one authority (a test checks they agree); written out here because the news package loads these
# sources while it is itself loading. Their credit says so, before the licence's words.
TLDR_FEEDS = frozenset(("press-mca", "press-maib", "press-aaib", "press-raib", "press-emsa", "press-easa-news"))
TLDR_WORDS = "When you open one of its notices, the app reads that page for a TL;DR and saves nothing."

# What a source's licence asks to be said with its credit (GOV.UK's Open Government Licence).
OGL = " Contains public sector information licensed under the Open Government Licence v3.0."
CREDIT_MORE = {
    "press-maib": OGL, "press-aaib": OGL, "press-raib": OGL, "press-mca": OGL,
    "press-easa-news": (" Source: European Union Aviation Safety Agency (EASA). Reproduction is authorised, "
                        "provided the source is acknowledged."),
    "press-agencia-brasil": (" In Portuguese. Agência Brasil's English page allows its stories to be reproduced "
                             "with credit to the source; stories it marks as from partner agencies are left out."),
    "press-bangkok-post": (" International news and stories from AP, AFP and Reuters are left out where the feed "
                           "shows them, as its terms ask."),
    "press-ukrinform": " Each headline links to the story on ukrinform.net, as Ukrinform asks.",
}


# ----------------------------------------------------------------- the skip rules

def _folded(text: str) -> str:
    return "".join(character for character in unicodedata.normalize("NFKD", text)
                   if not unicodedata.combining(character)).lower()


_AGENCY_IN_TITLE = re.compile(r"\b(AP|AFP|Reuters)\b")
# Agência Brasil's own by-lines ("Agência Brasil", "<name> - Repórter da Agência Brasil", its radio and TV).
_OWN_BYLINES = ("agencia brasil", "ebc", "tv brasil", "radioagencia", "radio nacional")


def _bangkok_post(entry, address: str) -> bool:
    """International news (its /world/ pages) and AP, AFP and Reuters stories: its terms do not let
    others republish them."""
    return urlsplit(address).path.startswith("/world/") or bool(_AGENCY_IN_TITLE.search(entry.title or ""))


def _agencia_brasil(entry, address: str) -> bool:
    """A story whose by-line is not Agência Brasil's own: from a partner agency (Lusa, RFI, EFE ...).
    No by-line: kept."""
    if not entry.credit:
        return False
    byline = _folded(entry.credit)
    return not any(own in byline for own in _OWN_BYLINES)


def _premium_times(entry, address: str) -> bool:
    """Its paid "Promoted Stories" come with the by-line "Press Release"."""
    return bool(entry.credit) and entry.credit.strip().lower() == "press release"


# id -> rule(entry, address) -> True to leave the story out. Only for these is the by-line read.
SKIP = {"press-bangkok-post": _bangkok_post, "press-agencia-brasil": _agencia_brasil,
        "press-premium-times": _premium_times}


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
        self.general = source_id in GENERAL           # never raises the alert banner (a sinking still does)
        self.trucking = source_id in TRUCKING         # the same, and placed by the US matcher
        self.https_links = source_id in HTTPS_LINKS
        self.skip = SKIP.get(source_id)
        self.id, self.label, self.url = source_id, name, url
        self.hosts, self.link_hosts = tuple(hosts), tuple(link_hosts)
        self.credit, self.link = name, home
        self.credit_detail = (f"Headlines from {name}. Planeteer - MAATS shows the headline and links to the article."
                              + (" " + TLDR_WORDS if source_id in TLDR_FEEDS else "")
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
        # with_text=False: the text is never read. The by-line only for a feed with a skip rule.
        for entry in read_feed(body, with_credit=self.skip is not None):
            address = self.usable(self._https(entry.link))
            if address is None:
                continue                         # no https link on the publisher's own site: not kept
            if self.skip is not None and self.skip(entry, address):
                continue
            published = min(entry.published, now) if entry.published is not None else now
            if published < now - PRESS_DAYS * 86400.0:
                continue
            tags = tags_of(entry.title)
            place = (us_place_of if self.trucking else place_of)(entry.title)
            if place is not None and place.kind != "airport" and (
                    self.air or ("air" in tags and not {"port", "chokepoint"}.intersection(tags))):
                place = None                     # an air-cargo story: the city's seaport is the wrong spot
            spot = COUNTED_AT.get(place.name, (place.lat, place.lon)) if place else (None, None)
            severity = press_severity(tags, entry.title)
            if self.general or self.trucking:
                severity = min(severity, 1)      # general and US trucking news: no banner (a sinking still is 2)
            item = NewsItem(
                kind="press", source_id=self.id, source=self.label, key=same_link(address),
                title=entry.title, published=published, tags=tags,
                severity=severity, lat=spot[0], lon=spot[1],
                place=place.name if place else None, located="headline" if place else None,
                link=address, credit=self.label, credit_link=self.link,
                leaves=published + PRESS_DAYS * 86400.0)
            items.setdefault(item.id, item)
        return list(items.values())

    def _https(self, link):
        """A feed of HTTPS_LINKS: its plain http link on one of its own hosts, as https on the same host.
        Any other http link stays as it is (and is then not kept)."""
        if not self.https_links or not isinstance(link, str) or not link.startswith("http://"):
            return link
        upgraded = "https://" + link[len("http://"):]
        try:
            host = (urlsplit(upgraded).hostname or "").lower()
        except ValueError:
            return link
        return upgraded if host in self.link_hosts else link


def press_feeds() -> list[PressFeed]:
    return [PressFeed(*feed, period=PERIODS.get(feed[0], PERIOD), opt_in=feed[0] in OPT_IN) for feed in FEEDS]
