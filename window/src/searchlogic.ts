// The parts of the search that are plain reckoning: no map, no page. Kept
// apart so that they can be tested without a browser. The rules are those of
// docs/ARCHITECTURE.md, "Search".
//
// Everything in an answer came from a feed by way of the engine: names, call
// signs, flags. It is checked here on arrival and only ever shown as plain text.

import { cleanShipFacts, passesFacts } from "./filterlogic";
import type { Judge } from "./filterlogic";
import { cleanPlaneFacts, passesPlaneFacts } from "./planefilterlogic";
import type { PlaneJudge } from "./planefilterlogic";
import type { PlaceShow } from "./placelogic";
import type {
  SearchAnswer, SearchMatch, SearchPlace, SearchPlaceKind, SearchPosition, SearchRemote, SearchResult,
} from "./protocol";

// ---------------------------------------------------------------- the text

/** A text must have at least this many letters or digits (as normalised) to be searched. */
export const KEY_AT_LEAST = 2;
/** The engine refuses a longer query. */
export const QUERY_AT_MOST = 64;
/** The window asks this long after the last key. */
export const ASK_AFTER_MS = 250;
/** The remote lookup is asked only after the text has stood still this long. */
export const REMOTE_AFTER_MS = 700;
/** An answer "busy" is asked once more, this much later, if the text is still the same. */
export const BUSY_AGAIN_MS = 2000;
/** At most this many rows are in sight; the rest scroll. */
export const ROWS_IN_SIGHT = 8;

/**
 * The same normalising as the engine's: accents dropped (NFKD), upper case,
 * and only A to Z and 0 to 9 kept. "St. Test-Éclair" is "STTESTECLAIR".
 */
export function normalise(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Whether a text is long enough to be searched. */
export function longEnough(text: string): boolean {
  return normalise(text).length >= KEY_AT_LEAST;
}

/** The query as it is sent: trimmed, and never longer than the engine takes. */
export function queryOf(text: string): string {
  return text.trim().slice(0, QUERY_AT_MOST);
}

// ---------------------------------------------------------------- checking what arrives

const RESULTS_AT_MOST = 50;
const FACT_AT_MOST = 80;
const SHIP_ID = /^s:\d{9}$/;
const PLANE_ID = /^p:(?:[0-9a-f]{6}|~[0-9a-z]{1,16})$/;
const MATCHES: readonly SearchMatch[] = ["imo", "mmsi", "hex", "callsign", "registration", "name"];
const REMOTE_BY: readonly SearchRemote["by"][] = ["callsign", "registration", "hex"];
const REMOTE_STATES: readonly SearchRemote["state"][] = ["offered", "found", "none", "failed", "busy"];

/** True for the id of a ship (`s:` nine digits) or a plane (`p:` six hex digits, or `p:~`). */
export function isObjectId(id: unknown): id is string {
  return typeof id === "string" && (SHIP_ID.test(id) || PLANE_ID.test(id));
}

const fact = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const line = value.replace(/\s+/g, " ").trim().slice(0, FACT_AT_MOST);
  return line || null;
};
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** One result as the page uses it, or null for one that is not usable. */
export function cleanResult(raw: unknown): SearchResult | null {
  if (typeof raw !== "object" || raw === null) return null;
  const one = raw as Record<string, unknown>;
  if (!isObjectId(one.id) || (one.kind !== 0 && one.kind !== 1)) return null;
  // The id and the kind must agree: a ship's id on a plane would track the wrong thing.
  if ((one.kind === 0) !== one.id.startsWith("s:")) return null;
  if (!finite(one.lat) || !finite(one.lon) || Math.abs(one.lat) > 90 || Math.abs(one.lon) > 180) return null;
  const group = finite(one.group) ? Math.round(one.group) : 3;
  return {
    id: one.id, kind: one.kind,
    cls: finite(one.cls) ? Math.max(0, Math.round(one.cls)) : 0,
    name: fact(one.name),
    match: MATCHES.includes(one.match as SearchMatch) ? one.match as SearchMatch : "name",
    group: (group <= 0 ? 0 : group >= 3 ? 3 : group) as SearchResult["group"],
    imo: fact(one.imo), mmsi: fact(one.mmsi), callsign: fact(one.callsign), flag: fact(one.flag),
    registration: fact(one.registration), hex: fact(one.hex), type: fact(one.type), operator: fact(one.operator),
    lat: one.lat, lon: one.lon,
    ts: finite(one.ts) ? one.ts : 0,
    near: fact(one.near),
    near_km: finite(one.near_km) && one.near_km >= 0 ? one.near_km : null,
    from: one.from === "remote" ? "remote" : "held",
    // Judged with the ship filter: only a ship's, and only when the engine sends them.
    ship_facts: one.kind === 0 ? cleanShipFacts(one.ship_facts) : null,
    // Judged with the plane filter: only a plane's ("Plane filters").
    plane_facts: one.kind === 1 ? cleanPlaneFacts(one.plane_facts) : null,
  };
}

/**
 * Whether a result is a ship (plane) that the ship (plane) filter in force
 * hides on the map ("hidden by your filter"). A result without facts is never marked.
 */
export function hiddenByFilter(result: SearchResult, judge: Judge, planeJudge?: PlaneJudge): boolean {
  if (result.kind === 1) {
    return !!planeJudge?.active && !!result.plane_facts && !passesPlaneFacts(planeJudge, result.plane_facts);
  }
  return judge.active && !!result.ship_facts && !passesFacts(judge, result.ship_facts);
}

/** The words after the facts line of a ship the filter hides. */
export const HIDDEN_WORDS = "hidden by your filter";

function cleanRemote(raw: unknown): SearchRemote | null {
  if (typeof raw !== "object" || raw === null) return null;
  const remote = raw as Record<string, unknown>;
  const value = fact(remote.value);
  if (!REMOTE_BY.includes(remote.by as SearchRemote["by"]) || !value
    || !REMOTE_STATES.includes(remote.state as SearchRemote["state"])) return null;
  return { by: remote.by as SearchRemote["by"], value, state: remote.state as SearchRemote["state"] };
}

// ---------------------------------------------------------------- places (docs/ARCHITECTURE.md, "Place search")

/** At most this many places in one answer. */
export const PLACES_AT_MOST = 8;
const CODES_AT_MOST = 3;
/** The ids of the place lists: GeoNames, Wikidata, Natural Earth, OurAirports, a country, a built-in strait. */
const PLACE_ID = /^(?:g:\d{1,12}|q:\d{1,12}|n:[0-9A-Za-z_-]{1,40}|a:[0-9A-Za-z_-]{1,20}|c:[A-Z]{2}|b:[a-z0-9-]{1,60})$/;
const PLACE_KINDS: readonly SearchPlaceKind[] = ["country", "town", "port", "airport", "sea"];
/** The zoom a place of each kind is flown to when the engine gives none that can be used. */
const KIND_ZOOM: Record<SearchPlaceKind, number> = { country: 4, town: 10, port: 12, airport: 12, sea: 5 };
const KIND_WHAT: Record<SearchPlaceKind, string> = { country: "Country", town: "Town", port: "Port", airport: "Airport", sea: "Sea" };
const CODE = /^[A-Z0-9]{2,6}$/;

const isLat = (value: unknown): value is number => finite(value) && Math.abs(value) <= 90;
const isLon = (value: unknown): value is number => finite(value) && Math.abs(value) <= 180;

/** A place of an answer, checked; null when it cannot be shown and flown to. */
export function cleanPlace(raw: unknown): SearchPlace | null {
  if (typeof raw !== "object" || raw === null) return null;
  const one = raw as Record<string, unknown>;
  if (typeof one.id !== "string" || !PLACE_ID.test(one.id)) return null;
  if (!PLACE_KINDS.includes(one.kind as SearchPlaceKind)) return null;
  if (!isLat(one.lat) || !isLon(one.lon)) return null;
  const kind = one.kind as SearchPlaceKind;
  const name = fact(one.name);
  if (!name) return null;
  const box = one.bbox;
  const bbox = Array.isArray(box) && box.length === 4 && isLon(box[0]) && isLat(box[1]) && isLon(box[2]) && isLat(box[3])
    && box[1] <= box[3] ? [box[0], box[1], box[2], box[3]] as [number, number, number, number] : null;
  const group = finite(one.group) ? Math.min(3, Math.max(0, Math.round(one.group))) : 3;
  const codes = (Array.isArray(one.codes) ? one.codes : [])
    .filter((code): code is string => typeof code === "string" && CODE.test(code)).slice(0, CODES_AT_MOST);
  return {
    id: one.id, kind, what: fact(one.what) ?? KIND_WHAT[kind], name,
    town: fact(one.town), region: fact(one.region), country: fact(one.country),
    cc: typeof one.cc === "string" && /^[A-Z]{2}$/.test(one.cc) ? one.cc : null,
    codes, match: one.match === "code" || one.match === "other" ? one.match : "name", group: group as SearchPlace["group"],
    also: fact(one.also),
    lat: one.lat, lon: one.lon, bbox,
    zoom: finite(one.zoom) && one.zoom >= 1 && one.zoom <= 16 ? one.zoom : KIND_ZOOM[kind],
  };
}

/** A typed position of an answer, checked; null when there is none or it is not a point. */
export function cleanPosition(raw: unknown): SearchPosition | null {
  if (typeof raw !== "object" || raw === null) return null;
  const one = raw as Record<string, unknown>;
  if (!isLat(one.lat) || !isLon(one.lon)) return null;
  return {
    lat: one.lat, lon: one.lon, near: fact(one.near),
    near_km: finite(one.near_km) && one.near_km >= 0 ? one.near_km : null,
  };
}

/**
 * An answer of GET /api/search, checked: results that are not usable are left
 * out (a wrong id, a kind other than 0 or 1, a position that is not two finite
 * numbers), facts that are not strings are null, at most 50 results. Null
 * when it is not an answer at all. The same for its places (at most 8) and
 * its typed position.
 */
export function cleanAnswer(raw: unknown): SearchAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const answer = raw as Record<string, unknown>;
  if (typeof answer.q !== "string") return null;
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(answer.results) ? answer.results : []) {
    if (results.length === RESULTS_AT_MOST) break;
    const result = cleanResult(one);
    if (!result || seen.has(result.id)) continue;
    seen.add(result.id);
    results.push(result);
  }
  const places: SearchPlace[] = [];
  for (const one of Array.isArray(answer.places) ? answer.places : []) {
    if (places.length === PLACES_AT_MOST) break;
    const place = cleanPlace(one);
    if (!place || seen.has(place.id)) continue;
    seen.add(place.id);
    places.push(place);
  }
  const lists = answer.place_lists;
  return {
    q: answer.q, key: typeof answer.key === "string" ? answer.key : normalise(answer.q),
    now: finite(answer.now) ? answer.now : Date.now() / 1000,
    short: answer.short === true,
    ships: answer.ships === "off" ? "off" : "on", planes: answer.planes === "off" ? "off" : "on",
    results, more: answer.more === true,
    remote: cleanRemote(answer.remote),
    places, position: cleanPosition(answer.position),
    place_lists: lists === "full" || lists === "fake" || lists === "none" ? lists : null,
    places_old: answer.places_old === true,
  };
}

// ---------------------------------------------------------------- the order of the rows

/** One line of the list: a choice (a ship or plane, a place, a typed position) or a heading. */
export type ListRow =
  | { type: "craft"; result: SearchResult }
  | { type: "place"; place: SearchPlace }
  | { type: "position"; position: SearchPosition }
  | { type: "head"; words: string };

/** The rows that can be chosen; headings are skipped by the keys. */
export type ChoiceRow = Extract<ListRow, { type: "craft" | "place" | "position" }>;

/** When both kinds are found, the section in front shows at most this many rows before the other. */
export const FIRST_AT_MOST = 5;

export const HEADS = {
  craft: "Ships and planes", places: "Places", moreCraft: "More ships and planes", morePlaces: "More places",
} as const;

/**
 * Said by the status line (role="status", so a screen reader hears it too)
 * when the engine has no place lists. REVIEWED: it was a line at the end of
 * the list, which a screen reader walking the options never read.
 */
export const NO_LISTS = "Places are not searched: the place lists are not downloaded. Get them in Settings > Data, "
  + "Download place lists. Typed positions such as 51.5, -0.1 work without them.";

/** Said by the status line for a text like an airport's code when the place lists are older than airport codes. */
export const OLD_LISTS = "Airport codes such as LAX need newer place lists: Settings > Data, Update place lists";

/** Said when nothing matches a text that has a number and a comma or a degree sign, but is no position. */
export const POSITION_HINT = "A position reads like 51.5, -0.1 (latitude up to 90, longitude up to 180)";

/** Said for a text written in other letters than Latin ones: nothing is left of it to search by. */
export const LATIN_HINT = "Ships, planes and places are found by their names in Latin letters";

/** A text with letters, none of them Latin. */
function otherLetters(text: string): boolean {
  return /\p{L}/u.test(text) && !/\p{Script=Latin}/u.test(text);
}

/** Whether the places go in front: the best place is a code or an exact name, and no ship or plane is. */
export function placesFirst(answer: SearchAnswer): boolean {
  const best = answer.places[0];
  return best !== undefined && best.group <= 1 && !answer.results.some((result) => result.group <= 1);
}

/**
 * The list as it is shown (docs/ARCHITECTURE.md, "Place search", "Sections"):
 * a typed position alone; else ships and planes and places in two sections,
 * the places in front when placesFirst(), the front one cut after
 * FIRST_AT_MOST rows when the other has rows, its rest after the other under
 * "More ...". Ships and planes alone have no heading, as before. (Missing
 * place lists are said by the status line: statusWords.)
 */
export function layoutRows(answer: SearchAnswer | null): ListRow[] {
  if (!answer) return [];
  if (answer.position) return [{ type: "position", position: answer.position }];
  const craft: ListRow[] = answer.results.map((result) => ({ type: "craft", result }));
  const places: ListRow[] = answer.places.map((place) => ({ type: "place", place }));
  const rows: ListRow[] = [];
  if (places.length === 0) rows.push(...craft);
  else if (craft.length === 0) rows.push({ type: "head", words: HEADS.places }, ...places);
  else {
    const front = placesFirst(answer);
    const [first, other] = front ? [places, craft] : [craft, places];
    const [firstHead, otherHead, moreHead] = front
      ? [HEADS.places, HEADS.craft, HEADS.morePlaces] : [HEADS.craft, HEADS.places, HEADS.moreCraft];
    rows.push({ type: "head", words: firstHead }, ...first.slice(0, FIRST_AT_MOST), { type: "head", words: otherHead }, ...other);
    if (first.length > FIRST_AT_MOST) rows.push({ type: "head", words: moreHead }, ...first.slice(FIRST_AT_MOST));
  }
  return rows;
}

/** The rows the keys walk, in the order shown. */
export function choiceRows(rows: readonly ListRow[]): ChoiceRow[] {
  return rows.filter((row): row is ChoiceRow => row.type !== "head");
}

// ---------------------------------------------------------------- a place's words

/**
 * The facts line of a place: its word, then the code's town or its region and
 * country, then its codes. "Port · Testhaven, Netherlands · NLQTH". The code
 * that found it is the bold one. Found by another name of the place, that
 * name ends the line, bold: "City · Hong Kong · also called Victoria".
 */
export function placeFacts(place: SearchPlace, key: string): FactPart[] {
  const parts: FactPart[] = [{ text: place.what, matched: false }];
  const where = [place.town, place.kind === "country" ? null : place.region, place.kind === "country" ? null : place.country]
    .filter((part): part is string => !!part && part !== place.name);
  if (where.length) parts.push({ text: where.join(", "), matched: false });
  for (const code of place.codes) parts.push({ text: code, matched: place.match === "code" && code === key });
  if (place.match === "other" && place.also) parts.push({ text: `also called ${place.also}`, matched: true });
  return parts;
}

/** The place's own name is what was typed: it is written in the accent colour, as a ship's name that matched. */
export function placeNameMatched(place: SearchPlace): boolean {
  return place.match === "name" && place.group <= 1;
}

/** The words under a place that is flown to as a box. */
export function placeWhere(place: SearchPlace): string {
  if (!place.bbox) return "";
  return place.kind === "country" ? "Shows the whole country" : "Shows the whole sea area";
}

/** The ping's words: "Testhaven, Netherlands"; a country or a sea alone. */
export function placeLabel(place: SearchPlace): string {
  if (place.kind === "country" || !place.country || place.country === place.name) return place.name;
  return `${place.name}, ${place.country}`;
}

/** The zoom a typed position is flown to. */
export const POSITION_ZOOM = 10;

/** The "place:show" of a place chosen in the list: no `from`, so the map side lets go of what it follows. */
export function placeShowOf(place: SearchPlace): PlaceShow {
  const show: PlaceShow = { lat: place.lat, lon: place.lon, label: placeLabel(place), sure: true, zoom: place.zoom };
  if (place.bbox) show.bbox = place.bbox;
  return show;
}

/** The "place:show" of a typed position. */
export function positionShowOf(position: SearchPosition): PlaceShow {
  return { lat: position.lat, lon: position.lon, label: positionWords(position.lat, position.lon), sure: true, zoom: POSITION_ZOOM };
}

/** The facts line of a typed position: "Typed position · near Testhaven, Netherlands". */
export function positionFacts(position: SearchPosition): string {
  return position.near ? `Typed position · near ${position.near}` : "Typed position";
}

// ---------------------------------------------------------------- words

/** One part of a result's facts line; `matched` is the field that found it (shown in bold). */
export interface FactPart { text: string; matched: boolean; }

/**
 * The facts line under a result's name. A ship: "IMO 1111117 · MMSI
 * 200000001 · QX7TW · Malta". A plane: "QX-TBA · 000B01 · Airbus A320neo
 * (A20N) · Borealis Air". Facts that are not known are left out.
 */
export function factParts(result: SearchResult): FactPart[] {
  const parts: FactPart[] = [];
  const add = (text: string | null, field: SearchMatch | null): void => {
    if (text) parts.push({ text, matched: field !== null && result.match === field });
  };
  if (result.kind === 0) {
    add(result.imo && `IMO ${result.imo}`, "imo");
    add(result.mmsi && `MMSI ${result.mmsi}`, "mmsi");
    // The call sign is in the name's place only for a plane; a ship's is a fact of its own.
    add(result.callsign, "callsign");
    add(result.flag, null);
  } else {
    // A plane's name is its call sign (else its registration): not said twice.
    if (result.callsign && result.callsign !== result.name) add(result.callsign, "callsign");
    if (result.registration !== result.name) add(result.registration, "registration");
    add(result.hex && result.hex.toUpperCase(), "hex");
    add(result.type, null);
    add(result.operator, null);
  }
  return parts;
}

/** Whether the name itself is what matched (then the name is the bold part). */
export function nameMatched(result: SearchResult): boolean {
  if (result.match === "name") return true;
  return result.kind === 1 && result.name !== null
    && ((result.match === "callsign" && result.callsign === result.name)
      || (result.match === "registration" && result.registration === result.name));
}

/** What the row's title says: the name, else the number of its id. */
export function titleOf(result: Pick<SearchResult, "name" | "id">): string {
  return result.name ?? result.id.slice(2).replace(/^~/, "").toUpperCase();
}

/** "45.80 N, 6.20 W". */
export function positionWords(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(2)} ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)} ${lon >= 0 ? "E" : "W"}`;
}

/** Where it is: "12 km from Port of Rotterdam", "at Port of Rotterdam", or the position. */
export function whereWords(result: Pick<SearchResult, "near" | "near_km" | "lat" | "lon">): string {
  if (result.near && result.near_km !== null) {
    return result.near_km < 1 ? `at ${result.near}` : `${Math.round(result.near_km)} km from ${result.near}`;
  }
  return positionWords(result.lat, result.lon);
}

/** How old a position is: "position 40 s old", "position 3 min old", "position 2 h old". */
export function ageWords(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  if (s < 2) return "position just now";
  if (s < 60) return `position ${s} s old`;
  if (s < 3600) return `position ${Math.floor(s / 60)} min old`;
  return `position ${Math.floor(s / 3600)} h old`;
}

/** What the status line under the box is to say. */
export interface StatusInput {
  /** The text in the box. */
  text: string;
  /** The answer for exactly this text, or null while none has come. */
  answer: SearchAnswer | null;
  /** The engine could not be asked, or answered with an error. */
  failed: boolean;
  /** The remote lookup for this text is on its way. */
  looking: boolean;
  /**
   * The remote lookup for this text will be asked in a moment (the engine
   * offered it, or said "busy" and is asked once more). REVIEWED: until it
   * was sent, the line said "Nothing transmitting now matches".
   */
  willLook?: boolean;
  /** The object chosen a moment ago was not in the picture within 3 seconds. */
  missed: boolean;
}

export const STATUS = {
  short: `Type at least ${KEY_AT_LEAST} letters or digits`,
  searching: "Searching",
  noEngine: "The engine did not answer",
  missed: "That ship or plane is no longer transmitting",
  remoteFailed: "adsb.fi did not answer. Type it again in a moment to ask again.",
  more: "More match than are listed: type more of it to narrow the list",
} as const;

function layersOff(answer: SearchAnswer): string {
  if (answer.ships === "off" && answer.planes === "off") return "Ships and planes are switched off: switch them on to search them";
  if (answer.ships === "off") return "Ships are switched off: switch on Ships to search them";
  if (answer.planes === "off") return "Planes are switched off: switch on Planes to search them";
  return "";
}

/** The one line under the box. Empty when the list says it all. */
export function statusWords(input: StatusInput): string {
  if (input.missed) return STATUS.missed;
  // Letters, but no Latin one ("東京", "Москва"): nothing is left of them to search by.
  if (!longEnough(input.text)) return otherLetters(input.text) ? LATIN_HINT : STATUS.short;
  if (input.failed) return STATUS.noEngine;
  const answer = input.answer;
  if (!answer) return STATUS.searching;
  // A typed position is all the answer: nothing else was searched.
  if (answer.position) return "";
  const remote = answer.remote;
  if ((input.looking || input.willLook) && remote) return `Looking up ${remote.value} at adsb.fi`;
  const off = layersOff(answer);
  const lines: string[] = [];
  if (remote?.state === "none") lines.push(`adsb.fi knows no plane transmitting as ${remote.value} now`);
  if (remote?.state === "failed") lines.push(STATUS.remoteFailed);
  const placesSearched = answer.place_lists === "full" || answer.place_lists === "fake";
  const nothing = answer.results.length === 0 && answer.places.length === 0;
  if (answer.results.length === 0) {
    const bothOff = answer.ships === "off" && answer.planes === "off";
    // Places were found: the list says it all (no "nothing matches"). With both layers
    // off, that they are off is the story (a ship's number searches no place either).
    if (lines.length === 0 && nothing && !bothOff) {
      if (placesSearched) {
        lines.push(`No ship, plane or place matches "${queryOf(input.text)}". `
          + "Ships and planes are found only while they send their position.");
      } else {
        lines.push(`Nothing transmitting now matches "${queryOf(input.text)}". `
          + "Only ships and planes sending their position now can be found.");
      }
    }
  }
  // Why a text found nothing that may have been meant as a position (with the layers off too).
  if (nothing && /\d/.test(input.text) && /[,°º]/.test(input.text)) lines.push(POSITION_HINT);
  // The engine gives the best 20: say that there are more, and how to reach them.
  if (answer.results.length > 0 && answer.more) lines.push(STATUS.more);
  if (off) lines.push(off);
  // Why places are missing (a status line is read by a screen reader; a line in the list was not).
  if (answer.place_lists === "none") lines.push(NO_LISTS);
  else if (answer.places_old && /^[A-Z]{3}$/.test(answer.key.replace(/ /g, ""))) lines.push(OLD_LISTS);
  return lines.join(". ").replace(/\.\. /g, ". ").replace(/\.\.$/, ".");
}

// ---------------------------------------------------------------- the keyboard in the list

/**
 * The chosen row after Down (+1) or Up (-1). -1 is the box itself: past the
 * last row the keyboard goes back to the box, and Up from the box goes to the last row.
 */
export function moveChoice(current: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1;
  if (step === 1) return current >= count - 1 ? -1 : current + 1;
  return current <= -1 ? count - 1 : current - 1;
}

// ---------------------------------------------------------------- when to ask adsb.fi

/**
 * A text asked about at adsb.fi is not asked again for this long (the engine
 * keeps a lookup's answer as long). REVIEWED: kept for the whole session, a
 * callsign answered "none" before take-off, or found once and gone from the
 * view since, could never be looked up again until the page was reloaded.
 */
export const REMOTE_KEEP_MS = 60_000;

/** What the box remembers about the remote lookups of the texts typed: key (normalised text) -> when (ms). */
export interface RemoteBook {
  /** When `remote=1` was asked for a key. */
  asked: Map<string, number>;
  /** When an answer "busy" was asked once more for a key. */
  retried: Map<string, number>;
}

export const newRemoteBook = (): RemoteBook => ({ asked: new Map(), retried: new Map() });

const askedLately = (when: Map<string, number>, key: string, nowMs: number): boolean => {
  const at = when.get(key);
  if (at === undefined) return false;
  if (nowMs - at < REMOTE_KEEP_MS) return true;
  when.delete(key);
  return false;
};

/**
 * Whether to ask `remote=1` for this answer: only when the engine offers a
 * lookup and it has not been asked for this text in the last minute. At most
 * once per settled text (the box asks only after a key was typed or it was
 * opened): never in a loop.
 */
export function wantsRemote(book: RemoteBook, answer: SearchAnswer, nowMs: number): boolean {
  return answer.remote?.state === "offered" && !askedLately(book.asked, answer.key, nowMs);
}

/** Whether an answer "busy" is to be asked once more (once per text a minute). */
export function wantsBusyRetry(book: RemoteBook, answer: SearchAnswer, nowMs: number): boolean {
  return answer.remote?.state === "busy" && !askedLately(book.retried, answer.key, nowMs);
}

/** `remote=1` was asked for this key now. */
export function noteAsked(book: RemoteBook, key: string, nowMs: number): void {
  book.asked.set(key, nowMs);
}

/** An answer "busy" was asked once more for this key now. */
export function noteRetried(book: RemoteBook, key: string, nowMs: number): void {
  book.retried.set(key, nowMs);
}

/**
 * The answer of a `remote=1` question came. adsb.fi did not answer ("failed"):
 * the text is forgotten at once, so that typing it again (as the status line
 * says) asks again; the engine keeps no failure either.
 */
export function noteRemoteAnswer(book: RemoteBook, answer: SearchAnswer): void {
  if (answer.remote?.state === "failed") {
    book.asked.delete(answer.key);
    book.retried.delete(answer.key);
  }
}
