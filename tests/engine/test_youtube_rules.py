"""YouTube's rules on the engine's side (docs/ARCHITECTURE.md, "The note before
the first stream", "Made For Kids"): the setting `youtube_note_ok`, which
the page sets once the user agreed to the note on YouTube's player, and the
rule that a stream marked Made For Kids is never offered. Nothing here
reaches the network."""

import json

import pytest

from engine.cameras.sources import youtube_streams
from engine.config import Settings
from engine.protocol import DEFAULT_SETTINGS


async def state(client) -> dict:
    reply = await client.get("/api/state")
    assert reply.status == 200
    return await reply.json()


# ------------------------------------------------------- the setting youtube_note_ok


def test_the_note_is_not_agreed_at_first():
    assert DEFAULT_SETTINGS["youtube_note_ok"] is False


async def test_agreeing_to_the_note_is_saved_and_kept(start, home):
    client = await start(source="none")
    assert (await state(client))["settings"]["youtube_note_ok"] is False
    reply = await client.put("/api/settings", json={"youtube_note_ok": True})
    assert reply.status == 200 and (await reply.json())["youtube_note_ok"] is True
    assert (await state(client))["settings"]["youtube_note_ok"] is True
    # Kept in settings.json, and read back at the next start.
    assert json.loads((home / "settings.json").read_text(encoding="utf-8"))["youtube_note_ok"] is True
    assert Settings(home / "settings.json").values["youtube_note_ok"] is True
    # Settings can ask again before the next stream: back to false.
    assert (await client.put("/api/settings", json={"youtube_note_ok": False})).status == 200
    assert Settings(home / "settings.json").values["youtube_note_ok"] is False


@pytest.mark.parametrize("wrong", [1, 0, "true", "yes", None, [], {}])
async def test_the_note_setting_takes_only_true_or_false(start, wrong):
    client = await start(source="none")
    reply = await client.put("/api/settings", json={"youtube_note_ok": wrong})
    assert reply.status == 400
    assert "youtube_note_ok must be true or false" in await reply.text()
    assert (await state(client))["settings"]["youtube_note_ok"] is False


def test_a_hand_edited_note_setting_that_is_not_a_bool_is_ignored(home):
    path = home / "settings.json"
    path.write_text(json.dumps({"youtube_note_ok": "yes", "units": "nautical"}), encoding="utf-8")
    values = Settings(path).values
    assert values["youtube_note_ok"] is False and values["units"] == "nautical"
    # A settings.json from before the note has none: the note shows before the first stream.
    path.write_text(json.dumps({"map_style": "dark"}), encoding="utf-8")
    assert Settings(path).values["youtube_note_ok"] is False


# ------------------------------------------------------------- Made For Kids


def entry(our_id, made_for_kids="absent"):
    stream = {"id": our_id, "name": f"Stream {our_id}", "lat": 54.0, "lon": 10.0, "kind": "port",
              "channel": "Sample Harbour TV", "channel_id": "UC" + "a" * 22, "video_id": "abcdefghij" + our_id[-1],
              "embed": "video"}
    if made_for_kids != "absent":
        stream["made_for_kids"] = made_for_kids
    return stream


def test_a_stream_made_for_kids_is_never_offered():
    listing = {"streams": [entry("kids-1", True), entry("not-kids-2", False), entry("unchecked-3", None),
                           entry("older-list-4"), entry("odd-5", "no"), entry("odd-6", 1)]}
    source = youtube_streams.YouTubeStreams()
    cameras = source.read(json.dumps(listing).encode())
    assert [camera.id for camera in cameras] == ["c:youtube:not-kids-2", "c:youtube:unchecked-3",
                                                 "c:youtube:older-list-4"]
    # Anything but true, false or null is not a status anyone checked: dropped as well, to be safe.
    assert source.report["dropped"] == {"made for kids": 1, "made for kids: not true, false or null": 2}


def test_the_shipped_list_says_for_every_stream_whether_it_is_made_for_kids():
    listing = json.loads(youtube_streams.LIST_FILE.read_text(encoding="utf-8"))
    assert "made_for_kids" in listing["fields"]
    for stream in listing["streams"]:
        # null: not checked yet (a maintainer checks each by hand on YouTube before a release).
        assert "made_for_kids" in stream and stream["made_for_kids"] in (None, False), stream["id"]
