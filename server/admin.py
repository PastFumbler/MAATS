"""The owner's command (docs/SERVER.md, "The owner's command").

    python -m server.admin [--config FILE] add-person <name> [--owner]
    python -m server.admin [--config FILE] new-key <name> --label "Laptop"
    python -m server.admin [--config FILE] keys [<name>]
    python -m server.admin [--config FILE] revoke <key id>
    python -m server.admin [--config FILE] switch-off <name>
    python -m server.admin [--config FILE] switch-on <name>
    python -m server.admin [--config FILE] usage

Run on the server as the maats user. new-key prints the key once; it is not
stored (only its fingerprint and last 4 characters are) and never logged.
"""

from __future__ import annotations

import argparse
import os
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
        key, key_id = accounts.new_key(arguments.name, arguments.label)
        print(f"Key {key_id} for {arguments.name.strip()} ({' '.join(arguments.label.split())}):", file=out)
        print(key, file=out)
        print("It is shown only this once and is not stored here. Keep it safe: it goes into the app's "
              "server setting once the app can use this server. It expires after 90 days unused.", file=out)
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
