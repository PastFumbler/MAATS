"""The speed test (docs/SERVER.md, "Testing"): a 40-tile screen from the program as it
really starts, on 127.0.0.1, 6 tiles at once as the app asks. The same `screen()`
runs against the real files on the server (python -m server.speedtest)."""

from __future__ import annotations

import packmaker
from serverkit import free_port, make_settings, person
from server import app, speedtest

Z, X, Y = 12, 2150, 1450                        # a made-up place


def _screen_pack() -> bytes:
    tiles = {place: packmaker.mvt(f"{place}") + bytes(range(256)) * 80        # about 20 kB each, like real ones
             for place in speedtest.screen_tiles(Z, X, Y)}
    tiles[(0, 0, 0)] = packmaker.mvt("world")
    return packmaker.pack_bytes(tiles, maxzoom=13, leaf_size=16)


def test_a_screen_is_40_tiles():
    tiles = speedtest.screen_tiles(Z, X, Y)
    assert len(tiles) == 40 and len(set(tiles)) == 40
    assert speedtest.screen_tiles(1, 0, 0, 8, 5)[0] == (1, 0, 0)            # wraps round the world, stays on it


async def test_a_40_tile_screen(tmp_path):
    folder = tmp_path / "maps"
    packmaker.write_map(folder, "world-z13.pmtiles", _screen_pack())
    port = free_port()
    settings = make_settings(tmp_path, folder, server={"port": port}, maps={"satellite": {"offered": False}})
    running = await app.start(settings)
    key = person(running.server)
    try:
        cold = await speedtest.screen(port, key, "street", speedtest.screen_tiles(Z, X, Y))
        warm = await speedtest.screen(port, key, "street", speedtest.screen_tiles(Z, X, Y))
    finally:
        await running.stop()
    print(f"40-tile screen on 127.0.0.1: first {cold['seconds']:.3f} s, again {warm['seconds']:.3f} s")
    assert cold["answers"] == {200: 40} and warm["answers"] == {200: 40}
    assert warm["bytes"] > 40 * 20_000
    # The target on the server is 0.3 s with the real files; on a PC or a shared test machine with a
    # tiny file it is far quicker, so this only catches something badly wrong.
    assert warm["seconds"] < 2.0


def test_the_command_refuses_to_run_without_a_key(monkeypatch, capsys):
    monkeypatch.delenv("MAATS_SPEEDTEST_KEY", raising=False)
    assert speedtest.main([]) == 2
    assert "MAATS_SPEEDTEST_KEY" in capsys.readouterr().out


def test_the_command_only_ever_asks_127_0_0_1():
    assert speedtest.HOST == "127.0.0.1"
    source = (packmaker.Path(speedtest.__file__)).read_text(encoding="utf-8")
    assert "http://{HOST}:" in source and source.count("http://") == 1
