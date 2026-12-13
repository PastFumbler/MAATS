// Government travel advice's reckoning (docs/ARCHITECTURE.md, "Travel advice"):
// the checking of what arrives, the panel's sorting and filtering, its words,
// and the alert banner's shape. Plain reckoning, no page: tested by
// advisorylogic.test.ts.
//
// Each government's advice stays in its own column, on its own scale and in
// its own words. Nothing here adds, averages or compares one government's
// level with another's: there is no combined score and no "tension" number.
// This is travel advice for travellers, not a military alert state.
// The map colours (tintlogic.ts) are the one place where the steps are lined
// up, by position.
//
// Every word of the advice came from a feed: it is put on the page as plain
// text only.

import type {
  AdvisoriesBrief, AdvisoryAlert, AdvisoryColumn, AdvisoryGov, AdvisoryGovInfo, AdvisoryLevel, AdvisoryNotes,
  AdvisoryNotices, AdvisoryRow, AdvisorySort, AdvisoryView, EasaNotice, FaaNotice, NewsAlert, NoticeKind, SeaNotice,
  SourceStatus,
} from "./protocol";
import { ADVISORY_GOVS, ADVISORY_SORTS, NOTICE_KINDS } from "./protocol";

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
export const NO_ADVISORIES: AdvisoriesBrief = { rev: 0, govs: [], rows: [], alerts: [], notices: null };

/** The heading of each row's group for ships and planes, and what the panel says about it. */
export const NOTICES_HEAD = "For ships and planes";
export const NOTICES_WORDS = "Counts of official notices, not a measure of danger.";
/** The one line the panel shows above the rows about them (the rest folds out under it: `notesWords`). */
export const NOTICES_LINE = `${NOTICES_HEAD}: ${NOTICES_WORDS}`;
const RULE = /^(?:SFAR \d{1,4}|NOTAM A\d{4}\/\d{2})$/;
const COUNT_AT_MOST = 999;
const STATES = ["live", "connecting", "stale", "error", "off"] as const;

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
  // The whole-country level and the higher part (the map colours): both must be a level or null; anything else (or
  // an answer without them) gives null and null, so that nothing is ever coloured on a guess.
  const fair = (value: unknown): boolean => value === null || isLevel(value);
  const known = fair(one.whole) && fair(one.part);
  const whole = known && isLevel(one.whole) ? one.whole : null;
  const part = known && isLevel(one.part) && (whole === null || one.part > whole) ? one.part : null;
  return {
    level: one.level, words, changed: finite(one.changed) ? one.changed : null, regional: one.regional === true,
    note: text(one.note, 160), parts, whole, part, page: one.page === true,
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

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= COUNT_AT_MOST;

/** One row's counts for ships and planes, checked: what cannot be read is left out; undefined when none is left. */
export function cleanNotices(raw: unknown): AdvisoryNotices | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const one = raw as Record<string, unknown>;
  const made: AdvisoryNotices = {};
  const easa = one.easa as Record<string, unknown> | null | undefined;
  if (easa && typeof easa === "object" && isCount(easa.count) && easa.count > 0) {
    const names = Array.isArray(easa.names) ? easa.names.slice(0, 4).map((name) => text(name, 160)).filter(
      (name): name is string => name !== null) : [];
    made.easa = { count: easa.count, names, page: easa.page === true } satisfies EasaNotice;
  }
  const faa = one.faa as Record<string, unknown> | null | undefined;
  if (faa && typeof faa === "object" && isCount(faa.notices)) {
    const rules = Array.isArray(faa.rules) ? faa.rules.slice(0, 6).filter(
      (rule): rule is string => typeof rule === "string" && RULE.test(rule)) : [];
    if (rules.length || faa.notices > 0) made.faa = { rules, notices: faa.notices, page: faa.page === true } satisfies FaaNotice;
  }
  for (const kind of ["nga", "ukmto"] as const) {
    const sea = one[kind] as Record<string, unknown> | null | undefined;
    if (sea && typeof sea === "object" && isCount(sea.count) && sea.count > 0) {
      made[kind] = { count: sea.count, page: sea.page === true } satisfies SeaNotice;
    }
  }
  return Object.keys(made).length ? made : undefined;
}

/** What the engine says about the notices as a whole, checked; null when it says nothing readable. */
export function cleanNotes(raw: unknown): AdvisoryNotes | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const one = raw as Record<string, unknown>;
  if (!isCount(one.reach_nm) || one.reach_nm === 0 || !isCount(one.days) || one.days === 0) return null;
  const sources: AdvisoryNotes["sources"] = [];
  for (const source of Array.isArray(one.sources) ? one.sources.slice(0, 8) : []) {
    if (!Array.isArray(source) || source.length !== 3) continue;
    const [kind, name, state] = source as unknown[];
    const said = text(name, 20);
    if ((NOTICE_KINDS as readonly unknown[]).includes(kind) && said && (STATES as readonly unknown[]).includes(state)
      && !sources.some((held) => held[0] === kind)) {
      sources.push([kind as NoticeKind, said, state as AdvisoryNotes["sources"][number][2]]);
    }
  }
  const areas: AdvisoryNotes["areas"] = [];
  for (const area of Array.isArray(one.areas) ? one.areas.slice(0, 20) : []) {
    if (!Array.isArray(area) || area.length !== 3) continue;
    const name = text(area[0], 80);
    if (name && typeof area[1] === "boolean" && isCount(area[2])) areas.push([name, area[1], area[2]]);
  }
  const outlines = one.outlines === "ready" || one.outlines === "none" ? one.outlines : "loading";
  return {
    reachNm: one.reach_nm, days: one.days, outlines, sources, areas, madeUp: one.made_up === true, fault: one.fault === true,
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
  if (!Object.keys(advice).length) return null;
  const notices = cleanNotices(one.notices);
  return notices ? { key: one.key, name, advice, notices } : { key: one.key, name, advice };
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
  return { rev, govs, rows, alerts: cleanAdvisoryAlerts(one.alerts), notices: cleanNotes(one.notices) };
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
  // The governments' sources only: the FAA's list of notices (`notice`) says nothing about their advice.
  const used = sources.filter((source) => source.kind === "advisories" && !source.notice && source.state !== "off");
  if (brief.rows.length) return `${brief.rows.length} countries from ${govsWords(brief.govs)}.`;
  if (advisoriesLoading(sources)) return LOADING_WORDS;
  if (used.length && used.every((source) => source.state === "error")) {
    return "No government's travel advice could be read. Planeteer - MAATS keeps trying.";
  }
  return "No travel advice yet.";
}

/**
 * What the left toolbar's Travel advice switch says under its name while it is on: how many countries have
 * advice, "loading" while a government is on its first answer with none yet, else nothing (only "on").
 */
export function switchWords(countries: number, sources: readonly SourceStatus[]): string {
  if (countries > 0) return String(countries);
  return advisoriesLoading(sources) ? "loading" : "";
}

/**
 * Whether a government's travel advice is still on its first answer (the panel's line and the switch's word). The
 * FAA's list of notices (`notice`) is no government's advice: it never makes the layer "loading".
 */
export function advisoriesLoading(sources: readonly SourceStatus[]): boolean {
  return sources.some((source) => source.kind === "advisories" && !source.notice && source.state === "connecting");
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

// ------------------------------------------------------------- for ships and planes

/** One line of a row's group for ships and planes: its words, the longer words of its tip, and its page. */
export interface NoticeLine { kind: NoticeKind; words: string; tip: string; page: boolean; }

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** "A and B", "A, B and C". */
const listWords = (said: readonly string[]): string =>
  (said.length <= 1 ? said[0] ?? "" : `${said.slice(0, -1).join(", ")} and ${said.at(-1)!}`);

/**
 * A row's lines for ships and planes, each source on its own, in the order EASA, FAA, NGA, UKMTO; none when the
 * row has none. Counts of what each source publishes, in its own terms: never added up, never a level.
 */
export function noticeLines(notices: AdvisoryNotices | undefined, notes: AdvisoryNotes | null | undefined): NoticeLine[] {
  if (!notices) return [];
  const reach = notes?.reachNm ?? 200;
  const days = notes?.days ?? 30;
  const lines: NoticeLine[] = [];
  for (const kind of NOTICE_KINDS) {
    if (kind === "easa" && notices.easa) {
      const { count, names, page } = notices.easa;
      lines.push({ kind, page, words: `EASA: ${plural(count, "conflict-zone bulletin", "conflict-zone bulletins")} for airlines`,
        tip: `EASA's Conflict Zone Information Bulletins naming this country${names.length ? `: ${names.join("; ")}` : ""}. `
          + "Advice to airlines, not for flight planning." });
    }
    if (kind === "faa" && notices.faa) {
      const { rules, notices: count, page } = notices.faa;
      const parts: string[] = [];
      if (rules.length) parts.push(`US flight prohibition (${rules.join(", ")})`);
      if (count) parts.push(rules.length ? plural(count, "security notice", "security notices")
        : `${plural(count, "security notice", "security notices")} for US operators`);
      lines.push({ kind, page, words: `FAA: ${parts.join(" and ")}`,
        tip: (rules.length ? `The FAA forbids certain flights by US operators here (${rules.join(", ")}). ` : "")
          + (count ? `${plural(count, "security NOTAM", "security NOTAMs")} of the FAA for US operators. ` : "")
          + "The FAA's own page says what each covers." });
    }
    if ((kind === "nga" || kind === "ukmto") && notices[kind]) {
      const { count, page } = notices[kind]!;
      lines.push(kind === "nga"
        ? { kind, page, words: `Navigational warnings (NGA): ${count} within ${reach} NM`,
          tip: `NGA navigational warnings in force (attacks, mines, firing, GPS interference, wrecks and things adrift) `
            + `with a position within ${reach} nautical miles of the country's land. Not for navigation.` }
        : { kind, page, words: `UKMTO: ${plural(count, "report", "reports")} in ${days} days within ${reach} NM`,
          tip: `UKMTO security reports of the last ${days} days with a position within ${reach} nautical miles of the `
            + "country's land." });
    }
  }
  return lines;
}

const STATE_WORDS: Record<string, string> = {
  connecting: "still loading", stale: "could not be read just now (the last answer is shown)",
  error: "could not be read", off: "switched off in the News sources",
};

/**
 * What the panel says about the group for ships and planes, under its one line (NOTICES_LINE) when folded out:
 * what each source counts, how far, and any trouble. Empty when the engine says nothing about them.
 */
export function notesWords(notes: AdvisoryNotes | null | undefined): string {
  if (!notes) return "";
  const said: string[] = [];
  if (notes.fault) {
    said.push("The counts stopped after a fault in Planeteer - MAATS (the governments' advice is not affected). "
      + "Switch Travel advice off and on to try again.");
  }
  const kinds = new Set(notes.sources.map((source) => source[0]));
  const named = [kinds.has("easa") ? "EASA's conflict-zone bulletins" : "",
    kinds.has("faa") ? "the FAA's prohibitions and notices for US operators" : ""].filter(Boolean);
  if (named.length) said.push(`${listWords(named)} name the country.`);
  const sea = [kinds.has("nga") ? "NGA's navigational warnings in force" : "",
    kinds.has("ukmto") ? `UKMTO's reports of the last ${notes.days} days` : ""].filter(Boolean);
  if (sea.length) said.push(`${listWords(sea)} are counted within ${notes.reachNm} NM of the country's land.`);
  if (sea.length && notes.outlines === "none") {
    said.push("The sea counts need the country outlines of the place lists, which are not on this PC "
      + "(looked for again every hour).");
  }
  const trouble = notes.sources.filter((source) => source[2] !== "live").map(
    (source) => `${source[1]}: ${STATE_WORDS[source[2]] ?? source[2]}`);
  if (trouble.length) said.push(`${trouble.join(". ")}.`);
  if (notes.areas.length) {
    said.push(`The FAA also lists areas that are no single country: ${notes.areas.map((area) => area[0]).join("; ")}.`);
  }
  if (notes.madeUp) said.push("These notices are made up (test data).");
  return said.join(" ");
}
