"""Check the hand-picked YouTube live streams in sources/youtube_streams.json.

Run by a maintainer, never by MAATS itself:

    .venv\\Scripts\\python.exe -m engine.cameras.tools.check_streams
    .venv\\Scripts\\python.exe -m engine.cameras.tools.check_streams --write

It asks YouTube ONE thing per stream, about a second apart: its public
oEmbed address (https://www.youtube.com/oembed?url=<the video's address>&format=json),
the address YouTube itself offers to any program that wants to embed a
video. The answer says:

  200       the video exists and may be played in another page; it also
            gives the video's title and the channel's name;
  401, 403  the owner has switched embedding off;
  404       the video is gone, or private.

Nothing else is read: no watch page, no channel page, and no cookie of any
kind is sent. The request names MAATS plainly in its User-Agent, and has no
key and no sign-in.

oEmbed cannot tell whether a stream is live right now, nor whether YouTube
marks it "Made For Kids". Both are checked by hand, on YouTube, before each
release (docs/ARCHITECTURE.md, "Made For Kids" and "Keeping the list"):
open each stream's page; a stream that has ended gets its new video id by
hand; a stream marked Made For Kids is removed from the list (the engine
also never offers one whose "made_for_kids" is true). The checker reminds
you of every stream whose "made_for_kids" is still null (not checked yet).

It prints one line per stream and ends with exit code 1 if any stream is not
embeddable, belongs to another channel than the one listed, or is marked
Made For Kids. With --write it also records, for the streams that passed,
today's date as "checked" and the title YouTube gave. A stream that fails is
never removed or changed for you: look at it and decide.
"""

import argparse
import asyncio
import json
import sys
from datetime import date
from pathlib import Path
from urllib.parse import quote

import aiohttp

from ... import PLAIN_USER_AGENT

LIST_FILE = Path(__file__).resolve().parent.parent / "sources" / "youtube_streams.json"
HOST = "https://www.youtube.com"
OEMBED = f"{HOST}/oembed"
PAUSE_SECONDS = 1.0
# Only who is asking, honestly, and what answer is wanted. No cookie.
HEADERS = {"User-Agent": PLAIN_USER_AGENT, "Accept": "application/json"}


def oembed_address(video_id: str) -> str:
    """YouTube's public oEmbed address for one video."""
    watch = f"{HOST}/watch?v={video_id}"
    return f"{OEMBED}?url={quote(watch, safe='')}&format=json"


def read_oembed(status: int, text: str) -> dict:
    """What an oEmbed answer says: may it be embedded, and whose video it is."""
    found = {"status": status, "embeddable": False, "title": None, "channel": None}
    if status != 200:
        return found
    try:
        answer = json.loads(text)
    except ValueError:
        return found
    if not isinstance(answer, dict) or answer.get("type") != "video" or "html" not in answer:
        return found
    title, channel = answer.get("title"), answer.get("author_name")
    found["embeddable"] = True
    found["title"] = title if isinstance(title, str) and title.strip() else None
    found["channel"] = channel if isinstance(channel, str) and channel.strip() else None
    return found


def verdict(stream: dict, found: dict) -> tuple[bool, str]:
    """(good?, one line of plain words) for one stream."""
    problems = []
    status = found.get("status")
    if status in (401, 403):
        problems.append("oEmbed says embedding is switched off")
    elif status == 404:
        problems.append("oEmbed says the video is gone or private")
    elif status != 200:
        problems.append(f"oEmbed answered HTTP {status}")
    elif not found.get("embeddable"):
        problems.append("oEmbed's answer could not be read")
    listed = (stream.get("channel") or "").strip()
    if found.get("embeddable") and found.get("channel") and found["channel"].strip() != listed:
        problems.append(f"oEmbed names the channel {found['channel']!r}, the list says {listed!r}")
    kids = stream.get("made_for_kids")
    if kids is True:
        problems.append("it is marked Made For Kids: take it out of the list")
    if problems:
        return False, "; ".join(problems)
    notes = ["embeddable"]
    if kids is None:
        notes.append("Made For Kids not checked yet: check it by hand")
    if stream.get("embed") == "channel":
        notes.append("plays by channel: look at the channel's Live tab by hand")
    return True, "; ".join(notes)


async def _get(session, url: str) -> tuple[int, str]:
    """One polite request to YouTube: (status, text). Status 0 means it could not be reached."""
    try:
        async with session.get(url, headers=HEADERS, allow_redirects=False,
                               timeout=aiohttp.ClientTimeout(total=40)) as answer:
            return answer.status, await answer.text(errors="replace")
    except (aiohttp.ClientError, asyncio.TimeoutError):
        return 0, ""
    finally:
        await asyncio.sleep(PAUSE_SECONDS)


async def check(streams: list[dict], session=None) -> list[dict]:
    """Ask oEmbed about every stream; returns one result per stream, in order."""
    if session is None:
        # No cookie is kept between requests either. YouTube sends very long
        # headers; aiohttp refuses them unless told otherwise.
        async with aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar(), max_line_size=65536,
                                         max_field_size=65536) as own:
            return await check(streams, own)
    results = []
    for stream in streams:
        video = stream.get("video_id", "")
        status, text = await _get(session, oembed_address(video))
        found = read_oembed(status, text)
        good, words = verdict(stream, found)
        results.append({"id": stream.get("id"), "good": good, "words": words, "oembed": found})
        print(f"{'ok  ' if good else 'FAIL'} {stream.get('id', '?'):<26} {video:<12} {words}", flush=True)
    return results


def record(listing: dict, results: list[dict], today: str) -> int:
    """Write what was found into the list (in memory): only for the streams
    that passed, the date and YouTube's title. Returns how many were recorded."""
    recorded = 0
    by_id = {result["id"]: result for result in results}
    for stream in listing["streams"]:
        result = by_id.get(stream.get("id"))
        if result is None or not result["good"]:
            continue
        stream["title"] = result["oembed"].get("title") or stream.get("title")
        stream["checked"] = today
        recorded += 1
    listing["checked"] = today
    return recorded


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Check the hand-picked YouTube live streams (oEmbed only).")
    parser.add_argument("--file", type=Path, default=LIST_FILE, help="the list to check")
    parser.add_argument("--only", action="append", default=[], help="check only this stream id (repeatable)")
    parser.add_argument("--write", action="store_true", help="record the result in the file")
    parser.add_argument("--dump", type=Path, help="also save everything oEmbed said, as JSON, to this file")
    options = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    listing = json.loads(options.file.read_text(encoding="utf-8"))
    streams = [stream for stream in listing["streams"] if not options.only or stream.get("id") in options.only]
    results = asyncio.run(check(streams))
    bad = [result for result in results if not result["good"]]
    unchecked = sum(1 for stream in streams if stream.get("made_for_kids") is None)
    print(f"{len(results) - len(bad)} of {len(results)} streams are embeddable.")
    print("oEmbed cannot tell whether a stream is live now: open each on YouTube by hand before a release."
          + (f" {unchecked} still need their Made For Kids mark checked by hand." if unchecked else ""))
    if options.dump:
        options.dump.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    if options.write:
        recorded = record(listing, results, date.today().isoformat())
        options.file.write_text(json.dumps(listing, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"Recorded {recorded} in {options.file.name}.")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
