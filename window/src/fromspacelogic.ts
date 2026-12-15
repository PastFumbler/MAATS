// The From satellites layers' plain rules (docs/ARCHITECTURE.md, "From
// satellites"): checking the engine's answer, the clouds' bands, the card's
// words, the aurora's and the radio fade's colours, where the layers go in a
// style and how the clouds are painted in each look. No DOM, no MapLibre:
// tested by fromspacelogic.test.ts.

import type { Layers, Settings } from "./protocol";
import { age, count, latitude, longitude } from "./ui/format";

export type SpaceLayer = "clouds" | "fires" | "ash" | "aurora";
export const SPACE_LAYERS: readonly SpaceLayer[] = ["clouds", "fires", "ash", "aurora"];
/** The setting that remembers each switch for the next start. */
export const SPACE_SETTINGS = {
  clouds: "clouds_on", fires: "fires_on", ash: "ash_on", aurora: "aurora_on",
} as const satisfies Record<SpaceLayer, keyof Settings>;

export type CloudSat = "goes-west" | "goes-east" | "gmgsi" | "himawari";
const CLOUD_SATS: readonly CloudSat[] = ["goes-west", "goes-east", "gmgsi", "himawari"];
/** The parts with 10-minute pictures (NASA GIBS); "gmgsi" is the hourly strip over Europe, Africa and the Indian Ocean. */
const GIBS_SATS: readonly CloudSat[] = ["goes-west", "goes-east", "himawari"];

// ------------------------------------------------------------------ words

/** Every word the card and the map say (the plan's S numbers, in one place). */
export const WORDS = {
  title: "From satellites",
  clouds: "Live clouds",
  fires: "Fire hot spots",
  ash: "Volcanic ash",
  aurora: "Aurora",
  fold: "Fold",
  cloudNote: "Infrared pictures: the higher and colder the cloud, the whiter it shows. The far north and south are not seen.",
  heldBack: "Some cloud pictures could not be fetched just now.",
  europe: "Europe, Africa and the Indian Ocean",
  gap: "Europe, Africa and the Indian Ocean: not available in this copy of the app.",
  europeMissing: "Europe, Africa and the Indian Ocean: not available now.",
  europePartial: "Parts of Europe, Africa and the Indian Ocean: not available now.",
  radio: "Where long-range radio fades",
  auroraLegend: "Chance of aurora overhead",
  loading: "Loading…",
  firePower: "Fire power",
  fireNote: "Hot spots seen from space in the last 24 hours; can include gas flares, volcanoes and factories.",
  fireLow: "Detections the satellites marked as low confidence are left out.",
  noFires: "No hot spots in the last 24 hours.",
  noAsh: "No volcanic ash warnings in force now.",
  ashNote: "An aviation warning of an ash cloud area, not a forecast of where ash falls.",
  ashClick: "Click an area's mark or label for the full warning.",
  ashRaw: "Full warning text",
  creditClouds: "Clouds: NASA GIBS, with pictures from NOAA (GOES) and JMA (Himawari); over Europe, Africa and the "
    + "Indian Ocean, NOAA/NESDIS GMGSI, which includes EUMETSAT Meteosat data, recoloured here and not endorsed by NOAA.",
  creditCloudsGibs: "Clouds: NASA GIBS, with pictures from NOAA (GOES) and JMA (Himawari).",
  creditFires: "Fire hot spots: NASA FIRMS.",
  creditAsh: "Volcanic ash: NOAA Aviation Weather Center.",
  creditAurora: "Aurora and space weather: NOAA SWPC.",
  creditsHeading: "From satellites",
} as const;

/** The bottom strip's word of each source (no kind word: four lights would read "Satellites 1" .. "4"). */
export const STRIP_WORDS: Readonly<Record<string, string>> = {
  "nasa-gibs": "Clouds", "fake-gibs": "Clouds", "nasa-firms": "Fires", "fake-firms": "Fires",
  "awc-ash": "Ash", "fake-ash": "Ash", "noaa-swpc": "Aurora", "fake-swpc": "Aurora",
};

// ------------------------------------------------------------------ the engine's answer

/** One part of the clouds: its time; `hourly` for the strip over Europe, Africa and the Indian Ocean, whose `older` is the
 *  oldest hour some of its picture is from (files that came with parts missing), else null, and `partial` when parts of it
 *  have no picture at all now. */
export interface CloudPart {
  id: CloudSat; words: string; time: number; hourly: boolean; older: number | null; partial: boolean;
}
export interface SpaceClouds {
  on: boolean; loading: boolean; tiles: string | null; maxzoom: number; parts: CloudPart[]; missing: CloudSat[];
  gap: string | null; held_back: boolean; trouble: string; retry_at: number | null; fetched: number | null;
}
export interface SpaceRadio {
  on: boolean; loading: boolean; tiles: string | null; maxzoom: number; time: number | null; top_mhz: number | null;
  trouble: string;
}
export interface SpaceScale { scale: number; text: string }
export interface SpaceAurora {
  on: boolean; loading: boolean; tiles: string | null; maxzoom: number; observed: number | null; forecast: number | null;
  scales: { R: SpaceScale; S: SpaceScale; G: SpaceScale } | null; kp: number | null; kp_time: number | null;
  trouble: string; retry_at: number | null; fetched: number | null; radio: SpaceRadio;
}
export interface FireSatellite { id: string; time: number | null; count: number }
export interface SpaceFires {
  on: boolean; loading: boolean; count: number; newest: number | null; data: string | null; low_left_out: number;
  satellites: FireSatellite[]; trouble: string; retry_at: number | null; fetched: number | null;
}
export interface AshArea {
  id: string; name: string; geometry: { type: string; coordinates: unknown }; label: [number, number];
  base_ft: number | null; top_ft: number | null; from: number | null; until: number | null;
  fir: string; issued_by: string; moving: string; raw: string;
}
export interface SpaceAsh {
  on: boolean; loading: boolean; areas: AshArea[]; duplicates: number; trouble: string; retry_at: number | null;
  fetched: number | null;
}
export interface SpaceAnswer { rev: number; clouds: SpaceClouds; fires: SpaceFires; ash: SpaceAsh; aurora: SpaceAurora }

export const NO_RADIO: SpaceRadio = { on: false, loading: false, tiles: null, maxzoom: 4, time: null, top_mhz: null, trouble: "" };
export const NO_CLOUDS: SpaceClouds = {
  on: false, loading: false, tiles: null, maxzoom: 5, parts: [], missing: [], gap: null, held_back: false, trouble: "", retry_at: null,
  fetched: null,
};
export const NO_AURORA: SpaceAurora = {
  on: false, loading: false, tiles: null, maxzoom: 4, observed: null, forecast: null, scales: null, kp: null,
  kp_time: null, trouble: "", retry_at: null, fetched: null, radio: NO_RADIO,
};
export const NO_FIRES: SpaceFires = {
  on: false, loading: false, count: 0, newest: null, data: null, low_left_out: 0, satellites: [], trouble: "",
  retry_at: null, fetched: null,
};
export const NO_ASH: SpaceAsh = { on: false, loading: false, areas: [], duplicates: 0, trouble: "", retry_at: null, fetched: null };
export const NO_SPACE: SpaceAnswer = { rev: 0, clouds: NO_CLOUDS, fires: NO_FIRES, ash: NO_ASH, aurora: NO_AURORA };

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const whole = (value: unknown, least = 0): number => {
  const made = num(value);
  return made === null || made < least ? least : Math.floor(made);
};
const text = (value: unknown, most = 400): string => (typeof value === "string" ? value.slice(0, most) : "");
const flag = (value: unknown): boolean => value === true;
/** A tile address of the engine: a path under /space/ with {z}, {x} and {y}; anything else is dropped. */
const tilesOf = (value: unknown): string | null =>
  (typeof value === "string" && /^\/space\/(clouds|aurora|radio)\/[0-9a-f-]{1,64}\/\{z\}\/\{x\}\/\{y\}\.png$/.test(value)
    ? value : null);
const zoomOf = (value: unknown, fallback: number): number => {
  const made = num(value);
  return made !== null && made >= 0 && made <= 12 ? Math.floor(made) : fallback;
};

function cleanClouds(raw: unknown): SpaceClouds {
  if (!isObject(raw) || raw.on !== true) return { ...NO_CLOUDS, trouble: isObject(raw) ? text(raw.trouble, 200) : "" };
  const parts: CloudPart[] = [];
  if (Array.isArray(raw.parts)) {
    for (const part of raw.parts) {
      if (!isObject(part)) continue;
      const id = part.id as CloudSat;
      const time = num(part.time);
      if (CLOUD_SATS.includes(id) && time !== null && !parts.some((one) => one.id === id)) {
        const older = num(part.older);
        parts.push({
          id, words: text(part.words, 40) || id, time, hourly: flag(part.hourly),
          older: older !== null && Number.isInteger(older) && older < time ? older : null, partial: flag(part.partial),
        });
      }
    }
  }
  const missing = Array.isArray(raw.missing)
    ? CLOUD_SATS.filter((id) => (raw.missing as unknown[]).includes(id) && !parts.some((part) => part.id === id)) : [];
  return {
    on: true, loading: flag(raw.loading), tiles: tilesOf(raw.tiles), maxzoom: zoomOf(raw.maxzoom, 5), parts, missing,
    gap: typeof raw.gap === "string" ? text(raw.gap, 40) : null, held_back: flag(raw.held_back), trouble: text(raw.trouble, 200),
    retry_at: num(raw.retry_at), fetched: num(raw.fetched),
  };
}

function cleanScale(raw: unknown): SpaceScale {
  const scale = isObject(raw) ? num(raw.scale) : null;
  return { scale: scale !== null && scale >= 0 && scale <= 5 ? Math.floor(scale) : 0, text: isObject(raw) ? text(raw.text, 40) : "" };
}

function cleanRadio(raw: unknown): SpaceRadio {
  if (!isObject(raw) || raw.on !== true) return { ...NO_RADIO };
  return {
    on: true, loading: flag(raw.loading), tiles: tilesOf(raw.tiles), maxzoom: zoomOf(raw.maxzoom, 4), time: num(raw.time),
    top_mhz: num(raw.top_mhz), trouble: text(raw.trouble, 200),
  };
}

function cleanAurora(raw: unknown): SpaceAurora {
  if (!isObject(raw) || raw.on !== true) return { ...NO_AURORA, trouble: isObject(raw) ? text(raw.trouble, 200) : "" };
  const scales = isObject(raw.scales)
    ? { R: cleanScale(raw.scales.R), S: cleanScale(raw.scales.S), G: cleanScale(raw.scales.G) } : null;
  const kp = num(raw.kp);
  return {
    on: true, loading: flag(raw.loading), tiles: tilesOf(raw.tiles), maxzoom: zoomOf(raw.maxzoom, 4),
    observed: num(raw.observed), forecast: num(raw.forecast), scales, kp: kp !== null && kp >= 0 && kp <= 9 ? kp : null,
    kp_time: num(raw.kp_time), trouble: text(raw.trouble, 200), retry_at: num(raw.retry_at), fetched: num(raw.fetched),
    radio: cleanRadio(raw.radio),
  };
}

function cleanFires(raw: unknown): SpaceFires {
  if (!isObject(raw) || raw.on !== true) return { ...NO_FIRES, trouble: isObject(raw) ? text(raw.trouble, 200) : "" };
  const data = typeof raw.data === "string" && /^\/api\/space\/fires\/[0-9]{1,20}\.bin$/.test(raw.data) ? raw.data : null;
  const satellites: FireSatellite[] = Array.isArray(raw.satellites)
    ? raw.satellites.filter(isObject).slice(0, 4).map((one) => ({ id: text(one.id, 20), time: num(one.time), count: whole(one.count) }))
    : [];
  return {
    on: true, loading: flag(raw.loading), count: whole(raw.count), newest: num(raw.newest), data,
    low_left_out: whole(raw.low_left_out), satellites, trouble: text(raw.trouble, 200), retry_at: num(raw.retry_at),
    fetched: num(raw.fetched),
  };
}

const GEOMETRIES = ["Polygon", "MultiPolygon", "Point"];

function cleanAshArea(raw: unknown): AshArea | null {
  if (!isObject(raw) || typeof raw.id !== "string" || !/^a:[0-9a-f]{1,40}$/.test(raw.id)) return null;
  const geometry = raw.geometry;
  if (!isObject(geometry) || !GEOMETRIES.includes(String(geometry.type)) || !Array.isArray(geometry.coordinates)) return null;
  const label = Array.isArray(raw.label) && raw.label.length === 2 ? raw.label.map(num) : [null, null];
  if (label[0] === null || label[1] === null) return null;
  return {
    id: raw.id, name: text(raw.name, 60), geometry: { type: String(geometry.type), coordinates: geometry.coordinates },
    label: [label[0], label[1]] as [number, number], base_ft: num(raw.base_ft), top_ft: num(raw.top_ft),
    from: num(raw.from), until: num(raw.until), fir: text(raw.fir, 80), issued_by: text(raw.issued_by, 80),
    moving: text(raw.moving, 80), raw: text(raw.raw, 4000),
  };
}

function cleanAsh(raw: unknown): SpaceAsh {
  if (!isObject(raw) || raw.on !== true) return { ...NO_ASH, trouble: isObject(raw) ? text(raw.trouble, 200) : "" };
  const areas = Array.isArray(raw.areas)
    ? raw.areas.slice(0, 200).map(cleanAshArea).filter((area): area is AshArea => area !== null) : [];
  return {
    on: true, loading: flag(raw.loading), areas, duplicates: whole(raw.duplicates), trouble: text(raw.trouble, 200),
    retry_at: num(raw.retry_at), fetched: num(raw.fetched),
  };
}

/** The engine's answer (GET /api/space or the "space" message), every field checked; bad ones dropped. */
export function cleanSpace(raw: unknown): SpaceAnswer {
  if (!isObject(raw)) return NO_SPACE;
  return {
    rev: whole(raw.rev), clouds: cleanClouds(raw.clouds), fires: cleanFires(raw.fires), ash: cleanAsh(raw.ash),
    aurora: cleanAurora(raw.aurora),
  };
}

/** Whether any of the four layers is on. */
export function spaceAny(layers: Partial<Layers> | undefined): boolean {
  return SPACE_LAYERS.some((layer) => layers?.[layer] === true);
}

// ------------------------------------------------------------------ the clouds' bands

/** Each part's band of longitudes (west, east): the engine's numbers (engine/fromspace/clouds.py). */
export const BANDS: Readonly<Record<CloudSat, readonly [number, number]>> = {
  "goes-west": [-178.25, -106.2], "goes-east": [-106.2, -5.0], "gmgsi": [-5.0, 70.5], "himawari": [70.5, 181.75],
};

/** The part whose band holds this longitude (the hourly strip between GOES-East and Himawari). */
export function bandOf(lon: number): CloudSat {
  const at = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (at >= -178.25 && at < -106.2) return "goes-west";
  if (at >= -106.2 && at < -5.0) return "goes-east";
  if (at >= 70.5 || at < -178.25) return "himawari";
  return "gmgsi";
}

// ------------------------------------------------------------------ the card's words

/** "08:10": hours and minutes in UTC. */
export function utcClock(epoch: number): string {
  return new Date(epoch * 1000).toISOString().slice(11, 16);
}

/** "{reason} Trying again in {n} min." (S10). */
export function troubleWords(reason: string, retryAt: number | null, nowSeconds: number): string {
  const said = reason.endsWith(".") ? reason : `${reason}.`;
  if (retryAt === null) return said;
  const minutes = Math.max(1, Math.ceil((retryAt - nowSeconds) / 60));
  return `${said} Trying again in ${minutes} min.`;
}

/**
 * The clouds' lines on the card: the 10-minute pictures' times and age (S7), the hourly strip over Europe, Africa and the
 * Indian Ocean (its hour, "parts from" the hour before, or not available), then held back, trouble (S10) or loading (S14).
 */
export function cloudWords(clouds: SpaceClouds, nowSeconds: number): string[] {
  const lines: string[] = [];
  if (!clouds.on) {
    if (clouds.trouble) lines.push(clouds.trouble);
    return lines;
  }
  const shown = clouds.parts.length > 0;
  const gibs = clouds.parts.filter((part) => GIBS_SATS.includes(part.id));
  if (gibs.length > 0) {
    const order: { id: CloudSat; words: string }[] = [
      { id: "goes-west", words: "Pacific" }, { id: "goes-east", words: "Americas" }, { id: "himawari", words: "Asia" },
    ];
    const said = order.map(({ id, words }) => {
      const part = gibs.find((one) => one.id === id);
      return part ? `${part.words} ${utcClock(part.time)}` : `${words} not available now`;
    });
    const oldest = Math.min(...gibs.map((part) => part.time));
    const minutes = Math.max(0, Math.round((nowSeconds - oldest) / 60));
    lines.push(`Clouds: ${said.join(", ")} UTC, about ${minutes} min old.`);
  } else if (GIBS_SATS.every((id) => clouds.missing.includes(id))) {
    lines.push("Clouds: Pacific, Americas and Asia not available now.");
  }
  const strip = clouds.parts.find((part) => part.id === "gmgsi");
  if (strip) {
    const minutes = Math.max(0, Math.round((nowSeconds - strip.time) / 60));
    const older = strip.older !== null ? ` (parts from ${utcClock(strip.older)})` : "";
    lines.push(`${WORDS.europe}: ${utcClock(strip.time)} UTC${older}, hourly, about ${minutes} min old.`);
    if (strip.partial) lines.push(WORDS.europePartial);
  } else if (clouds.gap === "no-reader") {
    lines.push(WORDS.gap);
  } else if (clouds.missing.includes("gmgsi")) {
    lines.push(WORDS.europeMissing);
  }
  if (shown && clouds.held_back) lines.push(WORDS.heldBack);
  if (clouds.trouble) lines.push(troubleWords(clouds.trouble, clouds.retry_at, nowSeconds));
  else if (!shown && (clouds.loading || clouds.fetched === null)) lines.push(WORDS.loading);
  return lines;
}

// ------------------------------------------------------------------ aurora and radio fade

/** A colour stop: the value (percent, or MHz), its colour, its opacity 0..1. */
export interface SpaceStep { value: number; colour: string; alpha: number }

/** The aurora's colours: the engine's numbers (engine/fromspace/spaceweather.py AURORA_STOPS; a test checks). */
export const AURORA_STEPS: readonly SpaceStep[] = [
  { value: 10, colour: "#46dc78", alpha: 0.25 },
  { value: 30, colour: "#3ce66e", alpha: 0.45 },
  { value: 50, colour: "#b4e646", alpha: 0.55 },
  { value: 70, colour: "#f0b43c", alpha: 0.62 },
  { value: 90, colour: "#eb5046", alpha: 0.70 },
];

/** The radio fade's colours, in MHz: the engine's numbers (RADIO_STOPS). */
export const RADIO_STEPS: readonly SpaceStep[] = [
  { value: 1, colour: "#b89cf0", alpha: 0.25 },
  { value: 5, colour: "#9a6ff0", alpha: 0.40 },
  { value: 10, colour: "#7d4ae6", alpha: 0.50 },
  { value: 20, colour: "#5a28c8", alpha: 0.60 },
  { value: 30, colour: "#3c148c", alpha: 0.65 },
];

/** A legend's colour bar as a CSS gradient, each stop at its opacity. */
export function stepsGradient(steps: readonly SpaceStep[]): string {
  const rgba = (step: SpaceStep): string => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(step.colour.slice(at, at + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${step.alpha})`;
  };
  return `linear-gradient(to right, ${steps.map(rgba).join(", ")})`;
}

/** The aurora legend's labels ("10%" .. "90%"), and the radio fade's ("1" .. "30 MHz"). */
export const AURORA_LABELS = AURORA_STEPS.map((step) => `${step.value}%`);
export const RADIO_LABELS = RADIO_STEPS.map((step, at) => (at === RADIO_STEPS.length - 1 ? `${step.value} MHz` : `${step.value}`));

const SCALE_WORDS = ["none", "minor", "moderate", "strong", "severe", "extreme"];

/** "G1 minor", "none" ... of one NOAA scale (the letter, the level). */
export function scaleWords(letter: "R" | "S" | "G", scale: number): string {
  const level = Math.min(Math.max(Math.floor(scale), 0), 5);
  return level === 0 ? "none" : `${letter}${level} ${SCALE_WORDS[level]}`;
}

/** "Kp 4.3 (magnetic activity, 0 to 9)": one decimal, and what Kp is. */
export function kpWords(kp: number): string {
  return `Kp ${kp.toFixed(1)} (magnetic activity, 0 to 9)`;
}

/** The aurora's line on the card (S36), loading, or trouble. */
export function auroraWords(aurora: SpaceAurora, nowSeconds: number): string[] {
  if (!aurora.on) return aurora.trouble ? [aurora.trouble] : [];
  const lines: string[] = [];
  if (aurora.forecast !== null && aurora.tiles !== null) {
    const parts = [`Aurora forecast for ${utcClock(aurora.forecast)} UTC.`];
    const g = aurora.scales?.G.scale ?? 0;
    parts.push(`Geomagnetic storm: ${scaleWords("G", g)}.`);
    if (aurora.scales && aurora.scales.R.scale > 0) parts.push(`Radio blackout: ${scaleWords("R", aurora.scales.R.scale)}.`);
    if (aurora.scales && aurora.scales.S.scale > 0) parts.push(`Solar radiation storm: ${scaleWords("S", aurora.scales.S.scale)}.`);
    if (aurora.kp !== null) parts.push(`${kpWords(aurora.kp)}.`);
    lines.push(parts.join(" "));
  }
  if (aurora.trouble) lines.push(troubleWords(aurora.trouble, aurora.retry_at, nowSeconds));
  else if (aurora.tiles === null) lines.push(WORDS.loading);
  return lines;
}

/** The radio fade's line on the card (S39b), loading, or trouble. */
export function radioWords(radio: SpaceRadio): string {
  if (!radio.on) return "";
  if (radio.trouble) return radio.trouble;
  if (radio.tiles === null || radio.time === null) return WORDS.loading;
  if (radio.top_mhz === null || radio.top_mhz < RADIO_STEPS[0]!.value) return `No long-range radio fading now, ${utcClock(radio.time)} UTC.`;
  const top = Math.round(radio.top_mhz);
  return `Long-range (shortwave) radio may fade in the shaded areas (up to ${top} MHz), ${utcClock(radio.time)} UTC.`;
}

/** The card's credit line: one sentence per layer that is on (S37 .. S39); the clouds' without GMGSI when this copy of the
 *  app cannot read its files (nothing of it is drawn). */
export function creditWords(layers: Partial<Layers> | undefined, clouds?: SpaceClouds): string[] {
  const lines: string[] = [];
  if (layers?.clouds === true) lines.push(clouds?.gap === "no-reader" ? WORDS.creditCloudsGibs : WORDS.creditClouds);
  if (layers?.fires === true) lines.push(WORDS.creditFires);
  if (layers?.ash === true) lines.push(WORDS.creditAsh);
  if (layers?.aurora === true) lines.push(WORDS.creditAurora);
  return lines;
}

// ------------------------------------------------------------------ fire hot spots

type Rgb = [number, number, number];

/** A fire power step: below this many MW (the last: no top), its colour, its size in pixels, its legend words. */
export interface FireStep { below: number; colour: Rgb; radius: number; words: string }

/** The four fire power steps (S16 .. S19), calm yellow to deep red, bigger as they grow. */
export const FRP_STEPS: readonly FireStep[] = [
  { below: 10, colour: [255, 236, 140], radius: 2.5, words: "under 10 MW" },
  { below: 50, colour: [255, 160, 40], radius: 3.5, words: "10 to 50 MW" },
  { below: 200, colour: [240, 80, 30], radius: 5, words: "50 to 200 MW" },
  { below: Infinity, colour: [150, 20, 20], radius: 7, words: "200 MW or more" },
];
/** The thin dark rim round every hot spot (so the pale ones read over pale land). */
export const FIRE_RIM: Rgb = [40, 20, 10];

/** The step of a fire power in MW (0 .. 3). */
export function frpStep(frp: number): number {
  const at = FRP_STEPS.findIndex((step) => frp < step.below);
  return at < 0 ? FRP_STEPS.length - 1 : at;
}

/** The engine's binary of hot spots (GET /api/space/fires/{version}.bin), as typed arrays over it. */
export interface FireData {
  count: number;
  lonlat: Float32Array;
  time: Uint32Array;
  frp: Float32Array;
  /** bit 0 the satellite (0 NOAA-20, 1 NOAA-21), bit 1 high confidence, bit 2 night. */
  flags: Uint8Array;
}
export const FIRE_SATELLITE = 1;
export const FIRE_HIGH = 2;
export const FIRE_NIGHT = 4;
const FIRE_HEAD = 16;
const FIRES_MOST = 2_000_000;

/** Reads the binary: "MAFR", format 1, the count, then the arrays. Null when anything does not fit. */
export function readFires(buffer: ArrayBuffer): FireData | null {
  if (buffer.byteLength < FIRE_HEAD) return null;
  const head = new DataView(buffer, 0, FIRE_HEAD);
  const magic = String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3));
  if (magic !== "MAFR" || head.getUint32(4, true) !== 1) return null;
  const n = head.getUint32(8, true);
  if (n > FIRES_MOST || buffer.byteLength !== FIRE_HEAD + 17 * n) return null;
  return {
    count: n,
    lonlat: new Float32Array(buffer, FIRE_HEAD, 2 * n),
    time: new Uint32Array(buffer, FIRE_HEAD + 8 * n, n),
    frp: new Float32Array(buffer, FIRE_HEAD + 12 * n, n),
    flags: new Uint8Array(buffer, FIRE_HEAD + 16 * n, n),
  };
}

/** How finely the hot spots are thinned at a zoom: 0 one per degree, 1 one per quarter degree, 2 every one. */
export function fireZoomStep(zoom: number): number {
  return zoom < 3 ? 0 : zoom < 5 ? 1 : 2;
}

/** The hot spots drawn at a zoom step (indexes, by fire power as the data is) and how many each stands for besides itself. */
export interface FireThinning { keep: Uint32Array; hidden: Uint32Array }

/**
 * Below zoom 3 one hot spot per 1-degree square, below zoom 5 one per quarter degree, from zoom 5 all: in each
 * square the one with the most fire power is kept, and counts the others it stands for. The data is sorted by fire
 * power (smallest first), so the last one met in a square is its strongest.
 */
export function thinFires(fires: FireData, zoom: number): FireThinning {
  const step = fireZoomStep(zoom);
  if (step === 2) {
    const keep = new Uint32Array(fires.count);
    for (let at = 0; at < fires.count; at++) keep[at] = at;
    return { keep, hidden: new Uint32Array(fires.count) };
  }
  const cell = step === 0 ? 1 : 0.25;
  const columns = Math.ceil(360 / cell) + 1;
  const best = new Map<number, number>();
  const many = new Map<number, number>();
  for (let at = 0; at < fires.count; at++) {
    const x = Math.floor((fires.lonlat[2 * at]! + 180) / cell);
    const y = Math.floor((fires.lonlat[2 * at + 1]! + 90) / cell);
    const key = y * columns + x;
    best.set(key, at);
    many.set(key, (many.get(key) ?? 0) + 1);
  }
  const kept = [...best.entries()].sort((a, b) => a[1] - b[1]);
  const keep = new Uint32Array(kept.length);
  const hidden = new Uint32Array(kept.length);
  kept.forEach(([key, at], to) => {
    keep[to] = at;
    hidden[to] = (many.get(key) ?? 1) - 1;
  });
  return { keep, hidden };
}

/** One hot spot, as the hover card and the details panel show it. */
export interface FirePoint { lon: number; lat: number; time: number; frp: number; flags: number; hidden: number }

export function firePoint(fires: FireData, at: number, hidden = 0): FirePoint {
  return {
    lon: fires.lonlat[2 * at]!, lat: fires.lonlat[2 * at + 1]!, time: fires.time[at]!, frp: fires.frp[at]!,
    flags: fires.flags[at]!, hidden,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "14 Dec 08:10 UTC": a day and a time in UTC. */
export function utcDay(epoch: number): string {
  const when = new Date(epoch * 1000);
  return `${when.getUTCDate()} ${MONTHS[when.getUTCMonth()]} ${utcClock(epoch)} UTC`;
}

/** "12.3 MW" below 100, "456 MW" above. */
export function frpWords(frp: number): string {
  return frp < 100 ? `${frp.toFixed(1)} MW` : `${count(Math.round(frp))} MW`;
}

/** A hot spot's rows (S21 .. S26): when (and how long ago), which satellite, confidence, fire power, day or night, where. */
export function fireRows(fire: FirePoint, nowSeconds: number): [string, string][] {
  return [
    ["Seen", `${utcDay(fire.time)} (${age(Math.max(0, nowSeconds - fire.time))} ago)`],
    ["Satellite", fire.flags & FIRE_SATELLITE ? "NOAA-21 (VIIRS)" : "NOAA-20 (VIIRS)"],
    ["Confidence", fire.flags & FIRE_HIGH ? "High" : "Normal"],
    ["Fire power", frpWords(fire.frp)],
    ["Day or night", fire.flags & FIRE_NIGHT ? "Night" : "Day"],
    ["Where", `${latitude(fire.lat)}, ${longitude(fire.lon)}`],
  ];
}

/** S27: what a thinned hot spot stands for; "" when it stands for itself only. */
export function fireMoreWords(hidden: number): string {
  if (hidden <= 0) return "";
  return hidden === 1 ? "And 1 more hot spot near here; zoom in to see each."
    : `And ${count(hidden)} more hot spots near here; zoom in to see each.`;
}

// ------------------------------------------------------------------ volcanic ash

const ASH_UNITS_FEET = new Set(["imperial", "nautical"]);

/** "FL250" for 25,000 ft; "the ground" for 0. */
function flightLevel(feet: number): string {
  return feet <= 0 ? "the ground" : `FL${String(Math.round(feet / 100)).padStart(3, "0")}`;
}

function heightIn(feet: number, units: string): string {
  if (ASH_UNITS_FEET.has(units)) return count(Math.round(feet / 100) * 100);
  return count(Math.round((feet * 0.3048) / 100) * 100);
}

/**
 * S31: "From the ground to FL250 (about 7,600 m)", "From FL100 to FL180 (about 3,000 to 5,500 m)"; in feet for
 * imperial and nautical units. Missing base: "Up to FL250 (...)"; no heights at all: "Not given".
 */
export function ashHeightWords(baseFt: number | null, topFt: number | null, units: string): string {
  if (topFt === null) return "Not given";
  const unit = ASH_UNITS_FEET.has(units) ? "ft" : "m";
  if (baseFt === null) return `Up to ${flightLevel(topFt)} (about ${heightIn(topFt, units)} ${unit})`;
  if (baseFt <= 0) return `From the ground to ${flightLevel(topFt)} (about ${heightIn(topFt, units)} ${unit})`;
  return `From ${flightLevel(baseFt)} to ${flightLevel(topFt)} (about ${heightIn(baseFt, units)} to ${heightIn(topFt, units)} ${unit})`;
}

/** S28: "Ash: Sheveluch", or "Ash" when the warning names no volcano. */
export function ashTitle(area: AshArea): string {
  return area.name ? `Ash: ${area.name}` : "Ash";
}

/** The map label's two lines (S28, S28b): "Ash: Sheveluch" and "Ground to FL250, until 14:00 UTC". */
export function ashLabel(area: AshArea): [string, string] {
  const until = area.until !== null ? `until ${utcClock(area.until)} UTC` : "";
  let heights = "";
  if (area.top_ft !== null) {
    const base = area.base_ft === null ? null : area.base_ft <= 0 ? "Ground" : flightLevel(area.base_ft);
    heights = base === null ? `Up to ${flightLevel(area.top_ft)}` : `${base} to ${flightLevel(area.top_ft)}`;
  }
  const second = heights && until ? `${heights}, ${until}` : heights || (until ? `U${until.slice(1)}` : "");
  return [ashTitle(area), second];
}

/** "Petropavlovsk-Kamchatsky": upper-case names as names are written. */
function nameCase(text: string): string {
  return text.toLowerCase().replace(/(^|[\s\-/(])([a-z])/g, (_all, before: string, letter: string) => before + letter.toUpperCase());
}

/** An ash warning's rows on the card (S31 .. S33): heights, valid until, from, issued by, moving. */
export function ashWords(area: AshArea, nowSeconds: number, units: string): [string, string][] {
  const rows: [string, string][] = [["Heights", ashHeightWords(area.base_ft, area.top_ft, units)]];
  if (area.until !== null) {
    const left = Math.max(0, area.until - nowSeconds);
    rows.push(["Valid", `Until ${utcDay(area.until)} (${age(left)} left)`]);
  }
  if (area.from !== null) rows.push(["From", utcDay(area.from)]);
  const fir = area.fir ? nameCase(area.fir) : "";
  const office = area.issued_by && area.issued_by !== area.fir ? area.issued_by : "";
  if (fir || office) rows.push(["Issued by", fir && office ? `${fir} (${office})` : fir || office]);
  if (area.moving) rows.push(["Moving", area.moving]);
  return rows;
}

// ------------------------------------------------------------------ where they go in a style

type StyleLayer = { id: string; type: string };

/** Where the clouds, the aurora and the radio fade go: under the weather colours, the countries, the ash areas, the
 *  hazards' warnings and the airports (infra-), under the first name or border; whichever of these comes first. */
export function spaceBefore(layers: readonly StyleLayer[]): string | undefined {
  return layers.find((layer) => /^(wxmap$|ash-areas|hazard-areas|countries-|infra-)/.test(layer.id)
    || layer.type === "symbol" || (layer.type === "line" && /^boundaries/.test(layer.id)))?.id;
}

/** Where the night side goes (daynight.ts): under the From satellites pictures, else under the weather colours, else
 *  where those would go. */
export function nightBefore(layers: readonly StyleLayer[]): string | undefined {
  return layers.find((layer) => /^space-/.test(layer.id))?.id ?? spaceBefore(layers);
}

/** Where the ash areas go: over the pictures, the weather colours and the countries (after the last of them, whatever
 *  order they came in), under the hazards' warnings, the airports' outlines, the borders and the names. */
export function ashBefore(layers: readonly StyleLayer[]): string | undefined {
  const floor = layers.reduce((last, layer, at) => (/^(space-|wxmap$|daynight-|countries-)/.test(layer.id) ? at : last), -1);
  return layers.find((layer, at) => at > floor && (/^(hazard-areas|infra-)/.test(layer.id) || layer.type === "symbol"
    || (layer.type === "line" && /^boundaries/.test(layer.id))))?.id;
}

/** How the clouds are painted in each look: a touch more see-through over the photos, greyer over pale land. */
export function cloudPaint(look: string | undefined): { "raster-opacity": number; "raster-brightness-max": number } {
  switch (look) {
    case "satellite": return { "raster-opacity": 0.75, "raster-brightness-max": 1 };
    case "terrain": return { "raster-opacity": 0.8, "raster-brightness-max": 0.85 };
    case "seabed": return { "raster-opacity": 0.8, "raster-brightness-max": 1 };
    default: return { "raster-opacity": 0.85, "raster-brightness-max": 1 };
  }
}

/** The style ids of the three picture layers, bottom to top. */
export const RASTER_IDS = ["space-clouds", "space-aurora", "space-radio"] as const;
export type RasterId = typeof RASTER_IDS[number];
