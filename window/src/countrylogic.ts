// Countries (docs/ARCHITECTURE.md, "Countries"): the page's own reckoning,
// pure, so that it can be tested without a browser (countrylogic.test.ts).
//
// - What arrives from GET /api/countries is checked here (cleanCountries).
// - The shapes are packed once into flat number lists (indexCountries), so
//   that finding the country under the pointer (countryAt) makes nothing new:
//   each part's box is tested first, and only a part whose box holds the
//   point is walked round (the even-odd rule, its holes included).
// - Natural Earth cuts every shape at the 180 degree line, and Antarctica's
//   along the pole: those straight edges are no border, and outlineLines
//   leaves them out of the outline drawn (a ring is still filled whole).
// - Which colours the outlines take on a look, where they lie among the
//   map's layers, and the Settings line's words.

import type { LayerSpecification } from "maplibre-gl";

import { wrapLon } from "./motion";
import type { CountriesAnswer, CountryShape } from "./protocol";
import { lightness } from "./wxlogic";

export type CountryLists = CountriesAnswer["lists"];
/** What the outlines are now: off, on their way, what the engine said, or "failed" (the engine could not be asked). */
export type CountriesState = "off" | "loading" | CountryLists | "failed";

const LISTS: readonly CountryLists[] = ["full", "fake", "none", "missing", "broken"];
const KEY = /^(?:[A-Z]{2}|A3:[A-Z0-9]{3})$/;
const CC = /^[A-Z]{2}$/;
const WIKIDATA = /^Q[1-9][0-9]{0,11}$/;
const NAME_AT_MOST = 80;
/**
 * A longitude this close to 180 is on the line: more than the engine's rounding step (0.001), so that a cut
 * whose points Natural Earth put a hair off the line (Fiji's, at 179.999219) is still a cut. The engine puts
 * such points on the line itself (engine/countries.py, ON_LINE); this is the same rule, for any answer.
 */
const ON_LINE = 0.0015;
const POLE = 89.99;

// ------------------------------------------------------------- what arrives

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A ring: an even list of at least four points, every one on the earth. Checked in place: never copied. */
function isRing(ring: unknown): ring is number[] {
  if (!Array.isArray(ring) || ring.length < 8 || ring.length % 2 !== 0) return false;
  for (let at = 0; at < ring.length; at += 2) {
    const lon = ring[at] as unknown, lat = ring[at + 1] as unknown;
    if (!finite(lon) || !finite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) return false;
  }
  return true;
}

function cleanShape(raw: unknown): CountryShape | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.key !== "string" || !KEY.test(c.key) || typeof c.name !== "string" || !Array.isArray(c.parts)) return null;
  const name = c.name.replace(/\s+/g, " ").trim().slice(0, NAME_AT_MOST);
  const label = c.label;
  if (name === "" || !Array.isArray(label) || !finite(label[0]) || !finite(label[1])
    || Math.abs(label[0]) > 180 || Math.abs(label[1]) > 90) return null;
  const parts: number[][][] = [];
  for (const part of c.parts) {
    // A part is kept with its outer ring; a broken hole is left out alone.
    if (!Array.isArray(part) || !isRing(part[0])) continue;
    parts.push((part as unknown[]).filter(isRing));
  }
  if (parts.length === 0) return null;
  const cc = typeof c.cc === "string" && CC.test(c.cc) ? c.cc : null;
  const wikidata = typeof c.wikidata === "string" && WIKIDATA.test(c.wikidata) ? c.wikidata : null;
  return { key: c.key, cc, name, label: [label[0], label[1]], wikidata, parts };
}

/** GET /api/countries, checked; null when it is no such answer. A country that is wrong is left out alone, a key seen before too. */
export function cleanCountries(raw: unknown): CountriesAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const a = raw as Record<string, unknown>;
  if (!(LISTS as readonly unknown[]).includes(a.lists) || !Array.isArray(a.countries)) return null;
  const seen = new Set<string>();
  const countries: CountryShape[] = [];
  for (const one of a.countries) {
    const shape = cleanShape(one);
    if (!shape || seen.has(shape.key)) continue;
    seen.add(shape.key);
    countries.push(shape);
  }
  return { lists: a.lists as CountryLists, countries };
}

// ------------------------------------------------------- the pointer's country

/** One country as the map needs it after the shapes are packed: no points. */
export interface CountryFacts { key: string; cc: string | null; name: string; label: [number, number] }

/**
 * Every shape packed into flat lists, built once: per part its country, its
 * box (west, south, east, north) and the range of its rings; per ring the
 * range of its points; the points themselves, longitude then latitude.
 */
export interface CountryIndex {
  readonly countries: readonly CountryFacts[];
  readonly partCountry: Int32Array;
  readonly partBox: Float64Array;
  /** Part p has the rings partRings[p] up to (not with) partRings[p + 1]. */
  readonly partRings: Int32Array;
  /** Ring r has the points ringStart[r] up to (not with) ringStart[r + 1]. */
  readonly ringStart: Int32Array;
  readonly coords: Float64Array;
}

export function indexCountries(shapes: readonly CountryShape[]): CountryIndex {
  let parts = 0, rings = 0, points = 0;
  for (const shape of shapes) {
    for (const part of shape.parts) {
      parts++;
      rings += part.length;
      for (const ring of part) points += ring.length / 2;
    }
  }
  const partCountry = new Int32Array(parts);
  const partBox = new Float64Array(parts * 4);
  const partRings = new Int32Array(parts + 1);
  const ringStart = new Int32Array(rings + 1);
  const coords = new Float64Array(points * 2);
  let p = 0, r = 0, at = 0;
  shapes.forEach((shape, country) => {
    for (const part of shape.parts) {
      partCountry[p] = country;
      partRings[p] = r;
      let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
      for (const ring of part) {
        ringStart[r++] = at / 2;
        for (let i = 0; i < ring.length; i += 2) {
          const lon = ring[i]!, lat = ring[i + 1]!;
          coords[at++] = lon;
          coords[at++] = lat;
          if (lon < west) west = lon;
          if (lon > east) east = lon;
          if (lat < south) south = lat;
          if (lat > north) north = lat;
        }
      }
      partBox.set([west, south, east, north], p * 4);
      p++;
    }
  });
  partRings[p] = r;
  ringStart[r] = at / 2;
  return {
    countries: shapes.map(({ key, cc, name, label }) => ({ key, cc, name, label })),
    partCountry, partBox, partRings, ringStart, coords,
  };
}

/**
 * The country at a point (its place in index.countries), or -1 for none.
 * Any longitude is taken (a world copy of the flat map is 360 degrees on).
 * No part crosses the 180 degree line, so no box needs to wrap.
 */
export function countryAt(index: CountryIndex, lonAny: number, lat: number): number {
  if (!Number.isFinite(lonAny) || !Number.isFinite(lat)) return -1;
  const lon = wrapLon(lonAny);
  const { partBox, partRings, ringStart, coords } = index;
  const parts = index.partCountry.length;
  for (let p = 0; p < parts; p++) {
    const box = p * 4;
    if (lon < partBox[box]! || lat < partBox[box + 1]! || lon > partBox[box + 2]! || lat > partBox[box + 3]!) continue;
    let inside = false;
    for (let r = partRings[p]!; r < partRings[p + 1]!; r++) {
      const first = ringStart[r]!, end = ringStart[r + 1]!;
      for (let i = first, j = end - 1; i < end; j = i++) {
        const xi = coords[i * 2]!, yi = coords[i * 2 + 1]!, xj = coords[j * 2]!, yj = coords[j * 2 + 1]!;
        if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) return index.partCountry[p]!;
  }
  return -1;
}

// ------------------------------------------------------------ what is drawn

/** An edge that is no border: along the 180 degree line (where Natural Earth cut the shape) or along a pole. */
export function isCut(lon1: number, lat1: number, lon2: number, lat2: number): boolean {
  return (Math.abs(Math.abs(lon1) - 180) < ON_LINE && Math.abs(Math.abs(lon2) - 180) < ON_LINE)
    || (Math.abs(lat1) >= POLE && Math.abs(lat2) >= POLE);
}

/**
 * A ring (flat [lon, lat, ...]) as the lines that are drawn of it: the whole
 * ring when no edge is a cut, else the runs between the cuts. A ring that
 * starts in the middle of a run is joined round its end, so that no line
 * breaks where the ring happens to start.
 */
export function outlineLines(ring: readonly number[]): [number, number][][] {
  const count = ring.length / 2;
  const cut = (i: number): boolean => isCut(ring[i * 2]!, ring[i * 2 + 1]!, ring[(i + 1) * 2]!, ring[(i + 1) * 2 + 1]!);
  let firstCut = -1;
  for (let i = 0; i < count - 1; i++) {
    if (cut(i)) {
      firstCut = i;
      break;
    }
  }
  const point = (i: number): [number, number] => [ring[i * 2]!, ring[i * 2 + 1]!];
  if (firstCut < 0) {
    const whole: [number, number][] = [];
    for (let i = 0; i < count; i++) whole.push(point(i));
    return [whole];
  }
  // Walk the edges from just after the first cut, all the way round (the ring is closed: its last point is its first).
  const lines: [number, number][][] = [];
  let line: [number, number][] = [];
  const edges = count - 1;
  for (let step = 1; step <= edges; step++) {
    const i = (firstCut + step) % edges;
    if (cut(i)) {
      if (line.length >= 2) lines.push(line);
      line = [];
      continue;
    }
    if (line.length === 0) line.push(point(i));
    line.push(point(i + 1));
  }
  if (line.length >= 2) lines.push(line);
  return lines;
}

/** Every country's outline, for the map's source: one MultiLineString each, without the cuts. Built once. */
export function outlineCollection(shapes: readonly CountryShape[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: shapes.map((shape) => ({
      type: "Feature", properties: { key: shape.key },
      geometry: { type: "MultiLineString", coordinates: shape.parts.flatMap((part) => part.flatMap(outlineLines)) },
    })),
  };
}

/** One country's polygons, for the map's small source of the country lit up or chosen. */
export function polygonOf(shape: CountryShape): GeoJSON.MultiPolygon {
  const pairs = (ring: readonly number[]): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < ring.length; i += 2) out.push([ring[i]!, ring[i + 1]!]);
    return out;
  };
  return { type: "MultiPolygon", coordinates: shape.parts.map((part) => part.map(pairs)) };
}

/**
 * Every country's polygons, for the map colours of the travel advice (tintlogic.ts): one MultiPolygon each, keyed as
 * the outlines. Built once, the first time the colours are wanted.
 */
export function areaCollection(shapes: readonly CountryShape[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: shapes.map((shape) => ({ type: "Feature", properties: { key: shape.key }, geometry: polygonOf(shape) })),
  };
}

/** The outlines' source and layers in the map's style, and the small source of the country lit up and the one chosen. */
export const OUTLINE_SOURCE = "countries-outlines";
export const MARK_SOURCE = "countries-marks";
export const COUNTRY_FILL = "countries-fill";
export const COUNTRY_LINE = "countries-line";
export const COUNTRY_CHOSEN = "countries-chosen";
export const COUNTRY_LAYERS = [COUNTRY_FILL, COUNTRY_LINE, COUNTRY_CHOSEN] as const;

/** The colours of a look: the outlines, the light fill under the pointer, and the chosen country's fill and edge. */
export interface CountryInk { line: string; lineOpacity: number; hover: string; chosen: string }

const HEX = /^#[0-9a-f]{6}$/i;
function mix(colour: string, toward: string, share: number): string {
  const part = (hex: string, at: number): number => parseInt(hex.slice(at, at + 2), 16);
  let out = "#";
  for (const at of [1, 3, 5]) {
    const value = Math.round(part(colour, at) + (part(toward, at) - part(colour, at)) * share);
    out += value.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * The colours of the outlines on a look, from the look's own style: its
 * border colour, made a little stronger (lighter on a dark land, darker on a
 * light one), so that the outlines belong to the look and still show; the
 * pointer's light fill pale on dark land and deep on light land; the chosen
 * country in the interface's amber (the selection ring's), deepened on light
 * land. A style without a street map (no map installed) gets a steel blue.
 * `earth` is the land's fill colour, `border` the look's country border
 * colour (either may be missing), `street` whether a street map is drawn.
 */
export function countryInk(earth: unknown, border: unknown, street: boolean): CountryInk {
  const light = (lightness(earth) ?? 0) > 0.5;
  const base = typeof border === "string" && HEX.test(border) ? border : light ? "#6b7480" : "#5b7894";
  return {
    line: mix(base, light ? "#000000" : "#ffffff", light ? 0.3 : 0.35),
    lineOpacity: street ? 0.7 : 0.85,
    hover: light ? "#123a66" : "#d6e8ff",
    chosen: light ? "#964e00" : "#ffb84d",
  };
}

/** How much the country under the pointer is tinted: barely, so the look stays as it is (the owner's choice). */
export const HOVER_OPACITY = 0.05;

/** A paint property of a layer of a style as built (undefined when the layer or the property is not there). */
export function paintOf(layers: readonly LayerSpecification[], id: string, property: string): unknown {
  const layer = layers.find((one) => one.id === id);
  return layer && "paint" in layer ? (layer.paint as Record<string, unknown> | undefined)?.[property] : undefined;
}

/**
 * The three layers: the fill of the country lit up and of the chosen one,
 * every outline, and the chosen one's edge on top. With a street map the
 * outlines grow fainter from zoom 4 to 7, where the map's own borders are
 * more exact (Natural Earth's 1:50 million lines would double them); with no
 * map installed they are the only borders and keep their strength.
 */
export function countryLayers(ink: CountryInk, streetMap: boolean): LayerSpecification[] {
  const role = ["get", "role"];
  const opacity = streetMap
    ? ["interpolate", ["linear"], ["zoom"], 4, ink.lineOpacity, 7, ink.lineOpacity * 0.4]
    : ink.lineOpacity;
  return [
    {
      id: COUNTRY_FILL, type: "fill", source: MARK_SOURCE,
      filter: ["in", role, ["literal", ["hover", "chosen"]]] as never,
      paint: {
        "fill-color": ["match", role, "chosen", ink.chosen, ink.hover] as never,
        "fill-opacity": ["match", role, "chosen", 0.22, HOVER_OPACITY] as never,
      },
    },
    {
      id: COUNTRY_LINE, type: "line", source: OUTLINE_SOURCE,
      layout: { "line-join": "round" },
      paint: {
        "line-color": ink.line, "line-opacity": opacity as never,
        "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.5, 4, 0.9, 8, 1.3] as never,
      },
    },
    {
      id: COUNTRY_CHOSEN, type: "line", source: MARK_SOURCE,
      filter: ["==", role, "chosen-edge"] as never,
      layout: { "line-join": "round" },
      paint: {
        "line-color": ink.chosen, "line-opacity": 0.95,
        "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.1, 6, 2] as never,
      },
    },
  ] as LayerSpecification[];
}

/**
 * Where the countries go in a style: above the weather colours, the night
 * side and the From satellites pictures (after the last of their layers), and
 * there directly before the volcanic ash areas, the hazards' warning outlines
 * or the airport outlines, else the first symbol
 * layer or border line: under the warnings, the borders and the names.
 * (wxBeforeLayer puts the weather colours and the night side under the
 * countries when these are there first.) Undefined: on top (the style of
 * "No map installed" has none of them).
 */
export function countriesBefore(layers: readonly { id: string; type: string }[]): string | undefined {
  let from = 0;
  layers.forEach((layer, at) => { if (/^(wxmap$|daynight-|space-)/.test(layer.id)) from = at + 1; });
  for (let at = from; at < layers.length; at++) {
    const layer = layers[at]!;
    if (/^(ash-areas|hazard-areas|infra-)/.test(layer.id) || layer.type === "symbol"
      || (layer.type === "line" && /^boundaries/.test(layer.id))) return layer.id;
  }
  return undefined;
}

// ------------------------------------------------------------ the pointer

/**
 * What the pointer means on the map, in this order: a ship or plane; else
 * whatever else of the fleet's overlay it is on (a news circle, a camera, a
 * hazard, a race, a port or airport); else, with nothing of the overlay
 * under it, the ground (the country there); else nothing (off the map).
 */
export type PointerMeans = "fleet" | "underlay" | "ground" | "nothing";
export function pointerMeans(on: { fleet: boolean; underlay: boolean; picked: boolean }, x: number, y: number): PointerMeans {
  if (on.fleet) return "fleet";
  if (on.underlay) return "underlay";
  if (on.picked || x < 0 || y < 0) return "nothing";
  return "ground";
}

/** A click on a country chooses it, unless it is the one chosen already; a click on no country changes nothing (Esc lets go). */
export function clickChooses(chosen: string | null, clicked: string | null): boolean {
  return clicked !== null && clicked !== chosen;
}

/** How long a click on a country waits for a second click (a double-click zooms, and chooses nothing). */
export const CLICK_WAIT_MS = 300;

/** A country chosen by a click: which click on bare map it was (counted), and what was chosen before it. */
export interface ClickChoice<T> {
  click: number;
  key: string;
  before: T | null;
}

/**
 * A double-click arrived: does it take back a choice already made? Windows lets the two clicks of a double-click
 * be up to half a second apart (its own setting, which the page cannot read), longer than the click waits; so the
 * first click of a slow double-click may have chosen its country already. It is taken back when that choice was
 * made by the click just before the double-click's second one (`clicks`: how many clicks on bare map so far, the
 * second one counted), and is still the one chosen (`chosen`). Then `before` is chosen again (or nothing).
 */
export function doubleTakesBack<T>(choice: ClickChoice<T> | null, clicks: number, chosen: string | null): boolean {
  return choice !== null && choice.click === clicks - 1 && choice.key === chosen;
}

// ------------------------------------------------------------ words

export const COUNTRIES_WORDS = "Every country's outline on the map. Point at a country to light it up; click it to "
  + "choose it, Esc lets go. A ship, a plane or anything else drawn on the map is clicked first. Key Y.";

/** The Settings line under the switch, and the map's note when the shapes are not there. */
export function countriesWords(state: CountriesState, count: number): string {
  switch (state) {
    case "off": return "";
    case "loading": return "Reading the country outlines…";
    case "full": return `${count} countries and territories, from Natural Earth (public domain).`;
    case "fake": return `${count} made-up countries (test data).`;
    case "none": return "Needs the place lists: download them in Settings, Data, Place lists.";
    case "missing": return "The place lists on this PC have no country outlines: download them again in Settings, Data, Place lists.";
    case "broken": return "The country outlines on this PC could not be read: download the place lists again in Settings, Data, Place lists.";
    case "failed": return "Could not read the country outlines. Tried again in a minute.";
  }
}

/** Said to a screen reader (and only to it) when a country is chosen or let go: the map alone shows it otherwise. */
export function countryHeard(chosen: { name: string } | null, before: { name: string } | null): string {
  if (chosen) return `${chosen.name} chosen. Esc lets it go.`;
  return before ? `${before.name} let go.` : "";
}

/** What the map's line says when the key Y switches the outlines on or off (the switch is in Settings, out of sight). */
export function countriesKeyWords(on: boolean): string {
  return on ? "Country outlines on. Key Y switches them off." : "Country outlines off.";
}

/** The shapes are not on this PC: the Settings line points to the place lists, and offers to open the Data tab. */
export function needsLists(state: CountriesState): boolean {
  return state === "none" || state === "missing" || state === "broken";
}
