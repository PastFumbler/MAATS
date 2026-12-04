// The plane filter's rules, without a page or a map: checking the setting,
// judging a plane, the altitude bands, the type families, the words of every
// row, and the words of the summary, the note on the map and the coverage
// line. The shared machinery (the "only" or "except" the panel writes, the
// rows of a tree, finding a row by its words) is in filterlogic.ts. See
// docs/ARCHITECTURE.md, "Plane filters".
//
// Everything a feed named (an airline designator, a type code, a country) is
// compared exactly as the engine sent it, and only ever shown as plain text.

import { allows, fold } from "./filterlogic";
import type { Counted, FactValue, TreeGroup, ValueRow } from "./filterlogic";
import { ALTITUDE_BANDS, PLANE_KINDS } from "./protocol";
import type { AltitudeBand, FilterRule, PlaneFacts, PlaneFamily, PlaneFilter, PlaneKind } from "./protocol";

/** The five choices, in the order of the panel's tabs. */
export const PLANE_CHOICES = ["airline", "type", "country", "kind", "altitude"] as const;
export type PlaneChoice = typeof PLANE_CHOICES[number];

/** At most this many entries in one list of the setting (the engine's limit). */
export const PLANE_LIST_AT_MOST = 1000;
/** A country is 1 to this many characters long (the engine's limit). */
const TEXT_AT_MOST = 80;

export const PLANE_CHOICE_WORDS: Record<PlaneChoice, string> = {
  airline: "Airline", type: "Type", country: "Country", kind: "Kind", altitude: "Altitude",
};

/** The words of each kind, in PLANE_KINDS' order; null is "Not known". */
export const KIND_WORDS: Record<PlaneKind, string> = {
  airliner: "Airliner", cargo: "Cargo airline", business: "Business jet", light: "Light aircraft",
  helicopter: "Helicopter", military: "Military", glider: "Glider, balloon or drone", other: "Other",
};

/** The words of each altitude band; null is "Altitude not known". */
export const BAND_WORDS: Record<AltitudeBand, string> = {
  ground: "On the ground", low: "Below 10,000 ft", mid: "10,000 to 30,000 ft", high: "Above 30,000 ft",
};

const BAND_INDEX: ReadonlyMap<AltitudeBand | null, number> = new Map([[null, 0], ...ALTITUDE_BANDS.map((b, i) => [b, i + 1] as const)]);
const KIND_INDEX: ReadonlyMap<PlaneKind | null, number> = new Map([[null, 0], ...PLANE_KINDS.map((k, i) => [k, i + 1] as const)]);

/**
 * A plane's altitude band from ITEM position 11: 0 is on the ground (the
 * wire's 0 means "on the ground"), below 10,000 ft, 10,000 to 30,000 ft (both
 * ends in), above 30,000 ft; null when the plane does not say.
 */
export function altitudeBand(alt: number | null | undefined): AltitudeBand | null {
  if (typeof alt !== "number" || !Number.isFinite(alt)) return null;
  if (alt === 0) return "ground";
  if (alt < 10000) return "low";
  return alt <= 30000 ? "mid" : "high";
}

/** The band and kind as small numbers (0: not known), for the store's typed columns. */
export const bandIndex = (band: AltitudeBand | null): number => BAND_INDEX.get(band) ?? 0;
export const bandAt = (index: number): AltitudeBand | null => (index > 0 ? ALTITUDE_BANDS[index - 1] ?? null : null);
export const kindIndex = (kind: PlaneKind | null): number => KIND_INDEX.get(kind) ?? 0;
export const kindAt = (index: number): PlaneKind | null => (index > 0 ? PLANE_KINDS[index - 1] ?? null : null);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isPlaneChoice = (key: string): key is PlaneChoice => (PLANE_CHOICES as readonly string[]).includes(key);

/** Whether a value may stand in the list of a choice (the engine's checks). */
export function validPlaneEntry(choice: PlaneChoice, value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "string") return false;
  switch (choice) {
    case "airline": return /^[A-Z]{3}$/.test(value);
    case "type": return /^[A-Z0-9]{2,4}$/.test(value);
    case "country": return [...value].length >= 1 && [...value].length <= TEXT_AT_MOST;
    case "kind": return (PLANE_KINDS as readonly string[]).includes(value);
    case "altitude": return (ALTITUDE_BANDS as readonly string[]).includes(value);
  }
}

/**
 * The setting, checked as the engine checks it; anything malformed makes the
 * whole filter {} (every plane shows). `{"except": []}` is left out;
 * `{"only": []}` is kept (it lets no plane through).
 */
export function cleanPlaneFilter(raw: unknown): PlaneFilter {
  if (!isObject(raw)) return {};
  const clean: Record<string, FilterRule<FactValue>> = {};
  for (const [key, rule] of Object.entries(raw)) {
    if (!isPlaneChoice(key) || !isObject(rule)) return {};
    const names = Object.keys(rule);
    const how = names[0];
    if (names.length !== 1 || (how !== "only" && how !== "except")) return {};
    const list = rule[how];
    if (!Array.isArray(list) || list.length > PLANE_LIST_AT_MOST) return {};
    if (!list.every((entry) => validPlaneEntry(key, entry))) return {};
    if (new Set(list).size !== list.length) return {};
    if (how === "except" && list.length === 0) continue;
    clean[key] = how === "only" ? { only: [...list] as FactValue[] } : { except: [...list] as FactValue[] };
  }
  return clean as PlaneFilter;
}

export function isPlaneFiltering(filter: PlaneFilter): boolean {
  return Object.keys(filter).length > 0;
}

export function planeRuleOf(filter: PlaneFilter, choice: PlaneChoice): FilterRule<FactValue> | undefined {
  return filter[choice] as FilterRule<FactValue> | undefined;
}

// ---------------------------------------------------------------- judging

interface ChoiceJudge { readonly only: boolean; readonly values: ReadonlySet<FactValue>; }

/** A plane filter made ready for judging many planes: made once per change of the filter. */
export interface PlaneJudge {
  readonly active: boolean;
  readonly airline: ChoiceJudge | null;
  readonly type: ChoiceJudge | null;
  readonly country: ChoiceJudge | null;
  readonly kind: ChoiceJudge | null;
  readonly altitude: ChoiceJudge | null;
}

function choiceJudge(rule: FilterRule<FactValue> | undefined): ChoiceJudge | null {
  if (!rule) return null;
  return "only" in rule ? { only: true, values: new Set(rule.only) } : { only: false, values: new Set(rule.except) };
}

export function compilePlaneFilter(filter: PlaneFilter): PlaneJudge {
  return {
    active: isPlaneFiltering(filter),
    airline: choiceJudge(planeRuleOf(filter, "airline")),
    type: choiceJudge(planeRuleOf(filter, "type")),
    country: choiceJudge(planeRuleOf(filter, "country")),
    kind: choiceJudge(planeRuleOf(filter, "kind")),
    altitude: choiceJudge(planeRuleOf(filter, "altitude")),
  };
}

/** Whether a plane passes every choice that is there. Once per report and once per change; never per frame. */
export function passesPlane(judge: PlaneJudge, airline: string | null, type: string | null, country: string | null,
  kind: PlaneKind | null, band: AltitudeBand | null): boolean {
  if (!judge.active) return true;
  const { airline: a, type: t, country: c, kind: k, altitude: h } = judge;
  return (h === null || h.values.has(band) === h.only)
    && (k === null || k.values.has(kind) === k.only)
    && (a === null || a.values.has(airline) === a.only)
    && (t === null || t.values.has(type) === t.only)
    && (c === null || c.values.has(country) === c.only);
}

export function passesPlaneFacts(judge: PlaneJudge, facts: PlaneFacts): boolean {
  return passesPlane(judge, facts[0], facts[1], facts[2], facts[3], altitudeBand(facts[4]));
}

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/** A kind as the engine sent it, or null when it is not one of PLANE_KINDS. */
export function cleanKind(value: unknown): PlaneKind | null {
  return typeof value === "string" && (PLANE_KINDS as readonly string[]).includes(value) ? value as PlaneKind : null;
}

/**
 * A plane's facts as the engine sent them (a search result's `plane_facts`:
 * positions 12 to 15 and 11), checked: null when it is not a list of five.
 */
export function cleanPlaneFacts(raw: unknown): PlaneFacts | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null;
  const [airline, type, country, kind, alt] = raw as unknown[];
  return [text(airline), text(type), text(country), cleanKind(kind),
    typeof alt === "number" && Number.isFinite(alt) ? alt : null];
}

// ---------------------------------------------------------------- the type families

/** The ten families (docs/ARCHITECTURE.md, "Plane filters"), for an engine that sends none. */
export const FALLBACK_FAMILIES: readonly PlaneFamily[] = [
  { id: "narrow", label: "Airliners, narrow-body", codes: [] },
  { id: "wide", label: "Airliners, wide-body", codes: [] },
  { id: "regional", label: "Regional airliners", codes: [] },
  { id: "business", label: "Business jets", codes: [] },
  { id: "light", label: "Light aircraft", codes: [] },
  { id: "helicopter", label: "Helicopters", codes: [] },
  { id: "military", label: "Military", codes: [] },
  { id: "gliders", label: "Gliders and balloons", codes: [] },
  { id: "other", label: "Other types", codes: [] },
  { id: "none", label: "Not reported", codes: [null] },
];

const shortText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length > 0 && [...value].length <= most;

/**
 * `plane_types` of GET /api/state, checked: families with an id and words,
 * codes valid and none twice in the tree, one family "other" and one "none".
 * Anything else gives the fallback families (every code then lands in "Other types").
 */
export function cleanFamilies(raw: unknown): readonly PlaneFamily[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return FALLBACK_FAMILIES;
  const seen = new Set<string | null>();
  const families: PlaneFamily[] = [];
  for (const family of raw as unknown[]) {
    if (!isObject(family) || !shortText(family.id, 40) || !shortText(family.label, TEXT_AT_MOST)
      || !Array.isArray(family.codes) || family.codes.length > PLANE_LIST_AT_MOST) return FALLBACK_FAMILIES;
    for (const code of family.codes as unknown[]) {
      if (!validPlaneEntry("type", code) || seen.has(code as string | null)) return FALLBACK_FAMILIES;
      seen.add(code as string | null);
    }
    families.push({ id: family.id, label: family.label, codes: [...family.codes as (string | null)[]] });
  }
  if (!families.some((f) => f.id === "other") || !families.some((f) => f.id === "none")) return FALLBACK_FAMILIES;
  return families;
}

/**
 * The tree of the Type tab: each family with one row per type code, in the
 * table's order; every code held (or named by the setting) that no family
 * holds joins "Other types", A to Z. "Not reported" is the one row of null.
 */
export function familyTree(families: readonly PlaneFamily[], extra: Iterable<FactValue>): TreeGroup[] {
  const known = new Set<FactValue>(families.flatMap((family) => family.codes));
  const others = [...new Set([...extra].filter((code): code is string => typeof code === "string" && !known.has(code)))]
    .sort();
  return families.map((family) => {
    const codes: (string | null)[] = family.id === "other" ? [...family.codes, ...others] : family.codes;
    return {
      id: family.id, label: family.label,
      kinds: codes.map((code) => ({ label: code === null ? "No type code sent" : code, values: [code] })),
    };
  });
}

// ---------------------------------------------------------------- airlines

/** `plane_airlines` of GET /api/state, checked: designator to name, plain text. */
export function cleanAirlineNames(raw: unknown): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  if (!isObject(raw)) return names;
  for (const [code, name] of Object.entries(raw)) {
    if (/^[A-Z]{3}$/.test(code) && shortText(name, TEXT_AT_MOST)) names.set(code, name);
  }
  return names;
}

/** The words of a plane value's row. An airline's name is shown with its designator; one not in the list says so. */
export function planeValueName(choice: PlaneChoice, value: FactValue, names: ReadonlyMap<string, string>): string {
  if (choice === "airline") {
    if (value === null) return "Private or unknown";
    const name = names.get(String(value));
    return name ? `${name} (${value})` : `${value} (name not in the list)`;
  }
  if (choice === "country") return value === null ? "Not known" : String(value);
  if (choice === "kind") return value === null ? "Not known" : KIND_WORDS[value as PlaneKind] ?? String(value);
  if (choice === "altitude") return value === null ? "Altitude not known" : BAND_WORDS[value as AltitudeBand] ?? String(value);
  return value === null ? "No type code sent" : String(value);
}

// ---------------------------------------------------------------- the rows of a choice

function ruleValues(rule: FilterRule<FactValue> | undefined): FactValue[] {
  if (!rule) return [];
  return "only" in rule ? rule.only : rule.except;
}

/**
 * Every value listed in a choice, each once: what "All", "None" and a tick
 * write the rule from. Airline and Country: the values of the planes held,
 * those in the setting, and "not known"; Kind and Altitude: the fixed lists
 * and "not known"; Type: every code of the tree (with those held and named).
 */
export function planeListedValues(choice: PlaneChoice, counted: Counted, rule: FilterRule<FactValue> | undefined,
  tree: readonly TreeGroup[]): FactValue[] {
  if (choice === "kind") return [...PLANE_KINDS, null];
  if (choice === "altitude") return [...ALTITUDE_BANDS, null];
  const values = new Set<FactValue>(choice === "type" ? tree.flatMap((g) => g.kinds.flatMap((k) => k.values)) : []);
  for (const [value, n] of counted) if (n > 0) values.add(value);
  if (choice !== "type") values.add(null);
  for (const value of ruleValues(rule)) values.add(value);
  return [...values];
}

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/**
 * The rows of Airline, Country, Kind or Altitude. Airline and Country: by
 * count, most first, then A to Z, "not known" last; a value the setting names
 * that no plane held has stays listed with 0. Kind and Altitude: their fixed
 * order, every row always there.
 */
export function planeValueRows(choice: Exclude<PlaneChoice, "type">, counted: Counted,
  rule: FilterRule<FactValue> | undefined, names: ReadonlyMap<string, string>): ValueRow[] {
  const counts = new Map<FactValue, number>();
  for (const [value, n] of counted) counts.set(value, (counts.get(value) ?? 0) + n);
  const rows = planeListedValues(choice, counted, rule, []).map((value) => ({
    value, name: planeValueName(choice, value, names), count: counts.get(value) ?? 0, on: allows(rule, value),
  }));
  if (choice === "kind" || choice === "altitude") return rows;
  return rows.sort((a, b) => (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0)
    || b.count - a.count || byName.compare(a.name, b.name));
}

/** How many planes held have a value for this choice. */
export function planeKnownCount(counted: Counted, held: number): number {
  let unknown = 0;
  for (const [value, n] of counted) if (value === null) unknown += n;
  return Math.max(0, held - unknown);
}

// ---------------------------------------------------------------- words

const whole = new Intl.NumberFormat();
const number = (n: number): string => whole.format(n);
const planes = (n: number): string => (n === 1 ? "plane" : "planes");

export function planeSummaryWords(shown: number, held: number, filtering: boolean): string {
  return filtering ? `Showing ${number(shown)} of ${number(held)} ${planes(held)}` : `Showing every plane: ${number(held)}`;
}

export function planeNoteWords(shown: number, held: number): string {
  return `Filtered: ${number(shown)} of ${number(held)} ${planes(held)}`;
}

export function planeReadoutTip(shown: number, held: number): string {
  return `${number(shown)} of ${number(held)} ${planes(held)} held pass your filter`;
}

/** Under Airline and Country, always: where the values come from. */
export const AIRLINE_NOTE = "From the first three letters of the callsign.";
export const COUNTRY_NOTE = "The country that gave the plane its radio address. Never looked up anywhere else.";

/** Where the airlines' names come from, as `plane_airlines_from` of GET /api/state says (nothing: not said). */
export function airlineNamesWords(from: unknown): string {
  if (from === "wikidata") return "Names from Wikidata.";
  if (from === "made-up") return "Names made up, like the planes.";
  return "";
}

/**
 * The coverage line: "Known for 2,931 of 3,100 planes", empty when every
 * plane held has a value; Airline and Country always show it, with their note
 * (Airline: and where its names come from, when the engine says).
 */
export function planeCoverageWords(choice: PlaneChoice, known: number, held: number, namesFrom?: unknown): string {
  const line = `Known for ${number(known)} of ${number(held)} ${planes(held)}`;
  if (choice === "airline") return [`${line}.`, AIRLINE_NOTE, airlineNamesWords(namesFrom)].filter(Boolean).join(" ");
  if (choice === "country") return `${line}. ${COUNTRY_NOTE}`;
  return known >= held ? "" : line;
}

export function planeNothingFoundWords(choice: PlaneChoice, text: string): string {
  return `No ${choice === "airline" ? "airline" : choice === "country" ? "country" : "type"} holds "${text.trim()}"`;
}

/** Whether a row of the plane side is found by the find box (its words, or an airline's designator). */
export function planeFindMatches(name: string, text: string): boolean {
  const wanted = fold(text);
  return wanted === "" || fold(name).includes(wanted);
}
