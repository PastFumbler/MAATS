#!/usr/bin/python3 -I
"""MAATS's web address on the shared server: one file, /etc/caddy/sites.d/maats.caddy (docs/SERVER.md,
"The web address").

install.sh copies this file to /usr/local/sbin/maats-caddy-change (root, 755) and the template beside it to
/usr/local/share/maats/maats.caddy.template. It is run by root only, from that copy: never from a release.

    maats-caddy-change --host maats.example.org [--team-host <the team site's name> ...]
    maats-caddy-change --remove
    maats-caddy-change --check <file> --host maats.example.org     (only the rule check; changes nothing)

The team's rules for a file in sites.d, checked here first because `caddy validate` does not catch them:
one self-contained file with only MAATS's own names; requests passed only to 127.0.0.1 on a port from 4300 to
4399; no import, no {$...} placeholder, no global options block, no catch-all address, no dynamic upstreams.
MAATS's own rules are stricter still: exactly one site block, its address exactly one of the names given, and
inside it only reverse_proxy to 127.0.0.1:43xx and the HSTS header (no log, no encode).

The steps, in this order, and nothing else (never `systemctl restart caddy`):
1. the rule check of the new text, and the read-only check that no team job is running;
2. the new text written as maats.caddy.new (a name Caddy does not read);
3. a scratch copy of the Caddyfile without its slot import line, plus an import of maats.caddy.new, must pass
   `caddy validate`; if not, maats.caddy.new is deleted and nothing else changes;
4. maats.caddy.new is renamed to maats.caddy, then the whole Caddyfile must pass `caddy validate`; if not, the
   old maats.caddy is put back (or the new one removed) at once;
5. `systemctl reload caddy`;
6. the Caddyfile must still hold the slot import line; if not, the slot is off and the owner is told.

Standard library only. The host name is given at run time; no name or address is in this file.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

SITES = Path("/etc/caddy/sites.d")
CADDYFILE = Path("/etc/caddy/Caddyfile")
SLOT_IMPORT = "import /etc/caddy/sites.d/*.caddy"
FILE_NAME = "maats.caddy"
TEMPLATE = Path("/usr/local/share/maats/maats.caddy.template")
TEAM_BUSY = "/usr/local/sbin/maats-team-busy"
PLACEHOLDER = "@@MAATS_HOST@@"
PORTS = (4300, 4399)
HOST = re.compile(r"^maats(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")
NUMBERS_ONLY = re.compile(r"^[0-9.]+$")
# What may stand inside MAATS's site block (first word of a line), and in what form.
ALLOWED_INSIDE = {"reverse_proxy", "header"}
HSTS = "Strict-Transport-Security"
LOOPBACK_DIAL = re.compile(
    r"^(?:[a-z][a-z0-9+.-]*://)?(127(?:\.\d{1,3}){3}|localhost|\[::1\]|::1|0\.0\.0\.0|\[::\])?:(\d{1,5})$", re.I)
PRIVATE_DIAL = re.compile(
    r"^(?:[a-z][a-z0-9+.-]*://)?(10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}"
    r"|192\.168(?:\.\d{1,3}){2}):\d{1,5}$", re.I)
UPSTREAM = re.compile(r"^127\.0\.0\.1:(\d{4})$")


class Refused(Exception):
    """The change was not made (or was undone); the message says why in plain words."""


@dataclass
class Token:
    text: str
    line: int
    quoted: bool


def tokens_of(text: str) -> tuple[list[Token], bool]:
    """A Caddyfile's tokens as Caddy's lexer splits them (the team's caddyTokens): whitespace between tokens,
    # comments at a token's start, "quoted" and `backtick` parts, heredocs (<<END ... END, one token).
    Answers (tokens, unterminated)."""
    s = text.replace("\r\n", "\n").replace("\r", "\n")
    tokens: list[Token] = []
    cur, in_token, quoted, quote = "", False, False, None
    line = start = 1
    i = 0

    def flush() -> None:
        nonlocal cur, in_token, quoted
        if in_token:
            tokens.append(Token(cur, start, quoted))
        cur, in_token, quoted = "", False, False

    while i < len(s):
        ch = s[i]
        if quote:
            if quote == '"' and ch == "\\" and i + 1 < len(s) and s[i + 1] in '"\\':
                i += 1
                cur += s[i]
            elif ch == quote:
                quote = None
            else:
                if ch == "\n":
                    line += 1
                cur += ch
            i += 1
            continue
        if ch in " \t\n":
            heredoc = re.fullmatch(r"<<([A-Za-z0-9_-]+)", cur) if in_token and not quoted else None
            if heredoc:
                cur, in_token = "", False
            else:
                flush()
            if ch == "\n":
                line += 1
            if heredoc:
                while i < len(s) and s[i] != "\n":
                    i += 1
                rest = s[i + 1:].split("\n")
                end = next((n for n, one in enumerate(rest) if one.strip() == heredoc.group(1)), -1)
                if end < 0:
                    return tokens, True
                tokens.append(Token("\n".join(rest[:end]), line, True))
                i += len("\n".join(rest[:end + 1])) + 1
                line += end + 1
                if ch != "\n":
                    line += 1
            i += 1
            continue
        if not in_token and ch == "#":
            while i + 1 < len(s) and s[i + 1] != "\n":
                i += 1
            i += 1
            continue
        if not in_token:
            in_token, start = True, line
        if ch in '"`':
            quote, quoted = ch, True
        else:
            cur += ch
        i += 1
    if quote:
        return tokens, True
    flush()
    return tokens, False


def address_host(address: str) -> str:
    """An address's host: "https://Maats.Example.org:443/x" -> "maats.example.org"; ":443" and "http://" -> ""."""
    a = re.sub(r"^[a-z][a-z0-9+.-]*://", "", address.lower())
    a = re.sub(r"/.*$", "", a)
    if a.startswith("["):
        return a[:a.find("]") + 1]
    return re.sub(r":\d*$", "", a)


def covers(host: str, team: list[str]) -> str | None:
    for name in team:
        if host == name:
            return name
        if host.startswith("*.") and name[name.find(".") + 1:] == host[2:]:
            return name
        if host.startswith("*") and name.endswith(host[1:]):
            return name
    return None


def problems_of(text: str, hosts: list[str], team_hosts: list[str] | None = None) -> list[str]:
    """Why a sites.d file breaks the team's rules or MAATS's own (empty: it keeps them). Never prints the file."""
    team = [name.lower() for name in team_hosts or []]
    allowed = {name.lower() for name in hosts}
    problems: set[str] = set()
    tokens, unterminated = tokens_of(text)
    if unterminated:
        problems.add("has a quote or heredoc that never ends")
    depth = 0
    group: list[Token] = []
    prev_line = 0
    sites = 0
    block_lines: dict[int, list[Token]] = {}

    def head(words: list[Token], opens: bool) -> None:
        nonlocal sites
        if not words:
            if opens:
                problems.add("has a global options block")
            return
        first = words[0].text
        if first == "import":
            problems.add("imports another file (the file must be self-contained)")
            return
        if re.fullmatch(r"&?\(.+\)", first):
            problems.add("defines a snippet (MAATS's file needs none)")
            return
        if not opens:
            problems.add(f"has a line outside any block ({first})")
            return
        sites += 1
        for address in [part for one in words for part in one.text.split(",") if part]:
            if "{" in address:
                continue                                       # a placeholder: said below
            host = address_host(address)
            if host in ("", "*"):
                problems.add(f"has a catch-all address ({address})")
            claimed = covers(host, team)
            if claimed:
                problems.add("names the team site's address")
            bare = re.sub(r"^https://", "", address.lower())
            if bare not in allowed:
                problems.add(f"has an address that is not exactly one of MAATS's names ({address})")

    for k, t in enumerate(tokens):
        line_start = t.line != prev_line
        prev_line = t.line
        if "{$" in t.text:
            problems.add("uses a {$...} placeholder")
        if not t.quoted and t.text == "{":
            if depth == 0:
                head(group, True)
                group = []
            else:
                problems.add("has a block inside the site block (MAATS's file needs none)")
            depth += 1
            continue
        if not t.quoted and t.text == "}":
            if depth == 0:
                problems.add("closes a block it never opened")
            depth = max(0, depth - 1)
            continue
        if depth == 0:
            last = group[-1] if group else None
            if last is not None and line_start and not last.text.endswith(","):
                head(group, False)
                group = []
            group.append(t)
            continue
        block_lines.setdefault(t.line, []).append(t)
        if line_start and not t.quoted and t.text == "dynamic":
            problems.add("uses dynamic upstreams")
        if line_start and not t.quoted and t.text == "import":
            problems.add("imports something inside a block (the file must be self-contained)")
        loop = LOOPBACK_DIAL.match(t.text)
        if loop:
            port = int(loop.group(2))
            if not PORTS[0] <= port <= PORTS[1]:
                problems.add(f"passes requests to a port outside MAATS's ports ({PORTS[0]}-{PORTS[1]})")
        elif PRIVATE_DIAL.match(t.text):
            problems.add("passes requests to a private address")
    if depth != 0:
        problems.add("leaves a block open")
    head(group, False)
    if sites != 1:
        problems.add(f"has {sites} site blocks (MAATS's file has exactly one)")
    # MAATS's own, stricter rules for what stands inside the site block.
    for words in block_lines.values():
        first = words[0]
        if first.text in "{}" and not first.quoted:
            continue
        if first.quoted or first.text not in ALLOWED_INSIDE:
            problems.add(f"uses {first.text!r} inside the site block (only reverse_proxy and the HSTS header)")
            continue
        rest = [one for one in words[1:] if one.text not in "{}" or one.quoted]
        if first.text == "reverse_proxy":
            if len(rest) != 1 or not UPSTREAM.match(rest[0].text) \
                    or not PORTS[0] <= int(UPSTREAM.match(rest[0].text).group(1)) <= PORTS[1]:
                problems.add("reverse_proxy must pass to exactly one 127.0.0.1 port from 4300 to 4399")
        elif first.text == "header":
            if not rest or rest[0].text != HSTS:
                problems.add("the only header set is Strict-Transport-Security")
    return sorted(problems)


def check_host(host: str) -> str:
    """MAATS's web address: a plain name starting "maats.", never an address of numbers alone."""
    name = host.strip().lower().rstrip(".")
    if not HOST.fullmatch(name) or len(name) > 253 or NUMBERS_ONLY.match(name.split(".", 1)[1]):
        raise Refused("the web address must be a host name that starts with \"maats.\" (letters, digits, dots and"
                      " dashes only)")
    return name


def fill(template: str, host: str) -> str:
    if template.count(PLACEHOLDER) != 1:
        raise Refused("the template must name the host exactly once")
    return template.replace(PLACEHOLDER, host)


@dataclass
class Runner:
    """The commands this tool runs (replaced in the tests). Every command is a list: never a shell."""
    caddy: str = "/usr/bin/caddy"
    systemctl: str = "/usr/bin/systemctl"
    ran: list[list[str]] = field(default_factory=list)

    def run(self, command: list[str]) -> int:
        self.ran.append(command)
        done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                              timeout=300)
        return done.returncode

    def validate(self, config: Path) -> bool:
        return self.run([self.caddy, "validate", "--config", str(config), "--adapter", "caddyfile"]) == 0

    def reload(self) -> bool:
        return self.run([self.systemctl, "reload", "caddy"]) == 0

    def team_free(self) -> bool:
        return self.run([TEAM_BUSY]) == 0


def say(text: str) -> None:
    print(text, flush=True)


def write_file(path: Path, text: str) -> None:
    """Writes `path` (root, 644) by a fresh file and a rename beside it."""
    staging = path.with_name("." + path.name + ".tmp")
    staging.unlink(missing_ok=True)
    fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644)
    if hasattr(os, "fchmod"):
        # 644 whatever root's umask is: the web front reads it as its own user, and a file it cannot read
        # would stop its next start (the team's site too).
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            os.fchown(fd, 0, 0)
        os.fchmod(fd, 0o644)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as out:
        out.write(text)
    os.replace(staging, path)


def scratch_text(caddyfile: str, new_file: Path) -> str:
    """The Caddyfile without its slot import line, plus an import of the new file alone."""
    lines = caddyfile.replace("\r\n", "\n").split("\n")
    kept = [one for one in lines if one.strip() != SLOT_IMPORT]
    return "\n".join(kept).rstrip("\n") + f"\nimport {new_file}\n"


def change(text: str | None, *, hosts: list[str], team_hosts: list[str], runner: Runner,
           sites: Path = SITES, caddyfile: Path = CADDYFILE) -> str:
    """Puts `text` in place as maats.caddy (or removes it when text is None) by the agreed steps."""
    target = sites / FILE_NAME
    new = sites / (FILE_NAME + ".new")
    if text is not None:
        problems = problems_of(text, hosts, team_hosts)
        if problems:
            raise Refused("the new file breaks the rules: " + "; ".join(problems))
    if not runner.team_free():
        raise Refused("a team job is running on the server (or it cannot be told): nothing was changed; try later")
    if not caddyfile.is_file():
        raise Refused("the web front's settings file is not there: nothing was changed")
    whole = caddyfile.read_text(encoding="utf-8")
    if SLOT_IMPORT not in [one.strip() for one in whole.splitlines()]:
        raise Refused("the slot for other apps is off in the web front's settings (the team's setup left it out):"
                      " nothing was changed; ask the owner to fix the named file and run the team's setup")
    old = target.read_bytes() if target.is_file() else None
    if text is not None:
        write_file(new, text)
        with tempfile.TemporaryDirectory(prefix="maats-caddy-") as folder:
            scratch = Path(folder) / "Caddyfile"
            scratch.write_text(scratch_text(whole, new), encoding="utf-8")
            if not runner.validate(scratch):
                new.unlink(missing_ok=True)
                raise Refused("the new file does not pass the web front's own check on its own: it was deleted and"
                              " nothing was changed")
        os.replace(new, target)
    elif old is None:
        return "there was no MAATS web address file: nothing to remove"
    else:
        target.unlink()
    if not runner.validate(caddyfile):
        put_back(target, old, runner, caddyfile)
        raise Refused("the web front's settings as a whole did not pass its check with the change, so the change"
                      " was undone at once; nothing else changed")
    if not runner.reload():
        put_back(target, old, runner, caddyfile)
        runner.reload()
        raise Refused("the web front did not take the change (its reload failed); the old file was put back")
    now = caddyfile.read_text(encoding="utf-8")
    if SLOT_IMPORT not in [one.strip() for one in now.splitlines()]:
        return ("changed, but the slot for other apps is off in the web front's settings: MAATS's address is not"
                " live; tell the owner to fix the named file and run the team's setup")
    return "removed MAATS's web address" if text is None else "MAATS's web address is in place and live"


def put_back(target: Path, old: bytes | None, runner: Runner, caddyfile: Path) -> None:
    """Undoes a change at once: the old file back, or the new one removed (and removed too if even the old one no
    longer passes)."""
    if old is None:
        target.unlink(missing_ok=True)
        return
    write_file(target, old.decode("utf-8"))
    if not runner.validate(caddyfile):
        target.unlink(missing_ok=True)


def main(argv: list[str] | None = None, runner: Runner | None = None, sites: Path = SITES,
         caddyfile: Path = CADDYFILE, template: Path = TEMPLATE) -> int:
    parser = argparse.ArgumentParser(description="Change MAATS's web address file on the shared server.")
    parser.add_argument("--host", action="append", default=[], help="MAATS's web address (maats.<name>)")
    parser.add_argument("--team-host", action="append", default=[], help="a team site's name, never to be used")
    what = parser.add_mutually_exclusive_group()
    what.add_argument("--remove", action="store_true", help="take MAATS's web address off")
    what.add_argument("--check", metavar="FILE", help="only check FILE against the rules")
    arguments = parser.parse_args(argv)
    try:
        hosts = [check_host(one) for one in arguments.host]
        if arguments.check:
            problems = problems_of(Path(arguments.check).read_text(encoding="utf-8"), hosts, arguments.team_host)
            for one in problems:
                say(f"breaks a rule: {one}")
            say("FAILED: the file breaks the rules" if problems else "the file keeps the rules")
            return 1 if problems else 0
        if os.name == "posix" and runner is None and os.geteuid() != 0:
            raise Refused("run this as root")
        runner = runner or Runner()
        if arguments.remove:
            say(change(None, hosts=hosts, team_hosts=arguments.team_host, runner=runner, sites=sites,
                       caddyfile=caddyfile))
            return 0
        if len(hosts) != 1:
            raise Refused("give exactly one --host")
        text = fill(template.read_text(encoding="utf-8"), hosts[0])
        say(change(text, hosts=hosts, team_hosts=arguments.team_host, runner=runner, sites=sites,
                   caddyfile=caddyfile))
        return 0
    except Refused as problem:
        say(f"FAILED: {problem}")
        return 1
    except OSError as problem:
        say(f"FAILED: a file could not be read or written ({type(problem).__name__}); see above")
        return 1


if __name__ == "__main__":
    sys.exit(main())
