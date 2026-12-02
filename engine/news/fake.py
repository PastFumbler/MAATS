"""The made-up news of --source fake: twelve fixed items, seven of them on
the map, and an oil price. Nobody is contacted.

The list is exactly the table in docs/ARCHITECTURE.md ("News", "--source
fake"): complete the moment the layer is switched on, then unchanged (`rev`
is 1 and stays 1). Ages are counted from the moment the engine started, so
what a test sees does not depend on when it looks. Every address is on an
example host; POST /api/open opens such an address like a real one (the
tests put a recorder in place of the browser).
"""

import math
import time
from datetime import datetime, timedelta, timezone

from .base import NewsSource
from .model import NewsItem
from .store import NewsStore

MINUTE, HOUR, DAY = 60.0, 3600.0, 86400.0
PRESS_HOSTS = ("news.example.com", "freight.example.org", "aircargo.example.net")
ALERT_HOSTS = ("alerts.example.org",)
ALERT_CREDIT = "Test alerts (made-up data)"
CHOKEPOINT_CREDIT = "Test chokepoints (made-up data). The comparison is calculated by Planitir - MAATS."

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
)
# (id ending, name, ships a day, share of a year ago or None for "about the same", severity, lat, lon, a year ago)
CHOKEPOINTS = (
    ("c1", "Suez Canal", 31, "45 % below the same week a year ago", 2, 30.46, 32.35, 56),
    ("c2", "Panama Canal", 34, "about the same as a year ago", 0, 9.08, -79.68, 35),
    ("c3", "Strait of Hormuz", 12, "68 % below the same week a year ago", 3, 26.57, 56.25, 38),
)


class FakeSource(NewsSource):
    """A status entry of the made-up news. It asks nobody, ever."""

    period = math.inf

    def __init__(self, source_id: str, label: str, kind: str, link_hosts=()):
        super().__init__()
        self.id, self.label, self.kind = source_id, label, kind
        self.link_hosts = tuple(link_hosts)
        self.oil: dict | None = None

    async def fetch(self, fetcher, now: float):
        return None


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
    return items


class FakeNews(NewsStore):
    def __init__(self, switched_off=(), clock=time.time):
        self.started = clock()
        oil = FakeSource("fake-oil", "Test oil price", "oil")
        oil.oil = {
            "brent": 80.25, "previous": 79.9,
            "date": (datetime.fromtimestamp(self.started, timezone.utc) - timedelta(days=7)).date().isoformat(),
            "credit": "Test oil price (made-up data)", "link": None}
        super().__init__([
            FakeSource("fake-press", "Test press", "press", PRESS_HOSTS),
            FakeSource("fake-alerts", "Test alerts", "alert", ALERT_HOSTS),
            FakeSource("fake-chokepoints", "Test chokepoints", "chokepoint"),
            oil,
        ], switched_off=switched_off, clock=clock)
        for item in made_up_items(self.started):
            self._items[item.id] = item

    async def start(self) -> None:
        if self.running:
            return
        for source in self.sources:
            # "Answered" from the first moment: the list is complete when the switch returns.
            source.answered = self.started
            source.next_at = math.inf
        await super().start()
        # The made-up list never changes, so `rev` is 1 and stays 1 (only a
        # switch in the setting `news_off` moves it on).
        self.rev = 1
