// Tests of Spin's rules (docs/ARCHITECTURE.md, "Sky and spin"): what counts
// as a fling and which way it turns the globe, how fast it starts and how it
// slows down to the slow speed, the slow speed at each zoom, and when it may
// turn. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bearingToNorth, FLING_EASE_SECONDS, FLING_LEAST_PIXELS_A_SECOND, FLING_MOST_PIXELS_A_SECOND, FLING_SETTLED_PIXELS_A_SECOND,
  FLING_WINDOW_MS, flingDistance, flingOf, flingSettled, flingSpeed, FLUNG_CHOOSE_MS, FRAME_BUDGET_MS, HOLD_AFTER_FLING_MS,
  HOLD_GRACE_MS, hoverOfFling, inputTime, longitudeStep, NORTH_CLOSE_DEGREES, NORTH_EASE_SECONDS, snapsNorth,
  MOST_PIXELS_A_SECOND, pixelsPerDegree, spinDegreesPerSecond, spinHoldWanted, spinPixelsPerSecond, spinState, tooSlow,
  turnedLongitude, TURN_SECONDS, WATCH_FRAMES,
} from "./spinlogic";
import type { DragSample, HoldFacts, SpinFacts } from "./spinlogic";

const near = (actual: number, expected: number, within: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);
};

test("the slow speed: at world zoom one turn in four minutes; closer in never faster than 10 pixels a second at the middle", () => {
  assert.equal(TURN_SECONDS, 240);
  near(spinDegreesPerSecond(1), 1.5, 1e-12, "zoom 1");
  near(spinDegreesPerSecond(1.6), 1.5, 1e-12, "zoom 1.6");
  for (const zoom of [1, 1.6, 2.5, 3, 4, 6, 9, 11.9]) {
    const pixels = spinDegreesPerSecond(zoom) * 512 * 2 ** zoom / 360;
    assert.ok(pixels <= MOST_PIXELS_A_SECOND + 1e-9, `${pixels} pixels a second at zoom ${zoom}`);
    near(spinPixelsPerSecond(zoom), pixels, 1e-9, `pixels a second at zoom ${zoom}`);
    assert.ok(spinDegreesPerSecond(zoom) > 0);
  }
  // At zoom 4 the cap holds: 10 pixels a second.
  near(spinPixelsPerSecond(4), 10, 1e-9, "zoom 4");
  near(pixelsPerDegree(1.6), 512 * 2 ** 1.6 / 360, 1e-12, "pixels a degree");
});

test("the ground turned east moves the middle of the map west, and west moves it east; across 180 it stays in -180 to 180", () => {
  near(turnedLongitude(10, "east", 3), 7, 1e-9, "east");
  near(turnedLongitude(10, "west", 3), 13, 1e-9, "west");
  near(turnedLongitude(-179.5, "east", 1.5), 179, 1e-9, "east across 180");
  near(turnedLongitude(179.5, "west", 1.5), -179, 1e-9, "west across 180");
  near(turnedLongitude(0, "east", 360), 0, 1e-9, "a whole turn");
  near(longitudeStep(179, -179), 2, 1e-9, "the short way across 180");
  near(longitudeStep(-179, 179), -2, 1e-9, "the short way back");
});

/** A drag of `pixelsEachFrame` at the middle every 16 ms for `frames` frames, at zoom 1.6, from longitude `from`. */
function drag(pixelsEachFrame: number, frames: number, from = 0, zoom = 1.6): DragSample[] {
  const samples: DragSample[] = [];
  for (let i = 0; i <= frames; i++) {
    samples.push({ at: 1000 + 16 * i, lng: turnedLongitude(from, "west", i * pixelsEachFrame / pixelsPerDegree(zoom)) });
  }
  return samples;
}

test("a fling: let go while moving fast enough; its speed and its way are those of the middle at the release", () => {
  // 8 pixels a frame (500 a second), the middle moving east: the ground moves west (the pointer went left).
  const west = drag(8, 10);
  const releasedAt = west.at(-1)!.at;
  const fling = flingOf(west, releasedAt, 1.6);
  assert.ok(fling, "no fling");
  assert.equal(fling.way, "west");
  near(fling.pixelsPerSecond, 500, 1, "its speed");
  // The other way: the ground moves east.
  const east = drag(-8, 10);
  assert.equal(flingOf(east, releasedAt, 1.6)?.way, "east");
  // Measured up to the release: let go 32 ms after the last move, it is slower (4 moves of 8 pixels over 96 ms).
  near(flingOf(west, releasedAt + 32, 1.6)!.pixelsPerSecond, 4 * 8 / 0.096, 1, "let go a little later");
  // Across the 180 degree line: still the short way.
  assert.equal(flingOf(drag(8, 10, 178), releasedAt, 1.6)?.way, "west");
  near(flingOf(drag(8, 10, 178), releasedAt, 1.6)!.pixelsPerSecond, 500, 1, "across 180");
});

test("not a fling: too slow, let go after holding still, too few moves, or no move at all", () => {
  // 3 pixels a frame: about 190 a second, under the least.
  assert.equal(flingOf(drag(3, 10), 1160, 1.6), null);
  assert.ok(3 / 0.016 < FLING_LEAST_PIXELS_A_SECOND);
  // Just over the least, and just under.
  assert.ok(flingOf(drag(4.1, 10), 1160, 1.6));
  assert.equal(flingOf(drag(3.9, 10), 1160, 1.6), null);
  // Held still before letting go: the last move longer than FLING_WINDOW_MS before the release.
  assert.equal(flingOf(drag(20, 10), 1160 + FLING_WINDOW_MS + 1, 1.6), null);
  assert.ok(flingOf(drag(20, 10), 1160 + 40, 1.6));
  // One move is no drag; a drag that ends where it began is none either.
  assert.equal(flingOf(drag(20, 0), 1000, 1.6), null);
  assert.equal(flingOf([], 1000, 1.6), null);
  assert.equal(flingOf([{ at: 1000, lng: 5 }, { at: 1016, lng: 5 }], 1016, 1.6), null);
  // The speed counts the moves of the last FLING_WINDOW_MS only: a fast start then a slow end is no fling.
  const slowEnd = [...drag(30, 10)];
  const last = slowEnd.at(-1)!;
  for (let i = 1; i <= 10; i++) slowEnd.push({ at: last.at + 16 * i, lng: turnedLongitude(last.lng, "west", i * 1 / pixelsPerDegree(1.6)) });
  assert.equal(flingOf(slowEnd, slowEnd.at(-1)!.at, 1.6), null);
});

test("a fling faster than MapLibre's own cap starts at the cap; the speed is pixels at the middle at any zoom", () => {
  near(flingOf(drag(60, 10), 1160, 1.6)!.pixelsPerSecond, FLING_MOST_PIXELS_A_SECOND, 1e-9, "capped");
  assert.equal(FLING_MOST_PIXELS_A_SECOND, 1400);
  // At zoom 4 the same pixels are fewer degrees: the speed in pixels is the same.
  near(flingOf(drag(8, 10, 0, 4), 1160, 4)!.pixelsPerSecond, 500, 1, "zoom 4");
});

test("after a fling it slows smoothly down to the slow speed, never below it, and then goes on at the slow speed", () => {
  const slow = spinPixelsPerSecond(1.6);
  const start = 1400;
  near(flingSpeed(start, slow, 0), start, 1e-9, "at the release");
  // The extra speed falls to 1/e in FLING_EASE_SECONDS.
  near(flingSpeed(start, slow, FLING_EASE_SECONDS) - slow, (start - slow) / Math.E, 1e-9, "after the time constant");
  assert.equal(FLING_EASE_SECONDS, 1.5);
  let before = Infinity;
  for (let t = 0; t <= 30; t += 0.25) {
    const speed = flingSpeed(start, slow, t);
    assert.ok(speed <= before && speed >= slow, `the speed at ${t} s: ${speed}`);
    before = speed;
  }
  near(flingSpeed(start, slow, 60), slow, 1e-6, "a minute later");
  // The distance is the sum of the speed: its slope is the speed, and it starts at 0.
  assert.equal(flingDistance(start, slow, 0), 0);
  for (const t of [0.1, 1, 3, 10]) {
    const slope = (flingDistance(start, slow, t + 1e-4) - flingDistance(start, slow, t - 1e-4)) / 2e-4;
    near(slope, flingSpeed(start, slow, t), 1e-3, `the slope at ${t} s`);
  }
  // Long after, it goes on at the slow speed: a second more is `slow` pixels more.
  near(flingDistance(start, slow, 61) - flingDistance(start, slow, 60), slow, 1e-6, "a second at the slow speed");
  // Settled within FLING_SETTLED_PIXELS_A_SECOND: after about 12 seconds from 1400 pixels a second.
  const settleAt = FLING_EASE_SECONDS * Math.log((start - slow) / FLING_SETTLED_PIXELS_A_SECOND);
  assert.equal(flingSettled(start, slow, settleAt - 0.05), false);
  assert.equal(flingSettled(start, slow, settleAt + 0.05), true);
  assert.ok(settleAt > 10 && settleAt < 12, `settled after ${settleAt} s`);
  // A fling no faster than the slow speed is settled at once.
  assert.equal(flingSettled(slow, slow, 0), true);
});

const GOING: SpinFacts = {
  reducedMotion: false, slow: false, globe: true, zoom: 1.6, going: true, hidden: false, held: false, fast: false,
};

test("what it does: still until a fling, flung while faster than the slow speed, then turning; paused while hidden", () => {
  assert.equal(spinState(GOING), "turning");
  assert.equal(spinState({ ...GOING, fast: true }), "flung");
  assert.equal(spinState({ ...GOING, going: false }), "still");
  assert.equal(spinState({ ...GOING, hidden: true }), "hidden");
  assert.equal(spinState({ ...GOING, hidden: true, fast: true }), "hidden");
  assert.equal(spinState({ ...GOING, going: false, hidden: true }), "still");
  // Why a fling cannot start it, said first and even while still.
  assert.equal(spinState({ ...GOING, reducedMotion: true }), "reduced-motion");
  assert.equal(spinState({ ...GOING, going: false, reducedMotion: true }), "reduced-motion");
  assert.equal(spinState({ ...GOING, slow: true }), "slow");
  assert.equal(spinState({ ...GOING, globe: false }), "flat");
  assert.equal(spinState({ ...GOING, zoom: 12 }), "flat");
  assert.equal(spinState({ ...GOING, zoom: 11.9 }), "turning");
  assert.equal(spinState({ ...GOING, reducedMotion: true, slow: true, globe: false }), "reduced-motion");
  assert.equal(spinState({ ...GOING, slow: true, globe: false, hidden: true }), "slow");
});

test("held under the pointer: only a globe that is going, paused like hidden, and hidden comes first", () => {
  assert.equal(spinState({ ...GOING, held: true }), "held");
  assert.equal(spinState({ ...GOING, held: true, fast: true }), "held");
  // A hold never starts one: still, or why a fling cannot start it, as without the hold.
  assert.equal(spinState({ ...GOING, going: false, held: true }), "still");
  assert.equal(spinState({ ...GOING, held: true, globe: false }), "flat");
  assert.equal(spinState({ ...GOING, held: true, zoom: 12 }), "flat");
  assert.equal(spinState({ ...GOING, held: true, reducedMotion: true }), "reduced-motion");
  assert.equal(spinState({ ...GOING, held: true, slow: true }), "slow");
  // Hidden (minimised) beats held: both are paused, hidden is said.
  assert.equal(spinState({ ...GOING, held: true, hidden: true }), "hidden");
});

const NOTHING: HoldFacts = { hoverKey: null, ignoredKey: null, touch: false, ring: false, markerFocus: false };

test("what holds it: a marker under the mouse, a ring menu open, the keyboard on a marker; not a finger", () => {
  assert.equal(spinHoldWanted(NOTHING), false);
  assert.equal(spinHoldWanted({ ...NOTHING, hoverKey: "hazard:1" }), true);
  // A touch screen has no hover: what a finger left behind holds nothing.
  assert.equal(spinHoldWanted({ ...NOTHING, hoverKey: "hazard:1", touch: true }), false);
  // The hover the fling's own hand brought holds nothing; another marker does.
  assert.equal(spinHoldWanted({ ...NOTHING, hoverKey: "hazard:1", ignoredKey: "hazard:1" }), false);
  assert.equal(spinHoldWanted({ ...NOTHING, hoverKey: "news:2", ignoredKey: "hazard:1" }), true);
  // A ring menu and the keyboard hold it whatever the pointer does.
  assert.equal(spinHoldWanted({ ...NOTHING, ring: true }), true);
  assert.equal(spinHoldWanted({ ...NOTHING, ring: true, touch: true }), true);
  assert.equal(spinHoldWanted({ ...NOTHING, markerFocus: true }), true);
  assert.equal(spinHoldWanted({ ...NOTHING, markerFocus: true, hoverKey: "a", ignoredKey: "a" }), true);
});

test("a hover that comes with the fling's hand: from the release, for HOLD_AFTER_FLING_MS", () => {
  assert.equal(hoverOfFling(1000, 1000), true);
  assert.equal(hoverOfFling(1000 + HOLD_AFTER_FLING_MS - 1, 1000), true);
  assert.equal(hoverOfFling(1000 + HOLD_AFTER_FLING_MS, 1000), false);
  assert.equal(hoverOfFling(999, 1000), false);
  assert.equal(hoverOfFling(5, Number.NEGATIVE_INFINITY), false);
  assert.equal(HOLD_GRACE_MS, 400);
  assert.equal(HOLD_AFTER_FLING_MS, 500);
});

test("the frames watched: too slow only once enough are seen and their median is over the budget", () => {
  assert.equal(tooSlow(Array(WATCH_FRAMES - 1).fill(100)), false);
  assert.equal(tooSlow(Array(WATCH_FRAMES).fill(16.7)), false);
  assert.equal(tooSlow(Array(WATCH_FRAMES).fill(FRAME_BUDGET_MS + 1)), true);
  // A few slow frames (tiles coming in) do not count: the median does.
  assert.equal(tooSlow([...Array(60).fill(16.7), ...Array(30).fill(200)]), false);
});

test("the fling's numbers are those chosen", () => {
  assert.equal(FLING_WINDOW_MS, 100);
  assert.equal(FLING_LEAST_PIXELS_A_SECOND, 250);
  assert.equal(FLING_SETTLED_PIXELS_A_SECOND, 0.5);
  assert.equal(FLUNG_CHOOSE_MS, 250);
});

test("a fling let go a little off north turns back to north, smoothly, as MapLibre does after a drag", () => {
  // MapLibre's bearingSnap is 7 degrees.
  assert.equal(snapsNorth(4, 7), true);
  assert.equal(snapsNorth(-6.9, 7), true);
  assert.equal(snapsNorth(0, 7), false);
  assert.equal(snapsNorth(7, 7), false);
  assert.equal(snapsNorth(30, 7), false);
  assert.equal(snapsNorth(-30, 7), false);
  // Eased: a frame later a little closer, the same side; north within a second.
  const frame = bearingToNorth(4, 1 / 60);
  assert.ok(frame > 0 && frame < 4, `a frame later ${frame}`);
  near(bearingToNorth(4, NORTH_EASE_SECONDS), 4 / Math.E, 1e-9, "one time constant");
  assert.ok(bearingToNorth(-4, 0.05) < 0);
  assert.equal(bearingToNorth(4, 1), 0);
  assert.equal(bearingToNorth(NORTH_CLOSE_DEGREES / 2, 0), 0);
  assert.equal(bearingToNorth(4, 0), 4);
});

test("a fling is timed by its input events (when the pointer moved and came up), not by when the map was drawn", () => {
  assert.equal(inputTime(990, 1000), 990);
  assert.equal(inputTime(1000, 1000), 1000);
  // No time, a time from another clock, from the future or far in the past: now.
  assert.equal(inputTime(undefined, 1000), 1000);
  assert.equal(inputTime(Number.NaN, 1000), 1000);
  assert.equal(inputTime(0, 1000), 1000);
  assert.equal(inputTime(1700000000000, 1000), 1000);
  assert.equal(inputTime(1010, 1000), 1000);
  assert.equal(inputTime(1000 - 1500, 1000), 1000);
  assert.equal(inputTime(10, 5000), 5000);
  // A frame drawn late (the release told 260 ms after the pointer came up) still finds the fling.
  const samples: DragSample[] = [];
  for (let i = 0; i <= 10; i++) samples.push({ at: 1000 + 16 * i, lng: turnedLongitude(0, "west", i * 8 / pixelsPerDegree(1.6)) });
  const upAt = 1000 + 16 * 10 + 20;
  assert.ok(flingOf(samples, inputTime(upAt, upAt + 260), 1.6), "no fling timed by the pointer");
  assert.equal(flingOf(samples, upAt + 260, 1.6), null);
});
