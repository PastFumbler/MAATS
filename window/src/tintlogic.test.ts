// Tests of the map colours of the travel advice (docs/ARCHITECTURE.md, "On the
// map and the country card"): the step of each country from the governments
// chosen (the whole country's, never a part's), the stripes for a higher part,
// the paint the map is given (only countries with an outline), its key (the
// map is set again only when the colours change), the stripes tile, the
// settings, the switch and the words. Run with "npm test". Every country's
// advice here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { AdvisoryColumn, AdvisoryGovInfo, AdvisoryLevel, AdvisoryRow, State } from "./protocol";
import {
  cleanTintOff, legendSteps, NOT_MILITARY_WORDS, STRIPE_IMAGE, STRIPE_OPACITY, stripePixels, STRIPES_WORDS, stepTip,
  TINT_COLOURS, TINT_OPACITY, TINT_SET_OF_LOOK, tintGovs, tintKey, tintNote, tintOf, tintPaint, tintStateWords,
  tintSwitchPatch,
} from "./tintlogic";

const column = (level: AdvisoryLevel, whole: AdvisoryLevel | null, part: AdvisoryLevel | null = null): AdvisoryColumn =>
  ({ level, words: `Made-up level ${level}`, changed: null, regional: false, note: null, parts: [], whole, part, page: true });

const ALL = ["us", "ca", "uk"] as const;
const KEYS = new Set(["AA", "BB", "CC", "DD", "EE", "FF"]);

const ROWS: AdvisoryRow[] = [
  { key: "AA", name: "Alphaland", advice: { us: column(3, 3), ca: column(2, 2), uk: column(1, 1) } },
  // The UK's step 2 is "travel to parts": the whole country 1, a part 4. Never the whole country at 4.
  { key: "BB", name: "Betaland", advice: { uk: column(2, 1, 4) } },
  { key: "CC", name: "Gammaland", advice: { us: column(1, 1), ca: column(1, 1) } },
  // The US with no advice for the whole: stripes only.
  { key: "DD", name: "Deltaland", advice: { us: column(4, null, 4) } },
  { key: "EE", name: "Epsilonland", advice: { us: column(3, 2, 3), ca: column(4, 4) } },
  // No outline of its own: never coloured.
  { key: "ZZ", name: "Zetaland", advice: { us: column(4, 4) } },
];

test("a country takes the highest whole-country step of the governments chosen", () => {
  assert.deepEqual(tintOf(ROWS[0]!, ALL), { whole: 3, part: null });
  assert.deepEqual(tintOf(ROWS[0]!, ["ca", "uk"]), { whole: 2, part: null });
  assert.deepEqual(tintOf(ROWS[0]!, ["uk"]), { whole: null, part: null });       // step 1: no colour
  assert.deepEqual(tintOf(ROWS[2]!, ALL), { whole: null, part: null });
  // A government with nothing for the country, or a null whole, is passed over.
  assert.deepEqual(tintOf({ key: "XX", name: "X", advice: { us: column(2, null) } }, ALL), { whole: null, part: null });
});

test("a higher part is stripes, never the whole country's colour", () => {
  assert.deepEqual(tintOf(ROWS[1]!, ALL), { whole: null, part: 4 });
  assert.deepEqual(tintOf(ROWS[3]!, ALL), { whole: null, part: 4 });
  assert.deepEqual(tintOf(ROWS[4]!, ALL), { whole: 4, part: null });            // the part no higher than the colour
  assert.deepEqual(tintOf(ROWS[4]!, ["us"]), { whole: 2, part: 3 });
  assert.deepEqual(tintOf(ROWS[4]!, ["us", "uk"]), { whole: 2, part: 3 });
});

test("the paint: one match over the keys with an outline, constants where none, stable", () => {
  const paint = tintPaint(ROWS, ALL, KEYS, "dark");
  assert.deepEqual(paint.colours, { AA: 3, EE: 4 });
  assert.deepEqual(paint.stripes, { BB: 4, DD: 4 });
  assert.deepEqual(paint.colourKeys, ["AA", "EE"]);
  assert.deepEqual(paint.colour, ["match", ["get", "key"], "AA", "#ff8c2e", "EE", "#ff4848", "rgba(0,0,0,0)"]);
  assert.deepEqual(paint.pattern, ["match", ["get", "key"], "BB", "countries-stripes-4", "DD", "countries-stripes-4",
    "countries-stripes-4"]);
  assert.deepEqual(paint.colourFilter, ["in", ["get", "key"], ["literal", ["AA", "EE"]]]);
  assert.deepEqual(paint.stripeFilter, ["in", ["get", "key"], ["literal", ["BB", "DD"]]]);
  assert.ok(!("ZZ" in paint.colours) && !JSON.stringify(paint).includes("ZZ"), "a country with no outline was coloured");
  assert.ok(!("CC" in paint.colours));
  assert.deepEqual(tintPaint([...ROWS].reverse(), ALL, KEYS, "dark"), paint);
  const none = tintPaint([], ALL, KEYS, "dark");
  assert.equal(none.colour, "rgba(0,0,0,0)");
  assert.equal(none.pattern, STRIPE_IMAGE(4));
  assert.deepEqual(none.colourFilter, ["in", ["get", "key"], ["literal", []]]);
  const light = tintPaint(ROWS, ALL, KEYS, "light");
  assert.deepEqual(light.colour, ["match", ["get", "key"], "AA", "#e86a00", "EE", "#d62828", "rgba(0,0,0,0)"]);
});

test("the key changes only when the colours, the stripes or the set change, never with the rev alone", () => {
  const set = "dark" as const;
  const first = tintKey(tintPaint(ROWS, ALL, KEYS, set), set);
  // Another answer: a new rev, other dates and words, other counts of notices; the same levels.
  const again = ROWS.map((row) => ({ ...row, name: `${row.name} again`,
    advice: Object.fromEntries(Object.entries(row.advice).map(([gov, one]) => [gov, { ...one!, changed: 1, words: "x" }])),
    notices: { easa: { count: 3, names: [], page: true } } }));
  assert.equal(tintKey(tintPaint(again, ALL, KEYS, set), set), first);
  const higher = ROWS.map((row) => (row.key !== "AA" ? row : { ...row, advice: { ...row.advice, ca: column(4, 4) } }));
  assert.notEqual(tintKey(tintPaint(higher, ALL, KEYS, set), set), first);
  assert.notEqual(tintKey(tintPaint(ROWS, ["ca", "uk"], KEYS, set), set), first);
  assert.notEqual(tintKey(tintPaint(ROWS, ALL, KEYS, "light"), "light"), first);
});

test("the stripes tile repeats without a seam: opaque stripes, clear gaps", () => {
  const size = 32;
  const data = stripePixels(size, 16, 4, "#ff8c2e");
  assert.equal(data.length, size * size * 4);
  const at = (x: number, y: number) => Array.from(data.slice((y * size + x) * 4, (y * size + x) * 4 + 4));
  assert.deepEqual(at(0, 0), [255, 140, 46, 255]);
  assert.deepEqual(at(8, 0), [0, 0, 0, 0]);
  // The pixel after the last of a row (or column) is the first of the next tile: the pattern carries on.
  for (let y = 0; y < size; y++) {
    const inStripe = (x: number) => (x + y) % 16 < 4;
    assert.equal(at(0, y)[3] === 255, inStripe(size));
    assert.equal(at(y, 0)[3] === 255, (y + size) % 16 < 4);
  }
  for (let i = 3; i < data.length; i += 4) assert.ok(data[i] === 0 || data[i] === 255);
});

test("the governments left out: known ones, each once, at least one left in; else none", () => {
  assert.deepEqual(cleanTintOff([]), []);
  assert.deepEqual(cleanTintOff(["uk"]), ["uk"]);
  assert.deepEqual(cleanTintOff(["us", "ca"]), ["us", "ca"]);
  for (const bad of [["xx"], ["us", "us"], ["us", "ca", "uk"], "uk", null, undefined, [3], {}]) {
    assert.deepEqual(cleanTintOff(bad), [], JSON.stringify(bad));
  }
  assert.deepEqual(tintGovs(["ca"]), ["us", "uk"]);
  assert.deepEqual(tintGovs([]), ["us", "ca", "uk"]);
});

test("one press: on brings Country outlines in the same save and Travel advice after; off changes only itself", () => {
  const state = (advisories: boolean, countries: boolean) =>
    ({ layers: { advisories }, settings: { countries } }) as unknown as Pick<State, "layers" | "settings">;
  assert.deepEqual(tintSwitchPatch(true, state(false, false)),
    { settings: { advisories_tint_on: true, countries: true }, layers: { advisories: true } });
  assert.deepEqual(tintSwitchPatch(true, state(true, true)), { settings: { advisories_tint_on: true }, layers: null });
  assert.deepEqual(tintSwitchPatch(true, state(true, false)),
    { settings: { advisories_tint_on: true, countries: true }, layers: null });
  assert.deepEqual(tintSwitchPatch(false, state(false, false)), { settings: { advisories_tint_on: false }, layers: null });
  assert.equal(tintNote({ layer: true, countries: true }), null);
  assert.equal(tintNote({ layer: false, countries: false }),
    "Map colours on. Travel advice and Country outlines were switched on for them.");
  assert.equal(tintNote({ layer: false, countries: true }), "Map colours on. Travel advice was switched on for them.");
  assert.equal(tintNote({ layer: true, countries: false }), "Map colours on. Country outlines were switched on for them.");
});

test("the switch's line says why nothing is drawn, or how many are coloured", () => {
  assert.equal(tintStateWords(false, true, true, "fake", 5, 1, false), "");
  assert.equal(tintStateWords(true, false, true, "fake", 5, 1, false), "Shown while Travel advice is on.");
  assert.equal(tintStateWords(true, true, false, "off", 0, 0, false), "Shown while Country outlines are on.");
  assert.equal(tintStateWords(true, true, true, "none", 0, 0, false),
    "Needs the place lists: download them in Settings, Data, Place lists.");
  assert.equal(tintStateWords(true, true, true, "full", 0, 0, true), "Reading the governments' travel advice…");
  assert.equal(tintStateWords(true, true, true, "fake", 5, 1, false), "5 countries coloured, 1 with stripes.");
  assert.equal(tintStateWords(true, true, true, "full", 1, 0, false), "1 country coloured, none with stripes.");
});

const GOVS: AdvisoryGovInfo[] = [
  { id: "us", name: "US", source: "Test US", answered: 1, levels: ["Exercise Normal Precautions", "Exercise Increased Caution",
    "Reconsider Travel", "Do Not Travel"] },
  { id: "ca", name: "Canada", source: "Test Canada", answered: 1, levels: ["Exercise normal security precautions",
    "Exercise a high degree of caution", "Avoid non-essential travel", "Avoid all travel"] },
  { id: "uk", name: "UK", source: "Test UK", answered: 1, levels: ["No advice against travel",
    "Advises against travel to parts", "Advises against all but essential travel to the whole country",
    "Advises against all travel to the whole country"] },
];

test("the legend: four steps in plain words, each government's own words in the tip, the stripes, what it is not", () => {
  assert.deepEqual(legendSteps(GOVS).map((step) => step.words), ["No colour: usual care, or no advice published",
    "Take extra care", "Reconsider travel, or essential travel only", "Do not travel"]);
  assert.equal(stepTip(3, GOVS), "US: Level 3: Reconsider Travel. Canada: Avoid non-essential travel. "
    + "UK: Advises against all but essential travel to the whole country.");
  assert.equal(stepTip(2, GOVS), "US: Level 2: Exercise Increased Caution. Canada: Exercise a high degree of caution.");
  assert.match(legendSteps(GOVS)[3]!.tip, /^Do not travel\. US: Level 4: Do Not Travel\./);
  assert.equal(legendSteps([])[1]!.tip, "Take extra care");
  assert.equal(STRIPES_WORDS, "Stripes: higher for part of the country — see the country card.");
  assert.equal(NOT_MILITARY_WORDS, "Not a military alert or threat level.");
});

test("every look has its opacities and colour set; the dark set is the panel's", () => {
  for (const look of ["ops", "satellite", "terrain", "seabed", "none"] as const) {
    assert.ok(TINT_OPACITY[look] >= 0.15 && TINT_OPACITY[look] <= 0.45, look);
    assert.ok(STRIPE_OPACITY[look] >= 0.5 && STRIPE_OPACITY[look] <= 0.9, look);
    assert.ok(TINT_SET_OF_LOOK[look] in TINT_COLOURS, look);
  }
  assert.deepEqual([TINT_SET_OF_LOOK.satellite, TINT_SET_OF_LOOK.terrain, TINT_SET_OF_LOOK.seabed, TINT_SET_OF_LOOK.ops],
    ["light", "light", "light", "dark"]);
  // styles.css: --news-1..3, the panel's --advice-2..4.
  assert.deepEqual(TINT_COLOURS.dark, { 2: "#ffdd57", 3: "#ff8c2e", 4: "#ff4848" });
});
