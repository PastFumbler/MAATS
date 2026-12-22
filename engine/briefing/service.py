"""BriefingService: making the World briefing, one at a time (docs/ARCHITECTURE.md, "World briefing (part 1)" and
"(part 2)").

    briefing = BriefingService(home / "briefings", enabled=True, ollama=lambda: client, settings=settings,
                               gather=engine_gathers, still_shown=favourite_still_shown)
    job = briefing.start()              # POST /api/briefing/make (BriefingBusy while one is being made)
    briefing.start(by="daily")          # the daily run (daily.py)
    briefing.job.answer(monotonic)      # GET  /api/briefing/make
    await briefing.cancel()             # POST /api/briefing/stop: "stopped", "none" or "saving"
    await briefing.today()              # GET  /api/briefing: today's, or None
    await briefing.days()               # GET  /api/briefing/days: the briefings kept, in short
    await briefing.day("2026-12-21")    # GET  /api/briefing/day/<day>: that day's FILE, read only
    await briefing.press_link(day, n)   # POST /api/open {"briefing": "<day>/press:<n>"}: (source id, link)
    briefing.forget(object_id)          # a favourite plane is hidden now: out of the day's briefing at once
    await briefing.stop()               # the app closes

A job: the facts the engine holds now (facts.py; nothing is switched on),
then, when "Use a local AI" is on and Ollama answers on this PC, the model's
sentences about them ("written", the default) or its choice and order of them
("facts"), checked (check.py); then press headlines put under its themes by
the app (press.py: never given to the model, never written); then the day's
file and snapshot are written and files older than 30 days removed
(folder.py). A favourite's fact is never written to the file: it lives in
memory only, for the day's view, and goes as soon as the plane is hidden
(forget) or is no longer a favourite. It runs on the engine's loop as a task of its own, never
holding the loop: file work in a thread, the model through aiohttp.

Without a model, or when its answer cannot be used, the briefing is the
plain fact sheet with one line saying why (`why`). Errors are logged by
their type only: a message could hold words of the facts or the answer.

Stop (cancel) ends the model's request (its connection closes) and keeps
nothing; it is refused once the briefing is being saved.
"""

import asyncio
import logging
import re
import time
from dataclasses import dataclass, field

from ..news.tldr.ollama import AiFailed, AiSlow
from .check import check, check_written, choose_for_briefing
from .facts import Held, age_words, build, date_words, day_before, local_day, snapshot_of
from .folder import BriefingFolder
from .press import attach
from .prompt import (AI_SECONDS, KEEP_ALIVE, OPTIONS, OPTIONS_WRITTEN, SCHEMA, SCHEMA_WRITTEN, SYSTEM,
                     SYSTEM_WRITTEN, prompt_of, prompt_written)

log = logging.getLogger(__name__)

JOB_SECONDS = 300.0                 # one deadline per job, every wait included
LATE_SECONDS = 600.0                # a briefing made across midnight is still today's this long after its job
SNAPSHOT_PARTS = ("markets", "advice", "chokepoints", "outbreaks")
MODELS_MOST = 20
MODES = ("written", "facts")
BY = ("button", "daily")
STORED_PRESS = ("n", "source_id", "publisher", "link")     # of a press story, all a day's file keeps
# A word that speaks of the user's favourites: never in a file (the checker refuses it already; this is the backstop).
FAVOURITE_WORDS = re.compile(r"(?<![\w'’])(?:yours?|favou?rites?)(?![\w'’])", re.IGNORECASE)


class BriefingBusy(Exception):
    """A briefing is being made already: 409."""


@dataclass
class Job:
    started: float                  # Unix seconds
    t0: float                       # monotonic
    state: str = "running"          # running | done | failed | stopped
    step: str | None = "gathering"  # gathering | asking | writing | checking | saving | None
    ended: float | None = None
    t1: float | None = None
    model: str | None = None
    task: asyncio.Task | None = field(default=None, repr=False)
    by: str = "button"              # button | daily
    stopping: bool = False          # Stop was pressed (cancel): it ends as "stopped", not "failed"

    def answer(self, monotonic_now: float) -> dict:
        until = self.t1 if self.t1 is not None else monotonic_now
        return {"state": self.state, "step": self.step if self.state == "running" else None,
                "started": self.started, "ended": self.ended,
                "seconds": int(max(0, min(3600, until - self.t0))), "model": self.model, "by": self.by}


class BriefingService:
    def __init__(self, folder, *, enabled: bool, ollama, settings, gather, still_shown=None,
                 clock=time.time, monotonic=time.monotonic, press_ok=None):
        self.folder = BriefingFolder(folder)
        self.enabled = enabled
        self._ollama = ollama           # () -> OllamaClient | None (the TL;DR's: one lock, one test route)
        self.settings = settings
        self._gather = gather           # async (now) -> Held
        self._still_shown = still_shown  # (favourite's object id) -> bool: not hidden now, still a favourite
        self._clock = clock
        self._monotonic = monotonic
        # (source id, link) -> bool: a press story's headline may still be shown (its publisher still shown, News
        # on). None (tests): always.
        self._press_ok = press_ok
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

    def start(self, by: str = "button") -> Job:
        if self.running:
            raise BriefingBusy()
        job = Job(started=self._clock(), t0=self._monotonic(), by=by if by in BY else "button")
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
        """The briefing as sent: no engine-only field (a favourite's object id, a page's address, a story's
        link or source), and no fact of a favourite that is hidden now or no longer a favourite (nor any
        citation of one, nor the title of a theme that cited one, nor a sentence that cited one). A press
        story's headline only while it is held in memory and its publisher is still shown."""
        doc = upgraded(doc)
        doc = without(doc, self._gone(doc))
        answer = {key: value for key, value in doc.items() if key not in ("facts", "wikipedia", "press")}
        answer.update(facts=[{key: value for key, value in fact.items() if key != "ref"} for fact in doc["facts"]],
                      wikipedia=[{"day": one.get("day"), "date": one.get("date")} for one in doc.get("wikipedia") or ()
                                 if isinstance(one, dict)],
                      press=[self._press_public(entry) for entry in doc["press"]])
        answer.setdefault("saved", True)
        return answer

    def _press_public(self, entry: dict) -> dict:
        title = entry.get("title") if isinstance(entry.get("title"), str) and entry.get("title") else None
        if title is not None and self._press_ok is not None and not self._press_ok(entry.get("source_id"),
                                                                                    entry.get("link")):
            title = None
        published = entry.get("published")
        age = None
        if title is not None and isinstance(published, (int, float)) and not isinstance(published, bool):
            age = age_words(self._clock(), seconds=published)[0]
        return {"n": entry.get("n"), "publisher": entry.get("publisher"), "title": title, "age": age}

    async def days(self) -> list[dict]:
        """The briefings kept, newest first, in short (GET /api/briefing/days)."""
        return await asyncio.to_thread(self.folder.days, local_day(self._clock()))

    async def day(self, day: str) -> dict | None:
        """That day's briefing as kept in its FILE (never memory: so never a headline), as sent; or None."""
        doc = await asyncio.to_thread(self.folder.read_day, day)
        if doc is None:
            return None
        doc = {**doc, "press": [{key: value for key, value in entry.items() if key in STORED_PRESS}
                                for entry in doc.get("press") or () if isinstance(entry, dict)]}
        return self.public(doc)

    async def _doc_of(self, day: str) -> dict | None:
        latest = self.latest
        if isinstance(latest, dict) and latest.get("day") == day:
            return latest
        return await asyncio.to_thread(self.folder.read_day, day)

    async def press_link(self, day: str, n: int) -> tuple[str, str] | None:
        """(source id, link) of the press story `n` of that day's briefing, or None. The caller checks the link
        again (news.press_link) before it is opened."""
        doc = await self._doc_of(day)
        for entry in (doc or {}).get("press") or ():
            if isinstance(entry, dict) and entry.get("n") == n and isinstance(entry.get("source_id"), str) \
                    and isinstance(entry.get("link"), str):
                return entry["source_id"], entry["link"]
        return None

    async def wiki_page(self, day: str, n: int) -> str | None:
        """The Wikipedia page address of the `n`th day credited by that day's briefing, or None. The caller checks
        it again before it is opened."""
        doc = await self._doc_of(day)
        listed = (doc or {}).get("wikipedia") or ()
        if not 0 <= n < len(listed) or not isinstance(listed[n], dict):
            return None
        page = listed[n].get("page")
        return page if isinstance(page, str) else None

    async def cancel(self) -> str:
        """Stop the briefing being made (POST /api/briefing/stop): the model's request ends (its connection
        closes) and nothing of it is kept. "stopped", "none" (nothing being made) or "saving" (too late: a file
        being written in a thread cannot be stopped half way)."""
        job = self.job
        if job is None or job.state != "running" or job.task is None or job.task.done():
            return "none"
        if job.step == "saving":
            return "saving"
        job.stopping = True
        job.task.cancel()
        await asyncio.gather(job.task, return_exceptions=True)
        return "stopped"

    async def stop(self) -> None:
        job = self.job
        if job is not None and job.task is not None and not job.task.done():
            job.task.cancel()
            await asyncio.gather(job.task, return_exceptions=True)

    # ------------------------------------------------------------ inside

    async def _ask(self, job: Job, facts, now: float, deadline: float, mode: str = "facts") -> dict:
        """What the model made of the facts: {"why", "model", "chosen", "models", "checked"}. `mode`: "written"
        (its sentences, check_written) or "facts" (its choice and order, check)."""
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
        written = mode == "written"
        try:
            if written:
                raw = await client.write_json(name, SYSTEM_WRITTEN, prompt_written(facts, now), SCHEMA_WRITTEN,
                                              options=OPTIONS_WRITTEN, keep_alive=KEEP_ALIVE, seconds=seconds)
            else:
                raw = await client.write_json(name, SYSTEM, prompt_of(facts, now), SCHEMA, options=OPTIONS,
                                              keep_alive=KEEP_ALIVE, seconds=seconds)
        except AiSlow:
            found["why"] = "ai-slow"
            return found
        except AiFailed:
            found["why"] = "ai-failed"
            return found
        job.step = "checking"
        if written:
            checked = check_written(raw, facts)
            found["checked"] = checked
            if not checked.usable:
                found["why"] = "discarded"
            elif not checked.written:
                found["why"] = "written-discarded"
            return found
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
            mode = "facts" if self._setting("briefing_mode", "written") == "facts" else "written"
            asked = await self._ask(job, facts, now, deadline, mode)
            job.step = "saving"
            checked = asked["checked"]
            usable = checked is not None and checked.usable
            kept_written = usable and getattr(checked, "written", False)
            dropped = checked.dropped if checked is not None else None
            themes = [{**theme, "sentences": theme.get("sentences") or []} for theme in checked.themes] \
                if usable else []
            # The press stories under the themes: put there by the app, after the model has answered.
            themes, press = attach(themes, facts, held.press, now) if themes else ([], [])
            wikipedia = []
            pages = {day["day"]: day.get("page") for day in (held.world or {}).get("days") or ()}
            for day in sorted({fact.world_day for fact in facts if fact.world_day}):
                wikipedia.append({"day": day, "date": date_words(day), "page": pages.get(day)})
            doc = {"format": 1, "day": today, "made": self._clock(), "gathered": now,
                   "seconds": round(self._monotonic() - job.t0, 1), "model": asked["model"], "why": asked["why"],
                   "chosen": asked["chosen"], "models": asked["models"], "mode": mode, "by": job.by,
                   "replaced": checked.replaced if kept_written else 0,
                   "left_out": checked.left_out if kept_written else 0,
                   "lead": checked.lead if usable else None, "themes": themes,
                   "facts": [fact.answer(stored=True) for fact in facts], "off": list(held.off),
                   "since": before_day if before is not None else None, "wikipedia": wikipedia, "dropped": dropped,
                   "press": press}
            snapshot = snapshot_of(held, today)
            saved = await asyncio.to_thread(self._save, today, doc, snapshot)
            self.latest = {**doc, "saved": saved}
            job.state = "done"
            done_by = "written by the local AI" if mode == "written" else "ordered by the local AI"
            log.info("World briefing made: %d facts, %d stories, %s%s", len(facts), len(press),
                     asked["why"] or done_by, "" if saved else ", but not saved")
        except asyncio.CancelledError:
            job.state = "stopped" if job.stopping else "failed"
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
        stored = no_favourite_words(stored)
        stored["facts"] = [{key: value for key, value in fact.items() if key != "ref"} for fact in stored["facts"]]
        # Of a press story only its number, publisher, source and link: never its headline, never its time.
        stored["press"] = [{key: entry.get(key) for key in STORED_PRESS} for entry in stored.get("press") or ()]
        written = self.folder.write(f"{today}.json", stored)
        earlier = self.folder.read_snapshot(today)
        written = self.folder.write(f"{today}.snapshot.json", merged(earlier, snapshot)) and written
        self.folder.prune(today)
        return written


def without(doc: dict, gone: set) -> dict:
    """The briefing without the facts `gone`: a theme that cited one loses its title (the model wrote it
    with that fact in view, so it may name it) and goes when it cites nothing else; a written sentence that
    cited one goes whole (its words may name it: it is removed, not replaced); a lead that cited one goes. A
    press story no theme lists any more goes too."""
    facts = [fact for fact in doc.get("facts") or () if isinstance(fact, dict) and fact.get("id") not in gone]
    if not gone:
        return {**doc, "facts": facts}
    kinds = {fact.get("id"): fact.get("kind") for fact in facts}
    themes = []
    for theme in doc.get("themes") or ():
        if not isinstance(theme, dict):
            continue
        sentences = theme.get("sentences") or []
        if sentences:
            left = [one for one in sentences if isinstance(one, dict) and not set(one.get("facts") or ()) & gone]
            if not left:
                continue
            cited = []
            for one in left:
                cited += [id_ for id_ in one.get("facts") or () if id_ not in cited]
            if len(left) != len(sentences) or cited != list(theme.get("facts") or ()):
                theme = {**theme, "title": None, "kind": kinds.get(cited[0], theme.get("kind"))}
            themes.append({**theme, "facts": cited, "sentences": left})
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
    listed = {n for theme in themes for n in theme.get("press") or ()}
    found = {**doc, "facts": facts, "themes": themes, "lead": lead}
    if "press" in doc:
        found["press"] = [entry for entry in doc.get("press") or ()
                          if isinstance(entry, dict) and entry.get("n") in listed]
    if "replaced" in doc:
        found["replaced"] = replaced_in(themes, lead)
    return found


def replaced_in(themes: list, lead) -> int:
    """How many of the model's sentences are shown as their facts instead: the themes' and the opening line."""
    count = sum(1 for theme in themes for one in theme.get("sentences") or ()
                if isinstance(one, dict) and one.get("replaced") is True)
    return count + (1 if isinstance(lead, dict) and lead.get("replaced") is True else 0)


def no_favourite_words(doc: dict) -> dict:
    """The briefing as it may be written: no title, sentence or opening line that speaks of the user's favourites
    ("your", "favourite"). The checker refuses those unless a favourite's fact is cited, and such facts are taken
    out before this (without); this is the backstop. A title goes (a plain heading shows), a sentence is shown as
    its facts, marked; the opening line likewise in written mode, and goes in the order view."""
    def says(text) -> bool:
        return isinstance(text, str) and FAVOURITE_WORDS.search(text) is not None

    themes, changed = [], False
    for theme in doc.get("themes") or ():
        if not isinstance(theme, dict):
            continue
        if says(theme.get("title")):
            theme, changed = {**theme, "title": None}, True
        sentences = []
        for one in theme.get("sentences") or ():
            if isinstance(one, dict) and says(one.get("text")):
                one, changed = {**one, "text": None, "replaced": True, "why": "favourite-word"}, True
            sentences.append(one)
        themes.append({**theme, "sentences": sentences} if "sentences" in theme else theme)
    lead = doc.get("lead")
    if isinstance(lead, dict) and says(lead.get("text")):
        changed = True
        lead = {**lead, "text": None, "replaced": True, "why": "favourite-word"} if doc.get("mode") == "written" \
            and "replaced" in lead else None
    if not changed:
        return doc
    found = {**doc, "themes": themes, "lead": lead}
    if "replaced" in doc:
        found["replaced"] = replaced_in(themes, lead)
    return found


def upgraded(doc: dict) -> dict:
    """A briefing of any version in today's shape (a file of part 1 has no mode, no sentences, no press, no
    places). Files are never rewritten: this is done each time one is read."""
    found = dict(doc)
    found["mode"] = found.get("mode") if found.get("mode") in MODES else "facts"
    found["by"] = found.get("by") if found.get("by") in BY else "button"
    replaced = found.get("replaced")
    found["replaced"] = replaced if isinstance(replaced, int) and not isinstance(replaced, bool) and replaced >= 0 else 0
    left_out = found.get("left_out")
    found["left_out"] = left_out if isinstance(left_out, int) and not isinstance(left_out, bool) and left_out >= 0 \
        else 0
    found["press"] = [entry for entry in found.get("press") or () if isinstance(entry, dict)] \
        if isinstance(found.get("press"), list) else []
    found["themes"] = [{**theme, "sentences": theme.get("sentences") if isinstance(theme.get("sentences"), list) else [],
                        "press": theme.get("press") if isinstance(theme.get("press"), list) else []}
                       for theme in found.get("themes") or () if isinstance(theme, dict)] \
        if isinstance(found.get("themes"), list) else []
    found["facts"] = [{**fact, "place": fact.get("place") if isinstance(fact.get("place"), dict) else None}
                      for fact in found.get("facts") or () if isinstance(fact, dict)] \
        if isinstance(found.get("facts"), list) else []
    return found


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
