// Tests of the globe's sky (docs/ARCHITECTURE.md, "Sky and spin"): sidereal
// time against Meeus's worked examples, the Moon against JPL Horizons and
// Meeus, the point under the Moon, the Sun against Meeus, precession against
// Meeus, the bright star list, and where a star, the Moon or the Sun lands in
// the window. Every time is made up or taken from a published example;
// nothing is fetched.
// Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import { horizonOf } from "./globelogic";
import { HYG_STARS } from "./hygstars";
import {
  AU_KM, gmst, MOON_CLOSER, MOON_DISTANCE_RADII, MOON_FOOT, MOON_MEAN_KM, MOON_RADIUS_KM, MOON_SIZE_RADII, moonAt, moonDrawn,
  moonWords, onBody, pointedBody, pointUnder, precess, projectStar, skyShows, skyView, STAR_GROUPS, starField, starGroupOf,
  subLunar, SUN_DISTANCE_RADII, SUN_FOOT, SUN_GLOW_RADII, SUN_RADIUS_KM, SUN_SIZE_RADII, sunAt, sunDistanceWords,
  sunDrawn, sunWords, unitOf, wrap180,
} from "./skylogic";
import type { BodyDrawn, MoonDrawn } from "./skylogic";

const at = (iso: string): number => Date.parse(iso);
const DEGREES = Math.PI / 180;
const near = (actual: number, expected: number, within: number, what: string): void => {
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);
};
/** The angle between two places in the sky, in degrees. */
function apart(ra1: number, dec1: number, ra2: number, dec2: number): number {
  const [x1, y1, z1] = unitOf(ra1, dec1);
  const [x2, y2, z2] = unitOf(ra2, dec2);
  return Math.acos(Math.min(1, x1 * x2 + y1 * y2 + z1 * z2)) / DEGREES;
}

// ------------------------------------------------------------ sidereal time

test("sidereal time: Meeus's examples 12.a and 12.b, and J2000", () => {
  // Example 12.a: 1987 April 10, 0h UT: 13h 10m 46.3668s = 197.693195 degrees.
  near(gmst(at("1987-04-10T00:00:00Z")), 197.693195, 1e-4, "12.a");
  // Example 12.b: 1987 April 10, 19:21:00 UT: 128.7378734 degrees.
  near(gmst(at("1987-04-10T19:21:00Z")), 128.7378734, 1e-4, "12.b");
  near(gmst(at("2000-01-01T12:00:00Z")), 280.46061837, 1e-6, "J2000");
});

test("sidereal time runs 360.9856 degrees a day: one turn of the sky every 23 h 56 m 4 s", () => {
  const start = at("2026-12-08T00:00:00Z");
  near(wrap180(gmst(start + 86_400_000) - gmst(start)), 0.98564736629, 1e-6, "a day");
  near(wrap180(gmst(start + 86_164_091) - gmst(start)), 0, 1e-3, "a sidereal day");
  near(wrap180(gmst(start + 3_600_000) - gmst(start)), 15.0411, 1e-3, "an hour");
});

// ------------------------------------------------------------------ the Moon

test("the Moon against JPL Horizons (apparent, geocentric) within 0.4 degree", () => {
  const horizons: [string, number, number][] = [
    ["2000-01-01T12:00:00Z", 222.4522, -10.9007],
    ["2026-12-08T00:00:00Z", 241.5121, -25.8781],
    ["2026-03-20T12:00:00Z", 16.1054, 10.5039],
    ["2025-07-04T06:30:00Z", 205.3456, -13.8214],
    // Meeus's example 47.a, as Horizons gives it at 0h UT on 1992 April 12.
    ["1992-04-12T00:00:00Z", 134.6972, 13.7651],
  ];
  for (const [when, ra, dec] of horizons) {
    const moon = moonAt(at(when));
    const off = apart(moon.ra, moon.dec, ra, dec);
    assert.ok(off < 0.4, `${when}: the Moon is drawn ${off.toFixed(3)} degree from where Horizons has it`);
  }
});

test("the Moon's distance: Meeus's example 47.a, 368,409.7 km", () => {
  // 1992 April 12, 0h TD (59 seconds after 0h UT).
  near(moonAt(at("1992-04-12T00:00:00Z") - 59_000).km, 368_409.7, 1000, "distance");
  // Always between perigee and apogee.
  for (let day = 0; day < 60; day++) {
    const km = moonAt(at("2026-12-01T00:00:00Z") + day * 86_400_000).km;
    assert.ok(km > 355_000 && km < 407_500, `${km} km on day ${day}`);
  }
});

test("the point under the Moon: 8 December 2026, 00:00 UTC, near 25.9 S, 164.8 E (worked out from Horizons)", () => {
  const point = subLunar(at("2026-12-08T00:00:00Z"));
  near(point.lat, -25.88, 0.4, "latitude");
  near(point.lon, 164.75, 0.4, "longitude");
  // The same convention as the point under the sun: right ascension less sidereal time, east positive.
  assert.deepEqual(pointUnder({ ra: 10, dec: 5 }, 30), { lon: -20, lat: 5 });
  assert.deepEqual(pointUnder({ ra: 350, dec: -5 }, 10), { lon: -20, lat: -5 });
  assert.equal(pointUnder({ ra: 200, dec: 0 }, 0).lon, -160);
});

test("the Moon's card says where it is overhead, as the search box writes a position", () => {
  assert.equal(moonWords(-25.8512, 164.6801), "The Moon is overhead at 25.85 S, 164.68 E");
  assert.equal(moonWords(3.1, -0.25), "The Moon is overhead at 3.10 N, 0.25 W");
  assert.match(MOON_FOOT, /nearer than it is/);
});

// ----------------------------------------------------------------- the stars

test("precession: Meeus's example 21.b (theta Persei to 2028 November 13.19) within 0.0001 degree", () => {
  const when = (2_462_088.69 - 2_440_587.5) * 86_400_000;
  const place = precess(41.054063, 49.227750, when);
  near(place.ra, 41.547214, 1e-4, "right ascension");
  near(place.dec, 49.348483, 1e-4, "declination");
  // At J2000 nothing moves.
  const same = precess(101.287, -16.716, at("2000-01-01T12:00:00Z"));
  near(same.ra, 101.287, 1e-9, "J2000 ra");
  near(same.dec, -16.716, 1e-9, "J2000 dec");
  // By the end of 2026 a star at right ascension 0 on the equator has moved 3.075 s of time a year: 0.345 degree.
  near(precess(0, 0, at("2026-12-08T00:00:00Z")).ra, 0.345, 0.003, "27 years");
});

test("the bright star list: 1,446 stars to magnitude 4.9, brightest first, every one in the sky", () => {
  assert.equal(HYG_STARS.length % 3, 0);
  const count = HYG_STARS.length / 3;
  assert.equal(count, 1446);
  // Sirius first.
  assert.deepEqual(HYG_STARS.slice(0, 3), [101.287, -16.716, -1.44]);
  let last = -Infinity;
  for (let star = 0; star < count; star++) {
    const [ra, dec, mag] = HYG_STARS.slice(3 * star, 3 * star + 3) as [number, number, number];
    assert.ok(ra >= 0 && ra < 360 && dec >= -90 && dec <= 90, `star ${star}: ${ra} ${dec}`);
    assert.ok(mag >= last && mag <= 4.9, `star ${star}: magnitude ${mag}`);
    last = mag;
  }
});

test("the star field: unit vectors of the date in groups by brightness, worked out once", () => {
  const field = starField(HYG_STARS, at("2026-12-08T00:00:00Z"));
  assert.equal(field.count, 1446);
  assert.equal(field.ends[field.ends.length - 1], 1446);
  for (let g = 1; g < field.ends.length; g++) assert.ok(field.ends[g]! >= field.ends[g - 1]!);
  for (let star = 0; star < field.count; star++) {
    const length = Math.hypot(field.xyz[3 * star]!, field.xyz[3 * star + 1]!, field.xyz[3 * star + 2]!);
    near(length, 1, 1e-5, `star ${star}`);
  }
  // The brightest group holds the ten brightest (Sirius to Betelgeuse, magnitude 0.5 and brighter).
  assert.equal(field.ends[0], 10);
  assert.equal(starGroupOf(-1.44), 0);
  assert.equal(starGroupOf(4.9), STAR_GROUPS.length - 1);
  // The list need not come sorted.
  const shuffled = starField([10, 0, 4, 20, 0, -1, 30, 0, 2], 0);
  assert.equal(shuffled.ends[0], 1);
  near(Math.atan2(shuffled.xyz[1]!, shuffled.xyz[0]!) / DEGREES, 20, 0.5, "the brightest first");
});

// ------------------------------------------------------------------ the view

const W = 1366, H = 768, FOV = 36.87;

test("a star straight behind the earth lands in the middle of the window, whatever the bearing and the time", () => {
  for (const [lon, lat, bearing, sidereal] of [[10, 25, 0, 76.77], [-120, -40, 30, 200], [179, 60, -100, 5]] as const) {
    const view = skyView(lon, lat, 1.6, bearing, W, H, FOV, sidereal)!;
    const [x, y, z] = unitOf(lon + 180 + sidereal, -lat);
    const seen = projectStar(view, x, y, z)!;
    near(seen.x, W / 2, 1e-6, "x");
    near(seen.y, H / 2, 1e-6, "y");
    // The star straight overhead of the middle is behind the camera: not drawn.
    const [ox, oy, oz] = unitOf(lon + sidereal, lat);
    assert.equal(projectStar(view, ox, oy, oz), null);
  }
});

test("the bearing turns the sky as MapLibre turns the map: east is to the right at 0, up at 90", () => {
  // The view centred on 0, 0 at sidereal time 0: the middle looks along x, east is y, north is z.
  // A star just east of the point straight behind the earth.
  const nudged = (bearing: number): { x: number; y: number } => {
    const length = Math.hypot(1, 0.05);
    return projectStar(skyView(0, 0, 1.6, bearing, W, H, FOV, 0)!, -1 / length, 0.05 / length, 0)!;
  };
  const flat = nudged(0);
  assert.ok(flat.x > W / 2 + 10 && Math.abs(flat.y - H / 2) < 1e-6, `bearing 0: ${JSON.stringify(flat)}`);
  const turned = nudged(90);
  assert.ok(turned.y < H / 2 - 10 && Math.abs(turned.x - W / 2) < 1e-6, `bearing 90: ${JSON.stringify(turned)}`);
  // A map point nudged east on MapLibre's map moves the same way: right at bearing 0, up at bearing 90
  // (MapLibre's bearing is the direction that is up, clockwise from north).
  const view = skyView(0, 0, 1.6, 90, W, H, FOV, 0)!;
  near(view.ux, 0, 1e-9, "up is east (x)");
  near(view.uy, 1, 1e-9, "up is east (y)");
});

test("the stars turn with the earth: a later sidereal time is the same as the map turned west by as much", () => {
  // A star in sight beyond the ball (the view looks towards right ascension 320 at both times).
  const [x, y, z] = unitOf(300, -5);
  const one = projectStar(skyView(40, 10, 1.6, 15, W, H, FOV, 100)!, x, y, z)!;
  const two = projectStar(skyView(30, 10, 1.6, 15, W, H, FOV, 110)!, x, y, z)!;
  near(one.x, two.x, 1e-6, "x");
  near(one.y, two.y, 1e-6, "y");
});

test("the ball's disc on the screen matches the near-side rule's horizon", () => {
  for (const [zoom, lat] of [[1.6, 25], [1, 0], [3, 60], [4.5, -10]] as const) {
    const view = skyView(10, lat, zoom, 0, W, H, FOV, 0)!;
    const near1 = horizonOf("globe", 10, lat, zoom, H, FOV);
    near(1 / view.k, near1.cos, 1e-9, `the horizon's cosine at zoom ${zoom}`);
    // The limb point: at the horizon's angle from the middle, towards the right of the window.
    const theta = Math.acos(1 / view.k);
    const depth = view.k - Math.cos(theta);
    near(view.disc, view.focal * Math.sin(theta) / depth, 1e-6, `the disc at zoom ${zoom}`);
  }
  // At world zoom space shows round the ball; close in the ball fills the window.
  assert.equal(skyShows(skyView(10, 25, 1.6, 0, W, H, FOV, 0)!), true);
  assert.equal(skyShows(skyView(10, 25, 6, 0, W, H, FOV, 0)!), false);
  // The flat map has no sky.
  assert.equal(skyView(10, 25, 12, 0, W, H, FOV, 0), null);
  assert.equal(skyView(10, 25, 1.6, 0, 0, H, FOV, 0), null);
});

test("the Moon is drawn in its direction from the earth's centre, nearer than it is: beside the ball, or hidden behind it", () => {
  // The view centred on 0, 0 at sidereal time 0: the middle of the window looks at right ascension 0.
  const view = skyView(0, 0, 1.6, 0, W, H, FOV, 0)!;
  // A Moon in the direction of right ascension 90 (east of the view): to the right of the ball, on its row.
  const east = moonDrawn(view, { ra: 90, dec: 0 }, { ra: 0, dec: 0 })!;
  assert.ok(east.x > W / 2 + view.disc && east.x < W, `east: ${JSON.stringify(east)}`);
  near(east.y, H / 2, 1e-6, "on the middle row");
  assert.equal(east.clear, true);
  assert.ok(east.r > 10 && east.r < 40, `its radius ${east.r}`);
  // The Sun behind the camera: the camera sees it more than half lit (the angle Sun - Moon - camera worked out by hand).
  near(east.lit, Math.cos(Math.atan2(MOON_DISTANCE_RADII, view.k)), 1e-6, "more than half lit");
  // A Moon to the north is above the ball.
  const north = moonDrawn(view, { ra: 0, dec: 90 }, { ra: 0, dec: 0 });
  assert.ok(north === null || north.y < H / 2 - view.disc, `north: ${JSON.stringify(north)}`);
  // Straight behind the earth: in the middle, hidden by the ball, not to be pointed at.
  const behind = moonDrawn(view, { ra: 180, dec: 0 }, { ra: 0, dec: 0 })!;
  near(behind.x, W / 2, 1e-6, "behind, x");
  assert.equal(behind.clear, false);
  assert.equal(onBody(behind, W / 2, H / 2), false);
  // Full when the Sun is behind the camera and the Moon behind the earth.
  near(behind.lit, 1, 1e-6, "full");
  // Pointing at it: within its radius (and a little), not beside it.
  assert.equal(onBody(east, east.x + east.r * 0.5, east.y), true);
  assert.equal(onBody(east, east.x + east.r + 10, east.y), false);
  assert.equal(onBody(null, 0, 0), false);
  // On the ball's edge (its middle just outside the disc, part of it behind the earth): only the part beside the ball
  // is the Moon's; the pointer over the earth's edge is over the earth.
  const edge: MoonDrawn = { ...east, x: W / 2 + view.disc + east.r / 2, y: H / 2 };
  assert.equal(onBody(edge, edge.x + east.r * 0.4, edge.y), true);
  assert.equal(onBody(edge, W / 2 + view.disc - 2, edge.y), false);
  // Zoomed in close, the camera is nearer the earth than the Moon is drawn: a Moon behind the camera is not drawn.
  const close = skyView(0, 0, 4, 0, W, H, FOV, 0)!;
  assert.equal(moonDrawn(close, { ra: 0, dec: 0 }, { ra: 0, dec: 0 }), null);
});

// ------------------------------------------------------------------- the Sun

test("the Sun: Meeus's example 25.a (1992 October 13.0 TD), apparent place within 0.05 degree, distance", () => {
  // 0h TD is 59 seconds before 0h UT in 1992.
  const sun = sunAt(at("1992-10-13T00:00:00Z") - 59_000);
  const off = apart(sun.ra, sun.dec, 198.38083, -7.78507);
  assert.ok(off < 0.05, `the Sun is ${off.toFixed(4)} degree from Meeus's place`);
  near(sun.ra, 198.38083, 0.05, "right ascension");
  near(sun.dec, -7.78507, 0.05, "declination");
  // R = 0.99760775 au.
  near(sun.km, 0.99760775 * AU_KM, 0.0002 * AU_KM, "distance");
  // Nearest early in January, farthest early in July.
  assert.ok(sunAt(at("2027-01-03T00:00:00Z")).km < 147_200_000);
  assert.ok(sunAt(at("2026-07-06T00:00:00Z")).km > 152_000_000);
  // The point under it is the point under the sun of Day and night: 8 December 2026, 00:00 UTC, near 22.7 S, 178 E.
  const under = pointUnder(sunAt(at("2026-12-08T00:00:00Z")), gmst(at("2026-12-08T00:00:00Z")));
  near(under.lat, -22.7, 0.1, "latitude");
  near(under.lon, 177.9, 0.2, "longitude");
});

test("the Sun is drawn at the Moon's scale: about 973 earth radii out, about 40 across", () => {
  near(SUN_DISTANCE_RADII, MOON_DISTANCE_RADII * (149_597_871 / 384_400), 1e-9, "distance by its formula");
  near(SUN_SIZE_RADII, MOON_SIZE_RADII * (696_000 / 1_737.4), 1e-9, "size by its formula");
  near(SUN_DISTANCE_RADII, 973, 0.5, "distance");
  near(SUN_SIZE_RADII, 40.06, 0.01, "size");
  // The same shares as the Moon's: the Moon's mean distance is 60.27 earth radii, its radius 0.2724.
  near(MOON_MEAN_KM / 6378.14, 60.27, 0.01, "the Moon's mean distance");
  near(MOON_RADIUS_KM / 6378.14, 0.2724, 0.0001, "the Moon's radius");
  near(SUN_DISTANCE_RADII / (AU_KM / MOON_MEAN_KM), MOON_DISTANCE_RADII, 1e-9, "the same share of the distance");
  near(SUN_SIZE_RADII / (SUN_RADIUS_KM / MOON_RADIUS_KM), MOON_SIZE_RADII, 1e-9, "the same share of the size");
  // Seen from the earth's centre the two look about the same size (as they truly do: 0.27 and 0.26 degree of radius).
  const sunSeen = Math.atan(SUN_SIZE_RADII / SUN_DISTANCE_RADII);
  const moonSeen = Math.atan(MOON_SIZE_RADII / MOON_DISTANCE_RADII);
  assert.ok(Math.abs(sunSeen / moonSeen - 1) < 0.1, `the Sun ${sunSeen / DEGREES} degree, the Moon ${moonSeen / DEGREES}`);
  near(sunSeen / moonSeen, Math.atan(SUN_RADIUS_KM / AU_KM) / Math.atan(MOON_RADIUS_KM / MOON_MEAN_KM), 1e-4,
    "as the true sizes compare");
});

test("the Sun in the window: beside the ball when it is behind the earth, hidden by the ball, or not drawn", () => {
  // The view centred on 0, 0 at sidereal time 0 looks through the earth at right ascension 180.
  const view = skyView(0, 0, 1.6, 0, W, H, FOV, 0)!;
  // 20 degrees from straight behind the earth: beside the ball, on its row, in the window, clear of the disc.
  const beside = sunDrawn(view, { ra: 200, dec: 0 })!;
  assert.ok(beside, "no Sun 20 degrees from straight behind the earth");
  near(beside.y, H / 2, 1e-6, "on the middle row");
  const away = Math.abs(beside.x - W / 2);
  assert.ok(away > view.disc + beside.r && beside.x > 0 && beside.x < W, `beside: ${JSON.stringify(beside)}`);
  assert.equal(beside.clear, true);
  // Its radius on the screen: its size over its depth from the camera, a few tens of pixels at world zoom.
  assert.ok(beside.r > 30 && beside.r < 70, `its radius ${beside.r}`);
  assert.equal(onBody(beside, beside.x, beside.y), true);
  assert.equal(onBody(beside, beside.x, beside.y + beside.r + 10), false);
  // The same direction for the Moon lands on the same side of the ball.
  const moon = moonDrawn(view, { ra: 200, dec: 0 }, { ra: 0, dec: 0 })!;
  assert.equal(Math.sign(moon.x - W / 2), Math.sign(beside.x - W / 2));
  // Straight behind the earth: in the middle, on the ball's disc, not to be pointed at.
  const behind = sunDrawn(view, { ra: 180, dec: 0 })!;
  near(behind.x, W / 2, 1e-6, "behind, x");
  near(behind.y, H / 2, 1e-6, "behind, y");
  assert.equal(behind.clear, false);
  assert.equal(onBody(behind, W / 2, H / 2), false);
  // Just behind the ball's edge (its middle a pixel or two inside the disc, worked out by sunDrawn): not clear, so not
  // the Moon's rule's to point at, but the crescent showing beside the ball is the Sun's; its part on the disc is not.
  let edge: BodyDrawn | null = null;
  for (let ra = 180; ra < 200 && !edge; ra += 0.001) {
    const sun = sunDrawn(view, { ra, dec: 0 });
    if (sun && Math.abs(sun.x - W / 2) > view.disc - 2) edge = sun;
  }
  assert.ok(edge, "no Sun at the ball's edge");
  const inside = view.disc - Math.abs(edge.x - W / 2);
  assert.ok(inside > 0 && inside < 2, `its middle ${inside} pixels inside the disc`);
  assert.equal(edge.clear, false);
  const side = Math.sign(edge.x - W / 2);
  assert.equal(onBody(edge, edge.x + side * edge.r * 0.8, edge.y), false);
  assert.equal(pointedBody(null, edge, edge.x + side * edge.r * 0.8, edge.y), "sun");
  assert.equal(pointedBody(null, edge, edge.x - side * edge.r * 0.5, edge.y), null);
  // Behind the camera (the Sun over the middle of the view, in daylight) or a quarter turn away: not drawn.
  assert.equal(sunDrawn(view, { ra: 0, dec: 0 }), null);
  assert.equal(sunDrawn(view, { ra: 90, dec: 0 }), null);
  assert.equal(sunDrawn(view, { ra: 0, dec: 89 }), null);
  // In front of the camera but far off the window: not drawn.
  assert.equal(sunDrawn(view, { ra: 230, dec: 0 }), null);
  // Just off the window's edge its glow still reaches in, so it is drawn; farther off it is not.
  let glowOnly = 0;
  for (let ra = 180; ra < 240; ra += 0.05) {
    const sun = sunDrawn(view, { ra, dec: 0 });
    if (!sun) continue;
    const outside = Math.max(-sun.x, sun.x - W);
    assert.ok(outside < sun.r * SUN_GLOW_RADII + 1e-6, `drawn ${outside} pixels off the window`);
    if (outside > sun.r) glowOnly++;
  }
  assert.ok(glowOnly > 0, "never drawn for its glow alone");
});

test("which card the pointer shows: the Moon's where it is in front of the Sun, never through a Moon at the ball's edge", () => {
  // The ball's disc in the middle of a 1366 x 768 window, 200 pixels of radius; the Sun to its right, clear of it.
  const ball = { ballX: W / 2, ballY: H / 2, disc: 200 };
  const sun: BodyDrawn = { x: W / 2 + 250, y: H / 2, r: 50, clear: true, ...ball };
  // The Sun alone: its card on its disc (and a little round it), none on its glow, none on the ball.
  assert.equal(pointedBody(null, sun, sun.x, sun.y), "sun");
  assert.equal(pointedBody(null, sun, sun.x + sun.r + 2, sun.y), "sun");
  assert.equal(pointedBody(null, sun, sun.x + sun.r + 20, sun.y), null);
  assert.equal(pointedBody(null, sun, W / 2 + 195, sun.y), null);
  assert.equal(pointedBody(null, null, sun.x, sun.y), null);
  // A Moon clear of the ball in front of the Sun: the Moon's card on the Moon, the Sun's beside it.
  const moon: BodyDrawn = { x: sun.x + 10, y: sun.y - 10, r: 20, clear: true, ...ball };
  assert.equal(pointedBody(moon, sun, moon.x, moon.y), "moon");
  assert.equal(pointedBody(moon, sun, sun.x, sun.y + 30), "sun");
  // A Moon at the ball's edge, its middle just inside the disc, its rim showing over the Sun: that rim is the Moon's,
  // and it has no card (the Moon's rule), but it never gives the Sun's card either.
  const rim: BodyDrawn = { x: W / 2 + 195, y: H / 2, r: 20, clear: false, ...ball };
  const sunAtEdge: BodyDrawn = { ...sun, x: W / 2 + 230 };
  assert.equal(pointedBody(rim, sunAtEdge, W / 2 + 210, H / 2), null);
  assert.equal(pointedBody(null, sunAtEdge, W / 2 + 210, H / 2), "sun");
  // Beyond that rim, on the Sun: the Sun's.
  assert.equal(pointedBody(rim, sunAtEdge, W / 2 + 240, H / 2), "sun");
});

test("which card the pointer shows with the Moon drawn in true depth: the ray's verdict decides", () => {
  const ball = { ballX: W / 2, ballY: H / 2, disc: 200 };
  const sun: BodyDrawn = { x: W / 2 + 250, y: H / 2, r: 50, clear: true, ...ball };
  // The Moon front-most (in front of the earth too, its middle on the ball's disc): its card.
  const onBall: BodyDrawn = { x: W / 2, y: H / 2, r: 20, clear: false, ...ball };
  assert.equal(pointedBody(onBall, sun, W / 2, H / 2, 3, "moon"), "moon");
  // The ray reaches the earth (a faded Moon is looked through): no card.
  assert.equal(pointedBody(onBall, sun, W / 2, H / 2, 3, "earth"), null);
  // Space on the Sun: the Sun's; space off it: none.
  assert.equal(pointedBody(null, sun, sun.x, sun.y, 3, "space"), "sun");
  assert.equal(pointedBody(null, sun, sun.x + sun.r + 20, sun.y, 3, "space"), null);
  // The Moon over the Sun: the Moon's.
  assert.equal(pointedBody(null, sun, sun.x, sun.y, 3, "moon"), "moon");
  assert.equal(MOON_CLOSER, "Click to look closer");
});

test("the Sun beside the ball at world zoom looks bigger than the Moon: the camera is farther from the Moon than the earth's centre is", () => {
  const view = skyView(0, 0, 1.6, 0, W, H, FOV, 0)!;
  const sun = sunDrawn(view, { ra: 200, dec: 0 })!;
  // From the camera (about 5.3 earth radii out) the Sun is about SUN_SIZE_RADII / (SUN_DISTANCE_RADII + 5) across.
  near(sun.r, view.focal * SUN_SIZE_RADII / (SUN_DISTANCE_RADII * Math.cos(20 * DEGREES) + view.k), 0.5, "its radius");
  const moon = moonDrawn(view, { ra: 90, dec: 0 }, { ra: 0, dec: 0 })!;
  assert.ok(sun.r > moon.r, `the Sun ${sun.r}, the Moon ${moon.r}`);
});

test("the Sun's card says where it is overhead and how far it truly is", () => {
  assert.equal(sunWords(-22.7123, 177.9456), "The Sun is overhead at 22.71 S, 177.95 E");
  assert.equal(SUN_FOOT, "Drawn much nearer than it is, at the Moon's scale");
  assert.equal(sunDistanceWords(AU_KM), "149.6 million km");
  assert.equal(sunDistanceWords(147_098_291), "147.1 million km");
});
