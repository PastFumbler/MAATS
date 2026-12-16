"""The settings (docs/SERVER.md, "Settings"): defaults, refusals, ports outside 4300-4399,
any address but 127.0.0.1, and the program really listening only on 127.0.0.1."""

from __future__ import annotations

import io
import logging
from pathlib import Path

import aiohttp
import pytest

from serverkit import free_port, make_settings
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)
from server import app, config


def test_the_defaults():
    settings = config.Config()
    assert (settings.host, settings.port) == ("127.0.0.1", 4300)
    assert settings.database == Path("/opt/maats/data/maats.db")
    assert settings.maps_folder == Path("/opt/maats/maps")
    assert settings.maps["street"].file == "world-z13.pmtiles"
    assert settings.maps["satellite"].file == "satellite-z10.pmtiles"
    assert settings.maps["satellite"].licence_checked == ""
    assert settings.limits == config.Limits(40.0, 300, 6, 1_500_000_000, 200_000_000_000, 20, 2)
    assert config.from_dict({}) == settings


@pytest.mark.parametrize("port", [4299, 4400, 80, 443, 8000, 0, 65535, -1, "4300", 4300.0, True, None])
def test_ports_outside_4300_to_4399_are_refused(port):
    with pytest.raises(config.ConfigError, match="4300 to 4399"):
        config.from_dict({"server": {"port": port}})


@pytest.mark.parametrize("port", [4300, 4301, 4350, 4399])
def test_ports_inside_are_taken(port):
    assert config.from_dict({"server": {"port": port}}).port == port


@pytest.mark.parametrize("host", ["0.0.0.0", "localhost", "::1", "::", "", "127.0.0.2", "192.0.2.1",
                                  "maps.example.org"])
def test_any_address_but_127_0_0_1_is_refused(host):
    with pytest.raises(config.ConfigError, match="only on 127.0.0.1"):
        config.from_dict({"server": {"host": host}})
    with pytest.raises(config.ConfigError):
        config.Config(host=host)


@pytest.mark.parametrize(("raw", "words"), [
    ({"servr": {}}, "unknown setting"),
    ({"server": {"prot": 4300}}, "unknown setting"),
    ({"limits": {"per_secnd": 1}}, "unknown setting"),
    ({"maps": {"terrain": {}}}, "unknown setting"),
    ({"maps": {"street": {"licence_checked": "x"}}}, "belongs to"),
    ({"maps": {"street": {"accept_etag": '"x"'}}}, "belongs to"),
    ({"maps": {"satellite": {"accept_etag": '"x"\n[server]'}}}, "must be an ETag"),
    ({"maps": {"satellite": {"accept_etag": 7}}}, "text in quotes"),
    ({"maps": {"street": {"file": "../world.pmtiles"}}}, "plain file name"),
    ({"maps": {"street": {"file": "world.mbtiles"}}}, "plain file name"),
    ({"maps": {"street": {"file": "a.pmtiles"}, "satellite": {"file": "a.pmtiles"}}}, "different files"),
    ({"maps": {"street": {"offered": "yes"}}}, "true or false"),
    ({"server": {"maintenance": 1}}, "true or false"),
    ({"limits": {"burst": 0}}, "more than 0"),
    ({"limits": {"daily_bytes": 1.5}}, "whole number"),
    ({"limits": {"per_second": "fast"}}, "a number"),
    ({"server": {"database": ""}}, "not be empty"),
    ({"server": []}, "must be a section"),
])
def test_refusals(raw, words):
    with pytest.raises(config.ConfigError, match=words):
        config.from_dict(raw)


def test_load(tmp_path, monkeypatch):
    path = tmp_path / "server.toml"
    path.write_text('[server]\nport = 4301\n[maps.satellite]\nlicence_checked = "  2026-12-20, owner OK "\n'
                    'accept_etag = \'"made-up-rebuilt-1"\'\n'
                    '[limits]\ndaily_bytes = 2_000_000_000\n', encoding="utf-8")
    settings = config.load(path)
    assert settings.port == 4301
    assert settings.maps["satellite"].licence_checked == "2026-12-20, owner OK"
    assert settings.maps["satellite"].accept_etag == '"made-up-rebuilt-1"' and settings.maps["street"].accept_etag == ""
    assert settings.limits.daily_bytes == 2_000_000_000
    monkeypatch.setenv("MAATS_SERVER_CONFIG", str(path))
    assert config.load().port == 4301
    monkeypatch.delenv("MAATS_SERVER_CONFIG")
    monkeypatch.setattr(config, "DEFAULT_PATH", tmp_path / "none.toml")
    assert config.load() == config.Config()                                # the default file missing: every default
    path.write_text("[server\nport = 1", encoding="utf-8")
    with pytest.raises(config.ConfigError, match="not valid TOML"):
        config.load(path)


def test_secrets_come_from_the_environment_and_the_file_when_readable(tmp_path):
    path = tmp_path / "secrets.env"
    path.write_text('# made up\nMAATS_ONE="from the file"\nOTHER=not ours\nMAATS_TWO=file\n', encoding="utf-8")
    found = config.secrets(path, environ={"MAATS_TWO": "environment", "PATH": "x", "MAATS_SERVER_CONFIG": "y"})
    assert found == {"MAATS_ONE": "from the file", "MAATS_TWO": "environment"}
    assert config.secrets(tmp_path / "none.env", environ={}) == {}


async def test_the_program_listens_only_on_127_0_0_1(tmp_path, maps_folder):
    port = free_port()
    running = await app.start(make_settings(tmp_path, maps_folder, server={"port": port}))
    try:
        assert running.addresses() and all(address[0] == "127.0.0.1" for address in running.addresses())
        assert all(address[1] == port for address in running.addresses())
        async with aiohttp.ClientSession() as session:
            async with session.get(f"http://127.0.0.1:{port}/health") as answer:
                assert answer.status == 200
    finally:
        await running.stop()


async def test_start_refuses_a_port_outside_before_listening(tmp_path, maps_folder):
    settings = make_settings(tmp_path, maps_folder)
    object.__setattr__(settings, "port", 8080)          # as if the check in the settings were skipped
    with pytest.raises(config.ConfigError):
        await app.start(settings)


def test_main_refuses_bad_settings_in_plain_words(tmp_path):
    path = tmp_path / "server.toml"
    path.write_text('[server]\nhost = "0.0.0.0"\n', encoding="utf-8")
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    root = logging.getLogger()
    level, root_handlers = root.level, list(root.handlers)
    logging.getLogger("maats").addHandler(handler)
    try:
        assert app.main(["--config", str(path)]) == 2
    finally:                                            # leave logging as it was for the other tests
        logging.getLogger("maats").removeHandler(handler)
        for extra in set(root.handlers) - set(root_handlers):
            root.removeHandler(extra)
        root.setLevel(level)
    assert "cannot start: the program listens only on 127.0.0.1" in stream.getvalue()


def test_a_settings_file_named_but_missing_is_refused(tmp_path, monkeypatch):
    """A slip in --config or $MAATS_SERVER_CONFIG never quietly means every default."""
    with pytest.raises(config.ConfigError, match="named is not there"):
        config.load(tmp_path / "typo.toml")
    monkeypatch.setenv("MAATS_SERVER_CONFIG", str(tmp_path / "typo.toml"))
    with pytest.raises(config.ConfigError, match="named is not there"):
        config.load()
    monkeypatch.delenv("MAATS_SERVER_CONFIG")
    root = logging.getLogger()
    level, root_handlers = root.level, list(root.handlers)
    try:
        assert app.main(["--config", str(tmp_path / "typo.toml")]) == 2
    finally:                                            # leave logging as it was for the other tests
        for extra in set(root.handlers) - set(root_handlers):
            root.removeHandler(extra)
        root.setLevel(level)
