"""Motor races around the world: the layer "races".

F1, F2, F3, F1 Academy, Formula E, IndyCar and MotoGP from the open
calendar data behind f1calendar.com (read once a day, kept in the data
folder); GT3, GT4, IMSA, WEC, NASCAR Cup and WRC from a list typed by hand
from each series' own calendar (calendar.json, circuits.json). Where a
series streams free on its own YouTube channel (youtube_channels.json), the
open route opens that channel's /live page in the user's browser. Nothing is
live: a session is "scheduled now" from its published start for its usual
length. docs/ARCHITECTURE.md ("Races") is the contract.

    races = make_races("live", news)   # handed the news store: ONE polite queue
    await races.start()          # the layer was switched on: only now is anybody asked
    races.listing()              # GET /api/races
    races.message()              # the websocket message "races"
    races.stream_address(id)     # what POST /api/open {"race": id} opens, or None
    await races.track(id)        # GET /api/races/<id>/track: the outline (engine/races/tracks.py)
    races.standings.listing()    # GET /api/races/standings (engine/races/standings.py)
    await races.stop()           # the layer was switched off

Where a series' timing may be read (docs/ARCHITECTURE.md, "Live race
standings"), the race card shows its standings: today only F1's results
after the finish, from the Jolpica F1 API (jolpica.py).

No key, no sign-up. The engine never asks YouTube anything.
"""

import logging

from ..config import data_home
from .base import SERIES, STATES, Event, RaceSource, Session
from .fake import FakeRaces
from .handlist import TypedCalendar
from .jolpica import JolpicaResults
from .sportstimes import SportsTimes
from .standings import Standings, StandingsSource
from .store import OFF_MESSAGE, RacesStore, off_listing
from .streams import read_channels
from .tracks import TrackFinder

log = logging.getLogger(__name__)

LIVE_IDS = ("sportstimes", "races-typed", "youtube-races", "race-tracks", "jolpica-f1")

__all__ = ["LIVE_IDS", "OFF_MESSAGE", "SERIES", "STATES", "Event", "FakeRaces", "JolpicaResults", "RaceSource", "RacesStore",
           "Session", "SportsTimes", "Standings", "StandingsSource", "TrackFinder", "TypedCalendar", "make_races", "off_listing"]


def make_races(choice: str, news) -> RacesStore:
    """The races for the --source flag: live, fake, or none (a store without
    sources: the switch then drives nothing). `news` is the news store: its
    one polite queue carries every request. Nothing here contacts anything,
    and nothing of the data folder is read until the layer is switched on."""
    if choice == "fake":
        return FakeRaces(fetcher=news.fetcher)
    if choice == "live":
        typed = TypedCalendar()
        automatic = SportsTimes(data_home() / "races", fixes=typed.fixes,
                                circuits=lambda: tuple(getattr(typed, "circuits", {}).values()))
        try:
            channels, problems = read_channels()
            problem = ""
        except ValueError as error:
            channels, problems, problem = {}, [], str(error)
            log.warning("the YouTube channels of the series could not be read: %s", error)
        return RacesStore([automatic, typed], channels=channels, channels_problem=problem,
                          channels_left_out=len(problems), youtube_entry=True, fetcher=news.fetcher,
                          tracks=TrackFinder(data_home() / "races" / "tracks"),
                          standings=Standings([JolpicaResults()]))
    return RacesStore([], fetcher=news.fetcher)
