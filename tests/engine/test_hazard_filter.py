"""Hazard filters (docs/ARCHITECTURE.md, "Hazard filters"): the setting
`hazard_filter`, checked by `hazard_filter_problem` in engine/protocol.py and
by PUT /api/settings, kept in settings.json, a bad value there ignored at the
start; and the engine itself filters nothing with it. No network; every hazard
is made up.
"""

import asyncio
import json

from engine.config import Settings
from engine.hazards.base import KINDS
from engine.protocol import DEFAULT_SETTINGS, hazard_filter_problem


async def wait_for(happened, seconds=5.0):
    for _ in range(int(seconds / 0.05)):
        if happened():
            return
        await asyncio.sleep(0.05)
    assert happened()


def test_the_check():
    assert DEFAULT_SETTINGS["hazard_filter"] == {}
    for good in ({}, {"kinds_off": []}, {"min_severity": 1}, {"min_severity": 3},
                 {"kinds_off": ["ice", "wildfire"], "min_severity": 2}, {"kinds_off": list(KINDS)},
                 {"kinds_off": ["tornado"]}):
        assert hazard_filter_problem(good) is None, good
    for bad in (None, [], "ice", 2, {"kinds": ["ice"]}, {"kinds_off": "ice"}, {"kinds_off": ["iceberg"]},
                {"kinds_off": ["Ice"]}, {"kinds_off": [1]}, {"kinds_off": [None]}, {"kinds_off": ["ice", "ice"]},
                {"kinds_off": [*KINDS, "ice"]}, {"min_severity": 0}, {"min_severity": 4}, {"min_severity": 2.0},
                {"min_severity": "2"}, {"min_severity": True}, {"min_severity": None},
                {"kinds_off": [], "min_severity": 1, "max_severity": 3}):
        problem = hazard_filter_problem(bad)
        assert problem and problem.startswith("hazard_filter"), bad


async def test_saved_kept_and_a_bad_one_means_no_filter(start, home):
    client = await start(source="fake")
    assert (await (await client.get("/api/state")).json())["settings"]["hazard_filter"] == {}
    chosen = {"kinds_off": ["ice", "wildfire"], "min_severity": 2}
    answer = await client.put("/api/settings", json={"hazard_filter": chosen})
    assert answer.status == 200 and (await answer.json())["hazard_filter"] == chosen
    for bad in ({"kinds_off": ["meteor"]}, {"kinds_off": ["ice", "ice"]}, {"min_severity": 5}, {"min_severity": True},
                {"kinds_off": "ice"}, {"colour": "red"}, [], None):
        answer = await client.put("/api/settings", json={"hazard_filter": bad})
        assert answer.status == 400, bad
        assert "hazard_filter" in (await answer.json())["error"], bad
    # Nothing was changed by the refusals; the file holds it.
    assert (await (await client.get("/api/state")).json())["settings"]["hazard_filter"] == chosen
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["hazard_filter"] == chosen
    # A PUT replaces it whole: nothing inside is merged.
    answer = await client.put("/api/settings", json={"hazard_filter": {"min_severity": 3}})
    assert (await answer.json())["hazard_filter"] == {"min_severity": 3}
    again = await start(source="fake")                # read back from settings.json
    assert (await (await again.get("/api/state")).json())["settings"]["hazard_filter"] == {"min_severity": 3}
    # The engine filters nothing with it: every made-up hazard is listed and sent.
    await again.post("/api/layers", json={"hazards": True})
    await wait_for(lambda: len(again.engine.hazards.hazards()) == 23)      # 16 hazards, 7 outbreak symbols
    listed = await (await again.get("/api/hazards")).json()
    assert len(listed["hazards"]) == 23
    assert {hazard["kind"] for hazard in listed["hazards"]} == set(KINDS)
    # A hand-edited value that fails is ignored at the start (no filter); the other settings stay.
    stored = json.loads((home / "settings.json").read_text(encoding="utf-8"))
    for broken in ({"kinds_off": ["sandstorm"]}, {"min_severity": 9}, "all", {"kinds_off": ["ice", "ice"]}):
        (home / "settings.json").write_text(json.dumps({**stored, "map_style": "terrain", "hazard_filter": broken}),
                                            encoding="utf-8")
        values = Settings(home / "settings.json").values
        assert values["hazard_filter"] == {} and values["map_style"] == "terrain", broken
