// The World briefing's words and the checking of the engine's answers (briefinglogic.ts). Run with "npm test".
// Every name and word here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allWords, BUSY_WORDS, bylineWords, changeTitle, chipWords, cleanBriefing, cleanJob, clockWords, dayBefore,
  dayChangedWords, dayWords, FAILED_WORDS, hasMachineText, KIND_TITLES, leadWords, localDay, NO_ENGINE_WORDS, offWords,
  PLAIN_LEAD, READY_PLAIN_WORDS, READY_WORDS, readyWords, refusedWords, sheetGroups, sheetWords, SINCE_NONE,
  sinceWords, themeTitle, waitWords, whyWords, wikiPageWords,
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
  assert.deepEqual(b.themes, [{ title: "Oil", kind: "market", facts: ["F01", "F03"] },
    { title: null, kind: "world", facts: ["F02"] }]);
  assert.deepEqual(b.lead, { text: "Calm seas.", facts: ["F02"] });
  assert.deepEqual(b.off, ["markets", "hazards"]);
  assert.deepEqual(b.wikipedia, [{ day: "2026-12-22", date: "22 Dec 2026" }]);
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
    { state: "running", step: "writing", seconds: 12, model: "llama3.1:8b" });
  assert.deepEqual(cleanJob({ state: "done", step: "dancing", seconds: -4, model: 5 }),
    { state: "done", step: null, seconds: 0, model: null });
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
    "model-cloud", "ai-slow", "ai-failed", "discarded", "lead-replaced"];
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
