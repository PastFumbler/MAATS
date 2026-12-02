"""The US dollar against the euro, the pound, the yen and the yuan: the
European Central Bank's daily reference rates, recalculated per dollar.

    GET https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml
    -> XML, about 70 kB, the last 64 working days, newest first:

       <Cube><Cube time="2026-12-01"><Cube currency="USD" rate="1.0907"/>
             <Cube currency="JPY" rate="174.37"/> ...

The file gives units of each currency for ONE EURO. MAATS shows units for
ONE US DOLLAR, so that "up" always means a stronger dollar: euros = 1 / USD
rate; the others = their rate / USD rate. The ECB's terms ask that a
recalculation "must be stated explicitly": the ribbon's own "Sources" line
says "ECB (recalculated)", and each figure's card and the credits panel say
it in full.

Asked every 4 hours at most, "only if changed" (If-Modified-Since; checked
on 2 December 2026: the ECB answered 304): the file changes once a working
day, about 16:00 Central European time. No key, no sign-up. Terms: free use,
"the ECB must be cited as the source" (docs/research/markets.md).

THE STAND-BY. On 2 December 2026 the engine's web client could not reach the
ECB at first on this PC: a certificate error that Windows' own client did not
have (Python on Windows trusts only the root certificates Windows has already
fetched). Only when the ECB cannot be reached AT ALL (no connection, a
certificate that cannot be checked, no answer in time; not a 429, a 503 or
any other answer of the ECB's) the same round asks Frankfurter once:

    GET https://api.frankfurter.dev/v1/2026-11-22..?base=USD&symbols=EUR,GBP,JPY,CNY
    -> {"base":"USD","rates":{"2026-11-30":{"CNY":6.6525,"EUR":0.91794,...},"2026-12-01":{...}}}

a free open service that republishes the ECB's rates, already per dollar
(the same figures to the last digit shown). The figures then carry a note
saying so, and the ECB is tried first again next time.

Frankfurter marks this /v1/ address "deprecated" but says it stays
available; the stand-by should move to its /v2/ address some day
(docs/KNOWN-ISSUES.md).

Everything either service sends is untrusted: the XML is read without
DOCTYPE or entities (the news's own guard), and a rate that is not plain
digits with a decimal point, lies outside what that currency can be, moved
further in a day than a currency does, or a day that is no day or lies in
the future, costs that one figure. The source then says which figure it left
out and why, while the others stay on show.
"""

import json
import math
from datetime import datetime, timedelta, timezone

from ..cameras.base import SourceError
from ..news.feeds import parse_xml
from ..news.sources.oil import read_number
from .base import BY_ID, MarketSource, pick

URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
STANDBY = "https://api.frankfurter.dev/v1/{since}..?base=USD&symbols=EUR,GBP,JPY,CNY"
STANDBY_DAYS = 10                   # how far back the stand-by is asked for
MAX_BYTES = 512 * 1024              # the file was 69 kB on the day it was read
STANDBY_MAX_BYTES = 64 * 1024       # the stand-by's answer was 432 bytes
MAX_DAYS = 120                      # days read from one answer, at most
CURRENCIES = {"usd-eur": "EUR", "usd-gbp": "GBP", "usd-jpy": "JPY", "usd-cny": "CNY"}
STANDBY_NOTE = "Fetched through Frankfurter (frankfurter.dev)."
STANDBY_REMARK = "The ECB could not be reached; the same rates were fetched through Frankfurter"


def _rate(text) -> float | None:
    rate = read_number(text)
    return rate if rate is not None and math.isfinite(rate) and rate > 0 else None


def _local(tag) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def read_ecb(body: bytes) -> dict[str, list[tuple[str, float]]]:
    """figure id -> [(day, units for one US dollar), ...] from the ECB's
    file. A day without a usable dollar rate gives nothing; a currency
    without a usable rate on a day gives nothing for that day."""
    root = parse_xml(body, "file")
    rows: dict[str, list[tuple[str, float]]] = {figure_id: [] for figure_id in CURRENCIES}
    days = [cube for cube in root.iter() if _local(cube.tag) == "Cube" and cube.get("time")]
    for cube in days[:MAX_DAYS]:
        day = cube.get("time")
        per_euro = {child.get("currency"): _rate(child.get("rate")) for child in cube
                    if _local(child.tag) == "Cube"}
        dollar = per_euro.get("USD")
        if dollar is None:
            continue
        rows["usd-eur"].append((day, 1.0 / dollar))
        for figure_id, currency in CURRENCIES.items():
            if currency != "EUR" and per_euro.get(currency) is not None:
                rows[figure_id].append((day, per_euro[currency] / dollar))
    return rows


def read_standby(body: bytes) -> dict[str, list[tuple[str, float]]]:
    """The same rows from Frankfurter's answer, which is already per dollar."""
    try:
        answer = json.loads(body)
    except (ValueError, RecursionError):
        raise SourceError("the stand-by's answer is not readable") from None
    rates = answer.get("rates") if isinstance(answer, dict) else None
    if not isinstance(rates, dict) or answer.get("base") != "USD":
        raise SourceError("the stand-by's answer is not the rates per US dollar")
    rows: dict[str, list[tuple[str, float]]] = {figure_id: [] for figure_id in CURRENCIES}
    for day, values in list(rates.items())[:MAX_DAYS]:
        if not isinstance(values, dict):
            continue
        for figure_id, currency in CURRENCIES.items():
            value = values.get(currency)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                rows[figure_id].append((day, value))
    return rows


class EcbRates(MarketSource):
    id, label = "ecb-fx", "ECB exchange rates"
    credit = "ECB (recalculated)"
    link = ("https://www.ecb.europa.eu/stats/policy_and_exchange_rates/"
            "euro_reference_exchange_rates/html/index.en.html")
    credit_detail = ("Exchange rates: European Central Bank, euro foreign exchange reference rates, "
                     "recalculated per US dollar by Planitir - MAATS. One figure each working day; "
                     "for information only.")
    figure_credit = ("Source: European Central Bank, euro foreign exchange reference rates. "
                     "Recalculated per US dollar by Planitir - MAATS.")
    hosts = ("www.ecb.europa.eu",)
    standby_hosts = ("api.frankfurter.dev",)
    period = 4 * 3600.0
    figures = tuple(CURRENCIES)
    url = URL
    standby_url = STANDBY

    def __init__(self):
        super().__init__()
        self.through_standby = False    # the figures held came through Frankfurter
        self.left_out: list[str] = []   # why a figure of the last answer was not taken
        self._modified: str | None = None

    def credit_words(self) -> str:
        return f"{self.credit_detail} {STANDBY_NOTE}" if self.through_standby else self.credit_detail

    async def fetch(self, fetcher, now: float) -> None:
        today = datetime.fromtimestamp(now, timezone.utc).date()
        try:
            answer = await fetcher.get(self.url, self.hosts, modified=self._modified,
                                       max_bytes=MAX_BYTES, accept="application/xml, text/xml")
        except SourceError as error:
            if not getattr(error, "unreachable", False):
                raise
            # Not reached at all: the stand-by, once. If it fails too, the ECB's failure is the one told.
            since = (today - timedelta(days=STANDBY_DAYS)).isoformat()
            try:
                standby = await fetcher.get(self.standby_url.format(since=since), self.standby_hosts,
                                            max_bytes=STANDBY_MAX_BYTES, accept="application/json")
                self._take(read_standby(standby.body), today, STANDBY_NOTE)
            except SourceError:
                raise error from None
            self.through_standby = True
            self.remark = "; ".join([STANDBY_REMARK, *self.left_out])
            self._modified = None       # the ECB's whole file is wanted next time
            return
        if not answer.changed:
            return                      # the file is as it was: the figures held stand
        self._take(read_ecb(answer.body), today, None)
        # (A figure left out is said although the source answered: the others are on show.)
        self.through_standby, self.remark = False, "; ".join(self.left_out)
        self._modified = answer.modified

    def _take(self, rows: dict, today, note: str | None) -> None:
        readings, why = {}, []
        for figure_id in CURRENCIES:
            reading = pick(BY_ID[figure_id], rows.get(figure_id, ()), today, note, why=why)
            if reading is not None:
                readings[figure_id] = reading
        if not readings:
            raise SourceError(f"the file holds no figure ({why[0]})" if why else "the file holds no figure")
        self.readings = readings
        self.left_out = [f"{reason}; it is left out" for reason in why]
