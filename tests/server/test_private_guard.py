"""Nothing private in the repository (docs/SERVER.md: "No real address, host name or key
appears in this repository").

1. The private guard: when this PC has %USERPROFILE%\\.maats-server\\private-guard.txt
   (one private string a line; it lives outside the repository and is never
   committed), no file of the repository's server/, docs/, tests/, engine/,
   window/src, .github/, tools/, README.md or pytest.ini may hold any of its
   strings. Without the file (on
   GitHub, for one) the test is skipped. The test only compares: it never
   prints or copies the strings, and a failure names the file and the line's
   number in the guard file, never the string.
2. Always: no address-shaped text other than 127.x.x.x, 0.0.0.0, the
   documentation ranges (192.0.2.x, 198.51.100.x, 203.0.113.x, 2001:db8::) and
   the private networks written whole as blocks (exactly 10.0.0.0/8,
   172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10: a range a unit keeps a
   service away from, never one machine's address) in
   server/, docs/, .github/, tools/ or the tests outside tests/engine (whose
   older made-up numbers are not this round's), and no wildcard-DNS host name in server/,
   docs/SERVER.md or tests/server/.
"""

from __future__ import annotations

import ipaddress
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from serverkit import REPO

GUARDED = ("server", "docs", "tests", "engine", "window/src", ".github", "tools", "README.md", "pytest.ini")
NO_ADDRESSES = ("server", "docs", "tests", ".github", "tools")
NOT_THIS_ROUNDS = ("tests/engine/",)
NO_WILDCARD_NAMES = ("server", "docs/SERVER.md", "tests/server")
DOCUMENTATION = [ipaddress.ip_network(net) for net in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24",
                                                        "2001:db8::/32")]
# The private networks, allowed only written whole as these exact blocks (a unit's IPAddressDeny=).
PRIVATE_BLOCKS = {ipaddress.ip_network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                                                         "100.64.0.0/10")}
_PREFIX = re.compile(rb"/(\d{1,2})(?!\d)")
# Four numbers joined by dots, or by dashes (as in a wildcard-DNS host name), not part of a longer run.
DOTTED = re.compile(rb"(?<!\d)(?<!\d\.)(?<!\d-)(\d{1,3})([.-])(\d{1,3})\2(\d{1,3})\2(\d{1,3})(?!\d)(?!\.\d)(?!-\d)")
COLONS = re.compile(rb"(?<![\w:])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\w:])")
WILDCARD_NAMES = ("sslip" + ".io", "nip" + ".io", "xip" + ".io", "traefik" + ".me")


def guard_file() -> Path:
    home = os.environ.get("USERPROFILE") or str(Path.home())
    return Path(home) / ".maats-server" / "private-guard.txt"


def repo_files(*tops: str) -> list[Path]:
    """The repository's files under these folders: known to git (committed or new and not ignored)."""
    if shutil.which("git"):
        listed = subprocess.run(["git", "-C", str(REPO), "ls-files", "--cached", "--others", "--exclude-standard",
                                 "-z", "--", *tops], capture_output=True, check=True).stdout.split(b"\0")
        return [REPO / name.decode("utf-8") for name in listed if name and (REPO / name.decode("utf-8")).is_file()]
    found = []
    for top in tops:
        path = REPO / top
        found += [path] if path.is_file() else [one for one in path.rglob("*") if one.is_file()]
    return [path for path in found if "__pycache__" not in path.parts and "node_modules" not in path.parts]


def test_no_private_string_from_the_guard_file():
    path = guard_file()
    if not path.is_file():
        pytest.skip("no private guard file on this PC")
    needles = []
    for number, line in enumerate(path.read_bytes().decode("utf-8-sig", "replace").splitlines(), 1):
        line = line.strip()
        if line and not line.startswith("#"):
            needles.append((number, line.lower().encode("utf-8")))
    assert needles, "the private guard file has no strings in it"
    found = []
    for file in repo_files(*GUARDED):
        content = file.read_bytes().lower()
        found += [f"{file.relative_to(REPO).as_posix()} holds the string of line {number} of the guard file"
                  for number, needle in needles if needle in content]
    assert not found, "private strings in the repository: " + "; ".join(found)


def _allowed(address: ipaddress._BaseAddress) -> bool:
    return (address.is_loopback or address == ipaddress.ip_address("0.0.0.0") or address.is_unspecified
            or any(address in network for network in DOCUMENTATION))


def address_problems(content: bytes) -> list[str]:
    """Kinds of address-shaped text in `content` that are not allowed (never the text itself)."""
    problems = []
    for match in DOTTED.finditer(content):
        parts = [int(match.group(at)) for at in (1, 3, 4, 5)]
        if max(parts) > 255:
            continue
        address = ipaddress.ip_address(".".join(map(str, parts)))
        prefix = _PREFIX.match(content, match.end())
        if match.group(2) == b"." and prefix and int(prefix.group(1)) <= 32 \
                and ipaddress.ip_network(f"{address}/{int(prefix.group(1))}", strict=False) in PRIVATE_BLOCKS \
                and ipaddress.ip_network(f"{address}/{int(prefix.group(1))}", strict=False).network_address == address:
            continue
        if not _allowed(address):
            problems.append("an IPv4 address" + (" written with dashes" if match.group(2) == b"-" else ""))
    for match in COLONS.finditer(content):
        text = match.group(0).decode()
        if not re.match(r"[23][0-9A-Fa-f]{3}:", text):      # global addresses start 2xxx: or 3xxx: (not x[1::2])
            continue
        if "::" not in text and text.count(":") < 7:
            continue
        try:
            address = ipaddress.ip_address(text)
        except ValueError:
            continue
        if address.is_global and not _allowed(address):
            problems.append("an IPv6 address")
    return problems


def test_the_address_check_itself():
    assert address_problems(b"listens on 127.0.0.1 and 0.0.0.0 is refused; 192.0.2.7 and 203.0.113.5") == []
    assert address_problems(b"version 3.14.5, 1.2.3, 2026-12-16, 4300-4399, 999.1.1.1, ::1, 2001:db8::7") == []
    assert address_problems(b"x[1::2] and a:b:c and 12:30:00") == []
    made_up = ".".join(["8"] * 4).encode()               # never written whole in this file
    assert address_problems(b"at " + made_up) == ["an IPv4 address"]
    assert address_problems(b"maats." + made_up.replace(b".", b"-") + b".example") == [
        "an IPv4 address written with dashes"]
    assert address_problems(("2606" + ":4700::1111").encode()) == ["an IPv6 address"]
    # A private network written whole as its block is a range, not a machine: allowed. One address in it is not.
    assert address_problems(b"IPAddressDeny=localhost 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10") == []
    one = ".".join(["172", "17", "0", "2"]).encode()
    assert address_problems(one) == ["an IPv4 address"]
    assert address_problems(one + b"/12") == ["an IPv4 address"]
    ten = ".".join(["10", "0", "0", "0"]).encode()          # never written bare in this file
    assert address_problems(ten + b"/9") == ["an IPv4 address"]
    assert address_problems(ten) == ["an IPv4 address"]


def test_no_address_in_server_docs_or_tests():
    found = []
    for file in repo_files(*NO_ADDRESSES):
        name = file.relative_to(REPO).as_posix()
        if name.startswith(NOT_THIS_ROUNDS):
            continue
        found += [f"{name}: {problem}" for problem in address_problems(file.read_bytes())]
    assert not found


def test_no_wildcard_dns_name_in_server_files():
    found = []
    for file in repo_files(*NO_WILDCARD_NAMES):
        content = file.read_bytes().lower()
        found += [file.relative_to(REPO).as_posix() for name in WILDCARD_NAMES if name.encode() in content]
    assert not found
