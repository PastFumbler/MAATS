// The Moon in front of or behind the earth, its fades, and the close-up
// (docs/ARCHITECTURE.md, "The Moon" and "Looking at the Moon"). Pure
// functions: tested without a browser in moonlogic.test.ts.
//
// Everything is in the sky frame of skylogic.ts (earth radii; the earth's
// centre at the origin, x towards right ascension 0, z towards the pole).
// The camera sits `k` earth radii out on the line through the middle of the
// window (skyView), the Moon's middle 2.5 earth radii out in its true
// direction, 0.1 earth radius across. A point of the window is a ray from the
// camera: whichever sphere it meets first, the Moon's or the earth's, is what
// shows there (pointedAt), exactly as the Moon's own canvas draws it.

import { MOON_DISTANCE_RADII, MOON_SIZE_RADII, unitOf } from "./skylogic";
import type { SkyPlace, SkyView } from "./skylogic";

export type Vec = [number, number, number];
/** A 3 x 3 matrix, column by column (as WebGL's uniformMatrix3fv takes it): [x0, x1, x2, y0, y1, y2, z0, z1, z2]. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

const DEGREES = Math.PI / 180;
export const MOON_RADIUS = MOON_SIZE_RADII;
export const MOON_DISTANCE = MOON_DISTANCE_RADII;

const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec): Vec => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));

/** The view's axes as vectors: to the middle of the window (from the earth's centre), right, up. */
export function viewAxes(view: SkyView): { c: Vec; r: Vec; u: Vec } {
  return { c: [view.cx, view.cy, view.cz], r: [view.rx, view.ry, view.rz], u: [view.ux, view.uy, view.uz] };
}

/** The Moon's middle in the sky frame (earth radii): 2.5 out in its true direction. */
export function moonCentre(place: SkyPlace): Vec {
  return scale(unitOf(place.ra, place.dec), MOON_DISTANCE);
}

/** The camera's place in the sky frame. */
export function cameraAt(view: SkyView): Vec {
  return [view.cx * view.k, view.cy * view.k, view.cz * view.k];
}

/** The ray from the camera through a point of the window (CSS pixels from its top left): origin and unit direction. */
export function rayAt(view: SkyView, x: number, y: number): { origin: Vec; dir: Vec } {
  const dx = x - view.width / 2, dy = y - view.height / 2;
  const dir = norm([
    -view.cx * view.focal + view.rx * dx - view.ux * dy,
    -view.cy * view.focal + view.ry * dx - view.uy * dy,
    -view.cz * view.focal + view.rz * dx - view.uz * dy,
  ]);
  return { origin: cameraAt(view), dir };
}

/** How far along a ray (unit direction) it first meets a sphere in front of its origin, or Infinity. */
export function hitSphere(origin: Vec, dir: Vec, centre: Vec, radius: number): number {
  const oc = sub(origin, centre);
  const b = dot(dir, oc);
  const h = b * b - dot(oc, oc) + radius * radius;
  if (h < 0) return Infinity;
  const t = -b - Math.sqrt(h);
  return t > 0 ? t : Infinity;
}

/** What shows at a point of the window. */
export type Pointed = "moon" | "earth" | "space";

/**
 * What the ray through a point of the window (CSS pixels) meets first: the
 * Moon, the earth, or nothing (space). With `moonCounts` false the Moon is
 * looked through (a faded Moon cannot be pointed at: the pointer goes to what
 * lies behind it).
 */
export function pointedAt(view: SkyView, centre: Vec, x: number, y: number, moonCounts = true): Pointed {
  const { origin, dir } = rayAt(view, x, y);
  const earth = hitSphere(origin, dir, [0, 0, 0], 1);
  if (moonCounts && hitSphere(origin, dir, centre, MOON_RADIUS) < earth) return "moon";
  return earth < Infinity ? "earth" : "space";
}

/** The Moon as the camera sees it. */
export interface MoonSeen {
  /** The camera is within the Moon's radius of its middle (nothing is drawn), or the Moon is behind the camera. */
  inside: boolean;
  /** From the camera to the Moon's middle (earth radii), and how far in front of the camera it is (along its view). */
  distance: number; depth: number;
  /** Its middle in the window and its true radius there (CSS pixels); 0 when inside. */
  x: number; y: number; r: number;
  /** Nearer the camera than the earth along the line to its middle (or, off the ball, nearer than the earth's edge). */
  inFront: boolean;
}

/**
 * Where the Moon is seen, how big, and whether it is in front of the earth.
 * Its radius is the true one of a sphere seen at that distance (focal x
 * tan(asin(radius / distance))). In front: when the line from the camera to
 * its middle meets the earth, the Moon is nearer than that; else it is nearer
 * than the earth's edge (the distance from the camera to it, sqrt(k^2 - 1)).
 */
export function moonSeen(view: SkyView, centre: Vec): MoonSeen {
  const camera = cameraAt(view);
  const v = sub(centre, camera);
  const distance = Math.hypot(v[0], v[1], v[2]);
  const depth = -dot(v, [view.cx, view.cy, view.cz]);
  if (distance <= MOON_RADIUS || depth <= MOON_RADIUS) {
    return { inside: true, distance, depth, x: view.width / 2, y: view.height / 2, r: 0, inFront: true };
  }
  const r = view.focal * Math.tan(Math.asin(MOON_RADIUS / distance));
  const x = view.width / 2 + view.focal * dot(v, [view.rx, view.ry, view.rz]) / depth;
  const y = view.height / 2 - view.focal * dot(v, [view.ux, view.uy, view.uz]) / depth;
  const earth = hitSphere(camera, scale(v, 1 / distance), [0, 0, 0], 1);
  const inFront = earth === Infinity ? distance < Math.sqrt(view.k * view.k - 1) : distance < earth;
  return { inside: false, distance, depth, x, y, r, inFront };
}

/** Whether any of the Moon (to 1.3 of its radius) is in the window. */
export function moonInWindow(view: SkyView, seen: MoonSeen): boolean {
  if (seen.inside) return false;
  const out = seen.r * 1.3 + 4;
  return seen.x > -out && seen.y > -out && seen.x < view.width + out && seen.y < view.height + out;
}

/** The area two circles share (radii a and b, middles d apart). */
export function circleOverlap(a: number, b: number, d: number): number {
  if (a <= 0 || b <= 0 || d >= a + b) return 0;
  if (d <= Math.abs(a - b)) return Math.PI * Math.min(a, b) ** 2;
  const a2 = a * a, b2 = b * b;
  const alpha = Math.acos(Math.max(-1, Math.min(1, (d * d + a2 - b2) / (2 * d * a))));
  const beta = Math.acos(Math.max(-1, Math.min(1, (d * d + b2 - a2) / (2 * d * b))));
  return a2 * alpha + b2 * beta - 0.5 * Math.sqrt(Math.max(0, (-d + a + b) * (d + a - b) * (d - a + b) * (d + a + b)));
}

export function smoothstep(from: number, to: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** The near fade: gone before the camera reaches the Moon (from 0.30 to 0.15 earth radii from its middle). */
export const NEAR_FADE_FROM = 0.3;
export const NEAR_FADE_TO = 0.15;
/** The circle in the middle of the view the Moon must not hide: its radius, as a share of the map's short side. */
export const FOCUS_SHARE = 0.3;
/** While the globe moves, a Moon in front fades to this where all of it lies over the earth's disc. */
export const MOVING_LEAST = 0.25;
/** Full strength comes back this long after the globe rests. */
export const REST_MS = 600;
/** Below this the Moon cannot be pointed at or clicked. */
export const POINTABLE_FROM = 0.5;

/** The share of the Moon's disc that lies over the earth's disc in the window (0 to 1). */
export function overEarthShare(view: SkyView, seen: MoonSeen): number {
  if (seen.inside || seen.r <= 0) return 0;
  const apart = Math.hypot(seen.x - view.width / 2, seen.y - view.height / 2);
  return circleOverlap(seen.r, view.disc, apart) / (Math.PI * seen.r * seen.r);
}

/** How strongly the Moon is drawn (0 to 1), and the three rules behind it. */
export interface MoonFade { opacity: number; near: number; block: number; moving: number; }

/**
 * The Moon's strength for a view (docs/ARCHITECTURE.md, "The Moon", "It fades"): the least of
 * - the near fade, smoothstep(0.15 -> 0.30 earth radii) of the camera's distance to its middle;
 * - 1 - block, where block = the larger of smoothstep(0.08 -> 0.4) of the share of the centre circle (radius 0.3 x
 *   the short side) that it covers and smoothstep(0.3 -> 0.6) of its radius / the short side, counted only when it is
 *   in front of the earth or that size share is over 0.3;
 * - while the globe moves (`moving`), 1 - 0.75 x the share of its disc over the earth's disc, for a Moon in front.
 */
export function moonOpacity(view: SkyView, seen: MoonSeen, moving: boolean): MoonFade {
  if (seen.inside) return { opacity: 0, near: 0, block: 1, moving: 1 };
  const near = smoothstep(NEAR_FADE_TO, NEAR_FADE_FROM, seen.distance);
  const short = Math.min(view.width, view.height);
  const focus = FOCUS_SHARE * short;
  const covered = circleOverlap(seen.r, focus, Math.hypot(seen.x - view.width / 2, seen.y - view.height / 2))
    / (Math.PI * focus * focus);
  const big = seen.r / short;
  const blocking = Math.max(smoothstep(0.08, 0.4, covered), smoothstep(0.3, 0.6, big));
  const block = seen.inFront || big > 0.3 ? blocking : 0;
  const movingCap = moving && seen.inFront ? 1 - (1 - MOVING_LEAST) * overEarthShare(view, seen) : 1;
  return { opacity: Math.max(0, Math.min(near, 1 - block, movingCap)), near, block, moving: movingCap };
}

/** How quickly the shown strength follows its target: milliseconds, fading out and coming back. */
export const EASE_OUT_MS = 150;
export const EASE_IN_MS = 300;

/**
 * The shown strength one step on towards its target: eased
 * (1 - e^(-dt / tau)), quicker going down than up; at once when less motion
 * is asked for, and snapped once it is within 0.004.
 */
export function easeOpacity(shown: number, target: number, ms: number, reducedMotion: boolean): number {
  if (reducedMotion) return target;
  const tau = target < shown ? EASE_OUT_MS : EASE_IN_MS;
  const next = shown + (target - shown) * (1 - Math.exp(-Math.max(0, ms) / tau));
  return Math.abs(target - next) < 0.004 ? target : next;
}

// ------------------------------------------------------------- the close-up

/** The gap between the camera and the Moon's middle in the close-up (earth radii): least, most, and on opening. */
export const GAP_LEAST = 0.2;
export const GAP_MOST = 1.5;
/** On opening, the Moon is this share of the window's height across. */
export const OPEN_SHARE = 0.5;

export function clampGap(gap: number): number {
  return Math.min(GAP_MOST, Math.max(GAP_LEAST, gap));
}

/** MapLibre's focal length for a map `height` pixels high with that vertical field of view (degrees). */
export function focalOf(height: number, fovDegrees: number): number {
  return 0.5 / Math.tan(fovDegrees * DEGREES / 2) * height;
}

/**
 * The map's zoom that puts the camera `gap` earth radii beyond the Moon's
 * middle, on the line from the earth through it, with the map's middle on the
 * point under the Moon at latitude `lat` (MapLibre's ball: radius = 512 x
 * 2^zoom / 2 pi / cos(latitude) pixels, the camera focal + radius pixels
 * from the earth's centre).
 */
export function zoomForMoonGap(gap: number, lat: number, height: number, fovDegrees: number, tileSize = 512): number {
  const focal = focalOf(height, fovDegrees);
  const k = MOON_DISTANCE + gap;
  const radius = focal / (k - 1);
  return Math.log2(radius * 2 * Math.PI * Math.cos(Math.min(Math.abs(lat), 85.051129) * DEGREES) / tileSize);
}

/** The gap (earth radii) the camera is at for a map's zoom (zoomForMoonGap the other way round). */
export function gapForZoom(zoom: number, lat: number, height: number, fovDegrees: number, tileSize = 512): number {
  const focal = focalOf(height, fovDegrees);
  const radius = tileSize * 2 ** zoom / (2 * Math.PI * Math.cos(Math.min(Math.abs(lat), 85.051129) * DEGREES));
  return 1 + focal / radius - MOON_DISTANCE;
}

/** The gap (earth radii) that makes the Moon `share` of the window's height across. */
export function gapForMoonShare(share: number, height: number, fovDegrees: number): number {
  const focal = focalOf(height, fovDegrees);
  return MOON_RADIUS / Math.sin(Math.atan(share * height / 2 / focal));
}

/** The Moon's share of the window's height at a gap (the other way round). */
export function moonShareAtGap(gap: number, height: number, fovDegrees: number): number {
  const focal = focalOf(height, fovDegrees);
  return 2 * focal * Math.tan(Math.asin(Math.min(1, MOON_RADIUS / gap))) / height;
}

/** The earth's obliquity (degrees): the Moon's own north is near the ecliptic's. */
export const OBLIQUITY = 23.4393;

/**
 * The Moon's own axes in the sky frame, tidally locked (libration left out):
 * x from its middle towards the earth (the middle of the side we see), z
 * towards the ecliptic's north made square to x, y = z x x, which is east
 * (to the right as seen from the earth, with north up). Column by column.
 */
export function moonAxes(centre: Vec, obliquity = OBLIQUITY): Mat3 {
  const x = norm(scale(centre, -1));
  const pole: Vec = [0, -Math.sin(obliquity * DEGREES), Math.cos(obliquity * DEGREES)];
  const z = norm(sub(pole, scale(x, dot(pole, x))));
  const y = cross(z, x);
  return [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]];
}

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** a x b (column by column). */
export function mul(a: Mat3, b: Mat3): Mat3 {
  const out = [0, 0, 0, 0, 0, 0, 0, 0, 0] as Mat3;
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      out[3 * col + row] = a[row]! * b[3 * col]! + a[3 + row]! * b[3 * col + 1]! + a[6 + row]! * b[3 * col + 2]!;
    }
  }
  return out;
}

export function transpose(a: Mat3): Mat3 {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}

/** a x v. */
export function apply(a: Mat3, v: Vec): Vec {
  return [
    a[0] * v[0] + a[3] * v[1] + a[6] * v[2],
    a[1] * v[0] + a[4] * v[1] + a[7] * v[2],
    a[2] * v[0] + a[5] * v[1] + a[8] * v[2],
  ];
}

/** A turn by `angle` radians round a unit axis (right-handed). */
export function rotation(axis: Vec, angle: number): Mat3 {
  const [x, y, z] = norm(axis);
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [
    t * x * x + c, t * x * y + s * z, t * x * z - s * y,
    t * x * y - s * z, t * y * y + c, t * y * z + s * x,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c,
  ];
}

/**
 * The user's turn of the Moon after a drag of (dx, dy) CSS pixels on a Moon
 * of `radius` pixels: the surface under the pointer follows it (a drag of
 * one radius turns it one radian), round the window's up axis for dx and its
 * right axis for dy. `turn` is kept in the Moon's own frame, so the turn stays
 * with the Moon while it moves along its way, and the light stays the Sun's.
 */
export function dragTurn(turn: Mat3, axes: Mat3, view: SkyView, dx: number, dy: number, radius: number): Mat3 {
  if (!(radius > 0)) return turn;
  const { r, u } = viewAxes(view);
  const sky = mul(rotation(u, dx / radius), rotation(r, dy / radius));
  return orthonormal(mul(mul(transpose(axes), mul(sky, axes)), turn));
}

/** The arrow keys' step (degrees): the Moon turns as a drag of that much of a radius would turn it. */
export const KEY_TURN_DEGREES = 15;

/** The turn after an arrow key: right and down are +1, left and up -1. */
export function keyTurn(turn: Mat3, axes: Mat3, view: SkyView, right: number, down: number): Mat3 {
  const step = KEY_TURN_DEGREES * DEGREES;
  return dragTurn(turn, axes, view, right * step, down * step, 1);
}

/** The turn that brings the side we see from Earth round to the camera in the close-up: half a turn round north. */
export const NEAR_SIDE_TURN: Mat3 = rotation([0, 0, 1], Math.PI);

/** The axes the Moon is drawn with: its own, turned by the user's turn. */
export function bodyAxes(axes: Mat3, turn: Mat3): Mat3 {
  return mul(axes, turn);
}

/**
 * The longitude on the Moon (degrees, east positive, 0 the middle of the side
 * we see from Earth) of the point that faces a direction of the sky frame.
 */
export function moonLongitudeFacing(body: Mat3, direction: Vec): number {
  const local = apply(transpose(body), norm(direction));
  return Math.atan2(local[1], local[0]) / DEGREES;
}

/** Whether the side we see from Earth faces the camera (the point facing it is within 90 degrees of its middle). */
export function nearSideFaces(body: Mat3, centre: Vec, camera: Vec): boolean {
  return Math.abs(moonLongitudeFacing(body, sub(camera, centre))) < 90;
}

/** A matrix made a true turn again (sums pile up small errors over many drags): Gram-Schmidt on its columns. */
export function orthonormal(a: Mat3): Mat3 {
  const x = norm([a[0], a[1], a[2]]);
  let y: Vec = [a[3], a[4], a[5]];
  y = norm(sub(y, scale(x, dot(x, y))));
  const z = cross(x, y);
  return [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]];
}

/** A turn as a unit quaternion [w, x, y, z]. */
function quaternionOf(m: Mat3): [number, number, number, number] {
  const [m00, m10, m20, m01, m11, m21, m02, m12, m22] = m;
  const trace = m00 + m11 + m22;
  let q: [number, number, number, number];
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1);
    q = [s / 4, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [(m21 - m12) / s, s / 4, (m01 + m10) / s, (m02 + m20) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m02 - m20) / s, (m01 + m10) / s, s / 4, (m12 + m21) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, s / 4];
  }
  return q;
}

function matrixOf([w, x, y, z]: [number, number, number, number]): Mat3 {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y),
    2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x),
    2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y),
  ];
}

/** The turn a share `t` (0 to 1) of the way from one turn to another, the short way (spherical). */
export function blendTurn(from: Mat3, to: Mat3, t: number): Mat3 {
  const a = quaternionOf(from);
  let b = quaternionOf(to);
  let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (cos < 0) {
    b = [-b[0], -b[1], -b[2], -b[3]];
    cos = -cos;
  }
  let wa: number, wb: number;
  if (cos > 0.9995) {
    wa = 1 - t;
    wb = t;
  } else {
    const angle = Math.acos(cos);
    wa = Math.sin((1 - t) * angle) / Math.sin(angle);
    wb = Math.sin(t * angle) / Math.sin(angle);
  }
  const q: [number, number, number, number] = [
    wa * a[0] + wb * b[0], wa * a[1] + wb * b[1], wa * a[2] + wb * b[2], wa * a[3] + wb * b[3],
  ];
  const length = Math.hypot(...q);
  return orthonormal(matrixOf([q[0] / length, q[1] / length, q[2] / length, q[3] / length]));
}

/** How far apart two turns are (degrees). */
export function turnAngle(a: Mat3, b: Mat3): number {
  const m = mul(transpose(a), b);
  return Math.acos(Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2))) / DEGREES;
}

/** A press and a release this close (CSS pixels) are a click; farther, a drag. */
export const CLICK_MOST_PIXELS = 4;

export function isClick(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) < CLICK_MOST_PIXELS;
}

/**
 * Slow PCs (docs/ARCHITECTURE.md, "Looking at the Moon"): the median of the
 * close-up's first frames over this (the wind's and Spin's rule).
 */
export const SLOW_FRAMES = 60;
export const SLOW_MEDIAN_MS = 34;

/** True once SLOW_FRAMES gaps between frames are in and their median is over SLOW_MEDIAN_MS. */
export function framesTooSlow(gaps: readonly number[]): boolean {
  if (gaps.length < SLOW_FRAMES) return false;
  const sorted = gaps.slice(0, SLOW_FRAMES).sort((a, b) => a - b);
  return sorted[Math.floor(SLOW_FRAMES / 2)]! > SLOW_MEDIAN_MS;
}

/** Which picture of the Moon to draw: the 4K one once the close-up opens or the Moon is drawn big, if the PC can. */
export function wantsSharpMap(inspecting: boolean, radius: number, maxTexture: number, slow: boolean): boolean {
  return !slow && maxTexture >= 4096 && (inspecting || radius > 200);
}

/** The words over the close-up: which side faces the camera. */
export function closeUpWords(nearSide: boolean): string {
  return nearSide ? "The Moon (the side we see from Earth)" : "The Moon (far side, which never faces Earth)";
}
