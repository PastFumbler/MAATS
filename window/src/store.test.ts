import assert from "node:assert/strict";
import { test } from "node:test";

import { lonDelta, offsetBetween, travelled } from "./motion";
import { I, KIND_PLANE, KIND_SHIP } from "./protocol";
import type { Item } from "./protocol";
import { FleetStore } from "./store";

const T0 = 1_764_600_000;

interface Point { lat: number; lon: number; }

function plane(id: string, lat: number, lon: number, ts: number, speed = 450,
  course: number | null = 90): Item {
  return [id, KIND_PLANE, lat, lon, speed, course, ts, course, 1, `FLT${id}`, 36, 35000];
}

/** A plane's report with its four facts for the plane filter. */
const withFacts = (item: Item, ...facts: (string | null)[]): Item => [...item.slice(0, 12), ...facts] as unknown as Item;

function shown(store: FleetStore, id: string, now: number): Point {
  const slot = store.slotOf(id)!;
  store.advance(now, slot, slot + 1);
  return { lon: store.cols.pos[2 * slot]!, lat: store.cols.pos[2 * slot + 1]! };
}

/** Metres between two positions. */
function gap(a: Point, b: Point): number {
  return offsetBetween(a.lat, a.lon, b.lat, b.lon, { distance: 0, bearing: 0 }).distance;
}

test("objects are added, found, updated and given back as items", () => {
  const store = new FleetStore(KIND_SHIP);
  const item: Item = ["s:1", KIND_SHIP, 51.5, 1.25, 12.3, null, T0, null, 2, null, null, null];
  store.apply(item, T0);
  store.apply(["s:2", KIND_SHIP, 10, 20, 8, 45, T0, 44, 1, "EVER TEST", 366, null], T0);
  assert.equal(store.count, 2);
  // A ship's item ends with its four facts for the filter; a report without them (an older engine) gives none known.
  assert.deepEqual(store.itemAt(store.slotOf("s:1")!), [...item, null, 0, null, null]);
  assert.equal(store.nameAt(store.slotOf("s:2")!), "EVER TEST");
  store.apply(["s:1", KIND_SHIP, 51.6, 1.25, 14, 0, T0 + 5, 2, 3, "NAMED", 120, null], T0 + 5);
  assert.equal(store.count, 2);
  assert.equal(store.itemAt(store.slotOf("s:1")!)[9], "NAMED");
});

test("removing keeps the arrays dense and every other object intact", () => {
  const store = new FleetStore(KIND_PLANE, 2);
  for (let i = 0; i < 9; i++) store.apply(plane(`p:${i}`, i, 10 * i, T0, 0), T0);
  assert.equal(store.count, 9);
  assert.equal(store.remove("p:3"), true);
  assert.equal(store.remove("p:3"), false);
  assert.equal(store.remove("p:8"), true);
  assert.equal(store.count, 7);
  assert.equal(store.slotOf("p:3"), undefined);
  for (const i of [0, 1, 2, 4, 5, 6, 7]) {
    const slot = store.slotOf(`p:${i}`)!;
    assert.ok(slot < store.count);
    assert.equal(store.idAt(slot), `p:${i}`);
    // (A plane sent without its four facts is given back with them, each null; an engine that never sent
    // a shape gets no shape position back.)
    assert.deepEqual(store.itemAt(slot), [...plane(`p:${i}`, i, 10 * i, T0, 0), null, null, null, null]);
    assert.deepEqual(shown(store, `p:${i}`, T0 + 20), { lat: i, lon: 10 * i });
  }
  store.apply(plane("p:new", 1, 1, T0), T0);
  assert.equal(store.slotOf("p:new"), 7);
  store.clear();
  assert.equal(store.count, 0);
  assert.equal(store.slotOf("p:1"), undefined);
});

test("the shown position follows the course at the reported speed", () => {
  const store = new FleetStore(KIND_PLANE);
  store.apply(plane("p:a", 48, 11, T0, 480, 135), T0);
  const exact = travelled(48, 11, 480, 135, 30, { lat: 0, lon: 0 });
  assert.ok(gap(shown(store, "p:a", T0 + 30), exact) < 1);
  assert.ok(gap(shown(store, "p:a", T0 + 30), { lat: 48, lon: 11 }) > 7000);
});

test("after the cap the object stops, and after three caps it fades", () => {
  const store = new FleetStore(KIND_PLANE);
  store.apply(plane("p:a", 48, 11, T0), T0);
  const atCap = shown(store, "p:a", T0 + 60);
  assert.deepEqual(shown(store, "p:a", T0 + 61), atCap);
  assert.deepEqual(shown(store, "p:a", T0 + 900), atCap);
  const alpha = () => store.cols.colour[4 * store.slotOf("p:a")! + 3];
  shown(store, "p:a", T0 + 179);
  assert.equal(alpha(), 255);
  shown(store, "p:a", T0 + 300);
  assert.equal(alpha(), 102);
  store.apply(plane("p:a", 48, 12, T0 + 301), T0 + 301);
  assert.equal(alpha(), 255);
});

test("a ship that reported itself stopped is not dimmed, a moving one is", () => {
  const store = new FleetStore(KIND_SHIP);
  store.apply(["s:moored", KIND_SHIP, 5, 6, 0, null, T0, null, 0, null, null, null], T0);
  store.apply(["s:sailing", KIND_SHIP, 7, 8, 12, 90, T0, 90, 0, null, null, null], T0);
  const alpha = (id: string) => store.cols.colour[4 * store.slotOf(id)! + 3];
  store.advance(T0 + 6 * 3600);    // six hours without a word, as moored ships do
  assert.equal(alpha("s:moored"), 255);
  assert.equal(alpha("s:sailing"), 102);
  // A plane standing still is dimmed like any other: planes report every second.
  const planes = new FleetStore(KIND_PLANE);
  planes.apply(plane("p:a", 48, 11, T0, 0, null), T0);
  planes.advance(T0 + 300);
  assert.equal(planes.cols.colour[4 * planes.slotOf("p:a")! + 3], 102);
});

test("standing objects stay where they were reported", () => {
  const store = new FleetStore(KIND_SHIP);
  store.apply(["s:1", KIND_SHIP, 5, 6, 14, null, T0, null, 0, null, null, null], T0);
  store.apply(["s:2", KIND_SHIP, 7, 8, 0.2, 90, T0, 90, 0, null, null, null], T0);
  assert.deepEqual(shown(store, "s:1", T0 + 100), { lat: 5, lon: 6 });
  assert.deepEqual(shown(store, "s:2", T0 + 100), { lat: 7, lon: 8 });
});

/**
 * Feeds a report that disagrees with where the object is shown, then samples
 * the slide every 10 ms. Returns the largest step between two samples, in metres.
 */
function largestStepDuringSlide(store: FleetStore, id: string, report: Item, arrival: number): number {
  const before = shown(store, id, arrival);
  store.apply(report, arrival);
  let previous = shown(store, id, arrival);
  assert.ok(gap(before, previous) < 0.01, "the object jumped when the report arrived");
  let largest = 0;
  for (let ms = 10; ms <= 1500; ms += 10) {
    const current = shown(store, id, arrival + ms / 1000);
    largest = Math.max(largest, gap(previous, current));
    previous = current;
  }
  const [, , lat, lon, speed, course, ts] = report;
  const track = travelled(lat, lon, speed, course, arrival + 1.5 - ts, { lat: 0, lon: 0 });
  assert.ok(gap(previous, track) < 1, "the object did not end on its new track");
  return largest;
}

test("a new report is reached by sliding, not jumping", () => {
  const store = new FleetStore(KIND_PLANE);
  store.apply(plane("p:a", 48, 11, T0, 450, 90), T0);
  // Ten seconds on, the plane turns out to be about 600 m north of where it is drawn.
  const report = plane("p:a", 48.0054, 11.031, T0 + 10, 450, 80);
  const step = largestStepDuringSlide(store, "p:a", report, T0 + 10);
  // 450 knots is 2.3 m per 10 ms; the slide adds at most 600 m * 1.5 / 100 on top.
  assert.ok(step > 2 && step < 2.4 + 9.5, `largest step was ${step} m`);
});

test("sliding across the 180 degree line takes the short way", () => {
  const store = new FleetStore(KIND_PLANE);
  store.apply(plane("p:a", 10, 179.995, T0, 450, 90), T0);
  const report = plane("p:a", 10.002, -179.97, T0 + 8, 450, 90);
  const step = largestStepDuringSlide(store, "p:a", report, T0 + 8);
  // The report is about 2 km from where the plane is drawn; the long way round is 40,000 km.
  assert.ok(step < 40, `largest step was ${step} m`);
  const { lon } = shown(store, "p:a", T0 + 20);
  assert.ok(lon >= -180 && lon < 180);
  assert.ok(Math.abs(lonDelta(180, lon)) < 0.2);
});

test("sliding next to the pole stays smooth", () => {
  const store = new FleetStore(KIND_PLANE);
  store.apply(plane("p:a", 89.95, 20, T0, 450, 0), T0);
  // The next report is on the far side of the pole: the longitudes differ by 160 degrees.
  const report = plane("p:a", 89.97, -140, T0 + 30, 450, 180);
  const step = largestStepDuringSlide(store, "p:a", report, T0 + 30);
  assert.ok(step < 60, `largest step was ${step} m`);
});

test("counting in view understands a box that spans the 180 degree line", () => {
  const store = new FleetStore(KIND_PLANE);
  store.apply(plane("p:a", 0, 179, T0, 0), T0);
  store.apply(plane("p:b", 0, -179, T0, 0), T0);
  store.apply(plane("p:c", 0, 0, T0, 0), T0);
  store.advance(T0);
  assert.equal(store.countInView([170, -10, -170, 10]), 2);
  assert.equal(store.countInView([-10, -10, 10, 10]), 1);
  assert.equal(store.countInView([-180, -90, 180, 90]), 3);
  assert.deepEqual(store.slotsInView([170, -10, -170, 10], 1, []), [0]);
});

// ---------------------------------------------------------------- the ship filter's shown slots

type Facts = [flag: string | null, type: number, cls: "A" | "B" | null, registry: string | null];

/** A made-up ship at (lat, lon) with the four facts of the filter. */
function ship(id: string, lat: number, lon: number, facts: Facts, ts = T0): Item {
  return [id, KIND_SHIP, lat, lon, 0, null, ts, null, 1, `NAME ${id}`, 100, null, ...facts];
}

/** Every slot still holds what was reported for the id in it, and the slot map agrees. */
function assertWhole(store: FleetStore, reports: Map<string, Item>): void {
  assert.equal(store.count, reports.size);
  for (let slot = 0; slot < store.count; slot++) {
    const id = store.idAt(slot);
    assert.equal(store.slotOf(id), slot, `the slot map is wrong for ${id}`);
    assert.deepEqual(store.itemAt(slot), reports.get(id), `slot ${slot} does not hold ${id}`);
    assert.equal(store.nameAt(slot), `NAME ${id}`);
  }
}

test("a ship's facts are kept, given back, and changes to them are noticed", () => {
  const store = new FleetStore(KIND_SHIP);
  const first = ship("s:1", 5, 6, ["Finland", 70, "A", null]);
  store.apply(first, T0);
  assert.deepEqual(store.itemAt(0), first);
  assert.equal(store.flagAt(0), "Finland");
  assert.equal(store.aisClassAt(0), "A");
  const version = store.factsVersion;
  store.apply(ship("s:1", 5.1, 6, ["Finland", 70, "A", null], T0 + 5), T0 + 5);
  assert.equal(store.factsVersion, version, "a new position is no change of the facts");
  store.apply(ship("s:1", 5.1, 6, ["Finland", 70, "A", "Malta"], T0 + 6), T0 + 6);
  assert.ok(store.factsVersion > version);
  assert.equal(store.registryAt(0), "Malta");
  // A type out of 0 to 99, or not a whole number, is "not reported"; an unknown class is null.
  store.apply(ship("s:2", 0, 0, ["Greece", 140, "C" as "A", null]), T0);
  assert.deepEqual(store.itemAt(store.slotOf("s:2")!).slice(12), ["Greece", 0, null, null]);
  // A plane sent without its four facts ("Plane filters") is given back with them, each null; without
  // a shape ("Plane shapes", an older engine) it is given back without one too.
  const planes = new FleetStore(KIND_PLANE);
  planes.apply(plane("p:a", 48, 11, T0), T0);
  assert.deepEqual(planes.itemAt(0).slice(12), [null, null, null, null]);
});

test("a plane's facts and altitude band are kept, given back, and changes to them are noticed", () => {
  const store = new FleetStore(KIND_PLANE);
  const first = withFacts(plane("p:a", 48, 11, T0), "BAW", "A320", "United Kingdom", "airliner");
  store.apply(first, T0);
  // (Sent without a shape, by an engine older than the shapes: given back without one, as sent.)
  assert.deepEqual(store.itemAt(0), first);
  assert.equal(store.airlineAt(0), "BAW");
  assert.equal(store.typeCodeAt(0), "A320");
  assert.equal(store.countryAt(0), "United Kingdom");
  assert.equal(store.planeKindAt(0), "airliner");
  assert.equal(store.bandAt(0), "high", "35,000 ft");
  const version = store.factsVersion;
  store.apply(withFacts(plane("p:a", 48.1, 11, T0 + 5), "BAW", "A320", "United Kingdom", "airliner"), T0 + 5);
  assert.equal(store.factsVersion, version, "a new position at the same height is no change of the facts");
  const lower = plane("p:a", 48.2, 11, T0 + 6);
  lower[I.alt] = 9000;
  store.apply(withFacts(lower, "BAW", "A320", "United Kingdom", "airliner"), T0 + 6);
  assert.ok(store.factsVersion > version, "a new altitude band is a change");
  assert.equal(store.bandAt(0), "low");
  // A kind that is not one of PLANE_KINDS is "not known"; empty text is null.
  store.apply(withFacts(plane("p:b", 1, 1, T0), "", "ZZZZ", null, "spaceship"), T0);
  const slot = store.slotOf("p:b")!;
  assert.deepEqual(store.itemAt(slot).slice(12), [null, "ZZZZ", null, null]);
  // The facts move with their plane when slots change places.
  store.setShown(store.slotOf("p:a")!, false);
  assert.equal(store.airlineAt(store.slotOf("p:a")!), "BAW");
  assert.equal(store.typeCodeAt(store.slotOf("p:b")!), "ZZZZ");
  store.remove("p:a");
  assert.equal(store.typeCodeAt(store.slotOf("p:b")!), "ZZZZ");
});

test("a plane's shape is kept per slot, sizes the plane, follows it through slots, and its changes are noticed", () => {
  const store = new FleetStore(KIND_PLANE, 2);
  const shaped = (id: string, shape: unknown, span: number | null = 36): Item => {
    const item = withFacts(plane(id, 1, 1, T0), null, null, null, null, shape as string);
    item[I.size] = span;
    return item;
  };
  store.apply(shaped("p:a", "jet4", 64.4), T0);
  store.apply(shaped("p:b", "fighter", 9.9), T0);
  store.apply(shaped("p:c", "spaceship", null), T0);
  store.apply(plane("p:d", 1, 1, T0), T0);                              // an older engine: no shape at all
  assert.deepEqual(["p:a", "p:b", "p:c", "p:d"].map((id) => store.shapeAt(store.slotOf(id)!)),
    ["jet4", "fighter", "generic", "generic"]);
  assert.deepEqual(store.itemAt(store.slotOf("p:a")!).slice(12), [null, null, null, null, "jet4"]);
  assert.equal(store.itemAt(store.slotOf("p:c")!)[I.planeShape], null);
  // The wingspan is the width of the wings: the fighter's are narrower than its cell; no wingspan: the typical one.
  const metres = (id: string) => store.cols.metres[store.slotOf(id)!]!;
  assert.ok(Math.abs(metres("p:a") - 64.4) < 1e-4);
  assert.ok(Math.abs(metres("p:b") - 9.9 / 0.65) < 1e-4);
  assert.equal(metres("p:c"), 35);
  const version = store.shapesVersion;
  store.apply(shaped("p:a", "jet4", 64.4), T0 + 5);
  assert.equal(store.shapesVersion, version, "the same shape again is no change");
  store.apply(shaped("p:a", "widebody", 64.4), T0 + 6);
  assert.ok(store.shapesVersion > version);
  // It moves with its plane when slots change places, and when one is removed.
  store.setShown(store.slotOf("p:a")!, false);
  store.remove("p:b");
  assert.equal(store.shapeAt(store.slotOf("p:a")!), "widebody");
  assert.equal(store.shapeAt(store.slotOf("p:c")!), "generic");
  store.partition((slot) => store.idAt(slot) !== "p:c");
  assert.equal(store.shapeAt(store.slotOf("p:a")!), "widebody");
  assert.equal(store.shapeAt(store.slotOf("p:d")!), "generic");
});

test("an engine older than the shapes gets items of 16 positions back, so the hover card leaves 'Shape' out", () => {
  const old = new FleetStore(KIND_PLANE);
  old.apply(withFacts(plane("p:a", 1, 1, T0), "BAW", "A320", null, "airliner"), T0);
  assert.equal(old.shapesSent, false);
  assert.equal(old.itemAt(0).length, I.planeShape);
  // Once the engine sends shapes, every plane has position 16 (null: the generic plane).
  const fresh = new FleetStore(KIND_PLANE);
  fresh.apply(withFacts(plane("p:a", 1, 1, T0), null, null, null, null, null), T0);
  fresh.apply(withFacts(plane("p:b", 1, 1, T0), null, null, null, null, "helicopter"), T0);
  assert.equal(fresh.shapesSent, true);
  assert.equal(fresh.itemAt(fresh.slotOf("p:a")!).length, I.planeShape + 1);
  assert.equal(fresh.itemAt(fresh.slotOf("p:a")!)[I.planeShape], null);
  assert.equal(fresh.itemAt(fresh.slotOf("p:b")!)[I.planeShape], "helicopter");
  // Ships are not touched.
  const ships = new FleetStore(KIND_SHIP);
  ships.apply(["s:1", KIND_SHIP, 1, 1, 0, null, T0, null, 1, null, null, null, null, 0, null, null], T0);
  assert.equal(ships.itemAt(0).length, 16);
});

test("hidden ships leave the shown slots, which stay together; nothing is lost on the way", () => {
  const store = new FleetStore(KIND_SHIP, 2);
  const reports = new Map<string, Item>();
  for (let i = 0; i < 12; i++) {
    const report = ship(`s:${i}`, i, i, [i % 2 ? "Malta" : "Finland", 70 + (i % 3), i % 4 ? "A" : "B", null]);
    reports.set(`s:${i}`, report);
    store.apply(report, T0);
  }
  assert.equal(store.shown, 12, "everything is shown until told otherwise");
  // Hide every Malta ship one at a time, as reports of them arrive.
  for (let i = 1; i < 12; i += 2) store.setShown(store.slotOf(`s:${i}`)!, false);
  assert.equal(store.shown, 6);
  for (let slot = 0; slot < store.count; slot++) {
    assert.equal(store.flagAt(slot) === "Finland", slot < store.shown, `slot ${slot} is on the wrong side`);
  }
  assertWhole(store, reports);
  // Only shown slots are counted in view or offered for labels.
  store.advance(T0);
  assert.equal(store.countInView([-180, -90, 180, 90]), 6);
  assert.equal(store.slotsInView([-180, -90, 180, 90], 100, []).length, 6);
  // A newcomer joins the shown; a removed shown ship and a removed hidden one leave no gap.
  const late = ship("s:late", 1, 1, ["Japan", 30, "B", null]);
  reports.set("s:late", late);
  assert.equal(store.apply(late, T0), 6);
  assert.equal(store.shown, 7);
  for (const id of ["s:0", "s:3"]) {
    store.remove(id);
    reports.delete(id);
  }
  assert.equal(store.shown, 6);
  assertWhole(store, reports);
  for (let slot = 0; slot < store.shown; slot++) assert.notEqual(store.flagAt(slot), "Malta");
  // Shown again: it moves back across the line.
  const again = store.setShown(store.slotOf("s:5")!, true);
  assert.equal(again, 6);
  assert.equal(store.shown, 7);
  assertWhole(store, reports);
  store.clear();
  assert.equal(store.shown, 0);
});

test("a change of the filter sorts the whole store in one pass, moving only the ships on the wrong side", () => {
  const store = new FleetStore(KIND_SHIP);
  const reports = new Map<string, Item>();
  for (let i = 0; i < 50; i++) {
    const report = ship(`s:${i}`, i / 2, i, [i % 3 ? "Malta" : "Finland", 70, "A", null]);
    reports.set(`s:${i}`, report);
    store.apply(report, T0);
  }
  const versions = [store.slotsVersion, store.lookVersion];
  // s:0 is Finnish and already in front: it stays where it is.
  store.partition((slot) => store.flagAt(slot) === "Finland");
  assert.equal(store.shown, 17);
  assert.ok(store.slotsVersion > versions[0]! && store.lookVersion > versions[1]!, "deck.gl must read the arrays again");
  for (let slot = 0; slot < store.count; slot++) {
    assert.equal(store.flagAt(slot) === "Finland", slot < store.shown, `slot ${slot} is on the wrong side`);
  }
  assert.equal(store.idAt(0), "s:0");
  assertWhole(store, reports);
  // Judged again with the same verdicts: nothing moves.
  const before = store.slotsVersion;
  store.partition((slot) => store.flagAt(slot) === "Finland");
  assert.equal(store.slotsVersion, before);
  // Positions and colours went with their ships.
  store.advance(T0);
  for (let slot = 0; slot < store.count; slot++) {
    const report = reports.get(store.idAt(slot))!;
    assert.deepEqual([store.cols.pos[2 * slot + 1], store.cols.pos[2 * slot]], [report[2], report[3]]);
  }
  // Everything again: all shown.
  store.partition(() => true);
  assert.equal(store.shown, 50);
  assertWhole(store, reports);
  // Nothing: none shown, nothing in view.
  store.partition(() => false);
  assert.equal(store.shown, 0);
  assert.equal(store.countInView([-180, -90, 180, 90]), 0);
});
