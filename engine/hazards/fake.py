"""Made-up hazards for --source fake: every kind, always the same, some of
them across the 180 degree line. Nothing is contacted.

Their times are counted back from the moment the layer first comes on, so
that the cards read "2 h ago" whatever the day. `arrive()` (the test route
POST /api/test/hazards) adds one strong earthquake that happens "now", the
alert the window tests watch flash.

Beside them, made-up disease outbreaks (FakeOutbreaks): a small made-up
travel notices feed, written here in the shape of the CDC's (no word of it
is the CDC's), read by the very same reader as the real one
(engine/hazards/cdc.py) and placed on the made-up countries of --source fake.
One of each kind of notice: for part of a country, by the 180 degree line,
for three countries, written "the Republic of ...", worldwide (with its list
of countries twice), for a region, and for a place no country is called.

And the other agencies' shapes, each read by its real reader: made-up
outbreak reports in the shape of TravelHealthPro's feed (FakeThpOutbreaks,
"fake-thp": no links, no levels; on at start) and made-up outbreak news in
the shape of WHO's (FakeWhoDon, "fake-who": no levels; opt-in, off at start,
as WHO's is). Some of them are the same disease in the same country as a
made-up CDC notice (Greece, Norway, Fiji), so they group with it; one is
too old and one is an older report of the same outbreak (folded); others
are worldwide, a region and a place no country is called; and one is a
yearly report, not an outbreak (left out, as WHO's own would be).
"""

import asyncio
import json
from xml.sax.saxutils import escape

from .base import HazardSource, hazard
from .cdc import CdcNotices
from .notices import REPORT_DAYS
from .store import HazardsStore
from .thp import ThpOutbreaks
from .who import WhoDon

HOUR = 3600.0
SITE = "https://hazards.example/"
OUTBREAK_HOSTS = ("hazards.example",)
# (level, title, slug, hours before the start, CDC-shaped description). Every word made up.
OUTBREAKS = (
    (4, "Example Fever in parts of Greece", "example-fever-greece", 6,
     "An outbreak of example fever has been reported in parts of Greece. Avoid contact with sick test animals."),
    (3, "Sample Flu in Fiji", "sample-flu-fiji", 30,
     "Cases of sample flu are rising in Fiji. Make sure you are up to date with your made-up vaccines."),
    (2, "Made-up Pox in Finland, Norway, and Czechia", "made-up-pox-europe", 50,
     "Made-up pox is spreading in three countries. Wash your hands often."),
    (2, "Test Cough in the Republic of Tonga", "test-cough-tonga", 80,
     "There is an outbreak of test cough in Tonga. Cover your mouth when you cough."),
    (1, "Example Rash in Australia", "example-rash-australia", 100,
     "Some travellers to Australia have reported an example rash. See a doctor if you get a rash."),
    (1, "Global Example Disease", "global-example-disease", 200,
     "Example disease is found in many places around the world. Get the example vaccine before you travel. "
     "Country List :  Finland, Kosovo, Taiwan, United Kingdom, including England, Scotland, Wales, and Northern "
     "Ireland Country List :  Finland, Kosovo, Taiwan, United Kingdom, including England, Scotland, Wales, and "
     "Northern Ireland"),
    (2, "Sample Fever in Africa", "sample-fever-africa", 300,
     "There are outbreaks of sample fever in several countries in Africa. "
     "Country List :  South Africa, Lesotho, Testland"),
    (1, "Example Chills in Atlantis", "example-chills-atlantis", 400,
     "Example chills have been reported in Atlantis. Keep warm."),
)


# (title, hours before the start, NaTHNaC-shaped words). Every word made up.
THP_REPORTS = (
    ("Example Fever in Greece", 10,
     "As of 1 December, a made-up number of example fever cases have been reported in parts of Greece. "
     "Please see our made-up article for further details on example fever."),
    ("Made-up Pox in Norway", 20, "Made-up pox cases continue to be reported in Norway. Wash your hands often."),
    ("Sample Flu in Fiji", 40, "Sample flu cases are rising in Fiji. Check your made-up vaccines before you go."),
    ("Test Rash in Netherlands", 60, "A small cluster of test rash has been reported in the Netherlands."),
    ("Example Cough in Atlantis", 70, "Example cough has been reported in Atlantis."),
    ("Old Example Fever in Finland", (REPORT_DAYS + 5) * 24, "An old made-up report that is too old to be shown."),
)
_LONG = (" Health officials in the made-up ministry continue to follow the situation closely, and test teams "
         "have been sent to the affected areas to look for further cases. Travellers are asked to take the usual "
         "made-up precautions, to wash their hands often and to see a doctor if they feel unwell after they "
         "return. More made-up words follow here that will never fit in the extract.")
# (DonId, title, override title or None, hours before the start, WHO-shaped words). Every word made up.
WHO_NEWS = (
    ("2026-DON901", "Example Fever - Greece", None, 15,
     "Example fever cases have been reported to the made-up office in Greece." + _LONG),
    ("2026-DON900", "Example Fever- Greece", None, 300,
     "An earlier made-up report of example fever in Greece." + _LONG),
    ("2026-DON902", "Made-up Pox, Kosovo and Taiwan", "Made-up Pox - Kosovo and Taiwan", 25,
     "Made-up pox has been reported in Kosovo and Taiwan." + _LONG),
    ("2026-DON903", "Test Cough - Global", None, 45, "Test cough is reported in many made-up places." + _LONG),
    ("2026-DON904", "Sample Chills - WHO African Region", None, 55,
     "Sample chills are reported across a made-up region." + _LONG),
    ("2026-DON905", "Example Rash \u2013 Example Island", None, 65, "Example rash is reported on a made-up island." + _LONG),
    # A yearly report, not an outbreak (its last part is a year): left out by the reader, as WHO's own would be.
    ("2026-DON906", "Example Activities \u2013 2025", None, 75, "A made-up yearly report of example activities." + _LONG),
)


def _square(lon: float, lat: float, size: float) -> list:
    return [[round(lon - size, 4), round(lat - size, 4)], [round(lon + size, 4), round(lat - size, 4)],
            [round(lon + size, 4), round(lat + size, 4)], [round(lon - size, 4), round(lat + size, 4)],
            [round(lon - size, 4), round(lat - size, 4)]]


def made_up(source_id: str, start: float) -> dict[str, dict]:
    """The made-up hazards, by id; `start` is when the layer first came on."""
    def one(own, kind, title, severity, lat, lon, hours_ago, **rest):
        return hazard(source_id, own, kind, title=title, severity=severity, lat=lat, lon=lon,
                      time=start - hours_ago * HOUR, link=f"{SITE}{own}", credit="Made-up hazards",
                      credit_link=None, **rest)
    found = [
        one("quake-1", "earthquake", "M 7.2 earthquake", 3, 38.1, 142.9, 2, place="Off the east coast of Honshu",
            facts=[("Magnitude", "7.2 (mww)"), ("Depth", "24 km"),
                   ("Damage estimate (PAGER)", "Orange: significant damage likely")], alert=True),
        one("quake-2", "earthquake", "M 6.3 earthquake", 2, -17.8, 179.9, 5, place="Fiji Islands, by the 180 degree line",
            facts=[("Magnitude", "6.3 (mww)"), ("Depth", "560 km")], alert=True),
        one("quake-3", "earthquake", "M 4.1 earthquake", 1, 36.2, -117.9, 1, place="Central California",
            facts=[("Magnitude", "4.1 (ml)"), ("Depth", "8 km")]),
        one("quake-4", "earthquake", "M 3.0 earthquake", 1, 64.0, -21.5, 3, place="Iceland",
            facts=[("Magnitude", "3.0 (ml)"), ("Depth", "5 km")]),
        one("storm-1", "storm", "Typhoon Example", 3, 15.2, -178.6, 1,
            facts=[("Wind", "110 knots (204 km/h)"), ("Reported by", "Made-up warning centre")],
            track=[[176.0, 12.0], [177.5, 12.9], [179.0, 13.8], [180.6, 14.5], [181.4, 15.2]], alert=True),
        one("storm-2", "storm", "Tropical Storm Sample", 1, 22.0, -61.0, 3,
            facts=[("Wind", "45 knots (83 km/h)")], track=[[-55.0, 19.0], [-57.5, 20.1], [-59.4, 21.2], [-61.0, 22.0]]),
        one("fire-1", "wildfire", "Wildfire in the Hills", 3, 39.4, -121.1, 20,
            facts=[("Burnt area", "120,000 acres (486 km²)")]),
        one("fire-2", "wildfire", "Wildfire by the Coast", 1, -33.9, 151.0, 30,
            facts=[("Burnt area", "800 acres (3 km²)")]),
        one("volcano-1", "volcano", "Sample Volcano, Kamchatka", 2, 56.1, 160.6, 48),
        one("volcano-2", "volcano", "Example Volcano, Aleutian Islands", 2, 52.1, -179.4, 60),
        one("flood-1", "flood", "Floods in the River Valley", 2, 23.7, 90.4, 40),
        one("ice-1", "ice", "Iceberg A99", 1, -66.0, -60.0, 72, facts=[("Size", "250 square nautical miles")]),
        one("ice-2", "ice", "Iceberg B12", 1, -70.5, 179.5, 96, facts=[("Size", "80 square nautical miles")]),
        one("tornado-1", "tornado", "Tornado Warning", 3, 33.5, -86.8, 0.2, until=start + 2 * HOUR,
            place="Jefferson, AL; Shelby, AL", facts=[("Tornado", "Radar indicated"), ("Areas", "Jefferson, AL; Shelby, AL")],
            area=[[[-87.0, 33.3], [-86.6, 33.3], [-86.5, 33.7], [-86.9, 33.75], [-87.0, 33.3]]], alert=True),
        one("flood-2", "flood", "Flash Flood Warning", 2, 29.8, -95.4, 0.5, until=start + 3 * HOUR,
            place="Harris, TX", facts=[("Areas", "Harris, TX")], area=[_square(-95.4, 29.8, 0.25)]),
        one("flood-3", "flood", "Flood Warning", 1, 51.9, -176.6, 4, until=start + 6 * HOUR,
            place="Aleutian Islands, AK (across the 180 degree line)",
            area=[[[179.0, 51.5], [-178.5, 51.5], [-178.5, 52.4], [179.0, 52.4], [179.0, 51.5]]]),
    ]
    return {record["id"]: record for record in found}


class FakeHazardSource(HazardSource):
    id, label = "fake-hazards", "Test hazards"
    credit, link = "Made-up hazards", ""
    credit_detail = "Made-up earthquakes, storms, fires, volcanoes, floods, ice and warnings for trying the app out."
    period = 10 * 60.0

    def __init__(self):
        super().__init__()
        self.start: float | None = None
        self.arrived: dict[str, dict] = {}

    async def fetch(self, fetcher, now: float) -> None:
        if self.start is None:
            self.start = now
        self.items = {**made_up(self.id, self.start), **self.arrived}

    def arrive(self, now: float, number: int) -> dict:
        record = hazard(self.id, f"arrived-{number}", "earthquake", title="M 7.4 earthquake", severity=3,
                        lat=-21.0 + number, lon=-175.0, time=now, place="Tonga Islands (made up)",
                        facts=[("Magnitude", "7.4 (mww)"), ("Depth", "30 km")], link=f"{SITE}arrived-{number}",
                        credit="Made-up hazards", alert=True)
        self.arrived[record["id"]] = record
        self.items[record["id"]] = record
        return record


def outbreaks_feed(start: float) -> bytes:
    """The made-up notices as an RSS 2.0 document in the CDC's shape (times counted back from `start`)."""
    from email.utils import formatdate
    items = []
    for level, title, slug, hours_ago, words in OUTBREAKS:
        link = f"{SITE}travel/notices/level{level}/{slug}"
        items.append(
            f"<item><title>Level {level} - {escape(title)}</title>"
            f"<description><![CDATA[{words}]]></description><link>{link}</link>"
            f"<pubDate>{formatdate(start - hours_ago * HOUR, usegmt=True)}</pubDate><guid>{link}</guid></item>")
    return ('<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Made-up travel notices</title>'
            f"<link>{SITE}travel/notices</link>{''.join(items)}</channel></rss>").encode("utf-8")


def thp_feed(start: float) -> bytes:
    """The made-up reports as an RSS 2.0 document in TravelHealthPro's shape: no <link>, no <guid>, a
    <lastBuildDate> of the moment asked, dates at midnight."""
    from email.utils import formatdate
    items = []
    for title, hours_ago, words in THP_REPORTS:
        day = (start - hours_ago * HOUR) // 86400 * 86400
        items.append(f"<item><title>{escape(title)}</title><description>{escape(words)}</description>"
                     f"<pubDate>{formatdate(day, usegmt=True)}</pubDate></item>")
    return ('<?xml version="1.0" encoding="UTF-8" ?><rss version="2.0"><channel><title>Made-up reports</title>'
            f"<link>{SITE}</link><lastBuildDate>{formatdate(start, usegmt=True)}</lastBuildDate>"
            f"{''.join(items)}</channel></rss>").encode("utf-8")


def who_list(start: float) -> bytes:
    """The made-up news as JSON in the shape of WHO's (the eight keys asked for)."""
    from datetime import datetime, timezone
    value = []
    for don, title, override, hours_ago, words in WHO_NEWS:
        when = datetime.fromtimestamp(start - hours_ago * HOUR, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        value.append({"DonId": don, "UrlName": don, "Title": title, "OverrideTitle": override or title,
                      "UseOverrideTitle": override is not None, "PublicationDate": when, "LastModified": when,
                      "Summary": words})
    return json.dumps({"@odata.context": f"{SITE}api/$metadata", "value": value}).encode("utf-8")


async def fake_outlines():
    """The made-up countries of --source fake, when no loader was handed over (tests)."""
    from ..countries import FAKE_FILE, _read
    from ..countrycard import CountryShapes
    return CountryShapes(await asyncio.to_thread(_read, FAKE_FILE))


class FakeOutbreaks(CdcNotices):
    """Made-up outbreaks, read by the real source's reader from a made-up feed; nothing is asked or kept."""
    id, label = "fake-outbreaks", "Test outbreaks"
    credit, link = "Made-up outbreaks", ""
    credit_detail = "Made-up disease outbreak notices, in the shape of the CDC's travel health notices, for trying the app out."
    hosts = page_hosts = OUTBREAK_HOSTS
    notice_credit, notice_credit_link = "Made-up outbreaks", None

    def __init__(self, outlines=None):
        super().__init__(None, outlines or fake_outlines)
        self.start: float | None = None

    async def fetch(self, fetcher, now: float) -> None:
        if self.start is None:
            self.start = now
        await self.take_body(outbreaks_feed(self.start), now)


class FakeThpOutbreaks(ThpOutbreaks):
    """Made-up reports in TravelHealthPro's shape, read by its real reader; nothing is asked or kept."""
    id, label = "fake-thp", "Test outbreak reports (UK shape)"
    credit, link = "Made-up reports", ""
    credit_detail = "Made-up disease outbreak reports, in the shape of TravelHealthPro's, for trying the app out."
    licence = licence_link = None
    hosts = page_hosts = OUTBREAK_HOSTS
    page = f"{SITE}outbreaks"
    notice_credit, notice_credit_link = "Made-up reports", None

    def __init__(self, outlines=None):
        super().__init__(None, outlines or fake_outlines)
        self.start: float | None = None

    async def fetch(self, fetcher, now: float) -> None:
        if self.start is None:
            self.start = now
        await self.take_body(thp_feed(self.start), now)


class FakeWhoDon(WhoDon):
    """Made-up outbreak news in WHO's shape, read by its real reader; opt-in as WHO's; nothing asked or kept."""
    id, label = "fake-who", "Test outbreak news (WHO shape)"
    credit, link = "Made-up outbreak news", ""
    credit_detail = "Made-up disease outbreak news, in the shape of WHO's, for trying the app out."
    hosts = page_hosts = OUTBREAK_HOSTS
    item_page = f"{SITE}emergencies/disease-outbreak-news/item/"
    notice_credit, notice_credit_link = "Made-up outbreak news", None

    def __init__(self, outlines=None):
        super().__init__(None, outlines or fake_outlines)
        self.start: float | None = None

    async def fetch(self, fetcher, now: float) -> None:
        if self.start is None:
            self.start = now
        await self.take_body(who_list(self.start), now)


class FakeHazards(HazardsStore):
    """The store with the made-up sources; its open route notes the address and opens nothing."""
    opens = False

    def __init__(self, fetcher=None, switched_off=(), outlines=None, switched_on=()):
        super().__init__([FakeHazardSource(), FakeOutbreaks(outlines), FakeThpOutbreaks(outlines),
                          FakeWhoDon(outlines)], fetcher=fetcher, switched_off=switched_off,
                         switched_on=switched_on)
        self.opened: list[str] = []
        self._arrivals = 0

    def arrive(self) -> dict | None:
        """The test route: one strong made-up earthquake arrives now (only while the layer is on)."""
        if not self.running:
            return None
        source = next(source for source in self.sources if source.id == FakeHazardSource.id)
        if source.start is None or source.id in self._off:
            return None
        self._arrivals += 1
        record = source.arrive(self._clock(), self._arrivals)
        self._took(source, self._clock())
        self._look()
        return record
