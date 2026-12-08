"""The past of the market figures, for the chart: the readers of the three
services' history files, the checks, the disk, once a day, the back-off, one
fetch for two asks, the EIA page handed over by the ribbon, and the made-up
series of --source fake (docs/ARCHITECTURE.md, "History and the chart").

No network: EIA, the ECB, Frankfurter and the Federal Reserve are played by
a stand-in server on 127.0.0.1. Every price below is made up, in the shape
of the real answers as they were recorded on 2 December 2026.
"""

import asyncio
import io
import json
import math
import zipfile
from datetime import date, datetime, timedelta, timezone

import pytest
from aiohttp import web

from engine import user_agent
from engine.cameras.base import SourceError
from engine.markets import History
from engine.markets import history as history_module
from engine.markets.base import BY_ID, Reading, figure
from engine.markets.fake import FAKE_DAYS, made_up_history
from engine.markets.fed import HISTORY_URL, read_daily_page
from engine.markets.fx import STANDBY_NOTE, read_ecb_history, read_standby
from engine.markets.history import (KEEP_DAYS, MAX_POINTS, NOTE_SEEN, RANGES, answer_of, believe,
                                    cut_off)
from engine.news.sources.oil import read_all_prices, read_prices
from test_markets import (EIA_PATHS, NOW, TODAY, Clock, fetcher, local_markets,  # noqa: F401
                          local_news, service, until)

DAY = 24 * 3600.0
ECB_HIST_PATH = "/stats/eurofxref/eurofxref-hist.zip"
FED_PAGE_PATH = "/releases/h10/summary/jrxwtfb_nb.htm"
STANDBY_PATH = "/v1/"
HISTORY_KEYS = {"id", "range", "short", "name", "unit", "decimals", "points", "first", "last", "from",
                "to", "state", "stale", "via", "checked", "note", "credit", "credit_link", "source",
                "source_id"}


# ------------------------------------------------- made-up answers, real shapes

def eia_week(monday: date, cells) -> str:
    """One row of an EIA history page, as the real page writes it (CR line ends)."""
    friday = monday + timedelta(days=4)
    words = f"{monday.year} {monday:%b}-{monday.day:02d} to {friday:%b}-{friday.day:02d}"
    return ("<tr>\r <td class='B6'>&nbsp;&nbsp;" + words + "</td>\r"
            + "".join(f" <td class='B3'>{cell}</td>\r" for cell in cells) + " </tr>\r")


def eia_history_page(last=("71.20", "71.80", "", "", ""), weeks=320, level=70.0, places=2,
                     spoil=0, last_monday=date(2026, 11, 23)) -> bytes:
    """A whole made-up EIA page: `weeks` weeks of made-up prices up to the
    week of `last_monday`, whose cells are `last`. `spoil` cells of the older
    weeks (spread out) hold something that is no number."""
    rows = []
    first = last_monday - timedelta(weeks=weeks - 1)
    for n in range(weeks - 1):
        cells = []
        for offset in range(5):
            k = n * 5 + offset
            cells.append(f"{level * (1 + 0.07 * math.sin(k / 40)):.{places}f}")
        if n % 3 == 0:
            cells[4] = ""                       # a holiday: no figure
        rows.append(eia_week(first + timedelta(weeks=n), cells))
    for n in range(spoil):
        index = len(rows) - 2 - n * 2
        rows[index] = rows[index].replace("<td class='B3'>", "<td class='B3'>9e2x", 1)
    rows.append(eia_week(last_monday, last))
    return ("<html><body><table width='680'>\r <tr>\r <th class='G'>Week Of</th>\r </tr>\r"
            + "".join(rows) + " </table>\r <br>\r <hr align='left' width='675'>\r</body></html>").encode()


ECB_HEAD = "Date,USD,JPY,BGN,CYP,CZK,DKK,EEK,GBP,HUF,CNY,ZAR,"


def ecb_rows(days=1400, end=date(2026, 12, 1)):
    """(day, USD, JPY, GBP, CNY) per working day, NEWEST first, per ONE euro."""
    rows, day, n = [], end, 0
    while n < days:
        if day.weekday() < 5:
            rows.append((day.isoformat(), f"{1.10 + 0.05 * math.sin(n / 50):.4f}",
                         f"{160 + 10 * math.sin(n / 70):.2f}", f"{0.86 + 0.02 * math.sin(n / 30):.5f}",
                         f"{7.8 + 0.3 * math.sin(n / 60):.4f}"))
            n += 1
        day -= timedelta(days=1)
    return rows


def ecb_csv(rows) -> str:
    lines = [ECB_HEAD] + [f"{day},{usd},{jpy},N/A,N/A,24.357,7.4737,N/A,{gbp},368.55,{cny},18.9137,"
                          for day, usd, jpy, gbp, cny in rows]
    return "\n".join(lines) + "\n"


def zipped(text, name="eurofxref-hist.csv", more=(), method=zipfile.ZIP_DEFLATED) -> bytes:
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w", method) as archive:
        archive.writestr(name, text)
        for extra_name, extra in more:
            archive.writestr(extra_name, extra)
    return packed.getvalue()


ECB_ZIP = zipped(ecb_csv(ecb_rows()))

FED_HEADING = "Nominal Broad Dollar Index - Daily Index"
FED_STAMP = "Mon, 30 Nov 2026 21:15:13 GMT"
FED_MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def fed_row(day: str, cell: str) -> str:
    """One row of the Fed's page of the daily index, as the real page writes it."""
    return (f'<tr>\n<th id="r1" headers="a1"> {day} </th>\n'
            f'<td headers="a2 a1 r1">            {cell}{" " * 50}</td>\n</tr>\n')


def fed_daily_page(rows=None, end=date(2026, 11, 27), days=1400, nd=("2026-11-26",),
                   heading=FED_HEADING) -> bytes:
    """The H.10 release's page of the daily broad index: a site banner on one
    line far longer than a row, the release date, the table's heading, a
    heading row without <tr>, then one row per weekday OLDEST first, the day
    written D-MON-YY ("ND": no figure). `rows` (day, cell) replaces the
    made-up weekdays."""
    if rows is None:
        made, day, n = [], end, 0
        while n < days:
            if day.weekday() < 5:
                words = f"{day.day}-{FED_MONTHS[day.month - 1]}-{day.year % 100:02d}"
                made.append((words, "ND" if day.isoformat() in nd else f"{120 + 3 * math.sin(n / 40):.4f}"))
                n += 1
            day -= timedelta(days=1)
        rows = made[::-1]
    banner = '<div class="banner">' + "On March 31, 2027, ... " * 120 + "</div>"
    return ("\n<!DOCTYPE html>\n<html lang=\"en\">\n<body>\n" + banner + "\n"
            + '<div class="dates">Release Date: Monday, November 30, 2026     </div>\n'
            + f'<h5 class="tablehead">{heading}                                        </h5>\n'
            + '<span class="tableunit">(Higher levels indicate\nU.S. dollar appreciation)</span>\n'
            + '<div data-table-popout="" class="data-table">\n'
            + f'<table class="pubtables" data-sticky-columns="1" title="{heading}">\n'
            + "<thead>\n<th scope=col>Date</th>\n<th scope=col>Rate</th>\n</thead>\n"
            + "".join(fed_row(day, cell) for day, cell in rows)
            + "</table>\n</div>\n<script>var x = 1;</script>\n</body>\n</html>\n").encode()


FED_PAGE = fed_daily_page()


def fed_answer(body: bytes = FED_PAGE, stamp: str = FED_STAMP):
    """The Fed's page: gzipped when asked for, "not modified" to its own
    Last-Modified, no ETag (as recorded on 8 December 2026)."""
    def page(request):
        if request.headers.get("If-Modified-Since") == stamp:
            return web.Response(status=304)
        answer = web.Response(body=body, content_type="text/html", headers={"Last-Modified": stamp})
        answer.enable_compression()
        return answer
    return page


def standby_answer(start=date(2021, 10, 20), end=date(2026, 12, 1)) -> bytes:
    rates, day, n = {}, start, 0
    while day <= end:
        if day.weekday() < 5:
            rates[day.isoformat()] = {"CNY": round(7.1 + 0.2 * math.sin(n / 30), 4),
                                      "EUR": round(0.9 + 0.03 * math.sin(n / 40), 5),
                                      "GBP": round(0.78 + 0.02 * math.sin(n / 20), 5),
                                      "JPY": round(150 + 5 * math.sin(n / 50), 2)}
            n += 1
        day += timedelta(days=1)
    return json.dumps({"amount": 1.0, "base": "USD", "start_date": start.isoformat(),
                       "end_date": end.isoformat(), "rates": rates}).encode()


def tagged(body: bytes, tag: str, stamp="Wed, 25 Nov 2026 13:00:00 GMT", content_type="text/html"):
    """An EIA page: "not modified" to its own ETag together with its Last-Modified."""
    def page(request):
        if request.headers.get("If-None-Match") == tag and request.headers.get("If-Modified-Since") == stamp:
            return web.Response(status=304)
        return web.Response(body=body, content_type=content_type, headers={"ETag": tag, "Last-Modified": stamp})
    return page


def modified_since(body: bytes, stamp="Tue, 01 Dec 2026 14:56:53 GMT", content_type="application/zip"):
    def page(request):
        if request.headers.get("If-Modified-Since") == stamp:
            return web.Response(status=304)
        return web.Response(body=body, content_type=content_type, headers={"Last-Modified": stamp})
    return page


def every_time(body: bytes, content_type="text/csv"):
    return lambda request: web.Response(body=body, content_type=content_type)


def serve_history(service) -> None:
    for name, path in EIA_PATHS.items():
        places = 3 if name in ("diesel", "jet") else 2
        level = {"natgas": 3.0, "diesel": 2.5, "jet": 2.3}.get(name, 70.0)
        last = (f"{level + 0.1:.{places}f}", f"{level + 0.2:.{places}f}", "", "", "")
        service.answers[path] = tagged(eia_history_page(last=last, level=level, places=places), f'"{name}-h"')
    service.answers[ECB_HIST_PATH] = modified_since(ECB_ZIP)
    service.answers[FED_PAGE_PATH] = fed_answer()


def history_for(service, fetcher, folder, clock):
    """The three live sources and their history, every address on the stand-in."""
    news = local_news(service, fetcher, clock)
    store = local_markets(service, news, clock)
    eia, ecb, fed = store.sources
    ecb.history_url = service.base + ECB_HIST_PATH
    ecb.standby_url = service.base + STANDBY_PATH + "{since}..?base=USD&symbols=EUR,GBP,JPY,CNY"
    fed.history_url = service.base + FED_PAGE_PATH
    return store, History(store, folder, clock=clock)


@pytest.fixture
def folder(tmp_path):
    return tmp_path / "home" / "markets" / "history"


# ------------------------------------------------------------------ readers

def test_the_whole_eia_page_is_read_for_the_chart_and_the_ribbon_still_reads_its_tail():
    page = eia_history_page()
    assert len(page) > 40_000
    whole = read_all_prices(page)
    assert whole[0][0] < "2021-01-01" and whole[-2:] == [("2026-11-23", 71.2), ("2026-11-24", 71.8)]
    assert len({day for day, _ in whole}) == len(whole)               # one row per day
    assert all(value is not None for _, value in whole)               # empty cells give nothing
    tail = read_prices(page)
    assert tail[0][0] > whole[0][0] and tail[-1] == ("2026-11-24", 71.8)
    # Something that is no plain number is told as None, for the history to count against the page.
    spoilt = read_all_prices(eia_history_page(spoil=3))
    assert sum(value is None for _, value in spoilt) == 3


def test_the_ecb_history_is_recalculated_per_dollar_newest_first():
    rows = read_ecb_history(zipped(ecb_csv([
        ("2026-12-01", "1.2500", "187.50", "0.90000", "8.7500"),
        ("2026-11-30", "N/A", "186.00", "0.90000", "8.4000"),           # no dollar rate: no day at all
        ("2026-11-27", "1.1000", "N/A", "0.80000", "8.0000"),            # no yen that day
        ("2026-11-26", "1.0000", "9e2", "0.80000", "8.0000")])))         # a yen that is no number
    assert [(day, round(value, 6)) for day, value in rows["usd-eur"]] == [
        ("2026-12-01", 0.8), ("2026-11-27", 0.909091), ("2026-11-26", 1.0)]
    assert [(day, None if value is None else round(value, 4)) for day, value in rows["usd-jpy"]] == [
        ("2026-12-01", 150.0), ("2026-11-26", None)]
    assert rows["usd-gbp"][0] == ("2026-12-01", pytest.approx(0.72))
    assert rows["usd-cny"][0] == ("2026-12-01", pytest.approx(7.0))


@pytest.mark.parametrize("body, why", [
    (b"not a zip at all", "cannot be unpacked"),
    (zipped("Date,USD,\n", name="other.csv"), "not its history file"),
    (zipped(ecb_csv(ecb_rows(5)), more=[("extra.csv", "x")]), "not its history file"),
    (zipped("Day,USD,JPY,GBP,CNY,\n2026-12-01,1,1,1,1,\n"), "not the table of rates"),
    (zipped("Date,USD,JPY,GBP,\n2026-12-01,1.1,160,0.8,\n"), "no column for CNY"),
    (zipped(ECB_HEAD + "\n2026-12-01," + "1" * 3000 + "\n"), "far longer"),
])
def test_an_ecb_file_that_is_not_the_one_expected_is_refused(body, why):
    with pytest.raises(SourceError, match=why):
        read_ecb_history(body)


def test_a_huge_member_is_read_only_as_far_as_the_limit():
    # 6 MB unpacked, a few kB packed: only its first 4 MB are ever unpacked.
    line = "2026-12-01,1.1000,160.00,N/A,N/A,24.357,7.4737,N/A,0.86000,368.55,7.8000,18.9137,\n"
    body = zipped(ECB_HEAD + "\n" + line * (6 * 1024 * 1024 // len(line)))
    assert len(body) < 200_000
    rows = read_ecb_history(body)
    assert 0 < len(rows["usd-eur"]) <= 10_000


def test_the_stand_by_gives_five_years_when_asked_for_them():
    rows = read_standby(standby_answer(), 2000)
    assert len(rows["usd-eur"]) > 1300
    assert len(read_standby(standby_answer())["usd-eur"]) == 120        # the ribbon's own limit stands


def test_the_fed_page_gives_the_daily_broad_index_oldest_first():
    assert HISTORY_URL == "https://www.federalreserve.gov/releases/h10/summary/jrxwtfb_nb.htm"
    assert max(len(line) for line in FED_PAGE.split(b"\n")) > 2000     # the banner: no limit per line
    rows = read_daily_page(FED_PAGE)
    assert rows[0][0] < rows[-1][0] == "2026-11-27"                     # oldest first
    assert len(rows) == 1399                                            # 1,400 weekdays, one of them ND
    assert "2026-11-26" not in {day for day, _ in rows}                 # ND: no figure
    assert all(116 < value < 124 for _, value in rows)
    # The two-digit year, a one-digit day, an empty cell, and the order of the page kept as it is.
    assert read_daily_page(fed_daily_page([("2-JAN-06", "101.4155"), ("3-JAN-06", "  "),
                                           ("4-JAN-06", "100.7558"), ("31-DEC-25", "120.0000")])) == [
        ("2006-01-02", 101.4155), ("2006-01-04", 100.7558), ("2025-12-31", 120.0)]
    # A heading row with <tr> is no row of figures; &nbsp; around a figure is only a space.
    page = fed_daily_page([("27-NOV-26", "&nbsp;123.9881&nbsp;")]).replace(
        b"<thead>", b"<thead><tr><th scope=col>Date</th><th scope=col>Rate</th></tr>")
    assert read_daily_page(page) == [("2026-11-27", 123.9881)]


def test_the_rows_of_the_fed_page_that_cannot_be_read_are_told_for_the_history_to_count():
    rows = read_daily_page(fed_daily_page([
        ("25-NOV-26", "123.5000"),
        ("26-NOV-26", "9e2"),                        # no plain number
        ("31-FEB-26", "123.0000"),                   # no such day
        ("27-XYZ-26", "123.0000"),                   # no such month
        ("2026-11-27", "123.9881"),                  # a day written otherwise
        ("30-NOV-26", "123.7000")]))
    assert rows == [("2026-11-25", 123.5), ("2026-11-26", None), ("", None), ("", None), ("", None),
                    ("2026-11-30", 123.7)]
    # Too many of them, and the history refuses the page as it refused the download before.
    spoilt = [("", None)] * 10 + read_daily_page(FED_PAGE)[-60:]
    with pytest.raises(SourceError, match="does not look like"):
        believe(BY_ID["usd-index"], spoilt, TODAY)


@pytest.mark.parametrize("body, why", [
    (b"", "not the table"),                                             # an empty page
    (b"<html><body>Sorry</body></html>", "not the table"),
    (fed_daily_page(heading="Nominal Advanced Foreign Economies Dollar Index - Daily Index"), "not the table"),
    (fed_daily_page(heading="Nominal Broad Dollar Index - Monthly Index"), "not the table"),
    (FED_PAGE.replace(b"<table", b"<div"), "not the table"),            # the heading, but no table
    (FED_PAGE.replace(b"</table>", b""), "not the table"),              # a table without its end
    (fed_daily_page([]), "no row"),
    (fed_daily_page([("27-NOV-26", "123.9881")]).replace(b"</tr>", b"x" * 3000 + b"</tr>"), "far longer"),
])
def test_a_fed_page_that_is_not_the_table_is_refused(body, why):
    with pytest.raises(SourceError, match=why):
        read_daily_page(body)


# --------------------------------------------------------------- the checks

def days_back(count, value=lambda n: 70.0 + math.sin(n), end=TODAY):
    return [((end - timedelta(days=n)).isoformat(), value(n)) for n in range(count)][::-1]


def test_what_is_believed_of_a_history():
    brent = BY_ID["brent"]
    rows = days_back(100)
    assert believe(brent, rows, TODAY) == [(day, float(value)) for day, value in rows]
    # A second row for a day is not read: the first one stands.
    twice = rows + [(rows[-1][0], 99.0)]
    assert believe(brent, twice, TODAY)[-1] == rows[-1]
    # Days before the cut-off are not counted at all; a day after today is dropped.
    old = [((cut_off(TODAY) - timedelta(days=n + 1)).isoformat(), 500.0) for n in range(50)]
    assert believe(brent, old + rows, TODAY) == believe(brent, rows, TODAY)
    future = believe(brent, rows + [("2026-12-03", 70.0)], TODAY)
    assert future[-1][0] == TODAY.isoformat()
    # Walking from the oldest day, a point further than the swing allows is dropped.
    jumped = rows[:50] + [(rows[50][0], 200.0)] + rows[51:]
    assert rows[50][0] not in {day for day, _ in believe(brent, jumped, TODAY)}


@pytest.mark.parametrize("spoil", [
    lambda rows: [(day, None if n % 10 == 0 else value) for n, (day, value) in enumerate(rows)],   # no numbers
    lambda rows: [(day, 1e9 if n % 10 == 0 else value) for n, (day, value) in enumerate(rows)],    # out of band
    lambda rows: [("2026-02-30" if n % 10 == 0 else day, value) for n, (day, value) in enumerate(rows)],
    lambda rows: [(day, float("nan") if n % 10 == 0 else value) for n, (day, value) in enumerate(rows)],
    lambda rows: [(day, True if n % 10 == 0 else value) for n, (day, value) in enumerate(rows)],
    lambda rows: rows[:19],                                                                        # too few
])
def test_an_answer_that_does_not_look_like_the_figures_is_refused_whole(spoil):
    with pytest.raises(SourceError, match="does not look like"):
        believe(BY_ID["brent"], spoil(days_back(100)), TODAY)


def test_a_few_bad_points_cost_only_those_points():
    rows = days_back(100)
    rows[10] = (rows[10][0], None)
    rows[20] = (rows[20][0], 9999.0)
    kept = believe(BY_ID["brent"], rows, TODAY)
    assert len(kept) == 98


@pytest.mark.parametrize("figure_id, level, odd, why", [
    ("usd-eur", 0.92, {0: 1.5}, "the oldest day wrong but inside the band"),
    ("wti", 60.0, {150: 119.0, 151: 58.0}, "a spike the swing allows, then a fall it does not"),
    ("natgas", 4.0, {150: 23.5, 151: 3.8}, "a spike the swing allows, then a fall it does not"),
    ("natgas", 4.0, {150: 30.0}, "a spike past the swing, then back"),
    ("brent", 70.0, {299: 200.0}, "the newest day wrong"),
])
def test_one_wrong_point_costs_that_point_and_never_the_points_after_it(figure_id, level, odd, why):
    # Found in review: the jump check followed the last point KEPT, so one wrong
    # value at the start (or a spike followed by a fall) refused the whole history.
    rows = [(day, odd.get(n, level)) for n, (day, _) in enumerate(days_back(300))]
    kept = believe(BY_ID[figure_id], rows, TODAY)
    assert len(kept) >= 298, why
    assert kept[-1][0] == TODAY.isoformat() or 299 in odd
    # A lone jump is dropped; a move the swing allows stays.
    if figure_id == "usd-eur":
        assert kept[0] == (rows[1][0], 0.92)
    if odd == {150: 30.0}:
        assert len(kept) == 299 and rows[150][0] not in {day for day, _ in kept}
    elif len(odd) == 2:
        assert len(kept) == 300                             # each step is one the card would take too
    if 299 in odd:
        assert kept[-1] == (rows[298][0], 70.0)


def test_a_move_that_lasts_is_kept_whole():
    # Two days or more at a new level, past the swing from the old one: kept (it is a move, not one wrong day).
    rows = [(day, 3.0 if n < 200 else 20.0) for n, (day, _) in enumerate(days_back(300))]
    assert len(believe(BY_ID["natgas"], rows, TODAY)) == 300


def test_the_answer_cuts_the_range_back_from_the_last_day_held():
    brent = BY_ID["brent"]
    points = [(day, value) for day, value in days_back(KEEP_DAYS + 1, end=date(2026, 11, 24))]
    for range_name, days in RANGES.items():
        made = answer_of(brent, range_name, points, TODAY, via="eia-page", checked=NOW,
                         credit="Source: U.S. Energy Information Administration ({date})",
                         credit_link="https://www.eia.gov/dnav/pet/hist/RBRTED.htm",
                         source="U.S. EIA", source_id="eia-prices")
        assert set(made) == HISTORY_KEYS
        assert made["to"] == made["last"] == "2026-11-24"
        assert made["from"] == (date(2026, 11, 24) - timedelta(days=days)).isoformat()
        assert made["points"][0][0] == made["from"] and made["points"][-1][0] == "2026-11-24"
        assert len(made["points"]) == days + 1 and made["state"] == "ok"
        assert made["credit"] == "Source: U.S. Energy Information Administration (24 Nov 2026)"
    assert RANGES == {"1m": 31, "3m": 92, "1y": 366, "5y": 1827}
    # Values to decimals + 2 places; a range reaching before the first day is partial.
    short = answer_of(brent, "1y", [("2026-11-01", 70.123456), ("2026-11-24", 71.8)], TODAY, via="eia-page",
                      checked=None, credit="x", credit_link=None, source="s", source_id="i")
    assert short["points"] == [["2026-11-01", 70.1235], ["2026-11-24", 71.8]] and short["state"] == "partial"
    empty = answer_of(brent, "1m", [], TODAY, via="none", checked=None, credit="", credit_link=None,
                      source="", source_id="")
    assert (empty["state"], empty["first"], empty["last"], empty["to"]) == ("none", None, None, "2026-12-02")


# ------------------------------------------------------------- the made-up series

def test_the_made_up_series_ends_on_the_figure_and_never_changes():
    reading = Reading(80.25, "2026-11-25", 79.9, "2026-11-24")
    points = made_up_history("brent", reading)
    assert len(points) == FAKE_DAYS + 1 <= MAX_POINTS
    assert points[-1] == ("2026-11-25", 80.25) and points[-2] == ("2026-11-24", 79.9)
    assert points[0][0] == (date(2026, 11, 25) - timedelta(days=FAKE_DAYS)).isoformat()
    # Every calendar day, inside the band and the swing, never flat.
    days = [date.fromisoformat(day) for day, _ in points]
    assert all((b - a).days == 1 for a, b in zip(days, days[1:]))
    believe(BY_ID["brent"], points, date(2026, 11, 25))                  # passes every check
    for range_days in RANGES.values():
        window = [value for _, value in points[-range_days:]]
        assert max(window) > min(window)
    # The k-th day back is the same whatever day the engine started.
    later = made_up_history("brent", Reading(80.25, "2027-03-01", 79.9, "2027-02-28"))
    assert [value for _, value in later] == [value for _, value in points]
    for spec_id in ("wti", "natgas", "diesel", "usd-eur", "usd-gbp", "usd-jpy", "usd-cny", "usd-index"):
        made = made_up_history(spec_id, Reading(BY_ID[spec_id].low * 3, "2026-11-25", None))
        believe(BY_ID[spec_id], made, date(2026, 11, 25))


def test_jet_is_the_made_up_history_shown_in_part():
    points = made_up_history("jet", Reading(2.2, "2026-11-25", None))
    assert points[-1] == ("2026-11-25", 2.2)
    assert points[0][0] == "2026-10-17" and len(points) == 39
    assert "2026-11-24" not in {day for day, _ in points}                # no day just before it


# ------------------------------------------------------------ the history itself

def brent_on_show(store, value=71.8, day="2026-11-24", previous=71.2, previous_day="2026-11-23"):
    """The ribbon's Brent figure, as the news's Brent object would hold it."""
    oil = store.sources[0].brent
    oil.oil = {"brent": value, "previous": previous, "date": day, "credit": "x", "link": None}
    oil.previous_date = previous_day


async def test_nothing_is_asked_until_a_chart_is_and_then_the_whole_page_once(service, fetcher, folder):
    serve_history(service)
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    brent_on_show(store)
    assert service.seen == [] and not folder.exists()
    status, answer = await history.answer("brent", "1y")
    assert status == 200, answer
    assert service.paths() == [EIA_PATHS["brent"]]
    assert service.seen[0].headers["User-Agent"] == user_agent()
    assert "If-None-Match" not in service.seen[0].headers                # nothing held: the whole page
    assert set(answer) == HISTORY_KEYS
    assert (answer["id"], answer["range"], answer["unit"], answer["decimals"]) == ("brent", "1y", "USD/bbl", 2)
    assert (answer["state"], answer["stale"], answer["via"], answer["checked"], answer["note"]) == (
        "ok", False, "eia-page", NOW, None)
    assert answer["points"][-2:] == [["2026-11-23", 71.2], ["2026-11-24", 71.8]]
    assert (answer["last"], answer["to"], answer["from"]) == ("2026-11-24", "2026-11-24", "2025-11-23")
    assert answer["first"] >= cut_off(TODAY).isoformat()
    assert answer["credit"] == "Source: U.S. Energy Information Administration (24 Nov 2026)"
    assert (answer["credit_link"], answer["source"], answer["source_id"]) == (
        "https://www.eia.gov/dnav/pet/hist/RBRTED.htm", "U.S. EIA", "eia-prices")
    # Kept on disk, in the shape of the contract.
    stored = json.loads((folder / "eia-brent.json").read_text(encoding="utf-8"))
    assert (stored["v"], stored["name"], stored["via"], stored["checked"], stored["etag"]) == (
        1, "eia-brent", "eia-page", NOW, '"brent-h"')
    assert stored["modified"] == "Wed, 25 Nov 2026 13:00:00 GMT"
    assert set(stored["series"]) == {"brent"} and stored["series"]["brent"][-1] == ["2026-11-24", 71.8]
    assert not list(folder.glob("*.tmp"))
    # Every range of the same day, and every other ask that day: nobody is asked.
    for range_name in ("1m", "3m", "5y", "1y"):
        status, again = await history.answer("brent", range_name)
        assert status == 200 and again["points"][-1] == ["2026-11-24", 71.8]
    clock.now += DAY - 60
    await history.answer("brent", "5y")
    assert len(service.seen) == 1
    # A day later: asked "only if changed", with both validators; a 304 makes it fresh again.
    clock.now += 120
    status, again = await history.answer("brent", "1y")
    assert status == 200 and len(service.seen) == 2
    assert service.seen[1].headers["If-None-Match"] == '"brent-h"'
    assert service.seen[1].headers["If-Modified-Since"] == "Wed, 25 Nov 2026 13:00:00 GMT"
    assert again["checked"] == clock.now and again["points"] == answer["points"]
    await history.answer("brent", "1y")
    assert len(service.seen) == 2


async def test_the_figure_on_show_is_laid_over_its_history(service, fetcher, folder):
    serve_history(service)
    # The page goes on to the 25th; the ribbon's figure is of the 24th and differs from the page.
    service.answers[EIA_PATHS["wti"]] = tagged(eia_history_page(last=("66.10", "66.20", "66.30", "", "")), '"w"')
    store, history = history_for(service, fetcher, folder, Clock())
    store.sources[0].readings["wti"] = Reading(66.42, "2026-11-24", 66.15, "2026-11-23")
    status, answer = await history.answer("wti", "1m")
    assert status == 200
    assert answer["points"][-2:] == [["2026-11-23", 66.15], ["2026-11-24", 66.42]]
    assert answer["last"] == "2026-11-24"                                # the 25th is left out
    assert answer["credit"].endswith("(24 Nov 2026)")
    stored = json.loads((folder / "eia-wti.json").read_text(encoding="utf-8"))["series"]["wti"]
    assert ["2026-11-24", 66.42] in stored and ["2026-11-25", 66.3] in stored


async def test_the_last_point_is_the_figure_as_the_card_shows_it(service, fetcher, folder):
    # Found live on 2 December 2026: a dollar rate of 0.92114979 was answered as 0.92115 (decimals + 2),
    # which the window writes "0.9212" while the card, rounding once, says "0.9211".
    serve_history(service)
    store, history = history_for(service, fetcher, folder, Clock())
    reading = Reading(66.42496, "2026-11-24", 66.15497, "2026-11-23")
    store.sources[0].readings["wti"] = reading
    shown = figure(BY_ID["wti"], reading, TODAY, credit="x", credit_link=None, source="x", source_id="x")
    status, answer = await history.answer("wti", "1m")
    assert status == 200
    assert answer["points"][-2:] == [["2026-11-23", shown["previous"]], ["2026-11-24", shown["value"]]]
    assert answer["points"][-1] == ["2026-11-24", 66.42]                 # not 66.425, which shows as 66.43
    # The file keeps the reading as it came.
    stored = json.loads((folder / "eia-wti.json").read_text(encoding="utf-8"))["series"]["wti"]
    assert ["2026-11-24", 66.42496] in stored


async def test_two_asks_for_one_file_make_one_request(service, fetcher, folder):
    serve_history(service)

    async def slow(request):
        await asyncio.sleep(0.3)
        return web.Response(body=ECB_ZIP, content_type="application/zip",
                            headers={"Last-Modified": "Tue, 01 Dec 2026 14:56:53 GMT"})
    service.answers[ECB_HIST_PATH] = slow
    store, history = history_for(service, fetcher, folder, Clock())
    answers = await asyncio.gather(history.answer("usd-eur", "1y"), history.answer("usd-gbp", "5y"),
                                   history.answer("usd-eur", "1m"))
    assert [status for status, _ in answers] == [200, 200, 200]
    assert service.paths() == [ECB_HIST_PATH]
    eur, gbp = answers[0][1], answers[1][1]
    assert eur["via"] == gbp["via"] == "ecb-file" and eur["last"] == "2026-12-01"
    assert eur["points"][-1] == ["2026-12-01", round(1 / 1.10, 6)]
    assert eur["credit"] == ("Source: European Central Bank, euro foreign exchange reference rates. "
                             "Recalculated per US dollar by Planeteer - MAATS.")
    stored = json.loads((folder / "ecb-fx.json").read_text(encoding="utf-8"))
    assert set(stored["series"]) == {"usd-eur", "usd-gbp", "usd-jpy", "usd-cny"}
    assert stored["modified"] == "Tue, 01 Dec 2026 14:56:53 GMT" and stored["etag"] is None
    assert len(stored["series"]["usd-eur"]) < 1400 and stored["series"]["usd-eur"][0][0] >= cut_off(TODAY).isoformat()


async def test_a_failure_backs_off_and_says_when_it_tries_again(service, fetcher, folder):
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    service.answers[EIA_PATHS["natgas"]] = lambda request: web.Response(status=500)
    status, answer = await history.answer("natgas", "1y")
    assert status == 502
    assert answer == {"error": "Could not fetch the history of Nat gas: the service answered HTTP 500. "
                               "Planeteer - MAATS tries again in 15 min."}
    await history.answer("natgas", "1y")
    assert len(service.seen) == 1                                       # waiting: nobody asked
    clock.now += 15 * 60
    await history.answer("natgas", "1y")
    assert len(service.seen) == 2
    status, answer = await history.answer("natgas", "1y")
    assert "30 min" in answer["error"]                                  # twice as long
    serve_history(service)
    clock.now += 30 * 60
    status, answer = await history.answer("natgas", "1y")
    assert status == 200 and answer["via"] == "eia-page" and len(service.seen) == 3
    assert not folder.joinpath("eia-wti.json").exists()


async def test_an_older_copy_on_disk_is_answered_when_the_service_fails(service, fetcher, folder):
    serve_history(service)
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    brent_on_show(store)
    status, first = await history.answer("brent", "1y")
    assert status == 200
    # Another run of the engine, two days later: the copy on disk is fresh no longer.
    clock.now += 2 * DAY
    service.answers[EIA_PATHS["brent"]] = lambda request: web.Response(status=500)
    store, history = history_for(service, fetcher, folder, clock)
    brent_on_show(store)
    status, answer = await history.answer("brent", "1y")
    assert status == 200
    assert (answer["stale"], answer["via"], answer["checked"]) == (True, "eia-page", NOW)
    assert answer["note"] == ("Could not reach U.S. EIA just now; this is the history kept on this PC "
                              "from 2 Dec 2026.")
    assert answer["points"] == first["points"]


async def test_a_copy_on_disk_that_fails_a_check_is_as_if_it_were_not_there(service, fetcher, folder):
    serve_history(service)
    folder.mkdir(parents=True)
    bad = {"v": 1, "name": "eia-brent", "via": "eia-page", "checked": NOW, "etag": '"brent-h"',
           "modified": "Wed, 25 Nov 2026 13:00:00 GMT", "series": {"brent": [["2026-11-24", "71.8"]]}}
    (folder / "eia-brent.json").write_text(json.dumps(bad), encoding="utf-8")
    (folder / "eia-wti.json").write_text("{not json", encoding="utf-8")
    store, history = history_for(service, fetcher, folder, Clock())
    for figure_id in ("brent", "wti"):
        status, answer = await history.answer(figure_id, "1y")
        assert status == 200 and answer["stale"] is False
    # Asked afresh, the whole page (the broken copy's validators are not sent), and replaced.
    assert all("If-None-Match" not in request.headers for request in service.seen)
    assert json.loads((folder / "eia-brent.json").read_text(encoding="utf-8"))["series"]["brent"][-1] == ["2026-11-24", 70.2]


async def test_hostile_or_absurd_answers_are_refused_and_the_disk_keeps_what_it_had(service, fetcher, folder):
    serve_history(service)
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    assert (await history.answer("diesel", "1y"))[0] == 200
    before = (folder / "eia-diesel.json").read_bytes()
    clock.now += DAY
    # One cell in ten no number: the whole page is refused.
    service.answers[EIA_PATHS["diesel"]] = every_time(eia_history_page(spoil=200, level=2.5, places=3),
                                                      "text/html")
    status, answer = await history.answer("diesel", "1y")
    assert status == 200 and answer["stale"] is True
    assert (folder / "eia-diesel.json").read_bytes() == before
    # A page over the cap of 1 MB is given up.
    status, answer = await history.answer("jet", "1y")
    assert status == 200
    clock.now += DAY
    service.answers[EIA_PATHS["jet"]] = every_time(b"<td>" + b" " * (1024 * 1024 + 10), "text/html")
    history.files["eia-jet"].retry_at = 0.0
    status, answer = await history.answer("jet", "1y")
    assert answer["stale"] is True and "larger than 1024 kB" in history.files["eia-jet"].problem
    # A file of rates far out of any band (the dollar column, which every rate is divided by): all four
    # are refused, so the whole file is; it says the ECB answered, not that it could not be reached.
    rows = [(day, "50.0000", jpy, gbp, cny) for day, _, jpy, gbp, cny in ecb_rows()]
    service.answers[ECB_HIST_PATH] = every_time(zipped(ecb_csv(rows)), "application/zip")
    status, answer = await history.answer("usd-eur", "1y")
    assert status == 502 and answer["error"] == (
        "Could not use the history of USD/EUR: ECB answered, but the history does not look like this "
        "figure's. Planeteer - MAATS asks again in 15 min.")
    assert not (folder / "ecb-fx.json").exists()


async def test_one_exchange_rate_refused_costs_that_rate_only(service, fetcher, folder):
    # Found in review: the four rates were believed together, so one bad column cost all four
    # (and the note said the ECB could not be reached, though it had answered).
    serve_history(service)
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    status, first = await history.answer("usd-jpy", "1y")
    assert status == 200
    # A day later the yen column is nonsense; the other three are fine.
    clock.now += DAY
    rows = [(day, usd, "0.0100", gbp, cny) for day, usd, _, gbp, cny in ecb_rows()]
    service.answers[ECB_HIST_PATH] = every_time(zipped(ecb_csv(rows)), "application/zip")
    status, answer = await history.answer("usd-jpy", "1y")
    assert status == 200 and answer["stale"] is True
    assert answer["note"] == ("ECB answered, but its newest history of USD/JPY did not look right; "
                              "this is the older history kept on this PC.")
    assert answer["points"] == first["points"]
    for figure_id in ("usd-eur", "usd-gbp", "usd-cny"):
        status, answer = await history.answer(figure_id, "1y")
        assert status == 200 and (answer["stale"], answer["note"], answer["checked"]) == (False, None, clock.now)
    assert len(service.seen) == 2                                         # one ask for the file, not one per rate
    # A rate refused with nothing older kept says so, and when it is asked again.
    history.files["ecb-fx"].series.pop("usd-jpy")
    status, answer = await history.answer("usd-jpy", "1y")
    assert status == 502 and answer["error"] == (
        "Could not use the history of USD/JPY: ECB answered, but the history does not look like this "
        "figure's. Planeteer - MAATS asks again in 24 h.")
    # Every rate refused a day later: the whole file is, and the note says the ECB answered.
    clock.now += DAY
    service.answers[ECB_HIST_PATH] = every_time(zipped(ecb_csv([(day, "50.0000", jpy, gbp, cny)
                                                                for day, _, jpy, gbp, cny in ecb_rows()])),
                                                "application/zip")
    status, answer = await history.answer("usd-gbp", "1y")
    assert status == 200 and answer["stale"] is True
    assert answer["note"] == ("ECB answered, but its newest history could not be used (the history does not "
                              "look like this figure's); this is the history kept on this PC from 3 Dec 2026.")
    # The stand-by the same: a currency missing from its answer costs that currency only.
    assert set(history_module.believe_each(("usd-eur", "usd-gbp"), {"usd-eur": days_back(100, lambda n: 0.9)},
                                           TODAY)[0]) == {"usd-eur"}
    with pytest.raises(SourceError, match="does not look like"):
        history_module.believe_each(("usd-eur", "usd-gbp"), {}, TODAY)


async def test_the_dollar_index_seen_is_kept_as_the_ribbon_brings_it(service, fetcher, folder):
    # Found in review: the fallback kept only the days on which its chart was opened.
    serve_history(service)
    service.answers[FED_PAGE_PATH] = every_time(b"", "text/html")        # the Fed's page does not answer
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    store.history = history
    fed = store.sources[2]

    async def round_of(reading):
        async def fetched(fetcher, now):
            fed.readings["usd-index"] = reading
        fed.fetch = fetched
        await store._poll(fed)

    # Before any chart of it was opened, a ribbon round makes no file.
    await round_of(Reading(120.5, "2026-11-20", 121.0, "2026-11-19"))
    assert not folder.exists()
    status, answer = await history.answer("usd-index", "1y")
    assert answer["via"] == "seen" and len(answer["points"]) == 2
    # From then on every new figure is kept, with no chart open and nobody asked.
    asked = len(service.seen)
    await round_of(Reading(119.75, "2026-11-27", 120.25, "2026-11-25"))
    await round_of(Reading(118.5, "2026-12-02", 119.0, "2026-12-01"))
    assert len(service.seen) == asked
    stored = json.loads((folder / "fed-dollar.json").read_text(encoding="utf-8"))
    assert stored["via"] == "seen"
    assert stored["series"]["usd-index"] == [["2026-11-19", 121.0], ["2026-11-20", 120.5], ["2026-11-25", 120.25],
                                             ["2026-11-27", 119.75], ["2026-12-01", 119.0], ["2026-12-02", 118.5]]
    # The other sources' rounds leave the file alone.
    before = (folder / "fed-dollar.json").read_bytes()
    history.took(store.sources[0])
    assert (folder / "fed-dollar.json").read_bytes() == before


async def test_the_ecb_stand_by_gives_the_history_only_when_the_ecb_cannot_be_reached(service, fetcher, folder):
    serve_history(service)
    service.answers[STANDBY_PATH + "2021-10-28.."] = every_time(standby_answer(), "application/json")
    store, history = history_for(service, fetcher, folder, Clock())
    assert cut_off(TODAY).isoformat() == "2021-10-28"
    store.sources[1].history_url = "http://127.0.0.1:9/stats/eurofxref/eurofxref-hist.zip"   # nobody there
    status, answer = await history.answer("usd-jpy", "5y")
    assert status == 200, answer
    assert (answer["via"], answer["note"], answer["state"]) == ("frankfurter", STANDBY_NOTE, "ok")
    assert service.paths() == [STANDBY_PATH + "2021-10-28.."]
    assert service.seen[0].query["base"] == "USD"
    stored = json.loads((folder / "ecb-fx.json").read_text(encoding="utf-8"))
    assert (stored["via"], stored["modified"]) == ("frankfurter", None)


async def test_the_ecb_answering_badly_is_not_a_reason_for_the_stand_by(service, fetcher, folder):
    serve_history(service)
    service.answers[ECB_HIST_PATH] = lambda request: web.Response(status=404)
    store, history = history_for(service, fetcher, folder, Clock())
    status, answer = await history.answer("usd-cny", "1y")
    assert status == 502 and "HTTP 404" in answer["error"]
    assert service.paths() == [ECB_HIST_PATH]


async def test_the_dollar_index_comes_from_the_feds_page(service, fetcher, folder):
    serve_history(service)
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    store.sources[2].readings["usd-index"] = Reading(119.9881, "2026-11-27", 120.0404, "2026-11-25")
    status, answer = await history.answer("usd-index", "3m")
    assert status == 200
    assert (answer["via"], answer["state"], answer["last"]) == ("fed-page", "ok", "2026-11-27")
    assert answer["points"][-1] == ["2026-11-27", 119.99]                # the figure as the card shows it
    assert answer["points"][-2][1] == 120.04
    assert answer["credit"] == "Source: Board of Governors of the Federal Reserve System (H.10)."
    (request,) = service.seen
    assert request.path == FED_PAGE_PATH and not request.query
    assert request.headers["Accept"] == "text/html" and "gzip" in request.headers["Accept-Encoding"]
    assert "If-Modified-Since" not in request.headers and "If-None-Match" not in request.headers
    stored = json.loads((folder / "fed-dollar.json").read_text(encoding="utf-8"))
    assert (stored["via"], stored["modified"], stored["etag"]) == ("fed-page", FED_STAMP, None)
    # Not asked again the same day.
    clock.now += 3600
    await history.answer("usd-index", "1y")
    assert len(service.seen) == 1
    # A day later: asked "only if changed", and the 304 keeps what is held, fresh for another day.
    clock.now += DAY
    status, again = await history.answer("usd-index", "3m")
    assert len(service.seen) == 2 and service.seen[1].headers["If-Modified-Since"] == FED_STAMP
    assert status == 200 and again["points"] == answer["points"] and again["checked"] == clock.now
    assert (again["via"], again["stale"], again["note"]) == ("fed-page", False, None)
    # The weekly release: the page changes, and the chart has the new days.
    service.answers[FED_PAGE_PATH] = fed_answer(fed_daily_page(end=date(2026, 12, 4)),
                                                "Mon, 07 Dec 2026 21:15:13 GMT")
    clock.now += DAY
    store.sources[2].readings.clear()
    status, newer = await history.answer("usd-index", "3m")
    assert len(service.seen) == 3 and newer["last"] == "2026-12-04"
    stored = json.loads((folder / "fed-dollar.json").read_text(encoding="utf-8"))
    assert stored["modified"] == "Mon, 07 Dec 2026 21:15:13 GMT"


async def test_a_dollar_index_kept_from_the_feds_old_download_is_still_used(service, fetcher, folder):
    # Kept on a PC before December 2026, when the chart read the Data Download Program.
    serve_history(service)
    clock = Clock()
    points = [[day, value] for day, value in believe(BY_ID["usd-index"], read_daily_page(FED_PAGE), TODAY)]
    folder.mkdir(parents=True)
    (folder / "fed-dollar.json").write_text(json.dumps({
        "v": 1, "name": "fed-dollar", "via": "fed-ddp", "checked": clock.now - 3600, "etag": None,
        "modified": "Tue, 01 Dec 2026 10:00:00 GMT", "series": {"usd-index": points}}), encoding="utf-8")
    store, history = history_for(service, fetcher, folder, clock)
    status, answer = await history.answer("usd-index", "1y")
    assert (status, answer["via"], answer["state"], answer["stale"]) == (200, "fed-ddp", "ok", False)
    assert service.seen == []                                            # fresh: nobody asked
    # Due a day later: the page is asked as for the first time (no validator of the old download).
    clock.now += DAY
    status, answer = await history.answer("usd-index", "1y")
    (request,) = service.seen
    assert "If-Modified-Since" not in request.headers
    assert (status, answer["via"], answer["state"]) == (200, "fed-page", "ok")


async def test_without_the_feds_page_the_chart_shows_the_days_seen(service, fetcher, folder):
    serve_history(service)
    service.answers[FED_PAGE_PATH] = every_time(b"", "text/html")        # an empty page
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    fed = store.sources[2]
    fed.readings["usd-index"] = Reading(120.5, "2026-11-20", 121.0, "2026-11-19")
    status, answer = await history.answer("usd-index", "1y")
    assert status == 200
    assert (answer["via"], answer["state"], answer["note"], answer["stale"]) == ("seen", "partial", NOTE_SEEN, False)
    assert answer["points"] == [["2026-11-19", 121.0], ["2026-11-20", 120.5]]
    # The days seen are kept, and grow with the ribbon's figures.
    clock.now += DAY
    fed.readings["usd-index"] = Reading(119.75, "2026-11-27", 120.25, "2026-11-25")
    status, answer = await history.answer("usd-index", "1y")
    assert len(service.seen) == 2
    assert [day for day, _ in answer["points"]] == ["2026-11-19", "2026-11-20", "2026-11-25", "2026-11-27"]
    stored = json.loads((folder / "fed-dollar.json").read_text(encoding="utf-8"))
    assert stored["via"] == "seen" and len(stored["series"]["usd-index"]) == 4
    # The page answers again: its history replaces the days seen.
    service.answers[FED_PAGE_PATH] = fed_answer()
    clock.now += 7 * 3600
    status, answer = await history.answer("usd-index", "1y")
    assert (answer["via"], answer["state"], answer["note"]) == ("fed-page", "ok", None)


async def test_an_eia_page_the_ribbon_received_is_handed_to_a_history_already_kept(service, fetcher, folder):
    serve_history(service)
    clock = Clock()
    store, history = history_for(service, fetcher, folder, clock)
    eia = store.sources[0]
    # A history not kept: the ribbon's page makes no file and no request ...
    eia.brent.next_at = math.inf                                         # (Brent's page: further down)
    eia.pages_at = 0.0
    await eia.fetch(fetcher, clock.now)
    assert not folder.exists() and len(service.seen) == 4               # the four sibling pages only
    ribbon_got_it = clock.now
    # ... but the first chart that day reads that page instead of asking EIA again.
    clock.now += 600
    status, answer = await history.answer("wti", "1y")
    assert status == 200 and len(service.seen) == 4
    assert (answer["via"], answer["state"], answer["checked"]) == ("eia-page", "ok", ribbon_got_it)
    stored = json.loads((folder / "eia-wti.json").read_text(encoding="utf-8"))
    assert stored["etag"] == '"wti-h"' and stored["checked"] == ribbon_got_it
    # A page the ribbon received more than a day before the first chart is not used: EIA is asked.
    eia.pages_at = 0.0
    await eia.fetch(fetcher, clock.now)
    assert len(service.seen) == 8
    clock.now += DAY + 60
    status, answer = await history.answer("diesel", "1y")
    assert status == 200 and len(service.seen) == 9 and answer["checked"] == clock.now
    # The weekly release: the ribbon's next round brings the new page, and the chart has it.
    page = eia_history_page(last=("66.10", "66.20", "", "", ""), last_monday=date(2026, 11, 30))
    service.answers[EIA_PATHS["wti"]] = tagged(page, '"wti-next"')
    clock.now += 3600
    eia.pages_at = 0.0
    await eia.fetch(fetcher, clock.now)
    asked = len(service.seen)
    status, answer = await history.answer("wti", "1y")
    assert len(service.seen) == asked                                    # not asked again
    assert answer["points"][-2:] == [["2026-11-30", 66.1], ["2026-12-01", 66.2]]
    assert answer["last"] == "2026-12-01" and answer["checked"] == clock.now
    stored = json.loads((folder / "eia-wti.json").read_text(encoding="utf-8"))
    assert stored["etag"] == '"wti-next"'
    # Brent's page, received by the news's own object, is handed over the same way.
    brent_on_show(store)
    await history.answer("brent", "1y")
    oil = eia.brent
    service.answers[EIA_PATHS["brent"]] = tagged(
        eia_history_page(last=("72.00", "72.50", "", "", ""), last_monday=date(2026, 11, 30)), '"brent-next"')
    asked = len(service.seen)
    await oil.fetch(fetcher, clock.now)
    assert len(service.seen) == asked + 1
    status, answer = await history.answer("brent", "1y")
    assert len(service.seen) == asked + 1 and answer["last"] == "2026-12-01"
    assert answer["points"][-1] == ["2026-12-01", 72.5]


async def test_an_ask_waits_45_seconds_at_most_and_the_fetch_goes_on(service, fetcher, folder, monkeypatch):
    monkeypatch.setattr(history_module, "WAIT_SECONDS", 0.2)
    serve_history(service)
    body = FED_PAGE

    async def slow(request):
        await asyncio.sleep(0.8)
        return web.Response(body=body, content_type="text/html")
    service.answers[FED_PAGE_PATH] = slow
    store, history = history_for(service, fetcher, folder, Clock())
    status, answer = await history.answer("usd-index", "1y")
    assert (status, answer) == (503, {"error": "The history is still being fetched; try again in a moment"})
    await until(lambda: history.files["fed-dollar"].task is None)
    status, answer = await history.answer("usd-index", "1y")
    assert status == 200 and answer["via"] == "fed-page" and len(service.seen) == 1


async def test_the_layer_going_off_does_not_cut_a_history_fetch(service, fetcher, folder):
    serve_history(service)

    async def slow(request):
        await asyncio.sleep(0.4)
        return web.Response(body=ECB_ZIP, content_type="application/zip")
    service.answers[ECB_HIST_PATH] = slow
    store, history = history_for(service, fetcher, folder, Clock())
    store.fetcher.join(store)
    asking = asyncio.create_task(history.answer("usd-eur", "1y"))
    await until(lambda: len(service.seen) == 1)
    await store.stop()                                                   # the layer goes off meanwhile
    status, answer = await asking
    assert status == 200 and (folder / "ecb-fx.json").exists()
    assert fetcher._session is None                                      # closed once the last user left


async def test_the_files_stay_small_and_only_five_years_and_a_month_are_kept(service, fetcher, folder):
    serve_history(service)
    store, history = history_for(service, fetcher, folder, Clock())
    brent_on_show(store)
    for figure_id in ("brent", "wti", "natgas", "diesel", "jet", "usd-eur", "usd-index"):
        assert (await history.answer(figure_id, "5y"))[0] == 200
    names = sorted(path.name for path in folder.iterdir())
    assert names == ["ecb-fx.json", "eia-brent.json", "eia-diesel.json", "eia-jet.json", "eia-natgas.json",
                     "eia-wti.json", "fed-dollar.json"]
    assert sum(path.stat().st_size for path in folder.iterdir()) < 1024 * 1024
    oldest = cut_off(TODAY).isoformat()
    for path in folder.iterdir():
        for points in json.loads(path.read_text(encoding="utf-8"))["series"].values():
            assert oldest <= points[0][0] and len(points) <= MAX_POINTS


def test_the_ribbon_still_reads_the_same_figures_from_a_whole_page():
    # The handing over changed nothing of what the ribbon reads.
    page = eia_history_page(last=("2.806", "2.793", "", "", ""), level=2.5, places=3)
    assert read_prices(page, 0.3, 15.0)[-1] == ("2026-11-24", 2.793)


def test_every_history_file_names_only_the_contracts_figures():
    assert history_module.FILES == {
        "eia-brent": ("brent",), "eia-wti": ("wti",), "eia-natgas": ("natgas",),
        "eia-diesel": ("diesel",), "eia-jet": ("jet",),
        "ecb-fx": ("usd-eur", "usd-gbp", "usd-jpy", "usd-cny"), "fed-dollar": ("usd-index",)}
    assert set(history_module.FILE_OF) == set(BY_ID)
    assert datetime(2026, 12, 2, tzinfo=timezone.utc).date() == TODAY
