"""Which news sources may get a TL;DR, and from what: the ONE place that says so.

A TL;DR is made only for an item whose `source_id` (the source that HOLDS the
item) has an entry here. Each entry carries its licence's own words, so a
later round can add a source by adding one entry with its terms beside it:

    held    the TL;DR may be made from the text the app already holds for the
            item (when it holds enough of it)
    hosts   the only hosts the item's own page may be read from, redirects
            included; empty: the page is never read

Every press feed stays out (headline, link and time only), except the six
official publishers that reach the app through the press feed reader
(OFFICIAL_PRESS): they publish under the Open Government Licence or say
"reproduction is authorised". Agência Brasil (its terms are unclear), EONET
(its terms were not checked), GDACS, PortWatch and the oil price have no
entry. docs/ARCHITECTURE.md ("TL;DR in a news item") is the contract.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Allowance:
    source_id: str
    publisher: str                  # short name for the label under an extract
    held: bool                      # a TL;DR from the held text when it is long enough
    hosts: tuple[str, ...]          # the only hosts a page may be read from (empty: never read)
    licence: str                    # the licence's own words (for the docs and the tests; never shown)
    credit: str = ""                # a line shown under a page TL;DR ("" when the item's credit says it)
    body: tuple[tuple[str, str], ...] = ()    # (tag, class word) of the page's body, tried in order
    lead: tuple[str, str] | None = None       # (tag, class word) of a summary paragraph put first


OGL_WORDS = ('Open Government Licence v3.0: "published under the Open Government Licence (OGL)"; '
             '"You can reproduce content published on GOV.UK under the OGL" (gov.uk/help/terms-conditions)')
EU_WORDS = '"Reproduction is authorised, provided the source is acknowledged, save where otherwise stated."'
NWS_WORDS = ('"in the public domain ... may be used without charge for any lawful purpose" '
             '(weather.gov/disclaimer)')
US_WORK = "A work of the US government, normally in the public domain (no written terms were found)."

GOV_UK_CREDIT = ("From GOV.UK. Contains public sector information licensed under the Open Government "
                 "Licence v3.0.")
EMSA_CREDIT = ("Source: European Maritime Safety Agency (EMSA). Reproduction is authorised, provided the "
               "source is acknowledged.")
EASA_CREDIT = ("Source: European Union Aviation Safety Agency (EASA). Reproduction is authorised, provided "
               "the source is acknowledged.")

GOV_UK_BODY = (("div", "gem-c-govspeak"),)
GOV_UK_LEAD = ("p", "gem-c-lead-paragraph")

# The press ids that may appear below: official publishers read by the press feed reader.
OFFICIAL_PRESS = ("press-mca", "press-maib", "press-aaib", "press-raib", "press-emsa", "press-easa-news")


def _entries(*allowances: Allowance) -> dict[str, Allowance]:
    return {allowance.source_id: allowance for allowance in allowances}


ALLOWED = _entries(
    Allowance("ukmto", "UKMTO", True, (),
              '"www.ukmto.org is published under the Open Government Licence, and you can reproduce '
              'information from the site as long as you obey the terms of that licence"'),
    Allowance("nga", "NGA", True, (), US_WORK + ' Its credit says "Not for navigation".'),
    Allowance("tsunami", "NOAA", True, (), NWS_WORDS),
    Allowance("nhc", "NOAA", True, (), NWS_WORDS),
    Allowance("usgs", "USGS", True, (), '"considered to be in the U.S. Public Domain"'),
    Allowance("faa", "the FAA", True, (), US_WORK),
    Allowance("easa", "EASA", True, (), EU_WORDS),
    Allowance("eia", "U.S. EIA", True, ("www.eia.gov",),
              '"U.S. government publications are in the public domain and are not subject to copyright '
              'protection."', body=(("div", "tie-article"),)),
    Allowance("press-mca", "HM Coastguard", False, ("www.gov.uk",), OGL_WORDS, GOV_UK_CREDIT,
              GOV_UK_BODY, GOV_UK_LEAD),
    Allowance("press-maib", "the MAIB", False, ("www.gov.uk",), OGL_WORDS, GOV_UK_CREDIT,
              GOV_UK_BODY, GOV_UK_LEAD),
    Allowance("press-aaib", "the AAIB", False, ("www.gov.uk",), OGL_WORDS, GOV_UK_CREDIT,
              GOV_UK_BODY, GOV_UK_LEAD),
    Allowance("press-raib", "the RAIB", False, ("www.gov.uk",), OGL_WORDS, GOV_UK_CREDIT,
              GOV_UK_BODY, GOV_UK_LEAD),
    Allowance("press-emsa", "EMSA", False, ("www.emsa.europa.eu",), EU_WORDS, EMSA_CREDIT,
              (("div", "desc-content"),)),
    Allowance("press-easa-news", "EASA", False, ("www.easa.europa.eu",), EU_WORDS, EASA_CREDIT,
              (("div", "field-node--body"),)),
)

# Used ONLY by the made-up news of --source fake (never together with ALLOWED).
MADE_UP = _entries(
    Allowance("fake-alerts", "Test alerts", True, ("alerts.example.org",), "Made-up test data.",
              body=(("div", "notice-body"),), lead=("p", "notice-lead")),
)


def allowance(source_id, made_up: bool = False) -> Allowance | None:
    """The entry of a source, or None: no TL;DR for its items."""
    table = MADE_UP if made_up else ALLOWED
    return table.get(source_id) if isinstance(source_id, str) else None


def publishers(made_up: bool = False) -> list[str]:
    """The different publisher names, in table order (for the Settings text)."""
    names: list[str] = []
    for entry in (MADE_UP if made_up else ALLOWED).values():
        if entry.publisher not in names:
            names.append(entry.publisher)
    return names
