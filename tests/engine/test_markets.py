"""The market figures: the readers, the three sources, the store and the
Brent page shared with the news (docs/ARCHITECTURE.md, "Markets").

No network: EIA, the ECB, Frankfurter and the Federal Reserve are played by
a stand-in server on 127.0.0.1. Every figure below is made up, in the exact
shape of the real answers.
"""

import asyncio
import json
import time
from datetime import date, datetime, timezone

import pytest
from aiohttp import web

from engine.cameras.base import Busy, SourceError
from engine.markets import LIVE_IDS, SPECS, EcbRates, EiaPrices, FedDollar, MarketsStore, make_markets
from engine.markets.base import BY_ID, Reading, age_class, figure, pick
from engine.markets.eia import BRENT_PAGE, PAGES
from engine.markets.fed import read_index
from engine.markets.fx import STANDBY_NOTE, read_ecb, read_standby
from engine.news import make_news
from engine.news.fetch import Fetcher
from engine.news.sources.oil import OilPrice, read_prices
from engine.news.store import NewsStore

NOW = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc).timestamp()
TODAY = date(2026, 12, 2)
LOCAL = ("127.0.0.1",)
FIGURE_KEYS = {"id", "short", "name", "group", "value", "unit", "decimals", "previous",
               "previous_date", "change", "change_pct", "date", "age_days", "age", "credit",
               "credit_link", "source", "source_id", "note"}
EIA_CREDIT = "Source: U.S. Energy Information Administration (24 Nov 2026)"
ECB_CREDIT = ("Source: European Central Bank, euro foreign exchange reference rates. "
              "Recalculated per US dollar by Planitir - MAATS.")


def shown(reading, places=4):
    """A reading with its numbers rounded, to compare with what a test writes out
    (a reading keeps the source's own digits; they are rounded only when shown)."""
    if reading is None:
        return None
    return Reading(round(reading.value, places), reading.date,
                   None if reading.previous is None else round(reading.previous, places),
                   reading.previous_date, reading.note)


class StandIn:
    """One server that plays any service. `answers` maps a path to what it
    gives: bytes, or a function of the request."""

    def __init__(self):
        self.answers: dict = {}
        self.seen: list[web.Request] = []
        self.times: list[float] = []

    async def handle(self, request: web.Request) -> web.StreamResponse:
        self.seen.append(request)
        self.times.append(time.monotonic())
        answer = self.answers.get(request.path)
        if answer is None:
            return web.Response(status=404)
        if callable(answer):
            answer = answer(request)
        if asyncio.iscoroutine(answer):
            answer = await answer
        if isinstance(answer, web.StreamResponse):
            return answer
        return web.Response(body=answer)

    def paths(self) -> list[str]:
        return [request.path for request in self.seen]


@pytest.fixture
async def service(aiohttp_server):
    stand_in = StandIn()
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", stand_in.handle)
    server = await aiohttp_server(app)
    stand_in.base = f"http://127.0.0.1:{server.port}"
    return stand_in


@pytest.fixture
async def fetcher():
    made = Fetcher(allow_http=True, gap=0.0)
    yield made
    await made.close()


class Clock:
    def __init__(self, now=NOW):
        self.now = now

    def __call__(self):
        return self.now


# ------------------------------------------------- made-up answers, real shapes

def week(words: str, *cells: str) -> str:
    """One row of an EIA history page: the week, then Monday to Friday."""
    return ("<tr> <td class='B6'>&nbsp;&nbsp;" + words + "</td>\n"
            + "".join(f" <td class='B3'>{cell}</td>\n" for cell in cells) + " </tr>\n")


def eia_page(*last_week: str, before=("60.00", "60.10", "60.20", "60.30", "60.40")) -> bytes:
    return ("<!DOCTYPE HTML><html><body><table>\n"
            + week("2026 Nov-16 to Nov-20", *before)
            + week("2026 Nov-23 to Nov-27", *last_week)
            + "</table></body></html>").encode()


EIA_PATHS = {"brent": "/dnav/pet/hist/RBRTED.htm", "wti": "/dnav/pet/hist/RWTCD.htm",
             "natgas": "/dnav/ng/hist/rngwhhdD.htm",
             "diesel": "/dnav/pet/hist/EER_EPD2DXL0_PF4_Y35NY_DPGD.htm",
             "jet": "/dnav/pet/hist/EER_EPJK_PF4_RGC_DPGD.htm"}
EIA_BODIES = {
    "brent": eia_page("71.20", "71.80", "", "", ""),
    "wti": eia_page("66.42", "67.24", "", "", ""),
    "natgas": eia_page("0.78", "0.80", "", "", "", before=("0.70", "0.71", "0.72", "0.73", "0.74")),
    # (Three decimals, as EIA gives diesel and jet fuel.)
    "diesel": eia_page("2.806", "2.793", "", "", "", before=("2.70", "2.71", "2.72", "2.73", "2.74")),
    "jet": eia_page("", "2.40", "", "", "", before=("2.30", "2.31", "2.32", "2.33", "2.40")),
}


def conditional(body: bytes, tag: str, content_type="text/html"):
    """A page that answers "not modified" to its own ETag, as EIA's do."""
    def page(request):
        if request.headers.get("If-None-Match") == tag:
            return web.Response(status=304)
        return web.Response(body=body, content_type=content_type, headers={"ETag": tag})
    return page


def dated(body: bytes, stamp: str, content_type="text/xml"):
    """A file that answers "not modified" to its own Last-Modified, as the ECB's and the Fed's do."""
    def page(request):
        if request.headers.get("If-Modified-Since") == stamp:
            return web.Response(status=304)
        return web.Response(body=body, content_type=content_type, headers={"Last-Modified": stamp})
    return page


def ecb_file(*days: tuple) -> bytes:
    """The ECB's 90-day file: (day, {currency: rate per ONE EURO}), newest first."""
    cubes = "".join(
        f'<Cube time="{day}">' + "".join(f'<Cube currency="{currency}" rate="{rate}"/>'
                                         for currency, rate in rates.items()) + "</Cube>"
        for day, rates in days)
    return ('<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope '
            'xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" '
            'xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">'
            "<gesmes:subject>Reference rates</gesmes:subject><gesmes:Sender>"
            "<gesmes:name>European Central Bank</gesmes:name></gesmes:Sender>"
            f"<Cube>{cubes}</Cube></gesmes:Envelope>").encode()


ECB_FILE = ecb_file(
    ("2026-12-01", {"USD": "1.2500", "JPY": "187.50", "CZK": "24.357", "GBP": "0.90000", "CNY": "8.7500"}),
    ("2026-11-30", {"USD": "1.2000", "JPY": "186.00", "CZK": "24.300", "GBP": "0.90000", "CNY": "8.4000"}),
    ("2026-11-27", {"USD": "1.1000", "JPY": "180.00", "GBP": "0.80000", "CNY": "8.0000"}))
ECB_PATH = "/stats/eurofxref/eurofxref-hist-90d.xml"
STANDBY_ANSWER = json.dumps({
    "amount": 1.0, "base": "USD", "start_date": "2026-11-23", "end_date": "2026-12-01",
    "rates": {"2026-11-30": {"CNY": 7.0, "EUR": 0.83333, "GBP": 0.75, "JPY": 155.0},
              "2026-12-01": {"CNY": 7.0, "EUR": 0.8, "GBP": 0.72, "JPY": 150.0}}}).encode()


def fed_page(release="November 30, 2026", columns=("Nov. 23", "Nov. 24", "Nov. 25", "Nov. 26", "Nov. 27"),
             cells=("110.0404", "109.9998", "110.1034", "ND", "109.9881")) -> bytes:
    heads = "".join(f'<th id="a{n}">      {column} </th>\n' for n, column in enumerate(columns, start=3))

    def row(title: str, unit: str, values) -> str:
        return (f'<tr>\n<th class="shadestub2" id="r1" headers="a1">{title}</th>\n'
                f'<td headers="a2 a1 r1">{unit}</td>\n'
                + "".join(f'<td headers="a{n} a1 r1">      {value} </td>\n'
                          for n, value in enumerate(values, start=3)) + "</tr>\n")
    return ("<html><body>\n"
            "<p>a change to the indexation of the daily Broad, AFE, and EME dollar indexes.</p>\n"
            f'<div class="dates">Release Date: {release}    </div>\n'
            '<table class="statistics">\n<thead>\n<tr>\n<th id="a1" colspan="1">COUNTRY</th>\n'
            f'<th id="a2">CURRENCY</th>\n{heads}</tr>\n</thead>\n<tbody>\n'
            + row("  JAPAN             ", "YEN", ("150.1", "150.2", "150.3", "ND", "150.5"))
            + row("1) BROAD                    ", "JAN06=100", cells)
            + row("2) AFE                      ", "JAN06=100", ("99.1", "99.2", "99.3", "ND", "99.5"))
            + "</tbody></table>\nND = No data for this date.<br>\n"
              "for current weights and country composition of the Broad Index.</body></html>").encode()


FED_PATH = "/releases/h10/current/default.htm"


def serve_all(service) -> None:
    for name, path in EIA_PATHS.items():
        service.answers[path] = conditional(EIA_BODIES[name], f'"{name}-w48"')
    service.answers[ECB_PATH] = dated(ECB_FILE, "Tue, 01 Dec 2026 14:56:34 GMT")
    service.answers[FED_PATH] = dated(fed_page(), "Mon, 30 Nov 2026 21:15:05 GMT", "text/html")


def local_news(service, fetcher, clock) -> NewsStore:
    """A news store whose only source is the Brent page, played by the stand-in."""
    oil = OilPrice()
    oil.url, oil.hosts = service.base + EIA_PATHS["brent"], LOCAL
    return NewsStore([oil], clock=clock, fetcher=fetcher)


def local_markets(service, news, clock, only=None) -> MarketsStore:
    """The three live sources, pointed at the stand-in."""
    eia, ecb, fed = EiaPrices(news), EcbRates(), FedDollar()
    eia.hosts = ecb.hosts = ecb.standby_hosts = fed.hosts = LOCAL
    for page in eia.pages:
        page.url = service.base + EIA_PATHS[page.id]
    ecb.url = service.base + ECB_PATH
    ecb.standby_url = service.base + "/v1/{since}..?base=USD&symbols=EUR,GBP,JPY,CNY"
    fed.url = service.base + FED_PATH
    sources = [source for source in (eia, ecb, fed) if only is None or source.id in only]
    return MarketsStore(sources, fetcher=news.fetcher, clock=clock)


async def until(condition, seconds=5.0):
    async with asyncio.timeout(seconds):
        while not condition():
            await asyncio.sleep(0.01)


def by_id(figures: list[dict]) -> dict:
    return {entry["id"]: entry for entry in figures}


# ------------------------------------------------------------------ the figure

def test_the_ten_figures_are_the_contracts_table_in_its_order():
    assert [(spec.id, spec.short, spec.unit, spec.decimals, spec.group) for spec in SPECS] == [
        ("brent", "Brent", "USD/bbl", 2, "energy"), ("wti", "WTI", "USD/bbl", 2, "energy"),
        ("natgas", "Nat gas", "USD/MMBtu", 2, "energy"), ("diesel", "Diesel", "USD/gal", 3, "energy"),
        ("jet", "Jet fuel", "USD/gal", 3, "energy"), ("usd-eur", "USD/EUR", "EUR", 4, "currency"),
        ("usd-gbp", "USD/GBP", "GBP", 4, "currency"), ("usd-jpy", "USD/JPY", "JPY", 2, "currency"),
        ("usd-cny", "USD/CNY", "CNY", 4, "currency"), ("usd-index", "USD index", "index", 2, "currency")]
    assert all(len(spec.short) <= 12 and 0 <= spec.decimals <= 4 for spec in SPECS)
    assert BY_ID["brent"].name == "Brent crude oil, spot price (Europe, FOB)"
    assert BY_ID["usd-index"].name == "US dollar index, broad (January 2006 = 100)"
    assert BY_ID["diesel"].note == BY_ID["jet"].note == "A US wholesale price, not a bunker price."
    assert LIVE_IDS == ("eia-prices", "ecb-fx", "fed-dollar")


def test_a_figure_carries_its_change_its_date_and_its_age():
    spec = BY_ID["wti"]
    made = figure(spec, Reading(76.1, "2026-11-25", 77.0, "2026-11-24"), TODAY, credit="c",
                  credit_link="https://example.org/", source="s", source_id="x")
    assert set(made) == FIGURE_KEYS
    assert (made["value"], made["previous"], made["change"], made["change_pct"]) == (76.1, 77.0, -0.9, -1.17)
    assert (made["date"], made["previous_date"], made["age_days"], made["age"]) == (
        "2026-11-25", "2026-11-24", 7, "days")
    # Equal: 0, and never "-0.0"; no previous value: no change at all.
    same = figure(spec, Reading(3.3, "2026-12-02", 3.3, "2026-12-01"), TODAY, credit="", credit_link=None,
                  source="", source_id="x")
    assert same["change"] == 0 and same["change_pct"] == 0 and "-" not in json.dumps(same["change"])
    alone = figure(spec, Reading(3.3, "2026-12-02"), TODAY, credit="", credit_link=None, source="",
                   source_id="x")
    assert (alone["previous"], alone["previous_date"], alone["change"], alone["change_pct"]) == (
        None, None, None, None)
    # A figure dated after today (a clock that runs behind) is never "minus one day old".
    assert figure(spec, Reading(3.3, "2026-12-03"), TODAY, credit="", credit_link=None, source="",
                  source_id="x")["age_days"] == 0
    # The spec's note unless the reading has its own.
    assert figure(BY_ID["jet"], Reading(2.2, "2026-12-01"), TODAY, credit="", credit_link=None, source="",
                  source_id="x")["note"] == "A US wholesale price, not a bunker price."


def test_the_three_classes_of_age():
    assert [age_class(days) for days in (0, 3, 4, 10, 11, 400)] == ["new", "new", "days", "days", "old", "old"]


def test_the_newest_day_is_the_value_and_the_day_before_it_the_previous():
    spec = BY_ID["usd-eur"]
    rows = [("2026-11-27", 0.92912), ("2026-12-01", 0.93684), ("2026-11-30", 0.93794)]
    assert shown(pick(spec, rows, TODAY)) == Reading(0.9368, "2026-12-01", 0.9379, "2026-11-30")
    # The reading keeps the source's own digits: they are rounded only when the figure is made.
    assert pick(spec, rows, TODAY) == Reading(0.93684, "2026-12-01", 0.93794, "2026-11-30")
    assert pick(spec, [("2026-12-01", 0.9)], TODAY) == Reading(0.9, "2026-12-01")
    assert pick(spec, [], TODAY) is None


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), 0.0, -1.0, 1e9, "0.9", None, True])
def test_a_number_that_cannot_be_the_figure_costs_the_figure_never_a_guess(bad):
    spec = BY_ID["usd-eur"]
    # The newest day's number is unusable: no figure (an older day is NOT shown in its place).
    assert pick(spec, [("2026-11-30", 0.91), ("2026-12-01", bad)], TODAY) is None
    # The day before is unusable: the value stands, with the usable day before that as its previous.
    assert pick(spec, [("2026-11-27", 0.9), ("2026-11-30", bad), ("2026-12-01", 0.92)], TODAY) == Reading(
        0.92, "2026-12-01", 0.9, "2026-11-27")


def test_a_day_in_the_future_or_no_day_at_all_costs_the_figure():
    spec = BY_ID["brent"]
    assert pick(spec, [("2026-12-01", 80.0), ("2026-12-03", 81.0)], TODAY) is None
    assert pick(spec, [("2026-12-02", 81.0)], TODAY) is not None           # today is not the future
    for no_day in ("2026-13-01", "yesterday", "", None, 20261201, "2026-12-1"):
        assert pick(spec, [(no_day, 81.0)], TODAY) is None
    # A row whose day cannot be read is no row: the others stand.
    assert pick(spec, [("nonsense", 99.0), ("2026-12-01", 80.0)], TODAY) == Reading(80.0, "2026-12-01")


def test_what_each_figure_can_be():
    bands = {spec.id: (spec.low, spec.high) for spec in SPECS}
    assert bands == {
        "brent": (5.0, 400.0), "wti": (5.0, 400.0), "natgas": (0.3, 80.0), "diesel": (0.3, 15.0),
        "jet": (0.3, 15.0), "usd-eur": (0.3, 3.0), "usd-gbp": (0.3, 3.0), "usd-jpy": (50.0, 500.0),
        "usd-cny": (3.0, 20.0), "usd-index": (50.0, 250.0)}
    for spec in SPECS:
        inside = (spec.low + spec.high) / 2
        assert pick(spec, [("2026-12-01", inside)], TODAY) is not None
        for outside in (spec.low * 0.99, spec.high * 1.01):
            why = []
            assert pick(spec, [("2026-12-01", outside)], TODAY, why=why) is None
            assert why == [f"{spec.short}: the newest figure is not a number this figure can be"]
    # What a reviewer got onto the ribbon with the old, wide limits.
    assert pick(BY_ID["brent"], [("2026-12-01", 1.0)], TODAY) is None
    assert pick(BY_ID["usd-eur"], [("2026-12-01", 100000.0)], TODAY) is None
    assert pick(BY_ID["usd-index"], [("2026-12-01", 999.9)], TODAY) is None


def test_a_figure_too_far_from_the_one_before_it_is_not_believed():
    # (value, the figure before, believed?) inside each figure's band.
    cases = [("brent", 71.8, 71.2, True), ("brent", 150.0, 71.2, False), ("brent", 30.0, 71.2, False),
             ("brent", 140.0, 71.2, True), ("wti", 10.0, 90.0, False),
             # Natural gas has trebled in a day; six times is no day's trading.
             ("natgas", 9.0, 3.0, True), ("natgas", 19.0, 3.0, False),
             ("diesel", 7.9, 3.8, False), ("jet", 3.4, 3.4, True),
             ("usd-eur", 0.92, 0.915, True), ("usd-eur", 1.2, 0.92, False), ("usd-jpy", 100.0, 150.0, False),
             ("usd-cny", 7.1, 7.09, True), ("usd-index", 140.0, 121.0, False), ("usd-index", 120.5, 121.0, True)]
    for figure_id, value, before, believed in cases:
        spec, why = BY_ID[figure_id], []
        got = pick(spec, [("2026-11-30", before), ("2026-12-01", value)], TODAY, why=why)
        assert (got is not None) is believed, (figure_id, value, before)
        if not believed:
            # The figure goes missing (the older one is NOT shown in its place), and the reason is given.
            assert why == [f"{spec.short}: the newest figure is too far from the one before it to be believed"]
    # Without a figure before it there is nothing to measure against: the band alone decides.
    assert pick(BY_ID["brent"], [("2026-12-01", 150.0)], TODAY) is not None
    # The reasons for the other two ways a figure is lost.
    why = []
    assert pick(BY_ID["brent"], [("2026-12-03", 81.0)], TODAY, why=why) is None
    assert pick(BY_ID["brent"], [], TODAY, why=why) is None
    assert why == ["Brent: the newest figure is dated in the future", "Brent: no figure was found"]


def test_the_change_is_what_the_source_says_never_the_sum_of_two_roundings():
    # Made-up diesel figures with EIA's three decimals: rounded to two first, 2.806 then 2.793 would
    # show a change of -0.02 for a real -0.013 (a reviewer saw exactly that with EIA's own page).
    made = figure(BY_ID["diesel"], Reading(2.793, "2026-11-24", 2.806, "2026-11-23"), TODAY, credit="",
                  credit_link=None, source="", source_id="x")
    assert (made["value"], made["previous"], made["change"], made["change_pct"], made["decimals"]) == (
        2.793, 2.806, -0.013, -0.46, 3)
    # Jet fuel that did not move at three decimals shows no change.
    still = figure(BY_ID["jet"], Reading(2.397, "2026-11-24", 2.397, "2026-11-23"), TODAY, credit="",
                   credit_link=None, source="", source_id="x")
    assert (still["value"], still["change"], still["change_pct"]) == (2.397, 0, 0)
    # A figure shown with fewer places than its source gives (the Fed's index has four): the change
    # is the difference of the two figures as shown; the per cent comes from the source's own digits.
    index = figure(BY_ID["usd-index"], Reading(121.9881, "2026-11-27", 122.1034, "2026-11-25"), TODAY,
                   credit="", credit_link=None, source="", source_id="x")
    assert (index["value"], index["previous"], index["change"], index["change_pct"]) == (
        121.99, 122.1, -0.11, -0.09)
    # A move too small to show is shown as none, with no per cent beside it.
    tiny = figure(BY_ID["usd-index"], Reading(122.1012, "2026-11-27", 122.1034, "2026-11-25"), TODAY,
                  credit="", credit_link=None, source="", source_id="x")
    assert (tiny["change"], tiny["change_pct"]) == (0, 0)
    # The credit carries the figure's own day where the source asks for the date.
    dated_credit = figure(BY_ID["wti"], Reading(80.0, "2026-11-24"), TODAY, credit="Source: Someone ({date})",
                          credit_link=None, source="", source_id="x")
    assert dated_credit["credit"] == "Source: Someone (24 Nov 2026)"


def test_only_plain_digits_are_a_number():
    from engine.news.sources.oil import read_number
    assert [read_number(text) for text in ("81.80", " 2.793 ", "&nbsp;80", "122.0404")] == [
        81.8, 2.793, 80.0, 122.0404]
    for no_number in ("9e2", "1_0", "inf", "nan", "-5", "+5", "1,000", "0x10", ".5", "5.", "", "ND", None, 5,
                      "1" * 9, "<b>5</b>"):
        assert read_number(no_number) is None, no_number
    # What a reviewer got through as 900 and 10: no figure on those days now.
    page = eia_page("9e2", "1_0", "", "", "", before=("60.00", "60.10", "60.20", "60.30", "60.40"))
    assert read_prices(page)[-1] == ("2026-11-20", 60.4)
    assert read_index(fed_page().replace(b"109.9881", b"1_09.9881"))[-1] == ("2026-11-25", 110.1034)
    # A dollar rate written "1e0" is no rate: that day gives no figure at all.
    odd = read_ecb(ECB_FILE.replace(b'currency="USD" rate="1.2500"', b'currency="USD" rate="1e0"'))
    assert [day for day, _rate in odd["usd-eur"]] == ["2026-11-30", "2026-11-27"]


# ----------------------------------------------------------------- the readers

def test_the_news_reader_reads_the_sibling_pages_with_their_own_limits():
    body = EIA_BODIES["natgas"]
    assert read_prices(body) == []                                   # as oil, 0.78 is no price
    assert read_prices(body, 0.1, 100.0)[-2:] == [("2026-11-23", 0.78), ("2026-11-24", 0.8)]
    # Three decimals stay three decimals: nothing is rounded on the way in.
    assert read_prices(EIA_BODIES["diesel"], 0.3, 15.0)[-2:] == [("2026-11-23", 2.806), ("2026-11-24", 2.793)]
    assert read_prices(EIA_BODIES["wti"])[-1] == ("2026-11-24", 67.24)


def test_the_ecb_file_is_recalculated_per_dollar():
    rows = read_ecb(ECB_FILE)
    assert set(rows) == {"usd-eur", "usd-gbp", "usd-jpy", "usd-cny"}
    newest = {figure_id: values[0] for figure_id, values in rows.items()}
    assert newest["usd-eur"] == ("2026-12-01", pytest.approx(0.8))        # 1 / 1.25
    assert newest["usd-gbp"] == ("2026-12-01", pytest.approx(0.72))       # 0.9 / 1.25
    assert newest["usd-jpy"] == ("2026-12-01", pytest.approx(150.0))      # 187.5 / 1.25
    assert newest["usd-cny"] == ("2026-12-01", pytest.approx(7.0))        # 8.75 / 1.25
    assert [len(values) for values in rows.values()] == [3, 3, 3, 3]
    assert "CZK" not in json.dumps(rows)                                  # nothing else is kept


def test_an_ecb_day_without_a_usable_rate_gives_nothing_for_that_day():
    rows = read_ecb(ecb_file(
        ("2026-12-01", {"USD": "NaN", "JPY": "187.5", "GBP": "0.9", "CNY": "8.75"}),
        ("2026-11-30", {"USD": "1.2", "JPY": "-5", "GBP": "inf", "CNY": "many"}),
        ("2026-11-27", {"JPY": "180", "GBP": "0.8"}),
        ("2026-11-26", {"USD": "0", "GBP": "0.8"})))
    assert rows == {"usd-eur": [("2026-11-30", pytest.approx(1 / 1.2))], "usd-gbp": [], "usd-jpy": [],
                    "usd-cny": []}


@pytest.mark.parametrize("body", [
    b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><Cube><Cube time="2026-12-01">'
    b'<Cube currency="USD" rate="1.25"/></Cube></Cube>',
    b'<?xml version="1.0"?><!DOCTYPE x SYSTEM "http://127.0.0.1:9/x.dtd"><Cube/>',
    b"<html>blocked</html", b"", b"\xff\xfe<\x00C\x00"])
def test_xml_that_declares_entities_or_cannot_be_read_is_refused(body):
    with pytest.raises(SourceError):
        read_ecb(body)


def test_the_stand_bys_answer_is_already_per_dollar():
    rows = read_standby(STANDBY_ANSWER)
    assert rows["usd-eur"] == [("2026-11-30", 0.83333), ("2026-12-01", 0.8)]
    assert rows["usd-jpy"] == [("2026-11-30", 155.0), ("2026-12-01", 150.0)]
    for nonsense in (b"", b"[]", b"<html>", b'{"base":"EUR","rates":{"2026-12-01":{"EUR":1}}}',
                     b'{"base":"USD","rates":[]}', b'{"base":"USD"}'):
        with pytest.raises(SourceError):
            read_standby(nonsense)
    # Values that are no numbers, and days that are no objects, are passed over.
    odd = read_standby(b'{"base":"USD","rates":{"2026-12-01":{"EUR":"0.8","GBP":true,"JPY":150},"x":7}}')
    assert odd == {"usd-eur": [], "usd-gbp": [], "usd-jpy": [("2026-12-01", 150)], "usd-cny": []}


def test_the_fed_page_gives_the_broad_index_and_skips_a_day_without_data():
    assert read_index(fed_page()) == [("2026-11-23", 110.0404), ("2026-11-24", 109.9998),
                                      ("2026-11-25", 110.1034), ("2026-11-27", 109.9881)]
    assert shown(pick(BY_ID["usd-index"], read_index(fed_page()), TODAY), 2) == Reading(
        109.99, "2026-11-27", 110.1, "2026-11-25")
    # Other spellings of a month.
    assert read_index(fed_page("June 1, 2026", ("May 25", "May 26", "May 27", "May 28", "May 29")))[0] == (
        "2026-05-25", 110.0404)
    assert read_index(fed_page("October 5, 2026", ("Sept. 28", "Sept. 29", "Sept. 30", "Oct. 1", "Oct. 2")))[
        2:] == [("2026-09-30", 110.1034), ("2026-10-02", 109.9881)]


def test_the_fed_page_at_the_turn_of_a_year():
    rows = read_index(fed_page("January 4, 2027", ("Dec. 28", "Dec. 29", "Dec. 30", "Dec. 31", "Jan. 1"),
                               ("110.1", "110.2", "110.3", "110.4", "ND")))
    assert rows == [("2026-12-28", 110.1), ("2026-12-29", 110.2), ("2026-12-30", 110.3), ("2026-12-31", 110.4)]


def test_a_fed_page_with_another_layout_gives_nothing():
    assert read_index(b"<html>new layout</html>") == [] and read_index(b"") == []
    assert read_index(fed_page().replace(b"Release Date", b"Released")) == []
    assert read_index(fed_page().replace(b"1) BROAD", b"1) WIDE")) == []
    assert read_index(fed_page(release="Smarch 30, 2026")) == []
    assert read_index(fed_page(cells=("ND", "ND", "ND", "ND", "ND"))) == []
    # More cells than days above them: which day is which cannot be known.
    assert read_index(fed_page(columns=("Nov. 26", "Nov. 27"))) == []


# ----------------------------------------------------------------- the sources

def test_each_source_names_its_hosts_and_its_credit_word_for_word():
    news = make_news("live")
    eia, ecb, fed = make_markets("live", news).sources
    assert (eia.id, eia.label, eia.credit, eia.link) == (
        "eia-prices", "EIA energy prices", "U.S. EIA", "https://www.eia.gov/petroleum/")
    assert eia.hosts == ("www.eia.gov",) and eia.period == 6 * 3600
    # EIA asks for an acknowledgment with the date: each figure's credit carries its own day.
    assert eia.figure_credit == "Source: U.S. Energy Information Administration ({date})"
    assert eia.credit_detail.startswith("Source: U.S. Energy Information Administration, ")
    assert eia.brent.credit_detail.startswith("Source: U.S. Energy Information Administration, ")
    # An open question, so nothing claims it (docs/KNOWN-ISSUES.md, "Markets").
    assert "public domain" not in eia.credit_detail + eia.figure_credit + eia.brent.credit_detail
    # The ECB asks that a recalculation is stated: the short credit beside the figures says so too.
    assert (ecb.id, ecb.label, ecb.credit) == ("ecb-fx", "ECB exchange rates", "ECB (recalculated)")
    assert "recalculated per US dollar by Planitir - MAATS" in ecb.credit_detail
    assert ecb.hosts == ("www.ecb.europa.eu",) and ecb.standby_hosts == ("api.frankfurter.dev",)
    assert ecb.period == 4 * 3600 and ecb.figure_credit == ECB_CREDIT
    assert ecb.url == "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
    assert ecb.standby_url.startswith("https://api.frankfurter.dev/v1/{since}..?base=USD")
    assert (fed.id, fed.label, fed.credit) == ("fed-dollar", "Fed dollar index", "Federal Reserve")
    assert fed.hosts == ("www.federalreserve.gov",) and fed.period == 12 * 3600
    assert fed.figure_credit == "Source: Board of Governors of the Federal Reserve System (H.10)."
    assert fed.url == fed.link == "https://www.federalreserve.gov/releases/h10/current/default.htm"
    assert sorted(PAGES) == ["diesel", "jet", "natgas", "wti"]
    assert all(url.startswith("https://www.eia.gov/dnav/") for url in [*PAGES.values(), BRENT_PAGE])
    # No key, no sign-up, nothing about the user in any address.
    everything = " ".join([*PAGES.values(), BRENT_PAGE, ecb.url, ecb.standby_url, fed.url]).lower()
    assert "key" not in everything and "token" not in everything and "@" not in everything
    # ONE reader of the Brent page and ONE queue: the news's own objects.
    assert eia.brent is news.oil_source() and isinstance(eia.brent, OilPrice)
    assert make_markets("live", news).fetcher is news.fetcher


async def test_the_exchange_rates_come_from_the_ecb_per_dollar(service, fetcher):
    service.answers[ECB_PATH] = dated(ECB_FILE, "Tue, 01 Dec 2026 14:56:34 GMT")
    source = EcbRates()
    source.url, source.hosts = service.base + ECB_PATH, LOCAL
    await source.fetch(fetcher, NOW)
    assert {figure_id: shown(reading) for figure_id, reading in source.readings.items()} == {
        "usd-eur": Reading(0.8, "2026-12-01", 0.8333, "2026-11-30"),
        "usd-gbp": Reading(0.72, "2026-12-01", 0.75, "2026-11-30"),
        "usd-jpy": Reading(150.0, "2026-12-01", 155.0, "2026-11-30"),
        "usd-cny": Reading(7.0, "2026-12-01", 7.0, "2026-11-30")}
    (request,) = service.seen
    assert request.headers["User-Agent"] == "MAATS/0.1 (desktop tracker)"
    assert request.query_string == "" and "Cookie" not in request.headers
    assert source.through_standby is False and source.remark == ""
    # Asked again: "only if changed", and "not changed" changes nothing.
    held = dict(source.readings)
    await source.fetch(fetcher, NOW + 4 * 3600)
    assert service.seen[1].headers["If-Modified-Since"] == "Tue, 01 Dec 2026 14:56:34 GMT"
    assert source.readings == held and len(service.seen) == 2


async def test_an_ecb_file_from_tomorrow_or_without_figures_costs_the_figures(service, fetcher):
    source = EcbRates()
    source.url, source.hosts = service.base + ECB_PATH, LOCAL
    service.answers[ECB_PATH] = ecb_file(("2026-12-03", {"USD": "1.25", "JPY": "187.5"}),
                                         ("2026-12-01", {"USD": "1.25", "JPY": "187.5"}))
    with pytest.raises(SourceError, match="no figure"):
        await source.fetch(fetcher, NOW)
    assert source.readings == {}
    service.answers[ECB_PATH] = b"x" * (600 * 1024)                  # over 512 kB: given up
    with pytest.raises(SourceError, match="larger"):
        await source.fetch(fetcher, NOW)
    assert service.paths() == [ECB_PATH, ECB_PATH]                   # an answer of the ECB's: no stand-by


async def test_the_stand_by_is_asked_only_when_the_ecb_cannot_be_reached_at_all(service, fetcher):
    asked = []

    def standby(request):
        asked.append(request.path_qs)
        return web.Response(body=STANDBY_ANSWER, content_type="application/json")
    service.answers["/v1/2026-11-22.."] = standby
    source = EcbRates()
    source.hosts = source.standby_hosts = LOCAL
    source.standby_url = service.base + "/v1/{since}..?base=USD&symbols=EUR,GBP,JPY,CNY"

    # The ECB answers, but badly: a 500, a 404, a 429 and a 503 never bring the stand-by in.
    source.url = service.base + ECB_PATH
    for status in (500, 404, 429, 503):
        service.answers[ECB_PATH] = lambda request, status=status: web.Response(status=status)
        with pytest.raises(Busy if status in (429, 503) else SourceError):
            await source.fetch(fetcher, NOW)
    assert asked == [] and source.readings == {}

    # Nobody listens at the ECB's address (as with the certificate that could not be checked).
    source.url = "http://127.0.0.1:9/eurofxref-hist-90d.xml"
    await source.fetch(fetcher, NOW)
    assert asked == ["/v1/2026-11-22..?base=USD&symbols=EUR,GBP,JPY,CNY"]       # once, ten days back
    assert shown(source.readings["usd-eur"]) == Reading(0.8, "2026-12-01", 0.8333, "2026-11-30", STANDBY_NOTE)
    assert source.readings["usd-jpy"] == Reading(150.0, "2026-12-01", 155.0, "2026-11-30", STANDBY_NOTE)
    assert STANDBY_NOTE == "Fetched through Frankfurter (frankfurter.dev)."
    assert source.through_standby is True
    assert source.remark == "The ECB could not be reached; the same rates were fetched through Frankfurter"
    assert source.credit_words().endswith("for information only. Fetched through Frankfurter (frankfurter.dev).")
    request = service.seen[-1]
    assert request.headers["User-Agent"] == "MAATS/0.1 (desktop tracker)"

    # Next time the ECB is tried FIRST again, and its own answer takes the note away.
    service.answers[ECB_PATH] = ECB_FILE
    source.url = service.base + ECB_PATH
    await source.fetch(fetcher, NOW + 4 * 3600)
    assert len(asked) == 1 and source.through_standby is False and source.remark == ""
    assert shown(source.readings["usd-eur"]) == Reading(0.8, "2026-12-01", 0.8333, "2026-11-30")
    assert "Frankfurter" not in source.credit_words()


async def test_when_the_stand_by_fails_too_the_ecbs_failure_is_the_one_told(service, fetcher):
    source = EcbRates()
    source.hosts = source.standby_hosts = LOCAL
    source.url = "http://127.0.0.1:9/eurofxref-hist-90d.xml"
    source.standby_url = service.base + "/v1/{since}..?base=USD&symbols=EUR,GBP,JPY,CNY"
    for answer in (None, b"<html>", lambda request: web.Response(status=429)):
        if answer is None:
            service.answers.pop("/v1/2026-11-22..", None)
        else:
            service.answers["/v1/2026-11-22.."] = answer
        with pytest.raises(SourceError, match="could not reach the service") as caught:
            await source.fetch(fetcher, NOW)
        assert not isinstance(caught.value, Busy)
    assert source.readings == {} and source.through_standby is False


async def test_the_dollar_index_comes_from_the_fed(service, fetcher):
    service.answers[FED_PATH] = dated(fed_page(), "Mon, 30 Nov 2026 21:15:05 GMT", "text/html")
    source = FedDollar()
    source.url, source.hosts = service.base + FED_PATH, LOCAL
    await source.fetch(fetcher, NOW)
    assert {"usd-index": shown(source.readings["usd-index"], 2)} == {
        "usd-index": Reading(109.99, "2026-11-27", 110.1, "2026-11-25")}
    await source.fetch(fetcher, NOW + 12 * 3600)
    assert service.seen[1].headers["If-Modified-Since"] == "Mon, 30 Nov 2026 21:15:05 GMT"
    assert service.seen[0].headers["User-Agent"] == "MAATS/0.1 (desktop tracker)"
    # A new layout: said so, the figure goes missing, and the whole page is asked for next time.
    service.answers[FED_PATH] = b"<html>new layout</html>"
    source._modified = None
    with pytest.raises(SourceError, match="the page holds no figure"):
        await source.fetch(fetcher, NOW)
    assert source.readings == {} and source._modified is None


# ------------------------------------------------------------------- the store

async def test_nothing_is_asked_until_the_layer_is_on_and_all_ten_figures_come(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock)
    changes = []
    markets.on_change = lambda: changes.append(markets.rev)
    await asyncio.sleep(0.1)
    assert service.seen == [] and markets.rev == 0
    assert markets.listing() == {"on": False, "rev": 0, "figures": []}
    assert markets.message() == {"t": "markets", "rev": 0, "figures": []}
    assert [entry["state"] for entry in markets.status()] == ["off", "off", "off"]

    await markets.start()
    assert markets.rev == 1                                          # switching on is a change
    assert {entry["state"] for entry in markets.status()} == {"connecting"}
    await until(lambda: len(markets.figures()) == 10)
    figures = markets.figures()
    assert [entry["id"] for entry in figures] == [spec.id for spec in SPECS]
    assert all(set(entry) == FIGURE_KEYS for entry in figures)
    found = by_id(figures)
    assert [(i, found[i]["value"], found[i]["previous"], found[i]["date"], found[i]["previous_date"])
            for i in ("brent", "wti", "natgas", "diesel", "jet")] == [
        ("brent", 71.8, 71.2, "2026-11-24", "2026-11-23"), ("wti", 67.24, 66.42, "2026-11-24", "2026-11-23"),
        ("natgas", 0.8, 0.78, "2026-11-24", "2026-11-23"), ("diesel", 2.793, 2.806, "2026-11-24", "2026-11-23"),
        # No figure on Monday: the previous one is last Friday's.
        ("jet", 2.4, 2.4, "2026-11-24", "2026-11-20")]
    assert (found["wti"]["change"], found["wti"]["change_pct"]) == (0.82, 1.23)
    assert (found["diesel"]["change"], found["diesel"]["change_pct"]) == (-0.013, -0.46)
    assert (found["jet"]["change"], found["jet"]["change_pct"]) == (0, 0)
    assert (found["usd-eur"]["value"], found["usd-eur"]["previous"], found["usd-eur"]["change"]) == (
        0.8, 0.8333, -0.0333)
    assert (found["usd-index"]["value"], found["usd-index"]["date"]) == (109.99, "2026-11-27")
    assert [(found[i]["age_days"], found[i]["age"]) for i in ("brent", "usd-eur", "usd-index")] == [
        (8, "days"), (1, "new"), (5, "days")]
    for entry in figures:
        energy = entry["group"] == "energy"
        assert entry["source_id"] == ("eia-prices" if energy else
                                      "fed-dollar" if entry["id"] == "usd-index" else "ecb-fx")
        assert entry["credit"] == (EIA_CREDIT if energy else entry["credit"])
        assert entry["credit_link"].startswith("https://")
    assert found["brent"]["credit_link"] == "https://www.eia.gov/dnav/pet/hist/RBRTED.htm"
    assert found["wti"]["credit_link"] == "https://www.eia.gov/dnav/pet/hist/RWTCD.htm"
    assert found["usd-gbp"]["credit"] == ECB_CREDIT and found["usd-gbp"]["note"] is None
    assert found["usd-index"]["credit"] == "Source: Board of Governors of the Federal Reserve System (H.10)."
    assert [found[i]["source"] for i in ("brent", "usd-eur", "usd-index")] == ["U.S. EIA", "ECB (recalculated)", "Federal Reserve"]
    assert found["diesel"]["note"] == found["jet"]["note"] == "A US wholesale price, not a bunker price."
    assert found["brent"]["note"] is None

    # Seven requests for ten figures, one at a time, each page once.
    assert sorted(service.paths()) == sorted([*EIA_PATHS.values(), ECB_PATH, FED_PATH])
    assert all(request.headers["User-Agent"] == "MAATS/0.1 (desktop tracker)" for request in service.seen)
    assert markets.rev > 1 and changes and changes[-1] == markets.rev
    assert markets.listing() == {"on": True, "rev": markets.rev, "figures": figures}
    assert markets.message() == {"t": "markets", "rev": markets.rev, "figures": figures}
    status = {entry["id"]: entry for entry in markets.status()}
    assert [(entry["state"], entry["count"], entry["kind"], entry["age"]) for entry in status.values()] == [
        ("live", 5, "markets", 0), ("live", 4, "markets", 0), ("live", 1, "markets", 0)]
    assert status["ecb-fx"]["link"].startswith("https://www.ecb.europa.eu/stats/policy_and_exchange_rates/")
    assert status["eia-prices"]["credit_detail"].startswith("Source: U.S. Energy Information Administration, oil, gas")
    # With only Markets on, the news's own entry for the oil price stays off.
    assert news.status()[0]["state"] == "off" and news.oil() is None

    # Off: every request stops and nothing is given out; what is held stays in memory.
    await markets.stop()
    asked = len(service.seen)
    assert markets.listing() == {"on": False, "rev": 0, "figures": []} and markets.figures() == []
    assert [(entry["state"], entry["count"], entry["age"]) for entry in markets.status()] == [("off", 0, None)] * 3
    # On again inside every source's period: nobody is asked, and the figures are there at once.
    rev = markets.rev
    await markets.start()
    assert markets.rev == rev + 1 and len(markets.figures()) == 10
    await asyncio.sleep(0.2)
    assert len(service.seen) == asked
    await markets.stop()


async def test_each_source_keeps_its_own_pace_and_asks_only_if_changed(service, fetcher):
    serve_all(service)
    # (Early in the UTC day, so that twelve hours on it is still the same day: no figure grows older.)
    start = NOW - 11 * 3600
    clock = Clock(start)
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock)
    await markets.start()
    await until(lambda: len(markets.figures()) == 10)
    rev = markets.rev

    def asked_since(count):
        return sorted(request.path for request in service.seen[count:])

    # 4 hours on: only the ECB's file is due; "not modified" changes nothing.
    count, clock.now = len(service.seen), start + 4 * 3600 + 1
    markets.poke()
    await until(lambda: len(service.seen) == count + 1)
    await asyncio.sleep(0.1)
    assert asked_since(count) == [ECB_PATH]
    assert service.seen[-1].headers["If-Modified-Since"] == "Tue, 01 Dec 2026 14:56:34 GMT"
    # 6 hours on: the five EIA pages, each with its own ETag.
    count, clock.now = len(service.seen), start + 6 * 3600 + 2
    markets.poke()
    await until(lambda: len(service.seen) == count + 5)
    await asyncio.sleep(0.1)
    assert asked_since(count) == sorted(EIA_PATHS.values())
    assert {request.path: request.headers["If-None-Match"] for request in service.seen[count:]} == {
        path: f'"{name}-w48"' for name, path in EIA_PATHS.items()}
    # 12 hours on: the Fed's page (and the ECB's and EIA's again).
    count, clock.now = len(service.seen), start + 12 * 3600 + 3
    markets.poke()
    await until(lambda: len(service.seen) == count + 7)
    assert FED_PATH in asked_since(count)
    assert markets.rev == rev and len(markets.figures()) == 10       # nothing changed, nothing told
    await markets.stop()


async def test_a_new_figure_and_a_new_age_are_changes(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("ecb-fx",))
    await markets.start()
    await until(lambda: len(markets.figures()) == 4)
    rev = markets.rev
    assert by_id(markets.figures())["usd-jpy"]["age"] == "new"
    # Three days on, nothing new from the ECB (a 304): the figures are now 4 days old.
    clock.now = NOW + 3 * 86400
    markets.poke()
    await until(lambda: markets.rev == rev + 1)
    assert by_id(markets.figures())["usd-jpy"]["age_days"] == 4
    assert by_id(markets.figures())["usd-jpy"]["age"] == "days"
    # A new day in the file.
    service.answers[ECB_PATH] = ecb_file(
        ("2026-12-04", {"USD": "1.25", "JPY": "200", "GBP": "0.9", "CNY": "8.75"}),
        ("2026-12-01", {"USD": "1.25", "JPY": "187.5", "GBP": "0.9", "CNY": "8.75"}))
    clock.now += 4 * 3600 + 1
    markets.poke()
    await until(lambda: markets.rev == rev + 2)
    yen = by_id(markets.figures())["usd-jpy"]
    assert (yen["value"], yen["previous"], yen["change"], yen["date"], yen["previous_date"], yen["age"]) == (
        160.0, 150.0, 10.0, "2026-12-04", "2026-12-01", "new")
    await markets.stop()


async def test_a_failing_source_backs_off_says_so_and_keeps_what_it_holds(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("fed-dollar",))
    (fed,) = markets.sources
    service.answers[FED_PATH] = lambda request: web.Response(status=500)
    await markets.start()
    await until(lambda: fed.failures == 1)
    (entry,) = markets.status()
    assert entry["state"] == "error" and entry["count"] == 0         # it holds nothing
    assert entry["detail"] == "Fed dollar index: the service answered HTTP 500; trying again in 15 min"
    assert fed.next_at == NOW + 15 * 60
    # Each failure doubles the wait, up to 6 hours.
    waits = []
    for _ in range(6):
        clock.now = fed.next_at + 1
        failures = fed.failures
        markets.poke()
        await until(lambda: fed.failures == failures + 1)
        waits.append(fed.next_at - clock.now)
    assert waits == [1800, 3600, 7200, 14400, 21600, 21600]
    # Off and on again while it waits: it still says so, and nobody is asked sooner.
    asked = len(service.seen)
    await markets.stop()
    clock.now += 3600
    await markets.start()
    await asyncio.sleep(0.15)
    (entry,) = markets.status()
    assert entry["state"] == "error" and "trying again in 5 h" in entry["detail"]
    assert len(service.seen) == asked
    # It answers again: live, and the trouble is forgotten.
    service.answers[FED_PATH] = fed_page()
    clock.now = fed.next_at + 1
    markets.poke()
    await until(lambda: len(markets.figures()) == 1)
    (entry,) = markets.status()
    assert (entry["state"], entry["detail"], entry["count"]) == ("live", "", 1) and fed.failures == 0
    # It fails after having answered: the older figure stays on show, and the entry says "stale".
    service.answers[FED_PATH] = lambda request: web.Response(status=429, headers={"Retry-After": "7200"})
    clock.now = fed.next_at + 1
    markets.poke()
    await until(lambda: fed.failures == 1)
    (entry,) = markets.status()
    assert entry["state"] == "stale" and entry["count"] == 1 and len(markets.figures()) == 1
    assert "asked us to slow down" in entry["detail"]
    assert fed.next_at - clock.now == 7200                           # for as long as it says
    await markets.stop()


async def test_an_eia_round_ends_at_the_first_page_that_asks_for_a_pause(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    (eia,) = markets.sources
    service.answers[EIA_PATHS["wti"]] = lambda request: web.Response(status=503)
    await markets.start()
    await until(lambda: eia.failures == 1)
    # Brent first, then the first sibling, which says 503: the three others are not asked.
    assert service.paths() == [EIA_PATHS["brent"], EIA_PATHS["wti"]]
    (entry,) = markets.status()
    assert entry["state"] == "stale" and entry["count"] == 1         # Brent came through
    assert [figure["id"] for figure in markets.figures()] == ["brent"]
    assert eia.due_at() >= NOW + 15 * 60
    await markets.stop()


async def test_a_page_that_cannot_be_read_costs_that_one_figure(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    (eia,) = markets.sources
    service.answers[EIA_PATHS["natgas"]] = b"<html>new layout</html>"
    service.answers[EIA_PATHS["diesel"]] = lambda request: web.Response(status=404)
    await markets.start()
    await until(lambda: eia.failures == 1)
    assert len(service.seen) == 5                                    # the others were still read
    assert [figure["id"] for figure in markets.figures()] == ["brent", "wti", "jet"]
    (entry,) = markets.status()
    assert entry["state"] == "stale" and entry["count"] == 3
    assert entry["detail"] == "EIA energy prices: Nat gas: the page holds no figure; trying again in 15 min"
    # A figure that was held and whose page then loses its table goes missing: never an older one shown as new.
    serve_all(service)
    clock.now = eia.due_at() + 1
    markets.poke()
    await until(lambda: len(markets.figures()) == 5 and eia.failures == 0)
    assert markets.status()[0]["state"] == "live"
    service.answers[EIA_PATHS["jet"]] = b"<html>new layout</html>"
    clock.now = eia.pages_at + 1                                     # (Brent's own time comes sooner)
    markets.poke()
    await until(lambda: eia.failures == 1)
    assert [figure["id"] for figure in markets.figures()] == ["brent", "wti", "natgas", "diesel"]
    await markets.stop()


async def test_the_ecb_entry_says_when_the_rates_came_through_the_stand_by(service, fetcher):
    service.answers["/v1/2026-11-22.."] = STANDBY_ANSWER
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("ecb-fx",))
    (ecb,) = markets.sources
    ecb.url = "http://127.0.0.1:9/eurofxref-hist-90d.xml"
    await markets.start()
    await until(lambda: len(markets.figures()) == 4)
    (entry,) = markets.status()
    assert entry["state"] == "live" and entry["count"] == 4
    assert entry["detail"] == "The ECB could not be reached; the same rates were fetched through Frankfurter"
    assert entry["credit_detail"].endswith("Fetched through Frankfurter (frankfurter.dev).")
    for made in markets.figures():
        assert made["note"] == "Fetched through Frankfurter (frankfurter.dev)."
        assert made["credit"] == ECB_CREDIT and made["source_id"] == "ecb-fx"
    assert ecb.next_at == NOW + 4 * 3600                             # its usual pace, not a back-off
    await markets.stop()


async def test_with_no_source_the_switch_drives_nothing(fetcher):
    markets = make_markets("none", make_news("none"))
    assert markets.sources == [] and markets.status() == []
    await markets.start()
    assert markets.listing() == {"on": True, "rev": 1, "figures": []}
    await asyncio.sleep(0.1)
    assert markets.fetcher.requests == 0
    await markets.stop()
    assert markets.listing() == {"on": False, "rev": 0, "figures": []}


# ------------------------------------------- the Brent page, shared with the news

async def test_brent_is_one_object_and_the_news_and_the_ribbon_never_disagree(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    (eia,) = markets.sources
    oil = news.oil_source()
    assert eia.brent is oil
    told = []
    markets.on_change = lambda: told.append(by_id(markets._figures()).get("brent", {}).get("value"))

    # Both layers on: the page is asked ONCE, and by the news.
    await news.start()
    await markets.start()
    await until(lambda: len(markets.figures()) == 5 and news.oil() is not None)
    assert service.paths().count(EIA_PATHS["brent"]) == 1
    assert oil.requests == 1                                         # the news store's run of it
    brent = by_id(markets.figures())["brent"]
    assert (brent["value"], brent["previous"], brent["date"]) == (
        news.oil()["brent"], news.oil()["previous"], news.oil()["date"]) == (71.8, 71.2, "2026-11-24")
    assert news.message()["oil"]["brent"] == markets.message()["figures"][0]["value"]

    # A new week on the page, fetched by the NEWS: the ribbon has it in the same breath.
    service.answers[EIA_PATHS["brent"]] = conditional(eia_page("71.20", "71.80", "72.50", "73.10", ""), '"w49"')
    clock.now = oil.next_at + 1
    news._poke.set()
    await until(lambda: news.oil()["brent"] == 73.1)
    await until(lambda: 73.1 in told)
    brent = by_id(markets.figures())["brent"]
    assert (brent["value"], brent["previous"], brent["date"], brent["previous_date"]) == (
        73.1, 72.5, "2026-11-26", "2026-11-25")
    assert service.paths().count(EIA_PATHS["brent"]) == 2
    await news.stop()
    await markets.stop()


async def test_with_only_markets_on_the_markets_run_the_brent_page_with_its_one_pacing(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    oil = news.oil_source()
    await markets.start()
    await until(lambda: len(markets.figures()) == 5)
    assert service.paths().count(EIA_PATHS["brent"]) == 1
    assert oil.next_at == NOW + 6 * 3600 and oil.answered == NOW     # the pacing lives on the object
    assert news.status()[0]["state"] == "off"

    # News comes on inside the period: it has the figure at once and asks nobody.
    clock.now = NOW + 3600
    await news.start()
    await asyncio.sleep(0.15)
    assert news.oil()["brent"] == 71.8 and news.status()[0]["state"] == "live"
    assert service.paths().count(EIA_PATHS["brent"]) == 1
    # News goes off again; when the page is due it is the markets that ask it, "only if changed".
    await news.stop()
    count, clock.now = len(service.seen), NOW + 6 * 3600 + 1
    markets.poke()
    await until(lambda: len(service.seen) == count + 5)
    brent_asks = [request for request in service.seen[count:] if request.path == EIA_PATHS["brent"]]
    assert len(brent_asks) == 1 and brent_asks[0].headers["If-None-Match"] == '"brent-w48"'
    assert oil.next_at == clock.now + 6 * 3600
    await markets.stop()


async def test_oil_switched_off_in_the_news_leaves_brent_on_the_ribbon(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    news.set_switches(["oil"])
    markets = local_markets(service, news, clock, only=("eia-prices",))
    await news.start()
    await markets.start()
    await until(lambda: len(markets.figures()) == 5)
    assert news.oil() is None and news.status()[0]["state"] == "off"         # out of the News panel only
    assert by_id(markets.figures())["brent"]["value"] == 71.8
    assert service.paths().count(EIA_PATHS["brent"]) == 1
    await news.stop()
    await markets.stop()


async def test_two_askers_at_the_same_moment_make_one_request(service, fetcher):
    release = asyncio.Event()

    async def slow(request):
        await release.wait()
        return web.Response(body=EIA_BODIES["brent"], content_type="text/html", headers={"ETag": '"w48"'})
    service.answers[EIA_PATHS["brent"]] = slow
    oil = OilPrice()
    oil.url, oil.hosts = service.base + EIA_PATHS["brent"], LOCAL
    first = asyncio.create_task(oil.fetch(fetcher, NOW))
    await until(lambda: len(service.seen) == 1)
    second = asyncio.create_task(oil.fetch(fetcher, NOW))
    await asyncio.sleep(0.05)
    release.set()
    assert await first == [] and await second is None                # the second shares the first's answer
    assert len(service.seen) == 1 and oil.oil["brent"] == 71.8 and oil.previous_date == "2026-11-23"

    # A failure is shared too ...
    release.clear()

    async def broken(request):
        await release.wait()
        return web.Response(status=500)
    service.answers[EIA_PATHS["brent"]] = broken
    first = asyncio.create_task(oil.fetch(fetcher, NOW))
    await until(lambda: len(service.seen) == 2)
    second = asyncio.create_task(oil.fetch(fetcher, NOW))
    await asyncio.sleep(0.05)
    release.set()
    outcomes = await asyncio.gather(first, second, return_exceptions=True)
    assert all(isinstance(outcome, SourceError) for outcome in outcomes) and len(service.seen) == 2
    # ... but an asker that was stopped half-way leaves the other to ask for itself.
    release.clear()
    service.answers[EIA_PATHS["brent"]] = slow
    first = asyncio.create_task(oil.fetch(fetcher, NOW))
    await until(lambda: len(service.seen) == 3)
    second = asyncio.create_task(oil.fetch(fetcher, NOW))
    await asyncio.sleep(0.05)
    first.cancel()
    release.set()
    assert await second is not None and len(service.seen) == 4


async def test_one_layer_going_off_does_not_cut_the_others_request(service, fetcher):
    release = asyncio.Event()

    async def slow(request):
        await release.wait()
        return web.Response(body=ECB_FILE, content_type="text/xml")
    serve_all(service)
    service.answers[ECB_PATH] = slow
    service.answers["/v1/2026-11-22.."] = STANDBY_ANSWER
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("ecb-fx",))
    await news.start()
    await until(lambda: news.oil() is not None)
    await markets.start()
    await until(lambda: ECB_PATH in service.paths())
    await news.stop()                                                # the news leaves the queue ...
    assert fetcher._session is not None                              # ... which the markets still use
    release.set()
    await until(lambda: len(markets.figures()) == 4)
    assert all(made["note"] is None for made in markets.figures())   # the ECB's own answer, no stand-by
    assert "/v1/2026-11-22.." not in service.paths()
    await markets.stop()
    assert fetcher._session is None                                  # the last one out closes it


async def test_every_request_goes_through_the_one_queue_two_seconds_apart(service):
    serve_all(service)
    queue = Fetcher(allow_http=True, gap=0.3)
    clock = Clock()
    news = local_news(service, queue, clock)
    markets = local_markets(service, news, clock)
    assert markets.fetcher is news.fetcher is queue
    try:
        await news.start()
        await markets.start()
        await until(lambda: len(markets.figures()) == 10, seconds=10)
    finally:
        await news.stop()
        await markets.stop()
    assert queue.requests == 7 == len(service.seen)
    gaps = [later - earlier for earlier, later in zip(service.times, service.times[1:])]
    assert all(gap >= 0.28 for gap in gaps), gaps
    assert Fetcher().gap == 2.0                                      # the real queue: never two within 2 s



# ------------------------------------------------- what two reviews found

def brent_page(*weeks: tuple) -> bytes:
    """A Brent page of the weeks given: ("2026 Nov-23 to Nov-27", cells...)."""
    return ("<html><body><table>\n" + "".join(week(words, *cells) for words, *cells in weeks)
            + "</table></body></html>").encode()


async def test_a_brent_page_dated_in_the_future_never_shows_as_today(service, fetcher):
    # A week of 2099 after the real one: its days have not come, so they are no days.
    service.answers[EIA_PATHS["brent"]] = brent_page(
        ("2026 Nov-23 to Nov-27", "71.20", "71.80", "", "", ""),
        ("2099 Nov-23 to Nov-27", "88.00", "99.00", "", "", ""))
    oil = OilPrice()
    oil.url, oil.hosts = service.base + EIA_PATHS["brent"], LOCAL
    await oil.fetch(fetcher, NOW)
    assert (oil.oil["brent"], oil.oil["previous"], oil.oil["date"], oil.previous_date) == (
        71.8, 71.2, "2026-11-24", "2026-11-23")
    # Today itself is not the future; tomorrow is.
    service.answers[EIA_PATHS["brent"]] = brent_page(("2026 Nov-30 to Dec- 4", "70.00", "70.50", "72.00", "73.00", ""))
    await oil.fetch(fetcher, NOW)
    assert (oil.oil["brent"], oil.oil["date"]) == (72.0, "2026-12-02")
    # Nothing but days that have not come: no price, said so, and the figure held is kept with its date.
    service.answers[EIA_PATHS["brent"]] = brent_page(("2099 Nov-23 to Nov-27", "88.00", "99.00", "", "", ""))
    with pytest.raises(SourceError, match="no price"):
        await oil.fetch(fetcher, NOW)
    assert oil.oil["date"] == "2026-12-02"


async def test_the_ribbon_and_the_news_drop_a_future_dated_brent_alike(service, fetcher):
    serve_all(service)
    service.answers[EIA_PATHS["brent"]] = brent_page(
        ("2026 Nov-23 to Nov-27", "71.20", "71.80", "", "", ""),
        ("2099 Nov-23 to Nov-27", "88.00", "99.00", "", "", ""))
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    await news.start()
    await markets.start()
    await until(lambda: len(markets.figures()) == 5)
    brent = by_id(markets.figures())["brent"]
    assert (brent["value"], brent["date"], brent["age_days"], brent["age"]) == (71.8, "2026-11-24", 8, "days")
    assert (news.oil()["brent"], news.oil()["date"]) == (71.8, "2026-11-24")
    await news.stop()
    await markets.stop()


async def test_a_brent_price_too_far_from_the_one_before_is_shown_nowhere(service, fetcher):
    serve_all(service)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    oil = news.oil_source()
    await markets.start()                                            # News is off: the markets run Brent
    await until(lambda: len(markets.figures()) == 5)
    assert by_id(markets.figures())["brent"]["value"] == 71.8
    # The page now says 8.00 after 71.20: inside what oil can cost, but no day's trading.
    service.answers[EIA_PATHS["brent"]] = brent_page(("2026 Nov-23 to Nov-27", "71.20", "8.00", "", "", ""))
    clock.now = oil.next_at + 1
    markets.poke()
    await until(lambda: oil.failures == 1)
    await until(lambda: "brent" not in by_id(markets.figures()))
    # Gone, with the reason; never the absurd figure, and never the older one as if it were new.
    assert oil.oil is None
    assert "too far from the one before it to be believed" in oil.problem
    assert [figure["id"] for figure in markets.figures()] == ["wti", "natgas", "diesel", "jet"]
    (entry,) = markets.status()
    assert entry["state"] == "stale" and "too far from the one before" in entry["detail"]
    # The News panel's oil line is made from the same object: it has no price either.
    await news.start()
    assert news.oil() is None
    await news.stop()
    # The whole page is asked for again next time (no "only if changed"), and a sane page brings it back.
    serve_all(service)
    count, clock.now = len(service.seen), oil.next_at + 1
    markets.poke()
    await until(lambda: oil.oil is not None)
    again = [request for request in service.seen[count:] if request.path == EIA_PATHS["brent"]]
    assert "If-None-Match" not in again[0].headers
    assert by_id(markets.figures())["brent"]["value"] == 71.8
    await markets.stop()


async def test_a_sibling_page_that_cannot_be_believed_says_why(service, fetcher):
    serve_all(service)
    # WTI: a week that has not come. Jet fuel: 9.000 after 2.400.
    service.answers[EIA_PATHS["wti"]] = brent_page(("2099 Nov-23 to Nov-27", "66.42", "67.24", "", "", ""))
    service.answers[EIA_PATHS["jet"]] = eia_page("2.400", "9.000", "", "", "",
                                                 before=("2.30", "2.31", "2.32", "2.33", "2.40"))
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    (eia,) = markets.sources
    await markets.start()
    await until(lambda: eia.failures == 1)
    assert [figure["id"] for figure in markets.figures()] == ["brent", "natgas", "diesel"]
    assert markets.status()[0]["detail"] == (
        "EIA energy prices: WTI: the newest figure is dated in the future; trying again in 15 min")
    await markets.stop()


async def test_a_page_that_keeps_failing_keeps_its_back_off_whatever_brent_does(service, fetcher):
    serve_all(service)
    service.answers[EIA_PATHS["jet"]] = lambda request: web.Response(status=500)
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("eia-prices",))
    (eia,) = markets.sources
    oil = news.oil_source()
    await markets.start()                                            # News is off: the markets run Brent
    await until(lambda: eia.failures == 1)
    assert eia.pages_at == NOW + 15 * 60
    # Four more rounds, each waited for twice as long: 30 minutes, 1, 2 and 4 hours.
    for failures, pause in ((2, 30 * 60), (3, 3600), (4, 2 * 3600), (5, 4 * 3600)):
        clock.now = eia.pages_at + 1
        markets.poke()
        await until(lambda: eia.failures == failures)
        assert eia.pages_at == clock.now + pause
    waiting_until, problem = eia.pages_at, eia.problem
    assert problem.startswith("Jet fuel: ")
    # Now the Brent page alone is due (six hours after its last answer), and it answers.
    assert oil.next_at < waiting_until
    count, clock.now = len(service.seen), oil.next_at + 1
    markets.poke()
    await until(lambda: len(service.seen) == count + 1)
    await until(lambda: oil.next_at > clock.now)
    await asyncio.sleep(0.1)
    assert [request.path for request in service.seen[count:]] == [EIA_PATHS["brent"]]
    # The four pages' back-off is exactly as it was, and the source still says what is wrong.
    assert (eia.failures, eia.pages_at, eia.problem) == (5, waiting_until, problem)
    (entry,) = markets.status()
    assert entry["state"] == "stale" and "Jet fuel" in entry["detail"]
    # The next round of the pages waits the six hours the back-off promises, not fifteen minutes.
    clock.now = eia.pages_at + 1
    markets.poke()
    await until(lambda: eia.failures == 6)
    assert eia.pages_at == clock.now + 6 * 3600
    # In all: Brent twice (once "only if changed"), the failing page once a round, six rounds.
    paths = service.paths()
    assert paths.count(EIA_PATHS["brent"]) == 2 and paths.count(EIA_PATHS["jet"]) == 6
    await markets.stop()


async def test_one_currency_that_cannot_be_believed_is_left_out_and_named(service, fetcher):
    # The yen at 400 a dollar the day after 155: inside its band, but no day's move.
    service.answers[ECB_PATH] = dated(ecb_file(
        ("2026-12-01", {"USD": "1.2500", "JPY": "500.00", "GBP": "0.90000", "CNY": "8.7500"}),
        ("2026-11-30", {"USD": "1.2000", "JPY": "186.00", "GBP": "0.90000", "CNY": "8.4000"})),
        "Tue, 01 Dec 2026 14:56:34 GMT")
    clock = Clock()
    news = local_news(service, fetcher, clock)
    markets = local_markets(service, news, clock, only=("ecb-fx",))
    await markets.start()
    await until(lambda: len(markets.figures()) == 3)
    assert [figure["id"] for figure in markets.figures()] == ["usd-eur", "usd-gbp", "usd-cny"]
    (entry,) = markets.status()
    assert entry["state"] == "live" and entry["count"] == 3
    assert entry["detail"] == ("USD/JPY: the newest figure is too far from the one before it to be believed; "
                               "it is left out")
    await markets.stop()


async def test_a_redirect_to_a_very_long_host_name_is_refused_in_few_words(service, fetcher):
    long_host = "c" * 3000 + ".example"
    service.answers["/moved"] = lambda request: web.Response(status=302, headers={"Location": f"https://{long_host}/"})
    with pytest.raises(SourceError) as refused:
        await fetcher.get(service.base + "/moved", LOCAL)
    words = str(refused.value)
    assert words == "c" * 60 + "... is not one of this source's hosts" and len(words) < 110
    assert len(service.seen) == 1                                    # and nobody was asked there
    # A short name is still given whole.
    service.answers["/moved"] = lambda request: web.Response(status=302, headers={"Location": "https://other.example/"})
    with pytest.raises(SourceError, match="^other.example is not one of this source's hosts$"):
        await fetcher.get(service.base + "/moved", LOCAL)
