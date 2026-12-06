// Tests of the moving wind's plain rules (docs/ARCHITECTURE.md, "Weather maps",
// "Wind"): reading the engine's numbers, the bilinear look-up across the 180
// degree line, the particles' moves, their view on the flat map and on the
// ball, the arrows and the legend in each unit. Run with "npm test". Every
// number here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { ALL_SEEN, horizonOf, isNearSide } from "./globelogic";
import {
  ARROW_SPACING, arrowSpacing, ARROWS_MOST, inWindView, viewTurns, particleCount, Particles, PARTICLES_LEAST, PARTICLES_MOST,
  PIXELS_PER_MS, randomPlace, readWindField, strength, TRAIL, trailLines, viewHolds, widenView, windArrows, windAt,
  windLegend, windView, wrapLongitude,
} from "./windlogic";
import type { WindField } from "./windlogic";

const WIDTH = 720, HEIGHT = 361;

/** The engine's answer for a made-up wind: `u(lon, lat)` and `v(lon, lat)` in m/s (null: no value). */
function made(u: (lon: number, lat: number) => number | null, v: (lon: number, lat: number) => number | null,
  width = WIDTH, height = HEIGHT): ArrayBuffer {
  const step = 360 / width;
  const buffer = new ArrayBuffer(64 + 2 * width * height);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  bytes.set([..."MAATSWX1"].map((c) => c.charCodeAt(0)), 0);
  bytes.set([..."wind"].map((c) => c.charCodeAt(0)), 8);
  view.setUint16(24, width, true);
  view.setUint16(26, height, true);
  view.setBigInt64(36, 1764849600n, true);
  view.setUint16(44, 9, true);
  const pack = (value: number | null): number => (value === null ? 0 : Math.min(255, Math.max(1, 128 + Math.round(value * 2))));
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const lon = -180 + column * step, lat = 90 - row * step;
      bytes[64 + row * width + column] = pack(u(lon, lat));
      bytes[64 + width * height + row * width + column] = pack(v(lon, lat));
    }
  }
  return buffer;
}

const steady = (): WindField => readWindField(made(() => 10, () => 0))!;

/** A repeatable random number: the same particles every run. */
function seeded(seed = 1): () => number {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

const flatView = (west: number, south: number, east: number, north: number, zoom = 3) =>
  windView(west, south, east, north, zoom, 512, ALL_SEEN, false);

test("the engine's wind numbers are read, and anything else is refused", () => {
  const field = readWindField(made((lon) => (lon === 0 ? -20 : 10), () => 2))!;
  assert.equal(field.width, WIDTH);
  assert.equal(field.height, HEIGHT);
  assert.equal(field.step, 0.5);
  assert.equal(field.valid, 1764849600);
  assert.equal(field.hour, 9);
  assert.equal(field.u[180 * WIDTH + 360], -20);           // 0 degrees, the equator
  assert.equal(field.u[180 * WIDTH + 359], 10);
  assert.equal(field.v[0], 2);
  const noValue = readWindField(made(() => null, () => 1))!;
  assert.ok(Number.isNaN(noValue.u[5]!));
  const good = made(() => 1, () => 1);
  assert.equal(readWindField(good.slice(0, good.byteLength - 1)), null);           // cut short
  const other = made(() => 1, () => 1);
  new Uint8Array(other).set([..."rain"].map((c) => c.charCodeAt(0)), 8);
  assert.equal(readWindField(other), null);                                         // not the wind
  const magic = made(() => 1, () => 1);
  new Uint8Array(magic)[0] = 0;
  assert.equal(readWindField(magic), null);
  assert.equal(readWindField(new ArrayBuffer(10)), null);
  assert.equal(readWindField(made(() => 1, () => 1, 720, 360)), null);              // not the world grid
});

test("the wind between the points is bilinear, and wraps across the 180 degree line", () => {
  // U is the longitude in m/s from 0 to 60 E (and 36 m/s from 170 E to 180); V is the latitude, up to 60 degrees.
  const field = readWindField(made((lon) => (lon >= 170 ? 36 : lon >= 0 && lon <= 60 ? lon : 0),
    (_, lat) => (Math.abs(lat) <= 60 ? lat : 0)))!;
  const out = [0, 0];
  assert.ok(windAt(field, 10.25, 45.25, out));
  assert.ok(Math.abs(out[0]! - 10.25) < 1e-6, String(out[0]));
  assert.ok(Math.abs(out[1]! - 45.25) < 1e-6, String(out[1]));
  assert.ok(windAt(field, 10.4, -30.1, out));
  assert.ok(Math.abs(out[0]! - 10.4) < 1e-5 && Math.abs(out[1]! + 30.1) < 1e-5, String(out));
  // Across the 180 degree line: half way between 179.5 E (36 m/s) and 180 W (0).
  assert.ok(windAt(field, 179.75, 0, out));
  assert.ok(Math.abs(out[0]! - 18) < 1e-6, String(out[0]));
  // The same place by another name: 190 E is 170 W.
  const a = [0, 0], b = [0, 0];
  windAt(field, 190, 10, a);
  windAt(field, -170, 10, b);
  assert.deepEqual(a, b);
  // The poles are the last row; a place with a point without value gives nothing.
  assert.ok(windAt(field, 20, 90, out));
  assert.ok(windAt(field, 20, -90, out));
  const holes = readWindField(made((lon) => (lon === 10 ? null : 5), () => 0))!;
  assert.equal(windAt(holes, 10.2, 0, out), false);
  assert.equal(windAt(holes, 20, 0, out), true);
  assert.equal(wrapLongitude(190), -170);
  assert.equal(wrapLongitude(-190), 170);
  assert.equal(wrapLongitude(180), -180);
});

test("a particle moves with the wind, PIXELS_PER_MS pixels a step per m/s, and keeps a short trail", () => {
  const field = steady();
  const view = flatView(-60, -60, 60, 60, 3);
  const particles = new Particles(1, seeded());
  particles.scatter(view);
  const start = [particles.places[0]!, particles.places[1]!];
  for (let k = 0; k < 4; k++) particles.step(field, view);
  const head = 2 * particles.head;
  // 10 m/s east: 4 steps x 10 x PIXELS_PER_MS pixels, in degrees at zoom 3 (512-pixel tiles).
  const expected = start[0]! + 4 * 10 * PIXELS_PER_MS * (360 / (512 * 8));
  assert.ok(Math.abs(particles.places[head]! - expected) < 1e-4, `${particles.places[head]} against ${expected}`);
  assert.ok(Math.abs(particles.places[head + 1]! - start[1]!) < 1e-6);
  assert.equal(particles.age[0], 4);
  assert.equal(particles.speed[0], 10);
  // Its lines: the four moves drawn, fading towards the tail; the two not made yet see-through.
  const lines = TRAIL - 1;
  const from = new Float32Array(2 * lines), to = new Float32Array(2 * lines), colours = new Uint8Array(4 * lines);
  const drawn = trailLines(particles, [255, 255, 255, 200], from, to, colours);
  assert.equal(drawn, 4);
  const alphas = [...colours].filter((_, k) => k % 4 === 3);
  assert.ok(alphas[0]! > alphas[1]! && alphas[1]! > alphas[2]! && alphas[2]! > alphas[3]! && alphas[3]! > 0, String(alphas));
  assert.deepEqual(alphas.slice(4), [0, 0]);
  assert.equal(from[0], particles.places[head]);              // the first line starts at the head
  assert.ok(from[0]! > to[0]!);                                // and points back along the trail
});

test("a particle that leaves the view, finds no wind or has lived its life starts again inside the view", () => {
  const view = flatView(-10, -10, 10, 10, 6);
  const particles = new Particles(300, seeded(3));
  particles.scatter(view);
  const fast = readWindField(made(() => 60, () => 0))!;
  for (let k = 0; k < 400; k++) particles.step(fast, view);
  for (let p = 0; p < particles.count; p++) {
    const at = 2 * (p * TRAIL + particles.head);
    // Every head is in the view, or is a particle drawn once more on its way out (it starts again next step).
    if (particles.age[p]! < particles.life[p]!) {
      assert.ok(inWindView(view, particles.places[at]!, particles.places[at + 1]!), `particle ${p} is outside`);
    }
  }
  const none = readWindField(made(() => null, () => null))!;
  particles.step(none, view);
  assert.ok([...particles.age].every((age) => age === 0));      // no wind: all start again, none drawn
});

test("across the 180 degree line the particles keep running longitudes: no trail jumps across the world", () => {
  // The view from 170 E to 170 W, as the map gives it (east above 180).
  const view = flatView(170, -20, 190, 20, 4);
  const particles = new Particles(500, seeded(5));
  particles.scatter(view);
  const field = steady();
  let crossed = 0;
  for (let k = 0; k < 60; k++) {
    particles.step(field, view);
    const lines = TRAIL - 1;
    const from = new Float32Array(2 * lines * particles.count), to = new Float32Array(2 * lines * particles.count);
    trailLines(particles, [255, 255, 255, 255], from, to, new Uint8Array(4 * lines * particles.count));
    for (let k2 = 0; k2 < from.length; k2 += 2) {
      if (!Number.isFinite(from[k2]!)) continue;
      assert.ok(Math.abs(from[k2]! - to[k2]!) < 1, `a line from ${from[k2]} to ${to[k2]}`);
      if (from[k2]! > 180 && to[k2]! <= 180) crossed++;
    }
  }
  assert.ok(crossed > 0, "no trail crossed the 180 degree line");
  // Places in the view are found by either name.
  assert.ok(inWindView(view, -175, 0));
  assert.ok(inWindView(view, 185, 0));
  assert.ok(!inWindView(view, 160, 0));
  assert.ok(!inWindView(view, -160, 0));
});

test("a particle numbered a world away from the view is moved by whole turns, trail and all, not drawn off the map", () => {
  const view = flatView(170, -20, 190, 20, 4);
  assert.equal(viewTurns(view, 180), 0);
  assert.equal(viewTurns(view, -175), 360);
  assert.equal(viewTurns(view, 905), -720);
  assert.equal(viewTurns(view, 160), 0);                     // outside however numbered: left as it is
  assert.equal(viewTurns(flatView(-180, -80, 180, 80, 1), 500), 0);   // the whole world: nothing to bring in
  // The same view numbered as the map gives it after its centre went from 180 to -180.
  const particles = new Particles(200, seeded(9));
  particles.scatter(view);
  const field = steady();
  particles.step(field, view);
  const turned = flatView(-190, -20, -170, 20, 4);
  particles.step(field, turned);
  for (let p = 0; p < particles.count; p++) {
    if (particles.age[p] === 0 || particles.age[p]! >= particles.life[p]!) continue;
    for (let k = 0; k < TRAIL; k++) {
      const lon = particles.places[2 * (p * TRAIL + k)]!;
      assert.ok(lon >= -200 && lon <= -160, `particle ${p}, place ${k}: ${lon}`);
    }
  }
  assert.ok([...particles.age].filter((age) => age === 2).length > 150, "the particles started again instead of moving on");
});

test("on the ball only the near side gets particles, spread over its surface", () => {
  // The whole ball at world zoom, centred on 0, 0: MapLibre gives the world as its box.
  const seen = horizonOf("globe", 0, 0, 1.6, 768, 36.87);
  const view = windView(-180, -90, 180, 90, 1.6, 512, seen, true);
  const random = seeded(7);
  let far = 0, near = 0;
  for (let k = 0; k < 2000; k++) {
    const place = randomPlace(view, random);
    if (!place) continue;
    if (isNearSide(seen, place[0], place[1])) near++;
    else far++;
  }
  assert.equal(far, 0);
  assert.ok(near > 1900, String(near));
  // A particle blown round the edge of the ball starts again on the near side.
  const particles = new Particles(400, seeded(9));
  particles.scatter(view);
  const fast = readWindField(made(() => 60, () => 20))!;
  for (let k = 0; k < 300; k++) {
    particles.step(fast, view);
    for (let p = 0; p < particles.count; p++) {
      if (particles.age[p]! >= particles.life[p]!) continue;
      const at = 2 * (p * TRAIL + particles.head);
      assert.ok(isNearSide(seen, particles.places[at]!, particles.places[at + 1]!), "a particle behind the ball");
    }
  }
  // On the flat map everything in the box is seen.
  assert.ok(inWindView(flatView(-180, -80, 180, 80, 1), 179, 79));
});

test("as many particles as the map is large, within bounds; the lines stronger in stronger wind", () => {
  assert.equal(particleCount(1366, 768), Math.round(1366 * 768 / 400));
  assert.equal(particleCount(200, 200), PARTICLES_LEAST);
  assert.equal(particleCount(3840, 2160), PARTICLES_MOST);
  assert.equal(strength(0), 0.3);
  assert.equal(strength(25), 1);
  assert.equal(strength(60), 1);
  assert.ok(strength(10) > strength(5));
});

test("the arrows: a thinned grid over the view, pointing downwind, none behind the ball, never too many", () => {
  const field = readWindField(made(() => 10, () => 0))!;
  const view = flatView(0, -20, 40, 20, 4);
  const arrows = windArrows(field, view);
  assert.ok(arrows.length > 50 && arrows.length < 400, String(arrows.length));
  for (const arrow of arrows) {
    const [tailLon, tailLat, tipLon, tipLat] = arrow.lines[0]!;
    assert.ok(tipLon > tailLon, "an arrow points upwind");                 // towards the east
    assert.ok(Math.abs(tipLat - tailLat) < 1e-6);
    assert.equal(arrow.lines.length, 3);
    for (const head of arrow.lines.slice(1)) assert.ok(head[2] < head[0]);   // the head's strokes go back
  }
  // About ARROW_SPACING pixels apart: at zoom 4, 56 pixels are 9.8 degrees... of 512-pixel tiles: 56 * 360 / 8192.
  const lons = [...new Set(arrows.map((arrow) => Math.round((arrow.lines[0]![0] + arrow.lines[0]![2]) * 500)))];
  assert.ok(lons.length >= 15 && lons.length <= 20, String(lons.length));
  // The whole world at a high zoom still gives at most ARROWS_MOST.
  assert.ok(windArrows(field, flatView(-180, -80, 180, 80, 8)).length <= ARROWS_MOST);
  // Calm: no arrow. No wind: no arrow.
  assert.equal(windArrows(readWindField(made(() => 0, () => 0))!, view).length, 0);
  assert.equal(windArrows(readWindField(made(() => null, () => null))!, view).length, 0);
  // Behind the ball: none.
  const seen = horizonOf("globe", 0, 0, 1.6, 768, 36.87);
  const ball = windArrows(field, windView(-180, -90, 180, 90, 1.6, 512, seen, true));
  assert.ok(ball.length > 0);
  for (const arrow of ball) {
    const [lon, lat] = arrow.lines[0]!;
    assert.ok(isNearSide(seen, (lon + arrow.lines[0]![2]) / 2, (lat + arrow.lines[0]![3]) / 2));
  }
});

test("the arrows lie on the ground: a view moved a little gives the same arrows where the two overlap", () => {
  const field = readWindField(made((lon, lat) => 5 + lon / 30 + lat / 20, (lon) => lon / 40))!;
  const middle = (arrow: { lines: [number, number, number, number][] }) =>
    `${((arrow.lines[0]![0] + arrow.lines[0]![2]) / 2).toFixed(4)} ${((arrow.lines[0]![1] + arrow.lines[0]![3]) / 2).toFixed(4)}`;
  const inside = (arrow: { lines: [number, number, number, number][] }, west: number, east: number, south: number,
    north: number) => {
    const [lon, lat] = [(arrow.lines[0]![0] + arrow.lines[0]![2]) / 2, (arrow.lines[0]![1] + arrow.lines[0]![3]) / 2];
    return lon > west && lon < east && lat > south && lat < north;
  };
  // As a map following a ship sees it: the same zoom, the view a fraction of a degree further on each frame.
  const first = windArrows(field, flatView(0, -20, 40, 20, 4));
  const moved = windArrows(field, flatView(0.37, -19.81, 40.37, 20.19, 4));
  const shared = (arrows: typeof first) => arrows.filter((arrow) => inside(arrow, 1, 39, -18, 18)).map(middle).sort();
  assert.ok(shared(first).length > 100);
  assert.deepEqual(shared(moved), shared(first));
  // Across the 180 degree line (running longitudes): the same arrows as on the other side, one turn on.
  const east = windArrows(field, flatView(170, -10, 200, 10, 4)).filter((arrow) => inside(arrow, 185, 195, -8, 8));
  const west = windArrows(field, flatView(-190, -10, -160, 10, 4)).filter((arrow) => inside(arrow, -175, -165, -8, 8));
  assert.ok(east.length > 10);
  assert.deepEqual(east.map((arrow) => middle({ lines: [arrow.lines[0]!.map((value, k) => (k % 2 === 0 ? value - 360 : value)) as [number, number, number, number]] })).sort(),
    west.map(middle).sort());
});

test("the arrows' box: the view and a margin, kept while the view stays inside; the spacing grows on huge screens", () => {
  const view = flatView(10, -20, 50, 20, 4);
  const box = widenView(view, 0.25);
  assert.deepEqual([box.west, box.east, box.south, box.north], [0, 60, -30, 30]);
  assert.equal(box.horizon, ALL_SEEN);
  assert.ok(viewHolds(box, view));
  assert.ok(viewHolds(box, flatView(15, -25, 55, 15, 4)));
  assert.ok(!viewHolds(box, flatView(25, -20, 65, 20, 4)));
  // Never a whole turn (the longitudes keep running across the 180 degree line), never past 85 degrees.
  const wide = widenView(flatView(100, -80, 300, 80, 1), 0.25);
  assert.ok(wide.east - wide.west < 360 && wide.west <= 100 && wide.east >= 300, `${wide.west} ${wide.east}`);
  assert.deepEqual([wide.south, wide.north], [-85, 85]);
  const world = widenView(flatView(-180, -80, 180, 80, 1), 0.25);
  assert.deepEqual([world.west, world.east], [-180, 180]);
  assert.equal(arrowSpacing(1366 * 1.5, 768 * 1.5), ARROW_SPACING);
  assert.ok(arrowSpacing(3840 * 1.5, 2160 * 1.5) > ARROW_SPACING);
  assert.ok((3840 * 1.5 / arrowSpacing(3840 * 1.5, 2160 * 1.5)) * (2160 * 1.5 / arrowSpacing(3840 * 1.5, 2160 * 1.5))
    <= ARROWS_MOST);
});

test("the wind's legend in km/h, knots or miles an hour, as Settings says", () => {
  const metric = windLegend("metric");
  assert.equal(metric.unit, "km/h");
  assert.deepEqual(metric.ticks.map((tick) => tick.words), ["0", "20", "40", "60", "80"]);
  assert.ok(Math.abs(metric.ticks[1]!.share - 20 / 90) < 1e-9);
  const knots = windLegend("nautical");
  assert.equal(knots.unit, "kn");
  assert.deepEqual(knots.ticks.map((tick) => tick.words), ["0", "10", "20", "30", "40"]);
  const miles = windLegend("imperial");
  assert.equal(miles.unit, "mph");
  assert.deepEqual(miles.ticks.map((tick) => tick.words), ["0", "10", "20", "30", "40", "50"]);
  assert.ok(miles.ticks.every((tick) => tick.share >= 0 && tick.share <= 1));
  assert.equal(windLegend(undefined).unit, "km/h");
  assert.match(metric.gradient, /^linear-gradient\(to right, rgba\(/);
});
