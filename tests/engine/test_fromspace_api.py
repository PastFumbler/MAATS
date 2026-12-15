"""The From satellites layers' routes, message, settings and status entries (docs/ARCHITECTURE.md, "From
satellites"), with the fake source and the none source. Nothing leaves this PC.
"""

import asyncio

import pytest

import engine.app
from conftest import layers, next_message, open_ws
from engine import config
from engine.fromspace import MadeUpSpace, NoSpace, SpaceFeeds, make_fromspace
from engine.fromspace.gridtiles import EMPTY_PNG
from engine.fromspace.store import NOT_AVAILABLE

SPACE_KEYS = ("clouds_on", "fires_on", "ash_on", "aurora_on", "aurora_radio")


async def until(check, seconds=10.0):
    async with asyncio.timeout(seconds):
        while True:
            made = await check()
            if made:
                return made
            await asyncio.sleep(0.03)


async def space_of(client) -> dict:
    return await (await client.get("/api/space")).json()


def entries(state) -> list[dict]:
    return [source for source in state["sources"] if source["kind"] == "fromspace"]


# ----------------------------------------------------------------- A13 routes and message

async def test_the_space_answer_has_four_parts_all_off_at_start(start):
    client = await start(source="fake")
    space = await space_of(client)
    assert set(space) == {"rev", "clouds", "fires", "ash", "aurora"}
    assert all(space[layer] == {"on": False} for layer in ("clouds", "fires", "ash", "aurora"))
    state = await (await client.get("/api/state")).json()
    assert list(state["layers"])[-4:] == ["clouds", "fires", "ash", "aurora"] and state["layers"] == layers()
    assert entries(state) == []
    assert all(state["settings"][key] is False for key in SPACE_KEYS)
    assert (await (await client.post("/api/test/space", json={})).json())["fetches"] == {
        "clouds": 0, "fires": 0, "ash": 0, "aurora": 0, "radio": 0}


async def test_clouds_on_sends_the_space_message_and_the_tile_route_serves_pictures(start):
    client = await start(source="fake")
    ws = await open_ws(client)
    assert await (await client.post("/api/layers", json={"clouds": True})).json() == layers(clouds=True)
    message = await next_message(ws, "space")
    async with asyncio.timeout(10):
        while not message["clouds"].get("tiles"):
            message = await next_message(ws, "space", timeout=10)
    clouds = message["clouds"]
    assert clouds["maxzoom"] == 5
    assert [part["id"] for part in clouds["parts"]] == ["goes-west", "goes-east", "himawari", "gmgsi"]
    strip = clouds["parts"][3]
    assert strip["words"] == "Europe, Africa and the Indian Ocean" and strip["hourly"] is True and strip["older"] is None
    assert strip["time"] % 3600 == 0
    assert clouds["missing"] == [] and clouds["gap"] is None and clouds["trouble"] == ""
    assert message["aurora"] == {"on": False} and message["fires"] == {"on": False}
    space = await space_of(client)
    assert space["clouds"]["tiles"] == clouds["tiles"]
    stamp = clouds["tiles"].split("/")[3]
    answer = await client.get(f"/space/clouds/{stamp}/2/0/1.png")
    body = await answer.read()
    assert answer.status == 200 and answer.content_type == "image/png" and body != EMPTY_PNG
    assert answer.headers["Cache-Control"] == "private, max-age=86400"
    answer = await client.get(f"/space/clouds/{stamp}/3/2/0.png")          # beyond 79 N
    assert answer.status == 200 and answer.content_type == "image/png" and await answer.read() == EMPTY_PNG
    answer = await client.get(f"/space/clouds/{stamp}/3/4/3.png")          # Africa: the hourly strip
    body = await answer.read()
    assert answer.status == 200 and answer.content_type == "image/png" and body != EMPTY_PNG
    assert answer.headers["Cache-Control"] == "private, max-age=86400"
    for wrong in (f"/space/clouds/{stamp}/6/0/0.png", f"/space/clouds/{stamp}/7/0/0.png",
                  f"/space/clouds/{stamp}/2/4/0.png", f"/space/clouds/{stamp}/2/0/1.jpg",
                  f"/space/clouds/{stamp}/2/0/1.png?x=1", f"/space/clouds/{stamp}/-1/0/0.png",
                  "/space/clouds/202001010000-202001010000-202001010000-202001010000/2/0/1.png",   # not known
                  "/space/clouds/202001010000-202001010000-202001010000/2/0/1.png",      # the old form
                  "/space/clouds/abc/2/0/1.png", f"/space/other/{stamp}/2/0/1.png",
                  f"/space/fires/{stamp}/2/0/1.png"):
        assert (await client.get(wrong)).status == 404, wrong
    # A window that connects while a layer is on gets the message at once.
    later = await open_ws(client)
    assert (await next_message(later, "space"))["clouds"]["tiles"] == clouds["tiles"]
    # Off: the message says so, and the tiles route answers the see-through tile, never kept.
    await client.post("/api/layers", json={"clouds": False})
    async with asyncio.timeout(10):
        while (await next_message(ws, "space"))["clouds"] != {"on": False}:
            pass                                       # (one sent before the switch may come first)
    answer = await client.get(f"/space/clouds/{stamp}/2/0/1.png")
    assert answer.status == 200 and await answer.read() == EMPTY_PNG and answer.headers["Cache-Control"] == "no-store"
    client.session.cookie_jar.clear()
    assert (await client.get(f"/space/clouds/{stamp}/2/0/1.png")).status == 401
    assert (await client.get("/api/space")).status == 401
    await ws.close()
    await later.close()


async def test_the_status_entries_are_listed_only_while_on_in_minutes(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"clouds": True, "aurora": True})
    await until(lambda: _both_live(client))
    state = await (await client.get("/api/state")).json()
    found = {entry["id"]: entry for entry in entries(state)}
    assert set(found) == {"fake-gibs", "fake-swpc"}
    clouds = found["fake-gibs"]
    assert clouds["label"] == "Test clouds" and clouds["credit"] == "Made-up clouds" and clouds["link"] == ""
    assert clouds["count"] == 4 and clouds["age"] % 60 == 0 and found["fake-swpc"]["count"] == 1
    await client.post("/api/layers", json={"clouds": False, "aurora": False})
    assert entries(await (await client.get("/api/state")).json()) == []
    real = SpaceFeeds(net=_Nothing())
    real.clouds.on = True
    entry = real.status()[0]
    assert entry["id"] == "nasa-gibs" and entry["credit"] == "Clouds: NASA GIBS; NOAA/NESDIS GMGSI"
    assert entry["label"] == "NASA GIBS and NOAA GMGSI clouds" and entry["state"] == "connecting"
    detail = entry["credit_detail"]
    assert "Global Imagery Browse Services" in detail and "Global Mosaic of Geostationary Satellite Imagery" in detail
    assert "Meteosat data from EUMETSAT" in detail and "registry.opendata.aws/noaa-gmgsi" in detail
    assert "not NOAA's original data, and NOAA does not endorse this app." in detail


async def _both_live(client):
    state = await (await client.get("/api/state")).json()
    return [entry["state"] for entry in entries(state)] == ["live", "live"]


class _Nothing:
    async def close(self):
        return None


async def test_two_changes_within_five_seconds_are_one_message(start, monkeypatch):
    monkeypatch.setattr(engine.app, "SPACE_PUSH_SECONDS", 0.4)
    client = await start(source="fake")
    ws = await open_ws(client)
    await client.post("/api/layers", json={"aurora": True})
    await until(lambda: _aurora_drawn(client))
    await asyncio.sleep(0.6)
    while True:                                        # what was on its way already
        try:
            await next_message(ws, "space", timeout=0.3)
        except TimeoutError:
            break
    client.engine.space.aurora.changed()
    client.engine.space.aurora.changed()
    first = await next_message(ws, "space", timeout=2)
    assert first["aurora"]["on"]
    with pytest.raises(TimeoutError):
        await next_message(ws, "space", timeout=0.8)
    await ws.close()


async def _aurora_drawn(client):
    return (await space_of(client))["aurora"].get("tiles")


async def test_the_space_settings_are_true_or_false_only(start):
    for key in SPACE_KEYS:
        assert config._problem(key, True) is None and config._problem(key, False) is None
        assert config._problem(key, "yes") is not None and config._problem(key, 1) is not None
    client = await start(source="fake")
    assert (await client.put("/api/settings", json={"aurora_radio": "yes"})).status == 400
    answer = await client.put("/api/settings", json={"clouds_on": True, "aurora_radio": True})
    assert answer.status == 200
    state = await (await client.get("/api/state")).json()
    assert state["settings"]["clouds_on"] is True and state["settings"]["aurora_radio"] is True
    assert client.engine.space.radio_wanted is True


async def test_the_radio_option_follows_the_setting_and_needs_the_aurora_on(start):
    client = await start(source="fake")
    await client.put("/api/settings", json={"aurora_radio": True})
    space = client.engine.space
    assert not space.radio.on
    await client.post("/api/layers", json={"aurora": True})
    assert space.radio.on
    radio = await until(lambda: _radio_drawn(client))
    stamp = radio["tiles"].split("/")[3]
    answer = await client.get(f"/space/radio/{stamp}/1/1/0.png")
    assert answer.status == 200 and answer.headers["Cache-Control"] == "private, max-age=86400"
    assert (await client.get(f"/space/radio/{stamp}/5/0/0.png")).status == 404           # zoom 4 at most
    await client.put("/api/settings", json={"aurora_radio": False})
    assert not space.radio.on and (await space_of(client))["aurora"]["radio"] == {"on": False}
    await client.post("/api/layers", json={"aurora": False})


async def _radio_drawn(client):
    radio = (await space_of(client))["aurora"].get("radio") or {}
    return radio if radio.get("tiles") else None


# ----------------------------------------------------------------- A14 fake and none

async def test_nothing_is_fetched_while_every_layer_is_off(start):
    client = await start(source="fake")
    await asyncio.sleep(0.3)
    answer = await (await client.post("/api/test/space", json={})).json()
    assert answer == {"mode": "normal", "fetches": {"clouds": 0, "fires": 0, "ash": 0, "aurora": 0, "radio": 0}}
    assert list(client.engine.space.net.requests) == []
    assert (await client.post("/api/test/space", json={"mode": "loud"})).status == 400
    assert (await client.post("/api/test/space", json={"mode": "normal", "x": 1})).status == 400


async def test_the_fake_modes_trouble_empty_and_busy(start):
    client = await start(source="fake")
    await client.post("/api/layers", json={"clouds": True, "aurora": True})
    first = await until(lambda: _clouds_drawn(client))
    # trouble: every feed says so, with when it tries again.
    answer = await (await client.post("/api/test/space", json={"mode": "trouble"})).json()
    assert answer["mode"] == "trouble"
    space = await until(lambda: _troubled(client))
    assert space["clouds"]["trouble"] == "The service did not answer." and space["clouds"]["retry_at"]
    state = await (await client.get("/api/state")).json()
    assert {entry["state"] for entry in entries(state)} == {"stale"}
    assert all(entry["detail"] == "The service did not answer. Trying again in 2 min." for entry in entries(state))
    # empty: no GOES-West picture and no aurora worth drawing.
    await client.post("/api/test/space", json={"mode": "empty"})
    space = await until(lambda: _emptied(client, first))
    assert [part["id"] for part in space["clouds"]["parts"]] == ["goes-east", "himawari", "gmgsi"]
    stamp = space["clouds"]["tiles"].split("/")[3]
    assert stamp.startswith("000000000000-")
    aurora = space["aurora"]["tiles"].split("/")[3]
    assert await (await client.get(f"/space/aurora/{aurora}/1/0/0.png")).read() == EMPTY_PNG
    # busy: every tile route answers 503, never kept.
    answer = await (await client.post("/api/test/space", json={"mode": "busy"})).json()
    assert answer["mode"] == "busy" and answer["fetches"]["clouds"] >= 3
    busy = await client.get(f"/space/clouds/{stamp}/2/0/1.png")
    assert busy.status == 503 and busy.headers["Cache-Control"] == "no-store"
    assert (await client.get(f"/space/aurora/{aurora}/1/0/0.png")).status == 503
    await client.post("/api/layers", json={"clouds": False, "aurora": False})


async def _clouds_drawn(client):
    space = await space_of(client)
    return space if space["clouds"].get("tiles") and space["aurora"].get("tiles") else None


async def _troubled(client):
    space = await space_of(client)
    return space if space["clouds"].get("trouble") and space["aurora"].get("trouble") else None


async def _emptied(client, first):
    space = await space_of(client)
    clouds, aurora = space["clouds"], space["aurora"]
    done = (clouds.get("missing") == ["goes-west"] and not clouds["trouble"] and not aurora["trouble"]
            and aurora.get("tiles") and aurora["tiles"] != first["aurora"]["tiles"])
    return space if done else None


async def test_the_none_source_drives_nothing_and_has_no_test_route(start):
    client = await start(source="none")
    await client.post("/api/layers", json={"clouds": True, "fires": True, "ash": True, "aurora": True})
    space = await space_of(client)
    for layer in ("clouds", "fires", "ash", "aurora"):
        assert space[layer] == {"on": False, "trouble": NOT_AVAILABLE}
    assert entries(await (await client.get("/api/state")).json()) == []
    assert (await client.get("/space/clouds/202612101130-202612101130-202612101130-202612101100/0/0/0.png")).status == 404
    assert (await client.post("/api/test/space", json={})).status in (404, 405)
    assert isinstance(make_fromspace("none"), NoSpace) and isinstance(make_fromspace("fake"), MadeUpSpace)
    assert type(make_fromspace("live")) is SpaceFeeds
    for made in (make_fromspace("none"), make_fromspace("live")):
        await made.close()
