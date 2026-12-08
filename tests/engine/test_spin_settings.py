"""Spin's engine side (docs/ARCHITECTURE.md, "Sky and spin"): the setting
`globe_spin`, the switch that lets the globe turn slowly by itself. Only the
page reads it; the engine keeps it."""

import json

import pytest

from engine.config import Settings
from engine.protocol import DEFAULT_SETTINGS


async def state(client) -> dict:
    reply = await client.get("/api/state")
    assert reply.status == 200
    return await reply.json()


def test_spin_settings_off_by_default():
    assert DEFAULT_SETTINGS["globe_spin"] is False


async def test_spin_settings_saved_and_kept(start, home):
    client = await start(source="none")
    assert (await state(client))["settings"]["globe_spin"] is False
    reply = await client.put("/api/settings", json={"globe_spin": True})
    assert reply.status == 200
    assert (await reply.json())["globe_spin"] is True
    assert (await state(client))["settings"]["globe_spin"] is True
    # Kept in settings.json and read back at the next start.
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["globe_spin"] is True
    assert Settings(home / "settings.json").values["globe_spin"] is True
    assert (await client.put("/api/settings", json={"globe_spin": False})).status == 200
    assert Settings(home / "settings.json").values["globe_spin"] is False


@pytest.mark.parametrize("wrong", ["true", 1, 0, None, [], {}])
async def test_spin_settings_only_true_or_false(start, wrong):
    client = await start(source="none")
    reply = await client.put("/api/settings", json={"globe_spin": wrong})
    assert reply.status == 400
    assert "globe_spin must be true or false" in await reply.text()
    assert (await state(client))["settings"]["globe_spin"] is False


def test_spin_settings_from_before_or_hand_edited_are_off(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"map_style": "dark", "projection": "globe"}), encoding="utf-8")
    assert Settings(path).values["globe_spin"] is False
    path.write_text(json.dumps({"globe_spin": "yes", "units": "nautical"}), encoding="utf-8")
    values = Settings(path).values
    assert values["globe_spin"] is False and values["units"] == "nautical"
