"""The series' own YouTube channels (youtube_channels.json) and the one
address rule.

    channels, problems = read_channels(CHANNELS_FILE)   # {series id: Channel}
    address_of(channel)                                 # the only address ever opened

The engine never asks YouTube anything: YouTube's terms forbid automated
access. It only builds the channel's `/live` address, which YouTube itself
turns into the stream that is on, or the channel's page when none is. The
address is built here, from a handle or a channel id the file holds, and is
checked again just before anything is opened (address_ok): nothing else is
ever opened.
"""

import json
import logging
import re
from dataclasses import dataclass
from pathlib import Path

from ..cameras.links import why_not
from .base import SERIES, day_of, plain

log = logging.getLogger(__name__)

CHANNELS_FILE = Path(__file__).resolve().parent / "youtube_channels.json"
FREE = ("races", "practice", "no")
HANDLE = re.compile(r"^[A-Za-z0-9._-]{3,30}$")
CHANNEL_ID = re.compile(r"^UC[A-Za-z0-9_-]{22}$")
_ROW_ID = re.compile(r"^[a-z0-9-]{1,48}$")
# The two shapes of address that may be opened.
_ADDRESS = re.compile(r"^https://www\.youtube\.com/(?:@[A-Za-z0-9._-]{3,30}|channel/UC[A-Za-z0-9_-]{22})/live$")
MAX_BYTES = 256 * 1024


@dataclass(frozen=True)
class Channel:
    id: str
    name: str
    handle: str | None
    channel_id: str | None
    free: str                       # races | practice | no
    blocked_in: str | None
    series: tuple[str, ...]
    source: str
    checked: str


def address_ok(address) -> bool:
    """Is this one of the two shapes of address that may be opened?"""
    return isinstance(address, str) and bool(_ADDRESS.match(address)) and why_not(address) is None


def address_of(channel: Channel) -> str | None:
    """`https://www.youtube.com/@<handle>/live`, or the channel id's form
    without a handle; None when neither passes the rule."""
    if channel.handle is not None and HANDLE.match(channel.handle):
        address = f"https://www.youtube.com/@{channel.handle}/live"
    elif channel.channel_id is not None and CHANNEL_ID.match(channel.channel_id):
        address = f"https://www.youtube.com/channel/{channel.channel_id}/live"
    else:
        return None
    return address if address_ok(address) else None


def _channel(row) -> tuple[Channel | None, str]:
    """A row of the file as a Channel, or (None, why not)."""
    if not isinstance(row, dict):
        return None, "not an object"
    row_id = row.get("id")
    if not isinstance(row_id, str) or not _ROW_ID.match(row_id):
        return None, "no usable id"
    name = plain(row.get("name"), 60)
    if name is None:
        return None, f"{row_id}: no name"
    handle, channel_id = row.get("handle"), row.get("channel_id")
    if handle is not None and (not isinstance(handle, str) or not HANDLE.match(handle)):
        return None, f"{row_id}: the handle is not one YouTube could have"
    if channel_id is not None and (not isinstance(channel_id, str) or not CHANNEL_ID.match(channel_id)):
        return None, f"{row_id}: the channel id is not one YouTube could have"
    if handle is None and channel_id is None:
        return None, f"{row_id}: neither a handle nor a channel id"
    free = row.get("free_live")
    if free not in FREE:
        return None, f"{row_id}: free_live must be one of {', '.join(FREE)}"
    blocked = row.get("blocked_in")
    if blocked is not None:
        blocked = plain(blocked, 60)
        if blocked is None:
            return None, f"{row_id}: blocked_in is not plain words"
    series = row.get("series")
    if not isinstance(series, list) or not all(isinstance(one, str) and one in SERIES for one in series) \
            or len(set(series)) != len(series):
        return None, f"{row_id}: series must be a list of known series"
    source = row.get("source")
    if not isinstance(source, str) or not source.startswith("https://") or why_not(source) is not None:
        return None, f"{row_id}: the page the claim came from is not a usable https address"
    checked = row.get("checked")
    if day_of(checked) is None:
        return None, f"{row_id}: checked is not a date"
    channel = Channel(row_id, name, handle, channel_id, free, blocked, tuple(series), source, checked)
    if address_of(channel) is None:
        return None, f"{row_id}: no address can be built"
    return channel, ""


def read_channels(path: Path = CHANNELS_FILE) -> tuple[dict[str, Channel], list[str]]:
    """{series id: its channel} and the problems found (one line each). A
    bad row is left out alone; a series named by two channels keeps the
    first. Raises ValueError when the file cannot be read at all."""
    try:
        raw = path.read_bytes()
        if len(raw) > MAX_BYTES:
            raise ValueError("the file is too large")
        body = json.loads(raw.decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"{path.name} could not be read ({type(error).__name__})") from None
    if not isinstance(body, dict) or not isinstance(body.get("channels"), list):
        raise ValueError(f"{path.name} holds no list of channels")
    by_series: dict[str, Channel] = {}
    problems: list[str] = []
    seen: set[str] = set()
    for row in body["channels"][:200]:
        channel, why = _channel(row)
        if channel is None:
            problems.append(why)
            continue
        if channel.id in seen:
            problems.append(f"{channel.id}: appears twice")
            continue
        seen.add(channel.id)
        for series in channel.series:
            if series in by_series:
                problems.append(f"{channel.id}: {series} already has a channel")
                continue
            by_series[series] = channel
    for problem in problems:
        log.warning("%s: a channel was left out: %s", path.name, problem)
    return by_series, problems
