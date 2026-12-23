"""Area summaries (docs/ARCHITECTURE.md, "Watched areas (part 2)"): the facts of one area (only inside it, only new
since the user last looked, the 48-hour floor, the app's own counts with no publisher's words), the checker, the
service with a stand-in Ollama (press never in the request, never on disk; favourites never on disk; Stop; one at a
time with the World briefing and the TL;DR), the file, and the routes with the made-up news of --source fake.

No real Ollama is ever asked: the stand-in is a small server on 127.0.0.1 started by each test. Every word is
made up.
"""

import asyncio
import json
import time
from dataclasses import replace

import pytest

from engine.briefing import AreaSummaries, BriefingBusy, Held, SummaryBusy
from engine.briefing import summaries as summaries_module
from engine.briefing.area import (COUNT_CREDIT, FLOOR_SECONDS, AreaInput, PressItem, area_points, build,
                                  select_and_count)
from engine.briefing.check import check_area, check_written
from engine.briefing.prompt import OPTIONS_WRITTEN, SCHEMA_AREA, SYSTEM_AREA
from engine.news.area import Keyword, _forms
from engine.news.tldr.ollama import AiBusy, OllamaClient
from engine.news.watched import Record, shape_of
from test_briefing import (HOUR, LLAMA, QWEN, alert, call, fake_ollama, layers_on, page, until)  # noqa: F401
from test_briefing import made as briefing_made
from test_briefing import service as briefing_service
from test_briefing2 import Where
from test_watched_areas import FIJI, FIJI_RING, ROTTERDAM, make, news_on

DAY = 86400
AREA = "a:0123456789ab"
OTHER = "a:ba9876543210"
BOX = [0.0, 0.0, 10.0, 10.0]
PUBLISHER = "Made-up Daily"
SECRET = "Gulls Picket The Testport Quay"


def shape(wire):
    found, words = shape_of(wire)
    assert found is not None, words
    return found


def press(n, *, ago, lat=None, lon=None, title=None, place=None, tags=("port",), source_id="fake-press", now=None):
    now = now if now is not None else time.time()
    return PressItem(f"n:{source_id}:{n:012x}", source_id, title or f"{SECRET} {n}", place, lat, lon, now - ago,
                     now - ago, tuple(tags))


def keyword(name, lat, lon, kind="port"):
    return Keyword(name, kind, lat, lon, 1.0, _forms(name))


def inp_of(wire=None, *, now=None, held=None, last_looked=None, found=None, fresh=(), stories=(), keywords=(),
           countries=("TL",), topics_off=()):
    now = now if now is not None else time.time()
    area_shape = shape(wire or {"box": BOX})
    held = held if held is not None else Held(now=now, made_up=True, where=Where())
    links = {one.id: {"source_id": one.source_id, "publisher": PUBLISHER,
                      "link": f"https://news.example.com/story/{one.id[-4:]}"} for one in stories}
    records = dict(found or {})
    for one in stories:
        records.setdefault(one.id, Record(one.id, one.source_id, one.published, links[one.id]["link"]))
    return AreaInput(area_id=AREA, key=area_shape.key, bbox=tuple(area_shape.bbox), contains=area_shape.contains,
                     points=area_points(area_shape), last_looked=last_looked if last_looked is not None else now - 12 * HOUR,
                     found=records, fresh=frozenset(fresh), held=held,
                     press=tuple(sorted(stories, key=lambda one: (-one.published, one.id))), links=links,
                     keywords=tuple(keywords), countries=frozenset(countries), topics_off=frozenset(topics_off),
                     new_now=len(stories))


def facts_of(inp, now=None):
    now = now if now is not None else time.time()
    sel, counts = select_and_count(inp, now)
    return build(inp, sel, counts, now)


def placed(title, lat, lon, *, ago=HOUR, severity=2, source_id="fake-alerts"):
    item = alert(title, ago=ago, severity=severity, source_id=source_id)
    item.lat, item.lon = lat, lon
    return item


def hazard(own, lat, lon, *, ago=HOUR, source_id="fake-hazards", kind="earthquake", area=None, title=None):
    return {"id": f"h:{source_id}:{own}", "kind": kind, "source_id": source_id, "title": title or f"M 5.{len(own)} quake",
            "severity": 2, "lat": lat, "lon": lon, "time": time.time() - ago, "place": f"Made-up {own}",
            "credit": "Made-up hazards", "area": area}


def notice(own, countries, *, ago=HOUR, source_id="fake-outbreaks"):
    return {"id": f"h:{source_id}:{own}", "source_id": source_id, "agency": "made", "agency_name": "Made-up Health",
            "level": 1, "level_words": "Practise usual precautions", "title": f"Made-up pox in {own}",
            "time": time.time() - ago, "countries": list(countries), "credit": "Made-up notices"}


def advice_of(rows):
    return {"govs": [{"id": "us", "name": "US", "source": "Made-up State Department",
                      "levels": ["Normal", "Caution", "Reconsider", "Do Not Travel"], "answered": time.time(),
                      "reading": None}], "rows": rows}


def row(key, name, *, ago=HOUR, page=True):
    return {"key": key, "name": name, "advice": {"us": {"level": 2, "words": "Caution", "whole": 2,
                                                       "changed": time.time() - ago, "page": page}}}


def favourite(fid, state, lat, lon, name):
    return {"id": fid, "kind": "plane", "ident": fid, "name": name, "state": state, "lat": lat, "lon": lon,
            "seen": time.time() - 60, "moving": True, "speed_kn": 410.0}


# ------------------------------------------------------------ the facts of one area

def test_facts_only_inside_the_area():
    now = time.time()
    unplaced = alert("Made-up notice for Testport harbour")
    found = {unplaced.id: Record(unplaced.id, "fake-alerts", unplaced.published, None)}
    covering = [[[-5.0, -5.0], [15.0, -5.0], [15.0, 15.0], [-5.0, 15.0], [-5.0, -5.0]]]
    corner_in = [[[9.0, 9.0], [12.0, 9.0], [12.0, 12.0], [9.0, 12.0], [9.0, 9.0]]]
    held = Held(now=now, made_up=True, where=Where(),
                news=[placed("Made-up gale warning inside", 5.0, 5.0), placed("Made-up gale warning outside", 20.0, 20.0),
                      unplaced, alert("Made-up notice found nowhere")],
                hazards=[hazard("in", 5.0, 5.0), hazard("out", 30.0, 30.0),
                         hazard("cover", 40.0, 40.0, source_id="nws-alerts", kind="flood", area=covering,
                                title="Flood Warning"),
                         hazard("corner", 40.0, 41.0, source_id="nws-alerts", kind="flood", area=corner_in,
                                title="Flash Flood Warning"),
                         hazard("eonet", 5.0, 5.0, source_id="nasa-eonet", kind="wildfire")],
                outbreaks=[notice("Testland", ["TL"]), notice("Farland", ["FR"])],
                outbreak_sources={"fake-outbreaks": "Made-up notices"},
                advisories=advice_of([row("TL", "Testland"), row("FR", "Farland")]),
                favourites=[favourite("p:in", "live", 5.0, 5.0, "Inside Kite"),
                            favourite("p:away", "away", 5.0, 5.0, "Away Kite"),
                            favourite("p:far", "live", 30.0, 30.0, "Far Kite")])
    built = facts_of(inp_of(held=held, found=found, now=now), now)
    texts = [fact.text for fact in built.facts]
    kinds = [fact.kind for fact in built.facts]
    words = " ".join(texts)
    assert "Made-up gale warning inside." in texts and "Made-up notice for Testport harbour." in texts
    assert "outside" not in words and "found nowhere" not in words
    assert "Made-up in" in words and "Made-up out" not in words and "eonet" not in words
    assert "Flood Warning" in words and "Flash Flood Warning" in words
    assert "Made-up pox in Testland" in words and "Farland" not in words
    assert "travel advice for Testland changed" in words
    assert "Inside Kite" in words and "Away Kite" not in words and "Far Kite" not in words
    assert kinds == sorted(kinds, key=["alert", "chokepoint", "hazard", "outbreak", "advisory", "count",
                                       "favourite"].index)
    assert [fact.id for fact in built.facts] == [f"F{n:02d}" for n in range(1, len(built.facts) + 1)]


@pytest.mark.parametrize("wire", [{"box": FIJI}, {"ring": FIJI_RING}])
def test_facts_inside_an_area_across_the_180_degree_line(wire):
    now = time.time()
    held = Held(now=now, made_up=True, where=Where(),
                news=[placed("Made-up swell warning east", -17.8, 179.9), placed("Made-up swell warning west", -21.0, -175.0),
                      placed("Made-up swell warning far", -17.0, 160.0)],
                hazards=[hazard("east", -20.0, 178.0), hazard("west", -15.0, -172.0), hazard("far", -15.0, 150.0)])
    built = facts_of(inp_of(wire, held=held, now=now, countries=()), now)
    words = " ".join(fact.text for fact in built.facts)
    assert "east" in words and "west" in words and "far" not in words


def test_facts_only_since_last_looked():
    now = time.time()
    old = alert("Made-up old warning", ago=3 * HOUR)
    old.lat, old.lon = 5.0, 5.0
    fresh = alert("Made-up warning first found after the look", ago=3 * HOUR)
    old_story, new_story, fresh_story = press(1, ago=3 * HOUR), press(2, ago=HOUR), press(3, ago=3 * HOUR)
    held = Held(now=now, made_up=True, where=Where(), news=[old, fresh],
                hazards=[hazard("old", 5.0, 5.0, ago=3 * HOUR), hazard("new", 5.0, 5.0, ago=HOUR)],
                outbreaks=[notice("Oldland", ["TL"], ago=3 * HOUR)], outbreak_sources={"fake-outbreaks": "x"},
                advisories=advice_of([row("TL", "Testland", ago=3 * HOUR)]))
    found = {fresh.id: Record(fresh.id, "fake-alerts", fresh.published, None)}
    built = facts_of(inp_of(held=held, now=now, found=found, fresh=(fresh.id, fresh_story.id),
                            stories=[old_story, new_story, fresh_story], last_looked=now - 2 * HOUR), now)
    words = " ".join(fact.text for fact in built.facts)
    assert "old warning" not in words and "first found after the look" in words
    assert "Made-up new" in words and "Made-up old" not in words
    assert "Oldland" not in words and "travel advice" not in words
    assert not built.floor and built.since == pytest.approx(now - 2 * HOUR)
    assert "2 new news stories were found in this area." in words
    assert [entry["news_id"] for entry in built.stories] == [new_story.id, fresh_story.id]


def test_travel_advice_older_than_seven_days_is_not_a_fact_even_after_the_look():
    now = time.time()
    held = Held(now=now, made_up=True, where=Where(),
                advisories=advice_of([row("TL", "Testland", ago=8 * DAY)]), news=[placed("Made-up x", 5.0, 5.0)])
    built = facts_of(inp_of(held=held, now=now, last_looked=now - 10 * DAY), now)
    assert all(fact.kind != "advisory" for fact in built.facts)


def test_floor_of_48_hours_when_nothing_is_new():
    now = time.time()
    held = Held(now=now, made_up=True, where=Where(),
                news=[placed("Made-up warning of yesterday", 5.0, 5.0, ago=30 * HOUR),
                      placed("Made-up warning of three days ago", 5.0, 5.0, ago=50 * HOUR)])
    built = facts_of(inp_of(held=held, now=now, last_looked=now - HOUR), now)
    words = " ".join(fact.text for fact in built.facts)
    assert built.floor and built.since == pytest.approx(now - FLOOR_SECONDS)
    assert "yesterday" in words and "three days ago" not in words
    # Last looked longer ago than that: its own time, no floor.
    built = facts_of(inp_of(held=held, now=now, last_looked=now - 72 * HOUR), now)
    assert not built.floor and built.since == pytest.approx(now - 72 * HOUR) and len(built.facts) == 2
    built = facts_of(inp_of(held=replace(held, news=[]), now=now, last_looked=now - 72 * HOUR), now)
    assert not built.floor and built.facts == []
    # Under the floor a story first found after the look is new only by its own time.
    old = press(1, ago=60 * HOUR)
    built = facts_of(inp_of(held=Held(now=now, made_up=True), now=now, last_looked=now - HOUR, fresh=(old.id,),
                            stories=[old]), now)
    assert not built.floor and built.stories[0]["news_id"] == old.id


def test_count_fact_templates():
    now = time.time()
    port, harbour = keyword("Testport", 5.0, 5.0), keyword("Testhaven", 2.0, 3.0)
    stories = [press(1, ago=HOUR, title="Cranes idle at Testport", tags=("strike", "port")),
               press(2, ago=2 * HOUR, title="Testport pilots wait", tags=("port",)),
               press(3, ago=3 * HOUR, title="Testport and Testhaven fog", tags=("weather", "port")),
               press(4, ago=4 * HOUR, title="Testhaven ferry late", tags=("weather",), source_id="press-other"),
               press(5, ago=5 * HOUR, title="Nothing named", tags=("other",))]
    built = facts_of(inp_of(held=Held(now=now, made_up=True), now=now, stories=stories, keywords=[port, harbour],
                            topics_off=("weather",)), now)
    counts = [fact for fact in built.facts if fact.kind == "count"]
    assert [fact.text for fact in counts] == [
        "5 new news stories were found in this area.",
        "3 new stories name Testport.", "2 new stories name Testhaven.",
        "3 new stories are on the topic Port.",
        "One source gave 4 of the 5 new stories."]
    assert all(fact.source == "Planeteer - MAATS" and fact.credit == COUNT_CREDIT and fact.level is None
               for fact in counts)
    assert counts[1].place == {"name": "Testport", "lat": 5.0, "lon": 5.0, "bbox": None}
    assert counts[0].place is None and counts[3].place is None
    one = facts_of(inp_of(held=Held(now=now, made_up=True), now=now, stories=stories[:1]), now)
    assert [fact.text for fact in one.facts] == ["1 new news story was found in this area."]
    alone = facts_of(inp_of(held=Held(now=now, made_up=True), now=now, stories=stories[:3]), now)
    assert "All 3 new stories came from one source." in [fact.text for fact in alone.facts]


def test_count_facts_have_a_quota():
    now = time.time()
    names = [keyword(f"Testplace{letter}", 5.0, 5.0) for letter in "abcde"]
    stories = [press(n, ago=HOUR + n, title=" ".join(one.name for one in names), tags=("port", "strike", "trade"))
               for n in range(1, 5)]
    built = facts_of(inp_of(held=Held(now=now, made_up=True), now=now, stories=stories, keywords=names), now)
    assert len([fact for fact in built.facts if fact.kind == "count"]) == 7


def test_no_publisher_words_in_any_fact():
    now = time.time()
    stories = [press(n, ago=HOUR + n, place="Testport", tags=("port",)) for n in range(1, 6)]
    held = Held(now=now, made_up=True, where=Where(), news=[placed("Made-up gale warning", 5.0, 5.0)])
    built = facts_of(inp_of(held=held, now=now, stories=stories, keywords=[keyword("Testport", 5.0, 5.0)]), now)
    for fact in built.facts:
        for text in (fact.text, fact.source, fact.credit, json.dumps(fact.place)):
            assert SECRET not in text and "Gulls" not in text and PUBLISHER not in text and "https" not in text


def test_count_fact_age_is_its_oldest_story():
    now = time.time()
    stories = [press(1, ago=30 * HOUR), press(2, ago=HOUR)]
    built = facts_of(inp_of(held=Held(now=now, made_up=True), now=now, last_looked=now - 40 * HOUR, stories=stories),
                     now)
    total = built.facts[0]
    assert total.age_days >= 1 and total.age == "1 day old"
    answer = json.dumps({"lead": {"text": "Today 2 new news stories were found in this area.", "facts": ["F01"]},
                         "sentences": [{"text": "2 new news stories were found in this area.", "facts": ["F01"]}] * 3})
    checked = check_area(answer, built.facts)
    assert checked.lead["replaced"] is True and checked.lead["why"] == "time-word"


def test_links_open_their_notice_and_counts_their_stories():
    now = time.time()
    item = placed("Made-up gale warning", 5.0, 5.0)
    stories = [press(n, ago=HOUR * n, place="Testport") for n in range(1, 8)]
    held = Held(now=now, made_up=True, where=Where(), news=[item], hazards=[hazard("in", 5.0, 5.0)],
                outbreaks=[notice("Testland", ["TL"])], outbreak_sources={"fake-outbreaks": "x"},
                advisories=advice_of([row("TL", "Testland"), row("TM", "Testmark", page=False)]))
    built = facts_of(inp_of(held=held, now=now, stories=stories, keywords=[keyword("Testport", 5.0, 5.0)],
                            countries=("TL", "TM")), now)
    by_kind = {}
    for fact in built.facts:
        by_kind.setdefault(fact.kind, []).append(built.links[fact.id])
    assert by_kind["alert"] == [{"open": {"news": item.id}, "stories": []}]
    assert by_kind["hazard"][0]["open"] == {"hazard": "h:fake-hazards:in"}
    assert by_kind["outbreak"][0]["open"] == {"hazard": "h:fake-outbreaks:Testland"}
    assert sorted(str(link["open"]) for link in by_kind["advisory"]) == ["None", str({"advisory": "us:TL"})]
    assert by_kind["count"][0] == {"open": None, "stories": list(range(7))}
    assert [entry["news_id"] for entry in built.stories[:5]] == [one.id for one in stories[:5]]
    assert all(set(entry) == {"n", "news_id", "source_id", "publisher", "link"} for entry in built.stories)


# ------------------------------------------------------------ the checker

def area_facts():
    now = time.time()
    held = Held(now=now, made_up=True, where=Where(),
                news=[placed(f"Made-up gale warning {n} for Testport", 5.0, 5.0, ago=HOUR + n) for n in range(1, 7)])
    return facts_of(inp_of(held=held, now=now), now).facts


def test_check_area_keeps_up_to_four_sentences():
    facts = area_facts()
    sentences = [{"text": f"A gale warning {n} stands for Testport.", "facts": [f"F0{n}"]} for n in range(1, 6)]
    checked = check_area(json.dumps({"lead": {"text": "Gale warnings stand for Testport.",
                                              "facts": ["F01", "F02", "F03", "F04", "F05", "F06"]},
                                     "sentences": sentences}), facts)
    assert checked.usable and checked.written and checked.replaced == 0
    assert len(checked.themes) == 1 and checked.themes[0]["title"] is None and checked.retitled == 0
    assert [one["text"] for one in checked.themes[0]["sentences"]] == [one["text"] for one in sentences[:4]]
    assert checked.lead["text"] == "Gale warnings stand for Testport." and len(checked.lead["facts"]) == 6
    long_lead = check_area(json.dumps({"lead": {"text": "Testport " * 40, "facts": ["F01"]},
                                       "sentences": sentences[:2]}), facts)
    assert long_lead.lead["replaced"] is True and long_lead.lead["why"] == "too-long"
    assert check_area("[]", facts).usable is False and check_area("not json", facts).usable is False
    assert check_area(json.dumps({"lead": {}, "themes": []}), facts).dropped["unusable"] == "wrong-shape"


def test_check_area_is_the_full_checker():
    facts = area_facts()

    def checked_of(*sentences, lead=("A gale warning 1 stands for Testport.", ["F01"])):
        return check_area(json.dumps({"lead": {"text": lead[0], "facts": lead[1]},
                                      "sentences": [{"text": text, "facts": cited} for text, cited in sentences]}),
                          facts)

    good = ("A gale warning 2 stands for Testport.", ["F02"])
    found = checked_of(good, ("A gale warning 9 stands for Testport.", ["F03"]), good, good)
    assert found.written and found.replaced == 1 and found.themes[0]["sentences"][1]["why"] == "number"
    found = checked_of(good, ("A gale warning 2 stands for Testport.", ["F02", "F99"]), good, good)
    assert found.themes[0]["sentences"][1]["why"] == "unknown-fact"
    found = checked_of(good, ("Nothing cited here.", []), good)
    assert found.left_out == 1 and len(found.themes[0]["sentences"]) == 2
    found = checked_of(("A gale warning 9 stands for Testport.", ["F02"]), ("Gales hit Rotterdam.", ["F03"]), good)
    assert found.usable and not found.written and found.dropped["written"] == "too-many-replaced"
    # The area's own name is never in a fact (nor in the prompt), so a name the facts do not hold is refused;
    # a caller may allow more words.
    named = check_area(json.dumps({"lead": {"text": "Harbour Watch has a gale warning 1 for Testport.",
                                            "facts": ["F01"]}, "sentences": [{"text": good[0], "facts": good[1]}] * 3}),
                       facts)
    assert named.lead["why"] == "unknown-word"
    allowed = check_area(json.dumps({"lead": {"text": "Harbour Watch has a gale warning 1 for Testport.",
                                              "facts": ["F01"]}, "sentences": [{"text": good[0], "facts": good[1]}]}),
                         facts, known_words=("Harbour Watch",))
    assert allowed.lead["replaced"] is False


def test_check_written_defaults_are_unchanged():
    facts = area_facts()
    themes = [{"title": f"Gales {n}", "sentences": [{"text": f"A gale warning {k} stands for Testport.",
                                                     "facts": [f"F0{k}"]} for k in range(1, 6)]}
              for n in range(1, 8)]
    checked = check_written(json.dumps({"lead": {"text": "", "facts": []}, "themes": themes}), facts)
    assert len(checked.themes) == 5 and all(len(theme["sentences"]) == 3 for theme in checked.themes)


# ------------------------------------------------------------ the service (a stand-in Ollama)

def answer(lead="A gale warning stands for Testport.", lead_facts=("F01",), sentences=None):
    sentences = sentences if sentences is not None else [{"text": "5 new news stories were found in this area.",
                                                          "facts": ["F02"]}]
    return json.dumps({"lead": {"text": lead, "facts": list(lead_facts)}, "sentences": sentences})


class Gather:
    def __init__(self, **more):
        self.more = more
        self.asked = 0
        self.gone = False

    async def __call__(self, area_id, now):
        self.asked += 1
        if self.gone:
            return None
        more = dict(self.more)
        held = Held(now=now, made_up=True, where=Where(), news=[placed("Made-up gale warning for Testport", 5.0, 5.0)],
                    favourites=more.pop("favourites", []))
        stories = [press(n, ago=HOUR * n, place="Testport", now=now) for n in range(1, 6)]
        return replace(inp_of(held=held, now=now, stories=stories, keywords=[keyword("Testport", 5.0, 5.0)], **more),
                       area_id=area_id)


def summaries_of(tmp_path, fake, *, settings=None, gather=None, still=None, alive=None, rows=None, still_shown=None,
                 briefing_busy=None, client=None):
    if client is None:
        client = OllamaClient()
        client.test_address = fake.base if fake is not None else None
    made = AreaSummaries(tmp_path / "area-summaries", enabled=True, ollama=lambda: client,
                         settings=settings if settings is not None else {"tldr_ai": True, "tldr_model": ""},
                         gather=gather or Gather(), still=still or (lambda area_id, key: True),
                         rows=rows or (lambda area_id, stories: []), alive=alive or (lambda: {AREA, OTHER}),
                         still_shown=still_shown, briefing_busy=briefing_busy)
    made.client = client
    return made


async def written(summaries, area_id=AREA, by="button"):
    job = summaries.start(area_id, by=by)
    await asyncio.wait({job.task})
    return job


def stored(tmp_path, area_id=AREA):
    return json.loads((tmp_path / "area-summaries" / f"{area_id[2:]}.json").read_text(encoding="utf-8"))


async def test_the_request_and_what_is_kept(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    summaries = summaries_of(tmp_path, fake_ollama)
    job = await written(summaries)
    assert job.state == "done" and job.model == "qwen2.5:3b" and job.note is None
    assert fake_ollama.paths() == ["/api/version", "/api/tags", "/api/generate"]
    body = fake_ollama.generated()[0]
    assert body["format"] == SCHEMA_AREA and body["system"] == SYSTEM_AREA and body["options"] == OPTIONS_WRITTEN
    prompt = body["prompt"]
    assert prompt.startswith("Facts about one watched area, gathered on ") and prompt.count("<<<FACTS") == 1
    assert "F01 [official alert, notable | Test alerts |" in prompt
    assert "F02 [the app's own count of news stories | Planeteer - MAATS |" in prompt
    sent = json.dumps(fake_ollama.generated())
    assert SECRET not in sent and PUBLISHER not in sent and "news.example.com" not in sent
    doc = stored(tmp_path)
    assert doc["format"] == 1 and doc["area"] == AREA and doc["model"] == "qwen2.5:3b" and doc["why"] is None
    assert doc["lead"]["text"] == "A gale warning stands for Testport." and doc["replaced"] == 0
    assert [one["text"] for one in doc["themes"][0]["sentences"]] == ["5 new news stories were found in this area."]
    assert all(set(entry) == {"n", "source_id", "publisher", "link"} for entry in doc["stories"])
    assert len(doc["stories"]) == 5 and doc["stories"][0]["publisher"] == PUBLISHER
    text = (tmp_path / "area-summaries" / f"{AREA[2:]}.json").read_text(encoding="utf-8")
    assert SECRET not in text and "Gulls" not in text and "n:fake-press" not in text and '"ref"' not in text
    assert summaries.client.busy_with is None


async def test_favourite_facts_never_on_disk_but_shown_while_in_memory(tmp_path, fake_ollama):
    shown = {"p:kite"}
    summaries = summaries_of(tmp_path, fake_ollama, gather=Gather(favourites=[
        favourite("p:kite", "live", 5.0, 5.0, "Inside Kite")]), still_shown=lambda oid: oid in shown,
        settings={"tldr_ai": False})
    await written(summaries)
    kite = next(fact for fact in (await summaries.public(AREA))["facts"] if fact["kind"] == "favourite")
    summaries.settings = {"tldr_ai": True, "tldr_model": ""}
    fake_ollama.answer = answer(lead=kite["text"], lead_facts=(kite["id"],),
                                sentences=[{"text": "A gale warning stands for Testport.", "facts": ["F01"]}] * 3)
    await written(summaries)
    text = (tmp_path / "area-summaries" / f"{AREA[2:]}.json").read_text(encoding="utf-8")
    doc = json.loads(text)
    assert "Kite" not in text and "Your" not in text and "p:kite" not in text and '"ref"' not in text
    assert all(fact["kind"] != "favourite" for fact in doc["facts"]) and doc["lead"] is None
    assert not any("favourite" in (one.get("text") or "").lower() for one in doc["themes"][0]["sentences"])
    public = await summaries.public(AREA)
    assert any(fact["kind"] == "favourite" and "Inside Kite" in fact["text"] for fact in public["facts"])
    assert "Inside Kite" in public["lead"]["text"]
    # Hidden at its owner's request: out of memory at once, the sentence citing it too.
    summaries.forget("p:kite")
    public = await summaries.public(AREA)
    assert all(fact["kind"] != "favourite" for fact in public["facts"]) and public["lead"] is None
    assert "Kite" not in json.dumps(public)
    # No longer a favourite: out of the answer.
    summaries2 = summaries_of(tmp_path / "two", fake_ollama, gather=Gather(favourites=[
        favourite("p:kite", "live", 5.0, 5.0, "Inside Kite")]), still_shown=lambda oid: oid in shown)
    await written(summaries2)
    shown.clear()
    assert "Kite" not in json.dumps(await summaries2.public(AREA))


async def test_nothing_new_writes_nothing_and_keeps_the_earlier_one(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    gather = Gather()
    summaries = summaries_of(tmp_path, fake_ollama, gather=gather)
    await written(summaries)
    before = stored(tmp_path)
    empty = Gather(favourites=[favourite("p:kite", "live", 5.0, 5.0, "Inside Kite")])

    async def nothing(area_id, now):
        inp = await empty(area_id, now)
        return replace(inp, held=replace(inp.held, news=[]), press=(), found={}, fresh=frozenset(),
                       last_looked=now - 90 * HOUR)

    summaries._gather = nothing
    asked = len(fake_ollama.generated())
    job = await written(summaries)
    assert job.state == "done" and job.note == "nothing-new" and job.answer(time.monotonic())["note"] == "nothing-new"
    assert len(fake_ollama.generated()) == asked and stored(tmp_path) == before


async def test_checker_applied_and_header_counts(tmp_path, fake_ollama):
    fake_ollama.answer = answer(sentences=[{"text": "5 new news stories were found in this area.", "facts": ["F02"]},
                                           {"text": "9 new news stories were found in this area.", "facts": ["F02"]},
                                           {"text": "5 new stories name Testport.", "facts": ["F03"]}])
    summaries = summaries_of(tmp_path, fake_ollama)
    await written(summaries)
    public = await summaries.public(AREA)
    assert public["written"] and public["replaced"] == 1 and public["sentences"][1]["replaced"] is True
    fake_ollama.answer = answer(lead="Gales hit Rotterdam.", sentences=[
        {"text": "9 new news stories were found in this area.", "facts": ["F02"]},
        {"text": "5 new news stories were found in this area.", "facts": ["F02"]}])
    await written(summaries)
    public = await summaries.public(AREA)
    assert public["why"] == "written-discarded" and not public["written"] and public["order"] == ["F02"]
    assert public["sentences"] == [] and public["lead"] is None


async def test_ollama_down_or_ai_off_gives_the_plain_facts(tmp_path):
    summaries = summaries_of(tmp_path, None, client=OllamaClient())
    summaries.client.test_address = "http://127.0.0.1:9"
    await written(summaries)
    public = await summaries.public(AREA)
    assert public["why"] == "ollama-absent" and public["model"] is None and public["lead"] is None
    assert public["sentences"] == [] and len(public["facts"]) >= 2
    off = summaries_of(tmp_path / "off", None, settings={"tldr_ai": False})
    await written(off)
    assert (await off.public(AREA))["why"] == "ai-off"


async def test_stop_ends_the_request_and_keeps_nothing(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    summaries = summaries_of(tmp_path, fake_ollama)
    await written(summaries)
    earlier = stored(tmp_path)
    fake_ollama.delay = 5.0
    job = summaries.start(AREA)
    await until(lambda: job.step == "writing" and fake_ollama.generated()[1:], 5.0)
    assert await summaries.cancel(OTHER) == "none"
    assert await summaries.cancel(AREA) == "stopped"
    assert job.state == "stopped" and summaries.client.busy_with is None
    await until(lambda: fake_ollama.closed == 1, 3.0)
    assert stored(tmp_path) == earlier and (await summaries.public(AREA))["made"] == earlier["made"]
    assert await summaries.cancel(AREA) == "none"


async def test_stop_while_saving_is_refused(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    fake_ollama.delay = 0.5
    summaries = summaries_of(tmp_path, fake_ollama)
    job = summaries.start(AREA)
    await until(lambda: job.step == "writing", 5.0)
    job.step = "saving"
    assert await summaries.cancel(AREA) == "saving" and not job.task.done()
    await asyncio.wait({job.task})
    assert job.state == "done"


async def test_one_at_a_time_with_the_briefing_and_the_tldr(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    fake_ollama.delay = 2.0
    briefing_running = {"on": False}
    summaries = summaries_of(tmp_path, fake_ollama, briefing_busy=lambda: briefing_running["on"])
    job = summaries.start(AREA)
    with pytest.raises(SummaryBusy) as same:
        summaries.start(AREA)
    with pytest.raises(SummaryBusy) as other:
        summaries.start(OTHER)
    assert (same.value.why, other.value.why, other.value.area) == ("same", "other", AREA)
    await until(lambda: summaries.client.busy_with == "area", 5.0)
    began = time.monotonic()
    with pytest.raises(AiBusy):
        await summaries.client.summarise("qwen2.5:3b", "Made-up notice text. " * 20, "Test alerts", "Title", 45)
    assert time.monotonic() - began < 0.5 and summaries.client.busy
    with pytest.raises(AiBusy):         # a second writer at the same moment is refused at once, never waits
        await summaries.client.write_json("qwen2.5:3b", "s", "p", {}, options={}, keep_alive="30s", seconds=5)
    await asyncio.wait({job.task})
    assert job.state == "done" and summaries.client.busy_with is None and not summaries.client.busy
    briefing_running["on"] = True
    with pytest.raises(SummaryBusy) as briefing:
        summaries.start(AREA)
    assert briefing.value.why == "briefing"


async def test_an_area_gone_while_written_keeps_nothing(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    fake_ollama.delay = 1.0
    there = {"yes": True}
    summaries = summaries_of(tmp_path, fake_ollama, still=lambda area_id, key: there["yes"])
    job = summaries.start(AREA)
    await until(lambda: job.step == "writing", 5.0)
    there["yes"] = False
    await asyncio.wait({job.task})
    assert job.state == "failed" and job.note == "gone" and not (tmp_path / "area-summaries").exists()
    assert AREA not in summaries.latest
    gather = Gather()
    gather.gone = True
    summaries._gather = gather
    job = await written(summaries)
    assert job.state == "failed" and job.note == "gone"


async def test_drop_ends_the_job_without_a_stop_and_waits_for_a_save(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    fake_ollama.delay = 5.0
    summaries = summaries_of(tmp_path, fake_ollama)
    job = summaries.start(AREA)
    await until(lambda: job.step == "writing" and fake_ollama.generated(), 5.0)
    await summaries.drop(AREA)
    assert job.state == "failed" and job.note == "gone" and not job.stopping
    await until(lambda: fake_ollama.closed == 1, 3.0)
    # Being saved: let finish, then removed.
    fake_ollama.delay = 0.0
    real_save = summaries._save

    def slow_save(*args):
        time.sleep(0.5)
        return real_save(*args)

    summaries._save = slow_save
    job = summaries.start(AREA)
    await until(lambda: job.step == "saving", 5.0)
    await summaries.drop(AREA)
    assert job.state == "done" and not (tmp_path / "area-summaries" / f"{AREA[2:]}.json").exists()
    assert AREA not in summaries.latest and await summaries.public(AREA) is None


async def test_an_areas_last_job_is_still_told_while_the_next_area_is_written(tmp_path, fake_ollama):
    # The on-open run starts the next area at once: the window following the first one still learns how it ended.
    fake_ollama.answer = answer()
    summaries = summaries_of(tmp_path, fake_ollama)
    assert summaries.job_for(AREA) is None
    await written(summaries)
    summaries.client.test_address = "http://127.0.0.1:9"
    first = await written(summaries, by="open")
    assert first.note == "kept"
    summaries.client.test_address = fake_ollama.base
    fake_ollama.delay = 5.0
    second = summaries.start(OTHER, by="open")
    await until(lambda: second.step == "writing" and fake_ollama.generated()[1:], 5.0)
    told = summaries.job_for(AREA)
    assert told is not None and told["area"] == AREA and told["state"] == "done" and told["note"] == "kept"
    assert told["by"] == "open" and summaries.job_for(OTHER)["state"] == "running"
    assert await summaries.cancel(OTHER) == "stopped"
    assert summaries.job_for(OTHER)["state"] == "stopped" and summaries.job_for(AREA)["note"] == "kept"
    await until(lambda: fake_ollama.closed == 1, 3.0)
    # A failed one too, while another area's is written.
    gone = Gather()
    gone.gone = True
    summaries._gather = gone
    failed = await written(summaries)
    assert failed.state == "failed"
    summaries._gather = Gather()
    third = summaries.start(OTHER)
    assert summaries.job_for(AREA)["state"] == "failed" and summaries.job_for(AREA)["note"] == "gone"
    # Stopped at once, before its task first ran: it ends all the same (never "running" for ever).
    assert await summaries.cancel(OTHER) == "stopped" and not summaries.running
    # Dropped (removed or redrawn), and pruned: no last job is told any more.
    await summaries.drop(AREA)
    assert summaries.job_for(AREA) is None and summaries.job_for(OTHER)["state"] == "stopped"
    assert third.state == "stopped"
    await summaries.prune(set())
    assert OTHER not in summaries.last_jobs


async def test_a_read_begun_before_a_drop_brings_nothing_back(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    await written(summaries_of(tmp_path, fake_ollama))
    path = tmp_path / "area-summaries" / f"{AREA[2:]}.json"
    assert path.exists()
    summaries = summaries_of(tmp_path, fake_ollama)        # a new start: nothing in memory, the file is read
    real_read = summaries.folder.read
    reading = {"began": False}

    def slow_read(area_id):
        doc = real_read(area_id)
        reading["began"] = True
        time.sleep(0.6)
        return doc

    summaries.folder.read = slow_read
    late = asyncio.create_task(summaries.public(AREA))
    await until(lambda: reading["began"], 5.0)
    await summaries.drop(AREA)                              # redrawn while the read goes on
    assert await late is None
    assert AREA not in summaries.latest and not path.exists()
    assert await summaries.public(AREA) is None


async def test_a_busy_local_ai_gives_the_plain_facts_with_ai_busy(tmp_path, fake_ollama):
    # Another writer has the local AI (here the World briefing): the area's job ends well, with the facts only.
    fake_ollama.answer = answer()
    summaries = summaries_of(tmp_path, fake_ollama)
    summaries.client.busy_with = "briefing"
    job = await written(summaries)
    assert job.state == "done" and job.note is None
    assert "/api/generate" not in fake_ollama.paths()
    public = await summaries.public(AREA)
    assert public["why"] == "ai-busy" and not public["written"] and public["sentences"] == []
    assert len(public["facts"]) >= 2 and stored(tmp_path)["why"] == "ai-busy"
    # And the World briefing, through the same steps, while an area summary has it.
    fake_ollama.answer = json.dumps({"lead": {"text": "x", "facts": ["F01"]}, "themes": []})
    briefing = briefing_service(tmp_path / "world", fake_ollama, client=summaries.client)
    summaries.client.busy_with = "area"
    job = await briefing_made(briefing)
    assert job.state == "done" and briefing.latest["why"] == "ai-busy" and briefing.latest["facts"]
    assert "/api/generate" not in fake_ollama.paths()


async def test_an_on_open_summary_without_the_ai_keeps_a_written_one(tmp_path, fake_ollama):
    fake_ollama.answer = answer()
    summaries = summaries_of(tmp_path, fake_ollama)
    await written(summaries)
    earlier = stored(tmp_path)
    summaries.client.test_address = "http://127.0.0.1:9"
    job = await written(summaries, by="open")
    assert job.state == "done" and job.note == "kept" and stored(tmp_path) == earlier
    job = await written(summaries)              # pressed by hand: what came of it is shown
    assert job.note is None and stored(tmp_path)["why"] == "ollama-absent"


async def test_prune_old_orphan_and_never_foreign_files(tmp_path, fake_ollama):
    folder = tmp_path / "area-summaries"
    folder.mkdir()
    now = time.time()
    for area_id, made in ((AREA, now - 15 * DAY), (OTHER, now - DAY), ("a:00000000000f", now)):
        (folder / f"{area_id[2:]}.json").write_text(json.dumps({"format": 1, "area": area_id, "made": made}),
                                                    encoding="utf-8")
    (folder / "notes.txt").write_text("keep", encoding="utf-8")
    (folder / "ABCDEF.json").write_text("{}", encoding="utf-8")
    summaries = summaries_of(tmp_path, fake_ollama, settings={"tldr_ai": False})
    assert await summaries.prune({AREA, OTHER}) == 2
    assert sorted(path.name for path in folder.iterdir()) == ["ABCDEF.json", f"{OTHER[2:]}.json", "notes.txt"]
    # A save prunes too, but never while the areas' file could not be read.
    (folder / "00000000000e.json").write_text(json.dumps({"format": 1, "area": "a:00000000000e", "made": now}),
                                              encoding="utf-8")
    none = summaries_of(tmp_path, fake_ollama, settings={"tldr_ai": False}, alive=lambda: None)
    none._alive = lambda: None
    await written(none)
    assert (folder / "00000000000e.json").exists()
    await written(summaries)
    assert not (folder / "00000000000e.json").exists() and (folder / f"{OTHER[2:]}.json").exists()


async def test_a_summary_older_than_14_days_is_not_shown(tmp_path):
    folder = tmp_path / "area-summaries"
    folder.mkdir()
    (folder / f"{AREA[2:]}.json").write_text(json.dumps({"format": 1, "area": AREA, "made": time.time() - 15 * DAY,
                                                         "facts": [], "themes": []}), encoding="utf-8")
    summaries = summaries_of(tmp_path, None, settings={"tldr_ai": False})
    assert await summaries.public(AREA) is None
    (folder / f"{OTHER[2:]}.json").write_text(json.dumps({"format": 1, "area": AREA, "made": time.time()}),
                                              encoding="utf-8")
    assert await summaries.public(OTHER) is None          # a file of another area's name is not read as this one


# ------------------------------------------------------------ the routes (--source fake)

async def rotterdam(start, fake, notices=2):
    client = await news_on(start)
    assert (await client.post("/api/test/tldr", json={"ollama": fake.base, "forget": True})).status == 200
    listing = await make(client, "Rotterdam port", {"box": ROTTERDAM})
    area_id = listing["made"]
    if notices:
        assert (await client.post("/api/test/news", json={"add": ["notice"] * notices})).status == 200
    await client.engine.watch.catch_up()
    return client, area_id


async def summary_done(client, area_id, seconds=20.0):
    async with asyncio.timeout(seconds):
        while True:
            status, found = await call(client, "get", f"/api/areas/{area_id}/summary/make")
            assert status == 200
            if found["job"]["state"] != "running":
                return found["job"]
            await asyncio.sleep(0.05)


def count_answer(facts):
    count = next(fact for fact in facts if fact["kind"] == "count")
    return json.dumps({"lead": {"text": count["text"], "facts": [count["id"]]},
                       "sentences": [{"text": count["text"], "facts": [count["id"]]}]})


async def test_write_a_summary(start, fake_ollama):
    client, area_id = await rotterdam(start, fake_ollama)
    fake_ollama.answer = json.dumps({"lead": {"text": "2 new news stories were found in this area.", "facts": ["F01"]},
                                     "sentences": [{"text": "2 new stories name Port of Rotterdam.", "facts": ["F02"]}]})
    status, made_job = await call(client, "post", f"/api/areas/{area_id}/summary/make", {})
    assert status == 202 and made_job["job"]["area"] == area_id and made_job["job"]["by"] == "button"
    job = await summary_done(client, area_id)
    assert job["state"] == "done" and job["model"] == "qwen2.5:3b"
    status, answer_ = await call(client, "get", f"/api/areas/{area_id}/summary")
    summary = answer_["summary"]
    assert status == 200 and summary["model"] == "qwen2.5:3b" and summary["written"] and summary["floor"] is False
    assert summary["since"] == client.engine.areas.get(area_id).last_looked
    texts = [fact["text"] for fact in summary["facts"]]
    assert texts[:2] == ["2 new news stories were found in this area.", "2 new stories name Port of Rotterdam."]
    assert summary["facts"][1]["place"]["name"] == "Port of Rotterdam" and summary["facts"][0]["stories"] == [0, 1]
    assert 1 <= len(summary["press"]) <= 5 and summary["under"] == [entry["n"] for entry in summary["press"]][:5]
    titles = {item.id: item.title for item in client.engine.news._items.values()}
    assert all(entry["row"]["title"] == titles[entry["row"]["id"]] for entry in summary["press"])
    assert "link" not in json.dumps(summary["press"]).replace("link_site", "")
    sent = json.dumps(fake_ollama.generated())
    for item in client.engine.news._items.values():
        if item.kind == "press":
            assert item.title not in sent and item.source not in sent
    assert sent.count("<<<FACTS") == 1 and "Rotterdam port" not in sent


async def test_press_headlines_never_on_disk(start, fake_ollama, home):
    client, area_id = await rotterdam(start, fake_ollama, notices=4)
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "4 new news stories were found in "
                                                                             "this area."}])
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await summary_done(client, area_id)
    files = list((home / "area-summaries").glob("*.json"))
    assert len(files) == 1 and files[0].name == f"{area_id[2:]}.json"
    text = files[0].read_text(encoding="utf-8")
    doc = json.loads(text)
    for item in client.engine.news._items.values():
        assert item.title not in text and item.title[:40] not in text
        if item.kind == "press" and item.text:
            assert item.text[:40] not in text
    assert all(set(entry) == {"n", "source_id", "publisher", "link"} for entry in doc["stories"])
    assert not any(key in text for key in ('"title"', '"published"', '"news_id"', '"ref"'))


async def test_a_restart_reads_the_summary_back_and_maps_its_stories(start, fake_ollama, home):
    client, area_id = await rotterdam(start, fake_ollama)
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "2 new news stories were found in "
                                                                             "this area."}])
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await summary_done(client, area_id)
    first = (await call(client, "get", f"/api/areas/{area_id}/summary"))[1]["summary"]
    client.engine.summaries.latest.clear()                      # as after a restart: read from its file
    again = (await call(client, "get", f"/api/areas/{area_id}/summary"))[1]["summary"]
    assert [entry["row"]["id"] for entry in again["press"]] == [entry["row"]["id"] for entry in first["press"]]
    assert again["press"] and again["lead"] == first["lead"]
    # A publisher switched off: its stories go from the answer.
    assert (await client.put("/api/settings", json={"news_off": ["eia", "gdacs", "fake-press"]})).status == 200
    gone = (await call(client, "get", f"/api/areas/{area_id}/summary"))[1]["summary"]
    assert gone["press"] == [] and gone["under"] == [] and all(fact["stories"] == [] for fact in gone["facts"])


async def test_routes_refusals(start, fake_ollama):
    client, area_id = await rotterdam(start, fake_ollama, notices=0)
    base = f"/api/areas/{area_id}/summary"
    for method, path in (("get", base), ("get", base + "/make"), ("post", base + "/make"), ("post", base + "/stop")):
        answer_ = await getattr(client, method)(path, json={} if method == "post" else None)
        assert answer_.status in (401, 403) and answer_.headers.get("Cache-Control") == "no-store"
        status, said = await call(client, method, path + "?x=1", {} if method == "post" else None)
        assert (status, said) == (400, {"error": "Nothing may follow the address."})
    for bad in ("a:zzzzzzzzzzzz", "a:000000000000"):
        assert await call(client, "get", f"/api/areas/{bad}/summary") == (404, {"error": "That area is not watched any more."})
    assert await call(client, "post", base + "/make", {"go": 1}) == (400, {"error": "Only an empty object may be sent."})
    assert await call(client, "post", base + "/stop", {}) == (409, {"error": "No summary is being written for this area."})
    assert await call(client, "get", base) == (200, {"summary": None})
    assert await call(client, "get", base + "/make") == (200, {"job": None})
    assert (await client.post("/api/layers", json={"news": False})).status == 200
    assert await call(client, "post", base + "/make", {}) == (
        409, {"error": "News is off, so no summary can be written. Switch News on first."})
    none = await start(source="none")
    assert none.engine.summaries.enabled is False
    listing = await make(none, "Rotterdam harbour", {"box": ROTTERDAM})
    assert await call(none, "post", f"/api/areas/{listing['made']}/summary/make", {}) == (
        409, {"error": "Nothing is gathered with --source none."})


async def test_one_at_a_time_through_the_routes(start, fake_ollama):
    client, area_id = await rotterdam(start, fake_ollama)
    other = (await make(client, "Fiji", {"box": FIJI}))["made"]
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "2 new news stories were found in "
                                                                             "this area."}])
    fake_ollama.delay = 3.0
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await until(lambda: fake_ollama.generated(), 10.0)
    assert await call(client, "post", f"/api/areas/{area_id}/summary/make", {}) == (
        409, {"error": "A summary is being written already. Please wait for it to finish."})
    assert await call(client, "post", f"/api/areas/{other}/summary/make", {}) == (
        409, {"error": "A summary is being written for Rotterdam port. Please wait for it to finish."})
    assert (await call(client, "get", f"/api/areas/{other}/summary/make"))[1] == {"job": None}
    assert await call(client, "post", "/api/briefing/make", {}) == (
        409, {"error": "The local AI is busy writing an area summary. Please try again in a minute."})
    assert client.engine.daily._busy() is True
    await summary_done(client, area_id)
    fake_ollama.delay = 3.0
    fake_ollama.answer = json.dumps({"lead": {"text": "", "facts": []}, "themes": [{"title": "x", "sentences": []}]})
    assert (await call(client, "post", "/api/briefing/make", {}))[0] == 202
    assert await call(client, "post", f"/api/areas/{area_id}/summary/make", {}) == (
        409, {"error": "The local AI is busy with the World briefing. Please try again in a minute."})
    await client.engine.briefing.stop()


async def test_area_removed_while_its_summary_is_written(start, fake_ollama, home):
    client, area_id = await rotterdam(start, fake_ollama)
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "2 new news stories were found in "
                                                                             "this area."}])
    fake_ollama.delay = 5.0
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await until(lambda: fake_ollama.generated(), 10.0)
    job = client.engine.summaries.job
    answer_ = await client.delete(f"/api/areas/{area_id}", headers=page(client))
    assert answer_.status == 200
    assert job.state == "failed" and job.note == "gone"
    await until(lambda: fake_ollama.closed == 1, 3.0)
    assert not list((home / "area-summaries").glob("*.json")) if (home / "area-summaries").exists() else True
    assert await call(client, "get", f"/api/areas/{area_id}/summary") == (
        404, {"error": "That area is not watched any more."})


async def test_redraw_and_remove_drop_the_file(start, fake_ollama, home):
    client, area_id = await rotterdam(start, fake_ollama)
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "2 new news stories were found in "
                                                                             "this area."}])
    file = home / "area-summaries" / f"{area_id[2:]}.json"
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await summary_done(client, area_id)
    assert file.exists()
    # A rename keeps it: neither the facts nor the prompt hold the area's name.
    assert (await client.put(f"/api/areas/{area_id}/name", json={"name": "Maas mouth"}, headers=page(client))).status == 200
    assert file.exists() and (await call(client, "get", f"/api/areas/{area_id}/summary"))[1]["summary"] is not None
    answer_ = await client.put(f"/api/areas/{area_id}/shape", json={"shape": {"box": [3.6, 51.0, 5.5, 52.5]}},
                               headers=page(client))
    assert answer_.status == 200 and not file.exists()
    assert (await call(client, "get", f"/api/areas/{area_id}/summary"))[1] == {"summary": None}
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await summary_done(client, area_id)
    assert file.exists()
    assert (await client.delete(f"/api/areas/{area_id}", headers=page(client))).status == 200
    assert not file.exists()


async def test_closing_stops_a_summary_being_written(start, fake_ollama):
    client, area_id = await rotterdam(start, fake_ollama)
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "x"}])
    fake_ollama.delay = 10.0
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await until(lambda: fake_ollama.generated(), 10.0)
    job = client.engine.summaries.job
    await client.engine.summaries.stop()
    assert job.state == "failed" and job.task.done()


async def test_setting_area_summaries_on_open(start):
    client = await start(source="fake")
    assert client.engine.settings.values["area_summaries_on_open"] is False
    assert (await client.put("/api/settings", json={"area_summaries_on_open": "yes"})).status == 400
    assert (await client.put("/api/settings", json={"area_summaries_on_open": True})).status == 200
    assert client.engine.settings.values["area_summaries_on_open"] is True


async def test_on_open_looks_only_at_areas_not_summed_up_already(start, fake_ollama):
    client, area_id = await rotterdam(start, fake_ollama)
    engine = client.engine
    assert engine.area_open.running is False or engine.area_open.tried == set()
    assert await engine._area_has_new(area_id) is True
    fake_ollama.answer = count_answer([{"kind": "count", "id": "F01", "text": "x"}])
    assert (await call(client, "post", f"/api/areas/{area_id}/summary/make", {}))[0] == 202
    await summary_done(client, area_id)
    assert await engine._area_has_new(area_id) is False         # made after the last look, as many new items
    engine.summaries.latest.clear()
    assert await engine._area_has_new(area_id) is False         # read back from its file (after a restart)
    assert (await client.post("/api/test/news", json={"add": ["notice"]})).status == 200
    await engine.watch.catch_up()
    assert await engine._area_has_new(area_id) is True          # more news since
    # The run's settling and readiness come from the engine.
    assert await engine.summaries.ai_ready() is True
    fake_ollama.models = []
    assert await engine.summaries.ai_ready() is False
