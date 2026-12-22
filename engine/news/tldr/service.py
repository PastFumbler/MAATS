"""TldrService: the TL;DR jobs, their states and the memory cache.

    tldr = TldrService(news, settings, "live")
    tldr.offer(item)            "held" | "page" | None: the field `tldr` of GET /api/news/<id>
    tldr.start(item_id)         POST /api/news/<id>/tldr: an ANSWER; a job runs when needed
    tldr.state(item_id)         GET  /api/news/<id>/tldr: an ANSWER; never starts anything
    tldr.cancel(item_id)        POST /api/news/<id>/tldr/cancel (the item's view closed)
    await tldr.models_answer()  GET /api/tldr/models (asked only while the Settings News tab is shown)

A job: the text (held, or the notice's page read once, page.py), then the
local AI's summary (ollama.py) when "Use a local AI" is on and it answers in
time, else the opening sentences (extract.py). One deadline per job
(JOB_SECONDS), every wait included.

The cache lives in memory only (CACHE_MAX items, the oldest used dropped
first) and is tied to what it was made from: when an item's text, link or
source changes, its entry is dropped. NOTHING of a page or a TL;DR is ever
written to disk, to a log, to the settings, to the news store or to any
message; the only place it is sent is the local Ollama. Logs name the item
and a code, never words of the text.
"""

import asyncio
import hashlib
import logging
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from . import ollama as ollama_module
from .allow import Allowance, allowance as allowance_of, publishers
from .extract import opening_lines
from .ollama import AiBusy, AiFailed, AiSlow, OllamaClient, choose
from .page import PageReader, PageRefused

log = logging.getLogger(__name__)

MIN_HELD = 200                  # characters of held text for a TL;DR made from it
EXTRACT_HELD_MIN = 700          # ... for an EXTRACT of it (a shorter one is shown just below the block)
CACHE_MAX = 200                 # items in the memory cache
RETRY_AFTER = 600.0             # a page that could not be reached is tried again after this; an "ai-slow" result is reused this long
                                # (an "ai-busy" one, made while the World briefing had the AI, only AI_RETRY)
AI_RETRY = 60.0                 # a result made without the AI for another reason is reused this long
JOB_SECONDS = 70.0              # one deadline per job, every wait included
PAGE_PHASE_SECONDS = 30.0       # the page must be read by then
FINISHED_MOST = 200             # failed answers remembered for the window's next look

REMEMBERED = ("robots", "robots-unreadable", "moved", "not-allowed", "too-big", "not-a-page", "too-little",
              "unreachable")


class Gone(Exception):
    """The item is not held (or the News layer is off): 404."""


class NotOffered(Exception):
    """No TL;DR for this item now: 409 with `code` "off" or "not-allowed"."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass
class Result:
    kind: str | None                # "ai" | "extract" | None ("nothing to add")
    text: str | None
    model: str | None
    reason: str | None
    made_at: float
    ai_on: bool


@dataclass
class Entry:
    fingerprint: tuple
    from_: str
    page_text: str | None = None
    results: dict = field(default_factory=dict)    # (ai_on, model choice) -> Result
    failed: str | None = None
    failed_at: float | None = None


@dataclass
class Job:
    fingerprint: tuple
    from_: str
    allowance: Allowance
    key: tuple
    started: float
    step: str
    step_at: float
    task: asyncio.Task | None = None


class TldrService:
    def __init__(self, news, settings, source_choice: str = "none", transport=None, made_up: bool = False,
                 allow_http: bool = False, clock=time.monotonic, allowances: dict | None = None,
                 reader: PageReader | None = None, ollama: OllamaClient | None = None,
                 page_gap: float | None = None):
        self.news = news
        self.settings = settings
        self.enabled = source_choice != "none"
        self.made_up = made_up
        self.allow_http = allow_http
        self._clock = clock
        self._allowances = allowances           # the tests' own entries (in place of allow.py's)
        # --source none: nothing at all (no page reader, no Ollama client: nobody is ever asked).
        self.reader = None
        self.ollama = None
        if self.enabled:
            self.reader = reader or PageReader(transport, allow_http=allow_http, clock=clock, gap=page_gap)
            self.ollama = ollama or OllamaClient(fixed_only=made_up, clock=clock)
        self._cache: OrderedDict[str, Entry] = OrderedDict()
        self._jobs: dict[str, Job] = {}
        self._finished: OrderedDict[str, dict] = OrderedDict()     # failed answers, no text in them

    # ------------------------------------------------------------ settings

    def _setting(self, name: str, default):
        values = self.settings if isinstance(self.settings, dict) else getattr(self.settings, "values", None)
        value = values.get(name, default) if isinstance(values, dict) else default
        return value if isinstance(value, type(default)) else default

    def _key(self) -> tuple:
        ai_on = self._setting("tldr_ai", True)
        return (ai_on, self._setting("tldr_model", "") if ai_on else "")

    def allowance_for(self, source_id: str) -> Allowance | None:
        if self._allowances is not None:
            return self._allowances.get(source_id)
        return allowance_of(source_id, self.made_up)

    # ------------------------------------------------------------ offer

    def _page_link(self, item, allowance: Allowance) -> str | None:
        link = self.news.link_of(item.id)
        if not link:
            return None
        try:
            parts = urlsplit(link)
            host = (parts.hostname or "").lower()
            port = parts.port
        except ValueError:
            return None
        schemes = ("https", "http") if self.allow_http else ("https",)
        if not self.allow_http and port not in (None, 443):
            return None             # the page reader would refuse it: no block that only fails
        return link if parts.scheme in schemes and host in allowance.hosts else None

    def offer(self, item) -> str | None:
        """"held", "page" or None. Depends on the item and the settings only (never on Ollama)."""
        if item is None or not self.enabled or not self._setting("tldr_on", True):
            return None
        allowance = self.allowance_for(item.source_id)
        if allowance is None:
            return None
        text = item.text or ""
        if allowance.held and len(text) >= MIN_HELD:
            if self._setting("tldr_ai", True) or len(text) >= EXTRACT_HELD_MIN:
                return "held"
            return None                 # an extract would only repeat the text shown below it
        if allowance.hosts and self._page_link(item, allowance):
            return "page"
        return None

    def fingerprint(self, item) -> tuple:
        text = (item.text or "").encode("utf-8", "replace")
        return (item.source_id, self.news.link_of(item.id) or "", hashlib.sha256(text).hexdigest())

    # ------------------------------------------------------------ answers

    @staticmethod
    def _answer(item_id: str, state: str, mode: str, allowance: Allowance, *, step=None, since=None,
                result: Result | None = None, reason=None) -> dict:
        return {"id": item_id, "state": state, "step": step, "since": since,
                "kind": result.kind if result else None, "from": mode,
                "text": result.text if result else None,
                "model": result.model if result and result.kind == "ai" else None,
                "publisher": allowance.publisher, "credit": allowance.credit,
                "reason": result.reason if result else reason}

    def _working(self, item_id: str, job: Job) -> dict:
        since = max(0, min(600, int(self._clock() - job.step_at)))
        return self._answer(item_id, "working", job.from_, job.allowance, step=job.step, since=since)

    def _reusable(self, entry: Entry, key: tuple, now: float) -> Result | None:
        result = entry.results.get(key)
        if result is None:
            return None
        if result.kind == "ai" or not result.ai_on:
            return result
        keep = RETRY_AFTER if result.reason == "ai-slow" else AI_RETRY
        return result if now - result.made_at < keep else None

    # ------------------------------------------------------------ the first step of start() and state()

    def _current(self, item_id: str):
        item = self.news.item(item_id)
        if item is None:
            self._drop(item_id)
            raise Gone()
        mode = self.offer(item)
        if mode is None:
            self._drop(item_id)
            raise NotOffered("not-allowed" if self._setting("tldr_on", True) else "off")
        allowance = self.allowance_for(item.source_id)
        mark = self.fingerprint(item)
        entry = self._cache.get(item_id)
        job = self._jobs.get(item_id)
        if (entry is not None and (entry.fingerprint != mark or entry.from_ != mode)) or \
                (job is not None and (job.fingerprint != mark or job.from_ != mode)):
            self._drop(item_id)
        return item, mode, allowance, mark

    def _drop(self, item_id: str) -> None:
        self._cache.pop(item_id, None)
        self._finished.pop(item_id, None)
        job = self._jobs.pop(item_id, None)
        if job is not None and job.task is not None and not job.task.done():
            job.task.cancel()

    # ------------------------------------------------------------ outside

    def start(self, item_id: str) -> dict:
        item, mode, allowance, mark = self._current(item_id)
        now = self._clock()
        key = self._key()
        entry = self._cache.get(item_id)
        if entry is not None:
            result = self._reusable(entry, key, now)
            if result is not None:
                self._cache.move_to_end(item_id)
                return self._answer(item_id, "done", mode, allowance, result=result)
        job = self._jobs.get(item_id)
        if job is not None and job.task is not None and not job.task.done():
            return self._working(item_id, job)
        if mode == "page" and entry is not None and entry.page_text is None and entry.failed in REMEMBERED:
            if entry.failed != "unreachable" or now - (entry.failed_at or 0.0) < RETRY_AFTER:
                return self._finish(item_id, self._answer(item_id, "failed", mode, allowance,
                                                          reason=entry.failed))
        self._finished.pop(item_id, None)
        if entry is None:
            entry = Entry(mark, mode)
            self._cache[item_id] = entry
        self._cache.move_to_end(item_id)
        self._trim()
        step = "reading" if mode == "page" and entry.page_text is None else "writing"
        job = Job(mark, mode, allowance, key, now, step, now)
        self._jobs[item_id] = job
        job.task = asyncio.get_running_loop().create_task(self._work(item_id, item, job))
        job.task.add_done_callback(_reap)
        return self._working(item_id, job)

    def state(self, item_id: str) -> dict:
        _item, mode, allowance, _mark = self._current(item_id)
        job = self._jobs.get(item_id)
        if job is not None and job.task is not None and not job.task.done():
            return self._working(item_id, job)
        entry = self._cache.get(item_id)
        if entry is not None:
            result = self._reusable(entry, self._key(), self._clock())
            if result is not None:
                return self._answer(item_id, "done", mode, allowance, result=result)
        finished = self._finished.get(item_id)
        if finished is not None:
            return dict(finished)
        return self._answer(item_id, "none", mode, allowance)

    def cancel(self, item_id) -> None:
        """The item's view closed: its job stops. A page already read stays in the cache."""
        if not isinstance(item_id, str):
            return
        job = self._jobs.pop(item_id, None)
        if job is not None and job.task is not None and not job.task.done():
            job.task.cancel()
        self._finished.pop(item_id, None)
        entry = self._cache.get(item_id)
        if entry is not None and entry.page_text is None and not entry.results and entry.failed is None:
            del self._cache[item_id]

    def cancel_all(self) -> None:
        for item_id in list(self._jobs):
            self.cancel(item_id)

    def forget(self) -> None:
        """Everything of every TL;DR out of memory (and the kept list of models)."""
        self.cancel_all()
        self._cache.clear()
        self._finished.clear()
        if self.ollama is not None:
            self.ollama.forget()

    def set_test_ollama(self, address: str | None) -> None:
        """--source fake only (POST /api/test/tldr): the fake Ollama of a test, or none."""
        if self.ollama is not None:
            self.ollama.test_address = address

    async def close(self) -> None:
        jobs = [job.task for job in self._jobs.values() if job.task is not None]
        self.forget()
        for task in jobs:
            task.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        if self.reader is not None:
            await self.reader.close()
        if self.ollama is not None:
            await self.ollama.close()

    async def models_answer(self) -> dict:
        """What Settings shows: Ollama's state, the model Automatic would use, the installed models (asked
        fresh each time) and the publishers whose notices may get a TL;DR."""
        sources = publishers(self.made_up) if self.enabled else []
        answer = {"ollama": "absent", "automatic": None, "models": [], "sources": sources}
        if self.ollama is None:
            return answer
        base, problem = self.ollama.address()
        if base is None:
            answer["ollama"] = "elsewhere" if problem == "ollama-elsewhere" else "absent"
            return answer
        state, models = await self.ollama.models(fresh=True)
        answer["ollama"] = state
        if state == "running":
            answer["models"] = models
            answer["automatic"] = choose(models, "")[0]
        return answer

    # ------------------------------------------------------------ inside

    def _trim(self) -> None:
        """The oldest used entries out, past CACHE_MAX (never one whose job is running)."""
        if len(self._cache) <= CACHE_MAX:
            return
        for item_id in list(self._cache):
            if len(self._cache) <= CACHE_MAX:
                break
            job = self._jobs.get(item_id)
            if job is not None and job.task is not None and not job.task.done():
                continue
            del self._cache[item_id]

    def _finish(self, item_id: str, answer: dict) -> dict:
        self._finished[item_id] = answer
        self._finished.move_to_end(item_id)
        while len(self._finished) > FINISHED_MOST:
            self._finished.popitem(last=False)
        return dict(answer)

    def _entry(self, item_id: str, job: Job) -> Entry:
        entry = self._cache.get(item_id)
        if entry is None or entry.fingerprint != job.fingerprint:
            entry = Entry(job.fingerprint, job.from_)
            self._cache[item_id] = entry
            self._trim()
        return entry

    async def _ai(self, choice: str) -> tuple[str | None, str | None]:
        """(model, None) or (None, problem)."""
        base, problem = self.ollama.address()
        if base is None:
            return None, problem
        state, models = await self.ollama.models()
        if state != "running":
            return None, "ollama-elsewhere" if state == "elsewhere" else "ollama-absent"
        return choose(models, choice)

    async def _work(self, item_id: str, item, job: Job) -> None:
        allowance, mode = job.allowance, job.from_
        deadline = job.started + JOB_SECONDS
        try:
            if mode == "held":
                text = item.text or ""
            else:
                entry = self._entry(item_id, job)
                if entry.page_text is not None:
                    text = entry.page_text
                else:
                    link = self._page_link(item, allowance)
                    try:
                        page = await self.reader.read(link, allowance, item.title,
                                                      deadline=job.started + PAGE_PHASE_SECONDS)
                    except PageRefused as refused:
                        if refused.remember:
                            entry.failed, entry.failed_at = refused.code, self._clock()
                        log.info("TL;DR for %s: %s", item_id, refused.code)
                        self._end(item_id, job, self._answer(item_id, "failed", mode, allowance,
                                                             reason=refused.code))
                        return
                    entry = self._entry(item_id, job)
                    entry.page_text, entry.failed, entry.failed_at = page.text, None, None
                    text = page.text
            ai_on, choice = job.key
            result = None
            reason = None
            if ai_on:
                job.step, job.step_at = "writing", self._clock()
                name, reason = await self._ai(choice)
                if name is not None:
                    seconds = min(ollama_module.AI_SECONDS, deadline - self._clock())
                    try:
                        summary = await self.ollama.summarise(name, text, allowance.publisher, item.title, seconds)
                        result = Result("ai", summary, name, None, self._clock(), True)
                    except AiSlow:
                        reason = "ai-slow"
                    except AiBusy:
                        reason = "ai-busy"         # the World briefing has the AI: kept AI_RETRY only
                    except AiFailed:
                        reason = "ai-failed"
            if result is None:
                if mode == "held" and len(text) < EXTRACT_HELD_MIN:
                    result = Result(None, None, None, reason, self._clock(), ai_on)
                else:
                    lines = opening_lines(text)
                    if not lines:
                        log.info("TL;DR for %s: %s", item_id, "too-little")
                        self._end(item_id, job, self._answer(item_id, "failed", mode, allowance,
                                                             reason="too-little"))
                        return
                    result = Result("extract", lines, None, reason, self._clock(), ai_on)
            entry = self._entry(item_id, job)
            entry.results[job.key] = result
            log.info("TL;DR for %s: %s", item_id, result.kind or "nothing to add")
            self._end(item_id, job, None)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            # The type only: a message could hold words of the page.
            log.warning("TL;DR for %s failed: %s", item_id, type(error).__name__)
            self._end(item_id, job, self._answer(item_id, "failed", mode, allowance, reason="failed"))

    def _end(self, item_id: str, job: Job, failed: dict | None) -> None:
        if self._jobs.get(item_id) is job:
            del self._jobs[item_id]
            if failed is not None:
                self._finish(item_id, failed)


def _reap(task: asyncio.Task) -> None:
    """Read a finished job's error, so asyncio never logs it with its message."""
    if not task.cancelled():
        task.exception()


def make_tldr(news, settings, choice: str) -> TldrService:
    """The TL;DR of the --source flag: fake (made-up pages, Ollama only through the test route), live,
    or none (nothing ever)."""
    if choice == "fake":
        from .fake import FakeWeb
        return TldrService(news, settings, "fake", transport=FakeWeb(), made_up=True)
    if choice == "live":
        return TldrService(news, settings, "live")
    return TldrService(news, settings, "none")
