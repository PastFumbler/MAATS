// The hazard filters' reckoning (docs/ARCHITECTURE.md, "Hazard filters"): the
// setting `hazard_filter` checked again, the rule a hazard (or an alert) must
// pass, the facts the alert banner keeps to judge its hazards' alerts by (the
// banner, ui/alerts.ts, uses these and no rule of its own), what a tick or a
// choice makes of the filter, the counts per kind and
// the words of the fold button and the Hazards switch. Plain reckoning, no
// page: tested by hazardfilterlogic.test.ts.
//
// The rule: a hazard passes when its kind is ticked AND its severity is at
// least the one chosen. The setting lists the kinds UNticked, so that a kind
// added in a later version is shown. A disease outbreak passes on its tick box
// alone: it carries an agency's own level, which is not the app's severity,
// so "How serious" does not judge it (docs/ARCHITECTURE.md, "Hazard filters").

import { HAZARD_KINDS } from "./hazardlogic";
import type { Hazard, HazardAlert, HazardFilterSetting, HazardKind } from "./protocol";

export type HazardSeverity = 1 | 2 | 3;

/** The filter in force, checked: the kinds unticked (in HAZARD_KINDS order) and the least severity shown. */
export interface HazardFilter {
  readonly kindsOff: readonly HazardKind[];
  readonly minSeverity: HazardSeverity;
}

export const NO_HAZARD_FILTER: HazardFilter = Object.freeze({ kindsOff: Object.freeze([]), minSeverity: 1 });

/** A change is saved this long after the last one: a few quick ticks make one save. */
export const SAVE_AFTER_MS = 500;

/** The three choices of "How serious", in their order. */
export const SEVERITY_CHOICES: readonly { value: HazardSeverity; words: string }[] = [
  { value: 1, words: "All" }, { value: 2, words: "Serious and up" }, { value: 3, words: "Severe only" },
];

/** What each kind's tick box says (a flood warning of the Weather Service is of the kind "flood"). */
export const HAZARD_KIND_PLURALS: Record<HazardKind, string> = {
  earthquake: "Earthquakes", tornado: "Tornado warnings", flood: "Floods and flood warnings", storm: "Storms",
  wildfire: "Wildfires", volcano: "Volcanoes", ice: "Icebergs and sea ice",
  outbreak: "Disease outbreaks (CDC travel notices)",
};

const isSeverity = (value: unknown): value is HazardSeverity => value === 1 || value === 2 || value === 3;
const isKind = (value: unknown): value is HazardKind => (HAZARD_KINDS as readonly unknown[]).includes(value);

/** The kinds in HAZARD_KINDS order, each once. */
const inOrder = (kinds: Iterable<HazardKind>): HazardKind[] => {
  const set = new Set(kinds);
  return HAZARD_KINDS.filter((kind) => set.has(kind));
};

/**
 * The setting as the engine checks it (hazard_filter_problem in
 * engine/protocol.py), checked again: anything malformed, a kind this page
 * does not know, a kind twice or a severity out of range, is no filter at all.
 */
export function cleanHazardFilter(raw: unknown): HazardFilter {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return NO_HAZARD_FILTER;
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).some((key) => key !== "kinds_off" && key !== "min_severity")) return NO_HAZARD_FILTER;
  let kindsOff: HazardKind[] = [];
  if (r.kinds_off !== undefined) {
    const list = r.kinds_off;
    if (!Array.isArray(list) || list.length > HAZARD_KINDS.length || !list.every(isKind)) return NO_HAZARD_FILTER;
    if (new Set(list).size !== list.length) return NO_HAZARD_FILTER;
    kindsOff = inOrder(list);
  }
  let minSeverity: HazardSeverity = 1;
  if (r.min_severity !== undefined) {
    if (!isSeverity(r.min_severity)) return NO_HAZARD_FILTER;
    minSeverity = r.min_severity;
  }
  return kindsOff.length === 0 && minSeverity === 1 ? NO_HAZARD_FILTER : { kindsOff, minSeverity };
}

/** The setting to save: only what filters ({} for no filter). */
export function settingOf(filter: HazardFilter): HazardFilterSetting {
  const setting: HazardFilterSetting = {};
  if (filter.kindsOff.length) setting.kinds_off = [...filter.kindsOff];
  if (filter.minSeverity !== 1) setting.min_severity = filter.minSeverity;
  return setting;
}

export function isFiltering(filter: HazardFilter): boolean {
  return filter.kindsOff.length > 0 || filter.minSeverity !== 1;
}

export function sameFilter(a: HazardFilter, b: HazardFilter): boolean {
  return a.minSeverity === b.minSeverity && a.kindsOff.join() === b.kindsOff.join();
}

/** The rule: the kind is ticked and the severity is at least the one chosen (an outbreak: its tick box alone). */
export function passes(filter: HazardFilter, kind: HazardKind, severity: number): boolean {
  return (kind === "outbreak" || severity >= filter.minSeverity) && !filter.kindsOff.includes(kind);
}

/**
 * The hazards that pass, in their order; `keep` (the hazard open on its card)
 * stays whatever the filter says. With no filter, the same array.
 */
export function filterHazards(hazards: readonly Hazard[], filter: HazardFilter, keep: string | null = null): readonly Hazard[] {
  if (!isFiltering(filter)) return hazards;
  return hazards.filter((hazard) => hazard.id === keep || passes(filter, hazard.kind, hazard.severity));
}

/** How many hazards pass (the hazard open on its card is not counted unless it passes). */
export function passingCount(hazards: readonly Hazard[], filter: HazardFilter): number {
  if (!isFiltering(filter)) return hazards.length;
  let n = 0;
  for (const hazard of hazards) if (passes(filter, hazard.kind, hazard.severity)) n++;
  return n;
}

/** What the alert banner knows of a hazard's alert: its kind and its severity, by the alert's id. */
export type HazardFacts = ReadonlyMap<string, readonly [HazardKind, number]>;

/**
 * Whether a hazard's alert passes, judged by its facts: only one that passes
 * may flash or stay on the banner. Facts not known: it does not pass.
 */
export function alertPasses(filter: HazardFilter, facts: readonly [HazardKind, number] | undefined): boolean {
  return facts !== undefined && passes(filter, facts[0], facts[1]);
}

/**
 * The facts the banner keeps after a "hazards" message: those of the alerts
 * still on the banner (gone from the engine's list or not), then those of
 * every alert the engine lists now. The rest are forgotten.
 */
export function nextHazardFacts(prev: HazardFacts, onBanner: ReadonlySet<string>,
  alerts: readonly HazardAlert[]): Map<string, readonly [HazardKind, number]> {
  const next = new Map([...prev].filter(([id]) => onBanner.has(id)));
  for (const [id, severity, kind] of alerts) next.set(id, [kind, severity]);
  return next;
}

/** One kind ticked or unticked. */
export function withKind(filter: HazardFilter, kind: HazardKind, on: boolean): HazardFilter {
  const off = new Set(filter.kindsOff);
  if (on) off.delete(kind);
  else off.add(kind);
  return normal(inOrder(off), filter.minSeverity);
}

/** "All" (every kind ticked) or "None" (no kind ticked); the severity stays. */
export function withAllKinds(filter: HazardFilter, on: boolean): HazardFilter {
  return normal(on ? [] : [...HAZARD_KINDS], filter.minSeverity);
}

/** Another choice of "How serious"; the kinds stay. */
export function withMinSeverity(filter: HazardFilter, minSeverity: HazardSeverity): HazardFilter {
  return normal([...filter.kindsOff], minSeverity);
}

function normal(kindsOff: HazardKind[], minSeverity: HazardSeverity): HazardFilter {
  return kindsOff.length === 0 && minSeverity === 1 ? NO_HAZARD_FILTER : { kindsOff, minSeverity };
}

/** How many hazards held there are of each kind (every kind present, 0 when none), whatever the filter says. */
export function kindCounts(hazards: readonly Hazard[]): Map<HazardKind, number> {
  const counts = new Map<HazardKind, number>(HAZARD_KINDS.map((kind) => [kind, 0]));
  for (const hazard of hazards) counts.set(hazard.kind, (counts.get(hazard.kind) ?? 0) + 1);
  return counts;
}

/** What the fold button says: "Filters: all hazards", "Filters: 5 of 7 kinds, serious and up". */
export function filterWords(filter: HazardFilter): string {
  if (!isFiltering(filter)) return "Filters: all hazards";
  const parts: string[] = [];
  const ticked = HAZARD_KINDS.length - filter.kindsOff.length;
  if (ticked === 0) parts.push("no kind ticked");
  else if (filter.kindsOff.length) parts.push(`${ticked} of ${HAZARD_KINDS.length} kinds`);
  if (filter.minSeverity === 2) parts.push("serious and up");
  if (filter.minSeverity === 3) parts.push("severe only");
  return `Filters: ${parts.join(", ")}`;
}

/** The line under the choices: how many of the hazards held the map shows. */
export function summaryWords(shown: number, held: number, filtering: boolean): string {
  if (!filtering) return held === 1 ? "Showing the 1 hazard held" : `Showing every hazard held: ${held}`;
  return `Showing ${shown} of ${held} ${held === 1 ? "hazard" : "hazards"}`;
}
