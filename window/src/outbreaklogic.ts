// The disease outbreaks' reckoning (docs/ARCHITECTURE.md, "Disease
// outbreaks"): the checking of the notices that arrive, the agencies' own
// levels and their colours, the two orders of the Outbreaks list, its rows
// (a report of the same disease in the same country folded under the row
// that leads it, "Also reported by"), the country card's outbreaks
// (outbreaksFor, also the hook for watched areas later), and the words of
// the list, the card and the hover card. Plain reckoning, no page: tested by
// outbreaklogic.test.ts.
//
// No number here is comparable across agencies: each notice carries its
// agency's own level, out of that agency's own number of levels, with the
// agency's own words, or no level at all (TravelHealthPro and WHO give none:
// their reports are grey and never ranked against CDC's levels). The app
// makes up no level, no severity, no case count and no death rate. Every word
// of a notice came from a feed: it is put on the page as plain text only.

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
  // TravelHealthPro (NaTHNaC, the UK) and WHO publish no levels for their outbreak reports.
  "uk-thp": { name: "TravelHealthPro (UK)", levels: 0, words: {} },
  who: { name: "WHO", levels: 0, words: {} },
};

/** The sources of outbreak notices (their status says "loading" or what went wrong): the real ones and the made-up. */
export const OUTBREAK_SOURCES: readonly string[] = ["cdc-notices", "thp-outbreaks", "who-don", "fake-outbreaks",
  "fake-thp", "fake-who"];

/** The agencies' order everywhere (the engine's too): CDC, the UK, WHO; an agency the window does not know after. */
export const AGENCY_ORDER: readonly string[] = ["cdc", "uk-thp", "who"];
export function agencyRank(agency: string): number {
  const at = AGENCY_ORDER.indexOf(agency);
  return at < 0 ? AGENCY_ORDER.length : at;
}

/** At most this many notices are held (the engine sends at most 200, of all the agencies). */
export const OUTBREAKS_AT_MOST = 200;
/** Where a cited article may be: WHO's site (and the made-up site of --source fake, a name that never resolves). */
const CITE_HOSTS = ["www.who.int", "hazards.example"];
const DISEASE_KEY = /^[a-z0-9][a-z0-9 :-]{0,63}$/;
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
  if (typeof levels !== "number" || !Number.isInteger(levels) || levels < 0 || levels > 10) return null;
  const known = AGENCY_LEVELS[r.agency];
  if (known && known.levels !== levels) return null;
  // An agency that gives no levels (`levels` 0): no level and no words, never one made up.
  let level: number | null = null;
  let words = "";
  if (levels === 0) {
    if (r.level !== null && r.level !== undefined) return null;
  } else {
    if (typeof r.level !== "number" || !Number.isInteger(r.level) || r.level < 1 || r.level > levels) return null;
    level = r.level;
    const said = text(r.level_words, 80);
    if (said === null) return null;
    words = said;
  }
  const title = text(r.title, 200);
  if (title === null || !finite(r.time)) return null;
  const scope = SCOPES.find((one) => one === r.scope);
  if (scope === undefined) return null;
  const countries = Array.isArray(r.countries)
    ? r.countries.filter((key): key is string => typeof key === "string" && KEY.test(key)).slice(0, SYMBOLS_AT_MOST) : [];
  const named = Array.isArray(r.named)
    ? r.named.slice(0, NAMED_AT_MOST).map((name) => text(name, 200)).filter((name): name is string => name !== null) : [];
  const symbols = Array.isArray(r.symbols) ? r.symbols.filter(isOutbreakId).slice(0, SYMBOLS_AT_MOST) : [];
  const namedKeys = Array.isArray(r.named_keys)
    ? r.named_keys.filter((key): key is string => typeof key === "string" && KEY.test(key)).slice(0, NAMED_AT_MOST) : [];
  const cite = isHttps(r.cite) && CITE_HOSTS.includes(new URL(r.cite).hostname) ? r.cite : null;
  const more = r.named_more;
  return {
    id: r.id, source_id: r.source_id, agency: r.agency, agency_name: text(r.agency_name, 40) ?? r.agency.toUpperCase(),
    level, levels, level_words: words, title, summary: text(r.summary, 400) ?? "", time: r.time,
    scope, where: text(r.where, 200) ?? "", countries, named,
    named_more: typeof more === "number" && Number.isInteger(more) && more > 0 ? Math.min(more, 10_000) : 0,
    symbols, site: typeof r.site === "string" && HOST.test(r.site) ? r.site : null,
    credit: text(r.credit, 120) ?? "", credit_link: isHttps(r.credit_link) ? r.credit_link : null,
    disease: text(r.disease, 80) ?? "",
    disease_key: typeof r.disease_key === "string" && DISEASE_KEY.test(r.disease_key) ? r.disease_key : null,
    named_keys: namedKeys, cite,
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
const byAgency = (a: OutbreakNotice, b: OutbreakNotice): number => agencyRank(a.agency) - agencyRank(b.agency)
  || (a.agency < b.agency ? -1 : a.agency > b.agency ? 1 : 0);

/**
 * The list in its order. "newest": the latest posted or updated first, then by agency (CDC, the UK, WHO), then
 * the higher level (within one agency), then by title. "level": the agencies that give levels first, agency by
 * agency, each by its own level (the highest first) and then the newest; then the agencies that give none,
 * agency by agency, the newest first. One agency's level is never weighed against another's.
 */
export function sortOutbreaks(notices: readonly OutbreakNotice[], sort: OutbreakSort): OutbreakNotice[] {
  const list = [...notices];
  if (sort === "level") {
    return list.sort((a, b) => Number(a.level === null) - Number(b.level === null) || byAgency(a, b)
      || (b.level ?? 0) - (a.level ?? 0) || b.time - a.time || byTitle(a, b));
  }
  return list.sort((a, b) => b.time - a.time || byAgency(a, b)
    || (a.agency === b.agency ? (b.level ?? 0) - (a.level ?? 0) : 0) || byTitle(a, b));
}

/** A row of the Outbreaks list: a notice, and the other agencies' reports folded under it ("Also reported by"). */
export interface OutbreakRow { notice: OutbreakNotice; also: OutbreakNotice[]; }

/** The notice that leads the group a symbol stands for: the symbol's own notice (its id says whose it is). */
type SymbolOf = Pick<Hazard, "id"> & Partial<Pick<Hazard, "notice">>;
function leadOf(symbolId: string, hazards: ReadonlyMap<string, SymbolOf>): string {
  return hazards.get(symbolId)?.notice ?? symbolId.slice(0, symbolId.lastIndexOf("."));
}

/**
 * The list's rows, in the order of `notices` (sorted first). A notice is a row of its own unless every one of its
 * countries is on the map under the same notice of ANOTHER agency (the same disease in the same country, led by
 * that agency): then it is folded under that notice's row, in agency order. A notice in the list only (worldwide,
 * a region, a place not on the map) is never folded, nor is one behind a notice of its own agency (CDC's Level 3
 * behind its Level 4 there): that is a row of its own, never "Also reported by" its own agency.
 */
export function groupRows(notices: readonly OutbreakNotice[], hazards: readonly SymbolOf[] = []): OutbreakRow[] {
  const byId = new Map(hazards.map((hazard) => [hazard.id, hazard]));
  const listed = new Map(notices.map((notice) => [notice.id, notice]));
  const parentOf = new Map<string, string>();
  for (const notice of notices) {
    if (notice.symbols.length === 0) continue;
    const leads = new Set(notice.symbols.map((id) => leadOf(id, byId)));
    const [lead] = leads;
    const leader = lead === undefined ? undefined : listed.get(lead);
    if (leads.size === 1 && leader !== undefined && leader.id !== notice.id && leader.agency !== notice.agency) {
      parentOf.set(notice.id, leader.id);
    }
  }
  // A parent that is itself folded (it cannot be: a lead leads its own symbols) would lose its children: kept as a row.
  for (const [child, parent] of [...parentOf]) if (parentOf.has(parent)) parentOf.delete(child);
  const rows: OutbreakRow[] = [];
  const at = new Map<string, OutbreakRow>();
  for (const notice of notices) {
    if (parentOf.has(notice.id)) continue;
    const row = { notice, also: [] as OutbreakNotice[] };
    rows.push(row);
    at.set(notice.id, row);
  }
  for (const notice of notices) {
    const parent = parentOf.get(notice.id);
    if (parent) at.get(parent)!.also.push(notice);
  }
  for (const row of rows) row.also.sort((a, b) => byAgency(a, b) || b.time - a.time);
  return rows;
}

/** A group symbol: its id, its lead notice and the other agencies' notices the engine names (`also`). */
type GroupSymbol = Pick<Hazard, "also"> & Partial<Pick<Hazard, "id" | "notice">>;

/**
 * The other agencies' notices a group symbol stands for, in agency order (those held), the newest first within
 * an agency: those the engine names in `also`, and any other report of another agency whose symbol stands
 * behind this one (an agency's second report there, such as a WHO report of several countries).
 */
export function membersOf(symbol: GroupSymbol | null, notices: readonly OutbreakNotice[]): OutbreakNotice[] {
  const ids = symbol?.also ?? [];
  const named = ids.map((id) => notices.find((notice) => notice.id === id))
    .filter((notice): notice is OutbreakNotice => notice !== undefined);
  const lead = symbol?.notice ? notices.find((notice) => notice.id === symbol.notice) : undefined;
  if (!symbol?.id || !lead) return named;
  const behind = notices.filter((notice) => notice.id !== lead.id && notice.agency !== lead.agency
    && !ids.includes(notice.id) && notice.symbols.includes(symbol.id!));
  return behind.length ? [...named, ...behind].sort((a, b) => byAgency(a, b) || b.time - a.time) : named;
}

/**
 * The notices of the lead's OWN agency that a group symbol stands for besides its lead (CDC's Level 3 and Level 2
 * of the disease there, behind its Level 4): the highest level first, then the newest. They are rows and lines of
 * their own, never "Also reported by".
 */
export function sameAgencyOf(symbol: GroupSymbol | null, notices: readonly OutbreakNotice[]): OutbreakNotice[] {
  const lead = symbol?.notice ? notices.find((notice) => notice.id === symbol.notice) : undefined;
  if (!symbol?.id || !lead) return [];
  return notices.filter((notice) => notice.id !== lead.id && notice.agency === lead.agency
    && notice.symbols.includes(symbol.id!))
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || b.time - a.time || byTitle(a, b));
}

/**
 * What a notice's card is, chosen in the list or on a country's card: the symbol on the map that stands for it
 * (its own, or the group's when another agency leads there: that card names it under "Also reported by"), or,
 * for a notice behind a notice of its own agency there, the notice itself, with the map flown to the symbol.
 * A notice in the list only: the notice itself, nowhere to fly.
 */
export function cardTarget(notice: Pick<OutbreakNotice, "id" | "agency" | "symbols">,
  hazards: readonly Pick<Hazard, "id" | "notice">[], notices: readonly Pick<OutbreakNotice, "id" | "agency">[]):
  { select: string; locate: string | null } {
  const spot = notice.symbols.map((id) => hazards.find((hazard) => hazard.id === id))
    .find((hazard) => hazard !== undefined);
  if (!spot) return { select: notice.id, locate: null };
  const lead = spot.notice ? notices.find((one) => one.id === spot.notice) : undefined;
  if (spot.notice === notice.id || !lead || lead.agency !== notice.agency) return { select: spot.id, locate: spot.id };
  return { select: notice.id, locate: spot.id };
}

/** WHO's terms: its article's address goes with what is shown of it. "Source: WHO, https://..."; "" with none. */
export function citeLine(notices: readonly Pick<OutbreakNotice, "agency_name" | "cite">[]): string {
  const cited = notices.filter((notice) => notice.cite).map((notice) => `${notice.agency_name}, ${notice.cite}`);
  return cited.length ? `Source: ${[...new Set(cited)].join("; ")}` : "";
}

/** "TravelHealthPro (UK), 14 Dec 2026"; with a level, "CDC, level 2: Practice Enhanced Precautions, 10 Dec 2026". */
export function memberWords(notice: Pick<OutbreakNotice, "agency_name" | "level" | "level_words" | "time">): string {
  const level = notice.level === null ? "" : `, level ${notice.level}: ${notice.level_words}`;
  return `${notice.agency_name}${level}, ${dateWords(notice.time)}`;
}

/** "Also reported by: TravelHealthPro (UK), 14 Dec 2026; WHO, 4 Dec 2026"; "" with no other agency. */
export function alsoWords(members: readonly Pick<OutbreakNotice, "agency_name" | "level" | "level_words" | "time">[]): string {
  return members.length ? `Also reported by: ${members.map(memberWords).join("; ")}` : "";
}

/** The country card's outbreaks at one country (and, later, a watched area's): see outbreaksFor. */
export interface CountryOutbreaks {
  /**
   * One per outbreak on the map in this country: the disease in the lead's words, the lead, the other agencies;
   * each followed by the lead agency's other notices there (`leads` false: the symbol stands for them, its card is
   * the lead's), each a line of its own without members.
   */
  groups: { disease: string; symbol: string; lead: OutbreakNotice; members: OutbreakNotice[]; leads: boolean }[];
  /** Notices that only NAME the country in a worldwide or regional list of theirs (not on the map there). */
  named: OutbreakNotice[];
}

/**
 * The outbreaks of one country, from what the page holds: the groups whose symbol stands at `key` (newest
 * first), and the notices that name it in their own list without being on the map there. Pure: the hook for the
 * country card and for watched areas.
 */
export function outbreaksFor(key: string, notices: readonly OutbreakNotice[],
  hazards: readonly Pick<Hazard, "id" | "kind" | "notice" | "also">[]): CountryOutbreaks {
  type Group = CountryOutbreaks["groups"][number];
  const found: { head: Group; same: Group[] }[] = [];
  const inGroups = new Set<string>();
  for (const hazard of hazards) {
    if (hazard.kind !== "outbreak" || !hazard.id.endsWith(`.${key}`) || !hazard.notice) continue;
    const lead = notices.find((notice) => notice.id === hazard.notice);
    if (!lead) continue;
    const members = membersOf(hazard, notices);
    const same = sameAgencyOf(hazard, notices).map((notice) => ({
      disease: notice.disease || notice.title, symbol: hazard.id, lead: notice, members: [], leads: false }));
    found.push({ head: { disease: lead.disease || lead.title, symbol: hazard.id, lead, members, leads: true }, same });
    for (const one of [lead, ...members, ...same.map((line) => line.lead)]) inGroups.add(one.id);
  }
  found.sort((a, b) => b.head.lead.time - a.head.lead.time || byAgency(a.head.lead, b.head.lead)
    || byTitle(a.head.lead, b.head.lead));
  const groups = found.flatMap(({ head, same }) => [head, ...same]);
  const named = notices.filter((notice) => !inGroups.has(notice.id) && notice.named_keys.includes(key)
    && !notice.countries.includes(key));
  return { groups, named: sortOutbreaks(named, "newest") };
}

// ---------------------------------------------------------------- words

/** The words for an agency that gives no levels. */
export const NO_LEVEL_WORDS = "Gives no level";

/** "Level 2: Practice Enhanced Precautions"; "Gives no level". */
export function levelWords(notice: Pick<OutbreakNotice, "level" | "level_words">): string {
  return notice.level === null ? NO_LEVEL_WORDS : `Level ${notice.level}: ${notice.level_words}`;
}

/** "CDC level 2"; "TravelHealthPro (UK): report" for an agency that gives no levels. */
export function agencyLevelWords(notice: Pick<OutbreakNotice, "agency_name" | "level">): string {
  return notice.level === null ? `${notice.agency_name}: report` : `${notice.agency_name} level ${notice.level}`;
}

/**
 * "Disease outbreak, CDC level 2": a kind line, its level's number kept on the line of "level" (a no-break space);
 * "Disease outbreak, TravelHealthPro (UK) report" for an agency that gives no levels.
 */
export function outbreakLevelLine(notice: Pick<OutbreakNotice, "agency_name" | "level">): string {
  return notice.level === null ? `Disease outbreak, ${notice.agency_name} report`
    : `Disease outbreak, ${notice.agency_name} level\u00a0${notice.level}`;
}

/** A chip's own words: "Level 2", or "Report" for an agency that gives no levels. */
export function chipText(notice: Pick<OutbreakNotice, "level">): string {
  return notice.level === null ? "Report" : `Level ${notice.level}`;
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
 * The list's status line, its rows counted (a report folded under another row is not counted again): "8 notices,
 * 6 on the map" from one agency, "12 outbreaks from 3 agencies, 9 on the map" from several; "No notices just now".
 * `hazards`: what is on the map, to count only the rows with a symbol there (without it, those with a symbol at all).
 */
export function listSummary(notices: readonly OutbreakNotice[], hazards?: readonly SymbolOf[]): string {
  if (notices.length === 0) return "No notices just now";
  const rows = groupRows(notices, hazards ?? []);
  const shown = hazards ? new Set(hazards.map((hazard) => hazard.id)) : null;
  const placed = rows.filter(({ notice }) => shown
    ? notice.symbols.some((id) => shown.has(id)) : notice.symbols.length > 0).length;
  const agencies = new Set(notices.map((notice) => notice.agency)).size;
  if (agencies > 1) return `${rows.length} ${rows.length === 1 ? "outbreak" : "outbreaks"} from ${agencies} agencies, ${placed} on the map`;
  return `${rows.length} ${rows.length === 1 ? "notice" : "notices"}, ${placed} on the map`;
}

/**
 * A chip's words for screen readers and its tooltip: "CDC level 2: Practice Enhanced Precautions";
 * "TravelHealthPro (UK) gives no level".
 */
export function chipWords(notice: Pick<OutbreakNotice, "agency_name" | "level" | "level_words">): string {
  return notice.level === null ? `${notice.agency_name} gives no level` : `${agencyLevelWords(notice)}: ${notice.level_words}`;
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
    notice.level === null ? [notice.agency_name, NO_LEVEL_WORDS] : [`${notice.agency_name} level`, levelWords(notice)],
    ["Posted or updated", postedWords(notice.time, now)],
    ["Where", symbol?.place ?? scopeWords(notice)],
  ];
  if (notice.summary) rows.push([`What ${notice.agency_name} says`, notice.summary]);
  if (notice.cite) rows.push(...citeRows(notice));
  if (others.length) rows.push(["Also in", others.join(", ")]);
  if (notice.named.length) {
    const more = notice.named_more ? ` and ${notice.named_more} more` : "";
    rows.push([`Countries ${notice.agency_name} names`, `${notice.named.join("; ")}${more}`]);
  }
  return rows;
}

/** What WHO's terms ask to go with an extract: its article's address (as text), and what the extract is for. */
export const EXTRACT_WORDS = "Extract for private study, from WHO's Disease Outbreak News";
function citeRows(notice: Pick<OutbreakNotice, "agency_name" | "cite">): [string, string][] {
  return notice.cite ? [["Source", `${notice.agency_name}, ${notice.cite}`], ["Use", EXTRACT_WORDS]] : [];
}

/**
 * The rows of the other agencies a group symbol stands for, in agency order, under "Also reported by": each its
 * level in its own words (or that it gives none) and its date, what it says, and WHO's cited address.
 */
export function memberRows(members: readonly OutbreakNotice[], now: number): [string, string][] {
  const rows: [string, string][] = [];
  for (const member of members) {
    rows.push([member.agency_name, `${levelWords(member)}, ${postedWords(member.time, now)}`]);
    if (member.summary) rows.push([`What ${member.agency_name} says`, member.summary]);
    rows.push(...citeRows(member));
  }
  return rows;
}

/** The note under the list and on the card. */
export const OUTBREAK_NOTE = "Shown for awareness only. Each agency's notices are shown in its own words and with its "
  + "own levels, where it has any; the app makes up no levels or counts. Read the agency's own page before you travel.";
