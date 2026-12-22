"""BriefingService: making the World briefing, one at a time (docs/ARCHITECTURE.md, "World briefing (part 1)").

    briefing = BriefingService(home / "briefings", enabled=True, ollama=lambda: client, settings=settings,
                               gather=engine_gathers, still_shown=favourite_still_shown)
    job = briefing.start()              # POST /api/briefing/make (BriefingBusy while one is being made)
    briefing.job.answer(monotonic)      # GET  /api/briefing/make
    await briefing.today()              # GET  /api/briefing: today's, or None
    briefing.forget(object_id)          # a favourite plane is hidden now: out of the day's briefing at once
    await briefing.stop()               # the app closes

A job: the facts the engine holds now (facts.py; nothing is switched on),
then, when "Use a local AI" is on and Ollama answers on this PC, the model's
choice and order of them (prompt.py), checked (check.py); then the day's
file and snapshot are written and files older than 30 days removed
(folder.py). A favourite's fact is never written to the file: it lives in
memory only, for the day's view, and goes as soon as the plane is hidden
(forget) or is no longer a favourite. It runs on the engine's loop as a task of its own, never
holding the loop: file work in a thread, the model through aiohttp.

Without a model, or when its answer cannot be used, the briefing is the
plain fact sheet with one line saying why (`why`). Errors are logged by
their type only: a message could hold words of the facts or the answer.
"""

import asyncio
import logging
import time
from dataclasses import dataclass, field

from ..news.tldr.ollama import AiFailed, AiSlow
from .check import check, choose_for_briefing
from .facts import Held, build, date_words, day_before, local_day, snapshot_of
from .folder import BriefingFolder
from .prompt import AI_SECONDS, KEEP_ALIVE, OPTIONS, SCHEMA, SYSTEM, prompt_of

log = logging.getLogger(__name__)

JOB_SECONDS = 300.0                 # one deadline per job, every wait included
LATE_SECONDS = 600.0                # a briefing made across midnight is still today's this long after its job
SNAPSHOT_PARTS = ("markets", "advice", "chokepoints", "outbreaks")
MODELS_MOST = 20


class BriefingBusy(Exception):
    """A briefing is being made already: 409."""


@dataclass
class Job:
    started: float                  # Unix seconds
    t0: float                       # monotonic
    state: str = "running"          # running | done | failed
    step: str | None = "gathering"  # gathering | asking | writing | checking | saving | None
    ended: float | None = None
    t1: float | None = None
    model: str | None = None
    task: asyncio.Task | None = field(default=None, repr=False)

    def answer(self, monotonic_now: float) -> dict:
        until = self.t1 if self.t1 is not None else monotonic_now
        return {"state": self.state, "step": self.step if self.state == "running" else None,
                "started": self.started, "ended": self.ended,
                "seconds": int(max(0, min(3600, until - self.t0))), "model": self.model}


class BriefingService:
    def __init__(self, folder, *, enabled: bool, ollama, settings, gather, still_shown=None,
                 clock=time.time, monotonic=time.monotonic):
        self.folder = BriefingFolder(folder)
        self.enabled = enabled
        self._ollama = ollama           # () -> OllamaClient | None (the TL;DR's: one lock, one test route)
        self.settings = settings
        self._gather = gather           # async (now) -> Held
        self._still_shown = still_shown  # (favourite's object id) -> bool: not hidden now, still a favourite
        self._clock = clock
        self._monotonic = monotonic
        self.job: Job | None = None
        self.latest: dict | None = None

    # ------------------------------------------------------------ settings

    def _setting(self, name: str, default):
        values = self.settings if isinstance(self.settings, dict) else getattr(self.settings, "values", None)
        value = values.get(name, default) if isinstance(values, dict) else default
        return value if isinstance(value, type(default)) else default

    # ------------------------------------------------------------ outside

    @property
    def running(self) -> bool:
        return self.job is not None and self.job.state == "running"

    def job_answer(self) -> dict | None:
        return self.job.answer(self._monotonic()) if self.job is not None else None

    def start(self) -> Job:
        if self.running:
            raise BriefingBusy()
        job = Job(started=self._clock(), t0=self._monotonic())
        self.job = job
        job.task = asyncio.get_running_loop().create_task(self._make(job))
        job.task.add_done_callback(_reap)
        return job

    def _late(self, day: str) -> dict | None:
        """The briefing the last job made for the day before, when that job ended after midnight only a moment
        ago (pressed at 23:59, written after 00:00): the window asks for it as the job ends."""
        latest, job = self.latest, self.job
        if latest is None or job is None or job.state != "done" or job.ended is None:
            return None
        if latest.get("day") != day_before(day) or not 0 <= self._clock() - job.ended <= LATE_SECONDS:
            return None
        return latest

    async def today(self) -> dict | None:
        """Today's briefing (the PC's own day), as the window may see it, or None."""
        day = local_day(self._clock())
        doc = self.latest if self.latest is not None and self.latest.get("day") == day else self._late(day)
        if doc is not None:
            gone = self._gone(doc)
            if gone:                    # out of memory too, not only out of the answer
                doc = self.latest = without(doc, gone)
        else:
            doc = await asyncio.to_thread(self.folder.read_day, day)
        return self.public(doc) if doc is not None else None

    def forget(self, object_id: str) -> None:
        """A favourite plane is hidden at its owner's request now: every fact of it leaves the day's briefing
        at once (only memory holds such facts: they are never written to a file)."""
        if self.latest is not None:
            gone = {fact.get("id") for fact in self.latest.get("facts") or ()
                    if isinstance(fact, dict) and fact.get("ref") == object_id}
            if gone:
                self.latest = without(self.latest, gone)

    def _gone(self, doc: dict) -> set:
        """The facts of favourites that are hidden now or no longer favourites."""
        gone = set()
        for fact in doc.get("facts") or ():
            if not isinstance(fact, dict) or fact.get("kind") != "favourite":
                continue
            ref = fact.get("ref")
            if not isinstance(ref, str) or self._still_shown is None or not self._still_shown(ref):
                gone.add(fact.get("id"))
        return gone

    def public(self, doc: dict) -> dict:
        """The briefing as sent: no engine-only field (a favourite's object id, a page's address), and no fact
        of a favourite that is hidden now or no longer a favourite (nor any citation of one, nor the title of a
        theme that cited one)."""
        doc = without(doc, self._gone(doc))
        answer = {key: value for key, value in doc.items() if key not in ("facts", "wikipedia")}
        answer.update(facts=[{key: value for key, value in fact.items() if key != "ref"} for fact in doc["facts"]],
                      wikipedia=[{"day": one.get("day"), "date": one.get("date")} for one in doc.get("wikipedia") or ()
                                 if isinstance(one, dict)])
        answer.setdefault("saved", True)
        return answer

    async def stop(self) -> None:
        job = self.job
        if job is not None and job.task is not None and not job.task.done():
            job.task.cancel()
            await asyncio.gather(job.task, return_exceptions=True)

    # ------------------------------------------------------------ inside

    async def _ask(self, job: Job, facts, now: float, deadline: float) -> dict:
        """What the model made of the facts: {"why", "model", "chosen", "models", "checked"}."""
        found = {"why": None, "model": None, "chosen": None, "models": [], "checked": None}
        if not facts:
            found["why"] = "no-facts"
            return found
        if not self._setting("tldr_ai", True):
            found["why"] = "ai-off"
            return found
        job.step = "asking"
        client = self._ollama() if self._ollama is not None else None
        if client is None:
            found["why"] = "ollama-absent"
            return found
        base, problem = client.address()
        if base is None:
            found["why"] = problem or "ollama-absent"
            return found
        if not await client.running():
            found["why"] = "ollama-absent"
            return found
        state, models = await client.models(fresh=True)
        if state != "running":
            found["why"] = "ollama-absent"
            return found
        chosen = self._setting("tldr_model", "")
        name, problem = choose_for_briefing(models, client.cloud, chosen)
        if name is None:
            found["why"] = problem
            found["chosen"] = chosen or None
            if problem in ("no-model", "model-missing"):
                found["models"] = [model["name"] for model in models][:MODELS_MOST]
            return found
        found["model"] = job.model = name
        job.step = "writing"
        seconds = min(AI_SECONDS, deadline - self._monotonic())
        try:
            raw = await client.write_json(name, SYSTEM, prompt_of(facts, now), SCHEMA, options=OPTIONS,
                                          keep_alive=KEEP_ALIVE, seconds=seconds)
        except AiSlow:
            found["why"] = "ai-slow"
            return found
        except AiFailed:
            found["why"] = "ai-failed"
            return found
        job.step = "checking"
        checked = check(raw, facts)
        found["checked"] = checked
        if not checked.usable:
            found["why"] = "discarded"
        elif checked.lead is None:
            found["why"] = "lead-replaced"
        return found

    async def _make(self, job: Job) -> None:
        try:
            now = self._clock()
            deadline = job.t0 + JOB_SECONDS
            held: Held = await self._gather(now)
            today = local_day(now)
            before, before_day = await asyncio.to_thread(self.folder.read_before, today)
            facts = build(held, before, before_day, today)
            asked = await self._ask(job, facts, now, deadline)
            job.step = "saving"
            checked = asked["checked"]
            usable = checked is not None and checked.usable
            dropped = checked.dropped if checked is not None else None
            wikipedia = []
            pages = {day["day"]: day.get("page") for day in (held.world or {}).get("days") or ()}
            for day in sorted({fact.world_day for fact in facts if fact.world_day}):
                wikipedia.append({"day": day, "date": date_words(day), "page": pages.get(day)})
            doc = {"format": 1, "day": today, "made": self._clock(), "gathered": now,
                   "seconds": round(self._monotonic() - job.t0, 1), "model": asked["model"], "why": asked["why"],
                   "chosen": asked["chosen"], "models": asked["models"],
                   "lead": checked.lead if usable else None, "themes": checked.themes if usable else [],
                   "facts": [fact.answer(stored=True) for fact in facts], "off": list(held.off),
                   "since": before_day if before is not None else None, "wikipedia": wikipedia, "dropped": dropped}
            snapshot = snapshot_of(held, today)
            saved = await asyncio.to_thread(self._save, today, doc, snapshot)
            self.latest = {**doc, "saved": saved}
            job.state = "done"
            log.info("World briefing made: %d facts, %s%s", len(facts), asked["why"] or "ordered by the local AI",
                     "" if saved else ", but not saved")
        except asyncio.CancelledError:
            job.state = "failed"
            raise
        except Exception as error:
            job.state = "failed"
            log.warning("World briefing failed: %s", type(error).__name__)
        finally:
            job.step = None
            job.ended = self._clock()
            job.t1 = self._monotonic()

    def _save(self, today: str, doc: dict, snapshot: dict) -> bool:
        """Write the day's file (no favourite's fact in it) and its snapshot, merged with one written earlier
        that day; then prune. False when either could not be written."""
        stored = without(doc, {fact.get("id") for fact in doc["facts"] if fact.get("kind") == "favourite"})
        stored["facts"] = [{key: value for key, value in fact.items() if key != "ref"} for fact in stored["facts"]]
        written = self.folder.write(f"{today}.json", stored)
        earlier = self.folder.read_snapshot(today)
        written = self.folder.write(f"{today}.snapshot.json", merged(earlier, snapshot)) and written
        self.folder.prune(today)
        return written


def without(doc: dict, gone: set) -> dict:
    """The briefing without the facts `gone`: a theme that cited one loses its title (the model wrote it
    with that fact in view, so it may name it) and goes when it cites nothing else; a lead that cited one
    goes."""
    facts = [fact for fact in doc.get("facts") or () if isinstance(fact, dict) and fact.get("id") not in gone]
    if not gone:
        return {**doc, "facts": facts}
    kinds = {fact.get("id"): fact.get("kind") for fact in facts}
    themes = []
    for theme in doc.get("themes") or ():
        if not isinstance(theme, dict):
            continue
        cited = [one for one in theme.get("facts") or () if one not in gone]
        if not cited:
            continue
        if len(cited) != len(theme.get("facts") or ()):
            theme = {**theme, "title": None, "kind": kinds.get(cited[0], theme.get("kind"))}
        themes.append({**theme, "facts": cited})
    lead = doc.get("lead")
    if isinstance(lead, dict) and set(lead.get("facts") or ()) & gone:
        lead = None
    return {**doc, "facts": facts, "themes": themes, "lead": lead}


def merged(earlier: dict | None, snapshot: dict) -> dict:
    """Today's snapshot over one made earlier the same day: a part that is null now (its layer off, or its data
    not arrived yet) keeps the earlier one, and within a part what was there earlier and is not now (a
    government's list still being read) stays too, so a later make never wipes out a good one."""
    if not isinstance(earlier, dict) or earlier.get("day") != snapshot.get("day"):
        return snapshot
    found = dict(snapshot)
    for part in SNAPSHOT_PARTS:
        old, new = earlier.get(part), snapshot.get(part)
        if isinstance(old, dict):
            found[part] = {**old, **new} if isinstance(new, dict) else old
    return found


def _reap(task: asyncio.Task) -> None:
    """Read a finished job's error, so asyncio never logs it with its message."""
    if not task.cancelled():
        task.exception()
