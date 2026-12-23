"""The live picture, settings, pack paths and the window shell, without a server."""

import inspect
import json
import time

import pytest

from engine.config import Settings, data_home
from engine.packs import resolve_inside
from engine.world import TAKEOVER_SECONDS, TRAIL_POINTS, World


def item(oid, lat=1.0, lon=2.0, ts=100.0):
    return [oid, 0, lat, lon, 10.0, 90.0, ts, 90.0, 1, "NAME", 100, None]


def test_drain_sends_each_change_once_and_only_the_latest():
    world = World()
    world.update("a", [item("s:1", ts=1.0), item("s:2", ts=1.0)])
    world.update("a", [item("s:1", lat=5.0, ts=2.0)])
    items, gone = world.drain()
    assert [i[0] for i in items] == ["s:1", "s:2"] and items[0][2] == 5.0 and gone == []
    assert world.drain() == ([], [])


def test_two_sources_reporting_the_same_object_do_not_undo_each_other():
    world = World()
    world.update("a", [item("s:1", lat=1.0, ts=100.0)])
    world.update("b", [item("s:1", lat=3.0, ts=160.0)])
    # The slower source's older report must not move the ship back.
    world.update("a", [item("s:1", lat=2.0, ts=130.0)])
    assert world.items["s:1"][2] == 3.0 and world.owner("s:1") == "b"
    assert world.count("a") == 0 and world.count("b") == 1

    # "a" has stopped hearing it; "b" still reports it, so it stays.
    world.drain()
    world.remove("a", ["s:1"])
    assert "s:1" in world.items and world.count("b") == 1 and world.drain() == ([], [])
    world.remove("b", ["s:1"])
    assert world.drain() == ([], ["s:1"]) and world.count("b") == 0


def test_a_report_stamped_ahead_of_the_clock_is_brought_back_to_now():
    world = World()
    before = time.time()
    world.update("a", [item("s:1", ts=before + 30)])
    assert before <= world.items["s:1"][6] <= time.time()


def test_remove_and_drop_source():
    world = World()
    world.update("a", [item("s:1"), item("s:2")])
    world.update("b", [item("p:1")])
    world.remove("a", ["s:1", "s:unknown"])
    items, gone = world.drain()
    assert gone == ["s:1"] and {i[0] for i in items} == {"s:2", "p:1"}
    assert world.count("a") == 1 and world.count("b") == 1

    world.drop_source("a")
    assert world.drain() == ([], ["s:2"])
    assert world.count("a") == 0 and world.age("a") is None
    assert world.owner("p:1") == "b" and world.age("b") is not None


def test_an_object_seen_by_a_second_source_changes_owner_only_when_clearly_newer():
    world = World()
    world.update("a", [item("s:1", lat=1.0, ts=100.0)])
    # The same broadcast heard by a second feed, or one a few seconds later:
    # the feed that has the ship keeps it, or it would change hands all the time.
    world.update("b", [item("s:1", lat=2.0, ts=100.0)])
    world.update("b", [item("s:1", lat=2.0, ts=100.0 + TAKEOVER_SECONDS - 1)])
    assert (world.count("a"), world.count("b"), world.owner("s:1")) == (1, 0, "a")
    assert world.items["s:1"][2] == 1.0
    # Its own next report is taken however little newer it is.
    world.update("a", [item("s:1", lat=1.5, ts=101.0)])
    assert world.items["s:1"][2] == 1.5
    # The first feed has gone quiet: now the second one's report counts.
    world.update("b", [item("s:1", lat=2.0, ts=101.0 + TAKEOVER_SECONDS)])
    assert (world.count("a"), world.count("b"), world.owner("s:1")) == (0, 1, "b")
    assert world.items["s:1"][2] == 2.0


def test_what_one_report_knows_is_not_lost_to_a_barer_one():
    world = World()
    world.update("a", [["s:1", 0, 1.0, 2.0, 10.0, 90.0, 100.0, 90.0, 2, "KNOWN NAME", 180, None]])
    world.update("b", [["s:1", 0, 1.1, 2.0, 10.0, 90.0, 200.0, 90.0, 0, None, None, None]])
    assert world.owner("s:1") == "b"
    assert world.items["s:1"][8:11] == [2, "KNOWN NAME", 180] and world.items["s:1"][2] == 1.1
    # What the newer report does say wins.
    world.update("b", [["s:1", 0, 1.2, 2.0, 10.0, 90.0, 210.0, 90.0, 1, "NEW NAME", 190, None]])
    assert world.items["s:1"][8:11] == [1, "NEW NAME", 190]
    # A ship ITEM of 12 positions is filled out with the four facts "not known"
    # (docs/ARCHITECTURE.md, "Ship filters"); so is a plane's, with its own four
    # ("Plane filters"), each null.
    assert world.items["s:1"][12:] == [None, 0, None, None]
    world.update("b", [["p:1", 1, 1.0, 2.0, 400.0, 90.0, 210.0, 90.0, 1, "PLANE", 30, 9000]])
    assert world.items["p:1"][12:] == [None, None, None, None, None]    # and its shape ("Plane shapes")


def test_trail_is_thinned_capped_and_can_be_seeded():
    world = World()
    world.update("a", [item("s:1", lat=0.0, ts=1000.0)])
    world.update("a", [item("s:1", lat=0.1, ts=1010.0)])   # too soon after the last point
    world.update("a", [item("s:1", lat=0.0, ts=1100.0)])   # has not moved from the last point
    world.update("a", [item("s:1", lat=0.2, ts=1100.0)])
    assert world.trail("s:1") == [[0.0, 2.0, 1000.0], [0.2, 2.0, 1100.0]]

    world.seed_trail("s:1", [(-0.1, 2.0, 900.0), (-0.2, 2.0, 800.0), (9.0, 9.0, 1050.0)])
    assert [p[2] for p in world.trail("s:1")] == [800.0, 900.0, 1000.0, 1100.0]
    world.seed_trail("s:unknown", [(0.0, 0.0, 1.0)])
    assert world.trail("s:unknown") == []

    for n in range(TRAIL_POINTS + 50):
        world.update("a", [item("s:1", lat=1.0 + n / 1000, ts=2000.0 + n * 60)])
    trail = world.trail("s:1")
    assert len(trail) == TRAIL_POINTS and trail[-1][2] == 2000.0 + (TRAIL_POINTS + 49) * 60


def test_data_folder_comes_from_maats_home(home):
    assert data_home() == home


def test_settings_survive_a_damaged_file(home):
    path = home / "settings.json"
    path.write_text("{ this is not json", encoding="utf-8")
    assert Settings(path).values["map_style"] == "ops"
    path.write_text(json.dumps({"map_style": "terrain", "units": "furlongs", "extra": 1}),
                    encoding="utf-8")
    settings = Settings(path)
    assert settings.values == {"map_style": "terrain", "chart": "none", "units": "metric",
                               "cameras_on": [], "cameras_off": [], "news_off": ["eia", "gdacs"], "news_on": [],
                               "news_alerts": True, "ship_filter": {}, "plane_filter": {}, "news_topics_off": [],
                               "terrain_contours": True, "terrain_tints": True, "terrain_seabed": True,
                               "seabed_contours": True, "plates": False, "wxmap_opacity": 60, "check_updates": True,
                               "tour_seen": False, "projection": "mercator",
                               "daynight": False, "globe_spin": False, "countries": False, "hazards_on": False,
                               "hazards_off": [], "hazards_opt_in": [],
                               "hazard_filter": {}, "outbreak_sort": "newest",
                               "ports_on": False, "airports_on": False, "youtube_note_ok": False,
                               "advisories_on": False, "advisory_view": {},
                               "advisories_tint_on": False, "advisories_tint_off": [],
                               "tldr_on": True, "tldr_ai": True, "tldr_model": "",
                               "briefing_mode": "written", "briefing_daily": "",
                               "clouds_on": False, "fires_on": False, "ash_on": False,
                               "aurora_on": False, "aurora_radio": False, "map_server_on": True,
                               "map_cache_mb": 2048, "areas_on_map": True,
                               "area_summaries_on_open": False, "busy_on_map": True}
    with pytest.raises(ValueError):
        settings.merge({"map_style": "satellite", "extra": 1})
    assert settings.values["map_style"] == "terrain"


@pytest.mark.parametrize("old", ["dark", "light", "neon", "bogus"])
def test_a_look_taken_out_loads_as_operations_and_the_next_save_writes_it(home, old):
    # The Dark, Light and Neon looks were taken out in 0.3.26: a saved one opens as Operations, every other
    # setting kept, and the file is not written until the next save.
    path = home / "settings.json"
    text = json.dumps({"map_style": old, "units": "nautical", "daynight": True})
    path.write_text(text, encoding="utf-8")
    settings = Settings(path)
    assert (settings.values["map_style"], settings.values["units"], settings.values["daynight"]) == \
        ("ops", "nautical", True)
    assert path.read_text(encoding="utf-8") == text
    settings.merge({"plates": True})
    assert json.loads(path.read_text(encoding="utf-8"))["map_style"] == "ops"
    with pytest.raises(ValueError):
        settings.merge({"map_style": old})
    for look in ("ops", "satellite", "terrain", "seabed"):
        settings.merge({"map_style": look})
        assert Settings(path).values["map_style"] == look
    with pytest.raises(ValueError):
        settings.merge({"map_style": "satellite "})


def test_a_hand_added_token_is_kept_but_never_handed_out(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"units": "nautical", "openwaters_token": "made-up-token"}),
                    encoding="utf-8")
    settings = Settings(path)
    assert "openwaters_token" not in settings.values          # so it never reaches the page
    with pytest.raises(ValueError):
        settings.merge({"openwaters_token": "other"})         # and the page cannot set it
    settings.merge({"map_style": "terrain"})
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert stored["openwaters_token"] == "made-up-token" and stored["map_style"] == "terrain"
    assert Settings(path).private("openwaters_token") == "made-up-token"


def test_resolve_inside_keeps_to_its_folder(tmp_path):
    root = tmp_path / "packs"
    (root / "assets").mkdir(parents=True)
    (root / "assets" / "a.json").write_text("{}")
    (tmp_path / "settings.json").write_text("secret")
    assert resolve_inside(root, "assets/a.json") == (root / "assets" / "a.json").resolve()
    for bad in ("../settings.json", "..\\settings.json", "assets/../../settings.json",
                "assets\\..\\..\\settings.json", "", "assets", "assets/", "/assets/a.json",
                str(tmp_path / "settings.json"), "C:settings.json", "assets/a.json::$DATA",
                "assets/./a.json", "missing.json", "NUL", "assets/NUL"):
        assert resolve_inside(root, bad) is None, bad
    assert resolve_inside(tmp_path / "no-such-folder", "a.json") is None


def test_window_shell_uses_options_this_pywebview_has():
    """The window itself is not opened in tests; this checks that what shell.py
    passes to pywebview exists in the pinned version."""
    import webview
    from engine import shell

    assert "REMOTE_DEBUGGING_PORT" in webview.settings
    assert webview.settings["REMOTE_DEBUGGING_PORT"] is None  # off unless asked for
    inspect.signature(webview.create_window).bind(
        shell.WINDOW_TITLE, "http://127.0.0.1:1/", width=1600, height=900,
        min_size=(1000, 600), background_color=shell.BACKGROUND)
    inspect.signature(webview.start).bind(gui="edgechromium", private_mode=True)
