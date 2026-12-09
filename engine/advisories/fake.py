"""Made-up travel advice for --source fake: a handful of countries, three
made-up governments' columns in the shapes of the real ones (the US's,
Canada's and the UK's, the last with made-up parts of countries). Nothing
is contacted and nothing is kept on disk. The levels and the parts are
invented: they are test data, credited as such, and say nothing about any
real country.

`rise()` (the test route POST /api/test/advisories) raises one made-up
column to the top level, as if a second answer had come: the alert the
window tests watch flash.
"""

from . import uk
from .base import TOP, AdvisorySource, entry, merge
from .store import AdvisoriesStore

DAY = 86400.0
SITE = "https://advice.example/"
PAGE_HOSTS = ("advice.example",)

# key: (US level, Canada level or None, days since the change)
MADE_UP = {
    "FR": (2, 2, 3), "DE": (1, 1, 40), "JP": (1, 1, 12), "BR": (2, 2, 6), "EG": (3, 2, 9), "IN": (2, 2, 20),
    "MX": (2, 2, 1), "NO": (1, 1, 90), "RU": (4, 4, 30), "YE": (4, 4, 15), "KE": (3, 2, 4), "PE": (2, 1, 2),
    "TH": (1, 2, 8), "AU": (1, 1, 60), "CN": (2, 2, 11), "ZA": (2, 2, 25), "PS": (4, None, 5),
}
US_WORDS = ("Level 1: Exercise Normal Precautions", "Level 2: Exercise Increased Caution", "Level 3: Reconsider Travel",
            "Level 4: Do Not Travel")
CA_WORDS = ("Exercise normal security precautions", "Exercise a high degree of caution", "Avoid non-essential travel",
            "Avoid all travel")
NAMES = {"FR": "France", "DE": "Germany", "JP": "Japan", "BR": "Brazil", "EG": "Egypt", "IN": "India",
         "MX": "Mexico", "NO": "Norway", "RU": "Russia", "YE": "Yemen", "KE": "Kenya", "PE": "Peru",
         "TH": "Thailand", "AU": "Australia", "CN": "China", "ZA": "South Africa", "PS": "Palestine"}
RISES = ("EG", "KE", "TH", "BR")    # the countries rise() raises, in turn
# The UK-shaped column: key -> (its flags, its made-up parts [(name, 4 or 3)]); every other made-up country
# has no flag ("No advice against travel"). "TH" has a flag and no part read: "Some areas" stands in.
UK_MADE_UP = {
    "RU": ({uk.ALL_WHOLE}, []), "YE": ({uk.ALL_WHOLE}, []),
    "PS": ({uk.ALL_PARTS, uk.ESSENTIAL_PARTS}, [("Made-up strip", 4), ("Made-up hills", 3)]),
    "EG": ({uk.ALL_PARTS, uk.ESSENTIAL_PARTS}, [("Made-up border area", 4), ("Made-up desert", 3)]),
    "KE": ({uk.ESSENTIAL_PARTS}, [("Made-up coast", 3)]), "TH": ({uk.ESSENTIAL_PARTS}, []),
    "PE": ({uk.ESSENTIAL_WHOLE}, []),
}


class FakeAdvice(AdvisorySource):
    """One made-up government's column."""
    period = 6 * 3600.0
    page_hosts = PAGE_HOSTS

    def __init__(self, which: int):
        super().__init__()
        self.which = which          # 0: the US-shaped column, 1: the Canada-shaped one
        self.start: float | None = None
        self.raised: list[str] = []

    async def fetch(self, fetcher, now: float) -> None:
        if self.start is None:
            self.start = now
        self.entries = self.made_up()

    def made_up(self) -> dict[str, dict]:
        found: dict[str, list[dict]] = {}
        for key, levels in MADE_UP.items():
            level = TOP if key in self.raised else levels[self.which]
            if level is None:
                continue
            words = (US_WORDS if self.which == 0 else CA_WORDS)[level - 1]
            made = entry(name=NAMES[key], level=level, words=words, changed=(self.start or 0) - levels[2] * DAY,
                         link=f"{SITE}{self.gov}/{key.lower()}", hosts=PAGE_HOSTS, own=True,
                         note="Made-up change" if self.which == 1 else None)
            if made is not None:
                found[key] = [made]
        return merge(found)


class FakeUs(FakeAdvice):
    id, gov, name = "fake-us-advice", "us", "US"
    label, credit, link = "Test travel advice (US shape)", "Made-up travel advice", ""
    credit_detail = "Made-up travel advice for trying the app out: no real government's."
    levels = ("Exercise Normal Precautions", "Exercise Increased Caution", "Reconsider Travel", "Do Not Travel")

    def __init__(self):
        super().__init__(0)


class FakeCanada(FakeAdvice):
    id, gov, name = "fake-ca-advice", "ca", "Canada"
    label, credit, link = "Test travel advice (Canada shape)", "Made-up travel advice", ""
    credit_detail = "Made-up travel advice for trying the app out: no real government's."
    levels = CA_WORDS

    def __init__(self):
        super().__init__(1)


class FakeUk(AdvisorySource):
    """The made-up column in the UK's shape: its own four steps, read from made-up flags, with parts."""
    id, gov, name = "fake-uk-advice", "uk", "UK"
    label, credit, link = "Test travel advice (UK shape)", "Made-up travel advice", ""
    credit_detail = "Made-up travel advice for trying the app out: no real government's."
    levels = uk.LEVELS
    page_hosts = PAGE_HOSTS
    period = 6 * 3600.0

    def __init__(self):
        super().__init__()
        self.start: float | None = None

    async def fetch(self, fetcher, now: float) -> None:
        if self.start is None:
            self.start = now
        self.entries = self.made_up()

    def made_up(self) -> dict[str, dict]:
        columns = {}
        for key, levels in MADE_UP.items():
            flags, parts = UK_MADE_UP.get(key, (set(), []))
            made = uk.advice_entries(NAMES[key], flags, parts, changed=(self.start or 0) - (levels[2] + 1) * DAY,
                                     link=f"{SITE}uk/{key.lower()}", hosts=PAGE_HOSTS)
            if made:
                columns[key] = uk.page_column(made, flags)
        return columns


class FakeAdvisories(AdvisoriesStore):
    """The store with the made-up columns; its open route notes the address and opens nothing."""
    opens = False

    def __init__(self, fetcher=None):
        super().__init__([FakeUs(), FakeCanada(), FakeUk()], folder=None, fetcher=fetcher)
        self.opened: list[str] = []

    async def start(self) -> None:
        # Made up, so nothing is spared by waiting: asked again at once each time the layer goes on
        # (that answer only fills, as every first answer after the switch does).
        for source in self.sources:
            source.next_at = 0.0
        await super().start()

    def rise(self) -> dict | None:
        """The test route: the next made-up country rises to the US-shaped column's top level now, as a
        second answer would bring it (only while the layer is on and the first answer is in)."""
        source = self.sources[0]
        if not self.running or not source.fetched:
            return None
        left = [key for key in RISES if key not in source.raised]
        if not left:
            return None
        before = dict(source.entries)
        source.raised.append(left[0])
        source.entries = source.made_up()
        now = self._clock()
        source.answered = now
        self._took(source, before, True, now)
        self._look()
        return {"key": left[0], "gov": source.gov}
