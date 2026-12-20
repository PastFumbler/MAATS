// Favourites, part 2 (docs/ARCHITECTURE.md, "Favourites (part 2)"): one favourite's trips and track, checked
// (the engine's answers are untrusted), and every word the Favourites list shows for them. No DOM here:
// ui/favouritetrips.ts draws the list's part and favouritetrack.ts the map's.
//
// Times are UTC seconds since 1970 everywhere; only the words show them in the PC's own time. A plane hidden at
// its owner's request has no trips and no track: the engine answers only that it is hidden, and anything sent
// all the same is dropped here.

import { latitude, longitude } from "./ui/format";

export type TripKind = "stay" | "voyage" | "flight";
export interface TripEnd { lat: number; lon: number; name: string | null }
export interface Trip {
  kind: TripKind;
  start: number;
  end: number;
  from: TripEnd | null;
  to: TripEnd | null;
  at: TripEnd | null;
  km: number;
  maxAltFt: number | null;
  /** Part of it was not seen (a gap in what was recorded). */
  gap: boolean;
  /** What was recorded ends in it: still there, or still under way, when last seen. */
  ongoing: boolean;
}
/** GET /api/favourites/<id>/trips, checked. */
export interface FavTrips { id: string; kind: "ship" | "plane"; hidden: boolean; total: number; named: boolean; trips: Trip[] }
/** One point of the track: [t, lon, lat] (lon first, as the map takes it). */
export type TrackPoint = [number, number, number];
/** GET /api/favourites/<id>/path, checked. */
export interface FavPath {
  id: string; kind: "ship" | "plane"; hidden: boolean; total: number; gapS: number; points: TrackPoint[];
}
/** What the map draws (bus "favourites:track"): the seen pieces, the gaps between them, and the date labels. */
export interface TrackShow {
  id: string;
  pieces: [number, number][][];
  gaps: [number, number][][];
  labels: { at: [number, number]; text: string }[];
  ends: [number, number][];
  bbox: [number, number, number, number] | null;
  /** Only one trip's part ([from, to], UTC seconds), or the whole track (null). */
  part: [number, number] | null;
  points: number;
}

/** The most trips asked for and shown. */
export const TRIPS_ASKED = 100;
/** The most date labels on the track. */
export const LABELS_MOST = 10;
/** Two labels are never closer than the track's size divided by this (the days of a port stay share one). */
export const LABEL_SPACING = 40;
/** The steps between date labels, in seconds (the smallest that keeps them to LABELS_MOST). */
export const LABEL_STEPS = [3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 28 * 86400,
  91 * 86400] as const;

export const TRIPS_BUTTON_TIP = "Trips and track: where it went, worked out from its recorded positions";
export const BACK_WORDS = "All favourites";
export const SHOW_TRACK_WORDS = "Show track";
export const HIDE_TRACK_WORDS = "Hide track";
export const TRACK_TIP = "Draw its recorded positions on the map, with dates along the way";
export const LOADING_WORDS = "Working out its trips…";
export const NO_TRIPS_WORDS = {
  ship: "No voyages or port stays worked out yet: there are not enough recorded positions.",
  plane: "No flights worked out yet: there are not enough recorded positions.",
} as const;
export const HIDDEN_WORDS = "Hidden at its owner's request: nothing about it is recorded, so there are no trips, no "
  + "track and nothing to export.";
export const FAILED_WORDS = "Its trips could not be worked out just now. Try again in a moment.";
export const NO_PLACES_WORDS = "Places are shown as points: the place lists are not on this PC (Settings, Data).";
export const TRIPS_NOTE_WORDS = "Worked out from what the app recorded while it ran: a part not seen is a gap in "
  + "that record. Place names are the nearest port, airport or town in the place lists on this PC.";
export const TRACK_EMPTY_WORDS = "Nothing recorded in that time.";
export const EXPORT_HEAD_WORDS = "Save as a file";
export const EXPORT_WHAT_WORDS = { path: "Positions", trips: "Trips" } as const;
export const EXPORT_CSV_WORDS = "CSV…";
export const EXPORT_GPX_WORDS = "GPX…";
export const EXPORT_CSV_TIP = "Save as CSV (opens in a spreadsheet), in a place you choose";
export const EXPORT_GPX_TIP = "Save as GPX (opens in map and GPS programs), in a place you choose";
export const EXPORT_WAIT_WORDS = "Choose where to save the file in the Save box.";
export const EXPORT_CANCELLED_WORDS = "Not exported: the Save box was closed.";
export const EXPORT_ODD_WORDS = "The engine's answer could not be read.";

export type ExportWhat = keyof typeof EXPORT_WHAT_WORDS;
export type ExportFormat = "csv" | "gpx";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const figure = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const utc = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value > 0 && value < 2 ** 40;
const whole = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value >= 0 && value <= 1e9;
const KINDS: readonly TripKind[] = ["stay", "voyage", "flight"];

function text(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  const plain = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, most);
  return plain === "" ? null : plain;
}

function cleanEnd(raw: unknown): TripEnd | null {
  if (!isObject(raw) || !finite(raw.lat) || !finite(raw.lon)) return null;
  if (raw.lat < -90 || raw.lat > 90 || raw.lon < -180 || raw.lon > 180) return null;
  return { lat: raw.lat, lon: raw.lon, name: text(raw.name, 120) };
}

function cleanTrip(raw: unknown, kind: "ship" | "plane"): Trip | null {
  if (!isObject(raw) || !(KINDS as readonly unknown[]).includes(raw.kind)) return null;
  const tripKind = raw.kind as TripKind;
  if ((tripKind === "flight") !== (kind === "plane")) return null;
  if (!utc(raw.start) || !utc(raw.end) || raw.end < raw.start) return null;
  const at = tripKind === "stay" ? cleanEnd(raw.at) : null;
  if (tripKind === "stay" && at === null) return null;
  return {
    kind: tripKind, start: raw.start, end: raw.end,
    from: tripKind === "stay" ? null : cleanEnd(raw.from), to: tripKind === "stay" ? null : cleanEnd(raw.to), at,
    km: finite(raw.km) && raw.km >= 0 && raw.km < 1e6 ? raw.km : 0,
    maxAltFt: tripKind === "flight" && finite(raw.max_alt_ft) && raw.max_alt_ft >= 0 && raw.max_alt_ft < 2e5
      ? Math.round(raw.max_alt_ft) : null,
    gap: raw.gap === true, ongoing: raw.ongoing === true,
  };
}

/** GET /api/favourites/<id>/trips, checked against the id asked; null when it is not the contract's shape. */
export function cleanTrips(raw: unknown, id: string): FavTrips | null {
  if (!isObject(raw) || raw.id !== id || (raw.kind !== "ship" && raw.kind !== "plane")) return null;
  if (raw.kind !== (id.startsWith("s:") ? "ship" : "plane")) return null;
  const kind = raw.kind;
  const hidden = raw.hidden === true;
  const trips = hidden || !Array.isArray(raw.trips) ? []
    : raw.trips.slice(0, 500).map((one) => cleanTrip(one, kind)).filter((one): one is Trip => one !== null);
  trips.sort((a, b) => b.start - a.start || b.end - a.end);
  return { id, kind, hidden, total: hidden ? 0 : whole(raw.total) ? raw.total : trips.length, named: raw.named === true, trips };
}

/** GET /api/favourites/<id>/path, checked; points out of order or with no place are left out. */
export function cleanPath(raw: unknown, id: string): FavPath | null {
  if (!isObject(raw) || raw.id !== id || (raw.kind !== "ship" && raw.kind !== "plane")) return null;
  const hidden = raw.hidden === true;
  const points: TrackPoint[] = [];
  if (!hidden && Array.isArray(raw.points)) {
    let last = 0;
    for (const one of raw.points.slice(0, 5000)) {
      if (!Array.isArray(one) || !utc(one[0]) || !finite(one[1]) || !finite(one[2])) continue;
      const [t, lat, lon] = one as [number, number, number];
      if (t <= last || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
      points.push([t, lon, lat]);
      last = t;
    }
  }
  return {
    id, kind: raw.kind, hidden, points,
    total: hidden ? 0 : whole(raw.total) ? raw.total : points.length,
    gapS: finite(raw.gap_s) && raw.gap_s > 0 ? raw.gap_s : 6 * 3600,
  };
}

// ------------------------------------------------------------------ words

/** The PC's own offset from UTC at a time, in minutes (east positive). */
export function localOffset(t: number): number {
  return -new Date(t * 1000).getTimezoneOffset();
}

/** "14 Dec 09:05" (or "14 Dec" with `day`) in the PC's own time (`offset`: minutes east of UTC). */
export function whenWords(t: number, offset = localOffset(t), day = false): string {
  const date = new Date((t + offset * 60) * 1000);
  const words = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  if (day) return words;
  return `${words} ${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
}

/** "3 d 4 h", "5 h 20 min", "12 min". */
export function spanWords(seconds: number): string {
  const all = Math.max(0, Math.round(seconds / 60));
  const days = Math.floor(all / 1440), hours = Math.floor((all % 1440) / 60), minutes = all % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${minutes} min`;
}

/** A place: its name, else its point in the window's usual words. */
export function placeWords(end: TripEnd): string {
  return end.name ?? `${latitude(end.lat)}, ${longitude(end.lon)}`;
}

/** A trip's first line: "Stay near Port of Testhaven", "Voyage: A → B", "Flight: A → B". */
export function tripTitle(trip: Trip): string {
  if (trip.kind === "stay") return trip.at?.name ? `Stay near ${trip.at.name}` : `Stay at ${placeWords(trip.at!)}`;
  const flight = trip.kind === "flight";
  const from = trip.from ? placeWords(trip.from) : flight ? "Take-off not seen" : "Start not seen";
  const to = trip.to ? placeWords(trip.to)
    : trip.ongoing ? (flight ? "still in the air" : "still under way") : flight ? "landing not seen" : "end not seen";
  return `${flight ? "Flight" : "Voyage"}: ${from} → ${to}`;
}

/** A trip's second line: when, how long, how far (and how high), and what was not seen. */
export function tripDetail(trip: Trip, offset?: number): string {
  const sameDay = whenWords(trip.start, offset, true) === whenWords(trip.end, offset, true);
  const end = sameDay ? whenWords(trip.end, offset).split(" ").pop()! : whenWords(trip.end, offset);
  const parts = [`${whenWords(trip.start, offset)} – ${end}`, spanWords(trip.end - trip.start)];
  if (trip.kind !== "stay" && trip.km > 0) parts.push(`${figure.format(trip.km)} km`);
  if (trip.maxAltFt !== null) parts.push(`up to ${figure.format(trip.maxAltFt)} ft`);
  if (trip.ongoing) {
    parts.push(trip.kind === "stay" ? "still there when last seen"
      : trip.kind === "flight" ? "in the air when last seen" : "under way when last seen");
  }
  if (trip.gap) parts.push("part not seen");
  return parts.join(" · ");
}

/** What the trips' line says, when it says anything. */
export function tripsWords(trips: FavTrips | null, failed: boolean): string {
  if (failed || trips === null) return failed ? FAILED_WORDS : LOADING_WORDS;
  if (trips.hidden) return HIDDEN_WORDS;
  if (trips.trips.length === 0) return NO_TRIPS_WORDS[trips.kind];
  const shown = trips.trips.length;
  const count = trips.kind === "plane" ? `${shown} flight${shown === 1 ? "" : "s"}` : `${shown} trip${shown === 1 ? "" : "s"}`;
  const more = trips.total > shown ? ` (the newest ${shown} of ${figure.format(trips.total)})` : "";
  return `${count}, newest first${more}.${trips.named ? "" : ` ${NO_PLACES_WORDS}`}`;
}

/** The name of a row's trips button. */
export function tripsButtonWords(name: string): string {
  return `Trips and track of ${name}`;
}

/** The line under "Show track": how many positions are drawn, and between when. */
export function trackWords(path: FavPath | null, part: [number, number] | null, offset?: number): string {
  if (path === null) return "";
  if (path.hidden) return HIDDEN_WORDS;
  const firstPoint = path.points[0], lastPoint = path.points[path.points.length - 1];
  if (!firstPoint || !lastPoint) return TRACK_EMPTY_WORDS;
  const first = firstPoint[0], last = lastPoint[0];
  const count = path.total === 1 ? "1 position" : `${figure.format(path.total)} positions`;
  const thinned = path.total > path.points.length ? ` (${figure.format(path.points.length)} drawn)` : "";
  return `${part ? "This trip" : "Track"}: ${count}${thinned}, ${whenWords(first, offset, true)} – `
    + `${whenWords(last, offset, true)}.`;
}

/** The words for the engine's answer to one favourite's export; null when it is not the contract's shape. */
export function exportAnswerWords(what: ExportWhat, raw: unknown): string | null {
  if (!isObject(raw)) return null;
  if (raw.cancelled === true) return EXPORT_CANCELLED_WORDS;
  const count = what === "trips" ? raw.trips : raw.points;
  if (!whole(count)) return null;
  const noun = what === "trips" ? (count === 1 ? "trip" : "trips") : (count === 1 ? "position" : "positions");
  return `Exported ${figure.format(count)} ${noun}.`;
}

// ------------------------------------------------------------------ the track on the map

/** The track in pieces: a new piece after every gap longer than `gapS` (drawn apart, fainter, as not seen). */
export function trackPieces(points: readonly TrackPoint[], gapS: number): {
  pieces: [number, number][][]; gaps: [number, number][][];
} {
  const pieces: [number, number][][] = [];
  const gaps: [number, number][][] = [];
  let piece: [number, number][] = [];
  let before: TrackPoint | null = null;
  for (const point of points) {
    const at: [number, number] = [point[1], point[2]];
    if (before !== null && point[0] - before[0] > gapS) {
      pieces.push(piece);
      gaps.push([[before[1], before[2]], at]);
      piece = [];
    }
    piece.push(at);
    before = point;
  }
  if (piece.length) pieces.push(piece);
  // A piece of one point is drawn as a line from it to itself: a line needs two.
  return { pieces: pieces.map((one) => (one.length === 1 ? [...one, ...one] : one)), gaps };
}

/** The step between date labels: the smallest of LABEL_STEPS that keeps them to `most` over this time. */
export function labelStep(span: number, most = LABELS_MOST): number {
  return LABEL_STEPS.find((step) => span / step <= most) ?? LABEL_STEPS[LABEL_STEPS.length - 1]!;
}

/**
 * Date labels along the track: at the first point after each step's boundary (local midnights for a day or
 * more, else whole hours), each with that point's own time ("14 Dec", or "14 Dec 15:00" for steps under a day),
 * so that a boundary that falls in a gap labels the first point after it truthfully. None closer to another than
 * the track's size / LABEL_SPACING.
 */
export function dateLabels(points: readonly TrackPoint[], offset?: number, most = LABELS_MOST):
  { at: [number, number]; text: string }[] {
  const firstPoint = points[0], lastPoint = points[points.length - 1];
  if (points.length < 2 || !firstPoint || !lastPoint) return [];
  const first = firstPoint[0], last = lastPoint[0];
  const step = labelStep(last - first, most);
  const shift = (t: number): number => t + (offset ?? localOffset(t)) * 60;
  const labels: { at: [number, number]; text: string }[] = [];
  const box = trackBox(points);
  const spacing = box ? Math.max(box[2] - box[0], box[3] - box[1], 0) / LABEL_SPACING + 1e-6 : 0;
  let index = 0;
  let boundary = Math.ceil(shift(first) / step) * step;
  while (labels.length < most) {
    while (index < points.length && shift(points[index]![0]) < boundary) index++;
    const point = points[index];
    if (!point) break;
    // Where it lay still (a port stay), the days would pile up on one spot: only the first is written there.
    const near = labels.some((one) => Math.hypot(one.at[0] - point[1], one.at[1] - point[2]) < spacing);
    if (!near) labels.push({ at: [point[1], point[2]], text: whenWords(point[0], offset, step >= 86400) });
    boundary = Math.floor(shift(point[0]) / step) * step + step;
  }
  return labels;
}

/** [west, south, east, north] round the points; null for none. (A track across the 180° line: the whole width.) */
export function trackBox(points: readonly TrackPoint[]): [number, number, number, number] | null {
  if (points.length === 0) return null;
  let west = 180, east = -180, south = 90, north = -90;
  for (const [, lon, lat] of points) {
    west = Math.min(west, lon); east = Math.max(east, lon);
    south = Math.min(south, lat); north = Math.max(north, lat);
  }
  return [west, south, east, north];
}

/** Everything the map draws for a track. */
export function trackShow(path: FavPath, part: [number, number] | null, offset?: number): TrackShow {
  const { pieces, gaps } = trackPieces(path.points, path.gapS);
  const points = path.points;
  const first = points[0], last = points[points.length - 1];
  return {
    id: path.id, pieces, gaps, labels: dateLabels(points, offset),
    ends: first && last ? [[first[1], first[2]], [last[1], last[2]]] : [],
    bbox: trackBox(points), part, points: points.length,
  };
}
