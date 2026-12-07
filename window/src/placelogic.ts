// The rules of a ship's destination row and of the shared map action
// "place:show", without a page: tested without a browser. See
// docs/ARCHITECTURE.md, "Places and ship destinations".
//
// Everything a destination holds came from a ship's own transmission by way of
// the engine: it is checked here first and shown as plain text only.

import { lonDelta, wrapLon } from "./motion";
import { PING_PERIOD_MS, pingAt } from "./newslogic";
import type { Destination, Reading } from "./protocol";

// ---------------------------------------------------------------- the payload of "place:show"

/**
 * Show a place on the map. `label` is the ping's words ("Koskela, Finland");
 * `sure` false puts "probably" before them. `zoom`: the zoom the place is
 * shown at alone (default 10); `bbox` [west, south, east, north] to fit
 * instead (a country, a sea: later rounds). `from`: the ship the place
 * belongs to; the dashed line is drawn from it and labelled with its figures.
 */
export interface PlaceShow {
  lat: number; lon: number; label: string; sure: boolean;
  zoom?: number;
  bbox?: [west: number, south: number, east: number, north: number];
  /** `plane`: the line is from a plane to its planned airport ("Ports and airports on the map"). */
  from?: { id: string; km: number | null; hours: number | null; speed_kn: number; plane?: boolean };
}

/** The zoom a place is shown at alone, unless the sender says otherwise. */
export const PLACE_ZOOM = 10;
/** A fit of the ship and the place is never closer in than this. */
export const FIT_MAX_ZOOM = 11;
/** A fit that would be farther out than this means the two are too far apart: the place is shown alone. */
export const FIT_ALONE_BELOW = 2;
/** Room round a fit, in pixels, on every side. */
export const FIT_PADDING = 60;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isLat = (value: unknown): value is number => finite(value) && value >= -90 && value <= 90;
const isLon = (value: unknown): value is number => finite(value) && value >= -180 && value <= 180;

/** True when a "place:show" payload can be acted on: a real point and some words. */
export function isPlaceShow(show: unknown): show is PlaceShow {
  if (typeof show !== "object" || show === null) return false;
  const s = show as Partial<PlaceShow>;
  if (!isLat(s.lat) || !isLon(s.lon) || typeof s.label !== "string" || typeof s.sure !== "boolean") return false;
  if (s.zoom !== undefined && !finite(s.zoom)) return false;
  if (s.bbox !== undefined && !(Array.isArray(s.bbox) && s.bbox.length === 4 && s.bbox.every(finite))) return false;
  if (s.from !== undefined) {
    const from = s.from as Partial<NonNullable<PlaceShow["from"]>> | null;
    if (typeof from !== "object" || from === null || typeof from.id !== "string" || !finite(from.speed_kn)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- checking what the engine sent

/** A label longer than this is cut: a ship's text is at most twenty characters, a place name rarely forty. */
export const LABEL_AT_MOST = 120;

const CONFS = ["sure", "probably"] as const;
const KINDS = ["port", "town", "country", "airport"] as const;
const LISTS = ["full", "fake", "none"] as const;
const TWO_WAYS = ["course", "unsure"] as const;

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);
const amount = (value: unknown): number | null => (finite(value) && value >= 0 ? value : null);

function unread(part: string): Reading {
  return {
    text: part, conf: null, label: null, code: null, name: null, place: null, region: null, country: null, cc: null,
    kind: null, id: null, lat: null, lon: null,
  };
}

/** One reading, checked; null when it is not one at all (no text). */
export function cleanReading(raw: unknown): Reading | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.text !== "string") return null;
  const conf = (CONFS as readonly unknown[]).includes(r.conf) ? r.conf as Reading["conf"] : null;
  let label = text(r.label);
  // Read, but with no words to say it in: it is no reading.
  if (conf === null || label === null) return unread(r.text);
  if (label.length > LABEL_AT_MOST) label = `${label.slice(0, LABEL_AT_MOST - 1)}…`;
  const point = isLat(r.lat) && isLon(r.lon);
  return {
    text: r.text, conf, label,
    code: text(r.code), name: text(r.name), place: text(r.place), region: text(r.region),
    country: text(r.country), cc: text(r.cc),
    kind: (KINDS as readonly unknown[]).includes(r.kind) ? r.kind as Reading["kind"] : null,
    id: text(r.id),
    lat: point ? r.lat as number : null, lon: point ? r.lon as number : null,
  };
}

/**
 * The `destination` of GET /api/object, checked. Null when it is not there or
 * not of the right shape: the row is then shown as it always was.
 */
export function cleanDestination(raw: unknown): Destination | null {
  if (typeof raw !== "object" || raw === null) return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.raw !== "string") return null;
  const to = cleanReading(d.to);
  if (!to) return null;
  return {
    raw: d.raw, to,
    from: d.from === null || d.from === undefined ? null : cleanReading(d.from),
    km: amount(d.km), hours: amount(d.hours),
    lists: (LISTS as readonly unknown[]).includes(d.lists) ? d.lists as Destination["lists"] : "none",
    partial: d.partial === true,
    two_way: (TWO_WAYS as readonly unknown[]).includes(d.two_way) ? d.two_way as Destination["two_way"] : null,
    ...(d.planned === true ? { planned: true } : {}),
  };
}

/** A reading can be clicked when it was read and has a point. */
export function isClickable(reading: Reading): boolean {
  return reading.conf !== null && reading.lat !== null && reading.lon !== null;
}

/**
 * "Koskela, Finland": the place's name and its country; a place named as its
 * country once ("Singapore"); the label when the name is not known.
 */
export function placeWords(reading: Reading): string {
  if (reading.name && reading.country && reading.name !== reading.country) return `${reading.name}, ${reading.country}`;
  return reading.name ?? reading.label ?? reading.text;
}

// ---------------------------------------------------------------- the details row

export const NOTE_NO_LISTS = "town not known: the place lists are not downloaded";
export const NOTE_NOT_LISTED = "not in the place lists";
/** A code missing perhaps only because its part of the download did not arrive. */
export const NOTE_PART_MISSING = "town not known yet: part of the place lists did not download";
/** Before the reason, for a country read from a code that is only probably a code ("EEKND"). */
export const NOTE_MAYBE_A_CODE = "probably a port code";
/** A two-way text, the end chosen by the ship's course. */
export const NOTE_HEADING = "a two-way route: the end the ship is heading for";
/** A two-way text whose direction cannot be told. */
export const NOTE_BETWEEN = "a two-way route: which way the ship is going is not clear";
/** A plane's destination: the route held for its flight number ("Ports and airports on the map"). */
export const NOTE_PLANNED = "planned route, may be out of date";
/** A plane's destination that is not in the place lists, and the route gave no point. */
export const NOTE_NO_POINT = "this airport's place is not known";

/** What the Destination row of the details panel says. */
export interface DestinationRow {
  /** "go": a button that shows the place; "read": words only (a country); "unread": the raw text as it always was. */
  form: "go" | "read" | "unread";
  /** "probably" stands before the words. */
  probably: boolean;
  words: string;
  /** Why a read destination cannot be clicked, or how a two-way text was read; null otherwise. */
  note: string | null;
  /** `as sent: "..."` under the words, whenever the destination was read; null when it was not. */
  sent: string | null;
  /** The place it came from, when the text names one. */
  from: { probably: boolean; words: string } | null;
  /** What a screen reader says of the button. */
  aria: string;
}

export function destinationRow(destination: Destination): DestinationRow {
  const { to, from } = destination;
  if (destination.planned) {
    // A plane's planned route: no text was sent, so there is no "as sent" line.
    const go = isClickable(to);
    return {
      form: to.conf === null ? "unread" : go ? "go" : "read", probably: false,
      words: to.label ?? to.text,
      note: go ? NOTE_PLANNED : `${NOTE_PLANNED}; ${NOTE_NO_POINT}`, sent: null,
      // (Where it came from is the plane's own Origin row, just above.)
      from: null,
      aria: go ? `Show ${placeWords(to)} on the map (the planned route, may be out of date)` : "",
    };
  }
  const fromLine = from === null ? null
    : from.conf === null ? { probably: false, words: from.text }
      : { probably: from.conf === "probably", words: from.label ?? from.text };
  const sent = `as sent: "${destination.raw}"`;
  if (destination.two_way === "unsure" && from !== null && (to.conf !== null || from.conf !== null)) {
    // Which way a shuttle goes is not clear: both ends, nothing to click.
    const end = (reading: Reading): string => reading.label ?? reading.text;
    return { form: "read", probably: true, words: `between ${end(from)} and ${end(to)}`, note: NOTE_BETWEEN, sent,
      from: null, aria: "" };
  }
  if (to.conf === null) {
    return { form: "unread", probably: false, words: destination.raw, note: null, sent: null, from: fromLine, aria: "" };
  }
  const go = isClickable(to);
  const why = destination.lists === "none" ? NOTE_NO_LISTS : destination.partial ? NOTE_PART_MISSING : NOTE_NOT_LISTED;
  // A country read from a code: the country is not in doubt, only whether the text was a code at all.
  const country = !go && to.kind === "country";
  return {
    form: go ? "go" : "read",
    probably: to.conf === "probably" && !country,
    words: to.label ?? to.text,
    note: go ? (destination.two_way === "course" ? NOTE_HEADING : null)
      : country && to.conf === "probably" ? `${NOTE_MAYBE_A_CODE}; ${why}` : why,
    sent,
    from: fromLine,
    // (The button's own words are replaced by these for a screen reader: "probably" must be among them.)
    aria: go ? `Show ${placeWords(to)} on the map${to.conf === "probably" ? " (probably)" : ""}` : "",
  };
}

/** What a click on a ship's (or a plane's planned) destination sends: null when it cannot be clicked. */
export function placeShowFor(destination: Destination, shipId: string, speedKn: number): PlaceShow | null {
  const to = destination.to;
  if (!isClickable(to) || destination.two_way === "unsure") return null;
  return {
    lat: to.lat!, lon: to.lon!, label: placeWords(to), sure: to.conf === "sure", zoom: PLACE_ZOOM,
    from: {
      id: shipId, km: destination.km,
      // A time to go only for a ship that moves.
      hours: speedKn >= 1 ? destination.hours : null,
      speed_kn: finite(speedKn) ? speedKn : 0,
      ...(destination.planned ? { plane: true } : {}),
    },
  };
}

// ---------------------------------------------------------------- the words on the map

/** The place's words on the map: "probably" before them when the reading is not sure. */
export function mapWords(show: Pick<PlaceShow, "label" | "sure">): string {
  return show.sure ? show.label : `probably ${show.label}`;
}

const thousands = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "8.5 km" under ten kilometres, else "1,075 km". */
export function kmWords(km: number): string {
  return km < 10 ? `${(Math.round(km * 10) / 10).toFixed(1)} km` : `${thousands(km)} km`;
}

/** "40 min" under an hour, "11 h" under a day, then "1 day 16 h", "3 days". */
export function timeWords(hours: number): string {
  const minutes = Math.max(1, Math.round(hours * 60));
  if (minutes < 60) return `${minutes} min`;
  const whole = Math.max(1, Math.round(hours));
  if (whole < 24) return `${whole} h`;
  const days = Math.floor(whole / 24), rest = whole % 24;
  const dayWords = `${days} ${days === 1 ? "day" : "days"}`;
  return rest ? `${dayWords} ${rest} h` : dayWords;
}

/** The words that say the dashed line is no route. */
export const NOT_A_ROUTE = "not the sea route";
/** The same for a plane's line to its planned airport. */
export const NOT_THE_FLIGHT_PATH = "not the flight path";

/**
 * The words on the dashed line, one line each: how far in a straight line;
 * that it is not the sea route; and, only when a time is known (a moving
 * ship), roughly how long. (Lines, not a "·" between them: a middle dot is
 * lost at the size the map writes in.)
 */
export function lineWords(km: number, hours: number | null, speedKn: number, plane = false): string[] {
  const lines = [`${kmWords(km)} in a straight line`, plane ? NOT_THE_FLIGHT_PATH : NOT_A_ROUTE];
  if (hours !== null && speedKn >= 1) lines.push(`about ${timeWords(hours)} at ${speedKn.toFixed(1)} kn (rough, straight line)`);
  return lines;
}

// ---------------------------------------------------------------- distance and the line

const EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;

type LonLat = [lon: number, lat: number];

/** The great-circle distance between two [lon, lat], in kilometres. */
export function greatCircleKm(a: LonLat, b: LonLat): number {
  const dLat = (b[1] - a[1]) * RAD, dLon = lonDelta(a[0], b[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

const vector = ([lon, lat]: LonLat): [number, number, number] =>
  [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];

/**
 * Points along the great circle from `a` to `b`, both ends included. The
 * longitudes run on past 180 instead of wrapping (as the selection's trail
 * does), so that the line never doubles back across the map.
 */
export function greatCirclePoints(a: LonLat, b: LonLat, steps = 128): LonLat[] {
  const va = vector(a), vb = vector(b);
  const dot = Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const angle = Math.acos(dot);
  const end: LonLat = [a[0] + lonDelta(a[0], b[0]), b[1]];
  // The same point, or the far side of the earth (where every way round is as short): a plain line.
  // (Rounding leaves about 1e-8 between a point and itself; 1e-6 is some six metres.)
  if (angle < 1e-6 || Math.PI - angle < 1e-6) return [a, end];
  const points: LonLat[] = [a];
  let lastLon = a[0];
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    const s = Math.sin(angle);
    const p = Math.sin((1 - f) * angle) / s, q = Math.sin(f * angle) / s;
    const x = p * va[0] + q * vb[0], y = p * va[1] + q * vb[1], z = p * va[2] + q * vb[2];
    const lat = Math.atan2(z, Math.hypot(x, y)) / RAD;
    const lon = lastLon + lonDelta(lastLon, Math.atan2(y, x) / RAD);
    lastLon = lon;
    points.push([lon, lat]);
  }
  points.push([lastLon + lonDelta(lastLon, b[0]), b[1]]);
  return points;
}

/** The middle of the great circle from `a` to `b`. */
export function midpoint(a: LonLat, b: LonLat): LonLat {
  const points = greatCirclePoints(a, b, 2);
  if (points.length === 3) return points[1]!;
  return [a[0] + lonDelta(a[0], b[0]) / 2, (a[1] + b[1]) / 2];
}

/** MapLibre's world is this many pixels wide at zoom 0. */
const TILE_PIXELS = 512;
const MERCATOR_LAT = 85.051129;

/** Web Mercator, 0..1 across the world at zoom 0 (x runs on past 1 for longitudes past 180). */
function mercator([lon, lat]: LonLat): [number, number] {
  const clamped = Math.max(-MERCATOR_LAT, Math.min(MERCATOR_LAT, lat)) * RAD;
  return [(lon + 180) / 360, (1 - Math.log(Math.tan(Math.PI / 4 + clamped / 2)) / Math.PI) / 2];
}

function unmercator([x, y]: [number, number]): LonLat {
  const lat = (2 * Math.atan(Math.exp(Math.PI * (1 - 2 * y))) - Math.PI / 2) / RAD;
  return [x * 360 - 180, lat];
}

/** Room left free on each side of the map, in pixels. */
export interface Padding { top: number; right: number; bottom: number; left: number; }

/**
 * The view that shows both points inside the map (`width` by `height` pixels)
 * with `padding` kept free, at most `maxZoom`. `labelPixels`: how far the
 * words written to the right of `b` (the place) reach, which must fit too.
 * `zoom` may come out below FIT_ALONE_BELOW: then the two are too far apart
 * to show together.
 */
export function fitView(a: LonLat, b: LonLat, width: number, height: number, padding: Padding,
  maxZoom = FIT_MAX_ZOOM, labelPixels = 0): { center: LonLat; zoom: number } {
  const [ax, ay] = mercator(a);
  const [bx, by] = mercator([a[0] + lonDelta(a[0], b[0]), b[1]]);
  const roomX = Math.max(1, width - padding.left - padding.right);
  const roomY = Math.max(1, height - padding.top - padding.bottom);
  const label = Math.max(0, Math.min(labelPixels, roomX / 2));
  const dx = Math.abs(ax - bx), dy = Math.abs(ay - by);
  // Across: with the place to the east its words come on top of the distance; to the
  // west they reach back towards the ship, and only matter when they reach past it.
  const across = bx >= ax ? Math.log2((roomX - label) / (dx * TILE_PIXELS)) : Math.log2(roomX / (dx * TILE_PIXELS));
  const zoom = Math.min(maxZoom,
    dx > 0 ? across : Infinity,
    dy > 0 ? Math.log2(roomY / (dy * TILE_PIXELS)) : Infinity);
  const scale = TILE_PIXELS * 2 ** zoom;
  // What must be seen across, from its west end to its east end: the two points and the words.
  const west = Math.min(ax, bx), east = Math.max(ax, bx + label / scale);
  // The middle of the free room is off the map's middle by half the difference of the paddings.
  const x = (west + east) / 2 + (padding.right - padding.left) / 2 / scale;
  const y = (ay + by) / 2 + (padding.bottom - padding.top) / 2 / scale;
  const [lon, lat] = unmercator([x, y]);
  return { center: [wrapLon(lon), lat], zoom };
}

/**
 * About how far, in pixels, words written `offset` pixels to the right of a
 * point reach at a text size: a letter is about six tenths of the size wide.
 */
export function wordsReach(words: string, size: number, offset: number): number {
  const longest = Math.max(0, ...words.split("\n").map((line) => line.length));
  return offset + Math.ceil(longest * size * 0.6) + 4;
}

/** True when a fit at this zoom shows both; false when the place must be shown alone. */
export function fitsTogether(zoom: number): boolean {
  return zoom >= FIT_ALONE_BELOW;
}

/** How long a line of [lon, lat] points is on screen at a zoom, in pixels (straight in Web Mercator between its points). */
export function linePixels(points: readonly LonLat[], zoom: number): number {
  const scale = TILE_PIXELS * 2 ** zoom;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = mercator(points[i - 1]!), [bx, by] = mercator(points[i]!);
    total += Math.hypot(bx - ax, by - ay) * scale;
  }
  return total;
}

/** A line shorter than this on screen has no room for its words at its middle: they go under the place's name. */
export const WORDS_ON_LINE_FROM_PIXELS = 240;

/** The dashes: this long and this far apart on screen, and never more pieces than this. */
export const DASH_PIXELS = 8;
export const GAP_PIXELS = 6;
export const DASHES_AT_MOST = 1000;

/**
 * Cuts a line into dashes of about `dash` pixels with `gap` pixels between
 * them at this zoom (longer, when there would be more than `most` pieces).
 * Each dash is a list of [lon, lat]. Straight in Web Mercator between the
 * line's own points, which lie close together.
 */
export function dashes(points: readonly LonLat[], zoom: number, dash = DASH_PIXELS, gap = GAP_PIXELS,
  most = DASHES_AT_MOST): LonLat[][] {
  if (points.length < 2) return [];
  const scale = TILE_PIXELS * 2 ** zoom;
  const flat = points.map(mercator);
  const along: number[] = [0];
  for (let i = 1; i < flat.length; i++) {
    along.push(along[i - 1]! + Math.hypot(flat[i]![0] - flat[i - 1]![0], flat[i]![1] - flat[i - 1]![1]) * scale);
  }
  const total = along[along.length - 1]!;
  if (total <= 0) return [];
  const stretch = Math.max(1, total / (dash + gap) / most);
  const on = dash * stretch, period = (dash + gap) * stretch;
  const at = (distance: number, from: number): { point: LonLat; index: number } => {
    let i = from;
    while (i < along.length - 2 && along[i + 1]! < distance) i++;
    const span = along[i + 1]! - along[i]!;
    const f = span > 0 ? (distance - along[i]!) / span : 0;
    const p = points[i]!, q = points[i + 1]!;
    return { point: [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f], index: i };
  };
  const pieces: LonLat[][] = [];
  let index = 0;
  for (let start = 0; start < total; start += period) {
    const end = Math.min(total, start + on);
    const first = at(start, index);
    const last = at(end, first.index);
    const piece: LonLat[] = [first.point];
    for (let i = first.index + 1; i <= last.index; i++) piece.push(points[i]!);
    piece.push(last.point);
    pieces.push(piece);
    index = last.index;
  }
  return pieces;
}

// ---------------------------------------------------------------- the ping

/** How long the place pings once the flight has ended. Its own timing, not the news circles'. */
export const PLACE_PING_MS = 6000;
/** How many rings it sends in that time. */
export const PLACE_PING_RINGS = 4;

/**
 * Where the ping's ring is, `elapsed` milliseconds after it began: the same
 * calm shape as a news circle's ring (grows quickly, slows, fades), four
 * times over; null once the ping is over.
 */
export function placePingAt(elapsed: number): { grow: number; alpha: number } | null {
  if (!(elapsed >= 0) || elapsed >= PLACE_PING_MS) return null;
  const period = PLACE_PING_MS / PLACE_PING_RINGS;
  return pingAt(((elapsed % period) / period) * PING_PERIOD_MS);
}

// ---------------------------------------------------------------- a place of its own goes by itself

/**
 * A place shown without a ship (from the search box, a typed position): after
 * its ping, its dot and name stay this long, then fade out over
 * PLACE_FADE_MS and are put away (added 4 December 2026: the owner's
 * "the ping on the map won't go away"). A ship's destination is not timed.
 */
export const PLACE_STAY_MS = 20000;
export const PLACE_FADE_MS = 1500;

/** When a place of its own is put away, in ms after its ping began; at once after its stay with reduced motion (no fade). */
export function placeGoneAfter(calm: boolean): number {
  return PLACE_PING_MS + PLACE_STAY_MS + (calm ? 0 : PLACE_FADE_MS);
}

/**
 * How opaque a place of its own is drawn, `elapsed` ms after its ping began:
 * 1 through the ping and the stay, then down to 0 over the fade (none with
 * reduced motion); 0 once it is gone.
 */
export function placeOpacityAt(elapsed: number, calm: boolean): number {
  if (!(elapsed >= 0)) return 1;
  if (elapsed >= placeGoneAfter(calm)) return 0;
  const fading = elapsed - PLACE_PING_MS - PLACE_STAY_MS;
  return fading <= 0 ? 1 : 1 - fading / PLACE_FADE_MS;
}
