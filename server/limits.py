"""The limits (docs/SERVER.md, "Limits").

- Per device: a token bucket (40 tiles a second, bursts of 300) and at most
  6 requests at once.
- Per person: bytes a UTC day, across all their devices.
- Whole server: bytes a UTC month. From 90% only the owner is served; at
  100% nobody is. The log says so once a month at 50%, 90% and 100%.
- Per caller's address: at most 20 failed keys an hour; then a failed key
  gets 429 instead of 401 until the hour is over (a good key still works).
  Addresses are kept in memory only, for an hour at most; an IPv6 caller
  counts by its /64 network (one line or household), not its single address.
  This is a brake on noise (a PC with an old key asking again and again), not
  the guard against guessing: a key's 256 random bits are that guard, so a
  key is still checked, and a good one still works. A later password sign-in
  must refuse a blocked caller before its slow check instead.
- At most 2 slow password checks at once (kept ready; nothing uses it yet).

Counts are kept in memory and written to the database by `flush()`, which the
program calls once a minute and at stop.
"""

from __future__ import annotations

import asyncio
import calendar
import ipaddress
import time
from collections import OrderedDict
from dataclasses import dataclass

from . import config
from .store import DeviceRow, Store

WINDOW = 3600
ADDRESSES_KEPT = 10_000
BUDGET_STEPS = (0.5, 0.9, 1.0)


def day_of(now: float) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(now))


def month_of(now: float) -> str:
    return time.strftime("%Y-%m", time.gmtime(now))


def seconds_to_midnight(now: float) -> int:
    return max(1, 86400 - int(now) % 86400)


def seconds_to_next_month(now: float) -> int:
    moment = time.gmtime(now)
    year, month = (moment.tm_year + 1, 1) if moment.tm_mon == 12 else (moment.tm_year, moment.tm_mon + 1)
    return max(1, calendar.timegm((year, month, 1, 0, 0, 0)) - int(now))


class TokenBucket:
    __slots__ = ("rate", "burst", "tokens", "stamp")

    def __init__(self, rate: float, burst: int, now: float) -> None:
        self.rate, self.burst, self.tokens, self.stamp = rate, burst, float(burst), now

    def take(self, now: float) -> bool:
        self.tokens = min(self.burst, self.tokens + (now - self.stamp) * self.rate)
        self.stamp = now
        if self.tokens >= 1.0:
            self.tokens -= 1.0
            return True
        return False


@dataclass(frozen=True)
class Verdict:
    ok: bool
    why: str | None = None
    retry_after: int = 0


ADMITTED = Verdict(True)


class Limits:
    def __init__(self, settings: config.Limits, store: Store, clock=time.time) -> None:
        self.settings = settings
        self.store = store
        self.clock = clock
        self._buckets: dict[int, TokenBucket] = {}
        self._in_flight: dict[int, int] = {}
        self._failed: OrderedDict[str, list] = OrderedDict()
        self._pending: dict[tuple[str, int], list[int]] = {}
        self._day_bytes: dict[tuple[str, int], int] = {}
        self._month = ""
        self._month_bytes = 0
        self._noted: set[tuple[str, float]] = set()
        self.slow_hashes = asyncio.Semaphore(settings.slow_hashes)

    # -- failed keys per caller's address

    @staticmethod
    def caller_key(address: str) -> str:
        """What failed keys are counted by: the address, or an IPv6 address's /64 network."""
        try:
            found = ipaddress.ip_address(address)
        except ValueError:
            return address
        if found.version == 6:
            if found.ipv4_mapped is not None:
                return str(found.ipv4_mapped)
            return str(ipaddress.ip_network(f"{found}/64", strict=False))
        return str(found)

    def blocked(self, address: str) -> int | None:
        """Seconds until a failed key from `address` gets 401 again, or None while it does."""
        now = self.clock()
        address = self.caller_key(address)
        window = self._failed.get(address)
        if window is None or now - window[0] >= WINDOW:
            return None
        if window[1] >= self.settings.failed_keys_per_hour:
            return max(1, int(window[0] + WINDOW - now))
        return None

    def note_failed(self, address: str) -> None:
        now = self.clock()
        address = self.caller_key(address)
        window = self._failed.get(address)
        if window is None or now - window[0] >= WINDOW:
            self._failed[address] = [now, 1]
            self._failed.move_to_end(address)
            while len(self._failed) > ADDRESSES_KEPT:
                self._failed.popitem(last=False)
        else:
            window[1] += 1

    def forget_old_addresses(self) -> None:
        now = self.clock()
        for address in [one for one, window in self._failed.items() if now - window[0] >= WINDOW]:
            del self._failed[address]

    # -- a device's request

    def admit(self, device: DeviceRow) -> Verdict:
        """Whether this device may make a request now. When it may, `done()` must follow."""
        now = self.clock()
        if self._in_flight.get(device.id, 0) >= self.settings.at_once:
            return Verdict(False, "rate", 1)
        used = self.month_bytes(now)                 # the month and day first: a refusal takes no token
        budget = self.settings.monthly_bytes
        if used >= budget or (used >= 0.9 * budget and not device.owner):
            return Verdict(False, "monthly", seconds_to_next_month(now))
        if self.used_today(device.account_id, now) >= self.settings.daily_bytes:
            return Verdict(False, "daily", seconds_to_midnight(now))
        bucket = self._buckets.get(device.id)
        if bucket is None:
            bucket = self._buckets[device.id] = TokenBucket(self.settings.per_second, self.settings.burst, now)
        if not bucket.take(now):
            return Verdict(False, "rate", 1)
        self._in_flight[device.id] = self._in_flight.get(device.id, 0) + 1
        return ADMITTED

    def done(self, device: DeviceRow, sent: int) -> None:
        """A request admitted by `admit()` is over; `sent` bytes went out."""
        now = self.clock()
        left = self._in_flight.get(device.id, 1) - 1
        if left > 0:
            self._in_flight[device.id] = left
        else:
            self._in_flight.pop(device.id, None)
        day = day_of(now)
        today = self.used_today(device.account_id, now)      # read before this request is added
        month = self.month_bytes(now)
        pending = self._pending.setdefault((day, device.id), [0, 0, device.account_id])
        pending[0] += 1
        pending[1] += sent
        self._day_bytes[(day, device.account_id)] = today + sent
        self._month_bytes = month + sent

    def used_today(self, account_id: int, now: float | None = None) -> int:
        """This person's bytes since midnight UTC (written and not yet written)."""
        day = day_of(self.clock() if now is None else now)
        found = self._day_bytes.get((day, account_id))
        if found is None:
            if any(key[0] != day for key in self._day_bytes):
                self._day_bytes = {key: value for key, value in self._day_bytes.items() if key[0] == day}
            found = self.store.account_bytes(day, account_id) + sum(
                counts[1] for (pending_day, _device), counts in self._pending.items()
                if pending_day == day and counts[2] == account_id)
            self._day_bytes[(day, account_id)] = found
        return found

    def month_bytes(self, now: float | None = None) -> int:
        month = month_of(self.clock() if now is None else now)
        if month != self._month:
            self._month = month
            self._month_bytes = self.store.month_bytes(month) + sum(
                counts[1] for (day, _device), counts in self._pending.items() if day.startswith(month))
        return self._month_bytes

    def budget_notes(self) -> list[str]:
        """Plain words for each budget step newly passed this month (each said once a month)."""
        now = self.clock()
        used = self.month_bytes(now)
        notes = []
        for step in BUDGET_STEPS:
            mark = (month_of(now), step)
            if used >= step * self.settings.monthly_bytes and mark not in self._noted:
                self._noted.add(mark)
                if step >= 1.0:
                    notes.append("monthly traffic budget used up: maps are refused until the 1st (UTC)")
                elif step >= 0.9:
                    notes.append("monthly traffic budget 90% used: only the owner is served now")
                else:
                    notes.append("monthly traffic budget half used")
        return notes

    def flush(self) -> int:
        """Writes the counts kept in memory to the database; returns how many rows."""
        rows = [(day, device, counts[0], counts[1]) for (day, device), counts in self._pending.items()]
        self.store.add_usage(rows)
        self._pending.clear()
        return len(rows)
