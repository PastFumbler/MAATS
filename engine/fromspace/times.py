"""Times of the satellite pictures (docs/ARCHITECTURE.md, "From satellites").

GIBS's DescribeDomains answer lists the times a layer has pictures for as
ISO 8601 text: ranges "start/end/PT10M" and single times, comma separated,
with gaps where a picture is missing. The shape of the XML round them is not
relied on: the text is read token by token, and only whole tokens count (an
echo of the asked span "T0--T1" is not a time).
"""

import calendar
import re
import time

_ISO = r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z"
_TOKEN = re.compile(rf"({_ISO})(?:/({_ISO})(?:/P(?:T(\d+)([HMS])|(\d+)D))?)?")
_SPLIT = re.compile(r"[\s,<>]+")
_PARTS = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?")
_UNIT = {"H": 3600, "M": 60, "S": 1}


def iso_epoch(text: str) -> int | None:
    """Seconds since 1970 of an ISO time in UTC ("2026-12-09T08:10:00Z"), or None."""
    found = _PARTS.match(text)
    if not found:
        return None
    year, month, day, hour, minute, second = (int(part or 0) for part in found.groups())
    try:
        return calendar.timegm((year, month, day, hour, minute, second, 0, 0, 0))
    except (ValueError, OverflowError):
        return None


def parse_domains(text: str) -> list[tuple[int, int, int]]:
    """[(start, end, step seconds), ...] of every time token in the text; a single time is (t, t, 0)."""
    ranges = []
    for token in _SPLIT.split(text or ""):
        found = _TOKEN.fullmatch(token)
        if not found:
            continue
        start = iso_epoch(found.group(1))
        end = iso_epoch(found.group(2)) if found.group(2) else start
        if start is None or end is None or end < start:
            continue
        if found.group(3):
            step = int(found.group(3)) * _UNIT[found.group(4)]
        elif found.group(5):
            step = int(found.group(5)) * 86400
        else:
            step = 0
        ranges.append((start, end, step))
    return ranges


def newest(ranges: list[tuple[int, int, int]], now: float) -> int | None:
    """The newest time with a picture that is not after `now` (gaps are never filled in), or None."""
    best = None
    for start, end, step in ranges:
        if start > now:
            continue
        if end <= now:
            last = end
        elif step > 0:
            last = start + int((now - start) // step) * step
        else:
            last = start
        if best is None or last > best:
            best = last
    return best


def newest_times(ranges: list[tuple[int, int, int]], now: float, most: int) -> list[int]:
    """The `most` newest listed times not after `now`, newest first (gaps are never filled in)."""
    found: set[int] = set()
    for start, end, step in ranges:
        when = newest([(start, end, step)], now)
        for _ in range(most):
            if when is None or when < start:
                break
            found.add(when)
            if step <= 0:
                break
            when -= step
    return sorted(found, reverse=True)[:most]


def stamp12(epoch: float | None) -> str:
    """"YYYYMMDDHHMM" in UTC; "000000000000" for no time."""
    if epoch is None:
        return "000000000000"
    return time.strftime("%Y%m%d%H%M", time.gmtime(epoch))


def iso_for_gibs(epoch: float) -> str:
    """"YYYY-MM-DDTHH:MM:SSZ" in UTC, as GIBS's tile addresses want it."""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))
