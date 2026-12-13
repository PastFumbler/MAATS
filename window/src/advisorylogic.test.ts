// Tests of the governments' travel advice reckoning: the checking of what
// arrives (hostile input too), the panel's sorting and filtering (each
// government on its own scale, never a mix of two), its words, the setting
// `advisory_view`, and the alert banner's shape. Run with "npm test". Every
// country's advice here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  noColumnWords,
  ADVISORIES_TIP, ADVISORIES_WORDS, alertKey, asBannerAlert, changedWords, cleanAdvisories, cleanAdvisoryAlerts,
  cleanAdvisoryView, cleanNotes, cleanNotices, cleanRow, dayWords, isAdvisoryId, LOADING_WORDS, minWords,
  NO_ADVISORIES, noticeLines, NOTICES_LINE, notesWords, partWords, passes, ROWS_AT_MOST, sameAdvisoryView, stateWords, summaryWords,
  switchWords, topCounts, viewRows,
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
  ({ level, words, changed: DEC_1 - daysAgo * DAY, regional: false, note: null, parts: [], whole: level, part: null,
    page: true });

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
      { key: "EE", name: "Epsilonland", advice: { xx: { level: 4, words: "Not ours" } } },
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

test("each column's whole-country level and higher part are read, never guessed", () => {
  const read = (extra: Record<string, unknown>) =>
    cleanRow({ key: "AA", name: "Alphaland", advice: { us: { level: 3, words: "Think again", ...extra } } })!.advice.us!;
  assert.deepEqual([read({ whole: 2, part: 3 }).whole, read({ whole: 2, part: 3 }).part], [2, 3]);
  assert.deepEqual([read({ whole: null, part: 4 }).whole, read({ whole: null, part: 4 }).part], [null, 4]);
  assert.deepEqual([read({ whole: 3, part: null }).whole, read({ whole: 3, part: null }).part], [3, null]);
  // A part no higher than the whole country is no part to stripe.
  assert.deepEqual([read({ whole: 3, part: 2 }).whole, read({ whole: 3, part: 2 }).part], [3, null]);
  assert.deepEqual([read({ whole: 3, part: 3 }).whole, read({ whole: 3, part: 3 }).part], [3, null]);
  // Missing (an older engine) or bad: null and null, so nothing is coloured on a guess.
  for (const extra of [{}, { whole: 5, part: null }, { whole: "2", part: 3 }, { whole: 2, part: 9 }, { whole: true },
    { whole: 2 }, { part: 4 }, { whole: 2.5, part: null }]) {
    const column = read(extra);
    assert.deepEqual([column.whole, column.part], [null, null], JSON.stringify(extra));
  }
});

test("the alerts are checked: an id of the travel advice, a known government, a country key", () => {
  const good = ["a:us:BB:1796126400", "us", "BB", "Betaland: US travel advice is now Do not go", "Test US advice",
    DEC_1, DEC_1 + 60];
  const alerts = cleanAdvisoryAlerts([
    good,
    ["n:press:1", "us", "BB", "News, not advice", "", DEC_1, DEC_1],
    ["a:us:BB:1", "xx", "BB", "Not a known government", "", DEC_1, DEC_1],
    ["a:us:bb:1", "us", "bb", "Lower case key", "", DEC_1, DEC_1],
    ["a:us:BB:2", "us", "BB", "", "", DEC_1, DEC_1],
    ["a:us:BB:3", "us", "BB", "No date", "", "today", DEC_1],
    "not an alert",
  ]);
  assert.equal(alerts.length, 1);
  // The UK's, for a part or for the whole country: its id carries the piece's number after the time.
  const uk = ["a:uk:BB:17961264000", "uk", "BB",
    "North Testarea (Betaland): UK travel advice is now Advises against all travel", "Test UK advice", DEC_1, DEC_1 + 60];
  assert.deepEqual(cleanAdvisoryAlerts([uk]), [uk]);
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
  assert.deepEqual(topCounts(ROWS), { us: 1, ca: 1, uk: 0 });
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
  assert.deepEqual(cleanAdvisoryView({ sort: "us", min: { us: 3, ca: 1, xx: 4 } }), { sort: "us", min: { us: 3 } });
  // The UK's column is one more of its own: its sort, its least level, whole numbers 2 to 4 only.
  assert.deepEqual(cleanAdvisoryView({ sort: "uk", min: { uk: 4 } }), { sort: "uk", min: { uk: 4 } });
  assert.deepEqual(cleanAdvisoryView({ min: { uk: 2.5, ca: 3 } }), { min: { ca: 3 } });
  assert.deepEqual(cleanAdvisoryView({ min: { uk: "3" } }), {});
  assert.deepEqual(cleanAdvisoryView({ min: { uk: true } }), {});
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
  // The FAA's list of notices is no government's advice: it never decides these words.
  const faa = (state: SourceStatus["state"]): SourceStatus => ({ ...source(state), id: "faa-restrictions", notice: true });
  assert.match(stateWords(true, NO_ADVISORIES, [source("error"), faa("live")]), /No government's travel advice could be read/);
  assert.match(stateWords(true, NO_ADVISORIES, [source("error"), faa("connecting")]), /could be read/);
  assert.equal(stateWords(true, NO_ADVISORIES, [source("connecting"), faa("error")]), LOADING_WORDS);
});

test("what the left toolbar's Travel advice switch says while on: a count, loading, or nothing (never \"on\")", () => {
  const source = (state: SourceStatus["state"], kind: SourceStatus["kind"] = "advisories"): SourceStatus => ({
    id: "fake-us-advice", label: "Test", kind, state, detail: "", count: 0, age: null,
    credit: "", link: "", credit_detail: "",
  });
  assert.equal(switchWords(4, [source("live")]), "4");
  assert.equal(switchWords(212, [source("connecting")]), "212");
  assert.equal(switchWords(0, [source("connecting")]), "loading");
  assert.equal(switchWords(0, [source("error")]), "");
  assert.equal(switchWords(0, []), "");
  // Another kind of source on its first answer is not travel advice loading.
  assert.equal(switchWords(0, [source("connecting", "news")]), "");
  // Nor is the FAA's list of notices (no government's advice) on its first answer.
  assert.equal(switchWords(0, [{ ...source("connecting"), id: "faa-notices", notice: true }, source("live")]), "");
});

// ---------------------------------------------------------------- the UK's column

/** The UK's own four steps (made-up words in its shape). */
const UK_GOV: AdvisoryGovInfo = { id: "uk", name: "UK", source: "Test UK advice", answered: DEC_1,
  levels: ["No advice against going", "Advises against going to parts", "Advises against needless trips to the whole country",
    "Advises against every trip to the whole country"] };

const UK_ROWS: AdvisoryRow[] = [
  { key: "AA", name: "Alphaland", advice: { us: column(1, "Normal care", 30),
    uk: { ...column(2, "Advises against every trip to parts", 3), regional: true, whole: 1, part: 4,
      parts: [["The north", 4, "Advises against every trip"], ["The coast", 3, "Advises against needless trips"]] } } },
  { key: "BB", name: "Betaland", advice: { us: column(4, "Do not go", 5),
    uk: column(4, "Advises against every trip to the whole country", 8) } },
  { key: "CC", name: "Gammaland", advice: { uk: column(1, "No advice against going", 1) } },
  { key: "DD", name: "Deltaland", advice: { ca: column(4, "Avoid every trip", 9) } },
];

test("the UK's column is checked, kept, sorted and filtered on its own scale only", () => {
  const brief = cleanAdvisories({ rev: 3, govs: [...GOVS, UK_GOV], rows: UK_ROWS });
  assert.deepEqual(brief.govs.map((gov) => gov.id), ["us", "ca", "uk"]);
  const alpha = brief.rows.find((row) => row.key === "AA")!;
  assert.deepEqual(Object.keys(alpha.advice).sort(), ["uk", "us"]);
  assert.equal(alpha.advice.uk!.level, 2);
  assert.deepEqual(alpha.advice.uk!.parts.map(partWords), ["The north: Advises against every trip",
    "The coast: Advises against needless trips"]);
  // The UK's own steps: its top first, the country it says nothing about (Deltaland) last.
  assert.deepEqual(names(viewRows(UK_ROWS, { sort: "uk" })), ["Betaland", "Alphaland", "Gammaland", "Deltaland"]);
  // A part at the UK's "every trip" is not the country at it: only Betaland is at the UK's top.
  assert.deepEqual(names(viewRows(UK_ROWS, { min: { uk: 4 } })), ["Betaland"]);
  assert.deepEqual(names(viewRows(UK_ROWS, { min: { uk: 2 } })), ["Alphaland", "Betaland"]);
  // Two filters, each on its own government's column.
  assert.deepEqual(names(viewRows(UK_ROWS, { min: { uk: 2, us: 4 } })), ["Betaland"]);
  assert.deepEqual(topCounts(UK_ROWS), { us: 1, ca: 1, uk: 1 });
  assert.ok(sameAdvisoryView({ sort: "uk", min: { uk: 3 } }, { min: { uk: 3 }, sort: "uk" }));
  assert.ok(!sameAdvisoryView({ min: { uk: 3 } }, { min: { ca: 3 } }));
});

test("the UK's words: its filter, its count in the head line, and the sources named", () => {
  const govs = [...GOVS, UK_GOV];
  assert.equal(minWords(govs, "uk", 2), "Advises against going to parts or higher");
  assert.equal(minWords(govs, "uk", 4), "Advises against every trip to the whole country");
  assert.equal(summaryWords(UK_ROWS, govs, 4),
    "4 countries · US: 1 at Level 4 · Canada: 1 at Avoid every trip · UK: 1 against every trip to the whole country");
  // A government whose top is not "Advises ..." keeps the "at".
  assert.equal(summaryWords(UK_ROWS, [{ ...UK_GOV, levels: ["a", "b", "c", "Stay home"] }], 4),
    "4 countries · UK: 1 at Stay home");
  const live: SourceStatus = { id: "uk-fcdo", label: "Test", kind: "advisories", state: "live", detail: "", count: 0,
    age: null, credit: "", link: "", credit_detail: "" };
  assert.equal(stateWords(true, { ...NO_ADVISORIES, govs, rows: UK_ROWS }, [live]),
    "4 countries from Test US advice, Test Canada advice and Test UK advice.");
});

test("a government still reading its pages: a country not read yet says so, with how far it has got", () => {
  const reading = cleanAdvisories({
    rev: 3, rows: [], alerts: [],
    govs: [{ id: "uk", name: "UK", source: "FCDO", answered: 1, levels: ["a", "b", "c", "d"], reading: [70, 226] }],
  });
  assert.deepEqual(reading.govs[0]!.reading, [70, 226]);
  assert.equal(noColumnWords(reading.govs, "uk"), "Not read yet: its pages are still being read (70 of 226 so far)");
  assert.equal(noColumnWords(reading.govs, "us"), "No advice published for this country");
  // Done, or nonsense sent: plain "no advice".
  for (const sent of [null, [227, 226], [-1, 5], [1.5, 3], [1, 2, 3], "70/226"]) {
    const one = cleanAdvisories({ rev: 1, rows: [], alerts: [], govs: [{ id: "uk", name: "UK", source: "", answered: null,
      levels: ["a", "b", "c", "d"], reading: sent }] });
    assert.equal(one.govs[0]!.reading, null, JSON.stringify(sent));
    assert.equal(noColumnWords(one.govs, "uk"), "No advice published for this country");
  }
});

// ------------------------------------------------------------- for ships and planes (made-up notices)

const NOTES_RAW = {
  reach_nm: 200, days: 30, outlines: "ready", made_up: false,
  sources: [["easa", "EASA", "live"], ["faa", "FAA", "live"], ["nga", "NGA", "error"], ["ukmto", "UKMTO", "off"]],
  areas: [["Made-up Gulf", false, 1]],
};

test("a row's notices are checked; what cannot be read is left out, and a row without any has none", () => {
  const raw = {
    key: "BB", name: "Betaland", advice: { us: column(4, "Do not go", 5) },
    notices: {
      easa: { count: 2, names: ["Airspace of Betaland", 7, "<b>x</b>"], page: true },
      faa: { rules: ["SFAR 901", "DROP TABLE", "NOTAM A9001/26"], notices: 1, page: true },
      nga: { count: 3, page: false }, ukmto: { count: -1, page: true }, tension: { count: 9 },
    },
  };
  const row = cleanRow(raw)!;
  assert.deepEqual(row.notices, {
    easa: { count: 2, names: ["Airspace of Betaland", "<b>x</b>"], page: true },
    faa: { rules: ["SFAR 901", "NOTAM A9001/26"], notices: 1, page: true },
    nga: { count: 3, page: false },
  });
  // The governments' column is untouched: the notices are never a level.
  assert.equal(row.advice.us!.level, 4);
  assert.equal(cleanRow({ ...raw, notices: { easa: { count: 0 }, faa: { rules: [], notices: 0 } } })!.notices, undefined);
  assert.equal("notices" in cleanRow({ ...raw, notices: "lots" })!, false);
  assert.equal(cleanNotices(null), undefined);
  // Nothing about the notices moves the head line, the filters or the sort.
  const rows = [row, { ...row, key: "AA", name: "Alphaland", notices: undefined }];
  assert.deepEqual(topCounts(rows), { us: 2, ca: 0, uk: 0 });
  assert.deepEqual(names(viewRows(rows, { sort: "us" })), ["Alphaland", "Betaland"]);
});

test("the notes are checked, and an older engine without them is no trouble", () => {
  const notes = cleanNotes(NOTES_RAW)!;
  assert.deepEqual(notes, { reachNm: 200, days: 30, outlines: "ready", madeUp: false, fault: false,
    sources: [["easa", "EASA", "live"], ["faa", "FAA", "live"], ["nga", "NGA", "error"], ["ukmto", "UKMTO", "off"]],
    areas: [["Made-up Gulf", false, 1]] });
  assert.equal(cleanNotes({ ...NOTES_RAW, reach_nm: "far" }), null);
  assert.deepEqual(cleanNotes({ ...NOTES_RAW, sources: [["gdelt", "X", "live"], ["easa", "EASA", "angry"]] })!.sources, []);
  assert.equal(cleanAdvisories({ rev: 1, govs: [], rows: [], alerts: [] }).notices, null);
  assert.equal(cleanAdvisories({ rev: 1, govs: [], rows: [], alerts: [], notices: NOTES_RAW }).notices!.reachNm, 200);
});

test("the notices' words: counts of each source in its own terms, never added up", () => {
  const notes = cleanNotes(NOTES_RAW)!;
  const lines = noticeLines({
    easa: { count: 1, names: ["Airspace of Betaland"], page: true },
    faa: { rules: ["SFAR 901"], notices: 1, page: true },
    nga: { count: 3, page: false }, ukmto: { count: 2, page: true },
  }, notes);
  assert.deepEqual(lines.map((line) => [line.kind, line.words, line.page]), [
    ["easa", "EASA: 1 conflict-zone bulletin for airlines", true],
    ["faa", "FAA: US flight prohibition (SFAR 901) and 1 security notice", true],
    ["nga", "Navigational warnings (NGA): 3 within 200 NM", false],
    ["ukmto", "UKMTO: 2 reports in 30 days within 200 NM", true],
  ]);
  assert.match(lines[0]!.tip, /Airspace of Betaland\. Advice to airlines, not for flight planning\./);
  assert.match(lines[2]!.tip, /Not for navigation/);
  assert.deepEqual(noticeLines({ faa: { rules: [], notices: 2, page: true } }, notes).map((line) => line.words),
    ["FAA: 2 security notices for US operators"]);
  assert.deepEqual(noticeLines({ easa: { count: 3, names: [], page: true } }, null).map((line) => line.words),
    ["EASA: 3 conflict-zone bulletins for airlines"]);
  assert.deepEqual(noticeLines(undefined, notes), []);
  // The panel's one line above the rows, and what folds out under it: how far, the trouble, the FAA's areas.
  assert.equal(NOTICES_LINE, "For ships and planes: Counts of official notices, not a measure of danger.");
  const said = notesWords(notes);
  assert.match(said, /^EASA's conflict-zone bulletins/);
  assert.match(said, /EASA's conflict-zone bulletins and the FAA's prohibitions and notices for US operators name the country\./);
  assert.match(said, /NGA's navigational warnings in force and UKMTO's reports of the last 30 days are counted within 200 NM of the country's land\./);
  assert.match(said, /NGA: could not be read\. UKMTO: switched off in the News sources\./);
  assert.match(said, /areas that are no single country: Made-up Gulf\./);
  assert.match(notesWords({ ...notes, outlines: "none" }), /need the country outlines of the place lists/);
  assert.match(notesWords({ ...notes, madeUp: true }), /made up \(test data\)/);
  assert.equal(notesWords(null), "");
  // After a fault in the engine's counts: said first; the governments' advice is not affected.
  assert.equal(cleanNotes({ ...NOTES_RAW, fault: true })!.fault, true);
  assert.match(notesWords({ ...notes, sources: [], areas: [], fault: true }),
    /^The counts stopped after a fault in Planeteer - MAATS \(the governments' advice is not affected\)\./);
  for (const words of [said, ...lines.map((line) => `${line.words} ${line.tip}`)]) {
    assert.doesNotMatch(words, /score|combined|average|tension|level|defcon/i);
  }
});
