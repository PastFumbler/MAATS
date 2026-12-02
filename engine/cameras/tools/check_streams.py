"""Check the hand-picked YouTube live streams in sources/youtube_streams.json.

Run by a maintainer, never by MAATS itself:

    .venv\\Scripts\\python.exe -m engine.cameras.tools.check_streams
    .venv\\Scripts\\python.exe -m engine.cameras.tools.check_streams --write

For every stream in the list it asks YouTube three things (about a second
apart, so a full run takes a minute or two):

  1. the watch page of the video id: is it live right now, and does YouTube
     say it may be played inside another page ("playableInEmbed")?
  2. the oEmbed address for the same video: 200 means it may be embedded,
     401 or 403 that the owner has switched embedding off, 404 that it is gone;
  3. the channel's own "live" page (once per channel): which video is the
     channel showing live now? If that is the listed video AND the channel
     runs only this one stream, the stream can be played by channel id, which
     keeps working when the video id changes. Whether a channel runs a single
     stream is for you to judge (look at its "Live" tab); set "embed":
     "channel" in the file by hand.

It prints one line per stream and ends with exit code 1 if any stream is not
live and embeddable. With --write it also records the result in the file:
the check date, the title, and - only for streams marked "embed": "channel" -
the new video id when the listed one has ended and the channel is live with a
new one. A stream marked "channel" whose channel shows some OTHER video is
set back to "video". A stream that fails is never removed for you: look at it
and decide.

Only www.youtube.com is contacted. No key, no sign-in.
"""

import argparse
import asyncio
import json
import sys
from datetime import date
from pathlib import Path

import aiohttp

from ... import PLAIN_USER_AGENT

LIST_FILE = Path(__file__).resolve().parent.parent / "sources" / "youtube_streams.json"
HOST = "https://www.youtube.com"
PAUSE_SECONDS = 1.0
HEADERS = {
    "User-Agent": PLAIN_USER_AGENT,
    "Accept-Language": "en",
    # Says "no" to YouTube's cookie question, which otherwise replaces the page in Europe.
    "Cookie": "SOCS=CAI",
}
_MARK = "ytInitialPlayerResponse"


def player_answer(html: str) -> dict:
    """The "player response" YouTube writes into a watch page, or {} if there is none."""
    at = html.find(_MARK)
    while at != -1:
        brace = html.find("{", at)
        if brace != -1 and html[at + len(_MARK):brace].strip() == "=":
            try:
                found, _end = json.JSONDecoder().raw_decode(html, brace)
            except ValueError:
                found = None
            if isinstance(found, dict):
                return found
        at = html.find(_MARK, at + len(_MARK))
    return {}


def read_watch(html: str) -> dict:
    """What a watch page says about its video: who, what, live or not, embeddable or not."""
    answer = player_answer(html)
    details = answer.get("videoDetails") or {}
    status = answer.get("playabilityStatus") or {}
    broadcast = ((answer.get("microformat") or {}).get("playerMicroformatRenderer") or {}) \
        .get("liveBroadcastDetails") or {}
    return {
        "video_id": details.get("videoId"),
        "channel_id": details.get("channelId"),
        "channel": details.get("author"),
        "title": details.get("title"),
        "playable": status.get("status") == "OK",
        "why_not": status.get("reason"),
        "embeddable": status.get("playableInEmbed") is True,
        "live": details.get("isLive") is True or broadcast.get("isLiveNow") is True,
        "live_since": broadcast.get("startTimestamp"),
    }


def verdict(stream: dict, watch: dict, oembed_status: int, channel_live: dict) -> tuple[bool, str, str]:
    """(good?, how to embed, one line of plain words) for one stream."""
    problems = []
    if not watch.get("video_id"):
        problems.append("the watch page shows no video")
    else:
        if watch["video_id"] != stream.get("video_id"):
            problems.append("the watch page shows another video")
        if not watch["playable"]:
            problems.append(f"not playable ({watch.get('why_not') or 'no reason given'})")
        if not watch["live"]:
            problems.append("not live now")
        if not watch["embeddable"]:
            problems.append("YouTube says it cannot be played in another page")
        if watch.get("channel_id") and watch["channel_id"] != stream.get("channel_id"):
            problems.append(f"it belongs to channel {watch['channel_id']}, not the listed one")
    if oembed_status in (401, 403):
        problems.append("oEmbed says embedding is switched off")
    elif oembed_status != 200:
        problems.append(f"oEmbed answered HTTP {oembed_status}")
    same = bool(channel_live.get("live")) and channel_live.get("video_id") == stream.get("video_id")
    embed = "channel" if same else "video"
    if problems:
        return False, embed, "; ".join(problems)
    note = "the channel's live page shows this same video" if same else \
        "the channel's live page shows another stream, so the video id is used"
    return True, embed, f"live since {watch.get('live_since') or 'unknown'}; {note}"


async def _get(session: aiohttp.ClientSession, url: str) -> tuple[int, str]:
    """One polite request to YouTube: (status, text). Status 0 means it could not be reached."""
    try:
        async with session.get(url, headers=HEADERS, timeout=aiohttp.ClientTimeout(total=40)) as answer:
            return answer.status, await answer.text(errors="replace")
    except (aiohttp.ClientError, asyncio.TimeoutError):
        return 0, ""
    finally:
        await asyncio.sleep(PAUSE_SECONDS)


async def check(streams: list[dict]) -> list[dict]:
    """Ask YouTube about every stream; returns one result per stream, in order."""
    results = []
    channels: dict[str, dict] = {}
    # YouTube sends very long headers; aiohttp refuses them unless told otherwise.
    async with aiohttp.ClientSession(max_line_size=65536, max_field_size=65536) as session:
        for stream in streams:
            video, channel = stream.get("video_id", ""), stream.get("channel_id", "")
            _status, html = await _get(session, f"{HOST}/watch?v={video}")
            watch = read_watch(html)
            oembed_status, _text = await _get(
                session, f"{HOST}/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D{video}")
            if channel not in channels:
                _status, html = await _get(session, f"{HOST}/channel/{channel}/live")
                channels[channel] = read_watch(html)
            good, embed, words = verdict(stream, watch, oembed_status, channels[channel])
            results.append({"id": stream.get("id"), "good": good, "embed": embed, "words": words,
                            "watch": watch, "oembed": oembed_status, "channel_live": channels[channel]})
            print(f"{'ok  ' if good else 'FAIL'} {stream.get('id', '?'):<26} {video:<12} {embed:<8} {words}",
                  flush=True)
    return results


def record(listing: dict, results: list[dict], today: str) -> int:
    """Write what was found into the list (in memory). Returns how many video ids were renewed."""
    renewed = 0
    by_id = {result["id"]: result for result in results}
    for stream in listing["streams"]:
        result = by_id.get(stream.get("id"))
        if result is None:
            continue
        now = result["channel_live"]
        if result["good"]:
            # "channel" is only ever set by hand, for a channel known to run a
            # single stream. Here it can only be taken back: when the channel's
            # live page shows some other video, playing by channel would show that.
            if stream.get("embed") == "channel" and result["embed"] != "channel":
                stream["embed"] = "video"
            stream["live_since"] = result["watch"].get("live_since")
            stream["title"] = result["watch"].get("title") or stream.get("title")
            stream["checked"] = today
        elif (stream.get("embed") == "channel" and now.get("live") and now.get("embeddable")
              and now.get("video_id") and now.get("channel_id") == stream.get("channel_id")):
            # The old broadcast ended and the channel started a new one.
            stream["video_id"] = now["video_id"]
            stream["live_since"] = now.get("live_since")
            stream["checked"] = today
            renewed += 1
    listing["checked"] = today
    return renewed


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Check the hand-picked YouTube live streams.")
    parser.add_argument("--file", type=Path, default=LIST_FILE, help="the list to check")
    parser.add_argument("--only", action="append", default=[], help="check only this stream id (repeatable)")
    parser.add_argument("--write", action="store_true", help="record the result in the file")
    parser.add_argument("--dump", type=Path, help="also save everything YouTube said, as JSON, to this file")
    options = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    listing = json.loads(options.file.read_text(encoding="utf-8"))
    streams = [stream for stream in listing["streams"] if not options.only or stream.get("id") in options.only]
    results = asyncio.run(check(streams))
    bad = [result for result in results if not result["good"]]
    print(f"{len(results) - len(bad)} of {len(results)} streams are live and embeddable.")
    if options.dump:
        options.dump.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    if options.write:
        renewed = record(listing, results, date.today().isoformat())
        options.file.write_text(json.dumps(listing, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"Recorded in {options.file.name}" + (f"; {renewed} video id(s) renewed." if renewed else "."))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
