// Tests of the natural hazards' reckoning: the checking of what arrives
// (hostile input too), the glyph of each kind, the zoom rule (across the 180
// degree line too), the severity words and colours, the card's words in two
// time zones, and the alert banner's shape. Run with "npm test". Every hazard
// here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { AlertBook, SEEN_AT_MOST } from "./alertlogic";
import {
  agoWords, asBannerAlert, chooseHazards, cleanHazard, cleanHazardAlerts, cleanHazards, HAZARD_GLYPHS, HAZARD_ICONS,
  HAZARD_KIND_WORDS, HAZARD_KINDS, HAZARD_SEVERITY_WORDS, HAZARDS_AT_MOST, hazardCard, hoverWords, ICE_GLYPH,
  isHazardId, OUTBREAK_GLYPH, outbreakCard, switchWords, timeLabel, TORNADO_GLYPH, untilWords,
} from "./hazardlogic";
import type { OutbreakNotice } from "./protocol";
import { GLYPHS } from "./newsglyphs";
import { NEWS_COLOURS } from "./palette";
import type { Hazard, NewsAlert, SourceStatus } from "./protocol";

/** Sunday 6 December 2026, 18:00 UTC. */
const NOW = Date.UTC(2026, 11, 6, 18, 0) / 1000;
const HOUR = 3600;
const HELSINKI = "Europe/Helsinki";
const LOS_ANGELES = "America/Los_Angeles";

function raw(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "h:fake-hazards:quake-1", kind: "earthquake", source_id: "fake-hazards", title: "M 6.4 earthquake", severity: 2,
    lat: 10.5, lon: 20.25, time: NOW - 2 * HOUR, until: null, place: "12 km N of Testville",
    facts: [["Magnitude", "6.4 (mww)"], ["Depth", "10 km"]], site: "hazards.example", credit: "Made-up hazards",
    credit_link: "https://hazards.example/terms", area: null, track: null, alert: true, notice: null, level: null,
    agency: null, also: null, ...more,
  };
}

const hazard = (more: Record<string, unknown> = {}): Hazard => {
  const made = cleanHazard(raw(more));
  assert.ok(made, "the made-up hazard is accepted");
  return made;
};

test("a hazard as the engine sends it is taken as it is", () => {
  const one = hazard();
  assert.deepEqual(one, raw());
  assert.ok(isHazardId("h:nws-alerts:KBMX-TO-W-0052-2026") && !isHazardId("r:fake-races:x") && !isHazardId("h:x"));
});

test("what is wrong is refused, what is too long is cut, what is unsafe is left out", () => {
  for (const wrong of [
    { id: "x:1" }, { kind: "meteor" }, { severity: 4 }, { severity: "3" }, { lat: 91 }, { lon: 181 }, { lon: Number.NaN },
    { time: "yesterday" }, { title: "" }, { title: 7 }, { until: "soon" }, { source_id: "Bad Source" },
  ]) assert.equal(cleanHazard(raw(wrong)), null, JSON.stringify(wrong));
  assert.equal(cleanHazard(null), null);
  assert.equal(cleanHazard("h:fake-hazards:quake-1"), null);
  const odd = hazard({
    title: "x".repeat(500), place: "<b>bold</b>", site: "javascript:alert(1)", credit_link: "http://plain.example/",
    facts: [["Magnitude", "6.4"], ["", "no label"], ["Depth"], "nonsense", ...Array.from({ length: 20 }, (_, n) => [`F${n}`, "v"])],
    area: [[[0, 0], [1, 0], [1, 1], [0, 0]], [[0, 0], [1, 0]], [[0, 0], ["a", 1], [1, 1], [0, 0]]],
    track: [[1, 2], [3, "4"]],
  });
  assert.equal(odd.title.length, 120);
  assert.equal(odd.place, "<b>bold</b>");              // plain text: shown as written, never as markup
  assert.equal(odd.site, null);
  assert.equal(odd.credit_link, null);
  assert.ok(odd.facts.length <= 8 && odd.facts[0]![0] === "Magnitude" && odd.facts.every(([label]) => label !== ""));
  assert.deepEqual(odd.area, [[[0, 0], [1, 0], [1, 1], [0, 0]]]);
  assert.equal(odd.track, null);
  // Across the 180 degree line an outline's longitudes run on past 180.
  assert.deepEqual(hazard({ area: [[[179, 51], [181.5, 51], [181.5, 52], [179, 51]]] }).area?.[0]?.[1], [181.5, 51]);
  assert.equal(hazard({ area: [[[0, 0], [900, 0], [1, 1], [0, 0]]] }).area, null);
});

test("a list keeps each hazard once and at most 600", () => {
  const many = Array.from({ length: HAZARDS_AT_MOST + 50 }, (_, n) => raw({ id: `h:fake-hazards:q${n}` }));
  assert.equal(cleanHazards(many).length, HAZARDS_AT_MOST);
  assert.deepEqual(cleanHazards([raw(), raw(), { nonsense: true }]).map((one) => one.id), ["h:fake-hazards:quake-1"]);
  assert.deepEqual(cleanHazards("nothing"), []);
});

test("every kind has its glyph: the news symbols' own where there is one, a tornado and ice drawn anew", () => {
  assert.deepEqual([...HAZARD_KINDS], ["earthquake", "tornado", "flood", "storm", "wildfire", "volcano", "ice", "outbreak"]);
  assert.deepEqual(Object.keys(HAZARD_GLYPHS).sort(), [...HAZARD_KINDS].sort());
  for (const kind of ["earthquake", "flood", "storm", "wildfire", "volcano"] as const) {
    assert.equal(HAZARD_GLYPHS[kind], GLYPHS[kind], `${kind} is the news symbol`);
  }
  assert.equal(HAZARD_GLYPHS.tornado, TORNADO_GLYPH);
  assert.equal(HAZARD_GLYPHS.ice, ICE_GLYPH);
  assert.equal(HAZARD_GLYPHS.outbreak, OUTBREAK_GLYPH);
  // Drawn in the same outline language: within the 24 unit box.
  for (const part of [...TORNADO_GLYPH, ...ICE_GLYPH, ...OUTBREAK_GLYPH]) {
    for (const number of part.d.match(/-?\d+(\.\d+)?/g) ?? []) assert.ok(Number(number) >= 0 && Number(number) <= 24);
  }
  assert.deepEqual([...HAZARD_ICONS], ["plate", ...HAZARD_KINDS]);
  assert.equal(new Set(Object.values(HAZARD_KIND_WORDS)).size, HAZARD_KINDS.length);
});

test("the severity: words, and the colours of the news circles", () => {
  assert.deepEqual(HAZARD_SEVERITY_WORDS.slice(1), ["Minor", "Serious", "Severe"]);
  assert.deepEqual(NEWS_COLOURS[1], [255, 221, 87]);
  assert.deepEqual(NEWS_COLOURS[3], [255, 72, 72]);
  assert.equal(hazardCard(hazard({ severity: 3 }), NOW).severity, "Severe");
});

test("the zoom rule: a few of the gravest at the world, everything from zoom 6, across the 180 degree line too", () => {
  const world: [number, number, number, number] = [-180, -85, 180, 85];
  // 30 hazards spread round the world, every sixth severe (the engine sends the gravest first).
  const list = Array.from({ length: 30 }, (_, n) => hazard({
    id: `h:fake-hazards:h${n}`, severity: n % 6 === 0 ? 3 : 1, lon: -170 + n * 11.5, lat: (n % 5) * 10 - 20, time: NOW - n,
  })).sort((a, b) => b.severity - a.severity);
  const atWorld = chooseHazards(list, 1, world);
  assert.equal(atWorld.choice.budget, 10);
  assert.ok(atWorld.shown.length <= 10);
  for (let n = 0; n < 30; n += 6) assert.ok(atWorld.shown.some((one) => one.id === `h:fake-hazards:h${n}`), `severe h${n} shows`);
  assert.equal(chooseHazards(list, 6, world).shown.length, 30);
  // One always shown (the card open) costs nothing and shows at any zoom.
  assert.ok(!atWorld.shown.some((one) => one.id === "h:fake-hazards:h29"));
  const open = chooseHazards(list, 1, world, new Set(["h:fake-hazards:h29"]));
  assert.ok(open.shown.some((one) => one.id === "h:fake-hazards:h29"));
  // Two neighbours across the 180 degree line, 0.2 degrees apart: one place at the world's zoom.
  const pair = [hazard({ id: "h:fake-hazards:east", lon: 179.9, severity: 3 }), hazard({ id: "h:fake-hazards:west", lon: -179.9 })];
  const across = chooseHazards(pair, 2, [170, -30, -170, 30]);
  assert.equal(across.choice.inView, 2);
  assert.deepEqual(across.shown.map((one) => one.id), ["h:fake-hazards:east", "h:fake-hazards:west"]);
});

test("the card: what, how serious, when in the PC's zone, until, the facts, who", () => {
  const card = hazardCard(hazard(), NOW, HELSINKI);
  assert.equal(card.kind, "Earthquake");
  assert.equal(card.title, "M 6.4 earthquake");
  assert.equal(card.place, "12 km N of Testville");
  assert.deepEqual(card.rows, [
    ["How serious", "Serious"], ["Happened", "2 h ago (Sun 6 Dec, 18:00)"], ["Magnitude", "6.4 (mww)"], ["Depth", "10 km"],
  ]);
  assert.equal(card.credit, "Made-up hazards");
  assert.equal(card.site, "hazards.example");
  const warning = hazard({ kind: "tornado", title: "Tornado Warning", severity: 3, until: NOW + 25 * 60, time: NOW - 600, facts: [] });
  assert.deepEqual(hazardCard(warning, NOW, LOS_ANGELES).rows, [
    ["How serious", "Severe"], ["Issued", "10 min ago (Sun 6 Dec, 09:50)"], ["Until", "Ends in 25 min (10:25)"],
  ]);
  const storm = hazard({ kind: "storm", title: "Typhoon Testname", time: NOW - 30 });
  assert.deepEqual(hazardCard(storm, NOW, HELSINKI).rows[1], ["Last reported", "just now (Sun 6 Dec, 19:59)"]);
  assert.equal(untilWords(NOW - 1, NOW), "Ended");
  assert.equal(untilWords(null, NOW), null);
  assert.equal(untilWords(NOW + 3 * HOUR, NOW, HELSINKI), "Ends in 3 h (23:00)");
  assert.equal(agoWords(3 * 86400), "3 days ago");
  assert.deepEqual(hoverWords(warning, NOW, HELSINKI), {
    kind: "Tornado warning, severe", rows: [["Where", "12 km N of Testville"], ["Until", "Ends in 25 min (20:25)"]],
  });
});

test("the switch's words: how many, or loading", () => {
  const entry = (state: SourceStatus["state"]): SourceStatus => ({
    id: "usgs-quakes", label: "USGS earthquakes", kind: "hazards", state, detail: "", count: 0, age: null,
    credit: "USGS", link: "https://earthquake.usgs.gov/", credit_detail: "",
  });
  assert.equal(switchWords([], [entry("connecting")]), "loading");
  assert.equal(switchWords([], [entry("live")]), "0");
  assert.equal(switchWords([hazard()], [entry("connecting")]), "1");
});

test("an alert: checked, in the banner's shape, and flashed once however often it is listed", () => {
  const alert = ["h:usgs-quakes:tt1", 3, "earthquake", "M 7.1 earthquake: Off Testland", "USGS", NOW - 60, NOW, 1.5, 2.5];
  const [clean] = cleanHazardAlerts([alert, ["h:usgs-quakes:tt2", 5, "earthquake", "x", "USGS", NOW, NOW, 0, 0], "junk",
    ["r:fake:1", 3, "earthquake", "x", "USGS", NOW, NOW, 0, 0]]);
  assert.deepEqual(clean, alert);
  assert.equal(cleanHazardAlerts([alert, alert.slice(0, 8)]).length, 1);
  const banner: NewsAlert = asBannerAlert(clean!);
  assert.deepEqual(banner, ["h:usgs-quakes:tt1", 3, "alert", "M 7.1 earthquake: Off Testland", "USGS", NOW - 60, NOW, false, 1.5, 2.5]);
  const book = new AlertBook();
  assert.deepEqual(book.take([]), []);                    // the first message only primes
  assert.equal(book.take([banner]).length, 1);
  assert.equal(book.take([banner]).length, 0);
  assert.equal(book.take([banner]).length, 0);
  // The ids remembered are pruned, oldest first; what is still listed is never forgotten.
  for (let n = 0; n < SEEN_AT_MOST + 100; n++) book.take([[`h:usgs-quakes:x${n}`, 2, "alert", "x", "USGS", NOW, NOW, false, 0, 0], banner]);
  assert.equal(book.remembered, SEEN_AT_MOST);
  assert.equal(book.take([banner]).length, 0);
});

test("an outbreak's symbol: its notice, agency and the agency's own level, or it is dropped", () => {
  const symbol = (more: Record<string, unknown> = {}) => cleanHazard(raw({
    id: "h:fake-outbreaks:testpox-testland.FI", kind: "outbreak", source_id: "fake-outbreaks", title: "Testpox in Testland",
    severity: 1, place: "Finland", facts: [["CDC level", "Level 3: Reconsider Nonessential Travel"]], alert: false,
    notice: "h:fake-outbreaks:testpox-testland", level: 3, agency: "cdc", ...more,
  }));
  const made = symbol();
  assert.ok(made);
  assert.equal(made.notice, "h:fake-outbreaks:testpox-testland");
  assert.equal(made.level, 3);
  assert.equal(made.agency, "cdc");
  for (const more of [{ notice: null }, { notice: "<b>" }, { level: null }, { level: 5 }, { level: 0 }, { level: 2.5 },
    { agency: null }, { agency: "Not An Agency" }]) assert.equal(symbol(more), null, JSON.stringify(more));
  // Another agency's level is checked against at most ten levels only.
  assert.equal(symbol({ agency: "other", level: 6 })?.level, 6);
  // A natural hazard carries no notice, whatever arrives.
  assert.equal(hazard({ notice: "h:fake-outbreaks:x", level: 2, agency: "cdc" }).notice, null);
  assert.equal(timeLabel(made), "Posted or updated");
  assert.deepEqual(hoverWords(made, NOW), {
    kind: "Disease outbreak, CDC level\u00a03", rows: [["Where", "Finland"], ["Posted or updated", "6 Dec 2026"]],
  });
  // Its card when its notice is not held: the agency's level, never "How serious" or the fixed severity's words.
  const alone = hazardCard(made, NOW);
  assert.equal(alone.line, "Disease outbreak, CDC level\u00a03");
  assert.equal(alone.severity, "");
  assert.ok(alone.note.startsWith("Shown for awareness only.") && !alone.note.includes("local authorities"));
  assert.ok(!alone.rows.some(([label]) => label === "How serious"), JSON.stringify(alone.rows));
  assert.deepEqual(alone.rows[0], ["Posted or updated", "6 Dec 2026"]);
  assert.ok(!/minor|serious|severe/i.test(JSON.stringify(alone)));
});

test("an outbreak's card: the agency's level and words, no \"How serious\", the other countries", () => {
  const notice: OutbreakNotice = {
    id: "h:fake-outbreaks:testpox", source_id: "fake-outbreaks", agency: "cdc", agency_name: "CDC", level: 2, levels: 4,
    level_words: "Practice Enhanced Precautions", title: "Testpox in Finland and Norway", summary: "", time: NOW - 86400,
    scope: "countries", where: "Finland and Norway", countries: ["FI", "NO"], named: [], named_more: 0,
    symbols: ["h:fake-outbreaks:testpox.FI", "h:fake-outbreaks:testpox.NO"], site: "hazards.example",
    credit: "Made-up outbreaks", credit_link: null, disease: "Testpox", disease_key: "n:testpox", named_keys: [], cite: null,
  };
  const symbols = ["FI", "NO"].map((key, n) => cleanHazard(raw({
    id: `h:fake-outbreaks:testpox.${key}`, kind: "outbreak", source_id: "fake-outbreaks", title: notice.title, severity: 1,
    place: ["Finland", "Norway"][n], facts: [], alert: false, notice: notice.id, level: 2, agency: "cdc",
  }))!);
  const card = outbreakCard(notice, symbols[0]!, symbols, NOW);
  assert.equal(card.kind, "Disease outbreak");
  assert.equal(card.line, "Disease outbreak, CDC level\u00a02");
  assert.equal(card.severity, "");
  assert.ok(card.note?.startsWith("Shown for awareness only."));
  assert.deepEqual(card.rows, [
    ["CDC level", "Level 2: Practice Enhanced Precautions"], ["Posted or updated", "5 Dec 2026, 1 day ago"],
    ["Where", "Finland"], ["Also in", "Norway"],
  ]);
  assert.ok(!card.rows.some(([label]) => label === "How serious"));
  // The other countries in the notice's own order, whatever order the hazards came in.
  const three = { ...notice, symbols: [...notice.symbols, "h:fake-outbreaks:testpox.CZ"] };
  const czech = cleanHazard(raw({ id: "h:fake-outbreaks:testpox.CZ", kind: "outbreak", source_id: "fake-outbreaks",
    title: notice.title, severity: 1, place: "Czechia", facts: [], alert: false, notice: notice.id, level: 2, agency: "cdc" }))!;
  assert.deepEqual(outbreakCard(three, symbols[0]!, [czech, symbols[1]!, symbols[0]!], NOW).rows.at(-1), ["Also in", "Norway, Czechia"]);
  const listOnly = outbreakCard({ ...notice, scope: "world", where: "Worldwide", symbols: [] }, null, symbols, NOW);
  assert.equal(listOnly.line, "Disease outbreak, worldwide");
  assert.equal(listOnly.place, null);
  assert.ok(!listOnly.rows.some(([label]) => label === "Also in"));
});

test("an outbreak symbol from an agency that gives no levels, and the agencies it stands for", () => {
  const symbol = (more: Record<string, unknown> = {}) => cleanHazard(raw({
    id: "h:fake-outbreaks:testpox-testland.FI", kind: "outbreak", source_id: "fake-thp", title: "Testpox in Testland",
    severity: 1, place: "Finland", facts: [["TravelHealthPro (UK)", "Gives no level"]], alert: false,
    notice: "h:fake-thp:testpox-in-testland", level: null, agency: "uk-thp", ...more,
  }));
  const uk = symbol();
  assert.ok(uk);
  assert.equal(uk.level, null);
  assert.deepEqual(uk.also, []);
  // A level from an agency that gives none is refused, never shown; a level-less CDC symbol is refused too.
  assert.equal(symbol({ level: 2 }), null);
  assert.equal(symbol({ agency: "cdc", level: null }), null);
  assert.equal(symbol({ agency: "who", level: null })?.level, null);
  assert.deepEqual(hoverWords(uk, NOW).kind, "Disease outbreak, TravelHealthPro (UK) report");
  // `also`: only outbreak notice ids, never its own notice, at most six.
  const many = Array.from({ length: 9 }, (_, n) => `h:fake-who:2026-don90${n}`);
  const led = symbol({ also: ["h:fake-thp:testpox-in-testland", "<b>", 7, ...many] });
  assert.ok(led);
  assert.deepEqual(led.also, many.slice(0, 6));
  const two = symbol({ also: ["h:fake-who:2026-don901"] })!;
  assert.equal(hoverWords(two, NOW).kind, "Disease outbreak, TravelHealthPro (UK) report + 1 more agency");
  const cdc = cleanHazard(raw({
    id: "h:fake-outbreaks:testpox.FI", kind: "outbreak", source_id: "fake-outbreaks", title: "Testpox", severity: 1,
    place: "Finland", facts: [], alert: false, notice: "h:fake-outbreaks:testpox", level: 2, agency: "cdc",
    also: ["h:fake-thp:testpox-in-testland", "h:fake-who:2026-don901"],
  }))!;
  assert.equal(hoverWords(cdc, NOW).kind, "Disease outbreak, CDC level 2 + 2 more agencies");
  // A natural hazard never stands for other notices.
  assert.equal(hazard({ also: ["h:fake-thp:x"] }).also, null);
});

test("an outbreak's card lists the other agencies' notices it stands for, each with its page", () => {
  const base = {
    source_id: "fake-thp", summary: "", time: NOW - 86400, scope: "country" as const, where: "Finland", countries: ["FI"],
    named: [], named_more: 0, symbols: ["h:fake-outbreaks:testpox.FI"], credit: "Made-up", credit_link: null,
    disease: "Testpox", disease_key: "n:testpox", named_keys: [], cite: null, title: "Testpox in Finland",
  };
  const lead: OutbreakNotice = { ...base, id: "h:fake-outbreaks:testpox", source_id: "fake-outbreaks", agency: "cdc",
    agency_name: "CDC", level: 2, levels: 4, level_words: "Practice Enhanced Precautions", site: "hazards.example" };
  const uk: OutbreakNotice = { ...base, id: "h:fake-thp:testpox", agency: "uk-thp", agency_name: "TravelHealthPro (UK)",
    level: null, levels: 0, level_words: "", site: "hazards.example" };
  const who: OutbreakNotice = { ...base, id: "h:fake-who:2026-don901", source_id: "fake-who", agency: "who", agency_name: "WHO",
    level: null, levels: 0, level_words: "", site: null };
  const card = outbreakCard(lead, null, [], NOW, [uk, who]);
  assert.deepEqual(card.also.map(([label]) => label), ["TravelHealthPro (UK)", "WHO"]);
  assert.deepEqual(card.alsoPages, [{ id: uk.id, words: "Open TravelHealthPro (UK)'s page" }]);
  assert.deepEqual(outbreakCard(lead, null, [], NOW).also, []);
});
