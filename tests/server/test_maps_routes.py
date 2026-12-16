"""The routes (docs/SERVER.md, "Routes (api 1)"): tiles byte for byte, 204, 400, 403,
404, the headers, index.json, /health, maintenance, reload, and nothing else served."""

from __future__ import annotations

import asyncio
import os

import pytest

import packmaker
from serverkit import LICENCE_OK, bearer, make_settings, person
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)

STREET = "/maps/v1/street/{}/{}/{}.mvt"
SATELLITE = "/maps/v1/satellite/{}/{}/{}.webp"


async def _get(client, path, key, **headers):
    return await client.get(path, headers={**bearer(key), **headers}, allow_redirects=False)


async def _raw_status(client, path: str, key: str) -> int:
    """The status of a request sent exactly as written (a client library would tidy "..", "%31" or a lone "?")."""
    reader, writer = await asyncio.open_connection(client.host, client.port)
    try:
        writer.write(f"GET {path} HTTP/1.1\r\nHost: maps.example.org\r\nAuthorization: Bearer {key}\r\n"
                     "Connection: close\r\n\r\n".encode())
        await writer.drain()
        return int((await reader.readline()).split()[1])
    finally:
        writer.close()


@pytest.mark.parametrize(("path", "status"), [("/maps/v1/street/../satellite/0/0/0.webp", 404),
                                          ("/maps/v1/street/0/0/0.mvt?", 400),
                                          ("/maps/v1/street/1/0/%31.mvt", 400),
                                          ("/maps/v1/street/1/0/1.mvt", 200)])
async def test_addresses_are_taken_exactly_as_sent(client, path, status):
    key = person(client.maats)
    assert await _raw_status(client, path, key) == status


async def test_every_street_tile_byte_for_byte_with_its_headers(client):
    key = person(client.maats)
    for (z, x, y), body in packmaker.street_tiles().items():
        answer = await _get(client, STREET.format(z, x, y), key)
        assert answer.status == 200
        assert await answer.read() == body                 # exactly as stored, still gzip
        assert answer.headers["Content-Type"] == "application/vnd.mapbox-vector-tile"
        assert answer.headers["Content-Encoding"] == "gzip"
        assert answer.headers["Cache-Control"] == "private, max-age=604800"
        assert answer.headers["ETag"] == f'"{packmaker.BUILD}"'
        assert answer.headers["X-Map-Build"] == packmaker.BUILD
        assert answer.headers["X-Content-Type-Options"] == "nosniff"
        assert answer.headers["Server"] == "MAATS"
        assert answer.headers["Content-Length"] == str(len(body))


async def test_every_satellite_tile_byte_for_byte(client):
    key = person(client.maats)
    for (z, x, y), body in packmaker.satellite_tiles().items():
        answer = await _get(client, SATELLITE.format(z, x, y), key)
        assert answer.status == 200
        assert await answer.read() == body
        assert answer.headers["Content-Type"] == "image/webp"
        assert "Content-Encoding" not in answer.headers
        assert answer.headers["X-Map-Build"] == packmaker.BUILD


async def test_no_tile_there_is_204_with_the_same_cache_headers(client):
    key = person(client.maats)
    answer = await _get(client, STREET.format(13, 0, 0), key)
    assert answer.status == 204
    assert await answer.read() == b""
    assert answer.headers["Cache-Control"] == "private, max-age=604800"
    assert answer.headers["ETag"] == f'"{packmaker.BUILD}"'


@pytest.mark.parametrize("path", [
    STREET.format(14, 0, 0), STREET.format(31, 0, 0), SATELLITE.format(11, 0, 0),   # outside the zooms
    "/maps/v1/terrain/0/0/0.webp", "/maps/v1/street/0/0/0.webp", "/maps/v1/satellite/0/0/0.mvt",
    "/maps/v1/street/0/0/0", "/maps/v1/street/0/0/0.mvt/", "/maps/v1/street/0/0.mvt", "/maps/v1/street/0/0/0/0.mvt",
    "/maps/v1/", "/maps/v1", "/maps/v1/index", "/", "/index.html", "/maps/", "/health/",
    "/maps/v1/street/world-z13.pmtiles", "/maps/v1/world-z13.pmtiles", "/world-z13.pmtiles",
    "/maps/world-z13.pmtiles", "/maps/v1/street/world-z13.pmtiles.json", "/maps/v1/street/",
    "/maps/v1/street", "/maps/v2/street/0/0/0.mvt",
])
async def test_404_for_everything_else(client, path):
    key = person(client.maats)
    answer = await _get(client, path, key)
    assert answer.status == 404
    if path.startswith("/maps/v1/"):
        assert await answer.json() == {"why": "not-found"}


@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"])
async def test_other_methods_on_a_tile_are_404(client, method):
    key = person(client.maats)
    answer = await client.request(method, STREET.format(0, 0, 0), headers=bearer(key))
    assert answer.status == 404


@pytest.mark.parametrize("path", [
    STREET.format(0, 0, 0) + "?a=1", "/maps/v1/index.json?x",
    STREET.format(1, 2, 0), STREET.format(1, 0, 2), STREET.format(3, 8, 0),     # outside the zoom's grid
    STREET.format(1, -1, 0), STREET.format(1, "01", 0), STREET.format(1, "a", 0), STREET.format("01", 0, 0),
    STREET.format(1, "1.0", 0), STREET.format(1, " 1", 0), STREET.format(1, "1e0", 0),
    STREET.format(2, 9999999999, 0),
])
async def test_400_for_a_query_or_bad_numbers(client, path):
    key = person(client.maats)
    answer = await _get(client, path, key)
    assert answer.status == 400
    assert await answer.json() == {"why": "bad-request"}


async def test_satellite_is_403_until_the_licence_check_is_recorded(tmp_path, maps_folder, make_client):
    waiting = await make_client(make_settings(tmp_path, maps_folder, licence=""))
    key = person(waiting.maats)
    answer = await _get(waiting, SATELLITE.format(0, 0, 0), key)
    assert answer.status == 403
    assert await answer.json() == {"why": "licence-check"}
    assert (await _get(waiting, STREET.format(0, 0, 0), key)).status == 200      # the street map goes alone
    assert (await waiting.get("/health")).status == 200                          # waiting is not broken
    index = await (await _get(waiting, "/maps/v1/index.json", key)).json()
    satellite = next(entry for entry in index["maps"] if entry["id"] == "satellite")
    assert (satellite["ready"], satellite["why"]) == (False, "licence-check")


async def test_satellite_is_served_once_the_licence_check_is_recorded(tmp_path, maps_folder, make_client):
    checked = await make_client(make_settings(tmp_path / "b", maps_folder, licence=LICENCE_OK))
    key = person(checked.maats)
    assert (await _get(checked, SATELLITE.format(0, 0, 0), key)).status == 200


async def test_never_a_whole_file_or_a_byte_range(client, maps_folder):
    key = person(client.maats)
    whole = (maps_folder / "world-z13.pmtiles").read_bytes()
    answer = await _get(client, STREET.format(0, 0, 0), key, Range="bytes=0-10")
    assert answer.status == 200                          # the whole tile, never 206
    assert await answer.read() == packmaker.street_tiles()[(0, 0, 0)]
    assert "Content-Range" not in answer.headers
    assert answer.headers["Accept-Ranges"] == "none"
    for path in ("/maps/v1/street/world-z13.pmtiles", "/world-z13.pmtiles", "/maps/world-z13.pmtiles"):
        answer = await _get(client, path, key, Range="bytes=0-126")
        assert answer.status == 404
        assert not (await answer.read()).startswith(whole[:7])


async def test_index_json(client):
    key = person(client.maats)
    answer = await _get(client, "/maps/v1/index.json", key)
    assert answer.status == 200
    assert answer.headers["Cache-Control"] == "no-store"
    index = await answer.json()
    assert index["api"] == 1
    street, satellite = index["maps"]
    assert street == {
        "id": "street", "kind": "basemap", "tiles": "vector", "compression": "gzip", "minzoom": 0, "maxzoom": 13,
        "tile_size": 512, "bounds": [-180.0, -85.0511287, 180.0, 85.0511287], "build": packmaker.BUILD,
        "path": "/maps/v1/street/{z}/{x}/{y}.mvt", "ready": True, "why": None,
        "credit": "© OpenStreetMap contributors, Protomaps", "link": "https://www.openstreetmap.org/copyright",
        "licence": "Open Database License (ODbL) 1.0"}
    assert (satellite["id"], satellite["tiles"], satellite["compression"], satellite["maxzoom"]) == \
        ("satellite", "webp", "none", 10)
    assert satellite["path"] == "/maps/v1/satellite/{z}/{x}/{y}.webp"
    assert index["limits"] == {"per_second": 40.0, "burst": 300, "at_once": 6, "daily_bytes": 1_500_000_000,
                               "used_today": 0}


async def test_index_counts_todays_bytes(client):
    key = person(client.maats)
    tile = await (await _get(client, STREET.format(0, 0, 0), key)).read()
    index = await (await _get(client, "/maps/v1/index.json", key)).json()
    assert index["limits"]["used_today"] >= len(tile)


def test_the_credits_say_what_the_apps_map_list_says():
    """The app shows its own map list's credit; the server's index.json must say the same words."""
    mapcatalog = pytest.importorskip("engine.mapcatalog")
    from server.maps import KINDS
    assert KINDS["street"].credit == mapcatalog.entry("world-z13")["credit"]
    assert KINDS["satellite"].credit == mapcatalog.entry("satellite-z10")["credit"]
    assert KINDS["satellite"].link == mapcatalog.entry("satellite-z10")["link"]


async def test_health(client):
    answer = await client.get("/health")
    assert answer.status == 200
    assert await answer.json() == {"ok": True, "api": 1, "version": "0.1.0"}
    assert (await client.head("/health")).status == 200


async def test_health_503_while_a_map_is_missing(tmp_path, maps_folder, make_client):
    (maps_folder / "satellite-z10.pmtiles").unlink()
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    answer = await client.get("/health")
    assert answer.status == 503
    assert await answer.json() == {"ok": False, "api": 1, "version": "0.1.0", "why": "missing"}
    key = person(client.maats)
    tile = await _get(client, SATELLITE.format(0, 0, 0), key)
    assert tile.status == 503 and tile.headers["Retry-After"] == "300"
    assert (await tile.json()) == {"why": "missing"}
    index = await (await _get(client, "/maps/v1/index.json", key)).json()
    satellite = index["maps"][1]
    assert (satellite["ready"], satellite["why"], satellite["maxzoom"], satellite["build"]) == \
        (False, "missing", None, None)


async def test_a_missing_notes_file_is_missing(tmp_path, maps_folder, make_client):
    (maps_folder / "world-z13.pmtiles.json").unlink()
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    assert (await (await client.get("/health")).json())["why"] == "missing"


@pytest.mark.parametrize("notes", [{}, {"build": ""}, {"build": "a/b"}, {"build": 5}, {"build": "x", "sha256": "abc"},
                                   {"build": "x", "cut": 1}])
async def test_bad_notes_are_damaged(tmp_path, maps_folder, make_client, notes):
    packmaker.write_map(maps_folder, "world-z13.pmtiles", packmaker.street_pack(), notes=notes)
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    assert (await (await client.get("/health")).json())["why"] == "damaged"


async def test_a_file_of_the_wrong_kind_is_damaged(tmp_path, maps_folder, make_client):
    packmaker.write_map(maps_folder, "world-z13.pmtiles", packmaker.satellite_pack())     # WebP where vector goes
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    assert (await (await client.get("/health")).json())["why"] == "damaged"


async def test_a_map_not_offered(tmp_path, maps_folder, make_client):
    (maps_folder / "satellite-z10.pmtiles").unlink()
    settings = make_settings(tmp_path, maps_folder, maps={"satellite": {"offered": False}})
    client = await make_client(settings)
    assert (await client.get("/health")).status == 200        # not offered: not missing
    key = person(client.maats)
    assert (await _get(client, SATELLITE.format(0, 0, 0), key)).status == 404
    index = await (await _get(client, "/maps/v1/index.json", key)).json()
    assert [entry["id"] for entry in index["maps"]] == ["street"]


async def test_maintenance_by_setting(tmp_path, maps_folder, make_client):
    client = await make_client(make_settings(tmp_path, maps_folder, server={"maintenance": True}))
    key = person(client.maats)
    for path in (STREET.format(0, 0, 0), "/maps/v1/index.json"):
        answer = await _get(client, path, key)
        assert answer.status == 503 and answer.headers["Retry-After"] == "60"
        assert await answer.json() == {"why": "maintenance"}
    assert (await (await client.get("/health")).json())["why"] == "maintenance"


async def test_maintenance_by_file(client, settings):
    key = person(client.maats)
    settings.state.mkdir(parents=True, exist_ok=True)
    (settings.state / "maintenance").write_text("", encoding="utf-8")
    client.maats._check_maintenance()                         # what the program does every 5 seconds
    assert (await _get(client, STREET.format(0, 0, 0), key)).status == 503
    (settings.state / "maintenance").unlink()
    client.maats._check_maintenance()
    assert (await _get(client, STREET.format(0, 0, 0), key)).status == 200


async def test_reload_picks_up_new_and_swapped_files(tmp_path, maps_folder, make_client):
    (maps_folder / "world-z13.pmtiles").unlink()
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    key = person(client.maats)
    assert (await client.get("/health")).status == 503
    packmaker.write_map(maps_folder, "world-z13.pmtiles", packmaker.street_pack())
    client.maats.reload()                                     # what SIGHUP does
    assert (await client.get("/health")).status == 200
    # A newer build swapped in by a rename (before any tile of it was read: Windows cannot
    # replace a file that is open, Linux can).
    incoming = maps_folder / "incoming"
    packmaker.write_map(incoming, "world-z13.pmtiles", packmaker.street_pack(), build="20270301")
    (incoming / "world-z13.pmtiles").replace(maps_folder / "world-z13.pmtiles")
    (incoming / "world-z13.pmtiles.json").replace(maps_folder / "world-z13.pmtiles.json")
    client.maats.reload()
    answer = await _get(client, STREET.format(0, 0, 0), key)
    assert answer.headers["X-Map-Build"] == "20270301"


async def test_reload_keeps_an_unchanged_file_open(client):
    key = person(client.maats)
    assert (await _get(client, STREET.format(0, 0, 0), key)).status == 200
    reader = client.maats.registry.get("street").reader
    client.maats.reload()
    assert client.maats.registry.get("street").reader is reader
    assert (await _get(client, STREET.format(1, 0, 0), key)).status == 200


async def test_a_file_swapped_during_a_request_is_not_called_damaged(client):
    """A request that began on the old file while SIGHUP swapped in a new one is answered from the new one."""
    from server.maps import MapState
    from server.pmtilesread import Damaged
    key = person(client.maats)
    registry = client.maats.registry
    old = registry.get("street")
    new = MapState(old.setting, client.maats.settings.maps_folder)
    registry._check(new)
    real_read = registry.read

    def swapping_read(state, z, x, y):
        if state is old:
            registry.maps["street"] = new            # what a reload does meanwhile
            raise Damaged("the file was replaced")
        return real_read(state, z, x, y)
    registry.read = swapping_read
    answer = await _get(client, STREET.format(0, 0, 0), key)
    assert answer.status == 200 and await answer.read() == packmaker.street_tiles()[(0, 0, 0)]
    assert new.why is None and old.why is None
    assert (await client.get("/health")).status == 200


def _swap_in(maps_folder, build: str, raw: bytes | None = None) -> None:
    """A new build made in incoming/ and renamed into place, as the fetch tool will do."""
    incoming = maps_folder / "incoming"
    packmaker.write_map(incoming, "world-z13.pmtiles", raw or packmaker.street_pack(), build=build)
    (incoming / "world-z13.pmtiles").replace(maps_folder / "world-z13.pmtiles")
    (incoming / "world-z13.pmtiles.json").replace(maps_folder / "world-z13.pmtiles.json")


async def test_a_file_swapped_in_without_a_reload_is_never_served_under_the_old_build(client):
    key = person(client.maats)
    _swap_in(client.maats.settings.maps_folder, "20270301")     # before the first tile, and no SIGHUP
    answer = await _get(client, STREET.format(0, 0, 0), key)
    assert answer.status == 503 and await answer.json() == {"why": "damaged"}
    assert (await client.get("/health")).status == 503
    client.maats.reload()                                     # SIGHUP: the new file, its own build
    answer = await _get(client, STREET.format(0, 0, 0), key)
    assert answer.status == 200 and answer.headers["X-Map-Build"] == "20270301"
    assert (await client.get("/health")).status == 200


async def test_damage_found_while_serving_stays_until_the_file_changes(tmp_path, maps_folder, make_client):
    import struct
    raw = bytearray(packmaker.street_pack(internal="none"))
    struct.pack_into("<Q", raw, 64, 10)                # the root reads fine; the tiles lie past the data
    packmaker.write_map(maps_folder, "world-z13.pmtiles", bytes(raw))
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    key = person(client.maats)
    assert (await _get(client, STREET.format(*packmaker.LARGEST), key)).status == 503
    client.maats.reload()                                     # SIGHUP with the same broken file
    assert (await (await client.get("/health")).json())["why"] == "damaged"
    assert (await _get(client, STREET.format(0, 0, 0), key)).status == 503
    old_reader = client.maats.registry.get("street").reader
    assert old_reader is None                                 # the broken file is not kept open
    _swap_in(maps_folder, "20270302")
    client.maats.reload()
    assert (await client.get("/health")).status == 200
    assert (await _get(client, STREET.format(*packmaker.LARGEST), key)).status == 200


async def test_a_swap_to_a_map_waiting_for_its_licence_check_answers_403(tmp_path, maps_folder, make_client):
    from server.maps import MapState
    from server.pmtilesread import Damaged
    client = await make_client(make_settings(tmp_path, maps_folder, licence=LICENCE_OK))
    key = person(client.maats)
    registry = client.maats.registry
    old = registry.get("satellite")
    waiting = MapState(old.setting, client.maats.settings.maps_folder)
    registry._check(waiting)
    waiting.why = "licence-check"

    def swapping_read(state, z, x, y):
        registry.maps["satellite"] = waiting                 # what a reload does meanwhile
        raise Damaged("the file was replaced")
    registry.read = swapping_read
    answer = await _get(client, SATELLITE.format(0, 0, 0), key)
    assert answer.status == 403 and await answer.json() == {"why": "licence-check"}


async def test_the_hand_over_on_reload_leaves_no_file_open_behind(client):
    """A request that holds the old file keeps it open until it is done; a request that comes to the
    old state after the reload opens nothing on it and asks the new one."""
    from server.pmtilesread import Damaged
    key = person(client.maats)
    assert (await _get(client, STREET.format(0, 0, 0), key)).status == 200
    registry = client.maats.registry
    old = registry.get("street")
    reader = old.reader
    reader.acquire()                                          # a request still reading the old file
    old.identity = ("not", "the", "same", "file")             # so the reload takes the file for a new one
    client.maats.reload()
    assert old.retired and old.reader is None
    assert reader.is_open                                     # still read by that request
    with pytest.raises(Damaged):
        registry.read(old, 0, 0, 0)                           # comes too late: nothing opened on the old state
    assert old.reader is None
    reader.release()
    assert not reader.is_open                                 # closed with its last request
    answer = await _get(client, STREET.format(0, 0, 0), key)
    assert answer.status == 200


@pytest.mark.skipif(os.name != "posix", reason="only Linux (the server) renames a file over one that is open")
async def test_a_new_build_renamed_over_an_open_file_and_sighup(client):
    key = person(client.maats)
    assert (await _get(client, STREET.format(0, 0, 0), key)).headers["X-Map-Build"] == packmaker.BUILD
    old_reader = client.maats.registry.get("street").reader
    assert old_reader.is_open
    _swap_in(client.maats.settings.maps_folder, "20270304")  # over the open file
    client.maats.reload()                                     # SIGHUP
    answer = await _get(client, STREET.format(0, 0, 0), key)
    assert answer.status == 200 and answer.headers["X-Map-Build"] == "20270304"
    assert await answer.read() == packmaker.street_tiles()[(0, 0, 0)]
    assert not old_reader.is_open                             # the old file closed: no request still read it
    assert client.maats.registry.get("street").reader is not old_reader
