"""The interface every feed implements.

A source is one feed for one layer ("ships" or "planes"). The engine starts it
when its layer is switched on and stops it when the layer is switched off;
nothing may be contacted before start() or after stop().

While running, a source pushes what it learns into the world:

    self.world.update(self.id, items)      new or changed objects (full ITEMs)
    self.world.remove(self.id, ids)        objects that left or went stale
    self.world.seed_trail(id, points)      earlier positions, if it can get them

The `ts` of an ITEM is on the engine's clock, not the feed's: work it out as
time.time() minus how old the feed says the position is, rather than copying
the feed's own timestamp. The window moves objects by the engine's clock, and
a clock a second apart would make every object stop and start.

and reads what the user is looking at from `self.view` and `self.followed`.
Real feeds are driven by those two: a plane feed polls the area in view and
polls the followed plane more often; a ship feed fills the view with one
request, then listens to a stream, and subscribes to the followed ship.
"""

import asyncio
import logging
from abc import ABC, abstractmethod

from ..world import World

log = logging.getLogger(__name__)

View = tuple[tuple[float, float, float, float], float]  # (west, south, east, north), zoom


class Source(ABC):
    id: str      # stable, e.g. "fake-ships"
    label: str   # shown to the user, e.g. "Test ships"
    kind: str    # the layer it belongs to: "ships" or "planes"
    # The credit the feed's terms ask for: a few words for the bottom strip,
    # the address they should link to, and the full wording (shown on hover).
    # Empty for a feed that needs none.
    credit = ""
    link = ""
    credit_detail = ""

    def __init__(self, world: World):
        self.world = world
        self.state = "off"       # off | connecting | live | error
        self.detail = ""         # one short line for the user, e.g. why it failed
        self.view: View | None = None
        self.centre: tuple[float, float] | None = None   # (lat, lon) in the middle of the screen
        self.followed: str | None = None
        self._task: asyncio.Task | None = None

    @abstractmethod
    async def run(self) -> None:
        """The feed itself: loop until cancelled, pushing into self.world.

        Set self.state = "live" once data is flowing. Handle your own retries;
        an exception that escapes ends the feed and is shown as state "error".
        """

    @abstractmethod
    async def describe(self, object_id: str) -> list[tuple[str, str]]:
        """Everything known about one object as ordered (label, value) pairs
        for the details panel. May fetch more, and may seed the trail."""

    def photo_hints(self, object_id: str) -> dict:
        """What this feed already holds that helps find a photo of the object
        (engine/photos.py), beyond its "Registration" and "IMO" detail rows:
        any of "registration", "imo", "commons_file" and "commons_category"
        (a name, or the address of the page on Wikimedia Commons). Asked
        after describe(); it must not fetch anything. Default: nothing."""
        return {}

    def facts(self, object_id: str) -> dict:
        """What this feed already holds about one object, for the search
        (engine/search.py), without fetching anything: any of "imo",
        "callsign", "flag", "type" (ships) or "callsign", "registration",
        "type", "operator" (planes), each a plain string. Default: nothing."""
        return {}

    def destination_of(self, object_id: str) -> str | None:
        """The ship's own Destination text as this feed holds it (as its
        details row shows it), without fetching anything; None when it has
        none. For the port card's "ships that name this port" (docs/
        ARCHITECTURE.md, "Ports and airports on the map"). Default: none."""
        return None

    def route_of(self, object_id: str) -> dict | None:
        """The route this feed already holds for a plane, without fetching
        anything: {"origin": END | None, "destination": END | None}, END =
        {"iata", "icao", "name", "town", "country", "lat", "lon"} (each may be
        None); None when no route is held. For the airport card's Arriving and
        Leaving lists and a plane's destination row. Default: none."""
        return None

    def hidden(self, object_id: str) -> bool:
        """True for a plane its feed marks as hidden at its owner's request (a
        privacy or blocking mark): it is never listed or counted on a card.
        Default: no such mark."""
        return False

    # A plane source that can look one aircraft up anywhere sets this and
    # overrides lookup(). The search's rules (spacing, keeping, waiting) are
    # in engine/search.py, not here.
    offers_lookup = False

    async def lookup(self, by: str, value: str) -> list[str] | None:
        """Look one aircraft up by "callsign", "registration" or "hex" and put
        what is found into the world. The ids put there (empty when none), or
        None when the service failed. Default: not offered."""
        return None

    def set_view(self, bbox: tuple[float, float, float, float], zoom: float,
                 centre: tuple[float, float] | None = None) -> None:
        """The map view changed (at most twice a second). Override to react at
        once. `centre` is the point (lat, lon) in the middle of the screen,
        when the window said: a box as wide as the world cannot tell."""
        self.view = (bbox, zoom)
        self.centre = centre

    def set_follow(self, object_id: str | None) -> None:
        """The user follows this object, or nothing. Override to react at once."""
        self.followed = object_id

    async def start(self) -> None:
        if self._task is None:
            self.state, self.detail = "connecting", ""
            self._task = asyncio.create_task(self._run_guarded())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.state, self.detail = "off", ""

    async def _run_guarded(self) -> None:
        try:
            await self.run()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            log.exception("source %s failed", self.id)
            self.state, self.detail = "error", str(error) or type(error).__name__

    def credit_text(self) -> str:
        """The full credit wording. Override when it grows with what arrives."""
        return self.credit_detail

    def status(self) -> dict:
        """One entry of the `sources` list of the contract."""
        age = self.world.age(self.id)
        return {
            "id": self.id, "label": self.label, "kind": self.kind,
            "state": self.state, "detail": self.detail,
            "credit": self.credit, "link": self.link, "credit_detail": self.credit_text(),
            "count": self.world.count(self.id),
            # Whole seconds, so the status only counts as changed once a second.
            "age": None if age is None else int(age),
        }
