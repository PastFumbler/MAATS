// The outline of a race's track (docs/ARCHITECTURE.md, "Races", "Track
// outlines"): what the window works out about it, plain reckoning with no
// page, tested without a browser. The engine finds the shape (f1-circuits,
// OpenStreetMap, or none); the window checks what it was sent, puts a track
// that crosses the 180 degree line together, works out the box to fly to,
// and writes the race form's one line about it.

import type { RaceTrack, RaceTrackState } from "./protocol";

/** The form's line: "loading" while the engine is asked, then what it found. */
export type TrackLineState = "loading" | RaceTrackState;

/** At most this many points in the main line, pieces in `extra`, and points in all of `extra`. */
export const TRACK_POINTS_AT_MOST = 20_000;
export const EXTRA_PIECES_AT_MOST = 300;
export const EXTRA_POINTS_AT_MOST = 40_000;
/** The flight to a track: never further out than this, never closer in than that. */
export const TRACK_ZOOM_LEAST = 11;
export const TRACK_ZOOM_MOST = 15;

const ID = /^r:[a-z0-9-]{1,24}:[a-z0-9-]{1,48}$/;
const STATES: readonly RaceTrackState[] = ["found", "none", "rally", "failed"];
const SOURCES: readonly NonNullable<RaceTrack["source"]>[] = ["f1-circuits", "osm", "test"];

type LonLat = [number, number];

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** One [lon, lat] pair, or null. */
function pointOf(raw: unknown): LonLat | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [lon, lat] = raw as unknown[];
  if (!finite(lon) || !finite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
  return [lon, lat];
}

/** A line of two points or more, every one good, at most `atMost`; else null (a line is never mended). */
function lineOf(raw: unknown, atMost: number): LonLat[] | null {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > atMost) return null;
  const line: LonLat[] = [];
  for (const one of raw) {
    const point = pointOf(one);
    if (!point) return null;
    line.push(point);
  }
  return line;
}

/** One plain line of text: control characters out, white space folded, at most `atMost` characters. */
function plain(value: unknown, atMost: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, atMost);
  return text || null;
}

/**
 * The engine's answer for race `id`, checked once more; null when it is not
 * an answer for that race at all. A "found" with nothing left to draw is read
 * as "none". The lines come back put together across the 180 degree line
 * (joinAcross) and `bbox` is worked out here: the main line and what lies near it (fitBox).
 */
export function cleanTrack(raw: unknown, id: string): RaceTrack | null {
  if (typeof raw !== "object" || raw === null || !ID.test(id)) return null;
  const row = raw as Record<string, unknown>;
  if (row.id !== id || !STATES.includes(row.state as RaceTrackState)) return null;
  const none: RaceTrack = {
    id, state: row.state as RaceTrackState, source: null, name: null, main: null, extra: [], start: null, bbox: null,
  };
  if (row.state !== "found") return none;
  const main = lineOf(row.main, TRACK_POINTS_AT_MOST);
  const extra: LonLat[][] = [];
  let points = 0;
  for (const piece of (Array.isArray(row.extra) ? row.extra : []).slice(0, EXTRA_PIECES_AT_MOST)) {
    const line = lineOf(piece, EXTRA_POINTS_AT_MOST);
    if (!line) continue;
    if (points + line.length > EXTRA_POINTS_AT_MOST) break;
    points += line.length;
    extra.push(line);
  }
  if (!main && extra.length === 0) return { ...none, state: "none" };
  const joined = joinAcross([main ?? [], ...extra]);
  const pieces = joined.slice(1);
  const reference = joined.find((line) => line.length > 0)?.[0];
  const given = pointOf(row.start);
  // The start/finish on the same side of the 180 degree line as the track.
  const start: LonLat | null = given && reference
    ? [given[0] + 360 * Math.round((reference[0] - given[0]) / 360), given[1]] : given;
  return {
    id, state: "found",
    source: SOURCES.includes(row.source as NonNullable<RaceTrack["source"]>) ? row.source as RaceTrack["source"] : null,
    name: plain(row.name, 80),
    main: main ? joined[0]! : null,
    extra: pieces,
    start,
    bbox: main ? fitBox(joined[0]!, pieces) : boxOf(pieces),
  };
}

/** The other pieces' points this near the main line are fitted with it; further ones are drawn, not fitted. */
export const EXTRA_FIT_KM = 2;

/**
 * The box to fly to, of lines already put together: the main line's, widened
 * only by the points of the other pieces within EXTRA_FIT_KM of it (one long
 * raceway passing by would otherwise make the track small and off-centre).
 */
export function fitBox(
  main: readonly LonLat[], extra: readonly (readonly LonLat[])[],
): [number, number, number, number] | null {
  const box = boxOf([main]);
  if (!box) return boxOf(extra);
  const [west, south, east, north] = box;
  const latPad = EXTRA_FIT_KM / 110.57;
  const lonPad = EXTRA_FIT_KM / (111.32 * Math.max(0.01, Math.cos(((south + north) / 2) * Math.PI / 180)));
  const near = extra.flatMap((line) => line.filter(([lon, lat]) =>
    lon >= west - lonPad && lon <= east + lonPad && lat >= south - latPad && lat <= north + latPad));
  return boxOf([main, near]);
}

/**
 * The lines put together across the 180 degree line: every longitude moved by
 * whole turns to lie within 180 degrees of the first point,
 * then all of them moved by one turn when the middle of their box would lie
 * outside -180..180, so that the map, whose middle is always within, has them in view.
 */
export function joinAcross(lines: readonly (readonly LonLat[])[]): LonLat[][] {
  const first = lines.find((line) => line.length > 0)?.[0];
  if (!first) return lines.map((line) => [...line]);
  const reference = first[0];
  const unwrapped = lines.map((line) => line.map(([lon, lat]): LonLat =>
    [lon + 360 * Math.round((reference - lon) / 360), lat]));
  const box = boxOf(unwrapped);
  if (!box) return unwrapped;
  const middle = (box[0] + box[2]) / 2;
  const turn = middle > 180 ? -360 : middle < -180 ? 360 : 0;
  return turn === 0 ? unwrapped : unwrapped.map((line) => line.map(([lon, lat]): LonLat => [lon + turn, lat]));
}

/** [west, south, east, north] of lines already put together (east may pass 180), or null. */
export function boxOf(lines: readonly (readonly LonLat[])[]): [number, number, number, number] | null {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const line of lines) {
    for (const [lon, lat] of line) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
  }
  return Number.isFinite(west) ? [west, south, east, north] : null;
}

/** The zoom to fly to, from the zoom that fits the box: 11 to 15. */
export function trackZoom(fits: number): number {
  if (!Number.isFinite(fits)) return TRACK_ZOOM_MOST;
  return Math.min(TRACK_ZOOM_MOST, Math.max(TRACK_ZOOM_LEAST, fits));
}

export const TRACK_LOADING_WORDS = "Looking for the track outline…";
export const TRACK_NONE_WORDS = "No track outline available.";
export const TRACK_RALLY_WORDS = "No track outline: a rally runs on many road stages around its base town.";
export const TRACK_FAILED_WORDS =
  "No track outline available just now: it could not be downloaded. Click the flag again later to try once more.";
export const TRACK_EXTRA_WORDS = " Thin lines: other parts of the track (pit lane, other layouts).";

/** The race form's line about the track (all plain text). */
export function trackWords(state: TrackLineState, track: RaceTrack | null): string {
  switch (state) {
    case "loading": return TRACK_LOADING_WORDS;
    case "none": return TRACK_NONE_WORDS;
    case "rally": return TRACK_RALLY_WORDS;
    case "failed": return TRACK_FAILED_WORDS;
    case "found": break;
  }
  const extra = track && track.extra.length ? TRACK_EXTRA_WORDS : "";
  switch (track?.source) {
    case "f1-circuits":
      return `Track outline on the map: the Formula 1 layout${track.name ? ` of ${track.name}` : ""}, from f1-circuits (MIT licence).${extra}`;
    case "osm":
      return `Track outline on the map, from OpenStreetMap (© OpenStreetMap contributors).${extra}`;
    case "test":
      return `Track outline on the map: a made-up test shape.${extra}`;
    default:
      return `Track outline on the map.${extra}`;
  }
}
