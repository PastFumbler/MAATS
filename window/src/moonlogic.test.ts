// Tests of the Moon in front of or behind the earth, its fades and the
// close-up (docs/ARCHITECTURE.md, "The Moon" and "Looking at the Moon"). The
// views are made up: a map 1600 x 900 pixels at MapLibre's field of view, the
// sky's time left at sidereal 0, so that a Moon at right ascension 0 and
// declination 0 is straight over longitude 0, latitude 0.
// Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  apply, blendTurn, bodyAxes, circleOverlap, clampGap, closeUpWords, dragTurn, easeOpacity, framesTooSlow,
  gapForMoonShare, gapForZoom, IDENTITY, isClick, keyTurn, moonAxes, moonCentre, moonInWindow, moonLongitudeFacing, moonOpacity,
  moonSeen, moonShareAtGap, NEAR_SIDE_TURN, nearSideFaces, overEarthShare, pointedAt, transpose, turnAngle,
  wantsSharpMap, zoomForMoonGap,
} from "./moonlogic";
import type { Vec } from "./moonlogic";
import { skyView } from "./skylogic";
import type { SkyView } from "./skylogic";

const FOV = 36.8699;
const W = 1600, H = 900;
const near = (actual: number, expected: number, within: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);
};
const view = (lon: number, lat: number, zoom: number, width = W, height = H): SkyView => {
  const made = skyView(lon, lat, zoom, 0, width, height, FOV, 0);
  assert.ok(made);
  return made;
};
/** The Moon over longitude 0, latitude 0 (right ascension 0, declination 0 at sidereal 0). */
const IN_LINE = moonCentre({ ra: 0, dec: 0 });

test("the Moon's middle is 2.5 earth radii out in its true direction", () => {
  assert.deepEqual(IN_LINE.map((v) => Math.round(v * 1e9) / 1e9), [2.5, 0, 0]);
  const north = moonCentre({ ra: 90, dec: 30 });
  near(Math.hypot(...north), 2.5, 1e-12, "its distance");
  near(north[2], 1.25, 1e-12, "its height over the equator");
});

test("pointedAt: the Moon in line is pointed at in the middle; behind the earth, the earth is; a corner is space", () => {
  const facing = view(0, 0, 2);
  assert.equal(pointedAt(facing, IN_LINE, W / 2, H / 2), "moon");
  // Looked through when it cannot be pointed at (faded): the earth behind it.
  assert.equal(pointedAt(facing, IN_LINE, W / 2, H / 2, false), "earth");
  // 200 pixels to the right: the earth (the Moon is about 60 pixels across here, the earth's disc about 520).
  assert.equal(pointedAt(facing, IN_LINE, W / 2 + 200, H / 2), "earth");
  assert.equal(pointedAt(facing, IN_LINE, 5, 5), "space");
  // Looking at the opposite point: the Moon is behind the earth, and the middle is the earth.
  const away = view(180, 0, 2);
  assert.equal(pointedAt(away, IN_LINE, W / 2, H / 2), "earth");
});

test("pointedAt and moonSeen: a Moon half hidden behind the earth's edge gives both answers on the two sides", () => {
  // Turned away until the Moon's middle sits on the edge of the earth's disc, behind it.
  let edge: { at: SkyView; seen: ReturnType<typeof moonSeen> } | null = null;
  for (let lon = 90; lon <= 180 && !edge; lon += 0.05) {
    const at = view(lon, 0, 1.6);
    const seen = moonSeen(at, IN_LINE);
    if (!seen.inside && Math.abs(seen.x - W / 2) < at.disc && !seen.inFront) edge = { at, seen };
  }
  assert.ok(edge, "no view puts the Moon at the edge");
  const { at, seen } = edge;
  assert.equal(seen.inFront, false);
  // Along the middle row the disc's edge is at middle - disc (the Moon is to the left: seen past the earth's west).
  const side = Math.sign(seen.x - W / 2);
  const rim = W / 2 + side * at.disc;
  assert.ok(Math.abs(rim - seen.x) < seen.r, `the Moon at ${seen.x}, the rim at ${rim}`);
  assert.equal(pointedAt(at, IN_LINE, rim - side * 2, seen.y), "earth");
  assert.equal(pointedAt(at, IN_LINE, rim + side * 2, seen.y), "moon");
});

test("moonSeen: in front, behind, and inside when the camera is within 0.1 earth radius of the Moon's middle", () => {
  const facing = moonSeen(view(0, 0, 1.6), IN_LINE);
  assert.equal(facing.inside, false);
  assert.equal(facing.inFront, true);
  near(facing.x, W / 2, 1e-6, "its middle across");
  near(facing.y, H / 2, 1e-6, "its middle down");
  assert.ok(facing.r > 25 && facing.r < 45, `its radius ${facing.r}`);
  assert.equal(moonInWindow(view(0, 0, 1.6), facing), true);
  const behind = moonSeen(view(180, 0, 1.6), IN_LINE);
  assert.equal(behind.inFront, false);
  // Beside the ball (90 degrees round): not in front of the earth, and in the window.
  const beside = view(-90, 0, 1.6);
  const besideSeen = moonSeen(beside, IN_LINE);
  assert.equal(besideSeen.inFront, false);
  assert.ok(besideSeen.x > W / 2 + beside.disc, `${besideSeen.x} is not right of the ball`);
  // The camera at the Moon's middle (2.5 earth radii out): inside.
  const zoom = zoomForMoonGap(0.05, 0, H, FOV);
  const inside = moonSeen(view(0, 0, zoom), IN_LINE);
  assert.equal(inside.inside, true);
  assert.equal(moonOpacity(view(0, 0, zoom), inside, false).opacity, 0);
});

test("the fade while the Moon would hide the middle (900 pixels high, Moon in line): 1.0, about 0.95, 0 at zoom 2, 2.5, 3", () => {
  const at = (zoom: number): number => {
    const v = view(0, 0, zoom);
    return moonOpacity(v, moonSeen(v, IN_LINE), false).opacity;
  };
  near(at(2), 1, 0.005, "zoom 2");
  near(at(2.5), 0.95, 0.04, "zoom 2.5");
  near(at(3), 0, 0.005, "zoom 3");
  // Behind the earth, the same size: no fade (the earth hides it anyway).
  const away = view(180, 0, 2.5);
  assert.equal(moonOpacity(away, moonSeen(away, IN_LINE), false).block, 0);
});

test("the near fade: gone before the camera reaches the Moon, nothing inside it", () => {
  // The camera 0.35, 0.2 and 0.12 earth radii from the Moon's middle, on the line from the earth (a 1440 high map).
  const at = (gap: number): number => {
    const v = view(0, 0, zoomForMoonGap(gap, 0, 1440, FOV), 2560, 1440);
    return moonOpacity(v, moonSeen(v, IN_LINE), false).near;
  };
  near(at(0.35), 1, 1e-9, "0.35 out");
  assert.ok(at(0.2) > 0 && at(0.2) < 0.5, `0.2 out: ${at(0.2)}`);
  near(at(0.12), 0, 1e-9, "0.12 out");
});

test("while the globe moves a Moon over the earth's disc fades to 0.25; beside the globe it stays at full strength", () => {
  const facing = view(0, 0, 1.6);
  const seen = moonSeen(facing, IN_LINE);
  near(overEarthShare(facing, seen), 1, 1e-9, "all of it over the disc");
  near(moonOpacity(facing, seen, false).opacity, 1, 1e-9, "at rest");
  near(moonOpacity(facing, seen, true).opacity, 0.25, 1e-9, "moving");
  const beside = view(-90, 0, 1.6);
  const besideSeen = moonSeen(beside, IN_LINE);
  near(overEarthShare(beside, besideSeen), 0, 1e-9, "none of it over the disc");
  near(moonOpacity(beside, besideSeen, true).opacity, 1, 1e-9, "beside, moving");
});

test("the shown strength eases towards its target, quicker out than in, at once with less motion", () => {
  const out = easeOpacity(1, 0, 100, false);
  const back = 1 - easeOpacity(0, 1, 100, false);
  assert.ok(out < 1 && out > 0, `${out}`);
  assert.ok(1 - out > 1 - back, `out ${1 - out}, in ${1 - back}`);
  assert.equal(easeOpacity(1, 0.25, 16, true), 0.25);
  assert.equal(easeOpacity(0.999, 1, 16, false), 1);
  // Settled within about a second either way.
  let shown = 1;
  for (let t = 0; t < 1000; t += 16) shown = easeOpacity(shown, 0.25, 16, false);
  assert.equal(shown, 0.25);
});

test("circleOverlap: apart, one inside the other, and half way", () => {
  assert.equal(circleOverlap(1, 1, 3), 0);
  near(circleOverlap(1, 5, 1), Math.PI, 1e-12, "inside");
  near(circleOverlap(1, 1, 0), Math.PI, 1e-12, "the same circle");
  const half = circleOverlap(1, 1, 1);
  assert.ok(half > 1.2 && half < 1.25, `${half}`);
});

test("the close-up's zoom: about 2.97 at latitude 0 and 2.79 at 28 (900 pixels high); half the window is a gap of 0.608", () => {
  near(zoomForMoonGap(0.61, 0, 900, FOV), 2.97, 0.02, "latitude 0");
  near(zoomForMoonGap(0.61, 28, 900, FOV), 2.79, 0.02, "latitude 28");
  near(gapForMoonShare(0.5, 900, FOV), 0.608, 0.002, "the gap");
  near(moonShareAtGap(gapForMoonShare(0.5, 900, FOV), 900, FOV), 0.5, 1e-9, "and back");
  // The camera then sits that far beyond the Moon: the view's k is 2.5 + the gap, the Moon half the height across.
  const zoom = zoomForMoonGap(0.608, 0, 900, FOV);
  const v = view(0, 0, zoom);
  near(v.k, 3.108, 1e-3, "the camera's distance");
  const seen = moonSeen(v, IN_LINE);
  near(seen.r * 2 / 900, 0.5, 0.005, "the Moon's share of the height");
  // From about 170 % down to about 20 % of the window's height.
  assert.equal(clampGap(0.1), 0.2);
  assert.equal(clampGap(9), 1.5);
  near(moonShareAtGap(0.2, 900, FOV), 1.7, 0.1, "the nearest");
  near(moonShareAtGap(1.5, 900, FOV), 0.2, 0.02, "the farthest");
});

test("gapForZoom is zoomForMoonGap the other way round; a short window cannot zoom out to the largest gap", () => {
  for (const [gap, lat, height] of [[0.2, 0, 900], [0.61, 28, 900], [1.5, -60, 1440]] as const) {
    near(gapForZoom(zoomForMoonGap(gap, lat, height, FOV), lat, height, FOV), gap, 1e-9, `gap ${gap}`);
  }
  // 300 pixels high at latitude 28: the gap 1.5 wants a zoom under the map's least (1); at zoom 1 the gap is smaller.
  assert.ok(zoomForMoonGap(1.5, 28, 300, FOV) < 1);
  const allowed = gapForZoom(1, 28, 300, FOV);
  assert.ok(allowed > 0.2 && allowed < 1.5, `the gap at zoom 1: ${allowed}`);
});

test("the Moon's axes: the side we see faces the earth, east is to the right as seen from the earth", () => {
  for (const place of [{ ra: 0, dec: 0 }, { ra: 135, dec: 20 }, { ra: 300, dec: -27 }]) {
    const centre = moonCentre(place);
    const axes = moonAxes(centre);
    near(moonLongitudeFacing(axes, centre.map((v) => -v) as Vec), 0, 1e-9, "the point facing the earth");
    // Seen from the earth's centre, looking at the Moon with north up: right is look x north.
    const look = centre.map((v) => v / 2.5) as Vec;
    const up: Vec = [0, 0, 1];
    const right: Vec = [look[1] * up[2] - look[2] * up[1], look[2] * up[0] - look[0] * up[2], look[0] * up[1] - look[1] * up[0]];
    const east = apply(axes, [0, 1, 0]);
    const across = (east[0] * right[0] + east[1] * right[1] + east[2] * right[2]) / Math.hypot(...right);
    assert.ok(across > 0.9, `east is ${across} to the right at ${JSON.stringify(place)}`);
    // Its north is near the sky's (within the obliquity and the Moon's 5 degrees).
    assert.ok(apply(axes, [0, 0, 1])[2] > 0.85);
  }
});

test("the close-up first shows the far side; the button's half turn brings the side we see from Earth round", () => {
  const centre = IN_LINE;
  const axes = moonAxes(centre);
  const camera: Vec = [3.1, 0, 0];
  assert.equal(nearSideFaces(bodyAxes(axes, IDENTITY), centre, camera), false);
  near(Math.abs(moonLongitudeFacing(bodyAxes(axes, IDENTITY), [1, 0, 0])), 180, 1e-9, "the far side's middle");
  assert.equal(nearSideFaces(bodyAxes(axes, NEAR_SIDE_TURN), centre, camera), true);
  near(moonLongitudeFacing(bodyAxes(axes, NEAR_SIDE_TURN), [1, 0, 0]), 0, 1e-9, "the near side's middle");
  assert.equal(closeUpWords(false), "The Moon (far side, which never faces Earth)");
  assert.equal(closeUpWords(true), "The Moon (the side we see from Earth)");
});

test("the turn helpers: a drag of a full turn comes back to the start; the keys and the blend", () => {
  const v = view(0, 0, 3);
  const axes = moonAxes(IN_LINE);
  const radius = 200;
  let turn = IDENTITY;
  for (let step = 0; step < 100; step++) turn = dragTurn(turn, axes, v, 2 * Math.PI * radius / 100, 0, radius);
  assert.ok(turnAngle(turn, IDENTITY) < 0.01, `${turnAngle(turn, IDENTITY)} degrees off after a full turn across`);
  turn = IDENTITY;
  for (let step = 0; step < 100; step++) turn = dragTurn(turn, axes, v, 0, 2 * Math.PI * radius / 100, radius);
  assert.ok(turnAngle(turn, IDENTITY) < 0.01, `${turnAngle(turn, IDENTITY)} degrees off after a full turn down`);
  // A drag of 0.3 of the radius to the right: the surface under the middle moves 0.3 radian (17.2 degrees) right.
  const facing = (turn: typeof IDENTITY): Vec => apply(transpose(bodyAxes(axes, turn)), [1, 0, 0]);
  const before = facing(IDENTITY);
  const dragged = dragTurn(IDENTITY, axes, v, radius * 0.3, 0, radius);
  const after = facing(dragged);
  near(Math.acos(before[0] * after[0] + before[1] * after[1] + before[2] * after[2]), 0.3, 1e-9, "turned by 0.3 radian");
  // What faced the camera now lies to its right.
  const was = apply(bodyAxes(axes, dragged), before);
  assert.ok(was[1] > 0.29, `the old middle went to ${JSON.stringify(was)}`);
  // 24 key steps of 15 degrees: a full turn.
  turn = IDENTITY;
  for (let step = 0; step < 24; step++) turn = keyTurn(turn, axes, v, 1, 0);
  assert.ok(turnAngle(turn, IDENTITY) < 0.01);
  near(turnAngle(keyTurn(IDENTITY, axes, v, 0, -1), IDENTITY), 15, 1e-6, "one key step");
  // The blend: its ends, and half way round half a turn is a quarter turn.
  assert.ok(turnAngle(blendTurn(IDENTITY, NEAR_SIDE_TURN, 0), IDENTITY) < 1e-6);
  assert.ok(turnAngle(blendTurn(IDENTITY, NEAR_SIDE_TURN, 1), NEAR_SIDE_TURN) < 1e-4);
  near(turnAngle(blendTurn(IDENTITY, NEAR_SIDE_TURN, 0.5), IDENTITY), 90, 1e-4, "half way");
});

test("isClick: 3 pixels is a click, 5 a drag", () => {
  assert.equal(isClick({ x: 10, y: 10 }, { x: 13, y: 10 }), true);
  assert.equal(isClick({ x: 10, y: 10 }, { x: 13, y: 14 }), false);
  assert.equal(isClick({ x: 10, y: 10 }, { x: 10, y: 15 }), false);
});

test("slow PCs: the median of the first 60 frames over 34 ms; and when the sharp map is loaded", () => {
  assert.equal(framesTooSlow(Array(59).fill(80)), false);
  assert.equal(framesTooSlow(Array(60).fill(35)), true);
  assert.equal(framesTooSlow([...Array(29).fill(80), ...Array(31).fill(16)]), false);
  assert.equal(wantsSharpMap(true, 50, 16384, false), true);
  assert.equal(wantsSharpMap(false, 250, 16384, false), true);
  assert.equal(wantsSharpMap(false, 100, 16384, false), false);
  assert.equal(wantsSharpMap(true, 300, 2048, false), false);
  assert.equal(wantsSharpMap(true, 300, 16384, true), false);
});
