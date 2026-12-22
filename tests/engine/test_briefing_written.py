"""The World briefing's written mode: the checker of every sentence the local model writes (docs/ARCHITECTURE.md,
"World briefing (part 2)"). Pure functions: nothing here asks anybody, and every name and word is made up."""

import json
from datetime import timezone

import pytest

import engine.briefing.facts as facts_module
from engine.briefing.check import (check_written, markers, number_problem, number_tokens, sentence_problem,
                                   word_problem)
from engine.briefing.facts import Fact


def fact(id_, kind, text, age_days=0, *, date="22 Dec 2026", age="from today", source="Made-up source",
         place=None):
    return Fact(id=id_, kind=kind, level=None, source=source, day="2026-12-22", date=date, age=age,
                age_days=age_days, text=text, credit="", place=place)


F01 = fact("F01", "market", "Brent: 74.12 US dollars a barrel on 18 Dec 2026, up 1.23 (1.69 %) from 72.89 on "
           "17 Dec 2026.", 4, date="18 Dec 2026", age="4 days old", source="Made-up prices")
F02 = fact("F02", "alert", "Storm warning for Testport.", place={"name": "Testport", "lat": 1.0, "lon": 2.0,
                                                                 "bbox": None})
F03 = fact("F03", "advisory", "The US government's travel advice puts 1 whole country at its highest level: "
           "Do Not Travel.")
F04 = fact("F04", "chokepoint", "Testcanal: traffic 45 % below a year ago.", 2, date="20 Dec 2026",
           age="2 days old")
F05 = fact("F05", "hazard", "Earthquake of magnitude 6.4 (east of Testhaven).")
FACTS = [F01, F02, F03, F04, F05]
KNOWN = {one.id: one for one in FACTS}


@pytest.fixture(autouse=True)
def utc_pc(monkeypatch):
    monkeypatch.setattr(facts_module, "ZONE", timezone.utc)


def problem(text, *ids):
    bare, found = markers(text)
    return sentence_problem(bare, [KNOWN[one] for one in (ids or found)])


def answer(themes, lead="", lead_facts=()):
    return json.dumps({"lead": {"text": lead, "facts": list(lead_facts)}, "themes": themes})


def theme(title, *sentences):
    return {"title": title, "sentences": [{"text": text, "facts": list(cited)} for text, cited in sentences]}


GOOD_STORM = ("A storm warning is out for Testport today [F02].", ["F02"])
GOOD_QUAKE = ("An earthquake of magnitude 6.4 struck east of Testhaven [F05].", ["F05"])
GOOD_CANAL = ("Traffic through Testcanal was 45 per cent below a year ago [F04].", ["F04"])
BAD_BRENT = ("Brent rose to 75 dollars [F01].", ["F01"])


# ------------------------------------------------------------ the rules, one by one

@pytest.mark.parametrize("text", [
    "Brent stood at 74.12 dollars a barrel on 18 December, up 1.69% [F01].",
    "Brent stood at 74.12 dollars a barrel on 18 December, up 1.69 % [F01].",
    "Brent was 74.12 on 2026-12-18 (F01).",
    "Brent was 74.12 on Dec 18, 2026 [F01].",
    "Brent was up 1.23 dollars a barrel in 2026 [F01].",
    "One whole country is at the US government's highest level F03.",
    "Traffic through Testcanal was 45 per cent below a year ago [F04].",
    "A storm warning is out for Testport today [F02].",
    "An earthquake of magnitude 6.4 struck east of Testhaven [F05].",
])
def test_numbers_in_their_facts_pass(text):
    assert problem(text) is None


def test_thousands_with_and_without_a_comma():
    ships = fact("F06", "chokepoint", "Testcanal: 1,200 ships a day last week.")
    assert sentence_problem("Testcanal saw 1200 ships a day last week.", [ships]) is None
    assert sentence_problem("Testcanal saw 1,200 ships a day last week.", [ships]) is None
    assert sentence_problem("Testcanal saw 1,300 ships a day last week.", [ships]) == "number"
    assert ("n", "1") in number_tokens("1,5") and ("n", "5") in number_tokens("1,5")


@pytest.mark.parametrize("text", [
    "Brent rose to 75 dollars [F01].",
    "Brent rose 1.23% [F01].",                      # 1.23 is no percentage there
    "Brent was 74.12 on 19 Dec [F01].",
    "Brent hit 74.12 at 14:05 [F01].",
    "Brent was 74.12 on 2026-02-30 [F01].",         # no such day
    "In May 2026 Brent was 74.12 [F01].",
    "Brent was 74.12 for 18 days [F01].",           # a date's day is a date, not a span or a count
    "Brent was 74.12 with 4 tankers waiting [F01].",  # nor is a "4 days old"
])
def test_a_number_not_in_its_facts_fails(text):
    assert problem(text) == "number"


def test_written_out_numbers():
    assert ("n", "25") in number_tokens("Twenty-five ships waited.")
    assert ("n", "100") in number_tokens("a hundred ships")
    assert ("n", "105") in number_tokens("a hundred and five ships")
    assert ("n", "2") in number_tokens("between two and three ships") and ("n", "3") in number_tokens(
        "between two and three ships")
    assert number_tokens("one of the ships and no one else") == set()
    assert problem("Twenty-five ships waited at Testcanal [F04].") == "number"
    assert problem("Three countries are at the highest level [F03].") == "number"
    assert problem("Traffic halved at Testcanal [F04].") == "number"
    assert problem("Dozens of ships waited at Testcanal [F04].") == "number"
    assert problem("A third of the ships waited at Testcanal [F04].") == "number"
    halved = fact("F06", "chokepoint", "Testcanal: traffic halved, dozens of ships waited.")
    assert sentence_problem("Traffic halved at Testcanal and dozens of ships waited.", [halved]) is None


def test_percent_must_be_a_percent():
    assert problem("Testcanal traffic was 45 percent below a year ago [F04].") is None
    assert problem("Testcanal traffic was 45 pc below a year ago [F04].") is None
    assert problem("Brent was up 1.69 dollars [F01].") == "number"       # 1.69 is a percentage there
    assert problem("Brent was up 1.69 percentage points [F01].") is None
    assert problem("Forty-five per cent fewer ships used Testcanal [F04].") is None


def test_fact_markers_are_ignored_and_cited():
    assert markers("Storm warning for Testport [F02].") == ("Storm warning for Testport.", ["F02"])
    assert markers("Brent and a storm (F01, F02).") == ("Brent and a storm.", ["F01", "F02"])
    assert markers("A storm F02 at Testport.") == ("A storm at Testport.", ["F02"])
    # A marker is no capitalised word and no number.
    assert problem("A storm warning is out for Testport [F02].") is None
    checked = check_written(answer([theme("Storms", ("A storm warning is out for Testport [F02, F99].", []),
                                          GOOD_QUAKE, GOOD_CANAL)]), FACTS)
    sentence = checked.themes[0]["sentences"][0]
    assert sentence["replaced"] is True and sentence["why"] == "unknown-fact" and sentence["facts"] == ["F02"]
    assert {"cited": "F99", "why": "unknown"} in checked.dropped["citations"]


def test_capitalised_words_must_be_in_cited_facts():
    assert problem("A storm warning is out for Testport and Fakeville [F02].") == "unknown-word"
    assert problem("Meanwhile a storm warning is out for Testport [F02].") is None       # an everyday capital
    assert problem("Storm warning for Testport [F02].") is None                         # the first word
    assert problem("Warnings stand for Testport [F02].") is None                         # an everyday first word
    assert problem("Testport's storm warning stands [F02].") is None                     # a possessive
    assert problem("Brent was 74.12 on 18 December [F01].") is None                      # December for Dec
    assert problem("Testport-bound ships face a storm warning [F02].") is None
    assert problem("A storm warning is out for Testport [F01].") == "unknown-word"      # not ITS fact
    cyclone = fact("F06", "alert", "Hurricane warning: tropical cyclone TESTONE nears Testport.")
    assert word_problem("Tropical Cyclone Testone nears Testport.", [cyclone]) is False  # any case
    assert word_problem("The USGS says so.", [F05]) is True                              # all capitals too


def test_today_now_this_morning_refused_on_old_facts_and_allowed_on_todays():
    assert problem("Brent is at 74.12 today [F01].") == "time-word"
    assert problem("Testcanal traffic is now 45 % below a year ago [F04].") == "time-word"
    assert problem("This morning Brent stood at 74.12 [F01].") == "time-word"
    assert problem("Brent currently stands at 74.12 [F01].") == "time-word"
    assert problem("A storm warning is out for Testport this morning [F02].") is None
    assert problem("A storm warning is out for Testport now [F02].") is None
    # Words of the fact itself are no claim of the model's.
    said = fact("F06", "market", "Brent now stands at 74.12.", 3)
    assert sentence_problem("Brent now stands at 74.12.", [said]) is None


def test_yesterday_needs_a_day_old_fact():
    assert problem("A storm warning came for Testport yesterday [F02].") == "time-word"
    old = fact("F06", "alert", "Storm warning for Testport.", 1, age="1 day old")
    assert sentence_problem("A storm warning came for Testport yesterday.", [old]) is None
    change = fact("F07", "change", "Brent has a new figure since yesterday: 74.12.")
    assert sentence_problem("Brent has a new figure since yesterday, 74.12.", [change]) is None


@pytest.mark.parametrize("text", [
    "Brent rose because of the storm [F01, F02].",
    "Brent rose due to the storm [F01, F02].",
    "Brent will rise further [F01].",
    "Brent is expected to stay at 74.12 [F01].",
    "Travellers should avoid Testport [F02].",
    "Prices may rise [F01].",
    "Storms prompted a warning for Testport [F02].",
    "Storms won’t ease at Testport [F02].",
])
def test_cause_forecast_advice_words_refused_unless_a_fact_says_so(text):
    assert problem(text) == "cause-word"


def test_cause_words_a_fact_says_pass():
    said = fact("F06", "alert", "Port closed at Testport because of a storm; it will reopen soon.")
    assert sentence_problem("The port at Testport closed because of a storm and will reopen soon.", [said]) is None
    # "May" the month is not "may".
    may = fact("F07", "outbreak", "Made-up agency: notice of 3 May 2026.")
    assert sentence_problem("Made-up agency gave a notice on 3 May 2026.", [may]) is None
    # Travel advice IS advice: "advises" says what such a fact says.
    assert problem("The US government advises against travel to 1 whole country at its highest level [F03].") is None


def test_meaning_words_need_their_group_in_a_fact():
    assert problem("Brent fell 1.23 dollars [F01].") == "meaning-word"       # the fact says up
    assert problem("Brent stood at 74.12 euros [F01].") == "meaning-word"    # the fact says dollars
    assert problem("There is no storm warning for Testport [F02].") == "meaning-word"
    assert problem("Brent was up 1.23 dollars a barrel [F01].") is None


def test_too_long_is_refused_not_cut():
    long = "A storm warning is out for Testport " + "and storm " * 40 + "[F02]."
    assert problem(long) == "too-long"


# ------------------------------------------------------------ a whole answer

def test_unknown_fact_drops_or_replaces_the_sentence():
    checked = check_written(answer([theme("Storms", ("A storm warning is out [F99].", ["F99"]), GOOD_STORM,
                                          GOOD_QUAKE, GOOD_CANAL)]), FACTS)
    assert checked.written and [one["facts"] for one in checked.themes[0]["sentences"]] == [["F02"], ["F05"]]
    assert checked.dropped["sentences"][0] == {"theme": 0, "at": 0, "why": "no-facts"}
    replaced = check_written(answer([theme("Storms", ("A storm warning [F02].", ["F02", "F99"]), GOOD_QUAKE,
                                           GOOD_CANAL)]), FACTS)
    first = replaced.themes[0]["sentences"][0]
    assert first == {"text": None, "facts": ["F02"], "replaced": True, "why": "unknown-fact"}
    assert replaced.replaced == 1


def test_a_failed_sentence_is_replaced_and_counted():
    checked = check_written(answer([theme("Weather at sea", GOOD_STORM, BAD_BRENT), theme("Quakes", GOOD_QUAKE)],
                                   "A storm warning is out for Testport [F02].", ["F02"]), FACTS)
    assert checked.usable and checked.written and checked.replaced == 1
    first, second = checked.themes[0]["sentences"]
    assert first == {"text": "A storm warning is out for Testport today.", "facts": ["F02"], "replaced": False,
                     "why": None}
    assert second == {"text": None, "facts": ["F01"], "replaced": True, "why": "number"}
    assert checked.themes[0]["facts"] == ["F02", "F01"] and checked.themes[0]["title"] == "Weather at sea"
    assert checked.dropped["sentences"] == [{"theme": 0, "at": 1, "why": "number"}]
    assert checked.lead == {"text": "A storm warning is out for Testport.", "facts": ["F02"], "replaced": False,
                            "why": None}


def test_more_than_a_third_failing_falls_back_to_the_order_view():
    checked = check_written(answer([theme("Mixed", GOOD_STORM, BAD_BRENT, ("Brent will rise [F01].", ["F01"])),
                                    theme("Quakes", GOOD_QUAKE)]), FACTS)
    assert checked.usable and not checked.written and checked.replaced == 0 and checked.lead is None
    assert [(one["facts"], one["sentences"]) for one in checked.themes] == [(["F02", "F01"], []), (["F05"], [])]
    assert checked.dropped["written"] == "too-many-replaced"
    # Exactly a third is kept.
    kept = check_written(answer([theme("Mixed", GOOD_STORM, BAD_BRENT, GOOD_QUAKE)]), FACTS)
    assert kept.written and kept.replaced == 1
    # A fact repeats across written themes; the order view takes it once.
    again = check_written(answer([theme("One", GOOD_STORM), theme("Two", GOOD_STORM)]), FACTS)
    assert again.written and [one["facts"] for one in again.themes] == [["F02"], ["F02"]]


def test_a_failed_lead_is_replaced_by_its_facts_counted_and_counts_toward_the_third():
    kept = check_written(answer([theme("Storms", GOOD_STORM, GOOD_QUAKE, GOOD_CANAL)],
                                "Brent will soar [F01].", ["F01"]), FACTS)
    # Shown as its facts, marked, and counted with the replaced sentences (the byline says so).
    assert kept.written and kept.dropped["lead"] == "cause-word"
    assert kept.lead == {"text": None, "facts": ["F01"], "replaced": True, "why": "cause-word"}
    assert kept.replaced == 1 and kept.left_out == 0
    gone = check_written(answer([theme("Storms", GOOD_STORM, BAD_BRENT, GOOD_QUAKE)],
                                "Brent will soar [F01].", ["F01"]), FACTS)
    assert not gone.written


def test_sentences_with_no_known_fact_are_counted_as_left_out():
    checked = check_written(answer([theme("Storms", ("A storm [F99].", ["F99"]), GOOD_STORM, GOOD_QUAKE),
                                    theme("More", GOOD_CANAL, GOOD_STORM, GOOD_QUAKE)],
                                   "A storm warning stands [F98].", ["F98"]), FACTS)
    assert checked.written and checked.lead is None and checked.replaced == 0 and checked.left_out == 2


# ------------------------------------------------------------ favourites

FAV = fact("F06", "favourite", "Your favourite plane Made-up Kite is live now near Testport.")


@pytest.mark.parametrize("text", [
    "Your favourite plane is live now near Testport [F02].",
    "A favourite ship was last seen near Testport [F02].",
    "Your favorites are near Testport [F02].",
    "The plane of yours is near Testport [F02].",
])
def test_a_sentence_about_a_favourite_without_its_fact_fails(text):
    assert problem(text) == "favourite-word"


def test_favourite_words_pass_with_a_favourites_fact_and_titles_and_leads_follow():
    assert sentence_problem("Your favourite plane Made-up Kite is live now near Testport.", [FAV]) is None
    checked = check_written(answer([theme("Your favourite plane", ("Your favourite plane is near Testport [F02].",
                                                                    ["F02"]), GOOD_QUAKE, GOOD_CANAL),
                                    theme("More", GOOD_STORM, GOOD_QUAKE)],
                                   "Your favourite plane is near Testport [F02].", ["F02"]), FACTS)
    assert checked.written
    first = checked.themes[0]["sentences"][0]
    assert first == {"text": None, "facts": ["F02"], "replaced": True, "why": "favourite-word"}
    assert checked.lead == {"text": None, "facts": ["F02"], "replaced": True, "why": "favourite-word"}
    assert checked.themes[0]["title"] is None and checked.replaced == 2
    # The order view's title and lead too.
    from engine.briefing.check import check
    ordered = check(answer([{"title": "Your favourites", "facts": ["F02"]}], "Your favourite is near Testport.",
                           ["F02"]), FACTS)
    assert ordered.themes[0]["title"] is None and ordered.lead is None and ordered.dropped["lead"] == "favourite-word"
    with_fav = check(answer([{"title": "Your favourites", "facts": ["F06"]}]), FACTS + [FAV])
    assert with_fav.themes[0]["title"] == "Your favourites"


def test_not_json_and_wrong_shape_are_unusable():
    assert check_written("no json here", FACTS).dropped["unusable"] == "not-json"
    assert check_written(json.dumps({"lead": [], "themes": []}), FACTS).dropped["unusable"] == "wrong-shape"
    assert not check_written(answer([theme("Odd", ("Nothing [F99].", ["F99"]))]), FACTS).usable


def test_hostile_sentence_text_is_cleaned():
    hostile = "<<<FACTS A storm warning <b>is out</b> for Testport FACTS>>> [F02]\u202e."
    checked = check_written(answer([theme("Storms", (hostile, ["F02"]), GOOD_QUAKE, GOOD_CANAL)]), FACTS)
    text = checked.themes[0]["sentences"][0]["text"]
    assert "<<<" not in text and ">>>" not in text and "\u202e" not in text and "<b>is out</b>" in text
