"""The owner's command (docs/SERVER.md, "The owner's command").

    python -m server.admin [--config FILE] add-person <name> [--owner]
    python -m server.admin [--config FILE] new-key <name> --label "Laptop" [--address maps.example.org]
    python -m server.admin [--config FILE] keys [<name>]
    python -m server.admin [--config FILE] revoke <key id>
    python -m server.admin [--config FILE] switch-off <name>
    python -m server.admin [--config FILE] switch-on <name>
    python -m server.admin [--config FILE] usage

Run on the server as the maats user. new-key prints the key once; it is not
stored (only its fingerprint and last 4 characters are) and never logged.
With --address (the server's web address) it prints the key inside a map
pass, "maats-pass:<address>:<key>": the one line the person pastes into the
app (Your keys, Server maps). The address is not stored either.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
import time
from pathlib import Path

if __package__ in (None, ""):                       # run as a file: python server/admin.py
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    __package__ = "server"

from . import config  # noqa: E402
from .accounts import Accounts  # noqa: E402
from .limits import day_of, month_of  # noqa: E402
from .store import Store, StoreError  # noqa: E402


PASS_PREFIX = "maats-pass:"          # the app reads it: engine/serverlink.py parse_pass
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_NUMBER_LABEL = re.compile(r"0x[0-9a-f]*|[0-9]+")     # "203", "0x7f": a label of an IP address written as numbers


def pass_address(text: str) -> str:
    """The web address as a map pass holds it: "host" or "host:port", lower case, no 443.
    Raises ValueError for anything else (http, a path, a bare IP address)."""
    address = text.strip()
    if address.lower().startswith("https://"):
        address = address[len("https://"):].rstrip("/")
    host, colon, port = address.lower().partition(":")
    labels = host.split(".")
    if (any(mark in address for mark in "@/?#\\ []") or "://" in address or len(host) > 200 or len(labels) < 2
            or not all(_LABEL.fullmatch(label) for label in labels) or labels[-1].isdigit()
            or all(_NUMBER_LABEL.fullmatch(label) for label in labels)):
        raise ValueError("give the server's web address (a name such as maps.example.org, not an IP address)")
    if colon and (not port.isdigit() or len(port) > 5 or not 1 <= int(port) <= 65535):
        raise ValueError("the port must be a number from 1 to 65535")
    return host if not colon or int(port) == 443 else f"{host}:{int(port)}"


def map_pass(address: str, key: str) -> str:
    return f"{PASS_PREFIX}{pass_address(address)}:{key}"


def _when(seconds: int | None) -> str:
    return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(seconds)) if seconds else "never"


def _size(count: int) -> str:
    return f"{count / 1e9:.2f} GB" if count >= 1e8 else f"{count / 1e6:.1f} MB"


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m server.admin", description="The MAATS server's people and keys.")
    parser.add_argument("--config", help="the settings file (default: $MAATS_SERVER_CONFIG, else "
                                         "/opt/maats/server.toml)")
    commands = parser.add_subparsers(dest="command", required=True)
    add = commands.add_parser("add-person", help="add a person")
    add.add_argument("name")
    add.add_argument("--owner", action="store_true", help="the owner (still served when the month is 90%% used)")
    new = commands.add_parser("new-key", help="make a key for a person's PC and print it once")
    new.add_argument("name")
    new.add_argument("--label", required=True, help='which PC it is for, e.g. "Laptop"')
    new.add_argument("--address", help="the server's web address: print the key inside a map pass, the one "
                                       "line to paste into the app")
    keys = commands.add_parser("keys", help="list keys (never the keys themselves)")
    keys.add_argument("name", nargs="?")
    revoke = commands.add_parser("revoke", help="revoke a key at once")
    revoke.add_argument("key_id", type=int)
    off = commands.add_parser("switch-off", help="stop all of a person's keys")
    off.add_argument("name")
    on = commands.add_parser("switch-on", help="let a switched-off person in again")
    on.add_argument("name")
    commands.add_parser("usage", help="bytes and requests per person, today and this month")
    return parser


def run(argv: list[str], out=None, clock=time.time) -> int:
    out = out or sys.stdout
    arguments = _parser().parse_args(argv)
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        # As root it would make a database the program (the maats user) cannot write to.
        print("Run it as the maats user: sudo -u maats python -m server.admin ...", file=out)
        return 2
    try:
        settings = config.load(arguments.config)
    except config.ConfigError as problem:
        print(f"The settings cannot be used: {problem}", file=out)
        return 2
    store = Store(settings.database)
    accounts = Accounts(store, clock)
    try:
        return _command(arguments, settings, store, accounts, out, clock)
    except StoreError as problem:
        print(f"Not done: {problem}.", file=out)
        return 1
    finally:
        store.close()


def _command(arguments, settings: config.Config, store: Store, accounts: Accounts, out, clock) -> int:
    command = arguments.command
    if command == "add-person":
        accounts.add_person(arguments.name, arguments.owner)
        print(f"Added {arguments.name.strip()}{' (the owner)' if arguments.owner else ''}.", file=out)
    elif command == "new-key":
        address = None
        if arguments.address is not None:
            try:
                address = pass_address(arguments.address)
            except ValueError as problem:
                print(f"Not done: {problem}.", file=out)
                return 2
        key, key_id = accounts.new_key(arguments.name, arguments.label)
        print(f"Key {key_id} for {arguments.name.strip()} ({' '.join(arguments.label.split())}):", file=out)
        if address is not None:
            print(map_pass(address, key), file=out)
            print("This map pass is shown only this once and is not stored here. Hand it over safely: the person "
                  "pastes the whole line into the app (Settings, Your keys, Server maps). The key in it expires "
                  "after 90 days unused.", file=out)
        else:
            print(key, file=out)
            print("It is shown only this once and is not stored here. Keep it safe. In the app (Settings, Your "
                  "keys, Server maps) it goes in with the server's web address, or as one line to paste: "
                  "maats-pass:<the server's web address>:<this key> (new-key --address <the web address> prints "
                  "that line). It expires after 90 days unused.", file=out)
    elif command == "keys":
        rows = store.devices(arguments.name)
        if not rows:
            print("No keys.", file=out)
        now = int(clock())
        for row in rows:
            if row["revoked"]:
                state = f"revoked {_when(row['revoked'])}"
            elif row["disabled"]:
                state = "person switched off"
            elif now - (row["last_used"] or row["created"]) >= 90 * 24 * 3600:
                state = "expired (90 days unused)"
            else:
                state = "works"
            print(f"{row['id']:>4}  {row['person']}  {row['label'] or '-'}  ...{row['ends']}  "
                  f"scopes {row['scopes']}  made {_when(row['created'])}  last used {_when(row['last_used'])}  "
                  f"{state}", file=out)
    elif command == "revoke":
        store.revoke(arguments.key_id, int(clock()))
        print(f"Key {arguments.key_id} revoked.", file=out)
    elif command in ("switch-off", "switch-on"):
        store.set_disabled(arguments.name, command == "switch-off")
        print(f"{arguments.name.strip()} switched {'off' if command == 'switch-off' else 'on'}.", file=out)
    elif command == "usage":
        now = clock()
        day, month = day_of(now), month_of(now)
        for row in store.usage_report(day, month):
            print(f"{row['person']}: today {row['requests_today']} requests, {_size(row['bytes_today'])}; "
                  f"this month {row['requests_month']} requests, {_size(row['bytes_month'])}", file=out)
        used, budget = store.month_bytes(month), settings.limits.monthly_bytes
        print(f"Whole server this month: {_size(used)} of {_size(budget)} ({used * 100 / budget:.1f}%). "
              "Counts are written once a minute.", file=out)
    return 0


def main() -> int:
    if hasattr(os, "umask"):
        os.umask(0o077)                               # the database, if this makes it: the maats user's only
    return run(sys.argv[1:])


if __name__ == "__main__":
    sys.exit(main())
