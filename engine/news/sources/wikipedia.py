"""World today: Wikipedia's Current events portal (docs/ARCHITECTURE.md, "World today from Wikipedia").

    GET https://en.wikipedia.org/wiki/Portal:Current_events
    -> the ordinary article page: today and the six days before it, each day's short world events grouped
       as Wikipedia groups them (engine/news/worldtoday.py reads it). About 380 kB unpacked, 64 kB as sent.

Checked on 16 December 2026. en.wikipedia.org's robots.txt has no group for any Claude or Anthropic agent, so
its "User-agent: *" rules apply: they allow /wiki/Portal:Current_events and close /w/ and /api/ (the Action
API and the REST API) to every program, so neither is used. The page is answered from Wikimedia's own cache;
it gives no ETag, but a Last-Modified that moves whenever any of its days is edited, and answers 304 to
If-Modified-Since. One request gives every day kept; the daily pages (not cached) are never asked.

The rules this file keeps (Wikimedia's User-Agent policy and API etiquette, for an article page):

  * The app's name, version and the project's public address as the User-Agent
    (engine.user_agent(with_address=True)), never a browser's name; gzip; no cookie (fetch.py).
  * One request every 30 minutes at most, only while the News layer is on and the source is not switched
    off in Settings > Sources; "only if changed" (If-Modified-Since). After a failure 30 minutes, doubling
    up to 6 hours (`retry_floor`: never sooner than its period); a 429 or 503 as long as it says.
  * At most 2 MB (fetch.py's own ceiling). A page whose layout is not understood (no dated day, or not one
    event in any of its seven days) is a failure: what is held stays, on show and on disk, and it is asked
    again later.
  * maxlag is a parameter of Wikipedia's API only; this reads the cached article page, so it is not used.
  * The last good copy (the days read, never the page) is kept in the data folder's news\\world-today.json,
    the one thing of the news kept on disk besides the read marks: shown at the next start at once, and
    under 30 minutes old it is that period's answer (a restart asks nobody). It is written again when the
    days change, when the Last-Modified moves, and after a 304 at most once a period (its time moves on).

The text is Wikipedia's contributors', under CC BY-SA 4.0: shown as written (except that a very long entry
is shortened and the outlets cited are listed apart, as the credit says), credited, each day with its own
page's link; the press articles Wikipedia cites are named, their addresses are not kept.
"""

import asyncio
import logging
from pathlib import Path

from ..base import NewsSource
from ..worldtoday import (HOST, KEEP_NAME, PORTAL, read_days, read_kept, revision_of, today_of,
                          write_kept)

log = logging.getLogger(__name__)

PERIOD = 30 * 60.0


class CurrentEvents(NewsSource):
    id, label = "wikipedia", "Wikipedia: Current events"
    # Brings no news item (as "oil"): what it read is held on this object (`days`).
    kind = "world"
    credit, link = "Wikipedia", PORTAL
    credit_detail = ("World today: text from Wikipedia's Current events portal, written by Wikipedia's "
                     "contributors, under the Creative Commons Attribution-ShareAlike 4.0 licence (CC BY-SA 4.0). "
                     "Shown as written, with a link to each day's page, except that very long entries are "
                     "shortened (…) and the outlets cited are listed apart.")
    hosts = (HOST,)
    link_hosts = (HOST,)
    period = PERIOD
    retry_floor = PERIOD                # after a failure: never asked again sooner than this (store.note_failure)
    keeps = "replace"
    url = PORTAL

    def __init__(self, folder: Path | None = None):
        super().__init__()
        self.folder = folder            # the data folder's news\ (None: nothing is kept on disk)
        self.days: list[dict] = []      # worldtoday.read_days' shape, newest first
        self.world_changed = False      # what is held changed (the store moves `rev` on)
        self.revision: int | None = None
        self.kept_writes = 0            # copies written (for the tests)
        self._etag: str | None = None
        self._modified: str | None = None
        self._kept_read: float | None = None   # the time in the kept copy on disk (None: none written or read)
        self._prepared = False

    def _file(self) -> Path | None:
        return self.folder / KEEP_NAME if self.folder is not None else None

    async def prepare(self, now: float) -> bool:
        """Once, when the source is first run: the copy kept at the last start, if there is one, on show at
        once. Under PERIOD old it counts as this period's answer (nothing is asked before it is PERIOD old);
        older, it is shown and asked for straight away, with its Last-Modified. True when it took something."""
        if self._prepared:
            return False
        self._prepared = True
        path = self._file()
        if path is None:
            return False
        try:
            kept = await asyncio.to_thread(read_kept, path, now)
        except asyncio.CancelledError:
            self._prepared = False      # the layer went off meanwhile: read again next time
            raise
        if kept is None:
            return False
        self.days = kept["days"]
        self._modified, self._etag, self.revision = kept["modified"], kept["etag"], kept["revision"]
        self.answered = self._kept_read = kept["read"]
        self.next_at = kept["read"] + self.period if now - kept["read"] < self.period else 0.0
        self.world_changed = True
        return True

    async def fetch(self, fetcher, now: float) -> list | None:
        answer = await fetcher.get(self.url, self.hosts, etag=self._etag, modified=self._modified,
                                   accept="text/html", with_address=True)
        if not answer.changed:
            # As it was: what is held stands. The kept copy's time moves on (at most once a period), so that a
            # restart soon after asks nobody.
            if self.days and (self._kept_read is None or now - self._kept_read >= self.period):
                await self._keep(now)
            return None
        days = await asyncio.to_thread(read_days, answer.body, today_of(now))
        validators = (answer.etag, answer.modified)
        moved = validators != (self._etag, self._modified)
        self._etag, self._modified = validators
        self.revision = revision_of(answer.body)
        if days != self.days:
            self.days = days
            self.world_changed = True
            await self._keep(now)
        elif moved:
            # The same days under a new Last-Modified (an edit to a day not kept): kept with it, so that the next
            # start asks "only if changed" with the new one.
            await self._keep(now)
        return []                       # no news item

    async def _keep(self, now: float) -> None:
        path = self._file()
        if path is not None and await asyncio.to_thread(write_kept, path, now, self._modified, self._etag,
                                                        self.revision, self.days):
            self.kept_writes += 1
            self._kept_read = now
