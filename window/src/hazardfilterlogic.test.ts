// Tests of the hazard filters' reckoning (docs/ARCHITECTURE.md, "Hazard
// filters"): the setting checked again (hostile input too), the pass rule for
// hazards and alerts, the facts the alert banner keeps (the very helpers
// ui/alerts.ts uses), the hazard open on its card kept, what a tick, All,
// None and a severity choice make of the filter, the setting written back,
// the counts and the words. Run with "npm test". Every hazard here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  alertPasses, cleanHazardFilter, filterHazards, filterWords, HAZARD_KIND_PLURALS, isFiltering, kindCounts,
  nextHazardFacts, NO_HAZARD_FILTER, passes, passingCount, sameFilter, settingOf, SEVERITY_CHOICES, summaryWords,
  withAllKinds, withKind, withMinSeverity,
} from "./hazardfilterlogic";
import type { HazardFilter } from "./hazardfilterlogic";
import { HAZARD_KINDS, switchWords } from "./hazardlogic";
import type { Hazard, HazardAlert, HazardKind, SourceStatus } from "./protocol";

const made = (id: string, kind: HazardKind, severity: 1 | 2 | 3): Hazard => ({
  id: `h:fake-hazards:${id}`, kind, source_id: "fake-hazards", title: id, severity, lat: 0, lon: 0, time: 0,
  until: null, place: null, facts: [], site: null, credit: "Made-up hazards", credit_link: null, area: null,
  track: null, alert: false, notice: null, level: null, agency: null,
});

/** Every kind, the severities spread: 16, as the engine's made-up hazards. */
const HELD: Hazard[] = [
  made("quake-1", "earthquake", 3), made("quake-2", "earthquake", 2), made("quake-3", "earthquake", 1),
  made("quake-4", "earthquake", 1), made("storm-1", "storm", 3), made("storm-2", "storm", 1),
  made("fire-1", "wildfire", 3), made("fire-2", "wildfire", 1), made("volcano-1", "volcano", 2),
  made("volcano-2", "volcano", 2), made("flood-1", "flood", 2), made("ice-1", "ice", 1), made("ice-2", "ice", 1),
  made("tornado-1", "tornado", 3), made("flood-2", "flood", 2), made("flood-3", "flood", 1),
];
const ids = (hazards: readonly Hazard[]): string[] => hazards.map((hazard) => hazard.id.split(":")[2]!);
const filterOf = (kindsOff: HazardKind[], minSeverity: 1 | 2 | 3): HazardFilter => cleanHazardFilter({ kinds_off: kindsOff, min_severity: minSeverity });

test("the setting is checked again: a good one is taken, in the kinds' own order; anything else is no filter", () => {
  assert.deepEqual(cleanHazardFilter({}), NO_HAZARD_FILTER);
  assert.deepEqual(cleanHazardFilter({ kinds_off: [], min_severity: 1 }), NO_HAZARD_FILTER);
  assert.deepEqual(cleanHazardFilter({ kinds_off: ["ice", "earthquake"], min_severity: 2 }),
    { kindsOff: ["earthquake", "ice"], minSeverity: 2 });
  assert.deepEqual(cleanHazardFilter({ min_severity: 3 }), { kindsOff: [], minSeverity: 3 });
  assert.deepEqual(cleanHazardFilter({ kinds_off: [...HAZARD_KINDS] }), { kindsOff: [...HAZARD_KINDS], minSeverity: 1 });
  for (const wrong of [
    null, undefined, "ice", 3, [], ["ice"], { kinds_off: "ice" }, { kinds_off: ["meteor"] }, { kinds_off: ["Ice"] },
    { kinds_off: ["ice", "ice"] }, { kinds_off: [1] }, { kinds_off: [null] }, { kinds_off: [...HAZARD_KINDS, "ice"] },
    { min_severity: 0 }, { min_severity: 4 }, { min_severity: "2" }, { min_severity: 2.5 }, { min_severity: true },
    { min_severity: null }, { kinds_off: [], colour: "red" },
  ]) assert.deepEqual(cleanHazardFilter(wrong), NO_HAZARD_FILTER, JSON.stringify(wrong));
});

test("the setting written back: only what filters, so that no filter is {}", () => {
  assert.deepEqual(settingOf(NO_HAZARD_FILTER), {});
  assert.deepEqual(settingOf(filterOf(["wildfire"], 1)), { kinds_off: ["wildfire"] });
  assert.deepEqual(settingOf(filterOf([], 3)), { min_severity: 3 });
  assert.deepEqual(settingOf(filterOf(["ice", "storm"], 2)), { kinds_off: ["storm", "ice"], min_severity: 2 });
  // Round trip.
  for (const one of [filterOf(["volcano"], 2), filterOf([...HAZARD_KINDS], 1), NO_HAZARD_FILTER]) {
    assert.ok(sameFilter(cleanHazardFilter(settingOf(one)), one));
  }
});

test("the pass rule: the kind ticked AND at least the severity chosen", () => {
  assert.ok(passes(NO_HAZARD_FILTER, "ice", 1));
  const filter = filterOf(["ice"], 2);
  assert.ok(isFiltering(filter) && !isFiltering(NO_HAZARD_FILTER));
  assert.equal(passes(filter, "ice", 3), false);
  assert.equal(passes(filter, "earthquake", 1), false);
  assert.equal(passes(filter, "earthquake", 2), true);
  assert.equal(passes(filter, "earthquake", 3), true);
  // No filter: the very same list, nothing copied.
  assert.equal(filterHazards(HELD, NO_HAZARD_FILTER), HELD);
  assert.equal(passingCount(HELD, NO_HAZARD_FILTER), 16);
  assert.deepEqual(ids(filterHazards(HELD, filterOf([], 2))),
    ["quake-1", "quake-2", "storm-1", "fire-1", "volcano-1", "volcano-2", "flood-1", "tornado-1", "flood-2"]);
  assert.deepEqual(ids(filterHazards(HELD, filterOf([], 3))), ["quake-1", "storm-1", "fire-1", "tornado-1"]);
  assert.deepEqual(ids(filterHazards(HELD, filterOf(["earthquake", "flood", "ice"], 1))),
    ["storm-1", "storm-2", "fire-1", "fire-2", "volcano-1", "volcano-2", "tornado-1"]);
  assert.deepEqual(ids(filterHazards(HELD, filterOf(["storm"], 3))), ["quake-1", "fire-1", "tornado-1"]);
  assert.deepEqual(filterHazards(HELD, filterOf([...HAZARD_KINDS], 1)), []);
  assert.equal(passingCount(HELD, filterOf([], 2)), 9);
});

test("the hazard open on its card stays, in its place, and is not counted", () => {
  const none = filterOf([...HAZARD_KINDS], 1);
  assert.deepEqual(ids(filterHazards(HELD, none, "h:fake-hazards:ice-2")), ["ice-2"]);
  assert.deepEqual(ids(filterHazards(HELD, filterOf([], 3), "h:fake-hazards:storm-2")),
    ["quake-1", "storm-1", "storm-2", "fire-1", "tornado-1"]);
  assert.equal(passingCount(HELD, none), 0);
  // A card on a hazard no longer held keeps nothing.
  assert.deepEqual(filterHazards(HELD, none, "h:fake-hazards:gone"), []);
});

const alertOf = (id: string, severity: 1 | 2 | 3, kind: HazardKind): HazardAlert =>
  [`h:fake-hazards:${id}`, severity, kind, id, "Made-up hazards", 0, 0, 0, 0];

test("alerts: only those whose hazard passes may flash or stay, judged by the facts the banner keeps", () => {
  const alerts = [alertOf("a", 3, "earthquake"), alertOf("b", 2, "storm"), alertOf("c", 3, "tornado")];
  const facts = nextHazardFacts(new Map(), new Set(), alerts);
  const passing = (filter: HazardFilter): string[] =>
    alerts.filter((alert) => alertPasses(filter, facts.get(alert[0]))).map((alert) => alert[3]);
  assert.deepEqual(passing(NO_HAZARD_FILTER), ["a", "b", "c"]);
  assert.deepEqual(passing(filterOf(["earthquake"], 1)), ["b", "c"]);
  assert.deepEqual(passing(filterOf([], 3)), ["a", "c"]);
  assert.deepEqual(passing(filterOf(["tornado"], 3)), ["a"]);
  assert.deepEqual(passing(filterOf([...HAZARD_KINDS], 1)), []);
  // The facts are the kind first, then the severity: a severe storm passes "Severe only", a serious one not.
  assert.equal(alertPasses(filterOf([], 3), ["storm", 3]), true);
  assert.equal(alertPasses(filterOf([], 3), ["storm", 2]), false);
  assert.equal(alertPasses(filterOf(["storm"], 1), ["storm", 3]), false);
  assert.equal(alertPasses(filterOf(["earthquake"], 2), ["storm", 2]), true);
  // Facts not known: it does not pass, not even with no filter.
  assert.equal(alertPasses(NO_HAZARD_FILTER, undefined), false);
  assert.equal(alertPasses(NO_HAZARD_FILTER, facts.get("h:fake-hazards:gone")), false);
});

test("the banner's facts: those of the alerts on show are kept after the engine drops them; the rest go", () => {
  const first = nextHazardFacts(new Map(), new Set(), [alertOf("a", 3, "earthquake"), alertOf("b", 2, "storm")]);
  assert.deepEqual([...first], [["h:fake-hazards:a", ["earthquake", 3]], ["h:fake-hazards:b", ["storm", 2]]]);
  // The engine's list moves on: "a" is still on the banner, "b" is not; "c" is new.
  const second = nextHazardFacts(first, new Set(["h:fake-hazards:a"]), [alertOf("c", 1, "ice")]);
  assert.deepEqual([...second], [["h:fake-hazards:a", ["earthquake", 3]], ["h:fake-hazards:c", ["ice", 1]]]);
  // So a banner alert the engine no longer lists still leaves with a filter that leaves it out.
  assert.equal(alertPasses(filterOf(["earthquake"], 1), second.get("h:fake-hazards:a")), false);
  assert.equal(second.get("h:fake-hazards:b"), undefined);
  // The engine's word is the latest: facts it lists again are taken anew.
  const third = nextHazardFacts(second, new Set(["h:fake-hazards:a"]), [alertOf("a", 2, "earthquake")]);
  assert.deepEqual(third.get("h:fake-hazards:a"), ["earthquake", 2]);
  assert.equal(third.has("h:fake-hazards:c"), false);
  // The facts given are not changed.
  assert.equal(first.size, 2);
  assert.ok(first.has("h:fake-hazards:b"));
});

test("a tick, All, None and a severity choice: each keeps the other part of the filter", () => {
  let filter: HazardFilter = NO_HAZARD_FILTER;
  filter = withKind(filter, "ice", false);
  filter = withKind(filter, "earthquake", false);
  assert.deepEqual(filter.kindsOff, ["earthquake", "ice"]);
  filter = withMinSeverity(filter, 2);
  assert.deepEqual(filter, { kindsOff: ["earthquake", "ice"], minSeverity: 2 });
  filter = withKind(filter, "earthquake", true);
  assert.deepEqual(filter.kindsOff, ["ice"]);
  // Unticking twice, ticking a kind that is ticked: nothing more happens.
  assert.ok(sameFilter(withKind(withKind(filter, "storm", false), "storm", false), withKind(filter, "storm", false)));
  assert.ok(sameFilter(withKind(filter, "storm", true), filter));
  filter = withAllKinds(filter, false);
  assert.deepEqual(filter, { kindsOff: [...HAZARD_KINDS], minSeverity: 2 });
  filter = withAllKinds(filter, true);
  assert.deepEqual(filter, { kindsOff: [], minSeverity: 2 });
  // Back to everything: no filter at all.
  assert.equal(withMinSeverity(filter, 1), NO_HAZARD_FILTER);
  assert.equal(withKind(filterOf(["ice"], 1), "ice", true), NO_HAZARD_FILTER);
});

test("counts per kind: every kind, whatever the filter says", () => {
  const counts = kindCounts(HELD);
  assert.deepEqual([...counts.keys()], [...HAZARD_KINDS]);
  assert.deepEqual(Object.fromEntries(counts),
    { earthquake: 4, tornado: 1, flood: 3, storm: 2, wildfire: 2, volcano: 2, ice: 2, outbreak: 0 });
  assert.deepEqual(Object.fromEntries(kindCounts([])),
    { earthquake: 0, tornado: 0, flood: 0, storm: 0, wildfire: 0, volcano: 0, ice: 0, outbreak: 0 });
});

test("the words: the fold button, the summary, the Hazards switch, the boxes and the choices", () => {
  assert.equal(filterWords(NO_HAZARD_FILTER), "Filters: all hazards");
  assert.equal(filterWords(filterOf(["ice", "storm"], 1)), "Filters: 6 of 8 kinds");
  assert.equal(filterWords(filterOf([], 2)), "Filters: serious and up");
  assert.equal(filterWords(filterOf(["ice"], 3)), "Filters: 7 of 8 kinds, severe only");
  assert.equal(filterWords(filterOf([...HAZARD_KINDS], 1)), "Filters: no kind ticked");
  assert.equal(summaryWords(16, 16, false), "Showing every hazard held: 16");
  assert.equal(summaryWords(1, 1, false), "Showing the 1 hazard held");
  assert.equal(summaryWords(9, 16, true), "Showing 9 of 16 hazards");
  assert.equal(summaryWords(0, 1, true), "Showing 0 of 1 hazard");
  const live: SourceStatus[] = [];
  assert.equal(switchWords(HELD, live), "16");
  assert.equal(switchWords(HELD, live, 12), "12 of 16");
  assert.equal(switchWords(HELD, live, 0), "0 of 16");
  assert.deepEqual(Object.keys(HAZARD_KIND_PLURALS).sort(), [...HAZARD_KINDS].sort());
  assert.equal(HAZARD_KIND_PLURALS.flood, "Floods and flood warnings");
  assert.equal(HAZARD_KIND_PLURALS.outbreak, "Disease outbreaks (CDC travel notices)");
  assert.deepEqual(SEVERITY_CHOICES.map((one) => [one.value, one.words]),
    [[1, "All"], [2, "Serious and up"], [3, "Severe only"]]);
});

test("disease outbreaks: shown or hidden by their tick only, never by \"How serious\"", () => {
  assert.ok(passes(filterOf([], 3), "outbreak", 1));
  assert.ok(!passes(filterOf(["outbreak"], 1), "outbreak", 4));
  const held = [...HELD, made("outbreak-1", "outbreak", 1)];
  assert.deepEqual(ids(filterHazards(held, filterOf([], 3))), ["quake-1", "storm-1", "fire-1", "tornado-1", "outbreak-1"]);
  assert.equal(HAZARD_KIND_PLURALS.outbreak, "Disease outbreaks (CDC travel notices)");
});
