"""Asking the local model, the steps shared by the World briefing and the area summaries (docs/ARCHITECTURE.md,
"World briefing (part 1)", "(part 2)" and "Watched areas (part 2)").

    ask = Ask(SYSTEM_WRITTEN, prompt_written(facts, now), SCHEMA_WRITTEN, OPTIONS_WRITTEN, check_written, True)
    found = await ask_model(job, facts, ask, ollama=lambda: client, setting=service._setting,
                            monotonic=time.monotonic, deadline=job.t0 + JOB_SECONDS)
    # {"why", "model", "chosen", "models", "checked"}

In order: no facts, the local AI switched off, no client, no address on this PC, Ollama not answering, the model
(choose_for_briefing: never one that runs online), then the request (the TL;DR's one client, its one-at-a-time
lock) and the checker. Each way out is a code in "why"; the job's step says where it stands. Nothing here logs:
the caller logs codes only.
"""

from dataclasses import dataclass
from typing import Callable

from ..news.tldr.ollama import AiBusy, AiFailed, AiSlow
from .check import choose_for_briefing
from .prompt import AI_SECONDS, KEEP_ALIVE

MODELS_MOST = 20


@dataclass(frozen=True)
class Ask:
    system: str
    prompt: str
    schema: dict
    options: dict
    check: Callable                 # (raw, facts) -> check.Written (written) or check.Checked (the order)
    written: bool                   # True: the answer is sentences (Written); False: a choice and order (Checked)
    busy_with: str = "briefing"     # what the client says it is busy with meanwhile: "briefing" | "area"


async def ask_model(job, facts, ask: Ask, *, ollama, setting, monotonic, deadline: float) -> dict:
    """What the model made of the facts: {"why", "model", "chosen", "models", "checked"}."""
    found = {"why": None, "model": None, "chosen": None, "models": [], "checked": None}
    if not facts:
        found["why"] = "no-facts"
        return found
    if not setting("tldr_ai", True):
        found["why"] = "ai-off"
        return found
    job.step = "asking"
    client = ollama() if ollama is not None else None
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
    chosen = setting("tldr_model", "")
    name, problem = choose_for_briefing(models, client.cloud, chosen)
    if name is None:
        found["why"] = problem
        found["chosen"] = chosen or None
        if problem in ("no-model", "model-missing"):
            found["models"] = [model["name"] for model in models][:MODELS_MOST]
        return found
    found["model"] = job.model = name
    job.step = "writing"
    seconds = min(AI_SECONDS, deadline - monotonic())
    try:
        raw = await client.write_json(name, ask.system, ask.prompt, ask.schema, options=ask.options,
                                      keep_alive=KEEP_ALIVE, seconds=seconds, busy_with=ask.busy_with)
    except AiBusy:
        found["why"] = "ai-busy"
        return found
    except AiSlow:
        found["why"] = "ai-slow"
        return found
    except AiFailed:
        found["why"] = "ai-failed"
        return found
    job.step = "checking"
    checked = ask.check(raw, facts)
    found["checked"] = checked
    if ask.written:
        if not checked.usable:
            found["why"] = "discarded"
        elif not checked.written:
            found["why"] = "written-discarded"
        return found
    if not checked.usable:
        found["why"] = "discarded"
    elif checked.lead is None:
        found["why"] = "lead-replaced"
    return found


async def ai_ready(ollama, setting) -> bool:
    """Would a request be made now: the local AI switched on, Ollama answering on this PC with a model the app may
    use. Asks only Ollama's version and its list of models (the on-open run, before it spends an area's one try)."""
    if not setting("tldr_ai", True):
        return False
    client = ollama() if ollama is not None else None
    if client is None or client.address()[0] is None or not await client.running():
        return False
    state, models = await client.models(fresh=True)
    if state != "running":
        return False
    name, _problem = choose_for_briefing(models, client.cloud, setting("tldr_model", ""))
    return name is not None
