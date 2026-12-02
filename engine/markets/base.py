"""What a market figure is, and what a market source is.

The ten figures and their fixed order are the table in docs/ARCHITECTURE.md
("Markets"); nothing here contacts anything.

    class Somewhere(MarketSource):
        id = "somewhere"                    # the id of its status entry
        label = "Somewhere prices"          # shown to the user
        credit = "Somewhere"                # a few words for the ribbon's "Sources:" line
        link = "https://prices.example/"    # where the credit links to
        credit_detail = "..."               # the full wording for the credits panel
        figure_credit = "Source: ..."       # the line each of its figures carries ("{date}" becomes
                                            # the figure's own day, "24 Nov 2026")
        hosts = ("prices.example",)         # nothing else is ever asked
        period = 6 * 3600.0                 # never asked more often than this

        async def fetch(self, fetcher, now) -> None: ...

`fetch` makes its requests through `fetcher.get(url, self.hosts, ...)` (the
news's one polite queue, engine/news/fetch.py) and keeps what it read in
`self.readings`. It raises SourceError when an answer cannot be used: the
store keeps what the source holds, says why, and tries again later, waiting
longer each time. The pacing (`next_at`, `failures`) lives on the source
object, so it outlasts one run of the layer: switching the layer off and on
brings no request forward.
"""

import math
from dataclasses import dataclass
from datetime import date

from ..news.sources import oil
from ..news.sources.oil import swung
from ..news.store import note_answer, note_failure


@dataclass(frozen=True)
class Spec:
    id: str
    short: str
    name: str
    unit: str
    decimals: int
    group: str                      # energy | currency
    low: float                      # a value outside low..high cannot be this figure
    high: float
    swing: float                    # nor can one more than this many times the figure before it (or under 1/this)
    note: str | None = None


WHOLESALE = "A US wholesale price, not a bunker price."

# The fixed order every answer and message keeps.
# The bands and the swings are wide enough for every day these figures have
# ever had (natural gas has trebled in a day; the others have never doubled)
# and narrow enough that a broken or tampered page cannot put nonsense on
# show. Diesel and jet fuel keep the three decimals EIA publishes, so that
# value, previous value and change are exactly the source's.
SPECS = (
    Spec("brent", "Brent", "Brent crude oil, spot price (Europe, FOB)", "USD/bbl", 2, "energy",
         oil.LOW, oil.HIGH, oil.SWING),
    Spec("wti", "WTI", "WTI crude oil, spot price (Cushing, Oklahoma, FOB)", "USD/bbl", 2, "energy",
         5.0, 400.0, 2.0),
    Spec("natgas", "Nat gas", "Natural gas, Henry Hub spot price", "USD/MMBtu", 2, "energy", 0.3, 80.0, 6.0),
    Spec("diesel", "Diesel", "Diesel, New York Harbor ultra-low-sulfur No 2, spot price", "USD/gal", 3,
         "energy", 0.3, 15.0, 2.0, WHOLESALE),
    Spec("jet", "Jet fuel", "Jet fuel, US Gulf Coast kerosene-type, spot price (FOB)", "USD/gal", 3,
         "energy", 0.3, 15.0, 2.0, WHOLESALE),
    Spec("usd-eur", "USD/EUR", "Euros for one US dollar", "EUR", 4, "currency", 0.3, 3.0, 1.25),
    Spec("usd-gbp", "USD/GBP", "British pounds for one US dollar", "GBP", 4, "currency", 0.3, 3.0, 1.25),
    Spec("usd-jpy", "USD/JPY", "Japanese yen for one US dollar", "JPY", 2, "currency", 50.0, 500.0, 1.25),
    Spec("usd-cny", "USD/CNY", "Chinese yuan for one US dollar", "CNY", 4, "currency", 3.0, 20.0, 1.25),
    Spec("usd-index", "USD index", "US dollar index, broad (January 2006 = 100)", "index", 2, "currency",
         50.0, 250.0, 1.15),
)
BY_ID = {spec.id: spec for spec in SPECS}

# The classes of `age`: a daily figure with a weekend allowed for; the usual
# lag of a weekly release; later than its source normally runs.
NEW_DAYS, USUAL_DAYS = 3, 10


@dataclass(frozen=True)
class Reading:
    """One figure as a source holds it: the value, the day it is FOR, and
    the figure of the working day before that has one. The numbers are kept
    as the source gave them; they are rounded only when shown (figure())."""
    value: float
    date: str
    previous: float | None = None
    previous_date: str | None = None
    note: str | None = None


def _day(text) -> date | None:
    if not isinstance(text, str) or len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _number(spec: Spec, value) -> float | None:
    """The value as the source gave it, or None when it cannot be this figure."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or not spec.low <= value <= spec.high:
        return None
    return float(value)


def pick(spec: Spec, rows, today: date, note: str | None = None, why: list | None = None) -> Reading | None:
    """The reading in a source's rows [(day "YYYY-MM-DD", value), ...]: the
    newest day is the value, the day before it that has a usable figure the
    previous value. None (the figure goes missing; it is never guessed) when
    the newest day lies in the future, its number cannot be this figure, or
    it lies further from the figure before it than a day can move it; the
    reason is then added to `why`. A row whose day cannot be read is no row."""
    def no(reason: str) -> None:
        if why is not None:
            why.append(f"{spec.short}: {reason}")

    dated = sorted(((day, value) for day, value in ((_day(day), value) for day, value in rows)
                    if day is not None), key=lambda row: row[0])
    if not dated:
        return no("no figure was found")
    newest, value = dated[-1]
    value = _number(spec, value)
    if newest > today:
        return no("the newest figure is dated in the future")
    if value is None:
        return no("the newest figure is not a number this figure can be")
    previous = previous_day = None
    for day, earlier in reversed(dated[:-1]):
        if day < newest and _number(spec, earlier) is not None:
            previous, previous_day = _number(spec, earlier), day.isoformat()
            break
    if swung(value, previous, spec.swing):
        return no("the newest figure is too far from the one before it to be believed")
    return Reading(value, newest.isoformat(), previous, previous_day, note)


def age_class(days: int) -> str:
    if days <= NEW_DAYS:
        return "new"
    return "days" if days <= USUAL_DAYS else "old"


def date_words(day: str) -> str:
    """"24 Nov 2026", as a credit gives the date of its figure."""
    on = date.fromisoformat(day)
    return f"{on.day} {on:%b %Y}"


def figure(spec: Spec, reading: Reading, today: date, *, credit: str, credit_link: str | None,
           source: str, source_id: str) -> dict:
    """The FIGURE of the contract, made afresh for every answer and message.

    The value and the previous value are rounded to the figure's places here
    and nowhere earlier. `change` is the difference of the two as they are
    shown, so that what a reader subtracts is what he reads; `change_pct` is
    worked out from the source's own unrounded numbers. A change that shows
    as none is none, with no per cent beside it."""
    value = round(reading.value, spec.decimals)
    previous = change = change_pct = None
    if reading.previous is not None:
        previous = round(reading.previous, spec.decimals)
        change = round(value - previous, spec.decimals) or 0   # never "-0.0"
        change_pct = (round((reading.value - reading.previous) / reading.previous * 100.0, 2) or 0) if change else 0
    days = max(0, (today - date.fromisoformat(reading.date)).days)
    return {"id": spec.id, "short": spec.short, "name": spec.name, "group": spec.group,
            "value": value, "unit": spec.unit, "decimals": spec.decimals,
            "previous": previous, "previous_date": reading.previous_date,
            "change": change, "change_pct": change_pct,
            "date": reading.date, "age_days": days, "age": age_class(days),
            "credit": credit.replace("{date}", date_words(reading.date)), "credit_link": credit_link,
            "source": source, "source_id": source_id,
            "note": reading.note if reading.note is not None else spec.note}


class MarketSource:
    id: str
    label: str
    kind = "markets"
    credit = ""                     # short: the ribbon's "Sources:" line
    link = ""
    credit_detail = ""              # the full wording, for the credits panel
    figure_credit = ""              # `credit` of each of its figures
    hosts: tuple[str, ...] = ()
    period = 6 * 3600.0
    figures: tuple[str, ...] = ()   # the ids it can give

    def __init__(self):
        # Owned by the store (see the top of this file).
        self.next_at = 0.0          # not asked before this moment (Unix seconds)
        self.failures = 0
        self.problem = ""           # why it last failed; "" once it has answered again
        self.answered: float | None = None   # when it last answered
        self.requests = 0           # rounds of fetch() ever started (for the tests)
        self.detail = ""            # the line shown while it is in trouble
        self.remark = ""            # a line shown although it answered (the stand-by was used)
        self.readings: dict[str, Reading] = {}
        self.changed = None         # the store's: call it when a figure changed outside a round

    async def fetch(self, fetcher, now: float) -> None:
        """Ask what is due and keep it in `readings`. Raises SourceError."""
        raise NotImplementedError

    def due_at(self) -> float:
        """When it wants to be asked next."""
        return self.next_at

    def held(self) -> dict[str, Reading]:
        return self.readings

    def link_of(self, figure_id: str) -> str | None:
        """The source's own page for this figure."""
        return self.link or None

    def credit_words(self) -> str:
        return self.credit_detail

    def trouble(self) -> str:
        """Why a figure on show may be older than it should be; "" when all is well."""
        return self.problem

    def succeeded(self, now: float) -> None:
        note_answer(self, now)

    def failed(self, error, now: float) -> float:
        """Take note of a failed round; the pause until the next one."""
        return note_failure(self, error, now)
