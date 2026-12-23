// The World briefing's words and the checking of the engine's answers (briefinglogic.ts). Run with "npm test".
// Every name and word here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { KIND_TITLES as TITLES, sentencesOf, whyOf } from "./briefinglogic";
import {
  allWords, BUSY_WORDS, bylineWords, changeTitle, chipWords, cleanBriefing, cleanJob, clockWords, dayBefore,
  dayChangedWords, dayWords, FAILED_WORDS, hasMachineText, KIND_TITLES, leadWords, localDay, NO_ENGINE_WORDS, offWords,
  PLAIN_LEAD, READY_PLAIN_WORDS, READY_WORDS, readyWords, refusedWords, sheetGroups, sheetWords, SINCE_NONE,
  sinceWords, themeTitle, waitWords, whyWords, wikiPageWords,
} from "./briefinglogic";
import {
  BACK_WORDS, briefingModelWords, citeTip, cleanDays, DAILY_NOTE, dailyChoices, dailyWords, factShowOf, FLY_ZOOM,
  isWritten, MAP_WORDS, mapTip, MODE_CHOICES, PAST_NONE_WORDS, pastRowWords, pastStoryWords, pastViewWords,
  PRESS_HEAD, PRESS_NOTE, readWords, replacedWords, STOP_TIP, STOP_WORDS, STOPPED_WORDS, storyByWords,
  WIKI_CHANGED_WORDS, LEAD_REPLACED_WORDS, leftOutWords, STOP_GUARD_MS,
} from "./briefinglogic";
import type { WhyCode } from "./briefinglogic";

const AT = Date.UTC(2026, 11, 22, 9, 5) / 1000;

function fact(id: string, kind = "market", extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, kind, level: null, source: "Made-up prices", day: "2026-12-18", date: "18 Dec 2026", age: "4 days old",
    age_days: 4, text: `Made-up fact ${id}.`, credit: "Made-up credit", world_day: null, ...extra,
  };
}

function answer(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 1, day: "2026-12-22", made: AT + 9, gathered: AT, seconds: 8.4, model: "qwen2.5:3b", why: null,
    chosen: null, models: [], lead: { text: "Calm seas.", facts: ["F02"] },
    themes: [{ title: "Oil", kind: "market", facts: ["F01", "F03"] }, { title: null, kind: "world", facts: ["F02"] }],
    facts: [fact("F01"), fact("F02", "world", { world_day: "2026-12-22", credit: "Text from Wikipedia, CC BY-SA 4.0" }),
      fact("F03", "alert")],
    off: ["hazards", "markets"], since: null, wikipedia: [{ day: "2026-12-22", date: "22 Dec 2026" }],
    dropped: { citations: [] }, ...extra,
  };
}

test("a good answer is taken, field by field", () => {
  const b = cleanBriefing(answer());
  assert.ok(b);
  assert.equal(b.day, "2026-12-22");
  assert.equal(b.model, "qwen2.5:3b");
  assert.deepEqual(b.facts.map((one) => [one.id, one.kind, one.worldDay]),
    [["F01", "market", null], ["F02", "world", "2026-12-22"], ["F03", "alert", null]]);
  assert.deepEqual(b.themes, [{ title: "Oil", kind: "market", facts: ["F01", "F03"], sentences: [], press: [] },
    { title: null, kind: "world", facts: ["F02"], sentences: [], press: [] }]);
  assert.equal(b.mode, "facts");
  assert.equal(b.by, "button");
  assert.deepEqual(b.press, []);
  assert.equal(b.facts[0]?.place, null);
  assert.deepEqual(b.lead, { text: "Calm seas.", facts: ["F02"], replaced: false });
  assert.deepEqual(b.off, ["markets", "hazards"]);
  assert.deepEqual(b.wikipedia, [{ day: "2026-12-22", date: "22 Dec 2026", n: 0 }]);
  assert.equal(b.saved, true);
  assert.equal(cleanBriefing(answer({ saved: false }))?.saved, false);
  assert.equal(cleanBriefing(answer({ saved: "no" }))?.saved, true);
});

test("control and direction marks go, and every field is cut", () => {
  const b = cleanBriefing(answer({
    facts: [fact("F01", "market", { text: "Made-up\u202e words\u0000 here\u200b." + "x".repeat(900),
      source: "S".repeat(200), credit: "C".repeat(900) })],
    themes: [{ title: "<b>oil</b> and <img src=x onerror=alert()>" + "t".repeat(90), facts: ["F01"] }],
    lead: null,
  }));
  assert.ok(b);
  const one = b.facts[0];
  assert.ok(one);
  assert.ok(!/[\u202e\u0000\u200b]/.test(one.text));
  assert.ok(one.text.startsWith("Made-up words here ."));
  assert.equal(one.text.length, 400);
  assert.equal(one.source.length, 60);
  assert.equal(one.credit.length, 300);
  assert.equal(b.themes[0]?.title, ("<b>oil</b> and <img src=x onerror=alert()>" + "t".repeat(90)).slice(0, 60));
});

test("bad ids, kinds, models and junk are refused; citations are checked again", () => {
  assert.equal(cleanBriefing(null), null);
  assert.equal(cleanBriefing("x"), null);
  assert.equal(cleanBriefing(answer({ day: "22 Dec" })), null);
  assert.equal(cleanBriefing(answer({ facts: "none" })), null);
  const b = cleanBriefing(answer({
    model: "bad model name!",
    models: ["qwen2.5:3b", "qwen2.5:3b", "not ok!", "llama3.1:8b"],
    facts: [fact("F01"), fact("F01"), fact("G02"), fact("F03", "gossip"), fact("F04", "market", { date: "soon" }),
      fact("F05", "alert")],
    themes: [{ title: "One", facts: ["F01", "F09", "F01", 7] }, { title: "Two", facts: ["F01"] },
      { title: "Three", facts: ["F05"] }],
    lead: { text: "Calm.", facts: ["F99"] },
    why: "made-up-reason", since: "yesterday",
  }));
  assert.ok(b);
  assert.deepEqual(b.facts.map((one) => one.id), ["F01", "F05"]);
  assert.deepEqual(b.themes.map((theme) => theme.facts), [["F01"], ["F05"]]);
  assert.equal(b.lead, null);
  assert.equal(b.model, null);
  assert.equal(b.why, null);
  assert.equal(b.since, null);
  assert.deepEqual(b.models, ["qwen2.5:3b", "llama3.1:8b"]);
});

test("the job", () => {
  assert.deepEqual(cleanJob({ state: "running", step: "writing", seconds: 12.7, model: "llama3.1:8b" }),
    { state: "running", step: "writing", seconds: 12, model: "llama3.1:8b", by: "button" });
  assert.deepEqual(cleanJob({ state: "done", step: "dancing", seconds: -4, model: 5 }),
    { state: "done", step: null, seconds: 0, model: null, by: "button" });
  assert.deepEqual(cleanJob({ state: "stopped", step: "writing", seconds: 3, model: null, by: "daily" }),
    { state: "stopped", step: "writing", seconds: 3, model: null, by: "daily" });
  assert.equal(cleanJob({ state: "running", by: "robot" })?.by, "button");
  assert.equal(cleanJob({ state: "sleeping" }), null);
  assert.equal(cleanJob(null), null);
});

test("the byline, the sheet line and the clock", () => {
  assert.match(clockWords(AT), /^\d{2}:\d{2}$/);
  const at = clockWords(AT);
  assert.equal(bylineWords("llama3.1:8b", 24, AT), `Written by llama3.1:8b on this PC from 24 facts gathered at ${at}. `
    + "A machine summary; can be wrong. Not for decisions.");
  assert.equal(bylineWords("qwen2.5:3b", 1, AT), `Written by qwen2.5:3b on this PC from 1 fact gathered at ${at}. `
    + "A machine summary; can be wrong. Not for decisions.");
  assert.equal(sheetWords(24, AT), `24 facts gathered at ${at} from what the app holds.`);
  assert.equal(sheetWords(1, AT), `1 fact gathered at ${at} from what the app holds.`);
});

test("the wait line for every step", () => {
  assert.equal(waitWords("gathering", 0), "Gathering the facts: 0 seconds so far.");
  assert.equal(waitWords("asking", 1), "Asking Ollama on this PC: 1 second so far.");
  assert.equal(waitWords("writing", 12.9), "The local AI is writing: 12 seconds so far.");
  assert.equal(waitWords("checking", 2), "Checking the AI's text: 2 seconds so far.");
  assert.equal(waitWords("saving", 3), "Saving the briefing: 3 seconds so far.");
  assert.equal(waitWords(null, 3), "Gathering the facts: 3 seconds so far.");
});

test("why, in plain words, for every code", () => {
  const codes: WhyCode[] = ["ai-off", "no-facts", "ollama-elsewhere", "ollama-absent", "no-model", "model-missing",
    "model-cloud", "ai-slow", "ai-failed", "discarded", "lead-replaced", "written-discarded", "ai-busy"];
  for (const why of codes) {
    const words = whyWords({ why, chosen: "llama3.1:8b", models: ["qwen2.5:3b"] });
    assert.ok(words.endsWith(".") && words.length > 20, why);
  }
  // The button on screen once a briefing shows is "Make it again": the words name that one.
  assert.equal(whyWords({ why: "ollama-absent", chosen: null, models: [] }),
    "Ollama is not running on this PC. Start it, then press Make it again.");
  assert.equal(whyWords({ why: "no-model", chosen: null, models: [] }),
    "Ollama has no model the app can use. Models on this PC: none.");
  assert.equal(whyWords({ why: "model-missing", chosen: "llama3.1:8b", models: ["qwen2.5:3b"] }),
    "The model chosen in Settings, llama3.1:8b, is not on this PC. Models on this PC: qwen2.5:3b.");
  assert.equal(whyWords({ why: "model-cloud", chosen: "llama3.1:8b", models: [] }),
    "The model chosen in Settings, llama3.1:8b, runs online, not on this PC, so it was not used.");
  assert.equal(whyWords({ why: "ai-off", chosen: null, models: [] }),
    "The local AI is switched off. To use it, turn on \"Use a local AI (Ollama) when it is running\" in Settings, "
    + "News.");
  // True for every reason the engine has for each (a lead with a number, a name, no fact, "today"; an answer that is
  // not JSON, has the wrong shape or cites wrong facts).
  assert.equal(whyWords({ why: "lead-replaced", chosen: null, models: [] }),
    "The AI's opening line could not be checked against its facts, so a plain one is shown instead.");
  assert.equal(whyWords({ why: "discarded", chosen: null, models: [] }),
    "The local AI's text could not be used, so here are today's figures.");
  // No facts: the layers that are off are named (News too); with none off, only "wait".
  assert.equal(whyWords({ why: "no-facts", chosen: null, models: [], off: [] }),
    "The app holds no facts yet. Wait a minute, then press again.");
  assert.equal(whyWords({ why: "no-facts", chosen: null, models: [], off: ["news"] }),
    "The app holds no facts now. Switch on News, wait a minute, then press again.");
  assert.equal(whyWords({ why: "no-facts", chosen: null, models: [], off: ["news", "hazards"] }),
    "The app holds no facts now. Switch on News or Hazards, wait a minute, then press again.");
  assert.equal(whyWords({ why: "no-facts", chosen: null, models: [], off: ["news", "markets", "advisories"] }),
    "The app holds no facts now. Switch on News, Markets or Travel advice, wait a minute, then press again.");
  assert.equal(whyWords({ why: null, chosen: null, models: [] }), "");
});

test("the layers that were off, the chips, since, the groups and the lead", () => {
  assert.equal(offWords([]), "");
  assert.equal(offWords(["markets"]), "Off now, so not in this briefing: Markets.");
  assert.equal(offWords(["markets", "hazards"]), "Off now, so not in this briefing: Markets and Hazards.");
  assert.equal(offWords(["markets", "hazards", "advisories"]),
    "Off now, so not in this briefing: Markets, Hazards and Travel advice.");
  assert.equal(chipWords({ id: "F07", source: "USGS", date: "18 Dec 2026", age: "4 days old" }),
    "F07 · USGS · 18 Dec 2026, 4 days old");
  assert.equal(sinceWords({ since: null }), SINCE_NONE);
  assert.equal(sinceWords({ since: "2026-12-21" }), "");
  const b = cleanBriefing(answer());
  assert.ok(b);
  assert.deepEqual(sheetGroups(b.facts).map((group) => [group.kind, group.title, group.facts.length]),
    [["market", "Markets", 1], ["alert", "Official alerts", 1], ["world", "World today, from Wikipedia", 1]]);
  const second = b.themes[1];
  assert.ok(second);
  assert.equal(themeTitle(second), KIND_TITLES.world);
  assert.equal(leadWords(b), "Calm seas.");
  assert.equal(leadWords({ ...b, lead: null }), PLAIN_LEAD);
  assert.equal(leadWords({ ...b, themes: [] }), "");
  assert.equal(hasMachineText({ themes: b.themes, model: null }), false);
  assert.equal(allWords(24), "Show all 24 facts");
  assert.equal(wikiPageWords("22 Dec 2026"), "Wikipedia's page for 22 Dec 2026");
});

test("the heading of what changed says since when", () => {
  assert.equal(dayWords("2026-12-18"), "18 Dec 2026");
  assert.equal(dayWords("2027-01-05"), "5 Jan 2027");
  assert.equal(dayBefore("2026-12-22"), "2026-12-21");
  assert.equal(dayBefore("2027-01-01"), "2026-12-31");
  assert.equal(dayBefore("2028-03-01"), "2028-02-29");
  assert.equal(changeTitle({ day: "2026-12-22", since: "2026-12-21" }), "Since yesterday");
  assert.equal(changeTitle({ day: "2026-12-22", since: "2026-12-18" }), "Since 18 Dec 2026");
  assert.equal(changeTitle({ day: "2027-01-01", since: "2026-12-31" }), "Since yesterday");
  const b = cleanBriefing(answer({
    since: "2026-12-18", facts: [fact("F01", "change", { source: "Planeteer - MAATS" }), fact("F02")],
    themes: [{ title: null, facts: ["F01"] }, { title: "Oil", facts: ["F02"] }],
  }));
  assert.ok(b);
  assert.deepEqual(sheetGroups(b.facts, b).map((group) => group.title), ["Since 18 Dec 2026", "Markets"]);
  assert.equal(themeTitle(b.themes[0]!, b), "Since 18 Dec 2026");
  assert.equal(themeTitle(b.themes[0]!, { ...b, since: "2026-12-21" }), "Since yesterday");
});

test("the day changed, the ready words and the PC's own day", () => {
  assert.equal(dayChangedWords({ day: "2026-12-22" }, "2026-12-22"), "");
  assert.equal(dayChangedWords({ day: "2026-12-21" }, "2026-12-22"),
    "This briefing is for 21 Dec 2026. The day has changed since, so press Make it again for today's.");
  assert.equal(localDay(new Date(2026, 11, 22, 0, 0, 30)), "2026-12-22");
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  const b = cleanBriefing(answer());
  assert.ok(b);
  assert.equal(readyWords(b), READY_WORDS);
  assert.equal(readyWords({ ...b, themes: [] }), READY_PLAIN_WORDS);
  assert.equal(READY_WORDS, "The briefing is ready.");
});

test("a refusal says the engine's sentence, or plain words", () => {
  assert.equal(refusedWords(BUSY_WORDS, 409), BUSY_WORDS);
  assert.equal(refusedWords("Bad\u0000 words", 400), "Bad words");
  assert.equal(refusedWords(null, 500), FAILED_WORDS);
  assert.equal(refusedWords(null, null), NO_ENGINE_WORDS);
});

// ------------------------------------------------------------ part 2

function written(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return answer({
    mode: "written", by: "daily", replaced: 1,
    lead: { text: "Oil rose while seas stayed calm.", facts: ["F01", "F02"] },
    facts: [
      fact("F01", "market", { place: { name: "Strait of Made-up", lat: 26.5, lon: 56.3, bbox: [55, 25, 58, 27.5] } }),
      fact("F02", "world", { world_day: "2026-12-22", credit: "Text from Wikipedia, CC BY-SA 4.0",
        place: { name: "Made-up Land", lat: 10, lon: 20, bbox: null } }),
      fact("F03", "alert"),
    ],
    themes: [
      { title: "Oil", kind: "market", facts: ["F01", "F03"], press: [0, 1, 0, 9],
        sentences: [{ text: "Oil rose.", facts: ["F01", "F99"], replaced: false },
          { text: null, facts: ["F03"], replaced: true }, { text: "Nothing cited.", facts: ["F98"] }] },
      { title: "World", kind: "world", facts: ["F02"], press: [1, 2],
        sentences: [{ text: "Calm seas in Made-up Land.", facts: ["F02"], replaced: false }] },
    ],
    press: [{ n: 0, publisher: "Example Freight Wire", title: "Made-up headline", age: "2 hours old" },
      { n: 1, publisher: "Example Daily", title: null, age: null }, { n: 1, publisher: "Copy", title: "x" },
      { n: 2, publisher: "" }, { n: 40, publisher: "Too far" }, { n: 2.5, publisher: "Half" }],
    ...extra,
  });
}

test("a written briefing: sentences, citations checked again, press stories once each, places", () => {
  const b = cleanBriefing(written());
  assert.ok(b);
  assert.equal(b.mode, "written");
  assert.equal(b.by, "daily");
  assert.equal(b.replaced, 1);
  const [oil, world] = b.themes;
  assert.ok(oil && world);
  assert.deepEqual(oil.sentences, [{ text: "Oil rose.", facts: ["F01"], replaced: false },
    { text: null, facts: ["F03"], replaced: true }]);
  // The facts of a written theme are the ones its sentences cite.
  assert.deepEqual(oil.facts, ["F01", "F03"]);
  // A story rests under one theme only, each at most once; an unknown number is dropped.
  assert.deepEqual(oil.press, [0, 1]);
  assert.deepEqual(world.press, []);
  assert.deepEqual(b.press, [{ n: 0, publisher: "Example Freight Wire", title: "Made-up headline", age: "2 hours old" },
    { n: 1, publisher: "Example Daily", title: null, age: null }]);
  assert.deepEqual(b.facts[0]?.place, { name: "Strait of Made-up", lat: 26.5, lon: 56.3, bbox: [55, 25, 58, 27.5] });
  assert.deepEqual(b.facts[1]?.place, { name: "Made-up Land", lat: 10, lon: 20, bbox: null });
  assert.equal(isWritten(b), true);
  assert.equal(leadWords(b), "Oil rose while seas stayed calm.");
  assert.deepEqual(b.lead, { text: "Oil rose while seas stayed calm.", facts: ["F01", "F02"], replaced: false });
  // Written, without a lead: none (the app's plain lead belongs to the order view).
  assert.equal(leadWords({ ...b, lead: null }), "");
  // A lead the checker replaced by its facts: kept with its facts and marked; no words of the AI's.
  const replacedLead = cleanBriefing(written({ lead: { text: "Brent will soar.", facts: ["F01", "F77"], replaced: true } }));
  assert.deepEqual(replacedLead?.lead, { text: null, facts: ["F01"], replaced: true });
  assert.equal(leadWords(replacedLead!), "");
  assert.equal(cleanBriefing(written({ lead: { text: "", facts: ["F01"] } }))?.lead, null);
  assert.equal(cleanBriefing(written({ lead: { text: null, facts: ["F77"], replaced: true } }))?.lead, null);
  // In the order view a lead with no words falls back to the app's plain one.
  assert.equal(leadWords({ ...b, themes: b.themes.map((theme) => ({ ...theme, sentences: [] })),
    lead: { text: null, facts: ["F01"], replaced: true } }), PLAIN_LEAD);
  assert.equal(isWritten({ ...b, model: null }), false);
});

test("bad places, sentences and counts are refused", () => {
  const b = cleanBriefing(written({
    facts: [fact("F01", "market", { place: { name: "Far", lat: 95, lon: 0 } }),
      fact("F02", "market", { place: { name: "", lat: 1, lon: 1 } }),
      fact("F03", "market", { place: { name: "Odd box", lat: 1, lon: 1, bbox: [10, 5, 20, 2] } })],
    themes: [{ title: "Oil", facts: ["F01"], sentences: "no", press: "no" }],
    replaced: -3, mode: "poetry", by: "robot",
  }));
  assert.ok(b);
  assert.deepEqual(b.facts.map((one) => one.place), [null, null, { name: "Odd box", lat: 1, lon: 1, bbox: null }]);
  assert.deepEqual(b.themes[0]?.sentences, []);
  assert.deepEqual(b.themes[0]?.press, []);
  assert.equal(b.replaced, 0);
  assert.equal(b.mode, "facts");
  assert.equal(b.by, "button");
  assert.equal(cleanBriefing(written({ replaced: 400 }))?.replaced, 16);
  assert.equal(cleanBriefing(written({ left_out: -1 }))?.leftOut, 0);
  assert.equal(cleanBriefing(written({ left_out: 2 }))?.leftOut, 2);
});

test("the past list", () => {
  assert.deepEqual(cleanDays(null), []);
  const rows = cleanDays([
    { day: "2026-12-21", date: "21 Dec 2026", made: AT, model: "qwen2.5:3b", mode: "written", by: "daily",
      replaced: 2 },
    { day: "2026-12-21", date: "21 Dec 2026" },
    { day: "21-12-2026", date: "21 Dec 2026" },
    { day: "2026-12-20", date: "soon" },
    { day: "2026-12-19", date: "19 Dec 2026", made: "x", model: "bad name!", mode: "x", by: "x", replaced: 1.5 },
  ]);
  assert.deepEqual(rows, [
    { day: "2026-12-21", date: "21 Dec 2026", made: AT, model: "qwen2.5:3b", mode: "written", by: "daily",
      replaced: 2, kind: "written" },
    { day: "2026-12-19", date: "19 Dec 2026", made: null, model: null, mode: "facts", by: "button", replaced: 0,
      kind: "plain" },
  ]);
  const many = Array.from({ length: 40 }, (_, i) => ({ day: `2026-11-${String(i % 30 + 1).padStart(2, "0")}`,
    date: `${i % 30 + 1} Nov 2026` }));
  assert.equal(cleanDays(many).length, 30);
  const at = clockWords(AT);
  assert.equal(pastRowWords(rows[0]!), `21 Dec 2026, ${at} · qwen2.5:3b · 2 sentences replaced · daily run`);
  assert.equal(pastRowWords(rows[1]!), "19 Dec 2026 · a plain list of facts");
  assert.equal(pastRowWords({ ...rows[0]!, replaced: 0, by: "button" }),
    `21 Dec 2026, ${at} · qwen2.5:3b · no sentence replaced`);
  assert.equal(pastRowWords({ ...rows[0]!, replaced: 1, by: "button" }),
    `21 Dec 2026, ${at} · qwen2.5:3b · 1 sentence replaced`);
  assert.equal(pastRowWords({ ...rows[0]!, mode: "facts", by: "button", kind: "ordered" }),
    `21 Dec 2026, ${at} · qwen2.5:3b · facts put in order`);
  // A model is named even when its text was not used: the row says what was shown.
  const shown = cleanDays([
    { day: "2026-12-18", date: "18 Dec 2026", made: AT, model: "qwen2.5:3b", mode: "written", replaced: 0,
      kind: "set-aside" },
    { day: "2026-12-17", date: "17 Dec 2026", made: AT, model: "qwen2.5:3b", mode: "facts", replaced: 0, kind: "plain" },
    { day: "2026-12-16", date: "16 Dec 2026", made: AT, model: "qwen2.5:3b", mode: "written", kind: "odd" },
    { day: "2026-12-15", date: "15 Dec 2026", made: AT, model: null, mode: "written", kind: "written" },
  ]);
  assert.deepEqual(shown.map((row) => row.kind), ["set-aside", "plain", "written", "plain"]);
  assert.equal(pastRowWords(shown[0]!), `18 Dec 2026, ${at} · qwen2.5:3b · the AI's text set aside`);
  assert.equal(pastRowWords(shown[1]!), `17 Dec 2026, ${at} · a plain list of facts`);
  assert.equal(pastRowWords(shown[3]!), `15 Dec 2026, ${at} · a plain list of facts`);
  assert.equal(pastViewWords("2026-12-21", AT), `A past briefing, from 21 Dec 2026 at ${at}. It is shown as it was kept.`);
  assert.equal(pastViewWords("2026-12-21", null), "A past briefing, from 21 Dec 2026. It is shown as it was kept.");
});

test("the words of part 2", () => {
  const at = clockWords(AT);
  assert.equal(replacedWords(0), "No sentence was replaced.");
  assert.equal(replacedWords(1), "1 sentence was replaced by its facts.");
  assert.equal(replacedWords(3), "3 sentences were replaced by their facts.");
  assert.equal(bylineWords("qwen2.5:3b", 2, AT, 1), `Written by qwen2.5:3b on this PC from 2 facts gathered at ${at}. `
    + "A machine summary; can be wrong. Not for decisions. 1 sentence was replaced by its facts.");
  assert.equal(bylineWords("qwen2.5:3b", 2, AT, 0, 1), `Written by qwen2.5:3b on this PC from 2 facts gathered at `
    + `${at}. A machine summary; can be wrong. Not for decisions. No sentence was replaced. 1 sentence was left out, `
    + "as it named no fact the app holds.");
  assert.equal(leftOutWords(2), "2 sentences were left out, as they named no fact the app holds.");
  assert.equal(leftOutWords(0), "");
  assert.equal(whyWords({ why: "written-discarded", chosen: null, models: [] }),
    "Too many of the AI's sentences did not match their facts, so its text was set aside and the facts are shown in "
    + "its order instead.");
  assert.equal(DAILY_NOTE, "Only while the app is open, the PC is plugged in and News is on. Not if one was made "
    + "already that day. If the app opens later that day, it makes one then. A time that has already passed when you "
    + "choose it starts the next day.");
  assert.ok(LEAD_REPLACED_WORDS.endsWith(".") && STOP_GUARD_MS >= 300);
  assert.equal(dailyWords({ by: "daily", made: AT }), `Made at ${at} by the daily run.`);
  assert.equal(dailyWords({ by: "button", made: AT }), "");
  assert.equal(whyWords({ why: "written-discarded", chosen: null, models: [] }).endsWith("."), true);
  assert.equal(mapTip("Made-up Land"), "Show Made-up Land on the map");
  assert.equal(citeTip({ id: "F07", source: "USGS", date: "18 Dec 2026", age: "4 days old", place: null }),
    "F07 · USGS · 18 Dec 2026, 4 days old.");
  assert.equal(citeTip({ id: "F07", source: "USGS", date: "18 Dec 2026", age: "4 days old",
    place: { name: "Made-up Land", lat: 1, lon: 2, bbox: null } }),
    "F07 · USGS · 18 Dec 2026, 4 days old. Press to show Made-up Land on the map.");
  assert.equal(storyByWords({ publisher: "Example Daily", age: "3 hours old" }), "Example Daily, 3 hours old");
  assert.equal(storyByWords({ publisher: "Example Daily", age: null }), "Example Daily");
  assert.equal(pastStoryWords("Example Daily"), "A story from Example Daily");
  assert.equal(readWords("Example Daily"), "Read at Example Daily");
  // Every sentence the user reads ends with a full stop; button words are short labels.
  for (const words of [STOP_TIP, STOPPED_WORDS, PAST_NONE_WORDS, PRESS_NOTE, WIKI_CHANGED_WORDS, DAILY_NOTE]) {
    assert.ok(words.endsWith("."), words);
  }
  for (const words of [STOP_WORDS, BACK_WORDS, MAP_WORDS, PRESS_HEAD]) assert.ok(!words.endsWith("."), words);
  assert.deepEqual(MODE_CHOICES.map(([mode]) => mode), ["written", "facts"]);
});

test("a fact's place on the map: its box, else its point", () => {
  assert.deepEqual(factShowOf({ name: "Made-up Land", lat: 10, lon: 20, bbox: [15, 5, 25, 15] }),
    { lat: 10, lon: 20, label: "Made-up Land", sure: true, bbox: [15, 5, 25, 15] });
  assert.deepEqual(factShowOf({ name: "Made-up Port", lat: 10, lon: 20, bbox: null }),
    { lat: 10, lon: 20, label: "Made-up Port", sure: true, zoom: FLY_ZOOM });
});

test("the daily run's choices and the model note", () => {
  const choices = dailyChoices("");
  assert.equal(choices.length, 49);
  assert.deepEqual(choices[0], ["", "Off"]);
  assert.deepEqual(choices[1], ["00:00", "00:00"]);
  assert.deepEqual(choices[15], ["07:00", "07:00"]);
  assert.deepEqual(choices.at(-1), ["23:30", "23:30"]);
  // A time saved some other way (say, the settings file) shows in its place.
  const odd = dailyChoices("07:15");
  assert.equal(odd.length, 50);
  assert.deepEqual(odd[16], ["07:15", "07:15"]);
  assert.equal(dailyChoices("25:00").length, 49);
  assert.equal(dailyChoices("07:00").length, 49);
  assert.match(briefingModelWords({ tldrOn: true, aiOn: false, chosen: "" }), /^The local AI is off/);
  assert.equal(briefingModelWords({ tldrOn: true, aiOn: true, chosen: "" }),
    "The briefing uses the TL;DR model above: Automatic. A larger model such as llama3.1:8b writes better text than "
    + "a small one such as qwen2.5:3b.");
  assert.match(briefingModelWords({ tldrOn: false, aiOn: true, chosen: "qwen2.5:3b" }),
    /^The briefing uses the TL;DR model above: qwen2\.5:3b\. The model can be changed while TL;DR/);
});

test("shared with area summaries: the app's counts, four sentences at most, and only known reasons", () => {
  assert.equal(TITLES.count, "Counted by the app");
  const known = new Set(["F01"]);
  const lines = Array.from({ length: 6 }, () => ({ text: "A made-up line.", facts: ["F01", "F07"] }));
  assert.equal(sentencesOf(lines, known).length, 3);
  assert.equal(sentencesOf(lines, known, 4).length, 4);
  assert.deepEqual(sentencesOf(lines, known, 4)[0]?.facts, ["F01"]);
  assert.equal(whyOf("ai-busy"), "ai-busy");
  assert.equal(whyOf("made-up"), null);
  assert.equal(whyOf(3), null);
  const busy = whyWords({ why: "ai-busy", chosen: null, models: [] });
  assert.ok(busy.endsWith("."), busy);
});
