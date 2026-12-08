// Tests of Spin's rules (docs/ARCHITECTURE.md, "Sky and spin"): how fast the
// globe turns at each zoom, which way, when it may turn and what the switch
// says. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FRAME_BUDGET_MS, MOST_PIXELS_A_SECOND, REST_MS, SPIN_WORDS, spinDegreesPerSecond, spinNote, spinState, spunLongitude,
  tooSlow, TURN_SECONDS, WATCH_FRAMES,
} from "./spinlogic";
import type { SpinFacts } from "./spinlogic";

const near = (actual: number, expected: number, within: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);
};

test("at world zoom one turn in four minutes; closer in never faster than 10 pixels a second at the middle", () => {
  assert.equal(TURN_SECONDS, 240);
  near(spinDegreesPerSecond(1), 1.5, 1e-12, "zoom 1");
  near(spinDegreesPerSecond(1.6), 1.5, 1e-12, "zoom 1.6");
  for (const zoom of [1, 1.6, 2.5, 3, 4, 6, 9, 11.9]) {
    const pixels = spinDegreesPerSecond(zoom) * 512 * 2 ** zoom / 360;
    assert.ok(pixels <= MOST_PIXELS_A_SECOND + 1e-9, `${pixels} pixels a second at zoom ${zoom}`);
    assert.ok(spinDegreesPerSecond(zoom) > 0);
  }
  // At zoom 4 the cap holds: 10 pixels a second.
  near(spinDegreesPerSecond(4) * 512 * 16 / 360, 10, 1e-9, "zoom 4");
});

test("it turns eastward: the ground moves right, so the middle of the map comes to lie further west", () => {
  near(spunLongitude(10, 1.6, 2), 7, 1e-9, "two seconds");
  // Across the 180 degree line the longitude stays in -180 to 180.
  near(spunLongitude(-179.5, 1.6, 1), 179, 1e-9, "across 180");
  near(spunLongitude(0, 1.6, TURN_SECONDS), 0, 1e-9, "a whole turn");
});

const QUIET: SpinFacts = {
  wanted: true, reducedMotion: false, slow: false, globe: true, zoom: 1.6, hidden: false, selected: false, quietMs: 60_000,
};

test("it turns only when switched on, on the globe, in sight, with nothing followed and the map left alone", () => {
  assert.equal(spinState(QUIET), "turning");
  assert.equal(spinState({ ...QUIET, wanted: false }), "off");
  assert.equal(spinState({ ...QUIET, reducedMotion: true }), "reduced-motion");
  assert.equal(spinState({ ...QUIET, slow: true }), "slow");
  assert.equal(spinState({ ...QUIET, globe: false }), "flat");
  assert.equal(spinState({ ...QUIET, zoom: 12 }), "flat");
  assert.equal(spinState({ ...QUIET, zoom: 11.9 }), "turning");
  assert.equal(spinState({ ...QUIET, hidden: true }), "hidden");
  assert.equal(spinState({ ...QUIET, selected: true }), "following");
  assert.equal(spinState({ ...QUIET, quietMs: REST_MS - 1 }), "resting");
  assert.equal(spinState({ ...QUIET, quietMs: REST_MS }), "turning");
  // Less motion asked for is said first, even while switched off; then off wins over the rest.
  assert.equal(spinState({ ...QUIET, wanted: false, reducedMotion: true, hidden: true }), "reduced-motion");
  assert.equal(spinState({ ...QUIET, reducedMotion: true, globe: false, selected: true }), "reduced-motion");
  assert.equal(spinState({ ...QUIET, wanted: false, slow: true, globe: false, hidden: true }), "off");
});

test("the frames watched: too slow only once enough are seen and their median is over the budget", () => {
  assert.equal(tooSlow(Array(WATCH_FRAMES - 1).fill(100)), false);
  assert.equal(tooSlow(Array(WATCH_FRAMES).fill(16.7)), false);
  assert.equal(tooSlow(Array(WATCH_FRAMES).fill(FRAME_BUDGET_MS + 1)), true);
  // A few slow frames (tiles coming in) do not count: the median does.
  assert.equal(tooSlow([...Array(60).fill(16.7), ...Array(30).fill(200)]), false);
});

test("what the switch says: what it does, and plainly why it stays still", () => {
  assert.match(SPIN_WORDS, /one turn in four minutes/);
  assert.equal(spinNote("reduced-motion"), "Windows asks for less motion, so the globe stays still.");
  assert.match(spinNote("slow"), /too slowly/);
  assert.match(spinNote("flat"), /only on the globe/);
  assert.equal(spinNote("turning"), "");
  assert.equal(spinNote("resting"), "");
  assert.equal(spinNote("off"), "");
});
