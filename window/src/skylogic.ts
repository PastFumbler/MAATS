// The globe's sky (docs/ARCHITECTURE.md, "Sky and spin"): the turning of the
// earth under the stars (sidereal time), where the Moon and the Sun are, the
// point under each, and where a star, the Moon or the Sun lands in the window
// for the view the map draws. Pure functions: tested without a browser in
// skylogic.test.ts.
//
// - Sidereal time is the IAU 1982 formula (Meeus, "Astronomical Algorithms",
//   eq. 12.4), from the time in UTC.
// - The Moon follows the Astronomical Almanac's low-precision formulas
//   (section D): good to about 0.3 degree (checked against JPL Horizons),
//   far finer than the Moon is drawn.
// - The Sun is the point under it of Day and night (sunlogic.ts, NOAA's
//   solar calculator) turned into the sky: 0.01 degree from Meeus's example
//   25.a.
// - The stars' places (J2000) are brought to the equinox of the date once
//   (precession, Meeus eq. 21.2/21.4), so that they sit right against
//   sidereal time (left as they are, they would be 0.36 degree out by 2026).
//
// Everything is worked out in the "sky frame": the earth's centre, x towards
// right ascension 0 on the equator, z towards the north pole of the date. A
// place on the earth at longitude L stands under right ascension L + sidereal
// time, so the view the map draws is turned into the sky by adding sidereal
// time to its centre's longitude; the stars then turn with the earth by
// themselves (no work per star when the earth turns).

import { GLOBE_FLAT_FROM_ZOOM, MAX_VALID_LATITUDE } from "./globelogic";
import { positionWords } from "./searchlogic";
import { subsolar } from "./sunlogic";

const DEGREES = Math.PI / 180;
const DAY_MS = 86_400_000;
/** 1 January 2000, 12:00 UTC (J2000), in milliseconds since 1970. */
const J2000_MS = Date.UTC(2000, 0, 1, 12);
/** The earth's equatorial radius, km (the Almanac's figure, which its Moon's parallax goes with). */
export const EARTH_RADIUS_KM = 6378.14;

const mod360 = (value: number): number => ((value % 360) + 360) % 360;

/** A longitude brought into -180 (included) to 180 (left out). */
export function wrap180(lon: number): number {
  const turned = mod360(lon + 180) - 180;
  return turned === 180 ? -180 : turned;
}

/** Days since J2000 (UTC; the 69 seconds of TT - UT move the Moon by 0.01 degree and are left out). */
export function daysSinceJ2000(ms: number): number {
  return (ms - J2000_MS) / DAY_MS;
}

/** Greenwich mean sidereal time at a moment, in degrees 0 to 360 (IAU 1982; Meeus eq. 12.4). */
export function gmst(ms: number): number {
  const days = daysSinceJ2000(ms);
  const t = days / 36525;
  return mod360(280.46061837 + 360.98564736629 * days + 0.000387933 * t * t - t * t * t / 38_710_000);
}

/** Where a body stands in the sky: right ascension and declination (degrees, equinox of the date). */
export interface SkyPlace { ra: number; dec: number; }

/** The Moon at a moment: its place in the sky and its distance from the earth's centre (km). */
export interface MoonPlace extends SkyPlace { km: number; }

const sin = (degrees: number): number => Math.sin(degrees * DEGREES);
const cos = (degrees: number): number => Math.cos(degrees * DEGREES);

/** The Moon at a moment (milliseconds since 1970, UTC): the Astronomical Almanac's low-precision formulas. */
export function moonAt(ms: number): MoonPlace {
  const t = daysSinceJ2000(ms) / 36525;
  const lambda = 218.32 + 481267.881 * t
    + 6.29 * sin(135.0 + 477198.87 * t) - 1.27 * sin(259.3 - 413335.36 * t)
    + 0.66 * sin(235.7 + 890534.22 * t) + 0.21 * sin(269.9 + 954397.74 * t)
    - 0.19 * sin(357.5 + 35999.05 * t) - 0.11 * sin(186.5 + 966404.03 * t);
  const beta = 5.13 * sin(93.3 + 483202.02 * t) + 0.28 * sin(228.2 + 960400.89 * t)
    - 0.28 * sin(318.3 + 6003.15 * t) - 0.17 * sin(217.6 - 407332.21 * t);
  const parallax = 0.9508 + 0.0518 * cos(135.0 + 477198.87 * t) + 0.0095 * cos(259.3 - 413335.36 * t)
    + 0.0078 * cos(235.7 + 890534.22 * t) + 0.0028 * cos(269.9 + 954397.74 * t);
  const epsilon = 23.439291 - 0.0130042 * t;
  const ra = Math.atan2(sin(lambda) * cos(epsilon) - Math.tan(beta * DEGREES) * sin(epsilon), cos(lambda)) / DEGREES;
  const dec = Math.asin(sin(beta) * cos(epsilon) + cos(beta) * sin(epsilon) * sin(lambda)) / DEGREES;
  return { ra: mod360(ra), dec, km: EARTH_RADIUS_KM / sin(parallax) };
}

/** The point on the earth under a body (longitude east positive, -180 to 180; latitude its declination). */
export function pointUnder(place: SkyPlace, siderealDegrees: number): { lon: number; lat: number } {
  return { lon: wrap180(place.ra - siderealDegrees), lat: place.dec };
}

/** The Sun at a moment: its place in the sky and its distance from the earth's centre (km). */
export interface SunPlace extends SkyPlace { km: number; }

/** One astronomical unit, km: the Sun's mean distance from the earth. */
export const AU_KM = 149_597_871;

/**
 * The Sun at a moment (milliseconds since 1970, UTC): the point under it
 * (sunlogic.ts) turned into the sky, right ascension = its longitude +
 * sidereal time (apparent place, equinox of the date), and its distance.
 */
export function sunAt(ms: number): SunPlace {
  const under = subsolar(ms);
  return { ra: mod360(under.lon + gmst(ms)), dec: under.lat, km: under.au * AU_KM };
}

/** The point on the earth where the Moon stands straight overhead at a moment. */
export function subLunar(ms: number): { lon: number; lat: number; km: number } {
  const moon = moonAt(ms);
  return { ...pointUnder(moon, gmst(ms)), km: moon.km };
}

// ------------------------------------------------------------- the stars

/**
 * A J2000 place brought to the equinox of a moment: the rigorous precession
 * of Meeus eq. 21.2 and 21.4 (proper motion left out: a few arc seconds).
 */
export function precess(ra: number, dec: number, ms: number): SkyPlace {
  const t = daysSinceJ2000(ms) / 36525;
  const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t * t * t) / 3600;
  const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t * t * t) / 3600;
  const theta = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t * t * t) / 3600;
  const a = cos(dec) * sin(ra + zeta);
  const b = cos(theta) * cos(dec) * cos(ra + zeta) - sin(theta) * sin(dec);
  const c = sin(theta) * cos(dec) * cos(ra + zeta) + cos(theta) * sin(dec);
  return { ra: mod360(Math.atan2(a, b) / DEGREES + z), dec: Math.asin(Math.max(-1, Math.min(1, c))) / DEGREES };
}

/** The unit vector of a place in the sky frame (or of a place on the earth, in the earth's own frame). */
export function unitOf(ra: number, dec: number): [number, number, number] {
  return [cos(dec) * cos(ra), cos(dec) * sin(ra), sin(dec)];
}

/**
 * How a star is drawn, by its magnitude: the brightest are bigger and
 * stronger. Each group is drawn with one colour (and the two brightest as
 * small discs, the rest as squares), so the whole sky takes a handful of
 * canvas calls.
 */
export interface StarGroup { brightest: number; faintest: number; size: number; alpha: number; round: boolean; }
export const STAR_GROUPS: readonly StarGroup[] = [
  { brightest: -Infinity, faintest: 0.5, size: 2.8, alpha: 1, round: true },
  { brightest: 0.5, faintest: 1.5, size: 2.2, alpha: 0.95, round: true },
  { brightest: 1.5, faintest: 2.5, size: 1.8, alpha: 0.85, round: false },
  { brightest: 2.5, faintest: 3.5, size: 1.4, alpha: 0.7, round: false },
  { brightest: 3.5, faintest: 4.2, size: 1.15, alpha: 0.55, round: false },
  { brightest: 4.2, faintest: Infinity, size: 1, alpha: 0.4, round: false },
];

/** Which group a magnitude belongs to (its index in STAR_GROUPS). */
export function starGroupOf(magnitude: number): number {
  const at = STAR_GROUPS.findIndex((group) => magnitude <= group.faintest);
  return at < 0 ? STAR_GROUPS.length - 1 : at;
}

/** The stars made ready for drawing: unit vectors of the date (x, y, z each) and where each group starts and ends. */
export interface StarField {
  xyz: Float32Array;
  /** `ends[g]` is one past the last star of group g; stars are in groups' order (brightest first). */
  ends: Int32Array;
  count: number;
}

/**
 * The catalogue (three numbers a star: J2000 right ascension and declination
 * in degrees, magnitude; brightest first) as unit vectors of the date: worked
 * out once, then drawn every frame without anything new being made.
 */
export function starField(stars: readonly number[], ms: number): StarField {
  const count = Math.floor(stars.length / 3);
  const xyz = new Float32Array(count * 3);
  const ends = new Int32Array(STAR_GROUPS.length);
  // The catalogue is brightest first, but sorting by group here keeps the promise for any list.
  const order = [...Array(count).keys()].sort((a, b) => stars[3 * a + 2]! - stars[3 * b + 2]!);
  order.forEach((star, at) => {
    const place = precess(stars[3 * star]!, stars[3 * star + 1]!, ms);
    const [x, y, z] = unitOf(place.ra, place.dec);
    xyz[3 * at] = x;
    xyz[3 * at + 1] = y;
    xyz[3 * at + 2] = z;
    ends[starGroupOf(stars[3 * star + 2]!)] = at + 1;
  });
  // A group with no star ends where the one before it ended.
  for (let g = 1; g < ends.length; g++) ends[g] = Math.max(ends[g]!, ends[g - 1]!);
  return { xyz, ends, count };
}

// ------------------------------------------------------------- the view

/**
 * The view the map draws, in the sky frame: the camera's axes (unit vectors:
 * `c` from the earth's centre to the point in the middle of the window, `r`
 * to the right of the window, `u` up it), the focal length and size of the
 * window in CSS pixels, how far the camera is from the earth's centre in
 * earth radii (`k`), and the radius of the ball's disc on the screen.
 */
export interface SkyView {
  cx: number; cy: number; cz: number;
  rx: number; ry: number; rz: number;
  ux: number; uy: number; uz: number;
  focal: number; width: number; height: number;
  k: number;
  /** The ball's radius at the middle of the window (pixels) and the radius of its disc on the screen (pixels). */
  radius: number; disc: number;
}

/**
 * The view MapLibre draws, never tilted (map.ts sets maxPitch 0): the camera
 * looks straight at the earth's centre through the point in the middle of the
 * window. The ball's radius and the camera's distance are those of
 * `horizonOf` (globelogic.ts): radius = 512 x 2^zoom / 2 pi / cos(latitude),
 * the camera (0.5 / tan(fov / 2)) x height pixels above the middle, which is
 * also the focal length. `sidereal` (degrees) turns the earth under the sky;
 * the bearing turns the window round its middle (as MapLibre's: the direction
 * that is up, clockwise from north). Null on the flat map or with no window.
 */
export function skyView(lon: number, lat: number, zoom: number, bearing: number, width: number, height: number,
  fovDegrees: number, sidereal: number, tileSize = 512): SkyView | null {
  if (!(zoom < GLOBE_FLAT_FROM_ZOOM) || !(width > 0) || !(height > 0) || !(fovDegrees > 0)) return null;
  const radius = tileSize * 2 ** zoom / (2 * Math.PI) / cos(Math.min(Math.abs(lat), MAX_VALID_LATITUDE));
  const focal = 0.5 / Math.tan(fovDegrees * DEGREES / 2) * height;
  const k = (radius + focal) / radius;
  const ra = lon + sidereal;
  const [cx, cy, cz] = unitOf(ra, lat);
  // East and north at the middle of the window.
  const ex = -sin(ra), ey = cos(ra), ez = 0;
  const nx = -sin(lat) * cos(ra), ny = -sin(lat) * sin(ra), nz = cos(lat);
  const b = bearing * DEGREES, cb = Math.cos(b), sb = Math.sin(b);
  return {
    cx, cy, cz,
    rx: ex * cb - nx * sb, ry: ey * cb - ny * sb, rz: ez * cb - nz * sb,
    ux: nx * cb + ex * sb, uy: ny * cb + ey * sb, uz: nz * cb + ez * sb,
    focal, width, height, k, radius,
    disc: focal / Math.sqrt(k * k - 1),
  };
}

/** Whether any sky shows round the ball: its disc does not cover the whole window. */
export function skyShows(view: SkyView): boolean {
  return view.disc < Math.hypot(view.width / 2, view.height / 2);
}

/**
 * Where a direction at infinity (a star; a unit vector of the sky frame)
 * lands in the window (CSS pixels from its top left), or null when it is
 * behind the camera. (Whether the ball hides it is the map's business: the
 * sky is drawn under the map.)
 */
export function projectStar(view: SkyView, x: number, y: number, z: number): { x: number; y: number } | null {
  const depth = -(x * view.cx + y * view.cy + z * view.cz);
  if (depth <= 1e-6) return null;
  const scale = view.focal / depth;
  return {
    x: view.width / 2 + scale * (x * view.rx + y * view.ry + z * view.rz),
    y: view.height / 2 - scale * (x * view.ux + y * view.uy + z * view.uz),
  };
}

// ------------------------------------------------------- the Moon and the Sun

/**
 * The Moon is drawn in its true direction from the earth's centre, but much
 * nearer than it is (60 earth radii would put it off the screen whenever it
 * is not straight behind the earth), and a little bigger for that distance
 * than true, so that it reads as a sphere at world zoom.
 */
export const MOON_DISTANCE_RADII = 2.5;
export const MOON_SIZE_RADII = 0.1;

/** The Moon's mean distance from the earth's centre and its true radius, km. */
export const MOON_MEAN_KM = 384_400;
export const MOON_RADIUS_KM = 1_737.4;
/** The Sun's true radius, km. */
export const SUN_RADIUS_KM = 696_000;

/**
 * The Sun is drawn at the Moon's scale: its mean distance (1 au) brought in
 * by the same share as the Moon's (2.5 of its 60.27 earth radii: about 973
 * earth radii), and its radius grown by the same share as the Moon's (0.1
 * earth radius for its true 0.27: about 40 earth radii). So, seen from the
 * earth's centre, the two look about the same size, as they truly do.
 */
export const SUN_DISTANCE_RADII = MOON_DISTANCE_RADII * (AU_KM / MOON_MEAN_KM);
export const SUN_SIZE_RADII = MOON_SIZE_RADII * (SUN_RADIUS_KM / MOON_RADIUS_KM);
/** The Sun's soft glow reaches this many of its radii from its middle. */
export const SUN_GLOW_RADII = 3;

/** The Moon or the Sun as drawn: its middle and radius in the window (CSS pixels), and whether it can be pointed at. */
export interface BodyDrawn {
  x: number; y: number; r: number;
  /**
   * Whether its middle lies outside the ball's disc: only then can the Moon
   * be pointed at (the Sun can wherever any of it shows, `pointedBody`).
   */
  clear: boolean;
  /** The ball's disc in the window: its middle and radius (CSS pixels); the body is never pointed at inside it. */
  ballX: number; ballY: number; disc: number;
}

/** The Moon as drawn, and how it is lit. */
export interface MoonDrawn extends BodyDrawn {
  /**
   * The Sun's direction as seen on the screen from the Moon's middle (radians,
   * clockwise from the right, as the canvas turns), and the cosine of the
   * angle Sun - Moon - camera: 1 when the camera sees it full, -1 new.
   */
  sunAngle: number; lit: number;
}

/**
 * A sphere `size` earth radii across in the direction of `place`, `distance`
 * earth radii from the earth's centre, seen from the camera: where it lands
 * in the window and how big, and the line from the camera to it (earth
 * radii). Null when it is behind the camera, or when nothing of it (to
 * `reach` of its radii from its middle) is in the window.
 */
function bodyAt(view: SkyView, place: SkyPlace, distance: number, size: number, reach: number):
  { drawn: BodyDrawn; vx: number; vy: number; vz: number } | null {
  const [px, py, pz] = unitOf(place.ra, place.dec);
  // From the camera to the body, in earth radii.
  const vx = distance * px - view.k * view.cx;
  const vy = distance * py - view.k * view.cy;
  const vz = distance * pz - view.k * view.cz;
  const depth = -(vx * view.cx + vy * view.cy + vz * view.cz);
  if (depth <= size) return null;
  const scale = view.focal / depth;
  const x = view.width / 2 + scale * (vx * view.rx + vy * view.ry + vz * view.rz);
  const y = view.height / 2 - scale * (vx * view.ux + vy * view.uy + vz * view.uz);
  const r = Math.max(3, scale * size);
  const out = r * reach;
  if (x < -out || y < -out || x > view.width + out || y > view.height + out) return null;
  const ballX = view.width / 2, ballY = view.height / 2;
  const clear = Math.hypot(x - ballX, y - ballY) > view.disc;
  return { drawn: { x, y, r, clear, ballX, ballY, disc: view.disc }, vx, vy, vz };
}

/**
 * The Moon in the window for a view, or null when it is behind the camera
 * or outside the window. `moon` and `sun` are places in the sky (`sunAt`).
 */
export function moonDrawn(view: SkyView, moon: SkyPlace, sun: SkyPlace): MoonDrawn | null {
  const seen = bodyAt(view, moon, MOON_DISTANCE_RADII, MOON_SIZE_RADII, 1);
  if (!seen) return null;
  const { drawn, vx, vy, vz } = seen;
  const [sx, sy, sz] = unitOf(sun.ra, sun.dec);
  const length = Math.hypot(vx, vy, vz);
  const lit = -(sx * vx + sy * vy + sz * vz) / length;
  const right = sx * view.rx + sy * view.ry + sz * view.rz;
  const up = sx * view.ux + sy * view.uy + sz * view.uz;
  return { ...drawn, sunAngle: Math.atan2(-up, right), lit: Math.max(-1, Math.min(1, lit)) };
}

/**
 * The Sun in the window for a view (at the Moon's scale), or null when it is
 * behind the camera or neither it nor its glow is in the window. It is beside
 * the ball only when the view looks at the night side near its middle: the
 * Sun is then behind the earth, just off its edge.
 */
export function sunDrawn(view: SkyView, sun: SkyPlace): BodyDrawn | null {
  return bodyAt(view, sun, SUN_DISTANCE_RADII, SUN_SIZE_RADII, SUN_GLOW_RADII)?.drawn ?? null;
}

/**
 * Whether a point of the window (CSS pixels) is on a body's disc as drawn
 * (or within `slack` of it) and off the ball's disc: on the ball's disc the
 * pointer is over the earth (and what is tracked there), even where the
 * body's disc reaches behind its edge.
 */
function onShowingPart(drawn: BodyDrawn, x: number, y: number, slack: number): boolean {
  return Math.hypot(x - drawn.x, y - drawn.y) <= drawn.r + slack
    && Math.hypot(x - drawn.ballX, y - drawn.ballY) > drawn.disc;
}

/**
 * Whether a point of the window (CSS pixels) is on the Moon or the Sun as
 * drawn, with the body's middle clear of the ball and the point off the
 * ball's disc (see `onShowingPart`).
 */
export function onBody(drawn: BodyDrawn | null, x: number, y: number, slack = 3): boolean {
  return drawn !== null && drawn.clear && onShowingPart(drawn, x, y, slack);
}

/**
 * Which card a point of the window (CSS pixels) shows: the Moon's, the
 * Sun's or none. The Sun is pointed at wherever any of it shows beside the
 * ball, its middle clear or not (it is often half hidden at the ball's edge,
 * a crescent up to about 50 pixels wide showing); never on its glow.
 *
 * `ray`: what the ray through the point meets first (moonlogic.ts
 * `pointedAt`), when the Moon is drawn in true depth on its own canvas
 * (moon.ts): the Moon wherever it is the front-most thing and can be pointed
 * at, in front of the earth too; the Sun only where the ray reaches space.
 *
 * Without it (no WebGL2: the flat Moon drawn behind the earth) the Moon
 * comes first, as it is drawn in front of the Sun, pointed at only when its
 * middle is clear of the ball (`onBody`); the part of it that shows beside
 * the ball still hides the Sun: there no card is shown.
 */
export function pointedBody(moon: BodyDrawn | null, sun: BodyDrawn | null, x: number, y: number, slack = 3,
  ray?: "moon" | "earth" | "space"): "moon" | "sun" | null {
  if (ray !== undefined) {
    if (ray === "moon") return "moon";
    return ray === "space" && sun !== null && onShowingPart(sun, x, y, slack) ? "sun" : null;
  }
  if (onBody(moon, x, y, slack)) return "moon";
  if (moon !== null && Math.hypot(x - moon.x, y - moon.y) <= moon.r) return null;
  return sun !== null && onShowingPart(sun, x, y, slack) ? "sun" : null;
}

/** The Moon's card: where it is overhead, written as the search box writes a position ("45.80 N, 6.20 W"). */
export function moonWords(lat: number, lon: number): string {
  return `The Moon is overhead at ${positionWords(lat, lon)}`;
}

/** The card's last line. */
export const MOON_FOOT = "Drawn much nearer than it is, so that it fits on the screen";

/** The card's extra line where a click opens the Moon's close-up ("Looking at the Moon"). */
export const MOON_CLOSER = "Click to look closer";

/** The Sun's card: where it is overhead, as the Moon's. */
export function sunWords(lat: number, lon: number): string {
  return `The Sun is overhead at ${positionWords(lat, lon)}`;
}

/** The Sun's card's last line. */
export const SUN_FOOT = "Drawn much nearer than it is, at the Moon's scale";

/** The Sun's true distance in words, to 0.1 million km ("147.5 million km"). */
export function sunDistanceWords(km: number): string {
  return `${(km / 1e6).toFixed(1)} million km`;
}
