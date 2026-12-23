// Tests of the map's scale bar (DESIGN.md 5.1; stage R1). Run with "npm test".
//
// Metres per pixel are MapLibre's (512 px tiles): 40,075,016.686 m round the equator over 512 x 2^zoom pixels,
// times cos(latitude) on the flat map. The bar has at most 120 px (at the 13 px unit).

import assert from "node:assert/strict";
import { test } from "node:test";

import { roundDown, scaleBar } from "./scalebarlogic";

const mpp = (zoom: number, lat = 0): number => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
const near = (got: number, wanted: number): boolean => Math.abs(got - wanted) < 0.5;

test("the round figure is the largest 1, 2 or 5 times a power of ten that fits", () => {
  assert.equal(roundDown(1), 1);
  assert.equal(roundDown(1.99), 1);
  assert.equal(roundDown(2), 2);
  assert.equal(roundDown(4.99), 2);
  assert.equal(roundDown(7), 5);
  assert.equal(roundDown(2348.1), 2000);
  assert.equal(roundDown(999.9999999999), 1000, "a hair under a round figure is that figure");
  assert.equal(roundDown(0.73), 0.5);
  assert.equal(roundDown(0), 0);
  assert.equal(roundDown(-3), 0);
  assert.equal(roundDown(NaN), 0);
  assert.equal(roundDown(Infinity), 0);
});

test("metric: kilometres from 1 km, metres below, thousands with a comma", () => {
  const far = scaleBar(mpp(2), 120, "metric");
  assert.equal(far.words, "2,000 km");
  assert.ok(near(far.px, 2_000_000 / mpp(2)) && far.px <= 120, `${far.px}`);
  assert.equal(scaleBar(mpp(2, 60), 120, "metric").words, "1,000 km", "at 60 N a pixel is half as long");
  const mid = scaleBar(mpp(8), 120, "metric");
  assert.equal(mid.words, "20 km");
  assert.ok(near(mid.px, 20_000 / mpp(8)));
  assert.equal(scaleBar(mpp(8, 60), 120, "metric").words, "10 km");
  const close = scaleBar(mpp(14), 120, "metric");
  assert.equal(close.words, "500 m");
  assert.ok(near(close.px, 500 / mpp(14)) && close.px <= 120);
  assert.equal(scaleBar(mpp(14, 60), 120, "metric").words, "200 m");
  // Exactly 1 km of room: 1 km.
  assert.deepEqual(scaleBar(10, 100, "metric"), { px: 100, words: "1 km" });
});

test("nautical: nautical miles from 1 nm, metres below", () => {
  assert.equal(scaleBar(mpp(2), 120, "nautical").words, "1,000 nm");
  assert.equal(scaleBar(mpp(2, 60), 120, "nautical").words, "500 nm");
  const mid = scaleBar(mpp(8), 120, "nautical");
  assert.equal(mid.words, "10 nm");
  assert.ok(near(mid.px, 18_520 / mpp(8)));
  assert.equal(scaleBar(mpp(8, 60), 120, "nautical").words, "5 nm");
  assert.equal(scaleBar(mpp(14), 120, "nautical").words, "500 m");
  assert.equal(scaleBar(mpp(14, 60), 120, "nautical").words, "200 m");
});

test("imperial: miles from 1 mi, feet below", () => {
  assert.equal(scaleBar(mpp(2), 120, "imperial").words, "1,000 mi");
  assert.equal(scaleBar(mpp(2, 60), 120, "imperial").words, "500 mi");
  assert.equal(scaleBar(mpp(8), 120, "imperial").words, "20 mi");
  assert.equal(scaleBar(mpp(8, 60), 120, "imperial").words, "10 mi");
  const close = scaleBar(mpp(14), 120, "imperial");
  assert.equal(close.words, "1,000 ft");
  assert.ok(near(close.px, 304.8 / mpp(14)));
  assert.equal(scaleBar(mpp(14, 60), 120, "imperial").words, "500 ft");
});

test("nothing to measure: no bar", () => {
  assert.deepEqual(scaleBar(0, 120, "metric"), { px: 0, words: "" });
  assert.deepEqual(scaleBar(NaN, 120, "metric"), { px: 0, words: "" });
  assert.deepEqual(scaleBar(10, 0, "nautical"), { px: 0, words: "" });
  assert.deepEqual(scaleBar(Infinity, 120, "imperial"), { px: 0, words: "" });
});
