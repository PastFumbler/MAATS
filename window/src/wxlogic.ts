// The plain rules of the weather maps (docs/ARCHITECTURE.md, "Weather maps"):
// checking what the engine says, which switches are on, where the colour map
// goes in a map style, the legend in the user's units, and the card's words.
// Tested without a browser in wxlogic.test.ts. (The wind lines' own rules are
// in windlogic.ts.)

import type { Layers, Projection, Settings } from "./protocol";

/** The forecast's colour maps (the engine's tiles). */
export type WxLayer = "temperature" | "rain";
export const WX_LAYERS: readonly WxLayer[] = ["temperature", "rain"];
/** Every forecast switch: the colour maps and the wind (numbers for the page's moving lines). */
export type WxField = WxLayer | "wind";
export const WX_FIELDS: readonly WxField[] = ["temperature", "rain", "wind"];
/** What the map's one colour layer draws: a forecast colour map, or the rain radar. */
export type WxColour = WxLayer | "radar";
/** The Rain switch's two views: the forecast (NOAA GFS) or the radar (RainViewer). */
export type RainView = "forecast" | "radar";

export interface WxLayerState {
  on: boolean; loading: boolean;
  /** The forecast hour shown, its time (Unix seconds) and the tile address; null while none is ready. */
  hour: number | null; valid: number | null; tiles: string | null;
  /** The wind's numbers (GET /api/wx/field/wind/<run>/<hour>); null for the colour maps, and while none is ready. */
  field: string | null;
  /** The forecast hours of the run in use on this PC. */
  saved: number[];
  /** What is wrong with the step chosen: NOAA has not published it yet, or sent it in a form that cannot be read. */
  problem: "missing" | "unreadable" | null;
  /** When a missing step is asked for again (Unix seconds). */
  again: number | null;
}
export interface WxStep { ahead: number; hour: number; valid: number; }
export interface WxLegend { unit: string; stops: [number, string][]; }

/** The rain radar (RADAR inside WXMAPS): RainViewer's newest frame, through the engine. */
export interface WxRadar {
  on: boolean;
  /** The newest frame's time (Unix seconds) and its picture address; null while there is none. */
  frame: number | null; tiles: string | null;
  maxzoom: number;
  /** How many frames RainViewer's index holds (0: no radar right now). */
  frames: number;
  loading: boolean;
  /** When the index was last read (Unix seconds). */
  fetched: number | null;
  trouble: string | null; retry_at: number | null;
  credit: string; link: string;
}

/** The WXMAPS shape of GET /api/wx and the "wxmaps" message. */
export interface WxMaps {
  on: boolean; rev: number;
  run: string | null; run_at: number | null;
  ahead: number; now: number | null; steps: WxStep[];
  layers: Record<WxField, WxLayerState>;
  fetched: number | null; offline: boolean; maxzoom: number;
  /** The words of the last failure while it lasts ("NOAA could not be reached"), and when NOAA is asked again. */
  trouble: string | null; retry_at: number | null;
  legends: Record<WxLayer, WxLegend>;
  credit: string; link: string;
  radar: WxRadar;
}

/** The slider: "now" and 16 steps of 3 hours after it. */
export const AHEAD_STEP = 3;
export const AHEAD_MOST = 48;
export const OPACITY_LEAST = 20;
export const OPACITY_MOST = 100;
export const OPACITY_DEFAULT = 60;
/** The source and the layer the map draws the colours with. */
export const WX_SOURCE = "wxmap";
export const WX_LAYER_ID = "wxmap";
/** RainViewer's pictures stop at zoom 7: the map enlarges those beyond. */
export const RADAR_MAXZOOM = 7;
export const TEST_WORDS = "Test data: made up by Planeteer - MAATS, from nobody.";

const OFF_LAYER: WxLayerState = {
  on: false, loading: false, hour: null, valid: null, tiles: null, field: null, saved: [], problem: null, again: null,
};

export const NO_RADAR: WxRadar = {
  on: false, frame: null, tiles: null, maxzoom: RADAR_MAXZOOM, frames: 0, loading: false, fetched: null,
  trouble: null, retry_at: null, credit: "", link: "",
};

const offLayers = (): Record<WxField, WxLayerState> =>
  ({ temperature: { ...OFF_LAYER }, rain: { ...OFF_LAYER }, wind: { ...OFF_LAYER } });

export const NO_WX: WxMaps = {
  on: false, rev: 0, run: null, run_at: null, ahead: 0, now: null, steps: [],
  layers: offLayers(),
  fetched: null, offline: false, maxzoom: 5, trouble: null, retry_at: null,
  legends: { temperature: { unit: "°C", stops: [] }, rain: { unit: "mm/h", stops: [] } },
  credit: "", link: "", radar: { ...NO_RADAR },
};

const TILES = /^\/wx\/map\/(temperature|rain)\/\d{10}\/\d{1,3}\/\{z\}\/\{x\}\/\{y\}\.png$/;
const FIELD = /^\/api\/wx\/field\/wind\/\d{10}\/\d{1,3}$/;
const RADAR_TILES = /^\/wx\/radar\/\d{10}\/\{z\}\/\{x\}\/\{y\}\.png$/;
const LINK = /^https:\/\/[^\s"<>]+$/;
const COLOUR = /^#[0-9a-f]{6}$/i;
const RUN = /^\d{10}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const number = (value: unknown): number | null =>
  (typeof value === "number" && Number.isFinite(value) ? value : null);
const whole = (value: unknown): number | null => {
  const made = number(value);
  return made !== null && Number.isInteger(made) ? made : null;
};

function cleanLayer(raw: unknown, name: WxField): WxLayerState {
  if (!isObject(raw) || raw.on !== true) return { ...OFF_LAYER };
  const tiles = name !== "wind" && typeof raw.tiles === "string" && TILES.test(raw.tiles)
    && raw.tiles.startsWith(`/wx/map/${name}/`) ? raw.tiles : null;
  const field = name === "wind" && typeof raw.field === "string" && FIELD.test(raw.field) ? raw.field : null;
  const ready = tiles !== null || field !== null;
  const hour = whole(raw.hour);
  return {
    on: true, loading: raw.loading === true,
    hour: ready ? hour : null, valid: ready ? number(raw.valid) : null, tiles, field,
    saved: Array.isArray(raw.saved) ? raw.saved.filter((one): one is number => whole(one) !== null).slice(0, 400) : [],
    problem: raw.problem === "missing" || raw.problem === "unreadable" ? raw.problem : null,
    again: raw.problem === "missing" ? number(raw.again) : null,
  };
}

/** The engine's words of a failure: plain text of a sensible length, or none. */
function cleanWords(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim().slice(0, 160) : null;
}

function cleanLegend(raw: unknown, fallback: WxLegend): WxLegend {
  if (!isObject(raw)) return { ...fallback };
  const stops = Array.isArray(raw.stops) ? raw.stops.filter((stop): stop is [number, string] =>
    Array.isArray(stop) && number(stop[0]) !== null && typeof stop[1] === "string" && COLOUR.test(stop[1])).slice(0, 32)
    : [];
  const unit = typeof raw.unit === "string" && raw.unit.length <= 8 ? raw.unit : fallback.unit;
  return { unit, stops: stops.map(([value, colour]) => [value, colour]) };
}

/** The radar part of what the engine said, checked. */
export function cleanRadar(raw: unknown): WxRadar {
  if (!isObject(raw) || raw.on !== true) return { ...NO_RADAR };
  const tiles = typeof raw.tiles === "string" && RADAR_TILES.test(raw.tiles) ? raw.tiles : null;
  const frame = whole(raw.frame);
  const trouble = cleanWords(raw.trouble);
  return {
    on: true, frame: tiles === null ? null : frame, tiles: frame === null ? null : tiles,
    maxzoom: Math.min(Math.max(whole(raw.maxzoom) ?? RADAR_MAXZOOM, 0), RADAR_MAXZOOM),
    frames: Math.max(0, whole(raw.frames) ?? 0), loading: raw.loading === true, fetched: number(raw.fetched),
    trouble, retry_at: trouble === null ? null : number(raw.retry_at),
    credit: typeof raw.credit === "string" ? raw.credit.slice(0, 200) : "",
    link: typeof raw.link === "string" && LINK.test(raw.link) ? raw.link : "",
  };
}

/** What the engine said, checked: anything malformed is dropped, never shown. */
export function cleanWx(raw: unknown): WxMaps {
  const radar = cleanRadar(isObject(raw) ? raw.radar : null);
  if (!isObject(raw) || raw.on !== true) {
    const rev = isObject(raw) ? whole(raw.rev) ?? 0 : 0;
    return { ...NO_WX, rev, layers: offLayers(), radar,
      legends: isObject(raw) && isObject(raw.legends)
        ? { temperature: cleanLegend(raw.legends.temperature, NO_WX.legends.temperature),
          rain: cleanLegend(raw.legends.rain, NO_WX.legends.rain) }
        : NO_WX.legends };
  }
  const layers = isObject(raw.layers) ? raw.layers : {};
  const legends = isObject(raw.legends) ? raw.legends : {};
  const runAt = number(raw.run_at);
  const steps = Array.isArray(raw.steps) ? raw.steps.flatMap((step): WxStep[] => {
    if (!isObject(step)) return [];
    const ahead = whole(step.ahead), hour = whole(step.hour), valid = number(step.valid);
    return ahead === null || hour === null || valid === null ? [] : [{ ahead, hour, valid }];
  }).slice(0, AHEAD_MOST / AHEAD_STEP + 1) : [];
  const ahead = whole(raw.ahead);
  return {
    on: true, rev: whole(raw.rev) ?? 0,
    run: typeof raw.run === "string" && RUN.test(raw.run) ? raw.run : null,
    run_at: runAt,
    ahead: ahead !== null && ahead >= 0 && ahead <= AHEAD_MOST && ahead % AHEAD_STEP === 0 ? ahead : 0,
    now: whole(raw.now), steps,
    layers: { temperature: cleanLayer(layers.temperature, "temperature"), rain: cleanLayer(layers.rain, "rain"),
      wind: cleanLayer(layers.wind, "wind") },
    fetched: number(raw.fetched), offline: raw.offline === true,
    trouble: cleanWords(raw.trouble), retry_at: cleanWords(raw.trouble) === null ? null : number(raw.retry_at),
    maxzoom: Math.min(Math.max(whole(raw.maxzoom) ?? 5, 0), 8),
    legends: { temperature: cleanLegend(legends.temperature, NO_WX.legends.temperature),
      rain: cleanLegend(legends.rain, NO_WX.legends.rain) },
    credit: typeof raw.credit === "string" ? raw.credit.slice(0, 200) : "",
    link: typeof raw.link === "string" && LINK.test(raw.link) ? raw.link : "",
    radar,
  };
}

/**
 * The tiles to draw for the projection drawn: on the ball, the engine's
 * globe tiles (`?globe=1`, with their polar caps from 84 degrees; see
 * docs/ARCHITECTURE.md, "Globe"); on the flat map, the forecast up to the
 * edge of the world, as before.
 */
export function wxTilesFor(tiles: string, projection: Projection): string {
  return projection === "globe" ? `${tiles}?globe=1` : tiles;
}

type WxSwitches = Partial<Pick<Layers, "temperature" | "rain" | "wind" | "radar">>;

/** The forecast colour map that is on, if any (Temperature first, should both be). */
export function wxShown(layers: WxSwitches | undefined): WxLayer | null {
  if (layers?.temperature === true) return "temperature";
  if (layers?.rain === true) return "rain";
  return null;
}

/** What the map's colour layer draws: a forecast colour map, the radar, or nothing. */
export function wxColour(layers: WxSwitches | undefined): WxColour | null {
  return wxShown(layers) ?? (layers?.radar === true ? "radar" : null);
}

/** Whether any forecast switch is on (Temperature, Rain or Wind): the time slider and the run are theirs. */
export function wxForecastOn(layers: WxSwitches | undefined): boolean {
  return wxShown(layers) !== null || layers?.wind === true;
}

/** Whether anything of the weather maps is on: a colour map, the wind or the radar. */
export function wxAny(layers: WxSwitches | undefined): boolean {
  return wxForecastOn(layers) || layers?.radar === true;
}

/** Which view Rain shows while it is on: the radar or the forecast. */
export function rainViewOf(layers: WxSwitches | undefined): RainView {
  return layers?.radar === true ? "radar" : "forecast";
}

/**
 * A weather switch pressed. Temperature and Rain are colour maps, one at a
 * time: that map on and the other off (Rain in the view chosen, the forecast
 * or the radar), or the one on off again. Wind is on or off by itself, over
 * either or alone.
 */
export function wxSwitch(layers: WxSwitches | undefined, pressed: WxField, rainView: RainView = "forecast"): WxSwitches {
  if (pressed === "wind") return { wind: layers?.wind !== true };
  if (pressed === "temperature") {
    const on = layers?.temperature !== true;
    return { temperature: on, rain: false, radar: false };
  }
  const on = layers?.rain !== true && layers?.radar !== true;
  return { temperature: false, rain: on && rainView === "forecast", radar: on && rainView === "radar" };
}

/** Rain's view chosen while Rain is on: the other one off, this one on (in one request). */
export function rainChoice(view: RainView): WxSwitches {
  return { rain: view === "forecast", radar: view === "radar" };
}

/**
 * Where the colour map goes in a style: directly before its first symbol
 * layer or border line, so that place names and borders are drawn over it;
 * and under the volcanic ash areas, the natural hazards' warning outlines and
 * the country outlines when they are there (fromspace.ts, hazards.ts,
 * countries.ts). Undefined: on top (a style with none of them, such as the
 * empty one).
 */
export function wxBeforeLayer(layers: readonly { id: string; type: string }[]): string | undefined {
  return layers.find((layer) => /^(ash-areas|hazard-areas|countries-)/.test(layer.id) || layer.type === "symbol"
    || (layer.type === "line" && /^boundaries/.test(layer.id)))?.id;
}

/**
 * Where the natural hazards' warning outlines go (docs/ARCHITECTURE.md,
 * "Natural hazards"): directly before the first symbol layer or border line,
 * so above the weather colours and the night side, under the names and borders.
 */
export function hazardAreasBefore(layers: readonly { id: string; type: string }[]): string | undefined {
  return layers.find((layer) => layer.type === "symbol"
    || (layer.type === "line" && /^boundaries/.test(layer.id)))?.id;
}

/** The country names' ink while a colour map lies under them, where the look's own grey would vanish. */
export const WX_COUNTRY_INK = "#3d3d3d";
const COUNTRY_LABELS = "places_country";

/** How light a "#rrggbb" colour is, 0 (black) to 1 (white); null for anything else. */
export function lightness(colour: unknown): number | null {
  if (typeof colour !== "string" || !COLOUR.test(colour)) return null;
  const part = (at: number): number => parseInt(colour.slice(at, at + 2), 16) / 255;
  return 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
}

/**
 * The country names to darken while a colour map is on: on a look that writes
 * them in a mid grey on a light halo (the Light street layers, as the old Light
 * look drew them; no look shown today does), that grey is lost over
 * the middle of the colours (the cyans and greens of 0 to 15 °C). Dark names,
 * and light names on a dark halo, are left as they are. Null: nothing to do.
 */
export function wxLabelInk(layers: readonly { id: string; type: string; paint?: unknown }[]):
  { id: string; was: string; ink: string } | null {
  const layer = layers.find((one) => one.id === COUNTRY_LABELS && one.type === "symbol");
  const paint = layer?.paint as Record<string, unknown> | undefined;
  const text = paint?.["text-color"], halo = paint?.["text-halo-color"];
  const ink = lightness(text), back = lightness(halo);
  if (ink === null || back === null || typeof text !== "string") return null;
  // Light #a3a3a3 (0.64) on #e2dfda is darkened; Terrain's #5a534b (0.33) already reads well and is kept.
  return back > 0.6 && ink < back && ink > 0.45 ? { id: COUNTRY_LABELS, was: text, ink: WX_COUNTRY_INK } : null;
}

export function opacityOf(settings: Partial<Settings> | undefined): number {
  const value = settings?.wxmap_opacity;
  if (typeof value !== "number" || !Number.isInteger(value)) return OPACITY_DEFAULT;
  return Math.min(OPACITY_MOST, Math.max(OPACITY_LEAST, value));
}

// --------------------------------------------------------------- the legend

/** Which stops carry a number under the colour bar. */
const TICKS: Record<WxLayer, number[]> = { temperature: [-40, -20, 0, 20, 40], rain: [0.1, 1, 5, 20, 100] };

const oneDecimal = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
/** Inches an hour: one figure is enough ("0.004 0.04 0.2 0.8 4"), and short enough not to crowd. */
const oneFigure = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 1 });

export interface LegendView { gradient: string; ticks: { share: number; words: string }[]; unit: string; }

/** The colour bar (stops spread evenly) and its numbers, in the user's units. */
export function legendView(layer: WxLayer, legend: WxLegend, units: Settings["units"] | undefined): LegendView {
  const stops = legend.stops;
  const imperial = units === "imperial";
  const last = Math.max(1, stops.length - 1);
  const gradient = stops.length
    ? `linear-gradient(to right, ${stops.map(([, colour], index) => `${colour} ${(index / last * 100).toFixed(1)}%`).join(", ")})`
    : "none";
  const ticks = stops.flatMap(([value], index) => {
    if (!TICKS[layer].includes(value)) return [];
    let words: string;
    if (layer === "temperature") words = oneDecimal.format(Math.round(imperial ? value * 9 / 5 + 32 : value));
    else words = imperial ? oneFigure.format(value / 25.4) : oneDecimal.format(value);
    return [{ share: index / last, words }];
  });
  const unit = layer === "temperature" ? (imperial ? "°F" : "°C") : (imperial ? "in/h" : legend.unit || "mm/h");
  return { gradient, ticks, unit };
}

// ---------------------------------------------------------------- the words

/** GFS's rate is of all that falls, snow counted as the water it melts to: "Rain and snow". */
export const TITLES: Record<WxColour | "wind", string> = {
  temperature: "Temperature forecast", rain: "Rain and snow forecast", radar: "Rain and snow radar",
  wind: "Wind forecast",
};
/** The wind's own line in the card (beside a colour map, or alone). */
export const WIND_WORDS = "Wind 10 m above the ground";

const pad = (n: number): string => String(n).padStart(2, "0");

/** "Thu 15:00" in the user's own time (or `timeZone`, for the tests). */
export function clockWords(seconds: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone,
  }).formatToParts(new Date(seconds * 1000));
  const part = (type: string): string => parts.find((one) => one.type === type)?.value ?? "";
  return `${part("weekday")} ${part("hour")}:${part("minute")}`;
}

/** The time a map is for: "Thu 15:00, now", "Fri 12:00, in 21 h", or "Wed 09:00, 5 h ago". */
export function whenWords(valid: number, nowSeconds: number, ahead: number, timeZone?: string): string {
  const hours = Math.round((valid - nowSeconds) / 3600);
  let said: string;
  if (ahead === 0 && Math.abs(hours) <= 2) said = "now";
  else if (hours > 0) said = `in ${hours} h`;
  else if (hours < 0) said = `${-hours} h ago`;
  else said = "now";
  return `${clockWords(valid, timeZone)}, ${said}`;
}

/** "GFS run 06 UTC, valid 12:00 your time" (the weekday too when it is not today). */
export function runWords(runAt: number, valid: number | null, nowSeconds: number, timeZone?: string): string {
  const run = `GFS run ${pad(new Date(runAt * 1000).getUTCHours())} UTC`;
  if (valid === null) return run;
  const shown = clockWords(valid, timeZone);
  const sameDay = clockWords(valid, timeZone).slice(0, 3) === clockWords(nowSeconds, timeZone).slice(0, 3)
    && Math.abs(valid - nowSeconds) < 86400;
  return `${run}, valid ${sameDay ? shown.slice(4) : shown} your time`;
}

function ago(seconds: number): string {
  if (seconds < 120) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

/** "Trying again in 4 min." (or "Trying again now." once that time is past). */
function againWords(at: number | null, nowSeconds: number): string {
  if (at === null) return "";
  const minutes = Math.ceil((at - nowSeconds) / 60);
  return minutes <= 0 ? " Trying again now." : ` Trying again in ${minutes} min.`;
}

const lowerFirst = (words: string): string =>
  (/^NOAA\b/.test(words) ? words : words.charAt(0).toLowerCase() + words.slice(1));

/** The card's line about where the forecast is from now. */
export function ageWords(wx: WxMaps, layer: WxField, nowSeconds: number): string {
  const shown = wx.layers[layer];
  if (wx.offline && wx.run_at !== null) {
    const hours = Math.max(1, Math.round((nowSeconds - wx.run_at) / 3600));
    return `Saved on this PC, ${hours} h old: ${wx.trouble === null ? "NOAA could not be reached" : lowerFirst(wx.trouble)}`;
  }
  if (shown.loading) return "Loading the forecast…";
  if (readyOf(layer, shown) === null) {
    if (shown.problem === "missing") return `NOAA has not published this time yet.${againWords(shown.again, nowSeconds)}`;
    if (shown.problem === "unreadable") return "NOAA sent this time in a form this app cannot read. Try another time.";
    if (wx.trouble !== null) return `${wx.trouble}.${againWords(wx.retry_at, nowSeconds)}`;
    return wx.run === null ? "Looking for the newest forecast…" : "Loading the forecast…";
  }
  if (wx.fetched === null) return "";
  return `Downloaded ${ago(Math.max(0, nowSeconds - wx.fetched))}`;
}

/** Whether the card's line says something is wrong (it is then drawn in the warning colour). */
export function ageWarns(wx: WxMaps, layer: WxField): boolean {
  const shown = wx.layers[layer];
  if (wx.offline) return true;
  return !shown.loading && readyOf(layer, shown) === null && (shown.problem !== null || wx.trouble !== null);
}

/** Where a layer's step on show is read from: the colour maps' tiles, the wind's numbers. Null: none ready. */
function readyOf(layer: WxField, shown: WxLayerState): string | null {
  return layer === "wind" ? shown.field : shown.tiles;
}

/** "15:20" in the user's own time (or `timeZone`, for the tests). */
function hourMinute(seconds: number, timeZone?: string): string {
  return clockWords(seconds, timeZone).slice(4);
}

/**
 * The radar's line in the card: "Radar, 15:20" (the frame's time, the user's own), "No radar now", or why not;
 * with a frame shown and something wrong (RainViewer out of reach, or asking to slow down), the frame's time
 * and then why: "Radar, 15:20. RainViewer asked to slow down. Trying again in 5 min.".
 */
export function radarWords(radar: WxRadar, nowSeconds: number, timeZone?: string): string {
  const why = radar.trouble === null ? "" : `${radar.trouble}.${againWords(radar.retry_at, nowSeconds)}`;
  if (radar.frame !== null) return `Radar, ${hourMinute(radar.frame, timeZone)}${why ? `. ${why}` : ""}`;
  if (why) return why;
  if (radar.loading || radar.fetched === null) return "Loading the radar…";
  return "No radar now";
}

/** Whether the radar's line says something is wrong: RainViewer was not reached or asked to slow down (a frame may still show). */
export function radarWarns(radar: WxRadar): boolean {
  return radar.on && radar.trouble !== null;
}

/**
 * Whether an answer of the engine is older than the one the page holds, and must be put aside: a GET
 * /api/wx answered before a "wxmaps" message that came first over the websocket. `rev` grows with every
 * change of the forecast or of the radar; the empty WXMAPS the page puts on the bus itself (rev 0, as a
 * switch goes off) never holds a newer one back.
 */
export function olderWx(made: WxMaps, held: WxMaps | undefined): boolean {
  return held !== undefined && (made.on || made.radar.on) && made.rev < held.rev;
}

/** Whether the picture of an earlier step may stay on the map while the step chosen is on its way:
 *  not when that step will not come (not published yet, or unreadable). */
export function keepsLastPicture(shown: WxLayerState | undefined): boolean {
  return shown?.on === true && shown.problem === null;
}
