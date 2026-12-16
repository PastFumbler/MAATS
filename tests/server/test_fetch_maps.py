"""The map fetch (server/fetch_maps.py; docs/SERVER.md, "Fetching the maps"), against stand-ins of the map
publishers on 127.0.0.1 serving a tiny made-up satellite file, a made-up build list and a made-up build, with a
stand-in pmtiles program. The disk, the clock and the running server are made up too. Nothing leaves this PC.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from fetchkit import (BUILDS, GB, NEWEST, PIN, SAT_PATH, SATELLITE_TILES, Publishers, context, fixed_now, run)
from serverkit import make_settings
from server import fetch_maps
from server.pmtilesread import Reader, read_start


@pytest.fixture
def publishers():
    stand_in = Publishers()
    yield stand_in
    stand_in.close()


@pytest.fixture(autouse=True)
def pinned_satellite(monkeypatch):
    """The catalogue's satellite pin is the stand-in's ETag (the real pin names the real file)."""
    real = fetch_maps.load_get_pack

    def load(tools):
        gp = real(tools)
        monkeypatch.setitem(gp.mapcatalog.BY_ID["satellite-z10"]["etags"], "imagery", PIN)
        return gp
    monkeypatch.setattr(fetch_maps, "load_get_pack", load)


def satellite_file(ctx) -> Path:
    return ctx.maps / "satellite-z10.pmtiles"


def street_file(ctx) -> Path:
    return ctx.maps / "world-z13.pmtiles"


def leftovers(ctx) -> list[str]:
    return sorted(path.name for path in ctx.incoming.iterdir())


def tiles_of(path: Path) -> dict:
    with open(path, "rb") as source:
        header, _root = read_start(source)
    reader = Reader(path, expect=header)
    reader.acquire()
    try:
        return {key: reader.tile(*key) for key in SATELLITE_TILES}
    finally:
        reader.release()
        reader.retire()


# --- satellite -----------------------------------------------------------------------------------------------

def test_satellite_is_downloaded_made_checked_and_renamed_into_place(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == 0
    final = satellite_file(ctx)
    tiles = tiles_of(final)
    for (z, x, y), data in SATELLITE_TILES.items():
        assert tiles[(z, x, y)] == (data if z <= 10 else None)     # zoom 11 was never downloaded
    notes = json.loads((ctx.maps / "satellite-z10.pmtiles.json").read_text(encoding="utf-8"))
    assert notes["build"] == "20261216" and notes["etag"] == PIN and notes["zooms"] == "0-10"
    assert notes["sha256"] == fetch_maps.sha256_of(final) and notes["bytes"] == final.stat().st_size
    assert "download.versatiles.org" in notes["source"] and "make_satellite.py" in notes["cut"]
    recipe = json.loads((ctx.settings.state / "maps-recipe.json").read_text(encoding="utf-8"))
    assert recipe["satellite"]["sha256"] == notes["sha256"] and recipe["satellite"]["file"] == final.name
    assert leftovers(ctx) == []                                    # the download was deleted once the map was made
    assert ctx.reload.reloads == 1
    assert {one["agent"] for one in publishers.requests} == {fetch_maps.USER_AGENT}
    said = capsys.readouterr().out
    assert "Satellite: done." in said and "ETag as pinned" in said
    # A second run finds the same file in place and asks nothing more of the publisher.
    asked = len(publishers.requests)
    assert run(ctx, "satellite") == 0
    assert len(publishers.requests) == asked and ctx.reload.reloads == 1


def test_a_satellite_file_that_is_not_the_pinned_one_is_refused_before_any_picture(tmp_path, publishers, capsys):
    publishers.etag = '"made-up-rebuilt-999"'
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == 1
    said = capsys.readouterr().out
    assert "not the pinned one" in said
    assert "write accept_etag = '\"made-up-rebuilt-999\"' under [maps.satellite] in server.toml" in said
    assert publishers.block_reads() == []                     # only the header and the block index were read
    assert not satellite_file(ctx).exists() and leftovers(ctx) == [] and ctx.reload.reloads == 0
    # The owner looked at the rebuilt file and takes it: accept_etag in the server's settings, then the job again.
    ctx.settings = make_settings(tmp_path / "opt-maats", ctx.maps,
                                 maps={"satellite": {"accept_etag": '"made-up-rebuilt-999"'}})
    assert run(ctx, "satellite") == 0
    assert json.loads((ctx.maps / "satellite-z10.pmtiles.json").read_text())["etag"] == '"made-up-rebuilt-999"'


def test_a_satellite_file_rebuilt_during_the_download_is_thrown_away(tmp_path, publishers, capsys):
    publishers.change_on_blocks = True
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == 1
    assert "changed during the download" in capsys.readouterr().out
    assert not satellite_file(ctx).exists() and leftovers(ctx) == [] and ctx.reload.reloads == 0


def test_a_satellite_file_rebuilt_by_the_end_of_the_download_is_thrown_away(tmp_path, publishers, capsys):
    publishers.change_after = True
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == 1
    assert "no longer the pinned one after the download" in capsys.readouterr().out
    assert publishers.block_reads()                            # it had downloaded the pictures
    assert not satellite_file(ctx).exists() and leftovers(ctx) == [] and ctx.reload.reloads == 0


def test_a_dropped_download_pauses_and_the_next_run_carries_on(tmp_path, publishers, capsys):
    publishers.drops = 10
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == fetch_maps.PAUSED
    assert "PAUSED" in capsys.readouterr().out
    assert leftovers(ctx) == ["satellite.download.json", "satellite.source.part"]
    publishers.drops = 0
    assert run(ctx, "satellite") == 0
    assert "Carrying on with the satellite download" in capsys.readouterr().out
    assert tiles_of(satellite_file(ctx))[(0, 0, 0)] == SATELLITE_TILES[(0, 0, 0)]
    assert leftovers(ctx) == []
    resumed = [one for one in publishers.block_reads() if one["if_range"] == PIN]
    assert resumed                                             # carried on with If-Range, never from zero


# --- street --------------------------------------------------------------------------------------------------

def test_the_street_map_is_the_newest_build_cut_checked_and_renamed_into_place(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers)
    assert run(ctx, "street") == 0
    final = street_file(ctx)
    with open(final, "rb") as source:
        header, _root = read_start(source)
    assert (header.tile_type, header.tile_compression, header.maxzoom) == (1, 2, 13)
    notes = json.loads((ctx.maps / "world-z13.pmtiles.json").read_text(encoding="utf-8"))
    assert notes["build"] == NEWEST and notes["source"].endswith(f"/{NEWEST}.pmtiles")
    assert notes["cut"].startswith("pmtiles extract ") and "--maxzoom=13" in notes["cut"]
    assert notes["bytes"] == final.stat().st_size == 200_000 and notes["sha256"] == fetch_maps.sha256_of(final)
    assert "/builds.json" in publishers.paths() and f"/{NEWEST}.pmtiles" in publishers.paths()
    assert leftovers(ctx) == [] and ctx.reload.reloads == 1
    assert run(ctx, "street") == 0                             # the newest build is already in place
    assert "already in place" in capsys.readouterr().out and ctx.reload.reloads == 1


@pytest.mark.parametrize("mode, words", [
    ("short", "more than 2% apart"),
    ("badverify", "pmtiles verify found the street map damaged"),
    ("badzoom", "is not what it should be"),
    ("fail", "stopped before the end"),
])
def test_a_street_map_that_fails_a_check_is_never_put_in_place(tmp_path, publishers, monkeypatch, capsys, mode,
                                                               words):
    ctx = context(tmp_path, publishers)
    old = street_file(ctx)
    old.write_bytes(b"the old street map, in use")
    (ctx.maps / "world-z13.pmtiles.json").write_text('{"build": "20260901"}', encoding="utf-8")
    before = old.stat()
    monkeypatch.setenv("MAATS_STANDIN_STREET", mode)
    assert run(ctx, "street") == 1
    assert words in capsys.readouterr().out
    assert old.read_bytes() == b"the old street map, in use" and old.stat().st_mtime_ns == before.st_mtime_ns
    assert json.loads((ctx.maps / "world-z13.pmtiles.json").read_text())["build"] == "20260901"
    assert leftovers(ctx) == [] and ctx.reload.reloads == 0


def test_all_is_satellite_first_then_the_street_map(tmp_path, publishers):
    ctx = context(tmp_path, publishers)
    assert run(ctx, "all") == 0
    paths = publishers.paths()
    assert max(at for at, path in enumerate(paths) if path == SAT_PATH) < paths.index("/builds.json")
    assert satellite_file(ctx).is_file() and street_file(ctx).is_file() and ctx.reload.reloads == 2
    recipe = json.loads((ctx.settings.state / "maps-recipe.json").read_text(encoding="utf-8"))
    assert set(recipe) == {"satellite", "street"}


def test_only_finished_files_are_renamed_into_the_maps_folder(tmp_path, publishers, monkeypatch):
    ctx = context(tmp_path, publishers)
    renames = []
    real = os.replace

    def replace(source, target):
        renames.append((Path(source), Path(target)))
        return real(source, target)
    monkeypatch.setattr(fetch_maps.os, "replace", replace)
    assert run(ctx, "all") == 0
    into_maps = [(source, target) for source, target in renames if target.parent == ctx.maps]
    assert sorted(target.name for _source, target in into_maps) == [
        "satellite-z10.pmtiles", "satellite-z10.pmtiles.json", "world-z13.pmtiles", "world-z13.pmtiles.json"]
    assert all(source.parent == ctx.incoming for source, _target in into_maps)
    order = [target.name for _source, target in into_maps]
    assert order.index("world-z13.pmtiles.json") < order.index("world-z13.pmtiles")   # notes first, then the map
    assert sorted(path.name for path in ctx.maps.iterdir()) == [
        "incoming", "satellite-z10.pmtiles", "satellite-z10.pmtiles.json", "world-z13.pmtiles",
        "world-z13.pmtiles.json"]


# --- the rules before any download ------------------------------------------------------------------------------

@pytest.mark.parametrize("hour, minute, refused", [
    (1, 59, False), (2, 0, True), (3, 30, True), (5, 29, True), (5, 30, False), (23, 0, False)])
def test_the_quiet_hours_are_refused(tmp_path, publishers, capsys, hour, minute, refused):
    ctx = context(tmp_path, publishers, now=fixed_now(hour, minute))
    assert run(ctx, "street") == (1 if refused else 0)
    if refused:
        assert "quiet time (02:00 to 05:30 UTC)" in capsys.readouterr().out
        assert publishers.requests == []


@pytest.mark.parametrize("listed, refused", [("2026-12-16", True), ("now", True), ("2026-12-17\n# a note", False),
                                             ("", False)])
def test_a_race_day_is_refused(tmp_path, publishers, capsys, listed, refused):
    ctx = context(tmp_path, publishers)
    ctx.settings.state.mkdir(parents=True, exist_ok=True)
    (ctx.settings.state / "race-days").write_text(listed + "\n", encoding="utf-8")
    assert run(ctx, "street") == (1 if refused else 0)
    if refused:
        assert "race day" in capsys.readouterr().out and publishers.requests == []


def test_the_disk_rule_refuses_at_75_percent_and_warns_from_70(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers, used=0.75)
    assert run(ctx, "satellite") == 1
    assert "the rule is below 75%" in capsys.readouterr().out
    assert publishers.block_reads() == [] and not satellite_file(ctx).exists()
    ctx = context(tmp_path / "second", publishers, used=0.71)
    assert run(ctx, "satellite") == 0
    assert "WARNING: the disk will be 71.0% full" in capsys.readouterr().out


def test_the_disk_rule_counts_the_jobs_peak(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers, used=0.70)
    with pytest.raises(fetch_maps.Refused, match="76.0% full at the job's peak"):
        fetch_maps.check_disk(ctx, 18 * GB)                     # 210 GB used + 18 GB of 300 GB
    fetch_maps.check_disk(ctx, 14 * GB)                         # 74.7%: allowed, with the warning
    assert "WARNING: the disk will be 74.7% full" in capsys.readouterr().out
    with pytest.raises(fetch_maps.Refused):
        fetch_maps.check_disk(ctx, 95 * GB)                     # more than is free


def test_maats_folder_may_not_pass_100_gb(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers, maats=100 * GB - 1000)
    assert run(ctx, "street") == 1
    assert "MAATS's folder would hold" in capsys.readouterr().out and not street_file(ctx).exists()


def test_one_map_job_at_a_time(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers)
    with fetch_maps.Lock(ctx.settings.state / "maps.lock"):
        assert run(ctx, "street") == 1
    assert "another map job is running" in capsys.readouterr().out
    assert run(ctx, "street") == 0


def test_by_hand_without_the_jobs_team_check_it_refuses(monkeypatch, capsys):
    monkeypatch.delenv("MAATS_TEAM_CHECKED", raising=False)
    assert fetch_maps.main(["street", "--config", "made-up-settings-that-are-never-read.toml"]) == 1
    assert "run this as the map job" in capsys.readouterr().out


# --- the hosts it may ask -------------------------------------------------------------------------------------

@pytest.mark.parametrize("url, ok", [
    ("https://download.versatiles.org/satellite-raster/satellite-raster.versatiles", True),
    ("https://build-metadata.protomaps.dev/builds.json", True),
    ("https://build.protomaps.com/20261215.pmtiles", True),
    ("http://build.protomaps.com/20261215.pmtiles", False),
    ("https://build.protomaps.com:8443/20261215.pmtiles", False),
    ("https://tiles.versatiles.org/tiles/satellite/1/0/0", False),
    ("https://tile.openstreetmap.org/1/0/0.png", False),
    ("https://github.com/protomaps/go-pmtiles/releases", False),
    ("https://files.pythonhosted.org/packages/x.whl", False),
    ("https://build.protomaps.com.example.org/x", False),
])
def test_only_the_map_publishers_download_hosts_are_ever_asked(url, ok):
    assert fetch_maps.allowed(url, None) is ok


def test_a_redirect_to_another_host_is_refused(tmp_path, publishers, capsys):
    publishers.redirect_builds = True
    ctx = context(tmp_path, publishers)
    assert run(ctx, "street") == 1
    assert "redirect to another host" in capsys.readouterr().out
    assert not street_file(ctx).exists()


def test_the_test_base_must_be_this_pc(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers)
    ctx.base = "http://192.0.2.10:9/"
    assert run(ctx, "street") == 1
    assert "--test-base must be" in capsys.readouterr().out


def test_the_build_list_is_read_for_the_newest_build_never_a_fixed_date():
    assert max(key for key in BUILDS) == f"{NEWEST}.pmtiles"
    source = Path(fetch_maps.__file__).read_text(encoding="utf-8")
    assert "gp.newest_build()" in source and "2026" not in source


# --- stopping partway, thrown-away downloads, the satellite file's own notes -------------------------------------

def test_the_satellite_files_own_notes_go_into_the_maps_notes(tmp_path, publishers):
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == 0
    notes = json.loads((ctx.maps / "satellite-z10.pmtiles.json").read_text(encoding="utf-8"))
    assert notes["source_meta"] == {"made up": True}
    meta_reads = [one for one in publishers.requests if one["path"] == SAT_PATH and one["start"] == 66]
    assert meta_reads and all(one["if_range"] == PIN for one in meta_reads)     # read with the same ETag guard


def test_a_download_that_can_never_make_a_map_is_thrown_away(tmp_path, publishers, capsys):
    from fetchkit import made_up_versatiles
    publishers.data, _tiles = made_up_versatiles(not_webp=(3, 4, 2))
    ctx = context(tmp_path, publishers)
    assert run(ctx, "satellite") == 1
    said = capsys.readouterr().out
    assert "could not be used and was thrown away" in said and "not a WebP picture" in said
    assert leftovers(ctx) == [] and not satellite_file(ctx).exists() and ctx.reload.reloads == 0
    # The next run starts afresh (no If-Range resume of the bad bytes), and with a good file it works.
    publishers.data = fetchkit_satellite()
    publishers.requests.clear()
    assert run(ctx, "satellite") == 0
    assert "Carrying on" not in capsys.readouterr().out and satellite_file(ctx).is_file()


def fetchkit_satellite() -> bytes:
    from fetchkit import SATELLITE_FILE
    return SATELLITE_FILE


def test_a_half_made_map_of_a_stopped_job_is_not_counted_by_the_disk_rule(tmp_path, publishers):
    ctx = context(tmp_path, publishers)
    ctx.incoming.mkdir(parents=True, exist_ok=True)
    half = ctx.incoming / "satellite-z10.pmtiles.part"
    half.write_bytes(b"\x00" * 5000)                          # left by a job that was stopped while converting
    looked = []

    def maats_size(_root):
        looked.append(half.exists())
        return 2 * GB
    ctx.maats_size = maats_size
    assert run(ctx, "satellite") == 0
    assert looked == [False]


def test_quiet_time_beginning_during_the_street_download_stops_it(tmp_path, publishers, monkeypatch, capsys):
    import time
    ctx = context(tmp_path, publishers)
    part = ctx.incoming / "world-z13.pmtiles.part"
    ctx.now = lambda: fixed_now(2, 0) if part.exists() else fixed_now(1, 59)
    ctx.check_every = 0.05
    monkeypatch.setenv("MAATS_STANDIN_STREET", "slow")
    began = time.monotonic()
    assert run(ctx, "street") == fetch_maps.PAUSED
    assert time.monotonic() - began < 30                      # the waiting pmtiles was stopped, not waited for
    said = capsys.readouterr().out
    assert "PAUSED: stopped partway: it is the team's quiet time (02:00 to 05:30 UTC)" in said
    assert leftovers(ctx) == [] and not street_file(ctx).exists() and ctx.reload.reloads == 0
    assert all(process.poll() is not None for process in ctx.children)


def test_a_race_day_flagged_during_the_satellite_download_pauses_it_and_it_carries_on(tmp_path, publishers, capsys):
    ctx = context(tmp_path, publishers)
    ctx.settings.state.mkdir(parents=True, exist_ok=True)
    race_days = ctx.settings.state / "race-days"
    publishers.on_block = lambda: race_days.write_text("now\n", encoding="utf-8")
    assert run(ctx, "satellite") == fetch_maps.PAUSED
    assert "PAUSED: stopped partway: today is a race day" in capsys.readouterr().out
    assert leftovers(ctx) == ["satellite.download.json", "satellite.source.part"]       # kept to carry on
    assert not satellite_file(ctx).exists() and ctx.reload.reloads == 0
    race_days.write_text("", encoding="utf-8")
    assert run(ctx, "satellite") == 0
    assert "Carrying on with the satellite download" in capsys.readouterr().out
    assert satellite_file(ctx).is_file() and leftovers(ctx) == []


def test_the_converter_stopped_by_the_watch_keeps_the_download(tmp_path, publishers, monkeypatch, capsys):
    ctx = context(tmp_path, publishers)
    loaded = fetch_maps.load_get_pack

    def load(tools):
        gp = loaded(tools)

        def convert(source, note_path, out_part, maxzoom):
            out_part.write_bytes(b"half a map")
            ctx.stop_reason = "it is the team's quiet time (02:00 to 05:30 UTC): start the map job after 05:30 UTC"
            raise gp.Failure("the map could not be converted; press Download to try again")
        gp.convert_satellite = convert
        return gp
    monkeypatch.setattr(fetch_maps, "load_get_pack", load)
    assert run(ctx, "satellite") == fetch_maps.PAUSED
    assert "PAUSED: stopped partway: it is the team's quiet time" in capsys.readouterr().out
    assert leftovers(ctx) == ["satellite.download.json", "satellite.source.part"]


def test_the_watch_stops_a_running_program_at_quiet_time(tmp_path, publishers):
    import subprocess
    import sys
    import time
    ctx = context(tmp_path, publishers, now=fixed_now(2, 0))
    ctx.check_every = 0.05
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    ctx.children.append(child)
    try:
        with fetch_maps.Watch(ctx):
            began = time.monotonic()
            while child.poll() is None and time.monotonic() - began < 20:
                time.sleep(0.05)
        assert child.poll() is not None and "quiet time" in ctx.stop_reason
    finally:
        if child.poll() is None:
            child.kill()
        child.wait()


def test_the_watch_leaves_a_job_alone_outside_quiet_time(tmp_path, publishers):
    import time
    ctx = context(tmp_path, publishers)
    ctx.check_every = 0.02
    with fetch_maps.Watch(ctx):
        time.sleep(0.2)
    assert ctx.stop_reason is None


def test_a_street_build_that_redirects_is_refused_before_pmtiles_gets_it(tmp_path, publishers, capsys):
    publishers.redirect_build = True
    ctx = context(tmp_path, publishers)
    assert run(ctx, "street") == 1
    assert "sent the download elsewhere (a redirect)" in capsys.readouterr().out
    build = [one for one in publishers.requests if one["path"] == f"/{NEWEST}.pmtiles"]
    assert [one["method"] for one in build] == ["HEAD"]                 # pmtiles never asked for it
    assert not street_file(ctx).exists() and leftovers(ctx) == []


@pytest.mark.skipif(not hasattr(__import__("signal"), "SIGALRM"), reason="POSIX signals")
def test_systemctl_stop_deletes_the_half_made_street_map(tmp_path, publishers, monkeypatch, capsys):
    import signal
    import threading
    ctx = context(tmp_path, publishers)
    monkeypatch.setenv("MAATS_STANDIN_STREET", "slow")
    part = ctx.incoming / "world-z13.pmtiles.part"

    def stop_when_it_downloads():
        for _ in range(400):
            if part.exists():
                break
            threading.Event().wait(0.05)
        os.kill(os.getpid(), signal.SIGTERM)
    threading.Thread(target=stop_when_it_downloads, daemon=True).start()
    assert run(ctx, "street") == fetch_maps.PAUSED
    assert "the map job was stopped" in capsys.readouterr().out
    assert leftovers(ctx) == [] and not street_file(ctx).exists()
