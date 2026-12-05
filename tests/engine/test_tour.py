"""The first-open tour's engine side (docs/ARCHITECTURE.md, "The first-open tour"):
the setting `tour_seen`, the state's `tour_auto`, and the tour's link."""

import json

import pytest

from conftest import TOKEN
from engine.app import Engine
from engine.config import Settings
from engine.protocol import DEFAULT_SETTINGS


async def state(client) -> dict:
    reply = await client.get("/api/state")
    assert reply.status == 200
    return await reply.json()


def test_tour_seen_is_false_by_default():
    assert DEFAULT_SETTINGS["tour_seen"] is False


async def test_tour_seen_is_saved_and_kept(start, home):
    client = await start(source="none")
    assert (await state(client))["settings"]["tour_seen"] is False
    reply = await client.put("/api/settings", json={"tour_seen": True})
    assert reply.status == 200
    assert (await reply.json())["tour_seen"] is True
    assert (await state(client))["settings"]["tour_seen"] is True
    # Kept in settings.json, and read back at the next start.
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["tour_seen"] is True
    assert Settings(home / "settings.json").values["tour_seen"] is True
    # And back to false (nothing in the page does that, but the setting is a plain switch).
    assert (await client.put("/api/settings", json={"tour_seen": False})).status == 200
    assert Settings(home / "settings.json").values["tour_seen"] is False


@pytest.mark.parametrize("wrong", [1, 0, "true", None, [], {}])
async def test_tour_seen_takes_only_true_or_false(start, wrong):
    client = await start(source="none")
    reply = await client.put("/api/settings", json={"tour_seen": wrong})
    assert reply.status == 400
    assert "tour_seen must be true or false" in await reply.text()
    assert (await state(client))["settings"]["tour_seen"] is False


def test_a_hand_edited_tour_seen_that_is_not_a_bool_is_ignored(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"tour_seen": "yes", "units": "nautical"}), encoding="utf-8")
    values = Settings(path).values
    assert values["tour_seen"] is False and values["units"] == "nautical"
    # A settings.json from before the tour has no tour_seen: the tour shows once after the upgrade.
    path.write_text(json.dumps({"map_style": "dark"}), encoding="utf-8")
    assert Settings(path).values["tour_seen"] is False


@pytest.mark.parametrize(("source", "tour", "no_tour", "auto"), [
    ("live", False, False, True), ("none", False, False, True), ("fake", False, False, False),
    ("fake", True, False, True), ("live", True, False, True), ("none", True, False, True),
    ("live", False, True, False), ("none", False, True, False), ("fake", True, True, False),
])
async def test_tour_auto_follows_the_source_and_the_flag(aiohttp_client, dist, source, tour, no_tour, auto):
    engine = Engine(token=TOKEN, source=source, seed=1, dist=dist, tour=tour, no_tour=no_tour)
    client = await aiohttp_client(engine.build_app())
    await client.get(f"/?token={TOKEN}")
    assert (await state(client))["tour_auto"] is auto


async def test_the_tour_link_opens_only_its_fixed_address(start):
    client = await start(source="none")
    opened = []
    client.engine.open_in_browser = opened.append
    reply = await client.post("/api/open", json={"link": "openwaters-token-page"})
    assert reply.status == 204
    assert opened == ["https://openwaters.io/ais/token"]
    # The Windy button of the tour uses the Settings panel's own link.
    assert (await client.post("/api/open", json={"link": "windy-keys"})).status == 204
    assert opened[-1] == "https://api.windy.com/keys"
    for wrong in ("openwaters-token-page/", "https://openwaters.io/ais/token", "OPENWATERS-TOKEN-PAGE"):
        reply = await client.post("/api/open", json={"link": wrong})
        assert reply.status == 400, wrong
        assert "openwaters-token-page" in (await reply.json())["error"]
    assert len(opened) == 2
