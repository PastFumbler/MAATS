// The natural hazards' reckoning (docs/ARCHITECTURE.md, "Natural hazards"):
// the checking of what arrives, the symbol and colour of each kind, which
// symbols show at which zoom, and the words of the card, the hover card, the
// switch and the bottom strip. Plain reckoning, no page: tested by
// hazardlogic.test.ts.
//
// Every word of a hazard came from a feed: it is put on the page as plain
// text only.
//
// A disease outbreak (kind "outbreak", docs/ARCHITECTURE.md, "Disease
// outbreaks") is a hazard whose symbol marks one country of an agency's
// notice: its card says the agency's own level in the agency's own words, and
// never "How serious" (outbreaklogic.ts holds the notices' own reckoning).

import { choosePins, newsAge, isHttps, PIN_SPACING_PIXELS, SPOT_RADIUS_PIXELS } from "./newslogic";
import type { PinChoice } from "./newslogic";
import { GLYPHS } from "./newsglyphs";
import type { GlyphPart } from "./newsglyphs";
import { AGENCY_LEVELS, dateWords, isOutbreakId, memberRows, OUTBREAK_NOTE, outbreakKindLine, outbreakLevelLine, outbreakRows }
  from "./outbreaklogic";
import type { Hazard, HazardAlert, HazardKind, NewsAlert, NewsPin, OutbreakNotice, SourceStatus } from "./protocol";
import { dayWords, timeWords } from "./raceslogic";

export const HAZARD_KINDS: readonly HazardKind[] = ["earthquake", "tornado", "flood", "storm", "wildfire", "volcano", "ice",
  "outbreak"];

/** What each kind is called on the card, the hover card and the Settings panel. */
export const HAZARD_KIND_WORDS: Record<HazardKind, string> = {
  earthquake: "Earthquake", tornado: "Tornado warning", flood: "Flood", storm: "Storm", wildfire: "Wildfire",
  volcano: "Volcano", ice: "Iceberg or sea ice", outbreak: "Disease outbreak",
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
 * A germ: a round body with two specks in it and eight short spokes, each
 * ending in a dot: a disease outbreak. Drawn for Planeteer - MAATS.
 */
export const OUTBREAK_GLYPH: readonly GlyphPart[] = [
  {
    d: "M17.2 12A5.2 5.2 0 1 1 6.8 12A5.2 5.2 0 1 1 17.2 12Z"
      + "M11.9 10.6A1.5 1.5 0 1 0 8.9 10.6A1.5 1.5 0 1 0 11.9 10.6Z"
      + "M15.1 13.8A1.3 1.3 0 1 0 12.5 13.8A1.3 1.3 0 1 0 15.1 13.8Z",
    fill: true, evenodd: true,
  },
  { d: "M17.2 12H19.6M6.8 12H4.4M12 6.8V4.4M12 17.2V19.6M15.7 8.3L17.4 6.6M8.3 15.7L6.6 17.4M15.7 15.7L17.4 17.4M8.3 8.3L6.6 6.6", width: 1.9 },
  {
    d: "M22.6 12A1.5 1.5 0 1 1 19.6 12A1.5 1.5 0 1 1 22.6 12Z M4.4 12A1.5 1.5 0 1 1 1.4 12A1.5 1.5 0 1 1 4.4 12Z"
      + "M13.5 2.9A1.5 1.5 0 1 1 10.5 2.9A1.5 1.5 0 1 1 13.5 2.9Z M13.5 21.1A1.5 1.5 0 1 1 10.5 21.1A1.5 1.5 0 1 1 13.5 21.1Z"
      + "M19.3 5.7A1.5 1.5 0 1 1 16.3 5.7A1.5 1.5 0 1 1 19.3 5.7Z M7.7 18.3A1.5 1.5 0 1 1 4.7 18.3A1.5 1.5 0 1 1 7.7 18.3Z"
      + "M19.3 18.3A1.5 1.5 0 1 1 16.3 18.3A1.5 1.5 0 1 1 19.3 18.3Z M7.7 5.7A1.5 1.5 0 1 1 4.7 5.7A1.5 1.5 0 1 1 7.7 5.7Z",
    fill: true,
  },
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
  volcano: GLYPHS.volcano, tornado: TORNADO_GLYPH, ice: ICE_GLYPH, outbreak: OUTBREAK_GLYPH,
};

/** The pictures of the hazards' atlas, in its order: the plate, then one glyph per kind. */
export type HazardIcon = "plate" | HazardKind;
export const HAZARD_ICONS: readonly HazardIcon[] = ["plate", ...HAZARD_KINDS];

// ---------------------------------------------------------------- checking what arrives

/** The other agencies one outbreak symbol stands for, at most. */
const ALSO_AT_MOST = 6;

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
  // An outbreak's symbol names its notice, the agency's own level and the agency; without them it is dropped. An
  // agency that gives no levels (the window knows which) has none; `also`: the other agencies' notices it stands for.
  let notice: string | null = null, level: number | null = null, agency: string | null = null;
  let also: string[] | null = null;
  if (kind === "outbreak") {
    if (!isOutbreakId(r.notice) || typeof r.agency !== "string" || !SOURCE_ID.test(r.agency)) return null;
    const most = AGENCY_LEVELS[r.agency]?.levels ?? 10;
    if (most === 0) {
      if (r.level !== null && r.level !== undefined) return null;
    } else if (typeof r.level !== "number" || !Number.isInteger(r.level) || r.level < 1 || r.level > most) return null;
    notice = r.notice;
    level = most === 0 ? null : r.level as number;
    agency = r.agency;
    also = Array.isArray(r.also) ? r.also.filter((id): id is string => isOutbreakId(id) && id !== notice)
      .slice(0, ALSO_AT_MOST) : [];
  }
  return {
    id: r.id, kind, source_id: r.source_id, title, severity: r.severity, lat: r.lat, lon: r.lon, time: r.time,
    until: finite(r.until) ? r.until : null, place: text(r.place, 160), facts,
    site: typeof r.site === "string" && HOST.test(r.site) ? r.site : null,
    credit: text(r.credit, 120) ?? "", credit_link: isHttps(r.credit_link) ? r.credit_link : null,
    area, track, alert: r.alert === true, notice, level, agency, also,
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

/**
 * A hazard as a news pin, for the news's own zoom rule (an outbreak ranks by its agency's level, among outbreaks
 * only; a report of an agency that gives no levels ranks with level 1's, the newest first).
 */
const pinOf = (hazard: Hazard): NewsPin =>
  [hazard.id, hazard.lat, hazard.lon, hazard.kind === "outbreak" ? (hazard.level ?? 1) as NewsPin[3] : hazard.severity, "alert",
    hazard.title];

/**
 * Which hazards show at a zoom: the news pins' rule ("News on the map", 1).
 * From zoom 6 every one; further out, 10 at the whole world and twice as many
 * for every zoom level in, the most severe and then the newest first, none
 * closer than 44 pixels to one kept. The ids in `always` (the card open, the
 * one just shown with "Show on map", an alert on the banner) are drawn
 * whatever the zoom. `hazards` come most severe first, then newest, as the
 * engine sends them.
 *
 * The disease outbreaks are chosen in a second round by the same rule (a
 * budget of their own), the highest level and then the newest first, kept
 * apart from the symbols the first round kept: so that minor earthquakes
 * never crowd out a level 4 notice, and no agency's level is weighed
 * against a hazard's severity.
 */
export function chooseHazards(hazards: readonly Hazard[], zoom: number, view: Box,
  always: ReadonlySet<string> = new Set(), radius = SPOT_RADIUS_PIXELS, spacing = PIN_SPACING_PIXELS,
  before: ReadonlySet<string> = new Set()): { shown: Hazard[]; choice: Omit<PinChoice<NewsPin>, "shown"> } {
  const byId = new Map(hazards.map((hazard) => [hazard.id, hazard]));
  const natural = hazards.filter((hazard) => hazard.kind !== "outbreak");
  const first = choosePins(natural.map(pinOf), zoom, view, always, radius, spacing, before);
  if (natural.length === hazards.length) {
    const { shown, ...choice } = first;
    return { shown: shown.map((pin) => byId.get(pin[0])!), choice };
  }
  const taken = first.shown.map((pin) => [pin[1], pin[2]] as [number, number]);
  const outbreaks = hazards.filter((hazard) => hazard.kind === "outbreak");
  const second = choosePins(outbreaks.map(pinOf), zoom, view, always, radius, spacing, before, taken);
  const kept = new Set([...first.shown, ...second.shown].map((pin) => pin[0]));
  return {
    shown: hazards.filter((hazard) => kept.has(hazard.id)),
    choice: { budget: first.budget, inView: first.inView + second.inView, thinned: first.thinned + second.thinned },
  };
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

/** The time line's label: a warning is issued, a quake happens, an event is last reported, a notice posted or updated. */
export function timeLabel(hazard: Pick<Hazard, "kind" | "until">): string {
  if (hazard.kind === "outbreak") return "Posted or updated";
  if (hazard.until !== null) return "Issued";
  return hazard.kind === "earthquake" ? "Happened" : "Last reported";
}

/** What the card shows (ui/hazardpanel.ts), in plain words. */
export interface HazardCard {
  kind: string; title: string; place: string | null; severity: string;
  /** The line under the title: "Earthquake, severe", "Disease outbreak, CDC level 2". */
  line: string;
  /** Under the facts: the note that goes with this kind. */
  note: string;
  rows: [label: string, value: string][];
  /** Who it comes from, as their terms ask: the credit, and where it links to (null: plain words). */
  credit: string; creditLink: string | null;
  /** The page the open button opens, by its host; null: there is none, and no button. */
  site: string | null;
  /**
   * A disease outbreak that stands for other agencies' reports too: their rows, under "Also reported by", and one
   * "Open <agency>'s page" button each (the notice's id, for the open route). Empty otherwise.
   */
  also: [label: string, value: string][];
  alsoPages: { id: string; words: string }[];
}

export function hazardCard(hazard: Hazard, now: number, zone?: string): HazardCard {
  // A disease outbreak's symbol whose notice is not held (left out by the checks): its agency's level and date,
  // never "How serious" (its severity is a fixed 1 that means nothing).
  const outbreak = hazard.kind === "outbreak";
  const rows: [string, string][] = outbreak ? [[timeLabel(hazard), dateWords(hazard.time)]] : [
    ["How serious", HAZARD_SEVERITY_WORDS[hazard.severity]],
    [timeLabel(hazard), `${agoWords(now - hazard.time)} (${momentWords(hazard.time, zone)})`],
  ];
  const until = untilWords(hazard.until, now, zone);
  if (until) rows.push(["Until", until]);
  rows.push(...hazard.facts);
  return {
    kind: HAZARD_KIND_WORDS[hazard.kind], title: hazard.title, place: hazard.place,
    severity: outbreak ? "" : HAZARD_SEVERITY_WORDS[hazard.severity], rows,
    line: outbreak ? hoverWords(hazard, now, zone).kind
      : `${HAZARD_KIND_WORDS[hazard.kind]}, ${HAZARD_SEVERITY_WORDS[hazard.severity].toLowerCase()}`,
    note: outbreak ? OUTBREAK_NOTE : HAZARD_NOTE,
    credit: hazard.credit, creditLink: hazard.credit_link, site: hazard.site, also: [], alsoPages: [],
  };
}

/** The note under a natural hazard's facts. */
export const HAZARD_NOTE = "Shown for awareness only. For your safety, follow your local authorities' warnings.";

/**
 * The card of a disease outbreak notice (docs/ARCHITECTURE.md, "Disease outbreaks"): opened from one of its
 * symbols (`symbol`, whose country is "Where") or from the Outbreaks list for a notice with none on the map
 * (`symbol` null). `hazards`: every hazard held, for the other countries it is on the map in. No "How serious".
 * `members`: the other agencies' notices the symbol stands for (the same disease in the same country), in agency
 * order: their rows under "Also reported by", and a button for each one's page.
 */
export function outbreakCard(notice: OutbreakNotice, symbol: Hazard | null, hazards: readonly Hazard[],
  now: number, members: readonly OutbreakNotice[] = []): HazardCard {
  // The other countries in the notice's own order (its title's).
  const others = notice.symbols.filter((id) => id !== symbol?.id)
    .map((id) => hazards.find((one) => one.id === id && one.notice === notice.id)?.place)
    .filter((place): place is string => typeof place === "string" && place !== "");
  return {
    kind: HAZARD_KIND_WORDS.outbreak, title: notice.title, place: symbol?.place ?? null, severity: "",
    rows: outbreakRows(notice, now, symbol, symbol ? others : []),
    line: outbreakKindLine(notice, symbol !== null), note: OUTBREAK_NOTE,
    credit: notice.credit, creditLink: notice.credit_link, site: notice.site,
    also: memberRows(members, now),
    alsoPages: members.filter((member) => member.site !== null)
      .map((member) => ({ id: member.id, words: `Open ${member.agency_name}'s page` })),
  };
}

/** "CDC" for an outbreak symbol's agency (the name the window knows, else its id in capitals). */
export const agencyName = (agency: string | null): string =>
  (agency ? AGENCY_LEVELS[agency]?.name ?? agency.toUpperCase() : "");

/**
 * The hover card's words: what it is and how serious, then where and when. An outbreak: "Disease outbreak, CDC
 * level 2" or "Disease outbreak, TravelHealthPro (UK) report", and "+ 2 more agencies" when it stands for others.
 */
export function hoverWords(hazard: Hazard, now: number, zone?: string): { kind: string; rows: [string, string][] } {
  if (hazard.kind === "outbreak") {
    const rows: [string, string][] = [];
    if (hazard.place) rows.push(["Where", hazard.place]);
    rows.push([timeLabel(hazard), dateWords(hazard.time)]);
    const count = hazard.also?.length ?? 0;
    const more = count ? ` + ${count} more ${count === 1 ? "agency" : "agencies"}` : "";
    const level = AGENCY_LEVELS[hazard.agency ?? ""]?.levels === 0 ? null : hazard.level ?? 1;
    return { kind: `${outbreakLevelLine({ agency_name: agencyName(hazard.agency), level })}${more}`, rows };
  }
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
export const HAZARDS_TIP = "Earthquakes, storms, fires, volcanoes, floods and ice, US tornado and flood warnings, and "
  + "disease outbreaks (CDC, UK TravelHealthPro and, if you switch it on, WHO). Not a warning service: for safety, "
  + "follow your local authorities.";
