// The plane filter's rules (docs/ARCHITECTURE.md, "Plane filters"), without a page.

import assert from "node:assert/strict";
import { test } from "node:test";

import { canUnfold, treeRows, treeShapeKey, writeRule } from "./filterlogic";
import {
  airlineNamesWords, altitudeBand, bandAt, bandIndex, cleanAirlineNames, cleanFamilies, cleanPlaneFacts, cleanPlaneFilter,
  compilePlaneFilter, FALLBACK_FAMILIES, familyTree, kindAt, kindIndex, PLANE_LIST_AT_MOST, planeCoverageWords,
  planeKnownCount, planeListedValues, planeNoteWords, planeNothingFoundWords, planeReadoutTip, planeSummaryWords,
  planeValueName, planeValueRows, passesPlane, passesPlaneFacts, validPlaneEntry,
} from "./planefilterlogic";
import { cleanResult, hiddenByFilter } from "./searchlogic";
import { compileFilter } from "./filterlogic";
import type { PlaneFamily } from "./protocol";

test("the altitude bands: on the ground, below 10,000, 10,000 to 30,000 (both ends in), above 30,000", () => {
  assert.equal(altitudeBand(0), "ground");
  assert.equal(altitudeBand(-75), "low", "below sea level, in the air");
  assert.equal(altitudeBand(9975), "low");
  assert.equal(altitudeBand(10000), "mid");
  assert.equal(altitudeBand(30000), "mid");
  assert.equal(altitudeBand(30025), "high");
  assert.equal(altitudeBand(null), null);
  assert.equal(altitudeBand(Number.NaN), null);
  for (const band of ["ground", "low", "mid", "high", null] as const) assert.equal(bandAt(bandIndex(band)), band);
  for (const kind of ["airliner", "cargo", "military", "other", null] as const) assert.equal(kindAt(kindIndex(kind)), kind);
});

test("the setting is checked as the engine checks it; anything malformed is no filter", () => {
  const good = {
    airline: { only: ["BAW", null] }, type: { except: ["A320", "B38M", null] }, country: { only: ["Ireland"] },
    kind: { except: ["military"] }, altitude: { only: ["high", "mid"] },
  };
  assert.deepEqual(cleanPlaneFilter(good), good);
  assert.deepEqual(cleanPlaneFilter({ kind: { except: [] } }), {}, "except nothing is no rule");
  assert.deepEqual(cleanPlaneFilter({ kind: { only: [] } }), { kind: { only: [] } }, "only nothing is kept");
  for (const bad of [
    null, [], "x", { flag: { only: [] } }, { airline: { only: ["baw"] } }, { airline: { only: ["BA"] } },
    { type: { only: ["A3200"] } }, { type: { only: ["a320"] } }, { kind: { only: ["spaceship"] } },
    { altitude: { only: ["space"] } }, { country: { only: [""] } }, { country: { only: ["x".repeat(81)] } },
    { airline: { only: ["BAW", "BAW"] } }, { airline: { only: ["BAW"], except: [] } }, { airline: { any: [] } },
    { airline: { only: Array.from({ length: PLANE_LIST_AT_MOST + 1 }, () => null) } }, { kind: { only: [7] } },
  ]) assert.deepEqual(cleanPlaneFilter(bad), {}, JSON.stringify(bad)?.slice(0, 80));
  assert.equal(validPlaneEntry("country", "Côte d'Ivoire"), true);
  assert.equal(validPlaneEntry("type", null), true);
});

test("a plane passes when it passes every choice that is there", () => {
  const judge = compilePlaneFilter({ airline: { only: ["BAW", null] }, altitude: { except: ["ground"] } });
  assert.equal(judge.active, true);
  assert.equal(passesPlane(judge, "BAW", "A320", "United Kingdom", "airliner", "high"), true);
  assert.equal(passesPlane(judge, null, "C172", "France", "light", "low"), true, "Private or unknown is listed as null");
  assert.equal(passesPlane(judge, "RYR", "B738", "Ireland", "airliner", "high"), false, "an airline not listed");
  assert.equal(passesPlane(judge, "BAW", "A320", "United Kingdom", "airliner", "ground"), false, "on the ground");
  assert.equal(passesPlane(judge, "BAW", "A320", "United Kingdom", "airliner", null), true, "an unknown altitude passes except");
  assert.equal(passesPlane(compilePlaneFilter({}), null, null, null, null, null), true);
  assert.equal(passesPlane(compilePlaneFilter({ kind: { only: [] } }), "BAW", "A320", null, "airliner", "high"), false);
  assert.equal(passesPlaneFacts(judge, ["BAW", "A320", null, "airliner", 0]), false, "altitude 0 is on the ground");
  assert.equal(passesPlaneFacts(judge, ["BAW", "A320", null, "airliner", 12000]), true);
});

test("a search result's plane facts are checked, and a plane the plane filter hides is marked", () => {
  assert.deepEqual(cleanPlaneFacts(["BRL", "A20N", null, "airliner", 12000]), ["BRL", "A20N", null, "airliner", 12000]);
  assert.deepEqual(cleanPlaneFacts(["", 7, "", "spaceship", "high"]), [null, null, null, null, null]);
  assert.equal(cleanPlaneFacts(["BRL", "A20N", null, "airliner"]), null);
  const base = { id: "p:000b01", kind: 1, cls: 1, name: "BRL204", lat: 60, lon: 25, ts: 1 };
  const plane = cleanResult({ ...base, plane_facts: ["BRL", "A20N", null, "airliner", 12000] })!;
  assert.deepEqual(plane.plane_facts, ["BRL", "A20N", null, "airliner", 12000]);
  assert.equal(plane.ship_facts, null);
  const ship = cleanResult({ ...base, id: "s:200000001", kind: 0, plane_facts: ["BRL", "A20N", null, "airliner", 1] })!;
  assert.equal(ship.plane_facts, null, "a ship never carries plane facts");
  const ships = compileFilter({});
  assert.equal(hiddenByFilter(plane, ships, compilePlaneFilter({ airline: { except: ["BRL"] } })), true);
  assert.equal(hiddenByFilter(plane, ships, compilePlaneFilter({ airline: { only: ["BRL"] } })), false);
  assert.equal(hiddenByFilter(plane, compileFilter({ flag: { only: [] } }), compilePlaneFilter({})), false,
    "the ship filter never marks a plane");
  assert.equal(hiddenByFilter(plane, ships), false, "no plane judge: never marked");
});

const FAMILIES: PlaneFamily[] = [
  { id: "narrow", label: "Airliners, narrow-body", codes: ["A320", "B738"] },
  { id: "wide", label: "Airliners, wide-body", codes: ["B789"] },
  { id: "other", label: "Other types", codes: [] },
  { id: "none", label: "Not reported", codes: [null] },
];

test("the type families: checked, and every code no family holds joins Other types", () => {
  assert.deepEqual(cleanFamilies(FAMILIES), FAMILIES);
  assert.equal(cleanFamilies(undefined), FALLBACK_FAMILIES);
  assert.equal(cleanFamilies([{ id: "narrow", label: "x", codes: ["A320", "A320"] }]), FALLBACK_FAMILIES, "a code twice");
  assert.equal(cleanFamilies([{ id: "narrow", label: "x", codes: ["a320"] }]), FALLBACK_FAMILIES, "a bad code");
  assert.equal(cleanFamilies([FAMILIES[0]]), FALLBACK_FAMILIES, "no other and no none");
  const tree = familyTree(FAMILIES, ["ZZZZ", "A320", null, "C17"]);
  assert.deepEqual(tree.find((group) => group.id === "other")!.kinds.map((kind) => kind.values), [["C17"], ["ZZZZ"]]);
  assert.deepEqual(tree.find((group) => group.id === "none")!.kinds, [{ label: "No type code sent", values: [null] }]);
  // The rows: a family nothing has is left out; a code the setting names stays with 0.
  const rows = treeRows(tree, [["A320", 5], ["ZZZZ", 2], [null, 1]], { except: ["B789"] });
  assert.deepEqual(rows.map((row) => [row.id, row.count, row.tick]),
    [["narrow", 5, "on"], ["wide", 0, "off"], ["other", 2, "on"], ["none", 1, "on"]]);
  assert.deepEqual(rows[0]!.kinds.map((kind) => kind.label), ["A320"], "B738: nothing has it, nothing names it");
  // The planes' list: a code nothing has is not listed because an "except" names it (a family unticked).
  const quiet = treeRows(tree, [["A320", 5]], { except: ["A320", "B738"] }, true);
  assert.deepEqual(quiet.map((row) => [row.id, row.tick, row.kinds.map((kind) => kind.label)]), [["narrow", "off", ["A320"]]]);
  const onlyNamed = treeRows(tree, [["A320", 5]], { only: ["B738"] }, true);
  assert.deepEqual(onlyNamed[0]!.kinds.map((kind) => [kind.label, kind.count, kind.tick]), [["A320", 5, "off"], ["B738", 0, "on"]]);
  // Every code of the tree is listed: unticking a family hides codes never seen too.
  const listed = planeListedValues("type", [["A320", 5]], undefined, tree);
  assert.ok(listed.includes("B738") && listed.includes("B789") && listed.includes(null) && listed.includes("C17"));
  const narrowOff = writeRule(listed, (value) => value !== "A320" && value !== "B738", undefined, PLANE_LIST_AT_MOST);
  assert.deepEqual(narrowOff, { except: ["A320", "B738"] });
});

test("the Type list is built again when one code of Other types takes another's place", () => {
  // One plane reported ZZZ1, then ZZZ2: as many rows as before, but not the same rows.
  const before = familyTree(FAMILIES, ["A320", "ZZZ1"]);
  const after = familyTree(FAMILIES, ["A320", "ZZZ2"]);
  assert.equal(before.map((g) => g.kinds.length).join(","), after.map((g) => g.kinds.length).join(","),
    "the same number of rows in every family (what the list was built again on before)");
  assert.notEqual(treeShapeKey(before), treeShapeKey(after));
  assert.equal(treeShapeKey(familyTree(FAMILIES, ["ZZZ1", "A320"])), treeShapeKey(before), "the same codes: kept");
  assert.notEqual(treeShapeKey(familyTree(FAMILIES, ["ZZZ1", "ZZZ2"])), treeShapeKey(before), "a code joins");
  // "Not reported" has nothing to unfold (its one row says the same); every other family with a code has.
  const unfold = Object.fromEntries(familyTree(FAMILIES, ["C17"]).map((g) => [g.id, canUnfold(g)]));
  assert.deepEqual(unfold, { narrow: true, wide: true, other: true, none: false });
  assert.equal(canUnfold({ id: "other", label: "Other types", kinds: [] }), false, "no code: nothing to unfold");
  assert.equal(canUnfold({ id: "none", label: "Not reported", kinds: [{ label: "Not reported", values: [0] }] }), true,
    "the ships' Not reported (type 0) is unchanged");
});

test("the rows of Airline, Country, Kind and Altitude", () => {
  const names = cleanAirlineNames({ BAW: "British Airways", bad: "x", RYR: "", EIN: "Aer Lingus" });
  assert.deepEqual([...names], [["BAW", "British Airways"], ["EIN", "Aer Lingus"]]);
  assert.equal(planeValueName("airline", "BAW", names), "British Airways (BAW)");
  assert.equal(planeValueName("airline", "NAX", names), "NAX (name not in the list)");
  assert.equal(planeValueName("airline", null, names), "Private or unknown");
  assert.equal(planeValueName("country", null, names), "Not known");
  assert.equal(planeValueName("kind", "cargo", names), "Cargo airline");
  assert.equal(planeValueName("altitude", "mid", names), "10,000 to 30,000 ft");
  const airlines = planeValueRows("airline", [["EIN", 3], [null, 9], ["BAW", 7]], { except: ["EIN"] }, names);
  assert.deepEqual(airlines.map((row) => [row.value, row.count, row.on]),
    [["BAW", 7, true], ["EIN", 3, false], [null, 9, true]], "most first, Private or unknown last");
  const named = planeValueRows("country", [["Ireland", 2]], { only: ["Malta"] }, names);
  assert.deepEqual(named.map((row) => [row.value, row.count, row.on]),
    [["Ireland", 2, false], ["Malta", 0, true], [null, 0, false]]);
  const kinds = planeValueRows("kind", [["airliner", 10], [null, 1]], undefined, names);
  assert.deepEqual(kinds.map((row) => row.value),
    ["airliner", "cargo", "business", "light", "helicopter", "military", "glider", "other", null], "always every kind");
  const bands = planeValueRows("altitude", [], { only: ["high"] }, names);
  assert.deepEqual(bands.map((row) => [row.value, row.on]),
    [["ground", false], ["low", false], ["mid", false], ["high", true], [null, false]]);
});

test("the words", () => {
  assert.equal(planeSummaryWords(1204, 3100, true), "Showing 1,204 of 3,100 planes");
  assert.equal(planeSummaryWords(1, 1, false), "Showing every plane: 1");
  assert.equal(planeNoteWords(5, 1), "Filtered: 5 of 1 plane");
  assert.equal(planeReadoutTip(12, 40), "12 of 40 planes held pass your filter");
  assert.equal(planeKnownCount([["BAW", 3], [null, 2]], 5), 3);
  assert.equal(planeCoverageWords("airline", 3, 5), "Known for 3 of 5 planes. From the first three letters of the callsign.");
  assert.equal(planeCoverageWords("airline", 3, 5, "wikidata"),
    "Known for 3 of 5 planes. From the first three letters of the callsign. Names from Wikidata.");
  assert.equal(planeCoverageWords("airline", 3, 5, "made-up"),
    "Known for 3 of 5 planes. From the first three letters of the callsign. Names made up, like the planes.");
  assert.equal(airlineNamesWords("<b>x</b>"), "", "anything else: nothing said");
  assert.match(planeCoverageWords("country", 5, 5), /^Known for 5 of 5 planes\. The country that gave/);
  assert.equal(planeCoverageWords("kind", 5, 5), "");
  assert.equal(planeCoverageWords("type", 4, 5), "Known for 4 of 5 planes");
  assert.equal(planeNothingFoundWords("airline", " zz "), 'No airline holds "zz"');
});
