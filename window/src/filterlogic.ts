// The ship filter's rules, without a page or a map: checking the setting,
// judging a ship, the "only" or "except" the panel writes, the type tree, the
// rows of each choice, finding a row by its words, and the words of the
// summary, the note on the map and the coverage line. Kept apart so that they
// can be tested without a browser. See docs/ARCHITECTURE.md, "Ship filters".
//
// Everything a feed named (a flag, a registry) is compared exactly as the
// engine sent it, and only ever shown as plain text.

import type { FilterRule, ShipFacts, ShipFilter, ShipTypeGroup, ShipTypeKind } from "./protocol";

/** The four choices, in the order of the panel's tabs. */
export const CHOICES = ["flag", "type", "registry", "class"] as const;
export type Choice = typeof CHOICES[number];
/** A value of one choice: a flag or registry (null: not known), a type number, or a class. */
export type FactValue = string | number | null;

/** At most this many entries in one list of the setting (the engine's limit). */
export const LIST_AT_MOST = 400;
/** A flag or registry is 1 to this many characters long (the engine's limit). */
export const TEXT_AT_MOST = 80;
export const TYPE_HIGHEST = 99;
/** The panel saves the setting this long after the last tick; Clear saves at once. */
export const SAVE_AFTER_MS = 500;

/** The words of the four tabs. */
export const CHOICE_WORDS: Record<Choice, string> = {
  flag: "Flag", type: "Type", registry: "Registered in", class: "AIS class",
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isChoice = (key: string): key is Choice => (CHOICES as readonly string[]).includes(key);
const length = (text: string): number => [...text].length;

/** Whether a value may stand in the list of a choice (the engine's checks). */
export function validEntry(choice: Choice, value: unknown): boolean {
  switch (choice) {
    case "flag":
    case "registry":
      return value === null || (typeof value === "string" && length(value) >= 1 && length(value) <= TEXT_AT_MOST);
    case "type":
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= TYPE_HIGHEST;
    case "class":
      return value === "A" || value === "B" || value === null;
  }
}

/**
 * The setting, checked as the engine checks it. Anything malformed (a key
 * other than the four, a rule with not exactly one of "only" and "except", a
 * list too long, with an entry twice or an entry of the wrong kind) makes the
 * whole filter {}: every ship shows. `{"except": []}` is left out (it lets
 * every ship through); `{"only": []}` is kept (it lets none through).
 */
export function cleanFilter(raw: unknown): ShipFilter {
  if (!isObject(raw)) return {};
  const clean: Partial<Record<Choice, FilterRule<FactValue>>> = {};
  for (const [key, rule] of Object.entries(raw)) {
    if (!isChoice(key) || !isObject(rule)) return {};
    const names = Object.keys(rule);
    const how = names[0];
    if (names.length !== 1 || (how !== "only" && how !== "except")) return {};
    const list = rule[how];
    if (!Array.isArray(list) || list.length > LIST_AT_MOST) return {};
    if (!list.every((entry) => validEntry(key, entry))) return {};
    if (new Set(list).size !== list.length) return {};
    if (how === "except" && list.length === 0) continue;
    clean[key] = how === "only" ? { only: [...list] as FactValue[] } : { except: [...list] as FactValue[] };
  }
  return clean as ShipFilter;
}

/** True while the filter holds back any ship at all (or could). */
export function isFiltering(filter: ShipFilter): boolean {
  return Object.keys(filter).length > 0;
}

/** The rule of one choice, or undefined when that choice lets every ship through. */
export function ruleOf(filter: ShipFilter, choice: Choice): FilterRule<FactValue> | undefined {
  return filter[choice] as FilterRule<FactValue> | undefined;
}

/** Whether a rule lets a value through. No rule lets everything through. */
export function allows(rule: FilterRule<FactValue> | undefined, value: FactValue): boolean {
  if (!rule) return true;
  return "only" in rule ? rule.only.includes(value) : !rule.except.includes(value);
}

// ---------------------------------------------------------------- judging

interface ChoiceJudge { readonly only: boolean; readonly values: ReadonlySet<FactValue>; }

/** A filter made ready for judging many ships: made once per change of the filter. */
export interface Judge {
  readonly active: boolean;
  readonly flag: ChoiceJudge | null;
  readonly type: ChoiceJudge | null;
  readonly registry: ChoiceJudge | null;
  readonly cls: ChoiceJudge | null;
}

function choiceJudge(rule: FilterRule<FactValue> | undefined): ChoiceJudge | null {
  if (!rule) return null;
  return "only" in rule ? { only: true, values: new Set(rule.only) } : { only: false, values: new Set(rule.except) };
}

export function compileFilter(filter: ShipFilter): Judge {
  return {
    active: isFiltering(filter),
    flag: choiceJudge(ruleOf(filter, "flag")),
    type: choiceJudge(ruleOf(filter, "type")),
    registry: choiceJudge(ruleOf(filter, "registry")),
    cls: choiceJudge(ruleOf(filter, "class")),
  };
}

/**
 * Whether a ship passes: it must pass every choice that is there. Called once
 * per report and once per ship when the filter changes; never per frame.
 */
export function passes(judge: Judge, flag: string | null, type: number, aisClass: "A" | "B" | null,
  registry: string | null): boolean {
  if (!judge.active) return true;
  const { flag: f, type: t, registry: r, cls: c } = judge;
  return (f === null || f.values.has(flag) === f.only)
    && (t === null || t.values.has(type) === t.only)
    && (c === null || c.values.has(aisClass) === c.only)
    && (r === null || r.values.has(registry) === r.only);
}

export function passesFacts(judge: Judge, facts: ShipFacts): boolean {
  return passes(judge, facts[0], facts[1], facts[2], facts[3]);
}

/**
 * A ship's facts as the engine sent them (an ITEM's positions 12 to 15, or a
 * search result's `ship_facts`), checked: null when it is not a list of four.
 * A type that is not a whole number 0 to 99 is 0, "not reported".
 */
export function cleanShipFacts(raw: unknown): ShipFacts | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const [flag, type, aisClass, registry] = raw as unknown[];
  // Only compared, never shown: kept exactly as sent, or the judging would differ from the map's.
  const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
  return [
    text(flag),
    validEntry("type", type) ? type as number : 0,
    aisClass === "A" || aisClass === "B" ? aisClass : null,
    text(registry),
  ];
}

// ---------------------------------------------------------------- writing a rule

/**
 * The rule the panel writes after a change, from every value listed in that
 * choice (each once), whether each is ticked, and the rule there was before.
 * The kind follows what the user did, never how many boxes are ticked:
 *
 * - every one ticked: undefined (the key is left out);
 * - the rule before was "only" (the user pressed "None", or ticked from
 *   there): "only" with the ticked ones, so "only Finland" stays only Finland
 *   when a ship of another flag arrives, and nothing ticked is "only nothing";
 * - otherwise (no rule before, or "except": the user unticked from
 *   everything): "except" with the ones not ticked, so "everything but
 *   pleasure craft" lets in a value never seen before, and unticking the one
 *   box "Not known" of Registered in means "only the ships whose registry is
 *   known" (a registry that arrives later is let through).
 *
 * At most LIST_AT_MOST entries (the engine's limit): should the list of that
 * kind be longer, the other kind is written if it fits; only with more than
 * twice that many values listed is the list cut (never seen: there are about
 * 250 countries).
 */
export function writeRule(listed: readonly FactValue[], ticked: (value: FactValue) => boolean,
  before?: FilterRule<FactValue>, most: number = LIST_AT_MOST): FilterRule<FactValue> | undefined {
  const on: FactValue[] = [], off: FactValue[] = [];
  for (const value of listed) (ticked(value) ? on : off).push(value);
  if (off.length === 0) return undefined;
  const fromOnly = before !== undefined && "only" in before;
  const only = (): FilterRule<FactValue> => ({ only: on.slice(0, most) });
  const except = (): FilterRule<FactValue> => ({ except: off.slice(0, most) });
  if (fromOnly) return on.length <= most || off.length > most ? only() : except();
  return off.length <= most || on.length > most ? except() : only();
}

/** The filter with one choice's rule put in (or taken out, with undefined). */
export function withRule(filter: ShipFilter, choice: Choice, rule: FilterRule<FactValue> | undefined): ShipFilter {
  const next: Record<string, unknown> = { ...filter };
  if (rule) next[choice] = rule;
  else delete next[choice];
  return next as ShipFilter;
}

// ---------------------------------------------------------------- the type tree

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The ten groups and their numbers (docs/ARCHITECTURE.md, "The type groups"), in the panel's order. */
export const TYPE_GROUPS: readonly { id: string; label: string; numbers: readonly number[] }[] = [
  { id: "cargo", label: "Cargo", numbers: range(70, 79) },
  { id: "tanker", label: "Tanker", numbers: range(80, 89) },
  { id: "passenger", label: "Passenger", numbers: range(60, 69) },
  { id: "fishing", label: "Fishing", numbers: [30] },
  { id: "tug", label: "Tug or service", numbers: [...range(31, 34), ...range(50, 54), ...range(56, 59)] },
  { id: "pleasure", label: "Pleasure", numbers: [36, 37] },
  { id: "highspeed", label: "High-speed", numbers: range(40, 49) },
  { id: "military", label: "Military or law enforcement", numbers: [35, 55] },
  { id: "other", label: "Other", numbers: [...range(1, 29), 38, 39, ...range(90, 99)] },
  { id: "none", label: "Not reported", numbers: [0] },
];

/**
 * The tree for an engine that sends no `ship_types` (older than the filters):
 * the ten groups, each one detailed type of its own name. The wordings of the
 * AIS list live in the engine only.
 */
export const FALLBACK_TYPE_TREE: readonly ShipTypeGroup[] = TYPE_GROUPS.map((group) => ({
  id: group.id, label: group.label, kinds: [{ label: group.label, numbers: [...group.numbers] }],
}));

const shortText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length > 0 && length(value) <= most;

/**
 * `ship_types` of GET /api/state, checked: groups with an id and words, each
 * with detailed types holding whole numbers 0 to 99, no number twice in the
 * tree. Anything else gives the fallback tree.
 */
export function cleanTypeTree(raw: unknown): readonly ShipTypeGroup[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return FALLBACK_TYPE_TREE;
  const seen = new Set<number>();
  const groups: ShipTypeGroup[] = [];
  for (const group of raw as unknown[]) {
    if (!isObject(group) || !shortText(group.id, 40) || !shortText(group.label, TEXT_AT_MOST)
      || !Array.isArray(group.kinds) || group.kinds.length === 0) return FALLBACK_TYPE_TREE;
    const kinds: ShipTypeKind[] = [];
    for (const kind of group.kinds as unknown[]) {
      if (!isObject(kind) || !shortText(kind.label, TEXT_AT_MOST) || !Array.isArray(kind.numbers)
        || kind.numbers.length === 0) return FALLBACK_TYPE_TREE;
      for (const number of kind.numbers as unknown[]) {
        if (!validEntry("type", number) || seen.has(number as number)) return FALLBACK_TYPE_TREE;
        seen.add(number as number);
      }
      kinds.push({ label: kind.label, numbers: [...kind.numbers as number[]] });
    }
    groups.push({ id: group.id, label: group.label, kinds });
  }
  return groups;
}

/** Every type number of the tree, once each. */
export function treeNumbers(tree: readonly ShipTypeGroup[]): number[] {
  return tree.flatMap((group) => group.kinds.flatMap((kind) => kind.numbers));
}

// ---------------------------------------------------------------- the rows of a choice

/** How many ships held have each value: `[value, ships]`, as the map side counts them. */
export type Counted = readonly (readonly [FactValue, number])[];

/** Checked, unchecked, or (a type group or detailed type) partly. */
export type Tick = "on" | "off" | "mixed";

export interface ValueRow { value: FactValue; name: string; count: number; on: boolean; }

export interface TypeKindRow { label: string; numbers: number[]; count: number; tick: Tick; }
export interface TypeGroupRow {
  id: string; label: string; count: number; tick: Tick;
  /** The group stays listed though no ship held has it: the setting names one of its numbers. */
  named: boolean;
  kinds: TypeKindRow[];
}

/** The words of a value's row. */
export function valueName(choice: Choice, value: FactValue): string {
  if (choice === "class") return value === "A" ? "A (ships)" : value === "B" ? "B (small craft)" : "Not known";
  if (value === null) return choice === "flag" ? "Unknown flag" : "Not known";
  return String(value);
}

function countsOf(counted: Counted): Map<FactValue, number> {
  const counts = new Map<FactValue, number>();
  for (const [value, n] of counted) counts.set(value, (counts.get(value) ?? 0) + n);
  return counts;
}

function ruleValues(rule: FilterRule<FactValue> | undefined): FactValue[] {
  if (!rule) return [];
  return "only" in rule ? rule.only : rule.except;
}

/**
 * Every value listed in a choice, each once: what "All", "None" and a tick
 * write the rule from. Flag and Registered in: the values of the ships held
 * and those in the setting ("Not known" always for Registered in); AIS class:
 * A, B and not known; type: every number of the tree.
 */
export function listedValues(choice: Choice, counted: Counted, rule: FilterRule<FactValue> | undefined,
  tree: readonly ShipTypeGroup[]): FactValue[] {
  if (choice === "class") return ["A", "B", null];
  const values = new Set<FactValue>(choice === "type" ? treeNumbers(tree) : []);
  if (choice !== "type") {
    for (const [value, n] of counted) if (n > 0) values.add(value);
    if (choice === "registry") values.add(null);
  }
  for (const value of ruleValues(rule)) values.add(value);
  return [...values];
}

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/**
 * The rows of Flag, Registered in or AIS class. Flag and Registered in: by
 * count, most first, then A to Z; the row for "not known" last. A value the
 * setting names that no ship held has stays listed with 0. AIS class: A, B,
 * not known, in that order.
 */
export function valueRows(choice: "flag" | "registry" | "class", counted: Counted,
  rule: FilterRule<FactValue> | undefined): ValueRow[] {
  const counts = countsOf(counted);
  const rows = listedValues(choice, counted, rule, []).map((value) => ({
    value, name: valueName(choice, value), count: counts.get(value) ?? 0, on: allows(rule, value),
  }));
  if (choice === "class") return rows;
  return rows.sort((a, b) => (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0)
    || b.count - a.count || byName.compare(a.name, b.name));
}

function tickOf(numbers: readonly number[], rule: FilterRule<FactValue> | undefined): Tick {
  let on = 0;
  for (const number of numbers) if (allows(rule, number)) on++;
  return on === numbers.length ? "on" : on === 0 ? "off" : "mixed";
}

/**
 * The rows of Type: one per group of the tree, in its order, each with its
 * detailed types. Groups that no ship held has and the setting does not name
 * are left out; so are such detailed types.
 */
export function typeRows(tree: readonly ShipTypeGroup[], counted: Counted,
  rule: FilterRule<FactValue> | undefined): TypeGroupRow[] {
  const counts = countsOf(counted);
  const named = new Set(ruleValues(rule));
  const sum = (numbers: readonly number[]): number => numbers.reduce((total, n) => total + (counts.get(n) ?? 0), 0);
  const rows: TypeGroupRow[] = [];
  for (const group of tree) {
    const kinds = group.kinds
      .map((kind) => ({ label: kind.label, numbers: kind.numbers, count: sum(kind.numbers), tick: tickOf(kind.numbers, rule),
        named: kind.numbers.some((n) => named.has(n)) }))
      .filter((kind) => kind.count > 0 || kind.named)
      .map(({ named: _named, ...kind }) => kind);
    const numbers = group.kinds.flatMap((kind) => kind.numbers);
    const row = {
      id: group.id, label: group.label, count: sum(numbers), tick: tickOf(numbers, rule),
      named: numbers.some((n) => named.has(n)), kinds,
    };
    if (row.count > 0 || row.named) rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------- a tree of either side

/** The Type tab of either side as one shape: groups of detailed rows, each standing for some values. */
export interface TreeKind { readonly label: string; readonly values: readonly FactValue[]; }
export interface TreeGroup { readonly id: string; readonly label: string; readonly kinds: readonly TreeKind[]; }
export interface TreeKindRow { label: string; values: readonly FactValue[]; count: number; tick: Tick; }
export interface TreeGroupRow {
  id: string; label: string; count: number; tick: Tick;
  /** The group stays listed though nothing held has it: the setting names one of its values. */
  named: boolean;
  kinds: TreeKindRow[];
}

/** The ships' type tree in that shape (each detailed type stands for its numbers). */
export function shipTree(tree: readonly ShipTypeGroup[]): TreeGroup[] {
  return tree.map((group) => ({
    id: group.id, label: group.label, kinds: group.kinds.map((kind) => ({ label: kind.label, values: kind.numbers })),
  }));
}

function tickOfValues(values: readonly FactValue[], rule: FilterRule<FactValue> | undefined): Tick {
  let on = 0;
  for (const value of values) if (allows(rule, value)) on++;
  return on === values.length ? "on" : on === 0 ? "off" : "mixed";
}

/**
 * The rows of a tree, as typeRows for either side: one per group in its
 * order, each with its detailed rows; groups and detailed rows that nothing
 * held has and the setting does not name are left out.
 */
export function treeRows(tree: readonly TreeGroup[], counted: Counted,
  rule: FilterRule<FactValue> | undefined, quietExcept = false): TreeGroupRow[] {
  const counts = countsOf(counted);
  const named = new Set(ruleValues(rule));
  // `quietExcept` (the planes' families of many codes): a detailed row nothing has is not listed
  // just because an "except" names it (unticking a family names all its codes); "only" still lists it.
  const namedKind = quietExcept && rule !== undefined && "except" in rule ? new Set<FactValue>() : named;
  const sum = (values: readonly FactValue[]): number => values.reduce<number>((total, v) => total + (counts.get(v) ?? 0), 0);
  const rows: TreeGroupRow[] = [];
  for (const group of tree) {
    const kinds: TreeKindRow[] = [];
    for (const kind of group.kinds) {
      const count = sum(kind.values);
      if (count > 0 || kind.values.some((v) => namedKind.has(v))) {
        kinds.push({ label: kind.label, values: kind.values, count, tick: tickOfValues(kind.values, rule) });
      }
    }
    const values = group.kinds.flatMap((kind) => kind.values);
    const row = {
      id: group.id, label: group.label, count: sum(values), tick: tickOfValues(values, rule),
      named: values.some((v) => named.has(v)), kinds,
    };
    if (row.count > 0 || row.named) rows.push(row);
  }
  return rows;
}

/**
 * What the rows of a tree stand for, group by group and row by row: the list
 * is built again whenever it changes, so a row never keeps the words and value
 * of a code that has left (one code of "Other types" swapped for another).
 */
export function treeShapeKey(tree: readonly TreeGroup[]): string {
  return JSON.stringify(tree.map((group) => [group.id, group.kinds.map((kind) => kind.values)]));
}

/** Whether a group has detailed rows worth unfolding: not none, nor a lone row of "not reported" (null). */
export function canUnfold(group: TreeGroup): boolean {
  const [first] = group.kinds;
  return group.kinds.length > 1 || (first !== undefined && first.values.some((value) => value !== null));
}

/** How many ships held have a value for this choice (type: one that is reported). */
export function knownCount(choice: Choice, counted: Counted, held: number): number {
  const unknown = countsOf(counted).get(choice === "type" ? 0 : null) ?? 0;
  return Math.max(0, held - unknown);
}

// ---------------------------------------------------------------- finding a row

/** Letters without accents or case, and single spaces: "Curaçao" finds "curacao". */
export function fold(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Whether a row's words hold the text of the find box. An empty box finds everything. */
export function findMatches(name: string, text: string): boolean {
  const wanted = fold(text);
  return wanted === "" || fold(name).includes(wanted);
}

// ---------------------------------------------------------------- words

const whole = new Intl.NumberFormat();
const number = (n: number): string => whole.format(n);
const ships = (n: number): string => (n === 1 ? "ship" : "ships");

/** The foot of the panel: "Showing 1,204 of 18,900 ships", or "Showing every ship: 18,900". */
export function summaryWords(shown: number, held: number, filtering: boolean): string {
  return filtering ? `Showing ${number(shown)} of ${number(held)} ${ships(held)}` : `Showing every ship: ${number(held)}`;
}

/** The line over the map while a filter is set: "Filtered: 1,204 of 18,900 ships". */
export function noteWords(shown: number, held: number): string {
  return `Filtered: ${number(shown)} of ${number(held)} ${ships(held)}`;
}

/** The tip of the Ships readout while a filter is set. */
export function readoutTip(shown: number, held: number): string {
  return `${number(shown)} of ${number(held)} ${ships(held)} held pass your filter`;
}

/** Under Registered in, always: where its values come from. */
export const REGISTRY_NOTE = "Only ships whose details you opened. Never guessed from the flag.";

/**
 * The coverage line: "Known for 2,931 of 18,900 ships"; empty when every
 * ship held has a value (it always shows on Registered in, with its note).
 */
export function coverageWords(choice: Choice, known: number, held: number): string {
  if (choice === "registry") return `Known for ${number(known)} of ${number(held)} ${ships(held)}. ${REGISTRY_NOTE}`;
  if (known >= held) return "";
  return `Known for ${number(known)} of ${number(held)} ${ships(held)}`;
}

/** The status line of the find box when no row holds its text. */
export function nothingFoundWords(choice: Choice, text: string): string {
  return `No ${choice === "flag" ? "flag" : "registry"} holds "${text.trim()}"`;
}
