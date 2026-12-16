// Tests of a country's card (docs/ARCHITECTURE.md, "Countries", "The card"):
// the checking of what arrives (hostile input too), the flag's address, the
// words of each state of the description, the credit the licence asks for,
// the counts, the news rows and "More". Run with "npm test". Every country,
// word and figure here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALSO_SHORT, cardAdvice, cardOutbreaks, cutWords, headWords, LOADING_OUTBREAKS_WORDS, NO_OUTBREAK_SOURCE_WORDS,
  NO_OUTBREAKS_PLACE_WORDS, NO_OUTBREAKS_WORDS, OUTBREAKS_OFF_WORDS, PARTS_SHORT, partsWords,
  aboutWords, cleanCountryCard, creditWords, dayWords, FETCHING_REFRESH_MS, flagAddress, moreWords, NEWS_AT_MOST,
  NEWS_FIRST, newsRowFacts, newsShown, newsWords, paragraphsOf, planesWords, REFRESH_MS, refreshAfter, shipsWords,
} from "./countrycardlogic";
import { TEST_DATA_WORDS } from "./creditlogic";
import type { AdvisoriesBrief, CountryCard, Hazard, OutbreakNotice, SourceStatus } from "./protocol";

const NOW = 1_800_000_000;

function newsRow(n: number, why: "in" | "names" = "names", age = n * 60): unknown[] {
  return [`n:fake-press:${n.toString(16).padStart(12, "0")}`, `Made-up headline ${n} about Testland`,
    "Example Shipping Daily", NOW - age, 61.5, 25.25, why];
}

function raw(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: "FI", cc: "FI", name: "Testland", label: [25, 62], flag: "fi", lists: "fake",
    about: {
      state: "kept", refreshing: false, old: false, title: "Testland (test)", short: "Made-up country of the test data",
      description: "Testland is made up.\n\nA second paragraph.", shortened: true,
      facts: [["Capital", "Testville"], ["Population", "1,234,567 (2026 estimate)"], ["Currency", "Test crown (TST)"],
        ["Official languages", "Testish, Sampleese"]],
      fetched: "2026-11-30", revision: 42, link: "wikipedia",
    },
    counts: { ships: { on: true, count: 3, held: 120 }, planes: { on: true, count: 1, held: 40 } },
    news: { on: true, count: 2, rows: [newsRow(1, "in"), newsRow(2)] },
    ...over,
  };
}

const card = (over: Record<string, unknown> = {}): CountryCard => cleanCountryCard(raw(over))!;

test("a card is checked: its key and name, the rest made safe", () => {
  const one = card();
  assert.equal(one.key, "FI");
  assert.equal(one.flag, "fi");
  assert.equal(one.about.state, "kept");
  assert.deepEqual(one.about.facts[1], ["Population", "1,234,567 (2026 estimate)"]);
  assert.equal(one.about.description, "Testland is made up.\n\nA second paragraph.");
  assert.equal(one.about.link, "wikipedia");
  assert.equal(one.news.rows.length, 2);
  for (const wrong of [null, 3, "x", [], { ...raw(), key: "fi" }, { ...raw(), key: "A3:<b>" }, { ...raw(), key: "FIN" },
    { ...raw(), name: " " }, { ...raw(), name: 7 }]) {
    assert.equal(cleanCountryCard(wrong), null, JSON.stringify(wrong));
  }
  assert.equal(card({ key: "A3:SOL", cc: null }).key, "A3:SOL");
  assert.equal(card({ cc: "fi" }).cc, null);
  assert.equal(card({ lists: "elsewhere" }).lists, "none");
});

test("a flag is two small letters or nothing: never a path, never an address", () => {
  for (const wrong of ["../x", "FI", "f", "fin", "https://example.org/fi.svg", "fi.svg", 1, null]) {
    assert.equal(card({ flag: wrong }).flag, null, String(wrong));
  }
  assert.equal(flagAddress("fi"), "/assets/flags/fi.svg");
  assert.equal(flagAddress(null), null);
  assert.equal(flagAddress("../../x"), null);
});

test("hostile words come through as plain words, cut to their length", () => {
  const one = card({
    name: "Test\u202eland\u0007",
    about: {
      state: "kept", title: "T".repeat(500), short: "<b>short</b>", description: `${"word ".repeat(400)}\n\n<script>alert(1)</script>`,
      facts: [["Capital", "<img src=x onerror=alert(1)>"], ["bad"], [1, 2], ["", "x"], ...Array(20).fill(["L", "V"])],
      link: "javascript:alert(1)", fetched: "yesterday",
    },
  });
  assert.equal(one.name, "Test land");
  assert.ok(one.about.title!.length <= 120 && one.about.title!.endsWith("…"));
  assert.equal(one.about.short, "<b>short</b>");                    // words, shown with textContent
  assert.ok(one.about.description!.length <= 1200);
  assert.deepEqual(one.about.facts[0], ["Capital", "<img src=x onerror=alert(1)>"]);
  assert.ok(one.about.facts.length <= 8);
  assert.equal(one.about.link, null);
  assert.equal(one.about.fetched, null);
});

test("each state keeps only what belongs to it", () => {
  assert.deepEqual(card({ about: { state: "fetching", title: "x", description: "y", facts: [["a", "b"]] } }).about, {
    state: "fetching", why: null, old: false, refreshing: false, title: null, short: null, description: null,
    shortened: false, facts: [], fetched: null, link: null, made_up: false,
  });
  const failed = card({ about: { state: "failed", why: "Wikipedia could not be reached (no internet?)." } }).about;
  assert.equal(failed.why, "Wikipedia could not be reached (no internet?).");
  assert.equal(card({ about: { state: "nonsense" } }).about.state, "failed");
  assert.equal(card({ about: null }).about.state, "failed");
});

test("the words of each state of the description", () => {
  assert.equal(aboutWords(card().about), null);
  assert.match(aboutWords(card({ about: { state: "fetching" } }).about)!, /^Reading this country's article on Wikipedia/);
  assert.equal(aboutWords(card({ about: { state: "failed", why: "Wikipedia could not be reached (no internet?)." } }).about),
    "No description yet: Wikipedia could not be reached (no internet?). It is read once, then kept on this PC.");
  assert.equal(aboutWords(card({ about: { state: "none" } }).about), "Wikipedia has no article for this place.");
  assert.equal(aboutWords(card({ about: { state: "off" } }).about), "No descriptions with this data source.");
  assert.match(aboutWords(card({ about: { ...(raw().about as object), old: true, refreshing: true } }).about)!, /read again/);
  assert.match(aboutWords(card({ about: { ...(raw().about as object), old: true } }).about)!, /over 30 days old/);
});

test("the credit names the article, its authors, the licence and the change", () => {
  assert.equal(creditWords(card().about),
    'From the Wikipedia article "Testland (test)" by its contributors, read 30 November 2026 '
    + "(shortened, footnotes left out). Licence: CC BY-SA 4.0.");
  assert.equal(creditWords(card({ about: { state: "fetching" } }).about), null);
  assert.equal(creditWords(card({ about: { state: "none" } }).about), null);
  assert.equal(card().about.made_up, false);
  assert.equal(dayWords("2026-01-02"), "2 January 2026");
});

test("made-up words are credited as test data, never to Wikipedia, with no article to open", () => {
  const made = card({ about: { ...(raw().about as object), made_up: true, link: "wikipedia" } }).about;
  assert.equal(made.made_up, true);
  assert.equal(made.link, null);
  assert.equal(creditWords(made), TEST_DATA_WORDS);
  assert.equal(card({ about: { state: "failed", made_up: true } }).about.made_up, false);
  assert.equal(dayWords("not a day"), "not a day");
});

test("the description's paragraphs", () => {
  assert.deepEqual(paragraphsOf("One.\n\nTwo."), ["One.", "Two."]);
  assert.deepEqual(paragraphsOf(null), []);
  // Spaces and odd line breaks inside a paragraph are made plain.
  assert.equal(card({ about: { state: "kept", title: "T", description: "One\nline.\n \n\nTwo   words." } }).about.description,
    "One line.\n\nTwo words.");
});

test("the counts: ships of its flag, planes of its register; why nothing is counted", () => {
  assert.equal(shipsWords(card()), "Ships: 3 of the 120 ships held fly its flag.");
  assert.equal(planesWords(card()), "Planes: 1 of the 40 planes held are registered here.");
  const off = card({ counts: { ships: { on: false, count: 9, held: 9 }, planes: { on: false } } });
  assert.equal(shipsWords(off), "Ships: the Ships layer is off.");
  assert.equal(planesWords(off), "Planes: the Planes layer is off.");
  assert.deepEqual(off.counts.ships, { on: false, count: 0, held: 0 });
  const none = card({ key: "A3:SOL", cc: null });
  assert.equal(shipsWords(none), "Ships: no flag of its own to count.");
  assert.equal(planesWords(none), "Planes: no register of its own to count.");
  // A count is never more than those held, nor below nought.
  assert.deepEqual(card({ counts: { ships: { on: true, count: 50, held: 2 }, planes: { on: true, count: -1, held: "x" } } })
    .counts, { ships: { on: true, count: 2, held: 2 }, planes: { on: true, count: 0, held: 0 } });
  assert.equal(shipsWords(card({ counts: { ships: { on: true, count: 1, held: 1 }, planes: { on: true } } })),
    "Ships: 1 of the 1 ship held fly its flag.");
});

test("the news: newest first, checked rows, a few then More", () => {
  const rows = Array.from({ length: 40 }, (_, n) => newsRow(n + 1, "names", (40 - n) * 60));
  const one = card({ news: { on: true, count: 57, rows: [...rows, ["n:bad", "x"], newsRow(3), [...newsRow(99).slice(0, 4), 95, 0, "in"],
    [...newsRow(98).slice(0, 6), "near"]] } });
  assert.equal(one.news.rows.length, NEWS_AT_MOST);
  assert.equal(one.news.count, 57);
  const times = one.news.rows.map((row) => row[3]);
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.equal(new Set(one.news.rows.map((row) => row[0])).size, NEWS_AT_MOST);
  assert.equal(newsShown(one.news.rows, false).length, NEWS_FIRST);
  assert.equal(newsShown(one.news.rows, true).length, NEWS_AT_MOST);
  assert.equal(moreWords(one.news), `More (${NEWS_AT_MOST - NEWS_FIRST})`);
  assert.equal(moreWords(card().news), null);
  assert.equal(newsWords(one.news), "57 news items held name this country or lie in it, newest first.");
  assert.equal(newsWords(card({ news: { on: true, count: 0, rows: [] } }).news), "No news held names this country or lies in it.");
  assert.equal(newsWords(card({ news: { on: true, count: 1, rows: [newsRow(1)] } }).news),
    "1 news item held names this country or lies in it.");
  const off = card({ news: { on: false, count: 4, rows: [newsRow(1)] } });
  assert.deepEqual(off.news, { on: false, count: 0, rows: [] });
  assert.match(newsWords(off.news), /^Turn on the News layer/);
  const first = card().news.rows[0]!;
  assert.equal(newsRowFacts(first, "1 min ago"), "Example Shipping Daily · 1 min ago · in it");
  assert.equal(newsRowFacts(card().news.rows[1]!, "2 min ago"), "Example Shipping Daily · 2 min ago · names it");
});

test("an open card is asked again soon only while its article is being read", () => {
  assert.equal(refreshAfter(card()), REFRESH_MS);
  assert.equal(refreshAfter(card({ about: { state: "fetching" } })), FETCHING_REFRESH_MS);
  assert.equal(refreshAfter(card({ about: { ...(raw().about as object), old: true, refreshing: true } })), FETCHING_REFRESH_MS);
  assert.equal(refreshAfter(null), REFRESH_MS);
});

// ------------------------------------------------------------- travel advice (round AD4)

const GOV_INFO: AdvisoriesBrief["govs"] = [
  { id: "us", name: "US", source: "Test US", answered: NOW, levels: ["Normal care", "More care", "Think again", "Do not go"] },
  { id: "ca", name: "Canada", source: "Test Canada", answered: NOW, levels: ["Usual care", "High caution", "Avoid needless trips",
    "Avoid every trip"] },
  { id: "uk", name: "UK", source: "Test UK", answered: NOW, levels: ["No advice", "Parts", "Essential only", "No travel"] },
];
const adviceColumn = (level: 1 | 2 | 3 | 4, words: string, parts: [string, 1 | 2 | 3 | 4, string][] = []) =>
  ({ level, words, changed: Date.UTC(2026, 11, 1, 12) / 1000, regional: false, note: null, parts, whole: level, part: null,
    page: true });
const NOTES: AdvisoriesBrief["notices"] = { reachNm: 200, days: 30, outlines: "ready", sources: [["easa", "EASA", "live"]],
  areas: [], madeUp: true, fault: false };
const BRIEF: AdvisoriesBrief = {
  rev: 3, govs: GOV_INFO, alerts: [], notices: NOTES,
  rows: [
    { key: "AA", name: "Alphaland", advice: { us: adviceColumn(3, "Level 3: Think again", [["The north", 4, "Level 4: Do not go"],
      ["Alphaland", 3, "Level 3: Think again"]]), ca: adviceColumn(2, "High caution"), uk: adviceColumn(1, "No advice") },
    notices: { easa: { count: 2, names: [], page: true } } },
    { key: "BB", name: "Betaland", advice: { ca: adviceColumn(4, "Avoid every trip") } },
  ],
};
const SOURCES = (state: "live" | "connecting" | "error"): SourceStatus[] => [{ id: "fake-us-advice", label: "x", kind: "advisories", state,
  detail: "", count: 0, age: null, credit: "", link: "", credit_detail: "" }];

test("the card's Travel advice: off, loading, none, none under its own name, still being read", () => {
  const off = cardAdvice(false, BRIEF, SOURCES("live"), "AA");
  assert.equal(off.state, "off");
  assert.equal(off.words, "Travel advice is off.");
  assert.deepEqual(off.lines, []);
  assert.equal(off.show, false);
  const empty: AdvisoriesBrief = { rev: 0, govs: [], rows: [], alerts: [], notices: null };
  assert.equal(cardAdvice(true, empty, SOURCES("connecting"), "AA").words, "Reading the governments' travel advice…");
  // Nothing read at all (every government failed, or nothing came yet): never "none published".
  const failed = cardAdvice(true, empty, SOURCES("error"), "AA");
  assert.equal(failed.state, "none");
  assert.notEqual(failed.words, "No travel advice published for this country.");
  assert.match(failed.words, /^No government's travel advice could be read\./);
  assert.equal(cardAdvice(true, empty, SOURCES("live"), "AA").words, "No travel advice yet.");
  const none = cardAdvice(true, BRIEF, SOURCES("live"), "CC");
  assert.deepEqual([none.state, none.words, none.show], ["none", "No travel advice published for this country.", false]);
  assert.equal(cardAdvice(true, BRIEF, SOURCES("live"), "A3:SOL").words,
    "Governments publish no travel advice under this place's own name.");
  const reading = { ...BRIEF, govs: GOV_INFO.map((gov) => (gov.id === "uk" ? { ...gov, reading: [40, 226] as [number, number] } : gov)) };
  assert.equal(cardAdvice(true, reading, SOURCES("live"), "CC").words,
    "No travel advice for this country yet: the UK's pages are still being read (40 of 226 so far).");
  // A row without the UK's column while its pages are still being read: a quiet line, no date, no page.
  const shown = cardAdvice(true, reading, SOURCES("live"), "BB");
  assert.deepEqual(shown.lines.map((line) => [line.gov, line.words, line.date, line.page, line.reading]), [
    ["ca", "Avoid every trip", "Updated 1 Dec 2026", true, false],
    ["uk", "Not read yet: its pages are still being read (40 of 226 so far)", null, false, true]]);
});

test("the card's Travel advice: each government's own line in the panel's order, its parts, the notices", () => {
  const made = cardAdvice(true, BRIEF, SOURCES("live"), "AA");
  assert.equal(made.state, "shown");
  assert.equal(made.words, "");
  assert.equal(made.show, true);
  assert.deepEqual(made.lines.map((line) => [line.gov, line.name, line.words, line.date, line.page]), [
    ["us", "US", "Level 3: Think again", "Updated 1 Dec 2026", true], ["ca", "Canada", "High caution", "Updated 1 Dec 2026", true],
    ["uk", "UK", "No advice", "Updated 1 Dec 2026", true]]);
  assert.equal(made.lines[0]!.parts, "Parts: The north: Level 4: Do not go; Alphaland: Level 3: Think again");
  assert.equal(made.lines[0]!.partsShort, null);
  assert.equal(made.lines[1]!.parts, "");
  assert.deepEqual(made.notices.map((line) => line.words), ["EASA: 2 conflict-zone bulletins for airlines"]);
  assert.equal(made.noticesShown, true);
  assert.equal(made.noticesWords, null);
  // A row with no notices while they are counted; the counts stopped after a fault; an engine without them.
  assert.equal(cardAdvice(true, BRIEF, SOURCES("live"), "BB").noticesWords, "No airspace or sea notices counted for this country.");
  const fault = cardAdvice(true, { ...BRIEF, notices: { ...NOTES!, fault: true } }, SOURCES("live"), "AA");
  assert.deepEqual(fault.notices, []);
  assert.match(fault.noticesWords!, /^The counts for ships and planes stopped after a fault\./);
  assert.equal(cardAdvice(true, { ...BRIEF, notices: null }, SOURCES("live"), "AA").noticesShown, false);
});

test("a line whose highest entry is a part's: the whole country's own words first, with a note on the part", () => {
  // Like the fake Czechia: the US at Level 2 for the country and Level 3 for a made-up part.
  const czech = { ...adviceColumn(3, "Level 3: Think again", [["Made-up mountains", 3, "Level 3: Think again"],
    ["Czechia", 2, "Level 2: More care"]]), whole: 2 as const, part: 3 as const };
  assert.deepEqual(headWords("us", czech, GOV_INFO),
    { level: 2, words: "Level 2: More care (higher for part of the country: see Parts)" });
  assert.deepEqual(headWords("ca", { ...czech, words: "Avoid needless trips" }, GOV_INFO),
    { level: 2, words: "High caution (higher for part of the country: see Parts)" });
  // The UK's words already say "parts"; a column with no part, or no whole level, keeps its own words.
  assert.deepEqual(headWords("uk", { ...czech, words: "Essential only" }, GOV_INFO), { level: 3, words: "Essential only" });
  assert.deepEqual(headWords("us", adviceColumn(3, "Level 3: Think again"), GOV_INFO), { level: 3, words: "Level 3: Think again" });
  assert.deepEqual(headWords("us", { ...czech, whole: null, part: 4, level: 4, words: "Level 4: Do not go" }, GOV_INFO),
    { level: 4, words: "Level 4: Do not go (for part of the country)" });
  const brief = { ...BRIEF, rows: [{ key: "CZ", name: "Czechia", advice: { us: czech } }] };
  assert.equal(cardAdvice(true, brief, SOURCES("live"), "CZ").lines[0]!.words,
    "Level 2: More care (higher for part of the country: see Parts)");
});

test("a long list of parts is cut on a word with an ellipsis, and kept whole for More", () => {
  const parts = Array.from({ length: 8 }, (_, n) => [`A made-up district number ${n + 1}`, 3, "Level 3: Think again"] as
    [string, 3, string]);
  const words = partsWords(parts);
  assert.ok(words.full.startsWith("Parts: A made-up district number 1: Level 3: Think again; "));
  assert.ok(words.full.endsWith("A made-up district number 8: Level 3: Think again"));
  assert.ok(words.short !== null && words.short.length <= PARTS_SHORT + 1 && words.short.endsWith("…"), words.short ?? "");
  assert.ok(!/\s…$/.test(words.short!));
  assert.ok(words.full.startsWith(words.short!.slice(0, -1)));
  assert.deepEqual(partsWords([]), { full: "", short: null });
  assert.equal(cutWords("short", 140), null);
});

// ---------------------------------------------------------------- Disease outbreaks

const outbreak = (id: string, more: Partial<OutbreakNotice> = {}): OutbreakNotice => ({
  id, source_id: id.split(":")[1]!, agency: "cdc", agency_name: "CDC", level: 2, levels: 4,
  level_words: "Practice Enhanced Precautions", title: "Testpox in Alphaland", summary: "", time: NOW - 86400,
  scope: "country", where: "Alphaland", countries: ["AA"], named: [], named_more: 0, symbols: [], site: "hazards.example",
  credit: "Made-up outbreaks", credit_link: null, disease: "Testpox", disease_key: "n:testpox", named_keys: [], cite: null,
  ...more,
});
const outbreakSymbol = (id: string, notice: string, also: string[] = []): Hazard => ({
  id, kind: "outbreak", source_id: id.split(":")[1]!, title: "Testpox in Alphaland", severity: 1, lat: 0, lon: 0,
  time: NOW, until: null, place: "Alphaland", facts: [], site: null, credit: "", credit_link: null, area: null,
  track: null, alert: false, notice, level: 2, agency: "cdc", also,
});
const hazardSource = (id: string, state: SourceStatus["state"], enabled = true): SourceStatus => ({
  id, label: "x", kind: "hazards", state, detail: "", count: 0, age: null, credit: "", link: "", credit_detail: "", enabled,
});

test("the card's Disease outbreaks: off, no source, loading, none, a place that is not a country", () => {
  const live = [hazardSource("fake-outbreaks", "live"), hazardSource("fake-thp", "live")];
  const brief = { hazards: [], outbreaks: [] };
  assert.deepEqual(cardOutbreaks(false, brief, live, "AA"), { state: "off", words: OUTBREAKS_OFF_WORDS, lines: [], named: "" });
  // Only the earthquakes and the like on, or the outbreak sources switched off: none.
  assert.equal(cardOutbreaks(true, brief, [hazardSource("fake-usgs", "live")], "AA").words, NO_OUTBREAK_SOURCE_WORDS);
  assert.equal(cardOutbreaks(true, brief, [hazardSource("fake-outbreaks", "live", false)], "AA").state, "none");
  // Still being read (every outbreak source connecting, nothing yet): loading.
  const connecting = [hazardSource("fake-outbreaks", "connecting"), hazardSource("fake-thp", "connecting")];
  assert.deepEqual(cardOutbreaks(true, null, connecting, "AA"),
    { state: "loading", words: LOADING_OUTBREAKS_WORDS, lines: [], named: "" });
  assert.equal(LOADING_OUTBREAKS_WORDS, "Reading the disease outbreak notices…", "not the travel advice's words");
  assert.equal(cardOutbreaks(true, brief, live, "AA").words, NO_OUTBREAKS_WORDS);
  assert.equal(cardOutbreaks(true, brief, live, "AA").state, "empty");
  const held = { hazards: [], outbreaks: [outbreak("h:fake-outbreaks:testpox", { scope: "world", named_keys: ["AA"] })] };
  assert.equal(cardOutbreaks(true, held, live, "aa-north").words, NO_OUTBREAKS_PLACE_WORDS);
});

test("the card's Disease outbreaks: one line per outbreak, its agencies, and the lists that name the country", () => {
  const live = [hazardSource("fake-outbreaks", "live"), hazardSource("fake-thp", "error"), hazardSource("fake-who", "live")];
  const cdc = outbreak("h:fake-outbreaks:testpox", { symbols: ["h:fake-outbreaks:testpox.AA"] });
  const uk = outbreak("h:fake-thp:testpox", { agency: "uk-thp", agency_name: "TravelHealthPro (UK)", level: null, levels: 0,
    level_words: "", time: NOW - 2 * 86400, symbols: ["h:fake-outbreaks:testpox.AA"] });
  const world = outbreak("h:fake-who:2026-don903", { agency: "who", agency_name: "WHO", level: null, levels: 0, level_words: "",
    title: "Test Cough - Global", scope: "world", where: "Worldwide", countries: [], named_keys: ["AA", "BB"] });
  const brief = { hazards: [outbreakSymbol("h:fake-outbreaks:testpox.AA", cdc.id, [uk.id])], outbreaks: [cdc, uk, world] };
  const card = cardOutbreaks(true, brief, live, "AA");
  assert.equal(card.state, "shown");
  assert.equal(card.words, "");
  assert.equal(card.lines.length, 1);
  const [line] = card.lines;
  assert.equal(line!.symbol, "h:fake-outbreaks:testpox.AA");
  assert.equal(line!.notice, cdc.id);
  assert.equal(line!.disease, "Testpox");
  assert.equal(line!.agency, "CDC");
  assert.equal(line!.tone, 2);
  assert.match(line!.words, /^CDC, level 2: Practice Enhanced Precautions, /);
  assert.match(line!.also, /^Also reported by: TravelHealthPro \(UK\), /);
  assert.ok(!/level/.test(line!.also), "no level is made up for an agency that gives none");
  assert.equal(line!.alsoShort, null, "short enough to show whole");
  assert.equal(card.named, "Also named in: Test Cough - Global (WHO)");
  // A country only named in the worldwide list: no lines, the list named.
  const beta = cardOutbreaks(true, brief, live, "BB");
  assert.equal(beta.state, "shown");
  assert.deepEqual(beta.lines, []);
  assert.equal(beta.named, "Also named in: Test Cough - Global (WHO)");
  // A long "Also reported by" is cut for the short line.
  const many = Array.from({ length: 6 }, (_, n) => outbreak(`h:fake-thp:testpox-${n}`, { agency: "uk-thp",
    agency_name: `Made-up agency number ${n} with a long name`, level: null, levels: 0, level_words: "" }));
  const long = cardOutbreaks(true, { hazards: [outbreakSymbol("h:fake-outbreaks:testpox.AA", cdc.id, many.map((one) => one.id))],
    outbreaks: [cdc, ...many] }, live, "AA");
  assert.ok(long.lines[0]!.also.length > ALSO_SHORT);
  assert.ok(long.lines[0]!.alsoShort !== null && long.lines[0]!.alsoShort.length <= ALSO_SHORT + 1);
});

test("the card's Disease outbreaks: an agency's own notices behind its lead, and WHO's cited addresses", () => {
  const live = [hazardSource("fake-outbreaks", "live"), hazardSource("fake-who", "live")];
  const SPOT = "h:fake-outbreaks:grave.AA";
  const grave = outbreak("h:fake-outbreaks:grave", { level: 4, level_words: "Avoid All Travel", time: NOW - 9 * 86400,
    symbols: [SPOT] });
  const mild = outbreak("h:fake-outbreaks:mild", { symbols: [SPOT] });
  const cite = "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON1";
  const who = outbreak("h:fake-who:2026-don1", { agency: "who", agency_name: "WHO", level: null, levels: 0, level_words: "",
    symbols: [SPOT], cite });
  const world = outbreak("h:fake-who:2026-don3", { agency: "who", agency_name: "WHO", level: null, levels: 0, level_words: "",
    title: "Test Cough - Global", scope: "world", where: "Worldwide", countries: [], named_keys: ["AA"],
    cite: "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON3" });
  const card = cardOutbreaks(true, { hazards: [outbreakSymbol(SPOT, grave.id, [who.id])], outbreaks: [grave, mild, who, world] },
    live, "AA");
  assert.deepEqual(card.lines.map((line) => [line.notice, line.symbol, line.select]), [
    [grave.id, SPOT, SPOT], [mild.id, SPOT, mild.id],
  ]);
  assert.match(card.lines[0]!.words, /^CDC, level 4: Avoid All Travel, /);
  assert.match(card.lines[0]!.also, /^Also reported by: WHO, /);
  assert.equal(card.lines[0]!.cite, `Source: WHO, ${cite}`);
  assert.equal(card.lines[1]!.also, "", "never 'also reported by' its own agency");
  assert.equal(card.lines[1]!.cite, "");
  assert.equal(card.named, "Also named in: Test Cough - Global (WHO, "
    + "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON3)");
});
