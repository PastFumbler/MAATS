// Tests of the disease outbreaks' reckoning: the checking of the notices that
// arrive (hostile input too), each agency's own levels and their colours, the
// two orders of the Outbreaks list (one agency's level never weighed against
// another's), and the words of the list and the card. Run with "npm test".
// Every notice here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  agencyLevelWords, alsoWords, cardTarget, chipText, chipWords, citeLine, cleanOutbreak, cleanOutbreaks, cleanOutbreakSort,
  dateWords, daysAgoWords, EXTRACT_WORDS, groupRows, isOutbreakId, levelWords, listSummary, memberRows, membersOf,
  OUTBREAK_NOTE, outbreakKindLine, outbreakLevelLine, outbreakRows, OUTBREAKS_AT_MOST, outbreaksFor, outbreakTone,
  postedWords, sameAgencyOf, scopeWords, sortOutbreaks,
} from "./outbreaklogic";
import type { Hazard, OutbreakNotice } from "./protocol";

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

test("the list: each notice once, at most 200 (of all the agencies)", () => {
  assert.equal(OUTBREAKS_AT_MOST, 200);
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

// ---------------------------------------------------------------- several agencies (round OB2)

/** A made-up report of an agency that gives no levels: TravelHealthPro's (the UK) or WHO's shape. */
function report(agency: "uk-thp" | "who", more: Record<string, unknown> = {}): OutbreakNotice {
  const source = agency === "who" ? "fake-who" : "fake-thp";
  const made = cleanOutbreak(raw({
    id: `h:${source}:testpox`, source_id: source, agency, agency_name: agency === "who" ? "WHO" : "TravelHealthPro (UK)",
    level: null, levels: 0, level_words: "", symbols: [`h:fake-outbreaks:testpox-testland.FI`], disease: "Testpox",
    disease_key: "n:testpox", named_keys: [], cite: null, ...more,
  }));
  assert.ok(made, "the made-up report is accepted");
  return made;
}

/** A symbol on the map, as cleanHazards gives it (only what the reckoning reads). */
const symbol = (id: string, notice: string, also: string[] = []): Hazard => ({
  id, kind: "outbreak", source_id: id.split(":")[1]!, title: "x", severity: 1, lat: 0, lon: 0, time: NOW, until: null,
  place: null, facts: [], site: null, credit: "", credit_link: null, area: null, track: null, alert: false, notice,
  level: null, agency: null, also,
});

test("an agency that gives no levels: no level, no words, never one made up", () => {
  const uk = report("uk-thp");
  assert.equal(uk.level, null);
  assert.equal(uk.levels, 0);
  assert.equal(uk.level_words, "");
  assert.equal(uk.disease, "Testpox");
  assert.equal(uk.disease_key, "n:testpox");
  // A level from an agency that gives none, or no level from one that does: refused.
  assert.equal(cleanOutbreak(raw({ agency: "uk-thp", agency_name: "TravelHealthPro (UK)", levels: 0, level: 2 })), null);
  assert.equal(cleanOutbreak(raw({ agency: "who", levels: 4, level: 2 })), null);
  assert.equal(cleanOutbreak(raw({ level: null })), null);
  // The cited address: WHO's site (or the made-up one) only, https only; anything else dropped.
  assert.equal(report("who", { cite: "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON1" }).cite,
    "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON1");
  assert.equal(report("who", { cite: "https://elsewhere.example/x" }).cite, null);
  assert.equal(report("who", { cite: "http://www.who.int/x" }).cite, null);
  assert.equal(report("who", { disease_key: "<b>x</b>" }).disease_key, null);
  assert.deepEqual(report("who", { named_keys: ["FI", "fi", 3, "XYZ"] }).named_keys, ["FI"]);
  // Grey, "Report", and its words.
  assert.equal(outbreakTone("uk-thp", null), 0);
  assert.equal(chipText(uk), "Report");
  assert.equal(chipText(notice()), "Level 2");
  assert.equal(levelWords(uk), "Gives no level");
  assert.equal(agencyLevelWords(uk), "TravelHealthPro (UK): report");
  assert.equal(chipWords(uk), "TravelHealthPro (UK) gives no level");
  assert.equal(outbreakLevelLine(uk), "Disease outbreak, TravelHealthPro (UK) report");
  assert.ok(OUTBREAK_NOTE.includes("each agency's") || OUTBREAK_NOTE.includes("Each agency's"));
});

test("the two orders with three agencies: never one agency's level against another's", () => {
  const list = [
    notice({ id: "h:fake-outbreaks:a", title: "A", level: 1, time: NOW - DAY }),
    notice({ id: "h:fake-outbreaks:b", title: "B", level: 4, time: NOW - 9 * DAY }),
    report("who", { id: "h:fake-who:c", title: "C", time: NOW - DAY }),
    report("uk-thp", { id: "h:fake-thp:d", title: "D", time: NOW - DAY }),
    report("uk-thp", { id: "h:fake-thp:e", title: "E", time: NOW }),
    report("who", { id: "h:fake-who:f", title: "F", time: NOW - 2 * DAY }),
  ];
  const titles = (sorted: OutbreakNotice[]): string => sorted.map((one) => one.title).join("");
  // Newest first; on the same day CDC, then the UK, then WHO.
  assert.equal(titles(sortOutbreaks(list, "newest")), "EADCFB");
  // By level: CDC's by its own levels, then the agencies that give none, agency by agency, newest first.
  assert.equal(titles(sortOutbreaks(list, "level")), "BAEDCF");
});

test("the list's rows: a report under the notice that leads its outbreak on the map", () => {
  const cdc = notice({ id: "h:fake-outbreaks:pox", title: "Pox", symbols: ["h:fake-outbreaks:pox.FI", "h:fake-outbreaks:pox.NO"],
    countries: ["FI", "NO"] });
  const uk = report("uk-thp", { id: "h:fake-thp:pox-no", symbols: ["h:fake-outbreaks:pox.NO"], countries: ["NO"] });
  const who = report("who", { id: "h:fake-who:pox", symbols: ["h:fake-outbreaks:pox.NO", "h:fake-who:pox.TW"],
    countries: ["NO", "TW"] });
  const world = report("who", { id: "h:fake-who:world", scope: "world", symbols: [], countries: [] });
  const alone = report("uk-thp", { id: "h:fake-thp:rash", symbols: ["h:fake-thp:rash.NL"], countries: ["NL"] });
  const hazards = [symbol("h:fake-outbreaks:pox.FI", cdc.id), symbol("h:fake-outbreaks:pox.NO", cdc.id, [uk.id, who.id]),
    symbol("h:fake-who:pox.TW", who.id), symbol("h:fake-thp:rash.NL", alone.id)];
  const rows = groupRows([world, who, uk, cdc, alone], hazards);
  assert.deepEqual(rows.map((row) => [row.notice.id, row.also.map((one) => one.id)]), [
    ["h:fake-who:world", []],
    ["h:fake-who:pox", []],                       // also on the map in Taiwan on its own: a row of its own
    ["h:fake-outbreaks:pox", ["h:fake-thp:pox-no"]],
    ["h:fake-thp:rash", []],
  ]);
  // Without the hazards, the lead is read from the symbol's id.
  assert.equal(groupRows([cdc, uk]).length, 1);
  assert.equal(listSummary([world, who, uk, cdc, alone], hazards), "4 outbreaks from 3 agencies, 3 on the map");
  assert.equal(listSummary([cdc], hazards), "1 notice, 1 on the map");
  // The members of a symbol, in the order the engine gave (agency order), and their words.
  const members = membersOf(hazards[1]!, [cdc, uk, who]);
  assert.deepEqual(members.map((one) => one.id), [uk.id, who.id]);
  assert.equal(alsoWords([]), "");
  assert.equal(alsoWords([{ ...uk, time: NOW - 2 * DAY }, { ...who, time: NOW - 12 * DAY }]),
    "Also reported by: TravelHealthPro (UK), 14 Dec 2026; WHO, 4 Dec 2026");
  assert.equal(alsoWords([notice({ time: NOW - 6 * DAY })]),
    "Also reported by: CDC, level 2: Practice Enhanced Precautions, 10 Dec 2026");
});

test("the card's rows for the other agencies, and WHO's cited address as words", () => {
  const cite = "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON1";
  const who = report("who", { cite, summary: "A made-up extract." });
  const uk = report("uk-thp", { summary: "" });
  assert.deepEqual(memberRows([uk, who], NOW), [
    ["TravelHealthPro (UK)", "Gives no level, 11 Dec 2026, 5 days ago"],
    ["WHO", "Gives no level, 11 Dec 2026, 5 days ago"], ["What WHO says", "A made-up extract."],
    ["Source", `WHO, ${cite}`], ["Use", EXTRACT_WORDS],
  ]);
  // A WHO-led card says the same of its own extract.
  const rows = outbreakRows(who, NOW, { place: "Finland" }, []);
  assert.deepEqual(rows[0], ["WHO", "Gives no level"]);
  assert.ok(rows.some(([label, value]) => label === "Source" && value === `WHO, ${cite}`));
  assert.ok(rows.some(([, value]) => value === EXTRACT_WORDS));
});

test("a country's outbreaks: each group once, and the notices that only name it", () => {
  const cdc = notice({ id: "h:fake-outbreaks:fever", title: "Fever in Greece", disease: "Fever", symbols: ["h:fake-outbreaks:fever.GR"],
    countries: ["GR"] });
  const uk = report("uk-thp", { id: "h:fake-thp:fever", symbols: ["h:fake-outbreaks:fever.GR"], countries: ["GR"] });
  const world = notice({ id: "h:fake-outbreaks:global", title: "Global Example", scope: "world", symbols: [], countries: [],
    named_keys: ["GR", "FI"], level: 1 });
  const other = report("who", { id: "h:fake-who:other", symbols: ["h:fake-who:other.FI"], countries: ["FI"] });
  const hazards = [symbol("h:fake-outbreaks:fever.GR", cdc.id, [uk.id]), symbol("h:fake-who:other.FI", other.id)];
  const greece = outbreaksFor("GR", [cdc, uk, world, other], hazards);
  assert.deepEqual(greece.groups.map((group) => [group.disease, group.symbol, group.lead.id, group.members.map((one) => one.id)]),
    [["Fever", "h:fake-outbreaks:fever.GR", cdc.id, [uk.id]]]);
  assert.deepEqual(greece.named.map((one) => one.id), [world.id]);
  const finland = outbreaksFor("FI", [cdc, uk, world, other], hazards);
  assert.deepEqual(finland.groups.map((group) => group.lead.id), [other.id]);
  assert.deepEqual(finland.named.map((one) => one.id), [world.id]);
  assert.deepEqual(outbreaksFor("NO", [cdc, uk, world, other], hazards), { groups: [], named: [] });
});

test("an agency's own notices behind its lead: rows and lines of their own, never 'Also reported by'", () => {
  // CDC's Level 4 leads the outbreak in Finland; its Level 3 and a newer Level 2 there stand behind it, as do a UK
  // report and two WHO reports (one of them of several countries).
  const SPOT = "h:fake-outbreaks:grave.FI";
  const grave = notice({ id: "h:fake-outbreaks:grave", title: "Grave", level: 4, level_words: "Avoid All Travel",
    time: NOW - 9 * DAY, symbols: [SPOT] });
  const middle = notice({ id: "h:fake-outbreaks:middle", title: "Middle", level: 3, level_words: "Reconsider Nonessential Travel",
    time: NOW - 9 * DAY, symbols: [SPOT] });
  const mild = notice({ id: "h:fake-outbreaks:mild", title: "Mild", level: 2, time: NOW - DAY, symbols: [SPOT] });
  const uk = report("uk-thp", { id: "h:fake-thp:pox", symbols: [SPOT] });
  const cite = "https://www.who.int/emergencies/disease-outbreak-news/item/2026-DON1";
  const who = report("who", { id: "h:fake-who:2026-don1", symbols: [SPOT], cite, time: NOW - DAY });
  const whoMany = report("who", { id: "h:fake-who:2026-don2", symbols: [SPOT, "h:fake-who:2026-don2.TW"], time: NOW - 3 * DAY,
    countries: ["FI", "TW"] });
  const all = [grave, middle, mild, uk, who, whoMany];
  const hazards = [symbol(SPOT, grave.id, [uk.id, who.id]), symbol("h:fake-who:2026-don2.TW", whoMany.id)];
  // The list: the UK and the first WHO report fold under CDC's Level 4; CDC's own two are rows of their own.
  const rows = groupRows(sortOutbreaks(all, "level"), hazards);
  assert.deepEqual(rows.map((row) => [row.notice.id, row.also.map((one) => one.id)]), [
    [grave.id, [uk.id, who.id]], [middle.id, []], [mild.id, []], [whoMany.id, []],
  ]);
  // The card's members: the other agencies only, the WHO report of several countries too; never CDC's own.
  assert.deepEqual(membersOf(hazards[0]!, all).map((one) => one.id), [uk.id, who.id, whoMany.id]);
  assert.deepEqual(sameAgencyOf(hazards[0]!, all).map((one) => one.id), [middle.id, mild.id]);
  assert.deepEqual(sameAgencyOf(null, all), []);
  // The country: CDC's Level 4 with its other agencies, then its Level 3 and Level 2 as lines of their own.
  const finland = outbreaksFor("FI", all, hazards);
  assert.deepEqual(finland.groups.map((group) => [group.lead.id, group.symbol, group.leads, group.members.map((one) => one.id)]), [
    [grave.id, SPOT, true, [uk.id, who.id, whoMany.id]], [middle.id, SPOT, false, []], [mild.id, SPOT, false, []],
  ]);
  assert.deepEqual(finland.named, []);
  // What a row opens: its symbol's card, or, behind its own agency's lead, its own card with the map flown there.
  assert.deepEqual(cardTarget(grave, hazards, all), { select: SPOT, locate: SPOT });
  assert.deepEqual(cardTarget(uk, hazards, all), { select: SPOT, locate: SPOT });
  assert.deepEqual(cardTarget(mild, hazards, all), { select: mild.id, locate: SPOT });
  assert.deepEqual(cardTarget(notice({ id: "h:fake-outbreaks:world", symbols: [] }), hazards, all),
    { select: "h:fake-outbreaks:world", locate: null });
  // WHO's article address goes with what is shown of it.
  assert.equal(citeLine([grave, uk, who]), `Source: WHO, ${cite}`);
  assert.equal(citeLine([grave, uk]), "");
});
