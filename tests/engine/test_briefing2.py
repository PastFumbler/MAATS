"""The World briefing, part 2 (docs/ARCHITECTURE.md, "World briefing (part 2)"): written mode with a stand-in
Ollama, press headlines put under its themes by the app (never given to the model, never written), places for
the map, past briefings, Stop, the daily run, and the new routes and settings.

No real Ollama is ever asked: the stand-in is a small server on 127.0.0.1 started by each test. No test depends on
the real power state (one only checks that this PC's answer is one of the three). Every word is made up.
"""

import asyncio
import json
import sys
import time
from datetime import datetime, timedelta, timezone

import pytest

import engine.briefing.facts as facts_module
from engine.briefing import DailyRun, Held, on_mains
from engine.briefing.daily import at
from engine.briefing.facts import build
from engine.briefing.power import status_of
from engine.briefing.prompt import OPTIONS, OPTIONS_WRITTEN, SCHEMA, SCHEMA_WRITTEN
from engine.news.fake import PRESS
from test_briefing import (HOUR, KITE, Gather, alert, call, day_file, fake_ollama, figure,  # noqa: F401
                           finished, layers_on, made, page, service, until)

TODAY = "2026-12-22"
WRITTEN = {"tldr_ai": True, "tldr_model": "", "briefing_mode": "written"}
FACTS_MODE = {"tldr_ai": True, "tldr_model": "", "briefing_mode": "facts"}
PUBLISHER = "Made-up Daily"


class Where:
    """A stand-in for the busiest places' matching: one made-up country, Testland (TL)."""

    def named(self, words):
        return ["TL"] if "Testland" in (words or "") else []

    def at(self, lat, lon):
        return ["TL"] if 0 <= lat <= 10 and 0 <= lon <= 10 else []

    def describe(self, key):
        if key == "TL":
            return {"key": "TL", "name": "Testland", "kind": "country", "lat": 5.0, "lon": 5.0, "bbox": [0, 0, 10, 10]}
        return None


def story(title, *, ago=HOUR, keys=("TL",), tags=("weather",), n=0, source_id="press-made-up"):
    return {"news_id": f"n:{source_id}:{n:012x}", "source_id": source_id, "publisher": PUBLISHER, "title": title,
            "published": time.time() - ago, "tags": tuple(tags), "keys": tuple(keys),
            "link": f"https://news.example.com/story/{n}"}


STORIES = [story("Testland ferry crews strike on the coast", ago=1 * HOUR, n=1),
           story("Testland storm closes two harbours", ago=2 * HOUR, n=2),
           story("Testland grain exports pick up", ago=3 * HOUR, tags=("trade",), n=3),
           story("Testland lighthouse gets a new keeper", ago=4 * HOUR, tags=("other",), n=4),
           story("Testland storm of last year remembered", ago=30 * HOUR, n=5),
           story("Tanker rates climb again", ago=2 * HOUR, keys=(), tags=("oil",), n=6),
           story("Shipping company names a new chief", ago=2 * HOUR, keys=(), tags=("other",), n=7)]
TITLES = [one["title"] for one in STORIES]


def press_gather(**more):
    return Gather(news=[alert("Storm warning for Testland")], figures=[figure(74.12, "2026-12-18")],
                  press=list(STORIES), where=Where(), **more)


def answer_of(themes, lead="", lead_facts=()):
    return json.dumps({"lead": {"text": lead, "facts": list(lead_facts)}, "themes": themes})


@pytest.fixture
def utc(monkeypatch):
    monkeypatch.setattr(facts_module, "ZONE", timezone.utc)


def utc_at(day, clock="12:00"):
    return datetime.fromisoformat(f"{day}T{clock}:00+00:00").timestamp()


def write(folder, name, doc):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text(json.dumps(doc), encoding="utf-8")


def local_today() -> str:
    return datetime.fromtimestamp(time.time()).date().isoformat()


# ------------------------------------------------------------ written mode

async def test_written_request_uses_its_schema_system_and_options(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "sentences": [
        {"text": "A storm warning stands for Testland.", "facts": ["F02"]}]}])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, gather=press_gather())
    await made(briefing)
    body = fake_ollama.generated()[0]
    assert body["format"] == SCHEMA_WRITTEN and body["options"] == OPTIONS_WRITTEN
    assert body["options"]["num_predict"] == 1400 and body["options"]["temperature"] == 0
    assert "sentences" in body["prompt"] and "Under each theme write 1 to 3 short plain sentences" in body["system"]


async def test_written_briefing_keeps_checked_sentences_and_counts_replaced(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of(
        [{"title": "Storms", "sentences": [{"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]},
                                           {"text": "Brent rose to 99 dollars.", "facts": ["F01"]}]},
         {"title": "Oil", "sentences": [{"text": "Brent stood at 74.12 dollars a barrel.", "facts": ["F01"]}]}],
        "A storm warning stands for Testland.", ["F02"])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, gather=press_gather())
    await made(briefing)
    doc = briefing.latest
    assert doc["mode"] == "written" and doc["by"] == "button" and doc["replaced"] == 1 and doc["why"] is None
    assert doc["lead"] == {"text": "A storm warning stands for Testland.", "facts": ["F02"], "replaced": False,
                           "why": None}
    first = doc["themes"][0]["sentences"]
    assert first[0]["text"] == "A storm warning stands for Testland." and first[1]["replaced"] is True
    stored = day_file(tmp_path, local_today())
    assert stored["mode"] == "written" and stored["replaced"] == 1
    assert stored["themes"][0]["sentences"] == first
    seen = await briefing.today()
    assert seen["replaced"] == 1 and seen["themes"][0]["sentences"][1]["text"] is None


async def test_written_discard_shows_the_order_view_with_its_why(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "sentences": [
        {"text": "Brent will rise to 99 [F01].", "facts": ["F01"]},
        {"text": "A storm hit Fakeville [F02].", "facts": ["F02"]},
        {"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]}]}])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, gather=press_gather())
    await made(briefing)
    doc = briefing.latest
    assert doc["why"] == "written-discarded" and doc["replaced"] == 0 and doc["lead"] is None
    assert [(theme["facts"], theme["sentences"]) for theme in doc["themes"]] == [(["F01", "F02"], [])]
    assert doc["dropped"]["written"] == "too-many-replaced"


async def test_facts_mode_is_part_one_exactly(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F02"]}, {"title": "Oil", "facts": ["F01"]}])
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE, gather=press_gather())
    await made(briefing)
    body = fake_ollama.generated()[0]
    assert body["format"] == SCHEMA and body["options"] == OPTIONS
    doc = briefing.latest
    assert doc["mode"] == "facts" and all(theme["sentences"] == [] for theme in doc["themes"])


# ------------------------------------------------------------ press under a theme

async def test_press_is_attached_by_place_and_topic_up_to_three(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F02"]}, {"title": "Oil", "facts": ["F01"]}])
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE, gather=press_gather())
    await made(briefing)
    doc = briefing.latest
    storms, oil = doc["themes"]
    titles = {entry["n"]: entry["title"] for entry in doc["press"]}
    # The place first (a matching topic ranks higher), newest next; the story older than 24 hours never.
    assert [titles[n] for n in storms["press"]] == [TITLES[0], TITLES[1], TITLES[2]]
    # A market theme with no place: a story of its topic only ("other" never matches).
    assert [titles[n] for n in oil["press"]] == ["Tanker rates climb again"]
    assert TITLES[4] not in titles.values() and TITLES[6] not in titles.values()


async def test_press_never_reaches_the_model(tmp_path, fake_ollama):
    for settings, answer in ((WRITTEN, answer_of([{"title": "Storms", "sentences": [
            {"text": "A storm warning stands for Testland.", "facts": ["F02"]}]}])),
            (FACTS_MODE, answer_of([{"title": "Storms", "facts": ["F02"]}]))):
        fake_ollama.answer = answer
        briefing = service(tmp_path, fake_ollama, settings=settings, gather=press_gather())
        await made(briefing)
        assert briefing.latest["press"]
    bodies = json.dumps(fake_ollama.generated())
    for title in TITLES:
        assert title not in bodies
    assert PUBLISHER not in bodies


async def test_press_is_never_written(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F02"]}, {"title": "Oil", "facts": ["F01"]}])
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE, gather=press_gather())
    await made(briefing)
    folder = tmp_path / "briefings"
    on_disk = "".join(path.read_text(encoding="utf-8") for path in folder.iterdir())
    for title in TITLES:
        assert title not in on_disk
    stored = day_file(tmp_path, local_today())
    assert stored["press"] and all(set(entry) == {"n", "source_id", "publisher", "link"} for entry in stored["press"])
    assert stored["press"][0]["publisher"] == PUBLISHER and stored["press"][0]["link"].startswith("https://")


async def test_press_title_only_in_todays_answer_and_a_past_day_has_none(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F02"]}])
    shown = {"ok": True}
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE, gather=press_gather())
    briefing._press_ok = lambda source_id, link: shown["ok"]
    await made(briefing)
    today = await briefing.today()
    assert today["press"][0] == {"n": 0, "publisher": PUBLISHER, "title": TITLES[0], "age": "1 hour old"}
    assert all("link" not in entry and "source_id" not in entry for entry in today["press"])
    from_file = await briefing.day(today["day"])
    assert from_file["press"][0] == {"n": 0, "publisher": PUBLISHER, "title": None, "age": None}
    # The publisher switched off (or News off) since: its headline is no longer sent.
    shown["ok"] = False
    assert (await briefing.today())["press"][0]["title"] is None
    assert await briefing.press_link(today["day"], 0) == ("press-made-up", "https://news.example.com/story/1")
    assert await briefing.press_link(today["day"], 9) is None


async def test_press_matched_through_a_favourite_only_is_not_attached(tmp_path, fake_ollama):
    row = {**KITE, "lat": 5.0, "lon": 5.0, "near": "Testland", "seen": time.time()}
    fake_ollama.answer = answer_of([{"title": "Your plane", "facts": ["F01"]}])
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE, still_shown=lambda ref: True,
                       gather=Gather(favourites=[row], press=list(STORIES), where=Where()))
    await made(briefing)
    doc = briefing.latest
    assert doc["facts"][0]["kind"] == "favourite" and doc["facts"][0]["place"]["lat"] == 5.0
    assert doc["themes"][0]["press"] == [] and doc["press"] == []


async def test_a_sentence_citing_a_hidden_favourite_goes_and_is_never_written(tmp_path, fake_ollama):
    row = {**KITE, "seen": time.time()}
    fake_ollama.answer = answer_of([
        {"title": "Your plane", "sentences": [
            {"text": "Your favourite plane Made-up Kite is live now near Testport [F02].", "facts": ["F02"]},
            {"text": "Brent stood at 74.12 dollars a barrel [F01].", "facts": ["F01"]}]}])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, still_shown=lambda ref: True,
                       gather=Gather(figures=[figure(74.12, "2026-12-18")], favourites=[row]))
    await made(briefing)
    assert "Kite" in json.dumps(await briefing.today())
    on_disk = "".join(path.read_text(encoding="utf-8") for path in (tmp_path / "briefings").iterdir())
    assert "Kite" not in on_disk and "p:abc" not in on_disk
    stored = day_file(tmp_path, local_today())
    assert [one["facts"] for one in stored["themes"][0]["sentences"]] == [["F01"]]
    assert stored["themes"][0]["title"] is None
    briefing.forget("p:abc")
    assert "Kite" not in json.dumps(briefing.latest)
    seen = await briefing.today()
    assert [one["facts"] for one in seen["themes"][0]["sentences"]] == [["F01"]]


def test_fact_places_from_alerts_hazards_advisories_world(utc):
    now = utc_at(TODAY)
    news = alert("Storm warning for Testland")
    news.published = now - HOUR
    news.lat, news.lon, news.place = 3.0, 4.0, "Off Testland"
    hazard = {"id": "h:1", "kind": "earthquake", "source_id": "fake-hazards", "title": "Earthquake of magnitude 5.1",
              "severity": 2, "time": now - HOUR, "place": "near Testland", "lat": 6.0, "lon": 7.0, "credit": "x"}
    advisories = {"govs": [{"id": "us", "name": "US", "source": "Made-up State", "answered": now - HOUR,
                            "reading": None, "levels": ["a", "b", "c", "d"]}],
                  "rows": [{"key": "TL", "name": "Testland", "advice": {"us": {
                      "level": 3, "words": "Reconsider", "whole": 3, "changed": now - 2 * HOUR}}}]}
    world = {"days": [{"day": TODAY, "page": "https://en.wikipedia.org/wiki/x", "groups": [{"name": "Made-up", "events": [
        {"text": "Made-up talks in Testland.", "places": ["Testland"], "countries": ["TL"], "keys": ["TL"],
         "spot": {"name": "Testland", "lat": 5.0, "lon": 5.0, "bbox": [0, 0, 10, 10]}}]}]}]}
    held = Held(now=now, news=[news], hazards=[hazard], advisories=advisories, world=world, where=Where(),
                figures=[figure(74.12, "2026-12-18")], made_up=True)
    facts = {fact.kind: fact for fact in build(held, today=TODAY)}
    assert facts["alert"].place == {"name": "Off Testland", "lat": 3.0, "lon": 4.0, "bbox": None}
    assert facts["alert"].keys == ("TL",)
    assert facts["hazard"].place["lat"] == 6.0 and facts["hazard"].tags == ("weather",)
    assert facts["advisory"].place["name"] == "Testland" and facts["advisory"].keys == ("TL",)
    assert facts["world"].place["bbox"] == [0, 0, 10, 10] and facts["world"].keys == ("TL",)
    assert facts["market"].place is None and facts["market"].keys == () and facts["market"].tags == ("oil",)
    assert "keys" not in facts["alert"].answer() and facts["alert"].answer()["place"]["name"] == "Off Testland"


class CountingWhere(Where):
    """Where, counting its lookups (each costs time on the engine's loop in the app)."""

    def __init__(self):
        self.calls = 0

    def named(self, words):
        self.calls += 1
        return super().named(words)

    def at(self, lat, lon):
        self.calls += 1
        return super().at(lat, lon)

    def describe(self, key):
        self.calls += 1
        return super().describe(key)


def test_places_are_looked_up_only_for_the_facts_kept(utc):
    # A winter-storm day: 1,500 weather alerts, 1,500 official alerts, 300 travel-advice changes, 300 notices.
    now = utc_at(TODAY)
    hazards = [{"id": f"h:{n}", "kind": "storm", "source_id": "fake-hazards", "title": f"Winter storm warning {n}",
                "severity": 2, "time": now - HOUR - n, "place": "near Testland", "lat": 5.0, "lon": 5.0,
                "credit": "x"} for n in range(1500)]
    news = []
    for n in range(1500):
        one = alert(f"Storm warning {n} for Testland")
        one.published = now - HOUR - n
        news.append(one)
    rows = [{"key": "TL", "name": f"Testland {n}", "advice": {"us": {"level": 3, "words": "Reconsider", "whole": 3,
                                                                     "changed": now - HOUR - n}}} for n in range(300)]
    advisories = {"govs": [{"id": "us", "name": "US", "source": "Made-up State", "answered": None, "reading": None,
                            "levels": ["a", "b", "c", "d"]}], "rows": rows}
    outbreaks = [{"id": f"o:{n}", "source_id": "fake-outbreaks", "agency_name": "Made-up agency", "time": now - n,
                  "title": f"Notice {n}", "countries": ["TL"]} for n in range(300)]
    where = CountingWhere()
    held = Held(now=now, news=news, hazards=hazards, advisories=advisories, outbreaks=outbreaks, where=where,
                made_up=True)
    began = time.perf_counter()
    facts = build(held, today=TODAY)
    took = time.perf_counter() - began
    kinds = [fact.kind for fact in facts]
    assert kinds.count("hazard") == 6 and kinds.count("alert") == 10 and kinds.count("advisory") == 7
    assert kinds.count("outbreak") == 5
    # At most a few lookups for each fact kept (point, words, described), never one for each record held.
    assert where.calls <= 3 * (6 + 10 + 7 + 5), where.calls
    assert took < 1.0, took


# ------------------------------------------------------------ past briefings

PART_ONE = {"format": 1, "day": "2026-12-20", "made": 1.0, "gathered": 1.0, "seconds": 1.0, "model": "qwen2.5:3b",
            "why": None, "chosen": None, "models": [], "lead": None,
            "themes": [{"title": "Oil", "kind": "market", "facts": ["F01"]}],
            "facts": [{"id": "F01", "kind": "market", "level": None, "source": "Made-up", "day": "2026-12-20",
                       "date": "20 Dec 2026", "age": "from today", "age_days": 0, "text": "Brent: 74.12.",
                       "credit": "", "world_day": None}],
            "off": [], "since": None, "wikipedia": [], "dropped": None}


async def test_part_one_day_file_reads_as_facts_mode(tmp_path, utc):
    write(tmp_path / "briefings", "2026-12-20.json", PART_ONE)
    briefing = service(tmp_path, None, clock=lambda: utc_at(TODAY))
    seen = await briefing.day("2026-12-20")
    assert seen["mode"] == "facts" and seen["by"] == "button" and seen["replaced"] == 0 and seen["press"] == []
    assert seen["themes"][0]["sentences"] == [] and seen["themes"][0]["press"] == []
    assert seen["facts"][0]["place"] is None
    assert await briefing.days() == [{"day": "2026-12-20", "date": "20 Dec 2026", "made": 1.0, "model": "qwen2.5:3b",
                                      "mode": "facts", "by": "button", "replaced": 0, "kind": "ordered"}]


async def test_days_lists_newest_first_within_30_days_and_skips_snapshots_and_drafts(tmp_path, utc):
    folder = tmp_path / "briefings"
    for day in ("2026-12-21", "2026-12-19", "2026-11-23", "2026-11-22", "2026-12-23"):
        write(folder, f"{day}.json", {**PART_ONE, "day": day, "mode": "written", "by": "daily", "replaced": 2})
    write(folder, "2026-12-18.snapshot.json", {"format": 1, "day": "2026-12-18"})
    write(folder, "2026-12-17.json.tmp", {**PART_ONE, "day": "2026-12-17"})
    write(folder, "2026-12-16.json", {**PART_ONE, "day": "2026-12-15"})          # its day does not match
    write(folder, "daily.json", {"format": 1, "day": "2026-12-21"})
    write(folder, "notes.txt", {})
    briefing = service(tmp_path, None, clock=lambda: utc_at(TODAY))
    days = await briefing.days()
    assert [one["day"] for one in days] == ["2026-12-21", "2026-12-19", "2026-11-23"]
    assert days[0] == {"day": "2026-12-21", "date": "21 Dec 2026", "made": 1.0, "model": "qwen2.5:3b",
                       "mode": "written", "by": "daily", "replaced": 2, "kind": "written"}
    assert briefing.folder.read_daily() == "2026-12-21"
    # A prune keeps daily.json and removes a draft of it.
    write(folder, "daily.json.tmp", {})
    briefing.folder.prune(TODAY)
    assert (folder / "daily.json").is_file() and not (folder / "daily.json.tmp").exists()


async def test_days_say_what_was_shown_not_only_the_model(tmp_path, utc, fake_ollama):
    folder = tmp_path / "briefings"
    write(folder, "2026-12-21.json", {**PART_ONE, "day": "2026-12-21", "mode": "written", "why": "ai-slow",
                                      "themes": []})
    write(folder, "2026-12-20.json", {**PART_ONE, "mode": "facts", "why": "ai-failed", "themes": []})
    write(folder, "2026-12-19.json", {**PART_ONE, "day": "2026-12-19", "model": None, "themes": []})
    write(folder, "2026-12-18.json", {**PART_ONE, "day": "2026-12-18", "mode": "written", "why": "written-discarded"})
    briefing = service(tmp_path, None, clock=lambda: utc_at(TODAY))
    assert [(one["day"], one["model"], one["kind"]) for one in await briefing.days()] == [
        ("2026-12-21", "qwen2.5:3b", "plain"), ("2026-12-20", "qwen2.5:3b", "plain"), ("2026-12-19", None, "plain"),
        ("2026-12-18", "qwen2.5:3b", "set-aside")]


async def test_a_set_aside_written_briefing_is_listed_as_set_aside(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "sentences": [
        {"text": "Brent will rise to 99 [F01].", "facts": ["F01"]},
        {"text": "A storm hit Fakeville [F02].", "facts": ["F02"]},
        {"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]}]}])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, gather=press_gather())
    await made(briefing)
    listed = (await briefing.days())[0]
    assert listed["model"] and listed["replaced"] == 0 and listed["kind"] == "set-aside"


async def test_a_failed_written_lead_is_kept_as_its_facts_and_counted(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of(
        [{"title": "Storms", "sentences": [{"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]},
                                           {"text": "A storm warning stands [F99].", "facts": ["F99"]}]},
         {"title": "Oil", "sentences": [{"text": "Brent stood at 74.12 dollars a barrel.", "facts": ["F01"]},
                                        {"text": "Brent stood at 74.12 dollars a barrel on 18 Dec 2026.",
                                         "facts": ["F01"]}]},
         {"title": "More", "sentences": [{"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]},
                                         {"text": "Brent stood at 74.12 dollars a barrel.", "facts": ["F01"]}]}],
        "Brent will soar [F01].", ["F01"])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, gather=press_gather())
    await made(briefing)
    doc = briefing.latest
    assert doc["why"] is None and doc["replaced"] == 1 and doc["left_out"] == 1
    assert doc["lead"] == {"text": None, "facts": ["F01"], "replaced": True, "why": "cause-word"}
    stored = day_file(tmp_path, local_today())
    assert stored["lead"] == doc["lead"] and stored["replaced"] == 1 and stored["left_out"] == 1
    seen = await briefing.today()
    assert seen["lead"]["replaced"] is True and seen["replaced"] == 1 and seen["left_out"] == 1


async def test_a_sentence_about_a_favourite_citing_other_facts_is_replaced_and_never_written(tmp_path, fake_ollama):
    row = {**KITE, "seen": time.time()}
    fake_ollama.answer = answer_of([
        {"title": "Your favourite plane", "sentences": [
            {"text": "Your favourite plane is live now over Testland [F02].", "facts": ["F02"]},
            {"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]}]},
        {"title": "Oil", "sentences": [{"text": "Brent stood at 74.12 dollars a barrel [F01].", "facts": ["F01"]},
                                       {"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]}]},
        {"title": "More", "sentences": [{"text": "Brent stood at 74.12 dollars a barrel [F01].", "facts": ["F01"]},
                                        {"text": "A storm warning stands for Testland [F02].", "facts": ["F02"]}]}],
        "Your favourite plane is over Testland [F02].", ["F02"])
    briefing = service(tmp_path, fake_ollama, settings=WRITTEN, still_shown=lambda ref: True,
                       gather=Gather(news=[alert("Storm warning for Testland")], figures=[figure(74.12, "2026-12-18")],
                                     favourites=[row]))
    await made(briefing)
    assert any(fact["kind"] == "favourite" for fact in briefing.latest["facts"])
    first = briefing.latest["themes"][0]
    assert first["title"] is None and first["sentences"][0]["why"] == "favourite-word"
    assert briefing.latest["lead"]["why"] == "favourite-word"
    on_disk = "".join(path.read_text(encoding="utf-8") for path in (tmp_path / "briefings").iterdir()).lower()
    on_disk = on_disk.replace('"favourite-word"', "")         # the checker's code only, no words of the model's
    assert "favourite" not in on_disk and "your" not in on_disk and "kite" not in on_disk


def test_the_last_guard_takes_words_of_a_favourite_out_of_what_is_written():
    from engine.briefing.service import no_favourite_words
    doc = {"mode": "written", "replaced": 0, "lead": {"text": "Your plane is over Testland.", "facts": ["F01"],
                                                      "replaced": False, "why": None},
           "themes": [{"title": "Favourites", "facts": ["F01"], "sentences": [
               {"text": "A favourite ship is near Testland.", "facts": ["F01"], "replaced": False, "why": None},
               {"text": "A storm warning stands for Testland.", "facts": ["F01"], "replaced": False, "why": None}]}]}
    clean = no_favourite_words(doc)
    assert clean["themes"][0]["title"] is None and clean["replaced"] == 2
    assert clean["themes"][0]["sentences"][0] == {"text": None, "facts": ["F01"], "replaced": True,
                                                  "why": "favourite-word"}
    assert clean["themes"][0]["sentences"][1]["text"] == "A storm warning stands for Testland."
    assert clean["lead"]["text"] is None and clean["lead"]["replaced"] is True
    ordered = no_favourite_words({"mode": "facts", "lead": {"text": "Yours is near.", "facts": ["F01"]},
                                  "themes": [{"title": "Oil", "facts": ["F01"]}]})
    assert ordered["lead"] is None and ordered["themes"][0]["title"] == "Oil"


# ------------------------------------------------------------ Stop

async def test_stop_ends_the_request_keeps_nothing_and_says_stopped(tmp_path, fake_ollama):
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F02"]}])
    fake_ollama.delay = 5.0
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE)
    job = briefing.start()
    async with asyncio.timeout(5):
        while job.step != "writing" or not fake_ollama.generated():
            await asyncio.sleep(0.01)
    began = time.monotonic()
    assert await briefing.cancel() == "stopped"
    assert job.state == "stopped" and job.answer(time.monotonic())["state"] == "stopped"
    assert briefing.latest is None and not (tmp_path / "briefings").exists()
    async with asyncio.timeout(3):
        while fake_ollama.closed < 1:
            await asyncio.sleep(0.02)
    assert time.monotonic() - began < 3 and fake_ollama.closed == 1
    assert briefing.client.busy_with is None


async def test_stop_with_nothing_running_and_while_saving(tmp_path, fake_ollama):
    briefing = service(tmp_path, fake_ollama, settings=FACTS_MODE)
    assert await briefing.cancel() == "none"
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F02"]}])
    fake_ollama.delay = 0.5
    job = briefing.start()
    async with asyncio.timeout(5):
        while job.step != "writing":
            await asyncio.sleep(0.01)
    job.step = "saving"                     # as it is while the file is written
    assert await briefing.cancel() == "saving" and not job.task.done()
    await asyncio.gather(job.task)
    assert job.state == "done" and await briefing.cancel() == "none"


# ------------------------------------------------------------ the daily run

class Clock:
    def __init__(self, at_):
        self.now = at_

    def __call__(self):
        return self.now


def daily_of(tmp_path, clock, *, time_="07:00", news=True, power=True):
    briefing = service(tmp_path, None, settings={"tldr_ai": False}, clock=clock,
                       gather=Gather(figures=[figure(74.12, "2026-12-18")]))
    state = {"time": time_, "news": news, "power": power}
    run = DailyRun(briefing, setting=lambda: state["time"], news_on=lambda: state["news"],
                   power=lambda: state["power"], clock=clock, start_delay=0, nap_most=0.02, retry_s=60)
    return run, briefing, state


async def settle(run, briefing, seconds=2.0):
    """Until the daily run has had its go (an outcome), and a briefing it started has ended."""
    async with asyncio.timeout(seconds):
        while run.outcome is None:
            await asyncio.sleep(0.01)
        while briefing.running:
            await asyncio.sleep(0.01)


async def test_daily_due_at_its_time_and_not_before(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "06:59"))
    run, briefing, _state = daily_of(tmp_path, clock)
    run.started = clock.now
    assert run.due(clock.now) == utc_at(TODAY, "07:00")
    run.start()
    await asyncio.sleep(0.2)
    assert briefing.job is None and run.outcome is None
    clock.now = utc_at(TODAY, "07:00") + 30
    await settle(run, briefing)
    assert run.outcome == "made" and briefing.job.by == "daily" and briefing.job.state == "done"
    assert run.due(clock.now) == utc_at("2026-12-23", "07:00")
    await run.stop()


async def test_daily_off_sleeps_without_spinning(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "09:00"))
    run, briefing, _state = daily_of(tmp_path, clock, time_="")
    run.start()
    await asyncio.sleep(0.3)
    assert run.dues <= 2 and briefing.job is None
    await run.stop()


async def test_daily_runs_at_first_start_after_the_time(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "09:30"))
    run, briefing, _state = daily_of(tmp_path, clock)
    run.start()
    await settle(run, briefing)
    assert run.outcome == "made" and briefing.latest["by"] == "daily"
    assert briefing.folder.read_daily() == TODAY
    await run.stop()


def test_daily_waits_after_the_engine_starts(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "09:30"))
    run, _briefing, _state = daily_of(tmp_path, clock)
    run.start_delay = 120
    run.started = clock.now
    assert run.due(clock.now) == clock.now + 120


async def test_daily_not_when_a_briefing_exists_for_the_day(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "09:30"))
    run, briefing, _state = daily_of(tmp_path, clock)
    await made(briefing)                                # by the button, earlier today
    run.start()
    await settle(run, briefing)
    assert run.outcome == "made-already" and briefing.job.by == "button"
    await run.stop()
    # A new engine (nothing in memory): the file says so.
    again, other, _state = daily_of(tmp_path, clock)
    again.start()
    await settle(again, other)
    assert again.outcome == "made-already" and other.job is None
    await again.stop()


async def test_daily_never_twice_a_day(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "07:00"))
    run, briefing, _state = daily_of(tmp_path, clock)
    run.start()
    await settle(run, briefing)
    first = briefing.job
    (tmp_path / "briefings" / f"{TODAY}.json").unlink()      # even with its file gone
    briefing.latest = None
    clock.now = utc_at(TODAY, "18:00")
    run.poke()
    await asyncio.sleep(0.2)
    assert briefing.job is first
    await run.stop()
    # A restart the same day: daily.json says it ran.
    again, other, _state = daily_of(tmp_path, clock)
    again.start()
    await asyncio.sleep(0.2)
    assert other.job is None and again.tried_day == TODAY
    await again.stop()


@pytest.mark.parametrize("power, outcome", [(False, "battery"), (None, "power-unknown")])
async def test_daily_skips_on_battery_and_on_unknown_power(tmp_path, utc, power, outcome):
    clock = Clock(utc_at(TODAY, "07:00"))
    run, briefing, _state = daily_of(tmp_path, clock, power=power)
    run.start()
    await settle(run, briefing)
    assert run.outcome == outcome and briefing.job is None
    assert briefing.folder.read_daily() is None                # a skip is noted in memory only
    await run.stop()


async def test_daily_skips_while_news_is_off(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "07:00"))
    run, briefing, _state = daily_of(tmp_path, clock, news=False)
    run.start()
    await settle(run, briefing)
    assert run.outcome == "news-off" and briefing.job is None
    await run.stop()


async def test_daily_waits_while_one_is_being_made_by_hand(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "07:00"))
    run, briefing, _state = daily_of(tmp_path, clock)
    gate = asyncio.Event()

    class Slow(Gather):
        async def __call__(self, now):
            await gate.wait()
            return await super().__call__(now)

    briefing._gather = Slow(figures=[figure(74.12, "2026-12-18")])
    briefing.start()
    run.start()
    async with asyncio.timeout(1):
        while run.outcome is None:
            await asyncio.sleep(0.01)
    assert run.outcome == "busy" and run.tried_day is None and run.retry_at == clock.now + 60
    gate.set()
    await run.stop()
    await briefing.stop()


async def test_daily_setting_a_time_already_past_does_not_run_today(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "09:00"))
    run, briefing, state = daily_of(tmp_path, clock, time_="")
    run.start()
    await asyncio.sleep(0.05)
    state["time"] = "07:00"
    await run.changed()
    await asyncio.sleep(0.2)
    # Noted as a time that had passed, apart from a day that really ran.
    assert briefing.job is None and run.tried_day is None and run.passed == (TODAY, "07:00")
    assert briefing.folder.read_daily() is None and briefing.folder.read_passed() == (TODAY, "07:00")
    assert run.due(clock.now) == utc_at("2026-12-23", "07:00")
    await run.stop()
    # A restart later that day with the same time: still not today.
    clock.now = utc_at(TODAY, "10:00")
    again, other, state3 = daily_of(tmp_path, clock, time_="07:00")
    again.start()
    await asyncio.sleep(0.2)
    assert other.job is None and again.passed == (TODAY, "07:00") and again.outcome is None
    # ... but a time still to come today, chosen then, runs today.
    state3["time"] = "10:30"
    await again.changed()
    assert again.passed is None and again.due(clock.now) == utc_at(TODAY, "10:30")
    await again.stop()
    clock.now = utc_at(TODAY, "09:00")
    # A time still to come today does run today.
    other = tmp_path / "other"
    other.mkdir()
    later, _second, state2 = daily_of(other, clock, time_="")
    later.start()
    await asyncio.sleep(0.05)
    state2["time"] = "10:00"
    await later.changed()
    assert later.tried_day is None and later.due(clock.now) == utc_at(TODAY, "10:00")
    await later.stop()


async def test_daily_an_earlier_time_chosen_in_passing_does_not_cancel_todays_run(tmp_path, utc):
    # At 09:00, 08:00 is chosen by mistake (or passed through with the arrow keys), then 10:00.
    clock = Clock(utc_at(TODAY, "09:00"))
    run, briefing, state = daily_of(tmp_path, clock, time_="")
    run.start()
    await asyncio.sleep(0.05)
    state["time"] = "08:00"
    await run.changed()
    assert run.due(clock.now) == utc_at("2026-12-23", "08:00")
    state["time"] = "10:00"
    await run.changed()
    assert run.tried_day is None and run.passed is None and run.due(clock.now) == utc_at(TODAY, "10:00")
    clock.now = utc_at(TODAY, "10:00") + 5
    run.poke()
    await settle(run, briefing)
    assert run.outcome == "made" and briefing.latest["by"] == "daily"
    assert briefing.folder.read_daily() == TODAY
    await run.stop()
    # A restart that day after 08:00 was noted, with 10:00 set: the note was for another time, and today's run is
    # there already, so nothing more.
    again, other, _state = daily_of(tmp_path, clock, time_="10:00")
    again.start()
    await asyncio.sleep(0.2)
    assert other.job is None and again.tried_day == TODAY
    await again.stop()


async def test_daily_a_passed_note_for_another_time_does_not_stop_a_first_start_run(tmp_path, utc):
    folder = tmp_path / "briefings"
    write(folder, "daily.json", {"format": 1, "passed": {"day": TODAY, "time": "08:00"}})
    clock = Clock(utc_at(TODAY, "11:00"))
    run, briefing, _state = daily_of(tmp_path, clock, time_="10:00")
    run.start()
    await settle(run, briefing)
    assert run.outcome == "made"
    await run.stop()


async def test_daily_run_marks_its_briefing_by_daily(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "08:00"))
    run, briefing, _state = daily_of(tmp_path, clock)
    run.start()
    await settle(run, briefing)
    assert day_file(tmp_path, TODAY)["by"] == "daily"
    assert (await briefing.today())["by"] == "daily"
    assert (await briefing.days())[0]["by"] == "daily"
    await run.stop()


async def test_daily_does_nothing_when_disabled_or_not_started(tmp_path, utc):
    clock = Clock(utc_at(TODAY, "08:00"))
    run, briefing, _state = daily_of(tmp_path, clock)
    await run.changed()                                  # never started (--source none): no file, no error
    await run.stop()
    assert not (tmp_path / "briefings").exists()
    briefing.enabled = False
    run.start()
    await settle(run, briefing)
    assert run.outcome == "disabled" and briefing.job is None
    await run.stop()


def test_daily_time_on_the_pcs_clock(utc):
    assert at(TODAY, "07:00") == utc_at(TODAY, "07:00")


def test_power_status_unknown_off_windows(monkeypatch):
    assert status_of(1, 0) is True and status_of(0, 0) is False
    assert status_of(255, 128) is True                   # a desktop: no battery at all
    assert status_of(255, 255) is None and status_of(255, 1) is None
    assert status_of(1, 0, saver=1) is False             # battery saver on
    assert on_mains(read=lambda: None) is None
    assert on_mains(read=lambda: (0, 8, 0)) is False

    def broken():
        raise OSError("made-up")
    assert on_mains(read=broken) is None
    monkeypatch.setattr(sys, "platform", "linux")
    assert on_mains() is None


def test_power_status_on_this_pc_is_an_answer():
    assert on_mains() in (True, False, None)


# ------------------------------------------------------------ through the engine

async def test_stop_route_page_rules_and_answers(start):
    client = await start(source="fake")
    status, said = await call(client, "post", "/api/briefing/stop", {}, headers={})
    assert (status, said) == (403, {"error": "not from the page"})
    wrong = await client.post("/api/briefing/stop", json={}, headers={"X-MAATS-Page": "1"})
    assert wrong.status == 403 and wrong.headers.get("Cache-Control") == "no-store"
    assert await call(client, "post", "/api/briefing/stop", {"go": 1}) == (400, {"error": "wanted: {}"})
    assert await call(client, "post", "/api/briefing/stop", {}) == (409, {"error": "No briefing is being made."})


async def test_stop_route_stops_one_being_made(start, fake_ollama):
    client = await start(source="fake")
    assert (await client.post("/api/test/tldr", json={"ollama": fake_ollama.base})).status == 200
    await layers_on(client, news=True)
    fake_ollama.delay = 10.0
    fake_ollama.answer = answer_of([{"title": "Storms", "facts": ["F01"]}])
    assert (await call(client, "post", "/api/briefing/make", {}))[0] == 202
    await until(lambda: fake_ollama.generated())
    status, answer = await call(client, "post", "/api/briefing/stop", {})
    assert status == 200 and answer["job"]["state"] == "stopped"
    assert (await call(client, "get", "/api/briefing"))[1] == {"briefing": None}
    await until(lambda: fake_ollama.closed == 1, 3.0)


async def test_days_and_day_routes(start, home):
    client = await start(source="fake")
    assert await call(client, "get", "/api/briefing/days") == (200, {"days": []})
    assert (await call(client, "get", "/api/briefing/days", headers={}))[0] == 403
    assert (await call(client, "get", "/api/briefing/days?x=1"))[0] == 400
    yesterday = (datetime.now().date() - timedelta(days=1)).isoformat()
    write(home / "briefings", f"{yesterday}.json", {**PART_ONE, "day": yesterday})
    status, answer = await call(client, "get", "/api/briefing/days")
    assert status == 200 and [one["day"] for one in answer["days"]] == [yesterday]
    status, answer = await call(client, "get", f"/api/briefing/day/{yesterday}")
    assert status == 200 and answer["briefing"]["day"] == yesterday and answer["briefing"]["mode"] == "facts"
    assert (await call(client, "get", f"/api/briefing/day/{yesterday}", headers={}))[0] == 403


async def test_day_route_refuses_bad_dates(start, home):
    client = await start(source="fake")
    for bad in ("2026-02-30", "2026-1-01", "20261201", "x", "2026-13-01"):
        assert await call(client, "get", f"/api/briefing/day/{bad}") == (400, {"error": "wanted: a day as YYYY-MM-DD"})
    today = datetime.now().date()
    gone = {"error": "There is no briefing for that day."}
    for far in (today - timedelta(days=30), today + timedelta(days=1), today - timedelta(days=3)):
        assert await call(client, "get", f"/api/briefing/day/{far.isoformat()}") == (404, gone)
    assert (await call(client, "get", f"/api/briefing/day/{today.isoformat()}?x=1"))[0] == 400
    (home / "secret.json").write_text(json.dumps({**PART_ONE}), encoding="utf-8")
    for sneaky in ("..%2Fsecret", "..%2F..%2Fsecret.json", "%2E%2E"):
        answer = await client.get(f"/api/briefing/day/{sneaky}", headers=page(client))
        assert answer.status in (400, 404)


async def test_open_briefing_press_is_noted_under_fake_and_rechecked(start, home):
    client = await start(source="fake")
    engine = client.engine
    yesterday = (datetime.now().date() - timedelta(days=1)).isoformat()
    doc = {**PART_ONE, "day": yesterday,
           "themes": [{"title": "Oil", "kind": "market", "facts": ["F01"], "press": [0, 1]}],
           "press": [{"n": 0, "source_id": "fake-press", "publisher": "Example Shipping Daily",
                      "link": "https://news.example.com/story/a1"},
                     {"n": 1, "source_id": "fake-press", "publisher": "Example Shipping Daily",
                      "link": "https://elsewhere.example/story"}],
           "wikipedia": [{"day": yesterday, "date": "x", "page": "https://en.wikipedia.org/wiki/Portal:Current_events"},
                         {"day": yesterday, "date": "x", "page": "https://example.org/wiki/x"}]}
    write(home / "briefings", f"{yesterday}.json", doc)
    assert (await client.post("/api/open", json={"briefing": f"{yesterday}/press:0"})).status == 204
    assert engine.briefing_opened == ["https://news.example.com/story/a1"]
    assert (await client.post("/api/open", json={"briefing": f"{yesterday}/press:1"})).status == 404
    assert (await client.post("/api/open", json={"briefing": f"{yesterday}/press:7"})).status == 404
    assert (await client.post("/api/open", json={"briefing": f"{yesterday}/wiki:0"})).status == 204
    assert (await client.post("/api/open", json={"briefing": f"{yesterday}/wiki:1"})).status == 404
    for bad in ("x", f"{yesterday}/press:x", "../press:0", f"{yesterday}/press:123", "2026-02-30/press:0"):
        assert (await client.post("/api/open", json={"briefing": bad})).status in (400, 404), bad
    assert (await client.post("/api/open", json={"briefing": 1})).status == 400
    assert engine.briefing_opened == ["https://news.example.com/story/a1",
                                      "https://en.wikipedia.org/wiki/Portal:Current_events"]


async def test_settings_briefing_keys_validate(start):
    client = await start(source="fake")
    for bad in ({"briefing_mode": "Written"}, {"briefing_mode": 1}, {"briefing_daily": "24:00"},
                {"briefing_daily": "7:00"}, {"briefing_daily": "07:60"}, {"briefing_daily": None}):
        assert (await client.put("/api/settings", json=bad)).status == 400, bad
    for good in ({"briefing_mode": "facts"}, {"briefing_daily": ""}, {"briefing_daily": "07:00"}):
        assert (await client.put("/api/settings", json=good)).status == 200, good
    assert client.engine.settings.values["briefing_daily"] == "07:00"


async def test_put_briefing_daily_wakes_the_timer(start):
    client = await start(source="fake")
    engine = client.engine
    await until(lambda: engine.daily.running)
    asked = engine.daily.dues
    assert (await client.put("/api/settings", json={"briefing_daily": "23:59"})).status == 200
    await until(lambda: engine.daily.dues > asked, 2.0)
    none = await start(source="none")
    assert not none.engine.daily.running
    assert (await none.put("/api/settings", json={"briefing_daily": "07:00"})).status == 200


async def test_the_fake_engine_attaches_its_made_up_press_and_writes_no_headline(start, fake_ollama, home):
    client = await start(source="fake")
    assert (await client.post("/api/test/tldr", json={"ollama": fake_ollama.base})).status == 200
    assert (await client.put("/api/settings", json={"briefing_mode": "facts"})).status == 200
    await layers_on(client, news=True)
    await until(lambda: client.engine.news.world_events())
    assert (await call(client, "post", "/api/briefing/make", {}))[0] == 202
    await finished(client)
    _status, answer = await call(client, "get", "/api/briefing")
    facts = answer["briefing"]["facts"]
    greece = [fact["id"] for fact in facts if fact["kind"] == "world" and "Kalimera" in fact["text"]]
    assert greece, [fact["text"] for fact in facts]
    fake_ollama.answer = answer_of([{"title": "Greece", "facts": greece[:1]}])
    assert (await call(client, "post", "/api/briefing/make", {}))[0] == 202
    await finished(client)
    _status, answer = await call(client, "get", "/api/briefing")
    shown = answer["briefing"]
    titles = [entry["title"] for entry in shown["press"]]
    assert titles and all("Greece" in title for title in titles) and len(titles) <= 3, titles
    prompt = json.dumps(fake_ollama.generated())
    everything = "".join(path.read_text(encoding="utf-8") for path in (home / "briefings").iterdir())
    for _ending, title, *_rest in PRESS:
        assert title not in prompt and title not in everything
