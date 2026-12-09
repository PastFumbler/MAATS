// Tests of the governments' travel advice reckoning: the checking of what
// arrives (hostile input too), the panel's sorting and filtering (each
// government on its own scale, never a mix of two), its words, the setting
// `advisory_view`, and the alert banner's shape. Run with "npm test". Every
// country's advice here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ADVISORIES_TIP, ADVISORIES_WORDS, alertKey, asBannerAlert, changedWords, cleanAdvisories, cleanAdvisoryAlerts,
  cleanAdvisoryView, cleanRow, dayWords, isAdvisoryId, LOADING_WORDS, minWords, NO_ADVISORIES, partWords, passes,
  ROWS_AT_MOST, sameAdvisoryView, stateWords, summaryWords, topCounts, viewRows,
} from "./advisorylogic";
import type { AdvisoryGovInfo, AdvisoryRow, SourceStatus } from "./protocol";

/** Tuesday 1 December 2026, 12:00 UTC. */
const DEC_1 = Date.UTC(2026, 11, 1, 12) / 1000;
const DAY = 86400;

const GOVS: AdvisoryGovInfo[] = [
  { id: "us", name: "US", source: "Test US advice", answered: DEC_1,
    levels: ["Normal care", "More care", "Think again", "Do not go"] },
  { id: "ca", name: "Canada", source: "Test Canada advice", answered: DEC_1,
    levels: ["Usual care", "High caution", "Avoid needless trips", "Avoid every trip"] },
];

/** A made-up column of one government. */
const column = (level: 1 | 2 | 3 | 4, words: string, daysAgo: number) =>
  ({ level, words, changed: DEC_1 - daysAgo * DAY, regional: false, note: null, parts: [], page: true });

const ROWS: AdvisoryRow[] = [
  { key: "AA", name: "Alphaland", advice: { us: column(1, "Normal care", 30), ca: column(2, "High caution", 2) } },
  { key: "BB", name: "Betaland", advice: { us: column(4, "Do not go", 5), ca: column(3, "Avoid needless trips", 50) } },
  { key: "CC", name: "Gammaland", advice: { us: column(2, "More care", 1) } },
  { key: "DD", name: "Deltaland", advice: { ca: column(4, "Avoid every trip", 9) } },
];

const names = (rows: AdvisoryRow[]): string[] => rows.map((row) => row.name);

test("what arrives is checked: hostile and broken parts are left out, words are kept as words", () => {
  const raw = {
    rev: 7,
    govs: [...GOVS, { id: "xx", name: "Nowhere", levels: ["a", "b", "c", "d"] }, { id: "us", levels: ["too few"] }],
    rows: [
      { key: "AA", name: "Alphaland", advice: { us: { level: 2, words: "<b>More care</b>", changed: DEC_1, page: true } } },
      { key: "AA", name: "Alphaland again", advice: { us: { level: 1, words: "Normal care" } } },   // a second AA: left out
      { key: "aa", name: "Lower case", advice: { us: { level: 1, words: "Normal care" } } },
      { key: "BB", name: "Betaland", advice: { us: { level: 9, words: "Off the scale" } } },         // no column left
      { key: "CC", name: "Gammaland", advice: { ca: { level: 3, words: "Avoid needless trips", changed: "yesterday" } } },
      { key: "DD", name: "", advice: { us: { level: 1, words: "Normal care" } } },
      { key: "EE", name: "Epsilonland", advice: { uk: { level: 4, words: "Not ours" } } },
      "not a row", null, 42,
    ],
    alerts: "not a list",
  };
  const brief = cleanAdvisories(raw);
  assert.equal(brief.rev, 7);
  assert.deepEqual(brief.govs.map((gov) => gov.id), ["us", "ca"]);
  assert.deepEqual(brief.rows.map((row) => row.key), ["AA", "CC"]);
  // Words stay words: the panel writes them as plain text.
  assert.equal(brief.rows[0]!.advice.us!.words, "<b>More care</b>");
  assert.equal(brief.rows[1]!.advice.ca!.changed, null);
  assert.deepEqual(brief.alerts, []);
  assert.deepEqual(cleanAdvisories(null), NO_ADVISORIES);
  assert.deepEqual(cleanAdvisories("rows"), NO_ADVISORIES);
  assert.equal(cleanRow({ key: "ZZ", name: "x".repeat(500), advice: { us: { level: 1, words: "w" } } })!.name.length, 80);
  // Never more rows than a real answer could hold.
  const many = Array.from({ length: ROWS_AT_MOST + 50 }, (_, i) => ({
    key: `${String.fromCharCode(65 + Math.floor(i / 26) % 26)}${String.fromCharCode(65 + i % 26)}`,
    name: `Land ${i}`, advice: { us: { level: 1, words: "Normal care" } },
  }));
  assert.ok(cleanAdvisories({ rows: many }).rows.length <= ROWS_AT_MOST);
});

test("a row keeps each government's own column, and nothing that adds the two", () => {
  const row = cleanRow({
    key: "BB", name: "Betaland", score: 7, combined: 3.5,
    advice: { us: { level: 4, words: "Do not go", tension: 9 }, ca: { level: 3, words: "Avoid needless trips" } },
  })!;
  assert.deepEqual(Object.keys(row).sort(), ["advice", "key", "name"]);
  assert.deepEqual(Object.keys(row.advice).sort(), ["ca", "us"]);
  assert.equal(row.advice.us!.level, 4);
  assert.equal(row.advice.ca!.level, 3);
  assert.equal("tension" in row.advice.us!, false);
});

test("the alerts are checked: an id of the travel advice, a known government, a country key", () => {
  const good = ["a:us:BB:1796126400", "us", "BB", "Betaland: US travel advice is now Do not go", "Test US advice",
    DEC_1, DEC_1 + 60];
  const alerts = cleanAdvisoryAlerts([
    good,
    ["n:press:1", "us", "BB", "News, not advice", "", DEC_1, DEC_1],
    ["a:us:BB:1", "uk", "BB", "Not a known government", "", DEC_1, DEC_1],
    ["a:us:bb:1", "us", "bb", "Lower case key", "", DEC_1, DEC_1],
    ["a:us:BB:2", "us", "BB", "", "", DEC_1, DEC_1],
    ["a:us:BB:3", "us", "BB", "No date", "", "today", DEC_1],
    "not an alert",
  ]);
  assert.equal(alerts.length, 1);
  assert.ok(isAdvisoryId("a:ca:DD:1796126400"));
  assert.ok(!isAdvisoryId("h:gdacs:1") && !isAdvisoryId("n:a:1") && !isAdvisoryId(undefined));
  assert.equal(alertKey("a:us:BB:1796126400"), "BB");
  assert.equal(alertKey("n:press:1"), null);
  // The banner takes it as grave, placed nowhere on the map, never a sinking.
  assert.deepEqual(asBannerAlert(alerts[0]!),
    ["a:us:BB:1796126400", 3, "alert", good[3], "Test US advice", DEC_1, DEC_1 + 60, false, null, null]);
});

test("sorting goes by name, by date, or by ONE government's level; never by a mix of two", () => {
  assert.deepEqual(names(viewRows(ROWS, {})), ["Alphaland", "Betaland", "Deltaland", "Gammaland"]);
  assert.deepEqual(names(viewRows(ROWS, { sort: "changed" })), ["Gammaland", "Alphaland", "Betaland", "Deltaland"]);
  // The US's own levels: Deltaland, about which the US says nothing here, last.
  assert.deepEqual(names(viewRows(ROWS, { sort: "us" })), ["Betaland", "Gammaland", "Alphaland", "Deltaland"]);
  // Canada's own levels: Gammaland, about which Canada says nothing here, last.
  assert.deepEqual(names(viewRows(ROWS, { sort: "ca" })), ["Deltaland", "Betaland", "Alphaland", "Gammaland"]);
  // The rows handed in are not reordered.
  assert.deepEqual(names(ROWS), ["Alphaland", "Betaland", "Gammaland", "Deltaland"]);
});

test("each filter judges its own government's column only", () => {
  assert.deepEqual(names(viewRows(ROWS, { min: { us: 4 } })), ["Betaland"]);
  assert.deepEqual(names(viewRows(ROWS, { min: { ca: 4 } })), ["Deltaland"]);
  assert.deepEqual(names(viewRows(ROWS, { min: { ca: 2 } })), ["Alphaland", "Betaland", "Deltaland"]);
  // Both filters: a row must pass each on its own scale.
  assert.deepEqual(names(viewRows(ROWS, { min: { us: 3, ca: 3 } })), ["Betaland"]);
  assert.equal(passes(ROWS[3]!, { min: { us: 2 } }), false);
  // The find box: a name's letters, or the country's two letters.
  assert.deepEqual(names(viewRows(ROWS, {}, "  GAMMA ")), ["Gammaland"]);
  assert.deepEqual(names(viewRows(ROWS, {}, "dd")), ["Deltaland"]);
  assert.deepEqual(names(viewRows(ROWS, { min: { us: 4 } }, "alpha")), []);
});

test("the head line counts each government's top level on its own", () => {
  assert.deepEqual(topCounts(ROWS), { us: 1, ca: 1 });
  assert.equal(summaryWords(ROWS, GOVS, 4), "4 countries · US: 1 at Level 4 · Canada: 1 at Avoid every trip");
  assert.equal(summaryWords(ROWS, GOVS, 2), "2 of 4 countries · US: 1 at Level 4 · Canada: 1 at Avoid every trip");
  // No word of a sum, a score or a military alert state.
  for (const words of [summaryWords(ROWS, GOVS, 4), ADVISORIES_TIP, ADVISORIES_WORDS]) {
    assert.doesNotMatch(words.replace("not military alert states", ""), /score|combined|average|tension|defcon|military/i);
  }
  assert.match(ADVISORIES_WORDS, /not military alert states/);
});

test("the words of the filters, the dates and the parts", () => {
  assert.equal(minWords(GOVS, "us", 1), "Any");
  assert.equal(minWords(GOVS, "us", 3), "Level 3+");
  assert.equal(minWords(GOVS, "ca", 3), "Avoid needless trips or higher");
  assert.equal(minWords(GOVS, "ca", 4), "Avoid every trip");
  assert.equal(minWords([], "ca", 2), "level 2 or higher");
  assert.equal(dayWords(DEC_1), "1 Dec 2026");
  assert.equal(dayWords(null), "date not given");
  assert.equal(changedWords(column(2, "More care", 0)), "Updated 1 Dec 2026");
  assert.equal(changedWords({ ...column(2, "More care", 0), changed: null }), "Date not given");
  assert.equal(partWords(["The coast", 4, "Do not go"]), "The coast: Do not go");
});

test("the setting advisory_view is checked: only known sorts, levels 2 to 4 of known governments", () => {
  assert.deepEqual(cleanAdvisoryView({ sort: "us", min: { us: 3, ca: 1, uk: 4 } }), { sort: "us", min: { us: 3 } });
  assert.deepEqual(cleanAdvisoryView({ sort: "tension", min: { us: 7 } }), {});
  assert.deepEqual(cleanAdvisoryView([1, 2]), {});
  assert.deepEqual(cleanAdvisoryView(null), {});
});

test("two views are the same by what they show, not by the order of their keys", () => {
  assert.ok(sameAdvisoryView({ sort: "us", min: { us: 3, ca: 4 } }, { min: { ca: 4, us: 3 }, sort: "us" }));
  assert.ok(sameAdvisoryView({}, { sort: "name" }));
  assert.ok(sameAdvisoryView({ min: {} }, {}));
  assert.ok(!sameAdvisoryView({ sort: "ca" }, { sort: "us" }));
  assert.ok(!sameAdvisoryView({ min: { us: 3 } }, { min: { ca: 3 } }));
});

test("what Settings says about the layer", () => {
  const source = (state: SourceStatus["state"]): SourceStatus => ({
    id: "fake-us-advice", label: "Test", kind: "advisories", state, detail: "", count: 0, age: null,
    credit: "", link: "", credit_detail: "",
  });
  assert.equal(stateWords(false, NO_ADVISORIES, []), "Off. Press V to show the panel.");
  assert.equal(stateWords(true, NO_ADVISORIES, [source("connecting")]), LOADING_WORDS);
  assert.match(stateWords(true, NO_ADVISORIES, [source("error")]), /could be read/);
  assert.equal(stateWords(true, { ...NO_ADVISORIES, govs: GOVS, rows: ROWS }, [source("live")]),
    "4 countries from Test US advice and Test Canada advice.");
});
