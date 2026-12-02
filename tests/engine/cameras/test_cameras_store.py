"""The camera store: cache, refresh, failures, and finding cameras.

No network: the sources here are made up and hand over lists from memory.
"""

import asyncio
import json

import pytest

from engine.cameras.base import Busy, CameraSource, SourceError
from engine.cameras.model import make_camera
from engine.cameras.store import FIRST_RETRY, CameraStore


def cam(source, their_id, lat, lon, **more):
    values = dict(kind="road", mode="image", url=f"https://img.{source}.example.org/{their_id}.jpg")
    values.update(more)
    return make_camera(source, their_id, f"Camera {their_id}", lat, lon, **values)


class Made(CameraSource):
    """A made-up source: gives the cameras it was handed, or fails on request."""

    def __init__(self, source_id="aa", cameras=None, default_on=True, list_max_age=3600.0):
        self.id, self.label, self.credit = source_id, f"Test {source_id}", f"Credit {source_id}"
        self.link, self.licence = f"https://{source_id}.example.org", "CC BY 4.0"
        self.hosts = (f"api.{source_id}.example.org", f"img.{source_id}.example.org")
        self.media_hosts = (f"img.{source_id}.example.org",)
        self.default_on = default_on
        self.list_max_age = list_max_age
        self.cameras = cameras if cameras is not None else [cam(source_id, "1", 60.0, 25.0)]
        self.fail = None
        self.fetches = 0
        self.sessions = []

    async def fetch(self, session):
        self.fetches += 1
        self.sessions.append(session)
        if self.fail:
            raise self.fail
        return list(self.cameras)


class Clock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def folder(tmp_path):
    return tmp_path / "home" / "cameras"


async def started(folder, sources, clock, **switches) -> CameraStore:
    store = CameraStore(folder, sources, clock=clock, **switches)
    await store.start()
    await store.first_round()
    return store


def state(store, source_id="aa"):
    return next(entry for entry in store.status() if entry["id"] == source_id)


# ------------------------------------------------------- start, cache, refresh


async def test_nothing_happens_before_start(folder, clock):
    source = Made()
    store = CameraStore(folder, [source], clock=clock)
    assert store.query((-180, -90, 180, 90)) == [] and store.get("c:aa:1") is None
    assert state(store)["state"] == "off" and state(store)["count"] == 0
    await asyncio.sleep(0.05)
    assert source.fetches == 0 and not folder.exists()


async def test_start_returns_at_once_even_when_a_source_hangs(folder, clock):
    class Hanging(Made):
        async def fetch(self, session):
            self.fetches += 1
            await asyncio.sleep(3600)

    slow, quick = Hanging("slow"), Made("quick")
    store = CameraStore(folder, [slow, quick], clock=clock)
    async with asyncio.timeout(1.0):
        await store.start()
    for _ in range(100):
        if store.count():
            break
        await asyncio.sleep(0.01)
    assert store.get("c:quick:1") is not None            # the quick source is not held up by the slow one
    assert state(store, "slow")["state"] == "connecting"
    async with asyncio.timeout(1.0):
        await store.stop()                                # and stopping does not wait for it either
    assert state(store, "slow")["state"] == "off"


async def test_a_fetched_list_is_cached_and_not_fetched_again_while_fresh(folder, clock):
    source = Made()
    store = await started(folder, [source], clock)
    assert source.fetches == 1 and store.count() == 1
    saved = json.loads((folder / "aa.json").read_text(encoding="utf-8"))
    assert saved["v"] == 1 and saved["source"] == "aa" and saved["fetched"] == clock.now
    assert saved["cameras"] == [source.cameras[0].to_dict()]
    assert not list(folder.glob("*.tmp"))
    assert state(store) == {
        "id": "aa", "label": "Test aa", "kind": "cameras", "state": "live", "detail": "", "error": "",
        "count": 1, "age": 0, "credit": "Credit aa", "link": "https://aa.example.org",
        "credit_detail": "Test aa: Credit aa (CC BY 4.0)", "licence": "CC BY 4.0",
        "default_on": True, "enabled": True}

    # Layer off and on again: no new request.
    await store.stop()
    assert store.query((-180, -90, 180, 90)) == []
    await store.start()
    await store.first_round()
    assert source.fetches == 1 and store.count() == 1
    await store.stop()

    # The program started again within the hour: the list comes from the file.
    again = Made()
    clock.now += 1800
    store = await started(folder, [again], clock)
    assert again.fetches == 0 and store.get("c:aa:1") == source.cameras[0]
    assert state(store)["age"] == 1800
    await store.stop()


async def test_a_list_older_than_its_max_age_is_fetched_again(folder, clock):
    source = Made(list_max_age=3600.0)
    store = await started(folder, [source], clock)
    clock.now += 3599
    await store.refresh()
    assert source.fetches == 1
    clock.now += 2
    source.cameras = [cam("aa", "1", 60.0, 25.0), cam("aa", "2", 61.0, 26.0)]
    await store.refresh()
    assert source.fetches == 2 and store.count() == 2 and state(store)["age"] == 0
    await store.stop()

    # And after a restart with an old file: the old list shows at once, the new one replaces it.
    clock.now += 7200
    newer = Made(cameras=[cam("aa", "3", 62.0, 27.0)])
    store = await started(folder, [newer], clock)
    assert newer.fetches == 1 and [camera.id for camera in store.query((-180, -90, 180, 90))] == ["c:aa:3"]
    await store.stop()


async def test_the_store_wakes_by_itself_when_a_list_falls_due(folder, clock):
    source = Made(list_max_age=3600.0)
    store = await started(folder, [source], clock)
    clock.now += 3601
    store.set_switches()                     # any nudge; in real life the loop's own timer does this
    for _ in range(100):
        if source.fetches == 2:
            break
        await asyncio.sleep(0.01)
    assert source.fetches == 2
    await store.stop()


# ------------------------------------------------------------------ failures


async def test_a_failing_source_keeps_its_old_list_and_backs_off(folder, clock):
    source = Made(list_max_age=3600.0)
    other = Made("bb")
    store = await started(folder, [source, other], clock)
    clock.now += 3601
    source.fail = SourceError("the service answered HTTP 500")
    await store.refresh()
    entry = state(store)
    assert (entry["state"], entry["count"], entry["error"]) == ("stale", 1, "the service answered HTTP 500")
    assert entry["detail"] == "Test aa: the service answered HTTP 500; showing the saved list, trying again in 5 min"
    assert store.get("c:aa:1") is not None                 # the old list is still on the map
    assert state(store, "bb")["state"] == "live"           # and the other source is untouched
    assert source.fetches == 2

    # No new attempt before the wait is over; the wait doubles with each failure.
    clock.now += FIRST_RETRY - 1
    await store.refresh()
    assert source.fetches == 2
    clock.now += 2
    await store.refresh()
    assert source.fetches == 3
    clock.now += FIRST_RETRY + 1
    await store.refresh()
    assert source.fetches == 3                             # the second wait is twice as long
    clock.now += FIRST_RETRY
    await store.refresh()
    assert source.fetches == 4

    # It comes back.
    source.fail = None
    clock.now += 4 * FIRST_RETRY + 1
    await store.refresh()
    assert source.fetches == 5 and state(store)["state"] == "live" and state(store)["error"] == ""
    await store.stop()


async def test_a_source_that_never_worked_shows_an_error_and_no_cameras(folder, clock):
    source = Made()
    source.fail = RuntimeError("boom")                     # any error, not only the expected kind
    store = await started(folder, [source], clock)
    entry = state(store)
    assert (entry["state"], entry["count"], entry["error"], entry["age"]) == ("error", 0, "boom", None)
    assert "no cameras yet" in entry["detail"]
    assert not (folder / "aa.json").exists()
    await store.stop()


async def test_an_empty_list_is_a_failure_not_a_wipe(folder, clock):
    source = Made(list_max_age=3600.0)
    store = await started(folder, [source], clock)
    clock.now += 3601
    source.cameras = []
    await store.refresh()
    assert state(store)["state"] == "stale" and state(store)["error"] == "the list came back empty"
    assert store.count() == 1
    assert len(json.loads((folder / "aa.json").read_text(encoding="utf-8"))["cameras"]) == 1
    await store.stop()


async def test_told_to_slow_down_waits_as_long_as_asked(folder, clock):
    source = Made()
    source.fail = Busy(retry_after=7200.0)
    store = await started(folder, [source], clock)
    clock.now += 7199
    await store.refresh()
    assert source.fetches == 1
    clock.now += 2
    await store.refresh()
    assert source.fetches == 2
    await store.stop()


@pytest.mark.parametrize("content", [
    "", "not json", "[]", '{"v": 99, "source": "aa", "fetched": 1, "cameras": []}',
    '{"v": 1, "source": "bb", "fetched": 1, "cameras": []}', '{"v": 1, "source": "aa", "fetched": "x", "cameras": 5}',
])
async def test_a_broken_cache_file_is_ignored(folder, clock, content):
    folder.mkdir(parents=True)
    (folder / "aa.json").write_text(content, encoding="utf-8")
    source = Made()
    store = await started(folder, [source], clock)
    assert source.fetches == 1 and store.count() == 1
    await store.stop()


async def test_a_cache_file_cannot_smuggle_in_other_hosts_or_a_future_date(folder, clock):
    folder.mkdir(parents=True)
    good = cam("aa", "1", 60.0, 25.0).to_dict()
    bad = [{**good, "id": "c:aa:2", "url": "https://tracker.example.net/2.jpg"},
           {**good, "id": "c:aa:3", "url": "http://192.168.1.4/3.jpg"},
           {**good, "id": "c:zz:4", "source": "zz"}]
    source = Made()
    source.fail = SourceError("offline")
    (folder / "aa.json").write_text(json.dumps(
        {"v": 1, "source": "aa", "fetched": clock.now - 10, "cameras": [good] + bad}), encoding="utf-8")
    store = await started(folder, [source], clock)
    assert [camera.id for camera in store.query((-180, -90, 180, 90))] == ["c:aa:1"]
    await store.stop()

    (folder / "aa.json").write_text(json.dumps(
        {"v": 1, "source": "aa", "fetched": clock.now + 10 ** 9, "cameras": [good]}), encoding="utf-8")
    store = await started(folder, [Made()], clock)
    assert state(store)["age"] == 0                         # the file was not believed: fetched afresh
    await store.stop()


# ------------------------------------------------------------------ switches


async def test_opt_in_sources_stay_off_until_switched_on(folder, clock):
    default, opt_in = Made("aa"), Made("es-dgt", default_on=False)
    store = await started(folder, [default, opt_in], clock)
    assert opt_in.fetches == 0 and not (folder / "es-dgt.json").exists()
    assert state(store, "es-dgt")["state"] == "off" and state(store, "es-dgt")["enabled"] is False
    assert store.get("c:es-dgt:1") is None

    store.set_switches(switched_on=["es-dgt"])
    for _ in range(100):
        if store.get("c:es-dgt:1"):
            break
        await asyncio.sleep(0.01)
    assert opt_in.fetches == 1 and state(store, "es-dgt")["state"] == "live"

    # A default source can be switched off; its cameras leave at once.
    store.set_switches(switched_on=["es-dgt"], switched_off=["aa"])
    assert store.get("c:aa:1") is None and state(store, "aa")["state"] == "off"
    assert store.get("c:es-dgt:1") is not None
    await store.stop()

    # The choice can also be given from the start.
    store = await started(folder, [Made("aa"), Made("es-dgt", default_on=False)], clock,
                          switched_on=["es-dgt"], switched_off=["aa"])
    assert sorted(camera.id for camera in store.query((-180, -90, 180, 90))) == ["c:es-dgt:1"]
    await store.stop()


async def test_hosts_for_the_page_and_the_change_callback(folder, clock):
    store = CameraStore(folder, [Made("aa"), Made("bb", default_on=False)], clock=clock)
    assert store.media_hosts() == ["img.aa.example.org", "img.bb.example.org"]
    assert store.media_hosts(enabled_only=True) == ["img.aa.example.org"]
    calls = []
    store.on_change = lambda: calls.append(store.status()[0]["state"])
    await store.start()
    await store.first_round()
    assert calls and calls[-1] == "live"
    await store.stop()
    with pytest.raises(ValueError):
        CameraStore(folder, [Made("aa"), Made("aa")])


# ------------------------------------------------------------------- finding


@pytest.fixture
async def world(folder, clock):
    """A store with cameras in Helsinki, on both sides of the 180 degree line, and at the edges."""
    cameras = [
        cam("aa", "hel-1", 60.170, 24.940), cam("aa", "hel-2", 60.190, 24.960), cam("aa", "hel-3", 60.300, 25.000),
        cam("aa", "turku", 60.450, 22.270),
        cam("aa", "fiji-east", -16.80, 179.90), cam("aa", "fiji-west", -16.90, -179.95),
        cam("aa", "edge", 10.0, 180.0), cam("aa", "edge-w", 10.0, -180.0),
        cam("aa", "pole", 89.9, 100.0), cam("aa", "south", -45.0, -70.0),
    ]
    store = await started(folder, [Made(cameras=cameras)], clock)
    yield store
    await store.stop()


def ids(cameras):
    return sorted(camera.id[5:] for camera in cameras)


async def test_query_by_box(world):
    assert ids(world.query((24.0, 60.0, 26.0, 61.0))) == ["hel-1", "hel-2", "hel-3"]
    assert ids(world.query((24.95, 60.18, 24.97, 60.20))) == ["hel-2"]
    assert ids(world.query((24.94, 60.17, 24.94, 60.17))) == ["hel-1"]       # the edges count
    assert world.query((0.0, 0.0, 1.0, 1.0)) == []
    assert len(world.query((-180, -90, 180, 90))) == 10
    assert len(world.query((-540.0, -85.0, 540.0, 85.0))) == 9               # a map zoomed out past one world
    assert world.query((26.0, 61.0, 24.0, 60.0)) == []                       # south above north: nothing
    for nonsense in (None, (1, 2, 3), ("a", "b", "c", "d"), (float("nan"), 0, 1, 1)):
        assert world.query(nonsense) == []


async def test_query_across_the_180_degree_line(world):
    assert ids(world.query((179.0, -18.0, -179.0, -16.0))) == ["fiji-east", "fiji-west"]     # west > east
    assert ids(world.query((179.0, -18.0, 181.0, -16.0))) == ["fiji-east", "fiji-west"]      # as MapLibre may say it
    assert ids(world.query((-181.0, -18.0, -179.0, -16.0))) == ["fiji-east", "fiji-west"]
    assert ids(world.query((170.0, -20.0, 179.95, 20.0))) == ["fiji-east"]
    assert ids(world.query((179.5, 9.0, -179.5, 11.0))) == ["edge", "edge-w"]
    assert ids(world.query((100.0, -60.0, -60.0, 0.0))) == ["fiji-east", "fiji-west", "south"]


async def test_the_limit_keeps_the_same_cameras_every_time(folder, clock):
    many = [cam("aa", n, 60.0 + (n % 40) * 0.01, 24.0 + (n // 40) * 0.01) for n in range(1200)]
    store = await started(folder, [Made(cameras=many)], clock)
    box = (23.0, 59.0, 26.0, 62.0)
    assert len(store.query(box)) == 500                      # the default limit
    first = store.query(box, limit=50)
    assert len(first) == 50 and first == store.query(box, limit=50)
    assert set(first) <= set(store.query(box, limit=200))    # a bigger limit only adds
    # A smaller box inside keeps the cameras it shares with the big one: no flicker on panning.
    inner = (24.0, 60.0, 24.15, 60.4)
    shown_before = {c for c in first if 24.0 <= c.lon <= 24.15}
    assert shown_before <= set(store.query(inner, limit=500))
    assert store.query(box, limit=0) == []
    await store.stop()


async def test_near(world):
    found = world.near(60.170, 24.940, km=5)
    assert [(camera.id, km) for camera, km in found] == [("c:aa:hel-1", 0.0), ("c:aa:hel-2", 2.48)]
    assert [camera.id[5:] for camera, _km in world.near(60.170, 24.940, km=200)] == ["hel-1", "hel-2", "hel-3", "turku"]
    assert [camera.id[5:] for camera, _km in world.near(60.170, 24.940, km=200, limit=2)] == ["hel-1", "hel-2"]
    assert world.near(0.0, 0.0, km=50) == []
    # Across the 180 degree line, and round the pole.
    assert [camera.id[5:] for camera, _km in world.near(-16.85, 179.99, km=30)] == ["fiji-west", "fiji-east"]
    assert [camera.id[5:] for camera, _km in world.near(89.95, -80.0, km=30)] == ["pole"]
    assert world.near(95.0, 0.0, km=10) == [] and world.near(60.0, 25.0, km=0) == []


async def test_get_and_describe(world):
    camera = world.get("c:aa:turku")
    assert (camera.name, camera.lat, camera.lon) == ("Camera turku", 60.45, 22.27)
    assert world.get("c:aa:nowhere") is None and world.get("s:123456789") is None
    assert world.describe("c:aa:turku") == {
        **camera.to_dict(), "source_label": "Test aa", "credit": "Credit aa",
        "credit_link": "https://aa.example.org", "licence": "CC BY 4.0",
        "list_fetched": 1800000000.0}
    assert world.describe("c:aa:nowhere") is None


async def test_the_store_makes_one_session_without_cookies_and_closes_it(folder, clock):
    source = Made()
    store = await started(folder, [source], clock)
    (session,) = source.sessions
    assert not session.closed and len(session.cookie_jar) == 0
    await store.stop()
    assert session.closed
