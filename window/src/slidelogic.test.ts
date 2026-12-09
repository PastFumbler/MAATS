// Tests of the panels' slide in and out (docs/ARCHITECTURE.md, "Panels slide
// in and out"): the steps between closed and open, turning round mid-way,
// less motion, and the offsets and timings. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CLIP_SHADOW_REM, EASE_IN, EASE_IN_FLAT, EASE_OUT, SLIDE_IN_MS, SLIDE_OUT_MS, SLIDE_REM, SLIDE_SPARE_MS,
  SLIDE_START_WAIT_MS, slideClip, slideEnded, slideOffset, slideRest, slideStep,
} from "./slidelogic";
import type { SlideState } from "./slidelogic";

test("opening slides in, closing slides out; each ends at rest", () => {
  assert.deepEqual(slideStep("closed", true, false), { state: "in", move: "in" });
  assert.equal(slideEnded("in"), "open");
  assert.deepEqual(slideStep("open", false, false), { state: "out", move: "out" });
  assert.equal(slideEnded("out"), "closed");
  // At rest, an end changes nothing.
  assert.equal(slideEnded("open"), "open");
  assert.equal(slideEnded("closed"), "closed");
});

test("asking for what it is, or is on its way to, changes nothing (a render may ask every time)", () => {
  for (const reduced of [false, true]) {
    assert.deepEqual(slideStep("open", true, reduced), { state: "open", move: null });
    assert.deepEqual(slideStep("in", true, reduced), { state: "in", move: null });
    assert.deepEqual(slideStep("closed", false, reduced), { state: "closed", move: null });
    assert.deepEqual(slideStep("out", false, reduced), { state: "out", move: null });
  }
});

test("turned round mid-way: opened again while it slides out it slides back in, and the other way", () => {
  assert.deepEqual(slideStep("out", true, false), { state: "in", move: "in" });
  assert.deepEqual(slideStep("in", false, false), { state: "out", move: "out" });
  // Open, close, open, close quickly: it always ends where it was last asked to be.
  let state: SlideState = "closed";
  for (const open of [true, false, true, false, true]) state = slideStep(state, open, false).state;
  assert.equal(slideEnded(state), "open");
});

test("with less motion asked for nothing moves: there or gone at once, also from mid-way", () => {
  assert.deepEqual(slideStep("closed", true, true), { state: "open", move: null });
  assert.deepEqual(slideStep("open", false, true), { state: "closed", move: null });
  assert.deepEqual(slideStep("out", true, true), { state: "open", move: null });
  assert.deepEqual(slideStep("in", false, true), { state: "closed", move: null });
});

test("the offset is toward the panel's own side, in whole hundredths of a pixel", () => {
  assert.equal(slideOffset("left", 32.5), "-32.5px 0px");
  assert.equal(slideOffset("right", 32.5), "32.5px 0px");
  assert.equal(slideOffset("top", 20), "0px -20px");
  assert.equal(slideOffset("bottom", 20.123456), "0px 20.12px");
});

test("short and crisp: in about a quarter of a second, out a little quicker; a slight overshoot only where allowed", () => {
  assert.ok(SLIDE_IN_MS >= 220 && SLIDE_IN_MS <= 280, `in: ${SLIDE_IN_MS} ms`);
  assert.ok(SLIDE_OUT_MS >= 180 && SLIDE_OUT_MS <= 220, `out: ${SLIDE_OUT_MS} ms`);
  assert.ok(SLIDE_OUT_MS < SLIDE_IN_MS);
  assert.ok(SLIDE_REM > 1 && SLIDE_REM <= 3, `${SLIDE_REM} rem`);
  const points = (ease: string): number[] => (/^cubic-bezier\(([^)]+)\)$/.exec(ease)?.[1] ?? "").split(",").map(Number);
  // A cubic Bezier ease's y at t: overshoot is a y above 1 on the way.
  const most = (ease: string): number => {
    const [, y1 = 0, , y2 = 0] = points(ease);
    let top = 0;
    for (let t = 0; t <= 1; t += 0.01) top = Math.max(top, 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3);
    return top;
  };
  assert.ok(most(EASE_IN) > 1 && most(EASE_IN) < 1.04, `the overshoot is ${most(EASE_IN)}`);
  assert.ok(most(EASE_IN_FLAT) <= 1.0001, "the flat ease overshoots");
  assert.ok(most(EASE_OUT) <= 1.0001, "the way out overshoots");
  for (const ease of [EASE_IN, EASE_IN_FLAT, EASE_OUT]) {
    const [x1 = -1, , x2 = -1] = points(ease);
    assert.ok(x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1, `not a valid ease: ${ease}`);
  }
});

test("a slide rests as the panel's hidden says when it ends, whatever set it meanwhile", () => {
  assert.equal(slideRest(true), "closed");
  assert.equal(slideRest(false), "open");
});

test("its end is waited for a little past its length from its first frame, and never for ever", () => {
  // Little enough that a test waiting on data-slide is not kept long, enough for a frame or two of a busy page.
  assert.ok(SLIDE_SPARE_MS >= 100 && SLIDE_SPARE_MS <= 250);
  // A page that draws no frames still has it at rest within about two seconds.
  assert.ok(SLIDE_START_WAIT_MS > SLIDE_SPARE_MS && SLIDE_IN_MS + SLIDE_START_WAIT_MS <= 2000);
});

test("a panel against a toolbar is cut at its resting edge on its own side only, its shadow kept on the others", () => {
  const free = `-${CLIP_SHADOW_REM}rem`;
  assert.equal(slideClip("right", 40), `inset(${free} 40px ${free} ${free})`);
  assert.equal(slideClip("left", 40), `inset(${free} ${free} ${free} 40px)`);
  assert.equal(slideClip("top", 12.345), `inset(12.35px ${free} ${free} ${free})`);
  assert.equal(slideClip("bottom", 0), `inset(${free} ${free} 0px ${free})`);
  // The cut is as far as the panel is out of place (slideOffset), rounded alike.
  assert.equal(slideOffset("right", 12.345), "12.35px 0px");
  assert.match(slideClip("right", 12.345), / 12\.35px /);
});
