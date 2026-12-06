// The plain rules of the moving wind lines (docs/ARCHITECTURE.md, "Weather
// maps", "Wind"): reading the engine's wind numbers, the wind at any place
// (bilinear, across the 180 degree line), moving the particles and their
// short trails, the still arrows that stand in for them, and the legend in
// the user's units. No browser and no deck.gl here: tested in windlogic.test.ts.

import type { Horizon } from "./globelogic";
import { ALL_SEEN, isNearSide } from "./globelogic";
import type { Settings } from "./protocol";

/** The engine's wind numbers: U (towards the east) and V (towards the north) in m/s, NaN where there are none. */
export interface WindField {
  width: number; height: number;
  /** Degrees between points; rows from 90 N, columns from 180 W. */
  step: number;
  /** When the forecast is for (Unix seconds), and its forecast hour. */
  valid: number; hour: number;
  u: Float32Array; v: Float32Array;
}

const HEADER_SIZE = 64;
const MAGIC = "MAATSWX1";

/**
 * The engine's answer to GET /api/wx/field/wind/<run>/<hour>: a 64-byte
 * header (MAATSWX1, the layer, width and height, the run and the valid time),
 * then one byte per point for U and then for V: 0 no data, else 128 + 2 x m/s.
 * Null for anything else.
 */
export function readWindField(buffer: ArrayBuffer): WindField | null {
  if (buffer.byteLength < HEADER_SIZE) return null;
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) return null;
  const layer = String.fromCharCode(...bytes.subarray(8, 24)).replace(/\0+$/, "");
  const width = view.getUint16(24, true), height = view.getUint16(26, true);
  if (layer !== "wind" || width < 2 || height < 2 || buffer.byteLength !== HEADER_SIZE + 2 * width * height) return null;
  const step = 360 / width;
  if (Math.abs(step * (height - 1) - 180) > 1e-6) return null;
  const valid = Number(view.getBigInt64(36, true));
  const hour = view.getUint16(44, true);
  const count = width * height;
  const u = new Float32Array(count), v = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const east = bytes[HEADER_SIZE + k]!, north = bytes[HEADER_SIZE + count + k]!;
    u[k] = east === 0 ? NaN : (east - 128) / 2;
    v[k] = north === 0 ? NaN : (north - 128) / 2;
  }
  return { width, height, step, valid, hour, u, v };
}

/** -180 to 180. */
export function wrapLongitude(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * The wind at a place, worked out from the four nearest points (bilinear;
 * the columns wrap across the 180 degree line, the rows stop at the poles).
 * Written to `out` as [u, v]; false where any of the four has no value.
 */
export function windAt(field: WindField, lon: number, lat: number, out: Float32Array | number[]): boolean {
  const { width, height, step, u, v } = field;
  const x = (wrapLongitude(lon) + 180) / step;
  const y = Math.min(Math.max((90 - lat) / step, 0), height - 1);
  const column = Math.floor(x), row = Math.min(Math.floor(y), height - 2);
  const fx = x - column, fy = y - row;
  const c0 = ((column % width) + width) % width, c1 = (c0 + 1) % width;
  const a = row * width + c0, b = row * width + c1, c = (row + 1) * width + c0, d = (row + 1) * width + c1;
  const east = (u[a]! * (1 - fx) + u[b]! * fx) * (1 - fy) + (u[c]! * (1 - fx) + u[d]! * fx) * fy;
  const north = (v[a]! * (1 - fx) + v[b]! * fx) * (1 - fy) + (v[c]! * (1 - fx) + v[d]! * fx) * fy;
  if (!Number.isFinite(east) || !Number.isFinite(north)) return false;
  out[0] = east;
  out[1] = north;
  return true;
}

// ------------------------------------------------------------- the particles

/** The places drawn per particle: its head and the trail behind it (TRAIL - 1 short lines). */
export const TRAIL = 7;
/** Moves a second (the animation's own pace, whatever the screen's). */
export const STEPS_PER_SECOND = 30;
/** How far a particle moves in one step, in pixels per m/s of wind: 10 m/s is about 40 pixels a second. */
export const PIXELS_PER_MS = 0.13;
/** A particle lives this many steps at most (a little less, at random), then starts again elsewhere. */
export const LIFE_STEPS = 90;
/** One particle per this many square pixels of map, between the two bounds. */
export const PIXELS_PER_PARTICLE = 400;
export const PARTICLES_LEAST = 800;
export const PARTICLES_MOST = 5000;
/** The top of the legend and of the lines' strength: 25 m/s (90 km/h). Stronger wind is drawn as this. */
export const WIND_TOP = 25;
const DEGREES = Math.PI / 180;

/** How many particles for a map of this size. */
export function particleCount(widthPixels: number, heightPixels: number): number {
  const wanted = Math.round(widthPixels * heightPixels / PIXELS_PER_PARTICLE);
  return Math.min(PARTICLES_MOST, Math.max(PARTICLES_LEAST, wanted));
}

/**
 * Where particles may be: the box of the view (west may be below -180 or
 * east above 180: the view runs across the 180 degree line, and the
 * particles keep running longitudes so that no trail jumps across the world),
 * and, on the globe, the side of the ball facing the viewer.
 */
export interface WindView {
  west: number; south: number; east: number; north: number;
  /** Degrees of longitude per pixel at this zoom (360 / world size in pixels). */
  degreesPerPixel: number;
  horizon: Horizon;
  /** The flat map (Web Mercator: particles spread evenly on screen) or the ball (evenly over its surface). */
  globe: boolean;
}

/** The view as the map gives it, made ready for the particles: latitudes kept inside the world. */
export function windView(west: number, south: number, east: number, north: number, zoom: number, tileSize: number,
  horizon: Horizon, globe: boolean): WindView {
  const span = east - west;
  const [w, e] = span >= 360 ? [-180, 180] : [west, east];
  return {
    west: w, east: e, south: Math.max(-85, south), north: Math.min(85, north),
    degreesPerPixel: 360 / (tileSize * 2 ** zoom), horizon, globe,
  };
}

/**
 * The whole turns of 360 degrees that bring a running longitude into the
 * view's own numbering (0 when it is already there, or when no turn does).
 * The map draws a place where its number says, so a particle numbered a
 * world away from the view (the map's centre went from 180 to -180, or the
 * ball and the flat map number the same view differently) is moved by them.
 */
export function viewTurns(view: WindView, lon: number): number {
  if (view.east - view.west >= 360 || (lon >= view.west && lon <= view.east)) return 0;
  const turns = lon < view.west ? 360 * Math.ceil((view.west - lon) / 360) : -360 * Math.ceil((lon - view.east) / 360);
  const x = lon + turns;
  return x >= view.west && x <= view.east ? turns : 0;
}

/** Whether a place (running longitude) is inside the view: in its box and, on the ball, on the near side. */
export function inWindView(view: WindView, lon: number, lat: number): boolean {
  if (lat < view.south || lat > view.north) return false;
  const span = view.east - view.west;
  let x = lon;
  if (span >= 360) x = wrapLongitude(lon);
  else if (x < view.west) x += 360 * Math.ceil((view.west - x) / 360);
  else if (x > view.east) x -= 360 * Math.ceil((x - view.east) / 360);
  if (x < view.west || x > view.east) return false;
  return isNearSide(view.horizon, lon, lat);
}

/** Mercator y of a latitude (for spreading particles evenly on the flat map's screen). */
function mercatorY(lat: number): number {
  return Math.log(Math.tan(Math.PI / 4 + lat * DEGREES / 2));
}

/** A random place in the view: [lon, lat], or null when ten tries found none (a view almost all behind the ball). */
export function randomPlace(view: WindView, random: () => number = Math.random): [number, number] | null {
  for (let tries = 0; tries < 10; tries++) {
    const lon = view.west + random() * (view.east - view.west);
    let lat: number;
    if (view.globe) {
      // Evenly over the surface of the ball.
      const low = Math.sin(view.south * DEGREES), high = Math.sin(view.north * DEGREES);
      lat = Math.asin(low + random() * (high - low)) / DEGREES;
    } else {
      // Evenly on the flat map's screen.
      const low = mercatorY(view.south), high = mercatorY(view.north);
      lat = (2 * Math.atan(Math.exp(low + random() * (high - low))) - Math.PI / 2) / DEGREES;
    }
    if (inWindView(view, lon, lat)) return [lon, lat];
  }
  return null;
}

/**
 * The particles: for each, its last TRAIL places (a ring shared by all, so
 * that a step moves nothing but the new heads), its age and its life.
 */
export class Particles {
  readonly count: number;
  /** [lon, lat] of each particle's TRAIL places: particle p, place k at 2 * (p * TRAIL + k). */
  readonly places: Float32Array;
  /** The wind speed at each particle's head (m/s), for the strength of its line. */
  readonly speed: Float32Array;
  /** Steps since it started (its trail is only as long as that), and steps it may live. */
  readonly age: Uint16Array;
  readonly life: Uint16Array;
  /** Where in each ring the head is (the same for every particle). */
  head = 0;
  private readonly wind = new Float32Array(2);

  constructor(count: number, private readonly random: () => number = Math.random) {
    this.count = count;
    this.places = new Float32Array(2 * count * TRAIL);
    this.speed = new Float32Array(count);
    this.age = new Uint16Array(count);
    this.life = new Uint16Array(count);
  }

  /** Every particle somewhere new in the view, with no trail yet (as the map comes to rest). */
  scatter(view: WindView): void {
    for (let p = 0; p < this.count; p++) this.respawn(p, view, true);
  }

  /** One particle starts again at a random place, with no trail (and, unless `fresh`, a full life). */
  respawn(p: number, view: WindView, fresh = false): void {
    const place = randomPlace(view, this.random);
    const lon = place ? place[0] : NaN, lat = place ? place[1] : NaN;
    const base = 2 * p * TRAIL;
    for (let k = 0; k < TRAIL; k++) {
      this.places[base + 2 * k] = lon;
      this.places[base + 2 * k + 1] = lat;
    }
    this.age[p] = 0;
    this.speed[p] = 0;
    // A fresh scatter staggers the lives, so that particles do not all start again together.
    this.life[p] = Math.round(LIFE_STEPS * (fresh ? 0.2 + 0.8 * this.random() : 0.6 + 0.4 * this.random()));
  }

  /**
   * One step: each head moves with the wind at it (bilinear), by
   * PIXELS_PER_MS pixels per m/s at this zoom; a particle that leaves the view
   * (or the near side of the ball), finds no wind, or has lived its life
   * starts again elsewhere.
   */
  step(field: WindField, view: WindView): void {
    const next = (this.head + 1) % TRAIL;
    const scale = PIXELS_PER_MS * view.degreesPerPixel;
    const wind = this.wind;
    for (let p = 0; p < this.count; p++) {
      const base = 2 * p * TRAIL;
      let lon = this.places[base + 2 * this.head]!;
      const lat = this.places[base + 2 * this.head + 1]!;
      // Numbered a world away from the view: the whole trail moves by those turns, so that it is drawn
      // where it is (the map draws -185 a world away from a view of 160 to 200), with no jump.
      const turns = Number.isFinite(lon) ? viewTurns(view, lon) : 0;
      if (turns !== 0) {
        for (let k = 0; k < TRAIL; k++) this.places[base + 2 * k] = this.places[base + 2 * k]! + turns;
        lon += turns;
      }
      if (!Number.isFinite(lon) || this.age[p]! >= this.life[p]! || !windAt(field, lon, lat, wind)) {
        this.respawn(p, view);
        continue;
      }
      const east = wind[0]!, north = wind[1]!;
      // On the flat map one pixel is the same number of degrees of longitude everywhere, and cos(lat)
      // times that of latitude; the ball is drawn the same way near the middle of the view.
      const across = Math.max(0.05, Math.cos(lat * DEGREES));
      const newLon = lon + east * scale;
      const newLat = lat + north * scale * across;
      this.places[base + 2 * next] = newLon;
      this.places[base + 2 * next + 1] = newLat;
      this.speed[p] = Math.hypot(east, north);
      this.age[p] = this.age[p]! + 1;
      if (!inWindView(view, newLon, newLat)) this.age[p] = this.life[p]!;      // drawn once more, then elsewhere
    }
    // Particles that started again this step have all their places at the new spot: their heads too.
    for (let p = 0; p < this.count; p++) {
      if (this.age[p] === 0) {
        const base = 2 * p * TRAIL;
        this.places[base + 2 * next] = this.places[base + 2 * this.head]!;
        this.places[base + 2 * next + 1] = this.places[base + 2 * this.head + 1]!;
      }
    }
    this.head = next;
  }
}

/** The strength of a line for a wind speed: 0.3 for calm to 1 from WIND_TOP. */
export function strength(speed: number): number {
  return 0.3 + 0.7 * Math.min(1, Math.max(0, speed / WIND_TOP));
}

/**
 * The short lines to draw, as deck.gl's binary columns: for each particle,
 * TRAIL - 1 lines from its head backwards, each fainter than the one before;
 * lines of a trail not drawn yet (a particle just started) are see-through.
 * `colour` is [r, g, b, opacity 0..255] at full strength. Returns how many
 * lines are drawn (not see-through).
 */
export function trailLines(particles: Particles, colour: readonly number[], from: Float32Array, to: Float32Array,
  colours: Uint8Array): number {
  const segments = TRAIL - 1;
  let drawn = 0;
  for (let p = 0; p < particles.count; p++) {
    const base = 2 * p * TRAIL;
    const age = particles.age[p]!;
    const alpha = colour[3]! * strength(particles.speed[p]!) * Math.min(1, age / 6);
    for (let k = 0; k < segments; k++) {
      const line = p * segments + k;
      const a = (particles.head - k + TRAIL) % TRAIL, b = (particles.head - k - 1 + TRAIL) % TRAIL;
      from[2 * line] = particles.places[base + 2 * a]!;
      from[2 * line + 1] = particles.places[base + 2 * a + 1]!;
      to[2 * line] = particles.places[base + 2 * b]!;
      to[2 * line + 1] = particles.places[base + 2 * b + 1]!;
      const shown = k < age && Number.isFinite(from[2 * line]!) ? alpha * (1 - k / segments) : 0;
      colours[4 * line] = colour[0]!;
      colours[4 * line + 1] = colour[1]!;
      colours[4 * line + 2] = colour[2]!;
      colours[4 * line + 3] = Math.round(shown);
      if (shown >= 1) drawn++;
    }
  }
  return drawn;
}

// ----------------------------------------------------------------- the arrows

/** Still arrows (reduced motion, or a screen too slow for the particles): one per this many pixels each way. */
export const ARROW_SPACING = 56;
export const ARROWS_MOST = 1500;
/** The arrows are worked out for the view and this share of it again on each side, and kept while the view
 *  stays inside: a map that follows a ship or plane (moved a little every frame) does not work them out again. */
export const ARROW_MARGIN = 0.25;

/** An arrow: its shaft and the two strokes of its head, as three lines [lon, lat, lon, lat]. */
export interface Arrow { lines: [number, number, number, number][]; speed: number; }

/**
 * The pixels between arrows for a box of this many pixels: ARROW_SPACING, or
 * more on a very large screen, so that the box holds about ARROWS_MOST at most.
 */
export function arrowSpacing(widthPixels: number, heightPixels: number): number {
  return Math.max(ARROW_SPACING, Math.ceil(Math.sqrt(Math.max(0, widthPixels * heightPixels) / ARROWS_MOST)));
}

/**
 * The view and `share` of it again on each side (latitudes kept inside the
 * world; longitudes never a whole turn, so that they keep running across the
 * 180 degree line), with the whole ball counted as seen: on the ball the
 * lines' FAR_SIDE leaves out what turns behind it.
 */
export function widenView(view: WindView, share: number): WindView {
  const span = view.east - view.west;
  const across = span >= 360 ? 0 : Math.max(0, Math.min(span * share, (359.9 - span) / 2));
  const rise = (view.north - view.south) * share;
  return {
    ...view, west: view.west - across, east: view.east + across,
    south: Math.max(-85, view.south - rise), north: Math.min(85, view.north + rise), horizon: ALL_SEEN,
  };
}

/** Whether `view` lies wholly inside `box` (both with running longitudes). */
export function viewHolds(box: WindView, view: WindView): boolean {
  return view.west >= box.west && view.east <= box.east && view.south >= box.south && view.north <= box.north;
}

/**
 * Arrows on a thinned grid over the view (`spacing` pixels apart, never more
 * than `most`), each pointing where the wind blows, longer and stronger the
 * stronger it is; none where there is no wind, none behind the ball. The grid
 * lies on the ground, not on the screen: its columns are whole multiples of
 * the step in longitude (a whole number of them round the world), its rows
 * whole multiples of it in Mercator latitude
 * (evenly spaced on the flat map's screen), so that two views of the same
 * zoom give the same arrows where they overlap.
 */
export function windArrows(field: WindField, view: WindView, spacing = ARROW_SPACING, most = ARROWS_MOST): Arrow[] {
  const arrows: Arrow[] = [];
  // A whole number of steps round the world, so that the grid is the same one turn on (across the 180 degree line).
  const step = 360 / Math.max(1, Math.round(360 / (spacing * view.degreesPerPixel)));
  const rowStep = step * DEGREES;                     // Mercator y (radians) between rows
  const wind = new Float32Array(2);
  const top = Math.floor(mercatorY(view.north) / rowStep), bottom = Math.ceil(mercatorY(view.south) / rowStep);
  const first = Math.ceil(view.west / step), last = Math.floor(view.east / step);
  let tried = 0;
  for (let row = top; row >= bottom; row--) {
    const lat = (2 * Math.atan(Math.exp(row * rowStep)) - Math.PI / 2) / DEGREES;
    const across = Math.cos(lat * DEGREES);
    for (let column = first; column <= last; column++) {
      const lon = column * step;
      // (`tried`: a box far larger than the screen, mostly without wind, is not combed point by point.)
      if (arrows.length >= most || ++tried > 20 * most) return arrows;
      if (!inWindView(view, lon, lat) || !windAt(field, lon, lat, wind)) continue;
      const east = wind[0]!, north = wind[1]!;
      const speed = Math.hypot(east, north);
      if (speed < 0.5) continue;
      // Length in pixels: 10 to 34, by speed; turned into degrees as the particles' moves are.
      const pixels = 10 + 24 * Math.min(1, speed / WIND_TOP);
      const dx = east / speed * pixels, dy = north / speed * pixels;
      const tail: [number, number] = [lon - dx / 2 * view.degreesPerPixel, lat - dy / 2 * view.degreesPerPixel * across];
      const tip: [number, number] = [lon + dx / 2 * view.degreesPerPixel, lat + dy / 2 * view.degreesPerPixel * across];
      const head = (turn: number): [number, number, number, number] => {
        const c = Math.cos(turn), s = Math.sin(turn);
        const bx = -(dx * c - dy * s) * 0.3, by = -(dx * s + dy * c) * 0.3;
        return [tip[0], tip[1], tip[0] + bx * view.degreesPerPixel, tip[1] + by * view.degreesPerPixel * across];
      };
      arrows.push({ lines: [[tail[0], tail[1], tip[0], tip[1]], head(0.5), head(-0.5)], speed });
    }
  }
  return arrows;
}

// ----------------------------------------------------------------- the legend

/** The wind's legend: the lines' strength from calm to WIND_TOP, with speeds in the user's units. */
export interface WindLegend { gradient: string; ticks: { share: number; words: string }[]; unit: string; }

const SPEED_TICKS: Record<Settings["units"], { unit: string; perMs: number; ticks: number[] }> = {
  metric: { unit: "km/h", perMs: 3.6, ticks: [0, 20, 40, 60, 80] },
  nautical: { unit: "kn", perMs: 3.6 / 1.852, ticks: [0, 10, 20, 30, 40] },
  imperial: { unit: "mph", perMs: 3.6 / 1.609344, ticks: [0, 10, 20, 30, 40, 50] },
};

/** km/h, knots or miles an hour, as the wind readout says them (Settings' units). */
export function windLegend(units: Settings["units"] | undefined): WindLegend {
  const chosen = SPEED_TICKS[units ?? "metric"] ?? SPEED_TICKS.metric;
  const top = WIND_TOP * chosen.perMs;
  return {
    // The card is dark: the lines' strength in its own light ink, faint for calm, full for strong wind.
    gradient: `linear-gradient(to right, rgba(235, 242, 250, ${strength(0).toFixed(2)}), rgba(235, 242, 250, 1))`,
    ticks: chosen.ticks.filter((tick) => tick <= top).map((tick) => ({ share: tick / top, words: String(tick) })),
    unit: chosen.unit,
  };
}
