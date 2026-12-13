"""Government travel advice: the layer "advisories" (the Travel advice panel).

The US State Department's travel advisories (Level 1 to 4), Canada's
travel advice and advisories and the UK's foreign travel advice (the FCDO's,
from GOV.UK), each country's level from each government in its own column, with the date of its last change and a link to the
government's own page. Free, no key, no sign-up; asked only while the layer
is on, every 6 hours at most, through the news's one polite queue; what was
read is kept in the data folder's advisories\\ for the next start.
docs/ARCHITECTURE.md ("Travel advice") is the contract.

This is government travel advice for travellers. It is not a military alert
state, and the app never blends the governments' levels into one number.

    advisories = make_advisories("live", news, home / "advisories")
    await advisories.start()       # the layer was switched on: only now is anybody asked
    advisories.listing()           # GET /api/advisories
    advisories.message()           # the websocket message "advisories"
    advisories.open_address(id)    # what POST /api/open {"advisory": "<gov>:<key>"} opens, or None
    await advisories.stop()        # the layer was switched off

Beside the governments, each row carries what matters to ships and planes
(round AD3, notices.py): EASA's conflict-zone bulletins, the FAA's flight
prohibitions and security notices for US operators (faa.py, asked here at
most once a day), and the NGA navigational warnings and UKMTO reports near
the country (the News layer's sources, shared), as counts of official
notices with links: never a level or a score of the app's own.

Round AD4 adds colours on the map and a section of the country card (both
the window's): each government's column carries `whole` (its whole-country
level) and `part` (a higher level for only part of the country), worked out
in base.merge(); the rows are keyed by the same country keys as the
Countries feature for that.
"""

from pathlib import Path

from .base import TOP, AdvisorySource
from .canada import GlobalAffairsCanada
from .faa import FaaRestrictions
from .fake import FakeAdvisories
from .notices import Notices
from .store import ID_PATTERN, OFF_MESSAGE, AdvisoriesStore, off_listing
from .uk import ForeignOffice
from .us import StateDepartment

LIVE_IDS = ("us-state", "ca-travel", "uk-fcdo", "faa-restrictions")

__all__ = ["ID_PATTERN", "LIVE_IDS", "OFF_MESSAGE", "TOP", "AdvisoriesStore", "AdvisorySource", "FaaRestrictions",
           "FakeAdvisories", "ForeignOffice", "GlobalAffairsCanada", "Notices", "StateDepartment", "make_advisories",
           "off_listing"]


def make_advisories(choice: str, news, folder: Path, outlines=None) -> AdvisoriesStore:
    """The travel advice for the --source flag: live, fake, or none (a store without sources).
    `news` is the news store: its one polite queue carries every request, and its EASA, NGA and UKMTO
    objects are shared. `outlines`: an async callable giving the country outlines (engine/countrycard.py's
    CountryShapes, or None), for the sea counts. Nothing here contacts anything."""
    if choice == "fake":
        return FakeAdvisories(fetcher=news.fetcher)
    if choice == "live":
        faa = FaaRestrictions()
        return AdvisoriesStore([StateDepartment(), GlobalAffairsCanada(), ForeignOffice(), faa], folder=folder,
                              fetcher=news.fetcher, notices=Notices(news, faa, loader=outlines))
    return AdvisoriesStore([], fetcher=news.fetcher)
