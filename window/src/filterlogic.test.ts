// Tests of the ship filter's rules: checking the setting, judging a ship,
// the "only" or "except" the panel writes, the type tree, the rows of each
// choice, the find box and the words. Run with "npm test".
// Every ship, flag and registry here is made up for the test.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allows, cleanFilter, cleanShipFacts, cleanTypeTree, compileFilter, coverageWords, FALLBACK_TYPE_TREE, findMatches,
  isFiltering, knownCount, LIST_AT_MOST, listedValues, noteWords, nothingFoundWords, passes, passesFacts, readoutTip,
  summaryWords, treeNumbers, TYPE_GROUPS, typeRows, valueName, valueRows, withRule, writeRule,
} from "./filterlogic";
import type { FactValue } from "./filterlogic";
import { cleanResult, hiddenByFilter } from "./searchlogic";
import type { ShipFilter, ShipTypeGroup } from "./protocol";

const n = (value: number): string => new Intl.NumberFormat().format(value);

/** A small tree in the engine's shape: two groups of the ten, with their wordings. */
const TREE: ShipTypeGroup[] = [
  { id: "cargo", label: "Cargo", kinds: [
    { label: "Cargo ship", numbers: [70, 75, 76, 77, 78, 79] },
    { label: "Cargo ship, hazard category A", numbers: [71] },
    { label: "Cargo ship, hazard category B", numbers: [72] },
    { label: "Cargo ship, hazard category C", numbers: [73] },
    { label: "Cargo ship, hazard category D", numbers: [74] },
  ] },
  { id: "pleasure", label: "Pleasure", kinds: [{ label: "Sailing", numbers: [36] }, { label: "Pleasure craft", numbers: [37] }] },
  { id: "none", label: "Not reported", kinds: [{ label: "Not reported", numbers: [0] }] },
];

test("the setting is checked as the engine checks it; anything malformed is no filter", () => {
  const good = {
    flag: { only: ["Finland", "Malta", null] }, type: { except: [37, 36, 0] },
    registry: { only: ["Finland"] }, class: { only: ["A"] },
  };
  assert.deepEqual(cleanFilter(good), good);
  assert.deepEqual(cleanFilter({}), {});
  assert.deepEqual(cleanFilter({ flag: { only: [] } }), { flag: { only: [] } }, "None is kept: no ship passes");
  assert.deepEqual(cleanFilter({ flag: { except: [] }, class: { only: ["B"] } }), { class: { only: ["B"] } },
    "except nothing is the same as leaving the key out");
  const bad: unknown[] = [
    null, "flag", [], 7,
    { colour: { only: ["red"] } },                       // not one of the four keys
    { flag: ["Finland"] },                               // not an object
    { flag: { only: ["Finland"], except: ["Malta"] } },  // both
    { flag: {} },                                        // neither
    { flag: { some: ["Finland"] } },
    { flag: { only: "Finland" } },
    { flag: { only: ["Finland", "Finland"] } },          // twice
    { flag: { only: [""] } },                            // too short
    { flag: { only: ["x".repeat(81)] } },                // too long
    { flag: { only: [7] } },
    { type: { only: [100] } }, { type: { only: [-1] } }, { type: { only: [7.5] } }, { type: { only: [true] } },
    { type: { only: ["70"] } }, { type: { only: [null] } },
    { class: { only: ["C"] } }, { class: { only: ["a"] } },
    { registry: { only: [{ name: "Finland" }] } },
    { flag: { only: Array.from({ length: LIST_AT_MOST + 1 }, (_, i) => `Flag ${i}`) } },
  ];
  for (const value of bad) assert.deepEqual(cleanFilter(value), {}, JSON.stringify(value)?.slice(0, 80));
  // At the limit is fine.
  const most = Array.from({ length: LIST_AT_MOST }, (_, i) => `Flag ${i}`);
  assert.deepEqual(cleanFilter({ flag: { except: most } }), { flag: { except: most } });
  assert.deepEqual(cleanFilter({ flag: { only: ["x".repeat(80)] } }), { flag: { only: ["x".repeat(80)] } });
  // Not the caller's lists: a later change to them changes nothing.
  const list = ["Finland"];
  const kept = cleanFilter({ flag: { only: list } });
  list.push("Malta");
  assert.deepEqual(kept, { flag: { only: ["Finland"] } });
});

test("a ship passes every choice that is there; within one choice any value listed counts", () => {
  const judge = compileFilter({ flag: { only: ["Greece", null] }, class: { except: ["B"] } });
  assert.equal(judge.active, true);
  assert.equal(passes(judge, "Greece", 60, "A", "Cyprus"), true);
  assert.equal(passes(judge, null, 60, null, null), true, "an unknown flag listed as null passes");
  assert.equal(passes(judge, "Malta", 70, "A", null), false, "a flag not listed");
  assert.equal(passes(judge, "Greece", 60, "B", null), false, "the class excepted");
  // No filter: everything passes.
  const open = compileFilter({});
  assert.equal(open.active, false);
  assert.equal(passes(open, null, 0, null, null), true);
  // None: nothing passes.
  const none = compileFilter({ type: { only: [] } });
  assert.equal(passes(none, "Finland", 70, "A", null), false);
  // Registered in, never from the flag: a ship whose registry is not known fails "only Cyprus".
  const registry = compileFilter({ registry: { only: ["Cyprus"] } });
  assert.equal(passes(registry, "Cyprus", 70, "A", null), false);
  assert.equal(passes(registry, "Greece", 60, "A", "Cyprus"), true);
  assert.equal(passesFacts(compileFilter({ registry: { only: [null] } }), ["Norway", 80, "A", null]), true);
  // Type: numbers; "except pleasure" lets in a type never seen before.
  const noPleasure = compileFilter({ type: { except: [36, 37] } });
  assert.equal(passes(noPleasure, "Finland", 37, "B", null), false);
  assert.equal(passes(noPleasure, "Finland", 99, "A", null), true);
  // allows() is the same rule for one value.
  assert.equal(allows(undefined, "anything"), true);
  assert.equal(allows({ only: ["A"] }, "A"), true);
  assert.equal(allows({ except: ["A"] }, "A"), false);
  assert.equal(isFiltering({}), false);
  assert.equal(isFiltering({ flag: { only: [] } }), true);
});

test("a search result's facts are checked, and a ship the filter hides is marked", () => {
  assert.deepEqual(cleanShipFacts(["Malta", 70, "A", "Malta"]), ["Malta", 70, "A", "Malta"]);
  assert.deepEqual(cleanShipFacts([null, 140, "C", 7]), [null, 0, null, null]);
  assert.deepEqual(cleanShipFacts(["", 7.5, null, ""]), [null, 0, null, null]);
  assert.equal(cleanShipFacts(["Malta", 70, "A"]), null);
  assert.equal(cleanShipFacts("Malta"), null);
  const base = {
    id: "s:200000004", kind: 0, cls: 3, name: "ST. TEST-ÉCLAIR", match: "name", group: 0, imo: "1000007",
    mmsi: "200000004", callsign: "QX4SE", flag: "Greece", registration: null, hex: null, type: "Passenger ferry",
    operator: null, lat: 37.94, lon: 23.63, ts: 1764599950, near: null, near_km: null, from: "held",
  };
  const ship = cleanResult({ ...base, ship_facts: ["Greece", 60, "A", "Cyprus"] })!;
  assert.deepEqual(ship.ship_facts, ["Greece", 60, "A", "Cyprus"]);
  const onlyMalta = compileFilter({ flag: { only: ["Malta"] } });
  assert.equal(hiddenByFilter(ship, onlyMalta), true);
  assert.equal(hiddenByFilter(ship, compileFilter({ registry: { only: ["Cyprus"] } })), false);
  assert.equal(hiddenByFilter(ship, compileFilter({})), false);
  // No facts (an older engine): never marked. A plane: never.
  const bare = cleanResult(base)!;
  assert.equal(bare.ship_facts, null);
  assert.equal(hiddenByFilter(bare, onlyMalta), false);
  const plane = cleanResult({ ...base, id: "p:000b01", kind: 1, ship_facts: ["Greece", 60, "A", null] })!;
  assert.equal(plane.ship_facts, null);
  assert.equal(hiddenByFilter(plane, onlyMalta), false);
});

test("the panel writes 'except' when unticking from everything, 'only' when ticking from None, nothing when all are ticked", () => {
  const listed: FactValue[] = ["Finland", "Malta", "Greece", "Norway", null];
  const none = { only: [] };
  // From everything (no rule): what is unticked is the exception, however many.
  assert.deepEqual(writeRule(listed, (v) => v !== "Malta"), { except: ["Malta"] });
  assert.deepEqual(writeRule(listed, (v) => v === "Finland"), { except: ["Malta", "Greece", "Norway", null] });
  assert.equal(writeRule(listed, () => true), undefined);
  // From None: what is ticked is the list.
  assert.deepEqual(writeRule(listed, (v) => v === "Finland", none), { only: ["Finland"] });
  assert.deepEqual(writeRule(listed, () => false, none), { only: [] });
  assert.equal(writeRule(listed, () => true, none), undefined, "every box ticked again: no rule");
  // The kind stays as long as the rule is there.
  assert.deepEqual(writeRule(listed, (v) => v === "Finland" || v === "Malta", { only: ["Finland"] }),
    { only: ["Finland", "Malta"] });
  assert.deepEqual(writeRule(listed, (v) => v === "Finland", { except: ["Malta"] }),
    { except: ["Malta", "Greece", "Norway", null] });
  // Type: from every number of the tree, so "everything but pleasure" is short.
  const numbers = treeNumbers(FALLBACK_TYPE_TREE);
  assert.deepEqual(writeRule(numbers, (v) => v !== 36 && v !== 37), { except: [36, 37] });
  // "only Finland" stays only Finland when a ship of another flag arrives (the new flag is not ticked).
  const rule = writeRule(listed, (v) => v === "Finland", none);
  assert.deepEqual(rule, { only: ["Finland"] });
  assert.equal(allows(rule, "Japan"), false);
  assert.deepEqual(writeRule([...listed, "Japan"], (v) => allows(rule, v), rule), { only: ["Finland"] });
  // "everything but Malta" lets a new flag in, and its box comes ticked.
  const butMalta = writeRule(listed, (v) => v !== "Malta");
  assert.equal(allows(butMalta, "Japan"), true);
});

test("one more untick never changes what happens to a value never seen before", () => {
  // 20 flags listed: unticking 10 and unticking 11 both let a 21st flag through.
  const flags: FactValue[] = Array.from({ length: 20 }, (_, i) => `F${String(i).padStart(2, "0")}`);
  for (const unticked of [1, 10, 11, 19, 20]) {
    const rule = writeRule(flags, (v) => flags.indexOf(v) >= unticked);
    assert.ok(rule && "except" in rule, `${unticked} unticked: ${JSON.stringify(rule)}`);
    assert.equal(allows(rule, "F99"), true, `a new flag is held back with ${unticked} unticked`);
  }
  // From None, ticking 1, 10 or 19 of them: a new flag stays out.
  for (const ticked of [1, 10, 19]) {
    const rule = writeRule(flags, (v) => flags.indexOf(v) < ticked, { only: [] });
    assert.ok(rule && "only" in rule);
    assert.equal(allows(rule, "F99"), false);
  }
});

test("Registered in with no registry known: unticking 'Not known' means 'only the known ones', never 'none for good'", () => {
  // The common case live: the one box is "Not known".
  const listed: FactValue[] = [null];
  const rule = writeRule(listed, () => false);
  assert.deepEqual(rule, { except: [null] });
  // Every ship held is hidden now (none has a registry) ...
  assert.equal(allows(rule, null), false);
  // ... and a ship whose registry arrives later passes; its new row comes ticked.
  assert.equal(allows(rule, "Greece"), true);
  const judge = compileFilter({ registry: rule! });
  assert.equal(passes(judge, "Malta", 70, "A", null), false);
  assert.equal(passes(judge, "Malta", 70, "A", "Greece"), true);
  // The same with one registry known.
  assert.deepEqual(writeRule(["Greece", null], (v) => v !== null), { except: [null] });
  // "None" (pressed on purpose) still means none at all.
  assert.deepEqual(writeRule(listed, () => false, { only: [] }), { only: [] });
  // The setting survives the engine's checks.
  assert.deepEqual(cleanFilter({ registry: rule }), { registry: { except: [null] } });
});

test("never more than the engine takes: the other kind is written when it fits", () => {
  // 900 registries and "Not known"; from everything, 450 unticked: except would hold 450, only holds 451.
  const many: FactValue[] = [...Array.from({ length: 900 }, (_, i) => `R${i}`), null];
  const unticked = new Set(many.slice(0, 450));
  const fromAll = writeRule(many, (v) => !unticked.has(v));
  // Neither fits: cut, the only case (more than 800 values listed).
  assert.ok(fromAll && "except" in fromAll && fromAll.except.length === LIST_AT_MOST);
  // 500 values, 450 unticked from everything: except would be 450 long, only (50) fits and means the same now.
  const some: FactValue[] = Array.from({ length: 500 }, (_, i) => `R${i}`);
  const r1 = writeRule(some, (v) => some.indexOf(v) >= 450);
  assert.deepEqual(r1, { only: some.slice(450) });
  // 500 values from None, 450 ticked: only would be 450 long; except (50) fits.
  const r2 = writeRule(some, (v) => some.indexOf(v) < 450, { only: [] });
  assert.deepEqual(r2, { except: some.slice(450) });
  for (const rule of [fromAll, r1, r2]) assert.ok(isFiltering(cleanFilter({ registry: rule })), "the engine would refuse it");
});

test("withRule puts in or takes out one choice and leaves the others", () => {
  // withRule puts in or takes out one choice and leaves the others.
  const filter: ShipFilter = { class: { only: ["A"] } };
  const more = withRule(filter, "flag", { only: ["Finland"] });
  assert.deepEqual(more, { class: { only: ["A"] }, flag: { only: ["Finland"] } });
  assert.deepEqual(withRule(more, "class", undefined), { flag: { only: ["Finland"] } });
  assert.deepEqual(filter, { class: { only: ["A"] } }, "the filter given is not changed");
});

test("the type tree: ten groups, every number 0 to 99 in exactly one; the engine's tree is checked", () => {
  const all = treeNumbers(FALLBACK_TYPE_TREE).sort((a, b) => a - b);
  assert.deepEqual(all, Array.from({ length: 100 }, (_, i) => i));
  assert.deepEqual(TYPE_GROUPS.map((group) => group.id),
    ["cargo", "tanker", "passenger", "fishing", "tug", "pleasure", "highspeed", "military", "other", "none"]);
  assert.deepEqual(TYPE_GROUPS.find((group) => group.id === "military")!.numbers, [35, 55]);
  assert.deepEqual(TYPE_GROUPS.find((group) => group.id === "none")!.numbers, [0]);
  assert.deepEqual(cleanTypeTree(TREE), TREE);
  for (const bad of [null, [], "tree", [{ id: "cargo", label: "Cargo", kinds: [] }],
    [{ id: "cargo", label: "Cargo", kinds: [{ label: "Cargo ship", numbers: [70, 70] }] }],
    [{ id: "cargo", label: "Cargo", kinds: [{ label: "Cargo ship", numbers: [100] }] }],
    [{ id: "", label: "Cargo", kinds: [{ label: "Cargo ship", numbers: [70] }] }]]) {
    assert.equal(cleanTypeTree(bad), FALLBACK_TYPE_TREE, JSON.stringify(bad));
  }
});

test("the rows of a choice: counts of the ships held, most first, then A to Z, 'not known' last", () => {
  const counted: [FactValue, number][] = [["Malta", 3], [null, 2], ["Finland", 7], ["Bahamas", 3], ["Åland", 1]];
  const rows = valueRows("flag", counted, { only: ["Finland", "Japan"] });
  assert.deepEqual(rows.map((row) => [row.name, row.count, row.on]), [
    ["Finland", 7, true], ["Bahamas", 3, false], ["Malta", 3, false], ["Åland", 1, false],
    ["Japan", 0, true],      // in the setting, no ship held has it: listed with 0
    ["Unknown flag", 2, false],
  ]);
  // Registered in: "Not known" always, even with no ship; never the flag.
  assert.deepEqual(valueRows("registry", [], undefined).map((row) => [row.name, row.count]), [["Not known", 0]]);
  assert.deepEqual(valueRows("registry", [["Cyprus", 1], [null, 9]], undefined).map((row) => row.name),
    ["Cyprus", "Not known"]);
  // AIS class: always the three, in that order.
  assert.deepEqual(valueRows("class", [[null, 1], ["B", 4], ["A", 9]], { only: ["A"] })
    .map((row) => [row.name, row.count, row.on]), [["A (ships)", 9, true], ["B (small craft)", 4, false], ["Not known", 1, false]]);
  assert.equal(valueName("flag", null), "Unknown flag");
  assert.equal(valueName("registry", null), "Not known");
  // What a tick is written from.
  assert.deepEqual(listedValues("flag", counted, { only: ["Japan"] }, TREE),
    ["Malta", null, "Finland", "Bahamas", "Åland", "Japan"]);
  assert.deepEqual(listedValues("class", [], undefined, TREE), ["A", "B", null]);
  assert.deepEqual(listedValues("registry", [["Cyprus", 1]], undefined, TREE), ["Cyprus", null]);
  assert.equal(listedValues("type", [], undefined, TREE).length, 13);
  // The counts add up: every ship held is in exactly one row.
  const held = counted.reduce((total, [, count]) => total + count, 0);
  assert.equal(valueRows("flag", counted, undefined).reduce((total, row) => total + row.count, 0), held);
  assert.equal(knownCount("flag", counted, held), held - 2);
  assert.equal(knownCount("type", [[0, 4], [70, 6]], 10), 6);
});

test("the type rows: groups in the tree's order with their detailed types, ticks mixed where partly", () => {
  const counted: [number, number][] = [[70, 5], [71, 1], [37, 4], [0, 2]];
  const rows = typeRows(TREE, counted, { except: [71, 0] });
  assert.deepEqual(rows.map((row) => [row.id, row.count, row.tick]), [["cargo", 6, "mixed"], ["pleasure", 4, "on"], ["none", 2, "off"]]);
  assert.deepEqual(rows[0]!.kinds.map((kind) => [kind.label, kind.count, kind.tick]),
    [["Cargo ship", 5, "on"], ["Cargo ship, hazard category A", 1, "off"]], "detailed types no ship has are left out");
  // A group no ship has but the setting names stays; one neither has nor names goes.
  const named = typeRows(TREE, [[70, 5]], { only: [36] });
  assert.deepEqual(named.map((row) => [row.id, row.count, row.tick]), [["cargo", 5, "off"], ["pleasure", 0, "mixed"]]);
  assert.deepEqual(named[1]!.kinds.map((kind) => kind.label), ["Sailing"]);
  // The group counts add up to the ships held.
  assert.equal(rows.reduce((total, row) => total + row.count, 0), 12);
});

test("the find box: letters without case or accents", () => {
  assert.equal(findMatches("Curaçao", "curacao"), true);
  assert.equal(findMatches("United Kingdom", "  KING "), true);
  assert.equal(findMatches("Åland", "aland"), true);
  assert.equal(findMatches("Malta", "fin"), false);
  assert.equal(findMatches("Malta", ""), true);
  assert.equal(nothingFoundWords("flag", " xyz "), 'No flag holds "xyz"');
  assert.equal(nothingFoundWords("registry", "q"), 'No registry holds "q"');
});

test("the words: the summary, the note on the map, the coverage line, the readout's tip", () => {
  assert.equal(summaryWords(1204, 18900, true), `Showing ${n(1204)} of ${n(18900)} ships`);
  assert.equal(summaryWords(18900, 18900, false), `Showing every ship: ${n(18900)}`);
  assert.equal(noteWords(1204, 18900), `Filtered: ${n(1204)} of ${n(18900)} ships`);
  assert.equal(noteWords(0, 1), "Filtered: 0 of 1 ship");
  assert.equal(readoutTip(1204, 18900), `${n(1204)} of ${n(18900)} ships held pass your filter`);
  assert.equal(coverageWords("flag", 2931, 18900), `Known for ${n(2931)} of ${n(18900)} ships`);
  assert.equal(coverageWords("flag", 18900, 18900), "", "every ship has a flag: no line");
  assert.equal(coverageWords("registry", 15, 30),
    "Known for 15 of 30 ships. Only ships whose details you opened. Never guessed from the flag.");
  assert.match(coverageWords("registry", 30, 30), /^Known for 30 of 30 ships\. Only ships/, "always on Registered in");
});
