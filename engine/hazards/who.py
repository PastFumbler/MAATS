"""Disease outbreaks: the Disease Outbreak News of the World Health
Organization (WHO). OFF at start: switched on by the user only (the
setting `hazards_opt_in`), because WHO allows extracts for private study.

    GET https://www.who.int/api/news/diseaseoutbreaknews?$select=DonId,UrlName,Title,OverrideTitle,
        UseOverrideTitle,PublicationDate,LastModified,Summary&$orderby=PublicationDate%20desc&$top=20
        User-Agent: MAATS/<version> (desktop tracker)
        Accept: application/json
    -> WHO's own JSON (OData), its 20 newest outbreak news (made up here, in the real shape):
        {"@odata.context": "...", "value": [
          {"DonId": "2026-DON999", "UrlName": "2026-DON999", "UseOverrideTitle": true,
           "Title": "Example fever - Testland", "OverrideTitle": "Example fever - Testland",
           "PublicationDate": "2026-12-04T20:27:07Z", "LastModified": "2026-12-04T20:29:23Z",
           "Summary": "Plain text, 1,000 to 3,000 characters ..."}, ...]}

Asked on 16 December 2026: 200, 20 items in 40 kB (11 kB as sent,
compressed), with no ETag and no Last-Modified. Asked every 6 hours at most,
only while the Hazards layer is on and this source is switched on (it is
off until the user switches it on); one request a round. Its robots file
names many programs to keep out and has no rule for all programs nor for
this app: the address asked is allowed.

A news item is a dated report, not a notice in force: one shows while it is
in the latest answer and is at most REPORT_DAYS old, and WHO's items of the
same disease for the same place are folded into the newest. WHO gives no
levels: none is shown or made up. The title is "<disease> - <where>" (an en
dash, or a dash glued to the word before): the words after its last dash
say where ("Global": worldwide; "WHO African Region": a region). An item
whose last part is only a year ("... Activities - 2025") is a yearly report,
not an outbreak: it is left out (not counted as unreadable). The title shown
is OverrideTitle when UseOverrideTitle is true.

Terms (https://www.who.int/about/policies/copyright-notice, 16 December
2026): "Extracts of the information in the web site may be reviewed,
reproduced or translated for research or private study but not for sale or
for use in conjunction with commercial purposes." and "Any use of
information in the web site should be accompanied by an acknowledgment of
WHO as the source, citing the uniform resource locator (URL) of the
article." So: off at start, labelled "private study only"; only the title,
the date, the place and an extract of at most 300 characters (cut at the end
of a sentence) are kept, each with its article's address cited (`cite`),
nothing reworded, nothing handed to any model. Nothing more of an article is
read; its page opens in the PC's own browser only.

The last good list is kept in the data folder's hazards\\who-don.json.
"""

import json
import logging
import re

from ..cameras.base import SourceError
from .base import iso_time, link_ok, text
from .diseases import who_split
from .notices import (FIRST_YEAR, LAST_YEAR, REPORT_DAYS, TITLE_MOST, Agency, NoticeSource, kept_common,
                      place_words, summary_of)

log = logging.getLogger(__name__)

URL = ("https://www.who.int/api/news/diseaseoutbreaknews?$select=DonId,UrlName,Title,OverrideTitle,"
       "UseOverrideTitle,PublicationDate,LastModified,Summary&$orderby=PublicationDate%20desc&$top=20")
HOSTS = ("www.who.int",)
PAGE = "https://www.who.int/emergencies/disease-outbreak-news"
ITEM_PAGE = PAGE + "/item/"
MAX_BYTES = 1024 * 1024             # 40 kB seen
ITEMS_READ_MOST = 50
WHO_AGENCY = Agency("who", "WHO", {})
_DON_ID = re.compile(r"^\d{4}-DON\d{1,5}$")
# The last part of an article's address: its DonId, or (seen once) words of its title.
_URL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,119}$")
_SLUG = re.compile(r"^\d{4}-don\d{1,5}$")
_YEAR = re.compile(r"^\d{4}$")


def title_of(item: dict) -> str | None:
    """OverrideTitle when UseOverrideTitle is true and it has words, else Title."""
    if item.get("UseOverrideTitle") is True:
        title = text(item.get("OverrideTitle"), TITLE_MOST)
        if title:
            return title
    return text(item.get("Title"), TITLE_MOST)


def where_of(title: str) -> tuple[str, str, list[str]]:
    """(scope, where, keys): the words after the title's last dash; a title without one: unplaced."""
    split = who_split(title)
    return place_words(split[1]) if split else ("unplaced", "", [])


def is_yearly(item) -> bool:
    """An item whose title's last part is only a year: a yearly report of WHO's, not an outbreak."""
    title = title_of(item) if isinstance(item, dict) else None
    split = who_split(title) if title else None
    return split is not None and _YEAR.match(split[1].strip()) is not None


def core_of(item, item_page: str = ITEM_PAGE, hosts=HOSTS) -> dict | None:
    """What one item says, checked (None when it cannot be used)."""
    if not isinstance(item, dict):
        return None
    don, name = item.get("DonId"), item.get("UrlName")
    if not isinstance(don, str) or not _DON_ID.match(don) or not isinstance(name, str) or not _URL_NAME.match(name):
        return None
    link = link_ok(item_page + name, hosts)
    title = title_of(item)
    when = iso_time(item.get("PublicationDate"))
    if link is None or not title:
        return None
    if when is None or not FIRST_YEAR <= when < LAST_YEAR:
        log.info("WHO news %s has no date that can be read: it is left out", don)
        return None
    # The extract: the plain text of its summary (any markup taken out), cut at the end of a sentence.
    summary = summary_of(text(item.get("Summary"), 4000) or "")
    return {"slug": don.lower(), "level": None, "title": title, "summary": summary, "time": float(when),
            "named": [], "named_more": 0, "link": link}


def parse(body: bytes, item_page: str = ITEM_PAGE, hosts=HOSTS) -> tuple[list[dict], int]:
    """(the news read, how many items could not be read). Raises SourceError when it is not the list."""
    try:
        answer = json.loads(body.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError, AttributeError):
        raise SourceError("its answer is not the outbreak news list") from None
    if not isinstance(answer, dict) or not isinstance(answer.get("value"), list):
        raise SourceError("its answer is not the outbreak news list")
    cores: dict[str, dict] = {}
    unreadable = 0
    for item in answer["value"][:ITEMS_READ_MOST]:
        if is_yearly(item):
            continue
        core = core_of(item, item_page, hosts)
        if core is None:
            unreadable += 1
            continue
        held = cores.get(core["slug"])
        if held is None or core["time"] > held["time"]:
            cores[core["slug"]] = core
    return list(cores.values()), unreadable


class WhoDon(NoticeSource):
    id, label = "who-don", "WHO Disease Outbreak News (private study only)"
    credit, link = "WHO", PAGE
    credit_detail = ("Disease Outbreak News of the World Health Organization (WHO): titles, dates, places and short "
                     "extracts only, each with the address of WHO's article. WHO's copyright notice allows extracts "
                     "for research or private study, not for sale or commercial use, with WHO named as the source. "
                     "Switched on, it is for your own private study. Not endorsed by WHO.")
    opt_in = True
    hosts = page_hosts = HOSTS
    url = URL
    max_bytes = MAX_BYTES
    accept = "application/json"
    item_page = ITEM_PAGE
    notice_credit, notice_credit_link = "WHO Disease Outbreak News", PAGE
    agency = WHO_AGENCY
    style = "who"
    cite = True
    report_days = REPORT_DAYS
    fold = True
    word = "report"

    def parse(self, body: bytes) -> tuple[list[dict], int]:
        return parse(body, self.item_page, self.page_hosts)

    def where(self, title: str):
        return where_of(title)

    def core_ok(self, record) -> dict | None:
        core = kept_common(record, self.page_hosts)
        if core is None or not _SLUG.match(core["slug"]) or not core["link"].startswith(self.item_page):
            return None
        if core["level"] is not None or core["named"]:
            return None
        return core
