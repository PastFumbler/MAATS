"""The made-up news of --source fake: thirty-two fixed items, seven of them
circles on the map and four sinking-ship markers, and an oil price. Nobody
is contacted. Every one of the twelve topics has at least one item (a7, b4
and b5 were added on 4 December 2026: before them Closure, Conflict and
security and Other always showed 0 in test mode). a8 to ab (7 December
2026) are found by the "Look for news in this area" button: they name
places of the made-up place list near the 180 degree line and inland.
e1 to e8 (16 December 2026) fill the News tab's "Busiest places": they name
made-up countries of the made-up outlines and have no position. "fake-world"
holds a made-up World today (WORLD, never Wikipedia's words) for today and
yesterday (UTC, by the store's clock), in the shape of Wikipedia's portal as
engine/news/worldtoday.py reads it; nothing is written to disk.
"fake-trucking" and "fake-diesel" (23 December 2026, "US trucking news") fill
the News tab's US trucking part: six made-up US road freight items (two of
them pinned, at Cheyenne and Laredo, and one an official-style rule with its
text) and a made-up weekly diesel price. Both are opt-in, so they are off
(and change nothing anywhere) until a test names them in `news_on`.

The list is exactly the tables in docs/ARCHITECTURE.md ("News" and "Sinking
ships", "--source fake"): complete the moment the layer is switched on, then
unchanged (`rev` is 1 and stays 1) unless the test route POST /api/test/news
makes an item arrive (`add_test`, "Alerts") or swaps in the changed World
today (`world_next`), the setting `news_off` (or `news_on`) changes,
or the sinking ship SILVER TESTWAVE turns up (the Ships layer). Ages are
counted from the moment the engine started, so what a test sees does not
depend on when it looks. Every address is on an
example host; POST /api/open opens such an address like a real one (the
tests put a recorder in place of the browser).
"""

import math
import time
from datetime import datetime, timedelta, timezone

from .base import NewsSource
from .model import NewsItem
from .sources.diesel import spec as diesel_spec
from .store import NewsStore
from .symbols import SYMBOLS
from .worldtoday import day_page, event_id, today_of

MINUTE, HOUR, DAY = 60.0, 3600.0, 86400.0
PRESS_HOSTS = ("news.example.com", "freight.example.org", "aircargo.example.net")
ALERT_HOSTS = ("alerts.example.org",)
ALERT_CREDIT = "Test alerts (made-up data)"
CHOKEPOINT_CREDIT = "Test chokepoints (made-up data). The comparison is calculated by Planeteer - MAATS."
TRUCKING_HOSTS = ("trucking.example.com", "rules.example.org")
TRUCKING_PUBLISHER = "Example Road Freight News"
TRUCKING_RULES = "Test trucking rules"
DIESEL_CREDIT = "Test diesel price (made-up data, {date})"
DIESEL_LINK = "https://diesel.example.org/"
DIESEL_VALUE, DIESEL_PREVIOUS = 4.786, 5.015

# (id ending, title, publisher, its site, age, tags, severity, position or None, also)
PRESS = (
    ("a1", "Dock workers walk out at the Port of Rotterdam", "Example Shipping Daily",
     "news.example.com", 12 * MINUTE, ("strike", "port"), 1, (51.95, 4.14, "Port of Rotterdam"), ()),
    ("a2", "Container rates ease on Asia to Europe lanes", "Example Freight Wire",
     "freight.example.org", 45 * MINUTE, ("trade",), 0, None, ()),
    ("a3", "Tanker and bulk carrier collide in the Singapore Strait", "Example Shipping Daily",
     "news.example.com", 2 * HOUR, ("chokepoint", "accident"), 1, (1.20, 103.85, "Singapore Strait"),
     ("Example Freight Wire",)),
    ("a4", "Air freight volumes rise ahead of the holidays", "Example Air Cargo",
     "aircargo.example.net", 3 * HOUR, ("air",), 0, None, ()),
    ("a5", "Fuel costs: is $90 < the new normal? Owners & traders disagree", "Example Freight Wire",
     "freight.example.org", 5 * HOUR, ("oil",), 0, None, ()),
    ("a6", "New cranes arrive at the Port of Mombasa", "Example Shipping Daily",
     "news.example.com", 6 * HOUR, ("port",), 0, (-4.05, 39.65, "Port of Mombasa"), ()),
    # A headline no topic word fits: "Other".
    ("a7", "Example Lines names a new chief executive", "Example Freight Wire",
     "freight.example.org", 3 * DAY, ("other",), 0, None, ()),
    # For "News for an area" (7 December 2026): no position, found only by
    # the names they hold. Two areas: one across the 180 degree line (Fiji
    # and Tonga, with the made-up town Navutoka) and one inland (the made-up
    # region Brodsko Uplands and its town Brodvice, in Czechia).
    ("a8", "Navutoka port extends its hours as cyclone season nears", "Example Shipping Daily",
     "news.example.com", 26 * HOUR, ("port",), 0, None, ()),
    ("a9", "Ferry services between Fiji and Tonga cut back after engine failures", "Example Freight Wire",
     "freight.example.org", 30 * HOUR, ("accident",), 1, None, ()),
    ("aa", "Truck drivers block the ring road around Brodvice", "Example Freight Wire",
     "freight.example.org", 36 * HOUR, ("strike",), 2, None, ()),
    ("ab", "Rail freight through the Brodsko Uplands slowed by track works", "Example Shipping Daily",
     "news.example.com", 40 * HOUR, ("other",), 0, None, ()),
    # For "Busiest places in the news" (16 December 2026): no position (no circle, no change to the map),
    # from 9 to 22 hours old, each naming countries of the made-up outlines that no area test looks at.
    # Greece is named three times, Norway twice, the Netherlands once more (a1 lies inside it).
    ("e1", "Greece: ferry crews strike for a second day, island sailings cancelled", "Example Shipping Daily",
     "news.example.com", 9 * HOUR, ("strike",), 2, None, ()),
    ("e2", "Container volumes through Greece climb for a fifth month", "Example Freight Wire",
     "freight.example.org", 11 * HOUR, ("port",), 0, None, ()),
    ("e3", "Greece and Norway sign a short-sea shipping agreement", "Example Shipping Daily",
     "news.example.com", 13 * HOUR, ("trade",), 0, None, ()),
    ("e4", "Norway asks coastal tankers to slow down in winter fjord traffic", "Example Freight Wire",
     "freight.example.org", 15 * HOUR, ("oil",), 0, None, ()),
    ("e5", "Finland sends icebreakers north as Bothnian ice thickens early", "Example Shipping Daily",
     "news.example.com", 17 * HOUR, ("weather",), 1, None, ()),
    ("e6", "Netherlands barge operators warn of low water on the Rhine", "Example Freight Wire",
     "freight.example.org", 19 * HOUR, ("weather",), 1, None, ()),
    ("e7", "South Africa reopens the coal rail line to its export terminal", "Example Shipping Daily",
     "news.example.com", 21 * HOUR, ("other",), 0, None, ()),
    ("e8", "France: air cargo handlers at Paris airports call off their walkout", "Example Air Cargo",
     "aircargo.example.net", 22 * HOUR, ("air",), 1, None, ()),
)
# (id ending, title, age, tag, severity, lat, lon, place, has a page, text)
ALERTS = (
    ("b1", "Red alert: tropical cyclone TESTONE in the South China Sea", 20 * MINUTE, "weather", 3,
     18.5, 116.0, "South China Sea", True,
     "This is made-up test data.\n\n"
     "Tropical cyclone TESTONE is moving north-west across the South China Sea with winds of "
     "about 160 km/h near its centre.\n\n"
     "Ships in its path are advised to keep well clear. Ports along the coast may close at short notice."),
    ("b2", "Earthquake of magnitude 6.4 east of Honshu", 90 * MINUTE, "weather", 2,
     38.3, 142.4, None, False,
     "This is made-up test data. An earthquake of magnitude 6.4 was recorded east of Honshu at a "
     "depth of 30 km. No tsunami is expected."),
    ("b3", "Navigation warning: drifting containers west of Gibraltar", 4 * HOUR, "accident", 1,
     36.0, -6.5, None, True,
     "This is made-up test data. About twenty containers were reported adrift west of Gibraltar. "
     "Ships are asked to keep a sharp lookout and to report sightings."),
    # "Conflict and security" and "Closure", in the list only (no position: no pin changes).
    ("b4", "Security report: suspicious approach to a cargo ship in the Gulf of Testland", 4 * DAY, "security", 1,
     None, None, None, False,
     "This is made-up test data. A small boat approached a cargo ship in the Gulf of Testland and turned "
     "away when the ship's crew raised the alarm. Ships in the area are advised to keep watch."),
    ("b5", "Notice: Testhaven anchorage closed to all traffic", 5 * DAY, "closure", 1,
     None, None, None, False,
     "This is made-up test data. The anchorage of Testhaven is closed to all traffic until further notice."),
)
# The made-up US trucking news ("fake-trucking"): (id ending, kind, title, age, tags, severity,
# position (lat, lon, place) or None, text). The press stories are Example Road Freight News's, the rule is
# the Test trucking rules' (an official notice: its text is shown). f1 and f2 are circles on the map.
TRUCKING = (
    ("f1", "press", "Snow closes Interstate 80 near Cheyenne", 40 * MINUTE, ("weather", "closure"), 1,
     (41.14, -104.82, "Cheyenne, Wyoming"), None),
    ("f2", "press", "Drivers walk out at a Laredo truck yard", 3 * HOUR, ("strike",), 1,
     (27.51, -99.51, "Laredo, Texas"), None),
    ("f3", "press", "Diesel demand slows as freight volumes ease", 6 * HOUR, ("oil", "trade"), 0, None, None),
    ("f4", "press", "Carriers add trucks ahead of the holiday rush", 20 * HOUR, ("trade",), 0, None, None),
    ("f5", "alert", "Proposed rule: FMCSA proposes a new broker rule", 2 * DAY, ("other",), 0, None,
     "This is made-up test data. Proposed rule. The made-up rule would ask freight brokers to show a "
     "larger bond before they arrange loads."),
    ("f6", "press", "Truck parking survey opens for drivers", 5 * DAY, ("other",), 0, None, None),
)

# Sinking ships: (id ending, kind, title, publisher, its site, age, severity,
# position (lat, lon, place, located) or None). Tags: sinking, accident.
SINKINGS = (
    ("d1", "press", "Crew abandon ship as 'Silver Testwave' takes on water in the Bay of Biscay",
     "Example Shipping Daily", "news.example.com", 30 * MINUTE, 2, (45.5, -4.5, "Bay of Biscay", "headline")),
    ("d2", "press", "Tug capsizes and sinks in the Kiel Canal", "Example Freight Wire", "freight.example.org",
     3 * HOUR, 2, (54.17, 9.45, "Kiel Canal", "headline")),
    ("d3", "press", "Fishing vessel foundered off Malta, four crew rescued", "Example Shipping Daily",
     "news.example.com", 8 * HOUR, 2, (35.8, 14.8, "Sea off Malta (approximate area)", "headline")),
    ("d4", "press", "MV Testmoor Grace aground and breaking up; crew taken off", "Example Freight Wire",
     "freight.example.org", DAY, 2, None),
    ("d5", "alert", "Navigation warning: vessel reported sinking south of Crete", "Test alerts",
     "alerts.example.org", HOUR, 2, (34.20, 24.80, None, "source")),
)
SINKING_TEXT = ("This is made-up test data. A cargo vessel was reported sinking about 60 nautical miles "
                "south of Crete. Ships in the area are asked to keep a sharp lookout and to assist if they can.")

# The made-up arrivals of POST /api/test/news: kind -> (id source, title with {n}, tags, severity,
# position (lat, lon, place, located) or None).
TEST_KINDS = {
    "notice": ("fake-press", "Test notice {n}: fog delays pilot boarding at the Port of Rotterdam",
               ("weather", "port"), 1, (51.95, 4.14, "Port of Rotterdam", "headline")),
    "serious": ("fake-press", "Test warning {n}: dock workers walk out at the Port of Antwerp",
                ("strike", "port"), 2, (51.27, 4.32, "Port of Antwerp", "headline")),
    "severe": ("fake-alerts", "Test severe {n}: tropical cyclone TESTTWO near the Bay of Bengal",
               ("weather",), 3, (15.0, 88.0, None, "source")),
    "sinking-ship": ("fake-press", "Test sinking {n}: 'Northern Tester' taking on water off Singapore",
                     ("sinking", "accident"), 2, (1.2, 103.9, "Sea off Singapore (approximate area)", "headline")),
    "sinking-place": ("fake-press", "Test sinking {n}: tug capsizes in the Kiel Canal",
                      ("sinking", "accident"), 2, (54.17, 9.45, "Kiel Canal", "headline")),
    "sinking-area": ("fake-press", "Test sinking {n}: trawler foundered off Cyprus",
                     ("sinking", "accident"), 2, (34.5, 33.3, "Sea off Cyprus (approximate area)", "headline")),
    "sinking-list": ("fake-press", "Test sinking {n}: MV Testmoor Grace aground and breaking up",
                     ("sinking", "accident"), 2, None),
}
TEST_FIRST_NUMBER = 0xE001      # the ids of the made-up arrivals count up from 00000000e001

# The crowd of POST /api/test/news {"crowd": n} ("News on the map"): made-up pins
# spread over the world, for measuring and testing the level of detail.
CROWD_MOST = 200
CROWD_PREFIX = "n:fake-press:0000000c"   # then four hex digits of the crowd number
CROWD_SEVERITIES = (1, 2, 1, 3, 1, 2)
CROWD_TAGS = ("strike", "closure", "security", "weather", "accident")
# ... and their symbols in turn ("News symbols"), whatever the tags say: every
# symbol a circle can carry (the sinking marker's is its own). Each round of
# the set starts one later, so that over six rounds (108 pins) every symbol
# comes in every severity's colour (crowd_symbol).
CROWD_SYMBOLS = tuple(symbol for symbol in SYMBOLS if symbol != "sinking")


def crowd_symbol(number: int) -> str:
    """The symbol of crowd pin `number` (from 1): the set in turn, each round one on."""
    index = number - 1
    return CROWD_SYMBOLS[(index + index // len(CROWD_SYMBOLS)) % len(CROWD_SYMBOLS)]

# (id ending, name, ships a day, share of a year ago or None for "about the same", severity, lat, lon, a year ago)
CHOKEPOINTS = (
    ("c1", "Suez Canal", 31, "45 % below the same week a year ago", 2, 30.46, 32.35, 56),
    ("c2", "Panama Canal", 34, "about the same as a year ago", 0, 9.08, -79.68, 35),
    ("c3", "Strait of Hormuz", 12, "68 % below the same week a year ago", 3, 26.57, 56.25, 38),
)


# The made-up World today ("World today from Wikipedia", --source fake): (day: 0 today, 1 yesterday, group,
# [(topic words, article title or None), ...], text, [cited], [(shown words, article title), ...]). Each event
# is made to try one rule of the places: a town inside a named country (a marker), a country only (no
# marker), a named water and no country (a marker), two towns far apart (no marker), no place at all.
WORLD = (
    (0, "Armed conflicts and attacks", [("Testland border dispute", "Testland border dispute"),
                                         ("Brodsko Uplands protests", None)],
     "Truck convoys are stopped at roadblocks outside Brodvice, Czech Republic, as made-up protests over fuel "
     "prices continue for a third day.",
     ["Example Wire"], [("Brodvice", "Brodvice"), ("Czech Republic", "Czechia")]),
    (0, "Armed conflicts and attacks", [],
     "A made-up patrol boat is reported missing in the Gulf of Guinea after a night of storms.",
     ["Example Daily"], []),
    (0, "Disasters and accidents", [],
     "Floods cut the road between Kalimera and the coast, Greece, leaving made-up villages without power.",
     ["Example Wire"], [("Floods", "Flood"), ("Kalimera", "Kalimera"), ("Greece", "Greece")]),
    (0, "Disasters and accidents", [("Test ferry services", None)],
     "Ferry services between Navutoka in Fiji and Ulavai in Tonga are suspended after made-up engine failures "
     "on two vessels.",
     ["Example Daily", "Example Wire"],
     [("Navutoka", "Navutoka"), ("Fiji", "Fiji"), ("Ulavai", "Ulavai"), ("Tonga", "Tonga")]),
    (0, "Business and economy", [("Economy of the Netherlands", "Economy of the Netherlands")],
     "The Netherlands reports a made-up rise in barge freight on its rivers for the month.",
     ["Example Wire"], [("Netherlands", "Netherlands")]),
    (1, "Science and technology", [],
     "A made-up test satellite completes its first orbit and sends back its first pictures.",
     ["Example Daily"], []),
    (1, "Science and technology", [],
     "Researchers in Testhaven, Netherlands, open a made-up harbour laboratory for testing tugboats.",
     ["Example Wire"], [("Testhaven", "Testhaven"), ("Netherlands", "Netherlands")]),
    (1, "Sports", [("Test sailing race", None)],
     "A made-up sailing race around Greece is postponed by storms.",
     ["Example Daily"], [("Greece", "Greece")]),
)
# POST /api/test/news {"world": "next"}: the third event edited (a new id), and one more added.
WORLD_EDITED = (2, "Floods cut the road between Kalimera and the coast, Greece, leaving forty made-up villages "
                   "without power.")
WORLD_ADDED = (0, "Disasters and accidents", [],
               "A made-up landslide closes the coast road near Kalimera, Greece, overnight.",
               ["Example Wire"], [("Kalimera", "Kalimera"), ("Greece", "Greece")])


def made_up_world(now: float, changed: bool = False) -> list[dict]:
    """The made-up World today, in worldtoday.read_days' shape, for today and yesterday (UTC) of `now`."""
    rows = list(WORLD)
    if changed:
        at, text = WORLD_EDITED
        rows[at] = (*rows[at][:3], text, *rows[at][4:])
        rows.append(WORLD_ADDED)
    today = today_of(now)
    days = []
    for back in (0, 1):
        day = today - timedelta(days=back)
        groups: dict[str, list[dict]] = {}
        for ago, group, topics, text, cited, links in rows:
            if ago != back:
                continue
            groups.setdefault(group, []).append({
                "id": event_id(day, group, [words for words, _title in topics], text), "text": text,
                "cited": list(cited), "links": [[words, title] for words, title in links],
                "topics": [[words, title] for words, title in topics]})
        days.append({"day": day.isoformat(), "page": day_page(day),
                     "groups": [{"name": name, "events": events} for name, events in groups.items()]})
    return days


class FakeSource(NewsSource):
    """A status entry of the made-up news. It asks nobody, ever."""

    period = math.inf

    def __init__(self, source_id: str, label: str, kind: str, link_hosts=(), opt_in: bool = False):
        super().__init__()
        self.id, self.label, self.kind = source_id, label, kind
        self.link_hosts = tuple(link_hosts)
        self.opt_in = bool(opt_in)      # off until named in `news_on` (the US trucking ones)
        self.oil: dict | None = None
        self.days: list[dict] = []      # kind "world" only

    async def fetch(self, fetcher, now: float):
        return None


class FakeDiesel(FakeSource):
    """The made-up US diesel price ("fake-diesel"): 4.786, down from 5.015, for the last Monday before the day
    the engine started and the Monday before that. Shown like the real one (sources/diesel.py)."""

    def __init__(self, started: float):
        super().__init__("fake-diesel", "Test diesel price", "diesel", opt_in=True)
        from ..markets.base import Reading
        today = datetime.fromtimestamp(started, timezone.utc).date()
        monday = today - timedelta(days=(today.weekday() or 7))
        self.reading = Reading(DIESEL_VALUE, monday.isoformat(), DIESEL_PREVIOUS,
                               (monday - timedelta(days=7)).isoformat())

    def figure(self, now: float) -> dict | None:
        from ..markets.base import date_words, figure
        today = datetime.fromtimestamp(now, timezone.utc).date()
        return figure(diesel_spec(), self.reading, today, credit=DIESEL_CREDIT.replace(
            "{date}", date_words(self.reading.date)), credit_link=DIESEL_LINK, source="Test EIA",
            source_id=self.id)


def made_up_items(started: float) -> list[NewsItem]:
    data_day = (datetime.fromtimestamp(started, timezone.utc) - timedelta(days=2)).date().isoformat()
    items = []
    for ending, title, publisher, site, age, tags, severity, position, also in PRESS:
        lat, lon, place = position or (None, None, None)
        items.append(NewsItem(
            id=f"n:fake-press:0000000000{ending}", kind="press", source_id="fake-press",
            source=publisher, key=f"https://{site}/story/{ending}", title=title,
            published=started - age, tags=list(tags), severity=severity, lat=lat, lon=lon,
            place=place, located="headline" if position else None,
            link=f"https://{site}/story/{ending}", credit=publisher, credit_link=f"https://{site}/",
            also=list(also)))
    for ending, title, age, tag, severity, lat, lon, place, page, text in ALERTS:
        items.append(NewsItem(
            id=f"n:fake-alerts:0000000000{ending}", kind="alert", source_id="fake-alerts",
            source="Test alerts", key=ending, title=title, published=started - age, tags=[tag],
            severity=severity, lat=lat, lon=lon, place=place, located="source",
            link=f"https://alerts.example.org/alert/{ending}" if page else None, text=text,
            credit=ALERT_CREDIT))
    for ending, name, ships, compared, severity, lat, lon, before in CHOKEPOINTS:
        items.append(NewsItem(
            id=f"n:fake-chokepoints:0000000000{ending}", kind="chokepoint",
            source_id="fake-chokepoints", source="Test chokepoints", key=ending,
            title=f"{name}: {ships} ships a day last week, {compared}",
            published=started - 2 * DAY, tags=["chokepoint"], severity=severity, lat=lat, lon=lon,
            place=name, located="fixed", data_date=data_day,
            text=(f"Last 7 days counted: {ships} ships a day on average ({ships * 7} in all).\n"
                  f"The same days a year before: {before} ships a day on average.\n"
                  f"Counted to {data_day}."),
            credit=CHOKEPOINT_CREDIT))
    for ending, kind, title, age, tags, severity, position, text in TRUCKING:
        lat, lon, place = position or (None, None, None)
        site = "trucking.example.com" if kind == "press" else "rules.example.org"
        link = f"https://{site}/{'story' if kind == 'press' else 'rule'}/{ending}"
        items.append(NewsItem(
            id=f"n:fake-trucking:0000000000{ending}", kind=kind, source_id="fake-trucking",
            source=TRUCKING_PUBLISHER if kind == "press" else TRUCKING_RULES, key=link, title=title,
            published=started - age, tags=list(tags), severity=severity, lat=lat, lon=lon, place=place,
            located="headline" if position else None, link=link, text=text,
            credit=TRUCKING_PUBLISHER if kind == "press" else f"{TRUCKING_RULES} (made-up data)",
            credit_link=f"https://{site}/"))
    for ending, kind, title, publisher, site, age, severity, position in SINKINGS:
        lat, lon, place, located = position or (None, None, None, None)
        source_id = "fake-press" if kind == "press" else "fake-alerts"
        items.append(NewsItem(
            id=f"n:{source_id}:0000000000{ending}", kind=kind, source_id=source_id, source=publisher,
            key=f"https://{site}/story/{ending}" if kind == "press" else ending, title=title,
            published=started - age, tags=["sinking", "accident"], severity=severity, lat=lat, lon=lon,
            place=place, located=located,
            link=f"https://{site}/story/{ending}" if kind == "press" else f"https://{site}/alert/{ending}",
            text=SINKING_TEXT if kind == "alert" else None,
            credit=publisher if kind == "press" else ALERT_CREDIT,
            credit_link=f"https://{site}/" if kind == "press" else None))
    return items


class FakeNews(NewsStore):
    def __init__(self, switched_off=(), clock=time.time, switched_on=()):
        self.started = clock()
        oil = FakeSource("fake-oil", "Test oil price", "oil")
        oil.oil = {
            "brent": 80.25, "previous": 79.9,
            "date": (datetime.fromtimestamp(self.started, timezone.utc) - timedelta(days=7)).date().isoformat(),
            "credit": "Test oil price (made-up data)", "link": None}
        world = FakeSource("fake-world", "Test world today", "world")
        world.days = made_up_world(self.started)
        super().__init__([
            FakeSource("fake-press", "Test press", "press", PRESS_HOSTS),
            FakeSource("fake-alerts", "Test alerts", "alert", ALERT_HOSTS),
            FakeSource("fake-chokepoints", "Test chokepoints", "chokepoint"),
            oil,
            world,
            FakeSource("fake-trucking", "Test US trucking", "press", TRUCKING_HOSTS, opt_in=True),
            FakeDiesel(self.started),
        ], switched_off=switched_off, clock=clock, switched_on=switched_on)
        for item in made_up_items(self.started):
            self._items[item.id] = item
        self._tests = 0                 # requests of the test route so far
        self._test_ids = TEST_FIRST_NUMBER

    async def start(self) -> None:
        if self.running:
            return
        for source in self.sources:
            # "Answered" from the first moment: the list is complete when the switch returns.
            source.answered = self.started
            source.next_at = math.inf
        await super().start()
        # The made-up list never changes by itself, so `rev` is 1 and stays 1
        # (the setting `news_off`, the test route and the sinking ship's
        # placement move it on).
        self.rev = 1

    def world_next(self) -> int:
        """POST /api/test/news {"world": "next"}: the changed copy of the made-up World today (one event
        edited, one added), as if Wikipedia's page had changed. Answers how many events it holds."""
        source = self.world_source()
        source.days = made_up_world(self.started, changed=True)
        self._changed()
        return sum(len(group["events"]) for day in source.days for group in day["groups"])

    def _feed_cap(self, source_id: str) -> int | float:
        """The made-up crowd (up to CROWD_MOST pins) rides on fake-press beside its own stories: the
        per-feed cap of the real feeds does not cut it (the ceiling still holds)."""
        return math.inf if source_id == "fake-press" else super()._feed_cap(source_id)

    def add_crowd(self, count: int) -> list[str]:
        """POST /api/test/news {"crowd": n}: n made-up press items with a
        position, spread over the world by a fixed rule (the same n gives the
        same items), severity 1, 2, 1, 3, 1, 2 in turn, published a minute
        apart, marked "fill" (they do not alert). A second crowd replaces
        the first. The caller has checked n and that the layer is on."""
        now = self._clock()
        for item_id in [item_id for item_id in self._items if item_id.startswith(CROWD_PREFIX)]:
            self._drop(item_id)
        ids = []
        for number in range(1, count + 1):
            # Latitudes from 55 S to 65 N, longitudes round the world by the golden angle.
            lat = round(-55.0 + (number * 37 % 120) + (number * 7 % 10) / 10.0, 2)
            lon = round((number * 137.508) % 360.0 - 180.0, 2)
            tags = [CROWD_TAGS[(number - 1) % len(CROWD_TAGS)]] + (["port"] if number % 3 == 0 else [])
            item_id = f"{CROWD_PREFIX}{number:04x}"
            link = f"https://news.example.com/crowd/{number}"
            item = NewsItem(
                id=item_id, kind="press", source_id="fake-press", source="Example Shipping Daily", key=link,
                title=f"Test crowd {number}: made-up disruption number {number}", published=now - number * MINUTE,
                tags=tags, severity=CROWD_SEVERITIES[(number - 1) % len(CROWD_SEVERITIES)], lat=lat, lon=lon,
                place=f"Test place {number}", located="headline", link=link, credit="Example Shipping Daily",
                credit_link="https://news.example.com/", leaves=now + 7 * DAY,
                symbol=crowd_symbol(number))
            item.arrival, item.seen = "fill", now
            self._items[item.id] = item
            ids.append(item.id)
        self._trim()
        self._changed()
        return ids

    def add_test(self, kinds: list[str]) -> list[str]:
        """POST /api/test/news: made-up items that ARRIVE NOW (marked new,
        published and seen this moment), one per kind, all at once. The
        caller has checked the kinds and that the layer is on."""
        self._tests += 1
        now = self._clock()
        ids = []
        for kind in kinds:
            source_id, title, tags, severity, position = TEST_KINDS[kind]
            lat, lon, place, located = position or (None, None, None, None)
            item_id = f"n:{source_id}:{self._test_ids:012x}"
            self._test_ids += 1
            if source_id == "fake-alerts":
                item = NewsItem(
                    id=item_id, kind="alert", source_id=source_id, source="Test alerts", key=item_id,
                    title=title.format(n=self._tests), published=now, tags=list(tags), severity=severity,
                    lat=lat, lon=lon, place=place, located=located, text="This is made-up test data.",
                    credit=ALERT_CREDIT)
            else:
                link = f"https://news.example.com/test/{item_id[-12:]}"
                item = NewsItem(
                    id=item_id, kind="press", source_id=source_id, source="Example Shipping Daily",
                    key=link, title=title.format(n=self._tests), published=now, tags=list(tags),
                    severity=severity, lat=lat, lon=lon, place=place, located=located, link=link,
                    credit="Example Shipping Daily", credit_link="https://news.example.com/",
                    leaves=now + 7 * DAY)
            item.arrival, item.seen = "new", now
            self._place(item)
            self._items[item.id] = item
            ids.append(item.id)
        self._trim()
        self._changed()
        return ids
