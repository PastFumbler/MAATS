// Tests of the disease outbreaks' reckoning: the checking of the notices that
// arrive (hostile input too), each agency's own levels and their colours, the
// two orders of the Outbreaks list (one agency's level never weighed against
// another's), and the words of the list and the card. Run with "npm test".
// Every notice here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agencyLevelWords, chipWords, cleanOutbreak, cleanOutbreaks, cleanOutbreakSort, dateWords, daysAgoWords,
  isOutbreakId, levelWords, listSummary, outbreakKindLine, outbreakRows, OUTBREAKS_AT_MOST, outbreakTone,
  postedWords, scopeWords, sortOutbreaks,
} from "./outbreaklogic";
import type { OutbreakNotice } from "./protocol";

/** Wednesday 16 December 2026, 12:00 UTC. */
const NOW = Date.UTC(2026, 11, 16, 12, 0) / 1000;
const DAY = 86400;

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "h:fake-outbreaks:testpox-testland", source_id: "fake-outbreaks", agency: "cdc", agency_name: "CDC",
    level: 2, levels: 4, level_words: "Practice Enhanced Precautions", title: "Testpox in Testland",
    summary: "Made-up words about a made-up outbreak.", time: NOW - 5 * DAY, scope: "country", where: "Testland",
    countries: ["FI"], named: [], named_more: 0, symbols: ["h:fake-outbreaks:testpox-testland.FI"],
    site: "hazards.example", credit: "Made-up outbreaks", credit_link: "https://hazards.example/terms", ...more,
  };
}

const notice = (more: Record<string, unknown> = {}): OutbreakNotice => {
  const made = cleanOutbreak(raw(more));
  assert.ok(made, "the made-up notice is accepted");
  return made;
};

test("a notice as the engine sends it is kept as sent", () => {
  const made = notice();
  assert.equal(made.id, "h:fake-outbreaks:testpox-testland");
  assert.equal(made.level, 2);
  assert.equal(made.level_words, "Practice Enhanced Precautions");
  assert.deepEqual(made.countries, ["FI"]);
  assert.deepEqual(made.symbols, ["h:fake-outbreaks:testpox-testland.FI"]);
  assert.equal(made.site, "hazards.example");
  assert.equal(made.credit_link, "https://hazards.example/terms");
  assert.ok(isOutbreakId(made.id));
  assert.ok(!isOutbreakId("h:fake outbreaks:x"));
});

test("hostile or broken notices are refused, odd parts dropped", () => {
  for (const more of [
    { id: "<b>bad</b>" }, { id: 7 }, { source_id: "Fake Outbreaks" }, { agency: "" }, { agency: "<script>" },
    { level: 0 }, { level: 5 }, { level: 2.5 }, { level: "2" }, { levels: 3 }, { levels: 0 }, { title: "" },
    { title: "   " }, { level_words: null }, { time: Number.NaN }, { time: "today" }, { scope: "planet" },
  ]) assert.equal(cleanOutbreak(raw(more)), null, JSON.stringify(more));
  assert.equal(cleanOutbreak(null), null);
  assert.equal(cleanOutbreak("notice"), null);
  // An agency the window does not know: kept, with its own number of levels.
  assert.equal(notice({ agency: "other", agency_name: "Other", levels: 3, level: 3 }).levels, 3);
  // Odd parts dropped, never shown.
  const odd = notice({
    countries: ["FI", "fi", "<b>", 3], named: ["Testland", "", 5], symbols: ["h:x:y", "bad id"],
    site: "Not a host!", credit_link: "http://hazards.example/terms", named_more: -3, summary: 9,
  });
  assert.deepEqual(odd.countries, ["FI"]);
  assert.deepEqual(odd.named, ["Testland"]);
  assert.deepEqual(odd.symbols, ["h:x:y"]);
  assert.equal(odd.site, null);
  assert.equal(odd.credit_link, null);
  assert.equal(odd.named_more, 0);
  assert.equal(odd.summary, "");
  // Markup in a title stays text: the page puts it in as text only.
  assert.equal(notice({ title: "<b>Testpox</b>" }).title, "<b>Testpox</b>");
});

test("the list: each notice once, at most 150", () => {
  assert.deepEqual(cleanOutbreaks("notices"), []);
  const many = Array.from({ length: 400 }, (_, n) => raw({ id: `h:fake-outbreaks:n${n}` }));
  assert.equal(cleanOutbreaks(many).length, OUTBREAKS_AT_MOST);
  assert.equal(cleanOutbreaks([raw(), raw(), raw({ level: 9 })]).length, 1);
});

test("the sort setting: newest unless it says level", () => {
  assert.equal(cleanOutbreakSort("level"), "level");
  assert.equal(cleanOutbreakSort("newest"), "newest");
  assert.equal(cleanOutbreakSort("severity"), "newest");
  assert.equal(cleanOutbreakSort(undefined), "newest");
});

test("the two orders: newest first, or the highest level first, agency by agency", () => {
  const list = [
    notice({ id: "h:fake-outbreaks:a", title: "A", level: 1, time: NOW - DAY }),
    notice({ id: "h:fake-outbreaks:b", title: "B", level: 4, time: NOW - 9 * DAY }),
    notice({ id: "h:fake-outbreaks:c", title: "C", level: 2, time: NOW - DAY }),
    notice({ id: "h:fake-outbreaks:d", title: "D", level: 2, time: NOW - 3 * DAY }),
    notice({ id: "h:fake-outbreaks:e", title: "E", agency: "other", agency_name: "Other", levels: 3, level: 3, time: NOW }),
  ];
  const titles = (sorted: OutbreakNotice[]): string => sorted.map((one) => one.title).join("");
  assert.equal(titles(sortOutbreaks(list, "newest")), "ECADB");
  // The CDC's notices, highest first, then the other agency's: its level 3 never weighed against CDC's 4.
  assert.equal(titles(sortOutbreaks(list, "level")), "BCDAE");
  assert.equal(titles(list), "ABCDE", "the list given is left as it was");
});

test("the colour of a level: the CDC's four, grey for an agency the window does not know", () => {
  assert.equal(outbreakTone("cdc", 1), 1);
  assert.equal(outbreakTone("cdc", 4), 4);
  assert.equal(outbreakTone("cdc", 7), 0);
  assert.equal(outbreakTone("cdc", null), 0);
  assert.equal(outbreakTone("other", 3), 0);
  assert.equal(outbreakTone(null, 2), 0);
});

test("the words: levels in the agency's own words, dates as the agency writes them", () => {
  const made = notice();
  assert.equal(levelWords(made), "Level 2: Practice Enhanced Precautions");
  assert.equal(agencyLevelWords(made), "CDC level 2");
  assert.equal(chipWords(made), "CDC level 2: Practice Enhanced Precautions");
  assert.equal(dateWords(Date.UTC(2026, 11, 10, 23, 30) / 1000), "10 Dec 2026");
  assert.equal(daysAgoWords(NOW - 60, NOW), "today");
  assert.equal(daysAgoWords(NOW - DAY, NOW), "1 day ago");
  assert.equal(postedWords(NOW - 5 * DAY, NOW), "11 Dec 2026, 5 days ago");
  assert.equal(scopeWords(made), "Testland");
  assert.equal(scopeWords(notice({ scope: "world", where: "Worldwide", named: ["A", "B"], named_more: 29 })),
    "Worldwide: CDC names 31 countries");
  assert.equal(scopeWords(notice({ scope: "region", where: "Africa", named: ["A"] })), "Africa: CDC names 1 country");
  assert.equal(scopeWords(notice({ scope: "unplaced", where: "Atlantis" })), "Atlantis (not on the map)");
  assert.equal(listSummary([]), "No notices just now");
  assert.equal(listSummary([made, notice({ id: "h:fake-outbreaks:w", symbols: [] })]), "2 notices, 1 on the map");
  // Counted from what is on the map: a notice whose symbols were all cut counts as not on it.
  assert.equal(listSummary([made], []), "1 notice, 0 on the map");
  assert.equal(listSummary([made], made.symbols.map((id) => ({ id }))), "1 notice, 1 on the map");
  assert.equal(outbreakKindLine(made, true), "Disease outbreak, CDC level\u00a02");
  assert.equal(outbreakKindLine(notice({ scope: "world" }), false), "Disease outbreak, worldwide");
  assert.equal(outbreakKindLine(notice({ scope: "region", where: "Africa" }), false), "Disease outbreak, Africa");
});

test("the card's rows: no severity of the app's, no counts, the countries the agency names", () => {
  const made = notice();
  assert.deepEqual(outbreakRows(made, NOW, { place: "Finland" }, ["Norway"]), [
    ["CDC level", "Level 2: Practice Enhanced Precautions"], ["Posted or updated", "11 Dec 2026, 5 days ago"],
    ["Where", "Finland"], ["What CDC says", "Made-up words about a made-up outbreak."], ["Also in", "Norway"],
  ]);
  const world = notice({ scope: "world", where: "Worldwide", named: ["Aland", "Bland"], named_more: 2, summary: "" });
  assert.deepEqual(outbreakRows(world, NOW, null, []), [
    ["CDC level", "Level 2: Practice Enhanced Precautions"], ["Posted or updated", "11 Dec 2026, 5 days ago"],
    ["Where", "Worldwide: CDC names 4 countries"], ["Countries CDC names", "Aland; Bland and 2 more"],
  ]);
  for (const [label] of outbreakRows(world, NOW, null, [])) assert.ok(!/serious|cases|deaths/i.test(label), label);
});
