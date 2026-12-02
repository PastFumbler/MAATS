"""FAA: ground stops and ground delay programmes at US airports, now.

    GET https://nasstatus.faa.gov/api/airport-status-information
    -> XML:
       <AIRPORT_STATUS_INFORMATION>
         <Update_Time>Wed Dec 2 02:15:55 2026 GMT</Update_Time>
         <Delay_type><Name>Ground Delay Programs</Name>
           <Ground_Delay_List><Ground_Delay><ARPT>PHX</ARPT><Reason>low visibility</Reason>
             <Avg>1 hour and 5 minutes</Avg><Max>1 hour and 43 minutes</Max></Ground_Delay>...
         <Delay_type><Name>Ground Stops</Name>
           <Ground_Stop_List><Program><ARPT>..</ARPT><Reason>..</Reason><End_Time>..</End_Time></Program>...
         <Delay_type><Name>Airport Closures</Name> ... <Delay_type><Name>General Arrival/Departure Delay Info</Name> ...

Asked once on 2 December 2026 with the plain name: 200, application/xml,
2.2 kB in 0.8 s: three ground delay programmes (PHX, LAS, SAN), one
departure delay, five "airport closures" and no ground stop. So the shape of
a ground stop above is the one the FAA documents, NOT one seen that day.

What MAATS takes: ground stops and ground delay programmes at the airports
in the table below (the large US passenger and cargo airports). A ground
stop is a notice with a circle at the airport's position. A ground delay
programme is routine (on the day of the trial: 51 minutes on average at
three passenger airports), so it is in the list only, without a circle
(severity 0). The FAA does not say when a programme began; an item's time is
when MAATS first saw it listed. Left out: the "airport closures" (on the
day asked all five were notes for private aircraft, such as "closed to
non-scheduled transient GA aircraft", not closures) and the small
arrival/departure delays.

The answer carries only the airport's three-letter code, so the positions
are the table's (written by hand from general knowledge, like the place list).

Terms: NOT READ. The FAA publishes no terms beside this status service that
could be found; works of the US government are normally in the public
domain. If that turns out wrong, switch the source off with `news_off`.
"""

from ..base import NewsSource
from ..feeds import parse_xml
from ..model import NewsItem, clean_line

URL = "https://nasstatus.faa.gov/api/airport-status-information"
CREDIT = "FAA, National Airspace System status. Not for flight planning."
KEEP_SECONDS = 24 * 3600.0          # a stop still listed after a day is dropped all the same

# code -> (name, lat, lon)
AIRPORTS = {
    "ATL": ("Atlanta", 33.64, -84.43), "ANC": ("Anchorage", 61.17, -150.0),
    "AUS": ("Austin", 30.19, -97.67), "BNA": ("Nashville", 36.12, -86.68),
    "BOS": ("Boston", 42.36, -71.01), "BWI": ("Baltimore/Washington", 39.18, -76.67),
    "CLE": ("Cleveland", 41.41, -81.85), "CLT": ("Charlotte", 35.21, -80.94),
    "CVG": ("Cincinnati/Northern Kentucky", 39.05, -84.67), "DCA": ("Washington National", 38.85, -77.04),
    "DEN": ("Denver", 39.86, -104.67), "DFW": ("Dallas/Fort Worth", 32.9, -97.04),
    "DTW": ("Detroit", 42.21, -83.35), "EWR": ("Newark", 40.69, -74.17),
    "FLL": ("Fort Lauderdale", 26.07, -80.15), "HNL": ("Honolulu", 21.32, -157.92),
    "HOU": ("Houston Hobby", 29.65, -95.28), "IAD": ("Washington Dulles", 38.95, -77.46),
    "IAH": ("Houston Intercontinental", 29.98, -95.34), "IND": ("Indianapolis", 39.72, -86.29),
    "JFK": ("New York JFK", 40.64, -73.78), "LAS": ("Las Vegas", 36.08, -115.15),
    "LAX": ("Los Angeles", 33.94, -118.41), "LGA": ("New York LaGuardia", 40.78, -73.87),
    "MCO": ("Orlando", 28.43, -81.31), "MDW": ("Chicago Midway", 41.79, -87.75),
    "MEM": ("Memphis", 35.04, -89.98), "MIA": ("Miami", 25.8, -80.29),
    "MSP": ("Minneapolis/St. Paul", 44.88, -93.22), "MSY": ("New Orleans", 29.99, -90.26),
    "OAK": ("Oakland", 37.72, -122.22), "ONT": ("Ontario, California", 34.06, -117.6),
    "ORD": ("Chicago O'Hare", 41.98, -87.9), "PDX": ("Portland, Oregon", 45.59, -122.6),
    "PHL": ("Philadelphia", 39.87, -75.24), "PHX": ("Phoenix", 33.43, -112.01),
    "PIT": ("Pittsburgh", 40.49, -80.23), "RDU": ("Raleigh-Durham", 35.88, -78.79),
    "RFD": ("Rockford", 42.2, -89.1), "SAN": ("San Diego", 32.73, -117.19),
    "SAT": ("San Antonio", 29.53, -98.47), "SDF": ("Louisville", 38.17, -85.74),
    "SEA": ("Seattle-Tacoma", 47.45, -122.31), "SFO": ("San Francisco", 37.62, -122.38),
    "SJC": ("San Jose", 37.36, -121.93), "SJU": ("San Juan", 18.44, -66.0),
    "SLC": ("Salt Lake City", 40.79, -111.98), "STL": ("St. Louis", 38.75, -90.37),
    "TEB": ("Teterboro", 40.85, -74.06), "TPA": ("Tampa", 27.98, -82.53),
    "AFW": ("Fort Worth Alliance", 32.99, -97.32), "MCI": ("Kansas City", 39.3, -94.71),
}
# The reasons that are weather, for the second tag.
WEATHER_WORDS = ("thunderstorm", "snow", "ice", "wind", "ceiling", "visibility", "fog", "rain",
                 "tornado", "hurricane", "volcanic", "weather", "storm")


def _local(tag) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _child(element, name: str) -> str:
    for child in element:
        if _local(child.tag) == name:
            return clean_line("".join(child.itertext()), 200)
    return ""


class Faa(NewsSource):
    id, label = "faa", "FAA airport status"
    kind = "alert"
    credit, link = "FAA", "https://nasstatus.faa.gov/"
    credit_detail = "US airport ground stops and delay programmes: Federal Aviation Administration."
    hosts = ("nasstatus.faa.gov",)
    link_hosts = ("nasstatus.faa.gov",)
    period = 30 * 60.0
    url = URL

    def __init__(self):
        super().__init__()
        self._first_seen: dict[str, float] = {}

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        answer = await fetcher.get(self.url, self.hosts, max_bytes=512 * 1024,
                                   accept="application/xml")
        return self.read(answer.body, now)

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        root = parse_xml(body, "answer")
        updated = ""
        for element in root:
            if _local(element.tag) == "Update_Time":
                updated = clean_line("".join(element.itertext()), 60)
        items: dict[str, NewsItem] = {}
        for element in root.iter():
            name = _local(element.tag)
            if name == "Program":           # inside Ground_Stop_List
                item = self._item("stop", element, updated, now)
            elif name == "Ground_Delay":
                item = self._item("delay", element, updated, now)
            else:
                continue
            if item is not None:
                items.setdefault(item.id, item)
            if len(items) >= 60:
                break
        # Forget the airports no longer listed, so that a later stop is a new one.
        listed = {item.key for item in items.values()}
        self._first_seen = {key: seen for key, seen in self._first_seen.items() if key in listed}
        return list(items.values())

    def _item(self, what: str, element, updated: str, now: float) -> NewsItem | None:
        code = _child(element, "ARPT").upper()
        airport = AIRPORTS.get(code)
        if airport is None:
            return None
        name, lat, lon = airport
        reason = _child(element, "Reason") or "no reason given"
        key = f"{what}:{code}"
        first = self._first_seen.setdefault(key, now)
        if now - first > KEEP_SECONDS:
            return None
        if what == "stop":
            title = f"Ground stop at {name} ({code}): {reason}"
            lines = [f"Flights bound for {name} ({code}) are being held on the ground where they are.",
                     f"Reason: {reason}."]
            until = _child(element, "End_Time")
            if until:
                lines.append(f"Expected to last until {until}.")
        else:
            title = f"Ground delay programme at {name} ({code}): {reason}"
            lines = [f"Flights bound for {name} ({code}) are being delayed before they take off.",
                     f"Reason: {reason}."]
            average, longest = _child(element, "Avg"), _child(element, "Max")
            if average:
                lines.append(f"Average delay: {average}." + (f" Longest: {longest}." if longest else ""))
        if updated:
            lines.append(f"As the FAA reported it at {updated}.")
        tags = ["air"] + (["weather"] if any(word in reason.lower() for word in WEATHER_WORDS) else [])
        if what == "stop":
            tags.append("closure")
        return NewsItem(
            kind="alert", source_id=self.id, source="FAA", key=key, title=title,
            published=first, tags=tags, severity=1 if what == "stop" else 0,
            lat=lat, lon=lon, place=f"{name} ({code})",
            located="source", link=self.link, text="\n".join(lines), credit=CREDIT,
            credit_link=self.link, leaves=first + KEEP_SECONDS)
