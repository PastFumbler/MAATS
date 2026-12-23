"""Area summaries: a short summary of what is new in one watched area, one at a time (docs/ARCHITECTURE.md,
"Watched areas (part 2)").

    summaries = AreaSummaries(home / "area-summaries", enabled=True, ollama=lambda: client, settings=settings,
                              gather=engine_gathers, still=area_still_there, rows=press_rows, alive=area_ids)
    job = summaries.start(area_id)          # POST /api/areas/<id>/summary/make (SummaryBusy while one is written)
    summaries.job_for(area_id)              # GET  /api/areas/<id>/summary/make (the area's own last job too)
    await summaries.public(area_id)         # GET  /api/areas/<id>/summary: the latest, as the window may see it
    await summaries.cancel(area_id)         # POST /api/areas/<id>/summary/stop: "stopped", "none" or "saving"
    await summaries.drop(area_id)           # the area is removed or redrawn: its summary goes, file and all
    summaries.forget(object_id)             # a favourite plane is hidden now: out of every summary at once
    await summaries.stop()                  # the app closes

A job: the area's facts (area.py: official material inside the area and the app's own counts of its news, new
since the user last looked), then, when "Use a local AI" is on and Ollama answers on this PC, the model's lead and
up to 4 sentences about them, every one checked by the World briefing's checker (check.check_area); then the
area's new press stories are put under it by the engine (never given to the model). The latest summary of each
area is kept in a file of its own, with of each press story only its link and publisher, never a headline and
never a favourite's fact, and removed with the area, when it is redrawn, or after KEEP_DAYS.

It shares the local AI with the World briefing and the TL;DRs: one summary at a time for all areas, none while a
briefing is being made (and no briefing starts while one is written), and a TL;DR asked meanwhile is told the AI
is busy. Errors are logged by their type only.
"""

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass
from pathlib import Path

from ..news.watched import AREA_ID, write_atomic
from .area import UNDER_MOST, build, select_and_count
from .asking import Ask, ai_ready, ask_model
from .check import check_area
from .prompt import OPTIONS_WRITTEN, SCHEMA_AREA, SYSTEM_AREA, prompt_area
from .service import Job, _reap, no_favourite_words, without

log = logging.getLogger(__name__)

JOB_SECONDS = 300.0
KEEP_DAYS = 14
KEEP_SECONDS = KEEP_DAYS * 86400.0
READ_MOST = 1_048_576
REMOVE_AGAIN_SECONDS = 0.25
BY = ("button", "open")
STORED_STORY = ("n", "source_id", "publisher", "link")     # of a press story, all a summary's file keeps
FOLDER = "area-summaries"
NAME = re.compile(r"^[0-9a-f]{12}\.json$")
FORMAT = 1

# Refusals (plain sentences: the window shows them as they are).
WANT_NOTHING = "Only an empty object may be sent."
OFF_WORDS = "Nothing is gathered with --source none."
NEWS_OFF = "News is off, so no summary can be written. Switch News on first."
BRIEFING_BUSY = "The local AI is busy with the World briefing. Please try again in a minute."
BUSY = "A summary is being written already. Please wait for it to finish."
FAILED = "The summary could not be written."
NONE = "No summary is being written for this area."
SAVING = "The summary is being saved now, so it can no longer be stopped."
UNREAD = "The summary could not be read."
BRIEFING_REFUSED = "The local AI is busy writing an area summary. Please try again in a minute."


def busy_other(name: str) -> str:
    return f"A summary is being written for {name}. Please wait for it to finish."


class SummaryBusy(Exception):
    """A summary is being written ("same" area, or an "other"), or a World briefing is being made ("briefing")."""

    def __init__(self, why: str, area: str | None = None):
        super().__init__(why)
        self.why = why
        self.area = area


@dataclass
class AreaJob(Job):
    area: str = ""
    dropping: bool = False          # the area was removed or redrawn: it ends as "failed", never as "stopped"
    note: str | None = None         # "nothing-new" | "kept" | "gone": why nothing new was kept

    def answer(self, monotonic_now: float) -> dict:
        return {**super().answer(monotonic_now), "area": self.area, "note": self.note}


class SummaryFolder:
    """One file per area, named by the 12 hex digits of its id (a colon cannot be in a Windows file name)."""

    def __init__(self, path: Path):
        self.path = Path(path)

    def path_of(self, area_id) -> Path | None:
        if not isinstance(area_id, str) or not AREA_ID.match(area_id):
            return None
        return self.path / f"{area_id[2:]}.json"

    def read(self, area_id) -> dict | None:
        path = self.path_of(area_id)
        if path is None:
            return None
        try:
            with open(path, "rb") as file:
                data = file.read(READ_MOST + 1)
        except OSError:
            return None
        if len(data) > READ_MOST:
            return None
        try:
            doc = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return None
        if not isinstance(doc, dict) or doc.get("format") != FORMAT or doc.get("area") != area_id:
            return None
        return doc

    def write(self, area_id, doc: dict) -> bool:
        path = self.path_of(area_id)
        if path is None:
            return False
        return write_atomic(path, json.dumps(doc, ensure_ascii=False, separators=(",", ":")))

    def remove(self, area_id) -> bool:
        path = self.path_of(area_id)
        if path is None:
            return False
        for attempt in range(2):
            try:
                path.unlink(missing_ok=True)
                path.with_name(path.name + ".tmp").unlink(missing_ok=True)
                return True
            except OSError as error:
                if attempt:
                    log.warning("An area summary could not be removed (%s)", type(error).__name__)
                    return False
                # On Windows a read of it at that moment holds it open: once more, a moment later.
                time.sleep(REMOVE_AGAIN_SECONDS)
        return False

    def prune(self, keep: set, now: float) -> int:
        """Remove the summaries of areas no longer watched and those older than KEEP_DAYS. Other names are never
        touched."""
        removed = 0
        try:
            entries = list(self.path.iterdir()) if self.path.is_dir() else []
        except OSError:
            return 0
        for entry in entries:
            if not NAME.match(entry.name):
                continue
            area_id = "a:" + entry.name[:12]
            old = area_id not in keep
            if not old:
                doc = self.read(area_id)
                made = doc.get("made") if isinstance(doc, dict) else None
                if not isinstance(made, (int, float)) or isinstance(made, bool):
                    try:
                        made = entry.stat().st_mtime
                    except OSError:
                        continue
                old = now - made > KEEP_SECONDS
            if old:
                try:
                    entry.unlink(missing_ok=True)
                    removed += 1
                except OSError:
                    pass
        return removed


class AreaSummaries:
    def __init__(self, folder, *, enabled: bool, ollama, settings, gather, still, rows, alive=None,
                 still_shown=None, opens_ok=None, briefing_busy=None, clock=time.time, monotonic=time.monotonic):
        self.folder = SummaryFolder(folder)
        self.enabled = enabled
        self._ollama = ollama           # () -> OllamaClient | None (the TL;DR's: one lock, one test route)
        self.settings = settings
        self._gather = gather           # async (area id, now) -> AreaInput | None (None: the area is gone)
        self._still = still             # (area id, shape key) -> bool: the area is there with that shape
        self._rows = rows               # (area id, stories) -> [(n, ROW)]: the stories held now, as the window shows
        self._alive = alive             # () -> set of area ids, or None while areas.json could not be read
        self._still_shown = still_shown  # (favourite's object id) -> bool
        self._opens_ok = opens_ok       # ({"news"|"hazard"|"advisory": id}) -> bool: it can be opened now
        self.briefing_busy = briefing_busy  # () -> bool: a World briefing is being made
        self._clock = clock
        self._monotonic = monotonic
        self.job: AreaJob | None = None
        # The last job of each area once it ended: one area's ending (failed, "kept", "nothing-new") is still told
        # while the next area's summary is written (the on-open run starts it at once).
        self.last_jobs: dict[str, AreaJob] = {}
        self.latest: dict[str, dict] = {}
        # Goes up each time an area is dropped: a read of its file begun before then is never kept nor shown.
        self._dropped: dict[str, int] = {}

    # ------------------------------------------------------------ settings

    def _setting(self, name: str, default):
        values = self.settings if isinstance(self.settings, dict) else getattr(self.settings, "values", None)
        value = values.get(name, default) if isinstance(values, dict) else default
        return value if isinstance(value, type(default)) else default

    # ------------------------------------------------------------ outside

    @property
    def running(self) -> bool:
        return self.job is not None and self.job.state == "running"

    def job_for(self, area_id: str) -> dict | None:
        """The job being written for the area, or the area's own last one (None when it has had none since the
        engine started, or since the area was dropped)."""
        job = self.job
        if job is None or job.area != area_id:
            job = self.last_jobs.get(area_id)
        return job.answer(self._monotonic()) if job is not None else None

    def start(self, area_id: str, by: str = "button") -> AreaJob:
        if self.running:
            raise SummaryBusy("same" if self.job.area == area_id else "other", self.job.area)
        if self.briefing_busy is not None and self.briefing_busy():
            raise SummaryBusy("briefing")
        job = AreaJob(started=self._clock(), t0=self._monotonic(), by=by if by in BY else "button", area=area_id)
        self.job = job
        job.task = asyncio.get_running_loop().create_task(self._make(job))
        job.task.add_done_callback(_reap)
        return job

    async def ai_ready(self) -> bool:
        return await ai_ready(self._ollama, self._setting)

    async def cancel(self, area_id: str) -> str:
        """Stop the summary being written for the area: the model's request ends and nothing of it is kept."""
        job = self.job
        if job is None or job.area != area_id or job.state != "running" or job.task is None or job.task.done():
            return "none"
        if job.step == "saving":
            return "saving"
        job.stopping = True
        job.task.cancel()
        await asyncio.wait({job.task})
        self._unstarted(job)
        return "stopped"

    async def stop(self) -> None:
        job = self.job
        if job is not None and job.task is not None and not job.task.done():
            job.task.cancel()
            await asyncio.wait({job.task})
            self._unstarted(job)

    def _unstarted(self, job: AreaJob) -> None:
        """A job cancelled before its task first ran never reached _make's own ending: it ends here, so it is not
        "running" for ever."""
        if job.state != "running":
            return
        job.state = "stopped" if job.stopping and not job.dropping else "failed"
        if job.dropping:
            job.note = "gone"
        job.step = None
        job.ended = self._clock()
        job.t1 = self._monotonic()
        self.last_jobs[job.area] = job

    async def drop(self, area_id: str) -> None:
        """The area was removed or redrawn: a summary being written for it ends (one being saved is let finish
        first), and its summary goes from memory and from its file."""
        job = self.job
        if job is not None and job.area == area_id and job.task is not None and not job.task.done():
            if job.step != "saving":
                job.dropping = True
                job.task.cancel()
            # Waited for without passing a cancellation of the caller on to it.
            await asyncio.wait({job.task})
            self._unstarted(job)
        self._dropped[area_id] = self._dropped.get(area_id, 0) + 1
        self.latest.pop(area_id, None)
        self.last_jobs.pop(area_id, None)
        await asyncio.to_thread(self.folder.remove, area_id)

    def forget(self, object_id: str) -> None:
        """A favourite plane is hidden at its owner's request now: every fact of it leaves every summary at once."""
        for area_id, doc in list(self.latest.items()):
            gone = {fact.get("id") for fact in doc.get("facts") or ()
                    if isinstance(fact, dict) and fact.get("ref") == object_id}
            if gone:
                self.latest[area_id] = without(doc, gone)

    async def prune(self, keep: set) -> int:
        for area_id in [area_id for area_id in self.latest if area_id not in keep]:
            del self.latest[area_id]
        for area_id in [area_id for area_id in self.last_jobs if area_id not in keep]:
            del self.last_jobs[area_id]
        return await asyncio.to_thread(self.folder.prune, set(keep), self._clock())

    async def latest_of(self, area_id: str) -> dict | None:
        """The area's latest summary (memory, else its file), or None; none older than KEEP_DAYS."""
        doc = self.latest.get(area_id)
        if doc is None:
            dropped = self._dropped.get(area_id, 0)
            doc = await asyncio.to_thread(self.folder.read, area_id)
            if doc is None or self._dropped.get(area_id, 0) != dropped:
                # Dropped while it was read (removed or redrawn): the old shape's summary is not brought back.
                return None
            if area_id not in self.latest:
                self.latest[area_id] = doc
            doc = self.latest[area_id]
        made = doc.get("made")
        if not isinstance(made, (int, float)) or self._clock() - made > KEEP_SECONDS:
            return None
        return doc

    def _gone(self, doc: dict) -> set:
        gone = set()
        for fact in doc.get("facts") or ():
            if not isinstance(fact, dict) or fact.get("kind") != "favourite":
                continue
            ref = fact.get("ref")
            if not isinstance(ref, str) or self._still_shown is None or not self._still_shown(ref):
                gone.add(fact.get("id"))
        return gone

    async def public(self, area_id: str) -> dict | None:
        """The latest summary as the window may see it: no favourite that is hidden now or no longer a favourite,
        no engine-only field (an object id, an address, a source), and of the press stories only those held now,
        as the rows of the News list."""
        doc = await self.latest_of(area_id)
        if doc is None:
            return None
        gone = self._gone(doc)
        if gone:
            doc = without(doc, gone)
            if area_id in self.latest:
                self.latest[area_id] = doc
        stories = [entry for entry in doc.get("stories") or () if isinstance(entry, dict)]
        resolved = self._rows(area_id, stories) if self._rows is not None else []
        held = {n for n, _row in resolved}
        facts = []
        for fact in doc.get("facts") or ():
            if not isinstance(fact, dict):
                continue
            opens = fact.get("open") if isinstance(fact.get("open"), dict) else None
            if opens is not None and self._opens_ok is not None and not self._opens_ok(opens):
                opens = None
            facts.append({**{key: fact.get(key) for key in ("id", "kind", "level", "source", "day", "date", "age",
                                                             "age_days", "text", "credit", "place")},
                          "open": opens,
                          "stories": [n for n in fact.get("stories") or () if n in held]})
        themes = [theme for theme in doc.get("themes") or () if isinstance(theme, dict)]
        sentences = themes[0].get("sentences") or [] if themes else []
        written = bool(sentences)
        return {"area": area_id, "made": doc.get("made"), "since": doc.get("since"), "floor": doc.get("floor") is True,
                "seconds": doc.get("seconds"), "model": doc.get("model"), "why": doc.get("why"),
                "chosen": doc.get("chosen"), "models": doc.get("models") or [], "by": doc.get("by"),
                "replaced": doc.get("replaced") or 0, "left_out": doc.get("left_out") or 0,
                "saved": doc.get("saved", True), "off": doc.get("off") or [], "written": written,
                "lead": doc.get("lead") if written else None, "sentences": sentences,
                "order": themes[0].get("facts") or [] if themes and not written else [],
                "facts": facts, "press": [{"n": n, "row": row} for n, row in resolved],
                "under": [n for n, _row in resolved][:UNDER_MOST]}

    # ------------------------------------------------------------ inside

    async def _make(self, job: AreaJob) -> None:
        try:
            now = self._clock()
            deadline = job.t0 + JOB_SECONDS
            inp = await self._gather(job.area, now)
            if inp is None:
                job.state, job.note = "failed", "gone"
                return
            sel, counts = await asyncio.to_thread(select_and_count, inp, now)
            built = build(inp, sel, counts, now)
            if not any(fact.kind != "favourite" for fact in built.facts):
                # Nothing new inside the area (favourites alone are no summary): nothing is written, and the
                # earlier summary stays.
                job.state, job.note = "done", "nothing-new"
                log.info("Area summary: nothing new")
                return
            ask = Ask(SYSTEM_AREA, prompt_area(built.facts, now), SCHEMA_AREA, OPTIONS_WRITTEN, check_area, True,
                      "area")
            asked = await ask_model(job, built.facts, ask, ollama=self._ollama, setting=self._setting,
                                    monotonic=self._monotonic, deadline=deadline)
            job.step = "saving"
            if not self._still(job.area, inp.key):
                job.state, job.note = "failed", "gone"
                log.info("Area summary dropped: the area changed")
                return
            checked = asked["checked"]
            usable = checked is not None and checked.usable
            kept_written = usable and getattr(checked, "written", False)
            if job.by == "open" and not kept_written:
                # Made by itself and without the AI's text: an earlier summary with it is not replaced.
                earlier = await self.latest_of(job.area)
                if earlier is not None and any((theme or {}).get("sentences") for theme in earlier.get("themes") or ()):
                    job.state, job.note = "done", "kept"
                    log.info("Area summary kept: %s", asked["why"])
                    return
            themes = [{**theme, "title": None, "press": [], "sentences": theme.get("sentences") or []}
                      for theme in checked.themes] if usable else []
            doc = {"format": FORMAT, "area": job.area, "made": self._clock(), "since": built.since,
                   "floor": built.floor, "new_then": inp.new_now, "seconds": round(self._monotonic() - job.t0, 1),
                   "model": asked["model"], "why": asked["why"], "chosen": asked["chosen"], "models": asked["models"],
                   "mode": "written", "by": job.by,
                   "replaced": checked.replaced if kept_written else 0,
                   "left_out": checked.left_out if kept_written else 0,
                   "lead": checked.lead if usable else None, "themes": themes,
                   "facts": [{**fact.answer(stored=True), **built.links.get(fact.id, {"open": None, "stories": []})}
                             for fact in built.facts],
                   "off": built.off, "dropped": checked.dropped if checked is not None else None,
                   "stories": built.stories}
            alive = self._alive() if self._alive is not None else None
            saved = await asyncio.to_thread(self._save, job.area, doc, alive)
            self.latest[job.area] = {**doc, "saved": saved}
            job.state = "done"
            log.info("Area summary made: %d facts, %d stories, %s%s", len(built.facts), len(built.stories),
                     asked["why"] or "written by the local AI", "" if saved else ", but not saved")
        except asyncio.CancelledError:
            job.state = "stopped" if job.stopping and not job.dropping else "failed"
            if job.dropping:
                job.note = "gone"
            raise
        except Exception as error:
            job.state = "failed"
            log.warning("Area summary failed: %s", type(error).__name__)
        finally:
            job.step = None
            job.ended = self._clock()
            job.t1 = self._monotonic()
            self.last_jobs[job.area] = job

    def _save(self, area_id: str, doc: dict, alive: set | None) -> bool:
        """Write the area's file (no favourite's fact in it, of a press story only its number, source, publisher
        and link); then prune. False when it could not be written."""
        stored = without(doc, {fact.get("id") for fact in doc["facts"] if fact.get("kind") == "favourite"})
        stored = no_favourite_words(stored)
        stored["facts"] = [{key: value for key, value in fact.items() if key != "ref"} for fact in stored["facts"]]
        stored["stories"] = [{key: entry.get(key) for key in STORED_STORY} for entry in stored.get("stories") or ()]
        # The one theme of a summary has no title (the window shows none): none is kept.
        stored["themes"] = [{key: value for key, value in theme.items() if key != "title"}
                            for theme in stored.get("themes") or () if isinstance(theme, dict)]
        written = self.folder.write(area_id, stored)
        if alive is not None:
            self.folder.prune(set(alive) | {area_id}, self._clock())
        return written
