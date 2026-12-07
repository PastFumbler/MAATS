// The natural hazards' reckoning (docs/ARCHITECTURE.md, "Natural hazards"):
// the checking of what arrives, the symbol and colour of each kind, which
// symbols show at which zoom, and the words of the card, the hover card, the
// switch and the bottom strip. Plain reckoning, no page: tested by
// hazardlogic.test.ts.
//
// Every word of a hazard came from a feed: it is put on the page as plain
// text only.

import { choosePins, newsAge, isHttps, PIN_SPACING_PIXELS, SPOT_RADIUS_PIXELS } from "./newslogic";
import type { PinChoice } from "./newslogic";
import { GLYPHS } from "./newsglyphs";
import type { GlyphPart } from "./newsglyphs";
import type { Hazard, HazardAlert, HazardKind, NewsAlert, NewsPin, SourceStatus } from "./protocol";
import { dayWords, timeWords } from "./raceslogic";

export const HAZARD_KINDS: readonly HazardKind[] = ["earthquake", "tornado", "flood", "storm", "wildfire", "volcano", "ice"];

/** What each kind is called on the card, the hover card and the Settings panel. */
export const HAZARD_KIND_WORDS: Record<HazardKind, string> = {
  earthquake: "Earthquake", tornado: "Tornado warning", flood: "Flood", storm: "Storm", wildfire: "Wildfire",
  volcano: "Volcano", ice: "Iceberg or sea ice",
};

/** The three severities in words (1 to 3); the colours are the news colours (palette.ts, NEWS_COLOURS). */
export const HAZARD_SEVERITY_WORDS = ["", "Minor", "Serious", "Severe"] as const;

/** At most this many hazards are held (the engine sends at most 600). */
export const HAZARDS_AT_MOST = 600;
export const HAZARD_ALERTS_AT_MOST = 20;
const FACTS_AT_MOST = 8;
const RINGS_AT_MOST = 8;
const RING_POINTS_AT_MOST = 400;
const TRACK_POINTS_AT_MOST = 60;

const ID = /^h:[a-z0-9-]{1,24}:[A-Za-z0-9._-]{1,64}$/;
const SOURCE_ID = /^[a-z0-9-]{1,24}$/;
const HOST = /^[a-z0-9.-]{1,80}$/;

export function isHazardId(id: unknown): id is string {
  return typeof id === "string" && ID.test(id);
}

// ---------------------------------------------------------------- the symbols

/** A funnel of lines, narrowing and leaning as it goes down: a tornado. Drawn for Planeteer - MAATS. */
export const TORNADO_GLYPH: readonly GlyphPart[] = [
  { d: "M2.5 4H21.5M4.5 8.5H18.5M7 13H16.5M9.5 17.5H15M12 21.5H14", width: 2.6 },
];
/** An iceberg: its peak above the water line, its larger part below. Drawn for Planeteer - MAATS. */
export const ICE_GLYPH: readonly GlyphPart[] = [
  { d: "M4 13L8.5 6.2L10.8 8.4L14.2 3.5L20 13Z", fill: true },
  { d: "M2 15.6H22", width: 2 },
  { d: "M5.5 18.2L8.6 21.5H15.6L18.8 18", width: 2 },
];
/**
 * The plate every hazard symbol stands on: a diamond, like a road sign that
 * warns of danger, so that a hazard is never taken for a news circle.
 */
export const PLATE: readonly GlyphPart[] = [
  { d: "M12 1.8L22.2 12L12 22.2L1.8 12Z", fill: true },
  { d: "M12 1.8L22.2 12L12 22.2L1.8 12Z", width: 1.6 },
];

/**
 * The glyph of each kind: the news symbols' own where the kind is one of
 * them (newsglyphs.ts), and the two drawn for the hazards (tornado, ice).
 */
export const HAZARD_GLYPHS: Record<HazardKind, readonly GlyphPart[]> = {
  earthquake: GLYPHS.earthquake, flood: GLYPHS.flood, storm: GLYPHS.storm, wildfire: GLYPHS.wildfire,
  volcano: GLYPHS.volcano, tornado: TORNADO_GLYPH, ice: ICE_GLYPH,
};

/** The pictures of the hazards' atlas, in its order: the plate, then one glyph per kind. */
export type HazardIcon = "plate" | HazardKind;
export const HAZARD_ICONS: readonly HazardIcon[] = ["plate", ...HAZARD_KINDS];

// ---------------------------------------------------------------- checking what arrives

const text = (value: unknown, most: number): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, most) : null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function cleanLine(raw: unknown, most: number, lonMost: number): [number, number][] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const line: [number, number][] = [];
  for (const point of raw.slice(0, most)) {
    if (!Array.isArray(point) || !finite(point[0]) || !finite(point[1])) return null;
    if (Math.abs(point[0]) > lonMost || Math.abs(point[1]) > 90) return null;
    line.push([point[0], point[1]]);
  }
  return line;
}

/** One hazard as the engine sent it, checked; null when anything about it is wrong. */
export function cleanHazard(raw: unknown): Hazard | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const kind = r.kind as HazardKind;
  const title = text(r.title, 120);
  if (!isHazardId(r.id) || !HAZARD_KINDS.includes(kind) || title === null) return null;
  if (typeof r.source_id !== "string" || !SOURCE_ID.test(r.source_id)) return null;
  if (r.severity !== 1 && r.severity !== 2 && r.severity !== 3) return null;
  if (!finite(r.lat) || !finite(r.lon) || Math.abs(r.lat) > 90 || Math.abs(r.lon) > 180 || !finite(r.time)) return null;
  if (r.until !== null && r.until !== undefined && !finite(r.until)) return null;
  const facts: [string, string][] = [];
  for (const fact of Array.isArray(r.facts) ? r.facts.slice(0, FACTS_AT_MOST) : []) {
    const label = Array.isArray(fact) ? text(fact[0], 40) : null;
    const value = Array.isArray(fact) ? text(fact[1], 200) : null;
    if (label && value) facts.push([label, value]);
  }
  let area: [number, number][][] | null = null;
  if (Array.isArray(r.area)) {
    area = r.area.slice(0, RINGS_AT_MOST).map((ring) => cleanLine(ring, RING_POINTS_AT_MOST, 540))
      .filter((ring): ring is [number, number][] => ring !== null && ring.length >= 4);
    if (area.length === 0) area = null;
  }
  const track = cleanLine(r.track, TRACK_POINTS_AT_MOST, 540);
  return {
    id: r.id, kind, source_id: r.source_id, title, severity: r.severity, lat: r.lat, lon: r.lon, time: r.time,
    until: finite(r.until) ? r.until : null, place: text(r.place, 160), facts,
    site: typeof r.site === "string" && HOST.test(r.site) ? r.site : null,
    credit: text(r.credit, 120) ?? "", credit_link: isHttps(r.credit_link) ? r.credit_link : null,
    area, track, alert: r.alert === true,
  };
}

/** The hazards of a message or an answer, checked: each once, at most HAZARDS_AT_MOST. */
export function cleanHazards(raw: unknown): Hazard[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const hazards: Hazard[] = [];
  for (const one of raw.slice(0, HAZARDS_AT_MOST * 2)) {
    const hazard = cleanHazard(one);
    if (!hazard || seen.has(hazard.id)) continue;
    seen.add(hazard.id);
    hazards.push(hazard);
    if (hazards.length >= HAZARDS_AT_MOST) break;
  }
  return hazards;
}

/** The alerts of a message, checked. */
export function cleanHazardAlerts(raw: unknown): HazardAlert[] {
  if (!Array.isArray(raw)) return [];
  const alerts: HazardAlert[] = [];
  for (const one of raw.slice(0, HAZARD_ALERTS_AT_MOST)) {
    if (!Array.isArray(one) || one.length !== 9) continue;
    const [id, severity, kind, title, source, time, seen, lat, lon] = one as unknown[];
    if (!isHazardId(id) || (severity !== 1 && severity !== 2 && severity !== 3) || !HAZARD_KINDS.includes(kind as HazardKind)) continue;
    const words = text(title, 160);
    if (!words || !finite(time) || !finite(seen) || !finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    alerts.push([id, severity, kind as HazardKind, words, text(source, 120) ?? "", time, seen, lat, lon]);
  }
  return alerts;
}

/**
 * A hazard's alert as the alert banner takes it (alertlogic.ts): a news
 * alert's shape, never a sinking. Its id ("h:...") tells the banner that a
 * click opens the hazard's card, not the News tab.
 */
export function asBannerAlert(alert: HazardAlert): NewsAlert {
  const [id, severity, , title, source, time, seen, lat, lon] = alert;
  return [id, severity, "alert", title, source, time, seen, false, lat, lon];
}

// ---------------------------------------------------------------- what shows at which zoom

type Box = [west: number, south: number, east: number, north: number];

/** A hazard as a news pin, for the news's own zoom rule. */
const pinOf = (hazard: Hazard): NewsPin => [hazard.id, hazard.lat, hazard.lon, hazard.severity, "alert", hazard.title];

/**
 * Which hazards show at a zoom: the news pins' rule ("News on the map", 1).
 * From zoom 6 every one; further out, 10 at the whole world and twice as many
 * for every zoom level in, the most severe and then the newest first, none
 * closer than 44 pixels to one kept. The ids in `always` (the card open, the
 * one just shown with "Show on map", an alert on the banner) are drawn
 * whatever the zoom. `hazards` come most severe first, then newest, as the
 * engine sends them.
 */
export function chooseHazards(hazards: readonly Hazard[], zoom: number, view: Box,
  always: ReadonlySet<string> = new Set(), radius = SPOT_RADIUS_PIXELS, spacing = PIN_SPACING_PIXELS,
  before: ReadonlySet<string> = new Set()): { shown: Hazard[]; choice: Omit<PinChoice<NewsPin>, "shown"> } {
  const byId = new Map(hazards.map((hazard) => [hazard.id, hazard]));
  const { shown, ...choice } = choosePins(hazards.map(pinOf), zoom, view, always, radius, spacing, before);
  return { shown: shown.map((pin) => byId.get(pin[0])!), choice };
}

// ---------------------------------------------------------------- words

/** "3 h ago", "just now". */
export function agoWords(seconds: number): string {
  const age = newsAge(seconds);
  return age === "now" ? "just now" : `${age} ago`;
}

/** "Sun 6 Dec, 14:05": a moment in the PC's time zone (or `zone`). */
export function momentWords(seconds: number, zone?: string): string {
  return `${dayWords(seconds, zone)}, ${timeWords(seconds, zone)}`;
}

/** When a warning ends, from now: "Ends in 25 min (14:30)", "Ended". Null without an end. */
export function untilWords(until: number | null, now: number, zone?: string): string | null {
  if (until === null) return null;
  if (until <= now) return "Ended";
  const left = until - now;
  const span = left < 3600 ? `${Math.max(1, Math.round(left / 60))} min` : `${Math.round(left / 360) / 10} h`;
  return `Ends in ${span} (${left >= 20 * 3600 ? momentWords(until, zone) : timeWords(until, zone)})`;
}

/** The time line's label: a warning is issued, a quake happens, an event is last reported. */
export function timeLabel(hazard: Pick<Hazard, "kind" | "until">): string {
  if (hazard.until !== null) return "Issued";
  return hazard.kind === "earthquake" ? "Happened" : "Last reported";
}

/** What the card shows (ui/hazardpanel.ts), in plain words. */
export interface HazardCard {
  kind: string; title: string; place: string | null; severity: string;
  rows: [label: string, value: string][];
  /** Who it comes from, as their terms ask: the credit, and where it links to (null: plain words). */
  credit: string; creditLink: string | null;
  /** The page the open button opens, by its host; null: there is none, and no button. */
  site: string | null;
}

export function hazardCard(hazard: Hazard, now: number, zone?: string): HazardCard {
  const rows: [string, string][] = [
    ["How serious", HAZARD_SEVERITY_WORDS[hazard.severity]],
    [timeLabel(hazard), `${agoWords(now - hazard.time)} (${momentWords(hazard.time, zone)})`],
  ];
  const until = untilWords(hazard.until, now, zone);
  if (until) rows.push(["Until", until]);
  rows.push(...hazard.facts);
  return {
    kind: HAZARD_KIND_WORDS[hazard.kind], title: hazard.title, place: hazard.place,
    severity: HAZARD_SEVERITY_WORDS[hazard.severity], rows,
    credit: hazard.credit, creditLink: hazard.credit_link, site: hazard.site,
  };
}

/** The hover card's words: what it is and how serious, then where and when. */
export function hoverWords(hazard: Hazard, now: number, zone?: string): { kind: string; rows: [string, string][] } {
  const rows: [string, string][] = [];
  if (hazard.place) rows.push(["Where", hazard.place]);
  const until = hazard.until !== null && hazard.until > now ? untilWords(hazard.until, now, zone) : null;
  rows.push(until ? ["Until", until] : [timeLabel(hazard), agoWords(now - hazard.time)]);
  return { kind: `${HAZARD_KIND_WORDS[hazard.kind]}, ${HAZARD_SEVERITY_WORDS[hazard.severity].toLowerCase()}`, rows };
}

const hazardsOf = (sources: readonly SourceStatus[]): SourceStatus[] => sources.filter((source) => source.kind === "hazards");

/**
 * What the Hazards switch says while on: how many are on the map, or "loading" before the first answers.
 * `shown`: while a hazard filter is set, how many pass it ("12 of 16"; docs/ARCHITECTURE.md, "Hazard
 * filters"); null with no filter.
 */
export function switchWords(hazards: readonly Hazard[], sources: readonly SourceStatus[], shown: number | null = null): string {
  if (hazards.length === 0 && hazardsOf(sources).some((source) => source.state === "connecting")) return "loading";
  return shown === null ? String(hazards.length) : `${shown} of ${hazards.length}`;
}

/** What the Hazards light's tooltip always says. */
export const HAZARDS_TIP = "Earthquakes, storms, fires, volcanoes, floods and ice, and US tornado and flood warnings. "
  + "Not a warning service: for safety, follow your local authorities.";
