// The parts of the search that are plain reckoning: no map, no page. Kept
// apart so that they can be tested without a browser. The rules are those of
// docs/ARCHITECTURE.md, "Search".
//
// Everything in an answer came from a feed by way of the engine: names, call
// signs, flags. It is checked here on arrival and only ever shown as plain text.

import { cleanShipFacts, passesFacts } from "./filterlogic";
import type { Judge } from "./filterlogic";
import type { SearchAnswer, SearchMatch, SearchRemote, SearchResult } from "./protocol";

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
  };
}

/**
 * Whether a result is a ship that the ship filter in force hides on the map
 * ("hidden by your filter"). A result without facts is never marked.
 */
export function hiddenByFilter(result: SearchResult, judge: Judge): boolean {
  return result.kind === 0 && judge.active && !!result.ship_facts && !passesFacts(judge, result.ship_facts);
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

/**
 * An answer of GET /api/search, checked: results that are not usable are left
 * out (a wrong id, a kind other than 0 or 1, a position that is not two finite
 * numbers), facts that are not strings are null, at most 50 results. Null
 * when it is not an answer at all.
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
  return {
    q: answer.q, key: typeof answer.key === "string" ? answer.key : normalise(answer.q),
    now: finite(answer.now) ? answer.now : Date.now() / 1000,
    short: answer.short === true,
    ships: answer.ships === "off" ? "off" : "on", planes: answer.planes === "off" ? "off" : "on",
    results, more: answer.more === true,
    remote: cleanRemote(answer.remote),
  };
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
  if (!longEnough(input.text)) return STATUS.short;
  if (input.failed) return STATUS.noEngine;
  const answer = input.answer;
  if (!answer) return STATUS.searching;
  const remote = answer.remote;
  if ((input.looking || input.willLook) && remote) return `Looking up ${remote.value} at adsb.fi`;
  const off = layersOff(answer);
  const lines: string[] = [];
  if (remote?.state === "none") lines.push(`adsb.fi knows no plane transmitting as ${remote.value} now`);
  if (remote?.state === "failed") lines.push(STATUS.remoteFailed);
  if (answer.results.length === 0) {
    // With both layers off nothing was searched: that is the whole story.
    if (answer.ships === "off" && answer.planes === "off") return off;
    if (lines.length === 0) {
      lines.push(`Nothing transmitting now matches "${queryOf(input.text)}". `
        + "Only ships and planes sending their position now can be found.");
    }
  }
  // The engine gives the best 20: say that there are more, and how to reach them.
  if (answer.results.length > 0 && answer.more) lines.push(STATUS.more);
  if (off) lines.push(off);
  return lines.join(". ").replace(/\.\. /g, ". ");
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
