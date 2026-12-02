import assert from "node:assert/strict";
import { test } from "node:test";

import { lonDelta, offsetBetween, travelled } from "./motion";
import { KIND_PLANE, KIND_SHIP } from "./protocol";
import type { Item } from "./protocol";
import { FleetStore } from "./store";

const T0 = 1_764_600_000;

interface Point { lat: number; lon: number; }

function plane(id: string, lat: number, lon: number, ts: number, speed = 450,
  course: number | null = 90): Item {
  return [id, KIND_PLANE, lat, lon, speed, course, ts, course, 1, `FLT${id}`, 36, 35000];
}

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
  assert.deepEqual(store.itemAt(store.slotOf("s:1")!), item);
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
    assert.deepEqual(store.itemAt(slot), plane(`p:${i}`, i, 10 * i, T0, 0));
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
