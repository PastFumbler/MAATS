// Watched areas (docs/ARCHITECTURE.md, "Watched areas (part 1)"): the words, the checks of the engine's answers,
// and the maths of a shape drawn on the map (the 180 degree line, a loop that crosses itself, a label's spot), for
// ui/watchedareas.ts (the block in the News tab) and watchedmap.ts (the map layer and the drawing tool). No DOM here.
//
// The rules are the engine's own (engine/news/watched.py): the same checks, the same 180 degree maths, the same
// tests. Everything the engine sends is untrusted: an area's name is cleaned again here, a row goes through
// newslogic's cleanRow, and nothing that is not wanted is kept (never an address).

import { cleanRow } from "./newslogic";
import type { NewsRow } from "./protocol";

export const AREAS_MOST = 20;
export const NAME_MOST = 60;
export const POINTS_MOST = 200;
export const POINTS_LEAST = 4;
export const SPAN_LON_MOST = 150;
export const SPAN_LAT_MOST = 85;
export const DEGREES_LEAST = 0.01;
export const AREA_LEAST = 1e-4;
/** A box dragged less than this (pixels) either way is too small; a freehand loop under this box, too. */
export const BOX_PX_LEAST = 12;
export const FREE_PX_LEAST = 24;
export const FREE_POINTS_LEAST = 8;
/** A freehand point is taken when the pointer has moved at least this far (pixels); at most RAW_MOST of them. */
export const STEP_PX = 3;
export const RAW_MOST = 4000;
/** How far the simplified loop may stray from the stroke at first (pixels); it grows until POINTS_MOST is met. */
export const EPS_START_PX = 1.5;
/** Between two samples of the pointer, a jump of more than this (degrees of longitude) went over a pole. */
export const POLE_JUMP = 90;
/** The block's lists are read again at most this often while the news changes. */
export const REFRESH_MS = 5000;
/** While the engine says it is still looking (a pass under way), the block asks again this soon, at most this often. */
export const LOOKING_MS = 1500;
export const LOOKING_TRIES = 40;
export const ROWS_MOST = 100;
/** "Show on map": no closer than this, and latitudes cut to this (the flat map's own edge). */
export const FIT_ZOOM_MOST = 11;
export const FIT_LAT_MOST = 85;

// ---------------------------------------------------------------- words

export const HEAD_WORDS = "Watched areas";
export const NOTE_WORDS = "Keep an eye on the news of places you draw.";
export const DRAW_WORDS = "Draw an area";
export const DRAW_TIP = "Draw a box or a freehand shape on the map. The app looks for news there in the news it already has.";
export const CHOOSE_WORDS = "Choose how to draw it: a box or a freehand shape.";
export const CHOOSE_REDRAW_WORDS = "Draw the new shape for this area.";
export const BOX_WORDS = "Box";
export const FREE_WORDS = "Freehand";
export const CANCEL_WORDS = "Cancel";
export const HINT_BOX_WORDS = "Drag on the map from one corner of the area to the other. Press Escape to stop.";
export const HINT_FREE_WORDS = "Hold the mouse button down and draw round the area on the map. Let go to finish. Press Escape to stop.";
export const NAME_LABEL = "Name this area";
export const SAVE_WORDS = "Save";
export const NAME_MISSING_WORDS = "Give the area a name.";
export const TOO_SMALL_WORDS = "That area is too small. Draw a larger one.";
export const TOO_LARGE_WORDS = "That area is too large. Zoom in and draw a smaller one.";
export const CROSSING_WORDS = "The outline crosses itself. Draw it again without crossing.";
export const POLE_WORDS = "An area cannot go round the North or South Pole. Draw it beside the pole.";
export const STOPPED_WORDS = "Drawing stopped.";
export const MOON_WORDS = "Close the Moon view first.";
export const LIMIT_WORDS = `You have ${AREAS_MOST} watched areas, the most the app keeps. Remove one to add another.`;
export const ON_MAP_WORDS = "Show my areas on the map";
export const SHOW_WORDS = "Show on map";
export const RENAME_WORDS = "Rename";
export const REDRAW_WORDS = "Redraw";
export const REMOVE_WORDS = "Remove";
export const CONFIRM_WORDS = "Stop watching this area? Its list goes too.";
export const YES_WORDS = "Remove";
export const NO_WORDS = "Keep it";
export const RENAME_LABEL = "New name";
export const RENAMED_WORDS = "Renamed.";
export const REDRAWN_WORDS = "The area was redrawn.";
export const WAITING_WORDS = "Some news feeds have not answered yet. More may come.";
export const AWAY_HEAD = "While you were away";
export const NONE_NEW_WORDS = "Nothing new since you last looked.";
export const EARLIER_HEAD = "Earlier";
export const NONE_HELD_WORDS = "No news for this area at the moment. The app keeps looking.";
export const KEPT_WORDS = "The news feeds keep most items for a few days, so older items may be gone.";
export const SEEN_WORDS = "Mark as seen";
export const SEEN_DONE_WORDS = "Marked as seen.";
export const LOOKING_WORDS = "Still looking for news in this area.";
export const NO_ENGINE_WORDS = "The engine did not answer. Please try again.";
export const FAILED_WORDS = "That did not work. Please try again.";

/** Every sentence of the block (each ends with a full stop): for the tests. */
export const SENTENCES = [
  NOTE_WORDS, DRAW_TIP, CHOOSE_WORDS, CHOOSE_REDRAW_WORDS, HINT_BOX_WORDS, HINT_FREE_WORDS, NAME_MISSING_WORDS,
  TOO_SMALL_WORDS, TOO_LARGE_WORDS, CROSSING_WORDS, POLE_WORDS, STOPPED_WORDS, MOON_WORDS, LIMIT_WORDS, CONFIRM_WORDS,
  RENAMED_WORDS, REDRAWN_WORDS, WAITING_WORDS, NONE_NEW_WORDS, NONE_HELD_WORDS, KEPT_WORDS, SEEN_DONE_WORDS,
  LOOKING_WORDS, NO_ENGINE_WORDS, FAILED_WORDS,
] as const;
/** Every button's and heading's words (none ends with a full stop). */
export const BUTTONS = [
  HEAD_WORDS, DRAW_WORDS, BOX_WORDS, FREE_WORDS, CANCEL_WORDS, NAME_LABEL, SAVE_WORDS, ON_MAP_WORDS,
  SHOW_WORDS, RENAME_WORDS, REDRAW_WORDS, REMOVE_WORDS, YES_WORDS, NO_WORDS, RENAME_LABEL, AWAY_HEAD, EARLIER_HEAD,
  SEEN_WORDS,
] as const;

export const savedWords = (name: string): string => `Now watching ${name}.`;
export const removedWords = (name: string): string => `Stopped watching ${name}.`;
/** The confirm step's own Remove button, as a screen reader says it (the row's is "Remove: <name>"). */
export const yesLabel = (name: string): string => `Yes, remove ${name}`;

export function newWords(count: number): string {
  if (count <= 0) return "No new items";
  return count === 1 ? "1 new item" : `${count} new items`;
}

/** The line at the top of the block: how much is new, in how many areas. */
export function awayWords(items: number, areas: number): string {
  const what = items === 1 ? "1 new item" : `${items} new items`;
  const where = areas === 1 ? "1 area" : `${areas} areas`;
  return `While you were away: ${what} in ${where}.`;
}

export const moreWords = (shown: number, total: number): string => `Showing the newest ${shown} of ${total}.`;

/** What a failed request says: the engine's own sentence, else that it did not answer, else that it failed. */
export function refusedWords(sentence: string | null, status: number | null): string {
  if (status === null) return NO_ENGINE_WORDS;
  const said = plain(sentence, 300);
  return said || FAILED_WORDS;
}

/** What a drawing that did not end in a shape says. */
export function drawnWords(why: DrawWhy): string {
  switch (why) {
    case "small": return TOO_SMALL_WORDS;
    case "large": return TOO_LARGE_WORDS;
    case "crossing": return CROSSING_WORDS;
    case "pole": return POLE_WORDS;
    case "moon": return MOON_WORDS;
    default: return STOPPED_WORDS;
  }
}

// ---------------------------------------------------------------- types

export type Box = [number, number, number, number];
export type LonLat = [number, number];
export type WireShape = { box: Box } | { ring: LonLat[] };

export interface WatchedArea {
  id: string;
  name: string;
  shape: WireShape;
  /** West, south, east, north; west greater than east across the 180 degree line. */
  bbox: Box;
  created: number;
  lastLooked: number;
  newCount: number;
  heldCount: number;
}

export interface WatchedList {
  on: boolean;
  waiting: boolean;
  /** The engine is still looking (a pass under way): what it said may change in a moment. */
  looking: boolean;
  most: number;
  /** The engine's clock (seconds). */
  now: number;
  areas: WatchedArea[];
}

export interface AreaItems {
  on: boolean;
  waiting: boolean;
  /** As WatchedList's: while true, "Mark as seen" waits (it would mark items not yet shown). */
  looking: boolean;
  now: number;
  area: WatchedArea;
  fresh: NewsRow[];
  earlier: NewsRow[];
  freshTotal: number;
  earlierTotal: number;
}

/** An area as the map draws it: its outline (closed, continuous across 180, its middle within -180..180) and label. */
export interface MapArea {
  id: string;
  name: string;
  ring: LonLat[];
  label: LonLat;
}

export type DrawKind = "box" | "freehand";
export type DrawWhy = "escape" | "cancel" | "small" | "large" | "crossing" | "pole" | "off" | "moon";
export type DrawResult = { ok: true; shape: WireShape } | { ok: false; why: DrawWhy };

// ---------------------------------------------------------------- cleaning

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
export const AREA_ID = /^a:[0-9a-f]{12}$/;

/** Plain text: control and direction characters gone, spaces squeezed, cut. */
export function plain(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  return value.slice(0, atMost * 4).replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, atMost);
}

/** An area's name by the engine's rule; "" when there is none (or it is too long to be one). */
export function cleanAreaName(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 4 * NAME_MOST) return "";
  const name = raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return name.length <= NAME_MOST ? name : "";
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function boxOf(raw: unknown): Box | null {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(finite)) return null;
  const [west, south, east, north] = raw as Box;
  if (Math.abs(west) > 180 || Math.abs(east) > 180 || south < -90 || north > 90 || south >= north) return null;
  return [west, south, east, north];
}

/** A shape as the engine sends it, checked cheaply (the engine checked it fully). */
export function cleanShape(raw: unknown): WireShape | null {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 1) return null;
  if (keys[0] === "box") {
    const box = boxOf(raw.box);
    return box ? { box } : null;
  }
  if (keys[0] === "ring" && Array.isArray(raw.ring) && raw.ring.length >= 3 && raw.ring.length <= POINTS_MOST + 1) {
    const ring: LonLat[] = [];
    for (const point of raw.ring) {
      if (!Array.isArray(point) || point.length !== 2 || !finite(point[0]) || !finite(point[1])) return null;
      if (Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90) return null;
      ring.push([point[0], point[1]]);
    }
    return { ring };
  }
  return null;
}

function areaOf(raw: unknown): WatchedArea | null {
  if (!isObject(raw) || typeof raw.id !== "string" || !AREA_ID.test(raw.id)) return null;
  const name = cleanAreaName(raw.name);
  const shape = cleanShape(raw.shape);
  const bbox = boxOf(raw.bbox);
  const fresh = count(raw.new), held = count(raw.held);
  if (!name || !shape || !bbox || !finite(raw.created) || !finite(raw.last_looked) || fresh === null || held === null) {
    return null;
  }
  return { id: raw.id, name, shape, bbox, created: raw.created, lastLooked: raw.last_looked, newCount: fresh, heldCount: held };
}

/** The answer of GET /api/areas (and of every change), or null when it is not one. */
export function cleanWatched(raw: unknown): WatchedList | null {
  if (!isObject(raw) || typeof raw.on !== "boolean" || !Array.isArray(raw.areas) || !finite(raw.now)) return null;
  const areas: WatchedArea[] = [];
  const seen = new Set<string>();
  for (const one of raw.areas) {
    const area = areaOf(one);
    if (!area || seen.has(area.id) || areas.length === AREAS_MOST) continue;
    seen.add(area.id);
    areas.push(area);
  }
  const most = count(raw.most);
  return { on: raw.on, waiting: raw.waiting === true, looking: raw.looking === true,
    most: most !== null && most <= AREAS_MOST ? most : AREAS_MOST, now: raw.now, areas };
}

function rowsOf(raw: unknown): NewsRow[] {
  const rows: NewsRow[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(raw) ? raw : []) {
    const row = cleanRow(one);
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
    if (rows.length === ROWS_MOST) break;
  }
  return rows;
}

/** The answer of GET /api/areas/<id>, or null when it is not one. */
export function cleanAreaItems(raw: unknown): AreaItems | null {
  if (!isObject(raw) || typeof raw.on !== "boolean" || !finite(raw.now)) return null;
  const area = areaOf(raw.area);
  if (!area) return null;
  const fresh = rowsOf(raw.new), earlier = rowsOf(raw.earlier);
  return {
    on: raw.on, waiting: raw.waiting === true, looking: raw.looking === true, now: raw.now, area, fresh, earlier,
    freshTotal: Math.max(count(raw.new_total) ?? 0, fresh.length),
    earlierTotal: Math.max(count(raw.earlier_total) ?? 0, earlier.length),
  };
}

/** The id the engine says it made (POST /api/areas), or null. */
export function madeOf(raw: unknown): string | null {
  return isObject(raw) && typeof raw.made === "string" && AREA_ID.test(raw.made) ? raw.made : null;
}

// ---------------------------------------------------------------- the 180 degree maths

/** A longitude in [-180, 180). */
export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** Longitudes made continuous: each step the shorter way round. */
export function unwrapLons(lons: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < lons.length; i++) {
    out.push(i === 0 ? lons[0]! : out[i - 1]! + wrapLon(lons[i]! - lons[i - 1]!));
  }
  return out;
}

/** How many times a closed loop of continuous longitudes goes round the earth (0 unless round a pole). */
export function turnsOf(loop: readonly LonLat[]): number {
  if (loop.length === 0) return 0;
  const first = loop[0]!, last = loop[loop.length - 1]!;
  return (last[0] + wrapLon(first[0] - last[0]) - first[0]) / 360;
}

/** The signed area of a loop (open: the closing edge is implied). */
export function shoelace(loop: readonly LonLat[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function orient(a: LonLat, b: LonLat, c: LonLat): number {
  const value = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return Math.abs(value) < 1e-12 ? 0 : value > 0 ? 1 : -1;
}

function within(a: LonLat, b: LonLat, c: LonLat): boolean {
  return Math.min(a[0], b[0]) - 1e-12 <= c[0] && c[0] <= Math.max(a[0], b[0]) + 1e-12
    && Math.min(a[1], b[1]) - 1e-12 <= c[1] && c[1] <= Math.max(a[1], b[1]) + 1e-12;
}

function meet(a: LonLat, b: LonLat, c: LonLat, d: LonLat): boolean {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && within(a, b, c)) || (o2 === 0 && within(a, b, d))
    || (o3 === 0 && within(c, d, a)) || (o4 === 0 && within(c, d, b));
}

/** Does a loop (open, continuous longitudes) cross or touch itself: every pair of edges that are not neighbours. */
export function crosses(loop: readonly LonLat[]): boolean {
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (meet(loop[i]!, loop[(i + 1) % n]!, loop[j]!, loop[(j + 1) % n]!)) return true;
    }
  }
  return false;
}

/** Is (x, y) inside a loop (open), or on its edge: the even-odd rule. */
export function inLoop(x: number, y: number, loop: readonly LonLat[]): boolean {
  let inside = false;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
    const cross = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (Math.abs(cross) <= 1e-9 && Math.min(a[0], b[0]) - 1e-9 <= x && x <= Math.max(a[0], b[0]) + 1e-9
      && Math.min(a[1], b[1]) - 1e-9 <= y && y <= Math.max(a[1], b[1]) + 1e-9) return true;
    if ((a[1] > y) !== (b[1] > y) && x < a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

/** Does a point (any longitude) lie in a loop of continuous longitudes: the engine's Shape.contains. */
export function containsRing(loop: readonly LonLat[], lon: number, lat: number): boolean {
  if (loop.length < 3) return false;
  const us = loop.map((point) => point[0]), lats = loop.map((point) => point[1]);
  const low = Math.min(...us), high = Math.max(...us);
  if (lat < Math.min(...lats) || lat > Math.max(...lats)) return false;
  const x = lon + 360 * Math.round(((low + high) / 2 - lon) / 360);
  if (x < low - 1e-9 || x > high + 1e-9) return false;
  return inLoop(x, lat, loop);
}

/** West, south, east, north of a loop of continuous longitudes; west greater than east across the 180 degree line. */
export function bboxOf(loop: readonly LonLat[]): Box {
  const us = loop.map((point) => point[0]), lats = loop.map((point) => point[1]);
  const west = wrapLon(Math.min(...us));
  let east = wrapLon(Math.max(...us));
  if (east === -180) east = 180;
  return [west, Math.min(...lats), east, Math.max(...lats)];
}

/** What is wrong with a loop (open, continuous longitudes), by the engine's rules, or null. */
export function checkShape(loop: readonly LonLat[]): "small" | "large" | "crossing" | "pole" | null {
  if (loop.length < POINTS_LEAST) return "small";
  if (Math.abs(turnsOf(loop)) >= 0.5) return "pole";
  const us = loop.map((point) => point[0]), lats = loop.map((point) => point[1]);
  const wide = Math.max(...us) - Math.min(...us), tall = Math.max(...lats) - Math.min(...lats);
  if (wide > SPAN_LON_MOST || tall > SPAN_LAT_MOST) return "large";
  if (wide < DEGREES_LEAST || tall < DEGREES_LEAST) return "small";
  if (crosses(loop)) return "crossing";
  if (Math.abs(shoelace(loop)) < AREA_LEAST) return "small";
  return null;
}

const round = (value: number, places: number): number => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale + 0;
};

/** A box from two corners of a drag (continuous longitudes), as the engine keeps it (3 places), or why not. */
export function boxFromCorners(a: { u: number; lat: number }, b: { u: number; lat: number }):
  { box: Box; why: null } | { box: null; why: "small" | "large" } {
  const low = Math.min(a.u, b.u), high = Math.max(a.u, b.u);
  const south = round(Math.max(-90, Math.min(a.lat, b.lat)), 3), north = round(Math.min(90, Math.max(a.lat, b.lat)), 3);
  if (high - low > SPAN_LON_MOST || north - south > SPAN_LAT_MOST) return { box: null, why: "large" };
  let west = round(wrapLon(low), 3), east = round(wrapLon(high), 3);
  if (west === 180) west = -180;
  if (east === -180) east = 180;
  const wide = east >= west ? east - west : east + 360 - west;
  if (wide < DEGREES_LEAST || north - south < DEGREES_LEAST) return { box: null, why: "small" };
  return { box: [west, south, east, north], why: null };
}

/** An area's outline for the map: closed, continuous across 180, its middle longitude within -180..180. */
export function ringOf(shape: WireShape): LonLat[] {
  let loop: LonLat[];
  if ("box" in shape) {
    const [west, south, east0, north] = shape.box;
    const east = east0 < west ? east0 + 360 : east0;
    loop = [[west, south], [east, south], [east, north], [west, north]];
  } else {
    const us = unwrapLons(shape.ring.map((point) => point[0]));
    loop = shape.ring.map((point, i) => [us[i]!, point[1]] as LonLat);
  }
  const us = loop.map((point) => point[0]);
  const middle = (Math.min(...us) + Math.max(...us)) / 2;
  const shift = middle > 180 ? -360 : middle < -180 ? 360 : 0;
  const ring = loop.map(([u, lat]) => [u + shift, lat] as LonLat);
  ring.push([ring[0]![0], ring[0]![1]]);
  return ring;
}

/** A path with no step longer than `most` degrees (a box's straight sides, drawn as lines on the globe). */
export function densify(path: readonly LonLat[], most = 1): LonLat[] {
  const out: LonLat[] = [];
  for (let i = 0; i < path.length; i++) {
    const a = path[i]!;
    out.push([a[0], a[1]]);
    const b = path[i + 1];
    if (!b) break;
    const steps = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / most);
    for (let step = 1; step < steps; step++) {
      out.push([a[0] + ((b[0] - a[0]) * step) / steps, a[1] + ((b[1] - a[1]) * step) / steps]);
    }
  }
  return out;
}

/** Where an area's name goes: the middle if it lies inside, else the middle of the longest piece inside along the
 * middle's latitude, else the first corner. Its longitude within -180..180 (the map draws one copy of the world). */
export function labelPoint(ring: readonly LonLat[]): LonLat {
  const loop = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1]
    ? ring.slice(0, -1) : ring.slice();
  if (loop.length === 0) return [0, 0];
  const area = shoelace(loop);
  let cx = 0, cy = 0;
  if (Math.abs(area) > 1e-12) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
      const cross = a[0] * b[1] - b[0] * a[1];
      cx += (a[0] + b[0]) * cross;
      cy += (a[1] + b[1]) * cross;
    }
    cx /= 6 * area;
    cy /= 6 * area;
  } else {
    cx = loop.reduce((sum, point) => sum + point[0], 0) / loop.length;
    cy = loop.reduce((sum, point) => sum + point[1], 0) / loop.length;
  }
  let at: LonLat = loop[0]!;
  if (inLoop(cx, cy, loop)) at = [cx, cy];
  else {
    const xs: number[] = [];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
      if ((a[1] > cy) !== (b[1] > cy)) xs.push(a[0] + ((cy - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    let best = -1;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const wide = xs[i + 1]! - xs[i]!;
      if (wide > best) {
        best = wide;
        at = [(xs[i]! + xs[i + 1]!) / 2, cy];
      }
    }
  }
  return [wrapLon(at[0]), at[1]];
}

/** An area for the map. */
export function mapAreaOf(area: Pick<WatchedArea, "id" | "name" | "shape">): MapArea {
  const ring = ringOf(area.shape);
  return { id: area.id, name: area.name, ring, label: labelPoint(ring) };
}

/** The bounds for MapLibre's fitBounds: east past 180 when the box spans the line; latitudes kept off the poles. */
export function fitBoundsOf(bbox: Box): [[number, number], [number, number]] {
  const [west, south, east, north] = bbox;
  const lat = (value: number): number => Math.max(-FIT_LAT_MOST, Math.min(FIT_LAT_MOST, value));
  return [[west, lat(south)], [east < west ? east + 360 : east, lat(north)]];
}

// ---------------------------------------------------------------- a freehand stroke

/** A point of a stroke: where it is on the screen (pixels) and on the earth (continuous longitude). */
export interface StrokePoint {
  x: number;
  y: number;
  u: number;
  lat: number;
}

function segmentCross(a: StrokePoint, b: StrokePoint, c: StrokePoint, d: StrokePoint): number | null {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-12) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denominator;
  const s = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denominator;
  return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? t : null;
}

/**
 * A freehand stroke made a loop: where its end runs over its start (the usual overshoot), the bits beyond the
 * crossing are trimmed; otherwise the line from the last point back to the first closes it. Open: the closing
 * edge is implied.
 */
export function closeLoop(points: readonly StrokePoint[]): StrokePoint[] {
  const n = points.length;
  if (n < 4) return points.slice();
  const third = Math.max(1, Math.floor(n / 3));
  for (let i = 0; i < third && i < n - 1; i++) {
    for (let j = n - 2; j >= Math.max(i + 2, n - 1 - third); j--) {
      const t = segmentCross(points[i]!, points[i + 1]!, points[j]!, points[j + 1]!);
      if (t === null) continue;
      const a = points[i]!, b = points[i + 1]!;
      const at: StrokePoint = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, u: a.u + (b.u - a.u) * t,
        lat: a.lat + (b.lat - a.lat) * t };
      return [at, ...points.slice(i + 1, j + 1)];
    }
  }
  return points.slice();
}

function distance(p: StrokePoint, a: StrokePoint, b: StrokePoint): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function simplifyPath(points: readonly StrokePoint[], eps: number): StrokePoint[] {
  if (points.length <= 2) return points.slice();
  const first = points[0]!, last = points[points.length - 1]!;
  let far = 0, at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = distance(points[i]!, first, last);
    if (d > far) {
      far = d;
      at = i;
    }
  }
  if (far <= eps) return [first, last];
  const left = simplifyPath(points.slice(0, at + 1), eps), right = simplifyPath(points.slice(at), eps);
  return [...left.slice(0, -1), ...right];
}

/**
 * A closed loop (open: the closing edge implied) simplified on the screen (Ramer-Douglas-Peucker, split at the
 * point farthest from the first) until it has at most `most` points, as [lon, lat] rounded to 4 places with
 * longitudes continuous. Null when fewer than 4 different points are left.
 */
export function simplifyLoop(points: readonly StrokePoint[], most = POINTS_MOST): LonLat[] | null {
  if (points.length < POINTS_LEAST) return null;
  const start = points[0]!;
  let far = 0, at = 0;
  points.forEach((point, i) => {
    const d = Math.hypot(point.x - start.x, point.y - start.y);
    if (d > far) {
      far = d;
      at = i;
    }
  });
  let eps = EPS_START_PX;
  let kept: StrokePoint[] = points.slice();
  for (let tries = 0; tries < 40; tries++) {
    const left = simplifyPath(points.slice(0, at + 1), eps);
    const right = simplifyPath([...points.slice(at), start], eps);
    kept = [...left.slice(0, -1), ...right.slice(0, -1)];
    if (kept.length <= most) break;
    eps *= 1.5;
  }
  const out: LonLat[] = [];
  for (const point of kept) {
    const next: LonLat = [round(point.u, 4), round(point.lat, 4)];
    const before = out[out.length - 1];
    if (!before || before[0] !== next[0] || before[1] !== next[1]) out.push(next);
  }
  while (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop();
  return out.length >= POINTS_LEAST && out.length <= most ? out : null;
}

/** A loop of continuous longitudes as the engine takes it: wrapped, 4 places. */
export function wireRing(loop: readonly LonLat[]): LonLat[] {
  return loop.map(([u, lat]) => {
    const lon = round(wrapLon(u), 4);
    return [lon === 180 ? -180 : lon, round(lat, 4)] as LonLat;
  });
}
