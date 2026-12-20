"""The install kit (server/deploy/; docs/SERVER.md, "The install kit"): the units and their limits, the sudo
rules, the release switch, the team check, the deploy script's SSH options, and that nothing in the kit touches
the team's things. Read as text on any PC; the parts that need Linux (bash, the install into a made-up root
folder, the team check against a real held lock) run only there.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from serverkit import REPO

KIT = REPO / "server" / "deploy"
UNITS = ("maats.slice", "maats-server.service", "maats-packs@.service")
SCRIPTS = ("install.sh", "maats-release", "maats-team-busy")
LF_ONLY = (*UNITS, *SCRIPTS, "maats.sudoers", "maats.caddy.template", "server.toml", "caddy_change.py",
           "check_bundle.py", "deploy.ps1")
on_linux = pytest.mark.skipif(sys.platform == "win32" or shutil.which("bash") is None,
                              reason="needs Linux and bash (the server's own shell)")


def text(name: str) -> str:
    return (KIT / name).read_text(encoding="utf-8")


def code_lines(name: str) -> list[str]:
    """The lines of a kit file that are not comments."""
    return [line for line in text(name).splitlines() if line.strip() and not line.lstrip().startswith("#")]


def settings_of(name: str) -> dict[str, list[str]]:
    found: dict[str, list[str]] = {}
    for line in code_lines(name):
        if "=" in line and not line.startswith("["):
            key, value = line.split("=", 1)
            found.setdefault(key.strip(), []).append(value.strip())
    return found


def test_the_kit_is_complete():
    names = sorted(path.name for path in KIT.iterdir() if path.is_file())
    assert names == sorted(["bundle.py", "caddy_change.py", "check_bundle.py", "deploy.ps1", "install.sh",
                            "maats-packs@.service", "maats-release", "maats-server.service", "maats-team-busy",
                            "maats.caddy.template", "maats.slice", "maats.sudoers", "server.toml",
                            *[one for one in ("requirements.lock", "pmtiles.lock") if (KIT / one).exists()]])


@pytest.mark.parametrize("name", LF_ONLY)
def test_shell_scripts_units_and_server_files_have_lf_line_ends_only(name):
    raw = (KIT / name).read_bytes()
    assert b"\r" not in raw and raw.endswith(b"\n")
    assert raw.isascii(), "plain ASCII only (Windows PowerShell 5 and old shells read it the same)"


@pytest.mark.parametrize("name", SCRIPTS)
def test_the_shell_scripts_are_strict_bash(name):
    lines = text(name).splitlines()
    assert lines[0] == "#!/bin/bash" and "set -euo pipefail" in lines
    assert any(line.startswith("export PATH=/usr/sbin:/usr/bin:/sbin:/bin") for line in lines)


# --- units -----------------------------------------------------------------------------------------------------

def test_every_maats_unit_is_in_the_maats_slice_and_runs_as_maats():
    for name in UNITS[1:]:
        found = settings_of(name)
        assert found["Slice"] == ["maats.slice"] and found["User"] == ["maats"] and found["Group"] == ["maats"]
        assert found["UMask"] == ["0077"]
        assert found["NoNewPrivileges"] == ["yes"] and found["ProtectSystem"] == ["strict"]
        assert found["CapabilityBoundingSet"] == [""] and found["ProtectHome"] == ["yes"]
        assert "DynamicUser" not in found and "SupplementaryGroups" not in found


def test_the_slice_caps_all_of_maats_together():
    found = settings_of("maats.slice")
    assert {key: found[key] for key in ("CPUWeight", "CPUQuota", "MemoryHigh", "MemoryMax", "IOWeight", "TasksMax")} \
        == {"CPUWeight": ["20"], "CPUQuota": ["200%"], "MemoryHigh": ["1536M"], "MemoryMax": ["2G"],
            "IOWeight": ["20"], "TasksMax": ["256"]}


def test_the_server_units_limits_and_hardening():
    found = settings_of("maats-server.service")
    for key, value in {"CPUWeight": "20", "CPUQuota": "200%", "MemoryHigh": "1536M", "MemoryMax": "2G",
                       "TasksMax": "256", "Nice": "5", "IOWeight": "20", "IOReadBandwidthMax": "/opt/maats 60M",
                       "Restart": "always", "RestartSec": "5", "WantedBy": "multi-user.target",
                       "ReadWritePaths": "/opt/maats/data /opt/maats/state",
                       "RestrictAddressFamilies": "AF_INET AF_INET6 AF_UNIX", "IPAddressDeny": "any",
                       "IPAddressAllow": "localhost", "PrivateTmp": "yes", "PrivateDevices": "yes",
                       "ConditionPathExists": "/opt/maats/current/venv/bin/python"}.items():
        assert found[key] == [value], key
    assert found["ExecStart"] == ["/opt/maats/current/venv/bin/python -B -E -s -u -m server.app --config"
                                  " /opt/maats/server.toml"]
    assert found["EnvironmentFile"] == ["-/opt/maats/secrets.env"]


def test_the_map_job_unit_is_gentler_checks_the_team_first_and_never_runs_on_a_timer():
    found = settings_of("maats-packs@.service")
    for key, value in {"Nice": "19", "CPUWeight": "10", "CPUQuota": "100%", "MemoryMax": "1G",
                       "IOSchedulingClass": "idle", "IOReadBandwidthMax": "/opt/maats 40M",
                       "IOWriteBandwidthMax": "/opt/maats 40M", "Type": "oneshot",
                       "ReadWritePaths": "/opt/maats/maps /opt/maats/state",
                       "ExecStartPre": "+/usr/local/sbin/maats-team-busy",
                       "Environment": "MAATS_TEAM_CHECKED=1", "TimeoutStartSec": "6h",
                       "ProtectProc": "invisible", "RemoveIPC": "yes"}.items():
        assert found[key] == [value], key
    assert found["ExecStart"][0].endswith("-m server.fetch_maps %i --config /opt/maats/server.toml")
    assert "[Install]" not in text("maats-packs@.service")
    assert not list(KIT.glob("*.timer"))


def test_the_map_job_reaches_only_the_internet_never_this_machine_or_private_networks():
    found = settings_of("maats-packs@.service")
    deny = found["IPAddressDeny"][0].split()
    for kept_out in ("localhost", "link-local", "multicast", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                     "100.64.0.0/10", "fc00::/7"):
        assert kept_out in deny, kept_out
    assert found["IPAddressAllow"] == ["127.0.0.53/32 127.0.0.54/32"]       # the local name lookup only


def test_the_program_listens_only_on_this_machine():
    assert re.search(r'^host = "127\.0\.0\.1"$', text("server.toml"), re.M)
    assert re.search(r"^port = 43\d\d$", text("server.toml"), re.M)
    assert "127.0.0.1:4300" in text("maats.caddy.template")


def test_the_server_holds_only_the_maps_and_their_keys():
    """The owner's scope: no backup job, no off-site copy, nothing about ships, planes or history."""
    words = re.compile(r"rclone|backblaze|\bb2\b|maats-backup|/opt/maats/backups|backup job|collector|vessel|"
                       r"aircraft|favourite|history", re.I)
    for path in [*(one for one in KIT.iterdir() if one.is_file()), REPO / "server" / "fetch_maps.py"]:
        found = [line for line in path.read_text(encoding="utf-8").splitlines() if words.search(line)]
        assert not found, f"{path.name}: {found}"


# --- sudo ------------------------------------------------------------------------------------------------------

EXPECTED_SUDO = {
    "/usr/local/sbin/maats-release ^[0-9a-f]{12}$",
    '/usr/local/sbin/maats-team-busy ""',
    "/usr/bin/systemctl restart maats-server.service",
    *(f"/usr/bin/systemctl --no-block start maats-packs@{one}.service" for one in ("satellite", "street", "all")),
    *(f"/usr/bin/systemctl stop maats-packs@{one}.service" for one in ("satellite", "street", "all")),
    *(f"/usr/bin/journalctl --no-pager -n 40 -o short-iso -u maats-packs@{one}.service"
      for one in ("satellite", "street", "all")),
}


def test_the_sudo_rules_are_exact_lines_only():
    rules = [line for line in code_lines("maats.sudoers") if not line.startswith("Defaults")]
    commands = set()
    for line in rules:
        found = re.fullmatch(r"maats-deploy ALL=\(root\) NOPASSWD: (.+)", line)
        assert found, line
        commands.add(found.group(1))
    assert commands == EXPECTED_SUDO and len(rules) == len(EXPECTED_SUDO)
    for command in commands:
        assert "*" not in command and "status" not in command and "ALL" not in command
        assert not command.startswith("/usr/bin/journalctl") or "--no-pager" in command
        assert "caddy" not in command and "team-site" not in command
    assert [line for line in code_lines("maats.sudoers") if line.startswith("Defaults")] == [
        "Defaults:maats-deploy env_reset, !setenv"]


# --- the release switch and the team check ------------------------------------------------------------------------

def joined(lines: list[str]) -> list[str]:
    """Shell lines with their "\\" continuations joined."""
    out, held = [], ""
    for line in lines:
        if line.rstrip().endswith("\\"):
            held += line.rstrip()[:-1] + " "
            continue
        out.append(held + line)
        held = ""
    return out


def test_the_release_switch_never_runs_uploaded_code_as_root():
    lines = joined(code_lines("maats-release"))
    assert 'id=$1' in lines and any("^[0-9a-f]{12}$" in line for line in lines)
    root_may = ("rm ", "install -d", "chown ", "chmod ", "mv ", "if [[ -n $(find", "[[ -f $bundle")
    for line in lines:
        words = line.strip()
        if "$build" in words and not words.startswith(("build=", "as_maats", "systemd-run")) \
                and not words.startswith(root_may) and "HOME=\"$build\"" not in words:
            pytest.fail(f"root touches the uploaded release outside the allowed steps: {words}")
        if ("python" in words.lower() and "$build/" in words) or re.search(r"\bpip\b", words) or "tar -x" in words:
            assert words.startswith("as_maats") or words.startswith("--") or "PIP_" in words, words
    pip = " ".join(line.strip() for line in lines if "pip install" in line or "--only-binary" in line)
    for option in ("--no-index", "--require-hashes", "--only-binary=:all:", "--no-deps", "--find-links"):
        assert option in pip
    assert "$TEAM_BUSY" in text("maats-release") and "flock -n 9" in text("maats-release")


def test_every_step_as_maats_is_a_contained_unit_that_ends_with_its_processes():
    lines = joined(code_lines("maats-release"))
    run = next(line for line in lines if line.strip().startswith("systemd-run"))
    for option in ("--wait", "--pipe", "--collect", "--uid=maats", "--gid=maats", "--slice=maats.slice",
                   "-p NoNewPrivileges=yes", "-p ProtectSystem=strict", '-p "ReadWritePaths=$build"',
                   "-p IPAddressDeny=any", "-p PrivateTmp=yes", "/usr/bin/env -i"):
        assert option in run, option
    assert "runuser" not in "\n".join(lines)
    # The bundle is checked with root's own copy of the check (from the kit), never the bundle's own.
    assert "CHECK_BUNDLE=/usr/local/share/maats/check_bundle.py" in lines
    assert any(line.strip().startswith('as_maats "$PYTHON" -I "$CHECK_BUNDLE" "$build"') for line in lines)
    assert "server/deploy/check_bundle.py" not in "\n".join(lines)


def test_the_finished_release_is_shut_to_maats_before_it_is_looked_at_and_then_readable_by_maats():
    lines = [line.strip() for line in joined(code_lines("maats-release"))]
    lock_out = lines.index('chown --no-dereference root:root -- "$build"')
    assert lines[lock_out + 1] == 'chmod 0700 -- "$build"'
    links = next(at for at, line in enumerate(lines) if "-links +1" in line)
    hand_over = lines.index('chown -R --no-dereference root:maats -- "$build"')
    assert lock_out < links < hand_over
    # Folders 750 and files 640 (750 for programs), root:maats: the service (user maats) can enter and read it.
    assert lines[hand_over + 1] == 'chmod -R u=rwX,g=rX,o=,ug-s,-t -- "$build"'
    assert not [line for line in lines if line.startswith("chmod -R") and "g=rX" not in line]


def test_the_team_check_only_looks_never_opens_or_takes_the_lock():
    source = text("maats-team-busy")
    lines = code_lines("maats-team-busy")
    assert 'TEAM_LOCK=/opt/team-site/state/op.lock' in lines
    uses = [line for line in lines if "$TEAM_LOCK" in line]
    assert all(re.search(r"\[\[ ! -e \$TEAM_LOCK \]\]|stat -L -c", line) for line in uses), uses
    assert "flock" not in "\n".join(lines) and "/proc/locks" in source
    assert not re.search(r"(>|<|cat |touch |exec \d)\s*\"?\$TEAM_LOCK", source)


# --- nothing of the team's ---------------------------------------------------------------------------------------

NEVER = [
    (r"/opt/team-site", "the team's folder"),
    (r"team-site-", "the team's units and tools"),
    (r"\bufw\b|iptables|\bnft\b", "the firewall"),
    (r"/etc/docker|docker (run|exec|compose|image|rm|stop|start|pull)|usermod[^\n]*-a?G[^\n]*docker|gpasswd",
     "Docker"),
    (r"/etc/ssh|sshd|fail2ban", "the SSH and fail2ban files"),
    (r"/etc/apt|unattended-upgrades|apt-mark|add-apt-repository", "the apt settings"),
    (r"/etc/hosts", "/etc/hosts"),
    (r"restart caddy|stop caddy|caddy restart|Caddyfile\.team-only|00-readme", "the team's web front"),
    (r"\breboot\b|shutdown -r", "a reboot"),
]


@pytest.mark.parametrize("name", ["install.sh", "maats-release", "maats-team-busy", "caddy_change.py", "deploy.ps1",
                                  "bundle.py", "check_bundle.py", *UNITS, "maats.sudoers"])
def test_nothing_in_the_kit_touches_the_teams_things(name):
    lines = code_lines(name)
    if name.endswith(".py"):
        source = text(name)
        body = source.split('"""', 2)[2] if source.lstrip().startswith(("#!", '"""')) else source
        lines = [line for line in body.splitlines() if not line.lstrip().startswith("#")]
    for line in lines:
        for pattern, what in NEVER:
            if name == "maats-team-busy" and what == "the team's folder" and line.startswith("TEAM_LOCK="):
                continue
            assert not re.search(pattern, line), f"{name} touches {what}: {line.strip()}"


def test_install_only_reads_roots_login_keys_and_writes_only_the_deploy_users():
    lines = code_lines("install.sh")
    for line in lines:
        if "root_keys" in line and not line.startswith("root_keys="):
            assert re.search(r"grep|\[\[ -r", line) and ">" not in line.replace("-->", ""), line
    writes = [line for line in lines if "authorized_keys" in line and (">" in line or "mv " in line)]
    assert writes and all("/home/maats-deploy/.ssh/" in line for line in writes)
    assert "printf 'restrict %s\\n' \"$key_line\"" in text("install.sh")
    assert "visudo -cf" in text("install.sh") and "/etc/sudoers.d/maats" in text("install.sh")
    assert "python3.12-venv" in text("install.sh")


def test_install_never_follows_a_link_in_a_folder_maats_owns():
    lines = code_lines("install.sh")
    body = "\n".join(lines[lines.index("folder() {   # folder <path> <owner> <group> <mode>"):][:7])
    assert '[[ -L $P$1 ]] && fail' in body and 'sys chown -h "$2:$3" "$P$1"' in body
    assert body.index("[[ -L $P$1 ]]") < body.index("mkdir -p") < body.index("chown -h") < body.index("chmod")
    made = [line.split()[1] for line in lines if line.startswith("folder /")]
    # Only folders whose parent is root's: a folder inside one that maats owns is made by maats itself.
    assert "/opt/maats/maps/incoming" not in made
    for path in made:
        parent = path.rsplit("/", 1)[0]
        assert parent in ("/opt", "/opt/maats", "/home", "/home/maats-deploy", "/usr/local/share"), path


def test_install_refuses_users_in_groups_as_good_as_root_and_checks_the_whole_sudo_setup():
    source = text("install.sh")
    found = re.search(r"grep -qxE '([^']+)'", source)
    assert set(found.group(1).split("|")) >= {"root", "docker", "sudo", "admin", "wheel", "adm", "systemd-journal",
                                              "lxd", "disk", "shadow"}
    lines = code_lines("install.sh")
    moved = next(at for at, line in enumerate(lines) if line.startswith('mv -f -- "$P/etc/sudoers.d/.maats.new"'))
    assert any("visudo -c >/dev/null ||" in line and "rm -f -- /etc/sudoers.d/maats" in line
               for line in lines[moved:])
    assert 'install -m 0644 -- "$KIT/check_bundle.py" "$P/usr/local/share/maats/check_bundle.py"' in lines


# --- the PC side --------------------------------------------------------------------------------------------------

SSH_OPTIONS = ["-F", "none", "-i", "IdentitiesOnly=yes", "IdentityAgent=none", "BatchMode=yes",
               "UserKnownHostsFile=", "StrictHostKeyChecking=yes"]


def test_every_ssh_and_scp_uses_only_the_maats_key_and_never_retries():
    source = text("deploy.ps1")
    for option in SSH_OPTIONS:
        assert re.search(rf"['\"]{re.escape(option)}", source), option
    calls = re.findall(r"& (ssh|scp)\.exe @(\w+)", source)
    assert sorted(calls) == [("scp", "arguments"), ("ssh", "arguments")]
    assert source.count("@(Get-SshOptions $S $User)") == 2
    assert "\"GlobalKnownHostsFile=$($S.Known)\"" in source
    assert "git -c core.autocrlf=false -c core.eol=lf -C $Repo archive" in source
    assert not re.search(r"\bwhile\b|\bfor\s*\(|Start-Sleep|-Retry", source)
    assert not re.search(r"Set-Content|Out-File|Add-Content|WriteAllText|New-Item[^\n]*server\.json", source)


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell") is None, reason="Windows PowerShell")
@pytest.mark.parametrize("action, extra, users", [
    ("ship", [], ["maats-deploy"]), ("install", [], ["root"]), ("fetch-maps", ["-Maps", "satellite"], ["maats-deploy"]),
    ("status", [], ["maats-deploy"]), ("web-address", [], ["root"])])
def test_the_deploy_script_dry_run_shows_the_exact_options(tmp_path, action, extra, users):
    settings = tmp_path / "server.json"
    key = tmp_path / "maats-key"
    key.write_text("made up, not a key\n", encoding="ascii")
    (tmp_path / "maats-key.pub").write_text("ssh-ed25519 AAAAmadeup made-up\n", encoding="ascii")
    (tmp_path / "known_hosts").write_text("# made up\n", encoding="ascii")
    settings.write_text('{"host": "maps-host.example.org", "key": "%s", "web_host": "maats.maps.example.org",'
                        ' "team_hosts": ["team.example.org"]}' % str(key).replace("\\", "\\\\"), encoding="utf-8")
    done = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(KIT / "deploy.ps1"),
                           action, *extra, "-DryRun", "-SettingsFile", str(settings)],
                          capture_output=True, text=True, timeout=120, cwd=REPO)
    assert done.returncode == 0, done.stdout + done.stderr
    would = [line for line in done.stdout.splitlines() if line.startswith("WOULD RUN: ssh") or
             line.startswith("WOULD RUN: scp")]
    assert would
    for line in would:
        for option in ("-F none", f"-i {key}", "-o IdentitiesOnly=yes", "-o IdentityAgent=none", "-o BatchMode=yes",
                       f"-o UserKnownHostsFile={tmp_path / 'known_hosts'}", "-o StrictHostKeyChecking=yes",
                       f"-o GlobalKnownHostsFile={tmp_path / 'known_hosts'}", "-o ConnectionAttempts=1"):
            assert option in line, (option, line)
        assert any(f"{user}@maps-host.example.org" in line for user in users), line
    if action == "web-address":
        assert "--host maats.maps.example.org --team-host team.example.org" in would[-1]
    if action in ("install", "web-address"):
        assert 'WARNING: no "root_key"' in done.stdout
    if action == "ship":
        assert "sha256sum -c --quiet --strict" in would[-1]
        assert would[-1].index("sha256sum") < would[-1].index("sudo -n /usr/local/sbin/maats-release")
    if action == "status":
        for one in ("satellite", "street", "all"):
            assert f"sudo -n /usr/bin/journalctl --no-pager -n 40 -o short-iso -u maats-packs@{one}.service" in would[-1]
    assert not (tmp_path / "server.json.bak").exists() and settings.read_text(encoding="utf-8").startswith('{"host"')


def made_up_settings(tmp_path, **extra) -> Path:
    import json
    key = tmp_path / "maats-key"
    key.write_text("made up, not a key\n", encoding="ascii")
    (tmp_path / "maats-key.pub").write_text("ssh-ed25519 AAAAmadeup made-up\n", encoding="ascii")
    (tmp_path / "known_hosts").write_text("# made up\n", encoding="ascii")
    settings = tmp_path / "server.json"
    settings.write_text(json.dumps({"host": "maps-host.example.org", "key": str(key), **extra}), encoding="utf-8")
    return settings


def deploy(settings: Path, *arguments: str, env: dict | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(KIT / "deploy.ps1"),
                           *arguments, "-DryRun", "-SettingsFile", str(settings)],
                          capture_output=True, text=True, timeout=120, cwd=REPO, env=env)


windows_powershell = pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell") is None,
                                        reason="Windows PowerShell")


@windows_powershell
def test_a_separate_root_key_is_used_for_root_only(tmp_path):
    root_key = tmp_path / "maats-root-key"
    root_key.write_text("another made-up key\n", encoding="ascii")
    settings = made_up_settings(tmp_path, root_key=str(root_key), web_host="maats.maps.example.org")
    for action, user, key in (("install", "root", root_key), ("web-address", "root", root_key),
                              ("ship", "maats-deploy", tmp_path / "maats-key"),
                              ("status", "maats-deploy", tmp_path / "maats-key")):
        done = deploy(settings, action)
        assert done.returncode == 0, done.stdout + done.stderr
        assert "WARNING" not in done.stdout
        ssh = [line for line in done.stdout.splitlines() if line.startswith("WOULD RUN: ssh")]
        assert ssh and all(f"-i {key} " in line and f"{user}@maps-host" in line for line in ssh), (action, ssh)
    # install sends the deploy key's public half for the deploy user, over root's own key.
    done = deploy(settings, "install")
    scp = [line for line in done.stdout.splitlines() if line.startswith("WOULD RUN: scp")]
    assert any(f"{tmp_path / 'maats-key.pub'} root@" in line and f"-i {root_key} " in line for line in scp)


@windows_powershell
def test_the_same_key_twice_is_refused(tmp_path):
    copy = tmp_path / "copy-of-the-key"
    copy.write_text("made up, not a key\n", encoding="ascii")
    for root_key in (tmp_path / "maats-key", copy):
        done = deploy(made_up_settings(tmp_path, root_key=str(root_key)), "install")
        assert done.returncode == 1 and "must be two different keys" in done.stdout and "WOULD RUN" not in done.stdout


def test_the_deploy_script_uses_no_command_a_module_path_can_hide():
    # Windows PowerShell started from PowerShell 7 inherits 7's module path, where Get-FileHash and the other
    # commands of Microsoft.PowerShell.Utility's script part may not load (the online test machine does that).
    lines = (KIT / "deploy.ps1").read_text(encoding="ascii").splitlines()
    text = "\n".join(line for line in lines if not line.lstrip().startswith("#"))
    for name in ("Get-FileHash", "New-TemporaryFile", "New-Guid", "Format-Hex", "Import-PowerShellDataFile"):
        assert name not in text, name


@windows_powershell
def test_the_key_check_works_when_the_module_path_is_powershell_7s(tmp_path):
    # A Microsoft.PowerShell.Utility first on the path that cannot load in Windows PowerShell, as PowerShell 7's.
    broken = tmp_path / "modules" / "Microsoft.PowerShell.Utility" / "7.4.6"
    broken.mkdir(parents=True)
    (broken / "Microsoft.PowerShell.Utility.psd1").write_text(
        "@{ ModuleVersion = '7.4.6'; GUID = '1da87e53-152b-403e-98dc-74d7b4d63d59'; PowerShellVersion = '3.0'\n"
        "   CompatiblePSEditions = @('Core'); NestedModules = 'Microsoft.PowerShell.Commands.Utility.dll'\n"
        "   FunctionsToExport = @(); CmdletsToExport = @('Get-FileHash') }\n", encoding="ascii")
    system = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "Modules"
    env = {**os.environ, "PSModulePath": f"{tmp_path / 'modules'};{system}"}
    root_key = tmp_path / "maats-root-key"
    root_key.write_text("another made-up key\n", encoding="ascii")
    done = deploy(made_up_settings(tmp_path, root_key=str(root_key)), "status", env=env)
    assert done.returncode == 0 and "WOULD RUN: ssh" in done.stdout, done.stdout + done.stderr
    copy = tmp_path / "copy-of-the-key"
    copy.write_text("made up, not a key\n", encoding="ascii")
    done = deploy(made_up_settings(tmp_path, root_key=str(copy)), "status", env=env)
    assert done.returncode == 1 and "must be two different keys" in done.stdout, done.stdout + done.stderr


@windows_powershell
def test_stop_maps_without_a_choice_stops_every_map_job(tmp_path):
    settings = made_up_settings(tmp_path)
    done = deploy(settings, "stop-maps")
    assert done.returncode == 0, done.stdout + done.stderr
    line = next(line for line in done.stdout.splitlines() if line.startswith("WOULD RUN: ssh"))
    for one in ("satellite", "street", "all"):
        assert f"sudo -n /usr/bin/systemctl stop maats-packs@{one}.service" in line
    done = deploy(settings, "stop-maps", "-Maps", "street")
    line = next(line for line in done.stdout.splitlines() if line.startswith("WOULD RUN: ssh"))
    assert "maats-packs@street.service" in line and "maats-packs@satellite.service" not in line


@windows_powershell
def test_a_commit_that_is_not_there_gets_the_plain_sentence(tmp_path):
    done = deploy(made_up_settings(tmp_path), "ship", "-Commit", "no-such-commit-made-up")
    assert done.returncode == 1 and "FAILED: no commit called no-such-commit-made-up" in done.stdout
    assert "RemoteException" not in done.stdout + done.stderr and "WOULD RUN" not in done.stdout


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell") is None, reason="Windows PowerShell")
def test_the_deploy_script_refuses_without_the_known_host_key(tmp_path):
    key = tmp_path / "maats-key"
    key.write_text("made up\n", encoding="ascii")
    settings = tmp_path / "server.json"
    settings.write_text('{"host": "maps-host.example.org", "key": "%s"}' % str(key).replace("\\", "\\\\"),
                        encoding="utf-8")
    done = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(KIT / "deploy.ps1"),
                           "status", "-DryRun", "-SettingsFile", str(settings)],
                          capture_output=True, text=True, timeout=120, cwd=REPO)
    assert done.returncode == 1 and "known_hosts" in done.stdout and "WOULD RUN" not in done.stdout


# --- Linux only: the real shell -------------------------------------------------------------------------------------

@on_linux
@pytest.mark.parametrize("name", SCRIPTS)
def test_the_scripts_parse(name):
    assert subprocess.run(["bash", "-n", str(KIT / name)]).returncode == 0


@on_linux
def test_install_into_a_made_up_root_folder(tmp_path):
    key = tmp_path / "key.pub"
    key.write_text("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAImadeup made-up\n", encoding="ascii")
    root = tmp_path / "root"
    (root / "root" / ".ssh").mkdir(parents=True)
    (root / "root" / ".ssh" / "authorized_keys").write_text(
        "ssh-ed25519 AAAAteamkey team\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAImadeup made-up\n", encoding="ascii")
    done = subprocess.run(["bash", str(KIT / "install.sh"), "--prefix", str(root), "--deploy-key-file", str(key)],
                          capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stdout + done.stderr
    assert 'WARNING: root\'s MAATS key line has no "restrict"' in done.stdout
    keys = (root / "home" / "maats-deploy" / ".ssh" / "authorized_keys").read_text()
    assert keys == "restrict ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAImadeup made-up\n"
    assert (root / "root" / ".ssh" / "authorized_keys").read_text().startswith("ssh-ed25519 AAAAteamkey")
    for path in ("opt/maats/server.toml", "etc/sudoers.d/maats", "usr/local/sbin/maats-release",
                 "usr/local/sbin/maats-team-busy", "usr/local/sbin/maats-caddy-change",
                 "etc/systemd/system/maats.slice", "etc/systemd/system/maats-server.service",
                 "etc/systemd/system/maats-packs@.service", "usr/local/share/maats/maats.caddy.template"):
        assert (root / path).is_file(), path
    assert oct((root / "etc/sudoers.d/maats").stat().st_mode & 0o777) == "0o440"
    assert oct((root / "opt/maats/data").stat().st_mode & 0o7777) == "0o700"
    assert oct((root / "opt/maats/incoming").stat().st_mode & 0o7777) == "0o2750"
    made = sorted(str(path.relative_to(root)) for path in root.rglob("*"))
    assert not [one for one in made if one.startswith(("opt/team-site", "etc/caddy", "etc/ssh", "etc/apt"))]
    would = [line for line in done.stdout.splitlines() if line.startswith("WOULD RUN:")]
    assert "WOULD RUN: visudo -cf " + str(KIT / "maats.sudoers") in would
    # No command of the web front, Docker or the firewall (MAATS's own caddy tool and template are only installed).
    assert not [line for line in would if re.match(r"WOULD RUN: (caddy|docker|ufw|systemctl \S+ caddy)\b", line)
                or "/etc/caddy" in line or "docker" in line or "ufw" in line]
    again = subprocess.run(["bash", str(KIT / "install.sh"), "--prefix", str(root), "--deploy-key-file", str(key)],
                           capture_output=True, text=True, timeout=60)
    assert again.returncode == 0 and "Kept the settings" in again.stdout
    assert (root / "usr/local/share/maats/check_bundle.py").is_file()
    assert not (root / "opt/maats/maps/incoming").exists()           # the map job makes it, as maats


@on_linux
def test_install_refuses_a_link_planted_in_a_folder_maats_owns(tmp_path):
    key = tmp_path / "key.pub"
    key.write_text("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAImadeup made-up\n", encoding="ascii")
    root = tmp_path / "root"
    (root / "opt" / "maats").mkdir(parents=True)
    elsewhere = tmp_path / "a-folder-of-roots"
    elsewhere.mkdir()
    elsewhere.chmod(0o755)
    (root / "opt" / "maats" / "data").symlink_to(elsewhere)           # a link where a folder should be
    done = subprocess.run(["bash", str(KIT / "install.sh"), "--prefix", str(root), "--deploy-key-file", str(key)],
                          capture_output=True, text=True, timeout=60)
    assert done.returncode == 1 and "/opt/maats/data is a link" in done.stdout
    assert oct(elsewhere.stat().st_mode & 0o777) == "0o755"
    assert "chown" not in "".join(line for line in done.stdout.splitlines() if "a-folder-of-roots" in line)


@on_linux
@pytest.mark.skipif(shutil.which("flock") is None or not Path("/proc/locks").exists(), reason="needs flock")
def test_the_team_check_sees_a_held_lock_without_taking_it(tmp_path):
    lock = tmp_path / "op.lock"
    lock.write_text("", encoding="ascii")
    script = tmp_path / "maats-team-busy"
    script.write_text(text("maats-team-busy").replace("TEAM_LOCK=/opt/team-site/state/op.lock",
                                                      f"TEAM_LOCK={lock}"), encoding="utf-8")
    assert subprocess.run(["bash", str(script)], capture_output=True).returncode == 0
    import fcntl
    held = os.open(lock, os.O_RDONLY)                   # this test plays the team's job holding its lock
    try:
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        busy = subprocess.run(["bash", str(script)], capture_output=True, text=True)
        assert busy.returncode == 10 and "busy" in busy.stdout
        assert subprocess.run(["flock", "-n", str(lock), "true"]).returncode == 1   # still the job's alone
    finally:
        os.close(held)
    # The team's next job gets its lock at once: MAATS never held or opened it.
    assert subprocess.run(["flock", "-n", str(lock), "true"]).returncode == 0
    assert subprocess.run(["bash", str(script)], capture_output=True).returncode == 0
    os.remove(lock)
    assert subprocess.run(["bash", str(script)], capture_output=True).returncode == 0
