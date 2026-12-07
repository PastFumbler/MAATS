"""The races held right now: in memory, with the counter `rev`, the states
worked out from the clock, the status entries, the message and the stream
address for the open route.

    store = RacesStore(sources, channels=..., fetcher=news.fetcher)
    store.on_change = callback            # called (no arguments) whenever `rev` grows
    await store.start()                   # the Races layer was switched on
    store.listing()                       # the dict of GET /api/races
    store.message()                       # the websocket message "races"
    store.status()                        # one entry per source for the `sources` list
    store.stream_address(race_id)         # what POST /api/open {"race"} opens, or None
    store.standings                       # the live standings and results (standings.Standings)
    await store.stop()                    # the layer was switched off

Nothing is fetched until start(), and every request stops with stop(). What
is held stays in memory across stop() and start(), and so does each
source's pacing. While stopped, nothing is given out. The store looks at the
clock every 60 seconds and tells the windows only when something they can
see changed (a race came or went, a state, the session on now, a stream
that opens or closes).
"""

import asyncio
import logging
import time

from ..cameras.base import SourceError
from ..news.fetch import Fetcher
from ..news.store import _minutes
from .base import LOOK_AHEAD, RACES_MOST, SERIES, Event, RaceSource, race_record
from .standings import Standings
from .streams import address_ok, address_of
from .tracks import answer as track_answer

log = logging.getLogger(__name__)

LOOK_SECONDS = 60.0                 # the clock is looked at least this often


def off_listing() -> dict:
    """GET /api/races while the layer is off."""
    return {"on": False, "rev": 0, "races": [], "next": None}


OFF_MESSAGE = {"t": "races", "rev": 0, "races": [], "next": None}

YOUTUBE_ENTRY = {
    "id": "youtube-races", "label": "YouTube channels of the series",
    "credit": "YouTube", "link": "https://www.youtube.com/t/terms",
    "credit_detail": ("Streams open on YouTube, on each series' own channel. "
                      "Planeteer - MAATS never asks YouTube anything."),
}


class RacesStore:
    listed = True                   # has entries in the `sources` list
    opens = True                    # the open route really opens the address (the fake's does not)

    def __init__(self, sources: list[RaceSource], channels: dict | None = None,
                 channels_problem: str = "", channels_left_out: int = 0, youtube_entry: bool = False,
                 fetcher: Fetcher | None = None, clock=time.time, tracks=None, standings: Standings | None = None):
        self.sources = list(sources)
        # The live standings and the results after the finish ("Live race standings"); none: "none" for every race.
        self.standings = standings if standings is not None else Standings([], clock=clock)
        # The track outlines (tracks.TrackFinder, fake.FakeTracks), or None: no outline, ever.
        self.tracks = tracks
        self.channels = dict(channels or {})          # series id -> streams.Channel
        self.channels_problem = channels_problem       # the channel file could not be read
        self.channels_left_out = channels_left_out
        self.youtube_entry = youtube_entry             # the status entry `youtube-races`
        self.fetcher = fetcher or Fetcher()
        self._clock = clock
        self._task: asyncio.Task | None = None
        self._poke = asyncio.Event()
        self._shown: tuple | None = None               # (races, next) as last counted into `rev`
        self.rev = 0
        self.on_change = None
        self.empty = False                             # the fake's test route: every race taken away

    # --------------------------------------------------------------- outside

    @property
    def running(self) -> bool:
        return self._task is not None

    async def start(self) -> None:
        if self._task is not None:
            return
        now = self._clock()
        for source in self.sources:
            source.opened(now)
        for source in self.sources:
            refix = getattr(source, "refix", None)
            if refix is not None:
                refix()                     # the corrections of circuits.json, as read just now
            self._rest(source, now)
        self.fetcher.join(self)
        if self.tracks is not None:
            self.tracks.layer_on(self.fetcher)   # the f1-circuits file, once, unless it is kept
        self._shown = self._picture(now)
        self.rev += 1                       # from nothing to what is held: a change a window can see
        self._task = asyncio.create_task(self._run())
        self.standings.start(self)          # asks only for a race on now or just finished

    async def stop(self) -> None:
        await self.standings.stop()
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if self.tracks is not None:
            await self.tracks.layer_off()
        await self.fetcher.leave(self)

    def poke(self) -> None:
        self._poke.set()

    def races(self) -> list[dict]:
        return self._picture(self._clock())[0] if self.running else []

    def listing(self) -> dict:
        if not self.running:
            return off_listing()
        races, upcoming = self._picture(self._clock())
        return {"on": True, "rev": self.rev, "races": races, "next": upcoming}

    def message(self) -> dict:
        if not self.running:
            return dict(OFF_MESSAGE)
        races, upcoming = self._picture(self._clock())
        return {"t": "races", "rev": self.rev, "races": races, "next": upcoming}

    def set_empty(self, empty: bool) -> None:
        """The fake's test route: take every race away (keeping `next`), or bring them back."""
        self.empty = empty
        self._look()

    def stream_address(self, race_id: str) -> str | None:
        """The address POST /api/open {"race"} opens: only while the layer is
        on, the race is in the list and its stream is open at this moment;
        built here from the channel file and checked once more."""
        if not self.running or not isinstance(race_id, str):
            return None
        record = next((race for race in self.races() if race["id"] == race_id), None)
        if record is None or record["stream"] is None or not record["stream"]["open"]:
            return None
        channel = self.channels.get(record["series"])
        address = address_of(channel) if channel is not None else None
        return address if address_ok(address) else None

    async def track(self, race_id: str) -> dict | None:
        """GET /api/races/<id>/track: the outline of that race's track (TRACK),
        or None while the layer is off or the race is not in the list. Only
        here, on a click, is anybody asked about one track."""
        if not self.running or not isinstance(race_id, str):
            return None
        record = next((race for race in self.races() if race["id"] == race_id), None)
        if record is None:
            return None
        if self.tracks is None:
            return track_answer(race_id, "rally" if record["kind"] == "rally" else "none")
        return await self.tracks.track(record, self.fetcher)

    def status(self) -> list[dict]:
        now = self._clock()
        races = self._picture(now)[0] if self.running else []
        entries = []
        for source in self.sources:
            state, detail = self._state(source)
            entries.append({
                "id": source.id, "label": source.label, "kind": "races",
                "state": state, "detail": detail,
                "count": sum(1 for race in races if race["source_id"] == source.id),
                "age": (int(now - source.answered) if self.running and source.has_age
                        and source.answered is not None else None),
                "credit": source.credit, "link": source.link, "credit_detail": source.credit_words(),
            })
        if self.youtube_entry:
            if not self.running:
                state, detail = "off", ""
            elif self.channels_problem:
                state, detail = "error", f"YouTube channels: {self.channels_problem}"
            else:
                state = "live"
                left = self.channels_left_out
                detail = (f"{left} channel{'s' if left != 1 else ''} of the list "
                          f"{'were' if left != 1 else 'was'} left out (see the log)") if left else ""
            entries.append({**YOUTUBE_ENTRY, "kind": "races", "state": state, "detail": detail,
                            "count": sum(1 for race in races if race["stream"] is not None),
                            "age": None})
        outlines = self.tracks.status(self.running) if self.tracks is not None else None
        if outlines is not None:
            entries.append(outlines)
        return entries + self.standings.status(self.running)

    # ---------------------------------------------------------------- inside

    def events(self) -> list[tuple[str, Event]]:
        return [(source.id, event) for source in self.sources for event in source.events()]

    def _picture(self, now: float) -> tuple[list[dict], dict | None]:
        """(the RACEs on show, `next`), worked out from the clock."""
        races, later = [], []
        for source_id, event in self.events():
            if event.series not in SERIES:
                continue
            record = race_record(source_id, event, now, self.channels.get(event.series),
                                 self.standings.timing(event.series, source_id))
            if record is not None:
                races.append(record)
            elif event.status != "cancelled" and event.start > now + LOOK_AHEAD:
                later.append((event.start, f"r:{source_id}:{event.own_id}", event))
        races.sort(key=lambda race: (race["start"], race["id"]))
        upcoming = None
        if later:
            start, race_id, event = min(later, key=lambda one: (one[0], one[1]))
            # `first_day` only for an event without session times (typed by hand): the
            # window names that day as the series gives it, since such an event's
            # `start` is 12 hours early, its track's time zone being unknown. With
            # session times it is null, and the window names the day of `start` in
            # the PC's own zone (an automatic calendar's days are UTC days).
            upcoming = {"id": race_id, "name": event.name, "tag": SERIES[event.series].tag, "start": start,
                        "first_day": None if event.sessions else event.first_day}
        if self.empty:
            races = []
        return races[:RACES_MOST], upcoming

    def _state(self, source: RaceSource) -> tuple[str, str]:
        """off | connecting | live | stale | error, and the line that goes with it."""
        if not self.running:
            return "off", ""
        problem = source.trouble()
        if problem:
            holds = source.holds()
            return ("stale" if holds else "error"), source.detail or f"{source.label}: {problem}"
        if not source.in_hand():
            return "connecting", ""
        return "live", source.remark

    def _rest(self, source: RaceSource, now: float) -> None:
        """As the layer comes on: a source that failed and is still waiting
        for its next try says so, with the time left as it now is."""
        if source.trouble() and source.failures:
            self._say_trouble(source, source.trouble(), max(0.0, source.due_at() - now))
        elif not source.trouble():
            source.detail = ""

    def _say_trouble(self, source: RaceSource, problem: str, wait: float) -> None:
        name = source.credit or source.label
        line = f"{name}: {problem}; trying again in {_minutes(wait)}"
        read_on = getattr(source, "read_on", None)
        day = read_on() if read_on is not None and source.holds() else None
        source.detail = f"Using the calendars read on {day}; {line}" if day else line

    def _look(self) -> None:
        """Did anything a window can see change? Then `rev` grows and the windows are told."""
        if not self.running:
            return
        picture = self._picture(self._clock())
        if picture != self._shown:
            self._shown = picture
            self.rev += 1
            if self.on_change is not None:
                try:
                    self.on_change()
                except Exception:
                    log.exception("the races store's on_change failed")

    async def _run(self) -> None:
        try:
            while True:
                self._look()
                now = self._clock()
                due = [source for source in self.sources if source.due_at() <= now]
                if not due:
                    waits = [source.due_at() - now for source in self.sources]
                    self._poke.clear()
                    try:
                        async with asyncio.timeout(max(0.05, min([LOOK_SECONDS, *waits]))):
                            await self._poke.wait()
                    except TimeoutError:
                        pass
                    continue
                await self._poll(min(due, key=lambda source: source.due_at()))
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("the races store stopped")
            for source in self.sources:
                source.problem = source.problem or "stopped after an unexpected fault"
                source.detail = "Races: stopped after an unexpected fault"

    async def _poll(self, source: RaceSource) -> None:
        """Ask one source, in its turn, and take in what it answers."""
        source.requests += 1
        try:
            await source.fetch(self.fetcher, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if not isinstance(error, SourceError):
                log.exception("races source %s failed", source.id)
                error = SourceError("its answer could not be read")
            pause = source.failed(error, self._clock())
            self._say_trouble(source, str(error), pause)
            log.warning("races source %s failed: %s (next try in %d s)", source.id, error, pause)
            return
        source.succeeded(self._clock())
        source.detail = ""
