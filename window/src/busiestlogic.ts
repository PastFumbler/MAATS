// Busiest places in the news (docs/ARCHITECTURE.md, "Busiest places in the news"): the reckoning of the
// News tab's "Busiest places" view. The engine counts (it holds every story of the last 24 hours; the
// window only ever gets the newest 300); this checks what it sent and puts it in words.
//
// Plain counts only: a place's colour is the news colour of its most serious story (notice, warning,
// severe), never a level of its own.

import { areaName, SEVERITY_WORDS } from "./newslogic";

/** Places shown before "More places". */
export const BUSY_SHOWN = 10;
/** Places in one answer, at most (the engine's BUSIEST_PLACES_MOST). */
export const BUSY_PLACES_AT_MOST = 20;
/** The hours counted (the engine's BUSIEST_HOURS). */
export const BUSY_HOURS = 24;
/** A place's key: a country's (as the country card's) or a named water's ("w:strait-of-hormuz"). */
export const BUSY_KEY = /^(?:[A-Z]{2}|A3:[A-Z0-9]{3}|w:[a-z0-9-]{1,80})$/;
/** The one line under the heading: what is counted. */
export const BUSY_NOTE = "Stories held in the last 24 hours that name each place or lie in it. A story told by "
  + "several publishers counts once; a story can count for more than one place.";

export type BusyKind = "country" | "waters";
/** How a story counts for a place: lies in it, names it, at a port just off its coast, at the named water. */
export type BusyHow = "in" | "names" | "port" | "at";

export interface BusyNewest { id: string; title: string; source: string; published: number }

export interface BusyPlace {
  key: string;
  /** As the engine names it; shown through placeName ("Sea off Malta", not "... (approximate area)"). */
  name: string;
  kind: BusyKind;
  count: number; press: number; official: number;
  /** The most serious of its stories: 0 information, 1 notice, 2 warning, 3 severe. */
  severity: 0 | 1 | 2 | 3;
  newest: BusyNewest | null;
  lat: number; lon: number;
  bbox: [west: number, south: number, east: number, north: number];
}

/** GET /api/news/busiest, checked. */
export interface Busiest {
  on: boolean; rev: number;
  stories: number; placed: number;
  places: BusyPlace[];
}

const NEWS_ID = /^n:[a-z0-9-]+:[0-9a-f]{12}$/;
const KINDS: readonly string[] = ["country", "waters"];
const NAME_AT_MOST = 80;
const TITLE_AT_MOST = 300;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const whole = (value: unknown): number | null =>
  (finite(value) && value >= 0 && Number.isInteger(value) ? value : null);
const line = (value: unknown, atMost: number): string =>
  (typeof value === "string" ? value.slice(0, atMost) : "").replace(/\s+/g, " ").trim();

export function isBusyKey(key: unknown): key is string {
  return typeof key === "string" && BUSY_KEY.test(key);
}

function cleanNewest(raw: unknown): BusyNewest | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const [id, title, source, published] = raw as unknown[];
  const said = line(title, TITLE_AT_MOST);
  if (typeof id !== "string" || !NEWS_ID.test(id) || !said || !finite(published)) return null;
  return { id, title: said, source: line(source, NAME_AT_MOST), published };
}

/** One place of the answer, or null when it is not one (a wrong key, kind, severity, count, point or box). */
export function cleanPlace(raw: unknown): BusyPlace | null {
  if (typeof raw !== "object" || raw === null) return null;
  const place = raw as Record<string, unknown>;
  const name = line(place.name, NAME_AT_MOST);
  const count = whole(place.count), press = whole(place.press), official = whole(place.official);
  const severity = place.severity;
  if (!isBusyKey(place.key) || !name || !KINDS.includes(place.kind as string)) return null;
  if (count === null || press === null || official === null || press + official !== count) return null;
  if (severity !== 0 && severity !== 1 && severity !== 2 && severity !== 3) return null;
  if (!finite(place.lat) || !finite(place.lon) || Math.abs(place.lat) > 90 || Math.abs(place.lon) > 180) return null;
  const box = place.bbox;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(finite)) return null;
  const [west, south, east, north] = box as [number, number, number, number];
  if (south > north || Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180) {
    return null;
  }
  return {
    key: place.key, name, kind: place.kind as BusyKind, count, press, official, severity,
    newest: cleanNewest(place.newest), lat: place.lat, lon: place.lon, bbox: [west, south, east, north],
  };
}

/**
 * The answer of GET /api/news/busiest, checked: null when it is not one. A place that is not one, or a key
 * twice, is left out; at most BUSY_PLACES_AT_MOST, in the engine's order. While the layer is off: on false,
 * no places.
 */
export function cleanBusiest(raw: unknown): Busiest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const answer = raw as Record<string, unknown>;
  if (typeof answer.on !== "boolean") return null;
  const rev = whole(answer.rev) ?? 0;
  if (!answer.on) return { on: false, rev, stories: 0, placed: 0, places: [] };
  const places: BusyPlace[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(answer.places) ? answer.places : []) {
    if (places.length === BUSY_PLACES_AT_MOST) break;
    const place = cleanPlace(one);
    if (!place || seen.has(place.key)) continue;
    seen.add(place.key);
    places.push(place);
  }
  const stories = whole(answer.stories) ?? 0;
  const placed = Math.min(stories, whole(answer.placed) ?? 0);
  return { on: true, rev, stories, placed, places };
}

/** What changes what the list shows: the list is rebuilt only when this does. */
export function busyKey(answer: Busiest | null): string {
  if (!answer) return "";
  return JSON.stringify([answer.stories, answer.placed, answer.places.map((place) => [place.key, place.name,
    place.count, place.press, place.official, place.severity, place.newest])]);
}

/** A place's name as shown: a rough sea area without its "(approximate area)". */
export function placeName(place: Pick<BusyPlace, "name" | "kind">): string {
  return place.kind === "waters" ? areaName(place.name) || place.name : place.name;
}

/** Countries whose name is said with "the" in a sentence: "the Netherlands", "the United States". */
const WITH_THE = /^(?:United |Netherlands$|Philippines$|Bahamas$|Gambia$|Czech Republic$|Central African |Democratic Republic|Republic of |Dominican Republic$|Maldives$|Marshall Islands$|Solomon Islands$|Comoros$|Seychelles$)/;

/** A place's name inside a sentence: a country's with "the" where it takes one ("Lies in the Netherlands"). */
export function theName(name: string, kind: BusyKind = "country"): string {
  return kind === "country" && WITH_THE.test(name) ? `the ${name}` : name;
}

/** A water inside a sentence: "the Red Sea", "the sea off Malta". */
function waterWords(name: string): string {
  return /^sea off /i.test(name) ? `the sea off ${name.slice(8)}` : `the ${name.replace(/^the /i, "")}`;
}

/** "1 story", "3 stories". */
export function countWords(count: number): string {
  return count === 1 ? "1 story" : `${count} stories`;
}

/** "2 from the press, 1 official notice"; just one part when the other is none. */
export function splitWords(press: number, official: number): string {
  const parts: string[] = [];
  if (press) parts.push(`${press} from the press`);
  if (official) parts.push(official === 1 ? "1 official notice" : `${official} official notices`);
  return parts.join(", ");
}

/** The most serious story, in the news's own words (never a level of the place). */
export function severityWords(severity: number): string {
  switch (severity) {
    case 1: return "most serious a notice";
    case 2: return "most serious a warning";
    case 3: return `most serious ${SEVERITY_WORDS[3].toLowerCase()}`;
    default: return "no notice or warning among them";
  }
}

/** The tooltip and the screen reader's words of a row: "Greece: 3 stories in the last 24 hours (...)". */
export function rowLabel(place: BusyPlace, age: string): string {
  const split = splitWords(place.press, place.official);
  let words = `${placeName(place)}: ${countWords(place.count)} in the last ${BUSY_HOURS} hours`
    + `${split ? ` (${split})` : ""}, ${severityWords(place.severity)}.`;
  if (place.newest) words += ` Newest: ${place.newest.title}, ${age === "now" ? "now" : `${age} ago`}.`;
  return words;
}

/** The line under the list: how many stories were counted, and how many name no place. */
export function footWords(stories: number, placed: number): string {
  const none = Math.max(0, stories - placed);
  const from = stories === 1 ? "From 1 story of the last 24 hours" : `From ${stories} stories of the last 24 hours`;
  if (none === 0) return `${from}.`;
  return `${from}; ${none} ${none === 1 ? "names" : "name"} no country or named sea.`;
}

/** Where the view stands, for the words in place of the list. */
export interface BusyState {
  /** An answer has been read since the view was shown. */
  loaded: boolean;
  /** The last ask failed. */
  failed: boolean;
  /** A news source is still on its first answer. */
  fetching: boolean;
  /** Every topic is unticked. */
  noTopics: boolean;
  answer: Busiest | null;
}

/** The words in place of the list, or "" when the list says it all. */
export function emptyWords(state: BusyState): string {
  if (state.noTopics) return "No topic is ticked: choose some under Topics";
  if (!state.loaded || !state.answer) return state.failed ? "The engine did not answer. Trying again" : "Counting the news";
  const { stories, places } = state.answer;
  if (stories === 0) return state.fetching ? "Fetching the news" : `No news in the last ${BUSY_HOURS} hours`;
  if (places.length === 0) {
    return stories === 1 ? `The 1 story of the last ${BUSY_HOURS} hours names no country or named sea`
      : `None of the ${stories} stories of the last ${BUSY_HOURS} hours names a country or a named sea`;
  }
  return "";
}

/**
 * Why a story is in a place's news, under its headline. `place`: where the story itself was placed; `kind`:
 * the place's ("Names the Netherlands", "Names the Red Sea").
 */
export function whyWords(how: BusyHow | undefined, name: string, place: string | null, kind: BusyKind = "country"): string {
  const called = theName(name, kind);
  switch (how) {
    case "in": return `Lies in ${called}`;
    case "names": return `Names ${kind === "waters" ? waterWords(name) : called}`;
    case "port": return place ? `At the ${place.replace(/^the /i, "")}, beside ${called}` : `At a port beside ${called}`;
    case "at": return /^sea off /i.test(name) ? `At sea off ${name.slice(8)}` : `At the ${name.replace(/^the /i, "")}`;
    default: return "";
  }
}

/**
 * The count over a place's news: "3 stories for Greece in the last 24 hours". `name` as it stands in a
 * sentence (theName). `shown`: how many of them the list holds, when fewer (the engine sends the newest 100).
 */
export function placeCountWords(count: number, name: string, shown = count): string {
  if (count === 0) return `No stories for ${name} in the last ${BUSY_HOURS} hours any more`;
  const words = `${countWords(count)} for ${name} in the last ${BUSY_HOURS} hours`;
  return shown < count ? `${words}, the newest ${shown} shown` : words;
}

/** The line over a place's news: what was counted for it. */
export function placeNoteWords(place: Pick<BusyPlace, "name" | "kind">): string {
  const name = placeName(place);
  const how = place.kind === "waters" ? `placed at the ${/^sea off /i.test(name) ? `sea${name.slice(3)}` : name.replace(/^the /i, "")}`
    : `that name ${theName(name, place.kind)} or lie in it`;
  return `Stories held in the last ${BUSY_HOURS} hours ${how}, newest first. A story told by several publishers `
    + "counts once.";
}
