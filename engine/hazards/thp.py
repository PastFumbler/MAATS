"""Disease outbreaks: the outbreak reports of TravelHealthPro, the website of
the UK's National Travel Health Network and Centre (NaTHNaC), a service
commissioned by the UK Health Security Agency.

    GET https://travelhealthpro.org.uk/rss-outbreaks.php
        User-Agent: MAATS/<version> (desktop tracker)
        Accept: application/rss+xml, application/xml;q=0.9, */*;q=0.1
    -> RSS 2.0, its 20 latest outbreak reports (made up here, in the real shape):
        <lastBuildDate>Wed, 16 Dec 2026 00:20:47 +0000</lastBuildDate>
        <item>
          <title>Example Fever in Testland</title>
          <description>As of 14 November 2026, 1,234 cases of example fever have been reported ...</description>
          <pubDate>Tue, 15 Dec 2026 00:00:00 +0000</pubDate>
        </item>

Asked on 16 December 2026: 200, 20 reports in 10 kB (2.7 kB as sent,
compressed), "application/xml", with no ETag and no Last-Modified; it
answered 200 to an If-Modified-Since. Its <lastBuildDate> changes often (it
is not the reports' date), so the body changes often: what decides "the same answer"
is the SHA-256 of the reports as read (engine/hazards/notices.py). Asked
every 6 hours at most, only while the Hazards layer is on and this source is
switched on; one request a round. Its robots file lets every program in
(only a few search pages are kept out; no crawl delay).

The items have no <link> and no <guid>: the only page ever opened for a UK
report is the Outbreak surveillance page (PAGE), in the PC's own browser.
A title is "<disease> in <where>"; <pubDate> is a date (always midnight),
not a moment: a report without one that can be read is left out (no date is
made up). A report is a dated update, not a notice in force: one shows
while it is in the latest answer and is at most REPORT_DAYS old; NaTHNaC's
reports of the same disease for the same place are folded into the newest.
NaTHNaC publishes no levels: its reports have none (never one made up).
Its words, its case and death counts included, are shown as written.

Terms (https://travelhealthpro.org.uk/about.php, 16 December 2026): "All
content on this website is available under the Open Government License
v3.0 except where otherwise stated." Credited as the licence asks: "Contains
public sector information licensed under the Open Government Licence v3.0."
with a link to the licence, and nothing suggests endorsement.

The last good list is kept in the data folder's hazards\\thp-outbreaks.json
(the reports as read, never the raw answer).
"""

import hashlib
import logging
import re

from ..cameras.base import SourceError
from ..news.feeds import read_feed
from .base import text
from .notices import (FIRST_YEAR, LAST_YEAR, REPORT_DAYS, TITLE_MOST, Agency, NoticeSource, kept_common,
                      summary_of, where_after_in)

log = logging.getLogger(__name__)

URL = "https://travelhealthpro.org.uk/rss-outbreaks.php"
HOSTS = ("travelhealthpro.org.uk",)
PAGE = "https://travelhealthpro.org.uk/outbreaks"
MAX_BYTES = 256 * 1024              # 10 kB seen
ITEMS_READ_MOST = 100
SLUG_MOST = 56
LICENCE = "Open Government Licence v3.0"
LICENCE_LINK = "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
UK_AGENCY = Agency("uk-thp", "TravelHealthPro (UK)", {})
_SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def slug_of(title: str) -> str:
    """A report's id from its title (it has no other): [a-z0-9-], at most SLUG_MOST characters (a longer one
    is cut, with 8 letters of a hash of the whole title)."""
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "report"
    if len(slug) > SLUG_MOST:
        digest = hashlib.sha1(title.encode("utf-8")).hexdigest()[:8]
        slug = slug[:SLUG_MOST - 9].rstrip("-") + "-" + digest
    return slug


def core_of(entry, page: str = PAGE) -> dict | None:
    """What one <item> says, checked (None when it cannot be used: no title, or no date that can be read)."""
    title = text(entry.title, TITLE_MOST)
    if not title:
        return None
    when = entry.published if isinstance(entry.published, (int, float)) else None
    if when is None or not FIRST_YEAR <= when < LAST_YEAR:
        log.info("TravelHealthPro report %r has no date that can be read: it is left out", title[:60])
        return None
    return {"slug": slug_of(title), "level": None, "title": title, "summary": summary_of(entry.text or ""),
            "time": float(when), "named": [], "named_more": 0, "link": page}


def parse(body: bytes, page: str = PAGE) -> tuple[list[dict], int]:
    """(the reports read, how many items could not be read). Raises SourceError when it is not the feed; the
    same title twice: the newer."""
    if not isinstance(body, bytes) or (b"<item" not in body and b"<channel" not in body):
        raise SourceError("its answer is not the outbreak reports feed")
    cores: dict[str, dict] = {}
    unreadable = 0
    for entry in read_feed(body, with_text=True, most=ITEMS_READ_MOST):
        try:
            core = core_of(entry, page)
        except (TypeError, ValueError, KeyError, AttributeError):
            core = None
        if core is None:
            unreadable += 1
            continue
        held = cores.get(core["slug"])
        if held is None or core["time"] > held["time"]:
            cores[core["slug"]] = core
    return list(cores.values()), unreadable


class ThpOutbreaks(NoticeSource):
    id, label = "thp-outbreaks", "UK TravelHealthPro outbreak reports"
    credit, link = "TravelHealthPro (UK)", PAGE
    credit_detail = ("Disease outbreak reports: TravelHealthPro, the website of the National Travel Health Network "
                     "and Centre (NaTHNaC), a service commissioned by the UK Health Security Agency. Contains public "
                     "sector information licensed under the Open Government Licence v3.0. NaTHNaC gives no levels; "
                     "its reports are shown in its own words. Not endorsed by NaTHNaC or the UK Health Security "
                     "Agency.")
    licence, licence_link = LICENCE, LICENCE_LINK
    hosts = page_hosts = HOSTS
    url = URL
    max_bytes = MAX_BYTES
    page = PAGE
    notice_credit, notice_credit_link = "TravelHealthPro (NaTHNaC, UK)", PAGE
    agency = UK_AGENCY
    style = "uk"
    report_days = REPORT_DAYS
    fold = True
    word = "report"

    def parse(self, body: bytes) -> tuple[list[dict], int]:
        return parse(body, self.page)

    def where(self, title: str):
        return where_after_in(title)

    def core_ok(self, record) -> dict | None:
        core = kept_common(record, self.page_hosts)
        if core is None or core["link"] != self.page or not _SLUG.match(core["slug"]):
            return None
        if len(core["slug"]) > SLUG_MOST or core["level"] is not None or core["named"]:
            return None
        return core
