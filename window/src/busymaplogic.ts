// Busy places on the map (docs/ARCHITECTURE.md, "Busy places on the map"): the rules of busymap.ts, which draws a
// soft ring at each of the ten busiest places of the News tab's "Busiest places", sized by its story count, and of
// the Watch button on each busiest place's row (ui/busiest.ts), which offers the place's box to Watched areas.
//
// Only a place's name, count, seriousness, point and box reach the map: never a headline or a publisher. The map's
// own reading of the answer (mapPlacesFromRaw) never reads the answer's `newest` at all.

import {
  BUSY_HOURS, BUSY_PLACES_AT_MOST, BUSY_SHOWN, countWords, isBusyKey, placeName, severityWords, theName,
} from "./busiestlogic";
import type { BusyPlace } from "./busiestlogic";
import { boxFromCorners, checkShape, NAME_MOST, ringOf, SPAN_LAT_MOST, SPAN_LON_MOST } from "./watchedareaslogic";
import type { Box, WireShape } from "./watchedareaslogic";

/** Rings on the map, at most: the places the Busiest list shows before "More places". */
export const RINGS_AT_MOST = BUSY_SHOWN;
/** The ring of the place with fewest stories, and of the busiest one (pixels, times the scale). */
export const RING_LEAST_PX = 14;
export const RING_MOST_PX = 44;
/** The soft glow round each ring, this much wider. */
export const GLOW_PX = 5;
/** Rings and glows are drawn while the zoom is below this; closer in only the count tags stay. */
export const RINGS_ZOOM_MOST = 7;
/** The tag's gap above its ring (pixels, times the scale). */
export const TAG_GAP_PX = 3;
/** The tag's letters: digits only. */
export const TAG_CHARACTERS = "0123456789";
/** A change of the news asks the engine again at most this often. */
export const NEWS_SPACING_MS = 15 * 1000;
/** The 24 hours slide on: asked again this often while the rings are on. */
export const AGAIN_MS = 60 * 1000;
/** After an ask that failed, or that came while the engine had not caught up. */
export const RETRY_MS = 4000;

/** The note of the Settings switch. */
export const BUSY_RINGS_NOTE = `Rings at the ten places with the most stories of the last ${BUSY_HOURS} hours, while News is on.`;
/** The Watch button of a busiest place's row. */
export const WATCH_WORDS = "Watch";
export const WATCH_TIP = "Watch this area";
export const watchLabel = (name: string): string => `${WATCH_TIP}: ${name}`;
/** Watched areas is busy with an area of its own: the offer waits. */
export const OFFER_BUSY_WORDS = "Finish the area you are drawing or naming first.";

/** A busiest place as the map holds it: no headline, no publisher, no kind (only whether it is a water). */
export interface MapPlace {
  key: string;
  /** As the engine names it (placeName gives it as shown). */
  name: string;
  waters: boolean;
  count: number;
  severity: 0 | 1 | 2 | 3;
  lat: number; lon: number;
  bbox: Box;
}

/** What a place's news is opened with (ui/busiest.ts openPlace). */
export type OpenablePlace = Pick<BusyPlace, "key" | "name" | "kind" | "lat" | "lon" | "bbox">;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const whole = (value: unknown): value is number => finite(value) && value >= 0 && Number.isInteger(value);
const NAME_AT_MOST = 80;
const nameLine = (value: unknown): string =>
  (typeof value === "string" ? value.slice(0, NAME_AT_MOST) : "").replace(/\s+/g, " ").trim();

/** One place of the answer as the map keeps it, by the busiest view's rules (busiestlogic.ts cleanPlace), or null. */
function mapPlaceOf(raw: unknown): MapPlace | null {
  if (typeof raw !== "object" || raw === null) return null;
  // Only these fields are read: never `newest` (a headline and its publisher).
  const { key, kind, count, press, official, severity, lat, lon, bbox } = raw as Record<string, unknown>;
  const name = nameLine((raw as Record<string, unknown>).name);
  if (!isBusyKey(key) || !name || (kind !== "country" && kind !== "waters")) return null;
  if (!whole(count) || !whole(press) || !whole(official) || press + official !== count) return null;
  if (severity !== 0 && severity !== 1 && severity !== 2 && severity !== 3) return null;
  if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(finite)) return null;
  const [west, south, east, north] = bbox as [number, number, number, number];
  if (south > north || Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) {
    return null;
  }
  return { key, name, waters: kind === "waters", count, severity, lat, lon, bbox: [west, south, east, north] };
}

/**
 * The places to ring, from GET /api/news/busiest as it came: the first RINGS_AT_MOST good places of the answer, in its
 * order (busiest first), a key twice left out. Null when it is no answer, or the engine has the layer off.
 */
export function mapPlacesFromRaw(raw: unknown): MapPlace[] | null {
  if (typeof raw !== "object" || raw === null) return null;
  const answer = raw as Record<string, unknown>;
  if (answer.on !== true) return null;
  const places: MapPlace[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(answer.places) ? answer.places : []) {
    if (seen.size === BUSY_PLACES_AT_MOST) break;
    const place = mapPlaceOf(one);
    if (!place || seen.has(place.key)) continue;
    seen.add(place.key);
    places.push(place);
  }
  return places.slice(0, RINGS_AT_MOST);
}

/** A map place as the busiest view opens it. */
export function openableOf(place: MapPlace): OpenablePlace {
  return { key: place.key, name: place.name, kind: place.waters ? "waters" : "country", lat: place.lat, lon: place.lon,
    bbox: place.bbox };
}

/** What the ring layers are built from: they are built again only when this changes. */
export function placesKey(places: readonly MapPlace[]): string {
  return JSON.stringify(places.map((place) => [place.key, place.count, place.lat, place.lon]));
}

/**
 * A ring's radius in pixels: RING_LEAST_PX for no stories up to RING_MOST_PX for the busiest (`most`), by the square
 * root, so that the ring's area follows the count. Equal counts, equal rings.
 */
export function ringPixels(count: number, most: number, scale = 1): number {
  const share = Math.max(0, Math.min(1, count / Math.max(1, most)));
  return scale * (RING_LEAST_PX + (RING_MOST_PX - RING_LEAST_PX) * Math.sqrt(share));
}

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

/** The rings' colours: one violet for every ring (the news circles keep the colours of seriousness). */
export interface RingColours {
  line: Rgba; fill: Rgba; glow: Rgba;
  /** The ring of the place whose news is on show. */
  chosen: Rgba;
  tag: Rgba; tagText: Rgba;
}

const DARK_VIOLET: Rgb = [196, 181, 253];
const LIGHT_VIOLET: Rgb = [109, 40, 217];
const INK: Rgb = [16, 20, 28];
const WHITE: Rgb = [255, 255, 255];

/** On a dark map a pale violet, on a light map a deep one; the tag's words in the most readable of dark and white. */
export function ringColours(onLight: boolean): RingColours {
  const violet = onLight ? LIGHT_VIOLET : DARK_VIOLET;
  const text = onLight ? WHITE : INK;
  return {
    line: [...violet, onLight ? 170 : 150], fill: [...violet, onLight ? 22 : 26], glow: [...violet, 60],
    chosen: [...violet, 230], tag: [...violet, 255], tagText: [...text, 255],
  };
}

const linear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: readonly number[]): number =>
  0.2126 * linear(r ?? 0) + 0.7152 * linear(g ?? 0) + 0.0722 * linear(b ?? 0);

/** The contrast of two colours, as WCAG reckons it (1 to 21). */
export function contrastOf(a: readonly number[], b: readonly number[]): number {
  const one = luminance(a), two = luminance(b);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

/** The hover card's line under the name: "3 stories in the last 24 hours, most serious a warning." */
export function hoverLine(place: Pick<MapPlace, "count" | "severity">): string {
  return `${countWords(place.count)} in the last ${BUSY_HOURS} hours, ${severityWords(place.severity)}.`;
}

/** What the hover card is told of a ring's tag (x, y in page pixels): its name and words. Never a headline. */
export interface BusyHover { key: string; x: number; y: number; name: string; words: string }

/** The "busy:hover" of a place's tag under the pointer: its name, count and how serious its most serious story is. */
export function hoverOf(place: MapPlace, x: number, y: number): BusyHover {
  return { key: place.key, x, y, name: shownName(place), words: hoverLine(place) };
}

/** When the map may ask again after a change of the news: now (0), or after this many milliseconds. */
export function newsAskWait(lastAskAt: number, now: number): number {
  return Math.max(0, lastAskAt + NEWS_SPACING_MS - now);
}

/** The place's name as shown: a rough sea area without its "(approximate area)". */
export function shownName(place: Pick<MapPlace, "name" | "waters">): string {
  return placeName({ name: place.name, kind: place.waters ? "waters" : "country" });
}

const ROUND = 1000;
const floor3 = (value: number): number => Math.floor(value * ROUND + 1e-9) / ROUND;
const ceil3 = (value: number): number => Math.ceil(value * ROUND - 1e-9) / ROUND;
/** A box this close to a pole touches it. */
const POLE_NEAR = 1e-6;

/** Keeps a window `most` wide round `middle`, inside low..high. */
function windowOf(low: number, high: number, middle: number, most: number): [number, number] {
  const start = Math.max(low, Math.min(middle - most / 2, high - most));
  return [start, start + most];
}

/** Whether a place's box touches the North or South Pole (no watched area may). */
export function touchesPole(bbox: Box): boolean {
  return bbox[1] <= -90 + POLE_NEAR || bbox[3] >= 90 - POLE_NEAR;
}

/** A tiny place's box (Vatican City, Monaco) is grown round its middle to at least this many degrees a side. */
export const WATCH_SIDE_LEAST = 0.2;

/** Why a busiest place's box cannot be offered as it is. */
export type WatchRefusal = "pole" | "large" | "small";

type Watchable = Pick<MapPlace, "lat" | "lon" | "bbox">;
type WatchBox = { shape: WireShape & { box: Box }; cut: boolean };

/** Keeps at least `least` round the middle of low..high. */
function grownOf(low: number, high: number, least: number): [number, number] {
  if (high - low >= least) return [low, high];
  const middle = (low + high) / 2;
  return [middle - least / 2, middle + least / 2];
}

function watchOf(place: Watchable): WatchBox | { refused: WatchRefusal } {
  const [west0, south0, east0, north0] = place.bbox;
  if (![west0, south0, east0, north0, place.lat, place.lon].every(finite)) return { refused: "large" };
  if (touchesPole(place.bbox)) return { refused: "pole" };
  let west = west0, east = east0 < west0 ? east0 + 360 : east0;
  let south = south0, north = north0;
  let cut = false;
  // A tiny place: a box round it, so that news close by counts too (a watched area may be no smaller than 0.01).
  [west, east] = grownOf(west, east, WATCH_SIDE_LEAST);
  [south, north] = grownOf(south, north, WATCH_SIDE_LEAST);
  if (touchesPole([west, south, east, north])) return { refused: "pole" };
  const wideMost = SPAN_LON_MOST - 0.5, tallMost = SPAN_LAT_MOST - 0.5;
  if (east - west > wideMost) {
    // The point in the box's own longitudes (east of the 180 degree line when the box spans it).
    const lon = place.lon < west ? place.lon + 360 : place.lon;
    [west, east] = windowOf(west, east, lon, wideMost);
    cut = true;
  }
  if (north - south > tallMost) {
    [south, north] = windowOf(south, north, place.lat, tallMost);
    cut = true;
  }
  const made = boxFromCorners({ u: floor3(west), lat: Math.max(-90, floor3(south)) },
    { u: ceil3(east), lat: Math.min(90, ceil3(north)) });
  if (!made.box) return { refused: made.why };
  const box = made.box;
  const wrong = checkShape(ringOf({ box }).slice(0, -1));
  if (wrong) return { refused: wrong === "pole" || wrong === "small" ? wrong : "large" };
  return { shape: { box }, cut };
}

/**
 * The box a busiest place's Watch button offers: its own box (across the 180 degree line too), grown round its middle
 * where it is smaller than WATCH_SIDE_LEAST, cut to a window round its point where it is wider or taller than a
 * watched area may be, rounded outward to 3 places. `cut`: it was cut. Null when it touches a pole or Watched areas
 * would refuse it.
 */
export function watchBoxOf(place: Watchable): WatchBox | null {
  const made = watchOf(place);
  return "refused" in made ? null : made;
}

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** Why a busiest place cannot be watched as it is. */
export function watchRefusedWords(place: Pick<MapPlace, "name" | "waters">, why: WatchRefusal): string {
  const called = capital(theName(shownName(place), place.waters ? "waters" : "country"));
  if (why === "pole") {
    return `${called} reaches a pole, so it cannot be watched as one area. Draw a part of it in Watched areas instead.`;
  }
  if (why === "small") {
    return `${called} is too small to watch as one area. Draw an area round it in Watched areas instead.`;
  }
  return `${called} is too large to watch as one area. Draw a part of it in Watched areas instead.`;
}

/** What the naming step says of an offered place's area. */
export function offerWords(place: Pick<MapPlace, "name" | "waters">, cut: boolean): string {
  if (place.waters) {
    return "Only the waters near its point are watched. To watch the whole sea, draw a larger area.";
  }
  const words = `The area is the box round ${theName(shownName(place), "country")}, so news close by counts too.`;
  return cut ? `${words} Only its middle part fits.` : words;
}

/** What a busiest place's Watch button does: offers its name and box to Watched areas, or says why it cannot. */
export type WatchAction = { offer: { name: string; shape: WireShape; hint: string } } | { refused: string };

export function watchActionOf(place: Pick<MapPlace, "name" | "waters" | "lat" | "lon" | "bbox">): WatchAction {
  const made = watchOf(place);
  if ("refused" in made) return { refused: watchRefusedWords(place, made.refused) };
  return { offer: { name: shownName(place).slice(0, NAME_MOST), shape: made.shape, hint: offerWords(place, made.cut) } };
}
