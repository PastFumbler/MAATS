"""The owner's command (docs/SERVER.md, "The owner's command"): a key is printed once
and kept only as a fingerprint; keys, revoke, switching off and on, usage."""

from __future__ import annotations

import hashlib
import io
import logging
import os
import re
import subprocess
import sys

import pytest

from serverkit import REPO, bearer
from serverkit import clock, client, maps_folder, make_client, settings  # noqa: F401 (fixtures)
from server import accounts, admin
from server.app import Server

TILE = "/maps/v1/street/0/0/0.mvt"


def _settings_file(tmp_path, maps_folder) -> str:
    path = tmp_path / "server.toml"
    database = (tmp_path / "data" / "maats.db").as_posix()
    path.write_text(f'[server]\ndatabase = "{database}"\nstate = "{(tmp_path / "state").as_posix()}"\n'
                    f'[maps]\nfolder = "{maps_folder.as_posix()}"\n', encoding="utf-8")
    return str(path)


def _run(settings_file: str, *arguments: str) -> tuple[int, str]:
    out = io.StringIO()
    code = admin.run(["--config", settings_file, *arguments], out=out)
    return code, out.getvalue()


def test_new_key_is_printed_once_and_kept_only_as_a_fingerprint(tmp_path, maps_folder, caplog):
    caplog.set_level(logging.DEBUG)
    settings_file = _settings_file(tmp_path, maps_folder)
    assert _run(settings_file, "add-person", "Ada", "--owner") == (0, "Added Ada (the owner).\n")
    code, said = _run(settings_file, "new-key", "Ada", "--label", "Owner  laptop")
    assert code == 0
    keys = re.findall(r"mts_[A-Za-z0-9_-]+", said)
    assert len(keys) == 1 and accounts.SHAPE.fullmatch(keys[0])
    key = keys[0]
    assert said.splitlines()[0] == "Key 1 for Ada (Owner laptop):"
    assert "shown only this once" in said
    assert key not in caplog.text
    database = tmp_path / "data" / "maats.db"
    for path in database.parent.iterdir():
        assert key.encode() not in path.read_bytes()
    from server.store import Store
    store = Store(database)
    try:
        assert store.db.execute("SELECT fingerprint, ends FROM device").fetchall() == \
            [(hashlib.sha256(key.encode()).hexdigest(), key[-4:])]
    finally:
        store.close()
    code, listed = _run(settings_file, "keys")
    assert code == 0 and key not in listed and key[4:-4] not in listed
    assert re.match(rf"^\s+1  Ada  Owner laptop  \.\.\.{re.escape(key[-4:])}  scopes maps  made .* last used never  works$",
                    listed.strip("\n"))


async def test_the_printed_key_opens_the_maps_and_revoke_closes_them(tmp_path, maps_folder, aiohttp_client):
    settings_file = _settings_file(tmp_path, maps_folder)
    _run(settings_file, "add-person", "Bo")
    key = re.findall(r"mts_[A-Za-z0-9_-]+", _run(settings_file, "new-key", "Bo", "--label", "PC")[1])[0]
    from server import config
    server = Server(config.load(settings_file))
    client = await aiohttp_client(server.app())
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    assert _run(settings_file, "switch-off", "Bo") == (0, "Bo switched off.\n")
    assert (await client.get(TILE, headers=bearer(key))).status == 401
    assert "person switched off" in _run(settings_file, "keys", "Bo")[1]
    assert _run(settings_file, "switch-on", "Bo") == (0, "Bo switched on.\n")
    assert (await client.get(TILE, headers=bearer(key))).status == 200
    assert _run(settings_file, "revoke", "1") == (0, "Key 1 revoked.\n")      # at once: the program asks every time
    assert (await client.get(TILE, headers=bearer(key))).status == 401
    assert "revoked" in _run(settings_file, "keys")[1]


def test_usage(tmp_path, maps_folder):
    settings_file = _settings_file(tmp_path, maps_folder)
    _run(settings_file, "add-person", "Ada")
    _run(settings_file, "add-person", "Bo")
    _run(settings_file, "new-key", "Ada", "--label", "Laptop")
    from server.limits import day_of
    from server.store import Store
    import time
    store = Store(tmp_path / "data" / "maats.db")
    try:
        store.add_usage([(day_of(time.time()), 1, 12, 3_400_000)])
    finally:
        store.close()
    code, said = _run(settings_file, "usage")
    assert code == 0
    lines = said.splitlines()
    assert lines[0] == "Ada: today 12 requests, 3.4 MB; this month 12 requests, 3.4 MB"
    assert lines[1] == "Bo: today 0 requests, 0.0 MB; this month 0 requests, 0.0 MB"
    assert lines[2].startswith("Whole server this month: 3.4 MB of 200.00 GB (0.0%).")


def test_refusals_in_plain_words(tmp_path, maps_folder):
    settings_file = _settings_file(tmp_path, maps_folder)
    _run(settings_file, "add-person", "Ada")
    assert _run(settings_file, "add-person", "Ada") == (1, "Not done: there is already a person of that name.\n")
    assert _run(settings_file, "new-key", "Nobody", "--label", "x") == (1, "Not done: there is no person of that name.\n")
    assert _run(settings_file, "revoke", "99") == (1, "Not done: there is no key with that id.\n")
    assert _run(settings_file, "add-person", "<script>")[0] == 1
    assert _run(settings_file, "keys") == (0, "No keys.\n")
    bad = tmp_path / "bad.toml"
    bad.write_text("[server]\nport = 80\n", encoding="utf-8")
    code, said = _run(str(bad), "keys")
    assert code == 2 and "4300 to 4399" in said


def test_the_command_runs_as_a_module_and_as_a_file(tmp_path, maps_folder):
    settings_file = _settings_file(tmp_path, maps_folder)
    environment = {**os.environ, "PYTHONPATH": str(REPO)}
    made = subprocess.run([sys.executable, "-m", "server.admin", "--config", settings_file, "add-person", "Cy"],
                          capture_output=True, text=True, cwd=REPO, env=environment, timeout=60)
    assert made.returncode == 0 and made.stdout == "Added Cy.\n" and made.stderr == ""
    made = subprocess.run([sys.executable, str(REPO / "server" / "admin.py"), "--config", settings_file, "new-key",
                           "Cy", "--label", "Tablet"], capture_output=True, text=True, cwd=tmp_path, timeout=60)
    assert made.returncode == 0 and made.stderr == ""
    assert len(re.findall(r"mts_[A-Za-z0-9_-]{43}", made.stdout)) == 1


def test_it_refuses_to_run_as_root(tmp_path, maps_folder, monkeypatch):
    """As root it would make a database the program cannot write to."""
    settings_file = _settings_file(tmp_path, maps_folder)
    monkeypatch.setattr(os, "geteuid", lambda: 0, raising=False)
    code, said = _run(settings_file, "add-person", "Ada")
    assert code == 2 and "sudo -u maats" in said
    assert not (tmp_path / "data" / "maats.db").exists()


def test_a_label_with_control_characters_is_refused(tmp_path, maps_folder):
    settings_file = _settings_file(tmp_path, maps_folder)
    _run(settings_file, "add-person", "Ada")
    code, said = _run(settings_file, "new-key", "Ada", "--label", "Laptop\x1b[2J")
    assert code == 1 and said == "Not done: a label may not hold control characters.\n"
    assert _run(settings_file, "keys") == (0, "No keys.\n")


@pytest.mark.skipif(os.name != "posix", reason="file modes are a Linux matter")
def test_the_database_is_readable_by_its_own_user_only(tmp_path, maps_folder):
    import stat
    settings_file = _settings_file(tmp_path, maps_folder)
    _run(settings_file, "add-person", "Ada")
    for path in (tmp_path / "data").iterdir():
        assert stat.S_IMODE(path.stat().st_mode) & 0o077 == 0, path.name
