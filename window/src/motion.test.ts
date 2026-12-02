import assert from "node:assert/strict";
import { test } from "node:test";

import {
  carriedSeconds, carryCap, destination, FADED_OPACITY, FADE_SECONDS, isMoving, lonDelta,
  offsetBetween, opacityAt, ratesFor, slideWeight, travelled, wrapLon,
} from "./motion";
import { KIND_PLANE, KIND_SHIP } from "./protocol";

const METRES_PER_DEGREE = 111_195.08;
const point = { lat: 0, lon: 0 };
const close = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test("longitudes fold into [-180, 180) and differences take the short way", () => {
  assert.equal(wrapLon(190), -170);
  assert.equal(wrapLon(-190), 170);
  assert.equal(wrapLon(180), -180);
  assert.equal(wrapLon(540.5), -179.5);
  assert.equal(lonDelta(179, -179), 2);
  assert.equal(lonDelta(-179, 179), -2);
});

test("an object needs a course and at least 0.3 knots to move", () => {
  assert.equal(isMoving(12, 90), true);
  assert.equal(isMoving(12, null), false);
  assert.equal(isMoving(0.29, 90), false);
  assert.equal(isMoving(0.3, 0), true);
  assert.deepEqual({ ...travelled(10, 20, 15, null, 100, point) }, { lat: 10, lon: 20 });
  assert.deepEqual({ ...travelled(10, 20, 0.2, 45, 100, point) }, { lat: 10, lon: 20 });
});

test("the carry-forward is capped at 180 s for ships and 60 s for planes", () => {
  assert.equal(carryCap(KIND_SHIP), 180);
  assert.equal(carryCap(KIND_PLANE), 60);
  assert.equal(carriedSeconds(-5, 60), 0);
  assert.equal(carriedSeconds(30, 60), 30);
  assert.equal(carriedSeconds(500, 60), 60);
});

test("opacity stays full until three caps, then settles at 40%", () => {
  assert.equal(opacityAt(0, 60), 1);
  assert.equal(opacityAt(180, 60), 1);
  close(opacityAt(180 + FADE_SECONDS / 2, 60), (1 + FADED_OPACITY) / 2, 1e-12);
  assert.equal(opacityAt(180 + FADE_SECONDS, 60), FADED_OPACITY);
  assert.equal(opacityAt(10_000, 60), FADED_OPACITY);
});

test("the slide weight goes from 1 to 0 in one second, flat at both ends", () => {
  assert.equal(slideWeight(-1), 1);
  assert.equal(slideWeight(0), 1);
  assert.equal(slideWeight(0.5), 0.5);
  assert.equal(slideWeight(1), 0);
  assert.equal(slideWeight(7), 0);
  close(slideWeight(0.001), 1, 1e-5);
  close(slideWeight(0.999), 0, 1e-5);
  for (let t = 0; t < 1; t += 0.01) assert.ok(slideWeight(t + 0.01) <= slideWeight(t));
});

test("great-circle steps along the equator and a meridian", () => {
  destination(0, 0, 90, METRES_PER_DEGREE, point);
  close(point.lat, 0, 1e-9);
  close(point.lon, 1, 1e-6);
  destination(10, 20, 0, 2 * METRES_PER_DEGREE, point);
  close(point.lat, 12, 1e-6);
  close(point.lon, 20, 1e-9);
});

test("one degree of longitude is shorter away from the equator", () => {
  // 60 knots due east for a minute is one nautical mile.
  travelled(60, 10, 60, 90, 60, point);
  close(point.lon - 10, (1852 / METRES_PER_DEGREE) / Math.cos(60 * Math.PI / 180), 1e-5);
  close(point.lat, 60, 1e-5);
});

test("travel carries on across the 180 degree line", () => {
  travelled(0, 179.99, 600, 90, 60, point);
  close(point.lon, -180 + (10 * 1852 / METRES_PER_DEGREE - 0.01), 1e-6);
  travelled(0, -179.99, 600, 270, 60, point);
  close(point.lon, 180 - (10 * 1852 / METRES_PER_DEGREE - 0.01), 1e-6);
});

test("travel goes over the pole and comes down the other side", () => {
  // 0.1 degree short of the pole, flying north for 10 nautical miles.
  travelled(89.9, 30, 600, 0, 60, point);
  close(point.lat, 90 - (10 * 1852 / METRES_PER_DEGREE - 0.1), 1e-6);
  close(Math.abs(lonDelta(30, point.lon)), 180, 1e-6);
});

test("distance and bearing undo a great-circle step", () => {
  const offset = { distance: 0, bearing: 0 };
  for (const [lat, lon, bearing, metres] of [[52, 4, 63, 25_000], [-70, 179.9, 100, 80_000],
    [89.5, -40, 200, 12_000]] as const) {
    destination(lat, lon, bearing, metres, point);
    offsetBetween(lat, lon, point.lat, point.lon, offset);
    close(offset.distance, metres, 0.01);
    close(wrapLon(offset.bearing - bearing), 0, 1e-4);
  }
});

test("the cheap curve stays within centimetres of the great circle", () => {
  const rates = { vLat: 0, vLon: 0, aLat: 0, aLon: 0, polar: false };
  const offset = { distance: 0, bearing: 0 };
  for (const [lat, lon, speed, cap] of [[0, 24, 550, 60], [60, 24, 550, 60], [-33, 179.95, 480, 60],
    [51, 1.5, 40, 180], [79.5, -150, 550, 60]] as const) {
    for (let course = 0; course < 360; course += 15) {
      ratesFor(lat, lon, speed, course, cap, rates);
      assert.equal(rates.polar, false);
      for (const seconds of [cap / 4, cap / 2, cap * 3 / 4, cap]) {
        travelled(lat, lon, speed, course, seconds, point);
        offsetBetween(point.lat, point.lon, lat + (rates.vLat + rates.aLat * seconds) * seconds,
          wrapLon(lon + (rates.vLon + rates.aLon * seconds) * seconds), offset);
        assert.ok(offset.distance < 0.5,
          `${offset.distance} m off after ${seconds} s from ${lat}, ${lon} on course ${course}`);
      }
    }
  }
});

test("a standing object has no rates, and beyond 80 degrees the curve is not used", () => {
  const rates = { vLat: 1, vLon: 1, aLat: 1, aLon: 1, polar: true };
  assert.deepEqual({ ...ratesFor(50, 5, 0, 90, 180, rates) },
    { vLat: 0, vLon: 0, aLat: 0, aLon: 0, polar: false });
  assert.equal(ratesFor(85, 5, 400, 90, 60, rates).polar, true);
  assert.equal(ratesFor(-79.95, 5, 500, 180, 60, rates).polar, true);
});
