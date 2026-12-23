"""Area summaries written when the app opens (docs/ARCHITECTURE.md, "Watched areas (part 2)"): each area with new
items once per start, one after another, only on mains power, never while the World briefing, a summary or a TL;DR
has the local AI, never spending an area's try while the local AI is not ready, and a Stop ends it.

A stand-in summaries service: no model, no file. No test depends on the real power state.
"""

import asyncio

import pytest

from engine.briefing import AreaOpenRun, SummaryBusy
from engine.briefing.areaopen import START_DELAY_S

A, B, C = "a:00000000000a", "a:00000000000b", "a:00000000000c"


class Job:
    def __init__(self, area, state):
        self.area = area
        self.state = "running"
        self.task = asyncio.get_running_loop().create_task(self._end(state))

    async def _end(self, state):
        await asyncio.sleep(0.01)
        self.state = state


class Summaries:
    def __init__(self):
        self.enabled = True
        self.started = []
        self.job = None
        self.ends = "done"
        self.refuse = False

    @property
    def running(self):
        return self.job is not None and self.job.state == "running"

    def start(self, area_id, by="button"):
        if self.refuse:
            raise SummaryBusy("briefing")
        assert by == "open"
        self.started.append(area_id)
        self.job = Job(area_id, self.ends)
        return self.job


def run_of(*, new=(A, B), areas=(A, B, C), power=True, setting=True, news=True, briefing=False, ai=False,
           ready=True, settling=False, start_delay=0.0):
    summaries = Summaries()
    state = {"new": set(new), "areas": list(areas), "power": power, "setting": setting, "news": news,
             "briefing": briefing, "ai": ai, "ready": ready, "settling": settling, "asked_ready": 0}

    async def has_new(area_id):
        return area_id in state["new"]

    async def ai_ready():
        state["asked_ready"] += 1
        return state["ready"]

    run = AreaOpenRun(summaries, setting=lambda: state["setting"], news_on=lambda: state["news"],
                      areas=lambda: list(state["areas"]), has_new=has_new,
                      briefing_running=lambda: state["briefing"], ai_busy=lambda: state["ai"], ai_ready=ai_ready,
                      settling=lambda: state["settling"], power=lambda: state["power"], start_delay=start_delay,
                      retry_s=0.02, done_nap=0.02, settle_most=0.3)
    return run, summaries, state


async def until_outcome(run, *codes, seconds=3.0):
    async with asyncio.timeout(seconds):
        while run.outcome not in codes:
            await asyncio.sleep(0.005)


async def test_each_area_with_new_items_once_per_start():
    run, summaries, state = run_of()
    run.start()
    await until_outcome(run, "done")
    assert summaries.started == [A, B] and run.tried == {A, B}
    # More news later this start: a new area is done, those done already are not again.
    state["new"] = {A, B, C}
    run.poke()
    await asyncio.sleep(0.2)
    assert summaries.started == [A, B, C]
    await run.stop()
    # A new start (a new run) does them again.
    again = AreaOpenRun(summaries, setting=lambda: True, news_on=lambda: True, areas=lambda: [A, B],
                        has_new=run._has_new, briefing_running=lambda: False, ai_busy=lambda: False,
                        power=lambda: True, start_delay=0, retry_s=0.02, done_nap=0.02)
    again.start()
    await until_outcome(again, "done")
    assert summaries.started == [A, B, C, A, B]
    await again.stop()


async def test_a_failed_summary_is_not_tried_again_this_start():
    run, summaries, state = run_of(new=(A,))
    summaries.ends = "failed"
    run.start()
    await until_outcome(run, "done")
    await asyncio.sleep(0.1)
    assert summaries.started == [A]
    await run.stop()


@pytest.mark.parametrize("power, outcome", [(False, "battery"), (None, "power-unknown")])
async def test_skips_on_battery_and_on_unknown_power(power, outcome):
    run, summaries, state = run_of(power=power)
    run.start()
    await until_outcome(run, outcome)
    await asyncio.sleep(0.05)
    assert summaries.started == [] and run.tried == set() and not run.running


async def test_waits_while_the_briefing_a_summary_or_a_tldr_is_busy():
    for busy in ("briefing", "ai"):
        run, summaries, state = run_of(**{busy: True})
        run.start()
        await until_outcome(run, "busy")
        await asyncio.sleep(0.1)
        assert summaries.started == [] and run.tried == set()
        state[busy] = False
        await until_outcome(run, "done")
        assert summaries.started == [A, B]
        await run.stop()
    run, summaries, state = run_of()
    summaries.refuse = True                 # the briefing began between the look and the start
    run.start()
    await until_outcome(run, "busy")
    assert run.tried == set()
    summaries.refuse = False
    await until_outcome(run, "done")
    assert summaries.started == [A, B]
    await run.stop()


async def test_never_spends_a_try_while_the_local_ai_is_not_ready():
    run, summaries, state = run_of(ready=False)
    run.start()
    await until_outcome(run, "ai-absent")
    await asyncio.sleep(0.1)
    assert summaries.started == [] and run.tried == set() and state["asked_ready"] >= 2
    state["ready"] = True
    await until_outcome(run, "done")
    assert summaries.started == [A, B]
    await run.stop()


async def test_off_and_news_off_start_nothing_until_turned_on():
    run, summaries, state = run_of(setting=False)
    run.start()
    await until_outcome(run, "off")
    state["setting"], state["news"] = True, False
    run.poke()
    await until_outcome(run, "news-off")
    assert summaries.started == []
    state["news"] = True
    run.poke()
    await until_outcome(run, "done")
    assert summaries.started == [A, B]
    await run.stop()


async def test_waits_while_the_feeds_settle_but_not_for_ever():
    run, summaries, state = run_of(settling=True)
    run.start()
    await until_outcome(run, "settling")
    assert summaries.started == []
    await until_outcome(run, "done", seconds=3.0)          # settle_most passed: it goes on
    assert summaries.started == [A, B]
    await run.stop()


async def test_a_stop_by_the_user_ends_the_run_for_this_start():
    run, summaries, state = run_of()
    summaries.ends = "stopped"
    run.start()
    await until_outcome(run, "stopped")
    await asyncio.sleep(0.1)
    assert summaries.started == [A] and not run.running


async def test_waits_for_the_start_delay():
    run, summaries, state = run_of(start_delay=0.3)
    run.start()
    await asyncio.sleep(0.15)
    assert summaries.started == [] and run.outcome is None
    await until_outcome(run, "done")
    assert summaries.started == [A, B]
    await run.stop()
    assert START_DELAY_S == 180.0


async def test_disabled_ends_at_once():
    run, summaries, state = run_of()
    summaries.enabled = False
    run.start()
    await until_outcome(run, "disabled")
    await asyncio.sleep(0.05)
    assert not run.running and summaries.started == []
