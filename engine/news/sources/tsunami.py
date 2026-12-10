"""NOAA's two tsunami warning centres: their latest message, at its earthquake.

    GET https://www.tsunami.gov/events/xml/PHEBAtom.xml   (Pacific Tsunami Warning Center, Hawaii)
    GET https://www.tsunami.gov/events/xml/PAAQAtom.xml   (National Tsunami Warning Center, Alaska)
    -> Atom, one <entry> per message:
       <entry><title>60 miles SE of Somewhere I., Alaska</title><updated>2026-12-08T22:21:59Z</updated>
         <geo:lat>51.500</geo:lat><geo:long>176.400</geo:long>
         <summary type="xhtml"><div><strong>Category:</strong> Information<br/> ...
           <a href=".../WEAK53.txt">View bulletin</a></div></summary>
         <id>urn:uuid:...</id>
         <link rel="related" title="CapXML document" href=".../PAAQCAP.xml"/>
         <link rel="alternate" title="Bulletin" href=".../WEAK53.txt"/></entry>

Asked on 9 and 10 December 2026 with the plain name: each 200, text/xml, about
2 kB, one entry, Last-Modified and no ETag; the robots file of www.tsunami.gov
lets programs read /events/xml/. Both are asked every 15 minutes, one after
the other through the one polite queue, each with its own If-Modified-Since:
nearly every answer is "not changed".

An item: "Tsunami warning: <place>" (the category in lower case; "Tsunami
message: <place>" without one), at the message's own position (geo:lat,
geo:long), with NOAA's words as its text (without the "View bulletin" link)
and the bulletin as its link. Severity: a Warning 3; a Watch, an Advisory or
a Threat 2; an Information statement or a Cancellation 0 (in the list
without a circle: the Area button still finds it by its position); anything
else 1. A message older than ALERT_DAYS is not taken at all.

Terms: "The information on National Weather Service (NWS) Web pages are in
the public domain, unless specifically noted otherwise, and may be used
without charge for any lawful purpose so long as you do not: 1) claim it is
your own ..." (weather.gov/disclaimer, read 9 December 2026).
"""

import re

from ...cameras.base import Busy, SourceError
from ..base import NewsSource
from ..feeds import _local, parse_time, parse_xml
from ..model import ALERT_DAYS, NewsItem, clean_line, clean_text

FEEDS = ("https://www.tsunami.gov/events/xml/PHEBAtom.xml", "https://www.tsunami.gov/events/xml/PAAQAtom.xml")
ATOM = "http://www.w3.org/2005/Atom"
GEO = "http://www.w3.org/2003/01/geo/wgs84_pos#"
MAX_ITEMS = 20
MAX_ENTRIES = 60
SEVERITY = {"warning": 3, "watch": 2, "advisory": 2, "threat": 2, "information": 0, "cancellation": 0}
CREDIT = ("NOAA/NWS tsunami warning centre. The title is put together by Planeteer - MAATS from NOAA's "
          "message; the text is NOAA's own.")
_CATEGORY = re.compile(r"Category:\s*([A-Za-z]+)")
_VIEW = re.compile(r"\s*View bulletin\s*$", re.IGNORECASE)


def _number(text, limit: float) -> float | None:
    try:
        value = float((text or "").strip())
    except ValueError:
        return None
    return value if value == value and abs(value) <= limit else None


def _summary_text(element) -> str:
    """The summary as plain lines: a <br/> is a new line, the "View bulletin" link is left out."""
    parts: list[str] = []

    def walk(node) -> None:
        if node.text:
            parts.append(node.text)
        for child in node:
            name = _local(child.tag)
            if name == "br":
                parts.append("\n")
            elif name == "a" and "".join(child.itertext()).strip().lower() == "view bulletin":
                pass
            elif name in ("div", "p", "li"):
                parts.append("\n")
                walk(child)
                parts.append("\n")
            else:
                walk(child)
            if child.tail:
                parts.append(child.tail)

    walk(element)
    # (The words go through clean_text, which reads markup and entities once; ElementTree has decoded
    # the XML's own already, so a "<" left in NOAA's words is taken out with the rest.)
    return _VIEW.sub("", clean_text("".join(parts)))


class Tsunami(NewsSource):
    id, label = "tsunami", "NOAA tsunami warning centres"
    kind = "alert"
    credit, link = "NOAA/NWS", "https://www.tsunami.gov/"
    credit_detail = ("Tsunami messages: NOAA/NWS Pacific Tsunami Warning Center and National Tsunami Warning "
                     "Center (public domain). For what to do where you are, follow your local authorities.")
    hosts = ("www.tsunami.gov",)
    link_hosts = ("www.tsunami.gov",)
    period = 15 * 60.0
    feeds = FEEDS

    def __init__(self):
        super().__init__()
        self._seen: dict[str, tuple[str | None, list[NewsItem]]] = {}    # feed -> (Last-Modified, its items)

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        failures, last = 0, None
        for url in self.feeds:
            modified, _held = self._seen.get(url, (None, []))
            try:
                answer = await fetcher.get(url, self.hosts, modified=modified,
                                           accept="application/atom+xml, application/xml, text/xml")
            except Busy:
                raise                   # asked to slow down: nothing more is asked this round
            except SourceError as error:
                if getattr(error, "status", None) is None:
                    raise               # not reached at all: the other would fare no better
                failures, last = failures + 1, error
                continue
            if answer.changed:
                try:
                    self._seen[url] = (answer.modified, self.read(answer.body, now))
                except SourceError as error:
                    # Unreadable: a failure like any other; that feed keeps its last items, the other is
                    # still asked.
                    failures, last = failures + 1, error
        if failures == len(self.feeds) and last is not None:
            raise last
        oldest = now - ALERT_DAYS * 86400.0
        items = {item.id: item for _modified, held in self._seen.values() for item in held
                 if item.published >= oldest}
        return sorted(items.values(), key=lambda item: -item.published)[:MAX_ITEMS]

    def read(self, body: bytes, now: float) -> list[NewsItem]:
        """The messages of one feed of the last ALERT_DAYS. Raises SourceError when it is not Atom."""
        root = parse_xml(body)
        if _local(root.tag) != "feed":
            raise SourceError("the answer is not an Atom feed")
        items: list[NewsItem] = []
        for entry in root.iter(f"{{{ATOM}}}entry"):
            item = self._item(entry, now)
            if item is not None:
                items.append(item)
            if len(items) >= MAX_ENTRIES:
                break
        return items

    def _item(self, entry, now: float) -> NewsItem | None:
        place = clean_line(entry.findtext(f"{{{ATOM}}}title") or "", 120)
        published = parse_time(entry.findtext(f"{{{ATOM}}}updated"))
        if not place or published is None:
            return None
        if published < now - ALERT_DAYS * 86400.0:
            return None                 # an old message: not taken (it would only come and go again)
        published = min(published, now)
        lat = _number(entry.findtext(f"{{{GEO}}}lat"), 90.0)
        lon = _number(entry.findtext(f"{{{GEO}}}long"), 180.0)
        summary = entry.find(f"{{{ATOM}}}summary")
        text = _summary_text(summary) if summary is not None else ""
        found = _CATEGORY.search(text)
        category = found.group(1).lower() if found else None
        title = f"Tsunami {category}: {place}" if category else f"Tsunami message: {place}"
        link = None
        for one in entry.findall(f"{{{ATOM}}}link"):
            if one.get("rel", "alternate") == "alternate":
                link = self.usable((one.get("href") or "").strip())
                break
        key = (entry.findtext(f"{{{ATOM}}}id") or "").strip()[:200] or link or f"{place} {published:.0f}"
        located = "source" if lat is not None and lon is not None else None
        return NewsItem(
            kind="alert", source_id=self.id, source="NOAA/NWS", key=key, title=title, published=published,
            tags=["weather"], severity=SEVERITY.get(category, 1) if category else 1,
            lat=lat, lon=lon, place=place, located=located, link=link, text=text or None,
            credit=CREDIT, credit_link=self.link, leaves=published + ALERT_DAYS * 86400.0, symbol="tsunami")
