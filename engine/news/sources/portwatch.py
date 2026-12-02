"""IMF PortWatch: how many ships a day pass the main chokepoints, and what
MAATS works out from that.

    GET https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/
          Daily_Chokepoints_Data/FeatureServer/0/query
          ?where=portid IN ('chokepoint1', ...) AND date >= DATE '2026-11-15' AND date <= DATE '2026-12-02'
          &outFields=date,portid,n_total&orderByFields=date DESC&resultRecordCount=400&f=json
    -> {"features": [{"attributes": {"date": "2026-11-29", "portid": "chokepoint1", "n_total": 41}}, ...]}

Asked on 2 December 2026 with the plain name: the query above for the Suez
Canal answered 200, application/json, 3.2 kB in 3.4 s; the newest day was
29 November (41 ships; 36 and 38 on the two days before), so the counts are
about two to three days behind. The list of chokepoints
(PortWatch_chokepoints_database, 28 of them, asked once) gave the ids and the
positions written below.

Two requests a day, never more: the last 18 days of the twelve chokepoints
below, and the same seven days a year before (364 days back, so that the
weekdays match). Always filtered by chokepoint and by date, a few hundred
rows; never a bulk download.

Terms (https://www.imf.org/en/about/copyright-and-terms, quoted in
docs/research/news.md): the data may be used and derived from if it appears
"accurately with attribution to the IMF as the source"; "If material
transformation occurs, it must be stated explicitly"; "The IMF prohibits
bulk download of information by automated technology without explicit
permission". So every item carries the IMF's credit, the date of the data,
and the words that the comparison is MAATS's own.

What MAATS says, per chokepoint: the average of 7 days counted, against the
same 7 days a year before. The NEWEST day PortWatch lists is always left
out: on the day of the trial the Bosporus stood at 1 ship for its newest day
(every other day of the fortnight: 21 to 69), a day still being counted, and
that one day pushed the comparison from "49 % below" to "58 % below". The
item's text names the days counted and the day left out.

    under 50 % of it   severity 3 (severe), on the map
    under 70 % of it   severity 2 (warning), on the map
    anything else      severity 0: a plain fact in the list
"""

import json
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlencode

from ...cameras.base import SourceError
from ..base import NewsSource
from ..model import NewsItem

API = ("https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/"
       "Daily_Chokepoints_Data/FeatureServer/0/query")
MAX_BYTES = 4 * 1024 * 1024
DAYS = 7                            # the days averaged
MIN_DAYS = 5                        # fewer days with a count than this: no item
LOOK_BACK_DAYS = 18                 # how far back the newest counts are looked for
YEAR_DAYS = 364                     # "a year before", weekdays matching
WARNING_SHARE = 0.70                # under this share of last year's: severity 2
SEVERE_SHARE = 0.50                 # under this: severity 3
ABOUT_THE_SAME = 0.10               # within this of last year's: "about the same"
CREDIT = "Source: International Monetary Fund, PortWatch. The comparison is calculated by Planitir - MAATS."

# PortWatch's id -> (the name MAATS shows, lat, lon). Positions as PortWatch's own table gives them.
CHOKEPOINTS = {
    "chokepoint1": ("Suez Canal", 30.5933, 32.4369),
    "chokepoint2": ("Panama Canal", 9.1205, -79.7672),
    "chokepoint3": ("Bosporus", 41.1693, 29.0915),
    "chokepoint4": ("Bab el-Mandeb", 12.7886, 43.3495),
    "chokepoint5": ("Strait of Malacca", 1.5170, 102.6651),
    "chokepoint6": ("Strait of Hormuz", 26.2969, 56.8598),
    "chokepoint7": ("Cape of Good Hope", -34.9273, 20.8827),
    "chokepoint8": ("Strait of Gibraltar", 35.9423, -5.7549),
    "chokepoint9": ("Dover Strait", 51.0302, 1.5058),
    "chokepoint10": ("Oresund", 55.5078, 12.8508),
    "chokepoint11": ("Taiwan Strait", 24.7235, 119.8314),
    "chokepoint12": ("Korea Strait", 34.1308, 129.2092),
}


def sentence(name: str, now_average: float, share: float | None) -> str:
    """The plain fact, e.g. "Suez Canal: 31 ships a day last week, 45 % below
    the same week a year ago"."""
    start = f"{name}: {_ships(round(now_average))} a day last week"
    if share is None:
        return start
    if abs(share - 1.0) <= ABOUT_THE_SAME:
        return f"{start}, about the same as a year ago"
    percent = round(abs(share - 1.0) * 100)
    return f"{start}, {percent} % {'below' if share < 1.0 else 'above'} the same week a year ago"


def _ships(count: int) -> str:
    return "1 ship" if count == 1 else f"{count} ships"


def _words(day: date) -> str:
    """29 Nov 2026"""
    return f"{day.day} {day:%b %Y}"


def severity_of(share: float | None) -> int:
    if share is None:
        return 0
    if share < SEVERE_SHARE:
        return 3
    if share < WARNING_SHARE:
        return 2
    return 0


def _day(value) -> date | None:
    """PortWatch writes days as "2026-11-29" (older layers as milliseconds)."""
    if isinstance(value, str):
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return datetime.fromtimestamp(value / 1000.0, timezone.utc).date()
        except (OverflowError, OSError, ValueError):
            return None
    return None


def read_counts(body: bytes) -> dict[str, dict[date, int]]:
    """chokepoint id -> day -> ships, from one answer."""
    try:
        answer = json.loads(body)
    except (ValueError, UnicodeError):
        raise SourceError("the answer is not readable") from None
    if not isinstance(answer, dict) or not isinstance(answer.get("features"), list):
        problem = answer.get("error") if isinstance(answer, dict) else None
        raise SourceError("the service refused the question" if problem else "the answer holds no counts")
    counts: dict[str, dict[date, int]] = {}
    for feature in answer["features"][:5000]:
        row = feature.get("attributes") if isinstance(feature, dict) else None
        if not isinstance(row, dict) or row.get("portid") not in CHOKEPOINTS:
            continue
        day, ships = _day(row.get("date")), row.get("n_total")
        if day is None or isinstance(ships, bool) or not isinstance(ships, (int, float)):
            continue
        if not 0 <= ships <= 5000:
            continue
        counts.setdefault(row["portid"], {})[day] = int(ships)
    return counts


class PortWatch(NewsSource):
    id, label = "portwatch", "IMF PortWatch"
    kind = "chokepoint"
    credit, link = "IMF PortWatch", "https://portwatch.imf.org/"
    credit_detail = ("Chokepoint transit counts. Source: International Monetary Fund, PortWatch. "
                     "The averages and comparisons are calculated by Planitir - MAATS.")
    hosts = ("services9.arcgis.com",)
    link_hosts = ()
    period = 24 * 3600.0
    api = API

    def _question(self, first: date, last: date) -> str:
        ids = ", ".join(f"'{portid}'" for portid in CHOKEPOINTS)
        return self.api + "?" + urlencode({
            "where": f"portid IN ({ids}) AND date >= DATE '{first.isoformat()}' "
                     f"AND date <= DATE '{last.isoformat()}'",
            "outFields": "date,portid,n_total", "orderByFields": "date DESC",
            "returnGeometry": "false", "resultRecordCount": 400, "f": "json"})

    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        today = datetime.fromtimestamp(now, timezone.utc).date()
        answer = await fetcher.get(self._question(today - timedelta(days=LOOK_BACK_DAYS), today),
                                   self.hosts, max_bytes=MAX_BYTES, accept="application/json")
        recent = read_counts(answer.body)
        newest = max((day for days in recent.values() for day in days), default=None)
        if newest is None:
            raise SourceError("the answer holds no counts for the last days")
        oldest = min(day for days in recent.values() for day in days)
        before: dict[str, dict[date, int]] = {}
        try:
            answer = await fetcher.get(
                self._question(oldest - timedelta(days=YEAR_DAYS), newest - timedelta(days=YEAR_DAYS)),
                self.hosts, max_bytes=MAX_BYTES, accept="application/json")
            before = read_counts(answer.body)
        except SourceError:
            pass                    # without last year the counts are still a fact worth showing
        return self.work_out(recent, before, now)

    def work_out(self, recent: dict, before: dict, now: float) -> list[NewsItem]:
        """One item per chokepoint: MAATS's own sentence about the counts."""
        items = []
        for portid, (name, lat, lon) in CHOKEPOINTS.items():
            days = recent.get(portid) or {}
            if not days:
                continue
            # The newest day listed is often still being counted: it is never used.
            newest = max(days)
            last = newest - timedelta(days=1)
            window = [last - timedelta(days=back) for back in range(DAYS)]
            counted = [days[day] for day in window if day in days]
            if len(counted) < MIN_DAYS:
                continue
            average = sum(counted) / len(counted)
            then_days = before.get(portid) or {}
            then = [then_days[day - timedelta(days=YEAR_DAYS)] for day in window
                    if day - timedelta(days=YEAR_DAYS) in then_days]
            then_average = sum(then) / len(then) if len(then) >= MIN_DAYS else None
            share = average / then_average if then_average else None
            first = min(day for day in window if day in days)
            lines = [f"Last {len(counted)} days counted: {_ships(round(average))} a day on average "
                     f"({sum(counted)} in all).",
                     f"Days counted: {_words(first)} to {_words(last)}."]
            if then_average is not None:
                lines.append(f"The same days a year before: {_ships(round(then_average))} a day on average.")
            else:
                lines.append("No counts of a year before to compare with.")
            lines.append(f"Left out: {_words(newest)}, the newest day PortWatch lists "
                         f"({_ships(days[newest])} so far). "
                         "The newest day is often still being counted.")
            lines.append("PortWatch estimates these counts from ships' position signals; the newest "
                         "days are a few days behind and may still be revised.")
            end_of_day = datetime(last.year, last.month, last.day, tzinfo=timezone.utc).timestamp() + 86400.0
            items.append(NewsItem(
                kind="chokepoint", source_id=self.id, source="IMF PortWatch", key=portid,
                title=sentence(name, average, share), published=min(end_of_day, now),
                tags=["chokepoint"], severity=severity_of(share), lat=lat, lon=lon, place=name,
                located="fixed", link=None, text="\n".join(lines), credit=CREDIT,
                credit_link=self.link, data_date=last.isoformat()))
        return items
