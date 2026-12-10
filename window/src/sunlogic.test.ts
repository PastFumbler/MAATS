// Tests of the sun's place and the night side (docs/ARCHITECTURE.md, "Day
// and night"): the point under the sun against the equinoxes and solstices
// of 2026 and the equation of time's known turning points, the line between
// day and night across the 180 degree line, the twilight band's softness,
// the pictures of the night side, the city lights, and the time drawn.
// Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanLights, DAYNIGHT_TIP, dayNightTip, columnLongitude, glowingLights, LIGHTS_BOTTOM, LIGHTS_FADE_STEP, LIGHTS_FULL_TO_ZOOM,
  LIGHTS_GONE_AT_ZOOM, LIGHTS_TOP, lightsFade, lightsFadeStops, lightsShare, minuteOf, nightLook,
  nightShare, rowLatitude, shadePixels, shadeTile, shadingTime, subsolar, sunAltitude, sunOf, terminatorLatitude, TWILIGHT_BOTTOM,
  TWILIGHT_TOP, wrap180,
} from "./sunlogic";
import type { Light } from "./sunlogic";

const at = (iso: string): number => Date.parse(iso);
const near = (actual: number, expected: number, within: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);
};

test("the equinoxes of 2026: the sun stands over the equator", () => {
  // March equinox 20 March 2026 14:46 UTC, September equinox 23 September 2026 00:05 UTC.
  near(subsolar(at("2026-03-20T14:46:00Z")).lat, 0, 0.02, "March equinox");
  near(subsolar(at("2026-09-23T00:05:00Z")).lat, 0, 0.02, "September equinox");
  // A day before and after, it has moved about 0.4 degree, north in March and south in September.
  assert.ok(subsolar(at("2026-03-21T14:46:00Z")).lat > 0.35);
  assert.ok(subsolar(at("2026-09-24T00:05:00Z")).lat < -0.35);
});

test("the solstices of 2026: the sun over the tropics, 23.44 degrees north and south", () => {
  // June solstice 21 June 2026 08:24 UTC; December solstice 21 December 2026 20:50 UTC. Obliquity 23.436.
  near(subsolar(at("2026-06-21T08:24:00Z")).lat, 23.436, 0.01, "June solstice");
  near(subsolar(at("2026-12-21T20:50:00Z")).lat, -23.436, 0.01, "December solstice");
  // It is the turning point: a few days either side the sun stands lower.
  for (const days of [-3, 3]) {
    assert.ok(subsolar(at("2026-06-21T08:24:00Z") + days * 86_400_000).lat < 23.436);
    assert.ok(subsolar(at("2026-12-21T20:50:00Z") + days * 86_400_000).lat > -23.436);
  }
});

test("1 January 2000 at noon UTC (J2000), as the almanacs give it", () => {
  const sun = subsolar(at("2000-01-01T12:00:00Z"));
  near(sun.lat, -23.03, 0.05, "declination");
  near(sun.equationOfTime, -3.3, 0.2, "equation of time");
});

test("the equation of time: about +16.4 min early in November, about -14.2 min in mid-February, near 0 in mid-April", () => {
  near(subsolar(at("2026-11-03T12:00:00Z")).equationOfTime, 16.4, 0.2, "3 November");
  near(subsolar(at("2026-02-11T12:00:00Z")).equationOfTime, -14.2, 0.2, "11 February");
  near(subsolar(at("2026-04-15T12:00:00Z")).equationOfTime, 0, 0.5, "15 April");
});

test("the point under the sun at 12:00 UTC is near 0 degrees, off by the equation of time (a minute is a quarter degree)", () => {
  for (const day of ["2026-01-10", "2026-04-15", "2026-06-21", "2026-11-03", "2026-12-06"]) {
    const sun = subsolar(at(`${day}T12:00:00Z`));
    near(sun.lon, -sun.equationOfTime / 4, 0.01, `${day} longitude`);
    assert.ok(Math.abs(sun.lon) < 4.2, `${day}: ${sun.lon}`);
  }
  // Early November the sun's noon at Greenwich comes at about 11:44 UTC, so at 12:00 it is 4.1 degrees west.
  near(subsolar(at("2026-11-03T12:00:00Z")).lon, -4.1, 0.1, "3 November");
  // It moves west 15 degrees an hour; at 00:00 UTC it is near the 180 degree line, and is written -180 to 180.
  const midnight = subsolar(at("2026-04-15T00:00:00Z")).lon;
  assert.ok(Math.abs(Math.abs(midnight) - 180) < 0.2, String(midnight));
  near(wrap180(subsolar(at("2026-04-15T18:00:00Z")).lon), -90, 0.2, "18:00 UTC");
  near(subsolar(at("2026-04-15T06:00:00Z")).lon, 90, 0.2, "06:00 UTC");
});

test("wrap180 brings any longitude into -180 to 180", () => {
  assert.equal(wrap180(190), -170);
  assert.equal(wrap180(-190), 170);
  assert.equal(wrap180(180), -180);
  assert.equal(wrap180(540), -180);
  assert.equal(wrap180(0), 0);
});

test("the sun's altitude: 90 under it, -90 on the other side of the earth, 0 a quarter of the way round", () => {
  const point = subsolar(at("2026-06-21T08:24:00Z"));
  const sun = sunOf(point);
  near(sunAltitude(sun, point.lon, point.lat), 90, 1e-6, "under the sun");
  near(sunAltitude(sun, wrap180(point.lon + 180), -point.lat), -90, 1e-6, "the antipode");
  near(sunAltitude(sun, wrap180(point.lon + 90), 0), 0, 1e-6, "on the equator, 90 degrees east");
  // At the June solstice the north pole has the sun 23.44 degrees up all day, the south pole as far down.
  for (const hours of [0, 6, 12, 18]) {
    const moved = sunOf(subsolar(at("2026-06-21T00:00:00Z") + hours * 3_600_000));
    near(sunAltitude(moved, 0, 90), 23.44, 0.02, "north pole");
    near(sunAltitude(moved, 0, -90), -23.44, 0.02, "south pole");
  }
});

test("the line between day and night crosses the 180 degree line without a step", () => {
  // The sun over the prime meridian: the line runs north-south near 90 E and 90 W, the dark side round 180.
  for (const iso of ["2026-06-21T12:00:00Z", "2026-12-06T12:00:00Z", "2026-12-06T23:30:00Z", "2026-03-01T03:00:00Z"]) {
    const sun = sunOf(subsolar(at(iso)));
    const east = terminatorLatitude(sun, 179.999)!;
    const west = terminatorLatitude(sun, -179.999)!;
    near(east, west, 0.01, `${iso} line at the 180 degree line`);
    near(sunAltitude(sun, 179.999, 40), sunAltitude(sun, -179.999, 40), 0.01, `${iso} altitude at the 180 degree line`);
    // On the line itself the sun is on the horizon, at every longitude.
    for (const lon of [-180, -135, -45, 0, 60, 120, 179.5]) {
      near(sunAltitude(sun, lon, terminatorLatitude(sun, lon)!), 0, 1e-6, `${iso} at ${lon}`);
    }
  }
  // On the day of an equinox the line runs through the poles: no one latitude.
  assert.equal(terminatorLatitude({ lon: 0, sinLat: 0, cosLat: 1 }, 30), null);
});

test("the twilight band is soft: nothing in daylight, full night from -12, an S-curve with no step between", () => {
  assert.equal(nightShare(30), 0);
  assert.equal(nightShare(TWILIGHT_TOP), 0);
  assert.equal(nightShare(TWILIGHT_BOTTOM), 1);
  assert.equal(nightShare(-40), 1);
  near(nightShare((TWILIGHT_TOP + TWILIGHT_BOTTOM) / 2), 0.5, 1e-9, "half way");
  const levels = new Set<number>();
  let before = 0;
  for (let altitude = 0; altitude >= -12; altitude -= 0.25) {
    const share = nightShare(altitude);
    assert.ok(share >= before, `darker as the sun sinks: ${altitude}`);
    assert.ok(share - before < 0.04, `no step at ${altitude}`);
    before = share;
    levels.add(Math.round(share * 255));
  }
  assert.ok(levels.size >= 40, `only ${levels.size} levels in the band`);
});

test("city lights come on through the twilight, after the sun has set", () => {
  assert.equal(lightsShare(5), 0);
  assert.equal(lightsShare(0), 0);
  assert.equal(lightsShare(LIGHTS_TOP), 0);
  assert.equal(lightsShare(LIGHTS_BOTTOM), 1);
  assert.ok(lightsShare(-6) > 0.2 && lightsShare(-6) < 0.8);
  assert.ok(LIGHTS_TOP < TWILIGHT_TOP && LIGHTS_BOTTOM >= TWILIGHT_BOTTOM);
});

test("the tile's rows and columns: Web Mercator, the world edge at 85.05 degrees", () => {
  near(rowLatitude(0, 0, 0, 1e6), 85.0511, 0.001, "top row");
  near(rowLatitude(0, 0, 255, 256) + rowLatitude(0, 0, 0, 256), 0, 1e-9, "symmetric");
  near(rowLatitude(1, 0, 255, 256), 0.352, 0.002, "the row over the equator");
  near(columnLongitude(0, 0, 0, 256), -180 + 360 / 512, 1e-9, "first column");
  near(columnLongitude(2, 3, 255, 256), 180 - 90 / 512, 1e-9, "last column");
});

/** The picture of one tile, worked out as the map's protocol does. */
function tile(iso: string, z: number, x: number, y: number, size = 64): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  shadeTile(sunOf(subsolar(at(iso))), z, x, y, size, out);
  return out;
}
const alphaAt = (pixels: Uint8ClampedArray, size: number, column: number, row: number): number =>
  pixels[(row * size + column) * 4 + 3]!;

test("the world's picture at noon UTC at the March equinox: day round 0 degrees, night round 180, the band between", () => {
  const size = 128;
  const world = tile("2026-03-20T12:00:00Z", 0, 0, 0, size);
  const middle = size / 2;
  // Every pixel is the night's colour; only the opacity changes.
  for (let at = 0; at < world.length; at += 4) assert.deepEqual([world[at], world[at + 1], world[at + 2]], [3, 8, 30]);
  assert.equal(alphaAt(world, size, middle, middle), 0, "noon at 0 degrees: daylight");
  assert.equal(alphaAt(world, size, 0, middle), 255, "midnight at 180 degrees: full night");
  assert.equal(alphaAt(world, size, size - 1, middle), 255);
  // Along the equator from noon to midnight: darker step by step, through many levels in between.
  const levels = new Set<number>();
  let before = 0;
  for (let column = middle; column < size; column++) {
    const alpha = alphaAt(world, size, column, middle);
    assert.ok(alpha >= before, `column ${column}`);
    before = alpha;
    if (alpha > 0 && alpha < 255) levels.add(alpha);
  }
  assert.ok(levels.size >= 3, `only ${levels.size} levels in the band at this size`);
  // Finer: zoom 3 over the line at 90 E (tile x 6 holds 90 to 135 E): many levels across one tile.
  const close = tile("2026-03-20T12:00:00Z", 3, 6, 3, 256);
  const steps = new Set<number>();
  for (let column = 0; column < 256; column++) steps.add(alphaAt(close, 256, column, 255));
  assert.ok(steps.size >= 40, `only ${steps.size} levels across the band at zoom 3`);
});

test("tiles meet without a seam: each pixel is the night at its own middle, across the 180 degree line too", () => {
  const size = 64;
  const iso = "2026-12-06T16:00:00Z";
  const sun = sunOf(subsolar(at(iso)));
  const expected = (z: number, x: number, y: number, column: number, row: number): number =>
    Math.round(255 * nightShare(sunAltitude(sun, columnLongitude(z, x, column, size), rowLatitude(z, y, row, size))));
  for (const z of [1, 2, 3, 4]) {
    const last = 2 ** z - 1;
    for (let y = 0; y <= last; y++) {
      // The eastmost tile's last column and the westmost tile's first meet at the 180 degree line.
      const east = tile(iso, z, last, y, size);
      const west = tile(iso, z, 0, y, size);
      for (let row = 0; row < size; row++) {
        for (const [pixels, x, column] of [[east, last, size - 1], [east, last, size - 2], [west, 0, 0], [west, 0, 1]] as const) {
          assert.equal(alphaAt(pixels, size, column, row), expected(z, x, y, column, row), `zoom ${z} ${x}/${y} ${column},${row}`);
        }
        // The step across the line is no bigger than the steps beside it (no edge where the tiles meet).
        const across = Math.abs(alphaAt(east, size, size - 1, row) - alphaAt(west, size, 0, row));
        const beside = Math.max(Math.abs(alphaAt(east, size, size - 1, row) - alphaAt(east, size, size - 2, row)),
          Math.abs(alphaAt(west, size, 1, row) - alphaAt(west, size, 0, row)));
        assert.ok(across <= beside * 1.6 + 2, `zoom ${z} row ${y}/${row}: ${across} across, ${beside} beside`);
      }
    }
  }
});

test("the dark side of 6 December 2026 at 16:00 UTC: night in Tokyo and Delhi, twilight in Berlin, day in New York", () => {
  const sun = sunOf(subsolar(at("2026-12-06T16:00:00Z")));
  assert.equal(nightShare(sunAltitude(sun, 139.7, 35.7)), 1, "Tokyo");
  assert.equal(nightShare(sunAltitude(sun, 77.2, 28.6)), 1, "Delhi");
  const berlin = nightShare(sunAltitude(sun, 13.4, 52.5));
  assert.ok(berlin > 0 && berlin < 1, `Berlin ${berlin}`);
  assert.equal(nightShare(sunAltitude(sun, -74, 40.7)), 0, "New York");
});

test("the night side's pictures: 256 pixels for the whole world, fewer for smaller tiles, never coarser than the band needs", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(shadePixels), [256, 128, 64, 64, 64]);
  for (let z = 0; z <= 4; z++) {
    const degreesPerPixel = 360 / 2 ** z / shadePixels(z);
    assert.ok(degreesPerPixel <= 1.41, `zoom ${z}: ${degreesPerPixel} degrees a pixel`);
    assert.ok((TWILIGHT_TOP - TWILIGHT_BOTTOM) / degreesPerPixel >= 8, `zoom ${z}: the band is under 8 pixels`);
  }
  // A small picture of a tile is the big one's pixels averaged: the same night, only coarser.
  const sun = sunOf(subsolar(at("2026-12-06T16:00:00Z")));
  const big = new Uint8ClampedArray(256 * 256 * 4);
  const small = new Uint8ClampedArray(64 * 64 * 4);
  shadeTile(sun, 2, 2, 1, 256, big);
  shadeTile(sun, 2, 2, 1, 64, small);
  let worst = 0;
  for (let row = 0; row < 64; row++) {
    for (let column = 0; column < 64; column++) {
      let sum = 0;
      for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) sum += big[((row * 4 + dy) * 256 + column * 4 + dx) * 4 + 3]!;
      worst = Math.max(worst, Math.abs(sum / 16 - small[(row * 64 + column) * 4 + 3]!));
    }
  }
  assert.ok(worst <= 6, `the small picture differs by up to ${worst} of 255`);
});

test("the city lights that glow: only where the sun is down, brighter as it gets dark", () => {
  const sun = sunOf(subsolar(at("2026-03-20T12:00:00Z")));
  const lights: Light[] = [[0, 0, 1e6], [180, 0, 1e6], [-179.5, 10, 50_000], [95, 0, 200_000], [100, 0, 200_000],
    [90, 0, 30_000]];
  const glowing = glowingLights(sun, lights);
  const by = new Map(glowing.map((one) => [one.light[0], one.glow]));
  assert.equal(by.has(0), false, "noon: no lights");
  assert.equal(by.get(180), 1);
  assert.equal(by.get(-179.5), 1);
  assert.equal(by.has(90), false, "the sun on the horizon: not yet");
  assert.ok(by.get(95)! > 0 && by.get(95)! < 1, "twilight: some");
  assert.ok(by.get(100)! > by.get(95)!, "darker, brighter");
  for (const { light } of glowing) assert.ok(sunAltitude(sun, light[0], light[1]) < LIGHTS_TOP);
});

test("the city lights fade as the map comes closer: full to zoom 5, gone at 8, smoothly between", () => {
  assert.equal(LIGHTS_FULL_TO_ZOOM, 5);
  assert.equal(LIGHTS_GONE_AT_ZOOM, 8);
  // Full at the world, a continent, a country.
  for (const zoom of [0, 1, 2.5, 4, 5]) assert.equal(lightsFade(zoom), 1, `zoom ${zoom}`);
  // None at a city and closer.
  for (const zoom of [8, 9, 12, 22]) assert.equal(lightsFade(zoom), 0, `zoom ${zoom}`);
  // Half way, half; a smoothstep: soft at both ends, steepest in the middle, always going down.
  assert.equal(lightsFade(6.5), 0.5);
  near(lightsFade(5.1), 1, 0.01, "just past the start");
  near(lightsFade(7.9), 0, 0.01, "just before the end");
  let before = 1;
  let steepest = 0;
  let steepestAt = 0;
  for (let zoom = 5; zoom <= 8.0001; zoom += 0.05) {
    const now = lightsFade(zoom);
    assert.ok(now <= before + 1e-12, `it rises at zoom ${zoom}`);
    if (before - now > steepest) { steepest = before - now; steepestAt = zoom; }
    before = now;
  }
  near(steepestAt, 6.5, 0.1, "the steepest point");
  // Symmetric about the middle.
  near(lightsFade(6) + lightsFade(7), 1, 1e-9, "symmetry");
  // Nothing to go by: the lights stay.
  assert.equal(lightsFade(Number.NaN), 1);
  // The map's stops: every half zoom from 5 to 8, from 1 down to 0, each the curve's own value.
  const stops = lightsFadeStops();
  assert.equal(stops.length, (8 - 5) / LIGHTS_FADE_STEP + 1);
  assert.deepEqual(stops[0], [5, 1]);
  assert.deepEqual(stops.at(-1), [8, 0]);
  for (const [zoom, left] of stops) near(left, lightsFade(zoom), 0.0005, `the stop at ${zoom}`);
  assert.ok(stops.every(([zoom], k) => k === 0 || zoom > stops[k - 1]![0]), "the stops are not in order");
});

test("the engine's lights are checked: malformed ones are dropped, never shown", () => {
  const made = cleanLights({ lists: "full", lights: [[10, 50, 20000], [200, 0, 5], [10, 95, 5], [10, 50, -1], [10, 50],
    ["10", 50, 5], [1, 2, Infinity], [-180, -90, 1]] });
  assert.equal(made.lists, "full");
  assert.deepEqual(made.lights, [[10, 50, 20000], [-180, -90, 1]]);
  assert.deepEqual(cleanLights(null), { lists: "none", lights: [] });
  assert.deepEqual(cleanLights({ lists: "other", lights: "no" }), { lists: "none", lights: [] });
  assert.equal(cleanLights({ lists: "fake", lights: Array.from({ length: 50 }, () => [1, 1, 1]) }, 10).lights.length, 10);
});

test("the time drawn: now, or the weather card's chosen time while a forecast map is on and a later step is chosen", () => {
  const now = at("2026-12-06T16:20:31Z");
  assert.deepEqual(shadingTime(now, { forecastOn: false, ahead: 12, valid: 1_800_000_000 }), { ms: now, follows: "now" });
  assert.deepEqual(shadingTime(now, { forecastOn: true, ahead: 0, valid: 1_800_000_000 }), { ms: now, follows: "now" });
  assert.deepEqual(shadingTime(now, { forecastOn: true, ahead: 12, valid: null }), { ms: now, follows: "now" });
  assert.deepEqual(shadingTime(now, { forecastOn: true, ahead: 12, valid: 1_800_000_000 }),
    { ms: 1_800_000_000_000, follows: "weather" });
  assert.equal(minuteOf(now), Math.floor(now / 60_000));
  assert.equal(minuteOf(now + 28_000), minuteOf(now));
  assert.equal(minuteOf(now + 30_000), minuteOf(now) + 1);
});

test("the night by look: darker and a little stronger on the dark looks, the deep blue itself on the light ones", () => {
  assert.ok(nightLook("ops").opacity >= nightLook("terrain").opacity);
  assert.ok(nightLook("ops").brightness < nightLook("terrain").brightness);
  // The Satellite look's photos are dark: drawn as on Operations.
  assert.deepEqual(nightLook("satellite"), nightLook("ops"));
  // A look of an older version is drawn as with no look at all.
  for (const old of ["dark", "light", "neon"]) assert.deepEqual(nightLook(old), nightLook("none"), old);
  for (const look of ["ops", "satellite", "terrain", "seabed", "none", undefined, "other"]) {
    const { opacity, brightness } = nightLook(look);
    assert.ok(opacity >= 0.35 && opacity <= 0.6, String(look));
    assert.ok(brightness > 0 && brightness <= 1, String(look));
  }
  assert.deepEqual(nightLook("other"), nightLook("none"));
});

test("the switch's tooltip: what it does; while on, the time drawn; plainly why there are no lights", () => {
  const ms = at("2026-12-06T16:20:00Z");
  assert.equal(dayNightTip({ on: false, ms: 0, follows: "now", lights: "on" }), DAYNIGHT_TIP);
  assert.equal(dayNightTip({ on: true, ms, follows: "now", lights: "on" }, "UTC"),
    "Day and night: shade the side of the world where it is night, with city lights. Shown for Sun 16:20, now.");
  assert.equal(dayNightTip({ on: true, ms: at("2026-12-07T03:00:00Z"), follows: "weather", lights: "loading" }, "Europe/Helsinki"),
    "Day and night: shade the side of the world where it is night, with city lights. Shown for Mon 05:00, the weather map's time.");
  assert.match(dayNightTip({ on: true, ms, follows: "now", lights: "none" }, "UTC"),
    / No city lights: they come from the free place lists \(Settings, Data\)\.$/);
  // The engine not answering is not the same as no place lists: said differently, and tried again.
  const failed = dayNightTip({ on: true, ms, follows: "now", lights: "failed" }, "UTC");
  assert.match(failed, / City lights could not be read just now; trying again\.$/);
  assert.doesNotMatch(failed, /place lists/);
});
