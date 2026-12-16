"""MAATS's web address file and its change steps (server/deploy/caddy_change.py; docs/SERVER.md, "The web
address"): the team's rules for a file in sites.d plus MAATS's stricter own, against good and bad made-up files,
and the steps in order with a made-up web front (no Caddy, no systemctl, no server). Every name is made up.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from serverkit import REPO

sys.path.insert(0, str(REPO / "server" / "deploy"))
import caddy_change  # noqa: E402

HOST = "maats.maps.example.org"
TEAM = ["team.example.org"]
TEMPLATE = (REPO / "server" / "deploy" / "maats.caddy.template").read_text(encoding="utf-8")
GOOD = caddy_change.fill(TEMPLATE, HOST)
DOCKER_NET = ".".join(["172", "18", "0", "2"])          # a Docker-network-shaped address, never written whole
OTHER_PRIVATE = ".".join(["10", "0", "0", "5"])


def problems(text: str) -> list[str]:
    return caddy_change.problems_of(text, [HOST], TEAM)


def test_the_filled_template_keeps_every_rule():
    assert problems(GOOD) == []
    assert "reverse_proxy 127.0.0.1:4300" in GOOD and "Strict-Transport-Security" in GOOD
    for word in ("log", "encode", "import", "{$"):
        assert word not in GOOD.replace("maats-caddy-change", "")


def site(inside: str, address: str = HOST) -> str:
    return f"{address} {{\n\t{inside}\n}}\n"


@pytest.mark.parametrize("text, why", [
    (site("reverse_proxy 127.0.0.1:4300", "team.example.org"), "names the team site's address"),
    (site("reverse_proxy 127.0.0.1:4300", "https://team.example.org:443/maats/*"), "names the team site's address"),
    (site("reverse_proxy 127.0.0.1:4300", "*.example.org"), "names the team site's address"),
    (site("reverse_proxy 127.0.0.1:4300", ":443"), "catch-all address"),
    (site("reverse_proxy 127.0.0.1:4300", "http://"), "catch-all address"),
    (site("reverse_proxy 127.0.0.1:4300", "maats.other.example.org"), "not exactly one of MAATS's names"),
    (site("reverse_proxy 127.0.0.1:4300", f"{HOST}:8443"), "not exactly one of MAATS's names"),
    (site("reverse_proxy 127.0.0.1:4300", f"{HOST}/path"), "not exactly one of MAATS's names"),
    (site("reverse_proxy 127.0.0.1:4300", f"{HOST}, {HOST.replace('maats.', 'www.')}"),
     "not exactly one of MAATS's names"),
    ("import /etc/caddy/other.caddy\n" + GOOD, "imports another file"),
    (site("import snippets"), "imports something inside a block"),
    (site("reverse_proxy {$UPSTREAM}"), "uses a {$...} placeholder"),
    ("{\n\temail someone@example.org\n}\n" + GOOD, "has a global options block"),
    (site("reverse_proxy 127.0.0.1:8000"), "outside MAATS's ports"),
    (site("reverse_proxy localhost:5432"), "outside MAATS's ports"),
    (site(f"reverse_proxy {DOCKER_NET}:8000"), "passes requests to a private address"),
    (site(f"reverse_proxy {OTHER_PRIVATE}:4300"), "passes requests to a private address"),
    (site("reverse_proxy {\n\t\tdynamic a\n\t}"), "uses dynamic upstreams"),
    (site("reverse_proxy 127.0.0.1:4300 127.0.0.1:4301"), "exactly one 127.0.0.1 port"),
    (site("reverse_proxy maats-backend:4300"), "exactly one 127.0.0.1 port"),
    (site("log"), "uses 'log' inside the site block"),
    (site("encode gzip"), "uses 'encode' inside the site block"),
    (site("file_server"), "uses 'file_server' inside the site block"),
    (site("header Server MAATS"), "the only header set is Strict-Transport-Security"),
    (GOOD + GOOD, "has 2 site blocks"),
    ("(common) {\n\theader X 1\n}\n" + GOOD, "defines a snippet"),
    (GOOD.replace("}", ""), "leaves a block open"),
    (site('reverse_proxy "127.0.0.1:4300'), "never ends"),
    (site("reverse_proxy <<END\n}\nteam.example.org {\nEND"), "exactly one 127.0.0.1 port"),
])
def test_a_file_that_breaks_a_rule_is_refused(text, why):
    found = problems(text)
    assert found and any(why in one for one in found), found


def test_a_quoted_brace_or_a_comment_hides_no_block():
    hidden = f'{HOST} {{\n\treverse_proxy 127.0.0.1:4300 # }} team.example.org {{\n\theader Strict-Transport-Security "}}"\n}}\n'
    assert problems(hidden) == []


@pytest.mark.parametrize("name, ok", [
    ("maats.maps.example.org", True), ("MAATS.Example.org", True), ("maats.example.org.", True),
    ("example.org", False), ("www.maats.example.org", False), ("maats", False), ("maats.*.example.org", False),
    ("maats." + ".".join(["198", "51", "100", "7"]), False), ("maats.exa mple.org", False),
    ("maats.-bad.example.org", False)])
def test_the_web_address_must_be_a_maats_host_name(name, ok):
    if ok:
        assert caddy_change.check_host(name).startswith("maats.")
    else:
        with pytest.raises(caddy_change.Refused):
            caddy_change.check_host(name)


def test_the_template_names_the_host_once_and_nothing_private():
    assert TEMPLATE.count(caddy_change.PLACEHOLDER) == 1
    with pytest.raises(caddy_change.Refused):
        caddy_change.fill(TEMPLATE + caddy_change.PLACEHOLDER, HOST)


# --- the steps -------------------------------------------------------------------------------------------------

SLOT = caddy_change.SLOT_IMPORT
TEAM_CADDYFILE = f"team.example.org {{\n\treverse_proxy 127.0.0.1:3000\n}}\n\n{SLOT}\n"


class FakeFront:
    """A made-up web front: `caddy validate` passes unless told otherwise, and every command is recorded."""

    def __init__(self, sites: Path, caddyfile: Path, *, scratch_ok=True, whole_ok=True, reload_ok=True,
                 team_free=True, drop_slot_on_reload=False):
        self.sites, self.caddyfile = sites, caddyfile
        self.scratch_ok, self.whole_ok, self.reload_ok = scratch_ok, whole_ok, reload_ok
        self.free = team_free
        self.drop_slot_on_reload = drop_slot_on_reload
        self.ran: list[str] = []
        self.scratch_seen = ""

    def validate(self, config: Path) -> bool:
        if config == self.caddyfile:
            self.ran.append("validate whole")
            live = self.sites / "maats.caddy"
            return self.whole_ok if live.exists() else True
        self.ran.append("validate scratch")
        self.scratch_seen = config.read_text(encoding="utf-8")
        return self.scratch_ok

    def reload(self) -> bool:
        self.ran.append("reload")
        if self.drop_slot_on_reload:
            self.caddyfile.write_text(self.caddyfile.read_text().replace(SLOT, ""), encoding="utf-8")
        return self.reload_ok

    def team_free(self) -> bool:
        self.ran.append("team check")
        return self.free


@pytest.fixture
def front(tmp_path):
    sites = tmp_path / "sites.d"
    sites.mkdir()
    (sites / "00-readme.caddy").write_text("# the team's read-me\n", encoding="utf-8")
    caddyfile = tmp_path / "Caddyfile"
    caddyfile.write_text(TEAM_CADDYFILE, encoding="utf-8")
    return sites, caddyfile


def change(front, fake, text=GOOD):
    sites, caddyfile = front
    return caddy_change.change(text, hosts=[HOST], team_hosts=TEAM, runner=fake, sites=sites, caddyfile=caddyfile)


def test_the_steps_in_order(front):
    sites, caddyfile = front
    fake = FakeFront(sites, caddyfile)
    assert "in place and live" in change(front, fake)
    assert fake.ran == ["team check", "validate scratch", "validate whole", "reload"]
    assert (sites / "maats.caddy").read_text(encoding="utf-8") == GOOD
    assert not (sites / "maats.caddy.new").exists()
    assert SLOT not in fake.scratch_seen and f"import {sites / 'maats.caddy.new'}" in fake.scratch_seen
    assert "team.example.org" in fake.scratch_seen                   # the team's own blocks are in the scratch copy
    assert caddyfile.read_text(encoding="utf-8") == TEAM_CADDYFILE   # never changed
    assert (sites / "00-readme.caddy").read_text(encoding="utf-8") == "# the team's read-me\n"


def test_a_file_that_breaks_the_rules_changes_nothing(front):
    sites, caddyfile = front
    fake = FakeFront(sites, caddyfile)
    with pytest.raises(caddy_change.Refused, match="breaks the rules"):
        change(front, fake, site("reverse_proxy 127.0.0.1:8000"))
    assert fake.ran == [] and sorted(path.name for path in sites.iterdir()) == ["00-readme.caddy"]


def test_a_team_job_running_changes_nothing(front):
    sites, caddyfile = front
    fake = FakeFront(sites, caddyfile, team_free=False)
    with pytest.raises(caddy_change.Refused, match="team job"):
        change(front, fake)
    assert fake.ran == ["team check"] and not (sites / "maats.caddy").exists()


def test_the_scratch_check_failing_deletes_the_new_file(front):
    sites, caddyfile = front
    fake = FakeFront(sites, caddyfile, scratch_ok=False)
    with pytest.raises(caddy_change.Refused, match="on its own"):
        change(front, fake)
    assert fake.ran == ["team check", "validate scratch"]
    assert sorted(path.name for path in sites.iterdir()) == ["00-readme.caddy"]


def test_the_whole_check_failing_removes_the_new_file_at_once(front):
    sites, caddyfile = front
    fake = FakeFront(sites, caddyfile, whole_ok=False)
    with pytest.raises(caddy_change.Refused, match="undone at once"):
        change(front, fake)
    assert "reload" not in fake.ran and not (sites / "maats.caddy").exists()


def test_the_whole_check_failing_puts_the_old_file_back(front):
    sites, caddyfile = front
    (sites / "maats.caddy").write_text(GOOD, encoding="utf-8")
    newer = GOOD.replace("4300", "4301")
    fake = FakeFront(sites, caddyfile, whole_ok=False)
    fake.validate_whole_calls = 0
    real = fake.validate

    def validate(config):                              # the new file fails the whole check, the old one passes
        if config == caddyfile:
            fake.ran.append("validate whole")
            return "4301" not in (sites / "maats.caddy").read_text(encoding="utf-8")
        return real(config)
    fake.validate = validate
    with pytest.raises(caddy_change.Refused, match="undone at once"):
        change(front, fake, newer)
    assert (sites / "maats.caddy").read_text(encoding="utf-8") == GOOD and "reload" not in fake.ran


def test_a_slot_that_is_off_is_said_and_nothing_is_changed(front):
    sites, caddyfile = front
    caddyfile.write_text(TEAM_CADDYFILE.replace(SLOT, ""), encoding="utf-8")
    fake = FakeFront(sites, caddyfile)
    with pytest.raises(caddy_change.Refused, match="slot for other apps is off"):
        change(front, fake)
    assert not (sites / "maats.caddy").exists()


def test_a_slot_switched_off_meanwhile_is_said_after_the_reload(front):
    sites, caddyfile = front
    fake = FakeFront(sites, caddyfile, drop_slot_on_reload=True)
    assert "slot for other apps is off" in change(front, fake)


def test_removing_the_file(front):
    sites, caddyfile = front
    (sites / "maats.caddy").write_text(GOOD, encoding="utf-8")
    fake = FakeFront(sites, caddyfile)
    assert "removed" in caddy_change.change(None, hosts=[], team_hosts=TEAM, runner=fake, sites=sites,
                                            caddyfile=caddyfile)
    assert not (sites / "maats.caddy").exists() and fake.ran == ["team check", "validate whole", "reload"]


def test_the_real_runner_reloads_and_never_restarts():
    source = (REPO / "server" / "deploy" / "caddy_change.py").read_text(encoding="utf-8")
    assert '"reload", "caddy"' in source
    assert "restart" not in source.replace("never `systemctl restart caddy`", "")
    assert "shell=True" not in source


def test_the_check_command(tmp_path, capsys):
    good = tmp_path / "maats.caddy"
    good.write_text(GOOD, encoding="utf-8")
    assert caddy_change.main(["--check", str(good), "--host", HOST, "--team-host", TEAM[0]]) == 0
    bad = tmp_path / "bad.caddy"
    bad.write_text(site("reverse_proxy 127.0.0.1:8000"), encoding="utf-8")
    assert caddy_change.main(["--check", str(bad), "--host", HOST]) == 1
    assert "outside MAATS's ports" in capsys.readouterr().out


@pytest.mark.skipif(not hasattr(__import__("os"), "fchmod") or sys.platform == "win32", reason="POSIX file modes")
def test_the_file_is_644_whatever_roots_umask_is(tmp_path):
    import os
    old = os.umask(0o077)
    try:
        caddy_change.write_file(tmp_path / "maats.caddy", GOOD)
    finally:
        os.umask(old)
    assert oct((tmp_path / "maats.caddy").stat().st_mode & 0o777) == "0o644"
    assert (tmp_path / "maats.caddy").read_text(encoding="utf-8") == GOOD


def test_the_file_mode_is_set_after_it_is_opened():
    source = (REPO / "server" / "deploy" / "caddy_change.py").read_text(encoding="utf-8")
    body = source.split("def write_file", 1)[1].split("\ndef ", 1)[0]
    assert "os.fchmod(fd, 0o644)" in body and body.index("os.fchmod") < body.index("os.fdopen")
