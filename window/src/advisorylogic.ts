// Government travel advice's reckoning (docs/ARCHITECTURE.md, "Travel advice"):
// the checking of what arrives, the panel's sorting and filtering, its words,
// and the alert banner's shape. Plain reckoning, no page: tested by
// advisorylogic.test.ts.
//
// Each government's advice stays in its own column, on its own scale and in
// its own words. Nothing here adds, averages or compares one government's
// level with another's: there is no combined score and no "tension" number.
// This is travel advice for travellers, not a military alert state.
//
// Every word of the advice came from a feed: it is put on the page as plain
// text only.

import type {
  AdvisoriesBrief, AdvisoryAlert, AdvisoryColumn, AdvisoryGov, AdvisoryGovInfo, AdvisoryLevel, AdvisoryRow,
  AdvisorySort, AdvisoryView, NewsAlert, SourceStatus,
} from "./protocol";
import { ADVISORY_GOVS, ADVISORY_SORTS } from "./protocol";

/** The top of every government's scale: its "do not travel". */
export const TOP_LEVEL = 4;
/** Rows of one answer, at most (about 235 on the day the feeds were read). */
export const ROWS_AT_MOST = 400;
export const ALERTS_AT_MOST = 50;
const PARTS_AT_MOST = 8;
const KEY = /^[A-Z]{2}$/;
const ALERT_ID = /^a:[a-z]{2,8}:[A-Z]{2}:\d{1,12}$/;

/** What the panel, the bottom strip and the credits say about what this is, and is not. */
export const ADVISORIES_WORDS = "Government travel advice for travellers, not military alert states.";
export const ADVISORIES_TIP = `${ADVISORIES_WORDS} Each government's levels are its own: they are shown side by side, `
  + "never added up.";
/** The panel when no government has answered yet, and when one has answered with nothing. */
export const LOADING_WORDS = "Reading the governments' travel advice…";

/** What a government is called where the engine did not say (an older engine). */
const GOV_NAMES: Record<AdvisoryGov, string> = { us: "US", ca: "Canada", uk: "UK" };

/** The made-up advice of --source fake says so; a feed's words are kept as they were sent. */
export const NO_ADVISORIES: AdvisoriesBrief = { rev: 0, govs: [], rows: [], alerts: [] };

const text = (value: unknown, most: number): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, most) : null;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isLevel = (value: unknown): value is AdvisoryLevel => value === 1 || value === 2 || value === 3 || value === 4;
export const isGov = (value: unknown): value is AdvisoryGov =>
  typeof value === "string" && (ADVISORY_GOVS as readonly string[]).includes(value);

/** An alert of the travel advice ("a:..."), not a news item's or a hazard's. */
export const isAdvisoryId = (id: unknown): id is string => typeof id === "string" && ALERT_ID.test(id);

function cleanColumn(raw: unknown): AdvisoryColumn | null {
  if (typeof raw !== "object" || raw === null) return null;
  const one = raw as Record<string, unknown>;
  const words = text(one.words, 120);
  if (!isLevel(one.level) || !words) return null;
  const parts: [string, AdvisoryLevel, string][] = [];
  if (Array.isArray(one.parts)) {
    for (const part of one.parts.slice(0, PARTS_AT_MOST)) {
      if (!Array.isArray(part) || part.length !== 3) continue;
      const name = text(part[0], 80);
      const said = text(part[2], 120);
      if (name && isLevel(part[1]) && said) parts.push([name, part[1], said]);
    }
  }
  return {
    level: one.level, words, changed: finite(one.changed) ? one.changed : null, regional: one.regional === true,
    note: text(one.note, 160), parts, page: one.page === true,
  };
}

function cleanGov(raw: unknown): AdvisoryGovInfo | null {
  if (typeof raw !== "object" || raw === null) return null;
  const one = raw as Record<string, unknown>;
  if (!isGov(one.id)) return null;
  const levels = Array.isArray(one.levels) && one.levels.length === 4 ? one.levels.map((words) => text(words, 80)) : [];
  if (levels.length !== 4 || levels.some((words) => !words)) return null;
  const reading = Array.isArray(one.reading) && one.reading.length === 2 && one.reading.every(
    (count) => Number.isInteger(count) && count >= 0 && count <= 1000) && one.reading[0] <= one.reading[1]
    ? [one.reading[0], one.reading[1]] as [number, number] : null;
  return {
    id: one.id, name: text(one.name, 40) ?? GOV_NAMES[one.id], source: text(one.source, 80) ?? "",
    levels: levels as [string, string, string, string], answered: finite(one.answered) ? one.answered : null, reading,
  };
}

/** One row, checked; null when it cannot be one (no key, no name, no column of a known government). */
export function cleanRow(raw: unknown): AdvisoryRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const one = raw as Record<string, unknown>;
  const name = text(one.name, 80);
  if (typeof one.key !== "string" || !KEY.test(one.key) || !name) return null;
  const advice: Partial<Record<AdvisoryGov, AdvisoryColumn>> = {};
  if (typeof one.advice === "object" && one.advice !== null) {
    for (const gov of ADVISORY_GOVS) {
      const column = cleanColumn((one.advice as Record<string, unknown>)[gov]);
      if (column) advice[gov] = column;
    }
  }
  return Object.keys(advice).length ? { key: one.key, name, advice } : null;
}

export function cleanAdvisoryAlerts(raw: unknown): AdvisoryAlert[] {
  if (!Array.isArray(raw)) return [];
  const alerts: AdvisoryAlert[] = [];
  for (const one of raw.slice(0, ALERTS_AT_MOST)) {
    if (!Array.isArray(one) || one.length !== 7) continue;
    const [id, gov, key, title, source, changed, seen] = one as unknown[];
    const words = text(title, 160);
    if (!isAdvisoryId(id) || !isGov(gov) || typeof key !== "string" || !KEY.test(key) || !words) continue;
    if (!finite(changed) || !finite(seen)) continue;
    alerts.push([id, gov, key, words, text(source, 120) ?? "", changed, seen]);
  }
  return alerts;
}

/** What arrived ("advisories" message, GET /api/advisories), checked; nothing when it cannot be read. */
export function cleanAdvisories(raw: unknown): AdvisoriesBrief {
  if (typeof raw !== "object" || raw === null) return { ...NO_ADVISORIES };
  const one = raw as Record<string, unknown>;
  const rev = finite(one.rev) && one.rev > 0 ? Math.floor(one.rev) : 0;
  const govs: AdvisoryGovInfo[] = [];
  for (const gov of Array.isArray(one.govs) ? one.govs.slice(0, 8) : []) {
    const made = cleanGov(gov);
    if (made && !govs.some((held) => held.id === made.id)) govs.push(made);
  }
  const rows: AdvisoryRow[] = [];
  const keys = new Set<string>();
  for (const row of Array.isArray(one.rows) ? one.rows.slice(0, ROWS_AT_MOST) : []) {
    const made = cleanRow(row);
    if (made && !keys.has(made.key)) {
      keys.add(made.key);
      rows.push(made);
    }
  }
  return { rev, govs, rows, alerts: cleanAdvisoryAlerts(one.alerts) };
}

/** The setting `advisory_view`, checked: what cannot be read is left out (it then sorts by name, filters nothing). */
export function cleanAdvisoryView(raw: unknown): AdvisoryView {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const one = raw as Record<string, unknown>;
  const view: AdvisoryView = {};
  if ((ADVISORY_SORTS as readonly unknown[]).includes(one.sort)) view.sort = one.sort as AdvisorySort;
  if (typeof one.min === "object" && one.min !== null) {
    const min: Partial<Record<AdvisoryGov, AdvisoryLevel>> = {};
    for (const gov of ADVISORY_GOVS) {
      const level = (one.min as Record<string, unknown>)[gov];
      if (isLevel(level) && level > 1) min[gov] = level;
    }
    if (Object.keys(min).length) view.min = min;
  }
  return view;
}

/**
 * Whether two views show the same thing, by content (not by the order of their keys): no sort is the
 * sort by name, and a government left out of `min` is the same as its level 1.
 */
export function sameAdvisoryView(a: AdvisoryView, b: AdvisoryView): boolean {
  return (a.sort ?? "name") === (b.sort ?? "name")
    && ADVISORY_GOVS.every((gov) => (a.min?.[gov] ?? 1) === (b.min?.[gov] ?? 1));
}

/** Whether a row passes the filter: each government's own least level, judged on its own column only. */
export function passes(row: AdvisoryRow, view: AdvisoryView): boolean {
  for (const gov of ADVISORY_GOVS) {
    const least = view.min?.[gov] ?? 1;
    if (least > 1 && (row.advice[gov]?.level ?? 0) < least) return false;
  }
  return true;
}

/** A row's newest date of change among the governments' own dates (only for sorting by date). */
export const newestChange = (row: AdvisoryRow): number =>
  Math.max(...ADVISORY_GOVS.map((gov) => row.advice[gov]?.changed ?? -Infinity));

const byName = (a: AdvisoryRow, b: AdvisoryRow): number =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * The rows the panel lists: those the filter and the words typed let through, in the order chosen. By a
 * government's level: that government's highest first, the rows it says nothing about last; a tie goes by name.
 * Never by any mix of two governments' levels.
 */
export function viewRows(rows: readonly AdvisoryRow[], view: AdvisoryView, find = ""): AdvisoryRow[] {
  const wanted = find.trim().toLowerCase();
  const shown = rows.filter((row) => passes(row, view)
    && (!wanted || row.name.toLowerCase().includes(wanted) || row.key.toLowerCase() === wanted));
  const sort = view.sort ?? "name";
  if (sort === "name") return shown.sort(byName);
  if (sort === "changed") return shown.sort((a, b) => newestChange(b) - newestChange(a) || byName(a, b));
  return shown.sort((a, b) => (b.advice[sort]?.level ?? 0) - (a.advice[sort]?.level ?? 0) || byName(a, b));
}

/** How many rows each government has at its top level ("do not travel"): its own count, never a sum of the two. */
export function topCounts(rows: readonly AdvisoryRow[]): Record<AdvisoryGov, number> {
  const counts = Object.fromEntries(ADVISORY_GOVS.map((gov) => [gov, 0])) as Record<AdvisoryGov, number>;
  for (const row of rows) for (const gov of ADVISORY_GOVS) if (row.advice[gov]?.level === TOP_LEVEL) counts[gov] += 1;
  return counts;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1 Dec 2026": the day a government changed its advice (in UTC: a day either way does not matter here). */
export function dayWords(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "date not given";
  const day = new Date(seconds * 1000);
  return `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

/** "Updated 1 Dec 2026": a column's date of last change as the panel shows it. */
export const changedWords = (column: AdvisoryColumn): string =>
  (column.changed === null ? "Date not given" : `Updated ${dayWords(column.changed)}`);

/** A government's heading: its own name from the engine, else the short one. */
export const govName = (govs: readonly AdvisoryGovInfo[], gov: AdvisoryGov): string =>
  govs.find((one) => one.id === gov)?.name ?? GOV_NAMES[gov];

/** The words of a filter's choice for one government: its level's own words ("Level 3+" for the US scale). */
export function minWords(govs: readonly AdvisoryGovInfo[], gov: AdvisoryGov, level: AdvisoryLevel): string {
  if (level === 1) return "Any";
  const levels = govs.find((one) => one.id === gov)?.levels;
  const words = levels ? levels[level - 1] : `level ${level}`;
  return gov === "us" ? `Level ${level}+` : `${words}${level < TOP_LEVEL ? " or higher" : ""}`;
}

/**
 * The panel's head line: "17 countries · US: 3 at Level 4 · Canada: 3 at Avoid all travel · UK: 2 against all
 * travel to the whole country" (the UK's top in its own words, less its "Advises").
 */
export function summaryWords(rows: readonly AdvisoryRow[], govs: readonly AdvisoryGovInfo[], shown: number): string {
  const counts = topCounts(rows);
  const parts = [shown === rows.length ? `${rows.length} ${rows.length === 1 ? "country" : "countries"}`
    : `${shown} of ${rows.length} countries`];
  for (const gov of govs) {
    const top = gov.levels[TOP_LEVEL - 1];
    const advises = /^Advises (against .+)$/.exec(top ?? "");
    parts.push(gov.id === "us" ? `${gov.name}: ${counts[gov.id]} at Level ${TOP_LEVEL}`
      : advises ? `${gov.name}: ${counts[gov.id]} ${advises[1]}` : `${gov.name}: ${counts[gov.id]} at ${top}`);
  }
  return parts.join(" · ");
}

/** What the switch in Settings and the key's note say: how many rows, or why there are none. */
export function stateWords(on: boolean, brief: AdvisoriesBrief, sources: readonly SourceStatus[]): string {
  if (!on) return "Off. Press V to show the panel.";
  const used = sources.filter((source) => source.kind === "advisories" && source.state !== "off");
  if (brief.rows.length) return `${brief.rows.length} countries from ${govsWords(brief.govs)}.`;
  if (used.some((source) => source.state === "connecting")) return LOADING_WORDS;
  if (used.length && used.every((source) => source.state === "error")) {
    return "No government's travel advice could be read. Planeteer - MAATS keeps trying.";
  }
  return "No travel advice yet.";
}

/** "A and B", "A, B and C". */
function govsWords(govs: readonly AdvisoryGovInfo[]): string {
  const said = govs.map((gov) => gov.source || gov.name);
  if (!said.length) return "the governments";
  return said.length === 1 ? said[0]! : `${said.slice(0, -1).join(", ")} and ${said.at(-1)!}`;
}

/** The alert as the banner takes it: always grave (a "do not travel" stays until dismissed), placed nowhere. */
export function asBannerAlert(alert: AdvisoryAlert): NewsAlert {
  const [id, , , title, source, changed, seen] = alert;
  return [id, 3, "alert", title, source, changed, seen, false, null, null];
}

/** The key of the country an alert is about ("a:us:IR:1796...": "IR"). */
export const alertKey = (id: string): string | null => (isAdvisoryId(id) ? id.split(":")[2]! : null);

/** The level words of a part listed under a column ("Gaza: Level 4: Do Not Travel"). */
export const partWords = (part: [string, AdvisoryLevel, string]): string => `${part[0]}: ${part[2]}`;

/** The line of a government that says nothing (yet) about a country: still being read, or nothing published. */
export function noColumnWords(govs: readonly AdvisoryGovInfo[], gov: AdvisoryGov): string {
  const reading = govs.find((one) => one.id === gov)?.reading;
  return reading
    ? `Not read yet: its pages are still being read (${reading[0]} of ${reading[1]} so far)`
    : "No advice published for this country";
}
