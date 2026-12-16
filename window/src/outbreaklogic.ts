// The disease outbreaks' reckoning (docs/ARCHITECTURE.md, "Disease
// outbreaks"): the checking of the notices that arrive, the agencies' own
// levels and their colours, the two orders of the Outbreaks list, and the
// words of the list, the card and the hover card. Plain reckoning, no page:
// tested by outbreaklogic.test.ts.
//
// No number here is comparable across agencies: each notice carries its
// agency's own level, out of that agency's own number of levels, with the
// agency's own words. The app makes up no severity, no case count and no
// death rate. Every word of a notice came from a feed: it is put on the page
// as plain text only.

import { isHttps } from "./newslogic";
import type { Hazard, OutbreakNotice, OutbreakSort } from "./protocol";

/** What the window knows of each agency whose notices it shows: only to CHECK what arrives (the words shown are the engine's). */
export interface AgencyLevels {
  name: string;
  levels: number;
  /** The agency's own words for each of its levels. */
  words: Readonly<Record<number, string>>;
}

export const AGENCY_LEVELS: Readonly<Record<string, AgencyLevels>> = {
  // CDC's own words for its four levels (its travel notices page, read on 15 December 2026).
  cdc: {
    name: "CDC", levels: 4,
    words: {
      1: "Practice Usual Precautions", 2: "Practice Enhanced Precautions",
      3: "Reconsider Nonessential Travel", 4: "Avoid All Travel",
    },
  },
};

/** At most this many notices are held (the engine sends at most 150). */
export const OUTBREAKS_AT_MOST = 150;
const NAMED_AT_MOST = 80;
const SYMBOLS_AT_MOST = 40;
const SCOPES = ["country", "countries", "region", "world", "unplaced"] as const;
const ID = /^h:[a-z0-9-]{1,24}:[A-Za-z0-9._-]{1,64}$/;
const SOURCE_ID = /^[a-z0-9-]{1,24}$/;
const AGENCY_ID = /^[a-z0-9-]{1,24}$/;
const HOST = /^[a-z0-9.-]{1,80}$/;
const KEY = /^[A-Z]{2}$/;

export function isOutbreakId(id: unknown): id is string {
  return typeof id === "string" && ID.test(id);
}

const text = (value: unknown, most: number): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, most) : null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * The colour step of a notice's plate and chip: the steps Travel advice gives a government's levels (2 yellow,
 * 3 orange, 4 red: the news colours) and a calm blue-grey for level 1, for an agency of four levels whose level
 * 1 is "usual precautions" (the CDC). 0: an agency the window does not know (a plain grey): its level is shown in
 * its own words only. Never a severity of the app's.
 */
export type OutbreakTone = 0 | 1 | 2 | 3 | 4;

export function outbreakTone(agency: string | null | undefined, level: number | null | undefined): OutbreakTone {
  const known = agency ? AGENCY_LEVELS[agency] : undefined;
  if (!known || known.levels !== 4 || typeof level !== "number") return 0;
  return level === 1 || level === 2 || level === 3 || level === 4 ? level : 0;
}

/** One notice as the engine sent it, checked; null when anything about it is wrong. */
export function cleanOutbreak(raw: unknown): OutbreakNotice | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isOutbreakId(r.id) || typeof r.source_id !== "string" || !SOURCE_ID.test(r.source_id)) return null;
  if (typeof r.agency !== "string" || !AGENCY_ID.test(r.agency)) return null;
  const levels = r.levels;
  if (typeof levels !== "number" || !Number.isInteger(levels) || levels < 1 || levels > 10) return null;
  const level = r.level;
  if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > levels) return null;
  const known = AGENCY_LEVELS[r.agency];
  if (known && known.levels !== levels) return null;
  const title = text(r.title, 200);
  const words = text(r.level_words, 80);
  if (title === null || words === null || !finite(r.time)) return null;
  const scope = SCOPES.find((one) => one === r.scope);
  if (scope === undefined) return null;
  const countries = Array.isArray(r.countries)
    ? r.countries.filter((key): key is string => typeof key === "string" && KEY.test(key)).slice(0, SYMBOLS_AT_MOST) : [];
  const named = Array.isArray(r.named)
    ? r.named.slice(0, NAMED_AT_MOST).map((name) => text(name, 200)).filter((name): name is string => name !== null) : [];
  const symbols = Array.isArray(r.symbols) ? r.symbols.filter(isOutbreakId).slice(0, SYMBOLS_AT_MOST) : [];
  const more = r.named_more;
  return {
    id: r.id, source_id: r.source_id, agency: r.agency, agency_name: text(r.agency_name, 40) ?? r.agency.toUpperCase(),
    level, levels, level_words: words, title, summary: text(r.summary, 400) ?? "", time: r.time,
    scope, where: text(r.where, 200) ?? "", countries, named,
    named_more: typeof more === "number" && Number.isInteger(more) && more > 0 ? Math.min(more, 10_000) : 0,
    symbols, site: typeof r.site === "string" && HOST.test(r.site) ? r.site : null,
    credit: text(r.credit, 120) ?? "", credit_link: isHttps(r.credit_link) ? r.credit_link : null,
  };
}

/** The notices of a message or an answer, checked: each once, at most OUTBREAKS_AT_MOST. */
export function cleanOutbreaks(raw: unknown): OutbreakNotice[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const notices: OutbreakNotice[] = [];
  for (const one of raw.slice(0, OUTBREAKS_AT_MOST * 2)) {
    const notice = cleanOutbreak(one);
    if (!notice || seen.has(notice.id)) continue;
    seen.add(notice.id);
    notices.push(notice);
    if (notices.length >= OUTBREAKS_AT_MOST) break;
  }
  return notices;
}

/** The setting `outbreak_sort`, checked: anything else is "newest". */
export function cleanOutbreakSort(raw: unknown): OutbreakSort {
  return raw === "level" ? "level" : "newest";
}

const byTitle = (a: OutbreakNotice, b: OutbreakNotice): number => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);

/**
 * The list in its order. "newest": the latest posted or updated first, then the higher level, then by title.
 * "level": the highest of each agency's own levels first, then the newest; with notices of several agencies, the
 * agencies one after the other (by name), since one agency's level is not another's.
 */
export function sortOutbreaks(notices: readonly OutbreakNotice[], sort: OutbreakSort): OutbreakNotice[] {
  const list = [...notices];
  if (sort === "level") {
    return list.sort((a, b) => (a.agency_name < b.agency_name ? -1 : a.agency_name > b.agency_name ? 1 : 0)
      || b.level - a.level || b.time - a.time || byTitle(a, b));
  }
  return list.sort((a, b) => b.time - a.time || (a.agency === b.agency ? b.level - a.level : 0) || byTitle(a, b));
}

// ---------------------------------------------------------------- words

/** "Level 2: Practice Enhanced Precautions". */
export function levelWords(notice: Pick<OutbreakNotice, "level" | "level_words">): string {
  return `Level ${notice.level}: ${notice.level_words}`;
}

/** "CDC level 2". */
export function agencyLevelWords(notice: Pick<OutbreakNotice, "agency_name" | "level">): string {
  return `${notice.agency_name} level ${notice.level}`;
}

/** "Disease outbreak, CDC level 2": a kind line, its level's number kept on the line of "level" (a no-break space). */
export function outbreakLevelLine(notice: Pick<OutbreakNotice, "agency_name" | "level">): string {
  return `Disease outbreak, ${notice.agency_name} level\u00a0${notice.level}`;
}

/** How many countries the agency names, in words ("9 countries"), or "" when none. */
function namedWords(notice: Pick<OutbreakNotice, "named" | "named_more">): string {
  const count = notice.named.length + notice.named_more;
  return count === 0 ? "" : `${count} ${count === 1 ? "country" : "countries"}`;
}

/**
 * Where a notice is, in words: the agency's own for a country or countries ("Cuba"); "Worldwide: CDC names 31
 * countries"; "Africa: CDC names 9 countries"; "Atlantis (not on the map)".
 */
export function scopeWords(notice: Pick<OutbreakNotice, "scope" | "where" | "agency_name" | "named" | "named_more">): string {
  const named = namedWords(notice);
  if (notice.scope === "world") return named ? `Worldwide: ${notice.agency_name} names ${named}` : "Worldwide";
  if (notice.scope === "region") return named ? `${notice.where}: ${notice.agency_name} names ${named}` : notice.where;
  if (notice.scope === "unplaced") return `${notice.where || "A place"} (not on the map)`;
  return notice.where;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "10 Dec 2026": the agency's date (read in UTC, as the CDC writes it), never a clock time. */
export function dateWords(seconds: number): string {
  const day = new Date(seconds * 1000);
  return `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

/** "today", "1 day ago", "12 days ago": whole days between the agency's date and today's (both in UTC). */
export function daysAgoWords(seconds: number, now: number): string {
  const days = Math.floor(now / 86400) - Math.floor(seconds / 86400);
  if (days <= 0) return "today";
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** "10 Dec 2026, 5 days ago". */
export function postedWords(seconds: number, now: number): string {
  return `${dateWords(seconds)}, ${daysAgoWords(seconds, now)}`;
}

/**
 * The list's status line: "8 notices, 6 on the map"; "No notices just now". `hazards`: what is on the map, to count
 * only the notices with a symbol there (without it, those with a symbol at all).
 */
export function listSummary(notices: readonly OutbreakNotice[], hazards?: readonly Pick<Hazard, "id">[]): string {
  if (notices.length === 0) return "No notices just now";
  const shown = hazards ? new Set(hazards.map((hazard) => hazard.id)) : null;
  const placed = notices.filter((notice) => shown
    ? notice.symbols.some((id) => shown.has(id)) : notice.symbols.length > 0).length;
  return `${notices.length} ${notices.length === 1 ? "notice" : "notices"}, ${placed} on the map`;
}

/** A chip's words for screen readers and its tooltip: "CDC level 2: Practice Enhanced Precautions". */
export function chipWords(notice: Pick<OutbreakNotice, "agency_name" | "level" | "level_words">): string {
  return `${agencyLevelWords(notice)}: ${notice.level_words}`;
}

/** The card's kind line: "Disease outbreak, CDC level 2" (on the map), "Disease outbreak, worldwide", ", Africa". */
export function outbreakKindLine(notice: Pick<OutbreakNotice, "agency_name" | "level" | "scope" | "where">,
  onMap: boolean): string {
  if (!onMap && notice.scope === "world") return "Disease outbreak, worldwide";
  if (!onMap && notice.scope === "region") return `Disease outbreak, ${notice.where}`;
  return outbreakLevelLine(notice);
}

/**
 * The card's rows for a notice: its level in the agency's words, when posted or updated, where (the country of
 * the symbol chosen, or the notice's scope), what the agency says, the other countries it is on the map in
 * (`others`: their names), and the countries the agency names (a worldwide or regional notice's list).
 */
export function outbreakRows(notice: OutbreakNotice, now: number, symbol: Pick<Hazard, "place"> | null,
  others: readonly string[]): [string, string][] {
  const rows: [string, string][] = [
    [`${notice.agency_name} level`, levelWords(notice)],
    ["Posted or updated", postedWords(notice.time, now)],
    ["Where", symbol?.place ?? scopeWords(notice)],
  ];
  if (notice.summary) rows.push([`What ${notice.agency_name} says`, notice.summary]);
  if (others.length) rows.push(["Also in", others.join(", ")]);
  if (notice.named.length) {
    const more = notice.named_more ? ` and ${notice.named_more} more` : "";
    rows.push([`Countries ${notice.agency_name} names`, `${notice.named.join("; ")}${more}`]);
  }
  return rows;
}

/** The note under the list and on the card. */
export const OUTBREAK_NOTE = "Shown for awareness only. These are CDC's travel advice levels; the app shows no case "
  + "or death counts. Read the notice on CDC's page before you travel.";
