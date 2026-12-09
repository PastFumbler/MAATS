"""What a news source is.

A news source is one named feed or service. It says who it is, what credit
it asks for, which hosts it may contact (`hosts`), which hosts its links may
lead to (`link_hosts`), how often it may be asked (`period`), and how to
read its answer:

    class Somewhere(NewsSource):
        id = "somewhere"                    # the id of its status entry; part of every item id
        label = "Somewhere Alerts"          # shown to the user
        kind = "alert"                      # press | alert | chokepoint | oil
        credit = "Somewhere"                # a few words for the bottom strip
        link = "https://alerts.example/"    # where the credit links to
        credit_detail = "..."               # the full wording its terms ask for
        hosts = ("api.alerts.example",)     # nothing else is ever asked
        link_hosts = ("alerts.example",)    # nothing else is ever opened
        period = 15 * 60.0                  # never asked more often than this
        opt_in = False                      # True: starts off (personal-use terms, or a host that refuses us; `news_on`)

        async def fetch(self, fetcher, now) -> list[NewsItem] | None: ...

`fetch` makes its requests through `fetcher.get(url, self.hosts, ...)` (the
one polite queue, fetch.py) and answers every item the service gives now, or
None when the service said "nothing new". It raises SourceError when the
answer cannot be used: the store keeps what it holds, says why, and tries
again later, waiting longer each time.

`keeps` says what an answer means for the items already held from this
source: "replace" (an alert service lists what is running NOW, so what it no
longer lists leaves) or "add" (a press feed lists its newest stories; older
ones stay until they are a week old).

The store, not the source, owns the pacing (`next_at`, `failures`) and the
state shown to the user; they live on the source object so that they outlast
one run of the layer: switching the layer off and on brings no request forward.
"""

from abc import ABC, abstractmethod
from urllib.parse import urlsplit

from ..cameras.base import host_allowed
from ..cameras.links import why_not
from .model import NewsItem

MAX_LINK_CHARS = 600


def link_allowed(url, link_hosts) -> bool:
    """May the engine keep, and later open, this address for an item? Only
    https, only what links.py lets through, and only on a host the source
    itself declares as its pages' home."""
    if not isinstance(url, str) or not 0 < len(url) <= MAX_LINK_CHARS:
        return False
    if any(ord(character) <= 32 or ord(character) == 127 for character in url):
        return False
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
        parts.port
    except ValueError:
        return False
    if parts.scheme != "https" or not host:
        return False
    if parts.username is not None or parts.password is not None:
        return False
    if why_not(url) is not None:
        return False
    return host_allowed(host, link_hosts)


class NewsSource(ABC):
    id: str
    label: str
    kind = "alert"                      # press | alert | chokepoint | oil
    credit = ""
    link = ""
    credit_detail = ""
    hosts: tuple[str, ...] = ()
    link_hosts: tuple[str, ...] = ()
    period = 15 * 60.0
    keeps = "replace"                   # or "add" (press)
    # Starts off because its terms allow personal use only: on only while the
    # user has switched it on (the setting `news_on`; docs/ARCHITECTURE.md, "News").
    opt_in = False

    def __init__(self):
        # Owned by the store (see the top of this file).
        self.state = "off"
        self.detail = ""
        self.next_at = 0.0              # not asked before this moment (Unix seconds)
        self.failures = 0
        self.problem = ""               # why it last failed; "" once it has answered again
        self.answered: float | None = None   # when it last answered
        self.requests = 0               # runs of fetch() ever started (for the tests)
        # Has it answered since it was (last) started? What its first answer
        # brings is the "fill" and never alerts (store.py; docs, "Alerts").
        self.filled = False
        # Shared with the Travel advice panel (EASA, NGA, UKMTO: engine/advisories/notices.py), which asks
        # the source itself while the News layer does not run it, through the same object (one pacing, one
        # set of validators): `asking` while either is asking it; `handed` the items such an answer brought,
        # for this store to take in (as a fill) when it runs the source again.
        self.asking = False
        self.handed: list[NewsItem] | None = None

    @abstractmethod
    async def fetch(self, fetcher, now: float) -> list[NewsItem] | None:
        """Every item the service gives now; None for "nothing new"."""

    def usable(self, url) -> str | None:
        """The address if the engine may keep it for opening, else None."""
        return url if link_allowed(url, self.link_hosts) else None
